import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { parseBody, requireAuth } from "../middleware";
import {
  getCompanyLobby,
  getTeamCalendar,
  getTeamSpace,
  linkSpaceMailbox,
  listTeamSpaces,
  postLobbyAnnouncement,
  provisionSpaceChannel,
  teamCalendarIcs,
  unlinkSpaceMailbox,
} from "../services/team-spaces";

const SpaceChannelBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  topic: z.string().max(250).optional(),
  private: z.boolean().optional(),
});

const SpaceMailboxBody = z.object({
  mailboxId: z.string().min(1).max(80),
});

const LobbyAnnouncementBody = z.object({
  body: z.string().trim().min(1).max(20_000),
  channelId: z.string().min(1).max(64).optional(),
});

export function teamSpacesRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => c.json({ spaces: await listTeamSpaces(c.var.deps, c.var.auth) }))
    .get("/:unitId", async (c) => c.json(await getTeamSpace(c.var.deps, c.var.auth, c.req.param("unitId"))))
    .post("/:unitId/channel", async (c) => {
      const b = await parseBody(c, SpaceChannelBody.default({}));
      return c.json({ channel: await provisionSpaceChannel(c.var.deps, c.var.auth, c.req.param("unitId"), b) }, 201);
    })
    .post("/:unitId/mailboxes", async (c) => {
      const b = await parseBody(c, SpaceMailboxBody);
      return c.json(await linkSpaceMailbox(c.var.deps, c.var.auth, c.req.param("unitId"), b.mailboxId, c.var.ip), 201);
    })
    .delete("/:unitId/mailboxes/:mailboxId", async (c) => {
      return c.json(await unlinkSpaceMailbox(c.var.deps, c.var.auth, c.req.param("unitId"), c.req.param("mailboxId"), c.var.ip));
    })
    .get("/:unitId/calendar", async (c) => {
      return c.json(await getTeamCalendar(c.var.deps, c.var.auth, c.req.param("unitId"), { from: c.req.query("from"), to: c.req.query("to") }));
    })
    .get("/:unitId/calendar.ics", async (c) => {
      const ics = await teamCalendarIcs(c.var.deps, c.var.auth, c.req.param("unitId"), { from: c.req.query("from"), to: c.req.query("to") });
      return new Response(ics, {
        headers: {
          "content-type": "text/calendar; charset=utf-8",
          "content-disposition": 'attachment; filename="team-space.ics"',
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        },
      });
    });
}

export function companyLobbyRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => c.json(await getCompanyLobby(c.var.deps, c.var.auth)))
    .post("/announcements", async (c) => {
      const b = await parseBody(c, LobbyAnnouncementBody);
      return c.json(await postLobbyAnnouncement(c.var.deps, c.var.auth, b), 201);
    });
}
