import { and, desc, eq, or, sql } from "drizzle-orm";
import {
  OPT_OUT_RE,
  type ConsentChannel,
  type ConsentMethod,
  type ConsentStatus,
} from "@/shared/lead-contracts";
import type { Deps } from "../../context";
import { contactConsents, contacts } from "../../db/schema";
import { newId } from "../../lib/crypto";
import { HttpError } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { appendContactTimelineEvent } from "./timeline";

async function resolveConsentContactIds(
  deps: Deps,
  orgId: string,
  contactId: string,
): Promise<string[]> {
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

  const ids = new Set<string>([contactId, canonicalId]);
  for (const row of related) {
    ids.add(row.id);
  }
  return [...ids];
}

/**
 * Resolves the latest consent state for a contact on a channel.
 * Checks both the requested `channel` and `"all"`, ordering by most recent timestamp and insert order.
 * A `"DENIED"` record on `"all"` blocks any channel unless superseded by a newer `"GRANTED"` record.
 */
export async function getCurrentConsent(
  deps: Deps,
  orgId: string,
  contactId: string,
  channel: ConsentChannel,
): Promise<{
  status: ConsentStatus | "UNKNOWN";
  latestId: string | null;
  method: string | null;
  recordedAt: string | null;
}> {
  const contactIds = await resolveConsentContactIds(deps, orgId, contactId);
  const channels: ConsentChannel[] = channel === "all" ? ["all"] : [channel, "all"];

  const [latest] = await deps.db
    .select()
    .from(contactConsents)
    .where(
      and(
        eq(contactConsents.orgId, orgId),
        inIds(contactConsents.contactId, contactIds),
        inIds(contactConsents.channel, channels),
      ),
    )
    .orderBy(desc(contactConsents.recordedAt), desc(sql`rowid`))
    .limit(1);

  if (!latest) {
    return {
      status: "UNKNOWN",
      latestId: null,
      method: null,
      recordedAt: null,
    };
  }

  return {
    status: latest.status,
    latestId: latest.id,
    method: latest.method,
    recordedAt: latest.recordedAt.toISOString(),
  };
}

/**
 * Append-only consent ledger write (C9 / I5 / I9).
 * Re-granting consent after a prior denial requires `supersedesConsentId` matching
 * the latest DENIED consent row ID.
 */
export async function recordConsent(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    channel: ConsentChannel;
    status: ConsentStatus;
    method: ConsentMethod;
    sourceRef?: string | null;
    supersedesConsentId?: string | null;
    recordedBy: string;
    recordedAt?: Date;
  },
): Promise<{
  id: string;
  status: ConsentStatus;
  channel: ConsentChannel;
  supersedesConsentId: string | null;
}> {
  if (!input.method || typeof input.method !== "string" || !input.method.trim()) {
    throw new HttpError(400, "consent_method_required", "Consent method is required.");
  }

  if (input.status === "GRANTED") {
    const current = await getCurrentConsent(deps, input.orgId, input.contactId, input.channel);
    if (current.status === "DENIED") {
      if (!input.supersedesConsentId || input.supersedesConsentId !== current.latestId) {
        throw new HttpError(
          409,
          "consent_supersedes_required",
          "Re-granting consent after a denial requires supersedesConsentId referencing the latest denied consent record.",
        );
      }
    }
  }

  const id = newId("cns");
  const recordedAt = input.recordedAt ?? deps.now();
  const recordedBy = input.recordedBy?.trim() || "system";
  const supersedesConsentId = input.supersedesConsentId ?? null;

  await deps.db.insert(contactConsents).values({
    id,
    orgId: input.orgId,
    contactId: input.contactId,
    channel: input.channel,
    status: input.status,
    method: input.method,
    sourceRef: input.sourceRef ?? null,
    supersedesConsentId,
    recordedBy,
    recordedAt,
  });

  await appendContactTimelineEvent(deps, {
    orgId: input.orgId,
    contactId: input.contactId,
    kind: "consent.recorded",
    title:
      input.status === "GRANTED"
        ? `Consent granted (${input.channel})`
        : `Consent denied (${input.channel})`,
    summary: `Method: ${input.method}${input.sourceRef ? ` (${input.sourceRef})` : ""}`,
    metadata: {
      consentId: id,
      channel: input.channel,
      status: input.status,
      method: input.method,
      sourceRef: input.sourceRef ?? null,
      supersedesConsentId,
    },
    actorId: recordedBy,
    occurredAt: recordedAt,
  });

  return {
    id,
    status: input.status,
    channel: input.channel,
    supersedesConsentId,
  };
}

/**
 * Lists all append-only consent rows for a contact (including merged aliases), newest first.
 */
export async function listContactConsents(
  deps: Deps,
  orgId: string,
  contactId: string,
): Promise<Array<typeof contactConsents.$inferSelect>> {
  const contactIds = await resolveConsentContactIds(deps, orgId, contactId);
  return deps.db
    .select()
    .from(contactConsents)
    .where(
      and(
        eq(contactConsents.orgId, orgId),
        inIds(contactConsents.contactId, contactIds),
      ),
    )
    .orderBy(desc(contactConsents.recordedAt), desc(sql`rowid`));
}

/**
 * Enforces active GRANTED consent on a channel before outbound messaging.
 */
export async function requireChannelConsent(
  deps: Deps,
  orgId: string,
  contactId: string,
  channel: ConsentChannel,
): Promise<void> {
  const current = await getCurrentConsent(deps, orgId, contactId, channel);
  if (current.status !== "GRANTED") {
    throw new HttpError(
      403,
      "consent_required",
      `Contact does not have active ${channel} consent (current status: ${current.status}).`,
    );
  }
}

/**
 * Checks inbound message text against `OPT_OUT_RE`. When matched, appends a DENIED
 * consent record with method `inbound_opt_out`.
 */
export async function handleInboundOptOut(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    channel: ConsentChannel;
    text: string;
    sourceRef?: string;
  },
): Promise<{ optedOut: boolean; consentId?: string }> {
  if (!OPT_OUT_RE.test(input.text)) {
    return { optedOut: false };
  }

  const res = await recordConsent(deps, {
    orgId: input.orgId,
    contactId: input.contactId,
    channel: input.channel,
    status: "DENIED",
    method: "inbound_opt_out",
    sourceRef: input.sourceRef ?? null,
    recordedBy: "system",
  });

  return { optedOut: true, consentId: res.id };
}

/**
 * Refuses any attempt to update or delete consent records (immutable ledger, I9).
 */
export function refuseConsentMutation(): never {
  throw new HttpError(
    405 as unknown as HttpError["status"],
    "method_not_allowed",
    "Consent records are append-only and cannot be modified or deleted.",
  );
}
