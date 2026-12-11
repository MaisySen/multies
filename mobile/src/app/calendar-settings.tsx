import { useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Clipboard from "expo-clipboard";
import { ScreenHeader, Problem } from "@/components/m3-ui";
import { Button, Field, IconButton, Loading } from "@/components/ui";
import { InsetGroup, GroupRow } from "@/components/grouped";
import { Note, Sheet } from "@/components/mpar3-ui";
import { ConfirmSheet } from "@/components/social";
import { colors, font, space } from "@/theme";
import { tr } from "@/i18n";
import { success, tick, warning } from "@/lib/haptics";
import { flagOn, useWebConfig } from "@/lib/web-config";
import { icsProblem, type CalendarSource } from "@/lib/mpar3";
import { useCalendarActions, useCalendarFeed, useCalendarSources } from "@/lib/mpar3-queries";

/**
 * MPAR3: Calendar settings, as on the web's Settings, Calendar: other calendars shown in Multies (switch on or off,
 * add one by its private link, remove), and the private feed that puts Multies meetings and due dates into another
 * calendar app. A new feed link is shown once; Multies keeps only its last characters.
 */
type PendingConfirm =
  | { kind: "remove"; source: CalendarSource }
  | { kind: "stop" }
  | { kind: "reset" }
  | null;

export default function CalendarSettings() {
  const insets = useSafeAreaInsets();
  const sources = useCalendarSources();
  const feed = useCalendarFeed();
  const act = useCalendarActions();
  const web = useWebConfig();
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmState, setConfirmState] = useState<PendingConfirm>(null);

  const add = async () => {
    const bad = icsProblem(url);
    if (bad) return setErr(bad);
    setErr(null);
    try { await act.addIcs.mutateAsync({ url, name }); success(); setAdding(false); setUrl(""); setName(""); }
    catch (x) { warning(); setErr((x as Error).message || tr("m.cal.save_failed")); }
  };
  const makeLink = async () => {
    if (act.resetFeed.isPending) return;
    setErr(null);
    try { const r = await act.resetFeed.mutateAsync(feed.data?.includeTasks ?? true); setLink(r.feed.url ?? null); setCopied(false); success(); }
    catch (x) { warning(); setErr((x as Error).message); }
  };
  const copy = async () => { if (!link) return; tick(); await Clipboard.setStringAsync(link); setCopied(true); success(); };
  // PRIV1b (P67): a switch, remove or stop that fails says so instead of flipping back silently.
  const failed = { onError: (x: unknown) => { warning(); setErr((x as Error).message || tr("m.cal.save_failed")); } };

  const confirmBusy = act.removeSource.isPending || act.stopFeed.isPending || act.resetFeed.isPending;
  const runConfirm = () => {
    if (!confirmState || confirmBusy) return;
    if (confirmState.kind === "remove") {
      setErr(null);
      act.removeSource.mutate(confirmState.source.id, {
        onSuccess: () => { success(); setConfirmState(null); },
        onError: (x) => { setConfirmState(null); failed.onError(x); },
      });
      return;
    }
    if (confirmState.kind === "reset") {
      void makeLink().finally(() => setConfirmState(null));
      return;
    }
    setLink(null);
    setErr(null);
    act.stopFeed.mutate(undefined, {
      onSuccess: () => { success(); setConfirmState(null); },
      onError: (x) => { setConfirmState(null); failed.onError(x); },
    });
  };

  const loading = sources.isLoading || feed.isLoading;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="calendar-settings-screen">
      <ScreenHeader title={tr("m.calset.title")} back={tr("common.back")} />
      {loading ? <Loading label={tr("m.cal.loading")} rows={4} variant="task" /> : sources.error && !sources.data ? <Problem q={sources} what={tr("m.calset.title")} testID="calset-problem" /> : (
        <ScrollView contentContainerStyle={{ paddingVertical: space.lg, paddingBottom: insets.bottom + space.xxl }}>
          <InsetGroup header={tr("m.calset.other_header")} footer={tr("m.calset.other_footer")} testID="calset-sources">
            {(sources.data ?? []).map((s) => {
              const removingThis = act.removeSource.isPending && act.removeSource.variables === s.id;
              return (
                <GroupRow key={s.id} label={s.name} sub={s.host ?? (s.kind === "caldav" ? s.address ?? tr("m.calset.caldav") : undefined)} testID={`source-${s.id}`}
                  toggle={{ value: s.enabled, disabled: act.toggleSource.isPending || act.removeSource.isPending, onChange: (v) => { setErr(null); act.toggleSource.mutate({ id: s.id, enabled: v }, failed); } }}
                  right={<View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: s.color, marginRight: 2 }} accessibilityElementsHidden importantForAccessibility="no" />
                    {removingThis ? <ActivityIndicator size="small" color={colors.muted} /> : null}
                    <IconButton icon="trash-2" label={tr("m.calset.remove_named", { name: s.name })} color={colors.muted} disabled={act.removeSource.isPending} onPress={() => setConfirmState({ kind: "remove", source: s })} testID={`source-remove-${s.id}`} />
                  </View>} />
              );
            })}
            {!(sources.data ?? []).length ? <GroupRow label={tr("m.calset.none")} /> : null}
            <GroupRow icon="plus" tile="blue" label={tr("m.calset.add_link")} onPress={() => { tick(); setErr(null); setAdding(true); }} testID="calset-add" chevron />
          </InsetGroup>
          <InsetGroup header={tr("m.calset.feed_header")} footer={tr("m.calset.feed_footer")} testID="calset-feed">
            <GroupRow label={tr("m.calset.feed_status")} value={feed.data?.enabled ? tr("m.calset.feed_on", { hint: feed.data.hint ?? "" }) : tr("m.calset.feed_off")} />
            <GroupRow label={tr("m.calset.include_tasks")} testID="calset-tasks" toggle={{ value: feed.data?.includeTasks ?? true, disabled: !feed.data?.enabled || act.feedTasks.isPending || act.stopFeed.isPending, onChange: (v) => { setErr(null); act.feedTasks.mutate(v, failed); } }} />
            <GroupRow
              icon="link"
              tile="green"
              label={feed.data?.enabled ? tr("m.calset.new_link") : tr("m.calset.make_link")}
              right={act.resetFeed.isPending ? <ActivityIndicator size="small" color={colors.muted} /> : undefined}
              onPress={act.resetFeed.isPending || act.stopFeed.isPending ? undefined : () => {
                if (feed.data?.enabled) setConfirmState({ kind: "reset" });
                else void makeLink();
              }}
              testID="calset-make"
              chevron
            />
            {feed.data?.enabled ? (
              <GroupRow
                icon="x"
                tile="red"
                label={tr("m.calset.stop_feed")}
                destructive
                right={act.stopFeed.isPending ? <ActivityIndicator size="small" color={colors.bad} /> : undefined}
                testID="calset-stop"
                onPress={act.stopFeed.isPending || act.resetFeed.isPending ? undefined : () => setConfirmState({ kind: "stop" })}
              />
            ) : null}
          </InsetGroup>
          {link ? (
            <View style={{ marginHorizontal: space.lg, marginBottom: space.lg, padding: space.lg, gap: space.sm, backgroundColor: colors.surface, borderRadius: 14 }} testID="calset-link">
              <Text style={font.headline}>{tr("m.calset.link_title")}</Text>
              <Text selectable style={[font.small, { color: colors.fg }]} numberOfLines={3}>{link}</Text>
              <Note>{tr("m.calset.link_note")}</Note>
              <Button label={copied ? tr("m.calset.copied") : tr("m.calset.copy")} icon={copied ? "check" : "copy"} variant="secondary" onPress={copy} testID="calset-copy" />
            </View>
          ) : null}
          {flagOn(web.data, "davSync") ? (
            <InsetGroup footer={tr("m.calset.sync_footer")}>
              <GroupRow icon="smartphone" tile="teal" label={tr("m.settings.calendar_and_contacts_sync")} onPress={() => router.push("/sync")} chevron testID="calset-sync" />
            </InsetGroup>
          ) : null}
          {err && !adding ? <View style={{ paddingHorizontal: space.lg }}><Note tone="bad">{err}</Note></View> : null}
        </ScrollView>
      )}
      <Sheet visible={adding} onClose={() => { if (!act.addIcs.isPending) setAdding(false); }} title={tr("m.calset.add_link")} subtitle={tr("m.calset.add_sub")} testID="calset-add-sheet"
        footer={<Button label={tr("m.calset.add_ok")} onPress={add} loading={act.addIcs.isPending} disabled={act.addIcs.isPending} testID="calset-add-save" />}>
        <Field label={tr("m.calset.link_label")} value={url} onChangeText={setUrl} autoCapitalize="none" keyboardType="url" placeholder="https://" testID="calset-url" />
        <Field label={tr("m.calset.name_label")} value={name} onChangeText={setName} placeholder={tr("m.calset.name_placeholder")} testID="calset-name" />
        <Note>{tr("m.calset.private_note")}</Note>
        {err ? <Note tone="bad">{err}</Note> : null}
      </Sheet>
      <ConfirmSheet
        visible={!!confirmState}
        title={
          confirmState?.kind === "remove"
            ? tr("m.calset.remove_title", { name: confirmState.source.name })
            : confirmState?.kind === "reset"
              ? tr("m.calset.new_link")
              : tr("m.calset.stop_feed")
        }
        body={
          confirmState?.kind === "remove"
            ? tr("m.calset.remove_body")
            : confirmState?.kind === "reset"
              ? tr("m.calset.feed_footer")
              : tr("m.calset.stop_body")
        }
        confirmLabel={
          confirmState?.kind === "remove"
            ? tr("common.remove")
            : confirmState?.kind === "reset"
              ? tr("m.calset.new_link")
              : tr("m.calset.stop_ok")
        }
        cancelLabel={tr("common.cancel")}
        busy={confirmBusy}
        onConfirm={runConfirm}
        onClose={() => { if (!confirmBusy) setConfirmState(null); }}
        testID="calset-confirm-sheet"
      />
    </View>
  );
}
