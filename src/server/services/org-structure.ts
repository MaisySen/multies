/**
 * Wave J (MPLAT-5): formal company structure (departments, teams, groups), hierarchy,
 * unit leads, and scoped membership management for Workspace Admins and Team Leads.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import type { AuthContext } from "../context";
import type { DB } from "../db";
import { members, orgUnitMembers, orgUnits, users } from "../db/schema";
import { newId } from "../lib/crypto";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { syncUnitChannelMembers } from "./team-spaces";
import { hasWorkspacePermission, type WorkspaceRole } from "@/shared/roles";
import type { LicenceTier } from "@/shared/roles";

export const ORG_UNIT_KINDS = ["department", "team", "group"] as const;
export type OrgUnitKind = (typeof ORG_UNIT_KINDS)[number];
export type OrgUnitMemberRole = "lead" | "member";

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export interface OrgUnitView {
  id: string;
  orgId: string;
  kind: OrgUnitKind;
  name: string;
  slug: string;
  description: string;
  parentId: string | null;
  leadUserId: string | null;
  lead: { userId: string; name: string; email: string } | null;
  color: string | null;
  memberIds: string[];
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface OrgUnitMemberView {
  unitId: string;
  userId: string;
  name: string;
  email: string;
  workspaceRole: WorkspaceRole;
  unitRole: OrgUnitMemberRole;
  title: string | null;
  joinedAt: string;
}

export interface OrgChartPerson {
  userId: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  licenceTier: LicenceTier;
  title: string;
  team: string;
  managerUserId: string | null;
  location: string;
  skills: string[];
  unitIds: string[];
}

function slugifyUnit(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return base || "unit";
}

function cleanColor(raw: string | null | undefined): string | null {
  if (raw == null || raw === "") return null;
  const trimmed = raw.trim();
  if (!HEX_COLOR.test(trimmed)) throw badRequest("Choose a colour formatted as #rrggbb.");
  return trimmed;
}

async function assertHumanMember(db: DB, orgId: string, userId: string) {
  const row = await db
    .select({ userId: members.userId, kind: members.kind, name: users.name, email: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, orgId), eq(members.userId, userId)))
    .get();
  if (!row || row.kind !== "human") throw badRequest("Choose a human member of this workspace.");
  return row;
}

export function makesUnitLoop(
  units: { id: string; parentId: string | null }[],
  unitId: string,
  nextParentId: string | null,
): boolean {
  if (!nextParentId) return false;
  if (nextParentId === unitId) return true;
  const byId = new Map(units.map((u) => [u.id, u.parentId]));
  let cur: string | null | undefined = nextParentId;
  let guard = 0;
  while (cur && guard++ < 500) {
    if (cur === unitId) return true;
    cur = byId.get(cur) ?? null;
  }
  return false;
}

async function uniqueSlugFor(db: DB, orgId: string, desired: string, excludeId?: string): Promise<string> {
  const clean = slugifyUnit(desired);
  const existing = await db
    .select({ id: orgUnits.id, slug: orgUnits.slug })
    .from(orgUnits)
    .where(eq(orgUnits.orgId, orgId));
  const used = new Set(existing.filter((u) => u.id !== excludeId).map((u) => u.slug));
  if (!used.has(clean)) return clean;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${clean.slice(0, 42)}-${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${clean.slice(0, 36)}-${newId("u").slice(-6)}`;
}

async function ensureLeadMembership(db: DB, orgId: string, unitId: string, leadUserId: string | null) {
  if (!leadUserId) return;
  const existing = await db
    .select({ role: orgUnitMembers.role })
    .from(orgUnitMembers)
    .where(and(eq(orgUnitMembers.unitId, unitId), eq(orgUnitMembers.userId, leadUserId)))
    .get();
  if (!existing) {
    await db.insert(orgUnitMembers).values({
      orgId,
      unitId,
      userId: leadUserId,
      role: "lead",
      joinedAt: new Date(),
    });
  } else if (existing.role !== "lead") {
    await db
      .update(orgUnitMembers)
      .set({ role: "lead" })
      .where(and(eq(orgUnitMembers.unitId, unitId), eq(orgUnitMembers.userId, leadUserId)));
  }
}

export async function listOrgUnits(db: DB, orgId: string): Promise<OrgUnitView[]> {
  const [rows, memberships] = await Promise.all([
    db
      .select()
      .from(orgUnits)
      .where(eq(orgUnits.orgId, orgId))
      .orderBy(asc(orgUnits.kind), asc(orgUnits.name)),
    db
      .select({ unitId: orgUnitMembers.unitId, userId: orgUnitMembers.userId })
      .from(orgUnitMembers)
      .where(eq(orgUnitMembers.orgId, orgId)),
  ]);
  const leadIds = [...new Set(rows.map((r) => r.leadUserId).filter((x): x is string => !!x))];
  const leads = leadIds.length
    ? await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inIds(users.id, leadIds))
    : [];
  const leadMap = new Map(leads.map((l) => [l.id, { userId: l.id, name: l.name, email: l.email }]));
  const membersByUnit = new Map<string, string[]>();
  for (const m of memberships) {
    const arr = membersByUnit.get(m.unitId) ?? [];
    arr.push(m.userId);
    membersByUnit.set(m.unitId, arr);
  }
  return rows.map((r) => {
    const memberIds = membersByUnit.get(r.id) ?? [];
    return {
      id: r.id,
      orgId: r.orgId,
      kind: r.kind,
      name: r.name,
      slug: r.slug,
      description: r.description,
      parentId: r.parentId,
      leadUserId: r.leadUserId,
      lead: r.leadUserId ? leadMap.get(r.leadUserId) ?? null : null,
      color: r.color,
      memberIds,
      memberCount: memberIds.length,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

export async function createOrgUnit(
  db: DB,
  auth: Pick<AuthContext, "orgId" | "userId" | "email" | "role">,
  input: {
    name: string;
    kind?: OrgUnitKind;
    slug?: string;
    description?: string;
    parentId?: string | null;
    leadUserId?: string | null;
    color?: string | null;
  },
  ip?: string,
): Promise<OrgUnitView> {
  if (!hasWorkspacePermission(auth.role, "org.units.manage")) {
    throw forbidden("Only workspace owners and admins can create departments, teams, or groups.");
  }
  const name = input.name.trim().slice(0, 80);
  if (!name) throw badRequest("Give this unit a name.");
  const kind: OrgUnitKind = input.kind ?? "team";
  const slug = input.slug ? slugifyUnit(input.slug) : await uniqueSlugFor(db, auth.orgId, name);
  if (input.slug) {
    const clash = await db
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(and(eq(orgUnits.orgId, auth.orgId), eq(orgUnits.slug, slug)))
      .get();
    if (clash) throw conflict(`Slug "${slug}" is already used in this workspace.`);
  }
  let parentId: string | null = input.parentId?.trim() || null;
  if (parentId) {
    const parent = await db
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(and(eq(orgUnits.orgId, auth.orgId), eq(orgUnits.id, parentId)))
      .get();
    if (!parent) throw badRequest("Parent unit was not found in this workspace.");
  } else {
    parentId = null;
  }
  const leadUserId = input.leadUserId?.trim() || null;
  if (leadUserId) await assertHumanMember(db, auth.orgId, leadUserId);
  const color = cleanColor(input.color);
  const description = (input.description ?? "").trim().slice(0, 300);
  const now = new Date();
  const id = newId("uni");
  await db.insert(orgUnits).values({
    id,
    orgId: auth.orgId,
    kind,
    name,
    slug,
    description,
    parentId,
    leadUserId,
    color,
    createdAt: now,
    updatedAt: now,
  });
  await ensureLeadMembership(db, auth.orgId, id, leadUserId);
  await audit(db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "org_unit.created",
    targetType: "org_unit",
    targetId: id,
    metadata: { kind, name, slug, parentId, leadUserId },
    ip,
  });
  return (await listOrgUnits(db, auth.orgId)).find((u) => u.id === id)!;
}

export async function updateOrgUnit(
  db: DB,
  auth: Pick<AuthContext, "orgId" | "userId" | "email" | "role">,
  unitId: string,
  input: {
    name?: string;
    kind?: OrgUnitKind;
    slug?: string;
    description?: string;
    parentId?: string | null;
    leadUserId?: string | null;
    color?: string | null;
  },
  ip?: string,
): Promise<OrgUnitView> {
  if (!hasWorkspacePermission(auth.role, "org.units.manage")) {
    throw forbidden("Only workspace owners and admins can update departments, teams, or groups.");
  }
  const all = await db.select().from(orgUnits).where(eq(orgUnits.orgId, auth.orgId));
  const cur = all.find((u) => u.id === unitId);
  if (!cur) throw notFound("Organization unit");

  const patch: Partial<typeof orgUnits.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) {
    const name = input.name.trim().slice(0, 80);
    if (!name) throw badRequest("Give this unit a name.");
    patch.name = name;
  }
  if (input.kind !== undefined) patch.kind = input.kind;
  if (input.description !== undefined) patch.description = input.description.trim().slice(0, 300);
  if (input.slug !== undefined) {
    const slug = slugifyUnit(input.slug);
    const clash = all.find((u) => u.id !== unitId && u.slug === slug);
    if (clash) throw conflict(`Slug "${slug}" is already used in this workspace.`);
    patch.slug = slug;
  }
  if (input.parentId !== undefined) {
    const parentId = input.parentId?.trim() || null;
    if (parentId) {
      if (!all.some((u) => u.id === parentId)) throw badRequest("Parent unit was not found in this workspace.");
      if (makesUnitLoop(all, unitId, parentId)) throw badRequest("A unit cannot be nested under itself or one of its children.");
    }
    patch.parentId = parentId;
  }
  let nextLead: string | null | undefined = undefined;
  if (input.leadUserId !== undefined) {
    nextLead = input.leadUserId?.trim() || null;
    if (nextLead) await assertHumanMember(db, auth.orgId, nextLead);
    patch.leadUserId = nextLead;
  }
  if (input.color !== undefined) patch.color = cleanColor(input.color);

  await db.update(orgUnits).set(patch).where(and(eq(orgUnits.id, unitId), eq(orgUnits.orgId, auth.orgId)));
  if (nextLead) await ensureLeadMembership(db, auth.orgId, unitId, nextLead);
  await audit(db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "org_unit.updated",
    targetType: "org_unit",
    targetId: unitId,
    metadata: { name: patch.name ?? cur.name, kind: patch.kind ?? cur.kind },
    ip,
  });
  return (await listOrgUnits(db, auth.orgId)).find((u) => u.id === unitId)!;
}

export async function deleteOrgUnit(
  db: DB,
  auth: Pick<AuthContext, "orgId" | "userId" | "email" | "role">,
  unitId: string,
  ip?: string,
): Promise<{ ok: true }> {
  if (!hasWorkspacePermission(auth.role, "org.units.manage")) {
    throw forbidden("Only workspace owners and admins can delete departments, teams, or groups.");
  }
  const cur = await db
    .select()
    .from(orgUnits)
    .where(and(eq(orgUnits.id, unitId), eq(orgUnits.orgId, auth.orgId)))
    .get();
  if (!cur) throw notFound("Organization unit");
  await db
    .update(orgUnits)
    .set({ parentId: cur.parentId ?? null, updatedAt: new Date() })
    .where(and(eq(orgUnits.orgId, auth.orgId), eq(orgUnits.parentId, unitId)));
  await db.delete(orgUnits).where(and(eq(orgUnits.id, unitId), eq(orgUnits.orgId, auth.orgId)));
  await audit(db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "org_unit.deleted",
    targetType: "org_unit",
    targetId: unitId,
    metadata: { name: cur.name, kind: cur.kind },
    ip,
  });
  return { ok: true };
}

async function assertCanManageUnitMembers(
  db: DB,
  auth: Pick<AuthContext, "orgId" | "userId" | "role">,
  unitId: string,
) {
  const unit = await db
    .select()
    .from(orgUnits)
    .where(and(eq(orgUnits.id, unitId), eq(orgUnits.orgId, auth.orgId)))
    .get();
  if (!unit) throw notFound("Organization unit");
  if (hasWorkspacePermission(auth.role, "org.units.manage")) return unit;
  if (auth.role === "team_lead") {
    if (unit.leadUserId === auth.userId) return unit;
    const row = await db
      .select({ role: orgUnitMembers.role })
      .from(orgUnitMembers)
      .where(and(eq(orgUnitMembers.unitId, unitId), eq(orgUnitMembers.userId, auth.userId)))
      .get();
    if (row?.role === "lead") return unit;
  }
  throw forbidden("Only workspace admins or the lead of this unit can manage its members.");
}

export async function listUnitMembers(db: DB, orgId: string, unitId: string): Promise<OrgUnitMemberView[]> {
  const unit = await db
    .select({ id: orgUnits.id })
    .from(orgUnits)
    .where(and(eq(orgUnits.id, unitId), eq(orgUnits.orgId, orgId)))
    .get();
  if (!unit) throw notFound("Organization unit");
  const rows = await db
    .select({
      unitId: orgUnitMembers.unitId,
      userId: users.id,
      name: users.name,
      email: users.email,
      workspaceRole: members.role,
      unitRole: orgUnitMembers.role,
      title: members.title,
      joinedAt: orgUnitMembers.joinedAt,
    })
    .from(orgUnitMembers)
    .innerJoin(users, eq(users.id, orgUnitMembers.userId))
    .innerJoin(members, and(eq(members.organizationId, orgUnitMembers.orgId), eq(members.userId, orgUnitMembers.userId)))
    .where(and(eq(orgUnitMembers.orgId, orgId), eq(orgUnitMembers.unitId, unitId)))
    .orderBy(asc(orgUnitMembers.role), asc(users.name));
  return rows.map((r) => ({
    ...r,
    workspaceRole: r.workspaceRole as WorkspaceRole,
    unitRole: r.unitRole as OrgUnitMemberRole,
    joinedAt: r.joinedAt.toISOString(),
  }));
}

export async function addUnitMember(
  db: DB,
  auth: Pick<AuthContext, "orgId" | "userId" | "email" | "role">,
  unitId: string,
  userId: string,
  role: OrgUnitMemberRole = "member",
  ip?: string,
): Promise<OrgUnitMemberView[]> {
  await assertCanManageUnitMembers(db, auth, unitId);
  await assertHumanMember(db, auth.orgId, userId);
  const now = new Date();
  await db
    .insert(orgUnitMembers)
    .values({ orgId: auth.orgId, unitId, userId, role, joinedAt: now })
    .onConflictDoUpdate({
      target: [orgUnitMembers.unitId, orgUnitMembers.userId],
      set: { role },
    });
  if (role === "lead") {
    await db
      .update(orgUnits)
      .set({ leadUserId: userId, updatedAt: now })
      .where(and(eq(orgUnits.id, unitId), eq(orgUnits.orgId, auth.orgId)));
  }
  await syncUnitChannelMembers(db, auth.orgId, unitId, userId, "add");
  await audit(db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "org_unit.member_added",
    targetType: "org_unit",
    targetId: unitId,
    metadata: { userId, role },
    ip,
  });
  return listUnitMembers(db, auth.orgId, unitId);
}

export async function removeUnitMember(
  db: DB,
  auth: Pick<AuthContext, "orgId" | "userId" | "email" | "role">,
  unitId: string,
  userId: string,
  ip?: string,
): Promise<OrgUnitMemberView[]> {
  const unit = await assertCanManageUnitMembers(db, auth, unitId);
  await db
    .delete(orgUnitMembers)
    .where(and(eq(orgUnitMembers.orgId, auth.orgId), eq(orgUnitMembers.unitId, unitId), eq(orgUnitMembers.userId, userId)));
  if (unit.leadUserId === userId) {
    await db
      .update(orgUnits)
      .set({ leadUserId: null, updatedAt: new Date() })
      .where(and(eq(orgUnits.id, unitId), eq(orgUnits.orgId, auth.orgId)));
  }
  await syncUnitChannelMembers(db, auth.orgId, unitId, userId, "remove");
  await audit(db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "org_unit.member_removed",
    targetType: "org_unit",
    targetId: unitId,
    metadata: { userId },
    ip,
  });
  return listUnitMembers(db, auth.orgId, unitId);
}

function parseSkills(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function getOrgChart(db: DB, orgId: string): Promise<{ units: OrgUnitView[]; people: OrgChartPerson[] }> {
  const [units, memberRows, profileRows, memberships] = await Promise.all([
    listOrgUnits(db, orgId),
    db
      .select({
        userId: members.userId,
        name: users.name,
        email: users.email,
        role: members.role,
        licenceTier: sql<string>`"members"."licence_tier"`,
        title: members.title,
      })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(and(eq(members.organizationId, orgId), eq(members.kind, "human")))
      .orderBy(sql`lower(${users.name})`, asc(users.email)),
    db.all<{ user_id: string; team: string | null; manager_user_id: string | null; location: string | null; skills: string | null }>(
      sql`select user_id, team, manager_user_id, location, skills from staff_profiles where org_id = ${orgId}`,
    ),
    db
      .select({ unitId: orgUnitMembers.unitId, userId: orgUnitMembers.userId })
      .from(orgUnitMembers)
      .where(eq(orgUnitMembers.orgId, orgId)),
  ]);
  const profilesByUser = new Map(profileRows.map((p) => [p.user_id, p]));
  const unitsByUser = new Map<string, string[]>();
  for (const m of memberships) {
    const arr = unitsByUser.get(m.userId) ?? [];
    arr.push(m.unitId);
    unitsByUser.set(m.userId, arr);
  }
  const people: OrgChartPerson[] = memberRows.map((r) => {
    const prof = profilesByUser.get(r.userId);
    return {
      userId: r.userId,
      name: r.name || r.email,
      email: r.email,
      role: r.role as WorkspaceRole,
      licenceTier: r.licenceTier as LicenceTier,
      title: r.title ?? "",
      team: prof?.team ?? "",
      managerUserId: prof?.manager_user_id ?? null,
      location: prof?.location ?? "",
      skills: parseSkills(prof?.skills),
      unitIds: unitsByUser.get(r.userId) ?? [],
    };
  });
  return { units, people };
}
