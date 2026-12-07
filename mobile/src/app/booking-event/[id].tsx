/**
 * MPAR4: Booking Plus Event detail & attendee check-in screen.
 */
import { useState } from "react";
import { ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";
import { Badge, Banner, Button, Card, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { ConfirmSheet } from "@/components/social";
import { eventTicketStats, type BookingEventSummary } from "@/lib/mpar4";
import { mpar4Keys, useBookingEvent, useBookingPlusActions } from "@/lib/mpar4-queries";
import { useSession } from "@/lib/session";
import { colors, font, space } from "@/theme";

export default function BookingEventDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { me, mode } = useSession();
  const qc = useQueryClient();
  const q = useBookingEvent(id || "");
  const actions = useBookingPlusActions();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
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
  const role = me?.organization?.role;
  const isAdmin = role === "owner" || role === "admin";
  const cachedSummary = qc
    .getQueryData<(BookingEventSummary & { mine?: boolean })[]>([...mpar4Keys.bookingEvents, mode])
    ?.find((e) => e.id === event.id);
  const eventMeta = event as BookingEventSummary & { mine?: boolean; createdBy?: string; canManage?: boolean };
  const isOrganiser = eventMeta.canManage ?? eventMeta.mine ?? (eventMeta.createdBy ? eventMeta.createdBy === me?.user.id : cachedSummary?.mine);
  const canCancel = isAdmin || isOrganiser === true;

  return (
    <View style={st.screen} testID="event-detail">
      {header}
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}>
        {actionError ? <Banner tone="bad" icon="alert-circle" text={actionError} /> : null}
        <Card style={{ padding: space.md, gap: space.sm }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Badge label={event.status} tone={event.status === "published" ? "ok" : event.status === "cancelled" ? "bad" : "neutral"} />
            <Text style={font.small}>{`${stats.checkedIn}/${stats.going} checked in`}</Text>
          </View>
          {event.location ? <Text style={font.body}>{event.location}</Text> : null}
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <Button label="Share event" variant="secondary" onPress={() => void Share.share({ url: event.url, message: event.url })} style={{ flex: 1 }} />
            {event.status !== "cancelled" && canCancel ? (
              <Button
                label="Cancel event"
                variant="danger"
                loading={actions.cancelEvent.isPending}
                disabled={actions.cancelEvent.isPending}
                onPress={() => {
                  setActionError(null);
                  setConfirmCancel(true);
                }}
                style={{ flex: 1 }}
                testID="event-cancel-btn"
              />
            ) : null}
          </View>
        </Card>

        <Text style={font.headline}>Attendees</Text>
        {tickets.map((t) => {
          const checkingThis = actions.checkInTicket.isPending && actions.checkInTicket.variables?.ticketId === t.id;
          return (
            <View key={t.id} testID={`ticket-${t.id}`}>
              <Card style={{ padding: space.md, flexDirection: "row", alignItems: "center", gap: space.md }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={font.headline}>{t.name}</Text>
                  <Text style={font.small}>{`${t.email}  ·  ${t.code}`}</Text>
                </View>
                <Button
                  label={t.checkedInAt ? "Undo" : "Check in"}
                  variant={t.checkedInAt ? "secondary" : "primary"}
                  loading={checkingThis}
                  disabled={actions.checkInTicket.isPending}
                  onPress={() => {
                    setActionError(null);
                    actions.checkInTicket.mutate(
                      { eventId: event.id, ticketId: t.id, code: t.code, undo: !!t.checkedInAt },
                      { onError: (e) => setActionError(e.message || "Check-in failed") },
                    );
                  }}
                  testID={`ticket-checkin-${t.id}`}
                />
              </Card>
            </View>
          );
        })}
      </ScrollView>
      <ConfirmSheet
        visible={confirmCancel}
        title="Cancel this event?"
        body="Everyone going or on the waitlist receives an email, and their tickets stop working."
        confirmLabel="Cancel event"
        cancelLabel="Keep event"
        busy={actions.cancelEvent.isPending}
        onConfirm={() => {
          actions.cancelEvent.mutate(event.id, {
            onSuccess: () => setConfirmCancel(false),
            onError: (e) => {
              setConfirmCancel(false);
              setActionError(e.message || "Couldn't cancel event");
            },
          });
        }}
        onClose={() => {
          if (!actions.cancelEvent.isPending) setConfirmCancel(false);
        }}
        testID="event-cancel-confirm"
      />
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
});
