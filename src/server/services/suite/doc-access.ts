/**
 * Per-doc access control (#50): workspace-wide ("org", default) or restricted ("restricted")
 * with per-person viewer / editor grants in doc_shares.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { docShares, docs, members, users } from "../../db/schema";
import { forbidden, HttpError, notFound } from "../../lib/errors";
import { assertWritable, isWorkspaceAdmin, recordWrite, type SuiteActor } from "./common";

export type DocAccessScope = "org" | "restricted";
export type DocShareRole = "viewer" | "editor";
export type EffectiveDocRole = "admin" | "owner" | "editor" | "viewer" | "none";

export interface DocPermissions {
  canView: boolean;
  canEdit: boolean;
  canManageShares: boolean;
  canDelete: boolean;
  myRole: EffectiveDocRole;
}

type DocAuthRow = {
  id: string;
  orgId: string;
  accessScope?: string | null;
  createdByType?: string | null;
  createdById?: string | null;
};

export function isDocActor(v: SuiteActor | string): v is SuiteActor {
  return typeof v !== "string";
}

export function orgIdOf(v: SuiteActor | string): string {
  return typeof v === "string" ? v : v.orgId;
}

export async function resolveDocPermissions(
  deps: Deps,
  actorOrOrgId: SuiteActor | string,
  doc: DocAuthRow,
): Promise<DocPermissions> {
  if (!isDocActor(actorOrOrgId)) {
    return { canView: true, canEdit: true, canManageShares: true, canDelete: true, myRole: "admin" };
  }
  const actor = actorOrOrgId;
  const writable = actor.scope !== "read";
  if (isWorkspaceAdmin(actor)) {
    return { canView: true, canEdit: writable, canManageShares: writable, canDelete: writable, myRole: "admin" };
  }
  const isOwner =
    (!!actor.userId && doc.createdByType === "member" && doc.createdById === actor.userId) ||
    (!!actor.agentId && doc.createdByType === "agent" && doc.createdById === actor.agentId);
  if (isOwner) {
    return { canView: true, canEdit: writable, canManageShares: writable, canDelete: writable, myRole: "owner" };
  }

  const scope: DocAccessScope = doc.accessScope === "restricted" ? "restricted" : "org";
  const share = actor.userId
    ? await deps.db
        .select({ role: docShares.role })
        .from(docShares)
        .where(and(eq(docShares.orgId, doc.orgId), eq(docShares.docId, doc.id), eq(docShares.userId, actor.userId)))
        .get()
    : undefined;

  if (scope === "restricted") {
    if (!share) {
      return { canView: false, canEdit: false, canManageShares: false, canDelete: false, myRole: "none" };
    }
    if (share.role === "editor") {
      return { canView: true, canEdit: writable, canManageShares: writable, canDelete: writable, myRole: "editor" };
    }
    return { canView: true, canEdit: false, canManageShares: false, canDelete: false, myRole: "viewer" };
  }

  if (share?.role === "viewer") {
    return { canView: true, canEdit: false, canManageShares: false, canDelete: false, myRole: "viewer" };
  }
  return { canView: true, canEdit: writable, canManageShares: writable, canDelete: writable, myRole: "editor" };
}

export async function assertDocView(deps: Deps, actorOrOrgId: SuiteActor | string, doc: DocAuthRow): Promise<DocPermissions> {
  const perm = await resolveDocPermissions(deps, actorOrOrgId, doc);
  if (!perm.canView) throw forbidden("You don't have access to this doc.");
  return perm;
}

export async function assertDocEdit(deps: Deps, actor: SuiteActor, doc: DocAuthRow): Promise<DocPermissions> {
  const perm = await assertDocView(deps, actor, doc);
  if (!perm.canEdit) throw forbidden("You only have view access to this doc.");
  return perm;
}

export async function assertDocShareManage(deps: Deps, actor: SuiteActor, doc: DocAuthRow): Promise<DocPermissions> {
  const perm = await assertDocView(deps, actor, doc);
  if (!perm.canManageShares) throw forbidden("Only the doc owner, editors, or workspace admins can change sharing.");
  return perm;
}

/** Filters a batch of docs in one query so restricted docs don't leak into lists, trees, or backlinks. */
export async function filterAccessibleDocs<T extends DocAuthRow>(
  deps: Deps,
  actorOrOrgId: SuiteActor | string,
  rows: T[],
): Promise<T[]> {
  if (!rows.length || !isDocActor(actorOrOrgId) || isWorkspaceAdmin(actorOrOrgId)) return rows;
  const actor = actorOrOrgId;
  if (!rows.some((r) => r.accessScope === "restricted")) return rows;

  const shares = actor.userId
    ? await deps.db
        .select({ docId: docShares.docId })
        .from(docShares)
        .where(and(eq(docShares.orgId, actor.orgId), eq(docShares.userId, actor.userId)))
        .all()
    : [];
  const sharedIds = new Set(shares.map((s) => s.docId));

  return rows.filter((r) => {
    if (r.accessScope !== "restricted") return true;
    if (actor.userId && r.createdByType === "member" && r.createdById === actor.userId) return true;
    if (actor.agentId && r.createdByType === "agent" && r.createdById === actor.agentId) return true;
    return sharedIds.has(r.id);
  });
}

