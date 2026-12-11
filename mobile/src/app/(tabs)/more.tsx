/**
 * M2 / 1.13.0 Asymmetric Studio Hub: Spotlight quick-jump bar, asymmetric WhatsApp Live +
 * Workspace AI + Meetings bento showcase, and grouped Inset Directory (no uniform tile grid).
 */
import { Fragment, useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { router } from "expo-router";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, Button, EmptyState, Icon, LargeTitle, Skeleton } from "@/components/ui";
import { AmbientAurora, GlassSurface, HairlineDivider, LuminousBadge } from "@/components/aurora";
import { TabSwipeHost } from "@/components/tab-swipe";
import { IconFrame, MotionEntrance, SpringPressable, useAnimatedScrollHeader } from "@/components/motion";
import { NotificationBell } from "@/components/notification-bell";
import { openCommandSheet } from "@/lib/command-sheet-store";
import { useCounts } from "@/lib/queries";
import { useSession } from "@/lib/session";
import { useWebConfig } from "@/lib/web-config";
import { openWebPage } from "@/lib/web-open";
import { useHiddenSections, useNavMenu, type MenuProblem } from "@/lib/nav-menu-queries";
import { canHide, colorFor, countText, iconFor, nativeRoute, sectionCount, singlePageTarget, type MenuSection } from "@/lib/nav-menu";
import { FEATURES } from "@/config";
import { colors, font, radius, space, TOUCH, lh } from "@/theme";
import { isDevanagari, tl, tr } from "@/i18n";

const CORE_SECTION_IDS = new Set(["home", "mail", "chat", "tasks", "docs", "social"]);

const NOTE: Record<Exclude<MenuProblem, null>, string> = {
  old: tr("m.more.showing_what_this_app_can_open_your_full_menu_sh"),
  offline: tr("m.more.you_re_offline_showing_your_last_menu"),
  error: tr("m.more.couldn_t_load_your_menu_showing_what_this_app_ca"),
};

export function columnsFor(width: number) { return width >= 600 ? 4 : 3; }

