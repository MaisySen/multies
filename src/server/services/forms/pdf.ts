/**
 * Forms Engine v2 PDF submission receipt generation (pdf-lib), signed PDF tokens,
 * and native XLSX workbook export via xlsx-writer.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { formSubmissions, formUploads, forms, organizations } from "../../db/schema";
import { hmacSha256Hex, safeEqual, toB64, tryFromB64 } from "../../lib/crypto";
import { notFound } from "../../lib/errors";
import { blobsFor } from "../suite/drive-r101";
import { writeXlsx, type Cell } from "../tools/xlsx-writer";
import type { FormField } from "@/shared/form-logic";
import {
  isInputBlock,
  legacyFieldsToDefinitionV2,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";

const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64Url(input: Uint8Array): string {
  return toB64(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function safeFileSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || "form";
}

function parseDefinition(form: typeof forms.$inferSelect): FormDefinitionV2 {
  if (form.definitionV2) {
    try {
      const parsed = JSON.parse(form.definitionV2) as FormDefinitionV2;
      if (parsed && parsed.schemaVersion === 2 && Array.isArray(parsed.blocks)) return parsed;
    } catch {
      // Fallback to legacy fields.
    }
  }
  let legacy: FormField[];
  try {
    legacy = JSON.parse(form.fields || "[]") as FormField[];
  } catch {
    legacy = [];
  }
  return legacyFieldsToDefinitionV2(form.name, form.description, legacy);
}

/** Standard PDF fonts carry Latin-1 only: replace outside characters so text never throws. */
function latin1(s: string): string {
  return s.normalize("NFKC").replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
}

function hexToRgbTuple(hex: string | null | undefined): [number, number, number] {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((hex ?? "").trim());
  if (!m) return [37 / 255, 99 / 255, 235 / 255];
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function formatAnswerValue(val: unknown, block?: FormBlockV2): string {
  if (val === undefined || val === null || val === "") return "";
  if (typeof val === "string" && val.trim().startsWith("data:image/")) {
    return block?.type === "signature" ? "Signed" : "[Image]";
  }
  if (Array.isArray(val)) {
    return val
      .map((item) => {
        const s = String(item);
        const opt = block?.options?.find((o) => o.id === s || o.value === s);
        return opt ? opt.label : s;
      })
      .join(", ");
  }
  if (typeof val === "object") return JSON.stringify(val);
  const str = String(val);
  if (block?.options?.length) {
    const opt = block.options.find((o) => o.id === str || o.value === str);
    if (opt) return opt.label;
  }
  return str;
}

export async function signSubmissionPdfToken(
  deps: Deps,
  orgId: string,
  formId: string,
  submissionId: string,
): Promise<string> {
  const payloadB64 = toB64Url(enc.encode(JSON.stringify({ o: orgId, f: formId, s: submissionId })));
  const sig = await hmacSha256Hex(deps.config.appSecret, `form-pdf-v2:${payloadB64}`);
  return `${payloadB64}.${sig}`;
}

export async function verifySubmissionPdfToken(
  deps: Deps,
  token: string,
): Promise<{ orgId: string; formId: string; submissionId: string } | null> {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payloadB64, sig] = parts;
  const expected = await hmacSha256Hex(deps.config.appSecret, `form-pdf-v2:${payloadB64}`);
  if (!safeEqual(sig, expected)) return null;
  const rawBytes = tryFromB64(payloadB64);
  if (!rawBytes) return null;
  try {
    const parsed = JSON.parse(dec.decode(rawBytes)) as { o?: unknown; f?: unknown; s?: unknown };
    if (typeof parsed.o !== "string" || typeof parsed.f !== "string" || typeof parsed.s !== "string") return null;
    if (!parsed.o || !parsed.f || !parsed.s) return null;
    return { orgId: parsed.o, formId: parsed.f, submissionId: parsed.s };
  } catch {
    return null;
  }
}

