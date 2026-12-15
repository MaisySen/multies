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
import { Badge, Card, EmptyState, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import {
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconEdit,
  IconExternalLink,
  IconOverdue,
  IconPause,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconRepeat,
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
  const [tab, setTab] = useState<"actions" | "sequences" | "automation">("actions");
  const [onlyMine, setOnlyMine] = useState(false);

  // Auto-Responder & AI Qualifier Studio state
  const [autoUnmarkOnSend, setAutoUnmarkOnSend] = useState(true);
  const [autoNextStepDays, setAutoNextStepDays] = useState("");
  const [breakOnReply, setBreakOnReply] = useState(true);
  const [breakOnStageChange, setBreakOnStageChange] = useState(false);
  const [breakOnDealWon, setBreakOnDealWon] = useState(true);
  const [autoRespEnabled, setAutoRespEnabled] = useState(false);
  const [autoRespChannel, setAutoRespChannel] = useState<"whatsapp" | "email" | "ai_draft">("ai_draft");
  const [autoRespAssetId, setAutoRespAssetId] = useState("");
  const [autoRespSequenceId, setAutoRespSequenceId] = useState("");
  const [aiQualEnabled, setAiQualEnabled] = useState(false);
  const [aiQualWelcome, setAiQualWelcome] = useState("");
  const [aiQualQuestionsText, setAiQualQuestionsText] = useState("");
  const [aiQualInstructions, setAiQualInstructions] = useState("");
  const [aiQualHandover, setAiQualHandover] = useState("");

  // Create / Edit sequence modal state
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
      (await api.get<{ settings: CrmAutomationSettingsData }>("/crm/leads/automation-settings")).settings,
    enabled: tab === "automation",
    staleTime: 30_000,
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
      toast.success("Auto-Responder and AI Qualifier settings saved.");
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
      api.post<{ ok: true }>(`/crm/engage/enrollments/${encodeURIComponent(enrollmentId)}/resume`, {}),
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
    mutationFn: ({ sequenceId, contactId }: { sequenceId: string; contactId: string }) =>
      api.post(`/crm/engage/sequences/${encodeURIComponent(sequenceId)}/enroll`, { contactId }),
    onSuccess: (_d, vars) => {
      setEnrollContactId("");
      toast.success("Lead enrolled in sequence.");
      void qc.invalidateQueries({ queryKey: ["crm-sequence-enrollments", vars.sequenceId] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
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
  const sequences = sequencesQuery.data ?? [];
  const assets = assetsQuery.data ?? [];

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
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
        <Badge tone={tone}>{items.length}</Badge>
      </div>
      {items.length === 0 ? (
        <Card className="px-4 py-3 text-xs text-subtle">Nothing in {title.toLowerCase()}.</Card>
      ) : (
        <div className="space-y-2">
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
              <Card
                key={item.enrollmentId}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                data-testid={`action-row-${item.enrollmentId}`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/app/leads?contact=${encodeURIComponent(item.contactId)}`}
                      className="font-semibold text-fg hover:underline"
                    >
                      {label}
                    </Link>
                    <Badge tone="brand">{item.sequenceName}</Badge>
                    <Badge tone="neutral">
                      Step {item.currentStepIndex + 1} of {Math.max(1, item.totalSteps)}
                    </Badge>
                    {item.step && <Badge tone="neutral">{item.step.kind.replace(/_/g, " ")}</Badge>}
                  </div>
                  <p className="text-[13px] font-medium text-fg/90">
                    {item.step?.title || "Scheduled follow-up"}
                  </p>
                  {mergedPreview && (
                    <p className="line-clamp-2 text-xs text-muted">{mergedPreview}</p>
                  )}
                  <p className="text-xs text-subtle" title={fullDate(item.nextDueAt)}>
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
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );

  return (
    <div data-testid="sequences-actions-page">
      <PageHeader
        title="Actions and Sequences"
        description="Complete due follow-ups in one tap and manage multi-channel cadences with pinned pause and resume."
        actions={
          <Button onClick={openCreateModal} data-testid="new-sequence-btn">
            <IconPlus className="h-4 w-4" />
            New sequence
          </Button>
        }
      />

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <ScrollRow
          role="tablist"
          aria-label="Actions and Sequences tabs"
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
              "rounded-md px-3 py-1.5 text-[13px] max-sm:min-h-11",
              tab === "actions"
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid="tab-actions-center"
          >
            Actions Command Center
            {totalActions > 0 && (
              <span className="ml-1.5 rounded-full bg-brand/15 px-1.5 text-[11px] font-semibold text-fg">
                {totalActions}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "sequences"}
            onClick={() => setTab("sequences")}
            className={cn(
              "rounded-md px-3 py-1.5 text-[13px] max-sm:min-h-11",
              tab === "sequences"
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid="tab-sequences"
          >
            Sequences
            <span className="ml-1.5 rounded-full bg-fill px-1.5 text-[11px] font-semibold text-muted">
              {sequences.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "automation"}
            onClick={() => setTab("automation")}
            className={cn(
              "rounded-md px-3 py-1.5 text-[13px] max-sm:min-h-11",
              tab === "automation"
                ? "bg-surface font-medium text-fg shadow-card"
                : "text-muted hover:text-fg",
            )}
            data-testid="tab-automation-studio"
          >
            Auto-Responder & AI Qualifier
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

      {tab === "actions" ? (
        actionsQuery.isPending ? (
          <div className="space-y-3">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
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
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2" data-testid="automation-qualifier-studio">
          {/* Inbound Auto-Responder & Pipeline Rules */}
          <Card className="space-y-4 p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-fg">Inbound Auto-Responder</h2>
                <p className="mt-0.5 text-xs text-muted">
                  Queue a tailored first-touch response and default sequence the second a new lead arrives.
                </p>
              </div>
              <Switch
                checked={autoRespEnabled}
                onChange={setAutoRespEnabled}
                label="Enable Auto-Responder"
                data-testid="auto-responder-toggle"
              />
            </div>

            <div className="space-y-3 border-t border-line pt-3">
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
              <Field label="Auto-attach tracked brochure or micro-page">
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

            <div className="space-y-2.5 border-t border-line pt-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-subtle">
                Pipeline & Sequence Break Rules
              </h3>
              <Switch
                checked={autoUnmarkOnSend}
                onChange={setAutoUnmarkOnSend}
                label="Auto-unmark Uncontacted badge after first message"
                showLabel
              />
              <Field label="Default auto next-step reminder (days, optional)">
                {(props) => (
                  <Input
                    {...props}
                    type="number"
                    min={1}
                    max={365}
                    placeholder="e.g. 3"
                    value={autoNextStepDays}
                    onChange={(e) => setAutoNextStepDays(e.target.value)}
                    className="h-8 !w-32 text-xs"
                  />
                )}
              </Field>
              <div className="space-y-1.5 pt-1 text-xs text-fg">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={breakOnReply}
                    onChange={(e) => setBreakOnReply(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-line-strong accent-brand"
                  />
                  Stop active sequences automatically when lead replies
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={breakOnStageChange}
                    onChange={(e) => setBreakOnStageChange(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-line-strong accent-brand"
                  />
                  Stop active sequences when lead stage changes
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={breakOnDealWon}
                    onChange={(e) => setBreakOnDealWon(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-line-strong accent-brand"
                  />
                  Stop active sequences when linked deal is marked Won
                </label>
              </div>
            </div>
          </Card>

          {/* AI Lead Qualifier Studio */}
          <Card className="space-y-4 p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-fg">AI Lead Qualifier Studio</h2>
                <p className="mt-0.5 text-xs text-muted">
                  Guide every AI SDR Co-Pilot pre-draft with your greeting, qualification questions, and handover trigger.
                </p>
              </div>
              <Switch
                checked={aiQualEnabled}
                onChange={setAiQualEnabled}
                label="Enable AI Qualifier"
                data-testid="ai-qualifier-toggle"
              />
            </div>

            <div className="space-y-3 border-t border-line pt-3">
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
                    placeholder={"What timeline are you aiming for?\nWhat budget range works best for your project?"}
                  />
                )}
              </Field>
              <Field label="Business instructions & tone">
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

              <div className="rounded-lg border border-line bg-fill/35 p-3 text-xs">
                <p className="mb-1 font-semibold text-muted">Live Draft Preview</p>
                <p className="whitespace-pre-wrap text-fg">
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

            <div className="flex justify-end border-t border-line pt-3">
              <Button
                variant="primary"
                loading={saveAutomationMutation.isPending}
                onClick={() => saveAutomationMutation.mutate()}
                data-testid="save-automation-settings-btn"
              >
                <IconCheck className="h-4 w-4" />
                Save Automation Settings
              </Button>
            </div>
          </Card>
        </div>
      ) : sequencesQuery.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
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
                Create your first sequence
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="sequences-list">
          {sequences.map((seq) => {
            const steps = extractSteps(seq);
            const isPaused = seq.status === "paused";
            const busy =
              toggleSequenceMutation.isPending && toggleSequenceMutation.variables?.id === seq.id;

            return (
              <Card
                key={seq.id}
                className="flex flex-col justify-between p-4"
                data-testid={`sequence-card-${seq.id}`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-fg">{seq.name}</h3>
                        <Badge
                          tone={isPaused ? "warn" : seq.status === "active" ? "ok" : "neutral"}
                          dot
                        >
                          {seq.status}
                        </Badge>
                        {seq.stopOnReply && <Badge tone="neutral">Stop on reply</Badge>}
                      </div>
                      {seq.description && (
                        <p className="mt-1 text-xs text-muted">{seq.description}</p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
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
                  </div>

                  {/* Step cadence preview */}
                  <ol className="mt-3 space-y-1.5 border-t border-line pt-3">
                    {steps.map((step, i) => (
                      <li
                        key={step.id || i}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="truncate text-fg">
                          <span className="mr-1.5 font-mono text-subtle">{i + 1}.</span>
                          {step.title}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <Badge tone="neutral">{step.kind.replace(/_/g, " ")}</Badge>
                          <span className="font-mono text-[11px] text-subtle">
                            {formatDelay(step.delayMs)}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs">
                  <span className="text-subtle">
                    {steps.length} {steps.length === 1 ? "step" : "steps"} · {seq.timezone}
                  </span>
                  <div className="flex items-center gap-1">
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
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Edit sequence ${seq.name}`}
                      onClick={() => openEditModal(seq)}
                      data-testid={`sequence-edit-btn-${seq.id}`}
                    >
                      <IconEdit className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Delete sequence ${seq.name}`}
                      onClick={() => deleteSequenceMutation.mutate(seq.id)}
                      data-testid={`sequence-delete-btn-${seq.id}`}
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create / Edit Sequence Modal */}
      <Dialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingSeqId ? "Edit follow-up sequence" : "Create follow-up sequence"}
        description="Pausing a sequence pins remaining step timers so resuming preserves exact follow-up intervals."
        className="max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditorOpen(false)}>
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
              {editingSeqId ? "Save sequence" : "Create sequence"}
            </Button>
          </>
        }
      >
        <div className="max-h-[72vh] space-y-4 overflow-y-auto pr-1">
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

          <div className="space-y-3 border-t border-line pt-3">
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
                Add step
              </Button>
            </div>

            {draftSteps.map((step, idx) => (
              <div
                key={step.localId}
                className="space-y-2.5 rounded-lg border border-line bg-fill/30 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-muted">Step {idx + 1}</span>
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

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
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
      </Dialog>

      {/* Sequence Enrollments Panel Modal */}
      <Dialog
        open={Boolean(enrollmentsSeq)}
        onClose={() => setEnrollmentsSeq(null)}
        title={`Enrollments: ${enrollmentsSeq?.name ?? ""}`}
        description="Enroll leads, inspect status buckets, and pause or resume individual timers."
        className="max-w-2xl"
        footer={
          <Button variant="secondary" onClick={() => setEnrollmentsSeq(null)}>
            Close
          </Button>
        }
      >
        <div className="space-y-4" data-testid="sequence-enrollments-panel">
          {/* Enroll Lead Picker */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-fill/35 p-3">
            <Select
              aria-label="Choose lead to enroll"
              value={enrollContactId}
              onChange={(e) => setEnrollContactId(e.target.value)}
              className="h-9 flex-1 text-xs"
            >
              <option value="">Pick a lead to enroll...</option>
              {(contactsPickerQuery.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name || c.phoneE164 || c.phone || c.email || c.id}
                </option>
              ))}
            </Select>
            <Button
              size="sm"
              variant="primary"
              disabled={!enrollContactId || !enrollmentsSeq}
              loading={enrollLeadMutation.isPending}
              onClick={() => {
                if (enrollmentsSeq && enrollContactId) {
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

          {/* Status Filter Tabs */}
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
            <div className="max-h-72 divide-y divide-line overflow-y-auto rounded-xl border border-line">
              {filteredEnrollments.map((en) => (
                <div
                  key={en.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/app/leads?contact=${encodeURIComponent(en.contactId)}`}
                        className="font-semibold text-fg hover:underline"
                      >
                        {en.contactName || en.contactPhone || en.contactEmail || "Lead"}
                      </Link>
                      <Badge tone="neutral">
                        Step {Math.min(en.currentStepIndex + 1, Math.max(1, en.totalSteps))} of{" "}
                        {Math.max(1, en.totalSteps)}
                      </Badge>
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
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-2 text-xs text-muted hover:text-fg"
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
    </div>
  );
}
