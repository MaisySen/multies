import { and, asc, desc, eq, isNull, lte, sql, type SQL } from "drizzle-orm";
import type { ConsentChannel } from "@/shared/lead-contracts";
import type { Deps } from "../../context";
import {
  contactGroups,
  contacts,
  crmMessageTemplates,
  crmWhatsappCampaignRecipients,
  crmWhatsappCampaigns,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { getCurrentConsent } from "./consent";
import {
  sendOmnichannelOutreach,
  type OutreachChannel,
  type SmsProviderAdapter,
  type WhatsAppProviderAdapter,
} from "./outreach";

export type CampaignChannel = "whatsapp_cloud" | "whatsapp_link" | "email" | "sms";
export type CampaignStatus = "draft" | "scheduled" | "sending" | "completed" | "cancelled";
export type CampaignRecipientStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "read"
  | "replied"
  | "failed"
  | "skipped_consent";

function parseOptionalDate(
  raw: number | string | Date | null | undefined,
): Date | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) throw badRequest("Invalid scheduledAt timestamp.");
    return raw;
  }
  const ms =
    typeof raw === "number"
      ? raw
      : /^\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : Date.parse(raw.trim());
  if (!Number.isFinite(ms)) {
    throw badRequest("scheduledAt must be a valid epoch timestamp or ISO date string.");
  }
  return new Date(Math.round(ms));
}

function mapCampaignOutreachChannel(channel: CampaignChannel): OutreachChannel {
  if (channel === "whatsapp_cloud") return "whatsapp";
  if (channel === "whatsapp_link") return "whatsapp_link";
  if (channel === "email") return "email";
  return "sms";
}

function mapCampaignConsentChannel(channel: CampaignChannel): ConsentChannel {
  if (channel === "email") return "email";
  if (channel === "sms") return "sms";
  return "whatsapp";
}

async function resolveAudienceContacts(
  deps: Deps,
  orgId: string,
  selector: {
    contactIds?: string[];
    groupId?: string | null;
    leadStatus?: string | null;
  },
): Promise<Array<typeof contacts.$inferSelect>> {
  const conds: SQL[] = [
    eq(contacts.orgId, orgId),
    isNull(contacts.deletedAt),
    sql`coalesce(${contacts.leadState}, '') <> 'DEDUPED_MERGED'`,
    sql`(${contacts.canonicalContactId} is null or ${contacts.canonicalContactId} not in ('__review__', '__pending__'))`,
  ];

  const cleanIds = (selector.contactIds ?? [])
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  if (cleanIds.length > 0) {
    conds.push(inIds(contacts.id, [...new Set(cleanIds)].slice(0, 500)));
  }

  const groupId = selector.groupId?.trim();
  if (groupId) {
    conds.push(
      sql`exists (select 1 from ${contactGroups} where ${contactGroups.orgId} = ${orgId} and ${contactGroups.contactId} = ${contacts.id} and ${contactGroups.groupId} = ${groupId})`,
    );
  }

  const leadStatus = selector.leadStatus?.trim();
  if (leadStatus) {
    conds.push(eq(contacts.leadStatus, leadStatus));
  }

  if (cleanIds.length === 0 && !groupId && !leadStatus) {
    return [];
  }

  return deps.db
    .select()
    .from(contacts)
    .where(and(...conds))
    .orderBy(asc(contacts.createdAt))
    .limit(500);
}

