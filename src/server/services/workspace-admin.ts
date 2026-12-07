import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { AuthContext, Deps } from "../context";
import {
  chatChannels,
  chatMembers,
  deals,
  docs,
  domains,
  invitations,
  mailboxDelegations,
  mailboxes,
  mailLegalHolds,
  members,
  orgInviteExtras,
  orgLicences,
  orgOffboardingLogs,
  orgScimTokens,
  orgSsoProviders,
  orgUnitMembers,
  orgUnits,
  projectGuests,
  sessions,
  tasks,
  usageCounters,
  users,
} from "../db/schema";
import { passkeysDes1 } from "../db/schema-des1";
import { newId } from "../lib/crypto";
import { badRequest, forbidden, notFound, planLimit } from "../lib/errors";
import { inIds } from "../lib/sql-chunks";
import { requirePerson } from "../lib/actor-kind";
import { audit, listAudit } from "./audit";
import { heldScope } from "./mail/archive-r111";
import { effectivePlanId, getOrg, getPlan, usage } from "./plans";
import { createInvite, getLicences, removeMember, type InviteNewMailboxSpec } from "./team";
import { syncUnitChannelMembers } from "./team-spaces";
import { getOrgSecurityPolicy } from "./workspace-security";
import type {
  AdminOverview,
  OffboardingReceipt,
  UsageReport,
} from "@/shared/admin-compliance";
import {
  hasWorkspacePermission,
  isLicenceTier,
  isPrivilegedRole,
  LICENCE_TIER_META,
  type InvitableRole,
  type LicenceTier,
  type WorkspaceRole,
} from "@/shared/roles";

type AdminActor = Pick<AuthContext, "orgId" | "userId" | "email" | "name" | "role" | "sessionId">;

async function safeAll<T>(fn: () => T[] | PromiseLike<T[]>): Promise<T[]> {
  try {
    return await fn();
  } catch {
    return [];
  }
}

async function safeRun(fn: () => unknown | PromiseLike<unknown>) {
  try {
    await fn();
  } catch {
    // Ignore optional schema tables (e.g. pre-0182 / raw SQL tables)
  }
}

