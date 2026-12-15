import { and, asc, desc, eq, isNull, or } from "drizzle-orm";
import {
  isWithinWorkingHours,
  type WorkingHoursWindow,
} from "@/shared/lead-contracts";
import type { Deps } from "../../context";
import {
  contacts,
  crmSequenceEnrollments,
  crmSequences,
  users,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { enqueue, registerJob } from "../jobs";
import { notify } from "../suite/notify";
import { appendContactTimelineEvent } from "./timeline";

export type SequenceStepKind =
  | "whatsapp"
  | "email"
  | "sms"
  | "call"
  | "tracked_file"
  | "tracked_page"
  | "booking_invite"
  | "task"
  | "wait";

export interface SequenceStep {
  id: string;
  kind: SequenceStepKind;
  delayMs: number;
  title: string;
  templateBody?: string;
  subject?: string;
  assetId?: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const QUARTER_HOUR_MS = 900_000;
const MAX_SNAP_STEPS = 8 * 24 * 4;

const VALID_STEP_KINDS = new Set<SequenceStepKind>([
  "whatsapp",
  "email",
  "sms",
  "call",
  "tracked_file",
  "tracked_page",
  "booking_invite",
  "task",
  "wait",
]);

export const STARTER_SEQUENCES: Array<{
  name: string;
  description: string;
  steps: SequenceStep[];
}> = [
  {
    name: "Default Intro",
    description: "First-contact outreach cadence for fresh inbound leads.",
    steps: [
      {
        id: "intro_1",
        kind: "whatsapp",
        delayMs: 0,
        title: "Send instant WhatsApp greeting",
        templateBody: "Hi @clientName, thanks for reaching out. When is a good time for a quick chat?",
      },
      {
        id: "intro_2",
        kind: "call",
        delayMs: 2 * HOUR_MS,
        title: "Place discovery call",
        templateBody: "Call @clientName to confirm requirements and timeline.",
      },
      {
        id: "intro_3",
        kind: "email",
        delayMs: DAY_MS,
        title: "Send intro email with brochure",
        subject: "Quick follow-up on your inquiry",
        templateBody: "Hi @clientName, sharing a short overview and next steps if you would like to connect this week.",
      },
      {
        id: "intro_4",
        kind: "sms",
        delayMs: 3 * DAY_MS,
        title: "Short SMS nudge",
        templateBody: "Hi @clientName, checking in to see if you still need help with your request.",
      },
    ],
  },
  {
    name: "Post-Meeting",
    description: "Recap and next-step cadence after a completed call or demo.",
    steps: [
      {
        id: "post_meeting_1",
        kind: "email",
        delayMs: HOUR_MS,
        title: "Send meeting recap and action items",
        subject: "Recap from our conversation",
        templateBody: "Hi @clientName, great speaking with you. Here is a summary of what we covered and proposed next steps.",
      },
      {
        id: "post_meeting_2",
        kind: "tracked_file",
        delayMs: DAY_MS,
        title: "Share tailored proposal deck",
        templateBody: "Hi @clientName, sharing the slides we discussed for your review.",
      },
      {
        id: "post_meeting_3",
        kind: "whatsapp",
        delayMs: 3 * DAY_MS,
        title: "Check in on questions",
        templateBody: "Hi @clientName, did you get a chance to review the summary? Happy to clarify any detail.",
      },
    ],
  },
  {
    name: "Post-Quote Follow-Up",
    description: "Structured follow-up after sending a quote or proposal.",
    steps: [
      {
        id: "post_quote_1",
        kind: "whatsapp",
        delayMs: DAY_MS,
        title: "Confirm quote received",
        templateBody: "Hi @clientName, wanted to confirm the quote arrived cleanly and see if you have any questions.",
      },
      {
        id: "post_quote_2",
        kind: "call",
        delayMs: 3 * DAY_MS,
        title: "Walk through pricing options",
        templateBody: "Call @clientName to review scope, timing, and pricing options.",
      },
      {
        id: "post_quote_3",
        kind: "booking_invite",
        delayMs: 7 * DAY_MS,
        title: "Send booking link to finalize",
        templateBody: "Hi @clientName, grab a 15-minute slot if you want to lock in dates or adjust scope.",
      },
    ],
  },
  {
    name: "Quarterly Check-In",
    description: "Long-term relationship cadence for past clients and warm prospects.",
    steps: [
      {
        id: "quarterly_1",
        kind: "email",
        delayMs: 30 * DAY_MS,
        title: "30-day value check-in",
        subject: "Checking in on how things are going",
        templateBody: "Hi @clientName, hope the past month has gone well. Let me know if anything new has come up.",
      },
      {
        id: "quarterly_2",
        kind: "whatsapp",
        delayMs: 60 * DAY_MS,
        title: "60-day friendly note",
        templateBody: "Hi @clientName, quick hello to see how your current plans are tracking.",
      },
      {
        id: "quarterly_3",
        kind: "call",
        delayMs: 90 * DAY_MS,
        title: "Quarterly review call",
        templateBody: "Call @clientName to catch up and review upcoming needs.",
      },
    ],
  },
];

function parseSteps(raw: string | null | undefined): SequenceStep[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const steps: SequenceStep[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const kind = typeof obj.kind === "string" && VALID_STEP_KINDS.has(obj.kind as SequenceStepKind)
        ? (obj.kind as SequenceStepKind)
        : "task";
      const delayMs =
        typeof obj.delayMs === "number" && Number.isFinite(obj.delayMs)
          ? Math.max(0, Math.round(obj.delayMs))
          : 0;
      const title =
        typeof obj.title === "string" && obj.title.trim().length > 0
          ? obj.title.trim()
          : `Step ${i + 1}`;
      const id =
        typeof obj.id === "string" && obj.id.trim().length > 0
          ? obj.id.trim()
          : `step_${i + 1}`;
      steps.push({
        id,
        kind,
        delayMs,
        title,
        ...(typeof obj.templateBody === "string" ? { templateBody: obj.templateBody } : {}),
        ...(typeof obj.subject === "string" ? { subject: obj.subject } : {}),
        ...(typeof obj.assetId === "string" ? { assetId: obj.assetId } : {}),
      });
    }
    return steps;
  } catch {
    return [];
  }
}

function parseBusinessHours(raw: string | null | undefined): WorkingHoursWindow | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      !Array.isArray(obj.days) ||
      typeof obj.startHour !== "number" ||
      typeof obj.endHour !== "number"
    ) {
      return null;
    }
    const days = obj.days.filter(
      (d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6,
    );
    if (days.length === 0) return null;
    return {
      days,
      startHour: obj.startHour,
      endHour: obj.endHour,
    };
  } catch {
    return null;
  }
}

