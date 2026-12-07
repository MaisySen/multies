import { useState } from "react";
import { Alert, Linking, Modal, Platform, Pressable, Share, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Clipboard from "expo-clipboard";
import { Avatar, Badge, Icon, IconButton, type IconName } from "@/components/ui";
import { API_BASE } from "@/config";
import { bytes } from "@/lib/format";
import { CHAT_FILES_PER_MESSAGE, linkStillGood, pickChatFiles, progressLabel, sendErrorText, toOutgoing, type OutgoingFile, type PickedFile } from "@/lib/chat-files";
import { useSession } from "@/lib/session";
import { encodeMentions, filterPeople, insertMention, linkLabel, mentionQuery, messageTime, parseCallMessage, plainText, segments } from "@/lib/chat";
import { classifyMultiesLink, extractMultiesJoinLinks } from "@/lib/linkify";
import { openMeeting } from "@/lib/meetings";
import type { ChatAttachment, ChatLink, ChatMessage, ChatPerson } from "@/api/types";
import { colors, font, radius, space, TOUCH } from "@/theme";
import { useReduceMotion } from "@/lib/motion";
import { success, thud, tick } from "@/lib/haptics";
import { openAppPath, openInApp } from "@/lib/web-open";
import { tr } from "@/i18n";

function linkIcon(type: ChatLink["type"]): IconName {
  if (type === "task") return "check-square";
  if (type === "thread") return "mail";
  if (type === "doc") return "file-text";
  if (type === "meeting") return "video";
  return "link";
}

/** Opens what a chip points at: native screen when supported, else signed in web view. */
export function openLink(l: ChatLink) {
  if (l.state) return;
  if (l.type === "task") router.push({ pathname: "/task/[id]", params: { id: l.id } });
  else if (l.type === "thread") router.push({ pathname: "/thread/[id]", params: { id: l.messageId ?? l.id } });
  else if (l.type === "doc") router.push({ pathname: "/doc/[id]", params: { id: l.id } });
  else if (l.type === "meeting") router.push({ pathname: "/meeting-notes/[id]", params: { id: l.id } });
  else if (l.type === "project") router.push({ pathname: "/tasks", params: { projectId: l.id } } as never);
  else if (l.url) void openAppPath(l.url);
}

/** Opens a URL tapped in chat: Multies calls in system browser, app routes natively/signed-in, external https in-app. */
export async function openChatUrl(href: string): Promise<void> {
  const m = classifyMultiesLink(href);
  if (m) {
    if (m.kind === "meeting" || m.kind === "room" || m.kind === "guest-meeting" || m.kind === "public-room") {
      await openMeeting(`${API_BASE.replace(/\/+$/, "")}${m.path}`);
      return;
    }
    await openAppPath(m.path);
    return;
  }
  if (/^https:\/\//i.test(href)) {
    await openInApp(href);
    return;
  }
  if (/^http:\/\//i.test(href)) {
    await Linking.openURL(href).catch(() => {});
  }
}

export function CallCard({ call, authorName }: { call: { path: string; joinUrl: string; guestUrl: string | null }; authorName: string }) {
  const [copied, setCopied] = useState(false);
  const copyGuest = () => {
    if (!call.guestUrl) return;
    tick();
    void Clipboard.setStringAsync(call.guestUrl).then(() => {
      success();
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };
  return (
    <View
      testID="chat-call-card"
      style={{
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.brandLine,
        backgroundColor: colors.brandSoft,
        padding: space.md,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: colors.brandFill, alignItems: "center", justifyContent: "center" }}>
          <Icon name="video" size={16} color={colors.brandFg} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.fg, fontSize: 15, fontWeight: "700" }}>Video call</Text>
          <Text style={font.tiny}>Started by {authorName}</Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pressable
          onPress={() => { tick(); void openMeeting(call.joinUrl); }}
          accessibilityRole="button"
          accessibilityLabel="Join call"
          testID="chat-call-join"
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            minHeight: 40,
            paddingHorizontal: 14,
            borderRadius: radius.pill,
            backgroundColor: pressed ? colors.hover : colors.brandFill,
          })}
        >
          <Icon name="video" size={15} color={colors.brandFg} />
          <Text style={{ color: colors.brandFg, fontSize: 14, fontWeight: "700" }}>Join call</Text>
        </Pressable>
        {call.guestUrl ? (
          <Pressable
            onPress={copyGuest}
            accessibilityRole="button"
            accessibilityLabel="Copy guest link"
            testID="chat-call-copy-guest"
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              minHeight: 40,
              paddingHorizontal: 12,
              borderRadius: radius.pill,
              borderWidth: 1,
              borderColor: colors.lineStrong,
              backgroundColor: pressed ? colors.hover : colors.surface,
            })}
          >
            <Icon name="link" size={14} color={colors.fg} />
            <Text style={{ color: colors.fg, fontSize: 13, fontWeight: "600" }}>{copied ? "Copied guest link" : "Guest link"}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** The file address on the server. The signed link opens in the system browser with no sign in; older servers send none. */
