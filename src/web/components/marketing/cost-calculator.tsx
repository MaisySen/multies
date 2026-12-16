import { useEffect, useMemo, useState } from "react";
import { LOCALE } from "@/shared/locale";
import { captureFirstTouchAttribution } from "@/web/lib/marketing-funnel";
import { cn } from "@/web/lib/cn";
import {
  IconCalendar,
  IconChat,
  IconCheck,
  IconChecklist,
  IconChevronRight,
  IconClipboardList,
  IconContacts,
  IconDocs,
  IconMail,
  IconMinus,
  IconPlus,
  IconSparkle,
  IconZap,
} from "@/web/components/ui/icon";
import { CursorGlowLink } from "@/web/components/ui/kinetic-primitives";

export interface ToolCategoryItem {
  id: string;
  label: string;
  perSeatMonthlyAud: number;
}

/**
 * Strictly generic standalone software categories (per-seat market baselines in AUD)
 * used to estimate consolidated savings without referencing third-party brands.
 */
export const GENERIC_TOOL_CATEGORIES: readonly ToolCategoryItem[] = [
  { id: "team_email", label: "Team email", perSeatMonthlyAud: 11 },
  { id: "team_chat", label: "Team chat", perSeatMonthlyAud: 13 },
  { id: "task_tracker", label: "Task tracker", perSeatMonthlyAud: 16 },
  { id: "crm", label: "CRM", perSeatMonthlyAud: 30 },
  { id: "docs_tables", label: "Docs & tables", perSeatMonthlyAud: 15 },
  { id: "scheduling_notes", label: "Scheduling & notes", perSeatMonthlyAud: 18 },
  { id: "forms_surveys", label: "Forms & surveys", perSeatMonthlyAud: 22 },
  { id: "lead_engagement", label: "Lead capture & sequences", perSeatMonthlyAud: 25 },
  { id: "ai_assistant", label: "AI assistant", perSeatMonthlyAud: 28 },
];

const CATEGORY_ICON_MAP: Record<string, typeof IconMail> = {
  team_email: IconMail,
  team_chat: IconChat,
  task_tracker: IconChecklist,
  crm: IconContacts,
  docs_tables: IconDocs,
  scheduling_notes: IconCalendar,
  forms_surveys: IconClipboardList,
  lead_engagement: IconZap,
  ai_assistant: IconSparkle,
};

export interface TeamSavingsEstimate {
  seats: number;
  selectedCount: number;
  separateMonthlyAud: number;
  multiesMonthlyAud: number;
  monthlySavingsAud: number;
  annualSavingsAud: number;
}

/** Calculates consolidated monthly and annual savings in AUD using Multies per-workspace pricing. */
export function estimateTeamSavings(
  seatsInput: number,
  selectedIds: readonly string[],
): TeamSavingsEstimate {
  const seats = Math.max(1, Math.min(500, Math.round(seatsInput) || 1));
  const selected = new Set(selectedIds);
  const items = GENERIC_TOOL_CATEGORIES.filter((c) => selected.has(c.id));
  const perSeatSeparate = items.reduce((sum, item) => sum + item.perSeatMonthlyAud, 0);
  const separateMonthlyAud = Math.round(seats * perSeatSeparate);
  // Up to 3 seats on Free (A$0/mo); each additional 5 seats adds one mailbox pack (A$3/mo monthly, A$2.50/mo effective yearly at 10 months for 12).
  const packsNeeded = seats <= 3 ? 0 : Math.ceil((seats - 3) / 5);
  const multiesMonthlyAud = Number((packsNeeded * 2.5).toFixed(2));
  const monthlySavingsAud = Math.max(0, Math.round(separateMonthlyAud - multiesMonthlyAud));
  return {
    seats,
    selectedCount: items.length,
    separateMonthlyAud,
    multiesMonthlyAud,
    monthlySavingsAud,
    annualSavingsAud: Math.round(monthlySavingsAud * 12),
  };
}

