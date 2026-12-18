import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ASK_GLOBAL_DAILY_UNITS, ASK_GLOBAL_ROW, askRow } from "@/server/services/ai/ask-meter";
import { dayOf } from "@/server/services/tools/usage";
import { ASK_LIMIT_COPY } from "@/shared/ask-usage";
import { Client, makeTestApp } from "./helpers";

async function setup() {
  const ctx = await makeTestApp({
    ASK_R110: "on", ASK_TD1: "on", SEARCH_R98: "on", TEAMAI_TD8: "on",
  });
  const client = new Client(ctx.app);
  await client.signup("brief@example.com", "Lan Brief", "Terminal test");
  const { user, organization } = (await client.get("/api/account/me")).body;
  const projectId = (await client.post("/api/projects", { name: "Bracken" })).body.project.id;
  const assigneeId = `member:${user.id}`;
  const mine = await client.post("/api/tasks", { title: "Prepare spring release", projectId, assigneeId });
  const unassigned = await client.post("/api/tasks", { title: "Unassigned request", projectId });
  expect(mine.status).toBe(201);
  expect(unassigned.status).toBe(201);
  return { ctx, client, orgId: organization.id as string, mine: mine.body.task.id as string };
}

const plausibleUsage = { prompt_tokens: 100, completion_tokens: 32 };

describe("Workspace AI terminal result and distinct metering", () => {
  it("does not relabel an explicitly chosen Workspace model as local lookup", async () => {
    const { ctx, client } = await setup();
    const run = vi.fn(async () => ({ response: "Here is the workspace answer.", usage: plausibleUsage }));
    ctx.deps.ai = { run };
    const r = await client.post("/api/ask", { question: "My open tasks", mode: "workspace" });
    expect(r.body.message.mode).not.toBe("local");
    expect(r.body.message.routing.source).toBe("built_in");
    expect(run).toHaveBeenCalledTimes(1);
    const l = await client.post("/api/ask", { question: "My open tasks", mode: "local" });
    expect(l.body.message.mode).toBe("local");
    expect(l.body.message.routing).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("returns a linked, scoped task summary instead of model tool syntax", async () => {
    const { ctx, client, mine } = await setup();
    const run = vi.fn(async () => ({
      response: 'query_tasks(assignee="me")\nLet’s wait for the response.',
      usage: plausibleUsage,
    }));
    ctx.deps.ai = { run };
    const r = await client.post("/api/ask", { question: "Summarise my tasks", mode: "workspace" });
    expect(r.status).toBe(200);
    expect(r.body.message).toMatchObject({ status: "answered", presentation: "records" });
    expect(r.body.message.mode).not.toBe("local");
    expect(r.body.message.answer).toContain("1 matching task");
    expect(r.body.message.answer).toContain("Prepare spring release");
    expect(r.body.message.answer).not.toMatch(/query_tasks|wait for the response|Unassigned request/);
    expect(r.body.message.sources).toMatchObject([{ id: mine, cited: true }]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.body.usage.used).toBe(1);
  });

  it("settles multi-turn model reads as one Workspace AI question and never presents an invalid final plan", async () => {
    const { ctx, client, orgId } = await setup();
    const run = vi.fn().mockResolvedValueOnce({
      tool_calls: [{ id: "synthetic_1", name: "query_tasks", arguments: { assignee: "me", status: "open" } }],
      usage: plausibleUsage,
    }).mockResolvedValue({ response: "Let's wait for the response.", usage: plausibleUsage });
    ctx.deps.ai = { run };
    const r = await client.post("/api/ask", { question: "Which assignment do I need to finish?", mode: "workspace" });
    expect(r.body.message).toMatchObject({ status: "partial", presentation: "records" });
    expect(r.body.message.answer).toContain("Prepare spring release");
    expect(r.body.message.answer).not.toContain("wait for");
    expect(r.body.usage.used).toBe(1);
    expect(run).toHaveBeenCalledTimes(3);
    const day = dayOf(ctx.deps.now());
    const rows = await ctx.deps.db.all<{ org_id: string; calls: number }>(sql`select org_id, calls from ai_usage_daily where day = ${day}`);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ org_id: ASK_GLOBAL_ROW, calls: 3 }),
      expect.objectContaining({ org_id: askRow(orgId), calls: 1 }),
    ]));
  });

  it("reports shared capacity while leaving workspace question allowance and Team AI runs intact", async () => {
    const { ctx, client } = await setup();
    const run = vi.fn(async () => ({ response: "Should not be called" }));
    ctx.deps.ai = { run };
    const day = dayOf(ctx.deps.now());
    await ctx.deps.db.run(sql`insert into ai_usage_daily (day, org_id, units, calls) values (${day}, ${ASK_GLOBAL_ROW}, ${ASK_GLOBAL_DAILY_UNITS}, 0)`);
    const state = (await client.get("/api/ask/state")).body;
    expect(state.usage).toMatchObject({ used: 0, left: 15, reached: true, blocker: "service_compute" });
    const r = await client.post("/api/ask", { question: "How is our release progressing?", mode: "workspace" });
    expect(r.body.message).toMatchObject({ status: "limit", answer: ASK_LIMIT_COPY.service_compute });
    expect(r.body.usage.left).toBe(15);
    expect(run).not.toHaveBeenCalled();
    const runs = await ctx.deps.db.all(sql`select id from teamai_runs`);
    expect(runs).toHaveLength(0);
  });
});