const iso = (d: Date | number | null | undefined) => (d ? new Date(d).toISOString() : null);
const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function getAdminOverview(deps: Deps, auth: AdminActor): Promise<AdminOverview> {
  if (!hasWorkspacePermission(auth.role, "admin.console.read")) {
    throw forbidden("Only workspace admins, billing admins, and security admins can open the Admin Console.");
  }
  const now = deps.now();
  const [
    org,
    plan,
    used,
    licences,
    policy,
    memberRows,
    inviteCountRow,
    guestCountRow,
    unitCountRow,
    domainRows,
    mailboxRows,
    delegationCountRow,
    holdCountRow,
    ssoRows,
    scimTokenRows,
    recentAuditRows,
  ] = await Promise.all([
    getOrg(deps.db, auth.orgId),
    getPlan(deps.db, auth.orgId),
    usage(deps.db, auth.orgId, now),
    getLicences(deps.db, auth.orgId),
    getOrgSecurityPolicy(deps.db, auth.orgId),
    deps.db
      .select({ userId: members.userId, twoFactorEnabled: users.twoFactorEnabled })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(and(eq(members.organizationId, auth.orgId), eq(members.kind, "human"))),
    deps.db
      .select({ n: sql<number>`count(*)` })
      .from(invitations)
      .where(and(eq(invitations.organizationId, auth.orgId), sql`${invitations.status} in ('pending','awaiting_approval')`, gt(invitations.expiresAt, now)))
      .get(),
    deps.db
      .select({ n: sql<number>`count(*)` })
      .from(projectGuests)
      .where(and(eq(projectGuests.orgId, auth.orgId), sql`${projectGuests.status} <> 'revoked'`))
      .get(),
    deps.db.select({ n: sql<number>`count(*)` }).from(orgUnits).where(eq(orgUnits.orgId, auth.orgId)).get(),
    deps.db.select({ status: domains.status }).from(domains).where(eq(domains.orgId, auth.orgId)),
    deps.db
      .select({ id: mailboxes.id, personal: mailboxes.personal, ownerUserId: mailboxes.ownerUserId })
      .from(mailboxes)
      .where(and(eq(mailboxes.orgId, auth.orgId), eq(mailboxes.kind, "person"))),
    deps.db.select({ n: sql<number>`count(*)` }).from(mailboxDelegations).where(eq(mailboxDelegations.orgId, auth.orgId)).get(),
    deps.db
      .select({ n: sql<number>`count(*)` })
      .from(mailLegalHolds)
      .where(and(eq(mailLegalHolds.orgId, auth.orgId), isNull(mailLegalHolds.releasedAt)))
      .get(),
    deps.db.select({ enabled: orgSsoProviders.enabled }).from(orgSsoProviders).where(eq(orgSsoProviders.orgId, auth.orgId)),
    deps.db
      .select({ revokedAt: orgScimTokens.revokedAt })
      .from(orgScimTokens)
      .where(eq(orgScimTokens.orgId, auth.orgId)),
    hasWorkspacePermission(auth.role, "security.audit.read")
      ? listAudit(deps.db, auth.orgId, { limit: 10 })
      : Promise.resolve([]),
  ]);

  const memberIds = new Set(memberRows.map((m) => m.userId));
  const memberIdList = [...memberIds];

  let activeSessions = 0;
  let pkRows: { userId: string }[] = [];
  if (memberIdList.length) {
    const [sRow, passkeyRows] = await Promise.all([
      deps.db
        .select({ n: sql<number>`count(*)` })
        .from(sessions)
        .where(and(inIds(sessions.userId, memberIdList), gt(sessions.expiresAt, now), isNull(sessions.impersonatedBy)))
        .get(),
      safeAll(() =>
        deps.db
          .select({ userId: passkeysDes1.userId })
          .from(passkeysDes1)
          .where(inIds(passkeysDes1.userId, memberIdList)),
      ),
    ]);
    activeSessions = Number(sRow?.n ?? 0);
    pkRows = passkeyRows;
  }

  const pkSet = new Set(pkRows.map((p) => p.userId));
  const mfaEnrolled = memberRows.filter((m) => !!m.twoFactorEnabled || pkSet.has(m.userId)).length;

  const personalMailboxes = mailboxRows.filter((m) => m.personal);
  const orphanMailboxes = personalMailboxes.filter((m) => !m.ownerUserId || !memberIds.has(m.ownerUserId)).length;

  return {
    organization: {
      id: org.id,
      name: org.name,
      slug: org.slug ?? org.id,
      plan: org.plan,
      effectivePlan: effectivePlanId(org),
      requireSso: !!org.requireSso,
      timezone: org.timezone,
      country: org.country,
    },
    counts: {
      members: memberRows.length,
      pendingInvites: Number(inviteCountRow?.n ?? 0),
      guests: Number(guestCountRow?.n ?? 0),
      units: Number(unitCountRow?.n ?? 0),
      domains: domainRows.length,
      verifiedDomains: domainRows.filter((d) => d.status === "verified").length,
      teamMailboxes: mailboxRows.length - personalMailboxes.length,
      personalMailboxes: personalMailboxes.length,
      orphanMailboxes,
      activeDelegations: Number(delegationCountRow?.n ?? 0),
      activeHolds: Number(holdCountRow?.n ?? 0),
      activeSessions,
      mfaEnrolledMembers: mfaEnrolled,
      ssoProviders: ssoRows.length,
      enabledSsoProviders: ssoRows.filter((s) => !!s.enabled).length,
      scimTokens: scimTokenRows.filter((t) => !t.revokedAt).length,
    },
    seats: {
      used: Math.max(used.seats, memberRows.length + Number(inviteCountRow?.n ?? 0)),
      limit: plan.limits.seats,
    },
    licences: licences.tiers.map((t) => ({ tier: t.tier, label: t.label, used: t.used, limit: t.limit })),
    policy,
    recentAudit: recentAuditRows.map((a) => ({
      id: a.id,
      action: a.action,
      actorEmail: a.actorEmail ?? null,
      targetType: a.targetType ?? null,
      targetId: a.targetId ?? null,
      createdAt: new Date(a.createdAt).toISOString(),
    })),
  };
}

