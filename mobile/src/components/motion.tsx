import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Modal, Platform, Pressable, StyleSheet, Text, View,
  type NativeScrollEvent, type NativeSyntheticEvent, type PressableProps, type StyleProp, type ViewStyle,
} from "react-native";
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Defs, Path, Polyline, RadialGradient, Stop } from "react-native-svg";
import { Icon as PlatformIcon } from "./Icon";
import type { IconName } from "./icons";
import { BarBlur, COLLAPSE_AT, hasBarBlur, withAlpha } from "./chrome";
import { SPRINGS, staggerDelay, useReduceMotion } from "@/lib/motion";
import { tick } from "@/lib/haptics";
import { nativeBlur, nativeGestureHandler } from "@/lib/native-modules";
import { colors, font, radius, scheme, shadow, space, TOUCH } from "@/theme";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const AnimatedPolyline = Animated.createAnimatedComponent(Polyline);
const AnimatedPath = Animated.createAnimatedComponent(Path);

const IS_TEST = process.env.NODE_ENV === "test";

function ModalGestureRoot({ children }: { children: ReactNode }) {
  const GH = nativeGestureHandler();
  if (GH) return <GH.GestureHandlerRootView style={{ flex: 1 }}>{children}</GH.GestureHandlerRootView>;
  return <View style={{ flex: 1 }}>{children}</View>;
}

/**
 * 1.13.0 Branded cold-launch choreography (`0ms -> 550ms`): draws the Multies M mark, bounces the
 * orange spark into place with a subtle radial glow, and dissolves smoothly once auth state settles.
 */
export function LaunchCurtain({ ready }: { ready: boolean }) {
  const reduce = useReduceMotion();
  const [done, setDone] = useState(() => Platform.OS === "web" || IS_TEST);
  const strokeDash = useSharedValue(210);
  const sparkScale = useSharedValue(0.2);
  const sparkY = useSharedValue(-14);
  const glowScale = useSharedValue(0.6);
  const glowOpacity = useSharedValue(0);
  const curtainOpacity = useSharedValue(1);
  const curtainScale = useSharedValue(1);

  useEffect(() => {
    if (done) return;
    if (reduce) {
      if (ready) setDone(true);
      return;
    }
    strokeDash.value = withTiming(0, { duration: 240, easing: Easing.out(Easing.cubic) });
    sparkY.value = withDelay(110, withSpring(0, SPRINGS.snappy));
    sparkScale.value = withDelay(110, withSpring(1, SPRINGS.snappy));
    glowOpacity.value = withDelay(120, withSequence(withTiming(0.65, { duration: 160 }), withTiming(0.25, { duration: 220 })));
    glowScale.value = withDelay(120, withSpring(1.15, SPRINGS.gentle));
  }, [done, reduce, ready, strokeDash, sparkY, sparkScale, glowOpacity, glowScale]);

  useEffect(() => {
    if (done || !ready || reduce) return;
    const timer = setTimeout(() => {
      curtainScale.value = withTiming(1.04, { duration: 200, easing: Easing.out(Easing.quad) });
      curtainOpacity.value = withTiming(0, { duration: 200, easing: Easing.out(Easing.quad) }, (finished) => {
        if (finished) runOnJS(setDone)(true);
      });
    }, 340);
    return () => clearTimeout(timer);
  }, [done, ready, reduce, curtainScale, curtainOpacity]);

  const mProps = useAnimatedProps(() => ({ strokeDashoffset: strokeDash.value }));
  const sparkStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: sparkY.value }, { scale: sparkScale.value }],
  }));
  const glowStyle = useAnimatedStyle(() => ({
    opacity: glowOpacity.value,
    transform: [{ scale: glowScale.value }],
  }));
  const wrapStyle = useAnimatedStyle(() => ({
    opacity: curtainOpacity.value,
    transform: [{ scale: curtainScale.value }],
  }));

  if (done) return null;

  return (
    <Animated.View pointerEvents={ready ? "none" : "auto"} testID="launch-curtain"
      style={[StyleSheet.absoluteFill, s.curtain, { backgroundColor: colors.bg }, wrapStyle]}>
      <Animated.View style={[s.curtainGlow, glowStyle]} pointerEvents="none">
        <Svg width={220} height={220} viewBox="0 0 220 220">
          <Defs>
            <RadialGradient id="mGlow" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor={colors.brand} stopOpacity={0.35} />
              <Stop offset="65%" stopColor={colors.spark} stopOpacity={0.12} />
              <Stop offset="100%" stopColor={colors.brand} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx={110} cy={110} r={105} fill="url(#mGlow)" />
        </Svg>
      </Animated.View>
      <View style={s.curtainMark}>
        <Svg width={72} height={72} viewBox="0 0 100 100">
          <AnimatedPolyline
            points="20,79 20,39 50,67 80,39 80,79"
            fill="none"
            stroke={colors.fg}
            strokeWidth={14}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={210}
            animatedProps={mProps}
          />
        </Svg>
        <Animated.View style={[s.curtainSparkWrap, sparkStyle]}>
          <Svg width={72} height={72} viewBox="0 0 100 100">
            <Circle cx={50} cy={20} r={7.5} fill={colors.spark} />
          </Svg>
        </Animated.View>
      </View>
    </Animated.View>
  );
}

