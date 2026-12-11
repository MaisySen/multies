import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, Button, EmptyState, Icon, Loading } from "@/components/ui";
import { g } from "@/components/grouped";
import { MessageRow } from "@/components/message-row";
import { useAgents, useOverview, useSearch, useTasks } from "@/lib/queries";
import { searchCache, useOffline } from "@/lib/offline";
import { kv } from "@/lib/kv";
import { pushRecent, readRecent, saveRecent } from "@/lib/recent-search";
import { tick } from "@/lib/haptics";
import { FEATURES } from "@/config";
import {
  TYPE_ICON, canSearch, choiceOf, cleanQuery, correctedLine, countsByChoice, itemLabel, phoneTarget, visibleChoices,
  type SearchGroup, type SearchItem, type TypeChoice,
} from "@/lib/global-search";
import { openWebPath, plainProblem, useGlobalSearch } from "@/lib/docs-queries";
import type { MessageSummary } from "@/api/types";
import { colors, space, TOUCH } from "@/theme";
import { tr } from "@/i18n";

/**
 * R36, M1: one search across everything the person can open, the same as the web's (mail, tasks, docs, chat, contacts,
 * files and notes where the workspace has them), typo tolerant as the server is. Type chips narrow it, results come
 * grouped with counts, and each opens its phone screen (or the web for kinds the phone has no screen for).
 * Recent searches stay on this phone. With no connection it searches the mail saved on the phone, as before.
 */
