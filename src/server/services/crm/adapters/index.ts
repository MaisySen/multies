import { and, eq, isNull, or, sql } from "drizzle-orm";
import {
  normalizePhoneE164,
  type ConsentChannel,
} from "@/shared/lead-contracts";
import type { Deps } from "../../../context";
import { contacts, msgConversations } from "../../../db/schema";
import { hmacSha256Hex, safeEqual, sha256Hex } from "../../../lib/crypto";
import { HttpError, badRequest } from "../../../lib/errors";
import { inIds } from "../../../lib/sql-chunks";
import { registerJob } from "../../jobs";
import { handleInboundOptOut } from "../consent";
import { ingestLead, type LeadIntakeResult } from "../intake";

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const STRICT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function asString(v: unknown): string | undefined {
  if (typeof v === "string") {
    const trimmed = v.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof v === "number" && Number.isFinite(v)) {
    return String(v);
  }
  return undefined;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  return v as Record<string, unknown>;
}

function getByDotPath(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".").filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function flattenCandidateFields(payload: Record<string, unknown>): Map<string, string> {
  const out = new Map<string, string>();

  const put = (rawKey: string, val: unknown) => {
    const key = rawKey.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!key) return;
    if (Array.isArray(val)) {
      const first = val.map(asString).find(Boolean);
      if (first && !out.has(key)) out.set(key, first);
      return;
    }
    const str = asString(val);
    if (str && !out.has(key)) out.set(key, str);
  };

  const scanObject = (obj: Record<string, unknown>, depth: number) => {
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) continue;
      if (typeof v === "string" || typeof v === "number") {
        put(k, v);
      } else if (Array.isArray(v)) {
        // Handle Typeform/Tally/Meta/Google field arrays inside nested containers.
        for (const item of v) {
          const rec = asRecord(item);
          if (!rec) continue;
          const fieldKey =
            asString(rec.name) ??
            asString(rec.field_name) ??
            asString(rec.column_id) ??
            asString(rec.column_name) ??
            asString(rec.questionId) ??
            asString(rec.question_id) ??
            asString(rec.key) ??
            asString(rec.label) ??
            asString(asRecord(rec.field)?.ref) ??
            asString(asRecord(rec.field)?.id);
          const answerDetails = asRecord(rec.answerDetails);
          const liTextAnswer = asRecord(answerDetails?.textQuestionAnswer)?.answer;
          const fieldVal =
            rec.values ??
            rec.string_value ??
            rec.value ??
            rec.text ??
            rec.email ??
            rec.phone_number ??
            liTextAnswer;
          if (fieldKey && fieldVal !== undefined) {
            put(fieldKey, fieldVal);
          }
        }
      } else if (depth < 3 && typeof v === "object") {
        const rec = asRecord(v);
        if (rec) scanObject(rec, depth + 1);
      }
    }
  };

  scanObject(payload, 0);
  return out;
}

function pickFirst(map: Map<string, string>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = map.get(key);
    if (val) return val;
  }
  return undefined;
}

function extractNameFromMap(map: Map<string, string>): string | undefined {
  const full = pickFirst(map, [
    "full_name",
    "fullname",
    "name",
    "contact_name",
    "lead_name",
    "your_name",
    "customer_name",
  ]);
  if (full) return full;
  const first = pickFirst(map, ["first_name", "firstname", "given_name", "fname"]);
  const last = pickFirst(map, ["last_name", "lastname", "family_name", "surname", "lname"]);
  const combined = [first, last].filter(Boolean).join(" ").trim();
  return combined || undefined;
}

function extractEmailFromMap(map: Map<string, string>): string | undefined {
  return pickFirst(map, [
    "email",
    "email_address",
    "work_email",
    "e_mail",
    "contact_email",
    "your_email",
  ]);
}

function extractPhoneFromMap(map: Map<string, string>): string | undefined {
  return pickFirst(map, [
    "phone",
    "phone_number",
    "mobile",
    "mobile_number",
    "whatsapp",
    "whatsapp_number",
    "tel",
    "telephone",
    "contact_phone",
    "cell",
  ]);
}

