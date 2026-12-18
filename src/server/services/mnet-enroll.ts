import { and, eq, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { atomically } from "../db";
import { members, mnetAddCodes, mnetDevices, mnetEnrollments, organizations, users } from "../db/schema";
import { newId, randomToken } from "../lib/crypto";
import { HttpError } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import {
  denied, digest, eligible, enrollOff, hash, liveEligibility, memberEligibility, mnetDeviceName, mnetEnrollOn, mnetPerson, requireEnrollWorkspace,
  mnetPlatform, mnetVerifier, mnetWorkspaceId, redirectFits,
} from "./mnet";
import { forgetDevices, mnetPresence, noticeMnetRevoked } from "./mnet-control";
import { joinedAt, later, ownSharing, shapeSharing, sharingColumns, unconfirmed, type Defer, type SharingRow } from "./mnet-sharing";
import { notify } from "./suite/notify";
import {
  MNET_ADD_CODE_SECONDS, MNET_LEVELS, mnetCap, mnetDefaultDeviceName,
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

/**
 * Something of the same device's last time here (its newest earlier row, alias od), when it only left by itself or was
 * joining again: then it is the same device coming back, confirmed or not as it was. One that a person removed is not.
 */
const lastTime = (earlier: SQL, what: SQL) => sql`(SELECT CASE WHEN od.removed_by IN ('replaced', 'device') THEN ${what} END ${earlier} ORDER BY od.created_at DESC, od.id DESC LIMIT 1)`;

interface Grant { userId: string; workspaceId: string; membershipId: string | null; deviceKey: string; deviceName: string; platform: MnetPlatform }

/**
 * One unit: retire this key's current row in the workspace, add the new row, then consume the one-use grant.
 * `guard` re-checks the grant itself (still unused, unexpired, exact binding). Every step also carries the person's
 * live eligibility and the device cap, so a revocation between the caller's read and this write leaves nothing
 * changed. Two calls with the same grant: the second finds it consumed and changes nothing. Two grants for the same
 * key: the later unit retires the earlier row, so the one-active-row index never collides.
 *
 * The same key joining again for the same person is the same device: what it shares, what is shared with it, its place
 * among the person's devices, whether it was confirmed and its counters move to the new row (the device ignores a lower
 * rev). So does what it shares when it comes back after leaving by itself (what others shared with it ended when it
 * left). For another person nothing moves. A device that is new here, or that a person removed, starts with the defaults.
 */
async function enroll(d: Deps, g: Grant, guard: SQL, consume: (newId: string) => SQL, how: "approval" | "add_code", defer?: Defer): Promise<MnetEnrollmentResult> {
  const id = newId("enr");
  const at = ms(d);
  const ok = sql`${guard} AND ${memberEligibility(g.userId, g.workspaceId, g.membershipId)}
    AND (SELECT COUNT(*) FROM mnet_enrollments cap WHERE cap.user_id = ${g.userId} AND cap.workspace_id = ${g.workspaceId}
      AND cap.status = 'active' AND cap.device_key <> ${g.deviceKey}) < ${MNET_MAX_DEVICES_PER_PERSON}`;
  // Every earlier row this person had for this key here, and the one this unit retired.
  const earlier = sql`FROM mnet_enrollments od WHERE od.workspace_id = ${g.workspaceId} AND od.user_id = ${g.userId} AND od.device_key = ${g.deviceKey} AND od.id <> ${id}`;
  const retired = sql`${earlier} AND od.status = 'removed' AND od.removed_by = 'replaced' AND od.removed_at = ${at}`;
  const joined = sql`EXISTS (SELECT 1 FROM mnet_enrollments n WHERE n.id = ${id})`;
  // Somebody else had this key here until now: what that device shared ends with it.
  const taken = sql`SELECT od.id FROM mnet_enrollments od WHERE od.workspace_id = ${g.workspaceId} AND od.device_key = ${g.deviceKey} AND od.user_id <> ${g.userId}
    AND od.status = 'removed' AND od.removed_by = 'replaced' AND od.removed_at = ${at}`;
  const alone = sql`NOT EXISTS (SELECT 1 FROM mnet_enrollments oa WHERE oa.user_id = ${g.userId} AND oa.workspace_id = ${g.workspaceId} AND oa.status = 'active')`;
  // Its last row, when it left by itself through the same membership: it kept what it shared, which comes back with it.
  const cameBack = sql`(SELECT CASE WHEN od.removed_by = 'device' AND od.membership_id = ${g.membershipId} THEN od.id END ${earlier} ORDER BY od.created_at DESC, od.id DESC LIMIT 1)`;
  try {
    await atomically(d.db, [
      sql`UPDATE mnet_enrollments SET status = 'removed', removed_at = ${at}, removed_by = 'replaced'
        WHERE workspace_id = ${g.workspaceId} AND device_key = ${g.deviceKey} AND status = 'active' AND ${ok}`,
      sql`INSERT INTO mnet_enrollments (id, user_id, workspace_id, membership_id, device_key, device_name, platform, status, created_at, sharing_rev, always_stop, joined_at, join_seen_at)
        SELECT ${id}, ${g.userId}, ${g.workspaceId}, ${g.membershipId}, ${g.deviceKey}, ${g.deviceName}, ${g.platform}, 'active', ${at},
          COALESCE((SELECT MAX(od.sharing_rev) ${earlier}), 0) + 1, COALESCE((SELECT MAX(od.always_stop) ${earlier}), 0),
          COALESCE(${lastTime(earlier, joinedAt("od"))}, ${at}),
          CASE WHEN COALESCE(${lastTime(earlier, sql`1`)}, 0) = 1 THEN ${lastTime(earlier, sql`od.join_seen_at`)} WHEN ${alone} THEN ${at} END WHERE ${ok}`,
      sql`UPDATE mnet_enrollments SET sharing_rev = sharing_rev + 1 WHERE status = 'active' AND id <> ${id} AND ${joined}
        AND id IN (SELECT enrollment_id FROM mnet_grants WHERE kind = 'device' AND target_id IN (SELECT od.id ${retired}))`,
      sql`UPDATE mnet_grants SET target_id = ${id} WHERE kind = 'device' AND target_id IN (SELECT od.id ${retired}) AND ${joined}`,
      sql`UPDATE mnet_grants SET enrollment_id = ${id} WHERE (enrollment_id IN (SELECT od.id ${retired}) OR enrollment_id = ${cameBack}) AND ${joined}`,
      sql`DELETE FROM mnet_grants WHERE ${joined} AND (enrollment_id IN (${taken}) OR (kind = 'device' AND target_id IN (${taken})))`,
      // The defaults, unless the device came back with its own choices: an owner may have taken every grant away, which
      // a rev above the first one says. Every change raises it; a device that is new here, or that a person removed,
      // starts anew.
      sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at)
        SELECT 'mgr_' || lower(hex(randomblob(8))), ${id}, ${g.workspaceId}, st.kind, '', st.level, ${at}, ${at}
        FROM (SELECT 'mine' AS kind, 'control' AS level UNION ALL SELECT 'everyone', 'see'
          WHERE EXISTS (SELECT 1 FROM mnet_policies po WHERE po.workspace_id = ${g.workspaceId} AND po.fresh = 'see')) st
        WHERE ${joined} AND NOT EXISTS (SELECT 1 FROM mnet_grants eg WHERE eg.enrollment_id = ${id})
          AND NOT EXISTS (SELECT 1 ${retired} AND od.sharing_rev > 1)
          AND NOT EXISTS (SELECT 1 FROM mnet_enrollments lr WHERE lr.id = ${cameBack} AND lr.sharing_rev > 1)`,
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
    platform: mnetEnrollments.platform, role: members.role, since: mnetEnrollments.joinedAt,
  }).from(mnetEnrollments)
    .innerJoin(users, eq(users.id, mnetEnrollments.userId))
    .innerJoin(organizations, eq(organizations.id, mnetEnrollments.workspaceId))
    .innerJoin(members, eq(members.id, mnetEnrollments.membershipId))
    .where(and(eq(mnetEnrollments.id, id), eq(mnetEnrollments.status, "active"))).get();
  if (!row) throw denied();
  await audit(d.db, { orgId: g.workspaceId, actorUserId: g.userId, action: "mnet.enrollment_created", targetType: "mnet_enrollment", targetId: id, metadata: { platform: g.platform, via: how } });
  const { since, ...result } = row;
  // A device that is new to this person, not one joining again. security.*: always delivered; notify never throws.
  if (since?.getTime() === at) {
    await later(notify(d, g.workspaceId, g.userId, { type: "security.mnet_joined", entityType: "mnet_device", entityId: id, title: `${g.deviceName} joined your account` }), defer);
  }
  return { ...result, platform: row.platform as MnetPlatform };
}

/** Path A: control exchanges the code from an enroll approval, with the device's PKCE verifier and exact binding. */
export async function serviceExchange(d: Deps, p: z.infer<typeof mnetServiceExchange>, defer?: Defer): Promise<MnetEnrollmentResult> {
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
      AND EXISTS (SELECT 1 FROM mnet_enrollments n WHERE n.id = ${newId})`, "approval", defer);
}

/** Path B: control redeems a one-use add code for the device that scanned it. */
export async function serviceRedeem(d: Deps, p: z.infer<typeof mnetServiceRedeem>, defer?: Defer): Promise<MnetEnrollmentResult> {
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
    WHERE id = ${row.id} AND used_at IS NULL AND EXISTS (SELECT 1 FROM mnet_enrollments n WHERE n.id = ${newId})`, "add_code", defer);
}

/**
 * Control's once a minute re-check, with what each allowed device shares. No browser session is involved; unknown ids are
 * not allowed. Whether a device is allowed and what it shares are read in one statement.
 */
export async function serviceCheck(d: Deps, ids: string[]): Promise<{ results: MnetCheckResult[] }> {
  const unique = [...new Set(ids)];
  const found = new Map<string, MnetCheckResult>();
  const now = ms(d);
  /** Reads one part and returns the allowed devices that have their first rev and no grant. */
  const ask = async (part: string[]): Promise<string[]> => {
    const rows = await d.db.all<{ id: string; userId: string; userName: string | null; workspaceId: string; role: string | null; allowed: number } & SharingRow>(sql`
      WITH c AS MATERIALIZED (SELECT e.*, (e.status = 'active' AND ${memberEligibility(sql`e.user_id`, sql`e.workspace_id`, sql`e.membership_id`)}) AS allowed
        FROM mnet_enrollments e WHERE ${inIds(sql`e.id`, part)})
      SELECT c.id AS "id", c.user_id AS "userId", un.name AS "userName", c.workspace_id AS "workspaceId", mr.role AS "role", c.allowed AS "allowed", ${sharingColumns(false)}
      FROM c LEFT JOIN users un ON un.id = c.user_id LEFT JOIN members mr ON mr.id = c.membership_id LEFT JOIN mnet_enrollments h ON h.id = c.id AND c.allowed = 1`);
    const bare: string[] = [];
    for (const r of rows) {
      const result: MnetCheckResult = { id: r.id, allowed: Number(r.allowed) === 1, userId: r.userId, userName: r.userName ?? null, workspaceId: r.workspaceId, role: r.role ?? null };
      if (result.allowed) {
        result.sharing = shapeSharing(r, now);
        if (result.sharing.rev === 1 && !result.sharing.grants.length) bare.push(r.id);
      }
      found.set(r.id, result);
    }
    return bare;
  };
  for (const part of chunks(unique, ID_CHUNK)) {
    const bare = await ask(part);
    for (const id of bare) await settle(d, id);
    if (bare.length) await ask(bare);
  }
  return { results: unique.map((id) => found.get(id) ?? { id, allowed: false, userId: null, userName: null, workspaceId: null, role: null }) };
}

/**
 * A row the previous release wrote: between migration 0216 and this release, or after a roll back. It is recognised by
 * its first rev (every change raises it, taking a grant away included) and having no grant. It gets what this release
 * would have given it: the same device's choices when it was joining again, else what the migration gave the others. A
 * device whose owner had changed its sharing before never gets the defaults back. Finds nothing otherwise.
 */
async function settle(d: Deps, id: string): Promise<void> {
  const at = ms(d);
  const me = sql`EXISTS (SELECT 1 FROM mnet_enrollments me WHERE me.id = ${id} AND me.status = 'active' AND me.sharing_rev = 1)`;
  const earlier = sql`FROM mnet_enrollments od JOIN mnet_enrollments me ON me.id = ${id} WHERE od.user_id = me.user_id AND od.workspace_id = me.workspace_id AND od.device_key = me.device_key AND od.id <> me.id`;
  const before = sql`(SELECT od.id ${earlier} AND od.removed_by = 'replaced' AND od.removed_at = me.created_at LIMIT 1)`;
  const first = sql`NOT EXISTS (SELECT 1 FROM mnet_enrollments oa JOIN mnet_enrollments me ON me.id = ${id} WHERE oa.user_id = me.user_id AND oa.workspace_id = me.workspace_id
    AND oa.status = 'active' AND oa.id <> me.id AND ${joinedAt("oa")} < ${joinedAt("me")})`;
  await atomically(d.db, [
    sql`UPDATE mnet_enrollments SET sharing_rev = sharing_rev + 1 WHERE status = 'active' AND id <> ${id} AND ${me} AND id IN (SELECT enrollment_id FROM mnet_grants WHERE kind = 'device' AND target_id = ${before})`,
    sql`UPDATE mnet_grants SET target_id = ${id} WHERE kind = 'device' AND target_id = ${before} AND ${me}`,
    sql`UPDATE mnet_grants SET enrollment_id = ${id} WHERE enrollment_id = ${before} AND ${me}`,
    sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at)
      SELECT 'mgr_' || lower(hex(randomblob(8))), e.id, e.workspace_id, 'mine', '', 'control', ${at}, ${at} FROM mnet_enrollments e
      WHERE e.id = ${id} AND ${me} AND NOT EXISTS (SELECT 1 FROM mnet_grants eg WHERE eg.enrollment_id = e.id) AND NOT EXISTS (SELECT 1 ${earlier} AND od.sharing_rev > 1)
      ON CONFLICT (enrollment_id, kind, target_id) DO NOTHING`,
    sql`UPDATE mnet_enrollments SET sharing_rev = COALESCE((SELECT MAX(od.sharing_rev) ${earlier}), 0) + 1, always_stop = COALESCE((SELECT MAX(od.always_stop) ${earlier}), 0),
        joined_at = COALESCE(${lastTime(earlier, joinedAt("od"))}, created_at),
        join_seen_at = COALESCE(join_seen_at, CASE WHEN COALESCE(${lastTime(earlier, sql`1`)}, 0) = 1 THEN ${lastTime(earlier, sql`od.join_seen_at`)} WHEN ${first} THEN ${at} END)
      WHERE id = ${id} AND status = 'active' AND sharing_rev = 1`,
  ]);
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
    await forgetDevices(d, rows.map((r) => r.id));
    removed += rows.length;
  }
  return removed;
}

