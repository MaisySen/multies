import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type RefObject, cloneElement, isValidElement } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/web/lib/cn";

interface MenuContextValue {
  close: (opts?: { restoreFocus?: boolean }) => void;
  menuRef: RefObject<HTMLDivElement | null>;
  popupRef: RefObject<HTMLDivElement | null>;
}

const MenuCtx = createContext<MenuContextValue | null>(null);

/** Small accessible dropdown: click or Enter to open, Esc / outside click to close, arrow keys to move. */
/** sheet: on a phone the menu opens as a sheet from the bottom of the screen instead of a small dropdown. */
export function Menu({ trigger, children, align = "end", label, sheet, withinViewport, onOpenChange }: { trigger: ReactNode; children: ReactNode; align?: "start" | "end"; label?: string; sheet?: boolean; withinViewport?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const onOpenRef = useRef(onOpenChange);
  onOpenRef.current = onOpenChange;
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; return; }
    onOpenRef.current?.(open);
  }, [open]);
  const ref = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const floating = !!withinViewport && !sheet;
  // Chat rows sit in an overflow pane; a portal keeps their bottom-row actions clickable.
  useLayoutEffect(() => {
    const trigger = ref.current;
    const menu = popup.current;
    if (!open || !floating || !trigger || !menu) return;
    const place = () => {
      const r = trigger.getBoundingClientRect();
      const gap = 6;
      const below = window.innerHeight - r.bottom - 2 * gap;
      const above = r.top - 2 * gap;
      const up = below < menu.scrollHeight && above > below;
      menu.style.maxHeight = `${Math.max(0, up ? above : below)}px`;
      const width = menu.offsetWidth;
      menu.style.left = `${Math.max(gap, Math.min(window.innerWidth - width - gap, align === "end" ? r.right - width : r.left))}px`;
      menu.style.top = `${Math.max(gap, up ? r.top - menu.offsetHeight - gap : r.bottom + gap)}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [align, floating, open]);
  const close = useCallback((opts?: { restoreFocus?: boolean }) => {
    setOpen(false);
    if (opts?.restoreFocus) ref.current?.querySelector<HTMLElement>("[aria-haspopup=menu]")?.focus();
  }, []);
  const ctx = useMemo(() => ({ close, menuRef: ref, popupRef: popup }), [close]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !popup.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      // R82F (MB-282): Escape puts focus back on the button that opened the menu, so keyboard users keep their place.
      if (e.key === "Escape") { close({ restoreFocus: true }); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = [...(popup.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not([disabled]):not([aria-disabled='true'])") ?? [])];
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    const focusTimer = window.setTimeout(() => popup.current?.querySelector<HTMLElement>("[role^=menuitem]:not([disabled]):not([aria-disabled='true'])")?.focus(), 0);
    return () => { window.clearTimeout(focusTimer); document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, close]);
  const panel = open && (
    <div ref={popup} role="menu" onClick={(e) => { const target = e.target as HTMLElement | null; if (target?.closest("button:not([disabled]):not([role^='menuitem']), a[href]")) close({ restoreFocus: e.detail === 0 }); }} className={cn(
      "z-50 min-w-48 animate-pop-in rounded-[var(--radius-r14)] border border-line bg-elevated p-1 shadow-pop",
      floating ? "fixed max-w-[calc(100vw-12px)] overflow-y-auto" : "absolute mt-1.5",
      align === "end" ? (floating ? "origin-top-right" : "right-0 origin-top-right") : (floating ? "origin-top-left" : "left-0 origin-top-left"),
      sheet && "max-sm:fixed max-sm:inset-x-2 max-sm:bottom-2 max-sm:left-2 max-sm:right-2 max-sm:top-auto max-sm:mt-0 max-sm:max-h-[70dvh] max-sm:overflow-y-auto max-sm:animate-sheet-up max-sm:rounded-2xl max-sm:p-2 max-sm:pb-[max(8px,env(safe-area-inset-bottom))]",
    )}>
      <MenuCtx.Provider value={ctx}>{children}</MenuCtx.Provider>
    </div>
  );
  return (
    <div ref={ref} className="relative">
      <div onClick={() => setOpen((o) => !o)}>
        {isValidElement<Record<string, unknown>>(trigger)
          ? cloneElement(trigger, { "aria-haspopup": "menu", "aria-expanded": open, ...(label && !trigger.props["aria-label"] ? { "aria-label": label } : {}) })
          : trigger}
      </div>
      {open && sheet && <div className="fixed inset-0 z-40 bg-black/30 sm:hidden" aria-hidden onClick={() => setOpen(false)} />}
      {floating && panel ? createPortal(panel, document.body) : panel}
    </div>
  );
}

export interface MenuItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onSelect"> {
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  icon?: ReactNode;
  checked?: boolean;
  hint?: ReactNode;
}

/** R79: checked makes the item one choice of a set (a radio in a menu, read out as checked or not). */
export function MenuItem({ children, onSelect, danger, icon, checked, hint, className, onClick, ...rest }: MenuItemProps) {
  const ctx = useContext(MenuCtx);
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      onClick={(e) => {
        const keyboard = e.detail === 0;
        const hrefBefore = typeof window !== "undefined" ? window.location.href : "";
        const activeBefore = document.activeElement;
        onClick?.(e);
        onSelect();
        const navigated = typeof window !== "undefined" && window.location.href !== hrefBefore;
        const current = document.activeElement;
        const movedFocus = current !== activeBefore && !!current && current !== document.body && !ctx?.menuRef.current?.contains(current) && !ctx?.popupRef.current?.contains(current);
        ctx?.close({ restoreFocus: keyboard && !navigated && !movedFocus });
      }}
      className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors duration-100 hover:bg-hover focus-visible:bg-hover max-sm:min-h-11 max-sm:text-[15px] [&_svg]:h-4 [&_svg]:w-4", danger ? "text-bad" : "text-fg/90", className)}
      {...rest}
    >
      {icon}
      {children}
      {hint && <span className="ml-auto pl-3 text-[11.5px] text-subtle">{hint}</span>}
      {checked && <svg aria-hidden viewBox="0 0 16 16" className={cn("h-4 w-4 shrink-0 text-brand-hover", !hint && "ml-auto")}><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>}
    </button>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="truncate px-2.5 pb-1 pt-1.5 text-[12px] text-subtle">{children}</div>;
}
