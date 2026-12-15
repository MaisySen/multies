/**
 * In-Studio Block Comments, Delete-Impact Check & 1-Click Accessibility Audit (Forms v3).
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { formBlockComments, formIntegrations, forms } from "../../db/schema";
import { forbidden, HttpError, notFound } from "../../lib/errors";
import { assertWritable, recordWrite, sortableId, type SuiteActor } from "../suite/common";
import { canManageForm } from "./common";
import { getFormDefinitionV2 } from "./versions";
import {
  analyzeBlockDeleteImpact,
  auditFormAccessibility,
  checkThemeContrast,
  suggestAccessibleTextColor,
  type BlockDeleteImpact,
  type FormA11yIssue,
} from "@/shared/form-engine-v2";

export interface BlockCommentRecord {
  id: string;
  orgId: string;
  formId: string;
  blockId: string;
  authorUserId: string | null;
  authorName: string;
  body: string;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedBy: string | null;
  createdAt: string;
}

function presentComment(row: typeof formBlockComments.$inferSelect): BlockCommentRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    formId: row.formId,
    blockId: row.blockId,
    authorUserId: row.authorUserId ?? null,
    authorName: row.authorName,
    body: row.body,
    resolved: row.resolvedAt !== null,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolvedBy: row.resolvedBy ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listBlockComments(
  deps: Deps,
  orgId: string,
  formId: string,
  blockId?: string,
): Promise<BlockCommentRecord[]> {
  const form = await deps.db
    .select({ id: forms.id })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  const conditions = [eq(formBlockComments.orgId, orgId), eq(formBlockComments.formId, formId)];
  if (blockId && blockId.trim()) {
    conditions.push(eq(formBlockComments.blockId, blockId.trim()));
  }

  const rows = await deps.db
    .select()
    .from(formBlockComments)
    .where(and(...conditions))
    .orderBy(asc(formBlockComments.createdAt))
    .all();

  return rows.map(presentComment);
}

export async function createBlockComment(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  input: { blockId: string; body: string },
): Promise<BlockCommentRecord> {
  assertWritable(actor);
  const form = await deps.db
    .select({ id: forms.id })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  const blockId = input.blockId.trim().slice(0, 80);
  const body = input.body.trim().slice(0, 2000);
  if (!blockId) throw new HttpError(422, "validation_failed", "Block ID is required.");
  if (!body) throw new HttpError(422, "validation_failed", "Comment body is required.");

  const now = deps.now();
  const id = sortableId("fbc", now.getTime());

  await deps.db.insert(formBlockComments).values({
    id,
    orgId: actor.orgId,
    formId,
    blockId,
    authorUserId: actor.userId || null,
    authorName: (actor.name || actor.email || "Team member").slice(0, 120),
    body,
    resolvedAt: null,
    resolvedBy: null,
    createdAt: now,
  });

  await recordWrite(deps, actor, {
    entityType: "form",
    entityId: formId,
    op: "update",
    verb: "form.block_comment_added",
    data: { commentId: id, blockId },
  });

  const inserted = await deps.db
    .select()
    .from(formBlockComments)
    .where(and(eq(formBlockComments.id, id), eq(formBlockComments.orgId, actor.orgId)))
    .get();
  return presentComment(inserted!);
}

export async function updateBlockComment(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  commentId: string,
  patch: { resolved?: boolean; body?: string },
): Promise<BlockCommentRecord> {
  assertWritable(actor);
  const form = await deps.db
    .select({ id: forms.id, createdById: forms.createdById })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  const existing = await deps.db
    .select()
    .from(formBlockComments)
    .where(
      and(
        eq(formBlockComments.id, commentId),
        eq(formBlockComments.formId, formId),
        eq(formBlockComments.orgId, actor.orgId),
      ),
    )
    .get();
  if (!existing) throw notFound("Comment");

  const set: Partial<typeof formBlockComments.$inferInsert> = {};
  if (patch.body !== undefined) {
    if (existing.authorUserId && existing.authorUserId !== actor.userId && !canManageForm(actor, form.createdById)) {
      throw forbidden("Only the comment author or workspace admins can edit this comment.");
    }
    const clean = patch.body.trim().slice(0, 2000);
    if (!clean) throw new HttpError(422, "validation_failed", "Comment body cannot be empty.");
    set.body = clean;
  }
  if (patch.resolved !== undefined) {
    if (patch.resolved) {
      set.resolvedAt = deps.now();
      set.resolvedBy = actor.userId || actor.email || null;
    } else {
      set.resolvedAt = null;
      set.resolvedBy = null;
    }
  }

  if (Object.keys(set).length > 0) {
    await deps.db
      .update(formBlockComments)
      .set(set)
      .where(and(eq(formBlockComments.id, commentId), eq(formBlockComments.orgId, actor.orgId)));
  }

  const updated = await deps.db
    .select()
    .from(formBlockComments)
    .where(and(eq(formBlockComments.id, commentId), eq(formBlockComments.orgId, actor.orgId)))
    .get();
  return presentComment(updated!);
}

export async function deleteBlockComment(
  deps: Deps,
  actor: SuiteActor,
  formId: string,
  commentId: string,
): Promise<{ ok: true; id: string }> {
  assertWritable(actor);
  const form = await deps.db
    .select({ id: forms.id, createdById: forms.createdById })
    .from(forms)
    .where(and(eq(forms.id, formId), eq(forms.orgId, actor.orgId), isNull(forms.deletedAt)))
    .get();
  if (!form) throw notFound("Form");

  const existing = await deps.db
    .select()
    .from(formBlockComments)
    .where(
      and(
        eq(formBlockComments.id, commentId),
        eq(formBlockComments.formId, formId),
        eq(formBlockComments.orgId, actor.orgId),
      ),
    )
    .get();
  if (!existing) throw notFound("Comment");

  if (existing.authorUserId && existing.authorUserId !== actor.userId && !canManageForm(actor, form.createdById)) {
    throw forbidden("Only the comment author or workspace admins can delete this comment.");
  }

  await deps.db
    .delete(formBlockComments)
    .where(and(eq(formBlockComments.id, commentId), eq(formBlockComments.orgId, actor.orgId)));

  return { ok: true, id: commentId };
}

export async function inspectFormBlockDeleteImpact(
  deps: Deps,
  orgId: string,
  formId: string,
  blockId: string,
): Promise<
  BlockDeleteImpact & {
    integrationCount: number;
    webhookCount: number;
    totalImpacts: number;
    safeToDelete: boolean;
  }
> {
  const loaded = await getFormDefinitionV2(deps, orgId, formId, "draft");
  const base = analyzeBlockDeleteImpact(loaded.definition, blockId);
  const target = loaded.definition.blocks.find((b) => b.id === blockId);
  const refs = new Set<string>([blockId]);
  if (target?.ref) refs.add(target.ref);

  const integrations = await deps.db
    .select({ id: formIntegrations.id, provider: formIntegrations.provider, configJson: formIntegrations.configJson })
    .from(formIntegrations)
    .where(and(eq(formIntegrations.orgId, orgId), eq(formIntegrations.formId, formId)))
    .all();

  let integrationCount = 0;
  const details = [...base.details];
  for (const integ of integrations) {
    const raw = integ.configJson || "";
    for (const r of refs) {
      if (raw.includes(`"${r}"`) || raw.includes(`{{${r}}}`)) {
        integrationCount++;
        details.push(`Mapped in ${integ.provider} integration.`);
        break;
      }
    }
  }

  let webhookCount = 0;
  if (loaded.form.webhookUrl) {
    webhookCount = 1;
    details.push("Included in form webhook payload.");
  }

  const totalImpacts = base.logicCount + base.recallCount + base.actionCount + integrationCount;
  return {
    ...base,
    details,
    integrationCount,
    webhookCount,
    totalImpacts,
    safeToDelete: totalImpacts === 0,
  };
}

export async function inspectFormAccessibility(
  deps: Deps,
  orgId: string,
  formId: string,
): Promise<{
  score: number;
  issues: FormA11yIssue[];
  contrast: ReturnType<typeof checkThemeContrast>;
  suggestedPalette: {
    backgroundColor: string;
    cardColor: string;
    textColor: string;
    accentColor: string;
    accentTextColor: string;
  };
}> {
  const loaded = await getFormDefinitionV2(deps, orgId, formId, "draft");
  const auditRes = auditFormAccessibility(loaded.definition);
  const contrast = checkThemeContrast(loaded.definition.theme);

  const cardBg = loaded.definition.theme.cardColor || loaded.definition.theme.backgroundColor || "#ffffff";
  const accentBg = loaded.definition.theme.accentColor || "#2563eb";
  const suggestedText = contrast.textOnCard < 4.5
    ? suggestAccessibleTextColor(cardBg)
    : loaded.definition.theme.textColor;
  const suggestedAccentText = contrast.accentTextOnAccent < 4.5
    ? suggestAccessibleTextColor(accentBg)
    : loaded.definition.theme.accentTextColor;

  return {
    score: auditRes.score,
    issues: auditRes.issues,
    contrast,
    suggestedPalette: {
      backgroundColor: loaded.definition.theme.backgroundColor,
      cardColor: cardBg,
      textColor: suggestedText,
      accentColor: accentBg,
      accentTextColor: suggestedAccentText,
    },
  };
}
