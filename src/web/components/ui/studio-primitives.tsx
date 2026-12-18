/**
 * Constrained DES1 layout & workspace primitives for Forms & Lead CRM.
 * Enforces craft discipline mechanically:
 * - Single primary CTA per view (ListShell / DetailShell)
 * - Max 1-2 secondary actions with overflow tucked into Menu
 * - Zero nested bordered cards, zero eyebrow kickers, zero side accent bars
 * - Tabular figures, hairline surfaces, Escape-accessible SlideOverDrawer
 */
import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "@/web/lib/cn";
import { Button } from "./button";
import { Dialog } from "./dialog";
import { IconClose, IconWarning } from "./icon";
import { PageHeader } from "./misc";

export interface ListShellProps {
  title: string;
  description?: ReactNode;
  primaryAction?: ReactNode;
  secondaryAction?: ReactNode;
  statusControl?: ReactNode;
  overflowMenu?: ReactNode;
  metricStrip?: ReactNode;
  toolbar?: ReactNode;
  children: ReactNode;
  testId?: string;
  className?: string;
}

/**
 * Constrained directory/inbox page shell:
 * - Uses Multies native PageHeader (.ds-page-header / .large-title)
 * - Strictly caps header actions to: optional status toggle + 1 secondary + 1 primary + overflow menu
 */
export function ListShell({
  title,
  description,
  primaryAction,
  secondaryAction,
  statusControl,
  overflowMenu,
  metricStrip,
  toolbar,
  children,
  testId,
  className,
}: ListShellProps) {
  const hasActions = Boolean(statusControl || secondaryAction || primaryAction || overflowMenu);
  return (
    <div className={cn("min-w-0", className)} data-testid={testId}>
      <PageHeader
        title={title}
        description={description}
        actions={
          hasActions ? (
            <div className="flex flex-wrap items-center gap-2">
              {statusControl}
              {secondaryAction}
              {primaryAction}
              {overflowMenu}
            </div>
          ) : undefined
        }
      />
      {metricStrip && <div className="mb-4">{metricStrip}</div>}
      {toolbar && <div className="mb-4">{toolbar}</div>}
      {children}
    </div>
  );
}

export interface DetailShellProps {
  header: ReactNode;
  primaryAction: ReactNode;
  secondaryActions?: readonly [ReactNode] | readonly [ReactNode, ReactNode] | readonly [];
  overflowMenu?: ReactNode;
  banner?: ReactNode;
  tabs?: ReactNode;
  children: ReactNode;
  testId?: string;
  className?: string;
}

/**
 * Constrained detail cockpit shell:
 * - TypeScript-enforces at most 1 primary action + 2 secondary actions + 1 overflow menu
 * - Eliminates duplicate CTA banners and 7-button rows
 */
export function DetailShell({
  header,
  primaryAction,
  secondaryActions = [],
  overflowMenu,
  banner,
  tabs,
  children,
  testId,
  className,
}: DetailShellProps) {
  return (
    <div
      className={cn("flex min-w-0 flex-col rounded-[var(--ds-radius-card,14px)] bg-surface shadow-[var(--ds-shadow-card,0_0_0_1px_var(--color-line))]", className)}
      data-testid={testId}
    >
      <div className="border-b border-line px-5 py-4">
        {header}
        <div className="mt-3.5 flex flex-wrap items-center gap-2" data-testid="detail-shell-actions">
          {primaryAction}
          {secondaryActions.map((act, i) => (
            <span key={i} className="inline-flex">
              {act}
            </span>
          ))}
          {overflowMenu && <div className="ml-auto">{overflowMenu}</div>}
        </div>
      </div>
      {banner && <div className="border-b border-line px-5 py-3">{banner}</div>}
      {tabs && <div className="border-b border-line px-5">{tabs}</div>}
      <div className="min-w-0 flex-1 px-5 py-4">{children}</div>
    </div>
  );
}

export interface QuietMetricItem {
  id: string;
  label: string;
  value: string | number;
  hint?: string;
  tone?: "default" | "ok" | "warn" | "bad" | "brand";
  active?: boolean;
  onClick?: () => void;
}

