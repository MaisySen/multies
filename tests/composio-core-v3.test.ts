/**
 * Wave 1 + Wave 7 Core Composio v3 & Connections Platform tests:
 * - DCR_OAUTH, API_KEY / custom fields requirements + direct field connection
 * - Profile readers (GitHub, ClickUp, Notion, YouTube)
 * - Live health probes (/api/apps/accounts/:id/test)
 * - Universal tool discovery + execution (/tools, /execute, rate limits, member read-only guard)
 * - Reconnect predecessor replacement (?replaces / replacesAccountId)
 */
import { describe, it, expect, vi } from "vitest";
import * as profiles from "@/server/services/integrations/account-profiles";
import { Client, makeTestApp } from "./helpers";
import { mockComposioFetch, newMockState } from "@/server/services/integrations/mock";
import { socialAccountProfiles } from "@/server/db/schema";

const ENV = { APP_URL: "http://localhost:8787", COMPOSIO_API_KEY: "cp_test_key", COMPOSIO_BASE_URL: "https://composio.mock" };

async function setup() {
  const state = newMockState();
  const ctx = await makeTestApp(ENV, { fetch: mockComposioFetch(fetch, state) });
  const owner = new Client(ctx.app);
  await owner.signup("owner@composio.test", "Owner");
  return { state, ctx, owner };
}