function normalizeStepsInput(steps: SequenceStep[]): SequenceStep[] {
  return steps.map((step, index) => {
    const kind: SequenceStepKind = VALID_STEP_KINDS.has(step.kind) ? step.kind : "task";
    const delayMs = Number.isFinite(step.delayMs) ? Math.max(0, Math.round(step.delayMs)) : 0;
    const title = step.title?.trim() || `Step ${index + 1}`;
    const id = step.id?.trim() || newId("sst");
    return {
      id,
      kind,
      delayMs,
      title,
      ...(step.templateBody !== undefined ? { templateBody: step.templateBody } : {}),
      ...(step.subject !== undefined ? { subject: step.subject } : {}),
      ...(step.assetId !== undefined ? { assetId: step.assetId } : {}),
    };
  });
}

/**
 * Snaps `targetMs` forward into the sequence's configured business hours window.
 * If `hours` is null/empty or `targetMs` is already within business hours, returns `targetMs`.
 */
function snapIntoBusinessHours(
  targetMs: number,
  timezone: string,
  hours: WorkingHoursWindow | null,
): number {
  if (!hours || !Array.isArray(hours.days) || hours.days.length === 0) {
    return targetMs;
  }
  const tz = timezone || "UTC";
  if (isWithinWorkingHours(new Date(targetMs), tz, hours)) {
    return targetMs;
  }

  let cursor = Math.ceil(targetMs / QUARTER_HOUR_MS) * QUARTER_HOUR_MS;
  for (let i = 0; i < MAX_SNAP_STEPS; i++) {
    if (isWithinWorkingHours(new Date(cursor), tz, hours)) {
      return cursor;
    }
    cursor += QUARTER_HOUR_MS;
  }

  return targetMs;
}

/**
 * Idempotently seeds the 4 starter sequences if the organization has none yet.
 */
export async function seedStarterSequences(
  deps: Deps,
  orgId: string,
  createdBy?: string,
): Promise<Array<typeof crmSequences.$inferSelect>> {
  const existing = await deps.db
    .select()
    .from(crmSequences)
    .where(eq(crmSequences.orgId, orgId))
    .orderBy(asc(crmSequences.createdAt));

  if (existing.length > 0) {
    return existing;
  }

  const baseMs = deps.now().getTime();
  const rows: Array<typeof crmSequences.$inferInsert> = STARTER_SEQUENCES.map((starter, idx) => {
    const ts = new Date(baseMs + idx);
    return {
      id: newId("seq"),
      orgId,
      name: starter.name,
      description: starter.description,
      status: "active",
      stopOnReply: true,
      timezone: "UTC",
      businessHoursJson: null,
      stepsJson: JSON.stringify(starter.steps),
      isStarter: true,
      createdBy: createdBy ?? null,
      createdAt: ts,
      updatedAt: ts,
    };
  });

  await deps.db.insert(crmSequences).values(rows);

  return deps.db
    .select()
    .from(crmSequences)
    .where(eq(crmSequences.orgId, orgId))
    .orderBy(asc(crmSequences.createdAt));
}

export async function createSequence(
  deps: Deps,
  input: {
    orgId: string;
    name: string;
    description?: string;
    stopOnReply?: boolean;
    timezone?: string;
    businessHours?: WorkingHoursWindow | null;
    steps: SequenceStep[];
    createdBy?: string;
  },
): Promise<{ id: string }> {
  const name = input.name.trim();
  if (!name) {
    throw badRequest("Sequence name is required.");
  }

  const now = deps.now();
  const id = newId("seq");
  const normalizedSteps = normalizeStepsInput(input.steps ?? []);

  await deps.db.insert(crmSequences).values({
    id,
    orgId: input.orgId,
    name,
    description: input.description?.trim() ?? "",
    status: "active",
    stopOnReply: input.stopOnReply ?? true,
    timezone: input.timezone?.trim() || "UTC",
    businessHoursJson: input.businessHours ? JSON.stringify(input.businessHours) : null,
    stepsJson: JSON.stringify(normalizedSteps),
    isStarter: false,
    createdBy: input.createdBy ?? null,
    createdAt: now,
    updatedAt: now,
  });

  return { id };
}

/**
 * Lists sequences for an org, auto-seeding the starter sequences when empty.
 */
export async function listSequences(
  deps: Deps,
  orgId: string,
): Promise<Array<typeof crmSequences.$inferSelect>> {
  const rows = await deps.db
    .select()
    .from(crmSequences)
    .where(eq(crmSequences.orgId, orgId))
    .orderBy(asc(crmSequences.createdAt));

  if (rows.length === 0) {
    return seedStarterSequences(deps, orgId);
  }

  return rows;
}

