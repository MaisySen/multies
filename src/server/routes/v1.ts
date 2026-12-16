/**
 * The public REST API, v1. Routes are declared with @hono/zod-openapi, so the
 * OpenAPI document at /api/v1/openapi.json is generated from the same schemas that
 * validate requests. Interactive reference (Scalar) at /api/v1/reference.
 * Auth: `Authorization: Bearer mm_live_...` (Settings, Developers).
 */
import { enforceWorkspaceBudget } from "../auth/guards";
import { assertMailboxNotHeld } from "../services/mail/archive-r111"; // R111
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { apiReferenceBootJs, apiReferenceHtml } from "../lib/api-reference-page";
import type { Context, MiddlewareHandler } from "hono";
import { and, eq, sql } from "drizzle-orm";
import type { AppEnv } from "../context";
import { mailboxes } from "../db/schema";
import { claimFreeAddress } from "../services/free-address";
import { HttpError, unauthorized } from "../lib/errors";
import { isWorkspaceAdminRole } from "@/shared/roles";
import { idempotency, idempotentCreate } from "../lib/idempotency"; // R53: idempotentCreate for webhook endpoints
import { audit } from "../services/audit";
import { assertMayDeleteMailbox, assignMailboxOwner, createAlias, createMailbox, deleteAlias, deleteMailbox, getMailbox, listAliases, listMailboxes, makeMailboxShared, updateMailbox } from "../services/addresses";
import { checkMailboxOwner, createDomainSchema, mailboxReplyToSchema } from "@/shared/schemas";
import { resolveApiKey } from "../services/developer/api-keys";
import { ALL_SCOPES, hasScope, insufficientScopeBody, isPresetScope, routeScopeForRequest } from "../lib/api-scopes";
import { checkRateLimit } from "../lib/rate-limit";
import { resolveOAuthToken } from "../services/developer/oauth";
import { noteRequestCaller } from "../lib/request-caller";
import { isPersonSession } from "../lib/actor-kind";
import { WEBHOOK_EVENTS, createEndpoint, deleteEndpoint, listEndpoints } from "../services/developer/webhooks";
import { createDomain, getDomain, listDomains, presentDomain, verifyDomain } from "../services/domains";
import { getMessage, getThread, listMessages } from "../services/mail/mailbox-view";
import { isWithheld, WITHHELD_TEXT, withheldRow, withheldSql, withheldView } from "../services/agents/platform-mail";
import { sendMessage } from "../services/mail/send";
import { deprovisionMailbox } from "../services/mailserver";
import { mailboxScope } from "../services/team";
import { registerAgentRoutes } from "./v1-agents";
import { registerMcpRoute } from "./mcp";
import { v1FormsCrmRoutes } from "./v1-forms-crm"; // Forms v2 + CRM Leads v2 date-pinned REST API v1
import { registerSuiteRoutes } from "./v1-suite";
import { registerSuiteR7Routes } from "./v1-suite-r7";
import { registerFormsR31Routes } from "./forms-r31";
import { registerSuiteR8Routes } from "./v1-suite-r8";
import { registerSuiteR10Routes } from "./v1-suite-r10";
import { registerSuiteR11Routes } from "./v1-suite-r11";
import { registerSprintRoutes } from "./v1-sprints";
import { registerTriageRoutes } from "./v1-triage";
import { registerThreadCommentRoutes } from "./v1-r22-comments";
import { isSnippetRender, registerSnippetRoutes } from "./v1-r22-snippets";
import { isSplitPreview, registerMailR31Routes } from "./v1-r31-mail";
import { registerMailR32Routes } from "./v1-r32-mail"; // R32: bulk mail actions
import { isAuthHookPreview } from "./v1-r25-authmail"; // R25 (MB-60)
import { registerMeetingNotesRoutes } from "./v1-r23-notes";
import { registerMeetingLiveV1Routes } from "./meeting-live-r31";
import { registerMeetingLobbyV1Routes } from "./meeting-lobby-r32";
import { registerCalendarRoutes } from "./v1-r23-calendar";
import { registerR22AssignRoutes } from "./v1-r22-assign";
import { registerPresenceRoutes } from "./v1-r22-presence";
import { registerRecordingRoutes } from "./v1-r23-recordings";
import { registerCallRoutes } from "./v1-r23-calls";
import { registerWorkloadRoutes } from "./v1-r24-workload";
import { registerSavedViewRoutes } from "./v1-views";
import { registerBoardRoutes } from "./v1-r34-board"; // R34 (MB-186)
import { registerAutomationRecipeRoutes } from "./v1-r24-recipes";
import { registerR24DocRoutes } from "./v1-r24-docs";
import { registerDocVersionV1Routes } from "./doc-versions-r39"; // R39: page history
import { registerDashboardRoutes } from "./v1-r24-dashboards";
import { registerFormulaRoutes } from "./v1-r24-formulas";
import { registerWorkImportRoutes } from "./v1-work-import";
import { registerDataMoveRoutes } from "./v1-data-move";
import { registerR21Routes } from "./v1-r21";
import { registerEpicRoutes } from "./v1-r21-types";
import { registerTaskBulkRoutes } from "./v1-tasks-bulk";
import { registerPeopleRoutes } from "./v1-people";
import { registerAuthHookRoutes } from "./v1-auth-hooks";
import { registerInviteRoutes } from "./v1-r25-invites"; // R25 (DF-7)
import { registerR26CommentRoutes } from "./v1-r26-comments"; // R26 (MB-77)
import { registerAgentMemberR26Routes } from "./v1-r26-agents"; // R26 (DF-3)
import { registerShareLinkRoutes } from "./v1-r26-share"; // R26 (MB-87)
import { registerInboundKeyRoutes } from "./v1-r26-inbound"; // R26 (DF-18)
import { registerChecklistRoutes } from "./v1-r26-checklists"; // R26 (MB-85)
import { registerAgentRunRoutes } from "./v1-r27-agent-runs"; // R27 (DF-3 slice 2)
import { registerAgentTriggerRoutes } from "./v1-r28-agent-triggers"; // R28 (DF-3 slice 3)
import { registerTeardownR27Routes } from "./v1-r27-teardown"; // R27 teardown: watchers, duplicate
import { registerCountsR34Routes } from "./counts-r34"; // R34
import { registerTriageR31Routes } from "./v1-r31-triage"; // R31: notification triage and catch-up
import { registerTriageR32Routes } from "./v1-r32-triage"; // R32: task triage actions
import { registerToolsV1Routes } from "./v1-tools"; // Tools P2: developer API

