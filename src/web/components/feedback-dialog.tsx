import { useState, type FormEvent } from "react";
import { useLocation } from "react-router";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { FEEDBACK_KINDS, FEEDBACK_KIND_LABELS, type FeedbackKind } from "@/shared/feedback";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Textarea } from "@/web/components/ui/input";
import { cn } from "@/web/lib/cn";

const RATINGS = [1, 2, 3, 4, 5] as const;
const MAX_MESSAGE = 2000;

export function FeedbackHost({ open, onOpenChange }: { open: boolean; onOpenChange: (next: boolean) => void }) {
  const loc = useLocation();
  const [kind, setKind] = useState<FeedbackKind>("feedback");
  const [rating, setRating] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    if (busy) return;
    setError(null);
    onOpenChange(false);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = message.trim();
    if (trimmed.length < 3) {
      setError("Tell us a little more (at least 3 characters).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.create("/feedback", {
        kind,
        rating,
        message: trimmed,
        pagePath: loc.pathname,
        platform: "web",
      });
      toast.success("Sent to the founder. Thank you!");
      setMessage("");
      setRating(null);
      setKind("feedback");
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err, "Couldn't send your note right now. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Send feedback to the founder"
      description="Share a feature wish, spot a bug, or tell us what feels rough. We read every note."
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={busy}>Cancel</Button>
          <Button type="submit" form="feedback-form" loading={busy} disabled={message.trim().length < 3} data-testid="feedback-submit">
            Send note
          </Button>
        </>
      }
    >
      <form id="feedback-form" onSubmit={submit} className="space-y-4">
        <div className="space-y-1.5">
          <span className="block text-[13px] font-medium text-fg">What kind of note is this?</span>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Feedback category">
            {FEEDBACK_KINDS.map((k) => {
              const active = kind === k;
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setKind(k)}
                  data-testid={`feedback-kind-${k}`}
                  className={cn(
                    "rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors",
                    active
                      ? "border-brand bg-brand-soft text-brand-hover"
                      : "border-line-strong bg-surface text-muted hover:text-fg",
                  )}
                >
                  {FEEDBACK_KIND_LABELS[k]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <span className="block text-[13px] font-medium text-fg">Experience rating (optional)</span>
          <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Rating out of 5">
            {RATINGS.map((n) => {
              const active = rating === n;
              return (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setRating((prev) => (prev === n ? null : n))}
                  data-testid={`feedback-rating-${n}`}
                  className={cn(
                    "grid h-9 w-9 place-items-center rounded-lg border text-sm font-semibold transition-colors",
                    active
                      ? "border-brand bg-brand text-brand-fg"
                      : "border-line-strong bg-surface text-muted hover:text-fg",
                  )}
                >
                  {n}
                </button>
              );
            })}
          </div>
        </div>

        <Field
          label={kind === "wish" ? "Your feature wish" : kind === "bug" ? "What went wrong?" : "Your feedback"}
          error={error ?? undefined}
          hint={`${message.length} / ${MAX_MESSAGE} · Page: ${loc.pathname}`}
        >
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              maxLength={MAX_MESSAGE}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                if (error) setError(null);
              }}
              placeholder={
                kind === "wish"
                  ? "What would make Multies noticeably better for your team?"
                  : kind === "bug"
                    ? "What did you click, and what happened instead?"
                    : "Share thoughts, rough edges, or things you love..."
              }
              autoFocus
              data-testid="feedback-message"
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
