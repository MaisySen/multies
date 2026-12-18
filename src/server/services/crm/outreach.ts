/**
 * Omnichannel Outreach Composer, Call Logging, and 50-Lead Power Dialer (C5 / I5 / I10).
 * Guarantees idempotent request replay on (orgId, requestId), enforces consent on automated
 * channels, guards WA-2 bridge sends as strictly human-initiated, and supports crash-safe
 * power dialer resume from `currentIndex`.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import type { ConsentChannel } from "@/shared/lead-contracts";
import type { Deps } from "../../context";
import {
  contacts,
  crmDialerSessions,
  crmMessageTemplates,
  crmOutboundRequests,
  msgChannels,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { HttpError, badRequest, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { adapterFor, credentialsOf } from "../channels/registry";
import { requireChannelConsent } from "./consent";
import { appendContactTimelineEvent } from "./timeline";
import { scheduleContactReminder } from "./follow-up";
import { createTrackedLink } from "./tracked-content";

export { generateLeadAiDraft } from "./ai-copilot";

export type OutreachChannel =
  | "whatsapp"
  | "whatsapp_bridge"
  | "whatsapp_link"
  | "email"
  | "sms"
  | "call";

export type CallOutcome =
  | "connected"
  | "no_answer"
  | "voicemail"
  | "busy"
  | "wrong_number";

export type DialerChannel = "call" | "whatsapp" | "sms" | "email";

const CALL_OUTCOMES: ReadonlySet<string> = new Set([
  "connected",
  "no_answer",
  "voicemail",
  "busy",
  "wrong_number",
]);

const MAX_DIALER_LEADS = 50;

export type OutreachDeliveryMode = "api" | "handoff";

export interface SmsProviderAdapter {
  send(input: { to: string; body: string }): Promise<{ providerRef: string }>;
}

export interface WhatsAppProviderAdapter {
  send(input: { to: string; body: string }): Promise<{ providerRef: string }>;
}

export interface OutreachTemplateContext {
  contactName?: string;
  contactDisplayName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  senderName?: string;
  link?: string;
}

export function firstWordOf(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return "";
  return trimmed.split(/\s+/)[0] ?? trimmed;
}

export function resolveGreetingName(contact: {
  displayName?: string | null;
  name?: string | null;
}): string {
  const preferred = contact.displayName?.trim();
  if (preferred) return preferred;
  const full = contact.name?.trim();
  return full || "there";
}

/**
 * Replaces supported outreach merge tokens without leaking raw placeholders.
 */
export function renderOutreachTemplate(
  template: string,
  ctx: OutreachTemplateContext,
): string {
  const contactName = ctx.contactName?.trim() || "there";
  const greetingName = resolveGreetingName({
    displayName: ctx.contactDisplayName,
    name: ctx.contactName,
  });
  const firstName =
    firstWordOf(ctx.contactDisplayName) || firstWordOf(ctx.contactName) || "there";
  const contactEmail = ctx.contactEmail?.trim() || "";
  const contactPhone = ctx.contactPhone?.trim() || "";
  const senderName = ctx.senderName?.trim() || "";
  const link = ctx.link?.trim() || "";

  return template
    .replace(/(?<![A-Za-z0-9._%+-])@clientName\b/g, greetingName)
    .replace(/\{\{\s*clientName\s*\}\}/g, greetingName)
    .replace(/\{\{\s*contact\.displayName\s*\}\}/g, greetingName)
    .replace(/\{\{\s*contact\.firstName\s*\}\}/g, firstName)
    .replace(/\{\{\s*contact\.name\s*\}\}/g, contactName)
    .replace(/\{\{\s*contact\.email\s*\}\}/g, contactEmail)
    .replace(/\{\{\s*contact\.phone\s*\}\}/g, contactPhone)
    .replace(/\{\{\s*sender\.name\s*\}\}/g, senderName)
    .replace(/\{\{\s*link\s*\}\}/g, link);
}

function extractTrackedLinkUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s"'<>]+\/t\/[A-Za-z0-9._-]+/);
  return match ? match[0] : null;
}

