import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import type { AuthContext, Deps } from "../context";
import {
  agents, agentTriggers, apiKeys, automations, flows, incomingHooks, mailboxes, members, oauthClients, oauthGrants, teamaiRoutines, users, webhookEndpoints, workSyncConnections,
} from "../db/schema";
import { forbidden, HttpError, notFound } from "../lib/errors";
import { scopeChips } from "../lib/api-scopes";
import { inIds } from "../lib/sql-chunks";
import { audit } from "./audit";
import { deleteApiKey } from "./developer/api-keys";
import { revokeGrant } from "./developer/oauth";

export type AiControlKind =
  | "agent"
  | "agent_member"
  | "api_key"
  | "oauth_app"
  | "flow"
  | "rule"
  | "trigger"
  | "ai_routine"
  | "work_sync"
  | "webhook"
  | "incoming_hook";

export interface AiControlItem {
  id: string;
  kind: AiControlKind;
  name: string;
  subtitle: string;
  owner: string | null;
  scope: string;
  lastActionAt: string | null;
  createdAt: string;
  active: boolean;
  pauseMode: "toggle" | "revoke";
  href: string;
}

export interface AiControlSummary {
  items: AiControlItem[];
  counts: {
    total: number;
    active: number;
    paused: number;
    agents: number;
    keysAndOauth: number;
    flowsAndRules: number;
    triggers: number;
    aiRoutines: number;
    workSync?: number;
    webhooks: number;
  };
  canManage: boolean;
}

const iso = (d: Date | string | null | undefined): string | null => {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
};

const isAdmin = (auth: Pick<AuthContext, "role">) => auth.role === "owner" || auth.role === "admin";

const KIND_LIST: readonly AiControlKind[] = [
  "agent", "agent_member", "api_key", "oauth_app", "flow", "rule", "trigger", "ai_routine", "work_sync", "webhook", "incoming_hook",
];

export function isAiControlKind(v: string): v is AiControlKind {
  return (KIND_LIST as readonly string[]).includes(v);
}

/**
 * MPLAT-32: aggregates every agent inbox, AI agent member, API key, connected OAuth AI app,
 * automation flow, automation rule, agent trigger, and webhook into one control inventory.
 */
