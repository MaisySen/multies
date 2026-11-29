/** Dates and sizes for an Australian audience: en-AU formats, the device's own time zone. */
import { calFmt } from "./mpar3";
import { currentLocale } from "@/i18n";
/** MPAR2: the language on screen picks the locale (en-AU in English, ne-NP in Nepali, hi-IN in Hindi). */
export const LOCALE = currentLocale();

export function shortDate(iso: string, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    try { return d.toLocaleTimeString(LOCALE, { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " "); } catch { return ""; }
  }
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days < 6) return calFmt(d, { weekday: "short" });
  if (d.getFullYear() === now.getFullYear()) return calFmt(d, { day: "numeric", month: "short" });
  return calFmt(d, { day: "numeric", month: "short", year: "numeric" });
}

export function longDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return calFmt(d, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export function timeLeft(iso: string, now = Date.now()): string {
  const h = Math.round((new Date(iso).getTime() - now) / 3_600_000);
  if (h <= 0) return "expires soon";
  return h < 48 ? `expires in ${h} h` : `expires in ${Math.round(h / 24)} days`;
}

export function bytes(raw: number | bigint): string {
  const n = typeof raw === "bigint" ? Number(raw) : raw;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function initials(nameOrEmail: string | null | undefined): string {
  const s = typeof nameOrEmail === "string" ? nameOrEmail : "";
  if (!s) return "?";
  const base = s.includes("@") && !s.includes(" ") ? s.split("@")[0] : s;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export function displayName(a: { address?: string | null; name?: string | null } | string | null | undefined): string {
  if (!a) return "";
  if (typeof a === "string") return a.trim();
  return (typeof a.name === "string" ? a.name.trim() : "") || (typeof a.address === "string" ? a.address : "");
}

/** Turns "a@b.com, c@d.com" or newline lists into clean addresses. */
export function parseRecipients(input: string): string[] {
  return input.split(/[\s,;]+/).map((s) => s.trim().replace(/^<|>$/g, "")).filter(Boolean);
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function quoteForReply(text: string, from: string, iso: string): string {
  const when = calFmt(new Date(iso), { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  return `\n\nOn ${when}, ${from} wrote:\n${text.split("\n").map((l) => `> ${l}`).join("\n")}`;
}

/** A spend date is a calendar day (YYYY-MM-DD), not a moment: never show a clock time for it. */
export function dayLabel(d: string, now = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return shortDate(d);
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  const diff = Math.round((today.getTime() - day.getTime()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return shortDate(day.toISOString());
}