async function recomputeCampaignCounters(
  deps: Deps,
  orgId: string,
  campaignId: string,
): Promise<{
  totalRecipients: number;
  sentCount: number;
  deliveredCount: number;
  readCount: number;
  repliedCount: number;
  failedCount: number;
}> {
  const rows = await deps.db
    .select({
      status: crmWhatsappCampaignRecipients.status,
      sentAt: crmWhatsappCampaignRecipients.sentAt,
      deliveredAt: crmWhatsappCampaignRecipients.deliveredAt,
      readAt: crmWhatsappCampaignRecipients.readAt,
      repliedAt: crmWhatsappCampaignRecipients.repliedAt,
    })
    .from(crmWhatsappCampaignRecipients)
    .where(
      and(
        eq(crmWhatsappCampaignRecipients.orgId, orgId),
        eq(crmWhatsappCampaignRecipients.campaignId, campaignId),
      ),
    );

  let sentCount = 0;
  let deliveredCount = 0;
  let readCount = 0;
  let repliedCount = 0;
  let failedCount = 0;

  for (const r of rows) {
    if (
      r.sentAt !== null ||
      r.status === "sent" ||
      r.status === "delivered" ||
      r.status === "read" ||
      r.status === "replied"
    ) {
      sentCount++;
    }
    if (
      r.deliveredAt !== null ||
      r.status === "delivered" ||
      r.status === "read" ||
      r.status === "replied"
    ) {
      deliveredCount++;
    }
    if (r.readAt !== null || r.status === "read" || r.status === "replied") {
      readCount++;
    }
    if (r.repliedAt !== null || r.status === "replied") {
      repliedCount++;
    }
    if (r.status === "failed" || r.status === "skipped_consent") {
      failedCount++;
    }
  }

  const counters = {
    totalRecipients: rows.length,
    sentCount,
    deliveredCount,
    readCount,
    repliedCount,
    failedCount,
  };

  await deps.db
    .update(crmWhatsappCampaigns)
    .set({
      ...counters,
      updatedAt: deps.now(),
    })
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    );

  return counters;
}

export async function listCampaigns(
  deps: Deps,
  orgId: string,
): Promise<Array<typeof crmWhatsappCampaigns.$inferSelect>> {
  return deps.db
    .select()
    .from(crmWhatsappCampaigns)
    .where(eq(crmWhatsappCampaigns.orgId, orgId))
    .orderBy(desc(crmWhatsappCampaigns.createdAt));
}

export async function createCampaign(
  deps: Deps,
  input: {
    orgId: string;
    name: string;
    channel?: CampaignChannel;
    templateId?: string | null;
    metaTemplateName?: string | null;
    bodyTemplate?: string;
    assetId?: string | null;
    scheduledAt?: number | string | Date | null;
    contactIds?: string[];
    groupId?: string | null;
    leadStatus?: string | null;
    createdBy?: string | null;
  },
): Promise<{
  campaign: typeof crmWhatsappCampaigns.$inferSelect;
  recipients: Array<typeof crmWhatsappCampaignRecipients.$inferSelect>;
}> {
  const name = input.name.trim().slice(0, 160);
  if (!name) {
    throw badRequest("Campaign name is required.");
  }

  const channel: CampaignChannel = input.channel ?? "whatsapp_cloud";
  const templateId = input.templateId?.trim() || null;
  let bodyTemplate = input.bodyTemplate ?? "";

  if (templateId && !bodyTemplate.trim()) {
    const [tpl] = await deps.db
      .select({ body: crmMessageTemplates.body })
      .from(crmMessageTemplates)
      .where(
        and(
          eq(crmMessageTemplates.orgId, input.orgId),
          eq(crmMessageTemplates.id, templateId),
        ),
      )
      .limit(1);
    if (tpl) {
      bodyTemplate = tpl.body;
    }
  }

  const scheduledAt = parseOptionalDate(input.scheduledAt);
  const now = deps.now();
  const status: CampaignStatus =
    scheduledAt && scheduledAt.getTime() > now.getTime() ? "scheduled" : "draft";

  const audience = await resolveAudienceContacts(deps, input.orgId, {
    contactIds: input.contactIds,
    groupId: input.groupId,
    leadStatus: input.leadStatus,
  });

  const campaignId = newId("cmp");
  await deps.db.insert(crmWhatsappCampaigns).values({
    id: campaignId,
    orgId: input.orgId,
    name,
    channel,
    templateId,
    metaTemplateName: input.metaTemplateName?.trim() || null,
    bodyTemplate,
    assetId: input.assetId?.trim() || null,
    status,
    scheduledAt,
    startedAt: null,
    completedAt: null,
    totalRecipients: audience.length,
    sentCount: 0,
    deliveredCount: 0,
    readCount: 0,
    repliedCount: 0,
    failedCount: 0,
    createdBy: input.createdBy ?? null,
    createdAt: now,
    updatedAt: now,
  });

  if (audience.length > 0) {
    const recipientRows: Array<typeof crmWhatsappCampaignRecipients.$inferInsert> =
      audience.map((c) => ({
        id: newId("crc"),
        orgId: input.orgId,
        campaignId,
        contactId: c.id,
        phoneE164:
          c.phoneE164 ||
          c.phone ||
          c.whatsappId ||
          (channel === "email" ? (c.email ?? "") : ""),
        displayName: c.displayName?.trim() || c.name?.trim() || "",
        status: "queued",
        outboundRequestId: null,
        error: null,
        sentAt: null,
        deliveredAt: null,
        readAt: null,
        repliedAt: null,
      }));

    await deps.db.insert(crmWhatsappCampaignRecipients).values(recipientRows);
  }

  const [campaign] = await deps.db
    .select()
    .from(crmWhatsappCampaigns)
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, input.orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    )
    .limit(1);

  const recipients = await listCampaignRecipients(deps, input.orgId, campaignId);
  return { campaign: campaign!, recipients };
}

