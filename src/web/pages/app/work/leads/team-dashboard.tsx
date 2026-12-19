import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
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
import { useMe, useTeam } from "@/web/lib/queries";
import { showError } from "@/web/lib/show-error";
import { fullDate, timeAgo } from "@/web/lib/format";
import { LoadError } from "@/web/components/load-error-t1g";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select } from "@/web/components/ui/input";
import {
  Badge,
  Card,
  EmptyState,
  PageHeader,
  Skeleton,
  Switch,
  tableStyles,
} from "@/web/components/ui/misc";
import { QuietMetricStrip } from "@/web/components/ui/studio-primitives";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import {
  IconActivity,
  IconAlertCircle,
  IconBell,
  IconChart,
  IconCheck,
  IconCheckCircle,
  IconDownload,
  IconExternalLink,
  IconMapPin,
  IconPhone,
  IconPlus,
  IconRefresh,
  IconSliders,
  IconSparkle,
  IconTrash,
  IconUserCheck,
} from "@/web/components/ui/icon";
import { humanLeadSource, humanTimelineKind, humanizeTimelineText } from "./lead-format";

type DashboardTab = "overview" | "rules" | "activity";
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

interface AssignmentRuleRow {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  conditionsJson: string;
  strategy: "round_robin" | "weighted" | "specific";
  memberIdsJson: string;
  escalationMinutes: number | null;
  escalationUserId: string | null;
}

interface LeadStageRow {
  id: string;
  key: string;
  label: string;
  color: string;
  position: number;
  isDefault: boolean;
}

interface DutyMemberRow {
  orgId: string;
  userId: string;
  onDuty: boolean;
  subteamId: string | null;
  timezone: string;
  workingHoursJson: string | null;
}

interface OrgActivityEventRow {
  id: string;
  contactId: string;
  contactName: string;
  contactPhone: string | null;
  contactEmail: string | null;
  kind: string;
  title: string;
  summary: string;
  actorId: string | null;
  actorName: string | null;
  occurredAt: string;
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

// Calm monochromatic-to-brand progression
const FUNNEL_COLORS = [
  "#94a3b8",
  "#64748b",
  "#3b82f6",
  "#2563eb",
  "#1d4ed8",
  "#0f766e",
  "#15803d",
];

const STANDARD_SOURCES = [
  "multies_form",
  "website_form",
  "meta_lead_ads",
  "google_ads",
  "tiktok_leads",
  "whatsapp_inbound",
  "manual",
];

const ACTIVITY_FILTER_GROUPS = [
  { id: "", label: "All Activity" },
  { id: "lead.received,lead.ingested", label: "Leads Captured" },
  {
    id: "outreach.sent,outreach.call_logged,activity_whatsapp,activity_call,activity_email",
    label: "Messages & Calls",
  },
  { id: "activity_note,activity_meeting", label: "Notes & Meetings" },
  { id: "lead.content_viewed,tracked.viewed", label: "Content Views" },
  { id: "lead.status_changed,follow_up_set,lead.reassigned", label: "Stages & Follow-Ups" },
] as const;

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "No replies";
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
  const sign = cents < 0 ? "-" : "";
  const formatted = Math.round(Math.abs(cents) / 100).toLocaleString("en-AU");
  return `${sign}A$${formatted}`;
}

function slaToneClass(pct: number): string {
  if (pct >= 80) return "text-ok";
  if (pct >= 50) return "text-warn";
  return "text-bad";
}

