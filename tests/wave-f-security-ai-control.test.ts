import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Client, makeTestApp } from "./helpers";
import { clearAuthCache } from "@/server/auth/guards";
import { adminMfaState } from "@/server/auth/admin-mfa";
import { publicContentBase, resolveUserContentUrl, userContentHostDecision } from "@/server/lib/user-content-origin";
import { siteUrl } from "@/server/services/sites";
import { centerUrl } from "@/server/services/help-center";
import { agents, agentTriggers, automations, flows, mailConnections, members, oauthClients, oauthGrants, users, webhookEndpoints } from "@/server/db/schema";
import { passkeysDes1 } from "@/server/db/schema-des1";

afterEach(() => clearAuthCache());

async function mcpFor(app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, key: string) {
  const fetchViaApp = ((url: string | URL, init?: RequestInit) =>
    app.request(new URL(url).pathname, {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), host: "localhost" },
    })) as typeof fetch;
  const mcp = new McpClient({ name: "wave-f-test", version: "1.0.0" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: fetchViaApp,
  }));
  return mcp;
}

const mcpText = (r: unknown) => (((r as { content?: { text: string }[] }).content)?.[0]?.text ?? "");

describe("MPLAT-55: granular scopes for share links, search, transcripts, meetings, and chat moderation", () => {
  it("enforces share:public, meetings:transcripts, calendar:host, chat:moderate and filters search_everything by scope", async () => {
    const ctx = await makeTestApp({ MAIL_ARCHIVE_R111: "off" });
    const owner = new Client(ctx.app);
    await owner.signup("owner@acme.io", "Owner One");

    // Seed workspace data via owner session.
    const doc = (await owner.post("/api/docs", { title: "Heron Launch Spec" })).body.doc as { id: string };
    const ch = (await owner.post("/api/chat/channels", { name: "general", isPrivate: false })).body.channel as { id: string };
    const msg = (await owner.post(`/api/chat/channels/${ch.id}/messages`, { body: "heron message from owner" })).body.message as { id: string };
    const proj = (await owner.post("/api/projects", { name: "Heron Project", key: "HRN" })).body.project as { id: string };
    await owner.post("/api/tasks", { title: "Heron follow up task", projectId: proj.id });
    const mtg = (await owner.post("/api/meetings", { title: "Heron Sync", startsAt: new Date(Date.now() + 3600_000).toISOString(), durationMin: 30 })).body.meeting as { id: string };

    // 1) docs:write alone cannot create share links; share:public can.
    const docsOnlyKey = (await owner.post("/api/developer/keys", { name: "DocsWrite", scope: ["docs:write"] })).body.secret as string;
    const shareDenied = await ctx.app.request("/api/v1/share-links", {
      method: "POST",
      headers: { host: "localhost", authorization: `Bearer ${docsOnlyKey}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "doc", targetId: doc.id }),
    });
    expect(shareDenied.status).toBe(403);
    expect((await shareDenied.json()).error.required).toBe("share:public");

    const docsMcp = await mcpFor(ctx.app, docsOnlyKey);
    const mcpShareDenied = await docsMcp.callTool({ name: "create_share_link", arguments: { kind: "doc", targetId: doc.id } });
    expect(mcpShareDenied.isError).toBe(true);
    expect(mcpText(mcpShareDenied)).toContain("share:public");

    const shareKey = (await owner.post("/api/developer/keys", { name: "SharePub", scope: ["share:public"] })).body.secret as string;
    const shareOk = await (await mcpFor(ctx.app, shareKey)).callTool({ name: "create_share_link", arguments: { kind: "doc", targetId: doc.id } });
    expect(shareOk.isError).toBeFalsy();

    // 2) calendar:read cannot read recordings/transcripts; calendar:write cannot delete meeting or admit lobby; specific scopes work.
    const calReadKey = (await owner.post("/api/developer/keys", { name: "CalRead", scope: ["calendar:read"] })).body.secret as string;
    const recDenied = await ctx.app.request(`/api/v1/meetings/${mtg.id}/recordings`, {
      headers: { host: "localhost", authorization: `Bearer ${calReadKey}` },
    });
    expect(recDenied.status).toBe(403);
    expect((await recDenied.json()).error.required).toBe("meetings:transcripts");

    const calWriteKey = (await owner.post("/api/developer/keys", { name: "CalWrite", scope: ["calendar:write"] })).body.secret as string;
    const calMcp = await mcpFor(ctx.app, calWriteKey);
    const delDenied = await calMcp.callTool({ name: "delete_meeting", arguments: { id: mtg.id } });
    expect(delDenied.isError).toBe(true);
    expect(mcpText(delDenied)).toContain("calendar:host");
    const lobbyDenied = await calMcp.callTool({ name: "meeting_lobby_decide", arguments: { meetingId: mtg.id, all: true, decision: "admit" } });
    expect(lobbyDenied.isError).toBe(true);
    expect(mcpText(lobbyDenied)).toContain("calendar:host");

    const hostKey = (await owner.post("/api/developer/keys", { name: "CalHost", scope: ["calendar:host", "meetings:transcripts"] })).body.secret as string;
    const recOk = await ctx.app.request(`/api/v1/meetings/${mtg.id}/recordings`, {
      headers: { host: "localhost", authorization: `Bearer ${hostKey}` },
    });
    expect(recOk.status).toBe(200);
    const delOk = await (await mcpFor(ctx.app, hostKey)).callTool({ name: "delete_meeting", arguments: { id: mtg.id } });
    expect(delOk.isError).toBeFalsy();

    // 3) chat:write cannot delete owner's chat message (key actor != session user), chat:moderate can.
    const chatWriteKey = (await owner.post("/api/developer/keys", { name: "ChatWrite", scope: ["chat:write"] })).body.secret as string;
    const adminUser = await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, "owner@acme.io")).get();
    // Simulate a second admin's key attempting moderation on owner's message via an agent member key? Actually an owner API key acts with apiKeyId and who = member(owner)!
    // Create a second admin user to test deleting another person's message without chat:moderate.
    const invite = (await owner.post("/api/team/invites", { email: "admin2@acme.io", role: "admin" })).body as { id: string };
    const admin2 = new Client(ctx.app);
    await admin2.signup("admin2@acme.io", "Admin Two");
    await admin2.post(`/api/invites/${invite.id}/accept`, {});
    await admin2.post("/api/workspaces/switch", { orgId: (await owner.get("/api/account/me")).body.organization.id });
    const admin2ChatKey = (await admin2.post("/api/developer/keys", { name: "Admin2ChatWrite", scope: ["chat:write"] })).body.secret as string;
    const delOtherDenied = await (await mcpFor(ctx.app, admin2ChatKey)).callTool({ name: "delete_chat_message", arguments: { messageId: msg.id } });
    expect(delOtherDenied.isError).toBe(true);
    expect(mcpText(delOtherDenied)).toContain("chat:moderate");

    const admin2ModKey = (await admin2.post("/api/developer/keys", { name: "Admin2ChatMod", scope: ["chat:moderate"] })).body.secret as string;
    const delOtherOk = await (await mcpFor(ctx.app, admin2ModKey)).callTool({ name: "delete_chat_message", arguments: { messageId: msg.id } });
    expect(delOtherOk.isError).toBeFalsy();
    void adminUser;
    void chatWriteKey;

    // 4) search_everything requires mail:read and only returns groups matching granted read scopes.
    const mailOnlyKey = (await owner.post("/api/developer/keys", { name: "MailOnly", scope: ["mail:read"] })).body.secret as string;
    const mailSearchRes = await ctx.app.request("/api/v1/search/everything?q=heron", {
      headers: { host: "localhost", authorization: `Bearer ${mailOnlyKey}` },
    });
    expect(mailSearchRes.status).toBe(200);
    const mailSearchBody = (await mailSearchRes.json()) as { groups: { type: string }[] };
    expect(mailSearchBody.groups.map((g) => g.type)).toEqual([]);

    const mcpMailSearch = await (await mcpFor(ctx.app, mailOnlyKey)).callTool({ name: "search_everything", arguments: { q: "heron" } });
    expect(mcpMailSearch.isError).toBeFalsy();
    const mcpMailParsed = JSON.parse(mcpText(mcpMailSearch)) as { groups: { type: string }[] };
    expect(mcpMailParsed.groups.map((g) => g.type)).toEqual([]);

    const mailTasksKey = (await owner.post("/api/developer/keys", { name: "MailTasks", scope: ["mail:read", "tasks:read"] })).body.secret as string;
    const searchRes = await ctx.app.request("/api/v1/search/everything?q=heron", {
      headers: { host: "localhost", authorization: `Bearer ${mailTasksKey}` },
    });
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as { groups: { type: string }[] };
    expect(searchBody.groups.map((g) => g.type)).toEqual(["tasks"]);

    const mcpSearch = await (await mcpFor(ctx.app, mailTasksKey)).callTool({ name: "search_everything", arguments: { q: "heron" } });
    expect(mcpSearch.isError).toBeFalsy();
    const mcpParsed = JSON.parse(mcpText(mcpSearch)) as { groups: { type: string }[] };
    expect(mcpParsed.groups.map((g) => g.type)).toEqual(["tasks"]);

    const tasksOnlyKey = (await owner.post("/api/developer/keys", { name: "TasksOnly", scope: ["tasks:read"] })).body.secret as string;
    const tasksOnlyDenied = await (await mcpFor(ctx.app, tasksOnlyKey)).callTool({ name: "search_everything", arguments: { q: "heron" } });
    expect(tasksOnlyDenied.isError).toBe(true);
    expect(mcpText(tasksOnlyDenied)).toContain("insufficient_scope");
  });
});

describe("MPLAT-23: owner and admin 2FA or passkey requirement with 7-day grace period", () => {
  it("calculates grace period cleanly for owners, admins, members, and demos", () => {
    const t0 = new Date("2026-11-30T00:00:00.000Z");
    const day3 = new Date("2026-12-03T00:00:00.000Z");
    const day8 = new Date("2026-12-08T00:00:00.000Z");

    expect(adminMfaState({ role: "owner", isDemo: false, impersonating: false, twoFactorEnabled: false, hasPasskey: false, memberCreatedAt: t0, now: day3, required: true, rolloutAt: t0 })).toMatchObject({
      enforced: true, satisfied: false, blocked: false, daysLeft: 4,
    });
    expect(adminMfaState({ role: "owner", isDemo: false, impersonating: false, twoFactorEnabled: false, hasPasskey: false, memberCreatedAt: t0, now: day8, required: true, rolloutAt: t0 })).toMatchObject({
      enforced: true, satisfied: false, blocked: true, daysLeft: 0,
    });
    expect(adminMfaState({ role: "owner", isDemo: false, impersonating: false, twoFactorEnabled: false, hasPasskey: true, memberCreatedAt: t0, now: day8, required: true, rolloutAt: t0 }).blocked).toBe(false);
    expect(adminMfaState({ role: "member", isDemo: false, impersonating: false, twoFactorEnabled: false, hasPasskey: false, memberCreatedAt: t0, now: day8, required: true, rolloutAt: t0 }).enforced).toBe(false);
    expect(adminMfaState({ role: "owner", isDemo: true, impersonating: false, twoFactorEnabled: false, hasPasskey: false, memberCreatedAt: t0, now: day8, required: true, rolloutAt: t0 }).enforced).toBe(false);
  });

  it("blocks owner API access after 7 days without 2FA/passkey, while allowing /api/account and unblocking once passkey is added", async () => {
    const start = new Date();
    let now = new Date(start);
    const ctx = await makeTestApp({ ADMIN_MFA_REQUIRED: "on", ADMIN_MFA_ROLLOUT_AT: start.toISOString() });
    ctx.deps.now = () => new Date(now);

    const owner = new Client(ctx.app);
    await owner.signup("mfaowner@acme.io", "MFA Owner");

    // Within 7-day grace window: allowed, and /me reports mfa.graceEndsAt.
    const meWithin = await owner.get("/api/account/me");
    expect(meWithin.status).toBe(200);
    expect(meWithin.body.mfa.blocked).toBe(false);
    expect(meWithin.body.mfa.graceEndsAt).toBeTruthy();
    expect((await owner.get("/api/tasks")).status).toBe(200);

    // Advance past 7 days: /api/tasks blocked with 403 mfa_required; /api/account/me still allowed.
    now = new Date(start.getTime() + 8 * 86_400_000);
    clearAuthCache();
    const blockedTasks = await owner.get("/api/tasks");
    expect(blockedTasks.status).toBe(403);
    expect(blockedTasks.body.error.code).toBe("mfa_required");

    const meBlocked = await owner.get("/api/account/me");
    expect(meBlocked.status).toBe(200);
    expect(meBlocked.body.mfa.blocked).toBe(true);

    // Register a passkey for owner: immediately unblocked.
    await ctx.db.insert(passkeysDes1).values({
      id: "pk_1",
      userId: meBlocked.body.user.id,
      name: "Touch ID",
      credentialId: "cred_1",
      publicKey: "pk_pub",
      counter: 0,
      createdAt: now,
    });
    clearAuthCache();
    expect((await owner.get("/api/tasks")).status).toBe(200);
  });
});

describe("MPLAT-32: unified AI and automation control center + list_integrations", () => {
  it("lists, toggles, pause-alls items across AI/automation categories and enriches MCP list_integrations", async () => {
    const ctx = await makeTestApp();
    const owner = new Client(ctx.app);
    await owner.signup("ctrl@acme.io", "Ctrl Owner");
    const me = (await owner.get("/api/account/me")).body;
    const orgId = me.organization.id as string;
    const userId = me.user.id as string;

    // Verify domain so agent inbox creation succeeds cleanly.
    const domainId = (await owner.post("/api/domains", { name: "acme.io" })).body.domain.id as string;
    const domRes = (await owner.get(`/api/domains/${domainId}`)).body.domain as { records: { id: string; fqdn: string; value?: string; values?: { value: string; priority: number }[] }[] };
    for (const r of domRes.records) {
      if (r.id === "mx" && r.values) ctx.dns.records.mx = { ...ctx.dns.records.mx, [r.fqdn]: r.values.map((v) => ({ exchange: v.value, priority: v.priority })) };
      else if (r.value) ctx.dns.records.txt = { ...ctx.dns.records.txt, [r.fqdn]: [r.value] };
    }
    await owner.post(`/api/domains/${domainId}/verify`, {});

    // Seed agent inbox, agent member, flow, rule, trigger, webhook, mail connection, and OAuth app grant.
    const ag = (await owner.post("/api/agents", { name: "Support Bot", approvalMode: "always" })).body.agent as { id: string };
    const agMember = (await owner.post("/api/team/agents", { name: "Worker Agent", scope: "read" })).body.member as { userId: string };
    await ctx.db.insert(flows).values({
      id: "flw_1", orgId, name: "Triage Incoming", triggerKind: "manual", graph: "{}", enabled: true, createdByType: "member", createdById: userId, createdAt: new Date(), updatedAt: new Date(),
    });
    await ctx.db.insert(automations).values({
      id: "aut_1", orgId, name: "Auto Notify", trigger: "task_created", action: "notify", enabled: true, createdByType: "member", createdById: userId, createdAt: new Date(), updatedAt: new Date(),
    });
    await ctx.db.insert(agentTriggers).values({
      id: "trg_1", orgId, agentUserId: agMember.userId, name: "Morning Sweep", kind: "schedule", enabled: true, timezone: "UTC", createdByUserId: userId, createdAt: new Date(), updatedAt: new Date(),
    });
    await ctx.db.insert(webhookEndpoints).values({
      id: "wh_1", orgId, url: "https://example.com/hook", description: "CRM Hook", events: "[\"task.created\"]", secretEnc: "enc", enabled: true, createdAt: new Date(),
    });
    await ctx.db.insert(mailConnections).values({
      id: "mc_1", orgId, mailboxId: ag.id ? (await ctx.db.select({ mb: agents.mailboxId }).from(agents).where(eq(agents.id, ag.id)).get())!.mb : "",
      provider: "gmail", email: "team@gmail.com", username: "team@gmail.com", imapHost: "imap.gmail.com", imapPort: 993, imapSecurity: "tls",
      smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecurity: "tls", secretEnc: "enc", status: "active", createdAt: new Date(),
    });
    await ctx.db.insert(oauthClients).values({ id: "mcpc_1", name: "Claude Desktop", redirectUris: "[\"https://claude.ai/cb\"]", createdAt: new Date() });
    await ctx.db.insert(oauthGrants).values({
      id: "mcpg_1", clientId: "mcpc_1", orgId, userId, scope: "full", redirectUri: "https://claude.ai/cb", codeUsedAt: new Date(), refreshExpiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(),
    });

    const listRes = await owner.get("/api/ai-control");
    expect(listRes.status).toBe(200);
    const kinds = new Set((listRes.body.items as { kind: string }[]).map((i) => i.kind));
    expect(kinds.has("agent")).toBe(true);
    expect(kinds.has("agent_member")).toBe(true);
    expect(kinds.has("flow")).toBe(true);
    expect(kinds.has("rule")).toBe(true);
    expect(kinds.has("trigger")).toBe(true);
    expect(kinds.has("webhook")).toBe(true);
    expect(kinds.has("oauth_app")).toBe(true);
    expect(kinds.has("api_key")).toBe(true);

    const tog = await owner.post("/api/ai-control/toggle", { kind: "flow", id: "flw_1", active: false });
    expect(tog.status).toBe(200);
    expect((await ctx.db.select({ enabled: flows.enabled }).from(flows).where(eq(flows.id, "flw_1")).get())?.enabled).toBe(false);

    const pauseAll = await owner.post("/api/ai-control/pause-all", {});
    expect(pauseAll.status).toBe(200);
    expect(pauseAll.body.paused.total).toBeGreaterThanOrEqual(5);
    const afterPause = await owner.get("/api/ai-control");
    for (const item of afterPause.body.items as { pauseMode: string; active: boolean }[]) {
      if (item.pauseMode === "toggle") expect(item.active).toBe(false);
    }

    // MCP list_integrations reports connectedMailAccounts and connectedApps cleanly.
    const adminKey = (await owner.post("/api/developer/keys", { name: "McpAll", scope: "full" })).body.secret as string;
    const integrations = await (await mcpFor(ctx.app, adminKey)).callTool({ name: "list_integrations", arguments: {} });
    expect(integrations.isError).toBeFalsy();
    const parsedInt = JSON.parse(mcpText(integrations)) as { connectedMailAccounts: { email: string }[]; connectedApps: { client: string }[]; summary: { total: number } };
    expect(parsedInt.connectedMailAccounts.map((m) => m.email)).toContain("team@gmail.com");
    expect(parsedInt.connectedApps.map((a) => a.client)).toContain("Claude Desktop");
    expect(parsedInt.summary.total).toBeGreaterThanOrEqual(2);
    void members;
  });
});

describe("MPLAT-61: separate user content origin isolation and URL builders", () => {
  it("routes requests strictly between app host and USER_CONTENT_URL host", () => {
    const cfg = { appUrl: "https://multies.si", userContentUrl: "https://sites.multies.example" };
    expect(publicContentBase(cfg)).toBe("https://sites.multies.example");
    expect(userContentHostDecision(new URL("https://multies.si/site/acme"), "GET", cfg)).toEqual({
      action: "redirect",
      location: "https://sites.multies.example/site/acme",
    });
    expect(userContentHostDecision(new URL("https://multies.si/help/acme/a/1"), "GET", cfg)).toEqual({
      action: "redirect",
      location: "https://sites.multies.example/help/acme/a/1",
    });
    expect(userContentHostDecision(new URL("https://multies.si/book/ada?tz=UTC"), "GET", cfg)).toEqual({
      action: "redirect",
      location: "https://sites.multies.example/book/ada?tz=UTC",
    });
    expect(userContentHostDecision(new URL("https://sites.multies.example/site/acme"), "GET", cfg)).toEqual({
      action: "serve_user_content",
    });
    expect(userContentHostDecision(new URL("https://sites.multies.example/app/inbox"), "GET", cfg)).toEqual({
      action: "block_404",
    });
    expect(userContentHostDecision(new URL("https://sites.multies.example/api/mail"), "GET", cfg)).toEqual({
      action: "block_404",
    });
  });

  it("uses USER_CONTENT_URL when generating site, help-center, and scheduling URLs", async () => {
    const ctx = await makeTestApp({ APP_URL: "https://multies.si", USER_CONTENT_URL: "https://sites.multies.example", SCHEDULING_ENABLED: "true" });
    expect(siteUrl(ctx.deps, "acme")).toBe("https://sites.multies.example/site/acme");
    expect(centerUrl(ctx.deps, "acme")).toBe("https://sites.multies.example/help/acme");

    const owner = new Client(ctx.app);
    await owner.signup("uc@acme.io", "UC Owner");
    const pageRes = await owner.put("/api/scheduling/page", { slug: "uc-meet", title: "Book UC" });
    expect(pageRes.status).toBe(200);
    expect(pageRes.body.page.url).toBe("https://sites.multies.example/book/uc-meet");
  });

  it("derives dedicated user-content host from FEATURES=USER_CONTENT_ORIGIN when explicit USER_CONTENT_URL is unset", async () => {
    expect(resolveUserContentUrl("https://multies.si", undefined, "VIDEO_REC_VID2,USER_CONTENT_ORIGIN")).toBe("https://sites.multies.si");
    expect(resolveUserContentUrl("https://preview.multies.si", null, "USER_CONTENT_ORIGIN")).toBe("https://sites.preview.multies.si");
    expect(resolveUserContentUrl("http://localhost:5173", null, "USER_CONTENT_ORIGIN")).toBeNull();
    expect(resolveUserContentUrl("https://multies.si", "https://custom.example", "USER_CONTENT_ORIGIN")).toBe("https://custom.example");

    const ctx = await makeTestApp({ APP_URL: "https://multies.si", FEATURES: "USER_CONTENT_ORIGIN" });
    const c = new Client(ctx.app);
    await c.signup("uc-features@acme.io", "UC Features Owner");
    const cfgRes = await c.get("/api/config");
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.userContentOrigin).toBe("https://sites.multies.si");
    expect(siteUrl(ctx.deps, "acme")).toBe("https://sites.multies.si/site/acme");
  });
});
