import { and, desc, eq, isNull } from "drizzle-orm";
import type { AuthContext, Deps } from "../context";
import { mailboxAccess, members, organizations, orgScimMappings, orgScimTokens, orgUnitMembers, orgUnits, sessions, users } from "../db/schema";
import { newId, randomToken, sha256Hex } from "../lib/crypto";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { requirePerson } from "../lib/actor-kind";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { assertPlanFeature, effectivePlanId } from "./plans";
import { endPersonalMail } from "./team";
import { syncUnitChannelMembers } from "./team-spaces";
import { closeUserSockets } from "../realtime/publish";
import { planHasFeature } from "@/shared/plan-features";
import type { ScimMappingView, ScimTokenView } from "@/shared/admin-compliance";
import { hasWorkspacePermission } from "@/shared/roles";

type ScimActor = Pick<AuthContext, "orgId" | "userId" | "email" | "role">;

async function assertScimAdmin(deps: Deps, auth: ScimActor) {
  if (!hasWorkspacePermission(auth.role, "security.sso.manage")) {
    throw forbidden("Only the workspace owner or a security admin can manage SCIM tokens.");
  }
  await assertPlanFeature(deps.db, auth.orgId, "scim");
}

export async function listScimTokens(deps: Deps, auth: ScimActor): Promise<ScimTokenView[]> {
  await assertScimAdmin(deps, auth);
  const rows = await deps.db
    .select()
    .from(orgScimTokens)
    .where(eq(orgScimTokens.orgId, auth.orgId))
    .orderBy(desc(orgScimTokens.createdAt))
    .limit(50);

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    tokenPrefix: r.tokenPrefix,
    lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt).toISOString() : null,
    expiresAt: r.expiresAt ? new Date(r.expiresAt).toISOString() : null,
    revokedAt: r.revokedAt ? new Date(r.revokedAt).toISOString() : null,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

export async function createScimToken(
  deps: Deps,
  auth: ScimActor,
  nameInput: string,
  expiresInDays?: number | null,
  ip?: string | null,
): Promise<{ token: ScimTokenView; secret: string }> {
  requirePerson(auth, "Creating a SCIM provisioning token");
  await assertScimAdmin(deps, auth);
  const name = nameInput.trim();
  if (!name) throw badRequest("Give the SCIM token a name.");

  const secret = `scim_${randomToken(32)}`;
  const tokenHash = await sha256Hex(secret);
  const tokenPrefix = secret.slice(0, 12);
  const nowMs = deps.now().getTime();
  const expiresAt = expiresInDays && expiresInDays > 0 ? nowMs + expiresInDays * 86_400_000 : null;
  const id = newId("sct");

  await deps.db.insert(orgScimTokens).values({
    id,
    orgId: auth.orgId,
    name: name.slice(0, 80),
    tokenPrefix,
    tokenHash,
    expiresAt,
    createdBy: auth.userId,
    createdAt: nowMs,
  });

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "scim.token_created",
    targetType: "scim_token",
    targetId: id,
    metadata: { name, tokenPrefix },
    ip,
  });

  return {
    secret,
    token: {
      id,
      name: name.slice(0, 80),
      tokenPrefix,
      lastUsedAt: null,
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      revokedAt: null,
      createdAt: new Date(nowMs).toISOString(),
    },
  };
}

export async function revokeScimToken(deps: Deps, auth: ScimActor, id: string, ip?: string | null) {
  requirePerson(auth, "Revoking a SCIM token");
  await assertScimAdmin(deps, auth);
  const row = await deps.db
    .select()
    .from(orgScimTokens)
    .where(and(eq(orgScimTokens.id, id), eq(orgScimTokens.orgId, auth.orgId)))
    .get();
  if (!row) throw notFound("SCIM token");
  if (!row.revokedAt) {
    await deps.db.update(orgScimTokens).set({ revokedAt: deps.now().getTime() }).where(eq(orgScimTokens.id, id));
    await audit(deps.db, {
      orgId: auth.orgId,
      actorUserId: auth.userId,
      actorEmail: auth.email,
      action: "scim.token_revoked",
      targetType: "scim_token",
      targetId: id,
      metadata: { name: row.name, tokenPrefix: row.tokenPrefix },
      ip,
    });
  }
  return { ok: true };
}

