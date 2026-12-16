/**
 * Deals pipeline on the phone: stages in order with totals, Speed-to-Lead KPI strip,
 * search, Create Deal modal with optional contact link, and inline stage move controls.
 */
import { useMemo, useState } from "react";
import {
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  Text,
  TextInput,
  View,
} from "react-native";
import { router, Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GroupRow } from "@/components/grouped";
import { Badge, Button, Chip, EmptyState, Field, Icon, Loading } from "@/components/ui";
import { dealKeys, useDeals, useMoveDeal } from "@/lib/deals-queries";
import { byStage, dealLine, money, pipeline, STAGE_LABEL, STAGE_ORDER, type Deal, type DealStage } from "@/lib/deals";
import { noAccess, useContacts } from "@/lib/contacts-queries";
import { contactName } from "@/lib/contacts";
import { useSession } from "@/lib/session";
import { openWebPage } from "@/lib/web-open";
import { isApiError } from "@/api/transport";
import { colors, font, radius, space, TOUCH } from "@/theme";

interface SpeedToLeadKpis {
  medianSec: number | null;
  slaPct: number | null;
  uncontacted: number | null;
  totalLeads: number | null;
}

function asNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function parseSpeedToLeadKpis(raw: unknown): SpeedToLeadKpis | null {
  const root = asObj(raw);
  if (!root) return null;
  const stl = asObj(root.overview) ?? asObj(root.speedToLead) ?? asObj(root.summary) ?? asObj(root.kpis) ?? root;

  const msDirect =
    asNumber(stl.medianSpeedToLeadMs) ??
    asNumber(stl.avgSpeedToLeadMs) ??
    asNumber(stl.averageSpeedToLeadMs) ??
    asNumber(stl.medianResponseMs) ??
    asNumber(stl.medianMs) ??
    asNumber(root.medianSpeedToLeadMs) ??
    asNumber(root.avgSpeedToLeadMs) ??
    asNumber(root.averageSpeedToLeadMs) ??
    asNumber(root.medianResponseMs);
  const secDirect =
    asNumber(stl.medianResponseSec) ??
    asNumber(stl.medianResponseSeconds) ??
    asNumber(stl.medianSeconds) ??
    asNumber(root.medianResponseSec) ??
    asNumber(root.medianResponseSeconds);
  const medianSec = msDirect !== null ? Math.round(msDirect / 1000) : secDirect !== null ? secDirect : null;

  const slaPct =
    asNumber(stl.slaUnder15mPct) ??
    asNumber(stl.slaUnder5mPct) ??
    asNumber(stl.slaMetPct) ??
    asNumber(stl.withinSlaPct) ??
    asNumber(stl.within5MinPct) ??
    asNumber(stl.contactRatePct) ??
    asNumber(root.slaUnder15mPct) ??
    asNumber(root.slaUnder5mPct) ??
    asNumber(root.slaMetPct) ??
    asNumber(root.withinSlaPct) ??
    asNumber(root.contactRatePct);

  const uncontacted =
    asNumber(stl.uncontactedLeads) ??
    asNumber(stl.uncontactedCount) ??
    asNumber(root.uncontactedLeads) ??
    asNumber(root.uncontactedCount);

  const totalLeads =
    asNumber(stl.totalAssignedLeads) ??
    asNumber(stl.totalLeads) ??
    asNumber(stl.leadCount) ??
    asNumber(root.totalAssignedLeads) ??
    asNumber(root.totalLeads) ??
    asNumber(root.leadCount);

  if (medianSec === null && slaPct === null && uncontacted === null && totalLeads === null) {
    return null;
  }
  return { medianSec, slaPct, uncontacted, totalLeads };
}

