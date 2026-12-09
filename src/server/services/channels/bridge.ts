/**
 * WA-2: Opt-in self-hosted WhatsApp Linked-Device Bridge + local test emulator.
 * Implements lease_epoch fencing (409 on stale bridges), HMAC-SHA256 webhook verification,
 * group chats with sender attribution, and human-only anti-ban send guards.
 */
import { and, eq } from "drizzle-orm";
import type { AuthContext, Deps } from "../../context";
import { msgChannels } from "../../db/schema";
import { decryptSecret, encryptSecret, hmacSha256Hex, newId, randomToken } from "../../lib/crypto";
import { forbidden, HttpError, notFound } from "../../lib/errors";
import { audit } from "../audit";
import { ingestBatches } from "./ingest";
import type { InboundMessage, WebhookBatch } from "./provider";
import { summarizeChannel, type AgentSender } from "./service";
import { verifySignature } from "./webhook";

export const MOCK_BRIDGE_SECRET = "local-test-whatsapp-bridge-secret"; // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret

const BRIDGE_WINDOW_MS = 60_000;
const BRIDGE_MAX_PER_MIN = 10;
const sendBuckets = new Map<string, number[]>();

export function resetBridgeRateLimiterForTests() {
  sendBuckets.clear();
}

const isAdmin = (a: AuthContext) => a.role === "owner" || a.role === "admin";

