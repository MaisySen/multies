import { and, desc, eq, isNull, ne, or } from "drizzle-orm";
import type { AuthContext, Deps } from "../context";
import {
  chatChannels,
  chatMessages,
  complianceSearches,
  deals,
  docs,
  mailboxAccessLog,
  mailboxDelegationMeta,
  mailboxDelegations,
  mailboxes,
  members,
  messages,
  tasks,
  users,
} from "../db/schema";
import { newId } from "../lib/crypto";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import { containsText } from "../lib/like-search";
import { requirePerson } from "../lib/actor-kind";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { destroyForeignAppPasswords } from "./mailserver";
import { heldScope } from "./mail/archive-r111";
import { assertPlanFeature } from "./plans";
import { notify } from "./suite/notify";
import {
  COMPLIANCE_SCOPES,
  type ComplianceScope,
  type ComplianceSearchHit,
  type ComplianceSearchRecord,
  type OrphanMailboxItem,
  type WorkspaceDelegationItem,
} from "@/shared/admin-compliance";
import { hasWorkspacePermission } from "@/shared/roles";

type ComplianceActor = Pick<AuthContext, "orgId" | "userId" | "email" | "name" | "role" | "sessionId">;

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * Metadata-only workspace delegation inventory + orphaned personal mailboxes (PRIV1b/c).
 * Never exposes message content or snippets.
 */
export async function listWorkspaceDelegations(
  deps: Deps,
  auth: ComplianceActor,
): Promise<{ delegations: WorkspaceDelegationItem[]; orphans: OrphanMailboxItem[] }> {
  if (!hasWorkspacePermission(auth.role, "delegations.admin")) {
    throw forbidden("Only workspace owners, admins, and security admins can view workspace delegations.");
  }
  await assertPlanFeature(deps.db, auth.orgId, "delegation_admin");

  const [delRows, metaRows, personalBoxes, humanMembers] = await Promise.all([
    deps.db
      .select({
        mailboxId: mailboxDelegations.mailboxId,
        userId: mailboxDelegations.userId,
        level: mailboxDelegations.level,
        createdAt: mailboxDelegations.createdAt,
        address: mailboxes.address,
        ownerUserId: mailboxes.ownerUserId,
      })
      .from(mailboxDelegations)
      .innerJoin(mailboxes, eq(mailboxes.id, mailboxDelegations.mailboxId))
      .where(eq(mailboxDelegations.orgId, auth.orgId)),
    deps.db
      .select()
      .from(mailboxDelegationMeta)
      .where(eq(mailboxDelegationMeta.orgId, auth.orgId))
      .catch(() => [] as (typeof mailboxDelegationMeta.$inferSelect)[]),
    deps.db
      .select({
        id: mailboxes.id,
        address: mailboxes.address,
        displayName: mailboxes.displayName,
        ownerUserId: mailboxes.ownerUserId,
        status: mailboxes.status,
        usedBytes: mailboxes.usedBytes,
      })
      .from(mailboxes)
      .where(and(eq(mailboxes.orgId, auth.orgId), eq(mailboxes.personal, true))),
    deps.db
      .select({ userId: members.userId, name: users.name, email: users.email })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(and(eq(members.organizationId, auth.orgId), eq(members.kind, "human"))),
  ]);

  const memberIds = new Set(humanMembers.map((m) => m.userId));
  const lookupIds = [...new Set([...delRows.flatMap((d) => [d.userId, ...(d.ownerUserId ? [d.ownerUserId] : [])]), ...humanMembers.map((m) => m.userId)])];
  const userRows = lookupIds.length
    ? await deps.db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inIds(users.id, lookupIds))
    : [];
  const userMap = new Map(userRows.map((u) => [u.id, u]));
  const metaMap = new Map(metaRows.map((m) => [`${m.mailboxId}:${m.userId}`, m]));

  const delegations: WorkspaceDelegationItem[] = delRows.map((d) => {
    const owner = d.ownerUserId ? userMap.get(d.ownerUserId) : undefined;
    const delegate = userMap.get(d.userId);
    const meta = metaMap.get(`${d.mailboxId}:${d.userId}`);
    return {
      mailboxId: d.mailboxId,
      mailboxAddress: d.address,
      ownerUserId: d.ownerUserId ?? null,
      ownerName: owner?.name ?? null,
      ownerEmail: owner?.email ?? null,
      ownerActive: !!d.ownerUserId && memberIds.has(d.ownerUserId),
      delegateUserId: d.userId,
      delegateName: delegate?.name ?? "Unknown user",
      delegateEmail: delegate?.email ?? "",
      level: d.level,
      createdAt: new Date(d.createdAt).toISOString(),
      expiresAt: meta?.expiresAt ? new Date(meta.expiresAt).toISOString() : null,
      note: meta?.note ?? null,
    };
  });

  const orphans: OrphanMailboxItem[] = personalBoxes
    .filter((b) => !b.ownerUserId || !memberIds.has(b.ownerUserId))
    .map((b) => ({
      mailboxId: b.id,
      address: b.address,
      displayName: b.displayName,
      formerOwnerUserId: b.ownerUserId ?? null,
      status: b.status,
      usedBytes: b.usedBytes,
    }));

  return { delegations, orphans };
}

