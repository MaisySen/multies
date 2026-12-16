/**
 * Homepage conversion funnel: event names and the activation definition.
 * Marketing pages may send the client events below (no email or other PII).
 * Activation is computed from product analytics actions already recorded server-side.
 */

/** Browser-safe funnel events (fixed allow list). */
export const MARKETING_FUNNEL_EVENTS = [
  "homepage_view",
  "hero_signup_start",
  "demo_start",
  "signup_page_view",
  "workspace_created",
] as const;

export type MarketingFunnelEvent = (typeof MARKETING_FUNNEL_EVENTS)[number];

export function isMarketingFunnelEvent(name: unknown): name is MarketingFunnelEvent {
  return typeof name === "string" && (MARKETING_FUNNEL_EVENTS as readonly string[]).includes(name);
}

/** Allowed optional props: short lower-case enums only. */
export const MARKETING_FUNNEL_PROP_KEYS = [
  "source",
  "cta",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "referrer_host",
] as const;
const SAFE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

export function sanitizeFunnelProps(props: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!props) return out;
  for (const k of MARKETING_FUNNEL_PROP_KEYS) {
    const raw = props[k];
    if (typeof raw !== "string") continue;
    const v = k === "source" || k === "cta" ? raw : raw.trim().toLowerCase().slice(0, 64);
    if (SAFE.test(v)) out[k] = v;
  }
  return out;
}

/**
 * Activation (North Star for the homepage):
 * a workspace that sends its first email from its own domain or a test address
 * AND completes one cross-feature action within 7 days of signup.
 *
 * Cross-feature actions already instrumented as product analytics actions include
 * task_created, doc_created, and upgrade_started. mail_sent is the email half.
 * Report weekly: activated workspaces / homepage visits (by signup cohort).
 */
export const ACTIVATION_WINDOW_DAYS = 7;
export const ACTIVATION_EMAIL_ACTION = "mail_sent" as const;
export const ACTIVATION_CROSS_ACTIONS = ["task_created", "doc_created", "social_post_created", "invite_sent"] as const;

export const ACTIVATION_DEFINITION =
  `First email sent (own domain or test address; product action ${ACTIVATION_EMAIL_ACTION}) and one cross-feature action ` +
  `(${ACTIVATION_CROSS_ACTIONS.join(", ")}) within ${ACTIVATION_WINDOW_DAYS} days of signup.`;

/** Stack maths on the homepage: 5-person team, per year, prices checked 29 November 2026. Re-check before launch and quarterly. */
export const STACK_MATHS_CHECKED = "15 December 2026";
export const STACK_MATHS_ROWS: { product: string; perYear: string; note?: string }[] = [
  { product: "Multies Free", perYear: "A$0", note: "Free for up to 3 people (1 domain, 3 mailboxes, 3 GB) · mail, tasks, docs, chat, meetings, invoices, signing" },
  { product: "Multies Free + 1 Mailbox pack", perYear: "A$30", note: "Covers 5 to 8 people · adds 5 mailboxes and 5 people for the whole workspace" },
  { product: "Zoho Workplace Standard", perYear: "A$264", note: "Email and docs" },
  { product: "Fastmail Standard", perYear: "A$450", note: "Email" },
  { product: "Google Workspace Starter", perYear: "A$594", note: "Email and docs; ex-GST on rival's page" },
  { product: "Microsoft 365 Basic", perYear: "A$630", note: "Email and docs; ex-GST on rival's page" },
];
