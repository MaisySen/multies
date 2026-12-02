import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Avatar, Banner, Button, EmptyState, Icon, IconButton, LargeTitle, Loading, SectionTitle } from "@/components/ui";
import { useCollapse } from "@/components/chrome";
import { NotificationBell } from "@/components/notification-bell";
import { useChatChannels } from "@/lib/queries";
import { useOffline } from "@/lib/offline";
import { useSession } from "@/lib/session";
import { channelTitle, groupChannels, messageTime } from "@/lib/chat";
import type { ChatChannel } from "@/api/types";
import { colors, font, radius, space } from "@/theme";
import { tr } from "@/i18n";

/** Team chat: channels first, then direct messages, with unread and mention counts. */
export default function Chat() {
  const q = useChatChannels();
  const offline = useOffline();
  const { mode } = useSession();
  const insets = useSafeAreaInsets();
  const collapse = useCollapse();
  const header = <LargeTitle title={tr("m.chat.chat")} top={insets.top} collapsed={collapse.collapsed} right={(
    <>
      <NotificationBell />
      <IconButton icon="edit" label={tr("m.chat.new_message")} onPress={() => router.push("/chat/new")} testID="new-dm" />
    </>
  )} />;
  if (q.isPending) return <View style={{ flex: 1, backgroundColor: colors.bg }}>{header}<Loading label={tr("m.chat.loading_chat")} /></View>;
  if (q.error) return <View style={{ flex: 1, backgroundColor: colors.bg }}>{header}<EmptyState icon="alert-circle" title={tr("m.chat.couldn_t_load_chat")} body={q.error.message} action={<Button label={tr("m.chat.try_again")} variant="secondary" onPress={() => q.refetch()} />} /></View>;
  const { channels, dms } = groupChannels(q.data);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {header}
      <ScrollView {...collapse.scrollProps} contentContainerStyle={{ paddingBottom: space.xxl * 2 }} testID="chat-list"
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { q.refetch(); }} />}>
        {offline ? <Banner text={tr("m.chat.you_re_offline_this_is_the_chat_list_saved_on_th")} /> : null}
        {mode === "sample" ? <Text style={[font.tiny, { marginHorizontal: space.lg, marginTop: space.md }]}>{tr("m.chat.sample_workspace_messages_you_send_stay_on_this")}</Text> : null}
        <SectionTitle>{tr("m.chat.channels")}</SectionTitle>
        {channels.length ? channels.map((c) => <ChannelRow key={c.id} c={c} />) : <Text style={[font.small, { marginHorizontal: space.lg }]}>{tr("m.chat.no_channels_yet_make_one_on_the_web")}</Text>}
        <SectionTitle>{tr("m.chat.direct_messages")}</SectionTitle>
        {dms.length ? dms.map((c) => <ChannelRow key={c.id} c={c} />) : (
          <View style={{ paddingHorizontal: space.lg, gap: space.sm }}>
            <Text style={font.small}>{tr("m.chat.no_direct_messages_yet")}</Text>
            <Button label={tr("m.chat.new_message")} icon="edit" variant="secondary" onPress={() => router.push("/chat/new")} testID="new-dm-button" />
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function ChannelRow({ c }: { c: ChatChannel }) {
  const unread = c.unread > 0;
  const title = channelTitle(c);
  const label = [title.replace(/^#/, ""), unread ? tr("m.common.n_unread", { count: c.unread }) : null, c.mentions ? tr("m.chat.n_mentions", { count: c.mentions }) : null].filter(Boolean).join(", ");
  return (
    <Pressable onPress={() => router.push({ pathname: "/chat/[id]", params: { id: c.id } })} accessibilityRole="button" accessibilityLabel={label} testID={`channel-${c.id}`}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 60, paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: pressed ? colors.hover : "transparent" })}>
      {c.kind === "dm" ? <Avatar name={c.name} size={36} /> : (
        <View style={{ width: 36, height: 36, borderRadius: radius.md, backgroundColor: colors.elevated, alignItems: "center", justifyContent: "center" }}>
          <Icon name={c.private ? "lock" : "hash"} size={17} color={unread ? colors.fg : colors.muted} />
        </View>
      )}
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm }}>
          <Text style={{ flex: 1, color: unread ? colors.fg : colors.muted, fontSize: 16, fontWeight: unread ? "700" : "500" }} numberOfLines={1}>{c.name}</Text>
          {c.lastMessageAt ? <Text style={font.tiny}>{messageTime(c.lastMessageAt)}</Text> : null}
        </View>
        {c.lastMessage ? (
          <Text style={{ color: unread ? colors.muted : colors.subtle, fontSize: 14 }} numberOfLines={1}>
            {c.kind === "channel" ? `${c.lastMessage.authorName}: ` : ""}{c.lastMessage.preview}
          </Text>
        ) : c.topic ? <Text style={{ color: colors.subtle, fontSize: 14 }} numberOfLines={1}>{c.topic}</Text> : null}
      </View>
      {c.mentions ? (
        <View style={{ minWidth: 30, height: 22, borderRadius: 11, paddingHorizontal: 7, backgroundColor: colors.brandFill, alignItems: "center", justifyContent: "center" }} testID={`mentions-${c.id}`}>
          <Text style={{ color: colors.brandFg, fontWeight: "700", fontSize: 12 }}>@{c.mentions}</Text>
        </View>
      ) : unread ? (
        <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: colors.elevated, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" }} testID={`unread-${c.id}`}>
          <Text style={{ color: colors.fg, fontWeight: "700", fontSize: 12 }}>{c.unread}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}
