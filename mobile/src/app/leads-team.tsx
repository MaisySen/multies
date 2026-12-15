/**
 * Native Team Speed-to-Lead & SLA Dashboard:
 * Fetches GET /crm/analytics/overview and GET /crm/analytics/reps.
 * Shows Median Speed-to-Lead, SLA <15m %, Assigned Leads, Uncontacted Leads,
 * Uncontacted SLA Breaches (tap any breach to open /contact/:id), and Rep Leaderboard.
 */
import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { router, Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { Avatar, Badge, Card, Chip, EmptyState, Icon, Loading } from "@/components/ui";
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
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="leads-team-screen">
      {header}
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ paddingTop: space.md, paddingBottom: insets.bottom + space.xxl, gap: space.lg }}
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
          contentContainerStyle={{ paddingHorizontal: space.lg, gap: space.xs }}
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
            {/* 2x2 KPI Grid */}
            <View style={{ marginHorizontal: space.lg, gap: space.sm }} testID="team-kpi-grid">
              <View style={{ flexDirection: "row", gap: space.sm }}>
                <Card style={{ flex: 1, gap: 4 }}>
                  <Text style={font.tiny}>Median Speed-to-Lead</Text>
                  <Text style={[font.title, { color: colors.fg }]} numberOfLines={1} testID="kpi-median-stl">
                    {formatDurationMs(ov.medianSpeedToLeadMs)}
                  </Text>
                  <Text style={font.tiny}>
                    Avg {formatDurationMs(ov.averageSpeedToLeadMs)}
                  </Text>
                </Card>
                <Card style={{ flex: 1, gap: 4 }}>
                  <Text style={font.tiny}>SLA under 15m</Text>
                  <Text
                    style={[
                      font.title,
                      { color: ov.slaUnder15mPct >= 80 ? colors.ok : ov.slaUnder15mPct >= 50 ? colors.warn : colors.bad },
                    ]}
                    numberOfLines={1}
                    testID="kpi-sla-15m"
                  >
                    {Math.round(ov.slaUnder15mPct)}%
                  </Text>
                  <Text style={font.tiny}>Under 5m: {Math.round(ov.slaUnder5mPct)}%</Text>
                </Card>
              </View>

              <View style={{ flexDirection: "row", gap: space.sm }}>
                <Card style={{ flex: 1, gap: 4 }}>
                  <Text style={font.tiny}>Assigned Leads</Text>
                  <Text style={[font.title, { color: colors.fg }]} numberOfLines={1} testID="kpi-assigned">
                    {ov.totalAssignedLeads}
                  </Text>
                  <Text style={font.tiny}>{ov.contactedLeads} contacted</Text>
                </Card>
                <Card style={{ flex: 1, gap: 4 }}>
                  <Text style={font.tiny}>Uncontacted</Text>
                  <Text
                    style={[
                      font.title,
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
                </Card>
              </View>
            </View>

            {/* Uncontacted SLA Breaches */}
            <View style={{ marginHorizontal: space.lg, gap: space.sm }} testID="team-sla-breaches">
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={{ color: colors.subtle, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7 }}>
                  Uncontacted SLA Breaches
                </Text>
                <Badge
                  label={String(breaches.length)}
                  tone={breaches.length > 0 ? "bad" : "ok"}
                />
              </View>

              {breaches.length === 0 ? (
                <Card style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                  <Icon name="check-circle" size={18} color={colors.ok} />
                  <Text style={font.small}>No uncontacted SLA breaches right now.</Text>
                </Card>
              ) : (
                breaches.map((b) => (
                  <Pressable
                    key={b.contactId}
                    onPress={() => router.push({ pathname: "/contact/[id]", params: { id: b.contactId } })}
                    accessibilityRole="button"
                    accessibilityLabel={`Open breach for ${b.name || b.phone || "lead"}`}
                    testID={`breach-${b.contactId}`}
                    style={({ pressed }) => ({
                      backgroundColor: pressed ? colors.hover : colors.surface,
                      borderRadius: radius.lg,
                      borderWidth: 1,
                      borderColor: colors.line,
                      borderLeftWidth: 4,
                      borderLeftColor: colors.bad,
                      padding: space.md,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: space.md,
                    })}
                  >
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={[font.body, { fontWeight: "700" }]} numberOfLines={1}>
                        {b.name || b.phone || b.email || "Lead"}
                      </Text>
                      <Text style={font.tiny} numberOfLines={1}>
                        Via {humanLeadSource(b.leadSource)}
                        {b.ownerName ? ` · Assigned to ${b.ownerName}` : " · Unassigned"}
                      </Text>
                    </View>
                    <View style={{ alignItems: "flex-end", gap: 4 }}>
                      <Badge label={`Waiting ${formatDurationMs(b.waitingMs)}`} tone="bad" icon="clock" />
                      <Icon name="chevron-right" size={16} color={colors.subtle} />
                    </View>
                  </Pressable>
                ))
              )}
            </View>

            {/* Rep Leaderboard */}
            <View style={{ marginHorizontal: space.lg, gap: space.sm }} testID="team-rep-leaderboard">
              <Text style={{ color: colors.subtle, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7 }}>
                Rep Leaderboard
              </Text>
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
                reps.map((rep, idx) => (
                  <Card key={rep.userId} style={{ gap: space.sm }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                      <Avatar name={rep.name || rep.email} size={38} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={[font.body, { fontWeight: "700" }]} numberOfLines={1}>
                          #{idx + 1} {rep.name || rep.email}
                        </Text>
                        <Text style={font.tiny}>
                          {rep.contactedCount}/{rep.assignedCount} contacted · {rep.activitiesCount} activities
                        </Text>
                      </View>
                      <Badge
                        label={`${Math.round(rep.slaUnder15mPct)}% SLA`}
                        tone={rep.slaUnder15mPct >= 80 ? "ok" : rep.slaUnder15mPct >= 50 ? "warn" : "bad"}
                      />
                    </View>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingTop: 4, borderTopWidth: 1, borderTopColor: colors.line }}>
                      <Text style={font.tiny}>
                        Median reply: {formatDurationMs(rep.medianSpeedToLeadMs)}
                      </Text>
                      <Text style={[font.tiny, { color: rep.uncontactedCount > 0 ? colors.warn : colors.ok }]}>
                        {rep.uncontactedCount} uncontacted
                      </Text>
                    </View>
                  </Card>
                ))
              )}
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}
