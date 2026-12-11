import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import Animated, { LinearTransition } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, EmptyState, Icon, IconButton, LargeTitle, Loading, Segmented } from "@/components/ui";
import { AmbientAurora, GlassSurface } from "@/components/aurora";
import { TabSwipeHost } from "@/components/tab-swipe";
import { AnimatedCheck, MotionSheet, SpringPressable, useAnimatedScrollHeader } from "@/components/motion";

type TaskSection = { title: string; data: Task[] };
const AnimatedSectionList = Animated.createAnimatedComponent(SectionList) as unknown as typeof SectionList<Task, TaskSection>;
import { NotificationBell } from "@/components/notification-bell";
import { Sheet } from "@/components/mpar3-ui";
import { TaskActions, type TaskActionField } from "@/components/task-actions";
import { TimerChip } from "@/components/timer";
import { useAssignees, useProjects, useTaskMutations, useTasks } from "@/lib/queries";
import {
  filterTasksBySpace,
  type BulkTaskPatch,
  type ProjectStatus,
  type ProjectWithMeta,
  type SavedTaskView,
} from "@/lib/mpar5";
import {
  useBulkTaskMutations,
  useSavedTaskViewMutations,
  useSavedTaskViews,
  useSpaces,
  useSprints,
} from "@/lib/mpar5-queries";
import {
  PRIORITIES,
  STATUSES,
  dueLabel,
  moveLabel,
  nextStatus,
  sortTasks,
  type Task,
} from "@/lib/tasks";
import { kv } from "@/lib/kv";
import { findMobileDuplicateTasks } from "@/lib/task-dedup";
import { loadLastQuery, normaliseQuery, QUERY_SUGGESTIONS, queryErrorText, saveLastQuery, toggleTerm } from "@/lib/task-query";
import { haptic, success, tick, warning } from "@/lib/haptics";
import { useReduceMotion } from "@/lib/motion";
import { tr } from "@/i18n";
import type { Priority, TaskQuery, TaskStatus } from "@/api/types";
import { colors, font, radius, shadow, space, TOUCH } from "@/theme";

type ViewMode = "list" | "board";
type QuickFilter = "all" | "open" | "urgent" | "overdue" | "unassigned";
type GroupBy = "none" | "status" | "priority" | "project";
type SortBy = "default" | "due" | "priority" | "title";

const PRIORITY_COLOR: Record<Priority, string> = {
  urgent: colors.bad,
  high: colors.warn,
  medium: colors.brand,
  low: colors.muted,
  none: colors.subtle,
};

const QUICK_FILTERS: { id: QuickFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "urgent", label: "Urgent only" },
  { id: "overdue", label: "Overdue" },
  { id: "unassigned", label: "Unassigned" },
];

const GROUP_OPTIONS: { id: GroupBy; label: string }[] = [
  { id: "status", label: "Status" },
  { id: "priority", label: "Priority" },
  { id: "project", label: "Project" },
  { id: "none", label: "Flat list" },
];

const SORT_OPTIONS: { id: SortBy; label: string }[] = [
  { id: "default", label: "Default" },
  { id: "due", label: "Due date" },
  { id: "priority", label: "Priority" },
  { id: "title", label: "Title" },
];

const todayIsoDay = () => new Date().toISOString().slice(0, 10);

function showAlert(title: string, body?: string) {
  if (Platform.OS === "web") globalThis.alert?.(body ? `${title}\n${body}` : title);
  else Alert.alert(title, body);
}

function confirmAction(title: string, body: string, actionLabel: string, onConfirm: () => void) {
  if (Platform.OS === "web") {
    const ok = typeof window !== "undefined" && typeof window.confirm === "function" ? window.confirm(`${title}\n\n${body}`) : false;
    if (ok) onConfirm();
    return;
  }
  Alert.alert(title, body, [
    { text: "Cancel", style: "cancel" },
    { text: actionLabel, style: "destructive", onPress: onConfirm },
  ]);
}