export async function listScimMappings(deps: Deps, auth: ScimActor): Promise<ScimMappingView[]> {
  await assertScimAdmin(deps, auth);
  const rows = await deps.db
    .select()
    .from(orgScimMappings)
    .where(eq(orgScimMappings.orgId, auth.orgId))
    .orderBy(desc(orgScimMappings.syncedAt))
    .limit(200);
  return rows.map((r) => ({
    resourceType: r.resourceType,
    externalId: r.externalId,
    internalId: r.internalId,
    active: !!r.active,
    syncedAt: new Date(r.syncedAt).toISOString(),
  }));
}

export interface ScimAuthContext {
  orgId: string;
  tokenId: string;
}

export async function authenticateScimToken(deps: Deps, authHeader: string | undefined): Promise<ScimAuthContext | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const secret = authHeader.slice(7).trim();
  if (!secret.startsWith("scim_")) return null;
  const hash = await sha256Hex(secret);
  const tok = await deps.db
    .select()
    .from(orgScimTokens)
    .where(and(eq(orgScimTokens.tokenHash, hash), isNull(orgScimTokens.revokedAt)))
    .get();
  if (!tok) return null;
  const nowMs = deps.now().getTime();
  if (tok.expiresAt && tok.expiresAt < nowMs) return null;

  const org = await deps.db
    .select({ plan: organizations.plan, compPlan: organizations.compPlan })
    .from(organizations)
    .where(eq(organizations.id, tok.orgId))
    .get();
  if (!org || !planHasFeature(effectivePlanId(org), "scim")) return null;

  await deps.db.update(orgScimTokens).set({ lastUsedAt: nowMs }).where(eq(orgScimTokens.id, tok.id)).catch(() => undefined);
  return { orgId: tok.orgId, tokenId: tok.id };
}

export function formatScimUser(
  u: { userId: string; email: string; name: string; title: string | null; disabledAt: Date | null },
  externalId: string | null,
) {
  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
    id: u.userId,
    ...(externalId ? { externalId } : {}),
    userName: u.email,
    displayName: u.name,
    name: { formatted: u.name },
    title: u.title ?? undefined,
    active: !u.disabledAt,
    emails: [{ value: u.email, primary: true, type: "work" }],
    meta: { resourceType: "User", location: `/api/scim/v2/Users/${u.userId}` },
  };
}

export async function scimListUsers(deps: Deps, orgId: string, filter?: string) {
  const rows = await deps.db
    .select({
      userId: members.userId,
      email: users.email,
      name: users.name,
      title: members.title,
      disabledAt: members.disabledAt,
    })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, orgId), eq(members.kind, "human")));

  const maps = await deps.db
    .select()
    .from(orgScimMappings)
    .where(and(eq(orgScimMappings.orgId, orgId), eq(orgScimMappings.resourceType, "user")));
  const extByInternal = new Map(maps.map((m) => [m.internalId, m.externalId]));

  let filtered = rows;
  if (filter) {
    const userEq = /userName\s+eq\s+"([^"]+)"/i.exec(filter);
    const extEq = /externalId\s+eq\s+"([^"]+)"/i.exec(filter);
    if (userEq) {
      const target = userEq[1]!.toLowerCase();
      filtered = rows.filter((r) => r.email.toLowerCase() === target);
    } else if (extEq) {
      const target = extEq[1]!;
      filtered = rows.filter((r) => extByInternal.get(r.userId) === target);
    }
  }

  return {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
    totalResults: filtered.length,
    startIndex: 1,
    itemsPerPage: filtered.length,
    Resources: filtered.map((r) => formatScimUser(r, extByInternal.get(r.userId) ?? null)),
  };
}

export async function scimGetUser(deps: Deps, orgId: string, userId: string) {
  const row = await deps.db
    .select({
      userId: members.userId,
      email: users.email,
      name: users.name,
      title: members.title,
      disabledAt: members.disabledAt,
    })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, orgId), eq(members.userId, userId), eq(members.kind, "human")))
    .get();
  if (!row) return null;
  const mapRow = await deps.db
    .select({ externalId: orgScimMappings.externalId })
    .from(orgScimMappings)
    .where(and(eq(orgScimMappings.orgId, orgId), eq(orgScimMappings.resourceType, "user"), eq(orgScimMappings.internalId, userId)))
    .get();
  return formatScimUser(row, mapRow?.externalId ?? null);
}

