/**
 * MPAR4: Workspace AI (Ask) screen on the phone.
 * Multi-turn conversations across mail, tasks, docs, tables, chat, deals, and helpdesk,
 * with linked source citations, human-approved Action Preview Cards, and Save as Doc.
 */
import { type ComponentRef, useRef, useState } from "react";
import { ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Banner, Button, Card, EmptyState, Icon, Loading } from "@/components/ui";
import { IconFrame, MotionEntrance, SpringPressable, TypingWave } from "@/components/motion";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { useOffline } from "@/lib/offline";
import { useSession } from "@/lib/session";
import { tr } from "@/i18n";
import { tick } from "@/lib/haptics";
import { openWeb } from "@/lib/web-open";
import { colors, font, radius, space } from "@/theme";
import { askSourceNativeRoute, cleanQuestion, proposalStatusLabel, type AskMessage, type AskMode, type AskRecord } from "@/lib/mpar4";
import { PrivateActions, PrivateLibrary, VoiceNote } from "@/components/maisy-library";
import { AskRecordPicker } from "@/components/ask-record-picker";
import { useAskActions, useAskState, useAskThread, useAskThreads } from "@/lib/mpar4-queries";

export default function AskScreen() {
  const insets = useSafeAreaInsets();
  const history = useRef<ComponentRef<typeof ScrollView>>(null);
  const awaitingReply = useRef<Set<string> | null>(null);
  const offline = useOffline();
  const { me } = useSession();
  const state = useAskState();
  const threads = useAskThreads();
  const [threadId, setThreadId] = useState<string | null>(null);
  const [freshChat, setFreshChat] = useState(false);
  const [records, setRecords] = useState<AskRecord[]>([]);
  const [picking, setPicking] = useState(false);
  const [selectedMode, setMode] = useState<AskMode>("workspace");
  const mode = state.data?.lookupOnly ? "local" : selectedMode;
  const [question, setQuestion] = useState("");
  const [optimisticQuestion, setOptimisticQuestion] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const activeThreadId = freshChat ? null : threadId ?? threads.data?.[0]?.id ?? null;
  const activeThread = useAskThread(activeThreadId);
  const actions = useAskActions();

  const header = (
    <ScreenHeader
      title={tr("m.mpar4.ask_title")}
      right={
        <Pressable
          onPress={() => {
            tick();
            setRecords([]);
            setFreshChat(true);
            setThreadId(null);
            setStatusNotice(null);
          }}
          accessibilityRole="button"
          accessibilityLabel={tr("m.mpar4.ask_new_chat")}
          testID="ask-new-chat"
          style={({ pressed }) => [st.headerBtn, pressed && { opacity: 0.6 }]}
        >
          <Icon name="plus" size={18} color={colors.brand} />
          <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 15 }}>{tr("m.mpar4.ask_new_chat")}</Text>
        </Pressable>
      }
    />
  );

  if (!me?.organization) {
    return (
      <View style={st.screen} testID="ask-screen">
        {header}
        <EmptyState icon="lock" title="Workspace AI is for members" body="Sign in to a workspace to ask questions across your items." />
      </View>
    );
  }
  if (state.isPending) {
    return (
      <View style={st.screen} testID="ask-screen">
        {header}
        <Loading label="Loading Workspace AI" rows={5} variant="task" />
      </View>
    );
  }
  if (state.isError) {
    return (
      <View style={st.screen} testID="ask-error">
        {header}
        <Problem q={state} what="Workspace AI" testID="ask" />
      </View>
    );
  }

  const s = state.data;
  if (!s.available) {
    return (
      <View style={st.screen} testID="ask-unavailable">
        {header}
        <EmptyState
          icon="sparkle"
          title="Workspace AI is turned off"
          body={s.reason || "An admin can enable Workspace AI and connect a model key in Settings."}
          action={s.canEnable ? <Button label="Open AI settings" variant="secondary" onPress={() => router.push("/ai-control" as never)} /> : undefined}
        />
      </View>
    );
  }

  const cap = s.usage?.cap ?? s.usage?.limit;
  const left = s.usage?.left ?? s.usage?.remaining;
  const blocked = mode !== "local" && s.routing?.source !== "own_key" && !!s.usage?.reached;
  const missing = mode === "selected" && (!s.selectionMax || !records.length);
  const send = async (textOverride?: string) => {
    if (actions.ask.isPending || offline || blocked || missing) return;
    const res = cleanQuestion(textOverride ?? question);
    if (!res.ok) {
      setFormError(res.error);
      return;
    }
    setFormError(null);
    setStatusNotice(null);
    Keyboard.dismiss();
    awaitingReply.current = new Set(messages.map(m => m.id));
    setOptimisticQuestion(res.text);
    if (!textOverride) setQuestion("");
    try {
      const reply = await actions.ask.mutateAsync({
        question: res.text, threadId: activeThreadId, mode,
        ...(mode === "selected" ? { records: records.map(({type,id}) => ({type,id})) } : {}),
      });
      if (reply.message?.status === "limit" || !reply.thread.id) {
        awaitingReply.current = null;
        setFormError(reply.message?.answer || "Daily limit reached. Try Local lookup.");
        setQuestion(res.text);
        return;
      }
      setFreshChat(false);
      setRecords([]);
      setThreadId(reply.thread.id);
    } catch (e) {
      awaitingReply.current = null;
      setFormError(e instanceof Error ? e.message : "Could not send question.");
      if (!textOverride) setQuestion(res.text);
    } finally {
      setOptimisticQuestion(null);
    }
  };

  const openSource = (url: string) => {
    const n = askSourceNativeRoute(url);
    if (n) router.push(n as never);
    else openWeb(url);
  };

  const messages: AskMessage[] = activeThread.data?.messages ?? [];
  const previous = messages[messages.length - 1];
  const modeOptions = [
    ["workspace", "Workspace"], ["local", "Local lookup"], ["selected", "Selected records"], ["message", "Text only"],
  ] as const;
  const prompts = [...(s.prompts?.builtIn ?? []), ...(s.prompts?.mine ?? [])].slice(0, 6);

  return (
    <KeyboardAvoidingView style={st.screen} behavior={Platform.OS === "android" ? "height" : "padding"} testID="ask-screen">
      {header}
      <ScrollView ref={history} style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xl }}>
        {offline ? <Banner text="You are offline. Workspace AI needs a connection." /> : null}
        {statusNotice ? <Banner tone="ok" icon="check-circle" text={statusNotice} /> : null}

        <View style={st.metaRow}>
          <PrivateLibrary onOpenChat={id => {
            setFreshChat(false);
            setRecords([]);
            setThreadId(id);
          }} />
          <Badge label={s.routing?.provider ? `${s.routing.provider}` : "Workspace AI"} tone="brand" icon="sparkle" />
          {mode !== "local" && s.routing?.source !== "own_key" && cap != null && left != null
            ? <Text style={font.tiny} testID="ask-usage">{`${left} of ${cap} left today`}</Text> : null}
        </View>

        {threads.data?.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
            {threads.data.map((t) => {
              const selected = t.id === activeThreadId;
              return (
                <Pressable
                  key={t.id}
                  onPress={() => {
                    tick();
                    setFreshChat(false);
                    setRecords([]);
                    setThreadId(t.id);
                  }}
                  testID={`ask-thread-${t.id}`}
                  style={[st.chip, selected && st.chipActive]}
                >
                  <Text style={[st.chipText, selected && { color: colors.brand }]} numberOfLines={1}>
                    {t.title}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {mode === "workspace" && !messages.length && !optimisticQuestion && prompts.length ? (
          <View style={{ gap: space.sm }} testID="ask-prompts">
            <Text style={[font.tiny, { color: colors.subtle, fontWeight: "700", letterSpacing: 0.7 }]}>TRY ASKING</Text>
            {prompts.map((p, idx) => (
              <MotionEntrance key={p.id} index={idx}>
                <SpringPressable onPress={() => void send(p.text)} scaleTo={0.98} accessibilityRole="button" style={st.promptCard} testID={`ask-prompt-${p.id}`}>
                  <IconFrame icon="sparkle" tone="brand" size={32} />
                  <View style={{ flex: 1 }}>
                    <Text style={font.headline}>{p.title}</Text>
                    <Text style={font.small} numberOfLines={2}>
                      {p.text}
                    </Text>
                  </View>
                  <Icon name="chevron-right" size={16} color={colors.subtle} />
                </SpringPressable>
              </MotionEntrance>
            ))}
          </View>
        ) : null}

        {messages.map((m, idx) => (
          <View key={m.id} onLayout={event => {
            if (!awaitingReply.current || awaitingReply.current.has(m.id) || idx !== messages.length - 1) return;
            awaitingReply.current = null;
            history.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - space.sm), animated: false });
          }}>
          <MotionEntrance index={idx}>
          <Card style={{ padding: space.md, gap: space.sm }}>
            <View style={st.questionBubble}>
              <Text style={[font.headline, { color: colors.brandHover }]}>{m.question}</Text>
            </View>
            {m.mode && <Text style={font.tiny}>{m.mode === "local" ? "Local lookup · No model" : m.mode === "selected" ? "Selected records" : "Text only"}</Text>}
            <Text style={font.body} testID={`ask-answer-${m.id}`}>
              {m.answer}
            </Text>

            {m.sources.some(src => m.mode === "selected" || src.cited !== false) ? (
              <View style={st.sourcesWrap}>
                {m.sources.filter(src => m.mode === "selected" || src.cited !== false).map((src) => (
                  <Pressable key={`${src.type}_${src.id}`} onPress={() => openSource(src.url)} style={st.sourceChip} testID={`ask-source-${src.id}`}>
                    <Text style={[font.tiny, { color: colors.brand, fontWeight: "600" }]}>{`[${src.n}] ${src.title}${m.mode === "selected" ? src.cited ? " · Cited" : " · Uncited" : ""}`}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {(m.proposals ?? []).map((p) => {
              const applyingProposal = actions.applyProposal.isPending && actions.applyProposal.variables?.id === p.id;
              const dismissingProposal = actions.dismissProposal.isPending && actions.dismissProposal.variables === p.id;
              const proposalBusy = actions.applyProposal.isPending || actions.dismissProposal.isPending;
              const high = p.impactTier === "high" || p.highImpact === true;
              const receipt = typeof p.receipt === "string" ? p.receipt : p.receipt?.summary;
              const result = typeof p.receipt === "object" ? p.receipt?.resultUrl : p.resultUrl;
              const apply = (confirmed: boolean) => actions.applyProposal.mutate(
                { id: p.id, ...(confirmed ? { confirmed: true } : {}) },
                { onError: (e) => Alert.alert("Couldn't apply change", e.message) },
              );
              return (
              <View key={p.id} style={st.proposalCard} testID={`ask-proposal-${p.id}`}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.sm }}>
                  <Text style={[font.headline, { flex: 1 }]}>{p.title}</Text>
                  <Badge label={proposalStatusLabel(p.status)} tone={p.status === "applied" ? "ok" : p.status === "dismissed" ? "neutral" : "warn"} />
                </View>
                <Text style={font.small}>{p.summary}</Text>
                {p.warning ? <Text style={{ color: colors.warn }}>{p.warning}</Text> : null}
                {receipt ? <Text style={[font.tiny, { color: colors.ok }]}>{receipt}</Text> : null}
                {result?.startsWith("/app/") ? <Button label="Open result" variant="secondary" onPress={() => openSource(result)} /> : null}
                {p.status === "pending" ? (
                  <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.xs }}>
                    <Button
                      label={tr("m.mpar4.ask_apply")}
                      onPress={() => {
                        if (proposalBusy) return;
                        if (!high) { apply(false); return; }
                        Alert.alert("Confirm this change", [p.title, p.summary, p.warning].filter(Boolean).join("\n\n"), [
                          { text: "Cancel", style: "cancel" },
                          { text: "Confirm and apply", onPress: () => apply(true) },
                        ]);
                      }}
                      loading={applyingProposal}
                      disabled={proposalBusy}
                      style={{ flex: 1 }}
                      testID={`ask-proposal-apply-${p.id}`}
                    />
                    <Button
                      label={tr("m.mpar4.ask_dismiss")}
                      variant="secondary"
                      onPress={() => {
                        if (proposalBusy) return;
                        actions.dismissProposal.mutate(p.id, { onError: (e) => Alert.alert("Couldn't dismiss proposal", e.message) });
                      }}
                      loading={dismissingProposal}
                      disabled={proposalBusy}
                      testID={`ask-proposal-dismiss-${p.id}`}
                    />
                  </View>
                ) : null}
              </View>
              );
            })}

            {m.cards.map((c) => {
              const applyingCard = actions.applyCard.isPending && actions.applyCard.variables?.id === c.id;
              const dismissingCard = actions.dismissCard.isPending && actions.dismissCard.variables === c.id;
              const cardBusy = applyingCard || dismissingCard;
              return (
              <View key={c.id} style={st.proposalCard} testID={`ask-card-${c.id}`}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.sm }}>
                  <Text style={[font.headline, { flex: 1 }]}>{c.label ?? c.title}</Text>
                  <Badge label={proposalStatusLabel(c.status)} tone={c.status === "applied" ? "ok" : "neutral"} />
                </View>
                {c.detail ? <Text style={font.small}>{c.detail}</Text> : null}
                {c.status === "pending" ? (
                  <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.xs }}>
                    <Button
                      label={c.actionLabel || tr("m.mpar4.ask_apply")}
                      onPress={() => {
                        if (cardBusy) return;
                        actions.applyCard.mutate({ id: c.id }, { onError: (e) => Alert.alert("Couldn't apply action", e.message) });
                      }}
                      loading={applyingCard}
                      disabled={cardBusy}
                      style={{ flex: 1 }}
                      testID={`ask-card-apply-${c.id}`}
                    />
                    <Button
                      label={tr("m.mpar4.ask_dismiss")}
                      variant="secondary"
                      onPress={() => {
                        if (cardBusy) return;
                        actions.dismissCard.mutate(c.id, { onError: (e) => Alert.alert("Couldn't dismiss card", e.message) });
                      }}
                      loading={dismissingCard}
                      disabled={cardBusy}
                      testID={`ask-card-dismiss-${c.id}`}
                    />
                  </View>
                ) : null}
              </View>
              );
            })}

            <PrivateActions message={m} model={!s.lookupOnly} />
            {m.status !== "restricted" && <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              {(() => {
                const savingDoc = actions.saveToDoc.isPending && actions.saveToDoc.variables?.messageId === m.id;
                return (
                  <Pressable
                    onPress={async () => {
                      if (savingDoc) return;
                      const share = await new Promise<boolean>(resolve => Alert.alert("Save as a shared doc?",
                        "Everyone in the workspace may see this answer, including private details. Save privately to keep it to yourself.",
                        [{ text: "Cancel", style: "cancel", onPress: () => resolve(false) }, { text: "Save shared doc", onPress: () => resolve(true) }]));
                      if (!share) return;
                      try {
                        await actions.saveToDoc.mutateAsync({ messageId: m.id, share: true });
                        setStatusNotice("Saved to Docs.");
                      } catch (e) {
                        setFormError(e instanceof Error ? e.message : "Could not save doc.");
                      }
                    }}
                    disabled={savingDoc}
                    accessibilityRole="button"
                    accessibilityLabel={tr("m.mpar4.ask_save_doc")}
                    accessibilityState={{ disabled: savingDoc, busy: savingDoc }}
                    testID={`ask-save-doc-${m.id}`}
                    style={({ pressed }) => [st.saveDocBtn, savingDoc && { opacity: 0.55 }, pressed && !savingDoc && { opacity: 0.6 }]}
                  >
                    {savingDoc ? <ActivityIndicator size="small" color={colors.brand} /> : <Icon name="file-text" size={14} color={colors.brand} />}
                    <Text style={{ color: colors.brand, fontSize: 13, fontWeight: "600" }}>{tr("m.mpar4.ask_save_doc")}</Text>
                  </Pressable>
                );
              })()}
            </View>}
          </Card>
          </MotionEntrance>
          </View>
        ))}

        {optimisticQuestion ? (
          <MotionEntrance index={0} offset={8}>
            <Card style={{ padding: space.md, gap: space.sm }}>
              <View testID="ask-optimistic-turn" style={{ gap: space.sm }}>
                <View style={st.questionBubble}>
                  <Text style={[font.headline, { color: colors.brandHover }]}>{optimisticQuestion}</Text>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                  <TypingWave />
                  <Text style={font.small}>Thinking...</Text>
                </View>
              </View>
            </Card>
          </MotionEntrance>
        ) : null}
      </ScrollView>

      <View style={[st.composer, { paddingBottom: Math.max(space.md, insets.bottom) }]}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
          {modeOptions.filter(([id]) => (!s.lookupOnly || id === "local") && (id !== "selected" || !!s.selectionMax)).map(([id, label]) => (
            <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: mode === id }}
              testID={`ask-mode-${id}`} disabled={actions.ask.isPending}
              style={[st.chip, { minHeight: 44, justifyContent: "center" }, mode === id && st.chipActive]}
              onPress={() => { if (id !== mode) setRecords([]); setMode(id); setFormError(null); if (id === "selected") setPicking(true); }}>
              <Text style={[st.chipText, mode === id && { color: colors.brand }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
        {mode === "selected" && !!s.selectionMax && <>
          <Pressable accessibilityRole="button" testID="ask-record-edit" disabled={actions.ask.isPending}
            style={{ minHeight: 44, justifyContent: "center" }} onPress={() => setPicking(true)}>
            <Text style={{ color: colors.brand }} numberOfLines={1}>{records.length ? `Edit (${records.length}) · ${records.map(r => r.title).join(", ")}` : "Choose records"}</Text>
          </Pressable>
          {picking && <AskRecordPicker initial={records} limit={s.selectionMax} close={() => setPicking(false)}
            recent={previous?.status !== "restricted" && (previous?.mode === "local" || previous?.mode === "selected")
              ? previous.sources : undefined}
            save={items=>{setRecords(items);setPicking(false);}}/>}
        </>}
        {blocked && <Text style={font.small}>Daily limit reached. Local lookup is still available.</Text>}
        {mode !== "workspace" && <Text style={font.tiny}>{mode === "local"
          ? "Search Multies without a model. Results stay in history."
          : mode === "selected" ? "Only the selected excerpts and this message. Clears after sending."
          : "Only this message goes to the model. Saved in history."}</Text>}
        {mode !== "local" && !offline && <VoiceNote onText={text => setQuestion(q => [q, text].filter(Boolean).join("\n"))} />}
        {formError ? <Text style={{ color: colors.bad, fontSize: 13 }}>{formError}</Text> : null}
        <View style={{ flexDirection: "row", gap: space.sm, alignItems: "center" }}>
          <TextInput
            value={question}
            onChangeText={setQuestion}
            placeholder={mode === "local" ? "Try My overdue tasks" : mode === "selected" ? "Ask about these records" : mode === "message" ? "Paste text and instructions" : tr("m.mpar4.ask_placeholder")}
            placeholderTextColor={colors.subtle}
            accessibilityLabel={tr("m.mpar4.ask_placeholder")}
            style={st.input}
            returnKeyType="send"
            onSubmitEditing={() => void send()}
            testID="ask-input"
          />
          <Button
            label={tr("m.mpar4.ask_send")}
            onPress={() => void send()}
            loading={actions.ask.isPending}
            disabled={offline || blocked || missing}
            testID="ask-send"
            style={{ minHeight: 44, paddingHorizontal: space.md }}
          />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  headerBtn: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, paddingHorizontal: space.xs },
  metaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  chip: { paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, maxWidth: 220 },
  chipActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
  chipText: { fontSize: 13, color: colors.muted, fontWeight: "500" },
  promptCard: { flexDirection: "row", alignItems: "center", gap: space.md, backgroundColor: colors.surface, padding: space.md, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line },
  questionBubble: { backgroundColor: colors.brandSoft, padding: space.sm, borderRadius: radius.md },
  sourcesWrap: { flexDirection: "row", flexWrap: "wrap", gap: space.xs },
  sourceChip: { backgroundColor: colors.brandSoft, paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill },
  proposalCard: { backgroundColor: colors.elevated, padding: space.md, borderRadius: radius.md, gap: 4, borderWidth: 1, borderColor: colors.lineStrong },
  saveDocBtn: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingHorizontal: space.sm },
  composer: { backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.line, paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.xs },
  input: { flex: 1, minHeight: 44, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.bg, color: colors.fg, paddingHorizontal: space.md, fontSize: 15 },
});
