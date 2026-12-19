import { eq } from "drizzle-orm";
import type { AuthContext, Deps } from "../../context";
import { billingEvents, organizations } from "../../db/schema";
import { HttpError, badRequest, forbidden } from "../../lib/errors";
import {
  ADDONS, ADDON_ORDER, PLANS, PLAN_ORDER, PRICE_CURRENCY, addonLookupKey, chargeFor, effectiveLimits, intervalFor, isAddonId, yearlyOnly, yearlyPrice,
  type AddonId, type AddonQuantities, type BillingInterval, type Grandfathered, type PlanId,
} from "@/shared/plans";
import { LAUNCH_CODE, LAUNCH_MONTHS, LAUNCH_PERCENT_OFF } from "@/shared/offers";
import { hasWorkspacePermission } from "@/shared/roles";
import { audit } from "../audit";
import { effectivePlanId, getAddons, getOrg, overLimits, setAddons, usage } from "../plans";
import { sentToday } from "../mail/delivery";
import type { Stripe } from "./stripe";
import { loadStripe } from "./stripe-lazy";
import { onInvoicePaid, onPaymentFailed, sendingPausedForPayment } from "./dunning";
import { onReferralPayment, onReferralRefund } from "./referrals";
import { billingEventSummaryField, summarizeStripeEvent } from "./ops1-0174";

/** The subscription fields Multies mirrors. */
export type StripePrice = { id: string; lookup_key?: string | null; metadata?: Record<string, string> | null; recurring?: { interval?: string } | null };
export type StripeSubscription = Pick<Stripe.Subscription, "id" | "status" | "cancel_at_period_end" | "metadata"> & {
  customer: string | { id: string };
  items: { data: { id?: string; quantity?: number; price: StripePrice; current_period_end?: number }[] };
  current_period_end?: number;
  /** R62: discounts on the subscription (the launch code). */
  discounts?: unknown[] | null;
};

export const notConnected = () => new HttpError(409, "billing_not_connected", "Billing is not active on this workspace. Add-ons apply instantly and nothing is charged.");

/**
 * OPS1: who changes billing and on which workspace. The owner routes pass their own workspace and themselves; the
 * operator console passes any workspace and the operator, after its own permission check.
 */
export type BillingActor = { userId: string | null; email: string | null };
export type BillingTarget = { orgId: string; actor: BillingActor };
const targetOf = (auth: AuthContext): BillingTarget => ({ orgId: auth.orgId, actor: { userId: auth.userId, email: auth.email } });

/** The Stripe client, or `billing_not_connected` when billing is off or has no secret key. */
export async function client(deps: Deps): Promise<Stripe> {
  const b = deps.config.billing;
  if (!b.enabled || !b.stripeSecretKey) throw notConnected();
  const { stripeClient } = await loadStripe();
  return stripeClient(b.stripeSecretKey, deps.fetch);
}

/** The legacy plans, still billed for the customers on them. */
const PAID = ["pro", "business"] as const;
type PaidPlan = (typeof PAID)[number];
export const lookupKey = (plan: PaidPlan) => `mymail_${plan}_monthly`;

/** Maps a Stripe price back to a legacy plan, by configured price id or by lookup key. */
export function planForPrice(deps: Deps, price: { id?: string; lookup_key?: string | null } | undefined): PlanId | null {
  if (!price) return null;
  const { prices } = deps.config.billing;
  for (const plan of PAID) {
    if ((price.id && price.id === prices[plan]) || price.lookup_key === lookupKey(plan)) return plan;
  }
  return null;
}

/** Maps a Stripe price to an add-on, by lookup key or by the price's metadata. */
export function addonForPrice(price: StripePrice | undefined): AddonId | null {
  if (!price) return null;
  const m = price.lookup_key?.match(/^mymail_addon_([a-z_]+)_(monthly|yearly)$/);
  const id = m?.[1] ?? price.metadata?.addon;
  return isAddonId(id) ? id : null;
}

const priceCache = new WeakMap<Deps, Map<string, string>>();

type PriceSpec = { name: string; amount: number; interval: BillingInterval; metadata: Record<string, string> };

/**
 * A Stripe price id by lookup key, cached per deployment. Prices are created by
 * `npm run stripe:setup`; in test mode a missing one is created on first use, so a bare
 * test key is enough to try the whole checkout.
 *
 * R62: the price found must charge what Multies shows (yearly became ten months for twelve). In test mode a price
 * with another amount is replaced and its lookup key moved to the new one; in live mode the checkout stops with a
 * clear error until `npm run stripe:setup --live` has made the right price, so nobody is charged an old amount.
 */