/**
 * Tactile spring-compressed pressable running on the UI thread via Reanimated 4.
 * Replaces static opacity-blink press feedback across buttons, tiles, and cards.
 */
export function SpringPressable({
  children, style, scaleTo = 0.97, haptic = "none", onPressIn, onPressOut, onPress, disabled, ...rest
}: PressableProps & {
  children: ReactNode | ((state: { pressed: boolean }) => ReactNode);
  scaleTo?: number;
  haptic?: "none" | "tick";
}) {
  const reduce = useReduceMotion();
  const scale = useSharedValue(1);
  const [pressed, setPressed] = useState(false);
  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  const resolvedStyle = typeof style === "function" ? style({ pressed }) : style;
  const resolvedChildren = typeof children === "function" ? children({ pressed }) : children;

  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={(e) => {
        setPressed(true);
        if (!reduce && !disabled && !IS_TEST) scale.set(withSpring(scaleTo, SPRINGS.snappy));
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        setPressed(false);
        if (!reduce && !IS_TEST) scale.set(withSpring(1, SPRINGS.snappy));
        onPressOut?.(e);
      }}
      onPress={(e) => {
        if (haptic === "tick") tick();
        onPress?.(e);
      }}
      style={[resolvedStyle, animStyle]}
    >
      {resolvedChildren}
    </AnimatedPressable>
  );
}

/** Subtle staggered upward glide entrance (`opacity: 0 -> 1`, `translateY: 10 -> 0`). */
export function MotionEntrance({
  children, index = 0, delay, offset = 10, style,
}: {
  children: ReactNode; index?: number; delay?: number; offset?: number; style?: StyleProp<ViewStyle>;
}) {
  const reduce = useReduceMotion();
  const skip = reduce || IS_TEST;
  const opacity = useSharedValue(skip ? 1 : 0);
  const translateY = useSharedValue(skip ? 0 : offset);
  const ms = delay ?? staggerDelay(index);

  useEffect(() => {
    if (skip) {
      opacity.value = 1;
      translateY.value = 0;
      return;
    }
    opacity.value = withDelay(ms, withTiming(1, { duration: 220, easing: Easing.out(Easing.quad) }));
    translateY.value = withDelay(ms, withSpring(0, SPRINGS.gentle));
  }, [skip, ms, opacity, translateY]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: translateY.value }],
  }));

  return <Animated.View style={[style, animStyle]}>{children}</Animated.View>;
}

const FRAME_ACCENT: Record<string, string> = {
  brand: colors.brand,
  blue: colors.brand,
  ok: colors.ok,
  green: colors.ok,
  warn: colors.warn,
  orange: colors.warn,
  yellow: colors.warn,
  bad: colors.bad,
  red: colors.bad,
  purple: scheme === "dark" ? "#A78BFA" : "#6D28D9",
  indigo: scheme === "dark" ? "#818CF8" : "#4338CA",
  teal: scheme === "dark" ? "#2DD4BF" : "#0F766E",
  pink: scheme === "dark" ? "#F472B6" : "#BE185D",
  gray: colors.muted,
  neutral: colors.muted,
};

