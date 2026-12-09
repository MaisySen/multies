import crypto from "node:crypto";
import http from "node:http";
import { createEncryptedAuthStore } from "./crypto-store.mjs";

const PORT = Number(process.env.PORT || 8795);
const CHANNEL_ID = process.env.MULTIES_CHANNEL_ID || "";
const BRIDGE_SECRET = process.env.MULTIES_BRIDGE_SECRET || "";
const MASTER_KEY = process.env.BRIDGE_MASTER_KEY || BRIDGE_SECRET;
const WEBHOOK_URL = process.env.MULTIES_WEBHOOK_URL || "";
const AUTH_DIR = process.env.BRIDGE_AUTH_DIR || "./data/auth";
let leaseEpoch = Number(process.env.MULTIES_LEASE_EPOCH || 1);

// Pacing guard: maximum 10 outbound human messages per minute on a linked device.
const sendTimestamps = [];
let latestQr = null;
let sock = null;
let connectionState = "starting";

function signHmac(secret, raw) {
  return `sha256=${crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex")}`;
}

function verifyHmac(secret, raw, header) {
  if (!secret || typeof header !== "string" || !header.startsWith("sha256=")) return false;
  const expected = signHmac(secret, raw);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(header.trim(), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function forwardEvent(payload) {
  if (!WEBHOOK_URL || !CHANNEL_ID || !BRIDGE_SECRET) return;
  const body = JSON.stringify({ channelId: CHANNEL_ID, leaseEpoch, ...payload });
  const res = await fetch(WEBHOOK_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-multies-bridge-signature": signHmac(BRIDGE_SECRET, body),
    },
    body,
  });
  if (res.status === 409) {
    connectionState = "stale_lease_paused";
    console.error("Bridge lease_epoch rejected by Multies server (409). Stopping outbound sync until re-paired.");
  }
}

async function bootBaileys() {
  if (process.env.SKIP_BAILEYS === "1") {
    connectionState = "standby";
    return;
  }
  const store = createEncryptedAuthStore(AUTH_DIR, MASTER_KEY);
  const baileys = await import("@whiskeysockets/baileys");
  const { makeWASocket, DisconnectReason } = baileys;
  const loadAuthState = baileys.useMultiFileAuthState;
  const { state, saveCreds } = await loadAuthState(AUTH_DIR);

  sock = makeWASocket({ auth: state, printQRInTerminal: false });
  sock.ev.on("creds.update", async () => {
    await saveCreds();
    store.set("epoch", { leaseEpoch, updatedAt: Date.now() });
  });
  sock.ev.on("connection.update", (u) => {
    if (u.qr) {
      latestQr = u.qr;
      connectionState = "qr_ready";
    }
    if (u.connection === "open") {
      latestQr = null;
      connectionState = "connected";
      void forwardEvent({ healthStatus: "connected", messages: [] });
    } else if (u.connection === "close") {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      connectionState = code === DisconnectReason.loggedOut ? "logged_out" : "reconnecting";
      if (code !== DisconnectReason.loggedOut) {
        setTimeout(() => void bootBaileys(), 5000);
      }
    }
  });
  sock.ev.on("messages.upsert", (ev) => {
    const messages = (ev.messages ?? []).map((m) => {
      const jid = m.key?.remoteJid || "";
      const isGroup = jid.endsWith("@g.us");
      const text =
        m.message?.conversation ||
        m.message?.extendedTextMessage?.text ||
        m.message?.imageMessage?.caption ||
        "";
      return {
        externalId: m.key?.id || crypto.randomUUID(),
        from: jid,
        contactName: isGroup ? null : m.pushName || null,
        groupName: isGroup ? jid : null,
        isGroup,
        direction: m.key?.fromMe ? "out" : "in",
        senderExternalId: m.key?.participant || (m.key?.fromMe ? "self" : jid),
        senderName: m.pushName || null,
        text,
        timestamp: new Date(Number(m.messageTimestamp || Date.now() / 1000) * 1000).toISOString(),
      };
    });
    if (messages.length) void forwardEvent({ healthStatus: "connected", messages });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const sendJson = (code, data) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(200, { ok: true, state: connectionState, leaseEpoch });
  }
  if (req.method === "GET" && url.pathname === "/qr") {
    return sendJson(200, { state: connectionState, leaseEpoch, qr: latestQr });
  }
  if (req.method === "POST" && url.pathname === "/send") {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks).toString("utf8");
    if (!verifyHmac(BRIDGE_SECRET, raw, req.headers["x-multies-bridge-signature"])) {
      return sendJson(401, { error: "invalid_signature" });
    }
    const body = JSON.parse(raw);
    if (typeof body.leaseEpoch !== "number" || body.leaseEpoch < leaseEpoch) {
      return sendJson(409, { error: "stale_lease_epoch" });
    }
    const cutoff = Date.now() - 60_000;
    while (sendTimestamps.length && sendTimestamps[0] <= cutoff) sendTimestamps.shift();
    if (sendTimestamps.length >= 10) {
      return sendJson(429, { error: "rate_limited" });
    }
    if (!sock || connectionState !== "connected") {
      return sendJson(503, { error: "bridge_not_connected" });
    }
    sendTimestamps.push(Date.now());
    const sent = await sock.sendMessage(body.to, { text: String(body.text || "") });
    return sendJson(200, { externalId: sent?.key?.id || `wamid.SIDE.${crypto.randomUUID()}` });
  }
  return sendJson(404, { error: "not_found" });
});

server.listen(PORT, () => {
  console.log(`multies-whatsapp-bridge listening on :${PORT}`);
  void bootBaileys().catch((err) => console.error("Bridge boot error:", err));
});