async function priceByKey(deps: Deps, stripe: Stripe, key: string, spec: PriceSpec) {
  const cache = priceCache.get(deps) ?? new Map<string, string>();
  priceCache.set(deps, cache);
  const hit = cache.get(key);
  if (hit) return hit;
  const found = await stripe.prices.list({ lookup_keys: [key], active: true, limit: 1 });
  const cents = Math.round(spec.amount * 100);
  const current = found.data[0] as { id: string; unit_amount?: number | null } | undefined;
  // A price without an amount in the answer (older fixtures) is taken as it is.
  const matches = !!current && (current.unit_amount == null || current.unit_amount === cents);
  let id = matches ? current!.id : undefined;
  if (!id) {
    if (!deps.config.billing.testMode) {
      deps.log?.error?.("billing.price_lookup_failed", { key, wrongAmount: !!current });
      throw new HttpError(503, "billing_price_missing", "Billing plans are temporarily unavailable. Please try again shortly or contact support.");
    }
    const product = await stripe.products.create({ name: spec.name, metadata: spec.metadata });
    const price = await stripe.prices.create({
      product: product.id, currency: PRICE_CURRENCY, unit_amount: cents, recurring: { interval: spec.interval },
      lookup_key: key, transfer_lookup_key: !!current, metadata: spec.metadata, tax_behavior: "exclusive",
    });
    id = price.id;
  }
  cache.set(key, id);
  return id;
}

/** The Stripe price for a legacy plan: STRIPE_PRICE_* when set, otherwise by lookup key. */
export async function resolvePrice(deps: Deps, stripe: Stripe, plan: PaidPlan): Promise<string> {
  const configured = deps.config.billing.prices[plan];
  if (configured) return configured;
  return priceByKey(deps, stripe, lookupKey(plan), { name: `${deps.config.appName} ${PLANS[plan].name}`, amount: PLANS[plan].priceMonthly, interval: "month", metadata: { plan } });
}

/** The Stripe price for one unit of an add-on, monthly or yearly (R62: ten times the monthly price, two months free). */
export async function resolveAddonPrice(deps: Deps, stripe: Stripe, id: AddonId, interval: BillingInterval): Promise<string> {
  const a = ADDONS[id];
  return priceByKey(deps, stripe, addonLookupKey(id, interval), {
    name: `${deps.config.appName} ${a.name}`, amount: interval === "year" ? yearlyPrice(a.priceMonthly) : a.priceMonthly, interval, metadata: { addon: id },
  });
}

/** Statuses where the customer keeps what they pay for. */
const LIVE = new Set(["active", "trialing", "past_due"]);

function cleanAddons(input: Record<string, number>): AddonQuantities {
  const out: AddonQuantities = {};
  for (const [k, v] of Object.entries(input)) {
    if (!isAddonId(k)) throw badRequest(`Unknown add-on: ${k}.`);
    if (!Number.isInteger(v) || v < 0) throw badRequest("Add-on quantities must be whole numbers.");
    if (v > ADDONS[k].maxQuantity) throw badRequest(`${ADDONS[k].name}: up to ${ADDONS[k].maxQuantity}.`);
    if (v > 0) out[k] = v;
  }
  return out;
}

export async function billingOverview(deps: Deps, orgId: string) {
  const org = await getOrg(deps.db, orgId);
  const [used, sends, addons] = await Promise.all([usage(deps.db, orgId, deps.now()), sentToday(deps.db, orgId, deps.now()), getAddons(deps.db, orgId)]);
  const plan = PLANS[effectivePlanId(org)]; // PRIV1b (P19): a comp workspace shows Business and pays nothing for it
  const base = plan.legacy && !org.compPlan ? plan.priceMonthly : 0;
  const monthly = base + ADDON_ORDER.reduce((sum, id) => sum + ADDONS[id].priceMonthly * (addons[id] ?? 0), 0);
  return {
    enabled: deps.config.billing.enabled,
    missing: [],
    testMode: deps.config.billing.testMode,
    plan,
    compPlan: !!org.compPlan,
    addons,
    charge: chargeFor(addons, base, org.billingInterval),
    interval: org.billingInterval ?? null,
    // R62: monthly or yearly (ten months for twelve); below A$5 a month only yearly. The launch code works on monthly.
    yearlyOnly: yearlyOnly(monthly),
    offers: { launchCode: LAUNCH_CODE, launchPercentOff: LAUNCH_PERCENT_OFF, launchMonths: LAUNCH_MONTHS },
    catalog: ADDON_ORDER.map((id) => ADDONS[id]),
    subscription: org.stripeSubscriptionId ? {
      status: org.subscriptionStatus, currentPeriodEnd: org.currentPeriodEnd, cancelAtPeriodEnd: org.cancelAtPeriodEnd,
    } : null,
    hasCustomer: !!org.stripeCustomerId,
    dunning: org.pastDueSince ? { pastDueSince: org.pastDueSince, graceEndsAt: org.graceEndsAt, sendingPaused: sendingPausedForPayment(org, deps.now()) } : null,
    usage: { ...used, sendsToday: sends },
    limits: (() => {
      const baseLimits = effectiveLimits(plan, addons, org);
      return org.sendCapDaily !== null && org.sendCapDaily !== undefined
        ? { ...baseLimits, dailySends: org.sendCapDaily }
        : baseLimits;
    })(),
  };
}

