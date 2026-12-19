/**
 * Forms Engine v2 Stripe Connect payments (0% Multies platform fee).
 * Always recomputes authoritative price server-side via evaluateFormGraph,
 * supports test-mode PaymentIntents without live Stripe keys, and reconciles
 * Stripe Connect webhook events back onto form_submissions.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { formSubmissions, formVersions, forms } from "../../db/schema";
import { hmacSha256Hex, randomToken, safeEqual } from "../../lib/crypto";
import { HttpError, notFound } from "../../lib/errors";
import { canManageForm, requireFormOpen } from "./common";
import { assertWritable, recordWrite, type SuiteActor } from "../suite/common";
import {
  evaluateFormGraph,
  legacyFieldsToDefinitionV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";

const STRIPE_ACCOUNT_RE = /^acct_[A-Za-z0-9_]{6,64}$/;
const WEBHOOK_TOLERANCE_SEC = 300;

export async function configureFormStripeConnect(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  input: { stripeAccountId: string | null; testMode?: boolean },
): Promise<{ stripeAccountId: string | null; testMode: boolean }> {
  assertWritable(actor);
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");
  if (!canManageForm(actor, form.createdById)) {
    throw new HttpError(403, "forbidden", "Only admins or the form creator can change payment settings.");
  }

  let stripeAccountId: string | null = null;
  if (input.stripeAccountId !== null && input.stripeAccountId.trim() !== "") {
    const trimmed = input.stripeAccountId.trim();
    if (!STRIPE_ACCOUNT_RE.test(trimmed)) {
      throw new HttpError(422, "validation_failed", "Enter a valid Stripe Connect account ID starting with acct_.");
    }
    stripeAccountId = trimmed;
  }

  const testMode = input.testMode !== undefined ? Boolean(input.testMode) : Boolean(form.stripeTestMode);
  await deps.db
    .update(forms)
    .set({
      stripeAccountId,
      stripeTestMode: testMode,
      updatedAt: deps.now(),
    })
    .where(eq(forms.id, form.id));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: form.id,
    op: "update",
    verb: "form.stripe_configured",
    data: { connected: !!stripeAccountId, testMode },
  });

  return { stripeAccountId, testMode };
}

function parseDefinition(raw: string | null | undefined): FormDefinitionV2 | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as FormDefinitionV2;
    if (parsed && parsed.schemaVersion === 2 && Array.isArray(parsed.blocks)) return parsed;
    return null;
  } catch {
    return null;
  }
}

async function loadAuthoritativeDefinition(deps: Deps, form: typeof forms.$inferSelect): Promise<FormDefinitionV2> {
  const published = await deps.db
    .select({ definitionJson: formVersions.definitionJson })
    .from(formVersions)
    .where(and(eq(formVersions.formId, form.id), eq(formVersions.status, "published")))
    .orderBy(desc(formVersions.version))
    .limit(1);

  const fromPublished = parseDefinition(published[0]?.definitionJson);
  if (fromPublished) return fromPublished;

  const fromDraft = parseDefinition(form.definitionV2);
  if (fromDraft) return fromDraft;

  let legacyFields: Parameters<typeof legacyFieldsToDefinitionV2>[2];
  try {
    legacyFields = JSON.parse(form.fields) as Parameters<typeof legacyFieldsToDefinitionV2>[2];
  } catch {
    legacyFields = [];
  }
  return legacyFieldsToDefinitionV2(form.name, form.description, legacyFields);
}

export type FormPaymentInterval = "one_time" | "month" | "year";

function normalizePaymentInterval(raw: string | null | undefined): FormPaymentInterval {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "month" || s === "monthly") return "month";
  if (s === "year" || s === "yearly" || s === "annual") return "year";
  return "one_time";
}

export async function createFormPaymentIntent(
  deps: Deps,
  input: {
    formId: string;
    answers: Record<string, unknown>;
    hidden?: Record<string, string>;
    paymentInterval?: "one_time" | "once" | "month" | "year";
  },
): Promise<{
  mode: "payment" | "subscription";
  interval: FormPaymentInterval;
  paymentIntentId: string;
  clientSecret: string;
  checkoutSessionId?: string;
  checkoutUrl?: string;
  amountCents: number;
  currency: string;
  testMode: boolean;
  applicationFeeCents: 0;
}> {
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, input.formId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  if (!form.enabled) throw notFound("Form");
  const definition = await loadAuthoritativeDefinition(deps, form);
  requireFormOpen(definition.settings, form.submitCount, deps.now());
  const evaluated = evaluateFormGraph(definition, input.answers ?? {}, input.hidden ?? {});
  if (evaluated.submissionBlock) {
    throw new HttpError(422, "submission_blocked", evaluated.submissionBlock.message);
  }
  const amountCents = evaluated.priceCents;

  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new HttpError(422, "invalid_amount", "Payment amount must be greater than zero.");
  }

  const visibleSet = new Set(evaluated.visibleBlockIds);
  const payBlock = definition.blocks.find((b) => b.type === "payment" && visibleSet.has(b.id));
  const currency = (payBlock?.paymentCurrency || definition.settings.defaultCurrency || "AUD").trim().toUpperCase();
  const interval = normalizePaymentInterval(input.paymentInterval ?? payBlock?.paymentInterval);
  const isSubscription = interval === "month" || interval === "year";
  const mode: "payment" | "subscription" = isSubscription ? "subscription" : "payment";

  const stripeSecretKey = deps.config.billing.stripeSecretKey;
  const formTestMode = Boolean(form.stripeTestMode);
  const effectiveTestMode = formTestMode || Boolean(deps.config.billing.testMode) || !stripeSecretKey;

  if (!form.stripeAccountId && !formTestMode) {
    throw new HttpError(409, "stripe_not_connected", "Connect a Stripe account before taking payments on this form.");
  }

  // Deterministic/local test-mode session or PaymentIntent when running in form test mode without live Stripe credentials
  if (formTestMode && (!stripeSecretKey || !form.stripeAccountId)) {
    const token = randomToken(18).replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
    const secretPart = randomToken(18).replace(/[^A-Za-z0-9]/g, "").slice(0, 24);
    if (isSubscription) {
      const checkoutSessionId = `cs_test_${token}`;
      return {
        mode,
        interval,
        paymentIntentId: checkoutSessionId,
        clientSecret: `${checkoutSessionId}_secret_${secretPart}`,
        checkoutSessionId,
        checkoutUrl: `${deps.config.appUrl.replace(/\/+$/, "")}/f/${form.slug}?checkout=${checkoutSessionId}`,
        amountCents,
        currency,
        testMode: true,
        applicationFeeCents: 0,
      };
    }
    const paymentIntentId = `pi_test_${token}`;
    return {
      mode,
      interval,
      paymentIntentId,
      clientSecret: `${paymentIntentId}_secret_${secretPart}`,
      amountCents,
      currency,
      testMode: true,
      applicationFeeCents: 0,
    };
  }

  if (!stripeSecretKey) {
    throw new HttpError(409, "stripe_not_configured", "Stripe payments are not configured on this server.");
  }

  if (isSubscription) {
    const origin = deps.config.appUrl.replace(/\/+$/, "");
    const productName = (payBlock?.paymentLabel || payBlock?.label || form.name || "Subscription").trim().slice(0, 120);
    const body = new URLSearchParams();
    body.set("mode", "subscription");
    body.set("line_items[0][price_data][currency]", currency.toLowerCase());
    body.set("line_items[0][price_data][unit_amount]", String(amountCents));
    body.set("line_items[0][price_data][recurring][interval]", interval);
    body.set("line_items[0][price_data][product_data][name]", productName);
    body.set("line_items[0][quantity]", "1");
    body.set("subscription_data[application_fee_percent]", "0");
    body.set("subscription_data[metadata][formId]", form.id);
    body.set("subscription_data[metadata][orgId]", form.orgId);
    body.set("metadata[formId]", form.id);
    body.set("metadata[orgId]", form.orgId);
    body.set("success_url", `${origin}/f/${form.slug}?payment=success&session_id={CHECKOUT_SESSION_ID}`);
    body.set("cancel_url", `${origin}/f/${form.slug}?payment=cancelled`);

    const res = await deps.fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeSecretKey}`,
        "Stripe-Account": form.stripeAccountId!,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });

    if (!res.ok) {
      deps.log?.warn("forms.stripe_subscription_session_failed", { status: res.status, formId: form.id });
      throw new HttpError(
        502,
        "stripe_error",
        `Stripe could not create the subscription session (status ${res.status}).`,
      );
    }

    const data = (await res.json()) as { id?: string; url?: string; client_secret?: string };
    if (!data.id) {
      throw new HttpError(502, "stripe_error", "Stripe returned an incomplete checkout session response.");
    }

    return {
      mode,
      interval,
      paymentIntentId: data.id,
      clientSecret: data.client_secret ?? "",
      checkoutSessionId: data.id,
      checkoutUrl: data.url,
      amountCents,
      currency,
      testMode: effectiveTestMode,
      applicationFeeCents: 0,
    };
  }

  const body = new URLSearchParams();
  body.set("amount", String(amountCents));
  body.set("currency", currency.toLowerCase());
  body.set("application_fee_amount", "0");
  body.set("automatic_payment_methods[enabled]", "true");
  body.set("metadata[formId]", form.id);
  body.set("metadata[orgId]", form.orgId);

  const res = await deps.fetch("https://api.stripe.com/v1/payment_intents", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeSecretKey}`,
      "Stripe-Account": form.stripeAccountId!,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  if (!res.ok) {
    deps.log?.warn("forms.stripe_payment_intent_failed", { status: res.status, formId: form.id });
    throw new HttpError(
      502,
      "stripe_error",
      `Stripe could not create the payment intent (status ${res.status}).`,
    );
  }

  const data = (await res.json()) as { id?: string; client_secret?: string };
  if (!data.id || !data.client_secret) {
    throw new HttpError(502, "stripe_error", "Stripe returned an incomplete payment intent response.");
  }

  return {
    mode,
    interval,
    paymentIntentId: data.id,
    clientSecret: data.client_secret,
    amountCents,
    currency,
    testMode: effectiveTestMode,
    applicationFeeCents: 0,
  };
}

/** Parses and verifies a standard Stripe-Signature header (`t=<sec>,v1=<hex>`). */
async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  nowMs: number,
): Promise<boolean> {
  const parts = signatureHeader.split(",").map((p) => p.trim());
  let timestamp = "";
  const v1Sigs: string[] = [];
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim();
    const v = part.slice(eqIdx + 1).trim();
    if (k === "t") timestamp = v;
    else if (k === "v1" && v) v1Sigs.push(v);
  }
  const tsNum = Number(timestamp);
  if (!timestamp || !Number.isFinite(tsNum) || v1Sigs.length === 0) return false;
  const ageSec = Math.abs(Math.floor(nowMs / 1000) - tsNum);
  if (ageSec > WEBHOOK_TOLERANCE_SEC) return false;

  const expected = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`);
  return v1Sigs.some((sig) => safeEqual(sig, expected));
}

interface StripeEventPayload {
  id?: string;
  type?: string;
  livemode?: boolean;
  data?: {
    object?: {
      id?: string;
      payment_intent?: string | { id?: string } | null;
      amount?: number;
      amount_received?: number;
      amount_total?: number;
      currency?: string;
      metadata?: Record<string, string>;
    };
  };
}

export async function reconcileStripeConnectWebhook(
  deps: Deps,
  rawBody: string,
  signatureHeader: string | undefined,
): Promise<{ handled: boolean; submissionId?: string; status?: string }> {
  const webhookSecret = deps.config.billing.stripeWebhookSecret;
  if (webhookSecret) {
    if (!signatureHeader) {
      throw new HttpError(400, "invalid_signature", "Missing Stripe-Signature header.");
    }
    const ok = await verifyStripeSignature(rawBody, signatureHeader, webhookSecret, deps.now().getTime());
    if (!ok) {
      throw new HttpError(400, "invalid_signature", "Invalid Stripe webhook signature.");
    }
  } else if (deps.config.mode === "production") {
    throw new HttpError(503, "webhook_not_configured", "Stripe webhook secret is not configured.");
  } else if (signatureHeader && signatureHeader.includes("t=")) {
    const ok = await verifyStripeSignature(rawBody, signatureHeader, deps.config.appSecret, deps.now().getTime());
    if (!ok) {
      throw new HttpError(400, "invalid_signature", "Invalid test Stripe webhook signature.");
    }
  }

  let event: StripeEventPayload;
  try {
    event = JSON.parse(rawBody) as StripeEventPayload;
  } catch {
    throw new HttpError(400, "invalid_json", "Invalid JSON payload.");
  }

  if (!webhookSecret && event.livemode === true) {
    throw new HttpError(400, "invalid_signature", "Live webhook events require STRIPE_WEBHOOK_SECRET.");
  }

  const eventType = event.type ?? "";
  let nextStatus: "paid" | "failed" | "refunded" | null = null;
  if (eventType === "payment_intent.succeeded" || eventType === "checkout.session.completed") nextStatus = "paid";
  else if (eventType === "payment_intent.payment_failed" || eventType === "payment_intent.canceled") nextStatus = "failed";
  else if (eventType === "charge.refunded") nextStatus = "refunded";

  if (!nextStatus) {
    return { handled: false };
  }

  const obj = event.data?.object;
  if (!obj) return { handled: false };

  if (eventType === "checkout.session.completed" && obj.metadata?.kind === "invoice_payment" && obj.metadata?.invoiceDocId) {
    const { recordOnlineInvoicePayment } = await import("../invoices/stripe-pay");
    const amt = typeof obj.amount_total === "number" && obj.amount_total > 0 ? Math.round(obj.amount_total) : typeof obj.amount_received === "number" && obj.amount_received > 0 ? Math.round(obj.amount_received) : typeof obj.amount === "number" && obj.amount > 0 ? Math.round(obj.amount) : 0;
    const rec = await recordOnlineInvoicePayment(deps, obj.metadata.invoiceDocId, amt, String(obj.id ?? ""));
    return { handled: rec.recorded || Boolean(rec.alreadyRecorded), status: "paid" };
  }

  const paymentIntentId =
    eventType === "charge.refunded"
      ? typeof obj.payment_intent === "string"
        ? obj.payment_intent
        : obj.payment_intent?.id
      : obj.id;

  let submission: typeof formSubmissions.$inferSelect | undefined;
  if (paymentIntentId) {
    submission = await deps.db
      .select()
      .from(formSubmissions)
      .where(eq(formSubmissions.paymentIntentId, paymentIntentId))
      .get();
  }
  if (!submission && obj.metadata?.submissionId) {
    submission = await deps.db
      .select()
      .from(formSubmissions)
      .where(eq(formSubmissions.id, obj.metadata.submissionId))
      .get();
  }

  if (!submission) {
    return { handled: false };
  }

  const amountCents =
    typeof obj.amount_received === "number" && obj.amount_received > 0
      ? Math.round(obj.amount_received)
      : typeof obj.amount === "number" && obj.amount > 0
        ? Math.round(obj.amount)
        : submission.paymentAmountCents;

  const currency =
    typeof obj.currency === "string" && obj.currency.trim()
      ? obj.currency.trim().toUpperCase()
      : submission.paymentCurrency;

  await deps.db
    .update(formSubmissions)
    .set({
      paymentStatus: nextStatus,
      ...(paymentIntentId ? { paymentIntentId } : {}),
      ...(amountCents !== null && amountCents !== undefined ? { paymentAmountCents: amountCents } : {}),
      ...(currency ? { paymentCurrency: currency } : {}),
    })
    .where(eq(formSubmissions.id, submission.id));

  return {
    handled: true,
    submissionId: submission.id,
    status: nextStatus,
  };
}
