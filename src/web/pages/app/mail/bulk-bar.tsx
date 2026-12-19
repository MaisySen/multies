/**
 * R32: the selection bar on top of the mail list ("3 selected"), with Archive, Snooze, Move to, Mark read,
 * Mark unread and Delete for every selected conversation, and the checkbox each row shows on hover and on every
 * row once anything is selected. The page (webmail.tsx) owns the selection and runs the actions with Undo.
 */
import { useEffect, useRef } from "react";
import { IconArchive, IconBlock, IconCheck, IconClose, IconInbox, IconMail, IconMove, IconRead, IconSnooze, IconTrash } from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { Select } from "@/web/components/ui/input";
import type { BulkCall } from "@/web/lib/mail-selection";
import { moveTargets, useProviderFolders } from "./provider-folders";
import { tr } from "@/web/i18n"; // R104

type Act = (call: Omit<BulkCall, "ids">, label?: string) => void;

/** R71 (MB-267): a 44 px touch area around the box (the box itself stays small), a little bigger on a phone. */
export function RowCheck({ checked, visible, label, onToggle }: { checked: boolean; visible: boolean; label: string; onToggle: (shift: boolean) => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} data-testid="mail-select" data-selecting={visible || undefined}
      onClick={(e) => { e.stopPropagation(); onToggle(e.shiftKey); }}
      className={cn(
        "absolute left-1 top-3 z-[1] inline-flex h-6 w-6 items-center justify-center rounded-md before:absolute before:-inset-2.5 before:content-[''] transition-opacity duration-150 motion-reduce:transition-none focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60",
        visible || checked ? "opacity-100" : "opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100",
      )}>
      <span className={cn("inline-flex h-4 w-4 items-center justify-center rounded-[5px] border max-sm:h-5 max-sm:w-5 transition-colors duration-150 motion-reduce:transition-none", checked ? "border-brand bg-brand text-brand-fg" : "border-line-strong bg-surface")}>
        {checked && <IconCheck className="h-3 w-3" strokeWidth={3} aria-hidden />}
      </span>
    </button>
  );
}

function BarBtn({ label, hint, onClick, children, danger }: { label: string; hint?: string; onClick: () => void; children: React.ReactNode; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick} title={hint ? `${label} (${hint})` : label} aria-label={label}
      className={cn("inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors duration-150 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 max-sm:h-11 max-sm:w-11 [&_svg]:h-4 [&_svg]:w-4", danger ? "hover:text-bad" : "hover:text-fg")}>
      {children}
    </button>
  );
}

const SNOOZE = [
  { preset: "later_today", label: "Later today" },
  { preset: "tomorrow", label: "Tomorrow" },
  { preset: "next_week", label: "Next week" },
] as const;

export function SnoozePresets({ onPick, onClose }: { onPick: (p: (typeof SNOOZE)[number]["preset"]) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } };
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc, true); };
  }, [onClose]);
  return (
    <div ref={ref} role="menu" aria-label={tr("mail.snooze_until")} data-testid="bulk-snooze-menu"
      className="absolute left-0 top-10 z-20 w-44 rounded-xl border border-line bg-surface p-1 shadow-lg">
      {SNOOZE.map((s) => (
        <button key={s.preset} type="button" role="menuitem" onClick={() => onPick(s.preset)}
          className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[13px] text-fg hover:bg-hover focus:bg-hover focus:outline-none">{s.label}</button>
      ))}
    </div>
  );
}