/** True when Stripe says an object doesn't exist, e.g. a test mode id after the switch to live keys. */
export function isMissingInStripe(err: unknown) {
  const e = err as { code?: string; raw?: { code?: string } } | null;
  return e?.code === "resource_missing" || e?.raw?.code === "resource_missing";
}

/**
 * Runs `fn` with the workspace's Stripe customer. A stored customer id Stripe no longer knows (a test mode
 * customer once the keys are live) is replaced by a fresh customer once, then `fn` runs again.
 */
type CustomerFor = { orgId: string; email: string | null };

async function withCustomer<T>(deps: Deps, who: CustomerFor, fn: (customer: string) => Promise<T>): Promise<T> {
  const customer = await ensureCustomer(deps, who);
  try {
    return await fn(customer);
  } catch (err) {
    if (!isMissingInStripe(err)) throw err;
    await deps.db.update(organizations).set({ stripeCustomerId: null }).where(eq(organizations.id, who.orgId));
    return fn(await ensureCustomer(deps, who));
  }
}

async function ensureCustomer(deps: Deps, who: CustomerFor) {
  const org = await getOrg(deps.db, who.orgId);
  if (org.stripeCustomerId) return org.stripeCustomerId;
  const c = await (await client(deps)).customers.create({
    email: who.email ?? undefined, name: org.name, metadata: { orgId: org.id },
    // The workspace country pre-fills checkout; en-AU receipts and invoices.
    address: { country: org.country }, preferred_locales: ["en-AU"],
  });
  await deps.db.update(organizations).set({ stripeCustomerId: c.id }).where(eq(organizations.id, org.id));
  return c.id;
}

function assertOwner(auth: AuthContext) {
  if (!hasWorkspacePermission(auth.role, "billing.manage")) throw forbidden("Only the workspace owner or a billing admin can change billing.");
}

/** Refuses a change that would leave the workspace over its limits. */
async function assertFits(deps: Deps, orgId: string, plan: PlanId, addons: AddonQuantities, kept: Grandfathered = {}) {
  const over = overLimits(await usage(deps.db, orgId, deps.now()), effectiveLimits(PLANS[plan], addons, kept));
  if (over.length) throw badRequest(`Remove some ${over.join(" and ")} first: the workspace would be over its limits without these add-ons.`);
}

/** The old plans are no longer sold. Existing subscriptions keep working. */
export async function startCheckout(_deps: Deps, auth: AuthContext, _plan: PlanId): Promise<{ id: string; url: string | null }> {
  assertOwner(auth);
  throw new HttpError(410, "plan_retired", "Pro and Business are no longer sold. Every workspace starts on Free; add only what you need from the add-ons.");
}

/** Line items for a set of add-ons at one interval. */
async function addonItems(deps: Deps, stripe: Stripe, addons: AddonQuantities, interval: BillingInterval) {
  const ids = ADDON_ORDER.filter((id) => (addons[id] ?? 0) > 0);
  return Promise.all(ids.map(async (id) => ({ id, price: await resolveAddonPrice(deps, stripe, id, interval), quantity: addons[id]! })));
}

/**
 * Buying add-ons. Without a subscription this starts a Stripe Checkout with every add-on
 * on one subscription; with one, the subscription's items change in place (see
 * `updateAddons`). When billing isn't connected (local, demo) they apply instantly.
 */
