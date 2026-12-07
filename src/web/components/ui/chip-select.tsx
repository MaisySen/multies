/**
 * R79: a light toolbar control that shows its current setting as words ("Assignee: Anyone"), not a boxed dropdown.
 * Underneath it is the shared Select (native select on a computer, the bottom sheet on a phone), so keyboard and
 * screen readers keep working as before.
 */
import { useId, useRef, type ReactNode, type SelectHTMLAttributes } from "react";
import { cn } from "@/web/lib/cn";
import { Select } from "./input";

export function ChipSelect({ label, active, className, children, id, "aria-label": ariaLabel, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; active?: boolean; children: ReactNode }) {
  const autoId = useId();
  const selectId = id ?? autoId;
  const wrapRef = useRef<HTMLSpanElement>(null);
  return (
    <span
      ref={wrapRef}
      onClick={(e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest("select, [data-testid='phone-select']")) return;
        const phoneBtn = wrapRef.current?.querySelector<HTMLButtonElement>("[data-testid='phone-select']");
        if (phoneBtn && phoneBtn.getClientRects().length > 0 && !phoneBtn.disabled) phoneBtn.click();
      }}
      className={cn(
        "relative inline-flex h-8 max-sm:h-auto max-sm:min-h-11 cursor-pointer items-center gap-1 rounded-lg pl-2.5 pr-6 text-[13px] transition-colors duration-100 focus-within:ring-2 focus-within:ring-brand/40 motion-reduce:transition-none",
        active ? "bg-brand-soft text-brand-hover" : "text-muted hover:bg-hover hover:text-fg",
        className,
      )}
    >
      <label htmlFor={selectId} className="cursor-pointer whitespace-nowrap max-sm:pointer-events-none">{label}</label>
      <Select
        bare
        id={selectId}
        aria-label={ariaLabel ?? label}
        {...rest}
        className="max-w-[12rem] cursor-pointer appearance-none truncate bg-transparent font-medium text-fg outline-none [&>option]:bg-surface [&>option]:text-fg"
        phoneClassName="flex min-h-11 max-w-[10rem] items-center truncate text-left font-medium text-fg"
      >
        {children}
      </Select>
      <svg aria-hidden viewBox="0 0 16 16" className="pointer-events-none absolute right-1.5 h-3.5 w-3.5 opacity-60"><path d="M4.5 6.5l3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </span>
  );
}
