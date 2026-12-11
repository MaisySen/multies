import { createContext, useCallback, useContext, type ReactNode } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { router } from "expo-router";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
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
 * threshold haptics, and Liquid Glass edge-peek destination pills.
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

  const dragX = useSharedValue(0);
  const armed = useSharedValue(0);

  const fireTick = useCallback(() => {
    tick();
  }, []);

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

  const pan = Gesture.Pan()
    .enabled(enabled && !IS_TEST)
    .activeOffsetX([-26, 26])
    .failOffsetY([-18, 18])
    .onUpdate((e) => {
      "worklet";
      let x = e.translationX;
      if (x > 0 && !hasPrev) x *= 0.25;
      if (x < 0 && !hasNext) x *= 0.25;
      const damped = Math.max(-46, Math.min(46, x * 0.24));
      dragX.value = reduce ? 0 : damped;

      const overRight = x > 64 && hasPrev;
      const overLeft = x < -64 && hasNext;
      const nextArmed = overRight ? 1 : overLeft ? -1 : 0;
      if (nextArmed !== armed.value) {
        armed.value = nextArmed;
        if (nextArmed !== 0) runOnJS(fireTick)();
      }
    })
    .onEnd((e) => {
      "worklet";
      const x = e.translationX;
      const vx = e.velocityX;
      const goPrev = hasPrev && (x > 64 || vx > 620);
      const goNext = hasNext && (x < -64 || vx < -620);
      dragX.value = withSpring(0, SPRINGS.snappy);
      armed.value = 0;
      if (goPrev) runOnJS(commitAdjacent)(-1);
      else if (goNext) runOnJS(commitAdjacent)(1);
    })
    .onFinalize(() => {
      "worklet";
      dragX.value = withSpring(0, SPRINGS.snappy);
      armed.value = 0;
    });

  const contentAnim = useAnimatedStyle(() => ({
    transform: [{ translateX: dragX.value }],
  }));

  const leftPeekAnim = useAnimatedStyle(() => ({
    opacity: interpolate(dragX.value, [4, 24], [0, 1], Extrapolation.CLAMP),
    transform: [
      { translateX: interpolate(dragX.value, [0, 32], [-18, 6], Extrapolation.CLAMP) },
      { scale: interpolate(dragX.value, [6, 28], [0.88, 1], Extrapolation.CLAMP) },
    ],
  }));

  const rightPeekAnim = useAnimatedStyle(() => ({
    opacity: interpolate(-dragX.value, [4, 24], [0, 1], Extrapolation.CLAMP),
    transform: [
      { translateX: interpolate(-dragX.value, [0, 32], [18, -6], Extrapolation.CLAMP) },
      { scale: interpolate(-dragX.value, [6, 28], [0.88, 1], Extrapolation.CLAMP) },
    ],
  }));

  return (
    <GestureDetector gesture={pan}>
      <View style={[!fitContent && ts.wrap, fitContent && ts.wrapFit, style]} testID={testID ?? `tab-swipe-${tabName}`}>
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
    </GestureDetector>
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
