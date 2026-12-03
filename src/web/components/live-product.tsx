import { useEffect, useId, useState } from "react";
import { IconPlay } from "@/web/components/ui/icon";
import { ProductShot } from "@/web/components/product-shot";
import { cn } from "@/web/lib/cn";

const AREAS = [
  { id: "mail", label: "Mail", alt: "Multies mail: inbox and an open thread." },
  { id: "tasks", label: "Tasks", alt: "Multies tasks: a project board." },
  { id: "docs", label: "Docs", alt: "Multies docs: collaborative editor and workspace notes." },
  { id: "meetings", label: "Meetings", alt: "Multies video meeting room." },
  { id: "invoices", label: "Invoices", alt: "Multies invoice with line items." },
  { id: "agents", label: "AI agents", alt: "Multies agent approval screen." },
] as const;

type AreaId = (typeof AREAS)[number]["id"];
type ViewMode = "desktop" | "phone";

/**
 * Homepage product surface: guided shot explorer (real screenshots).
 * Live demo is opt-in only: navigates to full /app. Never embeds a workspace.
 */
export function LiveProduct({
  demoEnabled,
  onLaunchDemo,
  demoLoading,
}: {
  demoEnabled?: boolean;
  onLaunchDemo?: () => void;
  demoLoading?: boolean;
}) {
  const titleId = useId();
  const [area, setArea] = useState<AreaId>("mail");
  const [view, setView] = useState<ViewMode>("desktop");

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 639px)");
    const apply = () => setView(mq.matches ? "phone" : "desktop");
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  return (
    <div className="relative mx-auto mt-10 max-w-6xl px-5 pb-6 sm:mt-12" data-testid="hero-demo-frame">
      <div className="mb-3 flex flex-col items-center gap-2 text-center sm:flex-row sm:justify-between sm:text-left">
        <div>
          <h2 id={titleId} className="text-sm font-semibold text-fg">
            A look inside Multies
          </h2>
          <p className="mt-0.5 text-xs text-subtle">
            Browse real screens across the workspace. When you are ready, open a live sample workspace with nothing of yours stored.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <div className="inline-flex rounded-lg border border-line bg-surface p-0.5" role="group" aria-label="Preview layout">
            {(["desktop", "phone"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setView(mode)}
                className={cn(
                  "rounded-md px-2.5 py-1.5 text-xs font-medium capitalize",
                  view === mode ? "bg-fill text-fg" : "text-muted hover:text-fg",
                )}
                aria-pressed={view === mode}
              >
                {mode}
              </button>
            ))}
          </div>
          {demoEnabled && onLaunchDemo ? (
            <button
              type="button"
              onClick={onLaunchDemo}
              disabled={demoLoading}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-fg hover:bg-fill disabled:opacity-60"
              data-testid="hero-launch-demo"
            >
              <IconPlay className="h-3.5 w-3.5 text-brand-hover" aria-hidden />
              {demoLoading ? "Opening..." : "Try the live demo"}
            </button>
          ) : null}
        </div>
      </div>

      <div className="mb-2 flex gap-1 overflow-x-auto scrollbar-none" role="tablist" aria-label="Product areas">
        {AREAS.map((a) => (
          <button
            key={a.id}
            type="button"
            role="tab"
            aria-selected={area === a.id}
            onClick={() => setArea(a.id)}
            className={cn(
              "shrink-0 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
              area === a.id ? "bg-fill text-fg" : "text-muted hover:text-fg",
            )}
          >
            {a.label}
          </button>
        ))}
      </div>

      <div
        className={cn(
          "overflow-hidden rounded-xl border border-line bg-surface shadow-e3",
          view === "phone" && "mx-auto max-w-[390px] rounded-[1.75rem] border-[6px] border-fg/15",
        )}
        role="region"
        aria-labelledby={titleId}
        data-testid="hero-demo-explorer"
      >
        {view === "phone" && (
          <div className="flex items-center justify-center border-b border-line/60 bg-surface py-2" aria-hidden>
            <span className="h-1.5 w-16 rounded-full bg-fg/20" />
          </div>
        )}
        <div role="tabpanel">
          {AREAS.map((a) => (
            <div key={a.id} hidden={area !== a.id} className={area === a.id ? "block" : "hidden"}>
              <ProductShot name={a.id} alt={a.alt} priority={a.id === "mail"} className="rounded-none border-0 shadow-none" />
            </div>
          ))}
        </div>
      </div>

      <p className="mt-3 text-center text-xs text-subtle" data-testid="hero-demo-sample-note">
        {demoEnabled
          ? "The live demo is a sample workspace with made-up data, deleted after 24 hours. Nothing of yours is stored."
          : "Screenshots of the real product. Start free to use Multies on your domain."}
      </p>
    </div>
  );
}