export async function startAddonCheckout(deps: Deps, auth: AuthContext, input: Record<string, number>, opts: { interval?: BillingInterval } = {}) {
  assertOwner(auth);
  const addons = cleanAddons(input);
  if (!Object.keys(addons).length) throw badRequest("Choose at least one add-on.");
  const org = await getOrg(deps.db, auth.orgId);
  // PRIV1b (P19): a comp workspace has no subscription to record add-ons on, so a checkout would charge for nothing.
  if (org.compPlan) throw new HttpError(409, "comp_plan", "This workspace is on an internal plan. Its plan doesn't change here.");
  if (!deps.config.billing.enabled) {
    await assertFits(deps, auth.orgId, org.plan, addons, org);
    await setAddons(deps.db, auth.orgId, addons);
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "billing.addons_changed", metadata: { addons, charged: false } });
    return { applied: true as const, url: null };
  }
  if (org.stripeSubscriptionId && LIVE.has(org.subscriptionStatus ?? "")) {
    throw new HttpError(409, "has_subscription", "You already have a subscription. Change add-ons in place instead.");
  }
  const stripe = await client(deps);
  const interval = intervalFor(addons, 0, opts.interval);
  const items = await addonItems(deps, stripe, addons, interval);
  const base = `${deps.config.appUrl}/app/settings/billing`;
  const session = await withCustomer(deps, { orgId: auth.orgId, email: auth.email }, (customer) => stripe.checkout.sessions.create({
    mode: "subscription", customer, client_reference_id: auth.orgId,
    line_items: items.map((i) => ({ price: i.price, quantity: i.quantity })),
    subscription_data: { metadata: { orgId: auth.orgId } },
    metadata: { orgId: auth.orgId },
    // R62: promotion codes (LAUNCH30) on monthly billing only. On a yearly invoice a "first 3 months" coupon would
    // take its percentage off the whole year, on top of the two free months.
    allow_promotion_codes: interval === "month",
    // Charge exactly the AUD price everywhere instead of converting to the visitor's currency.
    adaptive_pricing: { enabled: false },
    success_url: `${base}?checkout=success&session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${base}?checkout=cancelled`,
  }));
  return { applied: false as const, url: session.url, id: session.id, interval };
}

/** Builds the item changes that turn a live subscription into `addons` (and optionally drops a legacy plan). */
async function plannedItems(deps: Deps, orgId: string, input: Record<string, number>, opts: { dropLegacyPlan?: boolean; interval?: BillingInterval } = {}) {
  const addons = cleanAddons(input);
  const org = await getOrg(deps.db, orgId);
  if (org.compPlan) throw new HttpError(409, "comp_plan", "This workspace is on an internal plan. Its plan doesn't change here.");
  if (!org.stripeSubscriptionId || !LIVE.has(org.subscriptionStatus ?? "")) throw new HttpError(409, "no_subscription", "There's no active subscription to change. Start one with checkout.");
  const stripe = await client(deps);
  const sub = await stripe.subscriptions.retrieve(org.stripeSubscriptionId) as unknown as StripeSubscription;
  const planItem = sub.items.data.find((i) => planForPrice(deps, i.price));
  const keepPlan = planItem && !opts.dropLegacyPlan;
  const nextPlan: PlanId = keepPlan ? planForPrice(deps, planItem.price)! : "starter";
  await assertFits(deps, orgId, nextPlan, addons, org);
  // R62: the interval the customer chose now, else the one the subscription bills at (monthly or yearly stays as it is).
  const currentInterval = sub.items.data[0]?.price?.recurring?.interval;
  const chosen = opts.interval ?? (currentInterval === "year" || currentInterval === "month" ? currentInterval : org.billingInterval);
  const interval = intervalFor(addons, keepPlan ? PLANS[nextPlan].priceMonthly : 0, chosen);
  // R62: moving to yearly drops the launch discount, which is for monthly billing only.
  const dropDiscounts = interval === "year" && currentInterval === "month" && (sub.discounts?.length ?? 0) > 0;
  const wanted = await addonItems(deps, stripe, addons, interval);
  const changes: { id?: string; price?: string; quantity?: number; deleted?: boolean }[] = [];
  const used = new Set<string>();
  for (const w of wanted) {
    const existing = sub.items.data.find((i) => i.id && !used.has(i.id) && addonForPrice(i.price) === w.id);
    if (existing?.id) { used.add(existing.id); changes.push({ id: existing.id, price: w.price, quantity: w.quantity }); }
    else changes.push({ price: w.price, quantity: w.quantity });
  }
  for (const i of sub.items.data) {
    if (!i.id || used.has(i.id)) continue;
    if (i === planItem && keepPlan) continue;
    changes.push({ id: i.id, deleted: true });
  }
  if (!changes.some((c) => !c.deleted) && !keepPlan) {
    throw badRequest("That would remove everything you pay for. Cancel the subscription from the billing portal instead.");
  }
  const before = await getAddons(deps.db, orgId);
  const baseBefore = PLANS[org.plan].legacy ? PLANS[org.plan].priceMonthly : 0;
  const more = chargeFor(addons, keepPlan ? PLANS[nextPlan].priceMonthly : 0).monthly >= chargeFor(before, baseBefore).monthly;
  // Additions are charged now for the rest of the period; reductions credit the next invoice.
  const proration = more ? ("always_invoice" as const) : ("create_prorations" as const);
  return { stripe, org, sub, changes, addons, interval, proration, more, nextPlan, dropDiscounts };
}