export default function TasksScreen() {
  const params = useLocalSearchParams<{ projectId?: string; spaceId?: string }>();
  const insets = useSafeAreaInsets();
  const collapse = useAnimatedScrollHeader();

  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [spaceId, setSpaceId] = useState<string | null>(params.spaceId ?? null);
  const [projectId, setProjectId] = useState<string | null>(params.projectId ?? null);
  const [sprintFilter, setSprintFilter] = useState<string | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false);

  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [groupBy, setGroupBy] = useState<GroupBy>("status");
  const [sortBy, setSortBy] = useState<SortBy>("default");

  const [draftQuery, setDraftQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);

  const [inlineTitle, setInlineTitle] = useState("");
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [newViewName, setNewViewName] = useState("");

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkSheet, setBulkSheet] = useState<"status" | "priority" | "assignee" | null>(null);

  const [menuTask, setMenuTask] = useState<Task | null>(null);
  const [actionField, setActionField] = useState<TaskActionField | null>(null);

  useEffect(() => {
    setProjectId(params.projectId || null);
    setSpaceId(params.spaceId || null);
    setSprintFilter(null);
  }, [params.projectId, params.spaceId]);

  useEffect(() => {
    loadLastQuery(kv()).then((saved) => {
      if (saved) { setDraftQuery(saved); setActiveQuery(saved); setSearchOpen(true); }
    }).catch(() => {});
  }, []);

  const spacesQ = useSpaces();
  const projectsQ = useProjects();
  const assigneesQ = useAssignees();
  const allProjects = useMemo(() => (projectsQ.data ?? []) as ProjectWithMeta[], [projectsQ.data]);

  const visibleProjects = useMemo(
    () => (spaceId ? allProjects.filter((p) => p.unitId === spaceId) : allProjects),
    [allProjects, spaceId],
  );

  const effectiveProjectId = spaceId && projectId && !visibleProjects.some((p) => p.id === projectId) ? null : projectId;
  const effectiveSprintFilter = effectiveProjectId ? sprintFilter : null;

  const activeProject = useMemo(
    () => (effectiveProjectId ? allProjects.find((p) => p.id === effectiveProjectId) ?? null : null),
    [allProjects, effectiveProjectId],
  );

  const sprintsQ = useSprints(effectiveProjectId);
  const projectSprints = useMemo(
    () => (effectiveProjectId ? (sprintsQ.data ?? []).filter((s) => s.projectId === effectiveProjectId) : []),
    [sprintsQ.data, effectiveProjectId],
  );

  const viewsQ = useSavedTaskViews(effectiveProjectId);
  const viewMut = useSavedTaskViewMutations();
  const { update, create } = useTaskMutations();
  const bulkMut = useBulkTaskMutations();

  const apiFilter = useMemo<TaskQuery>(() => {
    const f: TaskQuery & { sprintId?: string } = {};
    if (effectiveProjectId) f.projectId = effectiveProjectId;
    if (effectiveProjectId && effectiveSprintFilter) f.sprintId = effectiveSprintFilter;
    if (quickFilter === "unassigned") f.assignee = "none";
    if (activeQuery) f.q = activeQuery;
    return f;
  }, [effectiveProjectId, effectiveSprintFilter, quickFilter, activeQuery]);

  const tasksQ = useTasks(apiFilter);
  const rawTasks = useMemo(() => tasksQ.data ?? [], [tasksQ.data]);
  const quickAddDupes = useMemo(() => findMobileDuplicateTasks(inlineTitle, rawTasks).slice(0, 2), [inlineTitle, rawTasks]);

  const scopedAll = useMemo(() => filterTasksBySpace(rawTasks, allProjects, spaceId), [rawTasks, allProjects, spaceId]);
  const totalCount = scopedAll.length;
  const doneCount = useMemo(() => scopedAll.filter((t) => t.status === "done").length, [scopedAll]);
  const progressPct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;

  const tasks = useMemo(() => {
    let list = scopedAll;
    const today = todayIsoDay();
    if (quickFilter === "open") list = list.filter((t) => t.status !== "done");
    else if (quickFilter === "urgent") list = list.filter((t) => t.priority === "urgent" && t.status !== "done");
    else if (quickFilter === "overdue") list = list.filter((t) => t.status !== "done" && !!t.due && t.due.slice(0, 10) < today);

    if (sortBy === "default") return sortTasks(list);
    if (sortBy === "title") return [...list].sort((a, b) => a.title.localeCompare(b.title));
    if (sortBy === "due") return [...list].sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
    const prioRank: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
    return [...list].sort((a, b) => prioRank[a.priority] - prioRank[b.priority]);
  }, [scopedAll, quickFilter, sortBy]);

  const knownLabels = useMemo(() => [...new Set(rawTasks.flatMap((t) => t.labels))], [rawTasks]);
  const projectMap = useMemo(() => new Map(allProjects.map((p) => [p.id, p])), [allProjects]);

  const groupedSections = useMemo(() => {
    if (groupBy === "none") return null;
    if (groupBy === "status") {
      if (activeProject?.statuses?.length) {
        return activeProject.statuses
          .map((s) => ({
            title: s.name,
            data: tasks.filter((t) => (t.statusId ? t.statusId === s.id : t.status === s.category)),
          }))
          .filter((sec) => sec.data.length > 0);
      }
      return STATUSES.map((s) => ({
        title: s.label,
        data: tasks.filter((t) => t.status === s.id),
      })).filter((sec) => sec.data.length > 0);
    }
    const buckets = new Map<string, Task[]>();
    for (const t of tasks) {
      let key = "Other";
      if (groupBy === "priority") key = PRIORITIES.find((p) => p.id === t.priority)?.label ?? "None";
      else if (groupBy === "project") key = (t.projectId ? projectMap.get(t.projectId)?.name : null) ?? "General";
      const arr = buckets.get(key) ?? [];
      arr.push(t);
      buckets.set(key, arr);
    }
    return [...buckets.entries()].map(([title, data]) => ({ title, data }));
  }, [tasks, groupBy, projectMap, activeProject]);

  const boardColumns = useMemo<{ key: string; title: string; category: TaskStatus; statusId?: string; color: string; items: Task[] }[]>(() => {
    if (activeProject?.statuses?.length) {
      return activeProject.statuses.map((s) => ({
        key: s.id,
        title: s.name,
        category: s.category,
        statusId: s.id,
        color: s.color || colors.brand,
        items: tasks.filter((t) => (t.statusId ? t.statusId === s.id : t.status === s.category)),
      }));
    }
    return STATUSES.map((s) => ({
      key: s.id,
      title: s.label,
      category: s.id,
      color: s.id === "done" ? colors.ok : s.id === "doing" ? colors.warn : colors.subtle,
      items: tasks.filter((t) => t.status === s.id),
    }));
  }, [activeProject, tasks]);

  const applyQuery = () => {
    const q = normaliseQuery(draftQuery);
    setActiveQuery(q);
    void saveLastQuery(kv(), q);
  };

  const toggleQueryChip = (term: string) => {
    tick();
    const next = normaliseQuery(toggleTerm(draftQuery, term));
    setDraftQuery(next);
    setActiveQuery(next);
    void saveLastQuery(kv(), next);
  };

  const clearQuery = () => {
    tick();
    setDraftQuery("");
    setActiveQuery("");
    void saveLastQuery(kv(), "");
  };

  const submitQuickAdd = () => {
    const title = inlineTitle.trim();
    if (!title || create.isPending) return;
    tick();
    const fallbackProject = effectiveProjectId ?? visibleProjects[0]?.id ?? allProjects[0]?.id;
    create.mutate(
      {
        title,
        ...(fallbackProject ? { projectId: fallbackProject } : {}),
        ...(effectiveSprintFilter && effectiveSprintFilter !== "none" ? { sprintId: effectiveSprintFilter } : {}),
      },
      {
        onSuccess: () => { setInlineTitle(""); success(); },
        onError: (e) => showAlert("Couldn't add task", e.message),
      },
    );
  };

  const toggleSelect = (id: string) => {
    tick();
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds([]);
    setBulkSheet(null);
  };

  const runBulkPatch = (patch: BulkTaskPatch, label: string) => {
    if (!selectedIds.length) return;
    tick();
    bulkMut.bulkUpdate.mutate(
      { ids: selectedIds, patch },
      {
        onSuccess: () => { success(); exitSelectMode(); },
        onError: (e) => showAlert(`Couldn't ${label}`, e.message),
      },
    );
  };

  const confirmBulkDelete = () => {
    if (!selectedIds.length) return;
    warning();
    confirmAction(
      `Delete ${selectedIds.length} ${selectedIds.length === 1 ? "task" : "tasks"}?`,
      "Deleted tasks are removed from the workspace.",
      "Delete",
      () => {
        bulkMut.bulkDelete.mutate(selectedIds, {
          onSuccess: () => { success(); exitSelectMode(); },
          onError: (e) => showAlert("Couldn't delete tasks", e.message),
        });
      },
    );
  };

  const applySavedView = (v: SavedTaskView) => {
    tick();
    if (v.view === "board" || v.view === "list") setViewMode(v.view);
    if (v.projectId !== undefined) setProjectId(v.projectId);
    const f = v.filters ?? {};
    if (f.filter && QUICK_FILTERS.some((q) => q.id === f.filter)) setQuickFilter(f.filter as QuickFilter);
    if (f.group && GROUP_OPTIONS.some((g) => g.id === f.group)) setGroupBy(f.group as GroupBy);
    if (f.sort && SORT_OPTIONS.some((s) => s.id === f.sort)) setSortBy(f.sort as SortBy);
    if (typeof f.q === "string") { setDraftQuery(f.q); setActiveQuery(f.q); if (f.q) setSearchOpen(true); }
    setOptionsOpen(false);
  };

  const saveCurrentView = () => {
    const name = newViewName.trim();
    if (!name) return;
    viewMut.create.mutate(
      {
        name,
        projectId: effectiveProjectId,
        view: viewMode,
        filters: {
          filter: quickFilter,
          group: groupBy,
          sort: sortBy,
          ...(activeQuery ? { q: activeQuery } : {}),
        },
        pinned: true,
      },
      {
        onSuccess: () => { setNewViewName(""); success(); },
        onError: (e) => showAlert("Couldn't save view", e.message),
      },
    );
  };

  const refreshing = tasksQ.isRefetching || projectsQ.isRefetching || spacesQ.isRefetching;
  const onRefresh = () => {
    tick();
    void tasksQ.refetch();
    void projectsQ.refetch();
    void spacesQ.refetch();
    if (effectiveProjectId) void sprintsQ.refetch();
  };

  const openTaskMenu = (task: Task, initial: TaskActionField | null = null) => {
    setActionField(initial);
    setMenuTask(task);
  };

  const renderTaskRow = (item: Task) => {
    const statuses = (item.projectId ? projectMap.get(item.projectId)?.statuses : undefined) ?? [];
    return (
      <TaskRow
        item={item}
        selectMode={selectMode}
        selected={selectedIds.includes(item.id)}
        onToggleSelect={() => toggleSelect(item.id)}
        onToggleDone={() => {
          if (item.status !== "done") success(); else tick();
          const targetCat: TaskStatus = item.status === "done" ? "todo" : "done";
          const match = statuses.find((s) => s.category === targetCat);
          update.mutate(
            {
              id: item.id,
              patch: match ? { statusId: match.id, status: match.category } : { status: targetCat },
            },
            { onError: (e) => showAlert("Couldn't update task", e.message) },
          );
        }}
        onQuickAction={(field) => openTaskMenu(item, field)}
        onLongPress={() => { haptic("thud"); openTaskMenu(item, null); }}
      />
    );
  };

  const queryErr = tasksQ.error ? queryErrorText(tasksQ.error, activeQuery) : null;
  const activeSpaceName = spaceId ? spacesQ.data?.find((s) => s.unit.id === spaceId)?.unit.name : null;
  const viewCustomized = groupBy !== "status" || sortBy !== "default" || quickFilter !== "all";
  const scopeTitle = activeProject ? `${activeProject.key} ${activeProject.name}` : activeSpaceName ?? "All tasks";
  const activeSprintName = effectiveSprintFilter === "none" ? "Backlog" : projectSprints.find((sp) => sp.id === effectiveSprintFilter)?.name;

  const scopeControls = (
    <View style={st.controls}>
      <TimerChip />
      <View style={st.scopeRow}>
        <SpringPressable
          onPress={() => { tick(); setScopeOpen(true); }}
          scaleTo={0.96}
          testID="tasks-scope-btn"
          accessibilityRole="button"
          accessibilityLabel={`Scope: ${scopeTitle}${activeSprintName ? `, ${activeSprintName}` : ""}. Tap to switch workspace space or project.`}
          style={({ pressed }) => [st.scopeTrigger, pressed && { backgroundColor: colors.hover }]}
        >
          {activeProject?.color ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: activeProject.color }} /> : <Icon name="layers" size={14} color={colors.brand} />}
          <Text style={st.scopeTriggerText} numberOfLines={1}>
            {scopeTitle}{activeSprintName ? ` · ${activeSprintName}` : ""}
          </Text>
          <Icon name="chevron-down" size={15} color={colors.muted} />
        </SpringPressable>

        <View style={{ width: 120 }}>
          <Segmented
            label="Task layout"
            value={viewMode}
            options={[{ id: "list", label: "List" }, { id: "board", label: "Board" }]}
            onChange={(v) => { tick(); setViewMode(v); }}
          />
        </View>

        <IconButton
          icon="search"
          label={searchOpen ? "Hide search" : "Search tasks"}
          color={searchOpen || activeQuery ? colors.brand : colors.muted}
          badge={Boolean(activeQuery || quickFilter !== "all")}
          onPress={() => { tick(); setSearchOpen((v) => !v); }}
          testID="tasks-search-toggle"
        />
      </View>
    </View>
  );

  const listHeader = (
    <View style={st.listControls}>
      {scopeControls}

      <GlassSurface radius={radius.md} testID="tasks-progress-ribbon" style={st.ribbon}>
        <View style={st.ribbonTop}>
          <Text style={st.ribbonStat}>{`${doneCount}/${totalCount} done`}</Text>
          <Text style={st.ribbonPct}>{`${progressPct}%`}</Text>
          <View style={{ flex: 1 }} />
          {(["open", "urgent", "overdue"] as const).map((qf) => {
            const active = quickFilter === qf;
            const qlabel = qf === "open" ? "Open" : qf === "urgent" ? "Urgent only" : "Overdue";
            return (
              <Pressable
                key={qf}
                onPress={() => { tick(); setQuickFilter((cur) => (cur === qf ? "all" : qf)); }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                testID={`tasks-ribbon-${qf}`}
                style={[st.ribbonChip, active && st.ribbonChipActive]}
              >
                <Text style={[st.ribbonChipText, active && st.ribbonChipTextActive]}>{qlabel}</Text>
              </Pressable>
            );
          })}
        </View>
        <View style={st.ribbonTrack}>
          <View style={[st.ribbonFill, { width: `${progressPct}%` }]} />
        </View>
      </GlassSurface>

      <View style={st.quickAddRow}>
        <Icon name="plus" size={17} color={colors.brand} />
        <TextInput
          value={inlineTitle}
          onChangeText={setInlineTitle}
          onSubmitEditing={submitQuickAdd}
          placeholder={activeProject ? `Add task to ${activeProject.name}...` : "Quick add a task..."}
          placeholderTextColor={colors.subtle}
          returnKeyType="done"
          accessibilityLabel="Quick add task"
          testID="tasks-quick-add-input"
          style={st.quickAddInput}
        />
        {inlineTitle.trim().length > 0 ? (
          <SpringPressable
            testID="tasks-quick-add-submit"
            onPress={submitQuickAdd}
            disabled={create.isPending}
            scaleTo={0.94}
            accessibilityRole="button"
            accessibilityLabel={create.isPending ? "Adding task" : "Add task"}
            accessibilityState={{ disabled: create.isPending, busy: create.isPending }}
            hitSlop={8}
            style={[st.quickAddBtn, create.isPending && { opacity: 0.6 }]}
          >
            {create.isPending ? (
              <ActivityIndicator size="small" color={colors.brandFg} />
            ) : (
              <Text style={{ color: colors.brandFg, fontWeight: "700", fontSize: 13 }}>Add</Text>
            )}
          </SpringPressable>
        ) : null}
      </View>

      {quickAddDupes.length > 0 ? (
        <View style={st.dedupBanner} testID="tasks-quick-add-dedup">
          <Text style={st.dedupText}>Similar open task already exists:</Text>
          {quickAddDupes.map((d) => (
            <Pressable
              key={d.id}
              onPress={() => { tick(); router.push(`/task/${d.id}`); }}
              accessibilityRole="button"
              style={st.dedupLink}
            >
              <Text numberOfLines={1} style={st.dedupLinkText}>
                {d.ref ? `${d.ref}: ` : ""}{d.title}
              </Text>
              <Text style={st.dedupOpen}>Open</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {searchOpen || activeQuery || quickFilter !== "all" ? (
        <View style={{ gap: space.xs }}>
          <View style={st.searchRow}>
            <Icon name="search" size={16} color={colors.subtle} />
            <TextInput
              value={draftQuery}
              onChangeText={setDraftQuery}
              onSubmitEditing={applyQuery}
              placeholder="Search or query (label:bug, assignee:me)"
              placeholderTextColor={colors.subtle}
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
              testID="task-query"
              style={st.searchInput}
            />
            {draftQuery.length > 0 ? (
              <Pressable onPress={clearQuery} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search" testID="task-query-clear">
                <Icon name="x" size={16} color={colors.muted} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.pillStrip}>
            {QUERY_SUGGESTIONS.map((s) => (
              <SwitchPill key={s.term} label={s.label} active={activeQuery.toLowerCase().includes(s.term.toLowerCase())}
                onPress={() => toggleQueryChip(s.term)} />
            ))}
            {quickFilter !== "all" ? (
              <SwitchPill label={`${QUICK_FILTERS.find((f) => f.id === quickFilter)?.label ?? quickFilter} ×`} active
                onPress={() => { tick(); setQuickFilter("all"); }} testID="tasks-active-filter-clear" />
            ) : null}
          </ScrollView>
        </View>
      ) : null}

      {queryErr ? (
        <View style={{ backgroundColor: colors.badSoft, padding: space.sm, borderRadius: radius.md, gap: 2 }}>
          <Text style={{ color: colors.bad, fontWeight: "700", fontSize: 13 }}>Check the search</Text>
          <Text style={{ color: colors.bad, fontSize: 13 }} testID="task-query-error">{queryErr}</Text>
        </View>
      ) : null}
    </View>
  );

  const selectedProjectStatuses = menuTask?.projectId ? projectMap.get(menuTask.projectId)?.statuses : undefined;
  const dockClearance = Math.max(insets.bottom, 16) + 104 + (selectMode ? 84 : 0);

  return (
    <TabSwipeHost tabName="tasks" enabled={viewMode === "list"}>
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="tasks-screen">
      <AmbientAurora preset="substageIndigo" height={190} />
      <LargeTitle
        title={tr("nav.tasks")}
        subtitle={activeProject ? activeProject.name : activeSpaceName ?? undefined}
        top={insets.top}
        collapsed={viewMode === "list" && collapse.collapsed}
        scrollY={viewMode === "list" ? collapse.scrollY : undefined}
        right={(
          <>
            <IconButton
              icon="sliders"
              label="View options"
              badge={viewCustomized}
              onPress={() => { tick(); setOptionsOpen(true); }}
              testID="tasks-options-btn"
            />
            <IconButton
              icon={selectMode ? "x" : "check-square"}
              label={selectMode ? "Done selecting" : "Select tasks"}
              color={selectMode ? colors.brand : colors.fg}
              onPress={() => { tick(); if (selectMode) exitSelectMode(); else setSelectMode(true); }}
              testID="tasks-select-toggle"
            />
            <NotificationBell />
            <IconButton icon="plus" label="New task" onPress={() => router.push("/task/new")} testID="tasks-new-full" />
          </>
        )}
      />

      {tasksQ.isPending && !rawTasks.length ? (
        <>
          {listHeader}
          <Loading label="Loading tasks" rows={6} variant="task" />
        </>
      ) : tasksQ.error && !rawTasks.length ? (
        <>
          {viewMode === "list" ? listHeader : (
            <View style={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
              {scopeControls}
            </View>
          )}
          <View style={{ flex: 1, justifyContent: "center" }} testID="tasks-error">
            <EmptyState
              icon="alert-circle"
              title="Couldn't load tasks"
              body={queryErr ?? tasksQ.error.message}
              action={<Button label="Retry" variant="secondary" onPress={() => void tasksQ.refetch()} testID="tasks-retry" />}
            />
          </View>
        </>
      ) : viewMode === "board" ? (
        <View style={{ flex: 1 }}>
          <View style={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
            {scopeControls}
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: dockClearance, gap: space.md }}
            testID="tasks-board"
          >
            {boardColumns.map((col) => (
              <View key={col.key} style={st.column} testID={`column-${col.key}`}>
                <View style={st.colHeader}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: col.color }} />
                    <Text style={[font.heading, { fontSize: 14 }]} numberOfLines={1}>{col.title}</Text>
                  </View>
                  <Badge label={String(col.items.length)} />
                </View>
                <ScrollView
                  showsVerticalScrollIndicator={false}
                  refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}
                >
                  {col.items.length === 0 ? (
                    <Text style={[font.tiny, { padding: space.md, textAlign: "center" }]}>No tasks</Text>
                  ) : null}
                  {col.items.map((item) => {
                    const due = dueLabel(item.due);
                    const prioInfo = PRIORITIES.find((p) => p.id === item.priority);
                    const isSelected = selectedIds.includes(item.id);
                    return (
                      <View
                        key={item.id}
                        style={[st.card, isSelected && { borderColor: colors.brand, borderWidth: 1.5 }]}
                      >
                        <Pressable
                          testID={`task-row-${item.id}`}
                          onPress={() => (selectMode ? toggleSelect(item.id) : router.push(`/task/${item.id}`))}
                          onLongPress={() => { haptic("thud"); openTaskMenu(item, null); }}
                          accessibilityRole="button"
                          accessibilityLabel={item.title}
                          style={({ pressed }) => [{ gap: 6 }, pressed && { opacity: 0.8 }]}
                        >
                          <Text style={[font.body, { fontWeight: "600" }]} numberOfLines={2}>{item.title}</Text>
                          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                            <Text style={font.tiny} numberOfLines={1}>{item.ref}{item.assignee ? ` · ${item.assignee.name}` : ""}</Text>
                            {due ? <Text style={[font.tiny, { color: due.tone === "bad" ? colors.bad : due.tone === "warn" ? colors.warn : colors.muted }]}>{due.text}</Text> : null}
                          </View>
                        </Pressable>
                        <View style={st.metaLine}>
                          <MiniAction label={item.statusName || col.title} onPress={() => openTaskMenu(item, "status")} />
                          <Text style={st.metaDot}>·</Text>
                          <MiniAction label={item.priority === "none" ? "Prio" : (prioInfo?.label ?? item.priority)} onPress={() => openTaskMenu(item, "priority")} />
                          {!col.statusId ? (
                            <>
                              <Text style={st.metaDot}>·</Text>
                              <MiniAction label={moveLabel(item.status)} onPress={() => {
                                const next = nextStatus(item.status);
                                if (next === "done") success(); else tick();
                                update.mutate(
                                  { id: item.id, patch: { status: next } },
                                  { onError: (e) => showAlert("Couldn't update task", e.message) },
                                );
                              }} />
                            </>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                </ScrollView>
              </View>
            ))}
          </ScrollView>
        </View>
      ) : groupedSections ? (
        <AnimatedSectionList
          sections={groupedSections}
          keyExtractor={(t: Task) => t.id}
          {...(collapse.scrollProps as Record<string, unknown>)}
          ListHeaderComponent={listHeader}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}
          contentContainerStyle={{ paddingBottom: dockClearance }}
          renderSectionHeader={({ section }: { section: TaskSection }) => (
            <View style={st.groupHeader}>
              <Text style={st.groupTitle}>{`${section.title} (${section.data.length})`}</Text>
            </View>
          )}
          renderItem={({ item }: { item: Task }) => renderTaskRow(item)}
          ListEmptyComponent={
            <View testID="tasks-empty">
              <EmptyState icon="check-circle" title="Nothing here" body="Try another filter or quick-add a task above." />
            </View>
          }
        />
      ) : (
        <Animated.FlatList
          data={tasks}
          keyExtractor={(t) => t.id}
          {...(collapse.scrollProps as Record<string, unknown>)}
          ListHeaderComponent={listHeader}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}
          contentContainerStyle={{ paddingBottom: dockClearance, flexGrow: 1 }}
          renderItem={({ item }) => renderTaskRow(item)}
          ListEmptyComponent={
            <View testID="tasks-empty">
              <EmptyState icon="check-circle" title={quickFilter === "open" ? "Everything's done" : "No matching tasks"}
                body={activeQuery ? "Try a simpler query or clear the filters." : "Quick-add a task above or tap + to add details."}
                action={<Button label="New task" icon="plus" onPress={() => router.push("/task/new")} testID="tasks-empty-new" />} />
            </View>
          }
        />
      )}

      {/* Multi-select Bulk Action Bar floating cleanly above the dock */}
      {selectMode ? (
        <View style={[st.bulkBar, { bottom: Math.max(insets.bottom, 10) + 72 }]} testID="tasks-bulk-bar">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <Text style={[font.heading, { fontSize: 15 }]}>
              {selectedIds.length} selected
            </Text>
            <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
              <Pressable
                onPress={() => setSelectedIds(selectedIds.length === tasks.length ? [] : tasks.map((t) => t.id))}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={selectedIds.length === tasks.length ? "Clear all selected tasks" : "Select all tasks"}
                style={{ minHeight: TOUCH, justifyContent: "center", paddingHorizontal: 4 }}
                testID="bulk-select-all"
              >
                <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 13 }}>
                  {selectedIds.length === tasks.length ? "Clear all" : "Select all"}
                </Text>
              </Pressable>
              <Pressable
                onPress={exitSelectMode}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Cancel selection"
                style={{ minHeight: TOUCH, justifyContent: "center", paddingHorizontal: 4 }}
                testID="bulk-cancel"
              >
                <Text style={{ color: colors.muted, fontWeight: "600", fontSize: 13 }}>Cancel</Text>
              </Pressable>
            </View>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            <BulkBtn icon="check-circle" label="Complete" disabled={!selectedIds.length} testID="bulk-complete"
              onPress={() => runBulkPatch({ status: "done" }, "complete tasks")} />
            <BulkBtn icon="circle" label="Status" disabled={!selectedIds.length} testID="bulk-status"
              onPress={() => setBulkSheet("status")} />
            <BulkBtn icon="flag" label="Priority" disabled={!selectedIds.length} testID="bulk-priority"
              onPress={() => setBulkSheet("priority")} />
            <BulkBtn icon="user" label="Assign" disabled={!selectedIds.length} testID="bulk-assign"
              onPress={() => setBulkSheet("assignee")} />
            <BulkBtn icon="trash-2" label="Delete" tone="bad" disabled={!selectedIds.length} testID="bulk-delete"
              onPress={confirmBulkDelete} />
          </ScrollView>
        </View>
      ) : null}

      {/* Scope Picker MotionSheet replacing 3 overflowing pill bars */}
      <MotionSheet
        visible={scopeOpen}
        onClose={() => setScopeOpen(false)}
        title="Scope & workspace"
        subtitle="Switch between spaces, projects, and sprints"
        testID="tasks-scope-sheet"
      >
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md }}>
          {(spacesQ.data?.length ?? 0) > 0 ? (
            <View style={{ gap: space.xs }} testID="tasks-space-switcher">
              <Text style={st.sectionLabel}>SPACES</Text>
              <ScopeRow label="All spaces" active={!spaceId} testID="space-pill-all"
                onPress={() => { tick(); setSpaceId(null); setScopeOpen(false); }} />
              {(spacesQ.data ?? []).map((s) => (
                <ScopeRow key={s.unit.id} label={s.unit.name} active={spaceId === s.unit.id} testID={`space-pill-${s.unit.id}`}
                  onPress={() => { tick(); setSpaceId(spaceId === s.unit.id ? null : s.unit.id); setScopeOpen(false); }} />
              ))}
            </View>
          ) : null}

          {visibleProjects.length > 0 ? (
            <View style={{ gap: space.xs }} testID="tasks-project-switcher">
              <Text style={st.sectionLabel}>PROJECTS</Text>
              <ScopeRow label={activeSpaceName ? `All in ${activeSpaceName}` : "All projects"} active={!effectiveProjectId} testID="project-pill-all"
                onPress={() => { tick(); setProjectId(null); setSprintFilter(null); setScopeOpen(false); }} />
              {visibleProjects.map((p) => (
                <ScopeRow key={p.id} label={`${p.key} ${p.name}`} dotColor={p.color} active={effectiveProjectId === p.id} testID={`project-pill-${p.id}`}
                  onPress={() => { tick(); setProjectId(effectiveProjectId === p.id ? null : p.id); setSprintFilter(null); setScopeOpen(false); }} />
              ))}
            </View>
          ) : null}

          {effectiveProjectId && projectSprints.length > 0 ? (
            <View style={{ gap: space.xs }} testID="tasks-sprint-switcher">
              <Text style={st.sectionLabel}>SPRINTS</Text>
              <ScopeRow label="All sprints" active={!effectiveSprintFilter} testID="sprint-pill-all"
                onPress={() => { tick(); setSprintFilter(null); setScopeOpen(false); }} />
              <ScopeRow label="Backlog" active={effectiveSprintFilter === "none"} testID="sprint-pill-backlog"
                onPress={() => { tick(); setSprintFilter(effectiveSprintFilter === "none" ? null : "none"); setScopeOpen(false); }} />
              {projectSprints.map((sp) => (
                <ScopeRow key={sp.id} label={sp.status === "active" ? `${sp.name} (Active)` : sp.name} active={effectiveSprintFilter === sp.id} testID={`sprint-pill-${sp.id}`}
                  onPress={() => { tick(); setSprintFilter(effectiveSprintFilter === sp.id ? null : sp.id); setScopeOpen(false); }} />
              ))}
            </View>
          ) : null}
        </ScrollView>
      </MotionSheet>

      {/* Filter / Group / Sort / Saved Views Sheet */}
      <Sheet visible={optionsOpen} title="View options" onClose={() => setOptionsOpen(false)} testID="tasks-options-sheet">
        <View style={{ gap: space.xs }}>
          <Text style={st.sectionLabel}>FILTER</Text>
          <View style={st.wrapRow}>
            {QUICK_FILTERS.map((f) => (
              <SwitchPill key={f.id} label={f.label} active={quickFilter === f.id}
                onPress={() => setQuickFilter(f.id)} testID={`tasks-filter-${f.id}`} />
            ))}
          </View>
        </View>
        <View style={{ gap: space.xs }}>
          <Text style={st.sectionLabel}>GROUP BY</Text>
          <View style={st.wrapRow}>
            {GROUP_OPTIONS.map((g) => (
              <SwitchPill key={g.id} label={g.label} active={groupBy === g.id}
                onPress={() => setGroupBy(g.id)} testID={`group-${g.id}`} />
            ))}
          </View>
        </View>
        <View style={{ gap: space.xs }}>
          <Text style={st.sectionLabel}>SORT BY</Text>
          <View style={st.wrapRow}>
            {SORT_OPTIONS.map((s) => (
              <SwitchPill key={s.id} label={s.label} active={sortBy === s.id}
                onPress={() => setSortBy(s.id)} testID={`sort-${s.id}`} />
            ))}
          </View>
        </View>
        <View style={{ gap: space.sm }}>
          <Text style={st.sectionLabel}>SAVED VIEWS</Text>
          {(viewsQ.data ?? []).map((v) => (
            <View key={v.id} style={st.savedViewRow}>
              <Pressable style={{ flex: 1, paddingVertical: 6 }} onPress={() => applySavedView(v)} testID={`saved-view-${v.id}`}>
                <Text style={font.body}>{v.name}</Text>
                <Text style={font.tiny}>{v.view}{v.shared ? " · Shared" : ""}</Text>
              </Pressable>
              <IconButton
                icon="trash-2"
                label={`Delete ${v.name}`}
                color={colors.muted}
                onPress={() => {
                  warning();
                  confirmAction(
                    "Delete saved view?",
                    v.name,
                    "Delete",
                    () => viewMut.remove.mutate(v.id, { onError: (e) => showAlert("Couldn't delete view", e.message) }),
                  );
                }}
              />
            </View>
          ))}
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center", marginTop: 4 }}>
            <TextInput
              value={newViewName}
              onChangeText={setNewViewName}
              placeholder="Save current view as..."
              placeholderTextColor={colors.subtle}
              style={[st.searchInput, { flex: 1, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, paddingHorizontal: 10, minHeight: 40 }]}
              testID="save-view-name"
            />
            <Button label="Save" onPress={saveCurrentView} disabled={!newViewName.trim()} loading={viewMut.create.isPending} testID="save-view-btn" />
          </View>
        </View>
      </Sheet>

      <Sheet
        visible={!!bulkSheet}
        title={bulkSheet === "status" ? "Set status" : bulkSheet === "priority" ? "Set priority" : "Assign to"}
        onClose={() => setBulkSheet(null)}
        testID="tasks-bulk-sheet"
      >
        {bulkSheet === "status" && STATUSES.map((s) => (
          <SheetPickRow key={s.id} label={s.label} onPress={() => runBulkPatch({ status: s.id }, "set status")} />
        ))}
        {bulkSheet === "priority" && PRIORITIES.map((p) => (
          <SheetPickRow key={p.id} label={p.label} onPress={() => runBulkPatch({ priority: p.id }, "set priority")} />
        ))}
        {bulkSheet === "assignee" && [
          { id: "none", label: "Unassigned" },
          ...(assigneesQ.data ?? []).map((a) => ({ id: a.id, label: a.type === "agent" ? `${a.name} (AI)` : a.name })),
        ].map((opt) => (
          <SheetPickRow key={opt.id} label={opt.label}
            onPress={() => runBulkPatch({ assignee: opt.id === "none" ? null : opt.id }, "assign tasks")} />
        ))}
      </Sheet>

      <TaskActions
        task={menuTask}
        knownLabels={knownLabels}
        projectStatuses={selectedProjectStatuses as ProjectStatus[] | undefined}
        initialField={actionField}
        onClose={() => { setMenuTask(null); setActionField(null); }}
      />
    </View>
    </TabSwipeHost>
  );
}

function ScopeRow({ label, active, dotColor, onPress, testID }: {
  label: string; active: boolean; dotColor?: string | null; onPress: () => void; testID?: string;
}) {
  return (
    <SpringPressable
      onPress={onPress}
      scaleTo={0.98}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        st.scopePickRow,
        active && { backgroundColor: colors.brandSoft, borderColor: colors.brandLine },
        pressed && { opacity: 0.85 },
      ]}
    >
      {dotColor ? <View style={{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: dotColor }} /> : null}
      <Text style={[font.body, { flex: 1, fontWeight: active ? "600" : "500", color: active ? colors.brand : colors.fg }]} numberOfLines={1}>{label}</Text>
      {active ? <Icon name="check" size={17} color={colors.brand} /> : null}
    </SpringPressable>
  );
}

function SwitchPill({ label, active, onPress, testID }: {
  label: string; active: boolean; onPress: () => void; testID?: string;
}) {
  return (
    <SpringPressable
      onPress={onPress}
      scaleTo={0.96}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [st.pill, active && st.pillActive, pressed && { opacity: 0.8 }]}
    >
      <Text style={[st.pillText, active && st.pillTextActive]} numberOfLines={1}>{label}</Text>
    </SpringPressable>
  );
}

