import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { atomically } from "../db";
import { newId } from "../lib/crypto";
import { HttpError } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { denied, eligible, liveEligibility, liveMember, memberEligibility, mnetDeviceName, mnetPerson, mnetWorkspaceId, requireEnrollWorkspace } from "./mnet";
import { noticeMnetSharing } from "./mnet-control";
import {
  MNET_LEVELS, MNET_MAX_GRANTS, mnetRank,
  type MnetEndedBy, type MnetGrantKind, type MnetLevel, type MnetOwnSharing, type MnetPeople, type MnetPolicy, type MnetSession, type MnetSharing,
} from "@/shared/mnet";

/**
 * Who can use a device. A grant is stored on the device it opens (the host) and nothing else gives access: being an
 * admin is never looked at here. Every read and write carries its permission check inside the same SQL statement.
 *
 * Aliases: `h` is always the host enrollment and `g` a grant of it. u, m, o and s belong to the eligibility checks in
 * ./mnet.ts and are never used outside them.
 */

export const mnetTargetId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const grantFields = { kind: z.enum(["mine", "device", "person", "everyone"]), targetId: z.union([mnetTargetId, z.literal("")]), level: z.enum(MNET_LEVELS) };
const named = (r: { kind: string; targetId: string }) => (r.kind === "person" || r.kind === "device") === (r.targetId !== "");
export const mnetGrantRequest = z.object(grantFields).strict().refine(named);
export const mnetGrantOp = z.object({ op: z.literal("grant"), enrollmentId: mnetTargetId, ...grantFields }).strict().refine(named);
export const mnetRenameRequest = z.object({ deviceName: mnetDeviceName }).strict();
export const mnetPolicyRequest = z.object({ alwaysAllowed: z.boolean(), fresh: z.enum(["none", "see"]) }).strict();

const invalid = (message: string) => new HttpError(400, "invalid_request", message);
export type Defer = ((p: Promise<unknown>) => void) | undefined;
export const later = async (p: Promise<unknown>, defer: Defer) => { const quiet = p.catch(() => undefined); if (defer) defer(quiet); else await quiet; };

// --- The one rule for a live grant --------------------------------------------------------------------------------

/**
 * A grant (or an Always allow entry) whose target still counts for host `h`. A person must be an eligible member now,
 * through a membership that is not newer than the grant: someone who left and was invited again starts with nothing,
 * even when the clean-up after they left failed. A device must be another active device of the same owner.
 */
const liveTarget = (kind: SQL, target: SQL, since: SQL) => sql`(${kind} IN ('mine', 'everyone')
  OR (${kind} = 'person' AND ${target} <> h.user_id AND EXISTS (SELECT 1 FROM members m
    JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id
    WHERE m.user_id = ${target} AND m.organization_id = h.workspace_id AND ${liveMember()} AND m.created_at <= ${since}))
  OR (${kind} = 'device' AND ${target} <> h.id AND EXISTS (SELECT 1 FROM mnet_enrollments ld
    WHERE ld.id = ${target} AND ld.user_id = h.user_id AND ld.workspace_id = h.workspace_id AND ld.status = 'active'
      AND ${memberEligibility(sql`ld.user_id`, sql`ld.workspace_id`, sql`ld.membership_id`)})))`;
const liveGrant = liveTarget(sql`g.kind`, sql`g.target_id`, sql`g.updated_at`);
const nameOf = (kind: SQL, target: SQL) => sql`CASE ${kind} WHEN 'person' THEN (SELECT pn.name FROM users pn WHERE pn.id = ${target})
  WHEN 'device' THEN (SELECT dn.device_name FROM mnet_enrollments dn WHERE dn.id = ${target}) ELSE '' END`;

