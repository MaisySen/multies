/**
 * M2 / 1.13.0 Workspace Hub: Spotlight quick-jump bar, 2 editorial featured cards (WhatsApp &
 * Channels + Workspace AI), and tonal IconFrame workspace grid.
 */
import { useState } from "react";
import { Pressable, RefreshControl, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { router } from "expo-router";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, Button, EmptyState, Icon, LargeTitle, Skeleton } from "@/components/ui";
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
import { colors, font, radius, shadow, space, TOUCH, lh } from "@/theme";
import { isDevanagari, tl, tr } from "@/i18n";

const NOTE: Record<Exclude<MenuProblem, null>, string> = {
  old: tr("m.more.showing_what_this_app_can_open_your_full_menu_sh"),
  offline: tr("m.more.you_re_offline_showing_your_last_menu"),
  error: tr("m.more.couldn_t_load_your_menu_showing_what_this_app_ca"),
};

export function columnsFor(width: number) { return width >= 600 ? 4 : 3; }

function Tile({ s, n, width, editing, hidden, onPress, onToggle }: {
  s: MenuSection; n: number; width: number; editing: boolean; hidden: boolean; onPress: () => void; onToggle: () => void;
}) {
  const hideable = canHide(s.id);
  const label = editing
    ? (hideable ? (hidden ? tr("m.more.show_label", { label: tl("nav", s.label) }) : tr("m.more.hide_label", { label: tl("nav", s.label) })) : tr("m.more.label_always_shown", { label: tl("nav", s.label) }))
    : n > 0 ? tr("m.more.label_new", { label: tl("nav", s.label), count: n }) : tl("nav", s.label);
  return (
    <SpringPressable
      testID={`more-tile-${s.id}`}
      scaleTo={0.96}
      haptic="tick"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={editing && hideable ? { selected: !hidden } : undefined}
      disabled={editing && !hideable}
      onPress={() => { if (editing) onToggle(); else onPress(); }}
      style={({ pressed }) => [{
        width, minHeight: 92, padding: space.md, borderRadius: radius.lg, backgroundColor: colors.surface, gap: space.sm,
        justifyContent: "space-between", opacity: editing && hidden ? 0.45 : 1, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line,
        ...shadow,
      }, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" }}>
        <IconFrame icon={iconFor(s.icon)} tone={colorFor(s.id)} size={34} />
        {editing ? (hideable ? <Icon name={hidden ? "plus" : "check-circle"} size={18} color={hidden ? colors.subtle : colors.brand} /> : <Icon name="lock" size={15} color={colors.subtle} />)
          : n > 0 ? (
            <View testID={`more-count-${s.id}`} style={{ minWidth: 20, height: 20, paddingHorizontal: 5, borderRadius: 10, backgroundColor: colors.badge, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: "#FFFFFF", fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{countText(n)}</Text>
            </View>
          ) : null}
      </View>
      <Text style={[font.body, { color: colors.fg, fontWeight: "600", fontSize: width < 112 ? 13 : 14.5, lineHeight: lh(width < 112 ? 17 : 19), letterSpacing: isDevanagari() ? 0 : -0.15 }]} numberOfLines={2} maxFontSizeMultiplier={1.3}>{tl("nav", s.label)}</Text>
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
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="more-screen">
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
                <Text style={mr.spotlightText}>Jump to any screen or command...</Text>
                <Icon name="command" size={14} color={colors.subtle} />
              </SpringPressable>
            </MotionEntrance>

            {/* Editorial Featured Cards */}
            <MotionEntrance index={1} style={mr.featuredRow}>
              <SpringPressable
                testID="more-channels-link"
                scaleTo={0.97}
                haptic="tick"
                accessibilityRole="button"
                accessibilityLabel="WhatsApp & Channels Inbox"
                onPress={() => { router.push("/channels" as never); }}
                style={({ pressed }) => [mr.featuredCard, pressed && { backgroundColor: colors.hover }]}
              >
                <IconFrame icon="message-circle" tone="ok" size={34} />
                <View style={{ gap: 1 }}>
                  <Text style={mr.featuredTitle} numberOfLines={1}>WhatsApp</Text>
                  <Text style={mr.featuredSub} numberOfLines={1}>Live channels</Text>
                </View>
              </SpringPressable>

              <SpringPressable
                testID="more-ask-link"
                scaleTo={0.97}
                haptic="tick"
                accessibilityRole="button"
                accessibilityLabel="Workspace AI"
                onPress={() => { router.push("/ask" as never); }}
                style={({ pressed }) => [mr.featuredCard, pressed && { backgroundColor: colors.hover }]}
              >
                <IconFrame icon="sparkle" tone="brand" size={34} />
                <View style={{ gap: 1 }}>
                  <Text style={mr.featuredTitle} numberOfLines={1}>Workspace AI</Text>
                  <Text style={mr.featuredSub} numberOfLines={1}>Ask & act</Text>
                </View>
              </SpringPressable>
            </MotionEntrance>

            <MotionEntrance index={2}>
              <View testID="more-grid" style={{ flexDirection: "row", flexWrap: "wrap", gap, paddingHorizontal: space.lg, paddingTop: space.md }}>
                {shown.map((s) => (
                  <Tile key={s.id} s={s} n={sectionCount(s, liveCounts)} width={tileW} editing={editing} hidden={hidden.includes(s.id)}
                    onToggle={() => toggle(s.id)}
                    onPress={() => openSection(s)} />
                ))}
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
  featuredRow: {
    flexDirection: "row",
    gap: space.sm + 2,
    paddingHorizontal: space.lg,
    paddingTop: space.sm + 2,
  },
  featuredCard: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm + 2,
    padding: space.md,
    minHeight: 64,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.lineStrong,
    ...shadow,
  },
  featuredTitle: { color: colors.fg, fontSize: 14.5, fontWeight: "700" },
  featuredSub: { color: colors.muted, fontSize: 12 },
});
