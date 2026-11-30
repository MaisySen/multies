/**
 * Plans and add-ons. Prices are in Australian dollars, excluding GST (the Stripe
 * account is Australian).
 *
 * Pricing model (round 5): every business starts on Free, forever, and adds small
 * add-ons priced per business, never per person. The old Pro and Business plans are
 * kept for the customers already on them ("legacy"), with their limits unchanged, and
 * are no longer sold.
 *
 * Multies never pays for AI model calls ("bring your own AI"): the assistant runs on the
 * workspace's own API key, and people connect any AI app or agent through MCP.
 */
import { formatMoney } from "./money";

export const PRICE_CURRENCY = "aud";

/** "A$12" or "A$1.50": the A$ prefix keeps the currency clear to visitors outside Australia. One formatter: src/shared/money.ts. */
export const formatPlanPrice = (amount: number) => formatMoney(amount, PRICE_CURRENCY);
export const PRICE_LABEL = "AUD";

export type PlanId = "starter" | "pro" | "business" | "enterprise" | "owner";

export interface PlanLimits {
  domains: number;
  mailboxes: number;
  aliases: number;
  /** The most one mailbox can hold. */
  storagePerMailboxMb: number;
  /** Storage shared by every mailbox in the workspace. */
  storageMb: number;
  dailySends: number;
  /** People who can sign in to the workspace (owner included). */
  seats: number;
  /** Inboxes that AI agents use through the API and MCP. */
  agentInboxes: number;
  /** Messages agents can send per calendar month, across all agent inboxes. */
  agentMessagesMonthly: number;
  /** Messages one agent inbox can send per day. */
  agentDailySends: number;
  /** Automation runs a calendar month (email rules, status rules, due date reminders). */
  automationRunsMonthly: number;
  /** AI agent members in People (no mailbox, no seat). */
  agentMembers: number;
  /** Tools (document tools): runs a calendar month and a day, the most one run can upload, and files per merge. */
  toolRunsMonthly: number;
  toolRunsDaily: number;
  toolMaxBytes: number;
  toolMaxMergeFiles: number;
}

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  priceMonthly: number;
  limits: PlanLimits;
  features: string[];
  /** No longer sold. Existing subscriptions keep working with these limits. */
  legacy?: boolean;
  /** Internal platform/owner tier, never sold via self-serve checkout. */
  internal?: boolean;
  highlighted?: boolean;
}

const GB = 1024;
/** Bytes in a megabyte, for the Tools upload caps. */
const MB = 1024 * 1024;

/**
 * R62: Business storage shared by the workspace. Was 2,500 GB; lowered to 1,000 GB because storage past the free
 * tier costs Multies money and 2,500 GB cost more than the plan's price. Business workspaces that existed before R62
 * keep 2,500 GB (migration 0094 sets organizations.legacy_storage_mb; see `effectiveLimits`).
 */
export const BUSINESS_STORAGE_MB = 1000 * GB;
/** R62: what the Business workspaces from before R62 keep. */
export const BUSINESS_STORAGE_MB_BEFORE_R62 = 2500 * GB;

