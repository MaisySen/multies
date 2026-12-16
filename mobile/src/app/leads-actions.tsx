/**
 * Native Actions Due & Sequences screen:
 * Calm grouped inset lists with hairline separators for Due Today, Overdue, Upcoming,
 * and Sequences, plus 1-tap Open & Complete with @clientName merge and overdue counter pill.
 */
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { router, Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar, Chip, EmptyState, Icon, Loading, TILE } from "@/components/ui";
import { LoadError, NoAccess } from "@/components/m1-work";
import { noAccess } from "@/lib/contacts-queries";
import { telUrl } from "@/lib/contacts";
import {
  buildSmsUrl,
  buildWhatsAppUrl,
  formatFollowUpLabel,
  humanTimelineKind,
  renderClientMerge,
} from "@/lib/lead-format";
import { useSession } from "@/lib/session";
import { isApiError } from "@/api/transport";
import { colors, font, radius, raised, space, TOUCH } from "@/theme";

type ActionsTab = "due_today" | "overdue" | "upcoming" | "sequences";

interface SequenceStep {
  id: string;
  kind: string;
  delayMs?: number;
  title: string;
  templateBody?: string;
  subject?: string;
  assetId?: string;
}

interface DueActionItem {
  enrollmentId: string;
  sequenceId: string;
  sequenceName: string;
  contactId: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  contactPhoneE164?: string | null;
  contactWhatsappId?: string | null;
  currentStepIndex: number;
  totalSteps: number;
  step: SequenceStep | null;
  nextDueAt: string;
  overdueMs?: number;
}

interface ActionsResponse {
  overdue: DueActionItem[];
  dueNow: DueActionItem[];
  upcoming: DueActionItem[];
}

interface SequenceRow {
  id: string;
  name: string;
  description?: string | null;
  status: "active" | "paused" | "archived";
  stepsJson?: string;
  steps?: SequenceStep[];
}

