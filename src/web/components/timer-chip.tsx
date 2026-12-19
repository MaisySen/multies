import { Suspense, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazyPage } from "@/web/components/lazy-page";
import { IconPause } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { useConfig } from "@/web/lib/queries";
import { showError } from "@/web/lib/show-error";

const IdlePrompt = lazyPage(() => import("@/web/pages/app/work/time-plus-r95"), "IdlePrompt", { quiet: true });

export interface TimeEntry {
  id: string; taskId: string | null; task: { id: string; ref: string; title: string } | null; projectId: string | null;
  project: { id: string; name: string; key: string; color: string } | null; person: { type: "member" | "agent"; id: string; name: string }; personId: string;
  startedAt: string; endedAt: string | null; running: boolean; seconds: number; note: string; billable: boolean; billed?: boolean; source: "timer" | "manual";
  /** R95 */ tags?: string[];
}

/** 1:05:09 for a running timer, 2h 05m 09s for totals. */
export const clockText = (s: number) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`; };
export const hoursText = (s: number) => {
  if (s <= 0) return "0m";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (!h && !m) return `${sec}s`;
  return [h ? `${h}h` : "", h || m ? `${h ? String(m).padStart(2, "0") : m}m` : "", sec ? `${String(sec).padStart(2, "0")}s` : ""].filter(Boolean).join(" ");
};

export function useRunningTimer() {
  return useQuery({
    queryKey: ["time-running"],
    queryFn: async () => (await api.get<{ entry: TimeEntry | null }>("/time/running")).entry,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchIntervalInBackground: false,
    refetchInterval: (q) => (q.state.data ? 60_000 : false),
  });
}

/** Seconds on a running entry, ticking every second. */
export function useElapsed(entry: TimeEntry | null | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!entry?.running) return; const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, [entry?.running, entry?.id]);
  if (!entry) return 0;
  return entry.running ? Math.max(0, Math.round((now - new Date(entry.startedAt).getTime()) / 1000)) : entry.seconds;
}

export function useTimerActions() {
  const qc = useQueryClient();
  const done = () => { void qc.invalidateQueries({ queryKey: ["time-running"] }); void qc.invalidateQueries({ queryKey: ["timesheet"] }); void qc.invalidateQueries({ queryKey: ["task"] }); };
  const start = useMutation({ mutationFn: (taskId: string) => api.post<{ entry: TimeEntry }>("/time/start", { taskId }), onSuccess: done, onError: (e) => showError(e as Error) });
  const stop = useMutation({ mutationFn: () => api.post<{ entry: TimeEntry | null }>("/time/stop", {}), onSuccess: done, onError: (e) => showError(e as Error) });
  return { start, stop, refresh: done };
}

/** The running timer, shown in the app header when a timer is active. */
export function TimerChip() {
  const running = useRunningTimer();
  const { stop, refresh } = useTimerActions();
  const secs = useElapsed(running.data);
  const plus = !!useConfig().data?.tasksPlus;
  if (!running.data) return null;
  return (
    <div className="flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand/10 py-0.5 pl-2.5 pr-1 text-[12.5px]" data-testid="timer-chip">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" aria-hidden />
      <span className="max-w-[140px] truncate text-muted">{running.data.task?.ref}</span>
      <span className="font-mono tabular-nums">{clockText(secs)}</span>
      <button type="button" disabled={stop.isPending} className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-full text-muted hover:bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50 max-sm:h-11 max-sm:w-11" aria-label="Stop timer" onClick={() => stop.mutate()}><IconPause className="h-3.5 w-3.5" aria-hidden /></button>
      {plus && <Suspense fallback={null}><IdlePrompt entry={running.data} onDone={refresh} /></Suspense>}
    </div>
  );
}
