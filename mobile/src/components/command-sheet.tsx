import { useEffect, useMemo, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { FEATURES } from "@/config";
import { closeCommandSheet, useCommandSheetOpen } from "@/lib/command-sheet-store";
import { commandsFor, createHandlers, searchCommands, type Command } from "@/lib/commands";
import { useFilesAccess } from "@/lib/drive-queries";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { tick } from "@/lib/haptics";
import { nativeBlur } from "@/lib/native-modules";
import { Icon } from "./ui";
import { IconFrame, SpringPressable } from "./motion";
import { colors, radius, scheme, shadow, space, TOUCH } from "@/theme";
import { openAppPath } from "@/lib/web-open";

/**
 * R31 / 1.13.0: Spotlight-style Frosted Command Palette opened from long-pressing any tab,
 * the header command button, or the More Hub quick-jump bar.
 */
export function CommandSheet() {
  const visible = useCommandSheetOpen();
  const [q, setQ] = useState("");
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const files = useFilesAccess();

  const scale = useSharedValue(0.95);
  const ty = useSharedValue(-12);
  const opacity = useSharedValue(0);

  useEffect(() => {
    if (!visible) return;
    if (reduce || process.env.NODE_ENV === "test") {
      scale.value = 1;
      ty.value = 0;
      opacity.value = 1;
      return;
    }
    scale.value = 0.95;
    ty.value = -12;
    opacity.value = 0;
    opacity.value = withTiming(1, { duration: 160 });
    scale.value = withSpring(1, SPRINGS.snappy);
    ty.value = withSpring(0, SPRINGS.snappy);
  }, [visible, reduce, scale, ty, opacity]);

  const cardStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: ty.value }, { scale: scale.value }],
  }));

  const all = useMemo(
    () => commandsFor(["go", "app"]).filter(
      (c) => c.id !== "docs" && (c.id !== "files" || files.on) && (FEATURES.tasks || (c.id !== "go-t" && c.id !== "new-task")),
    ),
    [files.on],
  );
  const list = useMemo(() => searchCommands(q, all), [q, all]);
  const handlers = useMemo(() => createHandlers({
    navigate: (href) => router.push(href as never),
    openWeb: (path) => { void openAppPath(path); },
  }), []);
  const close = () => { setQ(""); closeCommandSheet(); };
  const run = (c: Command) => { tick(); close(); setTimeout(() => handlers[c.id]({}), 0); };
  const B = Platform.OS === "ios" ? nativeBlur() : null;

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={close} statusBarTranslucent>
      {B ? (
        <B.BlurView intensity={25} tint={scheme === "dark" ? "dark" : "light"} style={StyleSheet.absoluteFill} />
      ) : null}
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: scheme === "dark" ? "rgba(0,0,0,0.6)" : "rgba(15,23,42,0.34)" }]}
        onPress={close}
        accessibilityLabel="Close"
        accessibilityRole="button"
      />
      <Animated.View
        accessibilityViewIsModal
        testID="command-sheet"
        style={[{
          marginTop: insets.top + space.xl,
          marginHorizontal: space.md,
          backgroundColor: colors.surface,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: colors.specular,
          overflow: "hidden",
          maxHeight: "75%",
          ...shadow,
          shadowOpacity: 0.3,
          shadowRadius: 24,
        }, cardStyle]}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line }}>
          <Icon name="search" size={18} color={colors.brand} />
          <TextInput
            value={q}
            onChangeText={setQ}
            autoFocus
            placeholder="Jump to a screen or action..."
            placeholderTextColor={colors.subtle}
            accessibilityLabel="Search commands"
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="go"
            testID="command-search"
            onSubmitEditing={() => { if (list[0]) run(list[0]); }}
            style={{ flex: 1, color: colors.fg, fontSize: 16.5, minHeight: TOUCH + 8 }}
          />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingVertical: space.xs }}>
          {list.length ? list.map((c) => (
            <SpringPressable key={c.id} onPress={() => run(c)} scaleTo={0.985} accessibilityRole="button" accessibilityLabel={c.title} testID={`command-${c.id}`}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.md, minHeight: TOUCH + 4, paddingHorizontal: space.lg, backgroundColor: pressed ? colors.hover : "transparent" })}>
              <IconFrame icon={c.icon} tone="brand" size={30} />
              <Text style={{ flex: 1, color: colors.fg, fontSize: 15.5, fontWeight: "500" }} numberOfLines={1}>{c.title}</Text>
              {c.web ? <Text style={{ color: colors.subtle, fontSize: 12, fontVariant: ["tabular-nums"] }} accessibilityElementsHidden importantForAccessibility="no">{c.web.join(" ")}</Text> : null}
            </SpringPressable>
          )) : <Text style={{ color: colors.subtle, fontSize: 15, padding: space.lg }}>No command matches.</Text>}
        </ScrollView>
      </Animated.View>
    </Modal>
  );
}
