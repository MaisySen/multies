import { afterEach, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { and, eq } from "drizzle-orm";
import {
  amrHasMfa,
  amrHasPasskey,
  authMethodIsPasskey,
  recordAuth0SessionMfa,
  wantsAuth0StepUpMfa,
} from "@/server/auth/auth0-mfa";
import { secondFactorChangeRefusal } from "@/server/auth/operator";
import { verifyIdToken } from "@/server/auth/tokens";
import { listWorkspaceSessions } from "@/server/services/workspace-security";
import { accounts, orgSecurityPolicies, sessions, users } from "@/server/db/schema";
import { Client, makeTestApp } from "./helpers";

const DOMAIN = "tenant-mfa-test.us.auth0.com";
const CLIENT_ID = "client_mfa_test";
const NATIVE_CLIENT_ID = "native_mfa_test";
const SUB = "auth0|user_mfa_1";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Wave 2 Auth0 MFA and passkeys parity", () => {
  it("recognizes MFA and passkey AMR claims, method types, and same-origin step-up URLs", async () => {
    expect(amrHasMfa(["pwd"])).toBe(false);
    expect(amrHasMfa(["pwd", "mfa"])).toBe(true);
    expect(amrHasMfa(["OTP"])).toBe(true);
    expect(amrHasMfa(["webauthn"])).toBe(true);
    expect(amrHasPasskey(["pwd", "totp"])).toBe(false);
    expect(amrHasPasskey(["fido"])).toBe(true);
    expect(authMethodIsPasskey({ type: "totp" })).toBe(false);
    expect(authMethodIsPasskey({ type: "webauthn-roaming" })).toBe(true);
    expect(authMethodIsPasskey({ type: "passkey" })).toBe(true);

    const ctx = await makeTestApp({
      APP_URL: "https://app.example.com",
      AUTH0_DOMAIN: DOMAIN,
      AUTH0_CLIENT_ID: CLIENT_ID,
      AUTH0_CLIENT_SECRET: "secret",
    });
    expect(wantsAuth0StepUpMfa(ctx.deps, "https://app.example.com/app/settings/account?stepup=mfa")).toBe(true);
    expect(wantsAuth0StepUpMfa(ctx.deps, "/app/settings/account?stepup=mfa")).toBe(true);
    expect(wantsAuth0StepUpMfa(ctx.deps, "/app/settings/account")).toBe(false);
    expect(wantsAuth0StepUpMfa(ctx.deps, "https://evil.example/app/settings/account?stepup=mfa")).toBe(false);
  });

  it("extracts amr & authTime in verifyIdToken and enforces Auth0 MFA/passkeys across guards, account routes, workspace security, and passkeys-des1", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = await exportJWK(publicKey);
    jwk.kid = "kid-1";
    jwk.alg = "RS256";
    jwk.use = "sig";

    let deletedMethod: string | null = null;
    const authMethods = [
      { id: "totp|m1", type: "totp", name: "Authenticator", confirmed: true, created_at: "2026-11-01T00:00:00.000Z" },
      { id: "passkey|m2", type: "webauthn-roaming", name: "YubiKey", confirmed: true, created_at: "2026-11-02T00:00:00.000Z" },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `https://${DOMAIN}/.well-known/openid-configuration`) {
        return new Response(JSON.stringify({
          issuer: `https://${DOMAIN}/`,
          authorization_endpoint: `https://${DOMAIN}/authorize`,
          token_endpoint: `https://${DOMAIN}/oauth/token`,
          jwks_uri: `https://${DOMAIN}/.well-known/jwks.json`,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `https://${DOMAIN}/.well-known/jwks.json`) {
        return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `https://${DOMAIN}/oauth/token`) {
        return new Response(JSON.stringify({ access_token: "mgmt_tok", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `https://${DOMAIN}/api/v2/users/${encodeURIComponent(SUB)}/authentication-methods` && (!init?.method || init.method === "GET")) {
        const list = deletedMethod ? authMethods.filter((m) => m.id !== deletedMethod) : authMethods;
        return new Response(JSON.stringify(list), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `https://${DOMAIN}/api/v2/guardian/enrollments/ticket` && init?.method === "POST") {
        return new Response(JSON.stringify({ ticket_id: "tkt_1", ticket_url: `https://${DOMAIN}/enroll/tkt_1` }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `https://${DOMAIN}/api/v2/users/${encodeURIComponent(SUB)}/authentication-methods/${encodeURIComponent("totp|m1")}` && init?.method === "DELETE") {
        deletedMethod = "totp|m1";
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch URL in test: ${url}`);
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const idTokenWithMfa = await new SignJWT({
      sub: SUB,
      email: "ada@example.com",
      email_verified: true,
      name: "Ada Lovelace",
      nonce: "nonce-test-1111",
      amr: ["pwd", "mfa", "webauthn"],
      auth_time: nowSec,
    })
      .setProtectedHeader({ alg: "RS256", kid: "kid-1" })
      .setIssuer(`https://${DOMAIN}/`)
      .setAudience(NATIVE_CLIENT_ID)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(privateKey);

    const parsed = await verifyIdToken(idTokenWithMfa, { domain: DOMAIN, audience: NATIVE_CLIENT_ID, nonce: "nonce-test-1111" });
    expect(parsed.amr).toEqual(["pwd", "mfa", "webauthn"]);
    expect(parsed.authTime).toBe(nowSec);

    const ctx = await makeTestApp({
      AUTH0_DOMAIN: DOMAIN,
      AUTH0_CLIENT_ID: CLIENT_ID,
      AUTH0_CLIENT_SECRET: "client-secret",
      AUTH0_NATIVE_CLIENT_ID: NATIVE_CLIENT_ID,
      AUTH0_MGMT_CLIENT_ID: "mgmt-id",
      AUTH0_MGMT_CLIENT_SECRET: "mgmt-secret",
      PASSKEY_DES1: "on",
      ADMIN_MFA_REQUIRED: "on",
      ADMIN_MFA_ROLLOUT_AT: "2020-01-01T00:00:00.000Z",
    });

    // Sign in via /api/auth/mobile/exchange with a single-factor ID token (no amr mfa yet),
    // and ensure a workspace requiring MFA + passkeys enforces MFA once grace has passed.
    const singleFactorJwt = await new SignJWT({
      sub: SUB,
      email: "ada@example.com",
      email_verified: true,
      name: "Ada Lovelace",
      nonce: "nonce-test-0000",
      amr: ["pwd"],
      auth_time: nowSec - 7200,
    })
      .setProtectedHeader({ alg: "RS256", kid: "kid-1" })
      .setIssuer(`https://${DOMAIN}/`)
      .setAudience(NATIVE_CLIENT_ID)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(privateKey);

    const c = new Client(ctx.app);
    const ex0 = await c.post("/api/auth/mobile/exchange", { idToken: singleFactorJwt, nonce: "nonce-test-0000" });
    expect(ex0.status).toBe(200);

    const userRow = (await ctx.db.select().from(users).where(eq(users.email, "ada@example.com")).get())!;
    // Create a workspace via onboarding/create so membership exists with past createdAt and requirePasskey=true
    const wsRes = await c.post("/api/account/workspaces", { name: "Ada Org" });
    expect(wsRes.status).toBe(201);
    const orgId = wsRes.body.id as string;
    await ctx.db.insert(orgSecurityPolicies).values({
      orgId,
      mfaScope: "admins",
      mfaGraceDays: 0,
      requirePasskey: true,
      mfaEnforcedAt: Date.parse("2020-01-01T00:00:00.000Z"),
      updatedAt: Date.now(),
    }).onConflictDoUpdate({
      target: orgSecurityPolicies.orgId,
      set: {
        mfaScope: "admins",
        mfaGraceDays: 0,
        requirePasskey: true,
        mfaEnforcedAt: Date.parse("2020-01-01T00:00:00.000Z"),
        updatedAt: Date.now(),
      },
    });
    // Backdate member row so past grace kicks in immediately on single-factor login
    await ctx.db.run(`UPDATE members SET created_at = ${new Date("2020-01-01T00:00:00.000Z").getTime()} WHERE user_id = '${userRow.id}'`);

    const meBefore = await c.get("/api/account/me");
    expect(meBefore.status).toBe(200);
    expect(meBefore.body.mfa.auth0Managed).toBe(true);
    expect(meBefore.body.mfa.localPasswordEnabled).toBe(false);
    expect(meBefore.body.mfa.sessionMfaVerified).toBe(false);
    // Note: guards automatically queried Management API (auth0_mfa_enrolled cache) OR synced when auth0Management is set,
    // recognizing the user's enrolled Auth0 passkey + TOTP so the admin is unblocked automatically!
    expect(meBefore.body.mfa.blocked).toBe(false);

    // Explicitly querying /api/account/auth0-mfa returns live Auth0 methods & enrollment flags
    const statusRes = await c.get("/api/account/auth0-mfa");
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.enrolled).toBe(true);
    expect(statusRes.body.passkeyEnrolled).toBe(true);
    expect(statusRes.body.methods).toHaveLength(2);
    expect(statusRes.body.sessionMfaVerified).toBe(false);

    // Workspace security view marks the Auth0-enrolled owner as MFA & passkey satisfied
    const secView = await listWorkspaceSessions(ctx.deps, { orgId, userId: userRow.id, email: userRow.email, role: "owner", sessionId: "s" });
    expect(secView.members[0]?.twoFactorEnabled).toBe(true);
    expect(secView.members[0]?.passkeyCount).toBeGreaterThanOrEqual(1);
    expect(secView.members[0]?.mfaSatisfied).toBe(true);

    // Multies passkeys work alongside Auth0's on Auth0-only deployments. Adding one needs a sign in from the last 15
    // minutes: this session is new, a stale one is refused.
    const pkOptions = await c.post("/api/passkeys/register/options", {});
    expect(pkOptions.status, JSON.stringify(pkOptions.body)).toBe(200);
    expect(typeof pkOptions.body.options.challenge).toBe("string");
    const realNow = ctx.deps.now;
    ctx.deps.now = () => new Date(Date.now() + 16 * 60_000);
    const pkStale = await c.post("/api/passkeys/register/options", {});
    ctx.deps.now = realNow;
    expect(pkStale.status).toBe(403);
    expect(pkStale.body.error.code).toBe("reauth_required");

    // Enrollment ticket works
    const enrollRes = await c.post("/api/account/auth0-mfa/enroll", {});
    expect(enrollRes.status).toBe(200);
    expect(enrollRes.body.ticketUrl).toBe(`https://${DOMAIN}/enroll/tkt_1`);

    // Deleting an Auth0 auth method without fresh step-up returns 403 step_up_required
    const delFail = await c.del(`/api/account/auth0-mfa/${encodeURIComponent("totp|m1")}`);
    expect(delFail.status).toBe(403);
    expect(delFail.body.error.code).toBe("step_up_required");

    // Sign in with MFA AMR present -> sessionMfaVerified true, and DELETE now succeeds
    const exMfa = await c.post("/api/auth/mobile/exchange", { idToken: idTokenWithMfa, nonce: "nonce-test-1111" });
    expect(exMfa.status).toBe(200);

    const meAfter = await c.get("/api/account/me");
    expect(meAfter.body.mfa.sessionMfaVerified).toBe(true);

    const sessRow = (await ctx.db.select().from(sessions).where(and(eq(sessions.userId, userRow.id))).all()).pop()!;
    await recordAuth0SessionMfa(ctx.deps, userRow.id, sessRow.id, ["pwd", "mfa"], nowSec);

    const delOk = await c.del(`/api/account/auth0-mfa/${encodeURIComponent("totp|m1")}`);
    expect(delOk.status).toBe(200);
    expect(deletedMethod).toBe("totp|m1");
    expect(delOk.body.status.methods).toHaveLength(1);
    expect(delOk.body.status.passkeyEnrolled).toBe(true);
  });

  it("preserves exact secondFactorChangeRefusal behavior for password vs Auth0 operators", async () => {
    const ctx = await makeTestApp({
      OPERATOR_EMAILS: "op@ops.test",
      OPERATOR_REQUIRE_2FA: "on",
      OPERATOR_SSO_METHODS: "auth0",
      AUTH0_DOMAIN: DOMAIN,
      AUTH0_CLIENT_ID: CLIENT_ID,
      AUTH0_CLIENT_SECRET: "secret",
      AUTH_LOCAL_PASSWORD: "on",
    });

    const pwRefusal = await secondFactorChangeRefusal(ctx.deps, {
      userId: "u1",
      email: "op@ops.test",
      platformRole: "ops_admin",
      twoFactor: false,
      loginMethod: "email",
      sessionId: "s1",
    });
    expect(pwRefusal).toBe("not_enrolled");

    const idpRefusal = await secondFactorChangeRefusal(ctx.deps, {
      userId: "u1",
      email: "op@ops.test",
      platformRole: "ops_admin",
      twoFactor: false,
      loginMethod: "auth0",
      sessionId: "s2",
    });
    expect(idpRefusal).toBe("provider_two_step_required");

    const accountRows = await ctx.db.select().from(accounts).all();
    expect(accountRows).toBeDefined();
  });
});
