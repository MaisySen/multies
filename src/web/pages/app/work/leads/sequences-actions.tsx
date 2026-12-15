import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { fullDate, shortDate, timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import {
  Badge,
  Card,
  EmptyState,
  PageHeader,
  Skeleton,
  Switch,
} from "@/web/components/ui/misc";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import { SlideOverDrawer } from "@/web/components/ui/studio-primitives";
import {
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconEdit,
  IconExternalLink,
  IconMore,
  IconOverdue,
  IconPause,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconRepeat,
  IconSend,
  IconTeam,
  IconTrash,
  IconZap,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { buildWhatsAppUrl, digitsOnly } from "./lead-format";

type StepKind =
  | "whatsapp"
  | "email"
  | "sms"
  | "call"
  | "tracked_file"
  | "tracked_page"
  | "booking_invite"
  | "task"
  | "wait";

interface SequenceStep {
  id: string;
  kind: StepKind;
  delayMs: number;
  title: string;
  templateBody?: string;
  subject?: string;
  assetId?: string;
}

interface SequenceRow {
  id: string;
  name: string;
  description: string;
  status: "active" | "paused" | "archived";
  stopOnReply: boolean;
  timezone: string;
  steps?: SequenceStep[];
  stepsJson?: string;
  isStarter?: boolean;
  activeEnrollments?: number;
  pausedEnrollments?: number;
  createdAt?: string;
}

interface DueActionItem {
  enrollmentId: string;
  sequenceId: string;
  sequenceName: string;
  contactId: string;
  contactName: string;
  contactEmail: string | null;
  contactPhone: string | null;
  contactPhoneE164: string | null;
  currentStepIndex: number;
  totalSteps: number;
  step: SequenceStep | null;
  nextDueAt: string;
  overdueMs: number;
}

interface DueActionsResponse {
  overdue: DueActionItem[];
  dueNow: DueActionItem[];
  upcoming: DueActionItem[];
}

interface TrackedAssetOption {
  id: string;
  kind: "pdf" | "page" | "link";
  title: string;
}

interface ContactPickerRow {
  id: string;
  name: string;
  phone: string | null;
  phoneE164?: string | null;
  email: string | null;
}

interface SequenceEnrollmentRow {
  id: string;
  sequenceId: string;
  contactId: string;
  contactName: string;
  contactPhone: string | null;
  contactEmail: string | null;
  contactLeadStatus: string;
  status: "active" | "paused" | "completed" | "stopped";
  displayStatus: "ACTIVE" | "PAUSED" | "COMPLETED" | "STOPPED_REPLY" | "REMOVED";
  currentStepIndex: number;
  totalSteps: number;
  currentStepTitle: string | null;
  nextDueAt: string | null;
  stopReason: string | null;
  enrolledAt: string;
}

interface SequenceEnrollmentsResponse {
  sequenceId: string;
  enrollments: SequenceEnrollmentRow[];
  counts: {
    ACTIVE: number;
    PAUSED: number;
    COMPLETED: number;
    STOPPED_REPLY: number;
    REMOVED: number;
    total: number;
  };
}

interface DraftStep {
  localId: string;
  kind: StepKind;
  delayValue: string;
  delayUnit: "hours" | "days";
  title: string;
  subject: string;
  templateBody: string;
  assetId: string;
}

type EnrollmentFilterTab = "ACTIVE" | "PAUSED" | "COMPLETED" | "STOPPED";
type EnrollDelayMode = "immediate" | "1h" | "24h" | "custom";
type KeywordMatchMode = "contains" | "exact" | "starts_with";
type CampaignChannel = "whatsapp_cloud" | "whatsapp_link" | "email" | "sms";
type CampaignStatus = "draft" | "scheduled" | "sending" | "completed" | "cancelled";
type CampaignAudienceMode = "all" | "group" | "stage";

interface KeywordRuleRow {
  id: string;
  name: string;
  keywords: string[];
  matchMode: KeywordMatchMode;
  templateId: string | null;
  assetId: string | null;
  sequenceId: string | null;
  assignSubteamId: string | null;
  enabled: boolean;
  hitCount: number;
  createdAt: string;
  updatedAt: string;
}

interface BroadcastCampaignRow {
  id: string;
  name: string;
  channel: CampaignChannel;
  templateId: string | null;
  metaTemplateName: string | null;
  bodyTemplate: string;
  assetId: string | null;
  status: CampaignStatus;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  totalRecipients: number;
  sentCount: number;
  deliveredCount: number;
  readCount: number;
  repliedCount: number;
  failedCount: number;
  createdAt: string;
}

interface CampaignRecipientRow {
  id: string;
  campaignId: string;
  contactId: string;
  phoneE164: string;
  displayName: string;
  status: "queued" | "sent" | "delivered" | "read" | "replied" | "failed" | "skipped_consent";
  error: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  repliedAt: string | null;
}

interface GroupOption {
  id: string;
  name: string;
  color: string;
}

interface StageOption {
  id: string;
  key: string;
  label: string;
}

const STEP_KINDS: ReadonlyArray<{ value: StepKind; label: string }> = [
  { value: "whatsapp", label: "WhatsApp" },
  { value: "email", label: "Email" },
  { value: "sms", label: "SMS" },
  { value: "call", label: "Phone call" },
  { value: "tracked_file", label: "Tracked PDF" },
  { value: "tracked_page", label: "Tracked page" },
  { value: "booking_invite", label: "Booking invite" },
  { value: "task", label: "Task" },
  { value: "wait", label: "Wait" },
];

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function extractSteps(seq: SequenceRow): SequenceStep[] {
  if (Array.isArray(seq.steps)) return seq.steps;
  if (!seq.stepsJson) return [];
  try {
    const parsed: unknown = JSON.parse(seq.stepsJson);
    return Array.isArray(parsed) ? (parsed as SequenceStep[]) : [];
  } catch {
    return [];
  }
}

function formatDelay(ms: number): string {
  if (!ms || ms <= 0) return "Immediate";
  if (ms % DAY_MS === 0) {
    const d = Math.round(ms / DAY_MS);
    return `+${d}d`;
  }
  const h = Math.round((ms / HOUR_MS) * 10) / 10;
  return `+${h}h`;
}

function defaultDraftSteps(): DraftStep[] {
  return [
    {
      localId: "st-1",
      kind: "whatsapp",
      delayValue: "0",
      delayUnit: "hours",
      title: "Instant greeting",
      subject: "",
      templateBody:
        "Hi @clientName, thanks for reaching out. When is a good time for a quick chat?",
      assetId: "",
    },
    {
      localId: "st-2",
      kind: "email",
      delayValue: "1",
      delayUnit: "days",
      title: "Follow-up email",
      subject: "Quick follow-up for @clientName",
      templateBody: "Hi @clientName, checking in to see if you had any questions.",
      assetId: "",
    },
  ];
}

function stepsToDrafts(steps: SequenceStep[]): DraftStep[] {
  if (steps.length === 0) return defaultDraftSteps();
  return steps.map((s, idx) => {
    const useDays = s.delayMs >= DAY_MS && s.delayMs % DAY_MS === 0;
    const delayValue = useDays
      ? String(Math.round(s.delayMs / DAY_MS))
      : String(Math.round((s.delayMs / HOUR_MS) * 10) / 10);
    return {
      localId: s.id || `st-edit-${idx}-${Date.now()}`,
      kind: s.kind,
      delayValue,
      delayUnit: useDays ? "days" : "hours",
      title: s.title,
      subject: s.subject ?? "",
      templateBody: s.templateBody ?? "",
      assetId: s.assetId ?? "",
    };
  });
}

function mergeActionText(raw: string | undefined, item: DueActionItem): string {
  const fullName = item.contactName?.trim() || "there";
  const firstName = fullName.split(/\s+/)[0] || "there";
  return (raw || "")
    .replace(/@clientName\b|\{\{\s*contact\.name\s*\}\}/gi, fullName)
    .replace(/@firstName\b/gi, firstName)
    .replace(/\{\{\s*contact\.email\s*\}\}/gi, item.contactEmail || "")
    .replace(/\{\{\s*contact\.phone\s*\}\}/gi, item.contactPhoneE164 || item.contactPhone || "");
}

function buildActionLaunchUrl(item: DueActionItem): string | null {
  const kind = item.step?.kind;
  const phone = item.contactPhoneE164 || item.contactPhone || "";
  const body = mergeActionText(item.step?.templateBody, item);
  const subject = mergeActionText(item.step?.subject || item.step?.title, item);

  if (kind === "whatsapp" || kind === "tracked_file" || kind === "tracked_page") {
    return buildWhatsAppUrl(phone, body);
  }
  if (kind === "sms") {
    const digits = digitsOnly(phone);
    if (!digits) return null;
    return `sms:+${digits}${body ? `?body=${encodeURIComponent(body)}` : ""}`;
  }
  if (kind === "email" && item.contactEmail) {
    return `mailto:${item.contactEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }
  if (kind === "call" && phone) {
    return `tel:${phone}`;
  }
  return null;
}

interface CrmAutomationSettingsData {
  autoUnmarkOnSend: boolean;
  autoNextStepDays: number | null;
  sequenceBreakCriteria: {
    onReply: boolean;
    onStageChange: boolean;
    onDealWon: boolean;
  };
  autoResponder: {
    enabled: boolean;
    channel: "whatsapp" | "email" | "ai_draft";
    templateId: string | null;
    assetId: string | null;
    sequenceId: string | null;
  };
  aiQualifier: {
    enabled: boolean;
    welcomeMessage: string;
    questions: string[];
    instructions: string;
    handoverRule: string;
  };
}

export function SequencesActionsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"actions" | "sequences" | "automation" | "campaigns">("actions");
  const [onlyMine, setOnlyMine] = useState(false);

  // Automation settings state
  const [autoUnmarkOnSend, setAutoUnmarkOnSend] = useState(true);
  const [autoNextStepDays, setAutoNextStepDays] = useState("");
  const [breakOnReply, setBreakOnReply] = useState(true);
  const [breakOnStageChange, setBreakOnStageChange] = useState(false);
  const [breakOnDealWon, setBreakOnDealWon] = useState(true);
  const [autoRespEnabled, setAutoRespEnabled] = useState(false);
  const [autoRespChannel, setAutoRespChannel] = useState<"whatsapp" | "email" | "ai_draft">(
    "ai_draft",
  );
  const [autoRespAssetId, setAutoRespAssetId] = useState("");
  const [autoRespSequenceId, setAutoRespSequenceId] = useState("");
  const [aiQualEnabled, setAiQualEnabled] = useState(false);
  const [aiQualWelcome, setAiQualWelcome] = useState("");
  const [aiQualQuestionsText, setAiQualQuestionsText] = useState("");
  const [aiQualInstructions, setAiQualInstructions] = useState("");
  const [aiQualHandover, setAiQualHandover] = useState("");

  // Sequence SlideOverDrawer editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSeqId, setEditingSeqId] = useState<string | null>(null);
  const [seqName, setSeqName] = useState("");
  const [seqDesc, setSeqDesc] = useState("");
  const [seqTimezone, setSeqTimezone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  });
  const [stopOnReply, setStopOnReply] = useState(true);
  const [draftSteps, setDraftSteps] = useState<DraftStep[]>(defaultDraftSteps);

  // Enrollments modal state
  const [enrollmentsSeq, setEnrollmentsSeq] = useState<SequenceRow | null>(null);
  const [enrollmentTab, setEnrollmentTab] = useState<EnrollmentFilterTab>("ACTIVE");
  const [enrollContactId, setEnrollContactId] = useState("");
  const [enrollDelayMode, setEnrollDelayMode] = useState<EnrollDelayMode>("immediate");
  const [enrollCustomStartAt, setEnrollCustomStartAt] = useState("");

  // Inbound WhatsApp Keyword Rules drawer state
  const [keywordDrawerOpen, setKeywordDrawerOpen] = useState(false);
  const [kwName, setKwName] = useState("");
  const [kwKeywordsText, setKwKeywordsText] = useState("");
  const [kwMatchMode, setKwMatchMode] = useState<KeywordMatchMode>("contains");
  const [kwSequenceId, setKwSequenceId] = useState("");
  const [kwEnabled, setKwEnabled] = useState(true);

  // WABA Broadcast Campaigns drawer & recipients state
  const [campaignDrawerOpen, setCampaignDrawerOpen] = useState(false);
  const [campName, setCampName] = useState("");
  const [campChannel, setCampChannel] = useState<CampaignChannel>("whatsapp_cloud");
  const [campBody, setCampBody] = useState(
    "Hi @clientName, we have a quick update for you. Reply if you would like the details.",
  );
  const [campAudienceMode, setCampAudienceMode] = useState<CampaignAudienceMode>("all");
  const [campGroupId, setCampGroupId] = useState("");
  const [campStageKey, setCampStageKey] = useState("");
  const [campScheduledAt, setCampScheduledAt] = useState("");
  const [recipientsCampaign, setRecipientsCampaign] = useState<BroadcastCampaignRow | null>(null);

  const actionsQuery = useQuery({
    queryKey: ["crm-engage-actions", onlyMine],
    queryFn: () =>
      api.get<DueActionsResponse>(`/crm/engage/actions${onlyMine ? "?mine=1" : ""}`),
  });

  const sequencesQuery = useQuery({
    queryKey: ["crm-engage-sequences"],
    queryFn: async () =>
      (await api.get<{ sequences: SequenceRow[] }>("/crm/engage/sequences")).sequences,
  });

  const assetsQuery = useQuery({
    queryKey: ["crm-engage-assets"],
    queryFn: async () =>
      (await api.get<{ assets: TrackedAssetOption[] }>("/crm/engage/assets")).assets,
    enabled: editorOpen || tab === "automation",
    staleTime: 60_000,
  });

  const automationSettingsQuery = useQuery({
    queryKey: ["crm-leads-automation-settings"],
    queryFn: async () =>
      (
        await api.get<{ settings: CrmAutomationSettingsData }>(
          "/crm/leads/automation-settings",
        )
      ).settings,
    enabled: tab === "automation",
    staleTime: 30_000,
  });

  const keywordRulesQuery = useQuery({
    queryKey: ["crm-keyword-rules"],
    queryFn: async () =>
      (await api.get<{ rules: KeywordRuleRow[] }>("/crm/leads/keyword-rules")).rules,
    enabled: tab === "automation",
    staleTime: 30_000,
  });

  const campaignsQuery = useQuery({
    queryKey: ["crm-engage-campaigns"],
    queryFn: async () =>
      (await api.get<{ campaigns: BroadcastCampaignRow[] }>("/crm/engage/campaigns")).campaigns,
    staleTime: 30_000,
  });

  const campaignRecipientsQuery = useQuery({
    queryKey: ["crm-campaign-recipients", recipientsCampaign?.id],
    queryFn: async () =>
      (
        await api.get<{ recipients: CampaignRecipientRow[] }>(
          `/crm/engage/campaigns/${encodeURIComponent(recipientsCampaign!.id)}/recipients`,
        )
      ).recipients,
    enabled: Boolean(recipientsCampaign?.id),
  });

  const groupsQuery = useQuery({
    queryKey: ["crm-groups"],
    queryFn: async () => (await api.get<{ groups: GroupOption[] }>("/crm/leads/groups")).groups,
    enabled: campaignDrawerOpen,
    staleTime: 60_000,
  });

  const stagesQuery = useQuery({
    queryKey: ["crm-lead-stages"],
    queryFn: async () => (await api.get<{ stages: StageOption[] }>("/crm/leads/stages")).stages,
    enabled: campaignDrawerOpen,
    staleTime: 60_000,
  });

  const allLeadsAudienceQuery = useQuery({
    queryKey: ["crm-leads-campaign-audience"],
    queryFn: async () =>
      (await api.get<{ contacts: ContactPickerRow[] }>("/crm/leads/contacts?limit=500")).contacts,
    enabled: campaignDrawerOpen && campAudienceMode === "all",
    staleTime: 60_000,
  });

  useEffect(() => {
    const s = automationSettingsQuery.data;
    if (!s) return;
    setAutoUnmarkOnSend(s.autoUnmarkOnSend);
    setAutoNextStepDays(s.autoNextStepDays != null ? String(s.autoNextStepDays) : "");
    setBreakOnReply(s.sequenceBreakCriteria.onReply);
    setBreakOnStageChange(s.sequenceBreakCriteria.onStageChange);
    setBreakOnDealWon(s.sequenceBreakCriteria.onDealWon);
    setAutoRespEnabled(s.autoResponder.enabled);
    setAutoRespChannel(s.autoResponder.channel);
    setAutoRespAssetId(s.autoResponder.assetId ?? "");
    setAutoRespSequenceId(s.autoResponder.sequenceId ?? "");
    setAiQualEnabled(s.aiQualifier.enabled);
    setAiQualWelcome(s.aiQualifier.welcomeMessage);
    setAiQualQuestionsText(s.aiQualifier.questions.join("\n"));
    setAiQualInstructions(s.aiQualifier.instructions);
    setAiQualHandover(s.aiQualifier.handoverRule);
  }, [automationSettingsQuery.data]);

  const saveAutomationMutation = useMutation({
    mutationFn: () => {
      const parsedDays = Number(autoNextStepDays.trim());
      return api.put<{ settings: CrmAutomationSettingsData }>("/crm/leads/automation-settings", {
        autoUnmarkOnSend,
        autoNextStepDays:
          autoNextStepDays.trim() && Number.isFinite(parsedDays) && parsedDays >= 1
            ? Math.min(365, Math.round(parsedDays))
            : null,
        sequenceBreakCriteria: {
          onReply: breakOnReply,
          onStageChange: breakOnStageChange,
          onDealWon: breakOnDealWon,
        },
        autoResponder: {
          enabled: autoRespEnabled,
          channel: autoRespChannel,
          assetId: autoRespAssetId || null,
          sequenceId: autoRespSequenceId || null,
        },
        aiQualifier: {
          enabled: aiQualEnabled,
          welcomeMessage: aiQualWelcome.trim(),
          questions: aiQualQuestionsText
            .split(/\r?\n/)
            .map((q) => q.trim())
            .filter(Boolean)
            .slice(0, 10),
          instructions: aiQualInstructions.trim(),
          handoverRule: aiQualHandover.trim(),
        },
      });
    },
    onSuccess: () => {
      toast.success("Automation settings saved.");
      void qc.invalidateQueries({ queryKey: ["crm-leads-automation-settings"] });
    },
    onError: (err) => showError(err as Error),
  });

  const enrollmentsQuery = useQuery({
    queryKey: ["crm-sequence-enrollments", enrollmentsSeq?.id],
    queryFn: () =>
      api.get<SequenceEnrollmentsResponse>(
        `/crm/engage/sequences/${encodeURIComponent(enrollmentsSeq!.id)}/enrollments`,
      ),
    enabled: Boolean(enrollmentsSeq),
  });

  const contactsPickerQuery = useQuery({
    queryKey: ["contacts", "picker-enroll"],
    queryFn: async () =>
      (await api.get<{ contacts: ContactPickerRow[] }>("/contacts?limit=100")).contacts,
    enabled: Boolean(enrollmentsSeq),
    staleTime: 60_000,
  });

  const completeActionMutation = useMutation({
    mutationFn: (enrollmentId: string) =>
      api.post<{ completedSequence: boolean; currentStepIndex: number; nextDueAt: string | null }>(
        `/crm/engage/enrollments/${encodeURIComponent(enrollmentId)}/complete`,
        {},
      ),
    onSuccess: (res) => {
      toast.success(
        res.completedSequence
          ? "Final step completed. Sequence finished."
          : "Step completed. Next follow-up scheduled.",
      );
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
    },
    onError: (err) => showError(err as Error),
  });

  const pauseEnrollmentMutation = useMutation({
    mutationFn: (enrollmentId: string) =>
      api.post<{ ok: true; remainingMsAtPause: number }>(
        `/crm/engage/enrollments/${encodeURIComponent(enrollmentId)}/pause`,
        {},
      ),
    onSuccess: (res) => {
      const remMin = Math.round((res.remainingMsAtPause ?? 0) / 60_000);
      toast.success(`Enrollment paused with ${remMin}m pinned.`);
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      if (enrollmentsSeq) {
        void qc.invalidateQueries({ queryKey: ["crm-sequence-enrollments", enrollmentsSeq.id] });
      }
    },
    onError: (err) => showError(err as Error),
  });

  const resumeEnrollmentMutation = useMutation({
    mutationFn: (enrollmentId: string) =>
      api.post<{ ok: true }>(
        `/crm/engage/enrollments/${encodeURIComponent(enrollmentId)}/resume`,
        {},
      ),
    onSuccess: () => {
      toast.success("Enrollment resumed from pinned timer.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      if (enrollmentsSeq) {
        void qc.invalidateQueries({ queryKey: ["crm-sequence-enrollments", enrollmentsSeq.id] });
      }
    },
    onError: (err) => showError(err as Error),
  });

  const enrollLeadMutation = useMutation({
    mutationFn: ({
      sequenceId,
      contactId,
      delayHours,
      startAt,
    }: {
      sequenceId: string;
      contactId: string;
      delayHours?: number;
      startAt?: string;
    }) =>
      api.post(`/crm/engage/sequences/${encodeURIComponent(sequenceId)}/enroll`, {
        contactId,
        ...(delayHours !== undefined ? { delayHours } : {}),
        ...(startAt ? { startAt } : {}),
      }),
    onSuccess: (_d, vars) => {
      setEnrollContactId("");
      setEnrollDelayMode("immediate");
      setEnrollCustomStartAt("");
      toast.success("Lead enrolled in sequence.");
      void qc.invalidateQueries({ queryKey: ["crm-sequence-enrollments", vars.sequenceId] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
    },
    onError: (err) => showError(err as Error),
  });

  const createKeywordRuleMutation = useMutation({
    mutationFn: () => {
      const keywords = kwKeywordsText
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
      return api.post<{ rule: KeywordRuleRow }>("/crm/leads/keyword-rules", {
        name: kwName.trim(),
        keywords,
        matchMode: kwMatchMode,
        sequenceId: kwSequenceId || null,
        enabled: kwEnabled,
      });
    },
    onSuccess: () => {
      toast.success("Keyword rule created.");
      setKwName("");
      setKwKeywordsText("");
      setKwMatchMode("contains");
      setKwSequenceId("");
      setKwEnabled(true);
      setKeywordDrawerOpen(false);
      void qc.invalidateQueries({ queryKey: ["crm-keyword-rules"] });
    },
    onError: (err) => showError(err as Error),
  });

  const toggleKeywordRuleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.patch<{ rule: KeywordRuleRow }>(
        `/crm/leads/keyword-rules/${encodeURIComponent(id)}`,
        { enabled },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crm-keyword-rules"] });
    },
    onError: (err) => showError(err as Error),
  });

  const deleteKeywordRuleMutation = useMutation({
    mutationFn: (id: string) => api.del(`/crm/leads/keyword-rules/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success("Keyword rule deleted.");
      void qc.invalidateQueries({ queryKey: ["crm-keyword-rules"] });
    },
    onError: (err) => showError(err as Error),
  });

  const createCampaignMutation = useMutation({
    mutationFn: () => {
      const parsedScheduledAt = campScheduledAt
        ? (() => {
            const d = new Date(campScheduledAt);
            return Number.isNaN(d.getTime()) ? null : d.toISOString();
          })()
        : null;
      const allIds =
        campAudienceMode === "all"
          ? (allLeadsAudienceQuery.data ?? []).map((c) => c.id)
          : undefined;
      return api.post<{ campaign: BroadcastCampaignRow }>("/crm/engage/campaigns", {
        name: campName.trim(),
        channel: campChannel,
        bodyTemplate: campBody.trim(),
        scheduledAt: parsedScheduledAt,
        ...(campAudienceMode === "all" ? { contactIds: allIds } : {}),
        ...(campAudienceMode === "group" && campGroupId ? { groupId: campGroupId } : {}),
        ...(campAudienceMode === "stage" && campStageKey ? { leadStatus: campStageKey } : {}),
      });
    },
    onSuccess: () => {
      toast.success("Broadcast campaign created.");
      setCampName("");
      setCampChannel("whatsapp_cloud");
      setCampBody(
        "Hi @clientName, we have a quick update for you. Reply if you would like the details.",
      );
      setCampAudienceMode("all");
      setCampGroupId("");
      setCampStageKey("");
      setCampScheduledAt("");
      setCampaignDrawerOpen(false);
      setTab("campaigns");
      void qc.invalidateQueries({ queryKey: ["crm-engage-campaigns"] });
    },
    onError: (err) => showError(err as Error),
  });

  const launchCampaignMutation = useMutation({
    mutationFn: (id: string) =>
      api.post<{ sentCount?: number; failedCount?: number }>(
        `/crm/engage/campaigns/${encodeURIComponent(id)}/launch`,
        { immediate: true },
      ),
    onSuccess: (res) => {
      toast.success(
        `Campaign launched (${res.sentCount ?? 0} sent, ${res.failedCount ?? 0} failed/skipped).`,
      );
      void qc.invalidateQueries({ queryKey: ["crm-engage-campaigns"] });
      if (recipientsCampaign) {
        void qc.invalidateQueries({ queryKey: ["crm-campaign-recipients", recipientsCampaign.id] });
      }
    },
    onError: (err) => showError(err as Error),
  });

  const deleteCampaignMutation = useMutation({
    mutationFn: (id: string) => api.del(`/crm/engage/campaigns/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success("Campaign deleted.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-campaigns"] });
    },
    onError: (err) => showError(err as Error),
  });

  const toggleSequenceMutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "pause" | "resume" }) =>
      api.post<{ ok: true; pausedEnrollments?: number; resumedEnrollments?: number }>(
        `/crm/engage/sequences/${encodeURIComponent(id)}/${action}`,
        {},
      ),
    onSuccess: (res, vars) => {
      if (vars.action === "pause") {
        toast.success(
          `Sequence paused (${res.pausedEnrollments ?? 0} enrollments pinned with remaining time preserved).`,
        );
      } else {
        toast.success(
          `Sequence resumed (${res.resumedEnrollments ?? 0} enrollments shifted cleanly from pinned timers).`,
        );
      }
      void qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
    },
    onError: (err) => showError(err as Error),
  });

  const saveSequenceMutation = useMutation({
    mutationFn: () => {
      const steps = draftSteps.map((s, idx) => {
        const numeric = Math.max(0, Number(s.delayValue) || 0);
        const delayMs = s.delayUnit === "days" ? numeric * DAY_MS : numeric * HOUR_MS;
        return {
          id: `step_${idx + 1}`,
          kind: s.kind,
          delayMs: Math.round(delayMs),
          title: s.title.trim() || `Step ${idx + 1}`,
          subject: s.kind === "email" && s.subject.trim() ? s.subject.trim() : undefined,
          templateBody: s.templateBody.trim() || undefined,
          assetId:
            (s.kind === "tracked_file" || s.kind === "tracked_page") && s.assetId
              ? s.assetId
              : undefined,
        };
      });
      const payload = {
        name: seqName.trim(),
        description: seqDesc.trim(),
        stopOnReply,
        timezone: seqTimezone.trim() || "UTC",
        steps,
      };
      if (editingSeqId) {
        return api.patch(`/crm/engage/sequences/${encodeURIComponent(editingSeqId)}`, payload);
      }
      return api.post<{ id: string }>("/crm/engage/sequences", payload);
    },
    onSuccess: () => {
      toast.success(editingSeqId ? "Sequence updated." : "Follow-up sequence created.");
      setEditingSeqId(null);
      setSeqName("");
      setSeqDesc("");
      setDraftSteps(defaultDraftSteps());
      setEditorOpen(false);
      setTab("sequences");
      void qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
    },
    onError: (err) => showError(err as Error),
  });

  const deleteSequenceMutation = useMutation({
    mutationFn: (id: string) => api.del(`/crm/engage/sequences/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success("Sequence deleted.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
    },
    onError: (err) => showError(err as Error),
  });

  const openCreateModal = () => {
    setEditingSeqId(null);
    setSeqName("");
    setSeqDesc("");
    setStopOnReply(true);
    setDraftSteps(defaultDraftSteps());
    setEditorOpen(true);
  };

  const openEditModal = (seq: SequenceRow) => {
    setEditingSeqId(seq.id);
    setSeqName(seq.name);
    setSeqDesc(seq.description || "");
    setSeqTimezone(seq.timezone || "UTC");
    setStopOnReply(seq.stopOnReply);
    setDraftSteps(stepsToDrafts(extractSteps(seq)));
    setEditorOpen(true);
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    setDraftSteps((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved!);
      return copy;
    });
  };

  const overdue = actionsQuery.data?.overdue ?? [];
  const dueNow = actionsQuery.data?.dueNow ?? [];
  const upcoming = actionsQuery.data?.upcoming ?? [];
  const totalActions = overdue.length + dueNow.length + upcoming.length;
  const sequences = useMemo(() => sequencesQuery.data ?? [], [sequencesQuery.data]);
  const assets = assetsQuery.data ?? [];
  const keywordRules = keywordRulesQuery.data ?? [];
  const campaigns = campaignsQuery.data ?? [];
  const sequenceNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const seq of sequences) map.set(seq.id, seq.name);
    return map;
  }, [sequences]);

  const filteredEnrollments = useMemo(() => {
    const list = enrollmentsQuery.data?.enrollments ?? [];
    if (enrollmentTab === "STOPPED") {
      return list.filter(
        (e) => e.displayStatus === "STOPPED_REPLY" || e.displayStatus === "REMOVED",
      );
    }
    return list.filter((e) => e.displayStatus === enrollmentTab);
  }, [enrollmentsQuery.data?.enrollments, enrollmentTab]);

  const handleOpenAndComplete = (item: DueActionItem) => {
    const launchUrl = buildActionLaunchUrl(item);
    if (launchUrl && typeof window !== "undefined") {
      window.open(launchUrl, "_blank", "noopener,noreferrer");
    }
    completeActionMutation.mutate(item.enrollmentId);
  };

  const renderActionGroup = (
    title: string,
    items: DueActionItem[],
    tone: "bad" | "warn" | "neutral",
    icon: React.ReactNode,
    testId: string,
  ) => (
    <section className="space-y-2.5" data-testid={testId}>
      <div className="flex items-center gap-2">
        {icon}
        <h2 className="text-[14px] font-semibold text-fg">{title}</h2>
        <span
          className={cn(
            "text-xs font-medium tabular-nums",
            tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "text-subtle",
          )}
        >
          {items.length}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="border-t border-line py-3 text-xs text-subtle">
          Nothing in {title.toLowerCase()}.
        </p>
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {items.map((item) => {
            const label =
              item.contactName?.trim() ||
              item.contactPhoneE164 ||
              item.contactPhone ||
              item.contactEmail ||
              "Lead";
            const launchUrl = buildActionLaunchUrl(item);
            const mergedPreview = mergeActionText(item.step?.templateBody, item);
            const isCompleting =
              completeActionMutation.isPending &&
              completeActionMutation.variables === item.enrollmentId;

            return (
              <div
                key={item.enrollmentId}
                className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                data-testid={`action-row-${item.enrollmentId}`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <Link
                      to={`/app/leads?contact=${encodeURIComponent(item.contactId)}`}
                      className="text-[14px] font-semibold text-fg hover:underline"
                    >
                      {label}
                    </Link>
                    <span className="text-xs text-muted">
                      {item.sequenceName} · Step {item.currentStepIndex + 1} of{" "}
                      {Math.max(1, item.totalSteps)}
                      {item.step ? ` · ${item.step.kind.replace(/_/g, " ")}` : ""}
                    </span>
                  </div>
                  <p className="text-[13px] font-medium text-fg/90">
                    {item.step?.title || "Scheduled follow-up"}
                  </p>
                  {mergedPreview && (
                    <p className="line-clamp-2 text-xs text-muted">{mergedPreview}</p>
                  )}
                  <p className="text-xs tabular-nums text-subtle" title={fullDate(item.nextDueAt)}>
                    Due {timeAgo(item.nextDueAt)} ({shortDate(item.nextDueAt)})
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pauseEnrollmentMutation.isPending}
                    onClick={() => pauseEnrollmentMutation.mutate(item.enrollmentId)}
                    title="Pause with remaining time pinned"
                  >
                    <IconPause className="h-3.5 w-3.5" />
                    Pause
                  </Button>
                  {launchUrl && (
                    <Button
                      size="sm"
                      variant="primary"
                      loading={isCompleting}
                      onClick={() => handleOpenAndComplete(item)}
                      data-testid={`open-complete-action-${item.enrollmentId}`}
                    >
                      <IconZap className="h-3.5 w-3.5" />
                      Open & Complete
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={launchUrl ? "secondary" : "primary"}
                    loading={isCompleting}
                    onClick={() => completeActionMutation.mutate(item.enrollmentId)}
                    data-testid={`complete-action-${item.enrollmentId}`}
                  >
                    <IconCheck className="h-3.5 w-3.5" />
                    Complete
                  </Button>
                </div>
              </div>
            );
          })}
        </Card>
      )}
    </section>
  );

  return (
    <div data-testid="sequences-actions-page">
      <PageHeader
        title="Follow-Ups"
        description="Complete due follow-ups, manage multi-step sequences, configure automation, and run broadcast campaigns."
        actions={
          tab === "campaigns" ? (
            <Button onClick={() => setCampaignDrawerOpen(true)} data-testid="new-campaign-btn">
              <IconPlus className="h-4 w-4" />
              New Campaign
            </Button>
          ) : (
            <Button onClick={openCreateModal} data-testid="new-sequence-btn">
              <IconPlus className="h-4 w-4" />
              New Sequence
            </Button>
          )
        }
      />

      {/* Crisp 4-Tab Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <ScrollRow
          role="tablist"
          aria-label="Follow-Up views"
          activeKey={tab}
          outerClassName="w-full sm:w-auto"
          className="flex rounded-lg bg-fill p-0.5 [&>*]:shrink-0 [&>*]:whitespace-nowrap"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "actions"}
            onClick={() => setTab("actions")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[13px] transition-colors max-sm:min-h-11",
              tab === "actions"
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid="tab-actions-center"
          >
            <span>Due Actions</span>
            {totalActions > 0 && (
              <span className="text-[11.5px] tabular-nums text-brand-hover">{totalActions}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "sequences"}
            onClick={() => setTab("sequences")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[13px] transition-colors max-sm:min-h-11",
              tab === "sequences"
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid="tab-sequences"
          >
            <span>Sequences</span>
            <span className="text-[11.5px] tabular-nums text-subtle">{sequences.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "automation"}
            onClick={() => setTab("automation")}
            className={cn(
              "rounded-md px-3.5 py-1.5 text-[13px] transition-colors max-sm:min-h-11",
              tab === "automation"
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid="tab-automation-studio"
          >
            Automation
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "campaigns"}
            onClick={() => setTab("campaigns")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[13px] transition-colors max-sm:min-h-11",
              tab === "campaigns"
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid="tab-campaigns"
          >
            <span>Campaigns</span>
            {campaigns.length > 0 && (
              <span className="text-[11.5px] tabular-nums text-subtle">{campaigns.length}</span>
            )}
          </button>
        </ScrollRow>

        {tab === "actions" && (
          <div className="flex items-center gap-3">
            <Switch
              checked={onlyMine}
              onChange={setOnlyMine}
              label="Assigned to me only"
              showLabel
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void actionsQuery.refetch()}
              disabled={actionsQuery.isFetching}
            >
              <IconRefresh className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>
        )}
      </div>

      {/* Tab 1: Due Actions */}
      {tab === "actions" ? (
        actionsQuery.isPending ? (
          <div className="space-y-3">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-24 rounded-xl" />
          </div>
        ) : actionsQuery.isError ? (
          <LoadFailure error={actionsQuery.error} onRetry={() => void actionsQuery.refetch()} />
        ) : totalActions === 0 ? (
          <Card>
            <EmptyState
              icon={<IconCheckCircle />}
              title="All caught up on follow-ups"
              body="Enrolled leads with overdue, due now, or upcoming sequence steps appear here for 1-tap completion."
            />
          </Card>
        ) : (
          <div className="space-y-6">
            {renderActionGroup(
              "Overdue",
              overdue,
              "bad",
              <IconOverdue className="h-4 w-4 text-bad" />,
              "actions-group-overdue",
            )}
            {renderActionGroup(
              "Due Now",
              dueNow,
              "warn",
              <IconClock className="h-4 w-4 text-warn" />,
              "actions-group-due-now",
            )}
            {renderActionGroup(
              "Upcoming",
              upcoming,
              "neutral",
              <IconRepeat className="h-4 w-4 text-muted" />,
              "actions-group-upcoming",
            )}
          </div>
        )
      ) : tab === "automation" ? (
        /* Tab 3: Automation Studio (Elevated Surface Cards + Live Lead Journey Preview) */
        <div
          className="grid max-w-6xl grid-cols-1 gap-6 lg:grid-cols-12"
          data-testid="automation-qualifier-studio"
        >
          <div className="space-y-5 lg:col-span-8">
            {/* Card 1: Inbound Auto-Responder */}
            <section className="rounded-2xl border border-line bg-surface p-6 shadow-card">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-[15px] font-semibold text-fg">Inbound Auto-Responder</h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    Queue a tailored first-touch response and enroll leads in a sequence as soon as they arrive.
                  </p>
                </div>
                <Switch
                  checked={autoRespEnabled}
                  onChange={setAutoRespEnabled}
                  label="Enable Auto-Responder"
                  testId="auto-responder-toggle"
                />
              </div>

              <div className="mt-5 space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Default response channel">
                    {(props) => (
                      <Select
                        {...props}
                        value={autoRespChannel}
                        onChange={(e) =>
                          setAutoRespChannel(e.target.value as "whatsapp" | "email" | "ai_draft")
                        }
                      >
                        <option value="ai_draft">1-Tap AI Approval Draft (Recommended)</option>
                        <option value="whatsapp">WhatsApp Draft / Connected WABA</option>
                        <option value="email">Workspace Email Draft</option>
                      </Select>
                    )}
                  </Field>
                  <Field label="Auto-attach brochure or micro-page">
                    {(props) => (
                      <Select
                        {...props}
                        value={autoRespAssetId}
                        onChange={(e) => setAutoRespAssetId(e.target.value)}
                      >
                        <option value="">No default attachment</option>
                        {(assetsQuery.data ?? []).map((a) => (
                          <option key={a.id} value={a.id}>
                            [{a.kind.toUpperCase()}] {a.title}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </div>

                <Field label="Auto-enroll new leads in sequence">
                  {(props) => (
                    <Select
                      {...props}
                      value={autoRespSequenceId}
                      onChange={(e) => setAutoRespSequenceId(e.target.value)}
                    >
                      <option value="">No auto-enrollment</option>
                      {sequences
                        .filter((s) => s.status !== "archived")
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                    </Select>
                  )}
                </Field>
              </div>
            </section>

            {/* Card 2: Pipeline & Sequence Break Rules (Modern Pill Switches, Zero Raw Checkboxes) */}
            <section className="rounded-2xl border border-line bg-surface p-6 shadow-card">
              <div>
                <h2 className="text-[15px] font-semibold text-fg">Pipeline &amp; Break Rules</h2>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  Deterministic guards that pause automation on human reply and protect SLA response times.
                </p>
              </div>

              <div className="mt-5 divide-y divide-line">
                <div className="flex items-center justify-between gap-4 py-3 first:pt-0">
                  <div>
                    <p className="text-[13px] font-medium text-fg">
                      Clear Uncontacted status after first message
                    </p>
                    <p className="text-xs text-muted">
                      Marks the lead as contacted automatically as soon as first outreach is sent.
                    </p>
                  </div>
                  <Switch
                    checked={autoUnmarkOnSend}
                    onChange={setAutoUnmarkOnSend}
                    label="Clear Uncontacted status after first message"
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <p className="text-[13px] font-medium text-fg">
                      Stop active sequences automatically when a lead replies
                    </p>
                    <p className="text-xs text-muted">
                      Halts queued follow-up steps immediately across Email, WhatsApp, and Social DMs.
                    </p>
                  </div>
                  <Switch
                    checked={breakOnReply}
                    onChange={setBreakOnReply}
                    label="Stop active sequences when a lead replies"
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <p className="text-[13px] font-medium text-fg">
                      Stop active sequences when lead stage changes
                    </p>
                    <p className="text-xs text-muted">
                      Prevents intro cadences from running once a rep qualifies or advances the lead.
                    </p>
                  </div>
                  <Switch
                    checked={breakOnStageChange}
                    onChange={setBreakOnStageChange}
                    label="Stop active sequences when lead stage changes"
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <p className="text-[13px] font-medium text-fg">
                      Stop active sequences when a linked deal is marked Won
                    </p>
                    <p className="text-xs text-muted">
                      Protects closed customers from receiving automated prospecting messages.
                    </p>
                  </div>
                  <Switch
                    checked={breakOnDealWon}
                    onChange={setBreakOnDealWon}
                    label="Stop active sequences when deal is won"
                  />
                </div>

                <div className="pt-4">
                  <Field label="Default next-step reminder (days, optional)">
                    {(props) => (
                      <Input
                        {...props}
                        type="number"
                        min={1}
                        max={365}
                        placeholder="e.g. 3"
                        value={autoNextStepDays}
                        onChange={(e) => setAutoNextStepDays(e.target.value)}
                        className="h-9 !w-36 text-xs"
                      />
                    )}
                  </Field>
                </div>
              </div>
            </section>

            {/* Card 3: AI Lead Qualifier & WhatsApp Keyword Rules */}
            <section className="rounded-2xl border border-line bg-surface p-6 shadow-card">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-[15px] font-semibold text-fg">AI Lead Qualifier</h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    Guide every AI Co-Pilot pre-draft with your greeting, qualification questions, and handover trigger.
                  </p>
                </div>
                <Switch
                  checked={aiQualEnabled}
                  onChange={setAiQualEnabled}
                  label="Enable AI Qualifier"
                  testId="ai-qualifier-toggle"
                />
              </div>

              <div className="mt-5 space-y-4">
                <Field label="Welcome greeting (supports @clientName)">
                  {(props) => (
                    <Input
                      {...props}
                      value={aiQualWelcome}
                      onChange={(e) => setAiQualWelcome(e.target.value)}
                      placeholder="Hi @clientName, thanks for reaching out to our team!"
                    />
                  )}
                </Field>
                <Field label="Qualification questions (one per line)">
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={3}
                      value={aiQualQuestionsText}
                      onChange={(e) => setAiQualQuestionsText(e.target.value)}
                      placeholder={
                        "What timeline are you aiming for?\nWhat budget range works best for your project?"
                      }
                    />
                  )}
                </Field>
                <Field label="Business instructions and tone">
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={2}
                      value={aiQualInstructions}
                      onChange={(e) => setAiQualInstructions(e.target.value)}
                      placeholder="Be warm, concise, and offer a 15-minute discovery call."
                    />
                  )}
                </Field>
                <Field label="Human handover rule">
                  {(props) => (
                    <Input
                      {...props}
                      value={aiQualHandover}
                      onChange={(e) => setAiQualHandover(e.target.value)}
                      placeholder="Hand over immediately if the lead asks for custom pricing or a call."
                    />
                  )}
                </Field>

                <div className="rounded-xl border border-line bg-bg/70 p-4 text-xs">
                  <p className="mb-1.5 font-semibold text-muted">Live Draft Preview</p>
                  <p className="whitespace-pre-wrap leading-relaxed text-fg">
                    {(aiQualWelcome.trim() || "Hi @clientName, thanks for reaching out.").replace(
                      /@clientName/gi,
                      "Alex",
                    )}
                    {aiQualQuestionsText.split(/\r?\n/).find((q) => q.trim())
                      ? ` Quick question: ${aiQualQuestionsText.split(/\r?\n/).find((q) => q.trim())!.trim()}`
                      : ""}{" "}
                    Would Tomorrow at 10:00 AM or Tomorrow at 2:00 PM work for a quick chat?
                  </p>
                </div>
              </div>

              {/* Inbound WhatsApp Keyword Rules */}
              <div
                className="mt-6 border-t border-line pt-5"
                data-testid="automation-keyword-rules-section"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-[14px] font-semibold text-fg">WhatsApp Keyword Rules</h2>
                    <p className="mt-0.5 text-xs text-muted">
                      {keywordRules.length} {keywordRules.length === 1 ? "rule" : "rules"} configured for instant keyword routing.
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setKeywordDrawerOpen(true)}
                    data-testid="add-keyword-rule-btn"
                  >
                    <IconPlus className="h-3.5 w-3.5" />
                    Add Keyword Rule
                  </Button>
                </div>

                {keywordRulesQuery.isPending ? (
                  <Skeleton className="h-20 rounded-xl" />
                ) : keywordRules.length === 0 ? (
                  <p className="rounded-xl border border-line bg-bg/60 px-4 py-3 text-xs text-muted">
                    No keyword rules yet. Add triggers like PRICING, BROCHURE, or BOOK to reply and enroll leads automatically.
                  </p>
                ) : (
                  <div className="divide-y divide-line rounded-xl border border-line bg-bg/50 px-4">
                    {keywordRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-3"
                        data-testid={`keyword-rule-row-${rule.id}`}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-semibold text-fg">{rule.name}</span>
                            <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] font-medium text-subtle border border-line">
                              {rule.matchMode.replace(/_/g, " ")}
                            </span>
                            <span className="text-[11px] tabular-nums text-subtle">
                              · {rule.hitCount} {rule.hitCount === 1 ? "hit" : "hits"}
                            </span>
                          </div>
                          <p className="text-xs text-muted">
                            Keywords: {rule.keywords.join(", ")}
                            {rule.sequenceId && sequenceNameById.get(rule.sequenceId)
                              ? ` · Sequence: ${sequenceNameById.get(rule.sequenceId)}`
                              : ""}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Switch
                            checked={rule.enabled}
                            onChange={(next) =>
                              toggleKeywordRuleMutation.mutate({ id: rule.id, enabled: next })
                            }
                            label={`Toggle ${rule.name}`}
                          />
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Delete keyword rule ${rule.name}`}
                            onClick={() => deleteKeywordRuleMutation.mutate(rule.id)}
                            data-testid={`delete-keyword-rule-${rule.id}`}
                          >
                            <IconTrash className="h-3.5 w-3.5 text-muted hover:text-bad" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <div className="flex justify-end">
              <Button
                variant="primary"
                loading={saveAutomationMutation.isPending}
                onClick={() => saveAutomationMutation.mutate()}
                className="!bg-fg !text-bg shadow-xs hover:opacity-90"
                data-testid="save-automation-settings-btn"
              >
                <IconCheck className="h-4 w-4" />
                Save Automation Settings
              </Button>
            </div>
          </div>

          {/* Right 4 Cols: Live Lead Journey Preview */}
          <aside className="lg:col-span-4">
            <div className="sticky top-4 rounded-2xl border border-line bg-surface p-6 shadow-card">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-fg">Live Lead Journey Preview</h2>
                <Badge tone={autoRespEnabled || aiQualEnabled ? "ok" : "neutral"}>
                  {autoRespEnabled || aiQualEnabled ? "Armed" : "Manual"}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-muted">
                Deterministic execution path for every new inbound lead.
              </p>

              <div className="mt-5 space-y-4 border-l border-line-strong pl-4">
                <div className="relative">
                  <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-surface bg-fg" />
                  <div className="text-[11px] font-semibold tabular-nums text-subtle">00:00</div>
                  <div className="text-[13px] font-semibold text-fg">Lead captured &amp; deduped</div>
                  <div className="text-xs text-muted">Idempotent intake with E.164 phone merge.</div>
                </div>
                <div className="relative">
                  <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-surface bg-ok" />
                  <div className="text-[11px] font-semibold tabular-nums text-subtle">00:02</div>
                  <div className="text-[13px] font-semibold text-fg">Consent ledger verified</div>
                  <div className="text-xs text-muted">Confirms explicit channel opt-in before outreach.</div>
                </div>
                <div className="relative">
                  <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-surface bg-brand" />
                  <div className="text-[11px] font-semibold tabular-nums text-subtle">00:04</div>
                  <div className="text-[13px] font-semibold text-fg">
                    {autoRespEnabled
                      ? autoRespChannel === "ai_draft"
                        ? "1-Tap AI approval draft ready"
                        : `Auto-responder via ${autoRespChannel}`
                      : "Instant push alert to assigned rep"}
                  </div>
                  <div className="text-xs text-muted">
                    {autoRespSequenceId
                      ? `Enrolls in ${sequenceNameById.get(autoRespSequenceId) ?? "selected sequence"}.`
                      : "Ready for 1-tap outreach from Web or Mobile."}
                  </div>
                </div>
                <div className="relative">
                  <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-surface bg-subtle" />
                  <div className="text-[11px] font-semibold text-subtle">On reply</div>
                  <div className="text-[13px] font-semibold text-fg">
                    {breakOnReply ? "Sequence auto-paused" : "Sequence continues until closed"}
                  </div>
                  <div className="text-xs text-muted">
                    {breakOnReply
                      ? "Hands the live thread smoothly to the rep."
                      : "Enable break on reply to pause automatically."}
                  </div>
                </div>
              </div>
            </div>
          </aside>
        </div>
      ) : tab === "campaigns" ? (
        /* Tab 4: WABA Broadcast Campaigns */
        campaignsQuery.isPending ? (
          <div className="space-y-3">
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
          </div>
        ) : campaignsQuery.isError ? (
          <LoadFailure error={campaignsQuery.error} onRetry={() => void campaignsQuery.refetch()} />
        ) : campaigns.length === 0 ? (
          <Card>
            <EmptyState
              icon={<IconSend />}
              title="No broadcast campaigns yet"
              body="Send personalized WhatsApp, email, or SMS updates to a group, pipeline stage, or all leads."
              action={
                <Button onClick={() => setCampaignDrawerOpen(true)}>
                  <IconPlus className="h-4 w-4" />
                  New Campaign
                </Button>
              }
            />
          </Card>
        ) : (
          <Card className="divide-y divide-line overflow-hidden" data-testid="campaigns-list">
            {campaigns.map((camp) => {
              const canLaunch = camp.status === "draft" || camp.status === "scheduled";
              const isLaunching =
                launchCampaignMutation.isPending && launchCampaignMutation.variables === camp.id;
              return (
                <div
                  key={camp.id}
                  className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center lg:justify-between"
                  data-testid={`campaign-row-${camp.id}`}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[14.5px] font-semibold text-fg">{camp.name}</h3>
                      <Badge
                        tone={
                          camp.status === "completed"
                            ? "ok"
                            : camp.status === "scheduled" || camp.status === "sending"
                              ? "brand"
                              : camp.status === "cancelled"
                                ? "bad"
                                : "neutral"
                        }
                        dot
                      >
                        {camp.status}
                      </Badge>
                      <span className="text-xs text-subtle">
                        {camp.channel === "whatsapp_cloud"
                          ? "WhatsApp Cloud"
                          : camp.channel === "whatsapp_link"
                            ? "WhatsApp Link"
                            : camp.channel.toUpperCase()}
                      </span>
                      {camp.scheduledAt && (
                        <span
                          className="text-xs tabular-nums text-subtle"
                          title={fullDate(camp.scheduledAt)}
                        >
                          · Scheduled {shortDate(camp.scheduledAt)}
                        </span>
                      )}
                    </div>
                    {camp.bodyTemplate && (
                      <p className="line-clamp-2 text-xs leading-relaxed text-muted">
                        {camp.bodyTemplate}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-subtle">
                      <span>
                        Audience <strong className="font-medium text-fg">{camp.totalRecipients}</strong>
                      </span>
                      <span>
                        Sent <strong className="font-medium text-fg">{camp.sentCount}</strong>
                      </span>
                      <span>
                        Delivered{" "}
                        <strong className="font-medium text-fg">{camp.deliveredCount}</strong>
                      </span>
                      <span>
                        Read <strong className="font-medium text-fg">{camp.readCount}</strong>
                      </span>
                      <span>
                        Replied <strong className="font-medium text-fg">{camp.repliedCount}</strong>
                      </span>
                      <span>
                        Failed <strong className="font-medium text-fg">{camp.failedCount}</strong>
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {canLaunch && (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={isLaunching}
                        onClick={() => launchCampaignMutation.mutate(camp.id)}
                        data-testid={`launch-campaign-${camp.id}`}
                      >
                        <IconSend className="h-3.5 w-3.5" />
                        Launch
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setRecipientsCampaign(camp)}
                      data-testid={`campaign-recipients-btn-${camp.id}`}
                    >
                      <IconTeam className="h-3.5 w-3.5" />
                      Recipients
                    </Button>
                    <Menu
                      label={`Actions for ${camp.name}`}
                      align="end"
                      trigger={
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`More actions for ${camp.name}`}
                        >
                          <IconMore className="h-4 w-4" />
                        </Button>
                      }
                    >
                      <MenuItem
                        icon={<IconTrash />}
                        danger
                        onSelect={() => deleteCampaignMutation.mutate(camp.id)}
                        data-testid={`delete-campaign-${camp.id}`}
                      >
                        Delete campaign
                      </MenuItem>
                    </Menu>
                  </div>
                </div>
              );
            })}
          </Card>
        )
      ) : sequencesQuery.isPending ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      ) : sequencesQuery.isError ? (
        <LoadFailure error={sequencesQuery.error} onRetry={() => void sequencesQuery.refetch()} />
      ) : sequences.length === 0 ? (
        <Card>
          <EmptyState
            icon={<IconRepeat />}
            title="No follow-up sequences yet"
            body="Build repeatable multi-channel cadences with automatic stop-on-reply and pinned pause/resume timing."
            action={
              <Button onClick={openCreateModal}>
                <IconPlus className="h-4 w-4" />
                Create Sequence
              </Button>
            }
          />
        </Card>
      ) : (
        /* Tab 2: Sequences Grid */
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="sequences-list">
          {sequences.map((seq) => {
            const steps = extractSteps(seq);
            const isPaused = seq.status === "paused";
            const busy =
              toggleSequenceMutation.isPending && toggleSequenceMutation.variables?.id === seq.id;

            return (
              <Card
                key={seq.id}
                className="flex flex-col justify-between p-5"
                data-testid={`sequence-card-${seq.id}`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-fg">{seq.name}</h3>
                        <Badge
                          tone={isPaused ? "warn" : seq.status === "active" ? "ok" : "neutral"}
                          dot
                        >
                          {seq.status}
                        </Badge>
                      </div>
                      {seq.description && (
                        <p className="mt-1 text-xs leading-relaxed text-muted">{seq.description}</p>
                      )}
                    </div>

                    {seq.status !== "archived" && (
                      <Button
                        size="sm"
                        variant={isPaused ? "primary" : "secondary"}
                        loading={busy}
                        onClick={() =>
                          toggleSequenceMutation.mutate({
                            id: seq.id,
                            action: isPaused ? "resume" : "pause",
                          })
                        }
                        data-testid={`sequence-toggle-${seq.id}`}
                      >
                        {isPaused ? (
                          <>
                            <IconPlay className="h-3.5 w-3.5" />
                            Resume
                          </>
                        ) : (
                          <>
                            <IconPause className="h-3.5 w-3.5" />
                            Pause
                          </>
                        )}
                      </Button>
                    )}
                  </div>

                  {/* Step cadence preview */}
                  <ol className="mt-4 space-y-2 border-t border-line pt-3.5">
                    {steps.map((step, i) => (
                      <li
                        key={step.id || i}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="truncate text-fg">
                          <span className="mr-2 font-mono tabular-nums text-subtle">{i + 1}.</span>
                          {step.title}
                        </span>
                        <span className="flex shrink-0 items-center gap-2 text-subtle">
                          <span className="capitalize">{step.kind.replace(/_/g, " ")}</span>
                          <span className="font-mono tabular-nums">{formatDelay(step.delayMs)}</span>
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs">
                  <span className="tabular-nums text-subtle">
                    {steps.length} {steps.length === 1 ? "step" : "steps"} · {seq.timezone}
                    {seq.stopOnReply ? " · Stops on reply" : ""}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEnrollmentsSeq(seq);
                        setEnrollmentTab("ACTIVE");
                        setEnrollContactId("");
                      }}
                      data-testid={`sequence-enrollments-btn-${seq.id}`}
                    >
                      <IconTeam className="h-3.5 w-3.5" />
                      Enrollments
                    </Button>
                    <Menu
                      label={`Actions for ${seq.name}`}
                      align="end"
                      trigger={
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`More actions for ${seq.name}`}
                        >
                          <IconMore className="h-4 w-4" />
                        </Button>
                      }
                    >
                      <MenuItem
                        icon={<IconEdit />}
                        onSelect={() => openEditModal(seq)}
                        data-testid={`sequence-edit-btn-${seq.id}`}
                      >
                        Edit Sequence
                      </MenuItem>
                      <MenuItem
                        icon={<IconTrash />}
                        danger
                        onSelect={() => deleteSequenceMutation.mutate(seq.id)}
                        data-testid={`sequence-delete-btn-${seq.id}`}
                      >
                        Delete
                      </MenuItem>
                    </Menu>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create / Edit Sequence SlideOverDrawer */}
      <SlideOverDrawer
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        size="xl"
        title={editingSeqId ? "Edit Follow-Up Sequence" : "Create Follow-Up Sequence"}
        description="Pausing a sequence pins remaining step timers so resuming preserves exact follow-up intervals."
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditorOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!seqName.trim() || draftSteps.length === 0}
              loading={saveSequenceMutation.isPending}
              onClick={() => saveSequenceMutation.mutate()}
              data-testid="create-sequence-submit"
            >
              <IconCheck className="h-4 w-4" />
              {editingSeqId ? "Save Sequence" : "Create Sequence"}
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Sequence name">
              {(props) => (
                <Input
                  {...props}
                  autoFocus
                  placeholder="e.g. Inbound Lead Intro"
                  value={seqName}
                  onChange={(e) => setSeqName(e.target.value)}
                />
              )}
            </Field>
            <Field label="Timezone">
              {(props) => (
                <Input
                  {...props}
                  placeholder="Australia/Sydney"
                  value={seqTimezone}
                  onChange={(e) => setSeqTimezone(e.target.value)}
                />
              )}
            </Field>
          </div>

          <Field label="Description (optional)">
            {(props) => (
              <Input
                {...props}
                placeholder="When to use this follow-up cadence"
                value={seqDesc}
                onChange={(e) => setSeqDesc(e.target.value)}
              />
            )}
          </Field>

          <Switch
            checked={stopOnReply}
            onChange={setStopOnReply}
            label="Automatically stop sequence when the lead replies"
            showLabel
          />

          <div className="space-y-3 border-t border-line pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-fg">Steps ({draftSteps.length})</h3>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setDraftSteps((prev) => [
                    ...prev,
                    {
                      localId: `st-${Date.now()}`,
                      kind: "whatsapp",
                      delayValue: "2",
                      delayUnit: "days",
                      title: `Follow-up step ${prev.length + 1}`,
                      subject: "",
                      templateBody: "Hi @clientName, following up on my last message.",
                      assetId: "",
                    },
                  ])
                }
              >
                <IconPlus className="h-3.5 w-3.5" />
                Add Step
              </Button>
            </div>

            {draftSteps.map((step, idx) => (
              <div key={step.localId} className="space-y-3 rounded-xl bg-fill/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-fg">Step {idx + 1}</span>
                  <div className="flex items-center gap-0.5">
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={idx === 0}
                      aria-label={`Move step ${idx + 1} up`}
                      onClick={() => moveStep(idx, -1)}
                    >
                      <IconArrowUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={idx === draftSteps.length - 1}
                      aria-label={`Move step ${idx + 1} down`}
                      onClick={() => moveStep(idx, 1)}
                    >
                      <IconArrowDown className="h-3.5 w-3.5" />
                    </Button>
                    {draftSteps.length > 1 && (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Remove step ${idx + 1}`}
                        onClick={() =>
                          setDraftSteps((prev) =>
                            prev.filter((item) => item.localId !== step.localId),
                          )
                        }
                      >
                        <IconTrash className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <Select
                    aria-label={`Step ${idx + 1} channel`}
                    value={step.kind}
                    onChange={(e) =>
                      setDraftSteps((prev) =>
                        prev.map((item) =>
                          item.localId === step.localId
                            ? { ...item, kind: e.target.value as StepKind }
                            : item,
                        ),
                      )
                    }
                  >
                    {STEP_KINDS.map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                  </Select>
                  <Input
                    aria-label={`Step ${idx + 1} delay`}
                    type="number"
                    min={0}
                    value={step.delayValue}
                    onChange={(e) =>
                      setDraftSteps((prev) =>
                        prev.map((item) =>
                          item.localId === step.localId
                            ? { ...item, delayValue: e.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                  <Select
                    aria-label={`Step ${idx + 1} delay unit`}
                    value={step.delayUnit}
                    onChange={(e) =>
                      setDraftSteps((prev) =>
                        prev.map((item) =>
                          item.localId === step.localId
                            ? { ...item, delayUnit: e.target.value as "hours" | "days" }
                            : item,
                        ),
                      )
                    }
                  >
                    <option value="hours">Hours after previous</option>
                    <option value="days">Days after previous</option>
                  </Select>
                </div>

                <Input
                  aria-label={`Step ${idx + 1} title`}
                  placeholder="Step title"
                  value={step.title}
                  onChange={(e) =>
                    setDraftSteps((prev) =>
                      prev.map((item) =>
                        item.localId === step.localId ? { ...item, title: e.target.value } : item,
                      ),
                    )
                  }
                />

                {(step.kind === "tracked_file" || step.kind === "tracked_page") && (
                  <Select
                    aria-label={`Step ${idx + 1} tracked asset`}
                    value={step.assetId}
                    onChange={(e) =>
                      setDraftSteps((prev) =>
                        prev.map((item) =>
                          item.localId === step.localId
                            ? { ...item, assetId: e.target.value }
                            : item,
                        ),
                      )
                    }
                  >
                    <option value="">Select tracked PDF or micro-page...</option>
                    {assets
                      .filter((a) =>
                        step.kind === "tracked_page" ? a.kind === "page" : a.kind !== "page",
                      )
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          [{a.kind.toUpperCase()}] {a.title}
                        </option>
                      ))}
                  </Select>
                )}

                {step.kind === "email" && (
                  <Input
                    aria-label={`Step ${idx + 1} email subject`}
                    placeholder="Email subject"
                    value={step.subject}
                    onChange={(e) =>
                      setDraftSteps((prev) =>
                        prev.map((item) =>
                          item.localId === step.localId
                            ? { ...item, subject: e.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                )}

                {step.kind !== "wait" && (
                  <Textarea
                    aria-label={`Step ${idx + 1} message body`}
                    rows={2}
                    placeholder="Use @clientName for live lead personalization"
                    value={step.templateBody}
                    onChange={(e) =>
                      setDraftSteps((prev) =>
                        prev.map((item) =>
                          item.localId === step.localId
                            ? { ...item, templateBody: e.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      </SlideOverDrawer>

      {/* Sequence Enrollments Panel Dialog */}
      <Dialog
        open={Boolean(enrollmentsSeq)}
        onClose={() => setEnrollmentsSeq(null)}
        size="2xl"
        title={`Enrollments: ${enrollmentsSeq?.name ?? ""}`}
        description="Enroll leads, inspect status buckets, and pause or resume individual timers."
        footer={
          <Button variant="secondary" onClick={() => setEnrollmentsSeq(null)}>
            Close
          </Button>
        }
      >
        <div className="space-y-4" data-testid="sequence-enrollments-panel">
          <div className="space-y-2.5 rounded-xl bg-fill/40 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label="Choose lead to enroll"
                value={enrollContactId}
                onChange={(e) => setEnrollContactId(e.target.value)}
                className="h-9 min-w-[180px] flex-1 text-xs"
              >
                <option value="">Pick a lead to enroll...</option>
                {(contactsPickerQuery.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.phoneE164 || c.phone || c.email || c.id}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Sequence start timing"
                value={enrollDelayMode}
                onChange={(e) => setEnrollDelayMode(e.target.value as EnrollDelayMode)}
                className="h-9 !w-auto min-w-[152px] text-xs"
                data-testid="enroll-delay-select"
              >
                <option value="immediate">Send immediately</option>
                <option value="1h">Wait 1 hour</option>
                <option value="24h">Wait 24 hours</option>
                <option value="custom">Custom date</option>
              </Select>
              <Button
                size="sm"
                variant="primary"
                disabled={
                  !enrollContactId ||
                  !enrollmentsSeq ||
                  (enrollDelayMode === "custom" && !enrollCustomStartAt)
                }
                loading={enrollLeadMutation.isPending}
                onClick={() => {
                  if (!enrollmentsSeq || !enrollContactId) return;
                  if (enrollDelayMode === "1h") {
                    enrollLeadMutation.mutate({
                      sequenceId: enrollmentsSeq.id,
                      contactId: enrollContactId,
                      delayHours: 1,
                    });
                  } else if (enrollDelayMode === "24h") {
                    enrollLeadMutation.mutate({
                      sequenceId: enrollmentsSeq.id,
                      contactId: enrollContactId,
                      delayHours: 24,
                    });
                  } else if (enrollDelayMode === "custom" && enrollCustomStartAt) {
                    const parsed = new Date(enrollCustomStartAt);
                    if (!Number.isNaN(parsed.getTime())) {
                      enrollLeadMutation.mutate({
                        sequenceId: enrollmentsSeq.id,
                        contactId: enrollContactId,
                        startAt: parsed.toISOString(),
                      });
                    }
                  } else {
                    enrollLeadMutation.mutate({
                      sequenceId: enrollmentsSeq.id,
                      contactId: enrollContactId,
                    });
                  }
                }}
                data-testid="enroll-lead-submit-btn"
              >
                <IconPlus className="h-3.5 w-3.5" />
                Enroll Lead
              </Button>
            </div>
            {enrollDelayMode === "custom" && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted">Start at:</span>
                <Input
                  type="datetime-local"
                  aria-label="Custom sequence start date"
                  value={enrollCustomStartAt}
                  onChange={(e) => setEnrollCustomStartAt(e.target.value)}
                  className="h-8 max-w-xs bg-surface text-xs"
                  data-testid="enroll-custom-start-input"
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-1 rounded-lg bg-fill p-0.5">
            {(
              [
                { id: "ACTIVE", label: `Active (${enrollmentsQuery.data?.counts.ACTIVE ?? 0})` },
                { id: "PAUSED", label: `Paused (${enrollmentsQuery.data?.counts.PAUSED ?? 0})` },
                {
                  id: "COMPLETED",
                  label: `Completed (${enrollmentsQuery.data?.counts.COMPLETED ?? 0})`,
                },
                {
                  id: "STOPPED",
                  label: `Stopped (${(enrollmentsQuery.data?.counts.STOPPED_REPLY ?? 0) + (enrollmentsQuery.data?.counts.REMOVED ?? 0)})`,
                },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setEnrollmentTab(t.id)}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  enrollmentTab === t.id
                    ? "bg-surface text-fg shadow-card"
                    : "text-muted hover:text-fg",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          {enrollmentsQuery.isPending ? (
            <Skeleton className="h-36" />
          ) : filteredEnrollments.length === 0 ? (
            <EmptyState
              icon={<IconTeam />}
              title={`No ${enrollmentTab.toLowerCase()} enrollments`}
              body="Enroll leads above or from any Lead Inbox detail panel."
              className="py-8"
            />
          ) : (
            <div className="max-h-72 divide-y divide-line overflow-y-auto border-t border-line">
              {filteredEnrollments.map((en) => (
                <div
                  key={en.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/app/leads?contact=${encodeURIComponent(en.contactId)}`}
                        className="font-semibold text-fg hover:underline"
                      >
                        {en.contactName || en.contactPhone || en.contactEmail || "Lead"}
                      </Link>
                      <span className="tabular-nums text-subtle">
                        Step {Math.min(en.currentStepIndex + 1, Math.max(1, en.totalSteps))} of{" "}
                        {Math.max(1, en.totalSteps)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-muted">
                      {en.currentStepTitle || "Sequence enrolled"}
                      {en.nextDueAt ? ` · Next due ${timeAgo(en.nextDueAt)}` : ""}
                      {en.stopReason ? ` · ${en.stopReason}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {en.status === "paused" && (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={resumeEnrollmentMutation.isPending}
                        onClick={() => resumeEnrollmentMutation.mutate(en.id)}
                        data-testid={`resume-enrollment-${en.id}`}
                      >
                        <IconPlay className="h-3.5 w-3.5" />
                        Resume
                      </Button>
                    )}
                    {en.status === "active" && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={pauseEnrollmentMutation.isPending}
                        onClick={() => pauseEnrollmentMutation.mutate(en.id)}
                      >
                        <IconPause className="h-3.5 w-3.5" />
                        Pause
                      </Button>
                    )}
                    <Link
                      to={`/app/leads?contact=${encodeURIComponent(en.contactId)}`}
                      className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted hover:bg-hover hover:text-fg"
                    >
                      <IconExternalLink className="h-3 w-3" />
                      Open
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Dialog>

      {/* Add Keyword Rule SlideOverDrawer */}
      <SlideOverDrawer
        open={keywordDrawerOpen}
        onClose={() => setKeywordDrawerOpen(false)}
        size="md"
        title="Add WhatsApp Keyword Rule"
        description="Automatically enroll leads or route messages when an inbound WhatsApp reply matches a keyword."
        footer={
          <>
            <Button variant="ghost" onClick={() => setKeywordDrawerOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!kwName.trim() || !kwKeywordsText.trim()}
              loading={createKeywordRuleMutation.isPending}
              onClick={() => createKeywordRuleMutation.mutate()}
              data-testid="save-keyword-rule-btn"
            >
              <IconCheck className="h-4 w-4" />
              Save Rule
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Rule name">
            {(props) => (
              <Input
                {...props}
                autoFocus
                placeholder="e.g. Pricing Inquiry"
                value={kwName}
                onChange={(e) => setKwName(e.target.value)}
              />
            )}
          </Field>
          <Field label="Keywords (comma-separated)">
            {(props) => (
              <Input
                {...props}
                placeholder="pricing, quote, brochure"
                value={kwKeywordsText}
                onChange={(e) => setKwKeywordsText(e.target.value)}
              />
            )}
          </Field>
          <Field label="Match mode">
            {(props) => (
              <Select
                {...props}
                value={kwMatchMode}
                onChange={(e) => setKwMatchMode(e.target.value as KeywordMatchMode)}
              >
                <option value="contains">Contains keyword</option>
                <option value="exact">Exact match</option>
                <option value="starts_with">Starts with keyword</option>
              </Select>
            )}
          </Field>
          <Field label="Enroll in sequence (optional)">
            {(props) => (
              <Select
                {...props}
                value={kwSequenceId}
                onChange={(e) => setKwSequenceId(e.target.value)}
              >
                <option value="">No automatic enrollment</option>
                {sequences
                  .filter((s) => s.status !== "archived")
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Switch
            checked={kwEnabled}
            onChange={setKwEnabled}
            label="Enable rule immediately"
            showLabel
          />
        </div>
      </SlideOverDrawer>

      {/* New Broadcast Campaign SlideOverDrawer */}
      <SlideOverDrawer
        open={campaignDrawerOpen}
        onClose={() => setCampaignDrawerOpen(false)}
        size="lg"
        title="New Broadcast Campaign"
        description="Send a personalized message using @clientName to a chosen lead audience."
        footer={
          <>
            <Button variant="ghost" onClick={() => setCampaignDrawerOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={
                !campName.trim() ||
                !campBody.trim() ||
                (campAudienceMode === "group" && !campGroupId) ||
                (campAudienceMode === "stage" && !campStageKey)
              }
              loading={createCampaignMutation.isPending}
              onClick={() => createCampaignMutation.mutate()}
              data-testid="save-campaign-btn"
            >
              <IconCheck className="h-4 w-4" />
              Create Campaign
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Campaign name">
              {(props) => (
                <Input
                  {...props}
                  autoFocus
                  placeholder="e.g. April Open House Invite"
                  value={campName}
                  onChange={(e) => setCampName(e.target.value)}
                />
              )}
            </Field>
            <Field label="Channel">
              {(props) => (
                <Select
                  {...props}
                  value={campChannel}
                  onChange={(e) => setCampChannel(e.target.value as CampaignChannel)}
                >
                  <option value="whatsapp_cloud">WhatsApp Cloud (WABA)</option>
                  <option value="whatsapp_link">WhatsApp Link</option>
                  <option value="email">Email</option>
                  <option value="sms">SMS</option>
                </Select>
              )}
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Audience">
              {(props) => (
                <Select
                  {...props}
                  value={campAudienceMode}
                  onChange={(e) => setCampAudienceMode(e.target.value as CampaignAudienceMode)}
                >
                  <option value="all">
                    All leads ({allLeadsAudienceQuery.data?.length ?? 0})
                  </option>
                  <option value="group">By group</option>
                  <option value="stage">By pipeline stage</option>
                </Select>
              )}
            </Field>

            {campAudienceMode === "group" && (
              <Field label="Select group">
                {(props) => (
                  <Select
                    {...props}
                    value={campGroupId}
                    onChange={(e) => setCampGroupId(e.target.value)}
                  >
                    <option value="">Choose group...</option>
                    {(groupsQuery.data ?? []).map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}

            {campAudienceMode === "stage" && (
              <Field label="Select stage">
                {(props) => (
                  <Select
                    {...props}
                    value={campStageKey}
                    onChange={(e) => setCampStageKey(e.target.value)}
                  >
                    <option value="">Choose stage...</option>
                    {(stagesQuery.data ?? []).map((st) => (
                      <option key={st.id} value={st.key}>
                        {st.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
          </div>

          <Field label="Message body (supports @clientName)">
            {(props) => (
              <Textarea
                {...props}
                rows={4}
                placeholder="Hi @clientName, ..."
                value={campBody}
                onChange={(e) => setCampBody(e.target.value)}
              />
            )}
          </Field>

          <Field label="Schedule send (optional)">
            {(props) => (
              <Input
                {...props}
                type="datetime-local"
                value={campScheduledAt}
                onChange={(e) => setCampScheduledAt(e.target.value)}
              />
            )}
          </Field>
        </div>
      </SlideOverDrawer>

      {/* Campaign Recipients SlideOverDrawer */}
      <SlideOverDrawer
        open={Boolean(recipientsCampaign)}
        onClose={() => setRecipientsCampaign(null)}
        size="lg"
        title={`Recipients: ${recipientsCampaign?.name ?? ""}`}
        description="Delivery status for each lead in this broadcast campaign."
        footer={
          <Button variant="secondary" onClick={() => setRecipientsCampaign(null)}>
            Close
          </Button>
        }
      >
        {campaignRecipientsQuery.isPending ? (
          <Skeleton className="h-32" />
        ) : (campaignRecipientsQuery.data ?? []).length === 0 ? (
          <EmptyState
            icon={<IconTeam />}
            title="No recipients in this campaign"
            body="Select a group, stage, or active leads when creating a campaign."
            className="py-10"
          />
        ) : (
          <div className="divide-y divide-line border-t border-line" data-testid="campaign-recipients-list">
            {(campaignRecipientsQuery.data ?? []).map((rec) => (
              <div
                key={rec.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-semibold text-fg">
                    {rec.displayName || rec.phoneE164 || rec.contactId}
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-muted">
                    {rec.phoneE164 || "No phone"}
                    {rec.error ? ` · ${rec.error}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge
                    tone={
                      rec.status === "replied" || rec.status === "read" || rec.status === "delivered"
                        ? "ok"
                        : rec.status === "failed" || rec.status === "skipped_consent"
                          ? "bad"
                          : rec.status === "sent"
                            ? "brand"
                            : "neutral"
                    }
                  >
                    {rec.status.replace(/_/g, " ")}
                  </Badge>
                  {(rec.repliedAt || rec.readAt || rec.deliveredAt || rec.sentAt) && (
                    <span className="tabular-nums text-[11px] text-subtle">
                      {timeAgo(rec.repliedAt || rec.readAt || rec.deliveredAt || rec.sentAt || "")}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </SlideOverDrawer>
    </div>
  );
}
