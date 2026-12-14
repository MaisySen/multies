/**
 * CRM Leads v2 routes (feature flag: crmLeadsV2).
 *   Authenticated, mounted at /api/crm/leads:
 *     POST   /intake
 *     GET    /dedupe/review
 *     POST   /dedupe/review/:id/resolve
 *     GET    /duty
 *     PUT    /duty
 *     GET    /rules
 *     POST   /rules
 *     DELETE /rules/:id
 *     GET    /contacts/:contactId/consents
 *     POST   /contacts/:contactId/consents
 *     PUT    /consents/:id (405 refused)
 *     PATCH  /consents/:id (405 refused)
 *     DELETE /consents/:id (405 refused)
 *     GET    /contacts/:contactId/timeline
 *     GET    /groups
 *     POST   /groups
 *     DELETE /groups/:id
 *     GET    /contacts/:contactId/groups
 *     POST   /contacts/:contactId/groups/:groupId
 *     DELETE /contacts/:contactId/groups/:groupId
 *     GET    /custom-fields
 *     POST   /custom-fields
 *     DELETE /custom-fields/:id
 *     PUT    /contacts/:contactId/custom-fields/:fieldId
 *     GET    /contacts/:contactId/custom-fields
 *     GET    /stages
 *     PUT    /stages
 *     DELETE /stages/:id
 *     PUT    /contacts/:contactId/status
 *     POST   /import/preview
 *     POST   /import/commit
 *     POST   /adapters/email-parse
 *
 *   Public webhooks, mounted at /api/webhooks/leads:
 *     POST   /meta/:orgId
 *     POST   /google/:orgId
 *     POST   /tiktok/:orgId
 *     POST   /hook/:orgId/:hookId
 */
import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { AppEnv } from "../context";
import { organizations } from "../db/schema";
import { HttpError, badRequest, notFound } from "../lib/errors";
import { parseBody, requireAuth } from "../middleware";
import { flagOnForOwner, flagOnNow } from "../services/console/flag-gate";
import {
  createAssignmentRule,
  deleteAssignmentRule,
  listAssignmentRules,
  listMemberDutyStatuses,
  setMemberDutyStatus,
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
import {
  assignContactGroup,
  createCustomField,
  createGroup,
  deleteCustomField,
  deleteGroup,
  deleteLeadStage,
  getCustomFieldValues,
  listContactGroups,
  listCustomFields,
  listGroups,
  listLeadStages,
  removeContactGroup,
  setContactLeadStatus,
  setCustomFieldValue,
  upsertLeadStage,
} from "../services/crm/metadata";
import { listContactTimelineEvents } from "../services/crm/timeline";
import {
  commitContactsImport,
  ingestExternalAdLead,
  ingestForwardedLeadEmail,
  ingestMetaLeadgenWebhook,
  ingestSmartHookPayload,
  parseForwardedLeadEmail,
  previewContactsImport,
} from "../services/crm/adapters";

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

const WorkingHoursSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).max(7),
  startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(1).max(24),
});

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

