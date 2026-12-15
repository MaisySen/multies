import { useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { randomUuid } from "@/shared/random";
import { api } from "@/web/lib/api";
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
  };
}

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

  // Email-to-Lead parser state
  const [showEmailParser, setShowEmailParser] = useState(false);
  const [emailFrom, setEmailFrom] = useState("notifications@realestate.com.au");
  const [emailSubject, setEmailSubject] = useState("New inquiry: 42 Harbour St");
  const [emailBody, setEmailBody] = useState(
    "Name: Hannah Reid\nPhone: 0419 555 284\nEmail: hannah.reid@example.com.au\nMessage: Hi, can you send the brochure and inspection times for Saturday?",
  );

  // CSV / vCard importer state
  const [showImporter, setShowImporter] = useState(false);
  const [importFormat, setImportFormat] = useState<"csv" | "vcard">("csv");
  const [importCountryCode, setImportCountryCode] = useState("61");
  const [importContent, setImportContent] = useState("");
  const [importPreview, setImportPreview] = useState<ImportPreviewResponse | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const emailParseMutation = useMutation({
    mutationFn: () =>
      api.post<EmailParseResponse>("/crm/leads/adapters/email-parse", {
        from: emailFrom.trim() || undefined,
        subject: emailSubject.trim(),
        text: emailBody,
        defaultCountryCode: "61",
        ingest: true,
      }),
    onSuccess: (res) => {
      toast.success("Forwarded email parsed and ingested as a lead.");
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["crm-dedupe-review"] });
      const id = res.lead?.canonicalContactId || res.lead?.contactId;
      if (id) {
        onLeadCreated?.(id);
        onClose();
      }
    },
    onError: (err) => showError(err as Error),
  });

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
      name: "Meta (Facebook & Instagram) Lead Ads",
      desc: "Instant capture from Facebook and Instagram lead generation forms.",
      url: `${origin}/api/webhooks/leads/meta/${orgId}`,
    },
    {
      id: "google",
      name: "Google Ads Lead Forms",
      desc: "Route Google Search, Display, and YouTube lead form extensions straight to your inbox.",
      url: `${origin}/api/webhooks/leads/google/${orgId}`,
    },
    {
      id: "linkedin",
      name: "LinkedIn Lead Gen Forms",
      desc: "Capture B2B LinkedIn Sponsored Content and Message Ad leads with full form answers.",
      url: `${origin}/api/webhooks/leads/linkedin/${orgId}`,
    },
    {
      id: "tiktok",
      name: "TikTok Lead Gen",
      desc: "Capture TikTok Instant Form submissions with automatic phone normalization.",
      url: `${origin}/api/webhooks/leads/tiktok/${orgId}`,
    },
    {
      id: "hook",
      name: "Smart Webhook (Zapier / Make / Website / WordPress / ClickFunnels / Typeform / Tally)",
      desc: "Universal JSON webhook that auto-detects name, phone, email, and message fields.",
      url: `${origin}/api/webhooks/leads/hook/${orgId}/default`,
    },
  ];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Lead Sources and Integrations"
      description="Connect ad forms, webhooks, forwarded emails, or bulk contact files to receive instant alerts."
      className="max-w-2xl"
      footer={
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="max-h-[72vh] space-y-3 overflow-y-auto pr-1" data-testid="lead-sources-modal">
        {/* Hero Send Test Lead Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/30 bg-brand-soft/25 p-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <IconZap className="h-4 w-4 text-brand-hover" />
              <h3 className="text-sm font-semibold text-fg">Test instant lead capture</h3>
            </div>
            <p className="mt-0.5 text-xs text-muted">
              Send a realistic sample lead to see it appear immediately in your inbox ready for 2-tap outreach.
            </p>
          </div>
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

        {/* Multies Forms */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <IconGlobe className="h-4 w-4 text-brand-hover" />
              <h3 className="text-sm font-semibold text-fg">Multies Forms</h3>
              <Badge tone="ok" dot>
                Connected
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted">
              Every submission on your native workspace forms creates or merges a lead automatically.
            </p>
          </div>
          <Link
            to="/app/forms"
            onClick={onClose}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-fill/40 px-3 text-xs font-medium text-fg hover:bg-hover"
          >
            <IconExternalLink className="h-3.5 w-3.5" />
            Manage Forms
          </Link>
        </div>

        {/* Webhook Integration Cards */}
        {webhooks.map((hook) => (
          <div
            key={hook.id}
            className="space-y-2 rounded-xl border border-line bg-surface p-3.5"
            data-testid={`lead-source-card-${hook.id}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <IconWebhook className="h-4 w-4 shrink-0 text-muted" />
                  <h3 className="text-sm font-semibold text-fg">{hook.name}</h3>
                </div>
                <p className="mt-0.5 text-xs text-muted">{hook.desc}</p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-fill/45 px-2.5 py-1.5">
              <code className="truncate font-mono text-[11.5px] text-fg">{hook.url}</code>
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
                  toastText={`Developer / agency setup request copied for ${hook.name}`}
                />
              </div>
            </div>
          </div>
        ))}

        {/* Email-to-Lead AI Parser */}
        <div className="rounded-xl border border-line bg-surface p-3.5" data-testid="lead-source-email-parser">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <IconMail className="h-4 w-4 text-muted" />
                <h3 className="text-sm font-semibold text-fg">Email-to-Lead AI Parser</h3>
                <Badge tone="ok" dot>
                  Connected
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-muted">
                Extract contact name, phone, email, and enquiry details from portal lead alert emails.
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setShowEmailParser((v) => !v)}
            >
              <IconPlugZap className="h-3.5 w-3.5" />
              {showEmailParser ? "Hide parser" : "Parse email"}
            </Button>
          </div>

          {showEmailParser && (
            <div className="mt-3 space-y-2.5 border-t border-line pt-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Field label="From address">
                  {(props) => (
                    <Input
                      {...props}
                      value={emailFrom}
                      onChange={(e) => setEmailFrom(e.target.value)}
                      placeholder="alerts@portal.com"
                    />
                  )}
                </Field>
                <Field label="Subject">
                  {(props) => (
                    <Input
                      {...props}
                      value={emailSubject}
                      onChange={(e) => setEmailSubject(e.target.value)}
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
                    onChange={(e) => setEmailBody(e.target.value)}
                    placeholder="Paste lead notification email text..."
                  />
                )}
              </Field>
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!emailBody.trim()}
                  loading={emailParseMutation.isPending}
                  onClick={() => emailParseMutation.mutate()}
                  data-testid="email-parse-ingest-btn"
                >
                  <IconCheck className="h-3.5 w-3.5" />
                  Parse and capture lead
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Phone-First CSV / vCard Importer */}
        <div className="rounded-xl border border-line bg-surface p-3.5" data-testid="lead-source-importer">
          <div className="flex flex-wrap items-center justify-between gap-2">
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
            <div className="mt-3 space-y-3 border-t border-line pt-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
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
                    Commit import ({importPreview.newCount + importPreview.phoneMergeCount + importPreview.emailReviewCount})
                  </Button>
                )}
              </div>

              {importPreview && (
                <div className="space-y-2 rounded-lg border border-line bg-fill/35 p-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge tone="ok">{importPreview.newCount} New</Badge>
                    <Badge tone="brand">{importPreview.phoneMergeCount} Phone Merge</Badge>
                    <Badge tone="warn">{importPreview.emailReviewCount} Email Review</Badge>
                    {importPreview.invalidCount > 0 && (
                      <Badge tone="bad">{importPreview.invalidCount} Invalid</Badge>
                    )}
                  </div>
                  {importPreview.sampleRows.length > 0 && (
                    <div className="max-h-36 overflow-y-auto divide-y divide-line text-xs">
                      {importPreview.sampleRows.slice(0, 10).map((row) => (
                        <div key={row.rowIndex} className="flex items-center justify-between gap-2 py-1.5">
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
      </div>
    </Dialog>
  );
}
