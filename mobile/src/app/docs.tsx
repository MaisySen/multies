import { useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, Button, EmptyState, Icon, Loading } from "@/components/ui";
import { useSession } from "@/lib/session";
import { useOffline } from "@/lib/offline";
import { tick } from "@/lib/haptics";
import { noAccess, treeRows, type TreeRow } from "@/lib/docs";
import { openWebPath, plainProblem, useDocTree } from "@/lib/docs-queries";
import { colors, space } from "@/theme";

/**
 * M1: Docs on the phone. The workspace's pages as the web's tree (folders are pages with pages inside), a search over
 * titles, and a native read only reader. Workspace members only: the server answers the tree only to them.
 */
export default function Docs() {
  const insets = useSafeAreaInsets();
  const { me } = useSession();
  const member = !!me?.organization;
  const tree = useDocTree(member);
  const offline = useOffline();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [pulling, setPulling] = useState(false);
  const term = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const visible = treeRows(tree.data?.tree ?? [], { open, query: term });
    // treeRows keeps ancestors for a tree view. In search, show each path with its matching title.
    return term ? visible.filter((r) => r.title.toLowerCase().includes(term)) : visible;
  }, [tree.data, open, term]);

  if (!member) return <EmptyState icon="lock" title="No access to Docs" body="Docs are for members of a workspace. Ask an admin to invite you." />;
  if (tree.isPending) return <Loading label="Loading docs" rows={8} variant="task" />;
  if (tree.error && !tree.data) {
    return noAccess(tree.error)
      ? <EmptyState icon="lock" title="No access to Docs" body="You don't have access to this workspace's docs." />
      : <EmptyState icon="alert-circle" title="Couldn't load docs" body={plainProblem(tree.error)} action={<Button label="Try again" variant="secondary" onPress={() => tree.refetch()} testID="docs-retry" />} />;
  }

  const toggle = (id: string) => { tick(); setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }); };
  const refresh = async () => { setPulling(true); try { await tree.refetch(); } finally { setPulling(false); } };
  const total = tree.data?.count ?? 0;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm }}>
        <View style={st.field}>
          <Icon name="search" size={20} color={colors.subtle} />
          <TextInput value={query} onChangeText={setQuery} placeholder="Search page titles" placeholderTextColor={colors.subtle} selectionColor={colors.brand}
            accessibilityLabel="Search page titles" autoCapitalize="none" autoCorrect={false} returnKeyType="search" style={st.input} testID="docs-search" />
          {query ? (
            <Pressable onPress={() => setQuery("")} accessibilityRole="button" accessibilityLabel="Clear search" style={st.toggle} testID="docs-search-clear">
              <Icon name="x" size={18} color={colors.subtle} />
            </Pressable>
          ) : null}
        </View>
      </View>
      {offline ? <Banner text="Offline. Showing the docs last loaded." /> : null}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.id}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} tintColor={colors.subtle} />}
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl * 2, flexGrow: 1 }}
        ListHeaderComponent={rows.length ? <Text style={st.count}>{term ? `${rows.length} matching` : `${total} ${total === 1 ? "page" : "pages"}`}</Text> : undefined}
        ListEmptyComponent={term
          ? <EmptyState icon="search" title="No matching pages" body={`No page title has "${query.trim()}". Global search also looks inside pages.`} />
          : <EmptyState icon="file-text" title="No docs yet" body="Pages made on the web show here, ready to read." action={<Button label="Open Docs on the web" variant="secondary" onPress={() => openWebPath("/app/docs")} testID="docs-web" />} />}
        renderItem={({ item, index }) => <DocRow r={item} first={index === 0} searching={!!term} open={open.has(item.id)} onToggle={() => toggle(item.id)} />}
        ListFooterComponent={tree.data?.truncated ? <Text style={st.foot}>Showing the first {total} pages. Open Docs on the web to see the rest.</Text> : undefined}
      />
    </View>
  );
}

function DocRow({ r, first, searching, open, onToggle }: { r: TreeRow; searching: boolean; first: boolean; open: boolean; onToggle: () => void }) {
  const indent = searching ? 0 : Math.min(r.depth, 5) * 18;
  const openDoc = () => router.push({ pathname: r.kind === "table" ? "/table/[id]" : "/doc/[id]", params: { id: r.id } });
  return (
    <View style={[st.row, !first && st.sepTop]}>
      <Pressable onPress={openDoc} accessibilityRole="button"
        accessibilityLabel={`${r.title}${r.kind === "whiteboard" ? ", whiteboard" : r.kind === "table" ? ", table" : ""}${r.path.length ? `, in ${r.path.join(", ")}` : ""}`} testID={`doc-row-${r.id}`}
        style={({ pressed }) => [st.main, { paddingLeft: space.lg + indent }, pressed && { backgroundColor: colors.hover }]}>
        <Icon name={r.kind === "whiteboard" ? "edit-3" : r.kind === "table" ? "columns" : r.hasChildren ? "layers" : "file-text"} size={20} color={colors.subtle} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.fg, fontSize: 17 }} numberOfLines={2}>{r.title}</Text>
          {searching && r.path.length > 0 ? <Text style={{ color: colors.muted, fontSize: 14 }} numberOfLines={2}>{r.path.join(" / ")}</Text> : null}
        </View>
      </Pressable>
      {searching ? null : r.hasChildren ? (
        <Pressable onPress={onToggle} accessibilityRole="button" accessibilityLabel={`${open ? "Hide" : "Show"} pages in ${r.title}`} accessibilityState={{ expanded: open }}
          style={st.toggle} testID={`doc-toggle-${r.id}`}>
          <Icon name={open ? "chevron-down" : "chevron-right"} size={18} color={colors.subtle} />
        </Pressable>
      ) : <View style={st.toggle} />}
    </View>
  );
}

const st = StyleSheet.create({
  field: { flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 48, borderRadius: 12, paddingLeft: space.md, paddingRight: space.xs, backgroundColor: colors.elevated },
  input: { flex: 1, color: colors.fg, fontSize: 17, minHeight: 48 },
  count: { color: colors.subtle, fontSize: 13, marginHorizontal: space.xl, marginTop: space.sm, marginBottom: 7 },
  row: { flexDirection: "row", alignItems: "center", backgroundColor: colors.surface },
  main: { flex: 1, minHeight: 48, flexDirection: "row", alignItems: "center", gap: space.md, paddingRight: space.sm, paddingVertical: space.sm },
  toggle: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  sepTop: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.lineStrong },
  foot: { color: colors.subtle, fontSize: 13, marginHorizontal: space.xl, marginTop: space.md },
});