export const PLANS: Record<PlanId, Plan> = {
  starter: {
    id: "starter",
    name: "Free",
    tagline: "For startups and small businesses. Free forever.",
    priceMonthly: 0,
    limits: {
      domains: 1, mailboxes: 3, aliases: 10, storagePerMailboxMb: 3 * GB, storageMb: 3 * GB, dailySends: 100, seats: 3,
      agentInboxes: 3, agentMessagesMonthly: 3000, agentDailySends: 100, automationRunsMonthly: 1000, agentMembers: 10,
      toolRunsMonthly: 100, toolRunsDaily: 30, toolMaxBytes: 20 * MB, toolMaxMergeFiles: 10,
    },
    features: [
      "1 custom domain",
      "3 mailboxes and 3 people",
      "Tasks, boards, docs and contacts, with 1,000 automation runs a month",
      "Team chat, goals, templates and repeating tasks",
      "3 GB shared storage",
      "Webmail on any device, desktop or phone",
      "Bring your own AI: connect any AI app or agent through MCP, free.",
      "3 agent inboxes with API and MCP access",
    ],
    highlighted: true,
  },
  pro: {
    id: "pro",
    name: "Pro",
    tagline: "Legacy plan. Still supported for existing customers.",
    priceMonthly: 12,
    legacy: true,
    limits: {
      domains: 5, mailboxes: 25, aliases: 200, storagePerMailboxMb: 10 * GB, storageMb: 250 * GB, dailySends: 2000, seats: 10,
      agentInboxes: 10, agentMessagesMonthly: 10_000, agentDailySends: 500, automationRunsMonthly: 10_000, agentMembers: 25,
      toolRunsMonthly: 1000, toolRunsDaily: 200, toolMaxBytes: 50 * MB, toolMaxMergeFiles: 20,
    },
    features: ["5 custom domains", "25 mailboxes", "10 GB per mailbox", "2,000 sends a day", "10 people", "Tasks, boards, docs and contacts", "Bring your own AI"],
  },
  business: {
    id: "business",
    name: "Business",
    tagline: "Legacy plan. Still supported for existing customers.",
    priceMonthly: 49,
    legacy: true,
    limits: {
      domains: 50, mailboxes: 250, aliases: 5000, storagePerMailboxMb: 50 * GB, storageMb: BUSINESS_STORAGE_MB, dailySends: 20_000, seats: 100,
      agentInboxes: 50, agentMessagesMonthly: 50_000, agentDailySends: 2000, automationRunsMonthly: 50_000, agentMembers: 100,
      toolRunsMonthly: 5000, toolRunsDaily: 1000, toolMaxBytes: 100 * MB, toolMaxMergeFiles: 50,
    },
    features: ["50 custom domains", "250 mailboxes", "50 GB per mailbox", "20,000 sends a day", "100 people", "Tasks, boards, docs and contacts", "Bring your own AI"],
  },
  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    tagline: "For large organizations needing compliance, SSO, SCIM, and high scale.",
    priceMonthly: 149,
    limits: {
      domains: 250, mailboxes: 1000, aliases: 20_000, storagePerMailboxMb: 100 * GB, storageMb: 5000 * GB, dailySends: 100_000, seats: 1000,
      agentInboxes: 250, agentMessagesMonthly: 250_000, agentDailySends: 10_000, automationRunsMonthly: 250_000, agentMembers: 500,
      toolRunsMonthly: 25_000, toolRunsDaily: 5000, toolMaxBytes: 250 * MB, toolMaxMergeFiles: 100,
    },
    features: [
      "Up to 250 domains and 1,000 seats",
      "Enterprise compliance search, legal holds, and retention rules",
      "Per-seat licence controls and custom workspace roles",
      "SSO, SCIM provisioning, and enforced MFA",
      "Bring your own AI across every workflow",
    ],
  },
  owner: {
    id: "owner",
    name: "Owner",
    tagline: "Internal platform owner tier with all capabilities unlocked.",
    priceMonthly: 0,
    internal: true,
    limits: {
      domains: 1000, mailboxes: 5000, aliases: 50_000, storagePerMailboxMb: 250 * GB, storageMb: 25_000 * GB, dailySends: 500_000, seats: 5000,
      agentInboxes: 1000, agentMessagesMonthly: 1_000_000, agentDailySends: 50_000, automationRunsMonthly: 1_000_000, agentMembers: 1000,
      toolRunsMonthly: 100_000, toolRunsDaily: 20_000, toolMaxBytes: 250 * MB, toolMaxMergeFiles: 250,
    },
    features: ["All Enterprise capabilities unlocked", "Internal operator-managed capacity"],
  },
};

export const PLAN_ORDER: PlanId[] = ["starter", "pro", "business", "enterprise", "owner"];
/** Plans a new customer can choose. */
export const PUBLIC_PLANS: PlanId[] = ["starter"];

export function isPlanId(v: unknown): v is PlanId {
  return v === "starter" || v === "pro" || v === "business" || v === "enterprise" || v === "owner";
}

export const PLAN_FEATURES = [
  "org_structure",
  "per_seat_licences",
  "custom_roles",
  "audit_export",
  "legal_hold",
  "advanced_retention",
  "delegation_admin",
  "compliance_search",
  "sso",
  "scim",
  "enforced_mfa",
] as const;

