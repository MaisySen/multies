import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PHONE_SORTS, parseSortValue, sortValue } from "@/web/lib/task-sort-par1"; // PAR1
import { toast } from "sonner";
import { PhoneFilters } from "@/web/components/phone-filters-r40"; // R40 (MB-209)
import { useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMediaQuery } from "@/web/lib/use-compact";
import { PHONE_QUERY } from "@/web/lib/phone";
import { PhoneTaskList } from "./tasks-phone-r41";
import { SaveViewDialog, TagsDialog, ViewTabs, WorkspaceFieldsDialog } from "./tasks-r84"; // R84
import { GROUP_LABEL, isGroupBy, type GroupBy } from "@/web/lib/task-groups-r84"; // R84
import { IconArchive, IconListTree, IconAssign, IconBoard, IconMore, IconBookmark, IconCalendarDays, IconChevronDown, IconChevronUp, IconClose, IconList, IconMountain, IconPlus, IconSettings2, IconSliders, IconSprint, IconTeam, IconTimeline, IconTrash, IconTag, IconRows, IconZap, type IconComponent } from "@/web/components/ui/icon";

import { SkeletonRows } from "@/web/components/ui/skeleton-rows"; // R30
import { LoadError } from "@/web/components/load-error-t1g"; // T1G (T1-8)
import { retryFailedLoads } from "@/web/lib/load-errors-t1g"; // F13b (MB-320)
import { emptyTasksCopy, hasTaskFilters } from "@/web/lib/empty-states";
import { BoardSkeleton, TasksEmpty } from "./tasks-empty";
import { CalendarSkeleton, PanelListSkeleton, TimelineSkeleton } from "@/web/components/skeletons-r36"; // R36
import { api, ApiError, isTransientError } from "@/web/lib/api";
import { ErrorRetry } from "@/web/components/reconnecting-r40"; // R40 (MB-205)

import { showError } from "@/web/lib/show-error";
import { findDuplicateTasks } from "@/shared/task-dedup";
import { Button } from "@/web/components/ui/button";
import { requireText, useDialogs } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select } from "@/web/components/ui/input";
import { EmptyState, Skeleton, Switch } from "@/web/components/ui/misc";
import { useConfig, useMe } from "@/web/lib/queries"; // R95
import { Menu, MenuItem, MenuLabel } from "@/web/components/ui/menu";
import { Popover } from "@/web/components/ui/popover"; // R75
import { ChipSelect } from "@/web/components/ui/chip-select"; // R79
import { useLayout } from "@/web/lib/layout-prefs"; // R79
import { cn } from "@/web/lib/cn";
import { Board, ColumnComposer, NO_VALUE } from "./board";
import { describeFilter, FieldFilterPicker, FieldsDialog } from "./fields";
import { isComputed, ProjectRollups, taskFields } from "./computed-fields";
import { GuestsDialog } from "./guests";
import { TaskTable } from "./table";
import { TaskPanel } from "./task-panel";
import { useTaskListFocus } from "@/web/lib/commands/use-task-focus";
import { useCommandHandlers } from "@/web/lib/commands/use-commands"; // R34
import { TaskQueryBox } from "./task-query-box"; // R26 (MB-86)
import { EpicsDialog, TYPE_META, TASK_TYPES, TypePicker, type TaskType } from "./task-type";
import { PRIORITY_LABEL, sk, useAssignees, useFields, useProjects, useTaskMutations, useTasks, useViews, useTags, useWorkspaceFields, type CustomField, type SavedView, type Category, type Priority, type Project, type ViewKind, type Task, isAgentLike } from "./data";
import { tone } from "@/web/components/app-bits";
import { isPhoneWidth, pickTaskView, readStoredTaskView, storeTaskView } from "@/web/lib/phone";
import { ShareButton } from "./share-sheet"; // R26 (MB-87)
import { LaneBoard, SWIMLANE_LABEL, assigneeKey, useBoardSettings, type LaneTarget } from "./board-lanes"; // R34 (MB-186)
import { NO_LANE, SWIMLANES, boardViewKeys, lanesFrom, type Swimlanes } from "@/shared/board-lanes";
import { ClashScope } from "./schedule-r38"; // R38: clash badges on list rows and board cards
import { lazyPage } from "@/web/components/lazy-page";
import { ReferencesPanel } from "@/web/components/mentions-td5"; // POL2
import { tr, tl } from "@/web/i18n"; // R104
import { TriageWaiting } from "./triage-waiting-nav1"; // MPT-11 (NAV1 slice 2)

const TaskCalendar = lazyPage(() => import("./calendar"), "TaskCalendar");
const PlannedTimeline = lazyPage(() => import("./timeline-plan-r37"), "default"); // R37: timeline with dependency planning
const SprintsView = lazyPage(() => import("./sprints"), "SprintsView");
const WorkloadView = lazyPage(() => import("./workload"), "WorkloadView");
const MindMapView = lazyPage(() => import("./mindmap-r95"), "MindMapView"); // R95

const BASE_VIEWS: { id: ViewKind; label: string; icon: IconComponent }[] = [
  { id: "board", get label() { return tl("taskview", "Board"); }, icon: IconBoard },
  { id: "list", get label() { return tl("taskview", "List"); }, icon: IconList },
  { id: "calendar", get label() { return tl("taskview", "Calendar"); }, icon: IconCalendarDays },
  { id: "timeline", get label() { return tl("taskview", "Timeline"); }, icon: IconTimeline },
  { id: "sprints", get label() { return tl("taskview", "Sprints"); }, icon: IconSprint },
  { id: "workload", get label() { return tl("taskview", "Workload"); }, icon: IconTeam },
];
const MINDMAP_VIEW: { id: ViewKind; label: string; icon: IconComponent } = { id: "mindmap", get label() { return tl("taskview", "Mind map"); }, icon: IconListTree }; // R95
const FILTER_KEYS = ["q", "assignee", "priority", "label", "status", "type"] as const;

