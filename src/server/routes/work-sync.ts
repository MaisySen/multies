/**
 * Wave P (Module 13): /api/work-sync routes for direct ClickUp & Notion live sync connections.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { clientIp, parseBody, requireAuth } from "../middleware";
import {
  createWorkSyncConnection,
  deleteWorkSyncConnection,
  listWorkSyncConnections,
  listWorkSyncRuns,
  previewWorkSyncConnection,
  syncWorkSyncConnection,
  updateWorkSyncConnection,
} from "../services/work-sync";

const Provider = z.enum(["clickup", "notion"]);
const CreateBody = z.object({
  provider: Provider,
  name: z.string().min(1).max(120),
  sourceId: z.string().min(3).max(80),
  token: z.string().min(8).max(400),
  targetProjectId: z.string().max(64).nullable().optional(),
});
const PatchBody = z.object({
  name: z.string().min(1).max(120).optional(),
  sourceId: z.string().min(3).max(80).optional(),
  targetProjectId: z.string().max(64).nullable().optional(),
  status: z.enum(["active", "paused"]).optional(),
  token: z.string().min(8).max(400).optional(),
});

export function workSyncRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => c.json(await listWorkSyncConnections(c.var.deps, c.var.auth)))
    .post("/", async (c) => {
      const b = await parseBody(c, CreateBody);
      return c.json(await createWorkSyncConnection(c.var.deps, c.var.auth, b, clientIp(c)), 201);
    })
    .patch("/:id", async (c) => {
      const b = await parseBody(c, PatchBody);
      return c.json(await updateWorkSyncConnection(c.var.deps, c.var.auth, c.req.param("id"), b, clientIp(c)));
    })
    .delete("/:id", async (c) => c.json(await deleteWorkSyncConnection(c.var.deps, c.var.auth, c.req.param("id"), clientIp(c))))
    .get("/:id/runs", async (c) => c.json(await listWorkSyncRuns(c.var.deps, c.var.auth, c.req.param("id"))))
    .post("/:id/preview", async (c) => c.json(await previewWorkSyncConnection(c.var.deps, c.var.auth, c.req.param("id"))))
    .post("/:id/sync", async (c) => c.json(await syncWorkSyncConnection(c.var.deps, c.var.auth, c.req.param("id"), clientIp(c))));
}
