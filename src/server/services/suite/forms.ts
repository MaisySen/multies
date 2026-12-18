/**
 * Public forms: a link anyone can fill in (/f/<slug>). Each submission makes a task (with the
 * answers in its notes), a contact, or a review entry. Spam protection: a hidden honeypot field,
 * a minimum fill time, a per-sender rate limit, and the built-in spam shield when Forms plus is on.
 */
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import type { Deps } from "../../context";
import { formSubmissions, forms, organizations } from "../../db/schema";
import { randomToken } from "../../lib/crypto";
import { HttpError, notFound } from "../../lib/errors";
import { assertWritable, createdBy, iso, recordWrite, sortableId, type SuiteActor } from "./common";
import { hashFormSenderIp, loadPublicFormBySlug } from "../forms/common";
import { mappedLeadName } from "../forms/lead-name";
import { createTask, getProject, parseAssignee, validateAssignee } from "./tasks";
import { requireShield } from "../spam-shield";
import { releaseCap, reserveCap, td7Completed, td7Guard, td7Public } from "../forms-td7/pro"; // TD7
import { deliverWebhook, formsPlusOn, submissionExtras, webhookPayload } from "../forms-plus/plus";
import { fillVariables, parsePlus, pickHidden } from "@/shared/forms-plus";
import type { ShieldAnswer } from "@/shared/spam-shield";
import { checkAnswers, checkLogic, cleanLogic, FORM_FIELD_TYPES, isLayout, isUpload, LOGIC_OPS, MAX_ROUTES, normaliseLogic, normaliseRules, pickRoute, TD2_FIELD_TYPES, VALUELESS_OPS, type FieldLogic, type FormFieldType, type FormRoute, type LogicField } from "@/shared/form-logic";
import { FILE_KINDS, parseTd2, type Td2Settings } from "@/shared/forms-td2";
import { attachUploads, checkFormImages, releaseUploads, uploadSummary } from "../forms-td2/uploads";
import { featureOn, featureVariesByWorkspace } from "../console/flags"; // OPS1 feature flags
import {
  definitionV2ToLegacyFields,
  evaluateFormGraph,
  fillRecall,
  isInputBlock,
  type EvaluatedFormGraph,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import type { ConsentChannel } from "@/shared/lead-contracts";

export type FieldType = FormFieldType;
/** R31: a field can carry "show this question if" logic and answer rules (src/shared/form-logic.ts). */
export interface FormField extends LogicField { placeholder?: string }
type FormRow = typeof forms.$inferSelect;

/** Submissions allowed from one sender per form in ten minutes. */
export const SUBMISSIONS_PER_WINDOW = 5;
/** A real person takes longer than this to fill in a form; bots post at once. */
export const MIN_FILL_MS = 1500;

export const DEFAULT_TASK_FIELDS: FormField[] = [
  { id: "name", label: "Your name", type: "text", required: true },
  { id: "email", label: "Email", type: "email", required: true },
  { id: "subject", label: "What do you need?", type: "text", required: true },
  { id: "details", label: "Details", type: "textarea", required: false },
];

const fieldId = (raw: unknown) => String(raw ?? "").trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

/** TD2: a layout block that needs no label of its own gets a plain one. */
const LAYOUT_LABEL: Partial<Record<FieldType, string>> = { paragraph: "Text", divider: "Divider", image: "Image", page: "Page" };
const KIND_IDS = FILE_KINDS.map((k) => k.id as string);

export function normaliseFields(input: unknown, opts: { td2?: boolean } = {}): FormField[] {
  const td2 = !!opts.td2;
  if (!Array.isArray(input) || !input.length) throw new HttpError(422, "validation_failed", "A form needs at least one field.");
  // TD2: layout blocks don't count toward the 30 questions; 60 items in all.
  if (td2 ? input.length > 60 : input.length > 30) throw new HttpError(422, "validation_failed", td2 ? "A form can have up to 60 items." : "A form can have up to 30 fields.");
  if (td2 && input.filter((x) => !isLayout((x as Partial<FormField>)?.type)).length > 30) throw new HttpError(422, "validation_failed", "A form can have up to 30 questions.");
  const seen = new Set<string>();
  const fields = input.map((raw, i) => {
    const f = raw as Partial<FormField>;
    // Off: a new type is refused exactly as the request check did before TD2.
    if (!td2 && TD2_FIELD_TYPES.includes(f.type as FieldType) && !FORM_FIELD_TYPES.includes(f.type as FieldType)) throw new HttpError(422, "validation_failed", `Invalid option: expected one of ${FORM_FIELD_TYPES.map((x) => `"${x}"`).join("|")}`, { fields: { [`fields.${i}.type`]: "Invalid option" } });
    const type = (td2 ? TD2_FIELD_TYPES : FORM_FIELD_TYPES).includes(f.type as FieldType) ? (f.type as FieldType) : "text";
    const label = String(f.label ?? "").trim().slice(0, 120) || (td2 ? LAYOUT_LABEL[type] ?? "" : "");
    if (!label) throw new HttpError(422, "validation_failed", `Field ${i + 1} needs a label.`);
    let id = fieldId(f.id) || `field_${i + 1}`;
    while (seen.has(id)) id = `${id}_${i + 1}`;
    seen.add(id);
    const withOptions = type === "select" || type === "multiselect";
    const options = withOptions ? (Array.isArray(f.options) ? [...new Set(f.options.map((o) => String(o).trim().slice(0, 120)).filter(Boolean))].slice(0, 50) : []) : undefined;
    if (withOptions && !options?.length) throw new HttpError(422, "validation_failed", `"${label}" needs at least one option.`);
    const ids = (l: FieldLogic | null) => { if (l) { l.conditions = l.conditions.map((c) => ({ ...c, field: fieldId(c.field) })); l.groups = l.groups?.map((g) => ({ ...g, conditions: g.conditions.map((c) => ({ ...c, field: fieldId(c.field) })) })); if (!l.groups) delete l.groups; } return l; };
    const logic = ids(normaliseLogic(f.logic, { td2 }));
    const rules = normaliseRules(type, f.rules);
    const layout = td2 && isLayout(type);
    // TD2: "required when" and "disabled when" on questions; upload limits; layout block content.
    const requireWhen = td2 && !layout ? ids(normaliseLogic(f.requireWhen, { td2 })) : null;
    const disableWhen = td2 && !layout ? ids(normaliseLogic(f.disableWhen, { td2 })) : null;
    if (td2 && type === "paragraph" && !String(f.text ?? "").trim()) throw new HttpError(422, "validation_failed", `Text block ${i + 1} needs some text.`);
    if (td2 && type === "image" && !/^[A-Za-z0-9_-]{4,64}$/.test(String(f.imageId ?? ""))) throw new HttpError(422, "validation_failed", `Image block ${i + 1} needs an image from Files.`);
    const extra: Partial<FormField> = !td2 ? {} : {
      ...(requireWhen ? { requireWhen } : {}), ...(disableWhen ? { disableWhen } : {}),
      ...(type === "file" ? {
        fileTypes: Array.isArray(f.fileTypes) ? [...new Set(f.fileTypes.map(String).filter((k) => KIND_IDS.includes(k)))] : [],
        maxSizeMb: Math.max(1, Math.min(10, Math.round(Number(f.maxSizeMb) || 10))),
        maxFiles: Math.max(1, Math.min(5, Math.round(Number(f.maxFiles) || 1))),
      } : {}),
      ...(type === "rating" && f.display === "stars" ? { display: "stars" as const } : {}),
      ...((type === "paragraph" || type === "heading") && f.text ? { text: String(f.text).trim().slice(0, 2000) } : {}),
      ...(type === "image" ? { imageId: String(f.imageId), imageAlt: String(f.imageAlt ?? "").trim().slice(0, 200) } : {}),
    };
    if (extra.fileTypes && !extra.fileTypes.length) delete extra.fileTypes;
    return {
      id, label, type, required: layout ? false : !!f.required, ...(options ? { options } : {}), ...(f.placeholder && !layout ? { placeholder: String(f.placeholder).slice(0, 120) } : {}),
      ...(logic ? { logic } : {}), ...(rules ? { rules } : {}), ...extra,
      // R93: hide from blind reviewers; a rating scale's end labels.
      ...(f.identity ? { identity: true } : {}),
      ...(type === "rating" && f.lowLabel ? { lowLabel: String(f.lowLabel).trim().slice(0, 40) } : {}),
      ...(type === "rating" && f.highLabel ? { highLabel: String(f.highLabel).trim().slice(0, 40) } : {}),
    } as FormField;
  });
  // R31: a condition on a question that is gone is dropped; loops and conditions on later questions are refused.
  const cleaned = cleanLogic(fields).map((f) => {
    const out = { ...f } as FormField & Record<string, unknown>;
    for (const k of ["logic", "requireWhen", "disableWhen"] as const) if (out[k] === null) delete out[k];
    return out as FormField;
  });
  const problems = checkLogic(cleaned);
  if (problems.length) throw new HttpError(422, "validation_failed", problems[0].message, { field: problems[0].field, code: problems[0].code, problems });
  return cleaned;
}

function present(f: FormRow, origin?: string, td2?: boolean) {
  return {
    id: f.id, name: f.name, description: f.description, slug: f.slug, url: `${origin ?? ""}/f/${f.slug}`,
    target: f.target, projectId: f.projectId, assigneeId: f.assigneeType && f.assigneeId ? `${f.assigneeType}:${f.assigneeId}` : null,
    createdById: f.createdById ?? null,
    fields: JSON.parse(f.fields) as FormField[], successMessage: f.successMessage, enabled: f.enabled,
    submitCount: f.submitCount, lastSubmitAt: iso(f.lastSubmitAt), triage: !!f.triage, routing: JSON.parse(f.routing || "[]") as FormRoute[], createdAt: f.createdAt.toISOString(), updatedAt: f.updatedAt.toISOString(), version: f.version,
    // R93: chat style and the Forms plus settings (secret never included).
    mode: f.mode ?? "classic", plus: parsePlus(f.plus), hasWebhook: !!f.webhookUrl,
    // TD2: progress bar and one question at a time (only with FORMS_TD2 on).
    ...(td2 ? { td2: parseTd2(f.td2) } : {}),
  };
}
export type Form = ReturnType<typeof present>;

async function formRow(deps: Deps, orgId: string, id: string) {
  const f = await deps.db.select().from(forms).where(and(eq(forms.orgId, orgId), eq(forms.id, id), isNull(forms.deletedAt))).get();
  if (!f) throw notFound("Form");
  return f;
}

export async function listForms(deps: Deps, orgId: string) {
  const origin = deps.config.appUrl;
  return (await deps.db.select().from(forms).where(and(eq(forms.orgId, orgId), isNull(forms.deletedAt))).orderBy(desc(forms.createdAt))).map((f) => present(f, origin, featureOn(deps, "formsTd2", orgId)));
}

export async function getForm(deps: Deps, orgId: string, id: string) {
  const f = await formRow(deps, orgId, id);
  const recent = await deps.db.select().from(formSubmissions).where(eq(formSubmissions.formId, f.id)).orderBy(desc(formSubmissions.createdAt)).limit(50);
  return {
    form: present(f, deps.config.appUrl, featureOn(deps, "formsTd2", orgId)),
    submissions: recent.map((s) => ({ id: s.id, data: JSON.parse(s.data) as Record<string, string>, entityType: s.entityType, entityId: s.entityId, createdAt: s.createdAt.toISOString() })),
  };
}

export interface FormInput { /** R31: the first matching rule picks the task's project and assignee. */ routing?: unknown; name: string; description?: string; target?: "task" | "contact" | "review"; projectId?: string | null; assigneeId?: string | null; fields?: unknown; successMessage?: string; enabled?: boolean; /** R21: submissions wait in Triage. */ triage?: boolean; /** TD2: progress bar and one question at a time. */ td2?: Partial<Td2Settings> }

/**
 * R31: checks routing rules against the form's questions and this workspace's projects and people.
 * A rule on a question that is gone is dropped, like a "show if" condition.
 */
export async function normaliseRouting(deps: Deps, orgId: string, fields: FormField[], raw: unknown): Promise<FormRoute[]> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HttpError(422, "validation_failed", "Routing is a list of rules.");
  if (raw.length > MAX_ROUTES) throw new HttpError(422, "validation_failed", `A form can have up to ${MAX_ROUTES} routing rules.`);
  const ids = new Set(fields.map((f) => f.id));
  const out: FormRoute[] = [];
  for (const r of raw as { when?: { field?: unknown; op?: unknown; value?: unknown }; projectId?: unknown; assigneeId?: unknown }[]) {
    const field = String(r?.when?.field ?? "").trim();
    if (!ids.has(field)) continue;
    const op = String(r?.when?.op ?? "") as FormRoute["when"]["op"];
    if (!LOGIC_OPS.includes(op)) throw new HttpError(422, "validation_failed", "A routing rule has a condition we don't understand.");
    const value = r?.when?.value === undefined || r?.when?.value === null ? "" : String(r.when.value).slice(0, 200);
    if (!VALUELESS_OPS.includes(op) && !value.trim()) throw new HttpError(422, "validation_failed", "A routing rule needs a value to match.");
    const projectId = r.projectId ? String(r.projectId) : null;
    const assigneeId = r.assigneeId ? String(r.assigneeId) : null;
    if (!projectId && !assigneeId) throw new HttpError(422, "validation_failed", "A routing rule needs a project or a person.");
    if (projectId) await getProject(deps, orgId, projectId);
    if (assigneeId) await validateAssignee(deps, orgId, parseAssignee(assigneeId));
    out.push({ when: { field, op, ...(VALUELESS_OPS.includes(op) ? {} : { value }) }, projectId, assigneeId });
  }
  return out;
}

