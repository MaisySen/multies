import { and, asc, eq, isNull } from "drizzle-orm";
import {
  isWithinWorkingHours,
  type WorkingHoursWindow,
} from "@/shared/lead-contracts";
import type { Deps } from "../../context";
import {
  contacts,
  leadAssignmentRules,
  leadAssignments,
  memberDutyStatus,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { HttpError } from "../../lib/errors";
import { enqueue, registerJob } from "../jobs";
import { appendContactTimelineEvent } from "./timeline";

function safeParseObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function safeParseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

function safeParseWorkingHours(raw: string | null | undefined): WorkingHoursWindow | null {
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
    return {
      days: obj.days.filter((d): d is number => typeof d === "number"),
      startHour: obj.startHour,
      endHour: obj.endHour,
    };
  } catch {
    return null;
  }
}

function isMemberOnDutyNow(
  userId: string,
  dutyMap: Map<string, typeof memberDutyStatus.$inferSelect>,
  now: Date,
): boolean {
  const duty = dutyMap.get(userId);
  if (!duty) return true;
  if (duty.onDuty === false) return false;
  const hours = safeParseWorkingHours(duty.workingHoursJson);
  return isWithinWorkingHours(now, duty.timezone || "UTC", hours);
}

function ruleMatchesLead(
  rule: typeof leadAssignmentRules.$inferSelect,
  input: {
    source?: string;
    subteamId?: string | null;
    payload?: Record<string, unknown>;
  },
): boolean {
  if (rule.subteamId && input.subteamId !== rule.subteamId) {
    return false;
  }

  const conditions = safeParseObject(rule.conditionsJson);
  for (const [key, expected] of Object.entries(conditions)) {
    if (expected === undefined || expected === null || expected === "") continue;

    let actual: unknown;
    if (key === "source") {
      actual = input.source ?? input.payload?.source;
    } else if (key === "subteamId") {
      actual = input.subteamId ?? input.payload?.subteamId;
    } else {
      actual = input.payload?.[key];
    }

    if (Array.isArray(expected)) {
      const matched = expected.some((candidate) =>
        typeof candidate === "string" && typeof actual === "string"
          ? candidate.toLowerCase() === actual.toLowerCase()
          : candidate === actual,
      );
      if (!matched) return false;
    } else if (typeof expected === "string" && typeof actual === "string") {
      if (expected.toLowerCase() !== actual.toLowerCase()) return false;
    } else if (actual !== expected) {
      return false;
    }
  }

  return true;
}

/**
 * Sets or updates a member's duty status and working hours window (C3).
 */
export async function setMemberDutyStatus(
  deps: Deps,
  input: {
    orgId: string;
    userId: string;
    onDuty: boolean;
    subteamId?: string | null;
    timezone?: string;
    workingHours?: WorkingHoursWindow | null;
  },
): Promise<{ ok: true; onDuty: boolean }> {
  const now = deps.now();
  const [existing] = await deps.db
    .select()
    .from(memberDutyStatus)
    .where(and(eq(memberDutyStatus.orgId, input.orgId), eq(memberDutyStatus.userId, input.userId)))
    .limit(1);

  const subteamId =
    input.subteamId !== undefined ? input.subteamId : (existing?.subteamId ?? null);
  const timezone =
    input.timezone !== undefined ? input.timezone : (existing?.timezone ?? "UTC");
  const workingHoursJson =
    input.workingHours !== undefined
      ? input.workingHours
        ? JSON.stringify(input.workingHours)
        : null
      : (existing?.workingHoursJson ?? null);

  await deps.db
    .insert(memberDutyStatus)
    .values({
      orgId: input.orgId,
      userId: input.userId,
      onDuty: input.onDuty,
      subteamId,
      timezone,
      workingHoursJson,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [memberDutyStatus.orgId, memberDutyStatus.userId],
      set: {
        onDuty: input.onDuty,
        subteamId,
        timezone,
        workingHoursJson,
        updatedAt: now,
      },
    });

  return { ok: true, onDuty: input.onDuty };
}

