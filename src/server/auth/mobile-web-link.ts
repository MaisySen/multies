/**
 * MH1 (MOBILE_WEB_LINK): app to web sign in handoff.
 *
 * POST /api/auth/mobile/web-link: the phone app, signed in with its normal session, asks for a one time code.
 * GET /auth/mobile/web?code=..&next=/app/..: the in app browser opens this; the code is burned on the first
 * attempt, a normal web session cookie is set for the same person and workspace, then 302 to next. A browser already
 * signed in as the same person more recently than the phone keeps its own session (only the workspace changes).
 *
 * The code is 256 random bits, lives 60 s, and only its SHA-256 is stored (Better Auth's verifications table,
 * identifier "mwl:<hash>"). Threat list: files/catalogue/mh1/DESIGN.md. Never log or report the code.
 */
import type { Hono, Context } from "hono";
import { and, eq } from "drizzle-orm";
import type { AppEnv, Deps } from "../context";
import { forgetCachedAuth, requireAuth, sessionCookieKey } from "./guards";
import { authHeaders } from "../lib/host-cookie";
import { authFor } from "./options";
import { rateLimit } from "../lib/rate-limit";
import { randomBytes, sha256Hex, newId } from "../lib/crypto";
import { members, organizations, sessions, users, verifications } from "../db/schema";
import { markWorkspace } from "./workspace-mark";
import { ssoBlocks } from "./session";

export const WEB_LINK_TTL_SECONDS = 60;
const IDENT_PREFIX = "mwl:";
const CODE_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_NEXT = 2048;

/** Spaces, control characters (C0, DEL, C1) or a backslash anywhere. */
function hasUnsafeChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch <= 0x20 || (ch >= 0x7f && ch <= 0x9f) || ch === 0x5c) return true;
  }
  return false;
}