function validateBridgeUrl(rawUrl: string | undefined, deps: Deps): string | null {
  if (!rawUrl?.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new HttpError(422, "validation_failed", "Enter a valid bridge URL.");
  }
  const isHttps = parsed.protocol === "https:";
  const isLocal =
    deps.config.mode !== "production" &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  if (!isHttps && !isLocal) {
    throw new HttpError(422, "validation_failed", "Bridge URL must use https:// (or localhost in development).");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export async function connectLinkedBridge(
  deps: Deps,
  a: AuthContext,
  input: { name?: string; bridgeUrl?: string; mock?: boolean },
) {
  if (!isAdmin(a)) throw forbidden("Only owners and admins can connect a WhatsApp linked device.");
  const useMock = input.mock === true;
  if (useMock && !deps.config.channels.bridgeMock) {
    throw new HttpError(404, "not_found", "Mock linked-device bridge is disabled.");
  }
  const bridgeUrl = useMock ? "mock://whatsapp-bridge" : validateBridgeUrl(input.bridgeUrl, deps);
  if (!useMock && !bridgeUrl) {
    throw new HttpError(422, "validation_failed", "Provide your self-hosted bridge URL or enable mock mode.");
  }

  const secret = useMock ? MOCK_BRIDGE_SECRET : randomToken(24);
  const bridgeSecretEnc = await encryptSecret(deps.config.appSecret, secret);
  const tokenEnc = await encryptSecret(deps.config.appSecret, JSON.stringify({ token: `bridge_${secret}` }));
  const now = deps.now();
  const id = newId("chn");
  const externalId = `bridge_${randomToken(8)}`;
  const qrToken = `qr_${id}_e1_${randomToken(6)}`;
  const name = (input.name ?? (useMock ? "WhatsApp Linked Device (Mock)" : "WhatsApp Linked Device")).trim().slice(0, 80);

  await deps.db.insert(msgChannels).values({
    id,
    orgId: a.orgId,
    provider: "whatsapp",
    externalId,
    externalAccountId: null,
    name: name || "WhatsApp Linked Device",
    handle: useMock ? "+61 412 000 001" : null,
    tokenEnc,
    status: "active",
    bridgeMode: "linked_device",
    bridgeUrl,
    bridgeSecretEnc,
    leaseEpoch: 1,
    lastSyncAt: null,
    healthStatus: "qr_ready",
    connectedBy: a.userId,
    connectedAt: now,
    createdAt: now,
  });

  await audit(deps.db, {
    orgId: a.orgId,
    actorUserId: a.userId,
    actorEmail: a.email,
    action: "channels.bridge_connected",
    targetType: "channel",
    targetId: id,
    metadata: { bridgeMode: "linked_device", mock: useMock },
  }).catch(() => undefined);

  const row = await deps.db.select().from(msgChannels).where(eq(msgChannels.id, id)).get();
  return {
    channel: summarizeChannel(row!),
    leaseEpoch: 1,
    qrToken,
    bridgeSecret: secret,
  };
}

async function getBridgeChannel(deps: Deps, a: AuthContext, channelId: string) {
  const row = await deps.db
    .select()
    .from(msgChannels)
    .where(and(eq(msgChannels.id, channelId), eq(msgChannels.orgId, a.orgId), eq(msgChannels.bridgeMode, "linked_device")))
    .get();
  if (!row) throw notFound("Bridge channel");
  return row;
}

export async function getBridgeQr(deps: Deps, a: AuthContext, channelId: string) {
  const ch = await getBridgeChannel(deps, a, channelId);
  const token = `multies-bridge://pair?channel=${ch.id}&epoch=${ch.leaseEpoch}&ts=${deps.now().getTime()}`;
  return {
    channelId: ch.id,
    leaseEpoch: ch.leaseEpoch,
    healthStatus: ch.healthStatus,
    qrToken: ch.healthStatus === "connected" ? null : token,
    lastSyncAt: ch.lastSyncAt ? ch.lastSyncAt.toISOString() : null,
  };
}

export async function getBridgeStatus(deps: Deps, a: AuthContext, channelId: string) {
  const ch = await getBridgeChannel(deps, a, channelId);
  return { channel: summarizeChannel(ch), leaseEpoch: ch.leaseEpoch, healthStatus: ch.healthStatus };
}

export async function rotateBridgeLease(deps: Deps, a: AuthContext, channelId: string) {
  if (!isAdmin(a)) throw forbidden("Only owners and admins can rotate a bridge lease.");
  const ch = await getBridgeChannel(deps, a, channelId);
  const nextEpoch = ch.leaseEpoch + 1;
  await deps.db
    .update(msgChannels)
    .set({ leaseEpoch: nextEpoch, healthStatus: "qr_ready" })
    .where(and(eq(msgChannels.id, ch.id), eq(msgChannels.orgId, a.orgId)));
  return { channelId: ch.id, leaseEpoch: nextEpoch, healthStatus: "qr_ready" };
}

export async function mockPairBridge(deps: Deps, a: AuthContext, channelId: string, handle?: string) {
  if (!deps.config.channels.bridgeMock || deps.config.mode === "production") {
    throw new HttpError(404, "not_found", "Mock linked-device bridge is disabled.");
  }
  const ch = await getBridgeChannel(deps, a, channelId);
  const now = deps.now();
  await deps.db
    .update(msgChannels)
    .set({ healthStatus: "connected", handle: handle?.trim() || ch.handle || "+61 412 000 001", lastSyncAt: now })
    .where(eq(msgChannels.id, ch.id));
  const updated = await getBridgeChannel(deps, a, ch.id);
  return { channel: summarizeChannel(updated), paired: true };
}

export async function mockBridgeInbound(
  deps: Deps,
  a: AuthContext,
  input: {
    channelId: string;
    from: string;
    contactName?: string;
    text: string;
    direction?: "in" | "out";
    isGroup?: boolean;
    groupName?: string;
    participants?: Array<{ id: string; name?: string | null }>;
    senderExternalId?: string;
    senderName?: string;
  },
) {
  if (!deps.config.channels.bridgeMock || deps.config.mode === "production") {
    throw new HttpError(404, "not_found", "Mock linked-device bridge is disabled.");
  }
  const ch = await getBridgeChannel(deps, a, input.channelId);
  const dir = input.direction ?? "in";
  const body = JSON.stringify({
    channelId: ch.id,
    leaseEpoch: ch.leaseEpoch,
    healthStatus: "connected",
    messages: [{
      externalId: `wamid.MOCKBR.${randomToken(10)}`,
      from: input.from,
      contactName: input.contactName ?? null,
      text: input.text,
      direction: dir,
      isGroup: !!input.isGroup,
      groupName: input.groupName ?? null,
      participantCount: input.participants?.length ?? (input.isGroup ? 2 : null),
      participants: input.participants ?? null,
      senderExternalId: input.senderExternalId ?? (dir === "in" ? input.from : null),
      senderName: input.senderName ?? input.contactName ?? null,
      timestamp: deps.now().toISOString(),
    }],
  });
  const sig = `sha256=${await hmacSha256Hex(MOCK_BRIDGE_SECRET, body)}`;
  const r = await handleBridgeWebhookPost(deps, body, sig);
  if (r.status !== 200) throw new HttpError(r.status, "bridge_refused", "Mock bridge webhook was rejected.");
  if (r.work) await r.work;
  return { ok: true };
}

export async function handleBridgeWebhookPost(
  deps: Deps,
  raw: string,
  signatureHeader: string | undefined,
): Promise<{ status: 200 | 401 | 409 | 500; code?: string; work: Promise<unknown> | null }> {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { status: 200, work: null };
  }
  const channelId = typeof payload.channelId === "string" ? payload.channelId : "";
  if (!channelId) return { status: 401, code: "missing_channel", work: null };

  const ch = await deps.db
    .select()
    .from(msgChannels)
    .where(and(eq(msgChannels.id, channelId), eq(msgChannels.bridgeMode, "linked_device"), eq(msgChannels.status, "active")))
    .get();
  if (!ch) return { status: 401, code: "unknown_channel", work: null };

  const secrets: string[] = [];
  if (ch.bridgeSecretEnc) {
    try {
      secrets.push(await decryptSecret(deps.config.appSecret, ch.bridgeSecretEnc));
    } catch {
      /* ignore corrupt ciphertext */
    }
  }
  if (deps.config.channels.bridgeMock && deps.config.mode !== "production") {
    secrets.push(MOCK_BRIDGE_SECRET);
  }
  if (!secrets.length || !(await verifySignature(raw, signatureHeader, secrets))) {
    return { status: 401, code: "invalid_signature", work: null };
  }

  // Strict lease_epoch fencing prevents split-brain bridge workers from ingesting or mutating state.
  const incomingEpoch = typeof payload.leaseEpoch === "number" ? payload.leaseEpoch : -1;
  if (incomingEpoch < ch.leaseEpoch) {
    return { status: 409, code: "stale_lease_epoch", work: null };
  }

  const msgsRaw = Array.isArray(payload.messages) ? payload.messages : [];
  const messages: InboundMessage[] = [];
  for (const item of msgsRaw.slice(0, 200)) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const extId = typeof m.externalId === "string" ? m.externalId.slice(0, 256) : "";
    const from = typeof m.from === "string" ? m.from.slice(0, 128) : "";
    if (!extId || !from) continue;
    const dir = m.direction === "out" ? "out" : "in";
    const parsedDate = typeof m.timestamp === "string" ? new Date(m.timestamp) : deps.now();
    const validDate = Number.isNaN(parsedDate.getTime()) ? deps.now() : parsedDate;
    const participants = Array.isArray(m.participants)
      ? m.participants
          .filter((p): p is { id: string; name?: string | null } => !!p && typeof p === "object" && typeof (p as { id?: unknown }).id === "string")
          .slice(0, 100)
      : null;

    messages.push({
      externalId: extId,
      from,
      contactName: typeof m.contactName === "string" ? m.contactName.slice(0, 200) : null,
      date: validDate,
      kind: "text",
      text: typeof m.text === "string" ? m.text.slice(0, 8000) : "",
      media: null,
      direction: dir,
      origin: dir === "out" ? "bridge_out" : "bridge_in",
      isGroup: m.isGroup === true,
      groupName: typeof m.groupName === "string" ? m.groupName.slice(0, 200) : null,
      participantCount: typeof m.participantCount === "number" ? m.participantCount : participants?.length ?? null,
      participants,
      senderExternalId: typeof m.senderExternalId === "string" ? m.senderExternalId.slice(0, 128) : null,
      senderName: typeof m.senderName === "string" ? m.senderName.slice(0, 200) : null,
    });
  }

  const batch: WebhookBatch = {
    family: "whatsapp",
    endpointId: ch.externalId,
    messages,
    statuses: [],
  };

  try {
    const res = await ingestBatches(deps, messages.length ? [batch] : []);
    const health = typeof payload.healthStatus === "string" ? payload.healthStatus.slice(0, 32) : "connected";
    await deps.db
      .update(msgChannels)
      .set({ lastSyncAt: deps.now(), healthStatus: health })
      .where(eq(msgChannels.id, ch.id));
    const work = res.mediaJobs.length ? Promise.all(res.mediaJobs.map((j) => j())) : null;
    return { status: 200, work };
  } catch {
    return { status: 500, work: null };
  }
}

