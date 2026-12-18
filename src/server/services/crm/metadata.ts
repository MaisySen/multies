import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { Deps } from "../../context";
import {
  appSettings,
  contactGroups,
  contacts,
  crmCustomFields,
  crmCustomValues,
  crmGroups,
  crmLeadStages,
  crmTrackedAssets,
  crmTrackedLinks,
  crmTrackedViews,
  deals,
  leadEvents,
  memberDutyStatus,
  members,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { appendContactTimelineEvent } from "./timeline";
import { scheduleContactReminder } from "./follow-up";

export type CustomFieldEntityType = "contact" | "deal";
export type CustomFieldType = "text" | "number" | "date" | "select" | "boolean";

export interface CrmGroupRecord {
  id: string;
  orgId: string;
  name: string;
  color: string;
  createdAt: Date;
}

export interface CrmCustomFieldRecord {
  id: string;
  orgId: string;
  entityType: CustomFieldEntityType;
  key: string;
  label: string;
  fieldType: CustomFieldType;
  options: string[];
  position: number;
  createdAt: Date;
}

export interface CrmCustomValueRecord {
  fieldId: string;
  entityId: string;
  entityType: CustomFieldEntityType;
  key: string;
  label: string;
  fieldType: CustomFieldType;
  value: unknown;
  updatedAt: Date;
}

export interface CrmLeadStageRecord {
  id: string;
  orgId: string;
  key: string;
  label: string;
  color: string;
  position: number;
  isDefault: boolean;
  createdAt: Date;
}

export const DEFAULT_LEAD_STAGES: ReadonlyArray<{
  key: string;
  label: string;
  color: string;
  position: number;
  isDefault: boolean;
}> = [
  { key: "new", label: "New", color: "#2563eb", position: 0, isDefault: true },
  { key: "contacted", label: "Contacted", color: "#0ea5e9", position: 1, isDefault: false },
  { key: "qualified", label: "Qualified", color: "#8b5cf6", position: 2, isDefault: false },
  { key: "proposal", label: "Proposal", color: "#f59e0b", position: 3, isDefault: false },
  { key: "won", label: "Won", color: "#16a34a", position: 4, isDefault: false },
  { key: "lost", label: "Lost", color: "#dc2626", position: 5, isDefault: false },
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeColor(color: string | undefined, fallback: string): string {
  const trimmed = (color ?? "").trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function normalizeKey(raw: string, kind: string): string {
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  if (!key) throw badRequest(`${kind} key is required.`);
  return key;
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapCustomField(row: typeof crmCustomFields.$inferSelect): CrmCustomFieldRecord {
  const parsed = parseJsonSafe<unknown>(row.optionsJson, []);
  const options = Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === "string")
    : [];
  return {
    id: row.id,
    orgId: row.orgId,
    entityType: row.entityType,
    key: row.key,
    label: row.label,
    fieldType: row.fieldType,
    options,
    position: row.position,
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Contact Groups / Tags
// ---------------------------------------------------------------------------

export async function createGroup(
  deps: Deps,
  orgId: string,
  input: { name: string; color?: string },
): Promise<CrmGroupRecord> {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw badRequest("Group name is required.");
  const existing = await deps.db
    .select({ id: crmGroups.id })
    .from(crmGroups)
    .where(and(eq(crmGroups.orgId, orgId), eq(crmGroups.name, name)))
    .get();
  if (existing) throw conflict(`Group "${name}" already exists.`);

  const row: CrmGroupRecord = {
    id: newId("grp"),
    orgId,
    name,
    color: normalizeColor(input.color, "#2563eb"),
    createdAt: deps.now(),
  };
  await deps.db.insert(crmGroups).values(row);
  return row;
}

export async function listGroups(deps: Deps, orgId: string): Promise<CrmGroupRecord[]> {
  return deps.db
    .select()
    .from(crmGroups)
    .where(eq(crmGroups.orgId, orgId))
    .orderBy(asc(crmGroups.name), asc(crmGroups.createdAt));
}

export async function deleteGroup(deps: Deps, orgId: string, groupId: string): Promise<{ deleted: true; id: string }> {
  const deleted = await deps.db
    .delete(crmGroups)
    .where(and(eq(crmGroups.orgId, orgId), eq(crmGroups.id, groupId)))
    .returning({ id: crmGroups.id });
  if (!deleted.length) throw notFound("Group");
  return { deleted: true, id: groupId };
}

export async function assignContactGroup(
  deps: Deps,
  orgId: string,
  contactId: string,
  groupId: string,
): Promise<{ contactId: string; groupId: string; addedAt: Date }> {
  const [contact, group] = await Promise.all([
    deps.db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId), isNull(contacts.deletedAt)))
      .get(),
    deps.db
      .select({ id: crmGroups.id })
      .from(crmGroups)
      .where(and(eq(crmGroups.orgId, orgId), eq(crmGroups.id, groupId)))
      .get(),
  ]);
  if (!contact) throw notFound("Contact");
  if (!group) throw notFound("Group");

  const addedAt = deps.now();
  await deps.db
    .insert(contactGroups)
    .values({ orgId, contactId, groupId, addedAt })
    .onConflictDoNothing();
  return { contactId, groupId, addedAt };
}

export async function removeContactGroup(
  deps: Deps,
  orgId: string,
  contactId: string,
  groupId: string,
): Promise<{ removed: boolean; contactId: string; groupId: string }> {
  const rows = await deps.db
    .delete(contactGroups)
    .where(
      and(
        eq(contactGroups.orgId, orgId),
        eq(contactGroups.contactId, contactId),
        eq(contactGroups.groupId, groupId),
      ),
    )
    .returning({ groupId: contactGroups.groupId });
  return { removed: rows.length > 0, contactId, groupId };
}

export async function listContactGroups(
  deps: Deps,
  orgId: string,
  contactId: string,
): Promise<Array<CrmGroupRecord & { addedAt: Date }>> {
  const rows = await deps.db
    .select({
      id: crmGroups.id,
      orgId: crmGroups.orgId,
      name: crmGroups.name,
      color: crmGroups.color,
      createdAt: crmGroups.createdAt,
      addedAt: contactGroups.addedAt,
    })
    .from(contactGroups)
    .innerJoin(crmGroups, eq(contactGroups.groupId, crmGroups.id))
    .where(and(eq(contactGroups.orgId, orgId), eq(contactGroups.contactId, contactId)))
    .orderBy(asc(crmGroups.name));
  return rows;
}

// ---------------------------------------------------------------------------
// Custom Fields (Contact & Deal)
// ---------------------------------------------------------------------------

export async function createCustomField(
  deps: Deps,
  orgId: string,
  input: {
    entityType?: CustomFieldEntityType;
    key: string;
    label: string;
    fieldType?: CustomFieldType;
    options?: string[];
    position?: number;
  },
): Promise<CrmCustomFieldRecord> {
  const entityType: CustomFieldEntityType = input.entityType ?? "contact";
  const key = normalizeKey(input.key, "Custom field");
  const label = input.label.trim().slice(0, 100);
  if (!label) throw badRequest("Custom field label is required.");
  const fieldType: CustomFieldType = input.fieldType ?? "text";
  const options = Array.isArray(input.options)
    ? [...new Set(input.options.map((o) => o.trim()).filter(Boolean))].slice(0, 100)
    : [];

  const existing = await deps.db
    .select({ id: crmCustomFields.id })
    .from(crmCustomFields)
    .where(
      and(
        eq(crmCustomFields.orgId, orgId),
        eq(crmCustomFields.entityType, entityType),
        eq(crmCustomFields.key, key),
      ),
    )
    .get();
  if (existing) throw conflict(`Custom field "${key}" already exists for ${entityType}.`);

  const now = deps.now();
  const row = {
    id: newId("cfld"),
    orgId,
    entityType,
    key,
    label,
    fieldType,
    optionsJson: JSON.stringify(options),
    position: input.position ?? 0,
    createdAt: now,
  };
  await deps.db.insert(crmCustomFields).values(row);
  return {
    id: row.id,
    orgId: row.orgId,
    entityType: row.entityType,
    key: row.key,
    label: row.label,
    fieldType: row.fieldType,
    options,
    position: row.position,
    createdAt: row.createdAt,
  };
}

export async function listCustomFields(
  deps: Deps,
  orgId: string,
  entityType?: CustomFieldEntityType,
): Promise<CrmCustomFieldRecord[]> {
  const rows = await deps.db
    .select()
    .from(crmCustomFields)
    .where(
      entityType
        ? and(eq(crmCustomFields.orgId, orgId), eq(crmCustomFields.entityType, entityType))
        : eq(crmCustomFields.orgId, orgId),
    )
    .orderBy(asc(crmCustomFields.position), asc(crmCustomFields.createdAt));
  return rows.map(mapCustomField);
}

export async function deleteCustomField(
  deps: Deps,
  orgId: string,
  fieldId: string,
): Promise<{ deleted: true; id: string }> {
  const deleted = await deps.db
    .delete(crmCustomFields)
    .where(and(eq(crmCustomFields.orgId, orgId), eq(crmCustomFields.id, fieldId)))
    .returning({ id: crmCustomFields.id });
  if (!deleted.length) throw notFound("Custom field");
  return { deleted: true, id: fieldId };
}

function validateCustomValue(field: CrmCustomFieldRecord, value: unknown): unknown {
  if (value === null || value === undefined || value === "") return null;
  if (field.fieldType === "number") {
    const n = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(n)) throw badRequest(`Field "${field.label}" expects a number.`);
    return n;
  }
  if (field.fieldType === "boolean") {
    if (typeof value === "boolean") return value;
    if (value === "true" || value === "1") return true;
    if (value === "false" || value === "0") return false;
    throw badRequest(`Field "${field.label}" expects a boolean.`);
  }
  if (field.fieldType === "select") {
    const str = String(value).trim();
    if (field.options.length > 0 && !field.options.includes(str)) {
      throw badRequest(`Field "${field.label}" must be one of: ${field.options.join(", ")}.`);
    }
    return str;
  }
  if (field.fieldType === "date") {
    const str = String(value).trim();
    if (Number.isNaN(Date.parse(str))) throw badRequest(`Field "${field.label}" expects a valid date.`);
    return str;
  }
  return String(value).slice(0, 4000);
}

export async function setCustomFieldValue(
  deps: Deps,
  orgId: string,
  entityId: string,
  fieldId: string,
  value: unknown,
): Promise<CrmCustomValueRecord> {
  const fieldRow = await deps.db
    .select()
    .from(crmCustomFields)
    .where(and(eq(crmCustomFields.orgId, orgId), eq(crmCustomFields.id, fieldId)))
    .get();
  if (!fieldRow) throw notFound("Custom field");
  const field = mapCustomField(fieldRow);

  if (field.entityType === "contact") {
    const contact = await deps.db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.orgId, orgId), eq(contacts.id, entityId), isNull(contacts.deletedAt)))
      .get();
    if (!contact) throw notFound("Contact");
  } else {
    const deal = await deps.db
      .select({ id: deals.id })
      .from(deals)
      .where(and(eq(deals.orgId, orgId), eq(deals.id, entityId), isNull(deals.deletedAt)))
      .get();
    if (!deal) throw notFound("Deal");
  }

  const normalized = validateCustomValue(field, value);
  const updatedAt = deps.now();
  const valueJson = JSON.stringify(normalized);
  await deps.db
    .insert(crmCustomValues)
    .values({ orgId, fieldId, entityId, valueJson, updatedAt })
    .onConflictDoUpdate({
      target: [crmCustomValues.fieldId, crmCustomValues.entityId],
      set: { valueJson, updatedAt },
    });

  return {
    fieldId: field.id,
    entityId,
    entityType: field.entityType,
    key: field.key,
    label: field.label,
    fieldType: field.fieldType,
    value: normalized,
    updatedAt,
  };
}

