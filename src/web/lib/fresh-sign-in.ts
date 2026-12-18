/**
 * Adding a way to sign in (a passkey, an authenticator app) needs a sign in from the last 15 minutes: the server
 * answers 403 reauth_required otherwise. That is a normal step, not an error: the page says so calmly, with one
 * "Sign in again" button that comes straight back to the same page.
 *
 * useSessionIsOld tells whether this session is already too old, so nobody is asked for Face ID first only to be told
 * to sign in again. It uses the server's own age for the session (ageMs on GET /api/account/sessions) plus the time
 * since that answer by performance.now, never the device's date (a clock running fast must not ask forever). Without
 * ageMs the age is unknown and the server's reauth_required decides. After someone has just signed in again from
 * here, it never guesses: only the server's refusal shows the step.
 *
 * signInAgain gets the provider's address first, and only then ends this session and goes there: a provider that
 * can't be reached leaves the person signed in, with an error. Ending the session clears this browser's offline
 * copies, as every sign out does (the person is told on screen that this signs the browser out), so a different
 * person signing in next finds nothing of the first. The new sign in makes a NEW session (a fresh createdAt). Sessions
 * that signed in through the identity provider sign in there again with prompt=login; passkey, email and company SSO
 * sessions use the sign in page.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/web/lib/api";
import { clearMeCache } from "@/web/lib/me-cache";
import { clearOfflineData } from "@/web/lib/sw-client";
import type { Me } from "@/web/lib/types";

/** The server's window for adding a way to sign in (services/passkeys-des1.ts FRESH_MS), less a minute to be kind. */
const FRESH_MS = 14 * 60_000;
const SIGNED_IN_AGAIN_KEY = "multies.signedInAgain";

interface SessionRow { id: string; current: boolean; ageMs?: number }

const justSignedInAgain = () => { try { return sessionStorage.getItem(SIGNED_IN_AGAIN_KEY) === "1"; } catch { return false; } };

/** True when this session is older than the window, false when it is fresh, undefined while unknown. */
export function useSessionIsOld(enabled = true): boolean | undefined {
  const [skip] = useState(justSignedInAgain);
  const q = useQuery({
    queryKey: ["sessions", "age"], enabled: enabled && !skip, staleTime: 60_000,
    queryFn: async () => {
      const rows = (await api.get<{ sessions: SessionRow[] }>("/account/sessions")).sessions;
      return { ageMs: rows.find((s) => s.current)?.ageMs, at: performance.now() };
    },
  });
  const [, tick] = useState(0);
  // A session that was fresh when the page opened grows old while it stays open.
  useEffect(() => {
    if (!enabled || skip) return;
    const t = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [enabled, skip]);
  if (skip || !q.data || typeof q.data.ageMs !== "number" || !Number.isFinite(q.data.ageMs)) return undefined;
  return q.data.ageMs + (performance.now() - q.data.at) > FRESH_MS;
}

/** How this session signed in decides how to sign in again: through the identity provider only when it came from there. */
export const signedInThroughProvider = (me: Me | undefined) => me?.session?.loginMethod === "auth0";
/** True where people sign in through the identity provider only (no Multies password sign in on this site). */
export const providerOnlySite = (me: Me | undefined) => !!me?.mfa?.auth0Managed && !me?.mfa?.localPasswordEnabled;

/**
 * The provider's sign in that really asks again (prompt=login), coming back to `returnTo`. Returns its address
 * without going there, so nothing is ended before it is in hand.
 */
export async function providerSignInAddress(returnTo: string): Promise<string> {
  const { authClient, unwrap } = await import("@/web/lib/auth-client");
  const r = await unwrap(authClient.signIn.social({
    provider: "auth0", callbackURL: returnTo, errorCallbackURL: `/login?error=oauth&next=${encodeURIComponent(returnTo)}`,
    additionalParams: { prompt: "login" }, disableRedirect: true,
  })) as { url?: string } | null;
  if (!r?.url) throw new Error("The sign-in provider didn't answer.");
  return r.url;
}

/** Ends this session (and this browser's offline copies, as every sign out does), then opens `go`. */
export async function endSessionAndGo(go: string, beforeGoing?: () => void): Promise<void> {
  const { authClient, unwrap } = await import("@/web/lib/auth-client");
  await clearOfflineData(); // first: it tells the server to forget this browser's notifications, which needs the session
  clearMeCache();
  await unwrap(authClient.signOut());
  beforeGoing?.();
  window.location.assign(go);
}

/**
 * Signs in again and comes back to `returnTo` (a path inside /app, with its #part), on a new session.
 * Relies on Better Auth keeping the OAuth state in the database (its default with a database; never
 * account.storeStateStrategy "cookie"): signOut expires the oauth_state cookie in cookie mode, so every "Sign in
 * again" through the provider would then fail at the callback (e2e/two-step-gate.spec.ts, "an old session: ...").
 */
export async function signInAgain(returnTo: string, viaProvider: boolean): Promise<void> {
  const go = viaProvider ? await providerSignInAddress(returnTo) : `/login?next=${encodeURIComponent(returnTo)}`;
  await endSessionAndGo(go, () => {
    try { sessionStorage.setItem(SIGNED_IN_AGAIN_KEY, "1"); } catch { /* storage blocked: the age check may run again */ }
  });
}
