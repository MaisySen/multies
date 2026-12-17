import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { atomically } from "../db";
import { newId } from "../lib/crypto";
import { HttpError } from "../lib/errors";
import { chunkIds, inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { denied, eligible, liveEligibility, liveMember, memberEligibility, mnetDeviceName, mnetPerson, mnetWorkspaceId, requireEnrollWorkspace } from "./mnet";
import { forgetDevices, noticeMnetSharing } from "./mnet-control";
import {
  MNET_FORMER_MEMBER, MNET_HISTORY_DAYS, MNET_LEVELS, MNET_MAX_GRANTS, MNET_PEOPLE_QUERY_MAX, mnetRank,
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
/** A level or kind this release does not know counts as no grant at all, and is passed on to nobody. */
const liveGrant = sql`g.level IN ('see', 'view', 'control') AND ${liveTarget(sql`g.kind`, sql`g.target_id`, sql`g.updated_at`)}`;
const nameOf = (kind: SQL, target: SQL) => sql`CASE ${kind} WHEN 'person' THEN (SELECT pn.name FROM users pn WHERE pn.id = ${target})
  WHEN 'device' THEN (SELECT dn.device_name FROM mnet_enrollments dn WHERE dn.id = ${target}) ELSE '' END`;

/** The columns of a host's sharing, over the alias `h`. One statement, so a rev is never paired with another rev's grants. */
export const sharingColumns = (names: boolean): SQL => {
  const name = (kind: SQL, target: SQL) => (names ? sql`, 'name', ${nameOf(kind, target)}` : sql``);
  // One entry of the copy. Only an object is looked into: json_extract fails the whole statement on anything else.
  const part = (key: string) => sql`CASE WHEN a.type = 'object' THEN json_extract(a.value, ${sql.raw(`'$.${key}'`)}) END`;
  const a = { kind: part("kind"), target: part("id") };
  return sql`h.sharing_rev AS "rev", h.device_name AS "deviceName", h.always_stop AS "alwaysStop", h.always_paused AS "paused",
    COALESCE((SELECT po.always_allowed FROM mnet_policies po WHERE po.workspace_id = h.workspace_id), 1) AS "alwaysAllowed",
    (SELECT json_group_array(json_object('kind', g.kind, 'id', g.target_id, 'level', g.level${name(sql`g.kind`, sql`g.target_id`)}))
      FROM mnet_grants g WHERE g.enrollment_id = h.id AND ${liveGrant}) AS "grants",
    CASE WHEN h.always_copy IS NULL THEN NULL ELSE (SELECT json_group_array(json_object('kind', ${a.kind}, 'id', ${a.target},
        'level', ${part("level")}, 'until', ${part("until")}${name(sql`(${a.kind})`, sql`(${a.target})`)}))
      FROM json_each(CASE WHEN json_valid(h.always_copy) THEN h.always_copy ELSE '[]' END) a
      WHERE a.type = 'object' AND (${a.kind}) IN ('device', 'person') AND (${part("level")}) IN ('view', 'control')
        AND COALESCE(CASE WHEN a.type = 'object' THEN json_type(a.value, '$.until') END, '') IN ('integer', 'null')
        AND ${liveTarget(sql`(${a.kind})`, sql`(${a.target})`, sql`9e15`)}) END AS "always"`;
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
 * A device nobody has confirmed. A QR code lets a device join without signing in on it, so until it is confirmed it is
 * told nothing it could use to stay hidden, and it can confirm or remove nothing. It stays that way whatever happens to
 * the other devices, until a confirmed device that joined before it, or the owner in Multies, says it is theirs.
 */
export const unconfirmed = (x: string) => sql`(${sql.raw(x)}.join_seen_at IS NULL)`;

// --- Changing a device's own sharing ------------------------------------------------------------------------------

/** Who is changing a device: `ok` is true only while that is allowed, and goes into every statement. */
export interface Owner { id: string; ok: SQL; userId: string; workspaceId: string; deviceKey: string; unconfirmed: boolean; via: "multies" | "device" }

/** The signed-in person's own active device. Never an admin's way to somebody else's. */
export async function ownerInBrowser(d: Deps, headers: Headers, id: string, needsFlag = true): Promise<Owner> {
  const s = await mnetPerson(d, headers);
  if (!mnetTargetId.safeParse(id).success) throw denied();
  const ok = sql`EXISTS (SELECT 1 FROM mnet_enrollments ok WHERE ok.id = ${id} AND ok.user_id = ${s.userId} AND ok.status = 'active'
    AND ${liveEligibility(d, s.userId, sql`ok.workspace_id`, s.id, sql`ok.membership_id`, true)})`;
  const row = await ownerRow(d, id, ok);
  if (needsFlag) await requireEnrollWorkspace(d, row.workspaceId);
  return { id, ok, ...row, via: "multies" };
}
async function ownerRow(d: Deps, id: string, ok: SQL) {
  const row = (await d.db.all<{ userId: string; workspaceId: string; deviceKey: string; held: number }>(sql`SELECT e.user_id AS "userId", e.workspace_id AS "workspaceId",
    e.device_key AS "deviceKey", ${unconfirmed("e")} AS "held" FROM mnet_enrollments e WHERE e.id = ${id} AND ${ok}`))[0];
  if (!row) throw denied();
  return { userId: row.userId, workspaceId: row.workspaceId, deviceKey: row.deviceKey, unconfirmed: Number(row.held) === 1 };
}
/** A device acting for itself through Mnet control: active, and its owner still eligible. */
export async function ownerAtDevice(d: Deps, id: string): Promise<Owner> {
  const ok = sql`EXISTS (SELECT 1 FROM mnet_enrollments ok WHERE ok.id = ${id} AND ok.status = 'active'
    AND ${memberEligibility(sql`ok.user_id`, sql`ok.workspace_id`, sql`ok.membership_id`)})`;
  return { id, ok, ...await ownerRow(d, id, ok), via: "device" };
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
 * change, then the change itself, then what came of it. The unit says what it did, so a newer change that lands right
 * after it never makes this one look refused.
 */
export async function changeGrant(d: Deps, who: Owner, g: { kind: MnetGrantKind; targetId: string; level: MnetLevel }, defer?: Defer): Promise<MnetOwnSharing> {
  const at = d.now().getTime();
  const same = sql`eg.enrollment_id = ${who.id} AND eg.kind = ${g.kind} AND eg.target_id = ${g.targetId}`;
  const held = (extra: SQL) => sql`EXISTS (SELECT 1 FROM mnet_grants eg WHERE ${same}${extra})`;
  const atLevel = g.level === "none" ? sql`NOT ${held(sql``)}` : held(sql` AND eg.level = ${g.level}`);
  const count = sql`(SELECT COUNT(*) FROM mnet_grants cg WHERE cg.enrollment_id = ${who.id})`;
  const fits = sql`${who.ok} AND NOT ${atLevel}
    AND EXISTS (SELECT 1 FROM mnet_enrollments h WHERE h.id = ${who.id} AND ${liveTarget(sql`${g.kind}`, sql`${g.targetId}`, sql`${at}`)})
    AND (${held(sql``)} OR ${count} < ${MNET_MAX_GRANTS})`;
  const [, bumped, , outcome] = await atomically(d.db, [
    sql`DELETE FROM mnet_grants WHERE enrollment_id = ${who.id} AND ${who.ok} AND id NOT IN (SELECT g.id FROM mnet_grants g
      JOIN mnet_enrollments h ON h.id = g.enrollment_id WHERE g.enrollment_id = ${who.id} AND ${liveGrant})`,
    sql`UPDATE mnet_enrollments SET sharing_rev = sharing_rev + 1 WHERE id = ${who.id} AND ${g.level === "none" ? sql`${who.ok} AND NOT ${atLevel}` : fits} RETURNING id`,
    g.level === "none"
      ? sql`DELETE FROM mnet_grants WHERE enrollment_id = ${who.id} AND kind = ${g.kind} AND target_id = ${g.targetId} AND ${who.ok}`
      : sql`INSERT INTO mnet_grants (id, enrollment_id, workspace_id, kind, target_id, level, created_at, updated_at)
        SELECT ${newId("mgr")}, ${who.id}, ${who.workspaceId}, ${g.kind}, ${g.targetId}, ${g.level}, ${at}, ${at} WHERE ${fits}
        ON CONFLICT (enrollment_id, kind, target_id) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at`,
    sql`SELECT ${who.ok} AS "ok", ${atLevel} AS "applied", ${count} AS "count"`,
  ]);
  const done = outcome[0] as { ok: number; applied: number; count: number };
  if (!Number(done.ok)) throw denied();
  if (!Number(done.applied)) {
    if (Number(done.count) >= MNET_MAX_GRANTS) throw new HttpError(409, "mnet_limit", `A device can be shared with at most ${MNET_MAX_GRANTS} people and devices. Remove one first.`);
    throw invalid(g.kind === "person" ? "Choose someone else in this workspace." : "Choose another of your own devices in this workspace.");
  }
  if (bumped.length) {
    // Owners and admins read the audit log, and may not learn whom a teammate shares with: only that it changed.
    await record(d, who, "mnet.grant_changed", {});
    await later(pushSharing(d, { ids: [who.id] }), defer);
  }
  return ownSharing(await sharingOf(d, who), at);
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

/**
 * "It was me": the owner, signed in to Multies, confirms a device that joined their account. No rev changes, but control
 * is told all the same: it keeps a device's answer for a few seconds, and this changes what that device and the owner's
 * others (which showed the question) are answered.
 */
export async function confirmJoin(d: Deps, who: Owner, defer?: Defer): Promise<{ confirmed: true }> {
  const changed = await d.db.all(sql`UPDATE mnet_enrollments SET join_seen_at = ${d.now().getTime()} WHERE id = ${who.id} AND join_seen_at IS NULL AND ${who.ok} RETURNING id`);
  if (changed.length) {
    await record(d, who, "mnet.device_confirmed", {});
    const own = await d.db.all<{ id: string }>(sql`SELECT id FROM mnet_enrollments WHERE user_id = ${who.userId} AND workspace_id = ${who.workspaceId} AND status = 'active'`);
    await later(pushSharing(d, { ids: own.map((r) => r.id) }), defer);
  }
  return { confirmed: true };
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

/** The most people one list holds. A bigger workspace shows this many and says there are more: search finds the others. */
export const MNET_MAX_PEOPLE = 500;
const PEOPLE_FRESH_MS = 60_000;
/**
 * A workspace of up to this many people is kept whole once read. A bigger one keeps only its first page, and each search
 * there reads the database. An object so that a test can reach that path without ten thousand people.
 */
export const mnetPeopleKept = { max: 10_000 };
type Person = { id: string; name: string };
type People = { at: number; people: Person[] };
const peopleCache = new WeakMap<Deps, Map<string, People>>();
const listCache = new WeakMap<Deps, Map<string, People & { whole: boolean }>>();
const cacheFor = <T>(map: WeakMap<Deps, Map<string, T>>, d: Deps) => {
  let kept = map.get(d);
  if (!kept) map.set(d, (kept = new Map()));
  return kept;
};
const fresh = <T extends { at: number }>(held: T | undefined, now: number): held is T => !!held && now - held.at < PEOPLE_FRESH_MS && now >= held.at;
/**
 * Members who can be given access, at most `limit` of them, by name when `byName`. `and` is the caller's own permission
 * (and a search), checked in the same statement.
 */
async function readPeople(d: Deps, workspaceId: string, and: SQL, limit: number, byName: boolean) {
  // CROSS JOIN keeps this order: the workspace once, then its members through their index, until there are enough.
  return d.db.all<Person>(sql`SELECT u.id AS "id", u.name AS "name" FROM organizations o
    CROSS JOIN members m ON m.organization_id = o.id CROSS JOIN users u ON u.id = m.user_id
    WHERE o.id = ${workspaceId} AND ${liveMember()} AND ${and} ${byName ? sql`ORDER BY u.name COLLATE NOCASE, u.id` : sql``} LIMIT ${limit}`);
}
const page = (people: Person[]): MnetPeople => (people.length > MNET_MAX_PEOPLE ? { people: people.slice(0, MNET_MAX_PEOPLE), more: true } : { people });
/**
 * GET /api/mnet/people: the people the caller can give access to, the first 500 by name, with `more` when there are
 * others. `q` finds people by part of their name, as written: nothing in it is a wildcard. The caller is never listed.
 *
 * No index keeps a workspace's members in name order, so the first 500 of a bigger workspace are found by reading all of
 * them. Such a workspace is then kept for a minute in this isolate, for its list and its searches alike, and each call
 * reads only the caller's own right. A smaller one is read whole each time, which costs what reading a part of it would.
 */
export async function listPeople(d: Deps, headers: Headers, workspaceId: string, q = ""): Promise<MnetPeople> {
  const { userId, live } = await memberOf(d, headers, workspaceId);
  const term = q.trim();
  const kept = cacheFor(listCache, d);
  const now = d.now().getTime();
  let held = kept.get(workspaceId);
  if (fresh(held, now)) {
    if (!(await d.db.all(sql`SELECT 1 AS "ok" WHERE ${live}`)).length) return { people: [] };
  } else {
    const read = await readPeople(d, workspaceId, live, mnetPeopleKept.max + 1, true);
    // Two more than a list holds: with the caller left out, one more still says there are others.
    held = read.length > mnetPeopleKept.max ? { at: now, people: read.slice(0, MNET_MAX_PEOPLE + 2), whole: false } : { at: now, people: read, whole: true };
    if (read.length > MNET_MAX_PEOPLE + 1) {
      if (kept.size >= 20) kept.clear();
      kept.set(workspaceId, held);
    } else kept.delete(workspaceId);
  }
  // instr, not LIKE: D1 refuses a LIKE pattern longer than 50 bytes, and this way no character is a wildcard. SQLite's
  // lower() folds only A to Z, so there a search is exact about the case of other letters.
  if (term && !held.whole) return page(await readPeople(d, workspaceId, sql`${live} AND m.user_id <> ${userId} AND instr(lower(u.name), lower(${term})) > 0`, MNET_MAX_PEOPLE + 1, true));
  const others = held.people.filter((p) => p.id !== userId);
  const wanted = term.toLowerCase();
  return page(term ? others.filter((p) => p.name.toLowerCase().includes(wanted)) : others);
}
/**
 * The same list for a device that was just checked. Every op answers it, because the app replaces its whole view with
 * each answer, so it is kept up to a minute in this isolate; `again` (the op `get`) reads it again. It only names people
 * to choose from: giving access checks the person again. In a workspace of more than 500 it names some 500 of them, not
 * the first by name: the apps have no search yet.
 */
export async function peopleFor(d: Deps, workspaceId: string, exceptUserId: string, again: boolean): Promise<MnetPeople["people"]> {
  const kept = cacheFor(peopleCache, d);
  const now = d.now().getTime();
  let held = kept.get(workspaceId);
  if (again || !fresh(held, now)) {
    if (kept.size >= 100) kept.clear();
    // Any 501, not the first by name: finding those would read the whole workspace, for every device that asks.
    const people = (await readPeople(d, workspaceId, sql`1 = 1`, MNET_MAX_PEOPLE + 1, false)).sort((x, y) => x.name.localeCompare(y.name) || (x.id < y.id ? -1 : 1));
    kept.set(workspaceId, (held = { at: now, people }));
  }
  return held.people.filter((p) => p.id !== exceptUserId).slice(0, MNET_MAX_PEOPLE);
}

// --- History ------------------------------------------------------------------------------------------------------

/** The sessions on one device, over the alias `se`: an index gives them newest first, so a short list reads few rows. */
export const sessionsOn = (x: string) => sql`se.workspace_id = ${sql.raw(x)}.workspace_id AND se.host_user_id = ${sql.raw(x)}.user_id AND se.host_key = ${sql.raw(x)}.device_key`;
/** The enrollments of one device: it stays the same device when its key joins again for the same person. `x` is that device. */
export const sameDevice = (x: string) => sql`SELECT sd.id FROM mnet_enrollments sd WHERE sd.user_id = ${sql.raw(x)}.user_id AND sd.workspace_id = ${sql.raw(x)}.workspace_id AND sd.device_key = ${sql.raw(x)}.device_key`;
/** One session as JSON, over the alias `se`. A name is never read once its person's account is gone. */
export const sessionJson = sql`json_object('id', se.session_id, 'viewer', CASE WHEN se.viewer_user_id IS NULL THEN NULL ELSE se.viewer_name END,
  'viewerDevice', (SELECT vd.device_name FROM mnet_enrollments vd WHERE vd.id = se.viewer_enrollment_id), 'own', se.viewer_user_id = se.host_user_id,
  'level', se.level, 'unattended', se.unattended, 'startedMs', se.started_at, 'endedMs', se.ended_at, 'endedBy', se.ended_by)`;
export interface RawSession { id: string; viewer: string | null; viewerDevice: string | null; own: number | null; level: "view" | "control"; unattended: number; startedMs: number; endedMs: number | null; endedBy: MnetEndedBy | null }
export async function deviceHistory(d: Deps, headers: Headers, id: string): Promise<{ sessions: MnetSession[] }> {
  const who = await ownerInBrowser(d, headers, id);
  const row = (await d.db.all<{ sessions: string }>(sql`SELECT (SELECT json_group_array(json(hs.j)) FROM (SELECT ${sessionJson} AS j FROM mnet_sessions se
    WHERE ${sessionsOn("h")} ORDER BY se.started_at DESC, se.id DESC LIMIT 100) hs) AS "sessions"
    FROM mnet_enrollments h WHERE h.id = ${id} AND ${who.ok}`))[0];
  if (!row) throw denied();
  return { sessions: (JSON.parse(row.sessions) as RawSession[]).map((s) => ({
    id: s.id, viewer: s.viewer ?? MNET_FORMER_MEMBER, viewerDevice: s.viewerDevice ?? "", own: s.own === 1, level: s.level, unattended: s.unattended === 1,
    startedAt: new Date(s.startedMs).toISOString(), endedAt: s.endedMs === null ? null : new Date(s.endedMs).toISOString(), endedBy: s.endedBy,
  })) };
}

/**
 * History and the notifications about it are kept 90 days. The hourly clean-up runs this until it has caught up, in
 * batches, and at most `batches` of them in one run. It also clears names an account left behind when it was deleted.
 */
export async function pruneMnetSessions(d: Deps, batch = 1000, batches = 20): Promise<number> {
  const cutoff = d.now().getTime() - MNET_HISTORY_DAYS * 86_400_000;
  let removed = 0;
  const owners = new Set<string>();
  for (let i = 0; i < batches; i++) {
    const old = await d.db.all<{ owner: string }>(sql`DELETE FROM mnet_sessions WHERE id IN (SELECT id FROM mnet_sessions WHERE started_at < ${cutoff} ORDER BY started_at LIMIT ${batch}) RETURNING host_user_id AS "owner"`);
    removed += old.length;
    for (const r of old) owners.add(r.owner);
    if (old.length < batch) break;
  }
  for (const ids of chunkIds([...owners])) {
    await d.db.run(sql`DELETE FROM notifications WHERE ${inIds(sql`user_id`, ids)} AND type = 'security.mnet_opened' AND created_at < ${cutoff}`);
  }
  await d.db.run(sql`UPDATE mnet_sessions SET viewer_name = NULL, viewer_enrollment_id = NULL WHERE viewer_user_id IS NULL AND viewer_name IS NOT NULL`);
  return removed;
}

/**
 * The Mnet part of an export. The workspace's rules are everyone's, but who can use a device and who used it belong to
 * its owner: an export carries only the exporting person's own devices, the way it carries only their own personal
 * mailbox. `workspaceId` null: their devices everywhere (a person's own data).
 */
export async function mnetExport(d: Deps, userId: string | null, workspaceId: string | null) {
  const inWorkspace = (col: SQL) => (workspaceId === null ? sql`1 = 1` : sql`${col} = ${workspaceId}`);
  const [policies, devices, grants, history, visits] = await Promise.all([
    workspaceId === null ? [] : d.db.all<Record<string, unknown>>(sql`SELECT workspace_id, always_allowed, fresh, updated_by, updated_at FROM mnet_policies WHERE workspace_id = ${workspaceId}`),
    !userId ? [] : d.db.all<Record<string, unknown>>(sql`SELECT e.id, e.workspace_id, e.device_name, e.platform, e.status, e.created_at, e.removed_at, e.always_copy, e.always_paused
      FROM mnet_enrollments e WHERE e.user_id = ${userId} AND ${inWorkspace(sql`e.workspace_id`)} ORDER BY e.created_at, e.id`),
    // Active devices' grants, and those a device that left by itself keeps for when it comes back.
    !userId ? [] : d.db.all<Record<string, unknown>>(sql`SELECT g.id, g.enrollment_id, g.kind, g.target_id, g.level, g.created_at, g.updated_at
      FROM mnet_grants g JOIN mnet_enrollments e ON e.id = g.enrollment_id WHERE e.user_id = ${userId} AND ${inWorkspace(sql`e.workspace_id`)} ORDER BY g.enrollment_id, g.id`),
    !userId ? [] : d.db.all<Record<string, unknown>>(sql`SELECT se.id, se.workspace_id, se.host_enrollment_id, se.viewer_enrollment_id, se.viewer_user_id,
      CASE WHEN se.viewer_user_id IS NULL THEN NULL ELSE se.viewer_name END AS viewer_name, se.level, se.unattended, se.started_at, se.ended_at, se.ended_by, se.seen_at
      FROM mnet_sessions se WHERE se.host_user_id = ${userId} AND ${inWorkspace(sql`se.workspace_id`)} ORDER BY se.started_at, se.id LIMIT 50000`),
    // Where they were the one who connected: when, and what they did. Not whose device it was or what it is called now.
    !userId || workspaceId !== null ? [] : d.db.all<Record<string, unknown>>(sql`SELECT se.workspace_id, se.viewer_enrollment_id AS "from_device_id", se.level, se.started_at, se.ended_at
      FROM mnet_sessions se WHERE se.viewer_user_id = ${userId} AND se.host_user_id <> ${userId} ORDER BY se.started_at, se.id LIMIT 50000`),
  ]);
  return { own: { mnet_policies: policies, mnet_devices: devices, mnet_grants: grants, mnet_sessions: history }, visits };
}
export { forgetDevices };
export const mnetWorkspaceQuery = z.object({ workspaceId: mnetWorkspaceId }).strict();
export const mnetPeopleQuery = z.object({ workspaceId: mnetWorkspaceId, q: z.string().max(MNET_PEOPLE_QUERY_MAX).optional() }).strict();
