/**
 * Forms Engine v2 versioning, draft/publish lifecycle, 90-day trash/restore,
 * and retention sweep (submissions + uploads cleanup).
 */
import { and, desc, eq, isNotNull, isNull, lt, max } from "drizzle-orm";
import type { Deps } from "../../context";
import { formSubmissions, formUploads, formVersions, forms } from "../../db/schema";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { assertWritable, recordWrite, sortableId, type SuiteActor } from "../suite/common";
import { canManageForm } from "./common";
import { deleteSubmissionUploads } from "../forms-td2/uploads";
import { blobsFor } from "../suite/drive-r101";
import type { FormField } from "@/shared/form-logic";
import {
  definitionV2ToLegacyFields,
  legacyFieldsToDefinitionV2,
  validateDefinitionV2,
  type FormDefinitionV2,
  type ValidationIssue,
} from "@/shared/form-engine-v2";

const RESTORE_DAYS = 90;
const RESTORE_WINDOW_MS = RESTORE_DAYS * 86_400_000;

function parseLegacyDefinition(form: typeof forms.$inferSelect): FormDefinitionV2 {
  let legacyFields: FormField[];
  try {
    legacyFields = JSON.parse(form.fields || "[]") as FormField[];
  } catch {
    legacyFields = [];
  }
  return legacyFieldsToDefinitionV2(form.name, form.description, legacyFields, {
    layout: form.mode === "chat" ? "chat" : "page",
  });
}

function parseDefinitionFromForm(form: typeof forms.$inferSelect): FormDefinitionV2 {
  if (form.definitionV2) {
    try {
      const parsed = JSON.parse(form.definitionV2) as FormDefinitionV2;
      if (parsed && parsed.schemaVersion === 2 && Array.isArray(parsed.blocks)) {
        return parsed;
      }
    } catch {
      // Fallback to legacy conversion below.
    }
  }
  return parseLegacyDefinition(form);
}

async function loadActiveForm(deps: Deps, orgId: string, formId: string) {
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");
  return form;
}

async function maxStoredVersion(deps: Deps, formId: string): Promise<number> {
  const row = await deps.db
    .select({ maxVer: max(formVersions.version) })
    .from(formVersions)
    .where(eq(formVersions.formId, formId))
    .get();
  return Number(row?.maxVer ?? 0);
}

async function loadVersionDefinition(
  deps: Deps,
  orgId: string,
  formId: string,
  version: number,
): Promise<FormDefinitionV2 | null> {
  if (!Number.isInteger(version) || version <= 0) return null;
  const row = await deps.db
    .select({ definitionJson: formVersions.definitionJson })
    .from(formVersions)
    .where(and(eq(formVersions.formId, formId), eq(formVersions.orgId, orgId), eq(formVersions.version, version)))
    .get();
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.definitionJson) as FormDefinitionV2;
    if (parsed && parsed.schemaVersion === 2 && Array.isArray(parsed.blocks)) {
      return parsed;
    }
  } catch {
    // Fallback to form definition below.
  }
  return null;
}

export async function getFormDefinitionV2(
  deps: Deps,
  orgId: string,
  formId: string,
  which?: "draft" | "published",
): Promise<{
  form: typeof forms.$inferSelect;
  definition: FormDefinitionV2;
  draftVersion: number;
  publishedVersion: number;
}> {
  const form = await loadActiveForm(deps, orgId, formId);
  const draftVersion = form.draftVersion ?? 1;
  const publishedVersion = form.publishedVersion ?? 0;

  if (which === "published") {
    if (publishedVersion > 0) {
      const pubDef = await loadVersionDefinition(deps, orgId, form.id, publishedVersion);
      if (pubDef) return { form, definition: pubDef, draftVersion, publishedVersion };
    }
    return {
      form,
      definition: parseDefinitionFromForm(form),
      draftVersion,
      publishedVersion,
    };
  }

  // Default / "draft": prefer the latest draft snapshot row before falling back to form.definitionV2.
  const draftDef = await loadVersionDefinition(deps, orgId, form.id, draftVersion);
  if (draftDef) {
    return { form, definition: draftDef, draftVersion, publishedVersion };
  }

  return {
    form,
    definition: parseDefinitionFromForm(form),
    draftVersion,
    publishedVersion,
  };
}

