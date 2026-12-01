import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { AuthContext, Deps } from "../context";
import type { DB } from "../db";
import { members, orgSecurityPolicies, sessions, users } from "../db/schema";
import { passkeysDes1 } from "../db/schema-des1";
import { IsolateCache } from "../lib/isolate-cache";
import { badRequest, forbidden, notFound } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { assertPlanFeature } from "./plans";
import { closeUserSockets } from "../realtime/publish";
import { disconnectFromCalls } from "./suite/calls";
import {
  DEFAULT_WORKSPACE_SECURITY_POLICY,
  type GuestInvitePolicy,
  type MemberMfaSummary,
  type MfaScope,
  type WorkspaceSecurityPolicy,
  type WorkspaceSessionView,
} from "@/shared/admin-compliance";
import { hasWorkspacePermission, isPrivilegedRole, type WorkspaceRole } from "@/shared/roles";
import { listAuth0GuardHints } from "../auth/auth0-mfa";

type SecurityActor = Pick<AuthContext, "orgId" | "userId" | "email" | "role" | "sessionId">;

const policyCache = new IsolateCache<WorkspaceSecurityPolicy | null>(15_000);

export function forgetOrgSecurityPolicy(orgId?: string) {
  if (orgId) policyCache.delete(orgId);
  else policyCache.clear();
}

async function safeAll<T>(fn: () => T[] | PromiseLike<T[]>): Promise<T[]> {
  try {
    return await fn();
  } catch {
    return [];
  }
}

function normalizePolicy(orgId: string, row: typeof orgSecurityPolicies.$inferSelect | undefined): WorkspaceSecurityPolicy {
  if (!row) return { orgId, ...DEFAULT_WORKSPACE_SECURITY_POLICY };
  return {
    orgId,
    mfaScope: row.mfaScope,
    requirePasskey: !!row.requirePasskey,
    mfaGraceDays: row.mfaGraceDays,
    mfaEnforcedAt: row.mfaEnforcedAt ?? null,
    sessionMaxHours: row.sessionMaxHours,
    allowGuestInvites: row.allowGuestInvites,
    allowPublicShares: !!row.allowPublicShares,
    allowPersonalMailConnect: !!row.allowPersonalMailConnect,
    retentionDaysTasks: row.retentionDaysTasks ?? null,
    retentionDaysDocs: row.retentionDaysDocs ?? null,
    retentionDaysChat: row.retentionDaysChat ?? null,
    updatedBy: row.updatedBy ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}

/**
 * Cached security policy lookup that safely returns `null` when running against pre-0201 schemas.
 */
export async function getOrgSecurityPolicySafe(db: DB, orgId: string): Promise<WorkspaceSecurityPolicy | null> {
  const hit = policyCache.get(orgId);
  if (hit !== undefined) return hit;
  try {
    const row = await db.select().from(orgSecurityPolicies).where(eq(orgSecurityPolicies.orgId, orgId)).get();
    const out = normalizePolicy(orgId, row);
    policyCache.set(orgId, out);
    return out;
  } catch {
    return null;
  }
}

export async function getOrgSecurityPolicy(db: DB, orgId: string): Promise<WorkspaceSecurityPolicy> {
  const row = await db.select().from(orgSecurityPolicies).where(eq(orgSecurityPolicies.orgId, orgId)).get();
  const out = normalizePolicy(orgId, row);
  policyCache.set(orgId, out);
  return out;
}

export interface PolicyPatchInput {
  mfaScope?: MfaScope;
  requirePasskey?: boolean;
  mfaGraceDays?: number;
  sessionMaxHours?: number;
  allowGuestInvites?: GuestInvitePolicy;
  allowPublicShares?: boolean;
  allowPersonalMailConnect?: boolean;
  retentionDaysTasks?: number | null;
  retentionDaysDocs?: number | null;
  retentionDaysChat?: number | null;
}

function validateRetentionDays(v: number | null | undefined, label: string) {
  if (v === undefined || v === null) return;
  if (!Number.isInteger(v) || v < 7 || v > 3650) {
    throw badRequest(`${label} retention must be between 7 and 3650 days (or null to keep forever).`);
  }
}

export async function updateOrgSecurityPolicy(
  deps: Deps,
  auth: SecurityActor,
  patch: PolicyPatchInput,
  ip?: string | null,
): Promise<WorkspaceSecurityPolicy> {
  if (!hasWorkspacePermission(auth.role, "security.policies.manage")) {
    throw forbidden("Only workspace owners, admins, and security admins can update workspace policies.");
  }
  const current = await getOrgSecurityPolicy(deps.db, auth.orgId);
  const nextMfaScope = patch.mfaScope ?? current.mfaScope;
  const nextRequirePasskey = patch.requirePasskey ?? current.requirePasskey;
  if (nextMfaScope !== "off" || nextRequirePasskey) {
    await assertPlanFeature(deps.db, auth.orgId, "enforced_mfa");
  }
  const nextGrace = patch.mfaGraceDays ?? current.mfaGraceDays;
  if (!Number.isInteger(nextGrace) || nextGrace < 0 || nextGrace > 90) {
    throw badRequest("MFA grace period must be between 0 and 90 days.");
  }
  const nextSessionHours = patch.sessionMaxHours ?? current.sessionMaxHours;
  if (!Number.isInteger(nextSessionHours) || nextSessionHours < 1 || nextSessionHours > 720) {
    throw badRequest("Maximum session length must be between 1 and 720 hours.");
  }
  validateRetentionDays(patch.retentionDaysTasks, "Tasks");
  validateRetentionDays(patch.retentionDaysDocs, "Docs");
  validateRetentionDays(patch.retentionDaysChat, "Chat");

  const nowMs = deps.now().getTime();
  let nextEnforcedAt = current.mfaEnforcedAt;
  if (nextMfaScope === "off") {
    nextEnforcedAt = null;
  } else if (current.mfaScope === "off" || !current.mfaEnforcedAt) {
    nextEnforcedAt = nowMs;
  }

  const next = {
    mfaScope: nextMfaScope,
    requirePasskey: nextRequirePasskey,
    mfaGraceDays: nextGrace,
    mfaEnforcedAt: nextEnforcedAt,
    sessionMaxHours: nextSessionHours,
    allowGuestInvites: patch.allowGuestInvites ?? current.allowGuestInvites,
    allowPublicShares: patch.allowPublicShares ?? current.allowPublicShares,
    allowPersonalMailConnect: patch.allowPersonalMailConnect ?? current.allowPersonalMailConnect,
    retentionDaysTasks: patch.retentionDaysTasks !== undefined ? patch.retentionDaysTasks : current.retentionDaysTasks,
    retentionDaysDocs: patch.retentionDaysDocs !== undefined ? patch.retentionDaysDocs : current.retentionDaysDocs,
    retentionDaysChat: patch.retentionDaysChat !== undefined ? patch.retentionDaysChat : current.retentionDaysChat,
    updatedBy: auth.userId || null,
    updatedAt: nowMs,
  };

  await deps.db
    .insert(orgSecurityPolicies)
    .values({ orgId: auth.orgId, ...next })
    .onConflictDoUpdate({
      target: orgSecurityPolicies.orgId,
      set: next,
    });
  forgetOrgSecurityPolicy(auth.orgId);

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "workspace.policy_updated",
    targetType: "org_security_policy",
    targetId: auth.orgId,
    metadata: {
      mfaScope: next.mfaScope,
      requirePasskey: next.requirePasskey,
      sessionMaxHours: next.sessionMaxHours,
      allowGuestInvites: next.allowGuestInvites,
    },
    ip,
  });

  return getOrgSecurityPolicy(deps.db, auth.orgId);
}

