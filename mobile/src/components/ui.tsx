import { forwardRef, type ComponentRef, type ReactNode } from "react";
import { compactCount, groupCount } from "@/lib/numbers";
import {
  ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View,
  type PressableProps, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle,
} from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { colors, font, hairline, motion, radius, scheme, shadow, space, TOUCH } from "@/theme";
import { initials } from "@/lib/format";
import { Icon as PlatformIcon } from "./Icon";
import type { IconName } from "./icons";
import { artFor, EmptyIllustration, type EmptyArt } from "./empty-art";
import { withAlpha } from "./chrome";
import { AnimatedHeader, AnimatedSegmented, IconFrame, ShimmerSkeleton, SpringPressable } from "./motion";
import { tr } from "@/i18n";

export type { IconName } from "./icons";

/** R34: the one platform aware icon (Phosphor on iOS and web, Material Symbols Rounded on Android). */
export function Icon({ name, size = 20, color = colors.muted, filled }: { name: IconName; size?: number; color?: string; filled?: boolean }) {
  return <PlatformIcon name={name} size={size} color={color} filled={filled} />;
}

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function Button({ label, onPress, variant = "primary", icon, loading, disabled, style, accessibilityHint, testID }: {
  label: string; onPress?: () => void; variant?: Variant; icon?: IconName; loading?: boolean; disabled?: boolean;
  style?: StyleProp<ViewStyle>; accessibilityHint?: string; testID?: string;
}) {
  const v = variants[variant];
  const off = disabled || loading;
  return (
    <SpringPressable
      testID={testID}
      onPress={onPress}
      disabled={off}
      scaleTo={0.97}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      style={({ pressed }) => [styles.button, { backgroundColor: pressed ? v.pressed : v.bg, borderColor: v.border, opacity: off ? 0.55 : 1 }, style]}
    >
      {loading ? <ActivityIndicator color={v.fg} /> : icon ? <Icon name={icon} size={18} color={v.fg} /> : null}
      <Text style={[styles.buttonText, { color: v.fg }]}>{label}</Text>
    </SpringPressable>
  );
}

const variants: Record<Variant, { bg: string; pressed: string; fg: string; border: string }> = {
  primary: { bg: colors.brandFill, pressed: colors.brandHover, fg: colors.brandFg, border: scheme === "dark" ? "rgba(255,255,255,0.16)" : colors.brandFill },
  secondary: { bg: colors.elevated, pressed: colors.hover, fg: colors.fg, border: colors.lineStrong },
  ghost: { bg: "transparent", pressed: colors.hover, fg: colors.fg, border: "transparent" },
  danger: { bg: colors.badSoft, pressed: "rgba(251,113,133,0.2)", fg: colors.bad, border: "rgba(251,113,133,0.35)" },
};

export function IconButton({ icon, label, onPress, color = colors.fg, disabled, testID, badge, badgeBorderColor }: { icon: IconName; label: string; onPress?: () => void; color?: string; disabled?: boolean; testID?: string; badge?: boolean; badgeBorderColor?: string }) {
  return (
    <SpringPressable testID={testID} onPress={onPress} disabled={disabled} scaleTo={0.90} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} hitSlop={6}
      style={({ pressed }) => [styles.iconButton, pressed && !disabled && { backgroundColor: colors.hover }, disabled && { opacity: 0.5 }]}>
      <Icon name={icon} size={21} color={color} />
      {badge ? <View style={[styles.iconBadge, badgeBorderColor ? { borderColor: badgeBorderColor } : null]} /> : null}
    </SpringPressable>
  );
}

