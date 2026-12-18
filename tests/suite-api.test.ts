import { describe, it, expect, beforeEach } from "vitest";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { makeTestApp, Client } from "./helpers";
import { deliverInbound } from "@/server/services/mail/delivery";

let ctx: Awaited<ReturnType<typeof makeTestApp>>;
let c: Client;
let wsKey: string;
let mailboxId: string;

async function connect(key: string) {
  const fetchViaApp = ((url: string | URL, init?: RequestInit) => ctx.app.request(new URL(url).pathname, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), host: "localhost" } })) as typeof fetch;
  const client = new McpClient({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/mcp"), { requestInit: { headers: { authorization: `Bearer ${key}` } }, fetch: fetchViaApp }));
  return client;
}
const data = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0].text);

async function api(key: string, method: string, path: string, body?: unknown) {
  const res = await ctx.app.request(`/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, host: "localhost", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

beforeEach(async () => {
  ctx = await makeTestApp();
  c = new Client(ctx.app);
  await c.signup("owner@acme.io");
  const domainId = (await c.post("/api/domains", { name: "acme.io" })).body.domain.id;
  const { body } = await c.get(`/api/domains/${domainId}`);
  for (const r of body.domain.records) {
    if (r.id === "mx") ctx.dns.records.mx = { ...ctx.dns.records.mx, [r.fqdn]: r.values.map((v: { value: string; priority: number }) => ({ exchange: v.value, priority: v.priority })) };
    else ctx.dns.records.txt = { ...ctx.dns.records.txt, [r.fqdn]: [r.value] };
  }
  await c.post(`/api/domains/${domainId}/verify`);
  mailboxId = (await c.post("/api/mailboxes", { domainId, localPart: "hello", displayName: "Acme" })).body.mailbox.id;
  wsKey = (await c.post("/api/developer/keys", { name: "Suite", scope: "full" })).body.secret;
});

describe("suite over the REST API", () => {
  it("gives a new workspace its default project on the first visit", async () => {
    const r = await c.get("/api/projects");
    expect(r.status).toBe(200);
    expect(r.body.projects).toEqual([expect.objectContaining({ key: "TSK", name: "Tasks" })]);
    expect((await c.get("/api/projects")).body.projects).toHaveLength(1);
  });

  it("makes a task from an email, updates it, and lists the change feed", async () => {
    await deliverInbound(ctx.deps, {
      envelopeFrom: "ravi@bondisurf.com.au", rcptTo: "hello@acme.io", sizeBytes: 300, via: "test",
      email: { messageId: "<q1@bondisurf.com.au>", from: { address: "ravi@bondisurf.com.au", name: "Ravi" }, to: [{ address: "hello@acme.io" }], cc: [], subject: "Wetsuit order", text: "Need 20 by Friday.", date: new Date(), attachments: [], authResults: { spf: "pass", dkim: "pass", dmarc: "pass" }, headers: {} },
    });
    const msg = (await api(wsKey, "GET", `/messages?mailboxId=${mailboxId}`)).body.data?.[0] ?? (await api(wsKey, "GET", `/messages?mailboxId=${mailboxId}`)).body.messages?.[0];
    // AIS1: a key's task waits in Triage when the project uses it (new projects do). This project has it off and the
    // call names it, so the key's task goes straight to the list this test reads. Round 2: one that names no project
    // always waits.
    const orders = (await c.post("/api/projects", { name: "Orders", triage: false })).body.project.id as string;
    const t = await api(wsKey, "POST", "/tasks/from-email", { messageId: msg.id, priority: "urgent", projectId: orders });
    expect(t.status).toBe(201);
    expect(t.body.task).toMatchObject({ title: "Wetsuit order", priority: "urgent", createdBy: { type: "member" } });
    const moved = await api(wsKey, "PATCH", `/tasks/${t.body.task.ref}`, { status: "doing" });
    expect(moved.body.task.status).toBe("doing");
    expect((await api(wsKey, "GET", "/tasks?status=doing")).body.tasks).toHaveLength(1);
    expect((await api(wsKey, "GET", "/contacts?q=ravi")).body.contacts[0]).toMatchObject({ email: "ravi@bondisurf.com.au", company: null });
    const feed = (await api(wsKey, "GET", "/changes?since=0")).body;
    expect(feed.changes.map((x: { entity: string }) => x.entity)).toEqual(expect.arrayContaining(["contact", "project", "task"]));
    const spec = (await (await ctx.app.request("/api/v1/openapi.json", { headers: { host: "localhost" } })).json()) as { paths: Record<string, unknown> };
    expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(["/tasks", "/tasks/from-email", "/tasks/{id}", "/projects", "/docs", "/contacts", "/deals", "/changes"]));
    const readKey = (await c.post("/api/developer/keys", { name: "Read", scope: "read" })).body.secret;
    expect((await api(readKey, "POST", "/tasks", { title: "x" })).status).toBe(403);
    expect((await api(readKey, "GET", "/tasks")).status).toBe(200);
  });
});

describe("suite over MCP", () => {
  it("refuses task and doc MCP tools for an agent inbox key, while a tasks+docs workspace key completes them (MPLAT-19)", async () => {
    const { agent, apiKey } = (await c.post("/api/agents", { createKey: true, name: "Ops bot", localPart: "ops" })).body;
    const created = (await c.post("/api/tasks", { title: "Chase the Bondi invoice", assignee: `agent:${agent.id}`, priority: "high" })).body.task;
    // MPLAT-19: agent inbox key is restricted to mail:read mail:send and gets insufficient_scope on task/doc tools.
    const agentMcp = await connect(apiKey.secret);
    const agentDenied = await agentMcp.callTool({ name: "next_task", arguments: {} });
    expect(agentDenied.isError).toBe(true);
    expect((agentDenied.content as { text: string }[])[0].text).toContain("insufficient_scope");
    await agentMcp.close();

    // Workspace key with tasks+docs scopes works normally.
    const wsKey = (await c.post("/api/developer/keys", { name: "Suite MCP", scope: "full" })).body.secret as string;
    const mcp = await connect(wsKey);
    const made = data(await mcp.callTool({ name: "create_task", arguments: { title: "Workspace task", labels: ["agent"] } }));
    expect(made.task.ref).toMatch(/^TSK-\d+$/);
    data(await mcp.callTool({ name: "comment_on_task", arguments: { id: created.ref, body: "Sent a reminder for approval." } }));
    const done = data(await mcp.callTool({ name: "update_task", arguments: { id: created.id, status: "done" } }));
    expect(done.task.status).toBe("done");
    const doc = data(await mcp.callTool({ name: "create_doc", arguments: { title: "Notes", text: "Called Ravi.", taskId: created.id } }));
    data(await mcp.callTool({ name: "append_to_doc", arguments: { id: doc.id, text: "He paid." } }));
    expect(data(await mcp.callTool({ name: "read_doc", arguments: { id: doc.id } })).text).toBe("Called Ravi.\nHe paid.");
    const bad = await mcp.callTool({ name: "create_task", arguments: {} });
    expect(bad.isError).toBe(true);
    await mcp.close();
  });
});