export async function getCustomFieldValues(
  deps: Deps,
  orgId: string,
  entityId: string,
  entityType?: CustomFieldEntityType,
): Promise<CrmCustomValueRecord[]> {
  const rows = await deps.db
    .select({
      fieldId: crmCustomFields.id,
      entityId: crmCustomValues.entityId,
      entityType: crmCustomFields.entityType,
      key: crmCustomFields.key,
      label: crmCustomFields.label,
      fieldType: crmCustomFields.fieldType,
      valueJson: crmCustomValues.valueJson,
      updatedAt: crmCustomValues.updatedAt,
    })
    .from(crmCustomValues)
    .innerJoin(crmCustomFields, eq(crmCustomValues.fieldId, crmCustomFields.id))
    .where(
      entityType
        ? and(
            eq(crmCustomValues.orgId, orgId),
            eq(crmCustomValues.entityId, entityId),
            eq(crmCustomFields.entityType, entityType),
          )
        : and(eq(crmCustomValues.orgId, orgId), eq(crmCustomValues.entityId, entityId)),
    )
    .orderBy(asc(crmCustomFields.position), asc(crmCustomFields.createdAt));

  return rows.map((row) => ({
    fieldId: row.fieldId,
    entityId: row.entityId,
    entityType: row.entityType,
    key: row.key,
    label: row.label,
    fieldType: row.fieldType,
    value: parseJsonSafe<unknown>(row.valueJson, null),
    updatedAt: row.updatedAt,
  }));
}