export const Field = forwardRef<ComponentRef<typeof TextInput>, TextInputProps & { label: string; error?: string | null; hint?: string }>(
  function Field({ label, error, hint, style, ...props }, ref) {
    return (
      <View style={{ gap: 6 }}>
        <Text style={styles.label} nativeID={`${props.testID ?? label}-label`}>{label}</Text>
        <TextInput
          ref={ref}
          placeholderTextColor={colors.subtle}
          selectionColor={colors.brand}
          accessibilityLabel={label}
          accessibilityHint={hint}
          style={[styles.input, error ? { borderColor: colors.bad } : null, style as StyleProp<TextStyle>]}
          {...props}
        />
        {error ? <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text> : hint ? <Text style={font.tiny}>{hint}</Text> : null}
      </View>
    );
  },
);

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

type Tone = "brand" | "ok" | "warn" | "bad" | "neutral";
const tones: Record<Tone, { bg: string; fg: string }> = {
  brand: { bg: colors.brandSoft, fg: colors.brandHover },
  ok: { bg: colors.okSoft, fg: colors.ok },
  warn: { bg: colors.warnSoft, fg: colors.warn },
  bad: { bg: colors.badSoft, fg: colors.bad },
  neutral: { bg: colors.neutralSoft, fg: colors.muted },
};

export function Badge({ label, tone = "neutral", icon }: { label: string; tone?: Tone; icon?: IconName }) {
  const t = tones[tone];
  return (
    <View style={[styles.badge, { backgroundColor: t.bg }]}>
      {icon ? <Icon name={icon} size={12} color={t.fg} /> : null}
      <Text style={[styles.badgeText, { color: t.fg }]}>{label}</Text>
    </View>
  );
}

const AVATAR_TONES = ["#4C9AFF", "#32D760", "#A78BFA", "#FFB340", "#2DD4BF", "#F472B6"] as const;
function avatarTint(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return AVATAR_TONES[Math.abs(h) % AVATAR_TONES.length];
}

export function Avatar({ name, agent, size = 40 }: { name: string; agent?: boolean; size?: number }) {
  const tone = agent ? colors.brand : avatarTint(name);
  const bg = withAlpha(tone, scheme === "dark" ? 0.16 : 0.11);
  const border = withAlpha(tone, scheme === "dark" ? 0.28 : 0.18);
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: bg, borderWidth: StyleSheet.hairlineWidth, borderColor: border }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {agent ? <Icon name="cpu" size={size * 0.45} color={colors.brand} /> : <Text style={{ color: scheme === "dark" ? colors.fg : tone, fontWeight: "700", fontSize: size * 0.35 }}>{initials(name)}</Text>}
    </View>
  );
}