export function CostSavingsCalculator() {
  useEffect(() => {
    captureFirstTouchAttribution();
  }, []);
  const [seats, setSeats] = useState(12);
  const [selected, setSelected] = useState<string[]>([
    "team_email",
    "team_chat",
    "task_tracker",
    "crm",
    "docs_tables",
  ]);

  const estimate = useMemo(() => estimateTeamSavings(seats, selected), [seats, selected]);
  const selectedItems = useMemo(
    () => GENERIC_TOOL_CATEGORIES.filter((c) => selected.includes(c.id)),
    [selected],
  );

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const stepSeats = (delta: number) => {
    setSeats((prev) => Math.max(1, Math.min(500, prev + delta)));
  };

  return (
    <section
      className="mt-16"
      aria-labelledby="savings-calc-heading"
      data-testid="cost-savings-calculator"
    >
      <div className="mb-8 text-center">
        <h2 id="savings-calc-heading" className="text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
          Team cost savings calculator
        </h2>
        <p className="mx-auto mt-2 max-w-2xl text-sm text-muted sm:text-base">
          Compare separate per-seat subscriptions against Multies workspace-based pricing in AUD.
        </p>
      </div>

      {/* Dual-panel split card framed in subtle brand gradient rim */}
      <div className="relative rounded-3xl bg-gradient-to-br from-brand/25 via-brand/10 to-brand/25 p-1.5 shadow-md sm:p-2">
        <div className="grid gap-2 lg:grid-cols-[1.2fr_1fr]">
          {/* Left Panel: Category Tile Grid + Team Size Stepper */}
          <div className="flex flex-col justify-between rounded-[20px] border border-line/70 bg-surface p-6 sm:p-7">
            <div>
              <div className="mb-4 flex items-baseline justify-between gap-2">
                <h3 className="text-base font-semibold text-fg">Which tools do you pay for today?</h3>
                <span className="text-xs tabular-nums text-muted">
                  {estimate.selectedCount} selected
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {GENERIC_TOOL_CATEGORIES.map((cat) => {
                  const checked = selected.includes(cat.id);
                  const Icon = CATEGORY_ICON_MAP[cat.id] ?? IconZap;
                  return (
                    <label
                      key={cat.id}
                      className={cn(
                        "group relative flex cursor-pointer flex-col items-start justify-between gap-2.5 rounded-2xl border p-3.5 transition-all duration-150",
                        checked
                          ? "border-brand bg-brand-soft/45 text-fg shadow-xs"
                          : "border-line bg-surface text-muted hover:border-line-strong hover:bg-hover/40 hover:text-fg",
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(cat.id)}
                        data-testid={`savings-cat-${cat.id}`}
                        className="sr-only"
                      />
                      {checked && (
                        <span
                          className="absolute right-2.5 top-2.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand text-brand-fg shadow-xs"
                          aria-hidden="true"
                        >
                          <IconCheck className="h-3 w-3" />
                        </span>
                      )}
                      <span
                        className={cn(
                          "grid h-9 w-9 place-items-center rounded-xl transition-colors",
                          checked ? "bg-surface text-brand-hover shadow-xs" : "bg-fill text-muted group-hover:text-fg",
                        )}
                      >
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>
                      <div className="w-full min-w-0">
                        <div className="truncate text-[13px] font-medium text-fg">{cat.label}</div>
                        <div className="text-[11.5px] tabular-nums text-subtle">
                          A${cat.perSeatMonthlyAud}/seat/mo
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Team Size Stepper + Slider */}
            <div className="mt-6 border-t border-line pt-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label htmlFor="savings-seats-input" className="text-sm font-medium text-fg">
                  How many people work at your company?
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => stepSeats(-5)}
                    aria-label="Decrease team seats"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-fill/70 text-fg transition-colors hover:bg-hover"
                  >
                    <IconMinus className="h-4 w-4" aria-hidden />
                  </button>
                  <input
                    id="savings-seats-input"
                    type="number"
                    min={1}
                    max={500}
                    value={seats}
                    aria-label="Team seats"
                    data-testid="savings-seats-input"
                    onChange={(e) => setSeats(Math.max(1, Math.min(500, Number(e.target.value) || 1)))}
                    className="h-9 w-20 rounded-xl border border-line-strong bg-surface px-2 text-center text-sm font-semibold tabular-nums text-fg focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                  />
                  <button
                    type="button"
                    onClick={() => stepSeats(5)}
                    aria-label="Increase team seats"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-fill/70 text-fg transition-colors hover:bg-hover"
                  >
                    <IconPlus className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </div>
              <input
                type="range"
                min={1}
                max={200}
                value={Math.min(200, seats)}
                aria-label="Team seats slider"
                onChange={(e) => setSeats(Number(e.target.value) || 1)}
                className="mt-3 w-full accent-brand"
              />
            </div>
          </div>

          {/* Center Floating Connector Badge (Desktop) */}
          <div
            className="pointer-events-none absolute left-[54.5%] top-1/2 z-10 hidden h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-brand text-brand-fg shadow-md ring-4 ring-surface lg:flex"
            aria-hidden="true"
          >
            <span className="flex -space-x-2">
              <IconChevronRight className="h-4 w-4" />
              <IconChevronRight className="h-4 w-4" />
            </span>
          </div>

          {/* Right Panel: Live Breakdown & Annual Savings */}
          <div className="flex flex-col justify-between rounded-[20px] border border-line/70 bg-surface p-6 sm:p-7">
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-base font-semibold text-fg">Tools to consolidate</h3>
                <span className="text-xs text-muted">
                  for <strong className="tabular-nums text-fg">{estimate.seats}</strong> seats
                </span>
              </div>

              <div className="mt-4 space-y-2">
                {selectedItems.length === 0 ? (
                  <p className="py-4 text-sm text-subtle">Select categories on the left to estimate savings.</p>
                ) : (
                  selectedItems.map((item) => {
                    const Icon = CATEGORY_ICON_MAP[item.id] ?? IconZap;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-sm text-muted"
                      >
                        <span className="flex items-center gap-2.5 text-fg">
                          <Icon className="h-4 w-4 text-brand-hover" aria-hidden />
                          <span>{item.label}</span>
                        </span>
                        <span className="tabular-nums">
                          <strong className="font-medium text-fg">A${item.perSeatMonthlyAud}</strong>
                          <span className="text-xs text-subtle"> / seat</span>
                        </span>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="mt-4 space-y-2.5 border-t border-line pt-4 text-sm">
                <div className="flex items-baseline justify-between text-muted">
                  <span>Separate subscriptions ({estimate.seats} seats)</span>
                  <span className="font-semibold tabular-nums text-fg" data-testid="savings-separate-monthly">
                    A${estimate.separateMonthlyAud.toLocaleString(LOCALE)}/mo
                  </span>
                </div>
                <div className="flex items-baseline justify-between text-muted">
                  <span>Multies workspace estimate</span>
                  <span className="font-semibold tabular-nums text-ok" data-testid="savings-multies-monthly">
                    A${estimate.multiesMonthlyAud.toLocaleString(LOCALE)}/mo
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-6 border-t border-dashed border-line pt-5">
              <p className="text-xs font-medium text-muted">Estimated annual savings</p>
              <p
                className="mt-1 text-3xl font-bold tracking-tight tabular-nums text-brand-hover sm:text-4xl"
                aria-live="polite"
                data-testid="savings-annual-total"
              >
                A${estimate.annualSavingsAud.toLocaleString(LOCALE)}
                <span className="text-base font-normal text-muted"> / year</span>
              </p>
              <p className="mt-1.5 text-xs text-subtle">
                Free covers up to 3 people; mailbox packs add 5 people each for A$2.50/month billed yearly.
              </p>
              <CursorGlowLink to="/signup" className="mt-5 h-11 w-full rounded-xl text-sm font-semibold">
                Start saving with Multies
              </CursorGlowLink>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
