/**
 * Results & Analytics Panel for Forms Engine v2.
 * Uses @tanstack/react-table v9 for searchable, sortable submissions with variables/score,
 * payment status, per-row PDF download, top-level XLSX export, question drop-off & field
 * hesitation / validation error telemetry, and 1-click BYO-AI Cross-Form Insights.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
  IconDownload,
  IconFilePdf,
  IconSearch,
  IconSort,
  IconSparkle,
  IconTimer,
  IconWarning,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

interface SubmissionRow {
  id: string;
  answers: Record<string, unknown>;
  hidden?: Record<string, string>;
  score?: number | null;
  variables?: Record<string, number> | null;
  paymentStatus?: string | null;
  outcomeId?: string | null;
  createdAt: string;
}

interface ResponsesApiPayload {
  fields: Array<{ id: string; label: string; type: string }>;
  responses: SubmissionRow[];
  total: number;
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
  if (Array.isArray(v)) return v.map((x) => String(x)).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function FormResultsV2Panel({
  formId,
  definition,
}: {
  formId: string;
  definition: FormDefinitionV2;
}) {
  const [globalFilter, setGlobalFilter] = useState("");
  const [sorting, setSorting] = useState<SortingState>([{ id: "createdAt", desc: true }]);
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

  const answerColumns = useMemo(() => {
    const fromDef = definition.blocks
      .filter((b) => isInputBlock(b.type) && b.type !== "hidden")
      .map((b) => ({ id: b.id, label: b.label || b.id }));
    if (fromDef.length > 0) return fromDef.slice(0, 8);
    return (responsesQuery.data?.fields ?? []).slice(0, 8).map((f) => ({ id: f.id, label: f.label || f.id }));
  }, [definition.blocks, responsesQuery.data?.fields]);

  const columns = useMemo<ColumnDef<typeof resultsTableFeatures, SubmissionRow, unknown>[]>(() => {
    const cols: ColumnDef<typeof resultsTableFeatures, SubmissionRow, unknown>[] = [
      {
        id: "createdAt",
        accessorKey: "createdAt",
        header: "Submitted",
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs text-muted" title={new Date(row.original.createdAt).toLocaleString()}>
            {timeAgo(row.original.createdAt)}
          </span>
        ),
      },
      {
        id: "score",
        accessorFn: (r) => r.score ?? r.variables?.score ?? null,
        header: "Score & vars",
        cell: ({ row }) => {
          const score = row.original.score ?? row.original.variables?.score;
          const extras = Object.entries(row.original.variables ?? {}).filter(([k]) => k !== "score");
          return (
            <div className="flex flex-wrap items-center gap-1">
              {typeof score === "number" ? <Badge tone="brand">{score}</Badge> : <span className="text-xs text-subtle">-</span>}
              {extras.slice(0, 2).map(([k, v]) => (
                <code key={k} className="rounded bg-fill px-1 py-0.5 text-[10px]">
                  {k}:{v}
                </code>
              ))}
            </div>
          );
        },
      },
      {
        id: "paymentStatus",
        accessorFn: (r) => r.paymentStatus ?? "none",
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
      id: "pdf",
      header: "PDF",
      enableSorting: false,
      enableGlobalFilter: false,
      cell: ({ row }) => (
        <a
          href={`/api/forms/${encodeURIComponent(formId)}/v2/responses/${encodeURIComponent(row.original.id)}/pdf`}
          download
          className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-xs font-medium text-fg hover:bg-hover"
          data-testid={`download-pdf-${row.original.id}`}
        >
          <IconFilePdf className="h-3.5 w-3.5 text-brand-hover" />
          PDF
        </a>
      ),
    });

    return cols;
  }, [answerColumns, formId]);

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

  return (
    <div className="space-y-6" data-testid="results-v2-panel">
      {/* Funnel & Telemetry Stat Tiles */}
      {telemetryQuery.isPending ? (
        <div className="grid gap-3 sm:grid-cols-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : telemetry ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile
            label="Form views"
            value={telemetry.dropOff.views}
            hint={`${telemetry.dropOff.startRate}% started`}
            icon={<IconChart />}
            tone="brand"
          />
          <StatTile
            label="Starts"
            value={telemetry.dropOff.starts}
            hint={`${telemetry.dropOff.completions} completed`}
            icon={<IconChart />}
          />
          <StatTile
            label="Completion rate"
            value={`${telemetry.dropOff.completionRate}%`}
            hint={`${telemetry.submitCount} total submissions`}
            icon={<IconChart />}
            tone={telemetry.dropOff.completionRate >= 50 ? "ok" : "warn"}
          />
          <StatTile
            label="Avg completion time"
            value={formatDuration(telemetry.avgDurationMs)}
            hint="Measured on submitted forms"
            icon={<IconTimer />}
          />
        </div>
      ) : null}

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

      {/* Submissions Table (@tanstack/react-table v9) */}
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Submissions ({responsesQuery.data?.total ?? 0})</h3>
            <p className="text-xs text-muted">Search, sort, and export individual PDFs or a full XLSX workbook.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
              <Input
                value={globalFilter}
                onChange={(e) => setGlobalFilter(e.target.value)}
                placeholder="Search submissions..."
                aria-label="Search submissions"
                className="h-8 w-52 pl-8 text-xs"
                data-testid="results-v2-search"
              />
            </div>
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
          <div className={tableStyles.wrap}>
            <table className={tableStyles.table} data-testid="results-v2-table">
              <thead className={tableStyles.head}>
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    {hg.headers.map((header) => {
                      const canSort = header.column.getCanSort();
                      const sorted = header.column.getIsSorted();
                      return (
                        <th key={header.id} className={tableStyles.th}>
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
                  <tr key={row.id} className={tableStyles.row}>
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

      {/* Question Drop-Off, Hesitation & Validation Errors */}
      <Card className="p-4" data-testid="telemetry-breakdown">
        <div className="mb-3 flex items-center gap-2">
          <IconWarning className="h-4 w-4 text-warn" />
          <h3 className="text-sm font-semibold">Question drop-off, hesitation & validation errors</h3>
        </div>
        {fieldMetrics.length === 0 ? (
          <p className="text-xs text-muted">
            No field telemetry recorded yet. As respondents interact with your published form, per-field hesitation and validation friction appear here.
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
    </div>
  );
}
