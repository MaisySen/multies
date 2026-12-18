/**
 * CRM Engagement v2 offline deterministic tests.
 * Covers Privyr parity traces T7, T8, T9, T11, Tracked Content & PDF Heatmaps,
 * 50-Lead Power Dialer crash-resume, and ADR 0002 AI SDR Co-Pilot with poisoned
 * global fetch and a deterministic fake clock.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { makeTestApp, Client } from "./helpers";
import type { AppEnv, Deps } from "@/server/context";
import {
  contactTimelineEvents,
  contacts,
  crmAiDrafts,
  crmOutboundRequests,
  crmSequenceEnrollments,
  crmTrackedLinks,
  crmTrackedViews,
} from "@/server/db/schema";
import { HttpError } from "@/server/lib/errors";
import { nullLogger } from "@/server/lib/logger";
import {
  crmEngageRoutes,
  crmTrackedPublicRoutes,
} from "@/server/routes/crm-engage";
import { loadFlagOverridesSafe } from "@/server/services/console/flags";
import {
  approveAndSendAiDraft,
  dismissAiDraft,
  generateLeadAiDraft,
  listPendingAiDrafts,
} from "@/server/services/crm/ai-copilot";
import { recordConsent } from "@/server/services/crm/consent";
import { ingestLead } from "@/server/services/crm/intake";
import {
  advanceDialerSession,
  createDialerSession,
  getDialerSession,
  logCallOutcome,
  renderOutreachTemplate,
  sendOmnichannelOutreach,
  type SmsProviderAdapter,
} from "@/server/services/crm/outreach";
import {
  completeEnrollmentStep,
  createSequence,
  enrollContactInSequence,
  listDueActions,
  listSequences,
  pauseEnrollment,
  pauseSequence,
  registerSequenceStepJob,
  resumeEnrollment,
  resumeSequence,
  stopSequencesOnReply,
} from "@/server/services/crm/sequences";
import { listContactTimelineEvents } from "@/server/services/crm/timeline";
import { setContactFollowUp, logContactActivity } from "@/server/services/crm/metadata";
import { runDueJobs } from "@/server/services/jobs";
import { listNotifications } from "@/server/services/suite/notify";
import { webPushUrl } from "@/server/services/suite/web-push-r32";
import {
  createContentFolder,
  createMessageTemplate,
  createTrackedAsset,
  createTrackedLink,
  getContactTrackedViewsSummary,
  openTrackedLink,
  recordPageDwellBeacon,
} from "@/server/services/crm/tracked-content";

const originalGlobalFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (async () => {
    throw new Error("Network access is forbidden in offline CRM engage tests.");
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalGlobalFetch;
});

function buildEngageRouter(deps: Deps) {
  const router = new Hono<AppEnv>();
  router.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("ip", "127.0.0.1");
    c.set("requestId", "req_engage_test");
    c.set("log", deps.log ?? nullLogger);
    await loadFlagOverridesSafe(deps);
    await next();
  });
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

async function setup(envOverrides: Record<string, string> = {}) {
  let clock = Date.parse("2026-12-14T10:00:00.000Z"); // Monday 10:00 UTC
  const ctx = await makeTestApp({
    APP_URL: "http://localhost",
    CRM_LEADS_V2: "on",
    ...envOverrides,
  });
  ctx.deps.now = () => new Date(clock);

  const authClient = new Client(ctx.app);
  await authClient.signup("owner@acme.io", "Ada Owner", "Acme Realty");
  const me = (await authClient.get("/api/account/me")).body;
  const orgId: string = me.organization.id;
  const ownerId: string = me.user.id;

  const engageApp = buildEngageRouter(ctx.deps);
  const engageClient = new Client(engageApp);
  engageClient.cookie = authClient.cookie;

  registerSequenceStepJob();

  return {
    ...ctx,
    orgId,
    ownerId,
    authClient,
    engageApp,
    engageClient,
    nowMs: () => clock,
    setClock: (iso: string) => {
      clock = Date.parse(iso);
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("CRM Engagement v2 (Privyr T7, T8, T9, T11, Tracked Content, Dialer, AI Co-Pilot)", () => {
  it("delivers one follow-up to its scheduler after rescheduling, and suppresses cleared and deleted contacts", async () => {
    const t = await setup();
    const { canonicalContactId: id } = await ingestLead(t.deps, t.orgId, {
      source: "meta_lead_ads", externalEventId: "follow_up_1", name: "Workshop QA", email: "workshop@example.org",
    });
    const time = (seconds: number) => new Date(t.nowMs() + seconds * 1000).toISOString();
    const set = (followUpAt: string | null) =>
      setContactFollowUp(t.deps, t.orgId, id, { followUpAt, actorId: t.ownerId });
    const alerts = async () => {
      const ran = await runDueJobs(t.deps, 10, { types: ["crm.follow_up"] });
      expect(ran.failed + ran.dead).toBe(0);
      return (await listNotifications(t.deps, t.orgId, t.ownerId, { category: "due_soon" })).notifications;
    };
    await set(time(10));
    await set(time(20));
    await set(time(20));
    t.advance(10_000);
    expect(await alerts()).toHaveLength(0);
    t.advance(10_000);
    expect(await alerts()).toMatchObject([{ type: "lead.follow_up_due", entityId: id, link: "/app/contacts/" + id }]);
    expect(await alerts()).toHaveLength(1);
    expect(webPushUrl({ type: "lead.follow_up_due", id })).toBe("/app/contacts/" + id);
    expect(webPushUrl({ type: "doc.commented", id: "doc_123" })).toBe("/app/docs/doc_123?comments=1");
    await set(time(5));
    await set(null);
    t.advance(5000);
    expect(await alerts()).toHaveLength(1);
    await logContactActivity(t.deps, t.orgId, id, { kind: "note", summary: "Next steps", actorId: t.ownerId, followUpAt: time(5) });
    t.advance(5000);
    expect(await alerts()).toHaveLength(2);
    await set(time(5));
    await t.db.update(contacts).set({ deletedAt: t.deps.now() }).where(eq(contacts.id, id));
    t.advance(5000);
    expect(await alerts()).toHaveLength(2);
  });
  it("T7: sequence enrollment schedules due steps, surfaces in listDueActions, and advances cleanly", async () => {
    const t = await setup();

    // Auto-seeds 4 starter sequences on first list
    const starters = await listSequences(t.deps, t.orgId);
    expect(starters.length).toBe(4);

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "meta_lead_ads",
      externalEventId: "evt_t7_001",
      name: "Maya Lin",
      phone: "+61 412 100 200",
      email: "maya@example.com",
    });

    const HOUR = 3_600_000;
    const seq = await createSequence(t.deps, {
      orgId: t.orgId,
      name: "Speed-to-Lead 2-Step",
      steps: [
        {
          id: "step_wa",
          kind: "whatsapp",
          delayMs: 30 * 60_000, // +30 min
          title: "Send WhatsApp intro",
          templateBody: "Hi @clientName, thanks for your inquiry.",
        },
        {
          id: "step_call",
          kind: "call",
          delayMs: 2 * HOUR, // +2 hours
          title: "Discovery call",
        },
      ],
      createdBy: t.ownerId,
    });

    const enrollTime = t.nowMs();
    const enrolled = await enrollContactInSequence(t.deps, {
      orgId: t.orgId,
      sequenceId: seq.id,
      contactId: lead.canonicalContactId,
      enrolledBy: t.ownerId,
    });

    expect(enrolled.nextDueAt?.getTime()).toBe(enrollTime + 30 * 60_000);

    // At T+0: upcoming
    const atStart = await listDueActions(t.deps, t.orgId);
    expect(atStart.upcoming.length).toBe(1);
    expect(atStart.dueNow.length).toBe(0);
    expect(atStart.overdue.length).toBe(0);

    // At T+35m: dueNow
    t.advance(35 * 60_000);
    const atDue = await listDueActions(t.deps, t.orgId);
    expect(atDue.dueNow.length).toBe(1);
    expect(atDue.dueNow[0]?.enrollmentId).toBe(enrolled.id);
    expect((atDue.dueNow[0]?.step as { id: string }).id).toBe("step_wa");

    // Complete step 0 -> advances to step 1 due in +2h
    const step1Time = t.nowMs();
    const adv1 = await completeEnrollmentStep(t.deps, t.orgId, enrolled.id, t.ownerId);
    expect(adv1.completedSequence).toBe(false);
    expect(adv1.currentStepIndex).toBe(1);
    expect(adv1.nextDueAt?.getTime()).toBe(step1Time + 2 * HOUR);

    // Advance 4 hours -> step 1 becomes overdue (nextDueAt < now - 1h)
    t.advance(4 * HOUR);
    const atOverdue = await listDueActions(t.deps, t.orgId);
    expect(atOverdue.overdue.length).toBe(1);
    expect((atOverdue.overdue[0]?.step as { id: string }).id).toBe("step_call");

    // Complete final step -> enrollment marked completed and removed from due actions
    const adv2 = await completeEnrollmentStep(t.deps, t.orgId, enrolled.id, t.ownerId);
    expect(adv2.completedSequence).toBe(true);
    expect(adv2.nextDueAt).toBeNull();

    const afterDone = await listDueActions(t.deps, t.orgId);
    expect(afterDone.overdue.length).toBe(0);
    expect(afterDone.dueNow.length).toBe(0);
    expect(afterDone.upcoming.length).toBe(0);
  });

  it("T8: exact pinned pause/resume arithmetic on single enrollment and atomic sequence pause/resume", async () => {
    const t = await setup();

    const leadA = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_t8_a",
      name: "Alex Rivera",
      phone: "+61 412 200 301",
    });
    const leadB = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_t8_b",
      name: "Samira Patel",
      phone: "+61 412 200 302",
    });

    const HOUR = 3_600_000;
    const seq = await createSequence(t.deps, {
      orgId: t.orgId,
      name: "Pinned Pause Cadence",
      steps: [
        {
          id: "s1",
          kind: "whatsapp",
          delayMs: 4 * HOUR,
          title: "4-hour check-in",
        },
      ],
      createdBy: t.ownerId,
    });

    // Part 1: Single enrollment pause/resume
    const startMs = t.nowMs();
    const enrA = await enrollContactInSequence(t.deps, {
      orgId: t.orgId,
      sequenceId: seq.id,
      contactId: leadA.canonicalContactId,
      enrolledBy: t.ownerId,
    });
    const originalDueA = startMs + 4 * HOUR;
    expect(enrA.nextDueAt?.getTime()).toBe(originalDueA);

    // Advance 1 hour and pause enrollment A -> remainingMsAtPause must be exactly 3 hours
    t.advance(1 * HOUR);
    const pausedAtMs = t.nowMs();
    const paused = await pauseEnrollment(t.deps, t.orgId, enrA.id);
    expect(paused.pausedAtMs).toBe(pausedAtMs);
    expect(paused.remainingMsAtPause).toBe(originalDueA - pausedAtMs);
    expect(paused.remainingMsAtPause).toBe(3 * HOUR);

    const [rowPausedA] = await t.deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(eq(crmSequenceEnrollments.id, enrA.id));
    expect(rowPausedA.status).toBe("paused");
    expect(rowPausedA.nextDueAt).toBeNull();
    expect(rowPausedA.pausedAt?.getTime()).toBe(pausedAtMs);
    expect(rowPausedA.remainingMsAtPause).toBe(3 * HOUR);

    // Stay paused for 10 hours, then resume -> nextDueAtMs === resumedAtMs + remainingMsAtPause
    t.advance(10 * HOUR);
    const resumedAtMs = t.nowMs();
    const resumed = await resumeEnrollment(t.deps, t.orgId, enrA.id);
    expect(resumed.nextDueAtMs).toBe(resumedAtMs + 3 * HOUR);

    // Part 2: Sequence-level pause/resume propagates atomically to all active enrollments
    const enrBStartMs = t.nowMs();
    const enrB = await enrollContactInSequence(t.deps, {
      orgId: t.orgId,
      sequenceId: seq.id,
      contactId: leadB.canonicalContactId,
      enrolledBy: t.ownerId,
    });
    const dueB = enrBStartMs + 4 * HOUR;
    const dueA = resumed.nextDueAtMs; // enrA has 3h remaining right now

    // Advance 30 minutes -> A has 2.5h left, B has 3.5h left
    t.advance(30 * 60_000);
    const seqPausedAtMs = t.nowMs();
    const seqPaused = await pauseSequence(t.deps, t.orgId, seq.id);
    expect(seqPaused.pausedEnrollments).toBe(2);

    const [aAfterSeqPause] = await t.deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(eq(crmSequenceEnrollments.id, enrA.id));
    const [bAfterSeqPause] = await t.deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(eq(crmSequenceEnrollments.id, enrB.id));

    expect(aAfterSeqPause.remainingMsAtPause).toBe(dueA - seqPausedAtMs);
    expect(bAfterSeqPause.remainingMsAtPause).toBe(dueB - seqPausedAtMs);
    expect(aAfterSeqPause.pausedAt?.getTime()).toBe(seqPausedAtMs);
    expect(bAfterSeqPause.pausedAt?.getTime()).toBe(seqPausedAtMs);

    // Advance 24 hours, resume sequence -> both resume with exact pinned remaining time
    t.advance(24 * HOUR);
    const seqResumedAtMs = t.nowMs();
    const seqResumed = await resumeSequence(t.deps, t.orgId, seq.id);
    expect(seqResumed.resumedEnrollments).toBe(2);

    const [aAfterSeqResume] = await t.deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(eq(crmSequenceEnrollments.id, enrA.id));
    const [bAfterSeqResume] = await t.deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(eq(crmSequenceEnrollments.id, enrB.id));

    expect(aAfterSeqResume.status).toBe("active");
    expect(bAfterSeqResume.status).toBe("active");
    expect(aAfterSeqResume.nextDueAt?.getTime()).toBe(seqResumedAtMs + (dueA - seqPausedAtMs));
    expect(bAfterSeqResume.nextDueAt?.getTime()).toBe(seqResumedAtMs + (dueB - seqPausedAtMs));
  });

  it("T9: stopSequencesOnReply halts active stopOnReply enrollments, marks ENGAGED, and logs stop reason", async () => {
    const t = await setup();

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "google_ads",
      externalEventId: "evt_t9_001",
      name: "Noah Chen",
      phone: "+61 412 300 400",
    });

    const stopSeq = await createSequence(t.deps, {
      orgId: t.orgId,
      name: "Auto-Stop Intro",
      stopOnReply: true,
      steps: [{ id: "s1", kind: "whatsapp", delayMs: 3_600_000, title: "Follow up" }],
    });
    const keepSeq = await createSequence(t.deps, {
      orgId: t.orgId,
      name: "Always-On Reminder",
      stopOnReply: false,
      steps: [{ id: "s1", kind: "task", delayMs: 3_600_000, title: "Internal review" }],
    });

    const enrStop = await enrollContactInSequence(t.deps, {
      orgId: t.orgId,
      sequenceId: stopSeq.id,
      contactId: lead.canonicalContactId,
    });
    const enrKeep = await enrollContactInSequence(t.deps, {
      orgId: t.orgId,
      sequenceId: keepSeq.id,
      contactId: lead.canonicalContactId,
    });

    const result = await stopSequencesOnReply(
      t.deps,
      t.orgId,
      lead.canonicalContactId,
      "whatsapp",
    );
    expect(result.stoppedCount).toBe(1);

    const [stoppedRow] = await t.deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(eq(crmSequenceEnrollments.id, enrStop.id));
    expect(stoppedRow.status).toBe("stopped");
    expect(stoppedRow.stopReason).toBe("reply:whatsapp");
    expect(stoppedRow.nextDueAt).toBeNull();

    const [keptRow] = await t.deps.db
      .select()
      .from(crmSequenceEnrollments)
      .where(eq(crmSequenceEnrollments.id, enrKeep.id));
    expect(keptRow.status).toBe("active");

    const [contactRow] = await t.deps.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, lead.canonicalContactId));
    expect(contactRow.leadState).toBe("ENGAGED");

    const timeline = await listContactTimelineEvents(
      t.deps,
      t.orgId,
      lead.canonicalContactId,
    );
    const stopEvent = timeline.find((ev) => ev.kind === "sequence.stopped_on_reply");
    expect(stopEvent).toBeDefined();
    expect(stopEvent?.metadata.stopReason).toBe("reply:whatsapp");
    expect(stopEvent?.metadata.channel).toBe("whatsapp");
  });

  it("T11: Omnichannel Composer enforces I5 consent, merges placeholders, blocks automated WA-2 bridge, updates firstResponseAt/CONTACTED, and guarantees I10 idempotency", async () => {
    const t = await setup();

    // Template placeholder rendering never leaks raw tokens
    expect(
      renderOutreachTemplate(
        "Hi @clientName ({{clientName}} / {{contact.name}}), email={{contact.email}}, phone={{contact.phone}}, from={{sender.name}}, link={{link}}",
        {
          contactName: "Priya Rao",
          contactEmail: "priya@example.com",
          contactPhone: "+61412555111",
          senderName: "Ada Owner",
          link: "http://localhost/t/abc",
        },
      ),
    ).toBe(
      "Hi Priya Rao (Priya Rao / Priya Rao), email=priya@example.com, phone=+61412555111, from=Ada Owner, link=http://localhost/t/abc",
    );
    const emptyRendered = renderOutreachTemplate(
      "Hi @clientName {{contact.email}} {{link}}",
      {},
    );
    expect(emptyRendered).not.toContain("@clientName");
    expect(emptyRendered).not.toContain("{{");

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "meta_lead_ads",
      externalEventId: "evt_t11_001",
      name: "Priya Rao",
      phone: "+61 412 555 111",
      email: "priya@example.com",
    });

    // Anti-ban guard: whatsapp_bridge without humanInitiated: true throws 403
    await expect(
      sendOmnichannelOutreach(t.deps, {
        orgId: t.orgId,
        requestId: "req_bridge_unapproved",
        contactId: lead.canonicalContactId,
        channel: "whatsapp_bridge",
        body: "Automated blast attempt",
        senderUserId: t.ownerId,
      }),
    ).rejects.toMatchObject({ status: 403, code: "human_initiation_required" });

    // I5 consent gate: automated whatsapp blocked with 403 before consent is granted
    await expect(
      sendOmnichannelOutreach(t.deps, {
        orgId: t.orgId,
        requestId: "req_wa_no_consent",
        contactId: lead.canonicalContactId,
        channel: "whatsapp",
        body: "Hi @clientName, checking in.",
        senderUserId: t.ownerId,
      }),
    ).rejects.toMatchObject({ status: 403, code: "consent_required" });

    // Automated SMS adapter also blocked without SMS consent
    const sentSms: Array<{ to: string; body: string }> = [];
    const fakeSmsAdapter: SmsProviderAdapter = {
      async send(msg) {
        sentSms.push(msg);
        return { providerRef: "sms_ref_001" };
      },
    };
    await expect(
      sendOmnichannelOutreach(t.deps, {
        orgId: t.orgId,
        requestId: "req_sms_no_consent",
        contactId: lead.canonicalContactId,
        channel: "sms",
        body: "Hi @clientName",
        senderUserId: t.ownerId,
        smsAdapter: fakeSmsAdapter,
      }),
    ).rejects.toMatchObject({ status: 403, code: "consent_required" });
    expect(sentSms.length).toBe(0);

    // Grant WhatsApp and Email consent
    await recordConsent(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      channel: "whatsapp",
      status: "GRANTED",
      method: "web_form",
      recordedBy: t.ownerId,
    });
    await recordConsent(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      channel: "email",
      status: "GRANTED",
      method: "web_form",
      recordedBy: t.ownerId,
    });

    // Create a tracked brochure asset to auto-inject into {{link}}
    const brochure = await createTrackedAsset(t.deps, {
      orgId: t.orgId,
      kind: "pdf",
      title: "Pricing Brochure",
      pageCount: 5,
      createdBy: t.ownerId,
    });

    // Prepare attempts before the stub provider accepts any message. Manual
    // outcomes and sequence advancement are separate workflows.
    const initial = await t.deps.db.select().from(contacts).where(eq(contacts.id, lead.canonicalContactId)).get();
    expect(initial?.firstResponseAt).toBeNull();
    for (const [channel, expectedStatus] of [["whatsapp", "handoff"], ["whatsapp_link", "handoff"], ["sms", "handoff"], ["call", "handoff"], ["email", "queued"]] as const) {
      const prepared = await sendOmnichannelOutreach(t.deps, {
        orgId: t.orgId, requestId: `req_t11_prepare_${channel}`, contactId: lead.canonicalContactId,
        channel, body: "Hello @clientName", senderUserId: t.ownerId, humanInitiated: true,
      });
      expect(prepared.status).toBe(expectedStatus);
      const unchanged = await t.deps.db.select().from(contacts).where(eq(contacts.id, lead.canonicalContactId)).get();
      expect(unchanged?.firstResponseAt).toBeNull();
      expect(unchanged?.firstContactAt).toEqual(initial?.firstContactAt);
      expect(unchanged?.lastContactAt).toEqual(initial?.lastContactAt);
      expect(unchanged?.leadState).toBe(initial?.leadState);
    }
    const attempts = await t.deps.db.select().from(contactTimelineEvents)
      .where(and(eq(contactTimelineEvents.orgId, t.orgId), eq(contactTimelineEvents.contactId, lead.canonicalContactId)));
    expect(attempts.filter((item) => item.kind === "outreach.handoff")).toHaveLength(4);
    expect(attempts.filter((item) => item.kind === "outreach.queued")).toHaveLength(1);
    expect(attempts.some((item) => item.kind === "outreach.sent")).toBe(false);
    t.advance(60_000);
    const sendTime = t.nowMs();
    const firstSend = await sendOmnichannelOutreach(t.deps, {
      orgId: t.orgId,
      requestId: "req_t11_idempotent_1",
      contactId: lead.canonicalContactId,
      channel: "whatsapp",
      body: "Hi @clientName, here is your brochure: {{link}} - {{sender.name}}",
      senderUserId: t.ownerId,
      senderName: "Ada Owner",
      assetId: brochure.id,
      whatsappAdapter: { send: async () => ({ providerRef: "fixture-provider-accepted" }) },
    });

    expect(firstSend.duplicate).toBe(false);
    expect(firstSend.status).toBe("sent");
    expect(firstSend.trackedLinkUrl).toContain("http://localhost/t/");
    expect(firstSend.renderedBody).toContain("Hi Priya Rao");
    expect(firstSend.renderedBody).toContain(firstSend.trackedLinkUrl!);
    expect(firstSend.renderedBody).toContain("Ada Owner");
    expect(firstSend.renderedBody).not.toContain("@clientName");
    expect(firstSend.renderedBody).not.toContain("{{link}}");

    // Verify contact transitioned to CONTACTED with firstResponseAt stamped
    const [contactAfter] = await t.deps.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, lead.canonicalContactId));
    expect(contactAfter.leadState).toBe("CONTACTED");
    expect(contactAfter.firstResponseAt?.getTime()).toBe(sendTime);
    expect(contactAfter.lastContactAt?.getTime()).toBe(sendTime);

    const outRowsBefore = await t.deps.db
      .select()
      .from(crmOutboundRequests)
      .where(eq(crmOutboundRequests.orgId, t.orgId));
    const timelineBefore = await t.deps.db
      .select()
      .from(contactTimelineEvents)
      .where(
        and(
          eq(contactTimelineEvents.orgId, t.orgId),
          eq(contactTimelineEvents.contactId, lead.canonicalContactId),
        ),
      );

    // I10 idempotent retry with same requestId
    t.advance(60_000);
    const retrySend = await sendOmnichannelOutreach(t.deps, {
      orgId: t.orgId,
      requestId: "req_t11_idempotent_1",
      contactId: lead.canonicalContactId,
      channel: "whatsapp",
      body: "Different body on retry should be ignored",
      senderUserId: t.ownerId,
      assetId: brochure.id,
    });

    expect(retrySend.duplicate).toBe(true);
    expect(retrySend.outboundId).toBe(firstSend.outboundId);
    expect(retrySend.renderedBody).toBe(firstSend.renderedBody);

    const outRowsAfter = await t.deps.db
      .select()
      .from(crmOutboundRequests)
      .where(eq(crmOutboundRequests.orgId, t.orgId));
    const timelineAfter = await t.deps.db
      .select()
      .from(contactTimelineEvents)
      .where(
        and(
          eq(contactTimelineEvents.orgId, t.orgId),
          eq(contactTimelineEvents.contactId, lead.canonicalContactId),
        ),
      );
    expect(outRowsAfter.length).toBe(outRowsBefore.length);
    expect(timelineAfter.length).toBe(timelineBefore.length);

    // Human-initiated whatsapp_bridge produces wa.me handoff URL
    const bridgeSend = await sendOmnichannelOutreach(t.deps, {
      orgId: t.orgId,
      requestId: "req_t11_bridge_ok",
      contactId: lead.canonicalContactId,
      channel: "whatsapp_bridge",
      body: "Hi @clientName, quick question.",
      senderUserId: t.ownerId,
      humanInitiated: true,
    });
    expect(bridgeSend.status).toBe("handoff");
    expect(bridgeSend.handoffUrl).toContain("https://wa.me/61412555111?text=");

    // Native SMS handoff and Call handoff URLs
    const smsHandoff = await sendOmnichannelOutreach(t.deps, {
      orgId: t.orgId,
      requestId: "req_t11_sms_handoff",
      contactId: lead.canonicalContactId,
      channel: "sms",
      body: "Hi @clientName",
      senderUserId: t.ownerId,
    });
    expect(smsHandoff.handoffUrl).toContain("sms:+61412555111?body=");

    const callHandoff = await sendOmnichannelOutreach(t.deps, {
      orgId: t.orgId,
      requestId: "req_t11_call_handoff",
      contactId: lead.canonicalContactId,
      channel: "call",
      body: "Discovery call",
      senderUserId: t.ownerId,
    });
    expect(callHandoff.handoffUrl).toBe("tel:+61412555111");

    // Email uses deps.outbound
    const emailSend = await sendOmnichannelOutreach(t.deps, {
      orgId: t.orgId,
      requestId: "req_t11_email_1",
      contactId: lead.canonicalContactId,
      channel: "email",
      subject: "Hello @clientName",
      body: "Sending details to {{contact.email}}",
      senderUserId: t.ownerId,
    });
    expect(emailSend.status).toBe("queued");

    // Call logging sets followUpAt and appends timeline event
    const followUpAt = new Date(t.nowMs() + 86_400_000);
    const callLogged = await logCallOutcome(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      userId: t.ownerId,
      outcome: "connected",
      durationSec: 185,
      notes: "Requested updated proposal.",
      followUpAt,
    });
    expect(callLogged.ok).toBe(true);

    const [contactWithFollowUp] = await t.deps.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, lead.canonicalContactId));
    expect(contactWithFollowUp.followUpAt?.getTime()).toBe(followUpAt.getTime());
  });

  it("Tracked Content & PDF Heatmaps: filters preview bots/HEAD, interpolates @clientName, and aggregates per-page dwell", async () => {
    const t = await setup();

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "web_form",
      externalEventId: "evt_tracked_001",
      name: "Elena Vance",
      phone: "+61 412 777 888",
      email: "elena@example.com",
    });

    const folder = await createContentFolder(t.deps, {
      orgId: t.orgId,
      name: "Sales Decks",
      kind: "pdf",
    });

    const asset = await createTrackedAsset(t.deps, {
      orgId: t.orgId,
      folderId: folder.id,
      kind: "page",
      title: "Proposal for @clientName",
      description: "Prepared exclusively for {{contact.name}}",
      pageCount: 6,
      pageBlocks: [
        { type: "heading", text: "Welcome @clientName" },
        { type: "text", text: "Contact email: {{contact.email}}" },
      ],
      createdBy: t.ownerId,
    });

    const link = await createTrackedLink(t.deps, {
      orgId: t.orgId,
      assetId: asset.id,
      contactId: lead.canonicalContactId,
      createdBy: t.ownerId,
    });

    // Bot preview fetches: WhatsApp, facebookexternalhit, and HEAD probe -> 0 views & 0 alerts
    const waBot = await openTrackedLink(t.deps, {
      token: link.token,
      userAgent: "WhatsApp/2.24.1 N",
      method: "GET",
    });
    expect(waBot.isBot).toBe(true);
    expect(waBot.viewCount).toBe(0);

    const fbBot = await openTrackedLink(t.deps, {
      token: link.token,
      userAgent: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      method: "GET",
    });
    expect(fbBot.isBot).toBe(true);
    expect(fbBot.viewCount).toBe(0);

    const headRes = await t.engageApp.request(`/api/public/t/${link.token}`, {
      method: "HEAD",
      headers: { "user-agent": "Mozilla/5.0 Chrome/125.0" },
    });
    expect(headRes.status).toBe(200);

    const viewsAfterBots = await t.deps.db
      .select()
      .from(crmTrackedViews)
      .where(eq(crmTrackedViews.linkId, link.id));
    expect(viewsAfterBots.length).toBe(0);

    const timelineAfterBots = await listContactTimelineEvents(
      t.deps,
      t.orgId,
      lead.canonicalContactId,
    );
    expect(timelineAfterBots.some((ev) => ev.kind === "lead.content_viewed")).toBe(false);

    // Real human view via public GET route -> increments viewCount, interpolates @clientName, sets lastViewedContentAt
    const humanOpenTime = t.nowMs();
    const humanRes = await t.engageApp.request(`/api/public/t/${link.token}`, {
      method: "GET",
      headers: {
        "user-agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      },
    });
    expect(humanRes.status).toBe(200);
    const humanData = (await humanRes.json()) as {
      isBot: boolean;
      sessionId: string;
      viewCount: number;
      title: string;
      description: string;
      pageBlocks: Array<{ type: string; text: string }>;
    };
    expect(humanData.isBot).toBe(false);
    expect(humanData.viewCount).toBe(1);
    expect(humanData.title).toBe("Proposal for Elena Vance");
    expect(humanData.description).toBe("Prepared exclusively for Elena Vance");
    expect(humanData.pageBlocks[0]?.text).toBe("Welcome Elena Vance");
    expect(humanData.pageBlocks[1]?.text).toBe("Contact email: elena@example.com");

    const [contactAfterView] = await t.deps.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, lead.canonicalContactId));
    expect(contactAfterView.lastViewedContentAt?.getTime()).toBe(humanOpenTime);

    const timelineAfterHuman = await listContactTimelineEvents(
      t.deps,
      t.orgId,
      lead.canonicalContactId,
    );
    expect(timelineAfterHuman.some((ev) => ev.kind === "lead.content_viewed")).toBe(true);

    // Per-page dwell beacons: Page 3 = 20s + 22s = 42s; Page 4 = 18s
    const beacon1 = await recordPageDwellBeacon(t.deps, {
      token: link.token,
      sessionId: humanData.sessionId,
      page: 3,
      deltaMs: 20_000,
      userAgent: "Mozilla/5.0 Safari/604.1",
    });
    expect(beacon1.ignored).toBe(false);

    const beacon2Res = await t.engageApp.request(`/api/public/t/${link.token}/beacon`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0 Safari/604.1",
      },
      body: JSON.stringify({
        sessionId: humanData.sessionId,
        page: 3,
        deltaMs: 22_000,
      }),
    });
    expect(beacon2Res.status).toBe(200);

    await recordPageDwellBeacon(t.deps, {
      token: link.token,
      sessionId: humanData.sessionId,
      page: 4,
      deltaMs: 18_000,
      userAgent: "Mozilla/5.0 Safari/604.1",
    });

    // Bot beacon is ignored
    const botBeacon = await recordPageDwellBeacon(t.deps, {
      token: link.token,
      sessionId: humanData.sessionId,
      page: 1,
      deltaMs: 50_000,
      userAgent: "Slackbot-LinkExpanding 1.0",
    });
    expect(botBeacon.ignored).toBe(true);

    const summary = await getContactTrackedViewsSummary(
      t.deps,
      t.orgId,
      lead.canonicalContactId,
    );
    expect(summary.length).toBe(1);
    expect(summary[0]?.viewCount).toBe(1);
    expect(summary[0]?.pageDwellMs).toEqual({ "3": 42_000, "4": 18_000 });
    expect(summary[0]?.totalDwellMs).toBe(60_000);

    const [linkRow] = await t.deps.db
      .select()
      .from(crmTrackedLinks)
      .where(eq(crmTrackedLinks.id, link.id));
    expect(linkRow.totalDwellMs).toBe(60_000);
  });

  it("Power Dialer: enforces 50-lead cap, pre-merges scripts, advances 2 leads, and resumes cleanly from index 2", async () => {
    const t = await setup();

    // Rejects >50 leads
    const tooManyIds = Array.from({ length: 51 }, (_, i) => `con_fake_${i + 1}`);
    await expect(
      createDialerSession(t.deps, {
        orgId: t.orgId,
        userId: t.ownerId,
        channel: "call",
        contactIds: tooManyIds,
      }),
    ).rejects.toMatchObject({ status: 400 });

    const lead1 = await ingestLead(t.deps, t.orgId, {
      source: "import",
      externalEventId: "evt_dial_1",
      name: "Liam Brooks",
      phone: "+61 412 800 001",
    });
    const lead2 = await ingestLead(t.deps, t.orgId, {
      source: "import",
      externalEventId: "evt_dial_2",
      name: "Chloe Martin",
      phone: "+61 412 800 002",
    });
    const lead3 = await ingestLead(t.deps, t.orgId, {
      source: "import",
      externalEventId: "evt_dial_3",
      name: "Daniel Okafor",
      phone: "+61 412 800 003",
    });

    const scriptTpl = await createMessageTemplate(t.deps, {
      orgId: t.orgId,
      title: "Cold Call Opener",
      channel: "call",
      body: "Hi @clientName, calling to walk through your quote.",
      createdBy: t.ownerId,
    });

    const created = await createDialerSession(t.deps, {
      orgId: t.orgId,
      userId: t.ownerId,
      name: "Morning Call Sprint",
      channel: "call",
      templateId: scriptTpl.id,
      contactIds: [
        lead1.canonicalContactId,
        lead2.canonicalContactId,
        lead3.canonicalContactId,
      ],
    });

    expect(created.currentIndex).toBe(0);
    expect(created.totalCount).toBe(3);
    expect(created.currentContact?.id).toBe(lead1.canonicalContactId);
    expect(created.mergedScript).toBe(
      "Hi Liam Brooks, calling to walk through your quote.",
    );

    // Advance 2 leads
    await advanceDialerSession(t.deps, {
      orgId: t.orgId,
      sessionId: created.session.id,
      userId: t.ownerId,
      contactId: lead1.canonicalContactId,
      outcome: "connected",
      notes: "Interested in demo.",
    });
    await advanceDialerSession(t.deps, {
      orgId: t.orgId,
      sessionId: created.session.id,
      userId: t.ownerId,
      contactId: lead2.canonicalContactId,
      outcome: "voicemail",
      notes: "Left callback number.",
    });

    // Simulate reload / crash-resume via getDialerSession and HTTP route
    const resumed = await getDialerSession(t.deps, t.orgId, created.session.id);
    expect(resumed.status).toBe("active");
    expect(resumed.currentIndex).toBe(2);
    expect(resumed.remainingCount).toBe(1);
    expect(resumed.currentContact?.id).toBe(lead3.canonicalContactId);
    expect(resumed.mergedScript).toBe(
      "Hi Daniel Okafor, calling to walk through your quote.",
    );
    expect(resumed.outcomes[lead1.canonicalContactId]?.outcome).toBe("connected");
    expect(resumed.outcomes[lead2.canonicalContactId]?.outcome).toBe("voicemail");

    const httpResume = await t.engageClient.get(
      `/api/crm/engage/dialer/sessions/${created.session.id}`,
    );
    expect(httpResume.status).toBe(200);
    expect(httpResume.body.currentIndex).toBe(2);

    // Complete 3rd lead -> session completes
    const finished = await advanceDialerSession(t.deps, {
      orgId: t.orgId,
      sessionId: created.session.id,
      userId: t.ownerId,
      contactId: lead3.canonicalContactId,
      outcome: "no_answer",
    });
    expect(finished.status).toBe("completed");
    expect(finished.currentIndex).toBe(3);
    expect(finished.remainingCount).toBe(0);
    expect(finished.currentContact).toBeNull();
  });

  it("AI SDR Co-Pilot (ADR 0002): generates pending deterministic draft with zero fetch calls, never auto-sends, and sends on 1-tap approval", async () => {
    const t = await setup();

    const lead = await ingestLead(t.deps, t.orgId, {
      source: "tiktok_leads",
      externalEventId: "evt_ai_001",
      name: "Sofia Alvarez",
      phone: "+61 412 900 100",
      email: "sofia@example.com",
    });

    await recordConsent(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      channel: "whatsapp",
      status: "GRANTED",
      method: "web_form",
      recordedBy: t.ownerId,
    });

    const deck = await createTrackedAsset(t.deps, {
      orgId: t.orgId,
      kind: "pdf",
      title: "2026 Floorplan Pack",
      createdBy: t.ownerId,
    });

    // Global fetch is poisoned -> guarantees zero external network calls
    const draft = await generateLeadAiDraft(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      channel: "whatsapp",
      context: "Asked about 3-bedroom availability.",
      suggestedAssetId: deck.id,
      suggestedSlots: ["Tuesday at 10:00 AM", "Wednesday at 3:00 PM"],
    });

    expect(draft.status).toBe("pending");
    expect(draft.source).toBe("deterministic");
    expect(draft.body).toContain("Sofia Alvarez");
    expect(draft.body).toContain("tiktok_leads");
    expect(draft.body).toContain("Asked about 3-bedroom availability.");
    expect(draft.body).toContain("2026 Floorplan Pack");
    expect(draft.body).toContain("Tuesday at 10:00 AM");
    expect(draft.body).toContain("Wednesday at 3:00 PM");

    // Verify ZERO outbound sends occurred before human approval
    const outBeforeApproval = await t.deps.db
      .select()
      .from(crmOutboundRequests)
      .where(eq(crmOutboundRequests.orgId, t.orgId));
    expect(outBeforeApproval.length).toBe(0);

    const pending = await listPendingAiDrafts(
      t.deps,
      t.orgId,
      lead.canonicalContactId,
    );
    expect(pending.length).toBe(1);
    expect(pending[0]?.id).toBe(draft.id);

    // 1-tap human approval sends via idempotent requestId `draft_<id>`
    const approved = await approveAndSendAiDraft(t.deps, {
      orgId: t.orgId,
      draftId: draft.id,
      approverUserId: t.ownerId,
      approverName: "Ada Owner",
    });
    expect(approved.ok).toBe(true);
    expect(approved.outboundId).toBeTruthy();

    const [draftRow] = await t.deps.db
      .select()
      .from(crmAiDrafts)
      .where(eq(crmAiDrafts.id, draft.id));
    expect(draftRow.status).toBe("approved");
    expect(draftRow.approvedBy).toBe(t.ownerId);
    expect(draftRow.approvedAt).not.toBeNull();
    expect(draftRow.outboundRequestId).toBe(approved.outboundId);

    const [outRow] = await t.deps.db
      .select()
      .from(crmOutboundRequests)
      .where(eq(crmOutboundRequests.id, approved.outboundId));
    expect(outRow.requestId).toBe(`draft_${draft.id}`);
    expect(outRow.renderedBody).toContain("http://localhost/t/");

    // Retrying approval is idempotent and creates no extra outbound rows
    const retryApproved = await approveAndSendAiDraft(t.deps, {
      orgId: t.orgId,
      draftId: draft.id,
      approverUserId: t.ownerId,
    });
    expect(retryApproved.outboundId).toBe(approved.outboundId);

    const outAfterRetry = await t.deps.db
      .select()
      .from(crmOutboundRequests)
      .where(eq(crmOutboundRequests.orgId, t.orgId));
    expect(outAfterRetry.length).toBe(1);

    // Dismissing a second draft prevents approval
    const draft2 = await generateLeadAiDraft(t.deps, {
      orgId: t.orgId,
      contactId: lead.canonicalContactId,
      channel: "email",
    });
    const dismissed = await dismissAiDraft(t.deps, t.orgId, draft2.id);
    expect(dismissed.ok).toBe(true);

    await expect(
      approveAndSendAiDraft(t.deps, {
        orgId: t.orgId,
        draftId: draft2.id,
        approverUserId: t.ownerId,
      }),
    ).rejects.toMatchObject({ status: 409, code: "draft_dismissed" });
  });

  it("HTTP routes enforce crmLeadsV2 flag gate and expose engage endpoints cleanly", async () => {
    const off = await setup({ CRM_LEADS_V2: "off" });
    const gatedRes = await off.engageClient.get("/api/crm/engage/sequences");
    expect(gatedRes.status).toBe(404);

    const on = await setup({ CRM_LEADS_V2: "on" });
    const seqList = await on.engageClient.get("/api/crm/engage/sequences");
    expect(seqList.status).toBe(200);
    expect(seqList.body.sequences.length).toBe(4);

    const lead = await ingestLead(on.deps, on.orgId, {
      source: "manual",
      externalEventId: "evt_http_001",
      name: "Jordan Hayes",
      phone: "+61 412 600 900",
      email: "jordan.hayes@example.com",
    });

    const draftRes = await on.engageClient.post("/api/crm/engage/ai-drafts/generate", {
      contactId: lead.canonicalContactId,
      channel: "whatsapp",
      context: "Interested in weekend inspection.",
    });
    expect(draftRes.status).toBe(201);
    expect(draftRes.body.draft.status).toBe("pending");

    const listDraftsRes = await on.engageClient.get(
      `/api/crm/engage/ai-drafts?contactId=${lead.canonicalContactId}`,
    );
    expect(listDraftsRes.status).toBe(200);
    expect(listDraftsRes.body.drafts.length).toBe(1);
  });
});