// ---------------------------------------------------------------- schemas

const ErrorSchema = z.object({
  error: z.object({ code: z.string().openapi({ example: "not_found" }), message: z.string().openapi({ example: "Mailbox not found." }), details: z.unknown().optional() }),
}).openapi("Error");
import { registerReportsR35Routes } from "./reports-r35"; // R35
import { scopeOf, type SuiteActor } from "../services/suite/common"; // PRIV1a
import { logMailboxOpen } from "../services/mailbox-sharing-priv1a"; // PRIV1a

const DnsRecord = z.object({
  id: z.string(), type: z.string(), host: z.string(), value: z.string(), priority: z.number().optional(), purpose: z.string().optional(),
}).passthrough().openapi("DnsRecord");

const Domain = z.object({
  id: z.string().openapi({ example: "dom_k3j2h1g0f9e8d7c6" }),
  name: z.string().openapi({ example: "acme.com" }),
  status: z.enum(["pending", "verified", "failed"]),
  createdAt: z.string().datetime(),
  verifiedAt: z.string().datetime().nullable(),
  lastCheckedAt: z.string().datetime().nullable(),
  dkimSelector: z.string(),
  catchAllMailboxId: z.string().nullable(),
  records: z.array(DnsRecord).openapi({ description: "The DNS records to publish for this domain." }),
}).openapi("Domain");

const Mailbox = z.object({
  id: z.string().openapi({ example: "mbx_8d7c6b5a4f3e2d1c" }),
  domainId: z.string(),
  address: z.string().email().openapi({ example: "hello@acme.com" }),
  displayName: z.string().openapi({ example: "Acme" }),
  quotaMb: z.number().int(),
  usedBytes: z.number().int(),
  status: z.enum(["active", "suspended"]),
  type: z.enum(["personal", "shared"]).openapi({ description: "personal belongs to ownerUserId and only that person (and the people they share it with) opens it. shared is a team inbox." }),
  ownerUserId: z.string().nullable().openapi({ description: "The owner of a personal mailbox. Null for a shared mailbox." }),
  replyTo: z.string().email().nullable().openapi({ example: "support@acme.com", description: "The Reply-To a send from this mailbox carries when the send names none. Null: none." }),
  createdAt: z.string().datetime(),
}).openapi("Mailbox");

const Alias = z.object({
  id: z.string(), domainId: z.string(), address: z.string().email().openapi({ example: "sales@acme.com" }),
  destinations: z.array(z.string().email()), enabled: z.boolean(), createdAt: z.string().datetime(),
}).openapi("Alias");

const Address = z.object({ address: z.string().email(), name: z.string().optional() }).openapi("Address");
const Folder = z.enum(["inbox", "sent", "drafts", "archive", "spam", "trash"]);

const MessageSummary = z.object({
  id: z.string(), mailboxId: z.string(), folder: Folder, threadId: z.string(), from: Address, to: z.array(Address),
  subject: z.string(), snippet: z.string(), date: z.string().datetime(), isRead: z.boolean(), isStarred: z.boolean(), hasAttachments: z.boolean(),
}).openapi("MessageSummary");

const Message = MessageSummary.extend({
  cc: z.array(Address), bcc: z.array(Address), replyTo: z.string().nullable(), text: z.string(), html: z.string().nullable(),
  messageIdHeader: z.string().nullable(), sizeBytes: z.number().int(),
  attachments: z.array(z.object({ id: z.string(), filename: z.string(), contentType: z.string(), sizeBytes: z.number().int(), available: z.boolean() })),
  withheld: z.literal("platform_mail").optional().openapi({ description: "Multies system notifications (an invite, an email confirmation, a password reset). Their text, html, codes and links are withheld from API keys and agents; people read them in the app." }),
}).openapi("Message");

const SendRequest = z.object({
  mailboxId: z.string().optional().openapi({ description: "The mailbox to send from. Pass this or `from`.", example: "mbx_8d7c6b5a4f3e2d1c" }),
  from: z.string().email().optional().openapi({ description: "The address of the mailbox to send from, instead of mailboxId (for example no-reply@yourdomain.com).", example: "no-reply@example.com" }),
  to: z.array(z.string().email()).min(1).max(50).openapi({ example: ["ada@example.com"] }),
  cc: z.array(z.string().email()).max(50).optional(),
  bcc: z.array(z.string().email()).max(50).optional(),
  subject: z.string().max(998).default("").openapi({ example: "Your invoice" }),
  text: z.string().max(1_000_000).default("").openapi({ example: "Hi Ada, your invoice is attached." }),
  html: z.string().max(2_000_000).optional(),
  inReplyToId: z.string().optional().openapi({ description: "A message id to reply to; threading headers are set for you." }),
  replyTo: z.string().email().optional().openapi({ description: "Where replies go, for example support@yourdomain.com when sending from no-reply@.", example: "support@example.com" }),
}).openapi("SendRequest");

const SendResult = z.object({
  messageId: z.string(),
  internal: z.array(z.string()).openapi({ description: "Recipients hosted on Multies, delivered directly." }),
  external: z.array(z.object({ address: z.string(), status: z.enum(["sent", "queued", "failed"]), detail: z.string().optional() })),
}).openapi("SendResult");

const WebhookEndpoint = z.object({
  id: z.string(), url: z.string().url(), description: z.string().nullable(), events: z.array(z.string()), enabled: z.boolean(), awaitingApproval: z.boolean().optional(), createdAt: z.string().datetime(),
}).openapi("WebhookEndpoint");

const IdParam = z.object({ id: z.string().min(1).openapi({ param: { name: "id", in: "path" } }) });

