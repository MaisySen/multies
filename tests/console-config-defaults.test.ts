/**
 * OPS1 live parity: verifies production OPERATOR_SSO_METHODS default for https://multies.si and
 * /admin / /app/admin -> /console 302 redirects in Worker mode.
 */
import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("cloudflare:sockets", () => ({ connect: () => { throw new Error("stub"); } }));
import { loadConfig } from "@/server/config";
import worker from "@/entry/worker";

describe("Production SSO default and /admin -> /console redirects", () => {
  it("defaults OPERATOR_SSO_METHODS to ['auth0'] only when APP_URL is https://multies.si", () => {
    const prod = loadConfig({
      APP_MODE: "production",
      APP_URL: "https://multies.si",
      APP_SECRET: "s".repeat(48),
      OPERATOR_REQUIRE_2FA: "on",
    });
    expect(prod.operator.ssoMethods).toEqual(["auth0"]);

    const custom = loadConfig({
      APP_MODE: "production",
      APP_URL: "https://multies.si",
      APP_SECRET: "s".repeat(48),
      OPERATOR_SSO_METHODS: "none",
    });
    expect(custom.operator.ssoMethods).toEqual(["none"]);

    const staging = loadConfig({
      APP_MODE: "production",
      APP_URL: "https://staging.multies.si",
      APP_SECRET: "s".repeat(48),
    });
    expect(staging.operator.ssoMethods).toEqual([]);
  });

  it("redirects legacy /admin and /app/admin routes to /console while keeping query params", async () => {
    const cases: [string, string][] = [
      ["/admin?foo=1", "/console?foo=1"],
      ["/app/admin/?tab=users", "/console?tab=users"],
      ["/admin/reports", "/console/moderation"],
      ["/app/admin/reports?status=open", "/console/moderation?status=open"],
    ];
    for (const [from, to] of cases) {
      const res = await worker.fetch(new Request(`https://multies.si${from}`, { method: "GET" }), {
        DB: {} as never,
        ASSETS: { fetch: async () => new Response("not found", { status: 404 }) } as never,
      }, { waitUntil: () => undefined } as never);
      expect(res.status, from).toBe(302);
      expect(res.headers.get("location")).toBe(to);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });
});
