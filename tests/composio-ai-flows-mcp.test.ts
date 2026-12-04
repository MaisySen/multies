/**
 * Wave 3 + Wave 7 Integration tests:
 * - Workspace AI tools: list_connected_apps, run_connected_app_read, propose_connected_app_action + high-impact confirm
 * - Flows: run_app_action validation + execution with {trigger.*} placeholder interpolation
 * - MCP: list_integrations (member role, readOnly), list_connected_app_tools, run_connected_app_tool, sync_work_connection
 * - AI Control: ai_routine & work_sync inventory + toggling
 */
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { Client, makeTestApp } from "./helpers";
import { mockComposioFetch, newMockState } from "@/server/services/integrations/mock";
import { teamaiRoutines, workSyncConnections } from "@/server/db/schema";
import { executeWorkspaceTool } from "@/server/services/ai/tools/registry";
import { decideProposal } from "@/server/services/ai/tools/apply-proposal";
import type { ToolContext } from "@/server/services/ai/tools/types";
import type { SuiteActor } from "@/server/services/suite/common";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const ENV = {
  APP_URL: "http://localhost:8787",
  COMPOSIO_API_KEY: "cp_test_key",
  COMPOSIO_BASE_URL: "https://composio.mock",
  FEATURES: "FLOWS",
};