export async function generateSubmissionPdf(
  deps: Deps,
  orgId: string,
  formId: string,
  submissionId: string,
): Promise<{ bytes: Uint8Array; filename: string }> {
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, orgId)))
    .get();
  if (!form) throw notFound("Form");

  const sub = await deps.db
    .select()
    .from(formSubmissions)
    .where(and(eq(formSubmissions.id, submissionId), eq(formSubmissions.formId, form.id), eq(formSubmissions.orgId, orgId), isNull(formSubmissions.deletedAt)))
    .get();
  if (!sub) throw notFound("Submission");

  const org = await deps.db
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .get();

  const def = parseDefinition(form);
  let answers: Record<string, unknown>;
  let variables: Record<string, number>;
  let hidden: Record<string, string>;
  try { answers = JSON.parse(sub.data || "{}") as Record<string, unknown>; } catch { answers = {}; }
  try { variables = sub.variablesJson ? (JSON.parse(sub.variablesJson) as Record<string, number>) : {}; } catch { variables = {}; }
  try {
    const m = sub.meta ? (JSON.parse(sub.meta) as { hidden?: Record<string, string> }) : {};
    hidden = m.hidden ?? {};
  } catch { hidden = {}; }

  const uploads = await deps.db
    .select()
    .from(formUploads)
    .where(and(eq(formUploads.orgId, orgId), eq(formUploads.submissionId, sub.id)))
    .all();

  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle(latin1(`${def.title || form.name} - Submission ${sub.id}`));
  pdf.setProducer("Multies Forms");

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4 width in pt
  const pageHeight = 841.89; // A4 height in pt
  const marginX = 48;
  const maxTextWidth = pageWidth - marginX * 2;

  const [ar, ag, ab] = hexToRgbTuple(def.theme?.accentColor);
  const accent = rgb(ar, ag, ab);
  const ink = rgb(0.11, 0.13, 0.16);
  const muted = rgb(0.42, 0.45, 0.5);
  const divider = rgb(0.88, 0.9, 0.93);

  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - 48;

  const ensureSpace = (needed: number) => {
    if (y - needed < 56) {
      page = pdf.addPage([pageWidth, pageHeight]);
      y = pageHeight - 54;
    }
  };

  const wrapLines = (text: string, size: number, f = font, width = maxTextWidth): string[] => {
    const clean = latin1(text).replace(/\r\n/g, "\n");
    const out: string[] = [];
    for (const para of clean.split("\n")) {
      if (!para) {
        out.push("");
        continue;
      }
      const words = para.split(/\s+/);
      let line = "";
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (f.widthOfTextAtSize(candidate, size) <= width) {
          line = candidate;
        } else {
          if (line) out.push(line);
          if (f.widthOfTextAtSize(word, size) <= width) {
            line = word;
          } else {
            let rem = word;
            while (rem.length > 0) {
              let cut = rem.length;
              while (cut > 1 && f.widthOfTextAtSize(rem.slice(0, cut), size) > width) cut--;
              out.push(rem.slice(0, cut));
              rem = rem.slice(cut);
            }
            line = "";
          }
        }
      }
      if (line) out.push(line);
    }
    return out.length ? out : [""];
  };

  // Top brand accent strip
  page.drawRectangle({ x: 0, y: pageHeight - 10, width: pageWidth, height: 10, color: accent });

  // Workspace label and form title
  const workspaceLabel = latin1(org?.name || "Multies");
  page.drawText(workspaceLabel, { x: marginX, y, size: 10, font: bold, color: accent });
  y -= 24;

  const titleLines = wrapLines(def.title || form.name, 20, bold);
  for (const line of titleLines) {
    page.drawText(line, { x: marginX, y, size: 20, font: bold, color: ink });
    y -= 24;
  }

  // Metadata row
  const submittedAt = sub.createdAt.toISOString().replace("T", " ").slice(0, 19) + " UTC";
  page.drawText(latin1(`Submission ID: ${sub.id}`), { x: marginX, y, size: 9.5, font, color: muted });
  page.drawText(latin1(`Submitted: ${submittedAt}`), { x: marginX + 260, y, size: 9.5, font, color: muted });
  y -= 14;

  if (sub.paymentStatus) {
    const amt = sub.paymentAmountCents !== null && sub.paymentAmountCents !== undefined
      ? ` ${(sub.paymentAmountCents / 100).toFixed(2)} ${(sub.paymentCurrency ?? "AUD").toUpperCase()}`
      : "";
    page.drawText(latin1(`Payment: ${sub.paymentStatus}${amt}`), { x: marginX, y, size: 9.5, font, color: muted });
    y -= 14;
  }

  // Horizontal rule
  y -= 4;
  page.drawRectangle({ x: marginX, y, width: maxTextWidth, height: 1, color: divider });
  y -= 20;

  // Answers section
  const handledKeys = new Set<string>();
  const signatureUploadsByField = new Map<string, typeof uploads[number]>();
  for (const u of uploads) {
    if (u.kind === "signature" && u.contentType === "image/png") {
      signatureUploadsByField.set(u.fieldId, u);
    }
  }

  const drawEntry = (label: string, value: string) => {
    const labelLines = wrapLines(label, 10, bold);
    const valLines = wrapLines(value || "-", 11, font);
    const needed = labelLines.length * 14 + valLines.length * 15 + 14;
    ensureSpace(needed);
    for (const l of labelLines) {
      page.drawText(l, { x: marginX, y, size: 10, font: bold, color: muted });
      y -= 14;
    }
    for (const v of valLines) {
      page.drawText(v, { x: marginX, y, size: 11, font, color: ink });
      y -= 15;
    }
    y -= 8;
  };

  const drawSignatureBytes = async (label: string, sigBytes: Uint8Array) => {
    ensureSpace(120);
    page.drawText(latin1(label || "Signature"), { x: marginX, y, size: 10, font: bold, color: muted });
    y -= 16;
    try {
      const png = await pdf.embedPng(sigBytes);
      const maxW = 220;
      const maxH = 80;
      const scale = Math.min(maxW / Math.max(1, png.width), maxH / Math.max(1, png.height), 1);
      const drawW = png.width * scale;
      const drawH = png.height * scale;
      page.drawRectangle({ x: marginX, y: y - drawH - 8, width: drawW + 12, height: drawH + 12, borderColor: divider, borderWidth: 1 });
      page.drawImage(png, { x: marginX + 6, y: y - drawH - 2, width: drawW, height: drawH });
      y -= drawH + 22;
    } catch {
      drawEntry(label || "Signature", "Signed");
    }
  };

  for (const block of def.blocks) {
    if (!isInputBlock(block.type) || block.type === "hidden") continue;
    const rawVal = answers[block.id];
    const sigUpload = signatureUploadsByField.get(block.id);
    if (rawVal === undefined && !sigUpload) continue;
    handledKeys.add(block.id);

    if (sigUpload) {
      try {
        const sigBytes = await blobsFor(deps).readAll(`fu/${sigUpload.orgId}/${sigUpload.id}`, Number(sigUpload.parts), sigUpload.size);
        await drawSignatureBytes(block.label || "Signature", sigBytes);
      } catch {
        drawEntry(block.label || "Signature", "Signed");
      }
      continue;
    }

    if (block.type === "signature" && typeof rawVal === "string") {
      const trimmed = rawVal.trim();
      const prefix = "data:image/png;base64,";
      if (trimmed.toLowerCase().startsWith(prefix)) {
        const b64 = trimmed.slice(prefix.length);
        const sigBytes = tryFromB64(b64);
        if (sigBytes && sigBytes.length > 0) {
          await drawSignatureBytes(block.label || "Signature", sigBytes);
        } else {
          drawEntry(block.label || "Signature", "Signed");
        }
        continue;
      }
    }

    const formatted = formatAnswerValue(rawVal, block);
    if (formatted !== "") {
      drawEntry(block.label || block.id, formatted);
    }
  }

  // Render any extra answers not matched by current block definitions.
  for (const [key, val] of Object.entries(answers)) {
    if (handledKeys.has(key)) continue;
    const formatted = formatAnswerValue(val);
    if (formatted !== "") drawEntry(key, formatted);
  }

  // Computed score, outcome, and variables summary
  const varEntries = Object.entries(variables).filter(([, v]) => typeof v === "number" && Number.isFinite(v));
  const outcome = sub.outcomeId ? def.outcomes?.find((o) => o.id === sub.outcomeId) : null;
  if (sub.score !== null || outcome || varEntries.length > 0) {
    ensureSpace(70);
    y -= 4;
    page.drawRectangle({ x: marginX, y, width: maxTextWidth, height: 1, color: divider });
    y -= 18;
    page.drawText("Summary", { x: marginX, y, size: 12, font: bold, color: ink });
    y -= 18;
    if (sub.score !== null && sub.score !== undefined) {
      drawEntry("Score", String(sub.score));
    }
    if (outcome) {
      drawEntry("Outcome", outcome.title);
    }
    if (varEntries.length > 0) {
      const summaryLine = varEntries.map(([k, v]) => `${k}: ${v}`).join("  |  ");
      drawEntry("Calculated variables", summaryLine);
    }
  }

  // Hidden fields summary (if present)
  const hiddenEntries = Object.entries(hidden).filter(([, v]) => v !== "");
  if (hiddenEntries.length > 0) {
    ensureSpace(48);
    const hiddenLine = hiddenEntries.map(([k, v]) => `${k}=${v}`).join(", ");
    drawEntry("Hidden fields", hiddenLine);
  }

  // Page numbers in footer
  const pages = pdf.getPages();
  pages.forEach((p, idx) => {
    p.drawText(`Page ${idx + 1} of ${pages.length}`, {
      x: pageWidth - marginX - 60,
      y: 26,
      size: 8.5,
      font,
      color: muted,
    });
  });

  const bytes = await pdf.save();
  return {
    bytes,
    filename: `${safeFileSlug(def.title || form.name)}-${sub.id}.pdf`,
  };
}

