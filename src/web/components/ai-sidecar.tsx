import { askUsageLine } from "@/shared/ask-usage";
/**
 * Wave K1: Ambient Cmd+J AI Sidecar drawer rendered on top of any /app route.
 * Auto-detects the open Doc, Table, Task, Meeting, Contact, or Deal from URL + React Query cache,
 * streams Workspace AI (/api/ask/stream with POST /api/ask fallback), and lets users apply
 * audited Action Proposals without leaving the active page.
 */
import { Fragment, Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError, errorMessage } from "@/web/lib/api";
import type { AiSidecarOpenDetail } from "@/web/lib/shortcut-events";
import { AI_KEY_FIX_PATH } from "@/shared/ai-connect-ai2";
import { LoadErrorInline } from "@/web/components/load-error-t1g";
import { Badge, Card, CopyButton, Skeleton } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { useMaisyRecords } from "./maisy-records";
import { MaisyScope, type MaisyMode } from "./maisy-scope";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { Select, Textarea } from "@/web/components/ui/input";
import {
  IconCheckCircle, IconClose, IconExternalLink, IconPlus, IconReceipt, IconSend, IconShieldAlert, IconSparkle,
} from "@/web/components/ui/icon";
import type {
  LiveToolStep, WorkspaceActionProposal, WorkspaceAskMessage, WorkspaceAskState, WorkspaceSource, WorkspaceThreadDetail,
} from "@/web/pages/app/workspace-ai/types";
import type { MaisyPrefs } from "@/web/maisy/preferences";
import { lazyPage } from "@/web/components/lazy-page";
import { responseState } from "@/web/maisy/signals";

const MaisyAvatar = lazyPage(() => import("@/web/maisy/companion"), "MaisyAvatar", { quiet: true });

interface DetectedContext {
  about: string;
  label: string;
  title: string;
}

function detectPageContext(
  pathname: string,
  search: string,
  qc: ReturnType<typeof useQueryClient>,
): DetectedContext | null {
  const sp = new URLSearchParams(search);

  const docMatch = /^\/app\/docs\/([^/]+)/.exec(pathname);
  if (docMatch && !["learning", "links", "help-center", "sites"].includes(docMatch[1])) {
    const id = docMatch[1];
    const cachedDoc = qc.getQueryData<{ title?: string }>(["doc", id]);
    const cachedTable = qc.getQueryData<{ table?: { title?: string } }>(["table", id]);
    if (cachedTable?.table) {
      return { about: `tables:${id}`, label: "Table", title: cachedTable.table.title || "Current table" };
    }
    return { about: `docs:${id}`, label: "Doc", title: cachedDoc?.title || "Current doc" };
  }

  const taskParam = sp.get("task");
  const taskMatch = /^\/app\/tasks\/([^/]+)/.exec(pathname);
  const taskRef = taskParam || taskMatch?.[1];
  if (taskRef) {
    const detail = qc.getQueryData<{ task?: { id: string; ref: string; title: string } }>(["task", taskRef]);
    let found = detail?.task;
    if (!found) {
      for (const [, list] of qc.getQueriesData<{ id: string; ref: string; title: string }[]>({ queryKey: ["tasks"] })) {
        if (Array.isArray(list)) {
          const hit = list.find((t) => t.id === taskRef || t.ref === taskRef);
          if (hit) { found = hit; break; }
        }
      }
    }
    return {
      about: `tasks:${found?.id ?? taskRef}`,
      label: "Task",
      title: found ? `${found.ref} ${found.title}` : "Current task",
    };
  }

  const meetingMatch = /^\/app\/meetings\/([^/]+)/.exec(pathname);
  if (meetingMatch) {
    const m = qc.getQueryData<{ title?: string }>(["meeting", meetingMatch[1]]);
    return { about: `meetings:${meetingMatch[1]}`, label: "Meeting", title: m?.title || "Current meeting" };
  }

  const dealMatch = /^\/app\/deals\/([^/]+)/.exec(pathname);
  if (dealMatch) {
    const d = qc.getQueryData<{ name?: string; title?: string }>(["deal", dealMatch[1]]);
    return { about: `deals:${dealMatch[1]}`, label: "Deal", title: d?.name || d?.title || "Current deal" };
  }

  const contactMatch = /^\/app\/contacts\/([^/]+)/.exec(pathname);
  if (contactMatch && !["staff", "assets", "invoices", "portals", "companies"].includes(contactMatch[1])) {
    return { about: `contacts:${contactMatch[1]}`, label: "Contact", title: "Current contact" };
  }

  return null;
}

