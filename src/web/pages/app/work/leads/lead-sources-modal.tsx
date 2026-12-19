import { useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { randomUuid } from "@/shared/random";
import { api } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { useMe } from "@/web/lib/queries";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, CopyButton } from "@/web/components/ui/misc";
import {
  IconCheck,
  IconExternalLink,
  IconFileUp,
  IconGlobe,
  IconMail,
  IconPlugZap,
  IconSparkle,
  IconUpload,
  IconWebhook,
  IconZap,
} from "@/web/components/ui/icon";

export interface LeadSourcesModalProps {
  open: boolean;
  onClose: () => void;
  onLeadCreated?: (contactId: string) => void;
}

interface ImportPreviewResponse {
  format: "csv" | "vcard";
  totalRows: number;
  newCount: number;
  phoneMergeCount: number;
  emailReviewCount: number;
  invalidCount: number;
  sampleRows: Array<{
    rowIndex: number;
    name?: string;
    email: string | null;
    phone?: string;
    phoneE164: string | null;
    notes?: string;
    action: "new" | "phone_merge" | "email_review" | "invalid";
  }>;
}

interface ImportCommitResponse {
  totalRows: number;
  importedCount: number;
  newCount: number;
  mergedCount: number;
  reviewCount: number;
  invalidCount: number;
}

interface EmailParseResponse {
  lead?: {
    contactId: string;
    canonicalContactId: string;
    duplicate: boolean;
    dedupeOutcome?: string;
  };
  parsed?: {
    name?: string;
    email?: string | null;
    phone?: string | null;
    source?: string | null;
  };
}

type AdBackfillProvider = "meta" | "linkedin" | "tiktok" | "google_ads";
type AdBackfillHours = 24 | 72 | 168;

interface OAuthProviderStatus {
  provider: AdBackfillProvider;
  leadSource: string;
  connected: boolean;
  mode: "oauth" | "webhook" | "disconnected";
  oauthConnected: boolean;
  webhookActive: boolean;
  accountLabel: string | null;
  accountId: string | null;
  lastSyncedAt: string | null;
  leadCount: number;
}

interface AdBackfillResponse {
  provider: AdBackfillProvider;
  pastHours: AdBackfillHours;
  dryRun: boolean;
  found: number;
  imported: number;
  merged: number;
  duplicatesSkipped: number;
}

const AD_PROVIDER_LABELS: Record<AdBackfillProvider, string> = {
  meta: "Meta",
  linkedin: "LinkedIn",
  tiktok: "TikTok",
  google_ads: "Google Ads",
};

const AD_PROVIDER_ORDER: readonly AdBackfillProvider[] = [
  "meta",
  "linkedin",
  "tiktok",
  "google_ads",
];

const SAMPLE_TEST_LEADS = [
  {
    name: "Liam Chen",
    phone: "0418 729 410",
    email: "liam.chen@harbourview.com.au",
    notes: "Interested in 3-bedroom coastal listing. Requested floorplan and inspection times.",
  },
  {
    name: "Chloe Nguyen",
    phone: "0423 614 892",
    email: "chloe@bayviewdesign.com.au",
    notes: "Submitted pricing request from website form. Prefers WhatsApp message.",
  },
  {
    name: "Noah Williams",
    phone: "0431 885 204",
    email: "noah.williams@northshore.au",
    notes: "Looking for a consultation this week. Asked for service brochure PDF.",
  },
];

