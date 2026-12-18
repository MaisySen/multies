/**
 * Results & Analytics Workspace for Forms Studio v2/v3.
 * Quiet 4-metric strip (Total vs Human, Completion Rate, Average Time, Favorited),
 * plus clean underline tabs:
 * - Responses & Conversations (searchable table, All | Human Only | Favorited filters,
 *   Favorite star toggle, CSV/XLSX export, SlideOverDrawer detail with metadata, PDF,
 *   and 1-click Copy Shareable Submission Link, plus Partials & Trash drawers/views)
 * - Analytics (30-day Recharts Time-Series, Question Drop-Off Waterfall, 6-Dimension
 *   Breakdown tabs: Source, Browser, OS, Country, Device, Language, and question charts)
 * - Smart Insights (Workspace Cross-Form Sentiment & Themes + Per-Form Comparison)
 */
import { useCallback, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ResponseActions } from "./response-actions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { isInputBlock, type FormDefinitionV2 } from "@/shared/form-engine-v2";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { useDebounced } from "@/web/lib/search";
import { handleTabKeys } from "@/web/lib/tab-keys";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { Badge, CopyButton, EmptyState, Skeleton, tableStyles } from "@/web/components/ui/misc";
import { QuietMetricStrip, SlideOverDrawer } from "@/web/components/ui/studio-primitives";
import { LoadError } from "@/web/components/load-error-t1g";
import {
  IconChart,
  IconDownload,
  IconEye,
  IconFilePdf,
  IconLink,
  IconRefresh,
  IconSearch,
  IconShare,
  IconSparkle,
  IconStar,
  IconTrash,
  IconUndo,
} from "@/web/components/ui/icon";

const recordedMetadata = (value?: string | null) => value && value.toLowerCase() !== "unknown" ? value : "Not recorded";

type ResultsSubTab = "responses" | "analytics" | "insights" | "partials" | "trash";
type ResponseFilter = "all" | "human" | "favorited";
type DimensionKey = "source" | "browser" | "os" | "country" | "device" | "language";

interface SubmissionRow {
  id: string;
  entityType?: string | null;
  entityId?: string | null;
  contactId?: string | null;
  reviewContactId?: string | null;
  answers: Record<string, unknown>;
  hidden?: Record<string, string>;
  utm?: Record<string, string>;
  analyticsMeta?: Record<string, string>;
  score?: number | null;
  variables?: Record<string, number> | null;
  paymentStatus?: string | null;
  paymentAmountCents?: number | null;
  paymentCurrency?: string | null;
  outcomeId?: string | null;
  durationMs?: number | null;
  isHuman?: boolean;
  favoritedAt?: string | null;
  shareToken?: string;
  createdAt: string;
}

interface ResponsesApiPayload {
  enabled?: boolean;
  fields: Array<{ id: string; label: string; type: string }>;
  responses: SubmissionRow[];
  total: number;
}

interface DimensionBucket {
  label: string;
  count: number;
  share: number;
}

interface TelemetryV3Payload {
  formId: string;
  submitCount: number;
  totalResponses: number;
  humanResponses: number;
  favoritedCount: number;
  avgDurationMs: number | null;
  dailySeries: Array<{
    date: string;
    views: number;
    starts: number;
    submissions: number;
  }>;
  fields: Array<{
    fieldId: string;
    errorCount: number;
    totalDwellMs: number;
    samples: number;
    avgDwellMs: number;
  }>;
  dropOff: {
    views: number;
    starts: number;
    completions: number;
    startRate: number;
    completionRate: number;
    reachByField: Array<{ fieldId: string; reached: number }>;
  };
  dimensions: {
    source: DimensionBucket[];
    browser: DimensionBucket[];
    os: DimensionBucket[];
    country: DimensionBucket[];
    device: DimensionBucket[];
    language: DimensionBucket[];
  };
}

interface WorkspaceInsightsPayload {
  totalSubmissions: number;
  sentiment: { positive: number; neutral: number; negative: number };
  themes: Array<{ theme: string; count: number }>;
  summary: string;
  source: "ai" | "deterministic";
  formsComparison: Array<{
    formId: string;
    name: string;
    slug: string;
    views: number;
    starts: number;
    totalResponses: number;
    humanResponses: number;
    favoritedCount: number;
    completionRate: number;
  }>;
}

interface PartialItem {
  id: string;
  answered: number;
  answers: Record<string, unknown>;
  updatedAt: string;
  expiresAt: string;
}

interface TrashedResponseItem {
  id: string;
  answers: Record<string, unknown>;
  score: number | null;
  deletedAt: string;
  createdAt: string;
}

const DIMENSIONS: Array<{ key: DimensionKey; label: string }> = [
  { key: "source", label: "Source" },
  { key: "browser", label: "Browser" },
  { key: "os", label: "OS" },
  { key: "country", label: "Country" },
  { key: "device", label: "Device" },
  { key: "language", label: "Language" },
];

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms <= 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

function formatCellValue(v: unknown, options?: FormDefinitionV2["blocks"][number]["options"]): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string" && v.startsWith("data:image/")) return "Signature";
  if (Array.isArray(v)) return v.map(x => formatCellValue(x, options)).join(", ");
  const choice = options?.find(o => (o.value ?? o.id) === v);
  if (choice) return choice.label;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