export async function updateSequence(
  deps: Deps,
  orgId: string,
  sequenceId: string,
  patch: {
    name?: string;
    description?: string;
    stopOnReply?: boolean;
    timezone?: string;
    businessHours?: WorkingHoursWindow | null;
    steps?: SequenceStep[];
    status?: "active" | "paused" | "archived";
  },
): Promise<typeof crmSequences.$inferSelect> {
  const [existing] = await deps.db
    .select()
    .from(crmSequences)
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, sequenceId)))
    .limit(1);

  if (!existing) {
    throw notFound("Sequence");
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!nextName) {
    throw badRequest("Sequence name is required.");
  }

  const now = deps.now();
  const updates = {
    name: nextName,
    description: patch.description !== undefined ? patch.description.trim() : existing.description,
    stopOnReply: patch.stopOnReply !== undefined ? patch.stopOnReply : existing.stopOnReply,
    timezone: patch.timezone !== undefined ? patch.timezone.trim() || "UTC" : existing.timezone,
    businessHoursJson:
      patch.businessHours !== undefined
        ? patch.businessHours
          ? JSON.stringify(patch.businessHours)
          : null
        : existing.businessHoursJson,
    stepsJson:
      patch.steps !== undefined
        ? JSON.stringify(normalizeStepsInput(patch.steps))
        : existing.stepsJson,
    status: patch.status ?? existing.status,
    updatedAt: now,
  };

  await deps.db
    .update(crmSequences)
    .set(updates)
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, sequenceId)));

  return { ...existing, ...updates };
}

export async function deleteSequence(
  deps: Deps,
  orgId: string,
  sequenceId: string,
): Promise<{ ok: true; id: string }> {
  const deleted = await deps.db
    .delete(crmSequences)
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, sequenceId)))
    .returning({ id: crmSequences.id });

  if (deleted.length === 0) {
    throw notFound("Sequence");
  }

  return { ok: true, id: sequenceId };
}

export type EnrollmentDisplayStatus =
  | "ACTIVE"
  | "PAUSED"
  | "COMPLETED"
  | "STOPPED_REPLY"
  | "REMOVED";

function resolveEnrollmentDisplayStatus(
  status: string,
  stopReason: string | null | undefined,
): EnrollmentDisplayStatus {
  if (status === "active") return "ACTIVE";
  if (status === "paused") return "PAUSED";
  if (status === "completed") return "COMPLETED";
  if (status === "stopped" && stopReason?.startsWith("reply:")) return "STOPPED_REPLY";
  return "REMOVED";
}

export async function listSequenceEnrollments(
  deps: Deps,
  orgId: string,
  sequenceId: string,
): Promise<{
  sequenceId: string;
  enrollments: Array<{
    id: string;
    sequenceId: string;
    contactId: string;
    contactName: string;
    contactPhone: string | null;
    contactEmail: string | null;
    contactLeadStatus: string;
    contactLeadState: string;
    ownerUserId: string | null;
    status: "active" | "paused" | "completed" | "stopped";
    displayStatus: EnrollmentDisplayStatus;
    currentStepIndex: number;
    totalSteps: number;
    currentStepTitle: string | null;
    nextDueAt: string | null;
    pausedAt: string | null;
    remainingMsAtPause: number | null;
    stopReason: string | null;
    enrolledBy: string | null;
    enrolledAt: string;
    completedAt: string | null;
  }>;
  counts: {
    ACTIVE: number;
    PAUSED: number;
    COMPLETED: number;
    STOPPED_REPLY: number;
    REMOVED: number;
    total: number;
  };
}> {
  const [sequence] = await deps.db
    .select()
    .from(crmSequences)
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, sequenceId)))
    .limit(1);

  if (!sequence) {
    throw notFound("Sequence");
  }

  const steps = parseSteps(sequence.stepsJson);
  const rows = await deps.db
    .select({
      enrollment: crmSequenceEnrollments,
      contactName: contacts.name,
      contactPhone: contacts.phone,
      contactPhoneE164: contacts.phoneE164,
      contactEmail: contacts.email,
      contactLeadStatus: contacts.leadStatus,
      contactLeadState: contacts.leadState,
      ownerUserId: contacts.ownerUserId,
    })
    .from(crmSequenceEnrollments)
    .leftJoin(
      contacts,
      and(
        eq(crmSequenceEnrollments.contactId, contacts.id),
        eq(crmSequenceEnrollments.orgId, contacts.orgId),
      ),
    )
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.sequenceId, sequenceId),
      ),
    )
    .orderBy(desc(crmSequenceEnrollments.enrolledAt));

  const counts = {
    ACTIVE: 0,
    PAUSED: 0,
    COMPLETED: 0,
    STOPPED_REPLY: 0,
    REMOVED: 0,
    total: rows.length,
  };

  const enrollments = rows.map((row) => {
    const displayStatus = resolveEnrollmentDisplayStatus(
      row.enrollment.status,
      row.enrollment.stopReason,
    );
    counts[displayStatus]++;
    const currentStep = steps[row.enrollment.currentStepIndex] ?? null;

    return {
      id: row.enrollment.id,
      sequenceId: row.enrollment.sequenceId,
      contactId: row.enrollment.contactId,
      contactName: row.contactName ?? "",
      contactPhone: row.contactPhoneE164 ?? row.contactPhone ?? null,
      contactEmail: row.contactEmail ?? null,
      contactLeadStatus: row.contactLeadStatus ?? "new",
      contactLeadState: row.contactLeadState ?? "ASSIGNED",
      ownerUserId: row.ownerUserId ?? null,
      status: row.enrollment.status,
      displayStatus,
      currentStepIndex: row.enrollment.currentStepIndex,
      totalSteps: steps.length,
      currentStepTitle: currentStep?.title ?? null,
      nextDueAt: row.enrollment.nextDueAt ? row.enrollment.nextDueAt.toISOString() : null,
      pausedAt: row.enrollment.pausedAt ? row.enrollment.pausedAt.toISOString() : null,
      remainingMsAtPause: row.enrollment.remainingMsAtPause ?? null,
      stopReason: row.enrollment.stopReason ?? null,
      enrolledBy: row.enrollment.enrolledBy ?? null,
      enrolledAt: row.enrollment.enrolledAt.toISOString(),
      completedAt: row.enrollment.completedAt ? row.enrollment.completedAt.toISOString() : null,
    };
  });

  return {
    sequenceId: sequence.id,
    enrollments,
    counts,
  };
}

