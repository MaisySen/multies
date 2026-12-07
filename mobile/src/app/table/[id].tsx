/**
 * MPAR4: Workspace Table detail & row editor screen on the phone.
 */
import { useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { ConfirmSheet } from "@/components/social";
import { tr } from "@/i18n";
import { editableFields, formatCellValue, rowTitle, type TableRow } from "@/lib/mpar4";
import { useTableActions, useTableDetail, useTableRows } from "@/lib/mpar4-queries";
import { colors, font, radius, space } from "@/theme";

export default function TableDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const detail = useTableDetail(id || "");
  const [viewId, setViewId] = useState("");
  const [qText, setQText] = useState("");
  const rowsQuery = useTableRows(id || "", { view: viewId, q: qText });
  const actions = useTableActions(id || "");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TableRow | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);

  const header = <ScreenHeader title={detail.data?.table.title ?? tr("m.mpar4.tables_title")} />;
  if (detail.isPending) {
    return (
      <View style={st.screen} testID="table-detail">
        {header}
        <Loading label="Loading table" rows={5} variant="task" />
      </View>
    );
  }
  if (detail.isError) {
    return (
      <View style={st.screen} testID="table-error">
        {header}
        <Problem q={detail} what="Table" testID="table" />
      </View>
    );
  }

  const { table, fields, views } = detail.data;
  const editable = editableFields(fields);
  const rows = rowsQuery.data?.rows ?? [];
  const saving = actions.createRow.isPending || actions.updateRow.isPending;
  const deleting = actions.deleteRows.isPending;

  const openEditor = (r: TableRow | null) => {
    setConfirmDelete(false);
    setEditing(r);
    setAdding(!r);
    setDraft(r ? { ...r.values } : {});
  };

  const saveDraft = async () => {
    if (saving || deleting) return;
    const cells: Record<string, unknown> = {};
    for (const f of editable) {
      const val = draft[f.id];
      if (val !== undefined) {
        if ((f.type === "number" || f.type === "currency") && typeof val === "string") {
          const n = Number(val);
          cells[f.id] = Number.isFinite(n) ? (f.type === "currency" ? Math.round(n * 100) : n) : null;
        } else {
          cells[f.id] = val;
        }
      }
    }
    try {
      if (editing) {
        await actions.updateRow.mutateAsync({ id: editing.id, cells, version: editing.version });
      } else {
        await actions.createRow.mutateAsync(cells);
      }
      setAdding(false);
      setEditing(null);
      setDraft({});
    } catch (e) {
      Alert.alert("Couldn't save row", e instanceof Error ? e.message : "Try again.");
    }
  };

  return (
    <View style={st.screen} testID="table-detail">
      {header}
      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={rowsQuery.isRefetching} onRefresh={() => { void rowsQuery.refetch(); }} tintColor={colors.brand} />}
      >
        <View style={{ flexDirection: "row", gap: space.sm, alignItems: "center" }}>
          <TextInput
            value={qText}
            onChangeText={setQText}
            placeholder="Filter rows"
            placeholderTextColor={colors.subtle}
            style={[st.input, { flex: 1 }]}
            testID="table-search"
          />
          {table.canEdit ? (
            <Button
              label={tr("m.mpar4.tables_add_row")}
              onPress={() => openEditor(null)}
              testID="table-add-row-open"
            />
          ) : null}
        </View>

        {views.length > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.xs }}>
            {views.map((v) => {
              const selected = (viewId || views[0]?.id) === v.id;
              return (
                <Pressable key={v.id} onPress={() => setViewId(v.id)} style={[st.chip, selected && st.chipActive]}>
                  <Text style={[font.small, selected && { color: colors.brand, fontWeight: "600" }]}>{v.name}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {(adding || editing) && table.canEdit ? (
          <View testID="table-row-editor">
            <Card style={{ padding: space.md, gap: space.sm }}>
              <Text style={font.headline}>{editing ? `Edit ${rowTitle(fields, editing)}` : tr("m.mpar4.tables_add_row")}</Text>
            {editable.map((f) => {
              if (f.type === "checkbox") {
                return (
                  <View key={f.id} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Text style={font.body}>{f.name}</Text>
                    <Switch value={!!draft[f.id]} onValueChange={(v) => setDraft((p) => ({ ...p, [f.id]: v }))} />
                  </View>
                );
              }
              if (f.type === "select" && f.config?.options?.length) {
                return (
                  <View key={f.id} style={{ gap: 6 }}>
                    <Text style={font.small}>{f.name}</Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                      {f.config.options.map((o) => {
                        const on = draft[f.id] === o.id;
                        return (
                          <Pressable key={o.id} onPress={() => setDraft((p) => ({ ...p, [f.id]: o.id }))} style={[st.chip, on && st.chipActive]}>
                            <Text style={[font.small, on && { color: colors.brand, fontWeight: "600" }]}>{o.label}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                );
              }
              const rawVal = draft[f.id];
              const strVal =
                f.type === "currency" && typeof rawVal === "number"
                  ? String(rawVal / 100)
                  : rawVal == null
                    ? ""
                    : String(rawVal);
              return (
                <View key={f.id} style={{ gap: 4 }}>
                  <Text style={font.small}>{f.name}</Text>
                  <TextInput
                    value={strVal}
                    onChangeText={(txt) => setDraft((p) => ({ ...p, [f.id]: txt }))}
                    keyboardType={f.type === "number" || f.type === "currency" ? "numeric" : "default"}
                    placeholder={f.name}
                    placeholderTextColor={colors.subtle}
                    style={st.input}
                    testID={`table-field-input-${f.id}`}
                  />
                </View>
              );
            })}
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <Button
                label={tr("m.mpar4.tables_save_row")}
                onPress={() => void saveDraft()}
                loading={saving}
                disabled={deleting}
                style={{ flex: 1 }}
                testID="table-save-row-btn"
              />
              {editing ? (
                <Button
                  label="Delete"
                  variant="danger"
                  loading={deleting}
                  disabled={saving}
                  onPress={() => setConfirmDelete(true)}
                  testID="table-delete-row-btn"
                />
              ) : null}
              <Button
                label="Cancel"
                variant="secondary"
                disabled={saving || deleting}
                onPress={() => {
                  setConfirmDelete(false);
                  setAdding(false);
                  setEditing(null);
                }}
              />
            </View>
          </Card>
          </View>
        ) : null}

        {rowsQuery.isPending ? (
          <Loading label="Loading rows" rows={4} variant="task" />
        ) : rowsQuery.isError ? (
          <Problem q={rowsQuery} what="Table rows" testID="table-rows" />
        ) : rows.length ? (
          rows.map((r) => (
            <Pressable key={r.id} onPress={() => table.canEdit && openEditor(r)} testID={`table-row-${r.id}`}>
              <Card style={{ padding: space.md, gap: 6 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={font.headline}>{rowTitle(fields, r)}</Text>
                  <Badge label={`#${r.seq}`} tone="neutral" />
                </View>
                {fields.slice(1).map((f) => {
                  const text = formatCellValue(f, r.values[f.id], r.labels?.[f.id]);
                  if (!text) return null;
                  return (
                    <View key={f.id} style={{ flexDirection: "row", justifyContent: "space-between", gap: space.md }}>
                      <Text style={font.small}>{f.name}</Text>
                      <Text style={[font.small, { color: colors.fg, fontWeight: "500" }]}>{text}</Text>
                    </View>
                  );
                })}
              </Card>
            </Pressable>
          ))
        ) : (
          <EmptyState icon="columns" title="No matching rows" body="Add a row or clear your filter." />
        )}
      </ScrollView>
      <ConfirmSheet
        visible={confirmDelete && !!editing}
        title={editing ? `Delete ${rowTitle(fields, editing)}?` : "Delete row?"}
        body="This row will be removed from the table."
        confirmLabel="Delete"
        cancelLabel={tr("common.cancel")}
        busy={deleting}
        onConfirm={async () => {
          if (!editing || deleting) return;
          try {
            await actions.deleteRows.mutateAsync([editing.id]);
            setConfirmDelete(false);
            setEditing(null);
            setDraft({});
          } catch (e) {
            setConfirmDelete(false);
            Alert.alert("Couldn't delete row", e instanceof Error ? e.message : "Try again.");
          }
        }}
        onClose={() => setConfirmDelete(false)}
        testID="table-delete-confirm"
      />
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  input: { minHeight: 42, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.bg, color: colors.fg, paddingHorizontal: space.md },
  chip: { paddingHorizontal: space.md, paddingVertical: 7, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  chipActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
});
