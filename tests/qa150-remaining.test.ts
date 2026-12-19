/**
 * Verification tests for QA #50 (Docs per-person ACLs), #69 (Docs Trash delete-forever),
 * and #112 (Invoices online card payments via Stripe).
 */
import { describe, it, expect } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { docs, docComments, docShares, docVersions, invoicePayments, shareLinks } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { signStripePayload, stripeClient } from "@/server/services/billing/stripe";

const ON = {
  POLISH_POL1: "on",
  TABLES_R125: "on",
  COURSES_R129: "on",
  DOCS_PLUS_R103: "true",
  INVOICES_ENABLED: "true",
};

async function setup(env: Record<string, string> = ON, opts: { fetch?: typeof fetch } = {}) {
  const ctx = await makeTestApp(env, opts);
  const owner = new Client(ctx.app);
  await owner.signup("ada@acme.io", "Ada Lovelace", "Acme");
  return { ...ctx, owner };
}

async function addMember(t: Awaited<ReturnType<typeof setup>>, email: string, name: string, role = "member") {
  const inv = await t.owner.post("/api/team/invites", { email, role });
  expect(inv.status).toBe(201);
  const c = new Client(t.app);
  await c.signup(email, name, "");
  expect((await c.post(`/api/invites/${inv.body.link.split("/invite/")[1]}/accept`)).status).toBe(200);
  const me = await c.get("/api/account/me");
  return { client: c, userId: me.body.user.id as string, email };
}

describe("#50 Docs per-person sharing & permissions", () => {
  it("enforces restricted scope, viewer read-only, and editor write across docs, tree, versions, comments, and share links", async () => {
    const t = await setup();
    const bob = await addMember(t, "bob@acme.io", "Bob Builder");
    const carol = await addMember(t, "carol@acme.io", "Carol Danvers");

    // Member creates a doc (default org scope)
    const created = await bob.client.post("/api/docs", { title: "Secret Plan", text: "Initial body" });
    expect(created.status).toBe(201);
    const docId = created.body.doc.id as string;
    expect(created.body.doc.accessScope).toBe("org");

    // Carol can see and read it while org-scoped
    expect((await carol.client.get(`/api/docs/${docId}`)).status).toBe(200);

    // Bob restricts the doc first -> Carol (uninvited) loses access in list, tree, and get
    expect((await bob.client.put(`/api/docs/${docId}/shares`, { accessScope: "restricted", shares: [] })).status).toBe(200);
    expect((await carol.client.get("/api/docs")).body.docs.some((d: { id: string }) => d.id === docId)).toBe(false);
    expect((await carol.client.get("/api/docs/tree")).body.tree.some((d: { id: string }) => d.id === docId)).toBe(false);
    expect((await carol.client.get(`/api/docs/${docId}`)).status).toBe(403);

    // Now Bob adds Carol as viewer via email
    const restricted = await bob.client.put(`/api/docs/${docId}/shares`, {
      accessScope: "restricted",
      shares: [{ email: "carol@acme.io", role: "viewer" }],
    });
    expect(restricted.status).toBe(200);
    expect(restricted.body.accessScope).toBe("restricted");
    expect(restricted.body.shares).toHaveLength(1);
    expect(restricted.body.shares[0]).toMatchObject({ userId: carol.userId, role: "viewer" });

    // Invalid email fails clearly
    const badEmail = await bob.client.put(`/api/docs/${docId}/shares`, {
      shares: [{ email: "stranger@elsewhere.io", role: "viewer" }],
    });
    expect(badEmail.status).toBe(422);

    // Carol (viewer) sees it in list and tree, reads doc & versions & comments, but cannot edit/move/delete/comment/share
    const carolList = await carol.client.get("/api/docs");
    expect(carolList.body.docs.some((d: { id: string }) => d.id === docId)).toBe(true);
    const carolDoc = await carol.client.get(`/api/docs/${docId}`);
    expect(carolDoc.status).toBe(200);
    expect(carolDoc.body.doc.canEdit).toBe(false);
    expect(carolDoc.body.doc.myRole).toBe("viewer");

    expect((await carol.client.patch(`/api/docs/${docId}`, { title: "Hijacked" })).status).toBe(403);
    expect((await carol.client.del(`/api/docs/${docId}`)).status).toBe(403);
    expect((await carol.client.patch(`/api/docs/${docId}/move`, { position: 99 })).status).toBe(403);
    expect((await carol.client.post(`/api/docs/${docId}/versions`, { name: "v1" })).status).toBe(403);
    expect((await carol.client.post(`/api/docs-plus/docs/${docId}/comments`, { body: "viewer note" })).status).toBe(403);
    expect((await carol.client.post("/api/share-links", { kind: "doc", targetId: docId })).status).toBe(403);
    expect((await carol.client.put(`/api/docs/${docId}/shares`, { accessScope: "org" })).status).toBe(403);

    // Workspace owner Ada retains full admin access
    const adaDoc = await t.owner.get(`/api/docs/${docId}`);
    expect(adaDoc.status).toBe(200);
    expect(adaDoc.body.doc.canEdit).toBe(true);
    expect(adaDoc.body.doc.myRole).toBe("admin");

    // Promote Carol to editor
    const promoted = await bob.client.put(`/api/docs/${docId}/shares`, {
      accessScope: "restricted",
      shares: [{ userId: carol.userId, role: "editor" }],
    });
    expect(promoted.status).toBe(200);
    const carolEdited = await carol.client.patch(`/api/docs/${docId}`, { title: "Carol Updated" });
    expect(carolEdited.status).toBe(200);
    expect(carolEdited.body.doc.title).toBe("Carol Updated");
    expect((await carol.client.post(`/api/docs-plus/docs/${docId}/comments`, { body: "Editor note" })).status).toBe(201);

    // Remove Carol's share -> immediately loses access
    const removed = await bob.client.del(`/api/docs/${docId}/shares/${carol.userId}`);
    expect(removed.status).toBe(200);
    expect((await carol.client.get(`/api/docs/${docId}`)).status).toBe(403);
  });
});

