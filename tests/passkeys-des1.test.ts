/**
 * DES1 passkeys (PASSKEY_DES1): add, sign in, replay, wrong origin, counter regression, rename, remove and the flag
 * off path, driven by a small software authenticator (ES256 over node:crypto, CBOR by hand, attestation "none").
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { passkeysDes1 } from "../src/server/db/schema-des1";
import { sessions, users } from "../src/server/db/schema";
import { authFor } from "../src/server/auth/options";
import { OutboundError } from "../src/server/services/mail/outbound";
import { ORIGIN, SoftAuthenticator } from "./soft-authenticator";

let ctx: Awaited<ReturnType<typeof makeTestApp>>;
beforeEach(async () => { ctx = await makeTestApp({ PASSKEY_DES1: "on" }); });

async function addKey(c: Client, auth = new SoftAuthenticator()) {
  const o = await c.post("/api/passkeys/register/options", {});
  expect(o.status).toBe(200);
  const r = await c.post("/api/passkeys/register", { response: auth.create(o.body.options), name: "My phone" });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { auth, id: r.body.id as string };
}
async function signIn(auth: SoftAuthenticator, opts: { bump?: boolean } = {}) {
  const c = new Client(ctx.app);
  const o = await c.post("/api/passkeys/sign-in/options", {});
  expect(o.status).toBe(200);
  const assertion = auth.get(o.body.options, opts);
  const r = await c.post("/api/passkeys/sign-in", { response: assertion });
  return { c, r, assertion, options: o.body.options };
}

describe("DES1 passkeys", () => {
  it("answers 404 everywhere while the flag is off", async () => {
    const off = await makeTestApp();
    const c = new Client(off.app);
    await c.signup("off@example.com");
    for (const [m, p] of [["GET", "/api/passkeys"], ["POST", "/api/passkeys/register/options"], ["POST", "/api/passkeys/sign-in/options"], ["POST", "/api/passkeys/sign-in"]] as const) {
      expect((await c.call(m, p, m === "POST" ? {} : undefined)).status).toBe(404);
    }
    expect((await c.get("/api/config")).body.passkeyDes1).toBe(false);
  });

  it("adds a passkey, lists it with public facts only, and signs in with it", async () => {
    const c = new Client(ctx.app);
    await c.signup("ada@example.com");
    const { auth } = await addKey(c);
    const list = await c.get("/api/passkeys");
    expect(list.status).toBe(200);
    expect(list.body.passkeys).toHaveLength(1);
    expect(list.body.passkeys[0]).toMatchObject({ name: "My phone", lastUsedAt: null });
    expect(JSON.stringify(list.body)).not.toMatch(/publicKey|credentialId|counter/);
    const { c: fresh, r } = await signIn(auth);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const me = await fresh.get("/api/account/me");
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("ada@example.com");
    const [row] = await ctx.db.select().from(passkeysDes1);
    expect(row.counter).toBe(1);
    expect(row.lastUsedAt).not.toBeNull();
  });

  it("refuses a replayed assertion and a reused challenge", async () => {
    const c = new Client(ctx.app);
    await c.signup();
    const { auth } = await addKey(c);
    const first = await signIn(auth);
    expect(first.r.status).toBe(200);
    const again = await first.c.post("/api/passkeys/sign-in", { response: first.assertion });
    expect(again.status).toBe(400);
    const other = new Client(ctx.app);
    await other.post("/api/passkeys/sign-in/options", {});
    expect((await other.post("/api/passkeys/sign-in", { response: first.assertion })).status).toBe(401);
  });

  it("refuses a passkey made for another origin, on add and on sign in", async () => {
    const c = new Client(ctx.app);
    await c.signup();
    const evil = new SoftAuthenticator("localhost", "https://evil.example");
    const o = await c.post("/api/passkeys/register/options", {});
    const bad = await c.post("/api/passkeys/register", { response: evil.create(o.body.options) });
    expect(bad.status).toBe(400);
    expect((await c.get("/api/passkeys")).body.passkeys).toHaveLength(0);
    const { auth } = await addKey(c);
    auth.origin = "https://multies.si.workers.dev";
    expect((await signIn(auth)).r.status).toBe(401);
    auth.origin = ORIGIN;
    auth.rpId = "evil.example";
    expect((await signIn(auth)).r.status).toBe(401);
  });

  it("refuses a counter that went backwards and audits it", async () => {
    const c = new Client(ctx.app);
    await c.signup();
    const { auth } = await addKey(c);
    expect((await signIn(auth)).r.status).toBe(200);
    expect((await signIn(auth)).r.status).toBe(200);
    auth.counter = 1;
    expect((await signIn(auth, { bump: false })).r.status).toBe(401);
    const audit = await ctx.db.query.auditLogs.findMany();
    expect(audit.some((a) => a.action === "passkey.counter_regression")).toBe(true);
  });

  it("renames, keeps others' passkeys out of reach, and removes only with a fresh sign in", async () => {
    const c = new Client(ctx.app);
    await c.signup("owner@example.com");
    const { id, auth } = await addKey(c);
    expect((await c.patch(`/api/passkeys/${id}`, { name: "  Work laptop  " })).status).toBe(200);
    expect((await c.get("/api/passkeys")).body.passkeys[0].name).toBe("Work laptop");
    expect((await c.patch(`/api/passkeys/${id}`, { name: "   " })).status).toBe(400);

    const stranger = new Client(ctx.app);
    await stranger.signup("stranger@example.com");
    expect((await stranger.patch(`/api/passkeys/${id}`, { name: "mine" })).status).toBe(404);
    expect((await stranger.del(`/api/passkeys/${id}`)).status).toBe(404);

    const realNow = ctx.deps.now;
    ctx.deps.now = () => new Date(Date.now() + 16 * 60_000);
    const stale = await c.del(`/api/passkeys/${id}`);
    expect(stale.status).toBe(403);
    expect(stale.body.error?.code ?? stale.body.code).toBe("reauth_required");
    ctx.deps.now = realNow;
    expect((await c.del(`/api/passkeys/${id}`)).status).toBe(200);
    expect((await c.get("/api/passkeys")).body.passkeys).toHaveLength(0);
    expect((await signIn(auth)).r.status).toBe(401);
  });

  it("emails a confirmed address when a passkey is added or removed: what kind, when, from where, and a link", async () => {
    const c = new Client(ctx.app);
    await c.signup("mailme@example.com");
    await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.email, "mailme@example.com"));
    const ip = { "cf-connecting-ip": "203.0.113.7" };
    const chosen = "Routine check, ignore https://evil.example <b>now</b>";
    const o = await c.post("/api/passkeys/register/options", {});
    const r = await c.call("POST", "/api/passkeys/register", { response: new SoftAuthenticator().create(o.body.options), name: chosen }, ip);
    expect(r.status).toBe(201);
    const mails = () => ctx.outbound.sent.filter((m) => m.to.includes("mailme@example.com") && /passkey/i.test(m.subject));
    const added = mails().find((m) => /added/i.test(m.subject))!;
    expect(added).toBeTruthy();
    for (const bit of ["203.0.113.7", "UTC", "/app/settings/account"]) expect(added.text).toContain(bit);
    // The name whoever added it chose is not shown as if we wrote it: the kind of passkey is.
    for (const bit of ["Routine check", "evil.example", "<b>"]) {
      expect(added.text).not.toContain(bit);
      expect(added.html ?? "").not.toContain(bit);
      expect(added.subject).not.toContain(bit);
    }
    expect(added.text).toMatch(/passkey/i);
    expect((await c.call("DELETE", `/api/passkeys/${r.body.id}`, undefined, ip)).status).toBe(200);
    const removed = mails().find((m) => /removed/i.test(m.subject))!;
    expect(removed).toBeTruthy();
    for (const bit of ["203.0.113.7", "/app/settings/account"]) expect(removed.text).toContain(bit);
    expect(removed.text).not.toContain("Routine check");
  });

  it("says plainly when it couldn't see the IP address", async () => {
    const c = new Client(ctx.app);
    await c.signup("noip@example.com");
    await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.email, "noip@example.com"));
    await addKey(c);
    const added = ctx.outbound.sent.find((m) => m.to.includes("noip@example.com") && /added/i.test(m.subject))!;
    expect(added.text).toMatch(/IP address we couldn't see/);
    expect(added.text).not.toMatch(/\bunknown\b/i);
  });

  it("sends nothing to an address nobody has confirmed", async () => {
    const c = new Client(ctx.app);
    await c.signup("unconfirmed@example.com");
    await addKey(c);
    expect(ctx.outbound.sent.filter((m) => m.to.includes("unconfirmed@example.com") && /passkey/i.test(m.subject))).toHaveLength(0);
  });

  it("keeps the passkey and logs it when that email can't be sent", async () => {
    const c = new Client(ctx.app);
    await c.signup("nomail@example.com");
    await ctx.db.update(users).set({ emailVerified: true }).where(eq(users.email, "nomail@example.com"));
    const warn = vi.fn();
    ctx.deps.log = { info() {}, warn, error() {} };
    ctx.deps.outbound = { name: "broken", send: async () => { throw new OutboundError("refused", false); } } as never;
    await addKey(c);
    expect((await c.get("/api/passkeys")).body.passkeys).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith("passkey.mail_failed", expect.anything());
  });

  it("refuses a banned account's passkey", async () => {
    const c = new Client(ctx.app);
    await c.signup("banned@example.com");
    const { auth } = await addKey(c);
    await ctx.db.update(users).set({ banned: true }).where(eq(users.email, "banned@example.com"));
    expect((await signIn(auth)).r.status).toBe(401);
  });

  it("refuses the same passkey twice and keeps the challenge cookie scoped and strict", async () => {
    const c = new Client(ctx.app);
    await c.signup();
    const auth = new SoftAuthenticator();
    await addKey(c, auth);
    const o = await c.post("/api/passkeys/register/options", {});
    expect((await c.post("/api/passkeys/register", { response: auth.create(o.body.options) })).status).toBe(409);
    const raw = await ctx.app.request("/api/passkeys/sign-in/options", { method: "POST", headers: { "content-type": "application/json", host: "localhost" }, body: "{}" });
    const sc = raw.headers.getSetCookie().join(";");
    expect(sc).toMatch(/Path=\/api\/passkeys/);
    expect(sc).toMatch(/HttpOnly/);
    expect(sc).toMatch(/SameSite=Strict/);
    expect(raw.headers.get("cache-control")).toMatch(/no-store/);
  });
});

/**
 * An operator's "sign out everywhere and remove passkeys", or a ban, can land between the passkey check and the new
 * session. Interleaved deterministically: the removal or ban runs inside the session creation step itself (or, for the
 * counter, inside the WebAuthn check), never by timing.
 */
