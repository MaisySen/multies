/**
 * Open Graph metadata rendering and custom domain resolution for public forms.
 * Keeps SSR / Worker <head> injection lightweight and strictly escaped.
 */
import { and, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { forms } from "../../db/schema";

export interface FormOgHeadInput {
  title: string;
  description?: string;
  url: string;
  imageUrl?: string | null;
  faviconUrl?: string | null;
}

export interface PublicFormOgData {
  title: string;
  description: string;
  imageUrl: string | null;
}

/** Strict HTML text and attribute escaping to prevent tag or attribute breakout. */
export function escapeAttr(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeAssetUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return null;
}

/** Render escaped <title>, meta description, Open Graph, Twitter Card, and optional favicon tags. */
export function renderFormOgHead(input: FormOgHeadInput): string {
  const title = escapeAttr(input.title);
  const description = escapeAttr(input.description ?? "");
  const url = escapeAttr(input.url);
  const imageUrl = safeAssetUrl(input.imageUrl);
  const faviconUrl = safeAssetUrl(input.faviconUrl);
  const twitterCard = imageUrl ? "summary_large_image" : "summary";

  const tags: string[] = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:type" content="website">`,
  ];

  if (imageUrl) {
    const escapedImg = escapeAttr(imageUrl);
    tags.push(`<meta property="og:image" content="${escapedImg}">`);
    tags.push(`<meta name="twitter:image" content="${escapedImg}">`);
  }

  tags.push(`<meta name="twitter:card" content="${twitterCard}">`);
  tags.push(`<meta name="twitter:title" content="${title}">`);
  tags.push(`<meta name="twitter:description" content="${description}">`);

  if (faviconUrl) {
    tags.push(`<link rel="icon" href="${escapeAttr(faviconUrl)}">`);
  }

  return tags.join("\n");
}

function normalizeHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
}

/** Look up an active, enabled public form slug mapped to a custom domain host. */
export async function findFormSlugByHost(deps: Deps, host: string): Promise<string | null> {
  const normalized = normalizeHost(host);
  if (!normalized) return null;
  const row = await deps.db
    .select({ slug: forms.slug })
    .from(forms)
    .where(and(eq(forms.customDomain, normalized), eq(forms.enabled, true), isNull(forms.deletedAt)))
    .get();
  return row?.slug ?? null;
}

interface PartialDefV2 {
  title?: unknown;
  description?: unknown;
  theme?: { backdropImageUrl?: unknown };
  blocks?: Array<{ type?: unknown; mediaUrl?: unknown }>;
}

/** Lightweight lookup for /f/:slug SSR or Worker <head> metadata injection. */
export async function loadPublicFormOg(deps: Deps, slug: string): Promise<PublicFormOgData | null> {
  const normalized = String(slug || "").trim().toLowerCase();
  if (!normalized) return null;

  const row = await deps.db
    .select({
      name: forms.name,
      description: forms.description,
      definitionV2: forms.definitionV2,
    })
    .from(forms)
    .where(and(eq(forms.slug, normalized), eq(forms.enabled, true), isNull(forms.deletedAt)))
    .get();

  if (!row) return null;

  let title = row.name;
  let description = row.description || "";
  let imageUrl: string | null = null;

  if (row.definitionV2) {
    try {
      const def = JSON.parse(row.definitionV2) as PartialDefV2;
      if (typeof def.title === "string" && def.title.trim()) {
        title = def.title.trim();
      }
      if (typeof def.description === "string" && def.description.trim()) {
        description = def.description.trim();
      }
      if (typeof def.theme?.backdropImageUrl === "string") {
        imageUrl = safeAssetUrl(def.theme.backdropImageUrl);
      }
      if (!imageUrl && Array.isArray(def.blocks)) {
        for (const block of def.blocks) {
          if (
            (block.type === "welcome_screen" || block.type === "image") &&
            typeof block.mediaUrl === "string"
          ) {
            const candidate = safeAssetUrl(block.mediaUrl);
            if (candidate) {
              imageUrl = candidate;
              break;
            }
          }
        }
      }
    } catch {
      // Ignore malformed v2 JSON and fall back to base form columns.
    }
  }

  return { title, description, imageUrl };
}
