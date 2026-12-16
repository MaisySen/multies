import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Animated, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { NotificationBell } from "@/components/notification-bell";
import { AmbientAurora } from "@/components/aurora";
import { TabSwipeHost } from "@/components/tab-swipe";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router, useLocalSearchParams } from "expo-router";
import { Banner, EmptyState, Icon, IconButton, Loading, Button, LargeTitle } from "@/components/ui";
import { AnimatedSegmented, IconFrame, MotionSheet, ScrollMorphFab, SpringPressable, useAnimatedScrollHeader } from "@/components/motion";
import { BrandTile } from "@/components/brand-icons";
import { ScreenErrorBoundary } from "@/components/error-boundary";
import { MessageRow } from "@/components/message-row";
import { SwipeHint, SwipeRow } from "@/components/swipe-row";
import { UndoToast } from "@/components/undo-toast";
import { useMailRowActions } from "@/components/mail-actions";
import { useUndoQueue } from "@/lib/undo-queue";
import { usePrefs } from "@/lib/prefs";
import { openCommandSheet } from "@/lib/command-sheet-store";
import { useAgents, useOverview, useSharedThreads, type SharedThreadItem } from "@/lib/queries";
import { useInboxTabs, useMailMutations, useMessageList, useSnoozed } from "@/lib/mail-queries";
import { activeTab, backLabel, countLabel, tabA11yLabel, tabName, type InboxTab } from "@/lib/mail-rules";
import { kv } from "@/lib/kv";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { tick, warning } from "@/lib/haptics";
import { useOffline } from "@/lib/offline";
import { useSession } from "@/lib/session";
import type { ListFolder, MessageSummary } from "@/api/types";
import { colors, font, radius, space, TOUCH } from "@/theme";
import { tr } from "@/i18n";
import { BulkBar, FolderSheet, SelectableRow } from "@/components/mail-bulk";
import { BULK_MAX, allPickedOf, toggleId, type BulkAction } from "@/lib/mpar3";
import { UNDO_WINDOW_MS } from "@/lib/swipe";
import { ago } from "@/lib/social";
import { displayName } from "@/lib/format";

type View_ = ListFolder | "snoozed";
const FOLDERS: { id: View_; label: string; icon: Parameters<typeof Icon>[0]["name"] }[] = [
  { id: "inbox", label: tr("m.inbox.inbox"), icon: "inbox" },
  { id: "snoozed", label: tr("m.inbox.snoozed"), icon: "alarm-clock" },
  { id: "starred", label: tr("m.inbox.starred"), icon: "star" },
  { id: "sent", label: tr("m.inbox.sent"), icon: "send" },
  { id: "archive", label: tr("m.inbox.archive"), icon: "archive" },
];
const TAB_KEY = "inbox:tab";
let rememberedTab: string | null = null;
const EMPTY_TAB: Record<string, string> = {
  primary: tr("m.inbox.mail_from_people_lands_here"),
  updates: tr("m.inbox.receipts_alerts_and_notices_land_here"),
  promotions: tr("m.inbox.offers_and_newsletters_land_here"),
  important: tr("m.inbox.mail_from_people_you_know_lands_here"),
  other: tr("m.inbox.everything_else_lands_here"),
};

export default function Inbox() {
  return (
    <ScreenErrorBoundary screen="inbox">
      <InboxBody />
    </ScreenErrorBoundary>
  );
}

