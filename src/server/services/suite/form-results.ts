/**
 * R31: a form's results. Responses as a table (sort, search, date filter, pages), a summary per
 * question (counts for choices, average/min/max for numbers, latest answers for text), a CSV
 * export, and setting one question's logic and rules. Reads go page by page so a busy form never
 * pulls every row in one statement, and nothing here writes except form_logic_set.
 */
import { and, asc, desc, eq, getTableColumns, gte, isNull, lt, sql, type SQL } from "drizzle-orm";
import type { Deps } from "../../context";
import { submissionEvent, submissionContact } from "./response-contact";
import { contacts, leadEvents, formSubmissions, formUploads, forms } from "../../db/schema";
import { HttpError, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { answerList, isLayout, isUpload, MULTI_SEPARATOR, normaliseLogic, normaliseRules, ratingRange, UPLOAD_ID, type FieldLogic, type FieldRules } from "@/shared/form-logic";
import { isInputBlock, type FormBlockV2, type FormDefinitionV2 } from "@/shared/form-engine-v2";
import { parsePlus, scoreField } from "@/shared/forms-plus";
import type { SuiteActor } from "./common";
import { normaliseFields, updateForm, type FormField } from "./forms";
import { containsText } from "../../lib/like-search";
import { filesFor } from "../forms-td2/uploads";
import { featureOn } from "../console/flags"; // OPS1 feature flags
import { signSubmissionShareToken } from "../forms/analytics";
import { assertWritable, recordWrite } from "./common";

/** Rows read per page while building a summary or an export. */
export const RESULTS_PAGE = 500;
/** A summary or export looks at the newest this many responses at most. */
export const RESULTS_SCAN_MAX = 10_000;

export interface ResponsesQuery { filter?: "human" | "favorited"; q?: string; from?: string; to?: string; sort?: string; dir?: "asc" | "desc"; limit?: number; offset?: number }

async function formFor(deps: Deps, orgId: string, id: string) {
  const f = await deps.db.select().from(forms).where(and(eq(forms.orgId, orgId), eq(forms.id, id), isNull(forms.deletedAt))).get();
  if (!f) throw notFound("Form");
  return { row: f, fields: JSON.parse(f.fields) as FormField[] };
}

function day(v: string | undefined, end = false): Date | undefined {
  if (!v) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}/.test(v)) throw new HttpError(422, "validation_failed", "Dates look like 2026-10-26.");
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  if (Number.isNaN(d.getTime())) throw new HttpError(422, "validation_failed", "Dates look like 2026-10-26.");
  return end && v.length === 10 ? new Date(d.getTime() + 86_400_000) : d;
}

function where(formId: string, q: ResponsesQuery): SQL {
  const parts: SQL[] = [eq(formSubmissions.formId, formId), isNull(formSubmissions.deletedAt)];
  if (q.filter === "human") parts.push(sql`coalesce(${formSubmissions.isHuman}, 1) <> 0`);
  if (q.filter === "favorited") parts.push(sql`${formSubmissions.favoritedAt} is not null`);
  const from = day(q.from), to = day(q.to, true);
  if (from) parts.push(gte(formSubmissions.createdAt, from));
  if (to) parts.push(lt(formSubmissions.createdAt, to));
  const term = (q.q ?? "").trim().slice(0, 100);
  if (term) parts.push(sql`(${containsText(formSubmissions.data, term)} or ${formSubmissions.id} = ${term})`);
  return and(...parts)!;
}

function parseHidden(meta: string | null | undefined): Record<string, string> {
  if (!meta) return {};
  try {
    const parsed = JSON.parse(meta) as { hidden?: unknown };
    if (!parsed || typeof parsed !== "object" || !parsed.hidden || typeof parsed.hidden !== "object" || Array.isArray(parsed.hidden)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.hidden as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function parseJsonRecord<T extends Record<string, unknown>>(raw: string | null | undefined): T {
  if (!raw) return {} as T;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as T;
    }
  } catch {
    // Ignore malformed JSON.
  }
  return {} as T;
}

function parseDefinitionV2Safe(raw: string | null | undefined): FormDefinitionV2 | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as FormDefinitionV2;
    if (parsed && parsed.schemaVersion === 2 && Array.isArray(parsed.blocks)) return parsed;
  } catch {
    // Ignore malformed v2 JSON.
  }
  return null;
}

