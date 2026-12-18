/**
 * Forms Engine v2 Core tests:
 * - Versioning: draft save, optimistic conflict (409), publish, empty-publish reject (400),
 *   logic cycle reject (400), version list & restore, 90-day trash/restore/expired-410, retention sweep.
 * - Webhooks: HMAC signature ON by default, custom headers, SSRF guard, fake-clock 5-step retry ladder
 *   (5m / 30m / 1h / 6h / 1d), one-time owner failure email (not duplicated), and manual replay.
 * - PDF & XLSX: %PDF- magic header, signature PNG embedding, signed PDF token + tamper rejection,
 *   XLSX PK zip magic header.
 * - Notifications & Email OTP: queued owner/respondent email delivery, issue/verify/tamper/expiry.
 */
import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { formSubmissions, formUploads, forms } from "@/server/db/schema";
import { hmacSha256Hex } from "@/server/lib/crypto";
import { HttpError } from "@/server/lib/errors";
import { createForm, submitForm } from "@/server/services/suite/forms";
import { blobsFor } from "@/server/services/suite/drive-r101";
import { runDueJobs } from "@/server/services/jobs";
import type { SuiteActor } from "@/server/services/suite/common";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import {
  getFormDefinitionV2,
  listFormVersions,
  listTrashedFormsV2,
  publishFormV2,
  restoreFormV2,
  restoreFormVersion,
  saveFormDraftV2,
  sweepFormRetention,
  trashFormV2,
} from "@/server/services/forms/versions";
import {
  deliverFormWebhookEvent,
  enqueueFormWebhookV2,
  listFormWebhookEvents,
  registerFormWebhookJob,
  replayFormWebhookEvent,
  updateFormWebhookConfig,
  WEBHOOK_RETRY_DELAYS_MS,
} from "@/server/services/forms/webhooks";
import {
  exportFormSubmissionsXlsx,
  generateSubmissionPdf,
  signSubmissionPdfToken,
  verifySubmissionPdfToken,
} from "@/server/services/forms/pdf";
import {
  issueEmailOtp,
  queueFormNotificationsV2,
  registerFormNotificationJob,
  verifyEmailOtp,
} from "@/server/services/forms/notifications";

// Minimal valid 1x1 transparent PNG bytes for signature embedding test.
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

type RecordedHit = { url: string; init: RequestInit; at: number };