function resolveEnrollmentBaseStartMs(
  nowMs: number,
  startAt?: number | string | Date | null,
  delayHours?: number | null,
): number {
  if (startAt !== undefined && startAt !== null && startAt !== "") {
    let parsedMs: number;
    if (startAt instanceof Date) {
      parsedMs = startAt.getTime();
    } else if (typeof startAt === "number") {
      parsedMs = startAt;
    } else {
      const trimmed = startAt.trim();
      parsedMs = /^\d+$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed);
    }
    if (!Number.isFinite(parsedMs)) {
      throw badRequest("startAt must be a valid epoch millisecond timestamp or ISO date string.");
    }
    return Math.max(nowMs, Math.round(parsedMs));
  }

  if (delayHours !== undefined && delayHours !== null) {
    if (typeof delayHours !== "number" || !Number.isFinite(delayHours) || delayHours < 0) {
      throw badRequest("delayHours must be a non-negative number.");
    }
    return nowMs + Math.round(delayHours * HOUR_MS);
  }

  return nowMs;
}

/**
 * Enrolls a contact in a follow-up sequence, snapping the first step's due time into
 * configured business hours when present and appending a timeline event.
 * Supports optional delayed enrollment via `startAt` or `delayHours`.
 */
export async function enrollContactInSequence(
  deps: Deps,
  input: {
    orgId: string;
    sequenceId: string;
    contactId: string;
    enrolledBy?: string;
    startAt?: number | string | Date | null;
    delayHours?: number | null;
  },
): Promise<{ id: string; nextDueAt: Date | null }> {
  const [sequence] = await deps.db
    .select()
    .from(crmSequences)
    .where(and(eq(crmSequences.orgId, input.orgId), eq(crmSequences.id, input.sequenceId)))
    .limit(1);

  if (!sequence) {
    throw notFound("Sequence");
  }
  if (sequence.status === "archived") {
    throw badRequest("Cannot enroll a contact into an archived sequence.");
  }

  const [contact] = await deps.db
    .select({ id: contacts.id, name: contacts.name })
    .from(contacts)
    .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.contactId)))
    .limit(1);

  if (!contact) {
    throw notFound("Contact");
  }

  const steps = parseSteps(sequence.stepsJson);
  const businessHours = parseBusinessHours(sequence.businessHoursJson);
  const now = deps.now();
  const id = newId("sen");

  if (steps.length === 0) {
    await deps.db.insert(crmSequenceEnrollments).values({
      id,
      orgId: input.orgId,
      sequenceId: sequence.id,
      contactId: contact.id,
      status: "completed",
      currentStepIndex: 0,
      nextDueAt: null,
      pausedAt: null,
      remainingMsAtPause: null,
      stopReason: null,
      enrolledBy: input.enrolledBy ?? null,
      enrolledAt: now,
      completedAt: now,
      updatedAt: now,
    });

    await appendContactTimelineEvent(deps, {
      orgId: input.orgId,
      contactId: contact.id,
      kind: "sequence.enrolled",
      title: `Enrolled in sequence: ${sequence.name}`,
      summary: "Sequence had no steps and completed immediately.",
      metadata: {
        sequenceId: sequence.id,
        enrollmentId: id,
        sequenceName: sequence.name,
        nextDueAt: null,
      },
      actorId: input.enrolledBy ?? null,
      occurredAt: now,
    });

    return { id, nextDueAt: null };
  }

  const firstStep = steps[0]!;
  const baseStartMs = resolveEnrollmentBaseStartMs(
    now.getTime(),
    input.startAt,
    input.delayHours,
  );
  const rawDueMs = baseStartMs + Math.max(0, firstStep.delayMs);
  const snappedDueMs = snapIntoBusinessHours(rawDueMs, sequence.timezone, businessHours);

  if (sequence.status === "paused") {
    const remainingMsAtPause = Math.max(0, snappedDueMs - now.getTime());
    await deps.db.insert(crmSequenceEnrollments).values({
      id,
      orgId: input.orgId,
      sequenceId: sequence.id,
      contactId: contact.id,
      status: "paused",
      currentStepIndex: 0,
      nextDueAt: null,
      pausedAt: now,
      remainingMsAtPause,
      stopReason: null,
      enrolledBy: input.enrolledBy ?? null,
      enrolledAt: now,
      completedAt: null,
      updatedAt: now,
    });

    await appendContactTimelineEvent(deps, {
      orgId: input.orgId,
      contactId: contact.id,
      kind: "sequence.enrolled",
      title: `Enrolled in paused sequence: ${sequence.name}`,
      summary: `First step queued: ${firstStep.title}`,
      metadata: {
        sequenceId: sequence.id,
        enrollmentId: id,
        sequenceName: sequence.name,
        paused: true,
        remainingMsAtPause,
        nextDueAt: null,
      },
      actorId: input.enrolledBy ?? null,
      occurredAt: now,
    });

    return { id, nextDueAt: null };
  }

  const nextDueAt = new Date(snappedDueMs);

  await deps.db.insert(crmSequenceEnrollments).values({
    id,
    orgId: input.orgId,
    sequenceId: sequence.id,
    contactId: contact.id,
    status: "active",
    currentStepIndex: 0,
    nextDueAt,
    pausedAt: null,
    remainingMsAtPause: null,
    stopReason: null,
    enrolledBy: input.enrolledBy ?? null,
    enrolledAt: now,
    completedAt: null,
    updatedAt: now,
  });

  await enqueue(
    deps,
    "crm.sequence_step",
    {
      orgId: input.orgId,
      enrollmentId: id,
      expectedStepIndex: 0,
    },
    {
      orgId: input.orgId,
      delayMs: Math.max(0, snappedDueMs - now.getTime()),
    },
  );

  await appendContactTimelineEvent(deps, {
    orgId: input.orgId,
    contactId: contact.id,
    kind: "sequence.enrolled",
    title: `Enrolled in sequence: ${sequence.name}`,
    summary: `Next step: ${firstStep.title}`,
    metadata: {
      sequenceId: sequence.id,
      enrollmentId: id,
      sequenceName: sequence.name,
      stepId: firstStep.id,
      stepKind: firstStep.kind,
      nextDueAt: nextDueAt.toISOString(),
    },
    actorId: input.enrolledBy ?? null,
    occurredAt: now,
  });

  return { id, nextDueAt };
}

