/** M3 / 1.13.0: shared chrome pieces with spring progress bar & tactile glass headers. */
import { useEffect, useState, type ReactNode } from "react";
import { Animated, Text, View } from "react-native";
import { router, Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, EmptyState, Icon } from "@/components/ui";
import { SpringPressable } from "@/components/motion";
import { SPRINGS, useReduceMotion } from "@/lib/motion";
import { noAccess } from "@/lib/contacts-queries";
import { colors, font, radius, space } from "@/theme";
import { tr } from "@/i18n";

export function ProgressBar({ value, tone = "brand", label }: { value: number; tone?: "brand" | "ok" | "warn" | "bad"; label?: string }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  const fill = tone === "ok" ? colors.ok : tone === "warn" ? colors.warn : tone === "bad" ? colors.bad : colors.brand;
  const reduce = useReduceMotion();
  const [pct] = useState(() => new Animated.Value(v));

  useEffect(() => {
    if (reduce || process.env.NODE_ENV === "test") {
      pct.setValue(v);
      return;
    }
    const anim = Animated.spring(pct, { toValue: v, ...SPRINGS.gentle, useNativeDriver: false });
    anim.start();
    return () => {
      anim.stop();
    };
  }, [v, reduce, pct]);

  const width = pct.interpolate({ inputRange: [0, 100], outputRange: ["0%", "100%"], extrapolate: "clamp" });

  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: v }}
      style={{ height: 6, borderRadius: radius.pill, backgroundColor: colors.elevated, overflow: "hidden" }}>
      <Animated.View style={{ height: 6, borderRadius: radius.pill, backgroundColor: fill, width }} />
    </View>
  );
}

export function Problem({ q, what, testID }: { q: { error: unknown; refetch: () => unknown }; what: string; testID: string }) {
  const denied = noAccess(q.error);
  return (
    <EmptyState icon={denied ? "lock" : "alert-circle"} title={denied ? tr("m.common.what_aren_t_open_to_you", { what: what }) : tr("m.common.couldn_t_load_tolowercase", { toLowerCase: what.toLowerCase() })}
      body={denied ? tr("m.common.ask_an_admin_of_this_workspace_for_access") : tr("m.common.check_your_connection_and_try_again")}
      action={denied ? undefined : <Button label={tr("m.common.retry")} onPress={() => q.refetch()} testID={`${testID}-retry`} />} />
  );
}

export function ListHeader({ title, right }: { title: string; right?: string }) {
  return (
    <View accessibilityRole="header" style={{ flexDirection: "row", justifyContent: "space-between", paddingTop: space.lg, paddingBottom: space.xs, paddingHorizontal: space.xs }}>
      <Text style={[font.tiny, { fontWeight: "700", color: colors.subtle, letterSpacing: 0.6 }]}>{title.toUpperCase()}</Text>
      {right ? <Text style={[font.tiny, { color: colors.muted }]}>{right}</Text> : null}
    </View>
  );
}

/** True when this screen was pushed (there is a screen to go back to). A cold open from a link or a push has none. */
function canGoBack(): boolean {
  try { return typeof router.canGoBack === "function" ? router.canGoBack() : true; } catch { return true; }
}

/**
 * M3 / 1.13.0: unified stack header with tactile spring back control and clean editorial large title.
 */
export function ScreenHeader({ title, right, back = tr("m.common.back"), fallbackRoute = "/today", testID }: { title: string; right?: ReactNode; back?: string; fallbackRoute?: string; testID?: string }) {
  const insets = useSafeAreaInsets();
  const pushed = canGoBack();
  return (
    <>
      <Stack.Screen options={{ headerShown: false, title }} />
      <View style={{ paddingTop: insets.top, backgroundColor: colors.bg }} testID={testID ?? "screen-header"}>
        <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", paddingHorizontal: space.xs }}>
          <SpringPressable testID="screen-back" haptic="tick" scaleTo={0.94} accessibilityRole="button"
            accessibilityLabel={pushed ? tr("m.common.back_to_back", { back: back === tr("m.common.back") || back === "Back" ? "the previous screen" : back }) : fallbackRoute === "/more" ? back : tr("m.m3x.back_today")}
            onPress={() => { if (pushed) router.back(); else router.replace(fallbackRoute as never); }} hitSlop={8}
            style={{ minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", gap: 2, paddingHorizontal: space.xs }}>
            <Icon name={pushed ? "chevron-left" : fallbackRoute === "/more" ? "chevron-left" : "home"} size={pushed || fallbackRoute === "/more" ? 24 : 20} color={colors.brand} />
            <Text style={{ color: colors.brand, fontSize: 16.5, fontWeight: "500", marginLeft: pushed || fallbackRoute === "/more" ? 0 : 4 }}>{pushed || fallbackRoute === "/more" ? back : tr("m.common.today")}</Text>
          </SpringPressable>
          <View style={{ flex: 1 }} />
          {right ? <View style={{ flexDirection: "row", alignItems: "center", paddingRight: space.sm }}>{right}</View> : null}
        </View>
        <Text style={[font.largeTitle, { paddingHorizontal: space.lg, paddingBottom: space.sm }]} accessibilityRole="header" numberOfLines={2} ellipsizeMode="tail">{title}</Text>
      </View>
    </>
  );
}
