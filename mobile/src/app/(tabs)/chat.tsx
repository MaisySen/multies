import { useCallback, useMemo, useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar, Banner, Button, EmptyState, Icon, IconButton, LargeTitle, Loading, SectionTitle } from "@/components/ui";
import { AmbientAurora } from "@/components/aurora";
import { TabSwipeHost } from "@/components/tab-swipe";
import { AnimatedSegmented, IconFrame, MotionEntrance, SpringPressable, useAnimatedScrollHeader } from "@/components/motion";
import { BrandIcon, BrandTile } from "@/components/brand-icons";
import { NotificationBell } from "@/components/notification-bell";
import { m4s } from "@/components/m4-ui";
import { useChatChannels } from "@/lib/queries";
import { useChannelConversations, useChannelsStatus } from "@/lib/channels-queries";
import { useSocialInbox } from "@/lib/social-queries";
import { useOffline } from "@/lib/offline";
import { useSession } from "@/lib/session";
import { channelTitle, groupChannels, messageTime } from "@/lib/chat";
import { tick } from "@/lib/haptics";
import { ago } from "@/lib/social";
import type { ChatChannel } from "@/api/types";
import { colors, font, radius, space } from "@/theme";
import { tr } from "@/i18n";

type ChatSegment = "team" | "customers";
type CustomerProvider = "all" | "whatsapp" | "instagram" | "facebook";