export async function saveFormDraftV2(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  definition: FormDefinitionV2,
  expectedDraftVersion?: number,
): Promise<{ draftVersion: number; definition: FormDefinitionV2; issues: ValidationIssue[] }> {
  assertWritable(actor);
  const form = await loadActiveForm(deps, actor.orgId, formId);
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the person who made this form can change it.");
  }
  const currentDraftVersion = form.draftVersion ?? 1;
  if (expectedDraftVersion !== undefined && expectedDraftVersion !== currentDraftVersion) {
    throw conflict(`Form draft version conflict: expected ${expectedDraftVersion}, found ${currentDraftVersion}.`);
  }
  if (!definition || definition.schemaVersion !== 2 || !Array.isArray(definition.blocks)) {
    throw badRequest("Form definition must use schemaVersion 2.");
  }

  const issues = validateDefinitionV2(definition, { forPublish: false });
  const now = deps.now();
  const highest = await maxStoredVersion(deps, form.id);
  const nextDraftVersion = Math.max(currentDraftVersion, highest) + 1;
  const defJson = JSON.stringify(definition);
  const hasPublished = (form.publishedVersion ?? 0) > 0;

  const formPatch: Partial<typeof forms.$inferInsert> = hasPublished
    ? {
        // Keep live published definitionV2, fields, actionsJson, name, and description untouched until publishFormV2.
        draftVersion: nextDraftVersion,
        updatedAt: now,
        version: form.version + 1,
      }
    : {
        name: definition.title?.trim() ? definition.title.trim().slice(0, 120) : form.name,
        description: definition.description !== undefined ? definition.description.slice(0, 2000) : form.description,
        definitionV2: defJson,
        fields: JSON.stringify(definitionV2ToLegacyFields(definition)),
        draftVersion: nextDraftVersion,
        actionsJson: JSON.stringify(definition.actions ?? []),
        webmcpEnabled: Boolean(definition.settings?.enableWebMcp),
        updatedAt: now,
        version: form.version + 1,
      };

  const updated = await deps.db
    .update(forms)
    .set(formPatch)
    .where(and(eq(forms.id, form.id), eq(forms.draftVersion, currentDraftVersion)))
    .returning({ id: forms.id });

  if (!updated.length) {
    throw conflict("Form draft was updated by another session. Reload and try again.");
  }

  await deps.db.insert(formVersions).values({
    id: sortableId("fv", now.getTime()),
    orgId: actor.orgId,
    formId: form.id,
    version: nextDraftVersion,
    status: "draft",
    definitionJson: defJson,
    createdById: actor.userId || null,
    createdAt: now,
  });

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: form.id,
    op: "update",
    version: form.version + 1,
    verb: "form.draft_saved",
    data: { draftVersion: nextDraftVersion },
  });

  return { draftVersion: nextDraftVersion, definition, issues };
}

export async function publishFormV2(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
): Promise<{ publishedVersion: number; versionId: string }> {
  assertWritable(actor);
  const { form, definition, draftVersion } = await getFormDefinitionV2(deps, actor.orgId, formId, "draft");
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the person who made this form can publish it.");
  }

  const issues = validateDefinitionV2(definition, { forPublish: true });
  if (issues.length > 0) {
    throw badRequest(issues[0].message, { issues });
  }

  const now = deps.now();
  const targetVersion = draftVersion;
  const defJson = JSON.stringify(definition);
  const legacyFields = definitionV2ToLegacyFields(definition);
  const actionsJson = JSON.stringify(definition.actions ?? []);
  const nextName = definition.title?.trim() ? definition.title.trim().slice(0, 120) : form.name;
  const nextDesc = definition.description !== undefined ? definition.description.slice(0, 2000) : form.description;

  // Mark any previously published snapshots as archived.
  await deps.db
    .update(formVersions)
    .set({ status: "archived" })
    .where(and(eq(formVersions.formId, form.id), eq(formVersions.orgId, actor.orgId), eq(formVersions.status, "published")));

  const existing = await deps.db
    .select({ id: formVersions.id })
    .from(formVersions)
    .where(and(eq(formVersions.formId, form.id), eq(formVersions.version, targetVersion)))
    .get();

  let versionId: string;
  if (existing) {
    versionId = existing.id;
    await deps.db
      .update(formVersions)
      .set({ status: "published", definitionJson: defJson })
      .where(eq(formVersions.id, existing.id));
  } else {
    versionId = sortableId("fv", now.getTime());
    await deps.db.insert(formVersions).values({
      id: versionId,
      orgId: actor.orgId,
      formId: form.id,
      version: targetVersion,
      status: "published",
      definitionJson: defJson,
      createdById: actor.userId || null,
      createdAt: now,
    });
  }

  await deps.db
    .update(forms)
    .set({
      name: nextName,
      description: nextDesc,
      publishedVersion: targetVersion,
      definitionV2: defJson,
      fields: JSON.stringify(legacyFields),
      actionsJson,
      webmcpEnabled: Boolean(definition.settings?.enableWebMcp),
      updatedAt: now,
      version: form.version + 1,
    })
    .where(eq(forms.id, form.id));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: form.id,
    op: "update",
    version: form.version + 1,
    verb: "form.published",
    data: { publishedVersion: targetVersion, versionId },
  });

  return { publishedVersion: targetVersion, versionId };
}

