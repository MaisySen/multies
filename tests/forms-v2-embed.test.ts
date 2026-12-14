/**
 * Wave 4B tests: Forms Embed SDK v2 (6 modes, R93 bubble backward compatibility, size budget),
 * OG meta renderer XSS escaping, custom domain host lookup, and lightweight public OG loader.
 */
import { gzipSync } from "node:zlib";
import { describe, it, expect } from "vitest";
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
  async function setupDb() {
    const ctx = await makeTestApp({ APP_URL: "http://localhost", FORMS_V2: "true" });
    const owner = new Client(ctx.app);
    await owner.signup("owner@acme.io", "Ada Owner", "Acme");
    const created = await owner.post("/api/forms", {
      name: "Client Intake",
      description: "Tell us about your project.",
      fields: [{ id: "q1", label: "Name", type: "text", required: true }],
    });
    expect(created.status).toBe(201);
    const form = created.body.form as { id: string; slug: string };
    return { ctx, owner, form };
  }

  it("resolves custom domain normalized lowercase without port, ignoring disabled or deleted forms", async () => {
    const { ctx, form } = await setupDb();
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
    const { ctx, form } = await setupDb();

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
});
