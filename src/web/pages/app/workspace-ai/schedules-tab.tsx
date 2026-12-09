/**
 * Workspace AI Schedules & Review Tab:
 * - Scheduled/triggered routines with daily unit budget, stop-condition auto-pause, and review mode
 * - Review Queue for pending outputs (Approve & Post / Reject) + attached Action Proposals
 * - Auditable Run Log with provider/model/fallback, token usage, and workspace tool trace
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { quickRetry } from "@/web/lib/quick-retry-pol1";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { ConfirmDialog, useDialogs } from "@/web/components/ui/confirm";
import { Field, Input, Select } from "@/web/components/ui/input";
import { Badge, Card, CopyButton, EmptyState, Skeleton, Switch } from "@/web/components/ui/misc";
import { IconClock, IconList, IconShieldAlert } from "@/web/components/ui/icon";
import { LoadError } from "@/web/components/load-error-t1g";
import {
  REASON_TEXT, ROUTINE_TRIGGERS, TEAMAI_CAPS, TRIGGER_LABEL, WEEKDAYS, describeSchedule, normalizeKnobs, whenInZone,
  type InstructionSet, type KnobSpec, type Routine, type RoutineOutput, type RoutineTrigger, type RunEntry, type TeamAiState, type UnusableItem,
} from "@/shared/teamai-td8";

const STATUS_TONE: Record<RunEntry["status"], "neutral" | "ok" | "warn" | "bad"> = {
  queued: "neutral",
  running: "neutral",
  done: "ok",
  skipped: "warn",
  failed: "bad",
};
const STATUS_TEXT: Record<RunEntry["status"], string> = {
  queued: "Waiting",
  running: "Running",
  done: "Done",
  skipped: "Skipped",
  failed: "Failed",
};

function canRunNow(ai: TeamAiState["ai"]) {
  return ai.on && (ai.source !== "none" || !!ai.keyProblem);
}

function formatWhen(iso: string | null) {
  return iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
}

function RoutineDialog({ s, initial, onClose }: { s: TeamAiState; initial: Routine | null; onClose: () => void }) {
  const qc = useQueryClient();
  const ins = useQuery({ queryKey: ["team-ai", "instructions"], queryFn: () => api.get<{ instructions: InstructionSet[] }>("/team-ai/instructions"), ...quickRetry });
  const usable = (ins.data?.instructions ?? []).filter((i) => i.shared || i.mine);

  const [v, setV] = useState({
    name: initial?.name ?? "",
    instructionId: initial?.instructionId ?? "",
    trigger: (initial?.trigger ?? "daily") as RoutineTrigger,
    hour: initial?.hour ?? 9,
    weekday: initial?.weekday ?? 1,
    formId: initial?.formId ?? "",
    projectId: initial?.projectId ?? "",
    output: (initial?.output ?? "draft") as RoutineOutput,
    channelId: initial?.channelId ?? "",
    reviewMode: (initial?.reviewMode ?? "review_queue") as "review_queue" | "auto",
    budgetDailyUnits: initial?.budgetDailyUnits ?? 200,
    maxToolCalls: initial?.maxToolCalls ?? 6,
    maxConsecutiveFailures: initial?.stopConditions?.maxConsecutiveFailures ?? 3,
    knobs: (initial?.knobs ?? []) as KnobSpec[],
  });

  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((o) => ({ ...o, [k]: x }));

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name: v.name,
        instructionId: v.instructionId,
        trigger: v.trigger,
        hour: v.hour,
        weekday: v.weekday,
        formId: v.formId || null,
        projectId: v.projectId || null,
        output: v.output,
        channelId: v.channelId || null,
        reviewMode: v.reviewMode,
        budgetDailyUnits: Number(v.budgetDailyUnits) || 200,
        maxToolCalls: Number(v.maxToolCalls) || 6,
        stopConditions: { maxConsecutiveFailures: Number(v.maxConsecutiveFailures) || 3 },
        knobs: normalizeKnobs(v.knobs),
      };
      return initial ? api.patch(`/team-ai/routines/${encodeURIComponent(initial.id)}`, payload) : api.create("/team-ai/routines", payload);
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["team-ai", "routines"] });
      toast.success("Routine saved");
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const ok = v.name.trim() && v.instructionId && (v.output !== "chat" || v.channelId) && (v.trigger !== "form_response" || v.formId);

  return (
    <Dialog
      open
      onClose={onClose}
      title={initial ? "Edit scheduled agent" : "New scheduled agent"}
      description="Runs a reusable Skill on schedule or trigger with strict daily budget & stop-condition caps."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!ok} onClick={() => save.mutate()} data-testid="routine-save">Save</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Name">{(x) => <Input {...x} value={v.name} onChange={(e) => set("name", e.target.value)} maxLength={TEAMAI_CAPS.nameChars} placeholder="Daily Acme Triage Summary" data-testid="routine-name" />}</Field>
        <Field label="Skill" hint={usable.length ? undefined : "Create a Skill first."}>
          {(x) => (
            <Select {...x} value={v.instructionId} onChange={(e) => set("instructionId", e.target.value)} data-testid="routine-ins">
              <option value="">Pick a skill</option>
              {usable.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Trigger">
          {(x) => (
            <Select {...x} value={v.trigger} onChange={(e) => set("trigger", e.target.value as RoutineTrigger)} data-testid="routine-trigger">
              {ROUTINE_TRIGGERS.map((t) => <option key={t} value={t}>{TRIGGER_LABEL[t]}</option>)}
            </Select>
          )}
        </Field>
        {(v.trigger === "daily" || v.trigger === "weekly") && (
          <div className="grid grid-cols-2 gap-3">
            {v.trigger === "weekly" && (
              <Field label="Day">{(x) => <Select {...x} value={String(v.weekday)} onChange={(e) => set("weekday", Number(e.target.value))}>{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</Select>}</Field>
            )}
            <Field label="Hour (workspace time)">
              {(x) => <Select {...x} value={String(v.hour)} onChange={(e) => set("hour", Number(e.target.value))}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>)}</Select>}
            </Field>
          </div>
        )}
        {v.trigger === "task_created" && (
          <Field label="Project">{(x) => <Select {...x} value={v.projectId} onChange={(e) => set("projectId", e.target.value)}><option value="">Any project</option>{s.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field>
        )}
        {v.trigger === "form_response" && (
          <Field label="Form">{(x) => <Select {...x} value={v.formId} onChange={(e) => set("formId", e.target.value)}><option value="">Pick a form</option>{s.forms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select>}</Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Output destination">
            {(x) => (
              <Select {...x} value={v.output} onChange={(e) => set("output", e.target.value as RoutineOutput)} data-testid="routine-output">
                <option value="draft">Review Queue / Run Log draft</option>
                <option value="chat">Post to channel</option>
              </Select>
            )}
          </Field>
          <Field label="Approval mode">
            {(x) => (
              <Select {...x} value={v.reviewMode} onChange={(e) => set("reviewMode", e.target.value as "review_queue" | "auto")}>
                <option value="review_queue">Hold in Review Queue</option>
                <option value="auto">Auto-deliver (for chat triggers)</option>
              </Select>
            )}
          </Field>
        </div>
        {v.output === "chat" && (
          <Field label="Channel">
            {(x) => <Select {...x} value={v.channelId} onChange={(e) => set("channelId", e.target.value)} data-testid="routine-channel"><option value="">Pick a channel</option>{s.channels.map((c) => <option key={c.id} value={c.id}>{c.private ? `${c.name} (private)` : c.name}</option>)}</Select>}
          </Field>
        )}
        <div className="grid grid-cols-3 gap-2">
          <Field label="Daily unit cap">{(x) => <Input {...x} type="number" min={10} max={5000} value={v.budgetDailyUnits} onChange={(e) => set("budgetDailyUnits", Number(e.target.value))} />}</Field>
          <Field label="Max tools/run">{(x) => <Input {...x} type="number" min={1} max={12} value={v.maxToolCalls} onChange={(e) => set("maxToolCalls", Number(e.target.value))} />}</Field>
          <Field label="Pause after fails">{(x) => <Input {...x} type="number" min={1} max={20} value={v.maxConsecutiveFailures} onChange={(e) => set("maxConsecutiveFailures", Number(e.target.value))} />}</Field>
        </div>
        <div className="space-y-2 rounded-lg border border-line bg-fill/30 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-fg">Parameters (knobs)</span>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              onClick={() => set("knobs", [...v.knobs, { key: `param_${v.knobs.length + 1}`, label: `Parameter ${v.knobs.length + 1}`, kind: "text", defaultValue: "" }])}
              data-testid="routine-add-knob"
            >
              Add parameter
            </Button>
          </div>
          {v.knobs.map((k, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_1fr_90px_auto] items-center gap-1.5">
              <Input aria-label="Parameter key" value={k.key} onChange={(e) => set("knobs", v.knobs.map((item, j) => j === idx ? { ...item, key: e.target.value } : item))} placeholder="key" />
              <Input aria-label="Parameter default" value={String(k.defaultValue ?? "")} onChange={(e) => set("knobs", v.knobs.map((item, j) => j === idx ? { ...item, defaultValue: e.target.value } : item))} placeholder="default value" />
              <Select aria-label="Parameter type" value={k.kind} onChange={(e) => set("knobs", v.knobs.map((item, j) => j === idx ? { ...item, kind: e.target.value as KnobSpec["kind"] } : item))}>
                <option value="text">Text</option>
                <option value="number">Number</option>
                <option value="boolean">Bool</option>
                <option value="select">Select</option>
              </Select>
              <Button size="sm" variant="ghost" type="button" onClick={() => set("knobs", v.knobs.filter((_, j) => j !== idx))}>Remove</Button>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

export function WorkspaceAiSchedulesTab({ s }: { s: TeamAiState }) {
  const qc = useQueryClient();
  const routinesQ = useQuery({ queryKey: ["team-ai", "routines"], queryFn: () => api.get<{ routines: Routine[] }>("/team-ai/routines"), ...quickRetry });
  const runsQ = useQuery({ queryKey: ["team-ai", "runs"], queryFn: () => api.get<{ runs: RunEntry[]; next: string | null }>("/team-ai/runs?limit=40"), ...quickRetry });

  const [edit, setEdit] = useState<{ r: Routine | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dryRunResult, setDryRunResult] = useState<{
    routineId: string;
    ok: boolean;
    steps: { label: string; ok: boolean; detail: string }[];
    unusableItems: UnusableItem[];
  } | null>(null);
  const [approveRun, setApproveRun] = useState<RunEntry | null>(null);
  const [channelId, setChannelId] = useState("");
  const [confirmProposal, setConfirmProposal] = useState<NonNullable<RunEntry["proposals"]>[number] | null>(null);
  const { confirm, dialogs } = useDialogs();

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["team-ai", "routines"] }),
      qc.invalidateQueries({ queryKey: ["team-ai", "runs"] }),
      qc.invalidateQueries({ queryKey: ["team-ai", "state"] }),
    ]);
  };

  const toggleRoutine = async (r: Routine, enabled: boolean) => {
    try { await api.patch(`/team-ai/routines/${encodeURIComponent(r.id)}`, { enabled }); await refreshAll(); }
    catch (e) { toast.error(errorMessage(e)); }
  };

  const runNow = async (r: Routine) => {
    setBusyId(r.id);
    try {
      const res = await api.post<RunEntry>(`/team-ai/routines/${encodeURIComponent(r.id)}/run`);
      await refreshAll();
      toast.success(res.status === "done" ? "Routine run finished" : res.reasonText ?? "Run did not execute");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  const deleteRoutine = async (r: Routine) => {
    if (!(await confirm({ title: `Delete ${r.name}?`, description: "Run history will be kept.", confirmLabel: "Delete", tone: "danger" }))) return;
    try { await api.del(`/team-ai/routines/${encodeURIComponent(r.id)}`); await refreshAll(); toast.success("Routine deleted"); }
    catch (e) { toast.error(errorMessage(e)); }
  };

  const decideReview = useMutation({
    mutationFn: ({ id, decision, channel }: { id: string; decision: "approve" | "reject"; channel?: string }) =>
      api.post(`/team-ai/runs/${encodeURIComponent(id)}/review`, { decision, ...(channel ? { channelId: channel } : {}) }),
    onSuccess: async () => {
      setApproveRun(null);
      setChannelId("");
      await refreshAll();
      toast.success("Review decision recorded");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const decideProposal = useMutation({
    mutationFn: ({ id, how, confirmed }: { id: string; how: "apply" | "dismiss"; confirmed?: boolean }) =>
      api.post(`/ask/proposals/${encodeURIComponent(id)}/${how}`, how === "apply" ? { confirmed: !!confirmed } : {}),
    onSuccess: async () => {
      setConfirmProposal(null);
      await refreshAll();
      toast.success("Proposal updated");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const deleteRun = async (r: RunEntry) => {
    if (!(await confirm({ title: "Delete this run record?", confirmLabel: "Delete", tone: "danger" }))) return;
    try { await api.del(`/team-ai/runs/${encodeURIComponent(r.id)}`); await refreshAll(); } catch (e) { toast.error(errorMessage(e)); }
  };

  const dryRun = async (r: Routine) => {
    setBusyId(`dry:${r.id}`);
    try {
      const res = await api.post<{ ok: boolean; routineId: string; steps: { label: string; ok: boolean; detail: string }[]; unusableItems: UnusableItem[] }>(
        `/team-ai/routines/${encodeURIComponent(r.id)}/dry-run`,
        {},
      );
      setDryRunResult(res);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  const routines = routinesQ.data?.routines ?? [];
  const runs = runsQ.data?.runs ?? [];
  const pendingReview = runs.filter((r) => r.reviewStatus === "pending_review");

  return (
    <section aria-label="Schedules and Review" className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold text-fg">Scheduled & Triggered Agents</h2>
            <p className="text-[13px] text-muted">Each routine has an owner, daily unit budget, max tool calls, and automatic stop on repeated failure.</p>
          </div>
          {s.isAdmin && (
            <Button size="sm" onClick={() => setEdit({ r: null })} disabled={routines.length >= s.caps.routinesMax} data-testid="routine-new">
              New routine
            </Button>
          )}
        </div>

        {routinesQ.isError && !routinesQ.data ? (
          <LoadError onRetry={() => routinesQ.refetch()} />
        ) : !routinesQ.data ? (
          <Skeleton className="h-20 rounded-xl" />
        ) : !routines.length ? (
          <EmptyState icon={<IconClock />} title="No scheduled routines" body={s.isAdmin ? "Schedule a Skill to check overdue work, triage queues, or form submissions." : "Workspace admins manage scheduled routines."} />
        ) : (
          <ul className="space-y-2" data-testid="routine-list">
            {routines.map((r) => (
              <li key={r.id}>
                <Card className="p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-[14px] font-semibold text-fg">{r.name}</p>
                        <Badge tone={r.reviewMode === "auto" ? "ok" : "brand"}>{r.reviewMode === "auto" ? "Auto-deliver" : "Review Queue"}</Badge>
                        {r.pausedReason && <Badge tone="warn">Auto-paused</Badge>}
                      </div>
                      <p className="text-[12.5px] text-muted">
                        {describeSchedule(r)} - Skill: {r.instructionName ?? "Deleted"} - Cap: {r.budgetDailyUnits ?? 200} units/day - Owner: {r.createdByName}
                        {r.enabled && r.nextRunAt ? ` - Next: ${whenInZone(r.nextRunAt, s.zone)}` : ""}
                      </p>
                      {r.pausedReason && (
                        <p className="flex items-center gap-1 text-[12px] text-warn">
                          <IconShieldAlert className="h-3.5 w-3.5" aria-hidden />
                          <span>{r.pausedReason}</span>
                        </p>
                      )}
                    </div>
                    {s.isAdmin && (
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Switch checked={r.enabled} onChange={(x) => void toggleRoutine(r, x)} label={`${r.name} active`} />
                        <Button size="sm" variant="secondary" loading={busyId === `dry:${r.id}`} onClick={() => void dryRun(r)} data-testid="routine-dry-run-btn">Dry run</Button>
                        <Button size="sm" variant="secondary" loading={busyId === r.id} disabled={!canRunNow(s.ai)} onClick={() => void runNow(r)}>Run now</Button>
                        <Button size="sm" variant="ghost" onClick={() => setEdit({ r })}>Edit</Button>
                        <Button size="sm" variant="ghost" onClick={() => void deleteRoutine(r)}>Delete</Button>
                      </div>
                    )}
                  </div>
                  {dryRunResult?.routineId === r.id && (
                    <div className="mt-3 rounded-lg border border-line bg-fill/40 p-3 text-[12.5px]" data-testid="routine-dry-run-result">
                      <p className="font-medium text-fg">
                        Dry run: {dryRunResult.ok ? "Ready (no side effects triggered)" : "Issues detected"}
                      </p>
                      <ul className="mt-1.5 space-y-1 text-muted">
                        {dryRunResult.steps.map((st, idx) => (
                          <li key={idx}>{st.ok ? "OK" : "Blocked"} - {st.label}: {st.detail}</li>
                        ))}
                      </ul>
                      {dryRunResult.unusableItems.length > 0 && (
                        <ul className="mt-2 space-y-1 text-bad">
                          {dryRunResult.unusableItems.map((u) => (
                            <li key={u.id}>{u.label}: {u.reason}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>

      {pendingReview.length > 0 && (
        <div className="space-y-3 border-t border-line pt-5" data-testid="review-queue">
          <h2 className="text-[15px] font-semibold text-fg">Review Queue ({pendingReview.length})</h2>
          <ul className="space-y-2">
            {pendingReview.map((r) => (
              <li key={r.id}>
                <Card className="space-y-2.5 border-brand/30 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-[14px] font-semibold text-fg">{r.label}</p>
                      <p className="text-[12px] text-muted">{formatWhen(r.createdAt)} - {r.provider || "AI"} ({r.units ?? 0} units)</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="secondary" onClick={() => decideReview.mutate({ id: r.id, decision: "reject" })} disabled={decideReview.isPending}>Reject</Button>
                      <Button size="sm" onClick={() => { setApproveRun(r); setChannelId(r.channelId ?? ""); }} disabled={decideReview.isPending}>Approve</Button>
                    </div>
                  </div>
                  {r.result && <p className="whitespace-pre-wrap rounded-lg bg-fill p-3 text-[13px] text-fg">{r.result}</p>}
                </Card>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-3 border-t border-line pt-5">
        <h2 className="text-[15px] font-semibold text-fg">Run Log</h2>
        {runsQ.isError && !runsQ.data ? (
          <LoadError onRetry={() => runsQ.refetch()} />
        ) : !runsQ.data ? (
          <Skeleton className="h-24 rounded-xl" />
        ) : !runs.length ? (
          <EmptyState icon={<IconList />} title="No agent runs yet" body="Routine runs and Skill trials appear here with tool traces and model usage." />
        ) : (
          <ul className="space-y-2" data-testid="run-list">
            {runs.map((r) => (
              <li key={r.id}>
                <Card className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[14px] text-fg">
                        <span className="font-semibold">{r.label}</span>{" "}
                        <span className="text-[12px] text-muted">{r.actorName} - {formatWhen(r.createdAt)}</span>
                      </p>
                      {(r.provider || r.tokensIn != null) && (
                        <p className="text-[11.5px] text-subtle">
                          {r.provider || "AI"} {r.model ? `(${r.model})` : ""} {r.tokensIn != null ? `- ${r.tokensIn} in / ${r.tokensOut ?? 0} out tokens (${r.units ?? 0} units)` : ""}
                          {r.fallbackReason ? ` - Fallback: ${r.fallbackReason}` : ""}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {r.reviewStatus && <Badge tone={r.reviewStatus === "approved" ? "ok" : r.reviewStatus === "rejected" ? "bad" : "warn"}>{r.reviewStatus}</Badge>}
                      <Badge tone={STATUS_TONE[r.status]}>{STATUS_TEXT[r.status]}</Badge>
                    </div>
                  </div>
                  {r.reason && <p className="text-[13px] text-muted">{r.reasonText ?? REASON_TEXT[r.reason] ?? r.reason}</p>}
                  {(r.proposals ?? []).filter((p) => p.status === "pending").map((p) => {
                    const proposalBusy = decideProposal.isPending && decideProposal.variables?.id === p.id;
                    return (
                      <div key={p.id} className="space-y-1.5 rounded-lg border border-line bg-elevated px-3 py-2 text-[12.5px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-fg">{p.title}</span>
                              {p.impactTier === "high" && <Badge tone="warn">High impact</Badge>}
                            </div>
                            {p.summary && <p className="mt-0.5 text-[12px] text-muted">{p.summary}</p>}
                          </div>
                          <div className="flex gap-1.5">
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={decideProposal.isPending}
                              onClick={() => decideProposal.mutate({ id: p.id, how: "dismiss" })}
                            >
                              Dismiss
                            </Button>
                            <Button
                              size="sm"
                              loading={proposalBusy && decideProposal.variables?.how === "apply"}
                              disabled={decideProposal.isPending}
                              onClick={() => (p.impactTier === "high"
                                ? setConfirmProposal(p)
                                : decideProposal.mutate({ id: p.id, how: "apply", confirmed: false }))}
                            >
                              Apply
                            </Button>
                          </div>
                        </div>
                        {p.warning && (
                          <p className="flex items-center gap-1.5 text-[12px] text-warn">
                            <IconShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
                            <span>{p.warning}</span>
                          </p>
                        )}
                      </div>
                    );
                  })}
                  {r.result && (
                    <details>
                      <summary className="cursor-pointer text-[12.5px] font-medium text-brand-hover">Show output</summary>
                      <p className="mt-2 whitespace-pre-wrap rounded-lg bg-fill p-3 text-[13px] text-fg">{r.result}</p>
                      <div className="mt-2 flex gap-2">
                        <CopyButton value={r.result} label="Copy" />
                        {(s.isAdmin || r.kind === "try") && <Button size="sm" variant="ghost" onClick={() => void deleteRun(r)}>Delete</Button>}
                      </div>
                    </details>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>

      {edit && <RoutineDialog s={s} initial={edit.r} onClose={() => setEdit(null)} />}

      <Dialog
        open={!!approveRun}
        onClose={() => setApproveRun(null)}
        title="Approve routine run"
        description="Approve this draft and optionally post it to a workspace channel."
        footer={
          <>
            <Button variant="secondary" onClick={() => setApproveRun(null)}>Cancel</Button>
            <Button loading={decideReview.isPending} onClick={() => decideReview.mutate({ id: approveRun!.id, decision: "approve", channel: channelId || undefined })}>
              {channelId ? "Approve and Post" : "Approve only"}
            </Button>
          </>
        }
      >
        <Field label="Optional channel to post result">
          {(x) => (
            <Select {...x} value={channelId} onChange={(e) => setChannelId(e.target.value)}>
              <option value="">Approve in log only (do not post)</option>
              {s.channels.map((c) => <option key={c.id} value={c.id}>{c.private ? `${c.name} (private)` : c.name}</option>)}
            </Select>
          )}
        </Field>
      </Dialog>

      <ConfirmDialog
        open={!!confirmProposal}
        onClose={() => setConfirmProposal(null)}
        onConfirm={() => {
          if (!confirmProposal) return;
          decideProposal.mutate({ id: confirmProposal.id, how: "apply", confirmed: true });
        }}
        busy={decideProposal.isPending}
        title="Confirm high-impact action"
        description={`Apply "${confirmProposal?.title ?? ""}"? ${confirmProposal?.warning || "This executes under your workspace permissions and records an audit receipt."}`}
        confirmLabel="Confirm and Apply"
        tone="primary"
      />

      {dialogs}
    </section>
  );
}
