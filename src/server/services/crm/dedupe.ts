import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { DedupeOutcome } from "@/shared/lead-contracts";
import type { Deps } from "../../context";
import { contacts, leadDedupeOutcomes, leadEvents } from "../../db/schema";
import { newId } from "../../lib/crypto";
import { HttpError, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { assignLead } from "./assignment";
import { appendContactTimelineEvent } from "./timeline";

export interface DedupeResult {
  outcome: DedupeOutcome;
  dedupeOutcomeId: string;
  canonicalContactId: string;
  matchedContactId: string | null;
  matchReason: string | null;
}

function liveCanonicalFilter(orgId: string, excludeContactId: string) {
  return and(
    eq(contacts.orgId, orgId),
    isNull(contacts.deletedAt),
    ne(contacts.id, excludeContactId),
    or(isNull(contacts.canonicalContactId), eq(contacts.canonicalContactId, contacts.id)),
  );
}

/**
 * Deterministic lead deduplication (C2 / I2 / I3):
 * - Rule 1: Exact `phoneE164` match on a live canonical contact -> automatic MERGED.
 * - Rule 2: Exact lowercase `email` match (when phone did not match) -> REVIEW queue,
 *   blocking auto-assignment until resolved.
 * - Rule 3: No match -> DEDUPED_NEW.
 */
export async function runDeterministicDedupe(
  deps: Deps,
  input: {
    orgId: string;
    leadEventId: string;
    incomingContactId: string;
    phoneE164: string | null;
    email: string | null;
    name?: string;
    displayName?: string | null;
    notes?: string;
  },
): Promise<DedupeResult> {
  const now = deps.now();
  const dedupeOutcomeId = newId("ldo");
  const normalizedEmail = input.email?.trim().toLowerCase() || null;

  // Rule 1 (C2 / I2): exact phoneE164 match -> auto MERGED.
  if (input.phoneE164) {
    const [matched] = await deps.db
      .select()
      .from(contacts)
      .where(
        and(
          liveCanonicalFilter(input.orgId, input.incomingContactId),
          eq(contacts.phoneE164, input.phoneE164),
        ),
      )
      .limit(1);

    if (matched) {
      await deps.db
        .update(contacts)
        .set({
          leadState: "DEDUPED_MERGED",
          canonicalContactId: matched.id,
          updatedAt: now,
        })
        .where(
          and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.incomingContactId)),
        );

      // Enrich empty fields on the surviving canonical contact.
      const enrich: Partial<typeof contacts.$inferInsert> = {};
      const incomingName = input.name?.trim();
      if (!matched.name.trim() && incomingName) {
        enrich.name = incomingName;
      }
      const incomingDisplayName = input.displayName?.trim();
      if (!matched.displayName?.trim() && incomingDisplayName) {
        enrich.displayName = incomingDisplayName;
      }
      if (!matched.email && normalizedEmail) {
        const [emailOwner] = await deps.db
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              liveCanonicalFilter(input.orgId, matched.id),
              sql`lower(${contacts.email}) = ${normalizedEmail}`,
            ),
          )
          .limit(1);
        if (!emailOwner) {
          enrich.email = normalizedEmail;
        }
      }
      const incomingNotes = input.notes?.trim();
      if (incomingNotes) {
        if (!matched.notes.trim()) {
          enrich.notes = incomingNotes;
        } else if (!matched.notes.includes(incomingNotes)) {
          enrich.notes = `${matched.notes}\n${incomingNotes}`;
        }
      }

      if (Object.keys(enrich).length > 0) {
        await deps.db
          .update(contacts)
          .set({ ...enrich, updatedAt: now })
          .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, matched.id)));
      }

      await deps.db.insert(leadDedupeOutcomes).values({
        id: dedupeOutcomeId,
        orgId: input.orgId,
        leadEventId: input.leadEventId,
        incomingContactId: input.incomingContactId,
        matchedContactId: matched.id,
        outcome: "MERGED",
        matchReason: "phone_e164",
        status: "resolved",
        resolvedBy: "system",
        resolvedAt: now,
        resolution: "auto_merge_phone",
        createdAt: now,
      });

      await appendContactTimelineEvent(deps, {
        orgId: input.orgId,
        contactId: matched.id,
        kind: "lead.dedupe_merged",
        title: "Duplicate lead merged by phone",
        summary: `Merged incoming lead ${input.incomingContactId} on ${input.phoneE164}`,
        metadata: {
          dedupeOutcomeId,
          leadEventId: input.leadEventId,
          incomingContactId: input.incomingContactId,
          matchedContactId: matched.id,
          matchReason: "phone_e164",
        },
        actorId: null,
        occurredAt: now,
      });

      return {
        outcome: "MERGED",
        dedupeOutcomeId,
        canonicalContactId: matched.id,
        matchedContactId: matched.id,
        matchReason: "phone_e164",
      };
    }
  }

  // Rule 2 (C2 / I3): exact lowercase email match -> REVIEW queue (blocks assignment).
  if (normalizedEmail) {
    const [matched] = await deps.db
      .select()
      .from(contacts)
      .where(
        and(
          liveCanonicalFilter(input.orgId, input.incomingContactId),
          sql`lower(${contacts.email}) = ${normalizedEmail}`,
        ),
      )
      .limit(1);

    if (matched) {
      // Keep canonicalContactId as "__review__" while in review so contacts_org_email_uq
      // does not collide with the existing canonical contact holding the same email.
      await deps.db
        .update(contacts)
        .set({
          leadState: "DEDUPE_REVIEW",
          canonicalContactId: "__review__",
          updatedAt: now,
        })
        .where(
          and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.incomingContactId)),
        );

      await deps.db.insert(leadDedupeOutcomes).values({
        id: dedupeOutcomeId,
        orgId: input.orgId,
        leadEventId: input.leadEventId,
        incomingContactId: input.incomingContactId,
        matchedContactId: matched.id,
        outcome: "REVIEW",
        matchReason: "email_only",
        status: "open",
        resolvedBy: null,
        resolvedAt: null,
        resolution: null,
        createdAt: now,
      });

      await appendContactTimelineEvent(deps, {
        orgId: input.orgId,
        contactId: input.incomingContactId,
        kind: "lead.dedupe_review",
        title: "Lead held for duplicate review",
        summary: `Matched existing contact ${matched.id} by email (${normalizedEmail})`,
        metadata: {
          dedupeOutcomeId,
          leadEventId: input.leadEventId,
          incomingContactId: input.incomingContactId,
          matchedContactId: matched.id,
          matchReason: "email_only",
        },
        actorId: null,
        occurredAt: now,
      });

      return {
        outcome: "REVIEW",
        dedupeOutcomeId,
        canonicalContactId: input.incomingContactId,
        matchedContactId: matched.id,
        matchReason: "email_only",
      };
    }
  }

  // Rule 3: new canonical lead.
  await deps.db
    .update(contacts)
    .set({
      leadState: "DEDUPED_NEW",
      canonicalContactId: input.incomingContactId,
      updatedAt: now,
    })
    .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.incomingContactId)));

  await deps.db.insert(leadDedupeOutcomes).values({
    id: dedupeOutcomeId,
    orgId: input.orgId,
    leadEventId: input.leadEventId,
    incomingContactId: input.incomingContactId,
    matchedContactId: null,
    outcome: "NEW",
    matchReason: null,
    status: "resolved",
    resolvedBy: "system",
    resolvedAt: now,
    resolution: "new",
    createdAt: now,
  });

  return {
    outcome: "NEW",
    dedupeOutcomeId,
    canonicalContactId: input.incomingContactId,
    matchedContactId: null,
    matchReason: null,
  };
}

