import { useEffect, useMemo, useState } from "react";
import { Alert, Animated, FlatList, Modal, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, EmptyState, Icon, Loading, Segmented } from "@/components/ui";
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
import { isAgentLike } from "@/lib/assignees";
import { kv } from "@/lib/kv";
import { loadLastQuery, normaliseQuery, QUERY_SUGGESTIONS, queryErrorText, saveLastQuery, toggleTerm } from "@/lib/task-query";
import { haptic, success, tick, warning } from "@/lib/haptics";
import { SPRING, animateList, useReduceMotion } from "@/lib/motion";
import type { Priority, TaskQuery, TaskStatus } from "@/api/types";
import { colors, font, hairline, radius, shadow, space, TOUCH } from "@/theme";

type ViewMode = "list" | "board";
type QuickFilter = "all" | "open" | "mine" | "urgent" | "overdue" | "unassigned";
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
  { id: "mine", label: "My tasks" },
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

export default function TasksScreen() {
  const params = useLocalSearchParams<{ projectId?: string; spaceId?: string }>();
  const insets = useSafeAreaInsets();

  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [spaceId, setSpaceId] = useState<string | null>(params.spaceId ?? null);
  const [projectId, setProjectId] = useState<string | null>(params.projectId ?? null);
  const [sprintFilter, setSprintFilter] = useState<string | null>(null);

  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [groupBy, setGroupBy] = useState<GroupBy>("status");
  const [sortBy, setSortBy] = useState<SortBy>("default");

  const [draftQuery, setDraftQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");

  const [inlineTitle, setInlineTitle] = useState("");
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [newViewName, setNewViewName] = useState("");

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkSheet, setBulkSheet] = useState<"status" | "priority" | "assignee" | null>(null);

  const [menuTask, setMenuTask] = useState<Task | null>(null);
  const [actionField, setActionField] = useState<TaskActionField | null>(null);

  useEffect(() => {
    if (params.projectId) setProjectId(params.projectId);
    if (params.spaceId) setSpaceId(params.spaceId);
  }, [params.projectId, params.spaceId]);

  useEffect(() => {
    loadLastQuery(kv()).then((saved) => {
      if (saved) { setDraftQuery(saved); setActiveQuery(saved); }
    }).catch(() => {});
  }, []);

  const spacesQ = useSpaces();
  const projectsQ = useProjects();
  const assigneesQ = useAssignees();
  const allProjects = (projectsQ.data ?? []) as ProjectWithMeta[];

  const visibleProjects = useMemo(
    () => (spaceId ? allProjects.filter((p) => p.unitId === spaceId) : allProjects),
    [allProjects, spaceId],
  );

  useEffect(() => {
    if (spaceId && projectId && !visibleProjects.some((p) => p.id === projectId)) {
      setProjectId(null);
      setSprintFilter(null);
    }
  }, [spaceId, projectId, visibleProjects]);

  const activeProject = useMemo(
    () => (projectId ? allProjects.find((p) => p.id === projectId) ?? null : null),
    [allProjects, projectId],
  );

  const sprintsQ = useSprints(projectId);
  const projectSprints = useMemo(
    () => (projectId ? (sprintsQ.data ?? []).filter((s) => s.projectId === projectId) : []),
    [sprintsQ.data, projectId],
  );

  const viewsQ = useSavedTaskViews(projectId);
  const viewMut = useSavedTaskViewMutations();
  const { update, create } = useTaskMutations();
  const bulkMut = useBulkTaskMutations();

  // Never send unitId to GET /api/tasks (unknownTaskParams rejects it with 400).
  const apiFilter = useMemo<TaskQuery>(() => {
    const f: TaskQuery & { sprintId?: string } = {};
    if (projectId) f.projectId = projectId;
    if (projectId && sprintFilter) f.sprintId = sprintFilter;
    if (quickFilter === "mine") f.assignee = "me";
    if (quickFilter === "unassigned") f.assignee = "none";
    if (activeQuery) f.q = activeQuery;
    return f;
  }, [projectId, sprintFilter, quickFilter, activeQuery]);

  const tasksQ = useTasks(apiFilter);
  const rawTasks = useMemo(() => tasksQ.data ?? [], [tasksQ.data]);

  const tasks = useMemo(() => {
    let list = filterTasksBySpace(rawTasks, allProjects, spaceId);
    const today = todayIsoDay();
    if (quickFilter === "open") list = list.filter((t) => t.status !== "done");
    else if (quickFilter === "urgent") list = list.filter((t) => t.priority === "urgent" && t.status !== "done");
    else if (quickFilter === "overdue") list = list.filter((t) => t.status !== "done" && !!t.due && t.due.slice(0, 10) < today);

    if (sortBy === "default") return sortTasks(list);
    if (sortBy === "title") return [...list].sort((a, b) => a.title.localeCompare(b.title));
    if (sortBy === "due") {
      return [...list].sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
    }
    const prioRank: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
    return [...list].sort((a, b) => prioRank[a.priority] - prioRank[b.priority]);
  }, [rawTasks, allProjects, spaceId, quickFilter, sortBy]);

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
    if (!title) return;
    tick();
    const fallbackProject = projectId ?? visibleProjects[0]?.id ?? allProjects[0]?.id;
    create.mutate(
      {
        title,
        ...(fallbackProject ? { projectId: fallbackProject } : {}),
        ...(sprintFilter && sprintFilter !== "none" ? { sprintId: sprintFilter } : {}),
      },
      {
        onSuccess: () => { setInlineTitle(""); success(); },
        onError: (e) => Alert.alert("Couldn't add task", e.message),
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
        onError: (e) => Alert.alert(`Couldn't ${label}`, e.message),
      },
    );
  };

  const confirmBulkDelete = () => {
    if (!selectedIds.length) return;
    warning();
    Alert.alert(
      `Delete ${selectedIds.length} ${selectedIds.length === 1 ? "task" : "tasks"}?`,
      "Deleted tasks are removed from the workspace.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            bulkMut.bulkDelete.mutate(selectedIds, {
              onSuccess: () => { success(); exitSelectMode(); },
              onError: (e) => Alert.alert("Couldn't delete tasks", e.message),
            });
          },
        },
      ],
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
    if (typeof f.q === "string") { setDraftQuery(f.q); setActiveQuery(f.q); }
    setOptionsOpen(false);
  };

  const saveCurrentView = () => {
    const name = newViewName.trim();
    if (!name) return;
    viewMut.create.mutate(
      {
        name,
        projectId,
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
        onError: (e) => Alert.alert("Couldn't save view", e.message),
      },
    );
  };

  const refreshing = tasksQ.isRefetching || projectsQ.isRefetching || spacesQ.isRefetching;
  const onRefresh = () => {
    tick();
    void tasksQ.refetch();
    void projectsQ.refetch();
    void spacesQ.refetch();
    if (projectId) void sprintsQ.refetch();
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
          animateList();
          if (item.status !== "done") success(); else tick();
          const targetCat: TaskStatus = item.status === "done" ? "todo" : "done";
          const match = statuses.find((s) => s.category === targetCat);
          update.mutate({
            id: item.id,
            patch: match ? { statusId: match.id, status: match.category } : { status: targetCat },
          });
        }}
        onQuickAction={(field) => openTaskMenu(item, field)}
        onLongPress={() => { haptic("thud"); openTaskMenu(item, null); }}
      />
    );
  };

  const queryErr = tasksQ.error ? queryErrorText(tasksQ.error, activeQuery) : null;
  const activeSpaceName = spaceId ? spacesQ.data?.find((s) => s.unit.id === spaceId)?.unit.name : null;

  const listHeader = (
    <View style={st.controls}>
      <TimerChip />

      {/* View toggle + View options + Select */}
      <View style={st.topActionsRow}>
        <View style={{ flex: 1 }}>
          <Segmented label="Task layout" value={viewMode} options={[{ id: "list", label: "List" }, { id: "board", label: "Board" }]}
            onChange={(v) => { tick(); setViewMode(v); }} />
        </View>
        <Pressable
          testID="tasks-options-btn"
          accessibilityRole="button"
          accessibilityLabel="Filter, group, sort and saved views"
          onPress={() => { tick(); setOptionsOpen(true); }}
          style={[st.iconChip, (groupBy !== "status" || sortBy !== "default" || quickFilter !== "all") && st.iconChipActive]}
        >
          <Icon name="sliders" size={16} color={(groupBy !== "status" || sortBy !== "default" || quickFilter !== "all") ? colors.brand : colors.fg} />
          <Text style={[st.iconChipText, (groupBy !== "status" || sortBy !== "default" || quickFilter !== "all") && { color: colors.brand }]}>View</Text>
        </Pressable>
        <Pressable
          testID="tasks-select-toggle"
          accessibilityRole="button"
          accessibilityLabel={selectMode ? "Done selecting" : "Select tasks"}
          onPress={() => { tick(); selectMode ? exitSelectMode() : setSelectMode(true); }}
          style={[st.iconChip, selectMode && st.iconChipActive]}
        >
          <Icon name="check-square" size={16} color={selectMode ? colors.brand : colors.fg} />
          <Text style={[st.iconChipText, selectMode && { color: colors.brand }]}>{selectMode ? "Done" : "Select"}</Text>
        </Pressable>
      </View>

      {/* Space switcher */}
      {(spacesQ.data?.length ?? 0) > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.pillStrip} testID="tasks-space-switcher">
          <SwitchPill label="All spaces" active={!spaceId} onPress={() => { tick(); setSpaceId(null); }} testID="space-pill-all" />
          {(spacesQ.data ?? []).map((s) => (
            <SwitchPill key={s.unit.id} label={s.unit.name} active={spaceId === s.unit.id}
              onPress={() => { tick(); setSpaceId(spaceId === s.unit.id ? null : s.unit.id); }}
              testID={`space-pill-${s.unit.id}`} />
          ))}
        </ScrollView>
      ) : null}

      {/* Project switcher */}
      {visibleProjects.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.pillStrip} testID="tasks-project-switcher">
          <SwitchPill label={activeSpaceName ? `All in ${activeSpaceName}` : "All projects"} active={!projectId}
            onPress={() => { tick(); setProjectId(null); setSprintFilter(null); }} testID="project-pill-all" />
          {visibleProjects.map((p) => (
            <SwitchPill key={p.id} label={`${p.key} ${p.name}`} dotColor={p.color} active={projectId === p.id}
              onPress={() => { tick(); setProjectId(projectId === p.id ? null : p.id); setSprintFilter(null); }}
              testID={`project-pill-${p.id}`} />
          ))}
        </ScrollView>
      ) : null}

      {/* Sprint switcher */}
      {projectId && projectSprints.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.pillStrip} testID="tasks-sprint-switcher">
          <SwitchPill label="All sprints" active={!sprintFilter} onPress={() => { tick(); setSprintFilter(null); }} testID="sprint-pill-all" />
          <SwitchPill label="Backlog" active={sprintFilter === "none"} onPress={() => { tick(); setSprintFilter(sprintFilter === "none" ? null : "none"); }} testID="sprint-pill-backlog" />
          {projectSprints.map((sp) => (
            <SwitchPill key={sp.id} label={sp.status === "active" ? `${sp.name} (Active)` : sp.name} active={sprintFilter === sp.id}
              onPress={() => { tick(); setSprintFilter(sprintFilter === sp.id ? null : sp.id); }} testID={`sprint-pill-${sp.id}`} />
          ))}
        </ScrollView>
      ) : null}

      {/* Inline quick-add */}
      <View style={st.quickAddRow}>
        <Icon name="plus" size={18} color={colors.brand} />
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
          <Pressable testID="tasks-quick-add-submit" onPress={submitQuickAdd} accessibilityRole="button" accessibilityLabel="Add task" style={st.quickAddBtn}>
            <Text style={{ color: colors.brandFg, fontWeight: "700", fontSize: 13 }}>Add</Text>
          </Pressable>
        ) : (
          <Pressable testID="tasks-new-full" onPress={() => router.push("/task/new")} accessibilityRole="button" accessibilityLabel="Full new task form" style={st.moreNewBtn}>
            <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 13 }}>Details</Text>
          </Pressable>
        )}
      </View>

      {/* Search / query bar + suggestion chips */}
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
          <Pressable onPress={clearQuery} hitSlop={8} accessibilityLabel="Clear search" testID="task-query-clear">
            <Icon name="x" size={16} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.pillStrip}>
        {QUERY_SUGGESTIONS.map((s) => (
          <SwitchPill key={s.term} label={s.label} active={activeQuery.toLowerCase().includes(s.term.toLowerCase())}
            onPress={() => toggleQueryChip(s.term)} />
        ))}
        {QUICK_FILTERS.map((f) => (
          <SwitchPill key={f.id} label={f.label} active={quickFilter === f.id}
            onPress={() => { tick(); setQuickFilter(f.id); }} testID={`tasks-filter-${f.id}`} />
        ))}
      </ScrollView>

      {queryErr ? (
        <View style={{ backgroundColor: colors.badSoft, padding: space.sm, borderRadius: radius.md, gap: 2 }}>
          <Text style={{ color: colors.bad, fontWeight: "700", fontSize: 13 }}>Check the search</Text>
          <Text style={{ color: colors.bad, fontSize: 13 }} testID="task-query-error">{queryErr}</Text>
        </View>
      ) : null}
    </View>
  );

  const selectedProjectStatuses = menuTask?.projectId ? projectMap.get(menuTask.projectId)?.statuses : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }} testID="tasks-screen">
      {tasksQ.isPending && !rawTasks.length ? (
        <>
          {listHeader}
          <Loading label="Loading tasks" rows={6} variant="task" />
        </>
      ) : viewMode === "board" ? (
        <View style={{ flex: 1 }}>
          <ScrollView
            style={{ maxHeight: 280, flexGrow: 0 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}
          >
            {listHeader}
          </ScrollView>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl + (selectMode ? 84 : 0), gap: space.md }}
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
                    <Text style={[font.tiny, { padding: space.md, textAlign: "center" }]}>Pull down to refresh</Text>
                  ) : null}
                  {col.items.map((item) => {
                    const due = dueLabel(item.due);
                    const isSelected = selectedIds.includes(item.id);
                    return (
                      <Pressable
                        key={item.id}
                        testID={`task-row-${item.id}`}
                        onPress={() => (selectMode ? toggleSelect(item.id) : router.push(`/task/${item.id}`))}
                        onLongPress={() => { haptic("thud"); openTaskMenu(item, null); }}
                        style={({ pressed }) => [st.card, pressed && { opacity: 0.8 }, isSelected && { borderColor: colors.brand, borderWidth: 1.5 }]}
                      >
                        <Text style={[font.body, { fontWeight: "600" }]} numberOfLines={2}>{item.title}</Text>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                          <Text style={font.tiny} numberOfLines={1}>{item.ref}{item.assignee ? ` | ${item.assignee.name}` : ""}</Text>
                          {due ? <Text style={[font.tiny, { color: due.tone === "bad" ? colors.bad : due.tone === "warn" ? colors.warn : colors.muted }]}>{due.text}</Text> : null}
                        </View>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          <MiniAction icon="refresh-cw" label={item.statusName || col.title} onPress={() => openTaskMenu(item, "status")} />
                          <MiniAction icon="flag" label={item.priority === "none" ? "Prio" : item.priority} onPress={() => openTaskMenu(item, "priority")} />
                          {!col.statusId ? (
                            <MiniAction icon="arrow-right" label={moveLabel(item.status)} onPress={() => {
                              const next = nextStatus(item.status);
                              if (next === "done") success(); else tick();
                              update.mutate({ id: item.id, patch: { status: next } });
                            }} />
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            ))}
          </ScrollView>
        </View>
      ) : groupedSections ? (
        <SectionList
          sections={groupedSections}
          keyExtractor={(t) => t.id}
          ListHeaderComponent={listHeader}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}
          contentContainerStyle={{ paddingBottom: space.xxl * 2 + (selectMode ? 84 : 0) }}
          renderSectionHeader={({ section }) => (
            <View style={st.groupHeader}>
              <Text style={font.heading}>{`${section.title} (${section.data.length})`}</Text>
            </View>
          )}
          renderItem={({ item }) => renderTaskRow(item)}
          ListEmptyComponent={
            <View testID="tasks-empty">
              <EmptyState icon="check-circle" title="Nothing here" body="Try another filter or quick-add a task above." />
            </View>
          }
        />
      ) : (
        <FlatList
          data={tasks}
          keyExtractor={(t) => t.id}
          ListHeaderComponent={listHeader}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}
          contentContainerStyle={{ paddingBottom: space.xxl * 2 + (selectMode ? 84 : 0), flexGrow: 1 }}
          renderItem={({ item }) => renderTaskRow(item)}
          ListEmptyComponent={
            <View testID="tasks-empty">
              <EmptyState icon="check-circle" title={quickFilter === "open" ? "Everything's done" : "No matching tasks"}
                body={activeQuery ? "Try a simpler query or clear the filters." : "Quick-add a task above or tap Details."}
                action={<Button label="New task" icon="plus" onPress={() => router.push("/task/new")} testID="tasks-empty-new" />} />
            </View>
          }
        />
      )}

      {/* Multi-select Bulk Action Bar */}
      {selectMode ? (
        <View style={[st.bulkBar, { paddingBottom: Math.max(insets.bottom, 10) }]} testID="tasks-bulk-bar">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <Text style={[font.heading, { fontSize: 15 }]}>
              {selectedIds.length} selected
            </Text>
            <View style={{ flexDirection: "row", gap: 12 }}>
              <Pressable onPress={() => setSelectedIds(selectedIds.length === tasks.length ? [] : tasks.map((t) => t.id))} hitSlop={8} testID="bulk-select-all">
                <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 13 }}>
                  {selectedIds.length === tasks.length ? "Clear all" : "Select all"}
                </Text>
              </Pressable>
              <Pressable onPress={exitSelectMode} hitSlop={8} testID="bulk-cancel">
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

      {/* Filter / Group / Sort / Saved Views Modal */}
      <Modal visible={optionsOpen} animationType="slide" transparent onRequestClose={() => setOptionsOpen(false)}>
        <Pressable style={st.modalBackdrop} onPress={() => setOptionsOpen(false)}>
          <Pressable style={[st.modalSheet, { paddingBottom: Math.max(insets.bottom, 20) }]} onPress={() => {}}>
            <View style={st.modalHeader}>
              <Text style={font.heading}>View options</Text>
              <Pressable onPress={() => setOptionsOpen(false)} hitSlop={10} testID="options-close">
                <Icon name="x" size={20} color={colors.muted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: space.lg }}>
              <View style={{ gap: space.xs }}>
                <Text style={st.sectionLabel}>FILTER</Text>
                <View style={st.wrapRow}>
                  {QUICK_FILTERS.map((f) => (
                    <SwitchPill key={f.id} label={f.label} active={quickFilter === f.id}
                      onPress={() => setQuickFilter(f.id)} />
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
                      <Text style={font.tiny}>{v.view}{v.shared ? " | Shared" : ""}</Text>
                    </Pressable>
                    <Pressable onPress={() => viewMut.remove.mutate(v.id)} hitSlop={8} accessibilityLabel={`Delete ${v.name}`}>
                      <Icon name="trash-2" size={16} color={colors.muted} />
                    </Pressable>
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
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Bulk attribute picker modal */}
      <Modal visible={!!bulkSheet} animationType="fade" transparent onRequestClose={() => setBulkSheet(null)}>
        <Pressable style={st.modalBackdrop} onPress={() => setBulkSheet(null)}>
          <Pressable style={[st.modalSheet, { paddingBottom: Math.max(insets.bottom, 20) }]} onPress={() => {}}>
            <View style={st.modalHeader}>
              <Text style={font.heading}>
                {bulkSheet === "status" ? "Set status" : bulkSheet === "priority" ? "Set priority" : "Assign to"}
              </Text>
              <Pressable onPress={() => setBulkSheet(null)} hitSlop={10}>
                <Icon name="x" size={20} color={colors.muted} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 6 }}>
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
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <TaskActions
        task={menuTask}
        knownLabels={knownLabels}
        projectStatuses={selectedProjectStatuses as ProjectStatus[] | undefined}
        initialField={actionField}
        onClose={() => { setMenuTask(null); setActionField(null); }}
      />
    </View>
  );
}