function formatSummaryAnswer(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") {
    if (v.trim().startsWith("data:image/")) return "Signed";
    return v;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map((x) => (typeof x === "object" && x !== null ? JSON.stringify(x) : String(x))).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function responseRows(deps: Deps) {
  return deps.db.select({ ...getTableColumns(formSubmissions), contactId: contacts.id, contactState: contacts.leadState })
    .from(formSubmissions)
    .leftJoin(leadEvents, submissionEvent)
    .leftJoin(contacts, submissionContact);
}

function present(s: typeof formSubmissions.$inferSelect & { contactId: string | null; contactState: string | null }, shareToken?: string) {
  return {
    id: s.id,
    answers: JSON.parse(s.data) as Record<string, unknown>,
    hidden: parseHidden(s.meta),
    score: s.score ?? null,
    reviewState: s.reviewState ?? "new",
    // An email match alone is not proof of identity. This staging record is
    // hidden from contact search until a human chooses merge or keep separate.
    contactId: s.contactState === "DEDUPE_REVIEW" ? null : s.contactId,
    reviewContactId: s.contactState === "DEDUPE_REVIEW" ? s.contactId : null,
    entityType: s.entityType ?? null,
    entityId: s.entityId ?? null,
    variables: parseJsonRecord<Record<string, number>>(s.variablesJson),
    outcomeId: s.outcomeId ?? null,
    paymentStatus: s.paymentStatus ?? null,
    paymentAmountCents: s.paymentAmountCents ?? null,
    paymentCurrency: s.paymentCurrency ?? null,
    paymentIntentId: s.paymentIntentId ?? null,
    durationMs: s.durationMs ?? null,
    utm: parseJsonRecord<Record<string, string>>(s.utmJson),
    analyticsMeta: parseJsonRecord<Record<string, string>>(s.analyticsMetaJson),
    isHuman: s.isHuman !== false,
    favoritedAt: s.favoritedAt ? s.favoritedAt.toISOString() : null,
    ...(shareToken ? { shareToken } : {}),
    provenance: "external" as const,
    untrusted: true,
    createdAt: s.createdAt.toISOString(),
  };
}

/** One form lookup and the newest visible response ID. No answers, totals,
 * CRM joins or signed links are needed to detect an arrival. */
export async function newestResponse(deps: Deps, orgId: string, id: string) {
  const row = await deps.db.select({ id: formSubmissions.id, enabled: forms.enabled }).from(forms)
    .leftJoin(formSubmissions, and(eq(formSubmissions.formId, forms.id),
      eq(formSubmissions.orgId, orgId), isNull(formSubmissions.deletedAt)))
    .where(and(eq(forms.orgId, orgId), eq(forms.id, id), isNull(forms.deletedAt)))
    .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id)).limit(1).get();
  if (!row) throw notFound("Form");
  return row;
}

/** One page of responses, newest first unless sorted by a question (sort: "createdAt" or a field id). */
export async function formResponses(deps: Deps, orgId: string, formId: string, q: ResponsesQuery = {}) {
  const { row, fields: allFields } = await formFor(deps, orgId, formId);
  const fields = allFields.filter((x) => !isLayout(x.type)); // TD2: layout blocks take no answer
  const limit = Math.max(1, Math.min(200, Math.floor(q.limit ?? 50)));
  const offset = Math.max(0, Math.floor(q.offset ?? 0));
  const dir = q.dir === "asc" ? asc : desc;
  const sortField = q.sort && q.sort !== "createdAt" ? fields.find((f) => f.id === q.sort) : undefined;
  if (q.sort && q.sort !== "createdAt" && !sortField) throw new HttpError(422, "validation_failed", "Sort by createdAt or one of the form's question ids.");
  const w = where(formId, q);
  const order = sortField
    ? (sortField.type === "number" || sortField.type === "rating"
      ? [dir(sql`cast(json_extract(${formSubmissions.data}, ${`$.${sortField.id}`}) as real)`), dir(formSubmissions.id)]
      : [dir(sql`lower(coalesce(json_extract(${formSubmissions.data}, ${`$.${sortField.id}`}), ''))`), dir(formSubmissions.id)])
    : [dir(formSubmissions.createdAt), dir(formSubmissions.id)];
  const [rows, total] = await Promise.all([
    responseRows(deps).where(w).orderBy(...order).limit(limit).offset(offset),
    deps.db.select({ n: sql<number>`count(*)` }).from(formSubmissions).where(w).get(),
  ]);
  const responses = await Promise.all(
    rows.map(async (r) => present(r, await signSubmissionShareToken(deps, orgId, formId, r.id))),
  );
  return {
    fields: fields.map((f) => ({ id: f.id, label: f.label, type: f.type })),
    responses, total: Number(total?.n ?? 0), limit, offset, enabled: row.enabled,
    // TD2: each response's files and signatures (names and sizes only; bytes open through the signed in file path).
    ...(featureOn(deps, "formsTd2", orgId) ? { files: await filesFor(deps, orgId, formId, rows.map((r) => r.id)) } : {}),
  };
}

