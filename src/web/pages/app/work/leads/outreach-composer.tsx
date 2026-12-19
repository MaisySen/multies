import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ConsentChannel, ConsentMethod, ConsentStatus } from "@/shared/lead-contracts";
import { randomUuid } from "@/shared/random";
import { api, ApiError } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Card } from "@/web/components/ui/misc";
import {
  IconCheck,
  IconExternalLink,
  IconFilePdf,
  IconMail,
  IconMessageCircle,
  IconPhone,
  IconSend,
  IconShield,
  IconShieldAlert,
  IconShieldCheck,
  IconTemplate,
  IconWhatsapp,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

export type OutreachChannel =
  | "whatsapp"
  | "whatsapp_bridge"
  | "whatsapp_link"
  | "email"
  | "sms"
  | "call";

export type CallOutcome =
  | "connected"
  | "no_answer"
  | "voicemail"
  | "busy"
  | "wrong_number";

export interface OutreachContact {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  phoneE164?: string | null;
  whatsappId?: string | null;
  company?: { id: string; name: string; domain?: string | null } | null;
  leadStatus?: string;
  leadState?: string;
  leadSource?: string | null;
  notes?: string;
}

export interface ConsentRecordRow {
  id: string;
  contactId: string;
  channel: ConsentChannel;
  status: ConsentStatus;
  method: string;
  sourceRef: string | null;
  supersedesConsentId: string | null;
  recordedBy: string;
  recordedAt: string;
}

export interface TemplateOption {
  id: string;
  folderId?: string | null;
  title: string;
  channel: string;
  subject: string;
  body: string;
  useCount?: number;
}

export interface TrackedAssetOption {
  id: string;
  folderId?: string | null;
  kind: "pdf" | "page" | "link";
  title: string;
  description?: string;
  fileName?: string | null;
  pageCount?: number | null;
  externalUrl?: string | null;
}

export interface OutreachComposerProps {
  contact: OutreachContact;
  defaultChannel?: OutreachChannel;
  onSent?: () => void;
  className?: string;
}

const CHANNELS: ReadonlyArray<{
  id: OutreachChannel;
  label: string;
  consentChannel: ConsentChannel;
  icon: typeof IconWhatsapp;
}> = [
  { id: "whatsapp", label: "WhatsApp", consentChannel: "whatsapp", icon: IconWhatsapp },
  { id: "whatsapp_bridge", label: "WA Bridge", consentChannel: "whatsapp", icon: IconWhatsapp },
  { id: "whatsapp_link", label: "WA Link", consentChannel: "whatsapp", icon: IconExternalLink },
  { id: "email", label: "Email", consentChannel: "email", icon: IconMail },
  { id: "sms", label: "SMS", consentChannel: "sms", icon: IconMessageCircle },
  { id: "call", label: "Call", consentChannel: "call", icon: IconPhone },
];

const CALL_OUTCOMES: ReadonlyArray<{ id: CallOutcome; label: string }> = [
  { id: "connected", label: "Connected" },
  { id: "no_answer", label: "No answer" },
  { id: "voicemail", label: "Voicemail" },
  { id: "busy", label: "Busy" },
  { id: "wrong_number", label: "Wrong number" },
];

const CONSENT_METHODS: ReadonlyArray<{ value: ConsentMethod; label: string }> = [
  { value: "web_form", label: "Web form" },
  { value: "in_person", label: "In person" },
  { value: "phone_ivr", label: "Phone / verbal" },
  { value: "sms", label: "SMS reply" },
  { value: "paper", label: "Signed form" },
  { value: "inbound_opt_out", label: "Inbound opt-out" },
  { value: "other", label: "Other" },
];

const MERGE_TOKENS = ["@clientName", "@firstName", "@companyName", "@phone", "@email", "{{link}}"] as const;

export function renderLeadTokens(
  text: string,
  contact: Pick<OutreachContact, "name" | "email" | "phone" | "phoneE164" | "company">,
  assetTitle?: string | null,
): string {
  const fullName = contact.name?.trim() || "there";
  const firstName = fullName.split(/\s+/)[0] || "there";
  const companyName = contact.company?.name?.trim() || "";
  const phone = contact.phoneE164 || contact.phone || "";
  const email = contact.email || "";
  const linkPreview = assetTitle ? `[Tracked link: ${assetTitle}]` : "https://multies.si/t/preview";

  return text
    .replace(/@clientName\b|\{\{\s*clientName\s*\}\}/gi, fullName)
    .replace(/@firstName\b|\{\{\s*firstName\s*\}\}/gi, firstName)
    .replace(/@companyName\b|\{\{\s*companyName\s*\}\}/gi, companyName || "your team")
    .replace(/@phone\b|\{\{\s*phone\s*\}\}/gi, phone)
    .replace(/@email\b|\{\{\s*email\s*\}\}/gi, email)
    .replace(/\{\{\s*link\s*\}\}|@trackedLink\b/gi, linkPreview);
}

function effectiveConsentForChannel(
  consents: ConsentRecordRow[],
  channel: ConsentChannel,
): { status: ConsentStatus | "UNKNOWN"; latestId: string | null; method: string | null; recordedAt: string | null } {
  const match = consents.find((row) => row.channel === channel || row.channel === "all");
  if (!match) {
    return { status: "UNKNOWN", latestId: null, method: null, recordedAt: null };
  }
  return {
    status: match.status,
    latestId: match.id,
    method: match.method,
    recordedAt: match.recordedAt,
  };
}

export function OutreachComposer({
  contact,
  defaultChannel = "whatsapp",
  onSent,
  className,
}: OutreachComposerProps) {
  const qc = useQueryClient();
  const [channel, setChannel] = useState<OutreachChannel>(defaultChannel);
  const [templateId, setTemplateId] = useState<string>("");
  const [assetId, setAssetId] = useState<string>("");
  const [subject, setSubject] = useState<string>("");
  const [body, setBody] = useState<string>("Hi @clientName, thanks for getting in touch.");
  const [requestId, setRequestId] = useState<string>(() => `out-${randomUuid()}`);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);

  // Inline consent form state
  const [showConsentForm, setShowConsentForm] = useState(false);
  const [consentStatus, setConsentStatus] = useState<ConsentStatus>("GRANTED");
  const [consentChannel, setConsentChannel] = useState<ConsentChannel>("whatsapp");
  const [consentMethod, setConsentMethod] = useState<ConsentMethod>("web_form");
  const [consentSourceRef, setConsentSourceRef] = useState("");

  // Post-call quick-log state
  const [showCallLog, setShowCallLog] = useState(defaultChannel === "call");
  const [callOutcome, setCallOutcome] = useState<CallOutcome>("connected");
  const [callDurationSec, setCallDurationSec] = useState<string>("120");
  const [callNotes, setCallNotes] = useState<string>("");
  const [callFollowUp, setCallFollowUp] = useState<string>("");

  const bodyRef = useRef<HTMLTextAreaElement>(null);

  // Reset idempotency requestId whenever the user changes the contact, channel, or message draft.
  useEffect(() => {
    setRequestId(`out-${randomUuid()}`);
  }, [contact.id, channel, subject, body, assetId, templateId]);

  useEffect(() => {
    setHandoffUrl(null);
  }, [contact.id]);

  const activeChannelMeta = CHANNELS.find((c) => c.id === channel) ?? CHANNELS[0];

  const templatesQuery = useQuery({
    queryKey: ["crm-engage-templates"],
    queryFn: async () => {
      const res = await api.get<{ templates?: TemplateOption[]; items?: TemplateOption[] }>("/crm/engage/templates");
      return res.templates ?? res.items ?? [];
    },
    staleTime: 30_000,
  });

  const assetsQuery = useQuery({
    queryKey: ["crm-engage-assets"],
    queryFn: async () => {
      const res = await api.get<{ assets?: TrackedAssetOption[]; items?: TrackedAssetOption[] }>("/crm/engage/assets");
      return res.assets ?? res.items ?? [];
    },
    staleTime: 30_000,
  });

  const consentsQuery = useQuery({
    queryKey: ["crm-contact-consents", contact.id],
    queryFn: async () =>
      (
        await api.get<{ consents: ConsentRecordRow[] }>(
          `/crm/leads/contacts/${encodeURIComponent(contact.id)}/consents`,
        )
      ).consents,
  });

  const templates = templatesQuery.data ?? [];
  const assets = useMemo(() => assetsQuery.data ?? [], [assetsQuery.data]);
  const consents = useMemo(
    () => (Array.isArray(consentsQuery.data) ? consentsQuery.data : []),
    [consentsQuery.data],
  );

  const activeConsent = useMemo(
    () => effectiveConsentForChannel(consents, activeChannelMeta.consentChannel),
    [consents, activeChannelMeta.consentChannel],
  );

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === assetId) ?? null,
    [assets, assetId],
  );

  const renderedPreview = useMemo(() => {
    const merged = renderLeadTokens(body, contact, selectedAsset?.title ?? null);
    if (selectedAsset && !/\{\{\s*link\s*\}\}|@trackedLink\b/i.test(body)) {
      return `${merged}\n\n[Tracked link: ${selectedAsset.title}]`;
    }
    return merged;
  }, [body, contact, selectedAsset]);

  const renderedSubject = useMemo(
    () => renderLeadTokens(subject, contact, selectedAsset?.title ?? null),
    [subject, contact, selectedAsset],
  );

  const recordConsentMutation = useMutation({
    mutationFn: async () => {
      const latestForTarget = effectiveConsentForChannel(consents, consentChannel);
      const supersedesConsentId =
        consentStatus === "GRANTED" && latestForTarget.status === "DENIED"
          ? latestForTarget.latestId
          : null;

      return api.post<{ consent: { id: string; status: ConsentStatus; channel: ConsentChannel } }>(
        `/crm/leads/contacts/${encodeURIComponent(contact.id)}/consents`,
        {
          channel: consentChannel,
          status: consentStatus,
          method: consentMethod,
          sourceRef: consentSourceRef.trim() || null,
          supersedesConsentId,
        },
      );
    },
    onSuccess: () => {
      toast.success(
        consentStatus === "GRANTED"
          ? `Consent recorded as opt-in (${consentChannel}).`
          : `Consent withdrawal recorded (${consentChannel}).`,
      );
      setConsentSourceRef("");
      setShowConsentForm(false);
      void qc.invalidateQueries({ queryKey: ["crm-contact-consents", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
    },
    onError: (err) => {
      showError(err as Error);
    },
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      return api.post<{
        ok?: boolean;
        outboundId?: string;
        duplicate?: boolean;
        status?: string;
        handoffUrl?: string | null;
        trackedLinkUrl?: string | null;
      }>("/crm/engage/outreach/send", {
        requestId,
        contactId: contact.id,
        channel,
        subject: channel === "email" ? subject.trim() : undefined,
        body: body.trim(),
        assetId: assetId || undefined,
        humanInitiated: true,
      });
    },
    onSuccess: (res) => {
      const nextHandoff = res.handoffUrl ?? null;
      setHandoffUrl(nextHandoff);
      if (nextHandoff && typeof window !== "undefined") {
        window.open(nextHandoff, "_blank", "noopener,noreferrer");
      }
      if (nextHandoff || res.status === "handoff") {
        toast.info("Handoff ready. Finish sending in the other app.");
      } else if (res.status === "queued") {
        toast.info("Email queued. It hasn't been sent yet.");
      } else if (res.status === "sent") {
        toast.success(res.duplicate ? "Already sent with this request." : "Outreach sent and logged to timeline.");
      } else if (res.status === "failed") {
        toast.error("Message was not sent.");
      }
      setRequestId(`out-${randomUuid()}`);
      void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      if (res.status === "sent" && !nextHandoff) onSent?.();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "consent_required") {
        setConsentChannel(activeChannelMeta.consentChannel);
        setConsentStatus("GRANTED");
        setShowConsentForm(true);
      }
      showError(err as Error);
    },
  });

  const callLogMutation = useMutation({
    mutationFn: async () => {
      const durationSec = Math.max(0, Math.round(Number(callDurationSec) || 0));
      const followUpAt = callFollowUp.trim()
        ? new Date(`${callFollowUp.trim()}T09:00:00`).toISOString()
        : null;
      return api.post<{ ok?: boolean }>("/crm/engage/outreach/call-log", {
        contactId: contact.id,
        outcome: callOutcome,
        durationSec,
        notes: callNotes.trim(),
        followUpAt,
      });
    },
    onSuccess: () => {
      toast.success("Call logged to timeline.");
      setCallNotes("");
      setCallFollowUp("");
      void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-actions"] });
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      onSent?.();
    },
    onError: (err) => {
      showError(err as Error);
    },
  });

  const handleSelectTemplate = (id: string) => {
    setTemplateId(id);
    const chosen = templates.find((t) => t.id === id);
    if (!chosen) return;
    setBody(chosen.body);
    if (chosen.subject) setSubject(chosen.subject);
  };

  const insertToken = (token: string) => {
    const el = bodyRef.current;
    if (!el) {
      setBody((prev) => `${prev}${prev.endsWith(" ") || !prev ? "" : " "}${token}`);
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const next = `${body.slice(0, start)}${token}${body.slice(end)}`;
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleChannelChange = (next: OutreachChannel) => {
    setChannel(next);
    const meta = CHANNELS.find((c) => c.id === next);
    if (meta) setConsentChannel(meta.consentChannel);
    if (next === "call") setShowCallLog(true);
  };

  const phoneTarget = contact.phoneE164 || contact.phone || "";
  const canSend =
    channel === "call"
      ? Boolean(phoneTarget)
      : channel === "email"
        ? Boolean(contact.email && body.trim())
        : Boolean((phoneTarget || contact.whatsappId) && body.trim());

  return (
    <Card className={cn("p-4", className)} data-testid="outreach-composer">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-fg">Outreach composer</h3>
          <Badge
            tone={
              activeConsent.status === "GRANTED"
                ? "ok"
                : activeConsent.status === "DENIED"
                  ? "bad"
                  : "warn"
            }
            dot
          >
            {activeConsent.status === "GRANTED"
              ? `Consent: Granted (${activeChannelMeta.consentChannel})`
              : activeConsent.status === "DENIED"
                ? `Consent: Denied (${activeChannelMeta.consentChannel})`
                : `Consent: Unknown (${activeChannelMeta.consentChannel})`}
          </Badge>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setConsentChannel(activeChannelMeta.consentChannel);
              setShowConsentForm((v) => !v);
            }}
            data-testid="toggle-consent-form"
          >
            {activeConsent.status === "GRANTED" ? (
              <IconShieldCheck className="h-3.5 w-3.5 text-ok" />
            ) : activeConsent.status === "DENIED" ? (
              <IconShieldAlert className="h-3.5 w-3.5 text-bad" />
            ) : (
              <IconShield className="h-3.5 w-3.5" />
            )}
            Record opt-in / withdrawal
          </Button>
          <Button
            size="sm"
            variant={showCallLog ? "secondary" : "ghost"}
            onClick={() => setShowCallLog((v) => !v)}
            data-testid="toggle-call-log"
          >
            <IconPhone className="h-3.5 w-3.5" />
            Call log
          </Button>
        </div>
      </div>

      {/* Inline Consent Form */}
      {showConsentForm && (
        <div
          className="mb-4 rounded-lg border border-line bg-fill/40 p-3.5"
          data-testid="inline-consent-form"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <p className="text-[13px] font-semibold text-fg">
              Record consent change (append-only ledger)
            </p>
            <span className="text-xs text-subtle">Never overwrites past records</span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Action">
              {(props) => (
                <Select
                  {...props}
                  value={consentStatus}
                  onChange={(e) => setConsentStatus(e.target.value as ConsentStatus)}
                >
                  <option value="GRANTED">Opt-in (GRANTED)</option>
                  <option value="DENIED">Withdrawal (DENIED)</option>
                </Select>
              )}
            </Field>
            <Field label="Channel">
              {(props) => (
                <Select
                  {...props}
                  value={consentChannel}
                  onChange={(e) => setConsentChannel(e.target.value as ConsentChannel)}
                >
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                  <option value="email">Email</option>
                  <option value="call">Call</option>
                  <option value="all">All channels</option>
                </Select>
              )}
            </Field>
            <Field label="Method">
              {(props) => (
                <Select
                  {...props}
                  value={consentMethod}
                  onChange={(e) => setConsentMethod(e.target.value as ConsentMethod)}
                >
                  {CONSENT_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
            <Field label="Source reference (optional)" className="flex-1">
              {(props) => (
                <Input
                  {...props}
                  placeholder="e.g. Web intake form #104 or verbal opt-in"
                  value={consentSourceRef}
                  onChange={(e) => setConsentSourceRef(e.target.value)}
                />
              )}
            </Field>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setShowConsentForm(false)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant={consentStatus === "DENIED" ? "danger" : "primary"}
                loading={recordConsentMutation.isPending}
                onClick={() => recordConsentMutation.mutate()}
                data-testid="submit-consent-record"
              >
                <IconCheck className="h-3.5 w-3.5" />
                Save consent
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Channel selector */}
      <div
        role="tablist"
        aria-label="Outreach channel"
        className="mb-3 flex flex-wrap gap-1 rounded-lg bg-fill p-1"
      >
        {CHANNELS.map((item) => {
          const Icon = item.icon;
          const active = channel === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => handleChannelChange(item.id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors max-sm:min-h-10",
                active ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
              )}
              data-testid={`channel-tab-${item.id}`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Template & Tracked Asset pickers */}
      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Template">
          {(props) => (
            <Select
              {...props}
              value={templateId}
              onChange={(e) => handleSelectTemplate(e.target.value)}
              data-testid="outreach-template-select"
            >
              <option value="">Write custom message</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  [{t.channel}] {t.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Attach tracked PDF or micro-page">
          {(props) => (
            <Select
              {...props}
              value={assetId}
              onChange={(e) => setAssetId(e.target.value)}
              data-testid="outreach-asset-select"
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

      {channel === "email" && (
        <div className="mb-3">
          <Field label="Subject">
            {(props) => (
              <Input
                {...props}
                placeholder="Quick follow-up for @clientName"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                data-testid="outreach-subject"
              />
            )}
          </Field>
        </div>
      )}

      {/* Message body + token helpers */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <label htmlFor={`outreach-body-${contact.id}`} className="text-[13px] font-medium text-fg/90">
            {channel === "call" ? "Call script / talking points" : "Message"}
          </label>
          <div className="flex flex-wrap items-center gap-1">
            {MERGE_TOKENS.map((tok) => (
              <button
                key={tok}
                type="button"
                onClick={() => insertToken(tok)}
                className="rounded border border-line bg-fill px-1.5 py-0.5 font-mono text-[11px] text-muted hover:border-brand/40 hover:text-fg"
              >
                {tok}
              </button>
            ))}
          </div>
        </div>
        <Textarea
          ref={bodyRef}
          id={`outreach-body-${contact.id}`}
          rows={4}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Hi @clientName, ..."
          data-testid="outreach-body"
        />
      </div>

      {/* Live @clientName preview */}
      <div className="mt-3 rounded-lg border border-line bg-fill/35 p-3" data-testid="outreach-live-preview">
        <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px] font-medium text-muted">
          <span className="inline-flex items-center gap-1">
            <IconTemplate className="h-3.5 w-3.5" />
            Live preview for {contact.name || contact.phone || contact.email || "lead"}
          </span>
          {selectedAsset && (
            <Badge tone="brand">
              <IconFilePdf className="h-3 w-3" />
              {selectedAsset.title}
            </Badge>
          )}
        </div>
        {channel === "email" && renderedSubject && (
          <p className="mb-1 text-xs font-semibold text-fg">Subject: {renderedSubject}</p>
        )}
        <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-fg/90">
          {renderedPreview || "Start typing to preview personalized text."}
        </p>
      </div>

      {/* Handoff banner if returned */}
      {handoffUrl && (
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ok/30 bg-ok-soft px-3 py-2 text-xs text-fg"
          data-testid="outreach-handoff-banner"
        >
          <span>Handoff ready. If a new tab did not open, launch it below.</span>
          <a
            href={handoffUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-ok underline"
          >
            <IconExternalLink className="h-3.5 w-3.5" />
            Open handoff
          </a>
        </div>
      )}

      {/* Send footer */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-subtle">
          {channel === "email"
            ? contact.email
              ? `To: ${contact.email}`
              : "No email address on file for this lead."
            : phoneTarget
              ? `To: ${phoneTarget}`
              : "No phone number on file for this lead."}
        </span>
        <div className="flex items-center gap-2">
          {channel === "call" && phoneTarget && (
            <a
              href={`tel:${phoneTarget}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-sm font-medium text-fg hover:bg-hover"
            >
              <IconPhone className="h-4 w-4" />
              Dial {phoneTarget}
            </a>
          )}
          <Button
            variant="primary"
            disabled={!canSend}
            loading={sendMutation.isPending}
            onClick={() => sendMutation.mutate()}
            data-testid="outreach-send-btn"
          >
            <IconSend className="h-4 w-4" />
            {channel === "whatsapp_link"
              ? "Open WhatsApp link"
              : channel === "call"
                ? "Start call handoff"
                : `Send via ${activeChannelMeta.label}`}
          </Button>
        </div>
      </div>

      {/* Post-Call Quick-Log */}
      {showCallLog && (
        <div
          className="mt-4 border-t border-line pt-4"
          data-testid="post-call-quick-log"
        >
          <h4 className="mb-2.5 text-[13px] font-semibold text-fg">Post-call quick log</h4>
          <div className="mb-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Call outcome">
            {CALL_OUTCOMES.map((o) => (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={callOutcome === o.id}
                onClick={() => setCallOutcome(o.id)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs font-medium transition-colors max-sm:min-h-10",
                  callOutcome === o.id
                    ? "border-brand bg-brand-soft text-brand-hover"
                    : "border-line bg-surface text-muted hover:text-fg",
                )}
                data-testid={`call-outcome-${o.id}`}
              >
                {o.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Duration (seconds)">
              {(props) => (
                <Input
                  {...props}
                  type="number"
                  min={0}
                  max={86400}
                  value={callDurationSec}
                  onChange={(e) => setCallDurationSec(e.target.value)}
                  data-testid="call-log-duration"
                />
              )}
            </Field>
            <Field label="Follow-up date (optional)">
              {(props) => (
                <Input
                  {...props}
                  type="date"
                  value={callFollowUp}
                  onChange={(e) => setCallFollowUp(e.target.value)}
                  data-testid="call-log-followup"
                />
              )}
            </Field>
          </div>
          <div className="mt-3">
            <Field label="Call notes">
              {(props) => (
                <Textarea
                  {...props}
                  rows={2}
                  placeholder="Key takeaways, objections, or next step..."
                  value={callNotes}
                  onChange={(e) => setCallNotes(e.target.value)}
                  data-testid="call-log-notes"
                />
              )}
            </Field>
          </div>
          <div className="mt-3 flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              loading={callLogMutation.isPending}
              onClick={() => callLogMutation.mutate()}
              data-testid="call-log-submit"
            >
              <IconCheck className="h-3.5 w-3.5" />
              Save call log
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