export async function listFormVersions(
  deps: Deps,
  orgId: string,
  formId: string,
): Promise<Array<{ id: string; version: number; status: string; createdById: string | null; createdAt: string }>> {
  await loadActiveForm(deps, orgId, formId);
  const rows = await deps.db
    .select()
    .from(formVersions)
    .where(and(eq(formVersions.orgId, orgId), eq(formVersions.formId, formId)))
    .orderBy(desc(formVersions.version))
    .limit(100)
    .all();

  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    status: r.status,
    createdById: r.createdById ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function restoreFormVersion(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  version: number,
): Promise<{ draftVersion: number; restoredFrom: number }> {
  assertWritable(actor);
  const form = await loadActiveForm(deps, actor.orgId, formId);
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the person who made this form can restore versions.");
  }

  const snap = await deps.db
    .select()
    .from(formVersions)
    .where(and(eq(formVersions.orgId, actor.orgId), eq(formVersions.formId, form.id), eq(formVersions.version, version)))
    .get();
  if (!snap) throw notFound("Form version");

  const definition = JSON.parse(snap.definitionJson) as FormDefinitionV2;
  const now = deps.now();
  const highest = await maxStoredVersion(deps, form.id);
  const nextDraftVersion = Math.max(form.draftVersion ?? 1, highest) + 1;
  const legacyFields = definitionV2ToLegacyFields(definition);

  await deps.db.insert(formVersions).values({
    id: sortableId("fv", now.getTime()),
    orgId: actor.orgId,
    formId: form.id,
    version: nextDraftVersion,
    status: "draft",
    definitionJson: snap.definitionJson,
    createdById: actor.userId || null,
    createdAt: now,
  });

  const hasPublished = (form.publishedVersion ?? 0) > 0;
  await deps.db
    .update(forms)
    .set(
      hasPublished
        ? {
            draftVersion: nextDraftVersion,
            updatedAt: now,
            version: form.version + 1,
          }
        : {
            name: definition.title?.trim() ? definition.title.trim().slice(0, 120) : form.name,
            description: definition.description !== undefined ? definition.description.slice(0, 2000) : form.description,
            definitionV2: snap.definitionJson,
            fields: JSON.stringify(legacyFields),
            draftVersion: nextDraftVersion,
            actionsJson: JSON.stringify(definition.actions ?? []),
            webmcpEnabled: Boolean(definition.settings?.enableWebMcp),
            updatedAt: now,
            version: form.version + 1,
          },
    )
    .where(eq(forms.id, form.id));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: form.id,
    op: "update",
    version: form.version + 1,
    verb: "form.version_restored",
    data: { draftVersion: nextDraftVersion, restoredFrom: version },
  });

  return { draftVersion: nextDraftVersion, restoredFrom: version };
}

export async function trashFormV2(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
): Promise<{ ok: true; restoreDays: number }> {
  assertWritable(actor);
  const form = await loadActiveForm(deps, actor.orgId, formId);
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the person who made this form can trash it.");
  }

  const now = deps.now();
  await deps.db
    .update(forms)
    .set({
      deletedAt: now,
      enabled: false,
      updatedAt: now,
      version: form.version + 1,
    })
    .where(eq(forms.id, form.id));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: form.id,
    op: "delete",
    version: form.version + 1,
    verb: "form.trashed",
    data: { restoreDays: RESTORE_DAYS },
  });

  return { ok: true, restoreDays: RESTORE_DAYS };
}

export async function restoreFormV2(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
): Promise<{ ok: true; id: string }> {
  assertWritable(actor);
  const form = await deps.db
    .select()
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId)))
    .get();
  if (!form) throw notFound("Form");
  if (!canManageForm(actor, form.createdById)) {
    throw forbidden("Only workspace admins and the person who made this form can restore it.");
  }
  if (!form.deletedAt) return { ok: true, id: form.id };

  const now = deps.now();
  if (now.getTime() - form.deletedAt.getTime() > RESTORE_WINDOW_MS) {
    throw new HttpError(410, "restore_expired", "This form was trashed more than 90 days ago and can no longer be restored.");
  }

  await deps.db
    .update(forms)
    .set({
      deletedAt: null,
      enabled: true,
      updatedAt: now,
      version: form.version + 1,
    })
    .where(eq(forms.id, form.id));

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: form.id,
    op: "update",
    version: form.version + 1,
    verb: "form.restored",
  });

  return { ok: true, id: form.id };
}

