import type { KV } from "./kv";

/** Decayed local frecency for recent searches (0 server writes, backwards-compatible with string[]). */
const KEY = "search:recent";
const FRECENCY_KEY = "search:recent:v2";
export const RECENT_MAX = 6;
const MAX_STORED = 32;
const HOUR_MS = 3_600_000;

interface FrecencyItem {
  q: string;
  at: number;
  count: number;
  events: { at: number; weight: number }[];
}

export function scoreRecent(item: FrecencyItem, now = Date.now()): number {
  const freq = Math.log2(Math.max(1, item.count) + 2);
  let recency = 0;
  for (const ev of item.events.slice(0, 10)) {
    if (ev.at > now) continue;
    const h = Math.floor((now - ev.at) / HOUR_MS);
    recency += ev.weight * Math.exp(-0.1 * h);
  }
  return 0.7 * freq + 0.3 * recency;
}

export async function readRecent(store: KV): Promise<string[]> {
  try {
    const v2 = await store.get(FRECENCY_KEY);
    if (v2) {
      const parsed = JSON.parse(v2) as unknown;
      if (Array.isArray(parsed)) {
        const now = Date.now();
        return parsed
          .filter((x): x is FrecencyItem => !!x && typeof x === "object" && typeof (x as FrecencyItem).q === "string")
          .sort((a, b) => scoreRecent(b, now) - scoreRecent(a, now) || b.at - a.at)
          .slice(0, RECENT_MAX)
          .map((x) => x.q);
      }
    }
    const raw = await store.get(KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Puts `q` first and updates decayed frecency store, keeping RECENT_MAX. Ignores one-letter searches. */
export function pushRecent(list: string[], q: string): string[] {
  const t = q.trim();
  if (t.length < 2) return list;
  return [t, ...list.filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, RECENT_MAX);
}

export async function saveRecent(store: KV, list: string[], usedQuery?: string): Promise<void> {
  try {
    const clipped = list.slice(0, RECENT_MAX);
    await store.set(KEY, JSON.stringify(clipped));
    if (!clipped.length) {
      await store.set(FRECENCY_KEY, JSON.stringify([]));
      return;
    }
    const now = Date.now();
    const raw = await store.get(FRECENCY_KEY);
    const cur: FrecencyItem[] = raw ? (JSON.parse(raw) as FrecencyItem[]) : [];
    const map = new Map<string, FrecencyItem>(
      Array.isArray(cur) ? cur.filter((x) => x && typeof x.q === "string").map((x) => [x.q.toLowerCase(), x]) : [],
    );
    const target = (usedQuery ?? clipped[0]).trim();
    if (target.length >= 2) {
      const k = target.toLowerCase();
      const prev = map.get(k);
      const events = [{ at: now, weight: 2 }, ...(prev?.events ?? [])].slice(0, 10);
      map.set(k, { q: target, at: now, count: (prev?.count ?? 0) + 1, events });
    }
    const next = [...map.values()].sort((a, b) => scoreRecent(b, now) - scoreRecent(a, now) || b.at - a.at).slice(0, MAX_STORED);
    await store.set(FRECENCY_KEY, JSON.stringify(next));
  } catch {
    /* a full store just forgets */
  }
}
