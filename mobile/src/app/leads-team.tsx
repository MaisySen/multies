/**
 * Native Team Speed-to-Lead & SLA Dashboard:
 * Unified architectural 2x2 KPI grid with tabular-nums, calm grouped inset lists
 * with hairline separators for SLA Breaches and Rep Leaderboard.
 */
import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { Avatar, Chip, EmptyState, Icon, Loading } from "@/components/ui";
import { LoadError, NoAccess } from "@/components/m1-work";
import { noAccess } from "@/lib/contacts-queries";
import { formatDurationMs, humanLeadSource } from "@/lib/lead-format";
import { useSession } from "@/lib/session";
import { colors, font, radius, space } from "@/theme";

interface UncontactedBreach {
  contactId: string;
  name: string;
  phone: string | null;
  email: string | null;
  leadSource: string | null;
  ownerUserId: string | null;
  ownerName: string | null;
  assignedAt: string;
  waitingMs: number;
}

interface SpeedToLeadOverview {
  totalAssignedLeads: number;
  contactedLeads: number;
  uncontactedLeads: number;
  activatedReps: number;
  medianSpeedToLeadMs: number | null;
  averageSpeedToLeadMs: number | null;
  slaUnder5mPct: number;
  slaUnder15mPct: number;
  slaUnder1hPct: number;
  uncontactedBreaches: UncontactedBreach[];
}

interface RepLeaderboardRow {
  userId: string;
  name: string;
  email: string;
  assignedCount: number;
  contactedCount: number;
  uncontactedCount: number;
  medianSpeedToLeadMs: number | null;
  slaUnder15mPct: number;
  activitiesCount: number;
}

type WindowOpt = "7" | "30" | "all";

const WINDOWS: { id: WindowOpt; label: string }[] = [
  { id: "7", label: "Last 7d" },
  { id: "30", label: "Last 30d" },
  { id: "all", label: "All time" },
];