async function setup(target?: (url: string, init: RequestInit) => Promise<Response>) {
  let clock = Date.parse("2026-12-01T10:00:00.000Z");
  const hits: RecordedHit[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://cloudflare-dns.com/")) {
      return new Response(
        JSON.stringify({
          Answer: url.includes("type=A&") || url.endsWith("type=A") ? [{ type: 1, data: "93.184.216.34" }] : [],
        }),
        { headers: { "content-type": "application/json" } },
      );
    }
    hits.push({ url, init, at: clock });
    return target ? target(url, init) : new Response("ok", { status: 200 });
  }) as typeof fetch;

  const ctx = await makeTestApp({ APP_URL: "http://localhost", FORMS_V2: "on" }, { fetch: fetchImpl });
  ctx.deps.now = () => new Date(clock);

  const ownerClient = new Client(ctx.app);
  await ownerClient.signup("owner@acme.io", "Ada Owner", "Acme Corp");
  const me = (await ownerClient.get("/api/account/me")).body;
  const actor: SuiteActor = {
    orgId: me.organization.id,
    userId: me.user.id,
    email: me.user.email,
    name: me.user.name,
    role: "owner",
  };

  registerFormWebhookJob();
  registerFormNotificationJob();

  return {
    ...ctx,
    actor,
    orgId: actor.orgId,
    hits,
    nowMs: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

function sampleDefinition(overrides: Partial<FormDefinitionV2> = {}): FormDefinitionV2 {
  return {
    schemaVersion: 2,
    title: "Client Intake",
    description: "Tell us about your project.",
    blocks: [
      { id: "full_name", ref: "full_name", type: "text", label: "Full name", required: true },
      { id: "email", ref: "email", type: "email", label: "Email address", required: true },
      {
        id: "plan",
        ref: "plan",
        type: "select",
        label: "Plan",
        options: [
          { id: "opt_pro", label: "Pro", value: "pro", score: 10 },
          { id: "opt_ent", label: "Enterprise", value: "enterprise", score: 25 },
        ],
      },
      { id: "sig", ref: "sig", type: "signature", label: "Signature" },
    ],
    logic: [],
    outcomes: [{ id: "out_high", title: "Priority Lead", minScore: 20 }],
    variables: { score: 0 },
    theme: { ...DEFAULT_THEME_V2 },
    settings: { ...DEFAULT_SETTINGS_V2 },
    actions: [],
    ...overrides,
  };
}

describe("Forms v2 versions, trash, and retention", () => {
  it("checks the published Submit rule before recording a response or using quota", async () => {
    const t = await setup();
    const f = await createForm(t.deps, t.actor, { name: "Limited intake" });
    await saveFormDraftV2(t.deps, t.actor, f.id, sampleDefinition({ logic: [
      { id: "hold", match: "all", conditions: [{ source: "plan", op: "equals", value: "pro" }],
        actions: [{ type: "hide_submit", message: "No Pro seats left." }] },
    ] }), 1);
    await publishFormV2(t.deps, t.actor, f.id);
    await saveFormDraftV2(t.deps, t.actor, f.id, sampleDefinition(), 2);
    const submit = (plan: string) => submitForm(t.deps, f.slug,
      { full_name: "QA", email: "qa@example.org", plan }, { ip: "127.0.0.1", elapsedMs: 4000 });
    await expect(submit("pro")).rejects.toMatchObject({ code: "submission_blocked", message: "No Pro seats left." });
    expect(await t.db.select().from(formSubmissions).where(eq(formSubmissions.formId, f.id))).toHaveLength(0);
    expect((await t.db.select().from(forms).where(eq(forms.id, f.id)).get())?.submitCount).toBe(0);
    await expect(submit("ent")).resolves.toMatchObject({ ok: true });
    expect(await t.db.select().from(formSubmissions).where(eq(formSubmissions.formId, f.id))).toHaveLength(1);
  });
  it("saves drafts with optimistic conflict checks, publishes, rejects empty/cyclic forms, and restores versions", async () => {
    const t = await setup();
    const created = await createForm(t.deps, t.actor, { name: "Intake" });

    const initial = await getFormDefinitionV2(t.deps, t.orgId, created.id);
    expect(initial.draftVersion).toBe(1);
    expect(initial.publishedVersion).toBe(0);

    // Save draft v2 with expectedDraftVersion = 1.
    const defV2 = sampleDefinition({ title: "Client Intake v2" });
    const saved2 = await saveFormDraftV2(t.deps, t.actor, created.id, defV2, 1);
    expect(saved2.draftVersion).toBe(2);
    expect(saved2.issues).toEqual([]);

    // Stale expectedDraftVersion = 1 must throw 409 conflict.
    await expect(saveFormDraftV2(t.deps, t.actor, created.id, defV2, 1)).rejects.toMatchObject({
      status: 409,
      code: "conflict",
    });

    // Publish v2.
    const pub = await publishFormV2(t.deps, t.actor, created.id);
    expect(pub.publishedVersion).toBe(2);
    expect(pub.versionId).toBeTruthy();

    // Save an empty-blocks draft (no input blocks) -> save succeeds, publish rejects with 400 empty_publish.
    const emptyDef = sampleDefinition({
      title: "Empty Form",
      blocks: [{ id: "h1", type: "heading", label: "Just a heading" }],
    });
    const saved3 = await saveFormDraftV2(t.deps, t.actor, created.id, emptyDef, 2);
    expect(saved3.draftVersion).toBe(3);

    try {
      await publishFormV2(t.deps, t.actor, created.id);
      expect.unreachable("should have rejected empty publish");
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).status).toBe(400);
      const details = (err as HttpError).details as { issues: Array<{ code: string }> };
      expect(details.issues.some((i) => i.code === "empty_publish")).toBe(true);
    }

    // Published snapshot is still v2 even though draft moved to v3.
    const pubRead = await getFormDefinitionV2(t.deps, t.orgId, created.id, "published");
    expect(pubRead.definition.title).toBe("Client Intake v2");
    expect(pubRead.publishedVersion).toBe(2);

    // Save a cyclic jump draft (q1 -> q2 and q2 -> q1) -> publish rejects with 400 logic_cycle.
    const cyclicDef = sampleDefinition({
      title: "Cyclic Form",
      blocks: [
        { id: "q1", type: "text", label: "Q1" },
        { id: "q2", type: "text", label: "Q2" },
      ],
      logic: [
        {
          id: "r1",
          match: "all",
          conditions: [{ source: "q1", op: "equals", value: "a" }],
          actions: [{ type: "jump_to", targetBlockId: "q2" }],
        },
        {
          id: "r2",
          match: "all",
          conditions: [{ source: "q2", op: "equals", value: "b" }],
          actions: [{ type: "jump_to", targetBlockId: "q1" }],
        },
      ],
    });
    const saved4 = await saveFormDraftV2(t.deps, t.actor, created.id, cyclicDef, 3);
    expect(saved4.issues.some((i) => i.code === "logic_cycle")).toBe(true);

    try {
      await publishFormV2(t.deps, t.actor, created.id);
      expect.unreachable("should have rejected cyclic publish");
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect((err as HttpError).status).toBe(400);
      const details = (err as HttpError).details as { issues: Array<{ code: string }> };
      expect(details.issues.some((i) => i.code === "logic_cycle")).toBe(true);
    }

    // List versions and restore v2.
    const versions = await listFormVersions(t.deps, t.orgId, created.id);
    expect(versions.map((v) => v.version)).toEqual([4, 3, 2]);
    expect(versions.find((v) => v.version === 2)?.status).toBe("published");

    const restored = await restoreFormVersion(t.deps, t.actor, created.id, 2);
    expect(restored.restoredFrom).toBe(2);
    expect(restored.draftVersion).toBe(5);

    const afterRestore = await getFormDefinitionV2(t.deps, t.orgId, created.id, "draft");
    expect(afterRestore.definition.title).toBe("Client Intake v2");
  });

  it("supports 90-day trash and restore, rejects restore with 410 after 90 days, and sweeps retention + uploads", async () => {
    const t = await setup();
    const f1 = await createForm(t.deps, t.actor, { name: "Restorable Form" });
    const f2 = await createForm(t.deps, t.actor, { name: "Expired Trash Form" });
    const f3 = await createForm(t.deps, t.actor, { name: "Retention Form" });

    // Trash f1 and restore within 90 days.
    const trashed1 = await trashFormV2(t.deps, t.actor, f1.id);
    expect(trashed1).toEqual({ ok: true, restoreDays: 90 });

    const trashList = await listTrashedFormsV2(t.deps, t.orgId);
    expect(trashList.map((x) => x.id)).toContain(f1.id);

    t.advance(30 * 86_400_000);
    const restored1 = await restoreFormV2(t.deps, t.actor, f1.id);
    expect(restored1).toEqual({ ok: true, id: f1.id });

    // Trash f2 and advance > 90 days -> restore must throw 410.
    await trashFormV2(t.deps, t.actor, f2.id);

    // Attach a submission + upload to f3 with retentionDays = 14.
    await t.deps.db.update(forms).set({ retentionDays: 14 }).where(eq(forms.id, f3.id));
    const subId = "fsb_old_retention";
    const uploadId = "fu_retention_sig_0000000001";
    await t.deps.db.insert(formSubmissions).values({
      id: subId,
      orgId: t.orgId,
      formId: f3.id,
      data: JSON.stringify({ name: "Old Lead" }),
      createdAt: t.deps.now(),
    });
    const parts = await blobsFor(t.deps).put(`fu/${t.orgId}/${uploadId}`, TINY_PNG, "image/png");
    await t.deps.db.insert(formUploads).values({
      id: uploadId,
      orgId: t.orgId,
      formId: f3.id,
      fieldId: "sig",
      submissionId: subId,
      kind: "signature",
      name: "signature.png",
      contentType: "image/png",
      size: TINY_PNG.length,
      parts,
      createdAt: t.deps.now(),
    });

    // Advance 91 days: f2 is beyond 90d restore window, f3's submission is past 14d retention.
    t.advance(91 * 86_400_000);
    await expect(restoreFormV2(t.deps, t.actor, f2.id)).rejects.toMatchObject({ status: 410 });

    // Run retention sweep: soft-deletes f3's old submission + cleans its uploads, and purges f2.
    const swept = await sweepFormRetention(t.deps, t.orgId);
    expect(swept.deletedSubmissions).toBe(1);
    expect(swept.purgedForms).toBe(1);

    const remainingUploads = await t.deps.db.select().from(formUploads).where(eq(formUploads.id, uploadId)).all();
    expect(remainingUploads).toHaveLength(0);

    const purgedForm = await t.deps.db.select().from(forms).where(eq(forms.id, f2.id)).get();
    expect(purgedForm).toBeUndefined();

    const softDeletedSub = await t.deps.db.select().from(formSubmissions).where(eq(formSubmissions.id, subId)).get();
    expect(softDeletedSub?.deletedAt).not.toBeNull();
  });
});

