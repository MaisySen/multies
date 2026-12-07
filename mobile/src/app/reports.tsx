/**
 * MPAR5: Reports & Workload analytics screen backed by GET /api/reports/dashboard and GET /api/workload.
 */
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Banner, Card, Loading, Segmented } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ProgressBar, ScreenHeader } from "@/components/m3-ui";
import { formatDurationHours } from "@/lib/mpar5";
import { useReportsDashboard, useWorkload } from "@/lib/mpar5-queries";
import { tick } from "@/lib/haptics";
import { colors, font, space } from "@/theme";

export default function ReportsScreen() {
  const insets = useSafeAreaInsets();
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const reportQ = useReportsDashboard(Number(days));
  const workloadQ = useWorkload();
  const header = <ScreenHeader title="Reports" />;

  if (reportQ.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="reports-error">
        {header}
        <Problem q={reportQ} what="Reports" testID="reports" />
      </View>
    );
  }

  const r = reportQ.data;
  const wl = workloadQ.data;
  const totalTasks = Math.max(1, r?.tasks.total ?? 1);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="reports-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={
          <RefreshControl
            refreshing={reportQ.isRefetching || workloadQ.isRefetching}
            onRefresh={() => { tick(); void reportQ.refetch(); void workloadQ.refetch(); }}
            tintColor={colors.brand}
          />
        }
      >
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
          <Segmented
            label="Time range"
            value={days}
            options={[{ id: "7", label: "7 days" }, { id: "30", label: "30 days" }, { id: "90", label: "90 days" }]}
            onChange={(v) => { tick(); setDays(v); }}
          />
        </View>

        {reportQ.isPending || !r ? (
          <Loading label="Loading reports" rows={5} variant="task" />
        ) : (
          <>
            {workloadQ.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load team workload." /> : null}
            <View style={{ paddingHorizontal: space.lg, gap: space.sm }}>
              <View style={st.kpiRow}>
                <KpiBox label="Open tasks" value={String(r.tasks.open)} />
                <KpiBox label="Completed" value={String(r.tasks.completedInRange)} tone="ok" />
              </View>
              <View style={st.kpiRow}>
                <KpiBox label="Overdue" value={String(r.tasks.overdue)} tone={r.tasks.overdue > 0 ? "bad" : "ok"} />
                <KpiBox label="Hours logged" value={formatDurationHours(r.time.totalSeconds)} />
              </View>
            </View>

            {r.tasks.byStatus.length ? (
              <Card style={{ marginHorizontal: space.lg, gap: space.md }}>
                <Text style={font.headline}>Tasks by status</Text>
                {r.tasks.byStatus.map((s) => (
                  <View key={`${s.name}-${s.category}`} style={{ gap: 4 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={font.small}>{s.name}</Text>
                      <Text style={font.small}>{s.count}</Text>
                    </View>
                    <ProgressBar
                      value={(s.count / totalTasks) * 100}
                      tone={s.category === "done" ? "ok" : s.category === "doing" ? "warn" : "brand"}
                      label={`${s.name} progress`}
                    />
                  </View>
                ))}
              </Card>
            ) : null}

            <Card style={{ marginHorizontal: space.lg, gap: space.sm }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={font.headline}>Deals pipeline</Text>
                <Badge label={r.deals.currency} />
              </View>
              <Text style={font.body}>Open ({r.deals.openCount}): {r.deals.currency} {r.deals.openValue.toLocaleString()}</Text>
              <Text style={font.small}>Won total: {r.deals.currency} {r.deals.wonValue.toLocaleString()}</Text>
            </Card>

            {wl?.people?.length ? (
              <InsetGroup header={`Team workload (${wl.unit ?? "hours"})`}>
                {wl.people.map((p, idx) => {
                  const load = p.total?.load ?? p.total?.count ?? p.assigned ?? 0;
                  const overdueCount = typeof p.overdue === "number" ? p.overdue : (p.overdue?.count ?? 0);
                  return (
                    <GroupRow
                      key={p.id ?? `unassigned-${idx}`}
                      icon={p.type === "agent" ? "cpu" : "user"}
                      tile={p.type === "agent" ? "purple" : "blue"}
                      label={p.name}
                      value={`${load}${p.capacity ? ` / ${p.capacity}` : ""}`}
                      sub={overdueCount > 0 ? `${overdueCount} overdue` : undefined}
                    />
                  );
                })}
              </InsetGroup>
            ) : null}

            {r.tasks.overdueList.length ? (
              <InsetGroup header="Attention needed">
                {r.tasks.overdueList.map((t) => (
                  <GroupRow
                    key={t.id}
                    icon="alert-circle"
                    tile="red"
                    label={t.title}
                    sub={t.assignee ?? "Unassigned"}
                    value={t.ref}
                    chevron
                    onPress={() => router.push(`/task/${t.id}` as never)}
                  />
                ))}
              </InsetGroup>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

function KpiBox({ label, value, tone }: { label: string; value: string; tone?: "ok" | "bad" }) {
  return (
    <Card style={st.kpiBox}>
      <Text style={font.tiny}>{label}</Text>
      <Text style={[st.kpiVal, tone === "ok" && { color: colors.ok }, tone === "bad" && { color: colors.bad }]}>{value}</Text>
    </Card>
  );
}

const st = StyleSheet.create({
  kpiRow: { flexDirection: "row", gap: space.md },
  kpiBox: { flex: 1, flexBasis: 0, gap: 4, padding: space.md },
  kpiVal: { fontSize: 24, fontWeight: "700", color: colors.fg, fontVariant: ["tabular-nums"] },
});