export function EmptyState({ icon, title, body, action, art }: { icon: IconName; title: string; body?: string; action?: ReactNode; art?: EmptyArt | null }) {
  // R34: the main lists show a small illustration in the brand blue; other screens keep the icon disc.
  const drawing = art === undefined ? artFor(icon) : art;
  return (
    <View style={styles.empty} accessible accessibilityLabel={`${title}. ${body ?? ""}`}>
      {drawing ? <EmptyIllustration art={drawing} /> : <View style={styles.emptyIcon}><Icon name={icon} size={26} color={colors.brand} /></View>}
      <Text style={[font.heading, { textAlign: "center" }]}>{title}</Text>
      {body ? <Text style={[font.small, { textAlign: "center", maxWidth: 300 }]}>{body}</Text> : null}
      {action}
    </View>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return <AnimatedSegmented value={value} options={options} onChange={onChange} label={label} />;
}

export function Chip({ label, selected, onPress, count, countLabel }: { label: string; selected?: boolean; onPress?: () => void; count?: number; countLabel?: string }) {
  // MPAR2: the touch area is 44 high (Apple and Android guidance) while the pill keeps its size.
  const a11yLabel = count ? (countLabel ?? `${label}, ${groupCount(count)}`) : label;
  return (
    <SpringPressable onPress={onPress} haptic="tick" scaleTo={0.96} accessibilityRole="button" accessibilityState={{ selected: !!selected }} accessibilityLabel={a11yLabel}
      style={{ minHeight: TOUCH, justifyContent: "center" }}>
      <View style={[styles.chip, selected && { backgroundColor: colors.brandSoft, borderColor: colors.brandLine }]}>
        <Text style={{ color: selected ? colors.brandHover : colors.muted, fontWeight: "600", fontSize: 13 }}>{label}</Text>
        {count ? <Text style={{ color: selected ? colors.brandHover : colors.subtle, fontSize: 12, fontVariant: ["tabular-nums"] }}>{compactCount(count)}</Text> : null}
      </View>
    </SpringPressable>
  );
}

export function Banner({ tone = "warn", icon = "wifi-off", text }: { tone?: Tone; icon?: IconName; text: string }) {
  const t = tones[tone];
  return (
    <View style={[styles.banner, { backgroundColor: t.bg }]} accessibilityRole="alert">
      <Icon name={icon} size={16} color={t.fg} />
      <Text style={{ color: t.fg, fontSize: 13.5, flex: 1 }}>{text}</Text>
    </View>
  );
}

export function SectionTitle({ children }: { children: string }) {
  return <Text style={styles.section} accessibilityRole="header">{children}</Text>;
}

/** R34: iOS Settings style tile colours for Row's `tile`. Status colours stay for status only. */
export const TILE = {
  blue: "#007AFF", green: "#34C759", orange: "#FF9500", red: "#FF3B30", purple: "#AF52DE", indigo: "#5856D6",
  teal: "#30B0C7", gray: "#8E8E93", pink: "#FF2D55", yellow: "#F5B400", brand: "#0071E3",
} as const;
export type TileColor = keyof typeof TILE;

export function Row({ icon, label, value, onPress, danger, testID, tile }: { icon: IconName; label: string; value?: string; onPress?: () => void; danger?: boolean; testID?: string; tile?: TileColor }) {
  const content = (
    <>
      {tile ? (
        <IconFrame icon={icon} tone={danger ? "bad" : tile} size={30} testID={testID ? `${testID}-tile` : undefined} />
      ) : <Icon name={icon} size={19} color={danger ? colors.bad : colors.muted} />}
      <Text style={{ flex: 1, color: danger ? colors.bad : colors.fg, fontSize: 16 }}>{label}</Text>
      {value ? <Text style={{ color: colors.subtle, fontSize: 14, maxWidth: "50%" }} numberOfLines={1}>{value}</Text> : null}
      {onPress ? <Icon name="chevron-right" size={18} color={colors.subtle} /> : null}
    </>
  );
  if (!onPress) return <View style={styles.row} accessible accessibilityLabel={value ? `${label}: ${value}` : label}>{content}</View>;
  return (
    <SpringPressable testID={testID} onPress={onPress} haptic="tick" scaleTo={0.985} accessibilityRole="button" accessibilityLabel={value ? `${label}, ${value}` : label}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.hover }]}>
      {content}
    </SpringPressable>
  );
}

/** Smooth metallic shimmer skeleton block. Still when Reduce Motion is on. */
export function Skeleton({ width, height = 14, radius: r = 6, style }: { width?: number | `${number}%`; height?: number; radius?: number; style?: StyleProp<ViewStyle> }) {
  return <ShimmerSkeleton width={width} height={height} radius={r} style={style} />;
}

/**
 * Skeleton rows while a list loads. R33: `variant` matches the real row so nothing jumps when the
 * data lands: "mail" (avatar and two lines), "task" (a check circle in a card) and "chat" (bubbles
 * left and right). The shimmer stops with Reduce Motion (see ShimmerSkeleton).
 */