export async function getFormResponseDetail(deps: Deps, orgId: string, formId: string, submissionId: string) {
  await formFor(deps, orgId, formId);
  const sub = await responseRows(deps)
    .where(and(eq(formSubmissions.id, submissionId), eq(formSubmissions.formId, formId), eq(formSubmissions.orgId, orgId), isNull(formSubmissions.deletedAt)))
    .get();
  if (!sub) throw notFound("Response");
  const shareToken = await signSubmissionShareToken(deps, orgId, formId, sub.id);
  return present(sub, shareToken);
}

export async function toggleFormResponseFavorite(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  submissionId: string,
  favorited: boolean,
) {
  assertWritable(actor);
  await formFor(deps, actor.orgId, formId);
  const sub = await deps.db
    .select({ id: formSubmissions.id })
    .from(formSubmissions)
    .where(and(eq(formSubmissions.id, submissionId), eq(formSubmissions.formId, formId), eq(formSubmissions.orgId, actor.orgId), isNull(formSubmissions.deletedAt)))
    .get();
  if (!sub) throw notFound("Response");

  const favoritedAt = favorited ? deps.now() : null;
  await deps.db
    .update(formSubmissions)
    .set({ favoritedAt })
    .where(eq(formSubmissions.id, sub.id));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: formId,
    op: "update",
    verb: favorited ? "form.response_favorited" : "form.response_unfavorited",
    data: { submissionId: sub.id },
  });

  return {
    id: sub.id,
    favorited,
    favoritedAt: favoritedAt ? favoritedAt.toISOString() : null,
  };
}

/** Walks the matching responses newest first, a page at a time, up to RESULTS_SCAN_MAX. */
async function* scan(deps: Deps, formId: string, q: ResponsesQuery) {
  const w = where(formId, q);
  let cursor: string | undefined;
  let seen = 0;
  while (seen < RESULTS_SCAN_MAX) {
    const page = await deps.db.select().from(formSubmissions)
      .where(cursor ? and(w, lt(formSubmissions.id, cursor)) : w)
      .orderBy(desc(formSubmissions.id)).limit(Math.min(RESULTS_PAGE, RESULTS_SCAN_MAX - seen));
    if (!page.length) return;
    for (const r of page) yield r;
    seen += page.length;
    if (page.length < RESULTS_PAGE) return;
    cursor = page[page.length - 1].id;
  }
}

export type QuestionSummary =
  | { id: string; label: string; type: string; kind: "choice"; answered: number; counts: { option: string; count: number }[] }
  | {
      id: string;
      label: string;
      type: string;
      kind: "number";
      answered: number;
      average: number | null;
      avg?: number | null;
      min: number | null;
      max: number | null;
      count?: number;
      counts?: { option: string; count: number }[];
      nps?: { score: number | null; promoters: number; passives: number; detractors: number; n: number };
    }
  | { id: string; label: string; type: string; kind: "text"; answered: number; latest: { answer: string; at: string }[] };

function isChoiceBlockV2(type: FormBlockV2["type"]): boolean {
  return type === "select" || type === "multiselect" || type === "picture_choice" || type === "yes_no";
}

function isScaleBlockV2(type: FormBlockV2["type"]): boolean {
  return type === "nps" || type === "rating" || type === "opinion_scale";
}

