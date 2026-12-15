/**
 * Forms Engine v2 Studio (/app/forms/:id/edit).
 * Borderless single-row header, debounced 1.5s autosave, persistent split-screen live
 * interactive preview (Desktop / Mobile / Reset), 1:1 full-canvas preview mode,
 * native V2 AI Copilot (/v2/ai-edit), Guided Actions & Test Webhook, Versions Drawer,
 * Multi-Format Import, and Share Modal.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  isInputBlock,
  validateDefinitionV2,
  type ActionGraphNode,
  type ActionNodeType,
  type FormBlockV2,
  type FormDefinitionV2,
  type ValidationIssue,
} from "@/shared/form-engine-v2";
import { ApiError, api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Card, CopyButton, Skeleton, Switch } from "@/web/components/ui/misc";
import { LoadError } from "@/web/components/load-error-t1g";
import {
  IconBack,
  IconBranch,
  IconChart,
  IconCheck,
  IconClose,
  IconCreditCard,
  IconDocs,
  IconEye,
  IconGlobe,
  IconHistory,
  IconMonitor,
  IconPalette,
  IconPlugZap,
  IconPlus,
  IconRefresh,
  IconSend,
  IconShare,
  IconSmartphone,
  IconSparkle,
  IconTrash,
  IconUndo,
  IconUpload,
  IconWarning,
  IconWebhook,
  IconZap,
} from "@/web/components/ui/icon";
import { ShareFormV2Modal } from "../share-v2-modal";
import { UnifiedFormRenderer, type FormTranslationsMap } from "../unified-renderer";
import { useFormCollab } from "./collab-yjs";
import { DocModeEditor } from "./doc-mode";
import { ImportFormV2Modal } from "./import-modal";
import { LogicDagSimulator } from "./logic-dag";
import { FormResultsV2Panel } from "./results-v2";
import { ThemeStudio } from "./theme-studio";

type StudioTab = "doc" | "theme" | "logic" | "actions" | "results";

interface FormV2Settings {
  retentionDays: number | null;
  customDomain: string | null;
  locale: string | null;
  translationsJson: string | null;
  webmcpEnabled: boolean;
  stripeAccountId: string | null;
  stripeTestMode: boolean;
  webhookUrl: string | null;
  webhookSigningEnabled: boolean;
}

interface FormV2Payload {
  formId: string;
  slug: string;
  name: string;
  definition: FormDefinitionV2;
  draftVersion: number;
  publishedVersion: number;
  estimatedSeconds: number;
  settings: FormV2Settings;
}

interface VersionSnapshot {
  id: string;
  version: number;
  status: string;
  createdById: string | null;
  createdAt: string;
}

interface WebhookEventRow {
  id: string;
  submissionId: string;
  url: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  httpStatus: number | null;
  durationMs: number | null;
  responseSnippet: string | null;
  nextRetryAt: string | null;
  createdAt: string;
}

interface TestWebhookResult {
  ok: boolean;
  eventId: string;
  status: "delivered" | "failed";
  httpStatus: number | null;
  durationMs: number;
  responseSnippet: string | null;
}

const EMPTY_DEF: FormDefinitionV2 = {
  schemaVersion: 2,
  title: "Untitled form",
  description: "",
  blocks: [],
  logic: [],
  outcomes: [],
  variables: {},
  theme: { ...DEFAULT_THEME_V2 },
  settings: { ...DEFAULT_SETTINGS_V2 },
  actions: [],
};

const ACTION_NODE_TYPES: Array<{ type: ActionNodeType; label: string; hint: string }> = [
  { type: "notify_owner", label: "Notify Owner", hint: "Email workspace admins on submission" },
  { type: "notify_respondent", label: "Notify Respondent", hint: "Send confirmation email with recall values" },
  { type: "lead_upsert", label: "Upsert CRM Lead", hint: "Create or update contact and lead record" },
  { type: "booking_confirm", label: "Confirm Booking", hint: "Attach submission to a scheduled slot" },
  { type: "quote_invoice", label: "Generate Quote / Invoice", hint: "Create quote or invoice from computed price" },
  { type: "esign_contract", label: "Send eSign Contract", hint: "Trigger document signature flow" },
  { type: "client_portal", label: "Provision Client Portal", hint: "Grant respondent portal access" },
  { type: "table_sync", label: "Sync to Table", hint: "Append structured row to workspace table" },
  { type: "webhook", label: "Trigger Webhook", hint: "Dispatch signed HTTP POST payload" },
];

const MAX_UNDO_HISTORY = 30;
const AUTOSAVE_DELAY_MS = 1500;

function parseTranslationsMapSafe(raw: string | null | undefined): FormTranslationsMap | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as FormTranslationsMap;
    }
  } catch {
    // Ignore malformed JSON.
  }
  return null;
}

function strCfg(cfg: Record<string, unknown>, key: string): string {
  const v = cfg[key];
  return typeof v === "string" ? v : v !== undefined && v !== null ? String(v) : "";
}

function GuidedActionNodeConfig({
  node,
  blocks,
  onPatchConfig,
  onReplaceConfig,
}: {
  node: ActionGraphNode;
  blocks: FormBlockV2[];
  onPatchConfig: (patch: Record<string, unknown>) => void;
  onReplaceConfig: (next: Record<string, unknown>) => void;
}) {
  const cfg = node.config ?? {};
  const inputBlocks = useMemo(() => blocks.filter((b) => isInputBlock(b.type) && b.type !== "hidden"), [blocks]);
  const emailBlocks = useMemo(() => inputBlocks.filter((b) => b.type === "email" || b.type === "text"), [inputBlocks]);
  const schedulerBlocks = useMemo(() => blocks.filter((b) => b.type === "scheduler"), [blocks]);

  const blockSelect = (label: string, configKey: string, list: FormBlockV2[], placeholder = "Auto-detect") => (
    <label className="space-y-1">
      <span className="text-[11px] font-medium text-muted">{label}</span>
      <Select
        value={strCfg(cfg, configKey)}
        onChange={(e) => onPatchConfig({ [configKey]: e.target.value || undefined })}
        className="h-8 text-xs"
      >
        <option value="">{placeholder}</option>
        {list.map((b) => (
          <option key={b.id} value={b.id}>
            {b.label || b.id}
          </option>
        ))}
      </Select>
    </label>
  );

  return (
    <div className="space-y-3">
      {(node.type === "notify_owner" || node.type === "notify_respondent") && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {node.type === "notify_owner" ? (
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-muted">Recipients (blank = workspace admins)</span>
              <Input
                value={Array.isArray(cfg.to) ? cfg.to.join(", ") : strCfg(cfg, "to")}
                onChange={(e) => onPatchConfig({ to: e.target.value || undefined })}
                placeholder="ops@company.com, sales@company.com"
                className="h-8 text-xs"
              />
            </label>
          ) : (
            blockSelect("Respondent email block", "toFieldId", emailBlocks, "Auto-detect email block")
          )}

          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Email subject</span>
            <Input
              value={strCfg(cfg, "subject")}
              onChange={(e) => onPatchConfig({ subject: e.target.value || undefined })}
              placeholder={
                node.type === "notify_owner"
                  ? "New submission from {{name|a respondent}}"
                  : "Thanks for your response, {{name|friend}}"
              }
              className="h-8 text-xs"
            />
          </label>

          <label className="space-y-1 sm:col-span-2">
            <span className="text-[11px] font-medium text-muted">
              Message body (supports {"{{field_ref}}"} recall tokens)
            </span>
            <Textarea
              rows={2}
              value={strCfg(cfg, "body") || strCfg(cfg, "message")}
              onChange={(e) => onPatchConfig({ body: e.target.value || undefined })}
              placeholder="Leave blank to include a clean summary of all answers."
              className="text-xs"
            />
          </label>

          <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2 sm:col-span-2">
            <div>
              <div className="text-xs font-medium text-fg">Attach PDF copy</div>
              <div className="text-[11px] text-muted">Include a signed download link to the formatted PDF receipt</div>
            </div>
            <Switch
              checked={Boolean(cfg.includePdf)}
              onChange={(includePdf) => onPatchConfig({ includePdf })}
              label="Attach PDF copy"
            />
          </div>
        </div>
      )}

      {node.type === "lead_upsert" && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {blockSelect("Name block", "nameField", inputBlocks)}
          {blockSelect("Email block", "emailField", emailBlocks)}
          {blockSelect("Phone block", "phoneField", inputBlocks)}
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Lead source / note</span>
            <Input
              value={strCfg(cfg, "notes")}
              onChange={(e) => onPatchConfig({ notes: e.target.value || undefined })}
              placeholder="Website enquiry ({{hidden.utm_source|direct}})"
              className="h-8 text-xs"
            />
          </label>
        </div>
      )}

      {node.type === "booking_confirm" && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          {blockSelect("Scheduler block", "blockId", schedulerBlocks, "First scheduler block")}
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Booking page slug (override)</span>
            <Input
              value={strCfg(cfg, "bookingSlug")}
              onChange={(e) => onPatchConfig({ bookingSlug: e.target.value.trim() || undefined })}
              placeholder="intro-call-30m"
              className="h-8 font-mono text-xs"
            />
          </label>
          {blockSelect("Guest name block", "nameField", inputBlocks)}
          {blockSelect("Guest email block", "emailField", emailBlocks)}
        </div>
      )}

      {node.type === "quote_invoice" && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Document type</span>
            <Select
              value={cfg.kind === "invoice" ? "invoice" : "quote"}
              onChange={(e) => onPatchConfig({ kind: e.target.value })}
              className="h-8 text-xs"
            >
              <option value="quote">Quote</option>
              <option value="invoice">Invoice</option>
            </Select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Line description</span>
            <Input
              value={strCfg(cfg, "description")}
              onChange={(e) => onPatchConfig({ description: e.target.value || undefined })}
              placeholder="Project package"
              className="h-8 text-xs"
            />
          </label>
          {blockSelect("Client name block", "nameField", inputBlocks)}
          {blockSelect("Client email block", "emailField", emailBlocks)}
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Fallback unit amount (cents)</span>
            <Input
              type="number"
              min={0}
              value={typeof cfg.unitCents === "number" ? cfg.unitCents : ""}
              onChange={(e) =>
                onPatchConfig({
                  unitCents: e.target.value === "" ? undefined : Math.max(0, Math.round(Number(e.target.value))),
                })
              }
              placeholder="Uses computed option price if blank"
              className="h-8 text-xs tabular-nums"
            />
          </label>
          <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2">
            <span className="text-xs font-medium text-fg">Auto-issue document</span>
            <Switch
              checked={Boolean(cfg.autoIssue)}
              onChange={(autoIssue) => onPatchConfig({ autoIssue })}
              label="Auto-issue quote or invoice"
            />
          </div>
        </div>
      )}

      {node.type === "esign_contract" && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">eSign template ID</span>
            <Input
              value={strCfg(cfg, "esignTemplateId")}
              onChange={(e) => onPatchConfig({ esignTemplateId: e.target.value.trim() || undefined })}
              placeholder="tpl_..."
              className="h-8 font-mono text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Or contract template ID</span>
            <Input
              value={strCfg(cfg, "contractTemplateId")}
              onChange={(e) => onPatchConfig({ contractTemplateId: e.target.value.trim() || undefined })}
              placeholder="contract_tpl_..."
              className="h-8 font-mono text-xs"
            />
          </label>
          {blockSelect("Signer name block", "nameField", inputBlocks)}
          {blockSelect("Signer email block", "emailField", emailBlocks)}
          <label className="space-y-1 sm:col-span-2">
            <span className="text-[11px] font-medium text-muted">Email subject</span>
            <Input
              value={strCfg(cfg, "subject")}
              onChange={(e) => onPatchConfig({ subject: e.target.value || undefined })}
              placeholder="Please sign your agreement"
              className="h-8 text-xs"
            />
          </label>
        </div>
      )}

      {node.type === "client_portal" && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Portal name</span>
            <Input
              value={strCfg(cfg, "portalName")}
              onChange={(e) => onPatchConfig({ portalName: e.target.value || undefined })}
              placeholder="{{name|Client}} Workspace"
              className="h-8 text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Welcome message</span>
            <Input
              value={strCfg(cfg, "welcome")}
              onChange={(e) => onPatchConfig({ welcome: e.target.value || undefined })}
              placeholder="Welcome! Track project progress here."
              className="h-8 text-xs"
            />
          </label>
          {blockSelect("Client name block", "nameField", inputBlocks)}
          {blockSelect("Client email block", "emailField", emailBlocks)}
        </div>
      )}

      {node.type === "table_sync" && (
        <div className="space-y-1">
          <label className="space-y-1">
            <span className="text-[11px] font-medium text-muted">Target table document ID</span>
            <Input
              value={strCfg(cfg, "tableDocId")}
              onChange={(e) => onPatchConfig({ tableDocId: e.target.value.trim() || undefined })}
              placeholder="doc_..."
              className="h-8 font-mono text-xs"
            />
          </label>
          <p className="text-[11px] text-subtle">
            Columns matching block labels or recall keys are automatically mapped on each submission.
          </p>
        </div>
      )}

      {node.type === "webhook" && (
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-muted">Destination webhook URL</span>
          <Input
            value={strCfg(cfg, "url")}
            onChange={(e) => onPatchConfig({ url: e.target.value.trim() || undefined })}
            placeholder="https://api.example.com/webhooks/form"
            className="h-8 font-mono text-xs"
          />
        </label>
      )}

      {/* Optional collapsible Advanced JSON fallback */}
      <details className="rounded-lg border border-line/70 bg-surface/60 px-2.5 py-1.5">
        <summary className="cursor-pointer text-[11px] font-medium text-subtle hover:text-fg">
          Advanced JSON
        </summary>
        <div className="mt-2">
          <Textarea
            rows={3}
            defaultValue={JSON.stringify(cfg, null, 2)}
            key={JSON.stringify(cfg)}
            onBlur={(e) => {
              try {
                const parsed = JSON.parse(e.target.value || "{}") as Record<string, unknown>;
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                  onReplaceConfig(parsed);
                }
              } catch {
                showError(new Error("Advanced config must be a valid JSON object."));
              }
            }}
            className="font-mono text-[11px]"
          />
        </div>
      </details>
    </div>
  );
}

