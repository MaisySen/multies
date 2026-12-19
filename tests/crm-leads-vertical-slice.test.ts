/**
 * CRM Leads v2 & Universal Capture vertical-slice offline deterministic tests.
 * Covers Privyr parity traces T1-T6, T10, T12, and T13 with poisoned global fetch
 * and a deterministic fake clock.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { makeTestApp, Client } from "./helpers";
import type { AppEnv, Deps } from "@/server/context";
import {
  contactTimelineEvents,
  contacts,
  leadEvents,
  msgChannels,
  msgConversations,
} from "@/server/db/schema";
import { hmacSha256Hex, newId } from "@/server/lib/crypto";
import { HttpError } from "@/server/lib/errors";
import { nullLogger } from "@/server/lib/logger";
import { crmLeadsPublicRoutes, crmLeadsRoutes } from "@/server/routes/crm-leads";
import { loadFlagOverridesSafe } from "@/server/services/console/flags";
import { enqueue, runDueJobs } from "@/server/services/jobs";
import {
  assignLead,
  checkUncontactedEscalation,
  createAssignmentRule,
  registerLeadEscalationJob,
  setMemberDutyStatus,
} from "@/server/services/crm/assignment";
import {
  getCurrentConsent,
  handleInboundOptOut,
  listContactConsents,
  recordConsent,
  requireChannelConsent,
} from "@/server/services/crm/consent";
import {
  listDedupeReviewQueue,
  resolveDedupeReview,
} from "@/server/services/crm/dedupe";
import { ingestLead } from "@/server/services/crm/intake";
import {
  DEFAULT_LEAD_STAGES,
  assignContactGroup,
  createCustomField,
  createGroup,
  deleteCustomField,
  deleteGroup,
  deleteLeadStage,
  getCustomFieldValues,
  listContactGroups,
  listCustomFields,
  listGroups,
  listLeadStages,
  removeContactGroup,
  setContactLeadStatus,
  setCustomFieldValue,
  upsertLeadStage,
} from "@/server/services/crm/metadata";
import { listContactTimelineEvents } from "@/server/services/crm/timeline";
import {
  commitContactsImport,
  ingestExternalAdLead,
  ingestForwardedLeadEmail,
  ingestFromFormSubmission,
  ingestMetaLeadgenWebhook,
  ingestSmartHookPayload,
  parseForwardedLeadEmail,
  previewContactsImport,
  registerAsyncWhatsAppLeadJob,
  verifyMetaSignature,
} from "@/server/services/crm/adapters";

const originalGlobalFetch = globalThis.fetch;

beforeAll(() => {
  // Poison globalThis.fetch to guarantee 100% offline deterministic execution.
  globalThis.fetch = (async () => {
    throw new Error("Network access is forbidden in offline CRM lead tests.");
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalGlobalFetch;
});

function buildLeadsRouter(deps: Deps) {
  const router = new Hono<AppEnv>();
  router.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("ip", "127.0.0.1");
    c.set("requestId", "req_test");
    c.set("log", deps.log ?? nullLogger);
    await loadFlagOverridesSafe(deps);
    await next();
  });
  router.route("/api/crm/leads", crmLeadsRoutes());
  router.route("/api/webhooks/leads", crmLeadsPublicRoutes());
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

async function setup(envOverrides: Record<string, string> = {}) {
  let clock = Date.parse("2026-12-14T10:00:00.000Z"); // Monday 10:00 UTC
  const ctx = await makeTestApp({
    APP_URL: "http://localhost",
    CRM_LEADS_V2: "on",
    CRM_TIMELINE: "on",
    ...envOverrides,
  });
  ctx.deps.now = () => new Date(clock);

  const authClient = new Client(ctx.app);
  await authClient.signup("owner@acme.io", "Ada Owner", "Acme Realty");
  const me = (await authClient.get("/api/account/me")).body;
  const orgId: string = me.organization.id;
  const ownerId: string = me.user.id;

  const leadsApp = buildLeadsRouter(ctx.deps);
  const leadsClient = new Client(leadsApp);
  leadsClient.cookie = authClient.cookie;

  registerLeadEscalationJob();
  registerAsyncWhatsAppLeadJob();

  return {
    ...ctx,
    orgId,
    ownerId,
    authClient,
    leadsApp,
    leadsClient,
    nowMs: () => clock,
    setClock: (iso: string) => {
      clock = Date.parse(iso);
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("CRM Leads v2 vertical slice (Privyr T1-T6, T10, T12, T13)", () => {
  it("keeps the contact directory separate from qualified leads and promotes in place", async () => {
    const t = await setup();
    const at = new Date(t.nowMs());
    await t.deps.db.insert(contacts).values([
      { id: "c_correspondent", orgId: t.orgId, name: "Correspondent", source: "mail", email: "person@example.net", messageCount: 12, createdAt: at, updatedAt: at },
      { id: "c_import", orgId: t.orgId, name: "Imported address", source: "import", email: "import@example.net", createdAt: at, updatedAt: at },
      { id: "c_manual", orgId: t.orgId, name: "Saved prospect", source: "manual", email: "saved@example.net", notes: "Keep this note", createdAt: at, updatedAt: at },
      { id: "c_legacy", orgId: t.orgId, name: "Worked lead", source: "mail", leadStatus: "qualified", email: "worked@example.net", createdAt: at, updatedAt: at },
      { id: "c_canonical", orgId: t.orgId, name: "Existing matched record", source: "mail", email: "match@example.net", createdAt: at, updatedAt: at },
      { id: "c_merged", orgId: t.orgId, name: "Merged lead duplicate", source: "mail", leadSource: "meta_lead_ads", leadState: "DEDUPED_MERGED", canonicalContactId: "c_canonical", createdAt: at, updatedAt: at },
      { id: "c_pending", orgId: t.orgId, name: "Pending intake", source: "mail", leadSource: "meta_lead_ads", canonicalContactId: "__pending__", createdAt: at, updatedAt: at },
    ]);
    await t.deps.db.insert(leadEvents).values({
      id: "evt_merge", orgId: t.orgId, source: "meta_lead_ads", externalEventId: "test-merge", contactId: "c_merged",
      canonicalContactId: "c_canonical", status: "deduped_merged", receivedAt: at, createdAt: at,
    });
    const nowLead = await t.leadsClient.post("/api/crm/leads/intake", {
      source: "manual", name: "Explicit intake", email: "lead@example.net", externalEventId: "explicit-1",
    });
    expect(nowLead.status).toBe(201);
    const qualified = ["c_canonical", "c_legacy", nowLead.body.canonicalContactId];
    const leadsPath = "/api/crm/leads/contacts";
    const directoryPath = "/api/contacts";
    const leadList = await t.leadsClient.get(leadsPath);
    expect(leadList.status).toBe(200);
    expect(leadList.body.total).toBe(3);
    expect(leadList.body.contacts.map((entry: { id: string }) => entry.id).sort()).toEqual(qualified.sort());
    expect((await t.leadsClient.get(leadsPath + "?q=Correspondent")).body.total).toBe(0);
    const directory = await t.authClient.get(directoryPath);
    expect(directory.body.contacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "c_correspondent", isLead: false }),
      expect.objectContaining({ id: "c_import", isLead: false }),
      expect.objectContaining({ id: "c_canonical", isLead: true }),
    ]));
    expect((await t.authClient.get(directoryPath + "/c_manual")).body.contact.isLead).toBe(false);

    expect((await t.leadsClient.get(leadsPath + "/c_correspondent")).status).toBe(404);
    expect((await t.leadsClient.get(leadsPath + "/c_legacy")).body.contact.id).toBe("c_legacy");
    const onlyContacts = await t.authClient.get("/api/crm/contacts?membership=contact&source=mail&q=Correspondent");
    expect(onlyContacts.status).toBe(200);
    expect(onlyContacts.body.contacts.map((row: { id: string }) => row.id)).toEqual(["c_correspondent"]);
    expect((await t.authClient.post("/api/crm/contacts/merge", {
      primaryId: "c_correspondent", duplicateId: "c_legacy",
    })).status).toBe(409);

    const markPath = leadsPath + "/c_manual/promote";
    expect((await t.leadsClient.post(leadsPath + "/c_merged/promote")).status).toBe(404);
    expect((await t.leadsClient.post(markPath)).body).toEqual({ contactId: "c_manual", isLead: true });
    const detail = (await t.authClient.get(directoryPath + "/c_manual")).body.contact;
    expect(detail).toMatchObject({ id: "c_manual", source: "manual", leadSource: "manual", notes: "Keep this note", isLead: true });
    expect((await t.leadsClient.post(markPath)).status).toBe(200);
    expect((await t.authClient.get(directoryPath + "/c_manual")).body.contact.version).toBe(detail.version);
    expect((await t.leadsClient.get(leadsPath)).body.total).toBe(4);

    const csv = await t.leadsClient.get("/api/crm/leads/export.csv");
    expect(csv.status).toBe(200);
    expect(csv.body).toContain("Saved prospect");
    expect(csv.body).toContain("Existing matched record");
    expect(csv.body).not.toContain("Correspondent");
    expect(csv.body).not.toContain("Imported address");
    expect((await t.leadsClient.get("/api/crm/leads/stats/by-source")).body.reportCard.totalLeads).toBe(4);
    expect((await t.leadsClient.post(leadsPath + "/c_correspondent/promote")).status).toBe(200);
    const uncontacted = await t.leadsClient.get(leadsPath + "?tab=uncontacted&q=Correspondent");
    expect(uncontacted.body.contacts).toMatchObject([{ id: "c_correspondent", firstResponseAt: null }]);
  });

  it("T1: idempotent lead intake replays without duplicate contacts or timeline events", async () => {
    const t = await setup();

    const first = await ingestLead(t.deps, t.orgId, {
      source: "meta_lead_ads",
      externalEventId: "evt_meta_001",
      name: "Jordan Lee",
      phone: "+61 412 345 678",
      email: "jordan@example.com",
    });

    expect(first.duplicate).toBe(false);
    expect(first.dedupeOutcome).toBe("NEW");

    const replay = await ingestLead(t.deps, t.orgId, {
      source: "meta_lead_ads",
      externalEventId: "evt_meta_001",
      name: "Jordan Lee",
      phone: "+61 412 345 678",
      email: "jordan@example.com",
    });

    expect(replay.duplicate).toBe(true);
    expect(replay.leadEventId).toBe(first.leadEventId);
    expect(replay.contactId).toBe(first.contactId);
    expect(replay.canonicalContactId).toBe(first.canonicalContactId);

    const allContacts = await t.db
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, t.orgId));
    expect(allContacts).toHaveLength(1);

    const allEvents = await t.db
      .select()
      .from(leadEvents)
      .where(eq(leadEvents.orgId, t.orgId));
    expect(allEvents).toHaveLength(1);

    const timeline = await listContactTimelineEvents(t.deps, t.orgId, first.canonicalContactId);
    const receivedEvents = timeline.filter((e) => e.kind === "lead.received");
    expect(receivedEvents).toHaveLength(1);
  });

  it("T2: phone-only lead with email null succeeds, normalizes phoneE164, and lists cleanly", async () => {
    const t = await setup();

    const res = await t.leadsClient.post("/api/crm/leads/intake", {
      source: "manual",
      externalEventId: "phone_only_1",
      name: "Sam PhoneOnly",
      email: null,
      phone: "0412 345 678",
      defaultCountryCode: "61",
    });

    expect(res.status).toBe(201);
    expect(res.body.dedupeOutcome).toBe("NEW");

    const [row] = await t.db
      .select()
      .from(contacts)
      .where(and(eq(contacts.orgId, t.orgId), eq(contacts.id, res.body.canonicalContactId)));
    expect(row).toBeDefined();
    expect(row.email).toBeNull();
    expect(row.phoneE164).toBe("+61412345678");
    expect(row.name).toBe("Sam PhoneOnly");

    const tlRes = await t.leadsClient.get(
      `/api/crm/leads/contacts/${res.body.canonicalContactId}/timeline`,
    );
    expect(tlRes.status).toBe(200);
    expect(tlRes.body.events.length).toBeGreaterThanOrEqual(1);
  });

  it("T3: exact E.164 phone match auto-merges, enriches missing fields, and keeps unified timeline", async () => {
    const t = await setup();

    const first = await ingestLead(t.deps, t.orgId, {
      source: "whatsapp_inbound",
      externalEventId: "wa_msg_1",
      phone: "0412-555-777",
      defaultCountryCode: "61",
      notes: "Interested in 3BR apartment",
    });
    expect(first.dedupeOutcome).toBe("NEW");

    t.advance(60_000);

    const second = await ingestLead(t.deps, t.orgId, {
      source: "multies_form",
      externalEventId: "form_sub_2",
      name: "Priya Nair",
      email: "priya@example.com",
      phone: "+61 412 555 777",
      notes: "Budget 900k",
    });

    expect(second.duplicate).toBe(false);
    expect(second.dedupeOutcome).toBe("MERGED");
    expect(second.leadState).toBe("DEDUPED_MERGED");
    expect(second.canonicalContactId).toBe(first.canonicalContactId);
    expect(second.contactId).not.toBe(first.canonicalContactId);

    const [canonical] = await t.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, first.canonicalContactId));
    expect(canonical.name).toBe("Priya Nair");
    expect(canonical.email).toBe("priya@example.com");
    expect(canonical.notes).toContain("Interested in 3BR apartment");
    expect(canonical.notes).toContain("Budget 900k");

    // Timeline queried via canonical ID or merged alias ID returns events from both.
    const timelineFromCanonical = await listContactTimelineEvents(
      t.deps,
      t.orgId,
      first.canonicalContactId,
    );
    const timelineFromAlias = await listContactTimelineEvents(
      t.deps,
      t.orgId,
      second.contactId,
    );
    expect(timelineFromCanonical.map((e) => e.id)).toEqual(
      timelineFromAlias.map((e) => e.id),
    );
    expect(timelineFromCanonical.filter((e) => e.kind === "lead.received")).toHaveLength(2);
    expect(timelineFromCanonical.some((e) => e.kind === "lead.dedupe_merged")).toBe(true);
  });

  it("T4: email-only match creates DEDUPE_REVIEW, blocks assignment, and resolves via merge and keep_separate", async () => {
    const t = await setup();

    await createAssignmentRule(t.deps, {
      orgId: t.orgId,
      name: "Default RR",
      priority: 10,
      strategy: "round_robin",
      memberIds: ["rep_a", "rep_b"],
    });

    const base = await ingestLead(t.deps, t.orgId, {
      source: "multies_form",
      externalEventId: "email_base_1",
      name: "Alex Shared",
      email: "shared@family.org",
    });
    expect(base.dedupeOutcome).toBe("NEW");
    expect(base.assignedUserId).toBe("rep_a");

    // Duplicate email with different phone -> REVIEW, blocks assignment.
    const reviewMergeCandidate = await ingestLead(t.deps, t.orgId, {
      source: "smart_hook",
      externalEventId: "email_dup_merge",
      email: "SHARED@family.org",
      phone: "+61499111222",
      notes: "Asked for brochure",
    });
    expect(reviewMergeCandidate.dedupeOutcome).toBe("REVIEW");
    expect(reviewMergeCandidate.leadState).toBe("DEDUPE_REVIEW");
    expect(reviewMergeCandidate.assignedUserId).toBeNull();

    const queue = await listDedupeReviewQueue(t.deps, t.orgId);
    expect(queue).toHaveLength(1);

    const mergeRes = await resolveDedupeReview(t.deps, {
      orgId: t.orgId,
      outcomeId: queue[0].id,
      resolution: "merge",
      resolvedBy: t.ownerId,
    });
    expect(mergeRes.canonicalContactId).toBe(base.canonicalContactId);

    const [enriched] = await t.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, base.canonicalContactId));
    expect(enriched.phoneE164).toBe("+61499111222");
    expect(enriched.notes).toContain("Asked for brochure");

    // Second email-only duplicate resolved via keep_separate -> triggers assignment!
    const reviewSeparateCandidate = await ingestLead(t.deps, t.orgId, {
      source: "smart_hook",
      externalEventId: "email_dup_separate",
      name: "Casey Partner",
      email: "shared@family.org",
      phone: "+61499333444",
    });
    expect(reviewSeparateCandidate.dedupeOutcome).toBe("REVIEW");
    expect(reviewSeparateCandidate.assignedUserId).toBeNull();

    const queue2 = await listDedupeReviewQueue(t.deps, t.orgId);
    expect(queue2).toHaveLength(1);

    const sepRes = await t.leadsClient.post(
      `/api/crm/leads/dedupe/review/${queue2[0].id}/resolve`,
      { resolution: "keep_separate" },
    );
    expect(sepRes.status).toBe(200);
    expect(sepRes.body.canonicalContactId).toBe(reviewSeparateCandidate.contactId);

    const [promoted] = await t.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, reviewSeparateCandidate.contactId));
    expect(promoted.leadState).toBe("ASSIGNED");
    expect(promoted.ownerUserId).toBe("rep_b");
  });

  it("T5: priority rules, round-robin, weighted routing, and on/off-duty + working hours skipping", async () => {
    const t = await setup();

    // Set clock to Monday 10:00 UTC.
    t.setClock("2026-12-14T10:00:00.000Z");

    // rep_off is manually off duty; rep_hours only works 14:00-18:00 UTC (so out of hours at 10:00).
    await setMemberDutyStatus(t.deps, {
      orgId: t.orgId,
      userId: "rep_off",
      onDuty: false,
    });
    await setMemberDutyStatus(t.deps, {
      orgId: t.orgId,
      userId: "rep_hours",
      onDuty: true,
      timezone: "UTC",
      workingHours: { days: [1, 2, 3, 4, 5], startHour: 14, endHour: 18 },
    });
    await setMemberDutyStatus(t.deps, {
      orgId: t.orgId,
      userId: "rep_1",
      onDuty: true,
      timezone: "UTC",
      workingHours: { days: [1, 2, 3, 4, 5], startHour: 8, endHour: 18 },
    });
    await setMemberDutyStatus(t.deps, {
      orgId: t.orgId,
      userId: "rep_2",
      onDuty: true,
    });

    // High-priority rule (priority 10) for VIP Meta leads using weighted routing 2:1.
    await createAssignmentRule(t.deps, {
      orgId: t.orgId,
      name: "VIP Meta Weighted",
      priority: 10,
      conditions: { source: "meta_lead_ads" },
      strategy: "weighted",
      memberIds: ["rep_off", "rep_hours", "rep_1", "rep_2"],
      weights: { rep_1: 2, rep_2: 1 },
    });

    // Lower-priority fallback rule (priority 50) using round-robin.
    await createAssignmentRule(t.deps, {
      orgId: t.orgId,
      name: "General Round Robin",
      priority: 50,
      strategy: "round_robin",
      memberIds: ["rep_1", "rep_2"],
    });

    const metaAssignees: Array<string | null> = [];
    for (let i = 1; i <= 3; i++) {
      const lead = await ingestLead(t.deps, t.orgId, {
        source: "meta_lead_ads",
        externalEventId: `meta_w_${i}`,
        phone: `+6140000010${i}`,
      });
      metaAssignees.push(lead.assignedUserId);
      expect(lead.skippedOffDuty).toEqual(["rep_off", "rep_hours"]);
    }
    // Weight 2 for rep_1, weight 1 for rep_2 -> [rep_1, rep_1, rep_2].
    expect(metaAssignees).toEqual(["rep_1", "rep_1", "rep_2"]);

    // Non-meta leads fall through to priority 50 round-robin: rep_1 then rep_2.
    const rr1 = await ingestLead(t.deps, t.orgId, {
      source: "manual",
      externalEventId: "rr_1",
      phone: "+61400000201",
    });
    const rr2 = await ingestLead(t.deps, t.orgId, {
      source: "manual",
      externalEventId: "rr_2",
      phone: "+61400000202",
    });
    expect([rr1.assignedUserId, rr2.assignedUserId]).toEqual(["rep_1", "rep_2"]);
  });

  it("T6: uncontacted escalation timer reassigns when uncontacted and skips when already contacted", async () => {
    const t = await setup();

    const rule = await createAssignmentRule(t.deps, {
      orgId: t.orgId,
      name: "15m SLA Rule",
      priority: 10,
      strategy: "round_robin",
      memberIds: ["rep_a", "rep_b"],
      escalationMinutes: 15,
      escalationUserId: "manager_1",
    });

    // Lead 1 remains uncontacted -> should escalate after 15 minutes.
    const leadUncontacted = await ingestLead(t.deps, t.orgId, {
      source: "multies_form",
      externalEventId: "sla_lead_1",
      phone: "+61411000001",
    });
    expect(leadUncontacted.assignedUserId).toBe("rep_a");

    // Lead 2 gets contacted immediately (firstResponseAt set) -> should NOT escalate.
    const leadContacted = await ingestLead(t.deps, t.orgId, {
      source: "multies_form",
      externalEventId: "sla_lead_2",
      phone: "+61411000002",
    });
    expect(leadContacted.assignedUserId).toBe("rep_b");

    await t.db
      .update(contacts)
      .set({ firstResponseAt: t.deps.now(), leadState: "CONTACTED" })
      .where(eq(contacts.id, leadContacted.canonicalContactId));

    // Advance 16 minutes and run due jobs (fires crm.escalation_check).
    t.advance(16 * 60_000);
    const jobRes = await runDueJobs(t.deps, 20, { types: ["crm.escalation_check"] });
    expect(jobRes.ran).toBe(2);

    const [row1] = await t.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, leadUncontacted.canonicalContactId));
    expect(row1.ownerUserId).toBe("manager_1");

    const [row2] = await t.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, leadContacted.canonicalContactId));
    expect(row2.ownerUserId).toBe("rep_b");

    // Calling checkUncontactedEscalation directly on contacted lead returns escalated: false.
    const directSkip = await checkUncontactedEscalation(t.deps, {
      orgId: t.orgId,
      contactId: leadContacted.canonicalContactId,
      ruleId: rule.id,
      originalAssigneeId: "rep_b",
    });
    expect(directSkip).toEqual({ escalated: false, newAssigneeId: null });

    // Unused helper check to ensure direct assignLead works too.
    const directAssign = await assignLead(t.deps, {
      orgId: t.orgId,
      contactId: leadContacted.canonicalContactId,
    });
    expect(directAssign.ruleId).toBe(rule.id);
  });

  it("T10: immutable consent ledger enforces method, STOP opt-out, 409 supersedesConsentId, and 405 on mutations", async () => {
    const t = await setup();

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "multies_form",
      externalEventId: "consent_lead_1",
      name: "Taylor Consent",
      phone: "+61422333444",
    });
    const contactId = lead.canonicalContactId;

    // Missing method rejected with 400.
    await expect(
      recordConsent(t.deps, {
        orgId: t.orgId,
        contactId,
        channel: "whatsapp",
        status: "GRANTED",
        method: "" as never,
        recordedBy: t.ownerId,
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Grant consent with valid method.
    const granted = await recordConsent(t.deps, {
      orgId: t.orgId,
      contactId,
      channel: "whatsapp",
      status: "GRANTED",
      method: "web_form",
      sourceRef: "form_1",
      recordedBy: t.ownerId,
    });
    await expect(
      requireChannelConsent(t.deps, t.orgId, contactId, "whatsapp"),
    ).resolves.toBeUndefined();

    // Inbound STOP auto-writes DENIED.
    t.advance(5_000);
    const stopRes = await handleInboundOptOut(t.deps, {
      orgId: t.orgId,
      contactId,
      channel: "whatsapp",
      text: "STOP please remove me",
      sourceRef: "wa_msg_stop",
    });
    expect(stopRes.optedOut).toBe(true);
    expect(stopRes.consentId).toBeTruthy();

    await expect(
      requireChannelConsent(t.deps, t.orgId, contactId, "whatsapp"),
    ).rejects.toMatchObject({ status: 403 });

    // Re-grant after DENIED without supersedesConsentId fails with 409.
    t.advance(5_000);
    await expect(
      recordConsent(t.deps, {
        orgId: t.orgId,
        contactId,
        channel: "whatsapp",
        status: "GRANTED",
        method: "web_form",
        recordedBy: t.ownerId,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // Re-grant WITH exact supersedesConsentId succeeds.
    const regranted = await recordConsent(t.deps, {
      orgId: t.orgId,
      contactId,
      channel: "whatsapp",
      status: "GRANTED",
      method: "in_person",
      supersedesConsentId: stopRes.consentId!,
      recordedBy: t.ownerId,
    });
    expect(regranted.supersedesConsentId).toBe(stopRes.consentId);

    const current = await getCurrentConsent(t.deps, t.orgId, contactId, "whatsapp");
    expect(current.status).toBe("GRANTED");
    expect(current.latestId).toBe(regranted.id);

    // Append-only ledger keeps all 3 rows.
    const history = await listContactConsents(t.deps, t.orgId, contactId);
    expect(history).toHaveLength(3);

    // PUT, PATCH, and DELETE on consent records all return 405 Method Not Allowed.
    const putRes = await t.leadsClient.put(`/api/crm/leads/consents/${granted.id}`, {
      status: "DENIED",
    });
    const patchRes = await t.leadsClient.patch(`/api/crm/leads/consents/${granted.id}`, {
      status: "DENIED",
    });
    const delRes = await t.leadsClient.del(`/api/crm/leads/consents/${granted.id}`);
    expect(putRes.status).toBe(405);
    expect(patchRes.status).toBe(405);
    expect(delRes.status).toBe(405);
  });

  it("T12: Meta HMAC, Google/TikTok, Smart Hook, forwarded email parser, CSV/vCard import, and async WhatsApp job", async () => {
    const t = await setup();

    // 1. Multies form submission adapter with consent.
    const formLead = await ingestFromFormSubmission(t.deps, {
      orgId: t.orgId,
      formId: "frm_landing",
      submissionId: "sub_001",
      answers: {
        full_name: "Elena Brooks",
        email_address: "elena@example.com",
        mobile: "0412 111 222",
      },
      consentChannel: "whatsapp",
    });
    expect(formLead.dedupeOutcome).toBe("NEW");
    expect(
      (await getCurrentConsent(t.deps, t.orgId, formLead.canonicalContactId, "whatsapp")).status,
    ).toBe("GRANTED");

    // 2. Meta Lead Ads HMAC verification + webhook ingestion.
    const appSecret = "meta_test_secret_123";
    const metaPayload = {
      object: "page",
      entry: [
        {
          id: "page_99",
          changes: [
            {
              field: "leadgen",
              value: {
                leadgen_id: "lg_8881",
                form_id: "meta_form_42",
                field_data: [
                  { name: "full_name", values: ["Marcus Chen"] },
                  { name: "email", values: ["marcus@example.com"] },
                  { name: "phone_number", values: ["+61433444555"] },
                ],
              },
            },
          ],
        },
      ],
    };
    const rawMetaBody = JSON.stringify(metaPayload);
    const validSig = `sha256=${await hmacSha256Hex(appSecret, rawMetaBody)}`;
    expect(await verifyMetaSignature(rawMetaBody, validSig, appSecret)).toBe(true);
    expect(await verifyMetaSignature(rawMetaBody, "sha256=" + "0".repeat(64), appSecret)).toBe(
      false,
    );

    await expect(
      ingestMetaLeadgenWebhook(t.deps, {
        orgId: t.orgId,
        rawBody: rawMetaBody,
        signatureHeader: "sha256=" + "f".repeat(64),
        appSecret,
        payload: metaPayload,
      }),
    ).rejects.toMatchObject({ status: 401 });

    const metaRes = await ingestMetaLeadgenWebhook(t.deps, {
      orgId: t.orgId,
      rawBody: rawMetaBody,
      signatureHeader: validSig,
      appSecret,
      payload: metaPayload,
    });
    expect(metaRes.processed).toBe(1);
    expect(metaRes.results[0].dedupeOutcome).toBe("NEW");

    // 3. Google Ads & TikTok Leads adapters.
    const googleLead = await ingestExternalAdLead(t.deps, {
      orgId: t.orgId,
      source: "google_ads",
      payload: {
        lead_id: "gads_55",
        form_id: "gf_1",
        user_column_data: [
          { column_id: "FULL_NAME", string_value: "Nadia Patel" },
          { column_id: "EMAIL", string_value: "nadia@example.com" },
          { column_id: "PHONE_NUMBER", string_value: "+61455666777" },
        ],
      },
    });
    expect(googleLead.dedupeOutcome).toBe("NEW");

    const tiktokLead = await ingestExternalAdLead(t.deps, {
      orgId: t.orgId,
      source: "tiktok_leads",
      payload: {
        lead_id: "tt_77",
        form_id: "ttf_9",
        field_data: [
          { field_name: "full_name", value: "Liam O'Connor" },
          { field_name: "phone_number", value: "+61466777888" },
        ],
      },
    });
    expect(tiktokLead.dedupeOutcome).toBe("NEW");

    // 4. Smart Hook auto-mapping + custom fieldMap via public route.
    const hookRes = await t.leadsClient.post(`/api/webhooks/leads/hook/${t.orgId}/zap_1`, {
      event_id: "zap_evt_9",
      first_name: "Hannah",
      last_name: "Kim",
      email_address: "hannah@example.com",
      whatsapp_number: "+61477888999",
      message: "Looking for inspection times",
    });
    expect(hookRes.status).toBe(201);
    expect(hookRes.body.dedupeOutcome).toBe("NEW");

    const mappedHook = await ingestSmartHookPayload(t.deps, {
      orgId: t.orgId,
      hookId: "custom_wp",
      payload: {
        submission: { uid: "wp_44", buyerName: "Owen Ward", buyerPhone: "+61488999000" },
      },
      fieldMap: {
        externalEventId: "submission.uid",
        name: "submission.buyerName",
        phone: "submission.buyerPhone",
      },
    });
    expect(mappedHook.dedupeOutcome).toBe("NEW");

    // 5. Forwarded email deterministic regex parser (RealEstate.com.au).
    const reEmail = {
      from: "noreply@realestate.com.au",
      subject: "New Property Enquiry - 42 Harbour View",
      text: [
        "You have a new enquiry from realestate.com.au:",
        "Name: Chloe Vance",
        "Email: chloe.vance@example.com",
        "Mobile: 0419 222 333",
        "Enquiry: Can I inspect this Saturday morning?",
        "--",
        "Sent via realestate.com.au",
      ].join("\n"),
    };
    const parsedEmail = parseForwardedLeadEmail(reEmail);
    expect(parsedEmail.name).toBe("Chloe Vance");
    expect(parsedEmail.email).toBe("chloe.vance@example.com");
    expect(parsedEmail.phone).toBe("0419 222 333");
    expect(parsedEmail.source).toBe("realestate_au");
    expect(parsedEmail.notes).toContain("Can I inspect this Saturday morning?");

    const ingestedEmail = await ingestForwardedLeadEmail(t.deps, t.orgId, {
      ...reEmail,
      messageId: "msg_re_1",
    });
    expect(ingestedEmail.lead.dedupeOutcome).toBe("NEW");

    // 6. CSV dry-run dedupe preview + commit (1 new, 1 phone merge with Elena, 1 email review with Marcus, 1 invalid).
    const csvContent = [
      'name,email,phone,notes',
      '"Fresh Lead, Jr.",fresh@example.com,+61410101010,"Quoted, note"',
      'Elena Duplicate,elena.alt@example.com,0412 111 222,Same phone as Elena',
      'Marcus Review,marcus@example.com,+61490909090,Same email different phone',
      'Bad Row,,not-a-phone,Missing contact info',
    ].join("\n");

    const csvPreview = await previewContactsImport(t.deps, t.orgId, {
      format: "csv",
      content: csvContent,
      defaultCountryCode: "61",
    });
    expect(csvPreview.totalRows).toBe(4);
    expect(csvPreview.newCount).toBe(1);
    expect(csvPreview.phoneMergeCount).toBe(1);
    expect(csvPreview.emailReviewCount).toBe(1);
    expect(csvPreview.invalidCount).toBe(1);

    const csvCommit = await commitContactsImport(t.deps, t.orgId, {
      format: "csv",
      content: csvContent,
      defaultCountryCode: "61",
      batchId: "batch_csv_1",
    });
    expect(csvCommit.importedCount).toBe(3);
    expect(csvCommit.newCount).toBe(1);
    expect(csvCommit.mergedCount).toBe(1);
    expect(csvCommit.reviewCount).toBe(1);
    expect(csvCommit.invalidCount).toBe(1);

    // 7. vCard dry-run preview + commit.
    const vcardContent = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Victor Card",
      "EMAIL;TYPE=INTERNET:victor@example.com",
      "TEL;TYPE=CELL:+61412888999",
      "NOTE:Met at open home",
      "END:VCARD",
    ].join("\r\n");

    const vcardPreview = await previewContactsImport(t.deps, t.orgId, {
      format: "vcard",
      content: vcardContent,
    });
    expect(vcardPreview.newCount).toBe(1);
    expect(vcardPreview.invalidCount).toBe(0);

    const vcardCommit = await commitContactsImport(t.deps, t.orgId, {
      format: "vcard",
      content: vcardContent,
      batchId: "batch_vcf_1",
    });
    expect(vcardCommit.newCount).toBe(1);

    // 8. Async WhatsApp lead ingest job links msgConversations.contactId & handles STOP.
    const channelId = newId("ch");
    const convId = newId("cv");
    await t.db.insert(msgChannels).values({
      id: channelId,
      orgId: t.orgId,
      provider: "mock",
      externalId: "wa_phone_1",
      name: "Main WA",
      status: "active",
      connectedAt: t.deps.now(),
      createdAt: t.deps.now(),
    });
    await t.db.insert(msgConversations).values({
      id: convId,
      orgId: t.orgId,
      channelId,
      contactExternalId: "61412111222",
      contactName: "Elena Brooks",
      snippet: "STOP",
      lastMessageAt: t.deps.now(),
      createdAt: t.deps.now(),
    });

    await enqueue(
      t.deps,
      "crm.lead_ingest_async",
      {
        orgId: t.orgId,
        conversationId: convId,
        messageExternalId: "wamid_async_1",
        contactExternalId: "61412111222",
        contactName: "Elena Brooks",
        text: "STOP",
      },
      { orgId: t.orgId },
    );

    t.advance(1_000);
    const waJob = await runDueJobs(t.deps, 10, { types: ["crm.lead_ingest_async"] });
    expect(waJob.ran).toBe(1);

    const [linkedConv] = await t.db
      .select()
      .from(msgConversations)
      .where(eq(msgConversations.id, convId));
    expect(linkedConv.contactId).toBe(formLead.canonicalContactId);
    expect(
      (await getCurrentConsent(t.deps, t.orgId, formLead.canonicalContactId, "whatsapp")).status,
    ).toBe("DENIED");
  });

  it("T13: groups/tags, custom fields, custom lead stages, and append-only canonical timeline ordering", async () => {
    const t = await setup();

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "manual",
      externalEventId: "meta_lead_1",
      name: "Dana Stage",
      phone: "+61450123456",
    });
    const contactId = lead.canonicalContactId;

    // Groups / tags CRUD + assignment.
    const vipGroup = await createGroup(t.deps, t.orgId, { name: "VIP Buyers", color: "#16a34a" });
    const hotGroup = await createGroup(t.deps, t.orgId, { name: "Hot", color: "#dc2626" });
    expect((await listGroups(t.deps, t.orgId)).map((g) => g.name)).toEqual(["Hot", "VIP Buyers"]);

    await assignContactGroup(t.deps, t.orgId, contactId, vipGroup.id);
    await assignContactGroup(t.deps, t.orgId, contactId, hotGroup.id);
    expect((await listContactGroups(t.deps, t.orgId, contactId)).length).toBe(2);

    await removeContactGroup(t.deps, t.orgId, contactId, hotGroup.id);
    expect((await listContactGroups(t.deps, t.orgId, contactId)).map((g) => g.id)).toEqual([
      vipGroup.id,
    ]);
    await deleteGroup(t.deps, t.orgId, hotGroup.id);

    // Custom fields CRUD + typed values.
    const budgetField = await createCustomField(t.deps, t.orgId, {
      entityType: "contact",
      key: "budget_aud",
      label: "Budget (AUD)",
      fieldType: "number",
      position: 1,
    });
    const tierField = await createCustomField(t.deps, t.orgId, {
      entityType: "contact",
      key: "buyer_tier",
      label: "Buyer Tier",
      fieldType: "select",
      options: ["gold", "silver"],
      position: 2,
    });
    const dealField = await createCustomField(t.deps, t.orgId, {
      entityType: "deal",
      key: "property_ref",
      label: "Property Ref",
      fieldType: "text",
    });
    expect(await listCustomFields(t.deps, t.orgId, "contact")).toHaveLength(2);
    expect(await listCustomFields(t.deps, t.orgId, "deal")).toHaveLength(1);

    await setCustomFieldValue(t.deps, t.orgId, contactId, budgetField.id, 1250000);
    await setCustomFieldValue(t.deps, t.orgId, contactId, tierField.id, "gold");

    const values = await getCustomFieldValues(t.deps, t.orgId, contactId, "contact");
    expect(values.map((v) => ({ key: v.key, value: v.value }))).toEqual([
      { key: "budget_aud", value: 1250000 },
      { key: "buyer_tier", value: "gold" },
    ]);
    await deleteCustomField(t.deps, t.orgId, dealField.id);

    // Lead stages auto-seed + custom upsert + contact status transitions.
    const stages = await listLeadStages(t.deps, t.orgId);
    expect(stages.map((s) => s.key)).toEqual(DEFAULT_LEAD_STAGES.map((s) => s.key));

    const customStage = await upsertLeadStage(t.deps, t.orgId, {
      key: "inspection_booked",
      label: "Inspection Booked",
      color: "#7c3aed",
      position: 2,
    });

    t.advance(10_000);
    await setContactLeadStatus(t.deps, t.orgId, contactId, "contacted", t.ownerId);
    t.advance(10_000);
    const statusRes = await setContactLeadStatus(
      t.deps,
      t.orgId,
      contactId,
      "inspection_booked",
      t.ownerId,
    );
    expect(statusRes.previousStatus).toBe("contacted");
    expect(statusRes.leadStatus).toBe("inspection_booked");

    await deleteLeadStage(t.deps, t.orgId, customStage.id);

    // Verify append-only canonical timeline ordering (newest first).
    const timeline = await listContactTimelineEvents(t.deps, t.orgId, contactId);
    expect(timeline.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < timeline.length; i++) {
      expect(Date.parse(timeline[i - 1].occurredAt)).toBeGreaterThanOrEqual(
        Date.parse(timeline[i].occurredAt),
      );
    }
    expect(timeline[0].kind).toBe("lead.status_changed");
    expect(timeline[timeline.length - 1].kind).toBe("lead.received");

    const rawTimelineRows = await t.db
      .select()
      .from(contactTimelineEvents)
      .where(eq(contactTimelineEvents.orgId, t.orgId));
    expect(rawTimelineRows.length).toBe(timeline.length);

    // Feature flag off -> routes return 404.
    const offCtx = await setup({ CRM_LEADS_V2: "off" });
    const gatedRes = await offCtx.leadsClient.get("/api/crm/leads/stages");
    expect(gatedRes.status).toBe(404);
    const gatedWebhook = await offCtx.leadsClient.post(
      `/api/webhooks/leads/hook/${offCtx.orgId}/h1`,
      { phone: "+61412000111" },
    );
    expect(gatedWebhook.status).toBe(404);
  });

  it("T14: quick follow-up scheduling and quick activity logging update state and canonical timeline", async () => {
    const t = await setup();

    const intake = await t.leadsClient.post("/api/crm/leads/intake", {
      source: "website_form",
      externalEventId: "fu_evt_1",
      name: "Samira FollowUp",
      phone: "+61433111222",
    });
    expect(intake.status).toBe(201);
    const contactId = intake.body.canonicalContactId as string;

    const tomorrow = new Date(t.deps.now().getTime() + 86_400_000).toISOString();
    const setFu = await t.leadsClient.put(`/api/crm/leads/contacts/${contactId}/follow-up`, {
      followUpAt: tomorrow,
      note: "Check proposal feedback",
    });
    expect(setFu.status).toBe(200);
    expect(setFu.body.followUpAt).toBe(tomorrow);

    // Logging a note preserves uncontacted state; logging a WhatsApp touch transitions to CONTACTED.
    const noteRes = await t.leadsClient.post(`/api/crm/leads/contacts/${contactId}/activity`, {
      kind: "note",
      summary: "Reviewed enquiry notes",
    });
    expect(noteRes.status).toBe(201);
    expect(noteRes.body.firstResponseAt).toBeNull();

    t.advance(5_000);
    const waRes = await t.leadsClient.post(`/api/crm/leads/contacts/${contactId}/activity`, {
      kind: "whatsapp",
      summary: "Sent intro greeting on WhatsApp",
    });
    expect(waRes.status).toBe(201);
    expect(waRes.body.leadState).toBe("CONTACTED");
    expect(waRes.body.firstResponseAt).toBeTruthy();

    const clearFu = await t.leadsClient.put(`/api/crm/leads/contacts/${contactId}/follow-up`, {
      followUpAt: null,
    });
    expect(clearFu.status).toBe(200);
    expect(clearFu.body.followUpAt).toBeNull();

    const tl = await t.leadsClient.get(`/api/crm/leads/contacts/${contactId}/timeline?limit=10`);
    expect(tl.status).toBe(200);
    const kinds = (tl.body.events as Array<{ kind: string }>).map((e) => e.kind);
    expect(kinds).toContain("follow_up_set");
    expect(kinds).toContain("activity_note");
    expect(kinds).toContain("activity_whatsapp");
    expect(kinds).toContain("follow_up_cleared");
  });

  it("T15: bulk lead actions, raw events, shared content, source stats, LinkedIn webhook, and automation/AI qualifier settings", async () => {
    const t = await setup();

    // 1. LinkedIn Lead Gen authenticated & public webhooks
    const liAuth = await t.leadsClient.post("/api/crm/leads/webhooks/linkedin", {
      leadGenFormResponse: "li_resp_1",
      formId: "li_form_enterprise",
      answers: [
        { questionId: "first_name", answerDetails: { textQuestionAnswer: { answer: "Maya" } } },
        { questionId: "last_name", answerDetails: { textQuestionAnswer: { answer: "Lin" } } },
        { questionId: "email", answerDetails: { textQuestionAnswer: { answer: "maya.lin@example.com" } } },
        { questionId: "phone_number", answerDetails: { textQuestionAnswer: { answer: "+61455111222" } } },
      ],
    });
    expect(liAuth.status).toBe(201);
    const mayaId = liAuth.body.canonicalContactId as string;

    const liPub = await t.leadsClient.post(`/api/webhooks/leads/linkedin/${t.orgId}`, {
      leadGenFormResponse: "li_resp_2",
      formId: "li_form_enterprise",
      full_name: "Noah LinkedIn",
      phone: "+61455222333",
    });
    expect(liPub.status).toBe(201);
    const noahId = liPub.body.canonicalContactId as string;

    // 2. Raw lead events endpoint returns original LinkedIn payload
    const rawEv = await t.leadsClient.get(`/api/crm/leads/contacts/${mayaId}/raw-events`);
    expect(rawEv.status).toBe(200);
    expect(rawEv.body.events).toHaveLength(1);
    expect(rawEv.body.events[0].source).toBe("linkedin_lead_gen");
    expect(rawEv.body.events[0].payload.formId).toBe("li_form_enterprise");

    // 3. Shared content per lead (create tracked asset + link + view + dwell)
    const { createTrackedAsset, createTrackedLink, openTrackedLink, recordPageDwellBeacon } =
      await import("@/server/services/crm/tracked-content");
    const asset = await createTrackedAsset(t.deps, {
      orgId: t.orgId,
      kind: "page",
      title: "Enterprise Proposal for @clientName",
      pageCount: 2,
      createdBy: t.ownerId,
    });
    const link = await createTrackedLink(t.deps, {
      orgId: t.orgId,
      assetId: asset.id,
      contactId: mayaId,
      createdBy: t.ownerId,
    });
    const opened = await openTrackedLink(t.deps, {
      token: link.token,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      method: "GET",
    });
    await recordPageDwellBeacon(t.deps, {
      token: link.token,
      sessionId: opened.sessionId,
      page: 1,
      deltaMs: 18_000,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    });

    const shared = await t.leadsClient.get(`/api/crm/leads/contacts/${mayaId}/shared-content`);
    expect(shared.status).toBe(200);
    expect(shared.body.items).toHaveLength(1);
    expect(shared.body.items[0].title).toBe("Enterprise Proposal for @clientName");
    expect(shared.body.items[0].viewCount).toBe(1);
    expect(shared.body.items[0].totalDwellMs).toBe(18_000);
    expect(shared.body.items[0].pageDwell["1"]).toBe(18_000);

    // 4. Bulk actions: add_group, mark_contacted, mark_uncontacted, round_robin_reassign, archive
    const grpRes = await t.leadsClient.post("/api/crm/leads/groups", { name: "LinkedIn VIP" });
    expect(grpRes.status).toBe(201);
    const groupId = grpRes.body.group.id as string;

    const bulkGrp = await t.leadsClient.post("/api/crm/leads/contacts/bulk", {
      contactIds: [mayaId, noahId],
      action: "add_group",
      groupId,
    });
    expect(bulkGrp.status).toBe(200);
    expect(bulkGrp.body.updated).toBe(2);

    const bulkContacted = await t.leadsClient.post("/api/crm/leads/contacts/bulk", {
      contactIds: [mayaId],
      action: "mark_contacted",
    });
    expect(bulkContacted.status).toBe(200);
    expect(bulkContacted.body.updated).toBe(1);

    const bulkRr = await t.leadsClient.post("/api/crm/leads/contacts/bulk", {
      contactIds: [mayaId, noahId],
      action: "round_robin_reassign",
    });
    expect(bulkRr.status).toBe(200);
    expect(bulkRr.body.updated).toBe(2);

    // 5. Stats by source + Daily Report Card
    const statsRes = await t.leadsClient.get("/api/crm/leads/stats/by-source");
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.reportCard.totalLeads).toBeGreaterThanOrEqual(2);
    expect(statsRes.body.reportCard.hotViews24h).toBeGreaterThanOrEqual(1);
    const liBucket = (statsRes.body.sources as Array<{ source: string; total: number; contacted: number }>).find(
      (s) => s.source === "linkedin_lead_gen",
    );
    expect(liBucket?.total).toBe(2);
    expect(liBucket?.contacted).toBe(1);

    expect((await t.leadsClient.get(`/api/crm/leads/contacts/${mayaId}`)).body.contact.firstResponseAt).toBeNull();
    const uncontacted = await t.leadsClient.get("/api/crm/leads/contacts?contactedStatus=uncontacted");
    expect(uncontacted.body.contacts.map((row: { id: string }) => row.id)).not.toContain(mayaId);
    const contacted = await t.leadsClient.get("/api/crm/leads/contacts?contactedStatus=contacted");
    expect(contacted.body.contacts.map((row: { id: string }) => row.id)).toContain(mayaId);

    // 6. Bulk mark_uncontacted & archive
    const bulkUn = await t.leadsClient.post("/api/crm/leads/contacts/bulk", {
      contactIds: [mayaId],
      action: "mark_uncontacted",
    });
    expect(bulkUn.status).toBe(200);
    expect(bulkUn.body.updated).toBe(1);

    const bulkArch = await t.leadsClient.post("/api/crm/leads/contacts/bulk", {
      contactIds: [noahId],
      action: "archive",
    });
    expect(bulkArch.status).toBe(200);
    expect(bulkArch.body.updated).toBe(1);

    const logged = await t.leadsClient.post(`/api/crm/leads/contacts/${mayaId}/activity`, {
      kind: "call", summary: "Called the synthetic lead",
    });
    expect(logged.status).toBe(201);
    const evidence = (await t.leadsClient.get(`/api/crm/leads/contacts/${mayaId}`)).body.contact.firstResponseAt;
    expect(evidence).toBeTruthy();
    const keepEvidence = await t.leadsClient.post("/api/crm/leads/contacts/bulk", {
      contactIds: [mayaId], action: "mark_uncontacted",
    });
    expect(keepEvidence.body).toMatchObject({ updated: 0, failed: 1 });
    expect((await t.leadsClient.get(`/api/crm/leads/contacts/${mayaId}`)).body.contact.firstResponseAt).toBe(evidence);
    const visible = await t.leadsClient.get("/api/crm/leads/contacts");
    expect(visible.body.contacts.map((row: { id: string }) => row.id)).not.toContain(noahId);

    // 7. Automation settings + AI Lead Qualifier weaving + Inbound Auto-Responder hook
    const putAuto = await t.leadsClient.put("/api/crm/leads/automation-settings", {
      autoUnmarkOnSend: true,
      autoNextStepDays: 3,
      sequenceBreakCriteria: { onReply: true, onStageChange: true, onDealWon: true },
      autoResponder: {
        enabled: true,
        channel: "ai_draft",
        assetId: asset.id,
      },
      aiQualifier: {
        enabled: true,
        welcomeMessage: "Hey @clientName, welcome to Multies Sales!",
        questions: ["What timeline are you targeting for launch?"],
        instructions: "Keep it friendly and concise.",
        handoverRule: "Hand over immediately if budget exceeds $10k.",
      },
    });
    expect(putAuto.status).toBe(200);
    expect(putAuto.body.settings.aiQualifier.enabled).toBe(true);
    expect(putAuto.body.settings.autoNextStepDays).toBe(3);

    const getAuto = await t.leadsClient.get("/api/crm/leads/automation-settings");
    expect(getAuto.status).toBe(200);
    expect(getAuto.body.settings.autoResponder.enabled).toBe(true);

    // Ingesting a brand-new lead while autoResponder is enabled queues a 1-tap AI draft using aiQualifier
    const freshLead = await t.leadsClient.post("/api/crm/leads/intake", {
      source: "website_form",
      externalEventId: "auto_resp_1",
      name: "Clara Auto",
      phone: "+61455999888",
    });
    expect(freshLead.status).toBe(201);
    const claraId = freshLead.body.canonicalContactId as string;

    const { listPendingAiDrafts } = await import("@/server/services/crm/ai-copilot");
    const drafts = await listPendingAiDrafts(t.deps, t.orgId, claraId);
    expect(drafts.length).toBeGreaterThanOrEqual(1);
    expect(drafts[0].body).toContain("Hey Clara Auto, welcome to Multies Sales!");
    expect(drafts[0].body).toContain("What timeline are you targeting for launch?");
    expect(drafts[0].suggestedAssetId).toBe(asset.id);
  });
});
