import { useState } from "react";
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "@/lib/session";
import { colors, font, space } from "@/theme";
import type { AskMessage } from "@/lib/mpar4";
import { Button } from "@/components/ui";

type Version = { title: string; text: string };
type Entry = { id: string; threadId: string; revision: number; favorite: boolean; current: Version; versions: Version[] };
const path = (id: string) => "/ask/library/" + encodeURIComponent(id);
const issue = (e: unknown) => Alert.alert("Maisy", e instanceof Error ? e.message : "Try again.");

export function PrivateLibrary({ onOpenChat }: { onOpenChat: (threadId: string) => void }) {
  const { transport } = useSession();
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState("");
  const [editor, setEditor] = useState<Entry | null>(null);
  const [search, setSearch] = useState("");
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const edges = useSafeAreaInsets();
  const q = useQuery({
    queryKey: ["maisy-library", cursor], enabled: open, gcTime: 0, retry: false,
    queryFn: () => transport.request<{ items: Entry[]; next: string | null }>("GET", "/ask/library?cursor=" + encodeURIComponent(cursor)),
  });
  const entries = (q.data?.items ?? [])
    .filter(e => (e.current.title + " " + e.current.text).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite));
  const back = () => { setEditor(null); setDraft(""); setTitle(""); };
  const close = () => { back(); setOpen(false); setCursor(""); setSearch(""); };
  const change = async (entry: Entry, data: object | "remove") => {
    if (busy) return;
    setBusy(true);
    try {
      if (data === "remove") await transport.request("DELETE", path(entry.id) + "?revision=" + entry.revision);
      else await transport.request("PATCH", path(entry.id), { revision: entry.revision, ...data });
      back();
      await q.refetch();
    } catch (e) { issue(e); } finally { setBusy(false); }
  };
  return <>
    <Button label="Library" variant="secondary" testID="open-maisy-library" onPress={() => setOpen(true)} />
    {open && <Modal visible onRequestClose={close} animationType="slide">
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior={Platform.OS === "android" ? "height" : "padding"}>
      <ScrollView keyboardShouldPersistTaps="always" keyboardDismissMode="on-drag" style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingTop: edges.top + space.md, paddingBottom: edges.bottom + space.xl, gap: space.md }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text accessibilityRole="header" style={font.headline}>Private library</Text>
          <Button label="Close" variant="secondary" onPress={close} />
        </View>
        {editor ? <>
          <TextInput accessibilityLabel="Saved answer title" value={title} onChangeText={setTitle} maxLength={120}
            style={{ ...font.headline, padding: space.md, backgroundColor: colors.surface }} />
          <TextInput accessibilityLabel="Edit saved answer" multiline value={draft} onChangeText={setDraft} maxLength={16000}
            style={{ ...font.body, minHeight: 110, padding: space.md, backgroundColor: colors.surface }} />
          <Button label="Save version" loading={busy} disabled={!draft.trim() || !title.trim() || (draft.trim() === editor.current.text && title.trim() === editor.current.title)}
            onPress={() => void change(editor, { title, text: draft })} />
          <Button label="Back to entries" variant="secondary" onPress={back} />
          <Button label="Original chat" variant="secondary" disabled={busy} onPress={() => { close(); onOpenChat(editor.threadId); }} />
          <Button label="Remove saved versions" variant="secondary" disabled={busy} onPress={() => Alert.alert(
            "Remove all saved versions?", "Your original conversation stays in chat.",
            [{ text: "Cancel", style: "cancel" }, { text: "Remove", style: "destructive", onPress: () => void change(editor, "remove") }],
          )} />
          {editor.versions.slice(0, -1).map((v, i) => <View key={i} style={{ gap: space.sm }}>
            <Text style={font.small}>{v.title} · Version {i + 1}</Text>
            <Text style={font.body}>{v.text}</Text>
            <Button variant="secondary" disabled={busy} label={"Restore version " + (i + 1)}
              onPress={() => void change(editor, { restore: i + 1 })} />
          </View>)}
        </> : q.isError ? <Button label="Reload library" onPress={() => void q.refetch()} /> :
          q.isFetching ? <Text style={font.small}>Loading entries…</Text> : <>
            <Text style={font.small}>Deleting a chat removes its saved versions.</Text>
            <TextInput accessibilityLabel="Search this page" placeholder="Search this page" value={search} onChangeText={setSearch}
              style={{ ...font.body, padding: space.md, backgroundColor: colors.surface }} />
            {!entries.length && <Text style={font.body}>{search.trim() ? "No matches on this page." : "No saved answers on this page."}</Text>}
            {entries.map(entry => <View key={entry.id} style={{ gap: space.sm }}>
              <Text style={font.headline}>{entry.current.title}</Text>
              <Text numberOfLines={4} style={font.body}>{entry.current.text}</Text>
              <Button label="Edit and versions" variant="secondary" disabled={busy} onPress={async () => {
                setBusy(true);
                try {
                  const item = await transport.request<Entry>("GET", path(entry.id));
                  setTitle(item.current.title); setDraft(item.current.text); setEditor(item);
                } catch (e) { issue(e); } finally { setBusy(false); }
              }} />
              <Button variant="secondary" disabled={busy} label={entry.favorite ? "Unfavorite" : "Favorite"}
                onPress={() => void change(entry, { favorite: !entry.favorite })} />
            </View>)}
            {q.data?.next && <Button label="Next entries" onPress={() => setCursor(q.data!.next!)} />}
            {!!cursor && <Button label="First page" onPress={() => setCursor("")} />}
          </>}
      </ScrollView>
      </KeyboardAvoidingView>
    </Modal>}
  </>;
}

