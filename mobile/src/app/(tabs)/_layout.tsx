import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, AppState, PanResponder, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Tabs } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/components/ui";
import { TabNavContext, type TabDescriptorItem } from "@/components/tab-swipe";
import { useQueryClient } from "@tanstack/react-query";
import { keys, useApprovals } from "@/lib/queries";
import { setAppBadge } from "@/lib/badges";
import { useBadges } from "@/lib/use-badges";
import { withAlpha } from "@/components/chrome";
import { CommandSheet } from "@/components/command-sheet";
import { SyncPill, useCommandQueueRunner } from "@/components/sync-pill";
import { openCommandSheet } from "@/lib/command-sheet-store";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { thud, tick } from "@/lib/haptics";
import { notifyApprovals } from "@/lib/push";
import { FEATURES } from "@/config";
import { colors, scheme, shadow } from "@/theme";
import { tr } from "@/i18n";
import { capBadge, groupCount } from "@/lib/numbers";
import { useQuickActions } from "@/lib/native-features";

const DOCK_TABS = new Set(["today", "inbox", "chat", "tasks", "more"]);

type TabRoute = { key: string; name: string };
type TabDescriptor = {
  options: {
    title?: string;
    tabBarIcon?: (props: { color: string; focused: boolean; size: number }) => React.ReactNode;
    tabBarBadge?: string | number;
    tabBarAccessibilityLabel?: string;
  };
};

export interface FloatingTabBarProps {
  state: { routes: TabRoute[]; index: number };
  descriptors: Record<string, TabDescriptor>;
  emitter?: {
    emit: (e: { type: string; target?: string; canPreventDefault?: boolean }) => { defaultPrevented?: boolean };
  };
  navigateToTab?: (key: string) => void;
  navigation?: {
    navigate: (name: string) => void;
    emit: (e: { type: string; target: string; canPreventDefault?: boolean }) => { defaultPrevented?: boolean };
  };
  onTabState?: (
    routes: TabDescriptorItem[],
    activeIndex: number,
    goToIndex: (index: number) => void,
  ) => void;
}

/**
 * 1.13.0 Floating Liquid Glass Tab Dock with interactive thumb-lens scrubbing, liquid adhesion
 * indicator stretch, native-driver spring bounce, machined glass surface, and Spotlight trigger.
 */