function checkTarget(target: "task" | "contact" | "review", fields: FormField[]) {
  if (target === "contact" && !fields.some((f) => f.type === "email" && f.required && !f.logic && !f.disableWhen)) {
    throw new HttpError(422, "validation_failed", "A form that makes contacts needs an unconditional required email field.");
  }
}

export async function createForm(deps: Deps, actor: SuiteActor, input: FormInput, opts: { id?: string; retry?: boolean } = {}) {
  assertWritable(actor);
  if (opts.id && opts.retry && await deps.db.select({ id: forms.id }).from(forms).where(and(eq(forms.id, opts.id), eq(forms.orgId, actor.orgId))).get()) return present(await formRow(deps, actor.orgId, opts.id), deps.config.appUrl, featureOn(deps, "formsTd2", actor.orgId)); // R52 (MB-239): a retry under the same Idempotency-Key returns what the first attempt made
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new HttpError(422, "validation_failed", "Give the form a name.");
  const target = input.target ?? "task";
  if (target === "review" && !(await formsPlusOn(deps, actor.orgId))) throw new HttpError(422, "validation_failed", "Calls for submissions aren't on for this workspace.");
  const td2On = featureOn(deps, "formsTd2", actor.orgId);
  const fields = normaliseFields(input.fields ?? (target === "task" ? DEFAULT_TASK_FIELDS : DEFAULT_TASK_FIELDS.slice(0, 2)), { td2: td2On });
  checkTarget(target, fields);
  if (td2On) await checkFormImages(deps, actor.orgId, fields);
  const assignee = parseAssignee(input.assigneeId ?? null);
  // The project and the assignee must be this workspace's own (another workspace's id is a 404).
  if (input.projectId) await getProject(deps, actor.orgId, input.projectId);
  await validateAssignee(deps, actor.orgId, assignee);
  const now = deps.now();
  const id = opts.id ?? sortableId("frm", now.getTime());
  await deps.db.insert(forms).values({
    id, orgId: actor.orgId, name, description: (input.description ?? "").slice(0, 2000), slug: randomToken(9).replace(/[^A-Za-z0-9]/g, "").slice(0, 12).toLowerCase(),
    target, projectId: input.projectId ?? null, assigneeType: assignee?.type ?? null, assigneeId: assignee?.id ?? null,
    fields: JSON.stringify(fields), successMessage: (input.successMessage ?? "Thanks, we got it. We'll be in touch.").slice(0, 500), enabled: input.enabled ?? true,
    triage: input.triage ?? true, // AIS1 (audit row 35): on unless the creator chose off, as the web form does
    routing: JSON.stringify(await normaliseRouting(deps, actor.orgId, fields, input.routing)),
    ...(td2On && input.td2 ? { td2: JSON.stringify(parseTd2(input.td2)) } : {}),
    ...createdBy(actor), createdAt: now, updatedAt: now,
  });
  await recordWrite(deps, actor, { entityType: "form", entityId: id, op: "create", verb: "form.created", data: { name } });
  return present(await formRow(deps, actor.orgId, id), deps.config.appUrl, featureOn(deps, "formsTd2", actor.orgId));
}