/** What an add-on change costs today, from Stripe's own proration maths. */
export async function previewAddons(deps: Deps, auth: AuthContext, input: Record<string, number>, opts: { dropLegacyPlan?: boolean; interval?: BillingInterval } = {}) {
  assertOwner(auth);
  return previewAddonsFor(deps, auth.orgId, input, opts);
}

/** OPS1: `previewAddons` for any workspace; the caller has checked who may. */
export async function previewAddonsFor(deps: Deps, orgId: string, input: Record<string, number>, opts: { dropLegacyPlan?: boolean; interval?: BillingInterval } = {}) {
  const { stripe, org, sub, changes, interval, proration, more, addons, nextPlan, dropDiscounts } = await plannedItems(deps, orgId, input, opts);
  const preview = await stripe.invoices.createPreview({
    customer: org.stripeCustomerId!, subscription: sub.id, ...(dropDiscounts ? { discounts: "" as const } : {}),
    subscription_details: { items: changes, proration_behavior: proration, proration_date: Math.floor(deps.now().getTime() / 1000) },
  });
  const net = preview.lines.data.reduce((sum, l) => sum + l.amount, 0);
  return { addons, interval, dropsDiscount: dropDiscounts, currency: preview.currency, dueNow: more ? Math.max(0, net) : 0, credit: more ? 0 : Math.max(0, -net), charge: chargeFor(addons, PLANS[nextPlan].legacy ? PLANS[nextPlan].priceMonthly : 0, interval) };
}

/** Changes add-ons on the one subscription in place, with proration. The webhook syncs too. */
export async function updateAddons(deps: Deps, auth: AuthContext, input: Record<string, number>, opts: { dropLegacyPlan?: boolean; interval?: BillingInterval } = {}) {
  if (!deps.config.billing.enabled) return startAddonCheckout(deps, auth, input, opts);
  assertOwner(auth);
  return updateAddonsFor(deps, targetOf(auth), input, opts);
}

/**
 * OPS1: `updateAddons` for any workspace with a live subscription; the caller has checked who may. Needs Stripe
 * (`billing_not_connected` otherwise): applying add-ons instantly without billing stays with the owner's checkout.
 */
export async function updateAddonsFor(deps: Deps, target: BillingTarget, input: Record<string, number>, opts: { dropLegacyPlan?: boolean; interval?: BillingInterval } = {}) {
  const { actor } = target;
  const { stripe, org, sub, changes, addons, interval, proration, dropDiscounts } = await plannedItems(deps, target.orgId, input, opts);
  const updated = await stripe.subscriptions.update(sub.id, {
    items: changes, proration_behavior: proration, payment_behavior: "pending_if_incomplete", ...(dropDiscounts ? { discounts: "" as const } : {}),
    metadata: { ...(sub.metadata ?? {}), orgId: org.id },
  });
  await syncSubscription(deps, updated as unknown as StripeSubscription);
  await audit(deps.db, { orgId: org.id, actorUserId: actor.userId, actorEmail: actor.email, action: "billing.addons_changed", metadata: { addons, interval, proration, dropLegacyPlan: !!opts.dropLegacyPlan, droppedDiscount: dropDiscounts } });
  return { applied: true as const, url: null, interval, pending: !!(updated as unknown as { pending_update?: unknown }).pending_update };
}