export async function adminRevokeDelegation(
  deps: Deps,
  auth: ComplianceActor,
  mailboxId: string,
  delegateUserId: string,
  ip?: string | null,
) {
  requirePerson(auth, "Revoking a delegation");
  if (!hasWorkspacePermission(auth.role, "delegations.admin")) {
    throw forbidden("Only workspace owners, admins, and security admins can revoke delegations.");
  }
  await assertPlanFeature(deps.db, auth.orgId, "delegation_admin");

  const mb = await deps.db
    .select({ id: mailboxes.id, address: mailboxes.address, ownerUserId: mailboxes.ownerUserId })
    .from(mailboxes)
    .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.orgId, auth.orgId)))
    .get();
  if (!mb) throw notFound("Mailbox");

  const gone = await deps.db
    .delete(mailboxDelegations)
    .where(
      and(
        eq(mailboxDelegations.orgId, auth.orgId),
        eq(mailboxDelegations.mailboxId, mailboxId),
        eq(mailboxDelegations.userId, delegateUserId),
      ),
    )
    .returning({ userId: mailboxDelegations.userId });
  if (!gone.length) throw notFound("Delegation");

  await deps.db
    .delete(mailboxDelegationMeta)
    .where(and(eq(mailboxDelegationMeta.mailboxId, mailboxId), eq(mailboxDelegationMeta.userId, delegateUserId)))
    .catch(() => undefined);

  await destroyForeignAppPasswords(deps, auth.orgId, mailboxId).catch(() => undefined);
  await deps.db.insert(mailboxAccessLog).values({
    id: newId("mal"),
    orgId: auth.orgId,
    mailboxId,
    actorUserId: auth.userId,
    actorEmail: auth.email ?? null,
    action: "share_revoked",
    targetId: delegateUserId,
    device: "web",
  });

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "delegation.admin_revoked",
    targetType: "mailbox",
    targetId: mailboxId,
    metadata: { address: mb.address, delegateUserId },
    ip,
  });

  if (mb.ownerUserId && mb.ownerUserId !== auth.userId) {
    await notify(deps, auth.orgId, mb.ownerUserId, {
      type: "security.delegation_revoked",
      entityType: "mailbox",
      entityId: mailboxId,
      title: `An admin revoked a mailbox share on ${mb.address}.`,
      actorName: auth.email ?? null,
    }).catch(() => undefined);
  }

  return { ok: true };
}