/**
 * Architectural tonal glass icon container replacing loud solid-color candy squircles.
 * Renders crisp monochrome or subtly accented glyphs inside a machined rounded frame.
 */
export function IconFrame({
  icon, tone = "neutral", size = 32, iconSize, filled = false, testID, style,
}: {
  icon: IconName;
  tone?: string;
  size?: number;
  iconSize?: number;
  filled?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const tintColor = FRAME_ACCENT[tone] ?? colors.muted;
  const isNeutral = tone === "neutral" || tone === "gray";
  const bg = isNeutral ? colors.neutralSoft : withAlpha(tintColor, scheme === "dark" ? 0.14 : 0.10);
  const border = isNeutral ? colors.line : withAlpha(tintColor, scheme === "dark" ? 0.24 : 0.18);
  const glyphSize = iconSize ?? Math.round(size * 0.52);

  return (
    <View testID={testID} style={[s.iconFrame, { width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: bg, borderColor: border }, style]}>
      <PlatformIcon name={icon} size={glyphSize} color={isNeutral ? colors.fg : tintColor} filled={filled} />
    </View>
  );
}

/**
 * True UI-thread scroll offset tracker for collapsing headers and morphing floating buttons.
 */
export function useAnimatedScrollHeader() {
  const scrollY = useSharedValue(0);
  const [collapsed, setCollapsed] = useState(false);

  const onScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      scrollY.value = e.contentOffset.y;
    },
  });

  const onScrollJS = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y;
    scrollY.value = y;
    const next = y > COLLAPSE_AT;
    if (next !== collapsed) setCollapsed(next);
  };

  return {
    scrollY,
    collapsed,
    scrollProps: Platform.OS === "web" || IS_TEST
      ? { onScroll: onScrollJS, scrollEventThrottle: 16 as const }
      : { onScroll, scrollEventThrottle: 16 as const },
  };
}

/**
 * Smooth scroll-linked collapsible header: large title lifts & fades while compact glass title glides in.
 * Preserves boolean `collapsed` prop support for tests alongside live `scrollY` UI-thread interpolation.
 */