export interface ScimUserPayload {
  userName?: string;
  externalId?: string;
  displayName?: string;
  name?: { formatted?: string; givenName?: string; familyName?: string };
  title?: string;
  active?: boolean;
  emails?: { value: string }[];
}

function resolveScimName(body: ScimUserPayload, fallbackEmail: string): string {
  const full =
    body.displayName?.trim() ||
    body.name?.formatted?.trim() ||
    [body.name?.givenName, body.name?.familyName].filter(Boolean).join(" ").trim();
  return (full || fallbackEmail.split("@")[0]!).slice(0, 100);
}

export async function scimCreateUser(deps: Deps, orgId: string, body: ScimUserPayload, ip?: string | null) {
  const email = (body.userName || body.emails?.[0]?.value || "").trim().toLowerCase();
  if (!email || !email.includes("@")) throw badRequest("SCIM User requires userName (email address).");
  const displayName = resolveScimName(body, email);
  const now = deps.now();

  let user = await deps.db.select().from(users).where(eq(users.email, email)).get();
  if (!user) {
    const uid = newId("usr");
    await deps.db.insert(users).values({
      id: uid,
      email,
      name: displayName,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    user = (await deps.db.select().from(users).where(eq(users.id, uid)).get())!;
  }

  const member = await deps.db
    .select()
    .from(members)
    .where(and(eq(members.organizationId, orgId), eq(members.userId, user.id)))
    .get();
  const active = body.active !== false;
  if (!member) {
    const mid = newId("mem");
    await deps.db.insert(members).values({
      id: mid,
      organizationId: orgId,
      userId: user.id,
      role: "member",
      kind: "human",
      title: body.title?.trim().slice(0, 80) || null,
      disabledAt: active ? null : now,
      createdAt: now,
    });
  } else if (member.role !== "owner") {
    await deps.db
      .update(members)
      .set({
        ...(body.title !== undefined ? { title: body.title?.trim().slice(0, 80) || null } : {}),
        disabledAt: active ? null : now,
      })
      .where(eq(members.id, member.id));
    // Mnet: a disabled member's devices leave the workspace network now (never throws).
    if (!active) await (await import("./mnet-control")).endMnetEnrollments(deps, { userId: user.id, workspaceId: orgId }, "member_disabled");
  }

  const extId = body.externalId?.trim() || user.id;
  await deps.db
    .insert(orgScimMappings)
    .values({
      orgId,
      resourceType: "user",
      externalId: extId,
      internalId: user.id,
      active,
      syncedAt: now.getTime(),
    })
    .onConflictDoUpdate({
      target: [orgScimMappings.orgId, orgScimMappings.resourceType, orgScimMappings.externalId],
      set: { internalId: user.id, active, syncedAt: now.getTime() },
    });

  await audit(deps.db, {
    orgId,
    action: "scim.user_provisioned",
    targetType: "user",
    targetId: user.id,
    metadata: { email, externalId: extId, active },
    ip,
  });

  return scimGetUser(deps, orgId, user.id);
}

export async function scimPatchUser(
  deps: Deps,
  orgId: string,
  userId: string,
  patch: { active?: boolean; displayName?: string; name?: { formatted?: string }; title?: string; Operations?: { op: string; path?: string; value?: unknown }[] },
  ip?: string | null,
) {
  const member = await deps.db
    .select({ id: members.id, role: members.role, userId: members.userId })
    .from(members)
    .where(and(eq(members.organizationId, orgId), eq(members.userId, userId), eq(members.kind, "human")))
    .get();
  if (!member) return null;

  let active: boolean | undefined = patch.active;
  let nextName: string | undefined = patch.displayName ?? patch.name?.formatted;
  let nextTitle: string | undefined = patch.title;

  for (const op of patch.Operations ?? []) {
    const p = (op.path ?? "").toLowerCase();
    if (p === "active" && typeof op.value === "boolean") active = op.value;
    else if (p === "displayname" && typeof op.value === "string") nextName = op.value;
    else if (p === "title" && typeof op.value === "string") nextTitle = op.value;
    else if (!p && op.value && typeof op.value === "object") {
      const val = op.value as Record<string, unknown>;
      if (typeof val.active === "boolean") active = val.active;
      if (typeof val.displayName === "string") nextName = val.displayName;
      if (typeof val.title === "string") nextTitle = val.title;
    }
  }

  const now = deps.now();
  if (nextName?.trim()) {
    await deps.db.update(users).set({ name: nextName.trim().slice(0, 100), updatedAt: now }).where(eq(users.id, userId));
  }
  if (nextTitle !== undefined || active !== undefined) {
    if (active === false && member.role === "owner") {
      throw conflict("The workspace owner cannot be deactivated via SCIM.");
    }
    await deps.db
      .update(members)
      .set({
        ...(nextTitle !== undefined ? { title: nextTitle.trim().slice(0, 80) || null } : {}),
        ...(active !== undefined ? { disabledAt: active ? null : now } : {}),
      })
      .where(eq(members.id, member.id));
  }

  if (active === false) {
    await deps.db.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.activeOrganizationId, orgId), isNull(sessions.impersonatedBy)));
    await closeUserSockets(deps, userId, [orgId]).catch(() => undefined);
    await (await import("./mnet-control")).endMnetEnrollments(deps, { userId, workspaceId: orgId }, "member_disabled");
    await deps.db
      .update(orgScimMappings)
      .set({ active: false, syncedAt: now.getTime() })
      .where(and(eq(orgScimMappings.orgId, orgId), eq(orgScimMappings.resourceType, "user"), eq(orgScimMappings.internalId, userId)));
  } else if (active === true) {
    await deps.db
      .update(orgScimMappings)
      .set({ active: true, syncedAt: now.getTime() })
      .where(and(eq(orgScimMappings.orgId, orgId), eq(orgScimMappings.resourceType, "user"), eq(orgScimMappings.internalId, userId)));
  }

  await audit(deps.db, {
    orgId,
    action: active === false ? "scim.user_deactivated" : "scim.user_updated",
    targetType: "user",
    targetId: userId,
    metadata: { active, title: nextTitle },
    ip,
  });

  return scimGetUser(deps, orgId, userId);
}