export function PrivateActions({ message, model }: { message: AskMessage; model: boolean }) {
  const { transport } = useSession();
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const act = async (kind: "library" | "handoffs" | "memory") => {
    if (pending) return;
    setPending(true);
    try {
      if (kind === "memory") {
        await transport.request("POST", "/team-ai/memory", { text: note?.trim(), scope: "personal" });
        setNote(null);
      } else {
        await transport.request("POST", "/ask/" + kind + "/" + encodeURIComponent(message.id), {});
        await qc.invalidateQueries({ queryKey: ["maisy-library"] });
        if (kind === "handoffs") await qc.invalidateQueries({ queryKey: ["ask"] });
      }
      Alert.alert("Maisy", kind === "memory" ? "Personal note saved." : "Saved to your private library.");
    } catch (e) { issue(e); } finally { setPending(false); }
  };
  if (!["answered", "partial"].includes(message.status)) return null;
  return <View style={{ gap: space.sm }}>
    <Button label="Save privately" variant="secondary" disabled={pending} onPress={() => void act("library")} />
    {model && (message.mode === "local" || message.mode === "selected") && message.sources.length > 0 && message.sources.length <= 6 &&
      <Button label="Prepare handoff" variant="secondary" disabled={pending} onPress={() => Alert.alert("Prepare a private handoff?",
        "Send updated excerpts from all listed records to the model, compare them and save the draft if every record is cited. No messages will be sent to others.",
        [{ text: "Cancel", style: "cancel" }, { text: "Run handoff", onPress: () => void act("handoffs") }])} />}
    {!message.mode && note === null && <Button label="Teach a correction" variant="secondary" onPress={() => setNote("")} />}
    {note !== null && <>
      <Text style={font.small}>Only this note will be saved for future workspace chats.</Text>
      <TextInput accessibilityLabel="Personal correction" style={{ ...font.body, minHeight: 48 }} multiline value={note} onChangeText={setNote} />
      <Button label="Save personal note" disabled={pending || note.trim().length < 3} onPress={() => void act("memory")} />
      <Button label="Cancel" variant="secondary" onPress={() => setNote(null)} />
    </>}
  </View>;
}

export function VoiceNote({ onText }: { onText: (value: string) => void }) {
  const { transport } = useSession();
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { provider } = await transport.request<{ provider: string }>("GET", "/ask/voice");
      const [{ HttpTransport }, { pickForDrive, uploadRaw }] = await Promise.all([import("@/api/transport"), import("@/lib/drive-files")]);
      if (!(transport instanceof HttpTransport)) throw new Error("Connect to your workspace first.");
      const [file] = await pickForDrive("audio", false);
      if (!file) return;
      if ((file.size ?? 0) > 5242880) throw new Error("Choose an audio file up to 5 MB.");
      const ok = await new Promise<boolean>(resolve => Alert.alert("Transcribe with " + provider + "?",
        "Send " + file.name + " to your workspace provider. Charges may apply. Review and edit the text before asking.",
        [{ text: "Cancel", style: "cancel", onPress: () => resolve(false) }, { text: "Transcribe", onPress: () => resolve(true) }]));
      if (!ok) return;
      const result = await uploadRaw<{ text: string }>({ auth: transport.fileAuth(), transport },
        "/api/ask/voice?provider=" + encodeURIComponent(provider), file);
      onText(result.text);
    } catch (e) { issue(e); } finally { setBusy(false); }
  };
  return <Pressable accessibilityRole="button" disabled={busy} style={{ minHeight: 44, justifyContent: "center" }} onPress={() => void pick()}>
    <Text style={{ color: colors.brand }}>{busy ? "Preparing voice note…" : "Add voice note"}</Text>
  </Pressable>;
}
