import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Deps } from "../../context";
import {
  contacts,
  crmContentFolders,
  crmMessageTemplates,
  crmTrackedAssets,
  crmTrackedLinks,
  crmTrackedViews,
} from "../../db/schema";
import { hmacSha256Hex, newId, randomToken } from "../../lib/crypto";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { appendContactTimelineEvent } from "./timeline";

export const BOT_UA_RE =
  /(WhatsApp|facebookexternalhit|Facebot|Slackbot|LinkedInBot|Twitterbot|Discordbot|TelegramBot|Googlebot|bingbot|Applebot|curl\/|Wget\/|python-requests|HeadlessChrome|PhantomJS|Preview|LinkPreview|Barracuda|Mimecast|Proofpoint)/i;

const MAX_BEACON_DELTA_MS = 300_000;

export type MessageTemplateChannel = "whatsapp" | "email" | "sms" | "call";
export type TrackedAssetKind = "pdf" | "page" | "link";

/**
 * Returns true for HEAD probes or link-preview / crawler / email-scanner user agents
 * so preview fetches never trigger false "contact viewed your content" alerts.
 */
export function isPreviewBotUserAgent(
  ua: string | null | undefined,
  method = "GET",
): boolean {
  if (method.trim().toUpperCase() === "HEAD") {
    return true;
  }
  if (!ua || typeof ua !== "string") {
    return false;
  }
  return BOT_UA_RE.test(ua);
}

interface ContactPlaceholderValues {
  name: string;
  email: string;
  phone: string;
}

function interpolateString(text: string, values: ContactPlaceholderValues): string {
  return text
    .replace(/@clientName\b/gi, values.name)
    .replace(/\{\{\s*contact\.name\s*\}\}/gi, values.name)
    .replace(/\{\{\s*contact\.email\s*\}\}/gi, values.email)
    .replace(/\{\{\s*contact\.phone\s*\}\}/gi, values.phone);
}

function interpolateValue(value: unknown, values: ContactPlaceholderValues): unknown {
  if (typeof value === "string") {
    return interpolateString(value, values);
  }
  if (Array.isArray(value)) {
    return value.map((item) => interpolateValue(item, values));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = interpolateValue(v, values);
    }
    return out;
  }
  return value;
}

function parsePageBlocks(raw: string | null | undefined): Array<Record<string, unknown>> {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item),
    );
  } catch {
    return [];
  }
}