export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const FEATURE_MIN_PLAN: Record<PlanFeature, PlanId> = {
  org_structure: "starter",
  per_seat_licences: "business",
  custom_roles: "business",
  audit_export: "business",
  legal_hold: "business",
  advanced_retention: "business",
  delegation_admin: "business",
  compliance_search: "enterprise",
  sso: "enterprise",
  scim: "enterprise",
  enforced_mfa: "enterprise",
};

export const FEATURE_META: Record<PlanFeature, { label: string; summary: string }> = {
  org_structure: {
    label: "Company structure",
    summary: "Organize people into departments, teams, and groups with leads and org charts.",
  },
  per_seat_licences: {
    label: "Per-seat licences",
    summary: "Assign Free, Standard, Business, and Enterprise seat limits and tiers per member.",
  },
  custom_roles: {
    label: "Granular admin roles",
    summary: "Delegate billing, security, and team lead roles with least-privilege permissions.",
  },
  audit_export: {
    label: "Audit log export",
    summary: "Export filtered security and workspace activity trails to CSV or JSON.",
  },
  legal_hold: {
    label: "Legal holds",
    summary: "Preserve mailboxes and people from deletion or retention purges during review.",
  },
  advanced_retention: {
    label: "Mail retention policies",
    summary: "Automated archive retention rules with dry-run confirmation and grace windows.",
  },
  delegation_admin: {
    label: "Delegation administration",
    summary: "Central visibility and orphan reassignment for workspace delegations.",
  },
  compliance_search: {
    label: "Compliance eDiscovery",
    summary: "Cross-workspace compliance search across mail, tasks, docs, chat, and drive.",
  },
  sso: {
    label: "Enterprise SSO",
    summary: "OIDC and SAML 2.0 single sign-on configuration and enforcement.",
  },
  scim: {
    label: "SCIM 2.0 provisioning",
    summary: "Automated user and group provisioning from your identity provider.",
  },
  enforced_mfa: {
    label: "Workspace MFA policy",
    summary: "Enforce two-factor verification or passkeys across workspace members.",
  },
};

export function planHasFeature(planId: PlanId | string | null | undefined, feature: PlanFeature): boolean {
  const effective: PlanId = isPlanId(planId) ? planId : "starter";
  return PLAN_ORDER.indexOf(effective) >= PLAN_ORDER.indexOf(FEATURE_MIN_PLAN[feature]);
}

export function requiredPlanForFeature(feature: PlanFeature): PlanId {
  return FEATURE_MIN_PLAN[feature];
}

export function featuresForPlan(planId: PlanId | string | null | undefined): Record<PlanFeature, boolean> {
  const out = {} as Record<PlanFeature, boolean>;
  for (const f of PLAN_FEATURES) out[f] = planHasFeature(planId, f);
  return out;
}

// ---------------------------------------------------------------- add-ons

export type AddonId = "domain" | "storage" | "mailboxes" | "send_boost" | "agent_inbox";

export interface Addon {
  id: AddonId;
  name: string;
  /** AUD a month for one unit. */
  priceMonthly: number;
  /** What one unit is, for "A$1 a month per domain". */
  unit: string;
  description: string;
  /** What one unit adds to the plan's limits. */
  grants: Partial<PlanLimits>;
  maxQuantity: number;
}

export const ADDONS: Record<AddonId, Addon> = {
  domain: {
    id: "domain", name: "Extra domain", priceMonthly: 1, unit: "domain",
    description: "One more custom domain with its own DKIM key.",
    grants: { domains: 1 }, maxQuantity: 50,
  },
  storage: {
    id: "storage", name: "Storage pack", priceMonthly: 2, unit: "20 GB",
    description: "20 GB more storage, shared by every mailbox.",
    grants: { storageMb: 20 * GB, storagePerMailboxMb: 20 * GB }, maxQuantity: 50,
  },
  mailboxes: {
    id: "mailboxes", name: "Mailbox pack", priceMonthly: 3, unit: "5 mailboxes",
    description: "5 more mailboxes and 5 more people.",
    grants: { mailboxes: 5, seats: 5, aliases: 50 }, maxQuantity: 40,
  },
  send_boost: {
    id: "send_boost", name: "Send boost", priceMonthly: 2, unit: "1,000 sends a day",
    description: "1,000 more recipients a day to addresses outside Multies.",
    grants: { dailySends: 1000 }, maxQuantity: 20,
  },
  agent_inbox: {
    id: "agent_inbox", name: "Agent inbox", priceMonthly: 1, unit: "inbox",
    description: "One more inbox for an AI agent, with 1,000 more agent messages a month.",
    grants: { agentInboxes: 1, agentMessagesMonthly: 1000 }, maxQuantity: 100,
  },
};

