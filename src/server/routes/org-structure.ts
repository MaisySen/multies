import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { parseBody, requireAuth } from "../middleware";
import {
  addUnitMember,
  createOrgUnit,
  deleteOrgUnit,
  listOrgUnits,
  listUnitMembers,
  ORG_UNIT_KINDS,
  removeUnitMember,
  updateOrgUnit,
} from "../services/org-structure";

const UnitCreateBody = z.object({
  name: z.string().trim().min(1, "Give this unit a name.").max(80),
  kind: z.enum(ORG_UNIT_KINDS).default("team"),
  slug: z.string().trim().min(1).max(60).optional(),
  description: z.string().max(300).optional(),
  parentId: z.string().min(1).max(64).nullable().optional(),
  leadUserId: z.string().min(1).max(64).nullable().optional(),
  color: z.string().max(16).nullable().optional(),
});

const UnitPatchBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  kind: z.enum(ORG_UNIT_KINDS).optional(),
  slug: z.string().trim().min(1).max(60).optional(),
  description: z.string().max(300).optional(),
  parentId: z.string().min(1).max(64).nullable().optional(),
  leadUserId: z.string().min(1).max(64).nullable().optional(),
  color: z.string().max(16).nullable().optional(),
});

const UnitMemberBody = z.object({
  userId: z.string().min(1).max(64),
  role: z.enum(["lead", "member"]).default("member"),
});

export function orgUnitsRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    .get("/", async (c) => c.json({ units: await listOrgUnits(c.var.deps.db, c.var.auth.orgId) }))
    .post("/", async (c) => {
      const unit = await createOrgUnit(c.var.deps.db, c.var.auth, await parseBody(c, UnitCreateBody), c.var.ip);
      return c.json({ unit }, 201);
    })
    .patch("/:id", async (c) => {
      const unit = await updateOrgUnit(c.var.deps.db, c.var.auth, c.req.param("id"), await parseBody(c, UnitPatchBody), c.var.ip);
      return c.json({ unit });
    })
    .delete("/:id", async (c) => c.json(await deleteOrgUnit(c.var.deps.db, c.var.auth, c.req.param("id"), c.var.ip)))
    .get("/:id/members", async (c) => c.json({ members: await listUnitMembers(c.var.deps.db, c.var.auth.orgId, c.req.param("id")) }))
    .post("/:id/members", async (c) => {
      const b = await parseBody(c, UnitMemberBody);
      return c.json({ members: await addUnitMember(c.var.deps.db, c.var.auth, c.req.param("id"), b.userId, b.role, c.var.ip) }, 201);
    })
    .delete("/:id/members/:userId", async (c) => {
      return c.json({ members: await removeUnitMember(c.var.deps.db, c.var.auth, c.req.param("id"), c.req.param("userId"), c.var.ip) });
    });
}
