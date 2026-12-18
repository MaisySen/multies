/**
 * CRM Leads v2 routes (feature flag: crmLeadsV2).
 *   Authenticated, mounted at /api/crm/leads:
 *     GET    /contacts
 *     GET    /export.csv
 *     GET    /activity
 *     GET    /activity.csv
 *     POST   /intake
 *     GET    /dedupe/review
 *     POST   /dedupe/review/:id/resolve
 *     GET    /duty
 *     PUT    /duty
 *     GET    /rules
 *     POST   /rules
 *     DELETE /rules/:id
 *     GET    /contacts/:contactId/assignment
 *     POST   /contacts/:contactId/assign
 *     POST   /contacts/:contactId/handoff-phone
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
import { and, asc, desc, eq, gte, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { AppEnv, Deps } from "../context";
import {
  companies,
  contactGroups,
  contacts,
  contactTimelineEvents,
  crmCustomValues,
  crmGroups,
  organizations,
  pushDevices,
  users,
  webPushSubscriptions,
} from "../db/schema";
import { HttpError, badRequest, notFound } from "../lib/errors";
import { containsAny } from "../lib/like-search";
import { inChunks, inIds, notInIds } from "../lib/sql-chunks";
import { parseBody, requireAuth } from "../middleware";
import { flagOnForOwner, flagOnNow } from "../services/console/flag-gate";
import {
  createAssignmentRule,
  deleteAssignmentRule,
  getContactAssignmentInfo,
  listAssignmentRules,
  listMemberDutyStatuses,
  reassignLeadManually,
  setMemberDutyStatus,
} from "../services/crm/assignment";
import { presentContact, promoteContactToLead } from "../services/suite/contacts";
import { pushToUsers } from "../services/suite/push";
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
import {
  assignContactGroup,
  bulkLeadAction,
  createCustomField,
  createGroup,
  deleteCustomField,
  deleteGroup,
  deleteLeadStage,
  getContactRawLeadEvents,
  getContactSharedContent,
  getCrmAutomationSettings,
  getCustomFieldValues,
  getLeadStatsBySource,
  listContactGroups,
  listCustomFields,
  listGroups,
  listLeadStages,
  logContactActivity,
  removeContactGroup,
  setContactFollowUp,
  setContactLeadStatus,
  setCustomFieldValue,
  updateCrmAutomationSettings,
  upsertLeadStage,
} from "../services/crm/metadata";
import {
  listContactTimelineEvents,
  updateManualTimelineEvent,
} from "../services/crm/timeline";
import {
  createKeywordRule,
  deleteKeywordRule,
  listKeywordRules,
  updateKeywordRule,
} from "../services/crm/keyword-rules";
import {
  backfillLeadsFromProvider,
  commitContactsImport,
  getLeadSourcesOAuthStatus,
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
  displayName: z.string().max(120).nullable().optional(),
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

const ContactFollowUpBody = z.object({
  followUpAt: z.string().datetime().nullable(),
  note: z.string().max(1000).optional(),
});

const ContactActivityBody = z.object({
  kind: z.enum(["note", "meeting", "whatsapp", "call", "email"]),
  summary: z.string().trim().min(1).max(5000),
  followUpAt: z.string().datetime().nullable().optional(),
});

const PatchLeadContactBody = z.object({
  name: z.string().max(200).optional(),
  displayName: z.string().max(120).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  title: z.string().max(160).nullable().optional(),
  notes: z.string().max(20_000).optional(),
});

const PatchTimelineEventBody = z.object({
  title: z.string().max(200).optional(),
  summary: z.string().max(5000).optional(),
  notes: z.string().max(5000).optional(),
  outcome: z.string().max(80).optional(),
  durationSec: z.number().int().min(0).max(86_400).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const KeywordRuleBody = z.object({
  name: z.string().trim().min(1).max(160),
  keywords: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  matchMode: z.enum(["contains", "exact", "starts_with"]).optional(),
  templateId: z.string().max(80).nullable().optional(),
  assetId: z.string().max(80).nullable().optional(),
  sequenceId: z.string().max(80).nullable().optional(),
  assignSubteamId: z.string().max(80).nullable().optional(),
  enabled: z.boolean().optional(),
});

const UpdateKeywordRuleBody = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  keywords: z.array(z.string().trim().min(1).max(120)).min(1).max(50).optional(),
  matchMode: z.enum(["contains", "exact", "starts_with"]).optional(),
  templateId: z.string().max(80).nullable().optional(),
  assetId: z.string().max(80).nullable().optional(),
  sequenceId: z.string().max(80).nullable().optional(),
  assignSubteamId: z.string().max(80).nullable().optional(),
  enabled: z.boolean().optional(),
});

const BackfillCandidateSchema = z.object({
  externalEventId: z.string().max(200).optional(),
  name: z.string().max(200).optional(),
  displayName: z.string().max(120).nullable().optional(),
  email: z.string().max(320).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  notes: z.string().max(20_000).optional(),
  sourceRef: z.string().max(200).nullable().optional(),
  receivedAt: z.union([z.number().finite(), z.string().max(80)]).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const SourcesBackfillBody = z.object({
  provider: z.enum(["meta", "linkedin", "tiktok", "google_ads"]),
  pastHours: z.union([z.literal(24), z.literal(72), z.literal(168)]),
  dryRun: z.boolean().optional(),
  sampleLeads: z.array(BackfillCandidateSchema).max(500).optional(),
});

const AssignContactBody = z.object({
  ownerUserId: z.string().trim().min(1).max(80),
  reason: z.string().trim().max(200).optional(),
});

const BulkLeadActionBody = z.object({
  contactIds: z.array(z.string().trim().min(1).max(80)).min(1).max(200),
  action: z.enum([
    "reassign",
    "round_robin_reassign",
    "mark_contacted",
    "mark_uncontacted",
    "add_group",
    "enroll_sequence",
    "archive",
  ]),
  ownerUserId: z.string().trim().min(1).max(80).optional(),
  groupId: z.string().trim().min(1).max(80).optional(),
  sequenceId: z.string().trim().min(1).max(80).optional(),
});

const AutomationSettingsPatchBody = z.object({
  autoUnmarkOnSend: z.boolean().optional(),
  autoNextStepDays: z.number().int().min(1).max(365).nullable().optional(),
  sequenceBreakCriteria: z
    .object({
      onReply: z.boolean().optional(),
      onStageChange: z.boolean().optional(),
      onDealWon: z.boolean().optional(),
    })
    .optional(),
  autoResponder: z
    .object({
      enabled: z.boolean().optional(),
      channel: z.enum(["whatsapp", "email", "ai_draft"]).optional(),
      templateId: z.string().max(80).nullable().optional(),
      assetId: z.string().max(80).nullable().optional(),
      sequenceId: z.string().max(80).nullable().optional(),
    })
    .optional(),
  aiQualifier: z
    .object({
      enabled: z.boolean().optional(),
      welcomeMessage: z.string().max(600).optional(),
      questions: z.array(z.string().max(240)).max(10).optional(),
      instructions: z.string().max(1500).optional(),
      handoverRule: z.string().max(400).optional(),
    })
    .optional(),
});

function csvSafeCell(raw: unknown): string {
  let s = raw == null ? "" : String(raw);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function parseQueryDate(raw: string | undefined): Date | null {
  if (!raw?.trim()) return null;
  const ms = Date.parse(raw.trim());
  return Number.isNaN(ms) ? null : new Date(ms);
}

function parseMetadataSafe(raw: string): Record<string, unknown> {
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

async function queryFilteredLeads(
  deps: Deps,
  orgId: string,
  currentUserId: string,
  query: {
    contactId?: string;
    tab?: string;
    q?: string;
    source?: string;
    stage?: string;
    groupId?: string;
    ownerUserId?: string;
    contactedStatus?: string;
    dateFrom?: string;
    dateTo?: string;
    followUpFrom?: string;
    followUpTo?: string;
    customFieldId?: string;
    customFieldValue?: string;
    sort?: string;
    limit?: number;
  },
  maxLimit = 500,
) {
  const conds: SQL[] = [
    eq(contacts.orgId, orgId),
    isNull(contacts.deletedAt),
    leadMembershipSql(orgId),
  ];

  if (query.contactId) conds.push(eq(contacts.id, query.contactId));

  const tab = query.tab?.trim() || "all";
  if (tab === "uncontacted") {
    conds.push(isNull(contacts.firstResponseAt));
    const notContacted = notInIds(contacts.leadState, ["CONTACTED", "ENGAGED"]);
    if (notContacted) conds.push(notContacted);
  } else if (tab === "follow_ups") {
    conds.push(isNotNull(contacts.followUpAt));
  } else if (tab === "recently_viewed") {
    conds.push(isNotNull(contacts.lastViewedContentAt));
  }

  const qText = query.q?.trim();
  if (qText) {
    conds.push(
      containsAny(
        [
          contacts.name,
          contacts.displayName,
          contacts.email,
          contacts.phone,
          contacts.phoneE164,
          contacts.notes,
        ],
        qText,
      ),
    );
  }

  const source = query.source?.trim();
  if (source) {
    conds.push(or(eq(contacts.leadSource, source), sql`${contacts.source} = ${source}`)!);
  }

  const stage = query.stage?.trim();
  if (stage) {
    conds.push(eq(contacts.leadStatus, stage));
  }

  const groupId = query.groupId?.trim();
  if (groupId) {
    conds.push(
      sql`exists (select 1 from ${contactGroups} where ${contactGroups.orgId} = ${orgId} and ${contactGroups.contactId} = ${contacts.id} and ${contactGroups.groupId} = ${groupId})`,
    );
  }

  const customFieldId = query.customFieldId?.trim();
  const customFieldValue = query.customFieldValue?.trim();
  if (customFieldId) {
    if (customFieldValue) {
      const needle = `%${customFieldValue.toLowerCase()}%`;
      conds.push(
        sql`exists (select 1 from ${crmCustomValues} where ${crmCustomValues.orgId} = ${orgId} and ${crmCustomValues.entityId} = ${contacts.id} and ${crmCustomValues.fieldId} = ${customFieldId} and lower(${crmCustomValues.valueJson}) like ${needle})`,
      );
    } else {
      conds.push(
        sql`exists (select 1 from ${crmCustomValues} where ${crmCustomValues.orgId} = ${orgId} and ${crmCustomValues.entityId} = ${contacts.id} and ${crmCustomValues.fieldId} = ${customFieldId})`,
      );
    }
  }

  const ownerUserId = query.ownerUserId?.trim();
  if (ownerUserId) {
    if (ownerUserId === "unassigned") {
      conds.push(isNull(contacts.ownerUserId));
    } else if (ownerUserId === "me") {
      conds.push(eq(contacts.ownerUserId, currentUserId));
    } else {
      conds.push(eq(contacts.ownerUserId, ownerUserId));
    }
  }

  const contactedStatus = query.contactedStatus?.trim();
  if (contactedStatus === "contacted") {
    conds.push(
      or(isNotNull(contacts.firstResponseAt), inIds(contacts.leadState, ["CONTACTED", "ENGAGED"]))!,
    );
  } else if (contactedStatus === "uncontacted") {
    conds.push(isNull(contacts.firstResponseAt));
    const notContacted = notInIds(contacts.leadState, ["CONTACTED", "ENGAGED"]);
    if (notContacted) conds.push(notContacted);
  }

  const dateFrom = parseQueryDate(query.dateFrom);
  if (dateFrom) conds.push(gte(contacts.createdAt, dateFrom));
  const dateTo = parseQueryDate(query.dateTo);
  if (dateTo) conds.push(lte(contacts.createdAt, dateTo));

  const followUpFrom = parseQueryDate(query.followUpFrom);
  if (followUpFrom) conds.push(gte(contacts.followUpAt, followUpFrom));
  const followUpTo = parseQueryDate(query.followUpTo);
  if (followUpTo) conds.push(lte(contacts.followUpAt, followUpTo));

  const explicitSort = query.sort?.trim();
  const effectiveSort =
    explicitSort ||
    (tab === "recently_viewed"
      ? "recently_viewed"
      : tab === "follow_ups"
        ? "follow_up"
        : "newest");

  const orderByClauses =
    effectiveSort === "last_activity"
      ? [
          sql`coalesce(${contacts.lastContactAt}, ${contacts.updatedAt}, ${contacts.createdAt}) desc`,
          desc(contacts.createdAt),
        ]
      : effectiveSort === "follow_up"
        ? [
            sql`case when ${contacts.followUpAt} is null then 1 else 0 end asc`,
            asc(contacts.followUpAt),
            desc(contacts.createdAt),
          ]
        : effectiveSort === "name"
          ? [sql`lower(${contacts.name}) asc`, desc(contacts.createdAt)]
          : effectiveSort === "recently_viewed"
            ? [desc(contacts.lastViewedContentAt), desc(contacts.createdAt)]
            : [desc(contacts.createdAt)];

  const rawLimit = query.limit;
  const limit = Math.max(
    1,
    Math.min(rawLimit !== undefined && Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 200, maxLimit),
  );

  const whereClause = and(...conds);
  const [rows, totalRow] = await Promise.all([
    deps.db
      .select({ c: contacts, co: companies })
      .from(contacts)
      .leftJoin(companies, eq(companies.id, contacts.companyId))
      .where(whereClause)
      .orderBy(...orderByClauses)
      .limit(limit),
    deps.db.select({ n: sql<number>`count(*)` }).from(contacts).where(whereClause).get(),
  ]);

  const ids = rows.map((r) => r.c.id);
  const groupsByContact = new Map<string, Array<{ id: string; name: string; color: string }>>();
  if (ids.length > 0) {
    const groupRows = await inChunks(ids, (chunk) =>
      deps.db
        .select({
          contactId: contactGroups.contactId,
          id: crmGroups.id,
          name: crmGroups.name,
          color: crmGroups.color,
        })
        .from(contactGroups)
        .innerJoin(crmGroups, eq(contactGroups.groupId, crmGroups.id))
        .where(and(eq(contactGroups.orgId, orgId), inIds(contactGroups.contactId, chunk)))
        .orderBy(asc(crmGroups.name)),
    );
    for (const g of groupRows) {
      const list = groupsByContact.get(g.contactId) ?? [];
      list.push({ id: g.id, name: g.name, color: g.color });
      groupsByContact.set(g.contactId, list);
    }
  }

  return {
    contacts: rows.map((r) => ({
      ...presentContact(r.c, r.co),
      groups: groupsByContact.get(r.c.id) ?? [],
    })),
    total: Number(totalRow?.n ?? rows.length),
  };
}

async function queryOrgActivity(
  deps: Deps,
  orgId: string,
  query: {
    kind?: string;
    dateFrom?: string;
    dateTo?: string;
    actorId?: string;
    limit?: number;
  },
  maxLimit = 500,
) {
  const conds: SQL[] = [eq(contactTimelineEvents.orgId, orgId)];

  const kindRaw = query.kind?.trim();
  if (kindRaw) {
    const kinds = kindRaw
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
    if (kinds.length === 1) {
      conds.push(eq(contactTimelineEvents.kind, kinds[0]!));
    } else if (kinds.length > 1) {
      conds.push(inIds(contactTimelineEvents.kind, kinds));
    }
  }

  const dateFrom = parseQueryDate(query.dateFrom);
  if (dateFrom) conds.push(gte(contactTimelineEvents.occurredAt, dateFrom));
  const dateTo = parseQueryDate(query.dateTo);
  if (dateTo) conds.push(lte(contactTimelineEvents.occurredAt, dateTo));

  const actorId = query.actorId?.trim();
  if (actorId) conds.push(eq(contactTimelineEvents.actorId, actorId));

  const rawLimit = query.limit;
  const limit = Math.max(
    1,
    Math.min(rawLimit !== undefined && Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 100, maxLimit),
  );

  const rows = await deps.db
    .select({
      event: contactTimelineEvents,
      contactName: contacts.name,
      contactPhone: contacts.phone,
      contactPhoneE164: contacts.phoneE164,
      contactEmail: contacts.email,
    })
    .from(contactTimelineEvents)
    .leftJoin(
      contacts,
      and(
        eq(contactTimelineEvents.contactId, contacts.id),
        eq(contactTimelineEvents.orgId, contacts.orgId),
      ),
    )
    .where(and(...conds))
    .orderBy(desc(contactTimelineEvents.occurredAt), desc(contactTimelineEvents.createdAt))
    .limit(limit);

  const actorIds = [
    ...new Set(rows.map((r) => r.event.actorId).filter((id): id is string => Boolean(id))),
  ];
  const actorMap = new Map<string, string>();
  if (actorIds.length > 0) {
    const actorRows = await inChunks(actorIds, (chunk) =>
      deps.db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inIds(users.id, chunk)),
    );
    for (const u of actorRows) {
      actorMap.set(u.id, u.name || u.email);
    }
  }

  return rows.map((r) => ({
    id: r.event.id,
    contactId: r.event.contactId,
    contactName: r.contactName ?? "",
    contactPhone: r.contactPhoneE164 ?? r.contactPhone ?? null,
    contactEmail: r.contactEmail ?? null,
    kind: r.event.kind,
    title: r.event.title,
    summary: r.event.summary,
    metadata: parseMetadataSafe(r.event.metadataJson),
    actorId: r.event.actorId ?? null,
    actorName: r.event.actorId ? (actorMap.get(r.event.actorId) ?? null) : null,
    occurredAt: r.event.occurredAt.toISOString(),
  }));
}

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

export function crmLeadsRoutes(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use("*", requireAuth);
  app.use("*", async (c, next) => {
    if (!flagOnNow(c, "crmLeadsV2")) throw notFound("Page");
    await next();
  });
  app.get("/contacts", async (c) => {
    const limitRaw = c.req.query("limit");
    const result = await queryFilteredLeads(
      c.var.deps,
      c.var.auth.orgId,
      c.var.auth.userId,
      {
        tab: c.req.query("tab"),
        q: c.req.query("q"),
        source: c.req.query("source"),
        stage: c.req.query("stage"),
        groupId: c.req.query("groupId"),
        ownerUserId: c.req.query("ownerUserId"),
        contactedStatus: c.req.query("contactedStatus"),
        dateFrom: c.req.query("dateFrom"),
        dateTo: c.req.query("dateTo"),
        followUpFrom: c.req.query("followUpFrom"),
        followUpTo: c.req.query("followUpTo"),
        customFieldId: c.req.query("customFieldId"),
        customFieldValue: c.req.query("customFieldValue"),
        sort: c.req.query("sort"),
        limit: limitRaw ? Number(limitRaw) : undefined,
      },
      500,
    );
    return c.json(result);
  });
  app.get("/contacts/:contactId", async (c) => {
    const { contacts: matches } = await queryFilteredLeads(
      c.var.deps, c.var.auth.orgId, c.var.auth.userId, { contactId: c.req.param("contactId"), limit: 1 },
    );
    if (!matches[0]) throw notFound("Lead");
    return c.json({ contact: matches[0] });
  });
  app.post("/contacts/:contactId/promote", async (c) => {
    return c.json(await promoteContactToLead(c.var.deps, c.var.auth, c.req.param("contactId")));
  });
  app.post("/contacts/bulk", async (c) => {
    const body = await parseBody(c, BulkLeadActionBody);
    const res = await bulkLeadAction(c.var.deps, c.var.auth.orgId, c.var.auth.userId, body);
    return c.json(res);
  });
  app.get("/contacts/:contactId/raw-events", async (c) => {
    const events = await getContactRawLeadEvents(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
    );
    return c.json({ events });
  });
  app.get("/contacts/:contactId/shared-content", async (c) => {
    const items = await getContactSharedContent(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
    );
    return c.json({ items });
  });
  app.get("/stats/by-source", async (c) => {
    const stats = await getLeadStatsBySource(c.var.deps, c.var.auth.orgId);
    return c.json(stats);
  });
  app.get("/automation-settings", async (c) => {
    const settings = await getCrmAutomationSettings(c.var.deps, c.var.auth.orgId);
    return c.json({ settings });
  });
  app.put("/automation-settings", async (c) => {
    const body = await parseBody(c, AutomationSettingsPatchBody);
    const settings = await updateCrmAutomationSettings(c.var.deps, c.var.auth.orgId, body);
    return c.json({ settings });
  });
  app.post("/webhooks/linkedin", async (c) => {
    const { parsed } = await readJsonObjectBody(c);
    const result = await ingestExternalAdLead(c.var.deps, {
      orgId: c.var.auth.orgId,
      source: "linkedin_lead_gen",
      payload: parsed,
    });
    return c.json(result, result.duplicate ? 200 : 201);
  });
  app.get("/export.csv", async (c) => {
    const limitRaw = c.req.query("limit");
    const result = await queryFilteredLeads(
      c.var.deps,
      c.var.auth.orgId,
      c.var.auth.userId,
      {
        tab: c.req.query("tab"),
        q: c.req.query("q"),
        source: c.req.query("source"),
        stage: c.req.query("stage"),
        groupId: c.req.query("groupId"),
        ownerUserId: c.req.query("ownerUserId"),
        contactedStatus: c.req.query("contactedStatus"),
        dateFrom: c.req.query("dateFrom"),
        dateTo: c.req.query("dateTo"),
        followUpFrom: c.req.query("followUpFrom"),
        followUpTo: c.req.query("followUpTo"),
        customFieldId: c.req.query("customFieldId"),
        customFieldValue: c.req.query("customFieldValue"),
        sort: c.req.query("sort"),
        limit: limitRaw ? Number(limitRaw) : 2000,
      },
      2000,
    );
    const header = [
      "Name",
      "Phone",
      "Email",
      "Stage",
      "Source",
      "State",
      "Follow Up",
      "Groups",
      "Notes",
      "Created At",
    ].join(",");
    const lines = result.contacts.map((lead) =>
      [
        lead.name,
        lead.phoneE164 ?? lead.phone ?? "",
        lead.email ?? "",
        lead.leadStatus ?? "",
        lead.leadSource ?? lead.source ?? "",
        lead.leadState ?? "",
        lead.followUpAt ?? "",
        lead.groups.map((g) => g.name).join("; "),
        lead.notes ?? "",
        lead.createdAt,
      ]
        .map(csvSafeCell)
        .join(","),
    );
    const csv = [header, ...lines].join("\r\n");
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="leads-export.csv"',
        "cache-control": "no-store",
      },
    });
  });
  app.get("/activity", async (c) => {
    const limitRaw = c.req.query("limit");
    const events = await queryOrgActivity(
      c.var.deps,
      c.var.auth.orgId,
      {
        kind: c.req.query("kind"),
        dateFrom: c.req.query("dateFrom"),
        dateTo: c.req.query("dateTo"),
        actorId: c.req.query("actorId"),
        limit: limitRaw ? Number(limitRaw) : undefined,
      },
      500,
    );
    return c.json({ events });
  });
  app.get("/activity.csv", async (c) => {
    const limitRaw = c.req.query("limit");
    const events = await queryOrgActivity(
      c.var.deps,
      c.var.auth.orgId,
      {
        kind: c.req.query("kind"),
        dateFrom: c.req.query("dateFrom"),
        dateTo: c.req.query("dateTo"),
        actorId: c.req.query("actorId"),
        limit: limitRaw ? Number(limitRaw) : 2000,
      },
      2000,
    );
    const header = [
      "Occurred At",
      "Kind",
      "Title",
      "Summary",
      "Contact Name",
      "Contact Phone",
      "Contact Email",
      "Actor",
    ].join(",");
    const lines = events.map((ev) =>
      [
        ev.occurredAt,
        ev.kind,
        ev.title,
        ev.summary,
        ev.contactName,
        ev.contactPhone ?? "",
        ev.contactEmail ?? "",
        ev.actorName ?? ev.actorId ?? "System",
      ]
        .map(csvSafeCell)
        .join(","),
    );
    const csv = [header, ...lines].join("\r\n");
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="lead-activity.csv"',
        "cache-control": "no-store",
      },
    });
  });
  app.get("/contacts/:contactId/assignment", async (c) => {
    const info = await getContactAssignmentInfo(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
    );
    return c.json(info);
  });
  app.post("/contacts/:contactId/assign", async (c) => {
    const body = await parseBody(c, AssignContactBody);
    const res = await reassignLeadManually(c.var.deps, {
      orgId: c.var.auth.orgId,
      contactId: c.req.param("contactId"),
      ownerUserId: body.ownerUserId,
      actorId: c.var.auth.userId,
      reason: body.reason,
    });
    return c.json(res);
  });
  app.post("/contacts/:contactId/handoff-phone", async (c) => {
    const contactId = c.req.param("contactId");
    const [contact] = await c.var.deps.db
      .select({
        id: contacts.id,
        name: contacts.name,
        phone: contacts.phone,
        phoneE164: contacts.phoneE164,
        email: contacts.email,
      })
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, c.var.auth.orgId),
          eq(contacts.id, contactId),
          isNull(contacts.deletedAt),
        ),
      )
      .limit(1);
    if (!contact) throw notFound("Contact");

    const leadLabel =
      contact.name?.trim() || contact.phoneE164 || contact.phone || contact.email || "Lead";
    const phoneLabel = contact.phoneE164 || contact.phone || "";
    const bodyText =
      phoneLabel && phoneLabel !== leadLabel ? `${leadLabel} (${phoneLabel})` : leadLabel;
    const url = `/app/leads?contact=${encodeURIComponent(contact.id)}`;

    let sent: number;
    try {
      const [devices, webSubs] = await Promise.all([
        c.var.deps.db
          .select({ token: pushDevices.token })
          .from(pushDevices)
          .where(
            and(
              eq(pushDevices.orgId, c.var.auth.orgId),
              eq(pushDevices.userId, c.var.auth.userId),
            ),
          ),
        c.var.deps.db
          .select({ id: webPushSubscriptions.id })
          .from(webPushSubscriptions)
          .where(
            and(
              eq(webPushSubscriptions.orgId, c.var.auth.orgId),
              eq(webPushSubscriptions.userId, c.var.auth.userId),
            ),
          ),
      ]);
      await pushToUsers(c.var.deps, c.var.auth.orgId, [c.var.auth.userId], {
        type: "lead.handoff",
        id: contact.id,
        title: `Open lead on phone: ${bodyText}`,
      });
      sent = devices.length + webSubs.length;
    } catch {
      sent = 0;
    }

    return c.json({ ok: true, sent, url, title: "Open lead on phone", body: bodyText });
  });
  app.post("/intake", async (c) => {
    const body = await parseBody(c, IntakeBody);
    const result = await ingestLead(c.var.deps, c.var.auth.orgId, body);
    return c.json(result, result.duplicate ? 200 : 201);
  });
  app.get("/dedupe/review", async (c) => {
    const items = await listDedupeReviewQueue(c.var.deps, c.var.auth.orgId);
    return c.json({ items });
  });
  app.post("/dedupe/review/:id/resolve", async (c) => {
    const body = await parseBody(c, ResolveDedupeBody);
    const result = await resolveDedupeReview(c.var.deps, {
      orgId: c.var.auth.orgId,
      outcomeId: c.req.param("id"),
      resolution: body.resolution,
      resolvedBy: c.var.auth.userId,
    });
    return c.json(result);
  });
  app.get("/duty", async (c) => {
    const members = await listMemberDutyStatuses(c.var.deps, c.var.auth.orgId);
    return c.json({ members });
  });
  app.put("/duty", async (c) => {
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
  });
  app.get("/rules", async (c) => {
    const rules = await listAssignmentRules(c.var.deps, c.var.auth.orgId);
    return c.json({ rules });
  });
  app.post("/rules", async (c) => {
    const body = await parseBody(c, AssignmentRuleBody);
    const created = await createAssignmentRule(c.var.deps, {
      orgId: c.var.auth.orgId,
      ...body,
    });
    return c.json(created, 201);
  });
  app.delete("/rules/:id", async (c) => {
    const res = await deleteAssignmentRule(c.var.deps, c.var.auth.orgId, c.req.param("id"));
    return c.json(res);
  });
  app.get("/contacts/:contactId/consents", async (c) => {
    const consents = await listContactConsents(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
    );
    return c.json({ consents });
  });
  app.post("/contacts/:contactId/consents", async (c) => {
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
  });
  app.put("/consents/:id", () => refuseConsentMutation());
  app.patch("/consents/:id", () => refuseConsentMutation());
  app.delete("/consents/:id", () => refuseConsentMutation());
  app.patch("/contacts/:contactId", async (c) => {
    const body = await parseBody(c, PatchLeadContactBody);
    const contactId = c.req.param("contactId");
    const [existing] = await c.var.deps.db
      .select()
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, c.var.auth.orgId),
          eq(contacts.id, contactId),
          isNull(contacts.deletedAt),
        ),
      )
      .limit(1);
    if (!existing) throw notFound("Contact");

    const now = c.var.deps.now();
    const updates: Partial<typeof contacts.$inferInsert> = {
      ...(body.name !== undefined ? { name: body.name.trim() } : {}),
      ...(body.displayName !== undefined
        ? { displayName: body.displayName?.trim() || null }
        : {}),
      ...(body.phone !== undefined ? { phone: body.phone?.trim() || null } : {}),
      ...(body.title !== undefined ? { title: body.title?.trim() || null } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      updatedAt: now,
      version: existing.version + 1,
    };

    await c.var.deps.db
      .update(contacts)
      .set(updates)
      .where(and(eq(contacts.orgId, c.var.auth.orgId), eq(contacts.id, contactId)));

    const [updated] = await c.var.deps.db
      .select()
      .from(contacts)
      .where(and(eq(contacts.orgId, c.var.auth.orgId), eq(contacts.id, contactId)))
      .limit(1);

    return c.json({ contact: presentContact(updated!) });
  });
  app.get("/contacts/:contactId/timeline", async (c) => {
    const limitRaw = Number(c.req.query("limit"));
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 100;
    const events = await listContactTimelineEvents(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
      limit,
    );
    return c.json({ events });
  });
  app.patch("/contacts/:contactId/timeline/:eventId", async (c) => {
    const body = await parseBody(c, PatchTimelineEventBody);
    const event = await updateManualTimelineEvent(c.var.deps, {
      orgId: c.var.auth.orgId,
      contactId: c.req.param("contactId"),
      eventId: c.req.param("eventId"),
      actorId: c.var.auth.userId,
      ...body,
    });
    return c.json({ event });
  });
  app.get("/keyword-rules", async (c) => {
    const rules = await listKeywordRules(c.var.deps, c.var.auth.orgId);
    return c.json({ rules });
  });
  app.post("/keyword-rules", async (c) => {
    const body = await parseBody(c, KeywordRuleBody);
    const rule = await createKeywordRule(c.var.deps, {
      orgId: c.var.auth.orgId,
      ...body,
    });
    return c.json({ rule }, 201);
  });
  app.patch("/keyword-rules/:id", async (c) => {
    const body = await parseBody(c, UpdateKeywordRuleBody);
    const rule = await updateKeywordRule(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("id"),
      body,
    );
    return c.json({ rule });
  });
  app.delete("/keyword-rules/:id", async (c) => {
    const res = await deleteKeywordRule(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("id"),
    );
    return c.json(res);
  });
  app.get("/sources/oauth-status", async (c) => {
    const status = await getLeadSourcesOAuthStatus(c.var.deps, c.var.auth.orgId);
    return c.json(status);
  });
  app.post("/sources/backfill", async (c) => {
    const body = await parseBody(c, SourcesBackfillBody);
    const result = await backfillLeadsFromProvider(c.var.deps, {
      orgId: c.var.auth.orgId,
      provider: body.provider,
      pastHours: body.pastHours,
      dryRun: body.dryRun,
      sampleLeads: body.sampleLeads,
    });
    return c.json(result);
  });
  app.get("/groups", async (c) => {
    const groups = await listGroups(c.var.deps, c.var.auth.orgId);
    return c.json({ groups });
  });
  app.post("/groups", async (c) => {
    const body = await parseBody(c, GroupBody);
    const group = await createGroup(c.var.deps, c.var.auth.orgId, body);
    return c.json({ group }, 201);
  });
  app.delete("/groups/:id", async (c) => {
    const res = await deleteGroup(c.var.deps, c.var.auth.orgId, c.req.param("id"));
    return c.json(res);
  });
  app.get("/contacts/:contactId/groups", async (c) => {
    const groups = await listContactGroups(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
    );
    return c.json({ groups });
  });
  app.post("/contacts/:contactId/groups/:groupId", async (c) => {
    const assignment = await assignContactGroup(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
      c.req.param("groupId"),
    );
    return c.json(assignment, 201);
  });
  app.delete("/contacts/:contactId/groups/:groupId", async (c) => {
    const res = await removeContactGroup(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
      c.req.param("groupId"),
    );
    return c.json(res);
  });
  app.get("/custom-fields", async (c) => {
    const rawType = c.req.query("entityType");
    const entityType = rawType === "contact" || rawType === "deal" ? rawType : undefined;
    const fields = await listCustomFields(c.var.deps, c.var.auth.orgId, entityType);
    return c.json({ fields });
  });
  app.post("/custom-fields", async (c) => {
    const body = await parseBody(c, CustomFieldBody);
    const field = await createCustomField(c.var.deps, c.var.auth.orgId, body);
    return c.json({ field }, 201);
  });
  app.delete("/custom-fields/:id", async (c) => {
    const res = await deleteCustomField(c.var.deps, c.var.auth.orgId, c.req.param("id"));
    return c.json(res);
  });
  app.put("/contacts/:contactId/custom-fields/:fieldId", async (c) => {
    const body = await parseBody(c, CustomFieldValueBody);
    const value = await setCustomFieldValue(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
      c.req.param("fieldId"),
      body.value,
    );
    return c.json({ value });
  });
  app.get("/contacts/:contactId/custom-fields", async (c) => {
    const values = await getCustomFieldValues(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
      "contact",
    );
    return c.json({ values });
  });
  app.get("/stages", async (c) => {
    const stages = await listLeadStages(c.var.deps, c.var.auth.orgId);
    return c.json({ stages });
  });
  app.put("/stages", async (c) => {
    const body = await parseBody(c, LeadStageBody);
    const stage = await upsertLeadStage(c.var.deps, c.var.auth.orgId, body);
    return c.json({ stage });
  });
  app.delete("/stages/:id", async (c) => {
    const res = await deleteLeadStage(c.var.deps, c.var.auth.orgId, c.req.param("id"));
    return c.json(res);
  });
  app.put("/contacts/:contactId/status", async (c) => {
    const body = await parseBody(c, ContactStatusBody);
    const res = await setContactLeadStatus(
      c.var.deps,
      c.var.auth.orgId,
      c.req.param("contactId"),
      body.leadStatus,
      c.var.auth.userId,
    );
    return c.json(res);
  });
  app.put("/contacts/:contactId/follow-up", async (c) => {
    const body = await parseBody(c, ContactFollowUpBody);
    const res = await setContactFollowUp(c.var.deps, c.var.auth.orgId, c.req.param("contactId"), {
      followUpAt: body.followUpAt,
      note: body.note,
      actorId: c.var.auth.userId,
    });
    return c.json(res);
  });
  app.post("/contacts/:contactId/activity", async (c) => {
    const body = await parseBody(c, ContactActivityBody);
    const res = await logContactActivity(c.var.deps, c.var.auth.orgId, c.req.param("contactId"), {
      kind: body.kind,
      summary: body.summary,
      followUpAt: body.followUpAt,
      actorId: c.var.auth.userId,
    });
    return c.json(res, 201);
  });
  app.post("/import/preview", async (c) => {
    const body = await parseBody(c, ImportBody);
    const preview = await previewContactsImport(c.var.deps, c.var.auth.orgId, body);
    return c.json(preview);
  });
  app.post("/import/commit", async (c) => {
    const body = await parseBody(c, ImportBody);
    const result = await commitContactsImport(c.var.deps, c.var.auth.orgId, body);
    return c.json(result, 201);
  });
  app.post("/adapters/email-parse", async (c) => {
    const body = await parseBody(c, EmailParseBody);
    if (body.ingest) {
      const res = await ingestForwardedLeadEmail(c.var.deps, c.var.auth.orgId, body);
      return c.json(res, res.lead.duplicate ? 200 : 201);
    }
    return c.json({ parsed: parseForwardedLeadEmail(body) });
  });
  return app;
}

export function crmLeadsPublicRoutes(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.post("/meta/:orgId", async (c) => {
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
  });
  app.post("/google/:orgId", async (c) => {
    const orgId = c.req.param("orgId");
    await assertOrgExistsAndEnabled(c, orgId);
    const { parsed } = await readJsonObjectBody(c);
    const result = await ingestExternalAdLead(c.var.deps, {
      orgId,
      source: "google_ads",
      payload: parsed,
    });
    return c.json(result, result.duplicate ? 200 : 201);
  });
  app.post("/tiktok/:orgId", async (c) => {
    const orgId = c.req.param("orgId");
    await assertOrgExistsAndEnabled(c, orgId);
    const { parsed } = await readJsonObjectBody(c);
    const result = await ingestExternalAdLead(c.var.deps, {
      orgId,
      source: "tiktok_leads",
      payload: parsed,
    });
    return c.json(result, result.duplicate ? 200 : 201);
  });
  app.post("/linkedin/:orgId", async (c) => {
    const orgId = c.req.param("orgId");
    await assertOrgExistsAndEnabled(c, orgId);
    const { parsed } = await readJsonObjectBody(c);
    const result = await ingestExternalAdLead(c.var.deps, {
      orgId,
      source: "linkedin_lead_gen",
      payload: parsed,
    });
    return c.json(result, result.duplicate ? 200 : 201);
  });
  app.post("/hook/:orgId/:hookId", async (c) => {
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
  return app;
}
