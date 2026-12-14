/**
 * Shared server helpers for public forms across suite/forms, forms-plus, forms-td2 and forms-td7.
 */
import { and, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { forms } from "../../db/schema";
import { hmacSha256Hex } from "../../lib/crypto";
import { notFound } from "../../lib/errors";
import type { SuiteActor } from "../suite/common";

export type FormRow = typeof forms.$inferSelect;

/** Single canonical public lookup: matching slug, enabled, and not soft-deleted. */
export async function loadPublicFormBySlug(deps: Deps, slug: string): Promise<FormRow> {
  const f = await deps.db.select().from(forms)
    .where(and(eq(forms.slug, String(slug).toLowerCase()), eq(forms.enabled, true), isNull(forms.deletedAt)))
    .get();
  if (!f) throw notFound("Form");
  return f;
}

/** Single canonical salted per-sender IP hash for public form rate limits and upload binding. */
export async function hashFormSenderIp(deps: Deps, ip: string): Promise<string> {
  return (await hmacSha256Hex(deps.config.appSecret, `form:${ip}`)).slice(0, 32);
}

/** Workspace owners, admins, system actors, or the form's creator can manage a form. */
export function canManageForm(actor: SuiteActor, createdById: string | null | undefined): boolean {
  return actor.role === "owner" || actor.role === "admin" || !!actor.system || (!!createdById && createdById === actor.userId);
}