/** Control reports devices that left (left on the device, deleted on control, or expired). */
export async function serviceLeft(d: Deps, ids: string[]): Promise<{ removed: number }> {
  return { removed: await markLeft(d, ids) };
}

// --- Web: the Devices page (browser session, existing CSRF rules) -------------------------------------------------

interface ListedRow extends SharingRow {
  id: string; name: string; platform: MnetPlatform; userId: string; userName: string; createdAt: number; given: number; since: number | null;
}

/**
 * The caller's own devices with who can use them, the devices other people share with them, and for owners and admins
 * the rest by name, owner and kind only (to remove them). Which is which is decided inside the statement that reads.
 * Online state comes from control when it answers, and only for devices the caller may see.
 */
export async function workspaceDevices(d: Deps, headers: Headers, workspaceId: string): Promise<MnetWorkspaceDevices> {
  const s = await mnetPerson(d, headers);
  const { member } = await eligible(d, s.userId, workspaceId, s.id, true);
  await requireEnrollWorkspace(d, workspaceId);
  const live = liveEligibility(d, s.userId, workspaceId, s.id, member.id, true);
  const eligibleOwner = memberEligibility(sql`e.user_id`, sql`e.workspace_id`, sql`e.membership_id`);
  // The caller is live through this membership. A grant older than it was given to them before they last left.
  const forMe = sql`g.kind = 'person' AND g.target_id = ${s.userId} AND EXISTS (SELECT 1 FROM members cm WHERE cm.id = ${member.id} AND cm.created_at <= g.updated_at)`;
  const given = sql`COALESCE((SELECT MAX(CASE g.level WHEN 'control' THEN 3 WHEN 'view' THEN 2 WHEN 'see' THEN 1 ELSE 0 END) FROM mnet_grants g
    WHERE g.enrollment_id = e.id AND g.workspace_id = ${workspaceId} AND (g.kind = 'everyone' OR (${forMe}))), 0)`;
  const admin = sql`EXISTS (SELECT 1 FROM members am WHERE am.id = ${member.id} AND am.user_id = ${s.userId} AND am.organization_id = ${workspaceId} AND am.role IN ('owner', 'admin'))`;
  // The page reads this every 30 seconds, so it never goes through the whole workspace: the caller's own devices, then
  // what is shared with them by name, then with everyone, then (owners and admins) the rest, each from an index and no
  // further than the page can show.
  const sharedWith = (which: SQL) => sql`SELECT e.id FROM mnet_grants g CROSS JOIN mnet_enrollments e ON e.id = g.enrollment_id
    WHERE ${which} AND g.workspace_id = ${workspaceId} AND e.workspace_id = ${workspaceId} AND g.level IN ('see', 'view', 'control') AND e.status = 'active'
      AND e.user_id <> ${s.userId} AND ${eligibleOwner} LIMIT 101`;
  const rows = await d.db.all<ListedRow>(sql`
    WITH near AS MATERIALIZED (
        SELECT * FROM (SELECT e.id FROM mnet_enrollments e WHERE e.user_id = ${s.userId} AND e.workspace_id = ${workspaceId} AND e.status = 'active' AND ${eligibleOwner} LIMIT 101)
        UNION SELECT * FROM (${sharedWith(forMe)})
        UNION SELECT * FROM (${sharedWith(sql`g.kind = 'everyone' AND g.target_id = ''`)})),
      pick AS MATERIALIZED (SELECT id FROM near
        UNION SELECT * FROM (SELECT e.id FROM mnet_enrollments e WHERE e.workspace_id = ${workspaceId} AND e.status = 'active' AND ${admin} AND (SELECT COUNT(*) FROM near) < 101 AND ${eligibleOwner} LIMIT 101)),
      v AS MATERIALIZED (SELECT e.id, e.device_name, e.platform, e.user_id, e.created_at, CASE WHEN e.user_id = ${s.userId} THEN 3 ELSE ${given} END AS given
        FROM pick CROSS JOIN mnet_enrollments e ON e.id = pick.id WHERE ${live})
    SELECT v.id AS "id", v.device_name AS "name", v.platform AS "platform", v.user_id AS "userId", un.name AS "userName", v.created_at AS "createdAt", v.given AS "given",
      CASE WHEN h.id IS NOT NULL AND ${unconfirmed("h")} THEN ${joinedAt("h")} END AS "since", ${sharingColumns(true)}
    FROM v JOIN users un ON un.id = v.user_id LEFT JOIN mnet_enrollments h ON h.id = v.id AND h.user_id = ${s.userId}
    ORDER BY v.user_id <> ${s.userId}, v.given = 0, un.name, v.user_id, v.device_name, v.id LIMIT 101`);
  const listed = rows.slice(0, 100);
  const presence = listed.length ? await mnetPresence(d, workspaceId) : null;
  const at = ms(d);
  const gone: string[] = [];
  const devices: MnetWorkspaceDevice[] = [];
  for (const r of listed) {
    const p = presence?.get(r.id);
    // Control lists every node it holds for the workspace, online or not. A device it no longer holds has left on
    // the Mnet side, unless it joined in the last few minutes. Without a good answer nothing is treated as gone.
    if (presence && !p && at - Number(r.createdAt) > PRESENCE_GRACE_MS) { gone.push(r.id); continue; }
    const mine = r.userId === s.userId;
    const access = mnetCap(r.platform, MNET_LEVELS[Number(r.given)] ?? "none");
    const shared = mine || access !== "none";
    devices.push({
      id: r.id, deviceName: r.name, platform: r.platform, userId: r.userId, userName: r.userName, mine,
      online: shared && presence ? (p?.online ?? false) : null,
      lastSeen: shared && p?.lastSeenMs ? new Date(p.lastSeenMs).toISOString() : null,
      shared,
      ...(mine ? { sharing: ownSharing(r, at) } : { access }),
      ...(r.since === null ? {} : { unconfirmedSince: new Date(Number(r.since)).toISOString() }),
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
  await forgetDevices(d, [id]);
  await later(noticeMnetRevoked(d, [id]), defer);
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
