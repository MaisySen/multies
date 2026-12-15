/**
 * Results & Analytics Studio for Forms Engine v2.
 * 4 tabs: Summary (metrics, per-question Choice/Rating/NPS charts, drop-off & hesitation,
 * UTM source breakdown, BYO-AI Insights), Submissions (unbounded horizontal table with
 * Score, Payment, Outcome, CSV + XLSX export, 90-day Trash delete, and click-row Slide-Over
 * Detail Drawer), Partials, and Trash with 1-click Restore.
 */
import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_text,
  tableFeatures,
  useTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { toast } from "sonner";
import { isInputBlock, type FormDefinitionV2 } from "@/shared/form-engine-v2";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { Badge, Card, EmptyState, Skeleton, StatTile, tableStyles } from "@/web/components/ui/misc";
import { LoadError } from "@/web/components/load-error-t1g";
import {
  IconChart,
  IconClose,
  IconCreditCard,
  IconDownload,
  IconFilePdf,
  IconRefresh,
  IconSearch,
  IconSort,
  IconSparkle,
  IconTimer,
  IconTrash,
  IconWarning,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

type ResultsSubTab = "summary" | "submissions" | "partials" | "trash";

interface SubmissionRow {
  id: string;
  answers: Record<string, unknown>;
  hidden?: Record<string, string>;
  utm?: Record<string, string>;
  score?: number | null;
  variables?: Record<string, number> | null;
  paymentStatus?: string | null;
  paymentAmountCents?: number | null;
  paymentCurrency?: string | null;
  paymentIntentId?: string | null;
  outcomeId?: string | null;
  durationMs?: number | null;
  createdAt: string;
}

interface ResponsesApiPayload {
  fields: Array<{ id: string; label: string; type: string }>;
  responses: SubmissionRow[];
  total: number;
  files?: Record<string, Array<{ id: string; fieldId: string; name: string; size: number; mime: string }>>;
}

interface TelemetryPayload {
  formId: string;
  submitCount: number;
  avgDurationMs: number | null;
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
  dimensions?: {
    byLanguage: Array<{ label: string; count: number }>;
    byDevice: Array<{ label: string; count: number }>;
  };
}

type QuestionSummaryItem =
  | {
      id: string;
      label: string;
      type: string;
      kind: "choice";
      answered: number;
      counts: Array<{ option: string; count: number }>;
    }
  | {
      id: string;
      label: string;
      type: string;
      kind: "number";
      answered: number;
      average: number | null;
      min: number | null;
      max: number | null;
      count?: number;
      counts?: Array<{ option: string; count: number }>;
      nps?: { score: number | null; promoters: number; passives: number; detractors: number; n: number };
    }
  | {
      id: string;
      label: string;
      type: string;
      kind: "text";
      answered: number;
      latest: Array<{ answer: string; at: string }>;
    };

interface SummaryApiPayload {
  total: number;
  firstAt: string | null;
  lastAt: string | null;
  capped: boolean;
  questions: QuestionSummaryItem[];
}

interface PartialItem {
  id: string;
  answered: number;
  answers: Record<string, string | string[]>;
  updatedAt: string;
  expiresAt: string;
}

interface TrashedResponseItem {
  id: string;
  answers: Record<string, unknown>;
  score: number | null;
  outcomeId: string | null;
  deletedAt: string;
  createdAt: string;
}

interface InsightsPayload {
  totalSubmissions: number;
  sentiment: { positive: number; neutral: number; negative: number };
  themes: Array<{ theme: string; count: number }>;
  summary: string;
  source: "ai" | "deterministic";
}

const resultsTableFeatures = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  filterFns: { includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric, text: sortFn_text },
});

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms <= 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