export function AnimatedHeader({
  title, subtitle, right, top = 0, collapsed = false, scrollY, left,
}: {
  title: string;
  subtitle?: string | null;
  right?: ReactNode;
  left?: ReactNode;
  top?: number;
  collapsed?: boolean;
  scrollY?: SharedValue<number>;
}) {
  const largeStyle = useAnimatedStyle(() => {
    if (!scrollY) return { opacity: collapsed ? 0 : 1, transform: [{ translateY: collapsed ? -8 : 0 }] };
    return {
      opacity: interpolate(scrollY.value, [0, COLLAPSE_AT * 0.75], [1, 0], Extrapolation.CLAMP),
      transform: [{ translateY: interpolate(scrollY.value, [0, COLLAPSE_AT], [0, -10], Extrapolation.CLAMP) }],
    };
  });

  const compactStyle = useAnimatedStyle(() => {
    if (!scrollY) return { opacity: collapsed ? 1 : 0, transform: [{ translateY: collapsed ? 0 : 6 }] };
    return {
      opacity: interpolate(scrollY.value, [COLLAPSE_AT * 0.45, COLLAPSE_AT], [0, 1], Extrapolation.CLAMP),
      transform: [{ translateY: interpolate(scrollY.value, [COLLAPSE_AT * 0.45, COLLAPSE_AT], [6, 0], Extrapolation.CLAMP) }],
    };
  });

  const chromeStyle = useAnimatedStyle(() => {
    if (!scrollY) return { opacity: collapsed ? 1 : 0 };
    return {
      opacity: interpolate(scrollY.value, [COLLAPSE_AT * 0.35, COLLAPSE_AT], [0, 1], Extrapolation.CLAMP),
    };
  });

  if (collapsed && !scrollY) {
    return (
      <View testID="large-title-collapsed" style={{
        paddingTop: top, paddingLeft: space.lg, paddingRight: space.sm, minHeight: top + 50,
        flexDirection: "row", alignItems: "center", gap: space.sm,
        backgroundColor: hasBarBlur() ? withAlpha(colors.surface, 0.72) : colors.surface,
        borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth,
      }}>
        <BarBlur />
        {left}
        <Text style={[font.headline, { flex: 1 }]} accessibilityRole="header" numberOfLines={1}>{title}</Text>
        {right ? <View style={{ flexDirection: "row", alignItems: "center" }}>{right}</View> : null}
      </View>
    );
  }

  return (
    <View style={{ backgroundColor: colors.bg }}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {
        backgroundColor: hasBarBlur() ? withAlpha(colors.surface, 0.72) : colors.surface,
        borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth,
      }, chromeStyle]}>
        <BarBlur />
      </Animated.View>
      <View style={{ paddingTop: top + space.sm, paddingHorizontal: space.lg, paddingBottom: space.sm, flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: top + 54 }}>
        {left}
        <View style={{ flex: 1, justifyContent: "center" }}>
          <Animated.View style={largeStyle}>
            <Text style={font.largeTitle} accessibilityRole="header" numberOfLines={1}>{title}</Text>
            {subtitle ? <Text style={[font.tiny, { marginTop: 1 }]} numberOfLines={1}>{subtitle}</Text> : null}
          </Animated.View>
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { justifyContent: "center" }, compactStyle]}>
            <Text style={font.headline} numberOfLines={1}>{title}</Text>
          </Animated.View>
        </View>
        {right ? <View style={{ flexDirection: "row", alignItems: "center" }}>{right}</View> : null}
      </View>
    </View>
  );
}

/**
 * Smooth segmented control with a sliding UI-thread spring thumb tracking the active choice.
 */
