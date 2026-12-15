import { useEffect, useMemo, useState } from "react";
import { LOCALE } from "@/shared/locale";
import { captureFirstTouchAttribution } from "@/web/lib/marketing-funnel";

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

  const toggle = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <section
      className="mt-12 rounded-2xl border border-line bg-surface p-6 sm:p-8"
      aria-labelledby="savings-calc-heading"
      data-testid="cost-savings-calculator"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="savings-calc-heading" className="text-xl font-semibold tracking-tight">
            Team cost savings calculator
          </h2>
          <p className="mt-1 text-sm text-muted">
            Compare separate per-seat subscriptions against Multies workspace-based pricing.
          </p>
        </div>
        <span className="text-xs text-subtle">Estimates in A$ / month</span>
      </div>

      <div className="mt-6 grid gap-8 lg:grid-cols-[1.25fr_1fr]">
        <div className="space-y-4">
          <label className="flex items-center justify-between gap-4 text-sm">
            <span className="font-medium text-fg">Team seats</span>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={1}
                max={200}
                value={seats}
                aria-label="Team seats slider"
                onChange={(e) => setSeats(Number(e.target.value) || 1)}
                className="w-32 accent-brand"
              />
              <input
                type="number"
                min={1}
                max={500}
                value={seats}
                aria-label="Team seats"
                data-testid="savings-seats-input"
                onChange={(e) => setSeats(Math.max(1, Math.min(500, Number(e.target.value) || 1)))}
                className="w-20 rounded-lg border border-line-strong bg-surface px-2.5 py-1 text-right tabular-nums"
              />
            </div>
          </label>

          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-subtle">
              Tools you consolidate ({estimate.selectedCount} selected)
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {GENERIC_TOOL_CATEGORIES.map((cat) => {
                const checked = selected.includes(cat.id);
                return (
                  <label
                    key={cat.id}
                    className={`flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-sm transition-colors ${
                      checked ? "border-brand bg-brand/5 text-fg" : "border-line bg-canvas/40 text-muted"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(cat.id)}
                        data-testid={`savings-cat-${cat.id}`}
                        className="accent-brand"
                      />
                      <span>{cat.label}</span>
                    </span>
                    <span className="text-xs tabular-nums text-subtle">A${cat.perSeatMonthlyAud}/seat</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-col justify-between gap-4 rounded-xl bg-canvas/60 p-5">
          <div className="space-y-3">
            <div className="flex items-baseline justify-between text-sm text-muted">
              <span>Separate subscriptions ({estimate.seats} seats)</span>
              <span className="font-medium tabular-nums text-fg" data-testid="savings-separate-monthly">
                A${estimate.separateMonthlyAud.toLocaleString(LOCALE)}/mo
              </span>
            </div>
            <div className="flex items-baseline justify-between text-sm text-muted">
              <span>Multies workspace estimate</span>
              <span className="font-medium tabular-nums text-ok" data-testid="savings-multies-monthly">
                A${estimate.multiesMonthlyAud.toLocaleString(LOCALE)}/mo
              </span>
            </div>
            <div className="border-t border-line pt-3">
              <p className="text-xs uppercase tracking-wide text-subtle">Estimated annual savings</p>
              <p
                className="mt-1 text-3xl font-semibold tracking-tight tabular-nums text-fg"
                aria-live="polite"
                data-testid="savings-annual-total"
              >
                A${estimate.annualSavingsAud.toLocaleString(LOCALE)}
                <span className="text-base font-normal text-muted"> / year</span>
              </p>
            </div>
          </div>
          <p className="text-xs text-subtle">
            Free covers up to 3 people; mailbox packs add 5 people each for A$2.50/month.
          </p>
        </div>
      </div>
    </section>
  );
}
