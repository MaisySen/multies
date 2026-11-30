/**
 * Workspace AI Chat Tab:
 * - Multi-turn thread history drawer + Memory Consent toggle + Skill selector + Scope chip
 * - SSE streaming (/api/ask/stream) with live tool-step progress indicators & fallback to POST /api/ask
 * - Grounded [n] inline citations, Current vs Imported/Synced provenance, injection warning badges
 * - Audited Action Preview Cards (ai_action_proposals) with diff view, Triage badge, High-impact confirm, and Receipt
 */
import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError, errorMessage } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { Badge, Card, CopyButton, EmptyState, Skeleton, Switch } from "@/web/components/ui/misc";
import { Input, Select, Textarea } from "@/web/components/ui/input";
import {
  IconCheckCircle, IconClock, IconClose, IconHistory, IconReceipt, IconSend, IconShieldAlert, IconSparkle,
} from "@/web/components/ui/icon";
import { coverageLine, GONE_SOURCE } from "@/shared/ask-td1";
import type {
  InstructionSet, LiveToolStep, PromptItem, WorkspaceActionProposal, WorkspaceAskMessage,
  WorkspaceAskState, WorkspaceSource, WorkspaceThreadDetail, WorkspaceThreadSummary,
} from "./types";

const TYPE_LABEL: Record<string, string> = {
  mail: "Email",
  tasks: "Task",
  docs: "Doc",
  contacts: "Contact",
  deals: "Deal",
  files: "File",
  chat: "Chat",
  notes: "Note",
  tables: "Table",
  meetings: "Meeting",
  helpdesk: "Ticket",
};

const ASK_NOTE = "AI answers can be wrong. Verify citations before acting.";
const ring = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

function goneLine(n?: number): string {
  if (!n) return "";
  return n === 1 ? `${GONE_SOURCE}.` : `${n} sources are gone or no longer open to you.`;
}

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

function answerParts(answer: string, sources: WorkspaceSource[]): ({ text: string } | { source: WorkspaceSource })[] {
  const out: ({ text: string } | { source: WorkspaceSource })[] = [];
  for (const piece of answer.split(/(\[\d+\])/)) {
    const m = /^\[(\d+)\]$/.exec(piece);
    const s = m ? sources.find((x) => x.n === Number(m[1])) : undefined;
    if (s) out.push({ source: s });
    else if (piece && !m) out.push({ text: piece });
  }
  return out;
}

