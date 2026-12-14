import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  directionsLinks,
  orderStops,
  routeLinks,
  shortAddress,
} from "@/shared/maps-r115";
import { api } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { useMe } from "@/web/lib/queries";
import { LoadError } from "@/web/components/load-error-t1g";
import { Button } from "@/web/components/ui/button";
import { Select } from "@/web/components/ui/input";
import {
  Badge,
  Card,
  EmptyState,
  PageHeader,
  Skeleton,
} from "@/web/components/ui/misc";
import {
  IconActivity,
  IconAlertCircle,
  IconBell,
  IconChart,
  IconCheckCircle,
  IconClock,
  IconDownload,
  IconExternalLink,
  IconMapPin,
  IconPhone,
  IconRefresh,
  IconTarget,
  IconTrendingUp,
  IconUserCheck,
} from "@/web/components/ui/icon";

type VisibilityMode = "workspace" | "own_and_subteam";
type DateRangeOption = "7" | "30" | "90" | "all";

interface UncontactedBreach {
  contactId: string;
  name: string;
  phone: string | null;
  email: string | null;
  leadSource: string | null;
  ownerUserId: string | null;
  ownerName: string | null;
  assignedAt: string;
  waitingMs: number;
}

interface OverviewResponse {
  visibility: VisibilityMode;
  restricted: boolean;
  totalAssignedLeads: number;
  contactedLeads: number;
  uncontactedLeads: number;
  activatedReps: number;
  medianSpeedToLeadMs: number | null;
  averageSpeedToLeadMs: number | null;
  slaUnder5mPct: number;
  slaUnder15mPct: number;
  slaUnder1hPct: number;
  uncontactedBreaches: UncontactedBreach[];
  sources: string[];
}

interface FunnelSourceRow {
  source: string;
  leadsAssigned: number;
  leadsContacted: number;
  contentViewed: number;
  meetingsBooked: number;
  dealsWonCount: number;
  dealsWonValueCents: number;
}

interface FunnelResponse {
  visibility: VisibilityMode;
  restricted: boolean;
  formViews: number;
  formSubmissions: number;
  leadsAssigned: number;
  leadsContacted: number;
  contentViewed: number;
  meetingsBooked: number;
  dealsWonCount: number;
  dealsWonValueCents: number;
  bySource: FunnelSourceRow[];
}

interface RepLeaderboardRow {
  userId: string;
  name: string;
  email: string;
  subteamId: string | null;
  assignedCount: number;
  contactedCount: number;
  uncontactedCount: number;
  medianSpeedToLeadMs: number | null;
  slaUnder15mPct: number;
  activitiesCount: number;
}

interface TerritoryPin {
  contactId: string;
  name: string;
  phone: string | null;
  leadState: string;
  uncontacted: boolean;
  address: string;
  lat: number | null;
  lon: number | null;
}

interface DigestPreviewResponse {
  timezone: string;
  hour: number;
  minute: number;
  nextRunAt: string;
  summary: {
    totalAssignedLeads: number;
    contactedLeads: number;
    uncontactedLeads: number;
    breachCount: number;
    dealsWonCount: number;
    dealsWonValueCents: number;
  };
}

const CHART_AXIS = {
  stroke: "var(--color-subtle)",
  fontSize: 11,
  tickLine: false,
  axisLine: false,
} as const;

const CHART_TOOLTIP = {
  contentStyle: {
    background: "var(--color-elevated)",
    border: "1px solid var(--color-line)",
    borderRadius: 10,
    fontSize: 12,
    color: "var(--color-fg)",
    boxShadow: "var(--shadow-pop)",
  },
  labelStyle: { color: "var(--color-fg)" },
  itemStyle: { color: "var(--color-fg)" },
  cursor: { fill: "var(--color-fill)" },
} as const;

const FUNNEL_COLORS = [
  "#64748b",
  "#475569",
  "#2563eb",
  "#0284c7",
  "#0d9488",
  "#d97706",
  "#16a34a",
];

