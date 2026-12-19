/**
 * Date-pinned Public REST API v1 routes for Forms Engine v2 and CRM Leads / Engage v2.
 * Mounted inside /api/v1 by the host router.
 *
 * Guarantees:
 * - Date-pinned X-Multies-Version negotiation and validation (YYYY-MM-DD, default 2026-12-14).
 * - Uniform pagination envelope { items, page, limit, total, hasMore }.
 * - Scoped API key enforcement (read-only and explicit scope arrays return 403 insufficient_scope).
 * - Optimistic version-guarded PATCH /v2/forms/:id/blocks that merges blocks non-destructively
 *   and returns 409 conflict on stale expectedDraftVersion.
 * - Append-only consent ledger immutability (PUT/PATCH/DELETE -> 405).
 * - Cross-org anti-enumeration (404 on wrong org).
 */
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { AppEnv } from "../context";
import { contacts, formSubmissions, forms } from "../db/schema";
import { badRequest, conflict, HttpError, notFound, unauthorized } from "../lib/errors";
import { parseBody } from "../middleware";
import {
  createAssignmentRule,
  listAssignmentRules,
} from "../services/crm/assignment";
import {
  listContactConsents,
  recordConsent,
  refuseConsentMutation,
} from "../services/crm/consent";
import {
  listDedupeReviewQueue,
  resolveDedupeReview,
} from "../services/crm/dedupe";
import { ingestLead } from "../services/crm/intake";
import { leadMembershipSql } from "../services/crm/lead-membership";
import { sendOmnichannelOutreach } from "../services/crm/outreach";
import {
  enrollContactInSequence,
  listSequences,
  pauseSequence,
  resumeSequence,
} from "../services/crm/sequences";
import {
  getFormDefinitionV2,
  listFormVersions,
  publishFormV2,
  saveFormDraftV2,
} from "../services/forms/versions";
import {
  listFormWebhookEvents,
  updateFormWebhookConfig,
} from "../services/forms/webhooks";
import type { SuiteActor } from "../services/suite/common";
import {
  isFormBlockType,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";

export const SUPPORTED_API_VERSION = "2026-12-14";

export type V1FormsCrmScope =
  | "forms:read"
  | "forms:write"
  | "leads:read"
  | "leads:write"
  | "contacts:read"
  | "contacts:write"
  | "sequences:read"
  | "sequences:write";

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidIsoDate(raw: string): boolean {
  const m = ISO_DATE_RE.exec(raw);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Uniform pagination helper returning `{ items, page, limit, total, hasMore }`.
 */
export function paginate<T>(rows: T[], page: number, limit: number): PaginatedResult<T> {
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const safeLimit = Number.isFinite(limit) && limit >= 1 ? Math.min(200, Math.floor(limit)) : 50;
  const total = rows.length;
  const offset = (safePage - 1) * safeLimit;
  const items = rows.slice(offset, offset + safeLimit);
  return {
    items,
    page: safePage,
    limit: safeLimit,
    total,
    hasMore: offset + items.length < total,
  };
}

function readPageParams(c: Context<AppEnv>): { page: number; limit: number } {
  const rawPage = c.req.query("page");
  const rawLimit = c.req.query("limit");
  const page = rawPage !== undefined ? Number(rawPage) : 1;
  const limit = rawLimit !== undefined ? Number(rawLimit) : 50;
  return {
    page: Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1,
    limit: Number.isFinite(limit) && limit >= 1 ? Math.min(200, Math.floor(limit)) : 50,
  };
}

/**
 * Date-pinned compatibility middleware.
 * Validates optional X-Multies-Version header (YYYY-MM-DD, 400 if malformed)
 * and echoes X-Multies-Version on every response (defaulting to SUPPORTED_API_VERSION).
 */
export const versionPinMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const requested = c.req.header("x-multies-version")?.trim();
  if (requested !== undefined && requested !== "") {
    if (!isValidIsoDate(requested)) {
      c.header("X-Multies-Version", SUPPORTED_API_VERSION);
      return c.json(
        {
          error: {
            code: "invalid_api_version",
            message: `Invalid X-Multies-Version header "${requested}". Expected YYYY-MM-DD format (e.g. ${SUPPORTED_API_VERSION}).`,
          },
        },
        400,
      );
    }
    c.header("X-Multies-Version", requested);
  } else {
    c.header("X-Multies-Version", SUPPORTED_API_VERSION);
  }
  await next();
};

const requireV1Auth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.auth) {
    throw unauthorized("Send an API key: Authorization: Bearer mm_live_...");
  }
  await next();
};

