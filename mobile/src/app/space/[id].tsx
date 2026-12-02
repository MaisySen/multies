/**
 * MPAR5: Single Team Space hub showing projects, channels, goals, rooms, members, and announcements.
 */
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { m4s } from "@/components/m4-ui";
import { tick } from "@/lib/haptics";
import { useSpaceDetail } from "@/lib/mpar5-queries";
import { openMeeting } from "@/lib/meetings";
import { API_BASE } from "@/config";
import { colors, font, space } from "@/theme";

export default function SpaceDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const q = useSpaceDetail(id ?? "");
  const header = <ScreenHeader title={q.data?.unit.name ?? "Team Space"} back="Spaces" />;

  if (q.isError) {
    return (
      <View style={m4s.screen} testID="space-detail-error">
        {header}
        <Problem q={q} what="Space" testID="space-detail" />
      </View>
    );
  }

  const d = q.data;

  return (
    <View style={m4s.screen} testID="space-detail-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.sm }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { tick(); q.refetch(); }} tintColor={colors.brand} />}
      >
        {q.isPending || !d ? (
          <Loading label="Loading space" rows={5} variant="task" />
        ) : (
          <>
            <View style={st.descBox}>
              {d.unit.description ? <Text style={[font.body, { marginBottom: 6 }]}>{d.unit.description}</Text> : null}
              <View style={{ flexDirection: "row", gap: 6 }}>
                <Badge label={d.canManage ? "Lead" : d.isMember ? "Member" : "Viewer"} tone="brand" />
                <Badge label={`${d.members.length} members`} />
              </View>
            </View>

            <InsetGroup header="Projects">
              {d.projects.length ? (
                d.projects.map((p) => (
                  <GroupRow
                    key={p.id}
                    icon="briefcase"
                    tile="orange"
                    label={p.name}
                    value={p.key}
                    chevron
                    onPress={() => { tick(); router.push(`/tasks?projectId=${p.id}&spaceId=${d.unit.id}` as never); }}
                    testID={`space-project-${p.id}`}
                  />
                ))
              ) : (
                <View style={st.emptyRow}><Text style={font.small}>No projects in this space yet.</Text></View>
              )}
            </InsetGroup>

            <InsetGroup header="Channels">
              {d.channels.length ? (
                d.channels.map((c) => (
                  <GroupRow
                    key={c.id}
                    icon="hash"
                    tile="green"
                    label={`#${c.name}`}
                    value={c.private ? "Private" : "Open"}
                    chevron
                    onPress={() => { tick(); router.push(`/chat/${c.id}` as never); }}
                    testID={`space-channel-${c.id}`}
                  />
                ))
              ) : (
                <View style={st.emptyRow}><Text style={font.small}>No channels linked to this space.</Text></View>
              )}
            </InsetGroup>

            {d.goals.length ? (
              <InsetGroup header="Goals">
                {d.goals.map((g) => (
                  <GroupRow
                    key={g.id}
                    icon="flag"
                    tile="teal"
                    label={g.name}
                    value={g.progress !== undefined ? `${Math.round(g.progress)}%` : undefined}
                    chevron
                    onPress={() => { tick(); router.push("/goals" as never); }}
                  />
                ))}
              </InsetGroup>
            ) : null}

            <InsetGroup header="Meeting rooms">
              {d.rooms.length ? (
                d.rooms.map((r) => (
                  <GroupRow
                    key={r.id}
                    icon="video"
                    tile="teal"
                    label={r.title ?? r.name ?? "Meeting room"}
                    value={r.active === false ? "Paused" : "Join"}
                    chevron={r.active !== false}
                    onPress={r.active === false ? undefined : () => { tick(); void openMeeting(r.joinUrl || `${API_BASE}/app/rooms/${r.id}`); }}
                    testID={`space-room-${r.id}`}
                  />
                ))
              ) : (
                <View style={st.emptyRow}><Text style={font.small}>No fixed meeting rooms in this space yet.</Text></View>
              )}
            </InsetGroup>

            <InsetGroup header="Members">
              {d.members.length ? (
                d.members.map((m) => (
                  <GroupRow
                    key={m.userId}
                    icon="user"
                    tile="blue"
                    label={m.name || m.email}
                    sub={m.email}
                    value={m.role === "owner" ? "Owner" : m.role === "admin" ? "Admin" : m.role === "member" ? "Member" : m.role}
                  />
                ))
              ) : (
                <View style={st.emptyRow}><Text style={font.small}>No members yet.</Text></View>
              )}
            </InsetGroup>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  descBox: { marginHorizontal: space.lg, marginTop: space.sm, backgroundColor: colors.surface, borderRadius: 14, padding: space.lg },
  emptyRow: { padding: space.lg },
});
