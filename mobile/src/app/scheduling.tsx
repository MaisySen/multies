/**
 * M4 + MPAR4: Scheduling & Booking Plus on the phone.
 * Preserves existing 1-on-1 booking link & upcoming bookings on the default Bookings tab,
 * and adds Resources, Time Polls, and Events tabs when BOOKING_PLUS is enabled.
 */
import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Card, EmptyState, Icon, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { GlassPill, Hero, m4s as st, TintIcon } from "@/components/m4-ui";
import { ConfirmSheet } from "@/components/social";
import { tr } from "@/i18n";
import { haptic, success, tick } from "@/lib/haptics";
import { showQuickToast } from "@/lib/quick-actions";
import { openWeb } from "@/lib/web-open";
import { useWebConfig } from "@/lib/web-config";
import { colors, font, radius, space, TOUCH } from "@/theme";
import { useBookingPage, useBookings } from "@/lib/m4-queries";
import { bookingDays, shortLabel, timeRange } from "@/lib/m4";
import type { BookingEventSummary, BookingResource, ResourceBooking } from "@/lib/mpar4";
import {
  useBookingEvents,
  useBookingPlusActions,
  useBookingPolls,
  useBookingResources,
  useResourceInbox,
} from "@/lib/mpar4-queries";

type Tab = "bookings" | "resources" | "polls" | "events";

type ResourceWithRules = BookingResource & {
  timezone?: string;
  days?: string[];
  openFrom?: string;
  openTo?: string;
  stepMin?: number;
  minMin?: number;
  maxMin?: number;
};

const WD_MAP: Record<string, string> = { Sun: "sun", Mon: "mon", Tue: "tue", Wed: "wed", Thu: "thu", Fri: "fri", Sat: "sat" };

function parseMinutes(hhmm: string, fallback: number): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

function safeTimezone(raw?: string): string {
  const tz = raw || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(0);
    return tz;
  } catch {
    return "UTC";
  }
}

function localParts(ms: number, tz: string) {
  const parts: Record<string, string> = {};
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    weekday: "short",
  });
  for (const x of fmt.formatToParts(new Date(ms))) parts[x.type] = x.value;
  return {
    y: Number(parts.year),
    m: Number(parts.month),
    d: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WD_MAP[parts.weekday] ?? "mon",
  };
}

function tzOffsetMin(ms: number, tz: string): number {
  const l = localParts(ms, tz);
  return Math.round((Date.UTC(l.y, l.m - 1, l.d, l.hour, l.minute, l.second) - Math.floor(ms / 1000) * 1000) / 60_000);
}

function localToUtcMs(y: number, m: number, d: number, minuteOfDay: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, 0, minuteOfDay);
  let t = guess - tzOffsetMin(guess, tz) * 60_000;
  t = guess - tzOffsetMin(t, tz) * 60_000;
  return t;
}

/** Picks the next open, step-aligned slot (targeting 60 min within resource min/max rules). */
function nextAlignedSlot(r: ResourceWithRules, nowMs = Date.now()): { startsAt: string; endsAt: string } {
  const tz = safeTimezone(r.timezone);
  const days = r.days?.length ? r.days : ["mon", "tue", "wed", "thu", "fri"];
  const openMin = parseMinutes(r.openFrom ?? "08:00", 8 * 60);
  const closeMin = parseMinutes(r.openTo ?? "18:00", 18 * 60);
  const stepMin = r.stepMin && r.stepMin > 0 ? r.stepMin : 30;
  const minMin = r.minMin && r.minMin > 0 ? r.minMin : stepMin;
  const maxMin = r.maxMin && r.maxMin >= minMin ? r.maxMin : Math.max(240, minMin);

  let durMin = Math.min(maxMin, Math.max(minMin, 60));
  durMin = Math.ceil(durMin / stepMin) * stepMin;
  if (durMin > maxMin) durMin = Math.floor(maxMin / stepMin) * stepMin;
  if (closeMin > openMin && durMin > closeMin - openMin) {
    durMin = Math.floor((closeMin - openMin) / stepMin) * stepMin;
  }
  if (durMin <= 0) durMin = stepMin;

  const startLocal = localParts(nowMs, tz);
  const nowMin = startLocal.hour * 60 + startLocal.minute + (startLocal.second > 0 ? 1 : 0);
  const baseDayMs = Date.UTC(startLocal.y, startLocal.m - 1, startLocal.d);

  for (let offset = 0; offset < 14; offset++) {
    const dayDate = new Date(baseDayMs + offset * 86_400_000);
    const y = dayDate.getUTCFullYear();
    const m = dayDate.getUTCMonth() + 1;
    const d = dayDate.getUTCDate();
    const weekday = localParts(localToUtcMs(y, m, d, 12 * 60, tz), tz).weekday;
    if (!days.includes(weekday)) continue;

    const minStart = offset === 0 ? nowMin : 0;
    const startMin = minStart <= openMin ? openMin : openMin + Math.ceil((minStart - openMin) / stepMin) * stepMin;
    if (startMin + durMin <= closeMin) {
      const sUtc = localToUtcMs(y, m, d, startMin, tz);
      const eUtc = localToUtcMs(y, m, d, startMin + durMin, tz);
      if (eUtc > nowMs) {
        return { startsAt: new Date(sUtc).toISOString(), endsAt: new Date(eUtc).toISOString() };
      }
    }
  }

  const stepMs = stepMin * 60_000;
  const fallbackStart = Math.ceil((nowMs + 60_000) / stepMs) * stepMs;
  return {
    startsAt: new Date(fallbackStart).toISOString(),
    endsAt: new Date(fallbackStart + durMin * 60_000).toISOString(),
  };
}

