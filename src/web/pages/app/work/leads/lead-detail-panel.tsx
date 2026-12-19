import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { useTeam } from "@/web/lib/queries";
import { useRemoveCrmRecord } from "../crm-remove";
import { showError } from "@/web/lib/show-error";
import { fullDate, initials, timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import { Avatar, Badge, EmptyState, Skeleton } from "@/web/components/ui/misc";
import { Popover } from "@/web/components/ui/popover";
import { DetailShell } from "@/web/components/ui/studio-primitives";
import { AuroraAiAvatar } from "@/web/components/ui/kinetic-primitives";
import {
  IconActivity,
  IconCalendarClock,
  IconCheck,
  IconClose,
  IconCopy,
  IconEdit,
  IconExternalLink,
  IconEye,
  IconFilePdf,
  IconMail,
  IconMessageCircle,
  IconMore,
  IconPhone,
  IconPlus,
  IconRepeat,
  IconSend,
  IconShieldCheck,
  IconSmartphone,
  IconSparkle,
  IconStickyNote,
  IconTrash,
  IconUser,
  IconWhatsapp,
  IconZap,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import type { ConsentRecordRow, OutreachContact } from "./outreach-composer";
import {
  followUpPresets,
  formatDwellDuration,
  formatFollowUpLabel,
  formatLeadPhone,
  humanLeadSource,
  humanLeadStage,
  humanLeadState,
  humanTimelineKind,
  humanizeTimelineText,
} from "./lead-format";
import { QuickSendSheet, type QuickSendChannel, type QuickSendTab } from "./quick-send-sheet";

export interface GroupItem {
  id: string;
  name: string;
  color: string;
}

export interface LeadRecord extends OutreachContact {
  displayName?: string | null;
  title?: string | null;
  source?: string;
  leadSourceRef?: string | null;
  ownerUserId?: string | null;
  assignedAt?: string | null;
  firstResponseAt?: string | null;
  followUpAt?: string | null;
  lastViewedContentAt?: string | null;
  lastContactAt?: string | null;
  messageCount?: number;
  groups?: GroupItem[];
  createdAt?: string;
  updatedAt?: string;
}

interface LeadStage {
  id: string;
  key: string;
  label: string;
  color: string;
  position: number;
  isDefault: boolean;
}

interface CustomFieldDef {
  id: string;
  entityType: "contact" | "deal";
  key: string;
  label: string;
  fieldType: "text" | "number" | "date" | "select" | "boolean";
  options: string[];
  position: number;
}

interface CustomFieldValueRow {
  fieldId: string;
  entityId: string;
  key: string;
  label: string;
  fieldType: "text" | "number" | "date" | "select" | "boolean";
  value: unknown;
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

interface TrackedViewSummary {
  linkId: string;
  token: string;
  path?: string;
  assetId: string;
  assetTitle: string;
  assetKind: "pdf" | "page" | "link";
  pageCount: number | null;
  viewCount: number;
  totalDwellMs: number;
  lastViewedAt: string | null;
  createdAt?: string;
  pageDwellMs?: Record<string, number>;
  pageDwell?: Record<string, number>;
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

interface TimelineEventRow {
  id: string;
  kind: string;
  title: string;
  summary: string;
  metadata: Record<string, unknown>;
  actorId: string | null;
  occurredAt: string;
}

interface ContactAssignmentInfo {
  contactId: string;
  ownerUserId: string | null;
  owner: { id: string; name: string; email: string; image: string | null } | null;
  assignedAt: string | null;
  ruleName: string | null;
  skippedOffDuty: string[];
  assignment: {
    id: string;
    ruleId: string | null;
    ruleName: string | null;
    assigneeUserId: string;
    reason: string;
    escalatedFromUserId: string | null;
    skippedOffDuty: string[];
    assignedAt: string;
  } | null;
}

interface SequenceOption {
  id: string;
  name: string;
  description: string;
  status: "active" | "paused" | "archived";
}

interface QualifierSessionRow {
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
    questions?: string[];
    answers?: Record<string, string>;
    extracted?: {
      budget?: string;
      timeline?: string;
      wantsHuman?: boolean;
    };
  };
  handoverReason: string | null;
  handedOverAt: string | null;
  assignedToUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface QualifierMessageRow {
  id: string;
  sessionId: string;
  role: "assistant" | "lead" | "system";
  content: string;
  createdAt: string;
}

const EDITABLE_MANUAL_TIMELINE_KINDS = new Set([
  "activity_note",
  "activity_call",
  "activity_meeting",
  "activity_sms",
  "activity_email",
  "activity_whatsapp",
  "call.logged",
  "note",
  "call",
  "meeting",
  "sms",
  "email",
  "whatsapp",
]);

type DetailTab = "timeline" | "details" | "views";
type QuickActivityKind = "note" | "call" | "whatsapp" | "meeting";

export interface LeadDetailPanelProps {
  contact: LeadRecord;
  onClose?: () => void;
  onUpdated?: () => void;
  onRemoved?: () => void;
  className?: string;
}

function parseSuggestedSlots(draft: AiDraftRow): string[] {
  if (Array.isArray(draft.suggestedSlots)) return draft.suggestedSlots;
  if (!draft.suggestedSlotsJson) return [];
  try {
    const parsed: unknown = JSON.parse(draft.suggestedSlotsJson);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

const FOLLOW_UP_HOURS = [
  { hour: 8, label: "08:00 AM" },
  { hour: 9, label: "09:00 AM" },
  { hour: 14, label: "02:00 PM" },
  { hour: 17, label: "05:00 PM" },
] as const;

export function LeadDetailPanel({
  contact,
  onClose,
  onUpdated,
  onRemoved,
  className,
}: LeadDetailPanelProps) {
  const qc = useQueryClient();
  const teamQuery = useTeam();

  const [activeTab, setActiveTab] = useState<DetailTab>("timeline");

  // Quick Send SlideOverDrawer state
  const [quickSendOpen, setQuickSendOpen] = useState(false);
  const [quickSendTab, setQuickSendTab] = useState<QuickSendTab>("messages");
  const [quickSendChannel, setQuickSendChannel] = useState<QuickSendChannel>("whatsapp");

  // Follow-up picker state
  const [followUpHour, setFollowUpHour] = useState(9);
  const [customFollowUpDate, setCustomFollowUpDate] = useState("");
  const [rawEventsExpanded, setRawEventsExpanded] = useState(false);

  // Enroll sequence dialog state
  const [enrollDialogOpen, setEnrollDialogOpen] = useState(false);

  // Quick log activity state
  const [quickLogKind, setQuickLogKind] = useState<QuickActivityKind>("note");
  const [quickLogSummary, setQuickLogSummary] = useState("");

  // Preferred greeting name (displayName) inline edit state
  const [editingGreetingName, setEditingGreetingName] = useState(false);
  const [greetingNameDraft, setGreetingNameDraft] = useState(contact.displayName ?? "");
  const [savedGreetingName, setSavedGreetingName] = useState<string | null | undefined>(undefined);

  // Inline manual timeline event edit state
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [editingEventSummary, setEditingEventSummary] = useState("");

  // Live AI Qualifier panel state
  const [qualifierExpanded, setQualifierExpanded] = useState(true);
  const [qualifierReplyInput, setQualifierReplyInput] = useState("");

  // Stage / Groups / Custom fields / AI drafts state
  const [selectedStage, setSelectedStage] = useState(contact.leadStatus || "new");
  const [newGroupName, setNewGroupName] = useState("");
  const [showNewFieldForm, setShowNewFieldForm] = useState(false);
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldType, setNewFieldType] = useState<"text" | "number" | "date" | "select" | "boolean">("text");
  const [newFieldOptions, setNewFieldOptions] = useState("");
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, string>>({});
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedStage(contact.leadStatus || "new");
    setFieldDrafts({});
    setDraftEdits({});
    setEditingDraftId(null);
    setEnrollDialogOpen(false);
    setQuickLogSummary("");
    setEditingGreetingName(false);
    setGreetingNameDraft(contact.displayName ?? "");
    setSavedGreetingName(undefined);
    setEditingEventId(null);
    setEditingEventSummary("");
    setQualifierReplyInput("");
  }, [contact.id, contact.leadStatus, contact.displayName]);

  const stagesQuery = useQuery({
    queryKey: ["crm-lead-stages"],
    queryFn: async () => (await api.get<{ stages: LeadStage[] }>("/crm/leads/stages")).stages,
    staleTime: 60_000,
  });

  const allGroupsQuery = useQuery({
    queryKey: ["crm-groups"],
    queryFn: async () => (await api.get<{ groups: GroupItem[] }>("/crm/leads/groups")).groups,
    staleTime: 30_000,
  });

  const contactGroupsQuery = useQuery({
    queryKey: ["crm-contact-groups", contact.id],
    queryFn: async () =>
      (
        await api.get<{ groups: GroupItem[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups`,
        )
      ).groups,
  });

  const customFieldDefsQuery = useQuery({
    queryKey: ["crm-custom-fields", "contact"],
    queryFn: async () =>
      (await api.get<{ fields: CustomFieldDef[] }>("/crm/leads/custom-fields?entityType=contact"))
        .fields,
    staleTime: 30_000,
  });

  const customFieldValuesQuery = useQuery({
    queryKey: ["crm-contact-custom-fields", contact.id],
    queryFn: async () =>
      (
        await api.get<{ values: CustomFieldValueRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/custom-fields`,
        )
      ).values,
  });

  const aiDraftsQuery = useQuery({
    queryKey: ["crm-ai-drafts", contact.id],
    queryFn: async () => {
      const res = await api.get<{ drafts?: AiDraftRow[]; items?: AiDraftRow[] }>(
        `/crm/engage/ai-drafts?contactId=${encodeURIComponent(contact.id)}`,
      );
      const list = res.drafts ?? res.items ?? [];
      return list.filter((d) => d.contactId === contact.id && d.status === "pending");
    },
  });

  const trackedViewsQuery = useQuery({
    queryKey: ["crm-contact-tracked-views", contact.id],
    queryFn: async () => {
      const res = await api.get<{ views?: TrackedViewSummary[]; items?: TrackedViewSummary[] }>(
        `/crm/engage/contacts/${encodeURIComponent(contact.id)}/tracked-views`,
      );
      return res.views ?? res.items ?? [];
    },
  });

  const sharedContentQuery = useQuery({
    queryKey: ["crm-contact-shared-content", contact.id],
    queryFn: async () =>
      (
        await api.get<{ items: SharedContentRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/shared-content`,
        )
      ).items,
  });

  const rawEventsQuery = useQuery({
    queryKey: ["crm-contact-raw-events", contact.id],
    queryFn: async () =>
      (
        await api.get<{ events: RawLeadEventRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/raw-events`,
        )
      ).events,
  });

  const consentsQuery = useQuery({
    queryKey: ["crm-contact-consents", contact.id],
    queryFn: async () =>
      (
        await api.get<{ consents: ConsentRecordRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/consents`,
        )
      ).consents,
  });

  const timelineQuery = useQuery({
    queryKey: ["crm-contact-timeline", contact.id],
    queryFn: async () =>
      (
        await api.get<{ events: TimelineEventRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/timeline?limit=50`,
        )
      ).events,
  });

  const assignmentQuery = useQuery({
    queryKey: ["crm-contact-assignment", contact.id],
    queryFn: () =>
      api.get<ContactAssignmentInfo>(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/assignment`,
      ),
  });

  const sequencesQuery = useQuery({
    queryKey: ["crm-engage-sequences"],
    queryFn: async () =>
      (await api.get<{ sequences: SequenceOption[] }>("/crm/engage/sequences")).sequences,
    staleTime: 60_000,
  });

  const qualifierSessionsQuery = useQuery({
    queryKey: ["crm-qualifier-sessions", contact.id],
    queryFn: async () =>
      (
        await api.get<{ sessions: QualifierSessionRow[] }>(
          `/crm/engage/qualifier/sessions?contactId=${encodeURIComponent(contact.id)}`,
        )
      ).sessions,
  });

  const qualifierSessions = useMemo(
    () => qualifierSessionsQuery.data ?? [],
    [qualifierSessionsQuery.data],
  );
  const latestQualifierSession = useMemo(
    () => qualifierSessions.find((s) => s.status === "active") ?? qualifierSessions[0] ?? null,
    [qualifierSessions],
  );

  const qualifierDetailQuery = useQuery({
    queryKey: ["crm-qualifier-session-detail", latestQualifierSession?.id],
    queryFn: () =>
      api.get<{ session: QualifierSessionRow; messages: QualifierMessageRow[] }>(
        `/crm/engage/qualifier/sessions/${encodeURIComponent(latestQualifierSession!.id)}`,
      ),
    enabled: Boolean(latestQualifierSession?.id),
  });

  const invalidateContact = () => {
    void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
    void qc.invalidateQueries({ queryKey: ["crm-leads"] });
    void qc.invalidateQueries({ queryKey: ["crm-leads-stats-by-source"] });
    void qc.invalidateQueries({ queryKey: ["contacts"] });
    onUpdated?.();
  };

  const stageMutation = useMutation({
    mutationFn: (leadStatus: string) =>
      api.put(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/status`, { leadStatus }),
    onSuccess: (_data, leadStatus) => {
      setSelectedStage(leadStatus);
      toast.success("Lead stage updated.");
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const followUpMutation = useMutation({
    mutationFn: (followUpAt: string | null) =>
      api.put(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/follow-up`, { followUpAt }),
    onSuccess: (_data, followUpAt) => {
      setCustomFollowUpDate("");
      toast.success(followUpAt ? "Follow-up scheduled." : "Follow-up cleared.");
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const quickLogMutation = useMutation({
    mutationFn: (vars: { kind: QuickActivityKind | "email"; summary: string }) =>
      api.post(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/activity`, {
        kind: vars.kind,
        summary: vars.summary,
      }),
    onSuccess: () => {
      setQuickLogSummary("");
      toast.success("Activity logged.");
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const saveGreetingNameMutation = useMutation({
    mutationFn: (nextDisplayName: string | null) =>
      api.patch<{ contact: { displayName?: string | null } }>(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}`,
        { displayName: nextDisplayName },
      ),
    onSuccess: (_res, nextDisplayName) => {
      setSavedGreetingName(nextDisplayName);
      setEditingGreetingName(false);
      toast.success("Greeting name saved.");
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const editTimelineEventMutation = useMutation({
    mutationFn: ({ eventId, summary }: { eventId: string; summary: string }) =>
      api.patch(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/timeline/${encodeURIComponent(eventId)}`,
        { summary },
      ),
    onSuccess: () => {
      setEditingEventId(null);
      setEditingEventSummary("");
      toast.success("Activity updated.");
      void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const startQualifierMutation = useMutation({
    mutationFn: () => {
      const hasPhoneContact = Boolean(contact.phoneE164 || contact.phone || contact.whatsappId);
      return api.post<{ session: QualifierSessionRow; messages: QualifierMessageRow[] }>(
        "/crm/engage/qualifier/sessions",
        {
          contactId: contact.id,
          channel: hasPhoneContact ? "whatsapp" : "email",
        },
      );
    },
    onSuccess: (res) => {
      setActiveTab("timeline");
      setQualifierExpanded(true);
      toast.success("AI Qualifier session started.");
      void qc.invalidateQueries({ queryKey: ["crm-qualifier-sessions", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-qualifier-session-detail", res.session.id] });
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const replyQualifierMutation = useMutation({
    mutationFn: ({ sessionId, message }: { sessionId: string; message: string }) =>
      api.post<{
        session: QualifierSessionRow;
        messages: QualifierMessageRow[];
        latestReply: string;
        autoHandedOver: boolean;
      }>(`/crm/engage/qualifier/sessions/${encodeURIComponent(sessionId)}/reply`, { message }),
    onSuccess: (res, vars) => {
      setQualifierReplyInput("");
      if (res.autoHandedOver) {
        toast.success("High intent detected. Session handed over to team.");
      }
      void qc.invalidateQueries({ queryKey: ["crm-qualifier-sessions", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-qualifier-session-detail", vars.sessionId] });
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const handoverQualifierMutation = useMutation({
    mutationFn: (sessionId: string) =>
      api.post<{ session: QualifierSessionRow; messages: QualifierMessageRow[] }>(
        `/crm/engage/qualifier/sessions/${encodeURIComponent(sessionId)}/handover`,
        { reason: "Manual takeover from Lead Cockpit" },
      ),
    onSuccess: (_res, sessionId) => {
      toast.success("AI Qualifier handed over. You now own this conversation.");
      void qc.invalidateQueries({ queryKey: ["crm-qualifier-sessions", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-qualifier-session-detail", sessionId] });
      void qc.invalidateQueries({ queryKey: ["crm-contact-assignment", contact.id] });
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const reassignMutation = useMutation({
    mutationFn: (ownerUserId: string) =>
      api.post(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/assign`, {
        ownerUserId,
        reason: "Manual reassign from Lead Cockpit",
      }),
    onSuccess: () => {
      toast.success("Lead owner updated.");
      void qc.invalidateQueries({ queryKey: ["crm-contact-assignment", contact.id] });
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const handoffPhoneMutation = useMutation({
    mutationFn: () =>
      api.post<{ ok: true; sent: number; url: string }>(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/handoff-phone`,
        {},
      ),
    onSuccess: (res) => {
      toast.success(
        res.sent > 0
          ? `Sent push link to ${res.sent} registered device${res.sent === 1 ? "" : "s"}.`
          : "Phone handoff link ready. Enable mobile push notifications to receive 1-tap phone opens.",
      );
    },
    onError: (err) => showError(err as Error),
  });

  const enrollSequenceMutation = useMutation({
    mutationFn: (sequenceId: string) =>
      api.post(`/crm/engage/sequences/${encodeURIComponent(sequenceId)}/enroll`, {
        contactId: contact.id,
      }),
    onSuccess: () => {
      setEnrollDialogOpen(false);
      toast.success("Lead enrolled in sequence.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const assignGroupMutation = useMutation({
    mutationFn: (groupId: string) =>
      api.post(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups/${encodeURIComponent(groupId)}`,
        {},
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crm-contact-groups", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
    },
    onError: (err) => showError(err as Error),
  });

  const removeGroupMutation = useMutation({
    mutationFn: (groupId: string) =>
      api.del(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups/${encodeURIComponent(groupId)}`,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crm-contact-groups", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
    },
    onError: (err) => showError(err as Error),
  });

  const createGroupMutation = useMutation({
    mutationFn: async (name: string) => {
      const created = await api.post<{ group: GroupItem }>("/crm/leads/groups", { name });
      await api.post(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups/${encodeURIComponent(created.group.id)}`,
        {},
      );
      return created.group;
    },
    onSuccess: () => {
      setNewGroupName("");
      toast.success("Group created and assigned.");
      void qc.invalidateQueries({ queryKey: ["crm-groups"] });
      void qc.invalidateQueries({ queryKey: ["crm-contact-groups", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
    },
    onError: (err) => showError(err as Error),
  });

  const saveFieldValueMutation = useMutation({
    mutationFn: ({ fieldId, value }: { fieldId: string; value: unknown }) =>
      api.put(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/custom-fields/${encodeURIComponent(fieldId)}`,
        { value },
      ),
    onSuccess: () => {
      toast.success("Custom field saved.");
      void qc.invalidateQueries({ queryKey: ["crm-contact-custom-fields", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const createCustomFieldMutation = useMutation({
    mutationFn: () => {
      const key = newFieldLabel
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      const options =
        newFieldType === "select"
          ? newFieldOptions
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
      return api.post<{ field: CustomFieldDef }>("/crm/leads/custom-fields", {
        entityType: "contact",
        key: key || `field_${Date.now()}`,
        label: newFieldLabel.trim(),
        fieldType: newFieldType,
        ...(options && options.length > 0 ? { options } : {}),
      });
    },
    onSuccess: () => {
      setNewFieldLabel("");
      setNewFieldOptions("");
      setShowNewFieldForm(false);
      toast.success("Custom field created.");
      void qc.invalidateQueries({ queryKey: ["crm-custom-fields", "contact"] });
    },
    onError: (err) => showError(err as Error),
  });

  const generateDraftMutation = useMutation({
    mutationFn: () => {
      const hasPhone = Boolean(contact.phoneE164 || contact.phone || contact.whatsappId);
      return api.post<{ draft: AiDraftRow }>("/crm/engage/ai-drafts/generate", {
        contactId: contact.id,
        channel: hasPhone ? "whatsapp" : "email",
      });
    },
    onSuccess: () => {
      toast.success("AI draft generated and ready for your review.");
      void qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const approveDraftMutation = useMutation({
    mutationFn: ({ draftId, editedBody }: { draftId: string; editedBody?: string }) =>
      api.post<{ ok: true; outboundId?: string; handoffUrl?: string | null }>(
        `/crm/engage/ai-drafts/${encodeURIComponent(draftId)}/approve`,
        editedBody ? { editedBody } : {},
      ),
    onSuccess: (res) => {
      if (res.handoffUrl && typeof window !== "undefined") {
        window.open(res.handoffUrl, "_blank", "noopener,noreferrer");
      }
      toast.success("AI draft approved and sent.");
      setEditingDraftId(null);
      void qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contact.id] });
      invalidateContact();
    },
    onError: (err) => showError(err as Error),
  });

  const dismissDraftMutation = useMutation({
    mutationFn: (draftId: string) =>
      api.post<{ ok: true }>(`/crm/engage/ai-drafts/${encodeURIComponent(draftId)}/dismiss`, {}),
    onSuccess: () => {
      toast.success("AI draft dismissed.");
      setEditingDraftId(null);
      void qc.invalidateQueries({ queryKey: ["crm-ai-drafts", contact.id] });
    },
    onError: (err) => showError(err as Error),
  });

  const valueByFieldId = useMemo(() => {
    const map = new Map<string, unknown>();
    for (const row of customFieldValuesQuery.data ?? []) {
      map.set(row.fieldId, row.value);
    }
    return map;
  }, [customFieldValuesQuery.data]);

  const assignedGroups = useMemo(
    () => contactGroupsQuery.data ?? contact.groups ?? [],
    [contactGroupsQuery.data, contact.groups],
  );
  const assignedGroupIds = useMemo(
    () => new Set(assignedGroups.map((g) => g.id)),
    [assignedGroups],
  );
  const unassignedGroups = useMemo(
    () => (allGroupsQuery.data ?? []).filter((g) => !assignedGroupIds.has(g.id)),
    [allGroupsQuery.data, assignedGroupIds],
  );

  const displayName =
    contact.name?.trim() || contact.phoneE164 || contact.phone || contact.email || "Unnamed lead";
  const effectiveGreetingName =
    savedGreetingName !== undefined ? savedGreetingName : (contact.displayName ?? null);
  const activeQualifierSession = qualifierDetailQuery.data?.session ?? latestQualifierSession;
  const qualifierMessages = qualifierDetailQuery.data?.messages ?? [];
  const stages = stagesQuery.data ?? [];
  const pendingDrafts = aiDraftsQuery.data ?? [];
  const trackedViews = useMemo<TrackedViewSummary[]>(() => {
    const primary = trackedViewsQuery.data ?? [];
    if (primary.length > 0) return primary;
    return (sharedContentQuery.data ?? []).map((item) => ({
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
      createdAt: item.createdAt,
      pageDwellMs: item.pageDwell,
      pageDwell: item.pageDwell,
    }));
  }, [trackedViewsQuery.data, sharedContentQuery.data]);
  const rawLeadEvents = useMemo(() => rawEventsQuery.data ?? [], [rawEventsQuery.data]);
  const consents = Array.isArray(consentsQuery.data) ? consentsQuery.data : [];
  const timelineEvents = useMemo(() => timelineQuery.data ?? [], [timelineQuery.data]);
  const assignment = assignmentQuery.data;
  const activeSequences = useMemo(
    () => (sequencesQuery.data ?? []).filter((s) => s.status !== "archived"),
    [sequencesQuery.data],
  );
  const humanMembers = useMemo(
    () => (teamQuery.data?.members ?? []).filter((m) => m.kind === "human"),
    [teamQuery.data?.members],
  );
  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of humanMembers) map.set(m.userId, m.name || m.email || m.userId);
    return map;
  }, [humanMembers]);

  const removal = useRemoveCrmRecord("lead", contact.id, displayName, onRemoved ?? onClose);
  const stateInfo = humanLeadState(contact.leadState, contact.firstResponseAt, selectedStage);
  const sourceLabel = humanLeadSource(contact.leadSource || contact.source);
  const followUpSummary = formatFollowUpLabel(contact.followUpAt);
  const phoneDisplay = contact.phoneE164 || contact.phone || "";
  const hasPhone = Boolean(phoneDisplay || contact.whatsappId);
  const hasEmail = Boolean(contact.email);
  const presets = followUpPresets(new Date(), followUpHour);

  const openQuickSend = (tab: QuickSendTab, chan?: QuickSendChannel) => {
    setQuickSendTab(tab);
    setQuickSendChannel(chan ?? (hasPhone ? "whatsapp" : "email"));
    setQuickSendOpen(true);
  };

  const copyContactField = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied.`);
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  };

  const defaultIntroSequence = useMemo(
    () =>
      activeSequences.find((s) => s.name.toLowerCase().includes("default intro")) ??
      activeSequences[0] ??
      null,
    [activeSequences],
  );

  const headerNode = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Avatar label={initials(displayName)} className="mt-0.5 h-10 w-10 text-xs" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="truncate text-[16px] font-semibold tracking-tight text-fg">
              {displayName}
            </h2>
            <span className="text-xs font-medium text-brand-hover" data-testid={stateInfo.isUncontacted ? "uncontacted-action-bar" : "lead-contacted-status"}>
              {stateInfo.label}
            </span>
            {!stateInfo.isUncontacted && stateInfo.label === "Contacted" && !contact.firstResponseAt && (
              <span className="text-xs text-subtle">No outreach recorded</span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            {phoneDisplay && (
              <button
                type="button"
                onClick={() => void copyContactField(phoneDisplay, "Phone number")}
                className="inline-flex items-center gap-1 transition-colors hover:text-fg"
                title="Copy phone number"
              >
                <IconPhone className="h-3 w-3 shrink-0" />
                <span>{formatLeadPhone(phoneDisplay)}</span>
                <IconCopy className="h-3 w-3 opacity-50" />
              </button>
            )}
            {contact.email && (
              <button
                type="button"
                onClick={() => void copyContactField(contact.email!, "Email address")}
                className="inline-flex items-center gap-1 transition-colors hover:text-fg"
                title="Copy email address"
              >
                <IconMail className="h-3 w-3 shrink-0" />
                <span className="truncate">{contact.email}</span>
                <IconCopy className="h-3 w-3 opacity-50" />
              </button>
            )}
            <span className="text-subtle">
              {sourceLabel}
              {contact.createdAt ? ` · ${timeAgo(contact.createdAt)}` : ""}
            </span>
          </div>
        </div>
      </div>

      {/* Inline Stage + Owner controls (no separate Assignment Box!) */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Select
          aria-label="Lead stage"
          value={selectedStage}
          disabled={stageMutation.isPending}
          onChange={(e) => stageMutation.mutate(e.target.value)}
          className="h-8 !w-auto min-w-[120px] py-0 text-xs"
          data-testid="lead-stage-select"
        >
          {stages.length > 0 ? (
            stages.map((s) => (
              <option key={s.id} value={s.key}>
                {s.label}
              </option>
            ))
          ) : (
            <>
              <option value="new">New</option>
              <option value="contacted">Contacted</option>
              <option value="qualified">Qualified</option>
              <option value="proposal">Proposal</option>
              <option value="won">Won</option>
              <option value="lost">Lost</option>
            </>
          )}
        </Select>

        {humanMembers.length > 0 && (
          <Select
            aria-label="Lead owner"
            value={assignment?.ownerUserId ?? ""}
            disabled={reassignMutation.isPending}
            onChange={(e) => {
              if (e.target.value) reassignMutation.mutate(e.target.value);
            }}
            className="h-8 !w-auto min-w-[136px] py-0 text-xs"
            data-testid="lead-reassign-select"
          >
            <option value="">Unassigned</option>
            {humanMembers.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name || m.email}
              </option>
            ))}
          </Select>
        )}

        {onClose && (
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close lead details">
            <IconClose className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );

  const followUpTrigger = (
    <Popover
      label="Schedule follow-up"
      align="start"
      testId="follow-up-card-trigger"
      button={() => (
        <span
          className={cn(
            "inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors hover:bg-hover",
            followUpSummary?.overdue
              ? "border-bad/35 bg-bad-soft/40 text-bad"
              : followUpSummary?.today
                ? "border-warn/35 bg-warn-soft/40 text-warn"
                : "border-line-strong bg-surface text-fg",
          )}
        >
          <IconCalendarClock className="h-3.5 w-3.5 shrink-0" />
          <span>{followUpSummary ? `Follow-Up: ${followUpSummary.text}` : "Set Follow-Up"}</span>
        </span>
      )}
    >
      <div className="max-h-[70dvh] space-y-3 overflow-y-auto" data-testid="follow-up-popover">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-fg">Schedule follow-up</span>
          <Select
            aria-label="Follow-up time"
            value={String(followUpHour)}
            onChange={(e) => setFollowUpHour(Number(e.target.value))}
            className="min-h-11 !w-28 py-0 text-sm"
          >
            {FOLLOW_UP_HOURS.map((h) => (
              <option key={h.hour} value={h.hour}>
                {h.label}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={followUpMutation.isPending}
              onClick={() => {
                const fresh = followUpPresets(new Date(), followUpHour).find(option => option.id === p.id);
                if (fresh) followUpMutation.mutate(fresh.iso);
              }}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-hover"
            >
              <span className="font-medium text-fg">{p.label}</span>
              <span className="text-[11px] text-subtle">{p.sublabel}</span>
            </button>
          ))}
        </div>

        <div className="border-t border-line pt-2.5">
          <div className="flex items-center gap-1.5">
            <Input
              type="datetime-local"
              aria-label="Custom follow-up date"
              value={customFollowUpDate}
              onChange={(e) => setCustomFollowUpDate(e.target.value)}
              className="min-h-11 min-w-0 flex-1 text-sm"
            />
            <Button
              size="sm"
              variant="secondary"
              className="min-h-11 min-w-11 px-2.5 text-sm"
              disabled={!customFollowUpDate || followUpMutation.isPending}
              onClick={() => {
                const parsed = new Date(customFollowUpDate);
                if (!(parsed.getTime() > Date.now())) {
                  toast.error("Choose a future follow-up date and time.");
                  return;
                }
                followUpMutation.mutate(parsed.toISOString());
              }}
            >
              Set
            </Button>
          </div>
          {contact.followUpAt && (
            <button
              type="button"
              disabled={followUpMutation.isPending}
              onClick={() => followUpMutation.mutate(null)}
              className="mt-2 min-h-11 w-full rounded-lg px-2 py-1.5 text-center text-sm font-medium text-bad transition-colors hover:bg-bad-soft"
            >
              Clear follow-up
            </button>
          )}
        </div>
      </div>
    </Popover>
  );

  const bannerNode =
    pendingDrafts.length > 0 ? (
      <div className="space-y-2.5" data-testid="ai-copilot-approval-section">
        {pendingDrafts.map((draft) => {
          const slots = parseSuggestedSlots(draft);
          const editedText = draftEdits[draft.id] ?? draft.body;
          const isEditing = editingDraftId === draft.id;
          return (
            <div
              key={draft.id}
              className="rounded-xl bg-brand-soft/35 px-4 py-3"
              data-testid={`ai-draft-card-${draft.id}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-fg">
                  <AuroraAiAvatar size="sm" />
                  <span>AI Co-Pilot Draft</span>
                  <span className="font-normal text-muted">
                    · {draft.channel === "whatsapp" ? "WhatsApp" : draft.channel === "sms" ? "SMS" : draft.channel === "email" ? "Email" : draft.channel}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="primary"
                    loading={approveDraftMutation.isPending}
                    onClick={() =>
                      approveDraftMutation.mutate({
                        draftId: draft.id,
                        editedBody: editedText !== draft.body ? editedText : undefined,
                      })
                    }
                    data-testid={`ai-draft-approve-${draft.id}`}
                  >
                    <IconCheck className="h-3.5 w-3.5" />
                    Approve & Send
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setEditingDraftId(isEditing ? null : draft.id)}
                  >
                    <IconEdit className="h-3.5 w-3.5" />
                    {isEditing ? "Preview" : "Edit"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={dismissDraftMutation.isPending || approveDraftMutation.isPending}
                    onClick={() => dismissDraftMutation.mutate(draft.id)}
                    data-testid={`ai-draft-dismiss-${draft.id}`}
                  >
                    Dismiss
                  </Button>
                </div>
              </div>

              {draft.subject && (
                <p className="mt-1.5 text-xs font-medium text-fg">Subject: {draft.subject}</p>
              )}

              {isEditing ? (
                <div className="mt-2">
                  <Textarea
                    aria-label="Edit AI draft message before approving"
                    rows={3}
                    value={editedText}
                    onChange={(e) =>
                      setDraftEdits((prev) => ({ ...prev, [draft.id]: e.target.value }))
                    }
                    className="bg-surface text-[13px]"
                  />
                </div>
              ) : (
                <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-fg/90">
                  {editedText}
                </p>
              )}

              {slots.length > 0 && (
                <p className="mt-1.5 text-xs text-muted">
                  Suggested times: {slots.join(" · ")}
                </p>
              )}
            </div>
          );
        })}
      </div>
    ) : undefined;

  const tabsNode = (
    <div className="-mb-px flex items-center gap-6" role="tablist" data-tab-style="underline" aria-label="Lead detail sections">
      {(
        [
          { id: "timeline", label: "Activity", count: timelineEvents.length },
          { id: "details", label: "Details", count: null },
          { id: "views", label: "Content", count: trackedViews.length },
        ] as const
      ).map((item) => {
        const active = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setActiveTab(item.id)}
            className={cn(
              "inline-flex items-center gap-1.5 border-b-2 py-2.5 text-[13px] transition-colors",
              active
                ? "border-brand font-medium text-fg"
                : "border-transparent text-muted hover:text-fg",
            )}
            data-testid={`lead-detail-tab-${item.id}`}
          >
            <span>{item.label}</span>
            {item.count !== null && item.count > 0 && (
              <span className="text-[11.5px] tabular-nums text-subtle">{item.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className={cn("min-w-0", className)}>
      {removal.dialogs}
      <DetailShell
        testId="lead-detail-panel"
        header={headerNode}
        primaryAction={
          <Button
            size="sm"
            variant="primary"
            onClick={() => openQuickSend("messages")}
            data-testid="lead-quick-response-btn"
          >
            <IconZap className="h-3.5 w-3.5" />
            Quick Send
          </Button>
        }
        secondaryActions={[
          <Button
            key="call"
            size="sm"
            variant="secondary"
            disabled={!hasPhone}
            onClick={() => {
              if (phoneDisplay && typeof window !== "undefined") {
                window.location.href = `tel:${phoneDisplay}`;
              }
            }}
          >
            <IconPhone className="h-3.5 w-3.5" />
            Call
          </Button>,
          followUpTrigger,
        ]}
        overflowMenu={
          <Menu
            label="More lead actions"
            align="end"
            trigger={
              <Button
                size="sm"
                variant="secondary"
                aria-label="More lead actions"
                className="px-2"
                data-testid="lead-more-actions-btn"
              >
                <IconMore className="h-4 w-4" />
              </Button>
            }
          >
            <MenuItem
              icon={<IconWhatsapp className="text-ok" />}
              disabled={!hasPhone}
              onSelect={() => openQuickSend("messages", "whatsapp")}
            >
              WhatsApp
            </MenuItem>
            <MenuItem
              icon={<IconMessageCircle />}
              disabled={!hasPhone}
              onSelect={() => openQuickSend("messages", "sms")}
            >
              SMS
            </MenuItem>
            <MenuItem
              icon={<IconMail />}
              disabled={!hasEmail}
              onSelect={() => openQuickSend("messages", "email")}
            >
              Email
            </MenuItem>
            <MenuItem
              icon={<IconFilePdf className="text-brand-hover" />}
              onSelect={() => openQuickSend("files")}
              data-testid="lead-share-file-btn"
            >
              Share File
            </MenuItem>
            <MenuItem
              icon={<IconCheck />}
              onSelect={() => stageMutation.mutate("contacted")}
              data-testid="mark-contacted-btn"
            >
              Mark Contacted
            </MenuItem>
            <MenuItem
              icon={<IconRepeat />}
              onSelect={() => setEnrollDialogOpen(true)}
              data-testid="enroll-sequence-trigger"
            >
              Enroll in Sequence
            </MenuItem>
            {pendingDrafts.length === 0 && (
              <MenuItem
                icon={<IconSparkle className="text-brand-hover" />}
                onSelect={() => generateDraftMutation.mutate()}
                data-testid="generate-ai-draft-btn"
              >
                Generate AI Draft
              </MenuItem>
            )}
            <MenuItem
              icon={<IconMessageCircle className="text-brand-hover" />}
              disabled={startQualifierMutation.isPending}
              onSelect={() => startQualifierMutation.mutate()}
              data-testid="start-ai-qualifier-btn"
            >
              Start AI Qualifier
            </MenuItem>
            <MenuItem
              icon={<IconSmartphone />}
              onSelect={() => handoffPhoneMutation.mutate()}
              data-testid="lead-view-on-phone-btn"
            >
              View on Phone
            </MenuItem>
            <MenuItem danger icon={<IconTrash />} disabled={removal.pending} onSelect={() => void removal.remove()}>Delete lead</MenuItem>
          </Menu>
        }
        banner={bannerNode}
        tabs={tabsNode}
      >
        {/* Tab 1: Activity (Inline quick logger + live AI Qualifier + vertical hairline timeline) */}
        {activeTab === "timeline" && (
          <div className="space-y-5" data-testid="lead-canonical-timeline">
            {activeQualifierSession && (
              <section
                className="space-y-3 rounded-xl bg-fill/45 p-3.5"
                data-testid="lead-ai-qualifier-panel"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setQualifierExpanded((v) => !v)}
                    className="flex min-w-0 flex-wrap items-center gap-2 text-left"
                    data-testid="toggle-ai-qualifier-btn"
                  >
                    <AuroraAiAvatar size="sm" />
                    <span className="text-xs font-semibold text-fg">AI Qualifier</span>
                    <Badge
                      tone={
                        activeQualifierSession.intentTier === "hot"
                          ? "ok"
                          : activeQualifierSession.intentTier === "warm"
                            ? "warn"
                            : "neutral"
                      }
                    >
                      {activeQualifierSession.intentScore}/100 {activeQualifierSession.intentTier}
                    </Badge>
                    <span className="text-[11.5px] tabular-nums text-subtle">
                      Turns {activeQualifierSession.turnsUsed}/{activeQualifierSession.maxTurns}
                    </span>
                    <Badge
                      tone={
                        activeQualifierSession.status === "active"
                          ? "brand"
                          : activeQualifierSession.status === "handed_over"
                            ? "ok"
                            : "neutral"
                      }
                    >
                      {activeQualifierSession.status.replace(/_/g, " ")}
                    </Badge>
                  </button>
                  <div className="flex items-center gap-2">
                    {activeQualifierSession.status === "active" && (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={handoverQualifierMutation.isPending}
                        onClick={() =>
                          handoverQualifierMutation.mutate(activeQualifierSession.id)
                        }
                        data-testid="ai-qualifier-handover-btn"
                      >
                        Take Over (Handover)
                      </Button>
                    )}
                    <button
                      type="button"
                      onClick={() => setQualifierExpanded((v) => !v)}
                      className="text-xs font-medium text-muted hover:text-fg"
                    >
                      {qualifierExpanded ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>

                {qualifierExpanded && (
                  <div className="space-y-3 border-t border-line pt-3">
                    {(activeQualifierSession.answers?.extracted?.budget ||
                      activeQualifierSession.answers?.extracted?.timeline) && (
                      <div className="flex flex-wrap gap-3 text-[11.5px] text-muted">
                        {activeQualifierSession.answers.extracted.budget && (
                          <span>
                            Budget:{" "}
                            <strong className="font-medium text-fg">
                              {activeQualifierSession.answers.extracted.budget}
                            </strong>
                          </span>
                        )}
                        {activeQualifierSession.answers.extracted.timeline && (
                          <span>
                            Timeline:{" "}
                            <strong className="font-medium text-fg">
                              {activeQualifierSession.answers.extracted.timeline}
                            </strong>
                          </span>
                        )}
                      </div>
                    )}

                    {qualifierDetailQuery.isPending ? (
                      <Skeleton className="h-16" />
                    ) : qualifierMessages.length > 0 ? (
                      <div
                        className="max-h-56 space-y-2 overflow-y-auto pr-1"
                        data-testid="ai-qualifier-messages"
                      >
                        {qualifierMessages.map((msg) => {
                          if (msg.role === "system") {
                            return (
                              <p
                                key={msg.id}
                                className="py-1 text-center text-[11.5px] text-subtle"
                              >
                                {msg.content}
                              </p>
                            );
                          }
                          const isLead = msg.role === "lead";
                          return (
                            <div
                              key={msg.id}
                              className={cn(
                                "flex flex-col",
                                isLead ? "items-end" : "items-start",
                              )}
                            >
                              <div
                                className={cn(
                                  "max-w-[85%] rounded-xl px-3 py-2 text-xs leading-relaxed",
                                  isLead
                                    ? "bg-brand-soft/60 text-fg"
                                    : "bg-surface text-fg shadow-card",
                                )}
                              >
                                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                                  {msg.content}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}

                    {activeQualifierSession.status === "active" ? (
                      <form
                        className="flex items-center gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (qualifierReplyInput.trim()) {
                            replyQualifierMutation.mutate({
                              sessionId: activeQualifierSession.id,
                              message: qualifierReplyInput.trim(),
                            });
                          }
                        }}
                      >
                        <Input
                          aria-label="Simulate lead reply"
                          placeholder="Simulate or record lead reply..."
                          value={qualifierReplyInput}
                          onChange={(e) => setQualifierReplyInput(e.target.value)}
                          className="h-8 bg-surface text-xs"
                          data-testid="ai-qualifier-reply-input"
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          type="submit"
                          disabled={!qualifierReplyInput.trim()}
                          loading={replyQualifierMutation.isPending}
                          data-testid="ai-qualifier-reply-submit"
                        >
                          <IconSend className="h-3.5 w-3.5" />
                          Reply
                        </Button>
                      </form>
                    ) : activeQualifierSession.handoverReason ? (
                      <p className="text-[11.5px] text-muted">
                        Handover note: {activeQualifierSession.handoverReason}
                      </p>
                    ) : null}
                  </div>
                )}
              </section>
            )}

            <form
              className="space-y-2.5 rounded-xl bg-fill/45 p-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (quickLogSummary.trim()) {
                  quickLogMutation.mutate({
                    kind: quickLogKind,
                    summary: quickLogSummary.trim(),
                  });
                }
              }}
              data-testid="quick-log-activity-form"
            >
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "note", label: "Note", icon: IconStickyNote },
                    { id: "call", label: "Call", icon: IconPhone },
                    { id: "whatsapp", label: "WhatsApp", icon: IconWhatsapp },
                    { id: "meeting", label: "Meeting", icon: IconUser },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = quickLogKind === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setQuickLogKind(item.id)}
                      className={cn(
                        "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                        active
                          ? "bg-surface text-fg shadow-card"
                          : "text-muted hover:text-fg",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <Input
                  aria-label="Quick activity log"
                  placeholder={quickLogKind === "note" ? "Add a quick note..." : `Log a ${quickLogKind} note...`}
                  value={quickLogSummary}
                  onChange={(e) => setQuickLogSummary(e.target.value)}
                  className="h-8 bg-surface text-xs"
                  data-testid="quick-log-input"
                />
                <Button
                  size="sm"
                  type="submit"
                  disabled={!quickLogSummary.trim()}
                  loading={quickLogMutation.isPending}
                  data-testid="quick-log-submit-btn"
                >
                  <IconSend className="h-3.5 w-3.5" />
                  Log
                </Button>
              </div>
            </form>

            {timelineQuery.isPending ? (
              <Skeleton className="h-28" />
            ) : timelineEvents.length === 0 ? (
              <EmptyState
                icon={<IconActivity />}
                title="No activity yet"
                body="Lead intake, assignments, messages, calls, notes, and brochure views appear here."
                className="py-10"
              />
            ) : (
              <ol className="relative ml-2 space-y-5 border-l border-line pl-5">
                {timelineEvents.map((ev) => {
                  const canEdit = EDITABLE_MANUAL_TIMELINE_KINDS.has(ev.kind);
                  const isEditingThis = editingEventId === ev.id;
                  return (
                    <li key={ev.id} className="group relative">
                      <span
                        className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-line-strong ring-4 ring-surface"
                        aria-hidden
                      />
                      <div className="flex items-baseline justify-between gap-3">
                        <div className="min-w-0">
                          <span className="text-[13px] font-medium text-fg">
                            {humanizeTimelineText(ev.title)}
                          </span>
                          <span className="ml-2 text-xs text-subtle">
                            {humanTimelineKind(ev.kind)}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {canEdit && !isEditingThis && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingEventId(ev.id);
                                setEditingEventSummary(ev.summary ?? "");
                              }}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted opacity-0 transition-opacity hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
                              data-testid={`timeline-edit-btn-${ev.id}`}
                            >
                              <IconEdit className="h-3 w-3" />
                              Edit
                            </button>
                          )}
                          <time
                            dateTime={ev.occurredAt}
                            title={fullDate(ev.occurredAt)}
                            className="shrink-0 text-[11.5px] tabular-nums text-subtle"
                          >
                            {timeAgo(ev.occurredAt)}
                          </time>
                        </div>
                      </div>
                      {isEditingThis ? (
                        <form
                          className="mt-2 space-y-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (editingEventSummary.trim()) {
                              editTimelineEventMutation.mutate({
                                eventId: ev.id,
                                summary: editingEventSummary.trim(),
                              });
                            }
                          }}
                        >
                          <Textarea
                            aria-label="Edit activity summary"
                            rows={2}
                            value={editingEventSummary}
                            onChange={(e) => setEditingEventSummary(e.target.value)}
                            className="bg-surface text-xs"
                            data-testid={`timeline-edit-input-${ev.id}`}
                          />
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              type="submit"
                              disabled={!editingEventSummary.trim()}
                              loading={editTimelineEventMutation.isPending}
                              data-testid={`timeline-edit-save-${ev.id}`}
                            >
                              <IconCheck className="h-3.5 w-3.5" />
                              Save
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              type="button"
                              onClick={() => {
                                setEditingEventId(null);
                                setEditingEventSummary("");
                              }}
                            >
                              Cancel
                            </Button>
                          </div>
                        </form>
                      ) : (
                        ev.summary && (
                          <p className="mt-1 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
                            {humanizeTimelineText(ev.summary)}
                          </p>
                        )
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}

        {/* Tab 2: Details (Clean 2-col KV list, Groups, Custom Fields, Consent, Collapsible Raw Payload) */}
        {activeTab === "details" && (
          <div className="space-y-6">
            {/* Core Contact Details 2-column KV */}
            <dl
              className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2"
              data-testid="lead-intake-summary"
            >
              <div className="sm:col-span-2" data-testid="lead-greeting-name-row">
                <dt className="text-xs text-subtle">Greeting name</dt>
                {editingGreetingName ? (
                  <dd className="mt-1 space-y-1.5">
                    <form
                      className="flex flex-wrap items-center gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        saveGreetingNameMutation.mutate(greetingNameDraft.trim() || null);
                      }}
                    >
                      <Input
                        aria-label="Greeting name"
                        placeholder="e.g. Alex"
                        value={greetingNameDraft}
                        onChange={(e) => setGreetingNameDraft(e.target.value)}
                        className="h-8 max-w-xs text-xs"
                        data-testid="lead-greeting-name-input"
                      />
                      <Button
                        size="sm"
                        type="submit"
                        loading={saveGreetingNameMutation.isPending}
                        data-testid="lead-greeting-name-save"
                      >
                        <IconCheck className="h-3.5 w-3.5" />
                        Save
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        type="button"
                        onClick={() => {
                          setEditingGreetingName(false);
                          setGreetingNameDraft(effectiveGreetingName ?? "");
                        }}
                      >
                        Cancel
                      </Button>
                    </form>
                    <p className="text-[11.5px] text-subtle">
                      Used for @clientName in templates
                    </p>
                  </dd>
                ) : (
                  <dd className="mt-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className="text-[13px] font-medium text-fg"
                        data-testid="lead-greeting-name-value"
                      >
                        {effectiveGreetingName?.trim() || "Uses full name"}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setGreetingNameDraft(effectiveGreetingName ?? "");
                          setEditingGreetingName(true);
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-hover hover:text-fg"
                        data-testid="lead-greeting-name-edit"
                      >
                        <IconEdit className="h-3 w-3" />
                        Edit
                      </button>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-subtle">
                      Used for @clientName in templates
                    </p>
                  </dd>
                )}
              </div>
              <div>
                <dt className="text-xs text-subtle">Phone</dt>
                <dd className="mt-0.5 text-[13px] font-medium text-fg">
                  {formatLeadPhone(phoneDisplay) || "Not provided"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">Email</dt>
                <dd className="mt-0.5 text-[13px] font-medium text-fg [overflow-wrap:anywhere]">
                  {contact.email || "Not provided"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">Source</dt>
                <dd className="mt-0.5 text-[13px] font-medium text-fg">{sourceLabel}</dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">Owner & Routing</dt>
                <dd className="mt-0.5 text-[13px] font-medium text-fg">
                  {assignment?.owner?.name || assignment?.owner?.email || "Unassigned"}
                  {assignment?.ruleName ? (
                    <span className="ml-1.5 font-normal text-muted">
                      ({assignment.ruleName})
                    </span>
                  ) : null}
                </dd>
                {(assignment?.skippedOffDuty?.length ?? 0) > 0 && (
                  <p className="mt-0.5 text-[11.5px] text-subtle">
                    Skipped off-duty:{" "}
                    {assignment!.skippedOffDuty
                      .map((uid) => memberNameById.get(uid) ?? uid)
                      .join(", ")}
                  </p>
                )}
              </div>
              <div>
                <dt className="text-xs text-subtle">Stage</dt>
                <dd className="mt-0.5 text-[13px] font-medium text-fg">
                  {humanLeadStage(contact.leadStatus, stages)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">Added</dt>
                <dd className="mt-0.5 text-[13px] font-medium text-fg">
                  {contact.createdAt ? fullDate(contact.createdAt) : "Unknown"}
                </dd>
              </div>
              {contact.notes && (
                <div className="sm:col-span-2">
                  <dt className="text-xs text-subtle">Notes / Enquiry</dt>
                  <dd className="mt-1 whitespace-pre-wrap rounded-xl bg-fill/45 p-3 text-[13px] leading-relaxed text-fg">
                    {contact.notes}
                  </dd>
                </div>
              )}
            </dl>

            {/* Groups */}
            <section className="border-t border-line pt-5" data-testid="lead-groups-manager">
              <h3 className="mb-3 text-[13px] font-semibold text-fg">Groups</h3>
              <div className="flex flex-wrap items-center gap-2">
                {assignedGroups.map((group) => (
                  <span
                    key={group.id}
                    className="inline-flex items-center gap-1.5 rounded-full bg-fill px-2.5 py-1 text-xs font-medium text-fg"
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: group.color || "#2563eb" }}
                      aria-hidden
                    />
                    {group.name}
                    <button
                      type="button"
                      onClick={() => removeGroupMutation.mutate(group.id)}
                      className="text-subtle hover:text-fg"
                      aria-label={`Remove group ${group.name}`}
                    >
                      <IconClose className="h-3 w-3" />
                    </button>
                  </span>
                ))}

                {unassignedGroups.length > 0 && (
                  <Select
                    aria-label="Assign existing group"
                    value=""
                    onChange={(e) => {
                      if (e.target.value) assignGroupMutation.mutate(e.target.value);
                    }}
                    className="h-7 !w-auto min-w-[124px] py-0 text-xs"
                  >
                    <option value="">+ Assign group</option>
                    {unassignedGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                )}

                <form
                  className="inline-flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (newGroupName.trim()) createGroupMutation.mutate(newGroupName.trim());
                  }}
                >
                  <Input
                    aria-label="New group name"
                    placeholder="New group..."
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    className="h-7 w-32 px-2 text-xs"
                  />
                  {newGroupName.trim() && (
                    <Button
                      size="sm"
                      variant="secondary"
                      type="submit"
                      loading={createGroupMutation.isPending}
                      className="h-7 px-2.5 text-xs"
                    >
                      Add
                    </Button>
                  )}
                </form>
              </div>
            </section>

            {/* Custom Fields */}
            <section className="border-t border-line pt-5" data-testid="lead-custom-fields">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold text-fg">Custom Fields</h3>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowNewFieldForm((v) => !v)}
                >
                  <IconPlus className="h-3.5 w-3.5" />
                  Add field
                </Button>
              </div>

              {showNewFieldForm && (
                <form
                  className="mb-4 space-y-2.5 rounded-xl bg-fill/45 p-3.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (newFieldLabel.trim()) createCustomFieldMutation.mutate();
                  }}
                >
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label="Field label" className="min-w-[160px] flex-1">
                      {(props) => (
                        <Input
                          {...props}
                          placeholder="e.g. Budget, Property type"
                          value={newFieldLabel}
                          onChange={(e) => setNewFieldLabel(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Type" className="w-36">
                      {(props) => (
                        <Select
                          {...props}
                          value={newFieldType}
                          onChange={(e) =>
                            setNewFieldType(
                              e.target.value as "text" | "number" | "date" | "select" | "boolean",
                            )
                          }
                        >
                          <option value="text">Text</option>
                          <option value="number">Number</option>
                          <option value="date">Date</option>
                          <option value="select">Dropdown</option>
                          <option value="boolean">Yes / No</option>
                        </Select>
                      )}
                    </Field>
                    <Button size="sm" type="submit" loading={createCustomFieldMutation.isPending}>
                      Create
                    </Button>
                  </div>
                  {newFieldType === "select" && (
                    <Field label="Dropdown options (comma-separated)">
                      {(props) => (
                        <Input
                          {...props}
                          placeholder="e.g. House, Apartment, Commercial"
                          value={newFieldOptions}
                          onChange={(e) => setNewFieldOptions(e.target.value)}
                        />
                      )}
                    </Field>
                  )}
                </form>
              )}

              {(customFieldDefsQuery.data ?? []).length === 0 ? (
                <p className="text-xs text-muted">
                  No custom fields defined yet. Add fields like Budget, Suburb, or Property Type.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(customFieldDefsQuery.data ?? []).map((def) => {
                    const stored = valueByFieldId.get(def.id);
                    const draft =
                      fieldDrafts[def.id] ??
                      (stored === null || stored === undefined ? "" : String(stored));

                    if (def.fieldType === "boolean") {
                      const boolVal = draft === "true";
                      return (
                        <div
                          key={def.id}
                          className="flex items-center justify-between rounded-lg bg-fill/40 px-3 py-2"
                        >
                          <span className="text-[13px] font-medium text-fg">{def.label}</span>
                          <Button
                            size="sm"
                            variant={boolVal ? "primary" : "secondary"}
                            onClick={() => {
                              const next = !boolVal;
                              setFieldDrafts((p) => ({ ...p, [def.id]: String(next) }));
                              saveFieldValueMutation.mutate({ fieldId: def.id, value: next });
                            }}
                          >
                            {boolVal ? "Yes" : "No"}
                          </Button>
                        </div>
                      );
                    }

                    return (
                      <Field key={def.id} label={def.label}>
                        {(props) =>
                          def.fieldType === "select" ? (
                            <Select
                              {...props}
                              value={draft}
                              onChange={(e) => {
                                setFieldDrafts((p) => ({ ...p, [def.id]: e.target.value }));
                                saveFieldValueMutation.mutate({
                                  fieldId: def.id,
                                  value: e.target.value || null,
                                });
                              }}
                            >
                              <option value="">Not set</option>
                              {def.options.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </Select>
                          ) : (
                            <Input
                              {...props}
                              type={
                                def.fieldType === "number"
                                  ? "number"
                                  : def.fieldType === "date"
                                    ? "date"
                                    : "text"
                              }
                              value={draft}
                              onChange={(e) =>
                                setFieldDrafts((p) => ({ ...p, [def.id]: e.target.value }))
                              }
                              onBlur={() => {
                                const prevStr =
                                  stored === null || stored === undefined ? "" : String(stored);
                                if (draft !== prevStr) {
                                  saveFieldValueMutation.mutate({
                                    fieldId: def.id,
                                    value:
                                      draft === ""
                                        ? null
                                        : def.fieldType === "number"
                                          ? Number(draft)
                                          : draft,
                                  });
                                }
                              }}
                            />
                          )
                        }
                      </Field>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Consent History Ledger */}
            <section className="border-t border-line pt-5" data-testid="lead-consent-ledger">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <IconShieldCheck className="h-4 w-4 text-ok" />
                  <h3 className="text-[13px] font-semibold text-fg">Consent Ledger</h3>
                </div>
                <span className="text-xs text-subtle">Append-only audit trail</span>
              </div>

              {consentsQuery.isPending ? (
                <Skeleton className="h-16" />
              ) : consents.length === 0 ? (
                <p className="text-xs text-muted">No consent records logged yet.</p>
              ) : (
                <div className="divide-y divide-line border-t border-line">
                  {consents.map((row) => (
                    <div
                      key={row.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={row.status === "GRANTED" ? "ok" : "bad"}>
                          {row.status === "GRANTED" ? "Opted in" : "Opted out"}
                        </Badge>
                        <span className="font-medium capitalize text-fg">{row.channel}</span>
                        <span className="text-muted">{row.method.replace(/_/g, " ")}</span>
                        {row.sourceRef && <span className="text-subtle">({row.sourceRef})</span>}
                      </div>
                      <span className="tabular-nums text-subtle" title={fullDate(row.recordedAt)}>
                        {timeAgo(row.recordedAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Collapsible Raw Lead Payload */}
            {rawLeadEvents.length > 0 && (
              <section
                className="border-t border-line pt-4"
                data-testid="lead-raw-payload-section"
              >
                <button
                  type="button"
                  onClick={() => setRawEventsExpanded((v) => !v)}
                  className="flex w-full items-center justify-between text-left text-xs font-medium text-muted transition-colors hover:text-fg"
                  data-testid="toggle-raw-payload-btn"
                >
                  <span>Raw Lead Payload & Attribution ({rawLeadEvents.length})</span>
                  <span className="text-brand-hover">{rawEventsExpanded ? "Hide" : "Inspect"}</span>
                </button>
                {rawEventsExpanded && (
                  <div className="mt-3 space-y-3">
                    {rawLeadEvents.slice(0, 5).map((ev) => {
                      const flat = Object.entries(ev.payload ?? {}).filter(
                        ([, val]) => val !== null && val !== undefined && typeof val !== "object",
                      );
                      return (
                        <div key={ev.id} className="rounded-xl bg-fill/40 p-3 text-xs">
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-medium text-fg">
                              {humanLeadSource(ev.source)}
                              {ev.sourceRef ? ` · ${ev.sourceRef}` : ""}
                            </span>
                            <span className="tabular-nums text-subtle">
                              {timeAgo(ev.receivedAt)}
                            </span>
                          </div>
                          {flat.length > 0 ? (
                            <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
                              {flat.slice(0, 12).map(([k, val]) => (
                                <div key={k} className="min-w-0">
                                  <dt className="truncate text-[11px] text-subtle">{k}</dt>
                                  <dd className="truncate font-medium text-fg" title={String(val)}>
                                    {String(val)}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          ) : (
                            <pre className="mt-1 max-h-36 overflow-auto rounded-lg bg-surface p-2 font-mono text-[11px] text-muted">
                              {JSON.stringify(ev.payload, null, 2)}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>
        )}

        {/* Tab 3: Content (Tracked brochures & micro-pages with horizontal dwell bars) */}
        {activeTab === "views" && (
          <div className="space-y-4" data-testid="tracked-pdf-heatmap">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted">
                Per-page dwell time updates live whenever this lead opens a shared brochure or page.
              </p>
              <Button size="sm" variant="secondary" onClick={() => openQuickSend("files")}>
                <IconFilePdf className="h-3.5 w-3.5" />
                Share File or Page
              </Button>
            </div>

            {trackedViewsQuery.isPending ? (
              <Skeleton className="h-24" />
            ) : trackedViews.length === 0 ? (
              <EmptyState
                icon={<IconEye />}
                title="No tracked content shared yet"
                body="Share a brochure PDF or dynamic micro-page to see real-time opens and per-page dwell."
                action={
                  <Button size="sm" onClick={() => openQuickSend("files")}>
                    <IconFilePdf className="h-3.5 w-3.5" />
                    Share File or Page
                  </Button>
                }
                className="py-10"
              />
            ) : (
              <div className="divide-y divide-line border-t border-line">
                {trackedViews.map((item) => {
                  const dwellMap = item.pageDwellMs ?? item.pageDwell ?? {};
                  const pageEntries = Object.entries(dwellMap)
                    .map(([page, ms]) => ({ page: Number(page) || 1, label: page, ms }))
                    .sort((a, b) => a.page - b.page);
                  const maxMs = Math.max(1000, ...pageEntries.map((p) => p.ms));

                  return (
                    <div key={item.linkId} className="py-4 first:pt-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <IconFilePdf className="h-4 w-4 shrink-0 text-brand-hover" />
                            <span className="truncate text-[13.5px] font-semibold text-fg">
                              {item.assetTitle}
                            </span>
                            <span className="text-xs uppercase text-subtle">{item.assetKind}</span>
                          </div>
                          <p className="mt-1 text-xs text-muted">
                            {item.createdAt ? `Shared ${timeAgo(item.createdAt)}` : "Link active"}
                            {" · "}
                            {item.lastViewedAt
                              ? `Opened ${timeAgo(item.lastViewedAt)}`
                              : "Not opened yet"}
                            {" · "}
                            <span className="font-medium tabular-nums text-fg">
                              {item.viewCount} {item.viewCount === 1 ? "view" : "views"} (
                              {formatDwellDuration(item.totalDwellMs)})
                            </span>
                          </p>
                        </div>
                        {item.path && (
                          <a
                            href={item.path}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-brand-hover transition-colors hover:bg-hover"
                          >
                            <IconExternalLink className="h-3.5 w-3.5" />
                            Open
                          </a>
                        )}
                      </div>

                      {pageEntries.length > 0 && (
                        <div
                          className="mt-3.5 space-y-2"
                          aria-label={`Per-page dwell times for ${item.assetTitle}`}
                        >
                          {pageEntries.map((entry) => {
                            const pct = Math.max(4, Math.round((entry.ms / maxMs) * 100));
                            const sec = Math.round(entry.ms / 1000);
                            const hot = entry.ms >= maxMs * 0.7 && sec >= 10;
                            return (
                              <div
                                key={entry.label}
                                className="grid grid-cols-[60px_1fr_48px] items-center gap-3 text-xs"
                              >
                                <span className="text-muted">Page {entry.label}</span>
                                <div className="h-2 overflow-hidden rounded-full bg-fill">
                                  <div
                                    className={cn(
                                      "h-full rounded-full transition-[width] duration-300",
                                      hot ? "bg-warn" : "bg-brand",
                                    )}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                                <span className="text-right font-mono tabular-nums text-fg">
                                  {sec}s
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </DetailShell>

      {/* Enroll in Sequence Dialog */}
      <Dialog
        open={enrollDialogOpen}
        onClose={() => setEnrollDialogOpen(false)}
        size="sm"
        title="Enroll in Sequence"
        description={`Add ${displayName} to an automated follow-up cadence.`}
        footer={
          <Button variant="ghost" onClick={() => setEnrollDialogOpen(false)}>
            Cancel
          </Button>
        }
      >
        <div className="space-y-2" data-testid="enroll-sequence-popover">
          {stateInfo.isUncontacted && defaultIntroSequence && (
            <button
              type="button"
              disabled={enrollSequenceMutation.isPending}
              onClick={() => enrollSequenceMutation.mutate(defaultIntroSequence.id)}
              className="flex w-full items-center justify-between rounded-xl bg-brand-soft/45 px-3.5 py-2.5 text-left text-xs font-medium text-fg transition-colors hover:bg-brand-soft/70"
            >
              <span className="truncate">{defaultIntroSequence.name}</span>
              <span className="text-[11px] font-semibold text-brand-hover">Recommended</span>
            </button>
          )}
          <div className="max-h-60 divide-y divide-line overflow-y-auto">
            {activeSequences.map((seq) => (
              <button
                key={seq.id}
                type="button"
                disabled={enrollSequenceMutation.isPending}
                onClick={() => enrollSequenceMutation.mutate(seq.id)}
                className="flex w-full items-center justify-between px-2 py-2.5 text-left text-[13px] text-fg transition-colors hover:bg-hover"
              >
                <span className="truncate font-medium">{seq.name}</span>
                <span
                  className={cn(
                    "text-xs capitalize",
                    seq.status === "paused" ? "text-warn" : "text-ok",
                  )}
                >
                  {seq.status}
                </span>
              </button>
            ))}
            {activeSequences.length === 0 && (
              <p className="py-4 text-center text-xs text-muted">
                No active sequences available yet.
              </p>
            )}
          </div>
        </div>
      </Dialog>

      {/* Quick Send SlideOverDrawer */}
      <QuickSendSheet
        open={quickSendOpen}
        onClose={() => setQuickSendOpen(false)}
        contact={contact}
        initialTab={quickSendTab}
        initialChannel={quickSendChannel}
        timelineEvents={timelineEvents}
        trackedViews={trackedViews}
        onSent={invalidateContact}
      />
    </div>
  );
}