export function LeadSourcesModal({
  open,
  onClose,
  onLeadCreated,
}: LeadSourcesModalProps) {
  const qc = useQueryClient();
  const me = useMe();
  const orgId = me.data?.organization?.id ?? "your-workspace";
  const orgName = me.data?.organization?.name ?? "our workspace";
  const ownerName = me.data?.user?.name ?? "Sales Team";
  const ownerEmail = me.data?.user?.email ?? "";
  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://app.multies.si";

  const [showEmailParser, setShowEmailParser] = useState(false);
  const [emailFrom, setEmailFrom] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");

  const [showImporter, setShowImporter] = useState(false);
  const [importFormat, setImportFormat] = useState<"csv" | "vcard">("csv");
  const [importCountryCode, setImportCountryCode] = useState("61");
  const [importContent, setImportContent] = useState("");
  const [importPreview, setImportPreview] = useState<ImportPreviewResponse | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [backfillProvider, setBackfillProvider] = useState<AdBackfillProvider>("meta");
  const [backfillHours, setBackfillHours] = useState<AdBackfillHours>(72);
  const [backfillResult, setBackfillResult] = useState<AdBackfillResponse | null>(null);

  const oauthStatusQuery = useQuery({
    queryKey: ["crm-lead-sources-oauth-status"],
    queryFn: async () =>
      (await api.get<{ providers: OAuthProviderStatus[] }>("/crm/leads/sources/oauth-status"))
        .providers,
    enabled: open,
    staleTime: 30_000,
  });

  const backfillMutation = useMutation({
    mutationFn: ({ dryRun }: { dryRun: boolean }) =>
      api.post<AdBackfillResponse>("/crm/leads/sources/backfill", {
        provider: backfillProvider,
        pastHours: backfillHours,
        dryRun,
      }),
    onSuccess: (res) => {
      setBackfillResult(res);
      if (res.dryRun) {
        toast.success(
          `Preview ready: ${res.found} found, ${res.imported} new, ${res.merged} to merge.`,
        );
      } else {
        toast.success(
          `Backfill complete: ${res.imported} imported, ${res.merged} merged, ${res.duplicatesSkipped} skipped.`,
        );
        void qc.invalidateQueries({ queryKey: ["crm-leads"] });
        void qc.invalidateQueries({ queryKey: ["contacts"] });
        void qc.invalidateQueries({ queryKey: ["crm-lead-sources-oauth-status"] });
      }
    },
    onError: (err) => showError(err as Error),
  });

  const sendTestLeadMutation = useMutation({
    mutationFn: async () => {
      const sample = SAMPLE_TEST_LEADS[Math.floor(Math.random() * SAMPLE_TEST_LEADS.length)]!;
      const suffix = String(Math.floor(100 + Math.random() * 899));
      const phone = sample.phone.replace(/\d{3}$/, suffix);
      return api.post<{ contactId: string; canonicalContactId: string }>(
        "/crm/leads/intake",
        {
          source: "website_form",
          externalEventId: `test-lead-${randomUuid()}`,
          name: sample.name,
          phone,
          defaultCountryCode: "61",
          email: sample.email,
          notes: sample.notes,
          sourceRef: "Test Lead Generator",
        },
      );
    },
    onSuccess: (res) => {
      toast.success("Test lead captured in under 1 second.");
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      onLeadCreated?.(res.canonicalContactId || res.contactId);
      onClose();
    },
    onError: (err) => showError(err as Error),
  });

  const emailDraft = {
    from: emailFrom.trim() || undefined,
    subject: emailSubject.trim(),
    text: emailBody,
    defaultCountryCode: "61",
  };
  const emailPreviewMutation = useMutation({
    mutationFn: (draft: typeof emailDraft) =>
      api.post<EmailParseResponse>("/crm/leads/adapters/email-parse", { ...draft, ingest: false }),
    onError: (err) => showError(err as Error),
  });
  const emailCaptureMutation = useMutation({
    mutationFn: (draft: typeof emailDraft) =>
      api.post<EmailParseResponse>("/crm/leads/adapters/email-parse", { ...draft, ingest: true }),
    onSuccess: (res) => {
      if (!res.lead) {
        toast.error("The lead could not be confirmed. Try again.");
        return;
      }
      toast.success(res.lead.duplicate ? "This inquiry was already captured." : "Lead added.");
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["crm-dedupe-review"] });
      const id = res.lead.canonicalContactId || res.lead.contactId;
      if (id) onLeadCreated?.(id);
      closeSources();
    },
    onError: (err) => showError(err as Error),
  });
  const parsedEmail = emailPreviewMutation.data?.parsed;
  const reviewedEmailDraft = emailPreviewMutation.variables;
  const emailParserBusy = emailPreviewMutation.isPending || emailCaptureMutation.isPending;
  const emailPreviewHasContact = Boolean(parsedEmail?.email || parsedEmail?.phone);

  function closeSources() {
    emailPreviewMutation.reset();
    onClose();
  }

  const previewImportMutation = useMutation({
    mutationFn: () =>
      api.post<ImportPreviewResponse>("/crm/leads/import/preview", {
        format: importFormat,
        content: importContent,
        defaultCountryCode: importCountryCode.replace(/\D/g, "") || "61",
      }),
    onSuccess: (preview) => {
      setImportPreview(preview);
    },
    onError: (err) => showError(err as Error),
  });

  const commitImportMutation = useMutation({
    mutationFn: () =>
      api.post<ImportCommitResponse>("/crm/leads/import/commit", {
        format: importFormat,
        content: importContent,
        defaultCountryCode: importCountryCode.replace(/\D/g, "") || "61",
        batchId: `imp-${randomUuid().slice(0, 12)}`,
      }),
    onSuccess: (res) => {
      toast.success(
        `Imported ${res.newCount} new, ${res.mergedCount} merged, ${res.reviewCount} queued for review.`,
      );
      setImportPreview(null);
      setImportContent("");
      setShowImporter(false);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["crm-dedupe-review"] });
    },
    onError: (err) => showError(err as Error),
  });

  const handleFileUpload = (file: File | null) => {
    if (!file) return;
    if (file.name.toLowerCase().endsWith(".vcf") || file.name.toLowerCase().endsWith(".vcard")) {
      setImportFormat("vcard");
    } else {
      setImportFormat("csv");
    }
    const reader = new FileReader();
    reader.onload = () => {
      setImportContent(typeof reader.result === "string" ? reader.result : "");
      setImportPreview(null);
    };
    reader.readAsText(file);
  };

  const webhooks = [
    {
      id: "meta",
      name: "Meta Lead Ads",
      desc: "Instant capture from Facebook and Instagram lead forms.",
      url: `${origin}/api/webhooks/leads/meta/${orgId}`,
    },
    {
      id: "google",
      name: "Google Ads Lead Forms",
      desc: "Route Google Search, Display, and YouTube lead form extensions.",
      url: `${origin}/api/webhooks/leads/google/${orgId}`,
    },
    {
      id: "linkedin",
      name: "LinkedIn Lead Gen Forms",
      desc: "Capture B2B Sponsored Content and Message Ad submissions.",
      url: `${origin}/api/webhooks/leads/linkedin/${orgId}`,
    },
    {
      id: "tiktok",
      name: "TikTok Lead Gen",
      desc: "Capture TikTok Instant Forms with automatic phone normalization.",
      url: `${origin}/api/webhooks/leads/tiktok/${orgId}`,
    },
    {
      id: "hook",
      name: "Smart Webhook (Zapier, Make, Websites, Typeform)",
      desc: "Universal JSON endpoint that detects name, phone, email, and notes automatically.",
      url: `${origin}/api/webhooks/leads/hook/${orgId}/default`,
    },
  ];

  return (
    <Dialog
      open={open}
      onClose={closeSources}
      size="4xl"
      title="Lead Sources and Integrations"
      description="Connect ad forms, webhooks, forwarded emails, or bulk contact files to capture leads immediately."
      footer={
        <Button variant="secondary" onClick={closeSources}>
          Done
        </Button>
      }
    >
      <div className="max-h-[72vh] space-y-5 overflow-y-auto pr-1" data-testid="lead-sources-modal">
        {/* One-Click Ad Sync & Backfill */}
        <section
          className="space-y-3 rounded-xl bg-fill/40 p-4"
          data-testid="lead-sources-ad-backfill"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-fg">One-Click Ad Sync & Backfill</h3>
              <p className="mt-0.5 text-xs text-muted">
                Check ad platform connection status and pull missed leads from the past 24 hours to 7 days.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Ad platform">
            {AD_PROVIDER_ORDER.map((provider) => {
              const info = (oauthStatusQuery.data ?? []).find((p) => p.provider === provider);
              const selected = backfillProvider === provider;
              const statusLabel = info?.mode === "oauth"
                ? "OAuth"
                : info?.mode === "webhook"
                  ? "Webhook"
                  : "Not connected";
              return (
                <button
                  key={provider}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    setBackfillProvider(provider);
                    setBackfillResult(null);
                  }}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs transition-colors",
                    selected
                      ? "bg-surface font-medium text-fg shadow-card"
                      : "text-muted hover:bg-hover hover:text-fg",
                  )}
                  data-testid={`backfill-provider-${provider}`}
                >
                  <span>{AD_PROVIDER_LABELS[provider]}</span>
                  <Badge
                    tone={
                      info?.mode === "oauth"
                        ? "ok"
                        : info?.mode === "webhook"
                          ? "brand"
                          : "neutral"
                    }
                    dot={Boolean(info?.connected)}
                  >
                    {statusLabel}
                  </Badge>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Select
              aria-label="Backfill timeframe"
              value={String(backfillHours)}
              onChange={(e) => {
                setBackfillHours(Number(e.target.value) as AdBackfillHours);
                setBackfillResult(null);
              }}
              className="h-8 !w-auto min-w-[148px] bg-surface py-0 text-xs"
              data-testid="backfill-timeframe-select"
            >
              <option value="24">Past 24 hours</option>
              <option value="72">Past 72 hours</option>
              <option value="168">Past 7 days</option>
            </Select>
            <Button
              size="sm"
              variant="secondary"
              loading={backfillMutation.isPending && backfillMutation.variables?.dryRun === true}
              disabled={backfillMutation.isPending}
              onClick={() => backfillMutation.mutate({ dryRun: true })}
              data-testid="backfill-preview-btn"
            >
              Preview (Dry Run)
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={backfillMutation.isPending && backfillMutation.variables?.dryRun === false}
              disabled={backfillMutation.isPending}
              onClick={() => backfillMutation.mutate({ dryRun: false })}
              data-testid="backfill-import-btn"
            >
              <IconCheck className="h-3.5 w-3.5" />
              Import Leads
            </Button>
          </div>

          {backfillResult && (
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-surface px-3 py-2 text-xs tabular-nums"
              data-testid="backfill-result-summary"
            >
              <span className="font-medium text-fg">
                {AD_PROVIDER_LABELS[backfillResult.provider]} ({backfillResult.dryRun ? "Preview" : "Imported"}):
              </span>
              <span className="text-muted">
                Found <strong className="font-medium text-fg">{backfillResult.found}</strong>
              </span>
              <span className="text-ok">
                {backfillResult.dryRun ? "Would import" : "Imported"}{" "}
                <strong>{backfillResult.imported}</strong>
              </span>
              <span className="text-brand-hover">
                {backfillResult.dryRun ? "Would merge" : "Merged"}{" "}
                <strong>{backfillResult.merged}</strong>
              </span>
              {backfillResult.duplicatesSkipped > 0 && (
                <span className="text-subtle">
                  Skipped <strong>{backfillResult.duplicatesSkipped}</strong>
                </span>
              )}
            </div>
          )}
        </section>

        {/* Top strip: Test Lead + Native Multies Forms side by side */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="flex flex-col justify-between gap-3 rounded-xl bg-brand-soft/35 p-4">
            <div>
              <div className="flex items-center gap-2">
                <IconZap className="h-4 w-4 text-brand-hover" />
                <h3 className="text-sm font-semibold text-fg">Test instant capture</h3>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Send a sample lead straight to your inbox to verify alerts and quick-send workflows.
              </p>
            </div>
            <div>
              <Button
                variant="primary"
                size="sm"
                loading={sendTestLeadMutation.isPending}
                onClick={() => sendTestLeadMutation.mutate()}
                data-testid="send-test-lead-btn"
              >
                <IconSparkle className="h-3.5 w-3.5" />
                Send Test Lead
              </Button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3 rounded-xl bg-fill/45 p-4">
            <div>
              <div className="flex items-center gap-2">
                <IconGlobe className="h-4 w-4 text-brand-hover" />
                <h3 className="text-sm font-semibold text-fg">Multies Forms</h3>
                <Badge tone="ok" dot>
                  Connected
                </Badge>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Every submission on your native workspace forms creates or merges a lead automatically.
              </p>
            </div>
            <div>
              <Link
                to="/app/forms"
                onClick={onClose}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg transition-colors hover:bg-hover"
              >
                <IconExternalLink className="h-3.5 w-3.5" />
                Manage Forms
              </Link>
            </div>
          </div>
        </div>

        {/* Webhook Integration 2-Column Grid */}
        <section className="space-y-2.5">
          <h3 className="text-[13px] font-semibold text-fg">Ad Platforms and Webhooks</h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {webhooks.map((hook, idx) => (
              <div
                key={hook.id}
                className={
                  idx === webhooks.length - 1 && webhooks.length % 2 === 1
                    ? "space-y-2.5 rounded-xl bg-fill/40 p-4 md:col-span-2"
                    : "space-y-2.5 rounded-xl bg-fill/40 p-4"
                }
                data-testid={`lead-source-card-${hook.id}`}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <IconWebhook className="h-4 w-4 shrink-0 text-muted" />
                    <h4 className="text-[13.5px] font-semibold text-fg">{hook.name}</h4>
                  </div>
                  <p className="mt-0.5 text-xs text-muted">{hook.desc}</p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface px-3 py-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-fg">
                    {hook.url}
                  </code>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <CopyButton
                      value={hook.url}
                      label="Copy URL"
                      toastText={`${hook.name} webhook URL copied`}
                    />
                    <CopyButton
                      value={[
                        `Hi, please help me send my ${hook.name} leads to Multies CRM.`,
                        "",
                        `Workspace: ${orgName}`,
                        `Account: ${ownerName}${ownerEmail ? ` (${ownerEmail})` : ""}`,
                        `Webhook URL: ${hook.url}`,
                        "",
                        "Please POST JSON lead payloads (name, phone, email, notes) to the URL above.",
                      ].join("\n")}
                      label="Agency handoff"
                      toastText={`Setup request copied for ${hook.name}`}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Email-to-Lead & CSV Importer hairline rows */}
        <section className="divide-y divide-line border-t border-line">
          {/* Email-to-Lead AI Parser */}
          <div className="py-4" data-testid="lead-source-email-parser">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <IconMail className="h-4 w-4 text-muted" />
                  <h3 className="text-sm font-semibold text-fg">Email-to-Lead Parser</h3>
                </div>
                <p className="mt-0.5 text-xs text-muted">
                  Preview details from a forwarded inquiry before adding it to Leads.
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={emailParserBusy}
                onClick={() => {
                  emailPreviewMutation.reset();
                  setShowEmailParser((v) => !v);
                }}
              >
                <IconPlugZap className="h-3.5 w-3.5" />
                {showEmailParser ? "Hide parser" : "Parse email"}
              </Button>
            </div>

            {showEmailParser && (
              <div className="mt-4 space-y-3 rounded-xl bg-fill/35 p-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="From address">
                    {(props) => (
                      <Input
                        {...props}
                        value={emailFrom}
                        disabled={emailParserBusy}
                        onChange={(e) => {
                          emailPreviewMutation.reset();
                          setEmailFrom(e.target.value);
                        }}
                        placeholder="alerts@portal.com"
                      />
                    )}
                  </Field>
                  <Field label="Subject">
                    {(props) => (
                      <Input
                        {...props}
                        value={emailSubject}
                        disabled={emailParserBusy}
                        onChange={(e) => {
                          emailPreviewMutation.reset();
                          setEmailSubject(e.target.value);
                        }}
                        placeholder="New website inquiry"
                      />
                    )}
                  </Field>
                </div>
                <Field label="Forwarded email body">
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={4}
                      value={emailBody}
                      disabled={emailParserBusy}
                      onChange={(e) => {
                        emailPreviewMutation.reset();
                        setEmailBody(e.target.value);
                      }}
                      placeholder="Paste lead notification email text..."
                    />
                  )}
                </Field>
                {parsedEmail && (
                  <div role="status" className="space-y-2 rounded-lg border border-line bg-surface p-3 text-xs" data-testid="email-parse-preview">
                    <p className="font-semibold text-fg">Preview only. No lead has been added.</p>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted">
                      {parsedEmail.name && <><dt>Name</dt><dd className="break-all text-fg">{parsedEmail.name}</dd></>}
                      {parsedEmail.email && <><dt>Email</dt><dd className="break-all text-fg">{parsedEmail.email}</dd></>}
                      {parsedEmail.phone && <><dt>Phone</dt><dd className="break-all text-fg">{parsedEmail.phone}</dd></>}
                      {parsedEmail.source && <><dt>Detected source</dt><dd className="break-all text-fg">{parsedEmail.source}</dd></>}
                    </dl>
                    {!emailPreviewHasContact && <p className="text-warn">Include a phone number or email address before adding this lead.</p>}
                  </div>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    size="sm"
                    variant={parsedEmail ? "secondary" : "primary"}
                    disabled={!emailBody.trim() || emailParserBusy}
                    loading={emailPreviewMutation.isPending}
                    onClick={() => emailPreviewMutation.mutate(emailDraft)}
                    data-testid="email-parse-preview-btn"
                  >
                    Preview lead
                  </Button>
                  {emailPreviewHasContact && reviewedEmailDraft && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={emailParserBusy}
                      loading={emailCaptureMutation.isPending}
                      onClick={() => emailCaptureMutation.mutate(reviewedEmailDraft)}
                      data-testid="email-parse-ingest-btn"
                    >
                      <IconCheck className="h-3.5 w-3.5" />
                      Add to Leads
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Phone-First CSV / vCard Importer */}
          <div className="pt-4" data-testid="lead-source-importer">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <IconFileUp className="h-4 w-4 text-muted" />
                  <h3 className="text-sm font-semibold text-fg">Phone-First CSV / vCard Importer</h3>
                </div>
                <p className="mt-0.5 text-xs text-muted">
                  Upload or paste CSV rows or .vcf cards. Exact phone matches merge cleanly while email-only matches route to Dedupe Review.
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setShowImporter((v) => !v)}
              >
                <IconUpload className="h-3.5 w-3.5" />
                {showImporter ? "Hide importer" : "Import contacts"}
              </Button>
            </div>

            {showImporter && (
              <div className="mt-4 space-y-3 rounded-xl bg-fill/35 p-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field label="Format">
                    {(props) => (
                      <Select
                        {...props}
                        value={importFormat}
                        onChange={(e) => {
                          setImportFormat(e.target.value as "csv" | "vcard");
                          setImportPreview(null);
                        }}
                      >
                        <option value="csv">CSV</option>
                        <option value="vcard">vCard (.vcf)</option>
                      </Select>
                    )}
                  </Field>
                  <Field label="Default country">
                    {(props) => (
                      <Select
                        {...props}
                        value={importCountryCode}
                        onChange={(e) => {
                          setImportCountryCode(e.target.value);
                          setImportPreview(null);
                        }}
                      >
                        <option value="61">+61 AU</option>
                        <option value="1">+1 US/CA</option>
                        <option value="44">+44 UK</option>
                        <option value="65">+65 SG</option>
                        <option value="64">+64 NZ</option>
                      </Select>
                    )}
                  </Field>
                  <div className="flex items-end">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,.vcf,.vcard,text/csv,text/vcard"
                      className="hidden"
                      onChange={(e) => handleFileUpload(e.target.files?.[0] ?? null)}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      className="w-full"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <IconUpload className="h-3.5 w-3.5" />
                      Choose file
                    </Button>
                  </div>
                </div>

                <Field label="Paste CSV or vCard text">
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={4}
                      placeholder={"name,phone,email,notes\nAva Scott,0412 333 444,ava@example.com,VIP inquiry"}
                      value={importContent}
                      onChange={(e) => {
                        setImportContent(e.target.value);
                        setImportPreview(null);
                      }}
                    />
                  )}
                </Field>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!importContent.trim()}
                    loading={previewImportMutation.isPending}
                    onClick={() => previewImportMutation.mutate()}
                    data-testid="import-preview-btn"
                  >
                    Preview dedupe
                  </Button>
                  {importPreview && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={importPreview.totalRows === 0}
                      loading={commitImportMutation.isPending}
                      onClick={() => commitImportMutation.mutate()}
                      data-testid="import-commit-btn"
                    >
                      <IconCheck className="h-3.5 w-3.5" />
                      Commit import (
                      {importPreview.newCount +
                        importPreview.phoneMergeCount +
                        importPreview.emailReviewCount}
                      )
                    </Button>
                  )}
                </div>

                {importPreview && (
                  <div className="space-y-2.5 rounded-xl bg-surface p-3.5">
                    <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
                      <span className="font-medium text-ok">{importPreview.newCount} New</span>
                      <span className="font-medium text-brand-hover">
                        {importPreview.phoneMergeCount} Phone Merge
                      </span>
                      <span className="font-medium text-warn">
                        {importPreview.emailReviewCount} Email Review
                      </span>
                      {importPreview.invalidCount > 0 && (
                        <span className="font-medium text-bad">
                          {importPreview.invalidCount} Invalid
                        </span>
                      )}
                    </div>
                    {importPreview.sampleRows.length > 0 && (
                      <div className="max-h-40 divide-y divide-line overflow-y-auto text-xs">
                        {importPreview.sampleRows.slice(0, 10).map((row) => (
                          <div
                            key={row.rowIndex}
                            className="flex items-center justify-between gap-2 py-2"
                          >
                            <span className="truncate font-medium text-fg">
                              {row.name || row.phoneE164 || row.email || `Row ${row.rowIndex}`}
                            </span>
                            <span className="truncate text-muted">
                              {row.phoneE164 || row.phone || row.email || "Missing contact info"}
                            </span>
                            <Badge
                              tone={
                                row.action === "new"
                                  ? "ok"
                                  : row.action === "phone_merge"
                                    ? "brand"
                                    : row.action === "email_review"
                                      ? "warn"
                                      : "bad"
                              }
                            >
                              {row.action === "new"
                                ? "New"
                                : row.action === "phone_merge"
                                  ? "Phone merge"
                                  : row.action === "email_review"
                                    ? "Email review"
                                    : "Invalid"}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </Dialog>
  );
}
