/**
 * Wave K (MPLAT-7): Fixed-link meeting rooms backed by LiveKit.
 * Permanent named rooms that never auto-expire after a single scheduled meeting.
 */
import { and, asc, eq } from "drizzle-orm";
import type { Deps } from "../../context";
import { meetingRooms, orgUnitMembers, orgUnits, organizations } from "../../db/schema";
import { newId, randomToken } from "../../lib/crypto";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../../lib/errors";
import { isWorkspaceAdminRole } from "@/shared/roles";
import type { MeetingRoomView } from "@/shared/team-spaces";
import type { SuiteActor } from "./common";
import { livekitToken, meetingsEnabled, minutesLeftForRoomPublic } from "./meetings";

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
    createdBy: r.createdBy ?? null,
    createdAt: new Date(Number(r.createdAt)).toISOString(),
    updatedAt: new Date(Number(r.updatedAt)).toISOString(),
  };
}

export async function listMeetingRooms(deps: Deps, orgId: string, opts: { unitId?: string } = {}): Promise<MeetingRoomView[]> {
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
  return rows.map((r) => presentRoom(r, orgSlug, r.unitId ? unitMap.get(r.unitId) ?? null : null, deps));
}

export async function getMeetingRoom(deps: Deps, orgId: string, id: string): Promise<MeetingRoomView> {
  const r = await deps.db.select().from(meetingRooms).where(and(eq(meetingRooms.orgId, orgId), eq(meetingRooms.id, id))).get();
  if (!r) throw notFound("Meeting room");
  const [org, unit] = await Promise.all([
    deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, orgId)).get(),
    r.unitId ? deps.db.select({ name: orgUnits.name }).from(orgUnits).where(eq(orgUnits.id, r.unitId)).get() : Promise.resolve(undefined),
  ]);
  return presentRoom(r, org?.slug ?? orgId, unit?.name ?? null, deps);
}

export async function createMeetingRoom(
  deps: Deps,
  actor: SuiteActor,
  input: { title: string; slug?: string; description?: string; unitId?: string | null; guestLobby?: boolean },
): Promise<MeetingRoomView> {
  const title = input.title.trim().slice(0, 120);
  if (!title) throw badRequest("Give this room a name.");
  const unit = await assertUnitIfSet(deps, actor.orgId, input.unitId);
  const slug = cleanRoomSlug(input.slug?.trim() || title);
  const existing = await deps.db
    .select({ id: meetingRooms.id })
    .from(meetingRooms)
    .where(and(eq(meetingRooms.orgId, actor.orgId), eq(meetingRooms.slug, slug)))
    .get();
  if (existing) throw conflict(`A room with slug "${slug}" already exists.`);
  const id = newId("mtr");
  const now = deps.now().getTime();
  const roomName = `rm-${actor.orgId.slice(-8)}-${id}`;
  await deps.db.insert(meetingRooms).values({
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
  });
  return getMeetingRoom(deps, actor.orgId, id);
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

export async function publicRoomInfo(deps: Deps, orgSlug: string, slug: string) {
  const { org, room } = await resolvePublicRoom(deps, orgSlug, slug);
  return {
    title: room.title,
    description: room.description,
    host: org.name,
    active: !!room.active,
    guestLobby: !!room.guestLobby,
    videoEnabled: meetingsEnabled(deps),
  };
}

export async function publicRoomJoin(deps: Deps, orgSlug: string, slug: string, name: string) {
  const { org, room } = await resolvePublicRoom(deps, orgSlug, slug);
  if (!room.active) throw new HttpError(409, "room_inactive", "This meeting room is currently paused.");
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new HttpError(422, "validation_failed", "Enter your name before joining.");
  await minutesLeftForRoomPublic(deps, { orgId: room.orgId, room: room.roomName });
  return {
    title: room.title,
    host: org.name,
    ...(await livekitToken(deps, room.roomName, { identity: `guest-${guestSlugToken(6)}`, name: clean, host: false, publish: true })),
  };
}
