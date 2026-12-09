import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { makeTestApp, Client } from "./helpers";
import { legacyIdp, loadConfig, resolveLocalPassword } from "@/server/config";
import { unverifiedIssuer } from "@/server/auth/mobile";
import { authMode, idpIssuer, idpLogoutUrl, mayLinkByEmail, verifyIdToken } from "@/server/auth";
import { setJwksForTests } from "@/server/auth/tokens";
import { accounts, appSettings, platformAuditLogs, users } from "@/server/db/schema";

const DOMAIN = "multies-test.us.auth0.com";
const ISS = `https://${DOMAIN}/`;
const IDP = { AUTH0_DOMAIN: DOMAIN, AUTH0_CLIENT_ID: "web-client", AUTH0_CLIENT_SECRET: "web-secret", AUTH0_NATIVE_CLIENT_ID: "native-client" };

let privateKey: CryptoKey;
let jwk: JWK;
beforeAll(async () => {
  const kp = await generateKeyPair("RS256", { extractable: true });
  privateKey = kp.privateKey as CryptoKey;
  jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  setJwksForTests(DOMAIN, createLocalJWKSet({ keys: [jwk] }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); });

async function idToken(claims: Record<string, unknown>, opts: { iss?: string; aud?: string | string[]; exp?: number; iat?: number } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email_verified: true, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.iss ?? ISS).setAudience(opts.aud ?? "web-client").setSubject(String(claims.sub ?? "auth0|abc"))
    .setIssuedAt(opts.iat ?? now - 5).setExpirationTime(opts.exp ?? now + 600)
    .sign(privateKey);
}

/** A fake identity provider: discovery, JWKS and a token endpoint that returns `next` ID token. */
function fakeIdp(state: { idToken?: string; tokenCalls: URLSearchParams[] }) {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith(ISS)) return real(input, init);
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
    if (url.endsWith("/.well-known/openid-configuration")) {
      return json({ issuer: ISS, authorization_endpoint: `${ISS}authorize`, token_endpoint: `${ISS}oauth/token`, userinfo_endpoint: `${ISS}userinfo`, jwks_uri: `${ISS}.well-known/jwks.json`, end_session_endpoint: `${ISS}oidc/logout`, id_token_signing_alg_values_supported: ["RS256"] });
    }
    if (url.endsWith("/.well-known/jwks.json")) return json({ keys: [jwk] });
    if (url.endsWith("/oauth/token")) {
      state.tokenCalls.push(new URLSearchParams(String(init?.body ?? "")));
      return json({ access_token: "at", id_token: state.idToken, token_type: "Bearer", expires_in: 3600, scope: "openid profile email" });
    }
    if (url.endsWith("/userinfo")) return json({});
    return new Response("not found", { status: 404 });
  });
}

describe("auth config: AUTH_LOCAL_PASSWORD", () => {
  it("is on without the identity provider and off with it, unless the flag says otherwise", () => {
    expect(resolveLocalPassword(undefined, false)).toBe(true);
    expect(resolveLocalPassword(undefined, true)).toBe(false);
    expect(resolveLocalPassword("on", true)).toBe(true);
    expect(resolveLocalPassword("off", false)).toBe(false);
    expect(resolveLocalPassword("true", true)).toBe(true);
  });
  it("never leaves a deployment without a way in", () => {
    const selfHost = loadConfig({ AUTH_LOCAL_PASSWORD: "off" });
    expect(authMode(selfHost)).toEqual({ idp: false, localPassword: true, mobile: false });
    const cloud = loadConfig(IDP);
    expect(authMode(cloud)).toEqual({ idp: true, localPassword: false, mobile: true });
    expect(idpIssuer("https://x.auth0.com/")).toBe("https://x.auth0.com/");
  });
  it("builds the provider logout URL with returnTo on this deployment", () => {
    const u = new URL(idpLogoutUrl(loadConfig({ ...IDP, APP_URL: "https://multies.si" }))!);
    expect(u.origin + u.pathname).toBe(`https://${DOMAIN}/v2/logout`);
    expect(u.searchParams.get("returnTo")).toBe("https://multies.si/login");
    expect(u.searchParams.get("client_id")).toBe("web-client");
  });
});

describe("auth linking rule", () => {
  it("links only a verified, matching email", () => {
    expect(mayLinkByEmail({ email: "Ada@Acme.io", emailVerified: true }, { email: "ada@acme.io" })).toBe(true);
    expect(mayLinkByEmail({ email: "ada@acme.io", emailVerified: false }, { email: "ada@acme.io" })).toBe(false);
    expect(mayLinkByEmail({ email: "eve@acme.io", emailVerified: true }, { email: "ada@acme.io" })).toBe(false);
  });
});

