/**
 * 1-Click External Form Integrations + Smart Field Mapping (Forms v3).
 * Supports Google Sheets, Google Drive, Notion, Slack, Discord, Airtable, HubSpot,
 * Linear, and direct JSON Webhooks with Composio connected-account execution or direct
 * webhook delivery, isolated post-submit dispatch, and Typeform-style smart field mapping.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import type { AuthContext, Deps } from "../../context";
import { formIntegrations, forms, members, users } from "../../db/schema";
import { forbidden, HttpError, notFound } from "../../lib/errors";
import { checkUrlShape, UnsafeUrlError } from "../../lib/safe-fetch";
import { isPublicHost } from "../../lib/ssrf";
import { assertWritable, recordWrite, sortableId, type SuiteActor } from "../suite/common";
import { canManageForm } from "./common";
import { getFormDefinitionV2 } from "./versions";
import {
  isInputBlock,
  suggestSmartFieldMappings,
  type FormDefinitionV2,
  type SmartFieldMappingSuggestion,
} from "@/shared/form-engine-v2";

export const FORM_INTEGRATION_PROVIDERS = [
  "google_sheets",
  "google_drive",
  "notion",
  "slack",
  "discord",
  "airtable",
  "hubspot",
  "linear",
  "webhook",
] as const;

export type FormIntegrationProvider = (typeof FORM_INTEGRATION_PROVIDERS)[number];

const PROVIDER_SET: ReadonlySet<string> = new Set(FORM_INTEGRATION_PROVIDERS);

const DEFAULT_TOOL_SLUGS: Partial<Record<FormIntegrationProvider, string>> = {
  google_sheets: "GOOGLESHEETS_BATCH_UPDATE",
  google_drive: "GOOGLEDRIVE_CREATE_FILE_FROM_TEXT",
  notion: "NOTION_CREATE_NOTION_PAGE",
  slack: "SLACK_SENDS_A_MESSAGE_TO_A_SLACK_CHANNEL",
  discord: "DISCORD_SEND_MESSAGE",
  airtable: "AIRTABLE_CREATE_RECORD",
  hubspot: "HUBSPOT_CREATE_CONTACT",
  linear: "LINEAR_CREATE_LINEAR_ISSUE",
};

export interface FormIntegrationConfig {
  webhookUrl?: string;
  channel?: string;
  spreadsheetId?: string;
  sheetName?: string;
  databaseId?: string;
  baseId?: string;
  tableName?: string;
  teamId?: string;
  folderId?: string;
  toolSlug?: string;
  fieldMap?: Record<string, string>;
  [key: string]: unknown;
}

export interface FormIntegrationRecord {
  id: string;
  orgId: string;
  formId: string;
  provider: FormIntegrationProvider;
  connectedAccountId: string | null;
  config: FormIntegrationConfig;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IntegrationDispatchResult {
  integrationId: string;
  provider: FormIntegrationProvider;
  status: "ok" | "skipped" | "error";
  error?: string;
}

function assertPublicHttpsUrl(raw: string): string {
  let u: URL;
  try {
    u = checkUrlShape(raw);
  } catch (err) {
    throw new HttpError(
      422,
      "validation_failed",
      err instanceof UnsafeUrlError ? "Use a public https webhook URL." : "Enter a valid webhook URL.",
    );
  }
  if (u.protocol !== "https:") {
    throw new HttpError(422, "validation_failed", "Integration webhook URL must use https.");
  }
  if (!isPublicHost(u.hostname)) {
    throw new HttpError(422, "validation_failed", "Integration webhook URL must point to a public host.");
  }
  return u.toString();
}

function parseConfigSafe(raw: string | null | undefined): FormIntegrationConfig {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as FormIntegrationConfig;
    }
  } catch {
    // Ignore malformed config JSON.
  }
  return {};
}

function sanitizeConfig(raw: Record<string, unknown> | undefined): FormIntegrationConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: FormIntegrationConfig = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    if (k === "webhookUrl") {
      if (typeof v === "string" && v.trim()) {
        out.webhookUrl = assertPublicHttpsUrl(v.trim());
      }
      continue;
    }
    if (k === "fieldMap" && v && typeof v === "object" && !Array.isArray(v)) {
      const fm: Record<string, string> = {};
      for (const [fk, fv] of Object.entries(v as Record<string, unknown>)) {
        if (typeof fv === "string" && fk.trim() && fv.trim()) {
          fm[fk.trim().slice(0, 80)] = fv.trim().slice(0, 120);
        }
      }
      out.fieldMap = fm;
      continue;
    }
    if (typeof v === "string") {
      out[k] = v.trim().slice(0, 500);
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    }
  }
  return out;
}

function presentIntegration(row: typeof formIntegrations.$inferSelect): FormIntegrationRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    formId: row.formId,
    provider: row.provider as FormIntegrationProvider,
    connectedAccountId: row.connectedAccountId ?? null,
    config: parseConfigSafe(row.configJson),
    enabled: Boolean(row.enabled),
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    lastError: row.lastError ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function assertFormAccess(deps: Deps, actor: SuiteActor, formId: string) {
  const form = await deps.db
    .select({ id: forms.id, name: forms.name, createdById: forms.createdById })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the form creator can manage integrations.");
  }
  return form;
}

export async function listFormIntegrations(
  deps: Deps,
  orgId: string,
  formId: string,
): Promise<FormIntegrationRecord[]> {
  const form = await deps.db
    .select({ id: forms.id })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  const rows = await deps.db
    .select()
    .from(formIntegrations)
    .where(and(eq(formIntegrations.orgId, orgId), eq(formIntegrations.formId, formId)))
    .orderBy(desc(formIntegrations.createdAt))
    .all();

  return rows.map(presentIntegration);
}

export async function createFormIntegration(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  input: {
    provider: string;
    connectedAccountId?: string | null;
    config?: Record<string, unknown>;
    enabled?: boolean;
  },
): Promise<FormIntegrationRecord> {
  assertWritable(actor);
  await assertFormAccess(deps, actor, formId);

  const provider = input.provider.trim().toLowerCase();
  if (!PROVIDER_SET.has(provider)) {
    throw new HttpError(422, "validation_failed", `Unsupported integration provider "${input.provider}".`);
  }

  const config = sanitizeConfig(input.config);
  const now = deps.now();
  const id = sortableId("fint", now.getTime());

  await deps.db.insert(formIntegrations).values({
    id,
    orgId: actor.orgId,
    formId,
    provider: provider as typeof formIntegrations.$inferInsert.provider,
    connectedAccountId: input.connectedAccountId?.trim() || null,
    configJson: JSON.stringify(config),
    enabled: input.enabled !== false,
    lastSyncedAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  });

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: formId,
    op: "update",
    verb: "form.integration_created",
    data: { integrationId: id, provider },
  });

  const row = await deps.db
    .select()
    .from(formIntegrations)
    .where(and(eq(formIntegrations.id, id), eq(formIntegrations.orgId, actor.orgId)))
    .get();
  return presentIntegration(row!);
}

export async function updateFormIntegration(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  integrationId: string,
  patch: {
    connectedAccountId?: string | null;
    config?: Record<string, unknown>;
    enabled?: boolean;
  },
): Promise<FormIntegrationRecord> {
  assertWritable(actor);
  await assertFormAccess(deps, actor, formId);

  const existing = await deps.db
    .select()
    .from(formIntegrations)
    .where(
      and(
        eq(formIntegrations.id, integrationId),
        eq(formIntegrations.formId, formId),
        eq(formIntegrations.orgId, actor.orgId),
      ),
    )
    .get();
  if (!existing) throw notFound("Integration");

  const set: Partial<typeof formIntegrations.$inferInsert> = { updatedAt: deps.now() };
  if (patch.connectedAccountId !== undefined) {
    set.connectedAccountId = patch.connectedAccountId ? patch.connectedAccountId.trim() : null;
  }
  if (patch.config !== undefined) {
    const merged = { ...parseConfigSafe(existing.configJson), ...sanitizeConfig(patch.config) };
    set.configJson = JSON.stringify(merged);
  }
  if (patch.enabled !== undefined) {
    set.enabled = Boolean(patch.enabled);
  }

  await deps.db
    .update(formIntegrations)
    .set(set)
    .where(and(eq(formIntegrations.id, integrationId), eq(formIntegrations.orgId, actor.orgId)));

  const updated = await deps.db
    .select()
    .from(formIntegrations)
    .where(and(eq(formIntegrations.id, integrationId), eq(formIntegrations.orgId, actor.orgId)))
    .get();
  return presentIntegration(updated!);
}

export async function deleteFormIntegration(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  integrationId: string,
): Promise<{ ok: true; id: string }> {
  assertWritable(actor);
  await assertFormAccess(deps, actor, formId);

  const existing = await deps.db
    .select({ id: formIntegrations.id })
    .from(formIntegrations)
    .where(
      and(
        eq(formIntegrations.id, integrationId),
        eq(formIntegrations.formId, formId),
        eq(formIntegrations.orgId, actor.orgId),
      ),
    )
    .get();
  if (!existing) throw notFound("Integration");

  await deps.db
    .delete(formIntegrations)
    .where(and(eq(formIntegrations.id, integrationId), eq(formIntegrations.orgId, actor.orgId)));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: formId,
    op: "update",
    verb: "form.integration_deleted",
    data: { integrationId },
  });

  return { ok: true, id: integrationId };
}

function providerPropertyName(
  s: SmartFieldMappingSuggestion,
  provider?: FormIntegrationProvider,
): string {
  if (provider === "hubspot") {
    switch (s.suggestedTarget) {
      case "contact.email": return "email";
      case "contact.phone": return "phone";
      case "contact.displayName": return "firstname";
      case "contact.name": return "firstname";
      case "contact.company": return "company";
      case "contact.notes": return "message";
      default: return s.blockId;
    }
  }
  if (provider === "linear") {
    switch (s.suggestedTarget) {
      case "contact.name": return "title";
      case "contact.notes": return "description";
      default: return s.columnHeader;
    }
  }
  return s.columnHeader;
}

export async function suggestFormIntegrationMapping(
  deps: Deps,
  orgId: string,
  formId: string,
  provider?: string,
): Promise<{
  provider: FormIntegrationProvider | null;
  suggestions: Array<SmartFieldMappingSuggestion & { providerField: string }>;
  fieldMap: Record<string, string>;
}> {
  const loaded = await getFormDefinitionV2(deps, orgId, formId, "draft");
  const normalizedProvider = provider && PROVIDER_SET.has(provider.toLowerCase())
    ? (provider.toLowerCase() as FormIntegrationProvider)
    : null;

  const base = suggestSmartFieldMappings(loaded.definition);
  const suggestions = base.map((s) => ({
    ...s,
    providerField: providerPropertyName(s, normalizedProvider ?? undefined),
  }));
  const fieldMap: Record<string, string> = {};
  for (const s of suggestions) {
    fieldMap[s.blockId] = s.providerField;
  }

  return { provider: normalizedProvider, suggestions, fieldMap };
}

function formatMappedFields(
  def: FormDefinitionV2,
  answers: Record<string, unknown>,
  fieldMap?: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  const blocksById = new Map(def.blocks.map((b) => [b.id, b]));

  if (fieldMap && Object.keys(fieldMap).length > 0) {
    for (const [blockId, targetName] of Object.entries(fieldMap)) {
      const val = answers[blockId];
      if (val === undefined || val === null || val === "") continue;
      out[targetName] = Array.isArray(val)
        ? val.map(String).join(", ")
        : typeof val === "object"
          ? JSON.stringify(val)
          : String(val);
    }
    return out;
  }

  for (const b of def.blocks) {
    if (!isInputBlock(b.type) || b.type === "hidden") continue;
    const val = answers[b.id];
    if (val === undefined || val === null || val === "") continue;
    const key = (b.label || b.ref || b.id).trim().slice(0, 80);
    out[key] = Array.isArray(val)
      ? val.map(String).join(", ")
      : typeof val === "object"
        ? JSON.stringify(val)
        : String(val);
  }
  void blocksById;
  return out;
}

function buildDirectWebhookPayload(
  provider: FormIntegrationProvider,
  input: {
    formId: string;
    formTitle: string;
    submissionId: string;
    mappedFields: Record<string, string>;
    answers: Record<string, unknown>;
    isTest?: boolean;
  },
): Record<string, unknown> {
  const lines = Object.entries(input.mappedFields).map(([k, v]) => `${k}: ${v}`);
  const summaryText = lines.length > 0 ? lines.join("\n") : "New submission received.";
  const header = input.isTest
    ? `Test sync from "${input.formTitle}"`
    : `New response on "${input.formTitle}"`;

  if (provider === "slack") {
    return {
      text: `${header}\n${summaryText}`,
      blocks: [
        { type: "header", text: { type: "plain_text", text: header.slice(0, 140) } },
        { type: "section", text: { type: "mrkdwn", text: summaryText.slice(0, 2900) } },
      ],
    };
  }
  if (provider === "discord") {
    return {
      content: header,
      embeds: [
        {
          title: input.formTitle.slice(0, 200),
          fields: Object.entries(input.mappedFields)
            .slice(0, 20)
            .map(([name, value]) => ({
              name: name.slice(0, 120),
              value: value.slice(0, 500) || "-",
              inline: value.length < 40,
            })),
        },
      ],
    };
  }
  return {
    event: input.isTest ? "form.integration_test" : "form.submitted",
    provider,
    formId: input.formId,
    formTitle: input.formTitle,
    submissionId: input.submissionId,
    fields: input.mappedFields,
    answers: input.answers,
  };
}

async function resolveAdminAuthContext(deps: Deps, orgId: string): Promise<AuthContext> {
  const rows = await deps.db
    .select({ userId: members.userId, role: members.role, email: users.email, name: users.name })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(eq(members.organizationId, orgId))
    .limit(10)
    .all();
  const preferred = rows.find((m) => m.role === "owner" || m.role === "admin") ?? rows[0];
  return {
    orgId,
    userId: preferred?.userId ?? "system",
    email: preferred?.email ?? "forms@multies.si",
    name: preferred?.name ?? "Forms",
    role: preferred?.role === "owner" ? "owner" : "admin",
    sessionId: "",
  };
}

async function deliverSingleIntegration(
  deps: Deps,
  row: typeof formIntegrations.$inferSelect,
  ctx: {
    formTitle: string;
    submissionId: string;
    definition: FormDefinitionV2;
    answers: Record<string, unknown>;
    isTest?: boolean;
  },
): Promise<IntegrationDispatchResult> {
  const provider = row.provider as FormIntegrationProvider;
  const config = parseConfigSafe(row.configJson);
  const mappedFields = formatMappedFields(ctx.definition, ctx.answers, config.fieldMap);
  const now = deps.now();

  try {
    if (row.connectedAccountId) {
      const { executeAccountTool } = await import("../integrations/service");
      const auth = await resolveAdminAuthContext(deps, row.orgId);
      const toolSlug = (typeof config.toolSlug === "string" && config.toolSlug.trim())
        ? config.toolSlug.trim()
        : DEFAULT_TOOL_SLUGS[provider];
      if (!toolSlug) {
        return { integrationId: row.id, provider, status: "skipped" };
      }

      const args: Record<string, unknown> = {
        ...mappedFields,
        ...(config.spreadsheetId ? { spreadsheet_id: config.spreadsheetId } : {}),
        ...(config.sheetName ? { sheet_name: config.sheetName } : {}),
        ...(config.databaseId ? { database_id: config.databaseId } : {}),
        ...(config.channel ? { channel: config.channel } : {}),
        ...(config.baseId ? { base_id: config.baseId } : {}),
        ...(config.tableName ? { table_name: config.tableName } : {}),
        ...(config.teamId ? { team_id: config.teamId } : {}),
        ...(config.folderId ? { folder_id: config.folderId } : {}),
        values: [Object.values(mappedFields)],
        text: Object.entries(mappedFields).map(([k, v]) => `${k}: ${v}`).join("\n"),
      };

      const res = await executeAccountTool(deps, auth, row.connectedAccountId, toolSlug, args);
      if (!res.ok) {
        throw new Error(res.error || `${provider} sync failed.`);
      }

      await deps.db
        .update(formIntegrations)
        .set({ lastSyncedAt: now, lastError: null, updatedAt: now })
        .where(eq(formIntegrations.id, row.id));
      return { integrationId: row.id, provider, status: "ok" };
    }

    if (typeof config.webhookUrl === "string" && config.webhookUrl.trim()) {
      const targetUrl = assertPublicHttpsUrl(config.webhookUrl);
      const payload = buildDirectWebhookPayload(provider, {
        formId: row.formId,
        formTitle: ctx.formTitle,
        submissionId: ctx.submissionId,
        mappedFields,
        answers: ctx.answers,
        isTest: ctx.isTest,
      });

      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8_000);
      try {
        const res = await deps.fetch(targetUrl, {
          method: "POST",
          signal: ctl.signal,
          headers: {
            "content-type": "application/json",
            "user-agent": "MultiesFormsIntegration/3.0",
          },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          throw new Error(`Endpoint returned HTTP ${res.status}.`);
        }
      } finally {
        clearTimeout(timer);
      }

      await deps.db
        .update(formIntegrations)
        .set({ lastSyncedAt: now, lastError: null, updatedAt: now })
        .where(eq(formIntegrations.id, row.id));
      return { integrationId: row.id, provider, status: "ok" };
    }

    return { integrationId: row.id, provider, status: "skipped" };
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 400);
    await deps.db
      .update(formIntegrations)
      .set({ lastError: message, updatedAt: now })
      .where(eq(formIntegrations.id, row.id))
      .catch(() => undefined);
    return { integrationId: row.id, provider, status: "error", error: message };
  }
}

export async function testFormIntegration(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  integrationId: string,
): Promise<{
  ok: boolean;
  provider: FormIntegrationProvider;
  message: string;
  syncedAt: string | null;
}> {
  assertWritable(actor);
  await assertFormAccess(deps, actor, formId);

  const row = await deps.db
    .select()
    .from(formIntegrations)
    .where(
      and(
        eq(formIntegrations.id, integrationId),
        eq(formIntegrations.formId, formId),
        eq(formIntegrations.orgId, actor.orgId),
      ),
    )
    .get();
  if (!row) throw notFound("Integration");

  const loaded = await getFormDefinitionV2(deps, actor.orgId, formId, "draft");
  const sampleAnswers: Record<string, unknown> = {};
  for (const b of loaded.definition.blocks) {
    if (!isInputBlock(b.type) || b.type === "hidden") continue;
    if (b.type === "email") sampleAnswers[b.id] = "test@example.com";
    else if (b.type === "phone") sampleAnswers[b.id] = "+61400000000";
    else if (b.type === "number" || b.type === "rating" || b.type === "nps") sampleAnswers[b.id] = 5;
    else sampleAnswers[b.id] = `Sample ${b.label || b.id}`;
  }

  const res = await deliverSingleIntegration(deps, row, {
    formTitle: loaded.definition.title || loaded.form.name,
    submissionId: "test_submission",
    definition: loaded.definition,
    answers: sampleAnswers,
    isTest: true,
  });

  if (res.status === "ok") {
    return {
      ok: true,
      provider: res.provider,
      message: `${res.provider} test delivery succeeded.`,
      syncedAt: deps.now().toISOString(),
    };
  }
  if (res.status === "skipped") {
    return {
      ok: false,
      provider: res.provider,
      message: "Connect an account or configure a webhook URL before testing.",
      syncedAt: null,
    };
  }
  return {
    ok: false,
    provider: res.provider,
    message: res.error || "Integration test failed.",
    syncedAt: null,
  };
}

export async function dispatchFormIntegrations(
  deps: Deps,
  input: {
    orgId: string;
    formId: string;
    submissionId: string;
    definition: FormDefinitionV2;
    answers: Record<string, unknown>;
  },
): Promise<IntegrationDispatchResult[]> {
  const rows = await deps.db
    .select()
    .from(formIntegrations)
    .where(
      and(
        eq(formIntegrations.orgId, input.orgId),
        eq(formIntegrations.formId, input.formId),
        eq(formIntegrations.enabled, true),
      ),
    )
    .all();

  if (rows.length === 0) return [];

  const results: IntegrationDispatchResult[] = [];
  for (const row of rows) {
    const res = await deliverSingleIntegration(deps, row, {
      formTitle: input.definition.title || "Form",
      submissionId: input.submissionId,
      definition: input.definition,
      answers: input.answers,
    });
    results.push(res);
  }
  return results;
}
