/**
 * MPAR4: Workspace Help Center management on the phone (public portal link,
 * article publish/draft toggles, and community Q&A moderation and answers).
 */
import { useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Loading } from "@/components/ui";
import { GlassPill, Hero } from "@/components/m4-ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tr } from "@/i18n";
import { tick } from "@/lib/haptics";
import { openInApp } from "@/lib/web-open";
import {
  useHelpCenter,
  useHelpCenterActions,
  useHelpCenterArticles,
  useHelpCenterQuestions,
} from "@/lib/mpar4-queries";
import { colors, radius, space, TOUCH } from "@/theme";

type Tab = "articles" | "questions";

export default function HelpCenterScreen() {
  const insets = useSafeAreaInsets();
  const hcQ = useHelpCenter();
  const articlesQ = useHelpCenterArticles();
  const questionsQ = useHelpCenterQuestions();
  const actions = useHelpCenterActions();
  const [tab, setTab] = useState<Tab>("articles");
  const [replyOpenId, setReplyOpenId] = useState<string | null>(null);
  const [answerText, setAnswerText] = useState("");

  const header = <ScreenHeader title={tr("m.mpar4.help_center_title")} />;

  if (hcQ.isPending) {
    return (
      <View style={st.screen} testID="help-center-screen">
        {header}
        <Loading label="Loading help center" rows={4} variant="task" />
      </View>
    );
  }
  if (hcQ.isError) {
    return (
      <View style={st.screen} testID="help-center-error">
        {header}
        <Problem q={hcQ} what="Help Center" testID="help-center" />
      </View>
    );
  }

  const info = hcQ.data;
  const articles = articlesQ.data ?? [];
  const questions = questionsQ.data ?? [];

  return (
    <KeyboardAvoidingView style={st.screen} behavior={Platform.OS === "ios" ? "padding" : undefined} testID="help-center-screen">
      {header}
      <View style={st.tabs}>
        {([
          ["articles", tr("m.mpar4.help_center_articles")],
          ["questions", tr("m.mpar4.help_center_questions")],
        ] as const).map(([k, label]) => (
          <Pressable
            key={k}
            onPress={() => {
              tick();
              setTab(k);
            }}
            style={[st.tabBtn, tab === k && st.tabBtnActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: tab === k }}
            testID={`hc-tab-${k}`}
          >
            <Text style={[st.tabText, tab === k && st.tabTextActive]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl }}
        refreshControl={
          <RefreshControl
            refreshing={hcQ.isRefetching || articlesQ.isRefetching || questionsQ.isRefetching}
            onRefresh={() => {
              void hcQ.refetch();
              void articlesQ.refetch();
              void questionsQ.refetch();
            }}
            tintColor={colors.brand}
          />
        }
      >
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
          <Hero
            title={info.name || tr("m.mpar4.help_center_title")}
            subtitle={info.on ? `${articles.length} articles, ${questions.length} community questions` : "Portal is currently offline"}
          >
            {info.url ? (
              <View style={st.heroActions}>
                <GlassPill
                  label="Open portal"
                  icon="external-link"
                  onPress={() => {
                    if (info.url) void openInApp(info.url);
                  }}
                  testID="hc-open-url"
                />
                <GlassPill
                  label="Share link"
                  icon="send"
                  onPress={() => {
                    if (info.url) void Share.share({ message: info.url, url: info.url });
                  }}
                  testID="hc-share-url"
                />
              </View>
            ) : null}
          </Hero>
        </View>

        {tab === "articles" ? (
          articlesQ.isPending ? (
            <Loading label="Loading articles" rows={4} variant="task" />
          ) : articlesQ.isError ? (
            <Problem q={articlesQ} what="Articles" testID="hc-articles" />
          ) : articles.length === 0 ? (
            <View style={{ padding: space.lg }}>
              <EmptyState icon="doc" title="No articles yet" body="Publish help articles on web to appear here." />
            </View>
          ) : (
            <View style={st.sectionWrap}>
              <Text style={st.sectionLabel}>{`${tr("m.mpar4.help_center_articles")} (${articles.length})`}</Text>
              {articles.map((a) => {
                const isPublished = a.status === "published";
                const articleBusy = actions.updateArticle.isPending && actions.updateArticle.variables?.id === a.id;
                return (
                  <Card key={a.id} style={st.itemCard}>
                    <View style={st.rowBetween}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={st.itemTitle} testID={`hc-article-${a.id}`}>{a.title}</Text>
                        <Text style={st.itemSub}>/{a.slug}{typeof a.views === "number" ? ` · ${a.views} views` : ""}</Text>
                      </View>
                      <Badge label={a.status} tone={isPublished ? "ok" : "neutral"} />
                    </View>
                    {a.summary ? <Text style={st.itemBody}>{a.summary}</Text> : null}
                    {info.canManage ? (
                      <View style={st.actionRow}>
                        <Button
                          label={isPublished ? tr("m.mpar4.sites_unpublish") : tr("m.mpar4.sites_publish")}
                          variant={isPublished ? "secondary" : "primary"}
                          loading={articleBusy}
                          disabled={articleBusy}
                          onPress={() =>
                            actions.updateArticle.mutate(
                              {
                                id: a.id,
                                status: isPublished ? "draft" : "published",
                              },
                              { onError: (e) => Alert.alert("Couldn't update article", e.message) },
                            )
                          }
                          testID={`hc-article-toggle-${a.id}`}
                        />
                      </View>
                    ) : null}
                  </Card>
                );
              })}
            </View>
          )
        ) : questionsQ.isPending ? (
          <Loading label="Loading questions" rows={4} variant="task" />
        ) : questionsQ.isError ? (
          <Problem q={questionsQ} what="Questions" testID="hc-questions" />
        ) : questions.length === 0 ? (
          <View style={{ padding: space.lg }}>
            <EmptyState icon="life-buoy" title="No questions yet" body="Customer Q&A submissions appear here for moderation and answers." />
          </View>
        ) : (
          <View style={st.sectionWrap}>
            <Text style={st.sectionLabel}>{`${tr("m.mpar4.help_center_questions")} (${questions.length})`}</Text>
            {questions.map((q) => {
              const answering = replyOpenId === q.id;
              const moderatingThis = actions.moderateQuestion.isPending && actions.moderateQuestion.variables?.id === q.id;
              const publishingThis = moderatingThis && actions.moderateQuestion.variables?.status === "published";
              const hidingThis = moderatingThis && actions.moderateQuestion.variables?.status === "hidden";
              return (
                <Card key={q.id} style={st.itemCard}>
                  <View style={st.rowBetween}>
                    <Text style={[st.itemTitle, { flex: 1 }]} testID={`hc-question-${q.id}`}>{q.title}</Text>
                    <Badge
                      label={q.status}
                      tone={q.status === "published" ? "ok" : q.status === "hidden" ? "bad" : "warn"}
                    />
                  </View>
                  <Text style={st.itemBody}>{q.body}</Text>
                  <Text style={st.itemSub}>
                    {q.answerCount ?? 0} answers{q.acceptedAnswerId ? " · Accepted" : ""}
                  </Text>
                  {info.canManage ? (
                    <View style={st.actionRow}>
                      {q.status !== "published" ? (
                        <Button
                          label="Publish"
                          loading={publishingThis}
                          disabled={moderatingThis}
                          onPress={() =>
                            actions.moderateQuestion.mutate(
                              { id: q.id, status: "published" },
                              { onError: (e) => Alert.alert("Couldn't publish question", e.message) },
                            )
                          }
                          testID={`hc-q-publish-${q.id}`}
                        />
                      ) : null}
                      {q.status !== "hidden" ? (
                        <Button
                          label="Hide"
                          variant="secondary"
                          loading={hidingThis}
                          disabled={moderatingThis}
                          onPress={() =>
                            actions.moderateQuestion.mutate(
                              { id: q.id, status: "hidden" },
                              { onError: (e) => Alert.alert("Couldn't hide question", e.message) },
                            )
                          }
                          testID={`hc-q-hide-${q.id}`}
                        />
                      ) : null}
                      <Button
                        label={answering ? "Cancel" : "Answer"}
                        variant="secondary"
                        onPress={() => {
                          setReplyOpenId(answering ? null : q.id);
                          setAnswerText("");
                        }}
                        testID={`hc-q-answer-open-${q.id}`}
                      />
                    </View>
                  ) : null}
                  {answering ? (
                    <View style={st.answerBox}>
                      <TextInput
                        value={answerText}
                        onChangeText={setAnswerText}
                        placeholder="Write an official answer"
                        placeholderTextColor={colors.subtle}
                        multiline
                        style={st.input}
                        testID={`hc-q-answer-input-${q.id}`}
                      />
                      <Button
                        label="Post answer"
                        onPress={() => {
                          const clean = answerText.trim();
                          if (!clean) return;
                          actions.answerQuestion.mutate(
                            { id: q.id, body: clean },
                            {
                              onSuccess: () => {
                                setReplyOpenId(null);
                                setAnswerText("");
                              },
                              onError: (e) => Alert.alert("Couldn't post answer", e.message),
                            },
                          );
                        }}
                        loading={actions.answerQuestion.isPending}
                        disabled={!answerText.trim()}
                        testID={`hc-q-answer-submit-${q.id}`}
                      />
                    </View>
                  ) : null}
                </Card>
              );
            })}
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  tabs: { flexDirection: "row", paddingHorizontal: space.lg, paddingVertical: space.xs, gap: space.xs },
  tabBtn: {
    flex: 1,
    minHeight: TOUCH,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.line,
  },
  tabBtnActive: { backgroundColor: colors.brandSoft, borderColor: colors.brand },
  tabText: { fontSize: 14, fontWeight: "600", color: colors.muted },
  tabTextActive: { color: colors.brandHover },
  heroActions: { flexDirection: "row", flexWrap: "wrap", gap: space.xs, marginTop: space.xs },
  sectionWrap: { paddingHorizontal: space.lg, paddingTop: space.md, gap: space.sm },
  sectionLabel: { fontSize: 12, fontWeight: "700", letterSpacing: 0.4, textTransform: "uppercase", color: colors.muted, paddingHorizontal: space.xs },
  itemCard: { padding: space.md, gap: space.xs },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: space.sm },
  itemTitle: { fontSize: 16, fontWeight: "700", color: colors.fg },
  itemSub: { fontSize: 12, color: colors.muted },
  itemBody: { fontSize: 14, color: colors.fg },
  actionRow: { flexDirection: "row", flexWrap: "wrap", gap: space.xs, marginTop: space.xs },
  answerBox: { gap: space.xs, marginTop: space.xs },
  input: {
    minHeight: 72,
    backgroundColor: colors.elevated,
    color: colors.fg,
    borderRadius: radius.md,
    padding: space.sm,
    fontSize: 15,
    textAlignVertical: "top",
    borderWidth: 1,
    borderColor: colors.line,
  },
});