/** 32 random bytes as base64url without padding (43 characters). */
export function newWebLinkCode(): string {
  const b = randomBytes(32);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isWellFormedCode(code: unknown): code is string {
  return typeof code === "string" && CODE_RE.test(code);
}

/** The stored identifier: a hash only, never the code. */
export async function webLinkIdentifier(code: string): Promise<string> {
  return IDENT_PREFIX + (await sha256Hex(code));
}

/**
 * The redirect target after a handoff: a relative path inside the web app, else "/app".
 * Refuses anything that a browser could read as another origin or that hides one behind encoding.
 */
export function safeNext(raw: unknown): string {
  const fallback = "/app";
  if (typeof raw !== "string" || !raw || raw.length > MAX_NEXT) return fallback;
  const isAppPrefix = raw === "/app" || raw.startsWith("/app/") || raw.startsWith("/app?") || raw.startsWith("/app#");
  const isWebAppPrefix = raw === "/web/app" || raw.startsWith("/web/app/") || raw.startsWith("/web/app?") || raw.startsWith("/web/app#");
  if (!isAppPrefix && !isWebAppPrefix) return fallback;
  // No control characters or spaces, no backslash, no protocol relative "//" anywhere, no scheme.
  if (hasUnsafeChar(raw)) return fallback;
  if (raw.includes("//")) return fallback;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return fallback;
  // Encoded slash, backslash, dot dot or control characters (any depth of percent encoding).
  let decoded = raw;
  for (let i = 0; i < 3; i++) {
    let next: string;
    try { next = decodeURIComponent(decoded); } catch { return fallback; }
    if (next === decoded) break;
    decoded = next;
  }
  if (decoded !== raw) {
    if (/%2f|%5c/i.test(raw) || hasUnsafeChar(decoded) || decoded.includes("//")) return fallback;
  }
  // Path traversal out of /app ("/app/../x") after the browser normalises it.
  try {
    const u = new URL(raw, "https://example.invalid");
    if (u.origin !== "https://example.invalid") return fallback;
    if (u.pathname !== "/app" && !u.pathname.startsWith("/app/") && u.pathname !== "/web/app" && !u.pathname.startsWith("/web/app/")) return fallback;
    const out = u.pathname + u.search + u.hash;
    if (out.includes("//") || out.includes("\\")) return fallback;
    return out;
  } catch {
    return fallback;
  }
}

const BROWSER_OWNED_PREFIXES = [
  "/app/meetings",
  "/app/rooms",
  "/app/tools/convert",
  "/app/tools/edit-pdf",
  "/app/tools/pdf-fix",
  "/app/settings/mail-archive",
  "/app/settings/data-requests",
];
const BROWSER_OWNED_EXACT = ["/app/files"];

/** True for /app paths that must stay in the mobile browser (WebRTC calls, downloads, exports). */
export function isBrowserOwnedAppPath(path: string): boolean {
  if (typeof path !== "string") return false;
  const bare = path.split(/[?#]/)[0].replace(/\/+$/, "");
  return (
    BROWSER_OWNED_EXACT.includes(bare) ||
    BROWSER_OWNED_PREFIXES.some((prefix) => bare === prefix || bare.startsWith(`${prefix}/`))
  );
}

/** Routes browser-owned /app paths through /web/app/... so iOS/Android universal/app link caches cannot bounce them back. */
export function browserSafeRedirectTarget(target: string): string {
  if (target.startsWith("/web/app")) return target;
  if (isBrowserOwnedAppPath(target)) return `/web${target}`;
  return target;
}

/** u person, o workspace, m sign in method, c sign in time, s the phone session the code was made from, editor bound docs/forms destination. */
interface Bound { u: string; o: string; m: string; c: number; s?: string; editor?: string }

/**
 * The phone session a code was made from is still live: there, the same person's, unexpired, not an impersonation.
 * Signing it out (alone or everywhere) voids every code it made. A refresh keeps the session's id (Better Auth updates
 * the same row), so normal phone use is unaffected.
 */
async function sourceSessionLive(db: Deps["db"], bound: Bound): Promise<boolean> {
  if (!bound.s) return false;
  const s = await db.select({ userId: sessions.userId, expiresAt: sessions.expiresAt, impersonatedBy: sessions.impersonatedBy }).from(sessions).where(eq(sessions.id, bound.s)).get();
  return !!s && s.userId === bound.u && new Date(s.expiresAt).getTime() > Date.now() && !s.impersonatedBy;
}

/** The page the app asked for, marked so the web says this browser kept its own account (MEET fixes). */
export function accountKept(target: string): string {
  const hash = target.indexOf("#");
  const path = hash < 0 ? target : target.slice(0, hash);
  const tail = hash < 0 ? "" : target.slice(hash);
  return `${path}${path.includes("?") ? "&" : "?"}account=kept${tail}`;
}

function notFound(c: Context<AppEnv>) {
  return c.json({ error: { code: "not_found", message: "Not found." } }, 404);
}

function handoffHeaders(c: Context<AppEnv>) {
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
}

/** Registers both routes. Call before the Better Auth catch all for /api/auth/*. */
export function installMobileWebLink(app: Hono<AppEnv>) {
  const userLimiter = rateLimit("handoff", (c) => `u:${c.var.auth?.userId ?? c.var.ip}`);
  const ipLimiter = rateLimit("handoff", (c) => `ip:${c.var.ip}`, { countReads: true });

  app.post("/api/auth/mobile/web-link", async (c, next) => (c.var.deps.config.mobileWebLink ? next() : notFound(c)), requireAuth, userLimiter, async (c) => {
    const { db } = c.var.deps;
    const auth = c.var.auth;
    c.header("Cache-Control", "no-store");
    const src = await db.select({ createdAt: sessions.createdAt, impersonatedBy: sessions.impersonatedBy }).from(sessions).where(eq(sessions.id, auth.sessionId)).get();
    if (!src) return c.json({ error: { code: "unauthorized", message: "Sign in to continue." } }, 401);
    if (src.impersonatedBy) return c.json({ error: { code: "forbidden", message: "This is not available while viewing as someone else." } }, 403);
    const code = newWebLinkCode();
    const now = Date.now();
    let rawNext: unknown;
    try { rawNext = ((await c.req.json()) as { next?: unknown } | null)?.next; } catch { rawNext = undefined; }
    const next = safeNext(rawNext);
    const bound: Bound = { u: auth.userId, o: auth.orgId, m: auth.loginMethod ?? "email", c: new Date(src.createdAt).getTime(), s: auth.sessionId };
    if (/^\/app\/(?:docs|forms)(?:\/|\?|$)/.test(next)) bound.editor = next;
    await db.insert(verifications).values({
      id: newId("vrf"), identifier: await webLinkIdentifier(code), value: JSON.stringify(bound),
      expiresAt: new Date(now + WEB_LINK_TTL_SECONDS * 1000),
    });
    // The app may send {next}; the answer then also carries the ready made link on our own origin (same code).
    const url = `${c.var.deps.config.appUrl.replace(/\/$/, "")}/auth/mobile/web?code=${code}&next=${encodeURIComponent(next)}`;
    return c.json({ code, expires_in: WEB_LINK_TTL_SECONDS, url });
  });

  app.get("/auth/mobile/web", async (c) => {
    if (!c.var.deps.config.mobileWebLink) return notFound(c);
    handoffHeaders(c);
    const deps = c.var.deps;
    const { db } = deps;
    const target = safeNext(c.req.query("next"));
    const redirectTarget = browserSafeRedirectTarget(target);
    const go = (to: string) => {
      const res = c.redirect(to, 302);
      res.headers.set("Referrer-Policy", "no-referrer");
      res.headers.set("Cache-Control", "no-store");
      return res;
    };
    const refuse = (reason: string, to = "/login") => {
      deps.log?.warn("auth.mobile_web_refused", { reason });
      return go(to);
    };
    const code = c.req.query("code");
    // PRIV1b (P33): a malformed code is refused before any database write (the limiter's row included).
    if (!isWellFormedCode(code)) return refuse("malformed");
    // Burn first, even when the limiter then says no: one atomic delete; a second attempt (or a racing one) finds
    // nothing, so a 429 never leaves a live code in the browser's history. PRIV1b (P33)
    const row = await db.delete(verifications).where(eq(verifications.identifier, await webLinkIdentifier(code)))
      .returning({ value: verifications.value, expiresAt: verifications.expiresAt }).get();
    // PRIV1b (P20): the app's in app browser opens the link itself (Sec-Fetch-Site: none). A link followed from
    // another site is a login CSRF attempt (someone else's code signing this browser in as them): refused.
    const site = c.req.header("sec-fetch-site");
    if (site !== undefined && site !== "none") {
      // Some Android browsers classify native launches as cross-site. Always
      // burn the code and require normal browser authentication. Retain only
      // the exact editor destination the signed-in app originally requested.
      if (row && new Date(row.expiresAt).getTime() > Date.now()) {
        let requested: Bound | undefined;
        try { requested = JSON.parse(row.value); } catch { /* refuse below */ }
        if (requested?.editor === target && /^\/app\/(?:docs|forms)(?:\/|\?|$)/.test(target)) {
          // Reuse an already authenticated browser via normal page navigation
          // only. Never mint, switch or refresh its session from this code.
          if (sessionCookieKey(c.req.raw.headers)) {
            const current = await authFor(deps).api.getSession({
              headers: authHeaders(c.req.raw.headers, deps.config.mode === "production"),
              query: { disableRefresh: true },
            }).catch(() => null);
            if (current && current.user.id === requested.u && current.session.activeOrganizationId === requested.o) {
              return go(target);
            }
          }
          return refuse("cross_site", `/login?next=${encodeURIComponent(target)}`);
        }
      }
      return refuse("cross_site");
    }
    let limited = true;
    await ipLimiter(c, async () => { limited = false; });
    if (limited) return refuse("rate_limited", "/login?error=rate_limited");
    if (!row) return refuse("unknown");
    if (new Date(row.expiresAt).getTime() <= Date.now()) return refuse("expired");
    let bound: Bound;
    try { bound = JSON.parse(row.value) as Bound; } catch { return refuse("bad_row"); }
    if (!bound?.u || !bound?.o) return refuse("bad_row");
    const user = await db.select({ id: users.id, banned: users.banned }).from(users).where(eq(users.id, bound.u)).get();
    if (!user || user.banned) return refuse("user");
    const member = await db.select({ id: members.id, role: members.role }).from(members).where(and(eq(members.userId, bound.u), eq(members.organizationId, bound.o))).get();
    if (!member) return refuse("member");
    // The phone session that made the code must still be live; a code from before codes named it is refused, as an
    // expired one is (they last 60 s).
    if (!(await sourceSessionLive(db, bound))) return refuse(bound.s ? "source_session" : "expired");
    // PRIV1b (P20): never swap a browser already signed in as someone else to this code's person: keep that session.
    // MEET fixes (12 Nov 2026): the browser keeps its own account, but the link is no longer lost. Before, it went
    // to /app with no word, so a Join from the app landed on the wrong account's home page. Now it opens the page
    // the app asked for with ?account=kept, and the page says whose account this browser is using (accountKept).
    if (sessionCookieKey(c.req.raw.headers)) {
      const current = await authFor(deps).api.getSession({ headers: authHeaders(c.req.raw.headers, deps.config.mode === "production") }).catch(() => null);
      if (current && current.user.id !== bound.u) return refuse("other_user", accountKept(redirectTarget));
      // The same person, signed in here more recently than on the phone (signing in again in the in app browser, say):
      // keep that session, with its own sign in time and method, and only open the bound workspace. Replacing it with
      // one stamped with the phone's older time would ask them to sign in again every time. Kept only when it is not
      // an impersonation, is genuinely newer (never in the future), and gives the same answer as the phone's method
      // under the bound workspace's SSO rule, so keeping it never lets in or shuts out anyone the handoff wouldn't.
      if (current) {
        const s = current.session as { id: string; createdAt: Date | string; impersonatedBy?: string | null; loginMethod?: string | null };
        const createdMs = new Date(s.createdAt).getTime();
        const newer = Number.isFinite(bound.c) && bound.c > 0 && Number.isFinite(createdMs) && createdMs > bound.c && createdMs <= Date.now();
        if (!s.impersonatedBy && newer) {
          const org = await db.select({ requireSso: organizations.requireSso }).from(organizations).where(eq(organizations.id, bound.o)).get();
          const sameSso = ssoBlocks(org?.requireSso, member.role, s.loginMethod ?? "email") === ssoBlocks(org?.requireSso, member.role, bound.m || "email");
          if (sameSso) {
            await db.update(sessions).set({ activeOrganizationId: bound.o }).where(and(eq(sessions.id, s.id), eq(sessions.userId, bound.u)));
            forgetCachedAuth(c.req.raw.headers);
            markWorkspace(c, bound.o);
            deps.log?.info("auth.mobile_web_kept_session", { user: bound.u, org: bound.o });
            return go(redirectTarget);
          }
        }
      }
    }
    let headers: Headers;
    let sessionId: string;
    try {
      const r = await authFor(deps).api.mobileWebSession({ body: { userId: bound.u }, returnHeaders: true });
      headers = r.headers;
      sessionId = r.response.sessionId;
    } catch (err) {
      deps.log?.warn("auth.mobile_web_session_failed", { error: String(err).slice(0, 120) });
      return refuse("session");
    }
    // A sign out (of that phone session, or everywhere) may have landed while this session was being made: look again
    // now it exists. If the phone session is gone, this one goes too and no cookie is set.
    if (!(await sourceSessionLive(db, bound))) {
      await db.delete(sessions).where(eq(sessions.id, sessionId));
      return refuse("source_session");
    }
    // The new session opens the bound workspace, keeps the source sign in method (SSO rules) and its age (freshness).
    await db.update(sessions).set({
      activeOrganizationId: bound.o, loginMethod: bound.m || "email",
      ...(Number.isFinite(bound.c) && bound.c > 0 ? { createdAt: new Date(Math.min(bound.c, Date.now())) } : {}),
    }).where(eq(sessions.id, sessionId));
    for (const sc of headers.getSetCookie()) c.header("Set-Cookie", sc, { append: true });
    markWorkspace(c, bound.o);
    deps.log?.info("auth.mobile_web_signed_in", { user: bound.u, org: bound.o });
    return go(redirectTarget);
  });
}
