/**
 * Wave K1: Notion + Macro inline AI & Selection BubbleMenu for Docs.
 * - markdownToDocNodes: pure converter turning plain/markdown AI output into structured Tiptap JSON nodes.
 * - DocBubbleMenu: floating selection toolbar (Bold, Italic, Code, 1-click + Task, inline Ask AI).
 * - DocInlineAiPrompt: slash-triggered (/ai) inline writer with quick chips, preview, and Insert/Discard.
 */
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { Editor, JSONContent } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { IconBold, IconClose, IconCode, IconItalic, IconListPlus, IconSparkle } from "@/web/components/ui/icon";
import type { DocAssistAction } from "@/shared/ai-doc-assist-k1";
import type { Project, Task } from "./data";

export function markdownToDocNodes(raw: string): JSONContent[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const nodes: JSONContent[] = [];
  let bullets: string[] = [];
  let ordered: string[] = [];

  const flushBullets = () => {
    if (!bullets.length) return;
    nodes.push({
      type: "bulletList",
      content: bullets.map((item) => ({
        type: "listItem",
        content: [{ type: "paragraph", content: [{ type: "text", text: item }] }],
      })),
    });
    bullets = [];
  };

  const flushOrdered = () => {
    if (!ordered.length) return;
    nodes.push({
      type: "orderedList",
      content: ordered.map((item) => ({
        type: "listItem",
        content: [{ type: "paragraph", content: [{ type: "text", text: item }] }],
      })),
    });
    ordered = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushBullets();
      flushOrdered();
      continue;
    }
    const ul = /^[-*]\s+(.+)$/.exec(trimmed);
    if (ul) {
      flushOrdered();
      bullets.push(ul[1]);
      continue;
    }
    const ol = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (ol) {
      flushBullets();
      ordered.push(ol[1]);
      continue;
    }
    flushBullets();
    flushOrdered();
    const h = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (h) {
      nodes.push({
        type: "heading",
        attrs: { level: h[1].length as 1 | 2 | 3 },
        content: [{ type: "text", text: h[2] }],
      });
    } else {
      nodes.push({
        type: "paragraph",
        content: [{ type: "text", text: trimmed }],
      });
    }
  }
  flushBullets();
  flushOrdered();
  return nodes;
}

interface DocAssistResponse {
  text: string;
  provider: string;
  fallback?: { reason: string; message: string };
}

interface SelectionSnap {
  from: number;
  to: number;
  text: string;
  left: number;
  top: number;
}

const SELECTION_PRESETS: { action: DocAssistAction; label: string }[] = [
  { action: "improve", label: "Improve writing" },
  { action: "shorten", label: "Make shorter" },
  { action: "expand", label: "Expand" },
  { action: "summarize", label: "Summarize" },
  { action: "action_items", label: "Extract tasks" },
];

