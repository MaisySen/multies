import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { parseBody, requireAuth, resolveAuthFor } from "../middleware";
import { HttpError } from "../lib/errors";
import { RateLimiter } from "../lib/rate-limit";
import {
  askToJoinRoom,
  createMeetingRoom,
  decideRoomLobby,
  deleteMeetingRoom,
  getMeetingRoom,
  joinMeetingRoom,
  listMeetingRooms,
  listRoomLobby,
  publicRoomInfo,
  publicRoomJoin,
  roomLobbyStatus,
  updateMeetingRoom,
} from "../services/suite/meeting-rooms";

const RoomCreateBody = z.object({
  title: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(60).optional(),
  description: z.string().max(500).optional(),
  unitId: z.string().max(64).nullable().optional(),
  guestLobby: z.boolean().optional(),
});

const RoomPatchBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  slug: z.string().trim().min(1).max(60).optional(),
  description: z.string().max(500).optional(),
  unitId: z.string().max(64).nullable().optional(),
  guestLobby: z.boolean().optional(),
  active: z.boolean().optional(),
});

const PublicJoinBody = z.object({
  name: z.string().trim().min(1).max(60),
  lobbyId: z.string().max(64).optional(),
});

const RoomLobbyAskBody = z.object({
  name: z.string().trim().min(1).max(60),
  lobbyId: z.string().max(64).optional(),
});

const RoomLobbyDecideBody = z.object({
  lobbyId: z.string().max(64).optional(),
  all: z.boolean().optional(),
  decision: z.enum(["admit", "deny", "remove"]),
});

export function meetingRoomRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => c.json({ rooms: await listMeetingRooms(c.var.deps, c.var.auth.orgId, { unitId: c.req.query("unitId") || undefined }, c.var.auth) }))
    .post("/", async (c) => c.json({ room: await createMeetingRoom(c.var.deps, c.var.auth, await parseBody(c, RoomCreateBody)) }, 201))
    .get("/:id", async (c) => c.json({ room: await getMeetingRoom(c.var.deps, c.var.auth.orgId, c.req.param("id"), c.var.auth) }))
    .patch("/:id", async (c) => c.json({ room: await updateMeetingRoom(c.var.deps, c.var.auth, c.req.param("id"), await parseBody(c, RoomPatchBody)) }))
    .delete("/:id", async (c) => c.json(await deleteMeetingRoom(c.var.deps, c.var.auth, c.req.param("id"))))
    .get("/:id/lobby", async (c) => c.json(await listRoomLobby(c.var.deps, c.var.auth, c.req.param("id"))))
    .post("/:id/lobby/decide", async (c) => c.json(await decideRoomLobby(c.var.deps, c.var.auth, c.req.param("id"), await parseBody(c, RoomLobbyDecideBody), c.var.ip)))
    .post("/:id/join", async (c) => {
      const b = (await c.req.json().catch(() => ({}))) as { name?: unknown };
      return c.json(await joinMeetingRoom(c.var.deps, c.var.auth, c.req.param("id"), { name: typeof b.name === "string" ? b.name : undefined }));
    });
}

export function publicMeetingRoomRoutes() {
  const joins = new RateLimiter(60, 10 * 60_000);
  return new Hono<AppEnv>()
    .get("/:orgSlug/:slug", async (c) => {
      const viewer = await resolveAuthFor(c.var.deps, c.req.raw.headers, { method: c.req.method, path: c.req.path }, { autoJoin: false }).catch(() => null);
      return c.json({ room: await publicRoomInfo(c.var.deps, c.req.param("orgSlug"), c.req.param("slug"), viewer) });
    })
    .post("/:orgSlug/:slug/lobby", async (c) => {
      const b = await parseBody(c, RoomLobbyAskBody);
      return c.json(await askToJoinRoom(c.var.deps, c.req.param("orgSlug"), c.req.param("slug"), b.name, c.var.ip, b.lobbyId));
    })
    .get("/:orgSlug/:slug/lobby/:lobbyId", async (c) => c.json(await roomLobbyStatus(c.var.deps, c.req.param("orgSlug"), c.req.param("slug"), c.req.param("lobbyId"))))
    .post("/:orgSlug/:slug/join", async (c) => {
      if (!joins.take(c.var.ip)) throw new HttpError(429, "rate_limited", "Too many join attempts. Wait a minute and try again.");
      const b = await parseBody(c, PublicJoinBody);
      return c.json(await publicRoomJoin(c.var.deps, c.req.param("orgSlug"), c.req.param("slug"), b.name, b.lobbyId));
    });
}
