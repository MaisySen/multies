import { useMemo, useState } from "react";
import { Alert, FlatList, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, EmptyState, Loading } from "@/components/ui";
import { ListHeader, Problem, ScreenHeader } from "@/components/m3-ui";
import { useFormResponses, useToggleForm } from "@/lib/m3-queries";
import { useSession } from "@/lib/session";
import { responseAnswers, type FormResponses } from "@/lib/m3";
import { noAccess, notFoundErr } from "@/lib/contacts-queries";
import { shareContent } from "@/lib/quick-actions";
import { openWeb } from "@/lib/web-open";
import { useWebEditor } from "@/lib/use-web-editor";
import { timeAgo } from "@/lib/format";
import { colors, font, radius, space } from "@/theme";

type Response = FormResponses["responses"][number];

export default function FormResponsesScreen() {
  const { id, name, url } = useLocalSearchParams<{ id: string; name?: string; url?: string }>();
  const insets = useSafeAreaInsets();
  const q = useFormResponses(id);
  const role = useSession().me?.organization?.role;
  const toggle = useToggleForm();
  const edit = useWebEditor(q.refetch);
  const [expanded, setExpanded] = useState<string | null>(null);
  const rows = useMemo(() => {
    // New submissions can shift offsets between fetches.
    const byId = new Map<string, Response>();
    for (const page of q.data?.pages ?? []) {
      for (const row of page.responses) if (!byId.has(row.id)) byId.set(row.id, row);
    }
    return Array.from(byId.values());
  }, [q.data]);
  const header = <ScreenHeader title={name || "Responses"} back="Forms" fallbackRoute="/forms" />;
  if (!id) return <EmptyState icon="alert-circle" title="Missing form link" body="Choose a form to see responses."
    action={<Button label="Go to Forms" onPress={() => router.replace("/forms")} />} />;
  if (q.isPending) return <View style={{ flex: 1, backgroundColor: colors.bg }}>{header}<Loading label="Loading responses" rows={5} variant="task" /></View>;
  if (q.isError && (!q.data || noAccess(q.error) || notFoundErr(q.error))) {
    return <View style={{ flex: 1, backgroundColor: colors.bg }} testID="form-error">{header}<Problem q={q} what="Responses" testID="form" /></View>;
  }
  const first = q.data!.pages[0];
  const paused = first.enabled === false;
  const toggleLabel = paused ? "Resume form" : "Pause form";
  const changeLink = () => Alert.alert(`${toggleLabel}?`, paused
    ? "The same link will work again. Closing dates and submission limits still apply."
    : "People with the link won’t be able to submit. Existing responses stay here.", [
    { text: "Cancel", style: "cancel" },
    { text: toggleLabel, onPress: () => toggle.mutate({ id, enabled: paused }, {
      onError: error => Alert.alert("Couldn’t change the form", noAccess(error)
        ? "Only workspace admins can change the link." : "Check your connection and try again."),
    }) },
  ]);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="form-screen">{header}
      <FlatList data={rows} keyExtractor={r => r.id} extraData={expanded} initialNumToRender={5}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.md }}
        refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()}
        ListHeaderComponent={<View style={{ paddingTop: space.md, gap: space.sm }}>
          {paused && <Text accessibilityRole="alert" style={font.body}>Form paused. The link is off.</Text>}
          {!paused && typeof url === "string" && /^https:\/\//.test(url) &&
            <Button label="Share form link" icon="link" variant="secondary" onPress={() => void shareContent({ link: url })} testID="form-share" />}
          {typeof first.enabled === "boolean" && (role === "admin" || role === "owner") &&
            <Button label={toggleLabel} variant="secondary" loading={toggle.isPending} onPress={changeLink} testID="form-toggle" />}
          <Button label="Edit in Forms Studio" icon="external-link" variant="ghost" testID="form-edit-studio"
            onPress={() => void edit(() => openWeb(`/app/forms/${encodeURIComponent(id)}/edit`))} />
          {q.isRefetchError && <Text accessibilityRole="alert" style={font.body}>Couldn’t refresh responses. Pull down to retry.</Text>}
          {!!rows.length && <ListHeader title="Responses" right={`${rows.length} of ${first.total}`} />}
        </View>}
        ListEmptyComponent={<EmptyState icon="inbox" title="No responses yet" body={paused
          ? "The form isn’t accepting responses." : "Responses show here as soon as someone sends the form."} />}
        renderItem={({ item }) => {
          const all = responseAnswers(item, first.fields);
          const open = expanded === item.id;
          const more = all.length > 3 || all.some(a => a.value.length > 200);
          return (
            <View testID={`response-${item.id}`} style={{ backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.sm }}>
              <Text style={font.tiny}>{timeAgo(item.createdAt)}</Text>
              {!all.length && <Text style={font.body}>No answers provided</Text>}
              {(open ? all : all.slice(0, 3)).map(a => (
                <View key={a.id} style={{ gap: 2 }}>
                  <Text style={[font.tiny, { color: colors.muted }]}>{a.label}</Text>
                  <Text style={font.body} selectable>{!open && a.value.length > 200 ? a.value.slice(0, 200) + "…" : a.value}</Text>
                </View>
              ))}
              {item.reviewContactId && <>
                <Text style={font.small}>This email matches an existing contact. Review the match before scheduling a follow-up.</Text>
                <Button label="Review duplicate" testID={`response-review-contact-${item.id}`}
                  onPress={() => router.push({ pathname: "/contacts", params: { review: item.reviewContactId! } })} />
              </>}
              {item.contactId && !item.reviewContactId && <Button label="Open contact" testID={`response-contact-${item.id}`}
                onPress={() => router.push({ pathname: "/contact/[id]", params: { id: item.contactId! } })} />}
              <Button label="Review on web" variant="ghost" testID={`response-review-${item.id}`}
                onPress={() => void edit(() => openWeb(`/app/forms/${encodeURIComponent(id)}/edit?tab=results&response=${encodeURIComponent(item.id)}`))} />
              {more && <Button label={open ? "Show less" : "View full response"} variant="ghost"
                onPress={() => setExpanded(open ? null : item.id)} testID={`expand-${item.id}`} />}
            </View>
          );
        }}
        ListFooterComponent={q.hasNextPage ? <Button label={q.isFetchNextPageError ? "Retry loading older responses" : "Load older responses"}
          loading={q.isFetchingNextPage} disabled={q.isFetching} onPress={() => void q.fetchNextPage()} variant="secondary" testID="form-older" /> : undefined} />
    </View>
  );
}
