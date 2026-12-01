import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { parseBody, requireAuth } from "../middleware";
import { HttpError } from "../lib/errors";
import { RateLimiter } from "../lib/rate-limit";
import {
  createMeetingRoom,
  deleteMeetingRoom,
  getMeetingRoom,
  joinMeetingRoom,
  listMeetingRooms,
  publicRoomInfo,
  publicRoomJoin,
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
});

export function meetingRoomRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => c.json({ rooms: await listMeetingRooms(c.var.deps, c.var.auth.orgId, { unitId: c.req.query("unitId") || undefined }) }))
    .post("/", async (c) => c.json({ room: await createMeetingRoom(c.var.deps, c.var.auth, await parseBody(c, RoomCreateBody)) }, 201))
    .get("/:id", async (c) => c.json({ room: await getMeetingRoom(c.var.deps, c.var.auth.orgId, c.req.param("id")) }))
    .patch("/:id", async (c) => c.json({ room: await updateMeetingRoom(c.var.deps, c.var.auth, c.req.param("id"), await parseBody(c, RoomPatchBody)) }))
    .delete("/:id", async (c) => c.json(await deleteMeetingRoom(c.var.deps, c.var.auth, c.req.param("id"))))
    .post("/:id/join", async (c) => {
      const b = (await c.req.json().catch(() => ({}))) as { name?: unknown };
      return c.json(await joinMeetingRoom(c.var.deps, c.var.auth, c.req.param("id"), { name: typeof b.name === "string" ? b.name : undefined }));
    });
}

export function publicMeetingRoomRoutes() {
  const joins = new RateLimiter(60, 10 * 60_000);
  return new Hono<AppEnv>()
    .get("/:orgSlug/:slug", async (c) => c.json({ room: await publicRoomInfo(c.var.deps, c.req.param("orgSlug"), c.req.param("slug")) }))
    .post("/:orgSlug/:slug/join", async (c) => {
      if (!joins.take(c.var.ip)) throw new HttpError(429, "rate_limited", "Too many join attempts. Wait a minute and try again.");
      const b = await parseBody(c, PublicJoinBody);
      return c.json(await publicRoomJoin(c.var.deps, c.req.param("orgSlug"), c.req.param("slug"), b.name));
    });
}