// ---------------------------------------------------------------------------
// Customizable Lead Stages
// ---------------------------------------------------------------------------

export async function listLeadStages(deps: Deps, orgId: string): Promise<CrmLeadStageRecord[]> {
  let rows = await deps.db
    .select()
    .from(crmLeadStages)
    .where(eq(crmLeadStages.orgId, orgId))
    .orderBy(asc(crmLeadStages.position), asc(crmLeadStages.createdAt));

  if (rows.length === 0) {
    const now = deps.now();
    await deps.db
      .insert(crmLeadStages)
      .values(
        DEFAULT_LEAD_STAGES.map((stage) => ({
          id: newId("stg"),
          orgId,
          key: stage.key,
          label: stage.label,
          color: stage.color,
          position: stage.position,
          isDefault: stage.isDefault,
          createdAt: now,
        })),
      )
      .onConflictDoNothing();
    rows = await deps.db
      .select()
      .from(crmLeadStages)
      .where(eq(crmLeadStages.orgId, orgId))
      .orderBy(asc(crmLeadStages.position), asc(crmLeadStages.createdAt));
  }

  return rows;
}

export async function upsertLeadStage(
  deps: Deps,
  orgId: string,
  input: {
    id?: string;
    key: string;
    label: string;
    color?: string;
    position?: number;
    isDefault?: boolean;
  },
): Promise<CrmLeadStageRecord> {
  // Ensure org defaults exist before adding or editing custom stages.
  const existingStages = await listLeadStages(deps, orgId);
  const key = normalizeKey(input.key, "Lead stage");
  const label = input.label.trim().slice(0, 80);
  if (!label) throw badRequest("Lead stage label is required.");
  const color = normalizeColor(input.color, "#64748b");
  const isDefault = Boolean(input.isDefault);

  if (isDefault) {
    await deps.db
      .update(crmLeadStages)
      .set({ isDefault: false })
      .where(eq(crmLeadStages.orgId, orgId));
  }

  const byId = input.id ? existingStages.find((s) => s.id === input.id) : undefined;
  const byKey = existingStages.find((s) => s.key === key);
  const target = byId ?? byKey;

  if (target) {
    const position = input.position ?? target.position;
    await deps.db
      .update(crmLeadStages)
      .set({ key, label, color, position, isDefault })
      .where(and(eq(crmLeadStages.orgId, orgId), eq(crmLeadStages.id, target.id)));
    return {
      ...target,
      key,
      label,
      color,
      position,
      isDefault,
    };
  }

  const nextPosition =
    input.position ??
    (existingStages.length > 0 ? Math.max(...existingStages.map((s) => s.position)) + 1 : 0);
  const created: CrmLeadStageRecord = {
    id: newId("stg"),
    orgId,
    key,
    label,
    color,
    position: nextPosition,
    isDefault,
    createdAt: deps.now(),
  };
  await deps.db.insert(crmLeadStages).values(created);
  return created;
}

