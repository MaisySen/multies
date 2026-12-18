import { Children, isValidElement, type ReactNode } from "react";
import { Pressable, Switch, Text, View, StyleSheet, type StyleProp, type ViewStyle } from "react-native";
import { colors, font, space, hairline } from "@/theme";
import { tick, warning } from "@/lib/haptics";
import { Icon, TILE, type IconName, type TileColor } from "./ui";
import { IconFrame, MotionEntrance, SpringPressable } from "./motion";

/**
 * R36 / 1.13.0: architectural inset grouped list using tonal glass IconFrames instead of candy tiles,
 * hairline separators, and tactile spring rows.
 */
export const GROUP = { inset: 16, radius: 16, row: 50, tile: 30, tileRadius: 9, gap: 26, text: 12 } as const;

/** Same surface as InsetGroup, with independently mounted rows for FlatList. */
export function InsetCell({ index, count, children, testID }: { index: number; count: number; children: ReactNode; testID?: string }) {
  const last = index === count - 1;
  return (
    <View testID={testID} style={[g.group, index > 0 && g.continued, !last && g.continues]}>
      {children}
      {!last && <View style={g.sep} />}
    </View>
  );
}

export function InsetGroup({ header, footer, children, style, testID }: { header?: string; footer?: string; children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const items = Children.toArray(children).filter((c) => isValidElement(c));
  return (
    <View style={[{ marginTop: GROUP.gap - 6 }, style]} testID={testID}>
      {header ? <Text style={g.header} accessibilityRole="header">{header}</Text> : null}
      <View style={g.group}>
        {items.map((c, i) => (
          <View key={i}>
            {c}
            {i < items.length - 1 ? <View style={g.sep} /> : null}
          </View>
        ))}
      </View>
      {footer ? <Text style={g.footer}>{footer}</Text> : null}
    </View>
  );
}

type RowProps = {
  label: string; icon?: IconName; tile?: TileColor; value?: string | null; sub?: string | null;
  onPress?: () => void; destructive?: boolean; chevron?: boolean; right?: ReactNode; testID?: string; hint?: string;
  /** A switch on the right. Changing it plays the selection haptic. */
  toggle?: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean };
};

export function GroupRow({ label, icon, tile, value, sub, onPress, destructive, chevron, right, testID, hint, toggle }: RowProps) {
  const fg = destructive ? colors.bad : colors.fg;
  const body = (
    <>
      {icon ? (tile ? (
        <IconFrame icon={icon} tone={destructive ? "bad" : tile} size={GROUP.tile} />
      ) : <View style={g.bare}><Icon name={icon} size={19} color={destructive ? colors.bad : colors.brand} /></View>) : null}
      <View style={{ flex: 1, paddingVertical: 11 }}>
        <Text style={[g.label, { color: fg }]} numberOfLines={2}>{label}</Text>
        {sub ? <Text style={g.sub} numberOfLines={3}>{sub}</Text> : null}
      </View>
      {value ? <Text style={g.value} numberOfLines={1}>{value}</Text> : null}
      {right}
      {toggle ? (
        <Switch value={toggle.value} disabled={toggle.disabled} accessibilityLabel={label} testID={testID ? `${testID}-switch` : undefined}
          trackColor={{ true: TILE.green, false: colors.elevated }} onValueChange={(v) => { tick(); toggle.onChange(v); }} />
      ) : null}
      {onPress && (chevron ?? !destructive) && !toggle ? <Icon name="chevron-right" size={16} color={colors.subtle} /> : null}
    </>
  );
  if (!onPress && toggle) {
    return (
      <Pressable style={g.row} testID={testID} accessible={false} focusable={false} disabled={toggle.disabled}
        onPress={() => { tick(); toggle.onChange(!toggle.value); }}>{body}</Pressable>
    );
  }
  if (!onPress) {
    return <View style={g.row} testID={testID} accessible={!toggle} accessibilityLabel={value ? `${label}, ${value}` : label}>{body}</View>;
  }
  return (
    <SpringPressable testID={testID} scaleTo={0.985} accessibilityRole="button" accessibilityLabel={value ? `${label}, ${value}` : label} accessibilityHint={hint}
      onPress={() => { if (destructive) warning(); else tick(); onPress(); }}
      style={({ pressed }) => [g.row, pressed && { backgroundColor: colors.hover }]}>
      {body}
    </SpringPressable>
  );
}

/** R36 / 1.13.0: fades and glides children in smoothly on the UI thread. Still with Reduce Motion on. */
export function SpringIn({ children, delay = 0, style }: { children: ReactNode; delay?: number; style?: StyleProp<ViewStyle> }) {
  return <MotionEntrance delay={delay} style={style}>{children}</MotionEntrance>;
}

export const g = StyleSheet.create({
  continued: { borderTopLeftRadius: 0, borderTopRightRadius: 0, borderTopWidth: 0 },
  continues: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0, borderBottomWidth: 0 },
  header: { color: colors.subtle, fontSize: GROUP.text, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7, marginHorizontal: GROUP.inset + 10, marginBottom: 7 },
  footer: { color: colors.subtle, fontSize: 12.5, lineHeight: 18, marginHorizontal: GROUP.inset + 10, marginTop: 7 },
  group: { marginHorizontal: GROUP.inset, borderRadius: GROUP.radius, backgroundColor: colors.surface, overflow: "hidden", borderWidth: hairline ? StyleSheet.hairlineWidth : 0, borderColor: colors.line },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line, marginLeft: GROUP.inset + GROUP.tile + space.md },
  row: { minHeight: GROUP.row, flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: GROUP.inset },
  tile: { width: GROUP.tile, height: GROUP.tile, borderRadius: GROUP.tileRadius, alignItems: "center", justifyContent: "center" },
  bare: { width: GROUP.tile, alignItems: "center" },
  label: { ...font.body, fontSize: 16, fontWeight: "500" },
  sub: { color: colors.subtle, fontSize: 13, lineHeight: 18, marginTop: 2 },
  value: { color: colors.subtle, fontSize: 15, maxWidth: "56%", textAlign: "right" },
});