function formatResponseTime(sec: number | null): string {
  if (sec === null) return "No data";
  if (sec < 60) return `${Math.max(0, Math.round(sec))}s`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  if (m < 60) return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

function inlineStageActions(stage: DealStage): { next: DealStage; label: string; tone?: "primary" | "secondary" | "danger" }[] {
  if (stage === "lead") {
    return [
      { next: "qualified", label: "Qualified", tone: "primary" },
      { next: "lost", label: "Lost", tone: "danger" },
    ];
  }
  if (stage === "qualified") {
    return [
      { next: "proposal", label: "Proposal", tone: "primary" },
      { next: "won", label: "Won", tone: "secondary" },
      { next: "lost", label: "Lost", tone: "danger" },
    ];
  }
  if (stage === "proposal") {
    return [
      { next: "won", label: "Mark Won", tone: "primary" },
      { next: "lost", label: "Mark Lost", tone: "danger" },
    ];
  }
  return [{ next: "qualified", label: "Reopen", tone: "secondary" }];
}

export default function Deals() {
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const { transport, status } = useSession();
  const q = useDeals();
  const move = useMoveDeal();
  const contactsQuery = useContacts("");
  const [filter, setFilter] = useState("");
  const [movingId, setMovingId] = useState<string | null>(null);

  // Create Deal modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [dealTitle, setDealTitle] = useState("");
  const [dealValue, setDealValue] = useState("");
  const [dealStage, setDealStage] = useState<DealStage>("lead");
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);
  const [contactSearch, setContactSearch] = useState("");

  // Speed-to-Lead KPI strip (gracefully hidden when endpoint returns 404 / flag off)
  const analyticsQuery = useQuery({
    queryKey: ["crm-analytics-overview"],
    enabled: status === "signedIn",
    retry: false,
    staleTime: 60_000,
    queryFn: () => transport.request<unknown>("GET", "/crm/analytics/overview"),
  });

  const kpis = useMemo(() => parseSpeedToLeadKpis(analyticsQuery.data), [analyticsQuery.data]);

  const createDealMutation = useMutation({
    mutationFn: () => {
      const parsedVal = dealValue.trim() ? Number(dealValue.replace(/[^0-9.]/g, "")) : 0;
      const safeVal = Number.isFinite(parsedVal) && parsedVal >= 0 ? parsedVal : 0;
      return transport.request<{ deal: Deal }>("POST", "/deals", {
        title: dealTitle.trim(),
        value: safeVal,
        stage: dealStage,
        contactId: selectedContactId || null,
      });
    },
    onSuccess: () => {
      setDealTitle("");
      setDealValue("");
      setDealStage("lead");
      setSelectedContactId(null);
      setContactSearch("");
      setCreateOpen(false);
      qc.invalidateQueries({ queryKey: dealKeys.all });
    },
    onError: (err) => {
      const msg = isApiError(err) && err.status === 403
        ? "You do not have permission to create deals."
        : isApiError(err)
          ? err.message
          : "Check your connection and try again.";
      Alert.alert("Could not create deal", msg);
    },
  });

  const handleMove = (dealId: string, nextStage: DealStage) => {
    setMovingId(dealId);
    move.mutate(
      { id: dealId, stage: nextStage },
      {
        onSettled: () => setMovingId(null),
        onError: (e) => {
          Alert.alert(
            "Couldn't move this deal",
            isApiError(e) && e.status === 403
              ? "You don't have permission to change deals."
              : "Check your connection and try again.",
          );
        },
      },
    );
  };

  const handleCreateSubmit = () => {
    if (!dealTitle.trim()) {
      Alert.alert("Deal title required", "Enter a short title for this deal.");
      return;
    }
    createDealMutation.mutate();
  };

  const contactChoices = useMemo(() => {
    const all = contactsQuery.data?.contacts ?? [];
    const term = contactSearch.trim().toLowerCase();
    return all
      .filter((c) => !term || [c.name, c.email, c.phone].some((x) => x?.toLowerCase().includes(term)))
      .slice(0, 12);
  }, [contactsQuery.data?.contacts, contactSearch]);

  const header = (
    <Stack.Screen
      options={{
        title: "Deals",
        headerRight: () => (
          <Pressable
            onPress={() => setCreateOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="New deal"
            testID="deals-header-add"
            style={{ minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center" }}
          >
            <Icon name="plus" size={22} color={colors.brand} />
          </Pressable>
        ),
      }}
    />
  );

  const createModal = (
    <Modal
      visible={createOpen}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => setCreateOpen(false)}
    >
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top || space.lg }} testID="create-deal-modal">
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: space.lg,
            paddingBottom: space.md,
            borderBottomWidth: 1,
            borderBottomColor: colors.line,
          }}
        >
          <Text style={font.heading}>New Deal</Text>
          <Pressable
            onPress={() => setCreateOpen(false)}
            accessibilityRole="button"
            accessibilityLabel="Close New Deal"
            style={{ minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center" }}
            testID="create-deal-close"
          >
            <Icon name="x" size={22} color={colors.fg} />
          </Pressable>
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
        >
          <Field
            label="Deal title"
            value={dealTitle}
            onChangeText={setDealTitle}
            placeholder="Annual fleet supply"
            testID="create-deal-title"
          />
          <Field
            label="Value (AUD)"
            value={dealValue}
            onChangeText={setDealValue}
            placeholder="5000"
            keyboardType="numeric"
            testID="create-deal-value"
          />
          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.muted, fontSize: 13.5, fontWeight: "500" }}>Stage</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
              {STAGE_ORDER.map((s) => (
                <Chip
                  key={s}
                  label={STAGE_LABEL[s]}
                  selected={dealStage === s}
                  onPress={() => setDealStage(s)}
                />
              ))}
            </View>
          </View>
          <View style={{ gap: 8 }}>
            <Text style={{ color: colors.muted, fontSize: 13.5, fontWeight: "500" }}>Link contact (optional)</Text>
            <TextInput
              value={contactSearch}
              onChangeText={setContactSearch}
              placeholder="Filter contacts"
              placeholderTextColor={colors.subtle}
              style={{
                minHeight: TOUCH,
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.lineStrong,
                backgroundColor: colors.surface,
                color: colors.fg,
                paddingHorizontal: space.md,
                fontSize: 15,
              }}
              testID="create-deal-contact-search"
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.xs }}>
              <Chip
                label="None"
                selected={selectedContactId === null}
                onPress={() => setSelectedContactId(null)}
              />
              {contactChoices.map((c) => (
                <Chip
                  key={c.id}
                  label={contactName(c) || c.phone || "Contact"}
                  selected={selectedContactId === c.id}
                  onPress={() => setSelectedContactId(c.id)}
                />
              ))}
            </ScrollView>
          </View>
          <Button
            label="Create Deal"
            icon="check"
            loading={createDealMutation.isPending}
            onPress={handleCreateSubmit}
            testID="create-deal-submit"
          />
        </ScrollView>
      </View>
    </Modal>
  );

  if (q.isPending) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        {header}
        <Loading label="Loading deals" rows={6} variant="task" />
      </View>
    );
  }

  if (q.isError) {
    const denied = noAccess(q.error);
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="deals-error">
        {header}
        <EmptyState
          icon={denied ? "lock" : "alert-circle"}
          title={denied ? "Deals aren't open to you" : "Couldn't load deals"}
          body={denied ? "Ask an admin of this workspace for access." : "Check your connection and try again."}
          action={denied ? undefined : <Button label="Retry" onPress={() => q.refetch()} testID="deals-retry" />}
        />
      </View>
    );
  }

  const total = q.data?.deals.length ?? 0;
  if (!total) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }} testID="deals-empty">
        {header}
        <EmptyState
          icon="dollar-sign"
          title="No deals yet"
          body="Create your first deal right here, or add one on the web."
          action={
            <View style={{ gap: space.sm, width: "100%", maxWidth: 260 }}>
              <Button label="New Deal" icon="plus" onPress={() => setCreateOpen(true)} testID="deals-empty-create" />
              <Button
                label="Open Deals on the web"
                icon="external-link"
                variant="secondary"
                onPress={() => openWebPage(transport, "/app/deals")}
                testID="deals-open-web"
              />
            </View>
          }
        />
        {createModal}
      </View>
    );
  }

  const p = pipeline(q.data);
  const sections = byStage(q.data, filter)
    .filter((s) => s.items.length || !filter)
    .map((s) => ({ ...s, data: s.items }));

  const onRefresh = () => {
    q.refetch();
    analyticsQuery.refetch();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="deals-screen">
      {header}
      <SectionList
        sections={sections}
        keyExtractor={(d) => d.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: insets.bottom + space.xl }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={onRefresh} tintColor={colors.muted} />}
        ListHeaderComponent={
          <View style={{ gap: space.md, paddingTop: space.md }}>
            {/* Top Speed-to-Lead KPI Strip (gracefully hidden when flag is off / 404) */}
            {kpis ? (
              <View
                style={{
                  backgroundColor: colors.surface,
                  borderRadius: radius.lg,
                  borderWidth: 1,
                  borderColor: colors.line,
                  padding: space.md,
                  gap: space.xs,
                }}
                testID="deals-speed-to-lead"
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Badge label="Speed to Lead" tone="brand" icon="zap" />
                  {kpis.totalLeads !== null ? (
                    <Text style={font.tiny}>{kpis.totalLeads} leads</Text>
                  ) : null}
                </View>
                <View style={{ flexDirection: "row", gap: space.md, marginTop: 4 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={font.tiny}>Median reply</Text>
                    <Text style={[font.headline, { color: colors.fg }]} numberOfLines={1}>
                      {formatResponseTime(kpis.medianSec)}
                    </Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={font.tiny}>SLA met</Text>
                    <Text style={[font.headline, { color: colors.fg }]} numberOfLines={1}>
                      {kpis.slaPct !== null ? `${Math.round(kpis.slaPct)}%` : "No data"}
                    </Text>
                  </View>
                  <View style={{ flexShrink: 0, minWidth: 64 }}>
                    <Text style={font.tiny}>Uncontacted</Text>
                    <Text style={[font.headline, { color: (kpis.uncontacted ?? 0) > 0 ? colors.warn : colors.fg }]} numberOfLines={1}>
                      {kpis.uncontacted !== null ? kpis.uncontacted : 0}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* Open Pipeline Summary */}
            <View
              accessible
              accessibilityLabel={`Open pipeline: ${p.count} deals worth ${money(p.value)}, forecast ${money(p.forecast)}`}
              style={{ flexDirection: "row", backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md, gap: space.md }}
              testID="deals-pipeline"
            >
              <View style={{ flex: 1 }}>
                <Text style={font.tiny}>Open pipeline</Text>
                <Text style={[font.headline, { color: colors.fg }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                  {money(p.value)}
                </Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={font.tiny}>Forecast</Text>
                <Text style={[font.headline, { color: colors.fg }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                  {money(p.forecast)}
                </Text>
              </View>
              <View style={{ flexShrink: 0, minWidth: 44 }}>
                <Text style={font.tiny}>Open</Text>
                <Text style={[font.headline, { color: colors.fg }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                  {p.count}
                </Text>
              </View>
            </View>

            {/* Search + New Deal button */}
            <View style={{ flexDirection: "row", gap: space.sm, alignItems: "center" }}>
              <View
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: space.sm,
                  minHeight: TOUCH,
                  paddingHorizontal: space.md,
                  borderRadius: radius.md,
                  backgroundColor: colors.elevated,
                }}
              >
                <Icon name="search" size={18} color={colors.subtle} />
                <TextInput
                  value={filter}
                  onChangeText={setFilter}
                  placeholder="Search deals"
                  placeholderTextColor={colors.subtle}
                  accessibilityLabel="Search deals"
                  testID="deals-search"
                  autoCorrect={false}
                  autoCapitalize="none"
                  returnKeyType="search"
                  selectionColor={colors.brand}
                  style={{ flex: 1, minHeight: TOUCH, color: colors.fg, fontSize: 17 }}
                />
              </View>
              <Button
                label="New"
                icon="plus"
                onPress={() => setCreateOpen(true)}
                testID="deals-add"
              />
            </View>
          </View>
        }
        ListEmptyComponent={<EmptyState icon="search" title="No matching deals" body="Try another name or company." />}
        renderSectionHeader={({ section }) => (
          <View
            style={{ flexDirection: "row", justifyContent: "space-between", paddingTop: space.lg, paddingBottom: space.xs, paddingHorizontal: space.xs }}
            accessibilityRole="header"
            accessible
            accessibilityLabel={`${section.name}, ${section.data.length} ${section.data.length === 1 ? "deal" : "deals"}, ${money(section.total)}`}
          >
            <Text style={[font.tiny, { fontWeight: "600", color: colors.muted }]}>
              {section.name.toUpperCase()} · {section.data.length}
            </Text>
            <Text style={[font.tiny, { color: colors.muted }]}>{money(section.total)}</Text>
          </View>
        )}
        renderItem={({ item, index, section }) => {
          const actions = inlineStageActions(item.stage);
          const busy = move.isPending && movingId === item.id;
          return (
            <View
              style={{
                backgroundColor: colors.surface,
                borderTopLeftRadius: index === 0 ? radius.lg : 0,
                borderTopRightRadius: index === 0 ? radius.lg : 0,
                borderBottomLeftRadius: index === section.data.length - 1 ? radius.lg : 0,
                borderBottomRightRadius: index === section.data.length - 1 ? radius.lg : 0,
                borderBottomWidth: index < section.data.length - 1 ? 1 : 0,
                borderBottomColor: colors.line,
                overflow: "hidden",
              }}
            >
              <GroupRow
                testID={`deal-${item.id}`}
                label={item.title}
                sub={dealLine(item) || null}
                value={money(item.value, item.currency)}
                onPress={() => router.push({ pathname: "/deal/[id]", params: { id: item.id } })}
              />
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: space.xs,
                  paddingHorizontal: space.md,
                  paddingBottom: space.sm,
                }}
              >
                {actions.map((act) => (
                  <Pressable
                    key={act.next}
                    disabled={busy}
                    onPress={() => handleMove(item.id, act.next)}
                    accessibilityRole="button"
                    accessibilityLabel={`Move ${item.title} to ${STAGE_LABEL[act.next]}`}
                    testID={`deal-move-${item.id}-${act.next}`}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: radius.pill,
                      borderWidth: 1,
                      borderColor:
                        act.tone === "danger"
                          ? "rgba(196,24,40,0.3)"
                          : act.tone === "primary"
                            ? colors.brandLine
                            : colors.lineStrong,
                      backgroundColor: pressed
                        ? colors.hover
                        : act.tone === "danger"
                          ? colors.badSoft
                          : act.tone === "primary"
                            ? colors.brandSoft
                            : colors.elevated,
                      opacity: busy ? 0.5 : 1,
                    })}
                  >
                    <Icon
                      name={act.tone === "danger" ? "x" : "arrow-right"}
                      size={12}
                      color={
                        act.tone === "danger"
                          ? colors.bad
                          : act.tone === "primary"
                            ? colors.brandHover
                            : colors.muted
                      }
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color:
                          act.tone === "danger"
                            ? colors.bad
                            : act.tone === "primary"
                              ? colors.brandHover
                              : colors.fg,
                      }}
                    >
                      {act.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          );
        }}
        renderSectionFooter={({ section }) =>
          !section.data.length ? (
            <View style={{ backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md }}>
              <Text style={font.tiny}>No deals in this stage</Text>
            </View>
          ) : null
        }
      />
      {createModal}
    </View>
  );
}