export function DocBubbleMenu({
  editor,
  docId,
  docTitle,
  aiEnabled,
}: {
  editor: Editor | null;
  docId: string;
  docTitle: string;
  aiEnabled: boolean;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const boxRef = useRef<HTMLDivElement>(null);
  const [snap, setSnap] = useState<SelectionSnap | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const [creatingTask, setCreatingTask] = useState(false);
  const aiOpenRef = useRef(false);
  aiOpenRef.current = aiOpen;

  useEffect(() => {
    if (!editor || !editor.isEditable) return;
    const sync = () => {
      if (aiOpenRef.current) return;
      const { selection } = editor.state;
      if (selection instanceof NodeSelection || selection.empty || selection.from === selection.to || editor.isActive("codeBlock")) {
        setSnap((prev) => (prev ? null : prev));
        return;
      }
      const text = editor.state.doc.textBetween(selection.from, selection.to, " ").trim();
      if (!text) {
        setSnap((prev) => (prev ? null : prev));
        return;
      }
      const fromCoords = editor.view.coordsAtPos(selection.from);
      const toCoords = editor.view.coordsAtPos(selection.to);
      const midX = (fromCoords.left + toCoords.right) / 2;
      const left = Math.max(12, Math.min(midX - 150, window.innerWidth - 340));
      const top = fromCoords.top > 110 ? fromCoords.top - 44 : Math.max(56, toCoords.bottom + 8);
      setSnap((prev) => (prev && prev.from === selection.from && prev.to === selection.to && prev.text === text ? prev : { from: selection.from, to: selection.to, text, left, top }));
    };
    const onBlur = () => {
      setTimeout(() => {
        if (aiOpenRef.current) return;
        const active = document.activeElement;
        if (boxRef.current?.contains(active)) return;
        if (!editor.isFocused) setSnap(null);
      }, 120);
    };
    editor.on("selectionUpdate", sync);
    editor.on("focus", sync);
    editor.on("blur", onBlur);
    return () => {
      editor.off("selectionUpdate", sync);
      editor.off("focus", sync);
      editor.off("blur", onBlur);
    };
  }, [editor]);

  const assist = useMutation({
    mutationFn: (vars: { action: DocAssistAction; instruction?: string }) =>
      api.post<DocAssistResponse>("/ai/doc-assist", {
        action: vars.action,
        instruction: vars.instruction,
        selection: snap?.text,
        context: editor?.getText({ blockSeparator: "\n" }).slice(0, 6000),
        title: docTitle,
      }),
    onSuccess: (r) => {
      setResult(r.text);
      if (r.fallback) toast.message(r.fallback.message);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const resetAi = () => {
    setAiOpen(false);
    setResult(null);
    setInstruction("");
    assist.reset();
    editor?.commands.focus();
  };

  const makeTaskFromSelection = async () => {
    if (!snap || creatingTask) return;
    setCreatingTask(true);
    try {
      let projectList = qc.getQueryData<Project[]>(["projects"]);
      if (!projectList) {
        const fetched = await api.get<{ projects: Project[] }>("/projects");
        projectList = fetched.projects;
        qc.setQueryData(["projects"], projectList);
      }
      const target = projectList.find((p) => !p.archived) ?? projectList[0];
      if (!target) {
        toast.info("Create a project in Tasks first to turn text into a task.");
        return;
      }
      const title = snap.text.replace(/\s+/g, " ").trim().slice(0, 180);
      const r = await api.create<{ task: Task }>("/tasks", {
        title,
        projectId: target.id,
        notes: `From doc: ${docTitle || "Untitled"}\n/app/docs/${docId}`,
      });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      void qc.invalidateQueries({ queryKey: ["backlinks"] });
      editor?.commands.setTextSelection(snap.to);
      setSnap(null);
      toast.success(`Created ${r.task.ref}`, {
        action: { label: "Open", onClick: () => navigate(`/app/tasks?view=list&task=${encodeURIComponent(r.task.id)}`) },
      });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setCreatingTask(false);
    }
  };

  if (!editor || !snap) return null;

  const replaceSelection = () => {
    if (!result) return;
    const nodes = markdownToDocNodes(result);
    editor.chain().focus().insertContentAt({ from: snap.from, to: snap.to }, nodes.length ? nodes : result).run();
    resetAi();
    setSnap(null);
  };

  const insertBelow = () => {
    if (!result) return;
    const nodes = markdownToDocNodes(result);
    editor.chain().focus().insertContentAt(snap.to, nodes.length ? nodes : result).run();
    resetAi();
    setSnap(null);
  };

  return (
    <div
      ref={boxRef}
      data-testid="doc-bubble-menu"
      className="fixed z-30"
      style={{ left: snap.left, top: snap.top }}
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
          e.preventDefault();
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          resetAi();
          setSnap(null);
        }
      }}
    >
      <div className="flex items-center gap-0.5 rounded-xl border border-line bg-elevated p-1 shadow-pop">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBold().run()}
          aria-label="Bold"
          aria-pressed={editor.isActive("bold")}
          className={cn("inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg", editor.isActive("bold") && "bg-brand-soft text-brand-hover")}
        >
          <IconBold className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          aria-label="Italic"
          aria-pressed={editor.isActive("italic")}
          className={cn("inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg", editor.isActive("italic") && "bg-brand-soft text-brand-hover")}
        >
          <IconItalic className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleCode().run()}
          aria-label="Inline code"
          aria-pressed={editor.isActive("code")}
          className={cn("inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg", editor.isActive("code") && "bg-brand-soft text-brand-hover")}
        >
          <IconCode className="h-3.5 w-3.5" />
        </button>
        <span className="mx-0.5 h-4 w-px bg-line" aria-hidden />
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void makeTaskFromSelection()}
          disabled={creatingTask}
          data-testid="bubble-create-task"
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-fg hover:bg-hover disabled:opacity-50"
        >
          <IconListPlus className="h-3.5 w-3.5 text-brand-hover" aria-hidden />
          <span>Task</span>
        </button>
        {aiEnabled && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { setAiOpen((v) => !v); setResult(null); }}
            data-testid="bubble-ask-ai"
            className={cn("inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-fg hover:bg-hover", aiOpen && "bg-brand-soft text-brand-hover")}
          >
            <IconSparkle className="h-3.5 w-3.5 text-brand-hover" aria-hidden />
            <span>Ask AI</span>
          </button>
        )}
      </div>

      {aiOpen && (
        <div className="mt-1.5 w-[min(24rem,calc(100vw-1.5rem))] space-y-2.5 rounded-xl border border-line bg-elevated p-3 shadow-pop" data-testid="bubble-ai-panel">
          {!result ? (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (instruction.trim()) assist.mutate({ action: "custom", instruction: instruction.trim() });
                }}
                className="flex gap-1.5"
              >
                <Input
                  autoFocus
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder="Tell AI what to do with this text..."
                  aria-label="AI instruction"
                  className="h-8 text-[12.5px]"
                />
                <Button size="sm" type="submit" disabled={!instruction.trim() || assist.isPending} loading={assist.isPending}>
                  Run
                </Button>
              </form>
              <div className="flex flex-wrap gap-1.5">
                {SELECTION_PRESETS.map((p) => (
                  <button
                    key={p.action}
                    type="button"
                    disabled={assist.isPending}
                    onClick={() => assist.mutate({ action: p.action })}
                    className="rounded-md border border-line bg-surface px-2 py-1 text-[12px] text-fg hover:bg-hover disabled:opacity-50"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-surface p-2.5 text-[12.5px] leading-relaxed text-fg" data-testid="bubble-ai-preview">
                {result}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <Button size="sm" variant="ghost" onClick={resetAi}>Discard</Button>
                <Button size="sm" variant="secondary" onClick={insertBelow}>Insert below</Button>
                <Button size="sm" onClick={replaceSelection} data-testid="bubble-ai-replace">Replace</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const DRAFT_PRESETS: { action: DocAssistAction; label: string; instruction?: string }[] = [
  { action: "draft", label: "Draft an outline", instruction: "Draft a structured outline for this page." },
  { action: "summarize", label: "Summarize this doc" },
  { action: "action_items", label: "List action items" },
  { action: "draft", label: "Write next steps", instruction: "Write concise next steps with clear owners." },
];

export function DocInlineAiPrompt({
  editor,
  open,
  onClose,
  docTitle,
}: {
  editor: Editor | null;
  open: boolean;
  onClose: () => void;
  docTitle: string;
}) {
  const [instruction, setInstruction] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setInstruction("");
      setPreview(null);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const assist = useMutation({
    mutationFn: (vars: { action: DocAssistAction; instruction?: string }) =>
      api.post<DocAssistResponse>("/ai/doc-assist", {
        action: vars.action,
        instruction: vars.instruction,
        context: editor?.getText({ blockSeparator: "\n" }).slice(0, 6000),
        title: docTitle,
      }),
    onSuccess: (r) => {
      setPreview(r.text);
      if (r.fallback) toast.message(r.fallback.message);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!open || !editor) return null;

  const insertPreview = () => {
    if (!preview) return;
    const nodes = markdownToDocNodes(preview);
    editor.chain().focus().insertContent(nodes.length ? nodes : preview).run();
    onClose();
  };

  const closeAndFocus = () => {
    onClose();
    editor.commands.focus();
  };

  return (
    <div
      role="dialog"
      aria-label="Ask AI to write"
      data-testid="doc-inline-ai"
      className="my-3 space-y-2.5 rounded-xl border border-brand/30 bg-elevated p-3.5 shadow-card"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          closeAndFocus();
        }
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-brand-hover">
          <IconSparkle className="h-4 w-4" aria-hidden />
          Ask AI to write
        </span>
        <button type="button" onClick={closeAndFocus} aria-label="Close AI writer" className="rounded p-1 text-muted hover:bg-hover hover:text-fg">
          <IconClose className="h-3.5 w-3.5" />
        </button>
      </div>

      {!preview ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (instruction.trim()) assist.mutate({ action: "draft", instruction: instruction.trim() });
            }}
            className="flex flex-wrap gap-2"
          >
            <Input
              ref={inputRef}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="Describe what you want AI to draft..."
              aria-label="Prompt for AI writer"
              className="min-w-[14rem] flex-1"
              data-testid="doc-inline-ai-input"
            />
            <Button size="sm" type="submit" disabled={!instruction.trim() || assist.isPending} loading={assist.isPending} data-testid="doc-inline-ai-go">
              Generate
            </Button>
          </form>
          <div className="flex flex-wrap gap-1.5">
            {DRAFT_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={assist.isPending}
                onClick={() => assist.mutate({ action: p.action, instruction: p.instruction })}
                className="rounded-lg border border-line bg-surface px-2.5 py-1 text-[12px] text-fg hover:bg-hover disabled:opacity-50"
              >
                {p.label}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="space-y-2.5">
          <div className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-surface p-3 text-[13px] leading-relaxed text-fg" data-testid="doc-inline-ai-preview">
            {preview}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={closeAndFocus}>Discard</Button>
            <Button size="sm" variant="secondary" onClick={() => setPreview(null)}>Try again</Button>
            <Button size="sm" onClick={insertPreview} data-testid="doc-inline-ai-insert">Insert</Button>
          </div>
        </div>
      )}
    </div>
  );
}