const DutyBody = z.object({
  userId: z.string().min(1).max(80).optional(),
  onDuty: z.boolean(),
  subteamId: z.string().max(80).nullable().optional(),
  timezone: z.string().min(1).max(80).optional(),
  workingHours: WorkingHoursSchema.nullable().optional(),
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

const GroupBody = z.object({
  name: z.string().trim().min(1).max(80),
  color: z.string().max(16).optional(),
});

const CustomFieldBody = z.object({
  entityType: z.enum(["contact", "deal"]).optional(),
  key: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(100),
  fieldType: z.enum(["text", "number", "date", "select", "boolean"]).optional(),
  options: z.array(z.string().max(120)).max(100).optional(),
  position: z.number().int().min(0).max(10_000).optional(),
});

const CustomFieldValueBody = z.object({
  value: z.unknown(),
});

const LeadStageBody = z.object({
  id: z.string().max(80).optional(),
  key: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(80),
  color: z.string().max(16).optional(),
  position: z.number().int().min(0).max(10_000).optional(),
  isDefault: z.boolean().optional(),
});

const ContactStatusBody = z.object({
  leadStatus: z.string().trim().min(1).max(64),
});

const ImportBody = z.object({
  format: z.enum(["csv", "vcard"]),
  content: z.string().max(2_000_000),
  defaultCountryCode: z.string().max(6).optional(),
  batchId: z.string().max(80).optional(),
});

const EmailParseBody = z.object({
  subject: z.string().max(500).default(""),
  text: z.string().max(100_000),
  from: z.string().max(320).optional(),
  messageId: z.string().max(200).optional(),
  defaultCountryCode: z.string().max(6).optional(),
  ingest: z.boolean().optional(),
});

async function assertOrgExistsAndEnabled(c: Context<AppEnv>, orgId: string): Promise<void> {
  if (!orgId) throw notFound("Workspace");
  const org = await c.var.deps.db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .get();
  if (!org) throw notFound("Workspace");
  const enabled = await flagOnForOwner(c, "crmLeadsV2", async () => orgId);
  if (!enabled) throw notFound("Webhook");
}

async function readJsonObjectBody(c: Context<AppEnv>): Promise<{ rawBody: string; parsed: Record<string, unknown> }> {
  const rawBody = await c.req.text();
  if (!rawBody.trim()) return { rawBody: "{}", parsed: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "bad_json", "Malformed JSON body.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw badRequest("Webhook payload must be a JSON object.");
  }
  return { rawBody, parsed: parsed as Record<string, unknown> };
}

export function crmLeadsRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .use("*", async (c, next) => {
      if (!flagOnNow(c, "crmLeadsV2")) throw notFound("Page");
      await next();
    })
    .post("/intake", async (c) => {
      const body = await parseBody(c, IntakeBody);
      const result = await ingestLead(c.var.deps, c.var.auth.orgId, body);
      return c.json(result, result.duplicate ? 200 : 201);
    })
    .get("/dedupe/review", async (c) => {
      const items = await listDedupeReviewQueue(c.var.deps, c.var.auth.orgId);
      return c.json({ items });
    })
    .post("/dedupe/review/:id/resolve", async (c) => {
      const body = await parseBody(c, ResolveDedupeBody);
      const result = await resolveDedupeReview(c.var.deps, {
        orgId: c.var.auth.orgId,
        outcomeId: c.req.param("id"),
        resolution: body.resolution,
        resolvedBy: c.var.auth.userId,
      });
      return c.json(result);
    })
    .get("/duty", async (c) => {
      const members = await listMemberDutyStatuses(c.var.deps, c.var.auth.orgId);
      return c.json({ members });
    })
    .put("/duty", async (c) => {
      const body = await parseBody(c, DutyBody);
      const result = await setMemberDutyStatus(c.var.deps, {
        orgId: c.var.auth.orgId,
        userId: body.userId ?? c.var.auth.userId,
        onDuty: body.onDuty,
        subteamId: body.subteamId,
        timezone: body.timezone,
        workingHours: body.workingHours,
      });
      return c.json(result);
    })
    .get("/rules", async (c) => {
      const rules = await listAssignmentRules(c.var.deps, c.var.auth.orgId);
      return c.json({ rules });
    })
    .post("/rules", async (c) => {
      const body = await parseBody(c, AssignmentRuleBody);
      const created = await createAssignmentRule(c.var.deps, {
        orgId: c.var.auth.orgId,
        ...body,
      });
      return c.json(created, 201);
    })
    .delete("/rules/:id", async (c) => {
      const res = await deleteAssignmentRule(c.var.deps, c.var.auth.orgId, c.req.param("id"));
      return c.json(res);
    })
    .get("/contacts/:contactId/consents", async (c) => {
      const consents = await listContactConsents(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
      );
      return c.json({ consents });
    })
    .post("/contacts/:contactId/consents", async (c) => {
      const body = await parseBody(c, RecordConsentBody);
      const consent = await recordConsent(c.var.deps, {
        orgId: c.var.auth.orgId,
        contactId: c.req.param("contactId"),
        channel: body.channel,
        status: body.status,
        method: body.method,
        sourceRef: body.sourceRef ?? null,
        supersedesConsentId: body.supersedesConsentId ?? null,
        recordedBy: c.var.auth.userId,
      });
      return c.json({ consent }, 201);
    })
    .put("/consents/:id", () => refuseConsentMutation())
    .patch("/consents/:id", () => refuseConsentMutation())
    .delete("/consents/:id", () => refuseConsentMutation())
    .get("/contacts/:contactId/timeline", async (c) => {
      const limitRaw = Number(c.req.query("limit"));
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 100;
      const events = await listContactTimelineEvents(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
        limit,
      );
      return c.json({ events });
    })
    .get("/groups", async (c) => {
      const groups = await listGroups(c.var.deps, c.var.auth.orgId);
      return c.json({ groups });
    })
    .post("/groups", async (c) => {
      const body = await parseBody(c, GroupBody);
      const group = await createGroup(c.var.deps, c.var.auth.orgId, body);
      return c.json({ group }, 201);
    })
    .delete("/groups/:id", async (c) => {
      const res = await deleteGroup(c.var.deps, c.var.auth.orgId, c.req.param("id"));
      return c.json(res);
    })
    .get("/contacts/:contactId/groups", async (c) => {
      const groups = await listContactGroups(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
      );
      return c.json({ groups });
    })
    .post("/contacts/:contactId/groups/:groupId", async (c) => {
      const assignment = await assignContactGroup(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
        c.req.param("groupId"),
      );
      return c.json(assignment, 201);
    })
    .delete("/contacts/:contactId/groups/:groupId", async (c) => {
      const res = await removeContactGroup(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
        c.req.param("groupId"),
      );
      return c.json(res);
    })
    .get("/custom-fields", async (c) => {
      const rawType = c.req.query("entityType");
      const entityType = rawType === "contact" || rawType === "deal" ? rawType : undefined;
      const fields = await listCustomFields(c.var.deps, c.var.auth.orgId, entityType);
      return c.json({ fields });
    })
    .post("/custom-fields", async (c) => {
      const body = await parseBody(c, CustomFieldBody);
      const field = await createCustomField(c.var.deps, c.var.auth.orgId, body);
      return c.json({ field }, 201);
    })
    .delete("/custom-fields/:id", async (c) => {
      const res = await deleteCustomField(c.var.deps, c.var.auth.orgId, c.req.param("id"));
      return c.json(res);
    })
    .put("/contacts/:contactId/custom-fields/:fieldId", async (c) => {
      const body = await parseBody(c, CustomFieldValueBody);
      const value = await setCustomFieldValue(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
        c.req.param("fieldId"),
        body.value,
      );
      return c.json({ value });
    })
    .get("/contacts/:contactId/custom-fields", async (c) => {
      const values = await getCustomFieldValues(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
        "contact",
      );
      return c.json({ values });
    })
    .get("/stages", async (c) => {
      const stages = await listLeadStages(c.var.deps, c.var.auth.orgId);
      return c.json({ stages });
    })
    .put("/stages", async (c) => {
      const body = await parseBody(c, LeadStageBody);
      const stage = await upsertLeadStage(c.var.deps, c.var.auth.orgId, body);
      return c.json({ stage });
    })
    .delete("/stages/:id", async (c) => {
      const res = await deleteLeadStage(c.var.deps, c.var.auth.orgId, c.req.param("id"));
      return c.json(res);
    })
    .put("/contacts/:contactId/status", async (c) => {
      const body = await parseBody(c, ContactStatusBody);
      const res = await setContactLeadStatus(
        c.var.deps,
        c.var.auth.orgId,
        c.req.param("contactId"),
        body.leadStatus,
        c.var.auth.userId,
      );
      return c.json(res);
    })
    .post("/import/preview", async (c) => {
      const body = await parseBody(c, ImportBody);
      const preview = await previewContactsImport(c.var.deps, c.var.auth.orgId, body);
      return c.json(preview);
    })
    .post("/import/commit", async (c) => {
      const body = await parseBody(c, ImportBody);
      const result = await commitContactsImport(c.var.deps, c.var.auth.orgId, body);
      return c.json(result, 201);
    })
    .post("/adapters/email-parse", async (c) => {
      const body = await parseBody(c, EmailParseBody);
      if (body.ingest) {
        const res = await ingestForwardedLeadEmail(c.var.deps, c.var.auth.orgId, body);
        return c.json(res, res.lead.duplicate ? 200 : 201);
      }
      return c.json({ parsed: parseForwardedLeadEmail(body) });
    });
}

export function crmLeadsPublicRoutes() {
  return new Hono<AppEnv>()
    .post("/meta/:orgId", async (c) => {
      const orgId = c.req.param("orgId");
      await assertOrgExistsAndEnabled(c, orgId);
      const { rawBody, parsed } = await readJsonObjectBody(c);
      const signatureHeader =
        c.req.header("x-hub-signature-256") ?? c.req.header("x-hub-signature");
      const appSecret = c.var.deps.config.channels.meta?.appSecret;
      const result = await ingestMetaLeadgenWebhook(c.var.deps, {
        orgId,
        rawBody,
        signatureHeader,
        appSecret,
        payload: parsed,
      });
      return c.json(result, 200);
    })
    .post("/google/:orgId", async (c) => {
      const orgId = c.req.param("orgId");
      await assertOrgExistsAndEnabled(c, orgId);
      const { parsed } = await readJsonObjectBody(c);
      const result = await ingestExternalAdLead(c.var.deps, {
        orgId,
        source: "google_ads",
        payload: parsed,
      });
      return c.json(result, result.duplicate ? 200 : 201);
    })
    .post("/tiktok/:orgId", async (c) => {
      const orgId = c.req.param("orgId");
      await assertOrgExistsAndEnabled(c, orgId);
      const { parsed } = await readJsonObjectBody(c);
      const result = await ingestExternalAdLead(c.var.deps, {
        orgId,
        source: "tiktok_leads",
        payload: parsed,
      });
      return c.json(result, result.duplicate ? 200 : 201);
    })
    .post("/hook/:orgId/:hookId", async (c) => {
      const orgId = c.req.param("orgId");
      const hookId = c.req.param("hookId");
      await assertOrgExistsAndEnabled(c, orgId);
      const { parsed } = await readJsonObjectBody(c);
      const fieldMapRaw = parsed._fieldMap;
      const fieldMap =
        fieldMapRaw && typeof fieldMapRaw === "object" && !Array.isArray(fieldMapRaw)
          ? Object.fromEntries(
              Object.entries(fieldMapRaw as Record<string, unknown>).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            )
          : undefined;
      const result = await ingestSmartHookPayload(c.var.deps, {
        orgId,
        hookId,
        payload: parsed,
        fieldMap,
      });
      return c.json(result, result.duplicate ? 200 : 201);
    });
}