export async function reassignOrphanMailbox(
  deps: Deps,
  auth: ComplianceActor,
  mailboxId: string,
  input: { mode: "assign_owner" | "convert_shared"; ownerUserId?: string },
  ip?: string | null,
) {
  requirePerson(auth, "Reassigning an orphan mailbox");
  if (!hasWorkspacePermission(auth.role, "delegations.admin")) {
    throw forbidden("Only workspace owners, admins, and security admins can reassign orphaned mailboxes.");
  }
  await assertPlanFeature(deps.db, auth.orgId, "delegation_admin");

  const mb = await deps.db
    .select()
    .from(mailboxes)
    .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.orgId, auth.orgId)))
    .get();
  if (!mb || !mb.personal) throw notFound("Orphan personal mailbox");

  if (mb.ownerUserId) {
    const activeOwner = await deps.db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, auth.orgId), eq(members.userId, mb.ownerUserId), eq(members.kind, "human")))
      .get();
    if (activeOwner) {
      throw conflict("This personal mailbox still belongs to an active member. Only orphaned personal mailboxes can be reassigned.");
    }
  }

  if (input.mode === "assign_owner") {
    const targetId = input.ownerUserId?.trim();
    if (!targetId) throw badRequest("Pick an active member to own this mailbox.");
    const member = await deps.db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.organizationId, auth.orgId), eq(members.userId, targetId), eq(members.kind, "human")))
      .get();
    if (!member) throw badRequest("The chosen owner must be an active member of this workspace.");

    await deps.db.update(mailboxes).set({ ownerUserId: targetId }).where(eq(mailboxes.id, mb.id));
    await audit(deps.db, {
      orgId: auth.orgId,
      actorUserId: auth.userId,
      actorEmail: auth.email,
      action: "mailbox.orphan_reassigned",
      targetType: "mailbox",
      targetId: mb.id,
      metadata: { address: mb.address, previousOwnerUserId: mb.ownerUserId, newOwnerUserId: targetId },
      ip,
    });
    await notify(deps, auth.orgId, targetId, {
      type: "security.mailbox_assigned",
      entityType: "mailbox",
      entityId: mb.id,
      title: `You are now the owner of ${mb.address}.`,
      actorName: auth.email ?? null,
    }).catch(() => undefined);
    return { ok: true, personal: true, ownerUserId: targetId };
  }

  await deps.db.update(mailboxes).set({ personal: false, ownerUserId: null }).where(eq(mailboxes.id, mb.id));
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "mailbox.orphan_converted_shared",
    targetType: "mailbox",
    targetId: mb.id,
    metadata: { address: mb.address, previousOwnerUserId: mb.ownerUserId },
    ip,
  });
  return { ok: true, personal: false, ownerUserId: null };
}

export interface ComplianceSearchInput {
  query: string;
  reason: string;
  matterRef?: string | null;
  scopes?: ComplianceScope[];
  includePersonal?: boolean;
  limit?: number;
}