export async function scimDeleteUser(deps: Deps, orgId: string, userId: string, ip?: string | null) {
  const member = await deps.db
    .select({ id: members.id, role: members.role })
    .from(members)
    .where(and(eq(members.organizationId, orgId), eq(members.userId, userId)))
    .get();
  if (!member) return false;
  if (member.role === "owner") throw conflict("The workspace owner cannot be removed via SCIM.");

  await deps.db.delete(orgUnitMembers).where(and(eq(orgUnitMembers.orgId, orgId), eq(orgUnitMembers.userId, userId)));
  await deps.db.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.activeOrganizationId, orgId), isNull(sessions.impersonatedBy)));
  await deps.db.delete(members).where(and(eq(members.id, member.id), eq(members.organizationId, orgId)));
  await deps.db.delete(mailboxAccess).where(and(eq(mailboxAccess.orgId, orgId), eq(mailboxAccess.userId, userId)));
  await endPersonalMail(deps, orgId, userId, { userId: null, email: null });
  await deps.db
    .delete(orgScimMappings)
    .where(and(eq(orgScimMappings.orgId, orgId), eq(orgScimMappings.resourceType, "user"), eq(orgScimMappings.internalId, userId)));
  await closeUserSockets(deps, userId, [orgId]).catch(() => undefined);
  await (await import("./suite/calls")).disconnectFromCalls(deps, orgId, `member-${userId}`).catch((err: unknown) => deps.reportError?.(err, { where: "scim_delete.calls" }));
  await (await import("./mnet-control")).endMnetEnrollments(deps, { userId, workspaceId: orgId }, "member_removed");

  await audit(deps.db, {
    orgId,
    action: "scim.user_deleted",
    targetType: "user",
    targetId: userId,
    ip,
  });
  return true;
}