function isNumericBlockV2(type: FormBlockV2["type"]): boolean {
  return type === "number" || type === "currency";
}

function resolveBlockOptionLabels(block: FormBlockV2, rawVal: unknown): string[] {
  if (block.type === "yes_no") {
    if (rawVal === true || String(rawVal).trim().toLowerCase() === "yes" || String(rawVal).trim().toLowerCase() === "true") {
      return ["Yes"];
    }
    if (rawVal === false || String(rawVal).trim().toLowerCase() === "no" || String(rawVal).trim().toLowerCase() === "false") {
      return ["No"];
    }
    return [String(rawVal).trim()].filter(Boolean);
  }
  const items = Array.isArray(rawVal)
    ? rawVal.map((x) => String(x).trim()).filter(Boolean)
    : typeof rawVal === "string"
      ? (block.type === "multiselect" ? rawVal.split(MULTI_SEPARATOR).map((x) => x.trim()).filter(Boolean) : [rawVal.trim()].filter(Boolean))
      : [String(rawVal).trim()].filter(Boolean);
  if (!block.options?.length) return items;
  return items.map((token) => {
    const match = block.options!.find(
      (o) => o.id === token || o.value === token || o.label.toLowerCase() === token.toLowerCase(),
    );
    return match ? match.label : token;
  });
}