describe("ID token verification (mocked JWKS)", () => {
  const opts = { domain: DOMAIN, audience: "web-client" };
  it("accepts a token signed by the provider for this client", async () => {
    const c = await verifyIdToken(await idToken({ sub: "auth0|1", email: "Ada@Acme.io", nonce: "n-12345678" }), { ...opts, nonce: "n-12345678" });
    expect(c).toMatchObject({ sub: "auth0|1", email: "ada@acme.io", emailVerified: true });
  });
  it("refuses the wrong issuer, audience, an expired token, a nonce mismatch and a forged signature", async () => {
    await expect(verifyIdToken(await idToken({ email: "a@b.io" }, { iss: "https://evil.example/" }), opts)).rejects.toMatchObject({ reason: "claims" });
    await expect(verifyIdToken(await idToken({ email: "a@b.io" }, { aud: "someone-else" }), opts)).rejects.toMatchObject({ reason: "claims" });
    await expect(verifyIdToken(await idToken({ email: "a@b.io" }, { exp: Math.floor(Date.now() / 1000) - 600 }), opts)).rejects.toMatchObject({ reason: "expired" });
    await expect(verifyIdToken(await idToken({ email: "a@b.io", nonce: "a-12345678" }), { ...opts, nonce: "b-12345678" })).rejects.toMatchObject({ reason: "nonce" });
    const other = await generateKeyPair("RS256");
    const forged = await new SignJWT({ email: "a@b.io" }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(ISS).setAudience("web-client").setSubject("x").setIssuedAt().setExpirationTime("5m").sign(other.privateKey);
    await expect(verifyIdToken(forged, opts)).rejects.toMatchObject({ reason: "signature" });
    await expect(verifyIdToken("not-a-jwt", opts)).rejects.toMatchObject({ reason: "malformed" });
  });
});

describe("web sign in through the identity provider", () => {
  it("redirects to the authorize URL with PKCE, state and nonce, and the callback makes a session", async () => {
    const idp = { tokenCalls: [] as URLSearchParams[] } as { idToken?: string; tokenCalls: URLSearchParams[] };
    fakeIdp(idp);
    const ctx = await makeTestApp({ ...IDP, APP_URL: "http://localhost" });
    const c = new Client(ctx.app);
    expect((await c.get("/api/account/providers")).body).toMatchObject({ idp: true, password: false });

    const start = await c.post("/api/auth/sign-in/social", { provider: "auth0", callbackURL: "/app", disableRedirect: true });
    expect(start.status).toBe(200);
    const url = new URL(start.body.url);
    expect(url.origin + url.pathname).toBe(`${ISS}authorize`);
    const q = url.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe("web-client");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("state")).toBeTruthy();
    expect(q.get("nonce")).toBeTruthy();
    expect(q.get("redirect_uri")).toBe("http://localhost/api/auth/callback/auth0");
    expect(q.get("scope")).toContain("openid");

    idp.idToken = await idToken({ sub: "auth0|new1", email: "new@acme.io", name: "New Person", nonce: q.get("nonce") });
    const cb = await ctx.app.request(`/api/auth/callback/auth0?code=abc&state=${encodeURIComponent(q.get("state")!)}`, { headers: { host: "localhost", cookie: c.cookie } });
    expect(cb.status).toBe(302);
    expect(cb.headers.get("location")).toBe("/app");
    expect(idp.tokenCalls[0].get("code_verifier")).toMatch(/^[A-Za-z0-9_~.-]{43,128}$/);
    const setCookies = cb.headers.getSetCookie();
    const session = setCookies.find((x) => x.includes("session_token="));
    expect(session).toBeTruthy();
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Lax/i);
    for (const sc of setCookies) { const [pair] = sc.split(";"); const i = pair.indexOf("="); c.jar.set(pair.slice(0, i), pair.slice(i + 1)); }
    const me = await c.get("/api/account/me");
    expect(me.status).toBe(200);
    expect(me.body.session.loginMethod).toBe("auth0");
  });

  it("refuses a callback whose state does not match", async () => {
    const idp = { tokenCalls: [] as URLSearchParams[] } as { idToken?: string; tokenCalls: URLSearchParams[] };
    fakeIdp(idp);
    const ctx = await makeTestApp({ ...IDP, APP_URL: "http://localhost" });
    const c = new Client(ctx.app);
    await c.post("/api/auth/sign-in/social", { provider: "auth0", callbackURL: "/app", disableRedirect: true });
    const cb = await ctx.app.request("/api/auth/callback/auth0?code=abc&state=forged-state", { headers: { host: "localhost", cookie: c.cookie } });
    expect(cb.status).toBe(302);
    expect(cb.headers.get("location") ?? "").toContain("error");
    expect(idp.tokenCalls.length).toBe(0);
    expect(cb.headers.getSetCookie().some((x) => /session_token=[^;]+/.test(x) && !/max-age=0/i.test(x))).toBe(false);
  });
});