async function mcpFor(app: { request: (req: Request) => Response | Promise<Response> }, apiKey: string) {
  const client = new McpClient({ name: "test", version: "1.0" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${apiKey}` } },
    fetch: async (input, init) => app.request(input instanceof Request ? input : new Request(input, init)),
  });
  await client.connect(transport);
  return client;
}

describe("Wave 7 Workspace AI, Flows, MCP & AI Control integration", () => {
  it("runs Workspace AI connected app reads and proposes/applies high-impact write actions", async () => {
    const state = newMockState();
    const ctx = await makeTestApp(ENV, { fetch: mockComposioFetch(fetch, state) });
    const owner = new Client(ctx.app);
    await owner.signup("ai@acme.io", "Owner");
    const me = (await owner.get("/api/account/me")).body;

    // Connect Slack via mock Composio
    const st = await owner.post("/api/apps/connect", { app: "slack" });
    const acctId = new URL(st.body.redirectUrl as string).searchParams.get("connected_account_id")!;
    await owner.post(`/api/apps/accounts/${acctId}/confirm`, {});

    const actor: SuiteActor = {
      orgId: me.organization.id,
      userId: me.user.id,
      email: me.user.email,
      name: me.user.name,
      role: "owner",
    };
    const toolCtx: ToolContext = {
      deps: ctx.deps,
      actor,
      orgId: actor.orgId,
      userId: actor.userId,
      agentIdentity: "member:owner",
      allowedTools: new Set(["read", "propose"]),
      collectedSources: [],
      createdProposals: [],
      toolTraces: [],
    };

    const listed = await executeWorkspaceTool(toolCtx, "list_connected_apps", { includeToolsForAccountId: acctId });
    expect(listed.ok).toBe(true);
    expect(listed.output.configured).toBe(true);
    expect((listed.output.accounts as { id: string }[]).map((a) => a.id)).toContain(acctId);

    // Read-only action allowed via run_connected_app_read
    const readRes = await executeWorkspaceTool(toolCtx, "run_connected_app_read", {
      accountId: acctId,
      toolSlug: "SLACK_LIST_CHANNELS",
      args: { limit: 10 },
    });
    expect(readRes.ok).toBe(true);
    expect(readRes.output.ok).toBe(true);
    expect(toolCtx.collectedSources).toHaveLength(1);

    // Write action rejected by run_connected_app_read
    const blockedWrite = await executeWorkspaceTool(toolCtx, "run_connected_app_read", {
      accountId: acctId,
      toolSlug: "SLACK_SEND_MESSAGE",
      args: { channel: "C100", text: "Hi" },
    });
    expect(blockedWrite.output.ok).toBe(false);

    // Propose write action -> requires high-impact confirm -> executes on apply
    const prop = await executeWorkspaceTool(toolCtx, "propose_connected_app_action", {
      accountId: acctId,
      toolSlug: "SLACK_SEND_MESSAGE",
      title: "Notify #general on Slack",
      args: { channel: "C100", text: "Deploy complete" },
    });
    expect(prop.ok).toBe(true);
    expect(prop.output.impactTier).toBe("high");
    const proposalId = prop.output.proposalId as string;

    await expect(decideProposal(ctx.deps, actor, proposalId, "apply")).rejects.toMatchObject({ status: 409 });
    const applied = await decideProposal(ctx.deps, actor, proposalId, "apply", { confirmed: true });
    expect(applied.status).toBe("applied");
    expect(state.executed.some((e) => e.slug === "SLACK_SEND_MESSAGE" && e.args.text === "Deploy complete")).toBe(true);
  });

  it("executes Flow run_app_action, MCP connected app tools, and AI Control ai_routine/work_sync toggles", async () => {
    const state = newMockState();
    const ctx = await makeTestApp(ENV, { fetch: mockComposioFetch(fetch, state) });
    const owner = new Client(ctx.app);
    await owner.signup("flow@acme.io", "Owner");
    const me = (await owner.get("/api/account/me")).body;
    const orgId = me.organization.id as string;

    const st = await owner.post("/api/apps/connect", { app: "slack" });
    const acctId = new URL(st.body.redirectUrl as string).searchParams.get("connected_account_id")!;
    await owner.post(`/api/apps/accounts/${acctId}/confirm`, {});

    // Create & run manual Flow with run_app_action
    const fl = await owner.post("/api/flows", {
      name: "Post Slack alert",
      graph: {
        nodes: [
          { id: "t1", kind: "trigger", config: { trigger: "manual" }, x: 0, y: 0 },
          {
            id: "a1",
            kind: "action",
            config: {
              action: "run_app_action",
              accountId: acctId,
              toolSlug: "SLACK_SEND_MESSAGE",
              arguments: JSON.stringify({ channel: "#ops", text: "Ping {trigger.note}" }),
            },
            x: 220,
            y: 0,
          },
        ],
        edges: [{ id: "e1", from: "t1", to: "a1", branch: "next" }],
      },
    });
    expect(fl.status).toBe(201);
    const flowId = fl.body.flow.id as string;
    await owner.patch(`/api/flows/${flowId}`, { enabled: true });
    const runRes = await owner.post(`/api/flows/${flowId}/run`, { note: "from-flow" });
    expect(runRes.status).toBe(200);
    expect(state.executed.some((e) => e.slug === "SLACK_SEND_MESSAGE" && e.args.text === "Ping from-flow")).toBe(true);

    // MCP list_connected_app_tools & run_connected_app_tool
    const keyRes = await owner.post("/api/developer/keys", { name: "FullKey", scope: "full" });
    const mcp = await mcpFor(ctx.app, keyRes.body.secret as string);
    const toolsOut = await mcp.callTool({ name: "list_connected_app_tools", arguments: { accountId: acctId } });
    expect(toolsOut.isError).toBeFalsy();
    const runToolOut = await mcp.callTool({
      name: "run_connected_app_tool",
      arguments: { accountId: acctId, toolSlug: "SLACK_LIST_CHANNELS", arguments: {} },
    });
    expect(runToolOut.isError).toBeFalsy();

    // AI Control ai_routine & work_sync toggles work cleanly (previously returned 400 for ai_routine)
    const now = Date.now();
    await ctx.db.insert(teamaiRoutines).values({
      id: "rtn_test_1",
      orgId,
      name: "Morning Brief",
      instructionId: "inst_test_1",
      trigger: "daily",
      output: "channel",
      enabled: 1,
      budgetDailyUnits: 100,
      maxToolCalls: 4,
      stopConditions: "[]",
      recipients: "[]",
      reviewMode: "review_queue",
      allowedTools: '["read"]',
      createdBy: me.user.id,
      ownerUserId: me.user.id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert(workSyncConnections).values({
      id: "wsy_ctrl_1",
      orgId,
      provider: "clickup",
      name: "Roadmap Sync",
      sourceId: "9014",
      tokenEnc: "",
      tokenHint: "oauth",
      composioAccountId: acctId,
      syncIntervalMinutes: 60,
      status: "active",
      createdBy: me.user.id,
      createdAt: now,
      updatedAt: now,
    });

    const toggleRoutine = await owner.post("/api/ai-control/toggle", { kind: "ai_routine", id: "rtn_test_1", active: false });
    expect(toggleRoutine.status).toBe(200);
    const rRow = await ctx.db.select({ enabled: teamaiRoutines.enabled }).from(teamaiRoutines).where(eq(teamaiRoutines.id, "rtn_test_1")).get();
    expect(rRow?.enabled).toBe(0);

    const toggleWorkSync = await owner.post("/api/ai-control/toggle", { kind: "work_sync", id: "wsy_ctrl_1", active: false });
    expect(toggleWorkSync.status).toBe(200);
    const wsRow = await ctx.db.select({ status: workSyncConnections.status }).from(workSyncConnections).where(eq(workSyncConnections.id, "wsy_ctrl_1")).get();
    expect(wsRow?.status).toBe("paused");
  });
});
