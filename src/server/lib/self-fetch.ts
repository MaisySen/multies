/**
 * QA #67: a Worker cannot fetch its own Custom Domain. Cloudflare has no origin to send that subrequest to and
 * answers 522, so "Save a page" failed on Multies' own public pages while other sites worked. Plain page GETs
 * for the app's own host are served in process instead. Only public page reads qualify: GET, no `/api/` path,
 * and the request is rebuilt with no cookies, credentials or body, so it sees exactly what an anonymous visitor
 * would. Everything else goes to the network as before.
 */
export interface SelfFetchOptions {
  /** The app's own hostname (from APP_URL), or null when unknown. */
  selfHost: string | null;
  /** Serves a request inside this Worker. */
  dispatch: (req: Request) => Promise<Response>;
}

const FORWARDED = ["accept", "accept-language", "user-agent"];

export function isSelfPageRequest(req: Request, selfHost: string | null): boolean {
  if (!selfHost || req.method !== "GET") return false;
  let url: URL;
  try { url = new URL(req.url); } catch { return false; }
  if (url.hostname.toLowerCase() !== selfHost.toLowerCase()) return false;
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  return !/^\/api(\/|$)/i.test(url.pathname);
}

/** Wraps `base` so own-host page reads are dispatched in process. */
export function selfAwareFetch(base: typeof fetch, opts: SelfFetchOptions): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (!isSelfPageRequest(req, opts.selfHost)) return base(req);
    const headers = new Headers();
    for (const h of FORWARDED) { const v = req.headers.get(h); if (v) headers.set(h, v); }
    return opts.dispatch(new Request(req.url, { method: "GET", headers, redirect: "manual", signal: req.signal }));
  }) as typeof fetch;
}

export function hostOf(appUrl: string | undefined | null): string | null {
  if (!appUrl) return null;
  try { return new URL(appUrl).hostname || null; } catch { return null; }
}