describe("existing accounts and the password flag", () => {
  it("links an existing password account by verified email and keeps its workspace", async () => {
    const ctx = await makeTestApp({ ...IDP, AUTH_LOCAL_PASSWORD: "on" });
    const local = new Client(ctx.app);
    await local.signup("ada@acme.io");
    const before = (await ctx.db.select().from(users).where(eq(users.email, "ada@acme.io")).get())!;
    await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.id, before.id));
    const orgBefore = (await local.get("/api/account/me")).body.org?.id ?? (await local.get("/api/account/me")).body.organization?.id;

    const phone = new Client(ctx.app);
    const r = await phone.post("/api/auth/mobile/exchange", { idToken: await idToken({ sub: "auth0|ada", email: "ada@acme.io" }, { aud: "native-client" }) });
    expect(r.status).toBe(200);
    expect(r.body.user.id).toBe(before.id);
    const linked = await ctx.db.select().from(accounts).where(eq(accounts.userId, before.id));
    expect(linked.map((a) => a.providerId).sort()).toEqual(["auth0", "credential"]);
    const me = await phone.get("/api/account/me");
    expect(me.status).toBe(200);
    expect(me.body.session.loginMethod).toBe("auth0");
    if (orgBefore) expect(me.body.org?.id ?? me.body.organization?.id).toBe(orgBefore);
  });

  it("takes over an unconfirmed local account for the address owner and drops its password", async () => {
    const ctx = await makeTestApp({ ...IDP, AUTH_LOCAL_PASSWORD: "on" });
    const squatter = new Client(ctx.app);
    await squatter.signup("victim@acme.io");
    const u = (await ctx.db.select().from(users).where(eq(users.email, "victim@acme.io")).get())!;
    expect(u.emailVerified).toBe(false);
    const owner = new Client(ctx.app);
    const r = await owner.post("/api/auth/mobile/exchange", { idToken: await idToken({ sub: "auth0|victim", email: "victim@acme.io" }, { aud: "native-client" }) });
    expect(r.status).toBe(200);
    const after = (await ctx.db.select().from(users).where(eq(users.id, u.id)).get())!;
    expect(after.emailVerified).toBe(true);
    const providers = (await ctx.db.select().from(accounts).where(eq(accounts.userId, u.id))).map((a) => a.providerId);
    expect(providers).toEqual(["auth0"]);
    expect((await squatter.get("/api/account/me")).status).toBe(401);
  });

  it("refuses an unverified provider email, a token for another client, and turns the password form off by default", async () => {
    const ctx = await makeTestApp(IDP);
    const c = new Client(ctx.app);
    expect((await c.post("/api/auth/mobile/exchange", { idToken: await idToken({ sub: "auth0|u", email: "u@acme.io", email_verified: false }, { aud: "native-client" }) })).status).toBe(403);
    expect((await c.post("/api/auth/mobile/exchange", { idToken: await idToken({ sub: "auth0|u", email: "u@acme.io" }, { aud: "other-app" }) })).status).toBe(401);
    const signUp = await c.post("/api/auth/sign-up/email", { name: "X", email: "x@acme.io", password: "a-strong-password" });
    expect(signUp.status).toBeGreaterThanOrEqual(400);
    const signIn = await c.post("/api/auth/sign-in/email", { email: "x@acme.io", password: "a-strong-password" });
    expect(signIn.status).toBeGreaterThanOrEqual(400);
    expect((await c.get("/api/account/providers")).body).toMatchObject({ idp: true, password: false });
  });

  it("answers 404 for the exchange without the identity provider and keeps passwords on", async () => {
    const ctx = await makeTestApp();
    const c = new Client(ctx.app);
    expect((await c.post("/api/auth/mobile/exchange", { idToken: "a".repeat(40) })).status).toBe(404);
    expect((await c.get("/api/account/providers")).body).toMatchObject({ idp: false, password: true });
    const res = await ctx.app.request("/api/auth/logout/idp", { headers: { host: "localhost" } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toMatch(/\/login$/);
  });
});

