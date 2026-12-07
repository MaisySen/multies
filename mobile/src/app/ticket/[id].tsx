/**
 * MPAR4: Ticket detail screen on the phone (status/priority triage, SLA status,
 * macros, mail thread handoff or web chat reply/internal note, and requester history).
 */
import { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tr } from "@/i18n";
import { tick } from "@/lib/haptics";
import { copyToClipboard, showQuickToast } from "@/lib/quick-actions";
import { openWeb } from "@/lib/web-open";
import {
  slaBadge,
  TICKET_PRIORITIES,
  type HelpdeskMacro,
  type TicketPriority,
  type TicketStatus,
} from "@/lib/mpar4";
import {
  useHelpdeskActions,
  useHelpdeskMacros,
  useHelpdeskTicket,
  useHelpdeskWebThread,
} from "@/lib/mpar4-queries";
import { colors, radius, space, TOUCH } from "@/theme";

const PRIORITY_TONE: Record<TicketPriority, "neutral" | "brand" | "warn" | "bad"> = {
  low: "neutral",
  normal: "brand",
  high: "warn",
  urgent: "bad",
};

const ALL_TICKET_STATUSES = ["open", "pending", "on_hold", "solved"] as const;
const STATUS_LABELS: Record<string, string> = {
  open: "open",
  pending: "pending",
  on_hold: "on hold",
  solved: "solved",
};

type ServerMacroStep =
  | { type: "status"; status: string }
  | { type: "priority"; priority: string }
  | { type: "assign"; to: string }
  | { type: "note"; text: string }
  | { type: "reply"; text?: string; snippetId?: string };

function macroSubtitle(m: HelpdeskMacro & { steps?: ServerMacroStep[] }): string {
  if (m.steps?.length) {
    return m.steps
      .map((s) => {
        if (s.type === "reply") return s.text?.trim() || "Insert reply";
        if (s.type === "note") return `Note: ${s.text}`;
        if (s.type === "status") return `Status: ${STATUS_LABELS[s.status] ?? s.status}`;
        if (s.type === "priority") return `Priority: ${s.priority}`;
        return s.to === "me" ? "Assign to me" : s.to === "none" ? "Unassign" : "Assign";
      })
      .join(" · ");
  }
  return m.replyText ?? (m.status ? `Set status: ${STATUS_LABELS[m.status] ?? m.status}` : "Apply macro");
}