function parsePageDwellMap(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        out[key] = Math.round(value);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export async function createContentFolder(
  deps: Deps,
  input: {
    orgId: string;
    name: string;
    kind?: string;
  },
): Promise<{ id: string }> {
  const name = input.name.trim();
  if (!name) {
    throw badRequest("Folder name is required.");
  }

  const [existing] = await deps.db
    .select({ id: crmContentFolders.id })
    .from(crmContentFolders)
    .where(and(eq(crmContentFolders.orgId, input.orgId), eq(crmContentFolders.name, name)))
    .limit(1);

  if (existing) {
    throw conflict("A content folder with that name already exists.");
  }

  const id = newId("cfld");
  await deps.db.insert(crmContentFolders).values({
    id,
    orgId: input.orgId,
    name,
    kind: input.kind?.trim() || "all",
    createdAt: deps.now(),
  });

  return { id };
}

export async function listContentFolders(
  deps: Deps,
  orgId: string,
): Promise<Array<typeof crmContentFolders.$inferSelect>> {
  return deps.db
    .select()
    .from(crmContentFolders)
    .where(eq(crmContentFolders.orgId, orgId))
    .orderBy(asc(crmContentFolders.name));
}

export async function createMessageTemplate(
  deps: Deps,
  input: {
    orgId: string;
    folderId?: string | null;
    title: string;
    channel?: MessageTemplateChannel;
    subject?: string;
    body: string;
    createdBy?: string;
  },
): Promise<{ id: string }> {
  const title = input.title.trim();
  if (!title) {
    throw badRequest("Template title is required.");
  }

  const now = deps.now();
  const id = newId("tpl");

  await deps.db.insert(crmMessageTemplates).values({
    id,
    orgId: input.orgId,
    folderId: input.folderId ?? null,
    title,
    channel: input.channel ?? "whatsapp",
    subject: input.subject ?? "",
    body: input.body ?? "",
    useCount: 0,
    createdBy: input.createdBy ?? null,
    createdAt: now,
    updatedAt: now,
  });

  return { id };
}

export async function listMessageTemplates(
  deps: Deps,
  orgId: string,
  filter?:
    | MessageTemplateChannel
    | { channel?: MessageTemplateChannel; folderId?: string | null },
): Promise<Array<typeof crmMessageTemplates.$inferSelect>> {
  const channel = typeof filter === "string" ? filter : filter?.channel;
  const folderId = typeof filter === "object" && filter !== null ? filter.folderId : undefined;

  return deps.db
    .select()
    .from(crmMessageTemplates)
    .where(
      and(
        eq(crmMessageTemplates.orgId, orgId),
        channel ? eq(crmMessageTemplates.channel, channel) : undefined,
        folderId ? eq(crmMessageTemplates.folderId, folderId) : undefined,
      ),
    )
    .orderBy(desc(crmMessageTemplates.updatedAt));
}

export async function deleteMessageTemplate(
  deps: Deps,
  orgId: string,
  templateId: string,
): Promise<{ ok: true }> {
  const deleted = await deps.db
    .delete(crmMessageTemplates)
    .where(
      and(
        eq(crmMessageTemplates.orgId, orgId),
        eq(crmMessageTemplates.id, templateId),
      ),
    )
    .returning({ id: crmMessageTemplates.id });

  if (deleted.length === 0) {
    throw notFound("Message template");
  }

  return { ok: true };
}

export async function createTrackedAsset(
  deps: Deps,
  input: {
    orgId: string;
    folderId?: string | null;
    kind: TrackedAssetKind;
    title: string;
    description?: string;
    fileKey?: string | null;
    fileName?: string | null;
    mimeType?: string | null;
    pageCount?: number | null;
    pageBlocks?: Array<Record<string, unknown>> | null;
    externalUrl?: string | null;
    createdBy?: string;
  },
): Promise<{ id: string }> {
  const title = input.title.trim();
  if (!title) {
    throw badRequest("Asset title is required.");
  }

  const now = deps.now();
  const id = newId("ast");

  await deps.db.insert(crmTrackedAssets).values({
    id,
    orgId: input.orgId,
    folderId: input.folderId ?? null,
    kind: input.kind,
    title,
    description: input.description ?? "",
    fileKey: input.fileKey ?? null,
    fileName: input.fileName ?? null,
    mimeType: input.mimeType ?? null,
    pageCount:
      typeof input.pageCount === "number" && Number.isFinite(input.pageCount)
        ? Math.max(1, Math.floor(input.pageCount))
        : null,
    pageBlocksJson: input.pageBlocks ? JSON.stringify(input.pageBlocks) : null,
    externalUrl: input.externalUrl ?? null,
    createdBy: input.createdBy ?? null,
    createdAt: now,
    updatedAt: now,
  });

  return { id };
}

export async function listTrackedAssets(
  deps: Deps,
  orgId: string,
  kind?: TrackedAssetKind,
): Promise<Array<typeof crmTrackedAssets.$inferSelect>> {
  return deps.db
    .select()
    .from(crmTrackedAssets)
    .where(
      and(
        eq(crmTrackedAssets.orgId, orgId),
        kind ? eq(crmTrackedAssets.kind, kind) : undefined,
      ),
    )
    .orderBy(desc(crmTrackedAssets.createdAt));
}

export async function deleteTrackedAsset(
  deps: Deps,
  orgId: string,
  assetId: string,
): Promise<{ ok: true }> {
  const deleted = await deps.db
    .delete(crmTrackedAssets)
    .where(
      and(
        eq(crmTrackedAssets.orgId, orgId),
        eq(crmTrackedAssets.id, assetId),
      ),
    )
    .returning({ id: crmTrackedAssets.id });

  if (deleted.length === 0) {
    throw notFound("Tracked asset");
  }

  return { ok: true };
}

/**
 * Generates a per-recipient tracked link with a signed random token and public `/t/${token}` path.
 */
export async function createTrackedLink(
  deps: Deps,
  input: {
    orgId: string;
    assetId: string;
    contactId: string;
    createdBy?: string;
  },
): Promise<{ id: string; token: string; path: string }> {
  const [asset] = await deps.db
    .select({ id: crmTrackedAssets.id })
    .from(crmTrackedAssets)
    .where(
      and(
        eq(crmTrackedAssets.orgId, input.orgId),
        eq(crmTrackedAssets.id, input.assetId),
      ),
    )
    .limit(1);

  if (!asset) {
    throw notFound("Tracked asset");
  }

  const [contact] = await deps.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.orgId, input.orgId), eq(contacts.id, input.contactId)))
    .limit(1);

  if (!contact) {
    throw notFound("Contact");
  }

  const nonce = randomToken(18);
  const secret = deps.config?.appSecret || "tracked-content-link";
  const sig = (
    await hmacSha256Hex(secret, `${input.orgId}:${input.assetId}:${input.contactId}:${nonce}`)
  ).slice(0, 16);
  const token = `${nonce}.${sig}`;

  const id = newId("tlk");
  await deps.db.insert(crmTrackedLinks).values({
    id,
    orgId: input.orgId,
    assetId: input.assetId,
    contactId: input.contactId,
    token,
    createdBy: input.createdBy ?? null,
    viewCount: 0,
    totalDwellMs: 0,
    lastViewedAt: null,
    createdAt: deps.now(),
  });

  return {
    id,
    token,
    path: `/t/${token}`,
  };
}

