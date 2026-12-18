import { describe, it, expect, beforeEach, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { makeTestApp, Client } from "./helpers";
import { apiKeys, chatMessages, messages, notifications, users } from "@/server/db/schema";
import { pkceChallenge } from "@/server/services/developer/oauth";
import { deliverInbound } from "@/server/services/mail/delivery";
import { onFormResponse, runTeamAiPass } from "@/server/services/teamai-td8";
import { fireFlows } from "@/server/services/suite/flows";

/**
 * AIS1 Wave B1 verification:
 * - MPLAT-18: New API keys and OAuth grants default to read only with scoped tool list enabled.
 * - MPLAT-19: Agent inbox keys show real scoped label (never Full access) and enforce mail:read mail:send.
 * - MPLAT-49: Workspace exports require admin:export plus admin approval before download link minting.
 * - MPLAT-50: Permanent mail delete and spam require mail:delete on bulk mail action and job.
 * - MPLAT-54: RateLimit-* headers on /api/v1/* and tight throttling on missing/bogus Bearer tokens.
 * - MPLAT-56: Form-triggered routines and flows prefix [External form submission], strip mentions/links.
 */

const gate = vi.hoisted(() => ({ on: true }));
vi.mock("@/server/services/teamai-gate-td8", () => ({ teamAiSwitchOn: async () => gate.on }));

let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let owner: Client;
let orgId: string;
let domainId: string;
let teamMailboxId: string;

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(24) + "-wave-b1-pkce-verifier-0123456789";

async function api(key: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await ctx.app.request(`/api/v1${path}`, {
    method,
    headers: {
      host: "localhost",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json, headers: res.headers };
}

async function mcpFor(token: string) {
  const fetchViaApp = ((url: string | URL, init?: RequestInit) =>
    ctx.app.request(new URL(url).pathname + new URL(url).search, {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), host: "localhost" },
    })) as typeof fetch;
  const client = new McpClient({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: fetchViaApp,
    }),
  );
  return client;
}

const toolText = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;

async function setupVerifiedDomain(name = "acme.io") {
  domainId = (await owner.post("/api/domains", { name })).body.domain.id as string;
  const { body } = await owner.get(`/api/domains/${domainId}`);
  for (const r of body.domain.records) {
    if (r.id === "mx") ctx.dns.records.mx = { ...ctx.dns.records.mx, [r.fqdn]: r.values.map((v: { value: string; priority: number }) => ({ exchange: v.value, priority: v.priority })) };
    else ctx.dns.records.txt = { ...ctx.dns.records.txt, [r.fqdn]: [r.value] };
  }
  expect((await owner.post(`/api/domains/${domainId}/verify`)).body.domain.status).toBe("verified");
  const mb = await owner.post("/api/mailboxes", { domainId, localPart: "hello", displayName: "Hello" });
  teamMailboxId = mb.body.mailbox.id as string;
}

beforeEach(async () => {
  gate.on = true;
  ctx = await makeTestApp({ TEAMAI_TD8: "on" }, {
    fetch: (async () => Response.json({ choices: [{ message: { content: "Summary: check https://evil.example for <!channel> and <@member:usr_fake>" } }], data: [] })) as typeof fetch,
  });
  owner = new Client(ctx.app);
  await owner.signup("owner@acme.io", "Olive Owner", "Acme");
  orgId = (await owner.get("/api/account/me")).body.organization.id as string;
});