function extractNotesFromMap(map: Map<string, string>): string | undefined {
  return pickFirst(map, [
    "notes",
    "note",
    "message",
    "enquiry",
    "inquiry",
    "comments",
    "comment",
    "description",
    "details",
  ]);
}

// ---------------------------------------------------------------------------
// 1. Multies Form Submission Adapter
// ---------------------------------------------------------------------------

export async function ingestFromFormSubmission(
  deps: Deps,
  input: {
    orgId: string;
    formId: string;
    submissionId: string;
    answers: Record<string, unknown>;
    name?: string;
    email?: string | null;
    phone?: string | null;
    defaultCountryCode?: string;
    consentChannel?: ConsentChannel;
  },
): Promise<LeadIntakeResult> {
  const fields = flattenCandidateFields(input.answers);
  const name = input.name?.trim() || extractNameFromMap(fields);
  const email = input.email !== undefined ? input.email : (extractEmailFromMap(fields) ?? null);
  const phone = input.phone !== undefined ? input.phone : (extractPhoneFromMap(fields) ?? null);
  const notes = extractNotesFromMap(fields);

  return ingestLead(deps, input.orgId, {
    source: "multies_form",
    externalEventId: input.submissionId,
    sourceRef: input.formId,
    name,
    email,
    phone,
    defaultCountryCode: input.defaultCountryCode,
    notes,
    payload: { formId: input.formId, submissionId: input.submissionId, answers: input.answers },
    consent: input.consentChannel
      ? {
          channel: input.consentChannel,
          method: "web_form",
          sourceRef: `form:${input.formId}:sub:${input.submissionId}`,
        }
      : undefined,
  });
}

// ---------------------------------------------------------------------------
// 2. Meta / Instagram Lead Ads Adapter
// ---------------------------------------------------------------------------

export async function verifyMetaSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  appSecret: string,
): Promise<boolean> {
  if (!signatureHeader || !appSecret) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.toLowerCase().startsWith("sha256=")) return false;
  const providedHex = trimmed.slice(7).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;
  const expectedHex = (await hmacSha256Hex(appSecret, rawBody)).toLowerCase();
  return safeEqual(providedHex, expectedHex);
}

export async function ingestMetaLeadgenWebhook(
  deps: Deps,
  input: {
    orgId: string;
    rawBody: string;
    signatureHeader?: string;
    appSecret?: string;
    payload: unknown;
    defaultCountryCode?: string;
  },
): Promise<{ processed: number; results: LeadIntakeResult[] }> {
  if (input.appSecret) {
    const valid = await verifyMetaSignature(input.rawBody, input.signatureHeader, input.appSecret);
    if (!valid) {
      throw new HttpError(401, "invalid_signature", "Invalid Meta webhook signature.");
    }
  }

  const root = asRecord(input.payload);
  if (!root || !Array.isArray(root.entry)) {
    throw badRequest("Invalid Meta leadgen webhook payload.");
  }

  const results: LeadIntakeResult[] = [];
  for (const rawEntry of root.entry) {
    const entry = asRecord(rawEntry);
    if (!entry || !Array.isArray(entry.changes)) continue;

    for (const rawChange of entry.changes) {
      const change = asRecord(rawChange);
      if (!change) continue;
      if (change.field && change.field !== "leadgen") continue;
      const value = asRecord(change.value);
      if (!value) continue;

      const fields = flattenCandidateFields(value);
      const leadgenId =
        asString(value.leadgen_id) ??
        asString(value.id) ??
        `meta_${(await sha256Hex(JSON.stringify(value))).slice(0, 24)}`;
      const formId = asString(value.form_id) ?? asString(entry.id) ?? null;

      const name = asString(value.full_name) ?? extractNameFromMap(fields);
      const email = asString(value.email) ?? extractEmailFromMap(fields) ?? null;
      const phone =
        asString(value.phone_number) ??
        asString(value.phone) ??
        extractPhoneFromMap(fields) ??
        null;
      const notes = extractNotesFromMap(fields);

      const res = await ingestLead(deps, input.orgId, {
        source: "meta_lead_ads",
        externalEventId: leadgenId,
        sourceRef: formId,
        name,
        email,
        phone,
        defaultCountryCode: input.defaultCountryCode,
        notes,
        payload: value,
      });
      results.push(res);
    }
  }

  return { processed: results.length, results };
}

