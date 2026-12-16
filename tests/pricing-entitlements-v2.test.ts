import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { organizations } from "@/server/db/schema";
import {
  ADDONS,
  ADDON_ORDER,
  FORM_BURST_BUFFER_RATIO,
  FORM_BURST_GRACE_DAYS,
  GROWTH_PRESET_ADDONS,
  PLANS,
  addonLookupKey,
  addonsMonthlyTotal,
  chargeFor,
  effectiveLimits,
  isAddonId,
} from "@/shared/plans";
import {
  bumpCounter,
  checkFormSubmissionQuota,
  getEntitlementContext,
  setAddons,
} from "@/server/services/plans";

describe("Pricing & Entitlements v2 (C8) unit", () => {
  it("preserves all existing Free limits and sets new Forms and CRM limits across plans", () => {
    const starter = PLANS.starter.limits;
    expect(starter.domains).toBe(1);
    expect(starter.mailboxes).toBe(3);
    expect(starter.aliases).toBe(10);
    expect(starter.storagePerMailboxMb).toBe(3 * 1024);
    expect(starter.storageMb).toBe(3 * 1024);
    expect(starter.dailySends).toBe(100);
    expect(starter.seats).toBe(3);
    expect(starter.agentInboxes).toBe(3);
    expect(starter.agentMessagesMonthly).toBe(3000);
    expect(starter.agentDailySends).toBe(100);
    expect(starter.automationRunsMonthly).toBe(1000);
    expect(starter.agentMembers).toBe(10);

    expect(starter.formSubmissionsMonthly).toBe(1000);
    expect(starter.formMaxUploadMb).toBe(10);
    expect(starter.crmSequences).toBe(3);
    expect(starter.crmTemplates).toBe(10);
    expect(starter.crmTrackedAssets).toBe(10);
    expect(starter.chatDailySoftCap).toBe(2000);
    expect(starter.removeBranding).toBe(0);
    expect(starter.leadsScale).toBe(0);

    expect(PLANS.pro.limits).toMatchObject({
      formSubmissionsMonthly: 10000, formMaxUploadMb: 50, crmSequences: 50, crmTemplates: 200,
      crmTrackedAssets: 200, chatDailySoftCap: 5000, removeBranding: 1, leadsScale: 1,
    });
    expect(PLANS.business.limits).toMatchObject({
      formSubmissionsMonthly: 50000, formMaxUploadMb: 50, crmSequences: 200, crmTemplates: 1000,
      crmTrackedAssets: 1000, chatDailySoftCap: 10000, removeBranding: 1, leadsScale: 1,
    });
    expect(PLANS.enterprise.limits).toMatchObject({
      formSubmissionsMonthly: 250000, formMaxUploadMb: 100, crmSequences: 1000, crmTemplates: 5000,
      crmTrackedAssets: 5000, chatDailySoftCap: 50000, removeBranding: 1, leadsScale: 1,
    });
    expect(PLANS.owner.limits).toMatchObject({
      formSubmissionsMonthly: 1000000, formMaxUploadMb: 250, crmSequences: 10000, crmTemplates: 10000,
      crmTrackedAssets: 10000, chatDailySoftCap: 200000, removeBranding: 1, leadsScale: 1,
    });
  });

  it("defines brand_pack and leads_pack add-ons with lookup keys and burst constants", () => {
    expect(ADDON_ORDER).toContain("brand_pack");
    expect(ADDON_ORDER).toContain("leads_pack");
    expect(isAddonId("brand_pack")).toBe(true);
    expect(isAddonId("leads_pack")).toBe(true);

    expect(ADDONS.brand_pack).toMatchObject({
      id: "brand_pack",
      name: "White-label and Forms Pro",
      priceMonthly: 5,
      unit: "workspace pack",
      grants: { removeBranding: 1, crmSequences: 500, crmTemplates: 1000, crmTrackedAssets: 1000 },
      maxQuantity: 1,
    });
    expect(ADDONS.leads_pack).toMatchObject({
      id: "leads_pack",
      name: "Leads and Scale",
      priceMonthly: 5,
      unit: "growth pack",
      grants: { formSubmissionsMonthly: 25000, automationRunsMonthly: 10000, chatDailySoftCap: 3000, leadsScale: 1 },
      maxQuantity: 20,
    });

    expect(addonLookupKey("brand_pack", "month")).toBe("mymail_addon_brand_pack_monthly");
    expect(addonLookupKey("brand_pack", "year")).toBe("mymail_addon_brand_pack_yearly");
    expect(addonLookupKey("leads_pack", "month")).toBe("mymail_addon_leads_pack_monthly");
    expect(addonLookupKey("leads_pack", "year")).toBe("mymail_addon_leads_pack_yearly");

    expect(FORM_BURST_BUFFER_RATIO).toBe(0.25);
    expect(FORM_BURST_GRACE_DAYS).toBe(7);
  });

  it("applies storage form upload floor without infinite summing and caps binary flags", () => {
    expect(effectiveLimits(PLANS.starter, { storage: 1 }).formMaxUploadMb).toBe(50);
    expect(effectiveLimits(PLANS.starter, { storage: 5 }).formMaxUploadMb).toBe(50);
    expect(effectiveLimits(PLANS.enterprise, { storage: 1 }).formMaxUploadMb).toBe(100);
    expect(effectiveLimits(PLANS.owner, { storage: 2 }).formMaxUploadMb).toBe(250);

    const multiLeads = effectiveLimits(PLANS.starter, { leads_pack: 3 });
    expect(multiLeads.formSubmissionsMonthly).toBe(76000);
    expect(multiLeads.automationRunsMonthly).toBe(31000);
    expect(multiLeads.chatDailySoftCap).toBe(11000);
    expect(multiLeads.leadsScale).toBe(1);

    const proBrand = effectiveLimits(PLANS.pro, { brand_pack: 1 });
    expect(proBrand.removeBranding).toBe(1);
    expect(proBrand.leadsScale).toBe(1);
  });

  it("computes the 1-click Team Growth Preset at A$15/mo for 8 people and 23 GB", () => {
    expect(GROWTH_PRESET_ADDONS).toEqual({ brand_pack: 1, leads_pack: 1, mailboxes: 1, storage: 1 });
    expect(addonsMonthlyTotal(GROWTH_PRESET_ADDONS)).toBe(15);
    expect(chargeFor(GROWTH_PRESET_ADDONS)).toEqual({ interval: "month", amount: 15, monthly: 15, yearlySaving: 30 });
    expect(chargeFor(GROWTH_PRESET_ADDONS, 0, "year")).toEqual({ interval: "year", amount: 150, monthly: 15, yearlySaving: 30 });

    const lim = effectiveLimits(PLANS.starter, GROWTH_PRESET_ADDONS);
    expect(lim.seats).toBe(8);
    expect(lim.mailboxes).toBe(8);
    expect(lim.storageMb).toBe(23 * 1024);
    expect(lim.formMaxUploadMb).toBe(50);
    expect(lim.formSubmissionsMonthly).toBe(26000);
    expect(lim.automationRunsMonthly).toBe(11000);
    expect(lim.crmSequences).toBe(503);
    expect(lim.crmTemplates).toBe(1010);
    expect(lim.crmTrackedAssets).toBe(1010);
    expect(lim.chatDailySoftCap).toBe(5000);
    expect(lim.removeBranding).toBe(1);
    expect(lim.leadsScale).toBe(1);
  });
});

