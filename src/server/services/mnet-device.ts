import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { atomically } from "../db";
import { HttpError } from "../lib/errors";
import { RateLimiter } from "../lib/rate-limit";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { denied, memberEligibility, mnetDeviceName } from "./mnet";
import { forgetDevices, noticeMnetRevoked } from "./mnet-control";
import {
  changeGrant, joinedAt, later, mnetGrantOp, mnetTargetId, ownerAtDevice, peopleFor, pushSharing, renameDevice, sameDevice, sessionJson, sessionsOn,
  shapeSharing, sharingColumns, unconfirmed, type Defer, type Owner, type RawSession, type SharingRow,
} from "./mnet-sharing";
import { notify } from "./suite/notify";
import { MNET_FORMER_MEMBER, MNET_HISTORY_DAYS, MNET_MAX_GRANTS, type MnetDeviceView, type MnetNotice, type MnetPlatform, type MnetViewSession } from "@/shared/mnet";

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
    z.object({ ...base, op: z.literal("seen"), sessions: z.array(sessionId).max(200), joins: z.array(mnetTargetId).max(200) }).strict(),
    z.object({ ...base, op: z.literal("remove"), enrollmentId2: mnetTargetId }).strict(),
  ]),
]);
export type MnetDeviceOp = z.infer<typeof mnetDeviceOp>;

const bad = (message: string) => new HttpError(400, "invalid_request", message);

// --- The view -----------------------------------------------------------------------------------------------------

const list = (item: SQL, from: SQL) => sql`(SELECT json_group_array(json(ls.j)) FROM (SELECT ${item} AS j ${from}) ls)`;
/** Not a session this device (`x`) opened itself: it is not told about those, and cannot hide its own visit from its owner. */
const notItsOwn = (x: string) => sql`(se.viewer_enrollment_id IS NULL OR se.viewer_enrollment_id NOT IN (${sameDevice(x)}))`;
/** The newest sessions nobody was asked about and nobody has seen, on any of the owner's devices. An index holds only those. */
const unseen = sql`(SELECT * FROM mnet_sessions WHERE host_user_id = h.user_id AND workspace_id = h.workspace_id AND unattended = 1 AND seen_at IS NULL ORDER BY started_at DESC LIMIT 200)`;

const viewSession = (s: RawSession): MnetViewSession => ({
  id: s.id, viewer: s.viewer ?? MNET_FORMER_MEMBER, viewerDevice: s.viewerDevice ?? "", level: s.level, unattended: s.unattended === 1,
  startedMs: s.startedMs, endedMs: s.endedMs ?? 0, endedBy: s.endedBy ?? "",
});

interface ViewRow extends SharingRow { id: string; platform: string; held: number; userId: string; workspaceId: string; devices: string; history: string | null; opened: string | null; joined: string | null }

/**
 * Everything a device shows about itself, read in one statement that also checks it is still allowed to ask. Every op
 * answers all of it: control needs the shape and the app replaces its whole view with each answer. So it is kept cheap:
 * history and notices come newest first from an index, and only `get` (fresh) reads the workspace's people again.
 */
