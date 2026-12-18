/**
 * CRM Analytics v2, Alerts, Flows & Territory Map deterministic offline tests.
 * Covers Speed-to-Lead math (excluding uncontacted leads), SLA %, Uncontacted
 * Breach List, Source-to-Revenue funnel, Rep Leaderboard, own_and_subteam RBAC,
 * Territory Map pins, XLSX export (PK header), DST-safe Temporal daily digest
 * scheduling across Australia/Sydney transitions, CRM notification types, and
 * CRM Flow triggers & starter recipes.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { makeTestApp, Client } from "./helpers";
import type { AppEnv, Deps } from "@/server/context";
import {
  bookings,
  contacts,
  contactTimelineEvents,
  crmTrackedAssets,
  crmTrackedLinks,
  crmTrackedViews,
  deals,
  forms,
  formStatsTd7,
  formSubmissions,
  notifications,
  places,
  schedulingPages,
  tasks,
} from "@/server/db/schema";
import { newId } from "@/server/lib/crypto";
import { HttpError } from "@/server/lib/errors";
import { nullLogger } from "@/server/lib/logger";
import { crmAnalyticsRoutes } from "@/server/routes/crm-analytics";
import { loadFlagOverridesSafe } from "@/server/services/console/flags";
import {
  exportLeadAnalyticsXlsx,
  getRepLeaderboard,
  getSourceToRevenueFunnel,
  getSpeedToLeadOverview,
  getTerritoryMapPins,
  nextDailyDigestRunUtc,
} from "@/server/services/crm/analytics";
import { setMemberDutyStatus } from "@/server/services/crm/assignment";
import {
  CRM_STARTER_RECIPES,
  enableCrmStarterRecipe,
  listCrmStarterRecipes,
} from "@/server/services/suite/automation-recipes";
import { fireCrmFlow } from "@/server/services/suite/flows";
import {
  categoryOf,
  CRM_NOTIFY_TYPES,
  linkFor,
  notify,
} from "@/server/services/suite/notify";
import { CRM_FLOW_TRIGGERS, FLOW_TEMPLATES, FLOW_TRIGGERS, validateGraph } from "@/shared/flows";

const originalGlobalFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = (async () => {
    throw new Error("Network access is forbidden in offline CRM analytics tests.");
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalGlobalFetch;
});

function buildAnalyticsRouter(deps: Deps) {
  const router = new Hono<AppEnv>();
  router.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("ip", "127.0.0.1");
    c.set("requestId", "req_analytics_test");
    c.set("log", deps.log ?? nullLogger);
    await loadFlagOverridesSafe(deps);
    await next();
  });
  router.route("/api/crm/analytics", crmAnalyticsRoutes());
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
  let clock = Date.parse("2026-12-14T10:30:00.000Z");
  const ctx = await makeTestApp({
    APP_URL: "http://localhost",
    CRM_LEADS_V2: "on",
    FLOWS: "on",
    ...envOverrides,
  });
  ctx.deps.now = () => new Date(clock);

  const ownerClient = new Client(ctx.app);
  await ownerClient.signup("owner@acme.io", "Ada Owner", "Acme Realty");
  const me = (await ownerClient.get("/api/account/me")).body;
  const orgId: string = me.organization.id;
  const ownerId: string = me.user.id;

  const inviteMember = async (email: string, name: string) => {
    const inv = await ownerClient.post("/api/team/invites", { email, role: "member" });
    const token = String(inv.body.link).split("/invite/")[1];
    const mClient = new Client(ctx.app);
    await mClient.signup(email, name, "");
    const accepted = await mClient.post(`/api/invites/${token}/accept`);
    expect(accepted.status).toBe(200);
    const mMe = (await mClient.get("/api/account/me")).body;
    const analyticsClient = new Client(analyticsApp);
    analyticsClient.cookie = mClient.cookie;
    return {
      userId: mMe.user.id as string,
      email,
      name,
      appClient: mClient,
      analyticsClient,
    };
  };

  const analyticsApp = buildAnalyticsRouter(ctx.deps);
  const ownerAnalyticsClient = new Client(analyticsApp);
  ownerAnalyticsClient.cookie = ownerClient.cookie;

  return {
    ...ctx,
    orgId,
    ownerId,
    ownerClient,
    ownerAnalyticsClient,
    analyticsApp,
    inviteMember,
    nowMs: () => clock,
    setClock: (iso: string) => {
      clock = Date.parse(iso);
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

async function insertLeadContact(
  deps: Deps,
  input: {
    orgId: string;
    name: string;
    email?: string | null;
    phone?: string | null;
    ownerUserId?: string | null;
    subteamId?: string | null;
    leadSource?: string;
    leadState?: string;
    assignedAt: Date;
    firstResponseAt?: Date | null;
    lastViewedContentAt?: Date | null;
  },
): Promise<string> {
  const id = newId("con");
  await deps.db.insert(contacts).values({
    id,
    orgId: input.orgId,
    name: input.name,
    email: input.email ?? null,
    phone: input.phone ?? null,
    phoneE164: input.phone ?? null,
    notes: "",
    source: "import",
    ownerUserId: input.ownerUserId ?? null,
    subteamId: input.subteamId ?? null,
    leadState: input.leadState ?? (input.firstResponseAt ? "CONTACTED" : "ASSIGNED"),
    leadStatus: input.firstResponseAt ? "contacted" : "new",
    canonicalContactId: id,
    leadSource: input.leadSource ?? "meta_lead_ads",
    assignedAt: input.assignedAt,
    firstResponseAt: input.firstResponseAt ?? null,
    lastViewedContentAt: input.lastViewedContentAt ?? null,
    createdByType: "system",
    createdAt: input.assignedAt,
    updatedAt: input.assignedAt,
  });
  return id;
}

describe("CRM Analytics v2, Alerts & Flows (Wave 7)", () => {
  it("computes Speed-to-Lead median and average strictly excluding uncontacted leads, SLA %, and oldest-first breaches", async () => {
    const t = await setup();
    const baseMs = Date.parse("2026-12-14T10:00:00.000Z");
    // Current clock is 10:30:00Z (30 min after baseMs)
    t.setClock("2026-12-14T10:30:00.000Z");

    // 1 lead contacted in 60s, 1 lead contacted in 180s
    await insertLeadContact(t.deps, {
      orgId: t.orgId,
      name: "Fast Reply",
      phone: "+61400000001",
      ownerUserId: t.ownerId,
      assignedAt: new Date(baseMs),
      firstResponseAt: new Date(baseMs + 60_000),
    });
    await insertLeadContact(t.deps, {
      orgId: t.orgId,
      name: "Three Min Reply",
      phone: "+61400000002",
      ownerUserId: t.ownerId,
      assignedAt: new Date(baseMs),
      firstResponseAt: new Date(baseMs + 180_000),
    });

    // 5 uncontacted leads assigned at staggered timestamps (all > 15m old)
    const breachOffsetsMin = [5, 1, 9, 3, 7]; // assigned at 10:05, 10:01, 10:09, 10:03, 10:07
    for (let i = 0; i < breachOffsetsMin.length; i++) {
      const m = breachOffsetsMin[i];
      await insertLeadContact(t.deps, {
        orgId: t.orgId,
        name: `Uncontacted ${m}`,
        phone: `+6140000001${i}`,
        ownerUserId: t.ownerId,
        assignedAt: new Date(baseMs + m * 60_000),
        firstResponseAt: null,
      });
    }

    const overview = await getSpeedToLeadOverview(t.deps, {
      orgId: t.orgId,
      userId: t.ownerId,
      role: "owner",
      visibility: "workspace",
    });

    expect(overview.totalAssignedLeads).toBe(7);
    expect(overview.contactedLeads).toBe(2);
    expect(overview.uncontactedLeads).toBe(5);
    expect(overview.activatedReps).toBe(1);

    // Strictly excluding 5 uncontacted leads: avg = (60s + 180s) / 2 = 120s, median = 120s
    expect(overview.averageSpeedToLeadMs).toBe(120_000);
    expect(overview.medianSpeedToLeadMs).toBe(120_000);

    // SLA % across 7 assigned leads: 2 / 7 = 28.6%
    expect(overview.slaUnder5mPct).toBe(28.6);
    expect(overview.slaUnder15mPct).toBe(28.6);
    expect(overview.slaUnder1hPct).toBe(28.6);

    // Uncontacted breaches ordered oldest-first (assigned at +1m, +3m, +5m, +7m, +9m)
    expect(overview.uncontactedBreaches).toHaveLength(5);
    expect(overview.uncontactedBreaches.map((b) => b.name)).toEqual([
      "Uncontacted 1",
      "Uncontacted 3",
      "Uncontacted 5",
      "Uncontacted 7",
      "Uncontacted 9",
    ]);
    expect(overview.uncontactedBreaches[0].waitingMs).toBe(29 * 60_000);
  });

  it("aggregates full Source-to-Revenue funnel and per-source breakdown", async () => {
    const t = await setup();
    const baseMs = Date.parse("2026-12-14T10:00:00.000Z");
    t.setClock("2026-12-14T10:30:00.000Z");

    // Seed form + stats + submissions
    const formId = newId("frm");
    await t.db.insert(forms).values({
      id: formId,
      orgId: t.orgId,
      name: "Property Inquiry",
      slug: `prop-${formId}`,
      target: "contact",
      createdAt: new Date(baseMs),
      updatedAt: new Date(baseMs),
    });
    await t.db.insert(formStatsTd7).values({
      formId,
      day: "2026-12-14",
      views: 42,
      starts: 15,
      completions: 3,
    });

    const cForm = await insertLeadContact(t.deps, {
      orgId: t.orgId,
      name: "Form Lead",
      email: "form.lead@example.com",
      phone: "+61411111111",
      ownerUserId: t.ownerId,
      leadSource: "multies_form",
      assignedAt: new Date(baseMs),
      firstResponseAt: new Date(baseMs + 90_000),
    });
    const cMeta = await insertLeadContact(t.deps, {
      orgId: t.orgId,
      name: "Meta Lead",
      email: "meta.lead@example.com",
      phone: "+61422222222",
      ownerUserId: t.ownerId,
      leadSource: "meta_lead_ads",
      assignedAt: new Date(baseMs),
      firstResponseAt: null,
    });

    await t.db.insert(formSubmissions).values([
      {
        id: newId("fsub"),
        orgId: t.orgId,
        formId,
        data: "{}",
        entityType: "contact",
        entityId: cForm,
        createdAt: new Date(baseMs),
      },
      {
        id: newId("fsub"),
        orgId: t.orgId,
        formId,
        data: "{}",
        entityType: "contact",
        entityId: null,
        createdAt: new Date(baseMs + 1000),
      },
    ]);

    // Seed tracked content view (1 human view for cForm, 1 bot view for cMeta which must be ignored)
    const assetId = newId("ast");
    const linkForm = newId("tlk");
    const linkMeta = newId("tlk");
    await t.db.insert(crmTrackedAssets).values({
      id: assetId,
      orgId: t.orgId,
      kind: "pdf",
      title: "Brochure.pdf",
      createdAt: new Date(baseMs),
      updatedAt: new Date(baseMs),
    });
    await t.db.insert(crmTrackedLinks).values([
      {
        id: linkForm,
        orgId: t.orgId,
        assetId,
        contactId: cForm,
        token: `tok_${linkForm}`,
        createdAt: new Date(baseMs),
      },
      {
        id: linkMeta,
        orgId: t.orgId,
        assetId,
        contactId: cMeta,
        token: `tok_${linkMeta}`,
        createdAt: new Date(baseMs),
      },
    ]);
    await t.db.insert(crmTrackedViews).values([
      {
        id: newId("tvw"),
        orgId: t.orgId,
        linkId: linkForm,
        assetId,
        contactId: cForm,
        sessionId: "sess_human",
        isBot: false,
        totalDwellMs: 12_000,
        startedAt: new Date(baseMs + 120_000),
        updatedAt: new Date(baseMs + 132_000),
      },
      {
        id: newId("tvw"),
        orgId: t.orgId,
        linkId: linkMeta,
        assetId,
        contactId: cMeta,
        sessionId: "sess_bot",
        isBot: true,
        totalDwellMs: 0,
        startedAt: new Date(baseMs + 120_000),
        updatedAt: new Date(baseMs + 120_000),
      },
    ]);

    // Seed confirmed booking for cForm + cancelled booking (excluded)
    const pageId = newId("spg");
    await t.db.insert(schedulingPages).values({
      id: pageId,
      orgId: t.orgId,
      userId: t.ownerId,
      slug: `book-${pageId}`,
      title: "Discovery Call",
      timezone: "Australia/Sydney",
      hours: "{}",
      createdAt: new Date(baseMs),
      updatedAt: new Date(baseMs),
    });
    await t.db.insert(bookings).values([
      {
        id: newId("bkg"),
        orgId: t.orgId,
        pageId,
        startsAt: new Date(baseMs + 86_400_000),
        durationMin: 30,
        name: "Form Lead",
        email: "form.lead@example.com",
        status: "confirmed",
        slotKey: 1,
        cancelTokenHash: "hash1",
        createdAt: new Date(baseMs + 180_000),
      },
      {
        id: newId("bkg"),
        orgId: t.orgId,
        pageId,
        startsAt: new Date(baseMs + 2 * 86_400_000),
        durationMin: 30,
        name: "Meta Lead",
        email: "meta.lead@example.com",
        status: "cancelled",
        slotKey: null,
        cancelTokenHash: "hash2",
        createdAt: new Date(baseMs + 180_000),
      },
    ]);

    // Seed won deal for cForm + lost deal for cMeta
    await t.db.insert(deals).values([
      {
        id: newId("dl"),
        orgId: t.orgId,
        title: "Apartment Sale",
        stage: "won",
        valueCents: 250_000,
        contactId: cForm,
        ownerUserId: t.ownerId,
        closedAt: new Date(baseMs + 300_000),
        createdAt: new Date(baseMs),
        updatedAt: new Date(baseMs + 300_000),
      },
      {
        id: newId("dl"),
        orgId: t.orgId,
        title: "Lost Inquiry",
        stage: "lost",
        valueCents: 99_000,
        contactId: cMeta,
        ownerUserId: t.ownerId,
        closedAt: new Date(baseMs + 300_000),
        createdAt: new Date(baseMs),
        updatedAt: new Date(baseMs + 300_000),
      },
    ]);

    const funnel = await getSourceToRevenueFunnel(t.deps, {
      orgId: t.orgId,
      userId: t.ownerId,
      role: "owner",
      visibility: "workspace",
    });

    expect(funnel.formViews).toBe(42);
    expect(funnel.formSubmissions).toBe(2);
    expect(funnel.leadsAssigned).toBe(2);
    expect(funnel.leadsContacted).toBe(1);
    expect(funnel.contentViewed).toBe(1);
    expect(funnel.meetingsBooked).toBe(1);
    expect(funnel.dealsWonCount).toBe(1);
    expect(funnel.dealsWonValueCents).toBe(250_000);

    const formRow = funnel.bySource.find((r) => r.source === "multies_form");
    const metaRow = funnel.bySource.find((r) => r.source === "meta_lead_ads");
    expect(formRow).toMatchObject({
      leadsAssigned: 1,
      leadsContacted: 1,
      contentViewed: 1,
      meetingsBooked: 1,
      dealsWonCount: 1,
      dealsWonValueCents: 250_000,
    });
    expect(metaRow).toMatchObject({
      leadsAssigned: 1,
      leadsContacted: 0,
      contentViewed: 0,
      meetingsBooked: 0,
      dealsWonCount: 0,
      dealsWonValueCents: 0,
    });
  });

  it("enforces own_and_subteam RBAC isolation for non-admins vs workspace visibility for admins, including territory pins and leaderboard", async () => {
    const t = await setup();
    const baseMs = Date.parse("2026-12-14T10:00:00.000Z");
    t.setClock("2026-12-14T10:30:00.000Z");

    const repNorth1 = await t.inviteMember("north1@acme.io", "Nina North");
    const repSouth = await t.inviteMember("south@acme.io", "Sam South");

    await setMemberDutyStatus(t.deps, {
      orgId: t.orgId,
      userId: repNorth1.userId,
      onDuty: true,
      subteamId: "subteam-north",
    });
    await setMemberDutyStatus(t.deps, {
      orgId: t.orgId,
      userId: t.ownerId,
      onDuty: true,
      subteamId: "subteam-north",
    });
    await setMemberDutyStatus(t.deps, {
      orgId: t.orgId,
      userId: repSouth.userId,
      onDuty: true,
      subteamId: "subteam-south",
    });

    const leadNorth1 = await insertLeadContact(t.deps, {
      orgId: t.orgId,
      name: "North Own Lead",
      phone: "+61401000001",
      ownerUserId: repNorth1.userId,
      subteamId: "subteam-north",
      assignedAt: new Date(baseMs),
      firstResponseAt: new Date(baseMs + 120_000),
    });
    const leadNorth2 = await insertLeadContact(t.deps, {
      orgId: t.orgId,
      name: "North Teammate Lead",
      phone: "+61401000002",
      ownerUserId: t.ownerId,
      subteamId: "subteam-north",
      assignedAt: new Date(baseMs),
      firstResponseAt: null,
    });
    const leadSouth = await insertLeadContact(t.deps, {
      orgId: t.orgId,
      name: "South Secret Lead",
      phone: "+61402000001",
      ownerUserId: repSouth.userId,
      subteamId: "subteam-south",
      assignedAt: new Date(baseMs),
      firstResponseAt: new Date(baseMs + 60_000),
    });

    // Log timeline activity for repNorth1
    await t.db.insert(contactTimelineEvents).values({
      id: newId("ctl"),
      orgId: t.orgId,
      contactId: leadNorth1,
      kind: "outreach.sent",
      title: "Sent WhatsApp intro",
      actorId: repNorth1.userId,
      occurredAt: new Date(baseMs + 120_000),
      createdAt: new Date(baseMs + 120_000),
    });

    // Add places for Field Sales Territory Map
    await t.db.insert(places).values([
      {
        id: newId("plc"),
        orgId: t.orgId,
        entityType: "contact",
        entityId: leadNorth2,
        address: "100 George St, Sydney NSW 2000",
        lat: -33.8615,
        lon: 151.2099,
        createdAt: new Date(baseMs),
        updatedAt: new Date(baseMs),
      },
      {
        id: newId("plc"),
        orgId: t.orgId,
        entityType: "contact",
        entityId: leadSouth,
        address: "200 Collins St, Melbourne VIC 3000",
        lat: -37.8152,
        lon: 144.9669,
        createdAt: new Date(baseMs),
        updatedAt: new Date(baseMs),
      },
    ]);

    // Non-admin with own_and_subteam (even attempting subteamId query spoof to subteam-south!)
    const repRes = await repNorth1.analyticsClient.get(
      "/api/crm/analytics/overview?visibility=own_and_subteam&subteamId=subteam-south",
    );
    expect(repRes.status).toBe(200);
    expect(repRes.body.restricted).toBe(true);
    expect(repRes.body.totalAssignedLeads).toBe(2);
    expect(repRes.body.contactedLeads).toBe(1);
    expect(repRes.body.uncontactedLeads).toBe(1);
    expect(repRes.body.medianSpeedToLeadMs).toBe(120_000);

    // Non-admin territory pins must NOT leak South Secret Lead
    const repPinsRes = await repNorth1.analyticsClient.get(
      "/api/crm/analytics/territory?visibility=own_and_subteam",
    );
    expect(repPinsRes.status).toBe(200);
    expect(repPinsRes.body.pins).toHaveLength(1);
    expect(repPinsRes.body.pins[0]).toMatchObject({
      contactId: leadNorth2,
      name: "North Teammate Lead",
      uncontacted: true,
      address: "100 George St, Sydney NSW 2000",
      lat: -33.8615,
      lon: 151.2099,
    });

    // Rep leaderboard scoped to own_and_subteam excludes repSouth
    const scopedReps = await getRepLeaderboard(t.deps, {
      orgId: t.orgId,
      userId: repNorth1.userId,
      role: "member",
      visibility: "own_and_subteam",
    });
    expect(scopedReps.map((r) => r.userId).sort()).toEqual(
      [repNorth1.userId, t.ownerId].sort(),
    );
    const ninaRow = scopedReps.find((r) => r.userId === repNorth1.userId)!;
    expect(ninaRow.assignedCount).toBe(1);
    expect(ninaRow.contactedCount).toBe(1);
    expect(ninaRow.medianSpeedToLeadMs).toBe(120_000);
    expect(ninaRow.slaUnder15mPct).toBe(100);
    expect(ninaRow.activitiesCount).toBe(1);

    // Owner/admin with workspace visibility sees ALL 3 leads and BOTH territory pins
    const adminRes = await t.ownerAnalyticsClient.get(
      "/api/crm/analytics/overview?visibility=workspace",
    );
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.restricted).toBe(false);
    expect(adminRes.body.totalAssignedLeads).toBe(3);
    expect(adminRes.body.contactedLeads).toBe(2);

    const adminPins = await getTerritoryMapPins(t.deps, {
      orgId: t.orgId,
      userId: t.ownerId,
      role: "owner",
      visibility: "workspace",
    });
    expect(adminPins).toHaveLength(2);
    // Uncontacted pin is prioritized first
    expect(adminPins[0].contactId).toBe(leadNorth2);
    expect(adminPins[1].contactId).toBe(leadSouth);
  });

  it("exports lead analytics as a valid XLSX workbook with PK zip header", async () => {
    const t = await setup();
    const baseMs = Date.parse("2026-12-14T10:00:00.000Z");
    t.setClock("2026-12-14T10:25:00.000Z");

    await insertLeadContact(t.deps, {
      orgId: t.orgId,
      name: "Export Lead",
      phone: "+61409999999",
      ownerUserId: t.ownerId,
      assignedAt: new Date(baseMs),
      firstResponseAt: new Date(baseMs + 45_000),
    });

    const { bytes, filename } = await exportLeadAnalyticsXlsx(t.deps, {
      orgId: t.orgId,
      userId: t.ownerId,
      role: "owner",
    });
    expect(filename).toMatch(/^lead-analytics-\d{4}-\d{2}-\d{2}\.xlsx$/);
    // ZIP/XLSX magic bytes: 'P' (0x50), 'K' (0x4B)
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);

    // Also verify HTTP route response headers & PK bytes
    const rawRes = await t.analyticsApp.request("/api/crm/analytics/export.xlsx", {
      headers: { host: "localhost", cookie: t.ownerClient.cookie },
    });
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("content-type")).toContain("spreadsheetml.sheet");
    expect(rawRes.headers.get("content-disposition")).toContain(".xlsx");
    const buf = new Uint8Array(await rawRes.arrayBuffer());
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
  });

  it("schedules DST-safe daily digest across Australia/Sydney spring-forward and fall-back transitions", async () => {
    // Australia/Sydney 2026 Spring Forward: Sunday 4 Oct 2026 02:00 AEST (+10) -> 03:00 AEDT (+11)
    // Saturday 3 Oct 2026 10:00 AEST = 2026-10-03T00:00:00.000Z
    const beforeSpring = new Date("2026-10-03T00:00:00.000Z");
    const springRun = nextDailyDigestRunUtc({
      now: beforeSpring,
      timezone: "Australia/Sydney",
      hour: 8,
      minute: 0,
    });
    // Sunday 4 Oct 2026 08:00 AEDT (UTC+11) = 2026-10-03T21:00:00.000Z (23h after Sat 08:00 AEST)
    expect(springRun.toISOString()).toBe("2026-10-03T21:00:00.000Z");

    // Australia/Sydney 2026 Fall Back: Sunday 5 Apr 2026 03:00 AEDT (+11) -> 02:00 AEST (+10)
    // Saturday 4 Apr 2026 11:00 AEDT = 2026-04-04T00:00:00.000Z
    const beforeFall = new Date("2026-04-04T00:00:00.000Z");
    const fallRun = nextDailyDigestRunUtc({
      now: beforeFall,
      timezone: "Australia/Sydney",
      hour: 8,
      minute: 30,
    });
    // Sunday 5 Apr 2026 08:30 AEST (UTC+10) = 2026-04-04T22:30:00.000Z
    expect(fallRun.toISOString()).toBe("2026-04-04T22:30:00.000Z");

    // Same-day future run stays on today
    const earlyMorning = new Date("2026-10-03T20:00:00.000Z"); // Sun 4 Oct 07:00 AEDT
    const sameDayRun = nextDailyDigestRunUtc({
      now: earlyMorning,
      timezone: "Australia/Sydney",
      hour: 8,
      minute: 0,
    });
    expect(sameDayRun.toISOString()).toBe("2026-10-03T21:00:00.000Z");

    // Verify digest-preview HTTP endpoint
    const t = await setup();
    t.setClock("2026-10-03T00:00:00.000Z");
    const previewRes = await t.ownerAnalyticsClient.get(
      "/api/crm/analytics/digest-preview?timezone=Australia/Sydney&hour=8&minute=0",
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.nextRunAt).toBe("2026-10-03T21:00:00.000Z");
  });

  it("registers CRM notification types, CRM Flow triggers, and executes starter CRM automation recipes", async () => {
    // 1. Notification event type categories and links
    expect(CRM_NOTIFY_TYPES).toEqual([
      "lead.received",
      "lead.assigned",
      "lead.escalated",
      "lead.content_viewed",
      "lead.follow_up_due",
      "sequence.step_due",
      "sequence.completed",
      "chat.inbound",
    ]);
    expect(categoryOf("lead.received")).toBe("assignment");
    expect(categoryOf("lead.assigned")).toBe("assignment");
    expect(categoryOf("lead.escalated")).toBe("assignment");
    expect(categoryOf("lead.content_viewed")).toBe("mention");
    expect(categoryOf("lead.follow_up_due")).toBe("due_soon");
    expect(categoryOf("sequence.step_due")).toBe("due_soon");
    expect(categoryOf("sequence.completed")).toBe("status");
    expect(categoryOf("chat.inbound")).toBe("chat");
    expect(linkFor({ entityType: "contact", entityId: "con_1", type: "lead.assigned" })).toBe(
      "/app/contacts/con_1",
    );
    expect(
      linkFor({ entityType: "chat_conversation", entityId: "conv_9", type: "chat.inbound" }),
    ).toBe("/app/inbox?conversation=conv_9");

    // 2. Flow triggers and templates validation
    for (const trig of CRM_FLOW_TRIGGERS) {
      expect(FLOW_TRIGGERS).toContain(trig);
    }
    expect(CRM_STARTER_RECIPES).toHaveLength(2);
    for (const recipe of CRM_STARTER_RECIPES) {
      expect(FLOW_TEMPLATES.some((tpl) => tpl.key === recipe.key)).toBe(true);
      expect(validateGraph(recipe.graph)).toEqual([]);
    }

    // 3. End-to-end execution of both CRM starter recipes via fireCrmFlow
    const t = await setup();
    const rep = await t.inviteMember("rep@acme.io", "Riley Rep");
    const actor = {
      orgId: t.orgId,
      userId: t.ownerId,
      email: "owner@acme.io",
      name: "Ada Owner",
      role: "owner" as const,
    };

    const beforeList = await listCrmStarterRecipes(t.deps, actor);
    expect(beforeList.recipes).toHaveLength(2);
    expect(beforeList.recipes.every((r) => !r.on)).toBe(true);

    const enabledView = await enableCrmStarterRecipe(t.deps, actor, "lead_content_viewed_alert");
    expect(enabledView.created).toBe(true);
    expect(enabledView.flow.enabled).toBe(true);

    const enabledEsc = await enableCrmStarterRecipe(t.deps, actor, "lead_escalated_followup");
    expect(enabledEsc.created).toBe(true);
    expect(enabledEsc.flow.enabled).toBe(true);

    const afterList = await listCrmStarterRecipes(t.deps, actor);
    expect(afterList.recipes.every((r) => r.on && r.added)).toBe(true);

    // Fire content_viewed -> notifies rep (ownerUserId)
    const startedView = await fireCrmFlow(
      t.deps,
      t.orgId,
      "content_viewed",
      {
        contactId: "con_hot_1",
        name: "Taylor Prospect",
        assetTitle: "Pricing Deck.pdf",
        assetId: "ast_1",
        viewCount: 3,
        dwellSeconds: 45,
        ownerUserId: rep.userId,
        link: "http://localhost/app/work/leads?contact=con_hot_1",
      },
      "view_evt_1",
    );
    expect(startedView).toBe(1);

    const repNotifs = await t.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, rep.userId));
    expect(repNotifs.some((n) => n.title.includes("Taylor Prospect viewed Pricing Deck.pdf"))).toBe(
      true,
    );

    // Fire lead_escalated -> creates urgent task + notifies admin
    const startedEsc = await fireCrmFlow(
      t.deps,
      t.orgId,
      "lead_escalated",
      {
        contactId: "con_esc_1",
        name: "Alex Escalated",
        source: "meta_lead_ads",
        waitingMinutes: 20,
        ownerUserId: t.ownerId,
        link: "http://localhost/app/work/leads?contact=con_esc_1",
      },
      "esc_evt_1",
    );
    expect(startedEsc).toBe(1);

    const orgTasks = await t.db.select().from(tasks).where(eq(tasks.orgId, t.orgId));
    expect(
      orgTasks.some(
        (tk) => tk.title === "Follow up escalated lead: Alex Escalated" && tk.priority === "urgent",
      ),
    ).toBe(true);

    // Direct CRM notification persistence check
    await notify(t.deps, t.orgId, rep.userId, {
      type: "lead.received",
      entityType: "contact",
      entityId: "con_new_1",
      title: "New lead from Meta Lead Ads",
    });
    const repNotifsAfter = await t.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, rep.userId));
    expect(repNotifsAfter.some((n) => n.type === "lead.received")).toBe(true);
  });
});