export async function deleteLeadStage(
  deps: Deps,
  orgId: string,
  stageId: string,
): Promise<{ deleted: true; id: string }> {
  const deleted = await deps.db
    .delete(crmLeadStages)
    .where(and(eq(crmLeadStages.orgId, orgId), eq(crmLeadStages.id, stageId)))
    .returning({ id: crmLeadStages.id });
  if (!deleted.length) throw notFound("Lead stage");
  return { deleted: true, id: stageId };
}

export async function setContactLeadStatus(
  deps: Deps,
  orgId: string,
  contactId: string,
  stageKey: string,
  actorId?: string | null,
): Promise<{ contactId: string; previousStatus: string; leadStatus: string; updatedAt: Date }> {
  const stages = await listLeadStages(deps, orgId);
  const normalizedKey = normalizeKey(stageKey, "Lead stage");
  const matchedStage = stages.find((s) => s.key === normalizedKey);
  if (!matchedStage) {
    throw badRequest(`Unknown lead stage "${stageKey}".`);
  }

  const contact = await deps.db
    .select({ id: contacts.id, leadStatus: contacts.leadStatus })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId), isNull(contacts.deletedAt)))
    .get();
  if (!contact) throw notFound("Contact");

  const updatedAt = deps.now();
  await deps.db
    .update(contacts)
    .set({
      leadStatus: matchedStage.key,
      updatedAt,
      ...(actorId ? { updatedBy: actorId } : {}),
    })
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));

  await appendContactTimelineEvent(deps, {
    orgId,
    contactId,
    kind: "lead.status_changed",
    title: `Lead status changed to ${matchedStage.label}`,
    summary: `Moved from ${contact.leadStatus} to ${matchedStage.key}`,
    metadata: {
      previousStatus: contact.leadStatus,
      leadStatus: matchedStage.key,
      stageId: matchedStage.id,
    },
    actorId: actorId ?? null,
    occurredAt: updatedAt,
  });

  return {
    contactId,
    previousStatus: contact.leadStatus,
    leadStatus: matchedStage.key,
    updatedAt,
  };
}

export type QuickActivityKind = "note" | "meeting" | "whatsapp" | "call" | "email";

const ACTIVITY_TITLES: Record<QuickActivityKind, string> = {
  note: "Note logged",
  meeting: "Meeting logged",
  whatsapp: "WhatsApp logged",
  call: "Call logged",
  email: "Email logged",
};

export async function setContactFollowUp(
  deps: Deps,
  orgId: string,
  contactId: string,
  input: { followUpAt: string | null; note?: string; actorId?: string | null },
): Promise<{ contactId: string; followUpAt: Date | null; updatedAt: Date }> {
  const contact = await deps.db
    .select({ id: contacts.id, followUpAt: contacts.followUpAt })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId), isNull(contacts.deletedAt)))
    .get();
  if (!contact) throw notFound("Contact");

  let parsedDate: Date | null = null;
  if (input.followUpAt !== null) {
    const dt = new Date(input.followUpAt);
    if (Number.isNaN(dt.getTime())) {
      throw badRequest("Follow-up time must be a valid ISO timestamp.");
    }
    parsedDate = dt;
  }

  const updatedAt = deps.now();
  await deps.db
    .update(contacts)
    .set({
      followUpAt: parsedDate,
      updatedAt,
      ...(input.actorId ? { updatedBy: input.actorId } : {}),
    })
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));

  await scheduleContactReminder(deps, orgId, contactId, input.actorId, parsedDate);
  const trimmedNote = input.note?.trim() ?? "";
  await appendContactTimelineEvent(deps, {
    orgId,
    contactId,
    kind: parsedDate ? "follow_up_set" : "follow_up_cleared",
    title: parsedDate ? "Follow-up scheduled" : "Follow-up cleared",
    summary: parsedDate
      ? trimmedNote
        ? `Scheduled for ${parsedDate.toISOString()} (${trimmedNote})`
        : `Scheduled for ${parsedDate.toISOString()}`
      : trimmedNote || "Cleared scheduled follow-up reminder.",
    metadata: {
      followUpAt: parsedDate ? parsedDate.toISOString() : null,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    },
    actorId: input.actorId ?? null,
    occurredAt: updatedAt,
  });

  return { contactId, followUpAt: parsedDate, updatedAt };
}

