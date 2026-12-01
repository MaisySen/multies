/**
 * MPAR4: Contracts hub on the phone. Lists templates for guided interviews and recent generated contracts.
 */
import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tr } from "@/i18n";
import { tick } from "@/lib/haptics";
import { useContracts } from "@/lib/mpar4-queries";
import { colors, radius, space } from "@/theme";

export default function ContractsScreen() {
  const insets = useSafeAreaInsets();
  const q = useContracts();
  const [tab, setTab] = useState<"templates" | "recent">("templates");
  const header = <ScreenHeader title={tr("m.mpar4.contracts_title")} />;

  if (q.isPending) {
    return (
      <View style={st.screen} testID="contracts-screen">
        {header}
        <Loading label="Loading contracts" rows={5} variant="task" />
      </View>
    );
  }
  if (q.isError) {
    return (
      <View style={st.screen} testID="contracts-error">
        {header}
        <Problem q={q} what="Contracts" testID="contracts" />
      </View>
    );
  }

  const data = q.data;
  const templates = data.templates.filter((t) => !t.retired);

  return (
    <View style={st.screen} testID="contracts-screen">
      {header}
      <View style={st.tabs}>
        {(["templates", "recent"] as const).map((k) => {
          const active = tab === k;
          return (
            <Pressable
              key={k}
              onPress={() => {
                tick();
                setTab(k);
              }}
              testID={`contracts-tab-${k}`}
              style={[st.tab, active && st.tabActive]}
            >
              <Text style={[st.tabText, active && st.tabTextActive]}>
                {k === "templates" ? tr("m.mpar4.contracts_templates") : tr("m.mpar4.contracts_recent")}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { void q.refetch(); }} tintColor={colors.brand} />}
      >
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.md }}>
          <Banner icon="info" text={data.note} />
        </View>
        {tab === "templates" ? (
          templates.length ? (
            <InsetGroup header={tr("m.mpar4.contracts_templates")} testID="contracts-template-list">
              {templates.map((t) => (
                <GroupRow
                  key={t.id}
                  icon="file-text"
                  tile="blue"
                  label={t.name}
                  sub={t.description}
                  value={`${t.questionCount} questions`}
                  onPress={() => router.push({ pathname: "/contract/[id]", params: { id: t.id } })}
                  testID={`contract-tpl-${t.id}`}
                />
              ))}
            </InsetGroup>
          ) : (
            <EmptyState icon="file-text" title="No templates available" body="Ask an admin to restore or add a contract template." />
          )
        ) : data.recent.length ? (
          <InsetGroup header={tr("m.mpar4.contracts_recent")} testID="contracts-recent-list">
            {data.recent.map((r) => (
              <GroupRow
                key={r.id}
                icon="doc"
                tile="indigo"
                label={r.title}
                sub={r.reminders ? `${r.reminders} renewal reminder` : undefined}
                onPress={() => router.push({ pathname: "/doc/[id]", params: { id: r.docId } })}
                testID={`contract-run-${r.id}`}
              />
            ))}
          </InsetGroup>
        ) : (
          <EmptyState icon="file-text" title="No generated contracts yet" body="Pick a template to create your first contract." />
        )}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  tabs: { flexDirection: "row", marginHorizontal: space.lg, backgroundColor: colors.elevated, borderRadius: radius.md, padding: 3, gap: 3 },
  tab: { flex: 1, minHeight: 38, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  tabActive: { backgroundColor: colors.surface },
  tabText: { fontSize: 14, fontWeight: "500", color: colors.muted },
  tabTextActive: { color: colors.fg, fontWeight: "600" },
});
