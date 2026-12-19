/**
 * Wave K (MPLAT-7): Fixed-link meeting rooms backed by LiveKit.
 * Permanent named rooms that never auto-expire after a single scheduled meeting.
 */
import { and, asc, eq, gte, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { meetingRoomLobby, meetingRooms, orgUnitMembers, orgUnits, organizations } from "../../db/schema";
import { newId, randomToken } from "../../lib/crypto";
import { inIds } from "../../lib/sql-chunks";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../../lib/errors";
import { audit } from "../audit";
import { isWorkspaceAdminRole } from "@/shared/roles";
import type { MeetingRoomView } from "@/shared/team-spaces";
import { assertWritable, type SuiteActor } from "./common";
import { livekitToken, meetingsEnabled, minutesLeftForRoomPublic } from "./meetings";
import { removeFromRoomWhere } from "./calls";
import {
  ADMISSION_MAX_MS, cleanGuestName, guestIdentityPrefix, guestJoinIdentity,
  LOBBY_MAX_PENDING, LOBBY_TTL_MS, lobbyAllowed, newRoomKey, sameGuestName,
  type LobbyDecision, type LobbyStatus,
} from "./meeting-lobby-r32";

export type { MeetingRoomView };

const guestSlugToken = (bytes: number) =>
  randomToken(bytes).replace(/[^A-Za-z0-9]/g, "").slice(0, Math.ceil(bytes * 1.3));

export function cleanRoomSlug(raw: string): string {
  const s = raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s || "room";
}

async function assertUnitIfSet(deps: Deps, orgId: string, unitId: string | null | undefined) {
  if (!unitId) return null;
  const u = await deps.db
    .select({ id: orgUnits.id, name: orgUnits.name })
    .from(orgUnits)
    .where(and(eq(orgUnits.id, unitId), eq(orgUnits.orgId, orgId)))
    .get();
  if (!u) throw badRequest("Team space was not found in this workspace.");
  return u;
}

async function canEditRoom(deps: Deps, actor: SuiteActor, room: typeof meetingRooms.$inferSelect) {
  if (isWorkspaceAdminRole(actor.role)) return true;
  if (actor.userId && room.createdBy === actor.userId) return true;
  if (actor.userId && actor.role === "team_lead" && room.unitId) {
    const unit = await deps.db
      .select({ leadUserId: orgUnits.leadUserId })
      .from(orgUnits)
      .where(and(eq(orgUnits.id, room.unitId), eq(orgUnits.orgId, actor.orgId)))
      .get();
    if (unit?.leadUserId === actor.userId) return true;
    const mem = await deps.db
      .select({ role: orgUnitMembers.role })
      .from(orgUnitMembers)
      .where(and(eq(orgUnitMembers.orgId, actor.orgId), eq(orgUnitMembers.unitId, room.unitId), eq(orgUnitMembers.userId, actor.userId)))
      .get();
    if (mem?.role === "lead") return true;
  }
  return false;
}

function presentRoom(
  r: typeof meetingRooms.$inferSelect,
  orgSlug: string,
  unitName: string | null,
  deps: Deps,
  canManage?: boolean,
): MeetingRoomView {
  const origin = deps.config.appUrl.replace(/\/+$/, "");
  return {
    id: r.id,
    orgId: r.orgId,
    unitId: r.unitId ?? null,
    unitName,
    slug: r.slug,
    title: r.title,
    description: r.description,
    roomName: r.roomName,
    guestLobby: !!r.guestLobby,
    active: !!r.active,
    joinUrl: `${origin}/app/rooms/${r.id}`,
    publicUrl: `${origin}/r/${encodeURIComponent(orgSlug)}/${encodeURIComponent(r.slug)}`,
    videoEnabled: meetingsEnabled(deps),
    ...(canManage !== undefined ? { canManage } : {}),
    createdBy: r.createdBy ?? null,
    createdAt: new Date(Number(r.createdAt)).toISOString(),
    updatedAt: new Date(Number(r.updatedAt)).toISOString(),
  };
}

export async function listMeetingRooms(deps: Deps, orgId: string, opts: { unitId?: string } = {}, actor?: SuiteActor): Promise<MeetingRoomView[]> {
  const [org, rows, units] = await Promise.all([
    deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, orgId)).get(),
    deps.db
      .select()
      .from(meetingRooms)
      .where(opts.unitId ? and(eq(meetingRooms.orgId, orgId), eq(meetingRooms.unitId, opts.unitId)) : eq(meetingRooms.orgId, orgId))
      .orderBy(asc(meetingRooms.title), asc(meetingRooms.createdAt)),
    deps.db.select({ id: orgUnits.id, name: orgUnits.name }).from(orgUnits).where(eq(orgUnits.orgId, orgId)),
  ]);
  const orgSlug = org?.slug ?? orgId;
  const unitMap = new Map(units.map((u) => [u.id, u.name]));
  return Promise.all(rows.map(async (r) => presentRoom(
    r, orgSlug, r.unitId ? unitMap.get(r.unitId) ?? null : null, deps,
    actor ? await canEditRoom(deps, actor, r) : undefined,
  )));
}