export async function getUsageReport(deps: Deps, auth: AdminActor): Promise<UsageReport> {
  if (!hasWorkspacePermission(auth.role, "admin.console.read")) {
    throw forbidden("Only workspace admins, billing admins, and security admins can read usage reports.");
  }
  const now = deps.now();
  const [mailboxRows, msgCounts, memberRows, openTaskCounts, docCounts, counterRows] = await Promise.all([
    deps.db
      .select({
        id: mailboxes.id,
        address: mailboxes.address,
        personal: mailboxes.personal,
        quotaMb: mailboxes.quotaMb,
        usedBytes: mailboxes.usedBytes,
      })
      .from(mailboxes)
      .where(and(eq(mailboxes.orgId, auth.orgId), eq(mailboxes.kind, "person"))),
    safeAll(() =>
      deps.db.all<{ mailbox_id: string; n: number }>(
        sql`select mailbox_id, count(*) as n from messages where org_id = ${auth.orgId} group by mailbox_id`,
      ),
    ),
    deps.db
      .select({
        userId: members.userId,
        name: users.name,
        email: users.email,
        role: members.role,
        licenceTier: sql<string>`"members"."licence_tier"`,
        twoFactorEnabled: users.twoFactorEnabled,
      })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(and(eq(members.organizationId, auth.orgId), eq(members.kind, "human"))),
    deps.db
      .select({ assigneeId: tasks.assigneeId, n: sql<number>`count(*)` })
      .from(tasks)
      .where(and(eq(tasks.orgId, auth.orgId), isNull(tasks.deletedAt), isNull(tasks.completedAt), sql`${tasks.assigneeId} is not null`))
      .groupBy(tasks.assigneeId),
    deps.db
      .select({ createdById: docs.createdById, n: sql<number>`count(*)` })
      .from(docs)
      .where(and(eq(docs.orgId, auth.orgId), isNull(docs.deletedAt)))
      .groupBy(docs.createdById),
    deps.db
      .select({ period: usageCounters.period, metric: usageCounters.metric, count: usageCounters.count })
      .from(usageCounters)
      .where(eq(usageCounters.orgId, auth.orgId))
      .orderBy(desc(usageCounters.period))
      .limit(40),
  ]);

  const userIds = memberRows.map((m) => m.userId);
  const lastSeenRows = userIds.length
    ? await deps.db
        .select({ userId: sessions.userId, at: sql<number>`max(${sessions.updatedAt})` })
        .from(sessions)
        .where(inIds(sessions.userId, userIds))
        .groupBy(sessions.userId)
    : [];

  const msgMap = new Map(msgCounts.map((m) => [m.mailbox_id, Number(m.n)]));
  const openMap = new Map(openTaskCounts.filter((r) => !!r.assigneeId).map((r) => [r.assigneeId!, Number(r.n)]));
  const docMap = new Map(docCounts.filter((r) => !!r.createdById).map((r) => [r.createdById!, Number(r.n)]));
  const seenMap = new Map(lastSeenRows.map((r) => [r.userId, iso(r.at)]));

  const reportMailboxes = mailboxRows.map((m) => ({
    id: m.id,
    address: m.address,
    personal: !!m.personal,
    quotaMb: m.quotaMb,
    usedBytes: m.usedBytes,
    messageCount: msgMap.get(m.id) ?? 0,
  }));
  const reportMembers = memberRows.map((m) => ({
    userId: m.userId,
    name: m.name,
    email: m.email,
    role: m.role as WorkspaceRole,
    licenceTier: (m.licenceTier as LicenceTier) || "standard",
    twoFactorEnabled: !!m.twoFactorEnabled,
    lastActiveAt: seenMap.get(m.userId) ?? null,
    openTasks: openMap.get(m.userId) ?? 0,
    docsCreated: docMap.get(m.userId) ?? 0,
  }));

  return {
    generatedAt: now.toISOString(),
    totals: {
      members: reportMembers.length,
      mailboxes: reportMailboxes.length,
      storageBytes: reportMailboxes.reduce((sum, m) => sum + m.usedBytes, 0),
      messages: reportMailboxes.reduce((sum, m) => sum + m.messageCount, 0),
      openTasks: reportMembers.reduce((sum, m) => sum + m.openTasks, 0),
      docs: docCounts.reduce((sum, r) => sum + Number(r.n), 0),
    },
    mailboxes: reportMailboxes,
    members: reportMembers,
    monthlyCounters: counterRows,
  };
}