function InboxBody() {
  const params = useLocalSearchParams<{ scope?: string }>();
  const insets = useSafeAreaInsets();
  const [scopeChoice, setScopeChoice] = useState<{ param?: string; value: "personal" | "shared" } | null>(null);
  const paramScope: "personal" | "shared" = params.scope === "shared" ? "shared" : "personal";
  const scope: "personal" | "shared" = scopeChoice && scopeChoice.param === params.scope ? scopeChoice.value : paramScope;
  const setScope = (v: "personal" | "shared") => setScopeChoice({ param: params.scope, value: v });
  const [folder, setFolderRaw] = useState<View_>("inbox");
  const [mailboxId, setMailboxId] = useState<string | undefined>();
  const [label, setLabel] = useState<string | null>(null);
  const [tab, setTabRaw] = useState<string | null>(rememberedTab);
  const [mailFilter, setMailFilter] = useState<"all" | "unread" | "starred" | "files">("all");
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => { if (rememberedTab === null) void kv().get(TAB_KEY).then((v) => { if (v) { rememberedTab = v; setTabRaw(v); } }).catch(() => {}); }, []);
  const [remote, setRemote] = useState<{ mailboxId: string; key: string; name: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const pickedRef = useRef<string[]>([]);
  useEffect(() => { pickedRef.current = picked; }, [picked]);
  const [bulkUndo, setBulkUndo] = useState<{ key: string; rowId: string; label: string; at: number; ids: string[]; inverse: BulkAction } | null>(null);
  useEffect(() => {
    if (!bulkUndo) return;
    const t = setTimeout(() => setBulkUndo(null), UNDO_WINDOW_MS);
    return () => clearTimeout(t);
  }, [bulkUndo]);
  const endSelect = () => { setSelecting(false); setPicked([]); };
  const setFolder = (f: View_) => { setLabel(null); setRemote(null); endSelect(); setFolderRaw(f); };
  const setTab = (id: string) => { tick(); setRemote(null); endSelect(); rememberedTab = id; setTabRaw(id); void kv().set(TAB_KEY, id).catch(() => {}); };
  const pickMailbox = (id: string | undefined) => { setRemote(null); endSelect(); setMailboxId(id); };
  const listFolder: ListFolder = folder === "snoozed" ? "inbox" : folder;
  const tabsQ = useInboxTabs(mailboxId, folder === "inbox");
  const tabs: InboxTab[] = tabsQ.data && tabsQ.data.style !== "off" && Array.isArray(tabsQ.data.tabs) ? tabsQ.data.tabs : [];
  const tabsOn = folder === "inbox" && !label && !remote && tabs.length > 0;
  const current = tabsOn ? activeTab(tabs, tab, tabsQ.data?.defaultTab) : "";
  const tabsSettled = folder !== "inbox" || !!label || !tabsQ.isPending;
  const list = useMessageList(listFolder, remote?.mailboxId ?? mailboxId, { split: remote ? undefined : current || undefined, label: label ?? undefined, remote: remote?.key }, scope === "personal" && folder !== "snoozed" && tabsSettled);
  const sharedQ = useSharedThreads(scope === "shared");
  const snoozed = useSnoozed("snoozed", mailboxId);
  const returned = useSnoozed("returned", mailboxId, folder === "inbox");
  const backIds = useMemo(() => new Set((returned.data ?? []).map((i) => i.threadId).filter((id): id is string => typeof id === "string")), [returned.data]);
  const mm = useMailMutations();
  const overview = useOverview();
  const agents = useAgents();
  const offline = useOffline();
  const { me, mode, transport } = useSession();
  const undo = useUndoQueue();
  const collapse = useAnimatedScrollHeader();
  const actions = useMailRowActions(undo.push, { tabs: tabsQ.data?.style === "off" ? [] : tabsQ.data?.tabs, currentTab: current || undefined });
  const prefs = usePrefs();
  const swipeable = (folder === "inbox" || folder === "starred") && !selecting && !remote;
  const snoozedRows = useMemo(() => (snoozed.data ?? []).filter((i) => i && !undo.hidden.has(i.id)), [snoozed.data, undo.hidden]);
  const rows = useMemo(() => {
    const base = (list.data?.pages ?? []).flatMap((p) => (Array.isArray(p?.messages) ? p.messages : [])).filter((m) => m && typeof m.id === "string" && !undo.hidden.has(m.id));
    if (mailFilter === "unread") return base.filter((m) => !m.isRead);
    if (mailFilter === "starred") return base.filter((m) => m.isStarred);
    if (mailFilter === "files") return base.filter((m) => m.hasAttachments);
    return base;
  }, [list.data, undo.hidden, mailFilter]);
  const people = (overview.data ?? []).filter((m) => m && m.kind !== "agent");
  const connected = people.filter((m) => !!m.connectionId);
  const unread = (id?: string) => (overview.data ?? []).filter((m) => m && (!id || m.id === id)).reduce((n, m) => n + (m.folders?.inbox?.unread ?? 0), 0);
  const open = (m: MessageSummary) => router.push({ pathname: "/thread/[id]", params: { id: m.id } });
  const openingSharedRef = useRef(false);
  const openShared = async (t: SharedThreadItem) => {
    if (openingSharedRef.current) return;
    tick();
    if (t.latestMessageId) {
      router.push({ pathname: "/thread/[id]", params: { id: t.latestMessageId } });
      return;
    }
    openingSharedRef.current = true;
    try {
      const res = await transport.request<{ messages?: { id: string }[] }>(
        "GET",
        `/agents/threads/${encodeURIComponent(t.id)}`,
      );
      const mid = res?.messages?.[res.messages.length - 1]?.id;
      if (!mid) throw new Error("This thread has no messages yet.");
      router.push({ pathname: "/thread/[id]", params: { id: mid } });
    } catch (e) {
      warning();
      Alert.alert("Couldn't open thread", e instanceof Error ? e.message : "Try again.");
    } finally {
      openingSharedRef.current = false;
    }
  };
  const backNow = (scheduleId: string) => undo.push(scheduleId, tr("m.inbox.back_in_inbox"), () => mm.unsnooze.mutate(scheduleId, { onError: () => { warning(); } }));
  const currentTabTitle = tabs.find((t) => t.id === current)?.name ?? "";
  const allPicked = allPickedOf(picked.length, rows.length);
  const handleBulkUndoable = (n: number, action: BulkAction) => {
    const targetIds = [...pickedRef.current];
    if (!targetIds.length) return;
    const inverse: BulkAction | null =
      action === "trash" ? (folder === "archive" ? "archive" : "inbox")
      : action === "archive" ? "inbox"
      : action === "read" ? "unread"
      : action === "unread" ? "read"
      : action === "star" ? "unstar"
      : action === "unstar" ? "star"
      : action === "move" && folder === "inbox" ? "inbox"
      : null;
    if (!inverse) return;
    const verb =
      action === "trash" ? "Moved to trash"
      : action === "archive" ? "Archived"
      : action === "read" ? "Marked read"
      : action === "unread" ? "Marked unread"
      : action === "move" ? "Moved"
      : "Updated";
    setBulkUndo({ key: `bulk#${Date.now()}`, rowId: "bulk", label: `${verb} (${n})`, at: Date.now(), ids: targetIds, inverse });
  };
  const undoBulk = async (item: NonNullable<typeof bulkUndo>) => {
    setBulkUndo(null);
    try {
      await transport.request("POST", "/mail/messages/bulk", { ids: item.ids, action: item.inverse });
      void list.refetch();
      void overview.refetch();
    } catch (e) {
      warning();
      Alert.alert("Couldn't undo", e instanceof Error ? e.message : tr("m.bulk.failed"));
    }
  };

  const activeFolderObj = FOLDERS.find((f) => f.id === folder) ?? FOLDERS[0];
  const activeMailboxObj = mailboxId ? people.find((p) => p.id === mailboxId) : null;
  const activeMailboxName = activeMailboxObj ? (activeMailboxObj.address ?? "").split("@")[0] : tr("m.inbox.all_mailboxes");
  const folderUnread = folder === "inbox" ? unread(mailboxId) : folder === "snoozed" ? (snoozed.data?.length ?? 0) : 0;
  const dockBottom = Math.max(insets.bottom, 12) + 84;
  const listBottom = Math.max(insets.bottom, 16) + 128;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <AmbientAurora preset="brandBlue" height={180} />
      <TabSwipeHost tabName="inbox" fitContent>
        <Header
          onSearch={() => router.push("/search")}
          collapsed={collapse.collapsed}
          scrollY={collapse.scrollY}
          selecting={selecting}
          canSelect={scope === "personal" && folder !== "snoozed"}
          onSelect={() => { tick(); if (selecting) endSelect(); else { setSelecting(true); setPicked([]); } }}
        />
        {offline ? <Banner text={tr("m.inbox.you_re_offline_showing_mail_saved_on_this_phone")} /> : null}
        {mode === "sample" ? <Banner tone="brand" icon="compass" text={tr("m.inbox.sample_workspace_nothing_here_is_real_mail")} /> : null}

        {!selecting ? (
          <View testID="mail-scope-tabs" style={{ paddingHorizontal: space.lg, paddingTop: 2, paddingBottom: space.xs }}>
            <AnimatedSegmented
              label="Mail view"
              value={scope}
              onChange={(v) => { tick(); setScope(v); }}
              options={[
                { id: "personal", label: "Personal" },
                { id: "shared", label: "Shared" },
              ]}
            />
          </View>
        ) : null}

        {scope === "personal" ? (
          <>
        {/* Single clean scope bar instead of overflowing horizontal pill rows */}
        <View style={ib.scopeBar}>
          <SpringPressable
            onPress={() => { tick(); setDrawerOpen(true); }}
            scaleTo={0.96}
            testID="inbox-folder-btn"
            accessibilityRole="button"
            accessibilityLabel={`${activeFolderObj.label}${folderUnread ? `, ${folderUnread}` : ""}, ${activeMailboxName}. Tap to switch folder or mailbox.`}
            style={({ pressed }) => [ib.folderBtn, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name={activeFolderObj.icon} size={15} color={colors.brand} filled />
            <Text style={ib.folderBtnText} numberOfLines={1}>
              {remote ? remote.name : activeFolderObj.label}
            </Text>
            {folderUnread > 0 ? (
              <View style={ib.countChip}>
                <Text style={ib.countChipText}>{folderUnread}</Text>
              </View>
            ) : null}
            {people.length > 1 && !remote ? (
              <Text style={ib.mailboxSub} numberOfLines={1}>{`· ${activeMailboxName}`}</Text>
            ) : null}
            <Icon name="chevron-down" size={14} color={colors.muted} />
          </SpringPressable>
        </View>

        {label ? <LabelBar label={label} onClear={() => setLabel(null)} /> : null}
        {remote ? <LabelBar label={remote.name} prefix={tr("m.folders.folder")} onClear={() => { setRemote(null); endSelect(); }} /> : null}
        {selecting ? (
          <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.lg, paddingBottom: space.xs, gap: space.sm }} testID="select-head">
            <Text style={{ flex: 1, color: colors.fg, fontSize: 15, fontWeight: "600" }} accessibilityLiveRegion="polite">{tr("m.bulk.n_selected", { count: picked.length })}</Text>
            <Button variant="ghost" label={allPicked ? tr("m.bulk.select_none") : tr("m.bulk.select_all")} testID="select-all"
              onPress={() => { tick(); setPicked(allPicked ? [] : rows.slice(0, BULK_MAX).map((m) => m.id)); }} style={{ minHeight: TOUCH }} />
          </View>
        ) : null}
        {tabsOn ? <TabBar tabs={tabs} current={current} onPick={setTab} /> : null}
        {folder !== "snoozed" ? (
          <View style={ib.filterRow}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={ib.filterChips}>
              {(["all", "unread", "starred", "files"] as const).map((fid) => {
                const on = mailFilter === fid;
                const flabel = fid === "all" ? "All" : fid === "unread" ? "Unread" : fid === "starred" ? "Starred" : "Files";
                return (
                  <SpringPressable
                    key={fid}
                    onPress={() => { tick(); setMailFilter(fid); }}
                    scaleTo={0.95}
                    testID={`inbox-filter-${fid}`}
                    accessibilityRole="button"
                    accessibilityLabel={flabel}
                    accessibilityState={{ selected: on }}
                    style={[ib.filterChip, on && ib.filterChipActive]}
                  >
                    <Text style={[ib.filterChipText, on && ib.filterChipTextActive]}>{flabel}</Text>
                  </SpringPressable>
                );
              })}
            </ScrollView>
            <SpringPressable
              onPress={() => { tick(); router.push("/ask"); }}
              scaleTo={0.95}
              testID="inbox-ask-ai"
              accessibilityRole="button"
              accessibilityLabel="Ask Workspace AI about inbox"
              style={ib.askBtn}
            >
              <Icon name="sparkle" size={13} color={colors.brand} />
              <Text style={ib.askBtnText}>Ask AI</Text>
            </SpringPressable>
          </View>
        ) : null}
          </>
        ) : null}
      </TabSwipeHost>

      {scope === "shared" ? (
        sharedQ.isPending ? (
          <Loading label="Loading shared mail" />
        ) : sharedQ.error && !(sharedQ.data?.length) ? (
          <EmptyState icon="alert-circle" title="Couldn't load shared mail" body={sharedQ.error.message} action={<Button label={tr("m.inbox.try_again")} variant="secondary" onPress={() => { void sharedQ.refetch(); }} />} />
        ) : (
          <Animated.FlatList
            data={sharedQ.data ?? []}
            {...(collapse.scrollProps as Record<string, unknown>)}
            keyExtractor={(t) => t.id}
            renderItem={({ item: t }) => (
              <SpringPressable
                onPress={() => { void openShared(t); }}
                scaleTo={0.985}
                accessibilityRole="button"
                accessibilityLabel={t.subject || t.from?.name || t.from?.address || "Shared thread"}
                testID={`shared-thread-${t.id}`}
                style={({ pressed }) => [ib.sharedRow, pressed && { backgroundColor: colors.hover }]}
              >
                <BrandTile brand="mail" size={34} rounded="full" />
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm }}>
                    <Text style={{ flex: 1, color: colors.fg, fontSize: 15, fontWeight: t.unreadCount ? "700" : "500" }} numberOfLines={1}>
                      {t.from?.name || t.from?.address || "Unknown"}
                    </Text>
                    <Text style={[font.tiny, { fontVariant: ["tabular-nums"] }]}>{ago(t.lastMessageAt) ?? ""}</Text>
                  </View>
                  <Text style={{ color: t.unreadCount ? colors.fg : colors.muted, fontSize: 13.5 }} numberOfLines={1}>
                    {t.subject || "(no subject)"}
                  </Text>
                </View>
                {t.unreadCount > 0 ? <View style={ib.unreadDot} /> : null}
              </SpringPressable>
            )}
            refreshControl={<RefreshControl refreshing={sharedQ.isRefetching} onRefresh={() => { void sharedQ.refetch(); }} tintColor={colors.brand} colors={[colors.brand]} />}
            ListEmptyComponent={<EmptyState icon="inbox" title="No shared mail" body="Team mailbox threads appear here." />}
            contentContainerStyle={{ paddingBottom: listBottom }}
          />
        )
      ) : folder === "snoozed" ? (
        snoozed.isPending ? <Loading label={tr("m.inbox.loading_snoozed_mail")} /> : snoozed.error && !snoozedRows.length ? (
          <EmptyState icon="alert-circle" title={tr("m.inbox.couldn_t_load_snoozed_mail")} body={tr("m.inbox.check_your_connection_and_try_again")} action={<Button label={tr("m.inbox.try_again")} variant="secondary" onPress={() => snoozed.refetch()} />} />
        ) : (
          <Animated.FlatList
            data={snoozedRows}
            {...(collapse.scrollProps as Record<string, unknown>)}
            keyExtractor={(i) => i.id}
            renderItem={({ item }) => item.message ? (
              <SwipeRow testID={`swipe-${item.id}`} right={{ label: tr("m.inbox.back_to_inbox"), icon: "inbox", color: colors.brand, onAction: () => backNow(item.id) }}
                left={{ label: tr("m.inbox.back_to_inbox"), icon: "inbox", color: colors.brand, onAction: () => backNow(item.id) }}>
                <MessageRow m={item.message} agents={agents.data} note={tr("m.inbox.back_dueat", { dueAt: backLabel(item.dueAt) })} noteTone="muted"
                  onLongPress={() => actions.openQuick(item.message!)} onPress={() => open(item.message!)} />
              </SwipeRow>
            ) : null}
            refreshControl={<RefreshControl refreshing={snoozed.isRefetching} onRefresh={() => { snoozed.refetch(); }} tintColor={colors.brand} colors={[colors.brand]} />}
            ListHeaderComponent={snoozedRows.length ? <Text style={{ color: colors.subtle, fontSize: 13, paddingHorizontal: space.lg, paddingVertical: space.sm }}>{tr("m.inbox.swipe_a_mail_to_bring_it_back_now")}</Text> : undefined}
            ListEmptyComponent={<EmptyState icon="alarm-clock" title={tr("m.inbox.nothing_snoozed")} body={tr("m.inbox.snooze_a_mail_from_inbox_and_it_waits_here_until")} />}
            contentContainerStyle={{ paddingBottom: listBottom }}
          />
        )
      ) : (<>
      {swipeable && rows.length ? <SwipeHint /> : null}
      {list.isPending ? <Loading label={tr("m.inbox.loading_mail")} /> : list.error && !rows.length ? (
        <EmptyState icon="alert-circle" title={tr("m.inbox.couldn_t_load_your_mail")} body={list.error.message} action={<Button label={tr("m.inbox.try_again")} variant="secondary" onPress={() => list.refetch()} />} />
      ) : (
        <Animated.FlatList
          data={rows}
          {...(collapse.scrollProps as Record<string, unknown>)}
          keyExtractor={(m) => m.id}
          renderItem={({ item }) => {
            const back = folder === "inbox" && !item.isRead && backIds.has(item.threadId);
            if (selecting) {
              const on = picked.includes(item.id);
              return (
                <SelectableRow on={on} label={`${displayName(item.from)}, ${item.subject || tr("m.bulk.no_subject")}`} onToggle={() => setPicked((cur) => toggleId(cur, item.id))} testID={`select-${item.id}`}>
                  <MessageRow m={item} agents={agents.data} showRecipient={folder === "sent"} checked={on} onPress={() => setPicked((cur) => toggleId(cur, item.id))} />
                </SelectableRow>
              );
            }
            const row = <MessageRow m={item} agents={agents.data} showRecipient={folder === "sent"} onLongPress={() => actions.openMenu(item)}
              note={back ? tr("m.inbox.back_from_snooze") : undefined} noteTone="brand" onLabel={(l) => { tick(); setLabel(l); }}
              onPress={() => open(item)} />;
            return swipeable ? (
              <SwipeRow testID={`swipe-${item.id}`}
                right={actions.swipeFor(item, prefs.mailSwipes.rightShort)} rightLong={actions.swipeFor(item, prefs.mailSwipes.rightLong)}
                left={actions.swipeFor(item, prefs.mailSwipes.leftShort)} leftLong={actions.swipeFor(item, prefs.mailSwipes.leftLong)}>
                {row}
              </SwipeRow>
            ) : row;
          }}
          refreshControl={<RefreshControl refreshing={list.isRefetching && !list.isFetchingNextPage} onRefresh={() => { list.refetch(); tabsQ.refetch(); returned.refetch(); }} tintColor={colors.brand} colors={[colors.brand]} />}
          onEndReached={() => list.hasNextPage && !list.isFetchingNextPage && list.fetchNextPage()}
          onEndReachedThreshold={0.4}
          ListFooterComponent={list.isFetchingNextPage ? <Loading label={tr("m.inbox.loading_more")} /> : undefined}
          ListEmptyComponent={label ? <EmptyState icon="tag" title={tr("m.inbox.no_mail_labelled_label", { label })} body={tr("m.inbox.mail_with_this_label_shows_up_here")} />
            : tabsOn ? <EmptyState icon="inbox" title={tr("m.inbox.nothing_in_tabname", { tabName: currentTabTitle })} body={EMPTY_TAB[current] ?? tr("m.inbox.mail_you_move_to_this_tab_lands_here")} />
            : <EmptyState icon="inbox" title={folder === "inbox" ? tr("m.inbox.you_re_all_caught_up") : tr("m.inbox.nothing_here")} body={folder === "inbox" ? tr("m.inbox.new_mail_shows_up_here") : undefined} />}
          contentContainerStyle={{ paddingBottom: listBottom }}
        />
      )}
      </>)}

      {/* Folder & Mailbox Switcher Sheet */}
      <MotionSheet
        visible={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Mailboxes & folders"
        subtitle={me?.organization?.name}
        testID="inbox-folder-sheet"
      >
        <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md }}>
          <View style={{ gap: space.xs }}>
            <Text style={ib.sheetSecLabel}>FOLDERS</Text>
            {FOLDERS.map((f) => {
              const count = f.id === "inbox" ? unread(mailboxId) : f.id === "snoozed" ? snoozed.data?.length : undefined;
              const selected = folder === f.id && !label && !remote;
              const a11y = count ? `${f.label}, ${count}` : f.label;
              return (
                <SpringPressable
                  key={f.id}
                  onPress={() => { tick(); setFolder(f.id); setDrawerOpen(false); }}
                  scaleTo={0.98}
                  accessibilityRole="button"
                  accessibilityLabel={a11y}
                  accessibilityState={{ selected }}
                  testID={`folder-opt-${f.id}`}
                  style={[ib.sheetRow, selected && { backgroundColor: colors.brandSoft, borderColor: colors.brandLine }]}
                >
                  <IconFrame icon={f.icon} tone={selected ? "brand" : "neutral"} size={30} filled={selected} />
                  <Text style={[font.body, { flex: 1, fontWeight: selected ? "600" : "500", color: selected ? colors.brand : colors.fg }]}>{f.label}</Text>
                  {count ? <Text style={[font.small, { color: colors.brand, fontWeight: "700", fontVariant: ["tabular-nums"] }]}>{count}</Text> : null}
                  {selected ? <Icon name="check" size={16} color={colors.brand} /> : null}
                </SpringPressable>
              );
            })}
            {connected.length ? (
              <SpringPressable
                onPress={() => { tick(); setDrawerOpen(false); setPicking(true); }}
                scaleTo={0.98}
                accessibilityRole="button"
                accessibilityLabel={remote ? remote.name : tr("m.folders.chip")}
                style={ib.sheetRow}
              >
                <IconFrame icon="project" tone={remote ? "brand" : "neutral"} size={30} />
                <Text style={[font.body, { flex: 1, fontWeight: "500" }]}>{remote ? remote.name : tr("m.folders.chip")}</Text>
                <Icon name="chevron-right" size={16} color={colors.subtle} />
              </SpringPressable>
            ) : null}
          </View>

          {people.length > 1 ? (
            <View style={{ gap: space.xs }}>
              <Text style={ib.sheetSecLabel}>MAILBOXES</Text>
              <SpringPressable
                onPress={() => { tick(); pickMailbox(undefined); setDrawerOpen(false); }}
                scaleTo={0.98}
                accessibilityRole="button"
                accessibilityLabel={tr("m.inbox.all_mailboxes")}
                accessibilityState={{ selected: !mailboxId }}
                style={[ib.sheetRow, !mailboxId && { backgroundColor: colors.brandSoft, borderColor: colors.brandLine }]}
              >
                <IconFrame icon="inbox" tone={!mailboxId ? "brand" : "neutral"} size={30} />
                <Text style={[font.body, { flex: 1, fontWeight: !mailboxId ? "600" : "500", color: !mailboxId ? colors.brand : colors.fg }]}>{tr("m.inbox.all_mailboxes")}</Text>
                {!mailboxId ? <Icon name="check" size={16} color={colors.brand} /> : null}
              </SpringPressable>
              {people.map((m) => {
                const name = (m.address ?? "").split("@")[0] || m.address || "";
                const selected = mailboxId === m.id;
                return (
                  <SpringPressable
                    key={m.id}
                    onPress={() => { tick(); pickMailbox(m.id); setDrawerOpen(false); }}
                    scaleTo={0.98}
                    accessibilityRole="button"
                    accessibilityLabel={name}
                    accessibilityState={{ selected }}
                    style={[ib.sheetRow, selected && { backgroundColor: colors.brandSoft, borderColor: colors.brandLine }]}
                  >
                    <BrandTile brand={/gmail\.com$/i.test(m.address) ? "gmail" : /(outlook|hotmail|live)\./i.test(m.address) ? "outlook" : "mail"} size={30} />
                    <Text style={[font.body, { flex: 1, fontWeight: selected ? "600" : "500", color: selected ? colors.brand : colors.fg }]}>{name}</Text>
                    {selected ? <Icon name="check" size={16} color={colors.brand} /> : null}
                  </SpringPressable>
                );
              })}
            </View>
          ) : null}
        </ScrollView>
      </MotionSheet>

      {actions.sheets}
      <UndoToast
        pending={undo.newest ?? bulkUndo}
        onUndo={(key) => {
          if (bulkUndo && key === bulkUndo.key) void undoBulk(bulkUndo);
          else undo.undo(key);
        }}
        bottom={dockBottom}
      />
      {selecting ? <BulkBar ids={picked} mailbox={overview.data?.find((m) => m.id === (remote?.mailboxId ?? mailboxId)) ?? (connected.length === 1 && remote ? connected[0] : undefined)} onDone={endSelect} confirmTrash onUndoable={handleBulkUndoable} /> : null}
      {picking ? (
        <FolderSheet visible onClose={() => setPicking(false)} mailboxes={connected} current={remote ? `${remote.mailboxId}|${remote.key}` : null}
          onPick={(mb, key, name) => { setPicking(false); setLabel(null); endSelect(); setRemote({ mailboxId: mb, key, name }); setFolderRaw("inbox"); }} />
      ) : null}
      <ScrollMorphFab
        icon="edit-3"
        label={tr("m.inbox.compose")}
        onPress={() => router.push("/compose")}
        scrollY={collapse.scrollY}
        visible={!selecting}
        bottom={dockBottom}
        testID="compose"
      />
    </View>
  );
}

