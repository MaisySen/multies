import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { atomically } from "../db";
import { HttpError } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { denied, memberEligibility, mnetDeviceName } from "./mnet";
import { noticeMnetRevoked } from "./mnet-control";
import {
  changeGrant, FORMER_MEMBER, forgetDevices, joinedAt, later, mnetGrantOp, mnetTargetId, ownerAtDevice, peopleJson, pushSharing, renameDevice,
  sameDevice, sessionJson, shapeSharing, sharingColumns, unconfirmed, type Defer, type Owner, type RawSession, type SharingRow,
} from "./mnet-sharing";
import { notify } from "./suite/notify";
import { MNET_MAX_GRANTS, type MnetDeviceView, type MnetNotice, type MnetPlatform, type MnetViewSession } from "@/shared/mnet";

/**
 * POST /api/mnet/service/device: one device acting for itself, through Mnet control and with the device's own
 * credential there. It can change its own sharing and name, report who used it, and answer its owner's notices. It can
 * never touch another device's sharing. Every op answers the whole device view.
 */

const sessionId = z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/);
const base = { enrollmentId: mnetTargetId };
/** The stored copy of a device's Always allow entries, at most this many characters of JSON. */
const ALWAYS_COPY_MAX = 8192;
const always = z.object({
  kind: z.enum(["device", "person"]), targetId: mnetTargetId, level: z.enum(["view", "control"]), until: z.number().int().min(0).max(8.64e15).nullable(),
}).strict();

