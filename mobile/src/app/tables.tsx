/**
 * MPAR4: Workspace Tables list & creation screen on the phone.
 */
import { useState } from "react";
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Card, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tr } from "@/i18n";
import { useTableActions, useTables } from "@/lib/mpar4-queries";
import { colors, font, radius, space } from "@/theme";

export default function TablesScreen() {
  const insets = useSafeAreaInsets();
  const q = useTables();
  const actions = useTableActions();
  const [title, setTitle] = useState("");
  const header = <ScreenHeader title={tr("m.mpar4.tables_title")} />;

  if (q.isPending) {
    return (
      <View style={st.screen} testID="tables-screen">
        {header}
        <Loading label="Loading tables" rows={5} variant="task" />
      </View>
    );
  }
  if (q.isError) {
    return (
      <View style={st.screen} testID="tables-error">
        {header}
        <Problem q={q} what="Tables" testID="tables" />
      </View>
    );
  }

  const create = async () => {
    try {
      const res = await actions.createTable.mutateAsync({ title: title.trim() || undefined });
      setTitle("");
      router.push({ pathname: "/table/[id]", params: { id: res.table.id } });
    } catch (e) {
      Alert.alert("Couldn't create table", e instanceof Error ? e.message : "Try again.");
    }
  };

  return (
    <View style={st.screen} testID="tables-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { void q.refetch(); }} tintColor={colors.brand} />}
      >
        <View style={{ padding: space.lg }}>
          <Card style={{ padding: space.md, gap: space.sm }}>
            <Text style={font.headline}>New table</Text>
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <TextInput
                value={title}
                onChangeText={setTitle}
                placeholder="Table name"
                placeholderTextColor={colors.subtle}
                style={st.input}
                testID="table-create-title"
              />
              <Button label="Create" onPress={() => void create()} loading={actions.createTable.isPending} testID="table-create-btn" />
            </View>
          </Card>
        </View>

        {q.data.length ? (
          <InsetGroup header={tr("m.mpar4.tables_title")} testID="tables-list">
            {q.data.map((t) => (
              <GroupRow
                key={t.id}
                icon="columns"
                tile="indigo"
                label={t.title}
                onPress={() => router.push({ pathname: "/table/[id]", params: { id: t.id } })}
                testID={`table-row-${t.id}`}
              />
            ))}
          </InsetGroup>
        ) : (
          <EmptyState icon="columns" title="No tables yet" body="Create a table above or inside Docs." />
        )}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  input: { flex: 1, minHeight: 42, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.bg, color: colors.fg, paddingHorizontal: space.md },
});
