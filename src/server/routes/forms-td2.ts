/**
 * TD2 (FORMS_TD2): Forms pro paths.
 *   POST   /api/public/forms/:slug/uploads?field=   raw bytes (x-multies-upload: 1, x-file-name), no sign in
 *   GET    /api/public/forms/:slug/images/:fieldId  an image block's picture, no sign in
 *   GET    /api/forms/:id/uploads/:uploadId         a response's file, workspace members only
 *   DELETE /api/forms/:id/responses/:sid            deletes a response and its files, admins
 * All answer 404 with the flag off. File names and bytes are never logged.
 */
import { Hono, type Context } from "hono";
import { and, eq, gte, sql } from "drizzle-orm";
import type { AppEnv, Deps } from "../context";
import { formUploads, forms } from "../db/schema";
import { requireAdmin, requireAuth } from "../middleware";
import { HttpError, notFound } from "../lib/errors";
import {
  allowedKinds,
  cleanFileName,
  FILE_KINDS,
  fieldMaxBytes,
  formatBytes,
  MAX_UPLOAD_BYTES,
  sniffType,
  UPLOAD_LIMITS,
} from "@/shared/forms-td2";
import { isUpload, UPLOAD_ID, type LogicField } from "@/shared/form-logic";
import { deleteResponse, formImage, newUploadId, openUpload, receiveUpload, sweepPending } from "../services/forms-td2/uploads";
import { hashFormSenderIp, loadPublicFormBySlug } from "../services/forms/common";
import { getFormDefinitionV2 } from "../services/forms/versions";
import { blobsFor } from "../services/suite/drive-r101";
import { td7UploadGate } from "../services/suite/forms"; // TD7
import { flagOnForOwner, flagOnNow } from "../services/console/flag-gate"; // OPS1 feature flags

/** Reads the raw body with a hard cap, so a huge upload never sits in memory whole. */
async function readCapped(c: Context<AppEnv>, cap: number): Promise<Uint8Array> {
  if (c.req.header("x-multies-upload") !== "1") throw new HttpError(400, "bad_request", "Upload from the form page.");
  const tooBig = () => new HttpError(413, "file_too_large", "Files can be up to 10 MB here.");
  if (Number(c.req.header("content-length") ?? "0") > cap) throw tooBig();
  const body = c.req.raw.body;
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > cap) { await reader.cancel().catch(() => undefined); throw tooBig(); }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const ch of chunks) { out.set(ch, at); at += ch.length; }
  return out;
}

const fileName = (c: Context<AppEnv>) => { try { return decodeURIComponent(c.req.header("x-file-name") ?? "").slice(0, 300); } catch { return ""; } };
const FILE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";
const INLINE = ["image/png", "image/jpeg", "image/webp", "image/gif"];

const slugOrgId = (c: Context<AppEnv>) => async () =>
  (await c.var.deps.db.select({ orgId: forms.orgId }).from(forms).where(eq(forms.slug, (c.req.param("slug") ?? "").toLowerCase())).get())?.orgId;

/** OPS1 feature flags: Forms pro for the workspace that owns the public form (its slug read only when values differ). */
const formsTd2OnForSlug = (c: Context<AppEnv>) => flagOnForOwner(c, "formsTd2", slugOrgId(c));
const formsV2OnForSlug = (c: Context<AppEnv>) => flagOnForOwner(c, "formsV2", slugOrgId(c));

async function receiveV2Upload(
  deps: Deps,
  u: { slug: string; fieldId: string; name: string; bytes: Uint8Array; ip: string },
) {
  const f = await loadPublicFormBySlug(deps, u.slug);
  let uploadField: LogicField | undefined;
  try {
    const loaded = await getFormDefinitionV2(deps, f.orgId, f.id, f.publishedVersion > 0 ? "published" : "draft");
    const block = loaded.definition.blocks.find((b) => b.id === u.fieldId && (b.type === "file" || b.type === "signature"));
    if (block && (block.type === "file" || block.type === "signature")) {
      uploadField = {
        id: block.id,
        label: block.label,
        type: block.type,
        required: Boolean(block.required),
        maxSizeMb: block.maxFileMb ? Math.max(1, Math.min(10, Math.round(block.maxFileMb))) : 10,
        maxFiles: block.maxFiles ? Math.max(1, Math.min(5, Math.round(block.maxFiles))) : 1,
      };
    }
  } catch {
    // Fallback to legacy fields below.
  }
  if (!uploadField) {
    uploadField = (JSON.parse(f.fields) as LogicField[]).find((x) => x.id === u.fieldId && isUpload(x.type));
  }
  if (!uploadField) throw notFound("Question");

  const max = fieldMaxBytes(uploadField);
  if (!u.bytes.length) throw new HttpError(422, "file_empty", "That file is empty.");
  if (u.bytes.length > max) throw new HttpError(413, "file_too_large", `Files can be up to ${formatBytes(max)} here.`);
  const kinds = allowedKinds(uploadField);
  const sniffed = sniffType(u.bytes, uploadField.type === "signature" ? "signature.png" : u.name);
  if (!sniffed || !kinds.includes(sniffed.kind) || (uploadField.type === "signature" && sniffed.type !== "image/png")) {
    const allowed = FILE_KINDS.filter((k) => kinds.includes(k.id)).map((k) => k.hint).join(", ");
    throw new HttpError(
      422,
      "file_type",
      uploadField.type === "signature"
        ? "The signature couldn't be read. Please sign again."
        : `This file type isn't accepted here. You can send: ${allowed}.`,
    );
  }

  const now = deps.now();
  const ipHash = await hashFormSenderIp(deps, u.ip);
  const [mine, all, kept] = await Promise.all([
    deps.db.select({ n: sql<number>`count(*)` }).from(formUploads).where(and(eq(formUploads.formId, f.id), eq(formUploads.ipHash, ipHash), gte(formUploads.createdAt, new Date(now.getTime() - UPLOAD_LIMITS.senderWindowMs)))).get(),
    deps.db.select({ n: sql<number>`count(*)` }).from(formUploads).where(and(eq(formUploads.formId, f.id), gte(formUploads.createdAt, new Date(now.getTime() - UPLOAD_LIMITS.formWindowMs)))).get(),
    deps.db.select({ n: sql<number>`coalesce(sum(${formUploads.size}), 0)` }).from(formUploads).where(eq(formUploads.orgId, f.orgId)).get(),
  ]);
  if (Number(mine?.n ?? 0) >= UPLOAD_LIMITS.perSender) throw new HttpError(429, "rate_limited", "That's a lot of files. Please try again in a few minutes.");
  if (Number(all?.n ?? 0) >= UPLOAD_LIMITS.perForm) throw new HttpError(429, "rate_limited", "This form is getting a lot of files right now. Please try again later.");
  if (Number(kept?.n ?? 0) + u.bytes.length > UPLOAD_LIMITS.workspaceBytes) throw new HttpError(413, "storage_full", "This form can't take more files right now. Please contact its owner.");

  await sweepPending(deps, f.id);
  const id = newUploadId();
  const name = uploadField.type === "signature" ? "signature.png" : cleanFileName(u.name, sniffed.ext);
  const parts = await blobsFor(deps).put(`fu/${f.orgId}/${id}`, u.bytes, sniffed.type);
  await deps.db.insert(formUploads).values({
    id,
    orgId: f.orgId,
    formId: f.id,
    fieldId: uploadField.id,
    kind: uploadField.type === "signature" ? "signature" : "file",
    name,
    contentType: sniffed.type,
    size: u.bytes.length,
    parts,
    ipHash,
    createdAt: now,
  });
  return { id, name, size: u.bytes.length, type: sniffed.type };
}

