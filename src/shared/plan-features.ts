import { isPlanId, PLAN_ORDER, type PlanId } from "./plans";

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
