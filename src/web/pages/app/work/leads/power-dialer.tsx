import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { randomUuid } from "@/shared/random";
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
  IconFilePdf,
  IconMail,
  IconMessageCircle,
  IconPause,
  IconPhone,
  IconPlay,
  IconSend,
  IconWhatsapp,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import {
  renderLeadTokens,
  type TemplateOption,
  type TrackedAssetOption,
} from "./outreach-composer";
import type { LeadRecord } from "./lead-detail-panel";
import { digitsOnly, humanLeadSource, humanLeadStage } from "./lead-format";

export type DialerChannel = "call" | "whatsapp" | "sms" | "email";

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
  initialChannel?: DialerChannel;
  onSessionComplete?: () => void;
}

const DIALER_MODES: ReadonlyArray<{
  id: DialerChannel;
  label: string;
  shortLabel: string;
  defaultSessionName: string;
  icon: typeof IconPhone;
}> = [
  {
    id: "call",
    label: "Call Queue",
    shortLabel: "Call Queue",
    defaultSessionName: "Power Dialer Queue",
    icon: IconPhone,
  },
  {
    id: "whatsapp",
    label: "WhatsApp Bulk Campaign",
    shortLabel: "WhatsApp",
    defaultSessionName: "WhatsApp Bulk Campaign",
    icon: IconWhatsapp,
  },
  {
    id: "sms",
    label: "SMS Bulk Campaign",
    shortLabel: "SMS",
    defaultSessionName: "SMS Bulk Campaign",
    icon: IconMessageCircle,
  },
  {
    id: "email",
    label: "Email Bulk Campaign",
    shortLabel: "Email",
    defaultSessionName: "Email Bulk Campaign",
    icon: IconMail,
  },
];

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