export async function getMeetingRoom(deps: Deps, orgId: string, id: string, actor?: SuiteActor): Promise<MeetingRoomView> {
  const r = await deps.db.select().from(meetingRooms).where(and(eq(meetingRooms.orgId, orgId), eq(meetingRooms.id, id))).get();
  if (!r) throw notFound("Meeting room");
  const [org, unit] = await Promise.all([
    deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, orgId)).get(),
    r.unitId ? deps.db.select({ name: orgUnits.name }).from(orgUnits).where(eq(orgUnits.id, r.unitId)).get() : Promise.resolve(undefined),
  ]);
  return presentRoom(r, org?.slug ?? orgId, unit?.name ?? null, deps, actor ? await canEditRoom(deps, actor, r) : undefined);
}

export async function createMeetingRoom(
  deps: Deps,
  actor: SuiteActor,
  input: { title: string; slug?: string; description?: string; unitId?: string | null; guestLobby?: boolean },
): Promise<MeetingRoomView> {
  const title = input.title.trim().slice(0, 120);
  if (!title) throw badRequest("Give this room a name.");
  const unit = await assertUnitIfSet(deps, actor.orgId, input.unitId);
  const customSlug = input.slug?.trim();
  const base = cleanRoomSlug(customSlug || title);
  const id = newId("mtr");
  const now = deps.now().getTime();
  const roomName = `rm-${actor.orgId.slice(-8)}-${id}`;
  // Keep an explicitly requested link or reject it. For automatic links, use the title
  // when available and then a stable suffix; the unique index arbitrates concurrent creates.
  const fallback = `${base.slice(0, 43).replace(/-+$/, "")}-${id.slice(4)}`;
  for (const slug of customSlug ? [base] : [base, fallback]) {
    const inserted = await deps.db.insert(meetingRooms).values({
      id,
      orgId: actor.orgId,
      unitId: unit?.id ?? null,
      slug,
      title,
      description: (input.description ?? "").trim().slice(0, 500),
      roomName,
      guestLobby: input.guestLobby ?? true,
      active: true,
      createdBy: actor.userId || null,
      createdAt: now,
      updatedAt: now,
    }).onConflictDoNothing({ target: [meetingRooms.orgId, meetingRooms.slug] }).returning({ id: meetingRooms.id });
    if (inserted.length) return getMeetingRoom(deps, actor.orgId, id);
  }
  throw conflict(customSlug ? `A room with slug "${base}" already exists.` : "Couldn't choose a unique room link. Try again.");
}

export async function updateMeetingRoom(
  deps: Deps,
  actor: SuiteActor,
  id: string,
  patch: { title?: string; slug?: string; description?: string; unitId?: string | null; guestLobby?: boolean; active?: boolean },
): Promise<MeetingRoomView> {
  const cur = await deps.db.select().from(meetingRooms).where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRooms.id, id))).get();
  if (!cur) throw notFound("Meeting room");
  if (!(await canEditRoom(deps, actor, cur))) throw forbidden("Only workspace admins, team leads, or the creator can change this room.");
  const set: Partial<typeof meetingRooms.$inferInsert> = { updatedAt: deps.now().getTime() };
  if (patch.title !== undefined) {
    const t = patch.title.trim().slice(0, 120);
    if (!t) throw badRequest("Give this room a name.");
    set.title = t;
  }
  if (patch.slug !== undefined) {
    const slug = cleanRoomSlug(patch.slug);
    const clash = await deps.db
      .select({ id: meetingRooms.id })
      .from(meetingRooms)
      .where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRooms.slug, slug)))
      .get();
    if (clash && clash.id !== cur.id) throw conflict(`A room with slug "${slug}" already exists.`);
    set.slug = slug;
  }
  if (patch.description !== undefined) set.description = patch.description.trim().slice(0, 500);
  if (patch.unitId !== undefined) {
    const unit = await assertUnitIfSet(deps, actor.orgId, patch.unitId);
    set.unitId = unit?.id ?? null;
  }
  if (patch.guestLobby !== undefined) set.guestLobby = patch.guestLobby;
  if (patch.active !== undefined) set.active = patch.active;
  await deps.db.update(meetingRooms).set(set).where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRooms.id, id)));
  return getMeetingRoom(deps, actor.orgId, id);
}

