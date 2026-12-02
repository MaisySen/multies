/**
 * MPAR5: Company Lobby showing announcements, post composer, upcoming meetings, spaces, and who is away.
 */
import { useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { m4s } from "@/components/m4-ui";
import { success, tick } from "@/lib/haptics";
import { useLobby, usePostLobbyAnnouncement } from "@/lib/mpar5-queries";
import { openMeeting } from "@/lib/meetings";
import { openChatUrl } from "@/components/chat";
import { parseLinks } from "@/lib/linkify";
import { API_BASE } from "@/config";
import { shortDate } from "@/lib/format";
import { colors, font, radius, space } from "@/theme";

export default function LobbyScreen() {
  const insets = useSafeAreaInsets();
  const q = useLobby();
  const postMut = usePostLobbyAnnouncement();
  const [draft, setDraft] = useState("");
  const header = <ScreenHeader title="Company Lobby" />;

  if (q.isError) {
    return (
      <View style={m4s.screen} testID="lobby-error">
        {header}
        <Problem q={q} what="Company Lobby" testID="lobby" />
      </View>
    );
  }

  const d = q.data;

  const publish = () => {
    const body = draft.trim();
    if (!body) return;
    tick();
    postMut.mutate(
      { body },
      {
        onSuccess: () => { setDraft(""); success(); },
        onError: (e) => Alert.alert("Couldn't post announcement", e.message),
      },
    );
  };

  return (
    <KeyboardAvoidingView style={m4s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined} testID="lobby-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { tick(); q.refetch(); }} tintColor={colors.brand} />}
      >
        {q.isPending || !d ? (
          <Loading label="Loading lobby" rows={5} variant="task" />
        ) : (
          <>
            {d.canPostAnnouncement ? (
              <Card style={{ marginHorizontal: space.lg, marginTop: space.sm, gap: space.sm }}>
                <Text style={font.headline}>Post an announcement</Text>
                <TextInput
                  value={draft}
                  onChangeText={setDraft}
                  placeholder="Share an update with the whole workspace..."
                  placeholderTextColor={colors.subtle}
                  accessibilityLabel="Announcement text"
                  multiline
                  style={st.input}
                  testID="lobby-compose-input"
                />
                <Button label="Post update" icon="send" onPress={publish} loading={postMut.isPending} disabled={!draft.trim()} testID="lobby-compose-submit" />
              </Card>
            ) : null}

            <View style={{ paddingHorizontal: space.lg, gap: space.sm }}>
              <Text style={st.secHead}>ANNOUNCEMENTS</Text>
              {d.announcements.length ? (
                d.announcements.map((a) => (
                  <View key={a.id} testID={`lobby-ann-${a.id}`}>
                  <Card style={{ gap: 6 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={font.headline}>{a.authorName}</Text>
                      <Text style={font.tiny}>{shortDate(a.createdAt)}</Text>
                    </View>
                    <Text style={font.body} selectable>
                      {parseLinks(a.body).map((seg, i) =>
                        seg.kind === "text" ? (
                          <Text key={i}>{seg.text}</Text>
                        ) : (
                          <Text key={i} style={{ color: colors.brand, textDecorationLine: "underline" }} onPress={() => { tick(); void openChatUrl(seg.href); }}>
                            {seg.label}
                          </Text>
                        ),
                      )}
                    </Text>
                    {a.channelName ? <Badge label={`#${a.channelName}`} /> : null}
                  </Card>
                  </View>
                ))
              ) : (
                <EmptyState icon="message-circle" title="No announcements yet" body="Updates pinned for everyone appear here." />
              )}
            </View>

            {d.spaces.length ? (
              <InsetGroup header="Spaces">
                {d.spaces.map((s) => (
                  <GroupRow
                    key={s.unit.id}
                    icon="users"
                    tile="indigo"
                    label={s.unit.name}
                    value={`${s.counts.projects} projects`}
                    chevron
                    onPress={() => router.push(`/space/${s.unit.id}` as never)}
                  />
                ))}
              </InsetGroup>
            ) : null}

            {d.rooms.length ? (
              <InsetGroup header="Fixed meeting rooms">
                {d.rooms.map((r) => (
                  <GroupRow
                    key={r.id}
                    icon="video"
                    tile="teal"
                    label={r.title ?? r.name ?? "Meeting room"}
                    value="Join"
                    chevron
                    onPress={() => { tick(); void openMeeting(r.joinUrl || `${API_BASE}/app/rooms/${r.id}`); }}
                    testID={`lobby-room-${r.id}`}
                  />
                ))}
              </InsetGroup>
            ) : null}

            {d.upcomingMeetings.length ? (
              <InsetGroup header="Upcoming meetings">
                {d.upcomingMeetings.map((m) => (
                  <GroupRow
                    key={m.id}
                    icon="video"
                    tile="green"
                    label={m.title}
                    value={shortDate(m.startsAt ?? m.startAt ?? "")}
                    chevron
                    onPress={() => router.push("/meetings" as never)}
                  />
                ))}
              </InsetGroup>
            ) : null}

            {d.awayToday.length ? (
              <InsetGroup header="Away today">
                {d.awayToday.map((p) => {
                  const until = p.endDate ?? p.until;
                  return (
                    <GroupRow
                      key={p.userId}
                      icon="clock"
                      tile="orange"
                      label={p.name}
                      sub={p.note ?? p.kind ?? undefined}
                      value={until ? `Until ${until}` : "Away"}
                    />
                  );
                })}
              </InsetGroup>
            ) : null}
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const st = StyleSheet.create({
  secHead: { ...font.tiny, fontWeight: "700", color: colors.muted, letterSpacing: 0.6 },
  input: {
    color: colors.fg, fontSize: 15, minHeight: 72, textAlignVertical: "top",
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, padding: space.md, backgroundColor: colors.elevated,
  },
});