export async function updateForm(deps: Deps, actor: SuiteActor, id: string, patch: Partial<FormInput>) {
  assertWritable(actor);
  const f = await formRow(deps, actor.orgId, id);
  const set: Partial<FormRow> = { updatedAt: deps.now(), version: f.version + 1 };
  if (patch.name !== undefined) { const n = patch.name.trim().slice(0, 120); if (!n) throw new HttpError(422, "validation_failed", "Give the form a name."); set.name = n; }
  if (patch.description !== undefined) set.description = patch.description.slice(0, 2000);
  if (patch.target !== undefined) {
    if (patch.target === "review" && f.target !== "review" && !(await formsPlusOn(deps, actor.orgId))) throw new HttpError(422, "validation_failed", "Calls for submissions aren't on for this workspace.");
    set.target = patch.target;
  }
  if (patch.projectId !== undefined) { if (patch.projectId) await getProject(deps, actor.orgId, patch.projectId); set.projectId = patch.projectId; }
  if (patch.assigneeId !== undefined) { const a = parseAssignee(patch.assigneeId); await validateAssignee(deps, actor.orgId, a); set.assigneeType = a?.type ?? null; set.assigneeId = a?.id ?? null; }
  if (patch.fields !== undefined) {
    const next = normaliseFields(patch.fields, { td2: featureOn(deps, "formsTd2", actor.orgId) });
    if (featureOn(deps, "formsTd2", actor.orgId)) await checkFormImages(deps, actor.orgId, next);
    set.fields = JSON.stringify(next);
  }
  if (patch.td2 !== undefined && featureOn(deps, "formsTd2", actor.orgId)) set.td2 = JSON.stringify(parseTd2({ ...parseTd2(f.td2), ...(patch.td2 ?? {}) }));
  if (patch.successMessage !== undefined) set.successMessage = patch.successMessage.slice(0, 500);
  if (patch.enabled !== undefined) set.enabled = patch.enabled;
  if (patch.triage !== undefined) set.triage = patch.triage;
  // R31: routing is checked against the fields being saved; new fields drop rules on removed questions.
  if (patch.routing !== undefined || patch.fields !== undefined) {
    const nextFields = JSON.parse(set.fields ?? f.fields) as FormField[];
    set.routing = JSON.stringify(await normaliseRouting(deps, actor.orgId, nextFields, patch.routing !== undefined ? patch.routing : JSON.parse(f.routing || "[]")));
  }
  checkTarget((set.target ?? f.target) as "task" | "contact" | "review", JSON.parse(set.fields ?? f.fields) as FormField[]);
  await deps.db.update(forms).set(set).where(eq(forms.id, id));
  await recordWrite(deps, actor, { entityType: "form", entityId: id, op: "update", version: f.version + 1, verb: "form.updated" });
  return present(await formRow(deps, actor.orgId, id), deps.config.appUrl, featureOn(deps, "formsTd2", actor.orgId));
}