export async function deleteMeetingRoom(deps: Deps, actor: SuiteActor, id: string): Promise<{ ok: true }> {
  const cur = await deps.db.select().from(meetingRooms).where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRooms.id, id))).get();
  if (!cur) throw notFound("Meeting room");
  if (!(await canEditRoom(deps, actor, cur))) throw forbidden("Only workspace admins, team leads, or the creator can remove this room.");
  await deps.db.delete(meetingRooms).where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRooms.id, id)));
  return { ok: true };
}

export async function joinMeetingRoom(deps: Deps, actor: SuiteActor, id: string, opts: { name?: string } = {}) {
  const cur = await deps.db.select().from(meetingRooms).where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRooms.id, id))).get();
  if (!cur) throw notFound("Meeting room");
  if (!cur.active) throw new HttpError(409, "room_inactive", "This meeting room is currently paused.");
  await minutesLeftForRoomPublic(deps, { orgId: cur.orgId, room: cur.roomName });
  const identity = actor.agentId ? `agent-${actor.agentId}` : `member-${actor.userId}`;
  const displayName = (opts.name ?? "").trim().slice(0, 60) || actor.name || actor.email || "Host";
  const room = await getMeetingRoom(deps, actor.orgId, id);
  const lk = await livekitToken(deps, cur.roomName, { identity, name: displayName, host: true, publish: true });
  return { url: lk.url, token: lk.token, room };
}

async function resolvePublicRoom(deps: Deps, orgSlug: string, slug: string) {
  const org = await deps.db
    .select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
    .from(organizations)
    .where(eq(organizations.slug, orgSlug.trim().toLowerCase()))
    .get();
  if (!org) throw notFound("Meeting room");
  const room = await deps.db
    .select()
    .from(meetingRooms)
    .where(and(eq(meetingRooms.orgId, org.id), eq(meetingRooms.slug, cleanRoomSlug(slug))))
    .get();
  if (!room) throw notFound("Meeting room");
  return { org, room };
}

export async function publicRoomInfo(deps: Deps, orgSlug: string, slug: string, viewer?: { orgId: string } | null) {
  const { org, room } = await resolvePublicRoom(deps, orgSlug, slug);
  return {
    title: room.title,
    description: room.description,
    host: org.name,
    active: !!room.active,
    guestLobby: !!room.guestLobby,
    videoEnabled: meetingsEnabled(deps),
    ...(viewer && viewer.orgId === room.orgId ? { memberPath: `/app/rooms/${room.id}` } : {}),
  };
}

function roomAdmissionCurrent(r: { status: string; decidedAt: Date | null }, now: Date): boolean {
  if (r.status !== "admitted" || !r.decidedAt) return false;
  return now.getTime() - r.decidedAt.getTime() <= ADMISSION_MAX_MS;
}

async function ensureRoomLobbyKey(deps: Deps, lobbyId: string) {
  await deps.db.update(meetingRoomLobby).set({ roomKey: newRoomKey() }).where(and(eq(meetingRoomLobby.id, lobbyId), isNull(meetingRoomLobby.roomKey)));
  const row = await deps.db.select({ roomKey: meetingRoomLobby.roomKey }).from(meetingRoomLobby).where(eq(meetingRoomLobby.id, lobbyId)).get();
  return row?.roomKey ?? newRoomKey();
}