const METRIC_TONES: Record<NonNullable<QuietMetricItem["tone"]>, string> = {
  default: "text-fg",
  ok: "text-ok",
  warn: "text-warn",
  bad: "text-bad",
  brand: "text-brand-hover",
};

/**
 * Single borderless hairline strip of up to 4 clickable tabular-nums metrics.
 * Replaces heavy boxed stat rows and multi-strip report cards.
 */
export function QuietMetricStrip({
  items,
  trailing,
  testId,
  className,
}: {
  items: QuietMetricItem[];
  trailing?: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-y border-line py-2.5",
        className,
      )}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5">
        {items.slice(0, 4).map((item) => {
          const inner = (
            <span className="inline-flex flex-col">
              <span className="inline-flex items-baseline gap-2">
                <span className="text-[12.5px] text-muted">{item.label}</span>
                <span
                  className={cn(
                    "text-[15px] font-semibold tracking-tight tabular-nums",
                    METRIC_TONES[item.tone ?? "default"],
                  )}
                >
                  {item.value}
                </span>
              </span>
              {item.hint && (
                <span className="mt-0.5 text-[11px] tabular-nums text-subtle">{item.hint}</span>
              )}
            </span>
          );
          if (item.onClick) {
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                aria-pressed={item.active}
                className={cn(
                  "rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                  item.active && "bg-brand-soft/60",
                )}
                data-testid={`quiet-metric-${item.id}`}
              >
                {inner}
              </button>
            );
          }
          return (
            <div key={item.id} className="px-0.5 py-0.5" data-testid={`quiet-metric-${item.id}`}>
              {inner}
            </div>
          );
        })}
      </div>
      {trailing && <div className="flex flex-wrap items-center gap-2">{trailing}</div>}
    </div>
  );
}

/**
 * Bottom-centered floating bulk action dock.
 * Keeps list height stable and caps inline bulk controls to 3 primary actions + overflow Menu.
 */
export function FloatingBulkDock({
  count,
  maxCount,
  label = "selected",
  actions,
  overflowMenu,
  onClear,
  testId = "floating-bulk-dock",
}: {
  count: number;
  maxCount?: number;
  label?: string;
  actions: ReactNode;
  overflowMenu?: ReactNode;
  onClear: () => void;
  testId?: string;
}) {
  if (count <= 0) return null;
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4 max-sm:bottom-20"
      data-testid={testId}
    >
      <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-2xl bg-elevated px-4 py-2.5 shadow-[var(--ds-shadow-dialog,0_16px_48px_rgb(0_0_0/0.24))] ring-1 ring-line-strong">
        <span className="mr-1 text-[13px] font-semibold tabular-nums text-fg">
          {count}
          {maxCount ? ` / ${maxCount}` : ""} {label}
        </span>
        <span className="h-4 w-px bg-line" aria-hidden />
        <div className="flex flex-wrap items-center gap-1.5">{actions}</div>
        {overflowMenu}
        <Button size="sm" variant="ghost" onClick={onClear} className="ml-1 text-muted hover:text-fg">
          Clear
        </Button>
      </div>
    </div>
  );
}

/**
 * Spacious right-hand SlideOverDrawer for non-blocking editing, previews, and inspectors.
 */