type ExtendedVars = {
  apiKeyScopes?: string[] | string;
};

type ExtendedAuth = {
  scope?: string;
  scopes?: string[];
};

const LEGACY_SCOPE_FALLBACK: Partial<Record<V1FormsCrmScope, readonly string[]>> = {
  "forms:read": ["docs:read", "docs:write"],
  "forms:write": ["docs:write"],
};

function readRawScopes(c: Context<AppEnv>): string[] | string | null {
  const vars = c.var as unknown as ExtendedVars;
  if (vars.apiKeyScopes !== undefined) return vars.apiKeyScopes;
  const auth = c.var.auth as unknown as ExtendedAuth | undefined;
  if (auth?.scopes !== undefined) return auth.scopes;
  if (auth?.scope !== undefined) return auth.scope;
  return null;
}

function scopeMatches(granted: ReadonlySet<string>, required: V1FormsCrmScope): boolean {
  if (granted.has(required)) return true;
  const legacy = LEGACY_SCOPE_FALLBACK[required];
  if (legacy) {
    for (const alias of legacy) {
      if (granted.has(alias)) return true;
    }
  }
  return false;
}

/**
 * Enforces API key scope restrictions for v1 forms & CRM routes.
 * Full workspace sessions and "full" keys pass; "read" blocks write scopes;
 * explicit scope lists require an exact scope match or return 403 insufficient_scope.
 */
export function requireScope(required: V1FormsCrmScope): MiddlewareHandler<AppEnv> {
  const isRead = required.endsWith(":read");
  return async (c, next) => {
    const raw = readRawScopes(c);
    if (raw === null) {
      await next();
      return;
    }

    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (!trimmed || trimmed === "full" || trimmed === "*") {
        await next();
        return;
      }
      if (trimmed === "read") {
        if (isRead) {
          await next();
          return;
        }
        return c.json(
          {
            error: {
              code: "insufficient_scope",
              message: `This API key is read-only and lacks the ${required} scope.`,
              required,
            },
          },
          403,
        );
      }
      const tokens = new Set(trimmed.split(/[\s,]+/).filter(Boolean));
      if (tokens.has("full") || tokens.has("*") || scopeMatches(tokens, required)) {
        await next();
        return;
      }
      return c.json(
        {
          error: {
            code: "insufficient_scope",
            message: `This API key does not have the ${required} scope.`,
            required,
          },
        },
        403,
      );
    }

    const tokens = new Set(raw.map((s) => s.trim()).filter(Boolean));
    if (tokens.has("full") || tokens.has("*")) {
      await next();
      return;
    }
    if (tokens.size === 1 && tokens.has("read")) {
      if (isRead) {
        await next();
        return;
      }
      return c.json(
        {
          error: {
            code: "insufficient_scope",
            message: `This API key is read-only and lacks the ${required} scope.`,
            required,
          },
        },
        403,
      );
    }
    if (scopeMatches(tokens, required)) {
      await next();
      return;
    }
    return c.json(
      {
        error: {
          code: "insufficient_scope",
          message: `This API key does not have the ${required} scope.`,
          required,
        },
      },
      403,
    );
  };
}

function suiteActor(c: Context<AppEnv>): SuiteActor {
  return c.var.auth as unknown as SuiteActor;
}

/**
 * Non-destructive block merge helper shared by REST PATCH /v2/forms/:id/blocks
 * and MCP forms_v2_update_blocks.
 * Merges patches onto existing blocks by id without wiping omitted blocks or
 * omitted properties, appends new blocks when a valid type is given, and removes
 * only explicitly listed removeBlockIds.
 */
