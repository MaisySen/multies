/**
 * The two-step wall on a deployment where people sign in through the identity provider only (as production runs).
 * Before this fix the wall asked for "an authenticator app or passkey", but adding a Multies passkey was refused
 * there, so the only way out was the provider's own setup page, which never told Multies it had finished.
 * Adding any passkey needs a sign in from the last 15 minutes: an old or stolen session must not be able to add a way
 * in that outlives it. The way out for a blocked person is to sign in again (web or phone), then add one.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { SoftAuthenticator } from "./soft-authenticator";
import { loadConfig } from "@/server/config";
import { clearAuthCache } from "@/server/auth/guards";
import { AUTH0_MFA_ENROLLED_PREFIX, forgetAuth0Data, getAuth0GuardHints, getAuth0MfaStatus, listAuth0GuardHints, recordAuth0SessionMfa } from "@/server/auth/auth0-mfa";
import { setJwksForTests } from "@/server/auth/tokens";
import { accounts, appSettings, members, organizations, orgSecurityPolicies, pushDevices, sessions, users } from "@/server/db/schema";
import { deleteUserAccount } from "@/server/services/console/users";
import { createAgentMember, removeAgentMember } from "@/server/services/people";
import { purgeDemoWorkspaces } from "@/server/services/demo";
import { forgetOrgSecurityPolicy, listWorkspaceSessions } from "@/server/services/workspace-security";
import { resetAuth0TokenCache } from "@/server/services/auth0-management";
import { chatLiveAccess } from "@/server/realtime/access";

const DOMAIN = "two-step-gate.us.auth0.com";
const ISS = `https://${DOMAIN}/`;
const IDP_ONLY = { AUTH0_DOMAIN: DOMAIN, AUTH0_CLIENT_ID: "web", AUTH0_CLIENT_SECRET: "secret", AUTH0_NATIVE_CLIENT_ID: "native", PASSKEY_DES1: "on" };
const WALL = { ADMIN_MFA_REQUIRED: "on", ADMIN_MFA_ROLLOUT_AT: "2020-01-01T00:00:00.000Z" };
const MGMT = { AUTH0_MGMT_CLIENT_ID: "mgmt", AUTH0_MGMT_CLIENT_SECRET: "mgmt-secret" };
const DAY = 86_400_000;
const TOTP = { id: "totp|1", type: "totp", confirmed: true };
const method = (type: string) => ({ id: `${type}|1`, type, confirmed: true });
const hintKey = (id: string) => `${AUTH0_MFA_ENROLLED_PREFIX}${id}`;
const readHint = async (ctx: Ctx, id: string) => JSON.parse((await ctx.db.select().from(appSettings).where(eq(appSettings.key, hintKey(id))).get())!.value) as Record<string, unknown>;

let privateKey: CryptoKey;
let publicJwk: JWK;
beforeAll(async () => {
  const kp = await generateKeyPair("RS256", { extractable: true });
  privateKey = kp.privateKey as CryptoKey;
  publicJwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  setJwksForTests(DOMAIN, createLocalJWKSet({ keys: [publicJwk] }) as never);
});
beforeEach(() => { clearAuthCache(); forgetOrgSecurityPolicy(); resetAuth0TokenCache(); });
afterEach(() => { vi.restoreAllMocks(); });

type Ctx = Awaited<ReturnType<typeof makeTestApp>>;

async function idTokenFor(email: string, aud: string, o: { nonce: string; amr: string[] }) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ email, email_verified: true, name: "Ada Lovelace", nonce: o.nonce, amr: o.amr })
    .setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(ISS).setAudience(aud).setSubject(`auth0|${email}`)
    .setIssuedAt(now).setExpirationTime(now + 600).sign(privateKey);
}

/** Signs in on the phone (the provider's ID token exchanged for a Multies session), with one factor by default. */
async function signIn(ctx: Ctx, email: string, amr = ["pwd"]) {
  const c = new Client(ctx.app);
  const r = await c.post("/api/auth/mobile/exchange", { idToken: await idTokenFor(email, "native", { nonce: "nonce-123456", amr }), nonce: "nonce-123456" });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect((await c.get("/api/account/me")).status).toBe(200);
  return c;
}

/** The provider, faked: discovery, keys, its token endpoint (web sign in and the Management API) and authentication methods. */
interface Provider { idToken?: string; methods: { id: string; type: string; confirmed: boolean }[]; fail?: boolean; delayMs?: number; during?: () => Promise<void>; lookups: string[] }
function fakeProvider(p: Provider) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    if (url === `${ISS}.well-known/openid-configuration`) {
      return json({ issuer: ISS, authorization_endpoint: `${ISS}authorize`, token_endpoint: `${ISS}oauth/token`, userinfo_endpoint: `${ISS}userinfo`, jwks_uri: `${ISS}.well-known/jwks.json`, id_token_signing_alg_values_supported: ["RS256"] });
    }
    if (url === `${ISS}.well-known/jwks.json`) return json({ keys: [publicJwk] });
    if (url === `${ISS}oauth/token`) {
      if (String(init?.body ?? "").includes("client_credentials")) return json({ access_token: "mgmt-token", expires_in: 3600 });
      return json({ access_token: "at", id_token: p.idToken, token_type: "Bearer", expires_in: 3600, scope: "openid profile email" });
    }
    if (url === `${ISS}userinfo`) return json({});
    // Deleting the person at the provider, or one of their methods.
    if (init?.method === "DELETE" && url.startsWith(`${ISS}api/v2/users/`)) return new Response(null, { status: 204 });
    if (url.endsWith("/authentication-methods")) {
      p.lookups.push(url);
      const answer = p.methods; // what the provider said when asked, however long the answer then takes
      if (p.delayMs) await new Promise((r) => setTimeout(r, p.delayMs));
      if (p.during) await p.during();
      return p.fail ? new Response("", { status: 503 }) : json(answer);
    }
    if (url === `${ISS}api/v2/guardian/enrollments/ticket`) return json({ ticket_id: "t1", ticket_url: `${ISS}enroll/t1` });
    throw new Error(`Unexpected fetch in test: ${url}`);
  });
  return p;
}
const provider = (over: Partial<Provider> = {}) => fakeProvider({ methods: [], lookups: [], ...over });

