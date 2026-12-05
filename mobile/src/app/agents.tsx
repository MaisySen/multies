/**
 * MPAR5: Agents & Agent Inboxes directory with pause/resume controls and quick links to Approvals & AI Control.
 */
import { Alert, RefreshControl, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Banner, Button, Card, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tick } from "@/lib/haptics";
import { useAgentsDirectory } from "@/lib/mpar5-queries";
import { colors, font, space } from "@/theme";

export default function AgentsScreen() {
  const insets = useSafeAreaInsets();
  const { inboxes, members, toggleInbox, toggleMember } = useAgentsDirectory();
  const header = <ScreenHeader title="AI Agents" />;

  if (inboxes.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="agents-error">
        {header}
        <Problem q={inboxes} what="AI Agents" testID="agents" />
      </View>
    );
  }

  const inboxList = inboxes.data ?? [];
  const memberList = members.data ?? [];

  const flipInbox = (id: string, paused: boolean) => {
    tick();
    toggleInbox.mutate(
      { id, status: paused ? "active" : "paused" },
      { onError: (e) => Alert.alert("Couldn't update agent", e.message) },
    );
  };

  const flipMember = (userId: string, paused: boolean) => {
    tick();
    toggleMember.mutate(
      { userId, paused: !paused },
      { onError: (e) => Alert.alert("Couldn't update agent", e.message) },
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="agents-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        refreshControl={
          <RefreshControl
            refreshing={inboxes.isRefetching || members.isRefetching}
            onRefresh={() => { tick(); void inboxes.refetch(); void members.refetch(); }}
            tintColor={colors.brand}
          />
        }
      >
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm, flexDirection: "row", gap: space.sm }}>
          <View style={{ flex: 1 }}>
            <Button label="Approvals queue" variant="secondary" icon="approvals" onPress={() => router.push("/review" as never)} testID="agents-approvals-btn" />
          </View>
          <View style={{ flex: 1 }}>
            <Button label="AI Control" variant="secondary" icon="shield" onPress={() => router.push("/ai-control" as never)} testID="agents-control-btn" />
          </View>
        </View>

        {members.isError ? <Banner tone="warn" icon="alert-circle" text="Couldn't load workspace agent members." /> : null}
        {inboxes.isPending ? (
          <Loading label="Loading agents" rows={4} variant="task" />
        ) : !inboxList.length && !memberList.length ? (
          <EmptyState icon="bot" title="No AI agents configured" body="Add agent inboxes or team AI members from your workspace." />
        ) : (
          <>
            {inboxList.length ? (
              <View style={{ paddingHorizontal: space.lg, gap: space.sm }}>
                <Text style={[font.tiny, { fontWeight: "700", color: colors.muted, letterSpacing: 0.6 }]}>AGENT INBOXES</Text>
                {inboxList.map((a) => {
                  const isPaused = a.status === "paused" || !!a.paused;
                  return (
                    <View key={a.id} testID={`agent-inbox-${a.id}`}>
                    <Card style={{ gap: space.sm }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <Text style={font.headline}>{a.name}</Text>
                        <Badge label={isPaused ? "Paused" : "Active"} tone={isPaused ? "warn" : "ok"} />
                      </View>
                      {a.address ? <Text style={font.small}>{a.address}</Text> : null}
                      {a.description ? <Text style={font.small}>{a.description}</Text> : null}
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <Text style={font.tiny}>Approval: {a.approvalMode ?? "always"}{a.pendingApprovals ? ` · ${a.pendingApprovals} waiting` : ""}</Text>
                        <Button
                          label={isPaused ? "Resume" : "Pause"}
                          variant="secondary"
                          loading={toggleInbox.isPending && toggleInbox.variables?.id === a.id}
                          onPress={() => flipInbox(a.id, isPaused)}
                          testID={`agent-toggle-${a.id}`}
                        />
                      </View>
                    </Card>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {memberList.length ? (
              <InsetGroup header="Workspace Agent Members">
                {memberList.map((m) => {
                  const isPaused = typeof m.disabled === "boolean" ? m.disabled : !!m.paused;
                  return (
                  <GroupRow
                    key={m.userId}
                    icon="cpu"
                    tile="purple"
                    label={m.name}
                    sub={m.inbox?.address || m.title || m.email || undefined}
                    value={isPaused ? "Paused" : "Active"}
                    toggle={{
                      value: !isPaused,
                      disabled: toggleMember.isPending && toggleMember.variables?.userId === m.userId,
                      onChange: () => flipMember(m.userId, isPaused),
                    }}
                    testID={`team-agent-${m.userId}`}
                  />
                  );
                })}
              </InsetGroup>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}