export async function updateCampaign(
  deps: Deps,
  orgId: string,
  campaignId: string,
  patch: {
    name?: string;
    channel?: CampaignChannel;
    templateId?: string | null;
    metaTemplateName?: string | null;
    bodyTemplate?: string;
    assetId?: string | null;
    scheduledAt?: number | string | Date | null;
    status?: "draft" | "scheduled" | "cancelled";
    contactIds?: string[];
    groupId?: string | null;
    leadStatus?: string | null;
  },
): Promise<typeof crmWhatsappCampaigns.$inferSelect> {
  const [existing] = await deps.db
    .select()
    .from(crmWhatsappCampaigns)
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    )
    .limit(1);

  if (!existing) {
    throw notFound("Campaign");
  }

  if (existing.status !== "draft" && existing.status !== "scheduled") {
    throw conflict(
      `Cannot edit a campaign in "${existing.status}" status.`,
    );
  }

  const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 160) : existing.name;
  if (!nextName) {
    throw badRequest("Campaign name is required.");
  }

  const nextChannel = patch.channel ?? existing.channel;
  const nextScheduledAt =
    patch.scheduledAt !== undefined
      ? parseOptionalDate(patch.scheduledAt)
      : existing.scheduledAt;

  const hasAudiencePatch =
    patch.contactIds !== undefined ||
    patch.groupId !== undefined ||
    patch.leadStatus !== undefined;

  let totalRecipients = existing.totalRecipients;
  if (hasAudiencePatch) {
    const audience = await resolveAudienceContacts(deps, orgId, {
      contactIds: patch.contactIds,
      groupId: patch.groupId,
      leadStatus: patch.leadStatus,
    });
    await deps.db
      .delete(crmWhatsappCampaignRecipients)
      .where(
        and(
          eq(crmWhatsappCampaignRecipients.orgId, orgId),
          eq(crmWhatsappCampaignRecipients.campaignId, campaignId),
        ),
      );
    if (audience.length > 0) {
      await deps.db.insert(crmWhatsappCampaignRecipients).values(
        audience.map((c) => ({
          id: newId("crc"),
          orgId,
          campaignId,
          contactId: c.id,
          phoneE164:
            c.phoneE164 ||
            c.phone ||
            c.whatsappId ||
            (nextChannel === "email" ? (c.email ?? "") : ""),
          displayName: c.displayName?.trim() || c.name?.trim() || "",
          status: "queued" as const,
          outboundRequestId: null,
          error: null,
          sentAt: null,
          deliveredAt: null,
          readAt: null,
          repliedAt: null,
        })),
      );
    }
    totalRecipients = audience.length;
  }

  const now = deps.now();
  const nextStatus: CampaignStatus =
    patch.status ??
    (nextScheduledAt && nextScheduledAt.getTime() > now.getTime()
      ? "scheduled"
      : existing.status);

  const updates = {
    name: nextName,
    channel: nextChannel,
    templateId:
      patch.templateId !== undefined
        ? patch.templateId?.trim() || null
        : existing.templateId,
    metaTemplateName:
      patch.metaTemplateName !== undefined
        ? patch.metaTemplateName?.trim() || null
        : existing.metaTemplateName,
    bodyTemplate:
      patch.bodyTemplate !== undefined ? patch.bodyTemplate : existing.bodyTemplate,
    assetId:
      patch.assetId !== undefined ? patch.assetId?.trim() || null : existing.assetId,
    scheduledAt: nextScheduledAt,
    status: nextStatus,
    totalRecipients,
    updatedAt: now,
  };

  await deps.db
    .update(crmWhatsappCampaigns)
    .set(updates)
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    );

  return { ...existing, ...updates };
}