// ---------------------------------------------------------------------------
// 3. Google Ads, TikTok & LinkedIn Lead Gen Adapter
// ---------------------------------------------------------------------------

export async function ingestExternalAdLead(
  deps: Deps,
  input: {
    orgId: string;
    source: "google_ads" | "tiktok_leads" | "linkedin_lead_gen";
    payload: Record<string, unknown>;
    defaultCountryCode?: string;
  },
): Promise<LeadIntakeResult> {
  const fields = flattenCandidateFields(input.payload);
  const externalEventId =
    asString(input.payload.lead_id) ??
    asString(input.payload.leadGenFormResponse) ??
    asString(input.payload.id) ??
    asString(input.payload.event_id) ??
    `${input.source}_${(await sha256Hex(JSON.stringify(input.payload))).slice(0, 24)}`;
  const sourceRef =
    asString(input.payload.form_id) ??
    asString(input.payload.formId) ??
    asString(input.payload.campaign_id) ??
    asString(input.payload.campaignId) ??
    asString(input.payload.ad_id) ??
    null;

  const name = extractNameFromMap(fields);
  const email = extractEmailFromMap(fields) ?? null;
  const phone = extractPhoneFromMap(fields) ?? null;
  const notes = extractNotesFromMap(fields);

  return ingestLead(deps, input.orgId, {
    source: input.source,
    externalEventId,
    sourceRef,
    name,
    email,
    phone,
    defaultCountryCode: input.defaultCountryCode,
    notes,
    payload: input.payload,
  });
}

// ---------------------------------------------------------------------------
// 4. Smart Incoming Hook Adapter (Zapier, Make, n8n, WordPress, Wix, Typeform, Tally)
// ---------------------------------------------------------------------------

export async function ingestSmartHookPayload(
  deps: Deps,
  input: {
    orgId: string;
    hookId: string;
    payload: Record<string, unknown>;
    fieldMap?: Record<string, string>;
    defaultCountryCode?: string;
  },
): Promise<LeadIntakeResult> {
  const fields = flattenCandidateFields(input.payload);
  const map = input.fieldMap ?? {};

  const mapped = (key: string): string | undefined => {
    const path = map[key];
    if (!path) return undefined;
    return asString(getByDotPath(input.payload, path)) ?? fields.get(path.trim().toLowerCase());
  };

  const name = mapped("name") ?? extractNameFromMap(fields);
  const email = mapped("email") ?? extractEmailFromMap(fields) ?? null;
  const phone = mapped("phone") ?? extractPhoneFromMap(fields) ?? null;
  const notes = mapped("notes") ?? extractNotesFromMap(fields);
  const externalEventId =
    mapped("externalEventId") ??
    mapped("event_id") ??
    pickFirst(fields, [
      "event_id",
      "eventid",
      "submission_id",
      "submissionid",
      "lead_id",
      "leadid",
      "response_id",
      "id",
    ]) ??
    `hook_${(await sha256Hex(`${input.hookId}:${JSON.stringify(input.payload)}`)).slice(0, 24)}`;

  return ingestLead(deps, input.orgId, {
    source: "smart_hook",
    externalEventId,
    sourceRef: input.hookId,
    name,
    email,
    phone,
    defaultCountryCode: input.defaultCountryCode,
    notes,
    payload: input.payload,
  });
}

// ---------------------------------------------------------------------------
// 5. Forwarded Lead Email Deterministic Parser (RealEstate, Domain, Squarespace, Inquiry)
// ---------------------------------------------------------------------------

function detectEmailLeadSource(subject: string, text: string, from?: string): string {
  const hay = `${subject}\n${from ?? ""}\n${text}`.toLowerCase();
  if (hay.includes("realestate.com.au")) return "realestate_au";
  if (hay.includes("domain.com.au")) return "domain_au";
  if (hay.includes("squarespace")) return "squarespace";
  if (hay.includes("wix.com") || hay.includes("wix form")) return "wix";
  return "forwarded_email";
}

