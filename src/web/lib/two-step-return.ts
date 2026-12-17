/**
 * The page a person wanted when they left the two-step wall for the provider's authenticator setup, and who they were,
 * kept for this tab (sessionStorage). Set only by the wall and by the note after the provider's setup; any other
 * step up (Two-factor authentication, a provider passkey's Remove) forgets it first, and the note forgets it once it
 * has been used or isn't this person's, so "Continue where you were" never leads to an old or another person's page.
 * Nothing here loads with the app: only the wall's screens and Account and security use it.
 */
const RETURN_KEY = "multies.twostep.return";

export function rememberTwoStepReturn(path: string, userId: string) {
  try { sessionStorage.setItem(RETURN_KEY, JSON.stringify({ path, userId })); } catch { /* storage blocked: they land on Account and security */ }
}

export function twoStepReturn(): { path: string; userId: string } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(RETURN_KEY) ?? "null") as { path?: unknown; userId?: unknown } | null;
    if (!v || typeof v.path !== "string" || typeof v.userId !== "string" || !v.path.startsWith("/app") || v.path.startsWith("//")) return null;
    return { path: v.path, userId: v.userId };
  } catch { return null; }
}

export function forgetTwoStepReturn() {
  try { sessionStorage.removeItem(RETURN_KEY); } catch { /* nothing kept */ }
}