/**
 * Pauses a single enrollment using Privyr I8 pinned remaining-time arithmetic:
 * `remainingMsAtPause = Math.max(0, nextDueAtMs - pausedAtMs)`.
 */
export async function pauseEnrollment(
  deps: Deps,
  orgId: string,
  enrollmentId: string,
): Promise<{ ok: true; pausedAtMs: number; remainingMsAtPause: number }> {
  const [enrollment] = await deps.db
    .select()
    .from(crmSequenceEnrollments)
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.id, enrollmentId),
      ),
    )
    .limit(1);

  if (!enrollment) {
    throw notFound("Sequence enrollment");
  }

  if (enrollment.status === "paused") {
    return {
      ok: true,
      pausedAtMs: enrollment.pausedAt ? enrollment.pausedAt.getTime() : deps.now().getTime(),
      remainingMsAtPause: enrollment.remainingMsAtPause ?? 0,
    };
  }

  if (enrollment.status !== "active") {
    throw conflict(`Cannot pause enrollment in status "${enrollment.status}".`);
  }

  const now = deps.now();
  const pausedAtMs = now.getTime();
  const nextDueAtMs = enrollment.nextDueAt ? enrollment.nextDueAt.getTime() : pausedAtMs;
  const remainingMsAtPause = Math.max(0, nextDueAtMs - pausedAtMs);

  await deps.db
    .update(crmSequenceEnrollments)
    .set({
      status: "paused",
      pausedAt: now,
      remainingMsAtPause,
      nextDueAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.id, enrollmentId),
      ),
    );

  await appendContactTimelineEvent(deps, {
    orgId,
    contactId: enrollment.contactId,
    kind: "sequence.paused",
    title: "Sequence enrollment paused",
    summary: `Paused with ${Math.round(remainingMsAtPause / 1000)}s remaining before next step.`,
    metadata: {
      sequenceId: enrollment.sequenceId,
      enrollmentId: enrollment.id,
      pausedAtMs,
      remainingMsAtPause,
    },
    actorId: null,
    occurredAt: now,
  });

  return { ok: true, pausedAtMs, remainingMsAtPause };
}

/**
 * Resumes a single paused enrollment using Privyr I8 pinned remaining-time arithmetic:
 * `nextDueAtMs = resumedAtMs + (enrollment.remainingMsAtPause ?? 0)`.
 */
export async function resumeEnrollment(
  deps: Deps,
  orgId: string,
  enrollmentId: string,
): Promise<{ ok: true; nextDueAtMs: number }> {
  const [enrollment] = await deps.db
    .select()
    .from(crmSequenceEnrollments)
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.id, enrollmentId),
      ),
    )
    .limit(1);

  if (!enrollment) {
    throw notFound("Sequence enrollment");
  }

  if (enrollment.status !== "paused") {
    throw conflict(`Cannot resume enrollment in status "${enrollment.status}".`);
  }

  const now = deps.now();
  const resumedAtMs = now.getTime();
  const remainingMs = enrollment.remainingMsAtPause ?? 0;
  const nextDueAtMs = resumedAtMs + remainingMs;
  const nextDueAt = new Date(nextDueAtMs);

  await deps.db
    .update(crmSequenceEnrollments)
    .set({
      status: "active",
      nextDueAt,
      pausedAt: null,
      remainingMsAtPause: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.id, enrollmentId),
      ),
    );

  await enqueue(
    deps,
    "crm.sequence_step",
    {
      orgId,
      enrollmentId: enrollment.id,
      expectedStepIndex: enrollment.currentStepIndex,
    },
    {
      orgId,
      delayMs: Math.max(0, remainingMs),
    },
  );

  await appendContactTimelineEvent(deps, {
    orgId,
    contactId: enrollment.contactId,
    kind: "sequence.resumed",
    title: "Sequence enrollment resumed",
    summary: `Resumed next step for ${nextDueAt.toISOString()}.`,
    metadata: {
      sequenceId: enrollment.sequenceId,
      enrollmentId: enrollment.id,
      resumedAtMs,
      nextDueAtMs,
    },
    actorId: null,
    occurredAt: now,
  });

  return { ok: true, nextDueAtMs };
}

