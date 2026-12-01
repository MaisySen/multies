/**
 * MPAR4: Workspace Helpdesk queue on the phone (queue views, SLA badges, priority pills, and ticket launch).
 */
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Badge, Button, Chip, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { GlassPill, Hero } from "@/components/m4-ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tr } from "@/i18n";
import { tick } from "@/lib/haptics";
import { slaBadge, TICKET_VIEWS, type TicketPriority, type TicketView } from "@/lib/mpar4";
import { useHelpdeskTickets } from "@/lib/mpar4-queries";
import { colors, space } from "@/theme";

const VIEW_LABELS: Record<TicketView, string> = {
  open: "Open",
  mine: "Mine",
  unassigned: "Unassigned",
  breaching: "Breaching",
  solved: "Solved",
};

const PRIORITY_TONE: Record<TicketPriority, "neutral" | "brand" | "warn" | "bad"> = {
  low: "neutral",
  normal: "brand",
  high: "warn",
  urgent: "bad",
};

export default function HelpdeskScreen() {
  const insets = useSafeAreaInsets();
  const [view, setView] = useState<TicketView>("open");
  const ticketsQ = useHelpdeskTickets(view);

  const header = (
    <ScreenHeader
      title={tr("m.mpar4.helpdesk_title")}
      right={
        <GlassPill
          label={tr("m.mpar4.help_center_title")}
          icon="life-buoy"
          onPress={() => router.push("/help-center" as never)}
          testID="hd-help-center-btn"
        />
      }
    />
  );

  if (ticketsQ.isPending) {
    return (
      <View style={st.screen} testID="helpdesk-screen">
        {header}
        <Loading label="Loading helpdesk queue" rows={5} variant="task" />
      </View>
    );
  }
  if (ticketsQ.isError) {
    return (
      <View style={st.screen} testID="helpdesk-error">
        {header}
        <Problem q={ticketsQ} what="Helpdesk" testID="helpdesk" />
      </View>
    );
  }

  const data = ticketsQ.data;
  if (!data.on) {
    return (
      <View style={st.screen} testID="helpdesk-off">
        {header}
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md }}>
          <EmptyState
            icon="life-buoy"
            title="Helpdesk is off"
            body="Turn on Helpdesk in workspace settings on web to track customer tickets and SLAs."
          />
          <Button
            label={tr("m.mpar4.help_center_title")}
            variant="secondary"
            onPress={() => router.push("/help-center" as never)}
            testID="hd-open-hc-off"
          />
        </ScrollView>
      </View>
    );
  }

  const countFor = (v: TicketView): number | undefined => {
    if (v === "open") return data.counts.open || undefined;
    if (v === "mine") return data.counts.mine || undefined;
    if (v === "unassigned") return data.counts.unassigned || undefined;
    if (v === "breaching") return data.counts.breaching || undefined;
    return undefined;
  };

  return (
    <View style={st.screen} testID="helpdesk-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl }}
        refreshControl={<RefreshControl refreshing={ticketsQ.isRefetching} onRefresh={() => { void ticketsQ.refetch(); }} tintColor={colors.brand} />}
      >
        <Hero
          title={tr("m.mpar4.helpdesk_title")}
          subtitle={`${data.counts.open} open, ${data.counts.breaching} SLA breaching`}
        >
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chips}>
            {TICKET_VIEWS.map((v) => (
              <Chip
                key={v}
                label={VIEW_LABELS[v]}
                count={countFor(v)}
                selected={view === v}
                onPress={() => {
                  tick();
                  setView(v);
                }}
              />
            ))}
          </ScrollView>
        </Hero>

        {data.tickets.length === 0 ? (
          <View style={{ padding: space.lg }}>
            <EmptyState
              icon="check-circle"
              title="Queue is clear"
              body="No tickets match this queue view right now."
            />
          </View>
        ) : (
          <InsetGroup header={`${VIEW_LABELS[view]} tickets (${data.tickets.length})`}>
            {data.tickets.map((t) => {
              const sla = slaBadge(t.sla);
              const sub = `${t.requester.name}${t.requester.email ? ` <${t.requester.email}>` : ""} | ${t.kind.toUpperCase()}`;
              return (
                <GroupRow
                  key={t.id}
                  label={`#${t.number} ${t.subject}`}
                  sub={sub}
                  icon="life-buoy"
                  tile={sla.tone === "bad" ? "red" : sla.tone === "warn" ? "orange" : "teal"}
                  right={
                    <View style={st.badges}>
                      <Badge label={t.priority} tone={PRIORITY_TONE[t.priority]} />
                      <Badge label={sla.label} tone={sla.tone} />
                    </View>
                  }
                  onPress={() => router.push(`/ticket/${t.id}` as never)}
                  testID={`hd-ticket-${t.id}`}
                />
              );
            })}
          </InsetGroup>
        )}

        <InsetGroup header="Self-service">
          <GroupRow
            label={tr("m.mpar4.help_center_title")}
            sub="Review knowledge base articles and public Q&A"
            icon="globe"
            tile="blue"
            onPress={() => router.push("/help-center" as never)}
            testID="hd-goto-help-center"
          />
        </InsetGroup>
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  chips: { gap: space.xs, paddingTop: space.xs },
  badges: { alignItems: "flex-end", gap: 4 },
  muted: { color: colors.muted, fontSize: 13 },
});