/** Signs in on the web: the provider's login page, then its callback to Multies. Needs fakeProvider. */
async function webSignIn(ctx: Ctx, email: string, p: Provider, amr = ["pwd"]) {
  const c = new Client(ctx.app);
  const start = await c.post("/api/auth/sign-in/social", { provider: "auth0", callbackURL: "/app", disableRedirect: true });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  const q = new URL(start.body.url).searchParams;
  p.idToken = await idTokenFor(email, "web", { nonce: q.get("nonce")!, amr });
  const cb = await ctx.app.request(`/api/auth/callback/auth0?code=abc&state=${encodeURIComponent(q.get("state")!)}`, { headers: { host: "localhost", cookie: c.cookie } });
  expect(cb.status).toBe(302);
  for (const sc of cb.headers.getSetCookie()) { const [pair] = sc.split(";"); const i = pair!.indexOf("="); c.jar.set(pair!.slice(0, i), pair!.slice(i + 1)); }
  const me = await c.get("/api/account/me");
  expect(me.status).toBe(200);
  expect(me.body.session.loginMethod).toBe("auth0");
  return c;
}

function later(ctx: Ctx, ms: number) {
  ctx.deps.now = () => new Date(Date.now() + ms);
  clearAuthCache();
}
const userIdOf = async (ctx: Ctx, email: string) => (await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, email)).get())!.id;
/** Makes the person a member for a month (past any grace) and, optionally, their sessions this old. The clock stays real. */
async function age(ctx: Ctx, email: string, o: { sessionMs?: number } = {}) {
  const id = await userIdOf(ctx, email);
  await ctx.db.update(members).set({ createdAt: new Date(Date.now() - 30 * DAY) }).where(eq(members.userId, id));
  if (o.sessionMs) await ctx.db.update(sessions).set({ createdAt: new Date(Date.now() - o.sessionMs) }).where(eq(sessions.userId, id));
  forgetOrgSecurityPolicy();
  clearAuthCache();
  return id;
}
async function addPasskey(c: Client) {
  const o = await c.post("/api/passkeys/register/options", {});
  if (o.status !== 200) return o;
  return c.post("/api/passkeys/register", { response: new SoftAuthenticator().create(o.body.options) });
}
/** Gives the person an authenticator app: Multies' own two-step, or one the identity provider reported (its saved hint). */
async function giveAuthenticator(ctx: Ctx, email: string, where: "multies" | "provider", hintSavedAt = Date.now()) {
  const id = await userIdOf(ctx, email);
  if (where === "multies") await ctx.db.update(users).set({ twoFactorEnabled: true }).where(eq(users.id, id));
  else await ctx.db.insert(appSettings).values({ key: `${AUTH0_MFA_ENROLLED_PREFIX}${id}`, value: JSON.stringify({ mfa: true, passkey: false, updatedAt: hintSavedAt }) });
  clearAuthCache();
  return id;
}
async function setPolicy(ctx: Ctx, c: Client, p: { mfaScope: "off" | "admins" | "all"; requirePasskey?: boolean; mfaGraceDays?: number }) {
  const orgId = (await c.get("/api/account/me")).body.organization.id as string;
  await ctx.db.insert(orgSecurityPolicies).values({ orgId, mfaScope: p.mfaScope, requirePasskey: !!p.requirePasskey, mfaGraceDays: p.mfaGraceDays ?? 0, mfaEnforcedAt: Date.now() - DAY, updatedAt: Date.now() });
  forgetOrgSecurityPolicy();
  clearAuthCache();
  return orgId;
}

describe("who the two-step wall applies to", () => {
  it("does not force owners and admins unless the deployment asks for it", () => {
    const of = (v?: string) => loadConfig({ APP_SECRET: "t".repeat(40), ...(v === undefined ? {} : { ADMIN_MFA_REQUIRED: v }) } as never).adminMfaRequired;
    expect(of()).toBe(false);
    expect(of("")).toBe(false);
    expect(of("off")).toBe(false);
    expect(of("on")).toBe(true);
    expect(of("TRUE")).toBe(true);
    expect(of("1")).toBe(true);
  });

  it("reads the setting trimmed and treats any other word as off", () => {
    const of = (v: string) => loadConfig({ APP_SECRET: "t".repeat(40), ADMIN_MFA_REQUIRED: v } as never).adminMfaRequired;
    expect(of(" On ")).toBe(true);
    expect(of("yes")).toBe(false);
    expect(of("   ")).toBe(false);
    expect(of("enabled")).toBe(false);
  });

  it("still blocks where the workspace's own policy requires two-step", async () => {
    const ctx = await makeTestApp(IDP_ONLY);
    const c = await signIn(ctx, "policy@example.com");
    expect((await c.get("/api/tasks")).status).toBe(200);
    const orgId = (await c.get("/api/account/me")).body.organization.id as string;
    await ctx.db.insert(orgSecurityPolicies).values({ orgId, mfaScope: "admins", mfaGraceDays: 0, mfaEnforcedAt: Date.now() - DAY, updatedAt: Date.now() });
    forgetOrgSecurityPolicy();
    later(ctx, DAY);
    expect((await c.get("/api/tasks")).body.error.code).toBe("mfa_required");
  });
});