/** The columns of a host's sharing, over the alias `h`. One statement, so a rev is never paired with another rev's grants. */
export const sharingColumns = (names: boolean): SQL => {
  const name = (kind: SQL, target: SQL) => (names ? sql`, 'name', ${nameOf(kind, target)}` : sql``);
  const a = { kind: sql`json_extract(a.value, '$.kind')`, target: sql`json_extract(a.value, '$.id')` };
  return sql`h.sharing_rev AS "rev", h.device_name AS "deviceName", h.always_stop AS "alwaysStop", h.always_paused AS "paused",
    COALESCE((SELECT po.always_allowed FROM mnet_policies po WHERE po.workspace_id = h.workspace_id), 1) AS "alwaysAllowed",
    (SELECT json_group_array(json_object('kind', g.kind, 'id', g.target_id, 'level', g.level${name(sql`g.kind`, sql`g.target_id`)}))
      FROM mnet_grants g WHERE g.enrollment_id = h.id AND ${liveGrant}) AS "grants",
    CASE WHEN h.always_copy IS NULL THEN NULL ELSE (SELECT json_group_array(json_object('kind', ${a.kind}, 'id', ${a.target},
        'level', json_extract(a.value, '$.level'), 'until', json_extract(a.value, '$.until')${name(a.kind, a.target)}))
      FROM json_each(CASE WHEN json_valid(h.always_copy) THEN h.always_copy ELSE '[]' END) a
      WHERE ${a.kind} IN ('device', 'person') AND ${liveTarget(a.kind, a.target, sql`9e15`)}) END AS "always"`;
};
export interface SharingRow { rev: number; deviceName: string; alwaysStop: number; paused: number; alwaysAllowed: number; grants: string; always: string | null }

const KIND_ORDER: Record<MnetGrantKind, number> = { mine: 0, device: 1, person: 2, everyone: 3 };
type Named<T> = T & { name?: string };

/**
 * A row as both sides read it. The Always allow copy is only for display: expired entries go, and an entry is never
 * shown above what the grants still allow (the device itself decides, this only keeps the list honest).
 */
export function shapeSharing(r: SharingRow, now: number) {
  const grants = (JSON.parse(r.grants) as Named<MnetSharing["grants"][number]>[])
    .sort((x, y) => KIND_ORDER[x.kind] - KIND_ORDER[y.kind] || (x.name ?? "").localeCompare(y.name ?? "") || (x.id < y.id ? -1 : 1));
  const given = (kind: MnetGrantKind, id: string): MnetLevel => grants.filter((g) => (g.kind === kind && g.id === id) || g.kind === "everyone" || (kind === "device" && g.kind === "mine"))
    .reduce<MnetLevel>((best, g) => (mnetRank(g.level) > mnetRank(best) ? g.level : best), "none");
  const always = (r.always ? JSON.parse(r.always) as Named<MnetSharing["always"][number]>[] : []).flatMap((e) => {
    const allowed = given(e.kind, e.id);
    if ((e.until !== null && e.until <= now) || mnetRank(allowed) < mnetRank("view")) return [];
    return [{ ...e, level: allowed === "view" ? "view" as const : e.level }];
  });
  return { rev: Number(r.rev), deviceName: r.deviceName, grants, alwaysAllowed: Number(r.alwaysAllowed) === 1, alwaysStop: Number(r.alwaysStop), always, paused: Number(r.paused) === 1 };
}
export function ownSharing(r: SharingRow, now: number): MnetOwnSharing {
  const { rev, grants, always, paused } = shapeSharing(r, now);
  return { rev, grants: grants.map((g) => ({ kind: g.kind, id: g.id, name: g.name ?? "", level: g.level })), always: always.map((a) => ({ kind: a.kind, id: a.id, name: a.name ?? "", level: a.level, until: a.until })), paused };
}

/** Tells control about these devices' sharing now. Best effort, like `revoked`: the minute check is the backstop. */
export async function pushSharing(d: Deps, which: { ids: string[] } | { workspaceId: string }): Promise<void> {
  const chosen = "ids" in which ? inIds(sql`h.id`, which.ids) : sql`h.workspace_id = ${which.workspaceId}`;
  let after = "";
  for (;;) {
    const rows = await d.db.all<SharingRow & { id: string }>(sql`SELECT h.id AS "id", ${sharingColumns(false)} FROM mnet_enrollments h
      WHERE ${chosen} AND h.status = 'active' AND h.id > ${after}
        AND ${memberEligibility(sql`h.user_id`, sql`h.workspace_id`, sql`h.membership_id`)} ORDER BY h.id LIMIT 50`);
    if (!rows.length) return;
    await noticeMnetSharing(d, rows.map((r) => ({ id: r.id, sharing: shapeSharing(r, d.now().getTime()) })));
    if (rows.length < 50) return;
    after = rows[rows.length - 1].id;
  }
}

