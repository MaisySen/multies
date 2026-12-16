import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hmacSha256Hex } from "@/server/lib/crypto";
import { NATIVE_APP_ROUTES } from "@/shared/integrations";
import { MOCK_BRIDGE_SECRET, resetBridgeRateLimiterForTests } from "@/server/services/channels/bridge";
import { sendMessage } from "@/server/services/channels/service";
import { Client, makeTestApp } from "./helpers";
// @ts-expect-error ESM sidecar helper tested directly
import { createEncryptedAuthStore, decryptAuthState, deriveBridgeKey, encryptAuthState } from "../deploy/whatsapp-bridge/src/crypto-store.mjs";
// @ts-expect-error ESM sidecar server tested directly
import { createBridgeServer, extractMessagePayload, pickChatJid } from "../deploy/whatsapp-bridge/src/server.mjs";

describe("Wave 5 WA-2: Opt-In Linked-Device Bridge, Lease Fencing, Group Chats & Anti-Ban", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let c: Client;

  beforeEach(async () => {
    resetBridgeRateLimiterForTests();
    ctx = await makeTestApp({ CHAT_CHANNELS: "on", WHATSAPP_BRIDGE_MOCK: "on" });
    c = new Client(ctx.app);
    await c.signup("owner@acme.io", "Owner", "Acme");
    await c.put("/api/channels/settings", { enabled: true });
  }, 30_000);

  it("connects, pairs QR, enforces lease_epoch 409 fencing & HMAC verification, and ingests WhatsApp group chats", async () => {
    const conn = await c.post("/api/channels/bridge/connect", { name: "Ops Linked Phone", mock: true });
    expect(conn.status).toBe(201);
    expect(conn.body.qrToken).toContain("qr_");
    const channelId = conn.body.channel.id as string;

    const paired = await c.post("/api/channels/bridge/mock/pair", { channelId, handle: "+61 412 555 000" });
    expect(paired.status).toBe(200);
    expect(paired.body.channel.healthStatus).toBe("connected");

    // Ingest group chat message via mock helper
    const grp = await c.post("/api/channels/bridge/mock/inbound", {
      channelId,
      from: "120363999999@g.us",
      isGroup: true,
      groupName: "Dispatch Crew",
      participants: [{ id: "614001", name: "Sam" }, { id: "614002", name: "Maya" }],
      senderExternalId: "614001",
      senderName: "Sam",
      text: "Truck 7 arrived at depot",
    });
    expect(grp.status).toBe(200);

    const list = await c.get("/api/channels/conversations");
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].isGroup).toBe(true);
    expect(list.body.data[0].participantCount).toBe(2);
    expect(list.body.data[0].contactName).toBe("Dispatch Crew");

    const convId = list.body.data[0].id as string;
    const thread = await c.get(`/api/channels/conversations/${convId}`);
    expect(thread.body.messages[0].origin).toBe("bridge_in");
    expect(thread.body.messages[0].senderName).toBe("Sam");

    // Bad HMAC returns 401
    const rawWebhook = JSON.stringify({
      channelId,
      leaseEpoch: 1,
      messages: [{ externalId: "m.epoch1", from: "614111", text: "Epoch 1", timestamp: new Date().toISOString() }],
    });
    const badSigRes = await ctx.app.request("/api/webhooks/whatsapp-bridge", {
      method: "POST",
      headers: { "content-type": "application/json", "x-multies-bridge-signature": "sha256=0000000000000000000000000000000000000000000000000000000000000000" },
      body: rawWebhook,
    });
    expect(badSigRes.status).toBe(401);

    // Rotate lease -> epoch 2 -> stale epoch 1 webhook rejected with 409 stale_lease_epoch
    const rot = await c.post(`/api/channels/bridge/${channelId}/rotate-lease`, {});
    expect(rot.status).toBe(200);
    expect(rot.body.leaseEpoch).toBe(2);

    const sig1 = `sha256=${await hmacSha256Hex(MOCK_BRIDGE_SECRET, rawWebhook)}`;
    const staleRes = await ctx.app.request("/api/webhooks/whatsapp-bridge", {
      method: "POST",
      headers: { "content-type": "application/json", "x-multies-bridge-signature": sig1 },
      body: rawWebhook,
    });
    expect(staleRes.status).toBe(409);
  });

  it("blocks agent/automated sends (403 bridge_human_only) and enforces human pacing limit (429 bridge_rate_limited)", async () => {
    const conn = await c.post("/api/channels/bridge/connect", { name: "Safety Guard Phone", mock: true });
    const channelId = conn.body.channel.id as string;
    await c.post("/api/channels/bridge/mock/pair", { channelId });
    await c.post("/api/channels/bridge/mock/inbound", { channelId, from: "61499888777", contactName: "Lee", text: "Hi" });

    const list = await c.get("/api/channels/conversations");
    const convId = list.body.data[0].id as string;

    // Agent caller blocked directly at service boundary
    const me = await c.get("/api/account/me");
    await expect(
      sendMessage(
        ctx.deps,
        { userId: me.body.user.id, orgId: me.body.organization.id, role: "owner", email: "owner@acme.io", name: "Owner" } as never,
        convId,
        { text: "Automated blast" },
        { agent: { agentId: "agt_1" } },
      ),
    ).rejects.toMatchObject({ status: 403, code: "bridge_human_only" });

    // Human replies succeed up to limit (10/min), 11th triggers 429 bridge_rate_limited
    for (let i = 0; i < 10; i++) {
      const ok = await c.post(`/api/channels/conversations/${convId}/messages`, { text: `Human msg ${i}` });
      expect(ok.status).toBe(201);
      expect(ok.body.message.origin).toBe("bridge_out");
    }
    const burst = await c.post(`/api/channels/conversations/${convId}/messages`, { text: "One too many" });
    expect(burst.status).toBe(429);
    expect(burst.body.error.code).toBe("bridge_rate_limited");
  });

  it("encrypts sidecar auth state with AES-256-GCM and rejects tampering", () => {
    const key = deriveBridgeKey("super-secret-master-key-32-chars!!");
    const blob = encryptAuthState(key, { creds: { me: { id: "614000" } } });
    expect(decryptAuthState(key, blob)).toEqual({ creds: { me: { id: "614000" } } });

    const tampered = blob.slice(0, -4) + (blob.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(() => decryptAuthState(key, tampered)).toThrow();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-store-"));
    try {
      const store = createEncryptedAuthStore(dir, "another-strong-bridge-master-key");
      store.set("creds", { noiseKey: "abc" });
      expect(store.get("creds")).toEqual({ noiseKey: "abc" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enables opt-in self-hosted bridge via FEATURES without mock flags while rejecting mock requests", async () => {
    const prodLike = await makeTestApp({ FEATURES: "CHAT_CHANNELS,WHATSAPP_BRIDGE" });
    const pc = new Client(prodLike.app);
    await pc.signup("ops@acme.io", "Ops", "Acme");

    const st = await pc.get("/api/channels/status");
    expect(st.status).toBe(200);
    expect(st.body).toMatchObject({ available: true, mock: false, bridgeMock: false });

    expect((await pc.put("/api/channels/settings", { enabled: true })).status).toBe(200);
    expect((await pc.post("/api/channels/bridge/connect", { name: "Mock", mock: true })).status).toBe(404);

    const live = await pc.post("/api/channels/bridge/connect", {
      name: "Self-Hosted WA Bridge",
      bridgeUrl: "https://bridge.example.test",
    });
    expect(live.status).toBe(201);
    expect(live.body.qrToken).toContain("qr_");
    expect(String(live.body.bridgeSecret).length).toBeGreaterThan(10);

    const disc = await pc.post(`/api/channels/${live.body.channel.id}/disconnect`, {});
    expect(disc.status).toBe(200);
    expect(disc.body.channel.status).toBe("disconnected");
  });

  it("provisions multi-tenant bridge sessions, generates 8-digit pairing codes, and auto-enables workspace channels", async () => {
    expect(NATIVE_APP_ROUTES.whatsapp.to).toBe("/app/settings/channels");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-mt-"));
    const srv = createBridgeServer({
      skipBaileys: true,
      env: { BRIDGE_ADMIN_SECRET: "admin-super-secret-32-chars-minimum!", BRIDGE_AUTH_DIR: dir, SKIP_BAILEYS: "1" },
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = srv.address() as { port: number };
      const bridgeUrl = `http://127.0.0.1:${addr.port}`;

      const managed = await makeTestApp({
        APP_URL: "https://multies.test",
        FEATURES: "CHAT_CHANNELS",
        WHATSAPP_BRIDGE_CONFIG: JSON.stringify({ url: bridgeUrl, secret: "admin-super-secret-32-chars-minimum!" }),
      }, { fetch: globalThis.fetch });
      const mc = new Client(managed.app);
      await mc.signup("founder@acme.io", "Founder", "Acme");

      // Not manually enabled yet, but bridgeAvailable + bridgeManaged are true
      const st0 = await mc.get("/api/channels/status");
      expect(st0.status).toBe(200);
      expect(st0.body).toMatchObject({ available: true, bridgeAvailable: true, bridgeManaged: true, enabled: false });

      // Single connect call auto-enables workspace chat channels and returns an 8-digit code
      const conn = await mc.post("/api/channels/bridge/connect", { name: "Founder Phone", phoneNumber: "+61 412 345 678" });
      expect(conn.status).toBe(201);
      expect(conn.body.managed).toBe(true);
      expect(conn.body.provisioned).toBe(true);
      expect(conn.body.pairingCode).toBe("PAIR-8842");
      expect(conn.body.bridgeSecret).toBeUndefined();

      const st1 = await mc.get("/api/channels/status");
      expect(st1.body.enabled).toBe(true);

      const channelId = conn.body.channel.id as string;
      const qr = await mc.get(`/api/channels/bridge/${channelId}/qr`);
      expect(qr.status).toBe(200);
      expect(qr.body.pairingCode).toBe("PAIR-8842");

      const regen = await mc.post(`/api/channels/bridge/${channelId}/pairing-code`, { phoneNumber: "+61 412 999 888" });
      expect(regen.status).toBe(200);
      expect(regen.body.pairingCode).toBe("PAIR-8842");

      const disc = await mc.post(`/api/channels/${channelId}/disconnect`, {});
      expect(disc.status).toBe(200);
      expect(disc.body.channel.status).toBe("disconnected");
    } finally {
      await srv.closeAllSessions?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("extracts wrapped Baileys message envelopes, ignores status@broadcast, preserves history origin, auto-reprovisions on 404, and keeps linked-device window open", async () => {
    expect(pickChatJid({ remoteJid: "status@broadcast" })).toBe("");
    expect(pickChatJid({ remoteJid: "123456@lid", remoteJidAlt: "61412345678:1@s.whatsapp.net" })).toBe("61412345678@s.whatsapp.net");
    expect(extractMessagePayload({ message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: { caption: "Receipt" } } } } } } })).toEqual({ kind: "image", text: "Receipt" });
    expect(extractMessagePayload({ message: { audioMessage: { ptt: true } } })).toEqual({ kind: "audio", text: "[Voice message]" });
    expect(extractMessagePayload({ message: { protocolMessage: { type: 0 } } })).toBeNull();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-reprov-"));
    const srv = createBridgeServer({
      skipBaileys: true,
      env: { BRIDGE_ADMIN_SECRET: "admin-super-secret-32-chars-minimum!", BRIDGE_AUTH_DIR: dir, SKIP_BAILEYS: "1" },
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = srv.address() as { port: number };
      const bridgeUrl = `http://127.0.0.1:${addr.port}`;
      const managed = await makeTestApp({
        APP_URL: "https://multies.test",
        FEATURES: "CHAT_CHANNELS",
        WHATSAPP_BRIDGE_CONFIG: JSON.stringify({ url: bridgeUrl, secret: "admin-super-secret-32-chars-minimum!" }),
      }, { fetch: globalThis.fetch });
      const mc = new Client(managed.app);
      await mc.signup("reprov@acme.io", "Reprov", "Acme");

      const conn = await mc.post("/api/channels/bridge/connect", { name: "Office Phone" });
      expect(conn.status).toBe(201);
      const channelId = conn.body.channel.id as string;

      // Simulate free-tier container restart by clearing in-memory sessions on bridge
      await srv.closeAllSessions?.();

      // Polling /qr auto-reprovisions the missing session cleanly
      const qr = await mc.get(`/api/channels/bridge/${channelId}/qr`);
      expect(qr.status).toBe(200);
      expect(qr.body.channelId).toBe(channelId);

      // Simulate history sync webhook with old timestamp (48h ago) via valid HMAC
      const secretRow = await managed.deps.db.query.msgChannels.findFirst({
        where: (t, { eq: eqFn }) => eqFn(t.id, channelId),
      });
      expect(secretRow?.bridgeSecretEnc).toBeTruthy();
      const { decryptSecret } = await import("@/server/lib/crypto");
      const plainSecret = await decryptSecret(managed.deps.config.appSecret, secretRow!.bridgeSecretEnc!);
      const oldTs = new Date(Date.now() - 48 * 3_600_000).toISOString();
      const histBody = JSON.stringify({
        channelId,
        leaseEpoch: 1,
        healthStatus: "connected",
        handle: "+61400111222",
        messages: [{
          externalId: "hist-1",
          from: "61499000111@s.whatsapp.net",
          contactName: "Nina Client",
          direction: "in",
          origin: "history",
          kind: "text",
          text: "Synced from WhatsApp history",
          timestamp: oldTs,
        }],
      });
      const sig = `sha256=${await hmacSha256Hex(plainSecret, histBody)}`;
      const wh = await managed.app.request("/api/webhooks/whatsapp-bridge", {
        method: "POST",
        headers: { "content-type": "application/json", "x-multies-bridge-signature": sig },
        body: histBody,
      });
      expect(wh.status).toBe(200);

      const list = await mc.get("/api/channels/conversations");
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0].unreadCount).toBe(0);
      const detail = await mc.get(`/api/channels/conversations/${list.body.data[0].id}`);
      expect(detail.body.window.open).toBe(true);
      expect(detail.body.messages[0].origin).toBe("history");
    } finally {
      await srv.closeAllSessions?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
