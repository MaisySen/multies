import { Alert, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { tr } from "@/i18n";
import { useOffline } from "@/lib/offline";
import { blockOffline } from "@/lib/command-queue";
import { Badge, Button, Icon, TILE } from "@/components/ui";
import { success, tick, warning } from "@/lib/haptics";
import { useCreateMeeting } from "@/lib/queries";
import { copyGuestLink, isLive, meetingTime, meetingWhen, openMeeting, withJoinParam } from "@/lib/meetings";
import { appPathOf } from "@/lib/web-link";
import { router } from "expo-router";
import type { Meeting, MeetingSource } from "@/api/types";
import { colors, shadow, space } from "@/theme";

function say(title: string, body?: string) {
  if (Platform.OS === "web") globalThis.alert?.(body ? `${title}\n${body}` : title);
  else Alert.alert(title, body);
}

/** Starts a meeting now, linked to this task, thread or contact, and opens it. */
export function StartMeetingButton({ source, title, disabled = false, testID = "start-meeting" }: { source?: MeetingSource; title?: string; disabled?: boolean; testID?: string }) {
  const create = useCreateMeeting();
  const offline = useOffline();
  const start = async () => {
    if (disabled || blockOffline(offline)) return; // R33: a meeting needs the server
    try {
      const m = await create.mutateAsync({ source, title });
      await openMeeting(withJoinParam(m.joinUrl));
    } catch (e) {
      say(tr("m.m3x.meeting_not_started"), (e as Error).message);
    }
  };
  return <Button variant="secondary" icon="video" label={tr("m.meetings.start_meeting")} onPress={start} loading={create.isPending} disabled={disabled} testID={testID} />;
}

/** R36: an event row with a colour bar, the time in a fixed column, and Join plus Copy guest link. */
export function MeetingCard({ m, now, videoEnabled = true }: { m: Meeting; now: number; videoEnabled?: boolean }) {
  const copy = () => { tick(); copyGuestLink(m).then(() => { success(); say(tr("m.m3x.guest_copied"), tr("m.m3x.guest_copied_body")); })
    .catch((e: Error) => { warning(); say(tr("m.m3x.copy_failed"), e.message); }); };
  const live = isLive(m, now);
  const closed = m.status === "ended" || m.status === "cancelled";
  const videoBlocked = !videoEnabled && !!appPathOf(m.joinUrl);
  const bar = closed ? colors.subtle : live ? colors.brandFill : TILE.teal;
  return (
    <View style={{ flexDirection: "row", backgroundColor: colors.surface, borderRadius: 12, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: live ? colors.brandLine : colors.line, ...shadow }}
      accessible={false} testID={`meeting-${m.id}`}>
      <View style={{ width: 4, backgroundColor: bar }} />
      <View style={{ width: 90, paddingVertical: space.md, paddingLeft: space.md, paddingRight: space.sm, gap: 2 }}>
        <Text style={{ color: colors.fg, fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] }} numberOfLines={1}>{meetingTime(m.startsAt)}</Text>
        <Text style={{ color: colors.subtle, fontSize: 13 }} numberOfLines={1}>{tr("m.cal.n_min", { n: m.durationMin })}</Text>
      </View>
      <View style={{ flex: 1, paddingVertical: space.md, paddingRight: space.md, gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <Text style={{ color: colors.fg, fontWeight: "600", fontSize: 16, flex: 1, letterSpacing: -0.3 }} numberOfLines={2} accessibilityLabel={`${m.title}, ${meetingWhen(m)}`}>{m.title}</Text>
          {closed ? <Badge label={m.status === "cancelled" ? "Cancelled" : "Ended"} tone="neutral" /> : live ? <Badge label={tr("m.m3x.now")} tone="brand" /> : null}
        </View>
        {m.invitees.length ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="users" size={14} color={colors.subtle} />
            <Text style={{ color: colors.muted, fontSize: 13, flex: 1 }} numberOfLines={1}>{m.invitees.join(", ")}</Text>
          </View>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginTop: 2 }}>
          {!closed ? (
            <Pressable onPress={() => {
              tick();
              if (videoBlocked) {
                say("Video isn't switched on", tr("m.m3x.video_off"));
                return;
              }
              void openMeeting(m.joinUrl);
            }} testID={`join-${m.id}`} accessibilityRole="button" accessibilityLabel={tr("m.m3x.join_named", { name: m.title })}
              style={({ pressed }) => [chip, { backgroundColor: videoBlocked ? colors.neutralSoft : live ? colors.brandFill : colors.brandSoft }, videoBlocked && { opacity: 0.65 }, pressed && { opacity: 0.7 }]}>
              <Icon name="video" size={16} color={videoBlocked ? colors.subtle : live ? colors.brandFg : colors.brand} />
              <Text style={{ color: videoBlocked ? colors.muted : live ? colors.brandFg : colors.brand, fontWeight: "600", fontSize: 14 }}>{tr("m.cal.join")}</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={copy} testID={`copy-${m.id}`} accessibilityRole="button" accessibilityLabel={tr("m.m3x.copy_guest")}
            style={({ pressed }) => [chip, { backgroundColor: colors.neutralSoft }, pressed && { opacity: 0.7 }]}>
            <Icon name="link" size={16} color={colors.fg} />
            <Text style={{ color: colors.fg, fontWeight: "500", fontSize: 14 }}>{tr("m.m3x.copy_guest")}</Text>
          </Pressable>
          <Pressable onPress={() => { tick(); router.push(`/meeting-notes/${m.id}`); }} testID={`notes-${m.id}`} accessibilityRole="button" accessibilityLabel={tr("m.m3x.notes_named", { name: m.title })}
            style={({ pressed }) => [chip, { backgroundColor: colors.neutralSoft }, pressed && { opacity: 0.7 }]}>
            <Icon name="file-text" size={16} color={colors.fg} />
            <Text style={{ color: colors.fg, fontWeight: "500", fontSize: 14 }}>{tr("m.cal.notes")}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const chip = { flexDirection: "row" as const, alignItems: "center" as const, gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 22 };
