import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("cloudflare:sockets", () => ({ connect: () => { throw new Error("stub"); } }));
import { makeTestApp } from "./helpers";
import { API_CSP } from "@/server/lib/security-headers";
import { DATABASE_LABELS, healthView, resetWriteBudgetCache, writeBudget } from "@/server/services/write-budget";
import worker from "@/entry/worker";
import { ownsSidebar } from "@/web/lib/layout-prefs";
import { pageWidth } from "@/web/lib/page-width";
import { captureError, scheduleSentry } from "@/web/lib/sentry";

describe("Wave D verification (MPLAT-81, 34, 40, 42, 53, 63, 104)", () => {
  afterEach(() => {
    resetWriteBudgetCache();
    vi.useRealTimers();
  });

  it("MPLAT-81: scheduleSentry waits past initial paint settle before booting unless an early error arrives", async () => {
    vi.useFakeTimers();
    const rafs: FrameRequestCallback[] = [];
    const mockWin = {
      document: { readyState: "complete" },
      navigator: {},
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      requestIdleCallback: (cb: () => void) => { cb(); return 1; },
      requestAnimationFrame: (cb: FrameRequestCallback) => { rafs.push(cb); return rafs.length; },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    } as unknown as Window & typeof globalThis;

    const getConfig = vi.fn(async () => null);
    scheduleSentry(mockWin, getConfig);
    expect(getConfig).not.toHaveBeenCalled();

    // Flush the two animation frames; config wait still holds for 2500 ms.
    rafs.shift()?.(16);
    rafs.shift()?.(32);
    expect(getConfig).not.toHaveBeenCalled();

    // Firing an early error wakes Sentry immediately before the 2500 ms timer.
    captureError(new Error("early boot failure"));
    await vi.waitFor(() => expect(getConfig).toHaveBeenCalledTimes(1));
  });

  it("MPLAT-53: writeBudget enforces per-environment selfDaily separately from the account budget", async () => {
    const fakeFetch = vi.fn(async () => new Response(JSON.stringify({
      data: {
        viewer: {
          accounts: [{
            d1AnalyticsAdaptiveGroups: [
              { sum: { rowsWritten: 20_000, rowsRead: 1000 }, dimensions: { databaseId: "e467919b-f7d8-4961-86b9-9cd861708efc" } },
              { sum: { rowsWritten: 80_000, rowsRead: 1000 }, dimensions: { databaseId: "72494627-4880-4fb9-9586-e2175f16e8d3" } },
              { sum: { rowsWritten: 15_000, rowsRead: 500 }, dimensions: { databaseId: "08d976da-d092-4982-a49b-b5e79b9e1f0d" } },
            ],
          }],
        },
      },
    }), { status: 200 }));
    const { deps } = await makeTestApp({
      CF_ANALYTICS_TOKEN: "tok",
      CF_ACCOUNT_ID: "acct_1",
      D1_DAILY_WRITE_BUDGET: "1666666",
      WRITE_BUDGET_WARN_PCT: "50",
      WRITE_BUDGET_SHED_PCT: "60",
      WRITE_BUDGET_SELF_DB_IDS: "72494627-4880-4fb9-9586-e2175f16e8d3,08d976da-d092-4982-a49b-b5e79b9e1f0d,9df45db2-9c1b-409e-bc15-454035e1b30d",
      WRITE_BUDGET_SELF_DAILY: "150000",
    }, { fetch: fakeFetch as unknown as typeof fetch });
    deps.now = () => new Date("2026-11-30T01:00:00Z");
    const reading = await writeBudget(deps, { fresh: true });
    expect(reading.rowsWritten).toBe(115_000);
    expect(reading.selfRowsWritten).toBe(95_000);
    expect(reading.selfBudget).toBe(150_000);
    expect(reading.level).toBe("shed");

    const hv = healthView(reading, deps.config.writeBudget, new Date("2026-11-30T01:00:00Z"));
    expect(hv).toMatchObject({ today: 115_000, selfToday: 95_000, selfBudget: 150_000, byEnvironment: { production: 20_000, staging: 95_000 } });
    expect(Object.keys(DATABASE_LABELS).length).toBe(6);

    // MPLAT-53 + Worker 128-binding cap: staging auto-derives self DB IDs via SENTRY_ENVIRONMENT without WRITE_BUDGET_SELF_DB_IDS.
    resetWriteBudgetCache();
    const derived = await makeTestApp({
      CF_ANALYTICS_TOKEN: "tok",
      CF_ACCOUNT_ID: "acct_1",
      D1_DAILY_WRITE_BUDGET: "1666666",
      WRITE_BUDGET_WARN_PCT: "50",
      WRITE_BUDGET_SHED_PCT: "60",
      WRITE_BUDGET_SELF_DAILY: "150000",
      SENTRY_ENVIRONMENT: "staging",
    }, { fetch: fakeFetch as unknown as typeof fetch });
    derived.deps.now = () => new Date("2026-11-30T01:00:00Z");
    const derivedReading = await writeBudget(derived.deps, { fresh: true });
    expect(derivedReading.selfRowsWritten).toBe(95_000);
    expect(derivedReading.selfBudget).toBe(150_000);
    expect(derivedReading.level).toBe("shed");

    const wrangler = readFileSync(join(__dirname, "..", "wrangler.toml"), "utf8");
    expect(wrangler).toContain('WRITE_BUDGET_SELF_DAILY = "150000"');
    expect(wrangler).toContain('WRITE_BUDGET_WARN_PCT = "50"');
    expect(wrangler).toContain('WRITE_BUDGET_SHED_PCT = "60"');
    const stgVars = wrangler.slice(wrangler.indexOf("[env.staging.vars]"), wrangler.indexOf("[[env.staging.kv_namespaces]]"));
    expect(stgVars.split(/\r?\n/).filter((l) => /^[A-Z0-9_]+\s*=/.test(l)).length).toBeLessThanOrEqual(90);
    expect(stgVars).not.toMatch(/^VIDEO_REC_VID2\s*=/m);
    expect(stgVars).toMatch(/^FEATURES = "[^"]*VIDEO_REC_VID2/m);
  });

  it("MPLAT-42: non-HTML static assets use strict API_CSP without unsafe-inline, excluding /brand/", async () => {
    const res = await worker.fetch(
      new Request("https://multies.si/favicon.svg"),
      {
        ASSETS: {
          fetch: async () => new Response("<svg/>", { status: 200, headers: { "content-type": "image/svg+xml" } }),
        },
      } as unknown as Parameters<typeof worker.fetch>[1],
      { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as Parameters<typeof worker.fetch>[2],
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(API_CSP);
    expect(res.headers.get("content-security-policy")).not.toContain("unsafe-inline");

    const brandRes = await worker.fetch(
      new Request("https://multies.si/brand/google-g.svg"),
      {
        ASSETS: {
          fetch: async () => new Response("<svg/>", { status: 200, headers: { "content-type": "image/svg+xml" } }),
        },
      } as unknown as Parameters<typeof worker.fetch>[1],
      { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as Parameters<typeof worker.fetch>[2],
    );
    expect(brandRes.status).toBe(200);
    expect(brandRes.headers.get("content-security-policy")).not.toBe(API_CSP);

    const swRes = await worker.fetch(
      new Request("https://multies.si/sw.js"),
      {
        ASSETS: {
          fetch: async () => new Response("// sw", { status: 200, headers: { "content-type": "application/javascript" } }),
        },
      } as unknown as Parameters<typeof worker.fetch>[1],
      { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as Parameters<typeof worker.fetch>[2],
    );
    expect(swRes.status).toBe(200);
    expect(swRes.headers.get("content-security-policy")).not.toBe(API_CSP);

    const buildWorkerSrc = readFileSync(join(__dirname, "..", "scripts/build-worker.ts"), "utf8");
    expect(buildWorkerSrc).toContain('"/favicon.svg"');
    expect(buildWorkerSrc).toContain('"/site.webmanifest"');
    expect(buildWorkerSrc).toContain('"/sitemap.xml"');
    expect(buildWorkerSrc).toContain("content-security-policy: ${API_CSP}");
  });

  it("MPLAT-34, MPLAT-40, MPLAT-63: boot bundle deferrals, unified Settings shell, wider Settings column, and inbound auto-MX note", () => {
    const root = join(__dirname, "..");
    const appSrc = readFileSync(join(root, "src/web/layouts/app.tsx"), "utf8");
    const myWorkSrc = readFileSync(join(root, "src/web/pages/app/my-work.tsx"), "utf8");
    const pillSrc = readFileSync(join(root, "src/web/components/update-pill.tsx"), "utf8");
    const settingsSrc = readFileSync(join(root, "src/web/pages/app/settings.tsx"), "utf8");
    const workerSrc = readFileSync(join(root, "src/entry/worker.ts"), "utf8");

    expect(appSrc).toContain('import("@/web/components/shortcuts-sheet")');
    expect(appSrc).toContain('import("@/web/components/timer-chip")');
    expect(appSrc).toContain("if (hostsReady) return prefetchWhenIdle()");
    expect(myWorkSrc).not.toContain('from "sonner"');
    expect(pillSrc).not.toContain('from "sonner"');
    expect(workerSrc).not.toContain('originHintsFor(envVar(env, "SENTRY_DSN_WEB"))');

    expect(ownsSidebar("/app/settings")).toBe(false);
    expect(pageWidth("/app/settings")).toBe("wide");
    expect(settingsSrc).toContain("inbound-auto-mx-note");
  });
});