export function Loading({ label = tr("m.common.loading"), rows = 6, variant = "mail" }: { label?: string; rows?: number; variant?: "mail" | "task" | "chat" }) {
  return (
    <View style={{ paddingVertical: space.md }} accessible accessibilityRole="progressbar" accessibilityLabel={label} testID="loading">
      {Array.from({ length: rows }, (_, i) => variant === "task" ? (
        <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: space.md, marginHorizontal: space.lg, marginBottom: space.sm, minHeight: 56, paddingHorizontal: space.md, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface }}>
          <Skeleton width={22} height={22} radius={11} />
          <View style={{ flex: 1, gap: 6 }}>
            <Skeleton width={i % 2 ? "60%" : "78%"} height={14} />
            {i % 3 ? <Skeleton width={90} height={10} /> : null}
          </View>
        </View>
      ) : variant === "chat" ? (
        <View key={i} style={{ flexDirection: "row", justifyContent: i % 3 === 2 ? "flex-end" : "flex-start", paddingHorizontal: space.lg, paddingVertical: 6, gap: space.sm }}>
          {i % 3 === 2 ? null : <Skeleton width={28} height={28} radius={14} />}
          <Skeleton width={i % 2 ? "52%" : "68%"} height={i % 2 ? 38 : 56} radius={16} />
        </View>
      ) : (
        <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md }}>
          <Skeleton width={36} height={36} radius={18} />
          <View style={{ flex: 1, gap: space.sm }}>
            <Skeleton width={i % 2 ? "55%" : "70%"} height={13} />
            <Skeleton width={i % 3 ? "85%" : "65%"} height={11} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Scroll-linked collapsible header (supports UI-thread `scrollY` and legacy boolean `collapsed`). */
export function LargeTitle({ title, subtitle, right, left, top = 0, collapsed = false, scrollY }: {
  title: string; subtitle?: string | null; right?: ReactNode; left?: ReactNode; top?: number; collapsed?: boolean; scrollY?: SharedValue<number>;
}) {
  return <AnimatedHeader title={title} subtitle={subtitle} right={right} left={left} top={top} collapsed={collapsed} scrollY={scrollY} />;
}

export { motion };

export function PressableCard(props: PressableProps & { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { style, children, ...rest } = props;
  return (
    <SpringPressable {...rest} scaleTo={0.975} haptic="tick" style={({ pressed }) => [styles.card, pressed && { backgroundColor: colors.hover }, style]}>
      {children}
    </SpringPressable>
  );
}

export const styles = StyleSheet.create({
  button: { minHeight: TOUCH + 4, borderRadius: radius.md, paddingHorizontal: space.lg, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.sm, borderWidth: 1 },
  buttonText: { fontSize: 15.5, fontWeight: "600", letterSpacing: -0.1 },
  iconButton: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, alignItems: "center", justifyContent: "center" },
  iconBadge: { position: "absolute", top: 9, right: 9, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.bad, borderWidth: 1.5, borderColor: colors.bg },
  label: { color: colors.muted, fontSize: 13.5, fontWeight: "500" },
  input: { minHeight: TOUCH + 4, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, color: colors.fg, paddingHorizontal: space.md, fontSize: 16 },
  error: { color: colors.bad, fontSize: 13 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: hairline ? StyleSheet.hairlineWidth : 0, borderColor: colors.line, padding: space.lg, ...shadow },
  badge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 2.5, borderRadius: radius.pill, alignSelf: "flex-start" },
  badgeText: { fontSize: 11.5, fontWeight: "600" },
  avatar: { alignItems: "center", justifyContent: "center" },
  empty: { alignItems: "center", gap: space.md, paddingVertical: 56, paddingHorizontal: space.xl },
  tile: { width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  emptyIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.brandSoft, alignItems: "center", justifyContent: "center", marginBottom: space.xs },
  segmented: { flexDirection: "row", gap: 4, padding: 4, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated },
  segment: { flex: 1, minHeight: TOUCH - 6, paddingHorizontal: 6, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  chip: { flexDirection: "row", gap: 6, alignItems: "center", minHeight: 34, paddingHorizontal: 13, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.lineStrong },
  banner: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, paddingVertical: 10 },
  section: { color: colors.subtle, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7, marginTop: space.xl, marginBottom: space.sm, marginHorizontal: space.lg },
  row: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg },
});
