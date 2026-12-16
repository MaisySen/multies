/**
 * Conversational AI Form Copilot Slide-Over (TallyBot + Typeform AI parity).
 * Multi-turn chat backed by POST /api/forms/:id/v2/ai-chat with optional Website URL
 * brand/content extraction, narrated live build steps[], and 1-click Undo.
 */
import { useState } from "react";
import { toast } from "sonner";
import type { FormDefinitionV2 } from "@/shared/form-engine-v2";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { SlideOverDrawer } from "@/web/components/ui/studio-primitives";
import { AuroraAiAvatar, RadiantPromptInput } from "@/web/components/ui/kinetic-primitives";
import {
  IconCheck,
  IconGlobe,
  IconUndo,
} from "@/web/components/ui/icon";

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  steps?: string[];
  sourceUrl?: string;
}

interface AiChatResponse {
  reply: string;
  steps: string[];
  definition: FormDefinitionV2;
  applied: boolean;
  source: "ai" | "deterministic";
}

const STARTER_PROMPTS = [
  "Add a work email question, budget field, and NPS rating",
  "Switch to one-at-a-time layout with a dark theme",
  "Add conditional logic to show a follow-up when NPS is 6 or lower",
  "Add a booking scheduler and payment checkout at the end",
];

export function AiCopilotDrawer({
  open,
  onClose,
  formId,
  canUndo,
  onUndo,
  onDefinitionUpdated,
}: {
  open: boolean;
  onClose: () => void;
  formId: string;
  canUndo: boolean;
  onUndo: () => void;
  onDefinitionUpdated: (next: FormDefinitionV2) => void;
}) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [prompt, setPrompt] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [busy, setBusy] = useState(false);

  const sendMessage = async (overridePrompt?: string) => {
    const cleanPrompt = (overridePrompt ?? prompt).trim();
    const cleanUrl = sourceUrl.trim();
    const effectivePrompt = cleanPrompt || (cleanUrl ? `Build a form tailored to ${cleanUrl}` : "");
    if (!effectivePrompt || !formId || busy) return;

    const normalizedUrl = cleanUrl
      ? /^https?:\/\//i.test(cleanUrl)
        ? cleanUrl
        : `https://${cleanUrl}`
      : undefined;

    const userTurn: ChatTurn = {
      id: `u_${Date.now().toString(36)}`,
      role: "user",
      content: effectivePrompt,
      sourceUrl: normalizedUrl,
    };

    const nextHistory = [...turns, userTurn];
    setTurns(nextHistory);
    setPrompt("");
    setBusy(true);

    try {
      const res = await api.post<AiChatResponse>(
        `/forms/${encodeURIComponent(formId)}/v2/ai-chat`,
        {
          messages: nextHistory.slice(-20).map((m) => ({ role: m.role, content: m.content })),
          ...(normalizedUrl ? { sourceUrl: normalizedUrl } : {}),
          apply: true,
        },
      );

      onDefinitionUpdated(res.definition);
      setTurns((prev) => [
        ...prev,
        {
          id: `a_${Date.now().toString(36)}`,
          role: "assistant",
          content: res.reply,
          steps: res.steps ?? [],
        },
      ]);
      if (normalizedUrl) {
        setSourceUrl("");
        setShowUrlInput(false);
      }
    } catch (err) {
      showError(err as Error);
      setTurns((prev) => prev.filter((t) => t.id !== userTurn.id));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      size="md"
      title="AI Form Copilot"
      description="Describe edits, switch themes, add logic, or build directly from a website URL."
      testId="ai-copilot-drawer"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={!canUndo}
            onClick={() => {
              onUndo();
              toast.success("Reverted previous form state");
            }}
            data-testid="ai-copilot-undo-btn"
          >
            <IconUndo className="h-3.5 w-3.5" />
            Undo last change
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div className="flex h-full flex-col justify-between gap-4">
        {/* Conversation Transcript */}
        <div className="space-y-4">
          {turns.length === 0 ? (
            <div className="space-y-4 pt-2">
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-line bg-bg/60 px-4 py-5 text-center">
                <AuroraAiAvatar size="lg" floating />
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-fg">Multies Form Copilot</div>
                  <p className="max-w-xs text-xs leading-relaxed text-muted">
                    Tell the copilot what to add, change, or style, or paste a website URL. Every update saves your previous draft to Undo.
                  </p>
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-subtle">Try asking</div>
                <div className="flex flex-col gap-1.5">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => void sendMessage(item)}
                      disabled={busy}
                      className="rounded-xl border border-line bg-surface px-3 py-2 text-left text-xs text-fg transition-colors hover:border-line-strong hover:bg-hover"
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3" data-testid="ai-copilot-messages">
              {turns.map((turn) => (
                <div
                  key={turn.id}
                  className={cn(
                    "space-y-2 rounded-xl px-3.5 py-2.5 text-xs leading-relaxed",
                    turn.role === "user"
                      ? "ml-6 bg-brand-soft/60 text-fg"
                      : "mr-4 border border-line bg-surface text-fg",
                  )}
                >
                  {turn.role === "assistant" && (
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
                      <AuroraAiAvatar size="sm" />
                      <span>Copilot</span>
                    </div>
                  )}
                  {turn.sourceUrl && (
                    <div className="inline-flex items-center gap-1 rounded-md bg-surface/80 px-2 py-0.5 font-mono text-[10.5px] text-muted">
                      <IconGlobe className="h-3 w-3" />
                      <span className="truncate max-w-[240px]">{turn.sourceUrl}</span>
                    </div>
                  )}
                  <p className="whitespace-pre-wrap">{turn.content}</p>
                  {turn.steps && turn.steps.length > 0 && (
                    <ul className="space-y-1 border-t border-line pt-2 text-[11.5px] text-muted">
                      {turn.steps.map((step, idx) => (
                        <li key={idx} className="flex items-start gap-1.5">
                          <IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />
                          <span>{step}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
              {busy && (
                <div className="mr-4 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-xs text-muted">
                  Updating your form...
                </div>
              )}
            </div>
          )}
        </div>

        {/* Composer */}
        <form
          className="space-y-2.5 border-t border-line pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
        >
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setShowUrlInput((v) => !v)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors",
                showUrlInput
                  ? "bg-brand-soft/60 text-brand-hover"
                  : "text-muted hover:bg-hover hover:text-fg",
              )}
              data-testid="ai-copilot-url-toggle"
            >
              <IconGlobe className="h-3.5 w-3.5" />
              <span>Build from Website URL</span>
            </button>
          </div>

          {showUrlInput && (
            <Input
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://example.com"
              aria-label="Website URL to build form from"
              className="h-8 text-xs"
              data-testid="ai-copilot-url-input"
            />
          )}

          <RadiantPromptInput
            value={prompt}
            onChange={setPrompt}
            onSubmit={() => void sendMessage()}
            disabled={busy}
            canSubmit={Boolean(prompt.trim() || sourceUrl.trim())}
            placeholder="Ask AI to add questions, logic, or restyle..."
            ariaLabel="AI Copilot message"
            inputTestId="ai-copilot-input"
            submitTestId="ai-copilot-send-btn"
            leftSlot={
              <button
                type="button"
                onClick={() => setShowUrlInput((v) => !v)}
                title="Build from Website URL"
                aria-label="Toggle website URL input"
                className={cn(
                  "flex h-8 w-8 items-center justify-center rounded-full transition-colors",
                  showUrlInput ? "bg-brand-soft text-brand-hover" : "text-muted hover:bg-hover hover:text-fg",
                )}
              >
                <IconGlobe className="h-4 w-4" aria-hidden />
              </button>
            }
          />
        </form>
      </div>
    </SlideOverDrawer>
  );
}
