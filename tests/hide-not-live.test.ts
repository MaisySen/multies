import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PLANS } from "@/shared/plans";
import { makeTestApp, Client } from "./helpers";
import { resetStatusCache } from "@/server/services/status";

/** Round 17 + Production Hygiene: nothing that isn't live is promised to customers, and operator notes stay with operators. */
describe("only what is live is shown", () => {
  const src = (p: string) => readFileSync(p, "utf8");

  it("plans don't promise mail apps or imports that aren't switched on", () => {
    const features = Object.values(PLANS).flatMap((p) => (p as { features?: string[] }).features ?? []);
    expect(features.join(" ")).not.toMatch(/IMAP|SMTP|import/i);
    expect(src("src/web/pages/landing.tsx")).not.toMatch(/over IMAP/);
  });

  it("Stripe test mode and test cards are for platform admins only", () => {
    const billing = src("src/web/pages/app/billing.tsx");
    expect(billing).toMatch(/paidFlow && b\.testMode && platformAdmin/);
    expect(billing).not.toMatch(/operator adds Stripe keys/);
    expect(billing).not.toMatch(/Operator: set/);
  });

  it("no operator instructions, env var names, or vendor leaks in customer UI", () => {
    expect(src("src/web/pages/app/mail-apps.tsx")).not.toMatch(/Whoever runs this Multies|Operator:|STALWART_|Coming soon|browser on any device for now/);
    expect(src("src/web/pages/app/work/forms.tsx")).not.toMatch(/Turnstile keys/);
    expect(src("src/web/pages/app/security.tsx")).not.toMatch(/Managed by Auth0|in Auth0|Auth0 protects/);
    expect(src("src/web/pages/app/apps-settings.tsx")).not.toMatch(/Show coming soon/);
    expect(src("src/web/components/upgrade-gate.tsx")).not.toMatch(/Upgrade in Billing/);
    expect(src("src/server/services/billing/index.ts").replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/npm run stripe:setup/);
  });

  it("the nav group everyone sees is Settings (P1 layout, was Workspace), not Admin", () => {
    expect(src("src/web/layouts/app.tsx")).toMatch(/admin: "Settings"/);
  });

  it("live production defaults omit internal config/org fields, env-var hints, and disabled components", async () => {
    resetStatusCache();
    const ctx = await makeTestApp();

    const anonCfg = await (await ctx.app.request("/api/config")).json() as Record<string, unknown>;
    expect(anonCfg.outboundDriver).toBeUndefined();
    expect(anonCfg.outboundEnabled).toBeUndefined();
    expect(anonCfg.mailApps).toBeUndefined();

    const c = new Client(ctx.app);
    await c.signup("prod-hygiene@acme.test", "Ada Lovelace", "Acme Co");

    const signedCfg = (await c.get("/api/config")).body as Record<string, unknown>;
    expect(signedCfg.outboundDriver).toBeUndefined();
    expect(signedCfg.mailApps).toBe(false);
    expect(signedCfg.outboundEnabled).toBe(false);
    expect(signedCfg.pushServer).toBe(false);
    expect(signedCfg.socialTestNetwork).toBeUndefined();
    expect(signedCfg.mnetDeviceBridge).toBeUndefined();

    const mailAccess = (await c.get("/api/mail-access")).body as Record<string, unknown>;
    expect(mailAccess.enabled).toBe(false);
    expect(mailAccess.missing).toBeUndefined();

    const status = (await c.get("/api/status")).body as { components: { id: string }[] };
    expect(status.components.map((x) => x.id)).not.toContain("mail_apps");

    const orgRes = (await c.get("/api/org")).body as { organization: Record<string, unknown> };
    for (const secretKey of ["compNote", "compPlan", "compUntil", "stripeCustomerId", "stripeSubscriptionId", "suspendedReason", "sendCapDaily", "meetingMinutesCap", "usageAlerts", "legacyStorageMb"]) {
      expect(orgRes.organization[secretKey]).toBeUndefined();
    }

    const appCfg = await ctx.app.request("/api/v1/app-config", {
      method: "PUT",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify({ key: "x", value: "y" }),
    });
    expect(appCfg.status).toBe(401);
    const appCfgText = await appCfg.text();
    expect(appCfgText).not.toContain("APP_CONFIG_TOKEN");

    expect((await c.get("/api/social/test-network")).status).toBe(404);

    const specRes = await ctx.app.request("/api/v1/openapi.json");
    expect(specRes.status).toBe(200);
    const specText = await specRes.text();
    for (const leaked of ["Haajir", "email-worker/", "MULTIES_ROUTES", "LiveKit", "R21:", "Round 21:", "R28:", "R47:", "R84:"]) {
      expect(specText).not.toContain(leaked);
    }
  });
});