export async function deleteForm(deps: Deps, actor: SuiteActor, id: string) {
  assertWritable(actor);
  const f = await formRow(deps, actor.orgId, id);
  await deps.db.update(forms).set({ deletedAt: deps.now(), enabled: false, updatedAt: deps.now(), version: f.version + 1 }).where(eq(forms.id, id));
  await recordWrite(deps, actor, { entityType: "form", entityId: id, op: "delete", version: f.version + 1, verb: "form.deleted" });
  return { ok: true };
}

/** TD7: a public upload to a closed form is refused, and a password form needs its access token first. */
export async function td7UploadGate(deps: Deps, slug: string, access: unknown) {
  if (!featureOn(deps, "formsTd7") && !featureVariesByWorkspace(deps, "formsTd7")) return; // OPS1: td7Guard checks the form's workspace
  await td7Guard(deps, await loadPublicFormBySlug(deps, slug), access);
}

/** What the public form page needs: no ids, no workspace details beyond its name. */
export async function publicForm(deps: Deps, slug: string, opts: { access?: unknown } = {}) {
  const f = await loadPublicFormBySlug(deps, slug);
  const org = await deps.db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, f.orgId)).get();
  // TD7: a closed or locked form shows its name only; no questions until it is open and unlocked.
  const td7 = await td7Public(deps, f, opts.access);
  if (td7 && (td7.closed || td7.locked)) return { name: f.name, description: td7.closed ? "" : f.description, fields: [] as FormField[], workspace: org?.name ?? "", turnstileSiteKey: null, td7 };
  // R93: chat style, the hidden field names, the bubble label, and whether the spam shield is needed.
  const plusOn = await formsPlusOn(deps, f.orgId);
  const plus = plusOn ? parsePlus(f.plus) : null;
  return {
    name: f.name, description: f.description, fields: JSON.parse(f.fields) as FormField[], workspace: org?.name ?? "", turnstileSiteKey: null,
    ...(plus ? { plus: { mode: f.mode === "chat" ? "chat" : "classic", hiddenFields: plus.hiddenFields, bubbleLabel: plus.bubbleLabel, review: f.target === "review", deadline: plus.review?.deadline ?? null } } : {}),
    // TD2: layout and pages; an image block's file id stays private (the page loads it through the form's own image path).
    ...(featureOn(deps, "formsTd2", f.orgId) ? { td2: parseTd2(f.td2), fields: (JSON.parse(f.fields) as FormField[]).map((x) => (x.type === "image" ? { ...x, imageId: undefined, hasImage: true } : x)) } : {}),
    ...(td7 ? { td7 } : {}),
  };
}

/**
 * Checks a submission against the form (R31: shared with the public page, src/shared/form-logic.ts).
 * Hidden questions are skipped and never required. Problems answer 400 with every field's error
 * in details.fields, and details.field names the first one.
 */
export function validateAnswers(fields: FormField[], raw: Record<string, unknown>, opts: { strict?: boolean } = {}) {
  const { answers, errors } = checkAnswers(fields, raw, undefined, opts);
  const first = fields.find((f) => errors[f.id]);
  if (first) throw new HttpError(400, "validation_failed", errors[first.id], { field: first.id, fields: errors });
  return answers;
}

export interface SubmitMeta {
  ip: string; turnstileToken?: string; honeypot?: string; elapsedMs?: number;
  /** R93 (Forms plus): hidden field values from the link, the spam shield answer, and where to run the webhook after the answer. */
  hidden?: Record<string, unknown>; shield?: ShieldAnswer; defer?: (p: Promise<unknown>) => void;
  /** TD7: the password access token and the resume token of a saved part. */
  td7?: { access?: unknown; resume?: unknown };
  /** Forms v2 password when the form is password-protected. */
  password?: string;
  /** Forms v3: visitor HTTP headers for 6-dimension analytics, human flag, and partial completion cancellation. */
  headers?: { userAgent?: string | null; acceptLanguage?: string | null; referer?: string | null; country?: string | null };
  isHuman?: boolean;
  isSimulator?: boolean;
  partialId?: string;
}

function cleanHiddenVal(v: unknown): string {
  if (v === undefined || v === null) return "";
  return String(v).replace(/[\r\n]+/g, " ").trim().slice(0, 200);
}

function collectV2Hidden(
  def: FormDefinitionV2,
  rawHidden: Record<string, unknown> | undefined,
  plusHiddenKeys: string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHidden || typeof rawHidden !== "object" || Array.isArray(rawHidden)) return out;

  const allowed = new Set<string>(["_device", "_locale"]);
  for (const b of def.blocks) {
    if (b.type === "hidden") {
      if (b.hiddenKey?.trim()) allowed.add(b.hiddenKey.trim().toLowerCase());
      allowed.add(b.id.toLowerCase());
    }
  }
  for (const k of plusHiddenKeys) allowed.add(k.toLowerCase());

  for (const [rawKey, rawVal] of Object.entries(rawHidden)) {
    const key = rawKey.trim().slice(0, 64);
    if (!key) continue;
    const lower = key.toLowerCase();
    if (!lower.startsWith("utm_") && !allowed.has(lower)) continue;
    const val = cleanHiddenVal(rawVal);
    if (val) out[key] = val;
  }
  return out;
}