export async function logContactActivity(
  deps: Deps,
  orgId: string,
  contactId: string,
  input: {
    kind: QuickActivityKind;
    summary: string;
    followUpAt?: string | null;
    actorId?: string | null;
  },
): Promise<{
  eventId: string;
  contactId: string;
  kind: QuickActivityKind;
  leadState: string;
  firstResponseAt: Date | null;
  followUpAt: Date | null;
  occurredAt: Date;
}> {
  const summary = input.summary.trim().slice(0, 5000);
  if (!summary) throw badRequest("Activity summary is required.");

  const contact = await deps.db
    .select({
      id: contacts.id,
      leadState: contacts.leadState,
      firstResponseAt: contacts.firstResponseAt,
      messageCount: contacts.messageCount,
      followUpAt: contacts.followUpAt,
    })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId), isNull(contacts.deletedAt)))
    .get();
  if (!contact) throw notFound("Contact");

  let nextFollowUp = contact.followUpAt;
  if (input.followUpAt !== undefined) {
    if (input.followUpAt === null) {
      nextFollowUp = null;
    } else {
      const dt = new Date(input.followUpAt);
      if (Number.isNaN(dt.getTime())) {
        throw badRequest("Follow-up time must be a valid ISO timestamp.");
      }
      nextFollowUp = dt;
    }
  }

  const now = deps.now();
  const isOutreachTouch = input.kind !== "note";
  const nextFirstResponseAt = isOutreachTouch && !contact.firstResponseAt ? now : contact.firstResponseAt;
  const nextLeadState =
    isOutreachTouch && contact.leadState !== "CONTACTED" && contact.leadState !== "ENGAGED"
      ? "CONTACTED"
      : contact.leadState;

  await deps.db
    .update(contacts)
    .set({
      lastContactAt: now,
      firstResponseAt: nextFirstResponseAt,
      leadState: nextLeadState,
      ...(input.followUpAt !== undefined ? { followUpAt: nextFollowUp } : {}),
      updatedAt: now,
      ...(input.actorId ? { updatedBy: input.actorId } : {}),
    })
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId)));

  if (input.followUpAt !== undefined) await scheduleContactReminder(deps, orgId, contactId, input.actorId, nextFollowUp);
  const event = await appendContactTimelineEvent(deps, {
    orgId,
    contactId,
    kind: `activity_${input.kind}`,
    title: ACTIVITY_TITLES[input.kind],
    summary,
    metadata: {
      activityKind: input.kind,
      ...(input.followUpAt !== undefined
        ? { followUpAt: nextFollowUp ? nextFollowUp.toISOString() : null }
        : {}),
    },
    actorId: input.actorId ?? null,
    occurredAt: now,
  });

  return {
    eventId: event.id,
    contactId,
    kind: input.kind,
    leadState: nextLeadState,
    firstResponseAt: nextFirstResponseAt,
    followUpAt: nextFollowUp,
    occurredAt: now,
  };
}

// ---------------------------------------------------------------------------
// Lead Automation Settings & AI Lead Qualifier (stored in app_settings JSON)
// ---------------------------------------------------------------------------

export interface CrmAutomationSettings {
  autoUnmarkOnSend: boolean;
  autoNextStepDays: number | null;
  sequenceBreakCriteria: {
    onReply: boolean;
    onStageChange: boolean;
    onDealWon: boolean;
  };
  autoResponder: {
    enabled: boolean;
    channel: "whatsapp" | "email" | "ai_draft";
    templateId: string | null;
    assetId: string | null;
    sequenceId: string | null;
  };
  aiQualifier: {
    enabled: boolean;
    welcomeMessage: string;
    questions: string[];
    instructions: string;
    handoverRule: string;
  };
}

export const DEFAULT_CRM_AUTOMATION_SETTINGS: CrmAutomationSettings = {
  autoUnmarkOnSend: true,
  autoNextStepDays: null,
  sequenceBreakCriteria: {
    onReply: true,
    onStageChange: false,
    onDealWon: true,
  },
  autoResponder: {
    enabled: false,
    channel: "ai_draft",
    templateId: null,
    assetId: null,
    sequenceId: null,
  },
  aiQualifier: {
    enabled: false,
    welcomeMessage: "",
    questions: [],
    instructions: "",
    handoverRule: "",
  },
};

function automationSettingsKey(orgId: string): string {
  return `crm_leads_automation:${orgId}`;
}

function normalizeAutomationSettings(raw: unknown): CrmAutomationSettings {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const brk =
    obj.sequenceBreakCriteria &&
    typeof obj.sequenceBreakCriteria === "object" &&
    !Array.isArray(obj.sequenceBreakCriteria)
      ? (obj.sequenceBreakCriteria as Record<string, unknown>)
      : {};
  const ar =
    obj.autoResponder &&
    typeof obj.autoResponder === "object" &&
    !Array.isArray(obj.autoResponder)
      ? (obj.autoResponder as Record<string, unknown>)
      : {};
  const aiq =
    obj.aiQualifier &&
    typeof obj.aiQualifier === "object" &&
    !Array.isArray(obj.aiQualifier)
      ? (obj.aiQualifier as Record<string, unknown>)
      : {};

  const arChannel =
    ar.channel === "whatsapp" || ar.channel === "email" || ar.channel === "ai_draft"
      ? ar.channel
      : DEFAULT_CRM_AUTOMATION_SETTINGS.autoResponder.channel;

  const autoNextDays =
    typeof obj.autoNextStepDays === "number" &&
    Number.isFinite(obj.autoNextStepDays) &&
    obj.autoNextStepDays >= 1 &&
    obj.autoNextStepDays <= 365
      ? Math.round(obj.autoNextStepDays)
      : null;

  const questions = Array.isArray(aiq.questions)
    ? aiq.questions
        .map((q) => (typeof q === "string" ? q.trim().slice(0, 240) : ""))
        .filter((q) => q.length > 0)
        .slice(0, 10)
    : [];

  return {
    autoUnmarkOnSend:
      typeof obj.autoUnmarkOnSend === "boolean"
        ? obj.autoUnmarkOnSend
        : DEFAULT_CRM_AUTOMATION_SETTINGS.autoUnmarkOnSend,
    autoNextStepDays: autoNextDays,
    sequenceBreakCriteria: {
      onReply:
        typeof brk.onReply === "boolean"
          ? brk.onReply
          : DEFAULT_CRM_AUTOMATION_SETTINGS.sequenceBreakCriteria.onReply,
      onStageChange:
        typeof brk.onStageChange === "boolean"
          ? brk.onStageChange
          : DEFAULT_CRM_AUTOMATION_SETTINGS.sequenceBreakCriteria.onStageChange,
      onDealWon:
        typeof brk.onDealWon === "boolean"
          ? brk.onDealWon
          : DEFAULT_CRM_AUTOMATION_SETTINGS.sequenceBreakCriteria.onDealWon,
    },
    autoResponder: {
      enabled: typeof ar.enabled === "boolean" ? ar.enabled : false,
      channel: arChannel,
      templateId: typeof ar.templateId === "string" && ar.templateId.trim() ? ar.templateId.trim().slice(0, 80) : null,
      assetId: typeof ar.assetId === "string" && ar.assetId.trim() ? ar.assetId.trim().slice(0, 80) : null,
      sequenceId: typeof ar.sequenceId === "string" && ar.sequenceId.trim() ? ar.sequenceId.trim().slice(0, 80) : null,
    },
    aiQualifier: {
      enabled: typeof aiq.enabled === "boolean" ? aiq.enabled : false,
      welcomeMessage: typeof aiq.welcomeMessage === "string" ? aiq.welcomeMessage.trim().slice(0, 600) : "",
      questions,
      instructions: typeof aiq.instructions === "string" ? aiq.instructions.trim().slice(0, 1500) : "",
      handoverRule: typeof aiq.handoverRule === "string" ? aiq.handoverRule.trim().slice(0, 400) : "",
    },
  };
}

