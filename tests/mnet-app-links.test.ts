/**
 * Mnet for Multies, links into the app (contract Addendum 3, item 12): on Android browsers the Allow page and the add
 * pages open Mnet by an intent:// link that names Mnet's package, so no other app that registers the mnet scheme can
 * catch the code. Other browsers keep the mnet:// link. The words on the pages do not change.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { declineLink, isAndroidBrowser, mnetAddHref, mnetAddLink, mnetHref, returnToMnet } from "@/web/lib/mnet";
import { MnetAddView } from "@/web/pages/mnet-add";
import { AddDeviceBody } from "@/web/pages/app/devices-add";
import { EnrollApproval, EnrollFinished } from "@/web/pages/mnet-authorize";
import { MNET_ANDROID_PACKAGE, MNET_PLAY_URL } from "@/shared/mnet";
import type { MnetLaunchInfo } from "@/web/lib/types";

const CHROME_ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const SAMSUNG_INTERNET = "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36";
const FIREFOX_ANDROID = "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0";
const OTHERS = {
  "Chrome on Windows": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Safari on iPhone": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Firefox on Linux": "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  "Safari on a Mac": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  "no browser": "",
};
const ANDROID = { "Chrome on Android": CHROME_ANDROID, "Samsung Internet": SAMSUNG_INTERNET, "Firefox on Android": FIREFOX_ANDROID };

/** The callback the server builds: URLSearchParams encoding of state, workspace id and code. */
function callback(values: { state: string; workspaceId: string; code: string }) {
  const u = new URL("mnet://multies/callback");
  u.searchParams.set("state", values.state);
  u.searchParams.set("workspaceId", values.workspaceId);
  u.searchParams.set("code", values.code);
  return u.href;
}
/** The parts of an intent:// link, read the way Android reads them. */
function intentParts(href: string) {
  const at = href.indexOf("#Intent;");
  expect(at).toBeGreaterThan(0);
  expect(href.endsWith(";end")).toBe(true);
  const data = href.slice(0, at);
  const extras = Object.fromEntries(href.slice(at + "#Intent;".length, -";end".length).split(";").map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
  expect(data).not.toContain("#");
  const app = new URL(`${extras.scheme}://${data.slice("intent://".length)}`);
  return { data, extras, app };
}

const html = (el: ReactElement) => renderToString(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, el)));
const hrefs = (h: string) => [...h.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const asBrowser = (userAgent: string) => vi.stubGlobal("navigator", { userAgent });

afterEach(() => { vi.unstubAllGlobals(); });

describe("which browsers get the package-bound link", () => {
  it("treats Chrome, Samsung Internet and other Android browsers as Android, and nothing else", () => {
    for (const [name, ua] of Object.entries(ANDROID)) expect(isAndroidBrowser(ua), name).toBe(true);
    for (const [name, ua] of Object.entries(OTHERS)) expect(isAndroidBrowser(ua), name).toBe(false);
  });
});

describe("the Allow page return link", () => {
  const values = { state: "st-AB_9", workspaceId: "org_k3j2abc", code: "Code_ab-CD_12" };

  it("opens only Mnet's package on Android and carries state, workspace and code exactly", () => {
    const href = callback(values);
    for (const [name, ua] of Object.entries(ANDROID)) {
      const link = mnetHref(href, ua);
      expect(link, name).toBe(`intent://multies/callback?state=st-AB_9&workspaceId=org_k3j2abc&code=Code_ab-CD_12#Intent;scheme=mnet;package=${MNET_ANDROID_PACKAGE};end`);
      const { extras, app } = intentParts(link);
      expect(extras).toEqual({ scheme: "mnet", package: MNET_ANDROID_PACKAGE });
      expect(`${app.protocol}//${app.host}${app.pathname}`).toBe("mnet://multies/callback");
      expect(Object.fromEntries(app.searchParams)).toEqual(values);
    }
  });

  it("keeps values that need percent encoding intact through the intent link", () => {
    const awkward = { state: "a+b/c=d&e%f g", workspaceId: "org_x;y#z", code: "c?d=e;end" };
    const href = callback(awkward);
    const link = mnetHref(href, CHROME_ANDROID);
    const { data, extras, app } = intentParts(link);
    expect(data).not.toMatch(/[\s;]/);
    expect(extras).toEqual({ scheme: "mnet", package: MNET_ANDROID_PACKAGE });
    expect(Object.fromEntries(app.searchParams)).toEqual(awkward);
    // The decline link too.
    const declined = intentParts(mnetHref(declineLink("mnet://multies/callback", awkward.state), SAMSUNG_INTERNET)).app;
    expect(Object.fromEntries(declined.searchParams)).toEqual({ state: awkward.state, error: "access_denied" });
  });

  it("keeps the mnet:// link elsewhere and never rewrites the desktop loopback or other addresses", () => {
    const href = callback(values);
    for (const [name, ua] of Object.entries(OTHERS)) expect(mnetHref(href, ua), name).toBe(href);
    for (const url of ["http://127.0.0.1:32145/mnet/callback?state=s&code=c", "https://example.test/?x=1", "mnet://multies/callback?state=s#frag"]) {
      expect(mnetHref(url, CHROME_ANDROID)).toBe(url);
    }
  });

  it("returns to Mnet through the intent link on Android and the plain link elsewhere", () => {
    const href = callback(values);
    const went: string[] = [];
    expect(returnToMnet(href, { assign: (u) => went.push(u), later: () => 0, userAgent: SAMSUNG_INTERNET }, () => {})).toBe(true);
    expect(returnToMnet(href, { assign: (u) => went.push(u), later: () => 0, userAgent: OTHERS["Safari on iPhone"] }, () => {})).toBe(true);
    expect(went).toEqual([mnetHref(href, SAMSUNG_INTERNET), href]);
    expect(went[0].startsWith("intent://multies/callback?")).toBe(true);
    expect(returnToMnet("intent://multies/callback?code=c#Intent;scheme=mnet;end", { assign: (u) => went.push(u), later: () => 0, userAgent: CHROME_ANDROID }, () => {})).toBe(false);
  });

  it("renders the Return to Mnet and Decline links as intent links on Android, with the same words", () => {
    const href = callback(values);
    asBrowser(CHROME_ANDROID);
    const finished = html(createElement(EnrollFinished, { finished: { kind: "allowed", href }, stayed: true }));
    expect(hrefs(finished)).toContain(mnetHref(href, CHROME_ANDROID));
    expect(text(finished)).toContain("Return to Mnet");
    const launch: MnetLaunchInfo = {
      email: "person@example.test", name: "", workspaces: [{ id: "w1", name: "Sample Team" }], truncated: false, capabilities: ["enroll"], deviceName: "Sample phone", inputAuthorized: false,
      request: { deviceKey: "k".repeat(43), state: "s".repeat(43), challenge: "c".repeat(43), platform: "android", redirectUri: "mnet://multies/callback", capability: "enroll", deviceName: "Sample phone" },
    };
    const approval = html(createElement(EnrollApproval, { info: launch }));
    expect(hrefs(approval)).toContain(mnetHref(declineLink("mnet://multies/callback", "s".repeat(43)), CHROME_ANDROID));
    expect(text(approval)).toContain("Decline");
    const none = html(createElement(EnrollApproval, { info: { ...launch, workspaces: [] } }));
    expect(hrefs(none).some((h) => h.startsWith("intent://multies/callback?") && h.includes(`package=${MNET_ANDROID_PACKAGE}`))).toBe(true);
    asBrowser(OTHERS["Chrome on Windows"]);
    expect(hrefs(html(createElement(EnrollFinished, { finished: { kind: "allowed", href }, stayed: true })))).toContain(href);
  });
});

describe("the add pages", () => {
  it("opens Mnet's package on Android with Google Play as the fallback, and the plain link elsewhere", () => {
    for (const [name, ua] of Object.entries(ANDROID)) {
      const link = mnetAddHref("Code_123456", ua);
      const { extras, app } = intentParts(link);
      expect(link.startsWith("intent://multies/add?c=Code_123456#Intent;"), name).toBe(true);
      expect(extras.scheme).toBe("mnet");
      expect(extras.package).toBe(MNET_ANDROID_PACKAGE);
      expect(decodeURIComponent(extras["S.browser_fallback_url"])).toBe(MNET_PLAY_URL);
      expect(extras["S.browser_fallback_url"]).not.toMatch(/[:/?=&;#]/);
      expect(app.searchParams.get("c")).toBe("Code_123456");
    }
    for (const [name, ua] of Object.entries(OTHERS)) expect(mnetAddHref("Code_123456", ua), name).toBe(mnetAddLink("Code_123456"));
  });

  it("renders Open in Mnet on the public page and on the Add a device dialog as an intent link on Android", () => {
    asBrowser(SAMSUNG_INTERNET);
    const page = html(createElement(MnetAddView, { code: "Code_123456" }));
    expect(hrefs(page)).toContain(mnetAddHref("Code_123456", SAMSUNG_INTERNET));
    expect(hrefs(page)).not.toContain("mnet://multies/add?c=Code_123456");
    expect(text(page)).toContain("Open in Mnet");
    expect(hrefs(page)).toContain(MNET_PLAY_URL);
    const dialog = html(createElement(AddDeviceBody, { status: "ready", code: { url: "https://multies.example/mnet/add?c=Code_123456", code: "Code_123456", expiresAt: Date.now() + 300_000 }, now: Date.now(), onNewCode: () => {} }));
    expect(hrefs(dialog)).toContain(mnetAddHref("Code_123456", SAMSUNG_INTERNET));
    expect(text(dialog)).toContain("Using this phone? Open in Mnet");
    asBrowser(OTHERS["Safari on iPhone"]);
    const iphone = html(createElement(MnetAddView, { code: "Code_123456" }));
    expect(hrefs(iphone)).toContain("mnet://multies/add?c=Code_123456");
    // Google Play has nothing for an iPhone.
    expect(hrefs(iphone)).not.toContain(MNET_PLAY_URL);
    expect(text(iphone)).toContain("Mnet for iPhone is in testing");
    expect(hrefs(html(createElement(MnetAddView, { code: null })))).not.toContain(MNET_PLAY_URL);
  });
});