// --- Which of a person's devices came first -----------------------------------------------------------------------

/** When a device first joined: kept when the same key joins again. Two devices at the same moment: neither is older. */
export const joinedAt = (x: string) => sql`COALESCE(${sql.raw(x)}.joined_at, ${sql.raw(x)}.created_at)`;
/**
 * A new device nobody has confirmed, while its owner has an older active one here. A QR code lets a device join without
 * signing in on it, so until the owner has seen it, it is told nothing it could use to stay hidden.
 */
export const unconfirmed = (x: string) => sql`(${sql.raw(x)}.join_seen_at IS NULL AND EXISTS (SELECT 1 FROM mnet_enrollments el
  WHERE el.user_id = ${sql.raw(x)}.user_id AND el.workspace_id = ${sql.raw(x)}.workspace_id AND el.status = 'active' AND ${joinedAt("el")} < ${joinedAt(x)}))`;

// --- Changing a device's own sharing ------------------------------------------------------------------------------

/** Who is changing a device: `ok` is true only while that is allowed, and goes into every statement. */
export interface Owner { id: string; ok: SQL; userId: string; workspaceId: string; via: "multies" | "device" }

/** The signed-in person's own active device. Never an admin's way to somebody else's. */
export async function ownerInBrowser(d: Deps, headers: Headers, id: string, needsFlag = true): Promise<Owner> {
  const s = await mnetPerson(d, headers);
  if (!mnetTargetId.safeParse(id).success) throw denied();
  const ok = sql`EXISTS (SELECT 1 FROM mnet_enrollments ok WHERE ok.id = ${id} AND ok.user_id = ${s.userId} AND ok.status = 'active'
    AND ${liveEligibility(d, s.userId, sql`ok.workspace_id`, s.id, sql`ok.membership_id`, true)})`;
  const row = (await d.db.all<{ workspaceId: string }>(sql`SELECT e.workspace_id AS "workspaceId" FROM mnet_enrollments e WHERE e.id = ${id} AND ${ok}`))[0];
  if (!row) throw denied();
  if (needsFlag) await requireEnrollWorkspace(d, row.workspaceId);
  return { id, ok, userId: s.userId, workspaceId: row.workspaceId, via: "multies" };
}
/** A device acting for itself through Mnet control: active, and its owner still eligible. */
export async function ownerAtDevice(d: Deps, id: string): Promise<Owner> {
  const ok = sql`EXISTS (SELECT 1 FROM mnet_enrollments ok WHERE ok.id = ${id} AND ok.status = 'active'
    AND ${memberEligibility(sql`ok.user_id`, sql`ok.workspace_id`, sql`ok.membership_id`)})`;
  const row = (await d.db.all<{ userId: string; workspaceId: string }>(sql`SELECT e.user_id AS "userId", e.workspace_id AS "workspaceId" FROM mnet_enrollments e WHERE e.id = ${id} AND ${ok}`))[0];
  if (!row) throw denied();
  return { id, ok, ...row, via: "device" };
}

async function sharingOf(d: Deps, who: Owner): Promise<SharingRow> {
  const row = (await d.db.all<SharingRow>(sql`SELECT ${sharingColumns(true)} FROM mnet_enrollments h WHERE h.id = ${who.id} AND ${who.ok}`))[0];
  if (!row) throw denied();
  return row;
}
const record = (d: Deps, who: Owner, action: string, metadata: Record<string, unknown>) =>
  audit(d.db, { orgId: who.workspaceId, actorUserId: who.userId, action, targetType: "mnet_enrollment", targetId: who.id, metadata: { ...metadata, via: who.via } });

