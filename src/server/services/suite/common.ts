/**
 * Shared plumbing for the suite (tasks, projects, docs, contacts, automations).
 * One write path: every change saves the row, then ONE change entry that carries the activity fields (R33, 0073),
 * so the timeline, the sync feed and webhooks all read the same truth. The timeline reads `activity_feed`
 * (old activity rows plus change rows with a verb).
 */
import { notifyLiveChanges } from "../../realtime/changes-live-r47"; // R47 (MB-139)
import { and, desc, eq, gt } from "drizzle-orm";
import type { AuthContext, Deps } from "../../context";
import { activity, activityFeed, changes } from "../../db/schema";
import { randomBytes } from "../../lib/crypto";
import { HttpError } from "../../lib/errors";
import { stampFor } from "../../lib/request-caller";
import { emitEvent, type WebhookEvent } from "../developer/webhooks";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** A sortable id: a millisecond timestamp in base 36, then 10 random characters. */
export function sortableId(prefix: string, now = Date.now()): string {
  const time = now.toString(36).padStart(9, "0");
  let rand = "";
  for (const b of randomBytes(10)) rand += ALPHABET[b % 36];
  return `${prefix}_${time}${rand}`;
}

/** Whoever is acting: a person in the app, a workspace API key, an agent key or the system (automations). */
export type SuiteActor = Pick<AuthContext, "orgId" | "userId" | "email" | "name"> & { role?: AuthContext["role"]; agentId?: string | null; apiKeyId?: string; scope?: string; system?: boolean };

export function actorOf(a: SuiteActor): { type: "member" | "agent" | "system"; id: string | null; name: string } {
  if (a.system) return { type: "system", id: null, name: a.name || "Automation" };
  if (a.agentId) return { type: "agent", id: a.agentId, name: a.name };
  return { type: "member", id: a.userId || null, name: a.name || a.email };
}

export const createdBy = (a: SuiteActor) => {
  const x = actorOf(a);
  return { createdByType: x.type, createdById: x.id };
};

/** Canonical admin check for workspace suite services (owner, admin, or system actor). */
export function isWorkspaceAdmin(a: Pick<SuiteActor, "role" | "system">): boolean {
  return !!a.system || a.role === "owner" || a.role === "admin";
}

/** Mailboxes this actor may read: null means all. Agents get their own; the system sees everything. */
export async function scopeOf(deps: Deps, a: SuiteActor): Promise<string[] | null> {
  if (a.system) return null;
  if (a.agentId) {
    const { scopeFor } = await import("../agents");
    return scopeFor(deps, { ...a, role: "admin", sessionId: "", agentId: a.agentId });
  }
  const { mailboxScope } = await import("../team");
  // Round 2: the whole actor, so a workspace key (apiKeyId) doesn't read as its maker in her personal mailboxes.
  const { callerWho } = await import("../mail-access-priv1a");
  return mailboxScope(deps.db, callerWho(a));
}

export function assertWritable(a: SuiteActor) {
  if (a.scope === "read") throw new HttpError(403, "read_only_key", "This API key can only read.");
}

export type EntityType = "task" | "project" | "doc" | "contact" | "company" | "deal" | "automation" | "comment" | "view" | "time_entry" | "form" | "meeting" | "custom_field" | "guest" | "file" | "channel" | "chat_message" | "goal" | "key_result" | "template" | "table_row";

/**
 * Records one write: a single `changes` row carrying the activity fields (R33: 3 rows written with its indexes,
 * where the old activity row plus change row cost 6). Essential write. Never throws into the caller's write.
 */
export async function recordWrite(deps: Deps, a: SuiteActor, w: {
  entityType: EntityType; entityId: string; op: "create" | "update" | "delete"; version?: number;
  verb: string; data?: Record<string, unknown>; event?: WebhookEvent | readonly WebhookEvent[]; eventData?: Record<string, unknown>;
}) {
  const actor = actorOf(a);
  const change: typeof changes.$inferInsert = changeRow(a.orgId, actor, deps.now(), w); // AIS1: changeRow adds data.caller
  try {
    if (deps.writeBuffer) deps.writeBuffer.changes.push(change);
    else if (!deps.chatLive) await deps.db.insert(changes).values(change);
    else {
      // R47 (MB-139): the new feed position goes to open task lists over the live socket.
      const [row] = await deps.db.insert(changes).values(change).returning({ seq: changes.seq });
      await notifyLiveChanges(deps, a.orgId, row?.seq);
    }
  } catch (err) {
    deps.reportError?.(err, { where: "recordWrite", entity: w.entityType });
  }
  if (w.event) await emitEvent(deps, a.orgId, w.event, { ...(w.eventData ?? {}), actor: { type: actor.type, id: actor.id, name: actor.name } });
}

