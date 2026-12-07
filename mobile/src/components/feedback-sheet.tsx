import { useState } from "react";
import { Platform, Pressable, Text, TextInput, View } from "react-native";
import { showAlert } from "@/lib/web-alert";
import { Pill, Sheet } from "@/components/mpar3-ui";
import { Button } from "@/components/ui";
import { useSession } from "@/lib/session";
import { currentVersionFacts } from "@/lib/app-version";
import { success, tick } from "@/lib/haptics";
import { colors, font, radius, space, TOUCH } from "@/theme";

export type MobileFeedbackKind = "feedback" | "wish" | "bug";

const KINDS: { id: MobileFeedbackKind; label: string }[] = [
  { id: "feedback", label: "General feedback" },
  { id: "wish", label: "Feature wish" },
  { id: "bug", label: "Bug report" },
];

const RATINGS = [1, 2, 3, 4, 5] as const;
const MAX_LENGTH = 2000;

export function FeedbackSheet({ visible, onClose, pagePath = "/settings" }: {
  visible: boolean;
  onClose: () => void;
  pagePath?: string;
}) {
  const { api } = useSession();
  const [kind, setKind] = useState<MobileFeedbackKind>("feedback");
  const [rating, setRating] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    if (busy) return;
    setError(null);
    onClose();
  };

  const submit = async () => {
    const trimmed = message.trim();
    if (trimmed.length < 3) {
      setError("Tell us a little more (at least 3 characters).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const version = currentVersionFacts();
      const platform = Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web";
      await api.submitFeedback({
        kind,
        rating,
        message: trimmed,
        pagePath,
        platform,
        appVersion: version.jsVersion,
      });
      success();
      setMessage("");
      setRating(null);
      setKind("feedback");
      onClose();
      showAlert("Sent to the founder", "Thank you for helping shape Multies.");
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't send your note right now.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      title="Send feedback to the founder"
      subtitle="Share a feature wish, report a bug, or tell us what feels rough. We read every note."
      onClose={close}
      testID="feedback-sheet"
      footer={
        <Button
          label={busy ? "Sending..." : "Send note"}
          icon="send"
          onPress={submit}
          loading={busy}
          disabled={message.trim().length < 3}
          testID="feedback-submit"
        />
      }
    >
      <View style={{ gap: space.xs }}>
        <Text style={font.small}>Category</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
          {KINDS.map((k) => (
            <Pill
              key={k.id}
              label={k.label}
              selected={kind === k.id}
              onPress={() => { tick(); setKind(k.id); }}
              testID={`feedback-kind-${k.id}`}
            />
          ))}
        </View>
      </View>

      <View style={{ gap: space.xs }}>
        <Text style={font.small}>Experience rating (optional)</Text>
        <View style={{ flexDirection: "row", gap: space.xs }}>
          {RATINGS.map((n) => {
            const active = rating === n;
            return (
              <Pressable
                key={n}
                onPress={() => { tick(); setRating((prev) => (prev === n ? null : n)); }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`Rate ${n} out of 5`}
                testID={`feedback-rating-${n}`}
                style={{
                  minWidth: TOUCH,
                  minHeight: TOUCH,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: active ? colors.brandFill : colors.lineStrong,
                  backgroundColor: active ? colors.brandFill : colors.surface,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text style={{ color: active ? colors.brandFg : colors.fg, fontSize: 15, fontWeight: "600" }}>{n}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <Text style={font.small}>Your note</Text>
        <TextInput
          value={message}
          onChangeText={(t) => { setMessage(t); if (error) setError(null); }}
          multiline
          maxLength={MAX_LENGTH}
          placeholder={
            kind === "wish"
              ? "What would make Multies noticeably better for your team?"
              : kind === "bug"
                ? "What did you tap, and what happened instead?"
                : "Share thoughts, rough edges, or things you love..."
          }
          placeholderTextColor={colors.subtle}
          selectionColor={colors.brand}
          textAlignVertical="top"
          testID="feedback-input"
          accessibilityLabel="Feedback note"
          style={{
            minHeight: 120,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: error ? colors.bad : colors.lineStrong,
            backgroundColor: colors.surface,
            color: colors.fg,
            padding: space.md,
            fontSize: 15,
            lineHeight: 21,
          }}
        />
        <Text style={font.tiny}>{message.length} / {MAX_LENGTH}</Text>
        {error ? <Text style={{ color: colors.bad, fontSize: 13 }} testID="feedback-error">{error}</Text> : null}
      </View>
    </Sheet>
  );
}
