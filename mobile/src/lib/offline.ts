import { useSyncExternalStore } from "react";
import type { KV } from "./kv";
import type { MessagePage, MessageSummary, ThreadView } from "@/api/types";
import { ApiError } from "@/api/errors";
import { isMfaRequired } from "./auth-keep";

/** How many list pages and threads to keep for reading offline. */
export const CACHE_LIMITS = { lists: 12, threads: 60, tasks: 60 };

let offline = false;
const listeners = new Set<() => void>();
export function setOffline(v: boolean) { if (v !== offline) { offline = v; listeners.forEach((l) => l()); } }
export function useOffline() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => offline, () => offline);
}

/** PRIV1b (MH2): bumped by clearUserData, so an answer that arrives after a clear is not saved again. */
let generation = 0;
export function bumpCacheGeneration() { generation++; }

/**
 * Runs a request; on success the result is cached under `key`. When the network is down the
 * cached copy comes back instead (through `onHit` when given), and the app shows an offline banner.
 */
export async function cached<T>(store: KV, key: string, fetcher: () => Promise<T>, onHit?: (v: T) => T | Promise<T>): Promise<T> {
  const gen = generation;
  try {
    const v = await fetcher();
    setOffline(false);
    // PRIV1b (MH2): a sign out or workspace switch cleared the cache while this was on its way; it belongs to the last one.
    if (gen === generation) store.set(key, JSON.stringify({ at: Date.now(), v })).then(() => prune(store, key)).catch(() => {});
    return v;
  } catch (err) {
    if (err instanceof ApiError && err.isNetwork) {
      setOffline(true);
      const hit = await store.get(key);
      if (hit) {
        try {
          const parsed = JSON.parse(hit) as { v?: T };
          if (parsed && typeof parsed === "object" && "v" in parsed && parsed.v !== undefined) {
            return onHit ? onHit(parsed.v) : parsed.v;
          }
        } catch { /* corrupted cached entry: drop it below */ }
        await store.remove(key).catch(() => {});
      }
    }
    // Login fix (part 5): a workspace asking for two step sign in is not "no longer shared". The saved copy stays for
    // after the check, and isn't shown instead of it either: the error goes up and the check screen takes over.
    if (isMfaRequired(err)) throw err;
    // PRIV1b (P53): gone or no longer shared with this person, so the saved copy goes too.
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) await store.remove(key).catch(() => {});
    throw err;
  }
}

async function prune(store: KV, key: string) {
  const prefix = (["thread:", "list:", "task:", "worklist:"] as const).find((p) => key.startsWith(p));
  if (!prefix) return;
  const limit = prefix === "thread:" ? CACHE_LIMITS.threads : prefix === "task:" ? CACHE_LIMITS.tasks : CACHE_LIMITS.lists;
  const keys = await store.keys(prefix);
  for (const k of keys.slice(limit)) await store.remove(k);
}

/** PRIV1b (P53): the mailboxes in the saved overview (`meta:<mode>:overview`), the ones this person can still open. */
async function overviewIds(store: KV): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const k of await store.keys("meta:")) {
    if (!k.endsWith(":overview")) continue;
    try { for (const m of (JSON.parse((await store.get(k)) ?? "null") as { v: { mailboxes: { id: string }[] } }).v.mailboxes) ids.add(m.id); } catch { /* skip */ }
  }
  return ids;
}

/** The mailboxes saved mail may be shown from: the current overview (`mailboxIds`), else the saved one. */
export async function allowedMailboxes(store: KV, mailboxIds?: readonly string[]): Promise<Set<string>> {
  return mailboxIds ? new Set(mailboxIds) : overviewIds(store);
}

/** PRIV1b (MH5): a saved list page shown offline keeps only mail in the mailboxes this person can still open. */
export async function offlinePage(store: KV, page: MessagePage, mailboxIds?: readonly string[]): Promise<MessagePage> {
  const allowed = await allowedMailboxes(store, mailboxIds);
  const messages = Array.isArray(page?.messages) ? page.messages.filter((m) => m && allowed.has(m.mailboxId)) : [];
  return { ...page, messages };
}

function parseCached<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { v?: T };
    return parsed && typeof parsed === "object" && "v" in parsed && parsed.v !== undefined ? parsed.v : null;
  } catch {
    return null;
  }
}

/**
 * Searches mail already on the phone, for when there's no connection. PRIV1b (P53): only mail in the mailboxes
 * of the current overview (`mailboxIds`, else the saved overview), so a share taken away is not searched.
 */
export async function searchCache(store: KV, query: string, mailboxIds?: readonly string[]): Promise<MessageSummary[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const allowed = await allowedMailboxes(store, mailboxIds);
  if (!allowed.size) return [];
  const seen = new Map<string, MessageSummary>();
  for (const k of await store.keys("list:")) {
    const page = parseCached<MessagePage>(await store.get(k));
    if (!Array.isArray(page?.messages)) continue;
    for (const m of page.messages) {
      if (m && typeof m.id === "string") seen.set(m.id, m);
    }
  }
  for (const k of await store.keys("thread:")) {
    const view = parseCached<ThreadView>(await store.get(k));
    if (!Array.isArray(view?.thread)) continue;
    for (const m of view.thread) {
      if (!m || typeof m.id !== "string") continue;
      const prev = seen.get(m.id);
      seen.set(m.id, { ...(prev ?? m), snippet: typeof m.text === "string" ? m.text.slice(0, 200) : (prev?.snippet ?? m.snippet ?? "") });
    }
  }
  return [...seen.values()]
    .filter((m) => allowed.has(m.mailboxId))
    .filter((m) => [m.subject, m.snippet, m.from?.address ?? "", m.from?.name ?? ""].join(" ").toLowerCase().includes(q))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}