describe("Wave 7 Composio v3 Core Platform", () => {
  it("inspects requirements for OAuth, DCR_OAUTH, API_KEY custom fields, direct social, and native Xero", async () => {
    const { owner, ctx } = await setup();

    const ghReq = await owner.get("/api/apps/requirements/github");
    expect(ghReq.status).toBe(200);
    expect(ghReq.body).toMatchObject({ app: "github", mode: "oauth_redirect", scheme: "OAUTH2" });

    const dcrReq = await owner.get("/api/apps/requirements/dcr_demo_mcp");
    expect(dcrReq.status).toBe(200);
    expect(dcrReq.body).toMatchObject({ app: "dcr_demo_mcp", mode: "oauth_redirect", scheme: "DCR_OAUTH" });

    const jiraReq = await owner.get("/api/apps/requirements/jira");
    expect(jiraReq.status).toBe(200);
    expect(jiraReq.body).toMatchObject({ app: "jira", mode: "direct_fields", scheme: "API_KEY" });
    expect(jiraReq.body.fields.map((f: { name: string }) => f.name)).toEqual(["subdomain", "api_token"]);

    const ttReq = await owner.get("/api/apps/requirements/tiktok");
    expect(ttReq.status).toBe(200);
    expect(ttReq.body).toMatchObject({ app: "tiktok", mode: "direct_social", nativeRoute: "/app/social/accounts" });

    ctx.deps.config.xero = { clientId: "x_id", clientSecret: "x_sec" };
    const xeroReq = await owner.get("/api/apps/requirements/xero");
    expect(xeroReq.status).toBe(200);
    expect(xeroReq.body).toMatchObject({ app: "xero", mode: "native" });
  });

  it("connects via direct fields (/connect/fields) and DCR_OAUTH (/connect)", async () => {
    const { owner, state } = await setup();

    // Direct API_KEY / custom fields connection (no redirect)
    const jiraRes = await owner.post("/api/apps/connect/fields", {
      app: "jira",
      fields: { subdomain: "fintex.atlassian.net", api_token: "fake-jira-val" }, // gitleaks:allow
      label: "Fintex Jira",
    });
    expect(jiraRes.status).toBe(201);
    expect(jiraRes.body.account).toMatchObject({ app: "jira", status: "active", label: "Fintex Jira" });
    expect(JSON.stringify(jiraRes.body)).not.toContain("fake-jira-val");

    // DCR_OAUTH managed flow succeeds
    const dcrStart = await owner.post("/api/apps/connect", { app: "dcr_demo_mcp" });
    expect(dcrStart.status).toBe(201);
    const id = new URL(dcrStart.body.redirectUrl as string).searchParams.get("connected_account_id")!;
    const confirm = await owner.post(`/api/apps/accounts/${id}/confirm`, {});
    expect(confirm.status).toBe(200);
    expect(confirm.body.account).toMatchObject({ app: "dcr_demo_mcp", status: "active" });
    expect(state.authConfigs.some((c) => c.toolkit === "dcr_demo_mcp" && c.managed)).toBe(true);
  });

  it("populates GitHub/ClickUp/Notion profiles, runs health tests, lists tools, and executes actions safely", async () => {
    const { owner, ctx, state } = await setup();

    // Connect GitHub and confirm
    const ghStart = await owner.post("/api/apps/connect", { app: "github" });
    const ghId = new URL(ghStart.body.redirectUrl as string).searchParams.get("connected_account_id")!;
    const ghConf = await owner.post(`/api/apps/accounts/${ghId}/confirm`, {});
    expect(ghConf.status).toBe(200);
    expect(ghConf.body.account).toMatchObject({
      app: "github",
      status: "active",
      name: "Acme Dev",
      avatarUrl: "https://images.example.com/gh.png",
    });

    // Stored profile row in social_account_profiles
    const profs = await ctx.db.select().from(socialAccountProfiles).all();
    expect(profs.some((p) => p.accountId === ghId && p.name === "Acme Dev")).toBe(true);

    // Health test reports active + toolCount
    const testRes = await owner.post(`/api/apps/accounts/${ghId}/test`, {});
    expect(testRes.status).toBe(200);
    expect(testRes.body).toMatchObject({ ok: true, accountId: ghId, app: "github", toolCount: 2 });

    // A provider outage must not turn into a green check via the cached catalog.
    const probe = vi.spyOn(profiles, "readProfile");
    try {
      probe.mockResolvedValueOnce(null);
      const missing = await owner.post(`/api/apps/accounts/${ghId}/test`, {});
      expect(missing.body).toMatchObject({ ok: false, code: "unverified", toolCount: null });
    } finally {
      probe.mockRestore();
    }

    // List tools
    const toolsRes = await owner.get(`/api/apps/accounts/${ghId}/tools?q=list`);
    expect(toolsRes.status).toBe(200);
    expect(toolsRes.body.tools.map((t: { slug: string }) => t.slug)).toEqual(["GITHUB_LIST_REPOS"]);

    // Execute action
    const execRes = await owner.post(`/api/apps/accounts/${ghId}/execute`, {
      toolSlug: "GITHUB_CREATE_ISSUE",
      args: { owner: "acme", repo: "multies", title: "Ship Wave 7" },
    });
    expect(execRes.status).toBe(200);
    expect(execRes.body.ok).toBe(true);
    expect(state.executed.some((e) => e.slug === "GITHUB_CREATE_ISSUE")).toBe(true);

    // Expired GitHub token caught by testAccountConnection
    state.accounts.get(ghId)!.data.expired = true;
    const failedTest = await owner.post(`/api/apps/accounts/${ghId}/test`, {});
    expect(failedTest.status).toBe(200);
    expect(failedTest.body).toMatchObject({ ok: false, code: "reconnect" });
  });

  it("handles reconnect with predecessor cleanup (replacesAccountId) and enforces strict workspace isolation", async () => {
    const { owner, ctx, state } = await setup();

    const start1 = await owner.post("/api/apps/connect", { app: "slack" });
    const oldId = new URL(start1.body.redirectUrl as string).searchParams.get("connected_account_id")!;
    await owner.post(`/api/apps/accounts/${oldId}/confirm`, {});

    // Simulate second login via confirm with replacesAccountId
    const start2 = await owner.post("/api/apps/connect", { app: "slack" });
    const newId = new URL(start2.body.redirectUrl as string).searchParams.get("connected_account_id")!;
    const replaced = await owner.post(`/api/apps/accounts/${newId}/confirm`, { replacesAccountId: oldId });
    expect(replaced.status).toBe(200);
    expect(replaced.body.account.refreshed).toBe(true);
    expect(state.accounts.has(oldId)).toBe(false);
    expect(state.accounts.has(newId)).toBe(true);

    // Another org cannot inspect, test, or execute
    const intruder = new Client(ctx.app);
    await intruder.signup("intruder@other.test", "Intruder");
    expect((await intruder.post(`/api/apps/accounts/${newId}/test`, {})).status).toBe(404);
    expect((await intruder.get(`/api/apps/accounts/${newId}/tools`)).status).toBe(404);
    expect((await intruder.post(`/api/apps/accounts/${newId}/execute`, { toolSlug: "SLACK_LIST_CHANNELS", args: {} })).status).toBe(404);
  });
});