function phoneDigits(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

function resolveConsentChannel(
  channel: OutreachChannel,
  hasSmsAdapter: boolean,
): ConsentChannel | null {
  if (channel === "whatsapp") return "whatsapp";
  if (channel === "email") return "email";
  if (channel === "sms" && hasSmsAdapter) return "sms";
  return null;
}

/**
 * Idempotent omnichannel outreach send (C5 / I5 / I10).
 * Checks `(orgId, requestId)` first, guards human initiation on `whatsapp_bridge`,
 * enforces channel consent on automated channels, injects optional tracked links,
 * records the outbound ledger row, updates lead first-response state, and appends
 * a canonical contact timeline event.
 */
export async function sendOmnichannelOutreach(
  deps: Deps,
  input: {
    orgId: string;
    requestId: string;
    contactId: string;
    channel: OutreachChannel;
    body: string;
    subject?: string;
    senderUserId: string;
    senderName?: string;
    assetId?: string;
    humanInitiated?: boolean;
    smsAdapter?: SmsProviderAdapter;
    whatsappAdapter?: WhatsAppProviderAdapter;
  },
): Promise<{
  duplicate: boolean;
  outboundId: string;
  status: string;
  deliveryMode: OutreachDeliveryMode;
  renderedBody: string;
  handoffUrl: string | null;
  trackedLinkUrl: string | null;
  providerRef: string | null;
  error: string | null;
}> {
  const requestId = input.requestId?.trim();
  if (!requestId) {
    throw badRequest("requestId is required for idempotent outreach.");
  }

  // C5 / I10: check idempotency ledger BEFORE any side effects or external sends.
  const [existing] = await deps.db
    .select()
    .from(crmOutboundRequests)
    .where(
      and(
        eq(crmOutboundRequests.orgId, input.orgId),
        eq(crmOutboundRequests.requestId, requestId),
      ),
    )
    .limit(1);

  if (existing) {
    return {
      duplicate: true,
      outboundId: existing.id,
      status: existing.handoffUrl && existing.status === "sent" ? "handoff" : existing.status,
      deliveryMode: existing.handoffUrl ? "handoff" : "api",
      renderedBody: existing.renderedBody,
      handoffUrl: existing.handoffUrl ?? null,
      trackedLinkUrl: extractTrackedLinkUrl(existing.renderedBody),
      providerRef: existing.providerRef ?? null,
      error: existing.error ?? null,
    };
  }

  // Anti-ban guard: WA-2 bridge outreach must stay strictly human-initiated.
  if (input.channel === "whatsapp_bridge" && input.humanInitiated !== true) {
    throw new HttpError(
      403,
      "human_initiation_required",
      "WhatsApp bridge sends must be initiated directly by a human.",
    );
  }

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
    throw notFound("Contact");
  }

  // I5: enforce active GRANTED consent before automated channel delivery.
  const consentChannel = resolveConsentChannel(
    input.channel,
    Boolean(input.smsAdapter),
  );
  if (consentChannel) {
    await requireChannelConsent(deps, input.orgId, contact.id, consentChannel);
  }

  let trackedLinkUrl: string | null = null;
  if (input.assetId?.trim()) {
    const linkResult = await createTrackedLink(deps, {
      orgId: input.orgId,
      assetId: input.assetId.trim(),
      contactId: contact.id,
      createdBy: input.senderUserId,
    });
    const baseUrl = (deps.config.appUrl || "http://localhost").replace(/\/$/, "");
    trackedLinkUrl = `${baseUrl}${linkResult.path}`;
  }

  const templateCtx: OutreachTemplateContext = {
    contactName: contact.name,
    contactDisplayName: contact.displayName,
    contactEmail: contact.email,
    contactPhone: contact.phoneE164 ?? contact.phone,
    senderName: input.senderName,
    link: trackedLinkUrl ?? undefined,
  };

  let renderedBody = renderOutreachTemplate(input.body, templateCtx);
  if (trackedLinkUrl && !input.body.includes("{{link}}") && !renderedBody.includes(trackedLinkUrl)) {
    renderedBody = renderedBody.trim()
      ? `${renderedBody.trim()} ${trackedLinkUrl}`
      : trackedLinkUrl;
  }
  const renderedSubject = input.subject
    ? renderOutreachTemplate(input.subject, templateCtx)
    : "";

  const outboundId = newId("out");
  const now = deps.now();

  let status: "sent" | "handoff" | "queued" | "failed" = "failed";
  let deliveryMode: OutreachDeliveryMode = "handoff";
  let recipient = "";
  let handoffUrl: string | null = null;
  let providerRef: string | null = null;
  let errorMessage: string | null = null;
  let whatsappHandoffFallback = false;

  if (input.channel === "whatsapp_link" || input.channel === "whatsapp_bridge") {
    const digits = phoneDigits(contact.whatsappId || contact.phoneE164 || contact.phone);
    if (!digits) {
      throw badRequest("Contact has no phone number or WhatsApp ID.");
    }
    recipient = digits;
    handoffUrl = `https://wa.me/${digits}?text=${encodeURIComponent(renderedBody)}`;
    status = "handoff";
    deliveryMode = "handoff";
  } else if (input.channel === "whatsapp") {
    const digits = phoneDigits(contact.whatsappId || contact.phoneE164 || contact.phone);
    if (!digits) {
      throw badRequest("Contact has no phone number or WhatsApp ID.");
    }
    recipient = digits;

    if (input.whatsappAdapter) {
      deliveryMode = "api";
      try {
        const res = await input.whatsappAdapter.send({ to: digits, body: renderedBody });
        status = "sent";
        providerRef = res.providerRef;
        handoffUrl = null;
      } catch (err) {
        status = "failed";
        providerRef = null;
        handoffUrl = null;
        errorMessage = err instanceof Error ? err.message : String(err);
      }
    } else {
      const [activeChannel] = await deps.db
        .select()
        .from(msgChannels)
        .where(
          and(
            eq(msgChannels.orgId, input.orgId),
            eq(msgChannels.status, "active"),
            inIds(msgChannels.provider, ["whatsapp", "mock"]),
          ),
        )
        .orderBy(asc(msgChannels.createdAt))
        .limit(1);

      if (activeChannel) {
        deliveryMode = "api";
        try {
          if (activeChannel.bridgeMode === "linked_device") {
            const { sendViaBridge } = await import("../channels/bridge");
            const res = await sendViaBridge(deps, activeChannel, digits, renderedBody);
            providerRef = res.externalId;
          } else {
            const adapter = adapterFor(deps, activeChannel.provider);
            const creds = await credentialsOf(deps, activeChannel);
            const res = await adapter.sendText(creds, digits, renderedBody);
            providerRef = res.externalId;
          }
          status = "sent";
          handoffUrl = null;
        } catch (err) {
          status = "failed";
          providerRef = null;
          handoffUrl = null;
          errorMessage = err instanceof Error ? err.message : String(err);
        }
      } else {
        // Honest fallback when no WhatsApp Business API channel is connected:
        // never fabricate a fake API message ID; prepare a real wa.me handoff link instead.
        deliveryMode = "handoff";
        status = "handoff";
        providerRef = null;
        handoffUrl = `https://wa.me/${digits}?text=${encodeURIComponent(renderedBody)}`;
        whatsappHandoffFallback = true;
      }
    }
  } else if (input.channel === "sms") {
    const phone = (contact.phoneE164 ?? contact.phone ?? "").trim();
    if (!phone) {
      throw badRequest("Contact has no phone number.");
    }
    recipient = phone;
    if (input.smsAdapter) {
      deliveryMode = "api";
      try {
        const res = await input.smsAdapter.send({ to: phone, body: renderedBody });
        status = "sent";
        providerRef = res.providerRef;
        handoffUrl = null;
      } catch (err) {
        status = "failed";
        providerRef = null;
        handoffUrl = null;
        errorMessage = err instanceof Error ? err.message : String(err);
      }
    } else {
      deliveryMode = "handoff";
      status = "handoff";
      handoffUrl = `sms:${phone}?body=${encodeURIComponent(renderedBody)}`;
    }
  } else if (input.channel === "call") {
    const phone = (contact.phoneE164 ?? contact.phone ?? "").trim();
    if (!phone) {
      throw badRequest("Contact has no phone number.");
    }
    recipient = phone;
    deliveryMode = "handoff";
    status = "handoff";
    handoffUrl = `tel:${phone}`;
  } else if (input.channel === "email") {
    const email = contact.email?.trim();
    if (!email) {
      throw badRequest("Contact has no email address.");
    }
    recipient = email;
    deliveryMode = "api";
    const mailRes = await deps.outbound.send({
      from: {
        address: deps.config.systemFrom.address,
        name: input.senderName?.trim() || deps.config.systemFrom.name,
      },
      to: [email],
      subject: renderedSubject || "Follow-up",
      text: renderedBody,
      messageId: `<${outboundId}@multies.local>`,
    });
    status = mailRes.status;
    providerRef = mailRes.providerMessageId ?? null;
    handoffUrl = null;
  }

  await deps.db.insert(crmOutboundRequests).values({
    id: outboundId,
    orgId: input.orgId,
    requestId,
    contactId: contact.id,
    channel: input.channel,
    status,
    recipient,
    subject: renderedSubject,
    renderedBody,
    handoffUrl,
    providerRef,
    error: errorMessage,
    sentBy: input.senderUserId,
    createdAt: now,
  });

  // Starting a handoff or queueing email is not evidence of a first response.
  if (status === "sent" && deliveryMode === "api") {
    const contactUpdates: Partial<typeof contacts.$inferInsert> = {
      lastContactAt: now,
      updatedAt: now,
    };
    if (contact.firstResponseAt == null) {
      contactUpdates.firstResponseAt = now;
    }
    if (contact.firstContactAt == null) {
      contactUpdates.firstContactAt = now;
    }
    if (contact.leadState === "ASSIGNED" || contact.leadState === "DEDUPED_NEW") {
      contactUpdates.leadState = "CONTACTED";
    }

    await deps.db
      .update(contacts)
      .set(contactUpdates)
      .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, contact.id)));
  }

  const timelineTitle =
    status === "failed"
      ? `Outreach failed via ${input.channel}`
      : whatsappHandoffFallback
        ? "WhatsApp link prepared"
        : status === "handoff"
          ? `Handoff prepared via ${input.channel}`
          : status === "queued"
            ? `Outreach queued via ${input.channel}`
            : `Outreach sent via ${input.channel}`;
  const timelineSummary =
    status === "failed"
      ? (errorMessage ?? "Message delivery failed.").slice(0, 240)
      : whatsappHandoffFallback
        ? renderedBody
          ? `${renderedBody.slice(0, 190)} (WhatsApp link handoff)`
          : "WhatsApp link prepared (connect WhatsApp Business API in Channels for direct API send)"
        : renderedBody.slice(0, 240);

  await appendContactTimelineEvent(deps, {
    orgId: input.orgId,
    contactId: contact.id,
    kind: `outreach.${status}`,
    title: timelineTitle,
    summary: timelineSummary,
    metadata: {
      outboundId,
      requestId,
      channel: input.channel,
      status,
      deliveryMode,
      recipient,
      handoffUrl,
      providerRef,
      error: errorMessage,
      trackedLinkUrl,
      assetId: input.assetId?.trim() || null,
    },
    actorId: input.senderUserId,
    occurredAt: now,
  });

  return {
    duplicate: false,
    outboundId,
    status,
    deliveryMode,
    renderedBody,
    handoffUrl,
    trackedLinkUrl,
    providerRef,
    error: errorMessage,
  };
}