export default function Search() {
  const insets = useSafeAreaInsets();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [choice, setChoice] = useState<TypeChoice>("all");
  const [recent, setRecent] = useState<string[]>([]);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => { const t = setTimeout(() => setQ(cleanQuery(text)), 300); return () => clearTimeout(t); }, [text]);
  useEffect(() => { readRecent(kv()).then(setRecent); }, []);
  const offline = useOffline();
  const all = useGlobalSearch(q, "all", !offline);
  const one = useGlobalSearch(q, choice, !offline && choice !== "all");
  const res = choice === "all" ? all : one;
  const netDown = (e: unknown) => (e as { status?: number } | null)?.status === 0;
  // An older server without global search (404): search mail and the tasks on the phone, as before.
  const fallback = (all.error as { status?: number } | null)?.status === 404;
  const mailOnly = useSearch(fallback ? q : "");
  const agents = useAgents();
  const tasks = useTasks();
  const [cachedHits, setLocal] = useState<MessageSummary[] | null>(null);

  // No connection: search what's already on the phone.
  const wantLocal = canSearch(q) && (offline || netDown(all.error));
  // PRIV1b (P53): only mailboxes this person can still open (the overview; the saved one when it has not loaded).
  const boxes = useOverview().data;
  const boxIds = useMemo(() => boxes?.map((m) => m.id).join(","), [boxes]);
  useEffect(() => { if (wantLocal) searchCache(kv(), q, boxIds === undefined ? undefined : boxIds ? boxIds.split(",") : []).then(setLocal); }, [q, wantLocal, boxIds]);
  const local = wantLocal ? cachedHits : null;

  const remember = () => {
    const used = cleanQuery(text) || q;
    const next = pushRecent(recent, used);
    if (next !== recent) { setRecent(next); void saveRecent(kv(), next, used); }
  };
  const use = (s: string) => { tick(); setText(s); setQ(cleanQuery(s)); input.current?.blur(); };
  const clearRecent = () => { tick(); setRecent([]); saveRecent(kv(), []); };
  const pick = (c: TypeChoice) => { tick(); setChoice(c); };

  const groups: SearchGroup[] = res.data?.groups ?? [];
  const found = useMemo(() => (all.data?.groups ?? []).map((x) => x.type), [all.data]);
  const counts = useMemo(() => countsByChoice(all.data?.groups ?? []), [all.data]);
  const chips = visibleChoices(found, choice);
  const fixed = correctedLine(res.data);

  const open = (it: SearchItem) => {
    remember();
    const t = phoneTarget(it);
    if (t.kind === "screen") router.push({ pathname: t.pathname as never, params: t.params });
    else void openWebPath(t.path);
  };

  // The old screen's local task match, used only when the server has no global search.
  const taskHits = useMemo(() => {
    if (!fallback || !FEATURES.tasks || !canSearch(q)) return [];
    const n = q.toLowerCase();
    return (tasks.data ?? []).filter((t) => t.title.toLowerCase().includes(n) || t.ref.toLowerCase() === n).slice(0, 5);
  }, [fallback, tasks.data, q]);

  const body = () => {
    if (!canSearch(q)) {
      return recent.length ? (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingTop: space.sm, paddingBottom: insets.bottom + space.xxl }}>
          <View style={st.headRow}>
            <Text style={[g.header, { marginHorizontal: 0, marginBottom: 0, flex: 1 }]} accessibilityRole="header">{tr("m.search.recent")}</Text>
            <Pressable onPress={clearRecent} accessibilityRole="button" accessibilityLabel={tr("m.search.clear_recent_searches")} hitSlop={8} testID="recent-clear">
              <Text style={{ color: colors.brand, fontSize: 15 }}>{tr("m.search.clear")}</Text>
            </Pressable>
          </View>
          <View style={g.group}>
            {recent.map((r, i) => (
              <Pressable key={r} onPress={() => use(r)} accessibilityRole="button" accessibilityLabel={tr("m.search.search_for_r", { r: r })} testID={`recent-${i}`}
                style={({ pressed }) => [st.row, i > 0 && st.sepTop, pressed && { backgroundColor: colors.hover }]}>
                <Icon name="clock" size={18} color={colors.subtle} />
                <Text style={{ color: colors.fg, fontSize: 17, flex: 1 }} numberOfLines={1}>{r}</Text>
                <Icon name="corner-up-left" size={16} color={colors.subtle} />
              </Pressable>
            ))}
          </View>
        </ScrollView>
      ) : <EmptyState icon="search" title={tr("m.search.search_everything")} body={tr("m.search.type_at_least_two_letters_mail_tasks_docs_chat_a")} />;
    }
    // Offline, or the server has no global search: mail (and tasks) the old way.
    if (local || fallback) {
      const mail = local ?? mailOnly.data?.messages ?? [];
      if (!local && mailOnly.isPending && !taskHits.length) return <Loading label={tr("m.search.searching")} />;
      if (!mail.length && !taskHits.length) return <EmptyState icon="search" title={tr("m.search.no_matches")} body={tr("m.search.nothing_found_for_q_try_a_name_an_address_or_few", { q: q })} />;
      return (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl * 2 }}>
          {taskHits.length ? (
            <>
              <Group icon="check-square" title={tr("m.search.tasks")} count={taskHits.length} />
              <View style={g.group}>
                {taskHits.map((t, i) => (
                  <Pressable key={t.id} onPress={() => { remember(); router.push({ pathname: "/task/[id]", params: { id: t.id } }); }} accessibilityRole="button"
                    accessibilityLabel={tr("m.search.task_ref_title", { ref: t.ref, title: t.title })} testID={`search-task-${t.id}`}
                    style={({ pressed }) => [st.row, i > 0 && st.sepTop, pressed && { backgroundColor: colors.hover }]}>
                    <Icon name={t.status === "done" ? "check-circle" : "circle"} size={20} color={t.status === "done" ? colors.ok : colors.subtle} filled={t.status === "done"} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: colors.fg, fontSize: 16 }} numberOfLines={1}>{t.title}</Text>
                      <Text style={{ color: colors.subtle, fontSize: 13 }}>{t.ref}{t.statusName ? `, ${t.statusName}` : ""}</Text>
                    </View>
                    <Icon name="chevron-right" size={16} color={colors.subtle} />
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
          {mail.length ? (
            <>
              <Group icon="mail" title={tr("m.search.mail")} count={mail.length} />
              {mail.map((item) => <MessageRow key={item.id} m={item} agents={agents.data} onPress={() => { remember(); router.push({ pathname: "/thread/[id]", params: { id: item.id } }); }} />)}
            </>
          ) : null}
        </ScrollView>
      );
    }
    if (res.isPending) return <Loading label={tr("m.search.searching")} />;
    if (res.error && !res.data) {
      return <EmptyState icon="alert-circle" title={tr("m.search.search_didn_t_finish")} body={plainProblem(res.error, tr("m.search.search_didn_t_answer_try_again"))} action={<Button label={tr("m.search.try_again")} variant="secondary" onPress={() => res.refetch()} testID="search-retry" />} />;
    }
    if (!groups.length) return <EmptyState icon="search" title={tr("m.search.no_matches")} body={tr("m.search.nothing_found_for_q_choice_try_other_words_choic", { q: q, choice: choice !== "all" ? " in this type" : "", choice2: choice !== "all" ? " or All" : "" })} />;
    return (
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl * 2 }} testID="search-results">
        {fixed ? <Text style={st.fixed} testID="search-corrected">{fixed}</Text> : null}
        {res.data?.partial ? <Text style={st.fixed}>{tr("m.search.some_results_took_too_long_and_are_left_out_try")}</Text> : null}
        {groups.map((grp) => (
          <View key={grp.type}>
            <Group icon={TYPE_ICON[grp.type]} title={grp.label} count={grp.items.length} />
            <View style={g.group}>
              {grp.items.map((it, i) => (
                <Pressable key={`${it.type}-${it.id}`} onPress={() => open(it)} accessibilityRole="button" accessibilityLabel={itemLabel(it, grp.label)} testID={`search-${it.type}-${it.id}`}
                  style={({ pressed }) => [st.row, i > 0 && st.sepTop, pressed && { backgroundColor: colors.hover }]}>
                  <Icon name={TYPE_ICON[it.type]} size={20} color={colors.subtle} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colors.fg, fontSize: 16 }} numberOfLines={1}>{it.title || tr("m.search.untitled")}</Text>
                    {it.subtitle ? <Text style={{ color: colors.subtle, fontSize: 13 }} numberOfLines={1}>{it.subtitle}</Text> : null}
                    {it.snippet ? <Text style={{ color: colors.muted, fontSize: 14 }} numberOfLines={2}>{it.snippet}</Text> : null}
                  </View>
                  <Icon name={phoneTarget(it).kind === "web" ? "external-link" : "chevron-right"} size={16} color={colors.subtle} />
                </Pressable>
              ))}
            </View>
            {choice === "all" && choiceOf(grp.type) !== "all" && grp.items.length >= 5 ? (
              <Pressable onPress={() => pick(choiceOf(grp.type))} accessibilityRole="button" accessibilityLabel={tr("m.search.show_more_label", { label: grp.label })} style={st.more} testID={`search-more-${grp.type}`}>
                <Text style={{ color: colors.brand, fontSize: 15 }}>Show more {grp.label.toLowerCase()}</Text>
              </Pressable>
            ) : null}
          </View>
        ))}
      </ScrollView>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ paddingHorizontal: space.lg, paddingTop: space.md, paddingBottom: space.sm }}>
        <View style={st.field}>
          <Icon name="search" size={20} color={colors.subtle} />
          <TextInput ref={input} testID="search" value={text} onChangeText={setText} autoFocus placeholder={tr("m.search.mail_tasks_docs_people")}
            placeholderTextColor={colors.subtle} selectionColor={colors.brand} accessibilityLabel={tr("m.search.search")} returnKeyType="search" autoCapitalize="none" autoCorrect={false} onSubmitEditing={remember}
            style={st.input} />
          {text ? (
            <Pressable onPress={() => { tick(); setText(""); setQ(""); setChoice("all"); input.current?.focus(); }} accessibilityRole="button" accessibilityLabel={tr("m.search.clear_search")}
              style={st.clear} testID="search-clear">
              <Icon name="x" size={18} color={colors.subtle} />
            </Pressable>
          ) : null}
        </View>
      </View>
      {canSearch(q) && !local && !fallback && chips.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={st.chips} accessibilityRole="tablist" accessibilityLabel={tr("m.search.result_types")}>
          {chips.map((c) => {
            const n = c.id === "all" ? undefined : counts[c.id];
            const on = c.id === choice;
            return (
              <Pressable key={c.id} onPress={() => pick(c.id)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={n ? `${c.label}, ${n} results` : c.label}
                style={[st.chip, on && { backgroundColor: colors.brandSoft, borderColor: colors.brandLine }]} testID={`search-chip-${c.id}`}>
                <Text style={{ color: on ? colors.brandHover : colors.muted, fontWeight: "600", fontSize: 14 }}>{c.label}</Text>
                {n ? <Text style={{ color: on ? colors.brand : colors.subtle, fontSize: 13 }}>{n}{n >= 5 ? "+" : ""}</Text> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {!canSearch(q) ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={st.chips} testID="search-operator-hints">
          {["type:mail ", "type:task ", "type:doc ", "after:", "-draft"].map((op) => (
            <Pressable key={op} onPress={() => { tick(); setText((cur) => (cur ? `${cur.trimEnd()} ${op}` : op)); input.current?.focus(); }}
              style={st.chip} testID={`search-op-${op.trim().replace(/[^a-z0-9]/g, "")}`}>
              <Text style={{ color: colors.muted, fontSize: 13, fontWeight: "500" }}>{op.trim()}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {local ? <Banner text={tr("m.search.offline_searching_mail_saved_on_this_phone")} /> : null}
      {body()}
    </View>
  );
}

function Group({ icon, title, count }: { icon: (typeof TYPE_ICON)[keyof typeof TYPE_ICON]; title: string; count: number }) {
  return (
    <View style={[st.headRow, { marginTop: space.lg }]} accessibilityRole="header" accessibilityLabel={`${title}, ${count}`}>
      <Icon name={icon} size={15} color={colors.subtle} />
      <Text style={[g.header, { marginHorizontal: 0, marginBottom: 0, flex: 1 }]}>{title}</Text>
      <Text style={{ color: colors.subtle, fontSize: 13 }}>{count}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  field: { flexDirection: "row", alignItems: "center", gap: space.sm, height: 44, borderRadius: 12, paddingHorizontal: space.md, backgroundColor: colors.elevated },
  input: { flex: 1, color: colors.fg, fontSize: 17, height: 44 },
  clear: { minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center", marginRight: -space.sm },
  headRow: { flexDirection: "row", alignItems: "center", gap: 6, marginHorizontal: space.xl, marginBottom: 7 },
  row: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.sm, backgroundColor: colors.surface },
  sepTop: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.lineStrong },
  chips: { paddingHorizontal: space.lg, paddingBottom: space.sm, gap: space.sm },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: TOUCH, paddingHorizontal: space.md, borderRadius: TOUCH / 2, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.lineStrong, backgroundColor: colors.surface },
  fixed: { color: colors.subtle, fontSize: 14, marginHorizontal: space.xl, marginTop: space.md },
  more: { minHeight: 44, justifyContent: "center", marginHorizontal: space.xl },
});
