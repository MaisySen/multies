/**
 * Wave K (MPLAT-7 & MPLAT-8): Team Spaces hub, unit channel provisioning/membership sync,
 * shared team mailbox linking (non-personal only), aggregated Team Calendar (.json + .ics),
 * and the Company Lobby feed & announcements.
 */
import { and, asc, count, desc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import type { Deps } from "../context";
import type { DB } from "../db";
import {
  chatAnnouncementReads,
  chatAnnouncements,
  chatChannels,
  chatMembers,
  chatMessages,
  driveItems,
  goals,
  mailboxes,
  meetingRooms,
  meetings,
  orgUnitMailboxes,
  orgUnitMembers,
  orgUnits,
  projects,
  tasks,
  users,
} from "../db/schema";
import { badRequest, forbidden, HttpError, notFound } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { isWorkspaceAdminRole, hasWorkspacePermission } from "@/shared/roles";
import { audit } from "./audit";
import { listOrgUnits, listUnitMembers, type OrgUnitView } from "./org-structure";
import { callerWho, scopeFor } from "./mail-access-priv1a";
import { listMeetings, meetingsEnabled } from "./suite/meetings";
import { listMeetingRooms } from "./suite/meeting-rooms";
import { meetingVisibleTo } from "./suite/meeting-visibility";
import { iso, sortableId, type SuiteActor } from "./suite/common";
import { postMessage, pinMessage } from "./suite/chat";

export interface TeamSpaceSummary {
  unit: OrgUnitView;
  isMember: boolean;
  isLead: boolean;
  counts: {
    members: number;
    channels: number;
    mailboxes: number;
    projects: number;
    goals: number;
    rooms: number;
    files: number;
  };
}

const isKey = (a: SuiteActor) => !!(a.agentId || a.apiKeyId);
const canManageSpace = (role: SuiteActor["role"], userId: string, unit: OrgUnitView, isUnitLead: boolean) =>
  isWorkspaceAdminRole(role) || unit.leadUserId === userId || isUnitLead;

async function unitRow(db: DB, orgId: string, unitId: string) {
  const row = await db.select().from(orgUnits).where(and(eq(orgUnits.orgId, orgId), eq(orgUnits.id, unitId))).get();
  if (!row) throw notFound("Team space");
  return row;
}

/** Keeps unit-linked chat channels aligned when someone joins or leaves a Team Space. */
export async function syncUnitChannelMembers(
  db: DB,
  orgId: string,
  unitId: string,
  userId: string,
  action: "add" | "remove",
) {
  const channels = await db
    .select({ id: chatChannels.id })
    .from(chatChannels)
    .where(and(eq(chatChannels.orgId, orgId), eq(chatChannels.unitId, unitId), isNull(chatChannels.deletedAt)));
  if (!channels.length) return;
  const now = new Date();
  if (action === "add") {
    for (const ch of channels) {
      await db
        .insert(chatMembers)
        .values({ channelId: ch.id, userId, orgId, lastReadAt: now, joinedAt: now })
        .onConflictDoNothing();
    }
    return;
  }
  const channelIds = channels.map((c) => c.id);
  await db
    .delete(chatMembers)
    .where(and(eq(chatMembers.orgId, orgId), eq(chatMembers.userId, userId), inIds(chatMembers.channelId, channelIds)));
}

export async function listTeamSpaces(deps: Deps, actor: SuiteActor): Promise<TeamSpaceSummary[]> {
  const db = deps.db;
  const orgId = actor.orgId;
  const [units, memberships, channelCounts, mailboxCounts, projectCounts, goalCounts, roomCounts, fileCounts] = await Promise.all([
    listOrgUnits(db, orgId),
    actor.userId && !isKey(actor)
      ? db
          .select({ unitId: orgUnitMembers.unitId, role: orgUnitMembers.role })
          .from(orgUnitMembers)
          .where(and(eq(orgUnitMembers.orgId, orgId), eq(orgUnitMembers.userId, actor.userId)))
      : Promise.resolve([] as { unitId: string; role: string }[]),
    db
      .select({ unitId: chatChannels.unitId, n: count() })
      .from(chatChannels)
      .where(and(eq(chatChannels.orgId, orgId), isNull(chatChannels.deletedAt), eq(chatChannels.archived, false)))
      .groupBy(chatChannels.unitId),
    db
      .select({ unitId: orgUnitMailboxes.unitId, n: count() })
      .from(orgUnitMailboxes)
      .where(eq(orgUnitMailboxes.orgId, orgId))
      .groupBy(orgUnitMailboxes.unitId),
    db
      .select({ unitId: projects.unitId, n: count() })
      .from(projects)
      .where(and(eq(projects.orgId, orgId), isNull(projects.deletedAt), isNull(projects.archivedAt)))
      .groupBy(projects.unitId),
    db
      .select({ unitId: goals.unitId, n: count() })
      .from(goals)
      .where(and(eq(goals.orgId, orgId), isNull(goals.deletedAt), eq(goals.archived, false)))
      .groupBy(goals.unitId),
    db
      .select({ unitId: meetingRooms.unitId, n: count() })
      .from(meetingRooms)
      .where(and(eq(meetingRooms.orgId, orgId), eq(meetingRooms.active, true)))
      .groupBy(meetingRooms.unitId),
    db
      .select({ unitId: driveItems.unitId, n: count() })
      .from(driveItems)
      .where(and(eq(driveItems.orgId, orgId), eq(driveItems.space, "team"), isNull(driveItems.trashedAt)))
      .groupBy(driveItems.unitId),
  ]);

  const toMap = (rows: { unitId: string | null; n: number }[]) =>
    new Map(rows.filter((r): r is { unitId: string; n: number } => !!r.unitId).map((r) => [r.unitId, Number(r.n) || 0]));

  const chMap = toMap(channelCounts);
  const mbMap = toMap(mailboxCounts);
  const prjMap = toMap(projectCounts);
  const golMap = toMap(goalCounts);
  const rmMap = toMap(roomCounts);
  const flMap = toMap(fileCounts);
  const memMap = new Map(memberships.map((m) => [m.unitId, m.role]));

  return units.map((u) => {
    const role = memMap.get(u.id);
    const isLead = u.leadUserId === actor.userId || role === "lead";
    return {
      unit: u,
      isMember: !!role || isLead,
      isLead,
      counts: {
        members: u.memberCount,
        channels: chMap.get(u.id) ?? 0,
        mailboxes: mbMap.get(u.id) ?? 0,
        projects: prjMap.get(u.id) ?? 0,
        goals: golMap.get(u.id) ?? 0,
        rooms: rmMap.get(u.id) ?? 0,
        files: flMap.get(u.id) ?? 0,
      },
    };
  });
}

export async function getTeamSpace(deps: Deps, actor: SuiteActor, unitId: string) {
  const db = deps.db;
  const orgId = actor.orgId;
  const units = await listOrgUnits(db, orgId);
  const unit = units.find((u) => u.id === unitId);
  if (!unit) throw notFound("Team space");

  const viewer = isKey(actor) ? null : actor.userId;
  const [members, myUnitRow, rawChannels, linkedMailboxes, mbScope, unitProjects, unitGoals, unitRooms, unitFiles] = await Promise.all([
    listUnitMembers(db, orgId, unitId),
    viewer
      ? db.select({ role: orgUnitMembers.role }).from(orgUnitMembers).where(and(eq(orgUnitMembers.orgId, orgId), eq(orgUnitMembers.unitId, unitId), eq(orgUnitMembers.userId, viewer))).get()
      : Promise.resolve(undefined),
    db
      .select()
      .from(chatChannels)
      .where(and(eq(chatChannels.orgId, orgId), eq(chatChannels.unitId, unitId), isNull(chatChannels.deletedAt), eq(chatChannels.archived, false)))
      .orderBy(asc(chatChannels.name)),
    db
      .select({ id: mailboxes.id, address: mailboxes.address, displayName: mailboxes.displayName, kind: mailboxes.kind, personal: mailboxes.personal, status: mailboxes.status })
      .from(orgUnitMailboxes)
      .innerJoin(mailboxes, eq(mailboxes.id, orgUnitMailboxes.mailboxId))
      .where(and(eq(orgUnitMailboxes.orgId, orgId), eq(orgUnitMailboxes.unitId, unitId), eq(mailboxes.personal, false)))
      .orderBy(asc(mailboxes.address)),
    scopeFor(db, callerWho(actor), "read"),
    db
      .select({ id: projects.id, name: projects.name, key: projects.key, color: projects.color, health: projects.health, triage: projects.triage })
      .from(projects)
      .where(and(eq(projects.orgId, orgId), eq(projects.unitId, unitId), isNull(projects.deletedAt), isNull(projects.archivedAt)))
      .orderBy(asc(projects.name)),
    db
      .select({ id: goals.id, name: goals.name, health: goals.health, dueAt: goals.dueAt })
      .from(goals)
      .where(and(eq(goals.orgId, orgId), eq(goals.unitId, unitId), isNull(goals.deletedAt), eq(goals.archived, false)))
      .orderBy(asc(goals.createdAt)),
    listMeetingRooms(deps, orgId, { unitId }),
    db
      .select({ id: driveItems.id, kind: driveItems.kind, name: driveItems.name, sizeBytes: driveItems.sizeBytes, contentType: driveItems.contentType, updatedAt: driveItems.updatedAt, createdByName: driveItems.createdByName })
      .from(driveItems)
      .where(and(eq(driveItems.orgId, orgId), eq(driveItems.space, "team"), eq(driveItems.unitId, unitId), isNull(driveItems.trashedAt)))
      .orderBy(desc(driveItems.updatedAt))
      .limit(20),
  ]);

  const myChannels = viewer && rawChannels.some((c) => c.isPrivate)
    ? new Set((await db.select({ channelId: chatMembers.channelId }).from(chatMembers).where(and(eq(chatMembers.orgId, orgId), eq(chatMembers.userId, viewer), inIds(chatMembers.channelId, rawChannels.map((c) => c.id))))).map((r) => r.channelId))
    : new Set<string>();
  const channels = rawChannels
    .filter((c) => !c.isPrivate || (viewer && myChannels.has(c.id)))
    .map((c) => ({ id: c.id, name: c.name, topic: c.topic, private: c.isPrivate, lastMessageAt: iso(c.lastMessageAt) }));

  const allowedMailboxes = linkedMailboxes.filter((m) => !mbScope || mbScope.includes(m.id)).map((m) => ({
    id: m.id,
    address: m.address,
    displayName: m.displayName,
    kind: m.kind,
    status: m.status,
  }));

  const isMember = !!myUnitRow || unit.leadUserId === actor.userId;
  const canReadDrive = isWorkspaceAdminRole(actor.role) || isMember;

  const channelIds = channels.map((c) => c.id);
  const annRows = channelIds.length
    ? await db
        .select({
          id: chatMessages.id,
          channelId: chatMessages.channelId,
          body: chatMessages.body,
          authorName: chatMessages.authorName,
          createdAt: chatMessages.createdAt,
        })
        .from(chatAnnouncements)
        .innerJoin(chatMessages, eq(chatMessages.id, chatAnnouncements.messageId))
        .where(and(eq(chatAnnouncements.orgId, orgId), inIds(chatAnnouncements.channelId, channelIds), isNull(chatMessages.deletedAt)))
        .orderBy(desc(chatAnnouncements.createdAt))
        .limit(10)
    : [];

  return {
    unit,
    members,
    isMember,
    canManage: canManageSpace(actor.role, actor.userId, unit, myUnitRow?.role === "lead"),
    channels,
    mailboxes: allowedMailboxes,
    projects: unitProjects,
    goals: unitGoals.map((g) => ({ id: g.id, name: g.name, health: g.health, due: iso(g.dueAt) })),
    rooms: unitRooms,
    files: canReadDrive
      ? unitFiles.map((f) => ({
          id: f.id,
          kind: f.kind,
          name: f.name,
          sizeBytes: Number(f.sizeBytes),
          contentType: f.contentType,
          createdByName: f.createdByName,
          updatedAt: new Date(Number(f.updatedAt)).toISOString(),
        }))
      : [],
    canReadDrive,
    announcements: annRows.map((a) => ({
      id: a.id,
      channelId: a.channelId,
      body: a.body,
      authorName: a.authorName,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

export async function provisionSpaceChannel(
  deps: Deps,
  actor: SuiteActor,
  unitId: string,
  input: { name?: string; topic?: string; private?: boolean } = {},
) {
  const db = deps.db;
  const unit = await unitRow(db, actor.orgId, unitId);
  const myMembership = actor.userId
    ? await db.select({ role: orgUnitMembers.role }).from(orgUnitMembers).where(and(eq(orgUnitMembers.orgId, actor.orgId), eq(orgUnitMembers.unitId, unitId), eq(orgUnitMembers.userId, actor.userId))).get()
    : undefined;
  if (!isWorkspaceAdminRole(actor.role) && unit.leadUserId !== actor.userId && myMembership?.role !== "lead") {
    throw forbidden("Only workspace admins or the space lead can create a space channel.");
  }
  const unitMembers = await db.select({ userId: orgUnitMembers.userId }).from(orgUnitMembers).where(and(eq(orgUnitMembers.orgId, actor.orgId), eq(orgUnitMembers.unitId, unitId)));
  const memberIds = [...new Set([...unitMembers.map((m) => m.userId), ...(unit.leadUserId ? [unit.leadUserId] : [])])];

  const { createChannel } = await import("./suite/chat");
  const cleanBase = (input.name?.trim() || unit.slug || unit.name).toLowerCase().replace(/^#/, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 52) || "space";
  let candidate = cleanBase;
  for (let i = 2; i < 50; i++) {
    const clash = await db
      .select({ id: chatChannels.id })
      .from(chatChannels)
      .where(and(eq(chatChannels.orgId, actor.orgId), eq(chatChannels.kind, "channel"), eq(chatChannels.name, candidate), isNull(chatChannels.deletedAt)))
      .get();
    if (!clash) break;
    candidate = `${cleanBase.slice(0, 46)}-${i}`;
  }

  return createChannel(deps, actor, {
    name: candidate,
    topic: input.topic ?? `${unit.name} team channel`,
    private: input.private ?? false,
    memberIds,
    unitId,
  });
}

export async function linkSpaceMailbox(
  deps: Deps,
  actor: SuiteActor,
  unitId: string,
  mailboxId: string,
  ip?: string,
) {
  if (!hasWorkspacePermission(actor.role, "org.units.manage")) {
    throw forbidden("Only workspace owners and admins can link shared mailboxes to a team space.");
  }
  const db = deps.db;
  await unitRow(db, actor.orgId, unitId);
  const mb = await db
    .select({ id: mailboxes.id, address: mailboxes.address, personal: mailboxes.personal })
    .from(mailboxes)
    .where(and(eq(mailboxes.orgId, actor.orgId), eq(mailboxes.id, mailboxId)))
    .get();
  if (!mb) throw notFound("Mailbox");
  if (mb.personal) {
    throw new HttpError(422, "validation_failed", "Only shared team mailboxes can be linked to a team space.");
  }
  await db
    .insert(orgUnitMailboxes)
    .values({ orgId: actor.orgId, unitId, mailboxId, grantedBy: actor.userId || null, createdAt: deps.now().getTime() })
    .onConflictDoNothing();
  await audit(db, {
    orgId: actor.orgId,
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action: "space.mailbox_linked",
    targetType: "org_unit",
    targetId: unitId,
    metadata: { mailboxId, address: mb.address },
    ip,
  });
  return { ok: true };
}

export async function unlinkSpaceMailbox(
  deps: Deps,
  actor: SuiteActor,
  unitId: string,
  mailboxId: string,
  ip?: string,
) {
  if (!hasWorkspacePermission(actor.role, "org.units.manage")) {
    throw forbidden("Only workspace owners and admins can unlink shared mailboxes from a team space.");
  }
  const db = deps.db;
  await unitRow(db, actor.orgId, unitId);
  await db
    .delete(orgUnitMailboxes)
    .where(and(eq(orgUnitMailboxes.orgId, actor.orgId), eq(orgUnitMailboxes.unitId, unitId), eq(orgUnitMailboxes.mailboxId, mailboxId)));
  await audit(db, {
    orgId: actor.orgId,
    actorUserId: actor.userId,
    actorEmail: actor.email,
    action: "space.mailbox_unlinked",
    targetType: "org_unit",
    targetId: unitId,
    metadata: { mailboxId },
    ip,
  });
  return { ok: true };
}

async function safeQuery<T>(fn: () => T | PromiseLike<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

function defaultCalendarWindow(now: Date, fromRaw?: string, toRaw?: string) {
  const isoDay = (d: Date) => d.toISOString().slice(0, 10);
  const YMD = /^\d{4}-\d{2}-\d{2}$/;
  const fromYmd = fromRaw && YMD.test(fromRaw) ? fromRaw : isoDay(new Date(now.getTime() - 7 * 86_400_000));
  const toYmd = toRaw && YMD.test(toRaw) ? toRaw : isoDay(new Date(now.getTime() + 30 * 86_400_000));
  return {
    fromYmd,
    toYmd,
    fromDate: new Date(`${fromYmd}T00:00:00.000Z`),
    toDate: new Date(`${toYmd}T23:59:59.999Z`),
  };
}

export async function getTeamCalendar(deps: Deps, actor: SuiteActor, unitId: string, q: { from?: string; to?: string } = {}) {
  const db = deps.db;
  const unit = await unitRow(db, actor.orgId, unitId);
  const win = defaultCalendarWindow(deps.now(), q.from, q.to);
  const [unitMembers, unitChannels, unitProjects] = await Promise.all([
    db
      .select({ userId: orgUnitMembers.userId, name: users.name, email: users.email, role: orgUnitMembers.role })
      .from(orgUnitMembers)
      .innerJoin(users, eq(users.id, orgUnitMembers.userId))
      .where(and(eq(orgUnitMembers.orgId, actor.orgId), eq(orgUnitMembers.unitId, unitId))),
    db
      .select({ id: chatChannels.id })
      .from(chatChannels)
      .where(and(eq(chatChannels.orgId, actor.orgId), eq(chatChannels.unitId, unitId), isNull(chatChannels.deletedAt))),
    db
      .select({ id: projects.id, name: projects.name, key: projects.key, color: projects.color })
      .from(projects)
      .where(and(eq(projects.orgId, actor.orgId), eq(projects.unitId, unitId), isNull(projects.deletedAt))),
  ]);

  const memberIds = new Set(unitMembers.map((m) => m.userId));
  if (unit.leadUserId) memberIds.add(unit.leadUserId);
  const channelIds = new Set(unitChannels.map((c) => c.id));
  const projectMap = new Map(unitProjects.map((p) => [p.id, p]));
  const projectIds = unitProjects.map((p) => p.id);

  const [meetingRows, taskRows, awayRows] = await Promise.all([
    db
      .select()
      .from(meetings)
      .where(and(eq(meetings.orgId, actor.orgId), isNull(meetings.deletedAt), meetingVisibleTo(deps, actor), gte(meetings.startsAt, win.fromDate), lte(meetings.startsAt, win.toDate)))
      .orderBy(asc(meetings.startsAt))
      .limit(200),
    projectIds.length
      ? db
          .select({ id: tasks.id, number: tasks.number, title: tasks.title, status: tasks.status, priority: tasks.priority, dueAt: tasks.dueAt, projectId: tasks.projectId })
          .from(tasks)
          .where(and(eq(tasks.orgId, actor.orgId), inIds(tasks.projectId, projectIds), isNull(tasks.deletedAt), isNull(tasks.triageState), gte(tasks.dueAt, win.fromDate), lte(tasks.dueAt, win.toDate)))
          .orderBy(asc(tasks.dueAt))
          .limit(300)
      : Promise.resolve([]),
    memberIds.size
      ? safeQuery(
          () =>
            db.all<{ id: string; user_id: string; start_date: string; end_date: string; note: string; kind: string; status: string }>(
              sql`select id, user_id, start_date, end_date, note, kind, status from staff_away
                  where org_id = ${actor.orgId} and end_date >= ${win.fromYmd} and start_date <= ${win.toYmd} and status != 'rejected'
                  order by start_date limit 300`,
            ),
          [] as { id: string; user_id: string; start_date: string; end_date: string; note: string; kind: string; status: string }[],
        )
      : Promise.resolve([] as { id: string; user_id: string; start_date: string; end_date: string; note: string; kind: string; status: string }[]),
  ]);

  const isLead = canManageSpace(
    actor.role,
    actor.userId,
    { id: unit.id, orgId: unit.orgId, kind: unit.kind, name: unit.name, slug: unit.slug, description: unit.description, parentId: unit.parentId, leadUserId: unit.leadUserId, lead: null, color: unit.color, memberIds: [], memberCount: 0, createdAt: "", updatedAt: "" },
    unitMembers.some((m) => m.userId === actor.userId && m.role === "lead"),
  );
  const nameMap = new Map(unitMembers.map((m) => [m.userId, m.name || m.email || "Member"]));

  const unitMeetings = meetingRows
    .filter((m) => (m.channelId && channelIds.has(m.channelId)) || (m.createdById && memberIds.has(m.createdById)))
    .map((m) => ({
      id: m.id,
      title: m.title,
      startsAt: m.startsAt.toISOString(),
      endsAt: new Date(m.startsAt.getTime() + m.durationMin * 60_000).toISOString(),
      status: m.status,
      channelId: m.channelId ?? null,
    }));

  const unitTasks = taskRows.map((t) => {
    const p = projectMap.get(t.projectId);
    return {
      id: t.id,
      ref: p ? `${p.key}-${t.number}` : t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      dueAt: t.dueAt ? t.dueAt.toISOString() : null,
      projectId: t.projectId,
      projectName: p?.name ?? "",
      projectColor: p?.color ?? "#8a8f98",
    };
  });

  const unitAway = awayRows
    .filter((a) => memberIds.has(a.user_id) && (a.status === "approved" || isLead || a.user_id === actor.userId))
    .map((a) => ({
      id: a.id,
      userId: a.user_id,
      userName: nameMap.get(a.user_id) ?? "Teammate",
      startDate: a.start_date,
      endDate: a.end_date,
      kind: a.kind || "annual",
      status: a.status || "approved",
      note: a.note,
    }));

  return {
    unit: { id: unit.id, name: unit.name, slug: unit.slug },
    window: { from: win.fromYmd, to: win.toYmd },
    meetings: unitMeetings,
    tasks: unitTasks,
    away: unitAway,
  };
}

function icsDateTime(isoStr: string) {
  return isoStr.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function escapeIcs(s: string) {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

export async function teamCalendarIcs(deps: Deps, actor: SuiteActor, unitId: string, q: { from?: string; to?: string } = {}) {
  const cal = await getTeamCalendar(deps, actor, unitId, q);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Multies//Team Space Calendar//EN",
    `X-WR-CALNAME:${escapeIcs(cal.unit.name)}`,
  ];
  for (const m of cal.meetings) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:mtg-${m.id}@multies.si`,
      `DTSTART:${icsDateTime(m.startsAt)}`,
      `DTEND:${icsDateTime(m.endsAt)}`,
      `SUMMARY:${escapeIcs(m.title)}`,
      "END:VEVENT",
    );
  }
  for (const a of cal.away) {
    if (a.status !== "approved") continue;
    const endNext = new Date(`${a.endDate}T00:00:00Z`);
    endNext.setUTCDate(endNext.getUTCDate() + 1);
    lines.push(
      "BEGIN:VEVENT",
      `UID:away-${a.id}@multies.si`,
      `DTSTART;VALUE=DATE:${a.startDate.replace(/-/g, "")}`,
      `DTEND;VALUE=DATE:${endNext.toISOString().slice(0, 10).replace(/-/g, "")}`,
      `SUMMARY:${escapeIcs(`${a.userName} away (${a.kind})`)}`,
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}

export async function getCompanyLobby(deps: Deps, actor: SuiteActor) {
  const db = deps.db;
  const orgId = actor.orgId;
  const viewer = isKey(actor) ? null : actor.userId;
  const mine = viewer
    ? (await db.select({ id: chatMembers.channelId }).from(chatMembers).where(and(eq(chatMembers.userId, viewer), eq(chatMembers.orgId, orgId)))).map((r) => r.id)
    : [];
  const visible = and(
    eq(chatChannels.kind, "channel"),
    isNull(chatChannels.deletedAt),
    or(eq(chatChannels.isPrivate, false), mine.length ? inIds(chatChannels.id, mine) : sql`0`),
  );

  const today = deps.now().toISOString().slice(0, 10);
  const [annRows, spaces, rooms, upcomingMeetings, awayTodayRows] = await Promise.all([
    db
      .select({
        id: chatMessages.id,
        body: chatMessages.body,
        authorName: chatMessages.authorName,
        createdAt: chatMessages.createdAt,
        channelId: chatChannels.id,
        channelName: chatChannels.name,
        channelUnitId: chatChannels.unitId,
      })
      .from(chatAnnouncements)
      .innerJoin(chatMessages, eq(chatMessages.id, chatAnnouncements.messageId))
      .innerJoin(chatChannels, eq(chatChannels.id, chatAnnouncements.channelId))
      .where(and(eq(chatAnnouncements.orgId, orgId), isNull(chatMessages.deletedAt), visible))
      .orderBy(desc(chatAnnouncements.createdAt))
      .limit(25),
    listTeamSpaces(deps, actor),
    listMeetingRooms(deps, orgId),
    safeQuery(() => listMeetings(deps, actor, { upcoming: true, limit: 8 }), []),
    safeQuery(
      () =>
        db.all<{ id: string; user_id: string; name: string | null; email: string; start_date: string; end_date: string; kind: string }>(
          sql`select a.id, a.user_id, u.name, u.email, a.start_date, a.end_date, a.kind
              from staff_away a join users u on u.id = a.user_id
              where a.org_id = ${orgId} and a.status = 'approved' and a.start_date <= ${today} and a.end_date >= ${today}
              order by u.name limit 30`,
        ),
      [],
    ),
  ]);

  const seenSet = viewer && annRows.length
    ? new Set(
        (await db
          .select({ messageId: chatAnnouncementReads.messageId })
          .from(chatAnnouncementReads)
          .where(and(eq(chatAnnouncementReads.userId, viewer), inIds(chatAnnouncementReads.messageId, annRows.map((r) => r.id))))).map((r) => r.messageId),
      )
    : new Set<string>();

  return {
    announcements: annRows.map((a) => ({
      id: a.id,
      body: a.body,
      authorName: a.authorName,
      createdAt: a.createdAt.toISOString(),
      channelId: a.channelId,
      channelName: a.channelName,
      unitId: a.channelUnitId ?? null,
      seenByMe: seenSet.has(a.id),
    })),
    spaces,
    rooms: rooms.filter((r) => r.active),
    upcomingMeetings: upcomingMeetings.slice(0, 5),
    awayToday: awayTodayRows.map((a) => ({
      id: a.id,
      userId: a.user_id,
      name: a.name || a.email || "Teammate",
      startDate: a.start_date,
      endDate: a.end_date,
      kind: a.kind || "annual",
    })),
    videoEnabled: meetingsEnabled(deps),
    canPostAnnouncement: isWorkspaceAdminRole(actor.role) || actor.role === "team_lead",
  };
}

export async function postLobbyAnnouncement(
  deps: Deps,
  actor: SuiteActor,
  input: { body: string; channelId?: string },
) {
  if (isKey(actor) || !actor.userId) {
    throw forbidden("Only signed-in members can post announcements.");
  }
  if (!isWorkspaceAdminRole(actor.role) && actor.role !== "team_lead") {
    throw forbidden("Only workspace admins or team leads can post lobby announcements.");
  }
  const body = input.body.trim();
  if (!body) throw badRequest("Write an announcement first.");

  const db = deps.db;
  let channelId = input.channelId?.trim() || "";
  let channelName = "announcements";
  if (channelId) {
    const ch = await db
      .select({ id: chatChannels.id, name: chatChannels.name, archived: chatChannels.archived })
      .from(chatChannels)
      .where(and(eq(chatChannels.orgId, actor.orgId), eq(chatChannels.id, channelId), eq(chatChannels.kind, "channel"), isNull(chatChannels.deletedAt)))
      .get();
    if (!ch) throw notFound("Channel");
    if (ch.archived) throw new HttpError(409, "archived", "This channel is archived.");
    channelName = ch.name;
  } else {
    const existing = await db
      .select({ id: chatChannels.id, name: chatChannels.name })
      .from(chatChannels)
      .where(and(eq(chatChannels.orgId, actor.orgId), eq(chatChannels.kind, "channel"), eq(chatChannels.name, "announcements"), isNull(chatChannels.deletedAt)))
      .get();
    if (existing) {
      channelId = existing.id;
      channelName = existing.name;
    } else {
      const now = deps.now();
      channelId = sortableId("chn", now.getTime());
      await db
        .insert(chatChannels)
        .values({
          id: channelId,
          orgId: actor.orgId,
          kind: "channel",
          name: "announcements",
          topic: "Company announcements",
          isPrivate: false,
          createdByType: "member",
          createdById: actor.userId,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
  }

  const m = await postMessage(deps, actor, channelId, { body });
  await db
    .insert(chatAnnouncements)
    .values({ messageId: m.id, orgId: actor.orgId, channelId, postedBy: actor.userId, createdAt: deps.now() })
    .onConflictDoNothing();
  await db
    .insert(chatAnnouncementReads)
    .values({ messageId: m.id, userId: actor.userId, orgId: actor.orgId, readAt: deps.now() })
    .onConflictDoNothing();
  try {
    await pinMessage(deps, actor, m.id, true);
  } catch {
    // channel at pin capacity still gets the announcement
  }

  return {
    announcement: {
      id: m.id,
      body: m.body,
      authorName: m.author.name,
      createdAt: m.createdAt,
      channelId,
      channelName,
      seenByMe: true,
    },
  };
}
