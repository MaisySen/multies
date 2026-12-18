import { and, count, eq, sql } from "drizzle-orm";
import type { DB } from "../db";
import { aliases, domains, invitations, mailboxes, members, orgAddons, organizations, usageCounters } from "../db/schema";
import { ADDONS, ADDON_ORDER, FORM_BURST_BUFFER_RATIO, PLANS, effectiveLimits, isAddonId, isPlanId, type AddonId, type AddonQuantities, type Plan, type PlanId, type PlanLimits } from "@/shared/plans";
import { planHasFeature, requiredPlanForFeature, type PlanFeature } from "@/shared/plan-features";
import { HttpError, notFound, planLimit } from "../lib/errors";

export async function getOrg(db: DB, orgId: string) {
  const org = await db.select().from(organizations).where(eq(organizations.id, orgId)).get();
  if (!org) throw notFound("Workspace");
  return org;
}

export async function getAddons(db: DB, orgId: string): Promise<AddonQuantities> {
  const rows = await db.select().from(orgAddons).where(eq(orgAddons.orgId, orgId));
  const out: AddonQuantities = {};
  for (const r of rows) if (isAddonId(r.addonId) && r.quantity > 0) out[r.addonId] = r.quantity;
  return out;
}

/** Replaces a workspace's add-ons (from the Stripe subscription, or instantly when billing is off). */
export async function setAddons(db: DB, orgId: string, addons: AddonQuantities) {
  await db.delete(orgAddons).where(eq(orgAddons.orgId, orgId));
  const rows = ADDON_ORDER.filter((id) => (addons[id] ?? 0) > 0).map((id) => ({ orgId, addonId: id, quantity: Math.min(addons[id]!, ADDONS[id].maxQuantity) }));
  if (rows.length) await db.insert(orgAddons).values(rows);
}

/**
 * PRIV1b (P19): the plan a workspace is treated as. An internal comp workspace counts as Business whatever the plan
 * column says; every read of organizations.plan that sets a limit or shows the plan goes through this.
 */
export function effectivePlanId(org: { plan?: string | null; compPlan?: boolean | number | null } | null | undefined): PlanId {
  if (org?.compPlan) return org.plan === "enterprise" || org.plan === "owner" ? org.plan : "business";
  return isPlanId(org?.plan) ? org.plan : "starter";
}

/** Throws 403 `plan_upgrade_required` when the workspace's effective plan lacks `feature`. */
export async function assertPlanFeature(db: DB, orgId: string, feature: PlanFeature): Promise<PlanId> {
  const org = await getOrg(db, orgId);
  const currentPlan = effectivePlanId(org);
  if (!planHasFeature(currentPlan, feature)) {
    const requiredPlan = requiredPlanForFeature(feature);
    throw new HttpError(403, "plan_upgrade_required", `Upgrade to ${PLANS[requiredPlan].name} to use this feature.`, {
      feature,
      requiredPlan,
      currentPlan,
    });
  }
  return currentPlan;
}

/** The workspace's plan with its add-ons applied to the limits. */
export async function getPlan(db: DB, orgId: string): Promise<Plan & { addons: AddonQuantities }> {
  const [org, addons] = await Promise.all([getOrg(db, orgId), getAddons(db, orgId)]);
  const base = PLANS[effectivePlanId(org)]; // PRIV1a: an internal comp workspace stays on Business whatever billing says
  return { ...base, limits: effectiveLimits(base, addons, org), addons };
}

/*
 * R40 deploy 3 (MB-199 CPU): the workspace row and its add-ons are read on most page loads (/api/org, /api/team,
 * the dashboard). Each D1 query costs the Worker about 1.5 to 2 ms of CPU on the free plan's 10 ms budget, so
 * signed in READ routes take them from a short per isolate copy. Any write through the API drops the workspace's
 * copy in this isolate (app.ts), so the person who changed it sees it at once and others within ORG_CACHE_MS.
 * Write paths and limit checks keep calling getOrg and getPlan, which always read the database. Memory only.
 */
