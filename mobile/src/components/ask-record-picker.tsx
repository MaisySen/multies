import { useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "@/lib/session";
import { colors, font, radius, space } from "@/theme";
import { Button } from "@/components/ui";
import type { AskRecord } from "@/lib/mpar4";

const key = (item: AskRecord) => item.type + ":" + item.id;

export function AskRecordPicker({
  initial,
  recent,
  limit,
  close,
  save,
}: {
  initial: AskRecord[];
  recent?: AskRecord[];
  limit: number;
  close: () => void;
  save: (records: AskRecord[]) => void;
}) {
  const { transport } = useSession();
  const insets = useSafeAreaInsets();
  const [picked, setPicked] = useState(initial);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<AskRecord[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const search = async () => {
    if (query.trim().length < 3 || busy) return;
    setError("");
    setHits(null);
    setBusy(true);
    try {
      const data = await transport.request<{ items: AskRecord[] }>("POST", "/ask/records", { query: query.trim() });
      setHits(data.items);
    } catch {
      setError("Couldn't search. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };
  const showRecent = !query.trim() && !busy && !!recent?.length;
  const remove = (item: AskRecord) => setPicked(picked.filter((r) => key(r) !== key(item)));
  return (
    <Modal visible onRequestClose={close} animationType="slide">
      <KeyboardAvoidingView
        behavior={Platform.OS === "android" ? "height" : "padding"}
        style={{
          flex: 1,
          backgroundColor: colors.bg,
          paddingTop: Math.max(insets.top, space.md),
          paddingBottom: Math.max(insets.bottom, space.md),
          paddingHorizontal: space.lg,
          gap: space.sm,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text accessibilityRole="header" style={font.headline}>
            Choose records
          </Text>
          <Pressable accessibilityRole="button" onPress={close} style={{ minHeight: 44, justifyContent: "center" }}>
            <Text style={{ color: colors.brand }}>Cancel</Text>
          </Pressable>
        </View>
        <Text style={font.small}>
          Search stays in Multies. Your question sends only the chosen excerpts to the model. No actions or memory.
        </Text>
        <View style={{ flexDirection: "row", gap: space.sm }}>
          <TextInput
            value={query}
            onChangeText={(q) => {
              setQuery(q);
              setHits(null);
              setError("");
            }}
            editable={!busy}
            onSubmitEditing={() => void search()}
            maxLength={200}
            returnKeyType="search"
            placeholder="Search by keyword"
            accessibilityLabel="Find records"
            placeholderTextColor={colors.subtle}
            style={{
              flex: 1,
              minHeight: 44,
              borderRadius: radius.md,
              paddingHorizontal: space.md,
              borderWidth: 1,
              borderColor: colors.lineStrong,
              color: colors.fg,
            }}
            testID="ask-record-search"
          />
          <Button
            label="Search"
            onPress={() => void search()}
            loading={busy}
            disabled={query.trim().length < 3 || busy}
            testID="ask-record-find"
          />
        </View>
        <Text accessibilityLiveRegion="polite" style={font.small}>
          {picked.length} of {limit} selected
        </Text>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space.sm }}>
          {picked.map((item) => (
            <Pressable
              key={key(item)}
              onPress={() => remove(item)}
              accessibilityRole="button"
              accessibilityLabel={"Remove " + item.title}
              style={{
                minHeight: 44,
                backgroundColor: colors.brandSoft,
                padding: space.sm,
                borderRadius: radius.md,
                justifyContent: "center",
              }}
            >
              <Text style={{ color: colors.brand }}>{item.title} ×</Text>
            </Pressable>
          ))}
          {error ? (
            <Text accessibilityRole="alert" style={{ color: colors.bad }}>
              {error}
            </Text>
          ) : null}
          {!error && !busy && !showRecent && !hits?.length && (
            <Text style={font.small}>
              {hits
                ? "No matches. Try another keyword."
                : "Enter at least three characters. You can search again to add more records."}
            </Text>
          )}
          {showRecent && (
            <View style={{ gap: space.sm }}>
              <Text style={font.small}>From your last answer</Text>
              {!picked.length && recent.length <= limit && (
                <Button label={"Select all " + recent.length} onPress={() => setPicked(recent)} testID="ask-record-reuse" />
              )}
            </View>
          )}
          {(showRecent ? recent : hits)?.map((item) => {
            const checked = picked.some((r) => key(item) === key(r));
            const disabled = !checked && picked.length >= limit;
            return (
              <Pressable
                key={key(item)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked, disabled }}
                disabled={disabled}
                onPress={() => (checked ? remove(item) : setPicked([...picked, item]))}
                testID={"ask-record-" + key(item)}
                style={{
                  minHeight: 48,
                  padding: space.sm,
                  borderColor: checked ? colors.brand : colors.line,
                  borderWidth: 1,
                  borderRadius: radius.md,
                  backgroundColor: colors.surface,
                  opacity: disabled ? 0.5 : 1,
                }}
              >
                <Text style={font.body}>
                  {checked ? "✓ " : "+ "}
                  {item.title}
                </Text>
                <Text style={font.tiny} numberOfLines={2}>
                  {item.type}
                  {item.subtitle ? " · " + item.subtitle : ""}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <Button
          testID="ask-record-accept"
          label={
            picked.length ? "Use " + picked.length + (picked.length === 1 ? " record" : " records") : "Use selection"
          }
          disabled={!picked.length}
          onPress={() => save(picked)}
        />
      </KeyboardAvoidingView>
    </Modal>
  );
}