const STANDARD_SOURCES = [
  "multies_form",
  "meta_lead_ads",
  "google_ads",
  "tiktok_leads",
  "whatsapp_inbound",
  "manual",
];

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "No replies yet";
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (totalMin < 60) return remSec > 0 ? `${totalMin}m ${remSec}s` : `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (hours < 24) return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

function formatAudCents(cents: number): string {
  return (cents / 100).toLocaleString("en-AU", {
    style: "currency",
    currency: "AUD",
    maximumFractionDigits: 0,
  });
}

function formatSourceLabel(src: string): string {
  return src.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function slaToneClass(pct: number): string {
  if (pct >= 80) return "text-ok";
  if (pct >= 50) return "text-warn";
  return "text-bad";
}

function KpiCard({
  icon,
  label,
  value,
  hint,
  toneClass,
  testId,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
  toneClass?: string;
  testId?: string;
}) {
  return (
    <Card className="p-4" data-testid={testId}>
      <div className="flex items-center gap-2 text-[12.5px] text-muted">
        {icon}
        <span>{label}</span>
      </div>
      <div className={cn("mt-1.5 text-2xl font-semibold tabular-nums", toneClass)}>
        {value}
      </div>
      {hint && <div className="mt-0.5 text-[12px] text-subtle">{hint}</div>}
    </Card>
  );
}

export function TeamDashboardPage() {
  const me = useMe();
  const role = me.data?.organization?.role ?? "member";
  const isAdmin = role === "owner" || role === "admin";

  const [days, setDays] = useState<DateRangeOption>("30");
  const [visibility, setVisibility] = useState<VisibilityMode>(
    isAdmin ? "workspace" : "own_and_subteam",
  );
  const [source, setSource] = useState<string>("all");

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    params.set("days", days);
    params.set("visibility", visibility);
    if (source !== "all") params.set("source", source);
    return params.toString();
  }, [days, visibility, source]);

  const overviewQuery = useQuery({
    queryKey: ["crm-analytics-overview", queryString],
    queryFn: () => api.get<OverviewResponse>(`/crm/analytics/overview?${queryString}`),
    placeholderData: (prev) => prev,
  });

  const funnelQuery = useQuery({
    queryKey: ["crm-analytics-funnel", queryString],
    queryFn: () => api.get<FunnelResponse>(`/crm/analytics/funnel?${queryString}`),
    placeholderData: (prev) => prev,
  });

  const repsQuery = useQuery({
    queryKey: ["crm-analytics-reps", queryString],
    queryFn: () =>
      api.get<{ reps: RepLeaderboardRow[] }>(`/crm/analytics/reps?${queryString}`),
    placeholderData: (prev) => prev,
  });

  const territoryQuery = useQuery({
    queryKey: ["crm-analytics-territory", queryString],
    queryFn: () =>
      api.get<{ pins: TerritoryPin[] }>(`/crm/analytics/territory?${queryString}`),
    placeholderData: (prev) => prev,
  });

  const digestQuery = useQuery({
    queryKey: ["crm-analytics-digest", queryString],
    queryFn: () =>
      api.get<DigestPreviewResponse>(`/crm/analytics/digest-preview?${queryString}`),
    staleTime: 60_000,
  });

  const overview = overviewQuery.data;
  const funnel = funnelQuery.data;
  const reps = repsQuery.data?.reps ?? [];
  const pins = useMemo(
    () => territoryQuery.data?.pins ?? [],
    [territoryQuery.data?.pins],
  );

  const sourceOptions = useMemo(() => {
    const set = new Set<string>(STANDARD_SOURCES);
    for (const s of overview?.sources ?? []) set.add(s);
    for (const row of funnel?.bySource ?? []) set.add(row.source);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [overview?.sources, funnel?.bySource]);

  const funnelChartData = useMemo(() => {
    if (!funnel) return [];
    return [
      { stage: "Form Views", count: funnel.formViews },
      { stage: "Submissions", count: funnel.formSubmissions },
      { stage: "Assigned", count: funnel.leadsAssigned },
      { stage: "Contacted", count: funnel.leadsContacted },
      { stage: "Content Viewed", count: funnel.contentViewed },
      { stage: "Meetings", count: funnel.meetingsBooked },
      { stage: "Deals Won", count: funnel.dealsWonCount },
    ];
  }, [funnel]);

  const orderedPins = useMemo(() => orderStops(pins), [pins]);
  const territoryLegs = useMemo(() => routeLinks(orderedPins), [orderedPins]);

  const exportHref = `/api/crm/analytics/export.xlsx?${queryString}`;
  const isInitialLoading =
    overviewQuery.isPending && !overview && funnelQuery.isPending && !funnel;

  const refreshAll = () => {
    void overviewQuery.refetch();
    void funnelQuery.refetch();
    void repsQuery.refetch();
    void territoryQuery.refetch();
    void digestQuery.refetch();
  };

  return (
    <div className="space-y-6" data-testid="crm-team-dashboard">
      <PageHeader
        title="Revenue Command Center"
        description="Speed-to-lead SLAs, source-to-revenue funnel, rep leaderboard, and field territory routes."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={exportHref}
              download
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-[13px] font-medium text-fg transition-colors hover:bg-hover"
              data-testid="export-xlsx-link"
            >
              <IconDownload className="h-4 w-4" aria-hidden />
              <span>Export XLSX</span>
            </a>
            <Button
              variant="outline"
              size="sm"
              onClick={refreshAll}
              data-testid="dashboard-refresh"
            >
              <IconRefresh className="h-4 w-4" aria-hidden />
              <span>Refresh</span>
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2" data-testid="dashboard-filters">
        <Select
          aria-label="Date range"
          value={days}
          onChange={(e) => setDays(e.target.value as DateRangeOption)}
          className="h-9 !w-auto min-w-[140px] text-[13px]"
          data-testid="filter-range"
        >
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
          <option value="all">All time</option>
        </Select>
        <Select
          aria-label="Team visibility"
          value={visibility}
          onChange={(e) => setVisibility(e.target.value as VisibilityMode)}
          className="h-9 !w-auto min-w-[160px] text-[13px]"
          data-testid="filter-visibility"
        >
          <option value="workspace">All workspace</option>
          <option value="own_and_subteam">My leads and subteam</option>
        </Select>
        <Select
          aria-label="Lead source"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          className="h-9 !w-auto min-w-[140px] text-[13px]"
          data-testid="filter-source"
        >
          <option value="all">All sources</option>
          {sourceOptions.map((src) => (
            <option key={src} value={src}>
              {formatSourceLabel(src)}
            </option>
          ))}
        </Select>
      </div>

      {overviewQuery.isError && !overview ? (
        <Card className="p-6">
          <LoadError onRetry={refreshAll} />
        </Card>
      ) : isInitialLoading ? (
        <div className="space-y-4" aria-busy="true">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-24 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : (
        <>
          {/* Scope notice and next daily digest strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-fill/40 px-4 py-2.5 text-[12.5px] text-muted">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={overview?.restricted ? "brand" : "neutral"}>
                {overview?.restricted ? "Scoped to your leads and subteam" : "Workspace scope"}
              </Badge>
              <span>
                {overview?.contactedLeads ?? 0} contacted of {overview?.totalAssignedLeads ?? 0}{" "}
                assigned leads ({overview?.uncontactedLeads ?? 0} awaiting first reply)
              </span>
            </div>
            {digestQuery.data && (
              <div className="flex items-center gap-1.5 text-[12px] text-subtle">
                <IconBell className="h-3.5 w-3.5" aria-hidden />
                <span>
                  Next daily digest:{" "}
                  {new Date(digestQuery.data.nextRunAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}{" "}
                  ({digestQuery.data.timezone})
                </span>
              </div>
            )}
          </div>

          {/* Speed-to-Lead KPI Row */}
          <section aria-labelledby="kpi-heading">
            <h2
              id="kpi-heading"
              className="mb-2 px-1 text-[12px] font-medium uppercase tracking-[0.04em] text-subtle"
            >
              Speed to Lead
            </h2>
            <div
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6"
              data-testid="speed-to-lead-kpis"
            >
              <KpiCard
                icon={<IconClock className="h-4 w-4" aria-hidden />}
                label="Median Speed"
                value={formatDurationMs(overview?.medianSpeedToLeadMs ?? null)}
                hint="Contacted leads only"
                testId="kpi-median-speed"
              />
              <KpiCard
                icon={<IconActivity className="h-4 w-4" aria-hidden />}
                label="Average Speed"
                value={formatDurationMs(overview?.averageSpeedToLeadMs ?? null)}
                hint="Excludes uncontacted"
                testId="kpi-avg-speed"
              />
              <KpiCard
                icon={<IconTarget className="h-4 w-4" aria-hidden />}
                label="SLA Under 5m"
                value={`${overview?.slaUnder5mPct ?? 0}%`}
                toneClass={slaToneClass(overview?.slaUnder5mPct ?? 0)}
                hint="First reply <= 5 min"
                testId="kpi-sla-5m"
              />
              <KpiCard
                icon={<IconCheckCircle className="h-4 w-4" aria-hidden />}
                label="SLA Under 15m"
                value={`${overview?.slaUnder15mPct ?? 0}%`}
                toneClass={slaToneClass(overview?.slaUnder15mPct ?? 0)}
                hint="First reply <= 15 min"
                testId="kpi-sla-15m"
              />
              <KpiCard
                icon={<IconTrendingUp className="h-4 w-4" aria-hidden />}
                label="SLA Under 1h"
                value={`${overview?.slaUnder1hPct ?? 0}%`}
                toneClass={slaToneClass(overview?.slaUnder1hPct ?? 0)}
                hint="First reply <= 60 min"
                testId="kpi-sla-1h"
              />
              <KpiCard
                icon={<IconUserCheck className="h-4 w-4" aria-hidden />}
                label="Activated Reps"
                value={String(overview?.activatedReps ?? 0)}
                hint={`${overview?.uncontactedLeads ?? 0} leads uncontacted`}
                testId="kpi-activated-reps"
              />
            </div>
          </section>

          {/* Funnel Chart + Uncontacted Breaches */}
          <div className="grid gap-4 lg:grid-cols-12">
            <Card className="p-4 lg:col-span-7" data-testid="source-revenue-funnel">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[14px] font-semibold">Source-to-Revenue Funnel</h2>
                  <p className="text-[12px] text-muted">
                    End-to-end conversion from form views through won deals.
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-[11.5px] text-subtle">Deals Won Value</div>
                  <div className="text-[16px] font-semibold tabular-nums text-ok">
                    {formatAudCents(funnel?.dealsWonValueCents ?? 0)}
                  </div>
                </div>
              </div>

              <div className="h-64" data-testid="funnel-bar-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={funnelChartData}
                    margin={{ top: 8, right: 8, left: -16, bottom: 4 }}
                  >
                    <CartesianGrid vertical={false} stroke="var(--color-line)" />
                    <XAxis dataKey="stage" {...CHART_AXIS} interval={0} />
                    <YAxis {...CHART_AXIS} allowDecimals={false} />
                    <Tooltip {...CHART_TOOLTIP} />
                    <Bar dataKey="count" name="Count" radius={[5, 5, 0, 0]}>
                      {funnelChartData.map((entry, idx) => (
                        <Cell
                          key={entry.stage}
                          fill={FUNNEL_COLORS[idx % FUNNEL_COLORS.length]}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {(funnel?.bySource.length ?? 0) > 0 && (
                <div className="mt-4 overflow-x-auto border-t border-line pt-3">
                  <table className="w-full text-left text-[12.5px]">
                    <thead>
                      <tr className="border-b border-line text-[11.5px] text-subtle">
                        <th className="py-1.5 pr-3 font-medium">Source</th>
                        <th className="py-1.5 px-2 text-right font-medium">Assigned</th>
                        <th className="py-1.5 px-2 text-right font-medium">Contacted</th>
                        <th className="py-1.5 px-2 text-right font-medium">Viewed</th>
                        <th className="py-1.5 px-2 text-right font-medium">Meetings</th>
                        <th className="py-1.5 pl-2 text-right font-medium">Won</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {funnel?.bySource.map((row) => (
                        <tr key={row.source}>
                          <td className="py-2 pr-3 font-medium">
                            {formatSourceLabel(row.source)}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">
                            {row.leadsAssigned}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">
                            {row.leadsContacted}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">
                            {row.contentViewed}
                          </td>
                          <td className="py-2 px-2 text-right tabular-nums">
                            {row.meetingsBooked}
                          </td>
                          <td className="py-2 pl-2 text-right tabular-nums">
                            {row.dealsWonCount} ({formatAudCents(row.dealsWonValueCents)})
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            {/* Uncontacted Breach List */}
            <Card className="flex flex-col p-4 lg:col-span-5" data-testid="uncontacted-breaches">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <IconAlertCircle className="h-4 w-4 text-bad" aria-hidden />
                  <h2 className="text-[14px] font-semibold">Uncontacted Breaches</h2>
                </div>
                <Badge tone={(overview?.uncontactedBreaches.length ?? 0) > 0 ? "bad" : "ok"}>
                  {overview?.uncontactedBreaches.length ?? 0} past 15m
                </Badge>
              </div>
              <p className="mb-3 text-[12px] text-muted">
                Assigned leads waiting longer than 15 minutes for first outreach, oldest first.
              </p>

              {!(overview?.uncontactedBreaches.length ?? 0) ? (
                <EmptyState
                  icon={<IconCheckCircle />}
                  title="No SLA breaches"
                  body="Every lead assigned more than 15 minutes ago has received outreach."
                  className="py-8"
                />
              ) : (
                <ul className="divide-y divide-line">
                  {overview?.uncontactedBreaches.map((breach) => (
                    <li
                      key={breach.contactId}
                      className="flex items-start justify-between gap-3 py-2.5 text-[13px]"
                    >
                      <div className="min-w-0 flex-1">
                        <Link
                          to={`/app/work/leads?contact=${encodeURIComponent(breach.contactId)}`}
                          className="block truncate font-medium text-fg hover:underline"
                        >
                          {breach.name}
                        </Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                          {breach.phone && (
                            <a
                              href={`tel:${breach.phone}`}
                              className="inline-flex items-center gap-1 hover:text-fg"
                            >
                              <IconPhone className="h-3 w-3" aria-hidden />
                              <span>{breach.phone}</span>
                            </a>
                          )}
                          {breach.leadSource && (
                            <span>{formatSourceLabel(breach.leadSource)}</span>
                          )}
                          {breach.ownerName && <span>Rep: {breach.ownerName}</span>}
                        </div>
                      </div>
                      <Badge tone="bad" className="shrink-0 tabular-nums">
                        {formatDurationMs(breach.waitingMs)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          {/* Rep Leaderboard */}
          <Card className="p-4" data-testid="rep-leaderboard">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <IconChart className="h-4 w-4 text-muted" aria-hidden />
                <h2 className="text-[14px] font-semibold">Rep Leaderboard</h2>
              </div>
              <span className="text-[12px] text-subtle">
                Median speed excludes uncontacted leads
              </span>
            </div>

            {!reps.length ? (
              <EmptyState
                icon={<IconUserCheck />}
                title="No assigned reps yet"
                body="Assign leads to teammates to compare speed-to-lead, SLA attainment, and activity volume."
                className="py-8"
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-line text-[12px] text-subtle">
                      <th className="py-2 pr-4 font-medium">Rep</th>
                      <th className="py-2 px-3 text-right font-medium">Assigned</th>
                      <th className="py-2 px-3 text-right font-medium">Contacted</th>
                      <th className="py-2 px-3 text-right font-medium">Median Speed</th>
                      <th className="py-2 px-3 text-right font-medium">SLA &lt; 15m</th>
                      <th className="py-2 pl-3 text-right font-medium">Activities</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {reps.map((rep) => (
                      <tr key={rep.userId}>
                        <td className="py-2.5 pr-4">
                          <div className="font-medium text-fg">{rep.name}</div>
                          {rep.email && (
                            <div className="text-[11.5px] text-subtle">{rep.email}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {rep.assignedCount}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {rep.contactedCount}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums">
                          {formatDurationMs(rep.medianSpeedToLeadMs)}
                        </td>
                        <td
                          className={cn(
                            "py-2.5 px-3 text-right font-medium tabular-nums",
                            slaToneClass(rep.slaUnder15mPct),
                          )}
                        >
                          {rep.slaUnder15mPct}%
                        </td>
                        <td className="py-2.5 pl-3 text-right tabular-nums">
                          {rep.activitiesCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* Field Sales Territory Map Pins */}
          <Card className="p-4" data-testid="territory-map-pins">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <IconMapPin className="h-4 w-4 text-brand" aria-hidden />
                  <h2 className="text-[14px] font-semibold">Field Sales Territory Map</h2>
                </div>
                <p className="mt-0.5 text-[12px] text-muted">
                  Contacts with saved addresses ready for door-knocking or field visits.
                </p>
              </div>
              {territoryLegs.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={territoryLegs[0].google}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[12.5px] font-medium text-fg hover:bg-hover"
                    data-testid="territory-route-google"
                  >
                    <IconExternalLink className="h-3.5 w-3.5" aria-hidden />
                    <span>Google Maps Route ({territoryLegs[0].stops} stops)</span>
                  </a>
                  <a
                    href={territoryLegs[0].apple}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[12.5px] font-medium text-fg hover:bg-hover"
                    data-testid="territory-route-apple"
                  >
                    <IconExternalLink className="h-3.5 w-3.5" aria-hidden />
                    <span>Apple Maps Route</span>
                  </a>
                </div>
              )}
            </div>

            {!orderedPins.length ? (
              <EmptyState
                icon={<IconMapPin />}
                title="No territory pins yet"
                body="Save street addresses on contacts to build driving routes and prioritize uncontacted stops."
                className="py-8"
              />
            ) : (
              <ul className="divide-y divide-line">
                {orderedPins.map((pin) => {
                  const links = directionsLinks({
                    address: pin.address,
                    lat: pin.lat,
                    lon: pin.lon,
                  });
                  return (
                    <li
                      key={pin.contactId}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 text-[13px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to={`/app/work/leads?contact=${encodeURIComponent(pin.contactId)}`}
                            className="font-medium text-fg hover:underline"
                          >
                            {pin.name}
                          </Link>
                          <Badge tone={pin.uncontacted ? "warn" : "ok"}>
                            {pin.uncontacted ? "Uncontacted" : "Contacted"}
                          </Badge>
                          <Badge tone="neutral">{pin.leadState}</Badge>
                        </div>
                        <p className="mt-0.5 text-[12.5px] text-muted">
                          {shortAddress(pin.address)}
                        </p>
                        {pin.phone && (
                          <p className="mt-0.5 text-[12px] text-subtle">{pin.phone}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <a
                          href={links.google}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-line px-2.5 text-[12px] font-medium text-fg hover:bg-hover"
                        >
                          <span>Google Maps</span>
                          <IconExternalLink className="h-3 w-3" aria-hidden />
                        </a>
                        <a
                          href={links.apple}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-8 items-center gap-1 rounded-md border border-line px-2.5 text-[12px] font-medium text-fg hover:bg-hover"
                        >
                          <span>Apple Maps</span>
                          <IconExternalLink className="h-3 w-3" aria-hidden />
                        </a>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