/**
 * Sets or removes one grant. One unit: grants whose target is gone are dropped, the rev goes up only when something will
 * change, then the change itself. The last two test the same thing, and nothing between them alters it.
 */
export async function changeGrant(d: Deps, who: Owner, g: { kind: MnetGrantKind; targetId: string; level: MnetLevel }, defer?: Defer): Promise<MnetOwnSharing> {
  const at = d.now().getTime();
  const before = shapeSharing(await sharingOf(d, who), at).grants.find((x) => x.kind === g.kind && x.id === g.targetId)?.level ?? "none";
  const same = sql`eg.enrollment_id = ${who.id} AND eg.kind = ${g.kind} AND eg.target_id = ${g.targetId}`;
  const held = (extra: SQL) => sql`EXISTS (SELECT 1 FROM mnet_grants eg WHERE ${same}${extra})`;
  const fits = sql`${who.ok} AND NOT ${held(sql` AND eg.level = ${g.level}`)}
    AND EXISTS (SELECT 1 FROM mnet_enrollments h WHERE h.id = ${who.id} AND ${liveTarget(sql`${g.kind}`, sql`${g.targetId}`, sql`${at}`)})
    AND (${held(sql``)} OR (SELECT COUNT(*) FROM mnet_grants cg WHERE cg.enrollment_id = ${who.id}) < ${MNET_MAX_GRANTS})`;
  const will = g.level === "none" ? sql`${who.ok} AND ${held(sql``)}` : fits;
  await atomically(d.db, [
    sql`DELETE FROM mnet_grants WHERE enrollment_id = ${who.id} AND ${who.ok} AND id NOT IN (SELECT g.id FROM mnet_grants g
      JOIN mnet_enrollments h ON h.id = g.enrollment_id WHERE g.enrollment_id = ${who.id} AND ${liveGrant})`,
    sql`UPDATE mnet_enrollments SET sharing_rev = sharing_rev + 1 WHERE id = ${who.id} AND ${will}`,
    g.level === "none"
      ? sql`DELETE FROM mnet_grants WHERE enrollment_id = ${who.id} AND kind = ${g.kind} AND target_id = ${g.targetId} AND ${who.ok}`
      : sql`INSERT INTO mnet_grants (id, enrollment_id, kind, target_id, level, created_at, updated_at)
        SELECT ${newId("mgr")}, ${who.id}, ${g.kind}, ${g.targetId}, ${g.level}, ${at}, ${at} WHERE ${fits}
        ON CONFLICT (enrollment_id, kind, target_id) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at`,
  ]);
  const row = await sharingOf(d, who);
  const after = shapeSharing(row, at);
  if (g.level !== "none" && after.grants.find((x) => x.kind === g.kind && x.id === g.targetId)?.level !== g.level) {
    if (after.grants.length >= MNET_MAX_GRANTS) throw new HttpError(409, "mnet_limit", `A device can be shared with at most ${MNET_MAX_GRANTS} people and devices. Remove one first.`);
    throw invalid(g.kind === "person" ? "Choose someone else in this workspace." : "Choose another of your own devices in this workspace.");
  }
  if (before !== g.level) {
    // Owners and admins read the audit log, and may not learn whom a teammate shares with: only that it changed.
    await record(d, who, "mnet.grant_changed", {});
    await later(pushSharing(d, { ids: [who.id] }), defer);
  }
  return ownSharing(row, at);
}

export async function renameDevice(d: Deps, who: Owner, deviceName: string, defer?: Defer): Promise<{ deviceName: string }> {
  const changed = await d.db.all(sql`UPDATE mnet_enrollments SET device_name = ${deviceName}, sharing_rev = sharing_rev + 1
    WHERE id = ${who.id} AND device_name <> ${deviceName} AND ${who.ok} RETURNING id`);
  if (changed.length) {
    await record(d, who, "mnet.device_renamed", {});
    await later(pushSharing(d, { ids: [who.id] }), defer);
  }
  return { deviceName: (await sharingOf(d, who)).deviceName };
}

/**
 * Stops Always allow on the whole device. The copy goes at once, and the higher number makes the device drop its own
 * entries. Nothing here, for anyone, can turn it on: that needs the owner at the device.
 */
