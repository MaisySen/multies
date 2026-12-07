/**
 * MPAR5: Dashboards hub. Switch between saved dashboards, inspect live widget metrics,
 * or create a team starter dashboard in one tap.
 */
import { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, IconButton, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Hero, m4s } from "@/components/m4-ui";
import { success, tick } from "@/lib/haptics";
import { useDashboardData, useDashboardMutations, useDashboards } from "@/lib/mpar5-queries";
import { colors, font, radius, space } from "@/theme";

export default function DashboardsScreen() {
  const insets = useSafeAreaInsets();
  const listQ = useDashboards();
  const mut = useDashboardMutations();
  const dashboards = useMemo(() => listQ.data ?? [], [listQ.data]);
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => {
    if (!activeId && dashboards.length > 0) setActiveId(dashboards[0].id);
  }, [activeId, dashboards]);

  const dataQ = useDashboardData(activeId);
  const createStarter = () => {
    if (mut.createStarter.isPending) return;
    tick();
    mut.createStarter.mutate(undefined, {
      onSuccess: (r) => { success(); if (r?.dashboard?.id) setActiveId(r.dashboard.id); },
      onError: (e) => Alert.alert("Couldn't create dashboard", e.message),
    });
  };
  const header = (
    <ScreenHeader
      title="Dashboards"
      right={<IconButton icon="plus" label="New starter dashboard" onPress={createStarter} disabled={mut.createStarter.isPending} testID="dashboards-new-starter" />}
    />
  );

  if (listQ.isError) {
    return (
      <View style={m4s.screen} testID="dashboards-error">
        {header}
        <Problem q={listQ} what="Dashboards" testID="dashboards" />
      </View>
    );
  }

  return (
    <View style={m4s.screen} testID="dashboards-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={
          <RefreshControl
            refreshing={listQ.isRefetching || dataQ.isRefetching}
            onRefresh={() => { tick(); void listQ.refetch(); if (activeId) void dataQ.refetch(); }}
            tintColor={colors.brand}
          />
        }
      >
        <Hero
          title={dashboards.length ? `${dashboards.length} ${dashboards.length === 1 ? "Dashboard" : "Dashboards"}` : "Dashboards"}
          subtitle="Live numbers across tasks, deadlines, and team workload."
          testID="dashboards-hero"
        />

        {listQ.isPending ? (
          <Loading label="Loading dashboards" rows={4} variant="task" />
        ) : !dashboards.length ? (
          <EmptyState
            icon="columns"
            title="No dashboards yet"
            body="Create a starter team dashboard to see live task counts and activity."
            action={<Button label="Create starter dashboard" icon="plus" onPress={createStarter} loading={mut.createStarter.isPending} testID="dashboards-create" />}
          />
        ) : (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {dashboards.map((d) => {
                const selected = d.id === activeId;
                return (
                  <Pressable
                    key={d.id}
                    testID={`dash-tab-${d.id}`}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    accessibilityLabel={d.name}
                    hitSlop={4}
                    onPress={() => { tick(); setActiveId(d.id); }}
                    style={[st.tab, selected && st.tabActive]}
                  >
                    <Text style={[st.tabText, selected && { color: colors.brand }]}>{d.name}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            {dataQ.isError ? (
              <Problem q={dataQ} what="Dashboard widgets" testID="dashboards-data" />
            ) : dataQ.isPending ? (
              <Loading label="Computing widgets" rows={3} variant="task" />
            ) : dataQ.data ? (
              <View style={{ gap: space.md }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={font.headline}>{dataQ.data.dashboard.name}</Text>
                  <Badge label={dataQ.data.timeZone} />
                </View>
                {dataQ.data.widgets.map((w, idx) => {
                  const payload = (w.data ?? {}) as Record<string, unknown>;
                  const title = String(payload.label ?? payload.title ?? dataQ.data?.dashboard.widgets[idx]?.title ?? `Widget ${idx + 1}`);
                  const value =
                    payload.value !== undefined
                      ? String(payload.value)
                      : payload.count !== undefined
                        ? String(payload.count)
                        : typeof payload.total === "number"
                          ? String(payload.total)
                          : "No data";
                  const unit = payload.unit ? ` ${String(payload.unit)}` : "";
                  return (
                    <View key={w.id} testID={`dash-widget-${w.id}`}>
                    <Card style={{ gap: 6 }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <Text style={font.small}>{title}</Text>
                        <Badge label={w.type.replace(/_/g, " ")} />
                      </View>
                      {w.error ? (
                        <Text style={{ color: colors.bad, fontSize: 13 }}>{w.error}</Text>
                      ) : (
                        <Text style={{ fontSize: 28, fontWeight: "700", color: colors.fg, fontVariant: ["tabular-nums"] }}>
                          {value}{unit}
                        </Text>
                      )}
                    </Card>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  tab: {
    paddingHorizontal: 14, minHeight: 40, justifyContent: "center",
    borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface,
  },
  tabActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
  tabText: { color: colors.muted, fontSize: 14, fontWeight: "600" },
});