describe("what /me tells the app about passkeys only", () => {
  it("says passkeys only to someone the workspace's passkey rule applies to, and to no one else", async () => {
    const ctx = await makeTestApp(IDP_ONLY);
    const owner = await signIn(ctx, "pk-owner@example.com");
    expect((await owner.get("/api/account/me")).body.mfa.passkeyOnly).toBe(false);
    const orgId = await setPolicy(ctx, owner, { mfaScope: "admins", requirePasskey: true, mfaGraceDays: 7 });
    expect((await owner.get("/api/account/me")).body.mfa.passkeyOnly).toBe(true);

    const mate = await signIn(ctx, "pk-mate@example.com"); // a plain member: the rule covers owners and admins only
    const mateId = await userIdOf(ctx, "pk-mate@example.com");
    await ctx.db.insert(members).values({ id: "mem_pk_mate", organizationId: orgId, userId: mateId, role: "member" });
    await ctx.db.update(sessions).set({ activeOrganizationId: orgId }).where(eq(sessions.userId, mateId));
    clearAuthCache();
    const mateMe = (await mate.get("/api/account/me")).body;
    expect(mateMe.organization.id).toBe(orgId);
    expect(mateMe.mfa.passkeyOnly).toBe(false);

    await ctx.db.update(orgSecurityPolicies).set({ mfaScope: "off" }).where(eq(orgSecurityPolicies.orgId, orgId));
    forgetOrgSecurityPolicy();
    clearAuthCache();
    expect((await owner.get("/api/account/me")).body.mfa.passkeyOnly).toBe(false); // no rule applies
  });
});

describe("adding a passkey needs a sign in from the last 15 minutes", () => {
  it("refuses even a first passkey from an older session, and says to sign in again", async () => {
    const ctx = await makeTestApp(IDP_ONLY);
    const c = await signIn(ctx, "first@example.com");
    later(ctx, 16 * 60_000);
    const stale = await addPasskey(c);
    expect(stale.status).toBe(403);
    expect(stale.body.error.code).toBe("reauth_required");
    expect(stale.body.error.message).toMatch(/sign out/i);
    expect(stale.body.error.message).toMatch(/sign in again/i);
  });

  it("checks again when the passkey is saved, so a challenge taken earlier can't be used later", async () => {
    const ctx = await makeTestApp(IDP_ONLY);
    const c = await signIn(ctx, "race@example.com");
    await age(ctx, "race@example.com", { sessionMs: 14 * 60_000 }); // still recent when the challenge is taken
    const o = await c.post("/api/passkeys/register/options", {});
    expect(o.status).toBe(200);
    later(ctx, 2 * 60_000); // the challenge is still valid (5 minutes), the session no longer recent
    const late = await c.post("/api/passkeys/register", { response: new SoftAuthenticator().create(o.body.options) });
    expect(late.status).toBe(403);
    expect(late.body.error.code).toBe("reauth_required");
    expect((await c.get("/api/passkeys")).body.passkeys).toHaveLength(0);
  });

  it("lets a recent sign in add more than one", async () => {
    const ctx = await makeTestApp(IDP_ONLY);
    const c = await signIn(ctx, "second@example.com");
    expect((await addPasskey(c)).status).toBe(201);
    expect((await addPasskey(c)).status).toBe(201);
    later(ctx, 16 * 60_000);
    expect((await addPasskey(c)).body.error.code).toBe("reauth_required");
  });

  it("still refuses a passkey from an operator account that has not proved two-step", async () => {
    const ctx = await makeTestApp({ ...IDP_ONLY, PLATFORM_ADMIN_EMAILS: "ops@example.com", OPERATOR_REQUIRE_2FA: "on", OPERATOR_SSO_METHODS: "auth0" });
    const refused = await addPasskey(await signIn(ctx, "ops@example.com"));
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("two_factor_required");
  });
});

describe("the way out of the wall", () => {
  it.each(["phone", "web", "web as production runs"] as const)("a blocked owner with an old session signs in again (%s), adds a passkey and is through", async (how) => {
    const p = provider();
    // Production also has the console use the provider's two-step (OPERATOR_SSO_METHODS defaults to auth0 on multies.si).
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...(how === "web as production runs" ? { OPERATOR_SSO_METHODS: "auth0", OPERATOR_REQUIRE_2FA: "on" } : {}) });
    const email = `way-out-${how.replace(/ /g, "-")}@example.com`;
    const old = await signIn(ctx, email);
    await age(ctx, email, { sessionMs: 8 * DAY });
    expect((await old.get("/api/tasks")).body.error.code).toBe("mfa_required");
    expect((await addPasskey(old)).body.error.code).toBe("reauth_required");

    const again = how === "phone" ? await signIn(ctx, email) : await webSignIn(ctx, email, p);
    expect((await again.get("/api/tasks")).body.error.code).toBe("mfa_required");
    const added = await addPasskey(again);
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect((await again.get("/api/account/me")).body.mfa.blocked).toBe(false);
    expect((await again.get("/api/tasks")).status).toBe(200);
  });

  it.each(["multies", "provider"] as const)("a passkeys only workspace lets someone with an authenticator (%s) and an old session out by signing in again", async (where) => {
    const ctx = await makeTestApp(IDP_ONLY);
    const email = `keys-only-${where}@example.com`;
    const old = await signIn(ctx, email);
    await giveAuthenticator(ctx, email, where);
    await setPolicy(ctx, old, { mfaScope: "admins", requirePasskey: true });
    await age(ctx, email, { sessionMs: DAY });
    expect((await old.get("/api/tasks")).body.error.code).toBe("mfa_required");
    const refused = await addPasskey(old);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("reauth_required");

    const again = await signIn(ctx, email);
    expect((await again.get("/api/tasks")).body.error.code).toBe("mfa_required");
    const added = await addPasskey(again);
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect((await again.get("/api/account/me")).body.mfa.blocked).toBe(false);
    expect((await again.get("/api/tasks")).status).toBe(200);
  });
});

