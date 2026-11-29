/**
 * R34: every badge in the app reads one query, GET /api/counts (mail, chat, notifications, triage, tasks). It
 * refetches on focus, every 30 s, on a push for an open page, and whenever one of the older per-area count queries is
 * invalidated (chat unread, triage count, notifications count, mail), so code that already says "counts changed"
 * keeps working. The server answers 304 when nothing moved.
 */
import { useEffect } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { PUSH_ON_PAGE_EVENT } from "./sw-client";

export interface Counts {
  mail: { inbox: number; important: number; other: number };
  chat: { unread: number; mentions: number };
  notifications: { unread: number };
  triage: number;
  tasks: { dueToday: number; overdue: number };
  at: string;
}

export const COUNTS_KEY = ["counts"] as const;
/** Query keys whose invalidation means a badge may have moved. */
const WATCH = new Set(["chat|unread", "triage|count", "notifications|count", "notifications", "mail", "threads", "triage"]);

function tz() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; }
}

/** Unread mail for badges: Important / Primary only (excludes Other / Updates / Promotions noise), falling back to inbox when split counts are disabled. */
export function mailBadgeCount(c: Counts | undefined): number {
  if (!c) return 0;
  return c.mail.important === 0 && c.mail.other === 0 ? c.mail.inbox : c.mail.important;
}

/** Badge total for the tab title and the app icon: unread chat, unread notifications and non-noise Inbox mail. */
export function badgeTotal(c: Counts | undefined): number {
  if (!c) return 0;
  return c.chat.unread + c.notifications.unread + mailBadgeCount(c);
}

/** "(3) Mail · Multies" from "Mail · Multies" and 3; a 0 drops the prefix. */
export function titleWithCount(title: string, n: number): string {
  const bare = title.replace(/^\(\d+\+?\) /, "");
  return n > 0 ? `(${n > 99 ? "99+" : n}) ${bare}` : bare;
}

export function watchCountInvalidations(qc: QueryClient) {
  return qc.getQueryCache().subscribe((e) => {
    if (e.type !== "updated" || e.action.type !== "invalidate") return;
    const key = e.query.queryKey as unknown[];
    if (key[0] === "counts") return;
    if (WATCH.has(`${String(key[0])}|${String(key[1])}`) || WATCH.has(String(key[0]))) void qc.invalidateQueries({ queryKey: COUNTS_KEY });
  });
}

const countListeners = new WeakMap<QueryClient, { n: number; stop: () => void }>();

export function useCounts(enabled: boolean) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: COUNTS_KEY, enabled, refetchInterval: 60_000, refetchIntervalInBackground: false, refetchOnWindowFocus: false, staleTime: 30_000,
    queryFn: () => api.get<Counts>(`/counts${tz() ? `?tz=${encodeURIComponent(tz())}` : ""}`),
  });
  useEffect(() => {
    if (!enabled) return;
    let entry = countListeners.get(qc);
    if (!entry) {
      const off = watchCountInvalidations(qc);
      const onPush = () => void qc.invalidateQueries({ queryKey: COUNTS_KEY });
      window.addEventListener(PUSH_ON_PAGE_EVENT, onPush);
      entry = { n: 0, stop: () => { off(); window.removeEventListener(PUSH_ON_PAGE_EVENT, onPush); countListeners.delete(qc); } };
      countListeners.set(qc, entry);
    }
    entry.n += 1;
    return () => {
      const cur = countListeners.get(qc);
      if (!cur) return;
      cur.n -= 1;
      if (cur.n <= 0) cur.stop();
    };
  }, [enabled, qc]);
  return q;
}

/** Keeps "(n) " in front of the tab title, even when a page sets its own title later. */
export function useTitleCount(n: number) {
  useEffect(() => {
    const apply = () => { const next = titleWithCount(document.title, n); if (next !== document.title) document.title = next; };
    apply();
    const el = document.querySelector("title");
    if (!el || typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(apply);
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => { mo.disconnect(); document.title = titleWithCount(document.title, 0); };
  }, [n]);
}
