import { Appearance, Platform } from "react-native";
import { readPref, writePref } from "@/lib/startup-prefs";
import { isDevanagari } from "@/i18n";

/**
 * Multies 1.13.0 design tokens: deep obsidian dark & studio porcelain light surfaces with subtle
 * specular borders, single decisive brand accent, tonal glass containers, and semantic status
 * reserved strictly for status.
 */
const light = {
  bg: "#F7F6F2",
  surface: "#FFFFFF",
  elevated: "#F0EEE8",
  hover: "#E8E5DD",
  line: "rgba(17,18,21,0.075)",
  lineStrong: "rgba(17,18,21,0.135)",
  specular: "rgba(255,255,255,0.92)",
  glass: "rgba(255,255,255,0.86)",
  glassBorder: "rgba(17,18,21,0.09)",
  fg: "#111215",
  muted: "#5A5D66",
  subtle: "#737782",
  brand: "#0066CC",
  brandFill: "#0066CC",
  brandHover: "#0055AC",
  brandSoft: "rgba(0,102,204,0.09)",
  brandLine: "rgba(0,102,204,0.32)",
  brandFg: "#FFFFFF",
  accentGlow: "rgba(0,102,204,0.12)",
  spark: "#FF6A1A",
  neutralSoft: "rgba(15,23,42,0.045)",
  ok: "#157F3B",
  okSoft: "rgba(21,127,59,0.11)",
  warn: "#A65A00",
  warnSoft: "rgba(255,159,10,0.15)",
  bad: "#C41828",
  badSoft: "rgba(196,24,40,0.10)",
  /** M5: count badges (white text, 4.5:1 or better in both modes). */
  badge: "#C41828",
  shadow: "rgba(10,14,26,0.05)",
};

const dark: typeof light = {
  bg: "#09090B",
  surface: "#131316",
  elevated: "#1C1C21",
  hover: "#24242A",
  line: "rgba(255,255,255,0.08)",
  lineStrong: "rgba(255,255,255,0.14)",
  specular: "rgba(255,255,255,0.11)",
  glass: "rgba(19,19,24,0.80)",
  glassBorder: "rgba(255,255,255,0.12)",
  fg: "#F5F5F7",
  muted: "#A8A8B3",
  subtle: "#868692",
  brand: "#4C9AFF",
  brandFill: "#0A7BFF",
  brandHover: "#66A9FF",
  brandSoft: "rgba(76,154,255,0.14)",
  brandLine: "rgba(76,154,255,0.40)",
  brandFg: "#FFFFFF",
  accentGlow: "rgba(76,154,255,0.16)",
  spark: "#FF6A1A",
  neutralSoft: "rgba(255,255,255,0.055)",
  ok: "#32D760",
  okSoft: "rgba(50,215,96,0.13)",
  warn: "#FFB340",
  warnSoft: "rgba(255,179,64,0.14)",
  bad: "#FF6961",
  badSoft: "rgba(255,105,97,0.13)",
  badge: "#D91C2B",
  shadow: "rgba(0,0,0,0.45)",
};

/**
 * MPAR2: Appearance in Settings. Mode follows the phone (System) or is fixed to Light or Dark; the accent is the Multies
 * blue or Forest (#1F6F43 in light, #4CC38A in dark). Chosen once when the app starts, from the small settings kept on
 * the phone (lib/startup-prefs); changing either restarts the app (lib/app-reload).
 */
export type AppearanceMode = "system" | "light" | "dark";
export type Accent = "blue" | "forest";
export const APPEARANCE_MODES: readonly AppearanceMode[] = ["system", "light", "dark"];
export const ACCENTS: readonly Accent[] = ["blue", "forest"];
const isMode = (v: unknown): v is AppearanceMode => v === "system" || v === "light" || v === "dark";
export const savedMode = (): AppearanceMode => { const v = readPref("appearance"); return isMode(v) ? v : "system"; };
export const savedAccent = (): Accent => (readPref("accent") === "forest" ? "forest" : "blue");
export function saveAppearance(mode: AppearanceMode, accent: Accent) {
  writePref("appearance", mode === "system" ? null : mode);
  writePref("accent", accent === "blue" ? null : accent);
}
export const resolveScheme = (mode: AppearanceMode, system: string | null | undefined): "light" | "dark" =>
  mode === "system" ? (system === "light" ? "light" : "dark") : mode;

const forestLight: Partial<typeof light> = {
  brand: "#1F6F43", brandFill: "#1F6F43", brandHover: "#185A36", brandSoft: "rgba(31,111,67,0.10)", brandLine: "rgba(31,111,67,0.34)", accentGlow: "rgba(31,111,67,0.12)",
};
const forestDark: Partial<typeof light> = {
  brand: "#4CC38A", brandFill: "#1F6F43", brandHover: "#5CD099", brandSoft: "rgba(76,195,138,0.15)", brandLine: "rgba(76,195,138,0.42)", accentGlow: "rgba(76,195,138,0.15)",
};
export function paletteFor(s: "light" | "dark", a: Accent): typeof light {
  const base = s === "light" ? light : dark;
  return a === "forest" ? { ...base, ...(s === "light" ? forestLight : forestDark) } : base;
}

