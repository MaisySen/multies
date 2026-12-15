/**
 * Native Lead Inbox (Privyr-style): Duty toggle, Quick Add & Send modal,
 * Power Dialer, Uncontacted / Follow-Ups / Hot Views / All tabs,
 * live view telemetry, and 1-tap WhatsApp & Call buttons on every row.
 */
import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar, Badge, Banner, Button, Card, Chip, EmptyState, Field, Icon, Loading, TILE } from "@/components/ui";
import { LoadError, NoAccess, SearchBox } from "@/components/m1-work";
import { useOffline } from "@/lib/offline";
import { contactSearchTerm, telUrl, type ContactView } from "@/lib/contacts";
import { noAccess } from "@/lib/contacts-queries";
import {
  buildSmsUrl,
  buildWhatsAppUrl,
  formatFollowUpLabel,
  humanLeadSource,
  humanLeadState,
  isLeadUncontacted,
  leadStateTone,
  renderClientMerge,
} from "@/lib/lead-format";
import { useSession } from "@/lib/session";
import { timeAgo } from "@/lib/format";
import { isApiError } from "@/api/transport";
import { colors, font, radius, space, TOUCH } from "@/theme";

type LeadTab = "uncontacted" | "follow_ups" | "hot_views" | "all";
type QuickSendMode = "save_only" | "whatsapp" | "sms";
type CallOutcome = "connected" | "no_answer" | "voicemail" | "busy" | "wrong_number";

export interface LeadRow extends ContactView {
  phoneE164?: string | null;
  whatsappId?: string | null;
  leadState?: string | null;
  leadStatus?: string | null;
  leadSource?: string | null;
  firstResponseAt?: string | null;
  followUpAt?: string | null;
  lastViewedContentAt?: string | null;
  ownerUserId?: string | null;
}

interface DutyMemberRow {
  orgId: string;
  userId: string;
  onDuty: boolean;
  subteamId: string | null;
  timezone: string;
}

const LEAD_SOURCES = [
  { id: "manual", label: "Manual" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "phone_call", label: "Phone Call" },
  { id: "walk_in", label: "Walk-In" },
  { id: "referral", label: "Referral" },
] as const;

const CALL_OUTCOMES: { id: CallOutcome; label: string }[] = [
  { id: "connected", label: "Connected" },
  { id: "no_answer", label: "No answer" },
  { id: "voicemail", label: "Voicemail" },
  { id: "busy", label: "Busy" },
  { id: "wrong_number", label: "Wrong number" },
];

const MAX_DIALER_QUEUE = 50;

function leadDisplayName(c: Pick<LeadRow, "name" | "email" | "phone" | "phoneE164">): string {
  return (c.name || "").trim() || (c.phone || c.phoneE164 || "").trim() || (c.email || "").trim() || "New Lead";
}

async function openExternal(url: string, label: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(`Could not open ${label}`, "Check that the app is installed on this phone.");
  }
}

export function parsePastedContactInfo(raw: string): { name?: string; phone?: string; email?: string } {
  const text = raw.trim();
  if (!text) return {};
  let name: string | undefined;
  let phone: string | undefined;
  let email: string | undefined;

  const fnMatch = /^FN(?:;[^:]*)?:(.+)$/im.exec(text);
  if (fnMatch?.[1]?.trim()) name = fnMatch[1].trim();
  const telMatch = /^TEL(?:;[^:]*)?:(.+)$/im.exec(text);
  if (telMatch?.[1]?.trim()) phone = telMatch[1].trim();
  const vEmailMatch = /^EMAIL(?:;[^:]*)?:(.+)$/im.exec(text);
  if (vEmailMatch?.[1]?.trim()) email = vEmailMatch[1].trim();

  if (!email) {
    const emailRe = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(text);
    if (emailRe?.[0]) email = emailRe[0].trim();
  }
  if (!phone) {
    const phoneRe = /(?:\+?\d[\d\s\-().]{6,}\d)/.exec(text);
    if (phoneRe?.[0]) phone = phoneRe[0].trim();
  }
  if (!name) {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length >= 2 &&
          !/^(?:BEGIN|END|VERSION|N|FN|TEL|EMAIL|ORG|ADR|NOTE|PRODID):/i.test(l) &&
          !l.includes("@") &&
          !/^\+?\d[\d\s\-().]{6,}$/.test(l),
      );
    if (lines[0]) {
      name = lines[0].replace(/^name\s*:\s*/i, "").trim().slice(0, 80);
    }
  }
  return { name, phone, email };
}