export async function getCrmAutomationSettings(
  deps: Deps,
  orgId: string,
): Promise<CrmAutomationSettings> {
  const row = await deps.db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, automationSettingsKey(orgId)))
    .get();
  if (!row) return normalizeAutomationSettings(null);
  return normalizeAutomationSettings(parseJsonSafe<unknown>(row.value, null));
}

export async function updateCrmAutomationSettings(
  deps: Deps,
  orgId: string,
  patch: Partial<{
    autoUnmarkOnSend: boolean;
    autoNextStepDays: number | null;
    sequenceBreakCriteria: Partial<CrmAutomationSettings["sequenceBreakCriteria"]>;
    autoResponder: Partial<CrmAutomationSettings["autoResponder"]>;
    aiQualifier: Partial<CrmAutomationSettings["aiQualifier"]>;
  }>,
): Promise<CrmAutomationSettings> {
  const current = await getCrmAutomationSettings(deps, orgId);
  const merged = normalizeAutomationSettings({
    ...current,
    ...patch,
    sequenceBreakCriteria: {
      ...current.sequenceBreakCriteria,
      ...(patch.sequenceBreakCriteria ?? {}),
    },
    autoResponder: {
      ...current.autoResponder,
      ...(patch.autoResponder ?? {}),
    },
    aiQualifier: {
      ...current.aiQualifier,
      ...(patch.aiQualifier ?? {}),
    },
  });

  const key = automationSettingsKey(orgId);
  const value = JSON.stringify(merged);
  await deps.db
    .insert(appSettings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value },
    });

  return merged;
}

// ---------------------------------------------------------------------------
// Raw Lead Events, Per-Lead Shared Content, and Source Stats / Daily Report Card
// ---------------------------------------------------------------------------

export async function getContactRawLeadEvents(
  deps: Deps,
  orgId: string,
  contactId: string,
) {
  const contact = await deps.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId), isNull(contacts.deletedAt)))
    .get();
  if (!contact) throw notFound("Contact");

  const rows = await deps.db
    .select()
    .from(leadEvents)
    .where(
      and(
        eq(leadEvents.orgId, orgId),
        or(eq(leadEvents.contactId, contactId), eq(leadEvents.canonicalContactId, contactId)),
      ),
    )
    .orderBy(desc(leadEvents.receivedAt))
    .limit(50);

  return rows.map((row) => {
    const payload = parseJsonSafe<Record<string, unknown>>(row.payloadJson, {});
    const sourceRef =
      typeof payload.sourceRef === "string"
        ? payload.sourceRef
        : typeof payload.formId === "string"
          ? payload.formId
          : typeof payload.form_id === "string"
            ? payload.form_id
            : null;
    return {
      id: row.id,
      source: row.source,
      externalEventId: row.externalEventId,
      sourceRef,
      status: row.status,
      payload,
      receivedAt: row.receivedAt.toISOString(),
    };
  });
}

