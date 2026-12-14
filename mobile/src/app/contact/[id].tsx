/**
 * Contact & Lead Detail screen.
 * Preserves contact info, click-to-call, email, notes, and Maps directions while adding
 * AI SDR Co-Pilot 1-tap approval, 1-tap Omnichannel Composer with @clientName live merge
 * and consent status, Post-Call Quick-Log, Tracked File Share & Page-Dwell summary,
 * and merged Canonical Timeline.
 */
import { useMemo, useState } from "react";
import {
  Alert,
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar, Badge, Button, Card, Chip, EmptyState, Loading } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { LoadError, NoAccess } from "@/components/m1-work";
import { noAccess, notFoundErr, useContact, usePlace } from "@/lib/contacts-queries";
import { contactName, directionsUrl, mapsAppFor, MAPS_APP_NAME, telUrl, type ContactView } from "@/lib/contacts";
import { useSession } from "@/lib/session";
import { flagOn, useWebConfig } from "@/lib/web-config";
import { timeAgo } from "@/lib/format";
import { isApiError } from "@/api/transport";
import { colors, font, radius, space, TOUCH } from "@/theme";

type OutreachChannel = "whatsapp_link" | "whatsapp" | "call" | "sms" | "email";
type CallOutcome = "connected" | "no_answer" | "voicemail" | "busy" | "wrong_number";

interface LeadContactDetail extends ContactView {
  phoneE164?: string | null;
  whatsappId?: string | null;
  leadState?: string | null;
  leadStatus?: string | null;
  leadSource?: string | null;
}

interface AiDraftRow {
  id: string;
  contactId: string;
  channel: "whatsapp" | "email" | "sms";
  subject: string;
  body: string;
  suggestedAssetId: string | null;
  suggestedSlotsJson?: string;
  suggestedSlots?: string[];
  status: "pending" | "approved" | "dismissed";
  source: "ai" | "deterministic";
  createdAt: string;
}

interface ConsentRow {
  id: string;
  channel: "whatsapp" | "sms" | "email" | "call" | "all";
  status: "GRANTED" | "DENIED";
  method: string;
  recordedAt: string;
}

interface TrackedViewSummary {
  linkId: string;
  token: string;
  path: string;
  assetId: string;
  assetTitle: string;
  assetKind: "pdf" | "page" | "link";
  pageCount: number | null;
  viewCount: number;
  totalDwellMs: number;
  lastViewedAt: string | null;
  pageDwellMs?: Record<string, number>;
}

interface TrackedAssetRow {
  id: string;
  kind: "pdf" | "page" | "link";
  title: string;
}

interface CanonicalTimelineEvent {
  id: string;
  kind: string;
  title: string;
  summary: string;
  occurredAt: string;
}

interface MergedTimelineItem {
  id: string;
  kind: string;
  title: string;
  summary: string;
  occurredAt: string;
}

const OUTREACH_CHANNELS: { id: OutreachChannel; label: string }[] = [
  { id: "whatsapp_link", label: "WhatsApp" },
  { id: "whatsapp", label: "WA API" },
  { id: "call", label: "Call" },
  { id: "sms", label: "SMS" },
  { id: "email", label: "Email" },
];

const CALL_OUTCOMES: { id: CallOutcome; label: string }[] = [
  { id: "connected", label: "Connected" },
  { id: "no_answer", label: "No answer" },
  { id: "voicemail", label: "Voicemail" },
  { id: "busy", label: "Busy" },
  { id: "wrong_number", label: "Wrong number" },
];