/**
 * Logs a phone call outcome on a contact, sets `firstResponseAt` when unset,
 * optionally updates `followUpAt`, and records a canonical timeline entry.
 */
export async function logCallOutcome(
  deps: Deps,
  input: {
    orgId: string;
    contactId: string;
    userId: string;
    outcome: CallOutcome;
    durationSec?: number;
    notes?: string;
    followUpAt?: Date | null;
  },
): Promise<{ ok: true }> {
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
    throw notFound("Contact");
  }

  const now = deps.now();
  const updates: Partial<typeof contacts.$inferInsert> = {
    lastContactAt: now,
    updatedAt: now,
  };
  if (contact.firstResponseAt == null) {
    updates.firstResponseAt = now;
  }
  if (contact.firstContactAt == null) {
    updates.firstContactAt = now;
  }
  if (contact.leadState === "ASSIGNED" || contact.leadState === "DEDUPED_NEW") {
    updates.leadState = "CONTACTED";
  }
  if (input.followUpAt !== undefined) {
    updates.followUpAt = input.followUpAt;
  }

  await deps.db
    .update(contacts)
    .set(updates)
    .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, contact.id)));

  if (input.followUpAt) await scheduleContactReminder(deps, input.orgId, contact.id, input.userId, input.followUpAt);
  await appendContactTimelineEvent(deps, {
    orgId: input.orgId,
    contactId: contact.id,
    kind: "call.logged",
    title: `Call logged (${input.outcome})`,
    summary: (input.notes ?? "").trim(),
    metadata: {
      outcome: input.outcome,
      durationSec: input.durationSec ?? null,
      followUpAt: input.followUpAt ? input.followUpAt.toISOString() : null,
    },
    actorId: input.userId,
    occurredAt: now,
  });

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Sequential 50-Lead Power Dialer (crmDialerSessions)
// ---------------------------------------------------------------------------