export async function deleteCampaign(
  deps: Deps,
  orgId: string,
  campaignId: string,
): Promise<{ ok: true; id: string }> {
  const deleted = await deps.db
    .delete(crmWhatsappCampaigns)
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    )
    .returning({ id: crmWhatsappCampaigns.id });

  if (deleted.length === 0) {
    throw notFound("Campaign");
  }

  return { ok: true, id: campaignId };
}

export async function listCampaignRecipients(
  deps: Deps,
  orgId: string,
  campaignId: string,
): Promise<Array<typeof crmWhatsappCampaignRecipients.$inferSelect>> {
  const [campaign] = await deps.db
    .select({ id: crmWhatsappCampaigns.id })
    .from(crmWhatsappCampaigns)
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    )
    .limit(1);

  if (!campaign) {
    throw notFound("Campaign");
  }

  return deps.db
    .select()
    .from(crmWhatsappCampaignRecipients)
    .where(
      and(
        eq(crmWhatsappCampaignRecipients.orgId, orgId),
        eq(crmWhatsappCampaignRecipients.campaignId, campaignId),
      ),
    )
    .orderBy(asc(crmWhatsappCampaignRecipients.id));
}

/**
 * Launches a broadcast campaign immediately or queues it when `scheduledAt > now`.
 * Enforces C9 consent per recipient and sends through `outreach.ts` idempotent ledger.
 */