export async function listAiControl(deps: Deps, auth: Pick<AuthContext, "orgId" | "userId" | "role">): Promise<AiControlSummary> {
  const { db } = deps;
  const orgId = auth.orgId;
  const [
    agentRows,
    agentMemberRows,
    keyRows,
    grantRows,
    flowRows,
    ruleRows,
    triggerRows,
    routineRows,
    workSyncRows,
    webhookRows,
    hookRows,
  ] = await Promise.all([
    db.select({ a: agents, address: mailboxes.address })
      .from(agents).innerJoin(mailboxes, eq(mailboxes.id, agents.mailboxId))
      .where(eq(agents.orgId, orgId)).orderBy(desc(agents.createdAt)).limit(200).all(),
    db.select({ m: members, name: users.name, email: users.email })
      .from(members).innerJoin(users, eq(users.id, members.userId))
      .where(and(eq(members.organizationId, orgId), eq(members.kind, "agent"))).orderBy(desc(members.createdAt)).limit(200).all(),
    db.select().from(apiKeys).where(eq(apiKeys.orgId, orgId)).orderBy(desc(apiKeys.createdAt)).limit(200).all(),
    db.select({ g: oauthGrants, clientName: oauthClients.name, userName: users.name, userEmail: users.email })
      .from(oauthGrants)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
      .innerJoin(users, eq(users.id, oauthGrants.userId))
      .where(and(eq(oauthGrants.orgId, orgId), isNull(oauthGrants.revokedAt), isNotNull(oauthGrants.codeUsedAt)))
      .orderBy(desc(oauthGrants.createdAt)).limit(200).all(),
    db.select().from(flows).where(eq(flows.orgId, orgId)).orderBy(desc(flows.createdAt)).limit(200).all(),
    db.select().from(automations).where(eq(automations.orgId, orgId)).orderBy(desc(automations.createdAt)).limit(200).all(),
    db.select().from(agentTriggers).where(eq(agentTriggers.orgId, orgId)).orderBy(desc(agentTriggers.createdAt)).limit(200).all(),
    db.select().from(teamaiRoutines).where(eq(teamaiRoutines.orgId, orgId)).orderBy(desc(teamaiRoutines.createdAt)).limit(200).all(),
    db.select().from(workSyncConnections).where(eq(workSyncConnections.orgId, orgId)).orderBy(desc(workSyncConnections.createdAt)).limit(200).all(),
    db.select().from(webhookEndpoints).where(eq(webhookEndpoints.orgId, orgId)).orderBy(desc(webhookEndpoints.createdAt)).limit(200).all(),
    db.select().from(incomingHooks).where(eq(incomingHooks.orgId, orgId)).orderBy(desc(incomingHooks.createdAt)).limit(200).all(),
  ]);

  const ownerIds = new Set<string>();
  for (const r of agentRows) if (r.a.createdByUserId) ownerIds.add(r.a.createdByUserId);
  for (const k of keyRows) if (k.createdByUserId) ownerIds.add(k.createdByUserId);
  for (const t of triggerRows) if (t.agentUserId) ownerIds.add(t.agentUserId);
  for (const rt of routineRows) if (rt.ownerUserId || rt.createdBy) ownerIds.add((rt.ownerUserId || rt.createdBy)!);
  for (const ws of workSyncRows) if (ws.createdBy) ownerIds.add(ws.createdBy);
  for (const h of hookRows) if (h.createdById) ownerIds.add(h.createdById);

  const userRows = ownerIds.size
    ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inIds(users.id, [...ownerIds])).all()
    : [];
  const ownerMap = new Map(userRows.map((u) => [u.id, u.name || u.email]));

  const items: AiControlItem[] = [
    ...agentRows.map(({ a, address }): AiControlItem => ({
      id: a.id,
      kind: "agent",
      name: a.name,
      subtitle: address,
      owner: a.createdByUserId ? ownerMap.get(a.createdByUserId) ?? null : null,
      scope: `Approval: ${a.approvalMode} (${a.sendCapDaily}/day)`,
      lastActionAt: null,
      createdAt: iso(a.createdAt) ?? new Date(0).toISOString(),
      active: a.status === "active",
      pauseMode: "toggle",
      href: `/app/agents/${encodeURIComponent(a.id)}`,
    })),
    ...agentMemberRows.map(({ m, name, email }): AiControlItem => ({
      id: m.userId,
      kind: "agent_member",
      name: name || email,
      subtitle: m.title || "AI agent member",
      owner: name || email,
      scope: "Agent member",
      lastActionAt: null,
      createdAt: iso(m.createdAt) ?? new Date(0).toISOString(),
      active: !m.disabledAt,
      pauseMode: "toggle",
      href: "/app/settings/team",
    })),
    ...keyRows.map((k): AiControlItem => ({
      id: k.id,
      kind: "api_key",
      name: `${k.name} (${k.prefix}...)`,
      subtitle: k.agentId ? "Agent key" : "Workspace API key",
      owner: k.createdByUserId ? ownerMap.get(k.createdByUserId) ?? null : null,
      scope: scopeChips(k.scope).join(", "),
      lastActionAt: iso(k.lastUsedAt),
      createdAt: iso(k.createdAt) ?? new Date(0).toISOString(),
      active: true,
      pauseMode: "revoke",
      href: k.agentId ? `/app/agents/${encodeURIComponent(k.agentId)}` : "/app/settings/developers",
    })),
    ...grantRows.map(({ g, clientName, userName, userEmail }): AiControlItem => ({
      id: g.id,
      kind: "oauth_app",
      name: clientName,
      subtitle: "Connected OAuth MCP app",
      owner: userName || userEmail,
      scope: scopeChips(g.scope).join(", "),
      lastActionAt: iso(g.lastUsedAt),
      createdAt: iso(g.createdAt) ?? new Date(0).toISOString(),
      active: true,
      pauseMode: "revoke",
      href: "/app/settings/developers",
    })),
    ...flowRows.map((f): AiControlItem => ({
      id: f.id,
      kind: "flow",
      name: f.name,
      subtitle: `Flow (${f.triggerKind})`,
      owner: null,
      scope: `${f.runCount} runs`,
      lastActionAt: iso(f.lastRunAt),
      createdAt: iso(f.createdAt) ?? new Date(0).toISOString(),
      active: !!f.enabled,
      pauseMode: "toggle",
      href: `/app/automations/flows/${encodeURIComponent(f.id)}`,
    })),
    ...ruleRows.map((r): AiControlItem => ({
      id: r.id,
      kind: "rule",
      name: r.name,
      subtitle: `Rule (${r.trigger} -> ${r.action})`,
      owner: null,
      scope: `${r.runCount} runs`,
      lastActionAt: iso(r.lastRunAt),
      createdAt: iso(r.createdAt) ?? new Date(0).toISOString(),
      active: !!r.enabled,
      pauseMode: "toggle",
      href: "/app/automations/rules",
    })),
    ...triggerRows.map((t): AiControlItem => ({
      id: t.id,
      kind: "trigger",
      name: t.name,
      subtitle: t.kind === "webhook" ? "Webhook trigger" : "Scheduled trigger",
      owner: ownerMap.get(t.agentUserId) ?? null,
      scope: `${t.fireCount} fires`,
      lastActionAt: iso(t.lastFiredAt),
      createdAt: iso(t.createdAt) ?? new Date(0).toISOString(),
      active: !!t.enabled,
      pauseMode: "toggle",
      href: "/app/settings/team",
    })),
    ...routineRows.map((rt): AiControlItem => ({
      id: rt.id,
      kind: "ai_routine",
      name: rt.name,
      subtitle: `Workspace AI routine (${rt.trigger})`,
      owner: (rt.ownerUserId || rt.createdBy ? ownerMap.get((rt.ownerUserId || rt.createdBy)!) ?? null : null) || rt.createdByName || null,
      scope: `${rt.budgetDailyUnits} units/day (${rt.reviewMode})`,
      lastActionAt: iso(rt.lastRunAt != null ? new Date(rt.lastRunAt) : null),
      createdAt: iso(rt.createdAt != null ? new Date(rt.createdAt) : null) ?? new Date(0).toISOString(),
      active: rt.enabled === 1,
      pauseMode: "toggle",
      href: "/app/ai?tab=schedules",
    })),
    ...webhookRows.map((w): AiControlItem => {
      let events = "Custom";
      try {
        const parsed = JSON.parse(w.events) as string[];
        if (Array.isArray(parsed) && parsed.length) events = parsed.slice(0, 3).join(", ") + (parsed.length > 3 ? ` +${parsed.length - 3}` : "");
      } catch { /* fallback */ }
      return {
        id: w.id,
        kind: "webhook",
        name: w.description || w.connector || w.url,
        subtitle: w.url,
        owner: null,
        scope: events,
        lastActionAt: null,
        createdAt: iso(w.createdAt) ?? new Date(0).toISOString(),
        active: !!w.enabled,
        pauseMode: "toggle",
        href: "/app/settings/apps/webhooks",
      };
    }),
    ...hookRows.map((h): AiControlItem => ({
      id: h.id,
      kind: "incoming_hook",
      name: h.name,
      subtitle: `Incoming hook (${h.action})`,
      owner: h.createdById ? ownerMap.get(h.createdById) ?? null : null,
      scope: `${h.callCount} calls`,
      lastActionAt: iso(h.lastCalledAt),
      createdAt: iso(h.createdAt) ?? new Date(0).toISOString(),
      active: !!h.enabled,
      pauseMode: "toggle",
      href: "/app/settings/apps/webhooks",
    })),
    ...workSyncRows.map((ws): AiControlItem => ({
      id: ws.id,
      kind: "work_sync",
      name: ws.name,
      subtitle: `Work sync (${ws.provider === "clickup" ? "ClickUp" : "Notion"})`,
      owner: ws.createdBy ? ownerMap.get(ws.createdBy) ?? null : null,
      scope: `Source ${ws.sourceId}`,
      lastActionAt: iso(ws.lastSyncedAt != null ? new Date(ws.lastSyncedAt) : null),
      createdAt: iso(new Date(ws.createdAt)) ?? new Date(0).toISOString(),
      active: ws.status === "active",
      pauseMode: "toggle",
      href: "/app/settings/apps#work-sync",
    })),
  ];

  const active = items.filter((i) => i.active).length;
  return {
    items,
    counts: {
      total: items.length,
      active,
      paused: items.length - active,
      agents: agentRows.length + agentMemberRows.length,
      keysAndOauth: keyRows.length + grantRows.length,
      flowsAndRules: flowRows.length + ruleRows.length,
      triggers: triggerRows.length,
      aiRoutines: routineRows.length,
      workSync: workSyncRows.length,
      webhooks: webhookRows.length + hookRows.length,
    },
    canManage: isAdmin(auth),
  };
}