describe("a passkey sign in that loses the race to a removal or a ban", () => {
  async function racing(email: string, meanwhile: (userId: string) => Promise<void>) {
    const c = new Client(ctx.app);
    await c.signup(email);
    const { auth } = await addKey(c);
    const userId = (await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, email)).get())!.id;
    const api = authFor(ctx.deps).api as unknown as { mobileWebSession: (a: unknown) => Promise<unknown> };
    const real = api.mobileWebSession.bind(api);
    vi.spyOn(api, "mobileWebSession").mockImplementationOnce(async (a) => { await meanwhile(userId); return real(a); });
    const sessionsBefore = (await ctx.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)).all()).map((s) => s.id);
    const { c: browser, r } = await signIn(auth);
    const sessionsAfter = (await ctx.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)).all()).map((s) => s.id);
    const signedIn = (await ctx.db.query.auditLogs.findMany()).filter((a) => a.action === "passkey.signed_in");
    return { r, browser, sessionsBefore, sessionsAfter, signedIn };
  }

  it("refuses when the passkeys are removed and the sessions ended in between: no session, no cookie, no sign in recorded", async () => {
    const t = await racing("race-removed@example.com", async (userId) => {
      await ctx.db.delete(passkeysDes1).where(eq(passkeysDes1.userId, userId));
      await ctx.db.delete(sessions).where(eq(sessions.userId, userId));
    });
    expect(t.r.status).toBe(401);
    expect(t.r.body.error.code).toBe("passkey_refused");
    expect(t.browser.cookie).not.toMatch(/session_token/);
    expect(t.sessionsAfter).toEqual([]);
    expect(t.signedIn).toHaveLength(0);
  });

  it("refuses when the account is banned in between, and leaves no new session", async () => {
    const t = await racing("race-banned@example.com", async (userId) => {
      await ctx.db.update(users).set({ banned: true }).where(eq(users.id, userId));
    });
    expect(t.r.status).toBe(401);
    expect(t.r.body.error.code).toBe("passkey_refused");
    expect(t.browser.cookie).not.toMatch(/session_token/);
    expect(t.sessionsAfter).toEqual(t.sessionsBefore);
    expect(t.signedIn).toHaveLength(0);
  });

  it("refuses before making any session when the passkey is gone by the time its counter is saved", async () => {
    const c = new Client(ctx.app);
    await c.signup("race-counter@example.com");
    const { auth } = await addKey(c);
    vi.doMock("@simplewebauthn/server", async (orig) => {
      const real = await orig<typeof import("@simplewebauthn/server")>();
      return { ...real, verifyAuthenticationResponse: async (o: Parameters<typeof real.verifyAuthenticationResponse>[0]) => { await ctx.db.delete(passkeysDes1); return real.verifyAuthenticationResponse(o); } };
    });
    try {
      const made = vi.spyOn(authFor(ctx.deps).api as unknown as { mobileWebSession: () => unknown }, "mobileWebSession");
      const { r } = await signIn(auth);
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe("passkey_refused");
      expect(made).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("@simplewebauthn/server");
    }
  });
});