function slugifyUnit(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "group";
}

async function formatScimGroup(deps: Deps, orgId: string, unit: typeof orgUnits.$inferSelect, extId: string | null) {
  const memRows = await deps.db
    .select({ userId: orgUnitMembers.userId, email: users.email, name: users.name })
    .from(orgUnitMembers)
    .innerJoin(users, eq(users.id, orgUnitMembers.userId))
    .where(and(eq(orgUnitMembers.orgId, orgId), eq(orgUnitMembers.unitId, unit.id)));

  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
    id: unit.id,
    ...(extId ? { externalId: extId } : {}),
    displayName: unit.name,
    members: memRows.map((m) => ({ value: m.userId, display: m.name || m.email })),
    meta: { resourceType: "Group", location: `/api/scim/v2/Groups/${unit.id}` },
  };
}

export async function scimListGroups(deps: Deps, orgId: string) {
  const [units, maps] = await Promise.all([
    deps.db.select().from(orgUnits).where(eq(orgUnits.orgId, orgId)),
    deps.db.select().from(orgScimMappings).where(and(eq(orgScimMappings.orgId, orgId), eq(orgScimMappings.resourceType, "group"))),
  ]);
  const extMap = new Map(maps.map((m) => [m.internalId, m.externalId]));
  const resources = await Promise.all(units.map((u) => formatScimGroup(deps, orgId, u, extMap.get(u.id) ?? null)));
  return {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
    totalResults: resources.length,
    startIndex: 1,
    itemsPerPage: resources.length,
    Resources: resources,
  };
}

export async function scimGetGroup(deps: Deps, orgId: string, groupId: string) {
  const unit = await deps.db.select().from(orgUnits).where(and(eq(orgUnits.id, groupId), eq(orgUnits.orgId, orgId))).get();
  if (!unit) return null;
  const mapRow = await deps.db
    .select({ externalId: orgScimMappings.externalId })
    .from(orgScimMappings)
    .where(and(eq(orgScimMappings.orgId, orgId), eq(orgScimMappings.resourceType, "group"), eq(orgScimMappings.internalId, unit.id)))
    .get();
  return formatScimGroup(deps, orgId, unit, mapRow?.externalId ?? null);
}

export async function scimCreateGroup(
  deps: Deps,
  orgId: string,
  body: { displayName?: string; externalId?: string; members?: { value?: string }[] },
  ip?: string | null,
) {
  const name = body.displayName?.trim();
  if (!name) throw badRequest("SCIM Group requires displayName.");
  const unitId = newId("unit");
  const slug = `${slugifyUnit(name)}-${unitId.slice(-4)}`;
  const now = deps.now();

  await deps.db.insert(orgUnits).values({
    id: unitId,
    orgId,
    kind: "group",
    name: name.slice(0, 80),
    slug,
    description: "Provisioned via SCIM",
    createdAt: now,
    updatedAt: now,
  });

  const memberIds = [...new Set((body.members ?? []).map((m) => m.value?.trim()).filter((v): v is string => !!v))];
  if (memberIds.length) {
    const valid = await deps.db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, orgId), inIds(members.userId, memberIds)));
    for (const v of valid) {
      await deps.db
        .insert(orgUnitMembers)
        .values({ orgId, unitId, userId: v.userId, role: "member", joinedAt: now })
        .onConflictDoNothing();
      await syncUnitChannelMembers(deps.db, orgId, unitId, v.userId, "add").catch(() => undefined);
    }
  }

  const extId = body.externalId?.trim() || unitId;
  await deps.db
    .insert(orgScimMappings)
    .values({
      orgId,
      resourceType: "group",
      externalId: extId,
      internalId: unitId,
      active: true,
      syncedAt: now.getTime(),
    })
    .onConflictDoUpdate({
      target: [orgScimMappings.orgId, orgScimMappings.resourceType, orgScimMappings.externalId],
      set: { internalId: unitId, active: true, syncedAt: now.getTime() },
    });

  await audit(deps.db, {
    orgId,
    action: "scim.group_provisioned",
    targetType: "org_unit",
    targetId: unitId,
    metadata: { displayName: name, externalId: extId, memberCount: memberIds.length },
    ip,
  });

  return scimGetGroup(deps, orgId, unitId);
}