export async function getContactSharedContent(
  deps: Deps,
  orgId: string,
  contactId: string,
) {
  const contact = await deps.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), eq(contacts.id, contactId), isNull(contacts.deletedAt)))
    .get();
  if (!contact) throw notFound("Contact");

  const links = await deps.db
    .select({
      id: crmTrackedLinks.id,
      assetId: crmTrackedLinks.assetId,
      token: crmTrackedLinks.token,
      viewCount: crmTrackedLinks.viewCount,
      totalDwellMs: crmTrackedLinks.totalDwellMs,
      lastViewedAt: crmTrackedLinks.lastViewedAt,
      createdAt: crmTrackedLinks.createdAt,
      assetTitle: crmTrackedAssets.title,
      assetKind: crmTrackedAssets.kind,
      assetPageCount: crmTrackedAssets.pageCount,
    })
    .from(crmTrackedLinks)
    .innerJoin(crmTrackedAssets, eq(crmTrackedLinks.assetId, crmTrackedAssets.id))
    .where(and(eq(crmTrackedLinks.orgId, orgId), eq(crmTrackedLinks.contactId, contactId)))
    .orderBy(desc(crmTrackedLinks.createdAt))
    .limit(100);

  if (!links.length) return [];

  const linkIds = links.map((l) => l.id);
  const views = await deps.db
    .select({
      linkId: crmTrackedViews.linkId,
      isBot: crmTrackedViews.isBot,
      pageDwellJson: crmTrackedViews.pageDwellJson,
    })
    .from(crmTrackedViews)
    .where(and(eq(crmTrackedViews.orgId, orgId), inIds(crmTrackedViews.linkId, linkIds)));

  const pageDwellByLink = new Map<string, Record<string, number>>();
  for (const v of views) {
    if (v.isBot) continue;
    const parsed = parseJsonSafe<Record<string, unknown>>(v.pageDwellJson, {});
    const target = pageDwellByLink.get(v.linkId) ?? {};
    for (const [page, ms] of Object.entries(parsed)) {
      if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) {
        target[page] = (target[page] ?? 0) + ms;
      }
    }
    pageDwellByLink.set(v.linkId, target);
  }

  return links.map((l) => ({
    id: l.id,
    assetId: l.assetId,
    title: l.assetTitle,
    kind: l.assetKind,
    pageCount: l.assetPageCount,
    token: l.token,
    url: `/t/${l.token}`,
    viewCount: l.viewCount,
    totalDwellMs: l.totalDwellMs,
    pageDwell: pageDwellByLink.get(l.id) ?? {},
    lastViewedAt: l.lastViewedAt ? l.lastViewedAt.toISOString() : null,
    createdAt: l.createdAt.toISOString(),
  }));
}