function SwitchPill({
  label,
  active,
  dotColor,
  onPress,
  testID,
}: {
  label: string;
  active: boolean;
  dotColor?: string | null;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        st.pill,
        active && st.pillActive,
        pressed && { opacity: 0.75 },
      ]}
    >
      {dotColor ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor }} /> : null}
      <Text style={[st.pillText, active && st.pillTextActive]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

function MiniAction({ icon, label, onPress, testID }: { icon: Parameters<typeof Icon>[0]["name"]; label: string; onPress: () => void; testID?: string }) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="button" accessibilityLabel={label} hitSlop={4}
      style={({ pressed }) => [st.miniBtn, pressed && { backgroundColor: colors.hover }]}>
      <Icon name={icon} size={12} color={colors.muted} />
      <Text style={st.miniBtnText} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

function BulkBtn({
  icon,
  label,
  tone = "default",
  disabled,
  onPress,
  testID,
}: {
  icon: Parameters<typeof Icon>[0]["name"];
  label: string;
  tone?: "default" | "bad";
  disabled?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable onPress={onPress} disabled={disabled} testID={testID} accessibilityRole="button"
      style={({ pressed }) => [
        st.bulkBtn,
        tone === "bad" && { backgroundColor: colors.badSoft, borderColor: "rgba(251,113,133,0.35)" },
        disabled && { opacity: 0.45 },
        pressed && !disabled && { opacity: 0.75 },
      ]}>
      <Icon name={icon} size={15} color={tone === "bad" ? colors.bad : colors.fg} />
      <Text style={[st.bulkBtnText, tone === "bad" && { color: colors.bad }]}>{label}</Text>
    </Pressable>
  );
}

function SheetPickRow({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => [{ paddingVertical: 12, paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: pressed ? colors.hover : colors.elevated }]}>
      <Text style={font.body}>{label}</Text>
    </Pressable>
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
  const scale = useRefIfReduced();
  const prioInfo = PRIORITIES.find((p) => p.id === item.priority);
  const pop = () => {
    scale.pop();
    onToggleDone();
  };

  return (
    <View style={st.rowWrap}>
      <Pressable
        testID={`task-row-${item.id}`}
        onPress={() => (selectMode ? onToggleSelect() : router.push(`/task/${item.id}`))}
        onLongPress={onLongPress}
        delayLongPress={350}
        style={({ pressed }) => [st.rowMain, pressed && { backgroundColor: colors.hover }, selected && { backgroundColor: colors.brandSoft }]}
      >
        {selectMode ? (
          <Pressable onPress={onToggleSelect} hitSlop={10} testID={`task-select-${item.id}`} style={st.checkTouch}>
            <Icon name={selected ? "check-square" : "square"} size={22} color={selected ? colors.brand : colors.subtle} filled={selected} />
          </Pressable>
        ) : (
          <Pressable
            onPress={pop}
            hitSlop={10}
            testID={`toggle-${item.id}`}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: done }}
            accessibilityLabel={done ? `Mark ${item.title} not done` : `Mark ${item.title} done`}
            style={st.checkTouch}
          >
            <Animated.View style={{ transform: [{ scale: scale.anim }] }}>
              <Icon name={done ? "check-circle" : "circle"} size={22} color={done ? colors.ok : PRIORITY_COLOR[item.priority]} filled={done} />
            </Animated.View>
          </Pressable>
        )}
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={[font.body, done && { textDecorationLine: "line-through", color: colors.subtle }]} numberOfLines={2}>
            {item.title}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {item.assignee ? (
              <Text style={font.tiny}>{item.assignee.name}</Text>
            ) : null}
            {item.checklist && item.checklist.total > 0 ? <Text style={font.tiny}>{`${item.checklist.done}/${item.checklist.total}`}</Text> : null}
            {item.subtasks.total > 0 ? <Text style={font.tiny}>{`${item.subtasks.done}/${item.subtasks.total} sub`}</Text> : null}
            {item.labels.slice(0, 2).map((l) => <Badge key={l} label={l} />)}
          </View>
          {!selectMode ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
              <MiniAction icon="circle" label={item.statusName || (done ? "Done" : "Open")} onPress={() => onQuickAction("status")} testID={`task-quick-status-${item.id}`} />
              <MiniAction icon="flag" label={prioInfo?.label ?? "Priority"} onPress={() => onQuickAction("priority")} testID={`task-quick-priority-${item.id}`} />
              <MiniAction icon="calendar" label={due ? due.text : "Due date"} onPress={() => onQuickAction("due")} testID={`task-quick-due-${item.id}`} />
              <MiniAction icon="user" label={item.assignee ? item.assignee.name.split(" ")[0] : "Assign"} onPress={() => onQuickAction("assignee")} testID={`task-quick-assignee-${item.id}`} />
            </View>
          ) : null}
        </View>
        {item.priority !== "none" ? <View style={[st.prioDot, { backgroundColor: PRIORITY_COLOR[item.priority] }]} /> : null}
      </Pressable>
    </View>
  );
}