export async function launchCampaign(
  deps: Deps,
  orgId: string,
  campaignId: string,
  opts: {
    actorId?: string;
    immediate?: boolean;
    whatsappAdapter?: WhatsAppProviderAdapter;
    smsAdapter?: SmsProviderAdapter;
  } = {},
): Promise<{
  queued: boolean;
  campaign: typeof crmWhatsappCampaigns.$inferSelect;
  sentCount: number;
  failedCount: number;
  skippedConsentCount: number;
}> {
  const [campaign] = await deps.db
    .select()
    .from(crmWhatsappCampaigns)
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    )
    .limit(1);

  if (!campaign) {
    throw notFound("Campaign");
  }

  if (campaign.status === "completed" || campaign.status === "cancelled") {
    throw conflict(`Campaign is already ${campaign.status}.`);
  }

  const now = deps.now();
  if (
    !opts.immediate &&
    campaign.scheduledAt &&
    campaign.scheduledAt.getTime() > now.getTime()
  ) {
    await deps.db
      .update(crmWhatsappCampaigns)
      .set({ status: "scheduled", updatedAt: now })
      .where(
        and(
          eq(crmWhatsappCampaigns.orgId, orgId),
          eq(crmWhatsappCampaigns.id, campaignId),
        ),
      );
    const [updated] = await deps.db
      .select()
      .from(crmWhatsappCampaigns)
      .where(
        and(
          eq(crmWhatsappCampaigns.orgId, orgId),
          eq(crmWhatsappCampaigns.id, campaignId),
        ),
      )
      .limit(1);

    return {
      queued: true,
      campaign: updated!,
      sentCount: updated!.sentCount,
      failedCount: updated!.failedCount,
      skippedConsentCount: 0,
    };
  }

  await deps.db
    .update(crmWhatsappCampaigns)
    .set({
      status: "sending",
      startedAt: campaign.startedAt ?? now,
      updatedAt: now,
    })
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    );

  const recipients = await deps.db
    .select()
    .from(crmWhatsappCampaignRecipients)
    .where(
      and(
        eq(crmWhatsappCampaignRecipients.orgId, orgId),
        eq(crmWhatsappCampaignRecipients.campaignId, campaignId),
        eq(crmWhatsappCampaignRecipients.status, "queued"),
      ),
    )
    .orderBy(asc(crmWhatsappCampaignRecipients.id));

  const outreachChannel = mapCampaignOutreachChannel(campaign.channel);
  const consentChannel = mapCampaignConsentChannel(campaign.channel);
  const body =
    campaign.bodyTemplate.trim() ||
    (campaign.metaTemplateName ? `[Template: ${campaign.metaTemplateName}]` : "Hello @clientName");
  const senderUserId = opts.actorId ?? campaign.createdBy ?? "system";

  let skippedConsentCount = 0;

  for (const recipient of recipients) {
    if (!recipient.contactId) {
      await deps.db
        .update(crmWhatsappCampaignRecipients)
        .set({
          status: "failed",
          error: "Recipient is missing a linked contact record.",
        })
        .where(eq(crmWhatsappCampaignRecipients.id, recipient.id));
      continue;
    }

    // C9 consent enforcement per recipient before any broadcast dispatch.
    const consent = await getCurrentConsent(
      deps,
      orgId,
      recipient.contactId,
      consentChannel,
    );
    if (consent.status !== "GRANTED") {
      skippedConsentCount++;
      await deps.db
        .update(crmWhatsappCampaignRecipients)
        .set({
          status: "skipped_consent",
          error: `Contact does not have active ${consentChannel} consent (${consent.status}).`,
        })
        .where(eq(crmWhatsappCampaignRecipients.id, recipient.id));
      continue;
    }

    try {
      const res = await sendOmnichannelOutreach(deps, {
        orgId,
        requestId: `cmp_${campaign.id}_rcp_${recipient.id}`,
        contactId: recipient.contactId,
        channel: outreachChannel,
        body,
        assetId: campaign.assetId ?? undefined,
        senderUserId,
        whatsappAdapter: opts.whatsappAdapter,
        smsAdapter: opts.smsAdapter,
      });

      if (res.status === "failed") {
        await deps.db
          .update(crmWhatsappCampaignRecipients)
          .set({
            status: "failed",
            outboundRequestId: res.outboundId,
            error: res.error ?? "Delivery failed.",
          })
          .where(eq(crmWhatsappCampaignRecipients.id, recipient.id));
      } else {
        await deps.db
          .update(crmWhatsappCampaignRecipients)
          .set({
            status: "sent",
            outboundRequestId: res.outboundId,
            sentAt: deps.now(),
            error: null,
          })
          .where(eq(crmWhatsappCampaignRecipients.id, recipient.id));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await deps.db
        .update(crmWhatsappCampaignRecipients)
        .set({
          status: "failed",
          error: message.slice(0, 500),
        })
        .where(eq(crmWhatsappCampaignRecipients.id, recipient.id));
    }
  }

  const counters = await recomputeCampaignCounters(deps, orgId, campaignId);
  const completedAt = deps.now();

  await deps.db
    .update(crmWhatsappCampaigns)
    .set({
      status: "completed",
      completedAt,
      updatedAt: completedAt,
    })
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    );

  const [finalCampaign] = await deps.db
    .select()
    .from(crmWhatsappCampaigns)
    .where(
      and(
        eq(crmWhatsappCampaigns.orgId, orgId),
        eq(crmWhatsappCampaigns.id, campaignId),
      ),
    )
    .limit(1);

  return {
    queued: false,
    campaign: finalCampaign!,
    sentCount: counters.sentCount,
    failedCount: counters.failedCount,
    skippedConsentCount,
  };
}

/**
 * Updates a campaign recipient's delivery progression (`delivered`, `read`, `replied`, or `failed`)
 * and keeps campaign aggregate counters accurately synchronized.
 */