describe("previous tenant for older phone app builds (round 19)", () => {
  const LEGACY = "multies-old.us.auth0.com";
  const LEGACY_ISS = `https://${LEGACY}/`;
  let legacyKey: CryptoKey;
  beforeAll(async () => {
    const kp = await generateKeyPair("RS256", { extractable: true });
    legacyKey = kp.privateKey as CryptoKey;
    const pub = { ...(await exportJWK(kp.publicKey)), kid: "old1", alg: "RS256", use: "sig" };
    setJwksForTests(LEGACY, createLocalJWKSet({ keys: [pub] }) as never);
  });
  async function legacyToken(claims: Record<string, unknown>, aud = "old-native") {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ email_verified: true, ...claims }).setProtectedHeader({ alg: "RS256", kid: "old1" })
      .setIssuer(LEGACY_ISS).setAudience(aud).setSubject(String(claims.sub)).setIssuedAt(now - 5).setExpirationTime(now + 600).sign(legacyKey);
  }
  const LEGACY_ENV = { AUTH0_LEGACY_DOMAIN: `https://${LEGACY}/`, AUTH0_LEGACY_NATIVE_CLIENT_ID: "old-native" };

  it("reads the legacy tenant only with a domain and a client id", () => {
    expect(legacyIdp({})).toEqual({});
    expect(legacyIdp({ AUTH0_LEGACY_DOMAIN: LEGACY })).toEqual({});
    expect(legacyIdp(LEGACY_ENV)).toEqual({ legacy: { domain: LEGACY, audience: ["old-native"] } });
    expect(legacyIdp({ ...LEGACY_ENV, AUTH0_LEGACY_CLIENT_ID: "old-web" }).legacy?.audience).toEqual(["old-native", "old-web"]);
  });

  it("accepts an older build's token from the previous tenant and lands on the same Multies account", async () => {
    const ctx = await makeTestApp({ ...IDP, ...LEGACY_ENV });
    const newPhone = new Client(ctx.app);
    const a = await newPhone.post("/api/auth/mobile/exchange", { idToken: await idToken({ sub: "auth0|new-sub", email: "bo@acme.io" }, { aud: "native-client" }) });
    expect(a.status).toBe(200);
    const oldPhone = new Client(ctx.app);
    const b = await oldPhone.post("/api/auth/mobile/exchange", { idToken: await legacyToken({ sub: "auth0|old-sub", email: "bo@acme.io" }) });
    expect(b.status).toBe(200);
    expect(b.body.user.id).toBe(a.body.user.id);
  });

  it("refuses the previous tenant's tokens when it is not configured, for another client, or signed by another key", async () => {
    const off = new Client((await makeTestApp(IDP)).app);
    expect((await off.post("/api/auth/mobile/exchange", { idToken: await legacyToken({ sub: "auth0|x", email: "x@acme.io" }) })).status).toBe(401);
    const on = new Client((await makeTestApp({ ...IDP, ...LEGACY_ENV })).app);
    expect((await on.post("/api/auth/mobile/exchange", { idToken: await legacyToken({ sub: "auth0|x", email: "x@acme.io" }, "someone-else") })).status).toBe(401);
    // Claims the old issuer but is signed with the current tenant's key: the old tenant's keys refuse it.
    const forged = await idToken({ sub: "auth0|x", email: "x@acme.io" }, { iss: LEGACY_ISS, aud: "old-native" });
    expect((await on.post("/api/auth/mobile/exchange", { idToken: forged })).status).toBe(401);
  });

  it("reads the issuer only to pick the tenant", () => {
    expect(unverifiedIssuer("a.b")).toBeNull();
    expect(unverifiedIssuer("x")).toBeNull();
    const body = btoa(JSON.stringify({ iss: LEGACY_ISS })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    expect(unverifiedIssuer(`h.${body}.s`)).toBe(LEGACY_ISS);
  });
});