describe("the web sign in keeps the provider's two-step claim", () => {
  it("marks the session as having passed the provider's two-step only when the ID token says so", async () => {
    const p = provider();
    const ctx = await makeTestApp(IDP_ONLY);
    const withCode = await webSignIn(ctx, "claim@example.com", p, ["pwd", "mfa"]);
    expect((await withCode.get("/api/account/me")).body.mfa.sessionMfaVerified).toBe(true);
    const without = await webSignIn(ctx, "claim@example.com", p, ["pwd"]);
    expect((await without.get("/api/account/me")).body.mfa.sessionMfaVerified).toBe(false);
  });

  it("lets the saved claim through the wall: a web sign in with the provider's two-step passes, one without is blocked", async () => {
    const p = provider();
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL });
    const coded = await webSignIn(ctx, "coded@example.com", p, ["pwd", "mfa"]);
    const plain = await webSignIn(ctx, "plain@example.com", p, ["pwd"]);
    await age(ctx, "coded@example.com");
    await age(ctx, "plain@example.com");
    expect((await coded.get("/api/tasks")).status).toBe(200);
    expect((await coded.get("/api/account/me")).body.mfa).toMatchObject({ blocked: false, sessionMfaVerified: true });
    expect((await plain.get("/api/tasks")).body.error.code).toBe("mfa_required");
  });
});

describe("the provider's authenticator and the wall", () => {
  it("needs a recent sign in to start setting one up", async () => {
    provider();
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "enrol@example.com");
    expect((await c.post("/api/account/auth0-mfa/enroll", {})).status).toBe(200);
    later(ctx, 16 * 60_000);
    const stale = await c.post("/api/account/auth0-mfa/enroll", {});
    expect(stale.status).toBe(403);
    expect(stale.body.error.code).toBe("reauth_required");
  });

  it("asks the provider again right after setup starts, then at most every few seconds while the person is blocked", async () => {
    const p = provider();
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...MGMT });
    const c = await signIn(ctx, "setup@example.com");
    await age(ctx, "setup@example.com");
    expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(true);
    const before = p.lookups.length;
    expect((await c.post("/api/account/auth0-mfa/enroll", {})).status).toBe(200);
    expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(true); // asked at once: not finished yet
    expect(p.lookups.length).toBe(before + 1);
    p.methods = [TOTP]; // finished at the provider
    expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(true); // not asked again within the short window
    expect(p.lookups.length).toBe(before + 1);
    later(ctx, 30_000);
    expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(false);
    expect(p.lookups.length).toBe(before + 2);
    expect((await c.get("/api/tasks")).status).toBe(200);
  });

  it("asks at most once per short window while the provider is failing", async () => {
    const p = provider({ fail: true });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...MGMT });
    const c = await signIn(ctx, "outage@example.com");
    await age(ctx, "outage@example.com");
    const before = p.lookups.length;
    for (let i = 0; i < 5; i++) expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(true);
    expect(p.lookups.length - before).toBeLessThanOrEqual(1);
    later(ctx, 30_000);
    expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(true);
    const afterWindow = p.lookups.length;
    expect(afterWindow - before).toBeLessThanOrEqual(2);
    expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(true);
    expect(p.lookups.length).toBe(afterWindow);
  });

  it("does not keep asking about people the wall lets through or who are still in their grace period", async () => {
    const p = provider();
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...MGMT });
    const grace = await signIn(ctx, "grace@example.com");
    const keyed = await signIn(ctx, "keyed@example.com");
    expect((await addPasskey(keyed)).status).toBe(201);
    await age(ctx, "keyed@example.com");
    const before = p.lookups.length;
    for (const ms of [0, 30_000, 60_000, 90_000, 120_000]) {
      later(ctx, ms);
      expect((await grace.get("/api/account/me")).body.mfa.blocked).toBe(false);
      expect((await keyed.get("/api/account/me")).body.mfa.blocked).toBe(false);
    }
    expect(p.lookups.length - before).toBe(0);
  });

  it("keeps a saved authenticator when someone starts setting up another", async () => {
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL });
    const c = await signIn(ctx, "keeps@example.com");
    const id = await giveAuthenticator(ctx, "keeps@example.com", "provider");
    await age(ctx, "keeps@example.com");
    expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(false);
    expect((await c.post("/api/account/auth0-mfa/enroll", {})).status).toBe(200);
    expect((await c.get("/api/account/me")).body.mfa.blocked).toBe(false);
    const row = await ctx.db.select().from(appSettings).where(eq(appSettings.key, `${AUTH0_MFA_ENROLLED_PREFIX}${id}`)).get();
    expect(JSON.parse(row!.value)).toMatchObject({ mfa: true });
  });
});