async function admittedRoomGuest(deps: Deps, room: typeof meetingRooms.$inferSelect, lobbyId: string | undefined) {
  if (!room.guestLobby) return null;
  if (!lobbyId) throw new HttpError(403, "lobby_required", "Ask to join first. Someone in the room lets you in.");
  const r = await deps.db.select({ status: meetingRoomLobby.status, name: meetingRoomLobby.guestName, decidedAt: meetingRoomLobby.decidedAt, roomKey: meetingRoomLobby.roomKey })
    .from(meetingRoomLobby).where(and(eq(meetingRoomLobby.id, lobbyId), eq(meetingRoomLobby.roomId, room.id))).get();
  if (!r) throw new HttpError(403, "lobby_required", "Ask to join first. Someone in the room lets you in.");
  if (r.status === "denied") throw new HttpError(403, "lobby_denied", "The host didn't let you in to this room.");
  if (r.status !== "admitted") throw new HttpError(403, "lobby_waiting", "Waiting for the host to let you in.");
  if (!roomAdmissionCurrent(r, deps.now())) throw new HttpError(403, "lobby_required", "Ask to join again. Someone in the room lets you in.");
  return { name: r.name, roomKey: r.roomKey ?? (await ensureRoomLobbyKey(deps, lobbyId)) };
}

export async function askToJoinRoom(deps: Deps, orgSlug: string, slug: string, rawName: unknown, ip: string, previousLobbyId?: unknown) {
  const { room } = await resolvePublicRoom(deps, orgSlug, slug);
  if (!room.active) throw new HttpError(409, "room_inactive", "This meeting room is currently paused.");
  const name = cleanGuestName(rawName);
  if (!name) throw new HttpError(422, "validation_failed", "Enter your name before joining (up to 60 characters).");
  if (!room.guestLobby) return { lobbyId: null, status: "admitted" as LobbyStatus, waitingRoom: false };
  const now = deps.now();
  const prev = typeof previousLobbyId === "string" && /^rlb_[A-Za-z0-9]{1,40}$/.test(previousLobbyId)
    ? await deps.db.select().from(meetingRoomLobby).where(and(eq(meetingRoomLobby.id, previousLobbyId), eq(meetingRoomLobby.roomId, room.id))).get()
    : undefined;
  if (prev) {
    const fresh = now.getTime() - prev.createdAt.getTime() <= LOBBY_TTL_MS;
    if (roomAdmissionCurrent(prev, now)) return { lobbyId: prev.id, status: "admitted" as LobbyStatus, waitingRoom: true };
    if (prev.status === "pending" && fresh && sameGuestName(prev.guestName, name)) return { lobbyId: prev.id, status: "pending" as LobbyStatus, waitingRoom: true };
  }
  if (!lobbyAllowed(ip || "unknown", now.getTime())) throw new HttpError(429, "rate_limited", "Too many requests to join from here. Wait a few minutes and try again.");
  const pending = await deps.db.select({ id: meetingRoomLobby.id }).from(meetingRoomLobby)
    .where(and(eq(meetingRoomLobby.roomId, room.id), eq(meetingRoomLobby.status, "pending"), gte(meetingRoomLobby.createdAt, new Date(now.getTime() - LOBBY_TTL_MS))))
    .limit(LOBBY_MAX_PENDING).all();
  if (pending.length >= LOBBY_MAX_PENDING) throw new HttpError(429, "lobby_full", "The waiting room is full. Try again in a few minutes.");
  const id = `rlb_${randomToken(18).replace(/[^A-Za-z0-9]/g, "").slice(0, 24)}`;
  await deps.db.insert(meetingRoomLobby).values({ id, roomId: room.id, orgId: room.orgId, guestName: name, status: "pending", createdAt: now, roomKey: newRoomKey() });
  if (prev?.status === "pending") {
    await deps.db.update(meetingRoomLobby).set({ status: "denied", decidedBy: "guest:asked_again", decidedAt: now })
      .where(and(eq(meetingRoomLobby.id, prev.id), eq(meetingRoomLobby.status, "pending")));
  }
  return { lobbyId: id, status: "pending" as LobbyStatus, waitingRoom: true };
}

export async function roomLobbyStatus(deps: Deps, orgSlug: string, slug: string, lobbyId: string) {
  const { room } = await resolvePublicRoom(deps, orgSlug, slug);
  const r = await deps.db.select().from(meetingRoomLobby).where(and(eq(meetingRoomLobby.id, lobbyId), eq(meetingRoomLobby.roomId, room.id))).get();
  if (!r) throw notFound("Request");
  const now = deps.now();
  const expired = (r.status === "pending" && now.getTime() - r.createdAt.getTime() > LOBBY_TTL_MS) || (r.status === "admitted" && !roomAdmissionCurrent(r, now));
  return { status: (expired ? "expired" : r.status) as LobbyStatus | "expired", name: r.guestName, roomActive: !!room.active };
}

