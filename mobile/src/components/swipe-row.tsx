import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { tr } from "@/i18n";
import { Animated, PanResponder, Pressable, Text, View, type AccessibilityActionEvent } from "react-native";
import { setPrefs, usePrefs } from "@/lib/prefs";
import { clampTravel, releaseSide, stageKey, swipeStage, type SwipeStage } from "@/lib/swipe";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { tick, success } from "@/lib/haptics";
import { Icon, type IconName } from "./ui";
import { colors, motion, space } from "@/theme";

export interface SwipeAction { label: string; icon: IconName; color: string; onAction: () => void }

/**
 * R31 / 1.13.0: Native-driver swipe row powered by React Native core Animated + PanResponder.
 * Preserves full accessibility actions, long-swipe actions, and commit haptics with zero worklets.
 */
export function SwipeRow({ right, left, rightLong, leftLong, children, testID }: {
  right?: SwipeAction; left?: SwipeAction; rightLong?: SwipeAction; leftLong?: SwipeAction; children: ReactNode; testID?: string;
}) {
  const [x] = useState(() => new Animated.Value(0));
  const [iconScale] = useState(() => new Animated.Value(0.75));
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
  }, [right, left, rightLong, leftLong, enabled, hasLong, reduce]);

  useEffect(() => {
    return () => {
      x.stopAnimation();
      iconScale.stopAnimation();
    };
  }, [x, iconScale]);

  const finishCommit = useCallback((side: "right" | "left", wasLong: boolean) => {
    const l = latest.current;
    const action = side === "right" ? (wasLong ? l.rightLong : l.right) : (wasLong ? l.leftLong : l.left);
    action?.onAction();
    x.setValue(0);
    iconScale.setValue(0.75);
    setShowing(null);
  }, [x, iconScale]);

  const updateDragState = useCallback((rawDx: number) => {
    const { enabled: en, hasLong: hl, reduce: r } = latest.current;
    const dx = clampTravel(rawDx, en);
    x.setValue(dx);
    setShowing(dx > 0 ? "right" : dx < 0 ? "left" : null);
    const now = swipeStage(dx, width.current, en, hl);
    if (stageKey(now) !== stageKey(armed.current)) {
      armed.current = now;
      setLong(!!now?.long);
      if (now) {
        tick();
        if (!r) Animated.spring(iconScale, { toValue: 1.16, ...SPRINGS.snappy, useNativeDriver: true }).start();
      } else if (!r) {
        Animated.spring(iconScale, { toValue: 0.8, ...SPRINGS.snappy, useNativeDriver: true }).start();
      }
    }
  }, [x, iconScale]);

  const commitRelease = useCallback((rawDx: number, vx: number) => {
    const { enabled: en, reduce: r } = latest.current;
    const clamped = clampTravel(rawDx, en);
    const side = releaseSide(clamped, vx * 1000, width.current, en);
    const wasLong = !!armed.current?.long && armed.current.side === side;
    armed.current = null;
    setLong(false);
    if (!side) {
      iconScale.setValue(0.75);
      Animated.spring(x, { toValue: 0, ...SPRINGS.rubber, useNativeDriver: true }).start(({ finished }) => {
        if (finished) setShowing(null);
      });
      return;
    }
    success();
    Animated.timing(x, {
      toValue: (side === "right" ? 1 : -1) * width.current,
      duration: r ? 0 : motion.base,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) finishCommit(side, wasLong);
    });
  }, [finishCommit, iconScale, x]);

  const cancelRelease = useCallback(() => {
    armed.current = null;
    setLong(false);
    iconScale.setValue(0.75);
    Animated.spring(x, { toValue: 0, ...SPRINGS.rubber, useNativeDriver: true }).start(({ finished }) => {
      if (finished) setShowing(null);
    });
  }, [iconScale, x]);

  const handlersRef = useRef({ updateDragState, commitRelease, cancelRelease });
  useEffect(() => {
    handlersRef.current = { updateDragState, commitRelease, cancelRelease };
  }, [updateDragState, commitRelease, cancelRelease]);

  const [panResponder] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => {
        const en = latest.current.enabled;
        if (!en.right && !en.left) return false;
        if (g.dx > 0 && !en.right) return false;
        if (g.dx < 0 && !en.left) return false;
        return Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.3;
      },
      onPanResponderMove: (_e, g) => {
        handlersRef.current.updateDragState(g.dx);
      },
      onPanResponderRelease: (_e, g) => {
        handlersRef.current.commitRelease(g.dx, g.vx);
      },
      onPanResponderTerminate: () => {
        handlersRef.current.cancelRelease();
      },
    }),
  );

  const rowStyle = { transform: [{ translateX: x }] };
  const badgeStyle = { transform: [{ scale: iconScale }] };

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
      <Animated.View
        collapsable={false}
        style={[rowStyle, { backgroundColor: colors.bg }]}
        accessibilityActions={actions}
        onAccessibilityAction={onA11y}
        {...panResponder.panHandlers}
      >
        {children}
      </Animated.View>
    </View>
  );
}

/** R33: a one-time hint above a swipeable list. It goes once tapped and does not come back. */
export function SwipeHint({ testID = "swipe-hint" }: { testID?: string }) {
  const prefs = usePrefs();
  if (prefs.swipeHintSeen) return null;
  return (
    <Pressable
      onPress={() => { setPrefs({ swipeHintSeen: true }); }}
      accessibilityRole="button"
      accessibilityLabel={`${tr("m.swipe.hint")} ${tr("m.swipe.tap_to_hide")}`}
      testID={testID}
      style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginHorizontal: space.lg, marginBottom: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: 12, backgroundColor: colors.brandSoft, borderWidth: 1, borderColor: colors.brandLine }}
    >
      <Icon name="arrow-right" size={16} color={colors.brand} />
      <Text style={{ flex: 1, color: colors.fg, fontSize: 13.5 }}>{tr("m.swipe.hint")}</Text>
      <Icon name="x" size={16} color={colors.muted} />
    </Pressable>
  );
}
