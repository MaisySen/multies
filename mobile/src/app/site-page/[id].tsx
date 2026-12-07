/**
 * MPAR4: Site page detail, metadata editor, and publish/unpublish controls on the phone.
 */
import { useEffect, useState } from "react";
import { Alert, ScrollView, Share, StyleSheet, Switch, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, Field, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tr } from "@/i18n";
import { siteBlockSummary, sitePageStatus } from "@/lib/mpar4";
import { useSiteActions, useSitePage } from "@/lib/mpar4-queries";
import { colors, font, space } from "@/theme";

export default function SitePageDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const q = useSitePage(id || "");
  const actions = useSiteActions();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [commentsOn, setCommentsOn] = useState(true);
  const [membersCanView, setMembersCanView] = useState(true);

  useEffect(() => {
    if (!q.data) return;
    setTitle(q.data.page.title);
    setDescription(q.data.page.description);
    setCommentsOn(q.data.page.commentsOn);
    setMembersCanView(q.data.page.membersCanView);
  }, [q.data]);

  const header = <ScreenHeader title={q.data?.page.title ?? "Site page"} />;
  if (q.isPending) {
    return (
      <View style={st.screen} testID="site-page-detail">
        {header}
        <Loading label="Loading page" rows={5} variant="task" />
      </View>
    );
  }
  if (q.isError) {
    return (
      <View style={st.screen} testID="site-page-error">
        {header}
        <Problem q={q} what="Site page" testID="site-page" />
      </View>
    );
  }

  const { page, site } = q.data;
  const status = sitePageStatus(page);
  const canEdit = !!site?.canEdit;
  const busy = actions.publishPage.isPending || actions.unpublishPage.isPending || actions.savePage.isPending;

  return (
    <View style={st.screen} testID="site-page-detail">
      {header}
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}>
        <Card style={{ padding: space.md, gap: space.sm }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Badge label={status} tone={status === "published" ? "ok" : status === "scheduled" ? "warn" : "neutral"} />
            <Text style={font.small}>{`${page.views} views`}</Text>
          </View>
          {page.url ? (
            <Button label="Share live page" variant="secondary" onPress={() => void Share.share({ url: page.url!, message: page.url! })} />
          ) : null}
          {canEdit ? (
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <Button
                label={tr("m.mpar4.sites_publish")}
                onPress={() => actions.publishPage.mutate(page.id, { onError: (e) => Alert.alert("Couldn't publish page", e.message) })}
                loading={actions.publishPage.isPending}
                disabled={busy}
                style={{ flex: 1 }}
                testID="site-publish-btn"
              />
              {status === "published" ? (
                <Button
                  label={tr("m.mpar4.sites_unpublish")}
                  variant="secondary"
                  onPress={() => actions.unpublishPage.mutate(page.id, { onError: (e) => Alert.alert("Couldn't unpublish page", e.message) })}
                  loading={actions.unpublishPage.isPending}
                  disabled={busy}
                  style={{ flex: 1 }}
                  testID="site-unpublish-btn"
                />
              ) : null}
            </View>
          ) : null}
        </Card>

        {canEdit ? (
          <Card style={{ padding: space.md, gap: space.sm }}>
            <Field label="Title" value={title} onChangeText={setTitle} testID="site-page-title-input" />
            <Field label="Description" value={description} onChangeText={setDescription} multiline testID="site-page-desc-input" />
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={font.body}>Allow visitor comments</Text>
              <Switch value={commentsOn} onValueChange={setCommentsOn} accessibilityLabel="Allow visitor comments" />
            </View>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={font.body}>Members can preview draft</Text>
              <Switch value={membersCanView} onValueChange={setMembersCanView} accessibilityLabel="Members can preview draft" />
            </View>
            <Button
              label="Save draft"
              onPress={() =>
                actions.savePage.mutate(
                  { id: page.id, title, description, commentsOn, membersCanView },
                  {
                    onSuccess: () => Alert.alert("Saved", "Draft changes saved."),
                    onError: (e) => Alert.alert("Couldn't save draft", e.message),
                  },
                )
              }
              loading={actions.savePage.isPending}
              disabled={busy}
              testID="site-save-draft-btn"
            />
          </Card>
        ) : null}

        <Card style={{ padding: space.md, gap: space.xs }}>
          <Text style={font.headline}>Page blocks</Text>
          {page.blocks.map((b) => (
            <Text key={b.id} style={font.small}>
              {siteBlockSummary(b)}
            </Text>
          ))}
        </Card>
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
});
