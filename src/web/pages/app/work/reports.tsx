import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { IconCheckCircle, IconCircleDot, IconClock, IconHandshake, IconWarning } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { useConfig } from "@/web/lib/queries";
import { Card, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { LoadError } from "@/web/components/load-error-t1g";
import { Select } from "@/web/components/ui/input";
import { useProjects } from "./data";
import { hoursText } from "./time";
import { tone } from "@/web/components/app-bits";
import { tr, useLang } from "@/web/i18n";
import "@/web/i18n/w3/en-work";

interface Dashboard {
  range: { days: number };
  tasks: {
    total: number; open: number; done: number; overdue: number; createdInRange: number; completedInRange: number;
    byStatus: { name: string; category: string; color: string; count: number }[];
    byAssignee: { assigneeId: string | null; name: string; open: number; overdue: number }[];
    overdueList: { id: string; ref: string; title: string; due: string | null; assignee: string | null; priority: string }[];
    completedByDay: { day: string; count: number }[];
  };
  time: { totalSeconds: number; byProject: { projectId: string | null; name: string; color: string; seconds: number }[] };
  deals: { currency: "AUD"; pipeline: { stage: string; name: string; count: number; value: number }[]; openValue: number; openCount: number; wonValue: number };
}

const aud = (n: number) => n.toLocaleString("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const axis = { stroke: "var(--color-subtle)", fontSize: 11, tickLine: false, axisLine: false } as const;
const tip = { contentStyle: { background: "var(--color-elevated)", border: "1px solid var(--color-line)", borderRadius: 10, fontSize: 12, color: "var(--color-fg)", boxShadow: "var(--shadow-pop)" }, labelStyle: { color: "var(--color-fg)" }, itemStyle: { color: "var(--color-fg)" }, cursor: { fill: "var(--color-fill)" } } as const;
const STAGE_COLOR: Record<string, string> = { lead: "#8e8e93", qualified: "#5b7fa6", proposal: "#a3824a", won: "#5e8c61", lost: "#a65e5e" };

function Kpi({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone?: string }) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-[12.5px] text-muted">{icon}{label}</div>
      <div className={`mt-1.5 text-2xl font-semibold tabular-nums ${tone ?? ""}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[12px] text-subtle">{sub}</div>}
    </Card>
  );
}

function Panel({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return <Card className={`p-4 ${className ?? ""}`}><h2 className="mb-3 text-[13px] font-semibold">{title}</h2>{children}</Card>;
}

export function ReportsPage() {
  useLang();
  const [days, setDays] = useState("30");
  const [projectId, setProjectId] = useState("");
  const config = useConfig();
  const projects = useProjects();
  const qs = new URLSearchParams({ days, ...(projectId ? { projectId } : {}) }).toString();
  const q = useQuery({ queryKey: ["report", qs], queryFn: () => api.get<Dashboard>(`/reports/dashboard?${qs}`) });
  const d = q.data;
  return (
    <div data-testid="reports">
      <PageHeader title={tr("reports.title")} description={tr("reports.description")}
        actions={<div className="flex flex-wrap gap-2">
          {config.data?.crmTd10 && <Link to="/app/analyses" className="inline-flex h-9 items-center rounded-lg border border-line bg-surface px-3 text-[13px] font-medium text-fg hover:bg-hover">{tr("reports.saved_analyses")}</Link>}
          <Select aria-label={tr("reports.project_aria")} value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-9 w-auto text-[13px]"><option value="">{tr("reports.all_projects")}</option>{projects.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
          <Select aria-label={tr("reports.range_aria")} value={days} onChange={(e) => setDays(e.target.value)} className="h-9 w-auto text-[13px]"><option value="7">{tr("reports.range.7d")}</option><option value="30">{tr("reports.range.30d")}</option><option value="90">{tr("reports.range.90d")}</option></Select>
        </div>} />
      {q.isError ? <Card className="p-6"><LoadError onRetry={() => q.refetch()} /></Card> : !d ? <div className="grid gap-4 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Kpi icon={<IconCircleDot className="h-4 w-4" />} label={tr("reports.kpi.open_tasks")} value={String(d.tasks.open)} sub={tr("reports.kpi.new_in_days", { count: d.tasks.createdInRange, days: d.range.days })} />
            <Kpi icon={<IconWarning className="h-4 w-4" />} label={tr("reports.kpi.overdue")} value={String(d.tasks.overdue)} tone={d.tasks.overdue ? "text-warn" : ""} sub={d.tasks.overdue ? tr("reports.kpi.past_due") : tr("reports.kpi.nothing_late")} />
            <Kpi icon={<IconCheckCircle className="h-4 w-4" />} label={tr("reports.kpi.done")} value={String(d.tasks.completedInRange)} sub={tr("reports.kpi.in_last_days", { days: d.range.days })} />
            <Kpi icon={<IconClock className="h-4 w-4" />} label={tr("reports.kpi.time_logged")} value={hoursText(d.time.totalSeconds)} sub={tr("reports.kpi.in_last_days", { days: d.range.days })} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title={tr("reports.panel.by_status")}>
              <div className="h-56" data-testid="chart-status"><ResponsiveContainer><BarChart data={d.tasks.byStatus} margin={{ left: -20, right: 8 }}>
                <CartesianGrid vertical={false} stroke="var(--color-line)" /><XAxis dataKey="name" {...axis} interval={0} /><YAxis {...axis} allowDecimals={false} /><Tooltip {...tip} />
                <Bar dataKey="count" name="Tasks" radius={[4, 4, 0, 0]}>{d.tasks.byStatus.map((s) => <Cell key={s.name} fill={s.color} />)}</Bar>
              </BarChart></ResponsiveContainer></div>
            </Panel>
            <Panel title={tr("reports.panel.open_by_person")}>
              <div className="h-56" data-testid="chart-assignee"><ResponsiveContainer><BarChart data={d.tasks.byAssignee} layout="vertical" margin={{ left: 10, right: 8 }}>
                <CartesianGrid horizontal={false} stroke="var(--color-line)" /><XAxis type="number" {...axis} allowDecimals={false} /><YAxis type="category" dataKey="name" {...axis} width={110} /><Tooltip {...tip} /><Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="open" name="Open" stackId="a" fill="var(--color-brand)" /><Bar dataKey="overdue" name="Of which overdue" fill="var(--color-warn)" radius={[0, 4, 4, 0]} />
              </BarChart></ResponsiveContainer></div>
            </Panel>
            <Panel title={tr("reports.panel.done_per_day")}>
              <div className="h-56"><ResponsiveContainer><BarChart data={d.tasks.completedByDay} margin={{ left: -20, right: 8 }}>
                <CartesianGrid vertical={false} stroke="var(--color-line)" /><XAxis dataKey="day" {...axis} tickFormatter={(v: string) => new Date(`${v}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short" })} minTickGap={24} /><YAxis {...axis} allowDecimals={false} /><Tooltip {...tip} />
                <Bar dataKey="count" name="Done" fill="var(--color-ok)" radius={[3, 3, 0, 0]} />
              </BarChart></ResponsiveContainer></div>
            </Panel>
            <Panel title={tr("reports.panel.time_per_project")}>
              {!d.time.byProject.length ? <p className="py-16 text-center text-[13px] text-muted">{tr("reports.no_time_logged")}</p> : (
                <div className="flex h-56 items-center gap-4" data-testid="chart-time">
                  <div className="h-full flex-1"><ResponsiveContainer><PieChart>
                    <Pie data={d.time.byProject} dataKey="seconds" nameKey="name" innerRadius="55%" outerRadius="85%" paddingAngle={2} stroke="none">{d.time.byProject.map((p) => <Cell key={p.name} fill={p.color} />)}</Pie>
                    <Tooltip {...tip} formatter={(v) => hoursText(Number(v))} />
                  </PieChart></ResponsiveContainer></div>
                  <ul className="w-44 space-y-1.5 text-[12.5px]">{d.time.byProject.map((p) => <li key={p.name} className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: tone(p.color) }} /><span className="truncate">{p.name}</span><span className="ml-auto tabular-nums text-muted">{hoursText(p.seconds)}</span></li>)}</ul>
                </div>
              )}
            </Panel>
          </div>
          <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
            <Panel title={tr("reports.panel.deals_pipeline")}>
              <div className="mb-2 flex gap-6 text-[12.5px] text-muted"><span>Open <b className="text-fg tabular-nums">{aud(d.deals.openValue)}</b> in {d.deals.openCount} {d.deals.openCount === 1 ? "deal" : "deals"}</span><span>Won <b className="text-ok tabular-nums">{aud(d.deals.wonValue)}</b></span></div>
              <div className="h-52" data-testid="chart-deals"><ResponsiveContainer><BarChart data={d.deals.pipeline} margin={{ left: 0, right: 8 }}>
                <CartesianGrid vertical={false} stroke="var(--color-line)" /><XAxis dataKey="name" {...axis} /><YAxis {...axis} tickFormatter={(v: number) => (v >= 1000 ? `$${Math.round(v / 1000)}k` : `$${v}`)} /><Tooltip {...tip} formatter={(v) => aud(Number(v))} />
                <Bar dataKey="value" name="Value" radius={[4, 4, 0, 0]}>{d.deals.pipeline.map((s) => <Cell key={s.stage} fill={STAGE_COLOR[s.stage] ?? "#8e8e93"} />)}</Bar>
              </BarChart></ResponsiveContainer></div>
              <Link to="/app/deals" className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-brand-hover hover:underline"><IconHandshake className="h-3.5 w-3.5" />{tr("reports.open_deals_board")}</Link>
            </Panel>
            <Panel title={tr("reports.panel.overdue")}>
              {!d.tasks.overdueList.length ? <p className="py-10 text-center text-[13px] text-muted">{tr("reports.nothing_overdue")}</p> : (
                <ul className="divide-y divide-line text-[13px]">
                  {d.tasks.overdueList.map((t) => (
                    <li key={t.id}><Link to={`/app/tasks?view=list&task=${t.id}`} className="flex items-center gap-2 py-2 hover:text-fg">
                      <span className="font-mono text-[12px] text-subtle">{t.ref}</span><span className="truncate">{t.title}</span>
                      <span className="ml-auto shrink-0 text-[12px] text-warn">{t.due ? new Date(t.due).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" }) : ""}</span>
                      <span className="hidden w-24 shrink-0 truncate text-right text-[12px] text-muted sm:inline">{t.assignee ?? tr("reports.nobody")}</span>
                    </Link></li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}
