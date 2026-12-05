/**
 * MPAR4: Booking Plus Event detail & attendee check-in screen.
 */
import { Alert, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { eventTicketStats } from "@/lib/mpar4";
import { useBookingEvent, useBookingPlusActions } from "@/lib/mpar4-queries";
import { colors, font, space } from "@/theme";

export default function BookingEventDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const q = useBookingEvent(id || "");
  const actions = useBookingPlusActions();
  const header = <ScreenHeader title={q.data?.event.title ?? "Event"} />;

  if (q.isPending) {
    return (
      <View style={st.screen} testID="event-detail">
        {header}
        <Loading label="Loading event" rows={5} variant="task" />
      </View>
    );
  }
  if (q.isError) {
    return (
      <View style={st.screen} testID="event-error">
        {header}
        <Problem q={q} what="Event" testID="event" />
      </View>
    );
  }

  const { event, tickets } = q.data;
  const stats = eventTicketStats(tickets);

  return (
    <View style={st.screen} testID="event-detail">
      {header}
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}>
        <Card style={{ padding: space.md, gap: space.sm }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Badge label={event.status} tone={event.status === "published" ? "ok" : event.status === "cancelled" ? "bad" : "neutral"} />
            <Text style={font.small}>{`${stats.checkedIn}/${stats.going} checked in`}</Text>
          </View>
          {event.location ? <Text style={font.body}>{event.location}</Text> : null}
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <Button label="Share event" variant="secondary" onPress={() => void Share.share({ url: event.url, message: event.url })} style={{ flex: 1 }} />
            {event.status !== "cancelled" ? (
              <Button label="Cancel event" variant="danger" onPress={() => actions.cancelEvent.mutate(event.id, { onError: (e) => Alert.alert("Couldn't cancel event", e.message) })} style={{ flex: 1 }} testID="event-cancel-btn" />
            ) : null}
          </View>
        </Card>

        <Text style={font.headline}>Attendees</Text>
        {tickets.map((t) => (
          <View key={t.id} testID={`ticket-${t.id}`}>
            <Card style={{ padding: space.md, flexDirection: "row", alignItems: "center", gap: space.md }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={font.headline}>{t.name}</Text>
                <Text style={font.small}>{`${t.email}  ·  ${t.code}`}</Text>
              </View>
              <Button
                label={t.checkedInAt ? "Undo" : "Check in"}
                variant={t.checkedInAt ? "secondary" : "primary"}
                onPress={() => actions.checkInTicket.mutate({ eventId: event.id, ticketId: t.id, code: t.code, undo: !!t.checkedInAt }, { onError: (e) => Alert.alert("Check-in failed", e.message) })}
                testID={`ticket-checkin-${t.id}`}
              />
            </Card>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
});