function quickSuggestionsFor(pathname: string, hasContext: boolean): string[] {
  if (hasContext) {
    if (pathname.startsWith("/app/docs/")) {
      return ["Summarise this doc", "List action items and owners", "Suggest next steps"];
    }
    if (pathname.startsWith("/app/tasks")) {
      return ["Summarise progress and blockers", "Draft a status update", "Suggest subtasks"];
    }
    if (pathname.startsWith("/app/meetings/")) {
      return ["Summarise decisions and follow-ups", "Extract action items"];
    }
  }
  if (pathname.startsWith("/app/mail") || pathname.startsWith("/app/inbox")) {
    return ["Summarise urgent unread emails", "Which customer threads need a reply today?"];
  }
  if (pathname.startsWith("/app/tasks")) {
    return ["What is overdue or due today?", "Summarise open blockers across my tasks"];
  }
  return ["Give me a concise morning brief", "What needs my attention today?"];
}

function renderInline(text: string, sources: WorkspaceSource[], prefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\[\d+\]|`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\((?:\/app\/[^)\s]+|https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(<Fragment key={`${prefix}-t${i++}`}>{text.slice(last, idx)}</Fragment>);
    const tok = m[0];
    const cite = /^\[(\d+)\]$/.exec(tok);
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
    if (cite) {
      const s = sources.find((x) => x.n === Number(cite[1]));
      if (s) {
        out.push(
          <Link
            key={`${prefix}-c${i++}`}
            to={s.url}
            className="mx-0.5 inline-flex min-w-5 items-center justify-center rounded bg-brand/10 px-1 text-[11.5px] font-semibold text-brand-hover hover:bg-brand/20"
            title={s.title}
          >
            {s.n}
          </Link>,
        );
      } else {
        out.push(<Fragment key={`${prefix}-r${i++}`}>{tok}</Fragment>);
      }
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      out.push(<code key={`${prefix}-k${i++}`} className="rounded bg-fill px-1 py-0.5 font-mono text-[12px] text-fg">{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      out.push(<strong key={`${prefix}-b${i++}`} className="font-semibold text-fg">{tok.slice(2, -2)}</strong>);
    } else if (link) {
      const [, label, href] = link;
      out.push(
        href.startsWith("/app/")
          ? <Link key={`${prefix}-l${i++}`} to={href} className="font-medium text-brand-hover underline">{label}</Link>
          : <a key={`${prefix}-a${i++}`} href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-hover underline">{label}</a>,
      );
    } else {
      out.push(<Fragment key={`${prefix}-r${i++}`}>{tok}</Fragment>);
    }
    last = idx + tok.length;
  }
  if (last < text.length) out.push(<Fragment key={`${prefix}-end`}>{text.slice(last)}</Fragment>);
  return out;
}

function CompactMarkdown({ answer, sources }: { answer: string; sources: WorkspaceSource[] }) {
  const lines = answer.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; text: string }[] = [];
  const flush = (k: string) => {
    if (!list.length) return;
    const Tag = list[0].ordered ? "ol" : "ul";
    blocks.push(
      <Tag key={k} className={list[0].ordered ? "list-decimal space-y-1 pl-4" : "list-disc space-y-1 pl-4"}>
        {list.map((it, idx) => <li key={idx} className="break-words">{renderInline(it.text, sources, `${k}-${idx}`)}</li>)}
      </Tag>,
    );
    list = [];
  };
  lines.forEach((line, i) => {
    const trim = line.trim();
    const ul = /^[-*]\s+(.+)$/.exec(trim);
    const ol = /^\d+\.\s+(.+)$/.exec(trim);
    const h = /^(#{1,3})\s+(.+)$/.exec(trim);
    if (ul) {
      if (list.length && list[0].ordered) flush(`l-${i}`);
      list.push({ ordered: false, text: ul[1] });
    } else if (ol) {
      if (list.length && !list[0].ordered) flush(`l-${i}`);
      list.push({ ordered: true, text: ol[1] });
    } else {
      flush(`l-${i}`);
      if (!trim) return;
      if (h) blocks.push(<p key={`h-${i}`} className="text-[13.5px] font-semibold text-fg">{renderInline(h[2], sources, `h-${i}`)}</p>);
      else blocks.push(<p key={`p-${i}`} className="whitespace-pre-wrap break-words">{renderInline(line, sources, `p-${i}`)}</p>);
    }
  });
  flush("l-end");
  return <div className="space-y-1.5 text-[13.5px] leading-relaxed text-fg">{blocks}</div>;
}

function SidecarProposalCard({ p, projects, onApplied }: { p: WorkspaceActionProposal; projects: { id: string; name: string }[]; onApplied: () => void }) {
  const [projectId, setProjectId] = useState("");
  const [confirmHigh, setConfirmHigh] = useState(false);

  const act = useMutation({
    mutationFn: (how: "apply" | "dismiss") =>
      api.post<{ proposal: WorkspaceActionProposal }>(
        `/ask/proposals/${encodeURIComponent(p.id)}/${how}`,
        how === "apply"
          ? {
              confirmed: p.impactTier === "high",
              ...(p.toolName === "propose_task_create" ? { projectId: projectId || projects[0]?.id } : {}),
            }
          : {},
      ),
    onSuccess: () => {
      setConfirmHigh(false);
      onApplied();
      toast.success(p.toolName === "propose_triage_task" ? "Routed to Triage" : "Action updated");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="space-y-2 rounded-lg border border-line bg-elevated p-2.5 text-[12.5px]" data-testid="sidecar-proposal">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-fg">{p.title}</p>
          <p className="text-muted">{p.summary}</p>
        </div>
        {p.status !== "pending" && (
          <Badge tone={p.status === "applied" ? "ok" : p.status === "failed" ? "bad" : "neutral"}>
            {p.status === "applied" ? "Applied" : p.status === "dismissed" ? "Dismissed" : p.status}
          </Badge>
        )}
      </div>
      {p.warning && (
        <p className="flex items-center gap-1 text-[11.5px] text-warn">
          <IconShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>{p.warning}</span>
        </p>
      )}
      {p.status === "pending" && (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {p.toolName === "propose_task_create" && projects.length > 0 && (
            <Select
              aria-label="Project for the new task"
              value={projectId || projects[0]?.id || ""}
              onChange={(e) => setProjectId(e.target.value)}
              className="h-8 max-w-[10rem] text-[12px]"
            >
              {projects.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
            </Select>
          )}
          <Button size="sm" variant="ghost" onClick={() => act.mutate("dismiss")} disabled={act.isPending}>Dismiss</Button>
          <Button size="sm" onClick={() => (p.impactTier === "high" ? setConfirmHigh(true) : act.mutate("apply"))} loading={act.isPending}>Apply</Button>
        </div>
      )}
      {p.receipt && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-ok/25 bg-ok-soft px-2.5 py-1.5 text-[11.5px] text-fg">
          <span className="flex min-w-0 items-center gap-1 truncate"><IconReceipt className="h-3 w-3 shrink-0 text-ok" aria-hidden />{p.receipt.summary}</span>
          {p.receipt.resultUrl && <Link to={p.receipt.resultUrl} className="shrink-0 font-semibold text-brand-hover hover:underline">Open</Link>}
        </div>
      )}
      <ConfirmDialog
        open={confirmHigh}
        onClose={() => setConfirmHigh(false)}
        onConfirm={() => act.mutate("apply")}
        busy={act.isPending}
        title="Confirm high-impact action"
        description={`Apply "${p.title}"? ${p.warning || "This executes under your permissions and records an audit receipt."}`}
        confirmLabel="Confirm and Apply"
        tone="primary"
      />
    </div>
  );
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function AiSidecar({
  maisy,
  open,
  onOpenChange,
  launch,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  maisy?: MaisyPrefs;
  launch: { seq: number; detail?: AiSidecarOpenDetail } | null;
}) {
  const loc = useLocation();
  const qc = useQueryClient();
  const [threadId, setThreadId] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [scopeIgnored, setScopeIgnored] = useState(false);
  const selection = useMaisyRecords();
  const [selectedMode, setMode] = useState<MaisyMode>("workspace");
  const [customScope, setCustomScope] = useState<{ about: string; title: string } | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [streamQuestion, setStreamQuestion] = useState("");
  const [streamText, setStreamText] = useState("");
  const [streamTools, setStreamTools] = useState<LiveToolStep[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastSeqRef = useRef<number>(0);

  const detected = open ? detectPageContext(loc.pathname, loc.search, qc) : null;
  useEffect(() => {
    setScopeIgnored(false);
    setCustomScope(null);
  }, [loc.pathname, loc.search]);

  const askState = useQuery({
    queryKey: ["ask-state"],
    enabled: open,
    queryFn: () => api.get<WorkspaceAskState>("/ask/workspace-state"),
  });

  const mode = askState.data?.lookupOnly ? "local" : selectedMode;
  const selectionMissing = mode === "selected" && (!askState.data?.selectionMax || !selection.records.length);
  const thread = useQuery({
    queryKey: ["ask-thread", threadId],
    enabled: open && !!threadId,
    queryFn: () => api.get<WorkspaceThreadDetail>(`/ask/threads/${encodeURIComponent(threadId!)}`),
  });

  const messages = thread.data?.messages ?? [];
  const needsProjects = messages.some((m) => (m.proposals ?? []).some((p) => p.toolName === "propose_task_create" && p.status === "pending"));
  const projects = useQuery({
    queryKey: ["projects-list-workspace-ai"],
    enabled: open && needsProjects,
    queryFn: async () => (await api.get<{ projects: { id: string; name: string }[] }>("/projects")).projects,
  });

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const active = document.activeElement;
      openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    } else if (!open && wasOpenRef.current) {
      const saved = openerRef.current;
      openerRef.current = null;
      if (saved?.isConnected) {
        const lost = !document.activeElement || document.activeElement === document.body;
        if (lost) saved.focus();
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const getFocusables = (panel: HTMLElement) =>
      Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => !el.closest("[aria-hidden='true'],[inert]") && el.getClientRects().length > 0,
      );
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("dialog[open]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenChange(false);
        return;
      }
      if (e.key === "Tab") {
        const panel = panelRef.current;
        if (!panel) return;
        const focusables = getFocusables(panel);
        if (!focusables.length) {
          e.preventDefault();
          panel.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !panel.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || !panel.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    const id = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input && !input.disabled) {
        input.focus();
        return;
      }
      const panel = panelRef.current;
      const first = panel ? getFocusables(panel)[0] : null;
      (first ?? panel)?.focus();
    });
    return () => { window.removeEventListener("keydown", onKey); cancelAnimationFrame(id); };
  }, [open, onOpenChange]);

  const activeScope = mode !== "workspace" || scopeIgnored
    ? null
    : customScope ?? (detected ? { about: detected.about, title: detected.title, label: detected.label } : null);

  const submitQuestion = async (override?: string, aboutOverride?: string) => {
    const q = (override ?? question).trim();
    if (q.length < 3 || selectionMissing || abortRef.current || streaming || !askState.data?.available) return;
    if (mode !== "local" && askState.data?.usage?.reached && askState.data?.routing?.source !== "own_key") return;

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setStreaming(true);
    setStreamQuestion(q);
    setStreamText("");
    setStreamTools([]);
    setStreamError(null);

    const reqBody = {
      question: q, mode,
      records: mode === "selected" ? selection.refs : undefined,
      threadId: threadId ?? undefined,
      about: mode === "workspace" ? aboutOverride ?? activeScope?.about ?? undefined : undefined,
      memoryConsent: true,
    };

    type StreamResult = { thread: { id: string }; message: WorkspaceAskMessage; usage?: WorkspaceAskState["usage"] };
    let finalPayload: StreamResult | null = null;
    let streamErrorEvent: { code: string; message: string } | null = null;
    let streamBroken = false;

    try {
      try {
        const res = await fetch("/api/ask/stream", {
          method: "POST",
          signal: ctrl.signal,
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(reqBody),
        });
        if (!res.ok || !res.body) {
          streamBroken = true;
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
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
                  if (evName === "delta" && typeof parsed.text === "string") setStreamText((p) => p + parsed.text);
                  else if (evName === "tool_start") {
                    const tool = String(parsed.tool ?? "tool");
                    setStreamTools((p) => [...p, { id: `${tool}-${p.length}`, tool, label: String(parsed.label ?? tool), done: false }]);
                  } else if (evName === "tool_done") {
                    const tool = String(parsed.tool ?? "");
                    setStreamTools((p) => {
                      let target = -1;
                      for (let idx = p.length - 1; idx >= 0; idx -= 1) {
                        if (!p[idx].done && p[idx].tool === tool) { target = idx; break; }
                      }
                      if (target < 0) return p;
                      return p.map((t, idx) => (idx === target ? { ...t, done: true, ok: parsed.ok !== false } : t));
                    });
                  } else if (evName === "result") finalPayload = parsed as unknown as StreamResult;
                  else if (evName === "error") {
                    streamErrorEvent = {
                      code: typeof parsed.code === "string" ? parsed.code : "error",
                      message: String(parsed.message ?? "Failed to answer."),
                    };
                  }
                } catch { /* ignore partial frame */ }
              }
              sep = buf.indexOf("\n\n");
            }
          }
        }
      } catch {
        if (ctrl.signal.aborted) return;
        streamBroken = true;
      }

      if (ctrl.signal.aborted) return;
      if (!finalPayload && (streamBroken || !streamErrorEvent)) {
        await qc.invalidateQueries({ queryKey: ["ask-threads"] });
        if (threadId) await qc.invalidateQueries({ queryKey: ["ask-thread", threadId] });
        throw new ApiError(503, "stream_interrupted", "Connection interrupted. Check chat history before retrying.");
      }
      if (streamErrorEvent) {
        throw new ApiError(400, streamErrorEvent.code, streamErrorEvent.message);
      }
      if (finalPayload) {
        const usage = finalPayload.usage;
        if (usage) qc.setQueryData(["ask-state"], (s: WorkspaceAskState | undefined) => (s ? { ...s, usage } : s));
        if (finalPayload.message.status === "limit") {
          setStreamError(finalPayload.message.answer);
          setQuestion(q);
          return;
        }
        setQuestion("");
        if (mode === "selected") selection.setRecords([]);
        setThreadId(finalPayload.thread.id);
        await qc.invalidateQueries({ queryKey: ["ask-thread", finalPayload.thread.id] });
        await qc.invalidateQueries({ queryKey: ["ask-threads"] });
      }
    } catch (err) {
      if (!ctrl.signal.aborted) setStreamError(errorMessage(err, "The answer failed. Try again in a moment."));
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setStreaming(false);
    }
  };

  useEffect(() => {
    if (!open || !launch || launch.seq === lastSeqRef.current) return;
    lastSeqRef.current = launch.seq;
    const d = launch.detail;
    if (!d) return;
    if (d.about) {
      setCustomScope({ about: d.about, title: d.title || "Selected item" });
      setScopeIgnored(false);
    }
    if (d.prompt) {
      setQuestion(d.prompt);
      if (mode === "workspace" && d.autoSubmit && !streaming) {
        void submitQuestion(d.prompt, d.about);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, launch]);

  const onInputKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitQuestion();
    }
  };

  const resetThread = () => {
    selection.setRecords([]);
    abortRef.current?.abort();
    setThreadId(null);
    setStreamText("");
    setStreamTools([]);
    setStreamError(null);
    inputRef.current?.focus();
  };

  if (!open) return null;

  const s = askState.data;
  const aiOff = !!s?.aiOff;
  const builtInUsage = mode !== "local" && !aiOff && s?.routing?.source !== "own_key" ? s?.usage : undefined;
  const blocked = !!builtInUsage?.reached;
  const suggestions = mode === "local" ? ["My overdue tasks", "Open tasks", "Tasks due this week"]
    : mode !== "workspace" ? [] : quickSuggestionsFor(loc.pathname, !!activeScope);
  const headerIconBtnCls =
    "grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg max-sm:h-11 max-sm:w-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

  return (
    <div className="fixed inset-0 z-40 flex justify-end" data-testid="ai-sidecar-backdrop">
      <div className="fixed inset-0 bg-black/15 backdrop-blur-[1px] sm:bg-black/10" onClick={() => onOpenChange(false)} aria-hidden />
      <aside
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Workspace AI sidecar"
        data-testid="ai-sidecar"
        className="relative z-10 flex h-full w-[min(28rem,100vw)] flex-col border-l border-line bg-surface shadow-pop focus:outline-none"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            {maisy ? (
              <Suspense fallback={<IconSparkle className="h-4 w-4" aria-hidden />}>
                <MaisyAvatar manual={maisy.quiet} state={responseState(streaming, !!streamText, !!streamError)} />
              </Suspense>
            ) : (
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-hover">
                <IconSparkle className="h-4 w-4" aria-hidden />
              </span>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-[14px] font-semibold text-fg">Workspace AI</h2>
              <p className="truncate text-[11.5px] text-subtle">
                {aiOff ? "AI paused" : s?.routing?.source === "own_key" ? `${s.routing.providerName || s.routing.provider} (${s.routing.model || "default"})` : "Grounded across your workspace"}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {threadId && (
              <button type="button" onClick={resetThread} title="New chat" aria-label="New chat" className={headerIconBtnCls}>
                <IconPlus className="h-4 w-4" />
              </button>
            )}
            <Link
              to={threadId ? `/app/ai?thread=${encodeURIComponent(threadId)}` : "/app/ai"}
              onClick={() => onOpenChange(false)}
              title="Open full Workspace AI"
              aria-label="Open full Workspace AI"
              className={headerIconBtnCls}
            >
              <IconExternalLink className="h-4 w-4" />
            </Link>
            <button type="button" onClick={() => onOpenChange(false)} title="Close (Esc)" aria-label="Close AI sidecar" data-testid="ai-sidecar-close" className={headerIconBtnCls}>
              <IconClose className="h-4 w-4" />
            </button>
          </div>
        </header>

        {activeScope && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-fill/50 px-4 py-2 text-[12px]" data-testid="ai-sidecar-scope">
            <span className="min-w-0 truncate text-muted">
              Scoped to <strong className="font-medium text-fg">{activeScope.title}</strong>
            </span>
            <button type="button" onClick={() => setScopeIgnored(true)} className="shrink-0 text-[11.5px] font-medium text-brand-hover hover:underline">
              Whole workspace
            </button>
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {askState.isPending && !s && (
            <div className="space-y-2"><Skeleton className="h-14 rounded-xl" /><Skeleton className="h-24 rounded-xl" /></div>
          )}

          {askState.isError && !s && (
            <LoadErrorInline onRetry={() => void askState.refetch()} />
          )}

          {!!threadId && thread.isPending && !thread.data && !(askState.isPending && !s) && (
            <div className="space-y-2"><Skeleton className="h-14 rounded-xl" /><Skeleton className="h-24 rounded-xl" /></div>
          )}

          {!!threadId && thread.isError && !thread.data && (
            <LoadErrorInline onRetry={() => void thread.refetch()} />
          )}

          {aiOff && (
            <Card className="border-warn/40 p-3.5 text-[13px]" role="status">
              <p className="font-semibold text-fg">Workspace AI is turned off</p>
              <p className="mt-1 text-muted">{s?.reason || "No workspace data is sent while AI is paused."}</p>
              {s?.canEnable && (
                <Link to={AI_KEY_FIX_PATH} onClick={() => onOpenChange(false)} className="mt-2 inline-block font-semibold text-brand-hover hover:underline">
                  Open AI settings
                </Link>
              )}
            </Card>
          )}

          {!(askState.isPending && !s) && !(askState.isError && !s) && !(threadId && !thread.data) && !aiOff && messages.length === 0 && !streaming && (
            <div className="space-y-3">
              <p className="text-[13px] text-muted">
                {mode === "local" ? "Find a record by keyword or check a live task count."
                  : mode === "selected" ? "Choose the records to compare, then ask Maisy a question."
                  : mode === "message" ? "Paste text to rewrite, summarise or translate."
                  : "Ask questions or propose tasks across Docs, Tasks, Mail, Chat, Meetings, and CRM without leaving this page."}
              </p>
              <div className="flex flex-wrap gap-1.5" data-testid="ai-sidecar-suggestions">
                {suggestions.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void submitQuestion(prompt)}
                    className="rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-left text-[12.5px] text-fg transition-colors hover:border-line-strong hover:bg-hover"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} className="space-y-2">
              <p className="ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md bg-brand-soft px-3 py-2 text-[13px] font-medium text-fg">
                {m.question}
              </p>
              <Card className="space-y-2.5 p-3">
                <CompactMarkdown answer={m.answer} sources={m.sources} />
                {(m.proposals ?? []).map((p) => (
                  <SidecarProposalCard
                    key={p.id}
                    p={p}
                    projects={projects.data ?? []}
                    onApplied={() => {
                      void qc.invalidateQueries({ queryKey: ["ask-thread", threadId] });
                      void qc.invalidateQueries({ queryKey: ["tasks"] });
                      void qc.invalidateQueries({ queryKey: ["projects"] });
                      void qc.invalidateQueries({ queryKey: ["docs"] });
                      void qc.invalidateQueries({ queryKey: ["my-work"] });
                    }}
                  />
                ))}
                {m.answer && (() => {
                  const cited = m.sources.filter((s) => s.cited).length;
                  return (
                    <div className="flex items-center justify-between border-t border-line pt-2 text-[11px] text-subtle">
                      <span className="flex flex-wrap gap-x-2 gap-y-1">
                        <span data-testid="ai-sidecar-answer-mode">{m.mode === "local"
                          ? "Local lookup · No model"
                          : m.mode === "selected"
                            ? `Selected records · ${cited} of ${m.sources.length} cited`
                            : m.mode === "message"
                              ? "Text only"
                              : m.presentation === "records"
                                ? "Workspace records · AI didn’t finish"
                                : m.routing?.source === "own_key"
                                  ? `Workspace AI · ${m.routing.provider}`
                                  : m.routing?.source === "built_in"
                                    ? "Workspace AI · Built-in model"
                                    : "Workspace answer"}</span>
                        {m.mode !== "selected" && m.mode !== "message" &&
                          <span data-testid="ai-sidecar-answer-sources">{cited} cited {cited === 1 ? "source" : "sources"}</span>}
                      </span>
                      <CopyButton value={m.answer} label="Copy" />
                    </div>
                  );
                })()}
              </Card>
            </div>
          ))}

          {streaming && (
            <div className="space-y-2" data-testid="ai-sidecar-streaming">
              <p className="ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-md bg-brand-soft px-3 py-2 text-[13px] font-medium text-fg">{streamQuestion}</p>
              <Card className="space-y-2 p-3">
                <p className="flex items-center gap-2 text-[12px] font-medium text-muted">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-brand" aria-hidden />
                  <span>Thinking...</span>
                </p>
                {streamTools.length > 0 && (
                  <ul className="space-y-1 text-[11.5px] text-subtle">
                    {streamTools.map((t) => (
                      <li key={t.id} className="flex items-center gap-1.5">
                        {t.done ? <IconCheckCircle className="h-3 w-3 text-ok" aria-hidden /> : <span className="h-2 w-2 rounded-full bg-brand/60" aria-hidden />}
                        <span>{t.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {streamText ? <CompactMarkdown answer={streamText} sources={[]} /> : <Skeleton className="h-10 rounded-lg" />}
              </Card>
            </div>
          )}

          {streamError && (
            <Card className="border-bad/30 p-3 text-[12.5px] text-bad" role="alert">
              {streamError}
            </Card>
          )}
        </div>

        <footer className="shrink-0 border-t border-line p-3">
          <MaisyScope previous={messages.at(-1)} selection={selection} selectionMax={s?.selectionMax} lookupOnly={s?.lookupOnly} mode={mode} onChange={setMode} disabled={streaming} />
          {builtInUsage && (
            <p className={`mb-2 text-[12px] ${blocked ? "text-warn" : "text-subtle"}`} data-testid="ai-sidecar-usage">
              {askUsageLine(builtInUsage)}{blocked && " Local lookup still works."}
            </p>
          )}
          <div className="flex items-end gap-2">
            <Textarea
              ref={inputRef}
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={onInputKey}
              disabled={aiOff || blocked || streaming}
              placeholder={mode === "local" ? "Search Multies or try My overdue tasks" : mode === "selected" ? "Ask about selected records" : mode === "message" ? "Paste text and instructions" : activeScope ? `Ask about ${activeScope.title}...` : "Ask anything across your workspace..."}
              aria-label="Ask Workspace AI"
              data-testid="ai-sidecar-input"
              className="min-h-[44px] flex-1 resize-none text-[13px]"
            />
            <Button
              size="sm"
              onClick={() => void submitQuestion()}
              disabled={aiOff || blocked || selectionMissing || streaming || question.trim().length < 3}
              loading={streaming}
              aria-label="Send to Workspace AI"
              data-testid="ai-sidecar-send"
              className="h-10 px-3"
            >
              <IconSend className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