export async function deviceView(d: Deps, id: string, fresh = true): Promise<MnetDeviceView> {
  const others = sql`od.user_id = h.user_id AND od.workspace_id = h.workspace_id AND od.status = 'active' AND od.id <> h.id`;
  const told = (q: SQL) => sql`CASE WHEN h.held = 1 THEN NULL ELSE ${q} END`;
  const hostName = sql`(SELECT hd.device_name FROM mnet_enrollments hd WHERE hd.id = se.host_enrollment_id)`;
  const row = (await d.db.all<ViewRow>(sql`WITH h AS MATERIALIZED (SELECT e.*, ${unconfirmed("e")} AS held FROM mnet_enrollments e
      WHERE e.id = ${id} AND e.status = 'active' AND ${memberEligibility(sql`e.user_id`, sql`e.workspace_id`, sql`e.membership_id`)})
    SELECT h.id AS "id", h.platform AS "platform", h.held AS "held", h.user_id AS "userId", h.workspace_id AS "workspaceId", ${sharingColumns(true)},
      ${list(sql`json_object('id', od.id, 'name', od.device_name, 'platform', od.platform, 'deviceKey', od.device_key)`,
        sql`FROM mnet_enrollments od WHERE ${others} ORDER BY od.device_name COLLATE NOCASE, od.id`)} AS "devices",
      ${told(list(sessionJson, sql`FROM mnet_sessions se WHERE ${sessionsOn("h")} ORDER BY se.started_at DESC, se.id DESC LIMIT 50`))} AS "history",
      ${told(list(sql`json_object('device', ${hostName}, 'session', ${sessionJson})`,
        sql`FROM ${unseen} se WHERE ${notItsOwn("h")} ORDER BY se.started_at DESC, se.id DESC LIMIT 50`))} AS "opened",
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
    people: await peopleFor(d, row.workspaceId, row.userId, fresh),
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

/**
 * One workspace's share of the 300 device calls a minute (routes/mnet.ts), so its devices can never use up everyone's.
 * Control already allows a workspace 120 a minute and 45 more at once, so this only meets a control that does not.
 * Counted in this isolate: control calls from one place, and the shared 300 is the hard limit.
 */
export const MNET_WORKSPACE_CALLS = 180;
const workspaceCalls = new WeakMap<Deps, RateLimiter>();

export async function serviceDevice(d: Deps, p: MnetDeviceOp, defer?: Defer): Promise<MnetDeviceView> {
  const who = await ownerAtDevice(d, p.enrollmentId);
  let share = workspaceCalls.get(d);
  if (!share) workspaceCalls.set(d, (share = new RateLimiter(MNET_WORKSPACE_CALLS, 60_000, () => d.now().getTime())));
  if (!share.take(who.workspaceId)) throw new HttpError(429, "rate_limited", "Too many requests. Slow down and try again shortly.");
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
  return deviceView(d, p.enrollmentId, p.op === "get");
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

/**
 * How many sessions may be reported: by one device in an hour, and for one person's devices and for one workspace in a
 * day. A workspace's day grows with its active devices. A device that waits to be confirmed has a small day of its own
 * instead, so it can never use up what its owner's other devices and the workspace need to report what happened. Far
 * above real use; they keep a broken or hostile device from filling the database everyone shares.
 */
export const MNET_SESSION_CAPS = { deviceHour: 120, personDay: 500, workspaceDay: 5000, workspaceDayPerDevice: 25, waitingDeviceDay: 20 };
/** Every session of the caller's own device (it keeps them when its key joins again), over the bare table. */
const onMyDevice = (who: Owner) => sql`workspace_id = ${who.workspaceId} AND host_user_id = ${who.userId} AND host_key = ${who.deviceKey}`;
/**
 * A session this device reported, by the id it chose. Another device's session never matches. The unary plus keeps
 * SQLite on the (host_user_id, session_id) index: the history index also fits, and would read the device's whole history.
 */
const sessionOf = (who: Owner, id: string) => sql`host_user_id = ${who.userId} AND session_id = ${id} AND +workspace_id = ${who.workspaceId} AND +host_key = ${who.deviceKey}`;

async function startSession(d: Deps, who: Owner, p: Extract<MnetDeviceOp, { op: "session_start" }>, defer?: Defer) {
  const at = d.now().getTime();
  const caps = MNET_SESSION_CAPS;
  const known = sql`EXISTS (SELECT 1 FROM mnet_sessions WHERE ${sessionOf(who, p.sessionId)})`;
  const hour = sql`(SELECT COUNT(*) FROM (SELECT 1 FROM mnet_sessions WHERE ${onMyDevice(who)} AND started_at > ${at - 3_600_000} LIMIT ${caps.deviceHour}))`;
  // The day's counts are rows in the table of expiring counters, so a busy day costs a start no more than a quiet one.
  // A device that waits counts by its key, so leaving and joining again does not give it another day.
  const person = `mnet-sessions:${who.workspaceId}:${who.userId}`, workspace = `mnet-sessions:${who.workspaceId}`, waiting = `${person}:${who.deviceKey}`;
  const today = (key: string) => sql`COALESCE((SELECT hits FROM api_rate_limits WHERE key = ${key} AND reset_at > ${at}), 0)`;
  // The workspace's active devices are counted only on a day busy enough to need them (CASE reads them only then).
  const workspaceRoom = sql`CASE WHEN ${today(workspace)} < ${caps.workspaceDay} THEN 1
    ELSE ${today(workspace)} < ${caps.workspaceDayPerDevice} * (SELECT COUNT(*) FROM mnet_enrollments ad WHERE ad.workspace_id = ${who.workspaceId} AND ad.status = 'active') END`;
  const room = sql`${hour} < ${caps.deviceHour} AND ${who.unconfirmed
    ? sql`${today(waiting)} < ${caps.waitingDeviceDay}`
    : sql`${today(person)} < ${caps.personDay} AND ${workspaceRoom}`}`;
  // A device that waits to be confirmed raises one notice a day; its other sessions are in the history all the same.
  const unattended = p.unattended ? 1 : 0;
  const quiet = who.unconfirmed && unattended
    ? sql`CASE WHEN EXISTS (SELECT 1 FROM mnet_sessions WHERE ${onMyDevice(who)} AND started_at > ${at - DAY} AND unattended = 1) THEN ${at} END` : sql`NULL`;
  const id = `${who.id}.${p.sessionId}`;
  // The viewer may have been removed or have left since (that ends its session, and reports wait while a device is
  // offline): the visit still belongs in the owner's history. It has to have been in this workspace, within the time
  // history is kept.
  const viewer = sql`FROM mnet_enrollments hd JOIN mnet_enrollments vd ON vd.id = ${p.viewerEnrollmentId} AND vd.workspace_id = hd.workspace_id AND vd.id <> hd.id
      AND (vd.status = 'active' OR vd.removed_at > ${at - MNET_HISTORY_DAYS * DAY})
    JOIN users vu ON vu.id = vd.user_id WHERE hd.id = ${who.id}`;
  const added = await d.db.all<{ quiet: number | null }>(sql`INSERT INTO mnet_sessions (id, workspace_id, host_enrollment_id, host_user_id, host_key, session_id, viewer_enrollment_id, viewer_user_id, viewer_name, level, unattended, started_at, seen_at)
    SELECT ${id}, hd.workspace_id, hd.id, hd.user_id, hd.device_key, ${p.sessionId}, vd.id, vd.user_id, vu.name, ${p.level}, ${unattended}, ${at}, ${quiet}
    ${viewer} AND ${who.ok} AND NOT ${known} AND ${room}
    ON CONFLICT (id) DO NOTHING RETURNING seen_at AS "quiet"`);
  if (!added.length) {
    const why = (await d.db.all<{ known: number; viewer: number; room: number; host: string }>(sql`SELECT ${known} AS "known", EXISTS (SELECT 1 ${viewer}) AS "viewer",
      (${room}) AS "room", me.device_name AS "host" FROM mnet_enrollments me WHERE me.id = ${who.id} AND ${who.ok}`))[0];
    if (!why) throw denied();
    if (Number(why.known)) return; // the same report again
    if (!Number(why.viewer)) throw bad("That device is not in this workspace.");
    // Refused for now: the device reports it again later. Something opened without asking still reaches the owner.
    if (!Number(why.room) && unattended) await toldOverLimit(d, who, why.host, at, defer);
    throw new HttpError(429, "mnet_capacity", "Too many sessions for now. Try again later.");
  }
  const counted = who.unconfirmed ? [waiting] : [person, workspace];
  await d.db.run(sql`INSERT INTO api_rate_limits (key, hits, reset_at) VALUES ${sql.join(counted.map((key) => sql`(${key}, 1, ${at + DAY})`), sql`, `)}
    ON CONFLICT (key) DO UPDATE SET hits = CASE WHEN api_rate_limits.reset_at <= ${at} THEN 1 ELSE api_rate_limits.hits + 1 END,
      reset_at = CASE WHEN api_rate_limits.reset_at <= ${at} THEN ${at + DAY} ELSE api_rate_limits.reset_at END`);
  // A device shows its screen to one viewer at a time and reports in order, so one it never ended was cut off. Each
  // start does this, so only the latest few can still be open.
  await d.db.run(sql`UPDATE mnet_sessions SET ended_at = ${at}, ended_by = 'lost' WHERE ended_at IS NULL AND id <> ${id}
    AND id IN (SELECT id FROM mnet_sessions WHERE ${onMyDevice(who)} ORDER BY started_at DESC, id DESC LIMIT 10)`);
  if (!unattended || added[0].quiet !== null) return;
  const n = (await d.db.all<{ host: string; person: string | null; device: string | null; own: number | null }>(sql`SELECT hd.device_name AS "host", se.viewer_name AS "person",
    (SELECT vd.device_name FROM mnet_enrollments vd WHERE vd.id = se.viewer_enrollment_id) AS "device", se.viewer_user_id = se.host_user_id AS "own"
    FROM mnet_sessions se JOIN mnet_enrollments hd ON hd.id = se.host_enrollment_id WHERE se.id = ${id}`))[0];
  if (!n) return;
  const viewerName = (Number(n.own) ? n.device : n.person) ?? MNET_FORMER_MEMBER;
  // security.*: an account safety notice, always delivered (suite/notify.ts). notify never throws.
  await later(notify(d, who.workspaceId, who.userId, { type: "security.mnet_opened", entityType: "mnet_device", entityId: who.id, title: `${viewerName} opened ${n.host} without asking`, actorName: viewerName }), defer);
}

/**
 * A limit refused a report of a session opened without asking. The owner hears of it all the same, once a day for each
 * device, through the same notice that cannot be turned off. The day is claimed in one statement, so two refusals at
 * once make one notice.
 */
async function toldOverLimit(d: Deps, who: Owner, host: string, at: number, defer?: Defer) {
  const key = `mnet-sessions-told:${who.workspaceId}:${who.userId}:${who.deviceKey}`;
  const claimed = await d.db.all(sql`INSERT INTO api_rate_limits (key, hits, reset_at) VALUES (${key}, 1, ${at + DAY})
    ON CONFLICT (key) DO UPDATE SET hits = 1, reset_at = excluded.reset_at WHERE api_rate_limits.reset_at <= ${at} RETURNING key`);
  if (!claimed.length) return;
  await later(notify(d, who.workspaceId, who.userId, {
    type: "security.mnet_opened", entityType: "mnet_device", entityId: who.id, title: `${host} was opened without asking more often than Mnet can record today`,
  }), defer);
}

/** The caller, as `me`, only while it is allowed and is not itself a new device waiting to be confirmed. */
const trusted = (who: Owner) => sql`FROM mnet_enrollments me WHERE me.id = ${who.id} AND ${who.ok} AND NOT ${unconfirmed("me")}`;

/**
 * Marks notices as seen: all of them or, when any is not this device's to mark, none. A join only by a confirmed device
 * that joined before the new one, so a device can never confirm itself or an older one, nor, while it waits, anything.
 */
async function markSeen(d: Deps, who: Owner, p: Extract<MnetDeviceOp, { op: "seen" }>) {
  const sessions = [...new Set(p.sessions)], joins = [...new Set(p.joins)];
  if (!sessions.length && !joins.length) return;
  const at = d.now().getTime();
  const mySessions = (what: SQL) => sql`SELECT ${what} FROM mnet_sessions se JOIN mnet_enrollments me ON me.id = ${who.id}
    WHERE se.host_user_id = ${who.userId} AND ${inIds(sql`se.session_id`, sessions)} AND +se.workspace_id = ${who.workspaceId} AND ${notItsOwn("me")}`; // the plus: see sessionOf
  const myJoins = sql`SELECT nj.id FROM mnet_enrollments nj JOIN mnet_enrollments me ON me.id = ${who.id}
    WHERE ${inIds(sql`nj.id`, joins)} AND nj.user_id = me.user_id AND nj.workspace_id = me.workspace_id AND ${joinedAt("nj")} > ${joinedAt("me")}`;
  const all = sql`EXISTS (SELECT 1 ${trusted(who)}) AND (${mySessions(sql`COUNT(DISTINCT se.session_id)`)}) = ${sessions.length} AND (SELECT COUNT(*) FROM (${myJoins})) = ${joins.length}`;
  if (!(await d.db.all(sql`SELECT 1 AS "ok" WHERE ${all}`)).length) throw denied();
  await atomically(d.db, [
    sql`UPDATE mnet_sessions SET seen_at = ${at} WHERE seen_at IS NULL AND id IN (${mySessions(sql`se.id`)}) AND ${all}`,
    sql`UPDATE mnet_enrollments SET join_seen_at = ${at} WHERE join_seen_at IS NULL AND id IN (${myJoins}) AND ${all}`,
  ]);
}

/** "It wasn't me": a confirmed device removes one of the same owner's that joined after it. Anything else is removed in Multies. */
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