export interface DialerOutcomeEntry {
  outcome: string;
  notes?: string;
  userId: string;
  recordedAt: string;
}

export interface DialerSessionView {
  session: typeof crmDialerSessions.$inferSelect;
  contactIds: string[];
  outcomes: Record<string, DialerOutcomeEntry>;
  currentIndex: number;
  totalCount: number;
  remainingCount: number;
  status: "active" | "paused" | "completed";
  currentContact: typeof contacts.$inferSelect | null;
  mergedScript: string | null;
  templateTitle: string | null;
}

function parseContactIds(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

function parseOutcomes(raw: string): Record<string, DialerOutcomeEntry> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, DialerOutcomeEntry>;
  } catch {
    return {};
  }
}

/**
 * Creates a sequential Power Dialer / bulk outreach queue capped at 50 leads.
 */
export async function createDialerSession(
  deps: Deps,
  input: {
    orgId: string;
    userId: string;
    name?: string;
    channel: DialerChannel;
    templateId?: string;
    contactIds: string[];
  },
): Promise<DialerSessionView> {
  const uniqueIds = [
    ...new Set(input.contactIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  ];

  if (uniqueIds.length === 0) {
    throw badRequest("At least one contactId is required to start a dialer session.");
  }
  if (uniqueIds.length > MAX_DIALER_LEADS) {
    throw badRequest(
      `Power dialer sessions are capped at ${MAX_DIALER_LEADS} leads per queue.`,
    );
  }

  const now = deps.now();
  const id = newId("dls");

  await deps.db.insert(crmDialerSessions).values({
    id,
    orgId: input.orgId,
    userId: input.userId,
    name: input.name?.trim() || "Outreach queue",
    channel: input.channel,
    templateId: input.templateId?.trim() || null,
    contactIdsJson: JSON.stringify(uniqueIds),
    currentIndex: 0,
    outcomesJson: "{}",
    status: "active",
    createdAt: now,
    updatedAt: now,
  });

  return getDialerSession(deps, input.orgId, id);
}

/**
 * Loads a dialer session along with the current lead and pre-merged template script,
 * supporting crash-safe resume from `currentIndex`.
 */
export async function getDialerSession(
  deps: Deps,
  orgId: string,
  sessionId: string,
): Promise<DialerSessionView> {
  const [session] = await deps.db
    .select()
    .from(crmDialerSessions)
    .where(and(eq(crmDialerSessions.orgId, orgId), eq(crmDialerSessions.id, sessionId)))
    .limit(1);

  if (!session) {
    throw notFound("Dialer session");
  }

  const contactIds = parseContactIds(session.contactIdsJson);
  const outcomes = parseOutcomes(session.outcomesJson);
  const currentContactId = contactIds[session.currentIndex] ?? null;

  let currentContact: typeof contacts.$inferSelect | null = null;
  if (currentContactId) {
    const [row] = await deps.db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          eq(contacts.id, currentContactId),
          isNull(contacts.deletedAt),
        ),
      )
      .limit(1);
    currentContact = row ?? null;
  }

  let mergedScript: string | null = null;
  let templateTitle: string | null = null;
  if (session.templateId) {
    const [tpl] = await deps.db
      .select()
      .from(crmMessageTemplates)
      .where(
        and(
          eq(crmMessageTemplates.orgId, orgId),
          eq(crmMessageTemplates.id, session.templateId),
        ),
      )
      .limit(1);
    if (tpl) {
      templateTitle = tpl.title;
      mergedScript = renderOutreachTemplate(tpl.body, {
        contactName: currentContact?.name,
        contactDisplayName: currentContact?.displayName,
        contactEmail: currentContact?.email,
        contactPhone: currentContact?.phoneE164 ?? currentContact?.phone,
      });
    }
  }

  return {
    session,
    contactIds,
    outcomes,
    currentIndex: session.currentIndex,
    totalCount: contactIds.length,
    remainingCount: Math.max(0, contactIds.length - session.currentIndex),
    status: session.status,
    currentContact,
    mergedScript,
    templateTitle,
  };
}

