import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers";
import { jsonLdForPath } from "@/shared/json-ld";
import { markdownForPublicPage } from "@/shared/public-markdown";
import { STACK_MATHS_ROWS } from "@/shared/marketing-funnel";
import { PUBLIC_META, canonicalUrl } from "@/web/components/seo-meta";
import { mcpCatalog } from "@/server/services/developer/mcp-catalog";

describe("App Store Universal Links, GEO Discovery, JSON-LD & Marketing Truth", () => {
  it("serves /.well-known/apple-app-site-association and /apple-app-site-association with 3.1.1 billing exclusions", async () => {
    const ctx = await makeTestApp();
    for (const path of ["/.well-known/apple-app-site-association", "/apple-app-site-association"]) {
      const res = await ctx.app.request(path, { headers: { host: "localhost" } });
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const body = await res.json();
      const detail = body.applinks.details[0];
      expect(detail.appIDs).toEqual(["B85KQRQZW7.au.fintex.multies"]);
      expect(detail.components).toEqual(expect.arrayContaining([
        { "/": "/pricing*", exclude: true },
        { "/": "/app/billing*", exclude: true },
        { "/": "/app/settings/billing*", exclude: true },
        { "/": "/checkout*", exclude: true },
        { "/": "/auth/*", exclude: true },
        { "/": "/web/*", exclude: true },
        { "/": "/m/*", exclude: true },
        { "/": "/r/*", exclude: true },
        { "/": "/join*", exclude: true },
        { "/": "/app/meetings*", exclude: true },
        { "/": "/app/rooms*", exclude: true },
        { "/": "/app/files", exclude: true },
        { "/": "/app/tools/convert*", exclude: true },
        { "/": "/app/tools/edit-pdf*", exclude: true },
        { "/": "/app/tools/pdf-fix*", exclude: true },
        { "/": "/app/settings/mail-archive*", exclude: true },
        { "/": "/app/settings/data-requests*", exclude: true },
        { "/": "/app/*", "?": { web: "1" }, exclude: true },
        { "/": "/app/*", "?": { join: "1" }, exclude: true },
        { "/": "/app/*" },
        { "/": "/invite/*" },
      ]));
      const idx = (pred: (c: Record<string, unknown>) => boolean) => detail.components.findIndex(pred);
      const appIdx = idx((c) => c["/"] === "/app/*" && !c.exclude);
      expect(appIdx).toBeGreaterThan(-1);
      for (const excluded of [
        "/auth/*", "/web/*", "/m/*", "/r/*", "/join*",
        "/app/meetings*", "/app/rooms*", "/app/files",
        "/app/tools/edit-pdf*", "/app/settings/data-requests*",
      ]) {
        const exIdx = idx((c) => c["/"] === excluded && c.exclude === true);
        expect(exIdx, excluded).toBeGreaterThanOrEqual(0);
        expect(exIdx, `${excluded} before /app/*`).toBeLessThan(appIdx);
      }
      expect(body.webcredentials.apps).toEqual(["B85KQRQZW7.au.fintex.multies"]);
    }
  });

  it("serves MCP server card and A2A agent card discovery manifests", async () => {
    const ctx = await makeTestApp();
    for (const path of ["/.well-known/mcp/server-card.json", "/.well-known/mcp.json"]) {
      const res = await ctx.app.request(path, { headers: { host: "localhost" } });
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const body = await res.json();
      expect(body.endpoint).toBe("https://multies.si/api/v1/mcp");
      expect(body.toolsEndpoint).toBe("https://multies.si/api/mcp-tools");
      expect(body.documentation.openapi).toBe("https://multies.si/api/v1/openapi.json");
    }
    for (const path of ["/.well-known/agent-card.json", "/.well-known/agent.json"]) {
      const res = await ctx.app.request(path, { headers: { host: "localhost" } });
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const body = await res.json();
      expect(body.name).toBe("Multies");
      expect(body.links.appStore).toBe("https://apps.apple.com/us/app/multies/id6826562106");
    }
  });

  it("generates safe Schema.org JSON-LD for home, pricing, download, and feature pages", () => {
    const homeRaw = jsonLdForPath("/")!;
    expect(homeRaw).not.toContain("</script");
    const home = JSON.parse(homeRaw);
    expect(home["@graph"].some((n: { "@type": string; downloadUrl?: string }) => n["@type"] === "SoftwareApplication" && n.downloadUrl === "https://apps.apple.com/us/app/multies/id6826562106")).toBe(true);
    expect(home["@graph"].some((n: { "@type": string }) => n["@type"] === "FAQPage")).toBe(true);

    const pricing = JSON.parse(jsonLdForPath("/pricing")!);
    expect(pricing["@graph"].some((n: { "@type": string }) => n["@type"] === "FAQPage")).toBe(true);
    expect(pricing["@graph"].some((n: { "@type": string }) => n["@type"] === "BreadcrumbList")).toBe(true);

    const download = JSON.parse(jsonLdForPath("/download")!);
    expect(download["@graph"].some((n: { "@type": string; installUrl?: string }) => n["@type"] === "MobileApplication" && n.installUrl?.includes("id6826562106"))).toBe(true);

    const feature = JSON.parse(jsonLdForPath("/features/mail")!);
    expect(feature["@graph"].some((n: { "@type": string; itemListElement?: unknown[] }) => n["@type"] === "BreadcrumbList" && n.itemListElement?.length === 3)).toBe(true);
  });

  it("generates concise Markdown for public routes and handles .md suffixes", () => {
    const homeMd = markdownForPublicPage("/")!;
    expect(homeMd).toContain("# Multies");
    expect(homeMd).toContain("id6826562106");
    expect(markdownForPublicPage("/pricing")).toContain("A$149 / month");
    expect(markdownForPublicPage("/pricing.md")).toBe(markdownForPublicPage("/pricing"));
    expect(markdownForPublicPage("/download")).toContain("App Store");
    expect(markdownForPublicPage("/app/inbox")).toBeNull();
  });

  it("robots.txt allows OpenAPI, MCP tools, well-known, llms.txt, and major AI crawlers while blocking /app and /api", () => {
    const robots = readFileSync("public/robots.txt", "utf8");
    expect(robots).toContain("Allow: /api/v1/openapi.json");
    expect(robots).toContain("Allow: /api/mcp-tools");
    expect(robots).toContain("Allow: /.well-known/");
    expect(robots).toContain("Allow: /llms.txt");
    expect(robots).toContain("Disallow: /app");
    expect(robots).toContain("Disallow: /api");
    for (const bot of ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "PerplexityBot", "Google-Extended", "Applebot-Extended"]) {
      expect(robots).toContain(`User-agent: ${bot}`);
    }
  });

  it("matches live pricing limits, add-on range, /security canonical, and /login indexability", () => {
    expect(STACK_MATHS_ROWS[0]!.product).toBe("Multies Free");
    expect(STACK_MATHS_ROWS[0]!.perYear).toBe("A$0");
    expect(STACK_MATHS_ROWS[1]!.product).toContain("Mailbox pack");
    expect(STACK_MATHS_ROWS[1]!.perYear).toBe("A$30");
    expect(PUBLIC_META["/pricing"]!.description).toContain("A$1 to A$3");
    expect(canonicalUrl("/security")).toBe("https://multies.si/trust");
    expect(PUBLIC_META["/login"]!.noindex).toBeFalsy();
    expect(PUBLIC_META["/forgot-password"]!.noindex).toBe(true);
  });

  it("includes list_bookings in default mcpCatalog matching production", () => {
    const names = mcpCatalog("prod").map((t) => t.name);
    expect(names).toContain("list_bookings");
    expect(names.length).toBeGreaterThanOrEqual(202);
  });
});
