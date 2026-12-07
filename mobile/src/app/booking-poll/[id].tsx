/**
 * MPAR4: Booking Plus Time Poll detail screen. View option vote counts, close/reopen poll, or pick winning slot.
 */
import { useState } from "react";
import { ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { Badge, Banner, Button, Card, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { Note, Sheet } from "@/components/mpar3-ui";
import { isPollWinner, pollOptionCounts, pollTopOptionId, type TimePollDetail, type TimePollOption, type TimePollSummary } from "@/lib/mpar4";
import { mpar4Keys, useBookingPlusActions, useBookingPoll } from "@/lib/mpar4-queries";
import { useSession } from "@/lib/session";
import { colors, font, space } from "@/theme";

export default function BookingPollDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { me, mode } = useSession();
  const qc = useQueryClient();
  const q = useBookingPoll(id || "");
  const actions = useBookingPlusActions();
  const [pickTarget, setPickTarget] = useState<TimePollOption | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const header = <ScreenHeader title={q.data?.title ?? "Time poll"} />;

  if (q.isPending) {
    return (
      <View style={st.screen} testID="poll-detail">
        {header}
        <Loading label="Loading poll" rows={4} variant="task" />
      </View>
    );
  }
  if (q.isError) {
    return (
      <View style={st.screen} testID="poll-error">
        {header}
        <Problem q={q} what="Time poll" testID="poll" />
      </View>
    );
  }

  const poll = q.data;
  const topId = pollTopOptionId(poll);
  const role = me?.organization?.role;
  const isAdmin = role === "owner" || role === "admin";
  const cachedSummary = qc
    .getQueryData<(TimePollSummary & { mine?: boolean })[]>([...mpar4Keys.bookingPolls, mode])
    ?.find((p) => p.id === poll.id);
  const pollMeta = poll as TimePollDetail & { mine?: boolean; createdBy?: string; canManage?: boolean; meetingId?: string | null };
  const isCreator = pollMeta.canManage ?? pollMeta.mine ?? (pollMeta.createdBy ? pollMeta.createdBy === me?.user.id : cachedSummary?.mine);
  const canManage = isAdmin || isCreator === true;
  const hasWinner = Boolean(poll.winnerOptionId || pollMeta.meetingId || poll.options.some((o) => o.winner));
  const showToggle = canManage && !(poll.status !== "open" && hasWinner);
  const mutating = actions.togglePoll.isPending || actions.pickPollWinner.isPending;

  return (
    <View style={st.screen} testID="poll-detail">
      {header}
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}>
        {actionError ? <Banner tone="bad" icon="alert-circle" text={actionError} /> : null}
        <Card style={{ padding: space.md, gap: space.sm }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Badge label={poll.status} tone={poll.status === "open" ? "ok" : "neutral"} />
            <Text style={font.small}>{`${poll.durationMin} minutes`}</Text>
          </View>
          {poll.description ? <Text style={font.body}>{poll.description}</Text> : null}
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <Button label="Share link" variant="secondary" onPress={() => void Share.share({ url: poll.url, message: poll.url })} style={{ flex: 1 }} />
            {showToggle ? (
              <Button
                label={poll.status === "open" ? "Close poll" : "Reopen poll"}
                variant="secondary"
                loading={actions.togglePoll.isPending}
                disabled={mutating || (poll.status !== "open" && hasWinner)}
                onPress={() => {
                  setActionError(null);
                  actions.togglePoll.mutate(
                    { id: poll.id, open: poll.status !== "open" },
                    { onError: (e) => setActionError(e.message || "Couldn't update poll") },
                  );
                }}
                testID="poll-toggle-btn"
                style={{ flex: 1 }}
              />
            ) : null}
          </View>
        </Card>

        {poll.options.map((o) => {
          const counts = pollOptionCounts(poll, o);
          const winner = isPollWinner(poll, o);
          const pickingThis = actions.pickPollWinner.isPending && actions.pickPollWinner.variables?.optionId === o.id;
          return (
            <Card key={o.id} style={{ padding: space.md, gap: space.sm }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={font.headline}>{new Date(o.startsAt).toLocaleString()}</Text>
                {winner ? <Badge label="Winner" tone="ok" /> : o.id === topId ? <Badge label="Top" tone="brand" /> : null}
              </View>
              <Text style={font.small}>{`${counts.yes} yes votes${counts.ifNeeded ? `, ${counts.ifNeeded} if needed` : ""}`}</Text>
              {canManage && poll.status === "open" && !hasWinner ? (
                <Button
                  label="Pick winning time"
                  loading={pickingThis}
                  disabled={mutating}
                  onPress={() => {
                    setActionError(null);
                    setPickTarget(o);
                  }}
                  testID={`poll-pick-${o.id}`}
                />
              ) : null}
            </Card>
          );
        })}
      </ScrollView>
      <Sheet
        visible={!!pickTarget}
        onClose={() => {
          if (!actions.pickPollWinner.isPending) setPickTarget(null);
        }}
        title="Pick this winning time?"
        subtitle={pickTarget ? `${new Date(pickTarget.startsAt).toLocaleString()} (${poll.durationMin} minutes)` : undefined}
        testID="poll-pick-confirm-sheet"
        footer={
          <View style={{ gap: space.sm }}>
            <Button
              label="Pick winning time"
              loading={actions.pickPollWinner.isPending}
              disabled={actions.pickPollWinner.isPending}
              onPress={() => {
                if (!pickTarget) return;
                actions.pickPollWinner.mutate(
                  { id: poll.id, optionId: pickTarget.id },
                  {
                    onSuccess: () => setPickTarget(null),
                    onError: (e) => {
                      setPickTarget(null);
                      setActionError(e.message || "Couldn't pick time");
                    },
                  },
                );
              }}
              testID="poll-pick-confirm-btn"
            />
            <Button
              label="Cancel"
              variant="secondary"
              disabled={actions.pickPollWinner.isPending}
              onPress={() => setPickTarget(null)}
              testID="poll-pick-cancel-btn"
            />
          </View>
        }
      >
        <Note>This closes the poll, creates the meeting, and emails everyone who left an email address.</Note>
      </Sheet>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
});
