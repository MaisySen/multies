import { describe, it, expect, beforeEach } from "vitest";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { changes } from "@/server/db/schema";

describe("Wave 2A: Compact MCP, annotations, and agentVia attribution", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let c: Client;
  let fullKey: string;
  let readKey: string;
  let scopedTasksReadKey: string;

  async function connectMcp(key: string, suffix = "", headers: Record<string, string> = {}) {
    const fetchViaApp = ((url: string | URL, init?: RequestInit) => {
      const u = new URL(url);
      return ctx.app.request(u.pathname + u.search, {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), host: "localhost" },
      });
    }) as typeof fetch;
    const client = new McpClient({ name: "compact-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://localhost/api/v1/mcp${suffix}`), {
        requestInit: { headers: { authorization: `Bearer ${key}`, ...headers } },
        fetch: fetchViaApp,
      }),
    );
    return client;
  }

  const textJson = <T,>(r: Awaited<ReturnType<McpClient["callTool"]>>) =>
    JSON.parse((r.content as { text: string }[])[0]!.text) as T;

  beforeEach(async () => {
    ctx = await makeTestApp();
    c = new Client(ctx.app);
    await c.signup("owner@acme.io", "Owner", "Acme");
    fullKey = (await c.post("/api/developer/keys", { name: "Full Bot", scope: "full" })).body.secret;
    readKey = (await c.post("/api/developer/keys", { name: "Read Bot", scope: "read" })).body.secret;
    scopedTasksReadKey = (await c.post("/api/developer/keys", { name: "Task Reader", scope: ["tasks:read"] })).body.secret;
  }, 30_000);

  it("exposes exactly 4 meta-tools on /api/v1/mcp/compact and ?mode=compact while keeping default /api/v1/mcp intact", async () => {
    const std = await connectMcp(fullKey);
    const stdTools = (await std.listTools()).tools;
    expect(stdTools.length).toBeGreaterThan(15);
    const sample = stdTools.find((t) => t.name === "list_tasks");
    expect(sample?.annotations?.readOnlyHint).toBe(true);
    expect(typeof sample?.annotations?.destructiveHint).toBe("boolean");
    expect(typeof sample?.annotations?.idempotentHint).toBe("boolean");
    expect(typeof sample?.annotations?.openWorldHint).toBe("boolean");
    await std.close();

    for (const suffix of ["/compact", "?mode=compact"]) {
      const cmp = await connectMcp(fullKey, suffix);
      const compactTools = (await cmp.listTools()).tools.map((t) => t.name).sort();
      expect(compactTools).toEqual([
        "multies_batch_read",
        "multies_call_tool",
        "multies_describe_tool",
        "multies_discover_tools",
      ]);
      await cmp.close();
    }
  });

  it("discovers, describes, batch-reads, rejects writes inside batch_read, and stamps agentVia on audit entries", async () => {
    const projs = (await c.get("/api/projects")).body.projects as { id: string }[];
    await c.post("/api/tasks", { projectId: projs[0].id, title: "Compact MCP task" });

    // 1. Discover respecting scoped key (tasks:read sees list_tasks, hides create_task)
    const scopedClient = await connectMcp(scopedTasksReadKey, "/compact");
    const disc = await scopedClient.callTool({ name: "multies_discover_tools", arguments: { area: "tasks", query: "task" } });
    const discData = textJson<{ tools: { name: string }[] }>(disc);
    expect(discData.tools.some((t) => t.name === "list_tasks")).toBe(true);
    expect(discData.tools.some((t) => t.name === "create_task")).toBe(false);
    await scopedClient.close();

    // 2. Describe tool schema on full client
    const fullClient = await connectMcp(fullKey, "/compact", { "X-Multies-Agent-Via": "planner-subagent" });
    const desc = await fullClient.callTool({ name: "multies_describe_tool", arguments: { names: ["list_tasks", "missing_tool"] } });
    const descData = textJson<{ tools: { name: string; inputSchema: Record<string, unknown> }[]; unknown?: string[] }>(desc);
    expect(descData.tools[0]?.name).toBe("list_tasks");
    expect(descData.unknown).toEqual(["missing_tool"]);

    // 3. Batch read succeeds on read-only tools and refuses writes
    const readClient = await connectMcp(readKey, "?mode=compact");
    const brOk = await readClient.callTool({
      name: "multies_batch_read",
      arguments: { calls: [{ name: "list_tasks", arguments: {} }, { name: "list_projects", arguments: {} }] },
    });
    const brData = textJson<{ results: { name: string; ok: boolean }[] }>(brOk);
    expect(brData.results.every((r) => r.ok)).toBe(true);
    await readClient.close();

    const brWrite = await fullClient.callTool({
      name: "multies_batch_read",
      arguments: { calls: [{ name: "create_task", arguments: { projectId: projs[0].id, title: "Nope" } }] },
    });
    expect(brWrite.isError).toBe(true);

    // 4. Call write tool through compact server with X-Multies-Agent-Via attribution
    const called = await fullClient.callTool({
      name: "multies_call_tool",
      arguments: { name: "create_task", arguments: { projectId: projs[0].id, title: "Created via compact MCP" } },
    });
    expect(called.isError).not.toBe(true);
    await fullClient.close();

    const rows = await ctx.deps.db.select().from(changes).where(eq(changes.entityType, "task"));
    const withVia = rows.find((r) => (r.data ?? "").includes("planner-subagent"));
    expect(withVia).toBeDefined();
  });
});