export async function updateCampaignRecipientStatus(
  deps: Deps,
  input: {
    orgId: string;
    campaignId: string;
    recipientId: string;
    status: "delivered" | "read" | "replied" | "failed";
    error?: string | null;
  },
): Promise<{
  recipient: typeof crmWhatsappCampaignRecipients.$inferSelect;
  campaign: typeof crmWhatsappCampaigns.$inferSelect;
}> {
  const [recipient] = await deps.db
    .select()
    .from(crmWhatsappCampaignRecipients)
    .where(
      and(
        eq(crmWhatsappCampaignRecipients.orgId, input.orgId),
        eq(crmWhatsappCampaignRecipients.campaignId, input.campaignId),
        eq(crmWhatsappCampaignRecipients.id, input.recipientId),
      ),
    )
    .limit(1);

  if (!recipient) {
    throw notFound("Campaign recipient");
  }

  const now = deps.now();
  const patch: Partial<typeof crmWhatsappCampaignRecipients.$inferInsert> = {};

  if (input.status === "failed") {
    patch.status = "failed";
    patch.error = input.error?.trim() || recipient.error || "Delivery failed.";
  } else if (input.status === "delivered") {
    patch.deliveredAt = recipient.deliveredAt ?? now;
    if (recipient.status !== "read" && recipient.status !== "replied") {
      patch.status = "delivered";
    }
  } else if (input.status === "read") {
    patch.deliveredAt = recipient.deliveredAt ?? now;
    patch.readAt = recipient.readAt ?? now;
    if (recipient.status !== "replied") {
      patch.status = "read";
    }
  } else if (input.status === "replied") {
    patch.deliveredAt = recipient.deliveredAt ?? now;
    patch.readAt = recipient.readAt ?? now;
    patch.repliedAt = recipient.repliedAt ?? now;
    patch.status = "replied";
  }

  await deps.db
    .update(crmWhatsappCampaignRecipients)
    .set(patch)
    .where(
      and(
        eq(crmWhatsappCampaignRecipients.orgId, input.orgId),
        eq(crmWhatsappCampaignRecipients.id, recipient.id),
      ),
    );

  await recomputeCampaignCounters(deps, input.orgId, input.campaignId);

  const [[updatedRecipient], [updatedCampaign]] = await Promise.all([
    deps.db
      .select()
      .from(crmWhatsappCampaignRecipients)
      .where(eq(crmWhatsappCampaignRecipients.id, recipient.id))
      .limit(1),
    deps.db
      .select()
      .from(crmWhatsappCampaigns)
      .where(eq(crmWhatsappCampaigns.id, input.campaignId))
      .limit(1),
  ]);

  return {
    recipient: updatedRecipient!,
    campaign: updatedCampaign!,
  };
}

/**
 * Cron sweep function for scheduled WABA broadcast campaigns.
 * Finds all `scheduled` campaigns with `scheduledAt <= now` and dispatches them.
 */
export async function processDueWhatsappCampaigns(
  deps: Deps,
  nowMs?: number,
): Promise<{
  processed: number;
  sent: number;
  failed: number;
  campaignIds: string[];
}> {
  const cutoff = new Date(nowMs ?? deps.now().getTime());
  const due = await deps.db
    .select()
    .from(crmWhatsappCampaigns)
    .where(
      and(
        eq(crmWhatsappCampaigns.status, "scheduled"),
        lte(crmWhatsappCampaigns.scheduledAt, cutoff),
      ),
    )
    .orderBy(asc(crmWhatsappCampaigns.scheduledAt))
    .limit(20);

  let processed = 0;
  let sent = 0;
  let failed = 0;
  const campaignIds: string[] = [];

  for (const camp of due) {
    try {
      const res = await launchCampaign(deps, camp.orgId, camp.id, {
        immediate: true,
      });
      processed++;
      sent += res.sentCount;
      failed += res.failedCount;
      campaignIds.push(camp.id);
    } catch {
      // Skip individual campaign failures so other due campaigns continue cleanly.
    }
  }

  return { processed, sent, failed, campaignIds };
}
