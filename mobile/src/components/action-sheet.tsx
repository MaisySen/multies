import { ScrollView, Text, View } from "react-native";
import { Icon, type IconName } from "./ui";
import { IconFrame, MotionSheet, SpringPressable } from "./motion";
import { colors, radius, space, TOUCH } from "@/theme";

export interface SheetOption { id: string; label: string; icon?: IconName; hint?: string; destructive?: boolean; selected?: boolean }

/**
 * R31 / 1.13.0: physics bottom sheet built on MotionSheet (pan-to-dismiss + velocity spring + frosted backdrop).
 */
export function ActionSheet({ visible, title, subtitle, options, onSelect, onClose, testID, children }: {
  visible: boolean; title: string; subtitle?: string; options: SheetOption[]; onSelect: (id: string) => void; onClose: () => void; testID?: string; children?: React.ReactNode;
}) {
  return (
    <MotionSheet
      visible={visible}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      testID={testID}
      footer={(
        <SpringPressable onPress={onClose} haptic="tick" scaleTo={0.97} accessibilityRole="button" accessibilityLabel="Cancel" testID="sheet-cancel"
          style={({ pressed }) => ({ marginHorizontal: space.lg, marginTop: space.xs, minHeight: TOUCH + 2, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? colors.hover : colors.elevated, borderWidth: 1, borderColor: colors.line })}>
          <Text style={{ color: colors.fg, fontSize: 15.5, fontWeight: "600" }}>Cancel</Text>
        </SpringPressable>
      )}
    >
      {children}
      <ScrollView contentContainerStyle={{ paddingBottom: space.xs }}>
        {options.map((o) => (
          <SpringPressable key={o.id} onPress={() => onSelect(o.id)} haptic="tick" scaleTo={0.985}
            accessibilityRole="button" accessibilityLabel={o.hint ? `${o.label}, ${o.hint}` : o.label}
            accessibilityState={{ selected: !!o.selected }} testID={`sheet-${o.id}`}
            style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.md, minHeight: TOUCH + 6, paddingHorizontal: space.lg, backgroundColor: pressed ? colors.hover : "transparent" })}>
            {o.icon ? <IconFrame icon={o.icon} tone={o.destructive ? "bad" : o.selected ? "brand" : "neutral"} size={32} /> : null}
            <Text style={{ flex: 1, color: o.destructive ? colors.bad : colors.fg, fontSize: 16, fontWeight: o.selected ? "600" : "500" }} numberOfLines={1}>{o.label}</Text>
            {o.hint ? <Text style={{ color: colors.subtle, fontSize: 13 }}>{o.hint}</Text> : null}
            {o.selected ? <Icon name="check" size={18} color={colors.brand} /> : null}
          </SpringPressable>
        ))}
      </ScrollView>
    </MotionSheet>
  );
}