export function mergeFormBlocks(
  existingBlocks: FormBlockV2[],
  patches: Array<Partial<FormBlockV2> & { id: string }>,
  removeBlockIds?: string[],
): FormBlockV2[] {
  const removeSet = new Set((removeBlockIds ?? []).map((id) => id.trim()).filter(Boolean));
  const next: FormBlockV2[] = existingBlocks
    .filter((block) => !removeSet.has(block.id))
    .map((block) => ({ ...block }));

  const indexById = new Map<string, number>();
  next.forEach((block, idx) => indexById.set(block.id, idx));

  for (const rawPatch of patches) {
    const id = rawPatch.id.trim();
    if (!id) {
      throw new HttpError(422, "validation_failed", "Every block patch requires a non-empty id.");
    }
    const cleanPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawPatch)) {
      if (v !== undefined) {
        cleanPatch[k] = v;
      }
    }
    if (cleanPatch.type !== undefined) {
      if (typeof cleanPatch.type !== "string" || !isFormBlockType(cleanPatch.type)) {
        throw new HttpError(422, "validation_failed", `Unsupported block type "${String(cleanPatch.type)}".`);
      }
    }

    const existingIdx = indexById.get(id);
    if (existingIdx !== undefined) {
      next[existingIdx] = {
        ...next[existingIdx],
        ...(cleanPatch as Partial<FormBlockV2>),
        id,
      };
    } else {
      if (typeof cleanPatch.type !== "string" || !isFormBlockType(cleanPatch.type)) {
        throw new HttpError(
          422,
          "validation_failed",
          `New block "${id}" requires a valid FormBlockV2 type.`,
        );
      }
      const created: FormBlockV2 = {
        ...(cleanPatch as Partial<FormBlockV2>),
        id,
        type: cleanPatch.type,
        label: typeof cleanPatch.label === "string" ? cleanPatch.label : id,
      };
      indexById.set(id, next.length);
      next.push(created);
    }
  }

  return next;
}

const BlockPatchItemSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
  })
  .passthrough();

const PatchBlocksBody = z.object({
  expectedDraftVersion: z.number().int().min(0),
  blocks: z.array(BlockPatchItemSchema).max(300),
  removeBlockIds: z.array(z.string().trim().min(1).max(64)).max(200).optional(),
});

const WebhookBody = z.object({
  url: z.string().max(1000).nullable(),
  headers: z.record(z.string().max(80), z.string().max(1000)).optional(),
  signingEnabled: z.boolean().optional(),
  rotateSecret: z.boolean().optional(),
});

const ConsentChannelSchema = z.enum(["whatsapp", "sms", "email", "call", "all"]);
const ConsentStatusSchema = z.enum(["GRANTED", "DENIED"]);
const ConsentMethodSchema = z.enum([
  "web_form",
  "sms",
  "phone_ivr",
  "in_person",
  "paper",
  "inbound_opt_out",
  "other",
]);

const IntakeBody = z.object({
  source: z.string().trim().min(1).max(64).default("manual"),
  externalEventId: z.string().trim().min(1).max(200),
  name: z.string().max(200).optional(),
  email: z.string().max(320).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  defaultCountryCode: z.string().max(6).optional(),
  whatsappId: z.string().max(64).nullable().optional(),
  notes: z.string().max(20_000).optional(),
  sourceRef: z.string().max(200).nullable().optional(),
  subteamId: z.string().max(80).nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  consent: z
    .object({
      channel: ConsentChannelSchema,
      method: ConsentMethodSchema,
      sourceRef: z.string().max(200).optional(),
    })
    .optional(),
});

const ResolveDedupeBody = z.object({
  resolution: z.enum(["merge", "keep_separate"]),
});

const AssignmentRuleBody = z.object({
  name: z.string().trim().min(1).max(120),
  priority: z.number().int().min(0).max(10_000).optional(),
  enabled: z.boolean().optional(),
  conditions: z.record(z.string(), z.unknown()).optional(),
  strategy: z.enum(["round_robin", "weighted", "specific"]).optional(),
  memberIds: z.array(z.string().min(1).max(80)).max(200).default([]),
  weights: z.record(z.string(), z.number().positive().max(100)).optional(),
  subteamId: z.string().max(80).nullable().optional(),
  escalationMinutes: z.number().int().min(1).max(43_200).nullable().optional(),
  escalationUserId: z.string().max(80).nullable().optional(),
});

const RecordConsentBody = z.object({
  channel: ConsentChannelSchema,
  status: ConsentStatusSchema,
  method: ConsentMethodSchema,
  sourceRef: z.string().max(200).nullable().optional(),
  supersedesConsentId: z.string().max(80).nullable().optional(),
});

const EnrollBody = z.object({
  contactId: z.string().trim().min(1).max(80),
});

