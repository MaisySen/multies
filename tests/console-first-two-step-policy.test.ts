import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as OTPAuth from "otpauth";
import { sessions, twoFactors, users } from "@/server/db/schema";
import { Client, makeTestApp } from "./helpers";
import { signUpAs, tagSyntheticFederationProof } from "./console-kit";

const ON = { OPERATOR_REQUIRE_2FA: "on" };
const enable = (c: Client) => c.post("/api/auth/two-factor/enable", { password: "a-strong-password" });
const code = (r: Awaited<ReturnType<typeof enable>>) => (OTPAuth.URI.parse(r.body.totpURI) as OTPAuth.TOTP).generate();

async function signInSessionId(c: Client): Promise<string> {
  const out = await c.get("/api/auth/get-session");
  expect(out.status).toBe(200);
  expect(typeof out.body.session?.id).toBe("string");
  return out.body.session.id;
}

describe("protected first two-step setup policy", () => {
  it("does not open an enrollment for a protected password-only account even if email was listed in the SSO setting", async () => {
    const ctx = await makeTestApp({ ...ON, OPERATOR_SSO_METHODS: "email" });
    const who = await signUpAs(ctx, "policy-owner@example.test", "admin");
    const r = await enable(who.c);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("SECOND_FACTOR_REQUIRED");
    expect(await ctx.db.select({ id: twoFactors.id }).from(twoFactors).where(eq(twoFactors.userId, who.id)).get()).toBeUndefined();
  });

  it("does not open enrollment on a bootstrap-listed account before it has a verified sign-in", async () => {
    const email = "policy-bootstrap@example.test";
    const ctx = await makeTestApp({ ...ON, PLATFORM_ADMIN_EMAILS: email });
    const who = await signUpAs(ctx, email, null);
    expect((await who.c.get("/api/console/me")).status).toBe(403);
    expect((await ctx.db.select({ role: users.role }).from(users).where(eq(users.id, who.id)).get())?.role).not.toBe("admin");
    expect((await enable(who.c)).status).toBe(403);
    expect(await ctx.db.select({ id: twoFactors.id }).from(twoFactors).where(eq(twoFactors.userId, who.id)).get()).toBeUndefined();
  });

  it("keeps ordinary enrollment and later 2FA-authorized console use working; does not let protected owners remove their last factor", async () => {
    const ctx = await makeTestApp(ON);
    const email = "policy-promote@example.test";
    const who = await signUpAs(ctx, email, null);
    const r = await enable(who.c);
    expect(r.status).toBe(200);
    expect((await who.c.post("/api/auth/two-factor/verify-totp", { code: code(r) })).status).toBe(200);
    // Fixture promotion represents completing two-step before a separately authorized grant.
    await ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, who.id));
    const next = new Client(ctx.app);
    expect((await next.login(email)).body).toMatchObject({ twoFactorRedirect: true });
    expect((await next.post("/api/auth/two-factor/verify-totp", { code: code(r) })).status).toBe(200);
    expect((await next.get("/api/console/me")).status).toBe(200);
    expect((await next.post("/api/auth/two-factor/disable", { password: "a-strong-password" })).status).toBe(403);
    expect((await next.get("/api/console/me")).status).toBe(200);
    expect((await ctx.db.select({ enabled: users.twoFactorEnabled }).from(users).where(eq(users.id, who.id)).get())?.enabled).toBe(true);
  });

  it("allows setup from a freshly authenticated approved federated session; a stale one cannot start it", async () => {
    const ctx = await makeTestApp({ ...ON, OPERATOR_SSO_METHODS: "auth0" });
    const who = await signUpAs(ctx, "policy-sso@example.test", "admin");
    const id = await signInSessionId(who.c);
    // A provider label alone is not enough, even if the deployment has enabled the integration.
    await ctx.db.update(sessions).set({ loginMethod: "auth0" }).where(eq(sessions.id, id));
    expect((await enable(who.c)).status).toBe(403);
    await tagSyntheticFederationProof(ctx, who.c);
    await ctx.db.update(sessions).set({ createdAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(sessions.id, id));
    expect((await enable(who.c)).status).toBe(403);
    await ctx.db.update(sessions).set({ createdAt: new Date() }).where(eq(sessions.id, id));
    const r = await enable(who.c);
    expect(r.status).toBe(200);
    expect((await who.c.post("/api/auth/two-factor/verify-totp", { code: code(r) })).status).toBe(200);
    expect((await who.c.get("/api/console/me")).status).toBe(200);
  });
});
