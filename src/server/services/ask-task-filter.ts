/**
 * MPLAT-29: structured task filter detection and database retrieval for Ask AI
 * ("Which tasks are marked Urgent and who owns them?", "What is overdue?").
 */
import { and, asc, desc, eq, gte, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { dayKeyInZone, dayStart, freeWindowStart } from "@/shared/teamai-td8";
import type { Deps } from "../context";
import { agents, projects, tasks, users } from "../db/schema";
import { inIds } from "../lib/sql-chunks";
import type { RetrievedR98 } from "./search-r98";
import type { SuiteActor } from "./suite/common";

/** Zone-aware, half-open calendar ranges. Re-resolve midnight after offset
 * changes instead of assuming every local day has exactly 24 hours. */
export async function workspaceCalendar(deps: Deps, orgId: string) {
  const [org] = await deps.db.all<{ timezone: string | null }>(sql`select timezone from organizations where id = ${orgId} limit 1`);
  const zone = org?.timezone || "UTC";
  const now = deps.now().getTime();
  const today = dayStart(now, zone);
  const week = freeWindowStart(now, "week", zone);
  const tomorrow = dayStart(today + 36 * 3600_000, zone);
  const nextWeek = dayStart(week + 7.5 * 86400_000, zone);
  return { zone, today, tomorrow, week, nextWeek, date: dayKeyInZone(now, zone) };
}

export type TaskPriority = "urgent" | "high" | "medium" | "low";
export type TaskDueFilter = "overdue" | "today" | "this_week" | "next_week" | "next_7_days" | "overdue_or_week";
export type TaskStatusFilter = "open" | "todo" | "doing" | "done";
export type TaskAssigneeFilter = "unassigned" | "mine";

export interface StructuredTaskFilter {
  priority?: TaskPriority;
  due?: TaskDueFilter;
  status?: TaskStatusFilter;
  assignee?: TaskAssigneeFilter;
  label: string;
}

const STATUS_LABEL: Record<string, string> = { todo: "To do", doing: "In progress", done: "Done" };
const PRIORITY_LABEL: Record<string, string> = { none: "None", low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };

const TASK_CONTEXT_RE = /\b(tasks?|todos?|to-dos?|work items?|overdue|past due|due(?:\s+(?:today|this week|soon))?|unassigned|assigned to me|my\s+tasks?|who owns|backlog)\b/i;

/** Extracts structured task query filters when clear task + attribute signals are present. */
export function parseStructuredTaskQuery(question: string): StructuredTaskFilter | null {
  const q = String(question ?? "").trim();
  if (!TASK_CONTEXT_RE.test(q)) return null;

  let priority: TaskPriority | undefined;
  if (/\burgent\b/i.test(q)) priority = "urgent";
  else if (/\bhigh(?:\s+priority)?\b/i.test(q)) priority = "high";
  else if (/\bmedium(?:\s+priority)?\b/i.test(q)) priority = "medium";
  else if (/\blow\s+priority\b/i.test(q)) priority = "low";

  let due: TaskDueFilter | undefined;
  const hasOverdue = /\b(?:overdue|past due|late)\b/i.test(q);
  const hasThisWeek = /\b(?:this week|next 7 days|next week)\b/i.test(q) && /\bdue\b/i.test(q);
  if (hasOverdue && hasThisWeek) due = "overdue_or_week";
  else if (hasOverdue) due = "overdue";
  else if (/\bdue\s+today\b/i.test(q)) due = "today";
  else if (hasThisWeek) due = /next 7 days/i.test(q) ? "next_7_days" : /next week/i.test(q) ? "next_week" : "this_week";

  let status: TaskStatusFilter | undefined;
  if (/\b(?:in progress|doing)\b/i.test(q)) status = "doing";
  else if (/\b(?:completed|finished|done\s+tasks?)\b/i.test(q)) status = "done";
  else if (/\b(?:to\s*do|todo|not started)\b/i.test(q)) status = "todo";
  else if (/\b(?:open|unfinished|remaining)\b/i.test(q) || due === "overdue" || due === "overdue_or_week") status = "open";

  let assignee: TaskAssigneeFilter | undefined;
  if (/\b(?:unassigned|no owner|nobody owns)\b/i.test(q)) assignee = "unassigned";
  else if (/\bassigned to me\b/i.test(q) || /\bmy\b(?:\s+\w+){0,2}\s+\btasks?\b/i.test(q)) assignee = "mine";

  if (!priority && !due && !status && !assignee) return null;

  const tags: string[] = [];
  if (priority) tags.push(`Priority ${PRIORITY_LABEL[priority]}`);
  if (due === "overdue") tags.push("Overdue");
  else if (due === "today") tags.push("Due today");
  else if (due === "next_week") tags.push("Due next week");
  else if (due === "next_7_days") tags.push("Due in the next 7 days");
  else if (due === "this_week") tags.push("Due this week");
  else if (due === "overdue_or_week") tags.push("Overdue or due this week");
  if (status === "todo") tags.push("To do");
  else if (status === "doing") tags.push("In progress");
  else if (status === "done") tags.push("Done");
  else if (status === "open" && due !== "overdue" && due !== "overdue_or_week") tags.push("Open");
  if (assignee === "unassigned") tags.push("Unassigned");
  else if (assignee === "mine") tags.push("Assigned to you");

  return { priority, due, status, assignee, label: `Tasks (${tags.join(", ")})` };
}

/** Runs a permission-scoped query over tasks matching the parsed structured filter. */
export async function retrieveStructuredTasks(deps: Deps, actor: SuiteActor, filter: StructuredTaskFilter, limit = 6): Promise<RetrievedR98[]> {
  const now = deps.now();
  const conds: SQL[] = [eq(tasks.orgId, actor.orgId), isNull(tasks.deletedAt), isNull(tasks.triageState)];

  if (filter.priority) conds.push(eq(tasks.priority, filter.priority));
  if (filter.status === "open") conds.push(ne(tasks.status, "done"));
  else if (filter.status) conds.push(eq(tasks.status, filter.status));

  const calendar = await workspaceCalendar(deps, actor.orgId);
  if (filter.due === "overdue") {
    conds.push(lt(tasks.dueAt, now));
  } else if (filter.due) {
    const { zone, today, tomorrow, week, nextWeek } = calendar;
    const [start, end] = filter.due === "today" ? [today, tomorrow]
      : filter.due === "next_7_days" ? [now.getTime(), now.getTime() + 7 * 86400_000]
      : filter.due === "next_week" ? [nextWeek, dayStart(nextWeek + 7.5 * 86400_000, zone)]
      : [week, nextWeek];
    if (filter.due !== "overdue_or_week") conds.push(gte(tasks.dueAt, new Date(start)));
    conds.push(lt(tasks.dueAt, new Date(end)));
  }

  if (filter.assignee === "unassigned") {
    conds.push(isNull(tasks.assigneeId));
  } else if (filter.assignee === "mine" && actor.userId) {
    conds.push(eq(tasks.assigneeType, "member"), eq(tasks.assigneeId, actor.userId));
  }

  const rows = await deps.db.select({
    id: tasks.id, title: tasks.title, notes: tasks.notes, number: tasks.number,
    status: tasks.status, priority: tasks.priority, dueAt: tasks.dueAt,
    projectId: tasks.projectId, updatedAt: tasks.updatedAt,
    assigneeType: tasks.assigneeType, assigneeId: tasks.assigneeId,
    key: projects.key, projectName: projects.name,
  }).from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(...conds))
    .orderBy(filter.due ? asc(tasks.dueAt) : desc(tasks.updatedAt))
    .limit(limit);

  if (!rows.length) return [];

  const memberIds = [...new Set(rows.filter((r) => r.assigneeType === "member" && r.assigneeId).map((r) => r.assigneeId!))];
  const agentIds = [...new Set(rows.filter((r) => r.assigneeType === "agent" && r.assigneeId).map((r) => r.assigneeId!))];
  const [memberRows, agentRows] = await Promise.all([
    memberIds.length ? deps.db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inIds(users.id, memberIds)) : [],
    agentIds.length ? deps.db.select({ id: agents.id, name: agents.name }).from(agents).where(and(eq(agents.orgId, actor.orgId), inIds(agents.id, agentIds))) : [],
  ]);
  const memberNames = new Map(memberRows.map((u) => [u.id, u.name || u.email || "Team member"]));
  const agentNames = new Map(agentRows.map((a) => [a.id, a.name]));

  return rows.map((t, i) => {
    const owner = t.assigneeId
      ? (t.assigneeType === "agent" ? agentNames.get(t.assigneeId) : memberNames.get(t.assigneeId)) ?? "Assigned"
      : "Unassigned";
    const statusLabel = STATUS_LABEL[t.status] ?? t.status;
    const priorityLabel = PRIORITY_LABEL[t.priority] ?? t.priority;
    const dueText = t.dueAt ? dayKeyInZone(t.dueAt.getTime(), calendar.zone) : "None";
    const meta = `Priority: ${priorityLabel}. Status: ${statusLabel}. Owner: ${owner}. Due: ${dueText}.`;
    const notesText = (t.notes ?? "").replace(/\s+/g, " ").trim();
    const body = notesText ? `${meta} ${notesText}`.slice(0, 1_500) : meta;
    return {
      type: "tasks" as const,
      id: t.id,
      title: t.title,
      subtitle: `${t.key}-${t.number} · ${statusLabel} · ${priorityLabel} · ${owner}`,
      snippet: notesText.slice(0, 160),
      url: `/app/tasks?project=${encodeURIComponent(t.projectId)}&task=${encodeURIComponent(t.id)}`,
      at: t.updatedAt instanceof Date ? t.updatedAt.toISOString() : new Date(t.updatedAt).toISOString(),
      body,
      score: 1200 - i,
    };
  });
}