export async function listRoomLobby(deps: Deps, actor: SuiteActor, roomId: string) {
  const r = await deps.db.select().from(meetingRooms).where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRooms.id, roomId))).get();
  if (!r) throw notFound("Meeting room");
  const since = new Date(deps.now().getTime() - LOBBY_TTL_MS);
  const rows = await deps.db.select().from(meetingRoomLobby)
    .where(and(eq(meetingRoomLobby.roomId, r.id), eq(meetingRoomLobby.status, "pending"), gte(meetingRoomLobby.createdAt, since)))
    .orderBy(asc(meetingRoomLobby.createdAt)).limit(LOBBY_MAX_PENDING).all();
  return { meetingId: r.id, guestsWait: !!r.guestLobby, waiting: rows.map((w) => ({ id: w.id, name: w.guestName, status: w.status, askedAt: w.createdAt.toISOString() })) };
}

export async function decideRoomLobby(deps: Deps, actor: SuiteActor, roomId: string, input: { lobbyId?: string; all?: boolean; decision: LobbyDecision }, ip?: string | null) {
  assertWritable(actor);
  const r = await deps.db.select().from(meetingRooms).where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRoomLobby ? meetingRooms.id : meetingRooms.id, roomId))).get();
  if (!r) throw notFound("Meeting room");
  if (input.decision === "remove" && (input.all || !input.lobbyId)) throw new HttpError(422, "validation_failed", "Say which guest to remove.");
  const status: LobbyStatus = input.decision === "admit" ? "admitted" : "denied";
  const who = actor.agentId ? `agent:${actor.agentId}` : `member:${actor.userId}`;
  const now = deps.now();
  const since = new Date(now.getTime() - LOBBY_TTL_MS);
  let ids: string[];
  if (input.all) {
    ids = (await deps.db.select({ id: meetingRoomLobby.id }).from(meetingRoomLobby)
      .where(and(eq(meetingRoomLobby.roomId, r.id), eq(meetingRoomLobby.status, "pending"), gte(meetingRoomLobby.createdAt, since)))
      .limit(LOBBY_MAX_PENDING).all()).map((x) => x.id);
  } else {
    if (!input.lobbyId) throw new HttpError(422, "validation_failed", "Say which guest to let in.");
    ids = [input.lobbyId];
  }
  const where = input.decision === "remove"
    ? and(eq(meetingRoomLobby.roomId, r.id), inIds(meetingRoomLobby.id, ids), eq(meetingRoomLobby.status, "admitted"))
    : and(eq(meetingRoomLobby.roomId, r.id), inIds(meetingRoomLobby.id, ids), eq(meetingRoomLobby.status, "pending"));
  const changed = ids.length ? await deps.db.update(meetingRoomLobby).set({ status, decidedBy: who, decidedAt: now }).where(where).returning({ id: meetingRoomLobby.id, roomKey: meetingRoomLobby.roomKey }) : [];
  if (input.decision === "remove" && changed.length) {
    const keys = changed.map((c) => c.roomKey).filter((k): k is string => !!k);
    if (keys.length) await removeFromRoomWhere(deps, r.roomName, (id) => keys.some((k) => id.startsWith(guestIdentityPrefix(k))));
  }
  if (changed.length) {
    await audit(deps.db, {
      orgId: actor.orgId,
      actorUserId: actor.userId,
      actorEmail: actor.email ?? undefined,
      action: `room.lobby.${input.decision}`,
      targetType: "meeting_room",
      targetId: r.id,
      metadata: { ids: changed.map((c) => c.id), count: changed.length },
      ip,
    });
  }
  return { decided: changed.length, ids: changed.map((c) => c.id) };
}

export async function publicRoomJoin(deps: Deps, orgSlug: string, slug: string, name: string, lobbyId?: string) {
  const { org, room } = await resolvePublicRoom(deps, orgSlug, slug);
  if (!room.active) throw new HttpError(409, "room_inactive", "This meeting room is currently paused.");
  const admitted = await admittedRoomGuest(deps, room, lobbyId);
  const clean = (admitted?.name ?? name).trim().slice(0, 60);
  if (!clean) throw new HttpError(422, "validation_failed", "Enter your name before joining.");
  await minutesLeftForRoomPublic(deps, { orgId: room.orgId, room: room.roomName });
  const identity = admitted ? guestJoinIdentity(admitted.roomKey) : `guest-${guestSlugToken(6)}`;
  return {
    title: room.title,
    host: org.name,
    ...(await livekitToken(deps, room.roomName, { identity, name: clean, host: false, publish: true })),
  };
}