export function usageReportToCsv(report: UsageReport): string {
  const lines = [
    ["section", "name_or_address", "email_or_type", "role_or_quota_mb", "licence_or_bytes", "open_tasks_or_messages", "docs_or_mfa", "last_active"].join(","),
  ];
  for (const m of report.members) {
    lines.push([
      "member",
      m.name,
      m.email,
      m.role,
      m.licenceTier,
      m.openTasks,
      m.twoFactorEnabled ? "mfa_on" : "mfa_off",
      m.lastActiveAt ?? "",
    ].map(csvCell).join(","));
  }
  for (const b of report.mailboxes) {
    lines.push([
      "mailbox",
      b.address,
      b.personal ? "personal" : "team",
      b.quotaMb,
      b.usedBytes,
      b.messageCount,
      "",
      "",
    ].map(csvCell).join(","));
  }
  return lines.join("\r\n");
}

export interface OnboardPersonInput {
  email: string;
  role: InvitableRole;
  mailboxIds: string[];
  title?: string | null;
  bio?: string | null;
  newMailbox?: InviteNewMailboxSpec | null;
  licenceTier?: LicenceTier;
  unitIds?: string[];
  managerUserId?: string | null;
  startDate?: string | null;
  onboardingTemplateId?: string | null;
}

export async function onboardPerson(
  deps: Deps,
  auth: AuthContext,
  headers: Headers,
  input: OnboardPersonInput,
  ip?: string | null,
) {
  requirePerson(auth, "Onboarding a person");
  if (!hasWorkspacePermission(auth.role, "team.invite")) {
    throw forbidden("Only workspace owners and admins can onboard new people.");
  }
  if (input.licenceTier && !hasWorkspacePermission(auth.role, "licences.manage")) {
    throw forbidden("Only owners, admins, and billing admins can assign licence tiers.");
  }
  if (input.licenceTier) {
    const capRow = await deps.db
      .select({ seatLimit: orgLicences.seatLimit })
      .from(orgLicences)
      .where(and(eq(orgLicences.orgId, auth.orgId), eq(orgLicences.tier, input.licenceTier)))
      .get();
    if (capRow && capRow.seatLimit > 0) {
      const usedRow = await deps.db.get<{ n: number }>(
        sql`select count(*) as n from members where organization_id = ${auth.orgId} and kind = 'human' and licence_tier = ${input.licenceTier}`,
      );
      if ((usedRow?.n ?? 0) >= capRow.seatLimit) {
        throw planLimit(`All ${capRow.seatLimit} ${LICENCE_TIER_META[input.licenceTier].label} licence seats are already assigned.`);
      }
    }
  }
  const unitIds = [...new Set((input.unitIds ?? []).map((u) => u.trim()).filter(Boolean))];
  if (unitIds.length) {
    const valid = await deps.db
      .select({ id: orgUnits.id })
      .from(orgUnits)
      .where(and(eq(orgUnits.orgId, auth.orgId), inIds(orgUnits.id, unitIds)));
    if (valid.length !== unitIds.length) {
      throw badRequest("One or more selected team spaces do not exist in this workspace.");
    }
  }
  if (input.managerUserId) {
    const mgr = await deps.db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, auth.orgId), eq(members.userId, input.managerUserId), eq(members.kind, "human")))
      .get();
    if (!mgr) throw badRequest("Selected manager is not a member of this workspace.");
  }

  const created = await createInvite(deps, auth, headers, {
    email: input.email,
    role: input.role,
    mailboxIds: input.mailboxIds,
    title: input.title,
    bio: input.bio,
    newMailbox: input.newMailbox,
  });

  const nowMs = deps.now().getTime();
  await deps.db
    .insert(orgInviteExtras)
    .values({
      invitationId: created.id,
      orgId: auth.orgId,
      licenceTier: input.licenceTier ?? null,
      unitIdsJson: JSON.stringify(unitIds),
      managerUserId: input.managerUserId || null,
      startDate: input.startDate || null,
      onboardingTemplateId: input.onboardingTemplateId || null,
      createdAt: nowMs,
    })
    .onConflictDoUpdate({
      target: orgInviteExtras.invitationId,
      set: {
        licenceTier: input.licenceTier ?? null,
        unitIdsJson: JSON.stringify(unitIds),
        managerUserId: input.managerUserId || null,
        startDate: input.startDate || null,
        onboardingTemplateId: input.onboardingTemplateId || null,
      },
    });

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "admin.person.onboard_started",
    targetType: "invitation",
    targetId: created.id,
    metadata: {
      email: input.email.trim().toLowerCase(),
      role: input.role,
      licenceTier: input.licenceTier ?? "standard",
      unitCount: unitIds.length,
    },
    ip,
  });

  return {
    ...created,
    extras: {
      licenceTier: input.licenceTier ?? "standard",
      unitIds,
      managerUserId: input.managerUserId ?? null,
      startDate: input.startDate ?? null,
      onboardingTemplateId: input.onboardingTemplateId ?? null,
    },
  };
}