/**
 * Pauses a sequence and atomically pauses all active enrollments using pinned
 * `remainingMsAtPause = Math.max(0, nextDueAtMs - pausedAtMs)`.
 */
export async function pauseSequence(
  deps: Deps,
  orgId: string,
  sequenceId: string,
): Promise<{ ok: true; pausedEnrollments: number }> {
  const [sequence] = await deps.db
    .select()
    .from(crmSequences)
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, sequenceId)))
    .limit(1);

  if (!sequence) {
    throw notFound("Sequence");
  }

  const now = deps.now();
  const pausedAtMs = now.getTime();

  await deps.db
    .update(crmSequences)
    .set({ status: "paused", updatedAt: now })
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, sequenceId)));

  const activeEnrollments = await deps.db
    .select()
    .from(crmSequenceEnrollments)
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.sequenceId, sequenceId),
        eq(crmSequenceEnrollments.status, "active"),
      ),
    );

  let pausedEnrollments = 0;
  for (const enrollment of activeEnrollments) {
    const nextDueAtMs = enrollment.nextDueAt ? enrollment.nextDueAt.getTime() : pausedAtMs;
    const remainingMsAtPause = Math.max(0, nextDueAtMs - pausedAtMs);
    const updated = await deps.db
      .update(crmSequenceEnrollments)
      .set({
        status: "paused",
        pausedAt: now,
        remainingMsAtPause,
        nextDueAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(crmSequenceEnrollments.orgId, orgId),
          eq(crmSequenceEnrollments.id, enrollment.id),
          eq(crmSequenceEnrollments.status, "active"),
        ),
      )
      .returning({ id: crmSequenceEnrollments.id });

    if (updated.length > 0) {
      pausedEnrollments++;
    }
  }

  return { ok: true, pausedEnrollments };
}

/**
 * Resumes a sequence and all enrollments paused on it using `resumedAtMs + remainingMsAtPause`.
 */
export async function resumeSequence(
  deps: Deps,
  orgId: string,
  sequenceId: string,
): Promise<{ ok: true; resumedEnrollments: number }> {
  const [sequence] = await deps.db
    .select()
    .from(crmSequences)
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, sequenceId)))
    .limit(1);

  if (!sequence) {
    throw notFound("Sequence");
  }

  const now = deps.now();
  const resumedAtMs = now.getTime();

  await deps.db
    .update(crmSequences)
    .set({ status: "active", updatedAt: now })
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, sequenceId)));

  const pausedEnrollments = await deps.db
    .select()
    .from(crmSequenceEnrollments)
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.sequenceId, sequenceId),
        eq(crmSequenceEnrollments.status, "paused"),
      ),
    );

  let resumedEnrollments = 0;
  for (const enrollment of pausedEnrollments) {
    const remainingMs = enrollment.remainingMsAtPause ?? 0;
    const nextDueAtMs = resumedAtMs + remainingMs;
    const nextDueAt = new Date(nextDueAtMs);
    const updated = await deps.db
      .update(crmSequenceEnrollments)
      .set({
        status: "active",
        nextDueAt,
        pausedAt: null,
        remainingMsAtPause: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(crmSequenceEnrollments.orgId, orgId),
          eq(crmSequenceEnrollments.id, enrollment.id),
          eq(crmSequenceEnrollments.status, "paused"),
        ),
      )
      .returning({ id: crmSequenceEnrollments.id });

    if (updated.length > 0) {
      resumedEnrollments++;
      await enqueue(
        deps,
        "crm.sequence_step",
        {
          orgId,
          enrollmentId: enrollment.id,
          expectedStepIndex: enrollment.currentStepIndex,
        },
        {
          orgId,
          delayMs: Math.max(0, remainingMs),
        },
      );
    }
  }

  return { ok: true, resumedEnrollments };
}

/**
 * Stops all active or paused enrollments for a contact on sequences where `stopOnReply = true`,
 * marks the contact as `ENGAGED`, and appends a timeline event.
 */
export async function stopSequencesOnReply(
  deps: Deps,
  orgId: string,
  contactId: string,
  channel: string,
): Promise<{ stoppedCount: number }> {
  const now = deps.now();
  const stopReason = `reply:${channel}`;

  const matching = await deps.db
    .select({
      enrollmentId: crmSequenceEnrollments.id,
      sequenceId: crmSequenceEnrollments.sequenceId,
      sequenceName: crmSequences.name,
    })
    .from(crmSequenceEnrollments)
    .innerJoin(crmSequences, eq(crmSequenceEnrollments.sequenceId, crmSequences.id))
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.contactId, contactId),
        inIds(crmSequenceEnrollments.status, ["active", "paused"]),
        eq(crmSequences.stopOnReply, true),
      ),
    );

  const enrollmentIds = matching.map((row) => row.enrollmentId);
  if (enrollmentIds.length > 0) {
    await deps.db
      .update(crmSequenceEnrollments)
      .set({
        status: "stopped",
        stopReason,
        nextDueAt: null,
        pausedAt: null,
        remainingMsAtPause: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(crmSequenceEnrollments.orgId, orgId),
          inIds(crmSequenceEnrollments.id, enrollmentIds),
        ),
      );
  }

  await deps.db
    .update(contacts)
    .set({
      leadState: "ENGAGED",
      updatedAt: now,
    })
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));

  if (enrollmentIds.length > 0) {
    await appendContactTimelineEvent(deps, {
      orgId,
      contactId,
      kind: "sequence.stopped_on_reply",
      title: `Stopped ${enrollmentIds.length} follow-up ${enrollmentIds.length === 1 ? "sequence" : "sequences"} on reply`,
      summary: `Contact replied on ${channel}; follow-ups stopped and lead marked ENGAGED.`,
      metadata: {
        channel,
        stopReason,
        stoppedCount: enrollmentIds.length,
        enrollmentIds,
        sequenceNames: matching.map((m) => m.sequenceName),
      },
      actorId: null,
      occurredAt: now,
    });
  }

  return { stoppedCount: enrollmentIds.length };
}