/**
 * Lists all member duty statuses configured for an organization.
 */
export async function listMemberDutyStatuses(
  deps: Deps,
  orgId: string,
): Promise<Array<typeof memberDutyStatus.$inferSelect>> {
  return deps.db
    .select()
    .from(memberDutyStatus)
    .where(eq(memberDutyStatus.orgId, orgId))
    .orderBy(asc(memberDutyStatus.userId));
}

/**
 * Creates a priority lead assignment rule (C3).
 */
export async function createAssignmentRule(
  deps: Deps,
  input: {
    orgId: string;
    name: string;
    priority?: number;
    enabled?: boolean;
    conditions?: Record<string, unknown>;
    strategy?: "round_robin" | "weighted" | "specific";
    memberIds: string[];
    weights?: Record<string, number>;
    subteamId?: string | null;
    escalationMinutes?: number | null;
    escalationUserId?: string | null;
  },
): Promise<{ id: string }> {
  const name = input.name?.trim();
  if (!name) {
    throw new HttpError(400, "bad_request", "Assignment rule name is required.");
  }

  const id = newId("lar");
  const now = deps.now();

  await deps.db.insert(leadAssignmentRules).values({
    id,
    orgId: input.orgId,
    name,
    priority: input.priority ?? 100,
    enabled: input.enabled ?? true,
    conditionsJson: JSON.stringify(input.conditions ?? {}),
    strategy: input.strategy ?? "round_robin",
    memberIdsJson: JSON.stringify(input.memberIds ?? []),
    weightsJson: JSON.stringify(input.weights ?? {}),
    subteamId: input.subteamId ?? null,
    escalationMinutes: input.escalationMinutes ?? null,
    escalationUserId: input.escalationUserId ?? null,
    cursorIndex: 0,
    createdAt: now,
    updatedAt: now,
  });

  return { id };
}

/**
 * Lists lead assignment rules ordered by ascending priority.
 */
export async function listAssignmentRules(
  deps: Deps,
  orgId: string,
): Promise<Array<typeof leadAssignmentRules.$inferSelect>> {
  return deps.db
    .select()
    .from(leadAssignmentRules)
    .where(eq(leadAssignmentRules.orgId, orgId))
    .orderBy(asc(leadAssignmentRules.priority), asc(leadAssignmentRules.createdAt));
}

/**
 * Deletes a lead assignment rule by ID within the organization.
 */
export async function deleteAssignmentRule(
  deps: Deps,
  orgId: string,
  ruleId: string,
): Promise<{ ok: true }> {
  await deps.db
    .delete(leadAssignmentRules)
    .where(and(eq(leadAssignmentRules.orgId, orgId), eq(leadAssignmentRules.id, ruleId)));
  return { ok: true };
}

/**
 * Evaluates enabled assignment rules in priority order, skips off-duty and out-of-hours
 * members deterministically, assigns the lead, records audit history, and schedules
 * uncontacted escalation if configured (C3).
 */
