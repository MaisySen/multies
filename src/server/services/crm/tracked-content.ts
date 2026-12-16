import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { Deps } from "../../context";
import {
  contacts,
  crmContentFolders,
  crmMessageTemplates,
  crmTrackedAssets,
  crmTrackedLinks,
  crmTrackedViews,
  msgChannels,
  organizations,
  users,
} from "../../db/schema";
import { hmacSha256Hex, newId, randomToken } from "../../lib/crypto";
import { HttpError, badRequest, conflict, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import { blobsFor } from "../suite/drive-r101";
import { notify } from "../suite/notify";
import { appendContactTimelineEvent } from "./timeline";

export const BOT_UA_RE =
  /(WhatsApp|facebookexternalhit|Facebot|Slackbot|LinkedInBot|Twitterbot|Discordbot|TelegramBot|Googlebot|bingbot|Applebot|curl\/|Wget\/|python-requests|HeadlessChrome|PhantomJS|Preview|LinkPreview|Barracuda|Mimecast|Proofpoint)/i;

const MAX_BEACON_DELTA_MS = 300_000;
const MAX_ASSET_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

const ALLOWED_ASSET_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const MIME_TO_EXT: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
};

function sniffSafeAssetMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function sanitizeAssetFileName(raw: string | null | undefined, mimeType: string): string {
  const ext = MIME_TO_EXT[mimeType] ?? "";
  const base = (raw ?? "document")
    .replace(/[/\\]/g, "_")
    .replace(/[\r\n\t"<>|:*?]/g, "")
    .trim()
    .slice(0, 180);
  const clean = base || `asset${ext}`;
  if (ext && !clean.toLowerCase().endsWith(ext)) {
    return clean.includes(".") ? clean : `${clean}${ext}`;
  }
  return clean;
}

export interface TrackedRepCard {
  name: string;
  email: string | null;
  workspaceName: string;
  phone: string | null;
  avatarUrl: string | null;
}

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
  displayName: string;
  email: string;
  phone: string;
}

function interpolateString(text: string, values: ContactPlaceholderValues): string {
  const greeting = values.displayName || values.name || "there";
  return text
    .replace(/@clientName\b/gi, greeting)
    .replace(/\{\{\s*clientName\s*\}\}/gi, greeting)
    .replace(/\{\{\s*contact\.displayName\s*\}\}/gi, greeting)
    .replace(/\{\{\s*contact\.name\s*\}\}/gi, values.name)
    .replace(/\{\{\s*contact\.email\s*\}\}/gi, values.email)
    .replace(/\{\{\s*contact\.phone\s*\}\}/gi, values.phone);
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Extracts and validates an 11-character YouTube video ID from a raw ID or YouTube URL.
 */
export function extractYoutubeVideoId(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (YOUTUBE_ID_RE.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be") {
      const candidate = parsed.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
      return YOUTUBE_ID_RE.test(candidate) ? candidate : null;
    }
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
      const v = parsed.searchParams.get("v");
      if (v && YOUTUBE_ID_RE.test(v)) return v;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (
        parts.length >= 2 &&
        (parts[0] === "embed" || parts[0] === "shorts" || parts[0] === "live" || parts[0] === "v") &&
        YOUTUBE_ID_RE.test(parts[1]!)
      ) {
        return parts[1]!;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Sanitizes and normalizes Micro-Page blocks, including safe `youtube` and `map` embeds.
 */
export function sanitizePageBlocks(
  blocks: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return blocks.map((raw) => {
    const type = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";

    if (type === "youtube") {
      const candidate =
        (typeof raw.videoId === "string" && raw.videoId.trim()) ||
        (typeof raw.url === "string" && raw.url.trim()) ||
        (typeof raw.embedUrl === "string" && raw.embedUrl.trim()) ||
        "";
      const videoId = extractYoutubeVideoId(candidate);
      if (!videoId) {
        throw badRequest("YouTube block requires a valid YouTube video ID or URL.");
      }
      const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 200) : undefined;
      const caption = typeof raw.caption === "string" ? raw.caption.trim().slice(0, 500) : undefined;
      return {
        ...raw,
        type: "youtube",
        videoId,
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}`,
        watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
        ...(title !== undefined ? { title } : {}),
        ...(caption !== undefined ? { caption } : {}),
      };
    }

    if (type === "map") {
      const address = typeof raw.address === "string" ? raw.address.trim().slice(0, 400) : "";
      const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 200) : undefined;
      const latRaw = typeof raw.lat === "number" ? raw.lat : typeof raw.lat === "string" && raw.lat.trim() !== "" ? Number(raw.lat) : NaN;
      const lngRaw = typeof raw.lng === "number" ? raw.lng : typeof raw.lng === "string" && raw.lng.trim() !== "" ? Number(raw.lng) : NaN;
      const hasCoords =
        Number.isFinite(latRaw) &&
        Number.isFinite(lngRaw) &&
        latRaw >= -90 &&
        latRaw <= 90 &&
        lngRaw >= -180 &&
        lngRaw <= 180;

      if (!address && !hasCoords) {
        throw badRequest("Map block requires an address or valid latitude and longitude.");
      }

      const zoomRaw = typeof raw.zoom === "number" ? raw.zoom : Number(raw.zoom);
      const zoom = Number.isFinite(zoomRaw) ? Math.min(20, Math.max(1, Math.round(zoomRaw))) : 15;
      const provider = raw.provider === "osm" ? "osm" : "google";

      let embedUrl: string;
      let googleMapsUrl: string;
      let osmEmbedUrl: string | undefined;

      if (hasCoords) {
        const lat = Math.round(latRaw * 1_000_000) / 1_000_000;
        const lng = Math.round(lngRaw * 1_000_000) / 1_000_000;
        const delta = Math.max(0.002, 0.36 / Math.pow(2, Math.max(0, zoom - 10)));
        const minLng = Math.max(-180, lng - delta).toFixed(6);
        const minLat = Math.max(-90, lat - delta).toFixed(6);
        const maxLng = Math.min(180, lng + delta).toFixed(6);
        const maxLat = Math.min(90, lat + delta).toFixed(6);
        osmEmbedUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${minLng}%2C${minLat}%2C${maxLng}%2C${maxLat}&layer=mapnik&marker=${lat}%2C${lng}`;
        const coordQuery = `${lat},${lng}`;
        googleMapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(coordQuery)}&z=${zoom}`;
        embedUrl =
          provider === "osm"
            ? osmEmbedUrl
            : `https://maps.google.com/maps?q=${encodeURIComponent(coordQuery)}&z=${zoom}&output=embed`;

        return {
          ...raw,
          type: "map",
          provider,
          address: address || null,
          ...(label !== undefined ? { label } : {}),
          lat,
          lng,
          zoom,
          embedUrl,
          googleMapsUrl,
          osmEmbedUrl,
        };
      }

      googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
      embedUrl = `https://maps.google.com/maps?q=${encodeURIComponent(address)}&z=${zoom}&output=embed`;
      const osmSearchUrl = `https://www.openstreetmap.org/search?query=${encodeURIComponent(address)}`;

      return {
        ...raw,
        type: "map",
        provider,
        address,
        ...(label !== undefined ? { label } : {}),
        lat: null,
        lng: null,
        zoom,
        embedUrl,
        googleMapsUrl,
        osmSearchUrl,
      };
    }

    return raw;
  });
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

export async function updateContentFolder(
  deps: Deps,
  orgId: string,
  folderId: string,
  patch: { name?: string; kind?: string },
): Promise<typeof crmContentFolders.$inferSelect> {
  const [existing] = await deps.db
    .select()
    .from(crmContentFolders)
    .where(and(eq(crmContentFolders.orgId, orgId), eq(crmContentFolders.id, folderId)))
    .limit(1);

  if (!existing) {
    throw notFound("Content folder");
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!nextName) {
    throw badRequest("Folder name is required.");
  }

  if (nextName !== existing.name) {
    const [dup] = await deps.db
      .select({ id: crmContentFolders.id })
      .from(crmContentFolders)
      .where(and(eq(crmContentFolders.orgId, orgId), eq(crmContentFolders.name, nextName)))
      .limit(1);
    if (dup && dup.id !== folderId) {
      throw conflict("A content folder with that name already exists.");
    }
  }

  const nextKind = patch.kind !== undefined ? patch.kind.trim() || "all" : existing.kind;
  await deps.db
    .update(crmContentFolders)
    .set({ name: nextName, kind: nextKind })
    .where(and(eq(crmContentFolders.orgId, orgId), eq(crmContentFolders.id, folderId)));

  return { ...existing, name: nextName, kind: nextKind };
}

export async function deleteContentFolder(
  deps: Deps,
  orgId: string,
  folderId: string,
): Promise<{ ok: true }> {
  const [existing] = await deps.db
    .select({ id: crmContentFolders.id })
    .from(crmContentFolders)
    .where(and(eq(crmContentFolders.orgId, orgId), eq(crmContentFolders.id, folderId)))
    .limit(1);

  if (!existing) {
    throw notFound("Content folder");
  }

  // Detach items from the folder before deleting it.
  await Promise.all([
    deps.db
      .update(crmMessageTemplates)
      .set({ folderId: null })
      .where(and(eq(crmMessageTemplates.orgId, orgId), eq(crmMessageTemplates.folderId, folderId))),
    deps.db
      .update(crmTrackedAssets)
      .set({ folderId: null })
      .where(and(eq(crmTrackedAssets.orgId, orgId), eq(crmTrackedAssets.folderId, folderId))),
  ]);

  await deps.db
    .delete(crmContentFolders)
    .where(and(eq(crmContentFolders.orgId, orgId), eq(crmContentFolders.id, folderId)));

  return { ok: true };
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

export async function updateMessageTemplate(
  deps: Deps,
  orgId: string,
  templateId: string,
  patch: {
    folderId?: string | null;
    title?: string;
    channel?: MessageTemplateChannel;
    subject?: string;
    body?: string;
  },
): Promise<typeof crmMessageTemplates.$inferSelect> {
  const [existing] = await deps.db
    .select()
    .from(crmMessageTemplates)
    .where(and(eq(crmMessageTemplates.orgId, orgId), eq(crmMessageTemplates.id, templateId)))
    .limit(1);

  if (!existing) {
    throw notFound("Message template");
  }

  const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
  if (!nextTitle) {
    throw badRequest("Template title is required.");
  }

  const now = deps.now();
  const updates = {
    title: nextTitle,
    folderId: patch.folderId !== undefined ? patch.folderId : existing.folderId,
    channel: patch.channel ?? existing.channel,
    subject: patch.subject !== undefined ? patch.subject : existing.subject,
    body: patch.body !== undefined ? patch.body : existing.body,
    updatedAt: now,
  };

  await deps.db
    .update(crmMessageTemplates)
    .set(updates)
    .where(and(eq(crmMessageTemplates.orgId, orgId), eq(crmMessageTemplates.id, templateId)));

  return { ...existing, ...updates };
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
    subteamId?: string | null;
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

  const sanitizedBlocks = input.pageBlocks ? sanitizePageBlocks(input.pageBlocks) : null;
  const now = deps.now();
  const id = newId("ast");

  await deps.db.insert(crmTrackedAssets).values({
    id,
    orgId: input.orgId,
    folderId: input.folderId ?? null,
    subteamId: input.subteamId?.trim() || null,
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
    pageBlocksJson: sanitizedBlocks ? JSON.stringify(sanitizedBlocks) : null,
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
  filter?:
    | TrackedAssetKind
    | { kind?: TrackedAssetKind; subteamId?: string | null },
): Promise<Array<typeof crmTrackedAssets.$inferSelect>> {
  const kind = typeof filter === "string" ? filter : filter?.kind;
  const subteamId =
    typeof filter === "object" && filter !== null
      ? filter.subteamId?.trim() || undefined
      : undefined;

  return deps.db
    .select()
    .from(crmTrackedAssets)
    .where(
      and(
        eq(crmTrackedAssets.orgId, orgId),
        kind ? eq(crmTrackedAssets.kind, kind) : undefined,
        subteamId
          ? or(
              eq(crmTrackedAssets.subteamId, subteamId),
              isNull(crmTrackedAssets.subteamId),
            )
          : undefined,
      ),
    )
    .orderBy(desc(crmTrackedAssets.createdAt));
}

export async function updateTrackedAsset(
  deps: Deps,
  orgId: string,
  assetId: string,
  patch: {
    folderId?: string | null;
    subteamId?: string | null;
    title?: string;
    description?: string;
    fileKey?: string | null;
    fileName?: string | null;
    mimeType?: string | null;
    pageCount?: number | null;
    pageBlocks?: Array<Record<string, unknown>> | null;
    externalUrl?: string | null;
  },
): Promise<typeof crmTrackedAssets.$inferSelect> {
  const [existing] = await deps.db
    .select()
    .from(crmTrackedAssets)
    .where(and(eq(crmTrackedAssets.orgId, orgId), eq(crmTrackedAssets.id, assetId)))
    .limit(1);

  if (!existing) {
    throw notFound("Tracked asset");
  }

  const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
  if (!nextTitle) {
    throw badRequest("Asset title is required.");
  }

  const sanitizedBlocks =
    patch.pageBlocks !== undefined
      ? patch.pageBlocks
        ? sanitizePageBlocks(patch.pageBlocks)
        : null
      : undefined;

  const now = deps.now();
  const updates = {
    title: nextTitle,
    description: patch.description !== undefined ? patch.description : existing.description,
    folderId: patch.folderId !== undefined ? patch.folderId : existing.folderId,
    subteamId:
      patch.subteamId !== undefined
        ? patch.subteamId?.trim() || null
        : existing.subteamId,
    fileKey: patch.fileKey !== undefined ? patch.fileKey : existing.fileKey,
    fileName: patch.fileName !== undefined ? patch.fileName : existing.fileName,
    mimeType: patch.mimeType !== undefined ? patch.mimeType : existing.mimeType,
    pageCount:
      patch.pageCount !== undefined
        ? typeof patch.pageCount === "number" && Number.isFinite(patch.pageCount)
          ? Math.max(1, Math.floor(patch.pageCount))
          : null
        : existing.pageCount,
    pageBlocksJson:
      sanitizedBlocks !== undefined
        ? sanitizedBlocks
          ? JSON.stringify(sanitizedBlocks)
          : null
        : existing.pageBlocksJson,
    externalUrl: patch.externalUrl !== undefined ? patch.externalUrl : existing.externalUrl,
    updatedAt: now,
  };

  await deps.db
    .update(crmTrackedAssets)
    .set(updates)
    .where(and(eq(crmTrackedAssets.orgId, orgId), eq(crmTrackedAssets.id, assetId)));

  return { ...existing, ...updates };
}

export async function uploadTrackedAssetFile(
  deps: Deps,
  input: {
    orgId: string;
    fileName?: string | null;
    mimeType?: string | null;
    bytes: Uint8Array;
  },
): Promise<{
  fileKey: string;
  fileName: string;
  mimeType: string;
  size: number;
}> {
  if (!input.bytes.byteLength) {
    throw new HttpError(422, "file_empty", "Uploaded file is empty.");
  }
  if (input.bytes.byteLength > MAX_ASSET_UPLOAD_BYTES) {
    throw new HttpError(413, "file_too_large", "File exceeds the 15 MB maximum upload limit.");
  }

  const declaredMime = (input.mimeType ?? "").split(";")[0]?.trim().toLowerCase() || "";
  const sniffedMime = sniffSafeAssetMime(input.bytes);
  const resolvedMime =
    sniffedMime && ALLOWED_ASSET_MIME_TYPES.has(sniffedMime)
      ? sniffedMime
      : ALLOWED_ASSET_MIME_TYPES.has(declaredMime)
        ? declaredMime
        : null;

  if (!resolvedMime) {
    throw new HttpError(
      422,
      "unsupported_media_type",
      "Only PDF, PNG, JPEG, and WebP files are supported.",
    );
  }

  const fileName = sanitizeAssetFileName(input.fileName, resolvedMime);
  const storageKey = `crm-assets/${input.orgId}/${newId("cau")}`;
  const parts = await blobsFor(deps).put(storageKey, input.bytes, resolvedMime);
  const fileKey = `${storageKey}|${parts}|${input.bytes.byteLength}`;

  return {
    fileKey,
    fileName,
    mimeType: resolvedMime,
    size: input.bytes.byteLength,
  };
}

export async function openTrackedLinkFile(
  deps: Deps,
  token: string,
): Promise<{
  stream: ReadableStream<Uint8Array>;
  mimeType: string;
  fileName: string;
  size: number | null;
}> {
  const [link] = await deps.db
    .select()
    .from(crmTrackedLinks)
    .where(eq(crmTrackedLinks.token, token))
    .limit(1);

  if (!link) {
    throw notFound("Tracked link");
  }

  const [asset] = await deps.db
    .select()
    .from(crmTrackedAssets)
    .where(and(eq(crmTrackedAssets.orgId, link.orgId), eq(crmTrackedAssets.id, link.assetId)))
    .limit(1);

  if (!asset || !asset.fileKey) {
    throw notFound("File");
  }

  const [storageKey, partsRaw, sizeRaw] = asset.fileKey.split("|");
  if (!storageKey) {
    throw notFound("File");
  }

  const parts = Math.max(1, Number(partsRaw) || 1);
  const parsedSize = Number(sizeRaw);
  const size = Number.isFinite(parsedSize) && parsedSize > 0 ? Math.floor(parsedSize) : 0;
  const safeMime =
    asset.mimeType && ALLOWED_ASSET_MIME_TYPES.has(asset.mimeType.toLowerCase())
      ? asset.mimeType.toLowerCase()
      : "application/octet-stream";
  const fileName = sanitizeAssetFileName(asset.fileName || asset.title, safeMime);

  const blobs = blobsFor(deps);
  if (size > 0) {
    return {
      stream: blobs.read(storageKey, parts, size),
      mimeType: safeMime,
      fileName,
      size,
    };
  }

  const rawBytes = await blobs.readAll(storageKey, parts, 0);
  return {
    stream: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(rawBytes);
        controller.close();
      },
    }),
    mimeType: safeMime,
    fileName,
    size: rawBytes.byteLength,
  };
}

export async function getTrackedAssetAnalytics(
  deps: Deps,
  orgId: string,
  assetId: string,
): Promise<{
  assetId: string;
  title: string;
  kind: TrackedAssetKind;
  linkCount: number;
  totalViews: number;
  uniqueViewers: number;
  totalDwellMs: number;
  avgDwellMs: number;
  pageDwellMs: Record<string, number>;
  recentViewers: Array<{
    contactId: string;
    contactName: string;
    contactPhone: string | null;
    contactEmail: string | null;
    linkId: string;
    viewCount: number;
    totalDwellMs: number;
    lastViewedAt: string | null;
  }>;
}> {
  const [asset] = await deps.db
    .select()
    .from(crmTrackedAssets)
    .where(and(eq(crmTrackedAssets.orgId, orgId), eq(crmTrackedAssets.id, assetId)))
    .limit(1);

  if (!asset) {
    throw notFound("Tracked asset");
  }

  const [linkRows, viewRows] = await Promise.all([
    deps.db
      .select({
        link: crmTrackedLinks,
        contactName: contacts.name,
        contactPhone: contacts.phone,
        contactPhoneE164: contacts.phoneE164,
        contactEmail: contacts.email,
      })
      .from(crmTrackedLinks)
      .leftJoin(
        contacts,
        and(eq(crmTrackedLinks.contactId, contacts.id), eq(crmTrackedLinks.orgId, contacts.orgId)),
      )
      .where(and(eq(crmTrackedLinks.orgId, orgId), eq(crmTrackedLinks.assetId, assetId)))
      .orderBy(desc(crmTrackedLinks.lastViewedAt), desc(crmTrackedLinks.createdAt)),
    deps.db
      .select()
      .from(crmTrackedViews)
      .where(
        and(
          eq(crmTrackedViews.orgId, orgId),
          eq(crmTrackedViews.assetId, assetId),
          eq(crmTrackedViews.isBot, false),
        ),
      ),
  ]);

  let totalViews = 0;
  let linkDwellMs = 0;
  const uniqueContactIds = new Set<string>();
  for (const row of linkRows) {
    totalViews += row.link.viewCount;
    linkDwellMs += row.link.totalDwellMs;
    if (row.link.viewCount > 0) {
      uniqueContactIds.add(row.link.contactId);
    }
  }

  const pageDwellMs: Record<string, number> = {};
  let viewDwellMs = 0;
  for (const view of viewRows) {
    viewDwellMs += view.totalDwellMs;
    const perPage = parsePageDwellMap(view.pageDwellJson);
    for (const [page, ms] of Object.entries(perPage)) {
      pageDwellMs[page] = (pageDwellMs[page] ?? 0) + ms;
    }
  }

  const totalDwellMs = viewRows.length > 0 ? viewDwellMs : linkDwellMs;
  const effectiveViewCount = Math.max(totalViews, viewRows.length);
  const avgDwellMs =
    effectiveViewCount > 0 ? Math.round(totalDwellMs / effectiveViewCount) : 0;

  const recentViewers = linkRows
    .filter((row) => row.link.viewCount > 0 || row.link.lastViewedAt !== null)
    .slice(0, 25)
    .map((row) => ({
      contactId: row.link.contactId,
      contactName: row.contactName ?? "",
      contactPhone: row.contactPhoneE164 ?? row.contactPhone ?? null,
      contactEmail: row.contactEmail ?? null,
      linkId: row.link.id,
      viewCount: row.link.viewCount,
      totalDwellMs: row.link.totalDwellMs,
      lastViewedAt: row.link.lastViewedAt ? row.link.lastViewedAt.toISOString() : null,
    }));

  return {
    assetId: asset.id,
    title: asset.title,
    kind: asset.kind,
    linkCount: linkRows.length,
    totalViews,
    uniqueViewers: uniqueContactIds.size,
    totalDwellMs,
    avgDwellMs,
    pageDwellMs,
    recentViewers,
  };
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
  fileUrl: string | null;
  pageCount: number | null;
  pageBlocks: Array<Record<string, unknown>>;
  externalUrl: string | null;
  contactName: string;
  contactDisplayName: string | null;
  viewCount: number;
  repCard: TrackedRepCard;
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

  const repUserId = link.createdBy || contact.ownerUserId || asset.createdBy || null;
  const [repUserRow, orgRow, waChannelRow] = await Promise.all([
    repUserId
      ? deps.db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            image: users.image,
          })
          .from(users)
          .where(eq(users.id, repUserId))
          .limit(1)
          .then((r) => r[0] ?? null)
      : Promise.resolve(null),
    deps.db
      .select({
        id: organizations.id,
        name: organizations.name,
        logo: organizations.logo,
      })
      .from(organizations)
      .where(eq(organizations.id, link.orgId))
      .limit(1)
      .then((r) => r[0] ?? null),
    deps.db
      .select({ handle: msgChannels.handle })
      .from(msgChannels)
      .where(
        and(
          eq(msgChannels.orgId, link.orgId),
          eq(msgChannels.status, "active"),
          inIds(msgChannels.provider, ["whatsapp", "mock"]),
        ),
      )
      .orderBy(asc(msgChannels.createdAt))
      .limit(1)
      .then((r) => r[0] ?? null),
  ]);

  const repCard: TrackedRepCard = {
    name: repUserRow?.name?.trim() || orgRow?.name?.trim() || "Sales Representative",
    email: repUserRow?.email ?? null,
    workspaceName: orgRow?.name ?? "",
    phone: waChannelRow?.handle ?? null,
    avatarUrl: repUserRow?.image ?? orgRow?.logo ?? null,
  };

  const fileUrl = asset.fileKey
    ? `/api/public/t/${encodeURIComponent(input.token)}/file`
    : (asset.externalUrl ?? null);

  const placeholderValues: ContactPlaceholderValues = {
    name: (contact.name ?? "").trim(),
    displayName: (contact.displayName ?? "").trim(),
    email: (contact.email ?? "").trim(),
    phone: (contact.phone ?? contact.phoneE164 ?? "").trim(),
  };

  const renderedTitle = interpolateString(asset.title, placeholderValues);
  const renderedDescription = interpolateString(asset.description, placeholderValues);
  const rawBlocks = parsePageBlocks(asset.pageBlocksJson);
  const interpolatedBlocks = rawBlocks.map(
    (block) => interpolateValue(block, placeholderValues) as Record<string, unknown>,
  );
  const renderedBlocks = interpolatedBlocks.map((block) => {
    const type = typeof block.type === "string" ? block.type.trim().toLowerCase() : "";
    if (type === "youtube" || type === "map") {
      try {
        return sanitizePageBlocks([block])[0] ?? block;
      } catch {
        return block;
      }
    }
    return block;
  });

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
      fileUrl,
      pageCount: asset.pageCount,
      pageBlocks: renderedBlocks,
      externalUrl: asset.externalUrl,
      contactName: contact.name,
      contactDisplayName: contact.displayName ?? null,
      viewCount: link.viewCount,
      repCard,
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

  const alertRecipientId = contact.ownerUserId || link.createdBy;
  if (alertRecipientId) {
    try {
      const [recipientRow] = await deps.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, alertRecipientId))
        .limit(1);
      if (recipientRow) {
        const viewerLabel =
          contact.name?.trim() || contact.email || contact.phoneE164 || contact.phone || "A lead";
        await notify(deps, link.orgId, alertRecipientId, {
          type: "lead.content_viewed",
          entityType: "lead",
          entityId: contact.id,
          title: `${viewerLabel} is viewing ${asset.title}`,
          actorName: viewerLabel,
        });
      }
    } catch {
      // Non-blocking alert.
    }
  }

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
    fileUrl,
    pageCount: asset.pageCount,
    pageBlocks: renderedBlocks,
    externalUrl: asset.externalUrl,
    contactName: contact.name,
    contactDisplayName: contact.displayName ?? null,
    viewCount: link.viewCount + 1,
    repCard,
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
