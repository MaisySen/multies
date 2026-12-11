import { useCallback, useMemo, useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar, Banner, Button, EmptyState, Icon, IconButton, LargeTitle, Loading, SectionTitle } from "@/components/ui";
import { AmbientAurora, GlassSurface, LuminousBadge } from "@/components/aurora";
import { TabSwipeHost } from "@/components/tab-swipe";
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

/** Team chat: unified WhatsApp Bridge banner, live room filtering, presence indicators, and tab swipe. */
export default function Chat() {
  const q = useChatChannels();
  const offline = useOffline();
  const { mode } = useSession();
  const insets = useSafeAreaInsets();
  const collapse = useAnimatedScrollHeader();
  const [filterText, setFilterText] = useState("");
  const [roomFilter, setRoomFilter] = useState<"all" | "unread" | "mentions">("all");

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

  const grouped = useMemo(() => groupChannels(q.data ?? []), [q.data]);
  const needle = filterText.trim().toLowerCase();
  const match = useCallback((c: ChatChannel) => {
    if (roomFilter === "unread" && c.unread <= 0) return false;
    if (roomFilter === "mentions" && c.mentions <= 0) return false;
    if (!needle) return true;
    return c.name.toLowerCase().includes(needle) || (c.lastMessage?.preview ?? "").toLowerCase().includes(needle);
  }, [roomFilter, needle]);
  const channels = useMemo(() => grouped.channels.filter(match), [grouped.channels, match]);
  const dms = useMemo(() => grouped.dms.filter(match), [grouped.dms, match]);

  if (q.isPending) {
    return (
      <TabSwipeHost tabName="chat">
        <View style={{ flex: 1, backgroundColor: colors.bg }}>
          <AmbientAurora preset="activeEmerald" height={190} />
          {header}
          <Loading label={tr("m.chat.loading_chat")} />
        </View>
      </TabSwipeHost>
    );
  }
  if (q.error) {
    return (
      <TabSwipeHost tabName="chat">
        <View style={{ flex: 1, backgroundColor: colors.bg }}>
          <AmbientAurora preset="activeEmerald" height={190} />
          {header}
          <EmptyState icon="alert-circle" title={tr("m.chat.couldn_t_load_chat")} body={q.error.message} action={<Button label={tr("m.chat.try_again")} variant="secondary" onPress={() => q.refetch()} />} />
        </View>
      </TabSwipeHost>
    );
  }

  const bottomPad = Math.max(insets.bottom, 16) + 108;

  return (
    <TabSwipeHost tabName="chat">
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <AmbientAurora preset="activeEmerald" height={190} />
      {header}
      <Animated.ScrollView
        {...(collapse.scrollProps as Record<string, unknown>)}
        contentContainerStyle={{ paddingBottom: bottomPad }}
        testID="chat-list"
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { q.refetch(); }} tintColor={colors.brand} />}
      >
        {offline ? <Banner text={tr("m.chat.you_re_offline_this_is_the_chat_list_saved_on_th")} /> : null}
        {mode === "sample" ? <Text style={[font.tiny, { marginHorizontal: space.lg, marginTop: space.xs }]}>{tr("m.chat.sample_workspace_messages_you_send_stay_on_this")}</Text> : null}

        {/* Unified WhatsApp & Live Channels Bridge Card */}
        <MotionEntrance index={0} style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
          <SpringPressable
            onPress={() => { tick(); router.push("/channels" as never); }}
            scaleTo={0.98}
            accessibilityRole="button"
            accessibilityLabel="WhatsApp and live channels inbox"
            testID="chat-whatsapp-bridge"
          >
            <GlassSurface tone="emerald" radius={radius.lg} style={ch.bridgeCard}>
              <IconFrame icon="message-circle" tone="ok" size={38} />
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                  <Text style={ch.bridgeTitle} numberOfLines={1}>WhatsApp & Channels</Text>
                  <LuminousBadge label="Live" tone="emerald" />
                </View>
                <Text style={ch.bridgeSub} numberOfLines={1}>Customer dispatch, groups & direct threads</Text>
              </View>
              <Icon name="chevron-right" size={16} color={colors.ok} />
            </GlassSurface>
          </SpringPressable>
        </MotionEntrance>

        {/* Inline Live Filter Bar */}
        <View style={ch.filterWrap}>
          <View style={ch.searchBox}>
            <Icon name="search" size={15} color={colors.subtle} />
            <TextInput
              value={filterText}
              onChangeText={setFilterText}
              placeholder="Filter channels & messages..."
              placeholderTextColor={colors.subtle}
              testID="chat-filter-input"
              style={ch.searchInput}
            />
            {filterText ? (
              <Pressable onPress={() => setFilterText("")} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear filter">
                <Icon name="x" size={14} color={colors.muted} />
              </Pressable>
            ) : null}
          </View>
          <View style={ch.filterPills}>
            {(["all", "unread", "mentions"] as const).map((rf) => {
              const active = roomFilter === rf;
              const rlabel = rf === "all" ? "All" : rf === "unread" ? "Unread" : "Mentions";
              return (
                <Pressable
                  key={rf}
                  onPress={() => { tick(); setRoomFilter(rf); }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  testID={`chat-filter-${rf}`}
                  style={[ch.filterPill, active && ch.filterPillActive]}
                >
                  <Text style={[ch.filterPillText, active && ch.filterPillTextActive]}>{rlabel}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <SectionTitle>{tr("m.chat.channels")}</SectionTitle>
        {channels.length ? (
          <MotionEntrance index={0} style={{ paddingHorizontal: space.lg }}>
            <View style={m4s.card}>
              {channels.map((c, idx) => <ChannelRow key={c.id} c={c} last={idx === channels.length - 1} />)}
            </View>
          </MotionEntrance>
        ) : (
          <Text style={[font.small, { marginHorizontal: space.lg }]}>{needle || roomFilter !== "all" ? "No matching channels." : tr("m.chat.no_channels_yet_make_one_on_the_web")}</Text>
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
            <Text style={font.small}>{needle || roomFilter !== "all" ? "No matching direct messages." : tr("m.chat.no_direct_messages_yet")}</Text>
            {!needle && roomFilter === "all" ? <Button label={tr("m.chat.new_message")} icon="edit" variant="secondary" onPress={() => router.push("/chat/new")} testID="new-dm-button" /> : null}
          </View>
        )}
      </Animated.ScrollView>
    </View>
    </TabSwipeHost>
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
        <View style={{ position: "relative" }}>
          <Avatar name={c.name} size={38} />
          <View style={ch.presenceDot} />
        </View>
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
  bridgeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  bridgeTitle: { color: colors.fg, fontSize: 15, fontWeight: "700" },
  bridgeSub: { color: colors.muted, fontSize: 12.5 },
  filterWrap: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.xs + 2 },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: 38,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  searchInput: { flex: 1, color: colors.fg, fontSize: 13.5, paddingVertical: 6 },
  filterPills: { flexDirection: "row", gap: 6 },
  filterPill: {
    minHeight: 28,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  filterPillActive: { backgroundColor: colors.brandSoft, borderColor: colors.brandLine },
  filterPillText: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  filterPillTextActive: { color: colors.brand },
  presenceDot: {
    position: "absolute",
    right: -1,
    bottom: -1,
    width: 11,
    height: 11,
    borderRadius: 5.5,
    backgroundColor: colors.ok,
    borderWidth: 2,
    borderColor: colors.surface,
  },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 62, paddingHorizontal: space.lg, paddingVertical: space.sm },
  sep: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  mentionBadge: { minWidth: 28, height: 22, borderRadius: radius.pill, paddingHorizontal: 7, backgroundColor: colors.brandFill, alignItems: "center", justifyContent: "center" },
  mentionText: { color: colors.brandFg, fontWeight: "700", fontSize: 11.5, fontVariant: ["tabular-nums"] },
  unreadBadge: { minWidth: 22, height: 22, borderRadius: radius.pill, paddingHorizontal: 6, backgroundColor: colors.elevated, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" },
  unreadText: { color: colors.fg, fontWeight: "700", fontSize: 11.5, fontVariant: ["tabular-nums"] },
});
