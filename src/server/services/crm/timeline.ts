import { and, desc, eq, or } from "drizzle-orm";
import type { Deps } from "../../context";
import { contactTimelineEvents, contacts } from "../../db/schema";
import { newId } from "../../lib/crypto";
import { inIds } from "../../lib/sql-chunks";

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