describe("Forms v2 webhooks: HMAC default ON, custom headers, 5-step retry ladder, one-time email, replay", () => {
  it("immediately leases only the new submission and leaves older jobs for maintenance", async () => {
    const t = await setup(async () => new Response("received"));
    const f = await createForm(t.deps, t.actor, { name: "Fast webhook" });
    await updateFormWebhookConfig(t.deps, t.actor, f.id, { url: "https://hooks.example.com/forms" });
    const data = { orgId: t.orgId, formId: f.id };
    await enqueueFormWebhookV2(t.deps, { ...data, submissionId: "old", payload: { ref: "old" } });
    const work: Promise<unknown>[] = [];
    await enqueueFormWebhookV2(t.deps, { ...data, submissionId: "new", payload: { ref: "new" }, defer: p => work.push(p) });
    expect(work).toHaveLength(1);
    await Promise.all(work);
    expect(t.hits.map(hit => JSON.parse(String(hit.init.body)).ref)).toEqual(["new"]);
    await runDueJobs(t.deps, 10, { types: ["form.webhook_deliver"] });
    expect(t.hits.map(hit => JSON.parse(String(hit.init.body)).ref)).toEqual(["new", "old"]);
  });

  it("signs with HMAC-SHA256 by default, includes custom headers, and blocks private URLs", async () => {
    const t = await setup(async () => new Response("received", { status: 200 }));
    const f = await createForm(t.deps, t.actor, { name: "Signed Webhook Form" });

    // Reject http and private addresses.
    await expect(
      updateFormWebhookConfig(t.deps, t.actor, f.id, { url: "http://hooks.example.com/in" }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      updateFormWebhookConfig(t.deps, t.actor, f.id, { url: "https://127.0.0.1/hook" }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      updateFormWebhookConfig(t.deps, t.actor, f.id, { url: "https://localhost/hook" }),
    ).rejects.toMatchObject({ status: 422 });

    // Configure without specifying signingEnabled -> defaults to true.
    const cfg = await updateFormWebhookConfig(t.deps, t.actor, f.id, {
      url: "https://hooks.example.com/forms",
      headers: { "X-Custom-Source": "multies-v2", "X-Multies-Signature": "spoof-attempt" },
    });
    expect(cfg.signingEnabled).toBe(true);
    expect(cfg.secret).toMatch(/^whsec_/);
    expect(cfg.headers).toEqual({ "X-Custom-Source": "multies-v2" });

    const payload = { event: "form.submitted", submissionId: "fsb_1", answers: { full_name: "Ada" } };
    const queued = await enqueueFormWebhookV2(t.deps, {
      orgId: t.orgId,
      formId: f.id,
      submissionId: "fsb_1",
      payload,
    });
    expect(queued?.eventId).toBeTruthy();

    await runDueJobs(t.deps, 10, { types: ["form.webhook_deliver"] });
    expect(t.hits).toHaveLength(1);

    const headers = t.hits[0].init.headers as Record<string, string>;
    const body = String(t.hits[0].init.body);
    const expectedSig = `sha256=${await hmacSha256Hex(cfg.secret!, `${headers["X-Multies-Timestamp"]}.${body}`)}`;

    expect(headers["X-Multies-Signature"]).toBe(expectedSig);
    expect(headers["X-Multies-Event-Id"]).toBe(queued!.eventId);
    expect(headers["X-Custom-Source"]).toBe("multies-v2");

    const events = await listFormWebhookEvents(t.deps, t.orgId, f.id);
    expect(events).toHaveLength(1);
    expect(events[0].status).toBe("delivered");
    expect(events[0].httpStatus).toBe(200);
    expect(events[0].attempt).toBe(1);
  });

  it("follows the exact 5-step retry ladder (5m / 30m / 1h / 6h / 1d), emails owner ONCE, and supports replay", async () => {
    let statusCode = 502;
    const t = await setup(async () => new Response("upstream error", { status: statusCode }));
    const f = await createForm(t.deps, t.actor, { name: "Flaky Webhook Form" });

    await updateFormWebhookConfig(t.deps, t.actor, f.id, {
      url: "https://hooks.example.com/flaky",
    });

    // Create backing submission row so replay reconstructs payload cleanly.
    const subId = "fsb_flaky_1";
    await t.deps.db.insert(formSubmissions).values({
      id: subId,
      orgId: t.orgId,
      formId: f.id,
      data: JSON.stringify({ name: "Grace" }),
      createdAt: t.deps.now(),
    });

    const first = await enqueueFormWebhookV2(t.deps, {
      orgId: t.orgId,
      formId: f.id,
      submissionId: subId,
      payload: { event: "form.submitted", submissionId: subId },
    });
    expect(first?.eventId).toBeTruthy();

    const startTime = t.nowMs();
    // Initial attempt (t = 0).
    await runDueJobs(t.deps, 10, { types: ["form.webhook_deliver"] });
    expect(t.hits).toHaveLength(1);

    // Step through each exact delay in WEBHOOK_RETRY_DELAYS_MS: 5m, 30m, 1h, 6h, 1d.
    expect([...WEBHOOK_RETRY_DELAYS_MS]).toEqual([300_000, 1_800_000, 3_600_000, 21_600_000, 86_400_000]);
    let elapsed = 0;
    for (let i = 0; i < WEBHOOK_RETRY_DELAYS_MS.length; i++) {
      const delay = WEBHOOK_RETRY_DELAYS_MS[i];
      // 1 second before due -> must NOT fire yet.
      t.advance(delay - 1000);
      await runDueJobs(t.deps, 10, { types: ["form.webhook_deliver"] });
      expect(t.hits).toHaveLength(i + 1);

      // Reach exact due timestamp -> fires retry attempt i + 2.
      t.advance(1000);
      elapsed += delay;
      await runDueJobs(t.deps, 10, { types: ["form.webhook_deliver"] });
      expect(t.hits).toHaveLength(i + 2);
      expect(t.hits[i + 1].at - startTime).toBe(elapsed);
    }

    // Event is now failed after 6 total attempts (1 initial + 5 retries).
    const eventsAfterFail = await listFormWebhookEvents(t.deps, t.orgId, f.id);
    expect(eventsAfterFail[0].status).toBe("failed");
    expect(eventsAfterFail[0].attempt).toBe(6);
    expect(eventsAfterFail[0].nextRetryAt).toBeNull();

    // Owner received ONE failure email.
    const failureMailsAfterFirst = t.outbound.sent.filter((m) => m.subject.includes("Form webhook failed"));
    expect(failureMailsAfterFirst).toHaveLength(1);
    expect(failureMailsAfterFirst[0].to).toEqual(["owner@acme.io"]);

    // Second failed event on the same form must NOT send a duplicate failure email.
    const second = await enqueueFormWebhookV2(t.deps, {
      orgId: t.orgId,
      formId: f.id,
      submissionId: "fsb_flaky_2",
      payload: { event: "form.submitted", submissionId: "fsb_flaky_2" },
    });
    for (let step = 0; step <= WEBHOOK_RETRY_DELAYS_MS.length; step++) {
      await deliverFormWebhookEvent(t.deps, second!.eventId, { event: "form.submitted", submissionId: "fsb_flaky_2" });
    }
    const failureMailsAfterSecond = t.outbound.sent.filter((m) => m.subject.includes("Form webhook failed"));
    expect(failureMailsAfterSecond).toHaveLength(1);

    // Endpoint recovers -> manual replay succeeds.
    statusCode = 200;
    const replayed = await replayFormWebhookEvent(t.deps, t.actor, f.id, first!.eventId);
    expect(replayed).toEqual({ ok: true, eventId: first!.eventId });
    await runDueJobs(t.deps, 10, { types: ["form.webhook_deliver"] });

    const eventsAfterReplay = await listFormWebhookEvents(t.deps, t.orgId, f.id);
    const replayedRow = eventsAfterReplay.find((e) => e.id === first!.eventId);
    expect(replayedRow?.status).toBe("delivered");
    expect(replayedRow?.httpStatus).toBe(200);
    expect(replayedRow?.attempt).toBe(1);
  });
});

describe("Forms v2 PDF receipts, signed tokens, and XLSX export", () => {
  it("generates a valid PDF with signature embedding, verifies signed tokens, and exports XLSX", async () => {
    const t = await setup();
    const f = await createForm(t.deps, t.actor, { name: "Order Form" });
    await saveFormDraftV2(t.deps, t.actor, f.id, sampleDefinition({ title: "Order Form" }), 1);

    const subId = "fsb_pdf_01";
    const uploadId = "fu_sig_pdf_000000000001";
    const parts = await blobsFor(t.deps).put(`fu/${t.orgId}/${uploadId}`, TINY_PNG, "image/png");
    await t.deps.db.insert(formSubmissions).values({
      id: subId,
      orgId: t.orgId,
      formId: f.id,
      data: JSON.stringify({
        full_name: "Ada Lovelace",
        email: "ada@example.com",
        plan: "enterprise",
        sig: uploadId,
      }),
      meta: JSON.stringify({ hidden: { utm_source: "newsletter" } }),
      score: 25,
      variablesJson: JSON.stringify({ score: 25, total_cents: 4900 }),
      outcomeId: "out_high",
      paymentStatus: "paid",
      paymentAmountCents: 4900,
      paymentCurrency: "AUD",
      createdAt: t.deps.now(),
    });
    await t.deps.db.insert(formUploads).values({
      id: uploadId,
      orgId: t.orgId,
      formId: f.id,
      fieldId: "sig",
      submissionId: subId,
      kind: "signature",
      name: "signature.png",
      contentType: "image/png",
      size: TINY_PNG.length,
      parts,
      createdAt: t.deps.now(),
    });

    // Signed PDF token round-trip + tamper rejection.
    const token = await signSubmissionPdfToken(t.deps, t.orgId, f.id, subId);
    const verified = await verifySubmissionPdfToken(t.deps, token);
    expect(verified).toEqual({ orgId: t.orgId, formId: f.id, submissionId: subId });
    expect(await verifySubmissionPdfToken(t.deps, `${token}x`)).toBeNull();
    expect(await verifySubmissionPdfToken(t.deps, `tampered.${token.split(".")[1]}`)).toBeNull();
    expect(await verifySubmissionPdfToken(t.deps, "not-a-valid-token")).toBeNull();

    // PDF generation starts with %PDF- magic header and is non-empty.
    const pdf = await generateSubmissionPdf(t.deps, t.orgId, f.id, subId);
    expect(pdf.filename).toMatch(/\.pdf$/);
    expect(pdf.bytes.length).toBeGreaterThan(500);
    const pdfMagic = new TextDecoder().decode(pdf.bytes.subarray(0, 5));
    expect(pdfMagic).toBe("%PDF-");

    // XLSX export starts with PK zip magic header.
    const xlsx = await exportFormSubmissionsXlsx(t.deps, t.orgId, f.id);
    expect(xlsx.filename).toMatch(/\.xlsx$/);
    expect(xlsx.bytes.length).toBeGreaterThan(200);
    expect(xlsx.bytes[0]).toBe(0x50); // 'P'
    expect(xlsx.bytes[1]).toBe(0x4b); // 'K'
  });
});

describe("Forms v2 notifications and email OTP", () => {
  it("queues owner and respondent notifications with safe recall and runs via jobs.ts", async () => {
    const t = await setup();
    const f = await createForm(t.deps, t.actor, { name: "Contact Form" });
    const def = sampleDefinition({
      title: "Contact Form",
      actions: [
        {
          id: "act_owner",
          type: "notify_owner",
          enabled: true,
          config: {
            subject: "Lead from {{full_name}}",
            body: "Name: {{full_name}}, Plan: {{plan}}, Ref: {{hidden.ref}}, Score: {{var.score}}",
          },
        },
        {
          id: "act_resp",
          type: "notify_respondent",
          enabled: true,
          config: {
            toFieldId: "email",
            subject: "Thanks {{full_name}}!",
            body: "We received your inquiry, {{full_name}}.",
            includePdf: true,
          },
        },
      ],
    });

    const res = await queueFormNotificationsV2(t.deps, {
      orgId: t.orgId,
      formId: f.id,
      submissionId: "fsb_not_1",
      definition: def,
      answers: { full_name: "<b>Ada</b>", email: "ada@example.com", plan: "Pro" },
      hidden: { ref: "partner" },
      variables: { score: 25 },
      pdfUrl: "http://localhost/api/public/forms/pdf/tok",
    });
    expect(res.queued).toBe(2);

    await runDueJobs(t.deps, 10, { types: ["form.notify_email"] });
    const ownerMsg = t.outbound.sent.find((m) => m.to.includes("owner@acme.io") && m.subject.startsWith("Lead from"));
    const respMsg = t.outbound.sent.find((m) => m.to.includes("ada@example.com"));
    expect(ownerMsg).toBeDefined();
    expect(ownerMsg?.text).toContain("Ref: partner");
    expect(ownerMsg?.text).toContain("Score: 25");
    expect(ownerMsg?.html).not.toContain("<b>Ada</b>");
    expect(respMsg).toBeDefined();
    expect(respMsg?.text).toContain("http://localhost/api/public/forms/pdf/tok");
  });

  it("issues, verifies, rejects tampered, and expires email OTPs", async () => {
    const t = await setup();
    const issued = await issueEmailOtp(t.deps, "frm_otp_1", "Alice@Example.com");
    expect(issued.code).toMatch(/^\d{6}$/);
    expect(issued.token).toContain(".");
    // Code must never be exposed in plaintext inside the token.
    expect(issued.token).not.toContain(issued.code);

    // System mail recorded the OTP email.
    expect(t.outbound.sent.some((m) => m.to.includes("alice@example.com") && m.text.includes(issued.code))).toBe(true);

    // Valid verification (case-insensitive email).
    expect(await verifyEmailOtp(t.deps, "frm_otp_1", "alice@example.com", issued.code, issued.token)).toBe(true);

    // Wrong code, wrong form, wrong email, and tampered token must all fail.
    const wrongCode = issued.code === "000000" ? "111111" : "000000";
    expect(await verifyEmailOtp(t.deps, "frm_otp_1", "alice@example.com", wrongCode, issued.token)).toBe(false);
    expect(await verifyEmailOtp(t.deps, "frm_other", "alice@example.com", issued.code, issued.token)).toBe(false);
    expect(await verifyEmailOtp(t.deps, "frm_otp_1", "bob@example.com", issued.code, issued.token)).toBe(false);
    expect(await verifyEmailOtp(t.deps, "frm_otp_1", "alice@example.com", issued.code, `${issued.token}0`)).toBe(false);

    // Advance clock past 10-minute TTL -> expired OTP must fail.
    t.advance(11 * 60_000);
    expect(await verifyEmailOtp(t.deps, "frm_otp_1", "alice@example.com", issued.code, issued.token)).toBe(false);
  });
});