/** Pauses, resumes, or revokes a single automation or AI item (owner/admin only). */
export async function toggleAiControlItem(deps: Deps, auth: Pick<AuthContext, "orgId" | "userId" | "email" | "role">, kind: AiControlKind, id: string, active: boolean, ip?: string) {
  if (!isAdmin(auth)) throw forbidden("Only owners and admins can change AI and automation controls.");
  const { db } = deps;
  const orgId = auth.orgId;
  const now = deps.now();

  switch (kind) {
    case "agent": {
      const row = await db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, id), eq(agents.orgId, orgId))).get();
      if (!row) throw notFound("Agent");
      await db.update(agents).set({ status: active ? "active" : "paused" }).where(eq(agents.id, row.id));
      break;
    }
    case "agent_member": {
      const row = await db.select({ id: members.id }).from(members).where(and(eq(members.organizationId, orgId), eq(members.userId, id), eq(members.kind, "agent"))).get();
      if (!row) throw notFound("Agent member");
      await db.update(members).set({ disabledAt: active ? null : now }).where(eq(members.id, row.id));
      break;
    }
    case "flow": {
      const row = await db.select({ id: flows.id }).from(flows).where(and(eq(flows.id, id), eq(flows.orgId, orgId))).get();
      if (!row) throw notFound("Flow");
      await db.update(flows).set({ enabled: active, updatedAt: now }).where(eq(flows.id, row.id));
      break;
    }
    case "rule": {
      const row = await db.select({ id: automations.id }).from(automations).where(and(eq(automations.id, id), eq(automations.orgId, orgId))).get();
      if (!row) throw notFound("Automation rule");
      await db.update(automations).set({ enabled: active, updatedAt: now }).where(eq(automations.id, row.id));
      break;
    }
    case "trigger": {
      const row = await db.select({ id: agentTriggers.id }).from(agentTriggers).where(and(eq(agentTriggers.id, id), eq(agentTriggers.orgId, orgId))).get();
      if (!row) throw notFound("Agent trigger");
      await db.update(agentTriggers).set({ enabled: active, updatedAt: now }).where(eq(agentTriggers.id, row.id));
      break;
    }
    case "ai_routine": {
      const row = await db.select({ id: teamaiRoutines.id }).from(teamaiRoutines).where(and(eq(teamaiRoutines.id, id), eq(teamaiRoutines.orgId, orgId))).get();
      if (!row) throw notFound("AI routine");
      await db.update(teamaiRoutines).set({ enabled: active ? 1 : 0, pausedReason: active ? null : "Paused from AI Control", updatedAt: now.getTime() }).where(eq(teamaiRoutines.id, row.id));
      break;
    }
    case "webhook": {
      const row = await db.select({ id: webhookEndpoints.id }).from(webhookEndpoints).where(and(eq(webhookEndpoints.id, id), eq(webhookEndpoints.orgId, orgId))).get();
      if (!row) throw notFound("Webhook endpoint");
      await db.update(webhookEndpoints).set({ enabled: active }).where(eq(webhookEndpoints.id, row.id));
      break;
    }
    case "incoming_hook": {
      const row = await db.select({ id: incomingHooks.id }).from(incomingHooks).where(and(eq(incomingHooks.id, id), eq(incomingHooks.orgId, orgId))).get();
      if (!row) throw notFound("Incoming hook");
      await db.update(incomingHooks).set({ enabled: active }).where(eq(incomingHooks.id, row.id));
      break;
    }
    case "work_sync": {
      const row = await db.select({ id: workSyncConnections.id }).from(workSyncConnections).where(and(eq(workSyncConnections.id, id), eq(workSyncConnections.orgId, orgId))).get();
      if (!row) throw notFound("Work sync connection");
      await db.update(workSyncConnections).set({ status: active ? "active" : "paused", updatedAt: now.getTime() }).where(eq(workSyncConnections.id, row.id));
      break;
    }
    case "api_key": {
      if (active) throw new HttpError(422, "validation_failed", "Revoked API keys cannot be re-enabled.");
      await deleteApiKey(deps, orgId, id);
      break;
    }
    case "oauth_app": {
      if (active) throw new HttpError(422, "validation_failed", "Disconnected OAuth apps must sign in again.");
      await revokeGrant(deps, auth, id);
      break;
    }
  }

  await audit(db, {
    orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "ai_control.item_updated",
    targetType: kind,
    targetId: id,
    metadata: { active },
    ip,
  });
  return { ok: true, kind, id, active };
}

