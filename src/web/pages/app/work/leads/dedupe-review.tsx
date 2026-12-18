import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Badge, Card, EmptyState, Skeleton } from "@/web/components/ui/misc";
import { LoadFailure } from "@/web/components/load-error-t1g";
import {
  IconCheck,
  IconCheckCircle,
  IconMail,
  IconPhone,
  IconRefresh,
  IconUser,
  IconWhatsapp,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

export interface DedupeContactSnapshot {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  phoneE164: string | null;
  whatsappId: string | null;
  leadSource: string | null;
  leadState: string;
  leadStatus: string;
  notes: string;
  createdAt?: string | Date;
}

export interface DedupeReviewItem {
  id: string;
  incomingContact: DedupeContactSnapshot | null;
  matchedContact: DedupeContactSnapshot | null;
  matchReason: string | null;
  createdAt: string;
}

export interface DedupeReviewCardProps {
  reviewContactId?: string | null;
  onResolved?: (outcomeId: string, resolution: "merge" | "keep_separate") => void;
  className?: string;
}

function matchReasonLabel(reason: string | null): string {
  if (reason === "email_only") return "Matched by email";
  if (reason === "phone_e164") return "Matched by phone";
  return reason ? reason.replace(/_/g, " ") : "Possible duplicate";
}

function FieldRow({
  label,
  incoming,
  existing,
  icon,
}: {
  label: string;
  incoming: string | null | undefined;
  existing: string | null | undefined;
  icon?: React.ReactNode;
}) {
  const incText = incoming?.trim() || "";
  const exText = existing?.trim() || "";
  const differs = incText.toLowerCase() !== exText.toLowerCase();
  const bothEmpty = !incText && !exText;

  if (bothEmpty) return null;

  return (
    <div className="grid grid-cols-1 gap-2 border-t border-line py-2.5 text-[13px] sm:grid-cols-[120px_1fr_1fr] sm:items-start">
      <div className="flex items-center gap-1.5 font-medium text-muted">
        {icon}
        <span>{label}</span>
      </div>
      <div
        className={cn(
          "rounded-md px-2.5 py-1.5 [overflow-wrap:anywhere]",
          differs && incText ? "bg-brand-soft/60 text-fg" : "bg-fill/50 text-fg",
        )}
      >
        <span className="mb-0.5 block text-[11px] font-medium uppercase tracking-wide text-subtle sm:hidden">
          Incoming lead
        </span>
        {incText || <span className="text-subtle">Not provided</span>}
      </div>
      <div
        className={cn(
          "rounded-md px-2.5 py-1.5 [overflow-wrap:anywhere]",
          differs && exText ? "bg-warn-soft/50 text-fg" : "bg-fill/50 text-fg",
        )}
      >
        <span className="mb-0.5 block text-[11px] font-medium uppercase tracking-wide text-subtle sm:hidden">
          Existing contact
        </span>
        {exText || <span className="text-subtle">Not provided</span>}
      </div>
    </div>
  );
}

export function DedupeReviewCard({ onResolved, className, reviewContactId }: DedupeReviewCardProps) {
  const qc = useQueryClient();
  const [activeId, setActiveId] = useState<string | null>(null);

  const reviewQuery = useQuery({
    queryKey: ["crm-dedupe-review"],
    queryFn: () => api.get<{ items: DedupeReviewItem[] }>("/crm/leads/dedupe/review"),
  });

  const resolveMutation = useMutation({
    mutationFn: async (vars: { id: string; resolution: "merge" | "keep_separate" }) => {
      setActiveId(vars.id);
      return api.post<{ ok: true; canonicalContactId: string; resolution: "merge" | "keep_separate" }>(
        `/crm/leads/dedupe/review/${encodeURIComponent(vars.id)}/resolve`,
        { resolution: vars.resolution },
      );
    },
    onSuccess: (_data, vars) => {
      toast.success(
        vars.resolution === "merge"
          ? "Incoming lead merged into existing contact."
          : "Incoming lead kept as a separate contact.",
      );
      void qc.invalidateQueries({ queryKey: ["crm-dedupe-review"] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses"] });
      void qc.invalidateQueries({ queryKey: ["form-response"] });
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      onResolved?.(vars.id, vars.resolution);
    },
    onError: (err) => {
      showError(err as Error);
    },
    onSettled: () => {
      setActiveId(null);
    },
  });

  if (reviewQuery.isPending) {
    return (
      <div role="status" className={cn("space-y-3", className)} aria-label="Loading duplicate reviews">
        <Skeleton className="h-44" />
        <Skeleton className="h-44" />
      </div>
    );
  }

  if (reviewQuery.isError) {
    return (
      <div className={className}>
        <LoadFailure error={reviewQuery.error} onRetry={() => void reviewQuery.refetch()} />
      </div>
    );
  }

  const queue = reviewQuery.data?.items ?? [];
  const items = reviewContactId ? queue.filter(item => item.incomingContact?.id === reviewContactId) : queue;

  if (items.length === 0) {
    return (
      <Card className={className}>
        <EmptyState
          icon={<IconCheckCircle />}
          title={reviewContactId ? "This match is no longer waiting for review" : "No duplicate leads waiting for review"}
          body={reviewContactId ? "Return to the form response to see its current contact." : "Exact phone matches merge automatically. Email matches need review."}
        />
      </Card>
    );
  }

  return (
    <div className={cn("space-y-4", className)} data-testid="dedupe-review-list">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[15px] font-semibold text-fg">Duplicate review queue</h2>
          <Badge tone="warn" dot>
            {items.length} waiting
          </Badge>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void reviewQuery.refetch()}
          disabled={reviewQuery.isFetching}
        >
          <IconRefresh className="h-3.5 w-3.5" />
          Refresh
        </Button>
      </div>

      {items.map((item) => {
        const incoming = item.incomingContact;
        const matched = item.matchedContact;
        const busy = resolveMutation.isPending && activeId === item.id;

        return (
          <Card key={item.id} className="overflow-hidden" data-testid={`dedupe-item-${item.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-fill/40 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="warn">{matchReasonLabel(item.matchReason)}</Badge>
                <span className="text-xs text-subtle">Detected {timeAgo(item.createdAt)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  loading={busy && resolveMutation.variables?.resolution === "keep_separate"}
                  onClick={() => resolveMutation.mutate({ id: item.id, resolution: "keep_separate" })}
                  data-testid={`dedupe-keep-separate-${item.id}`}
                >
                  Keep separate
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy || !matched}
                  loading={busy && resolveMutation.variables?.resolution === "merge"}
                  onClick={() => resolveMutation.mutate({ id: item.id, resolution: "merge" })}
                  data-testid={`dedupe-merge-${item.id}`}
                >
                  <IconCheck className="h-3.5 w-3.5" />
                  Merge into existing
                </Button>
              </div>
            </div>

            <div className="px-4 py-3">
              <div className="hidden grid-cols-[120px_1fr_1fr] gap-2 pb-2 text-xs font-semibold uppercase tracking-wide text-subtle sm:grid">
                <div>Field</div>
                <div>Incoming lead</div>
                <div>Existing contact</div>
              </div>

              <FieldRow
                label="Name"
                incoming={incoming?.name}
                existing={matched?.name}
                icon={<IconUser className="h-3.5 w-3.5" />}
              />
              <FieldRow
                label="Email"
                incoming={incoming?.email}
                existing={matched?.email}
                icon={<IconMail className="h-3.5 w-3.5" />}
              />
              <FieldRow
                label="Phone"
                incoming={incoming?.phoneE164 || incoming?.phone}
                existing={matched?.phoneE164 || matched?.phone}
                icon={<IconPhone className="h-3.5 w-3.5" />}
              />
              <FieldRow
                label="WhatsApp"
                incoming={incoming?.whatsappId}
                existing={matched?.whatsappId}
                icon={<IconWhatsapp className="h-3.5 w-3.5" />}
              />
              <FieldRow
                label="Lead source"
                incoming={incoming?.leadSource}
                existing={matched?.leadSource}
              />
              <FieldRow
                label="Stage"
                incoming={incoming?.leadStatus}
                existing={matched?.leadStatus}
              />
              <FieldRow
                label="Notes"
                incoming={incoming?.notes}
                existing={matched?.notes}
              />
            </div>
          </Card>
        );
      })}
    </div>
  );
}