async function executeSearchQueries(
  deps: Deps,
  orgId: string,
  q: string,
  scopes: ComplianceScope[],
  includePersonal: boolean,
  limit: number,
  holds: Awaited<ReturnType<typeof heldScope>>,
): Promise<ComplianceSearchHit[]> {
  const hits: ComplianceSearchHit[] = [];

  if (scopes.includes("mail")) {
    const mailRows = await deps.db
      .select({
        id: messages.id,
        mailboxId: messages.mailboxId,
        address: mailboxes.address,
        personal: mailboxes.personal,
        subject: messages.subject,
        snippet: messages.snippet,
        fromAddress: messages.fromAddress,
        date: messages.date,
        sentByUserId: messages.sentByUserId,
      })
      .from(messages)
      .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
      .where(
        and(
          eq(messages.orgId, orgId),
          ne(messages.folder, "drafts"),
          includePersonal ? undefined : eq(mailboxes.personal, false),
          or(
            containsText(messages.subject, q),
            containsText(messages.snippet, q),
            containsText(messages.fromAddress, q),
            containsText(messages.text, q),
          ),
        ),
      )
      .orderBy(desc(messages.date))
      .limit(limit);

    for (const r of mailRows) {
      hits.push({
        id: r.id,
        scope: "mail",
        title: r.subject || "(no subject)",
        snippet: r.snippet,
        sourceLabel: `${r.address} (from ${r.fromAddress})`,
        personal: !!r.personal,
        mailboxId: r.mailboxId,
        createdAt: new Date(r.date).toISOString(),
        held: holds.mailboxIds.includes(r.mailboxId) || (!!r.sentByUserId && holds.userIds.includes(r.sentByUserId)),
      });
    }
  }

  if (scopes.includes("tasks")) {
    const taskRows = await deps.db
      .select({
        id: tasks.id,
        number: tasks.number,
        title: tasks.title,
        notes: tasks.notes,
        status: tasks.status,
        createdAt: tasks.createdAt,
      })
      .from(tasks)
      .where(and(eq(tasks.orgId, orgId), isNull(tasks.deletedAt), or(containsText(tasks.title, q), containsText(tasks.notes, q))))
      .orderBy(desc(tasks.updatedAt))
      .limit(limit);
    for (const t of taskRows) {
      hits.push({
        id: t.id,
        scope: "tasks",
        title: `#${t.number} ${t.title}`,
        snippet: t.notes.slice(0, 220),
        sourceLabel: `Task (${t.status})`,
        personal: false,
        createdAt: new Date(t.createdAt).toISOString(),
      });
    }
  }

  if (scopes.includes("docs")) {
    const docRows = await deps.db
      .select({
        id: docs.id,
        title: docs.title,
        plainText: docs.plainText,
        kind: docs.kind,
        createdAt: docs.createdAt,
      })
      .from(docs)
      .where(and(eq(docs.orgId, orgId), isNull(docs.deletedAt), or(containsText(docs.title, q), containsText(docs.plainText, q))))
      .orderBy(desc(docs.updatedAt))
      .limit(limit);
    for (const d of docRows) {
      hits.push({
        id: d.id,
        scope: "docs",
        title: d.title || "Untitled doc",
        snippet: d.plainText.slice(0, 220),
        sourceLabel: `Doc (${d.kind})`,
        personal: false,
        createdAt: new Date(d.createdAt).toISOString(),
      });
    }
  }

  if (scopes.includes("chat")) {
    const chatRows = await deps.db
      .select({
        id: chatMessages.id,
        body: chatMessages.body,
        authorName: chatMessages.authorName,
        channelName: chatChannels.name,
        channelKind: chatChannels.kind,
        isPrivate: chatChannels.isPrivate,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .innerJoin(chatChannels, eq(chatChannels.id, chatMessages.channelId))
      .where(
        and(
          eq(chatMessages.orgId, orgId),
          isNull(chatMessages.deletedAt),
          includePersonal ? undefined : and(eq(chatChannels.kind, "channel"), eq(chatChannels.isPrivate, false)),
          containsText(chatMessages.body, q),
        ),
      )
      .orderBy(desc(chatMessages.createdAt))
      .limit(limit);
    for (const m of chatRows) {
      hits.push({
        id: m.id,
        scope: "chat",
        title: m.channelKind === "dm" ? `Direct message from ${m.authorName}` : `#${m.channelName || "channel"}`,
        snippet: m.body.slice(0, 220),
        sourceLabel: `Chat (${m.authorName})`,
        personal: m.channelKind === "dm" || !!m.isPrivate,
        createdAt: new Date(m.createdAt).toISOString(),
      });
    }
  }

  if (scopes.includes("deals")) {
    const dealRows = await deps.db
      .select({
        id: deals.id,
        title: deals.title,
        stage: deals.stage,
        closeReason: deals.closeReason,
        createdAt: deals.createdAt,
      })
      .from(deals)
      .where(and(eq(deals.orgId, orgId), isNull(deals.deletedAt), or(containsText(deals.title, q), containsText(deals.closeReason, q))))
      .orderBy(desc(deals.updatedAt))
      .limit(limit);
    for (const d of dealRows) {
      hits.push({
        id: d.id,
        scope: "deals",
        title: d.title,
        snippet: d.closeReason ?? `Stage: ${d.stage}`,
        sourceLabel: `Deal (${d.stage})`,
        personal: false,
        createdAt: new Date(d.createdAt).toISOString(),
      });
    }
  }

  return hits.slice(0, limit);
}

export async function runComplianceSearch(
  deps: Deps,
  auth: ComplianceActor,
  input: ComplianceSearchInput,
  ip?: string | null,
): Promise<{ search: ComplianceSearchRecord; hits: ComplianceSearchHit[] }> {
  requirePerson(auth, "Running a compliance search");
  if (!hasWorkspacePermission(auth.role, "security.compliance.search")) {
    throw forbidden("Only the workspace owner or a security admin can run compliance eDiscovery searches.");
  }
  await assertPlanFeature(deps.db, auth.orgId, "compliance_search");

  const reason = input.reason.trim();
  if (reason.length < 10) {
    throw badRequest("Enter a documented compliance reason or case justification (at least 10 characters).");
  }
  const queryText = input.query.trim();
  if (!queryText) throw badRequest("Enter keywords to search.");

  const scopes = [...new Set((input.scopes?.length ? input.scopes : ["mail", "tasks", "docs", "chat"]) as ComplianceScope[])].filter(
    (s) => COMPLIANCE_SCOPES.includes(s),
  );
  if (!scopes.length) throw badRequest("Choose at least one workspace scope to search.");

  const includePersonal = !!input.includePersonal;
  const limit = Math.min(100, Math.max(1, input.limit ?? 50));
  const holds = await heldScope(deps, auth.orgId);
  const hits = await executeSearchQueries(deps, auth.orgId, queryText, scopes, includePersonal, limit, holds);

  const searchId = newId("cmp");
  const touchedPersonalBoxIds = [...new Set(hits.filter((h) => h.personal && h.mailboxId).map((h) => h.mailboxId!))];
  const notifiedOwnerIds: string[] = [];

  if (includePersonal && touchedPersonalBoxIds.length) {
    const owners = await deps.db
      .select({ id: mailboxes.id, address: mailboxes.address, ownerUserId: mailboxes.ownerUserId })
      .from(mailboxes)
      .where(and(eq(mailboxes.orgId, auth.orgId), inIds(mailboxes.id, touchedPersonalBoxIds)));
    for (const mb of owners) {
      await deps.db.insert(mailboxAccessLog).values({
        id: newId("mal"),
        orgId: auth.orgId,
        mailboxId: mb.id,
        actorUserId: auth.userId,
        actorEmail: auth.email ?? null,
        action: "compliance_search",
        targetId: searchId,
        device: "web",
      });
      if (mb.ownerUserId && !notifiedOwnerIds.includes(mb.ownerUserId)) {
        notifiedOwnerIds.push(mb.ownerUserId);
        await notify(deps, auth.orgId, mb.ownerUserId, {
          type: "security.compliance_search",
          entityType: "mailbox",
          entityId: mb.id,
          title: `Compliance search on ${mb.address} by ${auth.email || auth.name}: ${reason.slice(0, 120)}`,
          actorName: auth.email ?? null,
        }).catch(() => undefined);
      }
    }
  }

  const createdAt = deps.now().getTime();
  const matterRef = input.matterRef?.trim().slice(0, 80) || null;
  await deps.db.insert(complianceSearches).values({
    id: searchId,
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email ?? "",
    reason: reason.slice(0, 500),
    matterRef,
    queryText: queryText.slice(0, 200),
    scopesJson: JSON.stringify(scopes),
    includePersonal,
    resultCount: hits.length,
    affectedMailboxIdsJson: JSON.stringify(touchedPersonalBoxIds),
    notifiedOwnersJson: JSON.stringify(notifiedOwnerIds),
    createdAt,
  });

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "compliance.search.executed",
    targetType: "compliance_search",
    targetId: searchId,
    metadata: {
      reason: reason.slice(0, 200),
      matterRef,
      scopes,
      includePersonal,
      resultCount: hits.length,
      notifiedOwners: notifiedOwnerIds.length,
    },
    ip,
  });

  return {
    search: {
      id: searchId,
      actorUserId: auth.userId,
      actorEmail: auth.email ?? "",
      reason,
      matterRef,
      queryText,
      scopes,
      includePersonal,
      resultCount: hits.length,
      affectedMailboxIds: touchedPersonalBoxIds,
      notifiedOwners: notifiedOwnerIds,
      createdAt: new Date(createdAt).toISOString(),
    },
    hits,
  };
}