export function FloatingTabBar({
  state,
  descriptors,
  emitter,
  navigateToTab,
  navigation,
  onTabState,
}: FloatingTabBarProps) {
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const skipAnim = reduce || process.env.NODE_ENV === "test";
  const [barW, setBarW] = useState(0);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const visibleRoutes = useMemo(
    () => state.routes.filter((r) => DOCK_TABS.has(r.name) && (r.name !== "tasks" || FEATURES.tasks)),
    [state.routes],
  );
  const activeKey = state.routes[state.index]?.key;
  const activeIdx = Math.max(0, visibleRoutes.findIndex((r) => r.key === activeKey));
  const tabCount = visibleRoutes.length;
  const tabW = barW > 12 && tabCount > 0 ? (barW - 12) / tabCount : 0;

  const [pillX] = useState(() => new Animated.Value(activeIdx * tabW));
  const [pillScaleX] = useState(() => new Animated.Value(1));
  const [pillScaleY] = useState(() => new Animated.Value(1));
  const scrubbingRef = useRef(false);
  const lastSlotRef = useRef(activeIdx);
  const startPillXRef = useRef(0);

  useEffect(() => {
    if (!tabW || scrubbingRef.current) return;
    lastSlotRef.current = activeIdx;
    if (skipAnim) {
      pillX.setValue(activeIdx * tabW);
      return;
    }
    const anim = Animated.spring(pillX, { toValue: activeIdx * tabW, ...SPRINGS.snappy, useNativeDriver: true });
    anim.start();
    return () => {
      anim.stop();
    };
  }, [activeIdx, tabW, skipAnim, pillX]);

  useEffect(() => {
    return () => {
      pillX.stopAnimation();
      pillScaleX.stopAnimation();
      pillScaleY.stopAnimation();
    };
  }, [pillX, pillScaleX, pillScaleY]);

  const navigateRoute = useCallback(
    (route: TabRoute) => {
      const event = emitter
        ? emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true })
        : navigation?.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
      if (route.key !== activeKey && !event?.defaultPrevented) {
        if (navigateToTab) navigateToTab(route.key);
        else navigation?.navigate(route.name);
      }
    },
    [emitter, navigation, navigateToTab, activeKey],
  );

  const goToIndex = useCallback(
    (idx: number) => {
      const target = visibleRoutes[idx];
      if (target) navigateRoute(target);
    },
    [visibleRoutes, navigateRoute],
  );

  const navSummary = useMemo(
    () =>
      visibleRoutes.map((r) => ({
        key: r.key,
        name: r.name,
        title: descriptors[r.key]?.options?.title ?? r.name,
      })),
    [visibleRoutes, descriptors],
  );

  useEffect(() => {
    onTabState?.(navSummary, activeIdx, goToIndex);
  }, [onTabState, navSummary, activeIdx, goToIndex]);

  const onScrubSlot = useCallback((slot: number) => {
    tick();
    setHoverIdx(slot);
  }, []);

  const onScrubCommit = useCallback(
    (slot: number) => {
      setHoverIdx(null);
      const target = visibleRoutes[slot];
      if (target && target.key !== activeKey) {
        navigateRoute(target);
      }
    },
    [visibleRoutes, activeKey, navigateRoute],
  );

  const onScrubCancel = useCallback(() => {
    setHoverIdx(null);
  }, []);

  const scrubRef = useRef({
    skipAnim,
    tabW,
    tabCount,
    activeIdx,
    onScrubSlot,
    onScrubCommit,
    onScrubCancel,
  });
  useEffect(() => {
    scrubRef.current = {
      skipAnim,
      tabW,
      tabCount,
      activeIdx,
      onScrubSlot,
      onScrubCommit,
      onScrubCancel,
    };
  }, [skipAnim, tabW, tabCount, activeIdx, onScrubSlot, onScrubCommit, onScrubCancel]);

  const [scrubPan] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_evt, g) => {
        const cur = scrubRef.current;
        if (cur.skipAnim || cur.tabW <= 0 || cur.tabCount <= 1) return false;
        return Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy);
      },
      onPanResponderGrant: () => {
        const cur = scrubRef.current;
        scrubbingRef.current = true;
        startPillXRef.current = cur.activeIdx * cur.tabW;
        lastSlotRef.current = cur.activeIdx;
      },
      onPanResponderMove: (_evt, g) => {
        const cur = scrubRef.current;
        if (cur.tabW <= 0) return;
        const maxX = Math.max(0, (cur.tabCount - 1) * cur.tabW);
        const clampedX = Math.max(0, Math.min(maxX, startPillXRef.current + g.dx));
        pillX.setValue(clampedX);
        const stretch = Math.min(0.14, Math.abs(g.vx) / 3.6);
        pillScaleX.setValue(1 + stretch);
        pillScaleY.setValue(1 - stretch * 0.45);
        const slot = Math.max(0, Math.min(cur.tabCount - 1, Math.round(clampedX / cur.tabW)));
        if (slot !== lastSlotRef.current) {
          lastSlotRef.current = slot;
          cur.onScrubSlot(slot);
        }
      },
      onPanResponderRelease: () => {
        const cur = scrubRef.current;
        const slot = Math.max(0, Math.min(cur.tabCount - 1, lastSlotRef.current));
        scrubbingRef.current = false;
        Animated.parallel([
          Animated.spring(pillScaleX, { toValue: 1, ...SPRINGS.snappy, useNativeDriver: true }),
          Animated.spring(pillScaleY, { toValue: 1, ...SPRINGS.snappy, useNativeDriver: true }),
          Animated.spring(pillX, { toValue: slot * cur.tabW, ...SPRINGS.snappy, useNativeDriver: true }),
        ]).start();
        cur.onScrubCommit(slot);
      },
      onPanResponderTerminate: () => {
        const cur = scrubRef.current;
        if (!scrubbingRef.current) return;
        scrubbingRef.current = false;
        Animated.parallel([
          Animated.spring(pillScaleX, { toValue: 1, ...SPRINGS.snappy, useNativeDriver: true }),
          Animated.spring(pillScaleY, { toValue: 1, ...SPRINGS.snappy, useNativeDriver: true }),
          Animated.spring(pillX, { toValue: cur.activeIdx * cur.tabW, ...SPRINGS.snappy, useNativeDriver: true }),
        ]).start();
        cur.onScrubCancel();
      },
    }),
  );

  const pillStyle = {
    width: tabW,
    transform: [
      { translateX: pillX },
      { scaleX: pillScaleX },
      { scaleY: pillScaleY },
    ],
  };

  return (
    <View
      pointerEvents="box-none"
      style={[fb.outer, { bottom: Math.max(insets.bottom, 10) }]}
    >
      <View
        collapsable={false}
        testID="floating-tab-bar"
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          if (Math.abs(w - barW) > 1) setBarW(w);
        }}
        style={[
          fb.dock,
          {
            backgroundColor: scheme === "dark" ? "rgba(20, 20, 25, 0.92)" : "rgba(255, 255, 255, 0.94)",
            borderColor: colors.glassBorder,
            borderTopColor: scheme === "dark" ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.98)",
          },
        ]}
        {...scrubPan.panHandlers}
      >
        {tabW > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              fb.activePill,
              {
                backgroundColor: colors.brandSoft,
                borderColor: withAlpha(colors.brand, scheme === "dark" ? 0.30 : 0.18),
                borderTopColor: scheme === "dark" ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.92)",
              },
              pillStyle,
            ]}
          />
        ) : null}

        {visibleRoutes.map((route, idx) => {
          const desc = descriptors[route.key];
          const opts = desc?.options ?? {};
          const focused = hoverIdx !== null ? idx === hoverIdx : route.key === activeKey;
          const badge = opts.tabBarBadge;
          return (
            <DockItem
              key={route.key}
              name={route.name}
              label={opts.title ?? route.name}
              focused={focused}
              badge={badge}
              a11yLabel={opts.tabBarAccessibilityLabel ?? opts.title ?? route.name}
              renderIcon={(color) => opts.tabBarIcon?.({ color, focused, size: 22 })}
              onPress={() => {
                tick();
                navigateRoute(route);
              }}
              onLongPress={() => {
                thud();
                openCommandSheet();
              }}
            />
          );
        })}
      </View>
    </View>
  );
}