export function fileUrl(a: ChatAttachment) {
  if (a.url && a.url.startsWith("/api/chat/files/")) return `${API_BASE}${a.url}`;
  return `${API_BASE}/api/chat/files/${encodeURIComponent(a.id)}`;
}

export function LinkChip({ link }: { link: ChatLink }) {
  const label = link.state === "restricted" ? "Restricted item" : link.state === "deleted" ? "Deleted item" : linkLabel(link);
  const kind = link.type === "task" ? tr("m.chat.task") : link.type === "thread" ? tr("m.chat.email") : link.type === "doc" ? tr("m.chat.doc") : link.type;
  return (
    <Pressable disabled={!!link.state} onPress={() => openLink(link)} accessibilityRole="button" accessibilityLabel={`${kind}: ${label}`} testID={`chip-${link.type}-${link.id}`}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%", minHeight: 34, paddingHorizontal: 10, borderRadius: radius.pill,
        borderWidth: 1, borderColor: link.state ? colors.line : colors.brandLine, backgroundColor: link.state ? colors.surface : pressed ? colors.hover : colors.brandSoft })}>
      <Icon name={linkIcon(link.type)} size={14} color={link.state ? colors.subtle : colors.brand} />
      <Text style={{ color: link.state ? colors.muted : colors.fg, fontSize: 14, fontWeight: "500", flexShrink: 1, fontStyle: link.state ? "italic" : "normal" }} numberOfLines={1}>{label}</Text>
      {link.subtitle && !link.state ? <Badge label={link.subtitle} /> : null}
    </Pressable>
  );
}

function AttachmentRow({ a, messageId, sample }: { a: ChatAttachment; messageId: string; sample: boolean }) {
  const { api } = useSession();
  // Signed links last at least 15 minutes. A screen left open longer asks the server for a fresh one.
  const freshUrl = async () => {
    if (linkStillGood(a.url)) return fileUrl(a);
    try {
      const { message } = await api.chatMessage(messageId);
      const again = message.attachments.find((x) => x.id === a.id);
      return fileUrl(again ?? a);
    } catch {
      return fileUrl(a);
    }
  };
  const open = async () => {
    if (sample) { Alert.alert(tr("m.chat.sample_file"), tr("m.chat.files_in_the_sample_workspace_are_examples_so_th")); return; }
    await openInApp(await freshUrl());
  };
  const share = async () => {
    if (sample) return;
    const url = await freshUrl();
    Share.share(Platform.OS === "ios" ? { url } : { message: url, title: a.filename }).catch(() => {});
  };
  return (
    <Pressable onPress={open} onLongPress={share} accessibilityRole="button" accessibilityLabel={tr("m.chat.attachment_filename_size", { filename: a.filename, size: bytes(a.size) })} accessibilityHint={tr("m.chat.opens_the_file_press_and_hold_to_share_it")}
      testID={`attachment-${a.id}`}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.sm, padding: 10, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: pressed ? colors.hover : colors.elevated })}>
      <Icon name="paperclip" size={16} />
      <Text style={{ color: colors.fg, fontSize: 14, flex: 1 }} numberOfLines={1}>{a.filename}</Text>
      <Text style={font.tiny}>{bytes(a.size)}</Text>
    </Pressable>
  );
}