function preserveV2Answers(
  def: FormDefinitionV2,
  raw: Record<string, unknown>,
  visibleBlockIds: string[],
): Record<string, unknown> {
  const visSet = new Set(visibleBlockIds);
  const out: Record<string, unknown> = {};
  for (const b of def.blocks) {
    if (!visSet.has(b.id) || !isInputBlock(b.type)) continue;
    const v = raw[b.id];
    if (v === undefined || v === null) continue;
    if (typeof v === "string") {
      const limit = b.type === "signature" ? 300_000 : 20_000;
      const trimmed = v.trim();
      if (trimmed !== "") out[b.id] = trimmed.slice(0, limit);
    } else if (typeof v === "number") {
      if (Number.isFinite(v)) out[b.id] = v;
    } else if (typeof v === "boolean") {
      out[b.id] = v;
    } else if (Array.isArray(v)) {
      const cleaned = v.filter((item) => item !== undefined && item !== null);
      if (cleaned.length > 0) out[b.id] = cleaned;
    } else if (typeof v === "object") {
      out[b.id] = v;
    }
  }
  return out;
}

function formatAnswerLineValue(val: unknown, block?: Pick<FormBlockV2, "type">): string {
  if (val === undefined || val === null || val === "") return "";
  if (block?.type === "signature" && typeof val === "string" && val.startsWith("data:image/")) {
    return "Signed";
  }
  if (typeof val === "string") {
    if (block && isUpload(block.type as FormFieldType)) return uploadSummary(block as Pick<LogicField, "type">, val);
    return val;
  }
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) return val.map((x) => (typeof x === "object" && x !== null ? JSON.stringify(x) : String(x))).join(", ");
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    if (block?.type === "address") {
      return [rec.line1 ?? rec.street, rec.line2, rec.city, rec.state, rec.postalCode ?? rec.zip, rec.country]
        .filter((x) => typeof x === "string" && x.trim())
        .join(", ");
    }
    if (block?.type === "payment") {
      const status = typeof rec.paymentStatus === "string" ? rec.paymentStatus : typeof rec.status === "string" ? rec.status : "recorded";
      return `Payment (${status})`;
    }
    return JSON.stringify(val);
  }
  return String(val);
}

function detectV2ConsentChannel(def: FormDefinitionV2, answers: Record<string, unknown>): ConsentChannel | undefined {
  for (const b of def.blocks) {
    if (b.type !== "checkbox" || !b.consentChannel) continue;
    const v = answers[b.id];
    if (v === true || v === "true" || v === "yes" || v === "on" || v === "1" || v === 1) {
      return b.consentChannel;
    }
  }
  return undefined;
}

function extractPaymentInfo(def: FormDefinitionV2, answers: Record<string, unknown>, evaluated: EvaluatedFormGraph): {
  paymentIntentId: string | null;
  paymentStatus: string | null;
  paymentAmountCents: number | null;
  paymentCurrency: string | null;
} {
  const visSet = new Set(evaluated.visibleBlockIds);
  const payBlock = def.blocks.find((b) => b.type === "payment" && visSet.has(b.id));
  if (!payBlock) {
    return { paymentIntentId: null, paymentStatus: null, paymentAmountCents: null, paymentCurrency: null };
  }
  const ans = answers[payBlock.id];
  const rec = ans && typeof ans === "object" && !Array.isArray(ans) ? (ans as Record<string, unknown>) : null;
  const rawIntent =
    (typeof rec?.paymentIntentId === "string" ? rec.paymentIntentId.trim() : "") ||
    (typeof rec?.intentId === "string" ? rec.intentId.trim() : "") ||
    (typeof ans === "string" && ans.trim().startsWith("pi_") ? ans.trim() : "");
  const rawStatus =
    (typeof rec?.paymentStatus === "string" ? rec.paymentStatus.trim() : "") ||
    (typeof rec?.status === "string" ? rec.status.trim() : "");
  const normalizedStatus = rawStatus === "succeeded" ? "paid" : rawStatus || (rawIntent ? "pending" : null);
  const currency = (payBlock.paymentCurrency || def.settings.defaultCurrency || "AUD").toUpperCase();
  const amountCents = evaluated.priceCents > 0 ? evaluated.priceCents : (typeof payBlock.paymentAmountCents === "number" ? Math.max(0, Math.round(payBlock.paymentAmountCents)) : null);

  return {
    paymentIntentId: rawIntent || null,
    paymentStatus: normalizedStatus,
    paymentAmountCents: amountCents,
    paymentCurrency: amountCents !== null || rawIntent ? currency : null,
  };
}

/**
 * A public submission. Spam is refused quietly where a bot can't learn from the answer:
 * a filled honeypot or an instant post gets the normal thank-you and creates nothing.
 */