function isPortalSystemEmail(addr: string): boolean {
  const lower = addr.toLowerCase();
  return (
    lower.startsWith("noreply@") ||
    lower.startsWith("no-reply@") ||
    lower.includes("@realestate.com.au") ||
    lower.includes("@domain.com.au") ||
    lower.includes("@squarespace.info")
  );
}

export function parseForwardedLeadEmail(input: {
  subject: string;
  text: string;
  from?: string;
}): {
  name?: string;
  email?: string;
  phone?: string;
  source?: string;
  notes: string;
} {
  const subject = (input.subject ?? "").trim();
  const text = (input.text ?? "").replace(/\r\n/g, "\n").trim();
  const source = detectEmailLeadSource(subject, text, input.from);

  const nameMatch = text.match(
    /^\s*(?:full\s*name|name|contact\s*name|enquirer|inquirer|sender|lead\s*name)\s*[:-]\s*([^\n]+)$/im,
  );
  let name = nameMatch?.[1]?.trim();
  if (!name) {
    const firstMatch = text.match(/^\s*first\s*name\s*[:-]\s*([^\n]+)$/im)?.[1]?.trim();
    const lastMatch = text.match(/^\s*last\s*name\s*[:-]\s*([^\n]+)$/im)?.[1]?.trim();
    const combined = [firstMatch, lastMatch].filter(Boolean).join(" ").trim();
    if (combined) name = combined;
  }

  let email: string | undefined;
  const emailLabelMatch = text.match(
    /^\s*(?:email(?:\s*address)?|e-mail|reply[\s-]*to)\s*[:-]\s*([^\n]+)$/im,
  );
  if (emailLabelMatch?.[1]) {
    const found = emailLabelMatch[1].match(EMAIL_RE);
    if (found) email = found[0].toLowerCase();
  }
  if (!email) {
    const allMatches = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
    const candidate = allMatches.find((addr) => !isPortalSystemEmail(addr)) ?? allMatches[0];
    if (candidate) email = candidate.toLowerCase();
  }

  let phone: string | undefined;
  const phoneLabelMatch = text.match(
    /^\s*(?:phone(?:\s*number)?|mobile(?:\s*number)?|tel(?:ephone)?|cell|whatsapp)\s*[:-]\s*([+\d][\d\s().-]{5,24})$/im,
  );
  if (phoneLabelMatch?.[1]) {
    phone = phoneLabelMatch[1].trim();
  } else {
    const inlinePhone = text.match(/(?:\+?\d[\d\s().-]{7,18}\d)/);
    if (inlinePhone?.[0]) {
      phone = inlinePhone[0].trim();
    }
  }

  const enquiryMatch = text.match(
    /^\s*(?:enquiry|inquiry|message|comments?|notes?)\s*[:-]\s*([\s\S]+?)(?:\n\s*(?:--+|sent\s+via|this\s+email|unsubscribe|powered\s+by)\b|$)/im,
  );
  const extractedMessage = enquiryMatch?.[1]?.trim();
  const notes = extractedMessage
    ? subject
      ? `${subject}\n${extractedMessage}`
      : extractedMessage
    : [subject, text].filter(Boolean).join("\n");

  return {
    ...(name ? { name } : {}),
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    source,
    notes,
  };
}

export async function ingestForwardedLeadEmail(
  deps: Deps,
  orgId: string,
  input: {
    subject: string;
    text: string;
    from?: string;
    messageId?: string;
    defaultCountryCode?: string;
  },
): Promise<{
  parsed: ReturnType<typeof parseForwardedLeadEmail>;
  lead: LeadIntakeResult;
}> {
  const parsed = parseForwardedLeadEmail(input);
  const externalEventId =
    input.messageId?.trim() ||
    `femail_${(await sha256Hex(`${input.from ?? ""}|${input.subject}|${input.text}`)).slice(0, 24)}`;

  const lead = await ingestLead(deps, orgId, {
    source: "forwarded_email",
    externalEventId,
    sourceRef: parsed.source ?? input.from ?? null,
    name: parsed.name,
    email: parsed.email ?? null,
    phone: parsed.phone ?? null,
    defaultCountryCode: input.defaultCountryCode,
    notes: parsed.notes,
    payload: {
      subject: input.subject,
      from: input.from ?? null,
      detectedSource: parsed.source ?? "forwarded_email",
    },
  });

  return { parsed, lead };
}

