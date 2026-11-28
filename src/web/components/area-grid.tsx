import { Link } from "react-router";
import { IconArrowRight } from "@/web/components/ui/icon";
import { AREA_SUMMARIES } from "@/shared/marketing-areas-summary";

/** W1: a grid of the product areas, each linking to its own page. Used on the home page and /features. */
export function AreaGrid({ headingLevel = 3, exclude }: { headingLevel?: 2 | 3; exclude?: string }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="area-grid">
      {AREA_SUMMARIES.filter((a) => a.slug !== exclude).map((a) => (
        <li key={a.slug}>
          <Link to={`/features/${a.slug}`} className="group flex h-full flex-col rounded-xl border border-line bg-surface p-5 transition-colors duration-150 hover:border-fg/20 hover:bg-hover/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
            <H className="flex items-center justify-between gap-2 text-[15px] font-semibold text-fg">
              {a.name}
              <IconArrowRight className="h-4 w-4 shrink-0 text-subtle transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden />
            </H>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">{a.line}</p>
          </Link>
        </li>
      ))}
    </ul>
  );
}
