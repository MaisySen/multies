/**
 * Wave 1 QA Regression Tests:
 * 1. Sidebar nav exact-match (`end: true`) prevents double-highlighting on /app/leads/* and /app/contacts/content.
 * 2. Form telemetry returns 0% completion rate when totalResponses === 0 even if legacy form.submitCount > 0.
 * 3. CRM reportCard treats contacts with messageCount > 0 as contacted (matching client humanLeadState).
 */
import { describe, expect, it } from "vitest";
import { SECTIONS_P1, SECTIONS_P2 } from "@/shared/nav-menu";
import { pageFor } from "@/web/layouts/shell-nav";
import { makeTestApp, Client } from "./helpers";
import { contacts, forms, formStatsTd7 } from "@/server/db/schema";
import { buildFormTelemetryV3 } from "@/server/services/forms/analytics";
import { getLeadStatsBySource } from "@/server/services/crm/metadata";
import { newId } from "@/server/lib/crypto";

async function signupAndGetOrgId(client: Client, email: string, name: string): Promise<string> {
  await client.signup(email, name);
  const me = await client.get("/api/account/me");
  const body = me.body as { organization?: { id?: string } } | null;
  const orgId = body?.organization?.id;
  if (!orgId) throw new Error(`Missing orgId in /api/account/me: ${JSON.stringify(me.body)}`);
  return orgId;
}

describe("Wave 1 QA regressions", () => {
  it("marks /app/leads with end: true and routes contacts/leads subpages accurately", () => {
    for (const sections of [SECTIONS_P1, SECTIONS_P2]) {
      const allPages = sections.flatMap((s) => s.pages);
      const leadsPage = allPages.find((p) => p.to === "/app/leads");
      expect(leadsPage?.end).toBe(true);
    }
    expect(pageFor("/app/contacts/content")?.page.to).toBe("/app/contacts/content");
    expect(pageFor("/app/contacts/invoices")?.page.to).toBe("/app/contacts");
    expect(pageFor("/app/leads/sequences")?.page.to).toBe("/app/leads/sequences");
  });

  it("returns 0% completionRate when totalResponses is 0 despite stale form.submitCount", async () => {
    const { app, deps } = await makeTestApp({ APP_URL: "http://localhost" });
    const client = new Client(app);
    const orgId = await signupAndGetOrgId(client, "owner@forms-qa.test", "Owner");
    const now = deps.now();
    const formId = newId("frm");

    await deps.db.insert(forms).values({
      id: formId,
      orgId,
      slug: `qa-${formId}`,
      name: "Zero Response Audit Form",
      fields: "[]",
      submitCount: 1, // stale legacy counter
      createdAt: now,
      updatedAt: now,
    });

    await deps.db.insert(formStatsTd7).values({
      formId,
      day: "2026-12-14",
      views: 5,
      starts: 3,
      completions: 0,
    });

    const telemetry = await buildFormTelemetryV3(deps, orgId, formId);
    expect(telemetry.totalResponses).toBe(0);
    expect(telemetry.dropOff.completions).toBe(0);
    expect(telemetry.dropOff.completionRate).toBe(0);
  });

  it("excludes ordinary mail contacts and counts contacted vs uncontacted qualified leads in getLeadStatsBySource", async () => {
    const { app, deps } = await makeTestApp({ APP_URL: "http://localhost" });
    const client = new Client(app);
    const orgId = await signupAndGetOrgId(client, "owner@crm-qa.test", "Owner");
    const now = deps.now();

    // Ordinary mail-synced directory contact (no leadSource/leadStatus) stays out of lead stats.
    await deps.db.insert(contacts).values({
      id: newId("cnt"),
      orgId,
      name: "Email Synced Contact",
      email: "synced@example.com",
      source: "mail",
      messageCount: 4,
      firstResponseAt: null,
      createdAt: now,
      updatedAt: now,
    });

    await deps.db.insert(contacts).values({
      id: newId("cnt"),
      orgId,
      name: "Contacted Lead",
      email: "contacted@example.com",
      source: "manual",
      leadSource: "multies_form",
      leadState: "CONTACTED",
      messageCount: 1,
      firstResponseAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await deps.db.insert(contacts).values({
      id: newId("cnt"),
      orgId,
      name: "Brand New Lead",
      phone: "+61412345678",
      phoneE164: "+61412345678",
      source: "manual",
      leadSource: "multies_form",
      leadState: "ASSIGNED",
      messageCount: 0,
      firstResponseAt: null,
      createdAt: now,
      updatedAt: now,
    });

    const stats = await getLeadStatsBySource(deps, orgId);
    expect(stats.reportCard.totalLeads).toBe(2);
    expect(stats.reportCard.contactedLeads).toBe(1);
    expect(stats.reportCard.uncontactedLeads).toBe(1);
  });
});
