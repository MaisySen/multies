/**
 * Real end-to-end Mobile App -> Live Multies Server integration suite (zero sample mocks).
 * Boots a real Hono + SQLite Multies instance with all Forms v2 and CRM Leads v2 flags enabled,
 * opens a real Demo workspace, seeds Parts 0/1/2, and drives every Mobile Lead CRM, Power Dialer,
 * Outreach, Consent, Tracked Content, AI Draft, Deals, Billing, and Forms route through a real
 * cookie-jar client matching mobile/src/api/transport.ts wire semantics (Origin + Cookie + JSON).
 */
import { describe, expect, it } from "vitest";
import { makeTestApp, Client } from "./helpers";

describe("Mobile app end-to-end against live Multies backend (zero sample mocks)", () => {
  it("completes full Lead Inbox, Duty, Phone-First Intake, Dedupe, Consent, Outreach, Power Dialer, Tracked Dwell, AI Draft, Deals, Billing & Forms flows", async () => {
    const ctx = await makeTestApp({
      DEMO_MODE: "true",
      FORMS_PLUS_R93: "true",
      FORMS_TD2: "on",
      FORMS_TD7: "on",
      FORMS_V2: "on",
      CRM_LEADS_V2: "on",
      CRM_TIMELINE: "on",
      AI_FAKE: "1",
    });

    const mobile = new Client(ctx.app);

    // 1. Open Demo workspace and run background seed Parts 0, 1, 2
    expect((await mobile.post("/api/account/demo")).status).toBe(201);
    expect((await mobile.post("/api/account/demo/seed")).body.ran).toBe(1);
    expect((await mobile.post("/api/account/demo/seed")).body.ran).toBe(1);
    expect((await mobile.post("/api/account/demo/seed")).body.ran).toBe(1);
    expect((await mobile.post("/api/account/demo/seed")).body.ran).toBe(0);

    // Verify mobile bootstrap endpoints & feature flags
    const me = await mobile.get("/api/account/me");
    expect(me.status).toBe(200);
    expect(me.body.organization.isDemo).toBe(true);

    const cfg = await mobile.get("/api/config");
    expect(cfg.status).toBe(200);
    expect(cfg.body.formsV2).toBe(true);
    expect(cfg.body.crmLeadsV2).toBe(true);

    // 2. Duty status toggle (mobile/src/app/contacts.tsx)
    const dutyOff = await mobile.put("/api/crm/leads/duty", { onDuty: false });
    expect(dutyOff.status).toBe(200);
    const dutyCheck = await mobile.get("/api/crm/leads/duty");
    expect(dutyCheck.status).toBe(200);
    expect(dutyCheck.body.members.some((m: { onDuty: boolean }) => m.onDuty === false)).toBe(true);
    expect((await mobile.put("/api/crm/leads/duty", { onDuty: true })).status).toBe(200);

    // 3. Phone-only Lead Intake + Contacts list (mobile Quick Add Lead)
    const intake = await mobile.post("/api/crm/leads/intake", {
      source: "mobile_quick_add",
      externalEventId: "mob_e2e_alex_1",
      name: "Alex Mobile",
      phone: "0411 222 333",
      defaultCountryCode: "61",
    });
    expect(intake.status).toBe(201);
    expect(intake.body.contactId).toBeTruthy();
    const alexId = intake.body.contactId as string;

    const contactsRes = await mobile.get("/api/contacts");
    expect(contactsRes.status).toBe(200);
    const alexRow = contactsRes.body.contacts.find((c: { id: string }) => c.id === alexId);
    expect(alexRow).toBeTruthy();
    expect(alexRow.phoneE164).toBe("+61411222333");
    expect(alexRow.email).toBeNull();

    // 4. Seeded Demo Dedupe Review queue + resolve (mobile Dedupe tab)
    const dedupeList = await mobile.get("/api/crm/leads/dedupe/review");
    expect(dedupeList.status).toBe(200);
    expect(dedupeList.body.items.length).toBeGreaterThanOrEqual(1);
    const dedupeId = dedupeList.body.items[0].id as string;
    const resolved = await mobile.post(`/api/crm/leads/dedupe/review/${encodeURIComponent(dedupeId)}/resolve`, {
      resolution: "keep_separate",
    });
    expect(resolved.status).toBe(200);

    // 5. Immutable Consent Ledger (mobile Contact detail Grant consent)
    const consentPost = await mobile.post(`/api/crm/leads/contacts/${encodeURIComponent(alexId)}/consents`, {
      channel: "whatsapp",
      status: "GRANTED",
      method: "in_person",
    });
    expect(consentPost.status).toBe(201);
    const consentGet = await mobile.get(`/api/crm/leads/contacts/${encodeURIComponent(alexId)}/consents`);
    expect(consentGet.status).toBe(200);
    expect(consentGet.body.consents[0]).toMatchObject({ channel: "whatsapp", status: "GRANTED", method: "in_person" });

    // 6. Omnichannel Outreach with @clientName merge & idempotent retry (mobile Composer)
    const reqId = "mob_e2e_req_1";
    const send1 = await mobile.post("/api/crm/engage/outreach/send", {
      requestId: reqId,
      contactId: alexId,
      channel: "whatsapp_link",
      body: "Hi @clientName, following up from Multies mobile!",
      humanInitiated: true,
    });
    expect(send1.status).toBe(201);
    expect(send1.body.status).toBe("handoff");
    expect(send1.body.renderedBody).toBe("Hi Alex Mobile, following up from Multies mobile!");

    const send2 = await mobile.post("/api/crm/engage/outreach/send", {
      requestId: reqId,
      contactId: alexId,
      channel: "whatsapp_link",
      body: "Hi @clientName, following up from Multies mobile!",
      humanInitiated: true,
    });
    expect(send2.status).toBe(200);
    expect(send2.body.duplicate).toBe(true);

    const timelineRes = await mobile.get(`/api/crm/leads/contacts/${encodeURIComponent(alexId)}/timeline`);
    expect(timelineRes.status).toBe(200);
    const outreachEvents = timelineRes.body.events.filter((e: { kind: string }) => e.kind === "outreach.handoff");
    expect(outreachEvents).toHaveLength(1);
    expect(outreachEvents[0].summary).toContain("Hi Alex Mobile");
    expect(timelineRes.body.events.some((e: { kind: string }) => e.kind === "outreach.sent")).toBe(false);
    const beforeCall = (await mobile.get(`/api/contacts/${encodeURIComponent(alexId)}`)).body.contact;
    expect(beforeCall.firstResponseAt).toBeNull();
    expect(beforeCall.leadState).not.toBe("CONTACTED");

    // 7. Power Dialer session start & advance (mobile Power Dialer)
    const dialStart = await mobile.post("/api/crm/engage/dialer/sessions", {
      name: "Mobile E2E Dialer",
      channel: "call",
      contactIds: [alexId],
    });
    expect(dialStart.status).toBe(201);
    const sessionId = dialStart.body.session.id as string;
    const dialAdv = await mobile.post(`/api/crm/engage/dialer/sessions/${encodeURIComponent(sessionId)}/advance`, {
      contactId: alexId,
      outcome: "connected",
      notes: "Confirmed project kickoff",
    });
    expect(dialAdv.status).toBe(200);

    const refreshedAlex = (await mobile.get(`/api/contacts/${encodeURIComponent(alexId)}`)).body.contact;
    expect(refreshedAlex.leadState).toBe("CONTACTED");
    expect(refreshedAlex.firstResponseAt).toBeTruthy();

    // 8. Tracked Content Share + Live Public /t/:token Open & Dwell Beacon
    const assetsRes = await mobile.get("/api/crm/engage/assets");
    expect(assetsRes.status).toBe(200);
    expect(assetsRes.body.assets.length).toBeGreaterThanOrEqual(1);
    const assetId = assetsRes.body.assets[0].id as string;

    const linkRes = await mobile.post("/api/crm/engage/tracked-links", { assetId, contactId: alexId });
    expect(linkRes.status).toBe(201);
    const token = (linkRes.body.token ?? linkRes.body.link?.token) as string;

    const pubOpen = await ctx.app.request(`/api/public/t/${encodeURIComponent(token)}`, {
      headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148" },
    });
    expect(pubOpen.status).toBe(200);
    const pubJson = (await pubOpen.json()) as { title: string; sessionId: string };
    expect(pubJson.title).toContain("Alex Mobile");

    const beacon = await ctx.app.request(`/api/public/t/${encodeURIComponent(token)}/beacon`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148",
      },
      body: JSON.stringify({ sessionId: pubJson.sessionId, page: 1, deltaMs: 25_000 }),
    });
    expect(beacon.status).toBe(200);

    const viewsRes = await mobile.get(`/api/crm/engage/contacts/${encodeURIComponent(alexId)}/tracked-views`);
    expect(viewsRes.status).toBe(200);
    expect(viewsRes.body.views[0].totalDwellMs).toBeGreaterThanOrEqual(25_000);

    // 9. AI SDR Co-Pilot Draft Generate & 1-Tap Approve
    const draftGen = await mobile.post("/api/crm/engage/ai-drafts/generate", {
      contactId: alexId,
      channel: "whatsapp",
      suggestedAssetId: assetId,
    });
    expect(draftGen.status).toBe(201);
    const draftId = draftGen.body.draft.id as string;
    const approveRes = await mobile.post(`/api/crm/engage/ai-drafts/${encodeURIComponent(draftId)}/approve`, {});
    expect(approveRes.status).toBe(200);

    // 10. Deals Create + Speed-to-Lead KPI Banner (mobile/src/app/deals.tsx)
    const dealPost = await mobile.post("/api/deals", {
      title: "Alex Mobile Implementation",
      stage: "qualified",
      value: 4500,
      contactId: alexId,
    });
    expect(dealPost.status).toBe(201);
    const overviewRes = await mobile.get("/api/crm/analytics/overview");
    expect(overviewRes.status).toBe(200);
    expect(typeof overviewRes.body.totalAssignedLeads).toBe("number");
    expect(typeof overviewRes.body.contactedLeads).toBe("number");

    // 11. Billing Usage & Form Submissions Meter (mobile/src/app/billing.tsx)
    const billingRes = await mobile.get("/api/billing");
    expect(billingRes.status).toBe(200);
    expect(typeof billingRes.body.usage.formSubmissions).toBe("number");
    expect(billingRes.body.limits.formSubmissionsMonthly).toBe(1000);

    // 12. Seeded Forms v2 List & Responses (mobile/src/app/forms.tsx & form/[id].tsx)
    const formsRes = await mobile.get("/api/forms");
    expect(formsRes.status).toBe(200);
    expect(formsRes.body.forms.length).toBeGreaterThanOrEqual(1);
    const enquiry = formsRes.body.forms.find((f: { name: string }) => f.name === "Client Discovery Intake");
    expect(enquiry).toBeTruthy();
    expect(enquiry.submitCount).toBe(2);

    const subsRes = await mobile.get(`/api/forms/${encodeURIComponent(enquiry.id)}/responses`);
    expect(subsRes.status).toBe(200);
    expect(subsRes.body.total).toBe(2);
  });
});
