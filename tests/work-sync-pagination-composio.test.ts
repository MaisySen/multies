/**
 * Wave 4 + Wave 7 Work Sync (pagination, Composio OAuth bridge, /discover, /test, re-sync notes, scheduled cron)
 * & Xero (/xero/test, multi-tenant /xero/tenant, canonical callback) tests.
 */
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { mockComposioFetch, newMockState } from "@/server/services/integrations/mock";
import { tasks } from "@/server/db/schema";
import { runDueWorkSyncs } from "@/server/services/work-sync";

const ENV = {
  APP_URL: "http://localhost:8787",
  COMPOSIO_API_KEY: "cp_test_key",
  COMPOSIO_BASE_URL: "https://composio.mock",
  XERO_CLIENT_ID: "xero_cid",
  XERO_CLIENT_SECRET: "xero_csec",
};

describe("Wave 7 Work Sync pagination, Composio OAuth bridge, schedule & Xero", () => {
  it("connects ClickUp & Notion via Composio OAuth bridge, discovers sources, tests connections, and syncs tasks", async () => {
    const state = newMockState();
    const ctx = await makeTestApp(ENV, { fetch: mockComposioFetch(fetch, state) });
    const owner = new Client(ctx.app);
    await owner.signup("syncoauth@acme.io", "Owner");

    // Connect ClickUp via Composio OAuth
    const cuStart = await owner.post("/api/apps/connect", { app: "clickup" });
    const cuAcctId = new URL(cuStart.body.redirectUrl as string).searchParams.get("connected_account_id")!;
    await owner.post(`/api/apps/accounts/${cuAcctId}/confirm`, {});

    // Discover ClickUp lists via OAuth bridge (no manual PAT required)
    const disc = await owner.post("/api/work-sync/discover", { provider: "clickup", composioAccountId: cuAcctId });
    expect(disc.status).toBe(200);
    expect(disc.body.sources).toContainEqual(expect.objectContaining({ id: "cu_list_1", name: "Backlog" }));

    // Create Work Sync linked to Composio OAuth with 60m schedule
    const created = await owner.post("/api/work-sync", {
      provider: "clickup",
      name: "Backlog Sync",
      sourceId: "cu_list_1",
      composioAccountId: cuAcctId,
      syncIntervalMinutes: 60,
    });
    expect(created.status).toBe(201);
    expect(created.body.connection).toMatchObject({
      composioAccountId: cuAcctId,
      syncIntervalMinutes: 60,
      tokenHint: "oauth",
    });
    const connId = created.body.connection.id as string;

    // Test connection
    const testRes = await owner.post(`/api/work-sync/${connId}/test`, {});
    expect(testRes.status).toBe(200);
    expect(testRes.body).toMatchObject({ ok: true, provider: "clickup", count: 1 });

    // Run due scheduled sync via cron helper
    const due = await runDueWorkSyncs(ctx.deps);
    expect(due.ran).toBe(1);
    const syncedTasks = await ctx.db.select().from(tasks).all();
    expect(syncedTasks.some((t) => t.title === "Fix Composio OAuth")).toBe(true);

    // Running immediately again does not re-sync until interval elapses
    const notDue = await runDueWorkSyncs(ctx.deps);
    expect(notDue.ran).toBe(0);

    // Connect Notion via Composio OAuth & discover DBs
    const ntStart = await owner.post("/api/apps/connect", { app: "notion" });
    const ntAcctId = new URL(ntStart.body.redirectUrl as string).searchParams.get("connected_account_id")!;
    await owner.post(`/api/apps/accounts/${ntAcctId}/confirm`, {});
    const ntDisc = await owner.post("/api/work-sync/discover", { provider: "notion", composioAccountId: ntAcctId });
    expect(ntDisc.status).toBe(200);
    expect(ntDisc.body.sources).toContainEqual(expect.objectContaining({ name: "Multies Hub" }));
  });

  it("paginates ClickUp (last_page) and Notion (start_cursor) and updates notes on re-sync", async () => {
    let cuPhase = 1;
    const customFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://api.clickup.com/api/v2/list/901400/task")) {
        const page = new URL(url).searchParams.get("page");
        if (page === "0") {
          return new Response(
            JSON.stringify({
              tasks: [
                {
                  id: "cu_p1",
                  name: "Task Page 1",
                  description: cuPhase === 1 ? "Initial note" : "Updated note",
                  status: { status: "to do", type: "open" },
                  priority: { priority: "normal" },
                },
              ],
              last_page: false,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (page === "1") {
          return new Response(
            JSON.stringify({
              tasks: [
                {
                  id: "cu_p2",
                  name: "Task Page 2",
                  description: "Second page item",
                  status: { status: "in progress", type: "custom" },
                  priority: { priority: "high" },
                },
              ],
              last_page: true,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
      }
      if (url === "https://api.notion.com/v1/databases/db_paged/query") {
        const reqBody = JSON.parse(String(init?.body ?? "{}")) as { start_cursor?: string };
        if (!reqBody.start_cursor) {
          return new Response(
            JSON.stringify({
              results: [{ id: "np_1", properties: { Name: { type: "title", title: [{ plain_text: "Notion Page 1" }] } } }],
              has_more: true,
              next_cursor: "cur_2",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (reqBody.start_cursor === "cur_2") {
          return new Response(
            JSON.stringify({
              results: [{ id: "np_2", properties: { Name: { type: "title", title: [{ plain_text: "Notion Page 2" }] } } }],
              has_more: false,
              next_cursor: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
      }
      return fetch(input, init);
    };

    const ctx = await makeTestApp(ENV, { fetch: customFetch as typeof fetch });
    const owner = new Client(ctx.app);
    await owner.signup("paged@acme.io", "Owner");

    const cu = await owner.post("/api/work-sync", {
      provider: "clickup",
      name: "Paged ClickUp",
      sourceId: "901400",
      token: "cu_pat_token_12345",
    });
    const cuId = cu.body.connection.id as string;
    const s1 = await owner.post(`/api/work-sync/${cuId}/sync`, {});
    expect(s1.body.summary).toMatchObject({ fetched: 2, created: 2, updated: 0, skipped: 0 });

    // Re-sync with notes changed on cu_p1
    cuPhase = 2;
    const s2 = await owner.post(`/api/work-sync/${cuId}/sync`, {});
    expect(s2.body.summary).toMatchObject({ fetched: 2, created: 0, updated: 1, skipped: 1 });
    const updatedRow = (await ctx.db.select().from(tasks).where(eq(tasks.title, "Task Page 1")).get())!;
    expect(updatedRow.notes).toBe("Updated note");

    // Notion cursor pagination
    const nt = await owner.post("/api/work-sync", {
      provider: "notion",
      name: "Paged Notion",
      sourceId: "db_paged",
      token: "nt_pat_token_12345",
    });
    const ns = await owner.post(`/api/work-sync/${nt.body.connection.id}/sync`, {});
    expect(ns.body.summary).toMatchObject({ fetched: 2, created: 2, updated: 0, skipped: 0 });
  });

  it("supports Xero multi-tenant connect, /xero/test, and /xero/tenant switcher", async () => {
    const xeroFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://identity.xero.com/connect/token") {
        return Response.json({ access_token: "xero_tok_1", refresh_token: "xero_ref_1", expires_in: 1800 });
      }
      if (url === "https://api.xero.com/connections") {
        return Response.json([
          { tenantId: "ten_1", tenantName: "Fintex AU Pty Ltd", tenantType: "ORGANISATION" },
          { tenantId: "ten_2", tenantName: "Multies NZ Ltd", tenantType: "ORGANISATION" },
        ]);
      }
      if (url === "https://api.xero.com/api.xro/2.0/Organisation") {
        const tid = new Headers(init?.headers).get("xero-tenant-id");
        return Response.json({ Organisations: [{ Name: tid === "ten_2" ? "Multies NZ Ltd" : "Fintex AU Pty Ltd" }] });
      }
      return fetch(input, init);
    };

    const ctx = await makeTestApp(ENV, { fetch: xeroFetch as typeof fetch });
    const owner = new Client(ctx.app);
    await owner.signup("xero@acme.io", "Owner");

    // Start connect -> canonical APP_URL redirect_uri
    const startRes = await ctx.app.request("/api/integrations/xero/connect", {
      headers: { cookie: owner.cookie, host: "localhost" },
    });
    expect(startRes.status).toBe(302);
    const loc = new URL(startRes.headers.get("location")!);
    expect(loc.searchParams.get("redirect_uri")).toBe("http://localhost:8787/api/integrations/xero/callback");
    const stateVal = loc.searchParams.get("state")!;
    const xeroCookie = /mymail_xero_state=([^;]+)/.exec(startRes.headers.get("set-cookie") ?? "")![1]!;

    // Callback stores both tenants
    const cbRes = await ctx.app.request(`/api/integrations/xero/callback?code=xc1&state=${encodeURIComponent(stateVal)}`, {
      headers: { cookie: `${owner.cookie}; mymail_xero_state=${xeroCookie}`, host: "localhost" },
    });
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/app/settings/general?xero=connected");

    const st = await owner.get("/api/integrations");
    expect(st.body.xero).toMatchObject({
      configured: true,
      connected: true,
      tenantId: "ten_1",
      tenantName: "Fintex AU Pty Ltd",
    });
    expect(st.body.xero.tenants).toHaveLength(2);

    // Switch tenant & test connection
    const sw = await owner.post("/api/integrations/xero/tenant", { tenantId: "ten_2" });
    expect(sw.status).toBe(200);
    expect(sw.body.tenantName).toBe("Multies NZ Ltd");

    const testRes = await owner.post("/api/integrations/xero/test", {});
    expect(testRes.status).toBe(200);
    expect(testRes.body).toMatchObject({ ok: true, tenantName: "Multies NZ Ltd" });
  });
});