describe("Console federation requires fresh signed evidence for this web session", () => {
  const base = { ...IDP, APP_URL: "http://localhost", OPERATOR_SSO_METHODS: "auth0", OPERATOR_REQUIRE_2FA: "on" };
  const idpState = () => ({ tokenCalls: [] as URLSearchParams[] } as { idToken?: string; tokenCalls: URLSearchParams[] });
  type Fake = ReturnType<typeof idpState>;
  type TestApp = Awaited<ReturnType<typeof makeTestApp>>;
  const badge = (status: number) => ({ status });
  const now = () => Math.floor(Date.now() / 1000);
  const me = "/api/console/me";
  const op = "/api/console/operators";
  const readiness = op + "/recovery-readiness";
  const identity = (name: string) => ({ sub: "google-oauth2|" + name, email: name + "@example.test", name });
  let ipSeq = 0;
  async function callback(ctx: TestApp, idp: Fake, who: ReturnType<typeof identity>, opts: { mfa?: number | true; extra?: Record<string, unknown>; aud?: string | string[]; expectOrdinary?: boolean; iat?: number; replayState?: boolean; ordinary?: boolean; clientData?: Record<string, unknown> } = {}) {
    const c = new Client(ctx.app);
    const ip = `198.51.100.${++ipSeq % 250}`;
    const next = opts.ordinary ? "/app" : "/console";
    const start = await c.call("POST", "/api/auth/sign-in/social", { provider: "auth0", callbackURL: next, disableRedirect: true, additionalData: opts.clientData }, { "cf-connecting-ip": ip });
    expect(start.status).toBe(200);
    const qp = new URL(start.body.url).searchParams;
    expect(qp.get("nonce")).toBeTruthy();
    expect(qp.get("acr_values")).toBe(opts.ordinary ? null : "http://schemas.openid.net/pape/policies/2007/06/multi-factor");
    expect(qp.get("max_age")).toBe(opts.ordinary ? null : "0");
    const t = now();
    idp.idToken = await idToken({ ...who, nonce: qp.get("nonce"), ...(opts.mfa === undefined ? {} : { amr: ["pwd", "mfa"], auth_time: opts.mfa === true ? t : opts.mfa }), ...opts.extra }, { iat: opts.iat ?? t, aud: opts.aud });
    const query = `/api/auth/callback/auth0?code=fixture&state=${encodeURIComponent(qp.get("state")!)}`;
    const cookies = c.cookie;
    const cb = await ctx.app.request(query, { headers: { host: "localhost", cookie: cookies, "cf-connecting-ip": ip } });
    expect(cb.status).toBe(302);
    if (opts.expectOrdinary !== false) expect(cb.headers.get("location")).toBe(next);
    for (const sc of cb.headers.getSetCookie()) {
      const [pair] = sc.split(";"); const i = pair.indexOf("="); c.jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    if (opts.expectOrdinary !== false) expect(await c.get("/api/account/me")).toMatchObject(badge(200));
    if (opts.replayState) {
      const replay = await ctx.app.request(query, { headers: { host: "localhost", cookie: cookies, "cf-connecting-ip": ip } });
      expect(replay.headers.getSetCookie().some((v) => /session_token=[^;]+/.test(v) && !/max-age=0/i.test(v))).toBe(false);
    }
    return c;
  }
  async function marks(ctx: TestApp) { return (await ctx.db.select().from(appSettings).all()).filter(v => v.key.startsWith("operator_idp_mfa_native_v1:")); }
  async function elevateFixture(ctx: TestApp, person: ReturnType<typeof identity>) {
    const u = await ctx.db.select().from(users).where(eq(users.email, person.email)).get();
    expect(u?.id).toBeTruthy();
    expect(u?.twoFactorEnabled).toBe(false);
    await ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, u!.id));
    return u!.id;
  }

  it("preserves the existing account and only grants Console access to the new session that passed two-step", async () => {
    const idp = idpState(); fakeIdp(idp);
    const ctx = await makeTestApp(base);
    const who = identity("primary");
    const old = await callback(ctx, idp, who);
    await elevateFixture(ctx, who);
    expect((await old.get(me)).body.error.code).toBe("two_factor_required");
    const everyday = await callback(ctx, idp, who, { mfa: true, ordinary: true });
    expect((await everyday.get(me)).body.error.details).toEqual({ reason: "provider_two_step_required" });
    const good = await callback(ctx, idp, who, { mfa: true, replayState: true });
    const r = await good.get(me);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await good.get(readiness)).body).toMatchObject({ ready: false, verifiedOwners: 1 });
    expect((await good.get("/api/account/me")).body.session.loginMethod).toBe("auth0");
    expect((await old.get(me)).body.error.code).toBe("two_factor_required");
    expect(await marks(ctx)).toHaveLength(1);
    const phone = new Client(ctx.app);
    const s = await phone.post("/api/auth/mobile/exchange", { idToken: await idToken({ ...who, amr: ["pwd", "mfa"], auth_time: now() }, { iat: now(), aud: "native-client" }) });
    expect(s.status).toBe(200);
    expect((await phone.get("/api/account/me")).status).toBe(200);
    expect((await phone.get(me)).body.error.code).toBe("two_factor_required");
    expect(await marks(ctx)).toHaveLength(1);
    await ctx.db.delete(accounts).where(eq(accounts.accountId, who.sub));
    expect((await good.get(me)).body.error.code).toBe("two_factor_required");
  });

  it("denies plain SSO, stale or future challenge dates, a borrowed state/nonce and unlinked identity claims", async () => {
    const idp = idpState(); fakeIdp(idp);
    const ctx = await makeTestApp({ ...base, OPERATOR_SSO_METHODS: "auth0,google" });
    const who = identity("guarded");
    // A successful first OAuth registration is not an already-linked account.
    const first = await callback(ctx, idp, who, { mfa: true });
    await elevateFixture(ctx, who);
    expect((await first.get(me)).body.error.code).toBe("two_factor_required");
    for (const opts of [
      { extra: { amr: ["mfa"] }, clientData: { serverContext: { multiesOperatorMfaStartedAt: now() - 120 } } },
      { extra: { auth_time: now(), amr: ["pwd"] } },
      { extra: { auth_time: now(), amr: "mfa" } },
      { extra: { "https://multies.si/claims/operator_mfa_at": now() } }, // retired trial marker is never proof
      { mfa: now() - 30, clientData: { serverContext: { multiesOperatorMfaStartedAt: now() - 120 } } },
      { mfa: now() + 30 }, { mfa: true as const, iat: now() - 30 },
      { mfa: true as const, extra: { azp: "another-client" } },
      { mfa: true as const, aud: ["web-client", "another-client"] },
    ]) {
      const c = await callback(ctx, idp, who, opts);
      expect((await c.get(me)).body.error.code).toBe("two_factor_required");
      expect(await marks(ctx)).toHaveLength(0);
    }
    // Better Auth itself refuses a mismatched nonce before any app session is made.
    const wrongNonce = await callback(ctx, idp, who, { mfa: true, extra: { nonce: "incorrect" }, expectOrdinary: false });
    expect((await wrongNonce.get(me)).status).toBe(401);
    // A new provider subject sharing a verified email must not acquire the original role's MFA proof.
    const other = await callback(ctx, idp, { ...who, sub: "google-oauth2|new-subject" }, { mfa: true, expectOrdinary: false });
    expect((await other.get(me)).status).not.toBe(200);
    expect(await marks(ctx)).toHaveLength(0);
  });

  it("uses separate verified federated sign-ins for a normal audited backup grant and restore", async () => {
    const idp = idpState(); fakeIdp(idp);
    const ctx = await makeTestApp(base);
    const primary = identity("owner-one"), backup = identity("owner-two");
    await callback(ctx, idp, primary);
    const primaryId = await elevateFixture(ctx, primary);
    await callback(ctx, idp, backup);
    const p = await callback(ctx, idp, primary, { mfa: true });
    const reason = "Isolated two-step continuity rehearsal";
    const grant = (c: Client, email: string) => c.post(op, { email, role: "admin", reason });
    const remove = (c: Client, id: string) => c.call("DELETE", `${op}/${id}`, { reason });
    expect((await grant(p, backup.email)).body.error.code).toBe("two_factor_off");
    expect((await remove(p, primaryId)).body.error.code).toBe("last_owner");
    const b = await callback(ctx, idp, backup, { mfa: true });
    expect((await b.get(me)).body.error.code).toBe("forbidden");
    expect((await grant(p, backup.email)).status).toBe(201);
    expect((await b.get(readiness)).body).toMatchObject({ ready: true, verifiedOwners: 2 });
    expect((await remove(b, primaryId)).status).toBe(200);
    expect((await p.get("/api/account/me")).status).toBe(200);
    expect((await p.get(me)).body.error.code).toBe("forbidden");
    expect((await grant(b, primary.email)).status).toBe(201);
    const newPrimary = await callback(ctx, idp, primary, { mfa: true });
    expect((await newPrimary.get(readiness)).body).toMatchObject({ ready: true, verifiedOwners: 2 });
    const audit = await ctx.db.select().from(platformAuditLogs).where(eq(platformAuditLogs.reason, reason)).all();
    expect(audit.map(x => x.action).sort()).toEqual(["operator.granted", "operator.granted", "operator.removed"]);
  });
});
