/**
 * Module 12 Workspace AI Read-Only Tools (enabled by default).
 * Every tool executes strictly under the caller's SuiteActor permissions (PRIV1a, private CRM notes,
 * readable chat channels, platform-mail withholding) and registers verified sources with timestamps
 * and Current vs Imported/Synced Mail provenance.
 */
import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import {
  chatMessages, contacts, crmEntries, deals, docs, entityLinks,
  mailConnections, meetings, members, messages, projectKeyAliases, projectStatusCounts,
  projectStatuses, projects, tasks, userBlocks, users,
} from "../../../db/schema";
import { workspaceCalendar } from "../../ask-task-filter";
import { containsAny, containsText } from "../../../lib/like-search";
import { inIds } from "../../../lib/sql-chunks";
import type { AuthContext } from "../../../context";
import { latestText } from "../../agents/parse";
import { WITHHELD_TEXT, withheldRow, withheldSql } from "../../agents/platform-mail";
import { widenWords } from "../../ask-td1";
import { getTicket, listTickets } from "../../helpdesk";
import { getMessage, getThread as getMailThread } from "../../mail/mailbox-view";
import { openableR98, retrieveR98 } from "../../search-r98";
import { listChannels } from "../../suite/chat";
import { scopeOf } from "../../suite/common";
import { meetingNotes } from "../../suite/meeting-notes";
import { taskDetail } from "../../suite/tasks";
import { listTriage } from "../../suite/triage";
import { listRows, listTables, tableDetail } from "../../tables-r125";
import { scrubSensitiveEgress } from "../../../lib/ai-egress-scrub";
import { boolArg, numArg, registerSource, strArg, type ToolContext, type WorkspaceTool } from "./types";

async function resolveProjectIds(ctx: ToolContext, projectQuery: string): Promise<string[] | null> {
  const q = projectQuery.trim().toLowerCase();
  if (!q) return null;
  const rows = await ctx.deps.db.select({ id: projects.id, name: projects.name, key: projects.key })
    .from(projects)
    .where(and(eq(projects.orgId, ctx.orgId), isNull(projects.archivedAt)))
    .limit(200)
    .all();
  const aliases = await ctx.deps.db.select({ projectId: projectKeyAliases.projectId, key: projectKeyAliases.key })
    .from(projectKeyAliases)
    .where(eq(projectKeyAliases.orgId, ctx.orgId))
    .all();
  const matched = new Set<string>();
  for (const p of rows) {
    if (p.id === projectQuery || p.key.toLowerCase() === q || p.name.toLowerCase().includes(q) || q.includes(p.key.toLowerCase())) {
      matched.add(p.id);
    }
  }
  for (const a of aliases) {
    if (a.key.toLowerCase() === q) matched.add(a.projectId);
  }
  return [...matched];
}

