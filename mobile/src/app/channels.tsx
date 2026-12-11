import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Card, EmptyState, Icon, Loading } from "@/components/ui";
import { ScreenHeader } from "@/components/m3-ui";
import { tick } from "@/lib/haptics";
import { colors, font, radius, space, TOUCH } from "@/theme";
import { useChannelConversations, useChannelsStatus } from "@/lib/channels-queries";

export default function ChannelsScreen() {
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");
  const statusQ = useChannelsStatus();
  const listQ = useChannelConversations(search);
  const convs = listQ.data ?? [];
  const channels = statusQ.data?.channels ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="channels-screen">
      <ScreenHeader title="WhatsApp & Channels" />
      <Text style={st.subtitle}>
        {channels.length ? `${channels.filter((c) => c.status === "active").length} active channel(s)` : "Coexistence & linked device"}
      </Text>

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
        <ScrollView
          contentContainerStyle={[st.list, { paddingBottom: insets.bottom + space.xxl }]}
          refreshControl={<RefreshControl refreshing={listQ.isRefetching} onRefresh={() => { void listQ.refetch(); void statusQ.refetch(); }} tintColor={colors.muted} />}
        >
          {convs.map((c) => (
            <Pressable
              key={c.id}
              testID={`channel-conv-${c.id}`}
              accessibilityRole="button"
              onPress={() => { tick(); router.push(`/channel-chat/${c.id}` as never); }}
            >
              <Card>
                <View style={st.row}>
                  <View style={st.avatar}>
                    <Icon name={c.isGroup ? "users" : "message-circle"} size={18} color={colors.brand} />
                  </View>
                  <View style={{ flex: 1, gap: 3 }}>
                    <View style={st.titleRow}>
                      <Text numberOfLines={1} style={[font.body, { fontWeight: "700", flex: 1 }]}>
                        {c.contactName}
                      </Text>
                      {c.isGroup ? (
                        <Badge label={`${c.participantCount ?? 2} members`} tone="brand" />
                      ) : null}
                      {c.unreadCount > 0 ? (
                        <View style={st.unreadDot}>
                          <Text style={st.unreadText}>{c.unreadCount}</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text numberOfLines={1} style={[font.small, { color: colors.muted }]}>
                      {c.snippet || c.contactHandle}
                    </Text>
                    <Text style={[font.tiny, { color: colors.subtle }]}>
                      {c.provider.toUpperCase()} · {c.status}
                    </Text>
                  </View>
                </View>
              </Card>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  subtitle: {
    ...font.small,
    color: colors.muted,
    paddingHorizontal: space.lg,
    paddingTop: space.xs,
  },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginHorizontal: space.lg,
    marginVertical: space.sm,
    paddingHorizontal: space.md,
    minHeight: 42,
    borderRadius: radius.md,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.line,
  },
  searchInput: { flex: 1, color: colors.fg, fontSize: 14, paddingVertical: 8 },
  list: { padding: space.lg, gap: space.sm, paddingBottom: space.xxl },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: TOUCH },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.brandSoft,
    alignItems: "center",
    justifyContent: "center",
  },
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
  unreadText: { color: colors.brandFg, fontSize: 11, fontWeight: "700" },
});
