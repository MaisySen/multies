import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, PanResponder, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { router } from "expo-router";
import { Icon, type IconName } from "@/components/ui";
import { tick } from "@/lib/haptics";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { colors, liquidSurface, radius, scheme, shadow, space } from "@/theme";

const IS_TEST = process.env.NODE_ENV === "test";

export type TabDescriptorItem = {
  key: string;
  name: string;
  title: string;
  icon?: IconName;
};

export interface TabNavContextValue {
  routes: TabDescriptorItem[];
  activeIndex: number;
  goToIndex: (index: number) => void;
}

export const TabNavContext = createContext<TabNavContextValue | null>(null);

export function useTabNav(): TabNavContextValue | null {
  return useContext(TabNavContext);
}

const DEFAULT_TABS: TabDescriptorItem[] = [
  { key: "today", name: "today", title: "Today", icon: "today" },
  { key: "inbox", name: "inbox", title: "Inbox", icon: "inbox" },
  { key: "chat", name: "chat", title: "Chat", icon: "chat" },
  { key: "tasks", name: "tasks", title: "Tasks", icon: "tasks" },
  { key: "more", name: "more", title: "More", icon: "more" },
];

/**
 * Wraps any tab screen to support horizontal swipe-to-switch-tabs with damped rubber-band physics,
 * threshold haptics, and Liquid Glass edge-peek destination pills using core RN Animated + PanResponder.
 */
export function TabSwipeHost({
  tabName,
  enabled = true,
  fitContent = false,
  children,
  style,
  testID,
}: {
  tabName: string;
  enabled?: boolean;
  fitContent?: boolean;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const ctx = useTabNav();
  const reduce = useReduceMotion();
  const routes = ctx?.routes.length ? ctx.routes : DEFAULT_TABS;
  const found = routes.findIndex((r) => r.name === tabName);
  const currentIdx = found >= 0 ? found : (ctx?.activeIndex ?? 0);
  const prevTab = currentIdx > 0 ? routes[currentIdx - 1] : null;
  const nextTab = currentIdx < routes.length - 1 ? routes[currentIdx + 1] : null;

  const [dragX] = useState(() => new Animated.Value(0));
  const armedRef = useRef<number>(0);

  const commitAdjacent = useCallback(
    (dir: -1 | 1) => {
      const targetIdx = currentIdx + dir;
      if (targetIdx < 0 || targetIdx >= routes.length) return;
      tick();
      if (ctx) {
        ctx.goToIndex(targetIdx);
      } else {
        const dest = routes[targetIdx];
        if (dest) router.replace(`/(tabs)/${dest.name}` as never);
      }
    },
    [ctx, currentIdx, routes],
  );

  const hasPrev = prevTab !== null;
  const hasNext = nextTab !== null;
  const latestRef = useRef({ enabled, hasPrev, hasNext, reduce, commitAdjacent });
  useEffect(() => {
    latestRef.current = { enabled, hasPrev, hasNext, reduce, commitAdjacent };
  }, [enabled, hasPrev, hasNext, reduce, commitAdjacent]);

  useEffect(() => {
    return () => {
      dragX.stopAnimation();
    };
  }, [dragX]);

  const [panResponder] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (evt, g) => {
        const cur = latestRef.current;
        if (!cur.enabled || IS_TEST) return false;
        // Leave left edge free for native iOS back-swipe gestures.
        if (evt.nativeEvent.pageX < 24 && g.dx > 0) return false;
        return Math.abs(g.dx) > 22 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4;
      },
      onPanResponderMove: (_evt, g) => {
        const cur = latestRef.current;
        let x = g.dx;
        if (x > 0 && !cur.hasPrev) x *= 0.25;
        if (x < 0 && !cur.hasNext) x *= 0.25;
        const damped = Math.max(-46, Math.min(46, x * 0.24));
        dragX.setValue(cur.reduce ? 0 : damped);

        const overRight = x > 64 && cur.hasPrev;
        const overLeft = x < -64 && cur.hasNext;
        const nextArmed = overRight ? 1 : overLeft ? -1 : 0;
        if (nextArmed !== armedRef.current) {
          armedRef.current = nextArmed;
          if (nextArmed !== 0) tick();
        }
      },
      onPanResponderRelease: (_evt, g) => {
        const cur = latestRef.current;
        const goPrev = cur.hasPrev && (g.dx > 64 || g.vx > 0.62);
        const goNext = cur.hasNext && (g.dx < -64 || g.vx < -0.62);
        armedRef.current = 0;
        Animated.spring(dragX, { toValue: 0, ...SPRINGS.snappy, useNativeDriver: true }).start();
        if (goPrev) cur.commitAdjacent(-1);
        else if (goNext) cur.commitAdjacent(1);
      },
      onPanResponderTerminate: () => {
        armedRef.current = 0;
        Animated.spring(dragX, { toValue: 0, ...SPRINGS.snappy, useNativeDriver: true }).start();
      },
    }),
  );

  const contentAnim = {
    transform: [{ translateX: dragX }],
  };

  const leftPeekAnim = {
    opacity: dragX.interpolate({ inputRange: [4, 24], outputRange: [0, 1], extrapolate: "clamp" }),
    transform: [
      { translateX: dragX.interpolate({ inputRange: [0, 32], outputRange: [-18, 6], extrapolate: "clamp" }) },
      { scale: dragX.interpolate({ inputRange: [6, 28], outputRange: [0.88, 1], extrapolate: "clamp" }) },
    ],
  };

  const rightPeekAnim = {
    opacity: dragX.interpolate({ inputRange: [-24, -4], outputRange: [1, 0], extrapolate: "clamp" }),
    transform: [
      { translateX: dragX.interpolate({ inputRange: [-32, 0], outputRange: [-6, 18], extrapolate: "clamp" }) },
      { scale: dragX.interpolate({ inputRange: [-28, -6], outputRange: [1, 0.88], extrapolate: "clamp" }) },
    ],
  };

  return (
    <View
      collapsable={false}
      style={[!fitContent && ts.wrap, fitContent && ts.wrapFit, style]}
      testID={testID ?? `tab-swipe-${tabName}`}
      {...panResponder.panHandlers}
    >
      <Animated.View style={[!fitContent && ts.inner, contentAnim]}>{children}</Animated.View>

      {!IS_TEST && prevTab ? (
        <Animated.View pointerEvents="none" style={[ts.peek, ts.peekLeft, leftPeekAnim]}>
          <Icon name="chevron-left" size={14} color={colors.brand} />
          <Text style={ts.peekLabel}>{prevTab.title}</Text>
        </Animated.View>
      ) : null}

      {!IS_TEST && nextTab ? (
        <Animated.View pointerEvents="none" style={[ts.peek, ts.peekRight, rightPeekAnim]}>
          <Text style={ts.peekLabel}>{nextTab.title}</Text>
          <Icon name="chevron-right" size={14} color={colors.brand} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const ts = StyleSheet.create({
  wrap: {
    flex: 1,
    position: "relative",
  },
  wrapFit: {
    position: "relative",
  },
  inner: {
    flex: 1,
  },
  peek: {
    position: "absolute",
    top: "46%",
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    height: 36,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: liquidSurface.insetCard,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: scheme === "dark" ? "rgba(255,255,255,0.22)" : "rgba(15,23,42,0.12)",
    zIndex: 40,
    ...shadow,
  },
  peekLeft: {
    left: space.sm,
  },
  peekRight: {
    right: space.sm,
  },
  peekLabel: {
    color: colors.fg,
    fontSize: 12.5,
    fontWeight: "700",
    letterSpacing: -0.1,
  },
});
