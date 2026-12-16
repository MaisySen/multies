/**
 * Wave 4B tests: Forms Embed SDK v2 (6 modes, R93 bubble backward compatibility, size budget),
 * OG meta renderer XSS escaping, custom domain host lookup, and lightweight public OG loader.
 */
import { gzipSync } from "node:zlib";
import { describe, it, expect, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { FORMS_EMBED_HEADERS, FORMS_EMBED_JS } from "@/server/routes/forms-embed-script";
import {
  escapeAttr,
  findFormSlugByHost,
  loadPublicFormOg,
  renderFormOgHead,
} from "@/server/services/forms/og-meta";
import { forms } from "@/server/db/schema";
import { DEFAULT_SETTINGS_V2, DEFAULT_THEME_V2, type FormDefinitionV2 } from "@/shared/form-engine-v2";

describe("FORMS_EMBED_JS SDK v2", () => {
  it("stays under size budget (< 16 KB uncompressed and < 6 KB gzipped) and parses as valid JS", () => {
    const rawBytes = Buffer.byteLength(FORMS_EMBED_JS, "utf8");
    const gzipBytes = gzipSync(Buffer.from(FORMS_EMBED_JS, "utf8")).byteLength;
    expect(rawBytes).toBeLessThan(16 * 1024);
    expect(gzipBytes).toBeLessThan(6 * 1024);
    expect(() => new Function(FORMS_EMBED_JS)).not.toThrow();
    expect(FORMS_EMBED_HEADERS["content-type"]).toContain("javascript");
    expect(FORMS_EMBED_HEADERS["cross-origin-resource-policy"]).toBe("cross-origin");
  });

  it("supports all 6 embed modes, programmatic API, options, and event forwarding", () => {
    for (const mode of ["standard", "fullpage", "popup", "slider", "popover", "sidetab"]) {
      expect(FORMS_EMBED_JS).toContain(mode);
    }
    expect(FORMS_EMBED_JS).toContain("data-multies-mode");
    expect(FORMS_EMBED_JS).toContain("window.MultiesForms");
    expect(FORMS_EMBED_JS).toContain("closePopup");
    expect(FORMS_EMBED_JS).toContain("openPopup");
    expect(FORMS_EMBED_JS).toContain("openSlider");
    expect(FORMS_EMBED_JS).toContain("hideHeaders");
    expect(FORMS_EMBED_JS).toContain("transparentBackground");
    expect(FORMS_EMBED_JS).toContain("fullScreenMobile");
    expect(FORMS_EMBED_JS).toContain("window.location.search");
    expect(FORMS_EMBED_JS).toContain("multies:form:height");
    expect(FORMS_EMBED_JS).toContain("multies:form:load");
    expect(FORMS_EMBED_JS).toContain("multies:form:page-navigation");
    expect(FORMS_EMBED_JS).toContain("multies:form:submission");
  });

  it("preserves R93 backward-compatible bubble attributes and close message", () => {
    expect(FORMS_EMBED_JS).toContain("data-form");
    expect(FORMS_EMBED_JS).toContain("data-multies-form");
    expect(FORMS_EMBED_JS).toContain("data-label");
    expect(FORMS_EMBED_JS).toContain("data-color");
    expect(FORMS_EMBED_JS).toContain("data-hidden-");
    expect(FORMS_EMBED_JS).toContain("/embed");
    expect(FORMS_EMBED_JS).toContain("multies-form-close");
  });
});

describe("OG metadata rendering and XSS escaping", () => {
  it("escapes all dangerous HTML characters in escapeAttr", () => {
    expect(escapeAttr(`"'><script>alert(1)&</script>`)).toBe(
      "&quot;&#39;&gt;&lt;script&gt;alert(1)&amp;&lt;/script&gt;",
    );
  });

  it("neutralizes XSS payloads in title, description, url, imageUrl, and faviconUrl", () => {
    const html = renderFormOgHead({
      title: `Intake </title><script>alert("xss")</script>`,
      description: `Say "hi" & <img src=x onerror=alert(1)>`,
      url: `https://forms.example.com/f/demo" onmouseover="alert(1)`,
      imageUrl: `https://cdn.example.com/og.png" onload="alert(1)`,
      faviconUrl: `https://cdn.example.com/icon.png' onclick='alert(1)`,
    });

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).not.toContain(`" onmouseover="`);
    expect(html).not.toContain(`" onload="`);
    expect(html).not.toContain(`' onclick='`);
    expect(html).toContain("&lt;/title&gt;&lt;script&gt;");
    expect(html).toContain(`<meta property="og:type" content="website">`);
    expect(html).toContain(`<meta property="og:image" content="https://cdn.example.com/og.png&quot; onload=&quot;alert(1)">`);
    expect(html).toContain(`<meta name="twitter:card" content="summary_large_image">`);
    expect(html).toContain(`<link rel="icon" href="https://cdn.example.com/icon.png&#39; onclick=&#39;alert(1)">`);
  });

  it("drops unsafe javascript: asset URLs and uses summary card when no imageUrl is provided", () => {
    const html = renderFormOgHead({
      title: "Feedback",
      description: "Quick feedback form",
      url: "https://multies.si/f/fb1",
      imageUrl: "javascript:alert(1)",
      faviconUrl: "javascript:alert(2)",
    });

    expect(html).not.toContain("og:image");
    expect(html).not.toContain(`rel="icon"`);
    expect(html).not.toContain("javascript:");
    expect(html).toContain(`<meta name="twitter:card" content="summary">`);
  });
});