/**
 * Resolves a public tracked link token, personalizes dynamic fields for the recipient contact,
 * and records view analytics only for real human views (ignoring preview bots and HEAD probes).
 */
export async function openTrackedLink(
  deps: Deps,
  input: {
    token: string;
    userAgent?: string;
    method?: string;
    sessionId?: string;
  },
): Promise<{
  linkId: string;
  assetId: string;
  contactId: string;
  sessionId: string;
  isBot: boolean;
  kind: TrackedAssetKind;
  title: string;
  description: string;
  fileKey: string | null;
  fileName: string | null;
  mimeType: string | null;
  pageCount: number | null;
  pageBlocks: Array<Record<string, unknown>>;
  externalUrl: string | null;
  contactName: string;
  viewCount: number;
}> {
  const [link] = await deps.db
    .select()
    .from(crmTrackedLinks)
    .where(eq(crmTrackedLinks.token, input.token))
    .limit(1);

  if (!link) {
    throw notFound("Tracked link");
  }

  const [asset] = await deps.db
    .select()
    .from(crmTrackedAssets)
    .where(
      and(
        eq(crmTrackedAssets.orgId, link.orgId),
        eq(crmTrackedAssets.id, link.assetId),
      ),
    )
    .limit(1);

  if (!asset) {
    throw notFound("Tracked asset");
  }

  const [contact] = await deps.db
    .select()
    .from(contacts)
    .where(and(eq(contacts.orgId, link.orgId), eq(contacts.id, link.contactId)))
    .limit(1);

  if (!contact) {
    throw notFound("Contact");
  }

  const placeholderValues: ContactPlaceholderValues = {
    name: (contact.name ?? "").trim(),
    email: (contact.email ?? "").trim(),
    phone: (contact.phone ?? contact.phoneE164 ?? "").trim(),
  };

  const renderedTitle = interpolateString(asset.title, placeholderValues);
  const renderedDescription = interpolateString(asset.description, placeholderValues);
  const rawBlocks = parsePageBlocks(asset.pageBlocksJson);
  const renderedBlocks = rawBlocks.map(
    (block) => interpolateValue(block, placeholderValues) as Record<string, unknown>,
  );

  const sessionId =
    input.sessionId && input.sessionId.trim().length > 0
      ? input.sessionId.trim()
      : newId("tvs");

  const isBot = isPreviewBotUserAgent(input.userAgent, input.method ?? "GET");

  if (isBot) {
    return {
      linkId: link.id,
      assetId: asset.id,
      contactId: contact.id,
      sessionId,
      isBot: true,
      kind: asset.kind,
      title: renderedTitle,
      description: renderedDescription,
      fileKey: asset.fileKey,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      pageCount: asset.pageCount,
      pageBlocks: renderedBlocks,
      externalUrl: asset.externalUrl,
      contactName: contact.name,
      viewCount: link.viewCount,
    };
  }

  const now = deps.now();

  await deps.db.insert(crmTrackedViews).values({
    id: newId("tview"),
    orgId: link.orgId,
    linkId: link.id,
    assetId: asset.id,
    contactId: contact.id,
    sessionId,
    userAgent: (input.userAgent ?? "").slice(0, 500),
    isBot: false,
    pageDwellJson: "{}",
    totalDwellMs: 0,
    startedAt: now,
    updatedAt: now,
  });

  await deps.db
    .update(crmTrackedLinks)
    .set({
      viewCount: sql`${crmTrackedLinks.viewCount} + 1`,
      lastViewedAt: now,
    })
    .where(eq(crmTrackedLinks.id, link.id));

  await deps.db
    .update(contacts)
    .set({
      lastViewedContentAt: now,
      updatedAt: now,
    })
    .where(and(eq(contacts.orgId, link.orgId), eq(contacts.id, contact.id)));

  await appendContactTimelineEvent(deps, {
    orgId: link.orgId,
    contactId: contact.id,
    kind: "lead.content_viewed",
    title: `Viewed ${asset.kind}: ${asset.title}`,
    summary: `${contact.name || contact.email || "Contact"} opened ${asset.title}.`,
    metadata: {
      linkId: link.id,
      assetId: asset.id,
      assetKind: asset.kind,
      assetTitle: asset.title,
      sessionId,
    },
    actorId: null,
    occurredAt: now,
  });

  return {
    linkId: link.id,
    assetId: asset.id,
    contactId: contact.id,
    sessionId,
    isBot: false,
    kind: asset.kind,
    title: renderedTitle,
    description: renderedDescription,
    fileKey: asset.fileKey,
    fileName: asset.fileName,
    mimeType: asset.mimeType,
    pageCount: asset.pageCount,
    pageBlocks: renderedBlocks,
    externalUrl: asset.externalUrl,
    contactName: contact.name,
    viewCount: link.viewCount + 1,
  };
}