export function AnimatedSegmented<T extends string>({
  value, options, onChange, label,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  const reduce = useReduceMotion();
  const [width, setWidth] = useState(0);
  const idx = Math.max(0, options.findIndex((o) => o.id === value));
  const segW = width > 8 && options.length > 0 ? (width - 8) / options.length : 0;
  const tx = useSharedValue(idx * segW);

  useEffect(() => {
    if (!segW) return;
    if (reduce || IS_TEST) tx.value = idx * segW;
    else tx.value = withSpring(idx * segW, SPRINGS.snappy);
  }, [idx, segW, reduce, tx]);

  const thumbStyle = useAnimatedStyle(() => ({
    width: segW,
    transform: [{ translateX: tx.value }],
  }));

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (Math.abs(w - width) > 1) setWidth(w);
      }}
      style={s.segmented}
    >
      {segW > 0 ? <Animated.View pointerEvents="none" style={[s.segmentThumb, thumbStyle]} /> : null}
      {options.map((o) => {
        const on = o.id === value;
        return (
          <Pressable
            key={o.id}
            onPress={() => { tick(); onChange(o.id); }}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
            hitSlop={4}
            style={s.segment}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
              maxFontSizeMultiplier={1.2}
              style={{ color: on ? colors.fg : colors.muted, fontWeight: on ? "600" : "500", fontSize: 13 }}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Directional metallic shimmer placeholder block running on UI thread. Still under Reduce Motion.
 */
export function ShimmerSkeleton({
  width, height = 14, radius: r = 6, style,
}: {
  width?: number | `${number}%`; height?: number; radius?: number; style?: StyleProp<ViewStyle>;
}) {
  const reduce = useReduceMotion();
  const x = useSharedValue(-120);

  useEffect(() => {
    if (reduce || IS_TEST || Platform.OS === "web") return;
    x.value = withRepeat(withTiming(260, { duration: 1100, easing: Easing.inOut(Easing.quad) }), -1, false);
  }, [reduce, x]);

  const sheenStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
  }));

  return (
    <View style={[{ width: width ?? "100%", height, borderRadius: r, backgroundColor: colors.elevated, overflow: "hidden" }, style]}>
      {!reduce && !IS_TEST ? (
        <Animated.View pointerEvents="none" style={[s.shimmerBand, sheenStyle, { backgroundColor: scheme === "dark" ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.65)" }]} />
      ) : null}
    </View>
  );
}

/**
 * Physics bottom sheet built with Gesture Handler 3 pan-to-dismiss + Reanimated 4 springs + frosted backdrop.
 */
export function MotionSheet({
  visible, onClose, title, subtitle, testID, children, footer, maxHeight = "85%",
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  testID?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxHeight?: `${number}%` | number;
}) {
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const [mounted, setMounted] = useState(visible);
  const translateY = useSharedValue(visible ? 0 : 480);
  const backdrop = useSharedValue(visible ? 1 : 0);

  useEffect(() => {
    if (reduce || IS_TEST) {
      translateY.value = visible ? 0 : 480;
      backdrop.value = visible ? 1 : 0;
      if (!visible && mounted) setMounted(false);
      return;
    }
    if (visible) {
      setMounted(true);
      translateY.value = 480;
      backdrop.value = withTiming(1, { duration: 220, easing: Easing.out(Easing.quad) });
      translateY.value = withSpring(0, SPRINGS.smooth);
    } else if (mounted) {
      backdrop.value = withTiming(0, { duration: 180 });
      translateY.value = withTiming(520, { duration: 200, easing: Easing.in(Easing.cubic) }, (finished) => {
        if (finished) runOnJS(setMounted)(false);
      });
    }
  }, [visible, mounted, reduce, translateY, backdrop]);

  const pan = useMemo(() => Gesture.Pan()
    .activeOffsetY([6, 999])
    .onUpdate((e) => {
      if (e.translationY < 0) {
        translateY.set(e.translationY * 0.22); // rubber resistance above detent
      } else {
        translateY.set(e.translationY);
        backdrop.set(interpolate(e.translationY, [0, 320], [1, 0.2], Extrapolation.CLAMP));
      }
    })
    .onEnd((e) => {
      if (e.translationY > 95 || e.velocityY > 750) {
        backdrop.set(withTiming(0, { duration: 160 }));
        translateY.set(withTiming(520, { duration: 180 }, (finished) => {
          if (finished) runOnJS(onClose)();
        }));
      } else {
        backdrop.set(withTiming(1, { duration: 160 }));
        translateY.set(withSpring(0, SPRINGS.snappy));
      }
    }), [backdrop, onClose, translateY]);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdrop.value,
  }));
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  if ((reduce || IS_TEST) && !visible) return null;
  if (!mounted && !visible) return null;
  const B = Platform.OS === "ios" ? nativeBlur() : null;

  return (
    <Modal visible={mounted || visible} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <ModalGestureRoot>
        <View style={{ flex: 1, justifyContent: "flex-end" }}>
          <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
            {B ? (
              <B.BlurView intensity={22} tint={scheme === "dark" ? "dark" : "light"} style={StyleSheet.absoluteFill} />
            ) : null}
            <Pressable
              style={[StyleSheet.absoluteFill, { backgroundColor: scheme === "dark" ? "rgba(0,0,0,0.58)" : "rgba(15,23,42,0.34)" }]}
              onPress={onClose}
              accessibilityLabel="Close"
              accessibilityRole="button"
            />
          </Animated.View>

          <GestureDetector gesture={pan}>
            <Animated.View
              testID={testID}
              accessibilityViewIsModal
              style={[s.sheet, { maxHeight, paddingBottom: Math.max(insets.bottom, space.md) + space.xs }, sheetStyle]}
            >
              <View style={s.sheetHandleWrap}>
                <View style={s.sheetHandle} />
              </View>
              {title || subtitle ? (
                <View style={s.sheetHead}>
                  {title ? <Text style={[font.heading, { fontSize: 18 }]} accessibilityRole="header" numberOfLines={2}>{title}</Text> : null}
                  {subtitle ? <Text style={[font.tiny, { color: colors.muted }]} numberOfLines={2}>{subtitle}</Text> : null}
                </View>
              ) : null}
              {children}
              {footer}
            </Animated.View>
          </GestureDetector>
        </View>
      </ModalGestureRoot>
    </Modal>
  );
}

