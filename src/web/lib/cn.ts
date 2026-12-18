import { clsx, type ClassValue } from "clsx";

const TEXT_SIZES = new Set(["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl", "9xl"]);
const TEXT_ALIGN = new Set(["left", "center", "right", "justify", "start", "end"]);
const FONT_WEIGHTS = new Set(["thin", "extralight", "light", "normal", "medium", "semibold", "bold", "extrabold", "black"]);
const BORDER_WIDTHS = new Set(["0", "2", "4", "8"]);
const BG_NON_COLOR = /^(?:clip-|origin-|repeat|no-repeat|fixed|local|scroll|auto|cover|contain|center|top|bottom|left|right|none|gradient-|linear-|radial-|conic-)/;

/**
 * Lightweight zero-dependency Tailwind utility conflict resolver (<1 KB).
 * Keeps the initial web entry bundle comfortably under the 200 KB Lighthouse budget
 * while resolving conflicting sizing, spacing, typography, surface, border, and radius classes.
 */
function conflictGroup(base: string): { group: string; clears?: string[] } | null {
  const b = base.startsWith("!") ? base.slice(1) : base;
  if (b.startsWith("max-w-")) return { group: "max-w" };
  if (b.startsWith("min-w-")) return { group: "min-w" };
  if (b.startsWith("w-")) return { group: "w" };
  if (b.startsWith("max-h-")) return { group: "max-h" };
  if (b.startsWith("min-h-")) return { group: "min-h" };
  if (b.startsWith("h-")) return { group: "h" };
  if (b.startsWith("p-")) return { group: "p", clears: ["px", "py", "pt", "pr", "pb", "pl"] };
  if (b.startsWith("px-")) return { group: "px", clears: ["pl", "pr"] };
  if (b.startsWith("py-")) return { group: "py", clears: ["pt", "pb"] };
  if (/^p[trbl]-/.test(b)) return { group: b.slice(0, 2) };
  if (/^-?m-/.test(b)) return { group: "m", clears: ["mx", "my", "mt", "mr", "mb", "ml"] };
  if (/^-?mx-/.test(b)) return { group: "mx", clears: ["ml", "mr"] };
  if (/^-?my-/.test(b)) return { group: "my", clears: ["mt", "mb"] };
  if (/^-?m[trbl]-/.test(b)) return { group: b.replace(/^-/, "").slice(0, 2) };
  if (b.startsWith("text-")) {
    const rest = b.slice(5);
    if (TEXT_SIZES.has(rest) || /^\[(?:\d|\.|clamp\(|var\(--(?:ds-)?text-)/.test(rest)) return { group: "text-size" };
    if (TEXT_ALIGN.has(rest)) return { group: "text-align" };
    if (rest === "wrap" || rest === "nowrap" || rest === "balance" || rest === "pretty") return { group: "text-wrap" };
    return { group: "text-color" };
  }
  if (b.startsWith("bg-")) {
    const rest = b.slice(3);
    if (!BG_NON_COLOR.test(rest)) return { group: "bg-color" };
  }
  if (b === "border") return { group: "border-w" };
  if (b.startsWith("border-")) {
    const rest = b.slice(7);
    if (BORDER_WIDTHS.has(rest)) return { group: "border-w" };
    if (/^[trblxy](?:-\d+)?$/.test(rest)) return { group: `border-side-${rest[0]}` };
    // A single edge's color must not remove the other three edges' base color.
    if (/^[trblxy]-/.test(rest)) return { group: `border-color-${rest[0]}` };
    if (rest === "solid" || rest === "dashed" || rest === "dotted" || rest === "double" || rest === "none") return { group: "border-style" };
    return { group: "border-color" };
  }
  if (b === "rounded" || b.startsWith("rounded-")) {
    const side = /^rounded-(t|r|b|l|tl|tr|bl|br|s|e|ss|se|es|ee)(?:-|$)/.exec(b);
    return side ? { group: `rounded-${side[1]}` } : { group: "rounded" };
  }
  if (b === "shadow" || b.startsWith("shadow-")) return { group: "shadow" };
  if (b.startsWith("font-")) {
    const rest = b.slice(5);
    if (FONT_WEIGHTS.has(rest)) return { group: "font-weight" };
  }
  if (b.startsWith("gap-x-")) return { group: "gap-x" };
  if (b.startsWith("gap-y-")) return { group: "gap-y" };
  if (b.startsWith("gap-")) return { group: "gap", clears: ["gap-x", "gap-y"] };
  if (b.startsWith("z-")) return { group: "z" };
  return null;
}

function splitModifier(token: string): [string, string] {
  let depth = 0;
  let lastColon = -1;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === ":" && depth === 0) lastColon = i;
  }
  return lastColon === -1 ? ["", token] : [token.slice(0, lastColon + 1), token.slice(lastColon + 1)];
}

export const cn = (...v: ClassValue[]): string => {
  const raw = clsx(v);
  if (!raw) return "";
  const tokens = raw.split(/\s+/).filter(Boolean);
  const kept: (string | null)[] = new Array(tokens.length);
  const seen = new Map<string, number>();

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const [mod, base] = splitModifier(tok);
    const info = conflictGroup(base);
    if (info) {
      const key = `${mod}${info.group}`;
      const prev = seen.get(key);
      if (prev !== undefined) kept[prev] = null;
      if (info.clears) {
        for (const c of info.clears) {
          const ck = `${mod}${c}`;
          const cp = seen.get(ck);
          if (cp !== undefined) {
            kept[cp] = null;
            seen.delete(ck);
          }
        }
      }
      seen.set(key, i);
    }
    kept[i] = tok;
  }
  return kept.filter((t): t is string => t !== null).join(" ");
};