/** A summary per question over the matching responses. */
export async function formSummary(deps: Deps, orgId: string, formId: string, q: Pick<ResponsesQuery, "from" | "to" | "q"> = {}) {
  const { row, fields: allFields } = await formFor(deps, orgId, formId);
  const v2Def = parseDefinitionV2Safe(row.definitionV2);

  if (v2Def) {
    const blocks = v2Def.blocks.filter((b) => isInputBlock(b.type) && b.type !== "hidden");
    const acc = blocks.map((b) => {
      const counts = new Map<string, number>();
      if (b.type === "yes_no") {
        counts.set("Yes", 0);
        counts.set("No", 0);
      } else if (isChoiceBlockV2(b.type)) {
        for (const o of b.options ?? []) counts.set(o.label, 0);
      } else if (b.type === "nps") {
        for (let i = 0; i <= 10; i++) counts.set(String(i), 0);
      } else if (b.type === "rating" || b.type === "opinion_scale") {
        const min = b.min ?? 1;
        const max = b.max ?? 5;
        for (let i = min; i <= max; i++) counts.set(String(i), 0);
      }
      return {
        b,
        answered: 0,
        counts,
        sum: 0,
        nums: 0,
        min: Infinity,
        max: -Infinity,
        promoters: 0,
        passives: 0,
        detractors: 0,
        latest: [] as { answer: string; at: string }[],
      };
    });

    let total = 0, first: string | null = null, last: string | null = null;
    for await (const r of scan(deps, formId, q)) {
      total++;
      const at = r.createdAt.toISOString();
      if (!last) last = at;
      first = at;
      const answers = JSON.parse(r.data) as Record<string, unknown>;
      for (const a of acc) {
        const v = answers[a.b.id];
        if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) continue;
        a.answered++;
        if (isChoiceBlockV2(a.b.type)) {
          for (const optLabel of resolveBlockOptionLabels(a.b, v)) {
            a.counts.set(optLabel, (a.counts.get(optLabel) ?? 0) + 1);
          }
        } else if (isScaleBlockV2(a.b.type) || isNumericBlockV2(a.b.type)) {
          const n = Number(v);
          if (Number.isFinite(n)) {
            a.sum += n;
            a.nums++;
            a.min = Math.min(a.min, n);
            a.max = Math.max(a.max, n);
            if (isScaleBlockV2(a.b.type)) {
              const key = String(Math.round(n));
              a.counts.set(key, (a.counts.get(key) ?? 0) + 1);
            }
            if (a.b.type === "nps") {
              if (n >= 9) a.promoters++;
              else if (n >= 7) a.passives++;
              else a.detractors++;
            }
          }
        } else if (a.latest.length < 5) {
          const formatted = formatSummaryAnswer(v);
          if (formatted) a.latest.push({ answer: formatted.slice(0, 280), at });
        }
      }
    }

    const questions: QuestionSummary[] = acc.map((a) => {
      const base = { id: a.b.id, label: a.b.label, type: a.b.type, answered: a.answered };
      if (isChoiceBlockV2(a.b.type)) {
        return { ...base, kind: "choice" as const, counts: [...a.counts].map(([option, count]) => ({ option, count })) };
      }
      if (isScaleBlockV2(a.b.type)) {
        const average = a.nums ? Math.round((a.sum / a.nums) * 100) / 100 : null;
        const npsScore = a.b.type === "nps"
          ? {
              score: a.nums > 0 ? Math.round(((a.promoters - a.detractors) / a.nums) * 100) : null,
              promoters: a.promoters,
              passives: a.passives,
              detractors: a.detractors,
              n: a.nums,
            }
          : undefined;
        return {
          ...base,
          kind: "number" as const,
          average,
          avg: average,
          min: a.nums ? a.min : null,
          max: a.nums ? a.max : null,
          count: a.nums,
          counts: [...a.counts].map(([option, count]) => ({ option, count })),
          ...(npsScore ? { nps: npsScore } : {}),
        };
      }
      if (isNumericBlockV2(a.b.type)) {
        const average = a.nums ? Math.round((a.sum / a.nums) * 100) / 100 : null;
        return {
          ...base,
          kind: "number" as const,
          average,
          avg: average,
          min: a.nums ? a.min : null,
          max: a.nums ? a.max : null,
          count: a.nums,
        };
      }
      return { ...base, kind: "text" as const, latest: a.latest };
    });

    return { total, firstAt: first, lastAt: last, capped: total >= RESULTS_SCAN_MAX, questions };
  }

  const fields = allFields.filter((x) => !isLayout(x.type)); // TD2: layout blocks take no answer
  const acc = fields.map((f) => {
    const counts = new Map<string, number>((f.options ?? []).map((o) => [o, 0]));
    if (f.type === "rating") {
      const { min, max } = ratingRange(f);
      for (let i = min; i <= max; i++) counts.set(String(i), 0);
    }
    return { f, answered: 0, counts, sum: 0, nums: 0, min: Infinity, max: -Infinity, latest: [] as { answer: string; at: string }[] };
  });
  let total = 0, first: string | null = null, last: string | null = null;
  for await (const r of scan(deps, formId, q)) {
    total++;
    const at = r.createdAt.toISOString();
    if (!last) last = at;
    first = at;
    const answers = JSON.parse(r.data) as Record<string, string>;
    for (const a of acc) {
      const v = answers[a.f.id];
      if (!v) continue;
      a.answered++;
      if (a.f.type === "select" || a.f.type === "multiselect") for (const o of answerList(a.f, v)) a.counts.set(o, (a.counts.get(o) ?? 0) + 1);
      else if (a.f.type === "number" || a.f.type === "rating") {
        const n = Number(v);
        if (Number.isFinite(n)) {
          a.sum += n; a.nums++; a.min = Math.min(a.min, n); a.max = Math.max(a.max, n);
          if (a.f.type === "rating") {
            const key = String(n);
            a.counts.set(key, (a.counts.get(key) ?? 0) + 1);
          }
        }
      }
      else if (a.latest.length < 5) a.latest.push({ answer: v.slice(0, 280), at });
    }
  }
  const questions: QuestionSummary[] = acc.map((a) => {
    const base = { id: a.f.id, label: a.f.label, type: a.f.type, answered: a.answered };
    if (a.f.type === "select" || a.f.type === "multiselect") return { ...base, kind: "choice" as const, counts: [...a.counts].map(([option, count]) => ({ option, count })) };
    if (a.f.type === "rating") {
      const average = a.nums ? Math.round((a.sum / a.nums) * 100) / 100 : null;
      return {
        ...base, kind: "number" as const, average, avg: average,
        min: a.nums ? a.min : null, max: a.nums ? a.max : null, count: a.nums,
        counts: [...a.counts].map(([option, count]) => ({ option, count })),
      };
    }
    if (a.f.type === "number") return { ...base, kind: "number" as const, average: a.nums ? Math.round((a.sum / a.nums) * 100) / 100 : null, min: a.nums ? a.min : null, max: a.nums ? a.max : null };
    return { ...base, kind: "text" as const, latest: a.latest };
  });
  return { total, firstAt: first, lastAt: last, capped: total >= RESULTS_SCAN_MAX, questions };
}

