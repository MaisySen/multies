import { useState } from "react";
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
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconOverdue,
  IconPause,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconRepeat,
  IconTrash,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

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

interface DraftStep {
  localId: string;
  kind: StepKind;
  delayValue: string;
  delayUnit: "hours" | "days";
  title: string;
  subject: string;
  templateBody: string;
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
      templateBody: "Hi @clientName, thanks for reaching out. When is a good time for a quick chat?",
    },
    {
      localId: "st-2",
      kind: "email",
      delayValue: "1",
      delayUnit: "days",
      title: "Follow-up email",
      subject: "Quick follow-up for @clientName",
      templateBody: "Hi @clientName, checking in to see if you had any questions.",
    },
  ];
}

export function SequencesActionsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"actions" | "sequences">("actions");
  const [onlyMine, setOnlyMine] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  // Create sequence form state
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

  const createSequenceMutation = useMutation({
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
        };
      });
      return api.post<{ id: string }>("/crm/engage/sequences", {
        name: seqName.trim(),
        description: seqDesc.trim(),
        stopOnReply,
        timezone: seqTimezone.trim() || "UTC",
        steps,
      });
    },
    onSuccess: () => {
      toast.success("Follow-up sequence created.");
      setSeqName("");
      setSeqDesc("");
      setDraftSteps(defaultDraftSteps());
      setCreateOpen(false);
      setTab("sequences");
      void qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
    },
    onError: (err) => showError(err as Error),
  });

  const overdue = actionsQuery.data?.overdue ?? [];
  const dueNow = actionsQuery.data?.dueNow ?? [];
  const upcoming = actionsQuery.data?.upcoming ?? [];
  const totalActions = overdue.length + dueNow.length + upcoming.length;
  const sequences = sequencesQuery.data ?? [];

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
            return (
              <Card
                key={item.enrollmentId}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                data-testid={`action-row-${item.enrollmentId}`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-fg">{label}</span>
                    <Badge tone="brand">{item.sequenceName}</Badge>
                    <Badge tone="neutral">
                      Step {item.currentStepIndex + 1} of {Math.max(1, item.totalSteps)}
                    </Badge>
                    {item.step && <Badge tone="neutral">{item.step.kind}</Badge>}
                  </div>
                  <p className="text-[13px] font-medium text-fg/90">
                    {item.step?.title || "Scheduled follow-up"}
                  </p>
                  {item.step?.templateBody && (
                    <p className="line-clamp-2 text-xs text-muted">{item.step.templateBody}</p>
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
                  <Button
                    size="sm"
                    variant="primary"
                    loading={
                      completeActionMutation.isPending &&
                      completeActionMutation.variables === item.enrollmentId
                    }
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
          <Button onClick={() => setCreateOpen(true)} data-testid="new-sequence-btn">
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
              tab === "actions" ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg",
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
              tab === "sequences" ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg",
            )}
            data-testid="tab-sequences"
          >
            Sequences
            <span className="ml-1.5 rounded-full bg-fill px-1.5 text-[11px] font-semibold text-muted">
              {sequences.length}
            </span>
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
              <Button onClick={() => setCreateOpen(true)}>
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
              <Card key={seq.id} className="flex flex-col justify-between p-4" data-testid={`sequence-card-${seq.id}`}>
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-semibold text-fg">{seq.name}</h3>
                        <Badge tone={isPaused ? "warn" : seq.status === "active" ? "ok" : "neutral"} dot>
                          {seq.status}
                        </Badge>
                        {seq.stopOnReply && <Badge tone="neutral">Stop on reply</Badge>}
                      </div>
                      {seq.description && (
                        <p className="mt-1 text-xs text-muted">{seq.description}</p>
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
                  <ol className="mt-3 space-y-1.5 border-t border-line pt-3">
                    {steps.map((step, i) => (
                      <li key={step.id || i} className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate text-fg">
                          <span className="mr-1.5 font-mono text-subtle">{i + 1}.</span>
                          {step.title}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <Badge tone="neutral">{step.kind}</Badge>
                          <span className="font-mono text-[11px] text-subtle">
                            {formatDelay(step.delayMs)}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5 text-xs text-subtle">
                  <span>Timezone: {seq.timezone}</span>
                  <span>
                    {steps.length} {steps.length === 1 ? "step" : "steps"}
                  </span>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create Sequence Modal */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create follow-up sequence"
        description="Pausing a sequence pins remaining step timers so resuming preserves exact follow-up intervals."
        className="max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!seqName.trim() || draftSteps.length === 0}
              loading={createSequenceMutation.isPending}
              onClick={() => createSequenceMutation.mutate()}
              data-testid="create-sequence-submit"
            >
              <IconCheck className="h-4 w-4" />
              Create sequence
            </Button>
          </>
        }
      >
        <div className="space-y-4">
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
                    },
                  ])
                }
              >
                <IconPlus className="h-3.5 w-3.5" />
                Add step
              </Button>
            </div>

            {draftSteps.map((step, idx) => (
              <div key={step.localId} className="space-y-2.5 rounded-lg border border-line bg-fill/30 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-muted">Step {idx + 1}</span>
                  {draftSteps.length > 1 && (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove step ${idx + 1}`}
                      onClick={() =>
                        setDraftSteps((prev) => prev.filter((item) => item.localId !== step.localId))
                      }
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </Button>
                  )}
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

                {step.kind === "email" && (
                  <Input
                    aria-label={`Step ${idx + 1} email subject`}
                    placeholder="Email subject"
                    value={step.subject}
                    onChange={(e) =>
                      setDraftSteps((prev) =>
                        prev.map((item) =>
                          item.localId === step.localId ? { ...item, subject: e.target.value } : item,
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
    </div>
  );
}
