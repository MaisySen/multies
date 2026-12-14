import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Card, Meter, Skeleton } from "@/web/components/ui/misc";
import { LoadFailure } from "@/web/components/load-error-t1g";
import {
  IconArrowRight,
  IconCheckCircle,
  IconClose,
  IconMail,
  IconMessageCircle,
  IconPause,
  IconPhone,
  IconPlay,
  IconWhatsapp,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { renderLeadTokens, type TemplateOption } from "./outreach-composer";
import type { LeadRecord } from "./lead-detail-panel";

type DialerChannel = "call" | "whatsapp" | "sms" | "email";

interface DialerOutcomeEntry {
  outcome: string;
  notes?: string;
  userId?: string;
  recordedAt?: string;
}

interface DialerSessionView {
  session: {
    id: string;
    name: string;
    channel: DialerChannel;
    templateId: string | null;
    currentIndex: number;
    status: "active" | "paused" | "completed";
  };
  contactIds: string[];
  outcomes: Record<string, DialerOutcomeEntry>;
  currentIndex: number;
  totalCount: number;
  remainingCount: number;
  status: "active" | "paused" | "completed";
  currentContact: LeadRecord | null;
  mergedScript: string | null;
  templateTitle: string | null;
}

export interface PowerDialerDrawerProps {
  open: boolean;
  onClose: () => void;
  selectedContacts: LeadRecord[];
  initialSessionId?: string | null;
  onSessionComplete?: () => void;
}

const DIALER_OUTCOMES: ReadonlyArray<{ id: string; label: string }> = [
  { id: "connected", label: "Connected" },
  { id: "no_answer", label: "No answer" },
  { id: "voicemail", label: "Voicemail" },
  { id: "busy", label: "Busy" },
  { id: "wrong_number", label: "Wrong number" },
  { id: "interested", label: "Interested" },
  { id: "follow_up", label: "Follow up" },
];

const MAX_DIALER_LEADS = 50;

function digitsOnly(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

export function PowerDialerDrawer({
  open,
  onClose,
  selectedContacts,
  initialSessionId = null,
  onSessionComplete,
}: PowerDialerDrawerProps) {
  const qc = useQueryClient();
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId);
  const [sessionName, setSessionName] = useState("Power Dialer Queue");
  const [channel, setChannel] = useState<DialerChannel>("call");
  const [templateId, setTemplateId] = useState("");
  const [outcome, setOutcome] = useState("connected");
  const [notes, setNotes] = useState("");
  const [pausedLocal, setPausedLocal] = useState(false);

  useEffect(() => {
    if (initialSessionId) setSessionId(initialSessionId);
  }, [initialSessionId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const templatesQuery = useQuery({
    queryKey: ["crm-engage-templates"],
    queryFn: async () => {
      const res = await api.get<{ templates?: TemplateOption[]; items?: TemplateOption[] }>("/crm/engage/templates");
      return res.templates ?? res.items ?? [];
    },
    enabled: open,
    staleTime: 30_000,
  });

  const sessionQuery = useQuery({
    queryKey: ["crm-dialer-session", sessionId],
    queryFn: () =>
      api.get<DialerSessionView>(`/crm/engage/dialer/sessions/${encodeURIComponent(sessionId!)}`),
    enabled: open && Boolean(sessionId),
  });

  const createSessionMutation = useMutation({
    mutationFn: async () => {
      const ids = selectedContacts.slice(0, MAX_DIALER_LEADS).map((c) => c.id);
      return api.post<DialerSessionView>("/crm/engage/dialer/sessions", {
        name: sessionName.trim() || "Power Dialer Queue",
        channel,
        templateId: templateId || undefined,
        contactIds: ids,
      });
    },
    onSuccess: (view) => {
      setSessionId(view.session.id);
      setPausedLocal(false);
      qc.setQueryData(["crm-dialer-session", view.session.id], view);
      toast.success(`Power Dialer started with ${view.totalCount} leads.`);
    },
    onError: (err) => showError(err as Error),
  });

  const advanceMutation = useMutation({
    mutationFn: async (vars: { contactId: string; chosenOutcome: string; noteText: string }) => {
      return api.post<DialerSessionView>(
        `/crm/engage/dialer/sessions/${encodeURIComponent(sessionId!)}/advance`,
        {
          contactId: vars.contactId,
          outcome: vars.chosenOutcome,
          notes: vars.noteText.trim() || undefined,
        },
      );
    },
    onSuccess: (view) => {
      setNotes("");
      setOutcome("connected");
      qc.setQueryData(["crm-dialer-session", view.session.id], view);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      if (view.status === "completed") {
        toast.success("Power Dialer queue complete.");
        onSessionComplete?.();
      }
    },
    onError: (err) => showError(err as Error),
  });

  const view = sessionQuery.data ?? null;
  const currentContact = view?.currentContact ?? null;

  const scriptText = useMemo(() => {
    if (view?.mergedScript) return view.mergedScript;
    const chosen = (templatesQuery.data ?? []).find((t) => t.id === (view?.session.templateId ?? templateId));
    if (chosen && currentContact) {
      return renderLeadTokens(chosen.body, currentContact);
    }
    if (currentContact) {
      return `Hi ${currentContact.name?.trim() || "there"}, following up on your recent inquiry. Do you have two minutes to chat?`;
    }
    return "";
  }, [view?.mergedScript, view?.session.templateId, templateId, templatesQuery.data, currentContact]);

  const outcomeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const entry of Object.values(view?.outcomes ?? {})) {
      counts[entry.outcome] = (counts[entry.outcome] ?? 0) + 1;
    }
    return counts;
  }, [view?.outcomes]);

  if (!open) return null;

  const phoneTarget = currentContact?.phoneE164 || currentContact?.phone || "";
  const waDigits = digitsOnly(currentContact?.whatsappId || phoneTarget);
  const whatsappHandoffUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(scriptText)}`
    : null;
  const activeNumber = view ? Math.min(view.currentIndex + 1, Math.max(1, view.totalCount)) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Power Dialer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="power-dialer-drawer"
    >
      <div className="flex h-full w-full max-w-lg flex-col border-l border-line bg-elevated text-fg shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-fg">Power Dialer</h2>
            <p className="text-xs text-muted">
              {view
                ? view.status === "completed"
                  ? `Completed ${view.totalCount} leads`
                  : `Lead ${activeNumber} of ${view.totalCount}`
                : `${Math.min(selectedContacts.length, MAX_DIALER_LEADS)} leads ready (max 50)`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {view && view.status !== "completed" && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setPausedLocal((p) => !p);
                  toast.info(pausedLocal ? "Dialer resumed." : "Dialer paused. Your position is saved.");
                }}
                data-testid="dialer-pause-btn"
              >
                {pausedLocal ? <IconPlay className="h-3.5 w-3.5" /> : <IconPause className="h-3.5 w-3.5" />}
                {pausedLocal ? "Resume" : "Pause"}
              </Button>
            )}
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close Power Dialer">
              <IconClose className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {!sessionId ? (
            <div className="space-y-4">
              <Card className="p-4">
                <h3 className="mb-3 text-sm font-semibold text-fg">Configure sequential session</h3>
                <div className="space-y-3">
                  <Field label="Session name">
                    {(props) => (
                      <Input
                        {...props}
                        value={sessionName}
                        onChange={(e) => setSessionName(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Primary outreach channel">
                    {(props) => (
                      <Select
                        {...props}
                        value={channel}
                        onChange={(e) => setChannel(e.target.value as DialerChannel)}
                      >
                        <option value="call">Phone Call</option>
                        <option value="whatsapp">WhatsApp</option>
                        <option value="sms">SMS</option>
                        <option value="email">Email</option>
                      </Select>
                    )}
                  </Field>
                  <Field label="Pre-merged script template (optional)">
                    {(props) => (
                      <Select
                        {...props}
                        value={templateId}
                        onChange={(e) => setTemplateId(e.target.value)}
                      >
                        <option value="">Default intro script</option>
                        {(templatesQuery.data ?? []).map((t) => (
                          <option key={t.id} value={t.id}>
                            [{t.channel}] {t.title}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
                  <span className="text-xs text-muted">
                    {selectedContacts.length === 0
                      ? "Select at least 1 lead from the inbox."
                      : `${Math.min(selectedContacts.length, MAX_DIALER_LEADS)} leads queued`}
                  </span>
                  <Button
                    variant="primary"
                    disabled={selectedContacts.length === 0}
                    loading={createSessionMutation.isPending}
                    onClick={() => createSessionMutation.mutate()}
                    data-testid="dialer-start-btn"
                  >
                    <IconPlay className="h-4 w-4" />
                    Start session
                  </Button>
                </div>
              </Card>
            </div>
          ) : sessionQuery.isPending && !view ? (
            <div className="space-y-3">
              <Skeleton className="h-20" />
              <Skeleton className="h-44" />
            </div>
          ) : !view ? (
            <LoadFailure error={sessionQuery.error} onRetry={() => setSessionId(null)} />
          ) : view.status === "completed" ? (
            <Card className="p-6 text-center" data-testid="dialer-completed-summary">
              <IconCheckCircle className="mx-auto mb-3 h-10 w-10 text-ok" />
              <h3 className="text-base font-semibold text-fg">Queue complete</h3>
              <p className="mt-1 text-sm text-muted">
                Worked through all {view.totalCount} leads in {view.session.name}.
              </p>
              {Object.keys(outcomeCounts).length > 0 && (
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {Object.entries(outcomeCounts).map(([label, count]) => (
                    <Badge key={label} tone="neutral">
                      {label.replace(/_/g, " ")}: {count}
                    </Badge>
                  ))}
                </div>
              )}
              <div className="mt-5 flex justify-center gap-2">
                <Button variant="secondary" onClick={() => setSessionId(null)}>
                  New session
                </Button>
                <Button variant="primary" onClick={onClose}>
                  Done
                </Button>
              </div>
            </Card>
          ) : (
            <div className="space-y-4">
              {/* Progress */}
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-muted">
                  <span data-testid="dialer-progress-label">
                    Lead {activeNumber} of {view.totalCount}
                  </span>
                  <span>{view.remainingCount} remaining</span>
                </div>
                <Meter
                  value={view.currentIndex}
                  max={Math.max(1, view.totalCount)}
                  label={`Lead ${activeNumber} of ${view.totalCount}`}
                />
              </div>

              {pausedLocal && (
                <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
                  Session paused at Lead {activeNumber}. Resume when ready or close this drawer and come back later.
                </div>
              )}

              {/* Current Lead Card */}
              <Card className="p-4" data-testid="dialer-current-lead">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-fg">
                      {currentContact?.name?.trim() || phoneTarget || currentContact?.email || "Lead"}
                    </h3>
                    <p className="mt-0.5 text-xs text-muted">
                      {phoneTarget || "No phone"}
                      {currentContact?.email ? ` | ${currentContact.email}` : ""}
                    </p>
                  </div>
                  {currentContact?.leadStatus && (
                    <Badge tone="brand">{currentContact.leadStatus}</Badge>
                  )}
                </div>

                {/* 1-Tap Handoff Actions */}
                <div className="mt-3 flex flex-wrap gap-2">
                  {phoneTarget && (
                    <a
                      href={`tel:${phoneTarget}`}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-sm font-medium text-brand-fg hover:bg-brand-press"
                      data-testid="dialer-call-handoff"
                    >
                      <IconPhone className="h-4 w-4" />
                      Call now
                    </a>
                  )}
                  {whatsappHandoffUrl && (
                    <a
                      href={whatsappHandoffUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3.5 text-sm font-medium text-fg hover:bg-hover"
                      data-testid="dialer-whatsapp-handoff"
                    >
                      <IconWhatsapp className="h-4 w-4 text-ok" />
                      WhatsApp
                    </a>
                  )}
                  {phoneTarget && (
                    <a
                      href={`sms:${phoneTarget}`}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-hover"
                    >
                      <IconMessageCircle className="h-4 w-4" />
                      SMS
                    </a>
                  )}
                  {currentContact?.email && (
                    <a
                      href={`mailto:${currentContact.email}`}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-hover"
                    >
                      <IconMail className="h-4 w-4" />
                      Email
                    </a>
                  )}
                </div>

                {/* Pre-merged Script */}
                <div className="mt-4 rounded-lg border border-line bg-fill/40 p-3">
                  <p className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-subtle">
                    Pre-merged script{view.templateTitle ? `: ${view.templateTitle}` : ""}
                  </p>
                  <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-fg">
                    {scriptText}
                  </p>
                </div>
              </Card>

              {/* Quick Outcome Tags + Notes */}
              <Card className="p-4">
                <p className="mb-2 text-[13px] font-semibold text-fg">Quick outcome</p>
                <div className="mb-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Lead outcome">
                  {DIALER_OUTCOMES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={outcome === item.id}
                      onClick={() => setOutcome(item.id)}
                      className={cn(
                        "rounded-full border px-3 py-1 text-xs font-medium transition-colors max-sm:min-h-10",
                        outcome === item.id
                          ? "border-brand bg-brand-soft text-brand-hover"
                          : "border-line bg-surface text-muted hover:text-fg",
                      )}
                      data-testid={`dialer-outcome-${item.id}`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <Field label="Notes (optional)">
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={2}
                      placeholder="Quick summary before advancing to next lead..."
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                    />
                  )}
                </Field>
              </Card>
            </div>
          )}
        </div>

        {/* Footer */}
        {view && view.status !== "completed" && currentContact && (
          <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3.5">
            <Button
              variant="ghost"
              size="sm"
              disabled={advanceMutation.isPending}
              onClick={() =>
                advanceMutation.mutate({
                  contactId: currentContact.id,
                  chosenOutcome: "skipped",
                  noteText: notes,
                })
              }
            >
              Skip lead
            </Button>
            <Button
              variant="primary"
              disabled={pausedLocal}
              loading={advanceMutation.isPending}
              onClick={() =>
                advanceMutation.mutate({
                  contactId: currentContact.id,
                  chosenOutcome: outcome,
                  noteText: notes,
                })
              }
              data-testid="dialer-next-btn"
            >
              Save and next lead
              <IconArrowRight className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
