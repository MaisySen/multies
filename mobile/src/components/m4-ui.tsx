import { useId, useState, type ReactNode } from "react";
import { StyleSheet, Text, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { Icon, type IconName } from "./ui";
import { IconFrame, SpringPressable } from "./motion";
import { aurora, colors, gradient, radius, raised, scheme, shadow, space } from "@/theme";

/**
 * M4 / 1.13.0 architectural primitives: measured multi-stop aurora hero card, tactile glass quick
 * actions, and tonal IconFrames replacing candy icon discs.
 */
export function GradientFill({ stops = gradient.brand, r = radius.xl, width, height, testID }: {
  stops?: readonly string[]; r?: number; width: number; height: number; testID?: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "") || "m5";
  if (!width || !height) return null;
  const bloom = aurora.brandBlue[1];
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} testID={testID}>
      <Svg width={width} height={height}>
        <Defs>
          <LinearGradient id={`m5g_${uid}`} x1="0" y1="0" x2="1" y2="1">
            {stops.map((c, i) => <Stop key={c} offset={i / Math.max(1, stops.length - 1)} stopColor={c} />)}
          </LinearGradient>
          <LinearGradient id={`m5r_${uid}`} x1="1" y1="0" x2="0.2" y2="0.85">
            <Stop offset="0%" stopColor={bloom} stopOpacity={scheme === "dark" ? 0.24 : 0.18} />
            <Stop offset="65%" stopColor={stops[0]} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width={width} height={height} rx={r} ry={r} fill={`url(#m5g_${uid})`} />
        <Rect x="0" y="0" width={width} height={height} rx={r} ry={r} fill={`url(#m5r_${uid})`} />
      </Svg>
    </View>
  );
}

export function Hero({ title, subtitle, children, testID, style }: {
  title: string; subtitle?: string | null; children?: ReactNode; testID?: string; style?: StyleProp<ViewStyle>;
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (Math.abs(width - size.width) > 0.5 || Math.abs(height - size.height) > 0.5) setSize({ width, height });
  };
  return (
    <View style={[h.hero, style]} testID={testID} onLayout={onLayout}>
      <GradientFill width={size.width} height={size.height} testID={testID ? `${testID}-fill` : undefined} />
      <Text style={h.title} accessibilityRole="header" numberOfLines={2} maxFontSizeMultiplier={1.4}>{title}</Text>
      {subtitle ? <Text style={h.sub} numberOfLines={3} maxFontSizeMultiplier={1.4}>{subtitle}</Text> : null}
      {children ? <View style={h.actions}>{children}</View> : null}
    </View>
  );
}

/** M5 / 1.13.0: quick action on hero with real UI-thread spring compression. */
export function HeroAction({ icon, label, onPress, testID }: { icon: IconName; label: string; onPress: () => void; testID?: string }) {
  return (
    <SpringPressable
      onPress={onPress}
      haptic="tick"
      scaleTo={0.95}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [h.action, pressed && { backgroundColor: "rgba(255,255,255,0.22)" }]}
    >
      <Icon name={icon} size={18} color="#FFFFFF" />
      <Text style={h.actionText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={1.3}>{label}</Text>
    </SpringPressable>
  );
}

/** M5: section eyebrow header with optional right action. */
export function SectionHeader({ title, action, onAction, testID }: { title: string; action?: string; onAction?: () => void; testID?: string }) {
  return (
    <View style={h.section} testID={testID}>
      <Text style={h.sectionTitle} accessibilityRole="header" numberOfLines={1}>{title}</Text>
      {action && onAction ? (
        <SpringPressable onPress={onAction} haptic="tick" scaleTo={0.95} accessibilityRole="button" accessibilityLabel={`${action}, ${title}`} hitSlop={12}
          style={{ minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "flex-end", marginVertical: -12 }}>
          <Text style={h.sectionAction}>{action}</Text>
        </SpringPressable>
      ) : null}
    </View>
  );
}

export function GlassPill({ icon, label, onPress, testID }: { icon: IconName; label: string; onPress: () => void; testID?: string }) {
  return (
    <SpringPressable onPress={onPress} haptic="tick" scaleTo={0.95} testID={testID} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => [h.pill, pressed && { opacity: 0.78 }]}>
      <Icon name={icon} size={16} color="#FFFFFF" />
      <Text style={h.pillText} numberOfLines={1}>{label}</Text>
    </SpringPressable>
  );
}

/** Tonal architectural IconFrame (replaces bright circular/square tiles). */
export function TintIcon({ icon, color, size = 36 }: { icon: IconName; color: string; size?: number }) {
  const tone =
    color === colors.ok ? "ok"
      : color === colors.warn ? "warn"
      : color === colors.bad ? "bad"
      : color === colors.brand ? "brand"
      : "neutral";
  return <IconFrame icon={icon} tone={tone} size={size} />;
}

/** #RRGGBB at 15 percent, for tinted fills. */
export function tint(hex: string, alpha = 0.15): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return colors.brandSoft;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

const h = StyleSheet.create({
  hero: {
    alignSelf: "stretch",
    borderRadius: radius.xl,
    padding: space.lg,
    gap: 4,
    overflow: "hidden",
    backgroundColor: gradient.brand[0],
    borderWidth: 1,
    borderColor: scheme === "dark" ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.24)",
    borderTopColor: "rgba(255,255,255,0.28)",
    ...raised,
  },
  title: { color: "#FFFFFF", fontSize: 24, fontWeight: "700", letterSpacing: -0.4 },
  sub: { color: "rgba(255,255,255,0.82)", fontSize: 14, lineHeight: 19 },
  actions: { flexDirection: "row", gap: space.sm, marginTop: space.md },
  action: {
    flex: 1,
    minHeight: 54,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: space.sm,
    paddingHorizontal: space.xs,
    borderRadius: radius.md,
    backgroundColor: "rgba(255,255,255,0.12)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.22)",
  },
  actionText: { color: "#FFFFFF", fontSize: 12.5, fontWeight: "600" },
  section: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: space.md, marginTop: space.md, paddingHorizontal: 2 },
  sectionTitle: { flex: 1, color: colors.subtle, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7 },
  sectionAction: { color: colors.brand, fontSize: 13.5, fontWeight: "600" },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 14, borderRadius: radius.pill, backgroundColor: "rgba(255,255,255,0.16)", borderWidth: 1, borderColor: "rgba(255,255,255,0.24)" },
  pillText: { color: "#FFFFFF", fontSize: 14, fontWeight: "600" },
});

/** M4 / 1.13.0: shared machined card, row, and hairline separator. */
export const m4s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, ...shadow },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 60 },
  sep: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
});
