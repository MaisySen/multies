/**
 * Native Lead Inbox (Privyr-style): compact header duty toggle, 2-strip search & filter bar,
 * crisp 2-line native lead rows with 1-tap WhatsApp & Call, and floating bottom thumb-zone bar
 * for Power Dialer and Quick Add & Send.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar, Banner, Button, Chip, EmptyState, Field, Icon, Loading, type IconName } from "@/components/ui";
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
  renderClientMerge,
} from "@/lib/lead-format";
import {
  parseLeadIntentUrl,
  parseSharedLeadPayload,
  type ParsedLeadIntent,
} from "@/lib/native-intent";
import { parseSharedLeadPayload as parseShareSheetPayload } from "@/lib/share-intent-capture";
import { PhonebookPickerModal } from "@/components/phonebook-modal";
import { useSession } from "@/lib/session";
import { timeAgo } from "@/lib/format";
import { isApiError } from "@/api/transport";
import { colors, font, radius, raised, space, TOUCH } from "@/theme";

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

const SIBLING_SHORTCUTS: { label: string; icon: IconName; route: string }[] = [
  { label: "Actions", icon: "check-square", route: "/leads-actions" },
  { label: "Content", icon: "file-text", route: "/leads-content" },
  { label: "KPI", icon: "activity", route: "/leads-team" },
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

export function parsePastedContactInfo(raw: string): ParsedLeadIntent {
  return parseSharedLeadPayload(raw);
}

export default function LeadsScreen() {
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{
    quickAdd?: string;
    name?: string;
    displayName?: string;
    phone?: string;
    email?: string;
    notes?: string;
    sharedText?: string;
    prefillPhone?: string;
  }>();
  const { transport, me, status, mode } = useSession();
  const offline = useOffline();
  const signedIn = status === "signedIn";

  const [tab, setTab] = useState<LeadTab>("uncontacted");
  const [searchText, setSearchText] = useState("");
  const [q, setQ] = useState("");

  // Quick Add & Send modal state
  const [addOpen, setAddOpen] = useState(
    Boolean(
      params.quickAdd === "1" ||
        params.name ||
        params.phone ||
        params.email ||
        params.sharedText ||
        params.prefillPhone,
    ),
  );
  const [phonebookOpen, setPhonebookOpen] = useState(false);
  const [phonebookImported, setPhonebookImported] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [newName, setNewName] = useState(params.name ?? "");
  const [newDisplayName, setNewDisplayName] = useState(
    params.displayName ?? (params.name ? (params.name.split(/\s+/)[0] ?? "") : ""),
  );
  const [newPhone, setNewPhone] = useState(params.phone ?? "");
  const [newCountryCode, setNewCountryCode] = useState("61");
  const [newEmail, setNewEmail] = useState(params.email ?? "");
  const [newNotes, setNewNotes] = useState(params.notes ?? "");
  const [newSource, setNewSource] = useState<string>("manual");
  const [sendMode, setSendMode] = useState<QuickSendMode>("whatsapp");
  const [quickMessage, setQuickMessage] = useState("Hi @clientName, thanks for reaching out. How can I help?");

  const applyParsedIntent = useCallback((parsed: ParsedLeadIntent, openSheet: boolean) => {
    if (parsed.name) setNewName(parsed.name);
    if (parsed.displayName) {
      setNewDisplayName(parsed.displayName);
    } else if (parsed.name) {
      setNewDisplayName(parsed.name.split(/\s+/)[0] ?? "");
    }
    if (parsed.phone) setNewPhone(parsed.phone);
    if (parsed.email) setNewEmail(parsed.email);
    if (parsed.notes) setNewNotes(parsed.notes);
    if (parsed.source && LEAD_SOURCES.some((src) => src.id === parsed.source)) {
      setNewSource(parsed.source);
    }
    if (openSheet) setAddOpen(true);
  }, []);

  // Hydrate Quick Add & Send from native Share Sheet route params (sharedText / prefillPhone)
  useEffect(() => {
    const raw = params.sharedText || params.prefillPhone;
    if (!raw) return;
    const parsed = parseShareSheetPayload(raw, newCountryCode);
    applyParsedIntent(parsed, true);
  }, [params.sharedText, params.prefillPhone, newCountryCode, applyParsedIntent]);

  // Listen for incoming mymail://create-lead?... and multies://share?... deep links
  useEffect(() => {
    let active = true;
    const handleUrl = (url: string | null | undefined) => {
      if (!active || !url) return;
      const parsed = parseLeadIntentUrl(url);
      if (parsed) {
        applyParsedIntent(parsed, true);
        return;
      }
      if (/^(?:multies|mymail):\/\/share(?:\/|\?|$)|^tel:/i.test(url.trim())) {
        const shared = parseShareSheetPayload(url, newCountryCode);
        if (shared.name || shared.phone || shared.email || shared.notes) {
          applyParsedIntent(shared, true);
        }
      }
    };

    void Linking.getInitialURL()
      .then(handleUrl)
      .catch(() => undefined);

    const sub = Linking.addEventListener("url", (event) => {
      handleUrl(event.url);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [applyParsedIntent, newCountryCode]);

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
    queryKey: ["crm-leads-inbox", mode, q],
    enabled: signedIn,
    retry: false,
    queryFn: async () => {
      const qs = new URLSearchParams({ limit: "200" });
      if (q) qs.set("q", q);
      try {
        return await transport.request<{ contacts: LeadRow[]; total: number }>(
          "GET",
          `/crm/leads/contacts?${qs.toString()}`,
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
    queryKey: ["crm-leads-duty", mode],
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
          displayName: newDisplayName.trim() || null,
          phone,
          defaultCountryCode: cc,
          email,
          notes: newNotes.trim() || undefined,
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
      setNewNotes("");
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

  const canGoBack = typeof router.canGoBack === "function" ? router.canGoBack() : true;
  const header = (
    <Stack.Screen
      options={{
        title: "Leads",
        headerLeft: !canGoBack
          ? () => (
              <Pressable
                onPress={() => router.replace("/(tabs)" as never)}
                accessibilityRole="button"
                accessibilityLabel="Back to Today"
                testID="leads-home-back"
                hitSlop={8}
                style={({ pressed }) => ({
                  paddingRight: space.sm,
                  paddingVertical: space.xs,
                  opacity: pressed ? 0.6 : 1,
                })}
              >
                <Icon name="chevron-left" size={22} color={colors.fg} />
              </Pressable>
            )
          : undefined,
        headerRight: () => (
          <View style={s.headerRight} testID="leads-duty-bar">
            <Pressable
              onPress={() => dutyMutation.mutate(!onDuty)}
              disabled={dutyMutation.isPending}
              accessibilityRole="switch"
              accessibilityState={{ checked: onDuty, disabled: dutyMutation.isPending }}
              accessibilityLabel={onDuty ? "On Duty, receiving new leads" : "Off Duty, paused lead routing"}
              testID="leads-duty-switch"
              hitSlop={6}
              style={({ pressed }) => [
                s.dutyPill,
                {
                  backgroundColor: pressed ? colors.hover : onDuty ? colors.okSoft : colors.elevated,
                  borderColor: onDuty ? colors.ok : colors.lineStrong,
                  opacity: dutyMutation.isPending ? 0.6 : 1,
                },
              ]}
            >
              <View style={[s.dutyDot, { backgroundColor: onDuty ? colors.ok : colors.subtle }]} />
              <Text style={[s.dutyLabel, { color: onDuty ? colors.ok : colors.muted }]}>
                {onDuty ? "On Duty" : "Off Duty"}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setAddOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Quick Add and Send"
              testID="leads-header-add"
              hitSlop={4}
              style={({ pressed }) => [
                s.headerAddBtn,
                pressed && { backgroundColor: colors.hover },
              ]}
            >
              <Icon name="plus" size={22} color={colors.brand} />
            </Pressable>
          </View>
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
    <View style={s.screen} testID="leads-screen">
      {header}
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{
          paddingTop: space.sm,
          paddingBottom: Math.max(insets.bottom, space.md) + 84,
          gap: space.sm,
        }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={leadsQuery.isRefetching} onRefresh={onRefresh} />}
      >
        {offline ? (
          <View style={{ marginHorizontal: space.lg }}>
            <Banner text="You are offline. Leads sync when your connection returns." />
          </View>
        ) : null}

        {/* Strip 1: Compact Search */}
        <SearchBox
          value={searchText}
          onChange={setSearchText}
          label="Search leads"
          placeholder="Search leads"
          testID="leads-search"
        />

        {/* Strip 2: Filter Tabs + Compact Sibling Shortcuts */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.tabsStrip}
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
          <View style={s.stripDivider} />
          {SIBLING_SHORTCUTS.map((sc) => (
            <Pressable
              key={sc.route}
              onPress={() => router.push(sc.route as never)}
              accessibilityRole="button"
              accessibilityLabel={sc.label}
              style={({ pressed }) => [
                s.shortcutPill,
                pressed && { backgroundColor: colors.hover },
              ]}
            >
              <Icon name={sc.icon} size={14} color={colors.muted} />
              <Text style={s.shortcutText}>{sc.label}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {leadsQuery.isPending ? (
          <Loading label="Loading leads" rows={6} />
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
                ? "Tap Quick Add to capture a lead and message them right away."
                : "Switch to All to see every lead in this workspace."
            }
            action={
              tab !== "all" ? (
                <Button label="Show All Leads" variant="secondary" onPress={() => setTab("all")} />
              ) : (
                <Button label="Quick Add" icon="plus" onPress={() => setAddOpen(true)} />
              )
            }
            art={null}
          />
        ) : (
          <View style={s.listCard} testID="leads-list">
            {visibleRows.map((lead, idx) => {
              const name = leadDisplayName(lead);
              const uncontacted = isLeadUncontacted(lead);
              const sourceLabel = humanLeadSource(lead.leadSource ?? lead.source);
              const hasPhone = !!(lead.whatsappId || lead.phoneE164 || lead.phone);
              const stageLabel =
                lead.leadStatus || lead.leadState
                  ? humanLeadState(lead.leadStatus ?? lead.leadState)
                  : null;
              const secondaryParts = [
                sourceLabel,
                lead.lastViewedContentAt
                  ? `Viewed ${timeAgo(lead.lastViewedContentAt)}`
                  : stageLabel,
                lead.followUpAt ? formatFollowUpLabel(lead.followUpAt) : null,
              ].filter(Boolean);

              return (
                <View key={lead.id}>
                  <Pressable
                    onPress={() => router.push({ pathname: "/contact/[id]", params: { id: lead.id } })}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${name}`}
                    testID={`lead-row-${lead.id}`}
                    style={({ pressed }) => [
                      s.leadRow,
                      pressed && { backgroundColor: colors.hover },
                    ]}
                  >
                    {/* Avatar + Unread Dot */}
                    <View style={s.avatarWrap}>
                      <Avatar name={name} size={40} />
                      {uncontacted ? <View style={s.unreadDot} /> : null}
                    </View>

                    {/* 2-Line Native Content */}
                    <View style={s.rowContent}>
                      <View style={s.rowLine1}>
                        <Text
                          style={[
                            font.body,
                            { fontSize: 15.5, fontWeight: uncontacted ? "700" : "600", flexShrink: 1 },
                          ]}
                          numberOfLines={1}
                        >
                          {name}
                        </Text>
                        {lead.createdAt ? (
                          <Text style={[font.tiny, s.tabular]}>{timeAgo(lead.createdAt)}</Text>
                        ) : null}
                      </View>

                      {uncontacted ? (
                        <View style={s.rowLine2}>
                          <Text style={[font.tiny, { color: colors.muted, flexShrink: 1 }]} numberOfLines={1}>
                            Lead via {sourceLabel}
                          </Text>
                          {lead.followUpAt ? (
                            <Text style={[font.tiny, { color: colors.subtle }]} numberOfLines={1}>
                              {" · "}{formatFollowUpLabel(lead.followUpAt)}
                            </Text>
                          ) : null}
                        </View>
                      ) : (
                        <Text
                          style={[
                            font.tiny,
                            { color: lead.lastViewedContentAt ? colors.ok : colors.subtle },
                          ]}
                          numberOfLines={1}
                        >
                          {secondaryParts.join(" · ")}
                        </Text>
                      )}
                    </View>

                    {/* 2 Crisp 40x40 Circular 1-Tap Actions */}
                    <View style={s.rowActions}>
                      <Pressable
                        onPress={() => handleQuickWhatsApp(lead)}
                        accessibilityRole="button"
                        accessibilityLabel={`WhatsApp ${name}`}
                        testID={`lead-wa-${lead.id}`}
                        hitSlop={4}
                        style={({ pressed }) => [
                          s.circleAction,
                          {
                            backgroundColor: pressed ? colors.hover : colors.okSoft,
                            opacity: hasPhone ? 1 : 0.35,
                          },
                        ]}
                      >
                        <Icon name="message-circle" size={18} color={colors.ok} />
                      </Pressable>
                      <Pressable
                        onPress={() => handleQuickCall(lead)}
                        accessibilityRole="button"
                        accessibilityLabel={`Call ${name}`}
                        testID={`lead-call-${lead.id}`}
                        hitSlop={4}
                        style={({ pressed }) => [
                          s.circleAction,
                          {
                            backgroundColor: pressed ? colors.hover : colors.brandSoft,
                            opacity: hasPhone ? 1 : 0.35,
                          },
                        ]}
                      >
                        <Icon name="smartphone" size={18} color={colors.brand} />
                      </Pressable>
                    </View>
                  </Pressable>
                  {idx < visibleRows.length - 1 ? <View style={s.rowSep} /> : null}
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Floating Bottom Thumb-Zone Action Bar */}
      <View
        style={[s.thumbBarWrap, { bottom: Math.max(insets.bottom, space.sm) }]}
        pointerEvents="box-none"
      >
        <View style={s.thumbBar}>
          <Pressable
            onPress={launchPowerDialer}
            disabled={startDialerMutation.isPending}
            accessibilityRole="button"
            accessibilityLabel="Power Dialer"
            testID="leads-power-dialer"
            style={({ pressed }) => [
              s.thumbBtn,
              {
                backgroundColor: pressed ? colors.hover : colors.elevated,
                opacity: startDialerMutation.isPending ? 0.6 : 1,
              },
            ]}
          >
            {startDialerMutation.isPending ? (
              <ActivityIndicator size="small" color={colors.fg} />
            ) : (
              <Icon name="smartphone" size={17} color={colors.fg} />
            )}
            <Text style={[s.thumbBtnText, { color: colors.fg }]}>Power Dialer</Text>
          </Pressable>

          <Pressable
            onPress={() => setAddOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="Quick Add"
            testID="leads-quick-add"
            style={({ pressed }) => [
              s.thumbBtn,
              { backgroundColor: pressed ? colors.brandHover : colors.brandFill },
            ]}
          >
            <Icon name="plus" size={17} color={colors.brandFg} />
            <Text style={[s.thumbBtnText, { color: colors.brandFg }]}>Quick Add</Text>
          </Pressable>
        </View>
      </View>

      {/* Quick Add & Send Modal */}
      <Modal
        visible={addOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setAddOpen(false)}
      >
        <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top || space.lg }} testID="leads-quick-add-modal">
          <View style={s.modalHeader}>
            <Text style={font.heading}>Quick Add & Send</Text>
            <Pressable
              onPress={() => setAddOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Close Quick Add"
              style={s.modalClose}
              testID="leads-quick-add-close"
            >
              <Icon name="x" size={22} color={colors.fg} />
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
          >
            <View style={s.groupedBox}>
              <Text style={[font.tiny, { fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 }]}>
                Paste Contact or vCard
              </Text>
              <TextInput
                value={pasteText}
                onChangeText={setPasteText}
                multiline
                placeholder="Paste a phone number, email signature, or vCard to auto-fill..."
                placeholderTextColor={colors.subtle}
                style={s.pasteInput}
                testID="qa-paste-input"
              />
              <View style={{ flexDirection: "row", gap: space.sm }}>
                <Button
                  label="Paste vCard"
                  icon="copy"
                  variant="secondary"
                  style={{ flex: 1 }}
                  onPress={async () => {
                    try {
                      const clip = (await Clipboard.getStringAsync()).trim();
                      const sourceText = clip || pasteText.trim();
                      if (!sourceText) {
                        Alert.alert("Clipboard empty", "Copy a contact card (.vcf) or contact details first, then tap Paste vCard.");
                        return;
                      }
                      const parsed = parseSharedLeadPayload(sourceText);
                      if (!parsed.name && !parsed.phone && !parsed.email && !parsed.notes) {
                        setPasteText(sourceText);
                        Alert.alert("No contact fields found", "We pasted the text above so you can review or edit it.");
                        return;
                      }
                      applyParsedIntent(parsed, false);
                      setPasteText("");
                    } catch {
                      Alert.alert("Could not read clipboard", "Paste the vCard text in the box above and tap Extract Fields.");
                    }
                  }}
                  testID="qa-paste-vcard"
                />
                <Button
                  label="Extract Fields"
                  icon="sparkle"
                  variant="secondary"
                  style={{ flex: 1 }}
                  disabled={!pasteText.trim()}
                  onPress={() => {
                    const parsed = parsePastedContactInfo(pasteText);
                    applyParsedIntent(parsed, false);
                    setPasteText("");
                  }}
                  testID="qa-paste-extract"
                />
              </View>
              <Button
                label="Import from Phonebook"
                icon="smartphone"
                variant="secondary"
                onPress={() => {
                  setPhonebookImported(false);
                  setAddOpen(false);
                  setPhonebookOpen(true);
                }}
                testID="qa-import-phonebook"
              />
            </View>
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
            <Field
              label="Notes (optional)"
              value={newNotes}
              onChangeText={setNewNotes}
              placeholder="Context or vCard notes..."
              multiline
              style={{ minHeight: 60, textAlignVertical: "top", paddingTop: space.sm }}
              testID="qa-notes"
            />
            <View style={{ gap: 6 }}>
              <Text style={{ color: colors.muted, fontSize: 13.5, fontWeight: "500" }}>Lead source</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                {LEAD_SOURCES.map((src) => (
                  <Chip
                    key={src.id}
                    label={src.label}
                    selected={newSource === src.id}
                    onPress={() => setNewSource(src.id)}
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
                <View style={s.previewBox}>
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
          <View style={s.modalHeader}>
            <View>
              <Text style={font.heading}>Power Dialer</Text>
              <Text style={[font.tiny, s.tabular]}>
                {dialerComplete
                  ? `Completed ${dialerDoneCount} of ${dialerQueue.length}`
                  : `Lead ${Math.min(dialerIndex + 1, dialerQueue.length)} of ${dialerQueue.length}`}
              </Text>
            </View>
            <Pressable
              onPress={() => setDialerOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Close Power Dialer"
              style={s.modalClose}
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
                <View style={s.groupedBox}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                    <Avatar name={leadDisplayName(currentDialLead)} size={48} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={font.heading}>{leadDisplayName(currentDialLead)}</Text>
                      <Text style={[font.small, s.tabular]}>
                        {currentDialLead.phone || currentDialLead.phoneE164 || "No phone"}
                      </Text>
                      <Text style={font.tiny}>
                        Lead via {humanLeadSource(currentDialLead.leadSource ?? currentDialLead.source)}
                      </Text>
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
                </View>

                <View style={{ gap: space.sm }}>
                  <Text style={[font.small, { fontWeight: "600", color: colors.fg }]}>Log outcome and advance</Text>
                  <TextInput
                    value={dialerNote}
                    onChangeText={setDialerNote}
                    placeholder="Quick call note (optional)"
                    placeholderTextColor={colors.subtle}
                    style={s.dialerNoteInput}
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

      <PhonebookPickerModal
        visible={phonebookOpen}
        onClose={() => {
          setPhonebookOpen(false);
          if (!phonebookImported) setAddOpen(true);
          setPhonebookImported(false);
        }}
        transport={transport}
        defaultCountryCode={newCountryCode}
        onPickSingle={(picked) => {
          setPhonebookImported(false);
          setNewName(picked.name);
          setNewDisplayName(picked.displayName);
          if (picked.phoneE164 || picked.phone) {
            setNewPhone(picked.phoneE164 || picked.phone || "");
          }
          if (picked.email) setNewEmail(picked.email);
          if (picked.company) setNewNotes(`Company: ${picked.company}`);
          setNewSource("manual");
        }}
        onImported={() => {
          setPhonebookImported(true);
          qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
          qc.invalidateQueries({ queryKey: ["contacts"] });
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  headerRight: { flexDirection: "row", alignItems: "center", gap: 6 },
  dutyPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dutyDot: { width: 7, height: 7, borderRadius: 4 },
  dutyLabel: { fontSize: 12, fontWeight: "600" },
  headerAddBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  tabsStrip: {
    paddingHorizontal: space.lg,
    gap: 6,
    alignItems: "center",
  },
  stripDivider: {
    width: StyleSheet.hairlineWidth,
    height: 18,
    backgroundColor: colors.lineStrong,
    marginHorizontal: 4,
  },
  shortcutPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 34,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.lineStrong,
  },
  shortcutText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: colors.muted,
  },
  listCard: {
    marginHorizontal: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: "hidden",
  },
  leadRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space.md,
    paddingVertical: 11,
    gap: space.md,
    minHeight: 64,
  },
  rowSep: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginLeft: space.md + 40 + space.md,
  },
  avatarWrap: { position: "relative" },
  unreadDot: {
    position: "absolute",
    top: -1,
    right: -1,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.spark,
    borderWidth: 2,
    borderColor: colors.surface,
  },
  rowContent: { flex: 1, gap: 2, minWidth: 0 },
  rowLine1: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  rowLine2: {
    flexDirection: "row",
    alignItems: "center",
  },
  rowActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  circleAction: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  thumbBarWrap: {
    position: "absolute",
    left: space.lg,
    right: space.lg,
  },
  thumbBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    padding: 6,
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.lineStrong,
    ...raised,
  },
  thumbBtn: {
    flex: 1,
    minHeight: TOUCH,
    borderRadius: radius.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: space.md,
  },
  thumbBtnText: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.1 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  modalClose: {
    minWidth: TOUCH,
    minHeight: TOUCH,
    alignItems: "center",
    justifyContent: "center",
  },
  groupedBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    padding: space.md,
    gap: space.sm,
  },
  pasteInput: {
    minHeight: 56,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.bg,
    color: colors.fg,
    padding: space.sm,
    fontSize: 13.5,
    textAlignVertical: "top",
  },
  previewBox: {
    backgroundColor: colors.elevated,
    borderRadius: radius.md,
    padding: space.sm,
    gap: 2,
  },
  dialerNoteInput: {
    minHeight: TOUCH,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
    color: colors.fg,
    paddingHorizontal: space.md,
    fontSize: 15,
  },
  tabular: { fontVariant: ["tabular-nums"] },
});