function parseStepCount(seq: SequenceRow): number {
  if (Array.isArray(seq.steps)) return seq.steps.length;
  if (!seq.stepsJson) return 0;
  try {
    const parsed: unknown = JSON.parse(seq.stepsJson);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function stepChannelLabel(kind?: string | null): string {
  switch ((kind ?? "").toLowerCase()) {
    case "whatsapp":
      return "WhatsApp";
    case "call":
      return "Call";
    case "sms":
      return "SMS";
    case "email":
      return "Email";
    case "tracked_file":
      return "Tracked File";
    case "tracked_page":
      return "Tracked Page";
    case "booking_invite":
      return "Booking Invite";
    case "task":
      return "Task";
    default:
      return humanTimelineKind(kind);
  }
}

async function openHandoff(url: string, label: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(`Could not open ${label}`, "Check that the app is installed on this phone.");
  }
}

export default function LeadsActionsScreen() {
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const { transport, status } = useSession();
  const signedIn = status === "signedIn";

  const [tab, setTab] = useState<ActionsTab>("due_today");
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [togglingSeqId, setTogglingSeqId] = useState<string | null>(null);

  const actionsQuery = useQuery({
    queryKey: ["crm-engage-actions"],
    enabled: signedIn,
    retry: false,
    queryFn: () => transport.request<ActionsResponse>("GET", "/crm/engage/actions"),
  });

  const sequencesQuery = useQuery({
    queryKey: ["crm-engage-sequences"],
    enabled: signedIn,
    retry: false,
    queryFn: () => transport.request<{ sequences: SequenceRow[] }>("GET", "/crm/engage/sequences"),
  });

  const completeMutation = useMutation({
    mutationFn: async (item: DueActionItem) => {
      const name = (item.contactName || "").trim() || item.contactPhone || item.contactEmail || "there";
      const phone = item.contactWhatsappId || item.contactPhoneE164 || item.contactPhone;
      const bodyRaw = item.step?.templateBody || `Hi @clientName, following up on ${item.step?.title || "your inquiry"}.`;
      const merged = renderClientMerge(bodyRaw, name, item.contactEmail, phone);
      const kind = (item.step?.kind ?? "whatsapp").toLowerCase();

      let url: string | null = null;
      let appLabel = "WhatsApp";
      if (kind === "call") {
        url = telUrl(item.contactPhone || item.contactPhoneE164);
        appLabel = "the phone app";
      } else if (kind === "sms") {
        url = buildSmsUrl(item.contactPhoneE164 || item.contactPhone, merged);
        appLabel = "Messages";
      } else if (kind === "email") {
        if (item.contactEmail) {
          const subject = renderClientMerge(item.step?.subject || item.step?.title || "Quick follow-up", name, item.contactEmail, phone);
          url = `mailto:${encodeURIComponent(item.contactEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(merged)}`;
          appLabel = "Mail";
        }
      } else {
        url = buildWhatsAppUrl(phone, merged);
        appLabel = "WhatsApp";
      }

      await transport.request("POST", `/crm/engage/enrollments/${encodeURIComponent(item.enrollmentId)}/complete`, {});
      return { url, appLabel };
    },
    onMutate: (item) => setCompletingId(item.enrollmentId),
    onSuccess: ({ url, appLabel }) => {
      qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      if (url) {
        openHandoff(url, appLabel);
      } else {
        Alert.alert("Step completed", "Marked this follow-up step complete.");
      }
    },
    onError: (err) => {
      Alert.alert("Could not complete action", isApiError(err) ? err.message : "Please try again.");
    },
    onSettled: () => setCompletingId(null),
  });

  const toggleSequenceMutation = useMutation({
    mutationFn: ({ id, nextActive }: { id: string; nextActive: boolean }) =>
      transport.request("POST", `/crm/engage/sequences/${encodeURIComponent(id)}/${nextActive ? "resume" : "pause"}`, {}),
    onMutate: ({ id }) => setTogglingSeqId(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
      qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
    },
    onError: (err) => {
      Alert.alert("Could not update sequence", isApiError(err) ? err.message : "Please try again.");
    },
    onSettled: () => setTogglingSeqId(null),
  });

  const overdue = useMemo(() => actionsQuery.data?.overdue ?? [], [actionsQuery.data?.overdue]);
  const dueNow = useMemo(() => actionsQuery.data?.dueNow ?? [], [actionsQuery.data?.dueNow]);
  const upcoming = useMemo(() => actionsQuery.data?.upcoming ?? [], [actionsQuery.data?.upcoming]);
  const sequences = useMemo(() => sequencesQuery.data?.sequences ?? [], [sequencesQuery.data?.sequences]);

  const activeItems = useMemo(() => {
    if (tab === "overdue") return overdue;
    if (tab === "upcoming") return upcoming;
    return dueNow;
  }, [tab, overdue, dueNow, upcoming]);

  const header = <Stack.Screen options={{ title: "Actions" }} />;

  if (noAccess(actionsQuery.error) || noAccess(sequencesQuery.error)) {
    return <>{header}<NoAccess what="Actions" /></>;
  }

  const onRefresh = () => {
    actionsQuery.refetch();
    sequencesQuery.refetch();
  };

  return (
    <View style={s.screen} testID="leads-actions-screen">
      {header}
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{
          paddingTop: space.sm,
          paddingBottom: insets.bottom + (overdue.length > 0 ? 92 : space.xxl),
          gap: space.sm,
        }}
        refreshControl={
          <RefreshControl
            refreshing={actionsQuery.isRefetching || sequencesQuery.isRefetching}
            onRefresh={onRefresh}
          />
        }
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: space.lg, gap: 6 }}
          testID="leads-actions-tabs"
        >
          <Chip
            label="Due Today"
            selected={tab === "due_today"}
            count={dueNow.length}
            onPress={() => setTab("due_today")}
          />
          <Chip
            label="Overdue"
            selected={tab === "overdue"}
            count={overdue.length}
            onPress={() => setTab("overdue")}
          />
          <Chip
            label="Upcoming"
            selected={tab === "upcoming"}
            count={upcoming.length}
            onPress={() => setTab("upcoming")}
          />
          <Chip
            label="Sequences"
            selected={tab === "sequences"}
            count={sequences.length}
            onPress={() => setTab("sequences")}
          />
        </ScrollView>

        {tab === "sequences" ? (
          sequencesQuery.isPending ? (
            <Loading label="Loading sequences" rows={4} />
          ) : sequencesQuery.error ? (
            <LoadError
              title="Could not load sequences"
              error={sequencesQuery.error}
              onRetry={() => sequencesQuery.refetch()}
            />
          ) : sequences.length === 0 ? (
            <EmptyState
              icon="layers"
              title="No sequences yet"
              body="Create follow-up cadences on the web and control them here."
              art={null}
            />
          ) : (
            <View style={s.groupCard} testID="leads-sequences-list">
              {sequences.map((seq, idx) => {
                const active = seq.status === "active";
                const stepCount = parseStepCount(seq);
                return (
                  <View key={seq.id}>
                    <View style={s.seqRow}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={[font.body, { fontSize: 15.5, fontWeight: "600" }]} numberOfLines={1}>
                          {seq.name}
                        </Text>
                        <Text style={[font.tiny, s.tabular]} numberOfLines={1}>
                          {active ? "Active" : "Paused"} · {stepCount} {stepCount === 1 ? "step" : "steps"}
                        </Text>
                        {seq.description ? (
                          <Text style={font.small} numberOfLines={2}>
                            {seq.description}
                          </Text>
                        ) : null}
                      </View>
                      <Switch
                        value={active}
                        disabled={togglingSeqId === seq.id}
                        onValueChange={(nextActive) =>
                          toggleSequenceMutation.mutate({ id: seq.id, nextActive })
                        }
                        accessibilityLabel={`Toggle ${seq.name}`}
                        testID={`sequence-toggle-${seq.id}`}
                        trackColor={{ true: TILE.green, false: colors.elevated }}
                      />
                    </View>
                    {idx < sequences.length - 1 ? <View style={s.sepInset} /> : null}
                  </View>
                );
              })}
            </View>
          )
        ) : actionsQuery.isPending ? (
          <Loading label="Loading due actions" rows={4} />
        ) : actionsQuery.error ? (
          <LoadError
            title="Could not load actions"
            error={actionsQuery.error}
            onRetry={() => actionsQuery.refetch()}
          />
        ) : activeItems.length === 0 ? (
          <EmptyState
            icon="check-circle"
            title={
              tab === "overdue"
                ? "No overdue actions"
                : tab === "upcoming"
                  ? "No upcoming actions"
                  : "All caught up for today"
            }
            body="Enrolled leads with follow-up steps appear here when due."
            art={null}
          />
        ) : (
          <View style={s.groupCard} testID="leads-actions-list">
            {activeItems.map((item, idx) => {
              const name = (item.contactName || "").trim() || item.contactPhone || item.contactEmail || "Lead";
              const preview = item.step?.templateBody
                ? renderClientMerge(
                    item.step.templateBody,
                    name,
                    item.contactEmail,
                    item.contactPhoneE164 || item.contactPhone,
                  )
                : "";
              const isOverdue = tab === "overdue" || (item.overdueMs ?? 0) > 0;
              const isBusy = completingId === item.enrollmentId;
              return (
                <View key={item.enrollmentId}>
                  <View style={s.actionRow}>
                    <Pressable
                      onPress={() => router.push({ pathname: "/contact/[id]", params: { id: item.contactId } })}
                      style={s.actionTop}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${name}`}
                    >
                      <Avatar name={name} size={36} />
                      <View style={{ flex: 1, gap: 1, minWidth: 0 }}>
                        <View style={s.nameRow}>
                          <Text style={[font.body, { fontSize: 15.5, fontWeight: "600", flexShrink: 1 }]} numberOfLines={1}>
                            {name}
                          </Text>
                          <Text
                            style={[
                              font.tiny,
                              s.tabular,
                              { color: isOverdue ? colors.bad : colors.brand, fontWeight: "600" },
                            ]}
                          >
                            {stepChannelLabel(item.step?.kind)}
                          </Text>
                        </View>
                        <Text style={[font.tiny, s.tabular]} numberOfLines={1}>
                          {item.sequenceName} · Step {item.currentStepIndex + 1} of {Math.max(1, item.totalSteps)}
                        </Text>
                      </View>
                    </Pressable>

                    <View style={s.actionBody}>
                      <View style={s.nameRow}>
                        <Text style={[font.small, { color: colors.fg, fontWeight: "500", flex: 1 }]} numberOfLines={1}>
                          {item.step?.title || "Follow up with lead"}
                        </Text>
                        <Text style={[font.tiny, s.tabular, { color: isOverdue ? colors.bad : colors.subtle }]}>
                          {formatFollowUpLabel(item.nextDueAt)}
                        </Text>
                      </View>
                      {preview ? (
                        <View style={s.quoteBox}>
                          <Text style={font.small} numberOfLines={2}>
                            {preview}
                          </Text>
                        </View>
                      ) : null}
                      <Pressable
                        onPress={() => completeMutation.mutate(item)}
                        disabled={isBusy}
                        accessibilityRole="button"
                        accessibilityLabel={`Open and Complete ${name}`}
                        testID={`action-complete-${item.enrollmentId}`}
                        style={({ pressed }) => [
                          s.completeBtn,
                          {
                            backgroundColor: pressed ? colors.brandHover : colors.brandFill,
                            opacity: isBusy ? 0.6 : 1,
                          },
                        ]}
                      >
                        {isBusy ? (
                          <ActivityIndicator size="small" color={colors.brandFg} />
                        ) : (
                          <Icon name="send" size={14} color={colors.brandFg} />
                        )}
                        <Text style={s.completeBtnText}>Open & Complete</Text>
                      </Pressable>
                    </View>
                  </View>
                  {idx < activeItems.length - 1 ? <View style={s.sepInset} /> : null}
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Bottom Overdue Counter Pill */}
      {overdue.length > 0 ? (
        <View
          style={[s.overdueWrap, { bottom: Math.max(insets.bottom, space.md) }]}
          pointerEvents="box-none"
        >
          <Pressable
            onPress={() => setTab("overdue")}
            accessibilityRole="button"
            accessibilityLabel={`${overdue.length} overdue actions`}
            testID="leads-overdue-pill"
            style={({ pressed }) => [
              s.overduePill,
              { backgroundColor: pressed ? colors.bad : colors.badge },
            ]}
          >
            <Icon name="alert-circle" size={15} color="#FFFFFF" />
            <Text style={[s.overdueText, s.tabular]}>
              {overdue.length} {overdue.length === 1 ? "overdue action" : "overdue actions"}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  groupCard: {
    marginHorizontal: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: "hidden",
  },
  sepInset: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginLeft: space.md,
  },
  seqRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: 13,
    minHeight: 60,
  },
  actionRow: {
    paddingHorizontal: space.md,
    paddingVertical: 13,
    gap: space.sm,
  },
  actionTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  actionBody: {
    paddingLeft: 36 + space.md,
    gap: space.sm,
  },
  quoteBox: {
    borderLeftWidth: 2,
    borderLeftColor: colors.lineStrong,
    paddingLeft: space.sm,
  },
  completeBtn: {
    alignSelf: "flex-start",
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  completeBtnText: {
    color: colors.brandFg,
    fontSize: 13.5,
    fontWeight: "600",
  },
  overdueWrap: {
    position: "absolute",
    left: space.lg,
    right: space.lg,
    alignItems: "center",
  },
  overduePill: {
    minHeight: TOUCH,
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    ...raised,
  },
  overdueText: {
    color: "#FFFFFF",
    fontWeight: "700",
    fontSize: 14,
  },
  tabular: { fontVariant: ["tabular-nums"] },
});