/**
 * AIS1 (audit row 50): a history line's data, with `caller` added when an API key or a connected AI app made the change
 * (lib/request-caller.ts, the same rule as audit()). A person's own change in the app, and anything outside a request,
 * gets none. Every writer of a timeline line uses it: changeRow (recordWrite, imports, seeds), the bulk summaries, the
 * epic and sprint moves and the contact import. Same row, no extra write.
 */
export function withCaller(actor: { type: "member" | "agent" | "system"; id: string | null }, data: Record<string, unknown> = {}): Record<string, unknown> {
  const caller = stampFor({ actorUserId: actor.type === "member" ? actor.id : null })?.caller;
  return caller ? { ...data, caller } : data;
}

/** One change feed row that is also a timeline entry (R33). Batch writers (seeds, imports) use it too. */
export function changeRow(orgId: string, actor: { type: "member" | "agent" | "system"; id: string | null; name: string }, at: Date, w: {
  entityType: string; entityId: string; op: "create" | "update" | "delete"; version?: number; verb: string; data?: Record<string, unknown>;
}): typeof changes.$inferInsert {
  return {
    orgId, entityType: w.entityType, entityId: w.entityId, op: w.op, version: w.version ?? 1, createdAt: at,
    actorType: actor.type, actorId: actor.id, actorName: actor.name, verb: w.verb, data: JSON.stringify(withCaller(actor, w.data)),
  };
}

export async function timeline(deps: Deps, orgId: string, entityType: EntityType, entityId: string, limit = 100) {
  // R33: old activity rows and change rows with a verb, through the activity_feed view.
  const rows = await deps.db.select().from(activityFeed)
    .where(and(eq(activityFeed.orgId, orgId), eq(activityFeed.entityType, entityType), eq(activityFeed.entityId, entityId)))
    .orderBy(desc(activityFeed.createdAt)).limit(limit);
  return rows.map((r) => ({ id: r.id, actor: { type: r.actorType, id: r.actorId, name: r.actorName }, verb: r.verb, data: JSON.parse(r.data) as Record<string, unknown>, at: r.createdAt.toISOString() }));
}

/** The sync feed: changes after a sequence number, oldest first. */
export async function changesSince(deps: Deps, orgId: string, since: number, limit = 500) {
  const rows = await deps.db.select().from(changes).where(and(eq(changes.orgId, orgId), gt(changes.seq, since))).orderBy(changes.seq).limit(limit);
  return { changes: rows.map((r) => ({ seq: r.seq, entity: r.entityType, id: r.entityId, op: r.op, version: r.version, at: r.createdAt.toISOString() })), cursor: rows.length ? rows[rows.length - 1].seq : since, more: rows.length === limit };
}

export const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
export const parseDate = (s: string | null | undefined): Date | null => {
  if (s === null || s === undefined || s === "") return null;
  // A plain date (2026-10-24) means that day, end of day is not assumed: midnight UTC of the date.
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00.000Z` : s);
  if (Number.isNaN(d.getTime())) throw new HttpError(422, "validation_failed", `Not a date: ${s}`);
  return d;
};

/** Writes rows collected in deps.writeBuffer in one batch, a few rows per statement (D1 allows 100 bound values per statement). */
export async function flushWriteBuffer(deps: Deps, buffer: NonNullable<Deps["writeBuffer"]>) {
  const { runBatch } = await import("../../db");
  const chunk = <T>(rows: T[], n: number) => Array.from({ length: Math.ceil(rows.length / n) }, (_, i) => rows.slice(i * n, i * n + n));
  const acts = buffer.activity as (typeof activity.$inferInsert)[];
  const chs = buffer.changes as (typeof changes.$inferInsert)[];
  await runBatch(deps.db, [
    ...chunk(acts, 9).map((rows) => deps.db.insert(activity).values(rows)),
    // R33: a change row binds 11 values, so 9 rows per statement stay under D1's 100.
    ...chunk(chs, 9).map((rows) => deps.db.insert(changes).values(rows)),
  ]);
  buffer.activity.length = 0;
  buffer.changes.length = 0;
}