async function resolveAssigneeIds(ctx: ToolContext, who: string): Promise<string[] | null> {
  const q = who.trim().toLowerCase();
  if (!q) return null;
  if (q === "me" || q === "self") return [ctx.userId];
  const rows = await ctx.deps.db.select({ id: users.id, name: users.name, email: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(eq(members.organizationId, ctx.orgId))
    .limit(200)
    .all();
  return rows.filter((r) => r.id === who || r.email.toLowerCase() === q || (r.name || "").toLowerCase().includes(q)).map((r) => r.id);
}

export const READ_TOOLS: WorkspaceTool[] = [
  {
    name: "query_tasks",
    group: "read",
    description: "Structured SQL query for workspace tasks/tickets by project name/key (e.g. DOKO, NepaliPay), status, priority, due window (overdue/today/this_week), assignee, blockers (entity_links), or triage. Always returns exact totalCount and current vs imported provenance.",
    parameters: {
      type: "object",
      properties: {
        project: { type: "string", description: "Project name, key, alias, or id (e.g. DOKO, NepaliPay)" },
        priority: { type: "string", enum: ["urgent", "high", "medium", "low", "high_or_urgent"] },
        status: { type: "string", description: "open, todo, doing, done, or custom status name" },
        due: { type: "string", enum: ["overdue", "today", "this_week"] },
        overdueOnly: { type: "boolean" },
        assignee: { type: "string", description: "Member name, email, id, or 'me'" },
        unassigned: { type: "boolean" },
        label: { type: "string" },
        blockedOnly: { type: "boolean", description: "Only return tasks currently blocked by unfinished tasks" },
        includeTriage: { type: "boolean", description: "Include items waiting in Triage" },
        exactTitle: { type: "string", description: "Exact task title, including capitalization" },
        searchText: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
    },
    async execute(ctx, args) {
      const { db } = ctx.deps;
      const now = ctx.deps.now();
      const limit = numArg(args, "limit", 15, 1, 25);
      const conds: SQL[] = [eq(tasks.orgId, ctx.orgId), isNull(tasks.deletedAt)];

      if (!boolArg(args, "includeTriage", false)) conds.push(isNull(tasks.triageState));

      const projectStr = strArg(args, "project");
      if (projectStr) {
        const resolvedProjects = await resolveProjectIds(ctx, projectStr);
        if (!resolvedProjects || !resolvedProjects.length) return { totalCount: 0, items: [], note: `No active project matched "${projectStr}".` };
        conds.push(inIds(tasks.projectId, resolvedProjects));
      }

      const priorityStr = strArg(args, "priority").toLowerCase();
      if (priorityStr === "high_or_urgent") conds.push(inArray(tasks.priority, ["high", "urgent"]));
      else if (["urgent", "high", "medium", "low"].includes(priorityStr)) conds.push(eq(tasks.priority, priorityStr as "urgent" | "high" | "medium" | "low"));

      if (priorityStr && !["urgent", "high", "medium", "low", "high_or_urgent"].includes(priorityStr)) return { error: "Unknown priority. Choose urgent, high, medium, low, or high_or_urgent." };
      const statusStr = strArg(args, "status").toLowerCase();
      if (statusStr === "open") conds.push(ne(tasks.status, "done"));
      else if (statusStr === "todo" || statusStr === "doing" || statusStr === "done") conds.push(eq(tasks.status, statusStr));
      else if (statusStr) {
        const statuses = await db.select({ id: projectStatuses.id }).from(projectStatuses)
          .where(and(eq(projectStatuses.orgId, ctx.orgId), sql`lower(${projectStatuses.name}) = ${statusStr}`)).all();
        if (!statuses.length) return { totalCount: 0, items: [], error: "No status matched. Ask for a valid task status." };
        conds.push(inIds(tasks.statusId, statuses.map((s) => s.id)));
      }

      const dueStr = strArg(args, "due").toLowerCase();
      if (dueStr === "overdue" || boolArg(args, "overdueOnly", false)) {
        conds.push(isNotNull(tasks.dueAt), lt(tasks.dueAt, now), ne(tasks.status, "done"));
      } else if (dueStr === "today" || dueStr === "this_week") {
        const { today, tomorrow, week, nextWeek } = await workspaceCalendar(ctx.deps, ctx.orgId);
        const [start, end] = dueStr === "today" ? [today, tomorrow] : [week, nextWeek];
        conds.push(isNotNull(tasks.dueAt), sql`${tasks.dueAt} >= ${start} and ${tasks.dueAt} < ${end}`);
      } else if (dueStr) {
        return { error: "Unknown due date window. Choose overdue, today or this_week." };
      }

      const assigneeStr = strArg(args, "assignee");
      if (assigneeStr) {
        const ids = await resolveAssigneeIds(ctx, assigneeStr);
        if (!ids?.length) return { totalCount: 0, items: [], note: `No workspace member matched "${assigneeStr}".` };
        conds.push(eq(tasks.assigneeType, "member"), inIds(tasks.assigneeId, ids));
      }

      const labelStr = strArg(args, "label");
      if (boolArg(args, "unassigned")) conds.push(isNull(tasks.assigneeId));
      if (labelStr) conds.push(containsText(tasks.labels, labelStr));

      const exactTitle = strArg(args, "exactTitle", 300);
      if (exactTitle) conds.push(eq(tasks.title, exactTitle));
      const searchText = strArg(args, "searchText");
      if (searchText) conds.push(containsAny([tasks.title, tasks.notes], searchText));

      if (boolArg(args, "blockedOnly", false)) {
        conds.push(sql`exists (
          select 1 from entity_links l
          join tasks blocker on blocker.id = l.from_id
          where l.org_id = ${ctx.orgId}
            and l.from_type = 'task'
            and l.to_type = 'task'
            and l.to_id = ${tasks.id}
            and l.relation = 'blocks'
            and blocker.deleted_at is null
            and blocker.status <> 'done'
        )`);
      }

      const whereClause = and(...conds);
      const countRow = await db.select({ n: sql<number>`count(*)` }).from(tasks).where(whereClause).get();
      const totalCount = Number(countRow?.n ?? 0);

      const groupRows = await db.select({
        status: tasks.status,
        priority: tasks.priority,
        n: sql<number>`count(*)`,
      }).from(tasks).where(whereClause).groupBy(tasks.status, tasks.priority).all();

      const rows = await db.select().from(tasks).where(whereClause)
        .orderBy(desc(tasks.updatedAt))
        .limit(limit)
        .all();

      const taskIds = rows.map((r) => r.id);
      const projIds = [...new Set(rows.map((r) => r.projectId))];
      const assigneeIds = [...new Set(rows.map((r) => r.assigneeType === "member" ? r.assigneeId : null).filter(Boolean) as string[])];

      const [projRows, memberRows, blockRows] = await Promise.all([
        projIds.length ? db.select({ id: projects.id, key: projects.key, name: projects.name }).from(projects).where(inIds(projects.id, projIds)).all() : [],
        assigneeIds.length ? db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inIds(users.id, assigneeIds)).all() : [],
        taskIds.length
          ? db.select({ toId: entityLinks.toId, fromId: entityLinks.fromId, fromTitle: tasks.title, fromStatus: tasks.status, fromPriority: tasks.priority })
              .from(entityLinks)
              .innerJoin(tasks, eq(tasks.id, entityLinks.fromId))
              .where(and(eq(entityLinks.orgId, ctx.orgId), eq(entityLinks.fromType, "task"), eq(entityLinks.toType, "task"), eq(entityLinks.relation, "blocks"), inIds(entityLinks.toId, taskIds), isNull(tasks.deletedAt)))
              .all()
          : [],
      ]);

      const projMap = new Map(projRows.map((p) => [p.id, p]));
      const userMap = new Map(memberRows.map((u) => [u.id, u.name || u.email]));
      const blockersByTask = new Map<string, { id: string; title: string; status: string; priority: string }[]>();
      for (const b of blockRows) {
        const list = blockersByTask.get(b.toId) ?? [];
        list.push({ id: b.fromId, title: b.fromTitle, status: b.fromStatus, priority: b.fromPriority });
        blockersByTask.set(b.toId, list);
      }

      const items = rows.map((r) => {
        const p = projMap.get(r.projectId);
        const ref = p ? `${p.key}-${r.number}` : r.id;
        const owner = r.assigneeId ? (userMap.get(r.assigneeId) ?? r.assigneeId) : "Unassigned";
        const blockers = blockersByTask.get(r.id) ?? [];
        const isImported = !!r.importKey;
        const bodyLines = [
          `Ref: ${ref} | Project: ${p?.name ?? r.projectId} | Status: ${r.status} | Priority: ${r.priority} | Assignee: ${owner}`,
          r.dueAt ? `Due: ${r.dueAt.toISOString()}` : "Due: none",
          r.completedAt ? `Completed at: ${r.completedAt.toISOString()}` : null,
          blockers.length ? `Blocked by: ${blockers.map((b) => `${b.title} (${b.status})`).join(", ")}` : null,
          r.triageState ? `Triage state: ${r.triageState}` : null,
          r.notes ? `Notes: ${r.notes}` : null,
        ].filter(Boolean).join("\n");

        const reg = registerSource(ctx, {
          type: "tasks",
          id: r.id,
          title: `${ref}: ${r.title}`,
          subtitle: `${p?.name ?? "Task"} · ${r.priority} · ${owner}`,
          url: `/app/tasks?task=${encodeURIComponent(r.id)}`,
          at: r.updatedAt,
          sourceSystem: isImported ? "Imported" : "Multies",
          isImported,
          completedAt: r.completedAt,
          body: bodyLines,
        });

        return {
          sourceNumber: reg.source.n,
          id: r.id,
          ref,
          title: r.title,
          project: p?.name ?? r.projectId,
          status: r.status,
          priority: r.priority,
          assignee: owner,
          dueAt: r.dueAt?.toISOString() ?? null,
          completedAt: r.completedAt?.toISOString() ?? null,
          sourceSystem: reg.source.sourceSystem,
          isImported,
          blockedBy: blockers,
          fenced: reg.fencedBlock,
        };
      });

      const byStatus: Record<string, number> = {};
      const byPriority: Record<string, number> = {};
      for (const g of groupRows) {
        byStatus[g.status] = (byStatus[g.status] ?? 0) + Number(g.n);
        byPriority[g.priority] = (byPriority[g.priority] ?? 0) + Number(g.n);
      }

      return { totalCount, returnedCount: items.length, byStatus, byPriority, items };
    },
  },
  {
    name: "get_task_detail",
    group: "read",
    description: "Read full details for a single task by id or ref (e.g. DOKO-12), including notes, comments, checklist, subtasks, blockers, and provenance.",
    parameters: {
      type: "object",
      properties: { taskIdOrRef: { type: "string" } },
      required: ["taskIdOrRef"],
    },
    async execute(ctx, args) {
      const idOrRef = strArg(args, "taskIdOrRef", 100);
      if (!idOrRef) return { error: "taskIdOrRef is required" };
      const detail = (await taskDetail(ctx.deps, ctx.actor, idOrRef)) as unknown as {
        task: typeof tasks.$inferSelect & { project?: { name: string; key: string }; assignee?: { name?: string } | null };
        comments: { authorName: string; body: string; createdAt: string | Date }[];
        blockedBy?: { id: string; title: string; status: string }[];
        blocking?: { id: string; title: string; status: string }[];
      };
      const t = detail.task;
      const isImported = !!t.importKey;
      const ref = t.project ? `${t.project.key}-${t.number}` : t.id;
      const body = [
        `Status: ${t.status} | Priority: ${t.priority}`,
        t.notes ? `Notes:\n${t.notes}` : "",
        detail.blockedBy?.length ? `Blocked by: ${detail.blockedBy.map((b) => `${b.title} (${b.status})`).join(", ")}` : "",
        detail.blocking?.length ? `Blocking: ${detail.blocking.map((b) => `${b.title} (${b.status})`).join(", ")}` : "",
        detail.comments?.length ? `Comments:\n${detail.comments.slice(-8).map((c) => `- ${c.authorName}: ${c.body}`).join("\n")}` : "",
      ].filter(Boolean).join("\n\n");
      const reg = registerSource(ctx, {
        type: "tasks",
        id: t.id,
        title: `${ref}: ${t.title}`,
        subtitle: `${t.project?.name ?? "Task"} · ${t.priority}`,
        url: `/app/tasks?task=${encodeURIComponent(t.id)}`,
        at: t.updatedAt,
        sourceSystem: isImported ? "Imported" : "Multies",
        isImported,
        completedAt: t.completedAt,
        body,
      }, 3_000);
      return {
        sourceNumber: reg.source.n,
        id: t.id,
        ref,
        title: t.title,
        status: t.status,
        priority: t.priority,
        dueAt: t.dueAt,
        completedAt: t.completedAt,
        isImported,
        sourceSystem: reg.source.sourceSystem,
        blockedBy: detail.blockedBy ?? [],
        blocking: detail.blocking ?? [],
        fenced: reg.fencedBlock,
      };
    },
  },
  {
    name: "list_projects",
    group: "read",
    description: "List active workspace projects with keys, health, and exact todo/doing/done counts.",
    parameters: { type: "object", properties: {} },
    async execute(ctx) {
      const [projRows, counts] = await Promise.all([
        ctx.deps.db.select().from(projects).where(and(eq(projects.orgId, ctx.orgId), isNull(projects.archivedAt))).limit(100).all(),
        ctx.deps.db.select().from(projectStatusCounts).where(eq(projectStatusCounts.orgId, ctx.orgId)).all(),
      ]);
      const countMap = new Map<string, { todo: number; doing: number; done: number }>();
      for (const c of counts) {
        const entry = countMap.get(c.projectId) ?? { todo: 0, doing: 0, done: 0 };
        entry[c.status] = c.n;
        countMap.set(c.projectId, entry);
      }
      return {
        projects: projRows.map((p) => ({
          id: p.id, key: p.key, name: p.name, health: p.health, healthNote: scrubSensitiveEgress(p.healthNote),
          triage: p.triage, counts: countMap.get(p.id) ?? { todo: 0, doing: 0, done: 0 },
        })),
      };
    },
  },
  {
    name: "list_triage",
    group: "read",
    description: "List tasks/items waiting in Triage with exact count.",
    parameters: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 25 } } },
    async execute(ctx, args) {
      const res = await listTriage(ctx.deps, ctx.actor, { limit: numArg(args, "limit", 15, 1, 25) });
      const items = res.items.map((t) => {
        const reg = registerSource(ctx, {
          type: "tasks", id: t.id, title: t.title, subtitle: "Triage", url: `/app/triage?task=${encodeURIComponent(t.id)}`,
          at: t.updatedAt, body: t.notes ?? "",
        });
        return { sourceNumber: reg.source.n, id: t.id, title: t.title, priority: t.priority, fenced: reg.fencedBlock };
      });
      return { totalCount: res.count, items };
    },
  },
  {
    name: "search_mail",
    group: "read",
    description: "Search emails the user can access (PRIV1a personal mailboxes strictly protected; Multies account security mail withheld; OTPs/tokens scrubbed).",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        unreadOnly: { type: "boolean" },
        folder: { type: "string", enum: ["inbox", "sent", "archive", "drafts"] },
        from: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 20 },
      },
    },
    async execute(ctx, args) {
      const scope = await scopeOf(ctx.deps, ctx.actor);
      if (scope && !scope.length) return { totalCount: 0, items: [] };
      const q = strArg(args, "query");
      const from = strArg(args, "from");
      const folder = strArg(args, "folder");
      const unreadOnly = boolArg(args, "unreadOnly", false);
      const limit = numArg(args, "limit", 12, 1, 20);
      const systemFrom = ctx.deps.config.systemFrom.address;

      const conds: SQL[] = [
        eq(messages.orgId, ctx.orgId),
        scope ? inIds(messages.mailboxId, scope) : sql`1=1`,
        sql`${messages.folder} <> 'trash'`,
        sql`not ${withheldSql(systemFrom)}`,
      ];
      if (folder) conds.push(eq(messages.folder, folder as "inbox" | "sent" | "archive" | "drafts"));
      if (unreadOnly) conds.push(eq(messages.isRead, false));
      if (from) conds.push(containsAny([messages.fromAddress, messages.fromName], from));
      if (q) conds.push(containsAny([messages.subject, messages.snippet, messages.fromAddress, messages.fromName], q));

      const rows = await ctx.deps.db.select({
        id: messages.id, threadId: messages.threadId, mailboxId: messages.mailboxId, folder: messages.folder,
        subject: messages.subject, fromName: messages.fromName, fromAddress: messages.fromAddress,
        snippet: messages.snippet, date: messages.date, isRead: messages.isRead, authResults: messages.authResults,
      }).from(messages).where(and(...conds)).orderBy(desc(messages.date)).limit(limit).all();

      const syncedMbs = new Set(
        (await ctx.deps.db.select({ mailboxId: mailConnections.mailboxId }).from(mailConnections).where(eq(mailConnections.orgId, ctx.orgId)).all())
          .map((c) => c.mailboxId),
      );

      let items = rows.map((m) => {
        const reg = registerSource(ctx, {
          type: "mail",
          id: m.id,
          title: m.subject || "(no subject)",
          subtitle: m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress,
          url: `/app/mail?mailbox=${encodeURIComponent(m.mailboxId)}&folder=${encodeURIComponent(m.folder)}&m=${encodeURIComponent(m.id)}`,
          at: m.date,
          sourceSystem: syncedMbs.has(m.mailboxId) ? "Synced Mail" : "Multies",
          body: m.snippet ?? "",
        });
        return {
          sourceNumber: reg.source.n, id: m.id, threadId: m.threadId, mailboxId: m.mailboxId,
          subject: reg.source.title, from: reg.source.subtitle, unread: !m.isRead,
          at: reg.source.at, sourceSystem: reg.source.sourceSystem, flagged: !!reg.source.flagged,
          fenced: reg.fencedBlock,
        };
      });

      if (ctx.audienceChannelId && items.length) {
        const ok = await openableR98(ctx.deps, { kind: "actor", actor: ctx.actor }, items.map((i) => ({ type: "mail", id: i.id })));
        items = items.filter((i) => ok.has(`mail:${i.id}`));
      }
      return { totalCount: items.length, items };
    },
  },
  {
    name: "read_mail_thread",
    group: "read",
    description: "Read full scrubbed text of an email thread by message id (strictly enforced by PRIV1a mailbox access and platform-mail withholding).",
    parameters: {
      type: "object",
      properties: { messageId: { type: "string" } },
      required: ["messageId"],
    },
    async execute(ctx, args) {
      const msgId = strArg(args, "messageId", 100);
      if (!msgId) return { error: "messageId is required" };
      const scope = await scopeOf(ctx.deps, ctx.actor);
      const m = await getMessage(ctx.deps.db, ctx.orgId, msgId, scope);
      const threadMsgs = await getMailThread(ctx.deps.db, ctx.orgId, m);
      const systemFrom = ctx.deps.config.systemFrom.address;

      const body = threadMsgs.map((tm) => {
        const fromAddress = tm.from?.address ?? "";
        const fromName = tm.from?.name ?? "";
        const rawAuth = tm.authResults ? JSON.stringify(tm.authResults) : null;
        const text = withheldRow({ authResults: rawAuth, fromAddress }, systemFrom)
          ? WITHHELD_TEXT
          : scrubSensitiveEgress(latestText(tm.text ?? ""));
        return `[${new Date(tm.date).toISOString()}] ${fromName || fromAddress}: ${text.slice(0, 1_500)}`;
      }).join("\n---\n");

      const reg = registerSource(ctx, {
        type: "mail",
        id: m.id,
        title: m.subject || "(no subject)",
        subtitle: m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress,
        url: `/app/mail?mailbox=${encodeURIComponent(m.mailboxId)}&folder=${encodeURIComponent(m.folder)}&m=${encodeURIComponent(m.id)}`,
        at: m.date,
        sourceSystem: "Multies",
        body,
      }, 4_500);
      return { sourceNumber: reg.source.n, messageCount: threadMsgs.length, flagged: !!reg.source.flagged, fenced: reg.fencedBlock };
    },
  },
  {
    name: "search_docs",
    group: "read",
    description: "Search workspace Docs, whiteboards, tables, and courses by title or content.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        kind: { type: "string", enum: ["doc", "whiteboard", "table", "course"] },
        limit: { type: "integer", minimum: 1, maximum: 20 },
      },
    },
    async execute(ctx, args) {
      const q = strArg(args, "query");
      const kind = strArg(args, "kind");
      const limit = numArg(args, "limit", 12, 1, 20);
      const conds: SQL[] = [eq(docs.orgId, ctx.orgId), isNull(docs.deletedAt)];
      if (kind) conds.push(eq(docs.kind, kind as "doc" | "whiteboard" | "table" | "course"));
      if (q) conds.push(containsAny([docs.title, docs.plainText], q));
      const rows = await ctx.deps.db.select().from(docs).where(and(...conds)).orderBy(desc(docs.updatedAt)).limit(limit).all();
      return {
        items: rows.map((d) => {
          const reg = registerSource(ctx, {
            type: "docs", id: d.id, title: d.title, subtitle: d.kind, url: `/app/docs/${encodeURIComponent(d.id)}`,
            at: d.updatedAt, body: d.plainText.slice(0, 1_200),
          });
          return { sourceNumber: reg.source.n, id: d.id, title: d.title, kind: d.kind, updatedAt: reg.source.at, flagged: !!reg.source.flagged, fenced: reg.fencedBlock };
        }),
      };
    },
  },
  {
    name: "read_doc",
    group: "read",
    description: "Read the full plain text of a workspace Doc (chunked up to 6,000 characters).",
    parameters: {
      type: "object",
      properties: { docId: { type: "string" }, offset: { type: "integer", minimum: 0 } },
      required: ["docId"],
    },
    async execute(ctx, args) {
      const docId = strArg(args, "docId", 100);
      const offset = numArg(args, "offset", 0, 0, 100_000);
      const d = await ctx.deps.db.select().from(docs).where(and(eq(docs.id, docId), eq(docs.orgId, ctx.orgId), isNull(docs.deletedAt))).get();
      if (!d) return { error: "Doc not found." };
      const slice = d.plainText.slice(offset, offset + 6_000);
      const reg = registerSource(ctx, {
        type: "docs", id: d.id, title: d.title, subtitle: d.kind, url: `/app/docs/${encodeURIComponent(d.id)}`,
        at: d.updatedAt, body: slice,
      }, 6_000);
      return { sourceNumber: reg.source.n, id: d.id, title: d.title, totalChars: d.plainText.length, flagged: !!reg.source.flagged, fenced: reg.fencedBlock };
    },
  },
  {
    name: "list_tables",
    group: "read",
    description: "List structured Tables in Docs.",
    parameters: { type: "object", properties: {} },
    async execute(ctx) {
      const tables = await listTables(ctx.deps, ctx.actor);
      return { tables: tables.map((t) => ({ id: t.id, title: t.title })) };
    },
  },
  {
    name: "query_table_rows",
    group: "read",
    description: "Read fields and rows from a structured Table doc by docId.",
    parameters: {
      type: "object",
      properties: { docId: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 40 } },
      required: ["docId"],
    },
    async execute(ctx, args) {
      const docId = strArg(args, "docId", 100);
      const viewer = { kind: "member" as const, actor: ctx.actor };
      const [detail, rowData] = await Promise.all([
        tableDetail(ctx.deps, viewer, docId),
        listRows(ctx.deps, viewer, docId, { limit: numArg(args, "limit", 25, 1, 40) }) as Promise<{ rows?: { id: string; cells?: Record<string, unknown> }[]; total?: number }>,
      ]);
      const fields = detail.fields ?? [];
      const text = (rowData.rows ?? []).map((r) => fields.map((f) => `${f.name}: ${String(r.cells?.[f.id] ?? "")}`).join("; ")).join("\n");
      const reg = registerSource(ctx, {
        type: "tables", id: docId, title: detail.table.title ?? "Table", subtitle: `${fields.length} columns`,
        url: `/app/docs/${encodeURIComponent(docId)}`, at: null, body: text,
      }, 4_000);
      return { sourceNumber: reg.source.n, rowCount: rowData.rows?.length ?? 0, total: rowData.total ?? rowData.rows?.length ?? 0, fenced: reg.fencedBlock };
    },
  },
  {
    name: "search_chat",
    group: "read",
    description: "Search recent chat messages across channels the caller belongs to (respects private channel membership and blocked users).",
    parameters: {
      type: "object",
      properties: { query: { type: "string" }, channelId: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 25 } },
    },
    async execute(ctx, args) {
      const channels = await listChannels(ctx.deps, ctx.actor);
      const allowedIds = channels.map((c) => c.id);
      if (!allowedIds.length) return { items: [] };
      const reqChannel = strArg(args, "channelId");
      if (reqChannel && !allowedIds.includes(reqChannel)) return { error: "Channel not found or not accessible." };
      const blocked = (await ctx.deps.db.select({ blockedUserId: userBlocks.blockedUserId }).from(userBlocks).where(eq(userBlocks.blockerUserId, ctx.userId)).all()).map((b) => b.blockedUserId);
      const q = strArg(args, "query");
      const targetIds = reqChannel ? [reqChannel] : allowedIds;
      const rows = await ctx.deps.db.select().from(chatMessages).where(and(
        eq(chatMessages.orgId, ctx.orgId),
        inIds(chatMessages.channelId, targetIds),
        isNull(chatMessages.deletedAt),
        blocked.length ? sql`(${chatMessages.authorId} is null or ${chatMessages.authorId} not in (${sql.join(blocked.map((b) => sql`${b}`), sql`, `)}))` : undefined,
        q ? containsText(chatMessages.body, q) : undefined,
      )).orderBy(desc(chatMessages.createdAt)).limit(numArg(args, "limit", 15, 1, 25)).all();

      const chName = new Map(channels.map((c) => [c.id, c.name || "DM"]));
      return {
        items: rows.map((m) => {
          const reg = registerSource(ctx, {
            type: "chat", id: m.id, title: `${chName.get(m.channelId) ?? "chat"}: ${m.authorName}`,
            subtitle: `#${chName.get(m.channelId) ?? "chat"}`, url: `/app/chat?channel=${encodeURIComponent(m.channelId)}&m=${encodeURIComponent(m.id)}`,
            at: m.createdAt, body: m.body,
          });
          return { sourceNumber: reg.source.n, channelId: m.channelId, author: m.authorName, at: reg.source.at, flagged: !!reg.source.flagged, fenced: reg.fencedBlock };
        }),
      };
    },
  },
  {
    name: "read_channel",
    group: "read",
    description: "Read the latest messages in a specific accessible chat channel.",
    parameters: {
      type: "object",
      properties: { channelId: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 30 } },
      required: ["channelId"],
    },
    async execute(ctx, args) {
      const chId = strArg(args, "channelId");
      const channels = await listChannels(ctx.deps, ctx.actor);
      const ch = channels.find((c) => c.id === chId);
      if (!ch) return { error: "Channel not accessible." };
      const rows = await ctx.deps.db.select().from(chatMessages)
        .where(and(eq(chatMessages.orgId, ctx.orgId), eq(chatMessages.channelId, chId), isNull(chatMessages.deletedAt)))
        .orderBy(desc(chatMessages.createdAt)).limit(numArg(args, "limit", 20, 1, 30)).all();
      return {
        channel: ch.name,
        messages: rows.reverse().map((m) => {
          const reg = registerSource(ctx, {
            type: "chat", id: m.id, title: `${ch.name}: ${m.authorName}`, subtitle: `#${ch.name}`,
            url: `/app/chat?channel=${encodeURIComponent(chId)}&m=${encodeURIComponent(m.id)}`, at: m.createdAt, body: m.body,
          });
          return { sourceNumber: reg.source.n, author: m.authorName, at: reg.source.at, fenced: reg.fencedBlock };
        }),
      };
    },
  },
  {
    name: "search_contacts",
    group: "read",
    description: "Search CRM contacts by name, email, or notes.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 } },
    },
    async execute(ctx, args) {
      const q = strArg(args, "query");
      const rows = await ctx.deps.db.select().from(contacts).where(and(
        eq(contacts.orgId, ctx.orgId), isNull(contacts.deletedAt),
        q ? containsAny([contacts.name, contacts.email, contacts.notes], q) : undefined,
      )).orderBy(desc(contacts.updatedAt)).limit(numArg(args, "limit", 15, 1, 20)).all();
      return {
        items: rows.map((c) => {
          const reg = registerSource(ctx, {
            type: "contacts", id: c.id, title: c.name || c.email || c.phone || c.id, subtitle: c.email ?? c.phone ?? undefined,
            url: `/app/contacts/${encodeURIComponent(c.id)}`, at: c.lastContactAt ?? c.updatedAt,
            sourceSystem: c.source === "import" ? "Imported" : "Multies", isImported: c.source === "import", body: c.notes,
          });
          return { sourceNumber: reg.source.n, id: c.id, name: c.name, email: c.email, fenced: reg.fencedBlock };
        }),
      };
    },
  },
  {
    name: "get_contact_timeline",
    group: "read",
    description: "Read shared CRM timeline entries (and caller's own private notes) for a contact or deal.",
    parameters: {
      type: "object",
      properties: { entityType: { type: "string", enum: ["contact", "company", "deal"] }, entityId: { type: "string" } },
      required: ["entityId"],
    },
    async execute(ctx, args) {
      const entityType = (strArg(args, "entityType") || "contact") as "contact" | "company" | "deal";
      const entityId = strArg(args, "entityId");
      const rows = await ctx.deps.db.select().from(crmEntries).where(and(
        eq(crmEntries.orgId, ctx.orgId),
        eq(crmEntries.entityType, entityType),
        eq(crmEntries.entityId, entityId),
        isNull(crmEntries.deletedAt),
        or(eq(crmEntries.private, false), eq(crmEntries.createdById, ctx.userId)),
      )).orderBy(desc(crmEntries.occurredAt)).limit(20).all();
      return {
        items: rows.map((e) => {
          const reg = registerSource(ctx, {
            type: "notes", id: e.id, title: `${e.kind}: ${e.authorName || "Note"}`, subtitle: `${entityType} timeline`,
            url: entityType === "deal" ? `/app/contacts/deals?deal=${encodeURIComponent(entityId)}` : `/app/contacts/${encodeURIComponent(entityId)}`,
            at: e.occurredAt, body: e.body,
          });
          return { sourceNumber: reg.source.n, kind: e.kind, private: !!e.private, at: reg.source.at, fenced: reg.fencedBlock };
        }),
      };
    },
  },
  {
    name: "query_deals",
    group: "read",
    description: "Query CRM deals by stage or search text with exact count and total pipeline value in cents.",
    parameters: {
      type: "object",
      properties: {
        stage: { type: "string", enum: ["lead", "qualified", "proposal", "won", "lost"] },
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
    },
    async execute(ctx, args) {
      const stage = strArg(args, "stage");
      const q = strArg(args, "query");
      const conds: SQL[] = [eq(deals.orgId, ctx.orgId), isNull(deals.deletedAt)];
      if (stage) conds.push(eq(deals.stage, stage as "lead" | "qualified" | "proposal" | "won" | "lost"));
      if (q) conds.push(containsAny([deals.title, deals.closeReason], q));
      const allCond = and(...conds);
      const agg = await ctx.deps.db.select({ n: sql<number>`count(*)`, sumCents: sql<number>`coalesce(sum(${deals.valueCents}), 0)` }).from(deals).where(allCond).get();
      const rows = await ctx.deps.db.select().from(deals).where(allCond).orderBy(desc(deals.updatedAt)).limit(numArg(args, "limit", 15, 1, 25)).all();
      return {
        totalCount: Number(agg?.n ?? 0),
        totalValueCents: Number(agg?.sumCents ?? 0),
        items: rows.map((d) => {
          const reg = registerSource(ctx, {
            type: "deals", id: d.id, title: d.title, subtitle: `${d.stage} · $${Math.round(d.valueCents / 100)}`,
            url: `/app/contacts/deals?deal=${encodeURIComponent(d.id)}`, at: d.updatedAt,
            body: `Stage: ${d.stage}\nValueCents: ${d.valueCents}\nCloseReason: ${d.closeReason ?? ""}`,
          });
          return { sourceNumber: reg.source.n, id: d.id, title: d.title, stage: d.stage, valueCents: d.valueCents, fenced: reg.fencedBlock };
        }),
      };
    },
  },
  {
    name: "list_meetings",
    group: "read",
    description: "List upcoming and recent workspace meetings (hiding DM/private channel calls from non-participants).",
    parameters: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 20 } } },
    async execute(ctx, args) {
      const allowedCh = new Set((await listChannels(ctx.deps, ctx.actor)).map((c) => c.id));
      const rows = await ctx.deps.db.select().from(meetings)
        .where(and(eq(meetings.orgId, ctx.orgId), isNull(meetings.deletedAt)))
        .orderBy(desc(meetings.startsAt)).limit(numArg(args, "limit", 15, 1, 20)).all();
      const visible = rows.filter((m) => !m.channelId || allowedCh.has(m.channelId));
      return {
        items: visible.map((m) => {
          const reg = registerSource(ctx, {
            type: "meetings", id: m.id, title: m.title, subtitle: m.status, url: `/app/meetings?id=${encodeURIComponent(m.id)}`,
            at: m.startsAt, body: `Starts: ${m.startsAt.toISOString()} (${m.durationMin}m), status: ${m.status}`,
          });
          return { sourceNumber: reg.source.n, id: m.id, title: m.title, startsAt: m.startsAt.toISOString(), status: m.status };
        }),
      };
    },
  },
  {
    name: "read_meeting_notes",
    group: "read",
    description: "Read notes, summary, and action items for a specific meeting by meetingId.",
    parameters: { type: "object", properties: { meetingId: { type: "string" } }, required: ["meetingId"] },
    async execute(ctx, args) {
      const id = strArg(args, "meetingId");
      const n = await meetingNotes(ctx.deps, ctx.actor, id) as { meeting: { id: string; title: string; startsAt: string }; summary?: string | null; doc?: { plainText?: string } | null; actions?: { title: string }[] };
      const body = [n.summary ?? "", n.doc?.plainText ?? "", ...(n.actions ?? []).map((a) => `Action: ${a.title}`)].filter(Boolean).join("\n");
      const reg = registerSource(ctx, {
        type: "meetings", id: n.meeting.id, title: n.meeting.title, subtitle: "Meeting notes",
        url: `/app/meetings?id=${encodeURIComponent(n.meeting.id)}`, at: n.meeting.startsAt, body,
      }, 4_000);
      return { sourceNumber: reg.source.n, fenced: reg.fencedBlock };
    },
  },
  {
    name: "query_helpdesk_tickets",
    group: "read",
    description: "Query helpdesk support tickets by view (open, mine, unassigned, breaching, solved) and priority.",
    parameters: {
      type: "object",
      properties: { view: { type: "string", enum: ["open", "mine", "unassigned", "breaching", "solved"] }, q: { type: "string" } },
    },
    async execute(ctx, args) {
      const auth = ctx.actor as unknown as AuthContext;
      const res = await listTickets(ctx.deps, auth, {
        view: (strArg(args, "view") || "open") as "open" | "mine" | "unassigned" | "breaching" | "solved",
        limit: 40,
      });
      const q = strArg(args, "q").toLowerCase();
      const filtered = q
        ? res.tickets.filter((t) =>
            `${t.number} ${t.subject} ${t.snippet} ${t.requester.name} ${t.requester.email}`.toLowerCase().includes(q),
          )
        : res.tickets;
      return {
        totalCount: filtered.length,
        items: filtered.slice(0, 20).map((t) => {
          const reg = registerSource(ctx, {
            type: "helpdesk", id: t.id, title: `#${t.number}: ${t.subject}`, subtitle: `${t.status} · ${t.priority}`,
            url: `/app/helpdesk?ticket=${encodeURIComponent(t.id)}`, at: t.lastMessageAt, body: t.snippet,
          });
          return { sourceNumber: reg.source.n, id: t.id, number: t.number, subject: t.subject, status: t.status, priority: t.priority, fenced: reg.fencedBlock };
        }),
      };
    },
  },
  {
    name: "get_helpdesk_ticket",
    group: "read",
    description: "Read details of a single helpdesk ticket by id.",
    parameters: { type: "object", properties: { ticketId: { type: "string" } }, required: ["ticketId"] },
    async execute(ctx, args) {
      const detail = await getTicket(ctx.deps, ctx.actor as unknown as AuthContext, strArg(args, "ticketId"));
      const t = detail.ticket;
      const reg = registerSource(ctx, {
        type: "helpdesk", id: t.id, title: `#${t.number}: ${t.subject}`, subtitle: `${t.status} · ${t.priority}`,
        url: `/app/helpdesk?ticket=${encodeURIComponent(t.id)}`, at: t.lastMessageAt, body: t.snippet,
      });
      return { sourceNumber: reg.source.n, ticket: { id: t.id, number: t.number, status: t.status, priority: t.priority }, fenced: reg.fencedBlock };
    },
  },
  {
    name: "search_workspace",
    group: "read",
    description: "Broad cross-suite keyword search across mail, tasks, docs, contacts, deals, files, chat, and CRM notes.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 } },
      required: ["query"],
    },
    async execute(ctx, args) {
      const q = strArg(args, "query");
      if (!q) return { items: [] };
      const v = { kind: "actor" as const, actor: ctx.actor };
      const extra = widenWords(q).slice(0, 2);
      const pools = ctx.audienceChannelId
        ? [await (await import("../../teamai-td8")).sharedSources(ctx.deps, ctx.actor, q, ctx.audienceChannelId)]
        : await Promise.all([
        retrieveR98(ctx.deps, v, q, { limit: numArg(args, "limit", 12, 1, 20), forAi: true }),
        ...extra.map((w) => retrieveR98(ctx.deps, v, w, { limit: 6, forAi: true })),
      ]);
      const seen = new Set<string>();
      const combined = pools.flat().filter((x) => {
        const k = `${x.type}:${x.id}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }).slice(0, numArg(args, "limit", 12, 1, 20));
      return {
        items: combined.map((x) => {
          const reg = registerSource(ctx, {
            type: x.type, id: x.id, title: x.title, subtitle: x.subtitle, url: x.url, at: x.at, body: x.body,
          });
          return { sourceNumber: reg.source.n, type: x.type, id: x.id, title: reg.source.title, at: reg.source.at, flagged: !!reg.source.flagged, fenced: reg.fencedBlock };
        }),
      };
    },
  },
];