describe("while the wall blocks someone", () => {
  it("lets them remove their own push registrations, as signing out does, and nothing else under /api/push", async () => {
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL });
    const c = await signIn(ctx, "push@example.com");
    const other = await signIn(ctx, "push-other@example.com");
    const mine = "ExponentPushToken[abcdefghijklmnopqrstuv]";
    const theirs = "ExponentPushToken[zyxwvutsrqponmlkjihgfe]";
    expect((await c.post("/api/push/devices", { token: mine, platform: "ios" })).status).toBe(201);
    expect((await other.post("/api/push/devices", { token: theirs, platform: "android" })).status).toBe(201);
    await age(ctx, "push@example.com");
    expect((await c.get("/api/tasks")).body.error.code).toBe("mfa_required");

    const endpoint = "https://fcm.googleapis.com/fcm/send/abcdefghijklmnop";
    const stillBlocked: [string, string, unknown?][] = [
      ["GET", "/api/push/devices"],
      ["POST", "/api/push/devices", { token: "ExponentPushToken[newnewnewnewnewnewnewn]", platform: "ios" }],
      ["DELETE", "/api/push/devices"],
      ["GET", "/api/push/web"],
      ["POST", "/api/push/web", { endpoint, keys: { p256dh: "a".repeat(40), auth: "b".repeat(20) } }],
      ["DELETE", "/api/push/web/x", { endpoint }],
      ["PATCH", `/api/push/devices/${encodeURIComponent(mine)}`, {}],
    ];
    for (const [m, path, body] of stillBlocked) {
      const r = await c.call(m, path, body);
      expect(r.status, `${m} ${path}`).toBe(403);
      expect(r.body.error.code, `${m} ${path}`).toBe("mfa_required");
    }
    expect((await c.del(`/api/push/devices/${encodeURIComponent(theirs)}`)).status).toBe(200); // someone else's: nothing happens
    expect((await c.del(`/api/push/devices/${encodeURIComponent(mine)}`)).status).toBe(200);
    expect((await c.call("DELETE", "/api/push/web", { endpoint })).status).toBe(200);
    expect((await ctx.db.select({ token: pushDevices.token }).from(pushDevices).all()).map((d) => d.token)).toEqual([theirs]);
  });

  it("tells a live chat socket the workspace's own rule when it requires everyone", async () => {
    const ctx = await makeTestApp(IDP_ONLY);
    const c = await signIn(ctx, "socket@example.com");
    await setPolicy(ctx, c, { mfaScope: "all" });
    await age(ctx, "socket@example.com");
    const r = await chatLiveAccess(ctx.deps, new Request("http://localhost/api/chat/live", { headers: { upgrade: "websocket", host: "localhost", origin: "http://localhost", cookie: c.cookie } }));
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect((r as { message: string }).message).toMatch(/This workspace requires two-step/);
  });
});

describe("which of the provider's methods count as two-step", () => {
  it("counts real second factors only, logs an unknown type by name only, and still lists every method for the page", async () => {
    const p = provider();
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "methods@example.com");
    const id = await userIdOf(ctx, "methods@example.com");
    const warn = vi.fn();
    ctx.deps.log = { info() {}, warn, error() {} };
    const counts = async (...types: string[]) => { p.methods = types.map(method); return (await getAuth0MfaStatus(ctx.deps, id)).enrolled; };
    for (const t of ["totp", "push-notification", "phone", "sms", "guardian", "webauthn-roaming", "webauthn-platform", "passkey"]) expect(await counts(t), t).toBe(true);
    for (const set of [["password"], ["email"], ["email-verification"], ["recovery-code"], ["password", "email-verification", "email", "recovery-code"]]) {
      expect(await counts(...set), set.join(", ")).toBe(false);
    }
    expect(await counts("password", "totp")).toBe(true);
    expect(await counts("carrier-pigeon")).toBe(false);
    expect(warn).toHaveBeenCalledWith("auth0.unknown_method_type", { type: "carrier-pigeon" });
    p.methods = ["password", "email-verification"].map(method);
    later(ctx, 11_000); // past the page's window: a load within it shows the last lookup's answer
    const page = await c.get("/api/account/auth0-mfa");
    expect(page.body.enrolled).toBe(false);
    expect(page.body.methods).toHaveLength(2);
  });

  it("blocks a password only person the rule applies to, corrects a hint saved under the old rule at once, reports the same, and still lets them through", async () => {
    const p = provider({ methods: ["password", "email-verification"].map(method) });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...MGMT });
    const c = await signIn(ctx, "pwd-only@example.com");
    const id = await age(ctx, "pwd-only@example.com");
    // A hint saved a moment ago by the old rule, which counted any method: "set up".
    await ctx.db.update(appSettings).set({ value: JSON.stringify({ mfa: true, passkey: false, updatedAt: Date.now() }) }).where(eq(appSettings.key, hintKey(id)));
    clearAuthCache();
    const before = p.lookups.length;
    expect((await c.get("/api/tasks")).body.error.code).toBe("mfa_required");
    expect(p.lookups.length - before).toBe(1);
    expect(await readHint(ctx, id)).toMatchObject({ mfa: false });
    const orgId = (await c.get("/api/account/me")).body.organization.id as string;
    const view = await listWorkspaceSessions(ctx.deps, { orgId, userId: id, email: "pwd-only@example.com", role: "owner", sessionId: "s" });
    expect(view.members[0]).toMatchObject({ twoFactorEnabled: false, mfaSatisfied: false });
    // Someone else's old-rule hint that no check has corrected yet is not reported as two-step either.
    const otherId = (await ctx.db.insert(users).values({ id: "usr_old_hint", email: "old-hint@example.com", name: "Old", emailVerified: true }).returning({ id: users.id }).get()).id;
    await ctx.db.insert(appSettings).values({ key: hintKey(otherId), value: JSON.stringify({ mfa: true, passkey: false, updatedAt: Date.now() }) });
    expect((await listAuth0GuardHints(ctx.deps, [otherId])).get(otherId)?.mfa ?? false).toBe(false);
    // The way through: sign in again and add a passkey.
    const again = await signIn(ctx, "pwd-only@example.com");
    expect((await addPasskey(again)).status).toBe(201);
    expect((await again.get("/api/tasks")).status).toBe(200);
  });
});