const errors = {
  401: { description: "Missing or invalid API key.", content: { "application/json": { schema: ErrorSchema } } },
  403: { description: "Forbidden.", content: { "application/json": { schema: ErrorSchema } } },
  404: { description: "Not found.", content: { "application/json": { schema: ErrorSchema } } },
  409: { description: "Conflict.", content: { "application/json": { schema: ErrorSchema } } },
  422: { description: "The request body or query failed validation.", content: { "application/json": { schema: ErrorSchema } } },
} as const;
const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { "application/json": { schema } } });
const body = <T extends z.ZodTypeAny>(schema: T) => ({ body: { required: true, content: { "application/json": { schema } } } });
const secured = [{ bearerAuth: [] }];

// ---------------------------------------------------------------- auth

const isMcpPath = (p: string) => p === "/mcp" || p.endsWith("/mcp") || p === "/mcp/compact" || p.endsWith("/mcp/compact");

const apiKeyAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header("authorization");
  const isMcp = isMcpPath(c.req.path);
  // OAuth access tokens (round 20) are issued for the MCP endpoint only; API keys work everywhere.
  const auth = header ? ((await resolveApiKey(c.var.deps, header)) ?? (isMcp ? await resolveOAuthToken(c.var.deps, header) : null)) : null;
  if (!auth) {
    // MPLAT-54: count missing or invalid credentials against a tight per-IP auth bucket (never per raw header)
    // so arbitrary bogus Bearer tokens cannot bypass rate limits or flood D1.
    const unauthLimited = await checkRateLimit(c, "auth", `v1-unauth:${c.var.ip}`, { countReads: true });
    if (unauthLimited) return unauthLimited;
    if (isMcp) {
      // Tells MCP clients where to sign in (RFC 9728): Claude, ChatGPT and Cursor follow this.
      const origin = new URL(c.req.url).origin;
      const xfHost = c.req.header("x-forwarded-host");
      const base = xfHost ? `${c.req.header("x-forwarded-proto") ?? "https"}://${xfHost}` : origin;
      c.header("WWW-Authenticate", `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/api/v1/mcp", scope="mcp:read mcp:write"`);
      return c.json({ error: { code: "unauthorized", message: "Sign in with OAuth or send an API key: Authorization: Bearer mm_live_..." } }, 401);
    }
    throw unauthorized("Send an API key: Authorization: Bearer mm_live_...");
  }
  const keyLimited = await checkRateLimit(c, "api", `v1-key:${auth.apiKeyId}`, { countReads: true });
  if (keyLimited) return keyLimited;
  if (c.req.method === "POST" && /\/data-moves\/exports$/.test(c.req.path)) {
    const exportLimited = await checkRateLimit(c, "auth", `v1-export:${auth.apiKeyId}`, { countReads: true });
    if (exportLimited) return exportLimited;
  }
  // MCP speaks JSON-RPC over POST; its write tools check the key's scope themselves.
  const isReadPostPreview = /\/work-imports\/preview$/.test(c.req.path) || /\/data-moves\/imports\/preview$/.test(c.req.path);
  if (auth.scope === "read" && c.req.method !== "GET" && !isMcp && !isReadPostPreview && !isSnippetRender(c.req.method, c.req.path) && !isSplitPreview(c.req.method, c.req.path) && !isAuthHookPreview(c.req.method, c.req.path)) throw new HttpError(403, "read_only_key", "This API key can only read.");
  // R36: a key with per area scopes needs the route's scope (preset "full" and "read" keys keep the check above).
  if (!isPresetScope(auth.scope) && !isMcp) {
    const sub = c.req.path.replace(/^.*?\/api\/v1(?=\/|$)/, "") || "/";
    if (c.req.method === "DELETE" && /^\/chat\/messages\/[^/]+$/.test(sub)) {
      if (!hasScope(auth.scope, "chat:write") && !hasScope(auth.scope, "chat:moderate")) return c.json(insufficientScopeBody("chat:moderate"), 403);
    } else {
      const required = routeScopeForRequest(c.req.method, sub);
      if (required !== null && (required === "full" || !hasScope(auth.scope, required))) return c.json(insufficientScopeBody(required), 403);
    }
  }
  if (auth.orgSuspended) throw new HttpError(403, "workspace_suspended", "This workspace is suspended. Contact support to review it.");
  const agentVia = c.req.header("x-multies-agent-via") ?? c.req.header("x-agent-via") ?? null;
  c.set("auth", agentVia ? { ...auth, agentVia } : auth);
  noteRequestCaller(agentVia ? { ...auth, agentVia } : auth); // AIS1: audit entries and task changes name this key or connected app (lib/request-caller.ts)
  await enforceWorkspaceBudget(c, auth.orgId);
  await next();
};

/** Agent keys act only as their agent: the workspace resources need a workspace key. */
const workspaceKeyOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if ((c.var.auth as { agentId?: string | null }).agentId) throw new HttpError(403, "agent_key_scope", "Agent keys can only use the agent endpoints (/agents, /threads, /search, /events, /mcp). Use a workspace key for this.");
  memberKeyCheck(c);
  await next();
};

/**
 * An AI agent member's key acts with the member role: it can't run the workspace's mail, agents or integrations.
 * Round 2: so does a workspace key whose maker is now a member (resolveApiKey uses the maker's current role), and
 * (Wave 1 review V6) one whose maker left the workspace.
 */
const memberKeyCheck = (c: Context<AppEnv>) => {
  if (!isWorkspaceAdminRole(c.var.auth.role)) throw new HttpError(403, "agent_member_key_scope", "A key with the member role (an agent member's key, or one whose maker is now a member or has left the workspace) works with tasks, projects, docs, chat, meetings, goals and people. Use a key an owner or admin made for this.");
};
const memberKeyReadOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "GET") memberKeyCheck(c);
  await next();
};

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

// ---------------------------------------------------------------- routes

/** Context the parent app set for a request it hands to the lazily built v1 app (see app.ts). */
export const v1ParentVars = new WeakMap<Request, { deps: AppEnv["Variables"]["deps"]; ip: string; requestId: string; log: AppEnv["Variables"]["log"] }>();