function makeRequestId(contactId: string, channel: string): string {
  return `mob_${contactId}_${channel}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function renderClientMerge(template: string, name: string, email?: string | null, phone?: string | null): string {
  const who = name.trim() || "there";
  return template
    .replace(/(?<![A-Za-z0-9._%+-])@clientName\b/g, who)
    .replace(/\{\{\s*clientName\s*\}\}/g, who)
    .replace(/\{\{\s*contact\.name\s*\}\}/g, who)
    .replace(/\{\{\s*contact\.email\s*\}\}/g, (email ?? "").trim())
    .replace(/\{\{\s*contact\.phone\s*\}\}/g, (phone ?? "").trim());
}

function formatDwellSec(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

function parseSlots(draft: AiDraftRow): string[] {
  if (Array.isArray(draft.suggestedSlots)) return draft.suggestedSlots;
  if (!draft.suggestedSlotsJson) return [];
  try {
    const parsed: unknown = JSON.parse(draft.suggestedSlotsJson);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function consentChannelFor(ch: OutreachChannel): "whatsapp" | "sms" | "email" | "call" {
  if (ch === "whatsapp" || ch === "whatsapp_link") return "whatsapp";
  return ch;
}

function latestConsentFor(consents: ConsentRow[], ch: OutreachChannel): ConsentRow | null {
  const want = consentChannelFor(ch);
  return consents.find((row) => row.channel === want || row.channel === "all") ?? null;
}

function cleanPhoneDigits(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

async function openUrl(url: string, what: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(`Couldn't open ${what}`, "Check that the app is installed on this phone.");
  }
}