export async function listTrashedFormsV2(
  deps: Deps,
  orgId: string,
): Promise<Array<{ id: string; name: string; deletedAt: string }>> {
  const rows = await deps.db
    .select({ id: forms.id, name: forms.name, deletedAt: forms.deletedAt })
    .from(forms)
    .where(and(eq(forms.orgId, orgId), isNotNull(forms.deletedAt)))
    .orderBy(desc(forms.deletedAt))
    .limit(200)
    .all();

  return rows
    .filter((r) => r.deletedAt !== null)
    .map((r) => ({ id: r.id, name: r.name, deletedAt: r.deletedAt!.toISOString() }));
}

export async function sweepFormRetention(
  deps: Deps,
  orgId?: string,
): Promise<{ deletedSubmissions: number; purgedForms: number }> {
  const now = deps.now();
  const trashCutoff = new Date(now.getTime() - RESTORE_WINDOW_MS);
  let deletedSubmissions = 0;
  let purgedForms = 0;

  // 1. Soft-delete submissions older than each form's retentionDays policy.
  const retentionForms = await deps.db
    .select({ id: forms.id, orgId: forms.orgId, retentionDays: forms.retentionDays })
    .from(forms)
    .where(and(isNotNull(forms.retentionDays), isNull(forms.deletedAt), orgId ? eq(forms.orgId, orgId) : undefined))
    .all();

  for (const f of retentionForms) {
    const days = Number(f.retentionDays ?? 0);
    if (!Number.isFinite(days) || days <= 0) continue;
    const subCutoff = new Date(now.getTime() - days * 86_400_000);
    const expired = await deps.db
      .select({ id: formSubmissions.id })
      .from(formSubmissions)
      .where(and(eq(formSubmissions.formId, f.id), isNull(formSubmissions.deletedAt), lt(formSubmissions.createdAt, subCutoff)))
      .all();
    if (!expired.length) continue;
    const ids = expired.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 80) {
      const chunk = ids.slice(i, i + 80);
      await deps.db
        .update(formSubmissions)
        .set({ deletedAt: now })
        .where(inIds(formSubmissions.id, chunk));
    }
    await deleteSubmissionUploads(deps, f.orgId, ids);
    deletedSubmissions += ids.length;
  }

  // 2. Hard-purge submissions that were trashed more than 90 days ago.
  const staleSubs = await deps.db
    .select({ id: formSubmissions.id, orgId: formSubmissions.orgId })
    .from(formSubmissions)
    .where(and(isNotNull(formSubmissions.deletedAt), lt(formSubmissions.deletedAt, trashCutoff), orgId ? eq(formSubmissions.orgId, orgId) : undefined))
    .all();

  if (staleSubs.length) {
    const byOrg = new Map<string, string[]>();
    for (const s of staleSubs) {
      const list = byOrg.get(s.orgId) ?? [];
      list.push(s.id);
      byOrg.set(s.orgId, list);
    }
    for (const [sOrgId, ids] of byOrg) {
      await deleteSubmissionUploads(deps, sOrgId, ids);
      for (let i = 0; i < ids.length; i += 80) {
        const chunk = ids.slice(i, i + 80);
        await deps.db.delete(formSubmissions).where(inIds(formSubmissions.id, chunk));
      }
    }
    deletedSubmissions += staleSubs.length;
  }

  // 3. Hard-purge forms that were trashed more than 90 days ago, cleaning uploads first.
  const staleForms = await deps.db
    .select({ id: forms.id, orgId: forms.orgId })
    .from(forms)
    .where(and(isNotNull(forms.deletedAt), lt(forms.deletedAt, trashCutoff), orgId ? eq(forms.orgId, orgId) : undefined))
    .all();

  if (staleForms.length) {
    const blobs = blobsFor(deps);
    for (const f of staleForms) {
      const formSubs = await deps.db
        .select({ id: formSubmissions.id })
        .from(formSubmissions)
        .where(eq(formSubmissions.formId, f.id))
        .all();
      if (formSubs.length) {
        await deleteSubmissionUploads(deps, f.orgId, formSubs.map((s) => s.id));
      }
      // Clean any unattached form uploads so blob storage does not leak.
      const remainingUploads = await deps.db
        .select()
        .from(formUploads)
        .where(eq(formUploads.formId, f.id))
        .all();
      for (const u of remainingUploads) {
        await blobs.delete(`fu/${u.orgId}/${u.id}`, Number(u.parts));
      }
      await deps.db.delete(forms).where(eq(forms.id, f.id));
      purgedForms++;
    }
  }

  return { deletedSubmissions, purgedForms };
}
