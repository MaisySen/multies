import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { parseBody, parseQuery, requireAuth } from "../middleware";
import { badRequest } from "../lib/errors";
import {
  getAdminOverview,
  getUsageReport,
  listOffboardings,
  offboardPerson,
  onboardPerson,
  usageReportToCsv,
} from "../services/workspace-admin";
import {
  getOrgSecurityPolicy,
  listWorkspaceSessions,
  revokeMemberSessions,
  revokeWorkspaceSession,
  updateOrgSecurityPolicy,
} from "../services/workspace-security";
import {
  adminRevokeDelegation,
  exportComplianceSearch,
  listComplianceSearches,
  listWorkspaceDelegations,
  reassignOrphanMailbox,
  runComplianceSearch,
} from "../services/compliance-priv1c";
import {
  createSsoProvider,
  deleteSsoProvider,
  listSsoProviders,
  updateSsoProvider,
} from "../services/sso";
import { createScimToken, listScimMappings, listScimTokens, revokeScimToken } from "../services/scim";
import { COMPLIANCE_SCOPES } from "@/shared/admin-compliance";
import { INVITABLE_ROLES, LICENCE_TIERS } from "@/shared/roles";
import { hasWorkspacePermission } from "@/shared/roles";
import { forbidden } from "../lib/errors";

const onboardSchema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(254),
  role: z.enum(INVITABLE_ROLES).default("member"),
  mailboxIds: z.array(z.string().max(64)).max(100).default([]),
  title: z.string().max(80).nullable().optional(),
  bio: z.string().max(500).nullable().optional(),
  newMailbox: z
    .object({
      domainId: z.string().min(1).max(64),
      localPart: z.string().min(1).max(64),
      displayName: z.string().max(80).optional(),
    })
    .nullable()
    .optional(),
  licenceTier: z.enum(LICENCE_TIERS).optional(),
  unitIds: z.array(z.string().max(64)).max(50).optional(),
  managerUserId: z.string().max(64).nullable().optional(),
  startDate: z.string().max(20).nullable().optional(),
  onboardingTemplateId: z.string().max(64).nullable().optional(),
});

const offboardSchema = z.object({
  transferToUserId: z.string().max(64).nullable().optional(),
  revokeSessions: z.boolean().optional(),
  removeFromUnits: z.boolean().optional(),
  reason: z.string().max(300).nullable().optional(),
});

const policySchema = z.object({
  mfaScope: z.enum(["off", "admins", "all"]).optional(),
  requirePasskey: z.boolean().optional(),
  mfaGraceDays: z.number().int().min(0).max(90).optional(),
  sessionMaxHours: z.number().int().min(1).max(720).optional(),
  allowGuestInvites: z.enum(["admins", "members", "off"]).optional(),
  allowPublicShares: z.boolean().optional(),
  allowPersonalMailConnect: z.boolean().optional(),
  retentionDaysTasks: z.number().int().min(7).max(3650).nullable().optional(),
  retentionDaysDocs: z.number().int().min(7).max(3650).nullable().optional(),
  retentionDaysChat: z.number().int().min(7).max(3650).nullable().optional(),
});

const complianceSearchSchema = z.object({
  query: z.string().trim().min(1, "Enter keywords to search.").max(200),
  reason: z.string().trim().min(10, "Document the compliance reason (at least 10 characters).").max(500),
  matterRef: z.string().trim().max(80).nullable().optional(),
  scopes: z.array(z.enum(["mail", "tasks", "docs", "chat", "deals"])).min(1).max(COMPLIANCE_SCOPES.length).optional(),
  includePersonal: z.boolean().default(false),
  limit: z.number().int().min(1).max(100).default(50),
});

const ssoProviderSchema = z.object({
  vendor: z.enum(["microsoft", "google", "okta", "custom"]).default("custom"),
  protocol: z.enum(["oidc", "saml"]).default("oidc"),
  name: z.string().trim().min(1, "Enter a provider name.").max(80),
  enabled: z.boolean().default(true),
  enforced: z.boolean().default(false),
  domains: z.array(z.string().max(253)).max(20).default([]),
  issuerUrl: z.string().max(500).nullable().optional(),
  clientId: z.string().max(300).nullable().optional(),
  clientSecret: z.string().max(1000).nullable().optional(),
  authorizationUrl: z.string().max(500).nullable().optional(),
  tokenUrl: z.string().max(500).nullable().optional(),
  userinfoUrl: z.string().max(500).nullable().optional(),
  samlSsoUrl: z.string().max(500).nullable().optional(),
  samlEntityId: z.string().max(500).nullable().optional(),
  samlCertPem: z.string().max(8000).nullable().optional(),
  jitProvisioning: z.boolean().default(true),
  defaultRole: z.string().max(32).default("member"),
  defaultLicenceTier: z.string().max(32).default("standard"),
});