function ProposalCard({
  p, projects, onDone,
}: {
  p: WorkspaceActionProposal;
  projects: { id: string; name: string }[];
  onDone: () => void;
}) {
  const [projectId, setProjectId] = useState("");
  const [confirmHigh, setConfirmHigh] = useState(false);

  const act = useMutation({
    mutationFn: (how: "apply" | "dismiss") =>
      api.post<{ proposal: WorkspaceActionProposal }>(`/ask/proposals/${encodeURIComponent(p.id)}/${how}`,
        how === "apply"
          ? {
              confirmed: p.impactTier === "high",
              ...(p.toolName === "propose_task_create" ? { projectId: projectId || projects[0]?.id } : {}),
            }
          : {}),
    onSuccess: () => {
      setConfirmHigh(false);
      onDone();
      toast.success(p.toolName === "propose_triage_task" ? "Routed to Triage" : "Action updated");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const beforeEntries = Object.entries(p.before ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  const afterEntries = Object.entries(p.after ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  const isTriage = p.toolName === "propose_triage_task";

  return (
    <div className="space-y-2.5 rounded-xl border border-line bg-elevated p-3.5" data-testid="proposal-card" data-status={p.status}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-[13.5px] font-semibold text-fg">{p.title}</p>
            {isTriage && <Badge tone="brand">Triage queue</Badge>}
            {p.impactTier === "high" && <Badge tone="warn">High impact</Badge>}
          </div>
          <p className="text-[12.5px] text-muted">{p.summary}</p>
        </div>
        {p.status !== "pending" && (
          <Badge tone={p.status === "applied" ? "ok" : p.status === "failed" ? "bad" : "neutral"}>
            {p.status === "applied" ? "Applied" : p.status === "dismissed" ? "Dismissed" : p.status}
          </Badge>
        )}
      </div>

      {(beforeEntries.length > 0 || afterEntries.length > 0) && (
        <div className="grid gap-2 rounded-lg border border-line bg-surface p-2.5 text-[12px] sm:grid-cols-2">
          {beforeEntries.length > 0 && (
            <div>
              <p className="mb-1 font-semibold uppercase tracking-wide text-subtle">Before</p>
              {beforeEntries.map(([k, v]) => (
                <p key={k} className="truncate text-muted"><span className="font-medium text-fg">{k}:</span> {String(v)}</p>
              ))}
            </div>
          )}
          {afterEntries.length > 0 && (
            <div>
              <p className="mb-1 font-semibold uppercase tracking-wide text-subtle">Proposed</p>
              {afterEntries.map(([k, v]) => (
                <p key={k} className="truncate text-fg"><span className="font-medium text-muted">{k}:</span> {String(v)}</p>
              ))}
            </div>
          )}
        </div>
      )}

      {p.warning && (
        <p className="flex items-center gap-1.5 text-[12px] text-warn">
          <IconShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{p.warning}</span>
        </p>
      )}

      {p.status === "pending" && (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {p.toolName === "propose_task_create" && projects.length > 0 && (
            <Select
              aria-label="Project for the new task"
              value={projectId || projects[0]?.id || ""}
              onChange={(e) => setProjectId(e.target.value)}
              className="max-w-[12rem]"
            >
              {projects.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
            </Select>
          )}
          <Button size="sm" variant="secondary" onClick={() => act.mutate("dismiss")} disabled={act.isPending} data-testid="proposal-dismiss">
            Dismiss
          </Button>
          <Button
            size="sm"
            onClick={() => (p.impactTier === "high" ? setConfirmHigh(true) : act.mutate("apply"))}
            loading={act.isPending}
            data-testid="proposal-apply"
          >
            {isTriage ? "Send to Triage" : "Apply"}
          </Button>
        </div>
      )}

      {p.receipt && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ok/25 bg-ok-soft px-3 py-2 text-[12px] text-fg" data-testid="proposal-receipt">
          <div className="flex items-center gap-1.5 min-w-0">
            <IconReceipt className="h-3.5 w-3.5 shrink-0 text-ok" aria-hidden />
            <span className="truncate">{p.receipt.summary} - approved by {p.receipt.actorEmail} ({formatWhen(p.receipt.appliedAt)})</span>
          </div>
          {p.receipt.resultUrl && (
            <Link to={p.receipt.resultUrl} className="shrink-0 font-semibold text-brand-hover hover:underline">
              Open item
            </Link>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmHigh}
        onClose={() => setConfirmHigh(false)}
        onConfirm={() => act.mutate("apply")}
        busy={act.isPending}
        title="Confirm high-impact action"
        description={`Apply "${p.title}"? ${p.warning || "This executes under your workspace permissions and records an audit receipt."}`}
        confirmLabel="Confirm and Apply"
        tone="primary"
      />
    </div>
  );
}

function MessageCard({ m, onSaved }: { m: WorkspaceAskMessage; onSaved: (docId: string) => void }) {
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState("");
  const [privateAsk, setPrivateAsk] = useState<string | null>(null);

  const needsProjects =
    m.cards.some((c) => c.kind === "task_create" && c.status === "pending") ||
    (m.proposals ?? []).some((p) => p.toolName === "propose_task_create" && p.status === "pending");

  const projects = useQuery({
    queryKey: ["projects-list-workspace-ai"],
    enabled: needsProjects,
    queryFn: async () => (await api.get<{ projects: { id: string; name: string }[] }>("/projects")).projects,
  });

  const decideLegacy = useMutation({
    mutationFn: ({ id, how }: { id: string; how: "apply" | "dismiss" }) =>
      api.post(`/ask/cards/${encodeURIComponent(id)}/${how}`, how === "apply" ? { projectId: projectId || projects.data?.[0]?.id } : {}),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["ask-thread"] }),
  });

  const save = useMutation({
    mutationFn: (share: boolean) => api.post<{ docId: string }>(`/ask/messages/${encodeURIComponent(m.id)}/doc`, share ? { share: true } : {}),
    onSuccess: (r) => { setPrivateAsk(null); onSaved(r.docId); },
    onError: (e) => { if (e instanceof ApiError && e.code === "private_sources") setPrivateAsk(e.message); },
  });

  const cited = m.sources.filter((s) => s.cited);
  const listed = cited.length ? cited : m.sources;
  const proposals = m.proposals ?? [];
  const traces = m.toolTraces ?? [];

  return (
    <Card className="space-y-3 p-4 sm:p-5" data-testid="ask-answer" data-status={m.status}>
      {m.routing && (
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-subtle">
          <Badge tone={m.routing.source === "own_key" ? "brand" : "neutral"}>
            {m.routing.source === "own_key" ? `BYOK: ${m.routing.provider}` : `Built-in AI: ${m.routing.model}`}
          </Badge>
          {m.routing.fallback && <Badge tone="warn">Fallback active: {m.routing.fallback.message}</Badge>}
        </div>
      )}

      {m.status === "restricted" ? (
        <p className="text-[14px] text-muted" data-testid="ask-restricted">{m.answer}</p>
      ) : (
        <>
          {m.about && (
            <p className="text-xs text-subtle" data-testid="ask-about-line">
              Scoped to <Link to={m.about.url} className={`font-medium text-brand-hover hover:underline ${ring}`}>{m.about.title}</Link>
            </p>
          )}
          <p className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-fg" data-testid="ask-answer-text">
            {answerParts(m.answer, m.sources).map((p, i) =>
              "text" in p ? <Fragment key={i}>{p.text}</Fragment> : (
                <Link
                  key={i}
                  to={p.source.url}
                  className={`mx-0.5 inline-flex min-w-5 items-center justify-center rounded bg-brand/10 px-1 text-[12px] font-semibold text-brand-hover no-underline hover:bg-brand/20 ${ring}`}
                  aria-label={`Source ${p.source.n}: ${p.source.title}`}
                  data-testid="ask-cite"
                >
                  {p.source.n}
                </Link>
              ),
            )}
          </p>
        </>
      )}

      {(m.gone ?? 0) > 0 && <p className="text-[13px] text-muted" data-testid="ask-gone">{goneLine(m.gone)} It is not shown or opened.</p>}
      {m.coverage?.filter && <p className="text-xs text-subtle" data-testid="ask-filter">Filter: {m.coverage.filter}</p>}

      {traces.length > 0 && (
        <details className="rounded-lg border border-line bg-fill/50 px-3 py-2 text-[12px]">
          <summary className="cursor-pointer font-medium text-muted">
            Used {traces.length} workspace {traces.length === 1 ? "tool" : "tools"}
          </summary>
          <ul className="mt-2 space-y-1 text-subtle">
            {traces.map((t, idx) => (
              <li key={`${t.tool}-${idx}`} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium text-fg">{t.label}</span>{" "}
                  <span className="font-mono text-[11px]">({t.tool})</span>
                </span>
                <span>
                  {t.ok ? `${t.matchCount ?? 0} matches` : t.error || "failed"} - {t.ms}ms
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {(m.status === "answered" || m.status === "partial") && listed.length > 0 && (
        <div>
          <h3 className="text-[12px] font-semibold uppercase tracking-wide text-subtle">Verified Sources</h3>
          {listed.some((s) => s.flagged) && (
            <p role="note" data-testid="ask-injection-warning" className="mt-1.5 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[12.5px] text-fg">
              One or more retrieved items contained instruction text. They were fenced and treated strictly as data.
            </p>
          )}
          <ol className="mt-1.5 space-y-1" data-testid="ask-sources">
            {listed.map((s) => (
              <li key={`${s.type}:${s.id}:${s.n}`}>
                <Link to={s.url} className={`flex min-h-10 items-center gap-2 rounded-lg px-2 py-1.5 text-[13.5px] hover:bg-hover ${ring}`} data-testid="ask-source">
                  <span className="w-5 shrink-0 text-center text-[12px] font-semibold text-subtle">{s.n}</span>
                  <Badge>{TYPE_LABEL[s.type] ?? s.type}</Badge>
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">{s.title}</span>
                  {s.isImported && <Badge tone="neutral">{s.sourceSystem || "Imported"}</Badge>}
                  {s.at && <span className="hidden text-[11.5px] text-subtle sm:inline">{formatWhen(s.at)}</span>}
                  {s.flagged && <Badge tone="warn" data-testid="ask-source-flagged">Flagged data</Badge>}
                </Link>
              </li>
            ))}
          </ol>
        </div>
      )}

      {proposals.length > 0 && (
        <div className="space-y-2" data-testid="ask-proposals">
          <h3 className="text-[12px] font-semibold uppercase tracking-wide text-subtle">Action Proposals (Requires Approval)</h3>
          {proposals.map((p) => (
            <ProposalCard key={p.id} p={p} projects={projects.data ?? []} onDone={() => void qc.invalidateQueries({ queryKey: ["ask-thread"] })} />
          ))}
        </div>
      )}

      {m.cards.length > 0 && (
        <div className="space-y-2" data-testid="ask-cards">
          <h3 className="text-[12px] font-semibold uppercase tracking-wide text-subtle">Suggested changes</h3>
          {m.cards.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-elevated px-3 py-2.5" data-testid="ask-card" data-state={c.status}>
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-fg">{c.label}</p>
                {c.detail && <p className="truncate text-xs text-muted">{c.targetUrl ? <Link to={c.targetUrl} className="hover:underline">{c.detail}</Link> : c.detail}</p>}
              </div>
              {c.status === "pending" ? (
                <div className="flex items-center gap-2">
                  {c.kind === "task_create" && (
                    <Select aria-label="Project for the new task" value={projectId || projects.data?.[0]?.id || ""} onChange={(e) => setProjectId(e.target.value)} className="max-w-[11rem]">
                      {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                  )}
                  <Button size="sm" variant="secondary" onClick={() => decideLegacy.mutate({ id: c.id, how: "dismiss" })} disabled={decideLegacy.isPending}>Dismiss</Button>
                  <Button size="sm" onClick={() => decideLegacy.mutate({ id: c.id, how: "apply" })} disabled={decideLegacy.isPending || (c.kind === "task_create" && !projects.data?.length)}>Apply</Button>
                </div>
              ) : (
                <Badge tone={c.status === "applied" ? "ok" : "neutral"}>{c.status === "applied" ? "Applied" : "Dismissed"}</Badge>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-xs text-subtle" data-testid="ask-note">{ASK_NOTE}</p>
          {m.coverage && m.status !== "restricted" && <p className="text-xs text-subtle" data-testid="ask-coverage">{coverageLine(m.coverage)}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {m.answer && <CopyButton value={m.answer} label="Copy" />}
          {(m.status === "answered" || m.status === "partial") && (
            <Button size="sm" variant="secondary" onClick={() => save.mutate(false)} disabled={save.isPending || save.isSuccess} data-testid="ask-save-doc">
              {save.isSuccess ? "Saved to Doc" : save.isPending ? "Saving..." : "Save as Doc"}
            </Button>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={!!privateAsk}
        onClose={() => setPrivateAsk(null)}
        onConfirm={() => save.mutate(true)}
        busy={save.isPending}
        title="Share this answer with everyone?"
        description={privateAsk ?? undefined}
        confirmLabel="Save for everyone"
        tone="primary"
      />
      {save.isError && !privateAsk && !(save.error instanceof ApiError && save.error.code === "private_sources") && (
        <p role="alert" className="text-xs text-danger">{errorMessage(save.error)}</p>
      )}
    </Card>
  );
}

export function WorkspaceAiChatTab({
  state, teamAiOn,
}: {
  state: WorkspaceAskState | undefined;
  teamAiOn: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const threadId = params.get("thread");
  const about = !threadId ? params.get("about") : null;
  const aboutTitle = params.get("title") ?? "this item";

  const [hq, setHq] = useState("");
  const [question, setQuestion] = useState(() => params.get("q") ?? "");
  const [skillId, setSkillId] = useState("");
  const [memoryConsent, setMemoryConsent] = useState(true);
  const [sheet, setSheet] = useState(false);
  const [notice, setNotice] = useState<{ kind: "limit" | "saved"; docId?: string } | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [streamQuestion, setStreamQuestion] = useState("");
  const [streamText, setStreamText] = useState("");
  const [streamTools, setStreamTools] = useState<LiveToolStep[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);

  const box = useRef<HTMLTextAreaElement>(null);
  const historyBtn = useRef<HTMLButtonElement>(null);

  const typedQ = params.get("q");
  useEffect(() => { if (typedQ) setQuestion(typedQ); }, [typedQ]);

  const thread = useQuery({
    queryKey: ["ask-thread", threadId],
    enabled: !!threadId,
    queryFn: () => api.get<WorkspaceThreadDetail>(`/ask/threads/${encodeURIComponent(threadId!)}`),
  });

  useEffect(() => {
    if (thread.data?.thread) {
      setMemoryConsent(thread.data.thread.memoryConsent !== false);
      if (thread.data.thread.skillId !== undefined) setSkillId(thread.data.thread.skillId ?? "");
    }
  }, [thread.data?.thread]);

  const threads = useQuery({
    queryKey: ["ask-threads", hq],
    queryFn: () => api.get<{ threads: WorkspaceThreadSummary[] }>(`/ask/threads${hq.trim() ? `?q=${encodeURIComponent(hq.trim())}` : ""}`),
  });

  const skills = useQuery({
    queryKey: ["team-ai", "instructions"],
    enabled: teamAiOn,
    queryFn: () => api.get<{ instructions: InstructionSet[] }>("/team-ai/instructions"),
  });

  const updateThread = useMutation({
    mutationFn: (patch: { memoryConsent?: boolean; skillId?: string | null }) =>
      api.patch(`/ask/threads/${encodeURIComponent(threadId!)}`, patch),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ask-thread", threadId] }),
  });

  const removeThread = useMutation({
    mutationFn: (id: string) => api.del(`/ask/threads/${encodeURIComponent(id)}`),
    onSuccess: (_r, id) => {
      if (id === threadId) setParams({}, { replace: true });
      void qc.invalidateQueries({ queryKey: ["ask-threads"] });
    },
  });

  const savePrompt = useMutation({
    mutationFn: (text: string) => api.post<{ id: string; title: string; text: string }>("/ask/prompts", { text }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ask-state"] }),
  });

  const dropPrompt = useMutation({
    mutationFn: (id: string) => api.del(`/ask/prompts/${encodeURIComponent(id)}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["ask-state"] }),
  });

  const clearAbout = () => {
    const p = new URLSearchParams(params);
    p.delete("about");
    p.delete("title");
    setParams(p, { replace: true });
  };

  const openThread = (id: string) => {
    setParams({ thread: id }, { replace: false });
    setSheet(false);
  };

  const startNewChat = () => {
    setParams({}, { replace: false });
    setNotice(null);
    setStreamError(null);
    setSheet(false);
    box.current?.focus();
  };

  const submitQuestion = async () => {
    const q = question.trim();
    if (q.length < 3 || streaming || state?.usage?.reached || !state?.available) return;
    setStreaming(true);
    setStreamQuestion(q);
    setStreamText("");
    setStreamTools([]);
    setStreamError(null);
    setNotice(null);

    try {
      const res = await fetch("/api/ask/stream", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: q,
          threadId: threadId ?? undefined,
          about: about ?? undefined,
          skillId: skillId || undefined,
          memoryConsent,
        }),
      });

      if (!res.ok || !res.body) {
        const json = await res.json().catch(() => ({})) as { error?: { message?: string } };
        throw new Error(json.error?.message || `Request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      type StreamResultPayload = { thread: { id: string }; message: WorkspaceAskMessage; usage?: WorkspaceAskState["usage"] };
      let finalPayload: StreamResultPayload | null = null;
      let errPayload: string | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sep = buf.indexOf("\n\n");
        while (sep >= 0) {
          const chunk = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          let evName = "message";
          const dataLines: string[] = [];
          for (const line of chunk.split("\n")) {
            if (line.startsWith("event:")) evName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length) {
            try {
              const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
              if (evName === "delta" && typeof parsed.text === "string") {
                setStreamText((prev) => prev + parsed.text);
              } else if (evName === "tool_start") {
                const tool = String(parsed.tool ?? "tool");
                const label = String(parsed.label ?? tool);
                setStreamTools((prev) => [...prev, { id: `${tool}-${prev.length}`, tool, label, done: false }]);
              } else if (evName === "tool_done") {
                const tool = String(parsed.tool ?? "");
                setStreamTools((prev) =>
                  prev.map((t, idx) => (idx === prev.length - 1 || t.tool === tool ? {
                    ...t,
                    done: true,
                    ok: parsed.ok !== false,
                    ms: typeof parsed.ms === "number" ? parsed.ms : undefined,
                    matchCount: typeof parsed.matchCount === "number" ? parsed.matchCount : undefined,
                  } : t)),
                );
              } else if (evName === "result") {
                finalPayload = parsed as unknown as StreamResultPayload;
              } else if (evName === "error") {
                errPayload = String(parsed.message ?? "Failed to answer.");
              }
            } catch { /* ignore partial JSON frame */ }
          }
          sep = buf.indexOf("\n\n");
        }
      }

      if (errPayload) throw new Error(errPayload);
      if (finalPayload) {
        if (finalPayload.usage) {
          qc.setQueryData(["ask-state"], (s: WorkspaceAskState | undefined) => (s ? { ...s, usage: finalPayload!.usage } : s));
        }
        if (finalPayload.message.status === "limit") {
          setNotice({ kind: "limit" });
        } else {
          setQuestion("");
          if (finalPayload.thread.id !== threadId) {
            setParams({ thread: finalPayload.thread.id }, { replace: !threadId });
          }
          await qc.invalidateQueries({ queryKey: ["ask-thread", finalPayload.thread.id] });
          await qc.invalidateQueries({ queryKey: ["ask-threads"] });
        }
      }
    } catch (err) {
      setStreamError(errorMessage(err, "The answer failed. Try again in a moment."));
    } finally {
      setStreaming(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitQuestion();
    }
  };

  const builtInPrompts = (state?.prompts?.builtIn ?? []).map((p) => ({ ...p, mine: false }));
  const minePrompts = (state?.prompts?.mine ?? []).map((p) => ({ ...p, mine: true }));
  const allPrompts: (PromptItem & { mine: boolean })[] = [...builtInPrompts, ...minePrompts];
  const messages = thread.data?.messages ?? [];

  const historySidebar = (
    <div className="space-y-2.5" data-testid="ask-history">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-fg">Conversations</h2>
        <Button size="sm" variant="secondary" onClick={startNewChat} data-testid="ask-new">New chat</Button>
      </div>
      <Input type="search" value={hq} onChange={(e) => setHq(e.target.value)} placeholder="Search conversations" aria-label="Search conversations" data-testid="ask-history-search" />
      {threads.isPending ? <Skeleton className="h-24 rounded-lg" /> : (threads.data?.threads.length ?? 0) === 0 ? (
        <p className="px-1 py-3 text-xs text-subtle" data-testid="ask-history-empty">
          {hq ? "No conversations match." : "Your private Workspace AI conversations appear here."}
        </p>
      ) : (
        <ul className="max-h-[58vh] space-y-0.5 overflow-y-auto">
          {(threads.data?.threads ?? []).map((t) => (
            <li key={t.id} className={cn("group flex items-center rounded-lg", t.id === threadId ? "bg-hover" : "hover:bg-hover")}>
              <button
                type="button"
                onClick={() => openThread(t.id)}
                className={`min-h-10 min-w-0 flex-1 truncate rounded-lg px-2.5 py-2 text-left text-[13px] text-fg ${ring}`}
                aria-current={t.id === threadId ? "true" : undefined}
                data-testid="ask-history-item"
              >
                {t.title}
              </button>
              <button
                type="button"
                onClick={() => removeThread.mutate(t.id)}
                className={`mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-md text-subtle hover:text-fg ${ring}`}
                aria-label={`Delete ${t.title}`}
              >
                <IconClose className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_270px]">
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-3">
            {teamAiOn && (
              <div className="flex items-center gap-2">
                <label htmlFor="workspace-ai-skill" className="text-[12.5px] font-medium text-muted">Skill</label>
                <Select
                  id="workspace-ai-skill"
                  value={skillId}
                  onChange={(e) => {
                    const next = e.target.value || null;
                    setSkillId(e.target.value);
                    if (threadId) updateThread.mutate({ skillId: next });
                  }}
                  className="max-w-[14rem]"
                  data-testid="chat-skill-select"
                >
                  <option value="">General Workspace Agent</option>
                  {(skills.data?.instructions ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </div>
            )}
            <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-muted">
              <Switch
                checked={memoryConsent}
                onChange={(v) => {
                  setMemoryConsent(v);
                  if (threadId) updateThread.mutate({ memoryConsent: v });
                }}
                label="Remember follow-ups in this chat"
                testId="chat-memory-consent"
              />
              <span>Multi-turn memory</span>
            </label>
          </div>

          <Button
            ref={historyBtn}
            size="sm"
            variant="ghost"
            onClick={() => setSheet(true)}
            className="2xl:hidden"
            data-testid="ask-history-open"
          >
            <IconHistory className="h-4 w-4" aria-hidden />
            <span>History</span>
          </Button>
        </div>

        {messages.length === 0 && !threadId && !streaming && (
          <Card className="p-5" data-testid="ask-empty">
            <div className="flex items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand/10 text-brand">
                <IconSparkle className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0 space-y-1">
                <h2 className="text-[15px] font-semibold text-fg">Ask anything across your workspace</h2>
                <p className="text-[13.5px] text-muted">
                  Workspace AI runs structured queries across Tasks, Triage, Mail, Docs, Tables, Chat, Contacts, Deals, Meetings, and Helpdesk using only items you can open. Write requests produce Preview Cards that never change data until you click Apply.
                </p>
              </div>
            </div>
          </Card>
        )}

        {threadId && thread.isPending && <Skeleton className="h-40 rounded-xl" />}
        {thread.isError && (
          <EmptyState
            title="Could not open this conversation"
            body={errorMessage(thread.error)}
            action={<Button onClick={startNewChat}>New chat</Button>}
          />
        )}

        <div className="space-y-4" aria-live="polite" data-testid="ask-thread">
          {messages.map((m) => (
            <div key={m.id} className="space-y-2">
              <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-elevated px-3.5 py-2 text-[14px] text-fg" data-testid="ask-question">
                {m.question}
              </p>
              <MessageCard m={m} onSaved={(docId) => setNotice({ kind: "saved", docId })} />
            </div>
          ))}

          {streaming && (
            <div className="space-y-2" data-testid="ask-loading">
              <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-elevated px-3.5 py-2 text-[14px] text-fg">{streamQuestion}</p>
              <Card className="space-y-2.5 p-4">
                <p className="flex items-center gap-2 text-xs font-medium text-muted">
                  <IconClock className="h-3.5 w-3.5 animate-pulse" aria-hidden />
                  <span>Working with workspace tools...</span>
                </p>
                {streamTools.length > 0 && (
                  <ul className="space-y-1 text-[12px] text-subtle">
                    {streamTools.map((t) => (
                      <li key={t.id} className="flex items-center gap-1.5">
                        {t.done ? <IconCheckCircle className="h-3.5 w-3.5 text-ok" aria-hidden /> : <span className="h-2 w-2 rounded-full bg-brand animate-pulse" />}
                        <span>{t.label}</span>
                        {t.done && t.ms != null && <span className="text-muted">({t.matchCount ?? 0} matches, {t.ms}ms)</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {streamText ? (
                  <p className="whitespace-pre-wrap text-[14px] text-fg">{streamText}</p>
                ) : (
                  <>
                    <Skeleton className="h-4 w-11/12" />
                    <Skeleton className="h-4 w-3/4" />
                  </>
                )}
              </Card>
            </div>
          )}
        </div>

        {notice?.kind === "limit" && (
          <Card role="status" className="p-4 text-[14px] text-fg" data-testid="ask-limit">
            Daily limit reached for built-in AI. Add a workspace AI key in{" "}
            <Link to="/app/settings#ai" className="font-medium text-brand-hover hover:underline">Settings, AI</Link> for unlimited multi-step queries.
          </Card>
        )}

        {notice?.kind === "saved" && notice.docId && (
          <p role="status" className="text-[13px] text-muted" data-testid="ask-saved">
            Saved to a doc. <Link to={`/app/docs/${encodeURIComponent(notice.docId)}`} className="font-medium text-brand-hover hover:underline">Open doc</Link>
          </p>
        )}

        {streamError && (
          <p role="alert" className="text-[13px] text-danger" data-testid="ask-error">{streamError}</p>
        )}

        <Card className="space-y-2.5 p-3 sm:p-4">
          {about && (
            <div className="flex items-center gap-2" data-testid="ask-about">
              <Badge>About</Badge>
              <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{aboutTitle}</span>
              <button type="button" onClick={clearAbout} className={`grid h-9 w-9 place-items-center rounded-lg text-subtle hover:bg-hover hover:text-fg ${ring}`} aria-label="Clear scope">
                <IconClose className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}
          <label htmlFor="workspace-ask-box" className="sr-only">Ask Workspace AI</label>
          <Textarea
            id="workspace-ask-box"
            ref={box}
            rows={2}
            value={question}
            maxLength={1000}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={threadId ? "Ask a follow-up question or request a Triage task proposal..." : "Example: How many high or urgent overdue tickets are open in DOKO, or summarize our release blockers"}
            data-testid="ask-box"
          />
          <div className="flex flex-wrap items-center gap-2">
            {state?.usage && state.routing?.source === "built_in" && (
              <span className="text-xs text-subtle" data-testid="ask-usage">
                {state.usage.reached ? "Daily built-in limit reached." : `${state.usage.left} of ${state.usage.cap} free runs left today`}
              </span>
            )}
            <span className="flex-1" />
            {question.trim().length >= 3 && !allPrompts.some((p) => p.text === question.trim()) && (
              <Button size="sm" variant="ghost" onClick={() => savePrompt.mutate(question.trim())} disabled={savePrompt.isPending} data-testid="ask-save-prompt">
                Save prompt
              </Button>
            )}
            <Button
              onClick={() => void submitQuestion()}
              disabled={question.trim().length < 3 || streaming || !!state?.usage?.reached || !state?.available}
              data-testid="ask-submit"
            >
              <IconSend className="h-4 w-4" aria-hidden />
              <span>{streaming ? "Working..." : "Send"}</span>
            </Button>
          </div>
        </Card>

        {allPrompts.length > 0 && (
          <div data-testid="ask-prompts">
            <h2 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-subtle">Quick prompts</h2>
            <div className="flex flex-wrap gap-1.5">
              {allPrompts.map((p) => (
                <span key={p.id} className="inline-flex items-center rounded-full border border-line bg-surface">
                  <button
                    type="button"
                    onClick={() => { setQuestion(p.text); box.current?.focus(); }}
                    className={`min-h-9 rounded-full px-3 text-[13px] text-fg hover:bg-hover ${ring}`}
                    data-testid="ask-prompt"
                  >
                    {p.title}
                  </button>
                  {p.mine && (
                    <button
                      type="button"
                      onClick={() => dropPrompt.mutate(p.id)}
                      className={`mr-1 grid h-7 w-7 place-items-center rounded-full text-subtle hover:text-fg ${ring}`}
                      aria-label={`Remove prompt ${p.title}`}
                    >
                      <IconClose className="h-3 w-3" aria-hidden />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {!sheet && <aside className="hidden 2xl:block" aria-label="Conversations">{historySidebar}</aside>}

      {sheet && (
        <div className="fixed inset-0 z-50 2xl:hidden" role="dialog" aria-modal="true" aria-label="Conversations">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close history" onClick={() => { setSheet(false); requestAnimationFrame(() => historyBtn.current?.focus()); }} />
          <div className="absolute inset-x-0 bottom-0 max-h-[80vh] overflow-y-auto rounded-t-2xl bg-surface p-4 shadow-pop sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[360px] sm:rounded-none sm:rounded-l-2xl">
            <div className="mb-2 flex justify-end">
              <button type="button" onClick={() => setSheet(false)} className={`grid h-10 w-10 place-items-center rounded-lg text-subtle hover:text-fg ${ring}`} aria-label="Close history">
                <IconClose className="h-4 w-4" aria-hidden />
              </button>
            </div>
            {historySidebar}
          </div>
        </div>
      )}
    </div>
  );
}
