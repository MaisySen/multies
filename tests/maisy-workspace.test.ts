import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { localTaskQuery } from "@/server/services/ai/workspace-lookup";
import { Client, makeTestApp } from "./helpers";
import { composeMemoryContext } from "@/server/services/ai/memory-rollup";
import {
  effectiveToolNames,
  executeWorkspaceTool,
} from "@/server/services/ai/tools/registry";
import type { ToolContext } from "@/server/services/ai/tools/types";

it("keeps local answers isolated, verifies counts, forgets deleted notes and links real approval receipts", async () => {
  let answer = "ok";
  let issueTool = false;
  let lookup = false;
  let channelId = "";
  let refuse = false;
  const prompts: string[] = [];
  const localProvider: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/v1/models"))
      return Response.json({
        data: [{ id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }],
      });
    if (!url.includes("/v1/messages")) throw new Error("Network disabled");
    const body = JSON.parse(String(init!.body));
    prompts.push(JSON.stringify(body));
    if (body.tools?.length) {
      if (refuse)
        return new Response(
          '{"error":{"message":"blocked by content_policy guardrail"}}',
          { status: 400 },
        );
      if (lookup) {
        lookup = false;
        return Response.json({
          content: [
            {
              type: "tool_use",
              id: "lookup",
              name: "query_tasks",
              input: { project: "QUIL" },
            },
          ],
        });
      }
      if (channelId) {
        const id = channelId;
        channelId = "";
        return Response.json({
          content: [
            {
              type: "tool_use",
              id: "staged",
              name: "propose_channel_post",
              input: {
                channelId: id,
                body: "Fictional announcement for review only",
              },
            },
          ],
        });
      }
      if (issueTool) {
        issueTool = false;
        return Response.json({
          content: [
            {
              type: "tool_use",
              id: "turn_a",
              name: "propose_triage_task",
              input: { title: "Call the workshop" },
            },
          ],
        });
      }
    }
    return Response.json({
      content: [{ type: "text", text: answer }],
      usage: { input_tokens: 50, output_tokens: 5 },
    });
  };
  const { app, deps } = await makeTestApp(
    {
      SEARCH_R98: "on",
      ASK_R110: "on",
      ASK_TD1: "on",
      TEAMAI_TD8: "on",
      AI_CONNECT_AI2: "on",
      CRM_TIMELINE: "on",
    },
    { fetch: localProvider },
  );
  const user = new Client(app);
  await user.signup("quality@fictional.example", "QA", "Workshop");
  expect((await user.get("/api/ask/state")).body).toMatchObject({
    available: true,
    lookupOnly: true,
  });
  expect(
    (
      await user.post("/api/ask", {
        question: "How many tasks?",
        mode: ["local"],
      })
    ).status,
  ).toBe(422);
  const me = (await user.get("/api/account/me")).body;
  const orgId = me.organization.id,
    userId = me.user.id;
  expect(
    (
      await user.post("/api/ai/connect", {
        apiKey:
          ["sk", "ant", "api03"].join("-") + "-" + "m".repeat(40) + "WXYZ",
      })
    ).status,
  ).toBe(200);
  const ask = async (question: string, other = {}) => {
    const r = await user.post("/api/ask", { question, ...other });
    expect(r.status).toBe(200);
    return r.body;
  };
  const state = (await user.get("/api/ask/state")).body;
  expect(state.usage).toMatchObject({ cap: 15, left: 15, reached: false });
  expect(effectiveToolNames(["*"], "shared")).toEqual(["search_workspace"]);
  expect(effectiveToolNames(["read"], null, ["propose"])).toEqual([]);
  answer = "[]";
  const a = await ask("Summarise Quillpond.");
  expect(a.message.status).toBe("no_sources");
  expect(a.message.answer).not.toBe("[]");
  answer = "Quillpond has 47 urgent tasks [88].";
  const b = await ask("How many urgent tasks for Quillpond?");
  expect(b.message.status).toBe("no_sources");
  expect(b.message.answer).not.toContain("47");
  const p = await user.post("/api/projects", {
    name: "Quillpond",
    key: "QUIL",
  });
  expect(p.status).toBe(201);
  const prev = deps.now;
  deps.now = () => new Date("2031-01-05T15:45:00Z");
  await deps.db.run(
    sql`update organizations set timezone='Australia/Sydney' where id=${orgId}`,
  );
  for (const [title, due] of [
    ["Quillpond morning", "2031-01-05T20:00:00Z"],
    ["Quillpond afternoon", "2031-01-06T04:00:00Z"],
  ]) {
    const r = await user.post("/api/tasks", {
      title,
      projectId: p.body.project.id,
      due,
    });
    expect(r.status).toBe(201);
  }
  const ctx = {
    deps,
    actor: { userId, orgId, role: "owner", email: "quality@fictional.example" },
    orgId,
    userId,
    allowedTools: new Set(["read"]),
    collectedSources: [],
    createdProposals: [],
    toolTraces: [],
  } as unknown as ToolContext;
  const query = async (args: Record<string, string>) =>
    (
      await executeWorkspaceTool(ctx, "query_tasks", {
        project: "QUIL",
        ...args,
      })
    ).output;
  const all = await query({});
  expect(all.totalCount).toBe(2);
  expect((await query({ due: "today" })).totalCount).toBe(2);
  expect((await query({ status: "ZodiacMarble" })).totalCount).toBe(0);
  const before = prompts.length;
  const local = await ask("How many tasks are due today?");
  expect(local.message).toMatchObject({ mode: "local", status: "answered" });
  expect(local.message.answer).toContain("2 matching tasks");
  expect(local.message.answer).toContain("Australia/Sydney");
  expect(local.message.sources).toHaveLength(2);
  const missing = await ask(
    'Is there a task titled exactly "Lunar Workshop"?',
    { mode: "local" },
  );
  expect(missing.message.answer).toContain("0 matching tasks");
  const search = await ask("Quillpond", { mode: "local" });
  expect(search.message.sources.length).toBeGreaterThan(0);
  expect(prompts).toHaveLength(before);
  deps.now = prev;
  answer = "I am not sure.";
  const c = await ask(
    "Based only on the text in this message, spell Quillpond.",
  );
  expect(c.message.sources.every((x: { cited: boolean }) => !x.cited)).toBe(
    true,
  );
  const oldSources = ["tables", "meetings", "helpdesk", "tables"].map(
    (type, i) => ({
      n: i + 1,
      type,
      id: i === 3 ? "app:removed:READ:1" : "deleted_record",
      title: "Gone",
      cited: false,
    }),
  );
  await deps.db.run(
    sql`update ask_messages set answer = 'RETRACTED_CONTENT', sources = ${JSON.stringify(oldSources)} where id = ${c.message.id}`,
  );
  const reloaded = (await user.get("/api/ask/threads/" + c.thread.id)).body
    .messages[0];
  expect(reloaded).toMatchObject({
    status: "restricted",
    sources: [],
    gone: 4,
  });
  expect(reloaded.answer).not.toContain("RETRACTED_CONTENT");
  await ask("Can you elaborate?", { threadId: c.thread.id });
  expect(prompts.at(-1)).not.toContain("RETRACTED_CONTENT");
  expect(prompts.at(-1)).not.toContain("spell Quillpond");
  const pref = await user.post("/api/team-ai/memory", {
    text: "PREFERRED_PHRASING_ABRICOT",
    scope: "personal",
  });
  expect(pref.status).toBe(201);
  expect((await user.post("/api/team-ai/memory/rollup", {})).status).toBe(200);
  const d = await ask("ParakeetRiver221 first question", {
    memoryConsent: false,
  });
  await ask("Only the current question please", { threadId: d.thread.id });
  expect(prompts.at(-1)).not.toContain("ParakeetRiver221");
  expect(prompts.at(-1)).not.toContain("PREFERRED_PHRASING_ABRICOT");
  const isolated = await ask(
    "Retell only this Quillpond sentence. BlueMint42",
    { mode: "message", threadId: c.thread.id },
  );
  expect(isolated.message.sources).toEqual([]);
  expect(prompts.at(-1)).toContain("BlueMint42");
  expect(prompts.at(-1)).not.toMatch(
    /PREFERRED_PHRASING_ABRICOT|Quillpond afternoon|query_tasks|spell Quillpond/,
  );
  await ask("What about Quillpond?", { threadId: c.thread.id });
  expect(prompts.at(-1)).not.toContain("BlueMint42");
  expect(prompts.at(-1)).toContain("PREFERRED_PHRASING_ABRICOT");
  const normal = await ask("Remember the previous turn is GrayWater931");
  const beforePicker = prompts.length;
  const picks = await user.post("/api/ask/records", { query: "Quillpond" });
  expect(picks.status).toBe(200);
  expect(state.selectionMax).toBe(6);
  const firstPick = picks.body.items.find((x: { title: string }) =>
    x.title.endsWith("morning"),
  );
  expect(firstPick).toBeTruthy();
  expect(firstPick).not.toHaveProperty("body");
  const doc = await user.post("/api/docs", {
    title: "Selected notes",
    text: "MercuryFoliage259",
    projectId: p.body.project.id,
  });
  const records = [
    { type: firstPick.type, id: firstPick.id, title: "ForgedTitle101" },
    { type: "docs", id: doc.body.doc.id },
  ];
  const q = {
    question: "How many open tasks are there?",
    threadId: normal.thread.id,
    mode: "selected",
  };
  for (const invalid of [
    [],
    [records[0], records[0]],
    [{ type: "invalid", id: "m" }],
    Array.from({ length: 7 }, (_, i) => ({ type: "docs", id: "x" + i })),
  ]) {
    expect(
      (await user.post("/api/ask", { ...q, records: invalid })).status,
    ).toBe(422);
  }
  expect(
    (await user.post("/api/ask", { ...q, records, mode: "workspace" })).status,
  ).toBe(422);
  expect(
    (
      await user.post("/api/ask", {
        ...q,
        records: [records[0], { type: "docs", id: "not_visible" }],
      })
    ).status,
  ).toBe(404);
  expect(prompts).toHaveLength(beforePicker);
  answer = "Only the morning item is evidence here [1].";
  const scoped = await ask(q.question, { ...q, records });
  expect(scoped.message).toMatchObject({
    mode: "selected",
    status: "answered",
    sources: [{ cited: true }, { cited: false }],
  });
  expect(scoped.message.proposals ?? []).toHaveLength(0);
  expect(prompts).toHaveLength(beforePicker + 1);
  const sent = prompts.at(-1)!;
  expect(sent).toContain("Quillpond morning");
  expect(sent).toContain("MercuryFoliage259");
  expect(sent).not.toMatch(
    /Quillpond afternoon|PREFERRED_PHRASING_ABRICOT|GrayWater931|ForgedTitle101|query_tasks|search_workspace|propose_task/,
  );
  answer = "No supporting reference";
  const unsupported = await ask("Summarize the selected records", {
    mode: "selected",
    records,
  });
  expect(unsupported.message.status).toBe("partial");
  await ask("Continue in the regular conversation.", {
    threadId: normal.thread.id,
  });
  expect(prompts.at(-1)).not.toContain(
    "Only the morning item is evidence here",
  );
  expect(prompts.at(-1)).toContain("GrayWater931");
  const del = await user.del("/api/team-ai/memory/" + pref.body.id);
  expect(del.status).toBe(200);
  const memory = async () =>
    (await composeMemoryContext(deps, orgId, userId))
      .join(" ")
      .includes("PREFERRED_PHRASING_ABRICOT");
  const immediately = await memory();
  expect((await user.post("/api/team-ai/memory/rollup", {})).status).toBe(200);
  await ask("One more neutral message");
  expect(immediately).toBe(false);
  expect(await memory()).toBe(false);
  expect(prompts.at(-1)).not.toContain("PREFERRED_PHRASING_ABRICOT");
  const until = new Date(deps.now().getTime() + 30_000);
  expect(
    (
      await user.post("/api/team-ai/memory", {
        text: "TEMPORARY_MAISY_PREFERENCE",
        scope: "personal",
        expiresAt: until.toISOString(),
      })
    ).status,
  ).toBe(201);
  expect((await user.post("/api/team-ai/memory/rollup", {})).status).toBe(200);
  deps.now = () => new Date(until.getTime() + 1000);
  expect(
    JSON.stringify(await composeMemoryContext(deps, orgId, userId)),
  ).not.toContain("TEMPORARY_MAISY_PREFERENCE");
  deps.now = prev;
  const tid = d.thread.id;
  for (let i = 3; i <= 51; i++)
    await deps.db.run(
      sql`insert into ask_messages (id,thread_id,org_id,user_id,question,answer,sources,status,created_at) values (${"row" + i},${tid},${orgId},${userId},${"Q" + i},'OK','[]','answered',${Date.now() + i * 500})`,
    );
  const turns = (await user.get("/api/ask/threads/" + tid)).body.messages;
  expect(turns).toHaveLength(50);
  expect(turns.at(-1).question).toBe("Q51");
  refuse = true;
  const err = await user.post("/api/ask", {
    question: "FictionalRefusal83754",
  });
  refuse = false;
  const empty = (await user.get("/api/ask/threads?q=FictionalRefusal83754"))
    .body.threads;
  expect(err.status).toBe(422);
  expect(empty).toEqual([]);
  issueTool = true;
  answer = "Here is the proposal.";
  const e = await ask("Propose one task for Triage called Call the workshop");
  const id = e.message.proposals[0].id;
  const apply = await user.post("/api/ask/proposals/" + id + "/apply", {});
  expect(apply.status).toBe(200);
  const duplicate = await user.post("/api/ask/proposals/" + id + "/apply", {});
  expect(duplicate.status).toBe(409);
  const logged = await deps.db.all<{ id: string }>(
    sql`select id from audit_logs where action='ai.proposal_applied' and org_id=${orgId}`,
  );
  expect(logged).toHaveLength(1);
  expect(logged[0].id).toBe(apply.body.proposal.receipt.auditLogId);
  expect(
    (await user.get("/api/ask/threads/" + e.thread.id)).body.messages[0]
      .proposals[0].receipt,
  ).toMatchObject({
    auditLogId: logged[0].id,
  });
  channelId = (await user.get("/api/chat/channels")).body.channels.find(
    (x: { name: string }) => x.name === "general",
  ).id;
  await deps.db
    .run(sql`insert into teamai_runs (id, org_id, kind, event_key, status, output, result, review_status, created_at)
    values ('daily-once', ${orgId}, 'routine', 'daily-once', 'done', 'draft', 'Fictional review only', 'pending_review', ${Date.now()})`);
  const pathReview = "/api/team-ai/runs/daily-once";
  const simultaneous = await Promise.all([
    user.post(pathReview + "/review", { decision: "approve", channelId }),
    user.post(pathReview + "/post", { channelId }),
  ]);
  expect(simultaneous.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(
    await deps.db.all(
      sql`select id from chat_messages where org_id = ${orgId} and body = 'Fictional review only'`,
    ),
  ).toHaveLength(1);
  const high = await ask("Propose a channel update. Draft only.");
  const pending = (await user.get("/api/ask/threads/" + high.thread.id)).body;
  expect(pending.messages[0].proposals[0].impactTier).toBe("high");
  const blocked = await user.post(
    "/api/ask/proposals/" + pending.messages[0].proposals[0].id + "/apply",
    {},
  );
  expect(blocked.status).toBe(409);
  expect(blocked.body.error.code).toBe("confirmation_required");
  const skill = (
    await user.post("/api/team-ai/instructions", {
      name: "Workshop readiness",
      body: "Report a count and cite only verified tasks.",
      allowedTools: ["read"],
    })
  ).body;
  const path = "/api/team-ai/instructions/" + skill.id + "/evals";
  const ev = (
    await user.post(path, {
      name: "Needs task citation",
      prompt: "Report the open task count",
      assertions: { mustCiteTypes: ["tasks"] },
    })
  ).body;
  lookup = true;
  answer = "There are 999 open tasks.";
  const result = await user.post(path + "/" + ev.id + "/run", {});
  expect(result.status).toBe(200);
  expect(result.body.report.passed).toBe(false);
  expect(result.body.report.answerPreview).not.toContain("999");
}, 60000);

it("uses deterministic counts only for unambiguous task filters", () => {
  expect(localTaskQuery("how many tasks are done?")).toEqual({
    status: "done",
  });
  expect(localTaskQuery("my overdue tasks")).toMatchObject({
    assignee: "me",
    due: "overdue",
  });
  expect(localTaskQuery("how many open tasks are due today?")).toEqual({
    status: "open",
    due: "today",
  });
  expect(localTaskQuery("show tasks from project Elm")).toBeNull();
  expect(localTaskQuery("change status on my tasks")).toBeNull();
  expect(localTaskQuery("tasks due today excluding Alex")).toBeNull();
});
