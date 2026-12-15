/**
 * Workspace Brand Kits & SSRF-safe Auto Brand Kit Extractor (Forms v3).
 * Extracts brand colors, logo/favicon, typography, and site name from a public URL
 * with strict SSRF protection, timeout, byte cap, and clean degradation on network errors.
 */
import { and, desc, eq } from "drizzle-orm";
import type { Deps } from "../../context";
import { workspaceBrandKits } from "../../db/schema";
import { HttpError, notFound } from "../../lib/errors";
import { isPrivateAddress } from "../../lib/safe-fetch";
import { isPublicHost } from "../../lib/ssrf";
import { assertWritable, recordWrite, sortableId, type SuiteActor } from "../suite/common";
import { contrastRatio, suggestAccessibleTextColor } from "@/shared/form-engine-v2";

export interface BrandKitDraft {
  name: string;
  sourceUrl: string | null;
  logoUrl: string | null;
  primaryColor: string;
  bgColor: string;
  cardColor: string;
  textColor: string;
  fontFamily: string;
  buttonStyle: "rounded" | "pill" | "square" | "solid" | "outline";
}

export interface BrandKitRecord extends BrandKitDraft {
  id: string;
  orgId: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExtractedPageContext {
  url: string;
  title: string;
  description: string;
  headings: string[];
  bodyExcerpt: string;
  brandKit: BrandKitDraft;
}

export interface ExtractBrandKitOptions {
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

const DEFAULT_PRIMARY = "#2563eb";
const DEFAULT_BG = "#f8fafc";
const DEFAULT_CARD = "#ffffff";
const DEFAULT_TEXT = "#0f172a";
const DEFAULT_FONT = "Inter, system-ui, sans-serif";
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 262_144;
const MAX_REDIRECTS = 3;

const ALLOWED_BUTTON_STYLES = new Set(["rounded", "pill", "square", "solid", "outline"]);
const HEX_COLOR_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

function normalizeHex(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback;
  const m = HEX_COLOR_RE.exec(raw.trim());
  if (!m) return fallback;
  let hex = m[1].toLowerCase();
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  return `#${hex}`;
}

function tryNormalizeHex(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = HEX_COLOR_RE.exec(raw.trim());
  if (!m) return null;
  let hex = m[1].toLowerCase();
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  return `#${hex}`;
}

function normalizeButtonStyle(raw: string | null | undefined): BrandKitDraft["buttonStyle"] {
  const s = (raw ?? "").trim().toLowerCase();
  if (ALLOWED_BUTTON_STYLES.has(s)) return s as BrandKitDraft["buttonStyle"];
  return "rounded";
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanHostnameLabel(hostname: string): string {
  const bare = hostname.replace(/^www\./i, "").split(".")[0] ?? hostname;
  return bare ? bare.charAt(0).toUpperCase() + bare.slice(1) : "Brand Kit";
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[") || host.includes(":");
}

/**
 * Validates that a URL uses http/https and targets a public host (blocks private IPs,
 * localhost, link-local metadata addresses, credentials, and non-standard ports).
 */
export function assertSafeBrandUrl(rawUrl: string): URL {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed || trimmed.length > 1000) {
    throw new HttpError(422, "unsafe_url", "Enter a valid public website URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(422, "unsafe_url", "Enter a valid website URL starting with http:// or https://.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(422, "unsafe_url", "Only http and https URLs are supported.");
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(422, "unsafe_url", "URLs with embedded credentials are not allowed.");
  }
  if (parsed.port && parsed.port !== "80" && parsed.port !== "443") {
    throw new HttpError(422, "unsafe_url", "Only standard web ports (80 and 443) are supported.");
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) {
    throw new HttpError(422, "unsafe_url", "Enter a valid public website URL.");
  }

  // Reject numeric/hex IP tricks and private addresses
  if (/^[0-9.]+$/.test(host) || /^(0x[0-9a-f]+\.?)+$/i.test(host)) {
    if (!isIpLiteral(host) || isPrivateAddress(host)) {
      throw new HttpError(422, "unsafe_url", "Private or loopback network addresses are not allowed.");
    }
  }
  if (isIpLiteral(host) && isPrivateAddress(host)) {
    throw new HttpError(422, "unsafe_url", "Private or loopback network addresses are not allowed.");
  }
  if (!isPublicHost(host)) {
    throw new HttpError(422, "unsafe_url", "Private or local hostnames are not allowed.");
  }

  return parsed;
}

async function fetchHtmlCapped(
  initialUrl: URL,
  opts: ExtractBrandKitOptions,
): Promise<{ finalUrl: URL; html: string } | null> {
  const fetcher = opts.fetcher ?? globalThis.fetch;
  const timeoutMs = Math.max(500, Math.min(15_000, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const maxBytes = Math.max(4_096, Math.min(1_048_576, opts.maxBytes ?? DEFAULT_MAX_BYTES));
  const deadline = Date.now() + timeoutMs;

  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), remaining);
    let res: Response;
    try {
      res = await fetcher(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: ctl.signal,
        headers: {
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
          "user-agent": "Mozilla/5.0 (compatible; MultiesBrandExtractor/1.0)",
          "accept-language": "en",
        },
      });
    } catch {
      clearTimeout(timer);
      return null;
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      clearTimeout(timer);
      try {
        await res.body?.cancel();
      } catch {
        // Ignore stream cancellation error.
      }
      if (!location || hop >= MAX_REDIRECTS) return null;
      try {
        currentUrl = assertSafeBrandUrl(new URL(location, currentUrl).toString());
      } catch {
        return null;
      }
      continue;
    }

    try {
      if (!res.ok) return null;
      if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (total < maxBytes) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          const remainingBytes = maxBytes - total;
          chunks.push(value.byteLength > remainingBytes ? value.subarray(0, remainingBytes) : value);
          total += Math.min(value.byteLength, remainingBytes);
        }
        try {
          await reader.cancel();
        } catch {
          // Ignore stream cancel error.
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        return { finalUrl: currentUrl, html: new TextDecoder("utf-8", { fatal: false }).decode(merged) };
      }

      const rawText = await res.text();
      return { finalUrl: currentUrl, html: rawText.slice(0, maxBytes) };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

function getAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`, "i");
  const m = re.exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
}

function resolveHttpUrl(raw: string | null | undefined, base: URL): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("javascript:")) return null;
  try {
    const resolved = new URL(trimmed, base);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    return resolved.toString().slice(0, 600);
  } catch {
    return null;
  }
}

function isNearWhiteOrBlack(hex: string): boolean {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max === 0 ? 0 : (max - min) / max;
  const lum = (r + g + b) / 3;
  return sat < 0.12 && (lum > 235 || lum < 25);
}

function parseBrandFromHtml(html: string, baseUrl: URL): {
  title: string;
  description: string;
  headings: string[];
  bodyExcerpt: string;
  brandKit: BrandKitDraft;
} {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];

  let siteName = "";
  let description = "";
  let themeColor: string | null = null;
  let ogImage: string | null = null;
  let appleTouchIcon: string | null = null;
  let favicon: string | null = null;
  let googleFont: string | null = null;

  for (const tag of metaTags) {
    const name = (getAttr(tag, "name") ?? "").toLowerCase();
    const prop = (getAttr(tag, "property") ?? "").toLowerCase();
    const content = getAttr(tag, "content");
    if (!content) continue;

    if (prop === "og:site_name" && !siteName) siteName = decodeHtmlEntities(content).slice(0, 80);
    if ((name === "description" || prop === "og:description") && !description) {
      description = decodeHtmlEntities(content).slice(0, 300);
    }
    if (name === "theme-color" && !themeColor) {
      themeColor = tryNormalizeHex(content);
    }
    if (prop === "og:image" && !ogImage) {
      ogImage = resolveHttpUrl(content, baseUrl);
    }
  }

  for (const tag of linkTags) {
    const rel = (getAttr(tag, "rel") ?? "").toLowerCase();
    const href = getAttr(tag, "href");
    if (!href) continue;

    if (rel.includes("apple-touch-icon") && !appleTouchIcon) {
      appleTouchIcon = resolveHttpUrl(href, baseUrl);
    } else if (/\bicon\b/.test(rel) && !favicon) {
      favicon = resolveHttpUrl(href, baseUrl);
    }

    if (!googleFont && /fonts\.googleapis\.com\/css/i.test(href)) {
      try {
        const fontUrl = new URL(href, baseUrl);
        const famParam = fontUrl.searchParams.get("family");
        if (famParam) {
          const cleanFam = famParam.split(":")[0]?.replace(/\+/g, " ").trim();
          if (cleanFam && /^[A-Za-z0-9\s-]{2,60}$/.test(cleanFam)) {
            googleFont = `${cleanFam}, system-ui, sans-serif`;
          }
        }
      } catch {
        // Ignore malformed Google Fonts URL.
      }
    }
  }

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const rawTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]).slice(0, 120) : "";
  const shortTitle = rawTitle.split(/\s+[|:-]\s+/)[0]?.trim() || rawTitle;
  const brandName = (siteName || shortTitle || cleanHostnameLabel(baseUrl.hostname)).slice(0, 80);

  // Extract inline <style> blocks for CSS custom properties, colors, and font-family
  const styleBlocks: string[] = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = styleRe.exec(html)) !== null) {
    styleBlocks.push(sm[1]);
  }
  const styleText = styleBlocks.join("\n");

  const cssPrimaryMatch = /--(?:color-)?(?:primary|brand|accent)(?:-color)?\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(styleText);
  const cssBgMatch = /--(?:color-)?(?:bg|background|surface)(?:-color)?\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(styleText)
    ?? /body\s*\{[^}]*background(?:-color)?\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(styleText);
  const cssCardMatch = /--(?:color-)?(?:card|panel)(?:-color)?\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(styleText);
  const cssTextMatch = /--(?:color-)?(?:text|foreground|ink)(?:-color)?\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(styleText)
    ?? /body\s*\{[^}]*(?:^|[;\s])color\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(styleText);

  let primaryColor = themeColor ?? tryNormalizeHex(cssPrimaryMatch?.[1]) ?? null;
  if (!primaryColor) {
    const hexCounts = new Map<string, number>();
    const allHexes = styleText.match(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi) ?? [];
    for (const rawHex of allHexes) {
      const norm = tryNormalizeHex(rawHex);
      if (!norm || isNearWhiteOrBlack(norm)) continue;
      hexCounts.set(norm, (hexCounts.get(norm) ?? 0) + 1);
    }
    const bestHex = [...hexCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    primaryColor = bestHex ?? DEFAULT_PRIMARY;
  }

  const bgColor = tryNormalizeHex(cssBgMatch?.[1]) ?? DEFAULT_BG;
  const cardColor = tryNormalizeHex(cssCardMatch?.[1]) ?? (contrastRatio("#ffffff", bgColor) < 1.2 ? "#ffffff" : DEFAULT_CARD);
  let textColor = tryNormalizeHex(cssTextMatch?.[1]) ?? DEFAULT_TEXT;
  if (contrastRatio(textColor, cardColor) < 4.5) {
    textColor = suggestAccessibleTextColor(cardColor);
  }

  let fontFamily = googleFont;
  if (!fontFamily) {
    const fontMatch = /font-family\s*:\s*([^;}{]{2,120})/i.exec(styleText);
    if (fontMatch?.[1]) {
      const cleaned = fontMatch[1].replace(/["']/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
      if (cleaned && !/inherit|initial|unset/i.test(cleaned)) {
        fontFamily = cleaned;
      }
    }
  }

  const logoUrl = ogImage ?? appleTouchIcon ?? favicon ?? null;

  // Extract headings & plain body excerpt for AI URL-to-Form builder
  const headings: string[] = [];
  const headingRe = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = headingRe.exec(html)) !== null && headings.length < 12) {
    const text = decodeHtmlEntities(hm[1].replace(/<[^>]+>/g, " "));
    if (text && text.length <= 160) headings.push(text);
  }

  const strippedBody = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const bodyExcerpt = decodeHtmlEntities(strippedBody).slice(0, 2000);

  return {
    title: rawTitle || brandName,
    description,
    headings,
    bodyExcerpt,
    brandKit: {
      name: brandName,
      sourceUrl: baseUrl.toString(),
      logoUrl,
      primaryColor,
      bgColor,
      cardColor,
      textColor,
      fontFamily: fontFamily || DEFAULT_FONT,
      buttonStyle: "rounded",
    },
  };
}

export async function extractPageContextFromUrl(
  rawUrl: string,
  opts: ExtractBrandKitOptions = {},
): Promise<ExtractedPageContext> {
  const safeUrl = assertSafeBrandUrl(rawUrl);
  const fetched = await fetchHtmlCapped(safeUrl, opts);
  if (!fetched || !fetched.html.trim()) {
    const fallbackName = cleanHostnameLabel(safeUrl.hostname);
    return {
      url: safeUrl.toString(),
      title: fallbackName,
      description: "",
      headings: [],
      bodyExcerpt: "",
      brandKit: {
        name: fallbackName,
        sourceUrl: safeUrl.toString(),
        logoUrl: null,
        primaryColor: DEFAULT_PRIMARY,
        bgColor: DEFAULT_BG,
        cardColor: DEFAULT_CARD,
        textColor: DEFAULT_TEXT,
        fontFamily: DEFAULT_FONT,
        buttonStyle: "rounded",
      },
    };
  }

  const parsed = parseBrandFromHtml(fetched.html, fetched.finalUrl);
  return {
    url: fetched.finalUrl.toString(),
    title: parsed.title,
    description: parsed.description,
    headings: parsed.headings,
    bodyExcerpt: parsed.bodyExcerpt,
    brandKit: parsed.brandKit,
  };
}

export async function extractBrandKitFromUrl(
  url: string,
  opts: ExtractBrandKitOptions = {},
): Promise<BrandKitDraft> {
  const ctx = await extractPageContextFromUrl(url, opts);
  return ctx.brandKit;
}

function presentBrandKit(row: typeof workspaceBrandKits.$inferSelect): BrandKitRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    sourceUrl: row.sourceUrl ?? null,
    logoUrl: row.logoUrl ?? null,
    primaryColor: row.primaryColor,
    bgColor: row.bgColor,
    cardColor: row.cardColor,
    textColor: row.textColor,
    fontFamily: row.fontFamily,
    buttonStyle: normalizeButtonStyle(row.buttonStyle),
    isDefault: Boolean(row.isDefault),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listBrandKits(deps: Deps, orgId: string): Promise<BrandKitRecord[]> {
  const rows = await deps.db
    .select()
    .from(workspaceBrandKits)
    .where(eq(workspaceBrandKits.orgId, orgId))
    .orderBy(desc(workspaceBrandKits.isDefault), desc(workspaceBrandKits.updatedAt))
    .all();
  return rows.map(presentBrandKit);
}

export interface CreateBrandKitInput {
  name: string;
  sourceUrl?: string | null;
  logoUrl?: string | null;
  primaryColor?: string;
  bgColor?: string;
  cardColor?: string;
  textColor?: string;
  fontFamily?: string;
  buttonStyle?: string;
  isDefault?: boolean;
}

export async function createBrandKit(
  deps: Deps,
  actor: SuiteActor,
  input: CreateBrandKitInput,
): Promise<BrandKitRecord> {
  assertWritable(actor);
  const name = input.name.trim().slice(0, 80);
  if (!name) {
    throw new HttpError(422, "validation_failed", "Brand kit name is required.");
  }
  const now = deps.now();
  const id = sortableId("bkt", now.getTime());
  const isDefault = Boolean(input.isDefault);

  if (isDefault) {
    await deps.db
      .update(workspaceBrandKits)
      .set({ isDefault: false, updatedAt: now })
      .where(eq(workspaceBrandKits.orgId, actor.orgId));
  }

  const row: typeof workspaceBrandKits.$inferInsert = {
    id,
    orgId: actor.orgId,
    name,
    sourceUrl: input.sourceUrl ? input.sourceUrl.trim().slice(0, 600) : null,
    logoUrl: input.logoUrl ? input.logoUrl.trim().slice(0, 600) : null,
    primaryColor: normalizeHex(input.primaryColor, DEFAULT_PRIMARY),
    bgColor: normalizeHex(input.bgColor, DEFAULT_BG),
    cardColor: normalizeHex(input.cardColor, DEFAULT_CARD),
    textColor: normalizeHex(input.textColor, DEFAULT_TEXT),
    fontFamily: (input.fontFamily ?? DEFAULT_FONT).trim().slice(0, 120) || DEFAULT_FONT,
    buttonStyle: normalizeButtonStyle(input.buttonStyle),
    isDefault,
    createdAt: now,
    updatedAt: now,
  };

  await deps.db.insert(workspaceBrandKits).values(row);

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: id,
    op: "create",
    verb: "brand_kit.created",
    data: { name, isDefault },
  });

  const inserted = await deps.db
    .select()
    .from(workspaceBrandKits)
    .where(and(eq(workspaceBrandKits.id, id), eq(workspaceBrandKits.orgId, actor.orgId)))
    .get();
  return presentBrandKit(inserted!);
}

export async function updateBrandKit(
  deps: Deps,
  actor: SuiteActor,
  kitId: string,
  patch: Partial<CreateBrandKitInput>,
): Promise<BrandKitRecord> {
  assertWritable(actor);
  const existing = await deps.db
    .select()
    .from(workspaceBrandKits)
    .where(and(eq(workspaceBrandKits.id, kitId), eq(workspaceBrandKits.orgId, actor.orgId)))
    .get();
  if (!existing) throw notFound("Brand kit");

  const now = deps.now();
  if (patch.isDefault === true) {
    await deps.db
      .update(workspaceBrandKits)
      .set({ isDefault: false, updatedAt: now })
      .where(eq(workspaceBrandKits.orgId, actor.orgId));
  }

  const set: Partial<typeof workspaceBrandKits.$inferInsert> = { updatedAt: now };
  if (patch.name !== undefined) {
    const clean = patch.name.trim().slice(0, 80);
    if (!clean) throw new HttpError(422, "validation_failed", "Brand kit name cannot be empty.");
    set.name = clean;
  }
  if (patch.sourceUrl !== undefined) set.sourceUrl = patch.sourceUrl ? patch.sourceUrl.trim().slice(0, 600) : null;
  if (patch.logoUrl !== undefined) set.logoUrl = patch.logoUrl ? patch.logoUrl.trim().slice(0, 600) : null;
  if (patch.primaryColor !== undefined) set.primaryColor = normalizeHex(patch.primaryColor, existing.primaryColor);
  if (patch.bgColor !== undefined) set.bgColor = normalizeHex(patch.bgColor, existing.bgColor);
  if (patch.cardColor !== undefined) set.cardColor = normalizeHex(patch.cardColor, existing.cardColor);
  if (patch.textColor !== undefined) set.textColor = normalizeHex(patch.textColor, existing.textColor);
  if (patch.fontFamily !== undefined) set.fontFamily = patch.fontFamily.trim().slice(0, 120) || existing.fontFamily;
  if (patch.buttonStyle !== undefined) set.buttonStyle = normalizeButtonStyle(patch.buttonStyle);
  if (patch.isDefault !== undefined) set.isDefault = Boolean(patch.isDefault);

  await deps.db
    .update(workspaceBrandKits)
    .set(set)
    .where(and(eq(workspaceBrandKits.id, kitId), eq(workspaceBrandKits.orgId, actor.orgId)));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: kitId,
    op: "update",
    verb: "brand_kit.updated",
  });

  const updated = await deps.db
    .select()
    .from(workspaceBrandKits)
    .where(and(eq(workspaceBrandKits.id, kitId), eq(workspaceBrandKits.orgId, actor.orgId)))
    .get();
  return presentBrandKit(updated!);
}

export async function setDefaultBrandKit(
  deps: Deps,
  actor: SuiteActor,
  kitId: string,
): Promise<BrandKitRecord> {
  return updateBrandKit(deps, actor, kitId, { isDefault: true });
}

export async function deleteBrandKit(
  deps: Deps,
  actor: SuiteActor,
  kitId: string,
): Promise<{ ok: true; id: string }> {
  assertWritable(actor);
  const existing = await deps.db
    .select({ id: workspaceBrandKits.id })
    .from(workspaceBrandKits)
    .where(and(eq(workspaceBrandKits.id, kitId), eq(workspaceBrandKits.orgId, actor.orgId)))
    .get();
  if (!existing) throw notFound("Brand kit");

  await deps.db
    .delete(workspaceBrandKits)
    .where(and(eq(workspaceBrandKits.id, kitId), eq(workspaceBrandKits.orgId, actor.orgId)));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: kitId,
    op: "delete",
    verb: "brand_kit.deleted",
  });

  return { ok: true, id: kitId };
}