/** Lists human members' MFA/passkey posture and all active workspace sessions (no tokens exposed). */
export async function listWorkspaceSessions(
  deps: Deps,
  auth: SecurityActor,
): Promise<{ members: MemberMfaSummary[]; sessions: WorkspaceSessionView[] }> {
  if (!hasWorkspacePermission(auth.role, "security.sessions.manage")) {
    throw forbidden("Only workspace owners, admins, and security admins can inspect workspace sessions.");
  }
  const now = deps.now();
  const memberRows = await deps.db
    .select({
      userId: members.userId,
      role: members.role,
      name: users.name,
      email: users.email,
      twoFactorEnabled: users.twoFactorEnabled,
    })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, auth.orgId), eq(members.kind, "human")));

  const userIds = memberRows.map((m) => m.userId);
  if (!userIds.length) return { members: [], sessions: [] };

  const [sessionRows, passkeyCounts] = await Promise.all([
    deps.db
      .select({
        id: sessions.id,
        userId: sessions.userId,
        ipAddress: sessions.ipAddress,
        userAgent: sessions.userAgent,
        loginMethod: sql<string | null>`${sessions.loginMethod}`,
        createdAt: sessions.createdAt,
        updatedAt: sessions.updatedAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .where(and(inIds(sessions.userId, userIds), gt(sessions.expiresAt, now), isNull(sessions.impersonatedBy)))
      .orderBy(desc(sessions.updatedAt))
      .limit(500),
    safeAll(() =>
      deps.db
        .select({ userId: passkeysDes1.userId, n: sql<number>`count(*)` })
        .from(passkeysDes1)
        .where(inIds(passkeysDes1.userId, userIds))
        .groupBy(passkeysDes1.userId),
    ),
  ]);

  const auth0Hints = await listAuth0GuardHints(deps, userIds);
  const pkMap = new Map(passkeyCounts.map((r) => [r.userId, Number(r.n)]));
  const memberMap = new Map(memberRows.map((m) => [m.userId, m]));

  const summaries: MemberMfaSummary[] = memberRows.map((m) => {
    const pkCount = pkMap.get(m.userId) ?? 0;
    const a0 = auth0Hints.get(m.userId);
    const hasTwoFactor = !!m.twoFactorEnabled || !!a0?.mfa;
    const effectivePasskeyCount = pkCount + (a0?.passkey && pkCount === 0 ? 1 : 0);
    const mySessions = sessionRows.filter((s) => s.userId === m.userId);
    const last = mySessions[0]?.updatedAt ? new Date(mySessions[0].updatedAt).toISOString() : null;
    return {
      userId: m.userId,
      name: m.name,
      email: m.email,
      role: m.role as WorkspaceRole,
      twoFactorEnabled: hasTwoFactor,
      passkeyCount: effectivePasskeyCount,
      mfaSatisfied: hasTwoFactor || effectivePasskeyCount > 0,
      activeSessions: mySessions.length,
      lastActiveAt: last,
    };
  });

  const viewSessions: WorkspaceSessionView[] = sessionRows
    .map((s) => {
      const m = memberMap.get(s.userId);
      if (!m) return null;
      return {
        id: s.id,
        userId: s.userId,
        userName: m.name,
        userEmail: m.email,
        userRole: m.role as WorkspaceRole,
        loginMethod: s.loginMethod ?? "email",
        ipAddress: s.ipAddress ?? null,
        userAgent: s.userAgent ?? null,
        current: s.id === auth.sessionId,
        createdAt: new Date(s.createdAt).toISOString(),
        updatedAt: new Date(s.updatedAt).toISOString(),
        expiresAt: new Date(s.expiresAt).toISOString(),
      };
    })
    .filter((s): s is WorkspaceSessionView => !!s);

  return { members: summaries, sessions: viewSessions };
}

function assertCanRevokeTarget(actorRole: WorkspaceRole, targetRole: WorkspaceRole) {
  if (targetRole === "owner" && actorRole !== "owner") {
    throw forbidden("Only the workspace owner can revoke the owner's sessions.");
  }
  if (isPrivilegedRole(targetRole) && actorRole !== "owner" && actorRole !== "security_admin") {
    throw forbidden("Only the workspace owner or a security admin can revoke a privileged admin's session.");
  }
}

export async function revokeWorkspaceSession(
  deps: Deps,
  auth: SecurityActor,
  sessionId: string,
  ip?: string | null,
) {
  if (!hasWorkspacePermission(auth.role, "security.sessions.manage")) {
    throw forbidden("Only workspace owners, admins, and security admins can revoke workspace sessions.");
  }
  if (sessionId === auth.sessionId) {
    throw badRequest("Use Sign out to end your current session.");
  }
  const s = await deps.db
    .select({ id: sessions.id, userId: sessions.userId, impersonatedBy: sessions.impersonatedBy })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .get();
  if (!s || s.impersonatedBy) throw notFound("Session");
  const target = await deps.db
    .select({ role: members.role, email: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, auth.orgId), eq(members.userId, s.userId)))
    .get();
  if (!target) throw notFound("Session");
  assertCanRevokeTarget(auth.role, target.role as WorkspaceRole);

  await deps.db.delete(sessions).where(and(eq(sessions.id, sessionId), isNull(sessions.impersonatedBy)));
  await closeUserSockets(deps, s.userId, [auth.orgId]).catch(() => undefined);
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "security.session.revoked",
    targetType: "user",
    targetId: s.userId,
    metadata: { sessionId, targetEmail: target.email },
    ip,
  });
  return { ok: true };
}

export async function revokeMemberSessions(
  deps: Deps,
  auth: SecurityActor,
  targetUserId: string,
  ip?: string | null,
) {
  if (!hasWorkspacePermission(auth.role, "security.sessions.manage")) {
    throw forbidden("Only workspace owners, admins, and security admins can revoke member sessions.");
  }
  const target = await deps.db
    .select({ role: members.role, email: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, auth.orgId), eq(members.userId, targetUserId)))
    .get();
  if (!target) throw notFound("Member");
  assertCanRevokeTarget(auth.role, target.role as WorkspaceRole);

  const deleted = await deps.db
    .delete(sessions)
    .where(and(eq(sessions.userId, targetUserId), isNull(sessions.impersonatedBy)))
    .returning({ id: sessions.id });

  await Promise.all([
    closeUserSockets(deps, targetUserId, [auth.orgId]).catch(() => undefined),
    disconnectFromCalls(deps, auth.orgId, `member-${targetUserId}`).catch(() => undefined),
  ]);
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "security.member_sessions.revoked",
    targetType: "user",
    targetId: targetUserId,
    metadata: { count: deleted.length, targetEmail: target.email },
    ip,
  });
  return { ok: true, revoked: deleted.length };
}