function MiniAction({ label, tone, onPress, testID }: {
  label: string; tone?: string; onPress: () => void; testID?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      style={({ pressed }) => [st.metaTap, pressed && { opacity: 0.6 }]}
    >
      <Text style={[st.metaText, tone ? { color: tone, fontWeight: "600" } : null]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

function BulkBtn({ icon, label, tone = "default", disabled, onPress, testID }: {
  icon: Parameters<typeof Icon>[0]["name"]; label: string; tone?: "default" | "bad"; disabled?: boolean; onPress: () => void; testID?: string;
}) {
  return (
    <SpringPressable onPress={onPress} disabled={disabled} scaleTo={0.95} testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}
      style={[
        st.bulkBtn,
        tone === "bad" && { backgroundColor: colors.badSoft, borderColor: "rgba(251,113,133,0.35)" },
        disabled && { opacity: 0.45 },
      ]}>
      <Icon name={icon} size={15} color={tone === "bad" ? colors.bad : colors.fg} />
      <Text style={[st.bulkBtnText, tone === "bad" && { color: colors.bad }]}>{label}</Text>
    </SpringPressable>
  );
}

function SheetPickRow({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <SpringPressable onPress={onPress} scaleTo={0.98} accessibilityRole="button"
      style={({ pressed }) => [{ paddingVertical: 12, paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: pressed ? colors.hover : colors.elevated }]}>
      <Text style={font.body}>{label}</Text>
    </SpringPressable>
  );
}

function TaskRow({
  item,
  selectMode,
  selected,
  onToggleSelect,
  onToggleDone,
  onQuickAction,
  onLongPress,
}: {
  item: Task;
  selectMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onToggleDone: () => void;
  onQuickAction: (field: TaskActionField) => void;
  onLongPress: () => void;
}) {
  const done = item.status === "done";
  const due = dueLabel(item.due);
  const reduce = useReduceMotion();
  const skipLayout = reduce || process.env.NODE_ENV === "test";
  const prioInfo = PRIORITIES.find((p) => p.id === item.priority);

  return (
    <Animated.View
      layout={skipLayout ? undefined : LinearTransition.springify().damping(24).stiffness(260)}
      style={[st.rowWrap, st.rowMain, selected && { backgroundColor: colors.brandSoft }]}
    >
      {selectMode ? (
        <Pressable
          onPress={onToggleSelect}
          hitSlop={6}
          testID={`task-select-${item.id}`}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: selected }}
          accessibilityLabel={selected ? `Deselect ${item.title}` : `Select ${item.title}`}
          style={st.checkTouch}
        >
          <Icon name={selected ? "check-square" : "square"} size={22} color={selected ? colors.brand : colors.subtle} filled={selected} />
        </Pressable>
      ) : (
        <AnimatedCheck
          checked={done}
          color={PRIORITY_COLOR[item.priority]}
          onPress={onToggleDone}
          testID={`toggle-${item.id}`}
          accessibilityLabel={done ? `Mark ${item.title} not done` : `Mark ${item.title} done`}
        />
      )}

      <View style={{ flex: 1, gap: 3 }}>
        <Pressable
          testID={`task-row-${item.id}`}
          onPress={() => (selectMode ? onToggleSelect() : router.push(`/task/${item.id}`))}
          onLongPress={onLongPress}
          delayLongPress={350}
          accessibilityRole="button"
          accessibilityLabel={item.title}
          style={({ pressed }) => [{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }, pressed && { opacity: 0.7 }]}
        >
          <Text style={[font.body, { flex: 1, fontWeight: "500" }, done && { textDecorationLine: "line-through", color: colors.subtle }]} numberOfLines={2}>
            {item.title}
          </Text>
          {item.priority !== "none" ? <View style={[st.prioDot, { backgroundColor: PRIORITY_COLOR[item.priority] }]} /> : null}
        </Pressable>

        {!selectMode ? (
          <View style={st.metaLine}>
            <MiniAction label={item.statusName || (done ? "Done" : "Open")} onPress={() => onQuickAction("status")} testID={`task-quick-status-${item.id}`} />
            <Text style={st.metaDot}>·</Text>
            <MiniAction
              label={prioInfo?.label ?? "Priority"}
              tone={item.priority === "urgent" ? colors.bad : item.priority === "high" ? colors.warn : undefined}
              onPress={() => onQuickAction("priority")}
              testID={`task-quick-priority-${item.id}`}
            />
            <Text style={st.metaDot}>·</Text>
            <MiniAction
              label={due ? due.text : "Due date"}
              tone={due?.tone === "bad" ? colors.bad : due?.tone === "warn" ? colors.warn : undefined}
              onPress={() => onQuickAction("due")}
              testID={`task-quick-due-${item.id}`}
            />
            <Text style={st.metaDot}>·</Text>
            <MiniAction label={item.assignee ? item.assignee.name : "Assign"} onPress={() => onQuickAction("assignee")} testID={`task-quick-assignee-${item.id}`} />
          </View>
        ) : null}

        {(item.checklist && item.checklist.total > 0) || item.subtasks.total > 0 || item.labels.length > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 1 }}>
            {item.checklist && item.checklist.total > 0 ? <Text style={font.tiny}>{`${item.checklist.done}/${item.checklist.total}`}</Text> : null}
            {item.subtasks.total > 0 ? <Text style={font.tiny}>{`${item.subtasks.done}/${item.subtasks.total} sub`}</Text> : null}
            {item.labels.slice(0, 2).map((l) => (
              <Text key={l} style={{ color: colors.brand, fontSize: 12, fontWeight: "500" }}>{`#${l}`}</Text>
            ))}
          </View>
        ) : null}
      </View>
    </Animated.View>
  );
}

