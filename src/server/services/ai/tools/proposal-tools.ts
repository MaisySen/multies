/**
 * Module 12 Workspace AI Write-Proposal Tools.
 * These tools NEVER mutate records directly: they store a structured Action Preview Card
 * in `ai_action_proposals` that requires explicit human click (and extra confirmation for
 * high-impact actions) before execution and audit logging.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { aiActionProposals, deals, mailboxes, projects, tasks } from "../../../db/schema";
import { newId } from "../../../lib/crypto";
import { HttpError } from "../../../lib/errors";
import { callerWho, canOpen } from "../../mail-access-priv1a";
import { openableR98 } from "../../search-r98";
import { visibleChannel } from "../../suite/chat";
import { scopeOf } from "../../suite/common";
import { assertCanPostInDm } from "../../suite/reports-r35";
import { boolArg, strArg, type ProposalSummary, type ToolContext, type WorkspaceTool } from "./types";
import type { WorkspaceRole } from "@/shared/roles";

const PROPOSAL_TTL_MS = 24 * 60 * 60_000;

export async function createProposalRow(
  ctx: ToolContext,
  opts: {
    toolName: string;
    impactTier: "standard" | "high";
    targetType: string | null;
    targetId: string | null;
    title: string;
    summary: string;
    targetUrl: string | null;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    warning?: string | null;
    payload: Record<string, unknown>;
  },
): Promise<Record<string, unknown>> {
  const id = newId("aip");
  const now = ctx.deps.now().getTime();
  const preview = {
    summary: opts.summary,
    before: opts.before ?? null,
    after: opts.after ?? null,
    targetUrl: opts.targetUrl,
    warning: opts.warning ?? null,
  };
  await ctx.deps.db.insert(aiActionProposals).values({
    id,
    orgId: ctx.orgId,
    threadId: ctx.threadId ?? null,
    messageId: ctx.messageId ?? null,
    runId: ctx.runId ?? null,
    actorUserId: ctx.userId,
    agentIdentity: ctx.agentIdentity,
    toolName: opts.toolName,
    impactTier: opts.impactTier,
    targetType: opts.targetType,
    targetId: opts.targetId,
    title: opts.title.slice(0, 200),
    preview: JSON.stringify(preview),
    payload: JSON.stringify(opts.payload),
    status: "pending",
    expiresAt: now + PROPOSAL_TTL_MS,
    createdAt: now,
  });

  const item: ProposalSummary = {
    id,
    toolName: opts.toolName,
    impactTier: opts.impactTier,
    title: opts.title,
    summary: opts.summary,
    targetType: opts.targetType,
    targetId: opts.targetId,
    targetUrl: opts.targetUrl,
    warning: opts.warning ?? null,
    status: "pending",
    before: opts.before ?? null,
    after: opts.after ?? null,
  };
  ctx.createdProposals.push(item);

  return {
    proposalId: id,
    impactTier: opts.impactTier,
    requiresHumanApproval: true,
    requiresExplicitConfirm: opts.impactTier === "high",
    preview,
  };
}

async function sourcesContainPrivateData(ctx: ToolContext): Promise<boolean> {
  if (!ctx.collectedSources.length) return false;
  const refs = ctx.collectedSources
    .filter((s) => s.type !== "meetings" && s.type !== "tables" && s.type !== "helpdesk")
    .map((s) => ({ type: s.type as "mail" | "tasks" | "docs" | "contacts" | "deals" | "files" | "chat" | "notes", id: s.id }));
  if (!refs.length) return ctx.collectedSources.some((s) => s.type === "helpdesk");
  const others = await ctx.deps.db.all<{ id: string; email: string; name: string | null; role: WorkspaceRole }>(
    sql`select u.id, u.email, u.name, m.role from members m join users u on u.id = m.user_id
        where m.organization_id = ${ctx.orgId} and u.id != ${ctx.userId} and m.kind = 'human' limit 50`,
  );
  for (const o of others) {
    const ok = await openableR98(ctx.deps, { kind: "actor", actor: { orgId: ctx.orgId, userId: o.id, email: o.email, name: o.name ?? o.email, role: o.role } }, refs);
    if (refs.some((r) => !ok.has(`${r.type}:${r.id}`))) return true;
  }
  return false;
}

export const PROPOSAL_TOOLS: WorkspaceTool[] = [
  {
    name: "propose_triage_task",
    group: "propose",
    impact: "standard",
    description: "Propose a new task into Triage for human review before publishing (DEFAULT when AI suggests creating a task).",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        notes: { type: "string" },
        projectId: { type: "string" },
      },
      required: ["title"],
    },
    async execute(ctx, args) {
      const title = strArg(args, "title", 200);
      if (!title) return { error: "title is required" };
      const notes = strArg(args, "notes", 2_000);
      const projectId = strArg(args, "projectId", 80) || null;
      return createProposalRow(ctx, {
        toolName: "propose_triage_task",
        impactTier: "standard",
        targetType: "triage",
        targetId: null,
        title: `Send to Triage: ${title}`,
        summary: "Creates a pending item in Triage (requires human accept before becoming an active task).",
        targetUrl: "/app/triage",
        after: { triageState: "pending", title, ...(projectId ? { projectId } : {}) },
        payload: { title, notes, ...(projectId ? { projectId } : {}) },
      });
    },
  },
  {
    name: "propose_task_create",
    group: "propose",
    impact: "standard",
    description: "Propose creating a task directly in a named project when the user explicitly requests creating an active task instead of Triage.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        projectId: { type: "string" },
        priority: { type: "string", enum: ["none", "low", "medium", "high", "urgent"] },
        notes: { type: "string" },
      },
      required: ["title"],
    },
    async execute(ctx, args) {
      const title = strArg(args, "title", 200);
      if (!title) return { error: "title is required" };
      const projectId = strArg(args, "projectId", 80) || null;
      const proj = projectId
        ? await ctx.deps.db
            .select({ id: projects.id, name: projects.name })
            .from(projects)
            .where(and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId), isNull(projects.deletedAt)))
            .get()
        : null;
      if (projectId && !proj) return { error: "Project not found." };
      return createProposalRow(ctx, {
        toolName: "propose_task_create",
        impactTier: "standard",
        targetType: "task",
        targetId: null,
        title: `Create task: ${title}`,
        summary: proj ? `Creates active task in ${proj.name}` : "Creates active task in workspace project",
        targetUrl: null,
        after: { title, projectId, priority: strArg(args, "priority") || "none" },
        payload: { title, projectId, priority: strArg(args, "priority") || undefined, notes: strArg(args, "notes", 2_000) || undefined },
      });
    },
  },
  {
    name: "propose_task_update",
    group: "propose",
    impact: "standard",
    description: "Propose updating an existing task's status, priority, assigneeId, or notes.",
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string" },
        status: { type: "string", enum: ["todo", "doing", "done"] },
        priority: { type: "string", enum: ["none", "low", "medium", "high", "urgent"] },
        assigneeId: { type: "string" },
        notes: { type: "string" },
      },
      required: ["taskId"],
    },
    async execute(ctx, args) {
      const taskId = strArg(args, "taskId", 100);
      const t = await ctx.deps.db.select().from(tasks).where(eq(tasks.id, taskId)).get();
      if (!t || t.orgId !== ctx.orgId) return { error: "Task not found." };
      const patch: Record<string, unknown> = {};
      if (strArg(args, "status")) patch.status = strArg(args, "status");
      if (strArg(args, "priority")) patch.priority = strArg(args, "priority");
      if (strArg(args, "assigneeId")) patch.assignee = { type: "member", id: strArg(args, "assigneeId") };
      if (strArg(args, "notes")) patch.notes = strArg(args, "notes", 2_000);
      return createProposalRow(ctx, {
        toolName: "propose_task_update",
        impactTier: "standard",
        targetType: "task",
        targetId: t.id,
        title: `Update task: ${t.title}`,
        summary: `Proposes changes to ${t.title}`,
        targetUrl: `/app/tasks?task=${encodeURIComponent(t.id)}`,
        before: { status: t.status, priority: t.priority },
        after: patch,
        payload: { taskId: t.id, patch },
      });
    },
  },
  {
    name: "propose_task_comment",
    group: "propose",
    impact: "standard",
    description: "Propose adding a comment to a task.",
    parameters: {
      type: "object",
      properties: { taskId: { type: "string" }, body: { type: "string" } },
      required: ["taskId", "body"],
    },
    async execute(ctx, args) {
      const taskId = strArg(args, "taskId", 100);
      const body = strArg(args, "body", 2_000);
      const t = await ctx.deps.db.select().from(tasks).where(eq(tasks.id, taskId)).get();
      if (!t || t.orgId !== ctx.orgId) return { error: "Task not found." };
      return createProposalRow(ctx, {
        toolName: "propose_task_comment",
        impactTier: "standard",
        targetType: "task",
        targetId: t.id,
        title: `Comment on ${t.title}`,
        summary: body.slice(0, 140),
        targetUrl: `/app/tasks?task=${encodeURIComponent(t.id)}`,
        after: { body },
        payload: { taskId: t.id, body },
      });
    },
  },
  {
    name: "propose_deal_update",
    group: "propose",
    impact: "standard",
    description: "Propose moving a CRM deal stage or updating its value/closeReason.",
    parameters: {
      type: "object",
      properties: {
        dealId: { type: "string" },
        stage: { type: "string", enum: ["lead", "qualified", "proposal", "won", "lost"] },
        closeReason: { type: "string" },
      },
      required: ["dealId"],
    },
    async execute(ctx, args) {
      const dealId = strArg(args, "dealId", 100);
      const d = await ctx.deps.db.select().from(deals).where(eq(deals.id, dealId)).get();
      if (!d || d.orgId !== ctx.orgId) return { error: "Deal not found." };
      const patch = {
        ...(strArg(args, "stage") ? { stage: strArg(args, "stage") } : {}),
        ...(strArg(args, "closeReason") ? { closeReason: strArg(args, "closeReason") } : {}),
      };
      return createProposalRow(ctx, {
        toolName: "propose_deal_update",
        impactTier: "standard",
        targetType: "deal",
        targetId: d.id,
        title: `Update deal: ${d.title}`,
        summary: `Stage: ${d.stage} -> ${patch.stage ?? d.stage}`,
        targetUrl: `/app/contacts/deals?deal=${encodeURIComponent(d.id)}`,
        before: { stage: d.stage },
        after: patch,
        payload: { dealId: d.id, patch },
      });
    },
  },
  {
    name: "propose_doc_draft",
    group: "propose",
    impact: "standard",
    description: "Propose saving a new workspace Doc draft. Flags private source warnings automatically.",
    parameters: {
      type: "object",
      properties: { title: { type: "string" }, text: { type: "string" } },
      required: ["title", "text"],
    },
    async execute(ctx, args) {
      const title = strArg(args, "title", 180);
      const text = strArg(args, "text", 8_000);
      const hasPrivate = await sourcesContainPrivateData(ctx);
      return createProposalRow(ctx, {
        toolName: "propose_doc_draft",
        impactTier: hasPrivate ? "high" : "standard",
        targetType: "doc",
        targetId: null,
        title: `Create Doc: ${title}`,
        summary: `${text.length} characters ready to save to Docs`,
        targetUrl: "/app/docs",
        warning: hasPrivate ? "Workspace Docs are visible to every workspace member, and this answer read private mail or chat sources." : null,
        after: { title },
        payload: { title, text, share: boolArg(args, "share", false) },
      });
    },
  },
  {
    name: "propose_helpdesk_update",
    group: "propose",
    impact: "standard",
    description: "Propose changing a helpdesk ticket's status or priority.",
    parameters: {
      type: "object",
      properties: {
        ticketId: { type: "string" },
        status: { type: "string", enum: ["open", "pending", "on_hold", "solved"] },
        priority: { type: "string", enum: ["low", "normal", "high", "urgent"] },
      },
      required: ["ticketId"],
    },
    async execute(ctx, args) {
      const ticketId = strArg(args, "ticketId", 100);
      const patch = {
        ...(strArg(args, "status") ? { status: strArg(args, "status") } : {}),
        ...(strArg(args, "priority") ? { priority: strArg(args, "priority") } : {}),
      };
      return createProposalRow(ctx, {
        toolName: "propose_helpdesk_update",
        impactTier: "standard",
        targetType: "helpdesk",
        targetId: ticketId,
        title: `Update Helpdesk ticket`,
        summary: JSON.stringify(patch),
        targetUrl: `/app/helpdesk?ticket=${encodeURIComponent(ticketId)}`,
        after: patch,
        payload: { ticketId, patch },
      });
    },
  },
  {
    name: "propose_memory_note",
    group: "propose",
    impact: "standard",
    description: "Propose saving a Team AI memory note (requires human approval).",
    parameters: {
      type: "object",
      properties: { text: { type: "string" }, scope: { type: "string", enum: ["workspace", "personal"] } },
      required: ["text"],
    },
    async execute(ctx, args) {
      const text = strArg(args, "text", 300);
      const scope = strArg(args, "scope") === "personal" ? "personal" : "workspace";
      return createProposalRow(ctx, {
        toolName: "propose_memory_note",
        impactTier: "standard",
        targetType: "memory",
        targetId: null,
        title: `Save ${scope} memory`,
        summary: text,
        targetUrl: "/app/ai?tab=memory",
        after: { scope, text },
        payload: { text, scope },
      });
    },
  },
  {
    name: "propose_mail_draft",
    group: "propose",
    impact: "high",
    description: "Propose saving an email draft in Drafts (never sends automatically; requires explicit high-impact confirmation).",
    parameters: {
      type: "object",
      properties: {
        mailboxId: { type: "string" },
        to: { type: "string" },
        subject: { type: "string" },
        text: { type: "string" },
      },
      required: ["mailboxId", "to", "subject", "text"],
    },
    async execute(ctx, args) {
      const mailboxId = strArg(args, "mailboxId");
      if (!mailboxId) return { error: "Mailbox not found." };
      const mb = await ctx.deps.db
        .select({ id: mailboxes.id, address: mailboxes.address })
        .from(mailboxes)
        .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.orgId, ctx.orgId)))
        .get();
      if (!mb) return { error: "Mailbox not found." };
      if (!ctx.actor.system) {
        if (ctx.actor.agentId) {
          const scope = await scopeOf(ctx.deps, ctx.actor);
          if (scope && !scope.includes(mb.id)) return { error: "Mailbox not found." };
        } else {
          const who = callerWho(ctx.actor);
          if (!(await canOpen(ctx.deps.db, who, mb.id, "send"))) {
            return {
              error: (await canOpen(ctx.deps.db, who, mb.id, "read"))
                ? "This mailbox was shared with you without Send as."
                : "Mailbox not found.",
            };
          }
        }
      }
      const to = strArg(args, "to");
      const subject = strArg(args, "subject", 200);
      const text = strArg(args, "text", 4_000);
      return createProposalRow(ctx, {
        toolName: "propose_mail_draft",
        impactTier: "high",
        targetType: "mail",
        targetId: mb.id,
        title: `Save email draft: ${subject}`,
        summary: `To ${to} from ${mb.address} (saved to Drafts only, never sent automatically)`,
        targetUrl: `/app/mail?mailbox=${encodeURIComponent(mb.id)}&folder=drafts`,
        warning: "Saves an email draft in the selected mailbox. Verify recipient and contents before applying.",
        after: { to, subject },
        payload: { mailboxId: mb.id, to, subject, text },
      });
    },
  },
  {
    name: "propose_channel_post",
    group: "propose",
    impact: "high",
    description: "Propose posting a message to a team chat channel (requires explicit high-impact confirmation).",
    parameters: {
      type: "object",
      properties: { channelId: { type: "string" }, body: { type: "string" } },
      required: ["channelId", "body"],
    },
    async execute(ctx, args) {
      const channelId = strArg(args, "channelId");
      if (!channelId) return { error: "Channel not found." };
      const body = strArg(args, "body", 3_000);
      let ch: Awaited<ReturnType<typeof visibleChannel>>;
      try {
        ch = await visibleChannel(ctx.deps, ctx.actor, channelId);
        await assertCanPostInDm(ctx.deps, ch, (ctx.actor.agentId || ctx.actor.apiKeyId) ? null : ctx.actor.userId);
      } catch (err) {
        if (err instanceof HttpError && err.code === "blocked") return { error: err.message };
        return { error: "Channel not found." };
      }
      if (ch.archived) return { error: "This channel is archived." };
      const hasPrivate = await sourcesContainPrivateData(ctx);
      return createProposalRow(ctx, {
        toolName: "propose_channel_post",
        impactTier: "high",
        targetType: "chat",
        targetId: ch.id,
        title: `Post update to #${ch.name || "channel"}`,
        summary: body.slice(0, 140),
        targetUrl: `/app/chat?channel=${encodeURIComponent(ch.id)}`,
        warning: hasPrivate
          ? `Channel #${ch.name} members may not have access to some private sources read in this session.`
          : `Posts a visible message in #${ch.name}.`,
        after: { channelId: ch.id, body },
        payload: { channelId: ch.id, body },
      });
    },
  },
  {
    name: "propose_bulk_task_update",
    group: "propose",
    impact: "high",
    description: "Propose updating up to 20 tasks at once (requires explicit high-impact confirmation).",
    parameters: {
      type: "object",
      properties: {
        taskIds: { type: "array", items: { type: "string" } },
        status: { type: "string", enum: ["todo", "doing", "done"] },
        priority: { type: "string", enum: ["none", "low", "medium", "high", "urgent"] },
      },
      required: ["taskIds"],
    },
    async execute(ctx, args) {
      const rawIds = Array.isArray(args.taskIds) ? args.taskIds.filter((x): x is string => typeof x === "string").slice(0, 20) : [];
      if (!rawIds.length) return { error: "At least one taskId is required." };
      const patch = {
        ...(strArg(args, "status") ? { status: strArg(args, "status") } : {}),
        ...(strArg(args, "priority") ? { priority: strArg(args, "priority") } : {}),
      };
      return createProposalRow(ctx, {
        toolName: "propose_bulk_task_update",
        impactTier: "high",
        targetType: "task",
        targetId: rawIds[0],
        title: `Bulk update ${rawIds.length} tasks`,
        summary: `Sets ${JSON.stringify(patch)} on ${rawIds.length} tasks`,
        targetUrl: "/app/tasks",
        warning: `Will update ${rawIds.length} tasks once confirmed.`,
        after: { count: rawIds.length, ...patch },
        payload: { taskIds: rawIds, patch },
      });
    },
  },
];