/**
 * Records a per-page dwell beacon for a tracked asset view session.
 * Ignores bot UAs and non-positive deltas, clamping positive deltas to `0..300_000` ms.
 */
export async function recordPageDwellBeacon(
  deps: Deps,
  input: {
    token: string;
    sessionId: string;
    page: number;
    deltaMs: number;
    userAgent?: string;
  },
): Promise<{
  ok: true;
  ignored: boolean;
  totalDwellMs: number;
  pageDwellMs: Record<string, number>;
}> {
  if (isPreviewBotUserAgent(input.userAgent, "POST")) {
    return { ok: true, ignored: true, totalDwellMs: 0, pageDwellMs: {} };
  }

  if (typeof input.deltaMs !== "number" || !Number.isFinite(input.deltaMs) || input.deltaMs <= 0) {
    return { ok: true, ignored: true, totalDwellMs: 0, pageDwellMs: {} };
  }

  const clampedDeltaMs = Math.min(MAX_BEACON_DELTA_MS, Math.max(0, Math.round(input.deltaMs)));
  if (clampedDeltaMs <= 0) {
    return { ok: true, ignored: true, totalDwellMs: 0, pageDwellMs: {} };
  }

  const [link] = await deps.db
    .select()
    .from(crmTrackedLinks)
    .where(eq(crmTrackedLinks.token, input.token))
    .limit(1);

  if (!link) {
    throw notFound("Tracked link");
  }

  const pageNum = Number.isFinite(input.page) ? Math.max(1, Math.floor(input.page)) : 1;
  const pageKey = String(pageNum);
  const sessionId = input.sessionId.trim() || newId("tvs");
  const now = deps.now();

  const [existingView] = await deps.db
    .select()
    .from(crmTrackedViews)
    .where(
      and(
        eq(crmTrackedViews.linkId, link.id),
        eq(crmTrackedViews.sessionId, sessionId),
        eq(crmTrackedViews.isBot, false),
      ),
    )
    .limit(1);

  if (existingView) {
    const pageDwell = parsePageDwellMap(existingView.pageDwellJson);
    pageDwell[pageKey] = (pageDwell[pageKey] ?? 0) + clampedDeltaMs;
    const nextTotalDwellMs = existingView.totalDwellMs + clampedDeltaMs;

    await deps.db
      .update(crmTrackedViews)
      .set({
        pageDwellJson: JSON.stringify(pageDwell),
        totalDwellMs: nextTotalDwellMs,
        updatedAt: now,
      })
      .where(eq(crmTrackedViews.id, existingView.id));

    await deps.db
      .update(crmTrackedLinks)
      .set({
        totalDwellMs: sql`${crmTrackedLinks.totalDwellMs} + ${clampedDeltaMs}`,
        lastViewedAt: now,
      })
      .where(eq(crmTrackedLinks.id, link.id));

    return {
      ok: true,
      ignored: false,
      totalDwellMs: nextTotalDwellMs,
      pageDwellMs: pageDwell,
    };
  }

  const initialDwell: Record<string, number> = { [pageKey]: clampedDeltaMs };
  await deps.db.insert(crmTrackedViews).values({
    id: newId("tview"),
    orgId: link.orgId,
    linkId: link.id,
    assetId: link.assetId,
    contactId: link.contactId,
    sessionId,
    userAgent: (input.userAgent ?? "").slice(0, 500),
    isBot: false,
    pageDwellJson: JSON.stringify(initialDwell),
    totalDwellMs: clampedDeltaMs,
    startedAt: now,
    updatedAt: now,
  });

  await deps.db
    .update(crmTrackedLinks)
    .set({
      totalDwellMs: sql`${crmTrackedLinks.totalDwellMs} + ${clampedDeltaMs}`,
      lastViewedAt: now,
    })
    .where(eq(crmTrackedLinks.id, link.id));

  return {
    ok: true,
    ignored: false,
    totalDwellMs: clampedDeltaMs,
    pageDwellMs: initialDwell,
  };
}

