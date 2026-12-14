/**
 * Forms Engine v2 3-Mode Multiplayer Studio (/app/forms/:id/edit).
 * Combines Doc Mode, Cinema Theme Studio, Logic DAG & Simulator, Actions & Integrations
 * (Action Graph, 5-step durable webhooks + replay, Stripe Connect + Test Mode, Retention & Custom Domain),
 * Results & Telemetry Analytics, Versions Drawer, Multi-Format Import, Share Modal,
 * BYO-AI Iterative Draft with Undo Stack, Optimistic Save Draft, and Validated Publish.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  legacyFieldsToDefinitionV2,
  validateDefinitionV2,
  type ActionGraphNode,
  type ActionNodeType,
  type FormDefinitionV2,
  type ValidationIssue,
} from "@/shared/form-engine-v2";
import type { FormField } from "@/shared/form-logic";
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
  IconCreditCard,
  IconDocs,
  IconGlobe,
  IconHistory,
  IconPalette,
  IconPlugZap,
  IconPlus,
  IconRefresh,
  IconShare,
  IconSparkle,
  IconTrash,
  IconUndo,
  IconUpload,
  IconWarning,
  IconWebhook,
  IconWifiOff,
  IconZap,
} from "@/web/components/ui/icon";
import { ShareFormV2Modal } from "../share-v2-modal";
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
  { type: "lead_upsert", label: "Upsert CRM Lead", hint: "Create or update contact and lead record" },
  { type: "booking_confirm", label: "Confirm Booking", hint: "Attach submission to a scheduled slot" },
  { type: "quote_invoice", label: "Generate Quote / Invoice", hint: "Create invoice from computed price" },
  { type: "esign_contract", label: "Send eSign Contract", hint: "Trigger document signature flow" },
  { type: "client_portal", label: "Provision Client Portal", hint: "Grant respondent portal access" },
  { type: "table_sync", label: "Sync to Table", hint: "Append structured row to workspace table" },
  { type: "notify_owner", label: "Notify Owner", hint: "Email workspace admins on submission" },
  { type: "notify_respondent", label: "Notify Respondent", hint: "Send confirmation email with recall values" },
  { type: "webhook", label: "Trigger Webhook", hint: "Dispatch signed HTTP POST payload" },
];

const MAX_UNDO_HISTORY = 30;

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
    queryFn: () => api.get<{ events: WebhookEventRow[] }>(`/forms/${encodeURIComponent(formId)}/v2/webhook/events?limit=30`),
  });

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
      const parsedDays = retentionDays.trim() === "" ? null : Math.max(1, Math.min(3650, Math.trunc(Number(retentionDays))));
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
    <div className="space-y-6" data-testid="actions-integrations-panel">
      {/* 1. Action Graph Node Editor */}
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <IconZap className="h-4 w-4 text-brand-hover" />
            <div>
              <h3 className="text-sm font-semibold">Action Graph</h3>
              <p className="text-xs text-muted">
                Automated workspace actions executed when a respondent submits this form.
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
            <option value="">+ Add action node...</option>
            {ACTION_NODE_TYPES.map((a) => (
              <option key={a.type} value={a.type}>
                {a.label}
              </option>
            ))}
          </Select>
        </div>

        {(definition.actions ?? []).length === 0 ? (
          <p className="rounded-lg border border-dashed border-line py-5 text-center text-xs text-muted">
            No action nodes added yet. Pick an action above to connect CRM leads, bookings, invoices, or emails.
          </p>
        ) : (
          <div className="space-y-2.5">
            {definition.actions.map((node) => {
              const info = ACTION_NODE_TYPES.find((a) => a.type === node.type);
              return (
                <div key={node.id} className="space-y-2 rounded-xl border border-line bg-elevated/40 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={node.enabled}
                        onChange={(enabled) => updateActionNode(node.id, { enabled })}
                        label={`Toggle ${info?.label ?? node.type}`}
                      />
                      <div>
                        <span className="font-semibold text-fg">{info?.label ?? node.type}</span>
                        <span className="ml-2 text-[11px] text-muted">{info?.hint}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeActionNode(node.id)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:text-bad"
                      aria-label="Remove action node"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-muted">Optional condition (source = value)</span>
                      <div className="flex gap-1.5">
                        <Input
                          value={node.when?.source ?? ""}
                          onChange={(e) =>
                            updateActionNode(node.id, {
                              when: e.target.value
                                ? { source: e.target.value, op: node.when?.op ?? "equals", value: node.when?.value ?? "" }
                                : undefined,
                            })
                          }
                          placeholder="block_id or var:score"
                          className="h-7 font-mono text-xs"
                        />
                        <Input
                          value={String(node.when?.value ?? "")}
                          onChange={(e) =>
                            updateActionNode(node.id, {
                              when: node.when
                                ? { ...node.when, value: e.target.value }
                                : { source: "var:score", op: "equals", value: e.target.value },
                            })
                          }
                          placeholder="expected value"
                          className="h-7 text-xs"
                        />
                      </div>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-muted">Node config JSON</span>
                      <Input
                        defaultValue={JSON.stringify(node.config ?? {})}
                        onBlur={(e) => {
                          try {
                            const parsed = JSON.parse(e.target.value || "{}") as Record<string, unknown>;
                            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                              updateActionNode(node.id, { config: parsed });
                            }
                          } catch {
                            showError(new Error("Action config must be a valid JSON object."));
                          }
                        }}
                        className="h-7 font-mono text-xs"
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* 2. Durable 5-Step Webhooks & Replay */}
      <Card className="space-y-4 p-4">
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

        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void saveWebhook(false)} loading={webhookSaving}>
            Save webhook
          </Button>
          {webhookUrl.trim() && (
            <Button size="sm" variant="secondary" onClick={() => void saveWebhook(true)} disabled={webhookSaving}>
              Rotate secret
            </Button>
          )}
        </div>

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

      {/* 3. Stripe Connect & Test Mode + 4. Retention & Custom Domain */}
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

  const [tab, setTab] = useState<StudioTab>("doc");
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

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
        setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), definition]);
      }
      setDefinition(next);
      setDirty(true);
      setPublishIssues([]);
      collab.broadcastDefinition(next);
    },
    [collab, definition],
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

  const saveDraft = async (): Promise<boolean> => {
    if (!formId) return false;
    setSaving(true);
    setConflictMsg(null);
    try {
      const saved = await api.put<{ draftVersion: number; definition: FormDefinitionV2; issues: ValidationIssue[] }>(
        `/forms/${encodeURIComponent(formId)}/v2/draft`,
        {
          definition,
          expectedDraftVersion: draftVersion,
        },
      );
      setDraftVersion(saved.draftVersion);
      setDirty(false);
      setPublishIssues(saved.issues ?? []);
      toast.success(`Draft v${saved.draftVersion} saved`);
      void qc.invalidateQueries({ queryKey: ["form-v2-versions", formId] });
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflictMsg(err.message || "Another session saved a newer draft version. Reload to fetch the latest draft.");
      } else {
        showError(err as Error);
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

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
        const ok = await saveDraft();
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
    if (prompt.length < 4) return;
    setAiBusy(true);
    try {
      const res = await api.post<{
        draft: { name?: string; description?: string; fields: FormField[] };
        fallback?: { message: string };
      }>("/forms/td7/ai-draft", { prompt });

      const generated = legacyFieldsToDefinitionV2(
        res.draft.name || definition.title,
        res.draft.description ?? definition.description ?? "",
        res.draft.fields ?? [],
        { layout: definition.settings.layout },
      );

      if (mode === "replace") {
        commitDefinition({
          ...definition,
          title: res.draft.name || definition.title,
          description: res.draft.description ?? definition.description,
          blocks: generated.blocks,
        });
      } else {
        const existingIds = new Set(definition.blocks.map((b) => b.id));
        const deduped = generated.blocks.map((b, idx) => {
          let id = b.id;
          while (existingIds.has(id)) id = `${b.id}_ai_${idx + 1}`;
          existingIds.add(id);
          return { ...b, id, ref: id };
        });
        commitDefinition({
          ...definition,
          blocks: [...definition.blocks, ...deduped],
        });
      }
      setAiPrompt("");
      if (res.fallback?.message) toast(res.fallback.message);
      else toast.success(mode === "replace" ? "Replaced blocks with AI draft" : "Appended AI-drafted blocks");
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
      { id: "logic", label: "Logic DAG & Simulator", icon: IconBranch },
      { id: "actions", label: "Actions & Integrations", icon: IconPlugZap },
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

  return (
    <div className="flex min-h-full flex-col gap-4 pb-10" data-testid="form-studio-v2">
      {/* Top Studio Bar */}
      <header className="sticky top-0 z-20 rounded-xl border border-line bg-surface/95 px-4 py-3 shadow-sm backdrop-blur">
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to="/app/forms"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line text-muted hover:bg-hover hover:text-fg"
            aria-label="Back to forms"
          >
            <IconBack className="h-4 w-4" />
          </Link>

          <input
            type="text"
            value={definition.title}
            onChange={(e) => commitDefinition({ ...definition, title: e.target.value }, { recordUndo: false })}
            aria-label="Studio form title"
            className="min-w-[140px] max-w-[260px] rounded-md border border-transparent bg-transparent px-1.5 py-1 text-[15px] font-semibold text-fg hover:border-line focus:border-brand focus:bg-surface focus:outline-none"
          />

          {/* Draft / Published Version Pill */}
          <Badge tone={dirty ? "warn" : "neutral"} data-testid="version-pill">
            Draft v{draftVersion} · {publishedVersion > 0 ? `Published v${publishedVersion}` : "Unpublished"}
            {dirty ? " (unsaved)" : ""}
          </Badge>

          {/* Live Yjs Peer Indicator */}
          <Badge
            tone={collab.status === "connected" ? "ok" : collab.status === "connecting" ? "neutral" : "warn"}
            dot={collab.status === "connected"}
            data-testid="collab-peer-indicator"
          >
            {collab.status === "connected" ? (
              <span>Live · {collab.peerCount} {collab.peerCount === 1 ? "editor" : "editors"}</span>
            ) : collab.status === "connecting" ? (
              <span>Syncing...</span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <IconWifiOff className="h-3 w-3" /> Offline (local)
              </span>
            )}
          </Badge>

          {/* Right Toolbar Actions */}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              title="Undo last change"
              data-testid="studio-undo-btn"
            >
              <IconUndo className="h-3.5 w-3.5" />
              Undo ({undoStack.length})
            </Button>

            <Button
              size="sm"
              variant={aiOpen ? "secondary" : "ghost"}
              onClick={() => setAiOpen((v) => !v)}
              data-testid="studio-ai-toggle"
            >
              <IconSparkle className="h-3.5 w-3.5" />
              AI Draft
            </Button>

            <Button
              size="sm"
              variant={versionsOpen ? "secondary" : "ghost"}
              onClick={() => setVersionsOpen((v) => !v)}
              data-testid="studio-versions-btn"
            >
              <IconHistory className="h-3.5 w-3.5" />
              Versions
            </Button>

            <Button size="sm" variant="ghost" onClick={() => setImportOpen(true)} data-testid="studio-import-btn">
              <IconUpload className="h-3.5 w-3.5" />
              Import
            </Button>

            <Button size="sm" variant="outline" onClick={() => setShareOpen(true)} data-testid="studio-share-btn">
              <IconShare className="h-3.5 w-3.5" />
              Share
            </Button>

            <Button
              size="sm"
              variant="secondary"
              loading={saving}
              onClick={() => void saveDraft()}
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

        {/* 3 Mode Tabs + Actions + Results */}
        <nav
          role="tablist"
          aria-label="Form studio modes"
          className="mt-3 flex gap-1 overflow-x-auto border-t border-line pt-2"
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
                  "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                  active ? "bg-brand text-brand-fg" : "text-muted hover:bg-hover hover:text-fg",
                )}
                data-testid={`studio-tab-${t.id}`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>

        {/* BYO-AI Iterative Draft Bar */}
        {aiOpen && (
          <div
            className="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-brand/25 bg-brand-soft/30 p-3"
            data-testid="ai-draft-bar"
          >
            <div className="min-w-[240px] flex-1">
              <label htmlFor="studio-ai-prompt" className="mb-1 block text-xs font-medium text-fg">
                BYO-AI iterative draft instructions (previous state is saved to Undo stack)
              </label>
              <Textarea
                id="studio-ai-prompt"
                rows={2}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Describe questions to add or draft, e.g. Add a 5-step client onboarding intake with budget, timeline, and consent checkbox."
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
            <span>Cannot publish until {publishIssues.length} {publishIssues.length === 1 ? "issue is" : "issues are"} resolved:</span>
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

      {/* Main Content + Optional Versions Drawer */}
      <div className={cn("grid gap-5", versionsOpen && "lg:grid-cols-[minmax(0,1fr)_300px]")}>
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

        {/* Versions Drawer */}
        {versionsOpen && (
          <aside
            className="rounded-xl border border-line bg-surface p-4 lg:sticky lg:top-24 lg:self-start"
            aria-label="Form version history"
            data-testid="versions-drawer"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <IconHistory className="h-4 w-4 text-brand-hover" />
                <h2 className="text-sm font-semibold">Versions</h2>
              </div>
              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setVersionsOpen(false)}>
                Close
              </Button>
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

      {/* Share Modal (Worker 4B) */}
      <ShareFormV2Modal
        formId={formId}
        slug={meta.slug}
        name={definition.title || meta.name}
        open={shareOpen}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}

export default FormStudioV2Page;