/** A spreadsheet cell: quoted, and a leading = + - @ is defused so a spreadsheet never runs it. */
export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Every matching response as CSV (newest first, up to RESULTS_SCAN_MAX rows). */
export async function formResponsesCsv(deps: Deps, orgId: string, formId: string, q: Pick<ResponsesQuery, "from" | "to" | "q"> = {}) {
  const { row, fields: allFields } = await formFor(deps, orgId, formId);
  const fields = allFields.filter((x) => !isLayout(x.type)); // TD2: layout blocks take no answer
  const hiddenFields = parsePlus(row.plus).hiddenFields;
  const hasRating = !!scoreField(fields);
  const hasUploads = fields.some((f) => isUpload(f.type));
  const headers = ["Submitted at", ...fields.map((f) => f.label), ...hiddenFields, ...(hasRating ? ["Score"] : [])];
  const lines = [headers.map(csvCell).join(",")];

  const formatCell = (f: FormField, rawVal: string | undefined, names: Map<string, string>) => {
    const v = rawVal ?? "";
    if (!v || !isUpload(f.type)) return v;
    const ids = v.split(MULTI_SEPARATOR).map((x) => x.trim()).filter(Boolean);
    if (!ids.length) return v;
    return ids.map((id) => (UPLOAD_ID.test(id) ? (names.get(id) ?? id) : id)).join(MULTI_SEPARATOR);
  };

  const flush = async (batch: (typeof formSubmissions.$inferSelect)[]) => {
    if (!batch.length) return;
    const names = new Map<string, string>();
    if (hasUploads) {
      const rows = await deps.db.select({ id: formUploads.id, name: formUploads.name }).from(formUploads)
        .where(and(eq(formUploads.orgId, orgId), eq(formUploads.formId, formId), inIds(formUploads.submissionId, batch.map((r) => r.id)))).all();
      for (const u of rows) names.set(u.id, u.name);
    }
    for (const r of batch) {
      const a = JSON.parse(r.data) as Record<string, string>;
      const hidden = hiddenFields.length ? parseHidden(r.meta) : {};
      const cells = [
        r.createdAt.toISOString(),
        ...fields.map((f) => formatCell(f, a[f.id], names)),
        ...hiddenFields.map((k) => hidden[k] ?? ""),
        ...(hasRating ? [r.score !== null && r.score !== undefined ? String(r.score) : ""] : []),
      ];
      lines.push(cells.map(csvCell).join(","));
    }
  };

  let batch: (typeof formSubmissions.$inferSelect)[] = [];
  for await (const r of scan(deps, formId, q)) {
    batch.push(r);
    if (batch.length >= 200) {
      await flush(batch);
      batch = [];
    }
  }
  await flush(batch);

  const name = row.name.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "form";
  return { filename: `${name}-responses.csv`, csv: lines.join("\r\n") + "\r\n" };
}

export interface LogicInput { logic?: FieldLogic | null; rules?: FieldRules | null; required?: boolean }

/** Sets one question's "show if" logic, answer rules and required switch, with the same checks as saving the form. */
export async function setFieldLogic(deps: Deps, actor: SuiteActor, formId: string, fieldId: string, input: LogicInput) {
  const { fields } = await formFor(deps, actor.orgId, formId);
  const at = fields.findIndex((f) => f.id === fieldId);
  if (at < 0) throw notFound("Question");
  const next = fields.map((f, i) => {
    if (i !== at) return f;
    const out: FormField = { ...f };
    if (input.required !== undefined) out.required = !!input.required;
    if (input.logic !== undefined) { const l = normaliseLogic(input.logic, { td2: featureOn(deps, "formsTd2", actor.orgId) }); if (l) out.logic = l; else delete out.logic; }
    if (input.rules !== undefined) { const r = normaliseRules(f.type, input.rules); if (r) out.rules = r; else delete out.rules; }
    return out;
  });
  normaliseFields(next, { td2: featureOn(deps, "formsTd2", actor.orgId) }); // throws 422 with the problem before anything is written
  const form = await updateForm(deps, actor, formId, { fields: next });
  return { form, field: form.fields.find((f) => f.id === fieldId)! };
}