export function BulkBar({ count, total, folder, connectionId, snoozeOpen, setSnoozeOpen, onAct, onSelectAll, onClear, more, organize, organizing }: {
  count: number; total: number; folder: string; connectionId?: string | null;
  snoozeOpen: boolean; setSnoozeOpen: (v: boolean) => void;
  onAct: Act; onSelectAll: () => void; onClear: () => void;
  /** R33: more rows than are loaded. `offer` picks every one of them (one server job); `chosen` says it is picked. */
  more?: { all: boolean; offer: string; chosen: string; onAll: () => void };
  organize?: { labels: string[]; tabs: { id: string; name: string }[]; onPick: (kind: "label" | "tab", id: string) => void };
  organizing?: boolean;
}) {
  const { data } = useProviderFolders(connectionId);
  const remote = connectionId ? moveTargets(data, null).filter((t) => t.key.startsWith("f:")) : [];
  const standard = [{ key: "inbox", label: "Inbox" }, { key: "archive", label: "Archive" }, { key: "spam", label: "Spam" }].filter((t) => t.key !== folder);
  const inTrash = folder === "trash";
  return (
    <div role="toolbar" aria-label={`${count} selected`} data-testid="bulk-bar"
      className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b border-line bg-surface/95 px-2 py-1.5 backdrop-blur supports-[backdrop-filter]:bg-surface/80 motion-safe:animate-fade-in">
      <BarBtn label={tr("mail.clear_selection")} hint="Esc" onClick={onClear}><IconClose /></BarBtn>
      <span className="min-w-0 truncate px-1 text-[13px] font-medium text-fg" aria-live="polite" data-testid="bulk-count">{more?.all ? more.chosen : `${count} selected`}</span>
      {!more?.all && count < total && <button type="button" onClick={onSelectAll} className="rounded-md px-1.5 py-0.5 text-[12.5px] text-brand hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">{tr("mail.select_all_n", { n: total })}</button>}
      {more && !more.all && count >= total && <button type="button" onClick={more.onAll} data-testid="bulk-select-everything" className="rounded-md px-1.5 py-0.5 text-[12.5px] text-brand hover:bg-brand-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60">{more.offer}</button>}
      <div className="ml-auto flex items-center gap-0.5">
        {folder === "archive" ? <BarBtn label={tr("mail.move_to_inbox")} hint="E" onClick={() => onAct({ action: "inbox" })}><IconInbox /></BarBtn>
          : <BarBtn label={tr("common.archive")} hint="E" onClick={() => onAct({ action: "archive" })}><IconArchive /></BarBtn>}
        <div className="relative">
          <BarBtn label={tr("mail.snooze")} hint="H" onClick={() => setSnoozeOpen(!snoozeOpen)}><IconSnooze /></BarBtn>
          {snoozeOpen && <SnoozePresets onClose={() => setSnoozeOpen(false)} onPick={(preset) => { setSnoozeOpen(false); onAct({ action: "snooze", preset }); }} />}
        </div>
        <label className="relative inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg focus-within:ring-2 focus-within:ring-brand/60 max-sm:h-11 max-sm:w-11" title={tr("mail.move_to")}>
          <IconMove className="h-4 w-4" aria-hidden />
          <Select bare aria-label={tr("mail.move_to")} value="" disabled={organizing} data-testid="bulk-move" phoneClassName="absolute inset-0 cursor-pointer opacity-0"
            onChange={(e) => {
              const to = e.target.value;
              if (!to) return;
              const label = [...standard, ...remote].find((t) => t.key === to)?.label;
              if (to.startsWith("tab:")) organize?.onPick("tab", to.slice(4));
              else if (to.startsWith("label:")) organize?.onPick("label", to.slice(6));
              else if (to.startsWith("f:")) onAct({ action: "move", to }, label);
              else onAct({ action: to as "inbox" | "archive" | "spam" });
            }}
            className="absolute inset-0 cursor-pointer opacity-0">
            <option value="">{tr("mail.move_to")}</option>
            {standard.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            {remote.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            {!!organize?.tabs.length && <optgroup label="Inbox tabs">{organize.tabs.map((t) => <option key={t.id} value={`tab:${t.id}`}>{t.name}</option>)}</optgroup>}
            {!!organize?.labels.length && <optgroup label="Apply label">{organize.labels.map((t) => <option key={t} value={`label:${t}`}>{t}</option>)}</optgroup>}
          </Select>
        </label>
        {folder !== "spam" && <BarBtn label={tr("mail.report_spam")} onClick={() => onAct({ action: "spam" })}><IconBlock /></BarBtn>}
        <BarBtn label={tr("mail.mark_read")} hint="U" onClick={() => onAct({ action: "read" })}><IconRead /></BarBtn>
        <BarBtn label={tr("mail.mark_unread")} onClick={() => onAct({ action: "unread" })}><IconMail /></BarBtn>
        <BarBtn label={inTrash ? "Delete forever" : "Delete"} hint="#" danger onClick={() => onAct({ action: inTrash ? "delete" : "trash" })}><IconTrash /></BarBtn>
      </div>
    </div>
  );
}