/** One chat message: author, time, the body with "@Name" mentions, chips for linked items, files and the reply count. */
export function ChatMessageRow({ m, meId, sample, onLongPress, onOpenThread, showReplies = true, grouped = false }: {
  m: ChatMessage; meId: string | null; sample: boolean; onLongPress?: (m: ChatMessage) => void; onOpenThread?: (m: ChatMessage) => void; showReplies?: boolean;
  /** R35: a follow on message from the same person within a few minutes shows without the name and avatar. */
  grouped?: boolean;
}) {
  const parts = segments(m, meId);
  const call = m.deleted ? null : parseCallMessage(m.body);
  const joinLinks = m.deleted || call ? [] : extractMultiesJoinLinks(m.body);
  const agent = m.author.type === "agent";
  return (
    <Pressable onLongPress={() => { thud(); onLongPress?.(m); }} delayLongPress={350} testID={`chat-msg-${m.id}`}
      accessibilityLabel={grouped ? `${m.author.name}, ${messageTime(m.createdAt)}` : undefined}
      accessibilityHint={onLongPress ? tr("m.chat.press_and_hold_for_more_actions") : undefined}
      style={({ pressed }) => ({ flexDirection: "row", gap: space.md, paddingHorizontal: space.lg, paddingTop: grouped ? 2 : 10, paddingBottom: grouped ? 4 : 6, backgroundColor: pressed ? colors.surface : "transparent" })}>
      {grouped ? <View style={{ width: 36 }} /> : <Avatar name={m.author.name} agent={agent} size={36} />}
      <View style={{ flex: 1, gap: 6 }}>
        {grouped ? null : <View style={{ flexDirection: "row", alignItems: "baseline", gap: space.sm, flexWrap: "wrap" }}>
          <Text style={{ color: colors.fg, fontWeight: "700", fontSize: 15 }}>{m.author.name}</Text>
          {agent ? <Text style={{ color: colors.brand, fontSize: 12, fontWeight: "600" }}>{tr("m.chat.agent")}</Text> : null}
          {m.author.type === "guest" ? <Text style={{ color: colors.warn, fontSize: 12, fontWeight: "600" }}>{tr("m.chat.guest")}</Text> : null}
          <Text style={font.tiny}>{messageTime(m.createdAt)}{m.editedAt ? " (edited)" : ""}</Text>
        </View>}
        {m.deleted ? <Text style={[font.small, { fontStyle: "italic" }]}>{tr("m.chat.this_message_was_deleted")}</Text> : call ? (
          <CallCard call={call} authorName={m.author.name} />
        ) : (
          <Text style={font.body} selectable>
            {parts.map((s, i) => s.kind === "text" ? <Text key={i}>{s.text}</Text>
              : s.kind === "mention" ? <Text key={i} style={{ color: colors.brand, fontWeight: "600", backgroundColor: s.self ? colors.brandSoft : undefined }}>{s.text}</Text>
              : s.kind === "url" ? <Text key={i} style={{ color: colors.brand, textDecorationLine: "underline" }} onPress={() => { tick(); void openChatUrl(s.href); }}>{s.text}</Text>
              : <Text key={i} style={{ color: colors.brand }} onPress={s.link && !s.link.state ? () => openLink(s.link!) : undefined}>{s.text}</Text>)}
          </Text>
        )}
        {joinLinks.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {joinLinks.map((jl) => (
              <Pressable
                key={jl.path}
                onPress={() => { tick(); void openMeeting(`${API_BASE.replace(/\/+$/, "")}${jl.path}`); }}
                accessibilityRole="button"
                accessibilityLabel={jl.kind === "room" || jl.kind === "public-room" ? "Join room" : "Join meeting"}
                testID="chat-inline-join"
                style={({ pressed }) => ({
                  flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: radius.pill,
                  borderWidth: 1, borderColor: colors.brandLine, backgroundColor: pressed ? colors.hover : colors.brandSoft,
                })}
              >
                <Icon name="video" size={14} color={colors.brand} />
                <Text style={{ color: colors.brand, fontSize: 13, fontWeight: "600" }}>
                  {jl.kind === "room" || jl.kind === "public-room" ? "Join room" : "Join meeting"}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {m.links.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{m.links.map((l) => <LinkChip key={`${l.type}:${l.id}`} link={l} />)}</View> : null}
        {m.attachments.length ? <View style={{ gap: 6 }}>{m.attachments.map((a) => <AttachmentRow key={a.id} a={a} messageId={m.id} sample={sample} />)}</View> : null}
        {showReplies && m.replyCount > 0 ? (
          <Pressable onPress={() => onOpenThread?.(m)} accessibilityRole="button" accessibilityLabel={tr("m.chat.replies_open_thread", { count: m.replyCount })} testID={`replies-${m.id}`}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 32 }}>
            <Icon name="corner-down-right" size={14} color={colors.brand} />
            <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 14 }}>{m.replyCount} {m.replyCount === 1 ? "reply" : "replies"}</Text>
            {m.lastReplyAt ? <Text style={font.tiny}>last {messageTime(m.lastReplyAt)}</Text> : null}
          </Pressable>
        ) : null}
      </View>
    </Pressable>
  );
}