export async function stopAlways(d: Deps, who: Owner, defer?: Defer): Promise<MnetOwnSharing> {
  const changed = await d.db.all(sql`UPDATE mnet_enrollments SET always_stop = always_stop + 1, sharing_rev = sharing_rev + 1, always_copy = NULL, always_paused = 0
    WHERE id = ${who.id} AND ${who.ok} RETURNING id`);
  if (!changed.length) throw denied();
  await record(d, who, "mnet.always_stopped", {});
  await later(pushSharing(d, { ids: [who.id] }), defer);
  return ownSharing(await sharingOf(d, who), d.now().getTime());
}

/** "It was me": the owner, signed in to Multies, confirms a device that joined their account. */
export async function confirmJoin(d: Deps, who: Owner): Promise<{ confirmed: true }> {
  const changed = await d.db.all(sql`UPDATE mnet_enrollments SET join_seen_at = ${d.now().getTime()} WHERE id = ${who.id} AND join_seen_at IS NULL AND ${who.ok} RETURNING id`);
  if (changed.length) await record(d, who, "mnet.device_confirmed", {});
  return { confirmed: true };
}

/**
 * The grants that point at these devices go, each with a rev, when the devices leave or are removed. Reads ignore such
 * grants anyway, so this only tidies up and never throws.
 */
export async function forgetDevices(d: Deps, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const gone = sql`kind = 'device' AND ${inIds(sql`target_id`, ids)}`;
  try {
    await atomically(d.db, [
      sql`UPDATE mnet_enrollments SET sharing_rev = sharing_rev + 1 WHERE status = 'active' AND id IN (SELECT enrollment_id FROM mnet_grants WHERE ${gone})`,
      sql`DELETE FROM mnet_grants WHERE ${gone}`,
    ]);
  } catch (err) { d.reportError?.(err, { where: "mnet.forget_devices" }); }
}

// --- Workspace rules and people -----------------------------------------------------------------------------------

async function memberOf(d: Deps, headers: Headers, workspaceId: string) {
  const s = await mnetPerson(d, headers);
  const { member } = await eligible(d, s.userId, workspaceId, s.id, true);
  await requireEnrollWorkspace(d, workspaceId);
  return { userId: s.userId, live: liveEligibility(d, s.userId, workspaceId, s.id, member.id, true) };
}
export async function readPolicy(d: Deps, headers: Headers, workspaceId: string): Promise<MnetPolicy> {
  const { live } = await memberOf(d, headers, workspaceId);
  const row = (await d.db.all<{ alwaysAllowed: number; fresh: "none" | "see" }>(sql`SELECT COALESCE(p.always_allowed, 1) AS "alwaysAllowed", COALESCE(p.fresh, 'none') AS "fresh"
    FROM organizations w LEFT JOIN mnet_policies p ON p.workspace_id = w.id WHERE w.id = ${workspaceId} AND ${live}`))[0];
  if (!row) throw denied();
  return { alwaysAllowed: Number(row.alwaysAllowed) === 1, fresh: row.fresh };
}
/**
 * Owners and admins only. Turning Always allow off also counts as a stop on every device, so a device that is offline
 * now and only comes back after it was allowed again still drops its entries: each owner turns it on again at the device.
 */