export default function ContactScreen() {
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const { transport, me, status } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useContact(id);
  const cfg = useWebConfig();
  const maps = flagOn(cfg.data, "maps");
  const place = usePlace("contact", q.data?.contact.id, maps);
  const app = mapsAppFor(Platform.OS);
  const signedIn = status === "signedIn";
  const contactId = q.data?.contact.id ?? id ?? "";

  // Omnichannel Composer state
  const [channel, setChannel] = useState<OutreachChannel>("whatsapp_link");
  const [composerSubject, setComposerSubject] = useState("Quick follow-up");
  const [composerBody, setComposerBody] = useState("Hi @clientName, following up on your inquiry.");
  const [outreachReqId, setOutreachReqId] = useState<string>(() => makeRequestId(contactId || "lead", "whatsapp_link"));

  // AI Draft edits by draft id
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});

  // Post-call quick log state
  const [callOutcome, setCallOutcome] = useState<CallOutcome>("connected");
  const [callNotes, setCallNotes] = useState("");

  // CRM v2 queries (gracefully skipped on 404 when flag is off or in sample mode)
  const draftsQuery = useQuery({
    queryKey: ["crm-ai-drafts", contactId],
    enabled: signedIn && !!contactId,
    retry: false,
    queryFn: () =>
      transport.request<{ drafts: AiDraftRow[] }>(
        "GET",
        `/crm/engage/ai-drafts?contactId=${encodeURIComponent(contactId)}`,
      ),
  });

  const consentsQuery = useQuery({
    queryKey: ["crm-contact-consents", contactId],
    enabled: signedIn && !!contactId,
    retry: false,
    queryFn: () =>
      transport.request<{ consents: ConsentRow[] }>(
        "GET",
        `/crm/leads/contacts/${encodeURIComponent(contactId)}/consents`,
      ),
  });

  const trackedViewsQuery = useQuery({
    queryKey: ["crm-tracked-views", contactId],
    enabled: signedIn && !!contactId,
    retry: false,
    queryFn: () =>
      transport.request<{ views: TrackedViewSummary[] }>(
        "GET",
        `/crm/engage/contacts/${encodeURIComponent(contactId)}/tracked-views`,
      ),
  });

  const assetsQuery = useQuery({
    queryKey: ["crm-tracked-assets"],
    enabled: signedIn && !!contactId,
    retry: false,
    staleTime: 60_000,
    queryFn: () => transport.request<{ assets: TrackedAssetRow[] }>("GET", "/crm/engage/assets"),
  });

  const timelineQuery = useQuery({
    queryKey: ["crm-lead-timeline", contactId],
    enabled: signedIn && !!contactId,
    retry: false,
    queryFn: () =>
      transport.request<{ events: CanonicalTimelineEvent[] }>(
        "GET",
        `/crm/leads/contacts/${encodeURIComponent(contactId)}/timeline?limit=50`,
      ),
  });

  const approveDraftMutation = useMutation({
    mutationFn: ({ draftId, editedBody }: { draftId: string; editedBody?: string }) =>
      transport.request<{ ok: true; outboundId: string; handoffUrl: string | null }>(
        "POST",
        `/crm/engage/ai-drafts/${encodeURIComponent(draftId)}/approve`,
        { editedBody, approverName: me?.user?.name || undefined },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      if (res.handoffUrl) {
        openUrl(res.handoffUrl, "messaging app");
      } else {
        Alert.alert("Draft sent", "Your approved message has been sent and logged.");
      }
    },
    onError: (err) => {
      Alert.alert("Could not send draft", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const dismissDraftMutation = useMutation({
    mutationFn: (draftId: string) =>
      transport.request<{ ok: true }>("POST", `/crm/engage/ai-drafts/${encodeURIComponent(draftId)}/dismiss`, {}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contactId] });
    },
    onError: (err) => {
      Alert.alert("Could not dismiss draft", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const generateDraftMutation = useMutation({
    mutationFn: (targetChannel: "whatsapp" | "email" | "sms") =>
      transport.request<{ draft: AiDraftRow }>("POST", "/crm/engage/ai-drafts/generate", {
        contactId,
        channel: targetChannel,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contactId] });
    },
    onError: (err) => {
      Alert.alert("Could not draft message", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const grantConsentMutation = useMutation({
    mutationFn: ({
      targetChannel,
      supersedesConsentId,
    }: {
      targetChannel: "whatsapp" | "sms" | "email" | "call";
      supersedesConsentId?: string | null;
    }) =>
      transport.request("POST", `/crm/leads/contacts/${encodeURIComponent(contactId)}/consents`, {
        channel: targetChannel,
        status: "GRANTED",
        method: "in_person",
        sourceRef: "Mobile Lead Detail",
        supersedesConsentId: supersedesConsentId ?? undefined,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["crm-contact-consents", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
    },
    onError: (err) => {
      Alert.alert("Could not log consent", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const shareAssetMutation = useMutation({
    mutationFn: (assetId: string) =>
      transport.request<{ id: string; token: string; path: string; url: string }>(
        "POST",
        "/crm/engage/tracked-links",
        { assetId, contactId },
      ),
    onSuccess: (res) => {
      setComposerBody((prev) => (prev.trim() ? `${prev.trim()} ${res.url}` : res.url));
      setOutreachReqId(makeRequestId(contactId, channel));
      qc.invalidateQueries({ queryKey: ["crm-tracked-views", contactId] });
      Alert.alert("Tracked link added", "Inserted the personalized tracked link into the composer.");
    },
    onError: (err) => {
      Alert.alert("Could not create tracked link", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const sendOutreachMutation = useMutation({
    mutationFn: async (contact: LeadContactDetail) => {
      try {
        return await transport.request<{
          duplicate: boolean;
          outboundId: string;
          status: string;
          renderedBody: string;
          handoffUrl: string | null;
        }>("POST", "/crm/engage/outreach/send", {
          requestId: outreachReqId,
          contactId: contact.id,
          channel,
          body: composerBody,
          subject: channel === "email" ? composerSubject : undefined,
          senderName: me?.user?.name || undefined,
          humanInitiated: true,
        });
      } catch (err) {
        if (isApiError(err) && err.status === 404) {
          const merged = renderClientMerge(composerBody, contactName(contact), contact.email, contact.phone);
          const digits = cleanPhoneDigits(contact.whatsappId || contact.phoneE164 || contact.phone);
          if (channel === "whatsapp_link" || channel === "whatsapp") {
            if (!digits) throw new Error("No phone number saved for WhatsApp.");
            return {
              duplicate: false,
              outboundId: "local",
              status: "handoff",
              renderedBody: merged,
              handoffUrl: `https://wa.me/${digits}?text=${encodeURIComponent(merged)}`,
            };
          }
          if (channel === "call") {
            const url = telUrl(contact.phone || contact.phoneE164);
            if (!url) throw new Error("No phone number saved.");
            return { duplicate: false, outboundId: "local", status: "handoff", renderedBody: merged, handoffUrl: url };
          }
          if (channel === "sms") {
            const phone = (contact.phoneE164 || contact.phone || "").trim();
            if (!phone) throw new Error("No phone number saved.");
            return {
              duplicate: false,
              outboundId: "local",
              status: "handoff",
              renderedBody: merged,
              handoffUrl: `sms:${phone}?body=${encodeURIComponent(merged)}`,
            };
          }
          if (channel === "email" && contact.email) {
            router.push({ pathname: "/compose", params: { to: contact.email } });
            return { duplicate: false, outboundId: "local", status: "handoff", renderedBody: merged, handoffUrl: null };
          }
        }
        throw err;
      }
    },
    onSuccess: (res) => {
      setOutreachReqId(makeRequestId(contactId, channel));
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      if (res.handoffUrl) {
        openUrl(res.handoffUrl, channel === "call" ? "the phone app" : channel === "sms" ? "Messages" : "WhatsApp");
      } else if (res.outboundId !== "local") {
        Alert.alert("Outreach sent", res.duplicate ? "Already sent with this request ID." : "Message logged on timeline.");
      }
    },
    onError: (err) => {
      Alert.alert("Could not send outreach", err instanceof Error ? err.message : "Please try again.");
    },
  });

  const logCallMutation = useMutation({
    mutationFn: () =>
      transport.request<{ ok: true }>("POST", "/crm/engage/outreach/call-log", {
        contactId,
        outcome: callOutcome,
        notes: callNotes.trim() || undefined,
      }),
    onSuccess: () => {
      setCallNotes("");
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      Alert.alert("Call logged", "Outcome saved to the contact timeline.");
    },
    onError: (err) => {
      const msg = isApiError(err) && err.status === 404
        ? "Call logging is not enabled for this workspace."
        : isApiError(err)
          ? err.message
          : "Please try again.";
      Alert.alert("Could not log call", msg);
    },
  });

  const mergedTimeline = useMemo<MergedTimelineItem[]>(() => {
    const out: MergedTimelineItem[] = [];
    for (const ev of timelineQuery.data?.events ?? []) {
      out.push({
        id: `cev_${ev.id}`,
        kind: ev.kind,
        title: ev.title,
        summary: ev.summary,
        occurredAt: ev.occurredAt,
      });
    }
    for (const th of q.data?.threads ?? []) {
      if (th.lastAt) {
        out.push({
          id: `thr_${th.threadId}`,
          kind: "email.thread",
          title: th.subject || "Email thread",
          summary: typeof th.snippet === "string" ? th.snippet : "",
          occurredAt: th.lastAt,
        });
      }
    }
    return out.sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : -1));
  }, [timelineQuery.data?.events, q.data?.threads]);

  const header = (
    <Stack.Screen
      options={{
        title: q.data ? (contactName(q.data.contact) || q.data.contact.phone || "Contact") : "Contact",
      }}
    />
  );

  if (noAccess(q.error)) return <>{header}<NoAccess what="Contacts" /></>;
  if (q.isPending) return <>{header}<Loading label="Loading contact" rows={4} /></>;
  if (notFoundErr(q.error)) {
    return (
      <>
        {header}
        <EmptyState
          icon="user-x"
          title="Contact not found"
          body="It may have been deleted, or it belongs to another workspace."
          art={null}
        />
      </>
    );
  }
  if (q.error || !q.data) {
    return (
      <>
        {header}
        <LoadError title="Couldn't load this contact" error={q.error} onRetry={() => q.refetch()} />
      </>
    );
  }

  const c = q.data.contact as LeadContactDetail;
  const display = contactName(c) || c.phone || c.phoneE164 || "Contact";
  const tel = telUrl(c.phone || c.phoneE164);
  const p = place.data;
  const pendingDrafts = draftsQuery.data?.drafts ?? [];
  const consents = consentsQuery.data?.consents ?? [];
  const activeConsent = latestConsentFor(consents, channel);
  const trackedViews = trackedViewsQuery.data?.views ?? [];
  const assets = assetsQuery.data?.assets ?? [];
  const crmV2Ready = !draftsQuery.isError && !timelineQuery.isError;
  const livePreview = renderClientMerge(composerBody, display, c.email, c.phone || c.phoneE164);

  const onRefresh = () => {
    q.refetch();
    place.refetch();
    draftsQuery.refetch();
    consentsQuery.refetch();
    trackedViewsQuery.refetch();
    timelineQuery.refetch();
  };

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl, gap: space.lg }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={onRefresh} />}
      keyboardShouldPersistTaps="handled"
      testID="contact-detail"
    >
      {header}
      <View style={{ alignItems: "center", gap: space.xs, paddingTop: space.xl, paddingHorizontal: space.lg }}>
        <Avatar name={display} size={72} />
        <Text style={[font.heading, { textAlign: "center" }]} accessibilityRole="header" testID="contact-name">
          {display}
        </Text>
        {c.title || c.company ? (
          <Text style={[font.small, { textAlign: "center" }]}>
            {[c.title, c.company?.name].filter(Boolean).join(", ")}
          </Text>
        ) : null}
        {c.leadState || c.leadSource ? (
          <View style={{ flexDirection: "row", gap: space.xs, marginTop: 4 }}>
            {c.leadState ? (
              <Badge
                label={c.leadState}
                tone={c.leadState === "ENGAGED" ? "ok" : c.leadState === "CONTACTED" ? "brand" : "warn"}
              />
            ) : null}
            {c.leadSource ? <Badge label={c.leadSource} tone="neutral" icon="tag" /> : null}
          </View>
        ) : null}
      </View>

      {/* Core Contact Info (Preserves all existing rows and testIDs) */}
      <InsetGroup>
        {c.email ? (
          <GroupRow
            icon="mail"
            tile="blue"
            label="Email"
            sub={c.email}
            onPress={() => router.push({ pathname: "/compose", params: { to: c.email } })}
            hint="Starts a new message"
            testID="contact-email"
          />
        ) : (
          <GroupRow icon="mail" tile="gray" label="Email" sub="No email saved" testID="contact-email-none" />
        )}
        {c.phone ? (
          <GroupRow
            icon="smartphone"
            tile="green"
            label="Phone"
            sub={c.phone}
            onPress={tel ? () => openUrl(tel, "the phone app") : undefined}
            hint="Calls this number"
            testID="contact-phone"
          />
        ) : (
          <GroupRow icon="smartphone" tile="gray" label="Phone" sub="No phone number saved" testID="contact-phone-none" />
        )}
        {c.company ? (
          <GroupRow icon="briefcase" tile="orange" label="Company" sub={c.company.name} testID="contact-company" />
        ) : null}
      </InsetGroup>

      {/* AI SDR Co-Pilot 1-Tap Approval Card */}
      {pendingDrafts.length > 0 || crmV2Ready ? (
        <View style={{ marginHorizontal: space.lg, gap: space.sm }} testID="contact-ai-copilot">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: colors.subtle, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7 }}>
              AI SDR Co-Pilot
            </Text>
            {crmV2Ready && pendingDrafts.length === 0 ? (
              <Button
                label="Generate draft"
                icon="sparkle"
                variant="ghost"
                loading={generateDraftMutation.isPending}
                onPress={() => generateDraftMutation.mutate(c.phone ? "whatsapp" : "email")}
                testID="ai-draft-generate"
              />
            ) : null}
          </View>
          {pendingDrafts.map((draft) => {
            const edited = draftEdits[draft.id] ?? draft.body;
            const slots = parseSlots(draft);
            return (
              <View key={draft.id} testID={`ai-draft-${draft.id}`}>
                <Card style={{ gap: space.sm }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.xs }}>
                  <View style={{ flexDirection: "row", gap: space.xs }}>
                    <Badge label={draft.channel.toUpperCase()} tone="brand" icon="sparkle" />
                    <Badge label={draft.source === "ai" ? "AI Draft" : "Suggested"} tone="neutral" />
                  </View>
                  <Text style={font.tiny}>{timeAgo(draft.createdAt)}</Text>
                </View>
                <TextInput
                  value={edited}
                  onChangeText={(val) => setDraftEdits((prev) => ({ ...prev, [draft.id]: val }))}
                  multiline
                  accessibilityLabel="AI draft message"
                  style={{
                    minHeight: 76,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: colors.lineStrong,
                    backgroundColor: colors.bg,
                    color: colors.fg,
                    padding: space.sm,
                    fontSize: 14.5,
                    textAlignVertical: "top",
                  }}
                />
                {slots.length > 0 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                    {slots.map((slot) => (
                      <Badge key={slot} label={slot} tone="neutral" icon="clock" />
                    ))}
                  </View>
                ) : null}
                <View style={{ flexDirection: "row", gap: space.sm }}>
                  <Button
                    label="Approve & Send"
                    icon="check"
                    variant="primary"
                    loading={approveDraftMutation.isPending}
                    onPress={() => approveDraftMutation.mutate({ draftId: draft.id, editedBody: edited })}
                    style={{ flex: 1 }}
                    testID={`ai-draft-approve-${draft.id}`}
                  />
                  <Button
                    label="Dismiss"
                    icon="x"
                    variant="secondary"
                    loading={dismissDraftMutation.isPending}
                    onPress={() => dismissDraftMutation.mutate(draft.id)}
                    testID={`ai-draft-dismiss-${draft.id}`}
                  />
                </View>
                </Card>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* 1-Tap Omnichannel Composer + Consent Badge + Post-Call Quick-Log */}
      <View style={{ marginHorizontal: space.lg, gap: space.sm }} testID="contact-outreach-composer">
        <Text style={{ color: colors.subtle, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7 }}>
          Quick Outreach
        </Text>
        <Card style={{ gap: space.md }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.xs }}>
            {OUTREACH_CHANNELS.map((ch) => (
              <Chip
                key={ch.id}
                label={ch.label}
                selected={channel === ch.id}
                onPress={() => {
                  setChannel(ch.id);
                  setOutreachReqId(makeRequestId(contactId, ch.id));
                }}
              />
            ))}
          </ScrollView>

          {/* Consent Badge Row */}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
            <Badge
              icon="shield"
              label={
                activeConsent?.status === "GRANTED"
                  ? "Consent granted"
                  : activeConsent?.status === "DENIED"
                    ? "Opted out"
                    : "No consent logged"
              }
              tone={
                activeConsent?.status === "GRANTED"
                  ? "ok"
                  : activeConsent?.status === "DENIED"
                    ? "bad"
                    : "neutral"
              }
            />
            {!consentsQuery.isError && activeConsent?.status !== "GRANTED" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Grant consent"
                disabled={grantConsentMutation.isPending}
                onPress={() =>
                  grantConsentMutation.mutate({
                    targetChannel: consentChannelFor(channel),
                    supersedesConsentId: activeConsent?.status === "DENIED" ? activeConsent.id : null,
                  })
                }
                testID="contact-grant-consent"
                style={({ pressed }) => ({
                  minHeight: 32,
                  paddingHorizontal: 10,
                  borderRadius: radius.md,
                  justifyContent: "center",
                  alignItems: "center",
                  backgroundColor: pressed ? colors.hover : colors.brandSoft,
                  opacity: grantConsentMutation.isPending ? 0.6 : 1,
                })}
              >
                <Text style={{ color: colors.brand, fontSize: 13, fontWeight: "600" }}>
                  {grantConsentMutation.isPending ? "Saving..." : "Grant consent"}
                </Text>
              </Pressable>
            ) : null}
          </View>

          {channel === "email" ? (
            <TextInput
              value={composerSubject}
              onChangeText={(v) => {
                setComposerSubject(v);
                setOutreachReqId(makeRequestId(contactId, channel));
              }}
              placeholder="Subject"
              placeholderTextColor={colors.subtle}
              style={{
                minHeight: TOUCH,
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.lineStrong,
                backgroundColor: colors.bg,
                color: colors.fg,
                paddingHorizontal: space.md,
                fontSize: 15,
              }}
              testID="outreach-subject"
            />
          ) : null}

          {channel !== "call" ? (
            <>
              <TextInput
                value={composerBody}
                onChangeText={(v) => {
                  setComposerBody(v);
                  setOutreachReqId(makeRequestId(contactId, channel));
                }}
                multiline
                placeholder="Type message with @clientName..."
                placeholderTextColor={colors.subtle}
                style={{
                  minHeight: 80,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: colors.lineStrong,
                  backgroundColor: colors.bg,
                  color: colors.fg,
                  padding: space.sm,
                  fontSize: 15,
                  textAlignVertical: "top",
                }}
                testID="outreach-body"
              />
              <View
                style={{
                  backgroundColor: colors.elevated,
                  borderRadius: radius.md,
                  padding: space.sm,
                  gap: 2,
                }}
                testID="outreach-preview"
              >
                <Text style={[font.tiny, { fontWeight: "600" }]}>Live merge preview</Text>
                <Text style={font.small}>{livePreview}</Text>
              </View>
            </>
          ) : null}

          <Button
            label={
              channel === "call"
                ? "Call & Log"
                : channel === "whatsapp_link"
                  ? "Open WhatsApp"
                  : channel === "sms"
                    ? "Send SMS"
                    : channel === "email"
                      ? "Send Email"
                      : "Send WhatsApp API"
            }
            icon={channel === "call" ? "smartphone" : channel === "email" ? "mail" : "send"}
            loading={sendOutreachMutation.isPending}
            onPress={() => sendOutreachMutation.mutate(c)}
            testID="outreach-send"
          />

          {/* Post-Call Quick-Log */}
          <View style={{ borderTopWidth: 1, borderTopColor: colors.line, paddingTop: space.md, gap: space.sm }}>
            <Text style={[font.small, { fontWeight: "600", color: colors.fg }]}>Post-Call Quick-Log</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.xs }}>
              {CALL_OUTCOMES.map((o) => (
                <Chip
                  key={o.id}
                  label={o.label}
                  selected={callOutcome === o.id}
                  onPress={() => setCallOutcome(o.id)}
                />
              ))}
            </ScrollView>
            <View style={{ flexDirection: "row", gap: space.sm, alignItems: "center" }}>
              <TextInput
                value={callNotes}
                onChangeText={setCallNotes}
                placeholder="Call note (optional)"
                placeholderTextColor={colors.subtle}
                style={{
                  flex: 1,
                  minHeight: TOUCH,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: colors.lineStrong,
                  backgroundColor: colors.bg,
                  color: colors.fg,
                  paddingHorizontal: space.md,
                  fontSize: 14.5,
                }}
                testID="call-log-notes"
              />
              <Button
                label="Log call"
                icon="check"
                variant="secondary"
                loading={logCallMutation.isPending}
                onPress={() => logCallMutation.mutate()}
                testID="call-log-submit"
              />
            </View>
          </View>
        </Card>
      </View>

      {/* Tracked File Share & Page-Dwell Summary */}
      {trackedViews.length > 0 || assets.length > 0 ? (
        <View style={{ marginHorizontal: space.lg, gap: space.sm }} testID="contact-tracked-views">
          <Text style={{ color: colors.subtle, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.7 }}>
            Tracked Content & Dwell
          </Text>
          {assets.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.xs }}>
              {assets.slice(0, 8).map((asset) => (
                <Button
                  key={asset.id}
                  label={`Share: ${asset.title}`}
                  icon="link"
                  variant="secondary"
                  loading={shareAssetMutation.isPending}
                  onPress={() => shareAssetMutation.mutate(asset.id)}
                  testID={`share-asset-${asset.id}`}
                />
              ))}
            </ScrollView>
          ) : null}
          {trackedViews.map((v) => {
            const pageEntries = Object.entries(v.pageDwellMs ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
            const maxPageMs = pageEntries.reduce((max, [, ms]) => Math.max(max, ms), 1);
            return (
              <View key={v.linkId} testID={`tracked-view-${v.linkId}`}>
                <Card style={{ gap: space.sm }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[font.body, { fontWeight: "600" }]} numberOfLines={1}>{v.assetTitle}</Text>
                    <Text style={font.tiny}>
                      {v.viewCount} {v.viewCount === 1 ? "view" : "views"} · {formatDwellSec(v.totalDwellMs)} total
                      {v.lastViewedAt ? ` · ${timeAgo(v.lastViewedAt)}` : ""}
                    </Text>
                  </View>
                  <Badge label={v.assetKind.toUpperCase()} tone={v.viewCount > 0 ? "ok" : "neutral"} icon="eye" />
                </View>
                {pageEntries.length > 0 ? (
                  <View style={{ gap: 6 }}>
                    {pageEntries.map(([pageNum, ms]) => {
                      const pct = Math.max(8, Math.round((ms / maxPageMs) * 100));
                      return (
                        <View key={pageNum} style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                          <Text style={[font.tiny, { width: 42 }]}>Page {pageNum}</Text>
                          <View style={{ flex: 1, height: 8, borderRadius: 4, backgroundColor: colors.elevated, overflow: "hidden" }}>
                            <View style={{ width: `${pct}%`, height: "100%", backgroundColor: colors.brand }} />
                          </View>
                          <Text style={[font.tiny, { width: 46, textAlign: "right" }]}>{formatDwellSec(ms)}</Text>
                        </View>
                      );
                    })}
                  </View>
                ) : null}
                </Card>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Maps Address Section (Preserves all existing testIDs and behavior) */}
      {maps ? (
        <InsetGroup
          header="Address"
          footer={p ? undefined : "Add or change an address on the web, on this contact."}
          testID="contact-address"
        >
          {place.isPending ? (
            <GroupRow icon="map-pin" label="Loading address" />
          ) : p ? (
            <View>
              <GroupRow icon="map-pin" tile="red" label={p.address} testID="contact-address-text" />
              <View style={{ padding: space.md }}>
                <Button
                  label="Get directions"
                  icon="compass"
                  onPress={() => openUrl(directionsUrl(p, app), MAPS_APP_NAME[app])}
                  accessibilityHint={`Opens ${MAPS_APP_NAME[app]} with directions`}
                  testID="contact-directions"
                />
              </View>
            </View>
          ) : (
            <GroupRow icon="map-pin" tile="gray" label="No address saved" testID="contact-address-none" />
          )}
        </InsetGroup>
      ) : null}

      {/* Notes */}
      {c.notes ? (
        <InsetGroup header="Notes">
          <Text style={{ color: colors.fg, fontSize: 16, lineHeight: 22, padding: space.lg }} selectable testID="contact-notes">
            {c.notes}
          </Text>
        </InsetGroup>
      ) : null}

      {/* Canonical Timeline */}
      {mergedTimeline.length > 0 ? (
        <InsetGroup header="Timeline" testID="contact-canonical-timeline">
          {mergedTimeline.slice(0, 25).map((ev) => (
            <GroupRow
              key={ev.id}
              icon={
                ev.kind.includes("call")
                  ? "smartphone"
                  : ev.kind.includes("content")
                    ? "eye"
                    : ev.kind.includes("consent")
                      ? "shield"
                      : ev.kind.includes("email")
                        ? "mail"
                        : "activity"
              }
              tile={
                ev.kind.includes("content")
                  ? "orange"
                  : ev.kind.includes("consent")
                    ? "green"
                    : ev.kind.includes("outreach")
                      ? "blue"
                      : "gray"
              }
              label={ev.title}
              sub={ev.summary || null}
              value={timeAgo(ev.occurredAt)}
            />
          ))}
        </InsetGroup>
      ) : null}
    </ScrollView>
  );
}