/** Emergency stop: pauses all active agent inboxes, agent members, flows, rules, triggers, and webhooks (MPLAT-32). */
export async function pauseAllAiControl(deps: Deps, auth: Pick<AuthContext, "orgId" | "userId" | "email" | "role">, ip?: string) {
  if (!isAdmin(auth)) throw forbidden("Only owners and admins can pause workspace automation.");
  const { db } = deps;
  const orgId = auth.orgId;
  const now = deps.now();

  const [a, am, f, r, t, rt, w, h, ws] = await Promise.all([
    db.update(agents).set({ status: "paused" }).where(and(eq(agents.orgId, orgId), eq(agents.status, "active"))).returning({ id: agents.id }),
    db.update(members).set({ disabledAt: now }).where(and(eq(members.organizationId, orgId), eq(members.kind, "agent"), isNull(members.disabledAt))).returning({ id: members.id }),
    db.update(flows).set({ enabled: false, updatedAt: now }).where(and(eq(flows.orgId, orgId), eq(flows.enabled, true))).returning({ id: flows.id }),
    db.update(automations).set({ enabled: false, updatedAt: now }).where(and(eq(automations.orgId, orgId), eq(automations.enabled, true))).returning({ id: automations.id }),
    db.update(agentTriggers).set({ enabled: false, updatedAt: now }).where(and(eq(agentTriggers.orgId, orgId), eq(agentTriggers.enabled, true))).returning({ id: agentTriggers.id }),
    db.update(teamaiRoutines).set({ enabled: 0, pausedReason: "Paused by Pause All", updatedAt: now.getTime() }).where(and(eq(teamaiRoutines.orgId, orgId), eq(teamaiRoutines.enabled, 1))).returning({ id: teamaiRoutines.id }),
    db.update(webhookEndpoints).set({ enabled: false }).where(and(eq(webhookEndpoints.orgId, orgId), eq(webhookEndpoints.enabled, true))).returning({ id: webhookEndpoints.id }),
    db.update(incomingHooks).set({ enabled: false }).where(and(eq(incomingHooks.orgId, orgId), eq(incomingHooks.enabled, true))).returning({ id: incomingHooks.id }),
    db.update(workSyncConnections).set({ status: "paused", updatedAt: now.getTime() }).where(and(eq(workSyncConnections.orgId, orgId), eq(workSyncConnections.status, "active"))).returning({ id: workSyncConnections.id }),
  ]);

  const paused = {
    agents: a.length,
    agentMembers: am.length,
    flows: f.length,
    rules: r.length,
    triggers: t.length,
    aiRoutines: rt.length,
    workSync: ws.length,
    webhooks: w.length,
    incomingHooks: h.length,
    total: a.length + am.length + f.length + r.length + t.length + rt.length + ws.length + w.length + h.length,
  };

  await audit(db, {
    orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "ai_control.pause_all",
    targetType: "organization",
    targetId: orgId,
    metadata: paused,
    ip,
  });

  return { paused };
}
