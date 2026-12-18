/**
 * Module 12 Human Approval & Audited Receipt Execution for `ai_action_proposals`.
 * Nothing proposed by AI executes until a human clicks Apply (and confirms if high impact).
 * Every execution runs under the deciding user's own SuiteActor permissions and writes an
 * `audit_logs` receipt recording both the human decider and `agentIdentity`.
 */
import { and, desc, eq } from "drizzle-orm";
import type { AuthContext, Deps } from "../../../context";
import { aiActionProposals, mailboxes } from "../../../db/schema";
import { HttpError, forbidden, notFound } from "../../../lib/errors";
import { inIds } from "../../../lib/sql-chunks";
import { auditWithId } from "../../audit";
import { patchTicket } from "../../helpdesk";
import { storeMessage } from "../../mail/store";
import { assertMailboxAccess } from "../../team";
import { postMessage } from "../../suite/chat";
import { type SuiteActor } from "../../suite/common";
import { DEAL_STAGES, updateDeal, type DealStage } from "../../suite/contacts";
import { createDoc } from "../../suite/docs";
import { addComment, createTask, updateTask } from "../../suite/tasks";
import { createTriageItem } from "../../suite/triage";
import { executeAccountTool } from "../../integrations/service";

export interface PresentedProposal {
  id: string;
  toolName: string;
  impactTier: "standard" | "high";
  status: "pending" | "applied" | "dismissed" | "expired" | "failed";
  title: string;
  summary: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  targetType: string | null;
  targetId: string | null;
  targetUrl: string | null;
  warning: string | null;
  agentIdentity: string;
  receipt: {
    resultId: string | null;
    resultUrl: string | null;
    summary: string;
    appliedAt: string;
    actorEmail: string;
    agentIdentity: string;
    auditLogId: string | null;
  } | null;
  createdAt: string;
}

const parseJson = <T,>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};