export function workspaceAdminRoutes() {
  return new Hono<AppEnv>()
    .use("*", requireAuth)
    // MPLAT-9 Admin Console
    .get("/admin/overview", async (c) => c.json(await getAdminOverview(c.var.deps, c.var.auth)))
    .get("/admin/usage-report", async (c) => {
      const { format } = parseQuery(c, z.object({ format: z.enum(["json", "csv"]).default("json") }));
      const report = await getUsageReport(c.var.deps, c.var.auth);
      if (format === "csv") {
        const day = c.var.deps.now().toISOString().slice(0, 10);
        return new Response(usageReportToCsv(report), {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="multies-usage-${day}.csv"`,
            "cache-control": "no-store",
          },
        });
      }
      return c.json({ report });
    })
    .get("/admin/offboardings", async (c) => c.json({ offboardings: await listOffboardings(c.var.deps, c.var.auth) }))
    .post("/admin/people/onboard", async (c) => {
      const input = await parseBody(c, onboardSchema);
      return c.json(await onboardPerson(c.var.deps, c.var.auth, c.req.raw.headers, input, c.var.ip), 201);
    })
    .post("/admin/people/:userId/offboard", async (c) => {
      const input = await parseBody(c, offboardSchema);
      return c.json(await offboardPerson(c.var.deps, c.var.auth, c.req.raw.headers, c.req.param("userId"), input, c.var.ip));
    })
    // MPLAT-9 & MPLAT-11 Policies & Session Management
    .get("/policies", async (c) => {
      const { auth, deps } = c.var;
      if (!hasWorkspacePermission(auth.role, "admin.console.read") && !hasWorkspacePermission(auth.role, "security.policies.manage")) {
        throw forbidden("Only workspace admins and security admins can read workspace policies.");
      }
      return c.json({ policy: await getOrgSecurityPolicy(deps.db, auth.orgId) });
    })
    .put("/policies", async (c) => {
      const patch = await parseBody(c, policySchema);
      if (!Object.values(patch).some((v) => v !== undefined)) throw badRequest("Send at least one policy setting to update.");
      return c.json({ policy: await updateOrgSecurityPolicy(c.var.deps, c.var.auth, patch, c.var.ip) });
    })
    .get("/security/sessions", async (c) => c.json(await listWorkspaceSessions(c.var.deps, c.var.auth)))
    .post("/security/sessions/:id/revoke", async (c) =>
      c.json(await revokeWorkspaceSession(c.var.deps, c.var.auth, c.req.param("id"), c.var.ip)),
    )
    .post("/security/members/:userId/revoke-sessions", async (c) =>
      c.json(await revokeMemberSessions(c.var.deps, c.var.auth, c.req.param("userId"), c.var.ip)),
    )
    // MPLAT-10 Delegation Admin & Compliance Search
    .get("/delegations", async (c) => c.json(await listWorkspaceDelegations(c.var.deps, c.var.auth)))
    .delete("/delegations/:mailboxId/:userId", async (c) =>
      c.json(await adminRevokeDelegation(c.var.deps, c.var.auth, c.req.param("mailboxId"), c.req.param("userId"), c.var.ip)),
    )
    .post("/delegations/orphans/:mailboxId/reassign", async (c) => {
      const input = await parseBody(
        c,
        z.object({
          mode: z.enum(["assign_owner", "convert_shared"]),
          ownerUserId: z.string().max(64).optional(),
        }),
      );
      return c.json(await reassignOrphanMailbox(c.var.deps, c.var.auth, c.req.param("mailboxId"), input, c.var.ip));
    })
    .post("/compliance/search", async (c) => {
      const input = await parseBody(c, complianceSearchSchema);
      return c.json(await runComplianceSearch(c.var.deps, c.var.auth, input, c.var.ip));
    })
    .get("/compliance/searches", async (c) => c.json({ searches: await listComplianceSearches(c.var.deps, c.var.auth) }))
    .get("/compliance/searches/:id/export", async (c) => {
      const { format } = parseQuery(c, z.object({ format: z.enum(["csv", "json"]).default("csv") }));
      const out = await exportComplianceSearch(c.var.deps, c.var.auth, c.req.param("id"), format, c.var.ip);
      return new Response(out.body, {
        headers: {
          "content-type": out.contentType,
          "content-disposition": `attachment; filename="${out.filename}"`,
          "cache-control": "no-store",
        },
      });
    })
    // MPLAT-11 Enterprise SSO & SCIM Token Admin
    .get("/sso/providers", async (c) => c.json({ providers: await listSsoProviders(c.var.deps, c.var.auth) }))
    .post("/sso/providers", async (c) => {
      const input = await parseBody(c, ssoProviderSchema);
      return c.json({ provider: await createSsoProvider(c.var.deps, c.var.auth, input, c.var.ip) }, 201);
    })
    .patch("/sso/providers/:id", async (c) => {
      const patch = await parseBody(c, ssoProviderSchema.partial());
      return c.json({ provider: await updateSsoProvider(c.var.deps, c.var.auth, c.req.param("id"), patch, c.var.ip) });
    })
    .delete("/sso/providers/:id", async (c) => c.json(await deleteSsoProvider(c.var.deps, c.var.auth, c.req.param("id"), c.var.ip)))
    .get("/scim/tokens", async (c) => c.json({ tokens: await listScimTokens(c.var.deps, c.var.auth) }))
    .post("/scim/tokens", async (c) => {
      const input = await parseBody(
        c,
        z.object({
          name: z.string().trim().min(1).max(80),
          expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
        }),
      );
      return c.json(await createScimToken(c.var.deps, c.var.auth, input.name, input.expiresInDays, c.var.ip), 201);
    })
    .delete("/scim/tokens/:id", async (c) => c.json(await revokeScimToken(c.var.deps, c.var.auth, c.req.param("id"), c.var.ip)))
    .get("/scim/mappings", async (c) => c.json({ mappings: await listScimMappings(c.var.deps, c.var.auth) }));
}
