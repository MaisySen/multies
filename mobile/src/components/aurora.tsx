import { useEffect, useId, type ReactNode } from "react";
import { Platform, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";
import { useReduceMotion } from "@/lib/motion";
import { aurora, colors, liquidSurface, radius as R, scheme, shadow } from "@/theme";

export type AuroraPreset = keyof typeof aurora;
const IS_TEST = process.env.NODE_ENV === "test";

/**
 * Top-bleed low-saturation SVG micro-aurora lighting layer so Liquid Glass headers and docks
 * have luminous ambient color to refract without murky black overlays.
 */
export function AmbientAurora({
  preset = "brandBlue",
  height = 220,
  testID,
}: {
  preset?: AuroraPreset;
  height?: number;
  testID?: string;
}) {
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "") || "aur";
  const stops = aurora[preset];
  const reduce = useReduceMotion();
  const skip = reduce || IS_TEST || Platform.OS === "web";
  const drift = useSharedValue(0);

  useEffect(() => {
    if (skip) return;
    drift.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 4800, easing: Easing.inOut(Easing.quad) }),
        withTiming(0, { duration: 4800, easing: Easing.inOut(Easing.quad) }),
      ),
      -1,
      false,
    );
  }, [skip, drift]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: 0.9 + 0.1 * drift.value,
    transform: [{ translateY: -4 * drift.value }],
  }));

  const glowOp = scheme === "dark" ? 0.24 : 0.11;
  const sideOp = scheme === "dark" ? 0.14 : 0.07;

  return (
    <Animated.View
      pointerEvents="none"
      testID={testID ?? `aurora-${preset}`}
      style={[st.auroraWrap, { height }, animStyle]}
    >
      <Svg width="100%" height={height} preserveAspectRatio="none" viewBox="0 0 400 220">
        <Defs>
          <RadialGradient id={`rg1_${safeId}`} cx="18%" cy="6%" r="72%">
            <Stop offset="0%" stopColor={stops[0]} stopOpacity={glowOp} />
            <Stop offset="55%" stopColor={stops[1]} stopOpacity={sideOp} />
            <Stop offset="100%" stopColor={colors.bg} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`rg2_${safeId}`} cx="84%" cy="18%" r="64%">
            <Stop offset="0%" stopColor={stops[2]} stopOpacity={glowOp * 0.88} />
            <Stop offset="52%" stopColor={stops[1]} stopOpacity={sideOp * 0.75} />
            <Stop offset="100%" stopColor={colors.bg} stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id={`fade_${safeId}`} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={colors.bg} stopOpacity={0} />
            <Stop offset="78%" stopColor={colors.bg} stopOpacity={0.6} />
            <Stop offset="100%" stopColor={colors.bg} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="400" height="220" fill={`url(#rg1_${safeId})`} />
        <Rect x="0" y="0" width="400" height="220" fill={`url(#rg2_${safeId})`} />
        <Rect x="0" y="0" width="400" height="220" fill={`url(#fade_${safeId})`} />
      </Svg>
    </Animated.View>
  );
}

/**
 * Single-layer machined glass / inset reading card with top-lit specular highlight and crisp hairline.
 * Never stacks translucent glass directly over glass.
 */
export function GlassSurface({
  radius = R.lg,
  tone = "inset",
  topLit = true,
  children,
  style,
  testID,
}: {
  radius?: number;
  tone?: "inset" | "well" | "emerald" | "brand";
  topLit?: boolean;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const bg =
    tone === "well" ? liquidSurface.insetWell
      : tone === "emerald" ? liquidSurface.emeraldGlass
      : tone === "brand" ? colors.brandSoft
      : liquidSurface.insetCard;

  const borderColor =
    tone === "emerald"
      ? scheme === "dark" ? "rgba(46, 219, 122, 0.34)" : "rgba(21, 127, 59, 0.28)"
      : tone === "brand"
        ? colors.brandLine
        : colors.line;

  return (
    <View
      testID={testID}
      style={[
        st.surface,
        {
          borderRadius: radius,
          backgroundColor: bg,
          borderColor,
          borderTopColor: topLit && tone === "inset" ? liquidSurface.topLitEdge : borderColor,
        },
        tone === "inset" && shadow,
        style,
      ]}
    >
      {children}
    </View>
  );
}

/**
 * Luminous Liquid Glass semantic micro-capsule (matches spec components.md sec. 3).
 */
export function LuminousBadge({
  label,
  tone = "emerald",
  dot = true,
  testID,
}: {
  label: string;
  tone?: "emerald" | "brand" | "amber" | "neutral";
  dot?: boolean;
  testID?: string;
}) {
  const bg =
    tone === "emerald" ? liquidSurface.emeraldGlass
      : tone === "brand" ? colors.brandSoft
      : tone === "amber" ? colors.warnSoft
      : liquidSurface.statusPill;

  const border =
    tone === "emerald" ? (scheme === "dark" ? "rgba(46,219,122,0.42)" : "rgba(21,127,59,0.28)")
      : tone === "brand" ? colors.brandLine
      : tone === "amber" ? "rgba(255,179,64,0.36)"
      : colors.line;

  const dotColor =
    tone === "emerald" ? liquidSurface.emeraldSolid
      : tone === "brand" ? colors.brand
      : tone === "amber" ? colors.warn
      : colors.subtle;

  const ink =
    tone === "emerald" ? liquidSurface.emeraldInk
      : tone === "brand" ? colors.brand
      : tone === "amber" ? colors.warn
      : colors.muted;

  return (
    <View testID={testID} style={[st.badge, { backgroundColor: bg, borderColor: border }]}>
      {dot ? <View style={[st.badgeDot, { backgroundColor: dotColor }]} /> : null}
      <Text style={[st.badgeText, { color: ink }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

/** Crisp 0.5pt hairline divider matching spec components.md sec. 4. */
export function HairlineDivider({ inset = 16 }: { inset?: number }) {
  return <View style={[st.hairline, { marginHorizontal: inset, backgroundColor: colors.line }]} />;
}

const st = StyleSheet.create({
  auroraWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    overflow: "hidden",
    zIndex: 0,
  },
  surface: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  badge: {
    height: 22,
    paddingHorizontal: 8,
    borderRadius: R.pill,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  badgeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  badgeText: {
    fontSize: 10.5,
    fontWeight: "700",
    letterSpacing: 0.15,
    fontVariant: ["tabular-nums"],
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
});
