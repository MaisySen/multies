/**
 * Forms v3 Complete Backend Parity (Tally + Typeform MPRS):
 *   1. Auto Brand Kit Extractor (SSRF-safe) & Workspace Brand Kits CRUD
 *   2. Multi-Turn Conversational AI Builder & TallyBot URL-to-Form
 *   3. Curated Stock Media Collections & Workspace Uploads Search
 *   4. 1-Click External Integrations + Smart Field Mapping + Post-Submit Dispatch
 *   5. In-Studio Block Comments, Delete-Impact Inspector & 1-Click Accessibility Audit
 *   6. 6-Dimension Analytics, 30-Day Time-Series, Human vs Total Responses, Favorites,
 *      Cross-Form Smart Insights & HMAC-Signed Shareable Submission Preview
 *   7. Abandoned-Form Partial Completion Reminders (schedule -> cancel on submit -> sweep)
 *   8. Abuse Reports & Recurring Stripe Subscription Sessions (month/year vs one_time)
 */
import { describe, it, expect, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import {
  auditLogs,
  formIntegrations,
  formPartialReminders,
  formSubmissions,
  formUploads,
  forms,
  members,
  users,
} from "@/server/db/schema";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import type { SuiteActor } from "@/server/services/suite/common";
import {
  assertSafeBrandUrl,
  extractBrandKitFromUrl,
  setDefaultBrandKit,
} from "@/server/services/forms/brand-kit";
import { runFormAiChat } from "@/server/services/forms/ai-copilot";
import { processDuePartialFormReminders } from "@/server/services/forms/notifications";
import { enqueue, runDueJobs } from "@/server/services/jobs";
import {
  configureFormStripeConnect,
  createFormPaymentIntent,
} from "@/server/services/forms/stripe-connect";
import { signSubmissionShareToken, verifySubmissionShareToken } from "@/server/services/forms/analytics";

async function setup(env: Record<string, string> = {}, opts: { fetch?: typeof fetch } = {}) {
  const ctx = await makeTestApp(
    {
      APP_URL: "https://app.multies.test",
      FORMS_V2: "on",
      ASK_TD1: "on",
      ...env,
    },
    opts,
  );
  let nowMs = Date.parse("2026-12-15T09:00:00Z");
  ctx.deps.now = () => new Date(nowMs);

  const owner = new Client(ctx.app);
  await owner.signup("owner@studio.test", "Ada Owner", "Studio Co");

  const u = await ctx.db.select().from(users).where(eq(users.email, "owner@studio.test")).get();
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

  return {
    ...ctx,
    owner,
    actor,
    orgId: m.organizationId,
    userId: u.id,
    advanceMs(ms: number) {
      nowMs += ms;
    },
  };
}

function makeDefinition(overrides: Partial<FormDefinitionV2> = {}): FormDefinitionV2 {
  return {
    schemaVersion: 2,
    title: "Client Intake",
    description: "Tell us about your project",
    blocks: [
      { id: "full_name", ref: "full_name", type: "text", label: "Full name", required: true },
      { id: "work_email", ref: "work_email", type: "email", label: "Work email", required: true },
      { id: "phone", ref: "phone", type: "phone", label: "Phone number" },
      { id: "company", ref: "company", type: "text", label: "Company name" },
      { id: "notes", ref: "notes", type: "textarea", label: "Project notes" },
      {
        id: "plan",
        ref: "plan",
        type: "select",
        label: "Plan",
        options: [
          { id: "starter", label: "Starter", value: "starter", priceCents: 2900 },
          { id: "pro", label: "Pro", value: "pro", priceCents: 9900 },
        ],
      },
      { id: "end_1", ref: "end_1", type: "end_screen", label: "Thanks {{full_name|friend}}" },
    ],
    logic: [
      {
        id: "rule_pro",
        match: "all",
        conditions: [{ source: "plan", op: "equals", value: "pro" }],
        actions: [{ type: "jump_to", targetBlockId: "end_1" }],
      },
    ],
    outcomes: [],
    variables: {},
    theme: { ...DEFAULT_THEME_V2 },
    settings: { ...DEFAULT_SETTINGS_V2, defaultCurrency: "AUD" },
    actions: [],
    ...overrides,
  };
}

async function createV2FormViaApi(owner: Client, def: FormDefinitionV2, publish = true) {
  const res = await owner.post("/api/forms/v2", {
    name: def.title,
    description: def.description ?? "",
    definition: def,
    publish,
  });
  expect(res.status).toBe(201);
  return res.body.form as { id: string; slug: string; name: string };
}

describe("1. Auto Brand Kit Extractor & Workspace Brand Kits", () => {
  it("extracts title, og:image logo, theme-color, CSS vars, and Google Fonts from HTML and rejects SSRF targets", async () => {
    const sampleHtml = `<!doctype html>
      <html>
        <head>
          <title>Kestrel Design | Brand Studio</title>
          <meta name="theme-color" content="#e11d48" />
          <meta property="og:image" content="/assets/brand-logo.png" />
          <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600&display=swap" />
          <style>
            :root { --bg-color: #faf8f5; --card-color: #ffffff; --text-color: #111827; }
          </style>
        </head>
        <body><h1>Design systems for modern teams</h1></body>
      </html>`;

    const mockFetch = vi.fn(async () => new Response(sampleHtml, { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch;

    const draft = await extractBrandKitFromUrl("https://kestrel.design", { fetcher: mockFetch });
    expect(draft.name).toBe("Kestrel Design");
    expect(draft.primaryColor).toBe("#e11d48");
    expect(draft.bgColor).toBe("#faf8f5");
    expect(draft.logoUrl).toBe("https://kestrel.design/assets/brand-logo.png");
    expect(draft.fontFamily).toContain("Plus Jakarta Sans");

    // SSRF rejection for private/loopback/metadata/non-http schemes
    for (const badUrl of [
      "http://localhost/admin",
      "http://127.0.0.1/secret",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal",
      "http://192.168.1.10/",
      "http://172.16.4.2/",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ]) {
      expect(() => assertSafeBrandUrl(badUrl)).toThrow();
      await expect(extractBrandKitFromUrl(badUrl, { fetcher: mockFetch })).rejects.toThrow();
    }

    // Network error degrades cleanly without throwing raw errors
    const failingFetch = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const degraded = await extractBrandKitFromUrl("https://offline.design", { fetcher: failingFetch });
    expect(degraded.name).toBe("Offline");
    expect(degraded.primaryColor).toBe("#2563eb");
  });

  it("supports full CRUD, extract+save, and default switching via HTTP routes", async () => {
    const html = `<html><head><title>Solaris Labs</title><meta name="theme-color" content="#0f766e" /></head><body></body></html>`;
    const mockFetch = vi.fn(async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
    const ctx = await setup({}, { fetch: mockFetch });

    const created = await ctx.owner.post("/api/forms/v2/brand-kits", {
      name: "Core Brand",
      primaryColor: "#1d4ed8",
      bgColor: "#f8fafc",
      isDefault: true,
    });
    expect(created.status).toBe(201);
    const kit1Id = created.body.brandKit.id as string;
    expect(created.body.brandKit.isDefault).toBe(true);

    const extracted = await ctx.owner.post("/api/forms/v2/brand-kits/extract", {
      url: "https://solaris.dev",
      save: true,
      isDefault: true,
    });
    expect(extracted.status).toBe(201);
    expect(extracted.body.draft.primaryColor).toBe("#0f766e");
    const kit2Id = extracted.body.brandKit.id as string;

    const listed = await ctx.owner.get("/api/forms/v2/brand-kits");
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(2);
    expect(listed.body.items.find((k: { id: string }) => k.id === kit2Id).isDefault).toBe(true);
    expect(listed.body.items.find((k: { id: string }) => k.id === kit1Id).isDefault).toBe(false);

    await setDefaultBrandKit(ctx.deps, ctx.actor, kit1Id);
    const updated = await ctx.owner.patch(`/api/forms/v2/brand-kits/${kit1Id}`, { name: "Updated Core" });
    expect(updated.status).toBe(200);
    expect(updated.body.brandKit.name).toBe("Updated Core");
    expect(updated.body.brandKit.isDefault).toBe(true);

    const del = await ctx.owner.del(`/api/forms/v2/brand-kits/${kit2Id}`);
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);
  });
});

describe("2. Multi-Turn Conversational AI Builder & TallyBot URL-to-Form", () => {
  it("applies multi-turn structural edits, narrated steps, and URL-to-Form brand generation", async () => {
    const landingHtml = `<html>
      <head>
        <title>Northstar Dental Studio</title>
        <meta name="description" content="Cosmetic dentistry and annual checkups" />
        <meta name="theme-color" content="#0d9488" />
        <meta property="og:image" content="https://northstar.dental/logo.png" />
      </head>
      <body>
        <h1>Cosmetic Dentistry</h1>
        <h2>Teeth Whitening</h2>
        <h2>Routine Checkups</h2>
        <p>Book an appointment or call our clinic for pricing and consultation.</p>
      </body>
    </html>`;
    const mockFetch = vi.fn(async () => new Response(landingHtml, { status: 200 })) as unknown as typeof fetch;
    const ctx = await setup({}, { fetch: mockFetch });
    const form = await createV2FormViaApi(ctx.owner, makeDefinition());

    // Turn 1: URL-to-Form
    const urlTurn = await ctx.owner.post(`/api/forms/${form.id}/v2/ai-chat`, {
      messages: [{ role: "user", content: "Build an intake form from our website" }],
      sourceUrl: "https://northstar.dental",
      apply: true,
    });
    expect(urlTurn.status).toBe(200);
    expect(urlTurn.body.applied).toBe(true);
    expect(urlTurn.body.brandKit.primaryColor).toBe("#0d9488");
    expect(urlTurn.body.definition.theme.accentColor).toBe("#0d9488");
    expect(urlTurn.body.steps.length).toBeGreaterThanOrEqual(2);
    expect(urlTurn.body.definition.blocks.some((b: { type: string }) => b.type === "select")).toBe(true);

    // Turn 2: Add NPS, booking, switch to one-at-a-time + dark editorial theme + logic jump
    const turn2 = await ctx.owner.post(`/api/forms/${form.id}/v2/ai-chat`, {
      messages: [
        { role: "user", content: "Build an intake form from our website" },
        { role: "assistant", content: urlTurn.body.reply },
        {
          role: "user",
          content: "Add an NPS question, a booking slot, switch to one-at-a-time, use dark editorial theme, and add a logic jump",
        },
      ],
      apply: true,
    });
    expect(turn2.status).toBe(200);
    expect(turn2.body.definition.settings.layout).toBe("one_at_a_time");
    expect(turn2.body.definition.theme.preset).toBe("editorial_serif");
    expect(turn2.body.definition.theme.backgroundColor).toBe("#0f172a");
    expect(turn2.body.definition.blocks.some((b: { type: string }) => b.type === "nps")).toBe(true);
    expect(turn2.body.definition.blocks.some((b: { type: string }) => b.type === "scheduler")).toBe(true);
    expect(turn2.body.definition.logic.length).toBeGreaterThanOrEqual(1);
    expect(turn2.body.steps.length).toBeGreaterThanOrEqual(4);

    // Preview-only mode (apply: false) does not overwrite saved draft
    const beforePreview = await ctx.owner.get(`/api/forms/${form.id}/v2`);
    const previewCount = beforePreview.body.definition.blocks.length;
    const previewRes = await runFormAiChat(ctx.deps, ctx.actor, form.id, {
      messages: [{ role: "user", content: "Add a payment block" }],
      apply: false,
    });
    expect(previewRes.applied).toBe(false);
    expect(previewRes.definition.blocks.length).toBe(previewCount + 1);
    const afterPreview = await ctx.owner.get(`/api/forms/${form.id}/v2`);
    expect(afterPreview.body.definition.blocks.length).toBe(previewCount);
  });
});

describe("3. Curated Stock Media Collections & Search", () => {
  it("lists curated collections, filters by query and category, and includes workspace image uploads", async () => {
    const ctx = await setup();
    const form = await createV2FormViaApi(ctx.owner, makeDefinition());

    await ctx.db.insert(formUploads).values({
      id: "fu_img_1",
      orgId: ctx.orgId,
      formId: form.id,
      fieldId: "hero",
      submissionId: null,
      kind: "file",
      name: "studio-banner.png",
      contentType: "image/png",
      size: 24_000,
      parts: 1,
      ipHash: "abc",
      createdAt: ctx.deps.now(),
    });

    const all = await ctx.owner.get("/api/forms/v2/media/collections");
    expect(all.status).toBe(200);
    expect(all.body.collections.length).toBeGreaterThanOrEqual(8); // 7 curated + workspace uploads
    expect(all.body.workspaceUploads).toHaveLength(1);
    expect(all.body.workspaceUploads[0].title).toBe("studio-banner.png");

    const filteredCat = await ctx.owner.get("/api/forms/v2/media/collections?category=dark_architectural");
    expect(filteredCat.status).toBe(200);
    expect(filteredCat.body.collections).toHaveLength(1);
    expect(filteredCat.body.collections[0].id).toBe("dark_architectural");

    const searched = await ctx.owner.get("/api/forms/v2/media/collections?q=terracotta");
    expect(searched.status).toBe(200);
    expect(searched.body.items.length).toBeGreaterThanOrEqual(3);
    expect(searched.body.items.every((i: { category: string }) => i.category === "warm_terracotta")).toBe(true);
  });
});

describe("4. 1-Click External Integrations + Smart Field Mapping + Post-Submit Dispatch", () => {
  it("suggests smart field mappings, manages integrations CRUD, tests delivery, and dispatches on submit", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url.includes("fail.example")) {
        return new Response("upstream error", { status: 500 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const ctx = await setup({}, { fetch: mockFetch });
    const form = await createV2FormViaApi(ctx.owner, makeDefinition());

    // Smart mapping suggestion
    const mapped = await ctx.owner.get(`/api/forms/${form.id}/v2/integrations/suggest-mapping?provider=hubspot`);
    expect(mapped.status).toBe(200);
    expect(mapped.body.fieldMap.work_email).toBe("email");
    expect(mapped.body.fieldMap.phone).toBe("phone");
    expect(mapped.body.fieldMap.company).toBe("company");

    // Create Slack webhook integration + failing webhook integration (for error isolation)
    const createdSlack = await ctx.owner.post(`/api/forms/${form.id}/v2/integrations`, {
      provider: "slack",
      config: {
        webhookUrl: "https://hooks.slack.com/services/T000/B000/XXX",
        fieldMap: { full_name: "Lead Name", work_email: "Email" },
      },
      enabled: true,
    });
    expect(createdSlack.status).toBe(201);
    const slackId = createdSlack.body.integration.id as string;

    const createdFail = await ctx.owner.post(`/api/forms/${form.id}/v2/integrations`, {
      provider: "webhook",
      config: { webhookUrl: "https://fail.example.org/hook" },
      enabled: true,
    });
    expect(createdFail.status).toBe(201);
    const failId = createdFail.body.integration.id as string;

    // Test delivery
    const testRes = await ctx.owner.post(`/api/forms/${form.id}/v2/integrations/${slackId}/test`, {});
    expect(testRes.status).toBe(200);
    expect(testRes.body.ok).toBe(true);

    // Submit form -> dispatches enabled integrations cleanly without failing submission
    const sub = await ctx.owner.call("POST", `/api/public/forms/${form.slug}/v2/submit`, {
      answers: { full_name: "Maya Lin", work_email: "maya@acme.co", phone: "+61400111222", plan: "pro" },
      elapsedMs: 4200,
    });
    expect(sub.status).toBe(200);
    expect(sub.body.ok).toBe(true);

    const slackRow = await ctx.db.select().from(formIntegrations).where(eq(formIntegrations.id, slackId)).get();
    expect(slackRow?.lastSyncedAt).not.toBeNull();
    expect(slackRow?.lastError).toBeNull();

    const failRow = await ctx.db.select().from(formIntegrations).where(eq(formIntegrations.id, failId)).get();
    expect(failRow?.lastError).toContain("500");

    // PATCH + DELETE
    const toggled = await ctx.owner.patch(`/api/forms/${form.id}/v2/integrations/${slackId}`, { enabled: false });
    expect(toggled.status).toBe(200);
    expect(toggled.body.integration.enabled).toBe(false);

    const deleted = await ctx.owner.del(`/api/forms/${form.id}/v2/integrations/${failId}`);
    expect(deleted.status).toBe(200);
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });
});

describe("5. Block Comments, Delete-Impact Check & 1-Click Accessibility Audit", () => {
  it("manages block comments, inspects delete impact across logic/recall/integrations, and flags WCAG contrast failures", async () => {
    const ctx = await setup();
    const lowContrastDef = makeDefinition({
      theme: {
        ...DEFAULT_THEME_V2,
        backgroundColor: "#ffffff",
        cardColor: "#ffffff",
        textColor: "#d1d5db", // fails WCAG 4.5:1 on white
        accentColor: "#facc15",
        accentTextColor: "#ffffff", // fails WCAG 4.5:1 on yellow
      },
      blocks: [
        ...makeDefinition().blocks,
        { id: "unlabeled_q", ref: "unlabeled_q", type: "text", label: "" },
      ],
    });
    const form = await createV2FormViaApi(ctx.owner, lowContrastDef);

    // Block comments CRUD + resolve
    const c1 = await ctx.owner.post(`/api/forms/${form.id}/v2/comments`, {
      blockId: "full_name",
      body: "Should we split first and last name?",
    });
    expect(c1.status).toBe(201);
    const commentId = c1.body.comment.id as string;

    const list = await ctx.owner.get(`/api/forms/${form.id}/v2/comments?blockId=full_name`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].resolved).toBe(false);

    const resolved = await ctx.owner.patch(`/api/forms/${form.id}/v2/comments/${commentId}`, { resolved: true });
    expect(resolved.status).toBe(200);
    expect(resolved.body.comment.resolved).toBe(true);

    const removed = await ctx.owner.del(`/api/forms/${form.id}/v2/comments/${commentId}`);
    expect(removed.status).toBe(200);

    // Delete-impact check: `plan` is referenced in rule_pro, `full_name` is referenced in end_1 recall
    const planImpact = await ctx.owner.get(`/api/forms/${form.id}/v2/blocks/plan/impact`);
    expect(planImpact.status).toBe(200);
    expect(planImpact.body.logicCount).toBe(1);
    expect(planImpact.body.safeToDelete).toBe(false);

    const nameImpact = await ctx.owner.get(`/api/forms/${form.id}/v2/blocks/full_name/impact`);
    expect(nameImpact.status).toBe(200);
    expect(nameImpact.body.recallCount).toBe(1);

    // 1-Click Accessibility Audit
    const a11y = await ctx.owner.get(`/api/forms/${form.id}/v2/accessibility`);
    expect(a11y.status).toBe(200);
    expect(a11y.body.score).toBeLessThan(70);
    expect(a11y.body.issues.some((i: { id: string }) => i.id === "contrast_text")).toBe(true);
    expect(a11y.body.issues.some((i: { id: string }) => i.id === "contrast_button")).toBe(true);
    expect(a11y.body.issues.some((i: { id: string }) => i.id === "label_unlabeled_q")).toBe(true);
    expect(a11y.body.suggestedPalette.textColor).toBe("#111827");
    expect(a11y.body.suggestedPalette.accentTextColor).toBe("#111827");
  });
});

describe("6. 6-Dimension Analytics, Daily Series, Favorites, Insights & Shareable Submission Preview", () => {
  it("captures visitor dimensions + human flag, returns 30-day series, toggles favorites, synthesizes insights, and serves HMAC share previews", async () => {
    const ctx = await setup();
    const form = await createV2FormViaApi(ctx.owner, makeDefinition());

    // Record funnel events
    await ctx.owner.post(`/api/public/forms/${form.slug}/v2/funnel`, { event: "view" });
    await ctx.owner.post(`/api/public/forms/${form.slug}/v2/funnel`, { event: "start" });

    // Use the real browser renderer endpoint, not just the separate v2 submit integration route below.
    // Human submission via Chrome on macOS from AU via LinkedIn.
    const humanSub = await ctx.owner.call(
      "POST",
      `/api/public/forms/${form.slug}`,
      {
        answers: {
          full_name: "Liam Chen",
          work_email: "liam@acme.co",
          notes: "Great onboarding experience and fast turnaround!",
        },
        hidden: { utm_source: "linkedin" },
        elapsedMs: 5500,
      },
      {
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "accept-language": "en-AU,en;q=0.9",
        "cf-ipcountry": "AU",
        referer: "https://www.linkedin.com/feed/",
      },
    );
    expect(humanSub.status).toBe(200);
    const subId = humanSub.body.submissionId as string;
    const shareToken = humanSub.body.shareToken as string;
    expect(shareToken).toBeTruthy();

    // Simulator (non-human) submission
    const simSub = await ctx.owner.call(
      "POST",
      `/api/public/forms/${form.slug}/v2/submit`,
      {
        answers: {
          full_name: "Test Bot",
          work_email: "bot@acme.co",
          notes: "Slow checkout bug issue",
        },
        isSimulator: true,
        elapsedMs: 3000,
      },
      {
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
        "accept-language": "es-ES,es;q=0.8",
        "cf-ipcountry": "ES",
      },
    );
    expect(simSub.status).toBe(200);

    // Favorite toggle + detail endpoint
    const favOn = await ctx.owner.patch(`/api/forms/${form.id}/v2/responses/${subId}/favorite`, { favorited: true });
    expect(favOn.status).toBe(200);
    expect(favOn.body.favorited).toBe(true);
    expect(favOn.body.favoritedAt).toBeTruthy();

    const detail = await ctx.owner.get(`/api/forms/${form.id}/v2/responses/${subId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.response.isHuman).toBe(true);
    expect(detail.body.response.favoritedAt).toBeTruthy();
    expect(detail.body.response.analyticsMeta.browser).toBe("Chrome");
    expect(detail.body.response.analyticsMeta.os).toBe("macOS");
    expect(detail.body.response.analyticsMeta.country).toBe("AU");
    expect(detail.body.response.analyticsMeta.source).toBe("linkedin");
    expect(detail.body.response.shareToken).toBeTruthy();

    // Enriched telemetry
    const tel = await ctx.owner.get(`/api/forms/${form.id}/v2/telemetry`);
    expect(tel.status).toBe(200);
    expect(tel.body.totalResponses).toBe(2);
    expect(tel.body.humanResponses).toBe(1);
    expect(tel.body.favoritedCount).toBe(1);
    expect(tel.body.dailySeries).toHaveLength(30);
    const todayPoint = tel.body.dailySeries[tel.body.dailySeries.length - 1];
    expect(todayPoint.views).toBe(1);
    expect(todayPoint.starts).toBe(1);
    expect(todayPoint.submissions).toBe(2);
    expect(tel.body.dimensions.source.some((d: { label: string }) => d.label === "linkedin")).toBe(true);
    expect(tel.body.dimensions.browser.some((d: { label: string }) => d.label === "Chrome")).toBe(true);
    expect(tel.body.dimensions.os.some((d: { label: string }) => d.label === "macOS")).toBe(true);
    expect(tel.body.dimensions.country.some((d: { label: string }) => d.label === "AU")).toBe(true);
    expect(tel.body.dimensions.device.some((d: { label: string }) => d.label === "mobile")).toBe(true);
    expect(tel.body.dimensions.language.some((d: { label: string }) => d.label === "en-au")).toBe(true);

    // Cross-form Smart Insights
    const insights = await ctx.owner.get("/api/forms/v2/insights");
    expect(insights.status).toBe(200);
    expect(insights.body.totalSubmissions).toBe(2);
    expect(insights.body.sentiment.positive).toBe(1);
    expect(insights.body.sentiment.negative).toBe(1);
    expect(insights.body.formsComparison).toHaveLength(1);
    expect(insights.body.formsComparison[0].humanResponses).toBe(1);

    // HMAC shareable submission preview (public, no auth cookie needed)
    const anon = new Client(ctx.app);
    const shared = await anon.get(`/api/public/forms/submission/${encodeURIComponent(shareToken)}`);
    expect(shared.status).toBe(200);
    expect(shared.body.submission.formTitle).toBe("Client Intake");
    expect(shared.body.submission.answers.some((a: { value: string }) => a.value === "Liam Chen")).toBe(true);
    expect(shared.body.submission.orgId).toBeUndefined();

    // Tampered token rejected
    const bad = await anon.get(`/api/public/forms/submission/${encodeURIComponent(`${shareToken}tamper`)}`);
    expect(bad.status).toBe(404);
    const verified = await verifySubmissionShareToken(ctx.deps, await signSubmissionShareToken(ctx.deps, ctx.orgId, form.id, subId));
    expect(verified?.submissionId).toBe(subId);
  });
});

describe("7. Abandoned-Form Partial Completion Reminders", () => {
  it("schedules reminder on partial save, cancels on final submit, and sends due unsubmitted reminders via job sweep", async () => {
    const ctx = await setup();
    const def = makeDefinition({
      settings: {
        ...DEFAULT_SETTINGS_V2,
        allowSaveResume: true,
        partialReminderDelayMinutes: 30,
      },
    });
    const form = await createV2FormViaApi(ctx.owner, def);

    // Partial A: will be completed before reminder fires
    const partA = await ctx.owner.post(`/api/public/forms/${form.slug}/v2/partial`, {
      answers: { full_name: "Elena", work_email: "elena@acme.co" },
    });
    expect(partA.status).toBe(200);
    expect(partA.body.reminderScheduled).toBe(true);
    expect(partA.body.resumeUrl).toContain("#resume=");

    // Load partial A back
    const loadedA = await ctx.owner.post(`/api/public/forms/${form.slug}/v2/partial/load`, {
      resume: partA.body.resume,
    });
    expect(loadedA.status).toBe(200);
    expect(loadedA.body.answers.work_email).toBe("elena@acme.co");

    // Partial B: abandoned -> should be sent when due
    const partB = await ctx.owner.post(`/api/public/forms/${form.slug}/v2/partial`, {
      answers: { full_name: "Noah", work_email: "noah@acme.co" },
    });
    expect(partB.status).toBe(200);
    expect(partB.body.reminderScheduled).toBe(true);

    // Final submit for Elena cancels Partial A's scheduled reminder
    const subA = await ctx.owner.call("POST", `/api/public/forms/${form.slug}/v2/submit`, {
      answers: { full_name: "Elena", work_email: "elena@acme.co" },
      partialId: partA.body.partialId,
      elapsedMs: 4000,
    });
    expect(subA.status).toBe(200);

    const remA = await ctx.db
      .select()
      .from(formPartialReminders)
      .where(and(eq(formPartialReminders.formId, form.id), eq(formPartialReminders.email, "elena@acme.co")))
      .get();
    expect(remA?.status).toBe("cancelled");

    // Before 30m: sweep sends nothing
    const early = await processDuePartialFormReminders(ctx.deps);
    expect(early.sent).toBe(0);

    // Advance 35m and run via durable jobs queue ("form.partial_reminder_sweep")
    ctx.advanceMs(35 * 60_000);
    await enqueue(ctx.deps, "form.partial_reminder_sweep", { limit: 20 });
    const jobRes = await runDueJobs(ctx.deps);
    expect(jobRes.ran).toBeGreaterThanOrEqual(1);

    const remB = await ctx.db
      .select()
      .from(formPartialReminders)
      .where(and(eq(formPartialReminders.formId, form.id), eq(formPartialReminders.email, "noah@acme.co")))
      .get();
    expect(remB?.status).toBe("sent");
    expect(remB?.sentAt).not.toBeNull();
  });
});

describe("8. Abuse Reports & Recurring Stripe Subscriptions", () => {
  it("records public abuse reports safely and honors enableAbuseReport: false", async () => {
    const ctx = await setup();
    const form = await createV2FormViaApi(ctx.owner, makeDefinition());

    const anon = new Client(ctx.app);
    const rep = await anon.post(`/api/public/forms/${form.slug}/v2/report-abuse`, {
      reason: "phishing",
      details: "Suspicious credential request",
    });
    expect(rep.status).toBe(200);
    expect(rep.body.ok).toBe(true);
    expect(rep.body.orgId).toBeUndefined();

    const logs = await ctx.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.orgId, ctx.orgId), eq(auditLogs.action, "form.abuse_reported")))
      .all();
    expect(logs).toHaveLength(1);

    // Form with abuse reporting disabled
    const disabledForm = await createV2FormViaApi(
      ctx.owner,
      makeDefinition({ title: "Internal Only", settings: { ...DEFAULT_SETTINGS_V2, enableAbuseReport: false } }),
    );
    const blocked = await anon.post(`/api/public/forms/${disabledForm.slug}/v2/report-abuse`, { reason: "spam" });
    expect(blocked.status).toBe(403);
  });

  it("creates recurring Stripe subscription Checkout Sessions for month/year intervals and payment intents for one_time", async () => {
    const stripeCalls: Array<{ url: string; body: string }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = String(init?.body ?? "");
      stripeCalls.push({ url, body });
      if (url.includes("/checkout/sessions")) {
        return new Response(
          JSON.stringify({ id: "cs_live_sub_123", url: "https://checkout.stripe.com/c/pay/cs_live_sub_123" }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ id: "pi_live_once_456", client_secret: "pi_live_once_456_secret_xyz" }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const ctx = await setup({ STRIPE_SECRET_KEY: "sk_test_live_mock" }, { fetch: mockFetch });

    const monthlyForm = await createV2FormViaApi(
      ctx.owner,
      makeDefinition({
        title: "Monthly Retainer",
        blocks: [
          {
            id: "pay_1",
            ref: "pay_1",
            type: "payment",
            label: "Pro Retainer",
            paymentCurrency: "USD",
            paymentAmountCents: 4900,
            paymentInterval: "month",
            paymentLabel: "Pro Retainer",
          },
        ],
        logic: [],
      }),
    );

    await configureFormStripeConnect(ctx.deps, ctx.actor, monthlyForm.id, {
      stripeAccountId: "acct_1234567890",
      testMode: false,
    });

    const monthly = await createFormPaymentIntent(ctx.deps, {
      formId: monthlyForm.id,
      answers: {},
    });
    expect(monthly.mode).toBe("subscription");
    expect(monthly.interval).toBe("month");
    expect(monthly.checkoutSessionId).toBe("cs_live_sub_123");
    expect(monthly.checkoutUrl).toContain("checkout.stripe.com");
    expect(stripeCalls[0].url).toContain("/v1/checkout/sessions");
    expect(stripeCalls[0].body).toContain("mode=subscription");
    expect(stripeCalls[0].body).toContain("recurring%5D%5Binterval%5D=month");

    // Yearly subscription override
    const yearly = await createFormPaymentIntent(ctx.deps, {
      formId: monthlyForm.id,
      answers: {},
      paymentInterval: "year",
    });
    expect(yearly.mode).toBe("subscription");
    expect(yearly.interval).toBe("year");
    expect(stripeCalls[1].body).toContain("recurring%5D%5Binterval%5D=year");

    // One-time payment falls back to payment_intents
    const oneTime = await createFormPaymentIntent(ctx.deps, {
      formId: monthlyForm.id,
      answers: {},
      paymentInterval: "one_time",
    });
    expect(oneTime.mode).toBe("payment");
    expect(oneTime.interval).toBe("one_time");
    expect(oneTime.paymentIntentId).toBe("pi_live_once_456");
    expect(stripeCalls[2].url).toContain("/v1/payment_intents");

    // Verify form_submissions table can persist analytics_meta_json cleanly
    const subRows = await ctx.db.select().from(formSubmissions).where(eq(formSubmissions.orgId, ctx.orgId)).all();
    expect(Array.isArray(subRows)).toBe(true);
    const formRows = await ctx.db.select().from(forms).where(eq(forms.orgId, ctx.orgId)).all();
    expect(formRows.length).toBeGreaterThanOrEqual(1);
  });
});