export async function exportFormSubmissionsXlsx(
  deps: Deps,
  orgId: string,
  formId: string,
): Promise<{ bytes: Uint8Array; filename: string }> {
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  const def = parseDefinition(form);
  const subs = await deps.db
    .select()
    .from(formSubmissions)
    .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.formId, form.id), isNull(formSubmissions.deletedAt)))
    .orderBy(desc(formSubmissions.createdAt))
    .limit(10_000)
    .all();

  const inputBlocks = def.blocks.filter((b) => isInputBlock(b.type) && b.type !== "hidden");
  const blockMap = new Map(inputBlocks.map((b) => [b.id, b]));
  const fieldIds: string[] = inputBlocks.map((b) => b.id);
  const fieldSet = new Set(fieldIds);

  const hiddenKeySet = new Set<string>(
    def.blocks.filter((b) => b.type === "hidden" && b.hiddenKey).map((b) => b.hiddenKey!),
  );

  const parsedSubs = subs.map((s) => {
    let answers: Record<string, unknown>;
    let hidden: Record<string, string>;
    try { answers = JSON.parse(s.data || "{}") as Record<string, unknown>; } catch { answers = {}; }
    try {
      const m = s.meta ? (JSON.parse(s.meta) as { hidden?: Record<string, string> }) : {};
      hidden = m.hidden ?? {};
    } catch { hidden = {}; }
    for (const k of Object.keys(answers)) {
      if (!fieldSet.has(k)) {
        fieldSet.add(k);
        fieldIds.push(k);
      }
    }
    for (const k of Object.keys(hidden)) {
      hiddenKeySet.add(k);
    }
    return { sub: s, answers, hidden };
  });

  const hiddenKeys = [...hiddenKeySet];
  const header: Cell[] = [
    "Submission ID",
    "Submitted At",
    ...fieldIds.map((id) => blockMap.get(id)?.label || id),
    ...hiddenKeys.map((k) => `Hidden: ${k}`),
    "Score",
    "Outcome",
    "Payment Status",
    "Payment Amount",
    "Payment Currency",
  ];

  const rows: Cell[][] = [header];
  for (const { sub, answers, hidden } of parsedSubs) {
    const answerCells: Cell[] = fieldIds.map((id) => {
      const val = answers[id];
      if (typeof val === "number" && Number.isFinite(val)) return val;
      return formatAnswerValue(val, blockMap.get(id));
    });
    const hiddenCells: Cell[] = hiddenKeys.map((k) => hidden[k] ?? "");
    const paymentAmount: Cell =
      sub.paymentAmountCents !== null && sub.paymentAmountCents !== undefined
        ? Number((sub.paymentAmountCents / 100).toFixed(2))
        : "";
    rows.push([
      sub.id,
      sub.createdAt.toISOString(),
      ...answerCells,
      ...hiddenCells,
      sub.score ?? "",
      sub.outcomeId ?? "",
      sub.paymentStatus ?? "",
      paymentAmount,
      sub.paymentCurrency ?? "",
    ]);
  }

  const bytes = writeXlsx([{ name: def.title || form.name || "Submissions", rows }]);
  return {
    bytes,
    filename: `${safeFileSlug(def.title || form.name)}-submissions.xlsx`,
  };
}
