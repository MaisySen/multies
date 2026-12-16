/**
 * C1: what a verified webhook delivery does to the database. Meta keeps no copy to fetch later, so messages and
 * statuses are stored before the route answers 200 (a failure answers 500 and Meta retries); only the file
 * downloads run after the answer, as `mediaJobs`.
 *
 * D1 cost per inbound message (measured in tests/channels-ingest.test.ts): one read to skip a duplicate (Meta
 * resends for up to 7 days), one upsert of the workspace's daily counter, one conversation upsert and one
 * message insert. Statuses (sent, delivered, read, failed) are one guarded UPDATE each, never a downgrade.
 * Files are fetched straight after the answer (Meta's links expire within minutes) and stored like mail attachments:
 * inline up to MEDIA_INLINE_MAX, the body store above it when one is configured, otherwise kept as a name only.
 * That is one more row write (the message's file columns) for a message with a file.
 */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { normalizePhoneE164 } from "@/shared/lead-contracts";
import { inIds } from "../../lib/sql-chunks";
import type { Deps } from "../../context";
import { contacts, crmSequenceEnrollments, crmSequences, msgChannels, msgConversations, msgMessages, usageCounters } from "../../db/schema";
import { newId, toB64 } from "../../lib/crypto";
import { featureOn } from "../console/flags";
import type { InboundMessage, StatusUpdate, WebhookBatch } from "./provider";
import { adapterFor, credentialsOf, type ChannelRow } from "./registry";

/** Files at or under this size stay on the message row (base64). Larger ones need the body store. */
export const MEDIA_INLINE_MAX = 512 * 1024;
export const INBOUND_METRIC = "chat_in";

export const utcDay = (d: Date) => d.toISOString().slice(0, 10);

const SNIPPET: Record<string, string> = { image: "Photo", video: "Video", audio: "Voice message", document: "File", sticker: "Sticker", location: "Location", contacts: "Contact", reaction: "Reaction", unsupported: "Message" };
export const snippetOf = (kind: string, text: string) => (text.trim() ? text.replace(/\s+/g, " ").trim().slice(0, 160) : (SNIPPET[kind] ?? "Message"));

const RANK: Record<string, number> = { pending: 0, sent: 1, delivered: 2, read: 3, failed: 4, received: 0 };

export interface IngestResult { stored: number; duplicates: number; statuses: number; unknownEndpoint: number; overCap: boolean; mediaJobs: Array<() => Promise<void>> }

export async function ingestBatches(deps: Deps, batches: WebhookBatch[]): Promise<IngestResult> {
  const res: IngestResult = { stored: 0, duplicates: 0, statuses: 0, unknownEndpoint: 0, overCap: false, mediaJobs: [] };
  if (!batches.length) return res;
  const endpointIds = [...new Set(batches.map((b) => b.endpointId))].slice(0, 50);
  const rows = await deps.db.select().from(msgChannels).where(and(inIds(msgChannels.externalId, endpointIds), eq(msgChannels.status, "active")));
  for (const b of batches) {
    const ch = rows.find((r) => r.externalId === b.endpointId && (r.provider === b.family || (b.family === "whatsapp" && r.provider === "mock")));
    if (!ch) { res.unknownEndpoint++; continue; }
    let synced = false;
    for (const m of b.messages) {
      if (m.origin === "smb_echo" || m.origin === "history" || m.origin === "bridge_in" || m.origin === "bridge_out") synced = true;
      const r = await ingestMessage(deps, ch, m);
      if (r === "duplicate") { res.duplicates++; continue; }
      res.stored++;
      if (r.over) res.overCap = true;
      if (r.job) res.mediaJobs.push(r.job);
    }
    for (const s of b.statuses) res.statuses += await applyStatus(deps, ch.id, s);
    if (b.stateSync?.length) {
      synced = true;
      for (const u of b.stateSync) {
        if (u.name) {
          await deps.db.update(msgConversations)
            .set({ contactName: u.name.slice(0, 200) })
            .where(and(eq(msgConversations.channelId, ch.id), eq(msgConversations.contactExternalId, u.waId)));
        }
      }
    }
    if (synced) {
      await deps.db.update(msgChannels)
        .set({ lastSyncAt: deps.now(), healthStatus: "ok" })
        .where(eq(msgChannels.id, ch.id));
    }
  }
  return res;
}

/** Counts one inbound message against the workspace's day; answers the new count (one upsert). */
async function countInbound(deps: Deps, orgId: string, now: Date): Promise<number> {
  const r = await deps.db.insert(usageCounters).values({ orgId, period: utcDay(now), metric: INBOUND_METRIC, count: 1 })
    .onConflictDoUpdate({ target: [usageCounters.orgId, usageCounters.period, usageCounters.metric], set: { count: sql`${usageCounters.count} + 1` } })
    .returning({ count: usageCounters.count }).get();
  return r?.count ?? 1;
}