/**
 * Interactive circular task checkbox with stroke draw-in, spring bounce, and subtle concentric pulse.
 */
export function AnimatedCheck({
  checked, color = colors.brand, onPress, testID, accessibilityLabel,
}: {
  checked: boolean;
  color?: string;
  onPress: () => void;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const reduce = useReduceMotion();
  const scale = useSharedValue(1);
  const ringScale = useSharedValue(1);
  const ringOpacity = useSharedValue(0);
  const dash = useSharedValue(checked ? 0 : 22);

  useEffect(() => {
    if (reduce || IS_TEST) {
      dash.value = checked ? 0 : 22;
      return;
    }
    if (checked) {
      dash.value = withTiming(0, { duration: 180, easing: Easing.out(Easing.cubic) });
      scale.value = withSequence(withSpring(0.84, SPRINGS.snappy), withSpring(1.08, SPRINGS.snappy), withSpring(1, SPRINGS.snappy));
      ringOpacity.value = withSequence(withTiming(0.55, { duration: 60 }), withTiming(0, { duration: 280 }));
      ringScale.value = withSequence(withTiming(0.9, { duration: 0 }), withTiming(1.65, { duration: 340, easing: Easing.out(Easing.cubic) }));
    } else {
      dash.value = 22;
      scale.value = withSpring(1, SPRINGS.snappy);
    }
  }, [checked, reduce, dash, scale, ringOpacity, ringScale]);

  const boxStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const ringStyle = useAnimatedStyle(() => ({
    opacity: ringOpacity.value,
    transform: [{ scale: ringScale.value }],
  }));
  const pathProps = useAnimatedProps(() => ({ strokeDashoffset: dash.value }));

  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={accessibilityLabel}
      style={s.checkTouch}
    >
      <Animated.View style={[s.checkWrap, boxStyle]}>
        <Animated.View pointerEvents="none" style={[s.checkRing, { borderColor: colors.ok }, ringStyle]} />
        <View style={[
          s.checkCircle,
          checked ? { backgroundColor: colors.ok, borderColor: colors.ok } : { backgroundColor: "transparent", borderColor: color },
        ]}>
          {checked ? (
            <Svg width={13} height={13} viewBox="0 0 16 16">
              <AnimatedPath
                d="M3.2 8.4 L6.6 11.8 L12.8 4.4"
                fill="none"
                stroke="#FFFFFF"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={22}
                animatedProps={pathProps}
              />
            </Svg>
          ) : null}
        </View>
      </Animated.View>
    </Pressable>
  );
}

/**
 * Floating action button that smoothly morphs from full pill (`+ Compose`) into a compact
 * circle when scrolling down, then expands back at top of list.
 */
export function ScrollMorphFab({
  icon, label, onPress, scrollY, visible = true, bottom = space.lg, testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  scrollY?: SharedValue<number>;
  visible?: boolean;
  bottom?: number;
  testID?: string;
}) {
  const [compact, setCompact] = useState(false);
  const progress = useSharedValue(1);
  const reduce = useReduceMotion();

  useAnimatedReaction(
    () => (scrollY ? scrollY.value > 56 : false),
    (next, prev) => {
      if (next !== prev) runOnJS(setCompact)(next);
    },
    [scrollY],
  );

  useEffect(() => {
    const target = compact ? 0 : 1;
    if (reduce || IS_TEST) {
      progress.value = target;
      return;
    }
    progress.value = withSpring(target, SPRINGS.snappy);
  }, [compact, reduce, progress]);

  const shellAnim = useAnimatedStyle(() => ({
    paddingHorizontal: 15 + 5 * progress.value,
  }));

  const labelAnim = useAnimatedStyle(() => ({
    maxWidth: Math.round(140 * progress.value),
    marginLeft: Math.round(space.sm * progress.value),
    opacity: progress.value,
  }));

  if (!visible) return null;

  return (
    <View style={{ position: "absolute", right: space.lg, bottom }}>
      <SpringPressable
        onPress={onPress}
        haptic="tick"
        scaleTo={0.94}
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        <Animated.View style={[s.fab, IS_TEST && (compact ? s.fabCompact : s.fabWide), !IS_TEST && shellAnim]}>
          <PlatformIcon name={icon} size={20} color="#FFFFFF" />
          <Animated.View style={[{ overflow: "hidden" }, !IS_TEST && labelAnim]}>
            {(!IS_TEST || !compact) ? <Text style={s.fabLabel} numberOfLines={1}>{label}</Text> : null}
          </Animated.View>
        </Animated.View>
      </SpringPressable>
    </View>
  );
}