/** The live subscription and its legacy plan item, for moving between Pro and Business. */
async function liveItem(deps: Deps, orgId: string, plan: PlanId) {
  if (!PAID.includes(plan as PaidPlan)) throw badRequest("To move to Free, keep the add-ons you want and drop the legacy plan from Billing.");
  const org = await getOrg(deps.db, orgId);
  if (org.compPlan) throw new HttpError(409, "comp_plan", "This workspace is on an internal plan. Its plan doesn't change here.");
  if (!org.stripeSubscriptionId || !LIVE.has(org.subscriptionStatus ?? "")) throw new HttpError(409, "no_subscription", "There's no active subscription to change.");
  if (!PLANS[org.plan].legacy) throw new HttpError(410, "plan_retired", "Pro and Business are no longer sold. Add only what you need from the add-ons.");
  if (org.plan === plan) throw badRequest("You're already on that plan.");
  const stripe = await client(deps);
  const sub = await stripe.subscriptions.retrieve(org.stripeSubscriptionId);
  const item = sub.items.data.find((i) => planForPrice(deps, i.price as StripePrice)) ?? sub.items.data[0];
  if (!item) throw new HttpError(409, "no_subscription", "The subscription has no plan item.");
  const price = await resolvePrice(deps, stripe, plan as PaidPlan);
  const upgrade = PLAN_ORDER.indexOf(plan) > PLAN_ORDER.indexOf(org.plan);
  if (!upgrade) {
    const over = overLimits(await usage(deps.db, orgId, deps.now()), effectiveLimits(PLANS[plan], await getAddons(deps.db, orgId), org));
    if (over.length) throw badRequest(`Remove some ${over.join(" and ")} before moving to ${PLANS[plan].name}.`);
  }
  const proration = upgrade ? ("always_invoice" as const) : ("create_prorations" as const);
  return { stripe, org, sub, item, price, upgrade, proration };
}

/** What a legacy plan change costs today. */
export async function previewPlanChange(deps: Deps, auth: AuthContext, plan: PlanId) {
  assertOwner(auth);
  return previewPlanChangeFor(deps, auth.orgId, plan);
}

/** OPS1: `previewPlanChange` for any workspace; the caller has checked who may. */
export async function previewPlanChangeFor(deps: Deps, orgId: string, plan: PlanId) {
  const { stripe, org, sub, item, price, upgrade, proration } = await liveItem(deps, orgId, plan);
  const preview = await stripe.invoices.createPreview({
    customer: org.stripeCustomerId!, subscription: sub.id,
    subscription_details: { items: [{ id: item.id, price }], proration_behavior: proration, proration_date: Math.floor(deps.now().getTime() / 1000) },
  });
  const net = preview.lines.data.reduce((sum, l) => sum + l.amount, 0);
  return { plan, upgrade, currency: preview.currency, dueNow: upgrade ? Math.max(0, net) : 0, credit: upgrade ? 0 : Math.max(0, -net) };
}

/** Moves a legacy subscriber between Pro and Business in place, with proration. */
export async function changePlan(deps: Deps, auth: AuthContext, plan: PlanId) {
  assertOwner(auth);
  return changePlanFor(deps, targetOf(auth), plan);
}

/** OPS1: `changePlan` for any workspace; the caller has checked who may. The audit row names `target.actor`. */
export async function changePlanFor(deps: Deps, target: BillingTarget, plan: PlanId) {
  const { actor } = target;
  const { stripe, org, sub, item, price, upgrade, proration } = await liveItem(deps, target.orgId, plan);
  const updated = await stripe.subscriptions.update(sub.id, {
    items: [{ id: item.id, price }], proration_behavior: proration, payment_behavior: "pending_if_incomplete",
    metadata: { ...(sub.metadata ?? {}), orgId: org.id },
  });
  await syncSubscription(deps, updated as unknown as StripeSubscription);
  await audit(deps.db, { orgId: org.id, actorUserId: actor.userId, actorEmail: actor.email, action: `plan.${upgrade ? "upgraded" : "downgraded"}`, metadata: { from: org.plan, to: plan, proration } });
  return { plan: PLANS[plan], pending: !!updated.pending_update };
}

export async function openPortal(deps: Deps, auth: AuthContext) {
  assertOwner(auth);
  return openPortalFor(deps, targetOf(auth));
}

/**
 * OPS1: a portal session for any workspace; the caller has checked who may. A workspace without a Stripe customer gets
 * one, with `customerEmail` (default: the actor's email) as its billing email.
 */
export async function openPortalFor(deps: Deps, target: BillingTarget & { customerEmail?: string | null }) {
  const stripe = await client(deps);
  // STRIPE_PORTAL_CONFIG: Multies' own portal settings, so a Stripe account shared with other businesses keeps its default.
  const configuration = deps.config.billing.portalConfigId;
  const who = { orgId: target.orgId, email: target.customerEmail !== undefined ? target.customerEmail : target.actor.email };
  const portal = await withCustomer(deps, who, (customer) => stripe.billingPortal.sessions.create({
    customer, return_url: `${deps.config.appUrl}/app/settings/billing`, ...(configuration ? { configuration } : {}),
  }));
  return { url: portal.url };
}

