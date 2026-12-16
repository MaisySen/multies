import { useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, EmptyState, Icon, Loading } from "@/components/ui";
import { ScreenHeader } from "@/components/m3-ui";
import { tick } from "@/lib/haptics";
import { colors, font, radius, space, TOUCH } from "@/theme";
import { useChannelThread, useSendChannelMessage } from "@/lib/channels-queries";

const ORIGIN_TAG: Record<string, string> = {
  smb_echo: "Phone app echo",
  history: "Synced history",
};

function formatChatHandle(handle: string): string {
  if (!handle || handle.endsWith("@lid")) return "";
  const at = handle.indexOf("@");
  const clean = (at > 0 ? handle.slice(0, at) : handle).split(":")[0]?.replace(/^\+/, "") || "";
  return clean ? `+${clean}` : "";
}

export default function ChannelChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState("");
  const threadQ = useChannelThread(id);
  const sendMut = useSendChannelMessage(id ?? "");

  const send = () => {
    const clean = draft.trim();
    if (!clean || sendMut.isPending) return;
    tick();
    sendMut.mutate(clean, {
      onSuccess: () => setDraft(""),
      onError: (e) => Alert.alert("Couldn't send message", e instanceof Error ? e.message : "Try again."),
    });
  };

  if (threadQ.isPending && !threadQ.data) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="channel-chat-screen">
        <ScreenHeader title="Channel thread" />
        <Loading label="Loading messages" rows={6} />
      </View>
    );
  }

  if (threadQ.isError || !threadQ.data) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="channel-chat-screen">
        <ScreenHeader title="Channel thread" />
        <EmptyState icon="alert-circle" title="Couldn't open chat" body="Return to the channel inbox and pull to refresh." />
      </View>
    );
  }

  const { conversation, channel, messages } = threadQ.data;
  const cleanHandle = formatChatHandle(conversation.contactHandle);
  const subtitle = conversation.isGroup
    ? `${conversation.participantCount ?? 2} members · Group`
    : [channel.name, cleanHandle && cleanHandle !== conversation.contactName ? cleanHandle : ""].filter(Boolean).join(" · ");

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      testID="channel-chat-screen"
    >
      <ScreenHeader title={conversation.contactName} />
      <Text style={st.subtitle}>{subtitle}</Text>

      <ScrollView contentContainerStyle={st.messages}>
        {messages.map((m) => {
          const out = m.direction === "out";
          const tag = m.origin ? ORIGIN_TAG[m.origin] : undefined;
          return (
            <View
              key={m.id}
              testID={`channel-msg-${m.id}`}
              style={[st.bubble, out ? st.bubbleOut : st.bubbleIn]}
            >
              {conversation.isGroup && !out && (m.senderName || m.senderExternalId) ? (
                <Text style={st.senderName}>{m.senderName ?? m.senderExternalId}</Text>
              ) : null}
              <Text style={[font.body, { color: out ? colors.brandFg : colors.fg }]}>{m.text || `[${m.kind}]`}</Text>
              <View style={st.metaRow}>
                {tag ? <Badge label={tag} tone={out ? "neutral" : "brand"} /> : null}
                <Text style={[font.tiny, { color: out ? "rgba(255,255,255,0.75)" : colors.subtle }]}>
                  {m.delivery}
                </Text>
              </View>
            </View>
          );
        })}
      </ScrollView>

      <View style={[st.composer, { paddingBottom: Math.max(space.md, insets.bottom) }]}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Reply on WhatsApp..."
          placeholderTextColor={colors.subtle}
          testID="channel-reply-input"
          style={st.input}
          returnKeyType="send"
          onSubmitEditing={send}
        />
        <Pressable
          testID="channel-reply-send"
          onPress={send}
          disabled={!draft.trim() || sendMut.isPending}
          accessibilityRole="button"
          accessibilityLabel="Send WhatsApp message"
          style={[st.sendBtn, (!draft.trim() || sendMut.isPending) && { opacity: 0.45 }]}
        >
          <Icon name="send" size={18} color={colors.brandFg} />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const st = StyleSheet.create({
  subtitle: {
    ...font.small,
    color: colors.muted,
    paddingHorizontal: space.lg,
    paddingTop: space.xs,
  },
  messages: { padding: space.lg, gap: space.sm, paddingBottom: space.xl },
  bubble: {
    maxWidth: "84%",
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    gap: 4,
  },
  bubbleIn: {
    alignSelf: "flex-start",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  bubbleOut: {
    alignSelf: "flex-end",
    backgroundColor: colors.brandFill,
  },
  senderName: { fontSize: 12, fontWeight: "700", color: colors.brand },
  metaRow: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 },
  composer: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  input: {
    flex: 1,
    minHeight: TOUCH,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.elevated,
    paddingHorizontal: space.md,
    color: colors.fg,
    fontSize: 15,
  },
  sendBtn: {
    width: TOUCH,
    height: TOUCH,
    borderRadius: TOUCH / 2,
    backgroundColor: colors.brandFill,
    alignItems: "center",
    justifyContent: "center",
  },
});
