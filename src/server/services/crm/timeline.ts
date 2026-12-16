import { and, desc, eq, or } from "drizzle-orm";
import type { Deps } from "../../context";
import { contactTimelineEvents, contacts } from "../../db/schema";
import { newId } from "../../lib/crypto";
import { HttpError, badRequest, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";

/**
 * Explicit allowlist of manually-logged activity timeline kinds that may be edited inline.
 * System audit, lead intake/dedupe/assignment, and consent ledger events remain strictly immutable (C6 / C9).
 */
export const EDITABLE_MANUAL_TIMELINE_KINDS: ReadonlySet<string> = new Set([
  "activity_note",
  "activity_call",
  "activity_meeting",
  "activity_sms",
  "activity_email",
  "activity_whatsapp",
  "call.logged",
  "note",
  "call",
  "meeting",
  "sms",
  "email",
  "whatsapp",
]);

function parseMetadata(raw: string): Record<string, unknown> {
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

/**
 * Append-only insert into `contact_timeline_events` (C6 / I7).
 */
export async function appendContactTimelineEvent(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    kind: string;
    title: string;
    summary?: string;
    metadata?: Record<string, unknown>;
    actorId?: string | null;
    occurredAt?: Date;
  },
): Promise<{ id: string }> {
  const id = newId("tev");
  const now = deps.now();
  const occurredAt = input.occurredAt ?? now;

  await deps.db.insert(contactTimelineEvents).values({
    id,
    orgId: input.orgId,
    contactId: input.contactId,
    kind: input.kind,
    title: input.title,
    summary: input.summary ?? "",
    metadataJson: JSON.stringify(input.metadata ?? {}),
    actorId: input.actorId ?? null,
    occurredAt,
    createdAt: now,
  });

  return { id };
}

/**
 * Lists timeline events for a contact, resolving its canonical contact and all merged
 * alias contacts so merged identities preserve one unified timeline (C6 / I7).
 */
export async function listContactTimelineEvents(
  deps: Deps,
  orgId: string,
  contactId: string,
  limit = 100,
): Promise<
  Array<{
    id: string;
    kind: string;
    title: string;
    summary: string;
    metadata: Record<string, unknown>;
    actorId: string | null;
    occurredAt: string;
  }>
> {
  const [target] = await deps.db
    .select({ id: contacts.id, canonicalContactId: contacts.canonicalContactId })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)))
    .limit(1);

  const canonicalId =
    target?.canonicalContactId && !target.canonicalContactId.startsWith("__")
      ? target.canonicalContactId
      : contactId;

  const related = await deps.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        or(eq(contacts.id, canonicalId), eq(contacts.canonicalContactId, canonicalId)),
      ),
    );

  const contactIds = new Set<string>([contactId, canonicalId]);
  for (const row of related) {
    contactIds.add(row.id);
  }

  const rows = await deps.db
    .select()
    .from(contactTimelineEvents)
    .where(
      and(
        eq(contactTimelineEvents.orgId, orgId),
        inIds(contactTimelineEvents.contactId, [...contactIds]),
      ),
    )
    .orderBy(desc(contactTimelineEvents.occurredAt), desc(contactTimelineEvents.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    metadata: parseMetadata(row.metadataJson),
    actorId: row.actorId ?? null,
    occurredAt: row.occurredAt.toISOString(),
  }));
}

/**
 * Inline editing for manual activity/note timeline entries only.
 * Rejects system, lead lifecycle, and consent audit events with 403 so C6/C9 remain intact.
 */
export async function updateManualTimelineEvent(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    eventId: string;
    actorId?: string | null;
    title?: string;
    summary?: string;
    metadata?: Record<string, unknown>;
    payload?: Record<string, unknown>;
    notes?: string;
    outcome?: string;
    durationSec?: number | null;
  },
): Promise<{
  id: string;
  contactId: string;
  kind: string;
  title: string;
  summary: string;
  metadata: Record<string, unknown>;
  actorId: string | null;
  occurredAt: string;
}> {
  const [target] = await deps.db
    .select({ id: contacts.id, canonicalContactId: contacts.canonicalContactId })
    .from(contacts)
    .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.contactId)))
    .limit(1);

  if (!target) {
    throw notFound("Contact");
  }

  const canonicalId =
    target.canonicalContactId && !target.canonicalContactId.startsWith("__")
      ? target.canonicalContactId
      : input.contactId;

  const related = await deps.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, input.orgId),
        or(eq(contacts.id, canonicalId), eq(contacts.canonicalContactId, canonicalId)),
      ),
    );

  const contactIds = new Set<string>([input.contactId, canonicalId]);
  for (const row of related) {
    contactIds.add(row.id);
  }

  const [event] = await deps.db
    .select()
    .from(contactTimelineEvents)
    .where(
      and(
        eq(contactTimelineEvents.orgId, input.orgId),
        eq(contactTimelineEvents.id, input.eventId),
        inIds(contactTimelineEvents.contactId, [...contactIds]),
      ),
    )
    .limit(1);

  if (!event) {
    throw notFound("Timeline event");
  }

  if (!EDITABLE_MANUAL_TIMELINE_KINDS.has(event.kind)) {
    throw new HttpError(
      403,
      "timeline_event_immutable",
      `Timeline events of kind "${event.kind}" are immutable and cannot be edited.`,
    );
  }

  const hasSummary = input.summary !== undefined;
  const hasTitle = input.title !== undefined;
  const hasMetaPatch =
    input.metadata !== undefined ||
    input.payload !== undefined ||
    input.notes !== undefined ||
    input.outcome !== undefined ||
    input.durationSec !== undefined;

  if (!hasSummary && !hasTitle && !hasMetaPatch) {
    throw badRequest("Provide summary, title, or metadata fields to update.");
  }

  const nextSummary = hasSummary
    ? input.summary!.trim().slice(0, 5000)
    : event.summary;
  const nextTitle = hasTitle
    ? (input.title!.trim().slice(0, 200) || event.title)
    : event.title;

  const existingMeta = parseMetadata(event.metadataJson);
  const nextMeta: Record<string, unknown> = {
    ...existingMeta,
    ...(input.payload ?? {}),
    ...(input.metadata ?? {}),
    ...(input.notes !== undefined ? { notes: input.notes.trim().slice(0, 5000) } : {}),
    ...(input.outcome !== undefined ? { outcome: input.outcome.trim().slice(0, 80) } : {}),
    ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
    editedAt: deps.now().toISOString(),
    ...(input.actorId ? { editedBy: input.actorId } : {}),
  };

  await deps.db
    .update(contactTimelineEvents)
    .set({
      title: nextTitle,
      summary: nextSummary,
      metadataJson: JSON.stringify(nextMeta),
    })
    .where(
      and(
        eq(contactTimelineEvents.orgId, input.orgId),
        eq(contactTimelineEvents.id, event.id),
      ),
    );

  return {
    id: event.id,
    contactId: event.contactId,
    kind: event.kind,
    title: nextTitle,
    summary: nextSummary,
    metadata: nextMeta,
    actorId: event.actorId ?? null,
    occurredAt: event.occurredAt.toISOString(),
  };
}