/**
 * Applies saved one-flow onboarding extras when an invitation is accepted (safe on pre-0201 schemas).
 */
export async function applyInviteExtrasOnAccept(
  deps: Deps,
  orgId: string,
  userId: string,
  invitationId: string,
  actor?: { userId: string; email: string; name?: string | null },
) {
  let extras: typeof orgInviteExtras.$inferSelect | undefined;
  try {
    extras = await deps.db
      .select()
      .from(orgInviteExtras)
      .where(and(eq(orgInviteExtras.invitationId, invitationId), eq(orgInviteExtras.orgId, orgId)))
      .get();
  } catch {
    return;
  }
  if (!extras) return;

  try {
    if (extras.licenceTier && isLicenceTier(extras.licenceTier)) {
      const capRow = await deps.db
        .select({ seatLimit: orgLicences.seatLimit })
        .from(orgLicences)
        .where(and(eq(orgLicences.orgId, orgId), eq(orgLicences.tier, extras.licenceTier)))
        .get();
      let ok = true;
      if (capRow && capRow.seatLimit > 0) {
        const usedRow = await deps.db.get<{ n: number }>(
          sql`select count(*) as n from members where organization_id = ${orgId} and kind = 'human' and licence_tier = ${extras.licenceTier}`,
        );
        ok = (usedRow?.n ?? 0) < capRow.seatLimit;
      }
      if (ok) {
        await deps.db.run(
          sql`update members set licence_tier = ${extras.licenceTier} where organization_id = ${orgId} and user_id = ${userId}`,
        );
      }
    }

    let unitIds: string[] = [];
    try {
      unitIds = (JSON.parse(extras.unitIdsJson) as unknown[]).filter((x): x is string => typeof x === "string");
    } catch {
      unitIds = [];
    }
    if (unitIds.length) {
      const validUnits = await deps.db
        .select({ id: orgUnits.id })
        .from(orgUnits)
        .where(and(eq(orgUnits.orgId, orgId), inIds(orgUnits.id, unitIds)));
      for (const u of validUnits) {
        await deps.db
          .insert(orgUnitMembers)
          .values({ orgId, unitId: u.id, userId, role: "member", joinedAt: deps.now() })
          .onConflictDoNothing();
        await syncUnitChannelMembers(deps.db, orgId, u.id, userId, "add").catch(() => undefined);
      }
    }

    if (extras.managerUserId || extras.startDate) {
      const nowMs = deps.now().getTime();
      await safeRun(() =>
        deps.db.run(sql`
          insert into staff_profiles (org_id, user_id, team, manager_user_id, skills, start_date, location, phone, days_off, updated_by, updated_at)
          values (${orgId}, ${userId}, '', ${extras.managerUserId ?? null}, '[]', ${extras.startDate ?? null}, '', '', '[0,6]', ${userId}, ${nowMs})
          on conflict (org_id, user_id) do update set
            manager_user_id = coalesce(excluded.manager_user_id, staff_profiles.manager_user_id),
            start_date = coalesce(excluded.start_date, staff_profiles.start_date),
            updated_at = excluded.updated_at
        `),
      );
    }

    if (extras.onboardingTemplateId) {
      await safeRun(async () => {
        const { assignRun } = await import("./people-r126");
        const adminRow = await deps.db
          .select({ userId: members.userId, email: users.email, name: users.name, role: members.role })
          .from(members)
          .innerJoin(users, eq(users.id, members.userId))
          .where(and(eq(members.organizationId, orgId), eq(members.role, "owner")))
          .get();
        if (adminRow) {
          await assignRun(
            deps,
            { orgId, userId: adminRow.userId, email: adminRow.email, name: adminRow.name, role: "owner" },
            userId,
            { templateId: extras.onboardingTemplateId, startDate: extras.startDate ?? undefined },
          );
        }
      });
    }

    await deps.db.delete(orgInviteExtras).where(eq(orgInviteExtras.invitationId, invitationId));
    if (actor) {
      await audit(deps.db, {
        orgId,
        actorUserId: actor.userId,
        actorEmail: actor.email,
        action: "admin.person.onboard_completed",
        targetType: "user",
        targetId: userId,
        metadata: { unitCount: unitIds.length, licenceTier: extras.licenceTier ?? "standard" },
      }).catch(() => undefined);
    }
  } catch (err) {
    deps.log?.warn?.("admin.onboard_extras_failed", { error: String(err).slice(0, 160) });
  }
}