export function TasksPage() {
  const { prompt, confirm, dialogs } = useDialogs();
  const meRole = useMe().data?.organization?.role;
  const isAdmin = meRole === "owner" || meRole === "admin";
  const [params, setParams] = useSearchParams();
  const goTo = useNavigate();
  const projects = useProjects();
  const people = useAssignees();
  const views = useViews();
  const phone = useMediaQuery(PHONE_QUERY);
  // R79: on a desktop the task opens in the side panel beside the view (View menu: Task details), else over the page.
  const desktop = useMediaQuery("(min-width: 1024px)");
  const layoutPrefs = useLayout();
  const dockTask = desktop && layoutPrefs.taskDetails === "side";
  const qc = useQueryClient();
  const { update, create } = useTaskMutations();
  // Phones open the list: a board's second column runs off a narrow screen (dogfood finding).
  // R25 (DF-10): the address, then this device's last pick, then List on phones and Board elsewhere.
  const tasksPlus = !!useConfig().data?.tasksPlus; // R95: the mind map view
  const picked = pickTaskView({ param: params.get("view"), stored: readStoredTaskView(), phone: isPhoneWidth() }) as ViewKind;
  const view: ViewKind = picked === "mindmap" && !tasksPlus ? "list" : picked;
  const VIEWS = tasksPlus ? [...BASE_VIEWS, MINDMAP_VIEW] : BASE_VIEWS;
  const list = projects.data ?? [];
  const spaceId = params.get("unitId") ?? params.get("space") ?? "";
  const spacesQuery = useQuery({
    queryKey: ["spaces"],
    staleTime: 60_000,
    queryFn: async () => (await api.get<{ spaces: { unit: { id: string; name: string; color: string | null } }[] }>("/spaces")).spaces,
  });
  const spacesList = spacesQuery.data ?? [];
  const scopedList = spaceId ? list.filter((p) => p.unitId === spaceId) : list;
  // The board needs one project: by default the one with the most open work.
  const busiest = [...scopedList].sort((a, b) => (b.counts.todo + b.counts.doing) - (a.counts.todo + a.counts.doing))[0];
  const projectId = params.get("project") ?? (view === "board" || view === "sprints" ? busiest?.id : undefined) ?? "";
  const project = list.find((p) => p.id === projectId);
  const openId = params.get("task");
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? undefined])) as Record<(typeof FILTER_KEYS)[number], string | undefined>;
  const statusFilterOptions = [
    { value: "", label: tr("tasks.any") },
    ...(project ? project.statuses.map((status) => ({ value: `id:${status.id}`, label: status.name })) : [
      { value: "todo", label: tr("tasks.to_do") },
      { value: "doing", label: "In progress" },
      { value: "done", label: tr("common.done") },
    ]),
  ];
  // Keep older saved views with category filters usable.
  if (filters.status && !statusFilterOptions.some((option) => option.value === filters.status)) {
    const category = filters.status;
    if (category === "todo" || category === "doing" || category === "done") {
      statusFilterOptions.push({ value: category, label: category === "doing" ? "In progress" : category === "done" ? tr("common.done") : tr("tasks.to_do") });
    }
  }
  const fieldDefs = useFields(projectId || undefined);
  const allFields = fieldDefs.data ?? [];
  const fields = taskFields(allFields); // R24.1: project rollups show in the header, not as columns
  // R84: in the all projects list the workspace fields are the columns, filters and bulk edit fields (their key is the id).
  const wsFields = useWorkspaceFields();
  const listFields: CustomField[] = project ? fields : (wsFields.data ?? []).map((f, i) => ({ id: f.key, projectId: "", name: f.name, type: f.type, options: f.options, position: i }));
  const tagList = useTags();
  const fieldFilters = [...params.entries()].filter(([k]) => k.startsWith("field."));
  // R84: list grouping and sort live in the address (?group=, ?sort=, ?dir=) so a saved view or a shared link keeps them.
  const groupParam = params.get("group");
  const listGroup: GroupBy | null = view === "list" && isGroupBy(groupParam) && (!groupParam.startsWith("field:") || listFields.some((f) => `field:${f.id}` === groupParam)) ? groupParam : null;
  const sortParam = params.get("sort");
  const listSort = sortParam ? { id: sortParam, desc: params.get("dir") === "desc" } : null;
  const activeViewId = params.get("v");
  const [saveOpen, setSaveOpen] = useState(false);
  const manage = params.get("manage");
  const groupField = view === "board" ? fields.find((f) => f.id === params.get("group") && f.type === "select") : undefined;
  const groupEpic = view === "board" && params.get("group") === "epic";
  // R34 (MB-186): swimlanes and WIP limits saved with the board (one read, one write per change).
  const board = useBoardSettings(view === "board" ? projectId || undefined : undefined);
  // R35: a saved view's own lanes (?lanes=) win over the board's setting while it is open.
  const lanesParam = params.get("lanes");
  const lanes = lanesFrom(lanesParam, board.settings.swimlanes);
  const setLanes = (v: Swimlanes) => { if (lanesParam) set({ lanes: v }); else board.save({ swimlanes: v }); };
  const lanesOn = view === "board" && !groupField && !groupEpic && lanes !== "none";
  const [laneCollapse, setLaneCollapse] = useState(0);
  useCommandHandlers({ "board-lanes-collapse": () => { setLaneCollapse((n) => n + 1); } }, lanesOn);
  const setLimit = useCallback((id: string, v: { max?: number | null; min?: number | null }) => board.save({ column: { id, ...v } }), [board]);
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [guestsOpen, setGuestsOpen] = useState(false);
  const [epicsOpen, setEpicsOpen] = useState(false);
  const statusId = filters.status?.startsWith("id:") ? filters.status.slice(3) : undefined;
  const tasks = useTasks({ projectId: projectId || undefined, ...filters, ...(statusId ? { status: undefined, statusId } : {}), ...Object.fromEntries(fieldFilters) }, { enabled: !projects.isPending });
  // R26 (MB-86): values the query box suggests: statuses, labels, people, projects and sprints.
  const sprintList = useQuery({ queryKey: ["sprints-for-query", projectId], enabled: !!projectId, queryFn: async () => (await api.get<{ sprints: { name: string }[] }>(`/sprints?projectId=${projectId}`)).sprints });
  const queryValues = useMemo(() => {
    const list = projects.data ?? [];
    return {
    status: [...new Set(list.flatMap((p) => p.statuses.map((s) => s.name)))],
    label: [...new Set((tasks.data ?? []).flatMap((t) => t.labels))].sort(),
    assignee: (people.data ?? []).map((p) => p.name),
    project: list.map((p) => p.key ?? p.name).filter(Boolean) as string[],
    sprint: (sprintList.data ?? []).map((s) => s.name),
    };
  }, [projects.data, tasks.data, people.data, sprintList.data]);
  const [newTask, setNewTask] = useState<{ statusId?: string } | null>(null);
  // R30: empty views say why and offer the way out (clear the filters, or add the first task).
  const filtered = hasTaskFilters(params.entries(), FILTER_KEYS);
  const clearFilters = () => setParams((p) => { const n = new URLSearchParams(p); for (const k of [...n.keys()]) if ((FILTER_KEYS as readonly string[]).includes(k) || k.startsWith("field.")) n.delete(k); return n; }, { replace: true });
  // R30: ?new=1 (from the command menu) opens New task once projects load.
  const wantsNew = params.get("new") === "1";
  useEffect(() => {
    if (!wantsNew || projects.isPending) return;
    setNewTask({});
    setParams((p) => { const n = new URLSearchParams(p); n.delete("new"); return n; }, { replace: true });
  }, [wantsNew, projects.isPending, setParams]);
  // Round 22: dragging a card between epic columns moves it into that epic (or out of its epic).
  const moveToEpic = useCallback(async (id: string, col: string, position: number) => {
    const t = (tasks.data ?? []).find((x) => x.id === id);
    if (!t) return;
    const from = t.parentId && (tasks.data ?? []).some((x) => x.id === t.parentId && x.type === "epic") ? t.parentId : null;
    const to = col === NO_VALUE ? null : col;
    try {
      if (to && to !== from) await api.post(`/epics/${to}/items`, { ids: [id] });
      else if (!to && from) await api.del(`/epics/${from}/items`, { ids: [id] });
      if (Math.abs(t.position - position) > 1e-9) await api.patch(`/tasks/${id}`, { position });
    } catch (e) { showError(e as Error); }
    void qc.invalidateQueries({ queryKey: ["tasks"] });
  }, [tasks.data, qc]);
  // R34 (MB-186): a drop in a lane board sets the status (column) and the lane's field in one update.
  const moveInLane = useCallback(async (id: string, to: LaneTarget, position: number) => {
    const t = (tasks.data ?? []).find((x) => x.id === id);
    if (!t || !project) return;
    const st = project.statuses.find((s) => s.id === to.col);
    const patch: Record<string, unknown> = { position };
    if (st && st.id !== t.statusId) Object.assign(patch, { statusId: st.id, status: st.category, statusName: st.name });
    const mode = lanes;
    const lane = to.lane === NO_LANE ? null : to.lane;
    if (mode === "assignee") {
      const cur = assigneeKey(t.assignee as never);
      if (cur !== lane) {
        // Sent as assigneeId ("member:<id>", null clears) so the optimistic merge keeps the assignee object the
        // cards render; the object is set here first from the people list.
        patch.assigneeId = lane;
        const p = (people.data ?? []).find((x) => x.id === lane);
        const obj = p ? { type: p.type, id: p.id.split(":")[1], name: p.name, email: p.email } : null;
        for (const [key, list] of qc.getQueriesData<Task[]>({ queryKey: ["tasks"] })) {
          if (Array.isArray(list)) qc.setQueryData<Task[]>(key, list.map((x) => (x.id === id ? { ...x, assignee: obj as Task["assignee"] } : x)));
        }
      }
    } else if (mode === "priority") {
      const cur = t.priority === "none" ? null : t.priority;
      if (cur !== lane) patch.priority = lane ?? "none";
    } else if (mode === "epic") {
      const isEpic = (pid: string | null | undefined) => !!pid && (tasks.data ?? []).some((x) => x.id === pid && x.type === "epic");
      const from = isEpic(t.parentId) ? t.parentId! : null;
      if (from !== lane) {
        try {
          if (lane) await api.post(`/epics/${lane}/items`, { ids: [id] });
          else if (from) await api.del(`/epics/${from}/items`, { ids: [id] });
        } catch (e) { showError(e as Error); return; }
        for (const [key, list] of qc.getQueriesData<Task[]>({ queryKey: ["tasks"] })) {
          if (Array.isArray(list)) qc.setQueryData<Task[]>(key, list.map((x) => (x.id === id ? { ...x, parentId: lane } : x)));
        }
      }
    }
    update.mutate({ id, patch: patch as never });
  }, [tasks.data, project, lanes, update, people.data, qc]);
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  const [saving, setSaving] = useState(false);

  const set = useCallback((patch: Record<string, string | null>) => {
    setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); } return n; }, { replace: true });
  }, [setParams]);
  const open = useCallback((id: string) => set({ task: id }), [set]);
  // W4: the sidebar's New project (and "Start one") link here with ?newProject=1; open the New project dialog once.
  const wantsNewProject = params.get("newProject") === "1";
  useEffect(() => {
    if (!wantsNewProject) return;
    setEditing("new");
    set({ newProject: null });
  }, [wantsNewProject, set]);
  const wantsEditProject = params.get("editProject") === "1";
  useEffect(() => {
    if (!wantsEditProject || !project) return;
    setEditing(project);
    set({ editProject: null });
  }, [wantsEditProject, project, set]);
  const archiveCurrentProject = async (target: Project) => {
    try {
      await api.patch(`/projects/${target.id}`, { archived: true });
      await Promise.all([qc.invalidateQueries({ queryKey: sk.projects }), qc.invalidateQueries({ queryKey: ["tasks"] }), qc.invalidateQueries({ queryKey: ["spaces"] }), qc.invalidateQueries({ queryKey: ["spaces-nav"] })]);
      toast.success(`Archived ${target.name}`);
      if (projectId === target.id) set({ project: null });
    } catch (e) { showError(e as Error); }
  };
  const deleteCurrentProject = async (target: Project) => {
    const n = (target.counts.todo ?? 0) + (target.counts.doing ?? 0) + (target.counts.done ?? 0);
    const detail = n > 0 ? `This deletes "${target.name}" and its ${n} ${n === 1 ? "task" : "tasks"}.` : `This deletes the empty project "${target.name}".`;
    if (!(await confirm({ title: `Delete ${target.name}?`, description: detail, confirmLabel: "Delete project", tone: "danger" }))) return;
    try {
      await api.del(`/projects/${target.id}`);
      await Promise.all([qc.invalidateQueries({ queryKey: sk.projects }), qc.invalidateQueries({ queryKey: ["tasks"] }), qc.invalidateQueries({ queryKey: ["spaces"] }), qc.invalidateQueries({ queryKey: ["spaces-nav"] })]);
      toast.success(`Deleted ${target.name}`);
      setEditing(null);
      if (projectId === target.id) set({ project: null });
    } catch (e) { showError(e as Error); }
  };
  // R31: J/K focus on the visible tasks; S, A, P, L and D act on the focused or open task (lib/commands).
  useTaskListFocus(useMemo(() => (tasks.data ?? []).map((t) => t.id), [tasks.data]), openId);
  const activeFilters = FILTER_KEYS.filter((k) => filters[k]);
  const moreFilterCount = (filters.priority ? 1 : 0) + (filters.type ? 1 : 0); // R75: shown on the Filters button

  // R84: what a saved view keeps: the filters, field filters, and the list's sort and grouping (or the board's lanes and group).
  const viewFilters = () => ({
    ...Object.fromEntries(activeFilters.map((k) => [k, filters[k]!])),
    ...Object.fromEntries(fieldFilters),
    ...(view === "board" ? boardViewKeys(view, lanes, params.get("group")) : {}),
    ...(view === "list" && listGroup ? { group: listGroup } : {}),
    ...(view === "list" && listSort ? { sort: listSort.id, dir: listSort.desc ? "desc" : "asc" } : {}),
  });
  const viewSummary = (): string[] => {
    const out: string[] = [VIEWS.find((v) => v.id === view)?.label ?? view, project?.name ?? "All projects"];
    const n = activeFilters.length + fieldFilters.length;
    if (n) out.push(`${n} ${n === 1 ? "filter" : "filters"}`);
    if (listGroup) out.push(`Grouped by ${groupName(listGroup)}`);
    if (listSort) out.push(`Sorted by ${listSort.id.startsWith("field:") ? listFields.find((f) => `field:${f.id}` === listSort.id)?.name ?? "a field" : listSort.id}`);
    return out;
  };
  const groupOptions = [{ value: "", label: tr("tasks.none") }, ...(["status", "assignee", "priority", "due", "tag"] as const).map((g) => ({ value: g, label: tl("taskgroup", GROUP_LABEL[g]!) })),
    ...(project ? [] : [{ value: "project", label: tl("taskgroup", "Project") }]),
    ...listFields.filter((f) => ["select", "multiselect", "checkbox", "person", "text", "number", "date", "url", "currency"].includes(f.type)).map((f) => ({ value: `field:${f.id}`, label: f.name }))];
  const groupName = (g: string) => (g.startsWith("field:") ? listFields.find((f) => `field:${f.id}` === g)?.name ?? "field" : GROUP_LABEL[g] ?? g).toLowerCase();
  const saveView = async (v: { name: string; shared: boolean; pinned: boolean }) => {
    setSaving(true);
    try {
      const r = await api.post<{ view: SavedView }>("/tasks/views", { name: v.name, view, projectId: projectId || null, shared: v.shared, pinned: v.pinned, filters: viewFilters() });
      await qc.invalidateQueries({ queryKey: sk.views });
      if (r?.view?.id) set({ v: r.view.id });
      toast(`Saved ${v.name}`);
    } finally { setSaving(false); }
  };
  const activeView = (views.data ?? []).find((v) => v.id === activeViewId);
  const updateActiveView = async () => {
    if (!activeView) return;
    try { await api.patch(`/tasks/views/${activeView.id}`, { view, projectId: projectId || null, filters: viewFilters() }); await qc.invalidateQueries({ queryKey: sk.views }); toast(`Updated ${activeView.name}`); }
    catch (e) { showError(e as Error); }
  };
  const applyView = (v: SavedView) => {
    const clear = Object.fromEntries([...FILTER_KEYS.map((k) => [k, null]), ...fieldFilters.map(([k]) => [k, null]), ["lanes", null], ["group", null], ["sort", null], ["dir", null]]);
    const fromView = Object.fromEntries(Object.entries(v.filters).filter(([k]) => (FILTER_KEYS as readonly string[]).includes(k) || k.startsWith("field.") || ["lanes", "group", "sort", "dir"].includes(k)));
    storeTaskView(v.view);
    set({ ...clear, ...fromView, view: v.view, project: v.projectId, v: v.id });
  };
  const editView = async (v: SavedView, patch: Partial<Pick<SavedView, "shared" | "pinned" | "name">>) => {
    try { await api.patch(`/tasks/views/${v.id}`, patch); await qc.invalidateQueries({ queryKey: sk.views }); } catch (e) { showError(e as Error); }
  };
  const renameView = async (v: SavedView) => {
    const name = (await prompt({ title: "Rename view", label: "View name", initial: v.name, confirmLabel: "Rename", validate: requireText("a name") }))?.trim();
    if (name && name !== v.name) await editView(v, { name });
  };
  const deleteView = async (v: SavedView) => {
    if (!(await confirm({ title: `Delete the view ${v.name}?`, description: v.shared ? "It goes for everyone in the workspace. Tasks are not touched." : "Tasks are not touched.", confirmLabel: "Delete view" }))) return;
    try { await api.del(`/tasks/views/${v.id}`); await qc.invalidateQueries({ queryKey: sk.views }); if (activeViewId === v.id) set({ v: null }); } catch (e) { showError(e as Error); }
  };

  if (projects.isError && !projects.data) return <div className="px-4 py-6 sm:px-6 sm:py-8 lg:px-8"><LoadError onRetry={() => Promise.all([projects.refetch(), retryFailedLoads(qc)])} /></div>; // T1G (T1-8); F13b (MB-320): one Retry recovers every failed read on screen
  if (projects.isPending) return <div className="space-y-3 px-4 py-6 sm:px-6 sm:py-8 lg:px-8"><Skeleton className="h-8 w-48" /><Skeleton className="h-64" /></div>;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-4 pt-3 pb-2 sm:px-6 sm:pt-3.5 lg:px-8">
      {dialogs}
      {/* R46: on a phone, title with View and New task on one row, then the project picker with one More menu (no wrapping icon row). */}
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2" data-testid="tasks-header">
        <h1 className="mr-2 large-title max-sm:order-1 max-sm:mr-0 max-sm:min-w-0 max-sm:flex-1 max-sm:truncate">{tr("common.tasks")}</h1>
        <Select aria-label={tr("tasks.project")} value={projectId} onChange={(e) => set({ project: e.target.value || null })} className="h-9 w-auto! min-w-[160px] text-[13px] max-sm:order-3 max-sm:h-11 max-sm:min-w-0 max-sm:flex-1 max-sm:text-[15px]">
          {view !== "board" && view !== "sprints" && <option value="">{tr("tasks.all_projects")}</option>}
          {scopedList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        {spacesList.length > 0 && (
          <ChipSelect label="Space" aria-label="Space filter" active={!!spaceId} value={spaceId} onChange={(e) => set({ unitId: e.target.value || null, space: null, project: null })} className="max-sm:order-3">
            <option value="">All spaces</option>
            {spacesList.map((s) => <option key={s.unit.id} value={s.unit.id}>{s.unit.name}</option>)}
          </ChipSelect>
        )}
        {/* R75: project actions live in one menu on every width (the header was three rows of buttons). */}
        <div className="max-sm:order-3">
          <Menu label={tr("tasks.project_actions")} align="start" trigger={<Button variant="ghost" size="icon" aria-label={tr("tasks.project_actions")} title={tr("tasks.project_actions")} data-testid="project-actions"><IconMore className="h-5 w-5" /></Button>}>
            {project && <MenuItem icon={<IconSettings2 />} onSelect={() => setEditing(project)}>{tr("tasks.project_settings")}</MenuItem>}
            {project && <MenuItem icon={<IconSliders />} onSelect={() => setFieldsOpen(true)}>{tr("tasks.fields")}</MenuItem>}
            {project && <MenuItem icon={<IconAssign />} onSelect={() => setGuestsOpen(true)}>{tr("tasks.guests")}</MenuItem>}
            {project && <MenuItem icon={<IconMountain />} onSelect={() => setEpicsOpen(true)}>{tr("tasks.epics")}</MenuItem>}
            {project && <MenuItem icon={<IconArchive />} onSelect={() => void archiveCurrentProject(project)}>Archive project</MenuItem>}
            {project && isAdmin && <MenuItem danger icon={<IconTrash />} onSelect={() => void deleteCurrentProject(project)}>Delete project</MenuItem>}
            {project && <div className="my-1 border-t border-line" />}
            <MenuItem icon={<IconTag />} onSelect={() => set({ manage: "tags" })}>{tr("tasks.tags")}</MenuItem>
            <MenuItem icon={<IconRows />} onSelect={() => set({ manage: "fields" })}>{tr("tasks.workspace_fields")}</MenuItem>
            <MenuItem icon={<IconZap />} onSelect={() => goTo("/app/automations")}>{tl("nav", "Automations")}</MenuItem>
            <div className="my-1 border-t border-line" />
            <MenuItem icon={<IconPlus />} onSelect={() => setEditing("new")}>{tr("tasks.new_project")}</MenuItem>
          </Menu>
        </div>
        {project && view === "board" && <span className="max-sm:order-3"><ShareButton kind="project_board" targetId={project.id} /></span>}
        <div className="ml-auto flex items-center gap-2 max-sm:order-2">
          {/* R41 (MB-226): on phones the six views fold into one View picker (a bottom sheet). */}
          <Select aria-label={tr("tasks.view")} data-testid="phone-view-select" value={view} onChange={(e) => { const v = e.target.value as ViewKind; storeTaskView(v); set({ view: v }); }} className="h-11! w-auto! min-w-[112px] text-[14px] sm:hidden">
            {VIEWS.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </Select>
          <div role="tablist" aria-label={tr("tasks.view")} className="flex rounded-lg bg-fill p-0.5 max-sm:hidden">
            {VIEWS.map((v) => (
              <button key={v.id} type="button" role="tab" aria-selected={view === v.id} aria-label={v.label} onClick={() => { storeTaskView(v.id); set({ view: v.id }); }}
                className={cn("inline-flex min-h-10 min-w-10 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12.5px] sm:min-h-0 sm:min-w-0", view === v.id ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg")}>
                <v.icon className="h-3.5 w-3.5" /><span className="hidden sm:inline">{v.label}</span>
              </button>
            ))}
          </div>
          <Button onClick={() => setNewTask({})} aria-label={tr("tasks.new_task")} className="min-h-10 min-w-10 sm:min-h-0 sm:min-w-0"><IconPlus className="h-4 w-4" /><span className="hidden min-[400px]:inline">{tr("tasks.new_task")}</span></Button>
        </div>
        <div aria-hidden className="hidden basis-full max-sm:order-2 max-sm:block" />
      </div>

      <div className="shrink-0">
        <ViewTabs views={(views.data ?? []).filter((v) => !v.projectId || !project || v.projectId === project.id)} activeId={activeViewId} onOpen={applyView}
          onAll={() => set({ v: null, ...Object.fromEntries([...FILTER_KEYS.map((k) => [k, null]), ...fieldFilters.map(([k]) => [k, null]), ["group", null], ["sort", null], ["dir", null], ["lanes", null]]) })}
          onEdit={(v, patch) => void editView(v, patch)} onDelete={(v) => void deleteView(v)} onRename={(v) => void renameView(v)} />
        {project && <ProjectRollups projectId={project.id} fields={allFields} />}
        {project && <TriageWaiting projectId={project.id} triageOn={!!project.triage} view={view} />}
      </div>
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2 [&>*]:shrink-0" aria-label={tr("tasks.filters")}>
        <TaskQueryBox compact={phone} value={filters.q ?? ""} onApply={(q) => set({ q })} values={queryValues} />
        <PhoneFilters groups={[
          { key: "assignee", label: tr("common.assignee"), ariaLabel: tr("tasks.assignee_filter"), value: filters.assignee ?? "", onChange: (v) => set({ assignee: v || null }), options: [{ value: "", label: tr("tasks.anyone") }, { value: "me", label: tr("tasks.me") }, { value: "none", label: tr("tasks.nobody") }, ...(people.data ?? []).map((p) => ({ value: p.id, label: p.name }))] },
          { key: "priority", label: tr("common.priority"), value: filters.priority ?? "", onChange: (v) => set({ priority: v || null }), options: [{ value: "", label: tr("tasks.any") }, ...(["urgent", "high", "medium", "low"] as Priority[]).map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))] },
          { key: "status", label: tr("common.status"), ariaLabel: tr("tasks.status_filter"), value: filters.status ?? "", onChange: (v) => set({ status: v || null }), options: statusFilterOptions },
          { key: "type", label: tr("tasks.type"), value: filters.type ?? "", onChange: (v) => set({ type: v || null }), options: [{ value: "", label: tr("tasks.any") }, ...TASK_TYPES.map((k) => ({ value: k, label: TYPE_META[k].label }))] },
          { key: "label", label: tr("tasks.tag"), value: filters.label ?? "", onChange: (v) => set({ label: v || null }), options: [{ value: "", label: tr("tasks.any") }, ...(tagList.data ?? []).map((t) => ({ value: t.name, label: t.name }))] },
          ...(view === "list" ? [{ key: "group", label: tr("tasks.group"), ariaLabel: tr("tasks.group_list_by"), value: listGroup ?? "", onChange: (v: string) => set({ group: v || null }), options: groupOptions }] : []),
          // PAR1: on a computer the list sorts from its column headers; a phone has no headers, so Sort sits with the filters.
          ...(view === "list" ? [{ key: "sort", label: tr("tasks.sort"), value: sortValue(listSort), onChange: (v: string) => set(parseSortValue(v)), options: PHONE_SORTS.map((o) => ({ ...o, label: tl("tasksort", o.label) })) }] : []),
        ]} />
        {/* R79: light toolbar controls that say their setting; colour only when a filter is on. */}
        <ChipSelect label={tr("common.assignee")} aria-label={tr("tasks.assignee_filter")} active={!!filters.assignee} value={filters.assignee ?? ""} onChange={(e) => set({ assignee: e.target.value || null })} className="max-sm:hidden">
          <option value="">{tr("tasks.anyone")}</option><option value="me">{tr("tasks.me")}</option><option value="none">{tr("tasks.nobody")}</option>
          {people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}{isAgentLike(p) ? " (agent)" : ""}</option>)}
        </ChipSelect>
        {view !== "board" && (
          <ChipSelect label={tr("common.status")} aria-label={tr("tasks.status_filter")} active={!!filters.status} value={filters.status ?? ""} onChange={(e) => set({ status: e.target.value || null })} className="max-sm:hidden">
            {statusFilterOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </ChipSelect>
        )}
        {(tagList.data?.length ?? 0) > 0 && (
          <ChipSelect label={tr("tasks.tag")} aria-label={tr("tasks.tag_filter")} active={!!filters.label} value={filters.label ?? ""} onChange={(e) => set({ label: e.target.value || null })} className="max-sm:hidden">
            <option value="">{tr("tasks.any")}</option>
            {tagList.data!.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
          </ChipSelect>
        )}
        {view === "list" && (
          <ChipSelect label={tr("tasks.group")} aria-label={tr("tasks.group_list_by")} data-testid="list-group-select" active={!!listGroup} value={listGroup ?? ""} onChange={(e) => set({ group: e.target.value || null })} className="max-sm:hidden">
            {groupOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </ChipSelect>
        )}
        {/* R75: the filters people reach for less often sit in one Filters panel, so the toolbar stays one row. */}
        <div className="max-sm:hidden">
          <Popover label={tr("tasks.more_filters")} testId="tasks-more-filters" className="w-[22rem]" button={({ open }) => (
            <span className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors", open || moreFilterCount ? "bg-brand-soft text-brand-hover" : "text-muted hover:bg-hover hover:text-fg")}>
              <IconSliders className="h-3.5 w-3.5" />{tr("tasks.filters")}{moreFilterCount ? <span className="ml-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-brand px-1 text-[11px] font-semibold text-white">{moreFilterCount}</span> : null}
            </span>
          )}>
            <div className="grid gap-3">
              {view === "board" && (
                <Field label={tr("common.status")}>{(p) => (
                  <Select {...p} aria-label={tr("tasks.status_filter")} value={filters.status ?? ""} onChange={(e) => set({ status: e.target.value || null })} className="h-9 text-[13px]">
                    {statusFilterOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                )}</Field>
              )}
              <Field label={tr("common.priority")}>{(p) => (
                <Select {...p} value={filters.priority ?? ""} onChange={(e) => set({ priority: e.target.value || null })} className="h-9 text-[13px]">
                  <option value="">{tr("tasks.any_priority")}</option>
                  {(["urgent", "high", "medium", "low"] as Priority[]).map((x) => <option key={x} value={x}>{PRIORITY_LABEL[x]}</option>)}
                </Select>
              )}</Field>
              <Field label={tr("tasks.type")}>{(p) => (
                <Select {...p} value={filters.type ?? ""} onChange={(e) => set({ type: e.target.value || null })} className="h-9 text-[13px]">
                  <option value="">{tr("tasks.any_type")}</option>
                  {TASK_TYPES.map((k) => <option key={k} value={k}>{TYPE_META[k].label}</option>)}
                </Select>
              )}</Field>
              {listFields.length > 0 && <div className="[&_[role=group]]:flex-wrap"><FieldFilterPicker fields={listFields.filter((f) => !isComputed(f))} people={people.data ?? []} onAdd={(id, raw) => set({ [`field.${id}`]: raw })} /></div>}
            </div>
          </Popover>
        </div>
        {fieldFilters.map(([k, v]) => (
          <span key={k} className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-elevated px-2 text-[12.5px]">
            {describeFilter(listFields.find((f) => f.id === k.slice(6)), v, people.data ?? [])}
            <button type="button" aria-label={tr("tasks.remove_this_filter")} onClick={() => set({ [k]: null })} className="-mr-1 grid h-6 w-6 place-items-center rounded text-subtle hover:bg-hover hover:text-fg"><IconClose className="h-3 w-3" /></button>
          </span>
        ))}
        {view === "board" && project && (
          <ChipSelect label={tr("tasks.group")} aria-label={tr("tasks.group_board_by")} active={!!(groupEpic || groupField)} value={groupEpic ? "epic" : groupField?.id ?? ""} onChange={(e) => set({ group: e.target.value || null })}>
            <option value="">{tr("common.status")}</option>
            <option value="epic">{tr("tasks.epic")}</option>
            {fields.filter((f) => f.type === "select").map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </ChipSelect>
        )}
        {view === "board" && project && !groupField && !groupEpic && (
          <ChipSelect label={tr("tasks.lanes")} aria-label={tr("tasks.swimlanes")} data-testid="swimlanes-select" active={lanes !== "none"} value={lanes} onChange={(e) => setLanes(e.target.value as Swimlanes)}>
            {SWIMLANES.map((s) => <option key={s} value={s}>{s === "none" ? "None" : SWIMLANE_LABEL[s]}</option>)}
          </ChipSelect>
        )}
        {(activeFilters.length > 0 || fieldFilters.length > 0) && <Button variant="ghost" size="sm" onClick={() => set(Object.fromEntries([...FILTER_KEYS.map((k) => [k, null]), ...fieldFilters.map(([k]) => [k, null])]))}><IconClose className="h-3.5 w-3.5" />{tr("common.clear")}</Button>}
        <div className="sm:ml-auto"><Menu align="end" trigger={<Button variant="ghost" size="sm" aria-label={tr("tasks.saved_views")} title={tr("tasks.saved_views")}><IconBookmark className="h-3.5 w-3.5" /><span className="max-xl:sr-only">{tr("tasks.saved_views")}</span><IconChevronDown className="h-3.5 w-3.5" /></Button>}>
          <MenuLabel>{tr("tasks.saved_views")}</MenuLabel>
          {(views.data ?? []).map((v) => (
            <MenuItem key={v.id} checked={v.id === activeViewId} onSelect={() => applyView(v)} hint={v.pinned ? "Pinned" : v.shared ? undefined : "Only you"}>{v.name}</MenuItem>
          ))}
          {!views.data?.length && <p className="px-2.5 py-1.5 text-[12.5px] text-subtle">{tr("tasks.none_yet_set_filters_sort_or_grouping_then_save")}</p>}
          <div className="my-1 border-t border-line" />
          {activeView && activeView.canEdit !== false && <MenuItem icon={<IconBookmark />} onSelect={() => void updateActiveView()}>Update {activeView.name}</MenuItem>}
          <MenuItem icon={<IconPlus />} onSelect={() => setSaveOpen(true)}>{saving ? "Saving" : "Save as new view"}</MenuItem>
        </Menu></div>
      </div>

      <SaveViewDialog open={saveOpen} onClose={() => setSaveOpen(false)} onSave={saveView} summary={viewSummary()} />
      <TagsDialog open={manage === "tags"} onClose={() => set({ manage: null })} />
      <WorkspaceFieldsDialog open={manage === "fields"} onClose={() => set({ manage: null })} />
      {project && fieldsOpen && <FieldsDialog projectId={project.id} fields={allFields} open onClose={() => setFieldsOpen(false)} />}
      {project && guestsOpen && <GuestsDialog project={project} onClose={() => setGuestsOpen(false)} />}
      {project && epicsOpen && <EpicsDialog project={project} onClose={() => setEpicsOpen(false)} onOpen={(id) => { setEpicsOpen(false); open(id); }} />}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ClashScope projectId={projectId || undefined} enabled={view === "list" || view === "board"}>{/* R38: one date clash check for the list or board */}
        {!list.length ? (
          <div className="min-h-0 flex-1 overflow-y-auto tasks-scroll pb-4"><EmptyState icon={<IconBoard />} title={tr("tasks.no_projects_yet")} body={tr("tasks.make_a_task_from_any_email_or_start_a_project_yo")} action={<Button onClick={() => setNewTask({})}>{tr("tasks.new_task")}</Button>} /></div>
        ) : tasks.isError && !tasks.data ? (
          <div className="min-h-0 flex-1 overflow-y-auto tasks-scroll pb-4"><LoadError onRetry={() => Promise.all([tasks.refetch(), retryFailedLoads(qc)])} className="rounded-xl border border-line bg-surface" /></div>
        ) : tasks.isPending ? (
          <div className="min-h-0 flex-1 overflow-y-auto tasks-scroll pb-4">{view === "board" && project ? <BoardSkeleton columns={Math.min(project.statuses.length || 4, 5)} /> : <SkeletonRows rows={8} rowHeight={41} label={tr("tasks.loading_tasks")} className="rounded-xl border border-line bg-surface" />}</div>
        ) : !(tasks.data ?? []).length && view !== "workload" && view !== "sprints" && (filtered || view === "list" || (view === "board" && !project)) ? (
          <div className="min-h-0 flex-1 overflow-y-auto tasks-scroll pb-4"><TasksEmpty copy={emptyTasksCopy("list", filtered)} onClear={clearFilters} onNew={() => setNewTask({})} board={view === "board"} /></div>
        ) : lanesOn && project ? (
          <LaneBoard project={project} tasks={tasks.data ?? []} mode={lanes as Exclude<Swimlanes, "none">} projects={list} people={people.data ?? []}
            limits={board.settings.limits} onSetLimit={setLimit} onOpen={open} collapseSignal={laneCollapse}
            onMove={(id, to, position) => void moveInLane(id, to, position)} />
        ) : view === "board" && project ? (
          <Board project={project} limits={board.settings.limits} onSetLimit={setLimit} tasks={tasks.data ?? []} onOpen={open} groupBy={groupField} byEpic={groupEpic} onAdd={(col) => setNewTask(groupField || groupEpic ? {} : { statusId: col })}
            onQuickAdd={async (col, title) => { await create.mutateAsync({ title, projectId: project.id, statusId: col }); await qc.invalidateQueries({ queryKey: ["tasks"] }, { cancelRefetch: true }); }}
            onMove={(id, col, position) => groupEpic
              ? void moveToEpic(id, col, position)
              : groupField
              ? update.mutate({ id, patch: { position, fields: { [groupField.id]: col === NO_VALUE ? null : col } } })
              : update.mutate({ id, patch: { statusId: col, position, status: project.statuses.find((s) => s.id === col)?.category, statusName: project.statuses.find((s) => s.id === col)?.name } })} />
        ) : view === "workload" ? (
          <div className="min-h-0 flex-1 overflow-y-auto tasks-scroll pb-4"><Suspense fallback={<PanelListSkeleton label={tr("tasks.loading_workload")} />}><WorkloadView projectId={projectId || undefined} onOpen={open} /></Suspense></div>
        ) : view === "mindmap" ? (
          <div className="min-h-0 flex-1 overflow-y-auto tasks-scroll pb-4">{project ? <Suspense fallback={<PanelListSkeleton label={tr("tasks.loading_the_mind_map")} />}><MindMapView project={project} onOpen={open} /></Suspense>
            : <EmptyState icon={<IconListTree />} title={tr("tasks.pick_a_project")} body={tr("tasks.the_mind_map_shows_one_project_s_tasks_and_subta")} />}</div>
        ) : view === "sprints" && project ? (
          <div className="min-h-0 flex-1 overflow-y-auto tasks-scroll pb-4"><Suspense fallback={<PanelListSkeleton label={tr("tasks.loading_sprints")} />}><SprintsView project={project} onOpen={open} /></Suspense></div>
        ) : view === "list" || ((view === "board" || view === "sprints") && !project) ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {phone ? <div className="min-h-0 flex-1 overflow-y-auto pb-2"><PhoneTaskList tasks={tasks.data ?? []} projects={list} onOpen={open} groupBy={listGroup} fields={listFields} people={people.data ?? []} sort={listSort} /></div> /* R41 (MB-226) */
              : <TaskTable tasks={tasks.data ?? []} projects={list} onOpen={open} fields={listFields} people={people.data ?? []} projectId={projectId || undefined} onAdd={() => setNewTask({})}
                groupBy={listGroup} sort={listSort} onSort={(next) => set({ sort: next?.id ?? null, dir: next ? (next.desc ? "desc" : "asc") : null })} />}
            {/* R42: the board's rapid add at the foot of the list; into the picked project, else the first one. */}
            {(project ?? list[0]) && <div className="shrink-0"><ColumnComposer variant="list" title={(project ?? list[0])!.name}
              onQuickAdd={async (title) => { await create.mutateAsync({ title, projectId: (project ?? list[0])!.id }); await qc.invalidateQueries({ queryKey: ["tasks"] }, { cancelRefetch: true }); }} /></div>}
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto tasks-scroll pb-4">
            <Suspense fallback={view === "calendar" ? <CalendarSkeleton label={tr("tasks.loading_the_task_calendar")} /> : <TimelineSkeleton />}>
              {view === "calendar"
                ? <TaskCalendar tasks={tasks.data ?? []} onOpen={open} onDue={(id, due) => update.mutate({ id, patch: { due } })} />
                : <PlannedTimeline tasks={tasks.data ?? []} projectId={projectId || undefined} onOpen={open} onAdd={() => setNewTask({})} onDates={(id, start, due) => update.mutate({ id, patch: { start, due } })} />}
            </Suspense>
          </div>
        )}
        </ClashScope>
      </div>

      {openId && <TaskPanel id={openId} onClose={() => set({ task: null })} docked={dockTask} />}
      {newTask && <NewTaskDialog projects={list} projectId={projectId || list[0]?.id} statusId={newTask.statusId} existingTasks={tasks.data} onClose={() => setNewTask(null)}
        onCreate={async (body, more) => { const r = await create.mutateAsync(body); if (more) { toast.success(`Added ${r.task.ref}`); return; } setNewTask(null); open(r.task.id); }} />}
      {editing && <ProjectDialog project={editing === "new" ? null : editing} defaultUnitId={spaceId || null} isAdmin={isAdmin} onArchive={archiveCurrentProject} onDelete={deleteCurrentProject} onClose={() => setEditing(null)} onSaved={(p) => { setEditing(null); set({ project: p.id }); }} />}
    </div>
  );
}

// F13b (MB-306): My Work opens the same dialog in place.
export function NewTaskDialog({ projects, projectId, statusId, existingTasks, onClose, onCreate }: { projects: Project[]; projectId?: string; statusId?: string; existingTasks?: Task[]; onClose: () => void; onCreate: (b: Record<string, unknown>, more: boolean) => Promise<void> }) {
  const qc = useQueryClient();
  const people = useAssignees();
  const [title, setTitle] = useState("");
  const [pid, setPid] = useState(projectId ?? "");
  const [sid, setSid] = useState(statusId ?? "");
  const [assignee, setAssignee] = useState("");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState<Priority>("none");
  const [type, setType] = useState<TaskType>("task");
  const [busy, setBusy] = useState(false);
  const p = projects.find((x) => x.id === pid);
  const titleRef = useRef<HTMLInputElement>(null);
  const dupCandidates = useMemo(() => {
    if (existingTasks?.length) return existingTasks;
    const cached = qc.getQueriesData<Task[]>({ queryKey: ["tasks"] });
    return cached.flatMap(([, rows]) => (Array.isArray(rows) ? rows : []));
  }, [existingTasks, qc]);
  const duplicateHints = useMemo(() => findDuplicateTasks(title, dupCandidates), [title, dupCandidates]);
  // R40 (MB-208): "Add another" keeps the dialog open with the same project, column and fields, clears the title and
  // puts the cursor back, so five tasks in a row is type, Enter, type, Enter. Plain Create task opens the new task.
  const [keepGoing, setKeepGoing] = useState(!!statusId);
  const submit = async (more = keepGoing) => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      await onCreate({ title, projectId: pid || undefined, statusId: sid || undefined, assignee: assignee || null, due: due || null, priority, type }, more);
      if (more) { setTitle(""); requestAnimationFrame(() => titleRef.current?.focus()); }
    } catch (e) { showError(e as Error); } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose} title={tr("tasks.new_task")} footer={<>
      <label className="mr-auto inline-flex min-h-10 cursor-pointer items-center gap-2 text-[13px] text-muted"><input type="checkbox" className="h-4 w-4 accent-[var(--color-brand)]" checked={keepGoing} onChange={(e) => setKeepGoing(e.target.checked)} />{tr("tasks.add_another")}</label>
      <Button variant="secondary" onClick={onClose}>{keepGoing ? "Done" : "Cancel"}</Button><Button loading={busy} disabled={!title.trim()} onClick={() => void submit()}>{keepGoing ? "Add task" : "Create task"}</Button></>}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
        <Field label={tr("common.title")}>{(f) => <Input {...f} ref={titleRef} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tr("tasks.what_needs_doing")}
          // Enter in the title adds the task: the form has more than one text field since R67 (dates are text fields), so
          // the browser no longer submits it on Enter by itself.
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} />}</Field>
        {duplicateHints.length > 0 && (
          <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[12px] text-fg" data-testid="task-dedup-hint">
            <span className="font-medium">Possible similar task{duplicateHints.length > 1 ? "s" : ""}: </span>
            {duplicateHints.map((d, idx) => (
              <span key={d.id}>{idx > 0 ? ", " : ""}{d.ref ? `${d.ref} ` : ""}{d.title}</span>
            ))}
          </div>
        )}
        <TypePicker value={type} onChange={setType} />
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("tasks.project")}>{(f) => <Select {...f} value={pid} onChange={(e) => { setPid(e.target.value); setSid(""); }}>{projects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>
          <Field label={tr("common.status")}>{(f) => <Select {...f} value={sid} onChange={(e) => setSid(e.target.value)}><option value="">{p?.statuses[0]?.name ?? "First status"}</option>{p?.statuses.slice(1).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}</Field>
          <Field label={tr("common.assignee")}>{(f) => <Select {...f} value={assignee} onChange={(e) => setAssignee(e.target.value)}><option value="">{tr("tasks.nobody")}</option>{people.data?.map((x) => <option key={x.id} value={x.id}>{x.name}{x.type === "agent" ? " (agent)" : ""}</option>)}</Select>}</Field>
          <Field label={tr("tasks.due")}>{(f) => <Input {...f} type="date" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
          <Field label={tr("common.priority")}>{(f) => <Select {...f} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>{(Object.keys(PRIORITY_LABEL) as Priority[]).map((x) => <option key={x} value={x}>{PRIORITY_LABEL[x]}</option>)}</Select>}</Field>
        </div>
      </form>
    </Dialog>
  );
}

type ProjectTemplate = "simple" | "kanban" | "sprint";
const PROJECT_TEMPLATES: { id: ProjectTemplate; label: string; hint: string; icon: React.ReactNode }[] = [
  { id: "simple", label: "Simple", hint: "To do and Done", icon: <IconList className="h-4 w-4" /> },
  { id: "kanban", label: "Kanban", hint: "A board in three columns", icon: <IconBoard className="h-4 w-4" /> },
  { id: "sprint", label: "Sprint", hint: "Backlog to review", icon: <IconSprint className="h-4 w-4" /> },
];
export function templateStatuses(t: ProjectTemplate): { id: string; name: string; category: Category; color: string; position: number }[] {
  const rows: [string, Category, string][] = t === "simple"
    ? [["To do", "todo", "#8a8f98"], ["Done", "done", "#22c55e"]]
    : t === "sprint"
      ? [["Backlog", "todo", "#6e6e73"], ["To do", "todo", "#8a8f98"], ["In progress", "doing", "#3b82f6"], ["In review", "doing", "#a855f7"], ["Done", "done", "#22c55e"]]
      : [["To do", "todo", "#8a8f98"], ["In progress", "doing", "#3b82f6"], ["Done", "done", "#22c55e"]];
  return rows.map(([name, category, color], position) => ({ id: "", name, category, color, position }));
}

const SWATCHES: { color: string; label: string }[] = [
  { color: "#8e8e93", label: "Grey" },
  { color: "#5b7fa6", label: "Blue" },
  { color: "#4f8a8b", label: "Teal" },
  { color: "#5e8c61", label: "Green" },
  { color: "#a3824a", label: "Amber" },
  { color: "#a65e5e", label: "Red" },
  { color: "#7d6b9e", label: "Purple" },
  { color: "#6e6e73", label: "Dark grey" },
];

function ProjectDialog({ project, defaultUnitId = null, isAdmin = false, onArchive, onDelete, onClose, onSaved }: { project: Project | null; defaultUnitId?: string | null; isAdmin?: boolean; onArchive?: (p: Project) => Promise<void>; onDelete?: (p: Project) => Promise<void>; onClose: () => void; onSaved: (p: Project) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(project?.name ?? "");
  const [unitId, setUnitId] = useState(project?.unitId ?? defaultUnitId ?? "");
  const spacesQ = useQuery({
    queryKey: ["spaces"],
    staleTime: 60_000,
    queryFn: async () => (await api.get<{ spaces: { unit: { id: string; name: string } }[] }>("/spaces")).spaces,
  });
  // R33: the key is editable; a key another project uses (any case) is refused inline under the field.
  const [key, setKey] = useState(project?.key ?? "");
  const [keyError, setKeyError] = useState<string | null>(null);
  // R40 (MB-211): a new project starts from a template (name plus one choice); statuses, key and triage sit under
  // Customize. Project settings for an existing project show everything, as before.
  const [template, setTemplate] = useState<ProjectTemplate>("kanban");
  const [customize, setCustomize] = useState(!!project);
  const [statuses, setStatuses] = useState(project?.statuses.map((s) => ({ ...s })) ?? templateStatuses("kanban"));
  const pickTemplate = (t: ProjectTemplate) => { setTemplate(t); setStatuses(templateStatuses(t)); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // R21: tasks from mail rules, forms, the API and AI apps wait in Triage for this project.
  // R32: on by default for a new project (existing projects keep what they have). AIS1: the server defaults it too.
  const [triage, setTriage] = useState(project ? !!(project as Project & { triage?: boolean }).triage : true);
  const move = (i: number, d: number) => setStatuses((s) => { const n = [...s]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); return n; });
  const valid = useMemo(() => name.trim() && statuses.length && statuses.some((s) => s.category === "done") && statuses.every((s) => s.name.trim()), [name, statuses]);
  const [failure, setFailure] = useState<unknown>(null);
  const save = async () => {
    setBusy(true); setError(null); setKeyError(null); setFailure(null);
    const k = key.trim().toUpperCase();
    const body = { name, unitId: unitId || null, ...(k && k !== project?.key ? { key: k } : {}), statuses: statuses.map((s) => ({ ...(s.id ? { id: s.id } : {}), name: s.name, category: s.category, color: s.color })) };
    try {
      const r = project ? await api.patch<{ project: Project }>(`/projects/${project.id}`, { ...body, triage }) : await api.create<{ project: Project }>("/projects", { ...body, triage });
      await qc.invalidateQueries({ queryKey: sk.projects }); await qc.invalidateQueries({ queryKey: ["tasks"] }); await qc.invalidateQueries({ queryKey: ["spaces"] });
      onSaved(r.project);
    } catch (e) {
      if (e instanceof ApiError && e.code === "key_taken") setKeyError(e.message);
      else if (isTransientError(e)) setFailure(e); // R40 (MB-205): not a field error, a calm line with Retry
      else setError((e as Error).message);
    } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose} title={project ? "Project settings" : "New project"} description={project || customize ? "Statuses are the board's columns. Each belongs to a group: to do, doing or done." : "Pick how work moves. You can change it any time."}
      footer={<>
        {project && (
          <div className="mr-auto flex items-center gap-1.5">
            {onArchive && <Button variant="ghost" size="sm" onClick={() => void onArchive(project)}><IconArchive className="h-3.5 w-3.5" />Archive</Button>}
            {isAdmin && onDelete && <Button variant="danger" size="sm" data-testid="delete-project-btn" onClick={() => void onDelete(project)}><IconTrash className="h-3.5 w-3.5" />Delete project</Button>}
          </div>
        )}
        <Button variant="secondary" onClick={onClose}>{tr("common.cancel")}</Button>
        <Button loading={busy} disabled={!valid} onClick={save}>{project ? "Save" : "Create project"}</Button>
      </>}>
      <div className="space-y-4">
        <Field label={tr("common.name")} error={error ?? undefined}>{(f) => <Input {...f} value={name} onChange={(e) => setName(e.target.value)} placeholder="Client onboarding" autoFocus />}</Field>
        {(spacesQ.data?.length ?? 0) > 0 && (
          <Field label="Team space (optional)">{(f) => (
            <Select {...f} value={unitId} onChange={(e) => setUnitId(e.target.value)}>
              <option value="">Workspace-wide project</option>
              {spacesQ.data!.map((s) => <option key={s.unit.id} value={s.unit.id}>{s.unit.name}</option>)}
            </Select>
          )}</Field>
        )}
        <ErrorRetry error={failure} onRetry={save} retrying={busy} />
        {!project && (
          <div role="radiogroup" aria-label={tr("tasks.template")} className="grid grid-cols-3 gap-2">
            {PROJECT_TEMPLATES.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={template === t.id} onClick={() => pickTemplate(t.id)} data-testid={`template-${t.id}`}
                className={cn("flex min-h-[88px] flex-col items-start gap-1.5 rounded-xl border p-3 text-left transition-[border-color,box-shadow,background-color] duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                  template === t.id ? "border-brand bg-brand/5 shadow-[0_0_0_1px_var(--color-brand,#0071E3)]" : "border-line bg-surface hover:border-line-strong")}>
                <span className={cn("grid h-7 w-7 place-items-center rounded-lg", template === t.id ? "bg-brand text-white" : "bg-elevated text-muted")}>{t.icon}</span>
                <span className="text-[13px] font-semibold leading-tight">{t.label}</span>
                <span className="text-[11.5px] leading-snug text-muted">{t.hint}</span>
              </button>
            ))}
          </div>
        )}
        {!project && (
          <button type="button" onClick={() => setCustomize((v) => !v)} aria-expanded={customize} className="inline-flex min-h-9 items-center gap-1.5 text-[13px] font-medium text-brand-hover hover:underline">
            {customize ? <IconChevronUp className="h-4 w-4" /> : <IconChevronDown className="h-4 w-4" />}Customize
          </button>
        )}
        {customize && <>
        <Field label="Key" hint={keyError ? undefined : "Shown before task numbers, like OPS-12. Letters and digits, up to 6."} error={keyError ?? undefined}>{(f) => <Input {...f} value={key} maxLength={6} onChange={(e) => { setKey(e.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase()); setKeyError(null); }} placeholder={project ? "" : "Made from the name"} className="w-32 font-mono uppercase" data-testid="project-key" />}</Field>
        <div>
          <p className="mb-2 text-[13px] font-medium">{tr("tasks.statuses")}</p>
          <ul className="space-y-2">
            {statuses.map((s, i) => (
              <li key={i} className="flex items-center gap-2">
                <Menu align="start" trigger={<button type="button" className="h-5 w-5 shrink-0 rounded-full border border-line-strong" style={{ background: tone(s.color) }} aria-label={`Colour for ${s.name}`} />}>
                  <div className="flex gap-1 p-2">{SWATCHES.map((c) => <button key={c.color} type="button" className="h-5 w-5 rounded-full" style={{ background: c.color }} aria-label={c.label} onClick={() => setStatuses((x) => x.map((y, j) => (j === i ? { ...y, color: c.color } : y)))} />)}</div>
                </Menu>
                <Input aria-label={tr("tasks.status_name")} value={s.name} onChange={(e) => setStatuses((x) => x.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} className="h-8 text-[13px]" />
                <Select aria-label={tr("tasks.status_group")} value={s.category} onChange={(e) => setStatuses((x) => x.map((y, j) => (j === i ? { ...y, category: e.target.value as Category } : y)))} className="h-8 w-28! text-[13px]">
                  <option value="todo">{tr("tasks.to_do")}</option><option value="doing">{tr("tasks.doing")}</option><option value="done">{tr("common.done")}</option>
                </Select>
                <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-1 text-subtle hover:text-fg disabled:opacity-30" aria-label={tr("tasks.move_up")}><IconChevronUp className="h-4 w-4" /></button>
                <button type="button" disabled={i === statuses.length - 1} onClick={() => move(i, 1)} className="rounded p-1 text-subtle hover:text-fg disabled:opacity-30" aria-label={tr("tasks.move_down")}><IconChevronDown className="h-4 w-4" /></button>
                <button type="button" disabled={statuses.length <= 1} onClick={() => setStatuses((x) => x.filter((_, j) => j !== i))} className="rounded p-1 text-subtle hover:text-bad disabled:opacity-30" aria-label={`Remove ${s.name}`}><IconTrash className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => setStatuses((x) => [...x.slice(0, -1), { id: "", name: "", category: "doing", color: "#a855f7", position: x.length }, ...x.slice(-1)])}><IconPlus className="h-3.5 w-3.5" />{tr("tasks.add_status")}</Button>
          {project && <p className="mt-2 text-[12px] text-subtle">{tr("tasks.removing_a_status_moves_its_tasks_to_the_first_s")}</p>}
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
          <div><div className="text-[13px] font-medium">{tr("tasks.send_to_triage")}</div><div className="text-[12px] text-muted">{tr("tasks.triage_switch_hint")}</div></div>
          <Switch checked={triage} onChange={setTriage} label={tr("tasks.send_to_triage")} />
        </div>
        </>}
      </div>
      {/* POL2 (HANDOVER item 6): what mentions this project and what it mentions, read with the same TD5 rules (a
          record the viewer cannot open shows no title). Existing projects only. */}
      {project && <ReferencesPanel type="project" id={project.id} className="mt-5" />}
    </Dialog>
  );
}

/** R84: the full task page (/app/tasks/OPS-12): the same task view as the side panel, in two columns, with a link back. */
export function TaskPageRoute() {
  const { ref = "" } = useParams();
  const navigate = useNavigate();
  return (
    <div className="mx-auto w-full max-w-[1200px]">
      <h1 className="sr-only">Task {ref.toUpperCase()}</h1>
      <TaskPanel id={ref} page onClose={() => navigate("/app/tasks")} />
    </div>
  );
}