describe("Pricing & Entitlements v2 (C8) server integration", () => {
  it("builds WorkspaceEntitlementContext for Free, packs, preset, and legacy paid plans", async () => {
    const ctx = await makeTestApp();
    const client = new Client(ctx.app);
    await client.signup("owner@acme.test", "Acme", "Acme");
    const me = await client.get("/api/account/me");
    const orgId = me.body.organization.id as string;
    const now = new Date("2026-12-10T10:00:00Z");

    const freeCtx = await getEntitlementContext(ctx.deps, orgId, now);
    expect(freeCtx.plan).toBe("starter");
    expect(freeCtx.addons).toEqual({});
    expect(freeCtx.features).toEqual({
      removeBranding: false,
      leadsScale: false,
      multiLeadEngagement: true,
      sequencesBeyondMostRecent: true,
      emailAlerts: true,
      partialSubmissions: false,
      dropOffAnalytics: false,
      pdfPageHeatmaps: false,
      customFormDomains: false,
      leadAdsConnectors: false,
      escalationTimers: false,
      powerDialerBulk50: false,
      teamSpeedToLeadDashboard: false,
    });
    expect(freeCtx.usage).toEqual({
      formSubmissionsThisMonth: 0,
      formSubmissionSoftCap: 1000,
      formSubmissionHardCap: 1250,
      formSubmissionPct: 0,
      inBurstGrace: false,
    });

    await setAddons(ctx.db, orgId, { brand_pack: 1 });
    const brandCtx = await getEntitlementContext(ctx.deps, orgId, now);
    expect(brandCtx.features.removeBranding).toBe(true);
    expect(brandCtx.features.partialSubmissions).toBe(true);
    expect(brandCtx.features.dropOffAnalytics).toBe(true);
    expect(brandCtx.features.pdfPageHeatmaps).toBe(true);
    expect(brandCtx.features.customFormDomains).toBe(true);
    expect(brandCtx.features.leadsScale).toBe(false);
    expect(brandCtx.features.leadAdsConnectors).toBe(false);

    await setAddons(ctx.db, orgId, { leads_pack: 1 });
    const leadsCtx = await getEntitlementContext(ctx.deps, orgId, now);
    expect(leadsCtx.features.removeBranding).toBe(false);
    expect(leadsCtx.features.leadsScale).toBe(true);
    expect(leadsCtx.features.leadAdsConnectors).toBe(true);
    expect(leadsCtx.features.escalationTimers).toBe(true);
    expect(leadsCtx.features.powerDialerBulk50).toBe(true);
    expect(leadsCtx.features.teamSpeedToLeadDashboard).toBe(true);
    expect(leadsCtx.usage.formSubmissionSoftCap).toBe(26000);
    expect(leadsCtx.usage.formSubmissionHardCap).toBe(32500);

    await setAddons(ctx.db, orgId, GROWTH_PRESET_ADDONS);
    const presetCtx = await getEntitlementContext(ctx.deps, orgId, now);
    expect(Object.values(presetCtx.features).every(Boolean)).toBe(true);
    expect(presetCtx.limits.seats).toBe(8);
    expect(presetCtx.limits.formMaxUploadMb).toBe(50);

    await setAddons(ctx.db, orgId, {});
    await ctx.db.update(organizations).set({ plan: "enterprise" }).where(eq(organizations.id, orgId));
    const entCtx = await getEntitlementContext(ctx.deps, orgId, now);
    expect(entCtx.plan).toBe("enterprise");
    expect(Object.values(entCtx.features).every(Boolean)).toBe(true);
    expect(entCtx.usage.formSubmissionSoftCap).toBe(250000);
    expect(entCtx.usage.formSubmissionHardCap).toBe(312500);
  });

  it("enforces soft burst meter without hard-blocking below the 25% burst buffer", async () => {
    const ctx = await makeTestApp();
    const client = new Client(ctx.app);
    await client.signup("forms@acme.test", "Forms", "Forms Co");
    const orgId = (await client.get("/api/account/me")).body.organization.id as string;
    const dec = new Date("2026-12-14T12:00:00Z");

    expect(await checkFormSubmissionQuota(ctx.deps, orgId, dec)).toEqual({
      allowed: true, status: "ok", used: 0, softCap: 1000, hardCap: 1250,
    });

    await bumpCounter(ctx.db, orgId, "form_submissions", dec, 799);
    expect(await checkFormSubmissionQuota(ctx.deps, orgId, dec)).toEqual({
      allowed: true, status: "ok", used: 799, softCap: 1000, hardCap: 1250,
    });

    await bumpCounter(ctx.db, orgId, "form_submissions", dec, 1);
    expect(await checkFormSubmissionQuota(ctx.deps, orgId, dec)).toEqual({
      allowed: true, status: "warn_80", used: 800, softCap: 1000, hardCap: 1250,
    });

    await bumpCounter(ctx.db, orgId, "form_submissions", dec, 200);
    expect(await checkFormSubmissionQuota(ctx.deps, orgId, dec)).toEqual({
      allowed: true, status: "grace_100", used: 1000, softCap: 1000, hardCap: 1250,
    });
    const graceCtx = await getEntitlementContext(ctx.deps, orgId, dec);
    expect(graceCtx.usage.inBurstGrace).toBe(true);
    expect(graceCtx.usage.formSubmissionPct).toBe(100);

    await bumpCounter(ctx.db, orgId, "form_submissions", dec, 249);
    expect(await checkFormSubmissionQuota(ctx.deps, orgId, dec)).toEqual({
      allowed: true, status: "grace_100", used: 1249, softCap: 1000, hardCap: 1250,
    });

    await bumpCounter(ctx.db, orgId, "form_submissions", dec, 1);
    expect(await checkFormSubmissionQuota(ctx.deps, orgId, dec)).toEqual({
      allowed: false, status: "over_burst", used: 1250, softCap: 1000, hardCap: 1250,
    });
    const overCtx = await getEntitlementContext(ctx.deps, orgId, dec);
    expect(overCtx.usage.inBurstGrace).toBe(false);
    expect(overCtx.usage.formSubmissionPct).toBe(125);

    // Adding a Leads and Scale pack immediately lifts the cap.
    await setAddons(ctx.db, orgId, { leads_pack: 1 });
    expect(await checkFormSubmissionQuota(ctx.deps, orgId, dec)).toEqual({
      allowed: true, status: "ok", used: 1250, softCap: 26000, hardCap: 32500,
    });

    // Next month starts fresh.
    await setAddons(ctx.db, orgId, {});
    const jan = new Date("2027-01-01T00:00:01Z");
    expect(await checkFormSubmissionQuota(ctx.deps, orgId, jan)).toEqual({
      allowed: true, status: "ok", used: 0, softCap: 1000, hardCap: 1250,
    });
  });

  it("accepts brand_pack, leads_pack, and growth preset through /api/billing/addons and enforces maxQuantity", async () => {
    const ctx = await makeTestApp();
    const client = new Client(ctx.app);
    await client.signup("bill@acme.test", "Bill", "Bill Co");

    const ok = await client.post("/api/billing/addons", { addons: GROWTH_PRESET_ADDONS });
    expect(ok.status).toBe(200);
    const overview = await client.get("/api/billing");
    expect(overview.status).toBe(200);
    expect(overview.body.addons).toEqual(GROWTH_PRESET_ADDONS);
    expect(overview.body.charge).toMatchObject({ interval: "month", amount: 15, monthly: 15 });

    const tooManyBrand = await client.post("/api/billing/addons", { addons: { brand_pack: 2 } });
    expect(tooManyBrand.status).toBe(400);

    const tooManyLeads = await client.post("/api/billing/addons", { addons: { leads_pack: 21 } });
    expect(tooManyLeads.status).toBe(400);
  });
});