export async function getLeadStatsBySource(deps: Deps, orgId: string) {
  const nowMs = deps.now().getTime();
  const startOfDay = new Date(nowMs);
  startOfDay.setUTCHours(0, 0, 0, 0);
  const todayStartMs = startOfDay.getTime();
  const hotWindowMs = nowMs - 24 * 3_600_000;

  const rows = await deps.db
    .select({
      id: contacts.id,
      leadSource: contacts.leadSource,
      source: contacts.source,
      leadState: contacts.leadState,
      firstResponseAt: contacts.firstResponseAt,
      messageCount: contacts.messageCount,
      followUpAt: contacts.followUpAt,
      lastViewedContentAt: contacts.lastViewedContentAt,
      createdAt: contacts.createdAt,
    })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        isNull(contacts.deletedAt),
        sql`coalesce(${contacts.leadState}, '') <> 'DEDUPED_MERGED'`,
        sql`coalesce(${contacts.leadState}, '') <> 'ARCHIVED'`,
        sql`(${contacts.canonicalContactId} is null or ${contacts.canonicalContactId} not in ('__review__', '__pending__'))`,
      ),
    );

  const bySource = new Map<string, { total: number; uncontacted: number; contacted: number }>();
  let todayLeads = 0;
  let contactedLeads = 0;
  let uncontactedLeads = 0;
  let dueFollowUps = 0;
  let hotViews24h = 0;

  for (const row of rows) {
    const src = (row.leadSource || row.source || "manual").trim() || "manual";
    const bucket = bySource.get(src) ?? { total: 0, uncontacted: 0, contacted: 0 };
    bucket.total += 1;

    const isContacted =
      Boolean(row.firstResponseAt) ||
      row.leadState === "CONTACTED" ||
      row.leadState === "ENGAGED" ||
      (row.messageCount ?? 0) > 0;
    if (isContacted) {
      bucket.contacted += 1;
      contactedLeads += 1;
    } else {
      bucket.uncontacted += 1;
      uncontactedLeads += 1;
    }

    if (row.createdAt.getTime() >= todayStartMs) {
      todayLeads += 1;
    }
    if (row.followUpAt && row.followUpAt.getTime() <= nowMs) {
      dueFollowUps += 1;
    }
    if (row.lastViewedContentAt && row.lastViewedContentAt.getTime() >= hotWindowMs) {
      hotViews24h += 1;
    }

    bySource.set(src, bucket);
  }

  const sources = Array.from(bySource.entries())
    .map(([source, counts]) => ({
      source,
      total: counts.total,
      uncontacted: counts.uncontacted,
      contacted: counts.contacted,
      contactedPct: counts.total > 0 ? Math.round((counts.contacted / counts.total) * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total);

  const totalLeads = rows.length;
  return {
    sources,
    reportCard: {
      totalLeads,
      todayLeads,
      contactedLeads,
      uncontactedLeads,
      contactedPct: totalLeads > 0 ? Math.round((contactedLeads / totalLeads) * 100) : 0,
      dueFollowUps,
      hotViews24h,
    },
  };
}

// ---------------------------------------------------------------------------
// Bulk Lead Actions (Reassign, Round-Robin, Mark/Unmark, Group, Sequence, Archive)
// ---------------------------------------------------------------------------

export type BulkLeadActionKind =
  | "reassign"
  | "round_robin_reassign"
  | "mark_contacted"
  | "mark_uncontacted"
  | "add_group"
  | "enroll_sequence"
  | "archive";

export async function bulkLeadAction(
  deps: Deps,
  orgId: string,
  actorId: string,
  input: {
    contactIds: string[];
    action: BulkLeadActionKind;
    ownerUserId?: string;
    groupId?: string;
    sequenceId?: string;
  },
): Promise<{ ok: true; action: BulkLeadActionKind; updated: number; failed: number }> {
  const uniqueIds = Array.from(new Set(input.contactIds.map((id) => id.trim()).filter(Boolean))).slice(0, 200);
  if (uniqueIds.length === 0) {
    throw badRequest("Select at least one lead.");
  }

  const liveRows = await deps.db
    .select({
      id: contacts.id,
      firstResponseAt: contacts.firstResponseAt,
    })
    .from(contacts)
    .where(and(eq(contacts.orgId, orgId), inIds(contacts.id, uniqueIds), isNull(contacts.deletedAt)));

  const now = deps.now();
  let updated = 0;
  let failed = 0;

  if (input.action === "reassign") {
    const ownerUserId = input.ownerUserId?.trim();
    if (!ownerUserId) throw badRequest("Choose a team member to reassign leads to.");
    const { reassignLeadManually } = await import("./assignment");
    for (const row of liveRows) {
      try {
        await reassignLeadManually(deps, {
          orgId,
          contactId: row.id,
          ownerUserId,
          actorId,
          reason: "Bulk reassign",
        });
        updated += 1;
      } catch {
        failed += 1;
      }
    }
    return { ok: true, action: input.action, updated, failed };
  }

  if (input.action === "round_robin_reassign") {
    const [dutyRows, memberRows] = await Promise.all([
      deps.db
        .select({ userId: memberDutyStatus.userId, onDuty: memberDutyStatus.onDuty })
        .from(memberDutyStatus)
        .where(eq(memberDutyStatus.orgId, orgId)),
      deps.db
        .select({ userId: members.userId })
        .from(members)
        .where(eq(members.organizationId, orgId)),
    ]);
    const onDutyIds = dutyRows.filter((d) => d.onDuty).map((d) => d.userId);
    const pool = onDutyIds.length > 0 ? onDutyIds : memberRows.map((m) => m.userId);
    if (pool.length === 0) throw badRequest("No team members available for round-robin assignment.");
    const { reassignLeadManually } = await import("./assignment");
    for (let i = 0; i < liveRows.length; i += 1) {
      const targetUserId = pool[i % pool.length]!;
      try {
        await reassignLeadManually(deps, {
          orgId,
          contactId: liveRows[i]!.id,
          ownerUserId: targetUserId,
          actorId,
          reason: "Bulk round-robin reassign",
        });
        updated += 1;
      } catch {
        failed += 1;
      }
    }
    return { ok: true, action: input.action, updated, failed };
  }

  if (input.action === "mark_contacted") {
    for (const row of liveRows) {
      await deps.db
        .update(contacts)
        .set({
          leadState: "CONTACTED",
          firstResponseAt: row.firstResponseAt ?? now,
          lastContactAt: now,
          updatedAt: now,
        })
        .where(and(eq(contacts.orgId, orgId), eq(contacts.id, row.id)));
      await appendContactTimelineEvent(deps, {
        orgId,
        contactId: row.id,
        kind: "lead.marked_contacted",
        title: "Marked as contacted",
        summary: "Updated via bulk action",
        actorId,
        occurredAt: now,
      });
      updated += 1;
    }
    return { ok: true, action: input.action, updated, failed };
  }

  if (input.action === "mark_uncontacted") {
    for (const row of liveRows) {
      await deps.db
        .update(contacts)
        .set({
          leadState: "ASSIGNED",
          firstResponseAt: null,
          updatedAt: now,
        })
        .where(and(eq(contacts.orgId, orgId), eq(contacts.id, row.id)));
      await appendContactTimelineEvent(deps, {
        orgId,
        contactId: row.id,
        kind: "lead.marked_uncontacted",
        title: "Marked as uncontacted",
        summary: "Updated via bulk action",
        actorId,
        occurredAt: now,
      });
      updated += 1;
    }
    return { ok: true, action: input.action, updated, failed };
  }

  if (input.action === "add_group") {
    const groupId = input.groupId?.trim();
    if (!groupId) throw badRequest("Choose a group to add leads to.");
    for (const row of liveRows) {
      try {
        await assignContactGroup(deps, orgId, row.id, groupId);
        updated += 1;
      } catch {
        failed += 1;
      }
    }
    return { ok: true, action: input.action, updated, failed };
  }

  if (input.action === "enroll_sequence") {
    const sequenceId = input.sequenceId?.trim();
    if (!sequenceId) throw badRequest("Choose a sequence to enroll leads into.");
    const { enrollContactInSequence } = await import("./sequences");
    for (const row of liveRows) {
      try {
        await enrollContactInSequence(deps, {
          orgId,
          sequenceId,
          contactId: row.id,
          enrolledBy: actorId,
        });
        updated += 1;
      } catch {
        failed += 1;
      }
    }
    return { ok: true, action: input.action, updated, failed };
  }

  // archive
  for (const row of liveRows) {
    await deps.db
      .update(contacts)
      .set({
        leadState: "ARCHIVED",
        updatedAt: now,
      })
      .where(and(eq(contacts.orgId, orgId), eq(contacts.id, row.id)));
    await appendContactTimelineEvent(deps, {
      orgId,
      contactId: row.id,
      kind: "lead.archived",
      title: "Lead archived",
      summary: "Archived via bulk action",
      actorId,
      occurredAt: now,
    });
    updated += 1;
  }
  return { ok: true, action: input.action, updated, failed };
}