export default function Scheduling() {
  const insets = useSafeAreaInsets();
  const cfg = useWebConfig();
  const bookingPlus = cfg.data?.bookingPlus === true;
  const [tab, setTab] = useState<Tab>("bookings");
  const [pollTitle, setPollTitle] = useState("");
  const [cancelTarget, setCancelTarget] = useState<{ id: string; label: string } | null>(null);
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
  const resourceNames = new Map((resources.data ?? []).map((r) => [r.id, r.name]));
  const nameForBooking = (b: ResourceBooking) => b.resourceName || resourceNames.get(b.resourceId) || "Resource";
  const shareUrl = async (url: string, text: string) => {
    tick();
    const r = await Share.share({ message: `${text}: ${url}`, url }).catch(() => null);
    if (r && r.action === Share.sharedAction) haptic("success");
  };
  const refreshing = bookings.isRefetching || (bookingPlus && (resources.isRefetching || resourceInbox.isRefetching || polls.isRefetching || events.isRefetching));
  return (
    <View style={st.screen} testID="scheduling-screen">
      {header}
      {bookingPlus ? (
        <View style={local.tabs} accessibilityRole="tablist" accessibilityLabel="Scheduling sections">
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
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: tab === k }}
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
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => {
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
            {resources.isError ? (
              <Problem q={resources} what="Resources" testID="booking-resources" />
            ) : resourceInbox.isError ? (
              <Problem q={resourceInbox} what="Resource bookings" testID="booking-resource-inbox" />
            ) : resources.isPending || resourceInbox.isPending ? (
              <Loading label="Loading resources" rows={3} variant="task" />
            ) : (
              <>
                {(resourceInbox.data?.pending ?? []).length ? (
                  <View style={{ gap: space.sm }}>
                    <Text style={font.headline}>Pending requests</Text>
                    {(resourceInbox.data?.pending ?? []).map((b) => {
                      const rName = nameForBooking(b);
                      const deciding = bpActions.decideResourceBooking.isPending && bpActions.decideResourceBooking.variables?.id === b.id;
                      const decidingApprove = deciding && bpActions.decideResourceBooking.variables?.approve === true;
                      const decidingDecline = deciding && bpActions.decideResourceBooking.variables?.approve === false;
                      return (
                        <Card key={b.id} style={{ padding: space.md, gap: space.sm }}>
                          <Text style={font.headline}>{b.title || rName}</Text>
                          <Text style={font.small}>{[rName, b.userName].filter(Boolean).join(" · ")}</Text>
                          <View style={{ flexDirection: "row", gap: space.sm }}>
                            <Button
                              label="Approve"
                              loading={decidingApprove}
                              disabled={deciding}
                              onPress={() => bpActions.decideResourceBooking.mutate({ id: b.id, approve: true }, {
                                onSuccess: () => { success(); showQuickToast("Booking approved"); },
                                onError: (e) => showQuickToast(e.message || "Couldn't approve booking", "bad"),
                              })}
                              style={{ flex: 1, minHeight: TOUCH }}
                              testID={`rb-approve-${b.id}`}
                            />
                            <Button
                              label="Decline"
                              variant="secondary"
                              loading={decidingDecline}
                              disabled={deciding}
                              onPress={() => bpActions.decideResourceBooking.mutate({ id: b.id, approve: false }, {
                                onSuccess: () => { success(); showQuickToast("Booking declined"); },
                                onError: (e) => showQuickToast(e.message || "Couldn't decline booking", "bad"),
                              })}
                              style={{ flex: 1, minHeight: TOUCH }}
                              testID={`rb-decline-${b.id}`}
                            />
                          </View>
                        </Card>
                      );
                    })}
                  </View>
                ) : null}
                {(resourceInbox.data?.mine ?? []).length ? (
                  <View style={{ gap: space.sm }}>
                    <Text style={font.headline}>My upcoming reservations</Text>
                    {(resourceInbox.data?.mine ?? []).map((b) => {
                      const rName = nameForBooking(b);
                      const cancelling = bpActions.cancelResourceBooking.isPending && bpActions.cancelResourceBooking.variables === b.id;
                      return (
                        <Card key={b.id} style={{ padding: space.md, flexDirection: "row", alignItems: "center", gap: space.md }}>
                          <View style={{ flex: 1 }}>
                            <Text style={font.headline}>{b.title || rName}</Text>
                            <Text style={font.small}>{rName}</Text>
                          </View>
                          <Button
                            label="Cancel"
                            variant="secondary"
                            loading={cancelling}
                            disabled={bpActions.cancelResourceBooking.isPending}
                            onPress={() => {
                              tick();
                              setCancelTarget({ id: b.id, label: b.title || rName });
                            }}
                            style={{ minHeight: TOUCH }}
                            testID={`rb-cancel-${b.id}`}
                          />
                        </Card>
                      );
                    })}
                  </View>
                ) : null}
                <Text style={font.headline}>Resources</Text>
                {(resources.data ?? []).length ? (
                  (resources.data ?? []).map((r) => {
                    const bookingThis = bpActions.bookResource.isPending && bpActions.bookResource.variables?.resourceId === r.id;
                    return (
                      <Card key={r.id} style={{ padding: space.md, gap: 6 }}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                          <Text style={font.headline}>{r.name}</Text>
                          <Badge label={r.kind} tone="neutral" />
                        </View>
                        <Text style={font.small}>{r.location || r.description}</Text>
                        <Button
                          label="Book 1h now"
                          variant="secondary"
                          loading={bookingThis}
                          disabled={bpActions.bookResource.isPending}
                          onPress={() => {
                            const slot = nextAlignedSlot(r);
                            bpActions.bookResource.mutate(
                              { resourceId: r.id, startsAt: slot.startsAt, endsAt: slot.endsAt, title: "Mobile booking" },
                              {
                                onSuccess: () => {
                                  success();
                                  showQuickToast(r.needsApproval ? "Booking request sent" : "Resource booked");
                                },
                                onError: (e) => showQuickToast(e.message || "Couldn't book resource", "bad"),
                              },
                            );
                          }}
                          testID={`resource-book-${r.id}`}
                        />
                      </Card>
                    );
                  })
                ) : (
                  <EmptyState icon="layers" title="No resources yet" body="Resources added by your team admins show here for booking." />
                )}
              </>
            )}
          </View>
        ) : null}

        {tab === "polls" ? (
          <View style={{ gap: space.md }} testID="booking-polls-panel">
            <Card style={{ padding: space.md, gap: space.sm }}>
              <Text style={font.headline}>Create quick time poll</Text>
              <View style={{ flexDirection: "row", gap: space.sm }}>
                <TextInput
                  value={pollTitle}
                  onChangeText={setPollTitle}
                  placeholder="Poll title"
                  placeholderTextColor={colors.subtle}
                  accessibilityLabel="Poll title"
                  style={local.input}
                  testID="poll-create-title"
                />
                <Button
                  label="Create"
                  loading={bpActions.createPoll.isPending}
                  disabled={!pollTitle.trim() || bpActions.createPoll.isPending}
                  onPress={async () => {
                    if (!pollTitle.trim() || bpActions.createPoll.isPending) return;
                    try {
                      const opt1 = new Date(Date.now() + 86_400_000).toISOString();
                      const opt2 = new Date(Date.now() + 172_800_000).toISOString();
                      await bpActions.createPoll.mutateAsync({ title: pollTitle.trim(), durationMin: 30, options: [opt1, opt2] });
                      setPollTitle("");
                      success();
                      showQuickToast("Time poll created");
                    } catch (e) {
                      showQuickToast(e instanceof Error ? e.message : "Couldn't create poll", "bad");
                    }
                  }}
                  testID="poll-create-btn"
                />
              </View>
            </Card>
            {polls.isPending ? (
              <Loading label="Loading time polls" rows={3} variant="task" />
            ) : polls.isError ? (
              <Problem q={polls} what="Time polls" testID="booking-polls" />
            ) : (polls.data ?? []).length ? (
              (polls.data ?? []).map((pol) => (
                <Pressable
                  key={pol.id}
                  onPress={() => router.push({ pathname: "/booking-poll/[id]", params: { id: pol.id } })}
                  accessibilityRole="button"
                  accessibilityLabel={`${pol.title}, ${pol.options} options, ${pol.votes} votes, ${pol.status}`}
                  testID={`poll-row-${pol.id}`}
                >
                  <Card style={{ padding: space.md, flexDirection: "row", alignItems: "center", gap: space.md }}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={font.headline}>{pol.title}</Text>
                      <Text style={font.small}>{`${pol.options} options, ${pol.votes} votes`}</Text>
                    </View>
                    <Badge label={pol.status} tone={pol.status === "open" ? "ok" : "neutral"} />
                    <Icon name="chevron-right" size={16} color={colors.subtle} />
                  </Card>
                </Pressable>
              ))
            ) : (
              <EmptyState icon="clock" title="No time polls yet" body="Create a quick time poll above to find a slot that works." />
            )}
          </View>
        ) : null}

        {tab === "events" ? (
          <View style={{ gap: space.md }} testID="booking-events-panel">
            {events.isPending ? (
              <Loading label="Loading events" rows={3} variant="task" />
            ) : events.isError ? (
              <Problem q={events} what="Events" testID="booking-events" />
            ) : (events.data ?? []).length ? (
              (events.data ?? []).map((ev) => {
                const going = (ev as BookingEventSummary & { going?: number }).going ?? ev.goingCount ?? 0;
                return (
                  <Pressable
                    key={ev.id}
                    onPress={() => router.push({ pathname: "/booking-event/[id]", params: { id: ev.id } })}
                    accessibilityRole="button"
                    accessibilityLabel={`${ev.title}, ${going} going${ev.location ? `, ${ev.location}` : ""}, ${ev.status}`}
                    testID={`event-row-${ev.id}`}
                  >
                    <Card style={{ padding: space.md, flexDirection: "row", alignItems: "center", gap: space.md }}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={font.headline}>{ev.title}</Text>
                        <Text style={font.small}>{`${going} going${ev.location ? ` · ${ev.location}` : ""}`}</Text>
                      </View>
                      <Badge label={ev.status} tone={ev.status === "published" ? "ok" : "neutral"} />
                      <Icon name="chevron-right" size={16} color={colors.subtle} />
                    </Card>
                  </Pressable>
                );
              })
            ) : (
              <EmptyState icon="calendar" title="No events yet" body="Events made on the web show here with attendee check-in." />
            )}
          </View>
        ) : null}
      </ScrollView>
      <ConfirmSheet
        visible={!!cancelTarget}
        title="Cancel this booking?"
        body={cancelTarget ? `Your reservation for ${cancelTarget.label} will be released.` : ""}
        confirmLabel="Cancel booking"
        cancelLabel="Keep booking"
        busy={bpActions.cancelResourceBooking.isPending}
        onConfirm={() => {
          if (!cancelTarget) return;
          bpActions.cancelResourceBooking.mutate(cancelTarget.id, {
            onSuccess: () => {
              success();
              setCancelTarget(null);
              showQuickToast("Booking cancelled");
            },
            onError: (e) => {
              setCancelTarget(null);
              showQuickToast(e.message || "Couldn't cancel booking", "bad");
            },
          });
        }}
        onClose={() => {
          if (!bpActions.cancelResourceBooking.isPending) setCancelTarget(null);
        }}
        testID="rb-cancel-confirm"
      />
    </View>
  );
}

const local = StyleSheet.create({
  tabs: { flexDirection: "row", marginHorizontal: space.lg, backgroundColor: colors.elevated, borderRadius: radius.md, padding: 3, gap: 3 },
  tab: { flex: 1, minHeight: TOUCH, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  tabActive: { backgroundColor: colors.surface },
  tabText: { fontSize: 13, fontWeight: "500", color: colors.muted },
  tabTextActive: { color: colors.fg, fontWeight: "600" },
  input: { flex: 1, minHeight: TOUCH, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.bg, color: colors.fg, paddingHorizontal: space.md },
});