export async function scimPatchGroup(
  deps: Deps,
  orgId: string,
  groupId: string,
  patch: { displayName?: string; Operations?: { op: string; path?: string; value?: unknown }[] },
  ip?: string | null,
) {
  const unit = await deps.db.select().from(orgUnits).where(and(eq(orgUnits.id, groupId), eq(orgUnits.orgId, orgId))).get();
  if (!unit) return null;
  const now = deps.now();

  if (patch.displayName?.trim()) {
    await deps.db
      .update(orgUnits)
      .set({ name: patch.displayName.trim().slice(0, 80), updatedAt: now })
      .where(eq(orgUnits.id, groupId));
  }

  for (const op of patch.Operations ?? []) {
    const kind = (op.op ?? "").toLowerCase();
    const p = (op.path ?? "").toLowerCase();
    if (p === "displayname" && typeof op.value === "string" && op.value.trim()) {
      await deps.db
        .update(orgUnits)
        .set({ name: op.value.trim().slice(0, 80), updatedAt: now })
        .where(eq(orgUnits.id, groupId));
      continue;
    }
    if (p.startsWith("members")) {
      const list = Array.isArray(op.value)
        ? op.value.map((x) => (typeof x === "object" && x ? String((x as { value?: unknown }).value ?? "") : "")).filter(Boolean)
        : [];
      if (kind === "replace") {
        await deps.db.delete(orgUnitMembers).where(and(eq(orgUnitMembers.orgId, orgId), eq(orgUnitMembers.unitId, groupId)));
      }
      if ((kind === "add" || kind === "replace") && list.length) {
        const valid = await deps.db
          .select({ userId: members.userId })
          .from(members)
          .where(and(eq(members.organizationId, orgId), inIds(members.userId, list)));
        for (const v of valid) {
          await deps.db
            .insert(orgUnitMembers)
            .values({ orgId, unitId: groupId, userId: v.userId, role: "member", joinedAt: now })
            .onConflictDoNothing();
          await syncUnitChannelMembers(deps.db, orgId, groupId, v.userId, "add").catch(() => undefined);
        }
      } else if (kind === "remove" && list.length) {
        await deps.db
          .delete(orgUnitMembers)
          .where(and(eq(orgUnitMembers.orgId, orgId), eq(orgUnitMembers.unitId, groupId), inIds(orgUnitMembers.userId, list)));
        for (const uid of list) await syncUnitChannelMembers(deps.db, orgId, groupId, uid, "remove").catch(() => undefined);
      } else if (kind === "remove" && !list.length) {
        const idMatch = /value\s+eq\s+"([^"]+)"/i.exec(op.path ?? "");
        if (idMatch?.[1]) {
          await deps.db
            .delete(orgUnitMembers)
            .where(and(eq(orgUnitMembers.orgId, orgId), eq(orgUnitMembers.unitId, groupId), eq(orgUnitMembers.userId, idMatch[1])));
          await syncUnitChannelMembers(deps.db, orgId, groupId, idMatch[1], "remove").catch(() => undefined);
        }
      }
    }
  }

  await audit(deps.db, {
    orgId,
    action: "scim.group_updated",
    targetType: "org_unit",
    targetId: groupId,
    ip,
  });

  return scimGetGroup(deps, orgId, groupId);
}

export async function scimDeleteGroup(deps: Deps, orgId: string, groupId: string, ip?: string | null) {
  const deleted = await deps.db
    .delete(orgUnits)
    .where(and(eq(orgUnits.id, groupId), eq(orgUnits.orgId, orgId)))
    .returning({ id: orgUnits.id });
  if (!deleted.length) return false;
  await deps.db
    .delete(orgScimMappings)
    .where(and(eq(orgScimMappings.orgId, orgId), eq(orgScimMappings.resourceType, "group"), eq(orgScimMappings.internalId, groupId)));
  await audit(deps.db, {
    orgId,
    action: "scim.group_deleted",
    targetType: "org_unit",
    targetId: groupId,
    ip,
  });
  return true;
}
