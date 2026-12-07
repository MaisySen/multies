/**
 * MPAR5: Docs Plus Link Library. Browse saved web bookmarks, search, save new links, share, or remove.
 */
import { useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Icon, IconButton, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Sheet } from "@/components/mpar3-ui";
import { m4s } from "@/components/m4-ui";
import { useLinkLibrary } from "@/lib/mpar5-queries";
import { openWeb } from "@/lib/web-open";
import { success, tick, warning } from "@/lib/haptics";
import { colors, font, radius, space, TOUCH } from "@/theme";

export default function LinkLibraryScreen() {
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");
  const q = useLinkLibrary(search);
  const [addOpen, setAddOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");

  const header = (
    <ScreenHeader
      title="Link Library"
      right={
        <IconButton icon="plus" label="Save link" onPress={() => setAddOpen(true)} testID="lib-add-open" />
      }
    />
  );

  if (q.isError) {
    return (
      <View style={m4s.screen} testID="link-library-error">
        {header}
        <Problem q={q} what="Link Library" testID="link-library" />
      </View>
    );
  }

  const links = q.data ?? [];

  const saveNew = () => {
    const cleanUrl = url.trim();
    if (!cleanUrl) return;
    tick();
    q.save.mutate(
      { url: cleanUrl, title: title.trim() || undefined, note: note.trim() || undefined },
      {
        onSuccess: () => {
          success();
          setAddOpen(false);
          setUrl("");
          setTitle("");
          setNote("");
        },
        onError: (e) => Alert.alert("Couldn't save link", e.message),
      },
    );
  };

  return (
    <View style={m4s.screen} testID="link-library-screen">
      {header}
      <View style={{ paddingHorizontal: space.lg, paddingBottom: space.sm }}>
        <View style={st.searchRow}>
          <Icon name="search" size={16} color={colors.subtle} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search saved links or tags"
            placeholderTextColor={colors.subtle}
            style={{ flex: 1, color: colors.fg, fontSize: 15, paddingVertical: 8 }}
            testID="lib-search-input"
          />
          {search ? (
            <Pressable
              onPress={() => setSearch("")}
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              testID="lib-search-clear"
              style={st.clearBtn}
            >
              <Icon name="x" size={16} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { tick(); q.refetch(); }} tintColor={colors.brand} />}
      >
        {q.isPending ? (
          <Loading label="Loading links" rows={4} variant="task" />
        ) : !links.length ? (
          <EmptyState
            icon="link"
            title="No saved links"
            body="Save helpful references, docs, and articles for your team."
            action={<Button label="Save link" icon="plus" onPress={() => setAddOpen(true)} testID="lib-empty-add" />}
          />
        ) : (
          links.map((item) => (
            <View key={item.id} testID={`lib-item-${item.id}`}>
            <Card style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                <Text style={[font.headline, { flex: 1 }]} numberOfLines={2}>{item.title || item.url}</Text>
                {item.clipped ? <Badge label="Clipped" tone="brand" /> : null}
              </View>
              <Text style={{ color: colors.brand, fontSize: 13 }} numberOfLines={1}>{item.url}</Text>
              {item.note ? <Text style={font.small}>{item.note}</Text> : null}
              {item.tags.length ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {item.tags.slice(0, 4).map((t) => <Badge key={t} label={t} />)}
                </View>
              ) : null}
              <View style={{ flexDirection: "row", gap: 12, marginTop: 4 }}>
                <Pressable onPress={() => openWeb(item.url)} accessibilityRole="button" hitSlop={6} style={st.rowAction}>
                  <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 14 }}>Open</Text>
                </Pressable>
                <Pressable onPress={() => { tick(); void Share.share({ message: item.url, url: item.url }).catch(() => {}); }} accessibilityRole="button" hitSlop={6} style={st.rowAction}>
                  <Text style={{ color: colors.fg, fontWeight: "600", fontSize: 14 }}>Share</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    warning();
                    Alert.alert("Delete saved link?", item.title || item.url, [
                      { text: "Cancel", style: "cancel" },
                      {
                        text: "Delete",
                        style: "destructive",
                        onPress: () => q.remove.mutate(item.id, { onError: (e) => Alert.alert("Couldn't remove link", e.message) }),
                      },
                    ]);
                  }}
                  accessibilityRole="button"
                  hitSlop={6}
                  style={st.rowAction}
                >
                  <Text style={{ color: colors.bad, fontWeight: "600", fontSize: 14 }}>Delete</Text>
                </Pressable>
              </View>
            </Card>
            </View>
          ))
        )}
      </ScrollView>

      <Sheet
        visible={addOpen}
        title="Save link to library"
        onClose={() => setAddOpen(false)}
        footer={<Button label="Save link" onPress={saveNew} loading={q.save.isPending} disabled={!url.trim()} testID="lib-new-submit" />}
        testID="lib-sheet"
      >
        <TextInput value={url} onChangeText={setUrl} placeholder="https://..." placeholderTextColor={colors.subtle}
          accessibilityLabel="Link URL" autoCapitalize="none" keyboardType="url" style={st.input} testID="lib-new-url" />
        <TextInput value={title} onChangeText={setTitle} placeholder="Title (optional)" placeholderTextColor={colors.subtle}
          accessibilityLabel="Link title" style={st.input} testID="lib-new-title" />
        <TextInput value={note} onChangeText={setNote} placeholder="Note for team (optional)" placeholderTextColor={colors.subtle}
          accessibilityLabel="Team note" style={st.input} testID="lib-new-note" />
      </Sheet>
    </View>
  );
}

const st = StyleSheet.create({
  searchRow: {
    flexDirection: "row", alignItems: "center", gap: space.sm,
    backgroundColor: colors.elevated, borderRadius: radius.md, paddingHorizontal: space.md, minHeight: TOUCH,
  },
  clearBtn: { minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center", marginRight: -space.sm },
  rowAction: { minHeight: 44, justifyContent: "center", paddingHorizontal: 4 },
  input: {
    color: colors.fg, fontSize: 15, minHeight: 44, paddingHorizontal: space.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.elevated,
  },
});