describe("asking the provider once at a time", () => {
  it("asks once for a burst of parallel requests, leaves it to another server that holds the claim, and asks again next window after a failure", async () => {
    const p = provider({ delayMs: 200 });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...MGMT });
    const c = await signIn(ctx, "burst@example.com");
    const id = await age(ctx, "burst@example.com");
    const before = p.lookups.length;
    const burst = async (n: number) => { await Promise.all(Array.from({ length: n }, () => c.post("/api/tasks", { title: "x" }))); return p.lookups.length - before; };
    later(ctx, 30_000); // the saved "not set up" is past the blocked person's short window
    expect(await burst(20)).toBe(1);
    later(ctx, 60_000); // another server just claimed the next window
    await ctx.db.update(appSettings).set({ value: JSON.stringify({ ...(await readHint(ctx, id)), checkedAt: ctx.deps.now().getTime() }) }).where(eq(appSettings.key, hintKey(id)));
    expect(await burst(5)).toBe(1);
    p.fail = true;
    later(ctx, 90_000);
    expect(await burst(10)).toBe(2); // the holder's lookup fails...
    later(ctx, 100_000);
    expect(await burst(3)).toBe(2);
    later(ctx, 120_000);
    expect(await burst(3)).toBe(3); // ...and the next window asks again
  });

  it("asks once for a burst on the normal five minute path too", async () => {
    const p = provider({ delayMs: 200 });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...MGMT });
    const c = await signIn(ctx, "grace-burst@example.com"); // in the grace period: not blocked
    const before = p.lookups.length;
    later(ctx, 6 * 60_000);
    await Promise.all(Array.from({ length: 10 }, () => c.post("/api/tasks", { title: "x" })));
    expect(p.lookups.length - before).toBe(1);
  });

  it("never lets a failed lookup overwrite a hint that became true while it was asking", async () => {
    const p = provider({ fail: true });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    await signIn(ctx, "race-hint@example.com");
    const id = await userIdOf(ctx, "race-hint@example.com");
    const sid = (await ctx.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, id)).get())!.id;
    await ctx.db.insert(appSettings).values({ key: hintKey(id), value: JSON.stringify({ mfa: false, passkey: false, updatedAt: Date.now() - DAY }) });
    p.during = async () => { await recordAuth0SessionMfa(ctx.deps, id, sid, ["pwd", "mfa"]); }; // a sign in with a code lands meanwhile
    await getAuth0GuardHints(ctx.deps, id);
    expect(await readHint(ctx, id)).toMatchObject({ mfa: true });
  });
});

describe("a hint saved under the old rule while the provider can't answer", () => {
  it("doesn't count in the guard either, and the person still has ways through", async () => {
    const p = provider({ fail: true });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...MGMT });
    const c = await signIn(ctx, "old-hint-outage@example.com");
    const id = await age(ctx, "old-hint-outage@example.com");
    await ctx.db.insert(appSettings).values({ key: hintKey(id), value: JSON.stringify({ mfa: true, passkey: false, updatedAt: Date.now() }) })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify({ mfa: true, passkey: false, updatedAt: Date.now() }) } });
    clearAuthCache();
    expect((await c.get("/api/tasks")).body.error?.code).toBe("mfa_required");
    expect((await listAuth0GuardHints(ctx.deps, [id])).get(id)?.mfa ?? false).toBe(false); // Workspace Security agrees
    const coded = await signIn(ctx, "old-hint-outage@example.com", ["pwd", "mfa"]); // way through 1: a sign in with a code
    expect((await coded.get("/api/tasks")).status).toBe(200);
    expect(p.fail).toBe(true);
  });

  it("lets the same person through by signing in again and adding a passkey", async () => {
    provider({ fail: true });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...WALL, ...MGMT });
    const c = await signIn(ctx, "old-hint-outage2@example.com");
    const id = await age(ctx, "old-hint-outage2@example.com");
    await ctx.db.update(appSettings).set({ value: JSON.stringify({ mfa: true, passkey: false, updatedAt: Date.now() }) }).where(eq(appSettings.key, hintKey(id)));
    clearAuthCache();
    expect((await c.get("/api/tasks")).body.error?.code).toBe("mfa_required");
    const again = await signIn(ctx, "old-hint-outage2@example.com");
    expect((await addPasskey(again)).status).toBe(201);
    expect((await again.get("/api/tasks")).status).toBe(200);
  });
});