export function SlideOverDrawer({
  open,
  onClose,
  title,
  description,
  size = "lg",
  footer,
  children,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  size?: "md" | "lg" | "xl";
  footer?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      const panel = panelRef.current;
      if (!panel || e.defaultPrevented || !panel.contains(e.target as Node)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      }
      if (e.key !== "Tab") return;
      const targets = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:enabled, a[href], input:enabled, select:enabled, textarea:enabled, [tabindex="0"]',
      )).filter(el => el.tabIndex >= 0 && el.getClientRects().length > 0);
      const first = targets[0];
      const last = targets[targets.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && (e.target === first || e.target === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && e.target === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const timer = window.setTimeout(() => panelRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      if (prev && prev.isConnected) prev.focus();
    };
  }, [open]);

  if (!open) return null;
  const widthClass = size === "md" ? "max-w-md" : size === "xl" ? "max-w-2xl" : "max-w-xl";

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid={testId}>
      <div
        className="fixed inset-0 bg-black/35 backdrop-blur-[2px] transition-opacity"
        aria-hidden
        onClick={onClose}
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        className={cn(
          "relative z-10 flex h-full w-full flex-col bg-elevated text-fg shadow-[var(--ds-shadow-dialog,0_24px_64px_rgb(0_0_0/0.3))] outline-none",
          widthClass,
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[16px] font-semibold tracking-tight text-fg">
              {title}
            </h2>
            {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg max-sm:size-11"
          >
            <IconClose className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Clean miniature visual preview of a form's theme/layout for directory & template cards.
 */
export function VisualFormThumbnail({
  title,
  accentColor = "#2563eb",
  backgroundColor = "#f8fafc",
  cardColor = "#ffffff",
  textColor = "#0f172a",
  coverImageUrl,
  layout = "page",
  ctaLabel = "Start",
  className,
}: {
  title: string;
  accentColor?: string;
  backgroundColor?: string;
  cardColor?: string;
  textColor?: string;
  coverImageUrl?: string | null;
  layout?: "page" | "one_at_a_time" | "chat";
  ctaLabel?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative flex h-32 w-full flex-col justify-between overflow-hidden rounded-t-[inherit] p-4 select-none",
        className,
      )}
      style={{
        backgroundColor,
        color: textColor,
        ...(coverImageUrl
          ? {
              backgroundImage: `linear-gradient(to bottom, rgba(0,0,0,0.18), rgba(0,0,0,0.48)), url(${coverImageUrl})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
              color: "#ffffff",
            }
          : {}),
      }}
      aria-hidden
    >
      <div className="flex items-center justify-between gap-2">
        <span className="h-2 w-10 rounded-full opacity-90" style={{ backgroundColor: accentColor }} />
        <span
          className="rounded-md px-2 py-0.5 text-[11px] font-medium"
          style={{
            backgroundColor: coverImageUrl ? "rgba(0,0,0,0.42)" : cardColor,
            color: coverImageUrl ? "#ffffff" : textColor,
            opacity: 0.9,
          }}
        >
          {layout === "one_at_a_time" ? "Card flow" : layout === "chat" ? "Chat" : "Document"}
        </span>
      </div>

      <div className="space-y-1.5">
        <div className="line-clamp-2 text-[14px] font-semibold leading-snug tracking-tight">
          {title || "Untitled form"}
        </div>
        <div className="flex items-center gap-2">
          <span
            className="inline-block rounded-md px-2.5 py-0.5 text-[11px] font-medium text-white"
            style={{ backgroundColor: accentColor }}
          >
            {ctaLabel}
          </span>
          <span className="h-1.5 w-14 rounded-full bg-current opacity-20" />
        </div>
      </div>
    </div>
  );
}

export interface DeleteImpactSummary {
  logicCount: number;
  recallCount: number;
  actionCount: number;
  responseCount?: number;
  details: string[];
}

/**
 * Typeform-grade delete-safety confirmation modal (Doc 11 attachment impact model).
 * Shown whenever deleting a block, option, or ending affects downstream logic/recall/actions.
 */
export function DeleteImpactDialog({
  open,
  targetLabel,
  impact,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  targetLabel: string;
  impact: DeleteImpactSummary | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!open || !impact) return null;
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      size="md"
      title={`Delete "${targetLabel}"?`}
      description="This block is referenced elsewhere in your form. Deleting it will clean up those references."
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm} data-testid="confirm-impact-delete">
            Delete and clean up
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-start gap-2.5 rounded-xl bg-warn-soft p-3 text-[13px] text-warn">
          <IconWarning className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <p className="font-medium">
              Affects{" "}
              {[
                impact.logicCount > 0 ? `${impact.logicCount} logic rule${impact.logicCount === 1 ? "" : "s"}` : null,
                impact.recallCount > 0 ? `${impact.recallCount} recall mention${impact.recallCount === 1 ? "" : "s"}` : null,
                impact.actionCount > 0 ? `${impact.actionCount} post-submit action${impact.actionCount === 1 ? "" : "s"}` : null,
              ]
                .filter(Boolean)
                .join(", ")}
            </p>
            {impact.details.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-[12.5px] opacity-90">
                {impact.details.slice(0, 5).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