export default function LeadsTeamScreen() {
  const insets = useSafeAreaInsets();
  const { transport, status } = useSession();
  const signedIn = status === "signedIn";
  const [days, setDays] = useState<WindowOpt>("30");

  const qs = days === "all" ? "" : `?days=${days}`;

  const overviewQuery = useQuery({
    queryKey: ["crm-analytics-overview", days],
    enabled: signedIn,
    retry: false,
    queryFn: async () => {
      const raw = await transport.request<SpeedToLeadOverview | { overview: SpeedToLeadOverview }>(
        "GET",
        `/crm/analytics/overview${qs}`,
      );
      if (raw && typeof raw === "object" && "overview" in raw && raw.overview) {
        return raw.overview;
      }
      return raw as SpeedToLeadOverview;
    },
  });

  const repsQuery = useQuery({
    queryKey: ["crm-analytics-reps", days],
    enabled: signedIn,
    retry: false,
    queryFn: () => transport.request<{ reps: RepLeaderboardRow[] }>("GET", `/crm/analytics/reps${qs}`),
  });

  const header = <Stack.Screen options={{ title: "Team Speed-to-Lead" }} />;

  if (noAccess(overviewQuery.error) || noAccess(repsQuery.error)) {
    return <>{header}<NoAccess what="Team Speed-to-Lead" /></>;
  }

  const onRefresh = () => {
    overviewQuery.refetch();
    repsQuery.refetch();
  };

  const ov = overviewQuery.data;
  const reps = repsQuery.data?.reps ?? [];
  const breaches = ov?.uncontactedBreaches ?? [];

  return (
    <View style={s.screen} testID="leads-team-screen">
      {header}
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ paddingTop: space.sm, paddingBottom: insets.bottom + space.xxl, gap: space.lg }}
        refreshControl={
          <RefreshControl
            refreshing={overviewQuery.isRefetching || repsQuery.isRefetching}
            onRefresh={onRefresh}
          />
        }
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: space.lg, gap: 6 }}
        >
          {WINDOWS.map((w) => (
            <Chip
              key={w.id}
              label={w.label}
              selected={days === w.id}
              onPress={() => setDays(w.id)}
            />
          ))}
        </ScrollView>

        {overviewQuery.isPending ? (
          <Loading label="Loading Speed-to-Lead metrics" rows={4} />
        ) : overviewQuery.error ? (
          <LoadError
            title="Could not load team metrics"
            error={overviewQuery.error}
            onRetry={onRefresh}
          />
        ) : ov ? (
          <>
            {/* Unified 2x2 KPI Grid with Hairline Dividers */}
            <View style={s.kpiCard} testID="team-kpi-grid">
              <View style={s.kpiRow}>
                <View style={[s.kpiCell, s.kpiCellLeft]}>
                  <Text style={font.tiny}>Median reply</Text>
                  <Text style={[s.kpiValue, s.tabular]} numberOfLines={1} testID="kpi-median-stl">
                    {formatDurationMs(ov.medianSpeedToLeadMs)}
                  </Text>
                  <Text style={[font.tiny, s.tabular]}>
                    Avg {formatDurationMs(ov.averageSpeedToLeadMs)}
                  </Text>
                </View>
                <View style={s.kpiCell}>
                  <Text style={font.tiny}>SLA under 15m</Text>
                  <Text
                    style={[
                      s.kpiValue,
                      s.tabular,
                      {
                        color:
                          ov.slaUnder15mPct >= 80
                            ? colors.ok
                            : ov.slaUnder15mPct >= 50
                              ? colors.warn
                              : colors.bad,
                      },
                    ]}
                    numberOfLines={1}
                    testID="kpi-sla-15m"
                  >
                    {Math.round(ov.slaUnder15mPct)}%
                  </Text>
                  <Text style={[font.tiny, s.tabular]}>Under 5m: {Math.round(ov.slaUnder5mPct)}%</Text>
                </View>
              </View>

              <View style={s.kpiHDivider} />

              <View style={s.kpiRow}>
                <View style={[s.kpiCell, s.kpiCellLeft]}>
                  <Text style={font.tiny}>Assigned leads</Text>
                  <Text style={[s.kpiValue, s.tabular]} numberOfLines={1} testID="kpi-assigned">
                    {ov.totalAssignedLeads}
                  </Text>
                  <Text style={[font.tiny, s.tabular]}>{ov.contactedLeads} contacted</Text>
                </View>
                <View style={s.kpiCell}>
                  <Text style={font.tiny}>Uncontacted</Text>
                  <Text
                    style={[
                      s.kpiValue,
                      s.tabular,
                      { color: ov.uncontactedLeads > 0 ? colors.warn : colors.ok },
                    ]}
                    numberOfLines={1}
                    testID="kpi-uncontacted"
                  >
                    {ov.uncontactedLeads}
                  </Text>
                  <Text style={font.tiny}>
                    {ov.uncontactedLeads === 0 ? "All caught up" : "Needs first reply"}
                  </Text>
                </View>
              </View>
            </View>

            {/* Uncontacted SLA Breaches */}
            <View style={{ gap: 7 }} testID="team-sla-breaches">
              <View style={s.sectionHeaderRow}>
                <Text style={s.sectionHeader}>Uncontacted SLA Breaches</Text>
                <Text
                  style={[
                    s.sectionCount,
                    s.tabular,
                    { color: breaches.length > 0 ? colors.bad : colors.ok },
                  ]}
                >
                  {breaches.length}
                </Text>
              </View>

              <View style={s.groupCard}>
                {breaches.length === 0 ? (
                  <View style={s.emptyRow}>
                    <Icon name="check-circle" size={17} color={colors.ok} />
                    <Text style={font.small}>No uncontacted SLA breaches right now.</Text>
                  </View>
                ) : (
                  breaches.map((b, idx) => (
                    <View key={b.contactId}>
                      <Pressable
                        onPress={() => router.push({ pathname: "/contact/[id]", params: { id: b.contactId } })}
                        accessibilityRole="button"
                        accessibilityLabel={`Open breach for ${b.name || b.phone || "lead"}`}
                        testID={`breach-${b.contactId}`}
                        style={({ pressed }) => [s.breachRow, pressed && { backgroundColor: colors.hover }]}
                      >
                        <View style={s.breachDot} />
                        <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
                          <Text style={[font.body, { fontSize: 15.5, fontWeight: "600" }]} numberOfLines={1}>
                            {b.name || b.phone || b.email || "Lead"}
                          </Text>
                          <Text style={font.tiny} numberOfLines={1}>
                            Via {humanLeadSource(b.leadSource)}
                            {b.ownerName ? ` · Assigned to ${b.ownerName}` : " · Unassigned"}
                          </Text>
                        </View>
                        <View style={s.breachRight}>
                          <Text style={[s.breachWait, s.tabular]}>
                            {formatDurationMs(b.waitingMs)}
                          </Text>
                          <Icon name="chevron-right" size={16} color={colors.subtle} />
                        </View>
                      </Pressable>
                      {idx < breaches.length - 1 ? <View style={s.sepInset} /> : null}
                    </View>
                  ))
                )}
              </View>
            </View>

            {/* Rep Leaderboard */}
            <View style={{ gap: 7 }} testID="team-rep-leaderboard">
              <Text style={s.sectionHeaderSolo}>Rep Leaderboard</Text>
              {repsQuery.isPending ? (
                <Loading label="Loading rep leaderboard" rows={3} />
              ) : reps.length === 0 ? (
                <EmptyState
                  icon="users"
                  title="No rep activity yet"
                  body="Once leads are assigned to team members, their Speed-to-Lead rankings appear here."
                  art={null}
                />
              ) : (
                <View style={s.groupCard}>
                  {reps.map((rep, idx) => {
                    const slaColor =
                      rep.slaUnder15mPct >= 80
                        ? colors.ok
                        : rep.slaUnder15mPct >= 50
                          ? colors.warn
                          : colors.bad;
                    return (
                      <View key={rep.userId}>
                        <View style={s.repRow}>
                          <Text style={[s.rankText, s.tabular]}>#{idx + 1}</Text>
                          <Avatar name={rep.name || rep.email} size={36} />
                          <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
                            <Text style={[font.body, { fontSize: 15.5, fontWeight: "600" }]} numberOfLines={1}>
                              {rep.name || rep.email}
                            </Text>
                            <Text style={[font.tiny, s.tabular]} numberOfLines={1}>
                              {rep.contactedCount}/{rep.assignedCount} contacted · Median {formatDurationMs(rep.medianSpeedToLeadMs)}
                            </Text>
                          </View>
                          <View style={s.repRight}>
                            <Text style={[s.repSla, s.tabular, { color: slaColor }]}>
                              {Math.round(rep.slaUnder15mPct)}% SLA
                            </Text>
                            <Text
                              style={[
                                font.tiny,
                                s.tabular,
                                { color: rep.uncontactedCount > 0 ? colors.warn : colors.subtle },
                              ]}
                            >
                              {rep.uncontactedCount} open
                            </Text>
                          </View>
                        </View>
                        {idx < reps.length - 1 ? <View style={s.sepRep} /> : null}
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  kpiCard: {
    marginHorizontal: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: "hidden",
  },
  kpiRow: { flexDirection: "row" },
  kpiCell: {
    flex: 1,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: 3,
  },
  kpiCellLeft: {
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.line,
  },
  kpiHDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
  },
  kpiValue: {
    fontSize: 25,
    fontWeight: "700",
    color: colors.fg,
    letterSpacing: -0.4,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginHorizontal: space.lg + 10,
  },
  sectionHeader: {
    color: colors.subtle,
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.7,
  },
  sectionHeaderSolo: {
    color: colors.subtle,
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.7,
    marginHorizontal: space.lg + 10,
  },
  sectionCount: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  groupCard: {
    marginHorizontal: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: "hidden",
  },
  emptyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 14,
  },
  breachRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: 12,
    minHeight: 58,
  },
  breachDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.bad,
  },
  breachRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  breachWait: {
    fontSize: 13.5,
    fontWeight: "700",
    color: colors.bad,
  },
  sepInset: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginLeft: space.md + 8 + space.md,
  },
  repRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 12,
    minHeight: 60,
  },
  rankText: {
    width: 24,
    fontSize: 13,
    fontWeight: "700",
    color: colors.subtle,
    textAlign: "center",
  },
  repRight: {
    alignItems: "flex-end",
    gap: 2,
  },
  repSla: {
    fontSize: 13.5,
    fontWeight: "700",
  },
  sepRep: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginLeft: space.md + 24 + space.sm + 36 + space.sm,
  },
  tabular: { fontVariant: ["tabular-nums"] },
});
