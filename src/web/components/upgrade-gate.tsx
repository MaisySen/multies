import type { ReactNode } from "react";
import { Link } from "react-router";
import { IconCrown, IconLock } from "@/web/components/ui/icon";
import { Card, Badge } from "@/web/components/ui/misc";
import { cn } from "@/web/lib/cn";
import { useMe } from "@/web/lib/queries";
import { PLAN_NAMES } from "@/shared/plan-names";
import { FEATURE_META, planHasFeature, requiredPlanForFeature, type PlanFeature } from "@/shared/plan-features";
import { hasWorkspacePermission } from "@/shared/roles";

export interface UpgradeGateProps {
  feature: PlanFeature;
  title?: string;
  description?: string;
  mode?: "card" | "inline";
  className?: string;
  children: ReactNode;
}

/**
 * Gates UI behind a workspace plan feature (`PlanFeature`), rendering a clear
 * upgrade prompt linking to Billing when the current plan does not include it.
 */
export function UpgradeGate({
  feature,
  title,
  description,
  mode = "card",
  className,
  children,
}: UpgradeGateProps) {
  const me = useMe();
  const org = me.data?.organization;
  const effectivePlan = org?.effectivePlan ?? org?.plan ?? "starter";
  if (planHasFeature(effectivePlan, feature)) return <>{children}</>;

  const required = PLAN_NAMES[requiredPlanForFeature(feature)];
  const meta = FEATURE_META[feature];
  const canOpenBilling = hasWorkspacePermission(org?.role, "billing.manage") || hasWorkspacePermission(org?.role, "billing.read");
  const heading = title ?? meta.label;
  const body = description ?? meta.summary;

  if (mode === "inline") {
    return (
      <div
        className={cn("flex flex-wrap items-center gap-2 rounded-lg border border-line bg-fill/60 px-3 py-2 text-xs text-muted", className)}
        data-testid={`upgrade-gate-${feature}`}
      >
        <IconLock className="h-3.5 w-3.5 shrink-0 text-brand-hover" aria-hidden />
        <span className="min-w-0 flex-1">
          <strong className="font-medium text-fg">{heading}</strong> is available on an Enterprise plan. {body}
        </span>
        {canOpenBilling ? (
          <Link to="/contact" className="font-medium text-brand-hover underline-offset-2 hover:underline">
            Contact us
          </Link>
        ) : (
          <span className="text-subtle">Ask your workspace owner or billing admin</span>
        )}
      </div>
    );
  }

  return (
    <Card className={cn("p-5", className)} data-testid={`upgrade-gate-${feature}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-hover" aria-hidden>
            <IconCrown className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-fg">{heading}</h3>
              <Badge tone="brand">{required === "Enterprise" ? "Enterprise" : "Enterprise plan"}</Badge>
            </div>
            <p className="mt-1 text-sm text-muted">{body}</p>
          </div>
        </div>
        {canOpenBilling ? (
          <Link
            to="/contact"
            className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg bg-brand px-3.5 text-sm font-medium text-white transition-colors hover:bg-brand-press"
          >
            Contact us
          </Link>
        ) : (
          <p className="text-xs text-subtle">Ask your workspace owner or billing admin about upgrading.</p>
        )}
      </div>
    </Card>
  );
}
