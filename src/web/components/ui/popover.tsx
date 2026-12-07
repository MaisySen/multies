import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { cn } from "@/web/lib/cn";

/**
 * R75: a small panel that opens under a button and holds controls (selects, toggles), unlike Menu, which holds actions.
 * Click or Enter opens it; Esc, Tab outside, or a click outside closes it (Esc puts focus back on the button).
 */
export function Popover({ label, button, children, align = "start", className, testId }: { label: string; button: (p: { open: boolean }) => ReactNode; children: ReactNode; align?: "start" | "end"; className?: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (!open || !panel.current) { setShift(0); return; }
    const rect = panel.current.getBoundingClientRect();
    const pad = 16;
    if (rect.right > window.innerWidth - pad) setShift(-(rect.right - (window.innerWidth - pad)));
    else if (rect.left < pad) setShift(pad - rect.left);
    else setShift(0);
  }, [open, align]);
  useEffect(() => {
    if (!open) return;
    const first = panel.current?.querySelector<HTMLElement>(
      "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])",
    );
    (first ?? panel.current)?.focus();
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!open) return;
    const next = e.relatedTarget as Node | null;
    if (next && !ref.current?.contains(next)) setOpen(false);
  };
  return (
    <div ref={ref} className="relative" onBlur={onBlur}>
      <button ref={btn} type="button" aria-label={label} aria-expanded={open} aria-controls={id} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)} data-testid={testId}
        className="rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand">
        {button({ open })}
      </button>
      {open && (
        <div ref={panel} id={id} role="dialog" aria-label={label} tabIndex={-1} data-testid={testId ? `${testId}-panel` : undefined}
          style={shift ? { translate: `${shift}px 0` } : undefined}
          className={cn("absolute z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] animate-pop-in rounded-[var(--radius-r14)] border border-line bg-elevated p-4 shadow-pop focus:outline-none", align === "end" ? "right-0 origin-top-right" : "left-0 origin-top-left", className)}>
          {children}
        </div>
      )}
    </div>
  );
}