/** Three harmonic oscillating dots for Workspace AI & live chat typing states. */
export function TypingWave({ color = colors.brand }: { color?: string }) {
  const reduce = useReduceMotion();
  const d0 = useSharedValue(0);
  const d1 = useSharedValue(0);
  const d2 = useSharedValue(0);

  useEffect(() => {
    if (reduce || IS_TEST) return;
    const wave = (delay: number) =>
      withDelay(delay, withRepeat(withSequence(withTiming(-4, { duration: 280 }), withTiming(0, { duration: 280 })), -1, false));
    d0.value = wave(0);
    d1.value = wave(120);
    d2.value = wave(240);
  }, [reduce, d0, d1, d2]);

  const s0 = useAnimatedStyle(() => ({ transform: [{ translateY: d0.value }] }));
  const s1 = useAnimatedStyle(() => ({ transform: [{ translateY: d1.value }] }));
  const s2 = useAnimatedStyle(() => ({ transform: [{ translateY: d2.value }] }));

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4 }} testID="typing-wave">
      {[s0, s1, s2].map((st, i) => (
        <Animated.View key={i} style={[{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }, st]} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  curtain: { alignItems: "center", justifyContent: "center", zIndex: 999 },
  curtainGlow: { position: "absolute", width: 220, height: 220, alignItems: "center", justifyContent: "center" },
  curtainMark: { width: 72, height: 72, alignItems: "center", justifyContent: "center" },
  curtainSparkWrap: { position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" },
  iconFrame: { borderWidth: 1, alignItems: "center", justifyContent: "center" },
  segmented: {
    flexDirection: "row",
    gap: 4,
    padding: 4,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.elevated,
    position: "relative",
  },
  segmentThumb: {
    position: "absolute",
    top: 4,
    bottom: 4,
    left: 4,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.specular,
    ...shadow,
  },
  segment: { flex: 1, minHeight: TOUCH - 6, paddingHorizontal: 8, borderRadius: radius.sm, alignItems: "center", justifyContent: "center", zIndex: 1 },
  shimmerBand: { position: "absolute", top: 0, bottom: 0, width: 110, transform: [{ skewX: "-18deg" }] },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderTopWidth: 1,
    borderColor: colors.specular,
    overflow: "hidden",
    ...shadow,
  },
  sheetHandleWrap: { alignItems: "center", paddingTop: space.sm, paddingBottom: 2 },
  sheetHandle: { width: 38, height: 4, borderRadius: 2, backgroundColor: colors.lineStrong },
  sheetHead: { paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: space.sm, gap: 2 },
  checkTouch: { minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center" },
  checkWrap: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  checkRing: { position: "absolute", width: 22, height: 22, borderRadius: 11, borderWidth: 2 },
  checkCircle: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.75, alignItems: "center", justifyContent: "center" },
  fab: {
    backgroundColor: colors.brandFill,
    borderWidth: 1,
    borderColor: scheme === "dark" ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.3)",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 52,
    height: 52,
    borderRadius: 26,
    shadowColor: "#000",
    shadowOpacity: 0.24,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  fabWide: { paddingHorizontal: 20, gap: space.sm },
  fabCompact: { width: 52, paddingHorizontal: 0 },
  fabLabel: { color: "#FFFFFF", fontSize: 15, fontWeight: "700", letterSpacing: -0.1 },
});
