/**
 * Wave P (Module 13): Direct ClickUp List & Notion Database live API work sync.
 * Tokens are encrypted at rest with AES-GCM (encryptSecret), never returned in API responses,
 * only managed by signed-in workspace admins, and strictly call fixed upstream hosts.
 */
import { and, desc, eq, isNull, max, sql } from "drizzle-orm";
import type { AuthContext, Deps } from "../context";
import { runBatch } from "../db";
import { members, projects, tasks, usageCounters, users, workSyncConnections, workSyncRuns } from "../db/schema";
import { isPersonSession, type CallerLike } from "../lib/actor-kind";
import { decryptSecret, encryptSecret, newId } from "../lib/crypto";
import { badRequest, forbidden, HttpError, notFound } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { assertWritable, createdBy, recordWrite, sortableId, type SuiteActor } from "./suite/common";
import { claimNumbers } from "./suite/project-counter";
import { createProject, DEFAULT_STATUSES, getProject, machineTriage } from "./suite/tasks";
import { machineTriageAlways } from "./suite/triage-settings";
import { DAILY_TASK_CAP } from "./work-import/service";
import { writeBudget } from "./write-budget";

export type WorkSyncProvider = "clickup" | "notion";
export type SyncCategory = "todo" | "doing" | "done";
export type SyncPriority = "none" | "low" | "medium" | "high" | "urgent";

export interface NormalizedSyncItem {
  externalId: string;
  title: string;
  description: string;
  statusName: string;
  category: SyncCategory;
  priority: SyncPriority;
  due: Date | null;
  start: Date | null;
  labels: string[];
  assigneeHints: string[];
  url: string | null;
}

export interface SyncRunSummary {
  fetched: number;
  created: number;
  updated: number;
  skipped: number;
  stopped: null | "daily_cap" | "write_budget";
}

const COUNTER_METRIC = "work_import_tasks";
const SOURCE_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;
const dayOf = (d: Date) => `day:${d.toISOString().slice(0, 10)}`;

function requireSyncAdmin(auth: AuthContext) {
  const caller = auth as AuthContext & CallerLike & { scope?: string };
  if (caller.agentId) throw new HttpError(403, "agent_key_scope", "Agent API keys cannot manage work sync.");
  if (caller.scope === "read") throw new HttpError(403, "read_only_key", "Read-only keys cannot manage work sync.");
  if (!isPersonSession(caller)) throw forbidden("Sign in as a workspace admin to manage external sync connections.");
  if (auth.role !== "owner" && auth.role !== "admin") {
    throw forbidden("Only workspace owners and admins can manage external sync connections.");
  }
}

export function cleanSourceId(provider: WorkSyncProvider, raw: string): string {
  const s = raw.trim();
  const clean = provider === "notion" ? s.replace(/-/g, "") : s;
  if (!SOURCE_ID_RE.test(clean)) {
    throw badRequest(
      provider === "clickup"
        ? "Enter a valid ClickUp List ID (letters, numbers, hyphen or underscore)."
        : "Enter a valid Notion Database ID (32 hex characters or UUID).",
    );
  }
  return s;
}

function categoryFromStatus(name: string, typeHint?: string): SyncCategory {
  const t = (typeHint ?? "").trim().toLowerCase();
  if (t === "closed" || t === "done" || t === "complete") return "done";
  const s = name.trim().toLowerCase();
  if (/(done|complete|closed|resolved|shipped|cancelled|canceled)/.test(s)) return "done";
  if (/(progress|doing|review|qa|testing|active|blocked|started|working)/.test(s)) return "doing";
  return "todo";
}

function priorityFromRaw(raw: string | null | undefined): SyncPriority {
  const p = (raw ?? "").trim().toLowerCase();
  if (!p) return "none";
  if (p === "1" || p.includes("urgent") || p === "critical" || p === "p0") return "urgent";
  if (p === "2" || p.includes("high") || p === "p1") return "high";
  if (p === "3" || p.includes("normal") || p.includes("medium") || p === "p2") return "medium";
  if (p === "4" || p.includes("low") || p === "p3") return "low";
  return "none";
}

