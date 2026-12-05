/**
 * MPAR4: Booking Plus Time Poll detail screen. View option vote counts, close/reopen poll, or pick winning slot.
 */
import { Alert, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { pollTopOptionId } from "@/lib/mpar4";
import { useBookingPlusActions, useBookingPoll } from "@/lib/mpar4-queries";
import { colors, font, space } from "@/theme";

export default function BookingPollDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const q = useBookingPoll(id || "");
  const actions = useBookingPlusActions();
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

  return (
    <View style={st.screen} testID="poll-detail">
      {header}
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}>
        <Card style={{ padding: space.md, gap: space.sm }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Badge label={poll.status} tone={poll.status === "open" ? "ok" : "neutral"} />
            <Text style={font.small}>{`${poll.durationMin} minutes`}</Text>
          </View>
          {poll.description ? <Text style={font.body}>{poll.description}</Text> : null}
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <Button label="Share link" variant="secondary" onPress={() => void Share.share({ url: poll.url, message: poll.url })} style={{ flex: 1 }} />
            <Button
              label={poll.status === "open" ? "Close poll" : "Reopen poll"}
              variant="secondary"
              onPress={() => actions.togglePoll.mutate({ id: poll.id, open: poll.status !== "open" }, { onError: (e) => Alert.alert("Couldn't update poll", e.message) })}
              testID="poll-toggle-btn"
              style={{ flex: 1 }}
            />
          </View>
        </Card>

        {poll.options.map((o) => (
          <Card key={o.id} style={{ padding: space.md, gap: space.sm }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={font.headline}>{new Date(o.startsAt).toLocaleString()}</Text>
              {o.winner ? <Badge label="Winner" tone="ok" /> : o.id === topId ? <Badge label="Top" tone="brand" /> : null}
            </View>
            <Text style={font.small}>{`${o.yes} yes votes${o.ifNeeded ? `, ${o.ifNeeded} if needed` : ""}`}</Text>
            {poll.status === "open" ? (
              <Button label="Pick winning time" onPress={() => actions.pickPollWinner.mutate({ id: poll.id, optionId: o.id }, { onError: (e) => Alert.alert("Couldn't pick time", e.message) })} testID={`poll-pick-${o.id}`} />
            ) : null}
          </Card>
        ))}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
});