const OPENAPI_DESCRIPTION = `Manage domains, mailboxes and aliases, read mail and send it, give AI agents their own inboxes, and work with tasks, projects, docs, contacts and deals. Agent keys (created with an agent) act only as that agent: they read its threads as JSON and send within its caps and approval rules. Workspace keys can be scoped with exact permissions (${ALL_SCOPES.join(", ")}); a call outside granted scopes answers 403 insufficient_scope with the missing permission in \`required\`. The MCP server is at /api/v1/mcp, and every tool with its scope is listed at /developers/mcp. Webhooks are signed with the Standard Webhooks spec: verify with any Standard Webhooks library and your endpoint's whsec_ secret.`;
/** R46: the placeholder the built spec file carries where the server origin goes. */
export const OPENAPI_ORIGIN_PLACEHOLDER = "https://origin.invalid";
/** The v1 OpenAPI 3.1 document as JSON text for one origin (the route and the Worker build both use this). */
export function buildOpenApiText(api: { getOpenAPI31Document: (c: never) => unknown }, origin: string) {
  return JSON.stringify(api.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "Multies API",
      version: "1.0.0",
      description: OPENAPI_DESCRIPTION,
    },
    servers: [{ url: `${origin}/api/v1` }],
  } as never));
}

export function v1Routes() {
  const api = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const issues = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
        return c.json({ error: { code: "validation_failed", message: issues[0]?.message ?? "Invalid request.", details: issues } }, 422);
      }
    },
  });
  api.use("*", async (c, next) => {
    const parent = v1ParentVars.get(c.req.raw);
    if (parent) {
      c.set("deps", parent.deps);
      c.set("ip", parent.ip);
      c.set("requestId", parent.requestId);
      c.set("log", parent.log);
    }
    await next();
  });
  api.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", { type: "http", scheme: "bearer", description: "An API key from Settings, Developers. Starts with mm_live_." });

  // R40 (MB-199): the document is built once per isolate and origin and kept as text. Building it walks every
  // route schema (300 to 450 ms of CPU on production per request), far past the free plan's per request limit.
  // R46: the Worker build writes the same document as a static file (_spec/openapi-v1.json) and the Worker entry
  // serves that with the origin filled in, so production never builds it; this route is the fallback (local, tests).
  const openApiText = new Map<string, string>();
  api.get("/openapi.json", (c) => {
    const origin = new URL(c.req.url).origin;
    let text = openApiText.get(origin);
    if (!text) {
      text = buildOpenApiText(api, origin);
      if (openApiText.size >= 8) openApiText.clear();
      openApiText.set(origin, text);
    }
    return c.body(text, 200, { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" });
  });
  // R30: our own page and boot script (pinned Scalar, no inline script), see lib/api-reference-page.ts.
  api.get("/reference", (c) => c.html(apiReferenceHtml()));
  api.get("/reference.js", (c) => c.body(apiReferenceBootJs(), 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600" }));
  // The reference used to live at /api/v1/docs, which is also the docs list. A browser without a key
  // that opens the old address goes to the reference; everything else gets the list.
  api.get("/docs", async (c, next) => {
    if (!c.req.header("authorization") && (c.req.header("accept") ?? "").includes("text/html")) return c.redirect("/api/v1/reference", 301);
    await next();
  });

  // "/x/*" also matches "/x" in Hono, so one registration per resource runs the check once.
  for (const r of ["domains", "mailboxes", "aliases", "messages", "webhooks", "auth-email-hooks"]) api.use(`/${r}/*`, apiKeyAuth, workspaceKeyOnly);
  api.use("/free-address", apiKeyAuth, workspaceKeyOnly);
  for (const r of ["agents", "threads", "search", "approvals", "events", "attachments", "mcp", "tasks", "projects", "docs", "contacts", "companies", "deals", "changes", "time", "forms", "reports", "meetings", "fields", "guests", "portfolio", "chat", "templates", "goals", "key-results", "integrations", "incoming-hooks", "scheduling", "people", "agent-members"]) api.use(`/${r}/*`, apiKeyAuth);
  api.use("/tools/*", apiKeyAuth, workspaceKeyOnly); // Tools P2: developer API ("/x/*" also matches "/x")
  api.use("/work-imports/*", apiKeyAuth);
  // PRIV1b (P8): agent and agent member keys can't export or import the workspace.
  api.use("/data-moves", apiKeyAuth, workspaceKeyOnly);
  api.use("/data-moves/*", apiKeyAuth, workspaceKeyOnly);
  api.use("/epics/*", apiKeyAuth);
  api.use("/sprints/*", apiKeyAuth);
  api.use("/triage/*", apiKeyAuth);
  api.use("/invites/*", apiKeyAuth, workspaceKeyOnly); // R25 (DF-7): agent and agent member keys can't invite
  api.use("/share-links/*", apiKeyAuth, workspaceKeyOnly); // R26 (MB-87): agent and agent member keys can't share
  api.use("/inbound-keys/*", apiKeyAuth, workspaceKeyOnly); // R26 (DF-18): inbound keys
  api.use("/auth-email-settings/*", apiKeyAuth, workspaceKeyOnly); // R27: Sign-up emails settings ("/x/*" also matches "/x")
  api.use("/stats/*", apiKeyAuth); // Round 22: reply times
  api.use("/drafts/*", apiKeyAuth); // Round 22: POST /drafts/{id}/take-over
  api.use("/snippets/*", apiKeyAuth); // Round 22: saved replies
  api.use("/mail/*", apiKeyAuth); // R31: Inbox splits, mail settings, read status
  api.use("/counts/*", apiKeyAuth); // R34: unread counts ("/x/*" also matches "/x")
  api.use("/reports/*", apiKeyAuth); // R35: reports
  api.use("/blocks/*", apiKeyAuth); // R35: blocks
  api.use("/calendar/*", apiKeyAuth); // Round 23: calendar events and feed
  api.use("/workload/*", apiKeyAuth); // R24.2: workload (and /workload/capacity; "/x/*" also matches "/x")
  api.use("/automations/*", apiKeyAuth); // R24.4: automation recipes
  api.use("/workload", apiKeyAuth); // R24.2: workload
  api.use("/dashboards/*", apiKeyAuth); // R24.3: dashboards
  api.use("/views/*", apiKeyAuth); // DF-20: saved views ("/x/*" also matches "/x")
  api.use("/comments/*", apiKeyAuth); // R26 (MB-77): task comments by id
  api.use("/checklist-items/*", apiKeyAuth); // R26 (MB-85): checklist items
  api.use("/runs/*", apiKeyAuth); // R27 (DF-3 slice 2): agent runs ("/x/*" also matches "/x")
  api.use("/agent-triggers/*", apiKeyAuth); // R28 (DF-3 slice 3): agent run triggers ("/x/*" also matches "/x")
  api.use("/notifications/*", apiKeyAuth, workspaceKeyOnly); // R31: notification triage (a person's inbox)
  api.use("/catchup/*", apiKeyAuth, workspaceKeyOnly); // R31: catch-up
  api.use("/v2/*", apiKeyAuth); // Forms v2 & CRM Leads v2 date-pinned endpoints
  for (const r of ["agents", "approvals", "integrations", "incoming-hooks"]) api.use(`/${r}/*`, memberKeyReadOnly);
  // Safe retries: an Idempotency-Key header makes POST, PATCH and DELETE replay-safe.
  api.use("*", idempotency((c) => {
    const a = c.var.auth as { apiKeyId?: string } | undefined;
    return a?.apiKeyId ? `key:${a.apiKeyId}` : undefined;
  }));

  const domainOut = (d: Parameters<typeof presentDomain>[0], deps: Parameters<typeof presentDomain>[1]) => {
    const p = presentDomain(d, deps);
    return { id: p.id, name: p.name, status: p.status, createdAt: iso(p.createdAt)!, verifiedAt: iso(p.verifiedAt), lastCheckedAt: iso(p.lastCheckedAt), dkimSelector: p.dkimSelector, catchAllMailboxId: p.catchAllMailboxId, records: p.records as unknown as z.infer<typeof DnsRecord>[] };
  };
  const mailboxOut = (m: Awaited<ReturnType<typeof getMailbox>>) => ({
    id: m.id, domainId: m.domainId, address: m.address, displayName: m.displayName, quotaMb: m.quotaMb, usedBytes: m.usedBytes, status: m.status,
    type: m.personal ? "personal" as const : "shared" as const, ownerUserId: m.ownerUserId ?? null, replyTo: m.replyTo ?? null, createdAt: iso(m.createdAt)!,
  });

  api.openapi(createRoute({ method: "get", path: "/domains", tags: ["Domains"], summary: "List domains", security: secured,
    responses: { 200: json(z.object({ data: z.array(Domain) }), "The workspace's domains."), 401: errors[401] } }),
  async (c) => c.json({ data: (await listDomains(c.var.deps.db, c.var.auth.orgId)).map(({ row }) => domainOut(row, c.var.deps)) }, 200));

  api.openapi(createRoute({ method: "post", path: "/domains", tags: ["Domains"], summary: "Add a domain", description: "Adds the domain, generates its DKIM key and runs a first DNS check.", security: secured,
    request: body(z.object({ name: z.string().min(3).max(253).openapi({ example: "acme.com" }) })),
    responses: { 201: json(Domain, "The new domain with the DNS records to publish."), 401: errors[401], 422: errors[422] } }),
  async (c) => {
    const { name: raw } = c.req.valid("json");
    const { auth, deps } = c.var;
    // PRIV1b (P70): the same name rules as the app (no trailing dot, no scheme, real hostname), so "acme.io." can't sit beside "acme.io".
    const parsed = createDomainSchema.safeParse({ name: raw });
    if (!parsed.success) throw new HttpError(422, "validation_failed", parsed.error.issues[0]?.message ?? "Enter a domain like example.com");
    const { name } = parsed.data;
    const d = await createDomain(deps, auth.orgId, name);
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId || null, actorEmail: auth.email, action: "domain.added", targetType: "domain", targetId: d.id, metadata: { name: d.name, via: "api" }, ip: c.var.ip });
    await verifyDomain(deps, d);
    return c.json(domainOut(await getDomain(deps.db, auth.orgId, d.id), deps), 201);
  });

  api.openapi(createRoute({ method: "get", path: "/domains/{id}", tags: ["Domains"], summary: "Get a domain", security: secured, request: { params: IdParam },
    responses: { 200: json(Domain, "The domain."), 401: errors[401], 404: errors[404] } }),
  async (c) => c.json(domainOut(await getDomain(c.var.deps.db, c.var.auth.orgId, c.req.valid("param").id), c.var.deps), 200));

  api.openapi(createRoute({ method: "post", path: "/domains/{id}/verify", tags: ["Domains"], summary: "Check DNS now", description: "Runs live DNS lookups for MX, SPF, DKIM and DMARC and updates the status.", security: secured, request: { params: IdParam },
    responses: { 200: json(Domain, "The domain after the check."), 401: errors[401], 404: errors[404] } }),
  async (c) => {
    const { deps, auth } = c.var;
    const d = await getDomain(deps.db, auth.orgId, c.req.valid("param").id);
    await verifyDomain(deps, d);
    return c.json(domainOut(await getDomain(deps.db, auth.orgId, d.id), deps), 200);
  });

  api.openapi(createRoute({ method: "get", path: "/mailboxes", tags: ["Mailboxes"], summary: "List mailboxes", security: secured,
    responses: { 200: json(z.object({ data: z.array(Mailbox) }), "The workspace's mailboxes."), 401: errors[401] } }),
  async (c) => {
    // PRIV1b (P23, M2): like GET /api/mailboxes, a key sees only the mailboxes its person can open; personal ones
    // outside that are left out (this list is the full Mailbox shape, Reply-To included).
    const [rows, scope] = await Promise.all([listMailboxes(c.var.deps.db, c.var.auth.orgId), mailboxScope(c.var.deps.db, c.var.auth)]);
    const open = scope ? new Set(scope) : null;
    return c.json({ data: rows.filter((m) => !open || open.has(m.id)).map(mailboxOut) }, 200);
  });

  api.openapi(createRoute({ method: "post", path: "/mailboxes", tags: ["Mailboxes"], summary: "Create a mailbox", security: secured,
    request: body(z.object({
      domainId: z.string(), localPart: z.string().min(1).max(64).regex(/^[a-z0-9._+-]+$/i).openapi({ example: "hello" }),
      displayName: z.string().min(1).max(100).openapi({ example: "Acme" }), quotaMb: z.number().int().min(50).optional(),
      type: z.enum(["personal", "shared"]).optional().openapi({ description: "personal (needs ownerUserId) or shared. Default shared." }),
      ownerUserId: z.string().min(1).max(64).optional().openapi({ description: "The workspace member a personal mailbox belongs to." }),
    }).superRefine(checkMailboxOwner)),
    responses: { 201: json(Mailbox, "The new mailbox."), 401: errors[401], 404: errors[404], 422: errors[422] } }),
  async (c) => {
    const input = c.req.valid("json");
    const { auth, deps } = c.var;
    const m = await createMailbox(deps.db, auth.orgId, { ...input, localPart: input.localPart.toLowerCase() }, deps.config, { deps, userId: auth.userId, email: auth.email, ip: c.var.ip }); // PRIV1b (P37)
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId || null, actorEmail: auth.email, action: "mailbox.created", targetType: "mailbox", targetId: m.id, metadata: { address: m.address, via: "api", type: m.personal ? "personal" : "shared", ownerUserId: m.ownerUserId ?? null }, ip: c.var.ip }); // MB-8
    return c.json(mailboxOut(m), 201);
  });

  api.openapi(createRoute({ method: "post", path: "/free-address", tags: ["Mailboxes"], summary: "Take a free address",
    description: "Creates a mailbox on the shared Multies domain (for example ada.acme@multies.si), with no domain of your own. Send and receive straight away. Free addresses send to fewer people a day than your own domain.",
    security: secured,
    request: body(z.object({ localPart: z.string().min(3).max(40).openapi({ example: "ada.acme" }), displayName: z.string().max(120).optional() })),
    responses: { 201: json(Mailbox, "The new mailbox."), 401: errors[401], 404: errors[404], 422: errors[422] } }),
  async (c) => {
    const input = c.req.valid("json");
    const { auth, deps } = c.var;
    // A workspace key was made by a signed in owner or admin, so the person behind it is known.
    const m = await claimFreeAddress(deps, { ...auth, emailVerified: true }, input, { ip: c.var.ip });
    return c.json(mailboxOut(m), 201);
  });

  // MB-61 (R25): the mailbox's display name and default Reply-To.
  api.openapi(createRoute({ method: "patch", path: "/mailboxes/{id}", tags: ["Mailboxes"], summary: "Update a mailbox",
    description: "Body: { displayName?, replyTo? }. replyTo is the Reply-To every send from this mailbox carries when the send names none (POST /messages with replyTo still wins); null or \"\" clears it.",
    security: secured, request: { params: IdParam, ...body(z.object({ displayName: z.string().trim().min(1).max(100).optional(), replyTo: mailboxReplyToSchema.optional().openapi({ type: "string", example: "support@acme.com" }) })) },
    responses: { 200: json(Mailbox, "The mailbox."), 401: errors[401], 404: errors[404], 422: errors[422] } }),
  async (c) => {
    const { auth, deps } = c.var;
    const patch = c.req.valid("json");
    if (patch.displayName === undefined && patch.replyTo === undefined) throw new HttpError(422, "validation_failed", "Send displayName or replyTo.");
    const m = await updateMailbox(deps.db, auth.orgId, c.req.valid("param").id, patch, auth); // PRIV1b (P7)
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId || null, actorEmail: auth.email, action: "mailbox.updated", targetType: "mailbox", targetId: m.id, metadata: { address: m.address, ...patch, via: "api" }, ip: c.var.ip });
    return c.json(mailboxOut(m), 200);
  });

  api.openapi(createRoute({ method: "post", path: "/mailboxes/{id}/assign-owner", tags: ["Mailboxes"], summary: "Assign a shared mailbox to a person",
    description: "Converts a shared mailbox into a personal mailbox for one workspace member and removes prior team grants.",
    security: secured, request: { params: IdParam, ...body(z.object({ ownerUserId: z.string().trim().min(1).max(64) })) },
    responses: { 200: json(Mailbox, "The updated personal mailbox."), 401: errors[401], 404: errors[404], 409: errors[409], 422: errors[422] } }),
  async (c) => {
    const { auth, deps } = c.var;
    const { ownerUserId } = c.req.valid("json");
    const m = await assignMailboxOwner(deps, auth, c.req.valid("param").id, ownerUserId, c.var.ip);
    return c.json(mailboxOut(m), 200);
  });

  api.openapi(createRoute({ method: "post", path: "/mailboxes/{id}/make-shared", tags: ["Mailboxes"], summary: "Convert a personal mailbox to shared",
    description: "Converts a personal mailbox owned by the caller into a shared workspace inbox.",
    security: secured, request: { params: IdParam },
    responses: { 200: json(Mailbox, "The updated shared mailbox."), 401: errors[401], 403: errors[403], 404: errors[404], 409: errors[409] } }),
  async (c) => {
    const { auth, deps } = c.var;
    const m = await makeMailboxShared(deps, auth, c.req.valid("param").id, c.var.ip);
    return c.json(mailboxOut(m), 200);
  });

  api.openapi(createRoute({ method: "delete", path: "/mailboxes/{id}", tags: ["Mailboxes"], summary: "Delete a mailbox", description: "Deletes the mailbox and all of its mail.", security: secured, request: { params: IdParam },
    responses: { 200: json(z.object({ deleted: z.literal(true) }), "Deleted."), 401: errors[401], 404: errors[404] } }),
  async (c) => {
    const { auth, deps } = c.var;
    const id = c.req.valid("param").id;
    await assertMayDeleteMailbox(deps.db, auth.orgId, id, auth); // PRIV1b (P59): a personal mailbox only by its owner
    await assertMailboxNotHeld(deps, auth.orgId, id); // R111: a mailbox on legal hold stays
    await deprovisionMailbox(deps, auth.orgId, id);
    const m = await deleteMailbox(deps.db, auth.orgId, id, auth);
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId || null, actorEmail: auth.email, action: "mailbox.deleted", targetType: "mailbox", targetId: m.id, metadata: { address: m.address, via: "api" }, ip: c.var.ip });
    return c.json({ deleted: true as const }, 200);
  });

  api.openapi(createRoute({ method: "get", path: "/aliases", tags: ["Aliases"], summary: "List aliases", security: secured,
    responses: { 200: json(z.object({ data: z.array(Alias) }), "The workspace's aliases and forwards."), 401: errors[401] } }),
  async (c) => c.json({ data: (await listAliases(c.var.deps.db, c.var.auth.orgId)).map((a) => ({ id: a.id, domainId: a.domainId, address: a.address, destinations: a.destinations, enabled: a.enabled, createdAt: iso(a.createdAt)! })) }, 200));

  api.openapi(createRoute({ method: "post", path: "/aliases", tags: ["Aliases"], summary: "Create an alias", description: "Forwards an address to mailboxes on Multies or to outside addresses.", security: secured,
    request: body(z.object({ domainId: z.string(), localPart: z.string().min(1).max(64).regex(/^[a-z0-9._+-]+$/i).openapi({ example: "sales" }), destinations: z.array(z.string().email()).min(1).max(20) })),
    responses: { 201: json(Alias, "The new alias."), 401: errors[401], 404: errors[404], 422: errors[422] } }),
  async (c) => {
    const input = c.req.valid("json");
    const { auth, deps } = c.var;
    const a = await createAlias(deps.db, auth.orgId, { ...input, localPart: input.localPart.toLowerCase(), destinations: input.destinations.map((d) => d.toLowerCase()) }, auth.userId); // PRIV1b (P37)
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId || null, actorEmail: auth.email, action: "alias.created", targetType: "alias", targetId: a.id, metadata: { address: a.address, via: "api" }, ip: c.var.ip });
    return c.json({ id: a.id, domainId: a.domainId, address: a.address, destinations: a.destinations, enabled: a.enabled, createdAt: iso(a.createdAt)! }, 201);
  });

  api.openapi(createRoute({ method: "delete", path: "/aliases/{id}", tags: ["Aliases"], summary: "Delete an alias", security: secured, request: { params: IdParam },
    responses: { 200: json(z.object({ deleted: z.literal(true) }), "Deleted."), 401: errors[401], 404: errors[404] } }),
  async (c) => {
    const { auth, deps } = c.var;
    await deleteAlias(deps.db, auth.orgId, c.req.valid("param").id);
    return c.json({ deleted: true as const }, 200);
  });

  api.openapi(createRoute({ method: "get", path: "/messages", tags: ["Messages"], summary: "List messages", description: "Newest first. Pass `cursor` from the previous page to get the next one.", security: secured,
    request: { query: z.object({
      mailboxId: z.string().optional(), folder: Folder.optional(), search: z.string().max(200).optional(),
      cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
      split: z.string().max(64).regex(/^[A-Za-z0-9_-]+$/).optional().openapi({ description: "An Inbox tab with folder=inbox: important, other, or one of your split ids (GET /mail/splits)." }),
    }) },
    responses: { 200: json(z.object({ data: z.array(MessageSummary), nextCursor: z.string().nullable() }), "A page of messages."), 401: errors[401], 404: errors[404], 422: errors[422] } }),
  async (c) => {
    const { split, ...q } = c.req.valid("query");
    const { splitCond } = await import("../services/mail/splits");
    const split_ = split && q.folder === "inbox" && !q.search ? await splitCond(c.var.deps, c.var.auth as unknown as Parameters<typeof splitCond>[1], split) : undefined;
    // AIS1 (row 32): a key's text search never matches the platform's own mail (a search is an oracle on the text).
    const systemFrom = c.var.deps.config.systemFrom.address;
    const extra = q.search?.trim() ? and(split_, sql`not ${withheldSql(systemFrom)}`) : split_;
    // PRIV1a (MB-366): the same mailbox rule as the app. Round 2: a workspace key opens team mailboxes only, never its maker's personal ones.
    const scope = await scopeOf(c.var.deps, c.var.auth as unknown as SuiteActor);
    const r = await listMessages(c.var.deps.db, c.var.auth.orgId, { ...q, extra, scope });
    // AIS1: a preview stored before the fix may still hold part of a link; the platform's mail shows the notice instead.
    return c.json({ data: r.messages.map((m) => ({ ...m, ...(isWithheld(undefined, m.from.address, systemFrom) ? { snippet: WITHHELD_TEXT.slice(0, 200) } : {}), date: iso(m.date)! })) as z.infer<typeof MessageSummary>[], nextCursor: r.nextCursor }, 200);
  });

  api.openapi(createRoute({ method: "get", path: "/messages/{id}", tags: ["Messages"], summary: "Get a message", security: secured, request: { params: IdParam },
    responses: { 200: json(Message, "The full message."), 401: errors[401], 404: errors[404] } }),
  async (c) => {
    const { deps, auth } = c.var;
    const m = await getMessage(deps.db, auth.orgId, c.req.valid("param").id, await scopeOf(deps, auth as unknown as SuiteActor));
    await logMailboxOpen(deps, auth, m.mailboxId, "opened_thread", m.threadId);
    const found = (await getThread(deps.db, auth.orgId, m)).find((x) => x.id === m.id)!;
    // AIS1 (row 32): a key never gets the text, html, codes or links of the platform's own mail.
    const full = withheldRow(m, deps.config.systemFrom.address) ? withheldView(found) : found;
    return c.json({ ...full, date: iso(full.date)! } as z.infer<typeof Message>, 200);
  });

  api.openapi(createRoute({ method: "post", path: "/messages", tags: ["Messages"], summary: "Send a message", description: "Sends from one of your mailboxes. The domain must be verified. Counts toward the plan's daily sending limit. An agent's inbox sends only through its agent (`POST /agents/{id}/send`), so its approval rule, daily cap and allowed recipients apply: naming one here answers 403 `agent_inbox`.", security: secured,
    request: body(SendRequest),
    responses: { 200: json(SendResult, "Where each recipient's copy went."), 401: errors[401], 403: { description: "`agent_inbox`: that mailbox is an agent's inbox; send as the agent. Also a key without the right scope.", content: { "application/json": { schema: ErrorSchema } } }, 404: errors[404], 422: errors[422] } }),
  async (c) => {
    const input = c.req.valid("json");
    const { auth, deps } = c.var;
    const mailboxId = input.mailboxId ?? (input.from ? (await deps.db.select({ id: mailboxes.id }).from(mailboxes).where(and(eq(mailboxes.orgId, auth.orgId), eq(mailboxes.address, input.from.toLowerCase()))).get())?.id : undefined);
    if (!mailboxId) throw new HttpError(422, "validation_failed", input.from ? `${input.from} isn't a mailbox in this workspace.` : "Pass mailboxId or from.");
    const result = await sendMessage(deps, auth, { ...input, mailboxId, to: input.to.map((a) => a.toLowerCase()), cc: input.cc?.map((a) => a.toLowerCase()), bcc: input.bcc?.map((a) => a.toLowerCase()) });
    return c.json(result, 200);
  });

  api.openapi(createRoute({ method: "get", path: "/webhooks", tags: ["Webhooks"], summary: "List webhook endpoints", security: secured,
    responses: { 200: json(z.object({ data: z.array(WebhookEndpoint) }), "Endpoints."), 401: errors[401] } }),
  async (c) => c.json({ data: (await listEndpoints(c.var.deps, c.var.auth.orgId)).map((e) => ({ ...e, createdAt: iso(e.createdAt)! })) }, 200));

  api.openapi(createRoute({ method: "post", path: "/webhooks", tags: ["Webhooks"], summary: "Add a webhook endpoint", description: `Events: ${WEBHOOK_EVENTS.join(", ")}, or "*" for all. The response carries the signing secret once.`, security: secured,
    request: body(z.object({ url: z.string().url().openapi({ example: "https://example.com/webhooks/multies" }), events: z.array(z.enum([...WEBHOOK_EVENTS, "*"])).min(1), description: z.string().max(200).optional() })),
    // An illustrative value for the docs page, not a real secret.
    // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
    responses: { 201: json(WebhookEndpoint.extend({ secret: z.string().openapi({ example: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw" }) }), "The endpoint and its signing secret."), 401: errors[401], 422: errors[422] } }),
  async (c) => {
    const { auth, deps } = c.var;
    if ((auth as { agentId?: string | null }).agentId) throw new HttpError(403, "agent_key_scope", "Agent API keys cannot create webhook endpoints.");
    const out = await createEndpoint(deps, auth.orgId, c.req.valid("json"), {
      ...(await idempotentCreate(c.req.raw, "whe")), // R53 (MB-239): same id on a retry
      awaitingApproval: !isPersonSession(auth),
    });
    return c.json({ ...out.endpoint, createdAt: iso(out.endpoint.createdAt)!, secret: out.secret }, 201);
  });

  api.openapi(createRoute({ method: "delete", path: "/webhooks/{id}", tags: ["Webhooks"], summary: "Delete a webhook endpoint", security: secured, request: { params: IdParam },
    responses: { 200: json(z.object({ deleted: z.literal(true) }), "Deleted."), 401: errors[401], 404: errors[404] } }),
  async (c) => {
    await deleteEndpoint(c.var.deps, c.var.auth.orgId, c.req.valid("param").id);
    return c.json({ deleted: true as const }, 200);
  });

  registerAgentRoutes(api);
  registerAuthHookRoutes(api);
  registerR24DocRoutes(api); // R24.5: docs tree and backlinks (before /docs/{id})
  registerDocVersionV1Routes(api); // R39: page history
  registerR26CommentRoutes(api); // R26 (MB-77): read back, edit and delete comments and chat messages
  registerSuiteRoutes(api);
  registerFormsR31Routes(api); // R31: form logic and results (before /forms/{id})
  registerSuiteR7Routes(api);
  registerSuiteR8Routes(api);
  registerSuiteR10Routes(api);
  registerSuiteR11Routes(api);
  registerTriageRoutes(api);
  registerThreadCommentRoutes(api); // Round 22: internal notes on threads
  registerR22AssignRoutes(api);
  registerSnippetRoutes(api); // Round 22: saved replies
  registerMailR31Routes(api); // R31: Inbox splits, mail settings, read status
  registerMailR32Routes(api); // R32: POST /mail/messages/bulk
  registerMeetingNotesRoutes(api); // Round 23: meeting notes and action items
  registerMeetingLiveV1Routes(api); // R31: summary so far
  registerMeetingLobbyV1Routes(api); // R32: waiting room
  registerCalendarRoutes(api); // Round 23: calendar events and feed
  registerWorkImportRoutes(api);
  registerDataMoveRoutes(api); // R38 move your data
  registerR21Routes(api, apiKeyAuth);
  registerEpicRoutes(api);
  registerTaskBulkRoutes(api);
  registerPeopleRoutes(api);
  registerInviteRoutes(api); // R25 (DF-7): invite members with a workspace key
  registerAgentMemberR26Routes(api); // R26 (DF-3): list, edit and pause agent members
  registerShareLinkRoutes(api); // R26 (MB-87): read only share links
  registerInboundKeyRoutes(api); // R26 (DF-18): inbound keys for the Email Worker
  registerChecklistRoutes(api); // R26 (MB-85): checklists inside tasks
  registerAgentRunRoutes(api); // R27 (DF-3 slice 2): agent runs on tasks
  registerTriageR31Routes(api); // R31: notification triage and catch-up
  registerCountsR34Routes(api); // R34: unread counts for badges
  registerReportsR35Routes(api); // R35: reports and blocks
  registerTriageR32Routes(api); // R32: task triage actions
  registerToolsV1Routes(api); // Tools P2: developer API (flag api, scope tools)
  registerAgentTriggerRoutes(api); // R28 (DF-3 slice 3): triggers and GET /agents/me/runs
  registerTeardownR27Routes(api); // R27 teardown: task watchers, duplicate
  registerSprintRoutes(api);
  registerPresenceRoutes(api);
  registerRecordingRoutes(api);
  registerCallRoutes(api); // Round 23: call presence
  registerWorkloadRoutes(api); // R24.2: workload
  registerSavedViewRoutes(api); // DF-20: saved views
  registerBoardRoutes(api); // R34 (MB-186): swimlanes and WIP limits
  registerAutomationRecipeRoutes(api); // R24.4: automation recipes
  registerDashboardRoutes(api); // R24.3: dashboards
  registerFormulaRoutes(api); // R24.1: formula and rollup fields
  registerMcpRoute(api);
  api.route("/", v1FormsCrmRoutes());
  return api;
}
