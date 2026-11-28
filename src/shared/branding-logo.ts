/**
 * R77: pure logo URL / contrast scheme helpers and brand types shared by the web app shell without
 * pulling Zod validation schemas into cold initial routes (perf R40).
 */
export const HEX = /^#[0-9a-fA-F]{6}$/;
export type Radius = "sharp" | "default" | "round";
export type Density = "comfortable" | "compact";
export type FontId = "system" | "humanist" | "geometric" | "rounded" | "serif" | "mono";
export type Appearance = "system" | "light" | "dark";
export type LogoKind = "mark_light" | "mark_dark" | "wide_light" | "wide_dark";
export const LOGO_KINDS: LogoKind[] = ["mark_light", "mark_dark", "wide_light", "wide_dark"];
/** Logos are small images kept with the workspace (the same storage as attachments): 512 KB each at most. */
export const LOGO_MAX_BYTES = 512 * 1024;
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export interface Brand {
  primary: string | null;
  accent: string | null;
  sidebar: string | null;
  radius: Radius;
  density: Density;
  font: FontId;
  appearance: Appearance;
  /** Members cannot pick their own accent while this is on. */
  locked: boolean;
  preset: string | null;
  /** Logo versions (a short hash per kind) so a logo URL changes when the image does. */
  logos: Partial<Record<LogoKind, string>>;
}

export interface ContrastCheck { id: string; label: string; ratio: number; ok: boolean; fixed: boolean }
export interface Personal { followBrand: boolean; accent: string | null }

export type RGB = [number, number, number];
export function toRgb(h: string): RGB {
  const s = h.replace("#", "");
  const n = parseInt(s.length === 3 ? s.split("").map((c) => c + c).join("") : s, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function toHex([r, g, b]: RGB): string {
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}
export function luminance(h: string): number {
  const [r, g, b] = toRgb(h).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
/** Mixes a towards b by t (0..1). */
export function mix(a: string, b: string, t: number): string {
  const [p, q] = [toRgb(a), toRgb(b)];
  return toHex([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
}
/** White or near black, whichever reads better on bg. */
export function readableOn(bg: string): string {
  return contrast(bg, "#ffffff") >= contrast(bg, "#111113") ? "#ffffff" : "#111113";
}

/** The logo URL for a workspace (public, cached for good: the version changes with the image). */
export function logoUrl(orgId: string, kind: LogoKind, version: string): string {
  return `/api/branding/logo/${encodeURIComponent(orgId)}/${kind}/${version}`;
}

/** The best logo for a scheme: the variant for that scheme, then the other one. */
export function pickLogo(b: Brand, shape: "mark" | "wide", scheme: "light" | "dark"): LogoKind | null {
  const order: LogoKind[] = shape === "mark"
    ? (scheme === "dark" ? ["mark_dark", "mark_light"] : ["mark_light", "mark_dark"])
    : (scheme === "dark" ? ["wide_dark", "wide_light"] : ["wide_light", "wide_dark"]);
  return order.find((k) => b.logos[k]) ?? null;
}

/** The logo variant for a place: on a coloured sidebar the sidebar's own lightness decides, elsewhere the scheme. */
export function logoScheme(b: Pick<Brand, "sidebar">, scheme: "light" | "dark", onSidebar = false): "light" | "dark" {
  if (onSidebar && b.sidebar) return readableOn(b.sidebar) === "#ffffff" ? "dark" : "light";
  return scheme;
}
