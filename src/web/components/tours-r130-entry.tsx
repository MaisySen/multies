/**
 * R130: tiny entry store and header progress ring for guided onboarding, kept separate from the
 * full tour runner, checklist card and element picker (loaded lazily in tours-r130.tsx) so cold
 * /app/my-work stays under its R40 JS budget.
 */
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { useConfig, useMe } from "@/web/lib/queries";
import { useAfterFirstPaint } from "@/web/lib/after-first-paint";
import { checklistVisible, type TourDef, type ToursMe } from "@/shared/tours-r130";
import { tr } from "@/web/i18n";

export const toursKey = ["tours-r130", "me"] as const;
export const PICK_KEY = "multies-tour-pick";
export const PREVIEW_KEY = "multies-tour-preview";

export type RunningTour = { tour: TourDef; preview: boolean } | null;
export type TourStore = { running: RunningTour; pending: TourDef | null; panel: boolean; list: boolean };
let store: TourStore = { running: null, pending: null, panel: false, list: false };
const subs = new Set<() => void>();
export const setTourStore = (p: Partial<TourStore>) => { store = { ...store, ...p }; subs.forEach((f) => f()); };
export const getTourStore = () => store;
export const useTourStore = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => store, () => store);

/** Start a tour now (on this page) or after navigating to its page. */
export function startTour(tour: TourDef, opts: { preview?: boolean } = {}) {
  if (store.running) return;
  setTourStore({ running: { tour, preview: !!opts.preview }, pending: null, panel: false, list: false });
}
export const openGetStarted = () => setTourStore({ panel: true, list: false });
export const openToursList = () => setTourStore({ list: true, panel: false });
export function beginPick(p: { tourId: string; index: number }) { sessionStorage.setItem(PICK_KEY, JSON.stringify(p)); }
export function beginPreview(id: string) { sessionStorage.setItem(PREVIEW_KEY, id); }

export function useToursMe() {
  const painted = useAfterFirstPaint();
  const config = useConfig();
  const me = useMe();
  const on = !!config.data?.toursR130;
  // MPLAT-23: not while the two-step wall is up (it would answer 403); it starts by itself once /me stops saying blocked.
  const q = useQuery({ queryKey: toursKey, enabled: on && painted && !!me.data?.organization && !me.data?.mfa?.blocked, staleTime: 60_000, queryFn: () => api.get<ToursMe>("/tours/me") });
  return { on: on && !!q.data?.enabled, data: q.data, query: q };
}

export function TourRingSvg({ done, total, size = 22 }: { done: number; total: number; size?: number }) {
  const r = (size - 4) / 2; const c = 2 * Math.PI * r; const f = total ? done / total : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="shrink-0 -rotate-90">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={2.5} className="stroke-line" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={2.5} strokeLinecap="round" className="stroke-brand motion-safe:transition-[stroke-dashoffset] motion-safe:duration-300"
        strokeDasharray={c} strokeDashoffset={c * (1 - f)} />
    </svg>
  );
}

/** App shell: a small ring that opens the checklist. */
export function ChecklistRing({ className }: { className?: string }) {
  const t = useToursMe();
  const v = t.data?.checklist;
  if (!t.on || !v || !checklistVisible(v) || v.complete) return null;
  return (
    <button type="button" onClick={openGetStarted} data-testid="tours-ring" data-tour="tours-ring" data-done={v.doneCount} data-total={v.total}
      aria-label={tr("tours.get_started_progress", { done: v.doneCount, total: v.total })}
      className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 lg:h-8 lg:w-8", className)}>
      <TourRingSvg done={v.doneCount} total={v.total} />
    </button>
  );
}