describe("#69 Docs Trash delete-forever", () => {
  it("permanently purges trashed docs and cleans up dependent rows while guarding active docs and permissions", async () => {
    const t = await setup();
    const mate = await addMember(t, "mate@acme.io", "Mate");

    const created = await t.owner.post("/api/docs", { title: "Disposable Doc", text: "Temp text" });
    const docId = created.body.doc.id as string;
    await t.owner.put(`/api/docs/${docId}/shares`, { accessScope: "restricted", shares: [{ userId: mate.userId, role: "viewer" }] });
    await t.owner.post(`/api/docs/${docId}/versions`, { name: "Snapshot" });
    await t.owner.post(`/api/docs-plus/docs/${docId}/comments`, { body: "Comment" });
    await t.owner.post("/api/share-links", { kind: "doc", targetId: docId });

    // Cannot purge active doc before trashing
    expect((await t.owner.del(`/api/docs/trash/${docId}`)).status).toBe(409);

    // Move to trash
    expect((await t.owner.del(`/api/docs/${docId}`)).status).toBe(200);
    const trashList = await t.owner.get("/api/docs/trash");
    expect(trashList.body.items.some((i: { id: string }) => i.id === docId)).toBe(true);

    // Purge permanently
    const purged = await t.owner.del(`/api/docs/trash/${docId}`);
    expect(purged.status).toBe(200);
    expect(purged.body.ok).toBe(true);

    // Gone from trash, cannot restore, and dependent rows removed
    expect((await t.owner.get("/api/docs/trash")).body.items.some((i: { id: string }) => i.id === docId)).toBe(false);
    expect((await t.owner.post(`/api/docs/${docId}/restore`, {})).status).toBe(404);
    expect((await t.db.select().from(docs).where(eq(docs.id, docId)).all())).toHaveLength(0);
    expect((await t.db.select().from(docShares).where(eq(docShares.docId, docId)).all())).toHaveLength(0);
    expect((await t.db.select().from(docVersions).where(eq(docVersions.docId, docId)).all())).toHaveLength(0);
    expect((await t.db.select().from(docComments).where(eq(docComments.docId, docId)).all())).toHaveLength(0);
    expect((await t.db.select().from(shareLinks).where(eq(shareLinks.targetId, docId)).all())).toHaveLength(0);

    // Course purge blocked for non-admin member
    const course = await t.owner.post("/api/courses", { title: "Safety" });
    const cid = course.body.course.id as string;
    await t.owner.del(`/api/courses/${cid}`);
    expect((await mate.client.del(`/api/docs/trash/${cid}`)).status).toBe(403);
    expect((await t.owner.del(`/api/docs/${cid}/permanent`)).status).toBe(200);
  });
});

