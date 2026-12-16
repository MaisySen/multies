import { and, eq, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { members, mnetAddCodes, mnetDevices, mnetEnrollments, organizations, users } from "../db/schema";
import { newId, randomToken } from "../lib/crypto";
import { HttpError } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import {
  denied, digest, eligible, enrollOff, hash, liveEligibility, memberEligibility, mnetDeviceName, mnetEnrollOn, mnetPerson, requireEnrollWorkspace,
  mnetPlatform, mnetVerifier, mnetWorkspaceId, redirectFits,
} from "./mnet";
import { mnetPresence, noticeMnetRevoked } from "./mnet-control";
import {
  MNET_ADD_CODE_SECONDS, mnetDefaultDeviceName,
  type MnetAddCode, type MnetCheckResult, type MnetEnrollmentResult, type MnetPlatform, type MnetWorkspaceDevice, type MnetWorkspaceDevices,
} from "@/shared/mnet";

/**
 * Mnet enrollment: a device joins a workspace's Mnet network. Mnet control finishes every join (after the device
 * proves it holds its key) through the service routes; a browser never receives an enrollment credential and the
 * phone never holds a Multies credential. Grant transitions carry live eligibility in the same statement.
 */

/** Active devices one person may have in one workspace. Re-enrolling a key replaces its row and does not count. */
export const MNET_MAX_DEVICES_PER_PERSON = 50;
/** Unused, unexpired add codes one person may hold at once. */
const MAX_LIVE_ADD_CODES = 10;
/** A device enrolled this recently may not be on control's list yet, so it is never treated as gone. */
const PRESENCE_GRACE_MS = 5 * 60_000;
const ID_CHUNK = 50;

// The identifier form shared with Mnet control.
const enrollmentId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
export const mnetServiceExchange = z.object({
  code: digest, verifier: mnetVerifier, workspaceId: mnetWorkspaceId, deviceKey: digest, platform: mnetPlatform,
  redirectUri: z.string().max(120), state: digest, challenge: digest,
}).strict().refine((r) => redirectFits({ ...r, capability: "enroll" }));
export const mnetServiceRedeem = z.object({ code: digest, deviceKey: digest, deviceName: mnetDeviceName, platform: mnetPlatform }).strict();
export const mnetServiceIds = z.object({ enrollmentIds: z.array(enrollmentId).max(200) }).strict();
export const mnetAddCodeRequest = z.object({ workspaceId: mnetWorkspaceId }).strict();

const ms = (d: Deps) => d.now().getTime();
const chunks = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/** Runs the statements as one unit: a D1 batch (atomic) on Workers, a SQLite transaction on Node. */
async function atomically(d: Deps, steps: SQL[]) {
  const db = d.db as unknown as { batch?: (q: unknown[]) => Promise<unknown>; $client?: { transaction?: (fn: () => void) => () => void } };
  if (typeof db.batch === "function") { await db.batch(steps.map((s) => d.db.run(s))); return; }
  const client = db.$client;
  if (client && typeof client.transaction === "function") {
    // better-sqlite3 runs each statement at once (no await), so the whole unit commits or rolls back together.
    client.transaction(() => { for (const s of steps) void d.db.run(s); })();
    return;
  }
  for (const s of steps) await d.db.run(s);
}

interface Grant { userId: string; workspaceId: string; membershipId: string | null; deviceKey: string; deviceName: string; platform: MnetPlatform }

/**
 * One unit: retire this key's current row in the workspace, add the new row, then consume the one-use grant.
 * `guard` re-checks the grant itself (still unused, unexpired, exact binding). Every step also carries the person's
 * live eligibility and the device cap, so a revocation between the caller's read and this write leaves nothing
 * changed. Two calls with the same grant: the second finds it consumed and changes nothing. Two grants for the same
 * key: the later unit retires the earlier row, so the one-active-row index never collides.
 */
async function enroll(d: Deps, g: Grant, guard: SQL, consume: (newId: string) => SQL, how: "approval" | "add_code"): Promise<MnetEnrollmentResult> {
  const id = newId("enr");
  const at = ms(d);
  const ok = sql`${guard} AND ${memberEligibility(g.userId, g.workspaceId, g.membershipId)}
    AND (SELECT COUNT(*) FROM mnet_enrollments cap WHERE cap.user_id = ${g.userId} AND cap.workspace_id = ${g.workspaceId}
      AND cap.status = 'active' AND cap.device_key <> ${g.deviceKey}) < ${MNET_MAX_DEVICES_PER_PERSON}`;
  try {
    await atomically(d, [
      sql`UPDATE mnet_enrollments SET status = 'removed', removed_at = ${at}, removed_by = 'replaced'
        WHERE workspace_id = ${g.workspaceId} AND device_key = ${g.deviceKey} AND status = 'active' AND ${ok}`,
      sql`INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at)
        SELECT ${id}, ${g.userId}, ${g.workspaceId}, ${g.membershipId}, ${g.deviceKey}, ${g.deviceName}, ${g.platform}, 'active', ${at} WHERE ${ok}`,
      consume(id),
    ]);
  } catch (err) {
    // A database failure, not a refusal: the route answers 503 so control says "try again", and nothing was consumed.
    d.reportError?.(err, { where: "mnet.enroll" });
    throw new HttpError(503, "mnet_unavailable", "Mnet cannot add devices right now. Try again in a moment.");
  }
  const row = await d.db.select({
    enrollmentId: mnetEnrollments.id, userId: mnetEnrollments.userId, userName: users.name, workspaceId: mnetEnrollments.workspaceId,
    workspaceName: organizations.name, deviceKey: mnetEnrollments.deviceKey, deviceName: mnetEnrollments.deviceName,
    platform: mnetEnrollments.platform, role: members.role,
  }).from(mnetEnrollments)
    .innerJoin(users, eq(users.id, mnetEnrollments.userId))
    .innerJoin(organizations, eq(organizations.id, mnetEnrollments.workspaceId))
    .innerJoin(members, eq(members.id, mnetEnrollments.membershipId))
    .where(and(eq(mnetEnrollments.id, id), eq(mnetEnrollments.status, "active"))).get();
  if (!row) throw denied();
  await audit(d.db, { orgId: g.workspaceId, actorUserId: g.userId, action: "mnet.enrollment_created", targetType: "mnet_enrollment", targetId: id, metadata: { platform: g.platform, via: how } });
  return { ...row, platform: row.platform as MnetPlatform };
}

/** Path A: control exchanges the code from an enroll approval, with the device's PKCE verifier and exact binding. */
export async function serviceExchange(d: Deps, p: z.infer<typeof mnetServiceExchange>): Promise<MnetEnrollmentResult> {
  const codeHash = await hash(p.code);
  const row = await d.db.select().from(mnetDevices).where(eq(mnetDevices.codeHash, codeHash)).get();
  if (!row || row.status !== "approved" || row.capability !== "enroll" || row.workspaceId !== p.workspaceId || row.deviceKey !== p.deviceKey
    || row.platform !== p.platform || row.redirectUri !== p.redirectUri || row.state !== p.state || row.challenge !== p.challenge
    || row.challenge !== await hash(p.verifier) || !row.membershipId) throw denied();
  await requireEnrollWorkspace(d, row.workspaceId); // a workspace turned off since the approval joins nothing
  const at = ms(d);
  // The approving session must still be live: the same rule the desktop list exchange keeps.
  const guard = sql`EXISTS (SELECT 1 FROM mnet_devices a WHERE a.id = ${row.id} AND a.code_hash = ${codeHash}
    AND a.status = 'approved' AND a.capability = 'enroll' AND a.expires_at > ${at} AND a.credential_hash IS NULL
    AND ${liveEligibility(d, row.userId, row.workspaceId, row.sessionId, row.membershipId, true)})`;
  return enroll(d, {
    userId: row.userId, workspaceId: row.workspaceId, membershipId: row.membershipId, deviceKey: row.deviceKey,
    deviceName: row.deviceName ?? mnetDefaultDeviceName(p.platform), platform: p.platform,
  }, guard, (newId) => sql`UPDATE mnet_devices SET status = 'enrolled', code_hash = NULL
    WHERE id = ${row.id} AND code_hash = ${codeHash} AND status = 'approved'
      AND EXISTS (SELECT 1 FROM mnet_enrollments n WHERE n.id = ${newId})`, "approval");
}

/** Path B: control redeems a one-use add code for the device that scanned it. */
export async function serviceRedeem(d: Deps, p: z.infer<typeof mnetServiceRedeem>): Promise<MnetEnrollmentResult> {
  const codeHash = await hash(p.code);
  const at = ms(d);
  const row = await d.db.select().from(mnetAddCodes).where(eq(mnetAddCodes.codeHash, codeHash)).get();
  if (!row || row.usedAt || row.expiresAt.getTime() <= at || !row.membershipId) throw denied();
  await requireEnrollWorkspace(d, row.workspaceId);
  const guard = sql`EXISTS (SELECT 1 FROM mnet_add_codes c WHERE c.id = ${row.id} AND c.code_hash = ${codeHash}
    AND c.used_at IS NULL AND c.expires_at > ${at})`;
  return enroll(d, {
    userId: row.userId, workspaceId: row.workspaceId, membershipId: row.membershipId, deviceKey: p.deviceKey,
    deviceName: p.deviceName, platform: p.platform,
  }, guard, (newId) => sql`UPDATE mnet_add_codes SET used_at = ${at}
    WHERE id = ${row.id} AND used_at IS NULL AND EXISTS (SELECT 1 FROM mnet_enrollments n WHERE n.id = ${newId})`, "add_code");
}

/** Control's once a minute re-check. No browser session is involved; unknown ids are not allowed. */
export async function serviceCheck(d: Deps, ids: string[]): Promise<{ results: MnetCheckResult[] }> {
  const unique = [...new Set(ids)];
  const found = new Map<string, MnetCheckResult>();
  for (const part of chunks(unique, ID_CHUNK)) {
    const rows = await d.db.select({
      id: mnetEnrollments.id, userId: mnetEnrollments.userId, userName: users.name, workspaceId: mnetEnrollments.workspaceId, role: members.role,
      allowed: sql<number>`CASE WHEN ${mnetEnrollments.status} = 'active'
        AND ${memberEligibility(mnetEnrollments.userId, mnetEnrollments.workspaceId, mnetEnrollments.membershipId)} THEN 1 ELSE 0 END`,
    }).from(mnetEnrollments)
      .leftJoin(users, eq(users.id, mnetEnrollments.userId))
      .leftJoin(members, eq(members.id, mnetEnrollments.membershipId))
      .where(inIds(mnetEnrollments.id, part));
    for (const r of rows) found.set(r.id, { id: r.id, allowed: Number(r.allowed) === 1, userId: r.userId, userName: r.userName ?? null, workspaceId: r.workspaceId, role: r.role ?? null });
  }
  return { results: unique.map((id) => found.get(id) ?? { id, allowed: false, userId: null, userName: null, workspaceId: null, role: null }) };
}

/** Marks enrollments removed because the device left on the Mnet side. Never calls back to control. */
async function markLeft(d: Deps, ids: string[]): Promise<number> {
  let removed = 0;
  for (const part of chunks([...new Set(ids)], ID_CHUNK)) {
    const rows = await d.db.update(mnetEnrollments).set({ status: "removed", removedAt: d.now(), removedBy: "device" })
      .where(and(inIds(mnetEnrollments.id, part), eq(mnetEnrollments.status, "active")))
      .returning({ id: mnetEnrollments.id, workspaceId: mnetEnrollments.workspaceId, userId: mnetEnrollments.userId });
    for (const r of rows) {
      await audit(d.db, { orgId: r.workspaceId, actorUserId: null, action: "mnet.enrollment_left", targetType: "mnet_enrollment", targetId: r.id, metadata: { userId: r.userId } });
    }
    removed += rows.length;
  }
  return removed;
}

/** Control reports devices that left (left on the device, deleted on control, or expired). */
export async function serviceLeft(d: Deps, ids: string[]): Promise<{ removed: number }> {
  return { removed: await markLeft(d, ids) };
}

// --- Web: the Devices page (browser session, existing CSRF rules) -------------------------------------------------

/** The workspace's devices for any eligible member, with online state from control when it answers. */
export async function workspaceDevices(d: Deps, headers: Headers, workspaceId: string): Promise<MnetWorkspaceDevices> {
  const s = await mnetPerson(d, headers);
  const { member } = await eligible(d, s.userId, workspaceId, s.id, true);
  await requireEnrollWorkspace(d, workspaceId);
  const rows = await d.db.select({
    id: mnetEnrollments.id, deviceName: mnetEnrollments.deviceName, platform: mnetEnrollments.platform,
    userId: mnetEnrollments.userId, userName: users.name, createdAt: mnetEnrollments.createdAt,
  }).from(mnetEnrollments)
    .innerJoin(users, eq(users.id, mnetEnrollments.userId))
    .where(and(
      eq(mnetEnrollments.workspaceId, workspaceId), eq(mnetEnrollments.status, "active"),
      memberEligibility(mnetEnrollments.userId, mnetEnrollments.workspaceId, mnetEnrollments.membershipId),
      liveEligibility(d, s.userId, workspaceId, s.id, member.id, true),
    ))
    .orderBy(users.name, mnetEnrollments.userId, mnetEnrollments.deviceName, mnetEnrollments.id).limit(101);
  const listed = rows.slice(0, 100);
  const presence = listed.length ? await mnetPresence(d, workspaceId) : null;
  const at = ms(d);
  const gone: string[] = [];
  const devices: MnetWorkspaceDevice[] = [];
  for (const r of listed) {
    const p = presence?.get(r.id);
    // Control lists every node it holds for the workspace, online or not. A device it no longer holds has left on
    // the Mnet side, unless it joined in the last few minutes. Without a good answer nothing is treated as gone.
    if (presence && !p && at - r.createdAt.getTime() > PRESENCE_GRACE_MS) { gone.push(r.id); continue; }
    devices.push({
      id: r.id, deviceName: r.deviceName, platform: r.platform as MnetPlatform, userId: r.userId, userName: r.userName,
      mine: r.userId === s.userId,
      online: presence ? (p?.online ?? false) : null,
      lastSeen: p?.lastSeenMs ? new Date(p.lastSeenMs).toISOString() : null,
    });
  }
  if (gone.length) await markLeft(d, gone);
  return { devices, canRemoveAll: member.role === "owner" || member.role === "admin", truncated: rows.length > 100 };
}

/**
 * Removes one enrollment: always the person's own; anyone's in the workspace for its current owners and admins
 * (role read from the caller's live membership of that same workspace, in the same statement). Control is told now.
 */
export async function removeEnrollment(d: Deps, headers: Headers, id: string, defer?: (p: Promise<unknown>) => void): Promise<{ removed: true }> {
  const s = await mnetPerson(d, headers);
  if (!enrollmentId.safeParse(id).success) throw denied();
  const row = await d.db.select({ userId: mnetEnrollments.userId, workspaceId: mnetEnrollments.workspaceId }).from(mnetEnrollments).where(eq(mnetEnrollments.id, id)).get();
  if (!row) throw denied();
  // Qualified by hand: inside these subqueries an unqualified column could bind to an inner table.
  const ws = sql`"mnet_enrollments"."workspace_id"`;
  const adminHere = sql`(EXISTS (SELECT 1 FROM members am WHERE am.user_id = ${s.userId} AND am.organization_id = ${ws}
    AND am.role IN ('owner', 'admin')) AND ${liveEligibility(d, s.userId, ws, s.id)})`;
  // The owner can remove their own device even after losing workspace access.
  const changed = await d.db.update(mnetEnrollments).set({ status: "removed", removedAt: d.now(), removedBy: s.userId })
    .where(and(eq(mnetEnrollments.id, id), eq(mnetEnrollments.status, "active"), or(eq(mnetEnrollments.userId, s.userId), adminHere)))
    .returning({ id: mnetEnrollments.id }).get();
  if (!changed) throw denied();
  await audit(d.db, { orgId: row.workspaceId, actorUserId: s.userId, action: "mnet.enrollment_removed", targetType: "mnet_enrollment", targetId: id, metadata: { own: row.userId === s.userId } });
  const notice = noticeMnetRevoked(d, [id]).catch(() => undefined);
  if (defer) defer(notice); else await notice;
  return { removed: true };
}

/** "Add a device": a one-use code for five minutes, stored hashed, made under the same rules as an approval. */
export async function createAddCode(d: Deps, headers: Headers, workspaceId: string): Promise<MnetAddCode> {
  if (!mnetEnrollOn(d)) throw enrollOff();
  const s = await mnetPerson(d, headers);
  const { member } = await eligible(d, s.userId, workspaceId, s.id, true);
  await requireEnrollWorkspace(d, workspaceId);
  const id = newId("mna");
  const code = randomToken();
  const at = ms(d);
  await d.db.run(sql`DELETE FROM mnet_add_codes WHERE user_id = ${s.userId} AND expires_at < ${at - 86_400_000}`);
  await d.db.run(sql`INSERT INTO mnet_add_codes (id, code_hash, user_id, workspace_id, membership_id, expires_at)
    SELECT ${id}, ${await hash(code)}, ${s.userId}, ${workspaceId}, ${member.id}, ${at + MNET_ADD_CODE_SECONDS * 1000}
    WHERE (SELECT COUNT(*) FROM mnet_add_codes WHERE user_id = ${s.userId} AND used_at IS NULL AND expires_at > ${at}) < ${MAX_LIVE_ADD_CODES}
      AND ${liveEligibility(d, s.userId, workspaceId, s.id, member.id, true)}`);
  const inserted = await d.db.select({ id: mnetAddCodes.id }).from(mnetAddCodes).where(eq(mnetAddCodes.id, id)).get();
  if (!inserted) throw new HttpError(429, "mnet_capacity", "Too many codes waiting to be used. Wait a few minutes for them to expire.");
  await audit(d.db, { orgId: workspaceId, actorUserId: s.userId, action: "mnet.add_code_created", targetType: "mnet_add_code", targetId: id });
  return { code, expiresIn: MNET_ADD_CODE_SECONDS, url: `${d.config.appUrl}/mnet/add?c=${encodeURIComponent(code)}` };
}
