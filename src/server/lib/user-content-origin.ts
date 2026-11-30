/**
 * MPLAT-61: optional dedicated origin (USER_CONTENT_URL) for tenant-published public sites, help centers,
 * and booking pages so untrusted user HTML never shares the main app origin or receives app cookies.
 */
export function publicContentBase(config: { appUrl: string; userContentUrl?: string | null }): string {
  return (config.userContentUrl || config.appUrl).replace(/\/+$/, "");
}

/**
 * Resolves the optional dedicated user-content origin. Explicit `USER_CONTENT_URL` takes precedence;
 * otherwise, if `USER_CONTENT_ORIGIN` is present in the `FEATURES` CSV flag, derive `https://sites.<host>`
 * for non-local domains (keeping Worker text bindings within Cloudflare's 128 binding cap).
 */
export function resolveUserContentUrl(appUrl: string, explicit?: string | null, features?: string | null): string | null {
  const cleanApp = appUrl.trim().replace(/\/+$/, "") || "http://localhost:5173";
  let appParsed: URL;
  try {
    appParsed = new URL(cleanApp);
  } catch {
    return null;
  }
  const rawExplicit = explicit?.trim().replace(/\/+$/, "");
  if (rawExplicit) {
    try {
      const parsed = new URL(rawExplicit);
      return parsed.origin === appParsed.origin ? null : rawExplicit;
    } catch {
      return null;
    }
  }
  const flagEnabled = (features ?? "").split(",").map((s) => s.trim().toUpperCase()).includes("USER_CONTENT_ORIGIN");
  if (!flagEnabled) return null;
  const host = appParsed.hostname.toLowerCase();
  const isIpOrLocal = host === "localhost" || host.endsWith(".localhost") || host.includes(":") || /^\d+(?:\.\d+)*$/.test(host) || !host.includes(".");
  if (isIpOrLocal || host.startsWith("sites.")) return null;
  return `https://sites.${host}`;
}

const USER_CONTENT_EXACT = new Set(["/widget.js", "/forms-embed.js", "/site-assets/comments.js", "/site-assets/blog.js"]);
const USER_CONTENT_PREFIXES = ["/site/", "/help/", "/book/", "/s/", "/f/", "/p/", "/l/", "/bio/", "/d/", "/u/", "/x/", "/csat/"];
const USER_CONTENT_AUX_EXACT = new Set(["/favicon.svg", "/robots.txt", "/site.webmanifest", "/health", "/healthz"]);
const USER_CONTENT_AUX_PREFIXES = ["/api/public/", "/api/book/", "/api/pub/", "/api/campaign-public/", "/api/forms/", "/assets/"];

function matchRoute(pathname: string, exact: Set<string>, prefixes: readonly string[]): boolean {
  if (exact.has(pathname)) return true;
  for (const p of prefixes) {
    const bare = p.slice(0, -1);
    if (pathname === bare || pathname.startsWith(p)) return true;
  }
  return false;
}

export function isUserContentPath(pathname: string): boolean {
  return matchRoute(pathname, USER_CONTENT_EXACT, USER_CONTENT_PREFIXES);
}

export function isUserContentHostAllowedPath(pathname: string): boolean {
  return isUserContentPath(pathname) || matchRoute(pathname, USER_CONTENT_AUX_EXACT, USER_CONTENT_AUX_PREFIXES);
}

export type UserContentHostDecision =
  | { action: "pass" }
  | { action: "serve_user_content" }
  | { action: "block_404" }
  | { action: "redirect"; location: string };

/**
 * Decides how a request should be routed when USER_CONTENT_URL configures a dedicated origin:
 * - Requests arriving on USER_CONTENT_URL may only reach user content and public form/booking endpoints (everything else is 404).
 * - GET/HEAD requests for /site*, /help*, or /book* arriving on the main app host redirect cleanly to USER_CONTENT_URL.
 */
export function userContentHostDecision(
  url: URL,
  method: string,
  config: { appUrl: string; userContentUrl?: string | null },
): UserContentHostDecision {
  const ucRaw = config.userContentUrl?.trim();
  if (!ucRaw) return { action: "pass" };
  let ucOrigin: string;
  let appOrigin: string;
  try {
    ucOrigin = new URL(ucRaw).origin;
    appOrigin = new URL(config.appUrl).origin;
  } catch {
    return { action: "pass" };
  }
  if (ucOrigin === appOrigin) return { action: "pass" };
  if (url.origin === ucOrigin) {
    return isUserContentHostAllowedPath(url.pathname) ? { action: "serve_user_content" } : { action: "block_404" };
  }
  const m = method.toUpperCase();
  if ((m === "GET" || m === "HEAD") && /^\/(?:site|help|book)(?:\/|$)/.test(url.pathname)) {
    return { action: "redirect", location: `${ucOrigin}${url.pathname}${url.search}` };
  }
  return { action: "pass" };
}