const OutreachSendBody = z.object({
  requestId: z.string().trim().min(1).max(160),
  contactId: z.string().trim().min(1).max(80),
  channel: z.enum([
    "whatsapp",
    "whatsapp_bridge",
    "whatsapp_link",
    "email",
    "sms",
    "call",
  ]),
  body: z.string().max(20_000),
  subject: z.string().max(300).optional(),
  senderName: z.string().max(120).optional(),
  assetId: z.string().max(80).optional(),
  humanInitiated: z.boolean().optional(),
});

function parseJsonObjectSafe(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

export function v1FormsCrmRoutes() {
  return new Hono<AppEnv>()
    .use("*", versionPinMiddleware)
    .use("*", requireV1Auth)
    // ------------------------------------------------------------------ Forms v2
    .get("/v2/forms", requireScope("forms:read"), async (c) => {
      const { page, limit } = readPageParams(c);
      const rows = await c.var.deps.db
        .select()
        .from(forms)
        .where(and(eq(forms.orgId, c.var.auth.orgId), isNull(forms.deletedAt)))
        .orderBy(desc(forms.createdAt))
        .all();

      const origin = (c.var.deps.config.appUrl || "").replace(/\/+$/, "");
      const mapped = rows.map((f) => ({
        id: f.id,
        name: f.name,
        description: f.description,
        slug: f.slug,
        url: `${origin}/f/${f.slug}`,
        target: f.target,
        enabled: f.enabled,
        submitCount: f.submitCount,
        draftVersion: f.draftVersion ?? 1,
        publishedVersion: f.publishedVersion ?? 0,
        hasWebhook: Boolean(f.webhookUrl),
        createdAt: f.createdAt.toISOString(),
        updatedAt: f.updatedAt.toISOString(),
      }));

      return c.json(paginate(mapped, page, limit));
    })
    .get("/v2/forms/:id", requireScope("forms:read"), async (c) => {
      const which = c.req.query("which") === "published" ? "published" : "draft";
      const res = await getFormDefinitionV2(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
        which,
      );
      return c.json({
        formId: res.form.id,
        slug: res.form.slug,
        name: res.form.name,
        definition: res.definition,
        draftVersion: res.draftVersion,
        publishedVersion: res.publishedVersion,
        settings: {
          retentionDays: res.form.retentionDays,
          customDomain: res.form.customDomain,
          locale: res.form.locale,
          translationsJson: res.form.translationsJson,
          webmcpEnabled: res.form.webmcpEnabled,
          webhookUrl: res.form.webhookUrl,
          webhookSigningEnabled: res.form.webhookSigningEnabled,
        },
      });
    })
    .patch("/v2/forms/:id/blocks", requireScope("forms:write"), async (c) => {
      const body = await parseBody(c, PatchBlocksBody);
      const formId = c.req.param("id");
      const current = await getFormDefinitionV2(c.var.deps, c.var.auth.orgId, formId, "draft");
      if (body.expectedDraftVersion !== current.draftVersion) {
        throw conflict(
          `Form draft version conflict: expected ${body.expectedDraftVersion}, current is ${current.draftVersion}.`,
        );
      }

      const mergedBlocks = mergeFormBlocks(
        current.definition.blocks,
        body.blocks as Array<Partial<FormBlockV2> & { id: string }>,
        body.removeBlockIds,
      );

      const nextDefinition: FormDefinitionV2 = {
        ...current.definition,
        blocks: mergedBlocks,
      };

      const saved = await saveFormDraftV2(
        c.var.deps,
        suiteActor(c),
        formId,
        nextDefinition,
        body.expectedDraftVersion,
      );

      return c.json({
        formId,
        draftVersion: saved.draftVersion,
        publishedVersion: current.publishedVersion,
        blocks: saved.definition.blocks,
        issues: saved.issues,
      });
    })
    .post("/v2/forms/:id/publish", requireScope("forms:write"), async (c) => {
      const res = await publishFormV2(c.var.deps, suiteActor(c), c.req.param("id"));
      return c.json(res);
    })
    .get("/v2/forms/:id/versions", requireScope("forms:read"), async (c) => {
      const versions = await listFormVersions(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
      );
      return c.json({ versions });
    })
    .get("/v2/forms/:id/responses", requireScope("forms:read"), async (c) => {
      const formId = c.req.param("id");
      const orgId = c.var.auth.orgId;
      const form = await c.var.deps.db
        .select({ id: forms.id })
        .from(forms)
        .where(and(eq(forms.id, formId), eq(forms.orgId, orgId), isNull(forms.deletedAt)))
        .get();
      if (!form) throw notFound("Form");

      const { page, limit } = readPageParams(c);
      const rows = await c.var.deps.db
        .select()
        .from(formSubmissions)
        .where(
          and(
            eq(formSubmissions.orgId, orgId),
            eq(formSubmissions.formId, form.id),
            isNull(formSubmissions.deletedAt),
          ),
        )
        .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
        .all();

      const mapped = rows.map((s) => ({
        id: s.id,
        formId: s.formId,
        answers: parseJsonObjectSafe(s.data),
        version: s.version ?? null,
        score: s.score ?? null,
        outcomeId: s.outcomeId ?? null,
        reviewState: s.reviewState ?? "new",
        entityType: s.entityType ?? null,
        entityId: s.entityId ?? null,
        provenance: "external" as const,
        untrusted: true,
        createdAt: s.createdAt.toISOString(),
      }));

      return c.json(paginate(mapped, page, limit));
    })
    .put("/v2/forms/:id/webhook", requireScope("forms:write"), async (c) => {
      const body = await parseBody(c, WebhookBody);
      const res = await updateFormWebhookConfig(
        c.var.deps,
        suiteActor(c),
        c.req.param("id"),
        {
          ...body,
          signingEnabled: body.signingEnabled ?? true,
        },
      );
      return c.json(res);
    })
    .get("/v2/forms/:id/webhook/events", requireScope("forms:read"), async (c) => {
      const rawLimit = Number(c.req.query("limit") ?? 50);
      const limit = Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(200, Math.trunc(rawLimit)))
        : 50;
      const events = await listFormWebhookEvents(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("id"),
        limit,
      );
      return c.json({ events });
    })
    // ------------------------------------------------------------------ CRM Leads
    .get("/v2/leads", requireScope("leads:read"), async (c) => {
      const requestedOrg = c.req.query("orgId")?.trim();
      if (requestedOrg && requestedOrg !== c.var.auth.orgId) {
        throw notFound("Lead");
      }

      const { page, limit } = readPageParams(c);
      const leadState = c.req.query("leadState")?.trim();
      const leadStatus = c.req.query("leadStatus")?.trim();

      const rows = await c.var.deps.db
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.orgId, c.var.auth.orgId),
            isNull(contacts.deletedAt),
            leadMembershipSql(c.var.auth.orgId),
            leadState ? eq(contacts.leadState, leadState) : undefined,
            leadStatus ? eq(contacts.leadStatus, leadStatus) : undefined,
          ),
        )
        .orderBy(desc(contacts.createdAt), desc(contacts.id))
        .all();

      const mapped = rows.map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
        phone: row.phone,
        phoneE164: row.phoneE164,
        whatsappId: row.whatsappId,
        leadState: row.leadState,
        leadStatus: row.leadStatus,
        leadSource: row.leadSource,
        ownerUserId: row.ownerUserId,
        canonicalContactId: row.canonicalContactId,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }));

      return c.json(paginate(mapped, page, limit));
    })
    .post("/v2/leads/intake", requireScope("leads:write"), async (c) => {
      const body = await parseBody(c, IntakeBody);
      const result = await ingestLead(c.var.deps, c.var.auth.orgId, body);
      return c.json(result, result.duplicate ? 200 : 201);
    })
    .get("/v2/leads/dedupe/review", requireScope("leads:read"), async (c) => {
      const items = await listDedupeReviewQueue(c.var.deps, c.var.auth.orgId);
      return c.json({ items });
    })
    .post("/v2/leads/dedupe/review/:id/resolve", requireScope("leads:write"), async (c) => {
      const body = await parseBody(c, ResolveDedupeBody);
      const result = await resolveDedupeReview(c.var.deps, {
        orgId: c.var.auth.orgId,
        outcomeId: c.req.param("id"),
        resolution: body.resolution,
        resolvedBy: c.var.auth.userId,
      });
      return c.json(result);
    })
    .get("/v2/leads/rules", requireScope("leads:read"), async (c) => {
      const rules = await listAssignmentRules(c.var.deps, c.var.auth.orgId);
      return c.json({ rules });
    })
    .post("/v2/leads/rules", requireScope("leads:write"), async (c) => {
      const body = await parseBody(c, AssignmentRuleBody);
      const created = await createAssignmentRule(c.var.deps, {
        orgId: c.var.auth.orgId,
        ...body,
      });
      return c.json(created, 201);
    })
    .get("/v2/leads/contacts/:id/consents", requireScope("contacts:read"), async (c) => {
      const contactId = c.req.param("id");
      const contact = await c.var.deps.db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.orgId, c.var.auth.orgId),
            eq(contacts.id, contactId),
            isNull(contacts.deletedAt),
          ),
        )
        .get();
      if (!contact) throw notFound("Contact");

      const consents = await listContactConsents(c.var.deps, c.var.auth.orgId, contactId);
      return c.json({ consents });
    })
    .post("/v2/leads/contacts/:id/consents", requireScope("contacts:write"), async (c) => {
      const contactId = c.req.param("id");
      const contact = await c.var.deps.db
        .select({ id: contacts.id })
        .from(contacts)
        .where(
          and(
            eq(contacts.orgId, c.var.auth.orgId),
            eq(contacts.id, contactId),
            isNull(contacts.deletedAt),
          ),
        )
        .get();
      if (!contact) throw notFound("Contact");

      const body = await parseBody(c, RecordConsentBody);
      const consent = await recordConsent(c.var.deps, {
        orgId: c.var.auth.orgId,
        contactId,
        channel: body.channel,
        status: body.status,
        method: body.method,
        sourceRef: body.sourceRef ?? null,
        supersedesConsentId: body.supersedesConsentId ?? null,
        recordedBy: c.var.auth.userId,
      });
      return c.json({ consent }, 201);
    })
    .put("/v2/leads/consents/:id", () => refuseConsentMutation())
    .patch("/v2/leads/consents/:id", () => refuseConsentMutation())
    .delete("/v2/leads/consents/:id", () => refuseConsentMutation())
    .get("/v2/leads/:id", requireScope("leads:read"), async (c) => {
      const leadId = c.req.param("id");
      const row = await c.var.deps.db
        .select()
        .from(contacts)
        .where(
          and(
            eq(contacts.orgId, c.var.auth.orgId),
            eq(contacts.id, leadId),
            isNull(contacts.deletedAt),
            leadMembershipSql(c.var.auth.orgId),
          ),
        )
        .get();
      if (!row) throw notFound("Lead");
      return c.json({
        lead: {
          id: row.id,
          name: row.name,
          email: row.email,
          phone: row.phone,
          phoneE164: row.phoneE164,
          whatsappId: row.whatsappId,
          leadState: row.leadState,
          leadStatus: row.leadStatus,
          leadSource: row.leadSource,
          ownerUserId: row.ownerUserId,
          canonicalContactId: row.canonicalContactId,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      });
    })
    // ------------------------------------------------------------------ Sequences & Outreach
    .get("/v2/sequences", requireScope("sequences:read"), async (c) => {
      const sequences = await listSequences(c.var.deps, c.var.auth.orgId);
      return c.json({ sequences });
    })
    .post("/v2/sequences/:id/enroll", requireScope("sequences:write"), async (c) => {
      const body = await parseBody(c, EnrollBody);
      const res = await enrollContactInSequence(c.var.deps, {
        orgId: c.var.auth.orgId,
        sequenceId: c.req.param("id"),
        contactId: body.contactId,
        enrolledBy: c.var.auth.userId,
      });
      return c.json(res, 201);
    })
    .post("/v2/sequences/:id/pause", requireScope("sequences:write"), async (c) => {
      const res = await pauseSequence(c.var.deps, c.var.auth.orgId, c.req.param("id"));
      return c.json(res);
    })
    .post("/v2/sequences/:id/resume", requireScope("sequences:write"), async (c) => {
      const res = await resumeSequence(c.var.deps, c.var.auth.orgId, c.req.param("id"));
      return c.json(res);
    })
    .post("/v2/outreach/send", requireScope("sequences:write"), async (c) => {
      const body = await parseBody(c, OutreachSendBody);
      if (!body.requestId) {
        throw badRequest("requestId is required.");
      }
      const res = await sendOmnichannelOutreach(c.var.deps, {
        orgId: c.var.auth.orgId,
        requestId: body.requestId,
        contactId: body.contactId,
        channel: body.channel,
        body: body.body,
        subject: body.subject,
        senderUserId: c.var.auth.userId,
        senderName: body.senderName ?? c.var.auth.name,
        assetId: body.assetId,
        humanInitiated: body.humanInitiated,
      });
      return c.json(res, res.duplicate ? 200 : 201);
    });
}
