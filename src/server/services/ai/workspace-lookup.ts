import {
  parseStructuredTaskQuery,
  workspaceCalendar,
} from "../ask-task-filter";
import { retrieveR98 } from "../search-r98";
import { executeWorkspaceTool } from "./tools/registry";
import { registerSource, type ToolContext } from "./tools/types";
import { HttpError } from "../../lib/errors";
import { dayKeyInZone } from "@/shared/teamai-td8";

/** A deliberately small grammar. Ambiguous modifiers (project, owner, labels,
 * negation or multiple predicates) must never silently broaden an exact count. */
export function localTaskQuery(
  question: string,
): Record<string, unknown> | null {
  const q = question.trim().replace(/[?.!]+$/, "");
  const title =
    /^(?:find|show|is there|look up) (?:a )?task (?:titled|named)(?: exactly)? ["“]([^"”]{1,300})["”]$/i.exec(
      q,
    );
  if (title) return { exactTitle: title[1] };
  const m =
    /^(?:(?:how many|count|show|list|which|what)(?: are there| me)? )?(?:(my|all|the) )?(?:(open|completed|done|unassigned|in progress) )?(?:(urgent|low|high|medium)(?: priority)? )?(?:(overdue) )?tasks(?: (?:are )?(open|overdue|due today|due this week|assigned to me|unassigned|in progress|completed|done|urgent))?(?: are there)?$/i.exec(
      q,
    );
  if (!m) return null;
  const [, whose, state, priority, overdue, suffix] = m.map((x) =>
    x?.toLowerCase(),
  );
  if (
    suffix &&
    (state || overdue || priority || whose === "my") &&
    !/^(due today|due this week|overdue)$/.test(suffix)
  )
    return null;
  if (
    (suffix && overdue) ||
    (whose === "my" && state === "unassigned") ||
    ((state === "done" || state === "completed") &&
      (overdue || suffix === "overdue"))
  )
    return null;
  const filters = parseStructuredTaskQuery(q);
  const args: Record<string, unknown> = {};
  if (state && state !== "unassigned")
    args.status =
      state === "in progress"
        ? "doing"
        : state === "completed"
          ? "done"
          : state;
  else if (suffix === "done") args.status = "done";
  else if (filters?.status) args.status = filters.status;
  if (priority || filters?.priority)
    args.priority = priority || filters?.priority;
  if (whose === "my" || suffix === "assigned to me") args.assignee = "me";
  if (state === "unassigned" || suffix === "unassigned") args.unassigned = true;
  if (filters?.due) args.due = filters.due;
  return args;
}

export async function workspaceLookup(
  ctx: ToolContext,
  question: string,
  task: Record<string, unknown> | null,
) {
  const limit = 8;
  if (task) {
    const [res, calendar] = await Promise.all([
      executeWorkspaceTool(ctx, "query_tasks", { ...task, limit }),
      workspaceCalendar(ctx.deps, ctx.orgId),
    ]);
    if (!res.ok || typeof res.output.totalCount !== "number") {
      throw new HttpError(
        503,
        "lookup_unavailable",
        "The task lookup did not finish. Try again.",
      );
    }
    const count = res.output.totalCount;
    const items = res.output.items as {
      sourceNumber: number;
      dueAt: string | null;
      status: string;
    }[];
    const details = items.map((item) => {
      const date = item.dueAt
        ? " · Due " + dayKeyInZone(Date.parse(item.dueAt), calendar.zone)
        : "";
      const source = ctx.collectedSources[item.sourceNumber - 1];
      const state =
        item.status === "doing"
          ? "In progress"
          : item.status === "todo"
            ? "To do"
            : "Done";
      source.subtitle = state + date + " · " + source.subtitle;
      return (
        "- [" + item.sourceNumber + "] " + source.title + " · " + state + date
      );
    });
    const summary =
      count +
      (count === 1 ? " matching task" : " matching tasks") +
      (count > limit ? " · Showing the latest " + limit : "");
    return {
      count,
      answer: [
        summary,
        "As of " + calendar.date + " (" + calendar.zone + ") · Excludes triage",
        ...details,
      ].join("\n"),
    };
  }
  // Use only the permission-scoped text index. No embeddings, agent tools, keys
  // or provider fallback, even on a miss or if a model is configured.
  const term = question
    .replace(/^(?:search(?: for)?|find|look up) /i, "")
    .trim();
  const start = Date.now();
  const hits = await retrieveR98(
    ctx.deps,
    { kind: "actor", actor: ctx.actor },
    term,
    { limit, forAi: true },
  );
  for (const hit of hits) registerSource(ctx, hit);
  ctx.toolTraces.push({
    tool: "search_workspace",
    ok: true,
    label: "Workspace search",
    matchCount: hits.length,
    ms: Date.now() - start,
  });
  const summary = hits.length
    ? "Top workspace matches"
    : "No matches in the items you can open. Try a shorter search.";
  const lines = ctx.collectedSources.map(
    (s) =>
      "- [" + s.n + "] " + s.title + (s.subtitle ? " · " + s.subtitle : ""),
  );
  return { count: hits.length, answer: [summary, ...lines].join("\n") };
}
