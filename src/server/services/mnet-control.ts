import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { atomically } from "../db";
import { mnetEnrollments } from "../db/schema";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { MNET_FORMER_MEMBER, type MnetSharing } from "@/shared/mnet";

/**
 * Calls from Multies to Mnet control (MNET_CONTROL_URL with the shared MNET_SERVICE_SECRET): device presence for
 * the Devices page and best effort notices when enrollments end. Each call has a short time limit, never follows a
 * redirect (the secret must not travel to another address) and reads a bounded body. Nothing here throws to its
 * caller and no upstream detail reaches a person: control's own check about once a minute is the backstop.
 */

const PRESENCE_MS = 2500;
const NOTICE_MS = 3000;
const MAX_BODY = 1_048_576;
const NOTICE_BATCH = 200;

function target(d: Deps, path: string): { url: string; secret: string } | null {
  const m = d.config.mnet;
  if (!d.config.mnetDeviceBridge || !m?.controlUrl || !m.serviceSecret) return null;
  return { url: `${m.controlUrl}${path}`, secret: m.serviceSecret };
}

async function call(d: Deps, url: string, secret: string, init: { method: "GET" | "POST"; body?: string; ms: number }): Promise<string | null> {
  const res = await d.fetch(url, {
    method: init.method,
    headers: { authorization: `Bearer ${secret}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
    body: init.body,
    // "manual", not "error": Workers refuse "error". A 3xx is treated as a failure below, so it is never followed.
    redirect: "manual",
    signal: AbortSignal.timeout(init.ms),
  });
  if (res.status !== 200) { await res.body?.cancel().catch(() => undefined); return null; }
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

const presenceSchema = z.object({
  devices: z.array(z.object({
    enrollment_id: z.string().min(1).max(128),
    online: z.boolean(),
    // Any integer: 0 (never seen) or anything outside a real date is shown as unknown, never a failed answer.
    last_seen_ms: z.number().int().optional(),
    mesh_ip: z.string().max(64).optional(),
  })).max(20_000),
});

export interface MnetPresence { online: boolean; lastSeenMs: number | null }

/**
 * Every Multies-enrolled node control holds for the workspace, online or not, keyed by enrollment id. null when
 * control is not configured, unreachable, slow, or answers anything but a well formed 200: callers then show no
 * online state and must not treat a missing device as gone.
 */
export async function mnetPresence(d: Deps, workspaceId: string): Promise<Map<string, MnetPresence> | null> {
  const t = target(d, `/api/multies/presence?workspace_id=${encodeURIComponent(workspaceId)}`);
  if (!t) return null;
  try {
    const text = await call(d, t.url, t.secret, { method: "GET", ms: PRESENCE_MS });
    if (text === null) return null;
    const parsed = presenceSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    const out = new Map<string, MnetPresence>();
    for (const dev of parsed.data.devices) {
      const seen = dev.last_seen_ms;
      out.set(dev.enrollment_id, { online: dev.online, lastSeenMs: seen !== undefined && seen > 0 && seen <= 8.64e15 ? seen : null });
    }
    return out;
  } catch {
    d.log?.warn("mnet.presence_unavailable", {});
    return null;
  }
}

const WAKE_MS = 5000;
const WAKE_EVERY_MS = 60_000;
/** When this isolate last woke control (one Deps per isolate; tests get their own). */
const lastWake = new WeakMap<Deps, number>();

/**
 * Control's free host sleeps when idle. When someone starts adding a device, a plain GET /healthz (no secret, result
 * ignored, redirects not followed) gets it starting while they sign in or scan. At most once a minute per isolate;
 * there is no scheduled keep-alive anywhere. Never throws and never delays the caller's answer.
 */
export function wakeMnetControl(d: Deps, defer?: (p: Promise<unknown>) => void): void {
  const base = d.config.mnetDeviceBridge ? d.config.mnet?.controlUrl : null;
  if (!base) return;
  const now = d.now().getTime();
  const last = lastWake.get(d);
  if (last !== undefined && now - last < WAKE_EVERY_MS) return;
  lastWake.set(d, now);
  let p: Promise<unknown>;
  try {
    p = d.fetch(`${base}/healthz`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(WAKE_MS) })
      .then((res) => res.body?.cancel())
      .catch(() => undefined);
  } catch { return; }
  if (defer) defer(p); else void p;
}

/** Tells control to drop these enrollments' nodes now. Best effort: failures are logged without detail and ignored. */
export async function noticeMnetRevoked(d: Deps, ids: string[]): Promise<void> {
  const t = target(d, "/api/multies/revoked");
  if (!t || !ids.length) return;
  for (let i = 0; i < ids.length; i += NOTICE_BATCH) {
    try {
      const text = await call(d, t.url, t.secret, { method: "POST", body: JSON.stringify({ enrollment_ids: ids.slice(i, i + NOTICE_BATCH) }), ms: NOTICE_MS });
      if (text === null) d.log?.warn("mnet.revoked_notice_refused", { count: Math.min(NOTICE_BATCH, ids.length - i) });
    } catch {
      d.log?.warn("mnet.revoked_notice_unavailable", { count: Math.min(NOTICE_BATCH, ids.length - i) });
    }
  }
}

/** One notice carries at most about this many characters, so a workspace with long lists is sent in parts. */
const SHARING_CHARS = 200_000;
/** Tells control what these devices share now. Best effort like `revoked`; control ignores a rev lower than it holds. */
export async function noticeMnetSharing(d: Deps, devices: { id: string; sharing: MnetSharing }[]): Promise<void> {
  const t = target(d, "/api/multies/sharing");
  if (!t) return;
  const parts: string[][] = [];
  let size = Infinity;
  for (const item of devices.map((x) => JSON.stringify(x))) {
    if (size + item.length > SHARING_CHARS) { parts.push([]); size = 0; }
    parts[parts.length - 1].push(item);
    size += item.length;
  }
  for (const part of parts) {
    try {
      const text = await call(d, t.url, t.secret, { method: "POST", body: `{"enrollments":[${part.join(",")}]}`, ms: NOTICE_MS });
      if (text === null) d.log?.warn("mnet.sharing_notice_refused", { count: part.length });
    } catch {
      d.log?.warn("mnet.sharing_notice_unavailable", { count: part.length });
    }
  }
}

/**
 * Devices that left, were removed or ended: what was shared with them goes (the devices that did so get a new rev), and
 * so does what they shared, except a device's that left by itself. Reads look at active devices only, so this is never
 * what keeps anyone out; it never throws.
 */
export async function forgetDevices(d: Deps, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const withThem = sql`kind = 'device' AND ${inIds(sql`target_id`, ids)}`;
  try {
    await atomically(d.db, [
      sql`UPDATE mnet_enrollments SET sharing_rev = sharing_rev + 1 WHERE status = 'active' AND id IN (SELECT enrollment_id FROM mnet_grants WHERE ${withThem})`,
      sql`DELETE FROM mnet_grants WHERE ${withThem}`,
      // A device that left by itself keeps what it shares, counted nowhere, for when it comes back (mnet-enroll.ts).
      sql`DELETE FROM mnet_grants WHERE ${inIds(sql`enrollment_id`, ids)}
        AND enrollment_id IN (SELECT id FROM mnet_enrollments WHERE status = 'removed' AND COALESCE(removed_by, '') <> 'device')`,
    ]);
  } catch (err) { d.reportError?.(err, { where: "mnet.forget_devices" }); }
}

/**
 * What other people gave someone, when that person leaves a workspace (or Multies). Reads ignore such a grant anyway;
 * this drops it so it can never count again. So does what their devices that left by themselves kept, which their next
 * membership never brings back anyway. With a deleted account their name also goes from others' history, and from the
 * notifications about it (found through the sessions that made them, before those lose the person).
 */
async function forgetPerson(d: Deps, userId: string, workspaceId: string | undefined, deleted: boolean): Promise<void> {
  const here = workspaceId ? sql` AND workspace_id = ${workspaceId}` : sql``;
  const theirs = sql`kind = 'person' AND target_id = ${userId}${here}`;
  await atomically(d.db, [
    sql`UPDATE mnet_enrollments SET sharing_rev = sharing_rev + 1 WHERE status = 'active' AND id IN (SELECT enrollment_id FROM mnet_grants WHERE ${theirs})`,
    sql`DELETE FROM mnet_grants WHERE ${theirs}`,
    sql`DELETE FROM mnet_grants WHERE enrollment_id IN (SELECT id FROM mnet_enrollments WHERE user_id = ${userId}${here} AND status = 'removed')`,
    ...(deleted ? [
      sql`UPDATE notifications SET title = ${MNET_FORMER_MEMBER} || substr(title, length(actor_name) + 1), actor_name = NULL
        WHERE user_id IN (SELECT host_user_id FROM mnet_sessions WHERE viewer_user_id = ${userId}) AND type = 'security.mnet_opened'
          AND EXISTS (SELECT 1 FROM mnet_sessions vs WHERE vs.viewer_user_id = ${userId} AND vs.host_user_id = notifications.user_id
            AND vs.host_enrollment_id = notifications.entity_id AND vs.viewer_name = notifications.actor_name)`,
      sql`UPDATE mnet_sessions SET viewer_name = NULL, viewer_enrollment_id = NULL WHERE viewer_user_id = ${userId}`,
    ] : []),
  ]);
}

export type MnetEndReason = "member_removed" | "member_disabled" | "workspace_suspended" | "workspace_deleted" | "user_banned" | "account_deleted";

/**
 * Access to a workspace ended for a person (or for everyone in a workspace): their active Mnet enrollments there are
 * marked removed, one audit row per workspace records how many, and control is told to drop the nodes now.
 *
 * Hooked narrowly into membership removal, member disable (SCIM), workspace suspension, bans and account deletion.
 * Never throws, so it cannot undo or fail the action it follows. Callers without a request's waitUntil await it; the
 * notice has a short time limit. What others shared with the person goes too. For someone without devices or grants (the
 * usual case) it is a few indexed writes that match nothing, and no network call.
 */
export async function endMnetEnrollments(
  d: Deps,
  scope: { userId?: string; workspaceId?: string },
  reason: MnetEndReason,
  opts: { actorUserId?: string | null; defer?: (p: Promise<unknown>) => void } = {},
): Promise<void> {
  if (!scope.userId && !scope.workspaceId) return;
  if (scope.userId) {
    await forgetPerson(d, scope.userId, scope.workspaceId, reason === "account_deleted")
      .catch((err: unknown) => d.reportError?.(err, { where: "mnet.forget_person", reason }));
  }
  let ended: { id: string; workspaceId: string }[];
  try {
    ended = await d.db.update(mnetEnrollments)
      .set({ status: "removed", removedAt: d.now(), removedBy: opts.actorUserId ?? "system" })
      .where(and(
        eq(mnetEnrollments.status, "active"),
        scope.userId ? eq(mnetEnrollments.userId, scope.userId) : sql`1 = 1`,
        scope.workspaceId ? eq(mnetEnrollments.workspaceId, scope.workspaceId) : sql`1 = 1`,
      ))
      .returning({ id: mnetEnrollments.id, workspaceId: mnetEnrollments.workspaceId });
  } catch (err) {
    // Control's check still refuses these devices within about a minute, from the same live eligibility.
    d.reportError?.(err, { where: "mnet.end_enrollments", reason });
    return;
  }
  if (!ended.length) return;
  await forgetDevices(d, ended.map((e) => e.id));
  const perWorkspace = new Map<string, number>();
  for (const e of ended) perWorkspace.set(e.workspaceId, (perWorkspace.get(e.workspaceId) ?? 0) + 1);
  for (const [orgId, count] of perWorkspace) {
    await audit(d.db, { orgId, actorUserId: opts.actorUserId ?? null, action: "mnet.enrollments_ended", ...(scope.userId ? { targetType: "user", targetId: scope.userId } : {}), metadata: { reason, count } })
      .catch((err: unknown) => d.reportError?.(err, { where: "mnet.end_enrollments.audit" }));
  }
  const notice = noticeMnetRevoked(d, ended.map((e) => e.id)).catch(() => undefined);
  if (opts.defer) opts.defer(notice); else await notice;
}