function dateFromUnknown(v: unknown): Date | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) {
    const ms = s.length === 10 ? Number(s) * 1000 : Number(s);
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Pure normalizer for ClickUp GET /api/v2/list/:listId/task JSON response. */
export function normalizeClickUpTasks(raw: unknown): NormalizedSyncItem[] {
  const obj = (raw && typeof raw === "object" ? raw : {}) as { tasks?: unknown[] };
  const list = Array.isArray(obj.tasks) ? obj.tasks : [];
  const out: NormalizedSyncItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const t = entry as Record<string, unknown>;
    const id = typeof t.id === "string" && t.id.trim() ? t.id.trim() : null;
    const title = typeof t.name === "string" && t.name.trim() ? t.name.trim().slice(0, 300) : null;
    if (!id || !title) continue;
    const stObj = (t.status && typeof t.status === "object" ? t.status : {}) as { status?: string; type?: string };
    const statusName = typeof stObj.status === "string" && stObj.status.trim() ? stObj.status.trim().slice(0, 60) : "To do";
    const category = categoryFromStatus(statusName, stObj.type);
    const priObj = (t.priority && typeof t.priority === "object" ? t.priority : {}) as { priority?: string };
    const assignees = Array.isArray(t.assignees)
      ? t.assignees
          .map((a) => (a && typeof a === "object" ? ((a as { email?: string; username?: string }).email || (a as { username?: string }).username || "") : ""))
          .filter(Boolean)
      : [];
    const tags = Array.isArray(t.tags)
      ? t.tags.map((g) => (g && typeof g === "object" ? String((g as { name?: string }).name ?? "").trim() : "")).filter(Boolean).slice(0, 12)
      : [];
    const descText = typeof t.text_content === "string" && t.text_content.trim()
      ? t.text_content.trim()
      : typeof t.description === "string"
        ? t.description.trim()
        : "";
    out.push({
      externalId: id,
      title,
      description: descText.slice(0, 10_000),
      statusName,
      category,
      priority: priorityFromRaw(priObj.priority),
      due: dateFromUnknown(t.due_date),
      start: dateFromUnknown(t.start_date),
      labels: tags,
      assigneeHints: assignees,
      url: typeof t.url === "string" ? t.url : null,
    });
  }
  return out;
}

function notionRichText(arr: unknown): string {
  if (!Array.isArray(arr)) return "";
  return arr.map((x) => (x && typeof x === "object" ? String((x as { plain_text?: string }).plain_text ?? "") : "")).join("").trim();
}