function DirectoryRow({ s, n, editing, hidden, onPress, onToggle }: {
  s: MenuSection; n: number; editing: boolean; hidden: boolean; onPress: () => void; onToggle: () => void;
}) {
  const hideable = canHide(s.id);
  const label = editing
    ? (hideable ? (hidden ? tr("m.more.show_label", { label: tl("nav", s.label) }) : tr("m.more.hide_label", { label: tl("nav", s.label) })) : tr("m.more.label_always_shown", { label: tl("nav", s.label) }))
    : n > 0 ? tr("m.more.label_new", { label: tl("nav", s.label), count: n }) : tl("nav", s.label);
  return (
    <SpringPressable
      testID={`more-tile-${s.id}`}
      scaleTo={0.985}
      haptic="tick"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={editing && hideable ? { selected: !hidden } : undefined}
      disabled={editing && !hideable}
      onPress={() => { if (editing) onToggle(); else onPress(); }}
      style={({ pressed }) => [mr.dirRow, editing && hidden && { opacity: 0.45 }, pressed && { backgroundColor: colors.hover }]}
    >
      <IconFrame icon={iconFor(s.icon)} tone={colorFor(s.id)} size={32} />
      <Text style={[font.body, { flex: 1, color: colors.fg, fontWeight: "600", fontSize: 15, lineHeight: lh(20), letterSpacing: isDevanagari() ? 0 : -0.15 }]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {tl("nav", s.label)}
      </Text>
      {editing ? (
        hideable
          ? <Icon name={hidden ? "plus" : "check-circle"} size={19} color={hidden ? colors.subtle : colors.brand} />
          : <Icon name="lock" size={16} color={colors.subtle} />
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          {n > 0 ? (
            <View testID={`more-count-${s.id}`} style={mr.dirBadge}>
              <Text style={mr.dirBadgeText}>{countText(n)}</Text>
            </View>
          ) : null}
          <Icon name="chevron-right" size={15} color={colors.subtle} />
        </View>
      )}
    </SpringPressable>
  );
}

export default function More() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { transport } = useSession();
  const q = useNavMenu();
  const counts = useCounts();
  const cfg = useWebConfig();
  const collapse = useAnimatedScrollHeader();
  const { hidden, toggle, reset } = useHiddenSections();
  const [editing, setEditing] = useState(false);
  const cols = columnsFor(width);
  const gap = space.sm + 2;
  const tileW = Math.floor((Math.min(width, 900) - space.lg * 2 - gap * (cols - 1)) / cols);
  const state = q.data;
  const all = state?.menu.sections ?? [];
  const shown = editing ? all : all.filter((s) => !canHide(s.id) || !hidden.includes(s.id));
  const coreSections = editing ? shown : shown.filter((s) => CORE_SECTION_IDS.has(s.id));
  const opsSections = editing ? [] : shown.filter((s) => !CORE_SECTION_IDS.has(s.id));
  const liveCounts = state?.problem === "offline" ? null : counts.data;
  const bottomPad = Math.max(insets.bottom, 16) + 108;

  const right = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
      {!editing ? <NotificationBell /> : null}
      {state && all.length && editing && hidden.length ? (
        <Button label={tr("m.more.reset")} variant="secondary" onPress={reset} testID="more-reset" accessibilityHint={tr("m.more.shows_every_section_again")} />
      ) : null}
      {state && all.length ? (
        <Button label={editing ? tr("m.more.done") : tr("m.more.edit")} variant={editing ? "primary" : "secondary"} onPress={() => setEditing((v) => !v)} testID="more-edit"
          accessibilityHint={editing ? undefined : tr("m.more.choose_which_sections_show_here")} />
      ) : null}
    </View>
  );

  const openSection = (s: MenuSection) => {
    const dest = singlePageTarget(s, cfg.data as Record<string, unknown> | undefined, state?.menu.mailSetup, FEATURES.tasks);
    if (dest.kind === "direct") {
      const native = nativeRoute(dest.to, { tasks: FEATURES.tasks });
      if (native) router.push(native as never);
      else openWebPage(transport, dest.to).catch(() => {});
    } else {
      router.push({ pathname: "/more/[section]", params: { section: s.id } });
    }
  };

  return (
    <TabSwipeHost tabName="more">
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="more-screen">
      <AmbientAurora preset="substageIndigo" height={200} />
      <LargeTitle
        title={tr("m.more.more")}
        top={insets.top}
        collapsed={collapse.collapsed}
        scrollY={collapse.scrollY}
        right={right}
        subtitle={editing ? tr("m.more.tap_a_section_to_hide_or_show_it") : null}
      />
      <Animated.ScrollView
        {...(collapse.scrollProps as Record<string, unknown>)}
        contentContainerStyle={{ paddingBottom: bottomPad }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { q.refetch(); counts.refetch(); }} tintColor={colors.muted} />}
      >
        {q.isPending ? (
          <View testID="more-loading" accessibilityLabel={tr("m.more.loading_your_menu")} accessible style={{ flexDirection: "row", flexWrap: "wrap", gap, paddingHorizontal: space.lg, paddingTop: space.sm }}>
            {Array.from({ length: 9 }, (_, i) => <Skeleton key={i} width={tileW} height={92} radius={radius.lg} />)}
          </View>
        ) : q.isError || !state ? (
          <EmptyState icon="alert-circle" title={tr("m.more.couldn_t_load_your_menu")} body={tr("m.more.check_your_connection_and_try_again")}
            action={<Button label={tr("m.more.retry")} onPress={() => q.refetch()} testID="more-retry" />} />
        ) : !shown.length ? (
          <EmptyState icon="layers" title={tr("m.more.nothing_to_show_yet")} body={tr("m.more.your_workspace_has_no_sections_for_you_right_now")}
            action={<Button label={tr("m.more.retry")} onPress={() => q.refetch()} testID="more-retry" />} />
        ) : (
          <>
            {state.problem ? (
              <View style={{ paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.sm }} testID={`more-note-${state.problem}`}>
                <Banner tone={state.problem === "offline" ? "warn" : "neutral"} icon={state.problem === "offline" ? "wifi-off" : "info"} text={NOTE[state.problem]} />
                {state.problem !== "old" ? <Button label={tr("m.more.retry")} variant="secondary" onPress={() => q.refetch()} testID="more-retry" /> : null}
              </View>
            ) : null}

            {/* Spotlight Command Bar */}
            <MotionEntrance index={0} style={{ paddingHorizontal: space.lg, paddingTop: space.xs }}>
              <SpringPressable
                onPress={() => openCommandSheet()}
                scaleTo={0.98}
                haptic="tick"
                testID="more-spotlight-bar"
                accessibilityRole="button"
                accessibilityLabel="Jump to any screen or command"
                style={({ pressed }) => [mr.spotlight, pressed && { backgroundColor: colors.hover }]}
              >
                <Icon name="search" size={16} color={colors.brand} />
                <Text style={mr.spotlightText}>Jump to any screen, task, or command...</Text>
                <Icon name="command" size={14} color={colors.subtle} />
              </SpringPressable>
            </MotionEntrance>

            {/* Asymmetric Studio Bento Showcase (breaks generic uniform grid monotony) */}
            <MotionEntrance index={1} style={mr.bentoWrap}>
              <SpringPressable
                testID="more-channels-link"
                scaleTo={0.98}
                haptic="tick"
                accessibilityRole="button"
                accessibilityLabel="WhatsApp & Channels Inbox"
                onPress={() => { router.push("/channels" as never); }}
              >
                <GlassSurface tone="emerald" radius={radius.lg} style={mr.heroBento}>
                  <IconFrame icon="message-circle" tone="ok" size={38} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                      <Text style={mr.featuredTitle} numberOfLines={1}>WhatsApp & Channels</Text>
                      <LuminousBadge label="Live" tone="emerald" />
                    </View>
                    <Text style={mr.featuredSub} numberOfLines={1}>Unified customer messaging & live dispatch</Text>
                  </View>
                  <Icon name="chevron-right" size={16} color={colors.ok} />
                </GlassSurface>
              </SpringPressable>

              <View style={mr.splitRow}>
                <SpringPressable
                  testID="more-ask-link"
                  scaleTo={0.97}
                  haptic="tick"
                  accessibilityRole="button"
                  accessibilityLabel="Workspace AI"
                  onPress={() => { router.push("/ask" as never); }}
                  style={({ pressed }) => [mr.splitWide, pressed && { opacity: 0.85 }]}
                >
                  <GlassSurface tone="inset" radius={radius.lg} style={mr.splitCard}>
                    <IconFrame icon="sparkle" tone="brand" size={34} />
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={mr.featuredTitle} numberOfLines={1}>Workspace AI</Text>
                      <Text style={mr.featuredSub} numberOfLines={1}>Ask, draft & act</Text>
                    </View>
                  </GlassSurface>
                </SpringPressable>

                <SpringPressable
                  testID="more-meetings-link"
                  scaleTo={0.97}
                  haptic="tick"
                  accessibilityRole="button"
                  accessibilityLabel="Meetings"
                  onPress={() => { router.push("/meetings" as never); }}
                  style={({ pressed }) => [mr.splitNarrow, pressed && { opacity: 0.85 }]}
                >
                  <GlassSurface tone="inset" radius={radius.lg} style={mr.splitCard}>
                    <IconFrame icon="video" tone="teal" size={34} />
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text style={mr.featuredTitle} numberOfLines={1}>Meetings</Text>
                      <Text style={mr.featuredSub} numberOfLines={1}>Join & notes</Text>
                    </View>
                  </GlassSurface>
                </SpringPressable>
              </View>
            </MotionEntrance>

            {/* Grouped Inset Studio Directory */}
            <MotionEntrance index={2} style={{ paddingHorizontal: space.lg, paddingTop: space.md, gap: space.md }}>
              <View testID="more-grid" style={{ gap: space.md }}>
                {coreSections.length ? (
                  <View style={{ gap: space.xs }}>
                    <Text style={mr.secLabel}>{editing ? "SECTIONS" : "WORKSPACE"}</Text>
                    <GlassSurface radius={radius.lg}>
                      {coreSections.map((s, idx) => (
                        <Fragment key={s.id}>
                          {idx > 0 ? <HairlineDivider inset={14} /> : null}
                          <DirectoryRow
                            s={s}
                            n={sectionCount(s, liveCounts)}
                            editing={editing}
                            hidden={hidden.includes(s.id)}
                            onToggle={() => toggle(s.id)}
                            onPress={() => openSection(s)}
                          />
                        </Fragment>
                      ))}
                    </GlassSurface>
                  </View>
                ) : null}

                {opsSections.length ? (
                  <View style={{ gap: space.xs }}>
                    <Text style={mr.secLabel}>OPERATIONS & TOOLS</Text>
                    <GlassSurface radius={radius.lg}>
                      {opsSections.map((s, idx) => (
                        <Fragment key={s.id}>
                          {idx > 0 ? <HairlineDivider inset={14} /> : null}
                          <DirectoryRow
                            s={s}
                            n={sectionCount(s, liveCounts)}
                            editing={editing}
                            hidden={hidden.includes(s.id)}
                            onToggle={() => toggle(s.id)}
                            onPress={() => openSection(s)}
                          />
                        </Fragment>
                      ))}
                    </GlassSurface>
                  </View>
                ) : null}
              </View>
            </MotionEntrance>

            {!editing && hidden.length ? (
              <Pressable onPress={() => setEditing(true)} accessibilityRole="button" testID="more-hidden-note" style={{ minHeight: TOUCH, justifyContent: "center", paddingHorizontal: space.lg, marginTop: space.md }}>
                <Text style={[font.tiny, { color: colors.subtle }]}>{tr("m.more.sections_hidden_tap_to_edit", { count: hidden.length })}</Text>
              </Pressable>
            ) : null}
          </>
        )}
      </Animated.ScrollView>
    </View>
    </TabSwipeHost>
  );
}

const mr = StyleSheet.create({
  spotlight: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  spotlightText: { flex: 1, color: colors.muted, fontSize: 14, fontWeight: "500" },
  bentoWrap: {
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.sm + 2,
  },
  heroBento: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  splitRow: {
    flexDirection: "row",
    gap: space.sm,
  },
  splitWide: { flex: 1.25 },
  splitNarrow: { flex: 1 },
  splitCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm + 2,
    padding: space.md,
    minHeight: 62,
  },
  featuredTitle: { color: colors.fg, fontSize: 14.5, fontWeight: "700" },
  featuredSub: { color: colors.muted, fontSize: 12 },
  secLabel: { ...font.tiny, fontWeight: "700", color: colors.subtle, letterSpacing: 0.7, paddingHorizontal: 2 },
  dirRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 54,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  dirBadge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.badge,
    alignItems: "center",
    justifyContent: "center",
  },
  dirBadgeText: { color: "#FFFFFF", fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
});
