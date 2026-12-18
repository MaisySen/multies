/**
 * Lead Inbox & Contacts on the phone.
 * Keeps existing contact search, Visits route planner, and navigation while adding
 * Lead Inbox filter chips, On/Off Duty toggle, phone-first Quick Add Lead modal,
 * Dedupe Review actions, and a 50-lead sequential Power Dialer.
 */
import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  FlatList,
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
import { GroupRow, InsetCell, g } from "@/components/grouped";
import { LoadError, NoAccess, SearchBox } from "@/components/m1-work";
import { PhonebookPickerModal } from "@/components/phonebook-modal";
import { useOffline } from "@/lib/offline";
import { noAccess, useContacts } from "@/lib/contacts-queries";
import { contactName, contactSearchTerm, contactSub, dialerCandidates, telUrl, type ContactView } from "@/lib/contacts";
import { useSession } from "@/lib/session";
import { flagOn, useWebConfig } from "@/lib/web-config";
import { humanLeadSource } from "@/lib/lead-format";
import { timeAgo } from "@/lib/format";
import { isApiError } from "@/api/transport";
import { colors, font, radius, space, TOUCH } from "@/theme";

type LeadFilterTab = "all" | "uncontacted" | "follow_ups" | "hot_views" | "dedupe";

interface LeadContactView extends ContactView {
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

interface DedupeReviewItem {
  id: string;
  incomingContact: LeadContactView | null;
  matchedContact: LeadContactView | null;
  matchReason: string | null;
  createdAt: string;
}

interface DueActionSummary {
  overdue?: { contactId: string; nextDueAt?: string }[];
  dueNow?: { contactId: string; nextDueAt?: string }[];
  upcoming?: { contactId: string; nextDueAt?: string }[];
}

type CallOutcome = "connected" | "no_answer" | "voicemail" | "busy" | "wrong_number";

const CALL_OUTCOMES: { id: CallOutcome; label: string }[] = [
  { id: "connected", label: "Connected" },
  { id: "no_answer", label: "No answer" },
  { id: "voicemail", label: "Voicemail" },
  { id: "busy", label: "Busy" },
  { id: "wrong_number", label: "Wrong number" },
];

const LEAD_SOURCES = [
  { id: "manual", label: "Manual" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "phone_call", label: "Phone call" },
  { id: "walk_in", label: "Walk-in" },
  { id: "referral", label: "Referral" },
] as const;

const MAX_DIALER_QUEUE = 50;

function phoneDigits(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

function waUrl(contact: LeadContactView): string | null {
  const digits = phoneDigits(contact.whatsappId || contact.phoneE164 || contact.phone);
  if (digits.length < 5) return null;
  const greeting = `Hi ${contact.displayName?.trim() || contact.name?.trim() || "there"}, following up on your inquiry.`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(greeting)}`;
}

function isUncontacted(c: LeadContactView): boolean {
  if (c.firstResponseAt) return false;
  if (c.leadState === "RECEIVED" || c.leadState === "DEDUPED_NEW" || c.leadState === "ASSIGNED") return true;
  return !c.lastContactAt;
}

function leadDisplayName(c: Pick<LeadContactView, "name" | "email" | "phone"> | null | undefined): string {
  if (!c) return "Unknown lead";
  return contactName(c) || "Unknown lead";
}

function leadSub(c: LeadContactView): string {
  const base = contactSub(c);
  if (base) return base;
  return (c.phone || c.phoneE164 || "").trim() || "No contact info";
}

async function openExternal(url: string, appLabel: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(`Could not open ${appLabel}`, "Check that the app is installed on this phone.");
  }
}

export default function Contacts() {
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const { transport, me, status, mode } = useSession();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const { review } = useLocalSearchParams<{ review?: string }>();
  const [tab, changeTab] = useState<LeadFilterTab>(review ? "dedupe" : "all");
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const setTab = (next: LeadFilterTab) => {
    if (next === tab) return;
    changeTab(next);
    setSelectMode(false);
    setSelectedIds([]);
  };
  const searchContacts = (next: string) => {
    setText(next);
    if (selectedIds.length) setSelectedIds([]);
  };

  // Quick Add Lead modal state (phone-only supported without email)
  const [addOpen, setAddOpen] = useState(false);
  const [phonebookOpen, setPhonebookOpen] = useState(false);
  const [phonebookImported, setPhonebookImported] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newCountryCode, setNewCountryCode] = useState("61");
  const [newEmail, setNewEmail] = useState("");
  const [newSource, setNewSource] = useState<string>("manual");
  const [newNotes, setNewNotes] = useState("");

  // Power Dialer modal state
  const [dialerOpen, setDialerOpen] = useState(false);
  const [dialerSessionId, setDialerSessionId] = useState<string | null>(null);
  const [dialerQueue, setDialerQueue] = useState<LeadContactView[]>([]);
  const [dialerIndex, setDialerIndex] = useState(0);
  const [dialerNote, setDialerNote] = useState("");
  const [dialerDoneCount, setDialerDoneCount] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setQ(contactSearchTerm(text)), 250);
    return () => clearTimeout(t);
  }, [text]);

  const list = useContacts(q);
  const cfg = useWebConfig();
  const maps = flagOn(cfg.data, "maps");
  const offline = useOffline();
  const signedIn = status === "signedIn";

  // Lead Inbox queries (silently ignore 404 when crmLeadsV2 is off or in sample mode)
  const dutyQuery = useQuery({
    queryKey: ["crm-leads-duty", mode],
    enabled: signedIn,
    retry: false,
    staleTime: 30_000,
    queryFn: () => transport.request<{ members: DutyMemberRow[] }>("GET", "/crm/leads/duty"),
  });

  const dedupeQuery = useQuery({
    queryKey: ["crm-dedupe-review", mode],
    enabled: signedIn,
    retry: false,
    staleTime: 30_000,
    queryFn: () => transport.request<{ items: DedupeReviewItem[] }>("GET", "/crm/leads/dedupe/review"),
  });

  const actionsQuery = useQuery({
    queryKey: ["crm-engage-actions", mode],
    enabled: signedIn,
    retry: false,
    staleTime: 30_000,
    queryFn: () => transport.request<DueActionSummary>("GET", "/crm/engage/actions"),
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
    onMutate: (nextOnDuty) => {
      setLocalOnDuty(nextOnDuty);
    },
    onSuccess: (res) => {
      setLocalOnDuty(res.onDuty);
      qc.invalidateQueries({ queryKey: ["crm-leads-duty"] });
    },
    onError: (err, nextOnDuty) => {
      setLocalOnDuty(!nextOnDuty);
      const msg = isApiError(err) && err.status === 404
        ? "Lead routing duty is not enabled for this workspace."
        : "Check your connection and try again.";
      Alert.alert("Could not update duty status", msg);
    },
  });

  const addLeadMutation = useMutation({
    mutationFn: () =>
      transport.request<{
        duplicate: boolean;
        contactId: string;
        canonicalContactId: string;
        dedupeOutcome?: string;
      }>("POST", "/crm/leads/intake", {
        source: newSource,
        externalEventId: `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: newName.trim() || undefined,
        phone: newPhone.trim() || null,
        defaultCountryCode: newCountryCode.replace(/\D/g, "") || "61",
        email: newEmail.trim() || null,
        notes: newNotes.trim() || undefined,
      }),
    onSuccess: (res) => {
      setNewName("");
      setNewPhone("");
      setNewEmail("");
      setNewNotes("");
      setAddOpen(false);
      qc.invalidateQueries({ queryKey: ["contacts"] });
      qc.invalidateQueries({ queryKey: ["crm-dedupe-review"] });
      if (res.dedupeOutcome === "MERGED") {
        Alert.alert("Lead merged", "Phone matched an existing contact and updated their record.");
      } else if (res.dedupeOutcome === "REVIEW") {
        Alert.alert("Sent to Dedupe Review", "Email matched an existing contact. Review it under Dedupe Review.");
      }
    },
    onError: (err) => {
      const msg = isApiError(err) ? err.message : "Could not add lead. Check your connection and try again.";
      Alert.alert("Could not add lead", msg);
    },
  });

  const resolveDedupeMutation = useMutation({
    mutationFn: ({ id, resolution }: { id: string; resolution: "merge" | "keep_separate" }) =>
      transport.request<{ ok: true }>("POST", `/crm/leads/dedupe/review/${encodeURIComponent(id)}/resolve`, {
        resolution,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["crm-dedupe-review"] });
      qc.invalidateQueries({ queryKey: ["contacts"] });
      qc.invalidateQueries({ queryKey: ["forms", mode, "response-pages"] });
      if (review && router.canGoBack()) router.back();
    },
    onError: (err) => {
      Alert.alert("Could not resolve duplicate", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const startDialerMutation = useMutation({
    mutationFn: async (queue: LeadContactView[]) => {
      try {
        const res = await transport.request<{ session: { id: string } }>("POST", "/crm/engage/dialer/sessions", {
          name: "Mobile Power Dialer",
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
      qc.invalidateQueries({ queryKey: ["contacts"] });
      qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
    },
    onError: (err) => {
      Alert.alert("Could not log outcome", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const allRows = useMemo(() => (list.data?.contacts ?? []) as LeadContactView[], [list.data?.contacts]);
  const dueContactIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of actionsQuery.data?.overdue ?? []) ids.add(item.contactId);
    for (const item of actionsQuery.data?.dueNow ?? []) ids.add(item.contactId);
    for (const item of actionsQuery.data?.upcoming ?? []) ids.add(item.contactId);
    return ids;
  }, [actionsQuery.data]);

  const uncontactedRows = useMemo(() => allRows.filter(isUncontacted), [allRows]);
  const followUpRows = useMemo(
    () => allRows.filter((c) => dueContactIds.has(c.id) || !!c.followUpAt),
    [allRows, dueContactIds],
  );
  const hotViewRows = useMemo(
    () =>
      allRows
        .filter((c) => !!c.lastViewedContentAt)
        .sort((a, b) => (b.lastViewedContentAt ?? "").localeCompare(a.lastViewedContentAt ?? "")),
    [allRows],
  );
  const reviewQueue = dedupeQuery.data?.items ?? [];
  const dedupeItems = review ? reviewQueue.filter(item => item.incomingContact?.id === review) : reviewQueue;

  const rows = useMemo(() => {
    if (tab === "uncontacted") return uncontactedRows;
    if (tab === "follow_ups") return followUpRows;
    if (tab === "hot_views") return hotViewRows;
    return allRows;
  }, [tab, allRows, uncontactedRows, followUpRows, hotViewRows]);

  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length < MAX_DIALER_QUEUE ? [...prev, id] : prev,
    );
  };

  const launchPowerDialer = () => {
    const queue = dialerCandidates(rows, selectMode ? selected : null, tab === "all" ? isUncontacted : undefined)
      .slice(0, MAX_DIALER_QUEUE);
    if (queue.length === 0) {
      Alert.alert("No callable leads", "Add a phone number to at least one lead to launch the Power Dialer.");
      return;
    }
    startDialerMutation.mutate(queue);
  };

  const submitAddLead = () => {
    if (!newPhone.trim() && !newEmail.trim()) {
      Alert.alert("Phone or email required", "Enter at least a phone number or an email address.");
      return;
    }
    addLeadMutation.mutate();
  };

  const currentDialLead = dialerQueue[dialerIndex] ?? null;
  const dialerComplete = dialerOpen && !currentDialLead && dialerQueue.length > 0;

  const canGoBack = typeof router.canGoBack === "function" ? router.canGoBack() : true;
  const header = (
    <Stack.Screen
      options={{
        title: "Contacts",
        headerLeft: !canGoBack
          ? () => (
              <Pressable
                onPress={() => router.replace("/(tabs)" as never)}
                accessibilityRole="button"
                accessibilityLabel="Back to Today"
                testID="contacts-home-back"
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
      }}
    />
  );

  if (noAccess(list.error)) return <>{header}<NoAccess what="Contacts" /></>;

  const onRefresh = () => {
    list.refetch();
    dutyQuery.refetch();
    dedupeQuery.refetch();
    actionsQuery.refetch();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {header}
      <FlatList
        data={tab === "dedupe" || list.isPending || (list.error && !list.isFetchNextPageError) ? [] : rows}
        keyExtractor={(c) => c.id}
        windowSize={7}
        contentContainerStyle={{ paddingTop: space.md, paddingBottom: insets.bottom + space.xxl }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={list.isRefetching && !list.isFetchingNextPage} onRefresh={onRefresh} />}
        testID="contacts"
        ListHeaderComponent={<View style={{ gap: space.md, marginBottom: space.md }}>
          {offline ? (
            <View style={{ marginHorizontal: space.lg }}>
              <Banner text="You're offline. Contacts load when you're back online." />
            </View>
          ) : null}

          {/* Lead Inbox Duty & Quick Action Bar */}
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
            testID="contacts-duty-bar"
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, flex: 1 }}>
              <Badge label={onDuty ? "On Duty" : "Off Duty"} tone={onDuty ? "ok" : "neutral"} icon="zap" />
              <Text style={[font.tiny, { flex: 1 }]} numberOfLines={1}>
                {onDuty ? "Receiving new leads" : "Paused for new leads"}
              </Text>
            </View>
            <Switch
              value={onDuty}
              disabled={dutyMutation.isPending}
              onValueChange={(next) => dutyMutation.mutate(next)}
              accessibilityLabel="On Duty switch"
              testID="contacts-duty-switch"
              trackColor={{ true: TILE.green, false: colors.elevated }}
            />
          </View>

          {tab !== "dedupe" && (
            <SearchBox
              value={text}
              onChange={searchContacts}
              label="Search contacts"
              placeholder="Search by name, phone, or email"
              testID="contacts-search"
            />
          )}

          {/* Lead Inbox Filter Chips */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: space.lg, gap: space.xs }}
            testID="contacts-filter-chips"
          >
            <Chip label="All" selected={tab === "all"} count={allRows.length} onPress={() => setTab("all")} />
            <Chip
              label="Uncontacted"
              selected={tab === "uncontacted"}
              count={uncontactedRows.length}
              onPress={() => setTab("uncontacted")}
            />
            <Chip
              label="Follow Ups"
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
              label="Dedupe Review"
              selected={tab === "dedupe"}
              count={dedupeItems.length}
              onPress={() => setTab("dedupe")}
            />
          </ScrollView>

          {/* Action Row: Add Lead, Power Dialer, Select, Plan Visits */}
          <View style={{ marginHorizontal: space.lg, flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
            <Button
              label="Add Lead"
              icon="plus"
              variant="primary"
              onPress={() => setAddOpen(true)}
              style={{ flex: 1, minWidth: 130 }}
              testID="contacts-add-lead"
            />
            {tab !== "dedupe" && <Button
              label={selectedIds.length ? `Dial (${selectedIds.length})` : "Power Dialer"}
              disabled={list.isPending || list.isError || contactSearchTerm(text) !== q || (selectMode && !selectedIds.length)}
              icon="smartphone"
              variant="secondary"
              loading={startDialerMutation.isPending}
              onPress={launchPowerDialer}
              style={{ flex: 1, minWidth: 140 }}
              testID="contacts-power-dialer"
            />}
            {tab !== "dedupe" && rows.length > 0 ? (
              <Button
                label={selectMode ? "Done" : "Select"}
                icon={selectMode ? "check" : "check-square"}
                variant="ghost"
                onPress={() => {
                  setSelectMode(!selectMode);
                  setSelectedIds([]);
                }}
                testID="contacts-select-toggle"
              />
            ) : null}
          </View>

          {maps ? (
            <View style={{ marginHorizontal: space.lg }}>
              <Button
                label="Plan visits"
                icon="map-pin"
                variant="secondary"
                onPress={() => router.push("/visits")}
                testID="contacts-visits"
                accessibilityHint="Pick stops with an address and open the route in your maps app"
              />
            </View>
          ) : null}

        </View>}
        ListEmptyComponent={<>
          {tab === "dedupe" ? (
            dedupeQuery.isPending ? (
              <Loading label="Loading duplicate review queue" rows={3} />
            ) : isApiError(dedupeQuery.error) && dedupeQuery.error.status === 404 ? (
              <EmptyState icon="users" title="Duplicate review is unavailable" body="This workspace doesn't have duplicate review enabled."
                action={<Button label="Show all contacts" variant="secondary" onPress={() => setTab("all")} />} />
            ) : dedupeQuery.isError ? (
              <LoadError title="Couldn't load duplicate reviews" error={dedupeQuery.error} onRetry={() => dedupeQuery.refetch()} />
            ) : dedupeItems.length === 0 ? (
              <EmptyState
                icon="check-circle"
                title={review ? "This match is no longer waiting for review" : "No duplicates waiting"}
                body={review ? "Return to the form response to see its current contact." : "Email matches that need review will appear here."}
                art={null}
              />
            ) : (
              <View style={{ marginHorizontal: space.lg, gap: space.md }} testID="contacts-dedupe-list">
                {dedupeItems.map((item) => (
                  <Card key={item.id} style={{ gap: space.sm }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Badge label={item.matchReason === "email_only" ? "Email match" : "Possible duplicate"} tone="warn" icon="alert-circle" />
                      <Text style={font.tiny}>{timeAgo(item.createdAt)}</Text>
                    </View>
                    <View style={{ gap: 4 }}>
                      <Text style={[font.body, { fontWeight: "600" }]}>
                        Incoming: {leadDisplayName(item.incomingContact)}
                      </Text>
                      {item.incomingContact?.phone ? (
                        <Text style={font.small}>Phone: {item.incomingContact.phone}</Text>
                      ) : null}
                      {item.incomingContact?.email ? (
                        <Text style={font.small}>Email: {item.incomingContact.email}</Text>
                      ) : null}
                    </View>
                    {item.matchedContact ? (
                      <View style={{ paddingTop: space.xs, borderTopWidth: 1, borderTopColor: colors.line, gap: 4 }}>
                        <Text style={[font.body, { fontWeight: "600" }]}>
                          Existing: {leadDisplayName(item.matchedContact)}
                        </Text>
                        {item.matchedContact.phone ? (
                          <Text style={font.small}>Phone: {item.matchedContact.phone}</Text>
                        ) : null}
                        {item.matchedContact.email ? (
                          <Text style={font.small}>Email: {item.matchedContact.email}</Text>
                        ) : null}
                      </View>
                    ) : null}
                    <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.xs }}>
                      <Button
                        label="Merge"
                        icon="check"
                        variant="primary"
                        loading={resolveDedupeMutation.isPending}
                        onPress={() => resolveDedupeMutation.mutate({ id: item.id, resolution: "merge" })}
                        style={{ flex: 1 }}
                        testID={`dedupe-merge-${item.id}`}
                      />
                      <Button
                        label="Keep separate"
                        variant="secondary"
                        loading={resolveDedupeMutation.isPending}
                        onPress={() => resolveDedupeMutation.mutate({ id: item.id, resolution: "keep_separate" })}
                        style={{ flex: 1 }}
                        testID={`dedupe-separate-${item.id}`}
                      />
                    </View>
                  </Card>
                ))}
              </View>
            )
          ) : list.isPending ? (
            <Loading label="Loading contacts" rows={6} />
          ) : list.error && !list.isFetchNextPageError ? (
            <LoadError title="Couldn't load contacts" error={list.error} onRetry={() => list.refetch()} />
          ) : (
            q ? (
              <EmptyState
                icon="search"
                title="No contacts match"
                body={tab === "all" ? "Try part of a name, phone number or email address." : "Try searching all contacts or change the search term."}
                action={tab === "all"
                  ? <Button label="Clear search" variant="secondary" onPress={() => { searchContacts(""); setQ(""); }} />
                  : <Button label="Search all contacts" variant="secondary" onPress={() => setTab("all")} />}
                art={null}
              />
            ) : tab !== "all" ? (
              <EmptyState
                icon="inbox"
                title="All clear in this view"
                body="Switch to All to see every contact in this workspace."
                action={<Button label="Show all contacts" variant="secondary" onPress={() => setTab("all")} />}
                art={null}
              />
            ) : (
              <EmptyState
                icon="users"
                title="No contacts yet"
                body="Add a lead with a phone number or email, or people you email are added here automatically."
                action={<Button label="Add Lead" icon="plus" onPress={() => setAddOpen(true)} />}
                art={null}
              />
            )
          )}
        </>}
        renderItem={({ item: c, index }) => {
          const checked = selected.has(c.id);
          const name = leadDisplayName(c);
          const subParts = [leadSub(c)];
          if (c.lastViewedContentAt) subParts.push(`Viewed ${timeAgo(c.lastViewedContentAt)}`);
          else if (c.leadSource) subParts.push(humanLeadSource(c.leadSource));
          return (
            <InsetCell index={index} count={rows.length} testID={index === 0 ? "contacts-list" : undefined}>
              <GroupRow
                label={name}
                sub={subParts.filter(Boolean).join(" · ")}
                right={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs, marginRight: space.xs }}>
                    {selectMode ? (
                      <Icon
                        name={checked ? "check-square" : "square"}
                        size={20}
                        color={checked ? colors.brand : colors.subtle}
                      />
                    ) : (
                      <>
                        {c.lastViewedContentAt ? <Icon name="eye" size={15} color={colors.warn} /> : null}
                        <Avatar name={name} size={32} />
                      </>
                    )}
                  </View>
                }
                onPress={() => {
                  if (selectMode && !telUrl(c.phone || c.phoneE164)) {
                    Alert.alert("No phone number", "Add a phone number before selecting this contact for the Power Dialer.");
                    return;
                  }
                  if (selectMode) toggleSelect(c.id);
                  else router.push({ pathname: "/contact/[id]", params: { id: c.id } });
                }}
                testID={`contact-${c.id}`}
                hint={selectMode ? "Selects this lead for the Power Dialer" : "Opens the contact"}
              />
            </InsetCell>
          );
        }}
        ListFooterComponent={<>
          {tab !== "dedupe" && list.hasNextPage && list.data && (!list.error || list.isFetchNextPageError) ? (
            <View style={{ marginHorizontal: space.lg, gap: space.sm }}>
              <Text style={g.footer}>{allRows.length} of {list.data.total} contacts loaded</Text>
              <Button label={list.isFetchNextPageError ? "Retry loading contacts" : "Load more contacts"}
                variant="secondary" loading={list.isFetchingNextPage} disabled={list.isFetching}
                onPress={() => void list.fetchNextPage()} testID="contacts-load-more" />
            </View>
          ) : null}
          {tab !== "dedupe" && !list.isPending && !list.error && text.trim().length > q.length && q ? (
            <Text style={{ color: colors.subtle, fontSize: 13, marginHorizontal: space.xl }} testID="contacts-trimmed">
              {`Searching for the first part: "${q}".`}
            </Text>
          ) : null}
        </>}
      />

      {/* Quick Add Lead Modal (Phone-first: email optional!) */}
      <Modal
        visible={addOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setAddOpen(false)}
      >
        <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top || space.lg }} testID="add-lead-modal">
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
            <Text style={font.heading}>Add Lead</Text>
            <Pressable
              onPress={() => setAddOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Close Add Lead"
              style={{ minWidth: TOUCH, minHeight: TOUCH, alignItems: "center", justifyContent: "center" }}
              testID="add-lead-close"
            >
              <Icon name="x" size={22} color={colors.fg} />
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
          >
            <Text style={font.small}>
              Add a phone-only lead or include an email. Matching phones merge cleanly into existing records.
            </Text>
            <Button
              label="Import from Phonebook"
              icon="smartphone"
              variant="secondary"
              onPress={() => {
                setPhonebookImported(false);
                setAddOpen(false);
                setPhonebookOpen(true);
              }}
              testID="contacts-import-phonebook"
            />
            <Field
              label="Name"
              value={newName}
              onChangeText={setNewName}
              placeholder="Alex Rivera"
              testID="add-lead-name"
            />
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <View style={{ width: 92 }}>
                <Field
                  label="Country"
                  value={newCountryCode}
                  onChangeText={setNewCountryCode}
                  placeholder="61"
                  keyboardType="phone-pad"
                  testID="add-lead-country"
                />
              </View>
              <View style={{ flex: 1 }}>
                <Field
                  label="Phone (no email needed)"
                  value={newPhone}
                  onChangeText={setNewPhone}
                  placeholder="+61 412 555 018"
                  keyboardType="phone-pad"
                  testID="add-lead-phone"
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
              testID="add-lead-email"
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
            <Field
              label="Notes (optional)"
              value={newNotes}
              onChangeText={setNewNotes}
              placeholder="Interested in pricing and demo"
              multiline
              style={{ minHeight: 84, textAlignVertical: "top", paddingTop: space.sm }}
              testID="add-lead-notes"
            />
            <Button
              label="Save Lead"
              icon="check"
              loading={addLeadMutation.isPending}
              onPress={submitAddLead}
              testID="add-lead-submit"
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
        <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top || space.lg }} testID="power-dialer-modal">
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
              testID="dialer-close"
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
                action={<Button label="Back to Lead Inbox" onPress={() => setDialerOpen(false)} />}
                art={null}
              />
            ) : currentDialLead ? (
              <>
                <Card style={{ gap: space.sm }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                    <Avatar name={leadDisplayName(currentDialLead)} size={48} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={font.heading} testID="dialer-lead-name">{leadDisplayName(currentDialLead)}</Text>
                      <Text style={font.small}>{currentDialLead.phone || currentDialLead.phoneE164 || "No phone"}</Text>
                      {currentDialLead.email ? <Text style={font.tiny}>{currentDialLead.email}</Text> : null}
                    </View>
                  </View>
                  {currentDialLead.notes ? (
                    <Text style={[font.small, { marginTop: space.xs }]}>{currentDialLead.notes}</Text>
                  ) : null}

                  <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.sm }}>
                    <Button
                      label="Call"
                      icon="smartphone"
                      variant="primary"
                      style={{ flex: 1 }}
                      onPress={() => {
                        const url = telUrl(currentDialLead.phone || currentDialLead.phoneE164);
                        if (url) openExternal(url, "the phone app");
                        else Alert.alert("No phone number", "This lead has no phone number saved.");
                      }}
                      testID="dialer-call"
                    />
                    <Button
                      label="WhatsApp"
                      icon="message-circle"
                      variant="secondary"
                      style={{ flex: 1 }}
                      onPress={() => {
                        const url = waUrl(currentDialLead);
                        if (url) openExternal(url, "WhatsApp");
                        else Alert.alert("No phone number", "This lead has no WhatsApp number saved.");
                      }}
                      testID="dialer-whatsapp"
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
                    testID="dialer-note"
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
                        testID={`dialer-outcome-${o.id}`}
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
                    testID="dialer-skip"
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
          if (picked.phoneE164 || picked.phone) {
            setNewPhone(picked.phoneE164 || picked.phone || "");
          }
          if (picked.email) setNewEmail(picked.email);
          if (picked.company) setNewNotes(`Company: ${picked.company}`);
        }}
        onImported={() => {
          setPhonebookImported(true);
          qc.invalidateQueries({ queryKey: ["contacts"] });
          qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
        }}
      />
    </View>
  );
}
