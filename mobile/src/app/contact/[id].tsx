/**
 * Contact & Lead Detail Cockpit (iOS Contacts / Privyr native style):
 * Calm centered hero, 4 uniform circular action tiles (WhatsApp, Call, SMS, Share),
 * hairline-divided InsetGroup sections (Follow-Up, Stage, Quick Send Template, Contact Info,
 * Notes, Shared Content, AI Co-Pilot, Log & Outreach, Address, Raw Lead Info),
 * and chronological activity timeline.
 */
import { useMemo, useState } from "react";
import {
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar, Badge, Banner, Button, Chip, EmptyState, Icon, Loading, type IconName } from "@/components/ui";
import { GroupRow, InsetGroup } from "@/components/grouped";
import { LoadError, NoAccess } from "@/components/m1-work";
import { contactKeys, noAccess, notFoundErr, useContact, usePlace } from "@/lib/contacts-queries";
import { contactName, directionsUrl, mapsAppFor, MAPS_APP_NAME, telUrl, type ContactView } from "@/lib/contacts";
import {
  buildSmsUrl,
  buildWhatsAppUrl,
  followUpPresets,
  followUpFields,
  parseFollowUp,
  formatFollowUpLabel,
  humanLeadSource,
  humanLeadState,
  humanTimelineKind,
  isLeadUncontacted,
  leadStateTone,
  renderClientMerge,
} from "@/lib/lead-format";
import { useSession } from "@/lib/session";
import { flagOn, useWebConfig } from "@/lib/web-config";
import { timeAgo } from "@/lib/format";
import { dayLabel } from "@/lib/tasks";
import { isApiError } from "@/api/transport";
import { colors, font, radius, space, TOUCH } from "@/theme";

type OutreachChannel = "whatsapp_link" | "whatsapp" | "call" | "sms" | "email";
type QuickResponseChannel = "whatsapp_link" | "sms" | "email";
type CallOutcome = "connected" | "no_answer" | "voicemail" | "busy" | "wrong_number";
type ActivityKind = "note" | "call" | "whatsapp" | "meeting";

interface LeadContactDetail extends ContactView {
  isLead?: boolean;
  displayName?: string | null;
  phoneE164?: string | null;
  whatsappId?: string | null;
  leadState?: string | null;
  leadStatus?: string | null;
  leadSource?: string | null;
  firstResponseAt?: string | null;
  followUpAt?: string | null;
}

interface QualifierSessionSummary {
  id: string;
  contactId: string;
  channel: "whatsapp" | "email" | "web";
  status: "active" | "handed_over" | "completed" | "budget_exhausted";
  intentScore: number;
  intentLabel: "unknown" | "low" | "medium" | "high";
  intentTier: "cold" | "warm" | "hot";
  turnsUsed: number;
  maxTurns: number;
  answers?: {
    extracted?: {
      budget?: string;
      timeline?: string;
    };
  };
  handoverReason: string | null;
  updatedAt: string;
}

interface LeadStageRow {
  id: string;
  key: string;
  label: string;
  color?: string | null;
  position?: number;
}

interface CrmGroupRow {
  id: string;
  name: string;
  color?: string | null;
}

interface MessageTemplateRow {
  id: string;
  title: string;
  channel: "whatsapp" | "email" | "sms" | "call";
  subject?: string | null;
  body: string;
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
  description?: string | null;
  pageCount?: number | null;
}

interface RawLeadEventRow {
  id: string;
  source: string;
  externalEventId: string | null;
  sourceRef: string | null;
  status: string;
  payload: Record<string, unknown>;
  receivedAt: string;
}

