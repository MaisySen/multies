import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEncryptedAuthStore } from "./crypto-store.mjs";

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_MIN = 10;
const HISTORY_MAX_CHATS = 30;
const HISTORY_PER_CHAT = 5;
const HISTORY_MAX_TOTAL = 120;
const WEBHOOK_CHUNK_SIZE = 40;

export function signHmac(secret, raw) {
  return `sha256=${crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex")}`;
}

export function verifyHmac(secret, raw, header) {
  if (!secret || typeof header !== "string" || !header.startsWith("sha256=")) return false;
  const expected = signHmac(secret, raw);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(header.trim(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function timingSafeEqualStr(expected, actual) {
  if (!expected || typeof actual !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function sanitizeDigits(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

export function formatPairingCode(raw) {
  const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean || String(raw || "").trim();
}

export function normalizeJid(jid) {
  if (!jid || typeof jid !== "string") return "";
  const at = jid.indexOf("@");
  if (at <= 0) return jid.trim();
  const local = jid.slice(0, at);
  const domain = jid.slice(at + 1).trim();
  if (domain === "s.whatsapp.net" || domain === "lid") {
    return `${local.split(":")[0]}@${domain}`;
  }
  return `${local}@${domain}`;
}

export function pickChatJid(key) {
  if (!key || typeof key !== "object") return "";
  const primary = normalizeJid(key.remoteJid);
  if (!primary) return "";
  if (primary === "status@broadcast" || primary.endsWith("@broadcast") || primary.endsWith("@newsletter")) {
    return "";
  }
  if (primary.endsWith("@lid") && typeof key.remoteJidAlt === "string") {
    const alt = normalizeJid(key.remoteJidAlt);
    if (alt.endsWith("@s.whatsapp.net")) return alt;
  }
  return primary;
}

function unwrapMessageNode(msg, depth = 0) {
  if (!msg || typeof msg !== "object" || depth > 6) return null;
  if (msg.ephemeralMessage?.message) return unwrapMessageNode(msg.ephemeralMessage.message, depth + 1);
  if (msg.viewOnceMessage?.message) return unwrapMessageNode(msg.viewOnceMessage.message, depth + 1);
  if (msg.viewOnceMessageV2?.message) return unwrapMessageNode(msg.viewOnceMessageV2.message, depth + 1);
  if (msg.viewOnceMessageV2Extension?.message) return unwrapMessageNode(msg.viewOnceMessageV2Extension.message, depth + 1);
  if (msg.documentWithCaptionMessage?.message) return unwrapMessageNode(msg.documentWithCaptionMessage.message, depth + 1);
  if (msg.associatedChildMessage?.message) return unwrapMessageNode(msg.associatedChildMessage.message, depth + 1);
  if (msg.editedMessage?.message) return unwrapMessageNode(msg.editedMessage.message, depth + 1);
  if (msg.protocolMessage?.editedMessage) return unwrapMessageNode(msg.protocolMessage.editedMessage, depth + 1);
  return msg;
}

/** Extracts clean kind and text from raw or wrapped Baileys message envelopes, skipping empty protocol frames. */
export function extractMessagePayload(rawMsg) {
  const m = unwrapMessageNode(rawMsg?.message ?? rawMsg);
  if (!m) return null;
  if (typeof m.conversation === "string" && m.conversation.trim()) {
    return { kind: "text", text: m.conversation };
  }
  if (typeof m.extendedTextMessage?.text === "string" && m.extendedTextMessage.text.trim()) {
    return { kind: "text", text: m.extendedTextMessage.text };
  }
  if (m.imageMessage) {
    return { kind: "image", text: m.imageMessage.caption?.trim() || "[Photo]" };
  }
  if (m.videoMessage) {
    return { kind: "video", text: m.videoMessage.caption?.trim() || "[Video]" };
  }
  if (m.documentMessage) {
    const label = m.documentMessage.caption?.trim() || (m.documentMessage.fileName ? `[File: ${m.documentMessage.fileName}]` : "[File]");
    return { kind: "document", text: label };
  }
  if (m.audioMessage) {
    return { kind: "audio", text: "[Voice message]" };
  }
  if (m.stickerMessage) {
    return { kind: "sticker", text: "[Sticker]" };
  }
  if (m.locationMessage || m.liveLocationMessage) {
    const loc = m.locationMessage || m.liveLocationMessage;
    return { kind: "location", text: loc.name?.trim() || loc.address?.trim() || "[Location]" };
  }
  if (m.contactMessage || m.contactsArrayMessage) {
    const name = m.contactMessage?.displayName?.trim();
    return { kind: "contacts", text: name ? `[Contact: ${name}]` : "[Contact]" };
  }
  const interactive =
    m.templateButtonReplyMessage?.selectedDisplayText ||
    m.buttonsResponseMessage?.selectedDisplayText ||
    m.listResponseMessage?.title;
  if (typeof interactive === "string" && interactive.trim()) {
    return { kind: "text", text: interactive.trim() };
  }
  return null;
}

export function extractTimestampMs(rawTs) {
  if (rawTs == null) return Date.now();
  const n = typeof rawTs === "object" && typeof rawTs.toNumber === "function" ? rawTs.toNumber() : Number(rawTs);
  if (!Number.isFinite(n) || n <= 0) return Date.now();
  return n > 1e12 ? n : n * 1000;
}

function safeChannelDir(authRoot, channelId) {
  const slug = String(channelId).replace(/[^A-Za-z0-9_.-]/g, "_");
  return path.join(authRoot, slug);
}

function extractPhoneHandle(jid) {
  if (!jid || typeof jid !== "string") return null;
  const local = jid.split("@")[0]?.split(":")[0]?.replace(/\D/g, "");
  return local ? `+${local}` : null;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString("utf8");
  return { raw, parsed: raw ? JSON.parse(raw) : {} };
}

export function createBridgeServer(opts = {}) {
  const env = opts.env ?? process.env;
  const singleChannelId = env.MULTIES_CHANNEL_ID || "";
  const singleBridgeSecret = env.MULTIES_BRIDGE_SECRET || "";
  const singleWebhookUrl = env.MULTIES_WEBHOOK_URL || "";
  const adminSecret = env.BRIDGE_ADMIN_SECRET || "";
  const authRoot = env.BRIDGE_AUTH_DIR || "./data/auth";
  const masterKey = env.BRIDGE_MASTER_KEY || adminSecret || singleBridgeSecret || "multies-local-dev-master-key-00";
  const skipBaileys = env.SKIP_BAILEYS === "1" || opts.skipBaileys === true;
  const multiTenant = !singleChannelId && !!adminSecret;

  const registryStore = createEncryptedAuthStore(path.join(authRoot, "_registry"), masterKey);
  const sessions = new Map();

  function persistRegistry() {
    if (!multiTenant) return;
    const rows = [...sessions.values()].map((s) => ({
      channelId: s.channelId,
      bridgeSecret: s.bridgeSecret,
      webhookUrl: s.webhookUrl,
      leaseEpoch: s.leaseEpoch,
      handle: s.handle,
    }));
    registryStore.set("sessions", rows);
  }

  async function forwardEvent(session, payload) {
    if (!session.webhookUrl || !session.channelId || !session.bridgeSecret) return { ok: false, status: 0 };
    const body = JSON.stringify({ channelId: session.channelId, leaseEpoch: session.leaseEpoch, ...payload });
    try {
      const res = await fetch(session.webhookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-multies-bridge-signature": signHmac(session.bridgeSecret, body),
        },
        body,
      });
      if (res.status === 409) {
        session.state = "stale_lease_paused";
        console.error(`[bridge] lease_epoch rejected by server (409) for ${session.channelId}`);
      } else if (!res.ok) {
        const errText = await res.text().catch(() => "");
        console.error(`[bridge] webhook failed for ${session.channelId}: HTTP ${res.status} ${errText.slice(0, 200)}`);
      }
      return { ok: res.ok, status: res.status };
    } catch (err) {
      console.error(`[bridge] webhook request error for ${session.channelId}:`, err?.message || err);
      return { ok: false, status: 0 };
    }
  }

  function createSilentLogger() {
    const noop = () => {};
    const logger = {
      level: "silent",
      trace: noop,
      debug: noop,
      info: noop,
      warn: noop,
      error: noop,
      fatal: noop,
      child: () => logger,
    };
    return logger;
  }

  function resetReadyPromise(session) {
    session.readyPromise = new Promise((resolve) => {
      session._resolveReady = () => {
        if (!session._readyDone) {
          session._readyDone = true;
          resolve(true);
        }
      };
    });
    session._readyDone = false;
  }

  async function waitForReady(session, maxMs = 4500) {
    if (skipBaileys || session.latestQr || session.state === "connected") return;
    if (!session.readyPromise) return;
    await Promise.race([
      session.readyPromise,
      new Promise((resolve) => setTimeout(resolve, maxMs)),
    ]);
  }

  function recordContactName(session, jid, name) {
    const cleanJid = normalizeJid(jid);
    const cleanName = typeof name === "string" ? name.trim() : "";
    if (!cleanJid || !cleanName || cleanName === cleanJid) return;
    if (session.contactCache.size > 2000) session.contactCache.clear();
    session.contactCache.set(cleanJid, cleanName);
  }

  async function resolveGroupMeta(session, sock, groupJid) {
    const cached = session.groupCache.get(groupJid);
    if (cached) return cached;
    if (!sock || typeof sock.groupMetadata !== "function") return null;
    try {
      const meta = await Promise.race([
        sock.groupMetadata(groupJid),
        new Promise((resolve) => setTimeout(() => resolve(null), 2500)),
      ]);
      if (!meta) return null;
      const participants = Array.isArray(meta.participants)
        ? meta.participants.slice(0, 100).map((p) => {
            const pid = normalizeJid(p.id);
            return { id: pid, name: session.contactCache.get(pid) ?? null };
          })
        : null;
      const info = { subject: meta.subject || null, participants };
      if (session.groupCache.size > 500) session.groupCache.clear();
      session.groupCache.set(groupJid, info);
      return info;
    } catch {
      return null;
    }
  }

  async function mapBaileysMessage(session, sock, m, originOverride) {
    const jid = pickChatJid(m.key);
    if (!jid) return null;
    const extracted = extractMessagePayload(m);
    if (!extracted) return null;
    const isGroup = jid.endsWith("@g.us");
    if (!isGroup && m.pushName && !m.key?.fromMe) {
      recordContactName(session, jid, m.pushName);
    }
    const senderRaw = m.key?.participantAlt || m.key?.participant || (m.key?.fromMe ? session.handle || "self" : jid);
    const senderJid = normalizeJid(senderRaw);
    if (m.pushName && senderJid && !m.key?.fromMe) {
      recordContactName(session, senderJid, m.pushName);
    }
    const groupMeta = isGroup ? await resolveGroupMeta(session, sock, jid) : null;
    const isLid = jid.endsWith("@lid");
    const contactName = isGroup
      ? null
      : session.contactCache.get(jid) || m.pushName || (isLid ? null : extractPhoneHandle(jid)) || null;
    const senderName = m.pushName || session.contactCache.get(senderJid) || null;
    const dir = m.key?.fromMe ? "out" : "in";
    return {
      externalId: m.key?.id || crypto.randomUUID(),
      from: jid,
      contactName,
      groupName: isGroup ? groupMeta?.subject || session.contactCache.get(jid) || null : null,
      participants: isGroup ? groupMeta?.participants || null : null,
      participantCount: isGroup && groupMeta?.participants ? groupMeta.participants.length : null,
      isGroup,
      direction: dir,
      origin: originOverride || (dir === "out" ? "bridge_out" : "bridge_in"),
      kind: extracted.kind,
      senderExternalId: senderJid,
      senderName,
      text: extracted.text,
      timestamp: new Date(extractTimestampMs(m.messageTimestamp)).toISOString(),
    };
  }

  async function bootSessionSocket(session) {
    if (skipBaileys) {
      session.state = session.state === "connected" ? "connected" : "standby";
      return;
    }
    if (session.sock || session.booting || session.closed) return;
    session.booting = true;
    try {
      resetReadyPromise(session);
      const sessionDir = safeChannelDir(authRoot, session.channelId);
      const encStore = createEncryptedAuthStore(sessionDir, masterKey);
      const baileys = await import("@whiskeysockets/baileys");
      const makeSocket = baileys.makeWASocket ?? baileys.default;
      const {
        DisconnectReason,
        useMultiFileAuthState: loadMultiFileAuthState,
        Browsers,
        fetchLatestWaWebVersion,
        fetchLatestBaileysVersion,
      } = baileys;
      const { state, saveCreds } = await loadMultiFileAuthState(sessionDir);
      let version;
      if (typeof fetchLatestWaWebVersion === "function") {
        const latest = await fetchLatestWaWebVersion({}).catch(() => ({ version: undefined }));
        version = latest?.version;
      } else if (typeof fetchLatestBaileysVersion === "function") {
        const latest = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
        version = latest?.version;
      }

      const sock = makeSocket({
        auth: state,
        logger: createSilentLogger(),
        browser: Browsers?.macOS?.("Chrome") ?? ["Multies", "Chrome", "130.0.0"],
        syncFullHistory: false,
        markOnlineOnConnect: false,
        ...(version ? { version } : {}),
      });
      session.sock = sock;

      sock.ev.on("creds.update", () => {
        session.credsSaving = Promise.resolve()
          .then(() => saveCreds())
          .then(() => {
            encStore.set("epoch", { leaseEpoch: session.leaseEpoch, updatedAt: Date.now() });
          })
          .catch((err) => {
            console.error(`[bridge] creds save error for ${session.channelId}:`, err?.message || err);
          });
      });

      sock.ev.on("contacts.upsert", (contacts) => {
        for (const c of contacts || []) {
          recordContactName(session, c.id, c.name || c.notify || c.verifiedName);
        }
      });

      sock.ev.on("contacts.update", (updates) => {
        for (const c of updates || []) {
          recordContactName(session, c.id, c.name || c.notify || c.verifiedName);
        }
      });

      sock.ev.on("connection.update", async (u) => {
        if (session.sock !== sock) return;
        if (u.qr) {
          session.latestQr = u.qr;
          session.state = "qr_ready";
          console.log(`[bridge] ${session.channelId} qr_ready`);
          session._resolveReady?.();
        }
        if (u.connection === "open") {
          session.latestQr = null;
          session.pairingCode = null;
          session.state = "connected";
          const handle = extractPhoneHandle(sock.user?.id);
          if (handle) session.handle = handle;
          persistRegistry();
          session._resolveReady?.();
          console.log(`[bridge] ${session.channelId} connected (${session.handle || "unknown"})`);
          void forwardEvent(session, {
            healthStatus: "connected",
            ...(session.handle ? { handle: session.handle } : {}),
            messages: [],
          });
        } else if (u.connection === "close") {
          session.sock = null;
          const code = u.lastDisconnect?.error?.output?.statusCode;
          const loggedOut = code === DisconnectReason?.loggedOut;
          const restartRequired = code === DisconnectReason?.restartRequired;
          session.state = loggedOut ? "logged_out" : "reconnecting";
          session._resolveReady?.();
          console.log(`[bridge] ${session.channelId} closed code=${code ?? "unknown"} restart=${restartRequired} loggedOut=${loggedOut}`);
          if (loggedOut) {
            const dir = safeChannelDir(authRoot, session.channelId);
            if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
            void forwardEvent(session, { healthStatus: "logged_out", messages: [] });
          } else if (!session.closed) {
            try {
              await session.credsSaving;
            } catch {
              /* ignore */
            }
            const delayMs = restartRequired ? 100 : 2500;
            setTimeout(() => void bootSessionSocket(session), delayMs);
          }
        }
      });

      sock.ev.on("messaging-history.set", async (ev) => {
        for (const c of ev.contacts || []) {
          recordContactName(session, c.id, c.name || c.notify || c.verifiedName);
        }
        for (const ch of ev.chats || []) {
          recordContactName(session, ch.id, ch.name || ch.subject);
        }
        const byChat = new Map();
        for (const m of ev.messages || []) {
          const jid = pickChatJid(m.key);
          if (!jid) continue;
          if (!extractMessagePayload(m)) continue;
          const ts = extractTimestampMs(m.messageTimestamp);
          const list = byChat.get(jid) || [];
          list.push({ m, ts });
          byChat.set(jid, list);
        }
        const chatsSorted = [...byChat.entries()]
          .map(([jid, entries]) => {
            entries.sort((a, b) => a.ts - b.ts);
            const tail = entries.slice(-HISTORY_PER_CHAT);
            return { jid, latestTs: tail[tail.length - 1]?.ts ?? 0, entries: tail };
          })
          .sort((a, b) => b.latestTs - a.latestTs)
          .slice(0, HISTORY_MAX_CHATS);

        const mapped = [];
        for (const chat of chatsSorted) {
          for (const entry of chat.entries) {
            if (mapped.length >= HISTORY_MAX_TOTAL) break;
            const out = await mapBaileysMessage(session, sock, entry.m, "history");
            if (out) mapped.push(out);
          }
          if (mapped.length >= HISTORY_MAX_TOTAL) break;
        }
        if (!mapped.length) return;
        console.log(`[bridge] ${session.channelId} history sync batch=${mapped.length}`);
        for (let i = 0; i < mapped.length; i += WEBHOOK_CHUNK_SIZE) {
          await forwardEvent(session, {
            healthStatus: "connected",
            ...(session.handle ? { handle: session.handle } : {}),
            messages: mapped.slice(i, i + WEBHOOK_CHUNK_SIZE),
          });
        }
      });

      sock.ev.on("messages.upsert", async (ev) => {
        const origin = ev.type === "append" ? "history" : undefined;
        const mapped = [];
        for (const m of ev.messages ?? []) {
          const out = await mapBaileysMessage(session, sock, m, origin);
          if (out) mapped.push(out);
        }
        if (mapped.length) {
          console.log(`[bridge] ${session.channelId} upsert type=${ev.type} count=${mapped.length}`);
          void forwardEvent(session, {
            healthStatus: "connected",
            ...(session.handle ? { handle: session.handle } : {}),
            messages: mapped,
          });
        }
      });
    } finally {
      session.booting = false;
    }
  }

  function ensureSession(rec) {
    let s = sessions.get(rec.channelId);
    if (!s) {
      s = {
        channelId: rec.channelId,
        bridgeSecret: rec.bridgeSecret,
        webhookUrl: rec.webhookUrl || "",
        leaseEpoch: Number(rec.leaseEpoch || 1),
        handle: rec.handle || null,
        latestQr: null,
        pairingCode: null,
        state: skipBaileys ? "standby" : "starting",
        sock: null,
        booting: false,
        credsSaving: Promise.resolve(),
        sendTimestamps: [],
        contactCache: new Map(),
        groupCache: new Map(),
        closed: false,
      };
      sessions.set(rec.channelId, s);
    } else {
      if (rec.bridgeSecret) s.bridgeSecret = rec.bridgeSecret;
      if (rec.webhookUrl) s.webhookUrl = rec.webhookUrl;
      if (typeof rec.leaseEpoch === "number" && rec.leaseEpoch > s.leaseEpoch) s.leaseEpoch = rec.leaseEpoch;
      s.closed = false;
    }
    return s;
  }

  async function requestCodeForSession(session, rawPhone) {
    const digits = sanitizeDigits(rawPhone);
    if (!digits) return { error: "invalid_phone", status: 422 };
    if (skipBaileys) {
      session.pairingCode = "PAIR-8842";
      session.state = "qr_ready";
      return { pairingCode: session.pairingCode, state: session.state };
    }
    if (!session.sock) {
      await bootSessionSocket(session);
    }
    await waitForReady(session, 4500);
    if (!session.sock || typeof session.sock.requestPairingCode !== "function") {
      return { error: "pairing_unavailable", status: 503 };
    }
    const rawCode = await session.sock.requestPairingCode(digits);
    session.pairingCode = formatPairingCode(rawCode);
    session.state = "qr_ready";
    return { pairingCode: session.pairingCode, state: session.state };
  }

  async function closeAndDeleteSession(channelId) {
    const s = sessions.get(channelId);
    if (s) {
      s.closed = true;
      try {
        await s.sock?.logout?.();
      } catch {
        /* ignore */
      }
      try {
        s.sock?.end?.(undefined);
      } catch {
        /* ignore */
      }
      sessions.delete(channelId);
      persistRegistry();
    }
    const dir = safeChannelDir(authRoot, channelId);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }

  function verifyAdminAuth(req, raw) {
    if (!adminSecret) return false;
    const sigHeader = req.headers["x-multies-bridge-admin"];
    if (typeof sigHeader === "string" && verifyHmac(adminSecret, raw, sigHeader)) return true;
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      return timingSafeEqualStr(adminSecret, authHeader.slice(7).trim());
    }
    return false;
  }

  function verifySessionReadAuth(req, session, methodPath) {
    if (verifyAdminAuth(req, methodPath)) return true;
    const sig = req.headers["x-multies-bridge-signature"];
    if (typeof sig === "string" && verifyHmac(session.bridgeSecret, methodPath, sig)) return true;
    const hdrSecret = req.headers["x-multies-bridge-secret"];
    if (typeof hdrSecret === "string" && timingSafeEqualStr(session.bridgeSecret, hdrSecret.trim())) return true;
    return false;
  }

  // Boot persisted multi-tenant sessions or legacy single-tenant session
  if (multiTenant) {
    const saved = registryStore.get("sessions");
    if (Array.isArray(saved)) {
      for (const rec of saved) {
        if (rec && rec.channelId && rec.bridgeSecret) {
          const s = ensureSession(rec);
          void bootSessionSocket(s).catch((err) => console.error(`Session ${s.channelId} boot error:`, err));
        }
      }
    }
  } else if (singleChannelId && singleBridgeSecret) {
    const s = ensureSession({
      channelId: singleChannelId,
      bridgeSecret: singleBridgeSecret,
      webhookUrl: singleWebhookUrl,
      leaseEpoch: Number(env.MULTIES_LEASE_EPOCH || 1),
    });
    void bootSessionSocket(s).catch((err) => console.error("Bridge boot error:", err));
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const sendJson = (code, data) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };

    try {
      if (req.method === "GET" && url.pathname === "/health") {
        if (multiTenant) {
          return sendJson(200, { ok: true, mode: "multi_tenant", sessions: sessions.size });
        }
        const single = singleChannelId ? sessions.get(singleChannelId) : null;
        return sendJson(200, {
          ok: true,
          mode: "single_tenant",
          state: single?.state ?? "starting",
          leaseEpoch: single?.leaseEpoch ?? Number(env.MULTIES_LEASE_EPOCH || 1),
        });
      }

      // Create or update a dynamic session (Multi-Tenant)
      if (req.method === "POST" && url.pathname === "/sessions") {
        const { raw, parsed } = await readJsonBody(req);
        if (!adminSecret || !verifyAdminAuth(req, raw)) {
          return sendJson(401, { error: "unauthorized" });
        }
        const channelId = typeof parsed.channelId === "string" ? parsed.channelId.trim() : "";
        const bridgeSecret = typeof parsed.bridgeSecret === "string" ? parsed.bridgeSecret : "";
        const webhookUrl = typeof parsed.webhookUrl === "string" ? parsed.webhookUrl.trim() : "";
        const leaseEpoch = typeof parsed.leaseEpoch === "number" ? parsed.leaseEpoch : 1;
        if (!channelId || !bridgeSecret) {
          return sendJson(422, { error: "channelId_and_secret_required" });
        }
        const existing = sessions.get(channelId);
        if (existing && (parsed.reset === true || existing.state === "logged_out" || existing.state === "stale_lease_paused")) {
          await closeAndDeleteSession(channelId);
        }
        const session = ensureSession({ channelId, bridgeSecret, webhookUrl, leaseEpoch });
        persistRegistry();
        await bootSessionSocket(session);
        await waitForReady(session, 4500);
        if (parsed.phoneNumber) {
          const codeRes = await requestCodeForSession(session, parsed.phoneNumber);
          if (codeRes.error) return sendJson(codeRes.status, { error: codeRes.error });
        }
        return sendJson(201, {
          ok: true,
          channelId: session.channelId,
          state: session.state,
          leaseEpoch: session.leaseEpoch,
          qr: session.latestQr,
          pairingCode: session.pairingCode,
          handle: session.handle,
        });
      }

      // Session routes: /sessions/:channelId/{qr,pairing-code,send} or DELETE /sessions/:channelId
      const sessMatch = url.pathname.match(/^\/sessions\/([^/]+)(?:\/(qr|pairing-code|send))?$/);
      if (sessMatch) {
        const channelId = decodeURIComponent(sessMatch[1]);
        const action = sessMatch[2] || "";
        const session = sessions.get(channelId);
        if (!session) return sendJson(404, { error: "session_not_found" });

        if (req.method === "GET" && action === "qr") {
          if (!verifySessionReadAuth(req, session, `GET:${url.pathname}`)) {
            return sendJson(401, { error: "invalid_signature" });
          }
          if (session.state !== "connected" && !session.sock && !session.booting && session.state !== "logged_out") {
            void bootSessionSocket(session);
            await waitForReady(session, 3500);
          }
          return sendJson(200, {
            channelId: session.channelId,
            state: session.state,
            leaseEpoch: session.leaseEpoch,
            qr: session.latestQr,
            pairingCode: session.pairingCode,
            handle: session.handle,
          });
        }

        if (req.method === "POST" && action === "pairing-code") {
          const { raw, parsed } = await readJsonBody(req);
          if (!verifyHmac(session.bridgeSecret, raw, req.headers["x-multies-bridge-signature"])) {
            return sendJson(401, { error: "invalid_signature" });
          }
          if (typeof parsed.leaseEpoch === "number" && parsed.leaseEpoch < session.leaseEpoch) {
            return sendJson(409, { error: "stale_lease_epoch" });
          }
          const codeRes = await requestCodeForSession(session, parsed.phoneNumber);
          if (codeRes.error) return sendJson(codeRes.status, { error: codeRes.error });
          return sendJson(200, { channelId: session.channelId, pairingCode: codeRes.pairingCode, state: codeRes.state });
        }

        if (req.method === "POST" && action === "send") {
          const { raw, parsed } = await readJsonBody(req);
          if (!verifyHmac(session.bridgeSecret, raw, req.headers["x-multies-bridge-signature"])) {
            return sendJson(401, { error: "invalid_signature" });
          }
          if (typeof parsed.leaseEpoch !== "number" || parsed.leaseEpoch < session.leaseEpoch) {
            return sendJson(409, { error: "stale_lease_epoch" });
          }
          const cutoff = Date.now() - RATE_WINDOW_MS;
          while (session.sendTimestamps.length && session.sendTimestamps[0] <= cutoff) session.sendTimestamps.shift();
          if (session.sendTimestamps.length >= RATE_MAX_PER_MIN) {
            return sendJson(429, { error: "rate_limited" });
          }
          if (skipBaileys) {
            session.sendTimestamps.push(Date.now());
            return sendJson(200, { externalId: `wamid.SIDE.${crypto.randomUUID()}` });
          }
          if (!session.sock || session.state !== "connected") {
            return sendJson(503, { error: "bridge_not_connected" });
          }
          session.sendTimestamps.push(Date.now());
          const sent = await session.sock.sendMessage(parsed.to, { text: String(parsed.text || "") });
          return sendJson(200, { externalId: sent?.key?.id || `wamid.SIDE.${crypto.randomUUID()}` });
        }

        if (req.method === "DELETE" && !action) {
          if (!verifySessionReadAuth(req, session, `DELETE:${url.pathname}`)) {
            return sendJson(401, { error: "invalid_signature" });
          }
          await closeAndDeleteSession(channelId);
          return sendJson(200, { ok: true });
        }
      }

      // Single-tenant backwards-compatible routes
      const single = singleChannelId ? sessions.get(singleChannelId) : null;
      if (req.method === "GET" && url.pathname === "/qr" && single) {
        return sendJson(200, {
          state: single.state,
          leaseEpoch: single.leaseEpoch,
          qr: single.latestQr,
          pairingCode: single.pairingCode,
          handle: single.handle,
        });
      }

      if (req.method === "POST" && url.pathname === "/pairing-code" && single) {
        const { raw, parsed } = await readJsonBody(req);
        if (!verifyHmac(single.bridgeSecret, raw, req.headers["x-multies-bridge-signature"])) {
          return sendJson(401, { error: "invalid_signature" });
        }
        const codeRes = await requestCodeForSession(single, parsed.phoneNumber);
        if (codeRes.error) return sendJson(codeRes.status, { error: codeRes.error });
        return sendJson(200, { channelId: single.channelId, pairingCode: codeRes.pairingCode, state: codeRes.state });
      }

      if (req.method === "POST" && url.pathname === "/send" && single) {
        const { raw, parsed } = await readJsonBody(req);
        if (!verifyHmac(single.bridgeSecret, raw, req.headers["x-multies-bridge-signature"])) {
          return sendJson(401, { error: "invalid_signature" });
        }
        if (typeof parsed.leaseEpoch !== "number" || parsed.leaseEpoch < single.leaseEpoch) {
          return sendJson(409, { error: "stale_lease_epoch" });
        }
        const cutoff = Date.now() - RATE_WINDOW_MS;
        while (single.sendTimestamps.length && single.sendTimestamps[0] <= cutoff) single.sendTimestamps.shift();
        if (single.sendTimestamps.length >= RATE_MAX_PER_MIN) {
          return sendJson(429, { error: "rate_limited" });
        }
        if (skipBaileys) {
          single.sendTimestamps.push(Date.now());
          return sendJson(200, { externalId: `wamid.SIDE.${crypto.randomUUID()}` });
        }
        if (!single.sock || single.state !== "connected") {
          return sendJson(503, { error: "bridge_not_connected" });
        }
        single.sendTimestamps.push(Date.now());
        const sent = await single.sock.sendMessage(parsed.to, { text: String(parsed.text || "") });
        return sendJson(200, { externalId: sent?.key?.id || `wamid.SIDE.${crypto.randomUUID()}` });
      }

      return sendJson(404, { error: "not_found" });
    } catch (err) {
      console.error("Bridge request error:", err);
      return sendJson(500, { error: "bridge_internal_error" });
    }
  });

  server.closeAllSessions = async () => {
    for (const s of sessions.values()) {
      s.closed = true;
      try {
        s.sock?.end?.(undefined);
      } catch {
        /* ignore */
      }
    }
    sessions.clear();
  };

  return server;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  const PORT = Number(process.env.PORT || 8795);
  const server = createBridgeServer();
  server.listen(PORT, () => {
    console.log(`multies-whatsapp-bridge listening on :${PORT}`);
  });
}