export function PowerDialerDrawer({
  open,
  onClose,
  selectedContacts,
  initialSessionId = null,
  initialChannel = "call",
  onSessionComplete,
}: PowerDialerDrawerProps) {
  const qc = useQueryClient();
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId);
  const [channel, setChannel] = useState<DialerChannel>(initialChannel);
  const [sessionName, setSessionName] = useState(
    DIALER_MODES.find((m) => m.id === initialChannel)?.defaultSessionName ?? "Power Dialer Queue",
  );
  const [templateId, setTemplateId] = useState("");
  const [assetId, setAssetId] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const [outcome, setOutcome] = useState("connected");
  const [notes, setNotes] = useState("");
  const [pausedLocal, setPausedLocal] = useState(false);
  const [recipientSource, setRecipientSource] = useState<"selected" | "csv">("selected");
  const [csvRecipients, setCsvRecipients] = useState("");
  const [csvCountryCode, setCsvCountryCode] = useState("61");

  useEffect(() => {
    if (initialSessionId) setSessionId(initialSessionId);
  }, [initialSessionId]);

  useEffect(() => {
    if (!open || sessionId) return;
    setChannel(initialChannel);
    const mode = DIALER_MODES.find((m) => m.id === initialChannel);
    if (mode) setSessionName(mode.defaultSessionName);
  }, [open, initialChannel, sessionId]);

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
      const res = await api.get<{ templates?: TemplateOption[]; items?: TemplateOption[] }>(
        "/crm/engage/templates",
      );
      return res.templates ?? res.items ?? [];
    },
    enabled: open,
    staleTime: 30_000,
  });

  const assetsQuery = useQuery({
    queryKey: ["crm-engage-assets"],
    queryFn: async () => {
      const res = await api.get<{ assets?: TrackedAssetOption[]; items?: TrackedAssetOption[] }>(
        "/crm/engage/assets",
      );
      return res.assets ?? res.items ?? [];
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
      let ids = selectedContacts.slice(0, MAX_DIALER_LEADS).map((c) => c.id);
      if (recipientSource === "csv") {
        const raw = csvRecipients.trim();
        if (!raw) throw new Error("Paste at least one recipient row (name, phone, email).");
        const hasHeader = /^(?:name|full_name|phone|email)\s*,/i.test(raw);
        const content = hasHeader ? raw : `name,phone,email\n${raw}`;
        const imported = await api.post<{
          importedCount: number;
          newCount: number;
          mergedCount: number;
        }>("/crm/leads/import/commit", {
          format: "csv",
          content,
          defaultCountryCode: csvCountryCode.replace(/\D/g, "") || "61",
          batchId: `camp-${randomUuid().slice(0, 10)}`,
        });
        if (imported.importedCount === 0) {
          throw new Error("No valid phone numbers or email addresses found in CSV rows.");
        }
        const refreshed = await api.get<{ contacts: LeadRecord[] }>(
          `/crm/leads/contacts?limit=${Math.min(MAX_DIALER_LEADS, Math.max(10, imported.importedCount))}&sort=newest`,
        );
        ids = refreshed.contacts.slice(0, Math.min(MAX_DIALER_LEADS, imported.importedCount)).map((c) => c.id);
        void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      }
      if (ids.length === 0) {
        throw new Error("Select at least one lead to launch a campaign.");
      }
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
      setCustomDraft(null);
      qc.setQueryData(["crm-dialer-session", view.session.id], view);
      toast.success(`Queue started with ${view.totalCount} leads.`);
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
      setCustomDraft(null);
      setOutcome("connected");
      qc.setQueryData(["crm-dialer-session", view.session.id], view);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      if (view.status === "completed") {
        toast.success("Queue complete.");
        onSessionComplete?.();
      }
    },
    onError: (err) => showError(err as Error),
  });

  const sendAndAdvanceMutation = useMutation({
    mutationFn: async (vars: {
      contactId: string;
      sendChannel: "whatsapp" | "sms" | "email";
      messageBody: string;
      subject?: string;
    }) => {
      const outreach = await api.post<{ ok?: boolean; handoffUrl?: string | null }>(
        "/crm/engage/outreach/send",
        {
          requestId: `bulk-${randomUuid()}`,
          contactId: vars.contactId,
          channel: vars.sendChannel,
          body: vars.messageBody,
          subject: vars.sendChannel === "email" ? vars.subject : undefined,
          assetId: assetId || undefined,
          humanInitiated: true,
        },
      );
      if (outreach.handoffUrl && typeof window !== "undefined") {
        window.open(outreach.handoffUrl, "_blank", "noopener,noreferrer");
      }
      return api.post<DialerSessionView>(
        `/crm/engage/dialer/sessions/${encodeURIComponent(sessionId!)}/advance`,
        {
          contactId: vars.contactId,
          outcome: `sent_${vars.sendChannel}`,
          notes: notes.trim() || undefined,
        },
      );
    },
    onSuccess: (view) => {
      setNotes("");
      setCustomDraft(null);
      qc.setQueryData(["crm-dialer-session", view.session.id], view);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      if (view.status === "completed") {
        toast.success("Bulk campaign queue complete.");
        onSessionComplete?.();
      }
    },
    onError: (err) => showError(err as Error),
  });

  const view = sessionQuery.data ?? null;
  const currentContact = view?.currentContact ?? null;
  const activeModeChannel: DialerChannel = channel;
  const isMessagingMode = activeModeChannel !== "call";

  const templates = useMemo(() => templatesQuery.data ?? [], [templatesQuery.data]);
  const assets = useMemo(() => assetsQuery.data ?? [], [assetsQuery.data]);
  const chosenTemplate = useMemo(
    () => templates.find((t) => t.id === (templateId || view?.session.templateId || "")) ?? null,
    [templates, templateId, view?.session.templateId],
  );
  const chosenAsset = useMemo(
    () => assets.find((a) => a.id === assetId) ?? null,
    [assets, assetId],
  );

  // Sync active contact draft when lead changes
  useEffect(() => {
    setCustomDraft(null);
    if (chosenTemplate && currentContact) {
      setEmailSubject(
        renderLeadTokens(chosenTemplate.subject || "", currentContact, chosenAsset?.title ?? null),
      );
    } else if (currentContact) {
      setEmailSubject(`Following up with ${currentContact.name?.trim() || "you"}`);
    }
  }, [currentContact, chosenTemplate, chosenAsset?.title]);

  const computedScriptText = useMemo(() => {
    if (chosenTemplate && currentContact) {
      return renderLeadTokens(chosenTemplate.body, currentContact, chosenAsset?.title ?? null);
    }
    if (view?.mergedScript && !templateId) {
      return view.mergedScript;
    }
    if (currentContact) {
      const base = `Hi ${currentContact.name?.trim() || "there"}, following up on your recent inquiry. Do you have two minutes to chat?`;
      return chosenAsset ? `${base}\n\n{{link}}` : base;
    }
    return "";
  }, [chosenTemplate, currentContact, chosenAsset, view?.mergedScript, templateId]);

  const activeMessageText = customDraft ?? computedScriptText;

  const outcomeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const entry of Object.values(view?.outcomes ?? {})) {
      counts[entry.outcome] = (counts[entry.outcome] ?? 0) + 1;
    }
    return counts;
  }, [view?.outcomes]);

  const skippedCount = outcomeCounts.skipped ?? 0;
  const completedCount = Object.keys(view?.outcomes ?? {}).length - skippedCount;

  if (!open) return null;

  const phoneTarget = currentContact?.phoneE164 || currentContact?.phone || "";
  const waDigits = digitsOnly(currentContact?.whatsappId || phoneTarget);
  const whatsappHandoffUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(activeMessageText)}`
    : null;
  const activeNumber = view ? Math.min(view.currentIndex + 1, Math.max(1, view.totalCount)) : 0;
  const modeMeta = DIALER_MODES.find((m) => m.id === activeModeChannel) ?? DIALER_MODES[0]!;
  const missingTarget =
    activeModeChannel === "email"
      ? !currentContact?.email
      : !phoneTarget && !currentContact?.whatsappId;

  const handleModeSelect = (nextMode: DialerChannel) => {
    setChannel(nextMode);
    if (!sessionId) {
      const meta = DIALER_MODES.find((m) => m.id === nextMode);
      if (meta) setSessionName(meta.defaultSessionName);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Power Dialer and Bulk Campaigns"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="power-dialer-drawer"
    >
      <div className="flex h-full w-full max-w-lg flex-col border-l border-line bg-elevated text-fg shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-fg">{modeMeta.label}</h2>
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
                  toast.info(
                    pausedLocal ? "Queue resumed." : "Queue paused. Your position is saved.",
                  );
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

        {/* 4-Mode Switcher Strip */}
        <div className="border-b border-line bg-fill/35 px-5 py-2.5">
          <div className="grid grid-cols-4 gap-1 rounded-lg bg-fill p-0.5" role="tablist" aria-label="Campaign mode">
            {DIALER_MODES.map((m) => {
              const Icon = m.icon;
              const active = activeModeChannel === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleModeSelect(m.id)}
                  className={cn(
                    "inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11.5px] font-medium transition-colors",
                    active ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
                  )}
                  data-testid={`dialer-mode-${m.id}`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{m.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {!sessionId ? (
            <div className="space-y-4">
              <Card className="p-4">
                <h3 className="mb-3 text-sm font-semibold text-fg">
                  Configure {modeMeta.label}
                </h3>
                <div className="mb-3 flex rounded-lg bg-fill p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setRecipientSource("selected")}
                    className={cn(
                      "flex-1 rounded-md px-2.5 py-1.5 font-medium transition-colors",
                      recipientSource === "selected" ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
                    )}
                    data-testid="dialer-source-selected"
                  >
                    Selected Leads ({Math.min(selectedContacts.length, MAX_DIALER_LEADS)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecipientSource("csv")}
                    className={cn(
                      "flex-1 rounded-md px-2.5 py-1.5 font-medium transition-colors",
                      recipientSource === "csv" ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
                    )}
                    data-testid="dialer-source-csv"
                  >
                    Paste / Upload CSV
                  </button>
                </div>
                <div className="space-y-3">
                  {recipientSource === "csv" && (
                    <div className="space-y-2 rounded-lg border border-line bg-fill/35 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-fg">CSV recipients (name, phone, email)</span>
                        <Input
                          aria-label="Default country code"
                          value={csvCountryCode}
                          onChange={(e) => setCsvCountryCode(e.target.value)}
                          placeholder="61"
                          className="h-7 !w-16 text-center text-xs"
                        />
                      </div>
                      <Textarea
                        rows={4}
                        value={csvRecipients}
                        onChange={(e) => setCsvRecipients(e.target.value)}
                        placeholder={"Maya Lin, +61412555018, maya@example.com\nNoah Chen, +61412555019,"}
                        className="font-mono text-xs"
                        data-testid="dialer-csv-textarea"
                      />
                      <p className="text-[11px] text-subtle">
                        Contacts are deduplicated automatically and queued for 1-by-1 sending.
                      </p>
                    </div>
                  )}
                  <Field label="Session name">
                    {(props) => (
                      <Input
                        {...props}
                        value={sessionName}
                        onChange={(e) => setSessionName(e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Saved message template (optional)">
                    {(props) => (
                      <Select
                        {...props}
                        value={templateId}
                        onChange={(e) => setTemplateId(e.target.value)}
                      >
                        <option value="">Default intro script</option>
                        {templates.map((t) => (
                          <option key={t.id} value={t.id}>
                            [{t.channel}] {t.title}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Field label="Attach tracked PDF or micro-page (optional)">
                    {(props) => (
                      <Select
                        {...props}
                        value={assetId}
                        onChange={(e) => setAssetId(e.target.value)}
                      >
                        <option value="">No tracked attachment</option>
                        {assets.map((a) => (
                          <option key={a.id} value={a.id}>
                            [{a.kind.toUpperCase()}] {a.title}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </div>

                {selectedContacts.length > 0 && (
                  <div className="mt-3 rounded-lg border border-line bg-fill/40 p-3 text-xs">
                    <p className="mb-1 font-semibold text-muted">
                      Preview for {selectedContacts[0]?.name || "first lead"}
                    </p>
                    <p className="whitespace-pre-wrap text-fg">
                      {chosenTemplate
                        ? renderLeadTokens(
                            chosenTemplate.body,
                            selectedContacts[0]!,
                            chosenAsset?.title ?? null,
                          )
                        : `Hi ${selectedContacts[0]?.name?.trim() || "there"}, following up on your recent inquiry. Do you have two minutes to chat?`}
                    </p>
                  </div>
                )}

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3">
                  <span className="text-xs text-muted">
                    {recipientSource === "csv"
                      ? csvRecipients.trim()
                        ? `${csvRecipients.trim().split(/\r?\n/).filter(Boolean).length} CSV lines ready`
                        : "Paste CSV rows above"
                      : selectedContacts.length === 0
                        ? "Select at least 1 lead from the inbox."
                        : `${Math.min(selectedContacts.length, MAX_DIALER_LEADS)} leads queued`}
                  </span>
                  <Button
                    variant="primary"
                    disabled={
                      recipientSource === "csv"
                        ? !csvRecipients.trim()
                        : selectedContacts.length === 0
                    }
                    loading={createSessionMutation.isPending}
                    onClick={() => createSessionMutation.mutate()}
                    data-testid="dialer-start-btn"
                  >
                    <IconPlay className="h-4 w-4" />
                    {recipientSource === "csv" ? "Import & Start" : "Start session"}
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
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Badge tone="ok">{completedCount} completed</Badge>
                <Badge tone="neutral">{skippedCount} skipped</Badge>
                {Object.entries(outcomeCounts)
                  .filter(([k]) => k !== "skipped")
                  .map(([label, count]) => (
                    <Badge key={label} tone="brand">
                      {label.replace(/_/g, " ")}: {count}
                    </Badge>
                  ))}
              </div>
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
                  <span>
                    {completedCount} done · {skippedCount} skipped · {view.remainingCount} left
                  </span>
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
                    <p className="mt-0.5 text-[11.5px] text-subtle">
                      Lead via {humanLeadSource(currentContact?.leadSource || currentContact?.source)}
                    </p>
                  </div>
                  {currentContact?.leadStatus && (
                    <Badge tone="brand">{humanLeadStage(currentContact.leadStatus)}</Badge>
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

                {/* Template + Tracked Asset selector inside active queue */}
                <div className="mt-3 grid grid-cols-1 gap-2 border-t border-line pt-3 sm:grid-cols-2">
                  <Select
                    aria-label="Message template"
                    value={templateId}
                    onChange={(e) => {
                      setTemplateId(e.target.value);
                      setCustomDraft(null);
                    }}
                    className="h-8 text-xs"
                  >
                    <option value="">Default script</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Tracked attachment"
                    value={assetId}
                    onChange={(e) => setAssetId(e.target.value)}
                    className="h-8 text-xs"
                  >
                    <option value="">No tracked file</option>
                    {assets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title}
                      </option>
                    ))}
                  </Select>
                </div>

                {activeModeChannel === "email" && (
                  <div className="mt-2.5">
                    <Input
                      aria-label="Email subject"
                      value={emailSubject}
                      onChange={(e) => setEmailSubject(e.target.value)}
                      placeholder="Email subject"
                      className="h-8 text-xs"
                    />
                  </div>
                )}

                {/* Live @clientName-merged editable preview */}
                <div className="mt-3 space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px] font-semibold uppercase tracking-wide text-subtle">
                    <span>
                      Live merged {isMessagingMode ? "message" : "script"}
                      {chosenTemplate ? `: ${chosenTemplate.title}` : ""}
                    </span>
                    {chosenAsset && (
                      <span className="inline-flex items-center gap-1 font-normal normal-case text-brand-hover">
                        <IconFilePdf className="h-3 w-3" />
                        {chosenAsset.title}
                      </span>
                    )}
                  </div>
                  <Textarea
                    aria-label="Live personalized message"
                    rows={3}
                    value={activeMessageText}
                    onChange={(e) => setCustomDraft(e.target.value)}
                    className="bg-surface text-[13px]"
                  />
                </div>
              </Card>

              {/* Call mode outcome selector OR quick campaign notes */}
              {!isMessagingMode ? (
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
              ) : (
                missingTarget && (
                  <div className="rounded-lg border border-warn/30 bg-warn-soft/50 px-3 py-2 text-xs text-warn">
                    This lead is missing {activeModeChannel === "email" ? "an email address" : "a phone number"}. Skip to continue.
                  </div>
                )
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {view && view.status !== "completed" && currentContact && (
          <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3.5">
            <Button
              variant="ghost"
              size="sm"
              disabled={advanceMutation.isPending || sendAndAdvanceMutation.isPending}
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
            {isMessagingMode ? (
              <Button
                variant="primary"
                disabled={pausedLocal || missingTarget || !activeMessageText.trim()}
                loading={sendAndAdvanceMutation.isPending}
                onClick={() =>
                  sendAndAdvanceMutation.mutate({
                    contactId: currentContact.id,
                    sendChannel: activeModeChannel as "whatsapp" | "sms" | "email",
                    messageBody: activeMessageText,
                    subject: emailSubject,
                  })
                }
                data-testid="dialer-next-btn"
              >
                <IconSend className="h-4 w-4" />
                Send and Next
              </Button>
            ) : (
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
                Call and Log Next
                <IconArrowRight className="h-4 w-4" />
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