/** The press and hold menu on a message. */
export function MessageMenu({ m, onClose, onReply, onMakeTask, busy, onReport, onBlock }: {
  m: ChatMessage | null; onClose: () => void; onReply?: (m: ChatMessage) => void; onMakeTask: (m: ChatMessage) => void; busy?: boolean;
  /** R35: report and block (guideline 1.2). onBlock is passed only when the author can be blocked (someone else, not an agent). */
  onReport?: (m: ChatMessage) => void; onBlock?: (m: ChatMessage) => void;
}) {
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  if (!m) return null;
  const item = (icon: IconName, label: string, run: () => void, testID: string, danger = false) => (
    <Pressable onPress={run} accessibilityRole="button" accessibilityLabel={label} testID={testID} disabled={busy}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 52, paddingHorizontal: space.lg, backgroundColor: pressed ? colors.hover : "transparent" })}>
      <Icon name={icon} size={19} color={danger ? colors.bad : colors.fg} />
      <Text style={{ color: danger ? colors.bad : colors.fg, fontSize: 16 }}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal transparent animationType={reduceMotion ? "none" : "slide"} visible onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "flex-end" }} onPress={onClose} accessibilityLabel={tr("m.chat.close_menu")}>
        <View style={{ backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, paddingBottom: Math.max(insets.bottom, space.xl), paddingTop: space.sm }} accessibilityViewIsModal>
          <Text style={[font.small, { paddingHorizontal: space.lg, paddingVertical: space.sm }]} numberOfLines={2}>{m.author.name}: {plainText(m)}</Text>
          {item("check-square", busy ? tr("m.chat.making_task") : tr("m.chat.make_task"), () => onMakeTask(m), "menu-make-task")}
          {onReply && !m.parentId ? item("corner-down-right", tr("m.chat.reply_in_thread"), () => { onClose(); onReply(m); }, "menu-reply") : null}
          {item("copy", tr("m.chat.copy_text"), () => { Clipboard.setStringAsync(plainText(m)).catch(() => {}); onClose(); }, "menu-copy")}
          {onReport && !m.deleted ? item("flag", tr("m.chat.report_message"), () => { onClose(); onReport(m); }, "menu-report", true) : null}
          {onBlock ? item("user-x", tr("m.chat.block_name", { name: m.author.name }), () => { onClose(); onBlock(m); }, "menu-block", true) : null}
          {item("x", tr("m.chat.cancel"), onClose, "menu-cancel")}
        </View>
      </Pressable>
    </Modal>
  );
}

/**
 * Message box with a simple @ mention picker: type @ and a few letters, tap a name, and it is
 * sent as a real mention. The paperclip attaches up to 5 files (10 MB each) that go with the message,
 * with progress while they upload.
 */
