import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar, Banner, EmptyState, Loading, Button } from "@/components/ui";
import { SwipeRow } from "@/components/swipe-row";
import { g } from "@/components/grouped";
import { success, warning } from "@/lib/haptics";
import { useBlocks, useUnblockPerson } from "@/lib/queries";
import { colors, radius, space, TOUCH } from "@/theme";

/**
 * R35: Settings, Privacy and safety, Blocked people. Unblock with the button or by swiping the row.
 * Blocking happens in chat (press and hold a message, or the menu in a DM).
 */
export default function BlockedPeople() {
  const insets = useSafeAreaInsets();
  const q = useBlocks();
  const unblock = useUnblockPerson();
  const [unblockError, setUnblockError] = useState<string | null>(null);

  if (q.isPending) return <Loading rows={3} label="Loading blocked people" />;
  if (q.error) return <EmptyState icon="alert-circle" title="Couldn't load blocked people" body={q.error.message} action={<Button label="Try again" variant="secondary" onPress={() => q.refetch()} />} />;
  const list = q.data.blocks;

  const handleUnblock = (userId: string) => {
    if (unblock.isPending) return;
    setUnblockError(null);
    unblock.mutate(userId, {
      onSuccess: () => success(),
      onError: (e) => {
        warning();
        setUnblockError(e instanceof Error ? e.message : "Couldn't unblock person.");
      },
    });
  };

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.bg }} contentContainerStyle={{ padding: space.lg, gap: 7, paddingBottom: insets.bottom + space.xxl }} testID="blocked-people">
      {unblockError ? <Banner tone="bad" icon="alert-circle" text={unblockError} /> : null}
      {list.length === 0 ? (
        <EmptyState icon="user-check" title="No one is blocked" body="To block someone, press and hold one of their messages in chat, or open the menu in your direct message with them." />
      ) : (
        <>
          <Text style={g.header} accessibilityRole="header">{list.length === 1 ? "1 person" : `${list.length} people`}</Text>
          <View style={[g.group, { marginHorizontal: 0 }]}>
            {list.map((b, i) => {
              const pending = unblock.isPending;
              return (
              <SwipeRow key={b.userId} testID={`blocked-${b.userId}`}
                right={{ label: "Unblock", icon: "user-check", color: colors.brand, onAction: () => handleUnblock(b.userId) }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingLeft: space.md, backgroundColor: colors.surface }}>
                  <Avatar name={b.name} size={36} />
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", minHeight: TOUCH + 12, paddingRight: space.md, borderBottomWidth: i === list.length - 1 ? 0 : 0.5, borderBottomColor: colors.line }}>
                    <Text style={{ flex: 1, color: colors.fg, fontSize: 16 }} numberOfLines={1}>{b.name}</Text>
                    <Pressable onPress={() => handleUnblock(b.userId)} disabled={pending} accessibilityRole="button" accessibilityLabel={`Unblock ${b.name}`} accessibilityState={{ disabled: pending }} testID={`unblock-${b.userId}`} hitSlop={8}
                      style={({ pressed }) => ({ paddingHorizontal: space.md, minHeight: 32, borderRadius: radius.pill, justifyContent: "center", backgroundColor: pressed && !pending ? colors.hover : colors.brandSoft, opacity: pending ? 0.55 : 1 })}>
                      <Text style={{ color: colors.brand, fontSize: 14, fontWeight: "600" }}>Unblock</Text>
                    </Pressable>
                  </View>
                </View>
              </SwipeRow>
              );
            })}
          </View>
          <Text style={[g.footer, { marginHorizontal: space.lg }]}>{"You don't see messages from these people, and they can't message you. They aren't told. Swipe left on a row to unblock."}</Text>
        </>
      )}
    </ScrollView>
  );
}