export async function listComplianceSearches(deps: Deps, auth: ComplianceActor): Promise<ComplianceSearchRecord[]> {
  if (!hasWorkspacePermission(auth.role, "security.compliance.search")) {
    throw forbidden("Only the workspace owner or a security admin can view compliance search history.");
  }
  await assertPlanFeature(deps.db, auth.orgId, "compliance_search");

  const rows = await deps.db
    .select()
    .from(complianceSearches)
    .where(eq(complianceSearches.orgId, auth.orgId))
    .orderBy(desc(complianceSearches.createdAt))
    .limit(50);

  return rows.map((r) => ({
    id: r.id,
    actorUserId: r.actorUserId,
    actorEmail: r.actorEmail,
    reason: r.reason,
    matterRef: r.matterRef ?? null,
    queryText: r.queryText,
    scopes: JSON.parse(r.scopesJson) as ComplianceScope[],
    includePersonal: !!r.includePersonal,
    resultCount: r.resultCount,
    affectedMailboxIds: JSON.parse(r.affectedMailboxIdsJson) as string[],
    notifiedOwners: JSON.parse(r.notifiedOwnersJson) as string[],
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

export async function exportComplianceSearch(
  deps: Deps,
  auth: ComplianceActor,
  searchId: string,
  format: "csv" | "json",
  ip?: string | null,
) {
  if (!hasWorkspacePermission(auth.role, "security.compliance.search")) {
    throw forbidden("Only the workspace owner or a security admin can export compliance search results.");
  }
  await assertPlanFeature(deps.db, auth.orgId, "compliance_search");

  const row = await deps.db
    .select()
    .from(complianceSearches)
    .where(and(eq(complianceSearches.id, searchId), eq(complianceSearches.orgId, auth.orgId)))
    .get();
  if (!row) throw notFound("Compliance search");

  const scopes = JSON.parse(row.scopesJson) as ComplianceScope[];
  const holds = await heldScope(deps, auth.orgId);
  const hits = await executeSearchQueries(deps, auth.orgId, row.queryText, scopes, !!row.includePersonal, 100, holds);

  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "compliance.search.exported",
    targetType: "compliance_search",
    targetId: searchId,
    metadata: { format, resultCount: hits.length, matterRef: row.matterRef },
    ip,
  });

  if (format === "json") {
    return {
      contentType: "application/json; charset=utf-8",
      filename: `compliance-${searchId}.json`,
      body: JSON.stringify(
        {
          searchId: row.id,
          matterRef: row.matterRef,
          reason: row.reason,
          query: row.queryText,
          scopes,
          includePersonal: !!row.includePersonal,
          executedBy: row.actorEmail,
          executedAt: new Date(row.createdAt).toISOString(),
          hits,
        },
        null,
        2,
      ),
    };
  }

  const lines = [
    ["search_id", "matter_ref", "reason", "scope", "personal", "held", "title", "source", "created_at", "snippet"].join(","),
    ...hits.map((h) =>
      [row.id, row.matterRef ?? "", row.reason, h.scope, h.personal ? "yes" : "no", h.held ? "yes" : "no", h.title, h.sourceLabel, h.createdAt, h.snippet]
        .map(csvCell)
        .join(","),
    ),
  ];
  return {
    contentType: "text/csv; charset=utf-8",
    filename: `compliance-${searchId}.csv`,
    body: lines.join("\r\n"),
  };
}
