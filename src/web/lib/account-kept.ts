/**
 * ?account=kept (see server auth/mobile-web-link.ts): the phone app opened a page in a browser that was already
 * signed in as someone else, so the browser kept its own account. Pages that act on "this account" (joining a meeting,
 * adding a passkey) say whose account it is and offer to sign out and use another one.
 */

/** True when the page was opened from the app with ?account=kept. */
export function accountWasKept(search: string) {
  return new URLSearchParams(search).get("account") === "kept";
}

/** This page's address without ?account=kept (its other parameters and its #part kept). */
export function withoutAccountKept(loc: { pathname: string; search: string; hash: string }) {
  const params = new URLSearchParams(loc.search);
  params.delete("account");
  const q = params.toString();
  return `${loc.pathname}${q ? `?${q}` : ""}${loc.hash}`;
}

/**
 * Signs this browser out so another account can sign in, coming back to this page.
 * - keepMark: come back with ?account=kept still on, so the page again names whichever account is now signed in
 *   until the person confirms it (Passkeys). Meetings come back without it.
 * - viaProvider: where people sign in through the identity provider only, go through its own sign in with
 *   prompt=login; the sign in page would let its remembered session quietly bring the same account back. The
 *   provider's address is had first, so nothing is ended if it can't be reached.
 */
export async function signOutToUseAnotherAccount(opts: { keepMark?: boolean; viaProvider?: boolean } = {}) {
  const next = opts.keepMark ? window.location.pathname + window.location.search + window.location.hash : withoutAccountKept(window.location);
  const { providerSignInAddress, endSessionAndGo } = await import("@/web/lib/fresh-sign-in");
  const go = opts.viaProvider ? await providerSignInAddress(next) : `/login?next=${encodeURIComponent(next)}`;
  await endSessionAndGo(go);
}
