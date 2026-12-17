/**
 * The Mnet privacy policy at /mnet/privacy, the address the Mnet apps and their store listings give: a public,
 * indexed and prerendered page; dated, complete and in plain words; linked from the Multies legal pages, the public
 * add page and the Devices page; and the Multies legal pages otherwise unchanged.
 */
import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { Me } from "@/web/lib/types";
import { MNET_PRIVACY, MNET_PRIVACY_DATE } from "@/shared/legal-mnet-privacy";
import { LEGAL_DOCS, LEGAL_EFFECTIVE, LEGAL_UPDATED } from "@/shared/legal";
import { isKnownPage } from "@/shared/known-routes";
import { metaFor } from "@/web/components/seo-meta";
import { MnetPrivacyPage } from "@/web/pages/legal-mnet-privacy";
import { PrivacyPage } from "@/web/pages/legal-privacy";
import { LegalPage } from "@/web/pages/legal";
import { MnetAddPage } from "@/web/pages/mnet-add";
import { DevicesRoute } from "@/web/pages/app/devices";
import { qk } from "@/web/lib/queries";
import { findIssues } from "../scripts/check-copy";

const html = (el: ReactElement, url = "/", client: QueryClient | null = null) => {
  const routed = createElement(MemoryRouter, { initialEntries: [url] }, el);
  return renderToString(client ? createElement(QueryClientProvider, { client }, routed) : routed);
};
/** The words a person sees: tags, attributes and entities out. */
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** The same, with no space left before a full stop or comma where a link or a text break ended. */
const flat = (h: string) => text(h).replace(/ ([.,])/g, "$1");
/** The date line under a legal page's title, as HTML. */
const dateLine = (h: string) => h.match(/<p class="mt-1 text-xs text-subtle">[\s\S]*?<\/p>/)?.[0] ?? "";
const words = JSON.stringify(MNET_PRIVACY);
const section = (id: string) => JSON.stringify(MNET_PRIVACY.sections.find((s) => s.id === id) ?? null);
/** The "See also" line at the foot of a legal page, without class names (the two components style it differently). */
const footer = (h: string) => (h.match(/<p class="mt-14[^"]*">([\s\S]*?)<\/p>/)?.[1] ?? "").replace(/ class="[^"]*"/g, "");

describe("/mnet/privacy is a public, indexed page", () => {
  it("is a known page with its own indexable title and a sitemap entry", () => {
    expect(isKnownPage("/mnet/privacy")).toBe(true);
    expect(isKnownPage("/mnet/privacy/")).toBe(true);
    const meta = metaFor("/mnet/privacy");
    expect(meta.title).toBe("Mnet privacy policy | Multies");
    expect(meta.noindex ?? false).toBe(false);
    expect(readFileSync("public/sitemap.xml", "utf8")).toContain("<loc>https://multies.si/mnet/privacy</loc><lastmod>2026-12-18</lastmod>");
  });

  it("is routed with the public pages, with no sign in and no Mnet switch in front of it", () => {
    const router = readFileSync("src/web/router.tsx", "utf8");
    expect(router).toContain('{ path: "/mnet/privacy", element: publicPage(<MnetPrivacyPage />) }');
    expect(router).not.toMatch(/MnetBridgeGate[^\n]*MnetPrivacyPage/);
    expect(router).toContain('"/mnet/privacy": mnetPrivacyRoute.preload');
  });

  it("is prerendered with the same component the app renders, so reviewers and crawlers get the text without scripts", async () => {
    const { PUBLIC_PRERENDER_PATHS, renderPublicPage } = await import("../src/web/prerender");
    expect(PUBLIC_PRERENDER_PATHS).toContain("/mnet/privacy");
    const page = renderPublicPage("/mnet/privacy");
    expect(page).toContain("<!--$-->");
    const seen = flat(page);
    expect(seen).toContain("Mnet privacy policy");
    expect(seen).toContain(`Effective ${MNET_PRIVACY_DATE}. Last updated ${MNET_PRIVACY_DATE}.`);
    expect(seen).toContain("Mnet never receives your Multies password");
    expect(page).toContain(html(createElement(MnetPrivacyPage)));
  });
});

describe("the Mnet privacy policy says what reviewers look for", () => {
  it("names who runs Mnet, how to reach us and the date, without the Multies governing law line", () => {
    expect(words).toContain("Fintex Australia Pty Ltd");
    expect(words).toContain("ABN 60 688 406 108");
    expect(words).toContain("contact@fintex.au");
    expect(MNET_PRIVACY_DATE).toBe("18 December 2026");
    expect(MNET_PRIVACY.dated).toEqual({ effective: "18 December 2026", updated: "18 December 2026" });
    const seen = flat(html(createElement(MnetPrivacyPage)));
    expect(seen).toContain("Effective 18 December 2026. Last updated 18 December 2026.");
    expect(seen).not.toContain("Governed by");
    expect(seen).not.toContain(LEGAL_UPDATED);
  });

  it("has every section a store review asks about", () => {
    expect(MNET_PRIVACY.sections.map((s) => s.id)).toEqual([
      "who", "short", "collect", "not-collected", "people", "screens", "phone", "where", "overseas", "keep", "rights", "invite", "security", "children", "changes",
    ]);
  });

  it("covers what is collected and what is not", () => {
    for (const needle of ["Your Multies account", "Device name and type", "Device keys", "Network addresses", "Online status", "Who used which device", "Sharing choices", "Notices", "Service records"]) expect(section("collect"), needle).toContain(needle);
    expect(section("collect")).toMatch(/Mnet never receives your Multies password/);
    expect(section("collect")).toMatch(/Google and Cloudflare \(called STUN servers\)/);
    expect(section("collect")).toMatch(/Cloudflare's 1\.1\.1\.1/);
    expect(section("not-collected")).toMatch(/do not save or record them/);
    expect(section("not-collected")).toMatch(/stays encrypted, and the service cannot read it/);
    expect(section("not-collected")).toMatch(/no advertising or analytics/);
    expect(section("not-collected")).toMatch(/do not sell or rent personal information/);
    expect(section("not-collected")).toMatch(/receives only whether the check succeeded/);
  });

  it("explains the consent screen viewing and control need on Android and iPhone", () => {
    const screens = section("screens");
    expect(screens).toMatch(/taps Allow for each session/);
    expect(screens).toMatch(/screen capture prompt/);
    expect(screens).toMatch(/notification that names them, with Stop/);
    expect(screens).toMatch(/View only or Allow control/);
    expect(screens).toMatch(/does not read what is on the screen, does not receive accessibility events and does not type text/);
    expect(screens).toMatch(/Mnet is not an accessibility tool for people with disabilities/);
    expect(screens).toMatch(/cannot show an iPhone's own screen to others yet, and nothing can control an iPhone/);
    expect(screens).toMatch(/only be turned on at the device itself/);
    expect(screens).toMatch(/at most 90 days/);
    expect(screens).toMatch(/within 10 minutes/);
    expect(screens).toMatch(/hold in memory only\. It is never saved, shown or sent to us/);
    for (const p of ["VPN", "Screen capture", "Accessibility", "Notifications", "fingerprint, face or screen lock", "Local network access", "Face ID, Touch ID or your passcode"]) expect(section("phone"), p).toContain(p);
  });

  it("says where it is kept, by whom, for how long, and how to get a copy or delete it", () => {
    expect(section("where")).toMatch(/Render, a hosting company, in Singapore/);
    expect(section("where")).toMatch(/Cloudflare's Oceania region/);
    expect(section("where")).toMatch(/so Multies cannot read it/);
    expect(section("overseas")).toMatch(/runs in Singapore/);
    for (const n of ["15 minutes", "180 days", "newest five copies", "90 days, then deleted", "We do not set that time"]) expect(section("keep"), n).toContain(n);
    for (const n of ["Sign out", "Remove a device on the Devices page", "multies.si/delete-account", "Settings, Account, Your data", "Email us for a copy"]) expect(section("rights"), n).toContain(n);
    expect(section("rights")).toMatch(/Office of the Australian Information Commissioner/);
    expect(section("children")).toMatch(/at least 16/);
    expect(section("security")).toMatch(/Notifiable Data Breaches/);
  });

  it("is true before and after the release that adds device permissions", () => {
    const collect = MNET_PRIVACY.sections.find((s) => s.id === "collect")!.body.find((b) => typeof b === "object" && "list" in b) as { list: string[] };
    for (const start of ["Who used which device", "Sharing choices", "Notices"]) {
      const item = collect.list.find((li) => li.startsWith(start));
      expect(item, start).toMatch(/Where device permissions are available/);
    }
    expect(section("people")).toMatch(/say Not available yet/);
    expect(section("rights")).toMatch(/Where device permissions are available, your Multies data export/);
  });

  it("is final and plain: no dashes, no draft words, no stock phrases, unique ids and list items", () => {
    expect(words).not.toMatch(/[\u2013\u2014]/);
    expect(words).not.toMatch(/draft|placeholder|lorem|TODO|TBD|lawyer|legal advice/i);
    expect(findIssues("src/web/pages/legal-mnet-privacy.tsx", MNET_PRIVACY.sections.flatMap((s) => [s.title, ...s.body.map((b) => JSON.stringify(b))]).join("\n"))).toEqual([]);
    expect(new Set(MNET_PRIVACY.sections.map((s) => s.id)).size).toBe(MNET_PRIVACY.sections.length);
    for (const s of MNET_PRIVACY.sections) for (const b of s.body) if (typeof b === "object" && "list" in b) expect(new Set(b.list).size, s.id).toBe(b.list.length);
  });

  it("stays out of the Multies documents, which name providers only by what they do", () => {
    expect(Object.values(LEGAL_DOCS)).not.toContain(MNET_PRIVACY);
    expect(Object.keys(LEGAL_DOCS)).not.toContain(MNET_PRIVACY.slug);
  });
});

describe("links to the Mnet privacy policy", () => {
  it("from the Multies legal pages, with the same words in the prerendered HTML and in the app", () => {
    const app = html(createElement(PrivacyPage));
    const prerendered = html(createElement(LegalPage, { slug: "privacy" }));
    for (const h of [app, prerendered]) {
      expect(h).toContain('href="/mnet/privacy"');
      expect(flat(footer(h))).toContain("See also Privacy, Terms, Acceptable use and the Data processing agreement. For the Mnet app, see the Mnet privacy policy.");
    }
    expect(footer(app)).toBe(footer(prerendered));
    // The Mnet page does not point at itself.
    expect(html(createElement(MnetPrivacyPage))).not.toContain('href="/mnet/privacy"');
  });

  it("leaves the Multies legal pages' own date line as it was, the same in the prerendered HTML and in the app", () => {
    const app = html(createElement(PrivacyPage));
    expect(flat(dateLine(app))).toBe(`Effective ${LEGAL_EFFECTIVE}. Last updated ${LEGAL_UPDATED}. Governed by the laws of New South Wales, Australia.`);
    expect(dateLine(app)).toBe(dateLine(html(createElement(LegalPage, { slug: "privacy" }))));
    expect(app).not.toContain(MNET_PRIVACY_DATE);
  });

  it("from the public add page, beside its Terms and Privacy policy links", () => {
    const h = html(createElement(MnetAddPage), "/mnet/add?c=Code_123456");
    expect(h).toMatch(/<a[^>]*href="\/mnet\/privacy"[^>]*>Mnet privacy policy<\/a>/);
    expect(h).toContain('href="/privacy"');
  });

  it("from the foot of the Devices page, only while the page is there", () => {
    const me = { user: { id: "me", email: "person@example.test", name: "Me Example", emailVerified: true, twoFactor: false, platformAdmin: false }, organization: { id: "ws1", name: "Sample Team", plan: "starter", isDemo: false, role: "member", timezone: "UTC", country: "AU" } } as unknown as Me;
    const client = new QueryClient();
    client.setQueryData(qk.me, me);
    client.setQueryData(qk.config, { mnetDeviceBridge: true, mnetEnroll: true });
    const on = html(createElement(DevicesRoute), "/app/devices", client);
    expect(on).toMatch(/<a href="\/mnet\/privacy" target="_blank" rel="noopener noreferrer"[^>]*>Mnet privacy policy<\/a>/);
    expect(text(on)).toContain("What Mnet keeps about these devices, and for how long: Mnet privacy policy");
    client.setQueryData(qk.config, { mnetDeviceBridge: true });
    expect(html(createElement(DevicesRoute), "/app/devices", client)).not.toContain('href="/mnet/privacy"');
    client.clear();
  });
});