export async function writePolicy(d: Deps, headers: Headers, workspaceId: string, p: MnetPolicy, defer?: Defer): Promise<MnetPolicy> {
  const { userId, live } = await memberOf(d, headers, workspaceId);
  const before = await readPolicy(d, headers, workspaceId);
  const at = d.now().getTime();
  const admin = sql`${live} AND EXISTS (SELECT 1 FROM members ad WHERE ad.user_id = ${userId} AND ad.organization_id = ${workspaceId} AND ad.role IN ('owner', 'admin'))`;
  const isAdmin = (await d.db.all(sql`SELECT 1 AS "ok" WHERE ${admin}`)).length;
  if (!isAdmin) throw new HttpError(403, "mnet_denied", "Only owners and admins can change this.");
  const allowed = p.alwaysAllowed ? 1 : 0;
  await atomically(d.db, [
    sql`UPDATE mnet_enrollments SET always_stop = always_stop + 1, sharing_rev = sharing_rev + 1, always_copy = NULL, always_paused = 0
      WHERE workspace_id = ${workspaceId} AND status = 'active' AND ${allowed} = 0
        AND COALESCE((SELECT always_allowed FROM mnet_policies WHERE workspace_id = ${workspaceId}), 1) = 1 AND ${admin}`,
    sql`INSERT INTO mnet_policies (workspace_id, always_allowed, fresh, updated_by, updated_at)
      SELECT ${workspaceId}, ${allowed}, ${p.fresh}, ${userId}, ${at} WHERE ${admin}
      ON CONFLICT (workspace_id) DO UPDATE SET always_allowed = excluded.always_allowed, fresh = excluded.fresh, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ]);
  const now = await readPolicy(d, headers, workspaceId);
  if (now.alwaysAllowed !== before.alwaysAllowed || now.fresh !== before.fresh) {
    await audit(d.db, { orgId: workspaceId, actorUserId: userId, action: "mnet.policy_changed", targetType: "workspace", targetId: workspaceId, metadata: { ...now } });
  }
  if (now.alwaysAllowed !== before.alwaysAllowed) await later(pushSharing(d, { workspaceId }), defer);
  return now;
}

/** The most people one list holds. */
export const MNET_MAX_PEOPLE = 500;
/** People who can be given access, as JSON, for a workspace and without the person asking. */
export const peopleJson = (workspaceId: SQL, exceptUserId: SQL) => sql`(SELECT json_group_array(json_object('id', pl.id, 'name', pl.name)) FROM (
  SELECT u.id, u.name FROM members m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.organization_id
  WHERE m.organization_id = ${workspaceId} AND m.user_id <> ${exceptUserId} AND ${liveMember()} ORDER BY u.name COLLATE NOCASE, u.id LIMIT ${MNET_MAX_PEOPLE}) pl)`;
export async function listPeople(d: Deps, headers: Headers, workspaceId: string): Promise<MnetPeople> {
  const { userId, live } = await memberOf(d, headers, workspaceId);
  const row = (await d.db.all<{ people: string }>(sql`SELECT ${peopleJson(sql`${workspaceId}`, sql`${userId}`)} AS "people" WHERE ${live}`))[0];
  if (!row) throw denied();
  return { people: JSON.parse(row.people) as MnetPeople["people"] };
}

// --- History ------------------------------------------------------------------------------------------------------

/** The rows of one device: it keeps its history when the same key joins again for the same person. `x` is that device. */
export const sameDevice = (x: string) => sql`SELECT sd.id FROM mnet_enrollments sd WHERE sd.user_id = ${sql.raw(x)}.user_id AND sd.workspace_id = ${sql.raw(x)}.workspace_id AND sd.device_key = ${sql.raw(x)}.device_key`;
/** One session as JSON, over the alias `se`. A name is never read once its person's account is gone. */
export const sessionJson = sql`json_object('id', substr(se.id, instr(se.id, '.') + 1), 'viewer', CASE WHEN se.viewer_user_id IS NULL THEN NULL ELSE se.viewer_name END,
  'viewerDevice', (SELECT vd.device_name FROM mnet_enrollments vd WHERE vd.id = se.viewer_enrollment_id), 'own', se.viewer_user_id = se.host_user_id,
  'level', se.level, 'unattended', se.unattended, 'startedMs', se.started_at, 'endedMs', se.ended_at, 'endedBy', se.ended_by)`;
export interface RawSession { id: string; viewer: string | null; viewerDevice: string | null; own: number | null; level: "view" | "control"; unattended: number; startedMs: number; endedMs: number | null; endedBy: MnetEndedBy | null }
export const FORMER_MEMBER = "Former member";

export async function deviceHistory(d: Deps, headers: Headers, id: string): Promise<{ sessions: MnetSession[] }> {
  const who = await ownerInBrowser(d, headers, id);
  const row = (await d.db.all<{ sessions: string }>(sql`SELECT (SELECT json_group_array(json(hs.j)) FROM (SELECT ${sessionJson} AS j FROM mnet_sessions se
    WHERE se.host_enrollment_id IN (${sameDevice("h")}) ORDER BY se.started_at DESC, se.id LIMIT 100) hs) AS "sessions"
    FROM mnet_enrollments h WHERE h.id = ${id} AND ${who.ok}`))[0];
  if (!row) throw denied();
  return { sessions: (JSON.parse(row.sessions) as RawSession[]).map((s) => ({
    id: s.id, viewer: s.viewer ?? FORMER_MEMBER, viewerDevice: s.viewerDevice ?? "", own: s.own === 1, level: s.level, unattended: s.unattended === 1,
    startedAt: new Date(s.startedMs).toISOString(), endedAt: s.endedMs === null ? null : new Date(s.endedMs).toISOString(), endedBy: s.endedBy,
  })) };
}

/** Kept 90 days, in the hourly prune (at most `limit` a pass). Also clears names left behind by a deleted account. */
export async function pruneMnetSessions(d: Deps, limit = 1000): Promise<number> {
  const cutoff = d.now().getTime() - 90 * 86_400_000;
  const old = await d.db.all(sql`DELETE FROM mnet_sessions WHERE id IN (SELECT id FROM mnet_sessions WHERE started_at < ${cutoff} ORDER BY started_at LIMIT ${limit}) RETURNING id`);
  await d.db.run(sql`UPDATE mnet_sessions SET viewer_name = NULL WHERE viewer_user_id IS NULL AND viewer_name IS NOT NULL`);
  return old.length;
}

/**
 * The Mnet part of an export. The workspace's rules are everyone's, but who can use a device and who used it belong to
 * its owner: an export carries only the exporting person's own devices, the way it carries only their own personal
 * mailbox. `workspaceId` null: their devices everywhere (a person's own data).
 */
export async function mnetExport(d: Deps, userId: string | null, workspaceId: string | null) {
  const inWorkspace = (col: SQL) => (workspaceId === null ? sql`1 = 1` : sql`${col} = ${workspaceId}`);
  const [policies, devices, grants, history] = await Promise.all([
    workspaceId === null ? [] : d.db.all<Record<string, unknown>>(sql`SELECT workspace_id, always_allowed, fresh, updated_by, updated_at FROM mnet_policies WHERE workspace_id = ${workspaceId}`),
    !userId ? [] : d.db.all<Record<string, unknown>>(sql`SELECT e.id, e.workspace_id, e.device_name, e.platform, e.status, e.created_at, e.removed_at, e.always_copy, e.always_paused
      FROM mnet_enrollments e WHERE e.user_id = ${userId} AND ${inWorkspace(sql`e.workspace_id`)} ORDER BY e.created_at, e.id`),
    !userId ? [] : d.db.all<Record<string, unknown>>(sql`SELECT g.id, g.enrollment_id, g.kind, g.target_id, g.level, g.created_at, g.updated_at
      FROM mnet_grants g JOIN mnet_enrollments e ON e.id = g.enrollment_id WHERE e.user_id = ${userId} AND e.status = 'active' AND ${inWorkspace(sql`e.workspace_id`)} ORDER BY g.enrollment_id, g.id`),
    !userId ? [] : d.db.all<Record<string, unknown>>(sql`SELECT se.id, se.workspace_id, se.host_enrollment_id, se.viewer_enrollment_id, se.viewer_user_id,
      CASE WHEN se.viewer_user_id IS NULL THEN NULL ELSE se.viewer_name END AS viewer_name, se.level, se.unattended, se.started_at, se.ended_at, se.ended_by, se.seen_at
      FROM mnet_sessions se WHERE se.host_user_id = ${userId} AND ${inWorkspace(sql`se.workspace_id`)} ORDER BY se.started_at, se.id LIMIT 50000`),
  ]);
  return { mnet_policies: policies, mnet_devices: devices, mnet_grants: grants, mnet_sessions: history };
}
export const mnetWorkspaceQuery = z.object({ workspaceId: mnetWorkspaceId }).strict();
