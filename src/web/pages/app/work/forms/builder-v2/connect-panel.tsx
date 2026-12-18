/**
 * Connect Workspace for Forms Studio v2/v3.
 * Clean 3-section underline layout with zero nested card boxes:
 * 1. 1-Click External Integrations (Google Sheets, Drive, Notion, Slack, Discord,
 *    Airtable, HubSpot, Linear, Webhook) + Auto-Map Fields + Test Delivery
 * 2. Post-Submit Actions (CRM Lead, Quote/Invoice, eSign, Portal, Table, Email) + Durable Webhooks + Stripe
 * 3. Tracking Pixels (GA, Meta, GTM), Custom Head Code, SEO, Abuse Report & Partial Reminders
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  isInputBlock,
  type ActionGraphNode,
  type ActionNodeType,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { handleTabKeys } from "@/web/lib/tab-keys";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, CopyButton, Skeleton, Switch } from "@/web/components/ui/misc";
import {
  IconCheck,
  IconCreditCard,
  IconGlobe,
  IconRefresh,
  IconSend,
  IconSparkle,
  IconTrash,
  IconWebhook,
  IconZap,
} from "@/web/components/ui/icon";

type ConnectSubTab = "integrations" | "actions" | "tracking";

export interface FormV2ServerSettings {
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

interface FormIntegrationItem {
  id: string;
  provider: string;
  connectedAccountId: string | null;
  config: Record<string, unknown> & {
    webhookUrl?: string;
    channel?: string;
    spreadsheetId?: string;
    sheetName?: string;
    databaseId?: string;
    baseId?: string;
    tableName?: string;
    teamId?: string;
    folderId?: string;
    fieldMap?: Record<string, string>;
  };
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

interface SuggestMappingResponse {
  provider: string | null;
  suggestions: Array<{
    blockId: string;
    blockLabel: string;
    suggestedTarget: string;
    columnHeader: string;
    providerField: string;
  }>;
  fieldMap: Record<string, string>;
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

const INTEGRATION_PROVIDERS: Array<{
  id: string;
  name: string;
  badge: string;
  badgeBg: string;
  badgeFg: string;
  summary: string;
  primaryField: { key: string; label: string; placeholder: string };
  secondaryField?: { key: string; label: string; placeholder: string };
}> = [
  {
    id: "google_sheets",
    name: "Google Sheets",
    badge: "GS",
    badgeBg: "#e6f4ea",
    badgeFg: "#137333",
    summary: "Append each response as a new spreadsheet row.",
    primaryField: { key: "spreadsheetId", label: "Spreadsheet ID", placeholder: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs" },
    secondaryField: { key: "sheetName", label: "Sheet tab name", placeholder: "Responses" },
  },
  {
    id: "google_drive",
    name: "Google Drive",
    badge: "GD",
    badgeBg: "#e8f0fe",
    badgeFg: "#1967d2",
    summary: "Save formatted submission files into a Drive folder.",
    primaryField: { key: "folderId", label: "Drive folder ID", placeholder: "1A2b3C4d5E..." },
  },
  {
    id: "notion",
    name: "Notion",
    badge: "N",
    badgeBg: "#f3f4f6",
    badgeFg: "#111827",
    summary: "Create a database page for every new submission.",
    primaryField: { key: "databaseId", label: "Notion database ID", placeholder: "a1b2c3d4..." },
  },
  {
    id: "slack",
    name: "Slack",
    badge: "#",
    badgeBg: "#f3e8ff",
    badgeFg: "#6b21a8",
    summary: "Post formatted submission alerts into a Slack channel.",
    primaryField: { key: "webhookUrl", label: "Incoming webhook URL", placeholder: "https://hooks.slack.com/services/..." },
    secondaryField: { key: "channel", label: "Channel (optional)", placeholder: "#leads" },
  },
  {
    id: "discord",
    name: "Discord",
    badge: "D",
    badgeBg: "#eef2ff",
    badgeFg: "#4338ca",
    summary: "Send rich embed notifications to a Discord channel.",
    primaryField: { key: "webhookUrl", label: "Discord webhook URL", placeholder: "https://discord.com/api/webhooks/..." },
  },
  {
    id: "airtable",
    name: "Airtable",
    badge: "AT",
    badgeBg: "#fef3c7",
    badgeFg: "#b45309",
    summary: "Create a structured record in an Airtable base.",
    primaryField: { key: "baseId", label: "Base ID", placeholder: "appXXXXXXXXXXXXXX" },
    secondaryField: { key: "tableName", label: "Table name", placeholder: "Submissions" },
  },
  {
    id: "hubspot",
    name: "HubSpot",
    badge: "HS",
    badgeBg: "#ffedd5",
    badgeFg: "#c2410c",
    summary: "Sync form leads directly into HubSpot CRM contacts.",
    primaryField: { key: "webhookUrl", label: "Webhook or endpoint URL", placeholder: "https://api.hubapi.com/..." },
  },
  {
    id: "linear",
    name: "Linear",
    badge: "LN",
    badgeBg: "#ede9fe",
    badgeFg: "#4c1d95",
    summary: "Create Linear issues from bug reports or requests.",
    primaryField: { key: "teamId", label: "Linear team ID", placeholder: "team_..." },
  },
  {
    id: "webhook",
    name: "Custom Webhook",
    badge: "{}",
    badgeBg: "#f1f5f9",
    badgeFg: "#334155",
    summary: "Forward mapped JSON fields to any HTTPS endpoint.",
    primaryField: { key: "webhookUrl", label: "Destination HTTPS URL", placeholder: "https://api.example.com/forms" },
  },
];

const ACTION_NODE_TYPES: Array<{ type: ActionNodeType; label: string; hint: string }> = [
  { type: "lead_upsert", label: "CRM Lead Intake", hint: "Create or update contact and lead record" },
  { type: "quote_invoice", label: "Quote / Invoice", hint: "Create quote or invoice from computed price" },
  { type: "esign_contract", label: "E-Sign Contract", hint: "Trigger document signature flow" },
  { type: "client_portal", label: "Client Portal", hint: "Provision respondent portal access" },
  { type: "table_sync", label: "Multies Table", hint: "Append structured row to workspace table" },
  { type: "booking_confirm", label: "Confirm Booking", hint: "Attach submission to a scheduled slot" },
  { type: "notify_owner", label: "Notify Owner", hint: "Email workspace admins on submission" },
  { type: "notify_respondent", label: "Notify Respondent", hint: "Send confirmation email with recall values" },
  { type: "webhook", label: "Trigger Webhook", hint: "Dispatch signed HTTP POST payload" },
];

const REMINDER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "Off" },
  { value: "15", label: "15 minutes after abandonment" },
  { value: "60", label: "1 hour after abandonment" },
  { value: "1440", label: "24 hours after abandonment" },
];

function strCfg(cfg: Record<string, unknown>, key: string): string {
  const v = cfg[key];
  return typeof v === "string" ? v : v !== undefined && v !== null ? String(v) : "";
}

function GuidedActionConfig({
  node,
  blocks,
  onPatchConfig,
}: {
  node: ActionGraphNode;
  blocks: FormBlockV2[];
  onPatchConfig: (patch: Record<string, unknown>) => void;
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
        onChange={(e) => onPatchConfig({ [configKey]: e.target.value || undefined,
          ...(node.type === "lead_upsert" && configKey === "nameField" ? { allowNameOnly: false } : {}) })}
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

  if (node.type === "notify_owner" || node.type === "notify_respondent") {
    return (
      <div className="grid gap-2.5 sm:grid-cols-2">
        {node.type === "notify_owner" ? (
          <label className="space-y-1">
            <span className="text-[11px] text-muted">Recipients (blank = admins)</span>
            <Input
              value={Array.isArray(cfg.to) ? cfg.to.join(", ") : strCfg(cfg, "to")}
              onChange={(e) => onPatchConfig({ to: e.target.value || undefined })}
              placeholder="ops@company.com"
              className="h-8 text-xs"
            />
          </label>
        ) : (
          blockSelect("Respondent email", "toFieldId", emailBlocks, "Auto-detect email")
        )}
        <label className="space-y-1">
          <span className="text-[11px] text-muted">Subject</span>
          <Input
            value={strCfg(cfg, "subject")}
            onChange={(e) => onPatchConfig({ subject: e.target.value || undefined })}
            placeholder="New submission from {{name|a respondent}}"
            className="h-8 text-xs"
          />
        </label>
        <label className="space-y-1 sm:col-span-2">
          <span className="text-[11px] text-muted">Message body (supports {"{{recall}}"})</span>
          <Textarea
            rows={2}
            value={strCfg(cfg, "body") || strCfg(cfg, "message")}
            onChange={(e) => onPatchConfig({ body: e.target.value || undefined })}
            placeholder="Leave blank for a clean summary of answers."
            className="text-xs"
          />
        </label>
        <div className="flex items-center justify-between sm:col-span-2">
          <span className="text-xs text-fg">Include signed PDF receipt link</span>
          <Switch
            checked={Boolean(cfg.includePdf)}
            onChange={(includePdf) => onPatchConfig({ includePdf })}
            label="Attach PDF copy"
          />
        </div>
      </div>
    );
  }

  if (node.type === "lead_upsert") {
    return (
      <div className="grid gap-2.5 sm:grid-cols-2">
        {blockSelect("Name block", "nameField", inputBlocks)}
        {blockSelect("Email block", "emailField", emailBlocks)}
        {blockSelect("Phone block", "phoneField", inputBlocks)}
        <label className="flex min-h-11 items-start gap-2 text-xs sm:col-span-2">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0"
            disabled={!inputBlocks.some(b => b.id === cfg.nameField && b.type === "text")}
            checked={cfg.allowNameOnly === true && inputBlocks.some(b => b.id === cfg.nameField && b.type === "text")}
            onChange={e => onPatchConfig({ allowNameOnly: e.target.checked })} />
          <span>Create contacts without a phone or email
            <span className="mt-1 block text-muted">Choose a short text question for Name. Each name-only response creates a separate contact and skips automatic outreach.</span>
          </span>
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-muted">Lead note / source</span>
          <Input
            value={strCfg(cfg, "notes")}
            onChange={(e) => onPatchConfig({ notes: e.target.value || undefined })}
            placeholder="Website enquiry"
            className="h-8 text-xs"
          />
        </label>
      </div>
    );
  }

  if (node.type === "quote_invoice") {
    return (
      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-[11px] text-muted">Document type</span>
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
          <span className="text-[11px] text-muted">Line description</span>
          <Input
            value={strCfg(cfg, "description")}
            onChange={(e) => onPatchConfig({ description: e.target.value || undefined })}
            placeholder="Project package"
            className="h-8 text-xs"
          />
        </label>
        {blockSelect("Client name", "nameField", inputBlocks)}
        {blockSelect("Client email", "emailField", emailBlocks)}
      </div>
    );
  }

  if (node.type === "esign_contract") {
    return (
      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-[11px] text-muted">eSign template ID</span>
          <Input
            value={strCfg(cfg, "esignTemplateId")}
            onChange={(e) => onPatchConfig({ esignTemplateId: e.target.value.trim() || undefined })}
            placeholder="tpl_..."
            className="h-8 font-mono text-xs"
          />
        </label>
        {blockSelect("Signer email", "emailField", emailBlocks)}
      </div>
    );
  }

  if (node.type === "client_portal") {
    return (
      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-[11px] text-muted">Portal name</span>
          <Input
            value={strCfg(cfg, "portalName")}
            onChange={(e) => onPatchConfig({ portalName: e.target.value || undefined })}
            placeholder="{{name|Client}} Portal"
            className="h-8 text-xs"
          />
        </label>
        {blockSelect("Client email", "emailField", emailBlocks)}
      </div>
    );
  }

  if (node.type === "table_sync") {
    return (
      <label className="block space-y-1">
        <span className="text-[11px] text-muted">Target Multies table document ID</span>
        <Input
          value={strCfg(cfg, "tableDocId")}
          onChange={(e) => onPatchConfig({ tableDocId: e.target.value.trim() || undefined })}
          placeholder="doc_..."
          className="h-8 font-mono text-xs"
        />
      </label>
    );
  }

  if (node.type === "booking_confirm") {
    return (
      <div className="grid gap-2.5 sm:grid-cols-2">
        {blockSelect("Scheduler block", "blockId", schedulerBlocks, "First scheduler block")}
        <label className="space-y-1">
          <span className="text-[11px] text-muted">Booking slug override</span>
          <Input
            value={strCfg(cfg, "bookingSlug")}
            onChange={(e) => onPatchConfig({ bookingSlug: e.target.value.trim() || undefined })}
            placeholder="intro-call-30m"
            className="h-8 font-mono text-xs"
          />
        </label>
      </div>
    );
  }

  return (
    <label className="block space-y-1">
      <span className="text-[11px] text-muted">Destination webhook URL</span>
      <Input
        value={strCfg(cfg, "url")}
        onChange={(e) => onPatchConfig({ url: e.target.value.trim() || undefined })}
        placeholder="https://api.example.com/webhooks/form"
        className="h-8 font-mono text-xs"
      />
    </label>
  );
}

export function ConnectPanel({
  formId,
  definition,
  initialSettings,
  onDefinitionChange,
}: {
  formId: string;
  definition: FormDefinitionV2;
  initialSettings: FormV2ServerSettings;
  onDefinitionChange: (next: FormDefinitionV2) => void;
}) {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<ConnectSubTab>("integrations");

  // External integrations state
  const [configuringProvider, setConfiguringProvider] = useState<string | null>(null);
  const [draftConfig, setDraftConfig] = useState<Record<string, string>>({});
  const [draftAccountId, setDraftAccountId] = useState("");
  const [draftFieldMap, setDraftFieldMap] = useState<Record<string, string>>({});
  const [savingIntegration, setSavingIntegration] = useState(false);
  const [suggestingFor, setSuggestingFor] = useState<string | null>(null);
  const [testingIntegrationId, setTestingIntegrationId] = useState<string | null>(null);

  // Webhooks state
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

  // Retention / Domain / WebMCP state
  const [retentionDays, setRetentionDays] = useState(
    initialSettings.retentionDays ? String(initialSettings.retentionDays) : "",
  );
  const [customDomain, setCustomDomain] = useState(initialSettings.customDomain ?? "");
  const [locale, setLocale] = useState(initialSettings.locale ?? "en");
  const [webmcpEnabled, setWebmcpEnabled] = useState(Boolean(initialSettings.webmcpEnabled));
  const [settingsSaving, setSettingsSaving] = useState(false);

  const integrationsQuery = useQuery({
    queryKey: ["forms-v2-integrations", formId],
    queryFn: () => api.get<{ items: FormIntegrationItem[] }>(`/forms/${encodeURIComponent(formId)}/v2/integrations`),
  });

  const eventsQuery = useQuery({
    queryKey: ["forms-v2-webhook-events", formId],
    enabled: subTab === "actions",
    queryFn: () =>
      api.get<{ events: WebhookEventRow[] }>(`/forms/${encodeURIComponent(formId)}/v2/webhook/events?limit=30`),
  });

  const blockLabelMap = useMemo(
    () => new Map(definition.blocks.map((b) => [b.id, b.label || b.id])),
    [definition.blocks],
  );

  const integrationsByProvider = useMemo(() => {
    const map = new Map<string, FormIntegrationItem>();
    for (const item of integrationsQuery.data?.items ?? []) {
      if (!map.has(item.provider)) map.set(item.provider, item);
    }
    return map;
  }, [integrationsQuery.data?.items]);

  const startConfigureProvider = (providerId: string) => {
    const existing = integrationsByProvider.get(providerId);
    setConfiguringProvider(providerId);
    setDraftAccountId(existing?.connectedAccountId ?? "");
    const flat: Record<string, string> = {};
    if (existing?.config) {
      for (const [k, v] of Object.entries(existing.config)) {
        if (typeof v === "string") flat[k] = v;
      }
    }
    setDraftConfig(flat);
    setDraftFieldMap(existing?.config?.fieldMap ?? {});
  };

  const handleAutoMapFields = async (providerId: string, existingIntegrationId?: string) => {
    setSuggestingFor(providerId);
    try {
      const res = await api.get<SuggestMappingResponse>(
        `/forms/${encodeURIComponent(formId)}/v2/integrations/suggest-mapping?provider=${encodeURIComponent(providerId)}`,
      );
      if (existingIntegrationId && configuringProvider !== providerId) {
        await api.patch(
          `/forms/${encodeURIComponent(formId)}/v2/integrations/${encodeURIComponent(existingIntegrationId)}`,
          { config: { fieldMap: res.fieldMap } },
        );
        void qc.invalidateQueries({ queryKey: ["forms-v2-integrations", formId] });
      } else {
        setDraftFieldMap(res.fieldMap);
      }
      toast.success(`Mapped ${Object.keys(res.fieldMap).length} fields automatically`);
    } catch (err) {
      showError(err as Error);
    } finally {
      setSuggestingFor(null);
    }
  };

  const handleSaveIntegration = async (providerId: string) => {
    const existing = integrationsByProvider.get(providerId);
    setSavingIntegration(true);
    try {
      const configPayload: Record<string, unknown> = {
        ...draftConfig,
        ...(Object.keys(draftFieldMap).length > 0 ? { fieldMap: draftFieldMap } : {}),
      };
      if (existing) {
        await api.patch(
          `/forms/${encodeURIComponent(formId)}/v2/integrations/${encodeURIComponent(existing.id)}`,
          {
            connectedAccountId: draftAccountId.trim() || null,
            config: configPayload,
          },
        );
        toast.success("Integration updated");
      } else {
        await api.post(`/forms/${encodeURIComponent(formId)}/v2/integrations`, {
          provider: providerId,
          connectedAccountId: draftAccountId.trim() || null,
          config: configPayload,
          enabled: true,
        });
        toast.success("Integration connected");
      }
      setConfiguringProvider(null);
      void qc.invalidateQueries({ queryKey: ["forms-v2-integrations", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setSavingIntegration(false);
    }
  };

  const handleToggleIntegration = async (item: FormIntegrationItem, enabled: boolean) => {
    try {
      await api.patch(
        `/forms/${encodeURIComponent(formId)}/v2/integrations/${encodeURIComponent(item.id)}`,
        { enabled },
      );
      void qc.invalidateQueries({ queryKey: ["forms-v2-integrations", formId] });
    } catch (err) {
      showError(err as Error);
    }
  };

  const handleTestIntegration = async (item: FormIntegrationItem) => {
    setTestingIntegrationId(item.id);
    try {
      const res = await api.post<{ ok: boolean; message: string }>(
        `/forms/${encodeURIComponent(formId)}/v2/integrations/${encodeURIComponent(item.id)}/test`,
        {},
      );
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
      void qc.invalidateQueries({ queryKey: ["forms-v2-integrations", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setTestingIntegrationId(null);
    }
  };

  const handleDeleteIntegration = async (item: FormIntegrationItem) => {
    try {
      await api.del(`/forms/${encodeURIComponent(formId)}/v2/integrations/${encodeURIComponent(item.id)}`);
      toast.success("Integration disconnected");
      void qc.invalidateQueries({ queryKey: ["forms-v2-integrations", formId] });
    } catch (err) {
      showError(err as Error);
    }
  };

  // Post-submit actions helpers
  const addActionNode = (type: ActionNodeType) => {
    onDefinitionChange({
      ...definition,
      actions: [
        ...(definition.actions ?? []),
        { id: `act_${Date.now().toString(36)}`, type, enabled: true, config: {} },
      ],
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

  // Webhook actions
  const saveWebhook = async (rotateSecret = false) => {
    const parsedHeaders: Record<string, string> = {};
    if (webhookHeadersText.trim()) {
      try {
        const raw = JSON.parse(webhookHeadersText) as unknown;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid");
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          parsedHeaders[k] = String(v ?? "");
        }
      } catch {
        showError(new Error("Custom headers must be a valid JSON object."));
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
      if (res.ok) toast.success(`Test webhook delivered (HTTP ${res.httpStatus ?? 200})`);
      else toast.error("Test webhook failed");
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

  const saveServerSettings = async () => {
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
      toast.success("Domain, retention, and WebMCP settings saved");
    } catch (err) {
      showError(err as Error);
    } finally {
      setSettingsSaving(false);
    }
  };

  const patchSettings = (patch: Partial<FormDefinitionV2["settings"]>) => {
    onDefinitionChange({
      ...definition,
      settings: { ...definition.settings, ...patch },
    });
  };

  const patchPixels = (patch: Partial<NonNullable<FormDefinitionV2["settings"]["analyticsPixels"]>>) => {
    patchSettings({
      analyticsPixels: {
        ...(definition.settings.analyticsPixels ?? {}),
        ...patch,
      },
    });
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6" data-testid="connect-panel">
      {/* Sub-navigation underline strip */}
      <div
        className="mb-6 flex flex-wrap items-center gap-6 border-b border-line"
        role="tablist" onKeyDown={handleTabKeys}
        data-tab-style="underline"
        aria-label="Connect sections"
      >
        {(
          [
            { id: "integrations", label: "External Integrations", count: integrationsQuery.data?.items.length ?? 0 },
            { id: "actions", label: "Post-Submit & Webhooks", count: (definition.actions ?? []).length },
            { id: "tracking", label: "Tracking, SEO & Reminders" },
          ] as Array<{ id: ConnectSubTab; label: string; count?: number }>
        ).map((t) => {
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setSubTab(t.id)}
              className={cn(
                "relative flex items-center gap-2 pb-3 text-sm font-medium transition-colors",
                active ? "text-fg" : "text-muted hover:text-fg",
              )}
              data-testid={`connect-subtab-${t.id}`}
            >
              <span>{t.label}</span>
              {typeof t.count === "number" && t.count > 0 && (
                <span className="rounded-full bg-fill px-1.5 py-0.5 text-[11px] tabular-nums text-muted">
                  {t.count}
                </span>
              )}
              {active && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-brand" />}
            </button>
          );
        })}
      </div>

      {/* SECTION 1: 1-CLICK EXTERNAL INTEGRATIONS */}
      {subTab === "integrations" && (
        <div className="space-y-6" data-testid="connect-integrations-section">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-fg">External Integrations</h2>
              <p className="mt-0.5 text-xs text-muted">
                Send new submissions directly to spreadsheets, docs, chat channels, issue trackers, or CRMs.
              </p>
            </div>
          </div>

          {integrationsQuery.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-xs divide-y divide-line">
              {INTEGRATION_PROVIDERS.map((provider) => {
                const connected = integrationsByProvider.get(provider.id);
                const isConfiguring = configuringProvider === provider.id;
                const mappedCount = Object.keys(connected?.config?.fieldMap ?? {}).length;

                return (
                  <div key={provider.id} className="px-5 py-4 transition-colors hover:bg-hover/30" data-testid={`integration-row-${provider.id}`}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-3.5">
                        <span
                          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-xs font-bold tracking-tight"
                          style={{ backgroundColor: provider.badgeBg, color: provider.badgeFg }}
                          aria-hidden="true"
                        >
                          {provider.badge}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-fg">{provider.name}</span>
                            {connected && (
                              <Badge tone={connected.enabled ? "ok" : "neutral"}>
                                {connected.enabled ? "Connected" : "Paused"}
                              </Badge>
                            )}
                            {mappedCount > 0 && (
                              <span className="text-[11px] text-muted">{mappedCount} fields mapped</span>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-muted">{provider.summary}</p>
                          {connected?.lastSyncedAt && (
                            <p className="mt-1 text-[11px] text-subtle">
                              Last synced {timeAgo(connected.lastSyncedAt)}
                            </p>
                          )}
                          {connected?.lastError && (
                            <p className="mt-1 text-[11px] text-bad">Last error: {connected.lastError}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {connected && (
                          <>
                            <Switch
                              checked={connected.enabled}
                              onChange={(en) => void handleToggleIntegration(connected, en)}
                              label={`Enable ${provider.name}`}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              loading={suggestingFor === provider.id}
                              onClick={() => void handleAutoMapFields(provider.id, connected.id)}
                              data-testid={`integration-automap-${provider.id}`}
                            >
                              <IconSparkle className="h-3.5 w-3.5" />
                              Auto-Map Fields
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              loading={testingIntegrationId === connected.id}
                              onClick={() => void handleTestIntegration(connected)}
                              data-testid={`integration-test-${provider.id}`}
                            >
                              <IconSend className="h-3.5 w-3.5" />
                              Test
                            </Button>
                          </>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            isConfiguring ? setConfiguringProvider(null) : startConfigureProvider(provider.id)
                          }
                          data-testid={`integration-configure-${provider.id}`}
                        >
                          {isConfiguring ? "Close" : connected ? "Configure" : "Connect"}
                        </Button>
                        {connected && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => void handleDeleteIntegration(connected)}
                            aria-label={`Disconnect ${provider.name}`}
                          >
                            <IconTrash className="h-3.5 w-3.5 text-subtle hover:text-bad" />
                          </Button>
                        )}
                      </div>
                    </div>

                    {/* Inline Configuration Drawer */}
                    {isConfiguring && (
                      <div className="mt-4 space-y-4 border-t border-line/70 pt-4">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field label={provider.primaryField.label}>
                            {(fp) => (
                              <Input
                                {...fp}
                                value={draftConfig[provider.primaryField.key] ?? ""}
                                onChange={(e) =>
                                  setDraftConfig((prev) => ({
                                    ...prev,
                                    [provider.primaryField.key]: e.target.value,
                                  }))
                                }
                                placeholder={provider.primaryField.placeholder}
                                className="h-8 font-mono text-xs"
                              />
                            )}
                          </Field>
                          {provider.secondaryField && (
                            <Field label={provider.secondaryField.label}>
                              {(fp) => (
                                <Input
                                  {...fp}
                                  value={draftConfig[provider.secondaryField!.key] ?? ""}
                                  onChange={(e) =>
                                    setDraftConfig((prev) => ({
                                      ...prev,
                                      [provider.secondaryField!.key]: e.target.value,
                                    }))
                                  }
                                  placeholder={provider.secondaryField!.placeholder}
                                  className="h-8 text-xs"
                                />
                              )}
                            </Field>
                          )}
                          {provider.id !== "webhook" && (
                            <Field
                              label="Connected account ID (optional)"
                              hint="Leave blank when using a direct webhook URL."
                            >
                              {(fp) => (
                                <Input
                                  {...fp}
                                  value={draftAccountId}
                                  onChange={(e) => setDraftAccountId(e.target.value)}
                                  placeholder="ca_..."
                                  className="h-8 font-mono text-xs"
                                />
                              )}
                            </Field>
                          )}
                        </div>

                        {/* Smart Field Mapping */}
                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-fg">Field mapping</span>
                            <Button
                              size="sm"
                              variant="ghost"
                              loading={suggestingFor === provider.id}
                              onClick={() => void handleAutoMapFields(provider.id)}
                            >
                              <IconSparkle className="h-3.5 w-3.5" />
                              Auto-Map Fields
                            </Button>
                          </div>
                          {Object.keys(draftFieldMap).length === 0 ? (
                            <p className="text-xs text-muted">
                              Click Auto-Map Fields to match your form questions to {provider.name} columns.
                            </p>
                          ) : (
                            <div className="grid gap-2 sm:grid-cols-2">
                              {Object.entries(draftFieldMap).map(([blockId, targetCol]) => (
                                <div key={blockId} className="flex items-center gap-2 text-xs">
                                  <span className="w-32 truncate text-muted" title={blockLabelMap.get(blockId) ?? blockId}>
                                    {blockLabelMap.get(blockId) ?? blockId}
                                  </span>
                                  <span className="text-subtle">→</span>
                                  <Input
                                    value={targetCol}
                                    onChange={(e) =>
                                      setDraftFieldMap((prev) => ({ ...prev, [blockId]: e.target.value }))
                                    }
                                    className="h-7 flex-1 font-mono text-[11px]"
                                  />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="primary"
                            loading={savingIntegration}
                            onClick={() => void handleSaveIntegration(provider.id)}
                            data-testid={`integration-save-${provider.id}`}
                          >
                            <IconCheck className="h-3.5 w-3.5" />
                            Save integration
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfiguringProvider(null)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: POST-SUBMIT ACTIONS, WEBHOOKS & STRIPE */}
      {subTab === "actions" && (
        <div className="space-y-5" data-testid="actions-integrations-panel">
          {/* Post-Submit Actions */}
          <section className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <IconZap className="h-4 w-4 text-brand-hover" />
                <div>
                  <h2 className="text-sm font-semibold text-fg">Post-submit actions</h2>
                  <p className="text-xs text-muted">
                    Only enabled actions run after submission. Set the form’s default task or contact destination from Response delivery in the Forms directory.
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
                <option value="">+ Add post-submit action...</option>
                {ACTION_NODE_TYPES.map((a) => (
                  <option key={a.type} value={a.type}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </div>

            {(definition.actions ?? []).length === 0 ? (
              <p className="border-y border-dashed border-line py-6 text-center text-xs text-muted">
                No post-submit actions yet. Pick an action above to connect CRM leads, quotes, contracts, or portals.
              </p>
            ) : (
              <div className="divide-y divide-line border-y border-line">
                {definition.actions.map((node) => {
                  const info = ACTION_NODE_TYPES.find((a) => a.type === node.type);
                  return (
                    <div key={node.id} className="space-y-3 py-4 text-xs">
                      <div className="flex items-center justify-between gap-2">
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
                      <GuidedActionConfig
                        node={node}
                        blocks={definition.blocks}
                        onPatchConfig={(patch) => patchActionConfig(node.id, patch)}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Durable Webhooks */}
          <section className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-xs">
            <div className="flex items-center gap-2">
              <IconWebhook className="h-4 w-4 text-brand-hover" />
              <div>
                <h2 className="text-sm font-semibold text-fg">Durable Webhooks</h2>
                <p className="text-xs text-muted">
                  HMAC-SHA256 signed POST requests with automatic retries and delivery replay.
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
                    placeholder='{"X-Source": "multies"}'
                    className="font-mono text-xs"
                  />
                )}
              </Field>
              <div className="flex items-center justify-between pt-4">
                <div>
                  <div className="text-xs font-medium text-fg">HMAC-SHA256 signing</div>
                  <div className="text-[11px] text-muted">Sends X-Multies-Signature header</div>
                </div>
                <Switch checked={webhookSigning} onChange={setWebhookSigning} label="Enable HMAC webhook signing" />
              </div>
            </div>

            {newWebhookSecret && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ok-soft px-3 py-2 text-xs text-ok">
                <div className="min-w-0">
                  <div className="font-semibold">Signing secret (shown once):</div>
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
                  <Button size="sm" variant="ghost" onClick={() => void saveWebhook(true)} disabled={webhookSaving}>
                    Rotate secret
                  </Button>
                </>
              )}
            </div>

            {testResult && (
              <div
                className={cn(
                  "rounded-lg px-3 py-2 text-xs",
                  testResult.ok ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad",
                )}
              >
                <span className="font-semibold">{testResult.ok ? "Test delivered" : "Test failed"}</span> (HTTP{" "}
                {testResult.httpStatus ?? "none"}, {testResult.durationMs}ms)
              </div>
            )}

            <div className="pt-2">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-semibold text-fg">Recent deliveries</span>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => void eventsQuery.refetch()}>
                  <IconRefresh className="h-3.5 w-3.5" />
                  Refresh
                </Button>
              </div>
              {eventsQuery.isPending ? (
                <Skeleton className="h-16" />
              ) : (eventsQuery.data?.events ?? []).length === 0 ? (
                <p className="text-xs text-muted">No webhook events dispatched yet.</p>
              ) : (
                <div className="max-h-56 overflow-auto border-y border-line">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-line text-muted">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Status</th>
                        <th className="py-2 pr-3 font-medium">Attempt</th>
                        <th className="py-2 pr-3 font-medium">HTTP</th>
                        <th className="py-2 pr-3 font-medium">Response</th>
                        <th className="py-2 text-right font-medium">Replay</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {(eventsQuery.data?.events ?? []).map((ev) => (
                        <tr key={ev.id}>
                          <td className="py-2 pr-3">
                            <Badge tone={ev.status === "delivered" ? "ok" : ev.status === "failed" ? "bad" : "warn"}>
                              {ev.status}
                            </Badge>
                          </td>
                          <td className="py-2 pr-3 tabular-nums">
                            {ev.attempt}/{ev.maxAttempts}
                          </td>
                          <td className="py-2 pr-3 tabular-nums">{ev.httpStatus ?? "-"}</td>
                          <td className="max-w-[220px] truncate py-2 pr-3 text-muted">{ev.responseSnippet ?? "-"}</td>
                          <td className="py-2 text-right">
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
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          {/* Stripe Connect */}
          <section className="space-y-3 rounded-2xl border border-line bg-surface p-6 shadow-xs">
            <div className="flex items-center gap-2">
              <IconCreditCard className="h-4 w-4 text-brand-hover" />
              <h2 className="text-sm font-semibold text-fg">Stripe Connect Payments</h2>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Connected Stripe account ID" hint="Leave blank to disable Stripe Checkout.">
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
              <div className="flex items-center justify-between pt-4">
                <div>
                  <div className="text-xs font-medium text-fg">Test mode</div>
                  <div className="text-[11px] text-muted">Simulate payments without charging cards</div>
                </div>
                <Switch checked={stripeTestMode} onChange={setStripeTestMode} label="Stripe test mode" />
              </div>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void saveStripe()} loading={stripeSaving}>
              Save Stripe settings
            </Button>
          </section>
        </div>
      )}

      {/* SECTION 3: TRACKING, SEO & PARTIAL REMINDERS */}
      {subTab === "tracking" && (
        <div className="space-y-8" data-testid="connect-tracking-section">
          {/* Analytics Pixels & Custom Head Code */}
          <section className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-xs">
            <div>
              <h2 className="text-sm font-semibold text-fg">Analytics & Tracking Pixels</h2>
              <p className="mt-0.5 text-xs text-muted">
                Track form views and conversions with Google Analytics, Meta Pixel, or Google Tag Manager.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Google Analytics ID">
                {(fp) => (
                  <Input
                    {...fp}
                    value={definition.settings.analyticsPixels?.gaId ?? ""}
                    onChange={(e) => patchPixels({ gaId: e.target.value.trim() || undefined })}
                    placeholder="G-XXXXXXXXXX"
                    className="font-mono text-xs"
                    data-testid="tracking-ga-id"
                  />
                )}
              </Field>
              <Field label="Meta Pixel ID">
                {(fp) => (
                  <Input
                    {...fp}
                    value={definition.settings.analyticsPixels?.metaPixelId ?? ""}
                    onChange={(e) => patchPixels({ metaPixelId: e.target.value.trim() || undefined })}
                    placeholder="123456789012345"
                    className="font-mono text-xs"
                    data-testid="tracking-meta-pixel-id"
                  />
                )}
              </Field>
              <Field label="Google Tag Manager ID">
                {(fp) => (
                  <Input
                    {...fp}
                    value={definition.settings.analyticsPixels?.gtmId ?? ""}
                    onChange={(e) => patchPixels({ gtmId: e.target.value.trim() || undefined })}
                    placeholder="GTM-XXXXXXX"
                    className="font-mono text-xs"
                    data-testid="tracking-gtm-id"
                  />
                )}
              </Field>
            </div>

            <Field
              label="Custom head code"
              hint="Injected safely on the public form page for verification meta tags or custom analytics scripts."
            >
              {(fp) => (
                <Textarea
                  {...fp}
                  rows={3}
                  value={definition.settings.customHeadCode ?? ""}
                  onChange={(e) => patchSettings({ customHeadCode: e.target.value || undefined })}
                  placeholder='<meta name="verification" content="..." />'
                  className="font-mono text-xs"
                  data-testid="tracking-custom-head-code"
                />
              )}
            </Field>
          </section>

          {/* SEO, Safety & Partial Completion Reminders */}
          <section className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-xs">
            <div>
              <h2 className="text-sm font-semibold text-fg">SEO, Safety & Abandoned-Form Reminders</h2>
              <p className="mt-0.5 text-xs text-muted">
                Control search engine visibility, abuse reporting, and automatic reminders for unfinished submissions.
              </p>
            </div>

            <div className="divide-y divide-line border-y border-line">
              <div className="flex items-center justify-between gap-4 py-3.5">
                <div>
                  <div className="text-xs font-medium text-fg">Allow search engine indexing</div>
                  <div className="text-[11px] text-muted">
                    When disabled, adds a noindex meta tag so search engines skip this form.
                  </div>
                </div>
                <Switch
                  checked={Boolean(definition.settings.allowSearchIndexing ?? definition.settings.allowIndexing)}
                  onChange={(val) => patchSettings({ allowSearchIndexing: val, allowIndexing: val })}
                  label="Allow search indexing"
                  testId="seo-allow-indexing-toggle"
                />
              </div>

              <div className="flex items-center justify-between gap-4 py-3.5">
                <div>
                  <div className="text-xs font-medium text-fg">Show Report Abuse link</div>
                  <div className="text-[11px] text-muted">
                    Lets respondents flag spam or phishing directly from the public form footer.
                  </div>
                </div>
                <Switch
                  checked={definition.settings.enableAbuseReport !== false}
                  onChange={(enableAbuseReport) => patchSettings({ enableAbuseReport })}
                  label="Enable abuse reporting"
                  testId="seo-enable-abuse-report-toggle"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
                <div>
                  <div className="text-xs font-medium text-fg">Abandoned-form partial reminder</div>
                  <div className="text-[11px] text-muted">
                    Email a resume link if a respondent leaves an email address without finishing.
                  </div>
                </div>
                <Select
                  aria-label="Partial completion reminder delay"
                  value={
                    definition.settings.partialReminderDelayMinutes
                      ? String(definition.settings.partialReminderDelayMinutes)
                      : ""
                  }
                  onChange={(e) =>
                    patchSettings({
                      partialReminderDelayMinutes: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="h-8 w-56 text-xs"
                  data-testid="partial-reminder-delay-select"
                >
                  {REMINDER_OPTIONS.map((opt) => (
                    <option key={opt.value || "off"} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          </section>

          {/* Retention, Custom Domain & WebMCP */}
          <section className="space-y-4 rounded-2xl border border-line bg-surface p-6 shadow-xs">
            <div className="flex items-center gap-2">
              <IconGlobe className="h-4 w-4 text-brand-hover" />
              <h2 className="text-sm font-semibold text-fg">Domain, Retention & WebMCP</h2>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Custom domain hostname">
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
              <Field label="Retention (days)" hint="Blank keeps forever.">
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
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-medium text-fg">Expose WebMCP schema</div>
                <div className="text-[11px] text-muted">Include machine-readable manifest on public route</div>
              </div>
              <Switch checked={webmcpEnabled} onChange={setWebmcpEnabled} label="Enable WebMCP" />
            </div>
            <Button size="sm" variant="secondary" onClick={() => void saveServerSettings()} loading={settingsSaving}>
              Save domain & retention
            </Button>
          </section>
        </div>
      )}
    </div>
  );
}