describe("Account and security's read of the provider's methods", () => {
  it("asks the provider once for parallel and repeated loads, and still shows the methods", async () => {
    const p = provider({ methods: [TOTP], delayMs: 100 });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "page@example.com");
    const before = p.lookups.length;
    const loads = await Promise.all(Array.from({ length: 15 }, () => c.get("/api/account/auth0-mfa")));
    for (const r of loads) {
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ managed: true, linked: true, managementConfigured: true, enrolled: true });
      expect(r.body.methods).toHaveLength(1);
    }
    for (let i = 0; i < 5; i++) expect((await c.get("/api/account/auth0-mfa")).body.methods).toHaveLength(1);
    expect(p.lookups.length - before).toBe(1);
    later(ctx, 11_000);
    expect((await c.get("/api/account/auth0-mfa")).body.methods).toHaveLength(1);
    expect(p.lookups.length - before).toBe(2);
  });

  it("shows a setup finished at the provider at once, and says couldn't check the same way as before", async () => {
    const p = provider();
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "page-setup@example.com");
    expect((await c.get("/api/account/auth0-mfa")).body).toMatchObject({ enrolled: false, methods: [] });
    expect((await c.post("/api/account/auth0-mfa/enroll", {})).status).toBe(200);
    p.methods = [TOTP]; // finished at the provider
    const back = await c.get("/api/account/auth0-mfa");
    expect(back.body.enrolled).toBe(true);
    expect(back.body.methods).toHaveLength(1);
    p.fail = true;
    later(ctx, 11_000);
    const failed = await c.get("/api/account/auth0-mfa");
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({ managementConfigured: true, linked: true, enrolled: true, methods: [] });
    const lookups = p.lookups.length;
    expect((await c.get("/api/account/auth0-mfa")).body).toMatchObject({ enrolled: true, methods: [] });
    expect(p.lookups.length).toBe(lookups);
  });
});

describe("deleting an account removes its saved two-step data", () => {
  const METHODS_PREFIX = "auth0_mfa_methods:";
  const SESSION_PREFIX = "auth0_mfa_session:";
  /** Seeds every kind of saved two-step row for a person (and two sessions' proofs). */
  async function seed(ctx: Ctx, id: string) {
    for (const [key, value] of [
      [hintKey(id), JSON.stringify({ mfa: true, passkey: false, updatedAt: Date.now(), v: 2 })],
      [`${METHODS_PREFIX}${id}`, JSON.stringify([{ id: "totp|1", type: "totp", name: "Phone app" }])],
      [`${SESSION_PREFIX}${id}:ses_a`, JSON.stringify({ amr: ["mfa"], recordedAt: Date.now() })],
      [`${SESSION_PREFIX}${id}:ses_b`, JSON.stringify({ amr: ["mfa"], recordedAt: Date.now() })],
    ] as const) {
      await ctx.db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
    }
  }
  const rowsOf = async (ctx: Ctx, id: string) => (await ctx.db.select({ key: appSettings.key }).from(appSettings).all())
    .map((r) => r.key).filter((k) => k === hintKey(id) || k === `${METHODS_PREFIX}${id}` || k.startsWith(`${SESSION_PREFIX}${id}:`));

  it("clears exactly one person's rows, never another's whose id starts the same", async () => {
    const ctx = await makeTestApp(IDP_ONLY);
    await seed(ctx, "usr_1");
    await seed(ctx, "usr_10");
    await ctx.db.insert(appSettings).values({ key: `${SESSION_PREFIX}usr_1x:ses_c`, value: "{}" });
    await forgetAuth0Data(ctx.deps, ["usr_1"]);
    expect(await rowsOf(ctx, "usr_1")).toEqual([]);
    expect(await rowsOf(ctx, "usr_10")).toHaveLength(4);
    expect((await ctx.db.select().from(appSettings).where(eq(appSettings.key, `${SESSION_PREFIX}usr_1x:ses_c`)).get())).toBeTruthy();
  });

  it("goes with the account when the person deletes it (signing in through the provider only)", async () => {
    provider();
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "leaving@example.com");
    const id = await userIdOf(ctx, "leaving@example.com");
    await signIn(ctx, "staying@example.com");
    const other = await userIdOf(ctx, "staying@example.com");
    await seed(ctx, id);
    await seed(ctx, other);
    const r = await c.call("DELETE", "/api/account", { confirm: "DELETE" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await ctx.db.select().from(users).where(eq(users.id, id)).get()).toBeUndefined();
    expect(await rowsOf(ctx, id)).toEqual([]);
    expect(await rowsOf(ctx, other)).toHaveLength(4);
  });

  it("goes with the account when the person deletes it with their password, and when an operator deletes it", async () => {
    const ctx = await makeTestApp({ ...IDP_ONLY, AUTH_LOCAL_PASSWORD: "on" });
    const own = new Client(ctx.app);
    await own.signup("pw-leaving@example.com");
    const ownId = await userIdOf(ctx, "pw-leaving@example.com");
    await seed(ctx, ownId);
    const r = await own.call("DELETE", "/api/account", { password: "a-strong-password", confirm: "DELETE" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await rowsOf(ctx, ownId)).toEqual([]);

    const theirs = new Client(ctx.app);
    await theirs.signup("op-deleted@example.com");
    const theirId = await userIdOf(ctx, "op-deleted@example.com");
    await seed(ctx, theirId);
    await deleteUserAccount(ctx.deps, theirId);
    expect(await rowsOf(ctx, theirId)).toEqual([]);
  });

  it("goes with an agent member's user and with purged sandbox users", async () => {
    const ctx = await makeTestApp(IDP_ONLY);
    const c = await signIn(ctx, "agent-owner@example.com");
    const me = (await c.get("/api/account/me")).body;
    const actor = { orgId: me.organization.id as string, userId: me.user.id as string, email: "agent-owner@example.com", role: "owner" as const };
    const agent = await createAgentMember(ctx.deps, actor, { name: "Helper" });
    await seed(ctx, agent.member.userId);
    await removeAgentMember(ctx.deps, actor, agent.member.userId);
    expect(await rowsOf(ctx, agent.member.userId)).toEqual([]);

    const orgId = "org_old_demo";
    await ctx.db.insert(organizations).values({ id: orgId, name: "Sandbox", slug: orgId, isDemo: true, createdAt: new Date(Date.now() - 30 * DAY) });
    await ctx.db.insert(users).values({ id: "usr_demo_1", email: "demo-1@example.com", name: "Demo", emailVerified: false });
    await ctx.db.insert(members).values({ id: "mem_demo_1", organizationId: orgId, userId: "usr_demo_1", role: "owner" });
    await seed(ctx, "usr_demo_1");
    expect(await purgeDemoWorkspaces(ctx.deps)).toBeGreaterThanOrEqual(1);
    expect(await rowsOf(ctx, "usr_demo_1")).toEqual([]);
  });

  it("doesn't let a lookup that finishes after the account is deleted write its rows back", async () => {
    const p = provider({ methods: [TOTP] });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "mid-lookup@example.com");
    const id = await userIdOf(ctx, "mid-lookup@example.com");
    p.during = async () => { await deleteUserAccount(ctx.deps, id); }; // deleted while the provider answers
    await c.get("/api/account/auth0-mfa");
    expect(await ctx.db.select().from(users).where(eq(users.id, id)).get()).toBeUndefined();
    expect(await rowsOf(ctx, id)).toEqual([]);
  });

  it("clears the saved answer when the provider account is no longer linked, and the old list when a method is removed", async () => {
    const p = provider({ methods: [TOTP, method("phone")] });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "unlinked@example.com", ["pwd", "mfa"]); // a fresh two-step sign in: may remove a method
    const id = await userIdOf(ctx, "unlinked@example.com");
    expect((await c.get("/api/account/auth0-mfa")).body.methods).toHaveLength(2);
    // A method removed while the refresh after it fails: the saved list must not keep the removed one.
    p.fail = true;
    expect((await c.del(`/api/account/auth0-mfa/${encodeURIComponent("totp|1")}`)).status).toBe(200);
    const list = await ctx.db.select().from(appSettings).where(eq(appSettings.key, `${METHODS_PREFIX}${id}`)).get();
    expect(list?.value ?? "[]").not.toContain("totp|1");
    // The provider account unlinked: the next look clears the saved answer and list.
    p.fail = false;
    await ctx.db.delete(accounts).where(eq(accounts.userId, id));
    later(ctx, 30_000);
    expect((await c.get("/api/account/auth0-mfa")).body).toMatchObject({ linked: false, enrolled: false, methods: [] });
    expect((await rowsOf(ctx, id)).filter((k) => !k.startsWith(SESSION_PREFIX))).toEqual([]);
  });
});

