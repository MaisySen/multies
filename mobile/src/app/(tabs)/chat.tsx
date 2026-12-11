import { RefreshControl, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar, Banner, Button, EmptyState, IconButton, LargeTitle, Loading, SectionTitle } from "@/components/ui";
import { IconFrame, MotionEntrance, SpringPressable, useAnimatedScrollHeader } from "@/components/motion";
import { NotificationBell } from "@/components/notification-bell";
import { m4s } from "@/components/m4-ui";
import { useChatChannels } from "@/lib/queries";
import { useOffline } from "@/lib/offline";
import { useSession } from "@/lib/session";
import { channelTitle, groupChannels, messageTime } from "@/lib/chat";
import { tick } from "@/lib/haptics";
import type { ChatChannel } from "@/api/types";
import { colors, font, radius, space } from "@/theme";
import { tr } from "@/i18n";

/** Team chat: architectural grouped channel & direct message sections with smooth scroll header. */
export default function Chat() {
  const q = useChatChannels();
  const offline = useOffline();
  const { mode } = useSession();
  const insets = useSafeAreaInsets();
  const collapse = useAnimatedScrollHeader();

  const header = (
    <LargeTitle
      title={tr("m.chat.chat")}
      top={insets.top}
      collapsed={collapse.collapsed}
      scrollY={collapse.scrollY}
      right={(
        <>
          <NotificationBell />
          <IconButton icon="edit" label={tr("m.chat.new_message")} onPress={() => router.push("/chat/new")} testID="new-dm" />
        </>
      )}
    />
  );

  if (q.isPending) return <View style={{ flex: 1, backgroundColor: colors.bg }}>{header}<Loading label={tr("m.chat.loading_chat")} /></View>;
  if (q.error) return <View style={{ flex: 1, backgroundColor: colors.bg }}>{header}<EmptyState icon="alert-circle" title={tr("m.chat.couldn_t_load_chat")} body={q.error.message} action={<Button label={tr("m.chat.try_again")} variant="secondary" onPress={() => q.refetch()} />} /></View>;

  const { channels, dms } = groupChannels(q.data);
  const bottomPad = Math.max(insets.bottom, 16) + 108;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {header}
      <Animated.ScrollView
        {...(collapse.scrollProps as Record<string, unknown>)}
        contentContainerStyle={{ paddingBottom: bottomPad }}
        testID="chat-list"
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { q.refetch(); }} tintColor={colors.brand} />}
      >
        {offline ? <Banner text={tr("m.chat.you_re_offline_this_is_the_chat_list_saved_on_th")} /> : null}
        {mode === "sample" ? <Text style={[font.tiny, { marginHorizontal: space.lg, marginTop: space.sm }]}>{tr("m.chat.sample_workspace_messages_you_send_stay_on_this")}</Text> : null}

        <SectionTitle>{tr("m.chat.channels")}</SectionTitle>
        {channels.length ? (
          <MotionEntrance index={0} style={{ paddingHorizontal: space.lg }}>
            <View style={m4s.card}>
              {channels.map((c, idx) => <ChannelRow key={c.id} c={c} last={idx === channels.length - 1} />)}
            </View>
          </MotionEntrance>
        ) : (
          <Text style={[font.small, { marginHorizontal: space.lg }]}>{tr("m.chat.no_channels_yet_make_one_on_the_web")}</Text>
        )}

        <SectionTitle>{tr("m.chat.direct_messages")}</SectionTitle>
        {dms.length ? (
          <MotionEntrance index={1} style={{ paddingHorizontal: space.lg }}>
            <View style={m4s.card}>
              {dms.map((c, idx) => <ChannelRow key={c.id} c={c} last={idx === dms.length - 1} />)}
            </View>
          </MotionEntrance>
        ) : (
          <View style={{ paddingHorizontal: space.lg, gap: space.sm }}>
            <Text style={font.small}>{tr("m.chat.no_direct_messages_yet")}</Text>
            <Button label={tr("m.chat.new_message")} icon="edit" variant="secondary" onPress={() => router.push("/chat/new")} testID="new-dm-button" />
          </View>
        )}
      </Animated.ScrollView>
    </View>
  );
}

function ChannelRow({ c, last }: { c: ChatChannel; last: boolean }) {
  const unread = c.unread > 0;
  const title = channelTitle(c);
  const label = [title.replace(/^#/, ""), unread ? tr("m.common.n_unread", { count: c.unread }) : null, c.mentions ? tr("m.chat.n_mentions", { count: c.mentions }) : null].filter(Boolean).join(", ");

  return (
    <SpringPressable
      onPress={() => { tick(); router.push({ pathname: "/chat/[id]", params: { id: c.id } }); }}
      scaleTo={0.985}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={`channel-${c.id}`}
      style={({ pressed }) => [ch.row, !last && ch.sep, pressed && { backgroundColor: colors.hover }]}
    >
      {c.kind === "dm" ? (
        <Avatar name={c.name} size={38} />
      ) : (
        <IconFrame icon={c.private ? "lock" : "hash"} tone={unread ? "brand" : "neutral"} size={38} />
      )}
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm }}>
          <Text style={{ flex: 1, color: colors.fg, fontSize: 15.5, fontWeight: unread ? "700" : "500" }} numberOfLines={1}>{c.name}</Text>
          {c.lastMessageAt ? <Text style={[font.tiny, { fontVariant: ["tabular-nums"] }]}>{messageTime(c.lastMessageAt)}</Text> : null}
        </View>
        {c.lastMessage ? (
          <Text style={{ color: unread ? colors.muted : colors.subtle, fontSize: 13.5 }} numberOfLines={1}>
            {c.kind === "channel" ? `${c.lastMessage.authorName}: ` : ""}{c.lastMessage.preview}
          </Text>
        ) : c.topic ? <Text style={{ color: colors.subtle, fontSize: 13.5 }} numberOfLines={1}>{c.topic}</Text> : null}
      </View>
      {c.mentions ? (
        <View style={ch.mentionBadge} testID={`mentions-${c.id}`}>
          <Text style={ch.mentionText}>@{c.mentions}</Text>
        </View>
      ) : unread ? (
        <View style={ch.unreadBadge} testID={`unread-${c.id}`}>
          <Text style={ch.unreadText}>{c.unread}</Text>
        </View>
      ) : null}
    </SpringPressable>
  );
}

const ch = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 62, paddingHorizontal: space.lg, paddingVertical: space.sm },
  sep: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  mentionBadge: { minWidth: 28, height: 22, borderRadius: radius.pill, paddingHorizontal: 7, backgroundColor: colors.brandFill, alignItems: "center", justifyContent: "center" },
  mentionText: { color: colors.brandFg, fontWeight: "700", fontSize: 11.5, fontVariant: ["tabular-nums"] },
  unreadBadge: { minWidth: 22, height: 22, borderRadius: radius.pill, paddingHorizontal: 6, backgroundColor: colors.elevated, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" },
  unreadText: { color: colors.fg, fontWeight: "700", fontSize: 11.5, fontVariant: ["tabular-nums"] },
});
