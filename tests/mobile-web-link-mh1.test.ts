import { describe, it, expect, afterEach, vi } from "vitest";
import { and, eq, ne } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { safeNext, newWebLinkCode, isWellFormedCode, webLinkIdentifier, WEB_LINK_TTL_SECONDS } from "@/server/auth/mobile-web-link";
import { scrubEvent } from "@/shared/sentry-scrub";
import { members, operatorImpersonations, organizations, sessions, users, verifications } from "@/server/db/schema";
import { RATE_LIMITS } from "@/server/lib/rate-limit";
import { authFor } from "@/server/auth/options";
import { revokeAllUserSessions } from "@/server/services/console/users";
import { newId } from "@/server/lib/crypto";
import { API_CSP } from "@/server/lib/security-headers";

const ON = { MOBILE_WEB_LINK: "on" };

async function setup(env: Record<string, string> = ON) {
  const t = await makeTestApp(env);
  const phone = new Client(t.app);
  const email = await phone.signup();
  const me = (await phone.get("/api/account/me")).body;
  return { ...t, phone, email, me };
}

/** One raw request (no cookie jar), as the in app browser makes it. */
function open(app: { request: (p: string, i?: RequestInit) => Response | Promise<Response> }, path: string, cookie?: string) {
  return app.request(path, { headers: { host: "localhost", ...(cookie ? { cookie } : {}) }, redirect: "manual" });
}

function sessionCookie(res: Response): string | null {
  const sc = res.headers.getSetCookie().find((c) => /session_token=/.test(c));
  return sc ? sc.split(";")[0] : null;
}

afterEach(() => vi.restoreAllMocks());

describe("MH1 safe next", () => {
  it("keeps relative paths inside the web app and /web/app bridge", () => {
    expect(safeNext("/app")).toBe("/app");
    expect(safeNext("/app/docs")).toBe("/app/docs");
    expect(safeNext("/app/contacts/people?tab=all#top")).toBe("/app/contacts/people?tab=all#top");
    expect(safeNext("/web/app/meetings/m1?join=1")).toBe("/web/app/meetings/m1?join=1");
  });
  it.each([
    ["missing", undefined], ["empty", ""], ["other path", "/admin"], ["prefix trick", "/application"], ["protocol relative", "//evil.example/app/"],
    ["web non-app", "/web/admin"], ["web traversal", "/web/app/../admin"],
    ["double slash inside", "/app//evil.example"], ["scheme", "https://evil.example/app/x"], ["javascript scheme", "javascript:alert(1)"],
    ["backslash", "/app/\\evil.example"], ["leading backslash", "\\\\evil.example/app"], ["encoded slash", "/app/%2f%2fevil.example"],
    ["encoded backslash", "/app/%5cevil.example"], ["double encoded slash", "/app/%252f%252fevil.example"], ["tab", "/app/\tx"],
    ["newline", "/app/\nx"], ["null", "/app/\u0000x"], ["dot dot out", "/app/../admin"], ["encoded dot dot", "/app/%2e%2e/admin"],
    ["bad encoding", "/app/%zz"], ["too long", "/app/" + "a".repeat(3000)], ["not a string", 42],
  ])("refuses %s", (_name, raw) => {
    expect(safeNext(raw)).toBe("/app");
  });
});

describe("MH1 codes", () => {
  it("are 256 random bits in base64url and stored as a hash", async () => {
    const a = newWebLinkCode(), b = newWebLinkCode();
    expect(isWellFormedCode(a)).toBe(true);
    expect(a).not.toBe(b);
    const id = await webLinkIdentifier(a);
    expect(id).toMatch(/^mwl:[0-9a-f]{64}$/);
    expect(id).not.toContain(a);
    expect(WEB_LINK_TTL_SECONDS).toBe(60);
  });
});

