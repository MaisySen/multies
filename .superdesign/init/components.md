# Shared UI Components  -  Multies

## Button (`src/web/components/ui/button.tsx`)
Primary, secondary, outline, ghost, and danger buttons with Apple HIG mobile touch targets.

```tsx
const base = "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-[background-color,color,border-color,box-shadow,transform,opacity] duration-150 ease-out select-none disabled:pointer-events-none disabled:opacity-40 active:scale-[0.97] active:opacity-90 [&_svg]:shrink-0";
const variants = {
  primary: "bg-brand text-brand-fg hover:bg-brand-press",
  secondary: "bg-fill text-fg hover:bg-hover",
  outline: "border border-line-strong text-fg hover:bg-hover",
  ghost: "text-muted hover:text-fg hover:bg-hover",
  danger: "bg-bad-soft text-bad hover:bg-bad/15",
};
const sizes = {
  sm: "h-8 px-3 text-[13px]",
  md: "h-9 px-4 text-sm",
  lg: "h-11 px-5 text-[15px]",
  icon: "h-8 w-8",
};
```

## Input / Textarea / Select (`src/web/components/ui/input.tsx`)
Form inputs with focus ring and semantic error borders.

```tsx
const field = "w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-subtle transition-[border-color,box-shadow] duration-150 ease-out focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15 disabled:opacity-60";
```

## Card / Badge / Switch / EmptyState (`src/web/components/ui/misc.tsx`)
Elevated surface cards, tonal status badges, spring switches, and empty states.

```tsx
export function Card({ className, children }) {
  return <div className={cn("ds-card rounded-xl border border-line bg-surface shadow-card", className)}>{children}</div>;
}
export function Switch({ checked, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      className={cn("relative h-6 w-10 shrink-0 rounded-full transition-colors duration-200 ease-out", checked ? "bg-brand" : "bg-line-strong")}>
      <span className={cn("absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200", checked ? "translate-x-4" : "translate-x-0")} />
    </button>
  );
}
```

## Dialog (`src/web/components/ui/dialog.tsx`)
Native `<dialog>` modal with `sm`..`5xl`/`full` sizes and mobile sheet animation.

```tsx
const DIALOG_SIZE_CLASS = { sm: "max-w-sm", md: "max-w-lg", lg: "max-w-xl", xl: "max-w-2xl", "2xl": "max-w-3xl", "4xl": "max-w-4xl", "5xl": "max-w-5xl" };
```

## ListShell / DetailShell / QuietMetricStrip (`src/web/components/ui/studio-primitives.tsx`)
Constrained directory and detail shells capping visible CTAs to 1 primary + max 2 secondary + overflow menu, with borderless hairline metric strips.