/**
 * Lists due and upcoming sequence actions across active enrollments, bucketed into:
 * - `overdue`: `nextDueAt < now - 3600_000`
 * - `dueNow`: `nextDueAt <= now` and not overdue
 * - `upcoming`: `nextDueAt > now`
 */
export async function listDueActions(
  deps: Deps,
  orgId: string,
  opts?: { userId?: string },
): Promise<{
  overdue: Array<Record<string, unknown>>;
  dueNow: Array<Record<string, unknown>>;
  upcoming: Array<Record<string, unknown>>;
}> {
  const nowMs = deps.now().getTime();
  const overdueCutoffMs = nowMs - HOUR_MS;

  const userFilter = opts?.userId
    ? or(
        eq(contacts.ownerUserId, opts.userId),
        and(isNull(contacts.ownerUserId), eq(crmSequenceEnrollments.enrolledBy, opts.userId)),
      )
    : undefined;

  const rows = await deps.db
    .select({
      enrollment: crmSequenceEnrollments,
      sequence: crmSequences,
      contact: contacts,
    })
    .from(crmSequenceEnrollments)
    .innerJoin(crmSequences, eq(crmSequenceEnrollments.sequenceId, crmSequences.id))
    .innerJoin(
      contacts,
      and(
        eq(crmSequenceEnrollments.contactId, contacts.id),
        eq(crmSequenceEnrollments.orgId, contacts.orgId),
      ),
    )
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.status, "active"),
        eq(crmSequences.status, "active"),
        userFilter,
      ),
    )
    .orderBy(asc(crmSequenceEnrollments.nextDueAt));

  const overdue: Array<Record<string, unknown>> = [];
  const dueNow: Array<Record<string, unknown>> = [];
  const upcoming: Array<Record<string, unknown>> = [];

  for (const row of rows) {
    const steps = parseSteps(row.sequence.stepsJson);
    const currentStep = steps[row.enrollment.currentStepIndex] ?? null;
    const dueMs = row.enrollment.nextDueAt ? row.enrollment.nextDueAt.getTime() : nowMs;
    const dueIso = row.enrollment.nextDueAt
      ? row.enrollment.nextDueAt.toISOString()
      : new Date(nowMs).toISOString();

    const item: Record<string, unknown> = {
      enrollmentId: row.enrollment.id,
      sequenceId: row.sequence.id,
      sequenceName: row.sequence.name,
      contactId: row.contact.id,
      contactName: row.contact.name,
      contactDisplayName: row.contact.displayName ?? null,
      contactEmail: row.contact.email,
      contactPhone: row.contact.phone,
      contactPhoneE164: row.contact.phoneE164,
      contactWhatsappId: row.contact.whatsappId,
      ownerUserId: row.contact.ownerUserId,
      currentStepIndex: row.enrollment.currentStepIndex,
      totalSteps: steps.length,
      step: currentStep,
      nextDueAt: dueIso,
      nextDueAtMs: dueMs,
      overdueMs: Math.max(0, nowMs - dueMs),
    };

    if (dueMs < overdueCutoffMs) {
      overdue.push(item);
    } else if (dueMs <= nowMs) {
      dueNow.push(item);
    } else {
      upcoming.push(item);
    }
  }

  return { overdue, dueNow, upcoming };
}

/**
 * Advances an enrollment past its current step, scheduling the next step or marking
 * the enrollment completed when no more steps remain.
 */