/** Pure normalizer for Notion POST /v1/databases/:id/query JSON response. */
export function normalizeNotionPages(raw: unknown): NormalizedSyncItem[] {
  const obj = (raw && typeof raw === "object" ? raw : {}) as { results?: unknown[] };
  const list = Array.isArray(obj.results) ? obj.results : [];
  const out: NormalizedSyncItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const p = entry as Record<string, unknown>;
    const id = typeof p.id === "string" && p.id.trim() ? p.id.trim() : null;
    const props = (p.properties && typeof p.properties === "object" ? p.properties : {}) as Record<string, Record<string, unknown>>;
    if (!id) continue;

    let title = "";
    let statusName = "To do";
    let priority: SyncPriority = "none";
    let due: Date | null = null;
    let start: Date | null = null;
    const labels: string[] = [];
    const assigneeHints: string[] = [];
    const noteParts: string[] = [];

    for (const [propName, val] of Object.entries(props)) {
      if (!val || typeof val !== "object") continue;
      const type = String(val.type ?? "");
      const lower = propName.toLowerCase();
      if (type === "title") {
        title = notionRichText(val.title).slice(0, 300);
      } else if (type === "status") {
        const st = val.status as { name?: string } | null;
        if (st?.name) statusName = st.name.trim().slice(0, 60);
      } else if (type === "select") {
        const sel = val.select as { name?: string } | null;
        if (!sel?.name) continue;
        if (lower.includes("priority") || lower.includes("sev")) priority = priorityFromRaw(sel.name);
        else if (lower.includes("status") || lower.includes("stage") || lower.includes("state")) statusName = sel.name.trim().slice(0, 60);
        else if (labels.length < 12) labels.push(sel.name.trim());
      } else if (type === "multi_select" && Array.isArray(val.multi_select)) {
        for (const opt of val.multi_select) {
          if (opt && typeof opt === "object" && typeof (opt as { name?: string }).name === "string" && labels.length < 12) {
            labels.push(String((opt as { name: string }).name).trim());
          }
        }
      } else if (type === "date" && val.date && typeof val.date === "object") {
        const d = val.date as { start?: string; end?: string };
        const s = dateFromUnknown(d.start);
        const e = dateFromUnknown(d.end);
        if (lower.includes("start")) start = s;
        else if (lower.includes("due") || lower.includes("deadline") || !due) {
          due = e ?? s;
          if (!start && e && s) start = s;
        }
      } else if (type === "people" && Array.isArray(val.people)) {
        for (const u of val.people) {
          if (!u || typeof u !== "object") continue;
          const pu = u as { name?: string; person?: { email?: string } };
          const hint = pu.person?.email || pu.name || "";
          if (hint) assigneeHints.push(hint);
        }
      } else if (type === "checkbox" && lower.includes("done") && val.checkbox === true) {
        statusName = "Done";
      } else if (type === "rich_text") {
        const txt = notionRichText(val.rich_text);
        if (txt) noteParts.push(`${propName}: ${txt}`);
      }
    }

    if (!title) title = `Notion item ${id.slice(0, 8)}`;
    const url = typeof p.url === "string" ? p.url : null;
    if (url) noteParts.push(`Source: ${url}`);
    out.push({
      externalId: id,
      title,
      description: noteParts.join("\n").slice(0, 10_000),
      statusName,
      category: categoryFromStatus(statusName),
      priority,
      due,
      start,
      labels: [...new Set(labels)].slice(0, 12),
      assigneeHints,
      url,
    });
  }
  return out;
}

async function importKeyFor(provider: WorkSyncProvider, sourceId: string, externalId: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${provider}|${sourceId}|${externalId}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `${provider}:${[...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function fetchUpstream(deps: Deps, provider: WorkSyncProvider, sourceId: string, token: string): Promise<NormalizedSyncItem[]> {
  if (provider === "clickup") {
    const url = `https://api.clickup.com/api/v2/list/${encodeURIComponent(sourceId)}/task?include_closed=true&subtasks=true&page=0`;
    const res = await deps.fetch(url, {
      method: "GET",
      headers: { Authorization: token, Accept: "application/json" },
    });
    if (!res.ok) {
      throw new HttpError(502, "upstream_error", `ClickUp API returned status ${res.status}. Check the token and List ID.`);
    }
    const json = (await res.json()) as unknown;
    return normalizeClickUpTasks(json);
  }
  const url = `https://api.notion.com/v1/databases/${encodeURIComponent(sourceId)}/query`;
  const res = await deps.fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ page_size: 100 }),
  });
  if (!res.ok) {
    throw new HttpError(502, "upstream_error", `Notion API returned status ${res.status}. Check the integration token and Database ID.`);
  }
  const json = (await res.json()) as unknown;
  return normalizeNotionPages(json);
}

function presentConnection(c: typeof workSyncConnections.$inferSelect) {
  let lastSummary: SyncRunSummary | null = null;
  if (c.lastSummaryJson) {
    try { lastSummary = JSON.parse(c.lastSummaryJson) as SyncRunSummary; } catch { lastSummary = null; }
  }
  return {
    id: c.id,
    provider: c.provider,
    name: c.name,
    sourceId: c.sourceId,
    targetProjectId: c.targetProjectId,
    tokenHint: c.tokenHint,
    status: c.status,
    lastSyncedAt: c.lastSyncedAt ? new Date(c.lastSyncedAt).toISOString() : null,
    lastError: c.lastError,
    lastSummary,
    createdAt: new Date(c.createdAt).toISOString(),
    updatedAt: new Date(c.updatedAt).toISOString(),
  };
}