/**
 * Records the outcome for the current lead in a Power Dialer queue, increments `currentIndex`,
 * and marks the session `completed` once all leads are processed.
 */
export async function advanceDialerSession(
  deps: Deps,
  input: {
    orgId: string;
    sessionId: string;
    userId: string;
    contactId: string;
    outcome: string;
    notes?: string;
  },
): Promise<DialerSessionView> {
  const [session] = await deps.db
    .select()
    .from(crmDialerSessions)
    .where(
      and(
        eq(crmDialerSessions.orgId, input.orgId),
        eq(crmDialerSessions.id, input.sessionId),
      ),
    )
    .limit(1);

  if (!session) {
    throw notFound("Dialer session");
  }

  if (session.status === "completed") {
    throw new HttpError(
      409,
      "dialer_session_completed",
      "Dialer session is already completed.",
    );
  }

  const contactIds = parseContactIds(session.contactIdsJson);
  if (!contactIds.includes(input.contactId)) {
    throw badRequest("Contact is not part of this dialer session.");
  }

  const now = deps.now();
  const outcomes = parseOutcomes(session.outcomesJson);
  outcomes[input.contactId] = {
    outcome: input.outcome.trim(),
    notes: input.notes?.trim() || undefined,
    userId: input.userId,
    recordedAt: now.toISOString(),
  };

  const nextIndex = Math.min(contactIds.length, session.currentIndex + 1);
  const nextStatus: "active" | "completed" =
    nextIndex >= contactIds.length ? "completed" : "active";

  await deps.db
    .update(crmDialerSessions)
    .set({
      outcomesJson: JSON.stringify(outcomes),
      currentIndex: nextIndex,
      status: nextStatus,
      updatedAt: now,
    })
    .where(
      and(
        eq(crmDialerSessions.orgId, input.orgId),
        eq(crmDialerSessions.id, session.id),
      ),
    );

  // Record canonical activity on the contact when it exists in the workspace.
  const [contact] = await deps.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, input.orgId),
        eq(contacts.id, input.contactId),
        isNull(contacts.deletedAt),
      ),
    )
    .limit(1);

  if (contact) {
    if (session.channel === "call" && CALL_OUTCOMES.has(input.outcome.trim())) {
      await logCallOutcome(deps, {
        orgId: input.orgId,
        contactId: contact.id,
        userId: input.userId,
        outcome: input.outcome.trim() as CallOutcome,
        notes: input.notes,
      });
    } else {
      await appendContactTimelineEvent(deps, {
        orgId: input.orgId,
        contactId: contact.id,
        kind: "dialer.outcome",
        title: `Dialer outcome (${input.outcome.trim()})`,
        summary: (input.notes ?? "").trim(),
        metadata: {
          sessionId: session.id,
          channel: session.channel,
          outcome: input.outcome.trim(),
        },
        actorId: input.userId,
        occurredAt: now,
      });
    }
  }

  return getDialerSession(deps, input.orgId, session.id);
}