/**
 * Lists open email-only duplicate review items for an organization.
 */
export async function listDedupeReviewQueue(
  deps: Deps,
  orgId: string,
): Promise<
  Array<{
    id: string;
    incomingContact: typeof contacts.$inferSelect | null;
    matchedContact: typeof contacts.$inferSelect | null;
    matchReason: string | null;
    createdAt: string;
  }>
> {
  const outcomes = await deps.db
    .select()
    .from(leadDedupeOutcomes)
    .where(
      and(
        eq(leadDedupeOutcomes.orgId, orgId),
        eq(leadDedupeOutcomes.outcome, "REVIEW"),
        eq(leadDedupeOutcomes.status, "open"),
      ),
    )
    .orderBy(desc(leadDedupeOutcomes.createdAt));

  if (outcomes.length === 0) return [];

  const contactIdSet = new Set<string>();
  for (const row of outcomes) {
    contactIdSet.add(row.incomingContactId);
    if (row.matchedContactId) contactIdSet.add(row.matchedContactId);
  }

  const contactRows = await deps.db
    .select()
    .from(contacts)
    .where(
      and(eq(contacts.orgId, orgId), inIds(contacts.id, [...contactIdSet])),
    );
  const byId = new Map(contactRows.map((c) => [c.id, c]));

  return outcomes.map((row) => ({
    id: row.id,
    incomingContact: byId.get(row.incomingContactId) ?? null,
    matchedContact: row.matchedContactId ? (byId.get(row.matchedContactId) ?? null) : null,
    matchReason: row.matchReason ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Resolves an open dedupe review queue item by either merging into the matched contact
 * or promoting the incoming contact to an independent canonical lead and running assignment.
 */
export async function resolveDedupeReview(
  deps: Deps,
  input: {
    orgId: string;
    outcomeId: string;
    resolution: "merge" | "keep_separate";
    resolvedBy: string;
  },
): Promise<{
  ok: true;
  canonicalContactId: string;
  resolution: "merge" | "keep_separate";
}> {
  const [outcome] = await deps.db
    .select()
    .from(leadDedupeOutcomes)
    .where(
      and(
        eq(leadDedupeOutcomes.orgId, input.orgId),
        eq(leadDedupeOutcomes.id, input.outcomeId),
      ),
    )
    .limit(1);

  if (!outcome) {
    throw notFound("Dedupe review item");
  }

  if (outcome.status === "resolved") {
    throw new HttpError(409, "already_resolved", "Dedupe review item is already resolved.");
  }

  const [incoming] = await deps.db
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, input.orgId),
        eq(contacts.id, outcome.incomingContactId),
      ),
    )
    .limit(1);

  if (!incoming) {
    throw notFound("Incoming contact");
  }

  const now = deps.now();

  if (input.resolution === "merge") {
    if (!outcome.matchedContactId) {
      throw new HttpError(400, "bad_request", "No matched contact exists to merge into.");
    }

    const [matched] = await deps.db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, input.orgId),
          eq(contacts.id, outcome.matchedContactId),
        ),
      )
      .limit(1);

    if (!matched) {
      throw notFound("Matched contact");
    }

    await deps.db
      .update(contacts)
      .set({
        canonicalContactId: matched.id,
        leadState: "DEDUPED_MERGED",
        updatedAt: now,
      })
      .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, incoming.id)));

    const enrich: Partial<typeof contacts.$inferInsert> = {};
    // Preserve a follow-up set from an older client while the lead was in review.
    if (!matched.followUpAt && incoming.followUpAt) enrich.followUpAt = incoming.followUpAt;
    if (!matched.name.trim() && incoming.name.trim()) {
      enrich.name = incoming.name.trim();
    }
    if (!matched.displayName?.trim() && incoming.displayName?.trim()) {
      enrich.displayName = incoming.displayName.trim();
    }
    if (!matched.phone && incoming.phone) {
      enrich.phone = incoming.phone;
    }
    if (!matched.phoneE164 && incoming.phoneE164) {
      const [phoneOwner] = await deps.db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            liveCanonicalFilter(input.orgId, matched.id),
            eq(contacts.phoneE164, incoming.phoneE164),
          ),
        )
        .limit(1);
      if (!phoneOwner) {
        enrich.phoneE164 = incoming.phoneE164;
      }
    }
    if (!matched.whatsappId && incoming.whatsappId) {
      enrich.whatsappId = incoming.whatsappId;
    }
    if (incoming.notes.trim()) {
      if (!matched.notes.trim()) {
        enrich.notes = incoming.notes.trim();
      } else if (!matched.notes.includes(incoming.notes.trim())) {
        enrich.notes = `${matched.notes}\n${incoming.notes.trim()}`;
      }
    }

    if (Object.keys(enrich).length > 0) {
      await deps.db
        .update(contacts)
        .set({ ...enrich, updatedAt: now })
        .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, matched.id)));
    }

    await deps.db
      .update(leadDedupeOutcomes)
      .set({
        status: "resolved",
        resolution: "merge",
        resolvedBy: input.resolvedBy,
        resolvedAt: now,
      })
      .where(eq(leadDedupeOutcomes.id, outcome.id));

    await deps.db
      .update(leadEvents)
      .set({
        canonicalContactId: matched.id,
        status: "deduped_merged",
      })
      .where(
        and(eq(leadEvents.orgId, input.orgId), eq(leadEvents.id, outcome.leadEventId)),
      );

    await appendContactTimelineEvent(deps, {
      orgId: input.orgId,
      contactId: matched.id,
      kind: "lead.dedupe_resolved",
      title: "Duplicate review resolved: merged",
      summary: `Merged contact ${incoming.id} into ${matched.id}`,
      metadata: {
        outcomeId: outcome.id,
        incomingContactId: incoming.id,
        matchedContactId: matched.id,
        resolution: "merge",
      },
      actorId: input.resolvedBy,
      occurredAt: now,
    });

    return {
      ok: true,
      canonicalContactId: matched.id,
      resolution: "merge",
    };
  }

  // resolution === "keep_separate"
  const updateFields: Partial<typeof contacts.$inferInsert> = {
    canonicalContactId: incoming.id,
    leadState: "DEDUPED_NEW",
    updatedAt: now,
  };

  if (incoming.email) {
    const normalizedEmail = incoming.email.trim().toLowerCase();
    const [emailConflict] = await deps.db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          liveCanonicalFilter(input.orgId, incoming.id),
          sql`lower(${contacts.email}) = ${normalizedEmail}`,
        ),
      )
      .limit(1);

    if (emailConflict) {
      updateFields.email = null;
      const sharedNote = `Shared email: ${incoming.email}`;
      if (!incoming.notes.includes(sharedNote)) {
        updateFields.notes = incoming.notes.trim()
          ? `${incoming.notes.trim()}\n${sharedNote}`
          : sharedNote;
      }
    }
  }

  if (incoming.phoneE164) {
    const [phoneConflict] = await deps.db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          liveCanonicalFilter(input.orgId, incoming.id),
          eq(contacts.phoneE164, incoming.phoneE164),
        ),
      )
      .limit(1);

    if (phoneConflict) {
      updateFields.phoneE164 = null;
    }
  }

  await deps.db
    .update(contacts)
    .set(updateFields)
    .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, incoming.id)));

  await deps.db
    .update(leadDedupeOutcomes)
    .set({
      status: "resolved",
      resolution: "keep_separate",
      resolvedBy: input.resolvedBy,
      resolvedAt: now,
    })
    .where(eq(leadDedupeOutcomes.id, outcome.id));

  await appendContactTimelineEvent(deps, {
    orgId: input.orgId,
    contactId: incoming.id,
    kind: "lead.dedupe_resolved",
    title: "Duplicate review resolved: kept separate",
    summary: `Promoted ${incoming.id} to an independent canonical contact`,
    metadata: {
      outcomeId: outcome.id,
      incomingContactId: incoming.id,
      matchedContactId: outcome.matchedContactId,
      resolution: "keep_separate",
    },
    actorId: input.resolvedBy,
    occurredAt: now,
  });

  const assigned = await assignLead(deps, {
    orgId: input.orgId,
    contactId: incoming.id,
    source: incoming.leadSource ?? undefined,
    subteamId: incoming.subteamId,
  });

  await deps.db
    .update(leadEvents)
    .set({
      canonicalContactId: incoming.id,
      status: assigned.assignedUserId ? "assigned" : "deduped_new",
    })
    .where(
      and(eq(leadEvents.orgId, input.orgId), eq(leadEvents.id, outcome.leadEventId)),
    );

  return {
    ok: true,
    canonicalContactId: incoming.id,
    resolution: "keep_separate",
  };
}