export async function listWorkSyncConnections(deps: Deps, auth: AuthContext) {
  requireSyncAdmin(auth);
  const rows = await deps.db
    .select()
    .from(workSyncConnections)
    .where(eq(workSyncConnections.orgId, auth.orgId))
    .orderBy(desc(workSyncConnections.updatedAt));
  return { connections: rows.map(presentConnection) };
}

export async function listWorkSyncRuns(deps: Deps, auth: AuthContext, connectionId: string) {
  requireSyncAdmin(auth);
  const conn = await deps.db
    .select({ id: workSyncConnections.id })
    .from(workSyncConnections)
    .where(and(eq(workSyncConnections.id, connectionId), eq(workSyncConnections.orgId, auth.orgId)))
    .get();
  if (!conn) throw notFound("Sync connection");
  const rows = await deps.db
    .select()
    .from(workSyncRuns)
    .where(and(eq(workSyncRuns.connectionId, connectionId), eq(workSyncRuns.orgId, auth.orgId)))
    .orderBy(desc(workSyncRuns.startedAt))
    .limit(20);
  return {
    runs: rows.map((r) => ({
      id: r.id,
      status: r.status,
      fetchedCount: r.fetchedCount,
      createdCount: r.createdCount,
      updatedCount: r.updatedCount,
      skippedCount: r.skippedCount,
      errorMessage: r.errorMessage,
      startedAt: new Date(r.startedAt).toISOString(),
      finishedAt: new Date(r.finishedAt).toISOString(),
    })),
  };
}

export async function createWorkSyncConnection(
  deps: Deps,
  auth: AuthContext,
  input: { provider: WorkSyncProvider; name: string; sourceId: string; token: string; targetProjectId?: string | null },
  ip?: string | null,
) {
  requireSyncAdmin(auth);
  const name = input.name.trim().slice(0, 120);
  if (!name) throw badRequest("Give the sync connection a name.");
  const sourceId = cleanSourceId(input.provider, input.sourceId);
  const token = input.token.trim();
  if (token.length < 8) throw badRequest("Enter a valid API token.");
  if (input.targetProjectId) {
    await getProject(deps, auth.orgId, input.targetProjectId);
  }
  const now = deps.now().getTime();
  const id = newId("wsy");
  const tokenEnc = await encryptSecret(deps.config.appSecret, token);
  const tokenHint = token.slice(-4);
  await deps.db.insert(workSyncConnections).values({
    id,
    orgId: auth.orgId,
    provider: input.provider,
    name,
    sourceId,
    targetProjectId: input.targetProjectId ?? null,
    tokenEnc,
    tokenHint,
    status: "active",
    createdBy: auth.userId,
    createdAt: now,
    updatedAt: now,
  });
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "work_sync.created",
    targetType: "work_sync_connection",
    targetId: id,
    metadata: { provider: input.provider, name },
    ip,
  });
  const row = await deps.db.select().from(workSyncConnections).where(eq(workSyncConnections.id, id)).get();
  return { connection: presentConnection(row!) };
}

export async function updateWorkSyncConnection(
  deps: Deps,
  auth: AuthContext,
  id: string,
  patch: { name?: string; sourceId?: string; targetProjectId?: string | null; status?: "active" | "paused"; token?: string },
  ip?: string | null,
) {
  requireSyncAdmin(auth);
  const cur = await deps.db
    .select()
    .from(workSyncConnections)
    .where(and(eq(workSyncConnections.id, id), eq(workSyncConnections.orgId, auth.orgId)))
    .get();
  if (!cur) throw notFound("Sync connection");
  const set: Partial<typeof workSyncConnections.$inferInsert> = { updatedAt: deps.now().getTime() };
  if (patch.name !== undefined) {
    const n = patch.name.trim().slice(0, 120);
    if (!n) throw badRequest("Give the sync connection a name.");
    set.name = n;
  }
  if (patch.sourceId !== undefined) set.sourceId = cleanSourceId(cur.provider, patch.sourceId);
  if (patch.targetProjectId !== undefined) {
    if (patch.targetProjectId) await getProject(deps, auth.orgId, patch.targetProjectId);
    set.targetProjectId = patch.targetProjectId;
  }
  if (patch.status !== undefined) set.status = patch.status;
  if (patch.token !== undefined) {
    const tok = patch.token.trim();
    if (tok.length < 8) throw badRequest("Enter a valid API token.");
    set.tokenEnc = await encryptSecret(deps.config.appSecret, tok);
    set.tokenHint = tok.slice(-4);
    set.lastError = null;
  }
  await deps.db
    .update(workSyncConnections)
    .set(set)
    .where(and(eq(workSyncConnections.id, id), eq(workSyncConnections.orgId, auth.orgId)));
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "work_sync.updated",
    targetType: "work_sync_connection",
    targetId: id,
    ip,
  });
  const next = await deps.db.select().from(workSyncConnections).where(eq(workSyncConnections.id, id)).get();
  return { connection: presentConnection(next!) };
}