export async function completeEnrollmentStep(
  deps: Deps,
  orgId: string,
  enrollmentId: string,
  actorId?: string,
): Promise<{ completedSequence: boolean; currentStepIndex: number; nextDueAt: Date | null }> {
  const [enrollment] = await deps.db
    .select()
    .from(crmSequenceEnrollments)
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.id, enrollmentId),
      ),
    )
    .limit(1);

  if (!enrollment) {
    throw notFound("Sequence enrollment");
  }

  if (enrollment.status === "completed" || enrollment.status === "stopped") {
    throw conflict(`Cannot complete a step on enrollment in status "${enrollment.status}".`);
  }

  const [sequence] = await deps.db
    .select()
    .from(crmSequences)
    .where(and(eq(crmSequences.orgId, orgId), eq(crmSequences.id, enrollment.sequenceId)))
    .limit(1);

  if (!sequence) {
    throw notFound("Sequence");
  }

  const steps = parseSteps(sequence.stepsJson);
  const businessHours = parseBusinessHours(sequence.businessHoursJson);
  const now = deps.now();
  const completedStep = steps[enrollment.currentStepIndex] ?? null;
  const nextIndex = enrollment.currentStepIndex + 1;

  if (nextIndex >= steps.length) {
    await deps.db
      .update(crmSequenceEnrollments)
      .set({
        status: "completed",
        currentStepIndex: nextIndex,
        nextDueAt: null,
        pausedAt: null,
        remainingMsAtPause: null,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(crmSequenceEnrollments.orgId, orgId),
          eq(crmSequenceEnrollments.id, enrollmentId),
        ),
      );

    await appendContactTimelineEvent(deps, {
      orgId,
      contactId: enrollment.contactId,
      kind: "sequence.completed",
      title: `Completed sequence: ${sequence.name}`,
      summary: completedStep
        ? `Finished final step: ${completedStep.title}`
        : "Finished final sequence step.",
      metadata: {
        sequenceId: sequence.id,
        enrollmentId: enrollment.id,
        completedStepId: completedStep?.id ?? null,
        currentStepIndex: nextIndex,
      },
      actorId: actorId ?? null,
      occurredAt: now,
    });

    return {
      completedSequence: true,
      currentStepIndex: nextIndex,
      nextDueAt: null,
    };
  }

  const nextStep = steps[nextIndex]!;
  const rawNextMs = now.getTime() + Math.max(0, nextStep.delayMs);
  const snappedNextMs = snapIntoBusinessHours(rawNextMs, sequence.timezone, businessHours);
  const nextDueAt = new Date(snappedNextMs);

  await deps.db
    .update(crmSequenceEnrollments)
    .set({
      status: "active",
      currentStepIndex: nextIndex,
      nextDueAt,
      pausedAt: null,
      remainingMsAtPause: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(crmSequenceEnrollments.orgId, orgId),
        eq(crmSequenceEnrollments.id, enrollmentId),
      ),
    );

  await enqueue(
    deps,
    "crm.sequence_step",
    {
      orgId,
      enrollmentId: enrollment.id,
      expectedStepIndex: nextIndex,
    },
    {
      orgId,
      delayMs: Math.max(0, snappedNextMs - now.getTime()),
    },
  );

  await appendContactTimelineEvent(deps, {
    orgId,
    contactId: enrollment.contactId,
    kind: "sequence.step_completed",
    title: completedStep
      ? `Completed step: ${completedStep.title}`
      : `Completed step ${enrollment.currentStepIndex + 1}`,
    summary: `Next step scheduled: ${nextStep.title}`,
    metadata: {
      sequenceId: sequence.id,
      enrollmentId: enrollment.id,
      completedStepId: completedStep?.id ?? null,
      nextStepId: nextStep.id,
      nextStepKind: nextStep.kind,
      currentStepIndex: nextIndex,
      nextDueAt: nextDueAt.toISOString(),
    },
    actorId: actorId ?? null,
    occurredAt: now,
  });

  return {
    completedSequence: false,
    currentStepIndex: nextIndex,
    nextDueAt,
  };
}

/**
 * Registers the `crm.sequence_step` durable job handler on `jobs.ts`.
 */
export function registerSequenceStepJob(): void {
  registerJob("crm.sequence_step", async (deps, rawPayload) => {
    if (!rawPayload || typeof rawPayload !== "object") return;
    const payload = rawPayload as Record<string, unknown>;
    if (typeof payload.orgId !== "string" || typeof payload.enrollmentId !== "string") {
      return;
    }

    const [enrollment] = await deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(
        and(
          eq(crmSequenceEnrollments.orgId, payload.orgId),
          eq(crmSequenceEnrollments.id, payload.enrollmentId),
        ),
      )
      .limit(1);

    if (!enrollment || enrollment.status !== "active") {
      return;
    }

    if (
      typeof payload.expectedStepIndex === "number" &&
      enrollment.currentStepIndex !== payload.expectedStepIndex
    ) {
      return;
    }

    const now = deps.now();
    if (enrollment.nextDueAt && enrollment.nextDueAt.getTime() > now.getTime()) {
      return;
    }

    const [sequence] = await deps.db
      .select()
      .from(crmSequences)
      .where(and(eq(crmSequences.orgId, payload.orgId), eq(crmSequences.id, enrollment.sequenceId)))
      .limit(1);

    if (!sequence || sequence.status !== "active") {
      return;
    }

    const steps = parseSteps(sequence.stepsJson);
    const step = steps[enrollment.currentStepIndex];
    if (!step) {
      return;
    }

    if (step.kind === "wait") {
      await completeEnrollmentStep(deps, payload.orgId, enrollment.id);
      return;
    }

    await appendContactTimelineEvent(deps, {
      orgId: payload.orgId,
      contactId: enrollment.contactId,
      kind: "sequence.step_due",
      title: `Follow-up due: ${step.title}`,
      summary: `Step ${enrollment.currentStepIndex + 1} of ${steps.length} in ${sequence.name} is ready.`,
      metadata: {
        sequenceId: sequence.id,
        enrollmentId: enrollment.id,
        stepId: step.id,
        stepKind: step.kind,
        currentStepIndex: enrollment.currentStepIndex,
      },
      actorId: null,
      occurredAt: now,
    });

    try {
      const [contactRow] = await deps.db
        .select({
          name: contacts.name,
          phone: contacts.phone,
          phoneE164: contacts.phoneE164,
          email: contacts.email,
          ownerUserId: contacts.ownerUserId,
        })
        .from(contacts)
        .where(
          and(
            eq(contacts.orgId, payload.orgId),
            eq(contacts.id, enrollment.contactId),
          ),
        )
        .limit(1);
      const recipientId = contactRow?.ownerUserId || enrollment.enrolledBy;
      if (recipientId) {
        const [recipientRow] = await deps.db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, recipientId))
          .limit(1);
        if (recipientRow) {
          const leadLabel =
            contactRow?.name?.trim() ||
            contactRow?.phoneE164 ||
            contactRow?.phone ||
            contactRow?.email ||
            "Lead";
          await notify(deps, payload.orgId, recipientId, {
            type: "sequence.step_due",
            entityType: "lead",
            entityId: enrollment.contactId,
            title: `Follow-up due for ${leadLabel}: ${step.title}`,
          });
        }
      }
    } catch {
      // Non-blocking alert.
    }
  });
}