export async function listInvoices(deps: Deps, orgId: string) {
  if (!deps.config.billing.enabled) return [];
  const org = await getOrg(deps.db, orgId);
  if (!org.stripeCustomerId) return [];
  // A customer from the other Stripe mode (test before the live switch) has no invoices here.
  const res = await (await client(deps)).invoices.list({ customer: org.stripeCustomerId, limit: 24 }).catch((err) => {
    if (isMissingInStripe(err)) return { data: [] as Stripe.Invoice[] };
    throw err;
  });
  return res.data.map((i) => ({
    id: i.id, number: i.number, status: i.status, total: i.total, currency: i.currency,
    createdAt: new Date(i.created * 1000), periodStart: new Date(i.period_start * 1000), periodEnd: new Date(i.period_end * 1000),
    hostedUrl: i.hosted_invoice_url, pdfUrl: i.invoice_pdf,
  }));
}


/**
 * Called when the customer returns from Checkout: reads the session from Stripe and
 * mirrors the subscription right away, so the plan changes without waiting for a webhook.
 */
export async function confirmCheckout(deps: Deps, auth: AuthContext, sessionId: string) {
  assertOwner(auth);
  const stripe = await client(deps);
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const sessionOrg = session.metadata?.orgId ?? session.client_reference_id;
  if (sessionOrg !== auth.orgId) throw forbidden("That checkout belongs to another workspace.");
  if (session.status !== "complete" || !session.subscription) return { plan: (await getOrg(deps.db, auth.orgId)).plan, complete: false };
  const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
  const sub = (await stripe.subscriptions.retrieve(subId)) as unknown as StripeSubscription;
  sub.metadata = { ...(sub.metadata ?? {}), orgId: auth.orgId };
  const res = await syncSubscription(deps, sub);
  return { plan: res?.plan ?? "starter", complete: true };
}

async function findOrg(deps: Deps, customerId?: string, orgId?: string) {
  if (orgId) {
    const o = await deps.db.select().from(organizations).where(eq(organizations.id, orgId)).get();
    if (o) return o;
  }
  if (customerId) return (await deps.db.select().from(organizations).where(eq(organizations.stripeCustomerId, customerId)).get()) ?? null;
  return null;
}

/**
 * Cancels a workspace's subscription immediately when the workspace is deleted, with a
 * prorated credit for the unused time. Never blocks the deletion: a failure is reported.
 */
export async function cancelForDeletion(deps: Deps, org: typeof organizations.$inferSelect) {
  if (!org.stripeSubscriptionId || org.subscriptionStatus === "canceled") return false;
  const b = deps.config.billing;
  if (!b.enabled || !b.stripeSecretKey) return false;
  try {
    await (await loadStripe()).stripeClient(b.stripeSecretKey, deps.fetch).subscriptions.cancel(org.stripeSubscriptionId, { prorate: true, invoice_now: true });
    return true;
  } catch (err) {
    if (isMissingInStripe(err)) return false;
    deps.reportError?.(err, { where: "cancelForDeletion", org: org.id });
    return false;
  }
}

/**
 * Mirrors a subscription onto the workspace: the legacy plan (if any), every add-on and
 * its quantity, the interval, the status and the renewal date.
 */
export async function syncSubscription(deps: Deps, sub: StripeSubscription, deleted = false) {
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  const org = await findOrg(deps, customer, sub.metadata?.orgId);
  if (!org) return null;
  // PRIV1a: an internal comp workspace (set by an operator) is never changed by a subscription event.
  if (org.compPlan) {
    await audit(deps.db, { orgId: org.id, action: "billing.comp_kept", metadata: { status: sub.status, deleted } });
    return { orgId: org.id, plan: org.plan, addons: await getAddons(deps.db, org.id) };
  }
  const live = !deleted && LIVE.has(sub.status);
  const items = sub.items?.data ?? [];
  let mapped: PlanId | null = null;
  const addons: AddonQuantities = {};
  for (const item of items) {
    mapped = mapped ?? planForPrice(deps, item.price);
    const a = addonForPrice(item.price);
    if (a) addons[a] = (addons[a] ?? 0) + (item.quantity ?? 1);
  }
  const plan: PlanId = live && mapped ? mapped : "starter";
  const interval = items[0]?.price?.recurring?.interval;
  const periodEnd = sub.current_period_end ?? items[0]?.current_period_end;
  const before = await getAddons(deps.db, org.id);
  await deps.db.update(organizations).set({
    plan,
    stripeCustomerId: customer,
    stripeSubscriptionId: deleted ? null : sub.id,
    subscriptionStatus: deleted ? "canceled" : sub.status,
    currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
    cancelAtPeriodEnd: !deleted && !!sub.cancel_at_period_end,
    billingInterval: !deleted && (interval === "month" || interval === "year") ? interval : null,
  }).where(eq(organizations.id, org.id));
  const nextAddons = live ? addons : {};
  await setAddons(deps.db, org.id, nextAddons);
  if (plan !== org.plan) {
    await audit(deps.db, { orgId: org.id, action: "billing.plan_changed", metadata: { from: org.plan, to: plan, status: sub.status } });
  }
  if (JSON.stringify(before) !== JSON.stringify(nextAddons)) {
    await audit(deps.db, { orgId: org.id, action: "billing.addons_synced", metadata: { from: before, to: nextAddons, status: sub.status } });
  }
  return { orgId: org.id, plan, addons: nextAddons };
}

