/**
 * M4 + MPAR5: Links on the phone. Every short link with its clicks, tap to share, long press
 * to open destination, pull to refresh, and native Create Short Link modal.
 */
import { useState } from "react";
import { Alert, Modal, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, EmptyState, Icon, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { GlassPill, Hero, m4s as st, TintIcon } from "@/components/m4-ui";
import { haptic, success, tick } from "@/lib/haptics";
import { openWeb } from "@/lib/web-open";
import { colors, font, radius, space } from "@/theme";
import { useLinks } from "@/lib/m4-queries";
import { shortLabel, type ShortLink } from "@/lib/m4";
import { useCreateShortLink } from "@/lib/mpar5-queries";

export default function Links() {
  const insets = useSafeAreaInsets();
  const q = useLinks();
  const createMut = useCreateShortLink();
  const [createOpen, setCreateOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");

  const header = <ScreenHeader title="Links" />;
  if (q.isError) return <View style={st.screen} testID="links-error">{header}<Problem q={q} what="Links" testID="links" /></View>;
  const links = q.data?.links ?? [];
  const total = links.reduce((a, l) => a + l.clicks, 0);

  const submitCreate = () => {
    const cleanUrl = url.trim();
    if (!cleanUrl) return;
    tick();
    createMut.mutate(
      { url: cleanUrl, code: code.trim() || undefined, title: title.trim() || undefined },
      {
        onSuccess: () => {
          success();
          setCreateOpen(false);
          setUrl("");
          setCode("");
          setTitle("");
          void q.refetch();
        },
        onError: (e) => Alert.alert("Couldn't create link", e.message),
      },
    );
  };

  return (
    <View style={st.screen} testID="links-screen">
      {header}
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { tick(); q.refetch(); }} tintColor={colors.brand} />}>
        {q.isPending ? <Loading label="Loading links" rows={5} variant="task" /> : !links.length ? (
          <EmptyState icon="link" title="No links yet" body="Create a short link here to track clicks and share."
            action={<Pressable onPress={() => { tick(); setCreateOpen(true); }} accessibilityRole="button" testID="links-create"><Text style={{ color: colors.brand, fontWeight: "600", fontSize: 16 }}>Make a link</Text></Pressable>} />
        ) : (
          <>
            <Hero testID="links-hero" title={`${total.toLocaleString("en-AU")} clicks`} subtitle={`Across ${links.length} ${links.length === 1 ? "link" : "links"}. Tap one to share it.`}>
              <GlassPill icon="plus" label="New link" onPress={() => { tick(); setCreateOpen(true); }} testID="links-new" />
            </Hero>
            <View style={st.card}>{links.map((l, i) => <LinkRow key={l.id} l={l} last={i === links.length - 1} />)}</View>
          </>
        )}
      </ScrollView>

      <Modal visible={createOpen} animationType="slide" transparent onRequestClose={() => setCreateOpen(false)}>
        <Pressable style={ms.backdrop} onPress={() => setCreateOpen(false)}>
          <Pressable style={[ms.sheet, { paddingBottom: Math.max(insets.bottom, 20) }]} onPress={() => {}}>
            <View style={ms.header}>
              <Text style={font.heading}>Create short link</Text>
              <Pressable onPress={() => setCreateOpen(false)} hitSlop={10} testID="links-modal-close">
                <Icon name="x" size={20} color={colors.muted} />
              </Pressable>
            </View>
            <TextInput
              value={url}
              onChangeText={setUrl}
              placeholder="Destination URL (https://...)"
              placeholderTextColor={colors.subtle}
              autoCapitalize="none"
              keyboardType="url"
              style={ms.input}
              testID="links-new-url"
            />
            <TextInput
              value={code}
              onChangeText={setCode}
              placeholder="Custom slug (optional)"
              placeholderTextColor={colors.subtle}
              autoCapitalize="none"
              style={ms.input}
              testID="links-new-code"
            />
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder="Title (optional)"
              placeholderTextColor={colors.subtle}
              style={ms.input}
              testID="links-new-title"
            />
            <Button label="Create short link" onPress={submitCreate} loading={createMut.isPending} disabled={!url.trim()} testID="links-new-submit" />
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function LinkRow({ l, last }: { l: ShortLink; last: boolean }) {
  const share = async () => {
    tick();
    const r = await Share.share({ message: l.shortUrl, url: l.shortUrl }).catch(() => null);
    if (r && r.action === Share.sharedAction) haptic("success");
  };
  return (
    <Pressable onPress={share} onLongPress={() => { haptic("thud"); openWeb(l.url); }} testID={`link-${l.id}`} accessibilityRole="button"
      accessibilityLabel={`${l.title ?? shortLabel(l.shortUrl)}, ${l.clicks} clicks`} accessibilityHint="Shares the link. Long press opens where it goes."
      style={({ pressed }) => [st.row, !last && st.sep, pressed && { backgroundColor: colors.hover }, !l.enabled && { opacity: 0.55 }]}>
      <TintIcon icon="link" color={colors.brand} size={40} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={font.headline} numberOfLines={1}>{l.title ?? shortLabel(l.url)}</Text>
        <Text style={{ color: colors.brand, fontSize: 13 }} numberOfLines={1}>{shortLabel(l.shortUrl)}</Text>
      </View>
      <View style={{ alignItems: "flex-end" }}>
        <Text style={{ fontSize: 17, fontWeight: "600", color: colors.fg, fontVariant: ["tabular-nums"] }}>{l.clicks.toLocaleString("en-AU")}</Text>
        <Text style={[font.tiny]}>clicks</Text>
      </View>
      <Icon name="send" size={16} color={colors.subtle} />
    </Pressable>
  );
}

const ms = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: space.lg, gap: space.md },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  input: {
    color: colors.fg, fontSize: 15, minHeight: 44, paddingHorizontal: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated,
  },
});
