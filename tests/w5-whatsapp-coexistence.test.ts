import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { loadConfig } from "@/server/config";
import { msgChannels, msgConversations, msgMessages } from "@/server/db/schema";
import { mockHistoryPayload, mockInboundPayload, mockSmbEchoPayload, mockStateSyncPayload } from "@/server/services/channels/mock";
import { handleWebhookPost } from "@/server/services/channels/receive";
import { Client, makeTestApp } from "./helpers";

describe("Wave 5 WA-1: Meta Cloud Coexistence Webhooks & Production Guard", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let c: Client;

  beforeEach(async () => {
    ctx = await makeTestApp({ CHAT_CHANNELS: "on", CHANNELS_MOCK: "on" });
    c = new Client(ctx.app);
    await c.signup("owner@acme.io", "Owner", "Acme");
  }, 30_000);

  it("refuses WHATSAPP_BRIDGE_MOCK=on in production mode", () => {
    expect(() =>
      loadConfig({
        APP_MODE: "production",
        APP_SECRET: "prod-secret-key-at-least-32-chars-long-001",
        APP_URL: "https://app.multies.si",
        WHATSAPP_BRIDGE_MOCK: "on",
      } as Record<string, string>),
    ).toThrow(/WHATSAPP_BRIDGE_MOCK/i);
  });

  it("handles smb_message_echoes, history sync, and smb_app_state_sync cleanly without echo loops or unread inflation", async () => {
    await c.put("/api/channels/settings", { enabled: true });
    const conn = await c.post("/api/channels/connect-mock", { name: "Acme WhatsApp" });
    expect(conn.status).toBe(201);

    const chRow = (await ctx.deps.db.select().from(msgChannels).where(eq(msgChannels.id, conn.body.channel.id)))[0]!;

    // 1. Live inbound message opens conversation with unreadCount = 1
    const in1 = await mockInboundPayload({ endpointId: chRow.externalId, from: "61411111222", name: "Alex", text: "Hello there" });
    const r1 = await handleWebhookPost(ctx.deps, in1.body, in1.signature);
    expect(r1.status).toBe(200);
    if (r1.work) await r1.work;

    // Close conversation to verify echoes & history do NOT reopen closed chats
    const cvList = await c.get("/api/channels/conversations");
    const cvId = cvList.body.data[0].id as string;
    await c.post(`/api/channels/conversations/${cvId}/read`, {});
    await c.patch(`/api/channels/conversations/${cvId}`, { status: "done" });

    // 2. smb_message_echoes from business phone app -> outbound, sent, unreadCount stays 0, status stays done
    const echo = await mockSmbEchoPayload({ endpointId: chRow.externalId, to: "61411111222", text: "Reply sent from phone", id: "wamid.ECHO.1" });
    const r2 = await handleWebhookPost(ctx.deps, echo.body, echo.signature);
    expect(r2.status).toBe(200);

    // Duplicate echo delivery is deduped idempotently
    const r2Dup = await handleWebhookPost(ctx.deps, echo.body, echo.signature);
    expect(r2Dup.status).toBe(200);

    // 3. History backfill chunk -> origin = history, preserves closed status & 0 unread
    const hist = await mockHistoryPayload({
      endpointId: chRow.externalId,
      customerWaId: "61411111222",
      items: [
        { id: "wamid.HIST.1", text: "Earlier question", fromMe: false, at: new Date(Date.now() - 86_400_000) },
        { id: "wamid.HIST.2", text: "Earlier answer", fromMe: true, at: new Date(Date.now() - 80_000_000) },
      ],
    });
    const r3 = await handleWebhookPost(ctx.deps, hist.body, hist.signature);
    expect(r3.status).toBe(200);

    // 4. App state sync refreshes contact name & channel lastSyncAt
    const sync = await mockStateSyncPayload({ endpointId: chRow.externalId, waId: "61411111222", name: "Alex Rivera" });
    const r4 = await handleWebhookPost(ctx.deps, sync.body, sync.signature);
    expect(r4.status).toBe(200);

    const convAfter = (await ctx.deps.db.select().from(msgConversations).where(eq(msgConversations.id, cvId)))[0]!;
    expect(convAfter.unreadCount).toBe(0);
    expect(convAfter.status).toBe("done");
    expect(convAfter.contactName).toBe("Alex Rivera");

    const msgs = await ctx.deps.db.select().from(msgMessages).where(eq(msgMessages.conversationId, cvId));
    expect(msgs.some((m) => m.origin === "smb_echo" && m.direction === "out" && m.delivery === "sent")).toBe(true);
    expect(msgs.filter((m) => m.externalId === "wamid.ECHO.1")).toHaveLength(1);
    expect(msgs.filter((m) => m.origin === "history")).toHaveLength(2);

    const chAfter = (await ctx.deps.db.select().from(msgChannels).where(eq(msgChannels.id, chRow.id)))[0]!;
    expect(chAfter.lastSyncAt).not.toBeNull();
  });
});