async function liveDocForShare(deps: Deps, orgId: string, docId: string) {
  const d = await deps.db
    .select()
    .from(docs)
    .where(and(eq(docs.id, docId), eq(docs.orgId, orgId), isNull(docs.deletedAt)))
    .get();
  if (!d) throw notFound("Doc");
  return d;
}

export async function getDocShares(deps: Deps, actor: SuiteActor, docId: string) {
  const d = await liveDocForShare(deps, actor.orgId, docId);
  const perm = await assertDocView(deps, actor, d);
  const rows = await deps.db
    .select({
      userId: docShares.userId,
      role: docShares.role,
      name: users.name,
      email: users.email,
    })
    .from(docShares)
    .innerJoin(users, eq(users.id, docShares.userId))
    .where(and(eq(docShares.orgId, actor.orgId), eq(docShares.docId, docId)))
    .orderBy(asc(docShares.createdAt))
    .limit(200)
    .all();

  return {
    accessScope: (d.accessScope === "restricted" ? "restricted" : "org") as DocAccessScope,
    canManageShares: perm.canManageShares,
    canEdit: perm.canEdit,
    myRole: perm.myRole,
    shares: rows.map((r) => ({
      userId: r.userId,
      name: r.name || r.email || "Someone",
      email: r.email,
      role: (r.role === "editor" ? "editor" : "viewer") as DocShareRole,
    })),
  };
}

export interface DocShareInput {
  userId?: string;
  email?: string;
  role: DocShareRole;
}

export async function setDocShares(
  deps: Deps,
  actor: SuiteActor,
  docId: string,
  input: { accessScope?: DocAccessScope; shares?: DocShareInput[] },
) {
  assertWritable(actor);
  const d = await liveDocForShare(deps, actor.orgId, docId);
  await assertDocShareManage(deps, actor, d);

  const nextScope: DocAccessScope = input.accessScope ?? (d.accessScope === "restricted" ? "restricted" : "org");

  if (input.shares !== undefined) {
    const orgHumans = await deps.db
      .select({ userId: members.userId, email: users.email })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(and(eq(members.organizationId, actor.orgId), eq(members.kind, "human")))
      .limit(500)
      .all();

    const byId = new Map(orgHumans.map((m) => [m.userId, m.userId]));
    const byEmail = new Map(orgHumans.map((m) => [m.email.trim().toLowerCase(), m.userId]));

    const resolved = new Map<string, DocShareRole>();
    for (const entry of input.shares) {
      let uid: string | undefined;
      if (entry.userId) {
        uid = byId.get(entry.userId);
        if (!uid) throw new HttpError(422, "validation_failed", "Selected user is not a member of this workspace.");
      } else if (entry.email) {
        const cleanEmail = entry.email.trim().toLowerCase();
        uid = byEmail.get(cleanEmail);
        if (!uid) {
          throw new HttpError(422, "validation_failed", `No workspace member found for ${entry.email.trim()}. Invite them to the workspace first.`);
        }
      } else {
        throw new HttpError(422, "validation_failed", "Provide a workspace member or email address.");
      }
      resolved.set(uid, entry.role === "editor" ? "editor" : "viewer");
    }

    await deps.db.delete(docShares).where(and(eq(docShares.orgId, actor.orgId), eq(docShares.docId, docId)));
    const now = deps.now();
    const values = [...resolved.entries()].map(([userId, role]) => ({
      docId,
      orgId: actor.orgId,
      userId,
      role,
      createdBy: actor.userId || actor.email || "system",
      createdAt: now,
    }));
    if (values.length) {
      await deps.db.insert(docShares).values(values);
    }
  }

  if (input.accessScope !== undefined && input.accessScope !== d.accessScope) {
    await deps.db
      .update(docs)
      .set({ accessScope: nextScope, updatedAt: deps.now() })
      .where(and(eq(docs.id, docId), eq(docs.orgId, actor.orgId)));
  }

  await recordWrite(deps, actor, {
    entityType: "doc",
    entityId: docId,
    op: "update",
    verb: "shared",
    data: { accessScope: nextScope },
  });

  return getDocShares(deps, actor, docId);
}

export async function removeDocShare(deps: Deps, actor: SuiteActor, docId: string, targetUserId: string) {
  assertWritable(actor);
  const d = await liveDocForShare(deps, actor.orgId, docId);
  await assertDocShareManage(deps, actor, d);
  await deps.db
    .delete(docShares)
    .where(and(eq(docShares.orgId, actor.orgId), eq(docShares.docId, docId), eq(docShares.userId, targetUserId)));
  return getDocShares(deps, actor, docId);
}