export const mode: AppearanceMode = savedMode();
export const accent: Accent = savedAccent();
export const scheme: "light" | "dark" = resolveScheme(mode, Appearance.getColorScheme());
export const colors = paletteFor(scheme, accent);
export const palettes = { light, dark };

const tall = isDevanagari();
export const lh = (n: number) => (tall ? Math.round(n * 1.2) : n);

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 12, lg: 18, xl: 24, pill: 999 } as const;

export const font = {
  largeTitle: { fontSize: 32, fontWeight: "700" as const, color: colors.fg, letterSpacing: tall ? 0 : -0.55, ...(tall ? { lineHeight: 46 } : {}) },
  title: { fontSize: 26, fontWeight: "700" as const, color: colors.fg, letterSpacing: tall ? 0 : -0.45, ...(tall ? { lineHeight: 38 } : {}) },
  heading: { fontSize: 19, fontWeight: "600" as const, color: colors.fg, letterSpacing: tall ? 0 : -0.25, ...(tall ? { lineHeight: 28 } : {}) },
  headline: { fontSize: 16, fontWeight: "600" as const, color: colors.fg, letterSpacing: tall ? 0 : -0.25, ...(tall ? { lineHeight: 24 } : {}) },
  body: { fontSize: 16, color: colors.fg, lineHeight: lh(22), letterSpacing: tall ? 0 : -0.2 },
  small: { fontSize: 14, color: colors.muted, lineHeight: lh(20), letterSpacing: tall ? 0 : -0.1 },
  tiny: { fontSize: 12, color: colors.subtle, ...(tall ? { lineHeight: 18 } : {}) },
};

export const shadow = Platform.select({
  android: { elevation: scheme === "light" ? 2 : 0 },
  default: { shadowColor: "#000", shadowOpacity: scheme === "light" ? 0.05 : 0.25, shadowRadius: 14, shadowOffset: { width: 0, height: 4 } },
});

export const raised = Platform.select({
  android: { elevation: scheme === "light" ? 6 : 2 },
  default: { shadowColor: "#000", shadowOpacity: scheme === "light" ? 0.11 : 0.55, shadowRadius: 24, shadowOffset: { width: 0, height: 10 } },
});

/** M4 / 1.13.0: architectural deep gradients for hero cards instead of loud neon blocks. */
export const gradient = {
  brand: accent === "forest"
    ? (scheme === "light" ? ["#1E613D", "#123824"] : ["#16271F", "#0D1712"])
    : (scheme === "light" ? ["#0F4C8A", "#1C2E63"] : ["#141D32", "#0D111C"]),
  warm: ["#FF9F0A", "#FF375F"],
} as const;
export const hairline = 1;

/** Liquid Glass & Micro-Aurora optical design tokens (dark & light calibrated). */
export const aurora = {
  brandBlue: scheme === "dark" ? ["#2663EB", "#38BDF8", "#4F46E5"] : ["#3B82F6", "#60A5FA", "#6366F1"],
  substageIndigo: scheme === "dark" ? ["#4338CA", "#818CF8", "#6D28D9"] : ["#6366F1", "#A5B4FC", "#7C3AED"],
  activeEmerald: scheme === "dark" ? ["#059669", "#34D399", "#0384C7"] : ["#10B981", "#6EE7B7", "#0EA5E9"],
  warningAmber: scheme === "dark" ? ["#C2410C", "#FA913D", "#BF175C"] : ["#EA580C", "#FDBA74", "#E11D48"],
} as const;

export const liquidSurface = {
  emeraldGlass: scheme === "dark" ? "rgba(46, 219, 122, 0.24)" : "rgba(21, 127, 59, 0.13)",
  emeraldSolid: "#29B86B",
  emeraldInk: scheme === "dark" ? "#6EE7B7" : "#0F6632",
  topLitBorder:
    scheme === "dark"
      ? (["rgba(255,255,255,0.24)", "rgba(255,255,255,0.08)", "rgba(255,255,255,0.03)"] as const)
      : (["rgba(255,255,255,0.95)", "rgba(15,23,42,0.08)", "rgba(15,23,42,0.05)"] as const),
  topLitEdge: scheme === "dark" ? "rgba(255,255,255,0.20)" : "rgba(255,255,255,0.94)",
  insetCard: scheme === "dark" ? "rgba(18, 18, 22, 0.92)" : "rgba(255, 255, 255, 0.94)",
  insetWell: scheme === "dark" ? "rgba(0, 0, 0, 0.28)" : "rgba(15, 23, 42, 0.035)",
  statusPill: scheme === "dark" ? "rgba(255, 255, 255, 0.06)" : "rgba(15, 23, 42, 0.045)",
} as const;

export const motion = {
  fast: 150,
  base: 210,
  slow: 280,
  sheet: 300,
  spring: { damping: 22, stiffness: 260, mass: 1 },
} as const;

export const TOUCH = 44;
