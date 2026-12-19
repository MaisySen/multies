/**
 * Online card payments for invoices (#112): Stripe Checkout (platform or Stripe Connect)
 * with deterministic HMAC-signed test-mode sessions when testMode is active or live keys are absent.
 */
import { eq, sql } from "drizzle-orm";
import type { Deps } from "../../context";
import { invoiceDocs, invoicePayments } from "../../db/schema";
import { hmacSha256Hex, randomToken, safeEqual } from "../../lib/crypto";
import { HttpError, notFound } from "../../lib/errors";
import { sortableId } from "../suite/common";
import { findByToken } from "./invoices";

export const STRIPE_ACCOUNT_RE = /^acct_[A-Za-z0-9_]{6,64}$/;

export function validStripeAccountId(raw: string | null | undefined): boolean {
  if (!raw || !raw.trim()) return true;
  return STRIPE_ACCOUNT_RE.test(raw.trim());
}

export async function createInvoiceCheckoutSession(
  deps: Deps,
  token: string,
  requestOrigin?: string,
): Promise<{
  checkoutSessionId: string;
  checkoutUrl: string;
  amountCents: number;
  currency: string;
  testMode: boolean;
}> {
  const f = await findByToken(deps, token);
  if (!f || f.raw.kind !== "invoice") throw notFound("Invoice");
  if (f.raw.status === "void") throw new HttpError(409, "voided", "This invoice has been cancelled.");
  if (f.raw.status !== "issued") throw new HttpError(409, "not_payable", "This invoice is not payable.");
  if (!f.settings.onlinePayEnabled) {
    throw new HttpError(409, "online_pay_disabled", "Online card payments are not enabled for this invoice.");
  }

  const owingCents = Math.max(0, f.raw.totalCents - f.raw.paidCents - f.raw.creditedCents);
  if (owingCents <= 0) {
    throw new HttpError(409, "already_paid", "This invoice is already paid in full.");
  }

  const origin = (requestOrigin || deps.config.appUrl).replace(/\/+$/, "");
  const stripeSecretKey = deps.config.billing.stripeSecretKey;
  const useSimulatedCheckout = Boolean(f.settings.stripeTestMode) || !stripeSecretKey;

  if (useSimulatedCheckout) {
    if (deps.config.mode === "production" && !f.settings.stripeTestMode && !stripeSecretKey) {
      throw new HttpError(503, "stripe_not_configured", "Online card payments are not configured yet.");
    }
    const nonce = randomToken(10).replace(/[^A-Za-z0-9]/g, "").slice(0, 12) || "testnonce12";
    const sig = (await hmacSha256Hex(deps.config.appSecret, `invpay:${f.raw.id}:${owingCents}:${nonce}`)).slice(0, 24);
    const checkoutSessionId = `cs_test_inv_${nonce}_${owingCents}_${sig}`;
    const checkoutUrl = `${origin}/i/${encodeURIComponent(token)}?payment=success&session_id=${encodeURIComponent(checkoutSessionId)}`;
    return {
      checkoutSessionId,
      checkoutUrl,
      amountCents: owingCents,
      currency: f.raw.currency,
      testMode: true,
    };
  }

  const body = new URLSearchParams();
  body.set("mode", "payment");
  body.set("line_items[0][price_data][currency]", f.raw.currency.toLowerCase());
  body.set("line_items[0][price_data][unit_amount]", String(owingCents));
  body.set("line_items[0][price_data][product_data][name]", f.raw.number ? `Invoice ${f.raw.number}` : f.doc.title || "Invoice");
  body.set("line_items[0][quantity]", "1");
  body.set("client_reference_id", f.raw.id);
  body.set("metadata[kind]", "invoice_payment");
  body.set("metadata[invoiceDocId]", f.raw.id);
  body.set("metadata[orgId]", f.raw.orgId);
  body.set("metadata[viewToken]", token);
  body.set("success_url", `${origin}/i/${encodeURIComponent(token)}?payment=success&session_id={CHECKOUT_SESSION_ID}`);
  body.set("cancel_url", `${origin}/i/${encodeURIComponent(token)}?payment=cancelled`);
  if (f.raw.buyerEmail) body.set("customer_email", f.raw.buyerEmail);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${stripeSecretKey}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (f.settings.stripeAccountId) {
    headers["Stripe-Account"] = f.settings.stripeAccountId;
  }

  const res = await deps.fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers,
    body: body.toString(),
  });
  if (!res.ok) {
    deps.log?.warn("invoices.stripe_checkout_failed", { status: res.status, docId: f.raw.id });
    throw new HttpError(502, "stripe_error", `Stripe could not create the checkout session (status ${res.status}).`);
  }

  const data = (await res.json()) as { id?: string; url?: string };
  if (!data.id || !data.url) {
    throw new HttpError(502, "stripe_error", "Stripe returned an incomplete checkout session response.");
  }

  return {
    checkoutSessionId: data.id,
    checkoutUrl: data.url,
    amountCents: owingCents,
    currency: f.raw.currency,
    testMode: Boolean(deps.config.billing.testMode),
  };
}