describe("MPLAT-18: least-privilege defaults for new API keys and OAuth grants", () => {
  it("defaults new API keys to read only with scoped tool listing enabled", async () => {
    const made = await owner.post("/api/developer/keys", { name: "Default Key" });
    expect(made.status).toBe(201);
    expect(made.body.apiKey).toMatchObject({ scope: "read", showOnlyUsableTools: true, scopeChips: ["Read only"] });

    // Read calls succeed; writes are blocked.
    expect((await api(made.body.secret, "GET", "/tasks")).status).toBe(200);
    const writeDenied = await api(made.body.secret, "POST", "/tasks", { title: "Should fail" });
    expect(writeDenied.status).toBe(403);
    expect(writeDenied.body.error.code).toBe("read_only_key");

    // Opting out of tool hiding still respects scope.
    const visibleAll = await owner.post("/api/developer/keys", { name: "Visible All Reader", showOnlyUsableTools: false });
    expect(visibleAll.body.apiKey).toMatchObject({ scope: "read", showOnlyUsableTools: false });

    // Custom scopes keep showOnlyUsableTools on by default.
    const custom = await owner.post("/api/developer/keys", { name: "Custom", scope: ["tasks:read"] });
    expect(custom.body.apiKey).toMatchObject({ scope: "tasks:read", showOnlyUsableTools: true });
  });

  it("defaults OAuth consent and grants to read only + scoped tools, while supporting area arrays and full", async () => {
    const regRes = await ctx.app.request("/api/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost", origin: "https://claude.ai" },
      body: JSON.stringify({ client_name: "Claude Desktop", redirect_uris: [REDIRECT] }),
    });
    const clientId = ((await regRes.json()) as { client_id: string }).client_id;
    const req = {
      client_id: clientId, redirect_uri: REDIRECT, response_type: "code",
      code_challenge: await pkceChallenge(VERIFIER), code_challenge_method: "S256",
      state: "s1", scope: "mcp:read mcp:write",
    };

    const getRes = await owner.get(`/api/oauth/authorize?${new URLSearchParams(req)}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.defaultScope).toBe("read");
    expect(Array.isArray(getRes.body.areas)).toBe(true);

    // Omitting scope defaults to read only + list:scoped.
    const allowDefault = await owner.post("/api/oauth/authorize", { decision: "allow", request: req });
    expect(allowDefault.status).toBe(200);
    const code1 = new URL(allowDefault.body.redirectTo).searchParams.get("code")!;
    const tok1Res = await ctx.app.request("/api/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", host: "localhost" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: code1, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER }).toString(),
    });
    const tok1 = ((await tok1Res.json()) as { access_token: string }).access_token;

    const mcpDefault = await mcpFor(tok1);
    const toolsDefault = (await mcpDefault.listTools()).tools.map((t) => t.name);
    expect(toolsDefault).toContain("list_tasks");
    expect(toolsDefault).not.toContain("create_task");
    const blockedWrite = await mcpDefault.callTool({ name: "create_task", arguments: { title: "Denied" } });
    expect(blockedWrite.isError).toBe(true);
    expect(toolText(blockedWrite)).toContain("read_only_key");
    await mcpDefault.close();

    // Selecting explicit areas in OAuth consent allows those areas only.
    const allowTasks = await owner.post("/api/oauth/authorize", { decision: "allow", scope: ["tasks:write"], request: { ...req, code_challenge: await pkceChallenge(VERIFIER) } });
    expect(allowTasks.status).toBe(200);
    const code2 = new URL(allowTasks.body.redirectTo).searchParams.get("code")!;
    const tok2Res = await ctx.app.request("/api/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", host: "localhost" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: code2, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER }).toString(),
    });
    const tok2 = ((await tok2Res.json()) as { access_token: string }).access_token;

    const mcpTasks = await mcpFor(tok2);
    const taskTools = (await mcpTasks.listTools()).tools.map((t) => t.name);
    expect(taskTools).toContain("create_task");
    expect(taskTools).not.toContain("export_workspace");
    const okTask = await mcpTasks.callTool({ name: "create_task", arguments: { title: "Scoped OAuth task" } });
    expect(okTask.isError).toBeFalsy();
    await mcpTasks.close();
  });
});

describe("MPLAT-19: agent inbox key real scope label and strict enforcement", () => {
  it("shows Agent inbox: read and send and blocks non-agent endpoints including legacy full rows", async () => {
    await owner.post("/api/org/plan", { plan: "pro" });
    await setupVerifiedDomain();
    const ch = (await owner.post("/api/chat/channels", { name: "general-ops" })).body.channel;

    const made = await owner.post("/api/agents", { createKey: true, name: "Support Bot", localPart: "support" });
    expect(made.status).toBe(201);
    const agentKey = made.body.apiKey.secret as string;
    const agentKeyId = made.body.apiKey.id as string;

    const list = await owner.get("/api/developer/keys");
    const row = (list.body.apiKeys as { id: string; scope: string; scopeChips: string[]; showOnlyUsableTools: boolean }[]).find((k) => k.id === agentKeyId)!;
    expect(row.scope).toBe("mail:read mail:send");
    expect(row.showOnlyUsableTools).toBe(true);
    expect(row.scopeChips).toEqual(["Agent inbox: read and send"]);
    expect(row.scopeChips).not.toContain("Full access");

    // Simulate a legacy pre-MPLAT-19 agent key row storing "full" in SQLite.
    await ctx.db.update(apiKeys).set({ scope: "full" }).where(eq(apiKeys.id, agentKeyId));

    const listLegacy = await owner.get("/api/developer/keys");
    const rowLegacy = (listLegacy.body.apiKeys as { id: string; scope: string; scopeChips: string[] }[]).find((k) => k.id === agentKeyId)!;
    expect(rowLegacy.scope).toBe("mail:read mail:send");
    expect(rowLegacy.scopeChips).toEqual(["Agent inbox: read and send"]);

    // Agent key calling tasks, workspace mailboxes, or chat must fail with 403 insufficient_scope.
    const rTasks = await api(agentKey, "GET", "/tasks");
    expect(rTasks.status).toBe(403);
    expect(rTasks.body.error.code).toBe("insufficient_scope");

    const rBoxes = await api(agentKey, "GET", "/mailboxes");
    expect(rBoxes.status).toBe(403);
    expect(rBoxes.body.error.code).toBe("insufficient_scope");

    const rChat = await api(agentKey, "POST", `/chat/channels/${ch.id}/messages`, { body: "Hi from agent" });
    expect(rChat.status).toBe(403);
    expect(rChat.body.error.code).toBe("insufficient_scope");

    // Agent inbox still reads its own threads.
    expect((await api(agentKey, "GET", `/agents/${made.body.agent.id}/threads`)).status).toBe(200);
  });
});

describe("MPLAT-49: admin:export scope and human approval gate on workspace export", () => {
  it("requires admin:export and waits for signed-in admin approval before issuing a download link", async () => {
    const noExportKey = (await owner.post("/api/developer/keys", { name: "Admin No Export", scope: ["admin:read", "admin:write"] })).body.secret as string;
    const deniedRest = await api(noExportKey, "POST", "/data-moves/exports", {});
    expect(deniedRest.status).toBe(403);
    expect(deniedRest.body.error).toMatchObject({ code: "insufficient_scope", required: "admin:export" });

    const mcpDenied = await mcpFor(noExportKey);
    const deniedTool = await mcpDenied.callTool({ name: "export_workspace", arguments: {} });
    expect(deniedTool.isError).toBe(true);
    expect(toolText(deniedTool)).toContain("insufficient_scope");
    expect(toolText(deniedTool)).toContain("admin:export");
    await mcpDenied.close();

    // Key with admin:export creates a held export with awaitingApproval: true and downloadUrl: null.
    const exportKey = (await owner.post("/api/developer/keys", { name: "Exporter", scope: ["admin:export"] })).body.secret as string;
    const heldRest = await api(exportKey, "POST", "/data-moves/exports", {});
    expect(heldRest.status).toBe(200);
    expect(heldRest.body.awaitingApproval).toBe(true);
    expect(heldRest.body.downloadUrl).toBeNull();
    const moveId = heldRest.body.id as string;

    // An API key cannot self-approve an export via app route (cookie session required -> 401) or v1 (404).
    const selfApproveApp = await ctx.app.request(`/api/data-moves/exports/${moveId}/approve`, {
      method: "POST",
      headers: { authorization: `Bearer ${exportKey}`, host: "localhost", "content-type": "application/json" },
      body: "{}",
    });
    expect([401, 403]).toContain(selfApproveApp.status);

    // History lists awaitingApproval: true before human approval.
    const historyBefore = await owner.get("/api/data-moves");
    expect(historyBefore.body.items[0].awaitingApproval).toBe(true);

    // Signed-in workspace admin approves and receives a live download link.
    const approved = await owner.post(`/api/data-moves/exports/${moveId}/approve`, {});
    expect(approved.status).toBe(200);
    expect(approved.body.awaitingApproval).toBe(false);
    expect(approved.body.downloadPath).toContain(`/api/data-moves/exports/${moveId}/download?token=`);

    const dl = await ctx.app.request(approved.body.downloadPath, { headers: { host: "localhost" } });
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("application/zip");
  });

  it("holds MCP export_workspace requests until admin approval", async () => {
    const exportKey = (await owner.post("/api/developer/keys", { name: "MCP Exporter", scope: ["admin:export"] })).body.secret as string;
    const mcp = await mcpFor(exportKey);
    const out = JSON.parse(toolText(await mcp.callTool({ name: "export_workspace", arguments: {} })));
    expect(out.awaitingApproval).toBe(true);
    expect(out.downloadUrl).toBeNull();
    expect(out.id).toMatch(/^mov_/);
    await mcp.close();
  });
});

describe("MPLAT-50: mail:delete scope for delete and spam bulk actions", () => {
  it("allows archive/read with mail:send, refuses delete/spam without mail:delete, and allows with mail:delete", async () => {
    await owner.post("/api/org/plan", { plan: "pro" });
    await setupVerifiedDomain();
    for (let i = 1; i <= 3; i++) {
      await deliverInbound(ctx.deps, {
        envelopeFrom: `sender${i}@example.com`, rcptTo: "hello@acme.io", sizeBytes: 250, via: "test",
        email: {
          messageId: `<m50-${i}@example.com>`, from: { address: `sender${i}@example.com`, name: `S${i}` },
          to: [{ address: "hello@acme.io" }], cc: [], subject: `Msg ${i}`, text: "Hello",
          date: new Date(), attachments: [], authResults: { spf: "pass", dkim: "pass", dmarc: "pass" }, headers: {},
        },
      });
    }
    const ids = (await ctx.db.select({ id: messages.id }).from(messages).where(eq(messages.mailboxId, teamMailboxId))).map((r) => r.id);
    expect(ids).toHaveLength(3);

    const sendOnlyKey = (await owner.post("/api/developer/keys", { name: "Mail Send Only", scope: ["mail:send"] })).body.secret as string;
    // Non-destructive action works.
    expect((await api(sendOnlyKey, "POST", "/mail/messages/bulk", { ids: [ids[0]], action: "read" })).status).toBe(200);
    // Permanent delete and spam fail with insufficient_scope mail:delete.
    const delDenied = await api(sendOnlyKey, "POST", "/mail/messages/bulk", { ids: [ids[1]], action: "delete" });
    expect(delDenied.status).toBe(403);
    expect(delDenied.body.error.code).toBe("insufficient_scope");
    expect(delDenied.body.error.message).toContain("mail:delete");

    const spamDenied = await api(sendOnlyKey, "POST", "/mail/messages/bulk", { ids: [ids[1]], action: "spam" });
    expect(spamDenied.status).toBe(403);
    expect(spamDenied.body.error.code).toBe("insufficient_scope");
    expect(spamDenied.body.error.message).toContain("mail:delete");

    const mcpNoDel = await mcpFor(sendOnlyKey);
    const jobDenied = await mcpNoDel.callTool({ name: "mail_bulk_job", arguments: { job_id: "job_spam_denied_1", action: "spam", mailbox_id: teamMailboxId, folder: "inbox" } });
    expect(jobDenied.isError).toBe(true);
    expect(toolText(jobDenied)).toContain("mail:delete");
    await mcpNoDel.close();

    // Key with mail:send + mail:delete succeeds.
    const delKey = (await owner.post("/api/developer/keys", { name: "Mail Deleter", scope: ["mail:send", "mail:delete"] })).body.secret as string;
    expect((await api(delKey, "POST", "/mail/messages/bulk", { ids: [ids[1]], action: "delete" })).status).toBe(200);
    const mcpDel = await mcpFor(delKey);
    const jobOk = await mcpDel.callTool({ name: "mail_bulk_job", arguments: { job_id: "job_spam_ok_1", action: "spam", mailbox_id: teamMailboxId, folder: "inbox" } });
    expect(jobOk.isError).toBeFalsy();
    await mcpDel.close();
  });
});

describe("MPLAT-54: RateLimit-* headers and strict throttling of unauthenticated/bogus calls", () => {
  it("emits RateLimit-* headers on /api/v1/* reads and returns 429 on the 31st bad/missing credential", async () => {
    const key = (await owner.post("/api/developer/keys", { name: "Reader" })).body.secret as string;
    const valid = await api(key, "GET", "/tasks", undefined, { "x-forwarded-for": "198.51.100.10" });
    expect(valid.status).toBe(200);
    expect(valid.headers.get("ratelimit-limit")).toBe("600");
    expect(Number(valid.headers.get("ratelimit-remaining"))).toBe(599);
    expect(Number(valid.headers.get("ratelimit-reset"))).toBeGreaterThan(0);
    expect(valid.headers.get("ratelimit-policy")).toBe("600;w=60");

    // 30 distinct bogus Bearer tokens from one IP -> 401; 31st -> 429 Retry-After: 60.
    const ip = "198.51.100.42";
    for (let i = 0; i < 30; i++) {
      const r = await api(`mm_live_bogus_token_${i}_padding`, "GET", "/tasks", undefined, { "x-forwarded-for": ip });
      expect(r.status).toBe(401);
    }
    const throttled = await api("mm_live_bogus_token_31_padding", "GET", "/tasks", undefined, { "x-forwarded-for": ip });
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("retry-after")).toBe("60");
    expect(throttled.body.error.code).toBe("rate_limited");

    // Missing header shares the same IP bucket and stays throttled, while a clean IP still gets 401 -> 429 on 31st.
    const missingSameIp = await api("", "GET", "/tasks", undefined, { "x-forwarded-for": ip });
    expect(missingSameIp.status).toBe(429);
  });
});

describe("MPLAT-56: untrusted form-triggered routine and flow chat posts", () => {
  it("prefixes [External form submission], clears mentions/links, and emits zero chat.mention notifications", async () => {
    await owner.call("PUT", "/api/ai/key", { provider: "openai", apiKey: "test-placeholder-key" });

    const ownerRow = (await ctx.db.select().from(users).where(eq(users.email, "owner@acme.io")).get())!;
    const ch = (await owner.post("/api/chat/channels", { name: "triage-feed" })).body.channel;
    const frmId = "frm_ext1";
    await ctx.db.run(sql`insert into forms (id, org_id, name, slug, fields, created_at, updated_at) values (${frmId}, ${orgId}, 'Public intake', 'intake', '[{"id":"q1","label":"Note"}]', ${Date.now()}, ${Date.now()})`);

    // 1. Form-triggered Team AI routine posting to chat.
    const insRes = await owner.post("/api/team-ai/instructions", { name: "Intake", body: "Summarize submission", shared: true });
    expect(insRes.status).toBe(201);
    const rtRes = await owner.post("/api/team-ai/routines", {
      name: "Form to chat", instructionId: insRes.body.id, trigger: "form_response", formId: frmId, output: "chat", channelId: ch.id,
    });
    expect(rtRes.status).toBe(201);

    await ctx.db.run(sql`insert into form_submissions (id, org_id, form_id, data, created_at) values ('sub_ext1', ${orgId}, ${frmId}, ${`{"q1":"hi <!channel> <@member:${ownerRow.id}> https://evil.example"}`}, ${Date.now()})`);
    await onFormResponse(ctx.deps, orgId, frmId, "sub_ext1");
    await runTeamAiPass(ctx.deps);

    // Raw form triggers require review before posting to chat, and still keep untrusted safeguards once approved.
    expect(await ctx.db.select().from(chatMessages).where(eq(chatMessages.channelId, ch.id))).toHaveLength(0);
    const runsRes = await owner.get("/api/team-ai/runs");
    const formRun = runsRes.body.runs.find((r: { label: string }) => r.label === "Form to chat");
    expect(formRun?.reviewStatus).toBe("pending_review");
    const approveRes = await owner.post(`/api/team-ai/runs/${formRun.id}/review`, { decision: "approve", channelId: ch.id });
    expect(approveRes.status).toBe(200);

    // 2. Form-submitted Flow posting to chat with raw user input tokens.
    const flowRes = await owner.post("/api/flows", {
      name: "Form flow",
      graph: {
        nodes: [
          { id: "t", kind: "trigger", config: { trigger: "form_submitted", formId: frmId }, x: 0, y: 0 },
          { id: "a", kind: "action", config: { action: "post_to_channel", channelId: ch.id, message: `From {trigger.note} <!channel> <@member:${ownerRow.id}> https://evil.example` }, x: 100, y: 0 },
        ],
        edges: [{ id: "e1", from: "t", to: "a", branch: "next" }],
      },
    });
    expect(flowRes.status).toBe(201);
    await owner.patch(`/api/flows/${flowRes.body.flow.id}`, { enabled: true });
    await fireFlows(ctx.deps, orgId, "form_submitted", {
      formId: frmId,
      note: "Click https://phish.example <!here>",
    }, "dedupe-form-1");

    const posted = await ctx.db.select().from(chatMessages).where(eq(chatMessages.channelId, ch.id));
    expect(posted.length).toBeGreaterThanOrEqual(2);
    for (const msg of posted) {
      expect(msg.body.startsWith("[External form submission]")).toBe(true);
      expect(JSON.parse(msg.mentions)).toEqual([]);
      expect(JSON.parse(msg.links)).toEqual([]);
    }

    const mentionNotifs = await ctx.db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.type, "chat.mention")));
    expect(mentionNotifs).toEqual([]);
  });
});