export const mnetDeviceOp = z.union([
  mnetGrantOp,
  z.discriminatedUnion("op", [
    z.object({ ...base, op: z.literal("get") }).strict(),
    z.object({ ...base, op: z.literal("rename"), deviceName: mnetDeviceName }).strict(),
    z.object({ ...base, op: z.literal("always"), always: z.array(always).max(MNET_MAX_GRANTS), paused: z.boolean(), stopSeen: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict(),
    z.object({ ...base, op: z.literal("session_start"), sessionId, viewerEnrollmentId: mnetTargetId, level: z.enum(["view", "control"]), unattended: z.boolean() }).strict(),
    z.object({ ...base, op: z.literal("session_level"), sessionId, level: z.enum(["view", "control"]) }).strict(),
    z.object({ ...base, op: z.literal("session_end"), sessionId, endedBy: z.enum(["viewer", "host", "lost", "permission"]) }).strict(),
    z.object({ ...base, op: z.literal("seen"), sessions: z.array(sessionId).max(100), joins: z.array(mnetTargetId).max(100) }).strict(),
    z.object({ ...base, op: z.literal("remove"), enrollmentId2: mnetTargetId }).strict(),
  ]),
]);
export type MnetDeviceOp = z.infer<typeof mnetDeviceOp>;

const bad = (message: string) => new HttpError(400, "invalid_request", message);

// --- The view -----------------------------------------------------------------------------------------------------

const list = (item: SQL, from: SQL) => sql`(SELECT json_group_array(json(ls.j)) FROM (SELECT ${item} AS j ${from}) ls)`;
/**
 * Sessions on any of the owner's devices that this device (`x`) may be told about and may mark as seen. Never the ones
 * it opened itself: a device cannot hide its own visit from its owner.
 */
const othersSessions = (x: string) => sql`se.host_user_id = ${sql.raw(x)}.user_id AND se.workspace_id = ${sql.raw(x)}.workspace_id
  AND (se.viewer_enrollment_id IS NULL OR se.viewer_enrollment_id NOT IN (${sameDevice(x)}))`;

const viewSession = (s: RawSession): MnetViewSession => ({
  id: s.id, viewer: s.viewer ?? FORMER_MEMBER, viewerDevice: s.viewerDevice ?? "", level: s.level, unattended: s.unattended === 1,
  startedMs: s.startedMs, endedMs: s.endedMs ?? 0, endedBy: s.endedBy ?? "",
});

interface ViewRow extends SharingRow { id: string; platform: string; held: number; people: string; devices: string; history: string | null; opened: string | null; joined: string | null }

/** Everything a device shows about itself, read in one statement that also checks it is still allowed to ask. */
export async function deviceView(d: Deps, id: string): Promise<MnetDeviceView> {
  const others = sql`od.user_id = h.user_id AND od.workspace_id = h.workspace_id AND od.status = 'active' AND od.id <> h.id`;
  const told = (q: SQL) => sql`CASE WHEN h.held = 1 THEN NULL ELSE ${q} END`;
  const hostName = sql`(SELECT hd.device_name FROM mnet_enrollments hd WHERE hd.id = se.host_enrollment_id)`;
  const row = (await d.db.all<ViewRow>(sql`WITH h AS MATERIALIZED (SELECT e.*, ${unconfirmed("e")} AS held FROM mnet_enrollments e
      WHERE e.id = ${id} AND e.status = 'active' AND ${memberEligibility(sql`e.user_id`, sql`e.workspace_id`, sql`e.membership_id`)})
    SELECT h.id AS "id", h.platform AS "platform", h.held AS "held", ${sharingColumns(true)},
      ${peopleJson(sql`h.workspace_id`, sql`h.user_id`)} AS "people",
      ${list(sql`json_object('id', od.id, 'name', od.device_name, 'platform', od.platform, 'deviceKey', od.device_key)`,
        sql`FROM mnet_enrollments od WHERE ${others} ORDER BY od.device_name COLLATE NOCASE, od.id`)} AS "devices",
      ${told(list(sessionJson, sql`FROM mnet_sessions se WHERE se.host_enrollment_id IN (${sameDevice("h")}) ORDER BY se.started_at DESC, se.id LIMIT 50`))} AS "history",
      ${told(list(sql`json_object('device', ${hostName}, 'session', ${sessionJson})`,
        sql`FROM mnet_sessions se WHERE ${othersSessions("h")} AND se.unattended = 1 AND se.seen_at IS NULL ORDER BY se.started_at DESC, se.id LIMIT 50`))} AS "opened",
      ${told(list(sql`json_object('id', od.id, 'name', od.device_name, 'atMs', ${joinedAt("od")})`,
        sql`FROM mnet_enrollments od WHERE ${others} AND od.join_seen_at IS NULL AND ${joinedAt("od")} > ${joinedAt("h")} ORDER BY ${joinedAt("od")} DESC, od.id LIMIT 50`))} AS "joined"
    FROM h`))[0];
  if (!row) throw denied();
  const s = shapeSharing(row, d.now().getTime());
  const devices = JSON.parse(row.devices) as { id: string; name: string; platform: MnetPlatform; deviceKey: string }[];
  const held = Number(row.held) === 1;
  const view: MnetDeviceView = {
    device: { id: row.id, name: s.deviceName, platform: row.platform as MnetPlatform },
    grants: s.grants.map((g) => ({ kind: g.kind, id: g.id, name: g.name ?? "", level: g.level })),
    people: JSON.parse(row.people) as MnetDeviceView["people"],
    devices: held ? devices.map(({ deviceKey: _k, ...rest }) => rest) : devices,
    policy: { alwaysAllowed: s.alwaysAllowed },
    alwaysStop: s.alwaysStop,
  };
  if (held) return view;
  const opened = (JSON.parse(row.opened ?? "[]") as { device: string; session: RawSession }[]).map((n): MnetNotice => ({ kind: "opened", session: viewSession(n.session), device: n.device }));
  const joined = (JSON.parse(row.joined ?? "[]") as { id: string; name: string; atMs: number }[]).map((n): MnetNotice => ({ kind: "joined", ...n }));
  return { ...view, history: (JSON.parse(row.history ?? "[]") as RawSession[]).map(viewSession), notices: [...joined, ...opened] };
}

// --- The ops ------------------------------------------------------------------------------------------------------

export async function serviceDevice(d: Deps, p: MnetDeviceOp, defer?: Defer): Promise<MnetDeviceView> {
  const who = await ownerAtDevice(d, p.enrollmentId);
  switch (p.op) {
    case "get": break;
    case "grant": await changeGrant(d, who, p, defer); break;
    case "rename": await renameDevice(d, who, p.deviceName, defer); break;
    case "always": await storeAlways(d, who, p, defer); break;
    case "session_start": await startSession(d, who, p, defer); break;
    case "session_level": // Controlled once, controlled in the history: a later View does not hide it.
      await d.db.run(sql`UPDATE mnet_sessions SET level = ${p.level} WHERE ${sessionOf(who, p.sessionId)} AND ended_at IS NULL AND level <> 'control' AND ${who.ok}`);
      break;
    case "session_end":
      await d.db.run(sql`UPDATE mnet_sessions SET ended_at = ${d.now().getTime()}, ended_by = ${p.endedBy} WHERE ${sessionOf(who, p.sessionId)} AND ended_at IS NULL AND ${who.ok}`);
      break;
    case "seen": await markSeen(d, who, p); break;
    case "remove": await removeNewer(d, who, p.enrollmentId2, defer); break;
  }
  return deviceView(d, p.enrollmentId);
}

const DAY = 86_400_000;
/** "Until a date at most 90 days away" lasts to the end of that day, wherever the device is (and a clock change). */
const PERSON_MAX_MS = 91 * DAY + 2 * 3_600_000;

/**
 * Keeps the device's own copy of what it lets in without asking. Only for showing: the device decides by its own store.
 * A copy from before the last stop is dropped, so a report that was still on its way never brings a stopped entry back.
 */
async function storeAlways(d: Deps, who: Owner, p: Extract<MnetDeviceOp, { op: "always" }>, defer?: Defer) {
  const now = d.now().getTime();
  const seen = new Set<string>();
  for (const a of p.always) {
    const key = `${a.kind} ${a.targetId}`;
    if (seen.has(key)) throw bad("The same person or device is listed twice.");
    seen.add(key);
    if (a.kind === "person" && (a.until === null || a.until > now + PERSON_MAX_MS)) throw bad("Always allow for a person needs an end at most 90 days away.");
  }
  const kept = p.always.filter((a) => a.until === null || a.until > now).map((a) => ({ kind: a.kind, id: a.targetId, level: a.level, until: a.until }));
  const copy = kept.length ? JSON.stringify(kept) : null;
  if (copy && copy.length > ALWAYS_COPY_MAX) throw bad("The list is too long.");
  const next = sql`CASE WHEN always_stop > ${p.stopSeen} THEN NULL ELSE ${copy} END`;
  const paused = p.paused ? 1 : 0;
  const changed = await d.db.all(sql`UPDATE mnet_enrollments SET always_copy = ${next}, always_paused = ${paused}
    WHERE id = ${who.id} AND (always_copy IS NOT ${next} OR always_paused <> ${paused}) AND ${who.ok} RETURNING id`);
  if (changed.length) await later(pushSharing(d, { ids: [who.id] }), defer);
}

/** Sessions one device may report in an hour. Far above real use; it keeps a broken or hostile device from filling the table. */
export const MNET_MAX_SESSIONS_AN_HOUR = 120;
/** Every row of the caller's own device: it keeps its sessions when the same key joins again. */
const myRows = (who: Owner) => sql`SELECT sd.id FROM mnet_enrollments sd JOIN mnet_enrollments me ON me.id = ${who.id}
  WHERE sd.user_id = me.user_id AND sd.workspace_id = me.workspace_id AND sd.device_key = me.device_key`;
/** A session this device reported, by the id it chose. Another device's session never matches. */
const sessionOf = (who: Owner, id: string) => sql`id IN (SELECT mr.id || '.' || ${id} FROM (${myRows(who)}) mr)`;

async function startSession(d: Deps, who: Owner, p: Extract<MnetDeviceOp, { op: "session_start" }>, defer?: Defer) {
  const at = d.now().getTime();
  const known = sql`EXISTS (SELECT 1 FROM mnet_sessions WHERE ${sessionOf(who, p.sessionId)})`;
  const recent = sql`(SELECT COUNT(*) FROM mnet_sessions rs WHERE rs.host_enrollment_id = ${who.id} AND rs.started_at > ${at - 3_600_000})`;
  const id = `${who.id}.${p.sessionId}`;
  // The viewer may have been removed since (reports wait on the device while it is offline), but it was in this workspace.
  const added = await d.db.all(sql`INSERT INTO mnet_sessions (id, workspace_id, host_enrollment_id, host_user_id, viewer_enrollment_id, viewer_user_id, viewer_name, level, unattended, started_at)
    SELECT ${id}, hd.workspace_id, hd.id, hd.user_id, vd.id, vd.user_id, vu.name, ${p.level}, ${p.unattended ? 1 : 0}, ${at}
    FROM mnet_enrollments hd JOIN mnet_enrollments vd ON vd.id = ${p.viewerEnrollmentId} AND vd.workspace_id = hd.workspace_id AND vd.id <> hd.id
      JOIN users vu ON vu.id = vd.user_id
    WHERE hd.id = ${who.id} AND ${who.ok} AND NOT ${known} AND ${recent} < ${MNET_MAX_SESSIONS_AN_HOUR}
    ON CONFLICT (id) DO NOTHING RETURNING id`);
  if (!added.length) {
    const why = (await d.db.all<{ known: number; recent: number }>(sql`SELECT ${known} AS "known", ${recent} AS "recent" WHERE ${who.ok}`))[0];
    if (!why) throw denied();
    if (Number(why.known)) return; // the same report again
    if (Number(why.recent) >= MNET_MAX_SESSIONS_AN_HOUR) throw new HttpError(429, "mnet_capacity", "Too many sessions in the last hour. Try again later.");
    throw bad("That device is not in this workspace.");
  }
  // A device shows its screen to one viewer at a time and reports in order, so one it never ended was cut off.
  await d.db.run(sql`UPDATE mnet_sessions SET ended_at = ${at}, ended_by = 'lost' WHERE host_enrollment_id IN (${myRows(who)}) AND id <> ${id} AND ended_at IS NULL`);
  if (!p.unattended) return;
  const n = (await d.db.all<{ host: string; person: string | null; device: string | null; own: number | null }>(sql`SELECT hd.device_name AS "host", se.viewer_name AS "person",
    (SELECT vd.device_name FROM mnet_enrollments vd WHERE vd.id = se.viewer_enrollment_id) AS "device", se.viewer_user_id = se.host_user_id AS "own"
    FROM mnet_sessions se JOIN mnet_enrollments hd ON hd.id = se.host_enrollment_id WHERE se.id = ${id}`))[0];
  if (!n) return;
  const viewer = (Number(n.own) ? n.device : n.person) ?? FORMER_MEMBER;
  // security.*: an account safety notice, always delivered (suite/notify.ts). notify never throws.
  await later(notify(d, who.workspaceId, who.userId, { type: "security.mnet_opened", entityType: "mnet_device", entityId: who.id, title: `${viewer} opened ${n.host} without asking`, actorName: viewer }), defer);
}

/** The caller, as `me`, only while it is allowed and is not itself a new device waiting to be confirmed. */
const trusted = (who: Owner) => sql`FROM mnet_enrollments me WHERE me.id = ${who.id} AND ${who.ok} AND NOT ${unconfirmed("me")}`;

/**
 * Marks notices as seen: all of them or, when any is not this device's to mark, none. A join only by a device that
 * joined before the new one, so a device can never confirm itself, an older one, or (while unconfirmed) anything.
 */
async function markSeen(d: Deps, who: Owner, p: Extract<MnetDeviceOp, { op: "seen" }>) {
  const sessions = [...new Set(p.sessions)], joins = [...new Set(p.joins)];
  if (!sessions.length && !joins.length) return;
  const at = d.now().getTime();
  const short = sql`substr(se.id, instr(se.id, '.') + 1)`;
  const mySessions = (what: SQL) => sql`SELECT ${what} FROM mnet_sessions se JOIN mnet_enrollments me ON me.id = ${who.id} WHERE ${othersSessions("me")} AND ${inIds(short, sessions)}`;
  const myJoins = sql`SELECT nj.id FROM mnet_enrollments nj JOIN mnet_enrollments me ON me.id = ${who.id}
    WHERE ${inIds(sql`nj.id`, joins)} AND nj.user_id = me.user_id AND nj.workspace_id = me.workspace_id AND ${joinedAt("nj")} > ${joinedAt("me")}`;
  const all = sql`EXISTS (SELECT 1 ${trusted(who)}) AND (${mySessions(sql`COUNT(DISTINCT ${short})`)}) = ${sessions.length} AND (SELECT COUNT(*) FROM (${myJoins})) = ${joins.length}`;
  if (!(await d.db.all(sql`SELECT 1 AS "ok" WHERE ${all}`)).length) throw denied();
  await atomically(d.db, [
    sql`UPDATE mnet_sessions SET seen_at = ${at} WHERE seen_at IS NULL AND id IN (${mySessions(sql`se.id`)}) AND ${all}`,
    sql`UPDATE mnet_enrollments SET join_seen_at = ${at} WHERE join_seen_at IS NULL AND id IN (${myJoins}) AND ${all}`,
  ]);
}

/** "It wasn't me": a device removes one of the same owner's that joined after it. Anything else is removed in Multies. */
async function removeNewer(d: Deps, who: Owner, id: string, defer?: Defer) {
  const newer = sql`id = ${id} AND EXISTS (SELECT 1 ${trusted(who)} AND me.user_id = mnet_enrollments.user_id AND me.workspace_id = mnet_enrollments.workspace_id
    AND ${joinedAt("mnet_enrollments")} > ${joinedAt("me")})`;
  const changed = await d.db.all(sql`UPDATE mnet_enrollments SET status = 'removed', removed_at = ${d.now().getTime()}, removed_by = ${who.userId} WHERE status = 'active' AND ${newer} RETURNING id`);
  if (!changed.length) {
    // The same request again after it worked is fine; anything else is refused.
    if ((await d.db.all(sql`SELECT 1 AS "ok" FROM mnet_enrollments WHERE status = 'removed' AND ${newer}`)).length) return;
    throw denied();
  }
  await audit(d.db, { orgId: who.workspaceId, actorUserId: who.userId, action: "mnet.enrollment_removed", targetType: "mnet_enrollment", targetId: id, metadata: { own: true, via: "device", by: who.id } });
  await forgetDevices(d, [id]);
  await later(noticeMnetRevoked(d, [id]), defer);
}
