import { and, asc, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import {
  contactGroups,
  contacts,
  crmCustomFields,
  crmCustomValues,
  crmGroups,
  crmLeadStages,
  deals,
} from "../../db/schema";
import { newId } from "../../lib/crypto";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { appendContactTimelineEvent } from "./timeline";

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