function Header({ onSearch, collapsed, scrollY, selecting, canSelect, onSelect }: {
  onSearch: () => void; collapsed?: boolean; scrollY?: Animated.Value; selecting?: boolean; canSelect?: boolean; onSelect?: () => void;
}) {
  const { me } = useSession();
  const insets = useSafeAreaInsets();
  return (
    <LargeTitle title={tr("m.inbox.mail")} subtitle={me?.organization?.name} top={insets.top} collapsed={collapsed} scrollY={scrollY} right={(
      <>
        {canSelect ? <IconButton icon={selecting ? "x" : "check-square"} label={selecting ? tr("m.bulk.done_selecting") : tr("m.bulk.select")} onPress={onSelect} testID="inbox-select" /> : null}
        <NotificationBell />
        <IconButton icon="command" label={tr("m.inbox.commands")} onPress={openCommandSheet} testID="open-commands" />
        <IconButton icon="search" label={tr("m.inbox.search")} onPress={onSearch} testID="open-search" />
      </>
    )} />
  );
}

/** 1.10.7 / 1.13.0: Evenly fitted Inbox tabs with UI-thread sliding spring underline bar. */
export function TabBar({ tabs, current, onPick }: { tabs: InboxTab[]; current: string; onPick: (id: string) => void }) {
  const reduce = useReduceMotion();
  const skip = reduce || process.env.NODE_ENV === "test";
  const [barW, setBarW] = useState(0);
  const idx = Math.max(0, tabs.findIndex((t) => t.id === current));
  const innerW = Math.max(0, barW - space.sm * 2);
  const tabW = tabs.length > 0 ? innerW / tabs.length : 0;
  const [tx] = useState(() => new Animated.Value(idx * tabW));

  useEffect(() => {
    if (!tabW) return;
    if (skip) {
      tx.setValue(idx * tabW);
      return;
    }
    const anim = Animated.spring(tx, { toValue: idx * tabW, ...SPRINGS.snappy, useNativeDriver: true });
    anim.start();
    return () => {
      anim.stop();
    };
  }, [idx, tabW, skip, tx]);

  const indicatorStyle = {
    width: Math.max(0, tabW - 20),
    transform: [{ translateX: Animated.add(tx, space.sm + 10) }],
  };

  return (
    <View
      accessibilityRole="tablist"
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (Math.abs(w - barW) > 1) setBarW(w);
      }}
      style={{ flexDirection: "row", paddingHorizontal: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, position: "relative" }}
      testID="inbox-tabs"
    >
      {tabs.map((t) => {
        const on = t.id === current;
        const n = countLabel(t.unread);
        return (
          <Pressable key={t.id} onPress={() => { if (!on) onPick(t.id); }} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={tabA11yLabel(t)}
            testID={`inbox-tab-${t.id}`} style={({ pressed }) => ({ flex: 1, minHeight: TOUCH, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
              <Text style={{ color: on ? colors.fg : colors.muted, fontWeight: on ? "700" : "500", fontSize: 14.5, flexShrink: 1 }} numberOfLines={1}>{tabName(t)}</Text>
              {n ? (
                <View style={{ minWidth: 19, paddingHorizontal: 5, height: 19, borderRadius: radius.pill, alignItems: "center", justifyContent: "center", backgroundColor: on ? colors.brandFill : colors.elevated }}>
                  <Text style={{ color: on ? colors.brandFg : colors.muted, fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{n}</Text>
                </View>
              ) : null}
            </View>
          </Pressable>
        );
      })}
      {tabW > 0 ? (
        <Animated.View pointerEvents="none" style={[{ position: "absolute", bottom: 0, height: 2.5, borderRadius: 2, backgroundColor: colors.brand }, indicatorStyle]} />
      ) : null}
    </View>
  );
}

function LabelBar({ label, onClear, prefix }: { label: string; onClear: () => void; prefix?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.sm }}>
      <Text style={{ color: colors.muted, fontSize: 13 }}>{prefix ?? tr("m.inbox.label")}</Text>
      <SpringPressable onPress={onClear} haptic="tick" scaleTo={0.96} accessibilityRole="button" accessibilityLabel={tr("m.m3x.label_clear", { label })} testID={prefix ? "folder-filter" : "label-filter"}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 34, paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: colors.brandSoft, borderWidth: 1, borderColor: colors.brandLine }}>
        <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 13 }} numberOfLines={1}>{label}</Text>
        <Icon name="x" size={14} color={colors.brand} />
      </SpringPressable>
    </View>
  );
}

const ib = StyleSheet.create({
  scopeBar: { paddingHorizontal: space.lg, paddingTop: 2, paddingBottom: space.xs },
  folderBtn: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 38,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  folderBtnText: { color: colors.fg, fontSize: 14, fontWeight: "600" },
  mailboxSub: { color: colors.muted, fontSize: 13, fontWeight: "500", maxWidth: 120 },
  countChip: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.brandSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  countChipText: { color: colors.brand, fontSize: 11.5, fontWeight: "700", fontVariant: ["tabular-nums"] },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.xs + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  filterChips: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  filterChip: {
    minHeight: 30,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  filterChipActive: {
    backgroundColor: colors.brandSoft,
    borderColor: colors.brandLine,
  },
  filterChipText: { color: colors.muted, fontSize: 12.5, fontWeight: "600" },
  filterChipTextActive: { color: colors.brand },
  askBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 30,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.brandSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.brandLine,
  },
  askBtnText: { color: colors.brand, fontSize: 12.5, fontWeight: "700" },
  sheetSecLabel: { ...font.tiny, fontWeight: "700", color: colors.subtle, letterSpacing: 0.7 },
  sharedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 64,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.brand },
  sheetRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: TOUCH + 4,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.elevated,
  },
});