const st = StyleSheet.create({
  controls: { gap: space.xs },
  scopeRow: { flexDirection: "row", alignItems: "center", gap: space.xs },
  scopeTrigger: {
    flex: 1,
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  scopeTriggerText: { flex: 1, color: colors.fg, fontSize: 13.5, fontWeight: "600" },
  scopePickRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: TOUCH,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.elevated,
  },
  listControls: { paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: space.xs, gap: space.sm },
  ribbon: { paddingHorizontal: space.md, paddingVertical: space.sm, gap: 7 },
  ribbonTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  ribbonStat: { color: colors.fg, fontSize: 12.5, fontWeight: "700", fontVariant: ["tabular-nums"] },
  ribbonPct: { color: colors.brand, fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] },
  ribbonChip: {
    minHeight: 26,
    paddingHorizontal: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  ribbonChipActive: { backgroundColor: colors.brandSoft, borderColor: colors.brandLine },
  ribbonChipText: { color: colors.muted, fontSize: 11.5, fontWeight: "600" },
  ribbonChipTextActive: { color: colors.brand },
  ribbonTrack: { height: 4, borderRadius: 2, backgroundColor: colors.elevated, overflow: "hidden" },
  ribbonFill: { height: "100%", borderRadius: 2, backgroundColor: colors.brand },
  pillStrip: { flexDirection: "row", gap: 6, paddingVertical: 2 },
  pill: {
    flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, minHeight: 34,
    borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface,
  },
  pillActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
  pillText: { color: colors.muted, fontSize: 12.5, fontWeight: "600" },
  pillTextActive: { color: colors.brand },
  quickAddRow: {
    flexDirection: "row", alignItems: "center", gap: space.sm,
    borderWidth: 1, borderColor: colors.lineStrong, borderRadius: radius.md,
    backgroundColor: colors.surface, paddingHorizontal: space.md, minHeight: 44,
  },
  quickAddInput: { flex: 1, color: colors.fg, fontSize: 15, paddingVertical: 8 },
  quickAddBtn: { backgroundColor: colors.brandFill, paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill },
  dedupBanner: {
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.warn,
    backgroundColor: colors.elevated, paddingHorizontal: space.md, paddingVertical: space.xs, gap: 4,
  },
  dedupText: { color: colors.warn, fontSize: 12, fontWeight: "600" },
  dedupLink: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingVertical: 2 },
  dedupLinkText: { flex: 1, color: colors.fg, fontSize: 13 },
  dedupOpen: { color: colors.brand, fontSize: 12, fontWeight: "700" },
  searchRow: {
    flexDirection: "row", alignItems: "center", gap: space.sm,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, paddingHorizontal: space.md, minHeight: 40,
  },
  searchInput: { flex: 1, color: colors.fg, fontSize: 14, paddingVertical: 6 },
  rowWrap: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  rowMain: { flexDirection: "row", alignItems: "flex-start", gap: space.xs, paddingHorizontal: space.lg, paddingVertical: 11, minHeight: TOUCH },
  checkTouch: { minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center" },
  prioDot: { width: 7, height: 7, borderRadius: 3.5, marginTop: 8 },
  metaLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5, marginTop: 2 },
  metaRef: { color: colors.subtle, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  metaDot: { color: colors.subtle, fontSize: 12 },
  metaTap: { minHeight: 26, justifyContent: "center" },
  metaText: { color: colors.muted, fontSize: 12.5, fontWeight: "500" },
  groupHeader: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: space.lg, paddingVertical: 8, backgroundColor: colors.bg,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line,
  },
  groupTitle: { color: colors.subtle, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7 },
  groupCount: { color: colors.subtle, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  column: { width: 278, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, padding: space.md, gap: space.sm, maxHeight: "100%" },
  colHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, paddingBottom: 4 },
  card: { backgroundColor: colors.elevated, borderRadius: radius.md, padding: space.md, gap: 6, marginBottom: space.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  bulkBar: {
    position: "absolute", left: space.md, right: space.md,
    backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.specular,
    paddingHorizontal: space.lg, paddingVertical: space.md, ...shadow, elevation: 8,
  },
  bulkBtn: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: 12, minHeight: TOUCH, borderRadius: radius.pill,
    borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.elevated,
  },
  bulkBtnText: { color: colors.fg, fontSize: 13, fontWeight: "600" },
  sectionLabel: { ...font.tiny, fontWeight: "700", color: colors.subtle, letterSpacing: 0.7 },
  wrapRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  savedViewRow: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.md, backgroundColor: colors.elevated,
  },
});