export const ORG_CACHE_MS = 15_000;
type OrgRow = Awaited<ReturnType<typeof getOrg>>;
const orgCache = new Map<string, { until: number; org: OrgRow; addons: AddonQuantities }>();
export function forgetOrgCache(orgId?: string) { if (orgId) orgCache.delete(orgId); else orgCache.clear(); }
async function orgEntry(db: DB, orgId: string) {
  const now = Date.now();
  const hit = orgCache.get(orgId);
  if (hit && hit.until > now) return hit;
  const [org, addons] = await Promise.all([getOrg(db, orgId), getAddons(db, orgId)]);
  if (orgCache.size >= 2_000) orgCache.delete(orgCache.keys().next().value as string);
  const entry = { until: now + ORG_CACHE_MS, org, addons };
  orgCache.set(orgId, entry);
  return entry;
}
/** The cached workspace row if this isolate holds a fresh one, without reading the database. */
export function peekOrgCached(orgId: string): OrgRow | undefined {
  const hit = orgCache.get(orgId);
  return hit && hit.until > Date.now() ? hit.org : undefined;
}
/** The workspace row for a read route (a copy up to ORG_CACHE_MS old). */
export async function getOrgCached(db: DB, orgId: string): Promise<OrgRow> { return (await orgEntry(db, orgId)).org; }
/** getPlan for a read route (a copy up to ORG_CACHE_MS old). Never use it to enforce a limit. */
export async function getPlanCached(db: DB, orgId: string): Promise<Plan & { addons: AddonQuantities }> {
  const { org, addons } = await orgEntry(db, orgId);
  const base = PLANS[effectivePlanId(org)]; // PRIV1a: an internal comp workspace stays on Business whatever billing says
  return { ...base, limits: effectiveLimits(base, addons, org), addons };
}

/** "2026-10": metered allowances reset on the first of each month (UTC). */
export const periodOf = (now: Date) => now.toISOString().slice(0, 7);

export async function readCounter(db: DB, orgId: string, metric: string, now: Date) {
  const row = await db.select({ n: usageCounters.count }).from(usageCounters)
    .where(and(eq(usageCounters.orgId, orgId), eq(usageCounters.period, periodOf(now)), eq(usageCounters.metric, metric))).get();
  return row?.n ?? 0;
}

/** Adds to a monthly counter and returns the new total. */
export async function bumpCounter(db: DB, orgId: string, metric: string, now: Date, by = 1) {
  const period = periodOf(now);
  await db.insert(usageCounters).values({ orgId, period, metric, count: by })
    .onConflictDoUpdate({ target: [usageCounters.orgId, usageCounters.period, usageCounters.metric], set: { count: sql`${usageCounters.count} + ${by}` } });
  return readCounter(db, orgId, metric, now);
}

/** Invites reserve a human seat until accepted, revoked or expired. */
export function pendingSeatInvites(orgId: string, now: Date) {
  return sql<number>`(select count(*) from ${invitations}
    where ${invitations.organizationId} = ${orgId}
    and ${invitations.status} in ('pending', 'awaiting_approval')
    and ${invitations.expiresAt} > ${sql.param(now, invitations.expiresAt)})`;
}

export async function usage(db: DB, orgId: string, now = new Date()) {
  // R40 (MB-199): one statement with scalar subqueries instead of seven queries. Each query costs the Worker
  // a round of statement building, binding and result mapping, and this runs on every /api/org and billing read.
  // The rows read are the same (each subquery uses the same org index as before).
  const period = periodOf(now);
  const row = await db.select({
    d: sql<number>`(select count(*) from ${domains} where ${domains.orgId} = ${orgId})`,
    m: sql<number>`(select count(*) from ${mailboxes} where ${mailboxes.orgId} = ${orgId} and ${mailboxes.kind} = 'person')`,
    ag: sql<number>`(select count(*) from ${mailboxes} where ${mailboxes.orgId} = ${orgId} and ${mailboxes.kind} = 'agent')`,
    a: sql<number>`(select count(*) from ${aliases} where ${aliases.orgId} = ${orgId})`,
    // AI agent members take no seat (they have their own limit, agentMembers).
    s: sql<number>`(select count(*) from ${members} where ${members.organizationId} = ${orgId} and ${members.kind} = 'human')`,
    pendingSeatInvites: pendingSeatInvites(orgId, now),
    st: sql<number>`(select coalesce(sum(${mailboxes.usedBytes}), 0) from ${mailboxes} where ${mailboxes.orgId} = ${orgId})`,
    am: sql<number>`(select ${usageCounters.count} from ${usageCounters} where ${usageCounters.orgId} = ${orgId} and ${usageCounters.period} = ${period} and ${usageCounters.metric} = 'agent_messages')`,
    fs: sql<number>`(select ${usageCounters.count} from ${usageCounters} where ${usageCounters.orgId} = ${orgId} and ${usageCounters.period} = ${period} and ${usageCounters.metric} = 'form_submissions')`,
  }).from(sql`(select 1)`).get();
  return {
    domains: Number(row?.d ?? 0), mailboxes: Number(row?.m ?? 0), agentInboxes: Number(row?.ag ?? 0), aliases: Number(row?.a ?? 0), seats: Number(row?.s ?? 0), pendingSeatInvites: Number(row?.pendingSeatInvites ?? 0),
    storageMb: Math.ceil(Number(row?.st ?? 0) / (1024 * 1024)), agentMessages: Number(row?.am ?? 0), formSubmissions: Number(row?.fs ?? 0),
  };
}

