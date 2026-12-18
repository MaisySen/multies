import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, Client } from "./helpers";
import { organizations } from "@/server/db/schema";
import { clearCallCache, type CallParticipant } from "@/server/services/suite/calls";
import { clearLobbyLimits } from "@/server/services/suite/meeting-lobby-r32";
import {
  getCallSession, resetCallSessionForTests, setCallState, setCallView, startCallSession,
  type CallConnection,
} from "@/web/lib/call-session-meet";

describe("fixed meeting room guestLobby enforcement, memberPath hints, and call revocation", () => {
  let ctx: Awaited<ReturnType<typeof makeTestApp>>;
  let owner: Client;
  let orgSlug = "";
  const rooms = new Map<string, CallParticipant[]>();
  const removed: { room: string; identity: string }[] = [];

  beforeEach(async () => {
    ctx = await makeTestApp({ LIVEKIT_URL: "wss://example.livekit.cloud", LIVEKIT_API_KEY: "APIkey123", LIVEKIT_API_SECRET: "s".repeat(40) });
    rooms.clear();
    removed.length = 0;
    clearCallCache();
    clearLobbyLimits();
    ctx.deps.callRooms = {
      list: async (room) => rooms.get(room) ?? [],
      remove: async (room, identity) => { removed.push({ room, identity }); },
    };
    owner = new Client(ctx.app);
    await owner.signup("owner@acme.io", "Olive Owner", "Acme Corp");
    const orgId = (await owner.get("/api/account/me")).body.organization.id as string;
    const orgRow = await ctx.deps.db.select({ slug: organizations.slug }).from(organizations).where(eq(organizations.id, orgId)).get();
    orgSlug = orgRow?.slug ?? orgId;
  });

  it("creates distinct links from duplicate titles with no custom slug but rejects a duplicate custom link", async () => {
    const title = "Daily Standup";
    const first = await owner.post("/api/meeting-rooms", { title });
    const second = await owner.post("/api/meeting-rooms", { title, slug: " " });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.room.slug).toBe("daily-standup");
    expect(second.body.room.slug).toMatch(/^daily-standup-[a-z0-9]+$/);
    const guest = new Client(ctx.app);
    expect((await guest.get(`/api/public/rooms/${orgSlug}/${second.body.room.slug}`)).status).toBe(200);
    expect((await owner.post("/api/meeting-rooms", { title, slug: "daily-standup" })).status).toBe(409);
  });

  it("blocks direct public join when guestLobby is enabled and admits only after host approval", async () => {
    const made = await owner.post("/api/meeting-rooms", { title: "Client Desk", slug: "client-desk", guestLobby: true });
    expect(made.status).toBe(201);
    const roomId = made.body.room.id as string;
    const anon = new Client(ctx.app);

    const direct = await anon.post(`/api/public/rooms/${orgSlug}/client-desk/join`, { name: "Alex" });
    expect(direct.status).toBe(403);
    expect(direct.body.error.code).toBe("lobby_required");

    const ask = await anon.post(`/api/public/rooms/${orgSlug}/client-desk/lobby`, { name: "Alex" });
    expect(ask.status).toBe(200);
    expect(ask.body.status).toBe("pending");
    const lobbyId = ask.body.lobbyId as string;

    const waiting = await anon.post(`/api/public/rooms/${orgSlug}/client-desk/join`, { name: "Alex", lobbyId });
    expect(waiting.status).toBe(403);
    expect(waiting.body.error.code).toBe("lobby_waiting");

    const hostList = await owner.get(`/api/meeting-rooms/${roomId}/lobby`);
    expect(hostList.body.waiting).toHaveLength(1);

    const decide = await owner.post(`/api/meeting-rooms/${roomId}/lobby/decide`, { lobbyId, decision: "admit" });
    expect(decide.status).toBe(200);
    expect(decide.body.decided).toBe(1);

    const status = await anon.get(`/api/public/rooms/${orgSlug}/client-desk/lobby/${lobbyId}`);
    expect(status.body.status).toBe("admitted");

    const ok = await anon.post(`/api/public/rooms/${orgSlug}/client-desk/join`, { name: "Alex", lobbyId });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();

    // Removing an admitted guest immediately kicks them from the room and blocks rejoin.
    const rm = await owner.post(`/api/meeting-rooms/${roomId}/lobby/decide`, { lobbyId, decision: "remove" });
    expect(rm.status).toBe(200);
    const denied = await anon.post(`/api/public/rooms/${orgSlug}/client-desk/join`, { name: "Alex", lobbyId });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("lobby_denied");
  });

  it("allows direct public join when guestLobby is false", async () => {
    const made = await owner.post("/api/meeting-rooms", { title: "Open Lounge", slug: "open-lounge", guestLobby: false });
    expect(made.status).toBe(201);
    const anon = new Client(ctx.app);
    const ok = await anon.post(`/api/public/rooms/${orgSlug}/open-lounge/join`, { name: "Sam" });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();
  });

  it("returns memberPath only for signed-in members of the owning workspace", async () => {
    const roomRes = await owner.post("/api/meeting-rooms", { title: "Team Sync", slug: "team-sync" });
    const roomId = roomRes.body.room.id as string;
    const mtgRes = await owner.post("/api/meetings", { title: "Design Sync" });
    const mtg = mtgRes.body.meeting as { id: string; guestUrl: string };
    const token = mtg.guestUrl.split("/m/")[1];

    expect((await owner.get(`/api/public/rooms/${orgSlug}/team-sync`)).body.room.memberPath).toBe(`/app/rooms/${roomId}`);
    expect((await owner.get(`/api/public/meetings/${token}`)).body.meeting.memberPath).toBe(`/app/meetings/${mtg.id}`);

    const anon = new Client(ctx.app);
    expect((await anon.get(`/api/public/rooms/${orgSlug}/team-sync`)).body.room.memberPath).toBeUndefined();
    expect((await anon.get(`/api/public/meetings/${token}`)).body.meeting.memberPath).toBeUndefined();

    const outsider = new Client(ctx.app);
    await outsider.signup("other@other.io", "Other");
    expect((await outsider.get(`/api/public/rooms/${orgSlug}/team-sync`)).body.room.memberPath).toBeUndefined();
    expect((await outsider.get(`/api/public/meetings/${token}`)).body.meeting.memberPath).toBeUndefined();
  });

  it("disconnectFromCalls removes revoked members from active fixed rooms too", async () => {
    const invite = await owner.post("/api/team/invites", { email: "mate@acme.io", role: "member" });
    const mate = new Client(ctx.app);
    await mate.signup("mate@acme.io", "Mate", "");
    await mate.post(`/api/invites/${invite.body.link.split("/invite/")[1]}/accept`);
    const mateId = (await mate.get("/api/account/me")).body.user.id as string;

    const roomRes = await owner.post("/api/meeting-rooms", { title: "Fixed Call", slug: "fixed-call" });
    const roomName = roomRes.body.room.roomName as string;
    rooms.set(roomName, [{ identity: `member-${mateId}`, name: "Mate", joinedAt: null }]);

    const del = await owner.del(`/api/team/members/${mateId}`);
    expect(del.status).toBe(200);
    expect(removed.some((x) => x.room === roomName && x.identity === `member-${mateId}`)).toBe(true);
  });
});

describe("call-session-meet connectedAt persistence", () => {
  beforeEach(() => resetCallSessionForTests());

  it("sets connectedAt once on first connect and preserves it across reconnecting and dock <-> full", () => {
    const conn: CallConnection = { disconnect: () => undefined };
    const s = startCallSession({
      meetingId: "m_timer",
      title: "Sync",
      path: "/app/meetings/m_timer",
      join: { url: "wss://x", token: "t", room: "r" },
      view: "full",
      connection: conn,
    }).session;
    expect(s.connectedAt).toBeNull();
    setCallState(conn, "connected");
    const firstConnectedAt = getCallSession()!.connectedAt;
    expect(typeof firstConnectedAt).toBe("number");
    setCallState(conn, "reconnecting");
    setCallView("m_timer", "dock");
    setCallState(conn, "connected");
    setCallView("m_timer", "full");
    expect(getCallSession()!.connectedAt).toBe(firstConnectedAt);
  });
});
