import { useState } from "react";
import { Link } from "react-router";
import { IconCheck, IconSparkle } from "@/web/components/ui/icon";
import { ADDON_ORDER, ADDONS, PLANS, YEARLY_BELOW_MONTHLY, formatPlanPrice, yearlyPrice } from "@/shared/plans";
import { CursorGlowLink, GlowingEdgeCard } from "@/web/components/ui/kinetic-primitives";
import { cn } from "@/web/lib/cn";

/** Free forever on the left, the add-ons on the right: the whole price list in one glance. */
export function PlanCards({ ctaTo = "/signup", headingLevel = 3 }: { ctaTo?: string; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  const free = PLANS.starter;
  const [billing, setBilling] = useState<"month" | "year">("month");

  return (
    <div className="space-y-6">
      {/* Sleek Monthly / Yearly billing toggle */}
      <div className="flex flex-wrap items-center justify-center gap-3">
        <span className={cn("text-sm transition-colors", billing === "month" ? "font-medium text-fg" : "text-muted")}>
          Monthly
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={billing === "year"}
          aria-label="Toggle yearly billing"
          onClick={() => setBilling((prev) => (prev === "month" ? "year" : "month"))}
          className="group inline-flex items-center justify-center max-sm:min-h-11 max-sm:min-w-13 focus-visible:outline-none"
          data-testid="plan-cards-billing-toggle"
        >
          <span className="relative flex h-7 w-13 items-center rounded-full border border-line-strong bg-fill p-0.5 transition-colors group-hover:border-brand/60 group-focus-visible:ring-2 group-focus-visible:ring-brand">
            <span
              className={cn(
                "block h-5.5 w-5.5 rounded-full bg-brand shadow-xs transition-transform duration-200 ease-out",
                billing === "year" ? "translate-x-6" : "translate-x-0",
              )}
            />
          </span>
        </button>
        <span className={cn("inline-flex items-center gap-2 text-sm transition-colors", billing === "year" ? "font-medium text-fg" : "text-muted")}>
          Yearly
          <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand-hover">
            2 months free
          </span>
        </span>
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_1.15fr]">
        <GlowingEdgeCard introSweep className="p-6 sm:p-7">
          <div className="flex items-center justify-between gap-2">
            <H className="text-[16px] font-semibold text-fg">Free</H>
            <span className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2.5 py-0.5 text-[11px] font-semibold text-brand-hover">
              <IconSparkle className="h-3 w-3" aria-hidden />
              Free forever
            </span>
          </div>
          <p className="mt-1 text-sm text-muted">{free.tagline}</p>
          <p className="mt-6 flex items-baseline gap-1.5">
            <span className="text-4xl font-semibold tracking-tight tabular-nums text-fg">A$0</span>
            <span className="text-sm text-subtle">for your whole business</span>
          </p>
          <ul className="mt-6 flex-1 space-y-2.5 text-sm">
            {free.features.map((f) => (
              <li key={f} className="flex items-start gap-2.5 text-fg/85">
                <IconCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-hover" aria-hidden />
                {f}
              </li>
            ))}
          </ul>
          <CursorGlowLink to={ctaTo} className="mt-8 h-11 w-full rounded-xl text-sm font-semibold">
            Start free
          </CursorGlowLink>
        </GlowingEdgeCard>

        <div className="flex flex-col rounded-2xl border border-line bg-surface p-6 shadow-xs sm:p-7">
          <H className="text-[16px] font-semibold text-fg">Add only what you need</H>
          <p className="mt-1 text-sm text-muted">Priced per business, never per person. One invoice for everything.</p>
          <ul className="mt-5 flex-1 divide-y divide-line text-sm">
            {ADDON_ORDER.map((id) => {
              const a = ADDONS[id];
              const displayPrice =
                billing === "year" ? formatPlanPrice(yearlyPrice(a.priceMonthly)) : formatPlanPrice(a.priceMonthly);
              const unitSuffix =
                billing === "year"
                  ? ` / yr${a.maxQuantity === 1 ? "" : ` per ${a.unit}`}`
                  : ` / mo${a.maxQuantity === 1 ? "" : ` per ${a.unit}`}`;
              return (
                <li key={id} className="flex items-baseline justify-between gap-4 py-3">
                  <span>
                    <span className="font-medium text-fg">{a.name}</span>
                    <span className="block text-xs text-subtle">{a.description}</span>
                  </span>
                  <span className="shrink-0 text-right tabular-nums">
                    <span className="font-semibold text-fg">{displayPrice}</span>
                    <span className="text-xs text-subtle">{unitSuffix}</span>
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-4 text-xs text-subtle">
            Prices in AUD. The price is the price. Pay yearly and get two months free. Under {formatPlanPrice(YEARLY_BELOW_MONTHLY)} a month in total bills once a year, so one extra domain is {formatPlanPrice(yearlyPrice(ADDONS.domain.priceMonthly))} a year.
          </p>
          <p className="mt-3 rounded-xl border border-line bg-fill/50 px-3.5 py-2.5 text-xs text-muted">
            <span className="font-medium text-fg">Need SSO, SCIM, or legal holds?</span> Enterprise is {formatPlanPrice(PLANS.enterprise.priceMonthly)}/mo for up to {PLANS.enterprise.limits.domains} domains and {PLANS.enterprise.limits.seats.toLocaleString()} seats.{" "}
            <Link to="/contact" className="font-medium text-brand-hover hover:underline">Contact us</Link>.
          </p>
        </div>
      </div>
    </div>
  );
}
