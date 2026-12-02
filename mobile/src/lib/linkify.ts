/**
 * Pure URL and markdown-link parser for mobile chat, announcements, and meeting routing.
 * Pure JS (zero native dependencies), mirrors src/shared/linkify.ts.
 */
import { API_BASE } from "@/config";

export type MultiesLink =
  | { kind: "meeting"; id: string; path: string }
  | { kind: "guest-meeting"; token: string; path: string }
  | { kind: "room"; id: string; path: string }
  | { kind: "public-room"; orgSlug: string; slug: string; path: string }
  | { kind: "app"; path: string };

export type LinkSegment =
  | { kind: "text"; text: string }
  | { kind: "link"; label: string; href: string; raw: string; multies: MultiesLink | null };

const TRAILING_PUNCT = new Set([".", ",", ";", ":", "!", "?", "]", "}", "'", "\"", ">"]);

export function isSafeHttpUrl(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (!s || /^[\s]*(javascript|data|vbscript|file):/i.test(s)) return false;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const candidate = /^www\./i.test(s) ? `https://${s}` : s;
  if (!isSafeHttpUrl(candidate)) return null;
  try {
    const u = new URL(candidate);
    if (!u.hostname || (!u.hostname.includes(".") && u.hostname !== "localhost" && !/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname))) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

export function classifyMultiesLink(href: string, base = API_BASE): MultiesLink | null {
  if (typeof href !== "string" || !href.trim()) return null;
  let path = "";
  if (href.startsWith("/")) {
    path = href;
  } else {
    if (!isSafeHttpUrl(href)) return null;
    try {
      const target = new URL(href);
      const baseOrigin = new URL(base.replace(/\/+$/, "")).origin;
      if (target.origin !== baseOrigin) return null;
      path = `${target.pathname}${target.search}${target.hash}`;
    } catch {
      return null;
    }
  }
  const cleanPath = path.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  const mtg = /^\/app\/meetings\/([A-Za-z0-9_-]+)$/.exec(cleanPath);
  if (mtg) return { kind: "meeting", id: mtg[1], path };
  const guest = /^\/m\/([A-Za-z0-9_-]+)$/.exec(cleanPath);
  if (guest) return { kind: "guest-meeting", token: guest[1], path };
  const room = /^\/app\/rooms\/([A-Za-z0-9_-]+)$/.exec(cleanPath);
  if (room) return { kind: "room", id: room[1], path };
  const pubRoom = /^\/r\/([^/]+)\/([^/]+)$/.exec(cleanPath);
  if (pubRoom) return { kind: "public-room", orgSlug: decodeURIComponent(pubRoom[1]), slug: decodeURIComponent(pubRoom[2]), path };
  if (/^\/app(\/|$|\?|#)/.test(path)) return { kind: "app", path };
  return null;
}

function trimBareUrl(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (TRAILING_PUNCT.has(ch)) {
      end -= 1;
      continue;
    }
    if (ch === ")") {
      const prefix = raw.slice(0, end);
      let open = 0;
      let close = 0;
      for (const c of prefix) {
        if (c === "(") open += 1;
        else if (c === ")") close += 1;
      }
      if (close > open) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

const LINK_RE = /\[([^\]\r\n]{1,160})\]\(((?:https?:\/\/|www\.)[^\s<>\r\n)]*(?:\([^\s<>\r\n)]*\)[^\s<>\r\n)]*)*)\)|((?:https?:\/\/|www\.)[^\s<>"'\r\n]+)/gi;

export function parseLinks(text: string, base = API_BASE): LinkSegment[] {
  if (!text) return [];
  const out: LinkSegment[] = [];
  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = out[out.length - 1];
    if (prev?.kind === "text") prev.text += chunk;
    else out.push({ kind: "text", text: chunk });
  };

  let last = 0;
  LINK_RE.lastIndex = 0;
  for (const hit of text.matchAll(LINK_RE)) {
    const idx = hit.index ?? 0;
    if (hit[3]) {
      const prevChar = idx > 0 ? text[idx - 1] : "";
      if (/^www\./i.test(hit[3]) && prevChar && !/[\s(<[{'":,=]/.test(prevChar)) continue;
      const { url: rawUrl, trailing } = trimBareUrl(hit[3]);
      const href = normalizeUrl(rawUrl);
      if (!href) continue;
      if (idx > last) pushText(text.slice(last, idx));
      out.push({
        kind: "link",
        label: rawUrl,
        href,
        raw: rawUrl,
        multies: classifyMultiesLink(href, base),
      });
      if (trailing) pushText(trailing);
      last = idx + hit[0].length;
    } else if (hit[1] && hit[2]) {
      const href = normalizeUrl(hit[2]);
      if (!href) continue;
      if (idx > last) pushText(text.slice(last, idx));
      out.push({
        kind: "link",
        label: hit[1],
        href,
        raw: hit[0],
        multies: classifyMultiesLink(href, base),
      });
      last = idx + hit[0].length;
    }
  }
  if (last < text.length) pushText(text.slice(last));
  return out;
}

export function extractMultiesJoinLinks(body: string, base = API_BASE): MultiesLink[] {
  const out: MultiesLink[] = [];
  const seen = new Set<string>();
  for (const seg of parseLinks(body, base)) {
    if (seg.kind !== "link" || !seg.multies) continue;
    if (seg.multies.kind === "app") continue;
    if (seen.has(seg.multies.path)) continue;
    seen.add(seg.multies.path);
    out.push(seg.multies);
  }
  return out;
}
