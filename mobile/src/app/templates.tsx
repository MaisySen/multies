/**
 * MPAR5: Workspace Templates screen. Filter by Project/Task/Doc and launch a template natively.
 */
import { useState } from "react";
import { Alert, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Loading, Segmented } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Sheet } from "@/components/mpar3-ui";
import { m4s } from "@/components/m4-ui";
import type { TemplateItem } from "@/lib/mpar5";
import { useTemplates } from "@/lib/mpar5-queries";
import { useProjects } from "@/lib/queries";
import { success, tick } from "@/lib/haptics";
import { colors, font, radius, space, TOUCH } from "@/theme";

type FilterKind = "all" | "project" | "task" | "doc";
const KIND_LABEL: Record<string, string> = { project: "Project", task: "Task", doc: "Doc" };

function showAlert(title: string, body?: string) {
  if (Platform.OS === "web") globalThis.alert?.(body ? `${title}\n${body}` : title);
  else Alert.alert(title, body);
}

export default function TemplatesScreen() {
  const insets = useSafeAreaInsets();
  const [kind, setKind] = useState<FilterKind>("all");
  const q = useTemplates(kind === "all" ? undefined : kind);
  const projectsQ = useProjects();
  const projects = projectsQ.data ?? [];
  const [selected, setSelected] = useState<TemplateItem | null>(null);
  const [customName, setCustomName] = useState("");
  const [projectId, setProjectId] = useState<string | null>(null);
  const header = <ScreenHeader title="Templates" />;

  if (q.isError) {
    return (
      <View style={m4s.screen} testID="templates-error">
        {header}
        <Problem q={q} what="Templates" testID="templates" />
      </View>
    );
  }

  const items = q.data ?? [];
  const needsProject = selected?.kind === "task";
  const resolvedProjectId = needsProject ? (projectId ?? projects[0]?.id ?? null) : null;

  const applyTemplate = () => {
    if (!selected) return;
    if (needsProject && !resolvedProjectId) return;
    tick();
    q.useTpl.mutate(
      {
        id: selected.id,
        name: customName.trim() || undefined,
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
      },
      {
        onSuccess: (res) => {
          success();
          setSelected(null);
          setCustomName("");
          setProjectId(null);
          const r = res as { task?: { id: string }; doc?: { id: string }; project?: { id: string } } | undefined;
          if (r?.task?.id) router.push(`/task/${r.task.id}` as never);
          else if (r?.doc?.id) router.push(`/doc/${r.doc.id}` as never);
          else if (r?.project?.id) router.push(`/tasks?projectId=${r.project.id}` as never);
          else router.push("/tasks" as never);
        },
        onError: (e) => showAlert("Couldn't apply template", e.message),
      },
    );
  };

  return (
    <View style={m4s.screen} testID="templates-screen">
      {header}
      <View style={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
        <Segmented
          label="Template type"
          value={kind}
          options={[
            { id: "all", label: "All" },
            { id: "project", label: "Projects" },
            { id: "task", label: "Tasks" },
            { id: "doc", label: "Docs" },
          ]}
          onChange={(v) => { tick(); setKind(v); }}
        />
      </View>
      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { tick(); q.refetch(); }} tintColor={colors.brand} />}
      >
        {q.isPending ? (
          <Loading label="Loading templates" rows={4} variant="task" />
        ) : !items.length ? (
          <EmptyState icon="layers" title="No templates found" body="Templates saved from projects, tasks, or docs appear here." />
        ) : (
          items.map((t) => (
            <View key={t.id} testID={`tpl-${t.id}`}>
            <Card style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <Text style={[font.headline, { flex: 1 }]}>{t.name}</Text>
                <Badge label={KIND_LABEL[t.kind] ?? t.kind} tone="brand" />
              </View>
              {t.description ? <Text style={font.small}>{t.description}</Text> : null}
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
                <Text style={font.tiny}>{t.category || "Workspace"}{t.builtIn ? " · Built-in" : ""}</Text>
                <Button
                  label="Use template"
                  variant="secondary"
                  onPress={() => {
                    setSelected(t);
                    setCustomName(t.name);
                    setProjectId(t.kind === "task" ? (projects[0]?.id ?? null) : null);
                  }}
                  testID={`tpl-use-${t.id}`}
                />
              </View>
            </Card>
            </View>
          ))
        )}
      </ScrollView>

      <Sheet
        visible={!!selected}
        title={`Use ${selected?.kind ? KIND_LABEL[selected.kind] ?? selected.kind : ""} template`}
        onClose={() => { setSelected(null); setProjectId(null); }}
        footer={
          <Button
            label="Create now"
            onPress={applyTemplate}
            loading={q.useTpl.isPending}
            disabled={q.useTpl.isPending || (needsProject && !resolvedProjectId)}
            testID="tpl-confirm-btn"
          />
        }
        testID="tpl-sheet"
      >
        <Text style={font.small}>{selected?.description || selected?.name}</Text>
        <TextInput
          value={customName}
          onChangeText={setCustomName}
          placeholder="Name (optional)"
          placeholderTextColor={colors.subtle}
          accessibilityLabel="Template name"
          style={st.input}
          testID="tpl-name-input"
        />
        {needsProject ? (
          <View style={{ gap: space.xs }}>
            <Text style={st.sectionLabel}>PROJECT</Text>
            {projectsQ.isPending ? (
              <Text style={font.small}>Loading projects...</Text>
            ) : projects.length === 0 ? (
              <Text style={font.small}>Create a project first to use a task template.</Text>
            ) : (
              <View style={st.projectList} testID="tpl-project-picker">
                {projects.map((p) => {
                  const active = resolvedProjectId === p.id;
                  return (
                    <Pressable
                      key={p.id}
                      onPress={() => { tick(); setProjectId(p.id); }}
                      accessibilityRole="button"
                      accessibilityLabel={p.name}
                      accessibilityState={{ selected: active }}
                      testID={`tpl-project-${p.id}`}
                      style={[st.projectPill, active && st.projectPillActive]}
                    >
                      {p.color ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: p.color }} /> : null}
                      <Text style={[st.projectPillText, active && st.projectPillTextActive]} numberOfLines={1}>
                        {`${p.key} ${p.name}`}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

const st = StyleSheet.create({
  input: {
    color: colors.fg, fontSize: 15, minHeight: 44, paddingHorizontal: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated,
  },
  sectionLabel: { ...font.tiny, fontWeight: "700", color: colors.muted, letterSpacing: 0.6 },
  projectList: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  projectPill: {
    flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, minHeight: TOUCH,
    borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface,
  },
  projectPillActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
  projectPillText: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  projectPillTextActive: { color: colors.brand },
});