// ---------------------------------------------------------------------------
// 6. CSV & vCard Contact Import (Dry-Run Dedupe Preview + Commit)
// ---------------------------------------------------------------------------

interface ParsedImportRow {
  rowIndex: number;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string;
}

function parseCsvMatrix(raw: string): string[][] {
  const content = raw.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (content[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

function parseCsvContacts(content: string): ParsedImportRow[] {
  const matrix = parseCsvMatrix(content);
  if (matrix.length < 2) return [];

  const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const idxOf = (candidates: string[]) => headers.findIndex((h) => candidates.includes(h));

  const nameIdx = idxOf(["name", "full_name", "fullname", "contact_name"]);
  const firstIdx = idxOf(["first_name", "firstname", "given_name"]);
  const lastIdx = idxOf(["last_name", "lastname", "family_name", "surname"]);
  const emailIdx = idxOf(["email", "email_address", "e_mail", "work_email"]);
  const phoneIdx = idxOf(["phone", "phone_number", "mobile", "mobile_number", "tel", "whatsapp"]);
  const notesIdx = idxOf(["notes", "note", "comments", "comment", "description"]);

  const out: ParsedImportRow[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const cells = matrix[r];
    const cell = (idx: number) => (idx >= 0 ? (cells[idx] ?? "").trim() : "");
    const name =
      cell(nameIdx) ||
      [cell(firstIdx), cell(lastIdx)].filter(Boolean).join(" ").trim();
    const emailRaw = cell(emailIdx).toLowerCase();
    const phoneRaw = cell(phoneIdx);
    const notes = cell(notesIdx);

    out.push({
      rowIndex: r,
      name,
      email: emailRaw || null,
      phone: phoneRaw || null,
      notes,
    });
  }
  return out;
}

function parseVcardContacts(content: string): ParsedImportRow[] {
  // Unfold RFC 6350 folded lines (CRLF/LF followed by single space or tab).
  const unfolded = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  const blocks = unfolded.match(/BEGIN:VCARD[\s\S]*?END:VCARD/gi) ?? [];
  const out: ParsedImportRow[] = [];

  blocks.forEach((block, index) => {
    let name = "";
    let structuredName = "";
    let email: string | null = null;
    let phone: string | null = null;
    let notes = "";

    for (const rawLine of block.split("\n")) {
      const line = rawLine.trim();
      const colonIdx = line.indexOf(":");
      if (colonIdx <= 0) continue;
      const propPart = line.slice(0, colonIdx).toUpperCase();
      const val = line.slice(colonIdx + 1).trim();
      const baseProp = propPart.split(";")[0];

      if (baseProp === "FN" && val && !name) {
        name = val;
      } else if (baseProp === "N" && val && !structuredName) {
        const [family, given] = val.split(";").map((s) => s.trim());
        structuredName = [given, family].filter(Boolean).join(" ").trim();
      } else if (baseProp === "EMAIL" && val && !email) {
        email = val.toLowerCase();
      } else if (baseProp === "TEL" && val && !phone) {
        phone = val;
      } else if (baseProp === "NOTE" && val && !notes) {
        notes = val.replace(/\\n/g, "\n");
      }
    }

    out.push({
      rowIndex: index + 1,
      name: name || structuredName,
      email,
      phone,
      notes,
    });
  });

  return out;
}

export type ImportPreviewAction = "new" | "phone_merge" | "email_review" | "invalid";

export interface ImportPreviewRow {
  rowIndex: number;
  name: string;
  email: string | null;
  phone: string | null;
  phoneE164: string | null;
  notes: string;
  action: ImportPreviewAction;
  matchedContactId: string | null;
}

export interface ContactsImportPreview {
  format: "csv" | "vcard";
  totalRows: number;
  newCount: number;
  phoneMergeCount: number;
  emailReviewCount: number;
  invalidCount: number;
  sampleRows: ImportPreviewRow[];
}

export async function previewContactsImport(
  deps: Deps,
  orgId: string,
  input: {
    format: "csv" | "vcard";
    content: string;
    defaultCountryCode?: string;
  },
): Promise<ContactsImportPreview> {
  const parsed =
    input.format === "vcard"
      ? parseVcardContacts(input.content)
      : parseCsvContacts(input.content);

  const normalized = parsed.map((row) => {
    const phoneE164 = normalizePhoneE164(row.phone, input.defaultCountryCode);
    const email = row.email && STRICT_EMAIL_RE.test(row.email) ? row.email.toLowerCase() : null;
    return { ...row, phoneE164, email };
  });

  const phones = [...new Set(normalized.map((r) => r.phoneE164).filter((v): v is string => !!v))];
  const emails = [...new Set(normalized.map((r) => r.email).filter((v): v is string => !!v))];

  const existingByPhone = new Map<string, string>();
  const existingByEmail = new Map<string, string>();

  // Chunk queries below D1's 100 SQL variable cap.
  const CHUNK = 80;
  for (let i = 0; i < phones.length; i += CHUNK) {
    const slice = phones.slice(i, i + CHUNK);
    const matches = await deps.db
      .select({ id: contacts.id, phoneE164: contacts.phoneE164 })
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          isNull(contacts.deletedAt),
          or(isNull(contacts.canonicalContactId), eq(contacts.canonicalContactId, contacts.id)),
          inIds(contacts.phoneE164, slice),
        ),
      );
    for (const m of matches) {
      if (m.phoneE164) existingByPhone.set(m.phoneE164, m.id);
    }
  }

  for (let i = 0; i < emails.length; i += CHUNK) {
    const slice = emails.slice(i, i + CHUNK);
    const matches = await deps.db
      .select({ id: contacts.id, email: contacts.email })
      .from(contacts)
      .where(
        and(
          eq(contacts.orgId, orgId),
          isNull(contacts.deletedAt),
          or(isNull(contacts.canonicalContactId), eq(contacts.canonicalContactId, contacts.id)),
          sql`lower(${contacts.email}) IN (${sql.join(slice.map((e) => sql`${e}`), sql`, `)})`,
        ),
      );
    for (const m of matches) {
      if (m.email) existingByEmail.set(m.email.toLowerCase(), m.id);
    }
  }

  const seenPhones = new Set<string>();
  const seenEmails = new Set<string>();

  let newCount = 0;
  let phoneMergeCount = 0;
  let emailReviewCount = 0;
  let invalidCount = 0;
  const sampleRows: ImportPreviewRow[] = [];

  for (const row of normalized) {
    let action: ImportPreviewAction;
    let matchedContactId: string | null = null;

    if (!row.phoneE164 && !row.email) {
      action = "invalid";
      invalidCount++;
    } else if (row.phoneE164 && (existingByPhone.has(row.phoneE164) || seenPhones.has(row.phoneE164))) {
      action = "phone_merge";
      matchedContactId = existingByPhone.get(row.phoneE164) ?? null;
      phoneMergeCount++;
    } else if (row.email && (existingByEmail.has(row.email) || seenEmails.has(row.email))) {
      action = "email_review";
      matchedContactId = existingByEmail.get(row.email) ?? null;
      emailReviewCount++;
    } else {
      action = "new";
      newCount++;
      if (row.phoneE164) seenPhones.add(row.phoneE164);
      if (row.email) seenEmails.add(row.email);
    }

    if (sampleRows.length < 50) {
      sampleRows.push({
        rowIndex: row.rowIndex,
        name: row.name,
        email: row.email,
        phone: row.phone,
        phoneE164: row.phoneE164,
        notes: row.notes,
        action,
        matchedContactId,
      });
    }
  }

  return {
    format: input.format,
    totalRows: normalized.length,
    newCount,
    phoneMergeCount,
    emailReviewCount,
    invalidCount,
    sampleRows,
  };
}

export async function commitContactsImport(
  deps: Deps,
  orgId: string,
  input: {
    format: "csv" | "vcard";
    content: string;
    defaultCountryCode?: string;
    batchId?: string;
  },
): Promise<{
  format: "csv" | "vcard";
  totalRows: number;
  importedCount: number;
  newCount: number;
  mergedCount: number;
  reviewCount: number;
  invalidCount: number;
  results: LeadIntakeResult[];
}> {
  const parsed =
    input.format === "vcard"
      ? parseVcardContacts(input.content)
      : parseCsvContacts(input.content);

  const batchKey =
    input.batchId?.trim() || (await sha256Hex(`${input.format}:${input.content}`)).slice(0, 16);
  const source = input.format === "vcard" ? "vcard_import" : "csv_import";

  let newCount = 0;
  let mergedCount = 0;
  let reviewCount = 0;
  let invalidCount = 0;
  const results: LeadIntakeResult[] = [];

  for (const row of parsed) {
    const phoneE164 = normalizePhoneE164(row.phone, input.defaultCountryCode);
    const email = row.email && STRICT_EMAIL_RE.test(row.email) ? row.email.toLowerCase() : null;
    if (!phoneE164 && !email) {
      invalidCount++;
      continue;
    }

    const res = await ingestLead(deps, orgId, {
      source,
      externalEventId: `${batchKey}:row:${row.rowIndex}`,
      sourceRef: batchKey,
      name: row.name,
      email,
      phone: row.phone,
      defaultCountryCode: input.defaultCountryCode,
      notes: row.notes,
      payload: {
        format: input.format,
        rowIndex: row.rowIndex,
        batchId: batchKey,
      },
    });
    results.push(res);

    if (res.dedupeOutcome === "NEW") newCount++;
    else if (res.dedupeOutcome === "MERGED") mergedCount++;
    else reviewCount++;
  }

  return {
    format: input.format,
    totalRows: parsed.length,
    importedCount: results.length,
    newCount,
    mergedCount,
    reviewCount,
    invalidCount,
    results,
  };
}

// ---------------------------------------------------------------------------
// 7. Async WhatsApp Inbound Lead Ingest Job (Zero Sync D1 Writes in channels/ingest.ts)
// ---------------------------------------------------------------------------

export interface AsyncWhatsAppLeadPayload {
  orgId: string;
  conversationId: string;
  messageExternalId: string;
  contactExternalId: string;
  contactName?: string;
  text?: string;
  receivedAt?: string | number;
}

export function registerAsyncWhatsAppLeadJob(): void {
  registerJob("crm.lead_ingest_async", async (deps, rawPayload) => {
    const payload = asRecord(rawPayload);
    if (!payload) return;
    const orgId = asString(payload.orgId);
    const conversationId = asString(payload.conversationId);
    const messageExternalId = asString(payload.messageExternalId);
    const contactExternalId = asString(payload.contactExternalId);
    if (!orgId || !conversationId || !messageExternalId || !contactExternalId) return;

    const contactName = asString(payload.contactName);
    const text = asString(payload.text);
    const receivedAt =
      typeof payload.receivedAt === "number" || typeof payload.receivedAt === "string"
        ? new Date(payload.receivedAt)
        : undefined;

    const lead = await ingestLead(deps, orgId, {
      source: "whatsapp_inbound",
      externalEventId: messageExternalId,
      sourceRef: conversationId,
      name: contactName,
      phone: contactExternalId.startsWith("+") ? contactExternalId : `+${contactExternalId}`,
      whatsappId: contactExternalId,
      notes: text,
      receivedAt: receivedAt && !Number.isNaN(receivedAt.getTime()) ? receivedAt : undefined,
      payload: {
        conversationId,
        contactExternalId,
        messageExternalId,
      },
    });

    await deps.db
      .update(msgConversations)
      .set({ contactId: lead.canonicalContactId })
      .where(
        and(
          eq(msgConversations.orgId, orgId),
          eq(msgConversations.id, conversationId),
        ),
      );

    if (text) {
      await handleInboundOptOut(deps, {
        orgId,
        contactId: lead.canonicalContactId,
        channel: "whatsapp",
        text,
        sourceRef: `wa:${messageExternalId}`,
      });
    }
  });
}
