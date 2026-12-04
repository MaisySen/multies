import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { clientIp, parseBody, requireAuth } from "../middleware";
import { listAiControl, pauseAllAiControl, toggleAiControlItem } from "../services/ai-control";

const ToggleBody = z.object({
  kind: z.enum(["agent", "agent_member", "api_key", "oauth_app", "flow", "rule", "trigger", "ai_routine", "work_sync", "webhook", "incoming_hook"]),
  id: z.string().min(1).max(120),
  active: z.boolean(),
});

/** MPLAT-32: unified AI and automation control center (/api/ai-control). */
export function aiControlRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => c.json(await listAiControl(c.var.deps, c.var.auth)))
    .post("/toggle", async (c) => {
      const b = await parseBody(c, ToggleBody);
      return c.json(await toggleAiControlItem(c.var.deps, c.var.auth, b.kind, b.id, b.active, clientIp(c)));
    })
    .post("/pause-all", async (c) => c.json(await pauseAllAiControl(c.var.deps, c.var.auth, clientIp(c))));
}