const PAGE_SIZE = 50;

function getAppOrigin(): string {
  return typeof window !== "undefined" && window.location?.origin ? window.location.origin : "";
}

export function FormResultsV2Panel({
  formId,
  definition,
  onShare,
  onPreview,
  onEditQuestion,
}: {
  formId: string;
  definition: FormDefinitionV2;
  onShare?: () => void;
  onPreview?: () => void;
  onEditQuestion?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<ResultsSubTab>("responses");
  const [filterMode, setFilterMode] = useState<ResponseFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [dimension, setDimension] = useState<DimensionKey>("source");
  const [params, setParams] = useSearchParams();
  const selectedId = params.get("response");
  const setSelectedRow = (row: SubmissionRow | null) => {
    const next = new URLSearchParams(params);
    next.set("tab", "results");
    if (row) next.set("response", row.id);
    else next.delete("response");
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const [togglingFavId, setTogglingFavId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const term = useDebounced(searchQuery.trim(), 250);
  const [position, setPosition] = useState({ term: "", filter: "all", offset: 0 });
  const offset = position.term === term && position.filter === filterMode ? position.offset : 0;
  const goTo = (next: number) => setPosition({ term, filter: filterMode, offset: Math.max(0, next) });
  const responsesQuery = useQuery({
    queryKey: ["forms-v2-responses", formId, filterMode, term, offset],
    queryFn: () => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
      if (term) params.set("q", term);
      if (filterMode !== "all") params.set("filter", filterMode);
      return api.get<ResponsesApiPayload>(`/forms/${encodeURIComponent(formId)}/responses?${params}`);
    },
  });

  // Watch the newest ID only while looking at the live list. Keep search,
  // older pages and an open response stable when another answer arrives.
  const watchNewest = subTab === "responses" && !selectedId && !offset && !searchQuery.trim() && !term && filterMode === "all";
  const latestId = responsesQuery.data?.responses[0]?.id ?? null;
  useQuery({
    queryKey: ["forms-v2-response-head", formId, latestId, responsesQuery.data?.enabled],
    enabled: watchNewest && responsesQuery.isSuccess,
    refetchInterval: 15_000,
    refetchOnWindowFocus: "always",
    retry: false,
    queryFn: async ({ signal }) => {
      const head = await api.get<{ id: string | null; enabled?: boolean }>(`/forms/${encodeURIComponent(formId)}/response-head`);
      const changed = head.enabled !== undefined && head.enabled !== responsesQuery.data?.enabled;
      if (!signal.aborted && (head.id !== latestId || changed)) {
        await Promise.all([
          ...(changed ? [qc.invalidateQueries({ queryKey: ["form-v2", formId] })] : []),
          qc.invalidateQueries({ queryKey: ["forms-v2-responses", formId] }),
          qc.invalidateQueries({ queryKey: ["forms-v2-telemetry", formId] }),
          qc.invalidateQueries({ queryKey: ["forms"] }),
        ]);
      }
      return head;
    },
  });

  // A link from Contacts can point to a response far beyond the current page.
  const pageRow = responsesQuery.data?.responses.find(r => r.id === selectedId);
  const detail = useQuery({
    queryKey: ["form-response", formId, selectedId],
    enabled: !!selectedId && !pageRow,
    retry: false,
    queryFn: () => api.get<{ response: SubmissionRow }>(
      `/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(selectedId!)}`),
  });
  const selectedRow = pageRow ?? detail.data?.response ?? null;
  const telemetryQuery = useQuery({
    queryKey: ["forms-v2-telemetry", formId],
    queryFn: () => api.get<TelemetryV3Payload>(`/forms/${encodeURIComponent(formId)}/v2/telemetry`),
  });

  const insightsQuery = useQuery({
    queryKey: ["forms-v2-workspace-insights"],
    enabled: subTab === "insights",
    queryFn: () => api.get<WorkspaceInsightsPayload>("/forms/v2/insights"),
  });

  const partialsQuery = useQuery({
    queryKey: ["forms-v2-partials", formId],
    enabled: subTab === "partials",
    retry: false,
    queryFn: () => api.get<{ partials: PartialItem[] }>(`/forms/${encodeURIComponent(formId)}/partials`),
  });

  const trashQuery = useQuery({
    queryKey: ["forms-v2-responses-trash", formId],
    enabled: subTab === "trash",
    queryFn: () => api.get<{ items: TrashedResponseItem[] }>(`/forms/${encodeURIComponent(formId)}/v2/responses/trash`),
  });

  const blockLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of definition.blocks) map.set(b.id, b.label || b.id);
    for (const f of responsesQuery.data?.fields ?? []) {
      if (!map.has(f.id)) map.set(f.id, f.label || f.id);
    }
    return map;
  }, [definition.blocks, responsesQuery.data?.fields]);

  const questionById = useMemo(() => new Map(definition.blocks.map(b => [b.id, b])), [definition.blocks]);

  const answerColumns = useMemo(() => {
    const fromDef = definition.blocks
      .filter((b) => isInputBlock(b.type) && b.type !== "hidden")
      .map((b) => ({ id: b.id, label: b.label || b.id }));
    if (fromDef.length > 0) return fromDef;
    return (responsesQuery.data?.fields ?? []).map((f) => ({ id: f.id, label: f.label || f.id }));
  }, [definition.blocks, responsesQuery.data?.fields]);

  const filteredResponses = responsesQuery.data?.responses ?? [];
  const matching = responsesQuery.data?.total ?? 0;
  const totalCount = telemetryQuery.data?.totalResponses ?? (filterMode === "all" && !term ? matching : 0);
  const humanCount = telemetryQuery.data?.humanResponses ?? 0;
  const favoritedCount = telemetryQuery.data?.favoritedCount ?? 0;
  const rawCompletionRate = telemetryQuery.data?.dropOff.completionRate ?? 0;
  const completionRate = totalCount === 0 ? 0 : rawCompletionRate;

  const handleToggleFavorite = useCallback(
    async (row: SubmissionRow, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const nextFav = !row.favoritedAt;
      setTogglingFavId(row.id);
      try {
        const res = await api.patch<{ id: string; favorited: boolean; favoritedAt: string | null }>(
          `/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(row.id)}/favorite`,
          { favorited: nextFav },
        );
        qc.setQueryData(["form-response", formId, row.id], { response: { ...row, favoritedAt: res.favoritedAt } });
        void qc.invalidateQueries({ queryKey: ["forms-v2-responses", formId] });
        void qc.invalidateQueries({ queryKey: ["forms-v2-telemetry", formId] });
      } catch (err) {
        showError(err as Error);
      } finally {
        setTogglingFavId(null);
      }
    },
    [formId, qc],
  );

  const handleTrashSubmission = async (sid: string) => {
    setDeletingId(sid);
    try {
      await api.del(`/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(sid)}`);
      toast.success("Moved to Trash (recoverable for 90 days)");
      if (selectedId === sid) setSelectedRow(null);
      qc.removeQueries({ queryKey: ["form-response", formId, sid] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses", formId] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-telemetry", formId] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses-trash", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setDeletingId(null);
    }
  };

  const handleRestoreSubmission = async (sid: string) => {
    setRestoringId(sid);
    try {
      await api.post(`/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(sid)}/restore`, {});
      toast.success("Submission restored");
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses", formId] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-telemetry", formId] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses-trash", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setRestoringId(null);
    }
  };

  const shareUrlForRow = (row: SubmissionRow | null) =>
    row?.shareToken ? `${getAppOrigin()}/api/public/forms/submission/${encodeURIComponent(row.shareToken)}` : "";

  const telemetry = telemetryQuery.data;
  const activeDimensionBuckets = telemetry?.dimensions?.[dimension] ?? [];
  const fieldStats = useMemo(() => new Map(telemetry?.fields.map(field => [field.fieldId, field])), [telemetry]);
  const questionReach = useMemo(() => {
    const counts = new Map(telemetry?.dropOff.reachByField.map(r => [r.fieldId, r.reached]));
    return answerColumns.map(({ id, label }) => ({ id, label, count: counts.get(id) ?? 0 }));
  }, [answerColumns, telemetry]);
  const maxReach = useMemo(() => telemetry ? Math.max(
    1, telemetry.dropOff.views, telemetry.dropOff.starts, telemetry.dropOff.completions,
    ...questionReach.map(r => r.count),
  ) : 1, [questionReach, telemetry]);

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6" data-testid="results-v2-panel">
      {telemetryQuery.isError && subTab !== "analytics" && <LoadError onRetry={() => void telemetryQuery.refetch()} compact />}
      {/* Quiet 4-Metric Strip */}
      <QuietMetricStrip
        testId="results-metric-strip"
        items={[
          {
            id: "responses",
            label: "Total / Human",
            value: `${totalCount} / ${humanCount}`,
            onClick: () => {
              setSubTab("responses");
              setFilterMode("all");
            },
            active: subTab === "responses" && filterMode === "all",
          },
          {
            id: "completion",
            label: "Completion rate",
            value: `${completionRate}%`,
            tone: completionRate >= 50 ? "ok" : "default",
            onClick: () => setSubTab("analytics"),
            active: subTab === "analytics",
          },
          {
            id: "average_time",
            label: "Average time",
            value: formatDuration(telemetryQuery.data?.avgDurationMs ?? null),
          },
          {
            id: "favorited",
            label: "Favorited",
            value: favoritedCount,
            tone: favoritedCount > 0 ? "brand" : "default",
            onClick: () => {
              setSubTab("responses");
              setFilterMode("favorited");
            },
            active: subTab === "responses" && filterMode === "favorited",
          },
        ]}
        trailing={
          <div className="flex items-center gap-1.5">
            <a
              href={`/api/forms/${encodeURIComponent(formId)}/responses.csv`}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium text-fg hover:bg-hover"
              download
            >
              <IconDownload className="h-3.5 w-3.5" />
              CSV
            </a>
            <a
              href={`/api/forms/${encodeURIComponent(formId)}/v2/responses.xlsx`}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium text-fg hover:bg-hover"
              download
            >
              <IconDownload className="h-3.5 w-3.5" />
              XLSX
            </a>
          </div>
        }
      />

      {/* Clean Underline Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line" role="tablist" onKeyDown={handleTabKeys} data-tab-style="underline" aria-label="Results views">
        <div className="flex flex-wrap items-center gap-6">
          {(
            [
              { id: "responses", label: "Responses & Conversations" },
              { id: "analytics", label: "Analytics" },
              { id: "insights", label: "Smart Insights" },
              { id: "partials", label: "Partials" },
              { id: "trash", label: "Trash" },
            ] as Array<{ id: ResultsSubTab; label: string }>
          ).map((t) => {
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => setSubTab(t.id)}
                className={cn(
                  "relative pb-3 text-sm font-medium transition-colors",
                  active ? "text-fg" : "text-muted hover:text-fg",
                )}
                data-testid={`results-tab-${t.id}`}
              >
                {t.label}
                {active && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-brand" />}
              </button>
            );
          })}
        </div>
      </div>

      {/* SUB-TAB 1: RESPONSES & CONVERSATIONS */}
      {subTab === "responses" && (
        <div className="space-y-4" data-testid="results-responses-view">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap rounded-lg bg-fill p-0.5 text-xs">
              {(
                [
                  { id: "all", label: `All (${totalCount})` },
                  { id: "human", label: `Human Only (${humanCount})` },
                  { id: "favorited", label: `Favorited (${favoritedCount})` },
                ] as Array<{ id: ResponseFilter; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={filterMode === f.id}
                  onClick={() => setFilterMode(f.id)}
                  className={cn(
                    "rounded-md px-3 py-1 font-medium transition-colors max-sm:min-h-11",
                    filterMode === f.id ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                  )}
                  data-testid={`results-filter-${f.id}`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
              <Button variant="ghost" size="sm" className="shrink-0 max-sm:size-11" aria-label="Refresh responses" loading={responsesQuery.isFetching}
                onClick={() => { void responsesQuery.refetch(); void telemetryQuery.refetch(); }}>
                <IconRefresh className="h-4 w-4" /> <span className="hidden sm:inline">Refresh</span>
              </Button>
              <div className="relative min-w-0 flex-1 sm:w-64">
                <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
                <Input
                  type="search"
                  maxLength={100}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search responses..."
                  aria-label="Search responses"
                  className="h-11 pl-8 text-base sm:h-8 sm:text-xs"
                  data-testid="results-search-input"
                />
              </div>
            </div>
          </div>

          {responsesQuery.isError ? (
            <LoadError onRetry={() => void responsesQuery.refetch()} />
          ) : responsesQuery.isPending || term !== searchQuery.trim() ? (
            <div className="space-y-2">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          ) : filteredResponses.length === 0 && (term || offset || filterMode !== "all") ? (
            <EmptyState icon={<IconSearch />} title="No matching responses"
              body={offset ? "This page has no more responses." : "Try another search or clear the filters."}
              action={<Button variant="secondary" onClick={() => { setSearchQuery(""); setFilterMode("all"); goTo(0); }}>Show all responses</Button>} />
          ) : filteredResponses.length === 0 ? (
            <div className="rounded-2xl border border-line bg-surface p-6 shadow-card">
              <EmptyState
                icon={<IconChart className="h-6 w-6" />}
                title="No responses yet"
                body={responsesQuery.data.enabled === false
                  ? "This form is paused. Resume it to collect responses."
                  : "Share the published form to collect responses. Preview answers won’t appear here."}
                action={
                  onShare || onPreview ? (
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {onShare && (
                        <Button size="sm" variant="primary" onClick={onShare} className="!bg-fg !text-bg hover:opacity-90">
                          <IconShare className="h-3.5 w-3.5" />
                          Share form
                        </Button>
                      )}
                      {onPreview && (
                        <Button size="sm" variant="secondary" onClick={onPreview}>
                          <IconEye className="h-3.5 w-3.5" />
                          Preview form
                        </Button>
                      )}
                    </div>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-line bg-surface shadow-card">
              <table className={cn(tableStyles.table, "max-sm:block")} data-testid="results-responses-table">
                <thead className={cn(tableStyles.head, "max-sm:sr-only")}>
                  <tr>
                    <th className={cn(tableStyles.th, "w-9")} aria-label="Favorite" />
                    <th className={tableStyles.th}>Submitted</th>
                    <th className={tableStyles.th}>Source</th>
                    {answerColumns.slice(0, 6).map((col) => (
                      <th key={col.id} className={tableStyles.th}>
                        <span className="block max-w-[180px] truncate">{col.label}</span>
                      </th>
                    ))}
                    <th className={cn(tableStyles.th, "text-right")}>Duration</th>
                  </tr>
                </thead>
                <tbody className={cn(tableStyles.body, "max-sm:block")}>
                  {filteredResponses.map((row) => {
                    const isFav = Boolean(row.favoritedAt);
                    const source = row.analyticsMeta?.source || row.utm?.utm_source || "direct";
                    return (
                      <tr
                        key={row.id}
                        onClick={() => setSelectedRow(row)}
                        className={cn(tableStyles.row, "cursor-pointer max-sm:grid max-sm:grid-cols-[2.75rem_minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-2 max-sm:px-3 max-sm:pb-3 max-sm:[&>td]:p-0")}
                        data-testid={`response-row-${row.id}`}
                      >
                        <td className={tableStyles.td}>
                          <button
                            type="button"
                            disabled={togglingFavId === row.id}
                            onClick={(e) => void handleToggleFavorite(row, e)}
                            aria-label={isFav ? "Unfavorite response" : "Favorite response"}
                            aria-pressed={isFav}
                            className={cn(
                              "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-hover max-sm:size-11",
                              isFav ? "text-warn" : "text-subtle hover:text-fg",
                            )}
                            data-testid={`response-favorite-${row.id}`}
                          >
                            <IconStar className="h-4 w-4" filled={isFav} />
                          </button>
                        </td>
                        <td className={cn(tableStyles.td, "whitespace-nowrap text-xs text-muted")}>
                          <div className="flex items-center gap-1.5">
                            <button type="button" className="text-left font-medium underline underline-offset-2 max-sm:min-h-11"
                              onClick={e => { e.stopPropagation(); setSelectedRow(row); }}>
                              <span className="sr-only">Open response submitted </span>{timeAgo(row.createdAt)}
                            </button>
                            {row.isHuman === false && <Badge tone="neutral">Bot</Badge>}
                          </div>
                        </td>
                        <td className={cn(tableStyles.td, "whitespace-nowrap text-xs text-muted max-sm:max-w-20 max-sm:truncate")}>
                          {source}
                        </td>
                        {answerColumns.slice(0, 6).map((col) => {
                          const value = formatCellValue(row.answers[col.id], questionById.get(col.id)?.options);
                          return (
                            <td key={col.id} className={cn(tableStyles.td, "max-w-[200px] truncate text-xs text-fg max-sm:col-span-3 max-sm:grid max-sm:max-w-none max-sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] max-sm:gap-3 max-sm:leading-6", !value && "max-sm:hidden")}>
                              <span aria-hidden="true" className="truncate text-muted sm:hidden">{col.label}</span>
                              <span className="truncate max-sm:font-medium">{value || <span className="text-subtle">-</span>}</span>
                            </td>
                          );
                        })}
                        <td className={cn(tableStyles.td, "whitespace-nowrap text-right text-xs tabular-nums text-muted max-sm:hidden")}>
                          {formatDuration(row.durationMs)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {matching > PAGE_SIZE && <nav aria-label="Response pages" className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="secondary" disabled={!offset} onClick={() => goTo(offset - PAGE_SIZE)}>Previous</Button>
            <span role="status" className="text-sm">{offset + 1}-{offset + filteredResponses.length} of {matching}</span>
            <Button variant="secondary" disabled={offset + PAGE_SIZE >= matching} onClick={() => goTo(offset + PAGE_SIZE)}>Next</Button>
          </nav>}
        </div>
      )}

      {/* SUB-TAB 2: ANALYTICS (30-DAY CHART + DROP-OFF WATERFALL + 6 DIMENSIONS) */}
      {subTab === "analytics" && (
        <div className="space-y-8" data-testid="results-analytics-view">
          {telemetryQuery.isError ? <LoadError onRetry={() => void telemetryQuery.refetch()} /> : telemetryQuery.isPending || !telemetry ? (
            <div className="space-y-4">
              <Skeleton className="h-56" />
              <Skeleton className="h-40" />
            </div>
          ) : (
            <>
              {/* 30-Day Time-Series Chart */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-fg">30-day activity</h2>
                    <p className="text-xs text-muted">Daily views, starts, and completed submissions.</p>
                  </div>
                  <div className="flex items-center gap-4 text-xs text-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-subtle" /> Views
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-brand" /> Submissions
                    </span>
                  </div>
                </div>
                <div className="h-60 w-full border-y border-line py-4" data-testid="analytics-timeseries-chart">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={telemetry.dailySeries} margin={{ top: 6, right: 12, left: -18, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--color-line)" vertical={false} />
                      <XAxis
                        dataKey="date"
                        tick={{ fontSize: 11, fill: "var(--color-muted)" }}
                        tickFormatter={(d: string) => d.slice(5)}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: "var(--color-muted)" }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "var(--color-elevated)",
                          border: "1px solid var(--color-line)",
                          borderRadius: 10,
                          fontSize: 12,
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="views"
                        name="Views"
                        stroke="var(--color-subtle)"
                        fill="var(--color-fill)"
                        fillOpacity={0.5}
                        strokeWidth={1.5}
                      />
                      <Area
                        type="monotone"
                        dataKey="submissions"
                        name="Submissions"
                        stroke="var(--color-brand)"
                        fill="var(--color-brand-soft)"
                        fillOpacity={0.45}
                        strokeWidth={2}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </section>

              {/* Question Drop-Off Waterfall */}
              <section className="space-y-3">
                <div>
                  <h2 className="text-sm font-semibold text-fg">Question reach and errors</h2>
                  <p className="text-xs text-muted">
                    Compare reach, time and validation errors. Branching can skip questions, so fewer views can be intentional.
                  </p>
                </div>
                <div className="space-y-2 border-y border-line py-4" data-testid="analytics-dropoff-waterfall">
                  {[
                    { id: "_views", label: "Form viewed", count: telemetry.dropOff.views },
                    { id: "_starts", label: "Form started", count: telemetry.dropOff.starts },
                    ...questionReach,
                    { id: "_completions", label: "Submitted", count: telemetry.dropOff.completions },
                  ].map((step) => {
                    const pct = Math.min(100, Math.round((step.count / maxReach) * 100));
                    const fieldStat = fieldStats.get(step.id);
                    return (
                      <div key={step.id} className="grid grid-cols-[minmax(0,1.6fr)_minmax(32px,1fr)_minmax(48px,auto)] items-center gap-3 text-xs">
                        <div className="min-w-0 [overflow-wrap:anywhere]">
                          {onEditQuestion && questionById.has(step.id) ?
                            <button type="button" className="min-h-11 text-left font-medium text-brand hover:underline"
                              aria-label={`Edit ${step.label}`} onClick={() => onEditQuestion(step.id)}>{step.label} ↗</button>
                            : <span className="font-medium text-fg">{step.label}</span>}
                          {!!fieldStat?.errorCount && <p className="text-warn">{fieldStat.errorCount} validation {fieldStat.errorCount === 1 ? "error" : "errors"}</p>}
                        </div>
                        <div className="h-2.5 overflow-hidden rounded-full bg-fill">
                          <div
                            className="h-full rounded-full bg-brand transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="text-right tabular-nums text-muted">
                          <span className="font-semibold text-fg">{step.count}</span>
                          {fieldStat && fieldStat.avgDwellMs > 0 && (
                            <span className="ml-1.5 text-[10.5px] text-subtle">
                              {formatDuration(fieldStat.avgDwellMs)}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* 6-Dimension Visitor Breakdown */}
              <section className="space-y-3" data-testid="analytics-dimensions">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-fg">Audience breakdown</h2>
                    <p className="text-xs text-muted">Compare traffic across 6 respondent dimensions.</p>
                  </div>
                  <div className="inline-flex flex-wrap rounded-lg bg-fill p-0.5 text-xs" role="tablist" onKeyDown={handleTabKeys} aria-label="Breakdown dimensions">
                    {DIMENSIONS.map((d) => (
                      <button
                        key={d.key}
                        type="button"
                        role="tab"
                        aria-selected={dimension === d.key}
                        tabIndex={dimension === d.key ? 0 : -1}
                        onClick={() => setDimension(d.key)}
                        className={cn(
                          "rounded-md px-2.5 py-1 font-medium transition-colors",
                          dimension === d.key ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                        )}
                        data-testid={`dimension-tab-${d.key}`}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>

                {activeDimensionBuckets.length === 0 ? (
                  <p className="border-y border-line py-6 text-center text-xs text-muted">
                    No visitor data recorded for {dimension} yet.
                  </p>
                ) : (
                  <div className="divide-y divide-line border-y border-line">
                    {activeDimensionBuckets.slice(0, 12).map((bucket) => (
                      <div key={bucket.label} className="grid grid-cols-[160px_1fr_90px] items-center gap-3 py-2.5 text-xs">
                        <span className="truncate font-medium text-fg">{bucket.label}</span>
                        <div className="h-2 overflow-hidden rounded-full bg-fill">
                          <div className="h-full rounded-full bg-brand/80" style={{ width: `${bucket.share}%` }} />
                        </div>
                        <div className="text-right tabular-nums text-muted">
                          <span className="font-semibold text-fg">{bucket.count}</span> ({bucket.share}%)
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {/* SUB-TAB 3: WORKSPACE SMART INSIGHTS */}
      {subTab === "insights" && (
        <div className="space-y-6" data-testid="results-insights-view">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-fg">Cross-Form Smart Insights</h2>
              <p className="text-xs text-muted">
                Workspace sentiment, recurring themes, and completion rates across all forms.
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void insightsQuery.refetch()}
              loading={insightsQuery.isFetching}
            >
              <IconRefresh className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>

          {insightsQuery.isError ? <LoadError onRetry={() => void insightsQuery.refetch()} /> : insightsQuery.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-20" />
              <Skeleton className="h-44" />
            </div>
          ) : !insightsQuery.data ? (
            <EmptyState
              icon={<IconSparkle className="h-6 w-6" />}
              title="No insights yet"
              body="Collect responses across your workspace forms to surface themes and sentiment."
            />
          ) : (
            <>
              {/* Calm Summary & Sentiment Bar */}
              <div className="space-y-4 border-y border-line py-5">
                <p className="max-w-3xl text-sm leading-relaxed text-fg">{insightsQuery.data.summary}</p>
                {(() => {
                  const s = insightsQuery.data.sentiment;
                  const sum = Math.max(1, s.positive + s.neutral + s.negative);
                  const posPct = Math.round((s.positive / sum) * 100);
                  const neuPct = Math.round((s.neutral / sum) * 100);
                  const negPct = Math.max(0, 100 - posPct - neuPct);
                  return (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs text-muted">
                        <span>Positive {posPct}% ({s.positive})</span>
                        <span>Neutral {neuPct}% ({s.neutral})</span>
                        <span>Negative {negPct}% ({s.negative})</span>
                      </div>
                      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-fill">
                        {posPct > 0 && <div className="bg-ok" style={{ width: `${posPct}%` }} />}
                        {neuPct > 0 && <div className="bg-subtle/60" style={{ width: `${neuPct}%` }} />}
                        {negPct > 0 && <div className="bg-bad" style={{ width: `${negPct}%` }} />}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Recurring Themes */}
              <section className="space-y-2.5">
                <h3 className="text-xs font-semibold text-fg">Top recurring themes</h3>
                {insightsQuery.data.themes.length === 0 ? (
                  <p className="text-xs text-muted">Not enough text answers yet to cluster recurring themes.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {insightsQuery.data.themes.map((t) => (
                      <span
                        key={t.theme}
                        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-xs text-fg"
                      >
                        <span className="font-medium">{t.theme}</span>
                        <span className="tabular-nums text-muted">{t.count}</span>
                      </span>
                    ))}
                  </div>
                )}
              </section>

              {/* Per-Form Completion Comparison */}
              <section className="space-y-2.5">
                <h3 className="text-xs font-semibold text-fg">Workspace form comparison</h3>
                <div className="overflow-x-auto border-y border-line">
                  <table className={tableStyles.table}>
                    <thead className={tableStyles.head}>
                      <tr>
                        <th className={tableStyles.th}>Form</th>
                        <th className={cn(tableStyles.th, "text-right")}>Views</th>
                        <th className={cn(tableStyles.th, "text-right")}>Responses</th>
                        <th className={cn(tableStyles.th, "text-right")}>Human</th>
                        <th className={cn(tableStyles.th, "text-right")}>Completion</th>
                      </tr>
                    </thead>
                    <tbody className={tableStyles.body}>
                      {insightsQuery.data.formsComparison.map((f) => (
                        <tr key={f.formId} className={tableStyles.row}>
                          <td className={cn(tableStyles.td, "font-medium text-fg")}>
                            {f.name}
                            {f.formId === formId && (
                              <span className="ml-2 text-[11px] font-normal text-brand-hover">(Current)</span>
                            )}
                          </td>
                          <td className={cn(tableStyles.td, "text-right tabular-nums text-muted")}>{f.views}</td>
                          <td className={cn(tableStyles.td, "text-right tabular-nums text-fg")}>{f.totalResponses}</td>
                          <td className={cn(tableStyles.td, "text-right tabular-nums text-muted")}>{f.humanResponses}</td>
                          <td className={cn(tableStyles.td, "text-right tabular-nums font-medium text-fg")}>
                            {f.completionRate}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {/* SUB-TAB 4: PARTIALS */}
      {subTab === "partials" && (
        <div className="space-y-3" data-testid="results-partials-view">
          {partialsQuery.isError ? <LoadError onRetry={() => void partialsQuery.refetch()} /> : partialsQuery.isPending ? (
            <Skeleton className="h-24" />
          ) : (partialsQuery.data?.partials ?? []).length === 0 ? (
            <EmptyState
              icon={<IconChart className="h-6 w-6" />}
              title="No partial submissions"
              body="Enable Save & Resume or add a Partial Checkpoint block to capture unfinished responses."
            />
          ) : (
            <div className="divide-y divide-line border-y border-line">
              {(partialsQuery.data?.partials ?? []).map((p) => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                  <div>
                    <div className="font-medium text-fg">{p.answered} answers saved</div>
                    <div className="text-muted">Updated {timeAgo(p.updatedAt)}</div>
                  </div>
                  <div className="max-w-md truncate text-muted">
                    {Object.entries(p.answers)
                      .slice(0, 3)
                      .map(([k, v]) => `${blockLabelMap.get(k) ?? k}: ${formatCellValue(v)}`)
                      .join(" · ")}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 5: TRASH */}
      {subTab === "trash" && (
        <div className="space-y-3" data-testid="results-trash-view">
          {trashQuery.isError ? <LoadError onRetry={() => void trashQuery.refetch()} /> : trashQuery.isPending ? (
            <Skeleton className="h-24" />
          ) : (trashQuery.data?.items ?? []).length === 0 ? (
            <EmptyState
              icon={<IconTrash className="h-6 w-6" />}
              title="Trash is empty"
              body="Deleted submissions stay recoverable here for 90 days."
            />
          ) : (
            <div className="divide-y divide-line border-y border-line">
              {(trashQuery.data?.items ?? []).map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-3 py-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-fg">
                      Deleted {timeAgo(item.deletedAt)}
                    </div>
                    <div className="truncate text-muted">
                      {Object.values(item.answers).map(value => formatCellValue(value)).filter(Boolean).slice(0, 3).join(" · ") ||
                        item.id}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    loading={restoringId === item.id}
                    onClick={() => void handleRestoreSubmission(item.id)}
                  >
                    <IconUndo className="h-3.5 w-3.5" />
                    Restore
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SINGLE SUBMISSION DETAIL SLIDE-OVER DRAWER */}
      <SlideOverDrawer
        open={!!selectedId}
        onClose={() => setSelectedRow(null)}
        size="lg"
        title="Submission details"
        description={selectedRow ? `Submitted ${timeAgo(selectedRow.createdAt)}` : undefined}
        testId="submission-detail-drawer"
        footer={
          selectedRow && (
            <div data-testid="submission-actions" className="flex w-full flex-wrap items-center justify-between gap-2 max-sm:[&_button]:min-h-11">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleToggleFavorite(selectedRow)}
                  loading={togglingFavId === selectedRow.id}
                >
                  <IconStar className="h-3.5 w-3.5" filled={Boolean(selectedRow.favoritedAt)} />
                  {selectedRow.favoritedAt ? "Favorited" : "Favorite"}
                </Button>
                <a
                  href={`/api/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(selectedRow.id)}/pdf`}
                  download
                  className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover max-sm:min-h-11"
                >
                  <IconFilePdf className="h-3.5 w-3.5" />
                  <span><span className="max-sm:sr-only">Download </span>PDF</span>
                </a>
              </div>
              <Button
                size="sm"
                variant="danger"
                loading={deletingId === selectedRow.id}
                onClick={() => void handleTrashSubmission(selectedRow.id)}
              >
                <IconTrash className="h-3.5 w-3.5" />
                <span><span className="max-sm:sr-only">Move to </span>Trash</span>
              </Button>
            </div>
          )
        }
      >
        {selectedId && !selectedRow && (detail.isError
          ? <div role="alert"><p className="mb-3">This response could not be opened. It may have been removed.</p><Button onClick={() => void detail.refetch()}>Retry</Button></div>
          : <Skeleton className="h-28" />)}
        {selectedRow && (
          <div className="space-y-6 [overflow-wrap:anywhere]">
            {selectedRow.reviewContactId && (
              <div className="rounded-lg border border-line bg-surface p-3 text-sm">
                This email matches an existing contact. Review the match before scheduling a follow-up.
                <Link className="flex min-h-11 items-center font-medium text-brand underline"
                  to={`/app/leads?review=${encodeURIComponent(selectedRow.reviewContactId)}`}>Review duplicate</Link>
              </div>
            )}
            <ResponseActions key={selectedRow.id} contactId={selectedRow.contactId}
              taskId={selectedRow.entityType === "task" ? selectedRow.entityId : null} formTitle={definition.title}
              answers={definition.blocks.flatMap(b => {
                if (!isInputBlock(b.type) || ["hidden", "signature", "file", "payment"].includes(b.type)) return [];
                const raw = selectedRow.answers[b.id];
                if (raw == null || (typeof raw === "object" && !Array.isArray(raw))) return [];
                if (Array.isArray(raw) && raw.some(item => typeof item === "object")) return [];
                const value = formatCellValue(raw, b.options).trim();
                return value && !value.startsWith("data:") ? [{ id: b.id, label: b.label || b.id, value }] : [];
              })} />
            {/* Metadata Grid */}
            <div className="grid grid-cols-2 gap-3 border-y border-line py-3 text-xs sm:grid-cols-3">
              <div>
                <div className="text-subtle">Source</div>
                <div className="mt-0.5 font-medium text-fg">
                  {selectedRow.analyticsMeta?.source || selectedRow.utm?.utm_source || "direct"}
                </div>
              </div>
              <div>
                <div className="text-subtle">Device</div>
                <div className="mt-0.5 font-medium capitalize text-fg">
                  {recordedMetadata(selectedRow.analyticsMeta?.device)}
                </div>
              </div>
              <div>
                <div className="text-subtle">Country</div>
                <div className="mt-0.5 font-medium text-fg">
                  {recordedMetadata(selectedRow.analyticsMeta?.country)}
                </div>
              </div>
              <div>
                <div className="text-subtle">Browser / OS</div>
                <div className="mt-0.5 font-medium text-fg">
                  {recordedMetadata(selectedRow.analyticsMeta?.browser)} / {recordedMetadata(selectedRow.analyticsMeta?.os)}
                </div>
              </div>
              <div>
                <div className="text-subtle">Duration</div>
                <div className="mt-0.5 font-medium tabular-nums text-fg">
                  {formatDuration(selectedRow.durationMs)}
                </div>
              </div>
              <div>
                <div className="text-subtle">Verification</div>
                <div className="mt-0.5 font-medium text-fg">
                  {selectedRow.isHuman === false ? "Automated / Test" : "No automation detected"}
                </div>
              </div>
            </div>

            {selectedRow.shareToken && (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-fill px-3 py-2 text-xs">
                <div className="flex min-w-0 items-center gap-2 text-muted">
                  <IconLink className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate font-mono text-[11px]">{shareUrlForRow(selectedRow)}</span>
                </div>
                <CopyButton
                  value={shareUrlForRow(selectedRow)}
                  label="Copy link"
                  toastText="Shareable submission link copied"
                />
              </div>
            )}

            {/* Full Q&A Transcript */}
            <div className="divide-y divide-line">
              {Object.entries(selectedRow.answers).map(([key, value]) => {
                const isSig = typeof value === "string" && value.startsWith("data:image/");
                return (
                  <div key={key} className="py-3">
                    <div className="text-xs font-medium text-muted">{blockLabelMap.get(key) ?? key}</div>
                    {isSig ? (
                      <img
                        src={value}
                        alt="Respondent signature"
                        className="mt-2 max-h-24 rounded-lg border border-line bg-white p-1"
                      />
                    ) : (
                      <div className="mt-1 whitespace-pre-wrap text-sm text-fg">
                        {formatCellValue(value, questionById.get(key)?.options) || <span className="text-subtle">No answer</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </SlideOverDrawer>
    </div>
  );
}
