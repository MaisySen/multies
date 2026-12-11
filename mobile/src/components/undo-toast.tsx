import { useEffect } from "react";
import { AccessibilityInfo, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { UNDO_WINDOW_MS, type PendingAction } from "@/lib/swipe";
import { SpringPressable } from "./motion";
import { colors, radius, shadow, space } from "@/theme";

/** R31 / 1.13.0: Spring Undo capsule floating cleanly above the tab dock with live countdown progress. */
export function UndoToast({ pending, onUndo, bottom = space.lg + 82 }: { pending: PendingAction | null; onUndo: (key: string) => void; bottom?: number }) {
  const reduce = useReduceMotion();
  const skip = reduce || process.env.NODE_ENV === "test";
  const progress = useSharedValue(1);
  const ty = useSharedValue(skip ? 0 : 18);
  const opacity = useSharedValue(skip ? 1 : 0);

  useEffect(() => {
    if (!pending) return;
    AccessibilityInfo.announceForAccessibility?.(`${pending.label}. Undo is available.`);
    if (skip) {
      progress.value = 1;
      ty.value = 0;
      opacity.value = 1;
      return;
    }
    ty.value = 18;
    opacity.value = 0;
    progress.value = 1;
    opacity.value = withTiming(1, { duration: 160 });
    ty.value = withSpring(0, SPRINGS.snappy);
    progress.value = withTiming(0, { duration: UNDO_WINDOW_MS });
  }, [pending, skip, progress, ty, opacity]);

  const wrapStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: ty.value }],
  }));
  const barStyle = useAnimatedStyle(() => ({
    width: `${Math.max(0, Math.min(100, progress.value * 100))}%`,
  }));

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