export async function deleteWorkSyncConnection(deps: Deps, auth: AuthContext, id: string, ip?: string | null) {
  requireSyncAdmin(auth);
  const del = await deps.db
    .delete(workSyncConnections)
    .where(and(eq(workSyncConnections.id, id), eq(workSyncConnections.orgId, auth.orgId)))
    .returning({ id: workSyncConnections.id });
  if (!del.length) throw notFound("Sync connection");
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "work_sync.deleted",
    targetType: "work_sync_connection",
    targetId: id,
    ip,
  });
  return { ok: true };
}

export async function previewWorkSyncConnection(deps: Deps, auth: AuthContext, id: string) {
  requireSyncAdmin(auth);
  const conn = await deps.db
    .select()
    .from(workSyncConnections)
    .where(and(eq(workSyncConnections.id, id), eq(workSyncConnections.orgId, auth.orgId)))
    .get();
  if (!conn) throw notFound("Sync connection");
  const token = await decryptSecret(deps.config.appSecret, conn.tokenEnc);
  const items = await fetchUpstream(deps, conn.provider, conn.sourceId, token);
  const keys = await Promise.all(items.map((x) => importKeyFor(conn.provider, conn.sourceId, x.externalId)));
  const existing = new Set<string>();
  for (let i = 0; i < keys.length; i += 90) {
    const found = await deps.db
      .select({ key: tasks.importKey })
      .from(tasks)
      .where(and(eq(tasks.orgId, auth.orgId), inIds(tasks.importKey, keys.slice(i, i + 90))));
    for (const r of found) if (r.key) existing.add(r.key);
  }
  return {
    provider: conn.provider,
    total: items.length,
    alreadySynced: existing.size,
    items: items.slice(0, 25).map((item, idx) => ({
      externalId: item.externalId,
      title: item.title,
      statusName: item.statusName,
      category: item.category,
      priority: item.priority,
      due: item.due ? item.due.toISOString().slice(0, 10) : null,
      alreadySynced: existing.has(keys[idx]),
    })),
  };
}