/**
 * Returns all tracked links for a contact with view counts, total dwell time,
 * last viewed timestamp, and aggregated per-page dwell maps excluding `isBot = true` views.
 */
export async function getContactTrackedViewsSummary(
  deps: Deps,
  orgId: string,
  contactId: string,
): Promise<
  Array<{
    linkId: string;
    token: string;
    path: string;
    assetId: string;
    assetTitle: string;
    assetKind: TrackedAssetKind;
    pageCount: number | null;
    viewCount: number;
    totalDwellMs: number;
    lastViewedAt: string | null;
    pageDwellMs: Record<string, number>;
  }>
> {
  const linkRows = await deps.db
    .select({
      link: crmTrackedLinks,
      asset: crmTrackedAssets,
    })
    .from(crmTrackedLinks)
    .innerJoin(crmTrackedAssets, eq(crmTrackedLinks.assetId, crmTrackedAssets.id))
    .where(
      and(
        eq(crmTrackedLinks.orgId, orgId),
        eq(crmTrackedLinks.contactId, contactId),
      ),
    )
    .orderBy(desc(crmTrackedLinks.lastViewedAt), desc(crmTrackedLinks.createdAt));

  if (linkRows.length === 0) {
    return [];
  }

  const nonBotViews = await deps.db
    .select()
    .from(crmTrackedViews)
    .where(
      and(
        eq(crmTrackedViews.orgId, orgId),
        eq(crmTrackedViews.contactId, contactId),
        eq(crmTrackedViews.isBot, false),
      ),
    );

  const viewsByLink = new Map<string, Array<typeof crmTrackedViews.$inferSelect>>();
  for (const view of nonBotViews) {
    const list = viewsByLink.get(view.linkId) ?? [];
    list.push(view);
    viewsByLink.set(view.linkId, list);
  }

  return linkRows.map(({ link, asset }) => {
    const views = viewsByLink.get(link.id) ?? [];
    const pageDwellMs: Record<string, number> = {};
    let totalDwellFromViews = 0;

    for (const view of views) {
      totalDwellFromViews += view.totalDwellMs;
      const perPage = parsePageDwellMap(view.pageDwellJson);
      for (const [page, ms] of Object.entries(perPage)) {
        pageDwellMs[page] = (pageDwellMs[page] ?? 0) + ms;
      }
    }

    return {
      linkId: link.id,
      token: link.token,
      path: `/t/${link.token}`,
      assetId: asset.id,
      assetTitle: asset.title,
      assetKind: asset.kind,
      pageCount: asset.pageCount ?? null,
      viewCount: link.viewCount,
      totalDwellMs: views.length > 0 ? totalDwellFromViews : link.totalDwellMs,
      lastViewedAt: link.lastViewedAt ? link.lastViewedAt.toISOString() : null,
      pageDwellMs,
    };
  });
}