/** The add-on that raises a limit, for upgrade prompts. */
export const ADDON_FOR: Partial<Record<string, AddonId>> = {
  domains: "domain", mailboxes: "mailboxes", seats: "mailboxes", aliases: "mailboxes", storageMb: "storage",
  dailySends: "send_boost", agentInboxes: "agent_inbox", agentMessagesMonthly: "agent_inbox",
  formSubmissionsMonthly: "leads_pack", automationRunsMonthly: "leads_pack", chatDailySoftCap: "leads_pack", leadsScale: "leads_pack",
  formMaxUploadMb: "storage", removeBranding: "brand_pack", crmSequences: "brand_pack", crmTemplates: "brand_pack", crmTrackedAssets: "brand_pack",
};

/** "Add an extra domain for A$1 a month." */
export function addonHint(limit: string) {
  const id = ADDON_FOR[limit];
  if (!id) return "Add more from Billing.";
  const a = ADDONS[id];
  const price = `A$${a.priceMonthly} a month`;
  return `Add ${a.unit === "domain" ? "an extra domain" : a.unit === "inbox" ? "an agent inbox" : `a ${a.name.toLowerCase()} (${a.unit})`} for ${price}.`;
}

const LABEL = { domains: "domains", mailboxes: "mailboxes", aliases: "aliases", agentInboxes: "agent inboxes" } as const;

async function countOf(db: DB, orgId: string, kind: keyof typeof LABEL) {
  const q = kind === "domains" ? db.select({ n: count() }).from(domains).where(eq(domains.orgId, orgId))
    : kind === "aliases" ? db.select({ n: count() }).from(aliases).where(eq(aliases.orgId, orgId))
    : db.select({ n: count() }).from(mailboxes).where(and(eq(mailboxes.orgId, orgId), eq(mailboxes.kind, kind === "mailboxes" ? "person" : "agent")));
  return (await q.get())?.n ?? 0;
}

/** Throws a 403 `plan_limit` when creating one more `kind` would exceed the plan. */
export async function assertCanCreate(db: DB, orgId: string, kind: keyof typeof LABEL) {
  // (seats are enforced in services/team.ts, where pending invites count too)
  // Counts only the one thing being created: the full usage() read (seven queries, including
  // usage_counters) ran once per mailbox, alias and domain a demo makes (Sentry MYMAIL-API-M).
  const [plan, used] = await Promise.all([getPlan(db, orgId), countOf(db, orgId, kind)]);
  const limit = plan.limits[kind];
  if (used >= limit) {
    const what = limit === 1 ? LABEL[kind].replace(/es$/, "").replace(/s$/, "") : LABEL[kind];
    throw planLimit(`Your workspace includes ${limit} ${what}. ${addonHint(kind)}`);
  }
}

/** Limits the workspace is already over for a set of limits, e.g. after removing an add-on. */
export function overLimits(used: Awaited<ReturnType<typeof usage>>, limits: Plan["limits"]) {
  const pairs: [keyof typeof used, keyof Plan["limits"], string][] = [
    ["domains", "domains", "domains"], ["mailboxes", "mailboxes", "mailboxes"], ["agentInboxes", "agentInboxes", "agent inboxes"],
    ["aliases", "aliases", "aliases"], ["seats", "seats", "people"], ["storageMb", "storageMb", "stored mail"],
  ];
  return pairs.filter(([u, l]) => used[u] > limits[l]).map(([, , label]) => label);
}

