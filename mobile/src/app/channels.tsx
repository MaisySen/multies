import { useState } from "react";
import { RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar, EmptyState, Icon, Loading } from "@/components/ui";
import { IconFrame, MotionEntrance, SpringPressable, useAnimatedScrollHeader } from "@/components/motion";
import { ScreenHeader } from "@/components/m3-ui";
import { m4s } from "@/components/m4-ui";
import { tick } from "@/lib/haptics";
import { colors, font, radius, space, TOUCH } from "@/theme";
import { useChannelConversations, useChannelsStatus } from "@/lib/channels-queries";

export default function ChannelsScreen() {
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");
  const collapse = useAnimatedScrollHeader();
  const statusQ = useChannelsStatus();
  const listQ = useChannelConversations(search);
  const convs = listQ.data ?? [];
  const channels = statusQ.data?.channels ?? [];
  const activeCount = channels.filter((c) => c.status === "active").length;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="channels-screen">
      <ScreenHeader title="WhatsApp & Channels" />
      <View style={st.subRow}>
        <View style={[st.statusDot, { backgroundColor: activeCount ? colors.ok : colors.subtle }]} />
        <Text style={st.subtitle}>
          {channels.length ? `${activeCount} active channel${activeCount === 1 ? "" : "s"}` : "Coexistence & linked device"}
        </Text>
      </View>

      <View style={st.searchWrap}>
        <Icon name="search" size={16} color={colors.subtle} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search WhatsApp threads or groups"
          placeholderTextColor={colors.subtle}
          testID="channels-search-input"
          style={st.searchInput}
        />
      </View>

      {listQ.isPending && !convs.length ? (
        <Loading label="Loading channel inbox" rows={5} />
      ) : listQ.isError && !convs.length ? (
        <EmptyState
          icon="message-circle"
          title="Channels not turned on"
          body="Enable WhatsApp or Messaging Channels in Workspace Settings on the web to view live threads here."
        />
      ) : !convs.length ? (
        <EmptyState
          icon="message-circle"
          title="No conversations yet"
          body="New WhatsApp Coexistence, history sync, and linked-device chats will appear here automatically."
        />
      ) : (
        <Animated.ScrollView
          {...(collapse.scrollProps as Record<string, unknown>)}
          contentContainerStyle={{ paddingHorizontal: space.lg, paddingTop: space.xs, paddingBottom: Math.max(insets.bottom, 16) + space.xxl }}
          refreshControl={<RefreshControl refreshing={listQ.isRefetching} onRefresh={() => { void listQ.refetch(); void statusQ.refetch(); }} tintColor={colors.muted} />}
        >
          <MotionEntrance index={0} style={m4s.card}>
            {convs.map((c, idx) => (
              <SpringPressable
                key={c.id}
                testID={`channel-conv-${c.id}`}
                scaleTo={0.985}
                accessibilityRole="button"
                onPress={() => { tick(); router.push(`/channel-chat/${c.id}` as never); }}
                style={({ pressed }) => [st.row, idx < convs.length - 1 && st.sep, pressed && { backgroundColor: colors.hover }]}
              >
                {c.isGroup ? (
                  <IconFrame icon="users" tone="ok" size={40} />
                ) : (
                  <Avatar name={c.contactName} size={40} />
                )}
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={st.titleRow}>
                    <Text numberOfLines={1} style={[font.body, { fontWeight: c.unreadCount > 0 ? "700" : "600", flex: 1 }]}>
                      {c.contactName}
                    </Text>
                    {c.unreadCount > 0 ? (
                      <View style={st.unreadDot}>
                        <Text style={st.unreadText}>{c.unreadCount}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text numberOfLines={1} style={[font.small, { color: colors.muted }]}>
                    {c.snippet || c.contactHandle}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    {c.isGroup ? (
                      <Text style={[font.tiny, { color: colors.brand, fontWeight: "600" }]}>{`${c.participantCount ?? 2} members`}</Text>
                    ) : null}
                    <Text style={[font.tiny, { color: colors.subtle }]}>
                      {c.isGroup ? "· " : ""}{c.provider.toUpperCase()} · {c.status}
                    </Text>
                  </View>
                </View>
                <Icon name="chevron-right" size={16} color={colors.subtle} />
              </SpringPressable>
            ))}
          </MotionEntrance>
        </Animated.ScrollView>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  subRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space.lg, paddingTop: space.xs },
  statusDot: { width: 7, height: 7, borderRadius: 3.5 },
  subtitle: { ...font.small, color: colors.muted },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginHorizontal: space.lg,
    marginVertical: space.sm,
    paddingHorizontal: space.md,
    minHeight: 42,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  searchInput: { flex: 1, color: colors.fg, fontSize: 14, paddingVertical: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: TOUCH + 20 },
  sep: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  unreadDot: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    backgroundColor: colors.brandFill,
    alignItems: "center",
    justifyContent: "center",
  },
  unreadText: { color: colors.brandFg, fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
});