function DockItem({
  name, label, focused, badge, a11yLabel, renderIcon, onPress, onLongPress,
}: {
  name: string;
  label: string;
  focused: boolean;
  badge?: string | number;
  a11yLabel: string;
  renderIcon: (color: string) => React.ReactNode;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const reduce = useReduceMotion();
  const skip = reduce || process.env.NODE_ENV === "test";
  const [bounce] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (!focused || skip) return;
    const anim = Animated.sequence([
      Animated.spring(bounce, { toValue: 0.86, ...SPRINGS.snappy, useNativeDriver: true }),
      Animated.spring(bounce, { toValue: 1.08, ...SPRINGS.snappy, useNativeDriver: true }),
      Animated.spring(bounce, { toValue: 1, ...SPRINGS.snappy, useNativeDriver: true }),
    ]);
    anim.start();
    return () => {
      anim.stop();
    };
  }, [focused, skip, bounce]);

  const iconStyle = { transform: [{ scale: bounce }] };
  const tint = focused ? colors.brand : colors.subtle;

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={a11yLabel}
      testID={`tab-${name}`}
      style={fb.item}
    >
      <Animated.View style={[fb.iconWrap, iconStyle]}>
        {renderIcon(tint)}
        {badge !== undefined && badge !== null && badge !== "" ? (
          <View style={[fb.badge, { backgroundColor: colors.badge, borderColor: colors.surface }]}>
            <Text style={fb.badgeText} numberOfLines={1}>{badge}</Text>
          </View>
        ) : null}
      </Animated.View>
      <Text style={[fb.label, { color: tint, fontWeight: focused ? "700" : "500" }]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

export default function TabsLayout() {
  const pending = useApprovals("pending");
  const b = useBadges();
  const unread = b.inbox, waiting = b.approvals, chatUnread = b.chat, chatMentions = b.mentions, activity = b.activity;
  const due = FEATURES.tasks ? b.tasks : 0;
  const iconTotal = b.icon;
  useEffect(() => { setAppBadge(iconTotal); }, [iconTotal]);

  const qc = useQueryClient();
  useEffect(() => {
    if (Platform.OS === "web") return;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const N = require("expo-notifications") as typeof import("expo-notifications");
    const sub = N.addNotificationReceivedListener?.(() => { qc.invalidateQueries({ queryKey: keys.counts }); });
    return () => sub?.remove?.();
  }, [qc]);
  useCommandQueueRunner();
  useQuickActions();

  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!pending.data) return;
    const ids = new Set(pending.data.map((a) => a.id));
    if (seen.current && AppState.currentState !== "active") {
      const fresh = pending.data.filter((a) => !seen.current!.has(a.id));
      if (fresh.length) notifyApprovals(fresh.length, fresh[0].subject).catch(() => {});
    }
    seen.current = ids;
  }, [pending.data]);

  const [tabRoutes, setTabRoutes] = useState<TabDescriptorItem[]>([]);
  const [tabActiveIdx, setTabActiveIdx] = useState(0);
  const goFnRef = useRef<(idx: number) => void>(() => {});
  const lastStateSig = useRef("");

  const handleTabState = useCallback(
    (routes: TabDescriptorItem[], activeIndex: number, goToIndex: (idx: number) => void) => {
      goFnRef.current = goToIndex;
      const sig = `${activeIndex}:${routes.map((r) => `${r.key}|${r.title}`).join(",")}`;
      if (sig !== lastStateSig.current) {
        lastStateSig.current = sig;
        setTabRoutes(routes);
        setTabActiveIdx(activeIndex);
      }
    },
    [],
  );

  const tabNavValue = useMemo(
    () => ({
      routes: tabRoutes,
      activeIndex: tabActiveIdx,
      goToIndex: (idx: number) => goFnRef.current(idx),
    }),
    [tabRoutes, tabActiveIdx],
  );

  const renderTabBar = useCallback(
    (props: unknown) => (
      <FloatingTabBar {...(props as FloatingTabBarProps)} onTabState={handleTabState} />
    ),
    [handleTabState],
  );

  return (
    <TabNavContext.Provider value={tabNavValue}>
    <Tabs
      tabBar={renderTabBar}
      screenOptions={{
        headerShown: false,
        animation: "shift",
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen name="today" options={{ title: tr("m.tabs.today"), tabBarIcon: ({ color, focused }) => <Icon name="today" size={22} filled={focused} color={color as string} />,
        tabBarBadge: capBadge(waiting) ?? undefined, tabBarAccessibilityLabel: waiting ? tr("m.tabs.today_approvals", { count: waiting }) : tr("m.tabs.today") }} />
      <Tabs.Screen name="inbox" options={{ title: tr("nav.mail"), tabBarIcon: ({ color, focused }) => <Icon name="mail" size={22} filled={focused} color={color as string} />, tabBarBadge: capBadge(unread) ?? undefined, tabBarAccessibilityLabel: unread ? tr("m.tabs.mail_unread", { count: groupCount(unread) }) : tr("nav.mail") }} />
      <Tabs.Screen name="approvals" options={{ title: tr("nav.approvals"), href: null, tabBarIcon: ({ color, focused }) => <Icon name="approvals" size={22} filled={focused} color={color as string} />, tabBarBadge: capBadge(waiting) ?? undefined, tabBarAccessibilityLabel: waiting ? tr("m.tabs.approvals_waiting", { count: waiting }) : tr("nav.approvals") }} />
      <Tabs.Screen name="chat" options={{ title: tr("nav.chat"), tabBarIcon: ({ color, focused }) => <Icon name="chat" size={22} filled={focused} color={color as string} />, tabBarBadge: capBadge(chatUnread) ?? undefined,
        tabBarAccessibilityLabel: chatUnread ? [tr("m.tabs.chat_unread", { count: groupCount(chatUnread) }), chatMentions ? tr("m.tabs.mentions", { count: chatMentions }) : ""].filter(Boolean).join(", ") : tr("nav.chat") }} />
      <Tabs.Screen name="activity" options={{ title: tr("nav.activity"), href: null, tabBarIcon: ({ color, focused }) => <Icon name="bell" size={22} filled={focused} color={color as string} />, tabBarBadge: capBadge(activity) ?? undefined,
        tabBarAccessibilityLabel: activity ? tr("m.tabs.activity_unread", { count: groupCount(activity) }) : tr("nav.activity") }} />
      <Tabs.Screen name="tasks" options={{ title: tr("nav.tasks"), href: FEATURES.tasks ? undefined : null, tabBarIcon: ({ color, focused }) => <Icon name="tasks" size={22} filled={focused} color={color as string} />,
        tabBarBadge: capBadge(due) ?? undefined, tabBarAccessibilityLabel: due ? tr("m.tabs.tasks_due", { count: groupCount(due) }) : tr("nav.tasks") }} />
      <Tabs.Screen name="more" options={{ title: tr("nav.more"), tabBarIcon: ({ color, focused }) => <Icon name="more" size={22} filled={focused} color={color as string} />,
        tabBarAccessibilityLabel: tr("nav.more") }} />
    </Tabs>
    <SyncPill />
    <CommandSheet />
    </TabNavContext.Provider>
  );
}

const fb = StyleSheet.create({
  outer: {
    position: "absolute",
    left: 14,
    right: 14,
    alignItems: "center",
    zIndex: 50,
  },
  dock: {
    width: "100%",
    maxWidth: 520,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
    paddingVertical: 5,
    borderRadius: 28,
    borderWidth: 1,
    ...shadow,
    shadowOpacity: scheme === "dark" ? 0.45 : 0.14,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  activePill: {
    position: "absolute",
    left: 6,
    top: 5,
    bottom: 5,
    borderRadius: 23,
    borderWidth: StyleSheet.hairlineWidth,
  },
  item: {
    flex: 1,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingVertical: 4,
    zIndex: 1,
  },
  iconWrap: {
    position: "relative",
    width: 28,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    top: -4,
    right: -8,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    color: "#FFFFFF",
    fontSize: 9.5,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  label: {
    fontSize: 10,
    letterSpacing: 0.1,
  },
});