/** C8 single source of truth for workspace plan limits, CRM/Forms entitlements, and soft burst metering. */
export interface WorkspaceEntitlementContext {
  plan: PlanId;
  limits: PlanLimits;
  addons: AddonQuantities;
  features: {
    removeBranding: boolean;
    leadsScale: boolean;
    multiLeadEngagement: boolean;
    sequencesBeyondMostRecent: boolean;
    emailAlerts: boolean;
    partialSubmissions: boolean;
    dropOffAnalytics: boolean;
    pdfPageHeatmaps: boolean;
    customFormDomains: boolean;
    leadAdsConnectors: boolean;
    escalationTimers: boolean;
    powerDialerBulk50: boolean;
    teamSpeedToLeadDashboard: boolean;
  };
  usage: {
    formSubmissionsThisMonth: number;
    formSubmissionSoftCap: number;
    formSubmissionHardCap: number;
    formSubmissionPct: number;
    inBurstGrace: boolean;
  };
}

export type FormSubmissionQuotaStatus = "ok" | "warn_80" | "grace_100" | "over_burst";

export interface FormSubmissionQuota {
  allowed: boolean;
  status: FormSubmissionQuotaStatus;
  used: number;
  softCap: number;
  hardCap: number;
}

type EntitlementDeps = { db: DB; now?: () => Date };

function evaluateFormSubmissionQuota(used: number, softCap: number): FormSubmissionQuota {
  const hardCap = Math.ceil(softCap * (1 + FORM_BURST_BUFFER_RATIO));
  const status: FormSubmissionQuotaStatus =
    used >= hardCap ? "over_burst"
    : used >= softCap ? "grace_100"
    : softCap > 0 && used >= softCap * 0.8 ? "warn_80"
    : "ok";
  return { allowed: used < hardCap, status, used, softCap, hardCap };
}

/** Checks monthly form_submissions usage against the soft cap and 25% burst buffer; never hard-blocks below burst. */
export async function checkFormSubmissionQuota(deps: EntitlementDeps, orgId: string, now?: Date): Promise<FormSubmissionQuota> {
  const at = now ?? deps.now?.() ?? new Date();
  const [plan, used] = await Promise.all([getPlan(deps.db, orgId), readCounter(deps.db, orgId, "form_submissions", at)]);
  return evaluateFormSubmissionQuota(used, plan.limits.formSubmissionsMonthly);
}

/** Returns the unified C8 entitlement context (plan, effective limits, feature flags, and form submission usage). */
export async function getEntitlementContext(deps: EntitlementDeps, orgId: string, now?: Date): Promise<WorkspaceEntitlementContext> {
  const at = now ?? deps.now?.() ?? new Date();
  const [plan, used] = await Promise.all([getPlan(deps.db, orgId), readCounter(deps.db, orgId, "form_submissions", at)]);
  const removeBranding = plan.limits.removeBranding >= 1;
  const leadsScale = plan.limits.leadsScale >= 1;
  const quota = evaluateFormSubmissionQuota(used, plan.limits.formSubmissionsMonthly);
  const formSubmissionPct = quota.softCap > 0 ? Math.round((quota.used / quota.softCap) * 1000) / 10 : 0;
  return {
    plan: plan.id,
    limits: plan.limits,
    addons: plan.addons,
    features: {
      removeBranding,
      leadsScale,
      multiLeadEngagement: true,
      sequencesBeyondMostRecent: true,
      emailAlerts: true,
      partialSubmissions: removeBranding,
      dropOffAnalytics: removeBranding,
      pdfPageHeatmaps: removeBranding,
      customFormDomains: removeBranding,
      leadAdsConnectors: leadsScale,
      escalationTimers: leadsScale,
      powerDialerBulk50: leadsScale,
      teamSpeedToLeadDashboard: leadsScale,
    },
    usage: {
      formSubmissionsThisMonth: quota.used,
      formSubmissionSoftCap: quota.softCap,
      formSubmissionHardCap: quota.hardCap,
      formSubmissionPct,
      inBurstGrace: quota.status === "grace_100",
    },
  };
}
