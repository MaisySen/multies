import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { useTeam } from "@/web/lib/queries";
import { showError } from "@/web/lib/show-error";
import { fullDate, initials, timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Avatar, Badge, Card, EmptyState, Skeleton } from "@/web/components/ui/misc";
import {
  IconActivity,
  IconCalendarClock,
  IconCheck,
  IconClose,
  IconExternalLink,
  IconEye,
  IconFilePdf,
  IconMail,
  IconMessageCircle,
  IconPhone,
  IconPlus,
  IconRepeat,
  IconSend,
  IconShieldCheck,
  IconSmartphone,
  IconSparkle,
  IconStickyNote,
  IconTag,
  IconUser,
  IconUserCheck,
  IconWhatsapp,
  IconZap,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import {
  OutreachComposer,
  type ConsentRecordRow,
  type OutreachChannel,
  type OutreachContact,
} from "./outreach-composer";
import {
  followUpPresets,
  formatDwellDuration,
  formatFollowUpLabel,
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

type DetailTab = "timeline" | "send" | "views" | "details";
type QuickActivityKind = "note" | "call" | "whatsapp" | "meeting";

export interface LeadDetailPanelProps {
  contact: LeadRecord;
  onClose?: () => void;
  onUpdated?: () => void;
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
  className,
}: LeadDetailPanelProps) {
  const qc = useQueryClient();
  const teamQuery = useTeam();

  const [activeTab, setActiveTab] = useState<DetailTab>("timeline");
  const [composerChannel, setComposerChannel] = useState<OutreachChannel>("whatsapp");

  // Quick Send Sheet state
  const [quickSendOpen, setQuickSendOpen] = useState(false);
  const [quickSendTab, setQuickSendTab] = useState<QuickSendTab>("messages");
  const [quickSendChannel, setQuickSendChannel] = useState<QuickSendChannel>("whatsapp");

  // Follow-up popover state
  const [followUpPopoverOpen, setFollowUpPopoverOpen] = useState(false);
  const [followUpHour, setFollowUpHour] = useState(9);
  const [customFollowUpDate, setCustomFollowUpDate] = useState("");
  const [rawEventsExpanded, setRawEventsExpanded] = useState(false);

  // Sequence enroll popover state
  const [enrollPopoverOpen, setEnrollPopoverOpen] = useState(false);

  // Quick log activity state
  const [quickLogKind, setQuickLogKind] = useState<QuickActivityKind>("note");
  const [quickLogSummary, setQuickLogSummary] = useState("");

  // Stage / Groups / Custom fields / AI drafts state
  const [selectedStage, setSelectedStage] = useState(contact.leadStatus || "new");
  const [newGroupName, setNewGroupName] = useState("");
  const [showNewFieldForm, setShowNewFieldForm] = useState(false);
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldType, setNewFieldType] = useState<"text" | "number" | "date" | "select" | "boolean">("text");
  const [newFieldOptions, setNewFieldOptions] = useState("");
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, string>>({});
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});

  useEffect(() => {
    setSelectedStage(contact.leadStatus || "new");
    setFieldDrafts({});
    setDraftEdits({});
    setFollowUpPopoverOpen(false);
    setEnrollPopoverOpen(false);
    setQuickLogSummary("");
  }, [contact.id, contact.leadStatus]);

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
      (await api.get<{ groups: GroupItem[] }>(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/groups`)).groups,
  });

  const customFieldDefsQuery = useQuery({
    queryKey: ["crm-custom-fields", "contact"],
    queryFn: async () =>
      (await api.get<{ fields: CustomFieldDef[] }>("/crm/leads/custom-fields?entityType=contact")).fields,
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

  const invalidateContact = () => {
    void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
    void qc.invalidateQueries({ queryKey: ["crm-leads"] });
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
      setFollowUpPopoverOpen(false);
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
      setEnrollPopoverOpen(false);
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
  const rawLeadEvents = useMemo(
    () => rawEventsQuery.data ?? [],
    [rawEventsQuery.data],
  );
  const consents = Array.isArray(consentsQuery.data) ? consentsQuery.data : [];
  const timelineEvents = useMemo(
    () => timelineQuery.data ?? [],
    [timelineQuery.data],
  );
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

  const stateInfo = humanLeadState(contact.leadState, contact.firstResponseAt, contact.messageCount);
  const sourceLabel = humanLeadSource(contact.leadSource || contact.source);
  const followUpSummary = formatFollowUpLabel(contact.followUpAt);
  const phoneDisplay = contact.phoneE164 || contact.phone || "";
  const hasPhone = Boolean(phoneDisplay || contact.whatsappId);
  const hasEmail = Boolean(contact.email);
  const presets = useMemo(() => followUpPresets(new Date(), followUpHour), [followUpHour]);

  const latestTrackedView = useMemo(() => {
    const viewed = trackedViews.filter((v) => v.viewCount > 0 || v.lastViewedAt);
    if (!viewed.length) return null;
    return [...viewed].sort((a, b) =>
      (b.lastViewedAt ?? "").localeCompare(a.lastViewedAt ?? ""),
    )[0]!;
  }, [trackedViews]);

  const intakeEvent = useMemo(
    () =>
      timelineEvents.find(
        (ev) => ev.kind === "lead.received" || ev.kind === "lead.ingested",
      ) ?? null,
    [timelineEvents],
  );

  const openQuickSend = (tab: QuickSendTab, chan?: QuickSendChannel) => {
    setQuickSendTab(tab);
    setQuickSendChannel(chan ?? (hasPhone ? "whatsapp" : "email"));
    setQuickSendOpen(true);
  };

  const openSendTabWithChannel = (chan: OutreachChannel) => {
    setComposerChannel(chan);
    setActiveTab("send");
  };

  const defaultIntroSequence = useMemo(
    () =>
      activeSequences.find((s) => s.name.toLowerCase().includes("default intro")) ??
      activeSequences[0] ??
      null,
    [activeSequences],
  );

  return (
    <div className={cn("space-y-3.5", className)} data-testid="lead-detail-panel">
      {/* Compact Identity & Top Action Cockpit Card */}
      <Card className="p-4">
        {/* Identity Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {stateInfo.isUncontacted ? (
              <span
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-indigo-600 text-white shadow-sm"
                aria-hidden
              >
                <IconZap className="h-5 w-5" />
              </span>
            ) : (
              <Avatar label={initials(displayName)} className="h-10 w-10 text-xs" />
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-base font-semibold text-fg">{displayName}</h2>
                <Badge tone={stateInfo.tone}>{stateInfo.label}</Badge>
              </div>
              <p className="mt-0.5 text-xs text-muted">
                Lead via {sourceLabel}
                {contact.createdAt ? ` · Added ${timeAgo(contact.createdAt)}` : ""}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                {phoneDisplay && (
                  <a
                    href={`tel:${phoneDisplay}`}
                    className="inline-flex items-center gap-1 hover:text-fg"
                  >
                    <IconPhone className="h-3.5 w-3.5" />
                    {phoneDisplay}
                  </a>
                )}
                {contact.whatsappId && contact.whatsappId !== phoneDisplay && (
                  <span className="inline-flex items-center gap-1">
                    <IconWhatsapp className="h-3.5 w-3.5 text-ok" />
                    {contact.whatsappId}
                  </span>
                )}
                {contact.email && (
                  <a
                    href={`mailto:${contact.email}`}
                    className="inline-flex items-center gap-1 hover:text-fg"
                  >
                    <IconMail className="h-3.5 w-3.5" />
                    {contact.email}
                  </a>
                )}
              </div>
            </div>
          </div>

          {onClose && (
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close lead details">
              <IconClose className="h-4 w-4" />
            </Button>
          )}
        </div>

        {/* Purple UNCONTACTED Action Bar */}
        {stateInfo.isUncontacted && (
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-2.5"
            data-testid="uncontacted-action-bar"
          >
            <div className="flex items-center gap-2 text-xs font-medium text-indigo-700 dark:text-indigo-300">
              <span className="h-2 w-2 rounded-full bg-indigo-500" aria-hidden />
              <span>Uncontacted lead waiting for first response</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="primary"
                onClick={() => openQuickSend("messages")}
              >
                <IconZap className="h-3.5 w-3.5" />
                Quick Response
              </Button>
              <Button
                size="sm"
                variant="secondary"
                loading={quickLogMutation.isPending}
                onClick={() =>
                  quickLogMutation.mutate({
                    kind: "call",
                    summary: "Marked lead as contacted.",
                  })
                }
                data-testid="mark-contacted-btn"
              >
                <IconCheck className="h-3.5 w-3.5" />
                Mark contacted
              </Button>
            </div>
          </div>
        )}

        {/* Top 1-Tap Pill Action Bar */}
        <div
          className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line pt-3"
          data-testid="lead-quick-actions"
        >
          <Button
            size="sm"
            variant="primary"
            onClick={() => openQuickSend("messages")}
            data-testid="lead-quick-response-btn"
          >
            <IconZap className="h-3.5 w-3.5" />
            Quick Response
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!hasPhone}
            onClick={() => openSendTabWithChannel("whatsapp")}
          >
            <IconWhatsapp className="h-3.5 w-3.5 text-ok" />
            WhatsApp
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!hasPhone}
            onClick={() => openSendTabWithChannel("call")}
          >
            <IconPhone className="h-3.5 w-3.5" />
            Call
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!hasPhone}
            onClick={() => openSendTabWithChannel("sms")}
          >
            <IconMessageCircle className="h-3.5 w-3.5" />
            SMS
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!hasEmail}
            onClick={() => openSendTabWithChannel("email")}
          >
            <IconMail className="h-3.5 w-3.5" />
            Email
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => openQuickSend("files")}
            data-testid="lead-share-file-btn"
          >
            <IconFilePdf className="h-3.5 w-3.5 text-brand-hover" />
            Share File
          </Button>
          <Button
            size="sm"
            variant="ghost"
            loading={handoffPhoneMutation.isPending}
            onClick={() => handoffPhoneMutation.mutate()}
            data-testid="lead-view-on-phone-btn"
          >
            <IconSmartphone className="h-3.5 w-3.5" />
            View on Phone
          </Button>
        </div>

        {/* 3 Scannable Overview Summary Cards */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {/* Card 1: FOLLOW UP */}
          <div className="relative rounded-xl border border-line bg-fill/30 p-3">
            <button
              type="button"
              onClick={() => setFollowUpPopoverOpen((v) => !v)}
              className="w-full text-left"
              data-testid="follow-up-card-trigger"
            >
              <div className="flex items-center justify-between gap-1 text-[11px] font-semibold uppercase tracking-wide text-subtle">
                <span className="inline-flex items-center gap-1">
                  <IconCalendarClock className="h-3.5 w-3.5" />
                  Follow Up
                </span>
                <span className="text-brand-hover normal-case font-medium">Set</span>
              </div>
              <p
                className={cn(
                  "mt-1 truncate text-xs font-semibold",
                  followUpSummary?.overdue
                    ? "text-bad"
                    : followUpSummary?.today
                      ? "text-warn"
                      : followUpSummary
                        ? "text-fg"
                        : "text-muted",
                )}
              >
                {followUpSummary ? followUpSummary.text : "Not set"}
              </p>
            </button>

            {followUpPopoverOpen && (
              <div
                className="absolute left-0 top-full z-30 mt-1.5 w-72 rounded-xl border border-line bg-elevated p-3 shadow-xl"
                data-testid="follow-up-popover"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-fg">Schedule follow-up</span>
                  <Select
                    aria-label="Follow-up time"
                    value={String(followUpHour)}
                    onChange={(e) => setFollowUpHour(Number(e.target.value))}
                    className="h-7 w-28 py-0 text-xs"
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
                      onClick={() => followUpMutation.mutate(p.iso)}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-hover"
                    >
                      <span className="font-medium text-fg">{p.label}</span>
                      <span className="text-[11px] text-subtle">{p.sublabel}</span>
                    </button>
                  ))}
                </div>

                <div className="mt-2 border-t border-line pt-2">
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="datetime-local"
                      aria-label="Custom follow-up date"
                      value={customFollowUpDate}
                      onChange={(e) => setCustomFollowUpDate(e.target.value)}
                      className="h-7 text-xs"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2 text-xs"
                      disabled={!customFollowUpDate || followUpMutation.isPending}
                      onClick={() => {
                        const parsed = new Date(customFollowUpDate);
                        if (!Number.isNaN(parsed.getTime())) {
                          followUpMutation.mutate(parsed.toISOString());
                        }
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
                      className="mt-2 w-full rounded-lg px-2 py-1.5 text-center text-xs font-medium text-bad hover:bg-bad-soft"
                    >
                      No Follow Up
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Card 2: LAST ACTIVITY */}
          <div className="rounded-xl border border-line bg-fill/30 p-3">
            <div className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-subtle">
              <IconActivity className="h-3.5 w-3.5" />
              Last Activity
            </div>
            <p className="mt-1 truncate text-xs font-semibold text-fg">
              {latestTrackedView && latestTrackedView.lastViewedAt
                ? `Viewed ${formatDwellDuration(latestTrackedView.totalDwellMs)} · ${timeAgo(latestTrackedView.lastViewedAt)}`
                : contact.lastContactAt
                  ? `Touched ${timeAgo(contact.lastContactAt)}`
                  : "Awaiting first touch"}
            </p>
          </div>

          {/* Card 3: STAGE & SEQUENCE */}
          <div className="relative rounded-xl border border-line bg-fill/30 p-3">
            <div className="flex items-center justify-between gap-1 text-[11px] font-semibold uppercase tracking-wide text-subtle">
              <span>Stage & Sequence</span>
              <button
                type="button"
                onClick={() => setEnrollPopoverOpen((v) => !v)}
                className="inline-flex items-center gap-0.5 text-[11px] font-medium normal-case text-brand-hover hover:underline"
                data-testid="enroll-sequence-trigger"
              >
                <IconRepeat className="h-3 w-3" />
                Enroll
              </button>
            </div>
            <div className="mt-1">
              <label htmlFor={`lead-stage-${contact.id}`} className="sr-only">
                Lead stage
              </label>
              <Select
                id={`lead-stage-${contact.id}`}
                value={selectedStage}
                disabled={stageMutation.isPending}
                onChange={(e) => stageMutation.mutate(e.target.value)}
                className="h-7 py-0 text-xs"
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
            </div>

            {enrollPopoverOpen && (
              <div
                className="absolute right-0 top-full z-30 mt-1.5 w-64 rounded-xl border border-line bg-elevated p-3 shadow-xl"
                data-testid="enroll-sequence-popover"
              >
                <p className="mb-2 text-xs font-semibold text-fg">Enroll in sequence</p>
                {stateInfo.isUncontacted && defaultIntroSequence && (
                  <button
                    type="button"
                    disabled={enrollSequenceMutation.isPending}
                    onClick={() => enrollSequenceMutation.mutate(defaultIntroSequence.id)}
                    className="mb-2 flex w-full items-center justify-between rounded-lg border border-brand/30 bg-brand-soft/30 px-2.5 py-2 text-left text-xs font-medium text-fg hover:bg-brand-soft/50"
                  >
                    <span className="truncate">{defaultIntroSequence.name}</span>
                    <Badge tone="brand" className="text-[10px]">Suggested</Badge>
                  </button>
                )}
                <div className="max-h-44 space-y-1 overflow-y-auto">
                  {activeSequences.map((seq) => (
                    <button
                      key={seq.id}
                      type="button"
                      disabled={enrollSequenceMutation.isPending}
                      onClick={() => enrollSequenceMutation.mutate(seq.id)}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-fg hover:bg-hover"
                    >
                      <span className="truncate">{seq.name}</span>
                      <Badge tone={seq.status === "paused" ? "warn" : "ok"} className="text-[10px]">
                        {seq.status}
                      </Badge>
                    </button>
                  ))}
                  {activeSequences.length === 0 && (
                    <p className="text-xs text-muted">No active sequences available.</p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Compact S3 Assignment Bar */}
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-fill/25 px-3 py-2 text-xs"
          data-testid="lead-assignment-bar"
        >
          <div className="flex flex-wrap items-center gap-2">
            <IconUserCheck className="h-3.5 w-3.5 text-muted" />
            <span className="text-muted">Owner:</span>
            <span className="font-medium text-fg">
              {assignment?.owner?.name || assignment?.owner?.email || "Unassigned"}
            </span>
            {assignment?.ruleName && (
              <Badge tone="neutral" className="text-[10.5px]">
                Rule: {assignment.ruleName}
              </Badge>
            )}
            {assignment?.assignment?.reason && !assignment.ruleName && (
              <Badge tone="neutral" className="text-[10.5px]">
                {assignment.assignment.reason}
              </Badge>
            )}
            {(assignment?.skippedOffDuty?.length ?? 0) > 0 && (
              <span className="text-[11px] text-subtle">
                Skipped off-duty:{" "}
                {assignment!.skippedOffDuty
                  .map((uid) => memberNameById.get(uid) ?? uid)
                  .join(", ")}
              </span>
            )}
          </div>

          {humanMembers.length > 0 && (
            <Select
              aria-label="Reassign lead owner"
              value={assignment?.ownerUserId ?? ""}
              disabled={reassignMutation.isPending}
              onChange={(e) => {
                if (e.target.value) reassignMutation.mutate(e.target.value);
              }}
              className="h-7 w-auto min-w-[140px] py-0 text-xs"
              data-testid="lead-reassign-select"
            >
              <option value="">Reassign owner...</option>
              {humanMembers.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name || m.email}
                </option>
              ))}
            </Select>
          )}
        </div>
      </Card>

      {/* AI SDR Co-Pilot Section */}
      {pendingDrafts.length > 0 ? (
        <div className="space-y-3" data-testid="ai-copilot-approval-section">
          {pendingDrafts.map((draft) => {
            const slots = parseSuggestedSlots(draft);
            const editedText = draftEdits[draft.id] ?? draft.body;
            return (
              <Card
                key={draft.id}
                className="border-brand/35 bg-brand-soft/20 p-4"
                data-testid={`ai-draft-card-${draft.id}`}
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="grid h-7 w-7 place-items-center rounded-lg bg-brand-soft text-brand-hover">
                      <IconSparkle className="h-4 w-4" />
                    </span>
                    <div>
                      <h3 className="text-sm font-semibold text-fg">AI SDR Co-Pilot Draft</h3>
                      <p className="text-xs text-muted">
                        Human approval required before sending ({draft.channel})
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge tone="brand">{draft.channel}</Badge>
                    <Badge tone="neutral">{draft.source === "ai" ? "BYO AI" : "Template"}</Badge>
                  </div>
                </div>

                {draft.subject && (
                  <p className="mb-2 text-xs font-medium text-fg">Subject: {draft.subject}</p>
                )}

                <Textarea
                  aria-label="Edit AI draft message before approving"
                  rows={3}
                  value={editedText}
                  onChange={(e) =>
                    setDraftEdits((prev) => ({ ...prev, [draft.id]: e.target.value }))
                  }
                  className="bg-surface text-[13px]"
                />

                {slots.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <span>Suggested slots:</span>
                    {slots.map((slot) => (
                      <Badge key={slot} tone="neutral">
                        {slot}
                      </Badge>
                    ))}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={dismissDraftMutation.isPending || approveDraftMutation.isPending}
                    onClick={() => dismissDraftMutation.mutate(draft.id)}
                    data-testid={`ai-draft-dismiss-${draft.id}`}
                  >
                    Dismiss
                  </Button>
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
                    Approve and send
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <div className="flex items-center gap-2 text-xs text-muted">
            <IconSparkle className="h-4 w-4 text-brand-hover" />
            <span>Need a tailored reply? Generate an AI SDR draft to review and send in one tap.</span>
          </div>
          <Button
            size="sm"
            variant="secondary"
            loading={generateDraftMutation.isPending}
            onClick={() => generateDraftMutation.mutate()}
            data-testid="generate-ai-draft-btn"
          >
            <IconSparkle className="h-3.5 w-3.5" />
            Generate AI Draft
          </Button>
        </div>
      )}

      {/* Focused Sub-Tabs (Zero Vertical Bloat) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap rounded-lg bg-fill p-0.5"
          role="tablist"
          aria-label="Lead detail sections"
        >
          {(
            [
              { id: "timeline", label: `Timeline (${timelineEvents.length})` },
              { id: "send", label: "Send" },
              { id: "views", label: `Tracked Views (${trackedViews.length})` },
              { id: "details", label: "Details & Consent" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={activeTab === item.id}
              onClick={() => setActiveTab(item.id)}
              className={cn(
                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                activeTab === item.id ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
              )}
              data-testid={`lead-detail-tab-${item.id}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Sub-Tab 1: Timeline + Quick Log Activity Bar */}
      {activeTab === "timeline" && (
        <Card className="p-4" data-testid="lead-canonical-timeline">
          {/* Compact Inline Quick Log Activity Bar */}
          <form
            className="mb-4 space-y-2 rounded-xl border border-line bg-fill/30 p-3"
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
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "note", label: "Note", icon: IconStickyNote },
                  { id: "call", label: "Call", icon: IconPhone },
                  { id: "whatsapp", label: "WhatsApp", icon: IconWhatsapp },
                  { id: "meeting", label: "Meeting", icon: IconUser },
                ] as const
              ).map((pill) => {
                const Icon = pill.icon;
                const active = quickLogKind === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setQuickLogKind(pill.id)}
                    className={cn(
                      "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors",
                      active
                        ? "border-brand bg-brand-soft text-brand-hover"
                        : "border-line bg-surface text-muted hover:text-fg",
                    )}
                  >
                    <Icon className="h-3 w-3" />
                    {pill.label}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <Input
                aria-label="Quick activity log"
                placeholder={`Log a ${quickLogKind} summary...`}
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

          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <IconActivity className="h-4 w-4 text-muted" />
              <h3 className="text-sm font-semibold text-fg">Activity Timeline</h3>
            </div>
            <span className="text-xs text-subtle">{timelineEvents.length} events</span>
          </div>

          {timelineQuery.isPending ? (
            <Skeleton className="h-28" />
          ) : timelineEvents.length === 0 ? (
            <EmptyState
              icon={<IconActivity />}
              title="No timeline events yet"
              body="Lead intake, assignments, messages, calls, notes, and content views appear here in order."
              className="py-8"
            />
          ) : (
            <ol className="space-y-2">
              {timelineEvents.map((ev) => (
                <li
                  key={ev.id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-line bg-fill/20 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[13px] font-medium text-fg">
                        {humanizeTimelineText(ev.title)}
                      </span>
                      <Badge tone="neutral" className="text-[10.5px]">
                        {humanTimelineKind(ev.kind)}
                      </Badge>
                    </div>
                    {ev.summary && (
                      <p className="mt-0.5 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
                        {humanizeTimelineText(ev.summary)}
                      </p>
                    )}
                  </div>
                  <time
                    dateTime={ev.occurredAt}
                    title={fullDate(ev.occurredAt)}
                    className="shrink-0 text-[11.5px] text-subtle"
                  >
                    {timeAgo(ev.occurredAt)}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}

      {/* Sub-Tab 2: Send (Full Omnichannel Outreach Composer) */}
      {activeTab === "send" && (
        <OutreachComposer
          key={`${contact.id}-${composerChannel}`}
          contact={contact}
          defaultChannel={composerChannel}
          onSent={invalidateContact}
        />
      )}

      {/* Sub-Tab 3: Tracked Views (Privyr 3-line telemetry + Per-page PDF heatmap) */}
      {activeTab === "views" && (
        <Card className="p-4" data-testid="tracked-pdf-heatmap">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <IconEye className="h-4 w-4 text-brand-hover" />
              <h3 className="text-sm font-semibold text-fg">Tracked PDF and Page Dwell</h3>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => openQuickSend("files")}
            >
              <IconFilePdf className="h-3.5 w-3.5" />
              Share Tracked File / Page
            </Button>
          </div>

          {trackedViewsQuery.isPending ? (
            <Skeleton className="h-24" />
          ) : trackedViews.length === 0 ? (
            <EmptyState
              icon={<IconEye />}
              title="No tracked files shared yet"
              body="Share a brochure PDF or dynamic micro-page to monitor real-time opens and per-page dwell time."
              action={
                <Button size="sm" onClick={() => openQuickSend("files")}>
                  <IconFilePdf className="h-3.5 w-3.5" />
                  Share Tracked File / Page
                </Button>
              }
              className="py-8"
            />
          ) : (
            <div className="space-y-3.5">
              {trackedViews.map((item) => {
                const dwellMap = item.pageDwellMs ?? item.pageDwell ?? {};
                const pageEntries = Object.entries(dwellMap)
                  .map(([page, ms]) => ({ page: Number(page) || 1, label: page, ms }))
                  .sort((a, b) => a.page - b.page);
                const maxMs = Math.max(1000, ...pageEntries.map((p) => p.ms));

                return (
                  <div key={item.linkId} className="rounded-xl border border-line bg-fill/25 p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <IconFilePdf className="h-4 w-4 text-brand-hover" />
                          <span className="text-[13px] font-semibold text-fg">
                            {item.assetTitle}
                          </span>
                          <Badge tone="neutral">{item.assetKind.toUpperCase()}</Badge>
                        </div>
                        {/* Privyr 3-line telemetry */}
                        <div className="mt-1.5 space-y-0.5 text-xs text-muted">
                          <p>
                            Shared:{" "}
                            <span className="text-fg">
                              {item.createdAt ? timeAgo(item.createdAt) : "Tracked link active"}
                            </span>
                          </p>
                          <p>
                            Last opened:{" "}
                            <span className="text-fg">
                              {item.lastViewedAt ? timeAgo(item.lastViewedAt) : "Not opened yet"}
                            </span>
                          </p>
                          <p>
                            Engagement:{" "}
                            <span className="font-medium text-fg">
                              Viewed {item.viewCount} {item.viewCount === 1 ? "time" : "times"} for{" "}
                              {formatDwellDuration(item.totalDwellMs)}
                            </span>
                          </p>
                        </div>
                      </div>
                      {item.path && (
                        <a
                          href={item.path}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-brand-hover hover:bg-hover"
                        >
                          <IconExternalLink className="h-3 w-3" />
                          Open
                        </a>
                      )}
                    </div>

                    {pageEntries.length > 0 && (
                      <div
                        className="mt-3 space-y-1.5 border-t border-line pt-2.5"
                        aria-label={`Per-page dwell times for ${item.assetTitle}`}
                      >
                        {pageEntries.map((entry) => {
                          const pct = Math.max(6, Math.round((entry.ms / maxMs) * 100));
                          const sec = Math.round(entry.ms / 1000);
                          const hot = entry.ms >= maxMs * 0.7 && sec >= 10;
                          return (
                            <div
                              key={entry.label}
                              className="grid grid-cols-[64px_1fr_56px] items-center gap-2 text-xs"
                            >
                              <span className="font-medium text-muted">Page {entry.label}</span>
                              <div className="h-2.5 overflow-hidden rounded-full bg-fill">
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
        </Card>
      )}

      {/* Sub-Tab 4: Details & Consent */}
      {activeTab === "details" && (
        <div className="space-y-3.5">
          {/* Groups / Tags Manager */}
          <Card className="p-4" data-testid="lead-groups-manager">
            <div className="mb-2.5 flex items-center gap-1.5">
              <IconTag className="h-4 w-4 text-muted" />
              <h3 className="text-sm font-semibold text-fg">Groups and Tags</h3>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {assignedGroups.map((group) => (
                <span
                  key={group.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-fill px-2.5 py-0.5 text-xs font-medium text-fg"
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
                  className="h-7 w-auto min-w-[120px] py-0 text-xs"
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
                className="inline-flex items-center gap-1"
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
                    className="h-7 px-2 text-xs"
                  >
                    Add
                  </Button>
                )}
              </form>
            </div>
          </Card>

          {/* Original Lead Intake Payload & Notes */}
          {(contact.notes || intakeEvent) && (
            <Card className="p-4" data-testid="lead-intake-summary">
              <h3 className="mb-2 text-sm font-semibold text-fg">Lead Intake Summary</h3>
              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-muted">Source</dt>
                  <dd className="font-medium text-fg">{sourceLabel}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted">Stage</dt>
                  <dd className="font-medium text-fg">{humanLeadStage(contact.leadStatus, stages)}</dd>
                </div>
                {contact.notes && (
                  <div className="border-t border-line pt-2">
                    <dt className="mb-1 text-muted">Notes / Enquiry</dt>
                    <dd className="whitespace-pre-wrap rounded-lg bg-fill/35 p-2.5 text-fg">
                      {contact.notes}
                    </dd>
                  </div>
                )}
              </dl>
              {rawLeadEvents.length > 0 && (
                <div className="mt-3 border-t border-line pt-2.5" data-testid="lead-raw-payload-section">
                  <button
                    type="button"
                    onClick={() => setRawEventsExpanded((v) => !v)}
                    className="flex w-full items-center justify-between text-left text-xs font-medium text-brand-hover hover:underline"
                    data-testid="toggle-raw-payload-btn"
                  >
                    <span>Raw Lead Payload & Attribution ({rawLeadEvents.length})</span>
                    <span>{rawEventsExpanded ? "Hide" : "Inspect"}</span>
                  </button>
                  {rawEventsExpanded && (
                    <div className="mt-2 space-y-2">
                      {rawLeadEvents.slice(0, 5).map((ev) => {
                        const flat = Object.entries(ev.payload ?? {}).filter(
                          ([, val]) => val !== null && val !== undefined && typeof val !== "object",
                        );
                        return (
                          <div key={ev.id} className="rounded-lg border border-line bg-fill/30 p-2.5 text-xs">
                            <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1.5">
                                <Badge tone="neutral">{humanLeadSource(ev.source)}</Badge>
                                {ev.sourceRef && (
                                  <span className="font-mono text-[11px] text-subtle">{ev.sourceRef}</span>
                                )}
                              </div>
                              <span className="text-[11px] text-subtle">{timeAgo(ev.receivedAt)}</span>
                            </div>
                            {flat.length > 0 ? (
                              <dl className="mt-1.5 grid grid-cols-1 gap-1 sm:grid-cols-2">
                                {flat.slice(0, 12).map(([k, val]) => (
                                  <div key={k} className="min-w-0">
                                    <dt className="truncate text-[10.5px] text-subtle">{k}</dt>
                                    <dd className="truncate font-medium text-fg" title={String(val)}>
                                      {String(val)}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            ) : (
                              <pre className="mt-1 max-h-36 overflow-auto rounded bg-surface p-2 font-mono text-[10.5px] text-muted">
                                {JSON.stringify(ev.payload, null, 2)}
                              </pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}

          {/* Custom Fields Editor (including Select dropdown creation!) */}
          <Card className="p-4" data-testid="lead-custom-fields">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-fg">Custom Fields</h3>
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
                className="mb-3 space-y-2 rounded-lg border border-line bg-fill/40 p-3"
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
              <p className="text-[13px] text-muted">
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
                        className="flex items-center justify-between rounded-lg border border-line px-3 py-2"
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
          </Card>

          {/* Append-Only Consent History Ledger */}
          <Card className="p-4" data-testid="lead-consent-ledger">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <IconShieldCheck className="h-4 w-4 text-ok" />
                <h3 className="text-sm font-semibold text-fg">Consent History Ledger</h3>
              </div>
              <span className="text-xs text-subtle">Append-only audit trail</span>
            </div>

            {consentsQuery.isPending ? (
              <Skeleton className="h-20" />
            ) : consents.length === 0 ? (
              <p className="text-[13px] text-muted">
                No consent records captured yet. Open the Send tab to log an opt-in or withdrawal.
              </p>
            ) : (
              <div className="divide-y divide-line rounded-lg border border-line">
                {consents.map((row) => (
                  <div
                    key={row.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={row.status === "GRANTED" ? "ok" : "bad"}>
                        {row.status === "GRANTED" ? "Opted in" : "Opted out"}
                      </Badge>
                      <Badge tone="neutral">{row.channel}</Badge>
                      <span className="font-medium text-fg">
                        {row.method.replace(/_/g, " ")}
                      </span>
                      {row.sourceRef && <span className="text-muted">({row.sourceRef})</span>}
                    </div>
                    <span className="text-subtle" title={fullDate(row.recordedAt)}>
                      {timeAgo(row.recordedAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Privyr 2-Tap Quick Send Sheet */}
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
