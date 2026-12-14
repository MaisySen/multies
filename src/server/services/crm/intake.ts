import { and, desc, eq } from "drizzle-orm";
import {
  normalizePhoneE164,
  type DedupeOutcome,
  type LeadIntakeInput,
  type LeadState,
} from "@/shared/lead-contracts";
import type { Deps } from "../../context";
import {
  contacts,
  leadAssignments,
  leadDedupeOutcomes,
  leadEvents,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { HttpError } from "../../lib/errors";
import { assignLead } from "./assignment";
import { recordConsent } from "./consent";
import { runDeterministicDedupe } from "./dedupe";
import { appendContactTimelineEvent } from "./timeline";

export interface LeadIntakeResult {
  duplicate: boolean;
  leadEventId: string;
  contactId: string;
  canonicalContactId: string;
  dedupeOutcome: DedupeOutcome;
  leadState: LeadState;
  assignedUserId: string | null;
  skippedOffDuty: string[];
}

function parseSkippedOffDuty(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

/**
 * Idempotent phone-first lead intake (C1 / C2 / C3 / C9).
 * Deduplicates by `(orgId, source, externalEventId)` first, normalizes phone/email,
 * runs deterministic dedupe, records optional consent, and assigns eligible leads.
 */
export async function ingestLead(
  deps: Deps,
  orgId: string,
  input: LeadIntakeInput,
): Promise<LeadIntakeResult> {
  const source = input.source?.trim();
  const externalEventId = input.externalEventId?.trim();
  if (!source || !externalEventId) {
    throw new HttpError(
      422,
      "validation_failed",
      "Both source and externalEventId are required.",
    );
  }

  // C1 Idempotency check on (orgId, source, externalEventId).
  const [existingEvent] = await deps.db
    .select()
    .from(leadEvents)
    .where(
      and(
        eq(leadEvents.orgId, orgId),
        eq(leadEvents.source, source),
        eq(leadEvents.externalEventId, externalEventId),
      ),
    )
    .limit(1);

  if (existingEvent) {
    const [outcomeRow] = await deps.db
      .select()
      .from(leadDedupeOutcomes)
      .where(
        and(
          eq(leadDedupeOutcomes.orgId, orgId),
          eq(leadDedupeOutcomes.leadEventId, existingEvent.id),
        ),
      )
      .limit(1);

    const canonicalContactId =
      existingEvent.canonicalContactId ?? existingEvent.contactId ?? "";
    const contactId = existingEvent.contactId ?? canonicalContactId;

    const [canonicalContact] = canonicalContactId
      ? await deps.db
          .select()
          .from(contacts)
          .where(and(eq(contacts.orgId, orgId), eq(contacts.id, canonicalContactId)))
          .limit(1)
      : [];

    const [latestAssignment] = canonicalContactId
      ? await deps.db
          .select()
          .from(leadAssignments)
          .where(
            and(
              eq(leadAssignments.orgId, orgId),
              eq(leadAssignments.contactId, canonicalContactId),
            ),
          )
          .orderBy(desc(leadAssignments.assignedAt))
          .limit(1)
      : [];

    const dedupeOutcome: DedupeOutcome = outcomeRow?.outcome ?? "NEW";
    const leadState: LeadState =
      dedupeOutcome === "MERGED"
        ? "DEDUPED_MERGED"
        : ((canonicalContact?.leadState as LeadState | undefined) ?? "RECEIVED");

    return {
      duplicate: true,
      leadEventId: existingEvent.id,
      contactId,
      canonicalContactId,
      dedupeOutcome,
      leadState,
      assignedUserId:
        dedupeOutcome === "REVIEW" ? null : (canonicalContact?.ownerUserId ?? null),
      skippedOffDuty: parseSkippedOffDuty(latestAssignment?.skippedOffDutyJson),
    };
  }

  const phoneE164 = normalizePhoneE164(input.phone, input.defaultCountryCode);
  const email = input.email?.trim().toLowerCase() || null;

  if (!phoneE164 && !email) {
    throw new HttpError(
      422,
      "validation_failed",
      "At least one valid phone number or email address is required.",
    );
  }

  const now = deps.now();
  const receivedAt = input.receivedAt ?? now;
  const contactId = newId("con");
  const leadEventId = newId("lev");
  const contactSource: "manual" | "import" = source === "manual" ? "manual" : "import";

  // Insert with canonicalContactId = "__pending__" so unique indexes on canonical
  // email / phoneE164 do not collide before runDeterministicDedupe resolves identity.
  await deps.db.insert(contacts).values({
    id: contactId,
    orgId,
    name: (input.name ?? "").trim(),
    email,
    phone: input.phone?.trim() || phoneE164 || null,
    phoneE164,
    whatsappId: input.whatsappId?.trim() || null,
    notes: (input.notes ?? "").trim(),
    source: contactSource,
    subteamId: input.subteamId ?? null,
    leadState: "RECEIVED",
    leadStatus: "new",
    canonicalContactId: "__pending__",
    leadSource: source,
    leadSourceRef: input.sourceRef ?? externalEventId,
    createdByType: "system",
    createdAt: now,
    updatedAt: now,
  });

  await deps.db.insert(leadEvents).values({
    id: leadEventId,
    orgId,
    source,
    externalEventId,
    contactId,
    canonicalContactId: null,
    payloadJson: JSON.stringify(input.payload ?? {}),
    status: "received",
    receivedAt,
    createdAt: now,
  });

  await appendContactTimelineEvent(deps, {
    orgId,
    contactId,
    kind: "lead.received",
    title: `Lead received from ${source}`,
    summary: input.sourceRef ?? externalEventId,
    metadata: {
      leadEventId,
      source,
      externalEventId,
      phoneE164,
      email,
    },
    actorId: null,
    occurredAt: receivedAt,
  });

  const dedupe = await runDeterministicDedupe(deps, {
    orgId,
    leadEventId,
    incomingContactId: contactId,
    phoneE164,
    email,
    name: input.name,
    notes: input.notes,
  });

  if (input.consent) {
    await recordConsent(deps, {
      orgId,
      contactId: dedupe.canonicalContactId,
      channel: input.consent.channel,
      status: "GRANTED",
      method: input.consent.method,
      sourceRef: input.consent.sourceRef ?? input.sourceRef ?? externalEventId,
      recordedBy: "system",
      recordedAt: receivedAt,
    });
  }

  let leadState: LeadState;
  let assignedUserId: string | null;
  let skippedOffDuty: string[] = [];

  if (dedupe.outcome === "NEW") {
    leadState = "DEDUPED_NEW";
    const assigned = await assignLead(deps, {
      orgId,
      contactId: dedupe.canonicalContactId,
      source,
      subteamId: input.subteamId ?? null,
      payload: input.payload,
    });
    assignedUserId = assigned.assignedUserId;
    skippedOffDuty = assigned.skippedOffDuty;
    if (assignedUserId) {
      leadState = "ASSIGNED";
    }
  } else if (dedupe.outcome === "REVIEW") {
    leadState = "DEDUPE_REVIEW";
    assignedUserId = null;
  } else {
    // MERGED
    leadState = "DEDUPED_MERGED";
    const [canonical] = await deps.db
      .select({ ownerUserId: contacts.ownerUserId, subteamId: contacts.subteamId })
      .from(contacts)
      .where(
        and(eq(contacts.orgId, orgId), eq(contacts.id, dedupe.canonicalContactId)),
      )
      .limit(1);

    if (canonical?.ownerUserId) {
      assignedUserId = canonical.ownerUserId;
    } else {
      const assigned = await assignLead(deps, {
        orgId,
        contactId: dedupe.canonicalContactId,
        source,
        subteamId: input.subteamId ?? canonical?.subteamId ?? null,
        payload: input.payload,
      });
      assignedUserId = assigned.assignedUserId;
      skippedOffDuty = assigned.skippedOffDuty;
    }
  }

  await deps.db
    .update(leadEvents)
    .set({
      contactId,
      canonicalContactId: dedupe.canonicalContactId,
      status: leadState.toLowerCase(),
    })
    .where(eq(leadEvents.id, leadEventId));

  return {
    duplicate: false,
    leadEventId,
    contactId,
    canonicalContactId: dedupe.canonicalContactId,
    dedupeOutcome: dedupe.outcome,
    leadState,
    assignedUserId,
    skippedOffDuty,
  };
}