interface SharedContentRow {
  id: string;
  assetId: string;
  title: string;
  kind: "pdf" | "page" | "link";
  pageCount: number | null;
  token: string;
  url: string;
  viewCount: number;
  totalDwellMs: number;
  pageDwell: Record<string, number>;
  lastViewedAt: string | null;
  createdAt: string;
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

const QUICK_RESPONSE_CHANNELS: { id: QuickResponseChannel; label: string }[] = [
  { id: "whatsapp_link", label: "WhatsApp" },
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

const ACTIVITY_KINDS: { id: ActivityKind; label: string }[] = [
  { id: "note", label: "Note" },
  { id: "call", label: "Call" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "meeting", label: "Meeting" },
];

const DEFAULT_STAGES: LeadStageRow[] = [
  { id: "new", key: "new", label: "New Lead" },
  { id: "contacted", key: "contacted", label: "Contacted" },
  { id: "qualified", key: "qualified", label: "Qualified" },
  { id: "proposal", key: "proposal", label: "Proposal" },
  { id: "won", key: "won", label: "Won" },
  { id: "lost", key: "lost", label: "Lost" },
];

function makeRequestId(contactId: string, channel: string): string {
  return `mob_${contactId}_${channel}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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

function timelineIconFor(kind: string): IconName {
  if (kind.includes("call")) return "smartphone";
  if (kind.includes("content")) return "eye";
  if (kind.includes("consent")) return "shield";
  if (kind.includes("email")) return "mail";
  if (kind.includes("whatsapp")) return "message-circle";
  return "activity";
}

function timelineTintFor(kind: string): { bg: string; fg: string } {
  if (kind.includes("content")) return { bg: colors.warnSoft, fg: colors.warn };
  if (kind.includes("consent") || kind.includes("whatsapp")) return { bg: colors.okSoft, fg: colors.ok };
  if (kind.includes("outreach") || kind.includes("email") || kind.includes("call")) {
    return { bg: colors.brandSoft, fg: colors.brand };
  }
  return { bg: colors.elevated, fg: colors.muted };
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

  // Local optimistic cockpit state
  const [contactedLocally, setContactedLocally] = useState(false);
  const [followUpDraft, setFollowUpDraft] = useState<ReturnType<typeof followUpFields> | null>(null);
  const [localLeadStatus, setLocalLeadStatus] = useState<string | null>(null);

  // Quick Response picker modal state
  const [quickModalOpen, setQuickModalOpen] = useState(false);
  const [quickTab, setQuickTab] = useState<"templates" | "content">("templates");
  const [quickChannel, setQuickChannel] = useState<QuickResponseChannel>("whatsapp_link");
  const [quickBody, setQuickBody] = useState("Hi @clientName, thanks for getting in touch. Happy to help.");
  const [quickSubject, setQuickSubject] = useState("Quick follow-up");
  const [quickAssetId, setQuickAssetId] = useState<string | null>(null);

  // Editable Greeting Name (displayName) state
  const [editingGreetingName, setEditingGreetingName] = useState(false);
  const [greetingNameDraft, setGreetingNameDraft] = useState("");
  const [savedGreetingNameOverride, setSavedGreetingNameOverride] = useState<string | null | undefined>(undefined);

  // Editable Notes state
  const [editingNotes, setEditingNotes] = useState(false);
  const [notesDraft, setNotesDraft] = useState("");
  const [savedNotesOverride, setSavedNotesOverride] = useState<string | null>(null);

  // Quick Log Activity state
  const [activityKind, setActivityKind] = useState<ActivityKind>("note");
  const [activitySummary, setActivitySummary] = useState("");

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
  const [rawInfoExpanded, setRawInfoExpanded] = useState(false);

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

  const templatesQuery = useQuery({
    queryKey: ["crm-engage-templates"],
    enabled: signedIn && !!contactId,
    retry: false,
    staleTime: 60_000,
    queryFn: () => transport.request<{ templates: MessageTemplateRow[] }>("GET", "/crm/engage/templates"),
  });

  const stagesQuery = useQuery({
    queryKey: ["crm-lead-stages"],
    enabled: signedIn && !!contactId,
    retry: false,
    staleTime: 60_000,
    queryFn: () => transport.request<{ stages: LeadStageRow[] }>("GET", "/crm/leads/stages"),
  });

  const allGroupsQuery = useQuery({
    queryKey: ["crm-lead-groups"],
    enabled: signedIn && !!contactId,
    retry: false,
    staleTime: 60_000,
    queryFn: () => transport.request<{ groups: CrmGroupRow[] }>("GET", "/crm/leads/groups"),
  });

  const contactGroupsQuery = useQuery({
    queryKey: ["crm-contact-groups", contactId],
    enabled: signedIn && !!contactId,
    retry: false,
    queryFn: () =>
      transport.request<{ groups: CrmGroupRow[] }>(
        "GET",
        `/crm/leads/contacts/${encodeURIComponent(contactId)}/groups`,
      ),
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

  const sharedContentQuery = useQuery({
    queryKey: ["crm-lead-shared-content", contactId],
    enabled: signedIn && !!contactId,
    retry: false,
    queryFn: () =>
      transport.request<{ items: SharedContentRow[] }>(
        "GET",
        `/crm/leads/contacts/${encodeURIComponent(contactId)}/shared-content`,
      ),
  });

  const rawEventsQuery = useQuery({
    queryKey: ["crm-lead-raw-events", contactId],
    enabled: signedIn && !!contactId,
    retry: false,
    queryFn: () =>
      transport.request<{ events: RawLeadEventRow[] }>(
        "GET",
        `/crm/leads/contacts/${encodeURIComponent(contactId)}/raw-events`,
      ),
  });

  const qualifierSessionsQuery = useQuery({
    queryKey: ["crm-qualifier-sessions", contactId],
    enabled: signedIn && !!contactId,
    retry: false,
    queryFn: () =>
      transport.request<{ sessions: QualifierSessionSummary[] }>(
        "GET",
        `/crm/engage/qualifier/sessions?contactId=${encodeURIComponent(contactId)}`,
      ),
  });

  const followUpMutation = useMutation({
    mutationFn: (iso: string | null) =>
      transport.request("PUT", `/crm/leads/contacts/${encodeURIComponent(contactId)}/follow-up`, {
        followUpAt: iso,
      }),
    onSuccess: async () => {
      setFollowUpDraft(null);
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
      await qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
    },
    onError: (err) => {
      Alert.alert("Could not update follow-up", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const stageMutation = useMutation({
    mutationFn: (leadStatus: string) =>
      transport.request("PUT", `/crm/leads/contacts/${encodeURIComponent(contactId)}/status`, {
        leadStatus,
      }),
    onMutate: (leadStatus) => setLocalLeadStatus(leadStatus),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
    },
    onError: (err) => {
      setLocalLeadStatus(null);
      Alert.alert("Could not update lead stage", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const toggleGroupMutation = useMutation({
    mutationFn: ({ groupId, assigned }: { groupId: string; assigned: boolean }) =>
      transport.request(
        assigned ? "DELETE" : "POST",
        `/crm/leads/contacts/${encodeURIComponent(contactId)}/groups/${encodeURIComponent(groupId)}`,
        assigned ? undefined : {},
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["crm-contact-groups", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
    },
    onError: (err) => {
      Alert.alert("Could not update group", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const saveGreetingNameMutation = useMutation({
    mutationFn: async (nextName: string | null) => {
      await transport.request("PATCH", `/crm/leads/contacts/${encodeURIComponent(contactId)}`, {
        displayName: nextName,
      });
      return nextName;
    },
    onSuccess: (nextName) => {
      setSavedGreetingNameOverride(nextName);
      setEditingGreetingName(false);
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
      qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
    },
    onError: (err) => {
      Alert.alert("Could not save greeting name", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const handoverQualifierMutation = useMutation({
    mutationFn: (sessionId: string) =>
      transport.request(
        "POST",
        `/crm/engage/qualifier/sessions/${encodeURIComponent(sessionId)}/handover`,
        { reason: "Taken over from mobile app" },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["crm-qualifier-sessions", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
      Alert.alert("Conversation handed over", "AI qualification paused. You now own this lead.");
    },
    onError: (err) => {
      Alert.alert("Could not take over", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const saveNotesMutation = useMutation({
    mutationFn: async (nextNotes: string) => {
      try {
        await transport.request("PATCH", `/contacts/${encodeURIComponent(contactId)}`, {
          notes: nextNotes,
        });
      } catch (err) {
        if (isApiError(err) && (err.status === 404 || err.status === 405)) {
          await transport.request("POST", `/crm/leads/contacts/${encodeURIComponent(contactId)}/activity`, {
            kind: "note",
            summary: nextNotes.trim() || "Cleared notes",
          });
        } else {
          throw err;
        }
      }
      return nextNotes;
    },
    onSuccess: (nextNotes) => {
      setSavedNotesOverride(nextNotes);
      setEditingNotes(false);
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
    },
    onError: (err) => {
      Alert.alert("Could not save notes", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const logActivityMutation = useMutation({
    mutationFn: () =>
      transport.request("POST", `/crm/leads/contacts/${encodeURIComponent(contactId)}/activity`, {
        kind: activityKind,
        summary: activitySummary.trim(),
      }),
    onSuccess: () => {
      setActivitySummary("");
      if (activityKind === "call" || activityKind === "whatsapp") {
        setContactedLocally(true);
      }
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
      Alert.alert("Activity logged", "Saved to the lead timeline.");
    },
    onError: (err) => {
      Alert.alert("Could not log activity", isApiError(err) ? err.message : "Please try again.");
    },
  });

  const quickResponseSendMutation = useMutation({
    mutationFn: async (contact: LeadContactDetail) => {
      const display = contactName(contact) || contact.phone || contact.phoneE164 || "there";
      const phone = contact.whatsappId || contact.phoneE164 || contact.phone;
      let bodyText = quickBody.trim();

      if (quickAssetId) {
        try {
          const link = await transport.request<{ url: string }>("POST", "/crm/engage/tracked-links", {
            assetId: quickAssetId,
            contactId: contact.id,
          });
          if (link.url && !bodyText.includes(link.url)) {
            bodyText = bodyText ? `${bodyText}\n${link.url}` : link.url;
          }
        } catch {
          // Proceed with assetId on send
        }
      }

      try {
        const res = await transport.request<{
          outboundId: string;
          status: string;
          renderedBody: string;
          handoffUrl: string | null;
        }>("POST", "/crm/engage/outreach/send", {
          requestId: makeRequestId(contact.id, quickChannel),
          contactId: contact.id,
          channel: quickChannel,
          body: bodyText,
          subject: quickChannel === "email" ? quickSubject : undefined,
          assetId: quickAssetId ?? undefined,
          senderName: me?.user?.name || undefined,
          humanInitiated: true,
        });
        return { handoffUrl: res.handoffUrl, status: res.status, channel: quickChannel, contact, composeEmail: false };
      } catch (err) {
        if (isApiError(err) && err.status === 404) {
          const merged = renderClientMerge(bodyText, display, contact.email, phone);
          const handoffUrl =
            quickChannel === "whatsapp_link"
              ? buildWhatsAppUrl(phone, merged)
              : quickChannel === "sms"
                ? buildSmsUrl(contact.phoneE164 || contact.phone, merged)
                : null;
          return { handoffUrl, status: "handoff", channel: quickChannel, contact, composeEmail: quickChannel === "email" };
        }
        throw err;
      }
    },
    onSuccess: (res) => {
      setQuickModalOpen(false);
      setQuickAssetId(null);
      if (res.status === "sent" && !res.handoffUrl) setContactedLocally(true);
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-tracked-views", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
      if (res.handoffUrl) {
        openUrl(res.handoffUrl, res.channel === "sms" ? "Messages" : "WhatsApp");
      } else if (res.composeEmail && res.contact.email) {
        router.push({ pathname: "/compose", params: { to: res.contact.email } });
      } else if (res.status === "queued") {
        Alert.alert("Email queued", "It hasn't been sent yet.");
      } else if (res.status === "failed") {
        Alert.alert("Could not send response", "No message was sent.");
      } else if (res.status === "sent") {
        Alert.alert("Quick response sent", "Logged on this lead's timeline.");
      }
    },
    onError: (err) => {
      Alert.alert("Could not send response", err instanceof Error ? err.message : "Please try again.");
    },
  });

  const approveDraftMutation = useMutation({
    mutationFn: ({ draftId, editedBody }: { draftId: string; editedBody?: string }) =>
      transport.request<{ ok: true; outboundId: string; handoffUrl: string | null }>(
        "POST",
        `/crm/engage/ai-drafts/${encodeURIComponent(draftId)}/approve`,
        { editedBody, approverName: me?.user?.name || undefined },
      ),
    onSuccess: (res) => {
      setContactedLocally(true);
      qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contactId] });
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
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
      if (res.status === "sent" && !res.handoffUrl) setContactedLocally(true);
      setOutreachReqId(makeRequestId(contactId, channel));
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
      qc.invalidateQueries({ queryKey: ["crm-leads-inbox"] });
      if (res.handoffUrl) {
        openUrl(res.handoffUrl, channel === "call" ? "the phone app" : channel === "sms" ? "Messages" : "WhatsApp");
      } else if (res.status === "queued") {
        Alert.alert("Email queued", "It hasn't been sent yet.");
      } else if (res.status === "failed") {
        Alert.alert("Could not send outreach", "No message was sent.");
      } else if (res.status === "sent") {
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
      setContactedLocally(true);
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", contactId] });
      qc.invalidateQueries({ queryKey: contactKeys.one(contactId) });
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
      const cleanTitle = ev.title && !/^[a-z0-9_.-]+$/.test(ev.title.trim())
        ? ev.title
        : humanTimelineKind(ev.kind);
      out.push({
        id: `cev_${ev.id}`,
        kind: ev.kind,
        title: cleanTitle,
        summary: ev.summary,
        occurredAt: ev.occurredAt,
      });
    }
    for (const th of q.data?.threads ?? []) {
      if (th.lastAt) {
        out.push({
          id: `thr_${th.threadId}`,
          kind: "email.thread",
          title: th.subject || "Email conversation",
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
  const trackedViews: TrackedViewSummary[] =
    (trackedViewsQuery.data?.views?.length ?? 0) > 0
      ? (trackedViewsQuery.data?.views ?? [])
      : (sharedContentQuery.data?.items ?? []).map((item) => ({
          linkId: item.id,
          token: item.token,
          path: item.url,
          assetId: item.assetId,
          assetTitle: item.title,
          assetKind: item.kind,
          pageCount: item.pageCount,
          viewCount: item.viewCount,
          totalDwellMs: item.totalDwellMs,
          lastViewedAt: item.lastViewedAt,
          pageDwellMs: item.pageDwell,
        }));
  const rawLeadEvents = rawEventsQuery.data?.events ?? [];
  const assets = assetsQuery.data?.assets ?? [];
  const templates = templatesQuery.data?.templates ?? [];
  const stages = (stagesQuery.data?.stages?.length ? stagesQuery.data.stages : DEFAULT_STAGES);
  const allGroups = allGroupsQuery.data?.groups ?? [];
  const assignedGroups = contactGroupsQuery.data?.groups ?? [];
  const assignedGroupIds = new Set(assignedGroups.map((g) => g.id));
  const crmV2Ready = !draftsQuery.isError && !timelineQuery.isError;
  const effectiveGreetingName =
    savedGreetingNameOverride !== undefined ? savedGreetingNameOverride : (c.displayName ?? null);
  const greetingMergeName = effectiveGreetingName?.trim() || display;
  const livePreview = renderClientMerge(composerBody, greetingMergeName, c.email, c.phone || c.phoneE164);
  const quickLivePreview = renderClientMerge(quickBody, greetingMergeName, c.email, c.phone || c.phoneE164);
  const qualifierSessions = qualifierSessionsQuery.data?.sessions ?? [];
  const activeQualifierSession =
    qualifierSessions.find((sess) => sess.status === "active") ?? qualifierSessions[0] ?? null;
  const showUncontactedBanner = c.isLead !== false && !contactedLocally && isLeadUncontacted(c);
  // The workspace next step is a dated task, separate from the lead reminder.
  const nextTask = q.data?.tasks?.filter(task => task.status !== "done" && task.due)
    .sort((a, b) => a.due!.localeCompare(b.due!))[0];
  const effectiveFollowUpAt = followUpMutation.isPending ? followUpMutation.variables : c.followUpAt;
  const customTime = followUpDraft && parseFollowUp(followUpDraft.day, followUpDraft.time);
  const effectiveStage = localLeadStatus ?? c.leadStatus ?? c.leadState ?? "";
  const effectiveNotes = savedNotesOverride !== null ? savedNotesOverride : (c.notes ?? "");
  const presets = followUpPresets();
  const heroSubtitle = [c.phone || c.phoneE164, c.email].filter(Boolean).join(" · ");

  const onRefresh = () => {
    q.refetch();
    place.refetch();
    draftsQuery.refetch();
    consentsQuery.refetch();
    trackedViewsQuery.refetch();
    sharedContentQuery.refetch();
    rawEventsQuery.refetch();
    timelineQuery.refetch();
    stagesQuery.refetch();
    contactGroupsQuery.refetch();
    qualifierSessionsQuery.refetch();
  };

  const handleTopWhatsApp = () => {
    const url = buildWhatsAppUrl(
      c.whatsappId || c.phoneE164 || c.phone,
      `Hi ${display}, following up on your inquiry.`,
    );
    if (!url) {
      Alert.alert("No phone number", "Save a phone number on this contact to open WhatsApp.");
      return;
    }
    setContactedLocally(true);
    openUrl(url, "WhatsApp");
  };

  const handleTopCall = () => {
    if (!tel) {
      Alert.alert("No phone number", "Save a phone number on this contact to place a call.");
      return;
    }
    setContactedLocally(true);
    openUrl(tel, "the phone app");
  };

  const handleTopSms = () => {
    const url = buildSmsUrl(
      c.phoneE164 || c.phone,
      `Hi ${display}, following up on your inquiry.`,
    );
    if (!url) {
      Alert.alert("No phone number", "Save a phone number on this contact to send an SMS.");
      return;
    }
    setContactedLocally(true);
    openUrl(url, "Messages");
  };

  const openQuickPicker = (initialTab: "templates" | "content" = "templates") => {
    if (!c.phone && !c.phoneE164 && !c.whatsappId && c.email) setQuickChannel("email");
    setQuickTab(initialTab);
    setQuickModalOpen(true);
  };

  const allTiles: {
    key: string;
    label: string;
    icon: IconName;
    bg: string;
    fg: string;
    onPress: () => void;
    testID: string;
  }[] = [
    {
      key: "whatsapp",
      label: "WhatsApp",
      icon: "message-circle",
      bg: colors.okSoft,
      fg: colors.ok,
      onPress: handleTopWhatsApp,
      testID: "action-pill-whatsapp",
    },
    {
      key: "call",
      label: "Call",
      icon: "smartphone",
      bg: colors.brandSoft,
      fg: colors.brand,
      onPress: handleTopCall,
      testID: "action-pill-call",
    },
    {
      key: "sms",
      label: "SMS",
      icon: "message-square",
      bg: colors.surface,
      fg: colors.fg,
      onPress: handleTopSms,
      testID: "action-pill-sms",
    },
    {
      key: "email",
      label: "Email",
      icon: "mail",
      bg: colors.brandSoft,
      fg: colors.brand,
      onPress: () => router.push({ pathname: "/compose", params: { to: c.email! } }),
      testID: "action-pill-email",
    },
    {
      key: "share",
      label: "Share",
      icon: "send",
      bg: colors.surface,
      fg: colors.brand,
      onPress: () => openQuickPicker("templates"),
      testID: "contact-quick-response",
    },
  ];
  const actionTiles = allTiles.filter(tile => {
    if (tile.key === "whatsapp") return !!(c.whatsappId || c.phoneE164 || c.phone);
    if (tile.key === "call" || tile.key === "sms") return !!tel;
    if (tile.key === "email") return !!c.email && !tel;
    return true;
  });

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={{ paddingBottom: insets.bottom + space.xxl }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={onRefresh} />}
      keyboardShouldPersistTaps="handled"
      testID="contact-detail"
    >
      {header}

      {/* Uncontacted Banner (auto-clears after outreach) */}
      {showUncontactedBanner ? (
        <View style={{ marginHorizontal: space.lg, marginTop: space.sm }} testID="contact-uncontacted-banner">
          <Banner
            tone="warn"
            icon="zap"
            text={`Uncontacted lead via ${humanLeadSource(c.leadSource ?? c.source)}. Send a quick response to start the conversation.`}
          />
        </View>
      ) : null}

      {/* Centered Calm Native Contact Hero */}
      <View style={[s.hero, { paddingTop: showUncontactedBanner ? space.md : space.lg }]}>
        <Avatar name={display} size={56} />
        <Text style={s.heroName} accessibilityRole="header" testID="contact-name">
          {display}
        </Text>
        {heroSubtitle ? (
          <Text style={s.heroSub} numberOfLines={1}>
            {heroSubtitle}
          </Text>
        ) : null}
        {c.isLead !== false && (c.leadState || c.leadStatus || c.leadSource) ? (
          <View style={s.heroPills}>
            {c.leadState || c.leadStatus ? (
              <Badge
                label={humanLeadState(effectiveStage || c.leadState)}
                tone={leadStateTone(effectiveStage || c.leadState)}
              />
            ) : null}
            {c.leadSource ? (
              <Badge label={humanLeadSource(c.leadSource)} tone="neutral" />
            ) : null}
          </View>
        ) : null}
      </View>

      {/* 4 Uniform Circular iOS-Style Action Tiles */}
      <View style={s.actionGrid} testID="contact-action-bar">
        {actionTiles.map((tile) => (
          <Pressable
            key={tile.key}
            onPress={tile.onPress}
            accessibilityRole="button"
            accessibilityLabel={tile.label}
            testID={tile.testID}
            style={({ pressed }) => [s.actionTileCol, pressed && { opacity: 0.72 }]}
          >
            <View style={[s.actionCircle, { backgroundColor: tile.bg }]}>
              <Icon name={tile.icon} size={20} color={tile.fg} />
            </View>
            <Text style={s.actionTileLabel} numberOfLines={1}>
              {tile.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {nextTask?.due && <InsetGroup header="Next step">
        {nextTask?.due && <GroupRow icon="check-square" tile="blue" label={nextTask.title}
          sub={`Next task · ${dayLabel(nextTask.due)}`} testID="contact-next-task"
          onPress={() => router.push({ pathname: "/task/[id]", params: { id: nextTask.id } })} />}
      </InsetGroup>}

      {/* Grouped Lead Controls: Follow-Up, Stage, Groups, Quick Send Template */}
      {c.isLead !== false && <InsetGroup header="Lead Status">
        <View style={s.insetBlock} testID="contact-follow-up-bar">
          <View style={s.blockHeaderRow}>
            <Text style={s.rowHeading}>Follow-Up</Text>
            <Text style={[font.tiny, { color: effectiveFollowUpAt ? colors.brand : colors.subtle, fontWeight: "600" }]}>
              {formatFollowUpLabel(effectiveFollowUpAt)}
            </Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            <Chip label="Custom" selected={!!followUpDraft} onPress={() => {
              if (followUpMutation.isPending) return;
              const previous = effectiveFollowUpAt && new Date(effectiveFollowUpAt);
              const start = previous && previous.getTime() > Date.now() ? previous : new Date(Date.now() + 3600000);
              setFollowUpDraft(followUpDraft ? null : followUpFields(start));
            }} />
            {presets.map((preset) => (
              <Chip
                key={preset.id}
                label={preset.label}
                selected={!!preset.iso && preset.iso === effectiveFollowUpAt}
                onPress={() => {
                  if (!followUpMutation.isPending) followUpMutation.mutate(followUpPresets().find(p => p.id === preset.id)!.iso);
                }}
              />
            ))}
          </ScrollView>
          {followUpDraft && (
            <View style={{ gap: space.sm, marginTop: space.sm }}>
              <View style={{ flexDirection: "row", gap: space.sm }}>
                <View style={{ flex: 1.45, gap: 4 }}>
                  <Text style={font.tiny}>Date (DD/MM/YYYY)</Text>
                  <TextInput accessibilityLabel="Follow-up date" style={s.singleLineInput} value={followUpDraft.day}
                    keyboardType="number-pad" selectTextOnFocus maxLength={10} editable={!followUpMutation.isPending}
                    onChangeText={day => setFollowUpDraft({ ...followUpDraft, day })} />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={font.tiny}>Time (24h)</Text>
                  <TextInput accessibilityLabel="Follow-up time" style={s.singleLineInput} value={followUpDraft.time}
                    keyboardType="number-pad" selectTextOnFocus maxLength={5} editable={!followUpMutation.isPending}
                    onChangeText={time => setFollowUpDraft({ ...followUpDraft, time })} />
                </View>
              </View>
              <Text accessibilityLiveRegion="polite" style={[font.tiny, { color: customTime ? colors.muted : colors.bad }]}>
                {customTime ? formatFollowUpLabel(customTime) + " · local time" : "Enter a future date and time, for example 1430 for 2:30 pm."}
              </Text>
              <View style={{ flexDirection: "row", gap: space.sm }}>
                <Button label="Cancel" variant="secondary" disabled={followUpMutation.isPending} onPress={() => setFollowUpDraft(null)} />
                <Button label="Set follow-up" loading={followUpMutation.isPending} disabled={!customTime} style={{ flex: 1 }}
                  onPress={() => {
                    const iso = parseFollowUp(followUpDraft.day, followUpDraft.time);
                    if (iso) followUpMutation.mutate(iso);
                    else setFollowUpDraft({ ...followUpDraft });
                  }} />
              </View>
            </View>
          )}
        </View>

        <View style={s.insetBlock} testID="contact-stage-picker">
          <View style={s.blockHeaderRow}>
            <Text style={s.rowHeading}>Stage</Text>
            {effectiveStage ? (
              <Text style={[font.tiny, { color: colors.muted }]}>
                {humanLeadState(effectiveStage)}
              </Text>
            ) : null}
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {stages.map((st) => {
              const selected =
                effectiveStage.toLowerCase() === st.key.toLowerCase() ||
                effectiveStage.toLowerCase() === st.label.toLowerCase();
              return (
                <Chip
                  key={st.id || st.key}
                  label={st.label}
                  selected={selected}
                  onPress={() => stageMutation.mutate(st.key)}
                />
              );
            })}
          </ScrollView>
        </View>

        {allGroups.length > 0 || assignedGroups.length > 0 ? (
          <View style={s.insetBlock} testID="contact-groups-picker">
            <Text style={s.rowHeading}>Groups</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {(allGroups.length > 0 ? allGroups : assignedGroups).map((grp) => {
                const isAssigned = assignedGroupIds.has(grp.id);
                return (
                  <Chip
                    key={grp.id}
                    label={grp.name}
                    selected={isAssigned}
                    onPress={() => toggleGroupMutation.mutate({ groupId: grp.id, assigned: isAssigned })}
                  />
                );
              })}
            </View>
          </View>
        ) : null}

        <GroupRow
          icon="sparkle"
          tile="blue"
          label="Quick Send Template"
          sub="Merged replies and tracked files"
          onPress={() => openQuickPicker("templates")}
          testID="contact-quick-send-template"
        />
      </InsetGroup>}

      {signedIn && contactId ? <ContactDocs key={contactId} contactId={contactId} /> : null}

      {/* Core Contact Info (Preserves all existing rows and testIDs) */}
      <InsetGroup header="Contact Info">
        {editingGreetingName ? (
          <View style={s.insetBlock} testID="contact-greeting-name-editor">
            <Text style={s.rowHeading}>Greeting name</Text>
            <Text style={font.tiny}>Used for @clientName in templates</Text>
            <TextInput
              value={greetingNameDraft}
              onChangeText={setGreetingNameDraft}
              placeholder="e.g. Alex"
              placeholderTextColor={colors.subtle}
              style={s.singleLineInput}
              testID="contact-greeting-name-input"
            />
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <Button
                label="Save"
                icon="check"
                loading={saveGreetingNameMutation.isPending}
                onPress={() => saveGreetingNameMutation.mutate(greetingNameDraft.trim() || null)}
                style={{ flex: 1 }}
                testID="contact-greeting-name-save"
              />
              <Button
                label="Cancel"
                variant="secondary"
                onPress={() => setEditingGreetingName(false)}
                testID="contact-greeting-name-cancel"
              />
            </View>
          </View>
        ) : (
          <GroupRow
            icon="user"
            tile="purple"
            label="Greeting name"
            sub={effectiveGreetingName?.trim() || "Used for @clientName in templates"}
            onPress={() => {
              setGreetingNameDraft(effectiveGreetingName ?? "");
              setEditingGreetingName(true);
            }}
            hint="Edit preferred greeting name"
            testID="contact-greeting-name"
          />
        )}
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

      {/* Editable Notes */}
      <InsetGroup header="Notes">
        {editingNotes ? (
          <View style={s.insetBlock}>
            <TextInput
              value={notesDraft}
              onChangeText={setNotesDraft}
              multiline
              placeholder="Write notes about this lead..."
              placeholderTextColor={colors.subtle}
              style={s.multilineInput}
              testID="contact-notes-input"
            />
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <Button
                label="Save Notes"
                icon="check"
                loading={saveNotesMutation.isPending}
                onPress={() => saveNotesMutation.mutate(notesDraft)}
                style={{ flex: 1 }}
                testID="contact-notes-save"
              />
              <Button
                label="Cancel"
                variant="secondary"
                onPress={() => setEditingNotes(false)}
                testID="contact-notes-cancel"
              />
            </View>
          </View>
        ) : (
          <Pressable
            onPress={() => {
              setNotesDraft(effectiveNotes);
              setEditingNotes(true);
            }}
            accessibilityRole="button"
            accessibilityLabel="Edit notes"
            style={s.notesView}
            testID="contact-notes-edit-trigger"
          >
            {effectiveNotes ? (
              <Text style={{ color: colors.fg, fontSize: 15.5, lineHeight: 22 }} selectable testID="contact-notes">
                {effectiveNotes}
              </Text>
            ) : (
              <Text style={font.small}>Tap to add notes about this lead.</Text>
            )}
            <Text style={[font.tiny, { color: colors.brand, fontWeight: "600" }]}>
              {effectiveNotes ? "Edit note" : "Add note"}
            </Text>
          </Pressable>
        )}
      </InsetGroup>

      {/* Shared Content & Dwell Tracking */}
      {trackedViews.length > 0 || assets.length > 0 ? (
        <InsetGroup header="Shared Content" testID="contact-tracked-views">
          {assets.length > 0 ? (
            <View style={s.insetBlock}>
              <Text style={[font.tiny, { fontWeight: "600" }]}>Insert tracked link</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {assets.slice(0, 8).map((asset) => (
                  <Pressable
                    key={asset.id}
                    disabled={shareAssetMutation.isPending}
                    onPress={() => shareAssetMutation.mutate(asset.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`Share ${asset.title}`}
                    testID={`share-asset-${asset.id}`}
                    style={({ pressed }) => [
                      s.shareChip,
                      pressed && { backgroundColor: colors.hover },
                      shareAssetMutation.isPending && { opacity: 0.55 },
                    ]}
                  >
                    <Icon name="link" size={14} color={colors.brand} />
                    <Text style={s.shareChipText} numberOfLines={1}>
                      {asset.title}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}

          {trackedViews.map((v) => {
            const pageEntries = Object.entries(v.pageDwellMs ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
            const maxPageMs = pageEntries.reduce((max, [, ms]) => Math.max(max, ms), 1);
            return (
              <View key={v.linkId} style={s.insetBlock} testID={`tracked-view-${v.linkId}`}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[font.body, { fontSize: 15.5, fontWeight: "600" }]} numberOfLines={1}>
                      {v.assetTitle}
                    </Text>
                    <Text style={[font.tiny, s.tabular]}>
                      {v.viewCount} {v.viewCount === 1 ? "view" : "views"} · {formatDwellSec(v.totalDwellMs)}
                      {v.lastViewedAt ? ` · ${timeAgo(v.lastViewedAt)}` : ""}
                    </Text>
                  </View>
                  <Badge label={v.assetKind.toUpperCase()} tone={v.viewCount > 0 ? "ok" : "neutral"} icon="eye" />
                </View>
                {pageEntries.length > 0 ? (
                  <View style={{ gap: 6, marginTop: 4 }}>
                    {pageEntries.map(([pageNum, ms]) => {
                      const pct = Math.max(8, Math.round((ms / maxPageMs) * 100));
                      return (
                        <View key={pageNum} style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                          <Text style={[font.tiny, s.tabular, { width: 44 }]}>Page {pageNum}</Text>
                          <View style={s.dwellTrack}>
                            <View style={[s.dwellFill, { width: `${pct}%` }]} />
                          </View>
                          <Text style={[font.tiny, s.tabular, { width: 44, textAlign: "right" }]}>
                            {formatDwellSec(ms)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            );
          })}
        </InsetGroup>
      ) : null}

      {/* AI SDR Co-Pilot */}
      {pendingDrafts.length > 0 || crmV2Ready ? (
        <InsetGroup header="AI Co-Pilot" testID="contact-ai-copilot">
          {crmV2Ready && pendingDrafts.length === 0 ? (
            <GroupRow
              icon="sparkle"
              tile="purple"
              label="Generate follow-up draft"
              sub="Draft a reply tailored to this lead"
              onPress={() => generateDraftMutation.mutate(c.phone ? "whatsapp" : "email")}
              testID="ai-draft-generate"
            />
          ) : null}
          {pendingDrafts.map((draft) => {
            const edited = draftEdits[draft.id] ?? draft.body;
            const slots = parseSlots(draft);
            return (
              <View key={draft.id} style={s.insetBlock} testID={`ai-draft-${draft.id}`}>
                <View style={s.blockHeaderRow}>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Badge label={draft.channel.toUpperCase()} tone="brand" icon="sparkle" />
                    <Badge label={draft.source === "ai" ? "AI Draft" : "Suggested"} tone="neutral" />
                  </View>
                  <Text style={[font.tiny, s.tabular]}>{timeAgo(draft.createdAt)}</Text>
                </View>
                <TextInput
                  value={edited}
                  onChangeText={(val) => setDraftEdits((prev) => ({ ...prev, [draft.id]: val }))}
                  multiline
                  accessibilityLabel="AI draft message"
                  style={s.multilineInput}
                />
                {slots.length > 0 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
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
              </View>
            );
          })}
        </InsetGroup>
      ) : null}

      {/* Quick Log Activity & Omnichannel Outreach */}
      <InsetGroup header="Log & Outreach">
        {activeQualifierSession ? (
          <View style={s.insetBlock} testID="contact-ai-qualifier">
            <View style={s.blockHeaderRow}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={s.rowHeading}>AI Qualifier</Text>
                <Badge
                  label={`${activeQualifierSession.intentScore}/100 ${activeQualifierSession.intentTier}`}
                  tone={
                    activeQualifierSession.intentTier === "hot"
                      ? "ok"
                      : activeQualifierSession.intentTier === "warm"
                        ? "warn"
                        : "neutral"
                  }
                />
              </View>
              <Badge
                label={activeQualifierSession.status.replace(/_/g, " ")}
                tone={
                  activeQualifierSession.status === "active"
                    ? "brand"
                    : activeQualifierSession.status === "handed_over"
                      ? "ok"
                      : "neutral"
                }
              />
            </View>
            <Text style={[font.tiny, s.tabular]}>
              Turns {activeQualifierSession.turnsUsed}/{activeQualifierSession.maxTurns}
              {activeQualifierSession.answers?.extracted?.budget
                ? ` · Budget: ${activeQualifierSession.answers.extracted.budget}`
                : ""}
              {activeQualifierSession.answers?.extracted?.timeline
                ? ` · Timeline: ${activeQualifierSession.answers.extracted.timeline}`
                : ""}
            </Text>
            {activeQualifierSession.handoverReason ? (
              <Text style={font.small}>{activeQualifierSession.handoverReason}</Text>
            ) : null}
            {activeQualifierSession.status === "active" ? (
              <Button
                label="Take Over"
                icon="check"
                variant="primary"
                loading={handoverQualifierMutation.isPending}
                onPress={() => handoverQualifierMutation.mutate(activeQualifierSession.id)}
                testID="contact-ai-qualifier-handover"
              />
            ) : null}
          </View>
        ) : null}

        <View style={s.insetBlock} testID="contact-quick-log-activity">
          <Text style={s.rowHeading}>Quick Log Activity</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {ACTIVITY_KINDS.map((k) => (
              <Chip
                key={k.id}
                label={k.label}
                selected={activityKind === k.id}
                onPress={() => setActivityKind(k.id)}
              />
            ))}
          </ScrollView>
          <View style={{ flexDirection: "row", gap: space.sm, alignItems: "center" }}>
            <TextInput
              value={activitySummary}
              onChangeText={setActivitySummary}
              placeholder={`Log a ${activityKind} summary...`}
              placeholderTextColor={colors.subtle}
              style={s.singleLineInput}
              testID="activity-log-input"
            />
            <Button
              label="Log"
              icon="check"
              variant="secondary"
              disabled={!activitySummary.trim()}
              loading={logActivityMutation.isPending}
              onPress={() => logActivityMutation.mutate()}
              testID="activity-log-submit"
            />
          </View>
        </View>

        <View style={s.insetBlock} testID="contact-outreach-composer">
          <Text style={s.rowHeading}>Direct Message</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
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

          <View style={s.blockHeaderRow}>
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
                style={({ pressed }) => [
                  s.consentBtn,
                  { backgroundColor: pressed ? colors.hover : colors.brandSoft },
                  grantConsentMutation.isPending && { opacity: 0.6 },
                ]}
              >
                <Text style={{ color: colors.brand, fontSize: 12.5, fontWeight: "600" }}>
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
              style={s.singleLineInput}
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
                style={s.multilineInput}
                testID="outreach-body"
              />
              <View style={s.previewWell} testID="outreach-preview">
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
        </View>

        {/* Post-Call Quick-Log */}
        <View style={s.insetBlock}>
          <Text style={s.rowHeading}>Post-Call Outcome</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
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
              style={s.singleLineInput}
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
      </InsetGroup>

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

      {/* Collapsible Raw Lead Payload & Attribution (Collapsed by Default) */}
      {rawLeadEvents.length > 0 ? (
        <InsetGroup testID="contact-raw-lead-info">
          <Pressable
            onPress={() => setRawInfoExpanded((prev) => !prev)}
            accessibilityRole="button"
            accessibilityLabel="Toggle raw lead payload"
            testID="contact-raw-lead-toggle"
            style={({ pressed }) => [s.rawToggleRow, pressed && { backgroundColor: colors.hover }]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Icon name="info" size={17} color={colors.muted} />
              <Text style={s.rowHeading}>Raw Lead Info</Text>
              <Text style={[font.tiny, s.tabular]}>({rawLeadEvents.length})</Text>
            </View>
            <Icon name={rawInfoExpanded ? "chevron-up" : "chevron-down"} size={17} color={colors.subtle} />
          </Pressable>
          {rawInfoExpanded ? (
            <View style={s.rawBody}>
              {rawLeadEvents.slice(0, 3).map((ev, idx) => {
                const flatEntries = Object.entries(ev.payload ?? {})
                  .filter(([, val]) => val !== null && val !== undefined && typeof val !== "object")
                  .slice(0, 10);
                return (
                  <View
                    key={ev.id}
                    style={[
                      { gap: 4, paddingVertical: space.sm },
                      idx < Math.min(rawLeadEvents.length, 3) - 1 && {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.line,
                      },
                    ]}
                  >
                    <View style={s.blockHeaderRow}>
                      <Badge label={humanLeadSource(ev.source)} tone="neutral" />
                      <Text style={[font.tiny, s.tabular]}>{timeAgo(ev.receivedAt)}</Text>
                    </View>
                    {ev.sourceRef ? <Text style={font.tiny}>Ref: {ev.sourceRef}</Text> : null}
                    {flatEntries.map(([k, val]) => (
                      <Text key={k} style={font.small} selectable>
                        {k}: {String(val)}
                      </Text>
                    ))}
                  </View>
                );
              })}
            </View>
          ) : null}
        </InsetGroup>
      ) : null}

      {/* Chronological Activity Timeline */}
      {mergedTimeline.length > 0 ? (
        <InsetGroup header="Timeline" testID="contact-canonical-timeline">
          <View style={s.timelineWrap}>
            {mergedTimeline.slice(0, 25).map((ev, idx, arr) => {
              const tint = timelineTintFor(ev.kind);
              const isLast = idx === arr.length - 1;
              return (
                <View key={ev.id} style={s.timelineRow}>
                  <View style={s.timelineRail}>
                    <View style={[s.timelineNode, { backgroundColor: tint.bg }]}>
                      <Icon name={timelineIconFor(ev.kind)} size={14} color={tint.fg} />
                    </View>
                    {!isLast ? <View style={s.timelineLine} /> : null}
                  </View>
                  <View style={[s.timelineBody, !isLast && s.timelineBodyBorder]}>
                    <View style={s.blockHeaderRow}>
                      <Text style={[font.body, { fontSize: 15, fontWeight: "600", flex: 1 }]} numberOfLines={1}>
                        {ev.title}
                      </Text>
                      <Text style={[font.tiny, s.tabular]}>{timeAgo(ev.occurredAt)}</Text>
                    </View>
                    {ev.summary ? (
                      <Text style={font.small} numberOfLines={3}>
                        {ev.summary}
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        </InsetGroup>
      ) : null}

      {/* Quick Response Modal (Template & Tracked Content Picker) */}
      <Modal
        visible={quickModalOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setQuickModalOpen(false)}
      >
        <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top || space.lg }} testID="quick-response-modal">
          <View style={s.modalHeader}>
            <View>
              <Text style={font.heading}>Quick Response</Text>
              <Text style={font.tiny}>Auto-merged for {display}</Text>
            </View>
            <Pressable
              onPress={() => setQuickModalOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="Close Quick Response"
              style={s.modalClose}
              testID="quick-response-close"
            >
              <Icon name="x" size={22} color={colors.fg} />
            </Pressable>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
          >
            <View style={{ flexDirection: "row", gap: space.xs }}>
              <Chip
                label="Message Templates"
                selected={quickTab === "templates"}
                count={templates.length}
                onPress={() => setQuickTab("templates")}
              />
              <Chip
                label="Tracked Content"
                selected={quickTab === "content"}
                count={assets.length}
                onPress={() => setQuickTab("content")}
              />
            </View>

            {quickTab === "templates" ? (
              templates.length === 0 ? (
                <Text style={font.small}>No saved templates yet. Edit the message below to send right away.</Text>
              ) : (
                <View style={s.modalGroup}>
                  {templates.map((tpl, idx) => (
                    <View key={tpl.id}>
                      <Pressable
                        onPress={() => {
                          setQuickBody(tpl.body);
                          if (tpl.subject) setQuickSubject(tpl.subject);
                          if (tpl.channel === "email") setQuickChannel("email");
                          else if (tpl.channel === "sms") setQuickChannel("sms");
                          else setQuickChannel("whatsapp_link");
                        }}
                        style={({ pressed }) => [s.modalRow, pressed && { backgroundColor: colors.hover }]}
                        testID={`qr-template-${tpl.id}`}
                      >
                        <Text style={[font.body, { fontSize: 15.5, fontWeight: "600" }]}>{tpl.title}</Text>
                        <Text style={font.small} numberOfLines={2}>
                          {renderClientMerge(tpl.body, display, c.email, c.phone || c.phoneE164)}
                        </Text>
                      </Pressable>
                      {idx < templates.length - 1 ? <View style={s.hairlineSep} /> : null}
                    </View>
                  ))}
                </View>
              )
            ) : assets.length === 0 ? (
              <Text style={font.small}>No tracked files or pages yet.</Text>
            ) : (
              <View style={s.modalGroup}>
                {assets.map((asset, idx) => {
                  const active = quickAssetId === asset.id;
                  return (
                    <View key={asset.id}>
                      <Pressable
                        onPress={() => {
                          setQuickAssetId(active ? null : asset.id);
                          if (!active) {
                            setQuickBody(`Hi @clientName, sharing "${asset.title}" for your review.`);
                          }
                        }}
                        style={({ pressed }) => [
                          s.modalRowHorizontal,
                          active && { backgroundColor: colors.brandSoft },
                          pressed && !active && { backgroundColor: colors.hover },
                        ]}
                        testID={`qr-asset-${asset.id}`}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={[font.body, { fontSize: 15.5, fontWeight: "600" }]}>{asset.title}</Text>
                          <Text style={[font.tiny, s.tabular]}>
                            {asset.kind === "pdf"
                              ? asset.pageCount
                                ? `PDF · ${asset.pageCount} pages`
                                : "Tracked PDF"
                              : asset.kind === "page"
                                ? "Tracked Page"
                                : "Tracked Link"}
                          </Text>
                        </View>
                        <Badge label={active ? "Attached" : "Attach"} tone={active ? "brand" : "neutral"} />
                      </Pressable>
                      {idx < assets.length - 1 ? <View style={s.hairlineSep} /> : null}
                    </View>
                  );
                })}
              </View>
            )}

            <View style={{ gap: 6 }}>
              <Text style={{ color: colors.muted, fontSize: 13.5, fontWeight: "600" }}>Send via</Text>
              <View style={{ flexDirection: "row", gap: space.xs }}>
                {QUICK_RESPONSE_CHANNELS.map((ch) => (
                  <Chip
                    key={ch.id}
                    label={ch.label}
                    selected={quickChannel === ch.id}
                    onPress={() => setQuickChannel(ch.id)}
                  />
                ))}
              </View>
            </View>

            <TextInput
              value={quickBody}
              onChangeText={setQuickBody}
              multiline
              placeholder="Write your quick response with @clientName..."
              placeholderTextColor={colors.subtle}
              style={s.multilineInput}
              testID="quick-response-body"
            />

            <View style={s.previewWell}>
              <Text style={[font.tiny, { fontWeight: "600" }]}>Live @clientName preview</Text>
              <Text style={font.small} testID="quick-response-preview">{quickLivePreview}</Text>
            </View>

            <Button
              label={
                quickChannel === "whatsapp_link"
                  ? "Send via WhatsApp"
                  : quickChannel === "sms"
                    ? "Send via SMS"
                    : "Send via Email"
              }
              icon="send"
              loading={quickResponseSendMutation.isPending}
              onPress={() => quickResponseSendMutation.mutate(c)}
              testID="quick-response-send"
            />
          </ScrollView>
        </View>
      </Modal>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  hero: {
    alignItems: "center",
    paddingHorizontal: space.lg,
    gap: 6,
  },
  heroName: {
    fontSize: 21,
    fontWeight: "700",
    color: colors.fg,
    letterSpacing: -0.3,
    textAlign: "center",
    marginTop: 2,
  },
  heroSub: {
    ...font.small,
    color: colors.subtle,
    textAlign: "center",
  },
  heroPills: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 6,
    marginTop: 2,
  },
  actionGrid: {
    flexDirection: "row",
    marginHorizontal: space.lg,
    marginTop: space.md,
    gap: space.sm,
  },
  actionTileCol: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: TOUCH + 20,
    gap: 6,
  },
  actionCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  actionTileLabel: {
    fontSize: 12,
    fontWeight: "500",
    color: colors.muted,
    textAlign: "center",
  },
  insetBlock: {
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.sm,
  },
  blockHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  rowHeading: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.fg,
  },
  notesView: {
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.xs,
  },
  singleLineInput: {
    flex: 1,
    minHeight: TOUCH,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.bg,
    color: colors.fg,
    paddingHorizontal: space.md,
    fontSize: 14.5,
  },
  multilineInput: {
    minHeight: 80,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.bg,
    color: colors.fg,
    padding: space.sm,
    fontSize: 14.5,
    textAlignVertical: "top",
  },
  previewWell: {
    backgroundColor: colors.elevated,
    borderRadius: radius.md,
    padding: space.sm,
    gap: 2,
  },
  consentBtn: {
    minHeight: 32,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    justifyContent: "center",
    alignItems: "center",
  },
  shareChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.lineStrong,
  },
  shareChipText: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.fg,
    maxWidth: 180,
  },
  dwellTrack: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.elevated,
    overflow: "hidden",
  },
  dwellFill: {
    height: "100%",
    backgroundColor: colors.brand,
    borderRadius: 3,
  },
  rawToggleRow: {
    minHeight: 50,
    paddingHorizontal: space.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  rawBody: {
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  timelineWrap: {
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  timelineRow: {
    flexDirection: "row",
    gap: space.md,
  },
  timelineRail: {
    width: 28,
    alignItems: "center",
    paddingTop: 10,
  },
  timelineNode: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  timelineLine: {
    width: StyleSheet.hairlineWidth,
    flex: 1,
    backgroundColor: colors.lineStrong,
    marginTop: 4,
  },
  timelineBody: {
    flex: 1,
    paddingVertical: 10,
    gap: 3,
  },
  timelineBodyBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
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
  modalGroup: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: "hidden",
  },
  modalRow: {
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    gap: 3,
  },
  modalRowHorizontal: {
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  hairlineSep: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginLeft: space.md,
  },
  tabular: { fontVariant: ["tabular-nums"] },
});

function ContactDocs({ contactId }: { contactId: string }) {
  const { transport } = useSession();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(5);
  const docs = useQuery({
    queryKey: ["contact-docs", contactId],
    enabled: open,
    queryFn: () => transport.request<{ docs: { id: string; title: string }[] }>("GET",
      `/docs?linkedType=contact&linkedId=${encodeURIComponent(contactId)}`),
  });
  return <InsetGroup>
    <GroupRow icon="file-text" tile="blue" label="Linked Docs" value={open ? "Hide" : "Show"}
      testID="toggle-contact-docs" onPress={() => setOpen(!open)} />
    {open && (docs.isPending ? <GroupRow label="Loading Docs…" /> : docs.isError
      ? <GroupRow label="Couldn’t load Docs" value="Retry" onPress={() => void docs.refetch()} />
      : !docs.data.docs.length ? <GroupRow label="No linked Docs yet" /> : <>
        {docs.data.docs.slice(0, limit).map(d => <GroupRow key={d.id} label={d.title || "Untitled"}
          testID={"linked-doc-" + d.id} onPress={() => router.push({ pathname: "/doc/[id]", params: { id: d.id } })} />)}
        {docs.data.docs.length > limit && <GroupRow label="Show more Docs" onPress={() => setLimit(n => n + 10)} />}
      </>)}
  </InsetGroup>;
}
