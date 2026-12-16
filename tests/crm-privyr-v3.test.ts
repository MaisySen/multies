/**
 * CRM Privyr Complete v3 offline deterministic tests.
 * Covers all 8 backend capabilities:
 * 1. First-class contacts.displayName + @clientName / {{clientName}} / {{contact.displayName}} merge precedence
 * 2. Inline manual activity editing (allowing manual logs, rejecting immutable system/consent events)
 * 3. Sequence enrollment timing (delayHours / startAt) preserving pause/resume arithmetic
 * 4. Tracked asset subteamId visibility + sanitized youtube & map Micro-Page blocks
 * 5. Inbound WhatsApp keyword rules CRUD, contains/exact/starts_with matching, hit counts, sequence enrollment & async WA hook
 * 6. Scheduled WABA broadcast campaigns CRUD, C9 consent enforcement, status transitions & due cron sweep
 * 7. Multi-turn WABA AI lead qualification engine, intent scoring, maxTurns budget cap & human handover timeline summary
 * 8. 1-click OAuth lead ad source status + historical backfill (dryRun + live idempotent import)
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { makeTestApp, Client } from "./helpers";
import type { AppEnv, Deps } from "@/server/context";
import {
  contacts,
  crmInboundKeywordRules,
  crmSequenceEnrollments,
  crmWhatsappCampaigns,
  directSocialLinks,
  msgChannels,
  msgConversations,
  socialPages,
} from "@/server/db/schema";
import { newId } from "@/server/lib/crypto";
import { HttpError } from "@/server/lib/errors";
import { nullLogger } from "@/server/lib/logger";
import {
  crmEngageRoutes,
  crmTrackedPublicRoutes,
} from "@/server/routes/crm-engage";
import {
  crmLeadsPublicRoutes,
  crmLeadsRoutes,
} from "@/server/routes/crm-leads";
import { loadFlagOverridesSafe } from "@/server/services/console/flags";
import {
  backfillLeadsFromProvider,
  getLeadSourcesOAuthStatus,
  processAsyncWhatsAppInboundLead,
} from "@/server/services/crm/adapters";
import {
  getQualifierSession,
  handoverQualifierSession,
  replyToQualifierSession,
  startQualifierSession,
} from "@/server/services/crm/ai-qualifier";
import {
  createCampaign,
  launchCampaign,
  listCampaignRecipients,
  processDueWhatsappCampaigns,
  updateCampaignRecipientStatus,
} from "@/server/services/crm/campaigns";
import { recordConsent } from "@/server/services/crm/consent";
import { ingestLead } from "@/server/services/crm/intake";
import {
  createKeywordRule,
  matchAndApplyKeywordRules,
} from "@/server/services/crm/keyword-rules";
import { logContactActivity } from "@/server/services/crm/metadata";
import {
  renderOutreachTemplate,
  sendOmnichannelOutreach,
} from "@/server/services/crm/outreach";
import {
  createSequence,
  enrollContactInSequence,
  pauseEnrollment,
  registerSequenceStepJob,
  resumeEnrollment,
} from "@/server/services/crm/sequences";
import {
  listContactTimelineEvents,
  updateManualTimelineEvent,
} from "@/server/services/crm/timeline";
import {
  createTrackedAsset,
  createTrackedLink,
  listTrackedAssets,
  openTrackedLink,
} from "@/server/services/crm/tracked-content";
import {
  createContact,
  listContacts,
  updateContact,
} from "@/server/services/suite/contacts";

const originalGlobalFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (async () => {
    throw new Error("Network access is forbidden in offline CRM Privyr v3 tests.");
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalGlobalFetch;
});

function buildCrmRouter(deps: Deps) {
  const router = new Hono<AppEnv>();
  router.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("ip", "127.0.0.1");
    c.set("requestId", "req_privyr_v3_test");
    c.set("log", deps.log ?? nullLogger);
    await loadFlagOverridesSafe(deps);
    await next();
  });
  router.route("/api/crm/leads", crmLeadsRoutes());
  router.route("/api/webhooks/leads", crmLeadsPublicRoutes());
  router.route("/api/crm/engage", crmEngageRoutes());
  router.route("/api/public/t", crmTrackedPublicRoutes());
  router.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        { error: { code: err.code, message: err.message, details: err.details } },
        err.status,
      );
    }
    return c.json({ error: { code: "internal", message: err.message } }, 500);
  });
  return router;
}

async function setup() {
  let clock = Date.parse("2026-12-15T09:00:00.000Z"); // Tuesday 09:00 UTC
  const ctx = await makeTestApp({
    APP_URL: "http://localhost",
    CRM_LEADS_V2: "on",
  });
  ctx.deps.now = () => new Date(clock);

  const authClient = new Client(ctx.app);
  await authClient.signup("owner@privyrv3.io", "Ada Owner", "Acme Realty");
  const me = (await authClient.get("/api/account/me")).body;
  const orgId: string = me.organization.id;
  const ownerId: string = me.user.id;

  const crmApp = buildCrmRouter(ctx.deps);
  const crmClient = new Client(crmApp);
  crmClient.cookie = authClient.cookie;

  registerSequenceStepJob();

  return {
    ...ctx,
    orgId,
    ownerId,
    actor: {
      orgId,
      userId: ownerId,
      email: "owner@privyrv3.io",
      name: "Ada Owner",
    },
    authClient,
    crmApp,
    crmClient,
    nowMs: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("CRM Privyr Complete v3 Backend", () => {
  it("1. contacts.displayName CRUD, search, and @clientName / {{clientName}} / {{contact.displayName}} merge precedence", async () => {
    const t = await setup();

    // Suite contact CRUD with displayName
    const created = await createContact(t.deps, t.actor, {
      email: "jon.smith@example.com",
      name: "Dr. Jonathan Smith",
      displayName: "Jon",
      phone: "+61 412 001 001",
    });
    expect(created?.displayName).toBe("Jon");

    const searched = await listContacts(t.deps, t.orgId, { q: "Jon" });
    expect(searched.contacts.some((c) => c.id === created?.id && c.displayName === "Jon")).toBe(true);

    const updated = await updateContact(t.deps, t.actor, created!.id, {
      displayName: "Johnny",
    });
    expect(updated?.displayName).toBe("Johnny");

    // Lead intake + PATCH route edit
    const intakeRes = await t.crmClient.post("/api/crm/leads/intake", {
      source: "meta_lead_ads",
      externalEventId: "evt_dn_001",
      name: "Dr. Eleanor Vance",
      displayName: "Ellie",
      phone: "+61 412 002 002",
      email: "eleanor@example.com",
    });
    expect(intakeRes.status).toBe(201);
    const leadId: string = intakeRes.body.canonicalContactId;

    const patchRes = await t.crmClient.patch(`/api/crm/leads/contacts/${leadId}`, {
      displayName: "El",
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.contact.displayName).toBe("El");

    // Template merge precedence: displayName > name > "there"
    expect(
      renderOutreachTemplate(
        "Hi @clientName / {{clientName}} / {{contact.displayName}} (full: {{contact.name}})",
        {
          contactName: "Dr. Eleanor Vance",
          contactDisplayName: "El",
        },
      ),
    ).toBe("Hi El / El / El (full: Dr. Eleanor Vance)");

    expect(
      renderOutreachTemplate("Hi @clientName", {
        contactName: "Dr. Eleanor Vance",
        contactDisplayName: null,
      }),
    ).toBe("Hi Dr. Eleanor Vance");

    expect(renderOutreachTemplate("Hi @clientName", {})).toBe("Hi there");

    // Verify sendOmnichannelOutreach and openTrackedLink both honor displayName
    await recordConsent(t.deps, {
      orgId: t.orgId,
      contactId: leadId,
      channel: "whatsapp",
      status: "GRANTED",
      method: "web_form",
      recordedBy: t.ownerId,
    });
    const sendRes = await sendOmnichannelOutreach(t.deps, {
      orgId: t.orgId,
      requestId: "req_dn_send_1",
      contactId: leadId,
      channel: "whatsapp",
      body: "Hi @clientName, checking in for {{contact.displayName}}!",
      senderUserId: t.ownerId,
    });
    expect(sendRes.renderedBody).toBe("Hi El, checking in for El!");

    const asset = await createTrackedAsset(t.deps, {
      orgId: t.orgId,
      kind: "page",
      title: "Proposal for @clientName",
      description: "Full name: {{contact.name}}",
      createdBy: t.ownerId,
    });
    const link = await createTrackedLink(t.deps, {
      orgId: t.orgId,
      assetId: asset.id,
      contactId: leadId,
      createdBy: t.ownerId,
    });
    const opened = await openTrackedLink(t.deps, {
      token: link.token,
      userAgent: "Mozilla/5.0 Chrome/130.0",
    });
    expect(opened.title).toBe("Proposal for El");
    expect(opened.description).toBe("Full name: Dr. Eleanor Vance");
    expect(opened.contactDisplayName).toBe("El");
  });

  it("2. Inline manual activity editing succeeds on manual notes/calls and rejects immutable system/consent events", async () => {
    const t = await setup();

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_tl_001",
      name: "Marcus Chen",
      phone: "+61 412 003 003",
      email: "marcus@example.com",
      consent: { channel: "whatsapp", method: "web_form" },
    });

    const logged = await logContactActivity(t.deps, t.orgId, lead.canonicalContactId, {
      kind: "call",
      summary: "Initial discovery call",
      actorId: t.ownerId,
    });

    // Manual call event can be edited inline via PATCH route
    const editRes = await t.crmClient.patch(
      `/api/crm/leads/contacts/${lead.canonicalContactId}/timeline/${logged.eventId}`,
      {
        summary: "Discovery call completed - budget confirmed",
        outcome: "connected",
        durationSec: 420,
      },
    );
    expect(editRes.status).toBe(200);
    expect(editRes.body.event.summary).toBe("Discovery call completed - budget confirmed");
    expect(editRes.body.event.metadata.outcome).toBe("connected");
    expect(editRes.body.event.metadata.durationSec).toBe(420);
    expect(editRes.body.event.metadata.editedBy).toBe(t.ownerId);

    // Find immutable lead.received and consent.recorded events
    const timeline = await listContactTimelineEvents(
      t.deps,
      t.orgId,
      lead.canonicalContactId,
    );
    const receivedEvent = timeline.find((e) => e.kind === "lead.received");
    const consentEvent = timeline.find((e) => e.kind === "consent.recorded");
    expect(receivedEvent).toBeDefined();
    expect(consentEvent).toBeDefined();

    // Immutable events must be rejected (403)
    const editReceived = await t.crmClient.patch(
      `/api/crm/leads/contacts/${lead.canonicalContactId}/timeline/${receivedEvent!.id}`,
      { summary: "Tampered intake" },
    );
    expect(editReceived.status).toBe(403);

    await expect(
      updateManualTimelineEvent(t.deps, {
        orgId: t.orgId,
        contactId: lead.canonicalContactId,
        eventId: consentEvent!.id,
        summary: "Tampered consent",
      }),
    ).rejects.toMatchObject({ status: 403, code: "timeline_event_immutable" });
  });

  it("3. Sequence enrollment timing supports delayHours and startAt while preserving pause/resume arithmetic", async () => {
    const t = await setup();
    const HOUR = 3_600_000;

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_seq_001",
      name: "Nadia Brooks",
      phone: "+61 412 004 004",
    });

    const seq = await createSequence(t.deps, {
      orgId: t.orgId,
      name: "Delayed Follow-Up",
      steps: [
        {
          id: "step_1",
          kind: "whatsapp",
          delayMs: 30 * 60_000, // +30m after base start
          title: "First WhatsApp",
          templateBody: "Hi @clientName",
        },
      ],
      createdBy: t.ownerId,
    });

    // Enroll with delayHours: 4 via HTTP route
    const enrollTime = t.nowMs();
    const enrollRes = await t.crmClient.post(`/api/crm/engage/sequences/${seq.id}/enroll`, {
      contactId: lead.canonicalContactId,
      delayHours: 4,
    });
    expect(enrollRes.status).toBe(201);
    const expectedDue = enrollTime + 4 * HOUR + 30 * 60_000;
    expect(Date.parse(enrollRes.body.nextDueAt)).toBe(expectedDue);

    // Pause after 1 hour, wait 5 hours, resume -> remaining 3h30m preserved cleanly
    t.advance(1 * HOUR);
    await pauseEnrollment(t.deps, t.orgId, enrollRes.body.id);
    t.advance(5 * HOUR);
    const resumed = await resumeEnrollment(t.deps, t.orgId, enrollRes.body.id);
    expect(resumed.nextDueAtMs).toBe(t.nowMs() + 3 * HOUR + 30 * 60_000);

    // Enroll with explicit ISO startAt
    const explicitStartIso = new Date(t.nowMs() + 12 * HOUR).toISOString();
    const enrolledStartAt = await enrollContactInSequence(t.deps, {
      orgId: t.orgId,
      sequenceId: seq.id,
      contactId: lead.canonicalContactId,
      enrolledBy: t.ownerId,
      startAt: explicitStartIso,
    });
    expect(enrolledStartAt.nextDueAt?.getTime()).toBe(
      Date.parse(explicitStartIso) + 30 * 60_000,
    );
  });

  it("4. Tracked assets support subteamId scoping and sanitized youtube & map Micro-Page blocks", async () => {
    const t = await setup();

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_ast_001",
      name: "Owen Park",
      displayName: "Owen",
      phone: "+61 412 005 005",
    });

    // Create workspace-wide asset + 2 subteam-scoped assets
    const globalAsset = await createTrackedAsset(t.deps, {
      orgId: t.orgId,
      kind: "page",
      title: "Global Showcase for @clientName",
      subteamId: null,
      pageBlocks: [
        { type: "heading", text: "Tour for @clientName" },
        {
          type: "youtube",
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          title: "Walkthrough Video",
        },
        {
          type: "map",
          label: "Showroom Location",
          address: "100 George St, Sydney NSW",
          lat: -33.860664,
          lng: 151.2099,
          zoom: 16,
        },
      ],
      createdBy: t.ownerId,
    });

    const teamAlphaAsset = await createTrackedAsset(t.deps, {
      orgId: t.orgId,
      kind: "link",
      title: "Alpha Pricing",
      subteamId: "subteam_alpha",
      externalUrl: "https://example.com/alpha",
      createdBy: t.ownerId,
    });

    const teamBetaAsset = await createTrackedAsset(t.deps, {
      orgId: t.orgId,
      kind: "link",
      title: "Beta Pricing",
      subteamId: "subteam_beta",
      externalUrl: "https://example.com/beta",
      createdBy: t.ownerId,
    });

    // Subteam filter returns matching subteam + workspace-wide assets only
    const alphaListRes = await t.crmClient.get(
      "/api/crm/engage/assets?subteamId=subteam_alpha",
    );
    expect(alphaListRes.status).toBe(200);
    const alphaIds = (alphaListRes.body.assets as Array<{ id: string }>).map((a) => a.id);
    expect(alphaIds).toContain(globalAsset.id);
    expect(alphaIds).toContain(teamAlphaAsset.id);
    expect(alphaIds).not.toContain(teamBetaAsset.id);

    const betaAssets = await listTrackedAssets(t.deps, t.orgId, {
      subteamId: "subteam_beta",
    });
    expect(betaAssets.map((a) => a.id)).toContain(teamBetaAsset.id);
    expect(betaAssets.map((a) => a.id)).not.toContain(teamAlphaAsset.id);

    // Invalid YouTube URL is rejected safely
    await expect(
      createTrackedAsset(t.deps, {
        orgId: t.orgId,
        kind: "page",
        title: "Bad Video",
        pageBlocks: [{ type: "youtube", url: "javascript:alert(1)" }],
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Public tracked link returns sanitized embed URLs for youtube & map blocks
    const link = await createTrackedLink(t.deps, {
      orgId: t.orgId,
      assetId: globalAsset.id,
      contactId: lead.canonicalContactId,
      createdBy: t.ownerId,
    });
    const publicRes = await t.crmApp.request(`/api/public/t/${link.token}`, {
      headers: { "user-agent": "Mozilla/5.0 Safari/605.1" },
    });
    expect(publicRes.status).toBe(200);
    const publicData = (await publicRes.json()) as {
      title: string;
      pageBlocks: Array<Record<string, unknown>>;
    };
    expect(publicData.title).toBe("Global Showcase for Owen");
    expect(publicData.pageBlocks[1]).toMatchObject({
      type: "youtube",
      videoId: "dQw4w9WgXcQ",
      embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    });
    expect(publicData.pageBlocks[2]).toMatchObject({
      type: "map",
      lat: -33.860664,
      lng: 151.2099,
      zoom: 16,
    });
    expect(String(publicData.pageBlocks[2]?.embedUrl)).toContain(
      "https://maps.google.com/maps?q=-33.860664%2C151.2099",
    );
    expect(String(publicData.pageBlocks[2]?.osmEmbedUrl)).toContain(
      "https://www.openstreetmap.org/export/embed.html",
    );
  });

  it("5. Inbound WhatsApp keyword rules match contains/exact/starts_with, increment hitCount, enroll sequences, and hook into async WA handler", async () => {
    const t = await setup();

    const seq = await createSequence(t.deps, {
      orgId: t.orgId,
      name: "Brochure Auto Sequence",
      steps: [
        {
          id: "s1",
          kind: "whatsapp",
          delayMs: 0,
          title: "Send brochure",
          templateBody: "Here is your brochure @clientName!",
        },
      ],
      createdBy: t.ownerId,
    });

    // CRUD via HTTP routes
    const createRes = await t.crmClient.post("/api/crm/leads/keyword-rules", {
      name: "Pricing Trigger",
      keywords: ["price", "brochure"],
      matchMode: "contains",
      sequenceId: seq.id,
      assignSubteamId: "subteam_sales",
    });
    expect(createRes.status).toBe(201);
    const pricingRuleId: string = createRes.body.rule.id;

    const exactRule = await createKeywordRule(t.deps, {
      orgId: t.orgId,
      name: "VIP Exact",
      keywords: ["VIP"],
      matchMode: "exact",
    });

    const startsRule = await createKeywordRule(t.deps, {
      orgId: t.orgId,
      name: "Book Prefix",
      keywords: ["book"],
      matchMode: "starts_with",
    });

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "whatsapp_inbound",
      externalEventId: "evt_kw_001",
      name: "Priya Nair",
      phone: "+61 412 006 006",
    });

    // Test exact rule (should NOT match "I am VIP", SHOULD match "vip")
    const noMatchExact = await matchAndApplyKeywordRules(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      messageText: "Hello there friend",
    });
    expect(noMatchExact.matched).toBe(false);

    const exactHit = await matchAndApplyKeywordRules(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      messageText: "  vip  ",
    });
    expect(exactHit.matched).toBe(true);
    expect(exactHit.ruleId).toBe(exactRule.id);
    expect(exactHit.hitCount).toBe(1);

    // Test starts_with rule
    const startsHit = await matchAndApplyKeywordRules(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      messageText: "BOOK a demo tomorrow",
    });
    expect(startsHit.matched).toBe(true);
    expect(startsHit.ruleId).toBe(startsRule.id);

    // Test async WhatsApp lead processor triggering contains rule + sequence enrollment
    const channelId = newId("ch");
    const convId = newId("conv");
    await t.deps.db.insert(msgChannels).values({
      id: channelId,
      orgId: t.orgId,
      provider: "whatsapp",
      name: "WA Cloud",
      externalId: "wa_phone_id_kw_1",
      handle: "+61400000001",
      status: "active",
      connectedAt: t.deps.now(),
      createdAt: t.deps.now(),
    });
    await t.deps.db.insert(msgConversations).values({
      id: convId,
      orgId: t.orgId,
      channelId,
      contactExternalId: "61412006007",
      contactName: "Samira Khan",
      status: "open",
      unreadCount: 1,
      lastMessageAt: t.deps.now(),
      createdAt: t.deps.now(),
    });

    const waRes = await processAsyncWhatsAppInboundLead(t.deps, {
      orgId: t.orgId,
      conversationId: convId,
      messageExternalId: "wamid_kw_1",
      contactExternalId: "61412006007",
      contactName: "Samira Khan",
      text: "Can you send me the PRICE list please?",
    });

    expect(waRes.optedOut).toBe(false);
    expect(waRes.keywordMatch.matched).toBe(true);
    expect(waRes.keywordMatch.ruleId).toBe(pricingRuleId);
    expect(waRes.keywordMatch.enrolledSequenceId).toBe(seq.id);

    const [updatedRule] = await t.deps.db
      .select()
      .from(crmInboundKeywordRules)
      .where(eq(crmInboundKeywordRules.id, pricingRuleId));
    expect(updatedRule?.hitCount).toBe(1);

    const enrollments = await t.deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(
        and(
          eq(crmSequenceEnrollments.orgId, t.orgId),
          eq(crmSequenceEnrollments.contactId, waRes.lead.canonicalContactId),
        ),
      );
    expect(enrollments.length).toBe(1);

    const timeline = await listContactTimelineEvents(
      t.deps,
      t.orgId,
      waRes.lead.canonicalContactId,
    );
    expect(timeline.some((e) => e.kind === "keyword_rule_matched")).toBe(true);

    // Update & Delete via HTTP routes
    const patchRes = await t.crmClient.patch(
      `/api/crm/leads/keyword-rules/${pricingRuleId}`,
      { enabled: false },
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.rule.enabled).toBe(false);

    const delRes = await t.crmClient.del(
      `/api/crm/leads/keyword-rules/${pricingRuleId}`,
    );
    expect(delRes.status).toBe(200);
  });

  it("6. Scheduled WABA broadcast campaigns enforce C9 consent, track sent->delivered->read->replied, and sweep due schedules", async () => {
    const t = await setup();
    const HOUR = 3_600_000;

    const consentedLead = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_cmp_001",
      name: "Hannah Abbott",
      displayName: "Hannah",
      phone: "+61 412 007 001",
      consent: { channel: "whatsapp", method: "web_form" },
    });
    const unconsentedLead = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_cmp_002",
      name: "Lucas Reed",
      phone: "+61 412 007 002",
    });

    // Create campaign via HTTP route
    const createRes = await t.crmClient.post("/api/crm/engage/campaigns", {
      name: "December Open House",
      channel: "whatsapp_cloud",
      bodyTemplate: "Hi @clientName, join our open house this Saturday!",
      contactIds: [consentedLead.canonicalContactId, unconsentedLead.canonicalContactId],
    });
    expect(createRes.status).toBe(201);
    const campaignId: string = createRes.body.campaign.id;
    expect(createRes.body.campaign.totalRecipients).toBe(2);

    // Launch immediately -> consented sent, unconsented skipped_consent
    const launchRes = await launchCampaign(t.deps, t.orgId, campaignId, {
      actorId: t.ownerId,
      whatsappAdapter: {
        send: async ({ to }) => ({ providerRef: `waba_msg_${to}` }),
      },
    });
    expect(launchRes.queued).toBe(false);
    expect(launchRes.campaign.status).toBe("completed");
    expect(launchRes.sentCount).toBe(1);
    expect(launchRes.failedCount).toBe(1);
    expect(launchRes.skippedConsentCount).toBe(1);

    const recipients = await listCampaignRecipients(t.deps, t.orgId, campaignId);
    const sentRecipient = recipients.find(
      (r) => r.contactId === consentedLead.canonicalContactId,
    );
    const skippedRecipient = recipients.find(
      (r) => r.contactId === unconsentedLead.canonicalContactId,
    );
    expect(sentRecipient?.status).toBe("sent");
    expect(skippedRecipient?.status).toBe("skipped_consent");

    // Status transitions: sent -> delivered -> read -> replied
    const d1 = await updateCampaignRecipientStatus(t.deps, {
      orgId: t.orgId,
      campaignId,
      recipientId: sentRecipient!.id,
      status: "delivered",
    });
    expect(d1.recipient.status).toBe("delivered");
    expect(d1.campaign.deliveredCount).toBe(1);

    const d2 = await t.crmClient.post(
      `/api/crm/engage/campaigns/${campaignId}/recipients/${sentRecipient!.id}/status`,
      { status: "read" },
    );
    expect(d2.status).toBe(200);
    expect(d2.body.recipient.status).toBe("read");
    expect(d2.body.campaign.readCount).toBe(1);

    const d3 = await t.crmClient.post(
      `/api/crm/engage/campaigns/${campaignId}/recipients/${sentRecipient!.id}/status`,
      { status: "replied" },
    );
    expect(d3.status).toBe(200);
    expect(d3.body.recipient.status).toBe("replied");
    expect(d3.body.campaign.repliedCount).toBe(1);

    // Scheduled campaign queued until due, then dispatched by processDueWhatsappCampaigns
    const futureTime = new Date(t.nowMs() + 2 * HOUR);
    const scheduled = await createCampaign(t.deps, {
      orgId: t.orgId,
      name: "Scheduled Promo",
      channel: "whatsapp_cloud",
      bodyTemplate: "Hi @clientName, promo starts now!",
      scheduledAt: futureTime,
      contactIds: [consentedLead.canonicalContactId],
      createdBy: t.ownerId,
    });
    expect(scheduled.campaign.status).toBe("scheduled");

    const beforeDue = await processDueWhatsappCampaigns(t.deps);
    expect(beforeDue.processed).toBe(0);

    t.advance(2 * HOUR + 1000);
    const afterDue = await processDueWhatsappCampaigns(t.deps);
    expect(afterDue.processed).toBe(1);
    expect(afterDue.sent).toBe(1);
    expect(afterDue.campaignIds).toContain(scheduled.campaign.id);

    const [doneRow] = await t.deps.db
      .select()
      .from(crmWhatsappCampaigns)
      .where(eq(crmWhatsappCampaigns.id, scheduled.campaign.id));
    expect(doneRow?.status).toBe("completed");
  });

  it("7. Multi-turn AI Lead Qualification scores intent, enforces maxTurns cap, and writes rich handover timeline summary", async () => {
    const t = await setup();

    const leadHot = await ingestLead(t.deps, t.orgId, {
      source: "meta_lead_ads",
      externalEventId: "evt_qual_hot",
      name: "Claire Foster",
      displayName: "Claire",
      phone: "+61 412 008 001",
    });

    // Start session via HTTP route
    const startRes = await t.crmClient.post("/api/crm/engage/qualifier/sessions", {
      contactId: leadHot.canonicalContactId,
      channel: "whatsapp",
      maxTurns: 4,
      questions: [
        "What property type are you looking for?",
        "What is your target timeline?",
        "What budget range are you considering?",
      ],
    });
    expect(startRes.status).toBe(201);
    const hotSessionId: string = startRes.body.session.id;
    expect(startRes.body.messages.length).toBe(1);
    expect(startRes.body.messages[0].role).toBe("assistant");
    expect(startRes.body.messages[0].content).toContain("Claire");

    // Turn 1: substantive answer with high-intent signals
    const r1 = await t.crmClient.post(
      `/api/crm/engage/qualifier/sessions/${hotSessionId}/reply`,
      { message: "Looking for a 3-bedroom townhouse and ready to buy, please send pricing." },
    );
    expect(r1.status).toBe(200);
    expect(r1.body.session.turnsUsed).toBe(1);
    expect(r1.body.session.intentScore).toBeGreaterThanOrEqual(30);

    // Turn 2: budget + urgent timeline -> triggers high-intent auto-handover
    const r2 = await replyToQualifierSession(t.deps, {
      orgId: t.orgId,
      sessionId: hotSessionId,
      message: "We need to move this month with a budget of $950k and want to book a viewing.",
      actorId: t.ownerId,
    });
    expect(r2.autoHandedOver).toBe(true);
    expect(r2.session.status).toBe("handed_over");
    expect(r2.session.intentScore).toBeGreaterThanOrEqual(75);
    expect(r2.session.intentLabel).toBe("high");
    expect(r2.session.intentTier).toBe("hot");
    expect(r2.session.answers.extracted.budget).toContain("$950k");
    expect(r2.session.answers.extracted.timeline?.toLowerCase()).toContain("this month");

    const hotTimeline = await listContactTimelineEvents(
      t.deps,
      t.orgId,
      leadHot.canonicalContactId,
    );
    const handoverEvent = hotTimeline.find((e) => e.kind === "ai_qualifier.handed_over");
    expect(handoverEvent).toBeDefined();
    expect(handoverEvent?.summary).toContain("$950k");

    // Second lead: enforce maxTurns budget cap + explicit manual handover route
    const leadCold = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_qual_cap",
      name: "Ben Turner",
      phone: "+61 412 008 002",
    });

    const capped = await startQualifierSession(t.deps, {
      orgId: t.orgId,
      contactId: leadCold.canonicalContactId,
      maxTurns: 2,
      actorId: t.ownerId,
    });

    await replyToQualifierSession(t.deps, {
      orgId: t.orgId,
      sessionId: capped.session.id,
      message: "Just exploring some options.",
    });
    const turn2 = await replyToQualifierSession(t.deps, {
      orgId: t.orgId,
      sessionId: capped.session.id,
      message: "Not sure yet on timing.",
    });
    expect(turn2.session.turnsUsed).toBe(2);
    expect(turn2.session.status).toBe("budget_exhausted");

    // Further replies after budget cap are rejected with 409
    await expect(
      replyToQualifierSession(t.deps, {
        orgId: t.orgId,
        sessionId: capped.session.id,
        message: "One more message",
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Manual handover still succeeds on exhausted session
    const manualHandover = await handoverQualifierSession(t.deps, {
      orgId: t.orgId,
      sessionId: capped.session.id,
      reason: "Rep took over manually",
      assignToUserId: t.ownerId,
      actorId: t.ownerId,
    });
    expect(manualHandover.session.status).toBe("handed_over");
    expect(manualHandover.assignedToUserId).toBe(t.ownerId);

    const fetched = await getQualifierSession(t.deps, t.orgId, capped.session.id);
    expect(fetched.messages.length).toBeGreaterThanOrEqual(5);
  });

  it("8. 1-click OAuth lead ad source status and historical backfill (dryRun + live idempotent import)", async () => {
    const t = await setup();

    // Seed a connected Facebook Page & direct TikTok OAuth link
    await t.deps.db.insert(socialPages).values({
      orgId: t.orgId,
      app: "facebook",
      pageId: "pg_acme_123",
      key: "fb:pg_acme_123",
      viaAccountId: "acct_fb_1",
      name: "Acme Realty Page",
      state: "ok",
      addedAt: t.deps.now(),
      checkedAt: t.deps.now(),
    });
    await t.deps.db.insert(directSocialLinks).values({
      id: newId("dsl"),
      orgId: t.orgId,
      provider: "tiktok",
      providerUserId: "tt_user_99",
      username: "acmerealty",
      displayName: "Acme Realty TikTok",
      accessTokenEnc: "enc_tok",
      status: "active",
      createdAt: t.deps.now(),
      updatedAt: t.deps.now(),
    });

    // Check oauth-status via HTTP route
    const statusRes = await t.crmClient.get("/api/crm/leads/sources/oauth-status");
    expect(statusRes.status).toBe(200);
    const providers = statusRes.body.providers as Array<{
      provider: string;
      connected: boolean;
      mode: string;
      accountLabel: string | null;
    }>;
    const meta = providers.find((p) => p.provider === "meta");
    const tiktok = providers.find((p) => p.provider === "tiktok");
    const google = providers.find((p) => p.provider === "google_ads");
    expect(meta).toMatchObject({
      connected: true,
      mode: "oauth",
      accountLabel: "Acme Realty Page",
    });
    expect(tiktok).toMatchObject({
      connected: true,
      mode: "oauth",
      accountLabel: "Acme Realty TikTok",
    });
    expect(google?.connected).toBe(false);

    // Pre-existing contact to test merge during backfill
    await ingestLead(t.deps, t.orgId, {
      source: "manual",
      externalEventId: "evt_bf_existing",
      name: "Existing Lead",
      phone: "+61 412 009 002",
    });

    const sampleLeads = [
      {
        externalEventId: "meta_bf_1",
        name: "Sophie Laurent",
        displayName: "Sophie",
        phone: "+61 412 009 001",
        email: "sophie@example.com",
        receivedAt: t.nowMs() - 2 * 3_600_000,
      },
      {
        externalEventId: "meta_bf_2",
        name: "Existing Lead Updated",
        phone: "+61 412 009 002",
        receivedAt: t.nowMs() - 4 * 3_600_000,
      },
      {
        // Outside 24h window -> filtered out
        externalEventId: "meta_bf_old",
        name: "Old Lead",
        phone: "+61 412 009 099",
        receivedAt: t.nowMs() - 48 * 3_600_000,
      },
    ];

    // Dry run: previews without writing to DB
    const dryRes = await t.crmClient.post("/api/crm/leads/sources/backfill", {
      provider: "meta",
      pastHours: 24,
      dryRun: true,
      sampleLeads,
    });
    expect(dryRes.status).toBe(200);
    expect(dryRes.body.found).toBe(2);
    expect(dryRes.body.imported).toBe(1);
    expect(dryRes.body.merged).toBe(1);
    expect(dryRes.body.duplicatesSkipped).toBe(0);

    const [notInsertedYet] = await t.deps.db
      .select()
      .from(contacts)
      .where(and(eq(contacts.orgId, t.orgId), eq(contacts.email, "sophie@example.com")));
    expect(notInsertedYet).toBeUndefined();

    // Live import
    const liveRes = await backfillLeadsFromProvider(t.deps, {
      orgId: t.orgId,
      provider: "meta",
      pastHours: 24,
      dryRun: false,
      sampleLeads,
    });
    expect(liveRes.found).toBe(2);
    expect(liveRes.imported).toBe(1);
    expect(liveRes.merged).toBe(1);
    expect(liveRes.duplicatesSkipped).toBe(0);

    // Re-running live backfill is 100% idempotent (C1)
    const replayRes = await backfillLeadsFromProvider(t.deps, {
      orgId: t.orgId,
      provider: "meta",
      pastHours: 24,
      dryRun: false,
      sampleLeads,
    });
    expect(replayRes.found).toBe(2);
    expect(replayRes.imported).toBe(0);
    expect(replayRes.merged).toBe(0);
    expect(replayRes.duplicatesSkipped).toBe(2);

    // OAuth status now records lastSyncedAt and leadCount
    const afterStatus = await getLeadSourcesOAuthStatus(t.deps, t.orgId);
    const metaAfter = afterStatus.providers.find((p) => p.provider === "meta");
    expect(metaAfter?.leadCount).toBe(2);
    expect(metaAfter?.lastSyncedAt).not.toBeNull();
  });
});