function useRefIfReduced() {
  const [anim] = useState(() => new Animated.Value(1));
  const reduce = useReduceMotion();
  return {
    anim,
    pop: () => {
      if (reduce) return;
      Animated.sequence([
        Animated.spring(anim, { toValue: 1.25, useNativeDriver: true, ...SPRING }),
        Animated.spring(anim, { toValue: 1, useNativeDriver: true, ...SPRING }),
      ]).start();
    },
  };
}

const st = StyleSheet.create({
  controls: { paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.xs, gap: space.sm },
  topActionsRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  iconChip: {
    flexDirection: "row", alignItems: "center", gap: 5, minHeight: 36, paddingHorizontal: 10,
    borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface,
  },
  iconChipActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
  iconChipText: { color: colors.fg, fontSize: 13, fontWeight: "600" },
  pillStrip: { flexDirection: "row", gap: 6, paddingVertical: 2 },
  pill: {
    flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, minHeight: 34,
    borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface,
  },
  pillActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
  pillText: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  pillTextActive: { color: colors.brand },
  quickAddRow: {
    flexDirection: "row", alignItems: "center", gap: space.sm,
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
    backgroundColor: colors.surface, paddingHorizontal: space.md, minHeight: 44,
  },
  quickAddInput: { flex: 1, color: colors.fg, fontSize: 15, paddingVertical: 8 },
  quickAddBtn: { backgroundColor: colors.brandFill, paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill },
  moreNewBtn: { paddingHorizontal: 8, paddingVertical: 6 },
  searchRow: {
    flexDirection: "row", alignItems: "center", gap: space.sm,
    backgroundColor: colors.elevated, borderRadius: radius.md, paddingHorizontal: space.md, minHeight: 40,
  },
  searchInput: { flex: 1, color: colors.fg, fontSize: 14, paddingVertical: 6 },
  rowWrap: { borderBottomWidth: hairline, borderColor: colors.line },
  rowMain: { flexDirection: "row", alignItems: "flex-start", gap: space.md, paddingHorizontal: space.lg, paddingVertical: 12, minHeight: TOUCH },
  checkTouch: { minWidth: 28, minHeight: 28, alignItems: "center", justifyContent: "center", marginTop: 2 },
  prioDot: { width: 8, height: 8, borderRadius: 4, marginTop: 8 },
  miniBtn: {
    flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 4,
    borderRadius: radius.pill, backgroundColor: colors.elevated, borderWidth: hairline, borderColor: colors.line,
  },
  miniBtnText: { color: colors.muted, fontSize: 11, fontWeight: "600" },
  groupHeader: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: space.lg, paddingVertical: 8, backgroundColor: colors.bg,
    borderBottomWidth: hairline, borderColor: colors.line,
  },
  column: { width: 278, backgroundColor: colors.elevated, borderRadius: radius.lg, padding: space.md, gap: space.sm, maxHeight: "100%" },
  colHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, paddingBottom: 4 },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md, gap: 8, marginBottom: space.sm, ...shadow },
  bulkBar: {
    position: "absolute", left: 0, right: 0, bottom: 0,
    backgroundColor: colors.surface, borderTopWidth: 1, borderColor: colors.line,
    paddingHorizontal: space.lg, paddingTop: space.md, ...shadow,
  },
  bulkBtn: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: 12, minHeight: 38, borderRadius: radius.pill,
    borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated,
  },
  bulkBtnText: { color: colors.fg, fontSize: 13, fontWeight: "600" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  modalSheet: {
    backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
    padding: space.lg, gap: space.md,
  },
  modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionLabel: { ...font.tiny, fontWeight: "700", color: colors.muted, letterSpacing: 0.6 },
  wrapRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  savedViewRow: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.md, backgroundColor: colors.elevated,
  },
});