export function formsTd2PublicRoutes() {
  return new Hono<AppEnv>()
    // Handlers check the flag themselves: a "*" middleware here would run for every /api/public path.
    .post("/forms/:slug/uploads", async (c) => {
      const td2On = await formsTd2OnForSlug(c);
      const v2On = td2On ? false : await formsV2OnForSlug(c);
      if (!td2On && !v2On) throw notFound("Form"); // OPS1: per workspace flag (formsV2 or formsTd2)
      await td7UploadGate(c.var.deps, c.req.param("slug"), c.req.header("x-form-access")); // TD7: closed 410, password 401, before any bytes are read
      const bytes = await readCapped(c, MAX_UPLOAD_BYTES);
      const payload = { slug: c.req.param("slug"), fieldId: (c.req.query("field") ?? "").slice(0, 64), name: fileName(c), bytes, ip: c.var.ip };
      const out = td2On ? await receiveUpload(c.var.deps, payload) : await receiveV2Upload(c.var.deps, payload);
      return c.json(out, 201);
    })
    .get("/forms/:slug/images/:fieldId", async (c) => {
      if (!(await formsTd2OnForSlug(c))) throw notFound("Form"); // OPS1: per workspace flag (the form's workspace)
      const img = await formImage(c.var.deps, c.req.param("slug"), c.req.param("fieldId"));
      return new Response(img.bytes.slice(), { headers: {
        "content-type": img.type, "content-length": String(img.bytes.length), "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff", "content-security-policy": FILE_CSP, "cross-origin-resource-policy": "same-origin",
      } });
    });
}

export function formsTd2Routes() {
  return new Hono<AppEnv>()
    .get("/:id/uploads/:uploadId", requireAuth, async (c) => {
      const td2On = flagOnNow(c, "formsTd2");
      const v2On = flagOnNow(c, "formsV2");
      if (!td2On && !v2On) throw notFound("Form"); // OPS1: per workspace flag
      let f: { name: string; type: string; size: number; stream: ReadableStream<Uint8Array> };
      if (td2On) {
        f = await openUpload(c.var.deps, c.var.auth.orgId, c.req.param("id"), c.req.param("uploadId"));
      } else {
        const uploadId = c.req.param("uploadId");
        if (!UPLOAD_ID.test(uploadId)) throw notFound("File");
        const r = await c.var.deps.db
          .select()
          .from(formUploads)
          .where(and(eq(formUploads.id, uploadId), eq(formUploads.orgId, c.var.auth.orgId), eq(formUploads.formId, c.req.param("id"))))
          .get();
        if (!r || !r.submissionId) throw notFound("File");
        f = { name: r.name, type: r.contentType, size: r.size, stream: blobsFor(c.var.deps).read(`fu/${r.orgId}/${r.id}`, Number(r.parts), r.size) };
      }
      const inline = c.req.query("inline") === "1" && INLINE.includes(f.type);
      const ascii = f.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
      return new Response(f.stream, { headers: {
        "content-type": inline || INLINE.includes(f.type) ? f.type : "application/octet-stream",
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        "content-length": String(f.size), "cache-control": "private, no-store", "x-content-type-options": "nosniff",
        "content-security-policy": FILE_CSP, "cross-origin-resource-policy": "same-origin",
      } });
    })
    // OPS1: per workspace flag.
    .delete("/:id/responses/:sid", requireAuth, requireAdmin, async (c) => { if (!flagOnNow(c, "formsTd2")) throw notFound("Form"); return c.json(await deleteResponse(c.var.deps, c.var.auth.orgId, c.req.param("id"), c.req.param("sid"))); });
}
