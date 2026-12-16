import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Animated, Easing, Modal, PanResponder, Platform, Pressable, StyleSheet, Text, View,
  type NativeScrollEvent, type NativeSyntheticEvent, type PressableProps, type StyleProp, type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { Icon as PlatformIcon } from "./Icon";
import type { IconName } from "./icons";
import { COLLAPSE_AT, withAlpha } from "./chrome";
import { LaunchCurtain } from "./launch-curtain";
import { SPRINGS, staggerDelay, useReduceMotion } from "@/lib/motion";
import { tick } from "@/lib/haptics";
import { colors, font, radius, scheme, shadow, space, TOUCH } from "@/theme";

export { LaunchCurtain };

const IS_TEST = process.env.NODE_ENV === "test";

/**
 * Tactile pressable with crisp scale compression and optional haptics.
 * Uses standard Pressable directly to avoid Fabric responder/view-tag collisions on iOS while
 * keeping identical flex and layout geometry.
 */
export function SpringPressable({
  children, style, scaleTo = 0.97, haptic = "none", onPressIn, onPressOut, onPress, disabled, ...rest
}: PressableProps & {
  children: ReactNode | ((state: { pressed: boolean }) => ReactNode);
  scaleTo?: number;
  haptic?: "none" | "tick";
}) {
  const reduce = useReduceMotion();

  return (
    <Pressable
      {...rest}
      disabled={disabled}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      onPress={(e) => {
        if (haptic === "tick") tick();
        onPress?.(e);
      }}
      style={({ pressed }) => [
        typeof style === "function" ? style({ pressed }) : style,
        !reduce && !disabled && !IS_TEST && pressed ? { transform: [{ scale: scaleTo }] } : undefined,
      ]}
    >
      {children}
    </Pressable>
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
  const [opacity] = useState(() => new Animated.Value(skip ? 1 : 0));
  const [translateY] = useState(() => new Animated.Value(skip ? 0 : offset));
  const ms = delay ?? staggerDelay(index);

  useEffect(() => {
    if (skip) {
      opacity.setValue(1);
      translateY.setValue(0);
      return;
    }
    const anim = Animated.parallel([
      Animated.sequence([
        Animated.delay(ms),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 220,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
      Animated.sequence([
        Animated.delay(ms),
        Animated.spring(translateY, {
          toValue: 0,
          ...SPRINGS.gentle,
          useNativeDriver: true,
        }),
      ]),
    ]);
    anim.start();
    return () => {
      anim.stop();
    };
  }, [skip, ms, opacity, translateY]);

  return <Animated.View style={[style, { opacity, transform: [{ translateY }] }]}>{children}</Animated.View>;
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
 * Native-driver scroll offset tracker for collapsing headers and morphing floating buttons.
 */
export function useAnimatedScrollHeader() {
  const [scrollY] = useState(() => new Animated.Value(0));
  const [collapsed, setCollapsed] = useState(false);

  const onScrollJS = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y;
    scrollY.setValue(y);
    const next = y > COLLAPSE_AT;
    if (next !== collapsed) setCollapsed(next);
  };

  const nativeScroll = useMemo(
    () =>
      Animated.event(
        [{ nativeEvent: { contentOffset: { y: scrollY } } }],
        { useNativeDriver: true },
      ),
    [scrollY],
  );

  return {
    scrollY,
    collapsed,
    jsScrollProps: { onScroll: onScrollJS, scrollEventThrottle: 16 as const },
    scrollProps: Platform.OS === "web" || IS_TEST
      ? { onScroll: onScrollJS, scrollEventThrottle: 16 as const }
      : { onScroll: nativeScroll, scrollEventThrottle: 16 as const },
  };
}

/**
 * Smooth scroll-linked collapsible header: large title lifts and fades while compact glass title glides in.
 * Preserves boolean `collapsed` prop support for tests alongside live `scrollY` native-driver interpolation.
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
  scrollY?: Animated.Value;
}) {
  const largeStyle = useMemo(() => {
    if (!scrollY) return { opacity: collapsed ? 0 : 1, transform: [{ translateY: collapsed ? -8 : 0 }] };
    return {
      opacity: scrollY.interpolate({ inputRange: [0, COLLAPSE_AT * 0.75], outputRange: [1, 0], extrapolate: "clamp" }),
      transform: [{ translateY: scrollY.interpolate({ inputRange: [0, COLLAPSE_AT], outputRange: [0, -10], extrapolate: "clamp" }) }],
    };
  }, [scrollY, collapsed]);

  const compactStyle = useMemo(() => {
    if (!scrollY) return { opacity: collapsed ? 1 : 0, transform: [{ translateY: collapsed ? 0 : 6 }] };
    return {
      opacity: scrollY.interpolate({ inputRange: [COLLAPSE_AT * 0.45, COLLAPSE_AT], outputRange: [0, 1], extrapolate: "clamp" }),
      transform: [{ translateY: scrollY.interpolate({ inputRange: [COLLAPSE_AT * 0.45, COLLAPSE_AT], outputRange: [6, 0], extrapolate: "clamp" }) }],
    };
  }, [scrollY, collapsed]);

  const chromeStyle = useMemo(() => {
    if (!scrollY) return { opacity: collapsed ? 1 : 0 };
    return {
      opacity: scrollY.interpolate({ inputRange: [COLLAPSE_AT * 0.35, COLLAPSE_AT], outputRange: [0, 1], extrapolate: "clamp" }),
    };
  }, [scrollY, collapsed]);

  const glassBg = withAlpha(colors.surface, scheme === "dark" ? 0.90 : 0.93);

  if (collapsed && !scrollY) {
    return (
      <View testID="large-title-collapsed" style={{
        paddingTop: top, paddingLeft: space.lg, paddingRight: space.sm, minHeight: top + 50,
        flexDirection: "row", alignItems: "center", gap: space.sm,
        backgroundColor: glassBg,
        borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth,
      }}>
        {left}
        <Text style={[font.headline, { flex: 1 }]} accessibilityRole="header" numberOfLines={1}>{title}</Text>
        {right ? <View style={{ flexDirection: "row", alignItems: "center" }}>{right}</View> : null}
      </View>
    );
  }

  return (
    <View style={{ backgroundColor: colors.bg }}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {
        backgroundColor: glassBg,
        borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth,
      }, chromeStyle]} />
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
 * Smooth segmented control with a sliding native-driver spring thumb tracking the active choice.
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
  const [tx] = useState(() => new Animated.Value(idx * segW));

  useEffect(() => {
    if (!segW) return;
    if (reduce || IS_TEST) {
      tx.setValue(idx * segW);
      return;
    }
    const anim = Animated.spring(tx, { toValue: idx * segW, ...SPRINGS.snappy, useNativeDriver: true });
    anim.start();
    return () => {
      anim.stop();
    };
  }, [idx, segW, reduce, tx]);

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
      {segW > 0 ? (
        <Animated.View pointerEvents="none" style={[s.segmentThumb, { width: segW, transform: [{ translateX: tx }] }]} />
      ) : null}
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
 * Directional metallic shimmer placeholder block running on core RN Animated. Still under Reduce Motion.
 */
export function ShimmerSkeleton({
  width, height = 14, radius: r = 6, style,
}: {
  width?: number | `${number}%`; height?: number; radius?: number; style?: StyleProp<ViewStyle>;
}) {
  const reduce = useReduceMotion();
  const [x] = useState(() => new Animated.Value(-120));

  useEffect(() => {
    if (reduce || IS_TEST || Platform.OS === "web") return;
    x.setValue(-120);
    const anim = Animated.loop(
      Animated.timing(x, {
        toValue: 260,
        duration: 1100,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    );
    anim.start();
    return () => {
      anim.stop();
    };
  }, [reduce, x]);

  return (
    <View style={[{ width: width ?? "100%", height, borderRadius: r, backgroundColor: colors.elevated, overflow: "hidden" }, style]}>
      {!reduce && !IS_TEST ? (
        <Animated.View
          pointerEvents="none"
          style={[
            s.shimmerBand,
            {
              transform: [{ translateX: x }, { skewX: "-18deg" }],
              backgroundColor: scheme === "dark" ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.65)",
            },
          ]}
        />
      ) : null}
    </View>
  );
}

/**
 * Physics bottom sheet built with core RN PanResponder pan-to-dismiss + native-driver springs.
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
  const [translateY] = useState(() => new Animated.Value(visible ? 0 : 480));
  const [backdrop] = useState(() => new Animated.Value(visible ? 1 : 0));

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (reduce || IS_TEST) {
      translateY.setValue(visible ? 0 : 480);
      backdrop.setValue(visible ? 1 : 0);
      if (!visible && mounted) setMounted(false);
      return;
    }
    let anim: Animated.CompositeAnimation | null = null;
    if (visible) {
      setMounted(true);
      translateY.setValue(480);
      backdrop.setValue(0);
      anim = Animated.parallel([
        Animated.timing(backdrop, { toValue: 1, duration: 220, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.spring(translateY, { toValue: 0, ...SPRINGS.smooth, useNativeDriver: true }),
      ]);
      anim.start();
    } else if (mounted) {
      anim = Animated.parallel([
        Animated.timing(backdrop, { toValue: 0, duration: 180, useNativeDriver: true }),
        Animated.timing(translateY, { toValue: 520, duration: 200, easing: Easing.in(Easing.cubic), useNativeDriver: true }),
      ]);
      anim.start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
    return () => {
      anim?.stop();
    };
  }, [visible, mounted, reduce, translateY, backdrop]);

  const [panResponder] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_e, g) => {
        if (g.dy < 0) {
          translateY.setValue(g.dy * 0.22);
        } else {
          translateY.setValue(g.dy);
          backdrop.setValue(Math.max(0.2, 1 - (g.dy / 320) * 0.8));
        }
      },
      onPanResponderRelease: (_e, g) => {
        if (g.dy > 95 || g.vy > 0.75) {
          Animated.parallel([
            Animated.timing(backdrop, { toValue: 0, duration: 160, useNativeDriver: true }),
            Animated.timing(translateY, { toValue: 520, duration: 180, useNativeDriver: true }),
          ]).start(({ finished }) => {
            if (finished) onCloseRef.current();
          });
        } else {
          Animated.parallel([
            Animated.timing(backdrop, { toValue: 1, duration: 160, useNativeDriver: true }),
            Animated.spring(translateY, { toValue: 0, ...SPRINGS.snappy, useNativeDriver: true }),
          ]).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.parallel([
          Animated.timing(backdrop, { toValue: 1, duration: 160, useNativeDriver: true }),
          Animated.spring(translateY, { toValue: 0, ...SPRINGS.snappy, useNativeDriver: true }),
        ]).start();
      },
    }),
  );

  if ((reduce || IS_TEST) && !visible) return null;
  if (!mounted && !visible) return null;

  return (
    <Modal visible={mounted || visible} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: backdrop }]}>
          <Pressable
            style={[StyleSheet.absoluteFill, { backgroundColor: scheme === "dark" ? "rgba(0,0,0,0.62)" : "rgba(15,23,42,0.38)" }]}
            onPress={onClose}
            accessibilityLabel="Close"
            accessibilityRole="button"
          />
        </Animated.View>

        <Animated.View
          collapsable={false}
          testID={testID}
          accessibilityViewIsModal
          style={[s.sheet, { maxHeight, paddingBottom: Math.max(insets.bottom, space.md) + space.xs, transform: [{ translateY }] }]}
        >
          <View {...panResponder.panHandlers}>
            <View style={s.sheetHandleWrap}>
              <View style={s.sheetHandle} />
            </View>
            {title || subtitle ? (
              <View style={s.sheetHead}>
                {title ? <Text style={[font.heading, { fontSize: 18 }]} accessibilityRole="header" numberOfLines={2}>{title}</Text> : null}
                {subtitle ? <Text style={[font.tiny, { color: colors.muted }]} numberOfLines={2}>{subtitle}</Text> : null}
              </View>
            ) : null}
          </View>
          {children}
          {footer}
        </Animated.View>
      </View>
    </Modal>
  );
}

/**
 * Interactive circular task checkbox with spring bounce and subtle concentric pulse.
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
  const [scale] = useState(() => new Animated.Value(1));
  const [ringScale] = useState(() => new Animated.Value(1));
  const [ringOpacity] = useState(() => new Animated.Value(0));
  const [checkOpacity] = useState(() => new Animated.Value(checked ? 1 : 0));

  useEffect(() => {
    if (reduce || IS_TEST) {
      checkOpacity.setValue(checked ? 1 : 0);
      return;
    }
    let anim: Animated.CompositeAnimation;
    if (checked) {
      ringScale.setValue(0.9);
      anim = Animated.parallel([
        Animated.timing(checkOpacity, { toValue: 1, duration: 150, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
        Animated.sequence([
          Animated.spring(scale, { toValue: 0.84, ...SPRINGS.snappy, useNativeDriver: true }),
          Animated.spring(scale, { toValue: 1.08, ...SPRINGS.snappy, useNativeDriver: true }),
          Animated.spring(scale, { toValue: 1, ...SPRINGS.snappy, useNativeDriver: true }),
        ]),
        Animated.sequence([
          Animated.timing(ringOpacity, { toValue: 0.55, duration: 60, useNativeDriver: true }),
          Animated.timing(ringOpacity, { toValue: 0, duration: 280, useNativeDriver: true }),
        ]),
        Animated.timing(ringScale, { toValue: 1.65, duration: 340, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      ]);
    } else {
      checkOpacity.setValue(0);
      anim = Animated.spring(scale, { toValue: 1, ...SPRINGS.snappy, useNativeDriver: true });
    }
    anim.start();
    return () => {
      anim.stop();
    };
  }, [checked, reduce, checkOpacity, scale, ringOpacity, ringScale]);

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
      <Animated.View style={[s.checkWrap, { transform: [{ scale }] }]}>
        <Animated.View pointerEvents="none" style={[s.checkRing, { borderColor: colors.ok, opacity: ringOpacity, transform: [{ scale: ringScale }] }]} />
        <View style={[
          s.checkCircle,
          checked ? { backgroundColor: colors.ok, borderColor: colors.ok } : { backgroundColor: "transparent", borderColor: color },
        ]}>
          {checked ? (
            <Animated.View style={{ opacity: checkOpacity }}>
              <Svg width={13} height={13} viewBox="0 0 16 16">
                <Path
                  d="M3.2 8.4 L6.6 11.8 L12.8 4.4"
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </Animated.View>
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
  scrollY?: Animated.Value;
  visible?: boolean;
  bottom?: number;
  testID?: string;
}) {
  const [compact, setCompact] = useState(false);
  const [progress] = useState(() => new Animated.Value(1));
  const reduce = useReduceMotion();

  useEffect(() => {
    if (!scrollY) return;
    const id = scrollY.addListener(({ value }) => {
      const next = value > 56;
      setCompact((prev) => (prev === next ? prev : next));
    });
    return () => {
      scrollY.removeListener(id);
    };
  }, [scrollY]);

  useEffect(() => {
    const target = compact ? 0 : 1;
    if (reduce || IS_TEST) {
      progress.setValue(target);
      return;
    }
    const anim = Animated.spring(progress, { toValue: target, ...SPRINGS.snappy, useNativeDriver: false });
    anim.start();
    return () => {
      anim.stop();
    };
  }, [compact, reduce, progress]);

  const shellAnim = {
    paddingHorizontal: progress.interpolate({ inputRange: [0, 1], outputRange: [15, 20], extrapolate: "clamp" }),
  };

  const labelAnim = {
    maxWidth: progress.interpolate({ inputRange: [0, 1], outputRange: [0, 140], extrapolate: "clamp" }),
    marginLeft: progress.interpolate({ inputRange: [0, 1], outputRange: [0, space.sm], extrapolate: "clamp" }),
    opacity: progress,
  };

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

/** Three harmonic oscillating dots for Workspace AI and live chat typing states. */
export function TypingWave({ color = colors.brand }: { color?: string }) {
  const reduce = useReduceMotion();
  const [d0] = useState(() => new Animated.Value(0));
  const [d1] = useState(() => new Animated.Value(0));
  const [d2] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (reduce || IS_TEST) return;
    const makeWave = (v: Animated.Value, delay: number) =>
      Animated.sequence([
        Animated.delay(delay),
        Animated.loop(
          Animated.sequence([
            Animated.timing(v, { toValue: -4, duration: 280, useNativeDriver: true }),
            Animated.timing(v, { toValue: 0, duration: 280, useNativeDriver: true }),
          ]),
        ),
      ]);
    const anim = Animated.parallel([makeWave(d0, 0), makeWave(d1, 120), makeWave(d2, 240)]);
    anim.start();
    return () => {
      anim.stop();
    };
  }, [reduce, d0, d1, d2]);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 4 }} testID="typing-wave">
      {[d0, d1, d2].map((v, i) => (
        <Animated.View key={i} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, transform: [{ translateY: v }] }} />
      ))}
    </View>
  );
}

const s = StyleSheet.create({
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
  shimmerBand: { position: "absolute", top: 0, bottom: 0, width: 110 },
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
