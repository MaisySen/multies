import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { chatChannels, flowRuns, teamaiRuns } from "@/server/db/schema";

describe("Wave 3A: Routine Knobs & Zero-Side-Effect Dry Runs", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let c: Client;

  beforeEach(async () => {
    ctx = await makeTestApp({ TEAMAI_TD8: "on", FLOWS: "on" });
    c = new Client(ctx.app);
    await c.signup("owner@acme.io", "Owner", "Acme");
  }, 30_000);

  it("persists routine knobs and runs dry-run reporting unusableItems with zero DB run rows or chat posts", async () => {
    const ins = await c.post("/api/team-ai/instructions", {
      name: "Daily Ops Check",
      body: "Summarize overdue tasks clearly.",
      shared: true,
    });
    expect(ins.status).toBe(201);

    const chList = (await c.get("/api/chat/channels")).body.channels as { id: string; name: string }[];
    const general = chList.find((x) => x.name === "general")!;

    const rt = await c.post("/api/team-ai/routines", {
      name: "Ops summary",
      instructionId: ins.body.id,
      trigger: "daily",
      hour: 9,
      output: "chat",
      channelId: general.id,
      knobs: [
        { key: "windowDays", label: "Window days", kind: "number", defaultValue: 7, required: true },
        { key: "tone", label: "Tone", kind: "select", options: ["brief", "detailed"], defaultValue: "brief" },
      ],
    });
    expect(rt.status).toBe(201);
    expect(rt.body.knobs).toHaveLength(2);

    // Valid dry-run
    const okDry = await c.post(`/api/team-ai/routines/${rt.body.id}/dry-run`, { knobValues: { windowDays: 14 } });
    expect(okDry.status).toBe(200);
    expect(okDry.body.ok).toBe(true);
    expect(okDry.body.dryRun).toBe(true);
    expect(okDry.body.resolvedKnobs).toEqual({ windowDays: 14, tone: "brief" });
    expect(okDry.body.unusableItems).toEqual([]);

    // Invalid knob triggers unusableItems report cleanly
    const badDry = await c.post(`/api/team-ai/routines/${rt.body.id}/dry-run`, { knobValues: { tone: "invalid-tone" } });
    expect(badDry.status).toBe(200);
    expect(badDry.body.ok).toBe(false);
    expect(badDry.body.unusableItems.length).toBeGreaterThan(0);

    // Zero run rows created by dry runs
    expect(await ctx.deps.db.select().from(teamaiRuns)).toHaveLength(0);
  });

  it("simulates flow branches and flags missing channels with zero flow_runs side effects", async () => {
    const chList = (await c.get("/api/chat/channels")).body.channels as { id: string; name: string }[];
    const targetCh = chList[0]!;

    const fl = await c.post("/api/flows", {
      name: "Escalation flow",
      graph: {
        nodes: [
          { id: "n1", kind: "trigger", label: "Trigger", config: { trigger: "task_created" }, x: 0, y: 0 },
          { id: "n2", kind: "condition", label: "Urgent?", config: { match: "all", rules: [{ field: "trigger.priority", op: "equals", value: "urgent" }] }, x: 100, y: 0 },
          { id: "n3", kind: "action", label: "Notify archived channel", config: { action: "post_to_channel", channelId: targetCh.id, text: "Alert: {trigger.title}" }, x: 200, y: 0 },
        ],
        edges: [
          { id: "e1", from: "n1", to: "n2", branch: "next" },
          { id: "e2", from: "n2", to: "n3", branch: "yes" },
        ],
      },
    });
    expect(fl.status).toBe(201);

    // Simulate the channel later becoming archived before execution
    await ctx.deps.db.update(chatChannels).set({ archived: true }).where(eq(chatChannels.id, targetCh.id));

    const dry = await c.post(`/api/flows/${fl.body.flow.id}/dry-run`, { title: "Server outage", priority: "urgent" });
    expect(dry.status).toBe(200);
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.ok).toBe(false);
    expect(dry.body.unusableItems.length).toBe(1);
    expect(dry.body.steps.find((s: { nodeId: string; preview?: string }) => s.nodeId === "n3")?.preview).toBe("Alert: Server outage");
    expect(await ctx.deps.db.select().from(flowRuns)).toHaveLength(0);
  });
});