async function ingestMessage(deps: Deps, ch: ChannelRow, m: InboundMessage): Promise<"duplicate" | { over: boolean; job: (() => Promise<void>) | null }> {
  // Read, not a write: Meta's retries and coexistence echoes we already stored cost nothing more.
  const dup = await deps.db.select({ id: msgMessages.id }).from(msgMessages).where(and(eq(msgMessages.channelId, ch.id), eq(msgMessages.externalId, m.externalId))).get();
  if (dup) return "duplicate";
  const now = deps.now();
  const dir = m.direction ?? "in";
  const origin = m.origin ?? (dir === "out" ? "outbound" : "inbound");
  const isHistory = origin === "history";
  const isLiveInbound = dir === "in" && !isHistory;
  const count = isLiveInbound ? await countInbound(deps, ch.orgId, now) : 0;
  const over = isLiveInbound && count > deps.config.channels.dailySoftCap;

  const date = m.date.getTime() > now.getTime() + 300_000 ? now : m.date;
  const snippet = snippetOf(m.kind, m.text);
  const rawName = (m.isGroup && m.groupName ? m.groupName : (m.contactName ?? "")).slice(0, 200);
  const participantsJson = m.participants?.length ? JSON.stringify(m.participants.slice(0, 200)) : null;
  const participantCount = m.participantCount ?? (m.participants?.length ?? null);
  const conv = await deps.db.insert(msgConversations).values({
    id: newId("cv"), orgId: ch.orgId, channelId: ch.id, contactExternalId: m.from, contactName: rawName || m.from,
    snippet, lastMessageAt: date, lastInboundAt: dir === "in" ? date : null, unreadCount: isLiveInbound ? 1 : 0, status: "open",
    isGroup: !!m.isGroup, participantCount, participantsJson, createdAt: now,
  }).onConflictDoUpdate({
    target: [msgConversations.channelId, msgConversations.contactExternalId],
    set: {
      snippet: sql`CASE WHEN ${msgConversations.lastMessageAt} <= ${date.getTime()} THEN ${snippet} ELSE ${msgConversations.snippet} END`,
      lastMessageAt: sql`MAX(${msgConversations.lastMessageAt}, ${date.getTime()})`,
      ...(dir === "in" ? { lastInboundAt: sql`MAX(COALESCE(${msgConversations.lastInboundAt}, 0), ${date.getTime()})` } : {}),
      ...(isLiveInbound ? { unreadCount: sql`${msgConversations.unreadCount} + 1` } : {}),
      // Only a live inbound customer message reopens a closed conversation (not echoes or history sync).
      ...(isLiveInbound ? { status: sql`CASE WHEN ${msgConversations.status} = 'done' THEN 'open' ELSE ${msgConversations.status} END` } : {}),
      ...(rawName ? { contactName: rawName } : {}),
      ...(m.isGroup !== undefined ? { isGroup: m.isGroup } : {}),
      ...(participantCount !== null ? { participantCount } : {}),
      ...(participantsJson ? { participantsJson } : {}),
    },
  }).returning({ id: msgConversations.id }).get();

  const id = newId("cm");
  const mediaName = m.media ? (m.media.filename || `${m.kind}${extFor(m.media.mimeType)}`).slice(0, 255) : null;
  const mediaType = m.media ? (m.media.mimeType ?? "application/octet-stream").slice(0, 128) : null;
  await deps.db.insert(msgMessages).values({
    id, orgId: ch.orgId, channelId: ch.id, conversationId: conv!.id, direction: dir, externalId: m.externalId,
    kind: m.kind, text: m.text, delivery: dir === "out" ? "sent" : "received", date, createdAt: now, mediaName, mediaType,
    origin, senderExternalId: m.senderExternalId ?? null, senderName: m.senderName ?? null,
  }).onConflictDoNothing();

  // Over the soft cap the text still lands (nothing is lost) but files are no longer copied.
  const ref = m.media;
  const mediaJob = ref && !over ? async () => {
    try {
      const file = await adapterFor(deps, ch.provider).fetchMedia(await credentialsOf(deps, ch), ref);
      if (!file) return;
      let b64: string | null = null;
      let key: string | null = null;
      if (file.bytes.byteLength <= MEDIA_INLINE_MAX) b64 = toB64(file.bytes);
      else if (deps.bodyStore) {
        key = `chat-media/${ch.orgId}/${newId("cm")}`;
        await deps.bodyStore.put(key, file.bytes, file.contentType);
      }
      await deps.db.update(msgMessages).set({ mediaType: file.contentType.slice(0, 128), mediaSize: file.bytes.byteLength, mediaB64: b64, mediaKey: key })
        .where(and(eq(msgMessages.id, id), eq(msgMessages.channelId, ch.id)));
    } catch (err) {
      deps.log?.warn?.("channels.media_fetch_failed", { channelId: ch.id, error: String((err as Error).message ?? err) });
    }
  } : null;

  // CRM Leads v2: zero sync D1 reads/writes during webhook ingest. featureOn() reads the in-memory memo only.
  // When enabled for live 1:1 inbound WhatsApp messages, enqueue async lead capture + stop active sequences post-200.
  const crmCapture =
    isLiveInbound &&
    !m.isGroup &&
    (ch.provider === "whatsapp" || ch.provider === "mock") &&
    featureOn(deps, "crmLeadsV2", ch.orgId);

  const crmJob = crmCapture ? async () => {
    try {
      const { enqueue } = await import("../jobs");
      await enqueue(
        deps,
        "crm.lead_ingest_async",
        {
          orgId: ch.orgId,
          conversationId: conv!.id,
          messageExternalId: m.externalId,
          contactExternalId: m.from,
          contactName: rawName || undefined,
          text: m.text || undefined,
          receivedAt: date.getTime(),
        },
        { orgId: ch.orgId },
      );
    } catch (err) {
      deps.log?.warn?.("channels.crm_lead_enqueue_failed", { channelId: ch.id, error: String((err as Error)?.message ?? err) });
    }

    try {
      const phoneE164 = normalizePhoneE164(m.from.startsWith("+") ? m.from : `+${m.from}`);
      const matchCond = phoneE164
        ? or(eq(contacts.whatsappId, m.from), eq(contacts.phoneE164, phoneE164))
        : eq(contacts.whatsappId, m.from);
      const existingContact = await deps.db
        .select({ id: contacts.id, canonicalContactId: contacts.canonicalContactId })
        .from(contacts)
        .where(and(eq(contacts.orgId, ch.orgId), isNull(contacts.deletedAt), matchCond))
        .get();
      if (existingContact) {
        const targetId =
          existingContact.canonicalContactId && !existingContact.canonicalContactId.startsWith("__")
            ? existingContact.canonicalContactId
            : existingContact.id;
        const activeStoppable = await deps.db
          .select({ id: crmSequenceEnrollments.id })
          .from(crmSequenceEnrollments)
          .innerJoin(crmSequences, eq(crmSequenceEnrollments.sequenceId, crmSequences.id))
          .where(
            and(
              eq(crmSequenceEnrollments.orgId, ch.orgId),
              eq(crmSequenceEnrollments.contactId, targetId),
              inIds(crmSequenceEnrollments.status, ["active", "paused"]),
              eq(crmSequences.stopOnReply, true),
            ),
          )
          .get();
        if (activeStoppable) {
          const { stopSequencesOnReply } = await import("../crm/sequences");
          await stopSequencesOnReply(deps, ch.orgId, targetId, "whatsapp");
        }
      }
    } catch (err) {
      deps.log?.warn?.("channels.crm_stop_on_reply_failed", { channelId: ch.id, error: String((err as Error)?.message ?? err) });
    }
  } : null;

  const job = mediaJob && crmJob
    ? async () => { await Promise.all([mediaJob(), crmJob()]); }
    : (mediaJob ?? crmJob);

  return { over, job };
}

async function applyStatus(deps: Deps, channelId: string, s: StatusUpdate): Promise<number> {
  const rank = RANK[s.delivery];
  const r = await deps.db.update(msgMessages).set({ delivery: s.delivery, error: s.error })
    .where(and(eq(msgMessages.channelId, channelId), eq(msgMessages.externalId, s.externalId), eq(msgMessages.direction, "out"),
      // Never downgrade (Meta can deliver "delivered" after "read"); a failure always lands.
      s.delivery === "failed" ? undefined : sql`(CASE ${msgMessages.delivery} WHEN 'pending' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 9 END) < ${rank}`))
    .run();
  return Number((r as { changes?: number; meta?: { changes?: number } }).changes ?? (r as { meta?: { changes?: number } }).meta?.changes ?? 0);
}

function extFor(mime?: string) {
  if (!mime) return "";
  const m: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "video/mp4": ".mp4", "audio/ogg": ".ogg", "audio/mpeg": ".mp3", "application/pdf": ".pdf" };
  return m[mime.split(";")[0].trim()] ?? "";
}