export const ADDON_ORDER: AddonId[] = ["domain", "mailboxes", "storage", "send_boost", "agent_inbox"];

export function isAddonId(v: unknown): v is AddonId {
  return typeof v === "string" && v in ADDONS;
}

export type AddonQuantities = Partial<Record<AddonId, number>>;

/** What a workspace was promised before a limit changed (organizations.legacy_storage_mb). */
export interface Grandfathered {
  /** Shared storage the workspace keeps while it stays on Business; null or 0 means none. */
  legacyStorageMb?: number | null;
}

/** A plan's limits with add-ons on top, and any grandfathered storage the workspace keeps. */
export function effectiveLimits(plan: Plan, addons: AddonQuantities = {}, kept: Grandfathered = {}): PlanLimits {
  const out = { ...plan.limits };
  // R62: a Business workspace from before the lower limit keeps what it had (only while it stays on Business).
  if (plan.id === "business" && kept.legacyStorageMb && kept.legacyStorageMb > out.storageMb) out.storageMb = kept.legacyStorageMb;
  for (const id of ADDON_ORDER) {
    const qty = addons[id] ?? 0;
    if (!qty) continue;
    for (const [k, v] of Object.entries(ADDONS[id].grants) as [keyof PlanLimits, number][]) out[k] += v * qty;
  }
  return out;
}

/**
 * Card fees make tiny monthly charges poor value (1.7 percent plus A$0.30 a charge in
 * Australia), so a subscription whose add-ons total less than this a month is billed
 * once a year.
 */
export const YEARLY_BELOW_MONTHLY = 5;

/**
 * R62: yearly billing charges ten months for twelve (two months free), for every yearly subscription: chosen ones
 * and the ones under A$5 a month that can only bill yearly.
 */
export const YEARLY_MONTHS_CHARGED = 10;

export type BillingInterval = "month" | "year";

export function isBillingInterval(v: unknown): v is BillingInterval {
  return v === "month" || v === "year";
}

/** Total a month for a set of add-ons, in AUD. */
export function addonsMonthlyTotal(addons: AddonQuantities): number {
  return ADDON_ORDER.reduce((sum, id) => sum + ADDONS[id].priceMonthly * (addons[id] ?? 0), 0);
}

/** True when a monthly total is too small to bill monthly (it bills yearly only). */
export const yearlyOnly = (monthly: number) => monthly > 0 && monthly < YEARLY_BELOW_MONTHLY;

/**
 * How a set of add-ons is billed: yearly under A$5 a month, otherwise what the customer chose (monthly unless they
 * picked yearly).
 */
export function intervalFor(addons: AddonQuantities, basePlanMonthly = 0, chosen?: BillingInterval | null): BillingInterval {
  const total = basePlanMonthly + addonsMonthlyTotal(addons);
  if (yearlyOnly(total)) return "year";
  return chosen === "year" && total > 0 ? "year" : "month";
}

/** The price of one year for something that costs `monthly` a month: ten months. */
export const yearlyPrice = (monthly: number) => Math.round(monthly * YEARLY_MONTHS_CHARGED * 100) / 100;

/** What the customer pays per interval, in AUD, and what a year saves against paying monthly. */
export function chargeFor(addons: AddonQuantities, basePlanMonthly = 0, chosen?: BillingInterval | null) {
  const monthly = basePlanMonthly + addonsMonthlyTotal(addons);
  const interval = intervalFor(addons, basePlanMonthly, chosen);
  const amount = interval === "year" ? yearlyPrice(monthly) : monthly;
  return { interval, amount, monthly, yearlySaving: Math.round((monthly * 12 - yearlyPrice(monthly)) * 100) / 100 };
}

export const addonLookupKey = (id: AddonId, interval: BillingInterval) => `mymail_addon_${id}_${interval === "year" ? "yearly" : "monthly"}`;
