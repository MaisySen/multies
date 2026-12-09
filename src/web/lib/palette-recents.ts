/**
 * Client-side decayed frecency for Quick Open / Command Palette (0 server / D1 writes).
 * Keeps existing readRecents / recordRecent / clearRecents / pushRecent / hintForUrl API
 * compatible while ranking by 0.7 * log2(count + 2) + 0.3 * sum(weight * exp(-0.1 * hours)).
 */
export type RecentKind = "item" | "command";
export type FrecencyAction = "open" | "dismiss";

export interface FrecencyEvent {
  at: number;
  weight: number;
}

export interface Recent {
  kind: RecentKind;
  id: string;
  label: string;
  url?: string;
  hint?: string;
  at: number;
  count?: number;
  events?: FrecencyEvent[];
}

const KEY = "multies-palette-recents";
/** Up to 5 shown per kind in the empty menu; up to 64 kept in local frecency history. */
export const RECENT_LIMIT = 5;
export const FRECENCY_MAX_STORED = 64;
export const MAX_RECENT_EVENTS = 10;
const HOUR_MS = 3_600_000;

export const ACTION_WEIGHT: Record<FrecencyAction, number> = {
  open: 2.0,
  dismiss: -1.0,
};

/** Computes decayed frecency score for one record at `now`. */
export function scoreFrecency(entry: Pick<Recent, "at" | "count" | "events">, now = Date.now()): number {
  const count = Math.max(1, entry.count ?? entry.events?.length ?? 1);
  const frequency = Math.log2(count + 2);
  const events: FrecencyEvent[] = entry.events?.length ? entry.events : [{ at: entry.at, weight: ACTION_WEIGHT.open }];
  let recency = 0;
  for (const ev of events.slice(0, MAX_RECENT_EVENTS)) {
    if (ev.at > now) continue;
    const hours = Math.floor((now - ev.at) / HOUR_MS);
    recency += ev.weight * Math.exp(-0.1 * hours);
  }
  return 0.7 * frequency + 0.3 * recency;
}

function isValidRecent(r: unknown): r is Recent {
  if (!r || typeof r !== "object") return false;
  const x = r as Recent;
  return (
    typeof x.id === "string" &&
    typeof x.label === "string" &&
    (x.kind === "item" || x.kind === "command") &&
    typeof x.at === "number"
  );
}

function read(): Recent[] {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter(isValidRecent) : [];
  } catch {
    return [];
  }
}

function write(list: Recent[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, FRECENCY_MAX_STORED)));
  } catch {
    /* storage full or blocked: recents are optional */
  }
}

/** Puts or updates one entry in the frecency store, preserving bounded recent events. */
export function pushRecent(
  list: Recent[],
  entry: Omit<Recent, "at">,
  now = Date.now(),
  action: FrecencyAction = "open",
): Recent[] {
  const existing = list.find((r) => r.kind === entry.kind && r.id === entry.id);
  const weight = ACTION_WEIGHT[action];
  const prevEvents: FrecencyEvent[] = existing?.events?.length
    ? existing.events
    : existing
      ? [{ at: existing.at, weight: ACTION_WEIGHT.open }]
      : [];
  const nextEvents = [{ at: now, weight }, ...prevEvents].slice(0, MAX_RECENT_EVENTS);
  const nextCount = Math.max(1, (existing?.count ?? prevEvents.length) + (action === "open" ? 1 : 0));
  const updated: Recent = {
    ...existing,
    ...entry,
    at: action === "open" ? now : existing?.at ?? now,
    count: nextCount,
    events: nextEvents,
  };
  const rest = list.filter((r) => !(r.kind === entry.kind && r.id === entry.id));
  const merged = [updated, ...rest].sort((a, b) => scoreFrecency(b, now) - scoreFrecency(a, now) || b.at - a.at);
  const items = merged.filter((r) => r.kind === "item").slice(0, RECENT_LIMIT);
  const commands = merged.filter((r) => r.kind === "command").slice(0, RECENT_LIMIT);
  return [...items, ...commands];
}

export function recordRecent(entry: Omit<Recent, "at">) {
  write(pushRecent(read(), entry, Date.now(), "open"));
}

export function recordDismissal(kind: RecentKind, id: string, label = id) {
  const list = read();
  if (!list.some((r) => r.kind === kind && r.id === id)) return;
  write(pushRecent(list, { kind, id, label }, Date.now(), "dismiss"));
}

export function readRecents(kind: RecentKind, now = Date.now(), limit = RECENT_LIMIT): Recent[] {
  return read()
    .filter((r) => r.kind === kind)
    .sort((a, b) => scoreFrecency(b, now) - scoreFrecency(a, now) || b.at - a.at)
    .slice(0, limit);
}

export function clearRecents() {
  write([]);
}

/** A short label for a content URL when the result had no title to hand. */
export function hintForUrl(url: string): string {
  const seg = url.replace(/^\/app\//, "").split(/[/?#]/)[0];
  const names: Record<string, string> = {
    mail: "Mail",
    tasks: "Task",
    docs: "Doc",
    chat: "Chat",
    contacts: "Contact",
    deals: "Deal",
    meetings: "Meeting",
    forms: "Form",
    domains: "Domain",
    channels: "Channel",
  };
  return names[seg] ?? "Page";
}
