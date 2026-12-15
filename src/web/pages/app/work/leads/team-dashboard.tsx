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
} from "@/web/components/ui/misc";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import {
  IconActivity,
  IconAlertCircle,
  IconBell,
  IconChart,
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconDownload,
  IconExternalLink,
  IconMapPin,
  IconPhone,
  IconPlus,
  IconRefresh,
  IconSliders,
  IconSparkle,
  IconTarget,
  IconTrash,
  IconTrendingUp,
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
  { id: "outreach.sent,outreach.call_logged,activity_whatsapp,activity_call,activity_email", label: "Messages & Calls" },
  { id: "activity_note,activity_meeting", label: "Notes & Meetings" },
  { id: "lead.content_viewed,tracked.viewed", label: "Content Views" },
  { id: "lead.status_changed,follow_up_set,lead.reassigned", label: "Stages & Follow-Ups" },
] as const;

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

function slaToneClass(pct: number): string {
  if (pct >= 80) return "text-ok";
  if (pct >= 50) return "text-warn";
  return "text-bad";
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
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
  const [ruleStrategy, setRuleStrategy] = useState<"round_robin" | "weighted" | "specific">("round_robin");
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
    queryFn: async () =>
      (await api.get<{ members: DutyMemberRow[] }>("/crm/leads/duty")).members,
    enabled: tab === "rules",
  });

  const activityQuery = useQuery({
    queryKey: ["crm-org-activity", activityKindFilter],
    queryFn: async () => {
      const qs = new URLSearchParams({ limit: "150" });
      if (activityKindFilter) qs.set("kind", activityKindFilter);
      return (await api.get<{ events: OrgActivityEventRow[] }>(`/crm/leads/activity?${qs.toString()}`))
        .events;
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
  const pins = useMemo(
    () => territoryQuery.data?.pins ?? [],
    [territoryQuery.data?.pins],
  );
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
      { stage: "Content Viewed", count: funnel.contentViewed },
      { stage: "Meetings", count: funnel.meetingsBooked },
      { stage: "Deals Won", count: funnel.dealsWonCount },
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
        title="Revenue Command Center"
        description="Speed-to-lead SLAs, source-to-revenue funnel, assignment routing, stages, and team activity timeline."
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

      {/* 3 Clean Top-Level Tabs */}
      <ScrollRow
        role="tablist"
        aria-label="Revenue Command Center sections"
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
              "rounded-md px-3.5 py-1.5 text-[13px] max-sm:min-h-11",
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
                  {humanLeadSource(src)}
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

                  {/* Clients by Source Breakdown */}
                  {(funnel?.bySource.length ?? 0) > 0 && (
                    <div className="mt-4 overflow-x-auto border-t border-line pt-3">
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">
                        Clients by Source
                      </h3>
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
                                {humanLeadSource(row.source)}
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
                              to={`/app/leads?contact=${encodeURIComponent(breach.contactId)}`}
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
                                <span>{humanLeadSource(breach.leadSource)}</span>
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
                                to={`/app/leads?contact=${encodeURIComponent(pin.contactId)}`}
                                className="font-medium text-fg hover:underline"
                              >
                                {pin.name}
                              </Link>
                              <Badge tone={pin.uncontacted ? "warn" : "ok"}>
                                {pin.uncontacted ? "Uncontacted" : "Contacted"}
                              </Badge>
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
      )}

      {/* TAB 2: Assignment Rules & Stages */}
      {tab === "rules" && (
        <div className="space-y-6" data-testid="team-rules-stages-tab">
          <div className="grid gap-5 lg:grid-cols-12">
            {/* Assignment Rules CRUD */}
            <Card className="p-4 lg:col-span-7">
              <div className="mb-3 flex items-center gap-2">
                <IconSliders className="h-4 w-4 text-brand-hover" />
                <h2 className="text-sm font-semibold text-fg">Lead Assignment Rules</h2>
              </div>

              <form
                className="mb-4 space-y-3 rounded-xl border border-line bg-fill/30 p-3.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (ruleName.trim()) createRuleMutation.mutate();
                }}
              >
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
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

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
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
                    Add rule
                  </Button>
                </div>
              </form>

              {rulesQuery.isPending ? (
                <Skeleton className="h-24" />
              ) : (rulesQuery.data ?? []).length === 0 ? (
                <p className="text-xs text-muted">
                  No assignment rules yet. Leads route to available On Duty teammates by default.
                </p>
              ) : (
                <div className="divide-y divide-line rounded-xl border border-line">
                  {(rulesQuery.data ?? []).map((rule) => {
                    const conds = safeParseJson<Record<string, unknown>>(rule.conditionsJson, {});
                    const memberIds = safeParseJson<string[]>(rule.memberIdsJson, []);
                    return (
                      <div
                        key={rule.id}
                        className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-fg">{rule.name}</span>
                            <Badge tone="brand">{rule.strategy.replace(/_/g, " ")}</Badge>
                            {typeof conds.source === "string" && (
                              <Badge tone="neutral">{humanLeadSource(conds.source)}</Badge>
                            )}
                            {rule.escalationMinutes && (
                              <Badge tone="warn">Escalate {rule.escalationMinutes}m</Badge>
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

            {/* Lead Stages CRUD */}
            <Card className="p-4 lg:col-span-5">
              <h2 className="mb-3 text-sm font-semibold text-fg">Customizable Lead Stages</h2>

              <form
                className="mb-4 flex items-end gap-2 rounded-xl border border-line bg-fill/30 p-3"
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
                <div className="divide-y divide-line rounded-xl border border-line">
                  {(stagesQuery.data ?? []).map((stg) => (
                    <div
                      key={stg.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: stg.color || "#2563eb" }}
                          aria-hidden
                        />
                        <span className="font-medium text-fg">{stg.label}</span>
                        {stg.isDefault && <Badge tone="neutral">Default</Badge>}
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

          {/* Team Duty & Working Hours Grid */}
          <Card className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-fg">Team Duty & Working Hours</h2>
                <p className="text-xs text-muted">
                  Off-duty reps and members outside working hours are skipped automatically during lead assignment.
                </p>
              </div>
            </div>

            {humanMembers.length === 0 ? (
              <p className="text-xs text-muted">No workspace members loaded yet.</p>
            ) : (
              <div className="divide-y divide-line rounded-xl border border-line">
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
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-fg">{m.name || m.email}</p>
                        <p className="text-[11.5px] text-muted">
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

          {/* Auto-Responder & AI Qualification Overview */}
          <Card className="border-brand/25 bg-brand-soft/15 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <IconSparkle className="h-4 w-4 text-brand-hover" />
                  <h2 className="text-sm font-semibold text-fg">
                    Auto-Responder & AI SDR Co-Pilot
                  </h2>
                </div>
                <p className="mt-1 text-xs text-muted">
                  New leads can receive structured Default Intro follow-up cadences and 1-tap AI-drafted qualification replies with human approval before sending.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to="/app/leads/sequences"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
                >
                  Manage Sequences
                </Link>
                <Link
                  to="/app/leads"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-medium text-brand-fg hover:bg-brand-press"
                >
                  Open Lead Inbox
                </Link>
              </div>
            </div>
          </Card>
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
              Export Activity CSV
            </a>
          </div>

          <Card className="p-4">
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
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/app/leads?contact=${encodeURIComponent(ev.contactId)}`}
                          className="font-semibold text-fg hover:underline"
                        >
                          {ev.contactName || ev.contactPhone || ev.contactEmail || "Lead"}
                        </Link>
                        <Badge tone="neutral">{humanTimelineKind(ev.kind)}</Badge>
                        {ev.actorName && (
                          <span className="text-[11px] text-subtle">by {ev.actorName}</span>
                        )}
                      </div>
                      <p className="mt-0.5 font-medium text-fg/90">{humanizeTimelineText(ev.title)}</p>
                      {ev.summary && (
                        <p className="mt-0.5 text-muted [overflow-wrap:anywhere]">
                          {humanizeTimelineText(ev.summary)}
                        </p>
                      )}
                    </div>
                    <time
                      dateTime={ev.occurredAt}
                      title={fullDate(ev.occurredAt)}
                      className="shrink-0 text-[11.5px] text-subtle"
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
