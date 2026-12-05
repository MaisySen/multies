import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("cloudflare:sockets", () => ({ connect: () => { throw new Error("stub"); } }));
import { makeTestApp, Client } from "./helpers";
import { verifySessionCookieToken } from "@/server/lib/crypto";
import { issueChallenge, requireShield } from "@/server/services/spam-shield";
import { fetchCsv } from "@/server/services/suite/dash-r91-sources";
import { emitEvent } from "@/server/services/developer/webhooks";
import { StaticResolver } from "@/server/services/dns/resolver";
import { inspectDomainDnsSetup } from "@/server/services/dns/domain-connect";
import { webhookDeliveries } from "@/server/db/schema";
import { ALL_SCOPES } from "@/server/lib/api-scopes";
import worker from "@/entry/worker";

async function signBetterAuthCookie(token: string, secret: string, prefix = "mymail.session_token"): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  const sigB64 = Buffer.from(sig).toString("base64");
  return `${prefix}=${encodeURIComponent(`${token}.${sigB64}`)}`;
}

describe("Security hardening audit (Workstreams 1.2 & 1.3)", () => {
  it("verifies Better Auth HMAC session cookies and refuses forged cookie rate-limit buckets", async () => {
    const secret = "s".repeat(40);
    const validCookie = await signBetterAuthCookie("tok_valid_123456789012345", secret);
    const forgedCookie = `mymail.session_token=${encodeURIComponent("tok_valid_123456789012345.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")}`;

    expect(await verifySessionCookieToken(validCookie, secret)).toBe("tok_valid_12345678901234");
    expect(await verifySessionCookieToken(forgedCookie, secret)).toBeNull();
    expect(await verifySessionCookieToken("mymail.session_token=not_signed", secret)).toBeNull();

    // App limiter with forged cookies should key on c.var.ip rather than the attacker-supplied cookie string
    const hits = new Map<string, number>();
    const fakeAppLimiter = {
      limit: async ({ key }: { key: string }) => {
        hits.set(key, (hits.get(key) ?? 0) + 1);
        return { success: true };
      },
    };
    const ctx = await makeTestApp({ APP_SECRET: secret });
    ctx.deps.rateLimiters = { app: fakeAppLimiter };

    await ctx.app.request("/api/domains", {
      method: "POST",
      headers: { host: "localhost", "cf-connecting-ip": "203.0.113.5", cookie: "mymail.session_token=spoof-A", "content-type": "application/json" },
      body: JSON.stringify({ name: "a.example" }),
    });
    await ctx.app.request("/api/domains", {
      method: "POST",
      headers: { host: "localhost", "cf-connecting-ip": "203.0.113.5", cookie: "mymail.session_token=spoof-B", "content-type": "application/json" },
      body: JSON.stringify({ name: "b.example" }),
    });
    await ctx.app.request("/api/domains", {
      method: "POST",
      headers: { host: "localhost", "cf-connecting-ip": "203.0.113.5", cookie: validCookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "c.example" }),
    });

    expect(hits.get("app:203.0.113.5")).toBe(2);
    expect(hits.get("app:tok_valid_12345678901234")).toBe(1);
  });

  it("rejects bad spam-shield signatures cleanly via safeEqual", async () => {
    const ctx = await makeTestApp({ SHIELD_DIFFICULTY: "0" });
    const challenge = await issueChallenge(ctx.deps, "contact");
    ctx.deps.now = () => new Date(challenge.issuedAt + 5_000);
    await expect(requireShield(ctx.deps, "contact", { challenge: { ...challenge, sig: "0".repeat(challenge.sig.length) }, nonce: 0, hp: "" })).rejects.toMatchObject({
      status: 422,
      code: "spam_check_failed",
    });
  });

  it("rate limits public campaign signups and suppresses duplicate pending confirmation sends within cooldown", async () => {
    const ctx = await makeTestApp({
      TOOLS_ENABLED: "true",
      TOOLS_FEATURES: "all",
      DOC_ENGINE_URL: "https://engine.test",
      DOC_ENGINE_KEY_ID: "stg-1",
      DOC_ENGINE_KEY: "k".repeat(40),
      TOOLS_TOKEN_KEY: "t".repeat(40),
      CAMPAIGN_SEND_ALLOW: "*",
      SHIELD_DIFFICULTY: "0",
    });
    const c = new Client(ctx.app);
    await c.signup("camp@acme.io", "Camp Owner");
    const listRes = await c.post("/api/tools/campaigns/lists", { name: "Updates", doubleOptIn: true, signupOn: true });
    expect(listRes.status).toBe(201);
    const key = listRes.body.signupKey as string;
    expect(key).toBeTruthy();

    // First POST creates pending member (created_at === updated_at)
    const r1 = await ctx.app.request(`/api/campaign-public/s/${key}`, {
      method: "POST",
      headers: { host: "localhost", "cf-connecting-ip": "198.51.100.7", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "reader@example.org", name: "Reader", consent: "1" }).toString(),
    });
    expect(r1.status).toBe(200);
    const { sql } = await import("drizzle-orm");
    const row1 = await ctx.db.get<{ confirm_token: string; created_at: number; updated_at: number }>(
      sql`select confirm_token, created_at, updated_at from audience_members where email = 'reader@example.org'`,
    );
    expect(row1?.confirm_token).toBeTruthy();

    // Second POST refreshes the confirmation token (expected by double-opt-in resend)
    const r2 = await ctx.app.request(`/api/campaign-public/s/${key}`, {
      method: "POST",
      headers: { host: "localhost", "cf-connecting-ip": "198.51.100.7", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "reader@example.org", name: "Reader", consent: "1" }).toString(),
    });
    expect(r2.status).toBe(200);
    const row2 = await ctx.db.get<{ confirm_token: string; created_at: number; updated_at: number }>(
      sql`select confirm_token, created_at, updated_at from audience_members where email = 'reader@example.org'`,
    );
    expect(row2?.confirm_token).toBeTruthy();
    expect(row2?.confirm_token).not.toBe(row1?.confirm_token);
    expect(row2!.updated_at).toBeGreaterThan(row2!.created_at);

    // Third+ rapid POST within cooldown is suppressed without rotating token or resending
    const r3 = await ctx.app.request(`/api/campaign-public/s/${key}`, {
      method: "POST",
      headers: { host: "localhost", "cf-connecting-ip": "198.51.100.7", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "reader@example.org", name: "Reader", consent: "1" }).toString(),
    });
    expect(r3.status).toBe(200);
    const row3 = await ctx.db.get<{ confirm_token: string; created_at: number; updated_at: number }>(
      sql`select confirm_token, created_at, updated_at from audience_members where email = 'reader@example.org'`,
    );
    expect(row3?.confirm_token).toBe(row2?.confirm_token);
    expect(row3?.updated_at).toBe(row2?.updated_at);

    // Burst past 20/min triggers 429
    let got429 = false;
    for (let i = 0; i < 25; i++) {
      const r = await ctx.app.request(`/api/campaign-public/s/${key}`, {
        method: "POST",
        headers: { host: "localhost", "cf-connecting-ip": "198.51.100.8", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: `u${i}@example.org`, consent: "1" }).toString(),
      });
      if (r.status === 429) { got429 = true; break; }
    }
    expect(got429).toBe(true);
  });

  it("blocks DNS-rebinding SSRF via DoH checks across fetchCsv, webhooks, and domain-connect", async () => {
    const privateDohFetch: typeof fetch = async (input) => {
      const u = typeof input === "string" ? input : input.toString();
      if (u.startsWith("https://cloudflare-dns.com/dns-query")) {
        return new Response(JSON.stringify({ Answer: [{ type: 1, data: "169.254.169.254" }] }), {
          status: 200,
          headers: { "content-type": "application/dns-json" },
        });
      }
      throw new Error("Should never connect to private resolved IP!");
    };

    const ctx = await makeTestApp({ APP_MODE: "production" }, { fetch: privateDohFetch });
    const owner = new Client(ctx.app);
    await owner.signup("ssrf@acme.io", "SSRF Owner");
    const orgId = (await owner.get("/api/account/me")).body.organization.id as string;

    // 1. fetchCsv blocks DNS answer resolving to metadata IP
    await expect(fetchCsv(ctx.deps, "https://rebind.attacker.com/data.csv")).rejects.toMatchObject({ status: 422 });

    // 2. webhook delivery blocks DNS answer resolving to metadata IP without opening socket
    await owner.post("/api/developer/webhooks", { url: "https://rebind.attacker.com/hook", events: ["*"] });
    await emitEvent(ctx.deps, orgId, "message.sent", { test: true });
    const delivs = await ctx.db.select().from(webhookDeliveries);
    expect(delivs.length).toBeGreaterThan(0);
    expect(delivs[0]!.lastError).toMatch(/Could not connect/);

    // 3. Domain Connect does not hit private DoH target
    Object.assign((ctx.dns as StaticResolver).records, {
      ns: { "rebind.com": ["ns1.rebind.com"] },
      txt: { "_domainconnect.rebind.com": ["dc.rebind.com"] },
    });
    const dcInfo = await inspectDomainDnsSetup(ctx.deps, { id: "dom_1", name: "rebind.com" } as never);
    expect(dcInfo.domainConnect.detected).toBe(false);
  });

  it("scrubs internal ticket IDs from OpenAPI and gates /_spec/* and anonymous /route-chunks.json in worker.fetch", async () => {
    const ctx = await makeTestApp();
    const specRes = await ctx.app.request("/api/v1/openapi.json", { headers: { host: "localhost" } });
    expect(specRes.status).toBe(200);
    const specText = await specRes.text();
    for (const marker of ["MB-8", "MB-9", "AIS1", "MPLAT-", "R31:"]) {
      expect(specText).not.toContain(marker);
    }
    for (const scope of ALL_SCOPES) {
      expect(specText).toContain(scope);
    }

    const secret = "w".repeat(40);
    const mockEnv = {
      APP_SECRET: secret,
      ASSETS: {
        fetch: async (req: Request) => {
          const p = new URL(req.url).pathname;
          if (p === "/route-chunks.json") {
            return new Response(JSON.stringify({ "/app": ["assets/app.js"] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response("not found", { status: 404 });
        },
      },
    } as unknown as Parameters<typeof worker.fetch>[1];
    const mockCtx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as Parameters<typeof worker.fetch>[2];

    const specDirect = await worker.fetch(new Request("https://multies.si/_spec/openapi-v1.json"), mockEnv, mockCtx);
    expect(specDirect.status).toBe(404);

    const chunksAnon = await worker.fetch(new Request("https://multies.si/route-chunks.json"), mockEnv, mockCtx);
    expect(chunksAnon.status).toBe(404);

    const chunksForged = await worker.fetch(
      new Request("https://multies.si/route-chunks.json", { headers: { cookie: "mymail.session_token=forged.bad" } }),
      mockEnv,
      mockCtx,
    );
    expect(chunksForged.status).toBe(404);

    const validCookie = await signBetterAuthCookie("sess_worker_ok_123456", secret, "__Secure-mymail.session_token");
    const chunksAuthed = await worker.fetch(
      new Request("https://multies.si/route-chunks.json", { headers: { cookie: validCookie } }),
      mockEnv,
      mockCtx,
    );
    expect(chunksAuthed.status).toBe(200);
    expect(chunksAuthed.headers.get("cache-control")).toBe("private, no-store");

    // Production uses __Host-mymail.session_token; ensure it takes precedence over forged plain cookies
    const hostCookie = await signBetterAuthCookie("sess_host_prod_1234567", secret, "__Host-mymail.session_token");
    expect(await verifySessionCookieToken(`mymail.session_token=forged.sig; ${hostCookie}`, secret)).toBe("sess_host_prod_1234567");
    const chunksHostAuthed = await worker.fetch(
      new Request("https://multies.si/route-chunks.json", { headers: { cookie: `mymail.session_token=forged.sig; ${hostCookie}` } }),
      mockEnv,
      mockCtx,
    );
    expect(chunksHostAuthed.status).toBe(200);

    // Real Better Auth signup cookie verification
    const realClient = new Client(ctx.app);
    await realClient.signup("rc@acme.io", "Route Chunks");
    expect(await verifySessionCookieToken(realClient.cookie, "t".repeat(40))).toBeTruthy();
  });
});
