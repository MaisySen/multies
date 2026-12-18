import { useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, Text, View } from "react-native";
import { success, warning } from "@/lib/haptics";
import { router, Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Field } from "@/components/ui";
import { withTwoStepCover } from "@/components/two-step-gate";
import { useAssignees, useProjects, useTaskMutations } from "@/lib/queries";
import { parseQuickAdd, quickAddToTask } from "@/lib/quick-add";
import { isAgentLike, pickable } from "@/lib/assignees"; // Round 2 (PR 23)
import { colors, font, space, TOUCH } from "@/theme";

function NewTask() {
  const insets = useSafeAreaInsets();
  const { create } = useTaskMutations();
  const projects = useProjects();
  const assignees = useAssignees();
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  // R34: quick add. "Call Ana tomorrow 3pm @ana #ops !high" sets the due date, person, project and
  // priority; the chips under the title show what was understood before you save.
  const parsed = useMemo(() => parseQuickAdd(title), [title]);
  // Round 2 (PR 23): a paused AI can't be picked with @, and a matched AI shows with the agent mark.
  const people = useMemo(() => pickable(assignees.data ?? []), [assignees.data]);
  const resolved = useMemo(() => quickAddToTask(parsed, projects.data ?? [], people), [parsed, projects.data, people]);
  const who = resolved.assigneeId ? people.find((p) => p.id === resolved.assigneeId) : undefined;
  const close = () => {
    // M5: opened straight from a link or a quick action there is nothing to go back to; land on Tasks, where the new row shows.
    if (router.canGoBack()) router.back();
    else router.replace("/tasks" as never);
  };
  // R33: the task shows in the list at once (with a Saving tint) and this sheet closes; if the save
  // fails the row goes away again and an alert says why.
  const save = () => {
    if (!title.trim()) { setError("Add a title first."); warning(); return; }
    const { unmatched: _unmatched, ...fields } = resolved;
    create.mutate({ ...fields, title: fields.title || title.trim(), notes }, {
      onSuccess: () => success(),
      onError: (e) => { warning(); Alert.alert("Couldn't add the task", (e as Error).message); },
    });
    close();
  };
  return (
    <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: insets.bottom + space.xxl }} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{
        headerLeft: () => (
          <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Cancel" style={{ minHeight: TOUCH, minWidth: TOUCH, justifyContent: "center" }} testID="new-task-cancel">
            <Text style={{ color: colors.brand, fontSize: 17 }}>Cancel</Text>
          </Pressable>
        ),
      }} />
      <Field label="Title" testID="task-title" value={title} onChangeText={(v) => { setTitle(v); if (error) setError(null); }} autoFocus placeholder="Call Jordan tomorrow 3pm #ops !high" returnKeyType="done" onSubmitEditing={save} />
      {parsed.chips.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: -space.sm }} testID="quick-add-chips" accessibilityLabel={`Understood: ${parsed.chips.map((c) => c.text).join(", ")}`}>
          {parsed.chips.map((c) => (
            <Badge key={`${c.kind}-${c.text}`} label={c.kind === "person" && who && isAgentLike(who) ? `${c.text} (agent)` : c.text} tone={resolved.unmatched.includes(c.text) ? "warn" : "brand"}
              icon={c.kind === "date" ? "calendar" : c.kind === "time" ? "clock" : c.kind === "person" ? (who && isAgentLike(who) ? "bot" : "user") : c.kind === "project" ? "project" : "flag"} />
          ))}
        </View>
      ) : (
        <Text style={[font.tiny, { marginTop: -space.sm }]}>Type a date, @person, #project or !priority to set them.</Text>
      )}
      <Field label="Notes" value={notes} onChangeText={setNotes} multiline style={{ minHeight: 100, textAlignVertical: "top", paddingTop: 12 }} />
      {error ? <Text style={{ color: colors.bad }} accessibilityRole="alert">{error}</Text> : null}
      <Button label="Add task" icon="plus" onPress={save} loading={create.isPending} testID="save-task" />
    </ScrollView>
  );
}

// Login fix (part 5): a native modal on iOS sits above the root two step check, so it carries its own copy.
export default withTwoStepCover(NewTask);