function presentProposal(row: typeof aiActionProposals.$inferSelect): PresentedProposal {
  const prev = parseJson<{ summary?: string; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; targetUrl?: string | null; warning?: string | null }>(row.preview, {});
  const receipt = parseJson<PresentedProposal["receipt"]>(row.receipt, null);
  return {
    id: row.id,
    toolName: row.toolName,
    impactTier: row.impactTier,
    status: row.status,
    title: row.title,
    summary: prev.summary ?? row.title,
    before: prev.before ?? null,
    after: prev.after ?? null,
    targetType: row.targetType ?? null,
    targetId: row.targetId ?? null,
    targetUrl: receipt?.resultUrl ?? prev.targetUrl ?? null,
    warning: prev.warning ?? null,
    agentIdentity: row.agentIdentity,
    receipt,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function listProposalsForMessages(deps: Deps, orgId: string, userId: string, ids: string[]) {
  const grouped = new Map<string, PresentedProposal[]>();
  if (!ids.length) return grouped;
  const rows = await deps.db.select().from(aiActionProposals)
    .where(and(eq(aiActionProposals.orgId, orgId), eq(aiActionProposals.actorUserId, userId), inIds(aiActionProposals.messageId, ids)))
    .all();
  for (const row of rows) {
    if (!row.messageId) continue;
    const list = grouped.get(row.messageId) ?? [];
    list.push(presentProposal(row));
    grouped.set(row.messageId, list);
  }
  return grouped;
}

export async function listProposalsForRunIds(deps: Deps, orgId: string, runIds: string[]): Promise<Map<string, PresentedProposal[]>> {
  if (!runIds.length) return new Map();
  const rows = await deps.db.select().from(aiActionProposals)
    .where(and(eq(aiActionProposals.orgId, orgId), inIds(aiActionProposals.runId, runIds)))
    .orderBy(desc(aiActionProposals.createdAt))
    .all();
  const map = new Map<string, PresentedProposal[]>();
  for (const r of rows) {
    if (!r.runId) continue;
    const list = map.get(r.runId) ?? [];
    list.push(presentProposal(r));
    map.set(r.runId, list);
  }
  return map;
}

export async function decideProposal(
  deps: Deps,
  actor: SuiteActor,
  id: string,
  decision: "apply" | "dismiss",
  opts: { confirmed?: unknown; projectId?: unknown } = {},
): Promise<PresentedProposal> {
  if (!actor.userId) throw forbidden("Sign in to review AI proposals.");
  const row = await deps.db.select().from(aiActionProposals)
    .where(and(eq(aiActionProposals.id, id), eq(aiActionProposals.orgId, actor.orgId))).get();
  if (!row) throw notFound("Proposal");

  const isAdmin = actor.role === "owner" || actor.role === "admin";
  if (row.actorUserId !== actor.userId && !(row.runId && isAdmin)) {
    throw forbidden("You cannot decide another person's AI proposal.");
  }
  if (row.status !== "pending") {
    throw new HttpError(409, "already_decided", `This proposal was already ${row.status}.`);
  }
  const nowMs = deps.now().getTime();
  if (row.expiresAt && row.expiresAt < nowMs) {
    await deps.db.update(aiActionProposals).set({ status: "expired" }).where(eq(aiActionProposals.id, row.id));
    throw new HttpError(409, "proposal_expired", "This proposal has expired.");
  }
  if (decision === "apply" && row.impactTier === "high" && opts.confirmed !== true) {
    throw new HttpError(409, "confirmation_required", "Explicit confirmation is required for high-impact AI actions.");
  }

  const nextStatus = decision === "apply" ? "applied" : "dismissed";
  const claimed = await deps.db.update(aiActionProposals)
    .set({ status: nextStatus, decidedBy: actor.userId, decidedAt: nowMs })
    .where(and(eq(aiActionProposals.id, row.id), eq(aiActionProposals.status, "pending")))
    .returning({ id: aiActionProposals.id });
  if (!claimed.length) throw new HttpError(409, "already_decided", "This proposal was already decided.");

  const payload = parseJson<Record<string, unknown>>(row.payload, {});
  const preview = parseJson<{ targetUrl?: string | null }>(row.preview, {});
  let resultId: string | null = row.targetId ?? null;
  let resultUrl: string | null = preview.targetUrl ?? null;
  let receiptSummary = row.title;

  if (decision === "apply") {
    try {
      switch (row.toolName) {
        case "propose_triage_task": {
          const projectId = (typeof opts.projectId === "string" && opts.projectId) || (typeof payload.projectId === "string" ? payload.projectId : undefined);
          const created = await createTriageItem(deps, actor, {
            title: String(payload.title ?? row.title).slice(0, 200),
            notes: typeof payload.notes === "string" ? payload.notes : undefined,
            source: "agent",
            from: `AI agent (${row.agentIdentity})`,
            ...(projectId ? { projectId } : {}),
          }) as { id: string };
          resultId = created.id;
          resultUrl = `/app/triage?task=${encodeURIComponent(created.id)}`;
          receiptSummary = "Added to Triage for team acceptance";
          break;
        }
        case "propose_task_create": {
          const projectId = (typeof opts.projectId === "string" && opts.projectId) || (typeof payload.projectId === "string" ? payload.projectId : undefined);
          const created = await createTask(deps, actor, {
            title: String(payload.title ?? row.title).slice(0, 200),
            ...(projectId ? { projectId } : {}),
            ...(typeof payload.priority === "string" ? { priority: payload.priority as "none" | "low" | "medium" | "high" | "urgent" } : {}),
            ...(typeof payload.notes === "string" ? { notes: payload.notes } : {}),
          }) as { id: string };
          resultId = created.id;
          resultUrl = `/app/tasks?task=${encodeURIComponent(created.id)}`;
          receiptSummary = "Created active task";
          break;
        }
        case "propose_task_update": {
          const taskId = String(payload.taskId ?? row.targetId ?? "");
          await updateTask(deps, actor, taskId, (payload.patch ?? {}) as Record<string, unknown>);
          resultId = taskId;
          resultUrl = `/app/tasks?task=${encodeURIComponent(taskId)}`;
          receiptSummary = "Updated task";
          break;
        }
        case "propose_bulk_task_update": {
          const ids = Array.isArray(payload.taskIds) ? payload.taskIds.filter((x): x is string => typeof x === "string") : [];
          for (const tid of ids) await updateTask(deps, actor, tid, (payload.patch ?? {}) as Record<string, unknown>);
          resultId = ids[0] ?? null;
          resultUrl = "/app/tasks";
          receiptSummary = `Updated ${ids.length} tasks`;
          break;
        }
        case "propose_task_comment": {
          const taskId = String(payload.taskId ?? row.targetId ?? "");
          await addComment(deps, actor, taskId, String(payload.body ?? ""));
          resultId = taskId;
          resultUrl = `/app/tasks?task=${encodeURIComponent(taskId)}`;
          receiptSummary = "Added comment to task";
          break;
        }
        case "propose_deal_update": {
          const dealId = String(payload.dealId ?? row.targetId ?? "");
          const patch = (payload.patch ?? {}) as { stage?: string; closeReason?: string };
          const validStage = DEAL_STAGES.some((s) => s.id === patch.stage) ? (patch.stage as DealStage) : undefined;
          await updateDeal(deps, actor, dealId, {
            ...(validStage ? { stage: validStage } : {}),
            ...(typeof patch.closeReason === "string" ? { closeReason: patch.closeReason } : {}),
          });
          resultId = dealId;
          resultUrl = `/app/contacts/deals?deal=${encodeURIComponent(dealId)}`;
          receiptSummary = "Updated deal";
          break;
        }
        case "propose_doc_draft": {
          const created = await createDoc(deps, actor, {
            title: String(payload.title ?? "AI Draft"),
            text: String(payload.text ?? ""),
          }) as { id: string };
          resultId = created.id;
          resultUrl = `/app/docs/${encodeURIComponent(created.id)}`;
          receiptSummary = "Created workspace doc";
          break;
        }
        case "propose_helpdesk_update": {
          const ticketId = String(payload.ticketId ?? row.targetId ?? "");
          await patchTicket(deps, actor as unknown as AuthContext, ticketId, (payload.patch ?? {}) as Record<string, unknown>);
          resultId = ticketId;
          resultUrl = `/app/helpdesk?ticket=${encodeURIComponent(ticketId)}`;
          receiptSummary = "Updated helpdesk ticket";
          break;
        }
        case "propose_memory_note": {
          const { addMemory } = await import("../../teamai-td8");
          const created = await addMemory(deps, actor, { text: payload.text, scope: payload.scope });
          resultId = created.id;
          resultUrl = "/app/ai?tab=memory";
          receiptSummary = "Saved AI memory note";
          break;
        }
        case "propose_mail_draft": {
          const mbId = String(payload.mailboxId ?? row.targetId ?? "");
          const mb = await deps.db.select().from(mailboxes).where(and(eq(mailboxes.id, mbId), eq(mailboxes.orgId, actor.orgId))).get();
          if (!mb) throw notFound("Mailbox");
          await assertMailboxAccess(deps.db, actor as unknown as AuthContext, mb.id, "send");
          const msgId = await storeMessage(deps.db, {
            bodyStore: deps.bodyStore,
            orgId: actor.orgId,
            mailboxId: mb.id,
            folder: "drafts",
            from: { address: mb.address, name: mb.displayName },
            to: [{ address: String(payload.to ?? "") }],
            subject: String(payload.subject ?? ""),
            text: String(payload.text ?? ""),
            date: deps.now(),
            isRead: true,
            sentByUserId: actor.userId,
          });
          resultId = msgId;
          resultUrl = `/app/mail?mailbox=${encodeURIComponent(mb.id)}&folder=drafts&m=${encodeURIComponent(msgId)}`;
          receiptSummary = "Saved email draft";
          break;
        }
        case "propose_channel_post": {
          const chId = String(payload.channelId ?? row.targetId ?? "");
          const posted = await postMessage(deps, { ...actor, name: `${actor.name} (via AI)` }, chId, { body: String(payload.body ?? "") });
          resultId = posted.id;
          resultUrl = `/app/chat?channel=${encodeURIComponent(chId)}&m=${encodeURIComponent(posted.id)}`;
          receiptSummary = "Posted message to channel";
          break;
        }
        case "propose_connected_app_action": {
          const accountId = String(payload.accountId ?? row.targetId ?? "");
          const toolSlug = String(payload.toolSlug ?? "");
          const toolArgs = (payload.args && typeof payload.args === "object" && !Array.isArray(payload.args))
            ? (payload.args as Record<string, unknown>)
            : {};
          const res = await executeAccountTool(deps, actor as unknown as AuthContext, accountId, toolSlug, toolArgs);
          if (!res.ok) throw new HttpError(502, "app_action_failed", res.error ?? "Connected app action failed.");
          resultId = accountId;
          resultUrl = "/app/settings/apps";
          receiptSummary = `Executed ${toolSlug}`;
          break;
        }
        default:
          throw new HttpError(400, "unsupported_proposal", `Unsupported proposal tool ${row.toolName}`);
      }
    } catch (err) {
      await deps.db.update(aiActionProposals).set({ status: "pending", decidedBy: null, decidedAt: null }).where(eq(aiActionProposals.id, row.id));
      throw err;
    }
  }

  const auditLogId = await auditWithId(deps.db, {
    orgId: actor.orgId,
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action: decision === "apply" ? "ai.proposal_applied" : "ai.proposal_dismissed",
    targetType: row.targetType ?? "ai_proposal",
    targetId: resultId ?? row.id,
    metadata: {
      proposalId: row.id,
      agentIdentity: row.agentIdentity,
      toolName: row.toolName,
      impactTier: row.impactTier,
      resultId,
    },
  });

  const receiptObj = decision === "apply"
    ? {
        resultId,
        resultUrl,
        summary: receiptSummary,
        appliedAt: new Date(nowMs).toISOString(),
        actorEmail: actor.email,
        agentIdentity: row.agentIdentity,
        auditLogId,
      }
    : null;

  await deps.db.update(aiActionProposals).set({
    receipt: receiptObj ? JSON.stringify(receiptObj) : null,
    auditLogId,
  }).where(eq(aiActionProposals.id, row.id));

  const updated = await deps.db.select().from(aiActionProposals).where(eq(aiActionProposals.id, row.id)).get();
  return presentProposal(updated!);
}
