import { Hono, type Context } from "hono";
import type { AppEnv } from "../context";
import { HttpError } from "../lib/errors";
import {
  authenticateScimToken,
  scimCreateGroup,
  scimCreateUser,
  scimDeleteGroup,
  scimDeleteUser,
  scimGetGroup,
  scimGetUser,
  scimListGroups,
  scimListUsers,
  scimPatchGroup,
  scimPatchUser,
} from "../services/scim";

function scimError(c: Context<AppEnv>, status: 400 | 401 | 404 | 409, detail: string) {
  return c.json(
    {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
      status: String(status),
      detail,
    },
    status,
    { "content-type": "application/scim+json; charset=utf-8" },
  );
}

export function scimRoutes() {
  const app = new Hono<{ Variables: AppEnv["Variables"] & { scimOrgId: string } }>();

  app.use("*", async (c, next) => {
    const auth = await authenticateScimToken(c.var.deps, c.req.header("authorization"));
    if (!auth) return scimError(c as unknown as Context<AppEnv>, 401, "Invalid or expired SCIM bearer token.");
    c.set("scimOrgId", auth.orgId);
    try {
      await next();
    } catch (err) {
      if (err instanceof HttpError && (err.status === 400 || err.status === 404 || err.status === 409)) {
        return scimError(c as unknown as Context<AppEnv>, err.status, err.message);
      }
      throw err;
    }
  });

  app.get("/ServiceProviderConfig", (c) =>
    c.json(
      {
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
        patch: { supported: true },
        bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
        filter: { supported: true, maxResults: 200 },
        changePassword: { supported: false },
        sort: { supported: false },
        etag: { supported: false },
        authenticationSchemes: [{ type: "oauthbearertoken", name: "OAuth Bearer Token", primary: true }],
      },
      200,
      { "content-type": "application/scim+json; charset=utf-8" },
    ),
  );

  app.get("/ResourceTypes", (c) =>
    c.json(
      {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
        totalResults: 2,
        Resources: [
          { schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"], id: "User", name: "User", endpoint: "/Users", schema: "urn:ietf:params:scim:schemas:core:2.0:User" },
          { schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"], id: "Group", name: "Group", endpoint: "/Groups", schema: "urn:ietf:params:scim:schemas:core:2.0:Group" },
        ],
      },
      200,
      { "content-type": "application/scim+json; charset=utf-8" },
    ),
  );

  app.get("/Schemas", (c) =>
    c.json(
      {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
        totalResults: 2,
        Resources: [
          { id: "urn:ietf:params:scim:schemas:core:2.0:User", name: "User" },
          { id: "urn:ietf:params:scim:schemas:core:2.0:Group", name: "Group" },
        ],
      },
      200,
      { "content-type": "application/scim+json; charset=utf-8" },
    ),
  );

  app.get("/Users", async (c) =>
    c.json(await scimListUsers(c.var.deps, c.var.scimOrgId, c.req.query("filter")), 200, {
      "content-type": "application/scim+json; charset=utf-8",
    }),
  );

  app.post("/Users", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const created = await scimCreateUser(c.var.deps, c.var.scimOrgId, body, c.var.ip);
    return c.json(created, 201, { "content-type": "application/scim+json; charset=utf-8" });
  });

  app.get("/Users/:id", async (c) => {
    const u = await scimGetUser(c.var.deps, c.var.scimOrgId, c.req.param("id"));
    if (!u) return scimError(c as unknown as Context<AppEnv>, 404, "User not found.");
    return c.json(u, 200, { "content-type": "application/scim+json; charset=utf-8" });
  });

  app.put("/Users/:id", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const u = await scimPatchUser(c.var.deps, c.var.scimOrgId, c.req.param("id"), body, c.var.ip);
    if (!u) return scimError(c as unknown as Context<AppEnv>, 404, "User not found.");
    return c.json(u, 200, { "content-type": "application/scim+json; charset=utf-8" });
  });

  app.patch("/Users/:id", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const u = await scimPatchUser(c.var.deps, c.var.scimOrgId, c.req.param("id"), body, c.var.ip);
    if (!u) return scimError(c as unknown as Context<AppEnv>, 404, "User not found.");
    return c.json(u, 200, { "content-type": "application/scim+json; charset=utf-8" });
  });

  app.delete("/Users/:id", async (c) => {
    const ok = await scimDeleteUser(c.var.deps, c.var.scimOrgId, c.req.param("id"), c.var.ip);
    if (!ok) return scimError(c as unknown as Context<AppEnv>, 404, "User not found.");
    return c.body(null, 204);
  });

  app.get("/Groups", async (c) =>
    c.json(await scimListGroups(c.var.deps, c.var.scimOrgId), 200, {
      "content-type": "application/scim+json; charset=utf-8",
    }),
  );

  app.post("/Groups", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const created = await scimCreateGroup(c.var.deps, c.var.scimOrgId, body, c.var.ip);
    return c.json(created, 201, { "content-type": "application/scim+json; charset=utf-8" });
  });

  app.get("/Groups/:id", async (c) => {
    const g = await scimGetGroup(c.var.deps, c.var.scimOrgId, c.req.param("id"));
    if (!g) return scimError(c as unknown as Context<AppEnv>, 404, "Group not found.");
    return c.json(g, 200, { "content-type": "application/scim+json; charset=utf-8" });
  });

  app.patch("/Groups/:id", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const g = await scimPatchGroup(c.var.deps, c.var.scimOrgId, c.req.param("id"), body, c.var.ip);
    if (!g) return scimError(c as unknown as Context<AppEnv>, 404, "Group not found.");
    return c.json(g, 200, { "content-type": "application/scim+json; charset=utf-8" });
  });

  app.delete("/Groups/:id", async (c) => {
    const ok = await scimDeleteGroup(c.var.deps, c.var.scimOrgId, c.req.param("id"), c.var.ip);
    if (!ok) return scimError(c as unknown as Context<AppEnv>, 404, "Group not found.");
    return c.body(null, 204);
  });

  return app;
}
