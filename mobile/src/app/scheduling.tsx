/**
 * M4 + MPAR4: Scheduling & Booking Plus on the phone.
 * Preserves existing 1-on-1 booking link & upcoming bookings on the default Bookings tab,
 * and adds Resources, Time Polls, and Events tabs when BOOKING_PLUS is enabled.
 */
import { useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Icon, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { GlassPill, Hero, m4s as st, TintIcon } from "@/components/m4-ui";
import { tr } from "@/i18n";
import { haptic, tick } from "@/lib/haptics";
import { openWeb } from "@/lib/web-open";
import { useWebConfig } from "@/lib/web-config";
import { colors, font, radius, space } from "@/theme";
import { useBookingPage, useBookings } from "@/lib/m4-queries";
import { bookingDays, shortLabel, timeRange } from "@/lib/m4";
import {
  useBookingEvents,
  useBookingPlusActions,
  useBookingPolls,
  useBookingResources,
  useResourceInbox,
} from "@/lib/mpar4-queries";

type Tab = "bookings" | "resources" | "polls" | "events";

export default function Scheduling() {
  const insets = useSafeAreaInsets();
  const cfg = useWebConfig();
  const bookingPlus = cfg.data?.bookingPlus === true;
  const [tab, setTab] = useState<Tab>("bookings");
  const [pollTitle, setPollTitle] = useState("");
  const page = useBookingPage();
  const bookings = useBookings();
  const resources = useBookingResources(bookingPlus);
  const resourceInbox = useResourceInbox(bookingPlus);
  const polls = useBookingPolls(bookingPlus);
  const events = useBookingEvents(bookingPlus);
  const bpActions = useBookingPlusActions();

  const header = <ScreenHeader title="Scheduling" />;
  if (page.isError) return <View style={st.screen} testID="scheduling-error">{header}<Problem q={page} what="Scheduling" testID="scheduling" /></View>;
  const p = page.data;
  const days = bookingDays(bookings.data?.pages.flatMap((x) => x.bookings));
  const shareUrl = async (url: string, text: string) => {
    tick();
    const r = await Share.share({ message: `${text}: ${url}`, url }).catch(() => null);
    if (r && r.action === Share.sharedAction) haptic("success");
  };
  return (
    <View style={st.screen} testID="scheduling-screen">
      {header}
      {bookingPlus ? (
        <View style={local.tabs}>
          {([
            ["bookings", tr("m.mpar4.booking_bookings")],
            ["resources", tr("m.mpar4.booking_resources")],
            ["polls", tr("m.mpar4.booking_polls")],
            ["events", tr("m.mpar4.booking_events")],
          ] as const).map(([k, label]) => (
            <Pressable
              key={k}
              onPress={() => {
                tick();
                setTab(k);
              }}
              testID={`booking-tab-${k}`}
              style={[local.tab, tab === k && local.tabActive]}
            >
              <Text style={[local.tabText, tab === k && local.tabTextActive]} numberOfLines={1}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={bookings.isRefetching} onRefresh={() => {
          tick(); page.refetch(); bookings.refetch();
          if (bookingPlus) { resources.refetch(); resourceInbox.refetch(); polls.refetch(); events.refetch(); }
        }} tintColor={colors.brand} />}>
        {tab === "bookings" ? (
          <>
            {page.isPending ? <Loading label="Loading your booking page" rows={2} variant="task" /> : p ? (
              <Hero testID="scheduling-page" title={p.title} subtitle={`${shortLabel(p.url)}  ·  ${p.slotMin} minutes${p.enabled ? "" : "  ·  turned off"}`}>
                <GlassPill icon="send" label="Share link" onPress={() => void shareUrl(p.url, "Book a time with me")} testID="scheduling-share" />
                <GlassPill icon="edit" label="Edit hours" onPress={() => openWeb("/app/scheduling")} testID="scheduling-edit" />
              </Hero>
            ) : (
              <EmptyState icon="calendar" title="No booking page yet" body="Make one on the web and people can pick a time that suits you both."
                action={<Pressable onPress={() => openWeb("/app/scheduling")} accessibilityRole="button" testID="scheduling-create"><Text style={{ color: colors.brand, fontWeight: "600", fontSize: 16 }}>Make a booking page</Text></Pressable>} />
            )}
            {p ? (bookings.isPending ? <Loading label="Loading bookings" rows={3} variant="task" /> : !days.length ? (
              <EmptyState icon="calendar" title="No bookings coming up" body="When someone books a time it shows here." />
            ) : days.map((d) => (
              <View key={d.day} style={{ gap: space.sm }}>
                <Text style={{ ...font.headline, marginLeft: space.xs }} accessibilityRole="header">{d.day}</Text>
                <View style={st.card}>
                  {d.items.map((b, i) => (
                    <View key={b.id} style={[st.row, i < d.items.length - 1 && st.sep]} accessible accessibilityLabel={`${b.name}, ${timeRange(b)}${b.note ? `, ${b.note}` : ""}`} testID={`booking-${b.id}`}>
                      <TintIcon icon="calendar" color={colors.brand} size={40} />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={font.headline} numberOfLines={1}>{b.name}</Text>
                        <Text style={[font.small, { fontSize: 13 }]} numberOfLines={1}>{b.note ?? b.email}</Text>
                      </View>
                      <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 15 }}>{timeRange(b).split(" to ")[0]}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ))) : null}
          </>
        ) : null}

        {tab === "resources" ? (
          <View style={{ gap: space.md }} testID="booking-resources-panel">
            {(resourceInbox.data?.pending ?? []).length ? (
              <View style={{ gap: space.sm }}>
                <Text style={font.headline}>Pending requests</Text>
                {(resourceInbox.data?.pending ?? []).map((b) => (
                  <Card key={b.id} style={{ padding: space.md, gap: space.sm }}>
                    <Text style={font.headline}>{b.title || b.resourceName || "Resource booking"}</Text>
                    <Text style={font.small}>{`${b.resourceName ?? ""} ${b.userName ?? ""}`.trim()}</Text>
                    <View style={{ flexDirection: "row", gap: space.sm }}>
                      <Button label="Approve" onPress={() => bpActions.decideResourceBooking.mutate({ id: b.id, approve: true }, { onError: (e) => Alert.alert("Couldn't approve booking", e.message) })} style={{ flex: 1, minHeight: 38 }} testID={`rb-approve-${b.id}`} />
                      <Button label="Decline" variant="secondary" onPress={() => bpActions.decideResourceBooking.mutate({ id: b.id, approve: false }, { onError: (e) => Alert.alert("Couldn't decline booking", e.message) })} style={{ flex: 1, minHeight: 38 }} testID={`rb-decline-${b.id}`} />
                    </View>
                  </Card>
                ))}
              </View>
            ) : null}
            {(resourceInbox.data?.mine ?? []).length ? (
              <View style={{ gap: space.sm }}>
                <Text style={font.headline}>My upcoming reservations</Text>
                {(resourceInbox.data?.mine ?? []).map((b) => (
                  <Card key={b.id} style={{ padding: space.md, flexDirection: "row", alignItems: "center", gap: space.md }}>
                    <View style={{ flex: 1 }}>
                      <Text style={font.headline}>{b.title || b.resourceName}</Text>
                      <Text style={font.small}>{b.resourceName}</Text>
                    </View>
                    <Button label="Cancel" variant="secondary" onPress={() => bpActions.cancelResourceBooking.mutate(b.id, { onError: (e) => Alert.alert("Couldn't cancel booking", e.message) })} style={{ minHeight: 36 }} testID={`rb-cancel-${b.id}`} />
                  </Card>
                ))}
              </View>
            ) : null}
            <Text style={font.headline}>Resources</Text>
            {(resources.data ?? []).map((r) => (
              <Card key={r.id} style={{ padding: space.md, gap: 6 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={font.headline}>{r.name}</Text>
                  <Badge label={r.kind} tone="neutral" />
                </View>
                <Text style={font.small}>{r.location || r.description}</Text>
                <Button
                  label="Book 1h now"
                  variant="secondary"
                  onPress={() => {
                    const start = new Date(Date.now() + 3_600_000).toISOString();
                    const end = new Date(Date.now() + 7_200_000).toISOString();
                    bpActions.bookResource.mutate(
                      { resourceId: r.id, startsAt: start, endsAt: end, title: "Mobile booking" },
                      { onError: (e) => Alert.alert("Couldn't book resource", e.message) },
                    );
                  }}
                  testID={`resource-book-${r.id}`}
                />
              </Card>
            ))}
          </View>
        ) : null}

        {tab === "polls" ? (
          <View style={{ gap: space.md }} testID="booking-polls-panel">
            <Card style={{ padding: space.md, gap: space.sm }}>
              <Text style={font.headline}>Create quick time poll</Text>
              <View style={{ flexDirection: "row", gap: space.sm }}>
                <TextInput value={pollTitle} onChangeText={setPollTitle} placeholder="Poll title" placeholderTextColor={colors.subtle} style={local.input} testID="poll-create-title" />
                <Button
                  label="Create"
                  onPress={async () => {
                    if (!pollTitle.trim()) return;
                    try {
                      const opt1 = new Date(Date.now() + 86_400_000).toISOString();
                      const opt2 = new Date(Date.now() + 172_800_000).toISOString();
                      await bpActions.createPoll.mutateAsync({ title: pollTitle.trim(), durationMin: 30, options: [opt1, opt2] });
                      setPollTitle("");
                    } catch (e) {
                      Alert.alert("Couldn't create poll", e instanceof Error ? e.message : "Try again.");
                    }
                  }}
                  testID="poll-create-btn"
                />
              </View>
            </Card>
            {(polls.data ?? []).map((pol) => (
              <Pressable key={pol.id} onPress={() => router.push({ pathname: "/booking-poll/[id]", params: { id: pol.id } })} testID={`poll-row-${pol.id}`}>
                <Card style={{ padding: space.md, flexDirection: "row", alignItems: "center", gap: space.md }}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={font.headline}>{pol.title}</Text>
                    <Text style={font.small}>{`${pol.options} options, ${pol.votes} votes`}</Text>
                  </View>
                  <Badge label={pol.status} tone={pol.status === "open" ? "ok" : "neutral"} />
                  <Icon name="chevron-right" size={16} color={colors.subtle} />
                </Card>
              </Pressable>
            ))}
          </View>
        ) : null}

        {tab === "events" ? (
          <View style={{ gap: space.md }} testID="booking-events-panel">
            {(events.data ?? []).length ? (
              (events.data ?? []).map((ev) => (
                <Pressable key={ev.id} onPress={() => router.push({ pathname: "/booking-event/[id]", params: { id: ev.id } })} testID={`event-row-${ev.id}`}>
                  <Card style={{ padding: space.md, flexDirection: "row", alignItems: "center", gap: space.md }}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={font.headline}>{ev.title}</Text>
                      <Text style={font.small}>{`${ev.goingCount ?? 0} going${ev.location ? ` · ${ev.location}` : ""}`}</Text>
                    </View>
                    <Badge label={ev.status} tone={ev.status === "published" ? "ok" : "neutral"} />
                    <Icon name="chevron-right" size={16} color={colors.subtle} />
                  </Card>
                </Pressable>
              ))
            ) : (
              <EmptyState icon="calendar" title="No events yet" body="Events made on the web show here with attendee check-in." />
            )}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const local = StyleSheet.create({
  tabs: { flexDirection: "row", marginHorizontal: space.lg, backgroundColor: colors.elevated, borderRadius: radius.md, padding: 3, gap: 3 },
  tab: { flex: 1, minHeight: 38, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  tabActive: { backgroundColor: colors.surface },
  tabText: { fontSize: 13, fontWeight: "500", color: colors.muted },
  tabTextActive: { color: colors.fg, fontWeight: "600" },
  input: { flex: 1, minHeight: 42, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.bg, color: colors.fg, paddingHorizontal: space.md },
});
