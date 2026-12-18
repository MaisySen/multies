/**
 * M3 (1.10.11): Forms on the phone (was a web page). Each form with its responses count and last response; tap to read
 * the responses. Building a form stays on the web for now.
 */
import { useRef, useState } from "react";
import { FlatList, RefreshControl, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GroupRow, InsetCell, g } from "@/components/grouped";
import { Button, EmptyState, Loading } from "@/components/ui";
import { SearchBox } from "@/components/m1-work";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { useForms } from "@/lib/m3-queries";
import { openWeb } from "@/lib/web-open";
import { useWebEditor } from "@/lib/use-web-editor";
import { timeAgo } from "@/lib/format";
import { colors, space } from "@/theme";

export function formSub(f: { enabled: boolean; submitCount: number; lastSubmitAt: string | null }, now = Date.now()): string {
  const n = `${f.submitCount} ${f.submitCount === 1 ? "response" : "responses"}`;
  if (!f.enabled) return `Closed · ${n}`;
  return f.lastSubmitAt ? `${n} · last ${timeAgo(f.lastSubmitAt, now)}` : n;
}

export default function Forms() {
  const insets = useSafeAreaInsets();
  const q = useForms();
  const edit = useWebEditor(q.refetch);
  const [search, setSearch] = useState("");
  const list = useRef<FlatList<NonNullable<typeof q.data>["forms"][number]>>(null);
  const onSearch = (value: string) => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
    setSearch(value);
  };
  const header = <ScreenHeader title="Forms" />;
  if (q.isPending) return <View style={{ flex: 1, backgroundColor: colors.bg }}>{header}<Loading label="Loading forms" rows={5} variant="task" /></View>;
  if (q.isError) return <View style={{ flex: 1, backgroundColor: colors.bg }} testID="forms-error">{header}<Problem q={q} what="Forms" testID="forms" /></View>;
  const forms = q.data?.forms ?? [];
  const term = search.trim().toLowerCase();
  const matches = term ? forms.filter((f) => f.name.toLowerCase().includes(term) || f.description?.toLowerCase().includes(term)) : forms;
  const web = <Button label="Open Forms on the web" variant="secondary" onPress={() => void edit(() => openWeb("/app/forms"))} testID="forms-web" />;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID={forms.length ? "forms-screen" : "forms-empty"}>{header}
      {forms.length > 0 && <SearchBox value={search} onChange={onSearch} label="Search forms" placeholder="Search by name or description" testID="forms-search" />}
      <FlatList
        ref={list}
        data={matches}
        windowSize={7}
        keyExtractor={(f) => f.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, paddingTop: space.lg, paddingBottom: insets.bottom + space.xl }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { q.refetch(); }} tintColor={colors.muted} />}
        ListHeaderComponent={term && matches.length ? <Text style={g.header} accessibilityRole="header">{matches.length} of {forms.length}</Text> : undefined}
        ListEmptyComponent={!forms.length ? (
          <EmptyState icon="list" title="No forms yet" body="Create forms on the web. Read your team's responses here." action={web} />
        ) : (
          <EmptyState icon="search" title="No matching forms" body="Try another name or description."
            action={<Button label="Clear search" variant="secondary" onPress={() => onSearch("")} testID="forms-reset" />} />
        )}
        renderItem={({ item: f, index }) => {
          const description = formSub(f);
          return (
            <InsetCell index={index} count={matches.length}>
              <GroupRow testID={`form-${f.id}`} label={f.name} sub={description} hint={description} icon="list" tile={f.enabled ? "indigo" : "gray"} chevron
                onPress={() => router.push({ pathname: "/form/[id]", params: { id: f.id, name: f.name, url: f.url } })} />
            </InsetCell>
          );
        }}
        ListFooterComponent={forms.length ? <View style={{ marginHorizontal: space.lg, marginTop: space.lg }}>{web}</View> : undefined}
      />
    </View>
  );
}
