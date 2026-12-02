import { and, count, desc, eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { AuthContext, Deps } from "../context";
import { appFeedback } from "../db/schema";
import { newId } from "../lib/crypto";
import { notFound, zodToHttp } from "../lib/errors";
import { containsAny, normalizeQuery } from "../lib/like-search";
import {
  FEEDBACK_KINDS,
  FEEDBACK_PLATFORMS,
  FEEDBACK_STATUSES,
  type FeedbackKind,
  type FeedbackPlatform,
  type FeedbackStatus,
} from "@/shared/feedback";

export const submitFeedbackSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS).default("feedback"),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  message: z.string().trim().min(3, "Tell us a little more (at least 3 characters).").max(2000, "Keep your note under 2,000 characters."),
  pagePath: z.string().trim().max(240).nullable().optional(),
  platform: z.enum(FEEDBACK_PLATFORMS).default("web"),
  appVersion: z.string().trim().max(64).nullable().optional(),
});

export const updateFeedbackSchema = z.object({
  status: z.enum(FEEDBACK_STATUSES),
  operatorNote: z.string().trim().max(1000, "Keep the note under 1,000 characters.").nullable().optional(),
});

export interface FeedbackRow {
  id: string;
  orgId: string;
  userId: string;
  userEmail: string;
  userName: string | null;
  kind: FeedbackKind;
  rating: number | null;
  message: string;
  pagePath: string | null;
  platform: FeedbackPlatform;
  appVersion: string | null;
  status: FeedbackStatus;
  operatorNote: string | null;
  reviewedBy: string | null;
  reviewedAt: number | null;
  createdAt: number;
}

export interface FeedbackListQuery {
  status?: string | null;
  kind?: string | null;
  q?: string | null;
  limit?: number;
  offset?: number;
}

export async function submitAppFeedback(deps: Deps, actor: AuthContext, raw: unknown): Promise<FeedbackRow> {
  const parsed = submitFeedbackSchema.safeParse(raw);
  if (!parsed.success) throw zodToHttp(parsed.error);
  const v = parsed.data;
  const createdAt = deps.now().getTime();
  const pagePath = v.pagePath ? v.pagePath.slice(0, 240) : null;
  const appVersion = v.appVersion ? v.appVersion.slice(0, 64) : null;
  const row: FeedbackRow = {
    id: newId("fb"),
    orgId: actor.orgId,
    userId: actor.userId,
    userEmail: actor.email,
    userName: actor.name ?? null,
    kind: v.kind,
    rating: v.rating ?? null,
    message: v.message,
    pagePath,
    platform: v.platform,
    appVersion,
    status: "new",
    operatorNote: null,
    reviewedBy: null,
    reviewedAt: null,
    createdAt,
  };
  await deps.db.insert(appFeedback).values(row);

  if (deps.config.supportEmail) {
    try {
      const subject = `[Multies Feedback · ${v.kind}] ${(actor.name || actor.email).slice(0, 60)}`;
      const text = [
        `Type: ${v.kind}${v.rating ? ` (${v.rating}/5)` : ""}`,
        `From: ${actor.name ? `${actor.name} <${actor.email}>` : actor.email}`,
        `Platform: ${v.platform}${appVersion ? ` (${appVersion})` : ""}`,
        pagePath ? `Page: ${pagePath}` : null,
        `Workspace: ${actor.orgId}`,
        "",
        v.message,
      ].filter((l) => l !== null).join("\n");
      const domain = deps.config.systemFrom.address.split("@")[1] ?? "localhost";
      await deps.outbound.send({
        from: deps.config.systemFrom,
        to: [deps.config.supportEmail],
        replyTo: actor.email,
        subject,
        text,
        messageId: `<${row.id}@${domain}>`,
      });
    } catch (err) {
      deps.log?.warn("feedback.email_notify_failed", { id: row.id, error: String(err) });
    }
  }

  return row;
}

export async function listAppFeedback(deps: Pick<Deps, "db">, query: FeedbackListQuery = {}) {
  const filters: SQL[] = [];
  if (query.status && query.status !== "all" && FEEDBACK_STATUSES.includes(query.status as FeedbackStatus)) {
    filters.push(eq(appFeedback.status, query.status as FeedbackStatus));
  }
  if (query.kind && query.kind !== "all" && FEEDBACK_KINDS.includes(query.kind as FeedbackKind)) {
    filters.push(eq(appFeedback.kind, query.kind as FeedbackKind));
  }
  const cleanQ = query.q ? normalizeQuery(query.q) : "";
  if (cleanQ) {
    filters.push(containsAny([
      appFeedback.message,
      appFeedback.userEmail,
      appFeedback.userName,
      appFeedback.pagePath,
    ], cleanQ));
  }
  const where = filters.length === 0 ? undefined : filters.length === 1 ? filters[0] : and(...filters);
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const offset = Math.max(query.offset ?? 0, 0);

  const [items, totalRow, grouped] = await Promise.all([
    deps.db.select().from(appFeedback).where(where).orderBy(desc(appFeedback.createdAt)).limit(limit).offset(offset).all(),
    deps.db.select({ n: count() }).from(appFeedback).where(where).get(),
    deps.db.select({ status: appFeedback.status, n: count() }).from(appFeedback).groupBy(appFeedback.status).all(),
  ]);

  const counts: Record<FeedbackStatus | "total", number> = {
    new: 0,
    reviewed: 0,
    planned: 0,
    done: 0,
    archived: 0,
    total: 0,
  };
  for (const g of grouped) {
    if (g.status in counts) counts[g.status as FeedbackStatus] = g.n;
    counts.total += g.n;
  }

  return {
    items: items as FeedbackRow[],
    total: totalRow?.n ?? items.length,
    counts,
  };
}

export async function updateAppFeedback(
  deps: Pick<Deps, "db" | "now">,
  actor: { userId: string },
  id: string,
  raw: unknown,
): Promise<{ before: FeedbackRow; after: FeedbackRow }> {
  const parsed = updateFeedbackSchema.safeParse(raw);
  if (!parsed.success) throw zodToHttp(parsed.error);
  const existing = await deps.db.select().from(appFeedback).where(eq(appFeedback.id, id)).get();
  if (!existing) throw notFound("Feedback note not found.");
  const v = parsed.data;
  const reviewedAt = deps.now().getTime();
  const nextNote = v.operatorNote !== undefined ? (v.operatorNote || null) : existing.operatorNote;
  await deps.db.update(appFeedback).set({
    status: v.status,
    operatorNote: nextNote,
    reviewedBy: actor.userId,
    reviewedAt,
  }).where(eq(appFeedback.id, id));
  const updated: FeedbackRow = {
    ...(existing as FeedbackRow),
    status: v.status,
    operatorNote: nextNote,
    reviewedBy: actor.userId,
    reviewedAt,
  };
  return { before: existing as FeedbackRow, after: updated };
}