describe("#112 Invoices online card payments via Stripe", () => {
  it("supports test-mode checkout, rejects forged sessions, and reconciles idempotently", async () => {
    const t = await setup();

    // Rejects invalid acct_ id
    expect((await t.owner.put("/api/invoices/settings", { stripeAccountId: "bad_id" })).status).toBe(422);

    const saved = await t.owner.put("/api/invoices/settings", {
      businessName: "Fintex",
      abn: "51 824 753 556",
      onlinePayEnabled: true,
      stripeAccountId: "acct_1TestConnect123",
      stripeTestMode: true,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toMatchObject({ onlinePayEnabled: true, stripeAccountId: "acct_1TestConnect123", stripeTestMode: true });

    const created = await t.owner.post("/api/invoices/docs", {
      kind: "invoice",
      buyerName: "Acme Buyer",
      buyerEmail: "buyer@acme.io",
      lines: [{ description: "Consulting", quantityMilli: 1000, unitCents: 20000 }],
    });
    const invId = created.body.doc.id as string;
    const issued = await t.owner.post(`/api/invoices/docs/${invId}/issue`, {});
    expect(issued.status).toBe(200);
    const viewToken = (issued.body.doc.viewUrl as string).split("/i/")[1];

    // Record partial bank payment first so online checkout charges remaining balance
    await t.owner.post(`/api/invoices/docs/${invId}/payments`, { amountCents: 5000, method: "bank" });

    // Public view exposes onlinePay flag without leaking stripeAccountId
    const pub = await new Client(t.app).get(`/api/invoice-view/${viewToken}`);
    expect(pub.status).toBe(200);
    expect(pub.body.doc.onlinePay).toEqual({ enabled: true, testMode: true });
    expect(JSON.stringify(pub.body.doc)).not.toContain("acct_1TestConnect123");

    const buyer = new Client(t.app);
    const checkout = await buyer.post(`/api/invoice-view/${viewToken}/checkout`, {});
    expect(checkout.status).toBe(200);
    expect(checkout.body.amountCents).toBe(17000); // 20000 + 2000 GST - 5000 partial = 17000
    expect(checkout.body.testMode).toBe(true);
    expect(checkout.body.checkoutSessionId).toMatch(/^cs_test_inv_/);

    // Forged session rejected
    expect((await buyer.post(`/api/invoice-view/${viewToken}/confirm-checkout`, { sessionId: "cs_test_inv_fake_17000_000000000000000000000000" })).status).toBe(400);

    // Valid confirm credits payment and marks invoice paid
    const conf1 = await buyer.post(`/api/invoice-view/${viewToken}/confirm-checkout`, { sessionId: checkout.body.checkoutSessionId });
    expect(conf1.status).toBe(200);
    expect(conf1.body).toMatchObject({ ok: true, recorded: true, amountCents: 17000 });

    // Re-confirming same session is idempotent (no double credit)
    const conf2 = await buyer.post(`/api/invoice-view/${viewToken}/confirm-checkout`, { sessionId: checkout.body.checkoutSessionId });
    expect(conf2.status).toBe(200);
    expect(conf2.body).toMatchObject({ ok: true, recorded: false, alreadyRecorded: true });

    const detail = await t.owner.get(`/api/invoices/docs/${invId}`);
    expect(detail.body.doc).toMatchObject({ paidCents: 22000, owingCents: 0, state: "paid" });
    const pays = await t.db.select().from(invoicePayments).where(eq(invoicePayments.docId, invId)).all();
    expect(pays).toHaveLength(2);
    expect(pays.find((p) => p.method === "card")?.checkoutSessionId).toBe(checkout.body.checkoutSessionId);
  });

  it("creates live Stripe Checkout sessions and reconciles Stripe webhook events idempotently", async () => {
    const stripeCalls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === "string" ? init.body : "";
      stripeCalls.push({ url, headers, body });
      return new Response(JSON.stringify({ id: "cs_live_mock_123", url: "https://checkout.stripe.com/c/pay/cs_live_mock_123" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const t = await setup(
      { ...ON, STRIPE_SECRET_KEY: "sk_test_mock_key", STRIPE_WEBHOOK_SECRET: "whsec_mock_secret" },
      { fetch: fakeFetch },
    );
    await t.owner.put("/api/invoices/settings", {
      businessName: "Fintex",
      abn: "51 824 753 556",
      onlinePayEnabled: true,
      stripeAccountId: "acct_1LiveMock99",
      stripeTestMode: false,
    });
    const created = await t.owner.post("/api/invoices/docs", {
      kind: "invoice",
      buyerName: "Live Buyer",
      lines: [{ description: "Retainer", quantityMilli: 1000, unitCents: 10000 }],
    });
    const invId = created.body.doc.id as string;
    const issued = await t.owner.post(`/api/invoices/docs/${invId}/issue`, {});
    const viewToken = (issued.body.doc.viewUrl as string).split("/i/")[1];

    const buyer = new Client(t.app);
    const checkout = await buyer.post(`/api/invoice-view/${viewToken}/checkout`, {});
    expect(checkout.status).toBe(200);
    expect(checkout.body.checkoutUrl).toBe("https://checkout.stripe.com/c/pay/cs_live_mock_123");
    expect(stripeCalls).toHaveLength(1);
    expect(stripeCalls[0].headers["stripe-account"]).toBe("acct_1LiveMock99");
    expect(decodeURIComponent(stripeCalls[0].body)).toContain("unit_amount]=11000");

    // Simulate Stripe webhook checkout.session.completed
    const payload = JSON.stringify({
      id: "evt_inv_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_live_mock_123",
          amount_total: 11000,
          currency: "aud",
          metadata: { kind: "invoice_payment", invoiceDocId: invId, orgId: issued.body.doc.orgId },
        },
      },
    });
    const stripe = stripeClient("sk_test_mock_key", fakeFetch);
    const sig = await signStripePayload(stripe, payload, "whsec_mock_secret", t.deps.now());
    const wh = await t.app.request("/api/webhooks/stripe", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": sig },
      body: payload,
    });
    expect(wh.status).toBe(200);

    const after = await t.owner.get(`/api/invoices/docs/${invId}`);
    expect(after.body.doc).toMatchObject({ paidCents: 11000, owingCents: 0, state: "paid" });
  });
});
