import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Text, View } from "react-native";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { UNDO_WINDOW_MS, type PendingAction } from "@/lib/swipe";
import { SpringPressable } from "./motion";
import { colors, radius, shadow, space } from "@/theme";

/** R31 / 1.13.0: Spring Undo capsule floating cleanly above the tab dock with live countdown progress. */
export function UndoToast({ pending, onUndo, bottom = space.lg + 82 }: { pending: PendingAction | null; onUndo: (key: string) => void; bottom?: number }) {
  const reduce = useReduceMotion();
  const skip = reduce || process.env.NODE_ENV === "test";
  const [progress] = useState(() => new Animated.Value(1));
  const [ty] = useState(() => new Animated.Value(skip ? 0 : 18));
  const [opacity] = useState(() => new Animated.Value(skip ? 1 : 0));

  useEffect(() => {
    if (!pending) return;
    AccessibilityInfo.announceForAccessibility?.(`${pending.label}. Undo is available.`);
    if (skip) {
      progress.setValue(1);
      ty.setValue(0);
      opacity.setValue(1);
      return;
    }
    ty.setValue(18);
    opacity.setValue(0);
    progress.setValue(1);
    const enter = Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 160, useNativeDriver: true }),
      Animated.spring(ty, { toValue: 0, ...SPRINGS.snappy, useNativeDriver: true }),
    ]);
    const bar = Animated.timing(progress, { toValue: 0, duration: UNDO_WINDOW_MS, useNativeDriver: false });
    enter.start();
    bar.start();
    return () => {
      enter.stop();
      bar.stop();
    };
  }, [pending, skip, progress, ty, opacity]);

  const wrapStyle = {
    opacity,
    transform: [{ translateY: ty }],
  };
  const barStyle = {
    width: progress.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"], extrapolate: "clamp" }),
  };

  if (!pending) return null;

  return (
    <Animated.View pointerEvents="box-none" style={[{ position: "absolute", left: space.lg, right: space.lg, bottom }, wrapStyle]}>
      <View
        accessibilityLiveRegion="polite"
        testID="undo-toast"
        style={{
          backgroundColor: colors.fg,
          borderRadius: radius.lg,
          overflow: "hidden",
          ...shadow,
          shadowOpacity: 0.28,
          shadowRadius: 16,
          elevation: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingLeft: space.lg, paddingRight: space.sm, minHeight: 50 }}>
          <Text style={{ color: colors.bg, fontSize: 14.5, fontWeight: "500", flex: 1 }} numberOfLines={1}>{pending.label}</Text>
          <SpringPressable onPress={() => onUndo(pending.key)} haptic="tick" scaleTo={0.94} accessibilityRole="button" accessibilityLabel="Undo" testID="undo"
            style={{ paddingHorizontal: space.md, minHeight: 38, justifyContent: "center", borderRadius: radius.md }}>
            <Text style={{ color: colors.brand, fontSize: 14.5, fontWeight: "700" }}>Undo</Text>
          </SpringPressable>
        </View>
        <View style={{ height: 2, backgroundColor: "rgba(128,128,128,0.22)" }}>
          <Animated.View style={[{ height: 2, backgroundColor: colors.brand }, barStyle]} />
        </View>
      </View>
    </Animated.View>
  );
}