export async function submitForm(deps: Deps, slug: string, raw: Record<string, unknown>, meta: SubmitMeta) {
  const f = await loadPublicFormBySlug(deps, slug);
  const td7 = await td7Guard(deps, f, meta.td7?.access); // TD7: close date, response cap and password, on the server
  const reviewDeadline = f.target === "review" ? parsePlus(f.plus).review?.deadline : null;
  if (reviewDeadline && reviewDeadline < deps.now().toISOString().slice(0, 10)) {
    throw new HttpError(410, "form_closed", "This call for submissions has closed.");
  }
  const thanks = { ok: true, message: f.successMessage };
  if (meta.honeypot || (meta.elapsedMs !== undefined && meta.elapsedMs < MIN_FILL_MS)) return thanks;
  // R93: with Forms plus on, public answers carry the spam shield (signed challenge, proof of work, one use).
  const plusOn = await formsPlusOn(deps, f.orgId);
  if (plusOn) await requireShield(deps, "fplus", meta.shield);
  const ipHash = await hashFormSenderIp(deps, meta.ip);
  const since = new Date(deps.now().getTime() - 10 * 60_000);
  const recent = await deps.db.select({ n: sql<number>`count(*)` }).from(formSubmissions)
    .where(and(eq(formSubmissions.formId, f.id), eq(formSubmissions.ipHash, ipHash), gte(formSubmissions.createdAt, since))).get();
  if (Number(recent?.n ?? 0) >= SUBMISSIONS_PER_WINDOW) throw new HttpError(429, "rate_limited", "That's a lot of submissions. Please try again in a few minutes.");

  const td2On = featureOn(deps, "formsTd2", f.orgId);
  const v2On = featureOn(deps, "formsV2", f.orgId);
  const isV2Form = v2On && (f.publishedVersion > 0 || Boolean(f.definitionV2));

  let fields: FormField[];
  let v2Def: FormDefinitionV2 | null = null;
  let v2Eval: EvaluatedFormGraph | null = null;
  let storedAnswers: Record<string, unknown>;
  let stringAnswers: Record<string, string>;
  let collectedHidden: Record<string, string>;

  const plus = plusOn ? parsePlus(f.plus) : null;

  if (isV2Form) {
    const { getFormDefinitionV2 } = await import("../forms/versions");
    const which = f.publishedVersion > 0 ? "published" : "draft";
    const loaded = await getFormDefinitionV2(deps, f.orgId, f.id, which);
    v2Def = loaded.definition;

    // V2 password, close date, submission cap, and duplicate prevention guards
    if (v2Def.settings.password) {
      const { safeEqual } = await import("../../lib/crypto");
      const provided = typeof meta.password === "string" ? meta.password : "";
      if (!provided || !safeEqual(provided, v2Def.settings.password)) {
        throw new HttpError(401, "password_required", "Enter the form password to submit.");
      }
    }
    if (v2Def.settings.closeAt) {
      const closeMs = Date.parse(v2Def.settings.closeAt);
      if (Number.isFinite(closeMs) && closeMs <= deps.now().getTime()) {
        throw new HttpError(410, "form_closed", v2Def.settings.closedMessage || "This form is closed.");
      }
    }
    if (typeof v2Def.settings.maxSubmissions === "number" && v2Def.settings.maxSubmissions > 0 && f.submitCount >= v2Def.settings.maxSubmissions) {
      throw new HttpError(410, "form_closed", v2Def.settings.closedMessage || "This form has reached its submission limit.");
    }
    if (v2Def.settings.preventDuplicates) {
      const prior = await deps.db
        .select({ id: formSubmissions.id })
        .from(formSubmissions)
        .where(and(eq(formSubmissions.formId, f.id), eq(formSubmissions.ipHash, ipHash), isNull(formSubmissions.deletedAt)))
        .get();
      if (prior) {
        throw new HttpError(409, "duplicate_submission", "You have already submitted this form.");
      }
    }

    collectedHidden = collectV2Hidden(v2Def, meta.hidden, plus?.hiddenFields ?? []);
    v2Eval = evaluateFormGraph(v2Def, raw, collectedHidden, { validateRequired: true });
    if (v2Eval.submissionBlock) {
      throw new HttpError(422, "submission_blocked", v2Eval.submissionBlock.message);
    }
    const firstErrId = v2Def.blocks.find((b) => v2Eval!.errors[b.id])?.id ?? Object.keys(v2Eval.errors)[0];
    if (firstErrId) {
      throw new HttpError(400, "validation_failed", v2Eval.errors[firstErrId], { field: firstErrId, fields: v2Eval.errors });
    }

    storedAnswers = preserveV2Answers(v2Def, raw, v2Eval.visibleBlockIds);
    fields = definitionV2ToLegacyFields(v2Def);
    stringAnswers = {};
    for (const b of v2Def.blocks) {
      if (!isInputBlock(b.type)) continue;
      const val = storedAnswers[b.id];
      if (val === undefined || val === null) continue;
      stringAnswers[b.id] = Array.isArray(val) ? val.map(String).join(", ") : typeof val === "object" ? JSON.stringify(val) : String(val);
    }
  } else {
    fields = JSON.parse(f.fields) as FormField[];
    stringAnswers = validateAnswers(fields, raw, { strict: td2On });
    storedAnswers = stringAnswers;
    collectedHidden = plus ? pickHidden(plus.hiddenFields, meta.hidden) : {};
  }

  const now = deps.now();
  const sid = sortableId("fsb", now.getTime());
  // TD7: one place under the response cap, taken atomically before any upload is tied; given back if saving fails.
  const reserved = td7 ? await reserveCap(deps, f, td7) : false;
  let uploads = 0;
  try {
    uploads = (td2On || isV2Form) ? await attachUploads(deps, f.id, fields, stringAnswers, ipHash, sid) : 0;
    return await saveSubmission(deps, f, fields, storedAnswers, stringAnswers, collectedHidden, meta, {
      thanks, plusOn, plus, ipHash, reserved, td7: !!td7, now, sid, v2Def, v2Eval,
    });
  } catch (err) {
    if (uploads) await releaseUploads(deps, sid).catch(() => undefined);
    if (reserved) await releaseCap(deps, f);
    throw err;
  }
}