describe("MH1 app to web sign in handoff", () => {
  it("answers 404 on both paths while the flag is off", async () => {
    const { app, phone } = await setup({});
    expect((await phone.post("/api/auth/mobile/web-link")).status).toBe(404);
    expect((await open(app, "/auth/mobile/web?code=" + newWebLinkCode())).status).toBe(404);
  });

  it("needs the app session to make a code", async () => {
    const { app } = await setup();
    expect((await new Client(app).post("/api/auth/mobile/web-link")).status).toBe(401);
  });

  it("signs the browser in as the same person and workspace, once, with safe headers", async () => {
    const { app, db, phone, me } = await setup();
    const r = await phone.post("/api/auth/mobile/web-link");
    expect(r.status).toBe(200);
    expect(r.body.expires_in).toBe(60);
    const code = r.body.code as string;
    expect(isWellFormedCode(code)).toBe(true);
    // Only the hash is at rest.
    const rows = await db.select().from(verifications).all();
    expect(rows.some((x) => x.identifier.includes(code) || x.value.includes(code))).toBe(false);
    const ident = await webLinkIdentifier(code);
    expect(rows.filter((x) => x.identifier === ident)).toHaveLength(1);

    const res = await open(app, `/auth/mobile/web?code=${code}&next=${encodeURIComponent("/app/docs")}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/app/docs");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-security-policy")).toBe(API_CSP);
    const sc = res.headers.getSetCookie().find((c) => /session_token=/.test(c))!;
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/SameSite=Lax/i);
    expect(sc).toMatch(/Path=\//);
    const web = await app.request("/api/account/me", { headers: { host: "localhost", cookie: sessionCookie(res)! } });
    expect(web.status).toBe(200);
    const webMe = await web.json();
    expect(webMe.user?.id ?? webMe.id).toBe(me.user?.id ?? me.id);

    // Single use.
    const again = await open(app, `/auth/mobile/web?code=${code}&next=/app/docs`);
    expect(again.status).toBe(302);
    expect(again.headers.get("location")).toBe("/login");
    expect(sessionCookie(again)).toBeNull();
    expect(again.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("refuses an expired code (61 s) and burns it", async () => {
    const { app, db, phone } = await setup();
    const code = (await phone.post("/api/auth/mobile/web-link")).body.code as string;
    const real = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(real + 61_000);
    const res = await open(app, `/auth/mobile/web?code=${code}`);
    expect(res.headers.get("location")).toBe("/login");
    expect(sessionCookie(res)).toBeNull();
    vi.restoreAllMocks();
    expect(await db.select().from(verifications).where(eq(verifications.identifier, await webLinkIdentifier(code))).get()).toBeUndefined();
  });

  it("burns the code on the first attempt even when that attempt fails", async () => {
    const { app, db, phone, me } = await setup();
    const userId = me.user?.id ?? me.id;
    const code = (await phone.post("/api/auth/mobile/web-link")).body.code as string;
    const member = await db.select().from(members).where(eq(members.userId, userId)).get();
    await db.delete(members).where(eq(members.id, member!.id));
    const first = await open(app, `/auth/mobile/web?code=${code}`);
    expect(first.headers.get("location")).toBe("/login");
    expect(sessionCookie(first)).toBeNull();
    await db.insert(members).values(member!);
    const second = await open(app, `/auth/mobile/web?code=${code}`);
    expect(second.headers.get("location")).toBe("/login");
    expect(sessionCookie(second)).toBeNull();
  });

  it("refuses a code bound to a person who is not in the bound workspace", async () => {
    const { app, db, phone } = await setup();
    const code = (await phone.post("/api/auth/mobile/web-link")).body.code as string;
    const other = new Client(app);
    await other.signup();
    const otherId = ((await other.get("/api/account/me")).body as { user?: { id: string }; id?: string });
    const ident = await webLinkIdentifier(code);
    const row = await db.select().from(verifications).where(eq(verifications.identifier, ident)).get();
    const bound = JSON.parse(row!.value);
    await db.update(verifications).set({ value: JSON.stringify({ ...bound, u: otherId.user?.id ?? otherId.id }) }).where(eq(verifications.identifier, ident));
    const res = await open(app, `/auth/mobile/web?code=${code}`);
    expect(res.headers.get("location")).toBe("/login");
    expect(sessionCookie(res)).toBeNull();
  });

  it("opens the bound workspace and keeps the source session's age and sign in method", async () => {
    const { app, db, phone, me } = await setup();
    const userId = me.user?.id ?? me.id;
    const appSession = await db.select().from(sessions).where(eq(sessions.userId, userId)).get();
    const boundOrg = appSession!.activeOrganizationId!;
    const old = new Date(Date.now() - 3600_000);
    await db.update(sessions).set({ createdAt: old }).where(eq(sessions.id, appSession!.id));
    const code = (await phone.post("/api/auth/mobile/web-link")).body.code as string;
    // The person then moves to another workspace on the phone; the code stays bound to the first.
    const orgB = newId("org");
    await db.insert(organizations).values({ id: orgB, name: "Other", slug: orgB });
    await db.insert(members).values({ id: newId("mem"), organizationId: orgB, userId, role: "owner" });
    await db.update(sessions).set({ activeOrganizationId: orgB, updatedAt: new Date() }).where(eq(sessions.id, appSession!.id));
    const res = await open(app, `/auth/mobile/web?code=${code}&next=/app/home`);
    expect(res.headers.get("location")).toBe("/app/home");
    const created = await db.select().from(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, appSession!.id))).get();
    expect(created!.activeOrganizationId).toBe(boundOrg);
    expect(created!.createdAt.getTime()).toBe(old.getTime());
    expect(created!.loginMethod).toBe(appSession!.loginMethod ?? "email");
  });

  it("answers the app's {next} with a ready link on our own origin that works once", async () => {
    const { app, phone } = await setup();
    const r = await phone.post("/api/auth/mobile/web-link", { next: "/app/expenses?tab=mine" });
    expect(r.status).toBe(200);
    const u = new URL(r.body.url as string);
    expect(u.protocol).toMatch(/^https?:$/);
    expect(u.pathname).toBe("/auth/mobile/web");
    expect(u.searchParams.get("code")).toBe(r.body.code);
    expect(u.searchParams.get("next")).toBe("/app/expenses?tab=mine");
    const res = await open(app, `${u.pathname}${u.search}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/app/expenses?tab=mine");
    expect(sessionCookie(res)).not.toBeNull();
    const again = await open(app, `${u.pathname}${u.search}`);
    expect(again.headers.get("location")).toBe("/login");
    const evil = await phone.post("/api/auth/mobile/web-link", { next: "https://evil.example/app" });
    expect(new URL(evil.body.url as string).searchParams.get("next")).toBe("/app");
    const bare = await phone.post("/api/auth/mobile/web-link");
    expect(new URL(bare.body.url as string).searchParams.get("next")).toBe("/app");
  });

  it("sends a bad next to /app", async () => {
    const { app, phone } = await setup();
    const code = (await phone.post("/api/auth/mobile/web-link")).body.code as string;
    const res = await open(app, `/auth/mobile/web?code=${code}&next=${encodeURIComponent("//evil.example/app/x")}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/app");
    expect(sessionCookie(res)).not.toBeNull();
  });

  it("refuses a malformed code without touching the store", async () => {
    const { app } = await setup();
    for (const bad of ["", "short", "x".repeat(44), "a".repeat(42) + "!"]) {
      const res = await open(app, `/auth/mobile/web?code=${encodeURIComponent(bad)}`);
      expect(res.headers.get("location")).toBe("/login");
    }
  });

  it("refuses an operator's view as session", async () => {
    const { db, phone, me } = await setup();
    await db.insert(users).values({ id: "usr_operator", email: "operator@ops.test", name: "Op", emailVerified: true, role: "ops_admin" });
    await db.update(sessions).set({ impersonatedBy: "usr_operator" }).where(eq(sessions.userId, me.user?.id ?? me.id));
    // OPS1 impersonation: an impersonated session is only usable with its operator_impersonations row (else it reads as signed out).
    const s = (await db.select().from(sessions).where(eq(sessions.userId, me.user?.id ?? me.id)).get())!;
    await db.insert(operatorImpersonations).values({ id: "imp_test", operatorUserId: "usr_operator", targetUserId: s.userId, sessionId: s.id, mode: "act", reason: "test", startedAt: new Date(), expiresAt: new Date(Date.now() + 30 * 60_000) });
    expect((await phone.post("/api/auth/mobile/web-link")).status).toBe(403);
  });

  it("refuses a banned person", async () => {
    const { app, db, phone, me } = await setup();
    const code = (await phone.post("/api/auth/mobile/web-link")).body.code as string;
    await db.update(users).set({ banned: true }).where(eq(users.id, me.user?.id ?? me.id));
    const res = await open(app, `/auth/mobile/web?code=${code}`);
    expect(res.headers.get("location")).toBe("/login");
    expect(sessionCookie(res)).toBeNull();
  });

  it("rate limits new codes per person and redeems per address", async () => {
    const { app, phone } = await setup();
    let last = 0;
    for (let i = 0; i <= RATE_LIMITS.handoff; i++) last = (await phone.post("/api/auth/mobile/web-link")).status;
    expect(last).toBe(429);
    // PRIV1b (P33): malformed codes never reach the limiter (no write); well formed ones count, and a limited redeem
    // goes back to sign in (the code is burned all the same).
    let lastGet: string | null = null;
    for (let i = 0; i <= RATE_LIMITS.handoff; i++) lastGet = (await open(app, `/auth/mobile/web?code=${"b".repeat(40)}${String(i).padStart(3, "0")}`)).headers.get("location");
    expect(lastGet).toBe("/login?error=rate_limited");
  });

  it("never writes the code into a log line", async () => {
    const { app, deps, phone } = await setup();
    const lines: string[] = [];
    const rec = (level: string) => (msg: string, fields?: Record<string, unknown>) => { lines.push(`${level} ${msg} ${JSON.stringify(fields ?? {})}`); };
    const logger = { debug: rec("debug"), info: rec("info"), warn: rec("warn"), error: rec("error"), child: () => logger };
    (deps as { log: unknown }).log = logger;
    const code = (await phone.post("/api/auth/mobile/web-link")).body.code as string;
    await open(app, `/auth/mobile/web?code=${code}&next=/app/docs`);
    await open(app, `/auth/mobile/web?code=${code}&next=/app/docs`);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(code);
  });

  it("scrubs the code from error reports", () => {
    const code = newWebLinkCode();
    const url = `https://multies.example/auth/mobile/web?code=${code}&next=/app/docs`;
    const e = scrubEvent({
      message: `failed ${url}`,
      request: { url, query_string: `code=${code}` },
      exception: { values: [{ value: `boom at ${url}` }] },
      breadcrumbs: [{ message: `nav ${url}`, data: { url, to: url } }],
      extra: { where: url },
    } as never);
    expect(JSON.stringify(e)).not.toContain(code);
  });

  it("redirects browser-owned call & file paths to /web/app/... so OS Universal/App Links never bounce back", async () => {
    const { app, phone } = await setup();
    const r = await phone.post("/api/auth/mobile/web-link", { next: "/app/meetings/mtg_1?join=1" });
    const res = await open(app, `/auth/mobile/web?code=${r.body.code}&next=${encodeURIComponent("/app/meetings/mtg_1?join=1")}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/web/app/meetings/mtg_1?join=1");
    expect(sessionCookie(res)).not.toBeNull();
  });
});

/**
 * A browser already signed in as the same person, more recently than the phone (they signed in again in the in app
 * browser, say, then closed it before adding a passkey): the handoff keeps that session instead of replacing it with
 * one stamped with the phone's older sign in time, which would ask them to sign in again every time.
 */
describe("MH1 handoff into a browser already signed in as the same person", () => {
  const HOUR = 3600_000;
  async function twoSessions(o: { phoneAgeMs: number; browserAgeMs: number }) {
    const t = await setup();
    const userId = (t.me.user?.id ?? t.me.id) as string;
    const phoneSession = (await t.db.select().from(sessions).where(eq(sessions.userId, userId)).get())!;
    const browser = new Client(t.app);
    expect((await browser.login(t.email)).status).toBe(200);
    const browserSession = (await t.db.select().from(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, phoneSession.id))).get())!;
    await t.db.update(sessions).set({ createdAt: new Date(Date.now() - o.phoneAgeMs) }).where(eq(sessions.id, phoneSession.id));
    await t.db.update(sessions).set({ createdAt: new Date(Date.now() - o.browserAgeMs) }).where(eq(sessions.id, browserSession.id));
    const boundOrg = phoneSession.activeOrganizationId!;
    return { ...t, userId, phoneSession, browser, browserSession, boundOrg };
  }
  const sessionRows = (t: { db: Awaited<ReturnType<typeof setup>>["db"] }, userId: string) => t.db.select().from(sessions).where(eq(sessions.userId, userId)).all();

  it("keeps the newer session as it is, opens the bound workspace, and the code still works once", async () => {
    const t = await twoSessions({ phoneAgeMs: HOUR, browserAgeMs: 60_000 });
    const orgB = newId("org");
    await t.db.insert(organizations).values({ id: orgB, name: "Other", slug: orgB });
    await t.db.insert(members).values({ id: newId("mem"), organizationId: orgB, userId: t.userId, role: "owner" });
    await t.db.update(sessions).set({ activeOrganizationId: orgB }).where(eq(sessions.id, t.browserSession.id)); // the browser was elsewhere
    const before = (await t.db.select().from(sessions).where(eq(sessions.id, t.browserSession.id)).get())!;
    const code = (await t.phone.post("/api/auth/mobile/web-link")).body.code as string;
    const res = await open(t.app, `/auth/mobile/web?code=${code}&next=/app/settings/account`, t.browser.cookie);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/app/settings/account");
    expect(sessionCookie(res)).toBeNull(); // no new session for this browser
    expect(await sessionRows(t, t.userId)).toHaveLength(2);
    const after = (await t.db.select().from(sessions).where(eq(sessions.id, t.browserSession.id)).get())!;
    expect(after.createdAt.getTime()).toBe(before.createdAt.getTime()); // never made to look newer (or older)
    expect(after.loginMethod).toBe(before.loginMethod);
    expect(after.activeOrganizationId).toBe(t.boundOrg);
    const me = await t.app.request("/api/account/me", { headers: { host: "localhost", cookie: t.browser.cookie } });
    expect((await me.json()).organization.id).toBe(t.boundOrg);
    const again = await open(t.app, `/auth/mobile/web?code=${code}&next=/app/settings/account`, t.browser.cookie);
    expect(again.headers.get("location")).toBe("/login");
  });

  it("replaces it as before when the browser's session is older than the phone's", async () => {
    const t = await twoSessions({ phoneAgeMs: HOUR, browserAgeMs: 2 * HOUR });
    const code = (await t.phone.post("/api/auth/mobile/web-link")).body.code as string;
    const res = await open(t.app, `/auth/mobile/web?code=${code}&next=/app/docs`, t.browser.cookie);
    expect(res.headers.get("location")).toBe("/app/docs");
    expect(sessionCookie(res)).not.toBeNull();
    const rows = await sessionRows(t, t.userId);
    expect(rows).toHaveLength(3);
    const made = rows.find((r) => r.id !== t.phoneSession.id && r.id !== t.browserSession.id)!;
    const phoneNow = rows.find((r) => r.id === t.phoneSession.id)!;
    expect(made.createdAt.getTime()).toBe(phoneNow.createdAt.getTime()); // the phone's age, as before
  });

  it("replaces an impersonation session as before", async () => {
    const t = await twoSessions({ phoneAgeMs: HOUR, browserAgeMs: 60_000 });
    await t.db.update(sessions).set({ impersonatedBy: t.userId }).where(eq(sessions.id, t.browserSession.id));
    const code = (await t.phone.post("/api/auth/mobile/web-link")).body.code as string;
    const res = await open(t.app, `/auth/mobile/web?code=${code}&next=/app/docs`, t.browser.cookie);
    expect(res.headers.get("location")).toBe("/app/docs");
    expect(sessionCookie(res)).not.toBeNull();
    expect(await sessionRows(t, t.userId)).toHaveLength(3);
  });

  it("replaces it as before when keeping it would change what a workspace that requires SSO allows", async () => {
    const t = await twoSessions({ phoneAgeMs: HOUR, browserAgeMs: 60_000 });
    await t.db.update(members).set({ role: "admin" }).where(and(eq(members.userId, t.userId), eq(members.organizationId, t.boundOrg)));
    await t.db.update(organizations).set({ requireSso: true }).where(eq(organizations.id, t.boundOrg));
    await t.db.update(sessions).set({ loginMethod: "auth0" }).where(eq(sessions.id, t.phoneSession.id)); // the phone used SSO
    await t.db.update(sessions).set({ loginMethod: "email" }).where(eq(sessions.id, t.browserSession.id)); // this browser a password
    const code = (await t.phone.post("/api/auth/mobile/web-link")).body.code as string;
    const res = await open(t.app, `/auth/mobile/web?code=${code}&next=/app/docs`, t.browser.cookie);
    expect(res.headers.get("location")).toBe("/app/docs");
    expect(sessionCookie(res)).not.toBeNull();
    const made = (await sessionRows(t, t.userId)).find((r) => r.id !== t.phoneSession.id && r.id !== t.browserSession.id)!;
    expect(made.loginMethod).toBe("auth0");
    expect((await t.db.select().from(sessions).where(eq(sessions.id, t.browserSession.id)).get())!.loginMethod).toBe("email");
  });

  it("refuses as before when the person is no longer in the bound workspace, and leaves the browser's session alone", async () => {
    const t = await twoSessions({ phoneAgeMs: HOUR, browserAgeMs: 60_000 });
    const orgB = newId("org");
    await t.db.insert(organizations).values({ id: orgB, name: "Other", slug: orgB });
    await t.db.insert(members).values({ id: newId("mem"), organizationId: orgB, userId: t.userId, role: "owner" });
    await t.db.update(sessions).set({ activeOrganizationId: orgB }).where(eq(sessions.id, t.browserSession.id));
    const code = (await t.phone.post("/api/auth/mobile/web-link")).body.code as string;
    await t.db.delete(members).where(and(eq(members.userId, t.userId), eq(members.organizationId, t.boundOrg)));
    const res = await open(t.app, `/auth/mobile/web?code=${code}&next=/app/docs`, t.browser.cookie);
    expect(res.headers.get("location")).toBe("/login");
    expect((await t.db.select().from(sessions).where(eq(sessions.id, t.browserSession.id)).get())!.activeOrganizationId).toBe(orgB);
  });
});

describe("MH1 handoff, SSO the other way round", () => {
  it("replaces as before when the browser used SSO but the phone didn't, in a workspace that requires it", async () => {
    const t = await setup();
    const userId = (t.me.user?.id ?? t.me.id) as string;
    const phoneSession = (await t.db.select().from(sessions).where(eq(sessions.userId, userId)).get())!;
    const browser = new Client(t.app);
    expect((await browser.login(t.email)).status).toBe(200);
    const browserSession = (await t.db.select().from(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, phoneSession.id))).get())!;
    await t.db.update(sessions).set({ createdAt: new Date(Date.now() - 3600_000), loginMethod: "email" }).where(eq(sessions.id, phoneSession.id));
    await t.db.update(sessions).set({ createdAt: new Date(Date.now() - 60_000), loginMethod: "auth0" }).where(eq(sessions.id, browserSession.id));
    const code = (await t.phone.post("/api/auth/mobile/web-link")).body.code as string; // before the workspace required SSO
    const org = phoneSession.activeOrganizationId!;
    await t.db.update(members).set({ role: "admin" }).where(and(eq(members.userId, userId), eq(members.organizationId, org)));
    await t.db.update(organizations).set({ requireSso: true }).where(eq(organizations.id, org));
    const res = await open(t.app, `/auth/mobile/web?code=${code}&next=/app/docs`, browser.cookie);
    expect(res.headers.get("location")).toBe("/app/docs");
    expect(sessionCookie(res)).not.toBeNull();
    const made = (await t.db.select().from(sessions).where(eq(sessions.userId, userId)).all()).find((r) => r.id !== phoneSession.id && r.id !== browserSession.id)!;
    expect(made.loginMethod).toBe("email");
    expect((await t.db.select().from(sessions).where(eq(sessions.id, browserSession.id)).get())!.loginMethod).toBe("auth0");
  });
});

/**
 * A code is tied to the phone session it was made from: signing that session out (alone or everywhere) before the
 * code is used, or while it is being used, leaves no web session and no cookie, and lands on the usual expired result.
 */
describe("MH1 handoff code tied to the phone session it came from", () => {
  async function minted() {
    const t = await setup();
    const userId = (t.me.user?.id ?? t.me.id) as string;
    const phoneSession = (await t.db.select().from(sessions).where(eq(sessions.userId, userId)).get())!;
    const code = (await t.phone.post("/api/auth/mobile/web-link")).body.code as string;
    const rows = async () => (await t.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)).all()).map((s) => s.id);
    return { ...t, userId, phoneSession, code, rows };
  }
  const refusedLikeExpired = (res: Response) => {
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
    expect(sessionCookie(res)).toBeNull();
  };

  it("refuses once the phone signed that session out", async () => {
    const t = await minted();
    expect((await t.phone.post("/api/auth/sign-out", {})).status).toBe(200);
    refusedLikeExpired(await open(t.app, `/auth/mobile/web?code=${t.code}&next=/app/docs`));
    expect(await t.rows()).toEqual([]);
  });

  it.each([false, true])("refuses after an operator signs the person out everywhere (removing passkeys: %s)", async (removePasskeys) => {
    const t = await minted();
    await revokeAllUserSessions(t.deps, t.userId, { userId: "op", email: null }, { removePasskeys, reason: "takeover" });
    refusedLikeExpired(await open(t.app, `/auth/mobile/web?code=${t.code}&next=/app/docs`));
    expect(await t.rows()).toEqual([]);
  });

  it("refuses when the phone session is signed out while the code is being used, leaving no web session", async () => {
    const t = await minted();
    const api = authFor(t.deps).api as unknown as { mobileWebSession: (a: unknown) => Promise<unknown> };
    const real = api.mobileWebSession.bind(api);
    vi.spyOn(api, "mobileWebSession").mockImplementationOnce(async (a) => {
      await t.db.delete(sessions).where(eq(sessions.userId, t.userId)); // sign out everywhere lands mid redeem
      return real(a);
    });
    refusedLikeExpired(await open(t.app, `/auth/mobile/web?code=${t.code}&next=/app/docs`));
    expect(await t.rows()).toEqual([]);
  });

  it("refuses when the phone session has expired, and a code made before this change (no session in it)", async () => {
    const t = await minted();
    await t.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.id, t.phoneSession.id));
    refusedLikeExpired(await open(t.app, `/auth/mobile/web?code=${t.code}&next=/app/docs`));

    const u = await minted();
    const legacy = newWebLinkCode();
    await u.db.insert(verifications).values({
      id: newId("vrf"), identifier: await webLinkIdentifier(legacy), expiresAt: new Date(Date.now() + 60_000),
      value: JSON.stringify({ u: u.userId, o: u.phoneSession.activeOrganizationId, m: "email", c: new Date(u.phoneSession.createdAt).getTime() }),
    });
    refusedLikeExpired(await open(u.app, `/auth/mobile/web?code=${legacy}&next=/app/docs`));
  });

  it("still works after the phone session was refreshed between making and using the code", async () => {
    const t = await minted();
    await t.db.update(sessions).set({ expiresAt: new Date(Date.now() + 30 * 86_400_000), updatedAt: new Date() }).where(eq(sessions.id, t.phoneSession.id));
    const res = await open(t.app, `/auth/mobile/web?code=${t.code}&next=/app/docs`);
    expect(res.headers.get("location")).toBe("/app/docs");
    expect(sessionCookie(res)).not.toBeNull();
  });
});