export default function LeadsScreen() {
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ quickAdd?: string }>();
  const { transport, me, status } = useSession();
  const offline = useOffline();
  const signedIn = status === "signedIn";

  const [tab, setTab] = useState<LeadTab>("uncontacted");
  const [searchText, setSearchText] = useState("");
  const [q, setQ] = useState("");

  // Quick Add & Send modal state
  const [addOpen, setAddOpen] = useState(params.quickAdd === "1");
  const [pasteText, setPasteText] = useState("");
  const [newName, setNewName] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newCountryCode, setNewCountryCode] = useState("61");
  const [newEmail, setNewEmail] = useState("");
  const [newSource, setNewSource] = useState<string>("manual");
  const [sendMode, setSendMode] = useState<QuickSendMode>("whatsapp");
  const [quickMessage, setQuickMessage] = useState("Hi @clientName, thanks for reaching out. How can I help?");

  // Power Dialer modal state
  const [dialerOpen, setDialerOpen] = useState(false);
  const [dialerSessionId, setDialerSessionId] = useState<string | null>(null);
  const [dialerQueue, setDialerQueue] = useState<LeadRow[]>([]);
  const [dialerIndex, setDialerIndex] = useState(0);
  const [dialerNote, setDialerNote] = useState("");
  const [dialerDoneCount, setDialerDoneCount] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setQ(contactSearchTerm(searchText)), 200);
    return () => clearTimeout(t);
  }, [searchText]);

  const leadsQuery = useQuery({
    queryKey: ["crm-leads-inbox", q],
    enabled: signedIn,
    retry: false,
    queryFn: async () => {
      const params = new URLSearchParams({ limit: "200" });
      if (q) params.set("q", q);
      try {
        return await transport.request<{ contacts: LeadRow[]; total: number }>(
          "GET",
          `/crm/leads/contacts?${params.toString()}`,
        );
      } catch (err) {
        if (isApiError(err) && err.status === 404) {
          return await transport.request<{ contacts: LeadRow[]; total: number }>(
            "GET",
            `/contacts?limit=100${q ? `&q=${encodeURIComponent(q)}` : ""}`,
          );
        }
        throw err;
      }
    },
  });

  const dutyQuery = useQuery({
    queryKey: ["crm-leads-duty"],
    enabled: signedIn,
    retry: false,
    staleTime: 30_000,
    queryFn: () => transport.request<{ members: DutyMemberRow[] }>("GET", "/crm/leads/duty"),
  });

  const myUserId = me?.user?.id ?? "";
  const myDutyRow = useMemo(
    () => (dutyQuery.data?.members ?? []).find((m) => m.userId === myUserId),
    [dutyQuery.data?.members, myUserId],
  );
  const [localOnDuty, setLocalOnDuty] = useState<boolean | null>(null);
  const onDuty = localOnDuty !== null ? localOnDuty : myDutyRow ? myDutyRow.onDuty : true;

  const dutyMutation = useMutation({
    mutationFn: (nextOnDuty: boolean) =>
      transport.request<{ ok: true; onDuty: boolean }>("PUT", "/crm/leads/duty", {
        onDuty: nextOnDuty,
        timezone: me?.organization?.timezone || "UTC",
      }),
    onMutate: (next) => setLocalOnDuty(next),
    onSuccess: (res) => {
      setLocalOnDuty(res.onDuty);
      qc.invalidateQueries({ queryKey: ["crm-leads-duty"] });
    },
    onError: (err, next) => {
      setLocalOnDuty(!next);
      const msg = isApiError(err) && err.status === 404
        ? "Lead routing duty is not enabled for this workspace."
        : "Check your connection and try again.";
      Alert.alert("Could not update duty status", msg);
    },
  });

  const quickAddMutation = useMutation({
    mutationFn: async () => {
      const fullName = newName.trim();
      const greetName = newDisplayName.trim() || fullName;
      const phone = newPhone.trim() || null;
      const email = newEmail.trim() || null;
      const cc = newCountryCode.replace(/\D/g, "") || "61";

      let contactId = "";
      try {
        const res = await transport.request<{
          duplicate?: boolean;
          contactId: string;
          canonicalContactId?: string;
        }>("POST", "/crm/leads/intake", {
          source: newSource,
          externalEventId: `mobile-quick-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: fullName || greetName || undefined,
          phone,
          defaultCountryCode: cc,
          email,
          notes: newDisplayName.trim() && newDisplayName.trim() !== fullName
            ? `Preferred name: ${newDisplayName.trim()}`
            : undefined,
        });
        contactId = res.canonicalContactId || res.contactId;
      } catch (err) {
        if (isApiError(err) && err.status === 404) {
          const fallback = await transport.request<{ contact?: { id: string }; id?: string }>("POST", "/contacts", {
            name: fullName || greetName || phone || email || "New Lead",
            phone,
            email: email ?? "",
          });
          contactId = fallback.contact?.id ?? fallback.id ?? "";
        } else {
          throw err;
        }
      }

      const merged = renderClientMerge(quickMessage, greetName || "there", email, phone);
      let handoffUrl: string | null = null;
      if (sendMode !== "save_only" && phone) {
        const channel = sendMode === "whatsapp" ? "whatsapp_link" : "sms";
        if (contactId) {
          try {
            const sent = await transport.request<{ handoffUrl: string | null }>("POST", "/crm/engage/outreach/send", {
              requestId: `mob_qa_${contactId}_${Date.now()}`,
              contactId,
              channel,
              body: merged,
              senderName: me?.user?.name || undefined,
              humanInitiated: true,
            });
            handoffUrl = sent.handoffUrl;
          } catch {
            // Fall through to local URL handoff
          }
        }
        if (!handoffUrl) {
          handoffUrl = sendMode === "whatsapp"
            ? buildWhatsAppUrl(phone, merged)
            : buildSmsUrl(phone, merged);
        }
      }
      return { contactId, handoffUrl, mode: sendMode };
    },
    onSuccess: (res) => {
      setNewName("");
      setNewDisplayName("");
      setNewPhone("");
      setNewEmail("");
      setAddOpen(false);
      qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
      qc.invalidateQueries({ queryKey: ["contacts"] });
      if (res.handoffUrl) {
        openExternal(res.handoffUrl, res.mode === "whatsapp" ? "WhatsApp" : "Messages");
      }
    },
    onError: (err) => {
      Alert.alert("Could not save lead", isApiError(err) ? err.message : "Check your connection and try again.");
    },
  });

  const startDialerMutation = useMutation({
    mutationFn: async (queue: LeadRow[]) => {
      try {
        const res = await transport.request<{ session: { id: string } }>("POST", "/crm/engage/dialer/sessions", {
          name: "Mobile Lead Dialer",
          channel: "call",
          contactIds: queue.map((c) => c.id),
        });
        return { sessionId: res.session.id, queue };
      } catch (err) {
        if (isApiError(err) && err.status === 404) {
          return { sessionId: null, queue };
        }
        throw err;
      }
    },
    onSuccess: ({ sessionId, queue }) => {
      setDialerSessionId(sessionId);
      setDialerQueue(queue);
      setDialerIndex(0);
      setDialerNote("");
      setDialerDoneCount(0);
      setDialerOpen(true);
    },
    onError: (err) => {
      Alert.alert("Could not start Power Dialer", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const advanceDialerMutation = useMutation({
    mutationFn: async ({ contactId, outcome, notes }: { contactId: string; outcome: CallOutcome; notes: string }) => {
      if (dialerSessionId) {
        await transport.request("POST", `/crm/engage/dialer/sessions/${encodeURIComponent(dialerSessionId)}/advance`, {
          contactId,
          outcome,
          notes: notes.trim() || undefined,
        });
      } else {
        await transport
          .request("POST", "/crm/engage/outreach/call-log", {
            contactId,
            outcome,
            notes: notes.trim() || undefined,
          })
          .catch(() => undefined);
      }
    },
    onSuccess: () => {
      setDialerDoneCount((n) => n + 1);
      setDialerNote("");
      setDialerIndex((i) => i + 1);
      qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
      qc.invalidateQueries({ queryKey: ["contacts"] });
    },
    onError: (err) => {
      Alert.alert("Could not log outcome", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const allLeads = useMemo(() => leadsQuery.data?.contacts ?? [], [leadsQuery.data?.contacts]);

  const filteredLeads = useMemo(() => {
    const term = searchText.trim().toLowerCase();
    if (!term) return allLeads;
    return allLeads.filter((lead) =>
      [lead.name, lead.phone, lead.phoneE164, lead.email].some((field) =>
        (field ?? "").toLowerCase().includes(term),
      ),
    );
  }, [allLeads, searchText]);

  const uncontactedRows = useMemo(() => filteredLeads.filter(isLeadUncontacted), [filteredLeads]);
  const followUpRows = useMemo(
    () =>
      filteredLeads
        .filter((c) => !!c.followUpAt)
        .sort((a, b) => (a.followUpAt ?? "").localeCompare(b.followUpAt ?? "")),
    [filteredLeads],
  );
  const hotViewRows = useMemo(
    () =>
      filteredLeads
        .filter((c) => !!c.lastViewedContentAt)
        .sort((a, b) => (b.lastViewedContentAt ?? "").localeCompare(a.lastViewedContentAt ?? "")),
    [filteredLeads],
  );

  const visibleRows = useMemo(() => {
    if (tab === "uncontacted") return uncontactedRows;
    if (tab === "follow_ups") return followUpRows;
    if (tab === "hot_views") return hotViewRows;
    return filteredLeads;
  }, [tab, uncontactedRows, followUpRows, hotViewRows, filteredLeads]);

  const launchPowerDialer = () => {
    const sourcePool =
      uncontactedRows.filter((c) => !!telUrl(c.phone || c.phoneE164)).length > 0
        ? uncontactedRows.filter((c) => !!telUrl(c.phone || c.phoneE164))
        : visibleRows.filter((c) => !!telUrl(c.phone || c.phoneE164));
    const queue = sourcePool.slice(0, MAX_DIALER_QUEUE);
    if (queue.length === 0) {
      Alert.alert("No callable leads", "Add a phone number to at least one lead to launch the Power Dialer.");
      return;
    }
    startDialerMutation.mutate(queue);
  };

  const handleQuickAddSubmit = () => {
    if (!newPhone.trim() && !newEmail.trim()) {
      Alert.alert("Phone or email required", "Enter at least a phone number or an email address.");
      return;
    }
    if (sendMode !== "save_only" && !newPhone.trim()) {
      Alert.alert("Phone required to send", "Add a phone number or switch to Save Lead only.");
      return;
    }
    quickAddMutation.mutate();
  };

  const handleQuickWhatsApp = (lead: LeadRow) => {
    const name = leadDisplayName(lead);
    const url = buildWhatsAppUrl(
      lead.whatsappId || lead.phoneE164 || lead.phone,
      `Hi ${name}, following up on your inquiry.`,
    );
    if (!url) {
      Alert.alert("No phone number", "Add a phone number on this lead to open WhatsApp.");
      return;
    }
    openExternal(url, "WhatsApp");
  };

  const handleQuickCall = (lead: LeadRow) => {
    const url = telUrl(lead.phone || lead.phoneE164);
    if (!url) {
      Alert.alert("No phone number", "Add a phone number on this lead to place a call.");
      return;
    }
    openExternal(url, "the phone app");
  };

  const header = (
    <Stack.Screen
      options={{
        title: "Leads",
        headerRight: () => (
          <Pressable
            onPress={() => setAddOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="Quick Add and Send"
            testID="leads-header-add"
            style={{ minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center" }}
          >
            <Icon name="plus" size={22} color={colors.brand} />
          </Pressable>
        ),
      }}
    />
  );

  if (noAccess(leadsQuery.error)) return <>{header}<NoAccess what="Leads" /></>;

  const onRefresh = () => {
    leadsQuery.refetch();
    dutyQuery.refetch();
  };

  const currentDialLead = dialerQueue[dialerIndex] ?? null;
  const dialerComplete = dialerOpen && !currentDialLead && dialerQueue.length > 0;
  const quickAddPreview = renderClientMerge(
    quickMessage,
    newDisplayName.trim() || newName.trim() || "there",
    newEmail.trim() || null,
    newPhone.trim() || null,
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }} testID="leads-screen">
      {header}
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ paddingTop: space.md, paddingBottom: insets.bottom + space.xxl, gap: space.md }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={leadsQuery.isRefetching} onRefresh={onRefresh} />}
      >
        {offline ? (
          <View style={{ marginHorizontal: space.lg }}>
            <Banner text="You are offline. Leads sync when your connection returns." />
          </View>
        ) : null}

        {/* Duty Bar */}
        <View
          style={{
            marginHorizontal: space.lg,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            backgroundColor: colors.surface,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.line,
            paddingHorizontal: space.md,
            paddingVertical: space.sm,
            gap: space.sm,
          }}
          testID="leads-duty-bar"
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, flex: 1 }}>
            <Badge label={onDuty ? "On Duty" : "Off Duty"} tone={onDuty ? "ok" : "neutral"} icon="zap" />
            <Text style={[font.tiny, { flex: 1 }]} numberOfLines={1}>
              {onDuty ? "Receiving instant new leads" : "Paused for new lead routing"}
            </Text>
          </View>
          <Switch
            value={onDuty}
            disabled={dutyMutation.isPending}
            onValueChange={(next) => dutyMutation.mutate(next)}
            accessibilityLabel="Lead routing duty toggle"
            testID="leads-duty-switch"
            trackColor={{ true: TILE.green, false: colors.elevated }}
          />
        </View>

        {/* Primary Action Row: Quick Add & Send + Power Dialer */}
        <View style={{ marginHorizontal: space.lg, flexDirection: "row", gap: space.sm }}>
          <Button
            label="Quick Add & Send"
            icon="plus"
            variant="primary"
            onPress={() => setAddOpen(true)}
            style={{ flex: 1 }}
            testID="leads-quick-add"
          />
          <Button
            label="Power Dialer"
            icon="smartphone"
            variant="secondary"
            loading={startDialerMutation.isPending}
            onPress={launchPowerDialer}
            style={{ flex: 1 }}
            testID="leads-power-dialer"
          />
        </View>

        {/* Sibling Lead CRM Shortcuts */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: space.lg, gap: space.xs }}
        >
          <Chip label="Actions Due" onPress={() => router.push("/leads-actions" as never)} />
          <Chip label="Content Library" onPress={() => router.push("/leads-content" as never)} />
          <Chip label="Team SLA" onPress={() => router.push("/leads-team" as never)} />
        </ScrollView>

        <SearchBox
          value={searchText}
          onChange={setSearchText}
          label="Search leads"
          placeholder="Search by name, phone, or email"
          testID="leads-search"
        />

        {/* Lead Inbox Filter Tabs */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: space.lg, gap: space.xs }}
          testID="leads-tabs"
        >
          <Chip
            label="Uncontacted"
            selected={tab === "uncontacted"}
            count={uncontactedRows.length}
            onPress={() => setTab("uncontacted")}
          />
          <Chip
            label="Follow-Ups"
            selected={tab === "follow_ups"}
            count={followUpRows.length}
            onPress={() => setTab("follow_ups")}
          />
          <Chip
            label="Hot Views"
            selected={tab === "hot_views"}
            count={hotViewRows.length}
            onPress={() => setTab("hot_views")}
          />
          <Chip
            label="All"
            selected={tab === "all"}
            count={filteredLeads.length}
            onPress={() => setTab("all")}
          />
        </ScrollView>

        {leadsQuery.isPending ? (
          <Loading label="Loading leads" rows={5} />
        ) : leadsQuery.error ? (
          <LoadError title="Could not load leads" error={leadsQuery.error} onRetry={() => leadsQuery.refetch()} />
        ) : visibleRows.length === 0 ? (
          <EmptyState
            icon={tab === "uncontacted" ? "check-circle" : "users"}
            title={
              tab === "uncontacted"
                ? "All new leads contacted"
                : tab === "follow_ups"
                  ? "No follow-ups scheduled"
                  : tab === "hot_views"
                    ? "No recent content views"
                    : "No leads match"
            }
            body={
              tab === "all"
                ? "Tap Quick Add & Send to capture a lead and message them right away."
                : "Switch to All to see every lead in this workspace."
            }
            action={
              tab !== "all" ? (
                <Button label="Show All Leads" variant="secondary" onPress={() => setTab("all")} />
              ) : (
                <Button label="Quick Add & Send" icon="plus" onPress={() => setAddOpen(true)} />
              )
            }
            art={null}
          />
        ) : (
          <View style={{ marginHorizontal: space.lg, gap: space.sm }} testID="leads-list">
            {visibleRows.map((lead) => {
              const name = leadDisplayName(lead);
              const uncontacted = isLeadUncontacted(lead);
              const sourceLabel = humanLeadSource(lead.leadSource ?? lead.source);
              const hasPhone = !!(lead.whatsappId || lead.phoneE164 || lead.phone);
              return (
                <Pressable
                  key={lead.id}
                  onPress={() => router.push({ pathname: "/contact/[id]", params: { id: lead.id } })}
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${name}`}
                  testID={`lead-row-${lead.id}`}
                  style={({ pressed }) => ({
                    backgroundColor: pressed ? colors.hover : colors.surface,
                    borderRadius: radius.lg,
                    borderWidth: 1,
                    borderColor: uncontacted ? colors.brandLine : colors.line,
                    borderLeftWidth: uncontacted ? 4 : 1,
                    borderLeftColor: uncontacted ? colors.spark : colors.line,
                    padding: space.md,
                    gap: space.sm,
                  })}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                    {uncontacted ? (
                      <View
                        style={{
                          width: 40,
                          height: 40,
                          borderRadius: 20,
                          backgroundColor: colors.warnSoft,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <Icon name="zap" size={18} color={colors.warn} />
                      </View>
                    ) : (
                      <Avatar name={name} size={40} />
                    )}
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.xs }}>
                        <Text style={[font.body, { fontWeight: "700", flex: 1 }]} numberOfLines={1}>
                          {name}
                        </Text>
                        {lead.createdAt ? (
                          <Text style={font.tiny}>{timeAgo(lead.createdAt)}</Text>
                        ) : null}
                      </View>
                      {uncontacted ? (
                        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
                          <Badge label="Uncontacted" tone="warn" icon="zap" />
                          <Text style={font.small} numberOfLines={1}>
                            Lead via {sourceLabel}
                          </Text>
                        </View>
                      ) : (
                        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
                          {lead.lastViewedContentAt ? (
                            <Badge
                              label={`Viewed ${timeAgo(lead.lastViewedContentAt)}`}
                              tone="ok"
                              icon="eye"
                            />
                          ) : lead.leadStatus || lead.leadState ? (
                            <Badge
                              label={humanLeadState(lead.leadStatus ?? lead.leadState)}
                              tone={leadStateTone(lead.leadStatus ?? lead.leadState)}
                            />
                          ) : null}
                          <Text style={font.tiny} numberOfLines={1}>
                            {lead.followUpAt
                              ? formatFollowUpLabel(lead.followUpAt)
                              : `Via ${sourceLabel}`}
                          </Text>
                        </View>
                      )}
                    </View>
                  </View>

                  {/* 1-Tap Row Actions */}
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                    <Pressable
                      onPress={() => handleQuickWhatsApp(lead)}
                      accessibilityRole="button"
                      accessibilityLabel={`WhatsApp ${name}`}
                      testID={`lead-wa-${lead.id}`}
                      style={({ pressed }) => ({
                        flex: 1,
                        minHeight: 38,
                        borderRadius: radius.md,
                        backgroundColor: pressed ? colors.hover : colors.okSoft,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 6,
                        opacity: hasPhone ? 1 : 0.45,
                      })}
                    >
                      <Icon name="message-circle" size={16} color={colors.ok} />
                      <Text style={{ color: colors.ok, fontWeight: "600", fontSize: 13.5 }}>WhatsApp</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => handleQuickCall(lead)}
                      accessibilityRole="button"
                      accessibilityLabel={`Call ${name}`}
                      testID={`lead-call-${lead.id}`}
                      style={({ pressed }) => ({
                        flex: 1,
                        minHeight: 38,
                        borderRadius: radius.md,
                        backgroundColor: pressed ? colors.hover : colors.brandSoft,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 6,
                        opacity: hasPhone ? 1 : 0.45,
                      })}
                    >
                      <Icon name="smartphone" size={16} color={colors.brand} />
                      <Text style={{ color: colors.brand, fontWeight: "600", fontSize: 13.5 }}>Call</Text>
                    </Pressable>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Quick Add & Send Modal */}
      <Modal
        visible={addOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setAddOpen(false)}
      >
        <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top || space.lg }} testID="leads-quick-add-modal">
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
            <Text style={font.heading}>Quick Add & Send</Text>
            <Pressable
              onPress={() => setAddOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Close Quick Add"
              style={{ minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center" }}
              testID="leads-quick-add-close"
            >
              <Icon name="x" size={22} color={colors.fg} />
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
          >
            <Card style={{ gap: space.xs }}>
              <Text style={[font.tiny, { fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 }]}>
                Paste Contact or vCard
              </Text>
              <TextInput
                value={pasteText}
                onChangeText={setPasteText}
                multiline
                placeholder="Paste a phone number, email signature, or vCard to auto-fill..."
                placeholderTextColor={colors.subtle}
                style={{
                  minHeight: 56,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: colors.lineStrong,
                  backgroundColor: colors.bg,
                  color: colors.fg,
                  padding: space.sm,
                  fontSize: 13.5,
                  textAlignVertical: "top",
                }}
                testID="qa-paste-input"
              />
              <Button
                label="Extract Fields"
                icon="sparkle"
                variant="secondary"
                disabled={!pasteText.trim()}
                onPress={() => {
                  const parsed = parsePastedContactInfo(pasteText);
                  if (parsed.name) {
                    setNewName(parsed.name);
                    if (!newDisplayName) setNewDisplayName(parsed.name.split(/\s+/)[0] ?? "");
                  }
                  if (parsed.phone) setNewPhone(parsed.phone);
                  if (parsed.email) setNewEmail(parsed.email);
                  setPasteText("");
                }}
                testID="qa-paste-extract"
              />
            </Card>
            <Field
              label="Full name"
              value={newName}
              onChangeText={setNewName}
              placeholder="Alex Rivera"
              testID="qa-name"
            />
            <Field
              label="Display name (for @clientName greeting)"
              value={newDisplayName}
              onChangeText={setNewDisplayName}
              placeholder="Alex"
              testID="qa-display-name"
            />
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <View style={{ width: 88 }}>
                <Field
                  label="Country"
                  value={newCountryCode}
                  onChangeText={setNewCountryCode}
                  placeholder="61"
                  keyboardType="phone-pad"
                  testID="qa-country"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Field
                  label="Phone"
                  value={newPhone}
                  onChangeText={setNewPhone}
                  placeholder="+61 412 555 018"
                  keyboardType="phone-pad"
                  testID="qa-phone"
                />
              </View>
            </View>
            <Field
              label="Email (optional)"
              value={newEmail}
              onChangeText={setNewEmail}
              placeholder="alex@example.com"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              testID="qa-email"
            />
            <View style={{ gap: 6 }}>
              <Text style={{ color: colors.muted, fontSize: 13.5, fontWeight: "500" }}>Lead source</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                {LEAD_SOURCES.map((s) => (
                  <Chip
                    key={s.id}
                    label={s.label}
                    selected={newSource === s.id}
                    onPress={() => setNewSource(s.id)}
                  />
                ))}
              </View>
            </View>
            <View style={{ gap: 6 }}>
              <Text style={{ color: colors.muted, fontSize: 13.5, fontWeight: "500" }}>After saving</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                <Chip
                  label="Save & WhatsApp"
                  selected={sendMode === "whatsapp"}
                  onPress={() => setSendMode("whatsapp")}
                />
                <Chip
                  label="Save & SMS"
                  selected={sendMode === "sms"}
                  onPress={() => setSendMode("sms")}
                />
                <Chip
                  label="Save Lead only"
                  selected={sendMode === "save_only"}
                  onPress={() => setSendMode("save_only")}
                />
              </View>
            </View>
            {sendMode !== "save_only" ? (
              <View style={{ gap: space.xs }}>
                <Field
                  label="Quick message"
                  value={quickMessage}
                  onChangeText={setQuickMessage}
                  multiline
                  style={{ minHeight: 80, textAlignVertical: "top", paddingTop: space.sm }}
                  testID="qa-message"
                />
                <View style={{ backgroundColor: colors.elevated, borderRadius: radius.md, padding: space.sm, gap: 2 }}>
                  <Text style={[font.tiny, { fontWeight: "600" }]}>Live preview</Text>
                  <Text style={font.small}>{quickAddPreview}</Text>
                </View>
              </View>
            ) : null}
            <Button
              label={
                sendMode === "whatsapp"
                  ? "Save & Open WhatsApp"
                  : sendMode === "sms"
                    ? "Save & Open SMS"
                    : "Save Lead"
              }
              icon={sendMode === "save_only" ? "check" : "send"}
              loading={quickAddMutation.isPending}
              onPress={handleQuickAddSubmit}
              testID="qa-submit"
            />
          </ScrollView>
        </View>
      </Modal>

      {/* Power Dialer Modal */}
      <Modal
        visible={dialerOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setDialerOpen(false)}
      >
        <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top || space.lg }} testID="leads-dialer-modal">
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
            <View>
              <Text style={font.heading}>Power Dialer</Text>
              <Text style={font.tiny}>
                {dialerComplete
                  ? `Completed ${dialerDoneCount} of ${dialerQueue.length}`
                  : `Lead ${Math.min(dialerIndex + 1, dialerQueue.length)} of ${dialerQueue.length}`}
              </Text>
            </View>
            <Pressable
              onPress={() => setDialerOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Close Power Dialer"
              style={{ minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center" }}
              testID="leads-dialer-close"
            >
              <Icon name="x" size={22} color={colors.fg} />
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: space.lg, gap: space.lg, paddingBottom: insets.bottom + space.xxl }}
          >
            {dialerComplete ? (
              <EmptyState
                icon="check-circle"
                title="Queue complete"
                body={`Logged outcomes for ${dialerDoneCount} of ${dialerQueue.length} leads.`}
                action={<Button label="Back to Leads" onPress={() => setDialerOpen(false)} />}
                art={null}
              />
            ) : currentDialLead ? (
              <>
                <Card style={{ gap: space.sm }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                    <Avatar name={leadDisplayName(currentDialLead)} size={48} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={font.heading}>{leadDisplayName(currentDialLead)}</Text>
                      <Text style={font.small}>{currentDialLead.phone || currentDialLead.phoneE164 || "No phone"}</Text>
                      <Text style={font.tiny}>Lead via {humanLeadSource(currentDialLead.leadSource ?? currentDialLead.source)}</Text>
                    </View>
                  </View>
                  <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.xs }}>
                    <Button
                      label="Call"
                      icon="smartphone"
                      variant="primary"
                      style={{ flex: 1 }}
                      onPress={() => handleQuickCall(currentDialLead)}
                    />
                    <Button
                      label="WhatsApp"
                      icon="message-circle"
                      variant="secondary"
                      style={{ flex: 1 }}
                      onPress={() => handleQuickWhatsApp(currentDialLead)}
                    />
                  </View>
                </Card>

                <View style={{ gap: space.sm }}>
                  <Text style={[font.small, { fontWeight: "600", color: colors.fg }]}>Log outcome and advance</Text>
                  <TextInput
                    value={dialerNote}
                    onChangeText={setDialerNote}
                    placeholder="Quick call note (optional)"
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
                  />
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
                    {CALL_OUTCOMES.map((o) => (
                      <Button
                        key={o.id}
                        label={o.label}
                        variant={o.id === "connected" ? "primary" : "secondary"}
                        disabled={advanceDialerMutation.isPending}
                        onPress={() =>
                          advanceDialerMutation.mutate({
                            contactId: currentDialLead.id,
                            outcome: o.id,
                            notes: dialerNote,
                          })
                        }
                        style={{ minWidth: "46%", flexGrow: 1 }}
                      />
                    ))}
                  </View>
                  <Button
                    label="Skip lead"
                    icon="arrow-right"
                    variant="ghost"
                    onPress={() => {
                      setDialerNote("");
                      setDialerIndex((i) => i + 1);
                    }}
                  />
                </View>
              </>
            ) : null}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}