export async function assignLead(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    source?: string;
    subteamId?: string | null;
    payload?: Record<string, unknown>;
  },
): Promise<{
  assignedUserId: string | null;
  ruleId: string | null;
  skippedOffDuty: string[];
  escalated: boolean;
}> {
  const now = deps.now();

  const rules = await deps.db
    .select()
    .from(leadAssignmentRules)
    .where(
      and(
        eq(leadAssignmentRules.orgId, input.orgId),
        eq(leadAssignmentRules.enabled, true),
      ),
    )
    .orderBy(asc(leadAssignmentRules.priority), asc(leadAssignmentRules.createdAt));

  if (rules.length === 0) {
    return {
      assignedUserId: null,
      ruleId: null,
      skippedOffDuty: [],
      escalated: false,
    };
  }

  const dutyRows = await listMemberDutyStatuses(deps, input.orgId);
  const dutyMap = new Map(dutyRows.map((row) => [row.userId, row]));

  const skippedSet = new Set<string>();

  for (const rule of rules) {
    if (!ruleMatchesLead(rule, input)) continue;

    const candidates = safeParseStringArray(rule.memberIdsJson);
    const eligible: string[] = [];

    for (const memberId of candidates) {
      if (isMemberOnDutyNow(memberId, dutyMap, now)) {
        eligible.push(memberId);
      } else {
        skippedSet.add(memberId);
      }
    }

    let chosenUserId: string | null = null;
    let escalated = false;
    let nextCursor = rule.cursorIndex;

    if (eligible.length > 0) {
      const cursor = Math.max(0, rule.cursorIndex);
      if (rule.strategy === "specific") {
        chosenUserId = eligible[0];
        nextCursor = cursor + 1;
      } else if (rule.strategy === "weighted") {
        const weights = safeParseObject(rule.weightsJson);
        const slots: string[] = [];
        for (const memberId of eligible) {
          const rawWeight = Number(weights[memberId] ?? 1);
          const count = Number.isFinite(rawWeight)
            ? Math.max(1, Math.min(100, Math.floor(rawWeight)))
            : 1;
          for (let i = 0; i < count; i++) {
            slots.push(memberId);
          }
        }
        chosenUserId = slots[cursor % slots.length] ?? eligible[0];
        nextCursor = cursor + 1;
      } else {
        // round_robin
        chosenUserId = eligible[cursor % eligible.length] ?? eligible[0];
        nextCursor = cursor + 1;
      }
    } else if (rule.escalationUserId) {
      if (isMemberOnDutyNow(rule.escalationUserId, dutyMap, now)) {
        chosenUserId = rule.escalationUserId;
        escalated = true;
      } else {
        skippedSet.add(rule.escalationUserId);
      }
    }

    if (!chosenUserId) continue;

    const skippedOffDuty = [...skippedSet];

    await deps.db
      .update(leadAssignmentRules)
      .set({ cursorIndex: nextCursor, updatedAt: now })
      .where(eq(leadAssignmentRules.id, rule.id));

    await deps.db
      .update(contacts)
      .set({
        ownerUserId: chosenUserId,
        leadState: "ASSIGNED",
        assignedAt: now,
        updatedAt: now,
      })
      .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.contactId)));

    await deps.db.insert(leadAssignments).values({
      id: newId("las"),
      orgId: input.orgId,
      contactId: input.contactId,
      ruleId: rule.id,
      assigneeUserId: chosenUserId,
      reason: escalated ? "escalation" : "rule",
      skippedOffDutyJson: JSON.stringify(skippedOffDuty),
      escalatedFromUserId: null,
      assignedAt: now,
    });

    await appendContactTimelineEvent(deps, {
      orgId: input.orgId,
      contactId: input.contactId,
      kind: "lead.assigned",
      title: escalated ? "Lead escalated and assigned" : "Lead assigned",
      summary: `Assigned to ${chosenUserId} via rule "${rule.name}"`,
      metadata: {
        assigneeUserId: chosenUserId,
        ruleId: rule.id,
        ruleName: rule.name,
        strategy: rule.strategy,
        skippedOffDuty,
        escalated,
      },
      actorId: null,
      occurredAt: now,
    });

    if (!escalated && rule.escalationMinutes && rule.escalationMinutes > 0) {
      await enqueue(
        deps,
        "crm.escalation_check",
        {
          orgId: input.orgId,
          contactId: input.contactId,
          ruleId: rule.id,
          originalAssigneeId: chosenUserId,
        },
        {
          orgId: input.orgId,
          delayMs: rule.escalationMinutes * 60_000,
        },
      );
    }

    return {
      assignedUserId: chosenUserId,
      ruleId: rule.id,
      skippedOffDuty,
      escalated,
    };
  }

  return {
    assignedUserId: null,
    ruleId: null,
    skippedOffDuty: [...skippedSet],
    escalated: false,
  };
}

/**
 * Checks whether an assigned lead has remained uncontacted past the rule's escalation window.
 * If `firstResponseAt` is still null and the owner has not changed, reassigns to the rule's
 * escalation user or the next on-duty candidate.
 */