function formatCellValue(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string" && v.startsWith("data:image/")) return "Signature";
  if (Array.isArray(v)) return v.map((x) => String(x)).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function FormResultsV2Panel({
  formId,
  definition,
}: {
  formId: string;
  definition: FormDefinitionV2;
}) {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<ResultsSubTab>("summary");
  const [globalFilter, setGlobalFilter] = useState("");
  const [sorting, setSorting] = useState<SortingState>([{ id: "createdAt", desc: true }]);
  const [selectedRow, setSelectedRow] = useState<SubmissionRow | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [insights, setInsights] = useState<InsightsPayload | null>(null);
  const [insightsScope, setInsightsScope] = useState<"this" | "all">("this");
  const [insightsLoading, setInsightsLoading] = useState(false);

  const responsesQuery = useQuery({
    queryKey: ["forms-v2-responses", formId],
    queryFn: () => api.get<ResponsesApiPayload>(`/forms/${encodeURIComponent(formId)}/responses?limit=200`),
  });

  const telemetryQuery = useQuery({
    queryKey: ["forms-v2-telemetry", formId],
    queryFn: () => api.get<TelemetryPayload>(`/forms/${encodeURIComponent(formId)}/v2/telemetry`),
  });

  const summaryQuery = useQuery({
    queryKey: ["forms-v2-summary", formId],
    queryFn: () => api.get<SummaryApiPayload>(`/forms/${encodeURIComponent(formId)}/summary`),
  });

  const partialsQuery = useQuery({
    queryKey: ["forms-v2-partials", formId],
    enabled: subTab === "partials",
    retry: false,
    queryFn: async () => {
      try {
        return await api.get<{ partials: PartialItem[] }>(`/forms/${encodeURIComponent(formId)}/partials`);
      } catch {
        return { partials: [] as PartialItem[] };
      }
    },
  });

  const trashQuery = useQuery({
    queryKey: ["forms-v2-responses-trash", formId],
    enabled: subTab === "trash",
    queryFn: () => api.get<{ items: TrashedResponseItem[] }>(`/forms/${encodeURIComponent(formId)}/v2/responses/trash`),
  });

  const blockLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of definition.blocks) {
      map.set(b.id, b.label || b.id);
    }
    for (const f of responsesQuery.data?.fields ?? []) {
      if (!map.has(f.id)) map.set(f.id, f.label || f.id);
    }
    return map;
  }, [definition.blocks, responsesQuery.data?.fields]);

  const outcomeTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of definition.outcomes ?? []) {
      map.set(o.id, o.title || o.id);
    }
    return map;
  }, [definition.outcomes]);

  // All input blocks (no 8-column cap!)
  const answerColumns = useMemo(() => {
    const fromDef = definition.blocks
      .filter((b) => isInputBlock(b.type) && b.type !== "hidden")
      .map((b) => ({ id: b.id, label: b.label || b.id }));
    if (fromDef.length > 0) return fromDef;
    return (responsesQuery.data?.fields ?? []).map((f) => ({ id: f.id, label: f.label || f.id }));
  }, [definition.blocks, responsesQuery.data?.fields]);

  const handleTrashSubmission = useCallback(async (sid: string) => {
    setDeletingId(sid);
    try {
      await api.del(`/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(sid)}`);
      toast.success("Submission moved to Trash (recoverable for 90 days)");
      setSelectedRow((prev) => (prev?.id === sid ? null : prev));
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses", formId] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses-trash", formId] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-summary", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setDeletingId(null);
    }
  }, [formId, qc]);

  const handleRestoreSubmission = async (sid: string) => {
    setRestoringId(sid);
    try {
      await api.post(`/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(sid)}/restore`, {});
      toast.success("Submission restored");
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses", formId] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-responses-trash", formId] });
      void qc.invalidateQueries({ queryKey: ["forms-v2-summary", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setRestoringId(null);
    }
  };

  const handleDeletePartial = async (pid: string) => {
    try {
      await api.del(`/forms/${encodeURIComponent(formId)}/partials/${encodeURIComponent(pid)}`);
      toast.success("Partial response removed");
      void qc.invalidateQueries({ queryKey: ["forms-v2-partials", formId] });
    } catch (err) {
      showError(err as Error);
    }
  };

  const columns = useMemo<ColumnDef<typeof resultsTableFeatures, SubmissionRow, unknown>[]>(() => {
    const cols: ColumnDef<typeof resultsTableFeatures, SubmissionRow, unknown>[] = [
      {
        id: "createdAt",
        accessorKey: "createdAt",
        header: "Submitted",
        cell: ({ row }) => (
          <span
            className="whitespace-nowrap text-xs text-muted"
            title={new Date(row.original.createdAt).toLocaleString()}
          >
            {timeAgo(row.original.createdAt)}
          </span>
        ),
      },
      {
        id: "score",
        accessorFn: (r) => r.score ?? r.variables?.score ?? null,
        header: "Score",
        cell: ({ row }) => {
          const score = row.original.score ?? row.original.variables?.score;
          return typeof score === "number" ? (
            <Badge tone="brand">{score}</Badge>
          ) : (
            <span className="text-xs text-subtle">-</span>
          );
        },
      },
      {
        id: "outcomeId",
        accessorFn: (r) => (r.outcomeId ? outcomeTitleMap.get(r.outcomeId) ?? r.outcomeId : ""),
        header: "Outcome",
        cell: ({ row }) => {
          const oid = row.original.outcomeId;
          if (!oid) return <span className="text-xs text-subtle">-</span>;
          return <Badge tone="neutral">{outcomeTitleMap.get(oid) ?? oid}</Badge>;
        },
      },
      {
        id: "paymentStatus",
        accessorFn: (r) => r.paymentStatus ?? "",
        header: "Payment",
        cell: ({ row }) => {
          const st = row.original.paymentStatus;
          if (!st) return <span className="text-xs text-subtle">-</span>;
          const tone = st === "paid" || st === "succeeded" ? "ok" : st === "failed" ? "bad" : "warn";
          return <Badge tone={tone}>{st}</Badge>;
        },
      },
    ];

    for (const field of answerColumns) {
      cols.push({
        id: `ans_${field.id}`,
        accessorFn: (r) => formatCellValue(r.answers?.[field.id]),
        header: field.label,
        cell: ({ getValue }) => (
          <span className="line-clamp-2 max-w-[220px] whitespace-pre-wrap text-xs text-fg">
            {String(getValue() ?? "")}
          </span>
        ),
      });
    }

    cols.push({
      id: "actions",
      header: "Actions",
      enableSorting: false,
      enableGlobalFilter: false,
      cell: ({ row }) => (
        <div
          className="flex items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <a
            href={`/api/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(row.original.id)}/pdf`}
            download
            className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-xs font-medium text-fg hover:bg-hover"
            data-testid={`download-pdf-${row.original.id}`}
          >
            <IconFilePdf className="h-3.5 w-3.5 text-brand-hover" />
            PDF
          </a>
          <button
            type="button"
            disabled={deletingId === row.original.id}
            onClick={() => void handleTrashSubmission(row.original.id)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-bad disabled:opacity-40"
            title="Move submission to Trash"
            aria-label="Delete submission"
          >
            <IconTrash className="h-3.5 w-3.5" />
          </button>
        </div>
      ),
    });

    return cols;
  }, [answerColumns, deletingId, formId, handleTrashSubmission, outcomeTitleMap]);

  const rowsData = useMemo(() => responsesQuery.data?.responses ?? [], [responsesQuery.data?.responses]);

  const table = useTable({
    features: resultsTableFeatures,
    data: rowsData,
    columns,
    state: {
      sorting,
      globalFilter,
    },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: "includesString",
  });

  const runInsights = async (scope: "this" | "all") => {
    setInsightsScope(scope);
    setInsightsLoading(true);
    try {
      const res = await api.post<InsightsPayload>("/forms/insights", {
        formIds: scope === "this" ? [formId] : [],
      });
      setInsights(res);
    } catch (err) {
      showError(err as Error);
    } finally {
      setInsightsLoading(false);
    }
  };

  const telemetry = telemetryQuery.data;
  const medianDurationMs = useMemo(() => {
    const durations = rowsData
      .map((r) => r.durationMs)
      .filter((d): d is number => typeof d === "number" && d > 0);
    return computeMedian(durations) ?? telemetry?.avgDurationMs ?? null;
  }, [rowsData, telemetry?.avgDurationMs]);

  const fieldMetrics = useMemo(() => {
    if (!telemetry) return [];
    const byId = new Map<
      string,
      { fieldId: string; reached: number; errorCount: number; avgDwellMs: number; samples: number }
    >();
    for (const r of telemetry.dropOff.reachByField) {
      byId.set(r.fieldId, { fieldId: r.fieldId, reached: r.reached, errorCount: 0, avgDwellMs: 0, samples: 0 });
    }
    for (const f of telemetry.fields) {
      const prev = byId.get(f.fieldId) ?? { fieldId: f.fieldId, reached: 0, errorCount: 0, avgDwellMs: 0, samples: 0 };
      byId.set(f.fieldId, {
        ...prev,
        errorCount: f.errorCount,
        avgDwellMs: f.avgDwellMs,
        samples: f.samples,
      });
    }
    return [...byId.values()];
  }, [telemetry]);

  const maxReached = useMemo(
    () => Math.max(1, telemetry?.dropOff.starts ?? 0, ...fieldMetrics.map((m) => m.reached)),
    [fieldMetrics, telemetry?.dropOff.starts],
  );

  // UTM Source / Dimensions breakdown aggregated from submissions
  const utmBreakdown = useMemo(() => {
    const sourceCounts = new Map<string, number>();
    const campaignCounts = new Map<string, number>();
    for (const r of rowsData) {
      const src = r.utm?.utm_source || r.hidden?.utm_source || "";
      const camp = r.utm?.utm_campaign || r.hidden?.utm_campaign || "";
      if (src) sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);
      if (camp) campaignCounts.set(camp, (campaignCounts.get(camp) ?? 0) + 1);
    }
    return {
      sources: [...sourceCounts.entries()].sort((a, b) => b[1] - a[1]),
      campaigns: [...campaignCounts.entries()].sort((a, b) => b[1] - a[1]),
    };
  }, [rowsData]);

  const subTabs: Array<{ id: ResultsSubTab; label: string; count?: number }> = [
    { id: "summary", label: "Summary" },
    { id: "submissions", label: "Submissions", count: responsesQuery.data?.total },
    { id: "partials", label: "Partials", count: partialsQuery.data?.partials.length },
    { id: "trash", label: "Trash", count: trashQuery.data?.items.length },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-5" data-testid="results-v2-panel">
      {/* 4 Clean Results Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div role="tablist" aria-label="Results sections" className="inline-flex rounded-xl bg-fill/70 p-1">
          {subTabs.map((t) => {
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(t.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                  active ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                )}
                data-testid={`results-tab-${t.id}`}
              >
                <span>{t.label}</span>
                {typeof t.count === "number" && (
                  <span className="rounded-full bg-fill px-1.5 py-0.5 text-[10px] tabular-nums text-muted">
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <a
            href={`/api/forms/${encodeURIComponent(formId)}/responses.csv`}
            download
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
            data-testid="export-csv-link"
          >
            <IconDownload className="h-3.5 w-3.5" />
            Export CSV
          </a>
          <a
            href={`/api/forms/${encodeURIComponent(formId)}/v2/responses.xlsx`}
            download
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
            data-testid="export-xlsx-link"
          >
            <IconDownload className="h-3.5 w-3.5" />
            Export XLSX
          </a>
        </div>
      </div>

      {/* TAB 1: SUMMARY */}
      {subTab === "summary" && (
        <div className="space-y-6">
          {/* 5 Metrics Cards */}
          {telemetryQuery.isPending ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          ) : telemetry ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <StatTile
                label="Views"
                value={telemetry.dropOff.views}
                hint={`${telemetry.dropOff.startRate}% started`}
                icon={<IconChart />}
                tone="brand"
              />
              <StatTile
                label="Starts"
                value={telemetry.dropOff.starts}
                hint="Respondents engaged"
                icon={<IconChart />}
              />
              <StatTile
                label="Submissions"
                value={responsesQuery.data?.total ?? telemetry.submitCount}
                hint={`${telemetry.dropOff.completions} completed`}
                icon={<IconChart />}
              />
              <StatTile
                label="Completion rate"
                value={`${telemetry.dropOff.completionRate}%`}
                hint="Starts to submit"
                icon={<IconChart />}
                tone={telemetry.dropOff.completionRate >= 50 ? "ok" : "warn"}
              />
              <StatTile
                label="Median time"
                value={formatDuration(medianDurationMs)}
                hint="Time to complete"
                icon={<IconTimer />}
              />
            </div>
          ) : null}

          {/* Per-Question Visual Charts */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-fg">Question breakdown</h3>
              {summaryQuery.data && (
                <span className="text-xs text-muted">
                  Based on {summaryQuery.data.total} {summaryQuery.data.total === 1 ? "submission" : "submissions"}
                </span>
              )}
            </div>

            {summaryQuery.isPending ? (
              <div className="grid gap-3 md:grid-cols-2">
                <Skeleton className="h-44" />
                <Skeleton className="h-44" />
              </div>
            ) : !summaryQuery.data || summaryQuery.data.questions.length === 0 ? (
              <Card className="p-6">
                <EmptyState
                  title="No question analytics yet"
                  body="Once responses arrive, choice charts, ratings, and NPS distributions appear here."
                />
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {summaryQuery.data.questions.map((q) => (
                  <Card key={q.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-fg">{q.label || q.id}</div>
                        <div className="text-[11px] text-subtle">
                          {q.answered} {q.answered === 1 ? "answer" : "answers"}
                        </div>
                      </div>
                      {q.kind === "number" && q.nps && q.nps.score !== null && (
                        <Badge tone={q.nps.score >= 30 ? "ok" : q.nps.score >= 0 ? "warn" : "bad"}>
                          NPS {q.nps.score > 0 ? `+${q.nps.score}` : q.nps.score}
                        </Badge>
                      )}
                      {q.kind === "number" && !q.nps && q.average !== null && (
                        <Badge tone="brand">Avg {q.average}</Badge>
                      )}
                    </div>

                    {q.kind === "choice" && (
                      <div className="space-y-2">
                        {q.counts.map((c) => {
                          const pct = q.answered > 0 ? Math.round((c.count / q.answered) * 100) : 0;
                          return (
                            <div key={c.option} className="space-y-1 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-medium text-fg">{c.option}</span>
                                <span className="shrink-0 tabular-nums text-muted">
                                  {c.count} ({pct}%)
                                </span>
                              </div>
                              <div className="h-2 w-full overflow-hidden rounded-full bg-fill">
                                <div
                                  className="h-full rounded-full bg-brand transition-all"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {q.kind === "number" && q.nps && (
                      <div className="space-y-3">
                        <div className="flex h-3 w-full overflow-hidden rounded-full bg-fill">
                          {q.nps.n > 0 && (
                            <>
                              <div
                                className="bg-ok"
                                style={{ width: `${(q.nps.promoters / q.nps.n) * 100}%` }}
                                title={`Promoters: ${q.nps.promoters}`}
                              />
                              <div
                                className="bg-amber-400"
                                style={{ width: `${(q.nps.passives / q.nps.n) * 100}%` }}
                                title={`Passives: ${q.nps.passives}`}
                              />
                              <div
                                className="bg-bad"
                                style={{ width: `${(q.nps.detractors / q.nps.n) * 100}%` }}
                                title={`Detractors: ${q.nps.detractors}`}
                              />
                            </>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-3 text-[11px] text-muted">
                          <span>Promoters (9-10): {q.nps.promoters}</span>
                          <span>Passives (7-8): {q.nps.passives}</span>
                          <span>Detractors (0-6): {q.nps.detractors}</span>
                        </div>
                      </div>
                    )}

                    {q.kind === "number" && q.counts && q.counts.length > 0 && (
                      <div className="flex items-end gap-1.5 pt-2" style={{ height: "76px" }}>
                        {(() => {
                          const maxC = Math.max(1, ...q.counts.map((c) => c.count));
                          return q.counts.map((c) => {
                            const h = Math.max(8, Math.round((c.count / maxC) * 48));
                            return (
                              <div key={c.option} className="flex flex-1 flex-col items-center gap-1">
                                <div
                                  className="w-full rounded-t bg-brand/80 transition-all"
                                  style={{ height: `${h}px` }}
                                  title={`${c.option}: ${c.count}`}
                                />
                                <span className="text-[10px] tabular-nums text-subtle">{c.option}</span>
                              </div>
                            );
                          });
                        })()}
                      </div>
                    )}

                    {q.kind === "number" && !q.counts && (
                      <div className="grid grid-cols-3 gap-2 rounded-lg bg-fill/60 p-2.5 text-center text-xs">
                        <div>
                          <div className="text-[10px] text-subtle">Min</div>
                          <div className="font-semibold tabular-nums text-fg">{q.min ?? "-"}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-subtle">Average</div>
                          <div className="font-semibold tabular-nums text-fg">{q.average ?? "-"}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-subtle">Max</div>
                          <div className="font-semibold tabular-nums text-fg">{q.max ?? "-"}</div>
                        </div>
                      </div>
                    )}

                    {q.kind === "text" && (
                      <div className="space-y-1.5">
                        {q.latest.length === 0 ? (
                          <p className="text-xs text-subtle">No answers yet.</p>
                        ) : (
                          q.latest.map((item, idx) => (
                            <div
                              key={idx}
                              className="flex items-baseline justify-between gap-2 rounded-lg bg-elevated/60 px-2.5 py-1.5 text-xs"
                            >
                              <span className="line-clamp-2 text-fg">{item.answer}</span>
                              <span className="shrink-0 text-[10px] text-subtle">{timeAgo(item.at)}</span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </Card>
                ))}
              </div>
            )}
          </div>

          {/* Device & Form Language Dimensions */}
          {telemetry?.dimensions &&
            (telemetry.dimensions.byDevice.length > 0 || telemetry.dimensions.byLanguage.length > 0) && (
              <div className="grid gap-4 md:grid-cols-2" data-testid="telemetry-dimensions">
                <Card className="space-y-2.5 p-4">
                  <h3 className="text-sm font-semibold text-fg">Respondents by device</h3>
                  {telemetry.dimensions.byDevice.map((item) => {
                    const total = telemetry.dimensions!.byDevice.reduce((acc, x) => acc + x.count, 0) || 1;
                    const pct = Math.round((item.count / total) * 100);
                    return (
                      <div key={item.label} className="space-y-1 text-xs">
                        <div className="flex justify-between">
                          <span className="capitalize font-medium text-fg">{item.label}</span>
                          <span className="tabular-nums text-muted">
                            {item.count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill">
                          <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </Card>
                <Card className="space-y-2.5 p-4">
                  <h3 className="text-sm font-semibold text-fg">Respondents by language</h3>
                  {telemetry.dimensions.byLanguage.map((item) => {
                    const total = telemetry.dimensions!.byLanguage.reduce((acc, x) => acc + x.count, 0) || 1;
                    const pct = Math.round((item.count / total) * 100);
                    return (
                      <div key={item.label} className="space-y-1 text-xs">
                        <div className="flex justify-between">
                          <span className="uppercase font-medium text-fg">{item.label}</span>
                          <span className="tabular-nums text-muted">
                            {item.count} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill">
                          <div className="h-full rounded-full bg-ok" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </Card>
              </div>
            )}

          {/* Question Drop-Off, Hesitation & Validation Errors */}
          <Card className="p-4" data-testid="telemetry-breakdown">
            <div className="mb-3 flex items-center gap-2">
              <IconWarning className="h-4 w-4 text-warn" />
              <h3 className="text-sm font-semibold">Question drop-off, hesitation & validation errors</h3>
            </div>
            {fieldMetrics.length === 0 ? (
              <p className="text-xs text-muted">
                No field telemetry recorded yet. As respondents interact with your published form, per-field hesitation and drop-off bars appear here.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-line text-muted">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Question</th>
                      <th className="py-2 px-3 text-right font-medium">Reached</th>
                      <th className="py-2 px-3 text-right font-medium">Avg hesitation</th>
                      <th className="py-2 px-3 text-right font-medium">Validation errors</th>
                      <th className="py-2 pl-3 text-right font-medium">Samples</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {fieldMetrics.map((m) => {
                      const pct = Math.min(100, Math.round((m.reached / maxReached) * 100));
                      return (
                        <tr key={m.fieldId}>
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-fg">{blockLabelMap.get(m.fieldId) ?? m.fieldId}</div>
                            <div className="mt-1 h-1.5 w-44 overflow-hidden rounded-full bg-fill">
                              <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{m.reached}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{formatDuration(m.avgDwellMs)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">
                            {m.errorCount > 0 ? (
                              <Badge tone="bad">{m.errorCount}</Badge>
                            ) : (
                              <span className="text-subtle">0</span>
                            )}
                          </td>
                          <td className="py-2.5 pl-3 text-right tabular-nums text-muted">{m.samples}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* UTM Source & Campaign Breakdown */}
          {(utmBreakdown.sources.length > 0 || utmBreakdown.campaigns.length > 0) && (
            <Card className="p-4">
              <h3 className="mb-3 text-sm font-semibold">UTM source & campaign attribution</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                {utmBreakdown.sources.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-muted">UTM Sources</div>
                    {utmBreakdown.sources.map(([name, count]) => {
                      const pct = rowsData.length ? Math.round((count / rowsData.length) * 100) : 0;
                      return (
                        <div key={name} className="space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="font-medium text-fg">{name}</span>
                            <span className="tabular-nums text-muted">
                              {count} ({pct}%)
                            </span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-fill">
                            <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {utmBreakdown.campaigns.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-muted">UTM Campaigns</div>
                    {utmBreakdown.campaigns.map(([name, count]) => {
                      const pct = rowsData.length ? Math.round((count / rowsData.length) * 100) : 0;
                      return (
                        <div key={name} className="space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="font-medium text-fg">{name}</span>
                            <span className="tabular-nums text-muted">
                              {count} ({pct}%)
                            </span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-fill">
                            <div className="h-full rounded-full bg-ok" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* BYO-AI Cross-Form Insights */}
          <Card className="p-4" data-testid="ai-insights-card">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <IconSparkle className="h-4 w-4 text-brand-hover" />
                  <h3 className="text-sm font-semibold">BYO-AI Cross-Form Insights</h3>
                  {insights && (
                    <Badge tone={insights.source === "ai" ? "brand" : "neutral"}>
                      {insights.source === "ai" ? "Workspace AI" : "Deterministic"}
                    </Badge>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-muted">
                  Summarize sentiment and recurring themes using your workspace AI key (or deterministic fallback).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  loading={insightsLoading && insightsScope === "this"}
                  onClick={() => void runInsights("this")}
                  data-testid="run-insights-this-btn"
                >
                  <IconSparkle className="h-3.5 w-3.5" />
                  Analyze this form
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  loading={insightsLoading && insightsScope === "all"}
                  onClick={() => void runInsights("all")}
                  data-testid="run-insights-all-btn"
                >
                  Cross-form synthesis
                </Button>
              </div>
            </div>

            {insights && (
              <div className="mt-4 space-y-3 border-t border-line pt-3 text-xs">
                <p className="text-sm leading-relaxed text-fg">{insights.summary}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ok">Positive: {insights.sentiment.positive}</Badge>
                  <Badge tone="neutral">Neutral: {insights.sentiment.neutral}</Badge>
                  <Badge tone="bad">Negative: {insights.sentiment.negative}</Badge>
                  <span className="text-subtle">({insights.totalSubmissions} submissions analyzed)</span>
                </div>
                {insights.themes.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {insights.themes.map((t) => (
                      <span
                        key={t.theme}
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11.5px]"
                      >
                        <span className="font-medium text-fg">{t.theme}</span>
                        <span className="tabular-nums text-subtle">({t.count})</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* TAB 2: SUBMISSIONS TABLE */}
      {subTab === "submissions" && (
        <Card className="p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Submissions ({responsesQuery.data?.total ?? 0})</h3>
              <p className="text-xs text-muted">
                Click any row to open full submission details, signatures, payment receipt, and PDF.
              </p>
            </div>
            <div className="relative">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
              <Input
                value={globalFilter}
                onChange={(e) => setGlobalFilter(e.target.value)}
                placeholder="Search submissions..."
                aria-label="Search submissions"
                className="h-8 w-56 pl-8 text-xs"
                data-testid="results-v2-search"
              />
            </div>
          </div>

          {responsesQuery.isError ? (
            <LoadError compact onRetry={() => responsesQuery.refetch()} />
          ) : responsesQuery.isPending ? (
            <Skeleton className="h-44" />
          ) : rowsData.length === 0 ? (
            <EmptyState
              title="No submissions yet"
              body="Share your published form to start collecting responses, scores, and PDF receipts."
            />
          ) : (
            <div className={cn(tableStyles.wrap, "overflow-x-auto")}>
              <table className={tableStyles.table} data-testid="results-v2-table">
                <thead className={tableStyles.head}>
                  {table.getHeaderGroups().map((hg) => (
                    <tr key={hg.id}>
                      {hg.headers.map((header) => {
                        const canSort = header.column.getCanSort();
                        const sorted = header.column.getIsSorted();
                        return (
                          <th key={header.id} className={cn(tableStyles.th, "whitespace-nowrap")}>
                            {header.isPlaceholder ? null : canSort ? (
                              <button
                                type="button"
                                onClick={header.column.getToggleSortingHandler()}
                                className="inline-flex items-center gap-1 hover:text-fg"
                              >
                                <table.FlexRender header={header} />
                                <IconSort className={cn("h-3 w-3", sorted ? "text-brand" : "text-subtle")} />
                              </button>
                            ) : (
                              <table.FlexRender header={header} />
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  ))}
                </thead>
                <tbody className={tableStyles.body}>
                  {table.getRowModel().rows.map((row) => (
                    <tr
                      key={row.id}
                      onClick={() => setSelectedRow(row.original)}
                      className={cn(tableStyles.row, "cursor-pointer")}
                    >
                      {row.getAllCells().map((cell) => (
                        <td key={cell.id} className={tableStyles.td}>
                          <table.FlexRender cell={cell} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* TAB 3: PARTIALS */}
      {subTab === "partials" && (
        <Card className="p-4">
          <div className="mb-3">
            <h3 className="text-sm font-semibold">Partial submissions</h3>
            <p className="text-xs text-muted">
              Respondents who saved progress or passed a partial submit checkpoint before finishing.
            </p>
          </div>
          {partialsQuery.isPending ? (
            <Skeleton className="h-32" />
          ) : (partialsQuery.data?.partials ?? []).length === 0 ? (
            <EmptyState
              title="No partial submissions"
              body="Enable Save & resume or add a Partial checkpoint block to capture in-progress responses."
            />
          ) : (
            <div className="divide-y divide-line">
              {(partialsQuery.data?.partials ?? []).map((p) => (
                <div key={p.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral">{p.answered} answered</Badge>
                      <span className="text-muted">Updated {timeAgo(p.updatedAt)}</span>
                      <span className="text-subtle">Expires {new Date(p.expiresAt).toLocaleDateString()}</span>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {Object.entries(p.answers).slice(0, 5).map(([k, v]) => (
                        <span key={k} className="rounded bg-fill px-2 py-0.5 text-[11px] text-fg">
                          <span className="text-muted">{blockLabelMap.get(k) ?? k}:</span> {formatCellValue(v)}
                        </span>
                      ))}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-bad"
                    onClick={() => void handleDeletePartial(p.id)}
                  >
                    <IconTrash className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* TAB 4: TRASH */}
      {subTab === "trash" && (
        <Card className="p-4">
          <div className="mb-3">
            <h3 className="text-sm font-semibold">Trashed submissions</h3>
            <p className="text-xs text-muted">
              Deleted submissions stay recoverable for 90 days before permanent removal.
            </p>
          </div>
          {trashQuery.isPending ? (
            <Skeleton className="h-32" />
          ) : (trashQuery.data?.items ?? []).length === 0 ? (
            <EmptyState title="Trash is empty" body="Deleted submissions will appear here for 90 days." />
          ) : (
            <div className="divide-y divide-line">
              {(trashQuery.data?.items ?? []).map((item) => (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-fg">
                        Submitted {timeAgo(item.createdAt)}
                      </span>
                      <span className="text-subtle">Deleted {timeAgo(item.deletedAt)}</span>
                      {typeof item.score === "number" && <Badge tone="brand">Score {item.score}</Badge>}
                    </div>
                    <div className="truncate text-muted">
                      {Object.entries(item.answers)
                        .slice(0, 3)
                        .map(([k, v]) => `${blockLabelMap.get(k) ?? k}: ${formatCellValue(v)}`)
                        .join(" · ") || "No answer fields"}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={restoringId === item.id}
                    onClick={() => void handleRestoreSubmission(item.id)}
                    data-testid={`restore-response-${item.id}`}
                  >
                    <IconRefresh className="h-3.5 w-3.5" />
                    Restore
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Slide-Over Submission Detail Drawer */}
      {selectedRow && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-[1px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelectedRow(null);
          }}
        >
          <aside
            className="flex h-full w-full max-w-lg flex-col border-l border-line bg-surface shadow-2xl"
            aria-label="Submission details"
            data-testid="submission-detail-drawer"
          >
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <div>
                <h3 className="text-sm font-semibold text-fg">Submission details</h3>
                <p className="text-xs text-muted">
                  {new Date(selectedRow.createdAt).toLocaleString()}
                  {selectedRow.durationMs ? ` · ${formatDuration(selectedRow.durationMs)}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRow(null)}
                aria-label="Close submission details"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
              >
                <IconClose className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {/* Summary Chips */}
              <div className="flex flex-wrap gap-2">
                {typeof (selectedRow.score ?? selectedRow.variables?.score) === "number" && (
                  <Badge tone="brand">Score: {selectedRow.score ?? selectedRow.variables?.score}</Badge>
                )}
                {selectedRow.outcomeId && (
                  <Badge tone="neutral">
                    Outcome: {outcomeTitleMap.get(selectedRow.outcomeId) ?? selectedRow.outcomeId}
                  </Badge>
                )}
                {selectedRow.paymentStatus && (
                  <Badge tone={selectedRow.paymentStatus === "paid" || selectedRow.paymentStatus === "succeeded" ? "ok" : "warn"}>
                    Payment: {selectedRow.paymentStatus}
                  </Badge>
                )}
              </div>

              {/* Payment Receipt */}
              {selectedRow.paymentStatus && (
                <div className="rounded-xl border border-line bg-elevated/50 p-3 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-fg">
                    <IconCreditCard className="h-3.5 w-3.5 text-brand" />
                    <span>Payment receipt</span>
                  </div>
                  <div className="mt-1.5 space-y-0.5 text-muted">
                    <div>Status: {selectedRow.paymentStatus}</div>
                    {typeof selectedRow.paymentAmountCents === "number" && (
                      <div>
                        Amount: {(selectedRow.paymentCurrency || "AUD").toUpperCase()}{" "}
                        {(selectedRow.paymentAmountCents / 100).toFixed(2)}
                      </div>
                    )}
                    {selectedRow.paymentIntentId && (
                      <div className="font-mono text-[11px]">Intent: {selectedRow.paymentIntentId}</div>
                    )}
                  </div>
                </div>
              )}

              {/* Answers List */}
              <div className="space-y-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-subtle">Answers</div>
                {Object.entries(selectedRow.answers ?? {}).map(([fieldId, rawVal]) => {
                  const label = blockLabelMap.get(fieldId) ?? fieldId;
                  const isSignatureImg = typeof rawVal === "string" && rawVal.startsWith("data:image/");
                  return (
                    <div key={fieldId} className="rounded-xl border border-line/80 bg-elevated/25 p-3">
                      <div className="text-xs font-medium text-muted">{label}</div>
                      {isSignatureImg ? (
                        <img
                          src={rawVal}
                          alt={`Signature for ${label}`}
                          className="mt-2 max-h-28 rounded-lg border border-line bg-white p-1"
                        />
                      ) : (
                        <div className="mt-1 whitespace-pre-wrap break-words text-sm text-fg">
                          {formatCellValue(rawVal) || <span className="text-subtle">Empty</span>}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Attached Files if present */}
                {(responsesQuery.data?.files?.[selectedRow.id] ?? []).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
                      Uploaded files
                    </div>
                    {(responsesQuery.data?.files?.[selectedRow.id] ?? []).map((f) => (
                      <a
                        key={f.id}
                        href={`/api/forms/${encodeURIComponent(formId)}/uploads/${encodeURIComponent(f.id)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2 text-xs hover:bg-hover"
                      >
                        <span className="truncate font-medium text-fg">{f.name}</span>
                        <span className="shrink-0 text-subtle">{Math.max(1, Math.round(f.size / 1024))} KB</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>

              {/* Variables */}
              {selectedRow.variables && Object.keys(selectedRow.variables).length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-subtle">Variables</div>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(selectedRow.variables).map(([k, v]) => (
                      <code key={k} className="rounded-md bg-fill px-2 py-1 text-xs text-fg">
                        {k} = {v}
                      </code>
                    ))}
                  </div>
                </div>
              )}

              {/* UTM & Hidden Fields */}
              {((selectedRow.utm && Object.keys(selectedRow.utm).length > 0) ||
                (selectedRow.hidden && Object.keys(selectedRow.hidden).length > 0)) && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
                    UTM & hidden fields
                  </div>
                  <div className="rounded-xl border border-line bg-elevated/35 p-3 text-xs">
                    {Object.entries({ ...(selectedRow.hidden ?? {}), ...(selectedRow.utm ?? {}) }).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2 py-0.5">
                        <span className="font-mono text-muted">{k}</span>
                        <span className="truncate font-medium text-fg">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
              <Button
                size="sm"
                variant="ghost"
                className="text-bad"
                loading={deletingId === selectedRow.id}
                onClick={() => void handleTrashSubmission(selectedRow.id)}
              >
                <IconTrash className="h-3.5 w-3.5" />
                Move to Trash
              </Button>
              <a
                href={`/api/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(selectedRow.id)}/pdf`}
                download
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-xs font-medium text-brand-fg hover:bg-brand-press"
              >
                <IconFilePdf className="h-3.5 w-3.5" />
                Download PDF
              </a>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
