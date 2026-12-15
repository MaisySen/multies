import { nativeRoute } from "./nav-menu";

export type NativeIntentResolution = {
  route: string;
  externalUrl?: string;
  externalMode?: "in_app" | "system";
};

function safeSeg(seg: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(seg));
  } catch {
    return encodeURIComponent(seg);
  }
}

function splitSuffix(raw: string): { pathname: string; search: string; hash: string } {
  const hashIdx = raw.indexOf("#");
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : "";
  const noHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const qIdx = noHash.indexOf("?");
  const search = qIdx >= 0 ? noHash.slice(qIdx) : "";
  const pathRaw = qIdx >= 0 ? noHash.slice(0, qIdx) : noHash;
  const pathname = pathRaw.startsWith("/") ? pathRaw : `/${pathRaw}`;
  return { pathname, search, hash };
}

function queryParam(search: string, key: string): string | null {
  if (!search || search.length <= 1) return null;
  const raw = search.startsWith("?") ? search.slice(1) : search;
  for (const part of raw.split("&")) {
    const eq = part.indexOf("=");
    const k = eq >= 0 ? part.slice(0, eq) : part;
    if (k === key) {
      const val = eq >= 0 ? part.slice(eq + 1) : "";
      if (!val) return null;
      try {
        return decodeURIComponent(val.replace(/\+/g, " ")) || null;
      } catch {
        return val || null;
      }
    }
  }
  return null;
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

function parseInput(
  rawPath: string,
  apiBase: string
): { kind: "passthrough"; route: string } | { kind: "inspect"; pathname: string; search: string; hash: string } {
  if (/^https?:\/\//i.test(rawPath)) {
    try {
      const u = new URL(rawPath);
      const baseHost = normalizeHost(new URL(apiBase).host);
      const host = normalizeHost(u.host);
      if (host !== baseHost && host !== "multies.si") {
        return { kind: "passthrough", route: "/today" };
      }
      return { kind: "inspect", pathname: u.pathname || "/", search: u.search || "", hash: u.hash || "" };
    } catch {
      return { kind: "passthrough", route: "/today" };
    }
  }

  const schemeMatch = /^(?:multies|mymail):\/\//i.exec(rawPath);
  if (schemeMatch) {
    const rest = rawPath.slice(schemeMatch[0].length);
    const trimmed = rest.replace(/^\/+/, "");
    if (trimmed.startsWith("auth/callback") || trimmed.startsWith("auth/")) {
      return { kind: "passthrough", route: rawPath };
    }
    const { pathname, search, hash } = splitSuffix(rest);
    const bare = pathname.replace(/\/+$/, "") || "/";
    const isWebPrefixed =
      bare === "/app" ||
      bare.startsWith("/app/") ||
      bare === "/join" ||
      bare.startsWith("/join/") ||
      bare === "/invite" ||
      bare.startsWith("/invite/") ||
      bare.startsWith("/b/") ||
      bare.startsWith("/f/") ||
      bare.startsWith("/sign/");
    if (!isWebPrefixed) {
      if (bare === "/mail") return { kind: "passthrough", route: `/inbox${search}${hash}` };
      if (bare === "/create-lead" || bare === "/create-client") {
        return { kind: "passthrough", route: `/leads?quickAdd=1` };
      }
      if (bare === "/clients") return { kind: "passthrough", route: `/leads${search}${hash}` };
      if (bare === "/next-steps") return { kind: "passthrough", route: `/leads-actions${search}${hash}` };
      if (bare === "/content" || bare === "/files" || bare === "/templates") {
        return { kind: "passthrough", route: `/leads-content${search}${hash}` };
      }
      if (bare === "/campaigns" || bare === "/whatsapp-campaigns") {
        return { kind: "passthrough", route: `/leads?dialer=1` };
      }
      if (bare === "/lead-sources" || bare === "/integrations") {
        return { kind: "passthrough", route: `/leads-team${search}${hash}` };
      }
      return { kind: "passthrough", route: `${pathname}${search}${hash}` };
    }
    return { kind: "inspect", pathname, search, hash };
  }

  const parts = splitSuffix(rawPath);
  return { kind: "inspect", ...parts };
}

function resolveAppPath(pathname: string, search: string): string {
  const clean = pathname.replace(/\/+$/, "") || "/app";

  if (clean === "/app/mail") {
    const m = queryParam(search, "m");
    if (m) return `/thread/${safeSeg(m)}`;
  }

  if (clean === "/app/inbox") {
    const conv = queryParam(search, "conv");
    if (conv) return `/channel-chat/${safeSeg(conv)}`;
    return "/inbox?scope=shared";
  }

  if (clean === "/app/chat") {
    const conv = queryParam(search, "conv");
    if (conv) return `/channel-chat/${safeSeg(conv)}`;
    const social = queryParam(search, "social");
    if (social) return `/social-inbox/${safeSeg(social)}`;
    if (queryParam(search, "tab") === "customers") return "/chat?tab=customers";
  }

  if (clean === "/app/social/inbox") {
    const item = queryParam(search, "item");
    if (item) return `/social-inbox/${safeSeg(item)}`;
  }

  const staticMapped = nativeRoute(clean, { tasks: true });
  if (staticMapped) return staticMapped;

  if (clean === "/app/crm" || clean === "/app/crm/contacts") return "/contacts";
  if (clean === "/app/crm/deals") return "/deals";

  const crmDeal = /^\/app\/crm\/deals\/([^/]+)$/.exec(clean);
  if (crmDeal) return `/deal/${safeSeg(crmDeal[1]!)}`;
  const crmContact = /^\/app\/crm\/contacts\/([^/]+)$/.exec(clean);
  if (crmContact) return `/contact/${safeSeg(crmContact[1]!)}`;
  if (clean === "/app/projects" || /^\/app\/projects\/[^/]+$/.test(clean)) return "/portfolio";

  const detailPatterns: [RegExp, (id: string) => string][] = [
    [/^\/app\/mail\/([^/]+)$/, (id) => `/thread/${id}`],
    [/^\/app\/tasks\/([^/]+)$/, (id) => `/task/${id}`],
    [/^\/app\/chat\/([^/]+)$/, (id) => `/chat/${id}`],
    [/^\/app\/docs\/([^/]+)$/, (id) => `/doc/${id}`],
    [/^\/app\/meetings\/([^/]+)$/, (id) => `/meeting-notes/${id}`],
    [/^\/app\/approvals\/([^/]+)$/, (id) => `/approval/${id}`],
    [/^\/app\/contacts\/([^/]+)$/, (id) => `/contact/${id}`],
    [/^\/app\/leads\/([^/]+)$/, (id) => `/contact/${id}`],
    [/^\/app\/deals\/([^/]+)$/, (id) => `/deal/${id}`],
    [/^\/app\/expenses\/([^/]+)$/, (id) => `/expense/${id}`],
    [/^\/app\/forms\/([^/]+)$/, (id) => `/form/${id}`],
    [/^\/app\/(?:tools\/)?contracts\/([^/]+)$/, (id) => `/contract/${id}`],
    [/^\/app\/files\/([^/]+)$/, (id) => `/files-item/${id}`],
    [/^\/app\/automations\/runs\/([^/]+)$/, (id) => `/run/${id}`],
    [/^\/app\/inbox\/helpdesk\/([^/]+)$/, (id) => `/ticket/${id}`],
  ];

  for (const [rx, toRoute] of detailPatterns) {
    const match = rx.exec(clean);
    if (match) return toRoute(safeSeg(match[1]!));
  }

  if (clean.startsWith("/app/settings/")) return "/settings";
  return "/today";
}

/**
 * Resolves incoming iOS Universal Links, Android App Links, and mymail:// intents
 * into valid Expo Router paths so external links never fall onto Unmatched Route.
 */
export function resolveNativeIntentPath(rawPath: string, apiBase = "https://multies.si"): NativeIntentResolution {
  if (typeof rawPath !== "string" || !rawPath.trim()) return { route: "/today" };
  const parsed = parseInput(rawPath.trim(), apiBase);
  if (parsed.kind === "passthrough") return { route: parsed.route };

  const { pathname, search, hash } = parsed;
  if (pathname === "/auth/callback" || pathname.startsWith("/auth/")) {
    return { route: rawPath.trim() };
  }

  const base = apiBase.replace(/\/+$/, "");
  const fullExternal = `${base}${pathname}${search}${hash}`;
  if (pathname === "/join" || pathname.startsWith("/join/")) {
    return { route: "/meetings", externalUrl: fullExternal, externalMode: "in_app" };
  }
  if ((pathname.startsWith("/app/meetings/") || pathname.startsWith("/app/rooms/")) &&
      (queryParam(search, "join") === "1" || queryParam(search, "web") === "1")) {
    return { route: "/meetings", externalUrl: `${base}/web${pathname}${search}${hash}`, externalMode: "system" };
  }
  if (pathname === "/invite" || pathname.startsWith("/invite/")) {
    return { route: "/today", externalUrl: fullExternal, externalMode: "in_app" };
  }
  if (pathname.startsWith("/b/")) {
    return { route: "/scheduling", externalUrl: fullExternal, externalMode: "in_app" };
  }
  if (pathname.startsWith("/f/")) {
    return { route: "/forms", externalUrl: fullExternal, externalMode: "in_app" };
  }
  if (pathname.startsWith("/sign/")) {
    return { route: "/contracts", externalUrl: fullExternal, externalMode: "in_app" };
  }

  if (pathname === "/app" || pathname.startsWith("/app/")) {
    return { route: resolveAppPath(pathname, search) };
  }

  if (pathname === "/mail" || pathname === "/mail/") {
    return { route: `/inbox${search}${hash}` };
  }

  return { route: `${pathname}${search}${hash}` };
}