export async function checkUncontactedEscalation(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    ruleId: string;
    originalAssigneeId: string;
  },
): Promise<{ escalated: boolean; newAssigneeId: string | null }> {
  const [contact] = await deps.db
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, input.orgId),
        eq(contacts.id, input.contactId),
        isNull(contacts.deletedAt),
      ),
    )
    .limit(1);

  if (!contact) {
    return { escalated: false, newAssigneeId: null };
  }

  if (contact.firstResponseAt !== null || contact.ownerUserId !== input.originalAssigneeId) {
    return { escalated: false, newAssigneeId: null };
  }

  const [rule] = await deps.db
    .select()
    .from(leadAssignmentRules)
    .where(
      and(
        eq(leadAssignmentRules.orgId, input.orgId),
        eq(leadAssignmentRules.id, input.ruleId),
      ),
    )
    .limit(1);

  if (!rule) {
    return { escalated: false, newAssigneeId: null };
  }

  const now = deps.now();
  const dutyRows = await listMemberDutyStatuses(deps, input.orgId);
  const dutyMap = new Map(dutyRows.map((row) => [row.userId, row]));

  const skippedOffDuty: string[] = [];
  let newAssigneeId: string | null = null;

  if (rule.escalationUserId && rule.escalationUserId !== input.originalAssigneeId) {
    if (isMemberOnDutyNow(rule.escalationUserId, dutyMap, now)) {
      newAssigneeId = rule.escalationUserId;
    } else {
      skippedOffDuty.push(rule.escalationUserId);
    }
  }

  if (!newAssigneeId) {
    const candidates = safeParseStringArray(rule.memberIdsJson).filter(
      (id) => id !== input.originalAssigneeId,
    );
    for (const memberId of candidates) {
      if (isMemberOnDutyNow(memberId, dutyMap, now)) {
        newAssigneeId = memberId;
        break;
      }
      skippedOffDuty.push(memberId);
    }
  }

  if (!newAssigneeId) {
    return { escalated: false, newAssigneeId: null };
  }

  await deps.db
    .update(contacts)
    .set({
      ownerUserId: newAssigneeId,
      leadState: "ASSIGNED",
      assignedAt: now,
      updatedAt: now,
    })
    .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.contactId)));

  await deps.db.insert(leadAssignments).values({
    id: newId("las"),
    orgId: input.orgId,
    contactId: input.contactId,
    ruleId: rule.id,
    assigneeUserId: newAssigneeId,
    reason: "escalation",
    skippedOffDutyJson: JSON.stringify(skippedOffDuty),
    escalatedFromUserId: input.originalAssigneeId,
    assignedAt: now,
  });

  await appendContactTimelineEvent(deps, {
    orgId: input.orgId,
    contactId: input.contactId,
    kind: "lead.escalated",
    title: "Uncontacted lead escalated",
    summary: `Reassigned from ${input.originalAssigneeId} to ${newAssigneeId} after no response`,
    metadata: {
      ruleId: rule.id,
      originalAssigneeId: input.originalAssigneeId,
      newAssigneeId,
      skippedOffDuty,
    },
    actorId: null,
    occurredAt: now,
  });

  return { escalated: true, newAssigneeId };
}

/**
 * Registers the `crm.escalation_check` durable job handler.
 */
export function registerLeadEscalationJob(): void {
  registerJob("crm.escalation_check", async (deps, rawPayload) => {
    if (!rawPayload || typeof rawPayload !== "object") return;
    const payload = rawPayload as Record<string, unknown>;
    if (
      typeof payload.orgId !== "string" ||
      typeof payload.contactId !== "string" ||
      typeof payload.ruleId !== "string" ||
      typeof payload.originalAssigneeId !== "string"
    ) {
      return;
    }
    await checkUncontactedEscalation(deps, {
      orgId: payload.orgId,
      contactId: payload.contactId,
      ruleId: payload.ruleId,
      originalAssigneeId: payload.originalAssigneeId,
    });
  });
}
