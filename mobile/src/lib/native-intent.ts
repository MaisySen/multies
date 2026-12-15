import { nativeRoute } from "./nav-menu";

export type NativeIntentResolution = {
  route: string;
  externalUrl?: string;
  externalMode?: "in_app" | "system";
};

export interface ParsedLeadIntent {
  name?: string;
  displayName?: string;
  phone?: string;
  email?: string;
  notes?: string;
  source?: string;
}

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
        const extra = search.length > 1 ? `&${search.slice(1)}` : "";
        return { kind: "passthrough", route: `/leads?quickAdd=1${extra}` };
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

function unescapeVCardValue(raw: string): string {
  return raw
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function unfoldVCardLines(raw: string): string[] {
  return raw
    .replace(/\r\n[ \t]/g, "")
    .replace(/\n[ \t]/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Parses a `.vcf` vCard block (`BEGIN:VCARD ... END:VCARD`) into lead fields.
 */
export function parseVCardText(raw: string): ParsedLeadIntent {
  const text = raw.trim();
  if (!text) return {};

  const lines = unfoldVCardLines(text);
  let fn: string | undefined;
  let structuredFullName: string | undefined;
  let givenName: string | undefined;
  let nickname: string | undefined;
  let preferredPhone: string | undefined;
  let fallbackPhone: string | undefined;
  let email: string | undefined;
  const noteParts: string[] = [];

  for (const line of lines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const rawKey = line.slice(0, colonIdx).toUpperCase();
    const rawVal = line.slice(colonIdx + 1).trim();
    if (!rawVal) continue;

    const cleanKey = rawKey.replace(/^ITEM\d+\./, "");
    const baseField = cleanKey.split(";")[0] ?? "";

    if (baseField === "FN" && !fn) {
      fn = unescapeVCardValue(rawVal).slice(0, 120);
    } else if (baseField === "N" && !structuredFullName) {
      const parts = rawVal.split(";").map(unescapeVCardValue);
      const family = parts[0] ?? "";
      const given = parts[1] ?? "";
      const middle = parts[2] ?? "";
      if (given) givenName = given.slice(0, 80);
      const combined = [given, middle, family].filter(Boolean).join(" ").trim();
      if (combined) structuredFullName = combined.slice(0, 120);
    } else if (baseField === "NICKNAME" && !nickname) {
      nickname = unescapeVCardValue(rawVal).split(",")[0]?.trim().slice(0, 80);
    } else if (baseField === "TEL") {
      const cleanedTel = unescapeVCardValue(rawVal).replace(/^tel:/i, "").trim();
      if (!cleanedTel) continue;
      if (!fallbackPhone) fallbackPhone = cleanedTel;
      if (!preferredPhone && /(?:CELL|MOBILE|PREF|WHATSAPP)/i.test(cleanKey)) {
        preferredPhone = cleanedTel;
      }
    } else if (baseField === "EMAIL" && !email) {
      email = unescapeVCardValue(rawVal).slice(0, 200);
    } else if (baseField === "NOTE") {
      const val = unescapeVCardValue(rawVal);
      if (val) noteParts.push(val);
    } else if (baseField === "ORG") {
      const org = rawVal
        .split(";")
        .map(unescapeVCardValue)
        .filter(Boolean)
        .join(" - ");
      if (org) noteParts.push(`Company: ${org}`);
    } else if (baseField === "TITLE") {
      const title = unescapeVCardValue(rawVal);
      if (title) noteParts.push(`Title: ${title}`);
    }
  }

  const name = fn || structuredFullName;
  const displayName = nickname || givenName || undefined;
  const phone = preferredPhone || fallbackPhone;
  const notes = noteParts.length > 0 ? noteParts.join("\n").slice(0, 2000) : undefined;

  return {
    ...(name ? { name } : {}),
    ...(displayName ? { displayName } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    ...(notes ? { notes } : {}),
  };
}

function parseQueryParamsMap(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  const cleaned = query.replace(/^\?/, "");
  if (!cleaned) return out;
  for (const pair of cleaned.split("&")) {
    if (!pair) continue;
    const eqIdx = pair.indexOf("=");
    const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
    const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : "";
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/g, " ")).trim().toLowerCase();
      const val = decodeURIComponent(rawVal.replace(/\+/g, " ")).trim();
      if (key && val) out[key] = val;
    } catch {
      // Skip malformed percent-encoded sequences safely
    }
  }
  return out;
}

/**
 * Parses deep links such as:
 *   mymail://create-lead?name=Alex+Rivera&phone=%2B61412345678&email=alex%40example.com&notes=VIP
 * Returns null if the URL is not a create-lead intent.
 */
export function parseLeadIntentUrl(rawUrl: string | null | undefined): ParsedLeadIntent | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const qIdx = trimmed.indexOf("?");
  const withoutQuery = (qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed).toLowerCase();
  const queryPart = qIdx >= 0 ? trimmed.slice(qIdx + 1) : "";

  const isCreateLead =
    /^(?:mymail|multies):\/\/create-(?:lead|client)(?:\/|$)/i.test(withoutQuery) ||
    /\/create-(?:lead|client)\/?$/i.test(withoutQuery);

  if (!isCreateLead) return null;

  const params = parseQueryParamsMap(queryPart);
  const fromVcard = params.vcard ? parseVCardText(params.vcard) : {};

  const name = params.name || fromVcard.name;
  const displayName =
    params.displayname ||
    params.greetingname ||
    fromVcard.displayName ||
    (name ? name.split(/\s+/)[0]?.trim() : undefined);
  const phone = params.phone || params.tel || fromVcard.phone;
  const email = params.email || fromVcard.email;
  const notes = params.notes || params.note || fromVcard.notes;
  const source = params.source;

  return {
    ...(name ? { name } : {}),
    ...(displayName ? { displayName } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    ...(notes ? { notes } : {}),
    ...(source ? { source } : {}),
  };
}

/**
 * Parses either a vCard (.vcf) block, a `mymail://create-lead?...` URL,
 * or freeform pasted contact text (name, phone, email).
 */
export function parseSharedLeadPayload(raw: string): ParsedLeadIntent {
  const text = raw.trim();
  if (!text) return {};

  if (/BEGIN:VCARD/i.test(text)) {
    return parseVCardText(text);
  }

  const fromUrl = parseLeadIntentUrl(text);
  if (fromUrl) {
    return fromUrl;
  }

  let name: string | undefined;
  let phone: string | undefined;
  let email: string | undefined;

  const fnMatch = /^FN(?:;[^:]*)?:(.+)$/im.exec(text);
  if (fnMatch?.[1]?.trim()) name = fnMatch[1].trim();
  const telMatch = /^TEL(?:;[^:]*)?:(.+)$/im.exec(text);
  if (telMatch?.[1]?.trim()) phone = telMatch[1].trim();
  const vEmailMatch = /^EMAIL(?:;[^:]*)?:(.+)$/im.exec(text);
  if (vEmailMatch?.[1]?.trim()) email = vEmailMatch[1].trim();

  if (!email) {
    const emailRe = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(text);
    if (emailRe?.[0]) email = emailRe[0].trim();
  }
  if (!phone) {
    const phoneRe = /(?:\+?\d[\d\s\-().]{6,}\d)/.exec(text);
    if (phoneRe?.[0]) phone = phoneRe[0].trim();
  }
  if (!name) {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length >= 2 &&
          !/^(?:BEGIN|END|VERSION|N|FN|TEL|EMAIL|ORG|ADR|NOTE|PRODID):/i.test(l) &&
          !l.includes("@") &&
          !/^\+?\d[\d\s\-().]{6,}$/.test(l),
      );
    if (lines[0]) {
      name = lines[0].replace(/^name\s*:\s*/i, "").trim().slice(0, 80);
    }
  }

  return {
    ...(name ? { name } : {}),
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
  };
}
