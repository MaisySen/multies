/**
 * OPS1 live security parity: owner recovery readiness (/api/console/operators/recovery-readiness),
 * atomic last_owner protection, and strict Auth0 interactive MFA JWT verification.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { eq } from "drizzle-orm";
import * as OTPAuth from "otpauth";
import { Client, makeTestApp } from "./helpers";
import { signUpAs } from "./console-kit";
import { setJwksForTests, verifyOperatorIdpMfaToken } from "@/server/auth/tokens";
import { operatorAccessAudit, sessions, users } from "@/server/db/schema";

describe("Console owner recovery readiness & Auth0 MFA token checks", () => {
  const DOMAIN = "recovery-idp.us.auth0.com";
  let privateKey: CryptoKey;

  beforeAll(async () => {
    const kp = await generateKeyPair("RS256", { extractable: true });
    privateKey = kp.privateKey as CryptoKey;
    const jwk: JWK = { ...(await exportJWK(kp.publicKey)), kid: "mfa1", alg: "RS256", use: "sig" };
    setJwksForTests(DOMAIN, createLocalJWKSet({ keys: [jwk] }) as never);
  });

  it("reports owner recovery readiness only when 2FA is required and >=2 verified owners have fresh sessions", async () => {
    const ctx = await makeTestApp({ OPERATOR_REQUIRE_2FA: "on" });
    const pre1 = await signUpAs(ctx, "owner1@ops.test", null);
    const r1 = await pre1.c.post("/api/auth/two-factor/enable", { password: "a-strong-password" });
    expect(r1.status).toBe(200);
    const t1 = OTPAuth.URI.parse(r1.body.totpURI) as OTPAuth.TOTP;
    expect((await pre1.c.post("/api/auth/two-factor/verify-totp", { code: t1.generate() })).status).toBe(200);
    await ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, pre1.id));
    const c1 = new Client(ctx.app);
    await c1.login("owner1@ops.test");
    expect((await c1.post("/api/auth/two-factor/verify-totp", { code: t1.generate() })).status).toBe(200);
    const o1 = { id: pre1.id, c: c1 };

    const oneOwner = await o1.c.get("/api/console/operators/recovery-readiness");
    expect(oneOwner.status).toBe(200);
    expect(oneOwner.body).toMatchObject({ ready: false, verifiedOwners: 1, mfaRequired: true });

    const pre2 = await signUpAs(ctx, "owner2@ops.test", null);
    const r2 = await pre2.c.post("/api/auth/two-factor/enable", { password: "a-strong-password" });
    expect(r2.status).toBe(200);
    const t2 = OTPAuth.URI.parse(r2.body.totpURI) as OTPAuth.TOTP;
    expect((await pre2.c.post("/api/auth/two-factor/verify-totp", { code: t2.generate() })).status).toBe(200);
    await ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, pre2.id));
    const c2 = new Client(ctx.app);
    await c2.login("owner2@ops.test");
    expect((await c2.post("/api/auth/two-factor/verify-totp", { code: t2.generate() })).status).toBe(200);
    const o2 = { id: pre2.id, c: c2 };

    const twoOwners = await o1.c.get("/api/console/operators/recovery-readiness");
    expect(twoOwners.status).toBe(200);
    expect(twoOwners.body).toMatchObject({ ready: true, verifiedOwners: 2, mfaRequired: true });

    // Refuses demoting owner1 when owner2 loses access via 0171 cutoff (last_owner).
    await ctx.db.insert(operatorAccessAudit).values({
      id: "first_operator_v1_disable",
      action: "role_change",
      actorId: "release-owner:first-operator:1",
      targetId: o2.id,
      observedOperator: true,
      requestedOperator: false,
      requestedAt: new Date(),
      outcome: "applied",
      finishedAt: new Date(),
    });
    const demote = await o1.c.patch(`/api/console/operators/${o1.id}`, { role: "ops_admin", reason: "Testing last owner check" });
    expect(demote.status).toBe(409);
    expect(demote.body.error.code).toBe("last_owner");

    // Stale sessions do not count toward verifiedOwners.
    await ctx.db.update(users).set({ role: "user" }).where(eq(users.id, o2.id));
    await ctx.db.update(sessions).set({ createdAt: new Date(Date.now() - 20 * 60_000) }).where(eq(sessions.userId, o1.id));
    expect((await o1.c.get("/api/console/operators/recovery-readiness")).body).toMatchObject({ ready: false, verifiedOwners: 0 });
  }, 90_000);

  it("verifies Auth0 native MFA ID tokens strictly (amr=['mfa'], fresh auth_time, nonce, audience)", async () => {
    const now = new Date("2026-11-28T12:00:00Z");
    const nowSec = Math.floor(now.getTime() / 1000);
    const makeJwt = (overrides: Record<string, unknown> = {}) =>
      new SignJWT({
        email: "Owner@Ops.Test",
        email_verified: true,
        nonce: "nonce_value_1234567890",
        amr: ["pwd", "mfa"],
        auth_time: nowSec - 10,
        ...overrides,
      })
        .setProtectedHeader({ alg: "RS256", kid: "mfa1" })
        .setIssuer(`https://${DOMAIN}/`)
        .setAudience("web-client")
        .setSubject("auth0|owner")
        .setIssuedAt(nowSec - 5)
        .setExpirationTime(nowSec + 300)
        .sign(privateKey);

    const okEmail = await verifyOperatorIdpMfaToken(await makeJwt(), {
      domain: DOMAIN,
      audience: "web-client",
      nonce: "nonce_value_1234567890",
      subject: "auth0|owner",
      startedAt: nowSec - 20,
      now,
    });
    expect(okEmail).toBe("owner@ops.test");

    // Missing mfa in amr or stale auth_time before startedAt is rejected.
    expect(await verifyOperatorIdpMfaToken(await makeJwt({ amr: ["pwd"] }), {
      domain: DOMAIN, audience: "web-client", nonce: "nonce_value_1234567890", subject: "auth0|owner", startedAt: nowSec - 20, now,
    })).toBeNull();
    expect(await verifyOperatorIdpMfaToken(await makeJwt({ auth_time: nowSec - 60 }), {
      domain: DOMAIN, audience: "web-client", nonce: "nonce_value_1234567890", subject: "auth0|owner", startedAt: nowSec - 20, now,
    })).toBeNull();
  });
});