export async function recordOnlineInvoicePayment(
  deps: Deps,
  docId: string,
  amountCents: number,
  checkoutSessionId: string,
): Promise<{ recorded: boolean; alreadyRecorded?: boolean; amountCents?: number; orgId?: string }> {
  if (!checkoutSessionId || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return { recorded: false };
  }
  const existing = await deps.db
    .select({ id: invoicePayments.id, orgId: invoicePayments.orgId, amountCents: invoicePayments.amountCents })
    .from(invoicePayments)
    .where(eq(invoicePayments.checkoutSessionId, checkoutSessionId))
    .get();
  if (existing) {
    return { recorded: false, alreadyRecorded: true, amountCents: existing.amountCents, orgId: existing.orgId };
  }

  const doc = await deps.db.select().from(invoiceDocs).where(eq(invoiceDocs.id, docId)).get();
  if (!doc || doc.kind !== "invoice" || doc.status !== "issued") {
    return { recorded: false };
  }
  const owing = Math.max(0, doc.totalCents - doc.paidCents - doc.creditedCents);
  const credit = Math.min(amountCents, owing);
  if (credit <= 0) {
    return { recorded: false, alreadyRecorded: true, orgId: doc.orgId };
  }

  const now = deps.now();
  try {
    await deps.db.insert(invoicePayments).values({
      id: sortableId("pay", now.getTime()),
      orgId: doc.orgId,
      docId: doc.id,
      amountCents: credit,
      paidOn: now.toISOString().slice(0, 10),
      method: "card",
      reference: checkoutSessionId,
      checkoutSessionId,
      createdBy: "online_checkout",
      createdAt: now,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unique/i.test(msg)) {
      return { recorded: false, alreadyRecorded: true, orgId: doc.orgId };
    }
    throw err;
  }

  await deps.db
    .update(invoiceDocs)
    .set({
      paidCents: sql`${invoiceDocs.paidCents} + ${credit}`,
      updatedAt: now,
    })
    .where(eq(invoiceDocs.id, doc.id));

  return { recorded: true, amountCents: credit, orgId: doc.orgId };
}

export async function confirmInvoiceCheckout(
  deps: Deps,
  token: string,
  sessionId: string,
): Promise<{ ok: true; recorded: boolean; alreadyRecorded?: boolean; amountCents?: number }> {
  const f = await findByToken(deps, token);
  if (!f || f.raw.kind !== "invoice") throw notFound("Invoice");
  if (f.raw.status !== "issued") throw new HttpError(409, "not_payable", "This invoice is not payable.");

  const cleanSession = sessionId.trim();
  if (!cleanSession || cleanSession.length > 160) {
    throw new HttpError(400, "invalid_session", "Invalid checkout session.");
  }

  const existing = await deps.db
    .select({ id: invoicePayments.id, amountCents: invoicePayments.amountCents })
    .from(invoicePayments)
    .where(eq(invoicePayments.checkoutSessionId, cleanSession))
    .get();
  if (existing) {
    return { ok: true, recorded: false, alreadyRecorded: true, amountCents: existing.amountCents };
  }

  if (cleanSession.startsWith("cs_test_inv_")) {
    const m = /^cs_test_inv_([A-Za-z0-9]+)_(\d+)_([a-f0-9]{24})$/.exec(cleanSession);
    if (!m) throw new HttpError(400, "invalid_session", "Invalid test checkout session.");
    const [, nonce, amountRaw, sig] = m;
    const amountCents = Number(amountRaw);
    const expectedSig = (await hmacSha256Hex(deps.config.appSecret, `invpay:${f.raw.id}:${amountCents}:${nonce}`)).slice(0, 24);
    if (!safeEqual(sig, expectedSig)) {
      throw new HttpError(400, "invalid_session", "Checkout session verification failed.");
    }
    const res = await recordOnlineInvoicePayment(deps, f.raw.id, amountCents, cleanSession);
    return { ok: true, recorded: res.recorded, alreadyRecorded: res.alreadyRecorded, amountCents: res.amountCents };
  }

  const stripeSecretKey = deps.config.billing.stripeSecretKey;
  if (!stripeSecretKey) {
    throw new HttpError(503, "stripe_not_configured", "Stripe is not configured.");
  }

  const headers: Record<string, string> = { Authorization: `Bearer ${stripeSecretKey}` };
  if (f.settings.stripeAccountId) headers["Stripe-Account"] = f.settings.stripeAccountId;

  const res = await deps.fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(cleanSession)}`, { headers });
  if (!res.ok) {
    throw new HttpError(502, "stripe_error", `Could not verify checkout session (status ${res.status}).`);
  }
  const session = (await res.json()) as {
    id?: string;
    payment_status?: string;
    amount_total?: number;
    metadata?: Record<string, string>;
  };
  if (session.payment_status !== "paid") {
    throw new HttpError(409, "payment_incomplete", "This card payment has not completed yet.");
  }
  if (session.metadata?.invoiceDocId && session.metadata.invoiceDocId !== f.raw.id) {
    throw new HttpError(403, "session_mismatch", "This checkout session belongs to another invoice.");
  }
  const amountCents = Math.round(Number(session.amount_total ?? 0));
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new HttpError(400, "invalid_session", "Stripe returned an invalid payment amount.");
  }
  const rec = await recordOnlineInvoicePayment(deps, f.raw.id, amountCents, cleanSession);
  return { ok: true, recorded: rec.recorded, alreadyRecorded: rec.alreadyRecorded, amountCents: rec.amountCents };
}