/**
 * Enforces human-only anti-ban protections on linked-device channels:
 * rejects automated/agent callers and enforces per-channel burst pacing.
 */
export function assertBridgeSendAllowed(channelId: string, opts: { agent?: AgentSender }, nowMs: number) {
  if (opts.agent) {
    throw new HttpError(
      403,
      "bridge_human_only",
      "Linked-device WhatsApp sends require a human team member. Automated and agent replies are blocked to protect the account.",
    );
  }
  const cutoff = nowMs - BRIDGE_WINDOW_MS;
  const recent = (sendBuckets.get(channelId) ?? []).filter((t) => t > cutoff);
  if (recent.length >= BRIDGE_MAX_PER_MIN) {
    sendBuckets.set(channelId, recent);
    throw new HttpError(
      429,
      "bridge_rate_limited",
      "Too many messages sent on this linked WhatsApp device. Wait a moment before sending again.",
    );
  }
  recent.push(nowMs);
  sendBuckets.set(channelId, recent);
}

export async function sendViaBridge(
  deps: Deps,
  ch: typeof msgChannels.$inferSelect,
  to: string,
  text: string,
): Promise<{ externalId: string }> {
  if (deps.config.channels.bridgeMock && ch.bridgeUrl === "mock://whatsapp-bridge") {
    return { externalId: `wamid.BRIDGE.${randomToken(12)}` };
  }
  if (!ch.bridgeUrl || !ch.bridgeSecretEnc) {
    throw new HttpError(409, "bridge_not_configured", "Linked-device bridge is missing its endpoint or secret.");
  }
  const secret = await decryptSecret(deps.config.appSecret, ch.bridgeSecretEnc);
  const body = JSON.stringify({ channelId: ch.id, leaseEpoch: ch.leaseEpoch, to, text });
  const sig = `sha256=${await hmacSha256Hex(secret, body)}`;
  const res = await deps.fetch(`${ch.bridgeUrl}/send`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-multies-bridge-signature": sig },
    body,
  });
  if (!res.ok) {
    throw new HttpError(502, "bridge_send_failed", "The linked WhatsApp bridge could not deliver this message.");
  }
  const json = (await res.json().catch(() => ({}))) as { externalId?: string };
  return { externalId: json.externalId || `wamid.BRIDGE.${randomToken(12)}` };
}
