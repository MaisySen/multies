/**
 * Login fix, part 5 (phone app, passkey route). When a workspace needs two step sign in that this person hasn't done,
 * the server answers 403 mfa_required on almost every route and GET /api/account/me says mfa.blocked; /account,
 * /passkeys and /auth stay open. The phone shows one check screen over everything (components/two-step-gate.tsx), never
 * signs anyone out for it (lib/auth-keep.ts) and asks /account/me again only when there is a reason to.
 */
import type { Me } from "@/api/types";

/**
 * The web account page, signed in. It opens through openWebPage or openWeb, never through openAppPath: nav-menu.ts maps
 * /app/settings/account to the native Security screen, which can't add a passkey or sign in again.
 */
export const ACCOUNT_WEB_PATH = "/app/settings/account";
/**
 * Its passkeys section, where the person adds a Multies passkey. The hash survives signedInUrl (safeAppPath) and the
 * server's safeNext. Adding any passkey needs a sign in from the last 15 minutes, so the page may ask for one first.
 */
export const TWO_STEP_WEB_PATH = `${ACCOUNT_WEB_PATH}#passkeys`;

/** A 403 mfa_required that arrives while the check screen is down asks /account/me again at most this often. */
export const SIGNAL_COOLDOWN_MS = 30_000;

/**
 * Each server instance keeps a signed in check for up to 15 s (AUTH_CACHE_MS in src/server/auth/guards.ts), so a
 * request can still meet "blocked" just after /account/me cleared. When that happens soon after the screen closed,
 * what failed is reloaded once more after this long.
 */
export const STALE_AUTH_RETRY_MS = 16_000;
/** How long after the screen closes a stale 403 still earns that one follow up reload. */
export const STALE_AFTER_CLEAR_MS = 60_000;

/** True only when /account/me says so. An older server (no mfa) or no answer yet is never blocked. */
export function mfaBlocked(me: Me | null | undefined): boolean {
  return me?.mfa?.blocked === true;
}

type Listener = () => void;
const listeners = new Set<Listener>();

/** Called by the transport each time a request answers 403 mfa_required. */
export function reportMfaRequired(): void {
  for (const l of [...listeners]) {
    try { l(); } catch { /* one listener never breaks the request that failed */ }
  }
}

/** Hears every 403 mfa_required. Returns the unsubscribe. */
export function onMfaRequired(l: Listener): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** Why /account/me is asked again: a 403 mfa_required, a tap on Check again, the web page closing, the app coming back. */
export type CheckReason = "signal" | "manual" | "browser" | "foreground";

/**
 * Decides whether a fresh /account/me check runs now. One check at a time: any other reason joins the one running.
 * A 403 never asks while the check screen is up (it is already known), never while a check runs, and at most once
 * per SIGNAL_COOLDOWN_MS otherwise. So a burst of failing requests asks once, and a stale 403 just after clearing
 * can't start a loop. `run` is the check itself (the session's refreshMe); it runs only when nothing else is running.
 * Returns the check's promise, or null when nothing runs.
 */
export function createRecheck<T>(clock: () => number = Date.now) {
  let running: Promise<T> | null = null;
  let lastSignalAt = Number.NEGATIVE_INFINITY;
  return function recheck(reason: CheckReason, shown: boolean, run: () => Promise<T>): Promise<T> | null {
    if (reason === "signal") {
      if (shown || running) return null;
      const now = clock();
      if (now - lastSignalAt < SIGNAL_COOLDOWN_MS) return null;
      lastSignalAt = now;
    }
    if (running) return running;
    const p = run().finally(() => { if (running === p) running = null; });
    running = p;
    return p;
  };
}