describe("an older lookup never overwrites a newer answer", () => {
  it("keeps a removal's newer answer when a page lookup that started earlier finishes later, for the hint and the list", async () => {
    const p = provider({ methods: [TOTP] });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "older@example.com", ["pwd", "mfa"]); // a fresh two-step sign in: may remove a method
    const id = await userIdOf(ctx, "older@example.com");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let asked!: () => void;
    const pageAsked = new Promise<void>((r) => { asked = r; });
    let first = true;
    p.during = async () => { if (first) { first = false; asked(); await gate; } };
    const page = c.get("/api/account/auth0-mfa"); // asks the provider, answer [totp] held back
    await pageAsked;
    p.methods = []; // the method is removed at the provider
    const del = await c.del(`/api/account/auth0-mfa/${encodeURIComponent("totp|1")}`);
    expect(del.status).toBe(200);
    release();
    const pageRes = await page;
    expect(JSON.stringify(pageRes.body.methods)).not.toContain("totp|1"); // it answers with the newer saved state
    expect(await readHint(ctx, id)).toMatchObject({ mfa: false });
    const list = await ctx.db.select().from(appSettings).where(eq(appSettings.key, `auth0_mfa_methods:${id}`)).get();
    expect(list?.value ?? "[]").not.toContain("totp|1");
  });
});

describe("starting a setup and removing a method at the provider are limited per person", () => {
  it("answers the normal 429 with when to retry after 10 in 10 minutes, shared by both, and leaves others alone", async () => {
    const p = provider({ methods: [TOTP, method("phone")] });
    const ctx = await makeTestApp({ ...IDP_ONLY, ...MGMT });
    const c = await signIn(ctx, "busy@example.com", ["pwd", "mfa"]);
    const tickets = () => p.lookups.length;
    for (let i = 0; i < 9; i++) expect((await c.post("/api/account/auth0-mfa/enroll", {})).status).toBe(200);
    expect((await c.del(`/api/account/auth0-mfa/${encodeURIComponent("phone|1")}`)).status).toBe(200); // the 10th change
    const enrol = await c.post("/api/account/auth0-mfa/enroll", {});
    expect(enrol.status).toBe(429);
    expect(enrol.body.error.code).toBe("rate_limited");
    expect(enrol.body.error.details?.retryAfterSeconds).toBeGreaterThan(0);
    const removal = await c.del(`/api/account/auth0-mfa/${encodeURIComponent("totp|1")}`);
    expect(removal.status).toBe(429);
    expect(tickets()).toBeGreaterThan(0);
    const other = await signIn(ctx, "calm@example.com");
    expect((await other.post("/api/account/auth0-mfa/enroll", {})).status).toBe(200);
  });
});