function ActionsIntegrationsPanel({
  formId,
  definition,
  initialSettings,
  onDefinitionChange,
}: {
  formId: string;
  definition: FormDefinitionV2;
  initialSettings: FormV2Settings;
  onDefinitionChange: (next: FormDefinitionV2) => void;
}) {
  const qc = useQueryClient();

  // Webhook state
  const [webhookUrl, setWebhookUrl] = useState(initialSettings.webhookUrl ?? "");
  const [webhookSigning, setWebhookSigning] = useState(initialSettings.webhookSigningEnabled !== false);
  const [webhookHeadersText, setWebhookHeadersText] = useState("{}");
  const [newWebhookSecret, setNewWebhookSecret] = useState<string | null>(null);
  const [webhookSaving, setWebhookSaving] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [testResult, setTestResult] = useState<TestWebhookResult | null>(null);
  const [replayingId, setReplayingId] = useState<string | null>(null);

  // Stripe Connect state
  const [stripeAccountId, setStripeAccountId] = useState(initialSettings.stripeAccountId ?? "");
  const [stripeTestMode, setStripeTestMode] = useState(Boolean(initialSettings.stripeTestMode));
  const [stripeSaving, setStripeSaving] = useState(false);

  // Retention & Custom Domain state
  const [retentionDays, setRetentionDays] = useState(
    initialSettings.retentionDays ? String(initialSettings.retentionDays) : "",
  );
  const [customDomain, setCustomDomain] = useState(initialSettings.customDomain ?? "");
  const [locale, setLocale] = useState(initialSettings.locale ?? "en");
  const [webmcpEnabled, setWebmcpEnabled] = useState(Boolean(initialSettings.webmcpEnabled));
  const [settingsSaving, setSettingsSaving] = useState(false);

  const eventsQuery = useQuery({
    queryKey: ["forms-v2-webhook-events", formId],
    queryFn: () =>
      api.get<{ events: WebhookEventRow[] }>(`/forms/${encodeURIComponent(formId)}/v2/webhook/events?limit=30`),
  });

  const conditionSources = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [
      { value: "var:score", label: "Variable: score" },
      { value: "var:price_cents", label: "Variable: price_cents" },
    ];
    for (const b of definition.blocks) {
      if (b.type === "hidden") {
        const key = b.hiddenKey || b.ref || b.id;
        opts.push({ value: `hidden:${key}`, label: `Hidden: ${key}` });
      } else if (isInputBlock(b.type)) {
        opts.push({ value: b.id, label: b.label || b.id });
      }
    }
    return opts;
  }, [definition.blocks]);

  const addActionNode = (type: ActionNodeType) => {
    const node: ActionGraphNode = {
      id: `act_${Date.now().toString(36)}`,
      type,
      enabled: true,
      config: {},
    };
    onDefinitionChange({
      ...definition,
      actions: [...(definition.actions ?? []), node],
    });
  };

  const updateActionNode = (id: string, patch: Partial<ActionGraphNode>) => {
    onDefinitionChange({
      ...definition,
      actions: (definition.actions ?? []).map((n) => (n.id === id ? { ...n, ...patch } : n)),
    });
  };

  const patchActionConfig = (id: string, patch: Record<string, unknown>) => {
    onDefinitionChange({
      ...definition,
      actions: (definition.actions ?? []).map((n) => {
        if (n.id !== id) return n;
        const nextCfg: Record<string, unknown> = { ...(n.config ?? {}) };
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) delete nextCfg[k];
          else nextCfg[k] = v;
        }
        return { ...n, config: nextCfg };
      }),
    });
  };

  const removeActionNode = (id: string) => {
    onDefinitionChange({
      ...definition,
      actions: (definition.actions ?? []).filter((n) => n.id !== id),
    });
  };

  const saveWebhook = async (rotateSecret = false) => {
    const parsedHeaders: Record<string, string> = {};
    if (webhookHeadersText.trim()) {
      try {
        const raw = JSON.parse(webhookHeadersText) as unknown;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error("Headers must be a JSON object.");
        }
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          parsedHeaders[k] = String(v ?? "");
        }
      } catch {
        showError(new Error("Custom headers must be valid JSON key/value strings."));
        return;
      }
    }

    setWebhookSaving(true);
    try {
      const res = await api.put<{ url: string | null; signingEnabled: boolean; secret?: string }>(
        `/forms/${encodeURIComponent(formId)}/v2/webhook`,
        {
          url: webhookUrl.trim() || null,
          signingEnabled: webhookSigning,
          headers: parsedHeaders,
          rotateSecret,
        },
      );
      if (res.secret) setNewWebhookSecret(res.secret);
      toast.success(rotateSecret ? "Webhook secret rotated" : "Webhook settings saved");
      void qc.invalidateQueries({ queryKey: ["forms-v2-webhook-events", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setWebhookSaving(false);
    }
  };

  const sendTestWebhook = async () => {
    setTestingWebhook(true);
    setTestResult(null);
    try {
      const res = await api.post<TestWebhookResult>(`/forms/${encodeURIComponent(formId)}/v2/webhook/test`, {});
      setTestResult(res);
      if (res.ok) {
        toast.success(`Test webhook delivered (HTTP ${res.httpStatus ?? 200})`);
      } else {
        toast.error(`Test webhook failed (${res.httpStatus ? `HTTP ${res.httpStatus}` : "network error"})`);
      }
      void qc.invalidateQueries({ queryKey: ["forms-v2-webhook-events", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setTestingWebhook(false);
    }
  };

  const replayEvent = async (eventId: string) => {
    setReplayingId(eventId);
    try {
      await api.post(`/forms/${encodeURIComponent(formId)}/v2/webhook/events/${encodeURIComponent(eventId)}/replay`);
      toast.success("Webhook event queued for replay");
      void qc.invalidateQueries({ queryKey: ["forms-v2-webhook-events", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setReplayingId(null);
    }
  };

  const saveStripe = async () => {
    setStripeSaving(true);
    try {
      await api.put(`/forms/${encodeURIComponent(formId)}/v2/stripe`, {
        stripeAccountId: stripeAccountId.trim() || null,
        testMode: stripeTestMode,
      });
      toast.success("Stripe Connect settings saved");
    } catch (err) {
      showError(err as Error);
    } finally {
      setStripeSaving(false);
    }
  };

  const saveDomainAndRetention = async () => {
    setSettingsSaving(true);
    try {
      const parsedDays =
        retentionDays.trim() === "" ? null : Math.max(1, Math.min(3650, Math.trunc(Number(retentionDays))));
      await api.put(`/forms/${encodeURIComponent(formId)}/v2/settings`, {
        retentionDays: parsedDays,
        customDomain: customDomain.trim() || null,
        locale: locale.trim() || "en",
        webmcpEnabled,
      });
      toast.success("Retention and domain settings saved");
    } catch (err) {
      showError(err as Error);
    } finally {
      setSettingsSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6" data-testid="actions-integrations-panel">
      {/* 1. Guided Action Graph */}
      <Card className="p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconZap className="h-4 w-4 text-brand-hover" />
            <div>
              <h3 className="text-sm font-semibold">Post-submit actions</h3>
              <p className="text-xs text-muted">
                Run emails, CRM leads, bookings, quotes, contracts, or webhooks automatically on submit.
              </p>
            </div>
          </div>
          <Select
            aria-label="Add action node"
            value=""
            onChange={(e) => {
              if (e.target.value) addActionNode(e.target.value as ActionNodeType);
            }}
            className="h-8 w-56 text-xs"
            data-testid="add-action-node-select"
          >
            <option value="">+ Add action...</option>
            {ACTION_NODE_TYPES.map((a) => (
              <option key={a.type} value={a.type}>
                {a.label}
              </option>
            ))}
          </Select>
        </div>

        {(definition.actions ?? []).length === 0 ? (
          <p className="rounded-xl border border-dashed border-line py-6 text-center text-xs text-muted">
            No post-submit actions configured yet. Choose an action above to connect emails, CRM, invoices, or webhooks.
          </p>
        ) : (
          <div className="space-y-3">
            {definition.actions.map((node) => {
              const info = ACTION_NODE_TYPES.find((a) => a.type === node.type);
              return (
                <div key={node.id} className="space-y-3 rounded-xl border border-line bg-elevated/35 p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 pb-2.5">
                    <div className="flex items-center gap-2.5">
                      <Switch
                        checked={node.enabled}
                        onChange={(enabled) => updateActionNode(node.id, { enabled })}
                        label={`Toggle ${info?.label ?? node.type}`}
                      />
                      <div>
                        <div className="font-semibold text-fg">{info?.label ?? node.type}</div>
                        <div className="text-[11px] text-muted">{info?.hint}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeActionNode(node.id)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-bad"
                      aria-label="Remove action node"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Guided per-type fields */}
                  <GuidedActionNodeConfig
                    node={node}
                    blocks={definition.blocks}
                    onPatchConfig={(patch) => patchActionConfig(node.id, patch)}
                    onReplaceConfig={(config) => updateActionNode(node.id, { config })}
                  />

                  {/* Optional run condition */}
                  <div className="border-t border-line/60 pt-2.5">
                    <div className="mb-1 text-[11px] font-medium text-muted">
                      Optional run condition (leave blank to run on every submission)
                    </div>
                    <div className="grid gap-1.5 sm:grid-cols-[1fr_1fr]">
                      <Select
                        aria-label="Action condition source"
                        value={node.when?.source ?? ""}
                        onChange={(e) =>
                          updateActionNode(node.id, {
                            when: e.target.value
                              ? { source: e.target.value, op: node.when?.op ?? "equals", value: node.when?.value ?? "" }
                              : undefined,
                          })
                        }
                        className="h-7 text-xs"
                      >
                        <option value="">Always run</option>
                        {conditionSources.map((s) => (
                          <option key={s.value} value={s.value}>
                            When {s.label} equals...
                          </option>
                        ))}
                      </Select>
                      {node.when && (
                        <Input
                          aria-label="Action condition expected value"
                          value={String(node.when.value ?? "")}
                          onChange={(e) =>
                            updateActionNode(node.id, {
                              when: { ...node.when!, value: e.target.value },
                            })
                          }
                          placeholder="Expected answer or score..."
                          className="h-7 text-xs"
                        />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* 2. Durable 5-Step Webhooks, Test Ping & Replay */}
      <Card className="space-y-4 p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <IconWebhook className="h-4 w-4 text-brand-hover" />
          <div>
            <h3 className="text-sm font-semibold">Durable Webhooks (5-step retry ladder)</h3>
            <p className="text-xs text-muted">
              HMAC-SHA256 signed POST requests with automatic retries at 5m, 30m, 1h, 6h, and 1d.
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Webhook endpoint URL" className="sm:col-span-2">
            {(fp) => (
              <Input
                {...fp}
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://api.example.com/hooks/multies-form"
                className="font-mono text-xs"
              />
            )}
          </Field>

          <Field label="Custom headers (JSON)">
            {(fp) => (
              <Input
                {...fp}
                value={webhookHeadersText}
                onChange={(e) => setWebhookHeadersText(e.target.value)}
                placeholder='{"X-Custom-Source": "multies"}'
                className="font-mono text-xs"
              />
            )}
          </Field>

          <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2">
            <div>
              <div className="text-xs font-medium text-fg">HMAC-SHA256 signing</div>
              <div className="text-[11px] text-muted">Sends X-Multies-Signature header</div>
            </div>
            <Switch checked={webhookSigning} onChange={setWebhookSigning} label="Enable HMAC webhook signing" />
          </div>
        </div>

        {newWebhookSecret && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ok/30 bg-ok-soft px-3 py-2 text-xs text-ok">
            <div className="min-w-0">
              <div className="font-semibold">Signing secret (copy now, shown once):</div>
              <code className="break-all font-mono text-[11px]">{newWebhookSecret}</code>
            </div>
            <CopyButton value={newWebhookSecret} label="Copy secret" />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void saveWebhook(false)} loading={webhookSaving}>
            Save webhook
          </Button>
          {webhookUrl.trim() && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void sendTestWebhook()}
                loading={testingWebhook}
                data-testid="send-test-webhook-btn"
              >
                <IconSend className="h-3.5 w-3.5" />
                Send Test Webhook
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void saveWebhook(true)} disabled={webhookSaving}>
                Rotate secret
              </Button>
            </>
          )}
        </div>

        {testResult && (
          <div
            className={cn(
              "rounded-lg border px-3 py-2 text-xs",
              testResult.ok
                ? "border-ok/30 bg-ok-soft/60 text-ok"
                : "border-bad/30 bg-bad-soft/60 text-bad",
            )}
          >
            <span className="font-semibold">
              {testResult.ok ? "Test delivered" : "Test failed"}
            </span>{" "}
            (HTTP {testResult.httpStatus ?? "none"}, {testResult.durationMs}ms)
            {testResult.responseSnippet ? `: ${testResult.responseSnippet.slice(0, 140)}` : ""}
          </div>
        )}

        {/* Delivery & Replay Log */}
        <div className="border-t border-line pt-3">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold text-fg">Recent webhook deliveries</span>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => void eventsQuery.refetch()}
            >
              <IconRefresh className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>
          {eventsQuery.isPending ? (
            <Skeleton className="h-20" />
          ) : (eventsQuery.data?.events ?? []).length === 0 ? (
            <p className="text-xs text-muted">No webhook events dispatched for this form yet.</p>
          ) : (
            <div className="max-h-56 overflow-auto rounded-lg border border-line">
              <table className="w-full text-left text-xs">
                <thead className="bg-fill/60 text-muted">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Status</th>
                    <th className="px-3 py-1.5 font-medium">Attempt</th>
                    <th className="px-3 py-1.5 font-medium">HTTP</th>
                    <th className="px-3 py-1.5 font-medium">Response</th>
                    <th className="px-3 py-1.5 text-right font-medium">Replay</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {(eventsQuery.data?.events ?? []).map((ev) => {
                    const tone =
                      ev.status === "delivered" ? "ok" : ev.status === "failed" ? "bad" : "warn";
                    return (
                      <tr key={ev.id}>
                        <td className="px-3 py-2">
                          <Badge tone={tone}>{ev.status}</Badge>
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {ev.attempt}/{ev.maxAttempts}
                        </td>
                        <td className="px-3 py-2 tabular-nums">{ev.httpStatus ?? "-"}</td>
                        <td className="max-w-[240px] truncate px-3 py-2 text-muted" title={ev.responseSnippet ?? ""}>
                          {ev.responseSnippet ?? "-"}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            loading={replayingId === ev.id}
                            onClick={() => void replayEvent(ev.id)}
                          >
                            Replay
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      {/* 3. Stripe Connect & 4. Retention & Custom Domain */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-4">
          <div className="flex items-center gap-2">
            <IconCreditCard className="h-4 w-4 text-brand-hover" />
            <h3 className="text-sm font-semibold">Stripe Connect payments</h3>
          </div>
          <Field
            label="Connected Stripe account ID"
            hint="Leave blank to disable Stripe Checkout for payment blocks."
          >
            {(fp) => (
              <Input
                {...fp}
                value={stripeAccountId}
                onChange={(e) => setStripeAccountId(e.target.value)}
                placeholder="acct_1234567890"
                className="font-mono text-xs"
              />
            )}
          </Field>
          <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2">
            <div>
              <div className="text-xs font-medium text-fg">Test mode</div>
              <div className="text-[11px] text-muted">Simulate card payments without charging live cards</div>
            </div>
            <Switch checked={stripeTestMode} onChange={setStripeTestMode} label="Stripe test mode" />
          </div>
          <Button size="sm" onClick={() => void saveStripe()} loading={stripeSaving}>
            Save Stripe settings
          </Button>
        </Card>

        <Card className="space-y-3 p-4">
          <div className="flex items-center gap-2">
            <IconGlobe className="h-4 w-4 text-brand-hover" />
            <h3 className="text-sm font-semibold">Retention & custom domain</h3>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Retention period (days)" hint="Blank keeps responses forever.">
              {(fp) => (
                <Input
                  {...fp}
                  type="number"
                  min={1}
                  max={3650}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(e.target.value)}
                  placeholder="90"
                  className="text-xs tabular-nums"
                />
              )}
            </Field>
            <Field label="Default locale">
              {(fp) => (
                <Input
                  {...fp}
                  value={locale}
                  onChange={(e) => setLocale(e.target.value)}
                  placeholder="en"
                  className="font-mono text-xs"
                />
              )}
            </Field>
          </div>
          <Field label="Custom domain hostname" hint="Point a CNAME record to Multies to host this form on your domain.">
            {(fp) => (
              <Input
                {...fp}
                value={customDomain}
                onChange={(e) => setCustomDomain(e.target.value)}
                placeholder="forms.example.com"
                className="font-mono text-xs"
              />
            )}
          </Field>
          <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2">
            <div>
              <div className="text-xs font-medium text-fg">Expose WebMCP schema</div>
              <div className="text-[11px] text-muted">Include machine-readable tool manifest on public endpoint</div>
            </div>
            <Switch checked={webmcpEnabled} onChange={setWebmcpEnabled} label="Enable WebMCP on public route" />
          </div>
          <Button size="sm" onClick={() => void saveDomainAndRetention()} loading={settingsSaving}>
            Save retention & domain
          </Button>
        </Card>
      </div>
    </div>
  );
}

export function FormStudioV2Page() {
  const { id: formId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const qc = useQueryClient();

  const formQuery = useQuery({
    queryKey: ["form-v2", formId],
    enabled: Boolean(formId),
    queryFn: () => api.get<FormV2Payload>(`/forms/${encodeURIComponent(formId)}/v2`),
  });

  const [definition, setDefinition] = useState<FormDefinitionV2>(EMPTY_DEF);
  const [hydratedId, setHydratedId] = useState<string | null>(null);
  const [draftVersion, setDraftVersion] = useState(1);
  const [publishedVersion, setPublishedVersion] = useState(0);
  const [dirty, setDirty] = useState(false);

  const initialTabParam = searchParams.get("tab");
  const [tab, setTab] = useState<StudioTab>(() =>
    initialTabParam === "theme" ||
    initialTabParam === "logic" ||
    initialTabParam === "actions" ||
    initialTabParam === "results"
      ? initialTabParam
      : "doc",
  );
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [fullPreviewOpen, setFullPreviewOpen] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<"desktop" | "mobile">("desktop");
  const [previewResetKey, setPreviewResetKey] = useState(0);

  const [undoStack, setUndoStack] = useState<FormDefinitionV2[]>([]);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiOpen, setAiOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);

  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [publishIssues, setPublishIssues] = useState<ValidationIssue[]>([]);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [reviewBanner, setReviewBanner] = useState<string | null>(null);

  const savingRef = useRef(false);
  const definitionRef = useRef(definition);
  const draftVersionRef = useRef(draftVersion);
  definitionRef.current = definition;
  draftVersionRef.current = draftVersion;

  useEffect(() => {
    const data = formQuery.data;
    if (!data || hydratedId === data.formId) return;
    setDefinition(data.definition);
    setDraftVersion(data.draftVersion);
    setPublishedVersion(data.publishedVersion);
    setHydratedId(data.formId);
    setDirty(false);
    setUndoStack([]);
    setPublishIssues([]);
    setConflictMsg(null);
  }, [formQuery.data, hydratedId]);

  const handleRemoteChange = useCallback((remoteDef: FormDefinitionV2) => {
    setDefinition(remoteDef);
    setDirty(true);
  }, []);

  const collab = useFormCollab(hydratedId ? formId : "", definition, handleRemoteChange);

  const commitDefinition = useCallback(
    (next: FormDefinitionV2, opts: { recordUndo?: boolean } = { recordUndo: true }) => {
      if (opts.recordUndo !== false) {
        setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), definitionRef.current]);
      }
      setDefinition(next);
      setDirty(true);
      setPublishIssues([]);
      collab.broadcastDefinition(next);
    },
    [collab],
  );

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setDefinition(previous);
    setDirty(true);
    collab.broadcastDefinition(previous);
    toast.success("Reverted last change");
  };

  const versionsQuery = useQuery({
    queryKey: ["form-v2-versions", formId],
    enabled: Boolean(formId) && versionsOpen,
    queryFn: () => api.get<{ versions: VersionSnapshot[] }>(`/forms/${encodeURIComponent(formId)}/v2/versions`),
  });

  const saveDraft = useCallback(
    async (opts: { silent?: boolean } = {}): Promise<boolean> => {
      if (!formId || savingRef.current) return false;
      savingRef.current = true;
      setSaving(true);
      setConflictMsg(null);
      try {
        const snapshotToSave = definitionRef.current;
        const saved = await api.put<{ draftVersion: number; definition: FormDefinitionV2; issues: ValidationIssue[] }>(
          `/forms/${encodeURIComponent(formId)}/v2/draft`,
          {
            definition: snapshotToSave,
            expectedDraftVersion: draftVersionRef.current,
          },
        );
        setDraftVersion(saved.draftVersion);
        draftVersionRef.current = saved.draftVersion;
        // Only clear dirty if no newer edits arrived during flight
        if (definitionRef.current === snapshotToSave) {
          setDirty(false);
        }
        setPublishIssues(saved.issues ?? []);
        if (!opts.silent) {
          toast.success(`Draft v${saved.draftVersion} saved`);
        }
        void qc.invalidateQueries({ queryKey: ["form-v2-versions", formId] });
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setConflictMsg(
            err.message || "Another session saved a newer draft version. Reload to fetch the latest draft.",
          );
        } else if (!opts.silent) {
          showError(err as Error);
        }
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [formId, qc],
  );

  // Debounced 1.5s autosave when dirty
  useEffect(() => {
    if (!dirty || !hydratedId || saving || publishing || conflictMsg) return;
    const timer = window.setTimeout(() => {
      void saveDraft({ silent: true });
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, definition, hydratedId, saving, publishing, conflictMsg, saveDraft]);

  // Warn before closing tab with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const handlePublish = async () => {
    if (!formId) return;
    const localIssues = validateDefinitionV2(definition, { forPublish: true });
    if (localIssues.length > 0) {
      setPublishIssues(localIssues);
      toast.error("Fix validation errors before publishing.");
      return;
    }

    setPublishing(true);
    setPublishIssues([]);
    try {
      if (dirty) {
        const ok = await saveDraft({ silent: true });
        if (!ok) return;
      }
      const res = await api.post<{ publishedVersion: number; versionId: string }>(
        `/forms/${encodeURIComponent(formId)}/v2/publish`,
      );
      setPublishedVersion(res.publishedVersion);
      setReviewBanner(null);
      toast.success(`Published version v${res.publishedVersion}`);
      void qc.invalidateQueries({ queryKey: ["form-v2-versions", formId] });
    } catch (err) {
      if (err instanceof ApiError && err.details && typeof err.details === "object" && "issues" in err.details) {
        const serverIssues = (err.details as { issues?: ValidationIssue[] }).issues;
        if (Array.isArray(serverIssues)) {
          setPublishIssues(serverIssues);
        }
      }
      showError(err as Error);
    } finally {
      setPublishing(false);
    }
  };

  const handleRestoreVersion = async (ver: number) => {
    if (!formId) return;
    setRestoringVersion(ver);
    try {
      const res = await api.post<{ draftVersion: number; restoredFrom: number }>(
        `/forms/${encodeURIComponent(formId)}/v2/versions/${ver}/restore`,
      );
      const fresh = await api.get<FormV2Payload>(`/forms/${encodeURIComponent(formId)}/v2`);
      setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), definition]);
      setDefinition(fresh.definition);
      setDraftVersion(res.draftVersion);
      setPublishedVersion(fresh.publishedVersion);
      setDirty(false);
      collab.broadcastDefinition(fresh.definition);
      toast.success(`Restored v${ver} into draft v${res.draftVersion}`);
      void qc.invalidateQueries({ queryKey: ["form-v2-versions", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setRestoringVersion(null);
    }
  };

  const handleAiIterativeDraft = async (mode: "append" | "replace") => {
    const prompt = aiPrompt.trim();
    if (prompt.length < 4 || !formId) return;
    setAiBusy(true);
    try {
      const res = await api.post<{
        definition: FormDefinitionV2;
        addedBlocks: FormBlockV2[];
        source: "ai" | "deterministic";
        summary: string;
      }>(`/forms/${encodeURIComponent(formId)}/v2/ai-edit`, {
        prompt,
        mode,
        definition,
      });

      commitDefinition(res.definition);
      setAiPrompt("");
      toast.success(res.summary || (mode === "replace" ? "Replaced draft with AI blocks" : "Appended AI blocks"));
    } catch (err) {
      showError(err as Error);
    } finally {
      setAiBusy(false);
    }
  };

  const reloadFromServer = async () => {
    setHydratedId(null);
    setConflictMsg(null);
    await formQuery.refetch();
  };

  const modeTabs = useMemo<Array<{ id: StudioTab; label: string; icon: typeof IconDocs }>>(
    () => [
      { id: "doc", label: "Doc", icon: IconDocs },
      { id: "theme", label: "Cinema Theme", icon: IconPalette },
      { id: "logic", label: "Logic DAG", icon: IconBranch },
      { id: "actions", label: "Actions", icon: IconPlugZap },
      { id: "results", label: "Results", icon: IconChart },
    ],
    [],
  );

  if (formQuery.isError) {
    return (
      <div className="p-6">
        <LoadError onRetry={() => formQuery.refetch()} />
      </div>
    );
  }

  if (formQuery.isPending || !formQuery.data) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-14" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  const meta = formQuery.data;
  const translationsMap = parseTranslationsMapSafe(meta.settings.translationsJson);
  const showSplitPreview = (tab === "doc" || tab === "theme") && !fullPreviewOpen;

  const statusText = saving
    ? "Saving..."
    : dirty
      ? publishedVersion > 0
        ? "Unpublished changes"
        : `Draft v${draftVersion} · Unsaved`
      : publishedVersion > 0
        ? draftVersion > publishedVersion
          ? `Saved · Unpublished changes`
          : `Saved · Live v${publishedVersion}`
        : `Saved · Draft v${draftVersion}`;

  // 1:1 Full-Canvas In-Place Preview Mode
  if (fullPreviewOpen) {
    return (
      <div className="flex min-h-full flex-col" data-testid="form-studio-full-preview">
        <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/95 px-4 py-2.5 backdrop-blur">
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setFullPreviewOpen(false)}>
              <IconBack className="h-3.5 w-3.5" />
              Back to editor
            </Button>
            <span className="text-xs text-subtle">|</span>
            <span className="truncate text-xs font-medium text-fg">{definition.title || meta.name}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-line bg-fill/50 p-0.5">
              <button
                type="button"
                onClick={() => setPreviewDevice("desktop")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  previewDevice === "desktop" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                )}
              >
                <IconMonitor className="h-3.5 w-3.5" /> Desktop
              </button>
              <button
                type="button"
                onClick={() => setPreviewDevice("mobile")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  previewDevice === "mobile" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                )}
              >
                <IconSmartphone className="h-3.5 w-3.5" /> Mobile
              </button>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setPreviewResetKey((k) => k + 1)}
              title="Reset preview answers"
            >
              <IconRefresh className="h-3.5 w-3.5" />
              Reset
            </Button>
          </div>
        </header>

        <div className="flex flex-1 justify-center bg-bg/60 p-4 sm:p-6">
          <div
            className={cn(
              "w-full overflow-hidden rounded-2xl border border-line bg-surface shadow-lg transition-all",
              previewDevice === "mobile" ? "max-w-[390px]" : "max-w-5xl",
            )}
          >
            <UnifiedFormRenderer
              key={`full-${previewResetKey}`}
              slug={meta.slug}
              definition={definition}
              translations={translationsMap}
              locale={meta.settings.locale ?? undefined}
              previewMode
              shieldEnabled={false}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col gap-5 pb-10" data-testid="form-studio-v2">
      {/* Clean Single-Row Borderless Studio Header */}
      <header className="sticky top-0 z-20 -mx-1 border-b border-line/80 bg-surface/95 px-3 py-2.5 backdrop-blur">
        <div className="flex flex-wrap items-center gap-2">
          {/* Left: Back + Editable Title + Quiet Status Pill */}
          <div className="flex min-w-0 items-center gap-2">
            <Link
              to="/app/forms"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
              aria-label="Back to forms"
            >
              <IconBack className="h-4 w-4" />
            </Link>

            <input
              type="text"
              value={definition.title}
              onChange={(e) => commitDefinition({ ...definition, title: e.target.value }, { recordUndo: false })}
              aria-label="Studio form title"
              className="min-w-[110px] max-w-[200px] rounded-md border border-transparent bg-transparent px-1.5 py-1 text-[14.5px] font-semibold text-fg hover:border-line focus:border-brand focus:bg-surface focus:outline-none"
            />

            <span
              className={cn(
                "hidden shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium sm:inline-flex",
                dirty
                  ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  : "bg-fill/80 text-muted",
              )}
              data-testid="version-pill"
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  saving ? "animate-pulse bg-brand" : dirty ? "bg-amber-500" : publishedVersion > 0 ? "bg-ok" : "bg-subtle",
                )}
              />
              <span>{statusText}</span>
            </span>

            {collab.status === "connected" && (
              <Badge tone="ok" dot data-testid="collab-peer-indicator">
                Live · {collab.peerCount} {collab.peerCount === 1 ? "editor" : "editors"}
              </Badge>
            )}
          </div>

          {/* Center: Segmented Mode Tabs */}
          <nav
            role="tablist"
            aria-label="Form studio modes"
            className="order-3 flex w-full items-center gap-0.5 overflow-x-auto rounded-xl bg-fill/65 p-1 lg:order-none lg:mx-auto lg:w-auto"
          >
            {modeTabs.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t.id)}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-all",
                    active
                      ? "bg-surface text-fg shadow-xs"
                      : "text-muted hover:text-fg",
                  )}
                  data-testid={`studio-tab-${t.id}`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Utility Cluster + ONE Filled Primary CTA (Publish) */}
          <div className="ml-auto flex flex-wrap items-center gap-1 lg:ml-0">
            <Button
              size="sm"
              variant="ghost"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              title={`Undo last change (${undoStack.length})`}
              className="px-2 text-xs"
              data-testid="studio-undo-btn"
            >
              <IconUndo className="h-3.5 w-3.5" />
              <span className="hidden 2xl:inline">Undo</span>
            </Button>

            <Button
              size="sm"
              variant={aiOpen ? "secondary" : "ghost"}
              onClick={() => setAiOpen((v) => !v)}
              className="px-2 text-xs"
              data-testid="studio-ai-toggle"
            >
              <IconSparkle className="h-3.5 w-3.5" />
              <span>AI</span>
            </Button>

            <Button
              size="sm"
              variant={versionsOpen ? "secondary" : "ghost"}
              onClick={() => setVersionsOpen((v) => !v)}
              className="px-2 text-xs"
              data-testid="studio-versions-btn"
            >
              <IconHistory className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Versions</span>
            </Button>

            <Button
              size="sm"
              variant="ghost"
              onClick={() => setImportOpen(true)}
              className="px-2 text-xs"
              data-testid="studio-import-btn"
            >
              <IconUpload className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Import</span>
            </Button>

            <Button
              size="sm"
              variant="ghost"
              onClick={() => setFullPreviewOpen(true)}
              className="px-2 text-xs"
              data-testid="studio-preview-btn"
            >
              <IconEye className="h-3.5 w-3.5" />
              <span>Preview</span>
            </Button>

            <Button
              size="sm"
              variant="ghost"
              onClick={() => setShareOpen(true)}
              className="px-2 text-xs"
              data-testid="studio-share-btn"
            >
              <IconShare className="h-3.5 w-3.5" />
              <span>Share</span>
            </Button>

            <Button
              size="sm"
              variant="ghost"
              loading={saving}
              onClick={() => void saveDraft()}
              className="px-2 text-xs"
              data-testid="studio-save-draft-btn"
            >
              Save Draft
            </Button>

            <Button
              size="sm"
              variant="primary"
              loading={publishing}
              onClick={() => void handlePublish()}
              data-testid="studio-publish-btn"
            >
              <IconCheck className="h-3.5 w-3.5" />
              Publish
            </Button>
          </div>
        </div>

        {/* Native V2 AI Copilot Bar */}
        {aiOpen && (
          <div
            className="mt-2.5 flex flex-wrap items-end gap-2 rounded-xl border border-brand/25 bg-brand-soft/25 p-3"
            data-testid="ai-draft-bar"
          >
            <div className="min-w-[240px] flex-1">
              <label htmlFor="studio-ai-prompt" className="mb-1 block text-xs font-medium text-fg">
                AI Form Copilot (edits any V2 block; previous state saved to Undo)
              </label>
              <Textarea
                id="studio-ai-prompt"
                rows={2}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="e.g. Add a 5-step client onboarding flow with NPS, budget, file upload, and consent checkbox."
                className="text-xs"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                loading={aiBusy}
                disabled={aiPrompt.trim().length < 4}
                onClick={() => void handleAiIterativeDraft("append")}
              >
                <IconPlus className="h-3.5 w-3.5" />
                Append blocks
              </Button>
              <Button
                size="sm"
                variant="primary"
                loading={aiBusy}
                disabled={aiPrompt.trim().length < 4}
                onClick={() => void handleAiIterativeDraft("replace")}
              >
                <IconSparkle className="h-3.5 w-3.5" />
                Replace draft
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* Banners: Import Review Notice, Optimistic Conflict, Publish Validation Errors */}
      {reviewBanner && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn/30 bg-warn-soft px-4 py-2.5 text-xs text-warn"
        >
          <div className="flex items-center gap-2">
            <IconWarning className="h-4 w-4 shrink-0" />
            <span>{reviewBanner}</span>
          </div>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setReviewBanner(null)}>
            Dismiss
          </Button>
        </div>
      )}

      {conflictMsg && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bad/30 bg-bad-soft px-4 py-2.5 text-xs text-bad"
          data-testid="draft-conflict-banner"
        >
          <span>{conflictMsg}</span>
          <Button size="sm" variant="secondary" onClick={() => void reloadFromServer()}>
            <IconRefresh className="h-3.5 w-3.5" />
            Reload latest draft
          </Button>
        </div>
      )}

      {publishIssues.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-bad/30 bg-bad-soft px-4 py-3 text-xs text-bad"
          data-testid="publish-validation-errors"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <IconWarning className="h-4 w-4" />
            <span>
              Cannot publish until {publishIssues.length}{" "}
              {publishIssues.length === 1 ? "issue is" : "issues are"} resolved:
            </span>
          </div>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
            {publishIssues.map((iss, i) => (
              <li key={`${iss.code}_${i}`}>
                {iss.message}
                {iss.blockId ? ` (block: ${iss.blockId})` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Main Content + Persistent Split-Screen Live Preview / Versions Drawer */}
      <div
        className={cn(
          "grid gap-6",
          versionsOpen
            ? "lg:grid-cols-[minmax(0,1fr)_320px]"
            : showSplitPreview && "xl:grid-cols-[minmax(0,1fr)_380px] 2xl:grid-cols-[minmax(0,1fr)_440px]",
        )}
      >
        <main className="min-w-0">
          {tab === "doc" && (
            <DocModeEditor definition={definition} onChange={(next) => commitDefinition(next)} />
          )}
          {tab === "theme" && (
            <ThemeStudio
              theme={definition.theme}
              settings={definition.settings}
              onThemeChange={(theme) => commitDefinition({ ...definition, theme })}
              onSettingsChange={(settings) => commitDefinition({ ...definition, settings })}
              formId={formId}
              slug={meta.slug}
              definition={definition}
              initialTranslationsJson={meta.settings.translationsJson}
              hideStandalonePreview
            />
          )}
          {tab === "logic" && (
            <LogicDagSimulator definition={definition} onChange={(next) => commitDefinition(next)} />
          )}
          {tab === "actions" && (
            <ActionsIntegrationsPanel
              formId={formId}
              definition={definition}
              initialSettings={meta.settings}
              onDefinitionChange={(next) => commitDefinition(next)}
            />
          )}
          {tab === "results" && <FormResultsV2Panel formId={formId} definition={definition} />}
        </main>

        {/* Sticky Split-Screen Live Interactive Preview on Doc & Theme Tabs */}
        {showSplitPreview && !versionsOpen && (
          <aside
            className="hidden xl:block xl:sticky xl:top-20 xl:self-start"
            aria-label="Live interactive form preview"
            data-testid="studio-live-preview"
          >
            <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
              <div className="flex items-center justify-between gap-2 border-b border-line bg-elevated/60 px-3.5 py-2 text-xs">
                <span className="font-semibold text-fg">Live preview</span>
                <div className="flex items-center gap-1">
                  <div className="inline-flex rounded-md border border-line bg-surface p-0.5">
                    <button
                      type="button"
                      onClick={() => setPreviewDevice("desktop")}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                        previewDevice === "desktop" ? "bg-fill text-fg" : "text-muted hover:text-fg",
                      )}
                      aria-label="Desktop preview"
                    >
                      <IconMonitor className="h-3 w-3" /> Desktop
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewDevice("mobile")}
                      className={cn(
                        "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                        previewDevice === "mobile" ? "bg-fill text-fg" : "text-muted hover:text-fg",
                      )}
                      aria-label="Mobile preview"
                    >
                      <IconSmartphone className="h-3 w-3" /> Mobile
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewResetKey((k) => k + 1)}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted hover:bg-hover hover:text-fg"
                    title="Reset preview answers"
                  >
                    <IconRefresh className="h-3 w-3" />
                    Reset
                  </button>
                </div>
              </div>
              <div className="max-h-[calc(100vh-140px)] overflow-y-auto bg-bg/50 p-3">
                <div
                  className={cn(
                    "mx-auto overflow-hidden rounded-xl border border-line/70 bg-surface shadow-xs transition-all",
                    previewDevice === "mobile" ? "max-w-[390px]" : "w-full",
                  )}
                >
                  <UnifiedFormRenderer
                    key={`split-${previewResetKey}`}
                    slug={meta.slug}
                    definition={definition}
                    translations={translationsMap}
                    locale={meta.settings.locale ?? undefined}
                    previewMode
                    shieldEnabled={false}
                  />
                </div>
              </div>
            </div>
          </aside>
        )}

        {/* Versions Drawer */}
        {versionsOpen && (
          <aside
            className="rounded-2xl border border-line bg-surface p-4 lg:sticky lg:top-20 lg:self-start"
            aria-label="Form version history"
            data-testid="versions-drawer"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <IconHistory className="h-4 w-4 text-brand-hover" />
                <h2 className="text-sm font-semibold">Versions</h2>
              </div>
              <button
                type="button"
                onClick={() => setVersionsOpen(false)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg"
                aria-label="Close versions"
              >
                <IconClose className="h-3.5 w-3.5" />
              </button>
            </div>

            {versionsQuery.isPending ? (
              <div className="space-y-2">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            ) : (versionsQuery.data?.versions ?? []).length === 0 ? (
              <p className="text-xs text-muted">No saved version snapshots yet. Save a draft to create v2.</p>
            ) : (
              <ul className="max-h-[60vh] space-y-2 overflow-y-auto">
                {(versionsQuery.data?.versions ?? []).map((v) => (
                  <li
                    key={v.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-line p-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-fg">v{v.version}</span>
                        <Badge tone={v.status === "published" ? "ok" : "neutral"}>{v.status}</Badge>
                      </div>
                      <div className="mt-0.5 text-[11px] text-subtle">{timeAgo(v.createdAt)}</div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      loading={restoringVersion === v.version}
                      onClick={() => void handleRestoreVersion(v.version)}
                      data-testid={`restore-version-${v.version}`}
                    >
                      Restore
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </div>

      {/* Multi-Format Import Modal */}
      <ImportFormV2Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(importedDef, importMeta) => {
          commitDefinition(importedDef);
          if (importMeta.reviewNotice) {
            setReviewBanner(importMeta.reviewNotice);
          }
          if (importMeta.warnings.length > 0) {
            toast(`Imported with ${importMeta.warnings.length} warning(s). Review draft before publishing.`);
          } else {
            toast.success("Imported form loaded into studio draft");
          }
        }}
      />

      {/* Share Modal */}
      <ShareFormV2Modal
        formId={formId}
        slug={meta.slug}
        name={definition.title || meta.name}
        ogTitle={definition.settings.ogTitle}
        ogDescription={definition.settings.ogDescription || definition.description}
        ogImageUrl={definition.settings.ogImageUrl || definition.theme.coverImageUrl}
        open={shareOpen}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}

export default FormStudioV2Page;
