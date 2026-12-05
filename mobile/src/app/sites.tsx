/**
 * MPAR4: Workspace Sites hub on the phone (pages, pending comments moderation, and 30-day stats).
 */
import { useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { GlassPill, Hero } from "@/components/m4-ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tr } from "@/i18n";
import { tick } from "@/lib/haptics";
import { openInApp } from "@/lib/web-open";
import { sitePageStatus } from "@/lib/mpar4";
import { useSite, useSiteActions, useSiteComments, useSitePages, useSiteStats } from "@/lib/mpar4-queries";
import { colors, font, radius, space } from "@/theme";

type Tab = "pages" | "comments" | "stats";

export default function SitesScreen() {
  const insets = useSafeAreaInsets();
  const siteQ = useSite();
  const hasSite = !!siteQ.data?.site;
  const pagesQ = useSitePages(hasSite);
  const commentsQ = useSiteComments("pending", hasSite);
  const statsQ = useSiteStats(hasSite);
  const actions = useSiteActions();
  const [tab, setTab] = useState<Tab>("pages");
  const [newPageTitle, setNewPageTitle] = useState("");
  const [siteName, setSiteName] = useState("");
  const [siteSlug, setSiteSlug] = useState("");

  const header = <ScreenHeader title={tr("m.mpar4.sites_title")} />;
  if (siteQ.isPending) {
    return (
      <View style={st.screen} testID="sites-screen">
        {header}
        <Loading label="Loading site" rows={4} variant="task" />
      </View>
    );
  }
  if (siteQ.isError) {
    return (
      <View style={st.screen} testID="sites-error">
        {header}
        <Problem q={siteQ} what="Sites" testID="sites" />
      </View>
    );
  }

  const s = siteQ.data.site;
  if (!s) {
    return (
      <View style={st.screen} testID="sites-empty">
        {header}
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md }}>
          <EmptyState icon="globe" title="No site yet" body="Start your workspace site to publish pages and collect moderated comments." />
          {siteQ.data.canStart ? (
            <Card style={{ padding: space.md, gap: space.sm }}>
              <TextInput value={siteName} onChangeText={setSiteName} placeholder="Site name" placeholderTextColor={colors.subtle} style={st.input} testID="site-start-name" />
              <TextInput value={siteSlug} onChangeText={setSiteSlug} placeholder={siteQ.data.suggestedSlug} placeholderTextColor={colors.subtle} autoCapitalize="none" style={st.input} testID="site-start-slug" />
              <Button
                label="Start site"
                onPress={() =>
                  actions.startSite.mutate(
                    { name: siteName || siteQ.data.orgName || "Our Site", slug: siteSlug || siteQ.data.suggestedSlug },
                    { onError: (e) => Alert.alert("Couldn't start site", e.message) },
                  )
                }
                testID="site-start-btn"
              />
            </Card>
          ) : null}
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={st.screen} testID="sites-screen">
      {header}
      <View style={st.tabs}>
        {([
          ["pages", tr("m.mpar4.sites_pages")],
          ["comments", tr("m.mpar4.sites_comments")],
          ["stats", tr("m.mpar4.sites_stats")],
        ] as const).map(([k, label]) => (
          <Pressable
            key={k}
            onPress={() => {
              tick();
              setTab(k);
            }}
            testID={`sites-tab-${k}`}
            style={[st.tab, tab === k && st.tabActive]}
          >
            <Text style={[st.tabText, tab === k && st.tabTextActive]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={pagesQ.isRefetching} onRefresh={() => { pagesQ.refetch(); commentsQ.refetch(); statsQ.refetch(); }} tintColor={colors.brand} />}
      >
        <View style={{ padding: space.lg }}>
          <Hero title={s.name} subtitle={s.url} testID="sites-hero">
            <GlassPill icon="external-link" label="Open site" onPress={() => void openInApp(s.url)} />
            <GlassPill icon="send" label="Share" onPress={() => void Share.share({ url: s.url, message: s.url })} />
          </Hero>
        </View>

        {tab === "pages" ? (
          <View style={{ gap: space.md }}>
            {s.canEdit ? (
              <View style={{ paddingHorizontal: space.lg, flexDirection: "row", gap: space.sm }}>
                <TextInput value={newPageTitle} onChangeText={setNewPageTitle} placeholder="New page title" placeholderTextColor={colors.subtle} style={[st.input, { flex: 1 }]} testID="site-new-page-title" />
                <Button
                  label="Add page"
                  onPress={async () => {
                    if (!newPageTitle.trim()) return;
                    try {
                      const created = await actions.createPage.mutateAsync({ title: newPageTitle.trim() });
                      setNewPageTitle("");
                      router.push({ pathname: "/site-page/[id]", params: { id: created.page.id } });
                    } catch (e) {
                      Alert.alert("Couldn't add page", e instanceof Error ? e.message : "Try again.");
                    }
                  }}
                  testID="site-new-page-btn"
                />
              </View>
            ) : null}
            <InsetGroup header={tr("m.mpar4.sites_pages")} testID="sites-pages-list">
              {(pagesQ.data ?? []).map((p) => (
                <GroupRow
                  key={p.id}
                  icon="file-text"
                  tile={sitePageStatus(p) === "published" ? "green" : "gray"}
                  label={p.title}
                  sub={`/${p.slug}  ·  ${p.views} views`}
                  value={sitePageStatus(p)}
                  onPress={() => router.push({ pathname: "/site-page/[id]", params: { id: p.id } })}
                  testID={`site-page-row-${p.id}`}
                />
              ))}
            </InsetGroup>
          </View>
        ) : null}

        {tab === "comments" ? (
          <View style={{ paddingHorizontal: space.lg, gap: space.md }} testID="sites-comments-panel">
            {(commentsQ.data ?? []).length ? (
              (commentsQ.data ?? []).map((c) => (
                <View key={c.id} testID={`site-comment-${c.id}`}>
                  <Card style={{ padding: space.md, gap: space.sm }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={font.headline}>{c.name}</Text>
                      <Badge label={c.pageTitle || "Page"} tone="neutral" />
                    </View>
                    <Text style={font.body}>{c.body}</Text>
                    <View style={{ flexDirection: "row", gap: space.sm }}>
                      <Button label="Approve" onPress={() => actions.moderateComment.mutate({ id: c.id, status: "approved" }, { onError: (e) => Alert.alert("Couldn't approve comment", e.message) })} style={{ flex: 1 }} testID={`site-cmt-approve-${c.id}`} />
                      <Button label="Reject" variant="danger" onPress={() => actions.moderateComment.mutate({ id: c.id, status: "rejected" }, { onError: (e) => Alert.alert("Couldn't reject comment", e.message) })} style={{ flex: 1 }} testID={`site-cmt-reject-${c.id}`} />
                    </View>
                  </Card>
                </View>
              ))
            ) : (
              <EmptyState icon="message-circle" title="No pending comments" body="Comments waiting for approval show here." />
            )}
          </View>
        ) : null}

        {tab === "stats" ? (
          <View style={{ paddingHorizontal: space.lg, gap: space.md }} testID="sites-stats-panel">
            <Card style={{ padding: space.md, gap: 4 }}>
              <Text style={font.small}>Views in last 30 days</Text>
              <Text style={font.largeTitle}>{String(statsQ.data?.totalViews ?? 0)}</Text>
            </Card>
            {(statsQ.data?.pages ?? []).map((p) => (
              <Card key={p.id} style={{ padding: space.md, flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={font.headline}>{p.title}</Text>
                <Text style={font.small}>{`${p.views} views`}</Text>
              </Card>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  tabs: { flexDirection: "row", marginHorizontal: space.lg, backgroundColor: colors.elevated, borderRadius: radius.md, padding: 3, gap: 3 },
  tab: { flex: 1, minHeight: 38, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  tabActive: { backgroundColor: colors.surface },
  tabText: { fontSize: 13, fontWeight: "500", color: colors.muted },
  tabTextActive: { color: colors.fg, fontWeight: "600" },
  input: { minHeight: 42, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, color: colors.fg, paddingHorizontal: space.md },
});