export function Composer({ people, placeholder, onSend, sending, testID = "composer", allowFiles = true }: {
  people: ChatPerson[]; placeholder: string;
  onSend: (body: string, files?: OutgoingFile[], onProgress?: (fraction: number) => void) => Promise<unknown>;
  sending?: boolean; testID?: string; allowFiles?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<ChatPerson[]>([]);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = mentionQuery(text);
  const matches = query === null ? [] : filterPeople(people, query);
  const busy = !!sending || progress !== null;
  const ready = (!!text.trim() || files.length > 0) && !busy;
  const attach = async () => {
    if (busy) return;
    if (files.length >= CHAT_FILES_PER_MESSAGE) { setError(tr("m.chat.you_can_attach_up_to_count_files_at_a_time", { count: CHAT_FILES_PER_MESSAGE })); return; }
    try {
      const got = await pickChatFiles(files.length);
      setError(got.problem);
      if (got.files.length) setFiles((x) => [...x, ...got.files]);
    } catch (e) {
      setError(sendErrorText(e));
    }
  };
  const send = async () => {
    const body = encodeMentions(text.trim(), picked);
    if ((!body && !files.length) || busy) return;
    setError(null);
    try {
      if (files.length) {
        setProgress(0);
        const outgoing = await toOutgoing(files);
        await onSend(body, outgoing, setProgress);
      } else {
        await onSend(body);
      }
      setText(""); setPicked([]); setFiles([]);
    } catch (e) {
      setError(sendErrorText(e));
    } finally {
      setProgress(null);
    }
  };
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.bg, paddingBottom: insets.bottom }}>
      {matches.length ? (
        <View style={{ borderBottomWidth: 1, borderBottomColor: colors.line }} accessibilityLabel={tr("m.chat.people_to_mention")}>
          {matches.map((p) => (
            <Pressable key={p.id} testID={`mention-${p.id}`} accessibilityRole="button" accessibilityLabel={tr("m.chat.mention_name", { name: p.name })}
              onPress={() => { setText(insertMention(text, p.name)); setPicked((x) => [...x, p]); }}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: TOUCH, paddingHorizontal: space.lg, backgroundColor: pressed ? colors.hover : "transparent" })}>
              <Avatar name={p.name} agent={p.type === "agent"} size={28} />
              <Text style={{ color: colors.fg, fontSize: 15, flex: 1 }}>{p.name}</Text>
              <Text style={font.tiny}>{p.type === "agent" ? tr("m.chat.agent") : p.email}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {files.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: space.md, paddingTop: space.sm }} accessibilityLabel={tr("m.chat.files_to_send")}>
          {files.map((f, i) => (
            <View key={`${f.uri}-${i}`} testID={`${testID}-file-${i}`}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%", minHeight: 34, paddingLeft: 10, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface }}>
              <Icon name="paperclip" size={14} />
              <Text style={{ color: colors.fg, fontSize: 14, flexShrink: 1 }} numberOfLines={1}>{f.name}</Text>
              {f.size !== undefined ? <Text style={font.tiny}>{bytes(f.size)}</Text> : null}
              <Pressable onPress={() => !busy && setFiles((x) => x.filter((_, j) => j !== i))} disabled={busy} hitSlop={8}
                accessibilityRole="button" accessibilityLabel={tr("m.chat.remove_name", { name: f.name })} testID={`${testID}-file-${i}-remove`}
                style={{ minWidth: 34, minHeight: 34, alignItems: "center", justifyContent: "center" }}>
                <Icon name="x" size={14} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {progress !== null ? (
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm, gap: 4 }} testID={`${testID}-progress`}
          accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }} accessibilityLabel={progressLabel(progress)}>
          <Text style={font.tiny} accessibilityLiveRegion="polite">{progressLabel(progress)}</Text>
          <View style={{ height: 3, borderRadius: 2, backgroundColor: colors.line, overflow: "hidden" }}>
            <View style={{ height: 3, width: `${Math.round(Math.max(0.02, progress) * 100)}%`, backgroundColor: colors.brand }} />
          </View>
        </View>
      ) : null}
      {error ? <Text style={{ color: colors.bad, fontSize: 13, paddingHorizontal: space.lg, paddingTop: space.sm }} accessibilityLiveRegion="polite" testID={`${testID}-error`}>{error}</Text> : null}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: space.sm, padding: space.sm, paddingHorizontal: space.md }}>
        {allowFiles ? <IconButton icon="paperclip" label={tr("m.chat.attach_files")} onPress={attach} disabled={busy} color={busy ? colors.subtle : colors.fg} testID={`${testID}-attach`} /> : null}
        <TextInput value={text} onChangeText={setText} placeholder={placeholder} placeholderTextColor={colors.subtle} multiline testID={testID}
          accessibilityLabel={placeholder} accessibilityHint={tr("m.chat.type_to_mention_someone")}
          style={{ flex: 1, minHeight: TOUCH, maxHeight: 140, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, color: colors.fg, paddingHorizontal: space.md, paddingTop: 11, paddingBottom: 11, fontSize: 16 }} />
        <IconButton icon="send" label={tr("m.chat.send")} onPress={send} disabled={!ready} color={ready ? colors.brand : colors.subtle} testID={`${testID}-send`} />
      </View>
    </View>
  );
}