describe("findFormSlugByHost and loadPublicFormOg", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let owner: Client;

  beforeAll(async () => {
    ctx = await makeTestApp({ APP_URL: "http://localhost", FORMS_V2: "true", FORMS_PLUS_R93: "false" });
    owner = new Client(ctx.app);
    await owner.signup("owner@acme.io", "Ada Owner", "Acme");
  }, 45_000);

  async function createBasicForm() {
    const created = await owner.post("/api/forms", {
      name: "Client Intake",
      description: "Tell us about your project.",
      fields: [{ id: "q1", label: "Name", type: "text", required: true }],
    });
    expect(created.status).toBe(201);
    return created.body.form as { id: string; slug: string };
  }

  it("resolves custom domain normalized lowercase without port, ignoring disabled or deleted forms", async () => {
    const form = await createBasicForm();
    await ctx.deps.db
      .update(forms)
      .set({ customDomain: "forms.acme.example" })
      .where(eq(forms.id, form.id));

    expect(await findFormSlugByHost(ctx.deps, "FORMS.ACME.EXAMPLE:443")).toBe(form.slug);
    expect(await findFormSlugByHost(ctx.deps, "forms.acme.example.")).toBe(form.slug);
    expect(await findFormSlugByHost(ctx.deps, "unknown.acme.example")).toBeNull();
    expect(await findFormSlugByHost(ctx.deps, "")).toBeNull();

    // Disabled form must not resolve.
    await ctx.deps.db.update(forms).set({ enabled: false }).where(eq(forms.id, form.id));
    expect(await findFormSlugByHost(ctx.deps, "forms.acme.example")).toBeNull();

    // Re-enable, then soft-delete: must not resolve.
    await ctx.deps.db
      .update(forms)
      .set({ enabled: true, deletedAt: new Date() })
      .where(eq(forms.id, form.id));
    expect(await findFormSlugByHost(ctx.deps, "forms.acme.example")).toBeNull();
  });

  it("loads lightweight public OG data from base columns and v2 definition", async () => {
    const form = await createBasicForm();

    // Base form before definitionV2.
    const baseOg = await loadPublicFormOg(ctx.deps, form.slug.toUpperCase());
    expect(baseOg).toEqual({
      title: "Client Intake",
      description: "Tell us about your project.",
      imageUrl: null,
    });

    // With v2 definition backdrop image.
    const defWithBackdrop: FormDefinitionV2 = {
      schemaVersion: 2,
      title: "Project Brief 2026",
      description: "Share goals and timeline.",
      blocks: [{ id: "b1", type: "text", label: "Name", required: true }],
      logic: [],
      outcomes: [],
      variables: {},
      theme: { ...DEFAULT_THEME_V2, backdropImageUrl: "https://cdn.acme.example/cover.jpg" },
      settings: DEFAULT_SETTINGS_V2,
      actions: [],
    };
    await ctx.deps.db
      .update(forms)
      .set({ definitionV2: JSON.stringify(defWithBackdrop) })
      .where(eq(forms.id, form.id));

    expect(await loadPublicFormOg(ctx.deps, form.slug)).toEqual({
      title: "Project Brief 2026",
      description: "Share goals and timeline.",
      imageUrl: "https://cdn.acme.example/cover.jpg",
    });

    // Fallback to welcome_screen mediaUrl when no backdrop image is set.
    const defWithWelcomeImg: FormDefinitionV2 = {
      ...defWithBackdrop,
      theme: { ...DEFAULT_THEME_V2 },
      blocks: [
        { id: "w1", type: "welcome_screen", label: "Welcome", mediaUrl: "https://cdn.acme.example/welcome.png" },
        { id: "b1", type: "text", label: "Name", required: true },
      ],
    };
    await ctx.deps.db
      .update(forms)
      .set({ definitionV2: JSON.stringify(defWithWelcomeImg) })
      .where(eq(forms.id, form.id));

    expect(await loadPublicFormOg(ctx.deps, form.slug)).toEqual({
      title: "Project Brief 2026",
      description: "Share goals and timeline.",
      imageUrl: "https://cdn.acme.example/welcome.png",
    });

    // Disabled or unknown slug returns null.
    await ctx.deps.db.update(forms).set({ enabled: false }).where(eq(forms.id, form.id));
    expect(await loadPublicFormOg(ctx.deps, form.slug)).toBeNull();
    expect(await loadPublicFormOg(ctx.deps, "does-not-exist")).toBeNull();
  });

  it("enforces server-side password gate on GET/unlock/submit and aggregates device/language telemetry", async () => {
    const created = await owner.post("/api/forms/v2", {
      name: "VIP Briefing",
      target: "task",
      publish: true,
      definition: {
        schemaVersion: 2,
        title: "VIP Briefing",
        blocks: [
          { id: "full_name", type: "text", label: "Full name", required: true, minLength: 2 },
        ],
        logic: [],
        outcomes: [],
        variables: {},
        theme: DEFAULT_THEME_V2,
        settings: { ...DEFAULT_SETTINGS_V2, password: "secret-vip-2026", submitButtonText: "Request access" },
        actions: [],
      },
    });
    expect(created.status).toBe(201);
    const formId = created.body.form.id as string;
    const slug = created.body.form.slug as string;

    const visitor = new Client(ctx.app);
    // 1. Public GET hides blocks and never exposes password
    const lockedGet = await visitor.get(`/api/public/forms/${slug}/v2`);
    expect(lockedGet.status).toBe(200);
    expect(lockedGet.body.hasPassword).toBe(true);
    expect(lockedGet.body.locked).toBe(true);
    expect(lockedGet.body.definition.blocks).toEqual([]);
    expect(lockedGet.body.definition.settings.password).toBeUndefined();

    // 2. Wrong password returns 401
    const badUnlock = await visitor.post(`/api/public/forms/${slug}/v2/unlock`, { password: "wrong" });
    expect(badUnlock.status).toBe(401);

    // 3. Correct password returns unlocked blocks
    const goodUnlock = await visitor.post(`/api/public/forms/${slug}/v2/unlock`, { password: "secret-vip-2026" });
    expect(goodUnlock.status).toBe(200);
    expect(goodUnlock.body.locked).toBe(false);
    expect(goodUnlock.body.definition.blocks).toHaveLength(1);
    expect(goodUnlock.body.definition.settings.password).toBeUndefined();

    // 4. Direct submit without password is rejected with 401
    const noPwSubmit = await visitor.post(`/api/public/forms/${slug}`, {
      answers: { full_name: "Alex" },
      elapsedMs: 4000,
    });
    expect(noPwSubmit.status).toBe(401);

    // 5. Direct submit with correct password succeeds and records _device & _locale dimensions
    const okSubmit = await visitor.post(`/api/public/forms/${slug}`, {
      answers: { full_name: "Alex VIP" },
      hidden: { _device: "mobile", _locale: "es" },
      password: "secret-vip-2026",
      elapsedMs: 4000,
    });
    expect(okSubmit.status).toBe(200);

    const tel = await owner.get(`/api/forms/${formId}/v2/telemetry`);
    expect(tel.status).toBe(200);
    expect(tel.body.dimensions.byDevice).toEqual([{ label: "mobile", count: 1 }]);
    expect(tel.body.dimensions.byLanguage).toEqual([{ label: "es", count: 1 }]);
  });
});