export interface OffboardPersonInput {
  transferToUserId?: string | null;
  revokeSessions?: boolean;
  removeFromUnits?: boolean;
  reason?: string | null;
}

export async function offboardPerson(
  deps: Deps,
  auth: AuthContext,
  headers: Headers,
  targetUserId: string,
  input: OffboardPersonInput,
  ip?: string | null,
): Promise<{ receipt: OffboardingReceipt }> {
  requirePerson(auth, "Offboarding a person");
  if (!hasWorkspacePermission(auth.role, "team.manage_members")) {
    throw forbidden("Only workspace owners and admins can offboard workspace members.");
  }
  if (targetUserId === auth.userId) {
    throw badRequest("You cannot offboard your own account here.");
  }

  const target = await deps.db
    .select({
      userId: members.userId,
      role: members.role,
      kind: members.kind,
      email: users.email,
      name: users.name,
    })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, auth.orgId), eq(members.userId, targetUserId)))
    .get();
  if (!target) throw notFound("Member");
  if (target.role === "owner") throw forbidden("Transfer ownership before offboarding the workspace owner.");
  if (auth.role === "admin" && isPrivilegedRole(target.role)) {
    throw forbidden("Only the workspace owner can offboard privileged roles.");
  }

  const transferTo = input.transferToUserId?.trim() || null;
  if (transferTo) {
    if (transferTo === targetUserId) throw badRequest("Choose a different teammate to transfer work to.");
    const rec = await deps.db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, auth.orgId), eq(members.userId, transferTo), eq(members.kind, "human")))
      .get();
    if (!rec) throw badRequest("Transfer recipient must be an active human member of this workspace.");
  }

  const holds = await heldScope(deps, auth.orgId);
  const personalBoxes = await deps.db
    .select({ id: mailboxes.id })
    .from(mailboxes)
    .where(and(eq(mailboxes.orgId, auth.orgId), eq(mailboxes.personal, true), eq(mailboxes.ownerUserId, targetUserId)));
  const underLegalHold =
    holds.userIds.includes(targetUserId) || personalBoxes.some((b) => holds.mailboxIds.includes(b.id));

  let tasksTransferred = 0;
  let dealsTransferred = 0;
  if (transferTo) {
    const movedTasks = await deps.db
      .update(tasks)
      .set({ assigneeId: transferTo, updatedAt: deps.now() })
      .where(and(eq(tasks.orgId, auth.orgId), eq(tasks.assigneeId, targetUserId), isNull(tasks.completedAt), isNull(tasks.deletedAt)))
      .returning({ id: tasks.id });
    tasksTransferred = movedTasks.length;

    const movedDeals = await deps.db
      .update(deals)
      .set({ ownerUserId: transferTo, updatedAt: deps.now() })
      .where(and(eq(deals.orgId, auth.orgId), eq(deals.ownerUserId, targetUserId), isNull(deals.deletedAt)))
      .returning({ id: deals.id });
    dealsTransferred = movedDeals.length;
  }

  let unitsRemoved = 0;
  if (input.removeFromUnits !== false) {
    const removedUnits = await deps.db
      .delete(orgUnitMembers)
      .where(and(eq(orgUnitMembers.orgId, auth.orgId), eq(orgUnitMembers.userId, targetUserId)))
      .returning({ unitId: orgUnitMembers.unitId });
    unitsRemoved = removedUnits.length;

    const unitChans = await deps.db
      .select({ id: chatChannels.id })
      .from(chatChannels)
      .where(and(eq(chatChannels.orgId, auth.orgId), sql`${chatChannels.unitId} is not null`));
    if (unitChans.length) {
      await deps.db
        .delete(chatMembers)
        .where(and(eq(chatMembers.orgId, auth.orgId), eq(chatMembers.userId, targetUserId), inIds(chatMembers.channelId, unitChans.map((c) => c.id))));
    }
  }

  let sessionsRevoked = 0;
  if (input.revokeSessions !== false) {
    const revoked = await deps.db
      .delete(sessions)
      .where(and(eq(sessions.userId, targetUserId), isNull(sessions.impersonatedBy)))
      .returning({ id: sessions.id });
    sessionsRevoked = revoked.length;
  }

  await removeMember(deps, auth as AuthContext, headers, targetUserId);

  const id = newId("off");
  const nowMs = deps.now().getTime();
  const reason = input.reason?.trim().slice(0, 300) || null;
  await deps.db.insert(orgOffboardingLogs).values({
    id,
    orgId: auth.orgId,
    targetUserId,
    targetEmail: target.email,
    targetName: target.name,
    actorUserId: auth.userId,
    actorEmail: auth.email ?? "",
    transferToUserId: transferTo,
    tasksTransferred,
    dealsTransferred,
    sessionsRevoked,
    unitsRemoved,
    orphanMailboxes: personalBoxes.length,
    underLegalHold,
    reason,
    createdAt: nowMs,
  });

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "admin.person.offboarded",
    targetType: "user",
    targetId: targetUserId,
    metadata: {
      targetEmail: target.email,
      transferToUserId: transferTo,
      tasksTransferred,
      dealsTransferred,
      sessionsRevoked,
      unitsRemoved,
      orphanMailboxes: personalBoxes.length,
      underLegalHold,
      reason,
    },
    ip,
  });

  return {
    receipt: {
      id,
      targetUserId,
      targetEmail: target.email,
      targetName: target.name,
      actorUserId: auth.userId,
      actorEmail: auth.email ?? "",
      transferToUserId: transferTo,
      tasksTransferred,
      dealsTransferred,
      sessionsRevoked,
      unitsRemoved,
      orphanMailboxes: personalBoxes.length,
      underLegalHold,
      reason,
      createdAt: new Date(nowMs).toISOString(),
    },
  };
}

export async function listOffboardings(deps: Deps, auth: AdminActor): Promise<OffboardingReceipt[]> {
  if (!hasWorkspacePermission(auth.role, "admin.console.read")) {
    throw forbidden("Only workspace admins, billing admins, and security admins can view offboarding history.");
  }
  const rows = await deps.db
    .select()
    .from(orgOffboardingLogs)
    .where(and(eq(orgOffboardingLogs.orgId, auth.orgId), ne(orgOffboardingLogs.targetUserId, "")))
    .orderBy(desc(orgOffboardingLogs.createdAt))
    .limit(50);

  return rows.map((r) => ({
    id: r.id,
    targetUserId: r.targetUserId,
    targetEmail: r.targetEmail,
    targetName: r.targetName,
    actorUserId: r.actorUserId,
    actorEmail: r.actorEmail,
    transferToUserId: r.transferToUserId ?? null,
    tasksTransferred: r.tasksTransferred,
    dealsTransferred: r.dealsTransferred,
    sessionsRevoked: r.sessionsRevoked,
    unitsRemoved: r.unitsRemoved,
    orphanMailboxes: r.orphanMailboxes,
    underLegalHold: !!r.underLegalHold,
    reason: r.reason ?? null,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}