export async function syncWorkSyncConnection(deps: Deps, auth: AuthContext, id: string, ip?: string | null) {
  requireSyncAdmin(auth);
  const actor = auth as unknown as SuiteActor;
  assertWritable(actor);
  const conn = await deps.db
    .select()
    .from(workSyncConnections)
    .where(and(eq(workSyncConnections.id, id), eq(workSyncConnections.orgId, auth.orgId)))
    .get();
  if (!conn) throw notFound("Sync connection");
  if (conn.status === "paused") throw badRequest("Resume this sync connection before running a sync.");

  const startedAt = deps.now().getTime();
  const runId = newId("wsr");
  let token: string;
  let items: NormalizedSyncItem[];
  try {
    token = await decryptSecret(deps.config.appSecret, conn.tokenEnc);
    items = await fetchUpstream(deps, conn.provider, conn.sourceId, token);
  } catch (err) {
    const msg = err instanceof HttpError ? err.message : "Failed to connect to upstream provider.";
    const finishedAt = deps.now().getTime();
    await deps.db.insert(workSyncRuns).values({
      id: runId,
      connectionId: conn.id,
      orgId: auth.orgId,
      actorUserId: auth.userId,
      status: "error",
      fetchedCount: 0,
      createdCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorMessage: msg.slice(0, 400),
      startedAt,
      finishedAt,
    });
    await deps.db
      .update(workSyncConnections)
      .set({ status: "error", lastError: msg.slice(0, 400), updatedAt: finishedAt })
      .where(eq(workSyncConnections.id, conn.id));
    return {
      run: { id: runId, status: "error" as const, error: msg },
      summary: { fetched: 0, created: 0, updated: 0, skipped: 0, stopped: null },
    };
  }

  let projectId = conn.targetProjectId;
  if (projectId) {
    const existingProject = await deps.db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, auth.orgId), isNull(projects.deletedAt)))
      .get();
    if (!existingProject) projectId = null;
  }
  if (!projectId) {
    const createdProj = await createProject(deps, actor, {
      name: conn.name.slice(0, 120),
      statuses: DEFAULT_STATUSES.map((s) => ({ name: s.name, category: s.category, color: s.color })),
    });
    projectId = createdProj.id;
    await deps.db
      .update(workSyncConnections)
      .set({ targetProjectId: projectId })
      .where(eq(workSyncConnections.id, conn.id));
  }

  const project = await getProject(deps, auth.orgId, projectId);
  const machine = machineTriage(actor);
  const wait = machine && (project.triage || (await machineTriageAlways(deps, auth.orgId))) ? machine : null;
  const statuses = [...project.statuses];
  const statusFor = (cat: SyncCategory, name: string) =>
    statuses.find((s) => s.name.toLowerCase() === name.toLowerCase()) ??
    statuses.find((s) => s.category === cat) ??
    statuses[0];

  const peopleRows = await deps.db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(eq(members.organizationId, auth.orgId));
  const byEmail = new Map(peopleRows.map((r) => [r.email.toLowerCase(), r.id]));
  const matchPerson = (hint: string) => byEmail.get(hint.trim().toLowerCase()) ?? null;

  const keys = await Promise.all(items.map((it) => importKeyFor(conn.provider, conn.sourceId, it.externalId)));
  const existingMap = new Map<string, { id: string; title: string; status: SyncCategory; statusId: string; priority: SyncPriority; dueAt: Date | null }>();
  for (let i = 0; i < keys.length; i += 90) {
    const found = await deps.db
      .select({ id: tasks.id, importKey: tasks.importKey, title: tasks.title, status: tasks.status, statusId: tasks.statusId, priority: tasks.priority, dueAt: tasks.dueAt })
      .from(tasks)
      .where(and(eq(tasks.orgId, auth.orgId), inIds(tasks.importKey, keys.slice(i, i + 90)), isNull(tasks.deletedAt)));
    for (const r of found) {
      if (r.importKey) {
        existingMap.set(r.importKey, {
          id: r.id,
          title: r.title,
          status: r.status,
          statusId: r.statusId,
          priority: r.priority,
          dueAt: r.dueAt,
        });
      }
    }
  }

  const day = dayOf(deps.now());
  const usedRow = await deps.db
    .select({ n: usageCounters.count })
    .from(usageCounters)
    .where(and(eq(usageCounters.orgId, auth.orgId), eq(usageCounters.period, day), eq(usageCounters.metric, COUNTER_METRIC)))
    .get();
  const remainingDaily = Math.max(0, DAILY_TASK_CAP - (usedRow?.n ?? 0));

  const toCreate: { item: NormalizedSyncItem; key: string }[] = [];
  let updated = 0;
  let skipped = 0;
  let stopped: null | "daily_cap" | "write_budget" = null;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = keys[i];
    const prev = existingMap.get(key);
    if (!prev) {
      toCreate.push({ item, key });
      continue;
    }
    const targetSt = statusFor(item.category, item.statusName);
    const sameDue = (prev.dueAt?.getTime() ?? null) === (item.due?.getTime() ?? null);
    const changed = prev.title !== item.title || prev.status !== targetSt.category || prev.priority !== item.priority || !sameDue;
    if (!changed) {
      skipped++;
      continue;
    }
    const now = deps.now();
    await deps.db
      .update(tasks)
      .set({
        title: item.title,
        statusId: targetSt.id,
        status: targetSt.category,
        priority: item.priority,
        dueAt: item.due,
        completedAt: targetSt.category === "done" ? now : null,
        updatedAt: now,
      })
      .where(and(eq(tasks.id, prev.id), eq(tasks.orgId, auth.orgId)));
    updated++;
  }

  let created = 0;
  if (toCreate.length) {
    const wb = await writeBudget(deps);
    if (wb.level === "warn" || wb.level === "shed") {
      stopped = "write_budget";
    } else if (remainingDaily <= 0) {
      stopped = "daily_cap";
    } else {
      const slice = toCreate.slice(0, Math.min(200, remainingDaily));
      if (slice.length < toCreate.length) stopped = "daily_cap";
      const maxPos = (await deps.db.select({ m: max(tasks.position) }).from(tasks).where(and(eq(tasks.projectId, projectId), isNull(tasks.deletedAt))).get())?.m ?? 0;
      const firstNum = await claimNumbers(deps, projectId, slice.length);
      const now = deps.now();
      const stmts: PromiseLike<unknown>[] = [];
      slice.forEach(({ item, key }, idx) => {
        const st = statusFor(item.category, item.statusName);
        const id = sortableId("tsk", now.getTime() + idx);
        const assigneeId = item.assigneeHints.map(matchPerson).find(Boolean) ?? null;
        stmts.push(
          deps.db
            .insert(tasks)
            .values({
              id,
              orgId: auth.orgId,
              projectId: projectId!,
              number: firstNum + idx,
              statusId: st.id,
              status: st.category,
              title: item.title,
              notes: item.description,
              assigneeType: assigneeId ? "member" : null,
              assigneeId,
              priority: item.priority,
              startAt: item.start,
              dueAt: item.due,
              labels: JSON.stringify(item.labels),
              position: maxPos + (idx + 1) * 1024,
              completedAt: st.category === "done" ? now : null,
              importKey: key,
              ...createdBy(actor),
              createdAt: now,
              updatedAt: now,
              ...(wait ? { triageState: "pending" as const, triageSource: wait.source } : {}),
            })
            .onConflictDoNothing(),
        );
      });
      stmts.push(
        deps.db
          .insert(usageCounters)
          .values({ orgId: auth.orgId, period: day, metric: COUNTER_METRIC, count: slice.length })
          .onConflictDoUpdate({
            target: [usageCounters.orgId, usageCounters.period, usageCounters.metric],
            set: { count: sql`${usageCounters.count} + ${slice.length}` },
          }),
      );
      await runBatch(deps.db, stmts);
      created = slice.length;
    }
  }

  const finishedAt = deps.now().getTime();
  const summary: SyncRunSummary = {
    fetched: items.length,
    created,
    updated,
    skipped,
    stopped,
  };
  const status = stopped ? "partial" : "ok";
  await deps.db.insert(workSyncRuns).values({
    id: runId,
    connectionId: conn.id,
    orgId: auth.orgId,
    actorUserId: auth.userId,
    status,
    fetchedCount: items.length,
    createdCount: created,
    updatedCount: updated,
    skippedCount: skipped,
    startedAt,
    finishedAt,
  });
  await deps.db
    .update(workSyncConnections)
    .set({
      status: "active",
      lastSyncedAt: finishedAt,
      lastError: null,
      lastSummaryJson: JSON.stringify(summary),
      updatedAt: finishedAt,
    })
    .where(eq(workSyncConnections.id, conn.id));

  if (created || updated) {
    await recordWrite(deps, actor, {
      entityType: "project",
      entityId: projectId,
      op: "update",
      verb: "synced",
      data: { provider: conn.provider, created, updated },
    });
  }
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "work_sync.synced",
    targetType: "work_sync_connection",
    targetId: conn.id,
    metadata: { provider: conn.provider, ...summary },
    ip,
  });

  const updatedConn = await deps.db.select().from(workSyncConnections).where(eq(workSyncConnections.id, conn.id)).get();
  return {
    run: { id: runId, status, error: null },
    connection: updatedConn ? presentConnection(updatedConn) : undefined,
    summary,
    projectId,
  };
}