/** Chat: clean Team | Customers switcher with official SVG brand filters for WhatsApp, Instagram, and Facebook DMs. */
export default function Chat() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const q = useChatChannels();
  const chStatus = useChannelsStatus();
  const convQ = useChannelConversations("");
  const socialQ = useSocialInbox("all", true);
  const offline = useOffline();
  const { mode } = useSession();
  const insets = useSafeAreaInsets();
  const collapse = useAnimatedScrollHeader();
  const [segmentChoice, setSegmentChoice] = useState<{ param?: string; value: ChatSegment } | null>(null);
  const paramSegment: ChatSegment = params.tab === "customers" ? "customers" : "team";
  const segment: ChatSegment = segmentChoice && segmentChoice.param === params.tab ? segmentChoice.value : paramSegment;
  const setSegment = (v: ChatSegment) => setSegmentChoice({ param: params.tab, value: v });
  const [filterText, setFilterText] = useState("");
  const [roomFilter, setRoomFilter] = useState<"all" | "unread" | "mentions">("all");
  const [providerFilter, setProviderFilter] = useState<CustomerProvider>("all");

  const activeChannels = useMemo(
    () => (chStatus.data?.channels ?? []).filter((c) => c.status === "active"),
    [chStatus.data?.channels],
  );
  const pairedWa = useMemo(
    () => activeChannels.some((c) => c.bridgeMode !== "linked_device" || c.healthStatus === "connected" || c.healthStatus === "ok"),
    [activeChannels],
  );

  const customerRows = useMemo(() => {
    const out: {
      key: string;
      kind: "channel" | "social";
      id: string;
      provider: string;
      name: string;
      snippet: string;
      atMs: number;
      timeLabel: string;
      unread: number;
    }[] = [];
    for (const c of convQ.data ?? []) {
      out.push({
        key: `conv:${c.id}`,
        kind: "channel",
        id: c.id,
        provider: c.provider,
        name: c.contactName,
        snippet: c.snippet || c.contactHandle,
        atMs: Date.parse(c.lastMessageAt) || 0,
        timeLabel: messageTime(c.lastMessageAt),
        unread: c.unreadCount || 0,
      });
    }
    for (const s of socialQ.data?.items ?? []) {
      if (s.kind !== "message") continue;
      const who = s.authorName || s.authorHandle || "Contact";
      out.push({
        key: `social:${s.id}`,
        kind: "social",
        id: s.id,
        provider: s.app,
        name: who,
        snippet: s.text,
        atMs: Date.parse(s.receivedAt) || 0,
        timeLabel: ago(s.receivedAt) ?? "",
        unread: s.repliedAt ? 0 : 1,
      });
    }
    const qLower = filterText.trim().toLowerCase();
    return out
      .filter((r) => providerFilter === "all" || r.provider === providerFilter)
      .filter((r) => !qLower || r.name.toLowerCase().includes(qLower) || r.snippet.toLowerCase().includes(qLower))
      .sort((a, b) => b.atMs - a.atMs);
  }, [convQ.data, socialQ.data?.items, providerFilter, filterText]);

  const customerUnread = useMemo(
    () =>
      (convQ.data ?? []).reduce((n, c) => n + (c.unreadCount || 0), 0) +
      (socialQ.data?.items ?? []).filter((s) => s.kind === "message" && !s.repliedAt).length,
    [convQ.data, socialQ.data?.items],
  );

  const header = (
    <LargeTitle
      title={tr("m.chat.chat")}
      top={insets.top}
      collapsed={collapse.collapsed}
      scrollY={collapse.scrollY}
      right={(
        <>
          <NotificationBell />
          {segment === "customers" ? (
            <SpringPressable
              onPress={() => { tick(); router.push((pairedWa ? "/channels" : "/channels?connect=1") as never); }}
              scaleTo={0.94}
              accessibilityRole="button"
              accessibilityLabel={pairedWa ? "Manage WhatsApp & Channels" : "Connect WhatsApp"}
              testID="chat-customers-connect"
              style={ch.connectPill}
            >
              <View style={[ch.statusDot, { backgroundColor: pairedWa ? colors.ok : colors.warn }]} />
              <BrandIcon brand="whatsapp" size={16} />
              <Icon name="plus" size={13} color={colors.fg} />
            </SpringPressable>
          ) : (
            <IconButton icon="edit" label={tr("m.chat.new_message")} onPress={() => router.push("/chat/new")} testID="new-dm" />
          )}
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

  if (segment === "team" && q.isPending) {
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
  if (segment === "team" && q.error) {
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
        refreshControl={
          <RefreshControl
            refreshing={segment === "customers" ? convQ.isRefetching || socialQ.isRefetching : q.isRefetching}
            onRefresh={() => {
              if (segment === "customers") {
                void convQ.refetch();
                void socialQ.refetch();
                void chStatus.refetch();
              } else {
                void q.refetch();
              }
            }}
            tintColor={colors.brand}
          />
        }
      >
        {offline ? <Banner text={tr("m.chat.you_re_offline_this_is_the_chat_list_saved_on_th")} /> : null}
        {mode === "sample" ? <Text style={[font.tiny, { marginHorizontal: space.lg, marginTop: space.xs }]}>{tr("m.chat.sample_workspace_messages_you_send_stay_on_this")}</Text> : null}

        <View testID="chat-segment-tabs" style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
          <AnimatedSegmented
            label="Chat view"
            value={segment}
            onChange={(v) => { tick(); setSegment(v); }}
            options={[
              { id: "team", label: "Team" },
              { id: "customers", label: customerUnread > 0 ? `Customers (${customerUnread})` : "Customers" },
            ]}
          />
        </View>

        {/* Inline Live Filter Bar */}
        <View style={ch.filterWrap}>
          <View style={ch.searchBox}>
            <Icon name="search" size={15} color={colors.subtle} />
            <TextInput
              value={filterText}
              onChangeText={setFilterText}
              placeholder={segment === "customers" ? "Search WhatsApp, Instagram & FB DMs..." : "Filter channels & messages..."}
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
          {segment === "team" ? (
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
          ) : (
            <View style={ch.filterPills}>
              {(
                [
                  { id: "all", label: "All" },
                  { id: "whatsapp", label: "WhatsApp", brand: "whatsapp" },
                  { id: "instagram", label: "Instagram", brand: "instagram" },
                  { id: "facebook", label: "Facebook", brand: "facebook" },
                ] as { id: CustomerProvider; label: string; brand?: string }[]
              ).map((pf) => {
                const active = providerFilter === pf.id;
                return (
                  <Pressable
                    key={pf.id}
                    onPress={() => { tick(); setProviderFilter(pf.id); }}
                    accessibilityRole="button"
                    accessibilityLabel={pf.label}
                    accessibilityState={{ selected: active }}
                    testID={`chat-provider-${pf.id}`}
                    style={[ch.filterPill, pf.brand && ch.brandFilterPill, active && ch.filterPillActive]}
                  >
                    {pf.brand ? (
                      <BrandIcon brand={pf.brand} size={16} />
                    ) : (
                      <Text style={[ch.filterPillText, active && ch.filterPillTextActive]}>{pf.label}</Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {segment === "customers" ? (
          <View style={{ paddingHorizontal: space.lg, paddingTop: space.md }}>
            {convQ.isPending && !customerRows.length ? (
              <Loading label="Loading customer chats" rows={4} />
            ) : customerRows.length ? (
              <MotionEntrance index={0}>
                <View style={m4s.card}>
                  {customerRows.map((r, idx) => (
                    <SpringPressable
                      key={r.key}
                      onPress={() => {
                        tick();
                        if (r.kind === "channel") router.push(`/channel-chat/${r.id}` as never);
                        else router.push({ pathname: "/social-inbox/[id]", params: { id: r.id } });
                      }}
                      scaleTo={0.985}
                      accessibilityRole="button"
                      accessibilityLabel={`${r.name}, ${r.snippet}`}
                      testID={`customer-thread-${r.id}`}
                      style={({ pressed }) => [ch.row, idx < customerRows.length - 1 && ch.sep, pressed && { backgroundColor: colors.hover }]}
                    >
                      <View style={{ position: "relative" }}>
                        <Avatar name={r.name} size={40} />
                        <BrandTile
                          brand={r.provider}
                          size={18}
                          rounded="full"
                          style={{ position: "absolute", right: -3, bottom: -2, borderWidth: 1.5, borderColor: colors.surface }}
                        />
                      </View>
                      <View style={{ flex: 1, gap: 2 }}>
                        <View style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm }}>
                          <Text style={{ flex: 1, color: colors.fg, fontSize: 15.5, fontWeight: r.unread ? "700" : "500" }} numberOfLines={1}>
                            {r.name}
                          </Text>
                          <Text style={[font.tiny, { fontVariant: ["tabular-nums"] }]}>{r.timeLabel}</Text>
                        </View>
                        <Text style={{ color: r.unread ? colors.fg : colors.subtle, fontSize: 13.5 }} numberOfLines={1}>
                          {r.snippet}
                        </Text>
                      </View>
                      {r.unread > 0 ? (
                        <View style={ch.unreadBadge}>
                          <Text style={ch.unreadText}>{r.unread}</Text>
                        </View>
                      ) : null}
                    </SpringPressable>
                  ))}
                </View>
              </MotionEntrance>
            ) : (
              <View style={ch.emptyCustCard}>
                <View style={ch.emptyLogoRow}>
                  <BrandTile brand="whatsapp" size={38} rounded="full" />
                  <BrandTile brand="instagram" size={38} rounded="full" />
                  <BrandTile brand="facebook" size={38} rounded="full" />
                </View>
                <Text style={[font.headline, { textAlign: "center" }]}>No customer messages yet</Text>
                <Button
                  label={pairedWa ? "Open Channels" : "Connect WhatsApp"}
                  variant="secondary"
                  onPress={() => router.push((pairedWa ? "/channels" : "/channels?connect=1") as never)}
                  testID="chat-customers-empty-connect"
                />
              </View>
            )}
          </View>
        ) : (
          <>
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
          </>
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
  connectPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.lineStrong,
  },
  statusDot: { width: 7, height: 7, borderRadius: 3.5 },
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
    minHeight: 30,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  brandFilterPill: { width: 38, paddingHorizontal: 0 },
  emptyCustCard: {
    alignItems: "center",
    gap: space.md,
    padding: space.xl,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  emptyLogoRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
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
