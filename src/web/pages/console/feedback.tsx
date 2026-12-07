import { useEffect, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/web/lib/api";
import { consoleGet, consoleKeys } from "@/web/lib/console-api";
import {
  FEEDBACK_KINDS,
  FEEDBACK_KIND_LABELS,
  FEEDBACK_STATUSES,
  FEEDBACK_STATUS_LABELS,
  type FeedbackKind,
  type FeedbackStatus,
} from "@/shared/feedback";
import { Badge, Card, EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { Input, Select, Textarea } from "@/web/components/ui/input";
import { IconMessageCircle } from "@/web/components/ui/icon";
import { LoadError, PersonLink, RelTime } from "./components/format";
import { useOperatorAction } from "./components/reason-dialog";
import { PermissionGate } from "./guard";
import { cn } from "@/web/lib/cn";

interface FeedbackItem {
  id: string;
  orgId: string;
  userId: string;
  userEmail: string;
  userName: string | null;
  kind: FeedbackKind;
  rating: number | null;
  message: string;
  pagePath: string | null;
  platform: "web" | "ios" | "android";
  appVersion: string | null;
  status: FeedbackStatus;
  operatorNote: string | null;
  reviewedBy: string | null;
  reviewedAt: number | null;
  createdAt: number;
}

interface FeedbackListResponse {
  items: FeedbackItem[];
  total: number;
  counts: Record<FeedbackStatus | "total", number>;
}

const STATUS_TONE: Record<FeedbackStatus, "brand" | "warn" | "ok" | "neutral"> = {
  new: "brand",
  reviewed: "warn",
  planned: "brand",
  done: "ok",
  archived: "neutral",
};

const KIND_TONE: Record<FeedbackKind, "brand" | "warn" | "neutral"> = {
  wish: "brand",
  bug: "warn",
  feedback: "neutral",
};

const PAGE_SIZE = 50;

export function ConsoleFeedbackPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>("all");
  const [kind, setKind] = useState<string>("all");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [draftStatus, setDraftStatus] = useState<FeedbackStatus>("reviewed");
  const [draftNote, setDraftNote] = useState("");

  useEffect(() => {
    const trimmed = q.trim();
    const t = setTimeout(() => setDebouncedQ(trimmed), 300);
    return () => clearTimeout(t);
  }, [q]);

  const query = useInfiniteQuery({
    queryKey: [...consoleKeys.all, "feedback", status, kind, debouncedQ],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams();
      sp.set("limit", String(PAGE_SIZE));
      sp.set("offset", String(pageParam));
      if (status !== "all") sp.set("status", status);
      if (kind !== "all") sp.set("kind", kind);
      if (debouncedQ) sp.set("q", debouncedQ);
      return consoleGet<FeedbackListResponse>(`/console/feedback?${sp.toString()}`);
    },
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((sum, page) => sum + page.items.length, 0);
      return loaded < lastPage.total ? loaded : undefined;
    },
  });

  const updateAction = useOperatorAction<FeedbackItem>({
    title: () => "Update feedback note",
    description: "Set the status and optional internal note for this founder feedback entry.",
    confirmLabel: "Save update",
    fields: (
      <div className="space-y-3">
        <div className="space-y-1">
          <label htmlFor="fb-status" className="block text-[13px] font-medium text-fg">Status</label>
          <Select id="fb-status" value={draftStatus} onChange={(e) => setDraftStatus(e.target.value as FeedbackStatus)}>
            {FEEDBACK_STATUSES.map((s) => (
              <option key={s} value={s}>{FEEDBACK_STATUS_LABELS[s]}</option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <label htmlFor="fb-note" className="block text-[13px] font-medium text-fg">Internal note (optional)</label>
          <Textarea id="fb-note" rows={3} maxLength={1000} value={draftNote} onChange={(e) => setDraftNote(e.target.value)} placeholder="Short note for the team..." />
        </div>
      </div>
    ),
    run: async (item, reason) => {
      await api.patch(`/console/feedback/${item.id}`, {
        status: draftStatus,
        operatorNote: draftNote.trim() || null,
        reason,
      });
      await qc.invalidateQueries({ queryKey: [...consoleKeys.all, "feedback"] });
    },
    success: "Feedback updated",
  });

  const openTriage = (item: FeedbackItem, next?: FeedbackStatus) => {
    setDraftStatus(next ?? item.status);
    setDraftNote(item.operatorNote ?? "");
    updateAction.open(item);
  };

  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;
  const counts = query.data?.pages[0]?.counts;
  const hasActiveFilters = status !== "all" || kind !== "all" || debouncedQ !== "" || q.trim() !== "";
  const clearFilters = () => {
    setStatus("all");
    setKind("all");
    setQ("");
    setDebouncedQ("");
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Product"
        title="Founder feedback inbox"
        description="Feature wishes, bug reports, and notes sent straight from web and mobile."
      />

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by status">
          {([
            { id: "all", label: "All", count: counts?.total },
            ...FEEDBACK_STATUSES.map((s) => ({ id: s, label: FEEDBACK_STATUS_LABELS[s], count: counts?.[s] })),
          ] as const).map((tab) => {
            const active = status === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setStatus(tab.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors max-sm:min-h-11",
                  active
                    ? "border-brand bg-brand-soft text-brand-hover"
                    : "border-line bg-surface text-muted hover:text-fg",
                )}
              >
                <span>{tab.label}</span>
                {typeof tab.count === "number" && <span className="tabular-nums opacity-80">{tab.count}</span>}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="flex-1">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search feedback, email, or path"
              aria-label="Search feedback"
            />
          </div>
          <div className="sm:w-48">
            <Select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Filter by type">
              <option value="all">All types</option>
              {FEEDBACK_KINDS.map((k) => (
                <option key={k} value={k}>{FEEDBACK_KIND_LABELS[k]}</option>
              ))}
            </Select>
          </div>
        </div>
      </Card>

      {query.isPending ? (
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-28 rounded-xl" />
        </div>
      ) : query.error ? (
        <LoadError error={query.error} retry={() => query.refetch()} what="feedback inbox" />
      ) : !items.length ? (
        <Card className="p-0">
          <EmptyState
            icon={<IconMessageCircle />}
            title="No feedback notes here"
            body="Nothing matches this filter yet. Notes sent from web and mobile appear here right away."
            action={hasActiveFilters ? <Button type="button" variant="secondary" onClick={clearFilters}>Clear filters</Button> : undefined}
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <Card key={item.id} className="space-y-3 p-4" data-testid={`console-feedback-${item.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={KIND_TONE[item.kind]}>{FEEDBACK_KIND_LABELS[item.kind]}</Badge>
                  <Badge tone={STATUS_TONE[item.status]} dot>{FEEDBACK_STATUS_LABELS[item.status]}</Badge>
                  {item.rating ? <Badge tone="neutral">{`${item.rating}/5`}</Badge> : null}
                  <Badge tone="neutral">{item.appVersion ? `${item.platform} ${item.appVersion}` : item.platform}</Badge>
                </div>
                <span className="text-xs text-muted">
                  <RelTime at={new Date(item.createdAt).toISOString()} />
                </span>
              </div>

              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">{item.message}</p>

              {item.operatorNote ? (
                <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs text-muted">
                  <span className="font-medium text-fg">Note: </span>
                  <span className="whitespace-pre-wrap break-words">{item.operatorNote}</span>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs text-muted">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <PersonLink id={item.userId} name={item.userName} email={item.userEmail} />
                  {item.pagePath ? <span>· {item.pagePath}</span> : null}
                </div>
                <PermissionGate permission="feedback.manage">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.status !== "planned" && (
                      <Button variant="secondary" size="sm" onClick={() => openTriage(item, "planned")}>Plan</Button>
                    )}
                    {item.status !== "done" && (
                      <Button variant="secondary" size="sm" onClick={() => openTriage(item, "done")}>Done</Button>
                    )}
                    <Button variant="secondary" size="sm" onClick={() => openTriage(item)}>Update</Button>
                  </div>
                </PermissionGate>
              </div>
            </Card>
          ))}
          <div className="flex items-center justify-between gap-3 pt-1 text-xs text-subtle">
            <span className="tabular-nums">{items.length} of {total} shown</span>
            {query.hasNextPage && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                Load more
              </Button>
            )}
          </div>
        </div>
      )}

      {updateAction.dialog}
    </div>
  );
}
