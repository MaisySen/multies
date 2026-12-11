import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { tr } from "@/i18n";
import { Text, View, type AccessibilityActionEvent } from "react-native";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { setPrefs, usePrefs } from "@/lib/prefs";
import { clampTravel, releaseSide, stageKey, swipeStage, type SwipeStage } from "@/lib/swipe";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { tick, success } from "@/lib/haptics";
import { Icon, type IconName } from "./ui";
import { colors, motion, space } from "@/theme";

export interface SwipeAction { label: string; icon: IconName; color: string; onAction: () => void }

/**
 * R31 / 1.13.0: UI-thread 120fps swipe row powered by Gesture Handler 3 + Reanimated 4.
 * Falls back cleanly on tests while preserving full accessibility actions and commit haptics.
 */
export function SwipeRow({ right, left, rightLong, leftLong, children, testID }: {
  right?: SwipeAction; left?: SwipeAction; rightLong?: SwipeAction; leftLong?: SwipeAction; children: ReactNode; testID?: string;
}) {
  const x = useSharedValue(0);
  const iconScale = useSharedValue(0.75);
  const canRight = useSharedValue(!!right);
  const canLeft = useSharedValue(!!left);
  const width = useRef(360);
  const armed = useRef<SwipeStage>(null);
  const [showing, setShowing] = useState<"right" | "left" | null>(null);
  const [long, setLong] = useState(false);
  const reduce = useReduceMotion();
  const enabled = useMemo(() => ({ right: !!right, left: !!left }), [right, left]);
  const hasLong = useMemo(() => ({ right: !!rightLong, left: !!leftLong }), [rightLong, leftLong]);
  const latest = useRef({ right, left, rightLong, leftLong, enabled, hasLong, reduce });
  useEffect(() => {
    latest.current = { right, left, rightLong, leftLong, enabled, hasLong, reduce };
    canRight.value = !!right;
    canLeft.value = !!left;
  }, [right, left, rightLong, leftLong, enabled, hasLong, reduce, canRight, canLeft]);

  const finishCommit = (side: "right" | "left", wasLong: boolean) => {
    const l = latest.current;
    const action = side === "right" ? (wasLong ? l.rightLong : l.right) : (wasLong ? l.leftLong : l.left);
    action?.onAction();
    x.value = 0;
    iconScale.value = 0.75;
    setShowing(null);
  };

  const updateDragState = (rawDx: number) => {
    const { enabled: en, hasLong: hl, reduce: r } = latest.current;
    const dx = clampTravel(rawDx, en);
    setShowing(dx > 0 ? "right" : dx < 0 ? "left" : null);
    const now = swipeStage(dx, width.current, en, hl);
    if (stageKey(now) !== stageKey(armed.current)) {
      armed.current = now;
      setLong(!!now?.long);
      if (now) {
        tick();
        if (!r) iconScale.value = withSpring(1.16, SPRINGS.snappy);
      } else if (!r) {
        iconScale.value = withSpring(0.8, SPRINGS.snappy);
      }
    }
  };

  const commitRelease = (rawDx: number, vx: number) => {
    const { enabled: en, reduce: r } = latest.current;
    const clamped = clampTravel(rawDx, en);
    const side = releaseSide(clamped, vx, width.current, en);
    const wasLong = !!armed.current?.long && armed.current.side === side;
    armed.current = null;
    setLong(false);
    if (!side) {
      x.value = withSpring(0, SPRINGS.rubber, (finished) => {
        if (finished) runOnJS(setShowing)(null);
      });
      iconScale.value = 0.75;
      return;
    }
    success();
    x.value = withTiming((side === "right" ? 1 : -1) * width.current, { duration: r ? 0 : motion.base }, (finished) => {
      if (finished) runOnJS(finishCommit)(side, wasLong);
    });
  };

  const cancelRelease = () => {
    armed.current = null;
    setLong(false);
    iconScale.value = 0.75;
    x.value = withSpring(0, SPRINGS.rubber, (finished) => {
      if (finished) runOnJS(setShowing)(null);
    });
  };

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-12, 12])
        .failOffsetY([-10, 10])
        .onUpdate((e) => {
          let nextX = e.translationX;
          if (nextX > 0 && !canRight.value) nextX = 0;
          if (nextX < 0 && !canLeft.value) nextX = 0;
          x.value = nextX;
          runOnJS(updateDragState)(e.translationX);
        })
        .onEnd((e) => {
          runOnJS(commitRelease)(e.translationX, e.velocityX);
        })
        .onFinalize((_e, ok) => {
          if (!ok) runOnJS(cancelRelease)();
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
  }));
  const badgeStyle = useAnimatedStyle(() => ({
    transform: [{ scale: iconScale.value }],
  }));

  const named: [string, SwipeAction | undefined][] = [["swipe-right", right], ["swipe-right-long", rightLong], ["swipe-left", left], ["swipe-left-long", leftLong]];
  const actions = named.filter(([, a]) => !!a).map(([name, a]) => ({ name, label: a!.label }));
  const onA11y = (e: AccessibilityActionEvent) => { named.find(([n]) => n === e.nativeEvent.actionName)?.[1]?.onAction(); };
  const under = showing === "right" ? (long && rightLong ? rightLong : right) : showing === "left" ? (long && leftLong ? leftLong : left) : undefined;

  return (
    <View onLayout={(e) => { width.current = e.nativeEvent.layout.width || width.current; }} style={{ overflow: "hidden" }} testID={testID}>
      {under ? (
        <View style={{
          position: "absolute", top: 0, bottom: 0, left: 0, right: 0, backgroundColor: under.color,
          flexDirection: "row", alignItems: "center",
          justifyContent: showing === "right" ? "flex-start" : "flex-end", paddingHorizontal: space.xl, gap: space.sm,
        }} importantForAccessibility="no-hide-descendants">
          {showing === "right" ? <Animated.View style={badgeStyle}><Icon name={under.icon} size={22} color="#FFFFFF" /></Animated.View> : null}
          <Text style={{ color: "#FFFFFF", fontSize: 15, fontWeight: "700" }}>{under.label}</Text>
          {showing === "left" ? <Animated.View style={badgeStyle}><Icon name={under.icon} size={22} color="#FFFFFF" /></Animated.View> : null}
        </View>
      ) : null}
      <GestureDetector gesture={pan}>
        <Animated.View style={[rowStyle, { backgroundColor: colors.bg }]} accessibilityActions={actions} onAccessibilityAction={onA11y}>
          {children}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

/** R33: a one-time hint above a swipeable list. It goes once tapped and does not come back. */
export function SwipeHint({ testID = "swipe-hint" }: { testID?: string }) {
  const prefs = usePrefs();
  if (prefs.swipeHintSeen) return null;
  return (
    <GestureDetector gesture={Gesture.Tap().onEnd(() => { runOnJS(setPrefs)({ swipeHintSeen: true }); })}>
      <View
        accessibilityRole="button"
        accessibilityLabel={`${tr("m.swipe.hint")} ${tr("m.swipe.tap_to_hide")}`}
        testID={testID}
        style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginHorizontal: space.lg, marginBottom: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: 12, backgroundColor: colors.brandSoft, borderWidth: 1, borderColor: colors.brandLine }}
      >
        <Icon name="arrow-right" size={16} color={colors.brand} />
        <Text style={{ flex: 1, color: colors.fg, fontSize: 13.5 }}>{tr("m.swipe.hint")}</Text>
        <Icon name="x" size={16} color={colors.muted} />
      </View>
    </GestureDetector>
  );
}
