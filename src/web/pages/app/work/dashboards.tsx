/**
 * R24.3 Dashboards: a list, and a dashboard as a grid of widget cards (counts, bar, donut and line
 * charts, task lists). Drag a card by its handle to reorder; the order, the name, sharing and the
 * widgets are saved together in one write. Every widget's data comes from one request,
 * GET /api/dashboards/:id/data, computed when it is read. Charts reuse the Reports page's recharts.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { IconArrowDown, IconArrowUp, IconBack, IconClose, IconDashboard, IconEdit, IconGrip, IconMore, IconPlus, IconSparkle, IconTeam, IconTrash, IconShare, IconMail, IconBell, IconUpload } from "@/web/components/ui/icon";
import { moveWidget } from "./dashboard-move";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { useDialogs } from "@/web/components/ui/confirm";
import { Card, EmptyState, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { LoadError } from "@/web/components/load-error-t1g";
import { isServerLoadError } from "@/web/lib/load-errors-t1g";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input } from "@/web/components/ui/input";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import { useConfig, useMe } from "@/web/lib/queries";
import { AlertsDialog, QuestionBuilder, ReportsDialog, ShareDialog, SourcesDialog, type Question, type QuestionResult } from "./dashboards-plus-r91";
import { AddWidgetSheet, CATALOG, isR38, R38WidgetBody, SKELETON_H, WidgetChips, WidgetEmpty, type Chart, type Source, type WidgetSettings, type WidgetType } from "./dashboard-widgets-r38";

export interface Widget extends WidgetSettings { id: string; type: WidgetType; title: string; source: Source; groupBy: string | null; chart: Chart; size: 1 | 2; position: number; question?: Question }
export interface DashboardDoc { id: string; name: string; shared: boolean; mine: boolean; widgets: Widget[]; version: number; updatedAt: string }
interface DashboardRow { id: string; name: string; shared: boolean; mine: boolean; widgetCount: number; updatedAt: string }
interface DataResp { dashboard: DashboardDoc; timeZone: string; weekStart: string; widgets: { id: string; type: WidgetType; data: unknown; error: string | null }[] }

const BRAND = "#0071E3";
const GREYS = ["#0071E3", "#5AC8FA", "#34C759", "#FF9F0A", "#AF52DE", "#FF375F", "#8E8E93", "#64D2FF", "#30B0C7", "#A2845E"];
const axis = { stroke: "var(--color-subtle)", fontSize: 11, tickLine: false, axisLine: false } as const;
const tip = { contentStyle: { background: "var(--color-elevated)", border: "1px solid var(--color-line)", borderRadius: 10, fontSize: 12, color: "var(--color-fg)", boxShadow: "var(--shadow-pop)" }, labelStyle: { color: "var(--color-fg)" }, itemStyle: { color: "var(--color-fg)" }, cursor: { fill: "var(--color-fill)" } } as const;
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
const shortDay = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const hours = (ms: number | null) => (ms == null ? "No replies yet" : ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${(ms / 3_600_000).toFixed(1)} h`);

export const WIDGET_CHOICES: { type: WidgetType; label: string; charts: Chart[] }[] = CATALOG.map(({ type, label, charts }) => ({ type, label, charts }));

const dk = { list: ["dashboards"] as const, one: (id: string) => ["dashboard", id] as const, data: (id: string) => ["dashboard-data", id] as const };

export function DashboardsPage() {
  const { id } = useParams();
  return id ? <DashboardView id={id} /> : <DashboardList />;
}

function DashboardList() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const list = useQuery({ queryKey: dk.list, queryFn: async () => (await api.get<{ dashboards: DashboardRow[] }>("/dashboards")).dashboards });
  const [naming, setNaming] = useState<"blank" | "team" | null>(null);
  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<{ dashboard: DashboardDoc }>("/dashboards", body),
    onSuccess: async (r) => { await qc.invalidateQueries({ queryKey: dk.list }); nav(`/app/dashboards/${r.dashboard.id}`); },
    onError: (e) => showError(e as Error),
  });
  const starter = <Button variant="secondary" onClick={() => setNaming("team")} disabled={create.isPending}><IconSparkle className="h-4 w-4" />Team overview</Button>;
  return (
    <div data-testid="dashboards">
      <PageHeader title="Dashboards" description="Your numbers in one place: tasks by status and person, what is due, work done per week, sprints, goals and mail. Worked out fresh each time you open one."
        actions={<div className="flex gap-2">{starter}<Button onClick={() => setNaming("blank")}><IconPlus className="h-4 w-4" />New dashboard</Button></div>} />
      {list.isPending ? <div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24" />)}</div>
        : list.isError ? <LoadError onRetry={() => void list.refetch()} />
        : !list.data?.length ? (
          <EmptyState icon={<IconDashboard className="h-6 w-6" />} title="No dashboards yet"
            body="Start with Team overview (tasks by status and by person, what is due this week and work done per week), or make your own from the widgets you pick."
            action={<div className="flex justify-center gap-2">{starter}<Button variant="secondary" onClick={() => setNaming("blank")}>New dashboard</Button></div>} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.data.map((d) => (
              <Link key={d.id} to={`/app/dashboards/${d.id}`} data-testid="dashboard-link" className="group">
                <Card className="p-4 transition-shadow group-hover:shadow-pop">
                  <div className="flex items-center gap-2"><IconDashboard className="h-4 w-4 text-brand" /><span className="truncate font-medium">{d.name}</span>
                    {d.shared && <span className="ml-auto inline-flex items-center gap-1 text-[12px] text-muted"><IconTeam className="h-3.5 w-3.5" />Shared</span>}</div>
                  <p className="mt-1.5 text-[12.5px] text-muted">{d.widgetCount === 1 ? "1 widget" : `${d.widgetCount} widgets`}</p>
                </Card>
              </Link>
            ))}
          </div>
        )}
      <NameDialog open={!!naming} title={naming === "team" ? "Create from Team overview" : "New dashboard"} initial={naming === "team" ? "Team overview" : ""} onClose={() => setNaming(null)} onSave={(name) => { create.mutate({ name, ...(naming === "team" ? { starter: "team" } : {}) }); setNaming(null); }} />
    </div>
  );
}

function NameDialog({ open, title, initial, onClose, onSave }: { open: boolean; title: string; initial: string; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(initial);
  useEffect(() => { if (open) setName(initial); }, [open, initial]);
  return (
    <Dialog open={open} onClose={onClose} title={title}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => name.trim() && onSave(name.trim())} disabled={!name.trim()}>Save</Button></>}>
      <Field label="Name">{(f) => <Input {...f} autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) onSave(name.trim()); }} />}</Field>
    </Dialog>
  );
}

function DashboardView({ id }: { id: string }) {
  const { confirm, dialogs } = useDialogs();
  const qc = useQueryClient();
  const nav = useNavigate();
  const tz = zone();
  const doc = useQuery({ queryKey: dk.one(id), queryFn: async () => (await api.get<{ dashboard: DashboardDoc }>(`/dashboards/${id}`)).dashboard });
  const data = useQuery({ queryKey: dk.data(id), queryFn: () => api.get<DataResp>(`/dashboards/${id}/data?tz=${encodeURIComponent(tz)}`), enabled: !!doc.data && !doc.isError, refetchInterval: 60_000 });
  const [order, setOrder] = useState<Widget[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // R91: dashboards plus dialogs (DASHBOARDS_PLUS).
  const plus = !!useConfig().data?.dashboardsPlus;
  const me = useMe();
  const role = me.data?.organization?.role;
  const isAdmin = role === "owner" || role === "admin";
  const [plusOpen, setPlusOpen] = useState<null | "share" | "reports" | "alerts" | "sources" | "question">(null);
  const [alertCard, setAlertCard] = useState<string | null>(null);
  const [editingQ, setEditingQ] = useState<Widget | null>(null);
  useEffect(() => { setOrder(null); }, [doc.data?.version]);
  const widgets = order ?? doc.data?.widgets ?? [];
  const byId = useMemo(() => new Map((data.data?.widgets ?? []).map((w) => [w.id, w])), [data.data]);
  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.patch<{ dashboard: DashboardDoc }>(`/dashboards/${id}`, patch),
    onSuccess: async (r) => {
      qc.setQueryData(dk.one(id), r.dashboard);
      await Promise.all([qc.invalidateQueries({ queryKey: dk.data(id) }), qc.invalidateQueries({ queryKey: dk.list })]);
    },
    onError: (e) => { setOrder(null); showError(e as Error); },
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/dashboards/${id}`),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: dk.list }); nav("/app/dashboards"); },
    onError: (e) => showError(e as Error),
  });
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = widgets.findIndex((w) => w.id === e.active.id), to = widgets.findIndex((w) => w.id === e.over!.id);
    if (from < 0 || to < 0) return;
    const next = arrayMove(widgets, from, to);
    setOrder(next);
    save.mutate({ widgets: next });
  };
  const d = doc.data;
  if (doc.isError) {
    if (isServerLoadError(doc.error)) return <LoadError onRetry={() => void doc.refetch()} />;
    return <EmptyState headingLevel="h1" icon={<IconDashboard className="h-6 w-6" />} title="Dashboard not found" body="It was removed, or it is private to someone else." action={<Link to="/app/dashboards" className="text-brand-hover hover:underline">All dashboards</Link>} />;
  }
  return (
    <div data-testid="dashboard-view">
      {dialogs}
      <Link to="/app/dashboards" className="mb-2 inline-flex items-center gap-1 text-[12.5px] text-muted hover:text-fg"><IconBack className="h-3.5 w-3.5" />Dashboards</Link>
      <PageHeader title={d?.name ?? ""}
        actions={d && <div className="flex flex-wrap items-center gap-3">
          <Switch checked={d.shared} label="Shared with the workspace" disabled={!d.mine} onChange={(v) => save.mutate({ shared: v })} />
          <span className="text-[12.5px] text-muted">{d.shared ? "Shared" : "Only you"}</span>
          {plus && <Button variant="secondary" onClick={() => setPlusOpen("share")}><IconShare className="h-4 w-4" />Share</Button>}
          {plus && <Button variant="secondary" className="hidden sm:inline-flex" onClick={() => { setEditingQ(null); setPlusOpen("question"); }} disabled={widgets.length >= 24}><IconSparkle className="h-4 w-4" />New question</Button>}
          <Button onClick={() => setAdding(true)} disabled={widgets.length >= 24}><IconPlus className="h-4 w-4" />Add widget</Button>
          <Menu trigger={<Button variant="secondary" size="sm" aria-label="More"><IconMore className="h-4 w-4" /></Button>}>
            <MenuItem icon={<IconEdit className="h-4 w-4" />} onSelect={() => setRenaming(true)}>Rename</MenuItem>
            {plus && <MenuItem icon={<IconSparkle className="h-4 w-4" />} onSelect={() => { setEditingQ(null); setPlusOpen("question"); }}>New question</MenuItem>}
            {plus && <MenuItem icon={<IconMail className="h-4 w-4" />} onSelect={() => setPlusOpen("reports")}>Emailed reports</MenuItem>}
            {plus && <MenuItem icon={<IconBell className="h-4 w-4" />} onSelect={() => { setAlertCard(null); setPlusOpen("alerts"); }}>Alerts</MenuItem>}
            {plus && <MenuItem icon={<IconUpload className="h-4 w-4" />} onSelect={() => setPlusOpen("sources")}>Data sources</MenuItem>}
            {(d.mine || isAdmin) && <MenuItem danger icon={<IconTrash className="h-4 w-4" />} onSelect={async () => { if (await confirm({ title: `Remove the dashboard ${d.name}?`, description: "The widgets go with it; your tasks and mail stay as they are.", confirmLabel: "Remove dashboard" })) remove.mutate(); }}>Remove dashboard</MenuItem>}
          </Menu>
        </div>} />
      {!d ? <div className="grid gap-4 md:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-60" />)}</div>
        : !widgets.length ? (
          <EmptyState icon={<IconDashboard className="h-6 w-6" />} title="No widgets yet" body="Add a widget to see a count, a chart or a list. Each one can use a saved view or a project." action={<Button onClick={() => setAdding(true)}><IconPlus className="h-4 w-4" />Add widget</Button>} />
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={widgets.map((w) => w.id)} strategy={rectSortingStrategy}>
              <div className="grid gap-4 md:grid-cols-2" data-testid="widget-grid">
                {widgets.map((w, i) => (
                  <WidgetCard key={w.id} w={w} result={byId.get(w.id)} loading={data.isPending}
                    onMove={(dir) => { const next = moveWidget(widgets, w.id, dir); if (next === widgets) return; setOrder(next); save.mutate({ widgets: next }); }}
                    canUp={i > 0} canDown={i < widgets.length - 1}
                    onEditQuestion={plus && w.type === "question" ? () => { setEditingQ(w); setPlusOpen("question"); } : undefined}
                    onAlert={plus && isNumberCard(w) ? () => { setAlertCard(w.id); setPlusOpen("alerts"); } : undefined}
                    onChange={(patch) => { const next = widgets.map((x) => (x.id === w.id ? { ...x, ...patch } : x)); setOrder(next); save.mutate({ widgets: next }); }}
                    onRemove={() => { const next = widgets.filter((x) => x.id !== w.id); setOrder(next); save.mutate({ widgets: next }); }} />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      <AddWidgetSheet open={adding} onClose={() => setAdding(false)} onAdd={(w) => { setAdding(false); save.mutate({ widgets: [...widgets, w] }); }} />
      {plus && d && <>
        <ShareDialog dashboardId={id} open={plusOpen === "share"} onClose={() => setPlusOpen(null)} />
        <ReportsDialog dashboardId={id} open={plusOpen === "reports"} onClose={() => setPlusOpen(null)} />
        <AlertsDialog dashboardId={id} open={plusOpen === "alerts"} presetCard={alertCard} cards={widgets.filter(isNumberCard).map((w) => ({ id: w.id, title: w.title }))} onClose={() => setPlusOpen(null)} />
        <SourcesDialog open={plusOpen === "sources"} onClose={() => setPlusOpen(null)} />
        <QuestionBuilder open={plusOpen === "question"} onClose={() => setPlusOpen(null)}
          initial={editingQ?.question ? { question: editingQ.question, chart: editingQ.chart, title: editingQ.title } : null}
          renderResult={(chart, r) => <QuestionChart chart={chart} r={r} />}
          onSave={(q) => {
            setPlusOpen(null);
            if (editingQ) save.mutate({ widgets: widgets.map((x) => (x.id === editingQ.id ? { ...x, question: q.question, chart: q.chart, ...(q.title ? { title: q.title } : {}) } : x)) });
            else save.mutate({ widgets: [...widgets, { type: "question", question: q.question, chart: q.chart, ...(q.title ? { title: q.title } : {}) }] });
          }} />
      </>}
      <NameDialog open={renaming} title="Rename dashboard" initial={d?.name ?? ""} onClose={() => setRenaming(false)} onSave={(name) => { setRenaming(false); save.mutate({ name }); }} />
    </div>
  );
}

function WidgetCard({ w, result, loading, onRemove, onMove, onChange, canUp, canDown, onEditQuestion, onAlert }: { onEditQuestion?: () => void; onAlert?: () => void; w: Widget; result?: DataResp["widgets"][number]; loading: boolean; onRemove: () => void; onMove: (dir: -1 | 1) => void; onChange: (patch: Partial<Widget>) => void; canUp: boolean; canDown: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: w.id });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cn(w.size === 2 && "md:col-span-2", isDragging && "z-10 opacity-80")}>
      <Card className="flex h-full flex-col p-4 transition-shadow duration-200 hover:shadow-pop motion-reduce:transition-none" data-testid="widget" data-type={w.type} data-title={w.title}>
        <div className="mb-3 flex items-center gap-1.5">
          <button type="button" {...attributes} {...listeners} aria-label={`Move ${w.title}`} className="-ml-1 inline-flex h-7 w-7 cursor-grab items-center justify-center rounded text-subtle hover:bg-hover hover:text-fg active:cursor-grabbing max-sm:min-h-11 max-sm:min-w-11"><IconGrip className="h-4 w-4" /></button>
          <h2 className="truncate text-[13px] font-semibold">{w.title}</h2>
          <div className="ml-auto flex items-center">
            <Menu trigger={<button type="button" aria-label={`Options for ${w.title}`} className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:bg-hover hover:text-fg max-sm:min-h-11 max-sm:min-w-11"><IconMore className="h-4 w-4" /></button>}>
              {onEditQuestion && <MenuItem icon={<IconEdit className="h-4 w-4" />} onSelect={onEditQuestion}>Edit question</MenuItem>}
              {onAlert && <MenuItem icon={<IconBell className="h-4 w-4" />} onSelect={onAlert}>Alert me</MenuItem>}
              {canUp && <MenuItem icon={<IconArrowUp className="h-4 w-4" />} onSelect={() => onMove(-1)}>Move up</MenuItem>}
              {canDown && <MenuItem icon={<IconArrowDown className="h-4 w-4" />} onSelect={() => onMove(1)}>Move down</MenuItem>}
              <MenuItem danger icon={<IconTrash className="h-4 w-4" />} onSelect={onRemove}>Remove widget</MenuItem>
            </Menu>
            <button type="button" onClick={onRemove} aria-label={`Remove ${w.title}`} className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:bg-hover hover:text-fg max-sm:min-h-11 max-sm:min-w-11"><IconClose className="h-4 w-4" /></button>
          </div>
        </div>
        <WidgetChips w={w} onChange={onChange} />
        <div className="min-h-0 flex-1">
          {loading || !result ? <Skeleton className={SKELETON_H[w.type] ?? "h-40"} /> : result.error ? <p className="py-10 text-center text-[13px] text-muted">{result.error}</p> : <WidgetBody w={w} data={result.data} />}
        </div>
      </Card>
    </div>
  );
}

const Empty = WidgetEmpty;
const Big = ({ value, sub }: { value: string | number; sub?: string }) => (
  <div className="py-6 text-center"><div className="text-4xl font-semibold tabular-nums text-fg" data-testid="widget-number">{value}</div>{sub && <div className="mt-1 text-[12.5px] text-muted">{sub}</div>}</div>
);

function Bars({ rows, x, y, horizontal }: { rows: Record<string, unknown>[]; x: string; y: string; horizontal?: boolean }) {
  return horizontal ? (
    <div className="h-56"><ResponsiveContainer><BarChart data={rows} layout="vertical" margin={{ left: 8, right: 12 }}>
      <CartesianGrid horizontal={false} stroke="var(--color-line)" /><XAxis type="number" {...axis} allowDecimals={false} /><YAxis type="category" dataKey={x} {...axis} width={110} /><Tooltip {...tip} />
      <Bar dataKey={y} name="Tasks" fill={BRAND} radius={[0, 4, 4, 0]} maxBarSize={26} isAnimationActive={false} />
    </BarChart></ResponsiveContainer></div>
  ) : (
    <div className="h-56"><ResponsiveContainer><BarChart data={rows} margin={{ left: -20, right: 8 }}>
      <CartesianGrid vertical={false} stroke="var(--color-line)" /><XAxis dataKey={x} {...axis} interval={0} /><YAxis {...axis} allowDecimals={false} /><Tooltip {...tip} />
      <Bar dataKey={y} name="Tasks" radius={[4, 4, 0, 0]} maxBarSize={40} isAnimationActive={false}>{rows.map((r, i) => <Cell key={i} fill={(r.color as string) || BRAND} />)}</Bar>
    </BarChart></ResponsiveContainer></div>
  );
}

function Donut({ rows }: { rows: { label: string; count: number; color?: string }[] }) {
  const total = rows.reduce((s, r) => s + r.count, 0);
  return (
    <div className="flex h-56 items-center gap-4">
      <div className="relative h-full flex-1"><ResponsiveContainer><PieChart>
        <Pie data={rows} dataKey="count" nameKey="label" innerRadius="58%" outerRadius="86%" paddingAngle={2} stroke="none" isAnimationActive={false}>{rows.map((r, i) => <Cell key={r.label} fill={r.color || GREYS[i % GREYS.length]} />)}</Pie>
        <Tooltip {...tip} />
      </PieChart></ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center"><div className="text-center"><div className="text-2xl font-semibold tabular-nums">{total}</div><div className="text-[11px] text-muted">tasks</div></div></div>
      </div>
      <ul className="w-40 space-y-1.5 text-[12.5px]">{rows.map((r, i) => <li key={r.label} className="flex items-center gap-2"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color || GREYS[i % GREYS.length] }} /><span className="truncate" title={r.label}>{r.label}</span><span className="ml-auto tabular-nums text-muted">{r.count}</span></li>)}</ul>
    </div>
  );
}

function Lines({ rows, x, lines }: { rows: Record<string, unknown>[]; x: string; lines: { key: string; name: string; color: string; dash?: boolean }[] }) {
  return (
    <div className="h-56"><ResponsiveContainer><LineChart data={rows} margin={{ left: -20, right: 12, top: 6 }}>
      <CartesianGrid vertical={false} stroke="var(--color-line)" /><XAxis dataKey={x} {...axis} tickFormatter={shortDay} minTickGap={20} /><YAxis {...axis} allowDecimals={false} /><Tooltip {...tip} labelFormatter={(v) => shortDay(String(v))} />
      {lines.map((l) => <Line key={l.key} type="linear" dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={2} strokeDasharray={l.dash ? "4 4" : undefined} dot={{ r: 2.5, strokeWidth: 0, fill: l.color }} connectNulls={false} isAnimationActive={false} />)}
    </LineChart></ResponsiveContainer></div>
  );
}

function Table({ rows }: { rows: { label: string; value: string | number; muted?: string }[] }) {
  return <ul className="divide-y divide-line text-[13px]">{rows.map((r, i) => <li key={i} className="flex items-center gap-2 py-2"><span className="line-clamp-2 [overflow-wrap:anywhere]" title={r.label}>{r.label}</span>{r.muted && <span className="text-[12px] text-subtle">{r.muted}</span>}<span className="ml-auto tabular-nums text-muted">{r.value}</span></li>)}</ul>;
}

export function WidgetBody({ w, data }: { w: Widget; data: unknown }) {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const d = data as any;
  if (isR38(w.type)) return <>{R38WidgetBody({ w, data })}</>;
  if (w.type === "question") return <QuestionChart chart={w.chart} r={d as QuestionResult} />;
  switch (w.type) {
    case "count": return <Big value={d.value} sub={d.value === d.open ? "all open" : `${d.open} open`} />;
    case "breakdown": {
      const rows = d.groups as { label: string; count: number; color?: string }[];
      if (!rows.length) return <Empty text="No tasks match this widget yet." />;
      if (w.chart === "donut") return <Donut rows={rows} />;
      if (w.chart === "table") return <Table rows={rows.map((r) => ({ label: r.label, value: r.count }))} />;
      return <Bars rows={rows} x="label" y="count" horizontal={w.groupBy === "assignee" || rows.length > 6} />;
    }
    case "due": {
      const list = d.tasks as { id: string; ref: string; title: string; due: string | null; overdue: boolean; assignee: string | null }[];
      return (
        <div>
          <div className="mb-2 grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-fill px-3 py-2"><div className={cn("text-2xl font-semibold tabular-nums", d.overdue && "text-warn")} data-testid="due-overdue">{d.overdue}</div><div className="text-[12px] text-muted">Overdue</div></div>
            <div className="rounded-xl bg-fill px-3 py-2"><div className="text-2xl font-semibold tabular-nums" data-testid="due-week">{d.dueThisWeek}</div><div className="text-[12px] text-muted">Due this week</div></div>
          </div>
          {!list.length ? <Empty text="Nothing is due this week." /> : (
            <ul className="divide-y divide-line text-[13px]">{list.map((t) => (
              <li key={t.id}><Link to={`/app/tasks?view=list&task=${t.id}`} className="flex items-center gap-2 py-2 hover:text-fg">
                <span className="font-mono text-[12px] text-subtle">{t.ref}</span><span className="line-clamp-2 [overflow-wrap:anywhere]" title={t.title}>{t.title}</span>
                <span className={cn("ml-auto shrink-0 text-[12px]", t.overdue ? "text-warn" : "text-muted")}>{t.due ? new Date(t.due).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : ""}</span>
              </Link></li>
            ))}</ul>
          )}
        </div>
      );
    }
    case "completed": {
      const rows = d.weeks as { week: string; count: number }[];
      if (!rows.length) return <Empty text="No weekly data is available." />;
      return <div>
        {!d.total && <p className="mb-2 text-sm text-muted">No tasks completed in the last 8 weeks.</p>}
        {w.chart === "bar" ? <Bars rows={rows.map((r) => ({ ...r, label: shortDay(r.week) }))} x="label" y="count" /> : <Lines rows={rows} x="week" lines={[{ key: "count", name: "Completed", color: BRAND }]} />}
      </div>;
    }
    case "burndown": {
      if (!d.sprint) return <Empty text="No active sprint in this project." />;
      const rows = (d.burndown.days as { date: string; remaining: number | null; ideal: number }[]);
      return <div><p className="mb-1 text-[12.5px] text-muted">{d.sprint.name}: {d.burndown.remaining} of {d.burndown.scope} {d.burndown.unit} left</p><Lines rows={rows} x="date" lines={[{ key: "ideal", name: "Ideal", color: "#8E8E93", dash: true }, { key: "remaining", name: "Remaining", color: BRAND }]} /></div>;
    }
    case "goals": {
      const gs = d.goals as { id: string; name: string; progress: number }[];
      if (!gs.length) return <Empty text="No goals yet. Add them on the Goals page." />;
      return <ul className="space-y-3 text-[13px]">{gs.map((g) => <li key={g.id}><div className="flex justify-between"><span className="truncate" title={g.name}>{g.name}</span><span className="tabular-nums text-muted">{g.progress}%</span></div><div className="mt-1 h-1.5 rounded-full bg-fill"><div className="h-full rounded-full" style={{ width: `${g.progress}%`, background: BRAND }} /></div></li>)}</ul>;
    }
    case "reply_times": {
      const rows = d.rows as { key: string; label: string | null; replied: number; medianFirstResponseMs: number | null; medianResolutionMs: number | null }[];
      if (!rows.length) return <Empty text="No new conversations in the last 30 days." />;
      return <Table rows={rows.map((r) => ({ label: r.label ?? "Nobody", value: hours(r.medianFirstResponseMs), muted: r.medianResolutionMs != null ? `resolved in ${hours(r.medianResolutionMs)}` : undefined }))} />;
    }
    case "mail_volume": {
      if (!d.received && !d.sent) return <Empty text="No mail in the last 14 days." />;
      return <Lines rows={d.days} x="day" lines={[{ key: "received", name: "Received", color: BRAND }, { key: "sent", name: "Sent", color: "#8E8E93" }]} />;
    }
    case "workload": {
      const ps = d.people as { name: string; count: number; load: number; over: boolean }[];
      if (!ps.length) return <Empty text="No open tasks with dates in the next 4 weeks." />;
      if (w.chart === "table") return <Table rows={ps.map((p) => ({ label: p.name, value: `${p.load} ${d.unit}`, muted: `${p.count} tasks` }))} />;
      return <Bars rows={ps.map((p) => ({ label: p.name, count: p.count }))} x="label" y="count" horizontal />;
    }
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

/** R91: a number card is one the alerts can watch: a count, a calculation, or a question with no grouping. */
const isNumberCard = (w: Widget) => w.type === "count" || w.type === "calculation" || (w.type === "question" && !w.question?.groupBy);

/** R91: a question card's answer as a number, bars, a line, a donut or a table. */
export function QuestionChart({ chart, r }: { chart: Chart; r: QuestionResult }) {
  const f = (n: number) => (r.format === "money" ? `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : r.format === "hours" ? `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })} h` : n.toLocaleString(undefined, { maximumFractionDigits: 2 }));
  if (!r || (!r.rows && r.value === null)) return <Empty text="Nothing to show yet." />;
  if (!r.rows) return <Big value={f(r.value ?? 0)} />;
  if (!r.rows.length) return <Empty text="Nothing matches this question yet." />;
  if (chart === "donut") return <Donut rows={r.rows.map((x) => ({ label: x.label, count: x.value }))} />;
  if (chart === "table") return <Table rows={r.rows.map((x) => ({ label: x.label, value: f(x.value) }))} />;
  if (chart === "line") return <Lines rows={r.rows} x="label" lines={[{ key: "value", name: r.label, color: BRAND }]} />;
  return <Bars rows={r.rows} x="label" y="value" horizontal={r.rows.length > 6} />;
}