export default function TicketDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const ticketQ = useHelpdeskTicket(id ?? "");
  const ticket = ticketQ.data?.ticket;
  const isMail = ticket?.kind === "mail";
  const isWeb = ticket?.kind === "web";
  const isChat = ticket?.kind === "chat";
  const webQ = useHelpdeskWebThread(id ?? "", isWeb);
  const macrosQ = useHelpdeskMacros();
  const actions = useHelpdeskActions(id);
  const [replyText, setReplyText] = useState("");
  const [asNote, setAsNote] = useState(false);
  const [macroReply, setMacroReply] = useState<string | null>(null);

  const header = (
    <ScreenHeader
      title={ticket ? `Ticket #${ticket.number}` : tr("m.mpar4.helpdesk_title")}
    />
  );

  if (ticketQ.isPending) {
    return (
      <View style={st.screen} testID="ticket-detail-screen">
        {header}
        <Loading label="Loading ticket" rows={5} variant="task" />
      </View>
    );
  }
  if (ticketQ.isError || !ticket) {
    return (
      <View style={st.screen} testID="ticket-detail-error">
        {header}
        <Problem q={ticketQ} what="Ticket" testID="ticket" />
      </View>
    );
  }

  const sla = slaBadge(ticket.sla);
  const ticketBusy = actions.patchTicket.isPending || actions.runMacro.isPending;

  const sendWebReply = () => {
    const clean = replyText.trim();
    if (!clean || actions.replyWeb.isPending) return;
    actions.replyWeb.mutate(
      { text: clean, note: asNote },
      {
        onSuccess: () => {
          setReplyText("");
          setAsNote(false);
        },
        onError: (e) => showQuickToast(e.message || "Couldn't send reply", "bad"),
      },
    );
  };

  return (
    <KeyboardAvoidingView
      style={st.screen}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      testID="ticket-detail-screen"
    >
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl }}
        refreshControl={
          <RefreshControl
            refreshing={ticketQ.isRefetching || (isWeb && webQ.isRefetching)}
            onRefresh={() => {
              void ticketQ.refetch();
              if (isWeb) void webQ.refetch();
            }}
            tintColor={colors.brand}
          />
        }
      >
        <View style={st.summaryWrap}>
          <Card style={st.summaryCard}>
            <View style={st.rowBetween}>
              <Text style={st.subject} testID="ticket-subject">{ticket.subject}</Text>
              <Badge label={sla.label} tone={sla.tone} />
            </View>
            <Text style={st.meta}>
              {ticket.requester.name}
              {ticket.requester.email ? ` (${ticket.requester.email})` : ""}
              {` | ${ticket.kind.toUpperCase()}`}
            </Text>
            {ticket.snippet ? <Text style={st.snippet}>{ticket.snippet}</Text> : null}
            <View style={st.metaActions}>
              <Badge label={STATUS_LABELS[ticket.status] ?? ticket.status} tone={ticket.status === "solved" ? "ok" : "brand"} />
              <Badge label={ticket.priority} tone={PRIORITY_TONE[ticket.priority]} />
              {ticket.unread > 0 ? (
                <Pressable
                  disabled={actions.markRead.isPending}
                  onPress={() => {
                    if (actions.markRead.isPending) return;
                    tick();
                    actions.markRead.mutate(ticket.id, { onError: (e) => showQuickToast(e.message || "Couldn't mark read", "bad") });
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Mark read (${ticket.unread})`}
                  accessibilityState={{ disabled: actions.markRead.isPending, busy: actions.markRead.isPending }}
                  style={[st.inlineBtn, actions.markRead.isPending && { opacity: 0.5 }]}
                  testID="ticket-mark-read"
                >
                  <Text style={st.inlineBtnText}>Mark read ({ticket.unread})</Text>
                </Pressable>
              ) : null}
            </View>
          </Card>
        </View>

        <InsetGroup header="Status">
          <View style={st.pillRow}>
            {ALL_TICKET_STATUSES.map((s) => {
              const active = ticket.status === s;
              return (
                <Pressable
                  key={s}
                  disabled={ticketBusy}
                  onPress={() => {
                    if (ticketBusy) return;
                    tick();
                    actions.patchTicket.mutate({ status: s as TicketStatus }, { onError: (e) => showQuickToast(e.message || "Couldn't update status", "bad") });
                  }}
                  style={[st.pill, active && st.pillActive, ticketBusy && !active && { opacity: 0.55 }]}
                  accessibilityRole="button"
                  accessibilityLabel={STATUS_LABELS[s] ?? s}
                  accessibilityState={{ selected: active, disabled: ticketBusy }}
                  testID={`ticket-status-${s}`}
                >
                  <Text style={[st.pillText, active && st.pillTextActive]}>{STATUS_LABELS[s] ?? s}</Text>
                </Pressable>
              );
            })}
          </View>
        </InsetGroup>

        <InsetGroup header="Priority">
          <View style={st.pillRow}>
            {TICKET_PRIORITIES.map((p: TicketPriority) => {
              const active = ticket.priority === p;
              return (
                <Pressable
                  key={p}
                  disabled={ticketBusy}
                  onPress={() => {
                    if (ticketBusy) return;
                    tick();
                    actions.patchTicket.mutate({ priority: p }, { onError: (e) => showQuickToast(e.message || "Couldn't update priority", "bad") });
                  }}
                  style={[st.pill, active && st.pillActive, ticketBusy && !active && { opacity: 0.55 }]}
                  accessibilityRole="button"
                  accessibilityLabel={p}
                  accessibilityState={{ selected: active, disabled: ticketBusy }}
                  testID={`ticket-priority-${p}`}
                >
                  <Text style={[st.pillText, active && st.pillTextActive]}>{p}</Text>
                </Pressable>
              );
            })}
          </View>
        </InsetGroup>

        {(macrosQ.data?.length ?? 0) > 0 ? (
          <InsetGroup header="Macros">
            {macrosQ.data!.map((m) => (
              <View
                key={m.id}
                pointerEvents={ticketBusy ? "none" : "auto"}
                style={ticketBusy && actions.runMacro.variables !== m.id ? { opacity: 0.55 } : undefined}
              >
                <GroupRow
                  label={m.name}
                  sub={macroSubtitle(m)}
                  icon="zap"
                  tile="indigo"
                  right={actions.runMacro.isPending && actions.runMacro.variables === m.id ? <ActivityIndicator size="small" color={colors.brand} /> : undefined}
                  onPress={() => {
                    if (ticketBusy) return;
                    actions.runMacro.mutate(m.id, {
                      onSuccess: (res) => {
                        if (res.reply && isWeb) {
                          setReplyText(res.reply);
                          setAsNote(false);
                        } else if (res.reply) {
                          setMacroReply(res.reply);
                        }
                      },
                      onError: (e) => showQuickToast(e.message || "Couldn't apply macro", "bad"),
                    });
                  }}
                  testID={`ticket-macro-${m.id}`}
                />
              </View>
            ))}
          </InsetGroup>
        ) : null}

        {macroReply ? (
          <View style={st.summaryWrap}>
            <Card style={st.summaryCard}>
              <Text style={st.msgAuthor}>Macro reply text</Text>
              <Text style={st.msgBody}>{macroReply}</Text>
              <View style={st.modeRow}>
                <Button label="Copy reply" variant="secondary" onPress={() => void copyToClipboard(macroReply)} testID="ticket-macro-copy" />
                <Button label="Dismiss" variant="ghost" onPress={() => setMacroReply(null)} testID="ticket-macro-dismiss" />
              </View>
            </Card>
          </View>
        ) : null}

        {isMail ? (
          <InsetGroup header="Conversation">
            <GroupRow
              label="Open mail thread"
              sub="Read full thread and reply from Mail"
              icon="mail"
              tile="blue"
              onPress={() => router.push(`/thread/${ticket.refId}` as never)}
              testID="ticket-open-mail"
            />
          </InsetGroup>
        ) : isChat ? (
          <InsetGroup header="Conversation">
            <GroupRow
              label="Open chat conversation"
              sub="Read customer messages and reply on the web"
              icon="message-circle"
              tile="teal"
              onPress={() => void openWeb(`/app/inbox?conv=${encodeURIComponent(ticket.refId)}`)}
              testID="ticket-open-chat"
            />
          </InsetGroup>
        ) : (
          <InsetGroup header="Customer conversation">
            {webQ.isPending ? (
              <Loading label="Loading conversation" rows={3} variant="chat" />
            ) : webQ.isError ? (
              <View style={{ padding: space.md }}>
                <Problem q={webQ} what="Conversation" testID="ticket-web" />
              </View>
            ) : (webQ.data?.length ?? 0) === 0 ? (
              <View style={{ padding: space.md }}>
                <EmptyState icon="message-circle" title="No messages yet" body="Send a customer reply or internal note below." />
              </View>
            ) : (
              <View style={st.threadList}>
                {webQ.data!.map((msg) => {
                  const isNote = msg.sender === "note";
                  const isAgent = msg.sender === "agent";
                  return (
                    <View
                      key={msg.id}
                      style={[
                        st.msgBubble,
                        isNote ? st.msgNote : isAgent ? st.msgAgent : st.msgVisitor,
                      ]}
                      testID={`ticket-msg-${msg.id}`}
                    >
                      <Text style={st.msgAuthor}>
                        {msg.authorName || (isNote ? "Internal note" : isAgent ? "Agent" : ticket.requester.name)}
                      </Text>
                      <Text style={st.msgBody}>{msg.text}</Text>
                    </View>
                  );
                })}
              </View>
            )}
            <View style={st.composer}>
              <View style={st.modeRow}>
                <Pressable
                  onPress={() => setAsNote(false)}
                  style={[st.pill, !asNote && st.pillActive]}
                  testID="ticket-mode-reply"
                >
                  <Text style={[st.pillText, !asNote && st.pillTextActive]}>{tr("m.mpar4.helpdesk_reply")}</Text>
                </Pressable>
                <Pressable
                  onPress={() => setAsNote(true)}
                  style={[st.pill, asNote && st.pillActive]}
                  testID="ticket-mode-note"
                >
                  <Text style={[st.pillText, asNote && st.pillTextActive]}>{tr("m.mpar4.helpdesk_note")}</Text>
                </Pressable>
              </View>
              <TextInput
                value={replyText}
                onChangeText={setReplyText}
                placeholder={asNote ? "Write an internal note for teammates" : "Write a reply to the customer"}
                placeholderTextColor={colors.subtle}
                multiline
                style={st.input}
                testID="ticket-reply-input"
              />
              <Button
                label={asNote ? tr("m.mpar4.helpdesk_note") : tr("m.mpar4.helpdesk_reply")}
                onPress={sendWebReply}
                loading={actions.replyWeb.isPending}
                disabled={!replyText.trim()}
                testID="ticket-reply-send"
              />
            </View>
          </InsetGroup>
        )}

        {(ticketQ.data?.history?.length ?? 0) > 0 ? (
          <InsetGroup header="Requester history">
            {ticketQ.data!.history.map((h) => (
              <GroupRow
                key={h.id}
                label={`#${h.number} ${h.subject}`}
                value={h.status}
                icon="clock"
                onPress={() => router.push(`/ticket/${h.id}` as never)}
                testID={`ticket-history-${h.id}`}
              />
            ))}
          </InsetGroup>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  summaryWrap: { padding: space.lg, paddingBottom: space.sm },
  summaryCard: { padding: space.md, gap: space.xs },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: space.sm },
  subject: { flex: 1, fontSize: 18, fontWeight: "700", color: colors.fg },
  meta: { fontSize: 13, color: colors.muted },
  snippet: { fontSize: 15, color: colors.fg, marginTop: space.xs },
  metaActions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.xs, marginTop: space.xs },
  inlineBtn: { minHeight: TOUCH, justifyContent: "center", paddingHorizontal: space.sm },
  inlineBtnText: { color: colors.brand, fontSize: 13, fontWeight: "600" },
  pillRow: { flexDirection: "row", flexWrap: "wrap", gap: space.xs, padding: space.sm },
  pill: {
    minHeight: TOUCH,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.line,
  },
  pillActive: { backgroundColor: colors.brandSoft, borderColor: colors.brand },
  pillText: { fontSize: 14, fontWeight: "600", color: colors.muted },
  pillTextActive: { color: colors.brandHover },
  threadList: { padding: space.sm, gap: space.sm },
  msgBubble: { padding: space.sm, borderRadius: radius.md, gap: 4 },
  msgVisitor: { backgroundColor: colors.elevated },
  msgAgent: { backgroundColor: colors.brandSoft },
  msgNote: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  msgAuthor: { fontSize: 12, fontWeight: "700", color: colors.muted },
  msgBody: { fontSize: 15, color: colors.fg },
  composer: { padding: space.md, gap: space.sm, borderTopWidth: 1, borderTopColor: colors.line },
  modeRow: { flexDirection: "row", flexWrap: "wrap", gap: space.xs },
  input: {
    minHeight: 80,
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