async function saveSubmission(
  deps: Deps,
  f: FormRow,
  fields: FormField[],
  storedAnswers: Record<string, unknown>,
  stringAnswers: Record<string, string>,
  hidden: Record<string, string>,
  meta: SubmitMeta,
  ctx: {
    thanks: { ok: boolean; message: string };
    plusOn: boolean;
    plus: ReturnType<typeof parsePlus> | null;
    ipHash: string;
    reserved: boolean;
    td7: boolean;
    now: Date;
    sid: string;
    v2Def: FormDefinitionV2 | null;
    v2Eval: EvaluatedFormGraph | null;
  },
) {
  const { thanks, plus, ipHash, now, sid, v2Def, v2Eval } = ctx;
  const system: SuiteActor = { orgId: f.orgId, userId: "", email: "", name: `Form: ${f.name}`, system: true };

  const blockById = new Map<string, FormBlockV2>((v2Def?.blocks ?? []).map((b) => [b.id, b]));
  const lines = v2Def
    ? v2Def.blocks
        .filter((b) => isInputBlock(b.type) && b.type !== "hidden" && storedAnswers[b.id] !== undefined)
        .map((b) => {
          const text = formatAnswerLineValue(storedAnswers[b.id], b);
          return b.type === "textarea" ? `${b.label}:\n${text}` : `${b.label}: ${text}`;
        })
    : fields
        .filter((x) => stringAnswers[x.id])
        .map((x) => (x.type === "textarea" ? `${x.label}:\n${stringAnswers[x.id]}` : `${x.label}: ${isUpload(x.type) ? uploadSummary(x, stringAnswers[x.id]) : stringAnswers[x.id]}`));

  const emailField = fields.find((x) => x.type === "email" && stringAnswers[x.id]);
  const phoneField = fields.find((x) => x.type === "phone" && stringAnswers[x.id]);
  const nameField = fields.find((x) => /name/i.test(x.id) || /name/i.test(x.label));
  const crmV2On = featureOn(deps, "crmLeadsV2", f.orgId);

  let entity: { type: "task" | "contact"; id: string } | null;
  // R93: a call for submissions keeps each entry for review; no task or contact is made.
  if (f.target === "review") {
    entity = null;
  } else if (f.target === "contact") {
    if (crmV2On) {
      const emailVal = emailField ? stringAnswers[emailField.id].trim().toLowerCase() : null;
      const phoneVal = phoneField ? stringAnswers[phoneField.id].trim() : null;
      const nameOnly = !emailVal && !phoneVal && v2Def
        ? v2Def.actions.filter(node => !node.when).map(node => mappedLeadName(v2Def, storedAnswers, node)).find(Boolean)
        : undefined;
      if (!emailVal && !phoneVal && !nameOnly) {
        const fallback = fields.find((x) => x.type === "email") ?? fields.find((x) => x.type === "phone");
        throw new HttpError(
          422,
          "validation_failed",
          "An email address or phone number is required.",
          fallback ? { field: fallback.id, fields: { [fallback.id]: `Please fill in "${fallback.label}".` } } : undefined,
        );
      }
      const { ingestFromFormSubmission } = await import("../crm/adapters/index");
      const consentChannel = v2Def ? detectV2ConsentChannel(v2Def, storedAnswers) : undefined;
      const ingested = await ingestFromFormSubmission(deps, {
        orgId: f.orgId,
        formId: f.id,
        submissionId: `form:${sid}`,
        answers: storedAnswers,
        name: nameOnly || (nameField && stringAnswers[nameField.id] ? stringAnswers[nameField.id] : undefined),
        allowNameOnly: !!nameOnly,
        email: emailVal,
        phone: phoneVal,
        ...(consentChannel ? { consentChannel } : {}),
      });
      entity = { type: "contact", id: ingested.canonicalContactId || ingested.contactId };
    } else {
      if (!emailField) {
        const fallback = fields.find((x) => x.type === "email");
        throw new HttpError(422, "validation_failed", "An email address is required.", fallback ? { field: fallback.id, fields: { [fallback.id]: `Please fill in "${fallback.label}".` } } : undefined);
      }
      const email = stringAnswers[emailField.id];
      const { contactIdFor, createContact, updateContact } = await import("./contacts");
      const existing = await contactIdFor(deps, f.orgId, email);
      const c = existing
        ? await updateContact(deps, system, existing, { ...(nameField && stringAnswers[nameField.id] ? { name: stringAnswers[nameField.id] } : {}), ...(phoneField ? { phone: stringAnswers[phoneField.id] } : {}) })
        : await createContact(deps, system, { email, name: nameField ? stringAnswers[nameField.id] : undefined, phone: phoneField ? stringAnswers[phoneField.id] : undefined, notes: `From the form "${f.name}".\n\n${lines.join("\n")}` });
      entity = { type: "contact", id: c.id };
    }
  } else {
    const titleField = fields.find((x) => x.type === "text" && x.id !== nameField?.id && stringAnswers[x.id]);
    const who = nameField && stringAnswers[nameField.id] ? stringAnswers[nameField.id] : emailField ? stringAnswers[emailField.id] : "";
    const title = (titleField ? stringAnswers[titleField.id] : `${f.name}${who ? ` from ${who}` : ""}`).slice(0, 300);
    // R31: the first routing rule that matches picks the project and the assignee.
    const route = pickRoute(fields, JSON.parse(f.routing || "[]") as FormRoute[], stringAnswers);
    const routedAssignee = route?.assigneeId ? parseAssignee(route.assigneeId) : null;
    const t = await createTask(deps, system, {
      title, notes: `Sent through the form "${f.name}".\n\n${lines.join("\n\n")}`, projectId: route?.projectId ?? f.projectId ?? undefined,
      assignee: routedAssignee ?? (f.assigneeType && f.assigneeId ? { type: f.assigneeType, id: f.assigneeId } : undefined), labels: ["form"],
      // R21: the form's own "Send to triage" switch, or the project's Triage setting.
      triage: { source: "form", when: f.triage ? "always" : "if_project", from: emailField ? stringAnswers[emailField.id] || null : null },
    });
    entity = { type: "task", id: t.id };
    if (emailField) {
      const { contactIdFor } = await import("./contacts");
      const { link } = await import("./tasks");
      const cid = await contactIdFor(deps, f.orgId, stringAnswers[emailField.id]);
      if (cid) await link(deps, f.orgId, { type: "task", id: t.id }, { type: "contact", id: cid }, "about");
    }
  }

  // R93: hidden values from the link and the NPS or CSAT score are stored with the answer.
  const extras = plus ? submissionExtras(fields, stringAnswers, hidden) : {};
  let pdfToken: string | null = null;
  if (v2Def && v2Eval) {
    try {
      const { signSubmissionPdfToken } = await import("../forms/pdf");
      pdfToken = await signSubmissionPdfToken(deps, f.orgId, f.id, sid);
    } catch {
      pdfToken = null;
    }
  }
  const utm: Record<string, string> = {};
  for (const [k, v] of Object.entries(hidden)) {
    if (k.toLowerCase().startsWith("utm_") && v) utm[k] = v;
  }
  const { detectIsHuman, parseVisitorAnalyticsMeta, signSubmissionShareToken } = await import("../forms/analytics");
  const analyticsMeta = parseVisitorAnalyticsMeta({
    headers: meta.headers,
    utm,
    hidden,
    fallbackLocale: f.locale,
  });
  const isHuman = detectIsHuman({
    userAgent: meta.headers?.userAgent,
    honeypot: meta.honeypot,
    elapsedMs: meta.elapsedMs,
    isSimulator: meta.isSimulator,
    explicitIsHuman: meta.isHuman,
  });
  const shareToken = await signSubmissionShareToken(deps, f.orgId, f.id, sid).catch(() => null);
  const payment = v2Def && v2Eval ? extractPaymentInfo(v2Def, storedAnswers, v2Eval) : null;
  const metaJson = Object.keys(hidden).length ? JSON.stringify({ hidden }) : (extras as { meta?: string | null }).meta ?? null;

  await Promise.all([
    deps.db.insert(formSubmissions).values({
      id: sid, orgId: f.orgId, formId: f.id, data: JSON.stringify(storedAnswers),
      entityType: entity?.type ?? null, entityId: entity?.id ?? null, ipHash, createdAt: now, ...extras,
      ...(metaJson ? { meta: metaJson } : {}),
      analyticsMetaJson: JSON.stringify(analyticsMeta),
      isHuman,
      ...(v2Eval ? {
        version: f.publishedVersion || f.draftVersion || 1,
        score: v2Eval.score,
        variablesJson: JSON.stringify(v2Eval.variables),
        outcomeId: v2Eval.outcome?.id ?? null,
        paymentIntentId: payment?.paymentIntentId ?? null,
        paymentStatus: payment?.paymentStatus ?? null,
        paymentAmountCents: payment?.paymentAmountCents ?? null,
        paymentCurrency: payment?.paymentCurrency ?? null,
        durationMs: meta.elapsedMs !== undefined ? Math.max(0, Math.round(meta.elapsedMs)) : null,
        utmJson: Object.keys(utm).length ? JSON.stringify(utm) : null,
        pdfToken,
      } : {}),
    }),
    ...(ctx.reserved ? [] : [deps.db.update(forms).set({ submitCount: sql`${forms.submitCount} + 1`, lastSubmitAt: now }).where(eq(forms.id, f.id))]),
  ]);
  if (ctx.td7) await td7Completed(deps, f, meta.td7?.resume); // TD7: completion count; the saved part is removed
  const submittedEmail = emailField ? stringAnswers[emailField.id] : null;
  const resumePartialId =
    meta.partialId ??
    (typeof meta.td7?.resume === "string" && meta.td7.resume.includes(".") ? meta.td7.resume.split(".")[0] : null);
  if (submittedEmail || resumePartialId) {
    const { cancelPartialFormReminders } = await import("../forms/notifications");
    await cancelPartialFormReminders(deps, {
      formId: f.id,
      partialId: resumePartialId,
      email: submittedEmail,
    }).catch(() => undefined);
  }
  await recordWrite(deps, system, { entityType: "form", entityId: f.id, op: "update", verb: "form.submitted", data: { submissionId: sid, entity },
    event: "form.submitted", eventData: { formId: f.id, form: f.name, submissionId: sid, answers: storedAnswers, created: entity } });
  // R90: flows on "a form is sent".
  await (await import("./flows")).fireFlows(deps, f.orgId, "form_submitted", { formId: f.id, form: f.name, summary: lines.join("\n").slice(0, 4000), email: emailField ? stringAnswers[emailField.id] : "", name: nameField ? stringAnswers[nameField.id] ?? "" : "", link: `${deps.config.appUrl}/app/forms/${f.id}/edit?tab=results` }, sid);
  if (featureOn(deps, "teamaiTd8", f.orgId)) await (await import("../teamai-td8")).onFormResponse(deps, f.orgId, f.id, sid); // TD8: routines on a form response
  let v2Actions: import("../forms/actions").ActionExecutionResult[] | undefined;
  const pdfUrl = pdfToken ? `${deps.config.appUrl}/api/public/forms/pdf/${encodeURIComponent(pdfToken)}` : undefined;
  if (v2Def && v2Eval) {
    const { executePostSubmitActions } = await import("../forms/actions");
    // Workers keep the request alive via waitUntil. The long-lived Node server
    // can run the same caught promise in the background without blocking submit.
    const deferWebhook = meta.defer ?? (deps.runtime === "node" ? (work: Promise<unknown>) => { void work; } : undefined);
    const executed = await executePostSubmitActions(deps, {
      deferWebhook,
      orgId: f.orgId, formId: f.id, submissionId: sid, definition: v2Def, answers: storedAnswers, hidden, evaluated: v2Eval,
    });
    if (v2Def.actions?.length) {
      v2Actions = executed;
    }
    const { queueFormNotificationsV2 } = await import("../forms/notifications");
    await queueFormNotificationsV2(deps, {
      orgId: f.orgId, formId: f.id, submissionId: sid, definition: v2Def, answers: storedAnswers, hidden, variables: v2Eval.variables, pdfUrl,
    }).catch((err) => deps.reportError?.(err, { where: "form_v2_notify" }));
    if (f.webhookUrl) {
      const { enqueueFormWebhookV2 } = await import("../forms/webhooks");
      await enqueueFormWebhookV2(deps, {
        defer: deferWebhook,
        orgId: f.orgId, formId: f.id, submissionId: sid,
        payload: {
          event: "form.submitted",
          formId: f.id,
          submissionId: sid,
          answers: storedAnswers,
          hidden,
          variables: v2Eval.variables,
          outcomeId: v2Eval.outcome?.id ?? null,
          ...(pdfUrl ? { submissionPdfUrl: pdfUrl } : {}),
          createdAt: now.toISOString(),
        },
      }).catch((err) => deps.reportError?.(err, { where: "form_v2_webhook" }));
    }
  } else if (plus && f.webhookUrl && f.webhookSecret && !plus.webhookPaused) {
    // R93: the form's own signed webhook, once, after the answer is saved (never holds up the visitor).
    const p = deliverWebhook(deps, f, webhookPayload(f, { id: sid, answers: stringAnswers, hidden, score: (extras as { score?: number | null }).score ?? null, createdAt: now }), sid)
      .catch((err) => deps.reportError?.(err, { where: "form_webhook" }));
    if (meta.defer) meta.defer(p); else await p;
  }
  void blockById;
  const message = v2Def && v2Eval
    ? fillRecall(f.successMessage, { answers: storedAnswers, hidden, variables: v2Eval.variables, blocks: v2Def.blocks }).trim() || f.successMessage
    : plus
      ? fillVariables(f.successMessage, stringAnswers, hidden).trim() || f.successMessage
      : f.successMessage;
  return {
    ...thanks,
    submissionId: sid,
    message,
    created: entity,
    ...(v2Eval ? {
      variables: v2Eval.variables,
      outcome: v2Eval.outcome,
      redirectUrl: v2Eval.redirectUrl,
      ...(pdfUrl ? { pdfUrl } : {}),
      ...(shareToken ? { shareToken } : {}),
      ...(v2Actions ? { actions: v2Actions } : {}),
    } : {}),
  };
}