/** Handles one verified webhook. Returns what happened, for logs and tests. */
export async function handleStripeWebhook(deps: Deps, rawBody: string, signature: string | undefined) {
  const secret = deps.config.billing.stripeWebhookSecret;
  if (!deps.config.billing.enabled || !secret) throw notConnected();
  if (!signature) throw new HttpError(400, "bad_signature", "Invalid Stripe signature.");
  const stripe = await client(deps);
  let event: Stripe.Event;
  try {
    event = await (await loadStripe()).constructWebhookEvent(stripe, rawBody, signature, secret, deps.now());
  } catch {
    throw new HttpError(400, "bad_signature", "Invalid Stripe signature.");
  }
  const seen = await deps.db.select().from(billingEvents).where(eq(billingEvents.id, event.id)).get();
  if (seen) return { duplicate: true, type: event.type };
  const obj = event.data.object as unknown as Record<string, unknown>;
  let orgId: string | null = null;
  switch (event.type) {
    case "checkout.session.completed": {
      const meta = (obj.metadata as Record<string, string> | undefined) ?? {};
      if (meta.kind === "invoice_payment" && meta.invoiceDocId) {
        const { recordOnlineInvoicePayment } = await import("../invoices/stripe-pay");
        const rec = await recordOnlineInvoicePayment(deps, meta.invoiceDocId, Math.round(Number(obj.amount_total ?? 0)), String(obj.id ?? ""));
        orgId = rec.orgId ?? meta.orgId ?? null;
        break;
      }
      const subId = obj.subscription as string | undefined;
      const metaOrg = meta.orgId ?? (obj.client_reference_id as string | undefined);
      if (subId) {
        const sub = (await stripe.subscriptions.retrieve(subId)) as unknown as StripeSubscription;
        sub.metadata = { ...(sub.metadata ?? {}), ...(metaOrg ? { orgId: metaOrg } : {}) };
        orgId = (await syncSubscription(deps, sub))?.orgId ?? null;
      }
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
      orgId = (await syncSubscription(deps, obj as unknown as StripeSubscription))?.orgId ?? null;
      break;
    case "customer.subscription.deleted":
      orgId = (await syncSubscription(deps, obj as unknown as StripeSubscription, true))?.orgId ?? null;
      break;
    case "invoice.payment_failed":
    case "invoice.paid": {
      const org = await findOrg(deps, obj.customer as string);
      orgId = org?.id ?? null;
      if (org) {
        await audit(deps.db, {
          orgId: org.id, action: event.type === "invoice.paid" ? "billing.invoice_paid" : "billing.payment_failed",
          metadata: { amount: obj.amount_paid ?? obj.amount_due, currency: obj.currency, number: obj.number },
        });
        if (event.type === "invoice.paid") {
          await onInvoicePaid(deps, org, obj);
          // R62: a referred workspace's first paid payment starts its referral's refund window. Never fails the webhook.
          await onReferralPayment(deps, org, obj).catch((err) => deps.reportError?.(err, { where: "referral.payment", org: org.id }));
        } else await onPaymentFailed(deps, org, obj);
      }
      break;
    }
    // R62: a refund inside the refund window voids the referral (the grant job checks again before crediting).
    case "charge.refunded": {
      const org = await findOrg(deps, obj.customer as string);
      orgId = org?.id ?? null;
      if (org) await onReferralRefund(deps, org).catch((err) => deps.reportError?.(err, { where: "referral.refund", org: org.id }));
      break;
    }
    default:
      break;
  }
  // OPS1-0174: the plain summary of the event is stored in billing_events.summary (./ops1-0174.ts).
  await deps.db.insert(billingEvents).values({ id: event.id, type: event.type, orgId, ...billingEventSummaryField(summarizeStripeEvent(event.type, obj)) }).onConflictDoNothing();
  return { duplicate: false, type: event.type, orgId };
}
