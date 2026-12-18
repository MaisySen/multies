/**
 * Forms Engine v2: post-submit action graph (lead_upsert, quote_invoice, table_sync,
 * conditional when, error isolation), Stripe Connect 0% platform fee payments and webhook
 * reconciliation, and ADR 0002 compliant AI blocks and cross-form synthesis.
 */
import { describe, it, expect, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import {
  contacts,
  formSubmissions,
  forms,
  invoiceDocs,
  members,
  tableRows,
  users,
} from "@/server/db/schema";
import { hmacSha256Hex } from "@/server/lib/crypto";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  evaluateFormGraph,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import type { SuiteActor } from "@/server/services/suite/common";
import { createTable } from "@/server/services/tables-r125";
import { setAiTrust } from "@/server/services/ai-trust-td1";
import { executePostSubmitActions } from "@/server/services/forms/actions";
import { mappedLeadName } from "@/server/services/forms/lead-name";
import {
  configureFormStripeConnect,
  createFormPaymentIntent,
  reconcileStripeConnectWebhook,
} from "@/server/services/forms/stripe-connect";
import {
  runAiClarifyProbe,
  runAiFaqAnswer,
  synthesizeFormInsights,
} from "@/server/services/forms/ai-blocks";

async function setup(env: Record<string, string> = {}, opts: { fetch?: typeof fetch } = {}) {
  const ctx = await makeTestApp(
    {
      APP_URL: "http://localhost",
      FORMS_V2: "on",
      INVOICES_ENABLED: "true",
      TABLES_R125: "on",
      ASK_TD1: "on",
      ...env,
    },
    opts,
  );
  const fixedNow = Date.parse("2026-12-14T09:00:00Z");
  ctx.deps.now = () => new Date(fixedNow);

  const owner = new Client(ctx.app);
  await owner.signup("owner@acme.test", "Ada Owner", "Acme Studio");

  const u = await ctx.db.select().from(users).where(eq(users.email, "owner@acme.test")).get();
  if (!u) throw new Error("owner user missing");
  const m = await ctx.db.select().from(members).where(eq(members.userId, u.id)).get();
  if (!m) throw new Error("owner membership missing");

  const actor: SuiteActor = {
    orgId: m.organizationId,
    userId: u.id,
    email: u.email,
    name: u.name,
    role: "owner",
  };

  return { ...ctx, owner, actor, orgId: m.organizationId, userId: u.id, fixedNow };
}

function makeDefinition(overrides: Partial<FormDefinitionV2> = {}): FormDefinitionV2 {
  return {
    schemaVersion: 2,
    title: "Project Intake",
    description: "Collect project details",
    blocks: [
      { id: "full_name", ref: "full_name", type: "text", label: "Name", required: true },
      { id: "work_email", ref: "work_email", type: "email", label: "Email", required: true },
      { id: "phone", ref: "phone", type: "phone", label: "Phone" },
      {
        id: "package",
        ref: "package",
        type: "select",
        label: "Package",
        options: [
          { id: "starter", label: "Starter", value: "starter", priceCents: 4900 },
          { id: "pro", label: "Pro", value: "pro", priceCents: 14900 },
        ],
      },
      { id: "notes", ref: "notes", type: "textarea", label: "Notes" },
    ],
    logic: [],
    outcomes: [],
    variables: {},
    theme: { ...DEFAULT_THEME_V2 },
    settings: { ...DEFAULT_SETTINGS_V2, defaultCurrency: "AUD" },
    actions: [],
    ...overrides,
  };
}

async function seedForm(
  ctx: Awaited<ReturnType<typeof setup>>,
  id: string,
  def: FormDefinitionV2,
  extra: Partial<typeof forms.$inferInsert> = {},
) {
  const now = ctx.deps.now();
  await ctx.db.insert(forms).values({
    id,
    orgId: ctx.orgId,
    name: def.title,
    description: def.description ?? "",
    slug: `slug-${id}`,
    fields: "[]",
    definitionV2: JSON.stringify(def),
    publishedVersion: 1,
    draftVersion: 1,
    createdByType: "member",
    createdById: ctx.userId,
    createdAt: now,
    updatedAt: now,
    ...extra,
  });
}

describe("Forms v2 post-submit actions", () => {
  it("requires an enabled lead mapping and a stored short text answer for name-only intake", () => {
    const def = makeDefinition();
    const config = { allowNameOnly: true, nameField: "full_name" };
    const action = { id: "lead", type: "lead_upsert" as const, enabled: true, config };
    const answers = { full_name: "  Pat  ", work_email: "other@example.test" };
    expect(mappedLeadName(def, answers, action)).toBe("Pat");
    expect(mappedLeadName(def, answers, { ...action, enabled: false })).toBe("");
    expect(mappedLeadName(def, answers, { ...action, config: { nameField: "full_name" } })).toBe("");
    expect(mappedLeadName(def, answers, { ...action, config: { ...config, nameField: "work_email" } })).toBe("");
    expect(mappedLeadName(def, {}, action)).toBe("");
    expect(mappedLeadName(def, { full_name: "  " }, action)).toBe("");
  });

  it("runs lead_upsert (create + update), quote_invoice with computed priceCents, and table_sync", async () => {
    const ctx = await setup();
    const tbl = await createTable(ctx.deps, ctx.actor, { title: "Intake Tracker" });

    const def = makeDefinition({
      actions: [
        {
          id: "act_lead",
          type: "lead_upsert",
          enabled: true,
          config: {
            email: "{{work_email}}",
            name: "{{full_name}}",
            phone: "{{phone}}",
            notes: "Selected {{package}}: {{notes}}",
          },
        },
        {
          id: "act_quote",
          type: "quote_invoice",
          enabled: true,
          config: {
            kind: "quote",
            description: "Website package ({{package}})",
          },
        },
        {
          id: "act_table",
          type: "table_sync",
          enabled: true,
          config: {
            tableDocId: tbl.id,
            fieldMap: {
              Name: "{{full_name}}",
              Notes: "Package {{package}} - {{notes}}",
            },
          },
        },
      ],
    });
    await seedForm(ctx, "frm_act1", def);

    const answers = {
      full_name: "Grace Hopper",
      work_email: "grace@navy.example",
      phone: "+61400111222",
      package: "pro",
      notes: "Need launch in June",
    };
    const evaluated = evaluateFormGraph(def, answers);
    expect(evaluated.priceCents).toBe(14900);

    const results = await executePostSubmitActions(ctx.deps, {
      orgId: ctx.orgId,
      formId: "frm_act1",
      submissionId: "sub_001",
      definition: def,
      answers,
      evaluated,
    });

    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({ nodeId: "act_lead", type: "lead_upsert", status: "ok" });
    expect(results[0].entityId).toBeTruthy();

    expect(results[1]).toMatchObject({ nodeId: "act_quote", type: "quote_invoice", status: "ok" });
    expect(results[1].entityId).toBeTruthy();
    expect(results[1].url).toContain(results[1].entityId!);

    expect(results[2]).toMatchObject({ nodeId: "act_table", type: "table_sync", status: "ok" });
    expect(results[2].entityId).toBeTruthy();

    // Verify contact created
    const contactRows = await ctx.db
      .select()
      .from(contacts)
      .where(and(eq(contacts.orgId, ctx.orgId), eq(contacts.email, "grace@navy.example")));
    expect(contactRows).toHaveLength(1);
    expect(contactRows[0].name).toBe("Grace Hopper");
    expect(contactRows[0].phone).toBe("+61400111222");

    // Verify quote created with computed unitCents (GST exclusive adds 10% GST on top of 14900 subtotal)
    const quoteRow = await ctx.db
      .select()
      .from(invoiceDocs)
      .where(eq(invoiceDocs.id, results[1].entityId!))
      .get();
    expect(quoteRow).toBeTruthy();
    expect(quoteRow!.kind).toBe("quote");
    expect(quoteRow!.subtotalCents).toBe(14900);
    expect(quoteRow!.buyerEmail).toBe("grace@navy.example");
    expect(quoteRow!.contactId).toBe(results[0].entityId);

    // Verify table row inserted
    const tRows = await ctx.db
      .select()
      .from(tableRows)
      .where(and(eq(tableRows.orgId, ctx.orgId), eq(tableRows.docId, tbl.id)));
    expect(tRows).toHaveLength(1);
    expect(tRows[0].id).toBe(results[2].entityId);
    expect(tRows[0].searchText.toLowerCase()).toContain("grace hopper");

    // Re-running lead_upsert with same email updates the existing contact instead of duplicating
    const updateResults = await executePostSubmitActions(ctx.deps, {
      orgId: ctx.orgId,
      formId: "frm_act1",
      submissionId: "sub_002",
      definition: { ...def, actions: [def.actions[0]] },
      answers: { ...answers, full_name: "Admiral Grace Hopper", phone: "+61499888777" },
      evaluated,
    });
    expect(updateResults[0].status).toBe("ok");
    expect(updateResults[0].entityId).toBe(results[0].entityId);

    const updatedContact = await ctx.db
      .select()
      .from(contacts)
      .where(eq(contacts.id, results[0].entityId!))
      .get();
    expect(updatedContact!.name).toBe("Admiral Grace Hopper");
    expect(updatedContact!.phone).toBe("+61499888777");
  });

  it("honors conditional when skipping and isolates failing nodes from sibling actions", async () => {
    const ctx = await setup();
    const def = makeDefinition({
      actions: [
        {
          id: "act_skipped_when",
          type: "quote_invoice",
          enabled: true,
          when: { source: "package", op: "equals", value: "pro" },
          config: { kind: "quote" },
        },
        {
          id: "act_broken_table",
          type: "table_sync",
          enabled: true,
          config: { tableDocId: "doc_does_not_exist" },
        },
        {
          id: "act_lead_ok",
          type: "lead_upsert",
          enabled: true,
          when: { source: "package", op: "equals", value: "starter" },
          config: { email: "{{work_email}}", name: "{{full_name}}" },
        },
      ],
    });
    await seedForm(ctx, "frm_iso", def);

    const answers = {
      full_name: "Alan Turing",
      work_email: "alan@bletchley.example",
      package: "starter",
    };
    const evaluated = evaluateFormGraph(def, answers);

    const results = await executePostSubmitActions(ctx.deps, {
      orgId: ctx.orgId,
      formId: "frm_iso",
      submissionId: "sub_iso_1",
      definition: def,
      answers,
      evaluated,
    });

    expect(results[0]).toEqual({ nodeId: "act_skipped_when", type: "quote_invoice", status: "skipped" });
    expect(results[1].nodeId).toBe("act_broken_table");
    expect(results[1].status).toBe("error");
    expect(results[1].error).toBeTruthy();
    expect(results[2]).toMatchObject({ nodeId: "act_lead_ok", type: "lead_upsert", status: "ok" });
    expect(results[2].entityId).toBeTruthy();
  });
});

describe("Forms v2 Stripe Connect payments", () => {
  it("rejects paused, expired and full forms before attempting payment", async () => {
    const ctx = await setup();
    const checkout = (formId: string) => createFormPaymentIntent(ctx.deps, { formId, answers: {} });
    await seedForm(ctx, "paused", makeDefinition(), { enabled: false });
    await expect(checkout("paused")).rejects.toMatchObject({ status: 404 });
    await seedForm(ctx, "expired", makeDefinition({
      settings: { ...DEFAULT_SETTINGS_V2, closeAt: ctx.deps.now().toISOString(), closedMessage: "Registration ended" },
    }));
    await expect(checkout("expired")).rejects.toMatchObject({ code: "form_closed", message: "Registration ended" });
    await seedForm(ctx, "full", makeDefinition({
      settings: { ...DEFAULT_SETTINGS_V2, maxSubmissions: 1 },
    }), { submitCount: 1 });
    await expect(checkout("full")).rejects.toMatchObject({ code: "form_closed" });
  });

  it("does not start checkout for a branch where submission is blocked", async () => {
    const ctx = await setup();
    await seedForm(ctx, "frm_blocked", makeDefinition({
      logic: [{ id: "hold", match: "any", conditions: [{ source: "package", op: "equals", value: "pro" }],
        actions: [{ type: "hide_submit" }] }],
    }));
    await expect(createFormPaymentIntent(ctx.deps, { formId: "frm_blocked", answers: { package: "pro" } }))
      .rejects.toMatchObject({ code: "submission_blocked" });
  });
  it("recomputes authoritative price server-side, enforces 0% fee, and supports test mode", async () => {
    const ctx = await setup();
    const def = makeDefinition({
      blocks: [
        ...makeDefinition().blocks,
        {
          id: "pay_1",
          type: "payment",
          label: "Checkout",
          paymentCurrency: "AUD",
          paymentAmountVariable: "price_cents",
        },
      ],
    });
    await seedForm(ctx, "frm_pay", def);

    const configured = await configureFormStripeConnect(ctx.deps, ctx.actor, "frm_pay", {
      stripeAccountId: "acct_1TestConnect01",
      testMode: true,
    });
    expect(configured).toEqual({ stripeAccountId: "acct_1TestConnect01", testMode: true });

    // Attempt to tamper with payment block and price_cents in answers
    const intent = await createFormPaymentIntent(ctx.deps, {
      formId: "frm_pay",
      answers: {
        package: "pro",
        pay_1: 1,
        price_cents: 1,
        amountCents: 1,
      },
    });

    expect(intent.amountCents).toBe(14900);
    expect(intent.currency).toBe("AUD");
    expect(intent.testMode).toBe(true);
    expect(intent.applicationFeeCents).toBe(0);
    expect(intent.paymentIntentId).toMatch(/^pi_test_/);
    expect(intent.clientSecret).toContain(`${intent.paymentIntentId}_secret_`);
  });

  it("calls Stripe API with Stripe-Account header and application_fee_amount=0 when key is configured", async () => {
    const fetchSpy = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({ id: "pi_live_abc123", client_secret: "pi_live_abc123_secret_xyz" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const ctx = await setup({ STRIPE_SECRET_KEY: "sk_test_mock_key_123456" }, { fetch: fetchSpy as unknown as typeof fetch });
    const def = makeDefinition({
      blocks: [
        ...makeDefinition().blocks,
        { id: "pay_1", type: "payment", label: "Checkout", paymentCurrency: "USD", paymentAmountVariable: "price_cents" },
      ],
    });
    await seedForm(ctx, "frm_pay_live", def);
    await configureFormStripeConnect(ctx.deps, ctx.actor, "frm_pay_live", {
      stripeAccountId: "acct_1LiveConnect99",
      testMode: false,
    });

    const intent = await createFormPaymentIntent(ctx.deps, {
      formId: "frm_pay_live",
      answers: { package: "starter" },
    });

    expect(intent.paymentIntentId).toBe("pi_live_abc123");
    expect(intent.amountCents).toBe(4900);
    expect(intent.currency).toBe("USD");
    expect(intent.applicationFeeCents).toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toBe("https://api.stripe.com/v1/payment_intents");
    const headers = init?.headers as Record<string, string>;
    expect(headers["Stripe-Account"]).toBe("acct_1LiveConnect99");
    const params = new URLSearchParams(String(init?.body ?? ""));
    expect(params.get("amount")).toBe("4900");
    expect(params.get("currency")).toBe("usd");
    expect(params.get("application_fee_amount")).toBe("0");
  });

  it("verifies webhook signature and updates form_submissions.payment_status to paid", async () => {
    const webhookSecret = "whsec_test_forms_v2_secret";
    const ctx = await setup({ STRIPE_WEBHOOK_SECRET: webhookSecret });
    const def = makeDefinition();
    await seedForm(ctx, "frm_wh", def);

    await ctx.db.insert(formSubmissions).values({
      id: "sub_pay_1",
      orgId: ctx.orgId,
      formId: "frm_wh",
      data: JSON.stringify({ package: "pro" }),
      paymentStatus: "pending",
      paymentIntentId: "pi_test_reconcile_1",
      paymentAmountCents: 14900,
      paymentCurrency: "AUD",
      createdAt: ctx.deps.now(),
    });

    const payload = JSON.stringify({
      id: "evt_1",
      type: "payment_intent.succeeded",
      livemode: false,
      data: {
        object: {
          id: "pi_test_reconcile_1",
          amount_received: 14900,
          currency: "aud",
        },
      },
    });

    // Rejects invalid signature
    await expect(
      reconcileStripeConnectWebhook(ctx.deps, payload, "t=1700000000,v1=deadbeef"),
    ).rejects.toThrow(/Invalid Stripe webhook signature/i);

    const ts = Math.floor(ctx.deps.now().getTime() / 1000);
    const sig = await hmacSha256Hex(webhookSecret, `${ts}.${payload}`);
    const header = `t=${ts},v1=${sig}`;

    const res = await reconcileStripeConnectWebhook(ctx.deps, payload, header);
    expect(res).toEqual({ handled: true, submissionId: "sub_pay_1", status: "paid" });

    const updated = await ctx.db
      .select()
      .from(formSubmissions)
      .where(eq(formSubmissions.id, "sub_pay_1"))
      .get();
    expect(updated!.paymentStatus).toBe("paid");
    expect(updated!.paymentAmountCents).toBe(14900);
    expect(updated!.paymentCurrency).toBe("AUD");
  });
});

describe("Forms v2 AI blocks and cross-form synthesis (ADR 0002)", () => {
  it("enforces max 1 probe, skips detailed answers, and makes zero fetch calls when AI is off", async () => {
    const poisonedFetch = vi.fn(async () => {
      throw new Error("fetch must never be called when AI is off or no key exists");
    });
    const ctx = await setup({}, { fetch: poisonedFetch as unknown as typeof fetch });
    await setAiTrust(
      ctx.deps,
      { orgId: ctx.orgId, userId: ctx.userId, email: ctx.actor.email, role: "owner" },
      false,
    );

    const block: FormBlockV2 = {
      id: "q_goal",
      type: "ai_clarify",
      label: "What is your main goal?",
      aiMaxProbes: 1,
    };

    // Short answer with 0 prior probes -> deterministic heuristic, zero fetch
    const probe1 = await runAiClarifyProbe(ctx.deps, {
      orgId: ctx.orgId,
      formId: "frm_ai",
      block,
      answer: "More leads",
      priorProbes: 0,
    });
    expect(probe1.needsClarification).toBe(true);
    expect(probe1.source).toBe("heuristic");
    expect(probe1.question).toContain("What is your main goal?");
    expect(poisonedFetch).not.toHaveBeenCalled();

    // Prior probes already at max (1) -> skipped
    const probe2 = await runAiClarifyProbe(ctx.deps, {
      orgId: ctx.orgId,
      formId: "frm_ai",
      block,
      answer: "Still short",
      priorProbes: 1,
    });
    expect(probe2).toEqual({ needsClarification: false, question: null, source: "skipped" });

    // Detailed answer (>= 40 chars) -> skipped
    const detailed = await runAiClarifyProbe(ctx.deps, {
      orgId: ctx.orgId,
      formId: "frm_ai",
      block,
      answer: "We want to increase qualified inbound leads by 30 percent over the next quarter.",
      priorProbes: 0,
    });
    expect(detailed).toEqual({ needsClarification: false, question: null, source: "skipped" });
    expect(poisonedFetch).not.toHaveBeenCalled();
  });

  it("answers FAQ questions from grounded context fallback with zero fetch when AI is unavailable", async () => {
    const poisonedFetch = vi.fn(async () => {
      throw new Error("fetch must never be called without AI key");
    });
    const ctx = await setup({}, { fetch: poisonedFetch as unknown as typeof fetch });

    const faqBlock: FormBlockV2 = {
      id: "q_faq",
      type: "ai_faq",
      label: "Pricing FAQ",
      aiKnowledgeContext:
        "All plans include unlimited submissions and zero platform fees. Refunds are processed within 14 days of purchase.",
    };

    const ans = await runAiFaqAnswer(ctx.deps, {
      orgId: ctx.orgId,
      formId: "frm_faq",
      block: faqBlock,
      question: "How long do refunds take?",
    });

    expect(ans.source).toBe("context_fallback");
    expect(ans.grounded).toBe(true);
    expect(ans.answer.toLowerCase()).toContain("14 days");
    expect(poisonedFetch).not.toHaveBeenCalled();
  });

  it("synthesizes cross-form sentiment and themes deterministically with fetch poisoned", async () => {
    const poisonedFetch = vi.fn(async () => {
      throw new Error("fetch must never be called during deterministic fallback");
    });
    const ctx = await setup({}, { fetch: poisonedFetch as unknown as typeof fetch });

    const defA = makeDefinition({ title: "Onboarding Survey" });
    const defB = makeDefinition({ title: "Support Feedback" });
    await seedForm(ctx, "frm_syn_a", defA);
    await seedForm(ctx, "frm_syn_b", defB);

    const now = ctx.deps.now();
    await ctx.db.insert(formSubmissions).values([
      {
        id: "sub_s1",
        orgId: ctx.orgId,
        formId: "frm_syn_a",
        data: JSON.stringify({ notes: "Great onboarding billing experience and fast setup" }),
        score: 9,
        createdAt: now,
      },
      {
        id: "sub_s2",
        orgId: ctx.orgId,
        formId: "frm_syn_a",
        data: JSON.stringify({ notes: "Billing invoice export was slow and confusing" }),
        score: 3,
        createdAt: now,
      },
      {
        id: "sub_s3",
        orgId: ctx.orgId,
        formId: "frm_syn_b",
        data: JSON.stringify({ notes: "Love the billing reports and team calendar" }),
        score: 10,
        createdAt: now,
      },
      {
        id: "sub_s4",
        orgId: ctx.orgId,
        formId: "frm_syn_b",
        data: JSON.stringify({ notes: "Standard delivery schedule" }),
        score: 7,
        createdAt: now,
      },
    ]);

    const insights = await synthesizeFormInsights(ctx.deps, ctx.actor, ["frm_syn_a", "frm_syn_b"]);

    expect(insights.source).toBe("deterministic");
    expect(insights.totalSubmissions).toBe(4);
    expect(insights.sentiment).toEqual({ positive: 2, neutral: 1, negative: 1 });
    expect(insights.themes[0]).toEqual({ theme: "billing", count: 3 });
    expect(insights.summary).toContain("4 submissions");
    expect(insights.summary).toContain("2 forms");
    expect(poisonedFetch).not.toHaveBeenCalled();
  });
});