function slaStatTone(pct: number): "ok" | "warn" | "bad" {
  if (pct >= 80) return "ok";
  if (pct >= 50) return "warn";
  return "bad";
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function TeamDashboardPage() {
  const qc = useQueryClient();
  const me = useMe();
  const teamQuery = useTeam();
  const role = me.data?.organization?.role ?? "member";
  const isAdmin = role === "owner" || role === "admin";

  const [tab, setTab] = useState<DashboardTab>("overview");
  const [days, setDays] = useState<DateRangeOption>("30");
  const [visibility, setVisibility] = useState<VisibilityMode>(
    isAdmin ? "workspace" : "own_and_subteam",
  );
  const [source, setSource] = useState<string>("all");

  // Assignment Rule creation state
  const [ruleName, setRuleName] = useState("");
  const [ruleStrategy, setRuleStrategy] = useState<"round_robin" | "weighted" | "specific">(
    "round_robin",
  );
  const [ruleSourceFilter, setRuleSourceFilter] = useState("");
  const [ruleMemberIds, setRuleMemberIds] = useState<string[]>([]);
  const [ruleEscalationMin, setRuleEscalationMin] = useState("15");

  // Lead Stage creation state
  const [stageLabel, setStageLabel] = useState("");
  const [stageColor, setStageColor] = useState("#2563eb");

  // Activity Timeline filter state
  const [activityKindFilter, setActivityKindFilter] = useState("");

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

  const rulesQuery = useQuery({
    queryKey: ["crm-assignment-rules"],
    queryFn: async () =>
      (await api.get<{ rules: AssignmentRuleRow[] }>("/crm/leads/rules")).rules,
    enabled: tab === "rules",
  });

  const stagesQuery = useQuery({
    queryKey: ["crm-lead-stages"],
    queryFn: async () =>
      (await api.get<{ stages: LeadStageRow[] }>("/crm/leads/stages")).stages,
    enabled: tab === "rules",
  });

  const dutyQuery = useQuery({
    queryKey: ["crm-leads-duty"],
    queryFn: () => api.get<{ members: DutyMemberRow[] }>("/crm/leads/duty"),
    select: (data) => data.members,
    enabled: tab === "rules",
  });

  const activityQuery = useQuery({
    queryKey: ["crm-org-activity", activityKindFilter],
    queryFn: async () => {
      const qs = new URLSearchParams({ limit: "150" });
      if (activityKindFilter) qs.set("kind", activityKindFilter);
      return (
        await api.get<{ events: OrgActivityEventRow[] }>(`/crm/leads/activity?${qs.toString()}`)
      ).events;
    },
    enabled: tab === "activity",
  });

  const createRuleMutation = useMutation({
    mutationFn: () =>
      api.post("/crm/leads/rules", {
        name: ruleName.trim(),
        strategy: ruleStrategy,
        conditions: ruleSourceFilter ? { source: ruleSourceFilter } : {},
        memberIds: ruleMemberIds,
        escalationMinutes: Number(ruleEscalationMin) > 0 ? Number(ruleEscalationMin) : null,
      }),
    onSuccess: () => {
      toast.success("Assignment rule created.");
      setRuleName("");
      setRuleSourceFilter("");
      setRuleMemberIds([]);
      void qc.invalidateQueries({ queryKey: ["crm-assignment-rules"] });
    },
    onError: (err) => showError(err as Error),
  });

  const deleteRuleMutation = useMutation({
    mutationFn: (id: string) => api.del(`/crm/leads/rules/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success("Assignment rule deleted.");
      void qc.invalidateQueries({ queryKey: ["crm-assignment-rules"] });
    },
    onError: (err) => showError(err as Error),
  });

  const upsertStageMutation = useMutation({
    mutationFn: () => {
      const key = stageLabel
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      return api.put("/crm/leads/stages", {
        key: key || `stage_${Date.now()}`,
        label: stageLabel.trim(),
        color: stageColor,
        position: (stagesQuery.data?.length ?? 0) + 1,
      });
    },
    onSuccess: () => {
      toast.success("Lead stage saved.");
      setStageLabel("");
      void qc.invalidateQueries({ queryKey: ["crm-lead-stages"] });
    },
    onError: (err) => showError(err as Error),
  });

  const deleteStageMutation = useMutation({
    mutationFn: (id: string) => api.del(`/crm/leads/stages/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success("Lead stage deleted.");
      void qc.invalidateQueries({ queryKey: ["crm-lead-stages"] });
    },
    onError: (err) => showError(err as Error),
  });

  const updateMemberDutyMutation = useMutation({
    mutationFn: (vars: {
      userId: string;
      onDuty: boolean;
      timezone: string;
      startHour?: number;
      endHour?: number;
    }) =>
      api.put("/crm/leads/duty", {
        userId: vars.userId,
        onDuty: vars.onDuty,
        timezone: vars.timezone,
        workingHours:
          vars.startHour !== undefined && vars.endHour !== undefined
            ? { days: [1, 2, 3, 4, 5], startHour: vars.startHour, endHour: vars.endHour }
            : undefined,
      }),
    onSuccess: () => {
      toast.success("Member duty schedule updated.");
      void qc.invalidateQueries({ queryKey: ["crm-leads-duty"] });
    },
    onError: (err) => showError(err as Error),
  });

  const overview = overviewQuery.data;
  const funnel = funnelQuery.data;
  const reps = repsQuery.data?.reps ?? [];
  const pins = useMemo(() => territoryQuery.data?.pins ?? [], [territoryQuery.data?.pins]);
  const humanMembers = useMemo(
    () => (teamQuery.data?.members ?? []).filter((m) => m.kind === "human"),
    [teamQuery.data?.members],
  );
  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of humanMembers) map.set(m.userId, m.name || m.email || m.userId);
    return map;
  }, [humanMembers]);
  const dutyByUserId = useMemo(() => {
    const map = new Map<string, DutyMemberRow>();
    for (const row of dutyQuery.data ?? []) map.set(row.userId, row);
    return map;
  }, [dutyQuery.data]);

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
      { stage: "Viewed", count: funnel.contentViewed },
      { stage: "Meetings", count: funnel.meetingsBooked },
      { stage: "Won", count: funnel.dealsWonCount },
    ];
  }, [funnel]);

  const orderedPins = useMemo(() => orderStops(pins), [pins]);
  const territoryLegs = useMemo(() => routeLinks(orderedPins), [orderedPins]);

  const exportHref = `/api/crm/analytics/export.xlsx?${queryString}`;
  const activityExportHref = `/api/crm/leads/activity.csv${
    activityKindFilter ? `?kind=${encodeURIComponent(activityKindFilter)}` : ""
  }`;
  const isInitialLoading =
    overviewQuery.isPending && !overview && funnelQuery.isPending && !funnel;

  const refreshAll = () => {
    void overviewQuery.refetch();
    void funnelQuery.refetch();
    void repsQuery.refetch();
    void territoryQuery.refetch();
    void digestQuery.refetch();
    if (tab === "activity") void activityQuery.refetch();
  };

  return (
    <div className="space-y-6" data-testid="crm-team-dashboard">
      <PageHeader
        title="Revenue KPI"
        description="Speed-to-lead SLAs, source-to-revenue funnel, routing rules, and team activity."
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
              variant="secondary"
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

      {/* 3 Clean Top-Level Tabs */}
      <ScrollRow
        role="tablist"
        aria-label="Revenue KPI sections"
        activeKey={tab}
        outerClassName="w-full sm:w-auto"
        className="flex rounded-lg bg-fill p-0.5 [&>*]:shrink-0 [&>*]:whitespace-nowrap"
      >
        {(
          [
            { id: "overview", label: "Overview & Funnel" },
            { id: "rules", label: "Assignment Rules & Stages" },
            { id: "activity", label: "Activity Timeline" },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              "rounded-md px-3.5 py-1.5 text-[13px] transition-colors max-sm:min-h-11",
              tab === item.id
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid={`team-tab-${item.id}`}
          >
            {item.label}
          </button>
        ))}
      </ScrollRow>

      {/* TAB 1: Overview & Funnel */}
      {tab === "overview" && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2" data-testid="dashboard-filters">
              <Select
                aria-label="Date range"
                value={days}
                onChange={(e) => setDays(e.target.value as DateRangeOption)}
                className="h-9 !w-auto min-w-[136px] !rounded-full !border-line-strong !bg-surface px-3.5 text-xs shadow-xs"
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
                className="h-9 !w-auto min-w-[156px] !rounded-full !border-line-strong !bg-surface px-3.5 text-xs shadow-xs"
                data-testid="filter-visibility"
              >
                <option value="workspace">All workspace</option>
                <option value="own_and_subteam">My leads and subteam</option>
              </Select>
              <Select
                aria-label="Lead source"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                className="h-9 !w-auto min-w-[136px] !rounded-full !border-line-strong !bg-surface px-3.5 text-xs shadow-xs"
                data-testid="filter-source"
              >
                <option value="all">All sources</option>
                {sourceOptions.map((src) => (
                  <option key={src} value={src}>
                    {humanLeadSource(src)}
                  </option>
                ))}
              </Select>
            </div>

            {digestQuery.data && (
              <div className="flex items-center gap-1.5 text-xs text-subtle">
                <IconBell className="h-3.5 w-3.5" aria-hidden />
                <span>
                  Daily digest:{" "}
                  {new Date(digestQuery.data.nextRunAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}{" "}
                  ({digestQuery.data.timezone})
                </span>
              </div>
            )}
          </div>

          {overviewQuery.isError && !overview ? (
            <Card className="p-6">
              <LoadError onRetry={refreshAll} />
            </Card>
          ) : isInitialLoading ? (
            <div className="space-y-4" aria-busy="true">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-28 rounded-xl" />
                ))}
              </div>
              <Skeleton className="h-72 rounded-xl" />
            </div>
          ) : (
            <>
              {/* Quiet Flat 4-Metric Strip (AUD currency, single clean delta, zero boxed StatTiles) */}
              <QuietMetricStrip
                testId="speed-to-lead-kpis"
                items={[
                  {
                    id: "deals-won",
                    label: "Deals Won Value",
                    value: formatAudCents(funnel?.dealsWonValueCents ?? 0),
                    tone: (funnel?.dealsWonValueCents ?? 0) > 0 ? "ok" : "default",
                    hint: `${funnel?.dealsWonCount ?? 0} won deals · ${funnel?.meetingsBooked ?? 0} meetings`,
                  },
                  {
                    id: "speed-to-lead",
                    label: "Median Speed-to-Lead",
                    value: formatDurationMs(overview?.medianSpeedToLeadMs ?? null),
                    tone: overview?.medianSpeedToLeadMs != null ? "brand" : "default",
                    hint:
                      overview?.averageSpeedToLeadMs != null
                        ? `Avg ${formatDurationMs(overview.averageSpeedToLeadMs)} · ${overview?.contactedLeads ?? 0}/${overview?.totalAssignedLeads ?? 0} contacted`
                        : `${overview?.contactedLeads ?? 0} of ${overview?.totalAssignedLeads ?? 0} assigned contacted`,
                  },
                  {
                    id: "sla-15m",
                    label: "SLA Under 15m",
                    value: `${overview?.slaUnder15mPct ?? 0}%`,
                    tone:
                      (overview?.totalAssignedLeads ?? 0) === 0
                        ? "default"
                        : slaStatTone(overview?.slaUnder15mPct ?? 0) === "bad"
                          ? "warn"
                          : slaStatTone(overview?.slaUnder15mPct ?? 0) === "ok"
                            ? "ok"
                            : "warn",
                    hint: `<5m: ${overview?.slaUnder5mPct ?? 0}% · <1h: ${overview?.slaUnder1hPct ?? 0}%`,
                  },
                  {
                    id: "activated-reps",
                    label: "Activated Reps",
                    value: overview?.activatedReps ?? 0,
                    hint: `${overview?.uncontactedLeads ?? 0} awaiting first reply`,
                  },
                ]}
              />

              {/* Funnel Chart + Uncontacted Breaches */}
              <div className="grid gap-5 lg:grid-cols-12">
                <Card className="rounded-2xl p-6 shadow-card lg:col-span-7" data-testid="source-revenue-funnel">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-[15px] font-semibold text-fg">
                        Source-to-Revenue Funnel
                      </h2>
                      <p className="mt-0.5 text-xs text-muted">
                        End-to-end conversion from form views through won deals.
                      </p>
                    </div>
                    <Badge tone={overview?.restricted ? "brand" : "neutral"}>
                      {overview?.restricted ? "My team scope" : "Workspace scope"}
                    </Badge>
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
                        <Bar dataKey="count" name="Count" radius={[6, 6, 0, 0]}>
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

                  {/* Clients by Source Breakdown */}
                  {(funnel?.bySource.length ?? 0) > 0 && (
                    <div className="mt-5 border-t border-line pt-4">
                      <h3 className="mb-2.5 text-[13px] font-semibold text-fg">
                        Clients by Source
                      </h3>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-[12.5px]">
                          <thead>
                            <tr className="border-b border-line text-xs text-muted">
                              <th className="py-2 pr-3 font-medium">Source</th>
                              <th className="py-2 px-2 text-right font-medium">Assigned</th>
                              <th className="py-2 px-2 text-right font-medium">Contacted</th>
                              <th className="py-2 px-2 text-right font-medium">Viewed</th>
                              <th className="py-2 px-2 text-right font-medium">Meetings</th>
                              <th className="py-2 pl-2 text-right font-medium">Won</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line">
                            {funnel?.bySource.map((row) => (
                              <tr key={row.source} className="transition-colors hover:bg-hover/40">
                                <td className="py-2.5 pr-3 font-medium text-fg">
                                  {humanLeadSource(row.source)}
                                </td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-muted">
                                  {row.leadsAssigned}
                                </td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-muted">
                                  {row.leadsContacted}
                                </td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-muted">
                                  {row.contentViewed}
                                </td>
                                <td className="py-2.5 px-2 text-right tabular-nums text-muted">
                                  {row.meetingsBooked}
                                </td>
                                <td className="py-2.5 pl-2 text-right font-medium tabular-nums text-fg">
                                  {row.dealsWonCount} ({formatAudCents(row.dealsWonValueCents)})
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </Card>

                {/* Uncontacted Breach List */}
                <Card className="flex flex-col p-5 lg:col-span-5" data-testid="uncontacted-breaches">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <IconAlertCircle className="h-4 w-4 text-bad" aria-hidden />
                      <h2 className="text-[15px] font-semibold text-fg">Uncontacted Breaches</h2>
                    </div>
                    <Badge tone={(overview?.uncontactedBreaches.length ?? 0) > 0 ? "bad" : "ok"}>
                      {overview?.uncontactedBreaches.length ?? 0} past 15m
                    </Badge>
                  </div>
                  <p className="mb-3 text-xs text-muted">
                    Assigned leads waiting longer than 15 minutes for first outreach, oldest first.
                  </p>

                  {!(overview?.uncontactedBreaches.length ?? 0) ? (
                    <EmptyState
                      icon={<IconCheckCircle />}
                      title="No SLA breaches"
                      body="Every lead assigned more than 15 minutes ago has received outreach."
                      className="py-10"
                    />
                  ) : (
                    <ul className="divide-y divide-line border-t border-line">
                      {overview?.uncontactedBreaches.map((breach) => (
                        <li
                          key={breach.contactId}
                          className="flex items-start justify-between gap-3 py-3 text-[13px]"
                        >
                          <div className="min-w-0 flex-1">
                            <Link
                              to={`/app/leads?contact=${encodeURIComponent(breach.contactId)}`}
                              className="block truncate font-medium text-fg hover:underline"
                            >
                              {breach.name}
                            </Link>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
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
                                <span>{humanLeadSource(breach.leadSource)}</span>
                              )}
                              {breach.ownerName && <span>Rep: {breach.ownerName}</span>}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-semibold tabular-nums text-bad">
                            {formatDurationMs(breach.waitingMs)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>

              {/* Rep Leaderboard using Multies tableStyles */}
              <section className="space-y-3" data-testid="rep-leaderboard">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <IconChart className="h-4 w-4 text-muted" aria-hidden />
                    <h2 className="text-[15px] font-semibold text-fg">Rep Leaderboard</h2>
                  </div>
                  <span className="text-xs text-subtle">
                    Median speed excludes uncontacted leads
                  </span>
                </div>

                {!reps.length ? (
                  <Card>
                    <EmptyState
                      icon={<IconUserCheck />}
                      title="No assigned reps yet"
                      body="Assign leads to teammates to compare speed-to-lead, SLA attainment, and activity volume."
                      className="py-10"
                    />
                  </Card>
                ) : (
                  <div className={tableStyles.wrap}>
                    <table className={tableStyles.table}>
                      <thead className={tableStyles.head}>
                        <tr>
                          <th className={tableStyles.th}>Rep</th>
                          <th className={cn(tableStyles.th, "text-right")}>Assigned</th>
                          <th className={cn(tableStyles.th, "text-right")}>Contacted</th>
                          <th className={cn(tableStyles.th, "text-right")}>Median Speed</th>
                          <th className={cn(tableStyles.th, "text-right")}>SLA &lt; 15m</th>
                          <th className={cn(tableStyles.th, "text-right")}>Activities</th>
                        </tr>
                      </thead>
                      <tbody className={tableStyles.body}>
                        {reps.map((rep) => (
                          <tr key={rep.userId} className={tableStyles.row}>
                            <td className={tableStyles.td}>
                              <div className="font-medium text-fg">{rep.name}</div>
                              {rep.email && (
                                <div className="text-xs text-subtle">{rep.email}</div>
                              )}
                            </td>
                            <td className={cn(tableStyles.td, "text-right tabular-nums")}>
                              {rep.assignedCount}
                            </td>
                            <td className={cn(tableStyles.td, "text-right tabular-nums")}>
                              {rep.contactedCount}
                            </td>
                            <td className={cn(tableStyles.td, "text-right tabular-nums")}>
                              {formatDurationMs(rep.medianSpeedToLeadMs)}
                            </td>
                            <td
                              className={cn(
                                tableStyles.td,
                                "text-right font-medium tabular-nums",
                                slaToneClass(rep.slaUnder15mPct),
                              )}
                            >
                              {rep.slaUnder15mPct}%
                            </td>
                            <td className={cn(tableStyles.td, "text-right tabular-nums")}>
                              {rep.activitiesCount}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Field Sales Territory Map Pins */}
              <Card className="p-5" data-testid="territory-map-pins">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <IconMapPin className="h-4 w-4 text-brand-hover" aria-hidden />
                      <h2 className="text-[15px] font-semibold text-fg">
                        Field Sales Territory Map
                      </h2>
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      Contacts with saved addresses ready for field visits.
                    </p>
                  </div>
                  {territoryLegs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={territoryLegs[0].google}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
                        data-testid="territory-route-google"
                      >
                        <IconExternalLink className="h-3.5 w-3.5" aria-hidden />
                        <span>Google Maps Route ({territoryLegs[0].stops} stops)</span>
                      </a>
                      <a
                        href={territoryLegs[0].apple}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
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
                  <ul className="divide-y divide-line border-t border-line">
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
                                to={`/app/leads?contact=${encodeURIComponent(pin.contactId)}`}
                                className="font-medium text-fg hover:underline"
                              >
                                {pin.name}
                              </Link>
                              <Badge tone={pin.uncontacted ? "warn" : "ok"}>
                                {pin.uncontacted ? "Uncontacted" : "Contacted"}
                              </Badge>
                            </div>
                            <p className="mt-0.5 text-xs text-muted">
                              {shortAddress(pin.address)}
                              {pin.phone ? ` · ${pin.phone}` : ""}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <a
                              href={links.google}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-2.5 text-xs font-medium text-fg hover:bg-hover"
                            >
                              <span>Google Maps</span>
                              <IconExternalLink className="h-3 w-3" aria-hidden />
                            </a>
                            <a
                              href={links.apple}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-2.5 text-xs font-medium text-fg hover:bg-hover"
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
      )}

      {/* TAB 2: Assignment Rules & Stages */}
      {tab === "rules" && (
        <div className="space-y-6" data-testid="team-rules-stages-tab">
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Assignment Rules */}
            <Card className="p-5 lg:col-span-7">
              <div className="mb-4 flex items-center gap-2">
                <IconSliders className="h-4 w-4 text-brand-hover" />
                <h2 className="text-[15px] font-semibold text-fg">Lead Assignment Rules</h2>
              </div>

              <form
                className="mb-5 space-y-3 rounded-xl bg-fill/40 p-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (ruleName.trim()) createRuleMutation.mutate();
                }}
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Rule name">
                    {(props) => (
                      <Input
                        {...props}
                        placeholder="e.g. Meta Ads Round Robin"
                        value={ruleName}
                        onChange={(e) => setRuleName(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Routing strategy">
                    {(props) => (
                      <Select
                        {...props}
                        value={ruleStrategy}
                        onChange={(e) =>
                          setRuleStrategy(
                            e.target.value as "round_robin" | "weighted" | "specific",
                          )
                        }
                      >
                        <option value="round_robin">Round robin</option>
                        <option value="weighted">Weighted</option>
                        <option value="specific">Specific rep</option>
                      </Select>
                    )}
                  </Field>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Source condition (optional)">
                    {(props) => (
                      <Select
                        {...props}
                        value={ruleSourceFilter}
                        onChange={(e) => setRuleSourceFilter(e.target.value)}
                      >
                        <option value="">Any lead source</option>
                        {STANDARD_SOURCES.map((src) => (
                          <option key={src} value={src}>
                            {humanLeadSource(src)}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Field label="Escalation SLA (minutes)">
                    {(props) => (
                      <Input
                        {...props}
                        type="number"
                        min={1}
                        max={1440}
                        value={ruleEscalationMin}
                        onChange={(e) => setRuleEscalationMin(e.target.value)}
                      />
                    )}
                  </Field>
                </div>

                {humanMembers.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-xs font-medium text-muted">Eligible reps</p>
                    <div className="flex flex-wrap gap-1.5">
                      {humanMembers.map((m) => {
                        const checked = ruleMemberIds.includes(m.userId);
                        return (
                          <button
                            key={m.userId}
                            type="button"
                            onClick={() =>
                              setRuleMemberIds((prev) =>
                                prev.includes(m.userId)
                                  ? prev.filter((id) => id !== m.userId)
                                  : [...prev, m.userId],
                              )
                            }
                            className={cn(
                              "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                              checked
                                ? "border-brand bg-brand-soft text-brand-hover"
                                : "border-line bg-surface text-muted hover:text-fg",
                            )}
                          >
                            {m.name || m.email}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <Button
                    size="sm"
                    type="submit"
                    disabled={!ruleName.trim()}
                    loading={createRuleMutation.isPending}
                    data-testid="create-assignment-rule-btn"
                  >
                    <IconPlus className="h-3.5 w-3.5" />
                    Add Rule
                  </Button>
                </div>
              </form>

              {rulesQuery.isPending ? (
                <Skeleton className="h-24" />
              ) : (rulesQuery.data ?? []).length === 0 ? (
                <p className="text-xs text-muted">
                  No assignment rules yet. New leads stay unassigned unless a matching rule assigns them or someone assigns them manually.
                </p>
              ) : (
                <div className="divide-y divide-line border-t border-line">
                  {(rulesQuery.data ?? []).map((rule) => {
                    const conds = safeParseJson<Record<string, unknown>>(rule.conditionsJson, {});
                    const memberIds = safeParseJson<string[]>(rule.memberIdsJson, []);
                    return (
                      <div
                        key={rule.id}
                        className="flex items-start justify-between gap-3 py-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-fg">{rule.name}</span>
                            <span className="capitalize text-brand-hover">
                              {rule.strategy.replace(/_/g, " ")}
                            </span>
                            {typeof conds.source === "string" && (
                              <span className="text-muted">
                                · {humanLeadSource(conds.source)}
                              </span>
                            )}
                            {rule.escalationMinutes && (
                              <span className="tabular-nums text-warn">
                                · Escalate {rule.escalationMinutes}m
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-muted">
                            Reps:{" "}
                            {memberIds.length > 0
                              ? memberIds.map((id) => memberNameById.get(id) ?? id).join(", ")
                              : "All On Duty reps"}
                          </p>
                        </div>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Delete rule ${rule.name}`}
                          onClick={() => deleteRuleMutation.mutate(rule.id)}
                        >
                          <IconTrash className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* Lead Stages */}
            <Card className="p-5 lg:col-span-5">
              <h2 className="mb-4 text-[15px] font-semibold text-fg">Lead Stages</h2>

              <form
                className="mb-5 flex items-end gap-2 rounded-xl bg-fill/40 p-3.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (stageLabel.trim()) upsertStageMutation.mutate();
                }}
              >
                <Field label="Stage name" className="flex-1">
                  {(props) => (
                    <Input
                      {...props}
                      placeholder="e.g. Site Visit Booked"
                      value={stageLabel}
                      onChange={(e) => setStageLabel(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Color" className="w-16">
                  {(props) => (
                    <Input
                      {...props}
                      type="color"
                      value={stageColor}
                      onChange={(e) => setStageColor(e.target.value)}
                      className="h-9 cursor-pointer p-1"
                    />
                  )}
                </Field>
                <Button
                  size="sm"
                  type="submit"
                  disabled={!stageLabel.trim()}
                  loading={upsertStageMutation.isPending}
                >
                  <IconCheck className="h-3.5 w-3.5" />
                  Save
                </Button>
              </form>

              {stagesQuery.isPending ? (
                <Skeleton className="h-32" />
              ) : (
                <div className="divide-y divide-line border-t border-line">
                  {(stagesQuery.data ?? []).map((stg) => (
                    <div
                      key={stg.id}
                      className="flex items-center justify-between gap-2 py-2.5 text-xs"
                    >
                      <div className="flex items-center gap-2.5">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: stg.color || "#2563eb" }}
                          aria-hidden
                        />
                        <span className="font-medium text-fg">{stg.label}</span>
                        {stg.isDefault && <span className="text-subtle">Default</span>}
                      </div>
                      {!stg.isDefault && (
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Delete stage ${stg.label}`}
                          onClick={() => deleteStageMutation.mutate(stg.id)}
                        >
                          <IconTrash className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

          {/* Team Duty & Working Hours */}
          <Card className="p-5">
            <div className="mb-3">
              <h2 className="text-[15px] font-semibold text-fg">Team Duty & Working Hours</h2>
              <p className="mt-0.5 text-xs text-muted">
                Off-duty reps and members outside working hours are skipped automatically during lead assignment.
              </p>
            </div>

            {humanMembers.length === 0 ? (
              <p className="text-xs text-muted">No workspace members loaded yet.</p>
            ) : (
              <div className="divide-y divide-line border-t border-line">
                {humanMembers.map((m) => {
                  const duty = dutyByUserId.get(m.userId);
                  const isOnDuty = duty ? duty.onDuty : true;
                  const tz = duty?.timezone || me.data?.organization?.timezone || "UTC";
                  const hours = safeParseJson<{ startHour: number; endHour: number } | null>(
                    duty?.workingHoursJson,
                    null,
                  );

                  return (
                    <div
                      key={m.userId}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-fg">{m.name || m.email}</p>
                        <p className="mt-0.5 text-muted">
                          {tz} ·{" "}
                          {hours
                            ? `Mon to Fri, ${String(hours.startHour).padStart(2, "0")}:00 to ${String(hours.endHour).padStart(2, "0")}:00`
                            : "24/7 while On Duty"}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            updateMemberDutyMutation.mutate({
                              userId: m.userId,
                              onDuty: isOnDuty,
                              timezone: tz,
                              startHour: 9,
                              endHour: 17,
                            })
                          }
                        >
                          Set 9-5 Hours
                        </Button>
                        <Badge tone={isOnDuty ? "ok" : "neutral"} dot>
                          {isOnDuty ? "On Duty" : "Off Duty"}
                        </Badge>
                        <Switch
                          checked={isOnDuty}
                          disabled={updateMemberDutyMutation.isPending}
                          onChange={(next) =>
                            updateMemberDutyMutation.mutate({
                              userId: m.userId,
                              onDuty: next,
                              timezone: tz,
                            })
                          }
                          label={`Toggle duty for ${m.name || m.email}`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Auto-Responder link strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-brand-soft/30 px-5 py-4">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <IconSparkle className="h-4 w-4 text-brand-hover" />
                <h2 className="text-sm font-semibold text-fg">
                  Auto-Responder & AI SDR Co-Pilot
                </h2>
              </div>
              <p className="mt-1 text-xs text-muted">
                Configure inbound follow-up sequences and AI qualification pre-drafts with human approval.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/app/leads/sequences"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
              >
                Manage Follow-Ups
              </Link>
              <Link
                to="/app/leads"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-medium text-brand-fg hover:bg-brand-press"
              >
                Open Leads
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Org-Wide Activity Timeline */}
      {tab === "activity" && (
        <div className="space-y-4" data-testid="team-activity-timeline-tab">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {ACTIVITY_FILTER_GROUPS.map((grp) => (
                <button
                  key={grp.label}
                  type="button"
                  onClick={() => setActivityKindFilter(grp.id)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    activityKindFilter === grp.id
                      ? "border-brand bg-brand-soft text-brand-hover"
                      : "border-line bg-surface text-muted hover:text-fg",
                  )}
                >
                  {grp.label}
                </button>
              ))}
            </div>

            <a
              href={activityExportHref}
              download
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
              data-testid="activity-export-csv-link"
            >
              <IconDownload className="h-3.5 w-3.5" />
              Export CSV
            </a>
          </div>

          <Card className="p-5">
            {activityQuery.isPending ? (
              <div className="space-y-2.5">
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            ) : (activityQuery.data ?? []).length === 0 ? (
              <EmptyState
                icon={<IconActivity />}
                title="No activity recorded yet"
                body="Captured leads, WhatsApp and email outreach, logged calls, notes, stage changes, and tracked PDF views appear here."
                className="py-10"
              />
            ) : (
              <ol className="divide-y divide-line">
                {(activityQuery.data ?? []).map((ev) => (
                  <li
                    key={ev.id}
                    className="flex flex-wrap items-start justify-between gap-3 py-3 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <Link
                          to={`/app/leads?contact=${encodeURIComponent(ev.contactId)}`}
                          className="text-[13px] font-semibold text-fg hover:underline"
                        >
                          {ev.contactName || ev.contactPhone || ev.contactEmail || "Lead"}
                        </Link>
                        <span className="text-muted">{humanTimelineKind(ev.kind)}</span>
                        {ev.actorName && (
                          <span className="text-subtle">by {ev.actorName}</span>
                        )}
                      </div>
                      <p className="mt-0.5 font-medium text-fg/90">
                        {humanizeTimelineText(ev.title)}
                      </p>
                      {ev.summary && (
                        <p className="mt-0.5 text-muted [overflow-wrap:anywhere]">
                          {humanizeTimelineText(ev.summary)}
                        </p>
                      )}
                    </div>
                    <time
                      dateTime={ev.occurredAt}
                      title={fullDate(ev.occurredAt)}
                      className="shrink-0 tabular-nums text-[11.5px] text-subtle"
                    >
                      {timeAgo(ev.occurredAt)}
                    </time>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
