import { mnetRoutes } from "./routes/mnet";
import { aiControlRoutes } from "./routes/ai-control"; // MPLAT-32
import { productAnalyticsRoutes } from "./routes/product-analytics";
import { marketingFunnelRoutes } from "./routes/marketing-funnel";
import { productAnalyticsActions } from "./services/product-analytics";
import { docsMarkdown, DOCS_MD_PATHS, llmsFullTxt, llmsTxt, MCP_TOOLS_MD_PATH, versionJson } from "./routes/web-meta-r32";
import { crmRoutes } from "./routes/crm-r94"; // R94: CRM timeline
import { mapsRoutes } from "./routes/maps-r115"; // R115: maps
import { recordWorkspaceWrites, runMetered } from "./services/workspace-budget";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { isD1LimitError, READ_ONLY_BODY } from "./lib/d1-limit";
import { busyBody, d1BusyKind } from "./lib/d1-busy";
import { noteD1LimitHit, writeBudget } from "./services/write-budget";
import { publicHealth } from "./services/health"; // QUAL1 (audit row 36)
import { API_CSP, CAMPAIGN_PUBLIC_CSP, EMBED_FORM_PATH, PRIVATE_PAGE_PATH, appCsp, docsCsp, frameableCsp, isHttps, securityHeaders, snapShareCsp } from "./lib/security-headers";
import { installCspReport } from "./routes/csp-report-r30";
import { installMonitoringTunnel } from "./routes/monitoring-tunnel-pol3";
import type { AppEnv, Deps } from "./context";
import { HttpError, isNoValuesToSet, nothingToChange, zodToHttp } from "./lib/errors";
import { CLIENT_IP_HEADER, clientIp, csrfGuard, requireAuth, stripClientIpHeader } from "./middleware";
import { jsonLogger, requestIdFrom } from "./lib/logger";
import { verifySessionCookieToken } from "./lib/crypto";
import { runWithRequestCaller } from "./lib/request-caller";
import { rateLimit } from "./lib/rate-limit";
import { accountRoutes } from "./routes/account";
import { appFeedbackRoutes } from "./routes/app-feedback";
import { contactFormRoutes } from "./routes/contact";
import { adminRoutes } from "./routes/admin";
import { appConfigRoutes } from "./routes/app-config-r29b";
import { authFor } from "./auth";
import { clearAuthCache, forgetCachedAuth, resolveAuthFor } from "./auth/guards";
import { forgetProjectCounts } from "./services/suite/tasks";
import { forgetOrgCache } from "./services/plans";
import { clientFlags, featureOn, featureVariesByWorkspace, loadFlagOverridesSafe, publicClientFlags } from "./services/console/flags"; // OPS1 feature flags
import { flagOn, formsPlusAnywhere, formsPlusForEmbed } from "./services/console/flag-gate";
import { publicAnnouncement } from "./services/console/announcements"; // OPS1 announcements
import { forgetUserCaches } from "./lib/isolate-cache";
import { APIError } from "better-auth/api";
import { domainRoutes } from "./routes/domains";
import { aliasRoutes, mailboxRoutes } from "./routes/addresses";
import { freeAddressRoutes } from "./routes/free-address";
import { toolsRoutes } from "./routes/tools";
import { activeToolFeatures } from "./services/tools/features"; // Tools P2: "index" only with INDEX_DB
import { toolsEditorsRoutes } from "./routes/tools-editors"; // Tools P2: editors
import { toolsAiRoutes } from "./routes/tools-ai"; // Tools P2: AI documents
import { askRoutes } from "./routes/ask-r110"; // R110: Ask across the workspace
import { aiTrustRoutes } from "./routes/ai-trust-td1"; // TD1: AI trust controls
import { crmTd10Routes } from "./routes/crm-td10"; // TD10: CRM suggestions, saved analyses, shortcut switch
import { vaultRoutes } from "./routes/vault-r128"; // R128: team password vault
import { peopleRoutes } from "./routes/people-r126"; // R126: staff, onboarding, assets
import { companyLobbyRoutes, teamSpacesRoutes } from "./routes/team-spaces"; // Wave K: Team Spaces + Company Lobby
import { meetingRoomRoutes, publicMeetingRoomRoutes } from "./routes/meeting-rooms"; // Wave K: fixed meeting rooms
import { mentionsRoutes } from "./routes/mentions-td5"; // TD5: record mentions and References
import { oneInboxRoutes } from "./routes/one-inbox-td6"; // TD6: One inbox
import { teamAiRoutes } from "./routes/teamai-td8"; // TD8: Team AI
import { passkeyDes1Routes } from "./routes/passkeys-des1"; // DES1
import { mailMergeUnsubscribeRoutes, toolsAutomationRoutes } from "./routes/tools-automation"; // Tools P2: automation
import { campaignPublicRoutes, campaignRoutes } from "./routes/campaigns-r109"; // R109: lists, newsletters, journeys
import { sharePublicRoutes, toolsShareRoutes } from "./routes/tools-share";
import { portalPublicRoutes, portalRoutes } from "./routes/client-portal"; // R120
import { itemCommentRoutes } from "./routes/portal-td9"; // TD9
import { mailArchiveRoutes } from "./routes/mail-archive-r111"; // R111
import { requestPublicRoutes, secretPublicRoutes, toolsRequestRoutes, toolsSecretRoutes } from "./routes/secure-share"; // R88 // Tools P2: share links
import { bioPublicRoutes, linkPublicRoutes, linksRoutes } from "./routes/links"; // R87: Links in Tools
import { COMMENTS_JS, COMMENTS_JS_HEADERS, sitePublicRoutes, sitesRoutes } from "./routes/sites"; // R123: Sites
import { BLOG_JS, BLOG_JS_HEADERS, blogPublicRoutes, blogRoutes } from "./routes/blog-r124"; // R124: blog with newsletter
import { bookingPlusRoutes, bookingPublicRoutes } from "./routes/booking-plus"; // R92
import { formsPlusRoutes, formsPublicRoutes } from "./routes/forms-plus"; // R93
import { formsTd7PublicRoutes, formsTd7Routes } from "./routes/forms-td7"; // TD7
import { formsV2PublicRoutes, formsV2Routes } from "./routes/forms-v2"; // Forms v2
import { registerFormWebhookJob } from "./services/forms/webhooks";
import { registerFormNotificationJob } from "./services/forms/notifications";
import { crmLeadsPublicRoutes, crmLeadsRoutes } from "./routes/crm-leads"; // CRM Leads v2
import { registerLeadEscalationJob } from "./services/crm/assignment";
import { registerContactReminderJob } from "./services/crm/follow-up";
import { registerAsyncWhatsAppLeadJob } from "./services/crm/adapters";
import { crmEngageRoutes, crmTrackedPublicRoutes } from "./routes/crm-engage"; // CRM Engagement v2
import { crmAnalyticsRoutes } from "./routes/crm-analytics"; // CRM Revenue Analytics & Territory Map
import { registerSequenceStepJob } from "./services/crm/sequences";
import { dataRequestPublicRoutes, dataRequestRoutes, reportPublicRoutes, reportingRoutes } from "./routes/reporting-r112"; // R112
import { FORMS_EMBED_HEADERS, FORMS_EMBED_JS } from "./routes/forms-embed-script"; // R93
import { esignPublicRoutes, toolsEsignRoutes } from "./routes/tools-esign"; // Tools P2: e-sign
import { attachmentIndexRoutes } from "./routes/attachment-index"; // Tools P2: attachment index and smart folders
import { connectionRoutes } from "./routes/connections";
import { deleteAccountCallbackRoutes, directSocialRoutes, directWebhookRoutes } from "./routes/direct-social"; // R83
import { appConnectionRoutes, socialRoutes } from "./routes/integrations"; // R80C: Connections hub and social posts
import { fxRoutes } from "./routes/fx";
import { orgRoutes } from "./routes/org";
import { ssoPublicRoutes } from "./routes/sso";
import { scimRoutes } from "./routes/scim";
import { brandingRoutes } from "./routes/branding"; // R77
import { mailRoutes } from "./routes/mail";
import { inboundKeyRoutes, inboundWebhookRoutes } from "./routes/inbound";
import { deliveryRoutes } from "./routes/deliveries";
import { dashboardRoutes } from "./routes/dashboard";
import { homeWidgetsRoutes } from "./routes/home-widgets-r131"; // R131
import { toursRoutes } from "./routes/tours-r130"; // R130
import { PLANS } from "@/shared/plans";
import { inviteRoutes, teamRoutes } from "./routes/team";
import { billingRoutes, providerWebhookRoutes } from "./routes/billing";
import { mailAccessRoutes, mailAutoconfigRoutes } from "./routes/mail-access";
import { mailScheduleRoutes } from "./routes/mail-schedules";
import { epicRoutes } from "./routes/suite-r21-types";
import { sprintRoutes } from "./routes/sprints";
import { shareLinkRoutes, sharePageRoutes } from "./routes/share-links"; // R26 (MB-87): share links
import { dashboardsPlusRoutes, dashboardsPublicRoutes } from "./routes/dashboards-r91"; // R91: dashboards plus
import { myDayRoutes, timesheetRoutes } from "./routes/tasks-plus-r95"; // R95: tasks plus
import { contractsRoutes } from "./routes/contracts-r108"; // R108: contracts
import { workloadRoutes } from "./routes/workload";
import { automationRecipeRoutes } from "./routes/automation-recipes";
import { flowRoutes } from "./routes/flows";
import { docTreeRoutes, guestDocTreeRoutes, taskBacklinkRoutes } from "./routes/doc-tree";
import { docVersionRoutes } from "./routes/doc-versions-r39"; // R39: page history
import { savedDashboardRoutes } from "./routes/dashboards";
import { computedRoutes } from "./routes/computed";
import { triageRoutes } from "./routes/triage";
import { threadCommentRoutes } from "./routes/thread-comments";
import { bridgeWebhookRoutes, channelRoutes, metaWebhookRoutes } from "./routes/channels"; // C1: chat channels + bridge
import { checklistItemRoutes, checklistTaskRoutes, guestChecklistRoutes } from "./routes/checklists"; // R26 (MB-85)
import { agentRunRoutes, agentRunTaskRoutes } from "./routes/agent-runs-r27"; // R27 (DF-3 slice 2)
import { catchupRoutes } from "./routes/catchup-r31"; // R31: catch-up
import { agentTriggerHookRoutes, agentTriggerRoutes } from "./routes/agent-triggers-r28"; // R28 (DF-3 slice 3)
import { taskTeardownRoutes } from "./routes/task-teardown-r27"; // R27 teardown: watchers, duplicate
import { mailSnippetRoutes } from "./routes/mail-snippets";
import { countsRoutes } from "./routes/counts-r34"; // R34
import { navMenuRoutes } from "./routes/nav-menu-r121"; // R121
import { installMobileWebLink } from "./auth/mobile-web-link"; // MH1
import { mailPrefRoutes, mailReadStatusRoutes, mailSplitRoutes, openPixelRoutes } from "./routes/mail-splits-r31";
import { mailLabelRoutes, mailRuleRoutes } from "./routes/mail-rules-r85";
import { meetingNotesRoutes } from "./routes/meeting-notes";
import { meetingTd3Routes } from "./routes/meeting-td3"; // TD3
import { meetingLiveRoutes, publicMeetingLiveRoutes } from "./routes/meeting-live-r31";
import { meetingLobbyRoutes, publicMeetingLobbyRoutes } from "./routes/meeting-lobby-r32";
import { publicWebinarRoutes, webinarRoutes } from "./routes/webinar-r114"; // R114: webinar mode
import { calendarFeedRoutes, calendarRoutes } from "./routes/calendar-sync";
import { davRoutes, davSettingsRoutes, davWellKnown } from "./routes/dav"; // R99
import { threadStateRoutes } from "./routes/thread-state";
import { threadCollabRoutes } from "./routes/thread-collab";
import { taskBulkRoutes } from "./routes/tasks-bulk";
import { developerRoutes } from "./routes/developer";
import { oauthRoutes, oauthWellKnownRoutes } from "./routes/oauth";
import { v1ParentVars, v1Routes } from "./routes/v1";
import { agentRoutes, approvalRoutes } from "./routes/agents";
import { aiRoutes } from "./routes/ai";
import { webPushRoutes } from "./routes/web-push-r32";
import { automationRoutes, changeRoutes, companyRoutes, contactRoutes, dealRoutes, docRoutes, notificationRoutes, projectRoutes, pushRoutes, taskRoutes } from "./routes/suite";
import { invoicePublicRoutes, invoiceRoutes } from "./routes/invoices"; // R105
import { expenseRoutes } from "./routes/expenses"; // R106
import { billTimeRoutes } from "./routes/bill-time-td4"; // TD4
import { tableRoutes } from "./routes/tables-r125"; // R125
import { courseRoutes } from "./routes/courses-r129"; // R129
import { importRoutes, importRunnerRoutes, integrationRoutes } from "./routes/imports";
import { workImportRoutes } from "./routes/work-imports";
import { workSyncRoutes } from "./routes/work-sync";
import { dataMoveDownloadRoutes, dataMoveRoutes } from "./routes/data-moves";
import { publicStatus, systemStatus, uptimeHistory } from "./services/status";
import { deliverabilityRoutes, resendWebhookRoutes } from "./routes/deliverability";
import { authHookWebhookRoutes } from "./routes/auth-hooks";
import { SECURITY_EMAIL } from "@/shared/trust";
import { authEmailSettingsRoutes } from "./routes/auth-email-settings-r27";
import { formRoutes, meetingRoutes, publicRoutes, reportRoutes, timeRoutes } from "./routes/suite-r7";
import { formResultsRoutes } from "./routes/forms-r31";
import { formsTd2PublicRoutes, formsTd2Routes } from "./routes/forms-td2"; // TD2
import { helpdeskRoutes, surveyRoutes, widgetRoutes, WIDGET_JS_HEADERS } from "./routes/helpdesk"; // R119
import { helpCenterRoutes, helpPublicRoutes } from "./routes/help-center"; // R122
import { docsPlusRoutes } from "./routes/docs-plus"; // R103
import { WIDGET_JS } from "./routes/widget-script"; // R119
import { meetingRecordingRoutes } from "./routes/meeting-recordings";
import { chatPlusRoutes, guestChatPlusRoutes } from "./routes/chat-plus-r96";
import { driveRoutes } from "./routes/drive-r101"; // R101
import { docInboxRoutes } from "./routes/doc-inbox-r102"; // R102
import { checkRoutes } from "./routes/check";
import { guestSearchRoutes, myWorkRoutes, searchRoutes } from "./routes/search";
import { fieldRoutes, fileRoutes, guestAdminRoutes, guestRoutes, portfolioRoutes } from "./routes/suite-r8";
import { docImageRoutes } from "./routes/doc-images-r32"; // R32: images in docs
import { imageLinkRoutes, toolsC2Routes } from "./routes/tools-c2-r100b"; // R100b: link preview and image links
import { installHttpCache } from "./lib/http-cache";
import { hostSessionCookie } from "./lib/host-cookie";
import { authErrorPageCode, authErrorRedirectUrl, errorCodeOf, isAuthNavigation } from "./lib/auth-redirect"; // R41 MB-222
import { adminReportsRoutes, blocksRoutes, reportsRoutes } from "./routes/reports-r35"; // R35

/** Builds the HTTP API. Runtime-agnostic: Node and Workers entries both call this. */
/** Presence heartbeats and leaves (round 22): memory only, never a D1 write. */
export const PRESENCE_PATH = /^\/api\/threads\/[^/]+\/presence(\/leave)?$/;

/**
 * R34: on local E2E servers only (E2E_LOCAL_RATE_KEYS, refused in production) a request with no client address
 * gets an address key of its own, so the per address limits (auth, demo, contact, checks) do not all share one
 * "unknown" counter and trip late in a long run. Everywhere else the address is used as read.
 */
export function requestIp(ip: string, localAddresslessUnlimited?: boolean): string {
  // W4: since Wave 1 a Node request with no forwarded header is keyed by its socket address, so on a local E2E server
  // every browser request is 127.0.0.1 (or ::1): on such servers only, a loopback address counts as addressless too.
  return localAddresslessUnlimited && (ip === "unknown" || LOOPBACK.test(ip)) ? `unknown:${crypto.randomUUID()}` : ip;
}
const LOOPBACK = /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$|^::1$/i;

/** Writes that can change another person's access or end their sessions (R40 sec). */
const ACCESS_WRITE = /^\/api\/(team|org|admin|console|invites|account|scim|passkeys|sso)(\/|$)|^\/api\/auth\/(revoke|change-password|reset-password|organization|admin|two-factor|delete-user)/;

/** OPS1: the operator routes (console and the older /api/admin), which never charge the operator's own workspace. */
const isOperatorPath = (p: string) => p === "/api/console" || p.startsWith("/api/console/") || p === "/api/admin" || p.startsWith("/api/admin/");

/** R45 (MB-199): per app, builds the lazily made public API now. Used by the Worker at isolate startup only. */
export const appPrebuild = new WeakMap<object, () => void>();

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();
  const notFoundHandler = (c: Context<AppEnv>) => (c.req.path.startsWith("/api/") ? c.json({ error: { code: "not_found", message: "No such endpoint." } }, 404) : c.text("Not found", 404));
  const errorHandler = (err: Error, c: Context<AppEnv>) => {
    if (err instanceof HTTPException) return err.getResponse();
    if (err instanceof HttpError) {
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
    }
    if (err instanceof ZodError) {
      const e = zodToHttp(err);
      return c.json({ error: { code: e.code, message: e.message, details: e.details } }, e.status);
    }
    if (err instanceof APIError) {
      // Better Auth errors raised from server-side calls (team routes and similar).
      const body = (err.body ?? {}) as { code?: string; message?: string };
      const code = body.code === "PLAN_LIMIT" ? "plan_limit" : (body.code ?? "error").toLowerCase();
      return c.json({ error: { code, message: body.message ?? err.message } }, err.statusCode as 400);
    }
    if (isD1LimitError(err)) {
      console.warn("[api] database daily limit reached", c.req.method, c.req.path);
      noteD1LimitHit(); // R32: deferrable writes stop for the rest of the UTC day in this isolate
      // A browser landing on a sign in callback gets the sign in page with the read only notice, not raw JSON.
      if (c.req.method === "GET" && c.req.path.startsWith("/api/auth/") && (c.req.header("accept") ?? "").includes("text/html")) {
        return c.redirect("/login?error=read_only", 302);
      }
      return c.json(READ_ONLY_BODY, 503, { "retry-after": "600" });
    }
    if (isNoValuesToSet(err)) {
      // MB-368 (Sentry MYMAIL-API-1Y): an update with nothing in it is the caller's mistake, never a 500. The known
      // routes refuse it first; this catches any other route that still reaches the database with an empty update.
      (c.var.log ?? deps.log)?.warn("empty_update", { method: c.req.method, path: c.req.path });
      const e = nothingToChange();
      return c.json({ error: { code: e.code, message: e.message } }, 422);
    }
    const busy = d1BusyKind(err); // R28: an export, an overload or a lost connection is a wait, not a bug
    if (busy) {
      (c.var.log ?? deps.log)?.warn("database_busy", { method: c.req.method, path: c.req.path, reason: busy.kind, error: err.message.slice(0, 200) });
      return c.json(busyBody(busy.kind), 503, { "retry-after": String(busy.retryAfter) });
    }
    console.error("[api] unhandled", err);
    const eventId = deps.reportError?.(err, { method: c.req.method, path: c.req.path });
    return c.json({ error: { code: "internal", message: "Something went wrong on our side.", ...(eventId ? { details: { eventId } } : {}) } }, 500);
  };

  // Wave 1 review V10: first of all, a client can't hand Better Auth its own address (x-multies-client-ip).
  app.use("*", stripClientIpHeader);
  // TD8 Team AI: a request that queued an assistant run (a chat question, a new task, a form response) runs it after
  // the response, so answers land in seconds; the cron pass picks up anything left. Nothing happens with the flag off.
  app.use("/api/*", async (c, next) => {
    await next();
    // OPS1 feature flags: on for the platform or for some workspace (only workspaces with it on queue a run).
    if (!featureOn(deps, "teamaiTd8") && !featureVariesByWorkspace(deps, "teamaiTd8")) return;
    const { takePending, drainPending } = await import("./services/teamai-td8");
    const orgs = takePending();
    if (!orgs.length) return;
    const work = drainPending(deps, orgs).catch((err: unknown) => { deps.reportError?.(err, { where: "teamai.drain" }); });
    try { c.executionCtx.waitUntil(work); } catch { if (deps.config.mode === "production") void work; else await work; }
  });
  // R31: the session cookie travels as __Host-mymail.session_token in production (dual read of the old name).
  app.use("*", hostSessionCookie(deps.config.mode === "production"));
  // R40 (MB-199): any write and any sign in route (sign out, confirming an address) drops the in-isolate copy of this cookie's session first.
  app.use("/api/*", async (c, next) => {
    const write = c.req.method !== "GET" && c.req.method !== "HEAD";
    if (write || c.req.path.startsWith("/api/auth/")) forgetCachedAuth(c.req.raw.headers);
    // R40 sec: a write that can change someone else's access (removing a member, a role change, revoking sessions,
    // a password reset) empties this isolate's whole copy, so that person's next read here sees it at once.
    if (write && ACCESS_WRITE.test(c.req.path)) clearAuthCache();
    await next();
    // R40 D1 reads: a write to the workspace drops its cached project counts (services/suite/tasks.ts).
    // Mnet control's service calls (sessionless, every minute) write only Mnet rows, which nothing caches, so they
    // must not empty every workspace's cached copy in this isolate.
    if (write && !c.req.path.startsWith("/api/mnet/service/")) {
      forgetProjectCounts(c.var.auth?.orgId);
      // R40 deploy 3: and its cached workspace row and plan. A write with no session (a billing webhook, an
      // operator call) drops every workspace's copy in this isolate.
      forgetOrgCache(c.var.auth?.orgId);
      // R41: and this person's per isolate copies (preferences, mail tabs); every copy when there is no session.
      forgetUserCaches(c.var.auth?.userId);
    }
  });
  const rootLog = deps.log ?? jsonLogger({ service: "mymail-api", release: deps.config.release, env: deps.config.sentry.environment });
  app.use("*", async (c, next) => {
    const started = Date.now();
    const requestId = requestIdFrom(c.req.raw.headers);
    const log = "child" in rootLog ? (rootLog as ReturnType<typeof jsonLogger>).child({ requestId }) : rootLog;
    c.set("deps", deps);
    c.set("ip", requestIp(clientIp(c), deps.config.auth.localAddresslessUnlimited));
    c.set("requestId", requestId);
    c.set("log", log);
    // AIS1: audit entries and task changes made in this request carry its IP and who called (lib/request-caller.ts).
    await runWithRequestCaller(c.var.ip, next);
    c.res.headers.set("x-request-id", requestId);
    // One access line per API request. No query strings (they can carry tokens) and no bodies.
    // R112: anonymous reports write no access line at all (not even the path and status).
    if (c.req.path.startsWith("/api/") && c.req.path !== "/api/health" && !c.req.path.startsWith("/api/pub/report/")) {
      const status = c.res.status;
      const fields = { method: c.req.method, path: c.req.routePath && c.req.routePath !== "/*" ? c.req.routePath : c.req.path, status, ms: Date.now() - started, user: c.var.auth?.userId ?? c.var.logUser?.userId, org: c.var.auth?.orgId ?? c.var.logUser?.orgId ?? undefined };
      // R40 deploy 3 (free plan CPU): a successful read writes no access line in production; the platform's own
      // request log already has it, and building and printing the JSON line cost CPU on every page load.
      const quietRead = status < 400 && (c.req.method === "GET" || c.req.method === "HEAD") && deps.config.mode === "production";
      if (status >= 500) log.error("request", fields); else if (status >= 400) log.warn("request", fields); else if (!quietRead) log.info("request", fields);
    }
  });
  // OPS1 feature flags: the operator overrides (services/console/flags.ts), read at most once per isolate per 60
  // seconds, so featureOn below answers from memory. Never fails a request: on an error the env defaults stand.
  app.use("/api/*", async (c, next) => {
    await loadFlagOverridesSafe({ ...deps, log: c.var.log });
    await next();
  });
  const hsts = isHttps(deps.config.appUrl);
  const apiHeaders = securityHeaders({ csp: API_CSP, hsts });
  const campaignPublicHeaders = securityHeaders({ csp: CAMPAIGN_PUBLIC_CSP, hsts }); // R109: its pages post their own forms
  const docsHeaders = securityHeaders({ csp: docsCsp(), hsts });
  const snapHeaders = securityHeaders({ csp: snapShareCsp(), hsts }); // R132: Snapchat share page
  // Pages served by this app (the Node server serves the SPA too) get the page policy.
  // F13: no outside script host on any page (the analytics beacon host from R67 is gone; the zone injects no beacon).
  const cspBase = { appUrl: deps.config.appUrl, livekitUrl: deps.config.meetings?.url };
  const pageHeaders = securityHeaders({ csp: appCsp(cspBase), hsts });
  const formPageHeaders = securityHeaders({ csp: appCsp(cspBase), hsts });
  const privatePageHeaders = { ...securityHeaders({ csp: appCsp({ ...cspBase, anonymous: true }), hsts }), "referrer-policy": "no-referrer" }; // R112
  app.use("*", async (c, next) => {
    await next();
    const p = c.req.path;
    if (p === "/widget.js" || p === "/forms-embed.js") return; // R119 chat script, R93 form bubble: load on other sites (own headers)
    const set = p === "/share/snapchat" && deps.config.socialP3R132 ? snapHeaders : p === "/api/v1/reference" ? docsHeaders : p.startsWith("/api/campaign-public/") ? campaignPublicHeaders : p.startsWith("/api/") || p.startsWith("/.well-known/") || p.toLowerCase().startsWith("/autodiscover/") ? apiHeaders : p.startsWith("/f/") ? formPageHeaders : PRIVATE_PAGE_PATH.test(p) ? privatePageHeaders : pageHeaders;
    for (const [k, v] of Object.entries(set)) c.res.headers.set(k, v);
    if (p === "/auth/mobile/web") { c.res.headers.set("referrer-policy", "no-referrer"); c.res.headers.set("cache-control", "no-store"); c.res.headers.set("content-security-policy", apiHeaders["content-security-policy"]); } // MH1: a bodiless redirect: the code never leaks onward or into a cache, and the strictest policy (nothing may load)
    if (p.startsWith("/book/")) c.res.headers.set("referrer-policy", "no-referrer"); // Booking share and cancellation links can contain private tokens.
    if (p.startsWith("/api/ai/oauth/")) c.res.headers.set("referrer-policy", "no-referrer"); // AI2 (MB-322): the OpenRouter sign in start and callback carry a state and a code; neither may leak onward
    // R93: only the form inside the website bubble may be framed by other sites. OPS1: while Forms plus is on for the form's workspace.
    if (EMBED_FORM_PATH.test(p) && (await formsPlusForEmbed(c))) { c.res.headers.delete("x-frame-options"); c.res.headers.set("content-security-policy", frameableCsp(formPageHeaders["content-security-policy"])); }
  });
  app.use("/api/*", async (c, next) => {
    await next();
    if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
  });
  installCspReport(app); // R30: CSP violation reports, logged only; before the limiters so it writes nothing
  installMonitoringTunnel(app); // POL3: same origin tunnel for browser error reports (own per isolate limits, lazy handler)
  installHttpCache(app); // R25 API speed: ETag and 304 for a few read only GETs (src/server/lib/http-cache.ts)
  // Rate limits (hono-rate-limiter; a Cloudflare binding when bound, else a shared counter).
  const ipKey = (c: { var: { ip: string } }) => c.var.ip;
  const oauthLimiter = rateLimit("auth", ipKey);
  // R41 (MB-222): a browser navigating a sign in redirect route never ends on raw JSON or an error body;
  // a refusal, a limit or a server error there becomes /login?error=... with a Try again button.
  app.use("/api/auth/*", async (c, next) => {
    if (!isAuthNavigation(c.req.method, c.req.path, c.req.raw.headers)) return next();
    // Semgrep (QUAL1): not an open redirect. authErrorRedirectUrl always answers /login with a cleaned code, never a URL
    // from the request (tests/open-redirect-qual1.test.ts).
    if (c.req.path.startsWith("/api/auth/error")) return c.redirect(authErrorRedirectUrl(c.req.path, 400, c.req.query("error")), 302); // nosemgrep: ajinabraham.njsscan.redirect.open_redirect.express_open_redirect
    try { await next(); } catch (err) { c.var.log?.warn?.("auth_nav_error", { path: c.req.path, error: String(err).slice(0, 200) }); c.res = c.redirect(authErrorRedirectUrl(c.req.path, 500), 302); return; } // nosemgrep: ajinabraham.njsscan.redirect.open_redirect.express_open_redirect
    const loc = c.res.status >= 300 && c.res.status < 400 ? c.res.headers.get("location") : null;
    const errLoc = loc ? authErrorPageCode(loc) : undefined;
    if (errLoc !== undefined) {
      // Better Auth's own error page is a bare page; send the browser straight to ours, keeping the cookies it set.
      const res = new Response(null, { status: 302, headers: c.res.headers });
      res.headers.set("location", authErrorRedirectUrl(c.req.path, 400, errLoc));
      res.headers.delete("content-type");
      c.res = undefined as never;
      c.res = res;
    } else if (c.res.status >= 400) {
      const status = c.res.status;
      const code = await errorCodeOf(c.res);
      const res = new Response(null, { status: 302, headers: { location: authErrorRedirectUrl(c.req.path, status, code), "cache-control": "no-store" } });
      c.res = undefined as never; // Hono: clear first so the error body's headers do not carry over to the redirect
      c.res = res;
    }
  });
  app.use("/api/auth/*", rateLimit("auth", ipKey));
  app.use("/api/webhooks/*", rateLimit("webhooks", ipKey));
  app.use("/api/connections/webhooks/*", rateLimit("webhooks", ipKey)); // R83: TikTok webhook (signed)
  app.use("/api/inbound/*", rateLimit("webhooks", ipKey));
  app.use("/api/auth-hooks/*", rateLimit("webhooks", ipKey));
  // OAuth for MCP (round 20): registration and token calls come from AI apps, not from a session.
  const isOAuthPublic = (p: string) => p === "/api/oauth/register" || p === "/api/oauth/token" || p === "/api/oauth/revoke";
  app.use("/api/oauth/*", async (c, next) => (isOAuthPublic(c.req.path) && c.req.method === "POST" ? oauthLimiter(c, next) : next()));
  // Public /api/v1/* endpoints (app-config, openapi, reference) limit per IP; authenticated /api/v1/* routes limit
  // per validated key (600/min) or tight per-IP auth bucket (30/min) on missing/invalid keys inside v1.ts (MPLAT-54).
  const isV1Public = (p: string) => p === "/api/v1/openapi.json" || p === "/api/v1/reference" || p === "/api/v1/reference.js" || p === "/api/v1/app-config";
  const v1PublicLimiter = rateLimit("api", ipKey);
  app.use("/api/v1/*", async (c, next) => (isV1Public(c.req.path) ? v1PublicLimiter(c, next) : next()));
  const appLimiter = rateLimit("app", async (c) => (await verifySessionCookieToken(c.req.header("cookie"), c.var.deps.config.appSecret)) ?? c.var.ip);
  app.use("/api/*", async (c, next) => {
    const p = c.req.path;
    if (p.startsWith("/api/auth/") || p.startsWith("/api/webhooks/") || p.startsWith("/api/connections/webhooks/") || p.startsWith("/api/inbound/") || p.startsWith("/api/auth-hooks/") || p.startsWith("/api/v1/") || p.startsWith("/api/import-runner/") || p.startsWith("/api/scim/") || isOAuthPublic(p)) return next();
    // Incoming hooks and the booking page limit themselves in memory, so a public call costs no limiter write.
    if (p.startsWith("/api/hooks/in/") || p.startsWith("/api/hooks/agent-runs/") || p.startsWith("/api/book/") || p.startsWith("/api/widget/") || p.startsWith("/api/check/")) return next();
    // R112: an anonymous report never meets the address based limiter (the case number has its own lock, the page a daily cap).
    if (p.startsWith("/api/pub/report/")) return next();
    // Mnet control calls these from one address with the service secret; routes/mnet.ts limits them after checking it.
    if (p.startsWith("/api/mnet/service/")) return next();
    return appLimiter(c, next);
  });
  app.use("/api/scim/*", rateLimit("api", ipKey));
  app.use("/api/*", async (c, next) => {
    // Signed webhooks, the API-key REST API and the import runner (token) never use cookies, so CSRF does not apply.
    const p = c.req.path;
    if (p.startsWith("/api/campaign-public/")) return next(); // R109: cookie free public pages keyed by a random token (one click unsubscribe is a form POST by design, RFC 8058)
    if (p.startsWith("/api/widget/")) return next(); // R119: the website chat is public and cookie free (origin checked per key)
    if (p.startsWith("/api/scim/") || p.startsWith("/api/sso/saml/")) return next(); // SCIM 2.0 Bearer API & SAML HTTP-POST ACS
    // Mnet control, server to server with the service secret: routes/mnet.ts refuses any Cookie or Origin there, and
    // the stored control state is a text/plain body.
    if (p.startsWith("/api/mnet/service/")) return next();
    if (p.startsWith("/api/inbound/") || p.startsWith("/api/webhooks/") || p.startsWith("/api/connections/webhooks/") || p.startsWith("/api/auth-hooks/") || p.startsWith("/api/v1/") || p.startsWith("/api/import-runner/") || p.startsWith("/api/hooks/in/") || p.startsWith("/api/hooks/agent-runs/") || isOAuthPublic(p)) return next();
    return csrfGuard(c, next);
  });

  // R48 (MB-235): count the D1 rows each write request writes and charge them to its workspace
  // (services/workspace-budget.ts). Reads are not metered: signed in GETs write nothing.
  if (deps.config.workspaceBudget.daily) {
    app.use("/api/*", async (c, next) => {
      if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
      // OPS1: operator actions are platform work, never charged to the operator's own workspace.
      if (isOperatorPath(c.req.path)) return next();
      const { rows } = await runMetered(() => next());
      const orgId = (c.var as { auth?: { orgId?: string | null } }).auth?.orgId;
      if (!orgId || !rows) return;
      const flush = recordWorkspaceWrites(deps, orgId, rows);
      if (flush) { try { c.executionCtx.waitUntil(flush); } catch { await flush; } }
    });
  }

  // Staging (WRITE_BUDGET_GUARD=strict) shares production's daily D1 write budget, so once the account
  // passes the warn level its API refuses writes with the same read only answer a D1 limit gives.
  // Production never refuses here; it only stops optional writers (services/write-budget.ts).
  if (deps.config.writeBudget.strict) {
    app.use("/api/*", async (c, next) => {
      if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS" || c.req.path === "/api/health") return next();
      // OPS1: the operator console keeps working on a read only staging day, so an operator can still act (and its writes are few).
      if (c.req.path === "/api/console" || c.req.path.startsWith("/api/console/")) return next();
      // Round 22: presence heartbeats live in memory and write nothing, so they keep working.
      if (PRESENCE_PATH.test(c.req.path)) return next();
      const r = await writeBudget(deps);
      if (r.level === "warn" || r.level === "shed") return c.json(READ_ONLY_BODY, 503, { "retry-after": "3600" });
      return next();
    });
  }

  // Health: the database must be reachable and fully migrated (migrations run at deploy time).
  // QUAL1 (audit row 36): the public answer is { ok, db } only; operators read the detail at /api/admin/health.
  const health = async (c: Context<AppEnv>) => {
    const r = await publicHealth(deps);
    return c.json(r.body, r.status);
  };
  app.get("/api/health", health);
  // R45: production test session for the build team (404 unless the TEST_SESSION_* settings are set; see routes/test-session-r45.ts).
  app.post("/api/_test-session", async (c) => (await import("./routes/test-session-r45")).mintTestSession(c));
  // Uptime monitors try /health and /healthz first (MB-53): same JSON answer, never the HTML 404 page.
  app.get("/health", health);
  // R32: release check for open tabs, and the public developer docs for agents.
  app.get("/version.json", versionJson);
  app.get("/llms.txt", llmsTxt);
  app.get("/llms-full.txt", llmsFullTxt);
  for (const p of DOCS_MD_PATHS) app.get(p, docsMarkdown); // R33: a .md copy of each docs page
  // R36: the MCP tool catalog, generated from the server's own tool registrations (no D1).
  app.get("/api/mcp-tools", async (c) => {
    const { mcpCatalog, mcpCatalogView } = await import("./services/developer/mcp-catalog");
    const release = c.var.deps.config.release;
    // R37: a key's view. Send the key (Authorization: Bearer ...) with ?view=key, or preview any scope
    // value with ?scope=mail:read+tasks:write. Without either, every tool, as before.
    const scopeParam = c.req.query("scope");
    const wantsKey = c.req.query("view") === "key" && !!c.req.header("authorization");
    if (!scopeParam && !wantsKey) {
      c.header("cache-control", "public, max-age=3600");
      return c.json({ release, endpoint: "/api/v1/mcp", tools: mcpCatalog(release, !!c.var.deps.config.channels?.enabled, !!c.var.deps.config.schedulingEnabled) });
    }
    let scope = scopeParam ?? "full";
    if (wantsKey) {
      const { resolveApiKey } = await import("./services/developer/api-keys");
      const { resolveOAuthToken } = await import("./services/developer/oauth");
      const header = c.req.header("authorization");
      const auth = (await resolveApiKey(c.var.deps, header)) ?? (await resolveOAuthToken(c.var.deps, header));
      if (!auth) return c.json({ error: { code: "unauthorized", message: "That key or token is not valid." } }, 401);
      scope = auth.scope ?? "full";
    }
    const view = mcpCatalogView(release, scope, !!c.var.deps.config.channels?.enabled, !!c.var.deps.config.schedulingEnabled);
    if (!view.ok) return c.json({ error: { code: "invalid_scope", message: `Unknown scope: ${view.unknown.join(", ")}.` } }, 422);
    c.header("cache-control", wantsKey ? "private, no-store" : "public, max-age=3600");
    return c.json({ release, endpoint: "/api/v1/mcp", scope: view.scope, total: view.total, tools: view.tools });
  });
  app.get(MCP_TOOLS_MD_PATH, async (c) => {
    const { mcpCatalogMarkdown } = await import("./services/developer/mcp-catalog");
    c.header("content-type", "text/markdown; charset=utf-8");
    c.header("cache-control", "public, max-age=3600");
    return c.body(mcpCatalogMarkdown(c.var.deps.config.release, !!c.var.deps.config.channels?.enabled, !!c.var.deps.config.schedulingEnabled));
  });
  app.get("/healthz", health);

  // RFC 9116: where to report a vulnerability.
  app.get("/.well-known/security.txt", (c) => {
    const expires = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 1)).toISOString();
    c.header("cache-control", "public, max-age=86400");
    return c.text([
      // One public contact everywhere (legal pages, Trust page); the routed security address follows it.
      ...[`mailto:${SECURITY_EMAIL}`, deps.config.securityContact].filter((v, i, a) => a.indexOf(v) === i).map((v) => `Contact: ${v}`),
      `Expires: ${expires}`,
      "Preferred-Languages: en",
      `Canonical: ${deps.config.appUrl}/.well-known/security.txt`,
      `Policy: ${deps.config.appUrl}/trust`,
      "",
    ].join("\n"));
  });

  // Apple Universal Links & WebCredentials (Team B85KQRQZW7, Bundle au.fintex.multies; billing & browser-owned routes excluded before /app/*).
  const appleAppSiteAssociation = {
    applinks: {
      details: [{
        appIDs: ["B85KQRQZW7.au.fintex.multies"],
        components: [
          { "/": "/pricing*", exclude: true },
          { "/": "/app/billing*", exclude: true },
          { "/": "/app/settings/billing*", exclude: true },
          { "/": "/checkout*", exclude: true },
          { "/": "/auth/*", exclude: true },
          { "/": "/web/*", exclude: true },
          { "/": "/m/*", exclude: true },
          { "/": "/r/*", exclude: true },
          { "/": "/join*", exclude: true },
          { "/": "/app/meetings*", exclude: true },
          { "/": "/app/rooms*", exclude: true },
          { "/": "/app/files", exclude: true },
          { "/": "/app/tools/convert*", exclude: true },
          { "/": "/app/tools/edit-pdf*", exclude: true },
          { "/": "/app/tools/pdf-fix*", exclude: true },
          { "/": "/app/settings/mail-archive*", exclude: true },
          { "/": "/app/settings/data-requests*", exclude: true },
          { "/": "/app/*", "?": { web: "1" }, exclude: true },
          { "/": "/app/*", "?": { join: "1" }, exclude: true },
          { "/": "/app/*" },
          { "/": "/invite/*" },
        ],
      }],
    },
    webcredentials: { apps: ["B85KQRQZW7.au.fintex.multies"] },
  };
  app.get("/.well-known/apple-app-site-association", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(appleAppSiteAssociation);
  });
  app.get("/apple-app-site-association", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(appleAppSiteAssociation);
  });

  // MCP Server Card & A2A Agent Card for automated AI-agent discovery.
  const siteBase = "https://multies.si";
  const mcpServerCard = {
    $schema: "https://modelcontextprotocol.io/schemas/server-card/v1.json",
    serverInfo: {
      name: "Multies MCP Server",
      version: deps.config.release,
      title: "Multies",
      description: "Business email on your own domain, shared inboxes, tasks, projects, docs, files, contacts, meetings, invoices, e-signing, and AI agent inboxes.",
    },
    transport: {
      type: "streamable-http",
      endpoint: `${siteBase}/api/v1/mcp`,
    },
    endpoint: `${siteBase}/api/v1/mcp`,
    capabilities: { tools: { listChanged: false }, resources: false, prompts: false },
    authentication: {
      schemes: ["oauth2", "bearer"],
      oauth2: {
        protectedResourceMetadata: `${siteBase}/.well-known/oauth-protected-resource`,
        authorizationServerMetadata: `${siteBase}/.well-known/oauth-authorization-server`,
      },
      bearerFormat: "Multies scoped API key",
    },
    toolsEndpoint: `${siteBase}/api/mcp-tools`,
    documentation: {
      llmsTxt: `${siteBase}/llms.txt`,
      llmsFullTxt: `${siteBase}/llms-full.txt`,
      mcpMarkdown: `${siteBase}/developers/mcp.md`,
      openapi: `${siteBase}/api/v1/openapi.json`,
      trust: `${siteBase}/trust.md`,
    },
  };
  app.get("/.well-known/mcp/server-card.json", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(mcpServerCard);
  });
  app.get("/.well-known/mcp.json", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(mcpServerCard);
  });

  const agentCard = {
    name: "Multies",
    description: "Workspace agent platform and business suite: custom domain email, agent inboxes with human approval, tasks, docs, CRM contacts, invoices, e-signing, and 202+ MCP tools.",
    url: siteBase,
    version: deps.config.release,
    provider: { organization: "Fintex Australia Pty Ltd", url: "https://fintex.au" },
    documentationUrl: `${siteBase}/developers`,
    capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: true },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json", "text/markdown"],
    interfaces: [
      { protocol: "mcp-streamable-http", url: `${siteBase}/api/v1/mcp` },
      { protocol: "rest-openapi-3.1", url: `${siteBase}/api/v1/openapi.json` },
    ],
    authentication: {
      schemes: ["OAuth2", "Bearer"],
      credentials: `${siteBase}/.well-known/oauth-protected-resource`,
    },
    links: {
      llmsTxt: `${siteBase}/llms.txt`,
      mcpServerCard: `${siteBase}/.well-known/mcp/server-card.json`,
      appStore: "https://apps.apple.com/us/app/multies/id6826562106",
    },
  };
  app.get("/.well-known/agent-card.json", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(agentCard);
  });
  app.get("/.well-known/agent.json", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json(agentCard);
  });
  app.get("/api/status", async (c) => {
    const [body, history] = await Promise.all([systemStatus(deps), uptimeHistory(deps).catch(() => null)]);
    c.header("cache-control", "public, max-age=30");
    // QUAL1 (audit row 69): no platform mail volume on the public page (operators: /api/admin/status).
    return c.json({ ...publicStatus(body), history }, body.overall === "down" ? 503 : 200);
  });
  // OPS1 + MPLAT-78: unauthenticated /api/config answers only public boot switches (no internal workspace flags).
  // Signed-in callers receive the full platform-wide flag map and transport details (with Vary: Cookie);
  // workspace overrides arrive on /api/account/me (flags + workspaceFlags), which useConfig merges over this.
  const CONFIG_PLANS = [PLANS.starter, PLANS.pro, PLANS.business];
  app.get("/api/config", async (c) => {
    const cookie = c.req.header("cookie") ?? "";
    const auth = cookie.includes("session_token=")
      ? await resolveAuthFor(deps, c.req.raw.headers, { method: c.req.method, path: c.req.path }).catch(() => null)
      : null;
    // The wall clock, not deps.now: this path must not consume a stepping clock (tests), as before.
    const announcement = await publicAnnouncement(deps, new Date()).catch(() => null);
    const sentry = deps.config.sentry.dsnWeb
      ? { dsn: deps.config.sentry.dsnWeb, environment: deps.config.sentry.environment, release: deps.config.release, tracesSampleRate: deps.config.sentry.tracesSampleRate }
      : null;
    if (!auth) {
      return c.json({
        appName: deps.config.appName,
        mode: deps.config.mode,
        release: deps.config.release,
        cfBeaconToken: deps.config.cfBeaconToken,
        analyticsPh: !!deps.config.productAnalytics,
        ...publicClientFlags(deps),
        supportEmail: deps.config.supportEmail,
        billingEnabled: deps.config.billing.enabled,
        plans: CONFIG_PLANS,
        meetings: !!deps.config.meetings,
        socialConnections: deps.config.auth.socialConnections ?? [],
        vapidPublicKey: deps.config.webPush?.publicKey ?? null,
        sentry,
        announcement,
      });
    }
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Cookie");
    const cf = clientFlags(deps);
    return c.json({
      appName: deps.config.appName,
      mode: deps.config.mode,
      release: deps.config.release,
      cfBeaconToken: deps.config.cfBeaconToken,
      // ANALYTICS-PH: internal product usage analytics (on only with ANALYTICS_PH and its keys; the browser still honours Do Not Track).
      analyticsPh: !!deps.config.productAnalytics,
      demoEnabled: cf.demoEnabled,
      // R117: Social composer v2, planner views and slots, drafts and approvals, library (SOCIAL_P2; on unless "off").
      socialP2: cf.socialP2,
      // R118: Social inbox, analytics and account health alerts (SOCIAL_P2B); the staging only test network.
      socialP2b: cf.socialP2b,
      ...(deps.config.socialTestNetwork ? { socialTestNetwork: true } : {}),
      supportEmail: deps.config.supportEmail,
      outboundEnabled: deps.outbound.name !== "log" && deps.outbound.name !== "noop",
      mailApps: deps.config.mailServer.enabled,
      pushServer: deps.config.push.enabled,
      billingEnabled: deps.config.billing.enabled,
      mxHosts: deps.config.mail.mxHosts,
      plans: CONFIG_PLANS,
      meetings: !!deps.config.meetings,
      scheduling: cf.scheduling,
      flows: cf.flows, // R90
      // R94: CRM timeline (CRM_TIMELINE): paged timeline, logged calls and notes, segments, CSV import, deal forecast.
      crmTimeline: cf.crmTimeline,
      tasksPlus: cf.tasksPlus, // R95
      webinar: cf.webinar, // R114: webinar mode for meetings
      // R91: dashboards plus (DASHBOARDS_PLUS): share, reports, question builder, alerts, data sources.
      dashboardsPlus: cf.dashboardsPlus,
      // R98: typo tolerant search with filters and instant results in the command menu (SEARCH_R98).
      searchR98: cf.searchR98,
      // R115: maps (MAPS_R115): address cards, visit routes, booking meeting place.
      maps: cf.maps,
      // R108: contracts (CONTRACTS_R108): templates, guided interview, clause library, reminders.
      contractsR108: cf.contractsR108,
      // R110: Ask across the workspace (ASK_R110).
      askR110: cf.askR110,
      askTd1: cf.askTd1, // TD1: Ask v2 and AI trust controls
      crmTd10: cf.crmTd10, // TD10: CRM suggestions, saved analyses, shortcut switch
      crmLeadsV2: cf.crmLeadsV2, // CRM Leads v2: phone-first leads, dedupe, assignment, sequences, tracked content
      clientPortal: cf.clientPortal, // R120: Client portals
      portalTd9: cf.portalTd9, // TD9: portal access per area, project view, private comments
      videoRecVid1: cf.videoRecVid1, // VID1: admins save a video of the call on their own device
      videoRecVid2: cf.videoRecVid2, // VID2: pause, layouts, crash safe, chat and transcript files
      videoPhoneVid3: cf.videoPhoneVid3, // VID3: recording on phone browsers
      translateR116: cf.translateR116, // R116: translate and read aloud
      langR104: cf.langR104, // R104: the app in Nepali and Hindi
      vaultR128: cf.vaultR128, // R128: team password vault
      peopleR126: cf.peopleR126, // R126: staff directory, onboarding, assets
      mentionsTd5: cf.mentionsTd5, // TD5: record mentions and References
      inboxTd6: cf.inboxTd6, // TD6: One inbox
      teamaiTd8: cf.teamaiTd8, // TD8: Team AI
      designDes1: cf.designDes1, // DES1: web app design pass
      passkeyDes1: cf.passkeyDes1, // DES1: passkey sign in
      invoices: cf.invoices, // R105
      coursesR129: cf.coursesR129, // R129: courses (vv8k gets 404 from the API and no entry points)
      bookingPlus: cf.bookingPlus, // R92: resources, time polls, events
      officeEditR113: cf.officeEditR113, // R113: office files in the browser
      expenses: cf.expenses, // R106
      billTd4: cf.billTd4, // TD4: time to invoice (owners and admins)
      tablesR125: cf.tablesR125, // R125: tables (vv8k gets 404 from the API and no entry points)
      polishPol1: cf.polishPol1, // POL1: tables and courses to the trash with restore
      formsPlus: cf.formsPlus, // R93: chat forms, webhook, embed, feedback boards, calls for submissions
      formsTd2: cf.formsTd2, // TD2: Forms pro
      formsTd7: cf.formsTd7, // TD7: Forms pro B
      formsV2: cf.formsV2, // Forms v2: 36 blocks, logic DAG, actions, webhooks, PDF, multiplayer studio
      homeWidgetsR131: cf.homeWidgetsR131, // R131: Home widgets
      toursR130: cf.toursR130, // R130: guided onboarding (vv8k gets enabled false from /api/tours/me)
      aiConnectAi2: cf.aiConnectAi2, // AI2: connect AI properly
      meetTd3: cf.meetTd3, // TD3: meetings to tasks
      reporting: cf.reporting, // R112: anonymous reporting channel and data requests
      socialP3R132: cf.socialP3R132, // R132: Social P3
      socialMultiSoc1: cf.socialMultiSoc1, // SOC1: several Pages and accounts
      ...(cf.socialYoutubeUploadR132 ? { socialYoutubeUploadR132: true } : {}),
      ...(cf.socialGbpR132 ? { socialGbpR132: true } : {}),
      // R59: chat channels (WhatsApp, Messenger, Instagram), CHAT_CHANNELS=on. Off: no pane, menu entry or chat rows.
      chatChannels: cf.chatChannels,
      // R111: mail archive and retention (MAIL_ARCHIVE_R111=on): the Archive and retention pane and Audit log filters.
      mailArchive: cf.mailArchive,
      // Tools P1: whether the Tools page and its menu entries show (TOOLS_ENABLED with an engine configured).
      tools: deps.config.tools.enabled,
      // Tools P2: the P2 features on here (TOOLS_FEATURES), so menus can follow each flag without another request.
      toolFeatures: deps.config.tools.enabled ? activeToolFeatures(deps) : [],
      // R122: the help center in Docs (HELP_CENTER=on).
      helpCenter: cf.helpCenter,
      sites: cf.sites, // R123
      blog: cf.blog, // R124: the blog in Sites
      navP2: cf.navP2, // R121: layout plan P2 navigation
      ...(cf.mnetDeviceBridge ? { mnetDeviceBridge: true } : {}),
      // Mnet for Multies: adding devices (the workspace flag, the bridge, and the service secret and control address set).
      // The platform wide value here; a workspace's own value comes with /api/account/me. Only the boolean is sent.
      mnetEnroll: cf.mnetEnroll,
      davSync: cf.davSync,
      // R103: Docs plus (DOCS_PLUS_R103=on).
      docsPlus: cf.docsPlus,
      // R101: Files plus (FILES_PLUS_R101=on): the drive and brand library on the Files page.
      filesPlus: cf.filesPlus,
      // R102: Smart document inbox, Files > Documents (DOC_INBOX_R102=on, needs Files plus).
      docInbox: cf.docInbox,
      // R43: whether the import pages say a run carries on after the page closes (BACKGROUND_COPY).
      backgroundCopy: cf.backgroundCopy,
      // R89: whiteboards, diagrams, mind map and Present in Docs (DOCS_VISUAL; on unless "off").
      docsVisual: cf.docsVisual,
      // Round 25: provider connections shown as sign in buttons (AUTH0_SOCIAL_CONNECTIONS).
      socialConnections: deps.config.auth.socialConnections ?? [],
      // R32: the VAPID public key a browser subscribes with (absent when web push is off).
      vapidPublicKey: deps.config.webPush?.publicKey ?? null,
      userContentOrigin: deps.config.userContentUrl,
      sentry,
      // OPS1 announcements: the console's in-app banner, only an audience "all" one inside its window (30 s per isolate
      // cache, never a write). An "admins" one is never here; signed in owners and admins get it on /api/account/me.
      announcement,
    });
  });

  // ANALYTICS-PH: a successful key action (send mail, new task, invite...) is recorded after the response (off unless ANALYTICS_PH).
  app.use("/api/*", productAnalyticsActions);
  app.route("/api/mnet", mnetRoutes());
  app.route("/api/ai-control", aiControlRoutes()); // MPLAT-32
  app.route("/api/account", accountRoutes());
  app.route("/api/feedback", appFeedbackRoutes());
  app.route("/api/contact", contactFormRoutes());
  // OPS1 security: the older operator API keeps only the reads something still calls (the nav badge's report count,
  // the scripts' health and the runbooks' status). Every change moved to /api/console; any other /api/admin path is 404.
  app.route("/api/admin/reports", adminReportsRoutes()); // R35: the open report count (nav badge)
  app.route("/api/admin", adminRoutes());
  app.all("/api/admin", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));
  app.all("/api/admin/*", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));
  // OPS1: the operator console API, built on its first request (one dynamic import) so other requests load none of it.
  let consoleApp: import("hono").Hono<AppEnv> | undefined;
  const consoleVars = new WeakMap<Request, { deps: Deps; ip: string; requestId: string; log: AppEnv["Variables"]["log"]; auth?: AppEnv["Variables"]["auth"] }>();
  const consoleHandler = async (c: Context<AppEnv>) => {
    if (!consoleApp) {
      const { consoleRoutes } = await import("./routes/console");
      const built = consoleRoutes(consoleVars);
      built.notFound(notFoundHandler);
      built.onError(errorHandler);
      consoleApp = built;
    }
    const holder: { deps: Deps; ip: string; requestId: string; log: AppEnv["Variables"]["log"]; auth?: AppEnv["Variables"]["auth"] } = { deps: c.var.deps, ip: c.var.ip, requestId: c.var.requestId, log: c.var.log };
    consoleVars.set(c.req.raw, holder);
    let ctx: Parameters<import("hono").Hono<AppEnv>["fetch"]>[2];
    try { ctx = c.executionCtx; } catch { ctx = undefined; }
    const res = await consoleApp.fetch(c.req.raw, c.env, ctx);
    // OPS1 security (L4): the console resolved the session in its own context; hand its user id to this one so the
    // access log line names the operator (only the log reads logUser; c.var.auth stays unset here on purpose).
    if (holder.auth?.userId) c.set("logUser", { userId: holder.auth.userId, orgId: holder.auth.orgId ?? null });
    return res;
  };
  app.all("/api/console", consoleHandler);
  app.all("/api/console/*", consoleHandler);
  // Better Auth: sign-up/in, sessions, 2FA, password reset, verification, organizations, OAuth.
  // R39 security hotfix: Better Auth's own organization endpoints (list, read and accept invitations, members,
  // roles) are not used by any client; the app's /api/team and /api/invites routes carry the checks. Closed over HTTP;
  // the server still calls them in process through auth.api.
  installMobileWebLink(app); // MH1: app to web sign in handoff (MOBILE_WEB_LINK), before the Better Auth catch all
  app.all("/api/auth/organization/*", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));
  // PRIV1b (P49): account deletion goes through DELETE /api/account (password, Auth0 user); Better Auth's own endpoint needed only a fresh session.
  app.all("/api/auth/delete-user", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));
  app.all("/api/auth/delete-user/*", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));
  // OPS1: Better Auth's admin endpoints (impersonate, set role, ban, set password, create and remove users) are not used
  // by any client and skipped the console's role, reason and audit rules. Closed over HTTP; the console calls the ones it
  // needs in process (auth.api.banUser and friends) after its own guard and audit.
  app.all("/api/auth/admin", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));
  app.all("/api/auth/admin/*", (c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));
  // Round 2: Better Auth reads the client address (its rate limits, the session's IP) from one header that only this
  // line sets, to the address clientIp worked out (middleware.ts), so the runtime and TRUST_PROXY rules hold there too.
  app.on(["GET", "POST"], "/api/auth/*", (c) => {
    const headers = new Headers(c.req.raw.headers);
    headers.set(CLIENT_IP_HEADER, c.var.ip);
    return authFor(deps).handler(new Request(c.req.raw, { headers }));
  });
  app.route("/api/domains", domainRoutes());
  app.route("/api/mailboxes", mailboxRoutes());
  app.route("/api/free-address", freeAddressRoutes());
  app.route("/api/tools/editors", toolsEditorsRoutes()); // Tools P2: editors (page editor, forms, compare)
  app.route("/api/vault", vaultRoutes()); // R128: team password vault (VAULT_R128)
  app.route("/api/people", peopleRoutes()); // R126: staff directory, onboarding, assets (PEOPLE_R126)
  app.route("/api/mentions", mentionsRoutes()); // TD5: record mentions and References (MENTIONS_TD5)
  app.route("/api/one-inbox", oneInboxRoutes()); // TD6: One inbox (INBOX_TD6)
  app.route("/api/team-ai", teamAiRoutes()); // TD8: Team AI (TEAMAI_TD8)
  app.route("/api/passkeys", passkeyDes1Routes()); // DES1: passkeys (PASSKEY_DES1; 404 while off)
  app.route("/api/ask", askRoutes()); // R110: Ask across the workspace (Tools feature ask_r110)
  app.route("/api/ai-trust", aiTrustRoutes()); // TD1: AI on or off per workspace, provider and region
  app.route("/api/crm-td10", crmTd10Routes()); // TD10: CRM suggestions from mail, saved analyses, shortcut switch
  app.route("/api/tools/ai", toolsAiRoutes()); // Tools P2: AI documents (ask, translate, invoices, expenses, contracts)
  // R116: translate a mail, doc or chat message (TRANSLATE_R116). Off: no such endpoint, as before. Loaded on first use.
  app.post("/api/translate", async (c, next) => ((await flagOn(c, "translateR116")) ? next() : notFoundHandler(c)), requireAuth, // OPS1: per workspace flag
    async (c) => (await import("./routes/translate-r116")).translateHandler(c));
  // R104: workspace admins suggest a better wording for a translated string (LANG_R104). Off: no such endpoint. Loaded on first use.
  app.on(["GET", "POST"], "/api/i18n/suggestions", async (c, next) => ((await flagOn(c, "langR104")) ? next() : notFoundHandler(c)), requireAuth, // OPS1: per workspace flag
    async (c) => (await import("./routes/i18n-r104")).suggestionsHandler(c));
  app.route("/api/tools/share", toolsShareRoutes()); // Tools P2: share links
  app.route("/api/tools/requests", toolsRequestRoutes()); // R88: file requests
  app.route("/api/portals", portalRoutes()); // R120: client portals
  app.route("/api/item-comments", itemCommentRoutes()); // TD9: private comments on tasks and projects (PORTAL_TD9)
  app.route("/api/mail-archive", mailArchiveRoutes()); // R111: mail archive and retention (MAIL_ARCHIVE_R111)
  app.route("/api/tools/secrets", toolsSecretRoutes()); // R88: secret links
  app.route("/api/links", linksRoutes()); // R87: short links, bio pages, go links, link domain
  app.route("/api/booking", bookingPlusRoutes()); // R92: resources, time polls, events
  app.route("/api/pub/booking", bookingPublicRoutes()); // R92: public poll, event and ticket API with the spam shield
  app.route("/api/forms-plus", formsPlusRoutes()); // R93: form settings, webhook, feedback boards, calls for submissions
  app.route("/api/forms", formsTd7Routes()); // TD7: brand kit, close and cap, password, analytics, saved parts, AI draft (FORMS_TD7)
  app.route("/api/public", formsTd7PublicRoutes()); // TD7: unlock, save and resume, counts, logo (FORMS_TD7)
  registerFormWebhookJob();
  registerFormNotificationJob();
  app.route("/api/forms", formsV2Routes()); // Forms v2: versions, webhooks, PDF/XLSX, Stripe Connect, AI blocks, importer (FORMS_V2)
  app.route("/api/public", formsV2PublicRoutes()); // Forms v2 public: v2 definition, telemetry, OTP, payment-intent, AI clarify/FAQ, PDF, Stripe Connect webhook
  registerLeadEscalationJob();
  registerContactReminderJob();
  registerAsyncWhatsAppLeadJob();
  app.route("/api/crm/leads", crmLeadsRoutes()); // CRM Leads v2: phone-first leads, dedupe, assignment, consent ledger, groups, custom fields, stages (CRM_LEADS_V2)
  app.route("/api/webhooks/leads", crmLeadsPublicRoutes()); // CRM Leads v2 public webhooks: Meta/IG Lead Ads, Google/TikTok, Smart Hooks
  registerSequenceStepJob();
  app.route("/api/crm/engage", crmEngageRoutes()); // CRM Engagement v2: sequences, content library, tracked links, outreach, power dialer, AI co-pilot (CRM_LEADS_V2)
  app.route("/api/public/t", crmTrackedPublicRoutes()); // CRM Engagement v2 public tracked content & PDF page-dwell beacons
  app.route("/api/crm/analytics", crmAnalyticsRoutes()); // CRM Analytics v2: speed-to-lead, funnel, leaderboard, territory map, XLSX, digest
  app.route("/api/pub/forms", formsPublicRoutes()); // R93: public boards, votes and ideas with the spam shield
  app.route("/api/pub/report", reportPublicRoutes()); // R112: anonymous reports (no IP, user agent, cookie or access log)
  app.route("/api/pub/data-request", dataRequestPublicRoutes()); // R112: data requests with a one time email link
  app.route("/api/reporting", reportingRoutes()); // R112: cases for admins and their handlers
  app.route("/api/data-requests", dataRequestRoutes()); // R112: export or delete a person's data (admins)
  app.get("/forms-embed.js", async (c) => ((await formsPlusAnywhere(c)) || featureOn(deps, "formsV2") ? c.body(FORMS_EMBED_JS, 200, FORMS_EMBED_HEADERS) : c.notFound())); // R93 + Forms v2; OPS1: on for the platform or some workspace (the form itself checks its own)
  app.route("/api/tools/esign", toolsEsignRoutes()); // Tools P2: e-sign
  app.route("/api/tools", toolsRoutes()); // Tools P1: document tools (off unless TOOLS_ENABLED)
  app.route("/api/tools/campaigns", campaignRoutes()); // R109 (flag merge_plus_r109)
  app.route("/api/tools", toolsAutomationRoutes()); // Tools P2: automation (rules, workflows, templates, mail merge)
  app.route("/api/mail-merge", mailMergeUnsubscribeRoutes());
  app.route("/api/campaign-public", campaignPublicRoutes()); // R109: one click unsubscribe, counts, signup (cookie free, token keyed) // Tools P2: automation (public mail merge unsubscribe)
  app.route("/api/attachment-files", attachmentIndexRoutes()); // Tools P2: attachment index and smart folders
  app.route("/api/connections/webhooks", directWebhookRoutes()); // R83: before the session routes below
  app.route("/api/connections", connectionRoutes());
  app.route("/api/direct", directSocialRoutes()); // R83: own TikTok and Threads connections
  app.route("/", deleteAccountCallbackRoutes()); // R83: POST /delete-account (Threads uninstall and delete callbacks)
  app.route("/api/apps", appConnectionRoutes()); // R80C: Connections hub
  app.route("/api/social", socialRoutes()); // R80C: social posts
  if (deps.config.socialP3R132) {
    // R132: the Snapchat share page (no session, no data: one https link, Open in Snapchat and Copy link; no outside script).
    app.get("/share/snapchat", async (c) => {
      const page = (await import("./services/integrations/social-p3")).snapSharePage(c.req.query("u"), null);
      return c.html(page.html, page.status as 200 | 400, { "cache-control": "no-store", "x-robots-tag": "noindex" });
    });
    app.get("/share/snapchat-copy.js", async (c) => {
      const { SNAP_COPY_JS } = await import("./services/integrations/social-p3");
      return c.body(SNAP_COPY_JS, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300", "x-robots-tag": "noindex" });
    });
  }
  app.route("/api/fx", fxRoutes());
  app.route("/api/aliases", aliasRoutes());
  app.route("/api/org", orgRoutes());
  app.route("/api/sso", ssoPublicRoutes());
  app.route("/api/scim/v2", scimRoutes());
  app.route("/api/spaces", teamSpacesRoutes());
  app.route("/api/lobby", companyLobbyRoutes());
  app.route("/api/branding", brandingRoutes()); // R77: workspace branding and personal themes
  app.route("/api/channels", channelRoutes()); // C1: chat channels in the shared inbox
  if (deps.config.contractsR108) app.route("/api/contracts", contractsRoutes()); // R108: contracts
  if (deps.config.chatPlus !== false) {
    // R96: chat plus: topics, announcements, decision votes, polls, live Q&A and word clouds.
    app.route("/api/chat-plus", chatPlusRoutes());
    app.route("/api/guest/chat-plus", guestChatPlusRoutes());
  }
  if (deps.config.helpdesk !== false) {
    // R119: helpdesk mode, the website chat (public, CORS for the workspace's own domains) and the one tap survey.
    app.route("/api/helpdesk", helpdeskRoutes());
    app.route("/api/widget", widgetRoutes());
    app.get("/widget.js", (c) => c.body(WIDGET_JS, 200, WIDGET_JS_HEADERS));
    app.route("/csat", surveyRoutes());
  }
  if (deps.config.docsPlus) app.route("/api/docs-plus", docsPlusRoutes()); // R103: link library, clipper, doc comments
  if (deps.config.sites) {
    // R123: Sites (team API) and the public pages /site/<slug> (only the live snapshot of published pages).
    if (deps.config.blogR124) {
      // R124: the blog (team API) and its public pages under /site/<slug>/blog, mounted before the site pages.
      app.route("/api/sites/blog", blogRoutes());
      app.route("/site", blogPublicRoutes());
      app.get("/site-assets/blog.js", (c) => c.body(BLOG_JS, 200, BLOG_JS_HEADERS));
    }
    app.route("/api/sites", sitesRoutes());
    app.route("/site", sitePublicRoutes());
    app.get("/site-assets/comments.js", (c) => c.body(COMMENTS_JS, 200, COMMENTS_JS_HEADERS));
  }
  if (deps.config.helpCenter) {
    // R122: the help center (team API) and its public pages /help/<slug> (only what a workspace published).
    app.route("/api/help-center", helpCenterRoutes());
    app.route("/help", helpPublicRoutes());
  }
  app.route("/api/mail/snippets", mailSnippetRoutes()); // Round 22: saved replies
  app.route("/api/mail/splits", mailSplitRoutes()); // R31: split inbox
  app.route("/api/mail/rules", mailRuleRoutes()); // R85: mail rules with several actions
  app.route("/api/mail/labels", mailLabelRoutes()); // R85: thread labels
  app.route("/api/counts", countsRoutes()); // R34: unread counts for badges
  app.route("/api/nav", navMenuRoutes()); // R121: the one menu model (rail, More sheet, mobile app)
  app.route("/api/reports", reportsRoutes()); // R35: report a message or person
  app.route("/api/blocks", blocksRoutes()); // R35: blocks
  app.route("/api/mail/prefs", mailPrefRoutes()); // R31: mail settings (read status)
  app.route("/api/mail/read-status", mailReadStatusRoutes()); // R31: read status of a sent message
  app.route("/api/mail", mailRoutes());
  app.route("/api/deliveries", deliveryRoutes());
  app.route("/api/dashboard", dashboardRoutes());
  if (deps.config.homeWidgetsR131) app.route("/api/home-widgets", homeWidgetsRoutes()); // R131: Home widgets layout
  if (deps.config.toursR130) app.route("/api/tours", toursRoutes()); // R130: checklist, tours, tour builder
  app.route("/api/team", teamRoutes());
  app.route("/api/invites", inviteRoutes());
  app.route("/api/billing", billingRoutes());
  app.route("/api/analytics", productAnalyticsRoutes()); // ANALYTICS-PH: area opens from the browser
  app.route("/api/marketing", marketingFunnelRoutes()); // Public cookieless landing funnel beacons
  app.route("/api/mail-access", mailAccessRoutes());
  app.route("/api/mail-schedules", mailScheduleRoutes());
  app.route("/api/sprints", sprintRoutes());
  app.route("/api/workload", workloadRoutes()); // R24.2: workload view
  app.route("/api/dashboards", savedDashboardRoutes()); // R24.3: dashboards
  app.route("/api/computed", computedRoutes()); // R24.1: formula and rollup fields
  app.route("/api/triage", triageRoutes());
  app.route("/api/threads", threadCommentRoutes()); // Round 22: internal notes on shared inbox threads
  app.route("/api/threads", threadStateRoutes()); // Round 22: assign, done, reply times
  app.route("/api/threads", threadCollabRoutes()); // Round 22: thread presence and shared drafts
  app.route("/api/developer", developerRoutes());
  app.route("/api/oauth", oauthRoutes());
  app.on(["GET", "HEAD", "PROPFIND", "OPTIONS"], ["/.well-known/caldav", "/.well-known/carddav"], davWellKnown); // R99
  app.route("/.well-known", oauthWellKnownRoutes());
  app.route("/", mailAutoconfigRoutes());
  app.route("/api/agents", agentRoutes());
  app.route("/api/approvals", approvalRoutes());
  app.route("/api/ai", aiRoutes());
  app.route("/api/projects", projectRoutes());
  app.route("/api/tasks", taskBacklinkRoutes()); // R24.5: GET /api/tasks/:id/backlinks
  app.route("/api/tasks", checklistTaskRoutes()); // R26 (MB-85): /api/tasks/:id/checklist
  app.route("/api/checklist-items", checklistItemRoutes()); // R26 (MB-85)
  app.route("/api/tasks", agentRunTaskRoutes()); // R27 (DF-3 slice 2): /api/tasks/:id/runs
  app.route("/api/agent-runs", agentRunRoutes()); // R27 (DF-3 slice 2)
  app.route("/api/agent-triggers", agentTriggerRoutes()); // R28 (DF-3 slice 3)
  app.route("/api/hooks/agent-runs", agentTriggerHookRoutes()); // R28 (DF-3 slice 3): public, signed
  app.route("/api/tasks", taskTeardownRoutes()); // R27 teardown: /api/tasks/:id/watchers, /duplicate
  app.route("/api/tasks", taskRoutes());
  app.route("/api/tasks", taskBulkRoutes()); // Round 21: POST /api/tasks/bulk and /bulk-delete
  app.route("/api/docs", docTreeRoutes()); // R24.5: tree, move, backlinks (before /:id)
  app.route("/api/docs", docVersionRoutes()); // R39: page history
  app.route("/api/docs", docRoutes());
  app.route("/api/contacts", contactRoutes());
  app.route("/api/invoices", invoiceRoutes()); // R105: invoices and quotes
  app.route("/api/expenses", expenseRoutes()); // R106: expenses and receipts
  app.route("/api/bill-time", billTimeRoutes()); // TD4: time to invoice
  app.route("/api/tables", tableRoutes()); // R125: tables (a doc type)
  app.route("/api/courses", courseRoutes()); // R129: courses (a doc type)
  app.route("/api/invoice-view", invoicePublicRoutes()); // R105: the buyer's logged out view link
  app.route("/api/companies", companyRoutes());
  app.route("/api/deals", dealRoutes());
  app.route("/api/crm", crmRoutes()); // R94: CRM timeline (404 unless CRM_TIMELINE)
  app.route("/api/maps", mapsRoutes()); // R115: maps (404 unless MAPS_R115)
  app.route("/api/automations/recipes", automationRecipeRoutes()); // R24.4: automation recipes
  app.route("/api/automations", automationRoutes());
  app.route("/api/flows", flowRoutes()); // R90: automation builder
  app.route("/api/notifications", notificationRoutes());
  app.route("/api/catchup", catchupRoutes()); // R31
  app.route("/api/push/web", webPushRoutes()); // R32: browser notifications (web push)
  app.route("/api/push", pushRoutes());
  app.route("/api/changes", changeRoutes());
  app.route("/api/time", timeRoutes());
  app.route("/api/my-day", myDayRoutes()); // R95: My Day plan and time blocks
  app.route("/api/timesheets", timesheetRoutes()); // R95: timesheet submit and approve
  app.route("/api/forms", formRoutes());
  app.route("/api/forms", formResultsRoutes()); // R31: logic and results
  app.route("/api/forms", formsTd2Routes()); // TD2: response files, delete a response (FORMS_TD2)
  app.route("/api/reports", reportRoutes());
  app.route("/api/meetings", meetingRoutes());
  app.route("/api/meeting-rooms", meetingRoomRoutes());
  app.route("/api/public/rooms", publicMeetingRoomRoutes());
  app.route("/api/meeting-notes", meetingNotesRoutes()); // Round 23: agenda and notes doc, action items
  app.route("/api/meeting-td3", meetingTd3Routes()); // TD3: meetings to tasks (MEET_TD3; 404 when off)
  app.route("/api/meetings", meetingRecordingRoutes()); // Round 23: recording and transcript
  app.route("/api/meeting-live", meetingLiveRoutes()); // R31: call notes and the So far digest
  app.route("/api/public/meeting-live", publicMeetingLiveRoutes()); // R31: guest read only notes
  app.route("/api/meeting-lobby", meetingLobbyRoutes()); // R32: waiting room (members)
  app.route("/api/public/meeting-lobby", publicMeetingLobbyRoutes()); // R32: waiting room (guests)
  app.route("/api/webinars", webinarRoutes()); // R114: webinar settings, stage and report (members)
  app.route("/api/public/webinars", publicWebinarRoutes()); // R114: registration and attendee pages
  app.route("/api/public", formsTd2PublicRoutes()); // TD2: form uploads and image blocks (FORMS_TD2)
  app.route("/api/public", publicRoutes());
  app.route("/api/check", checkRoutes());
  app.route("/api/fields", fieldRoutes());
  app.route("/api/portfolio", portfolioRoutes());
  app.route("/api/guests", guestAdminRoutes());
  app.route("/api/files", fileRoutes());
  app.route("/api/drive", driveRoutes()); // R101: Files plus (FILES_PLUS_R101)
  app.route("/api/doc-inbox", docInboxRoutes()); // R102: Smart document inbox (DOC_INBOX_R102)
  app.route("/api/doc-images", docImageRoutes()); // R32: images in docs (file storage only)
  app.route("/api/tools-c2", toolsC2Routes()); // R100b: link preview (SSRF guarded)
  app.route("/api/img", imageLinkRoutes()); // R100b: image links (resize, crop, format)
  // Round 20: search everything and My Work (reads only). Guest search sits before the guest routes.
  app.route("/api/search", searchRoutes());
  app.route("/api/my-work", myWorkRoutes());
  app.route("/api/guest/search", guestSearchRoutes());
  app.route("/api/guest/r26", guestChecklistRoutes()); // R26 (MB-85): a guest reads checklists in their project
  app.route("/api/guest/r24", guestDocTreeRoutes()); // R24.5: a guest's page tree and backlinks
  app.route("/api/guest", guestRoutes());
  app.route("/api/imports", importRoutes());
  app.route("/api/work-imports", workImportRoutes());
  app.route("/api/work-sync", workSyncRoutes());
  // R38 move your data: the download link (token, no session) first, then the signed in routes.
  app.route("/api/data-moves", dataMoveDownloadRoutes());
  app.route("/api/data-moves", dataMoveRoutes());
  app.route("/api/import-runner", importRunnerRoutes());
  app.route("/api/integrations", integrationRoutes());
  app.route("/api/epics", epicRoutes());
  app.route("/api/calendar", calendarRoutes()); // Round 23: calendar feed and other calendars
  app.route("/cal", calendarFeedRoutes()); // Round 23: public calendar feed /cal/<token>.ics
  app.route("/api/dav", davSettingsRoutes()); // R99: app passwords for calendar and contacts sync
  app.route("/dav", davRoutes()); // R99: CalDAV and CardDAV with app passwords
  app.route("/api/share-links", shareLinkRoutes()); // R26 (MB-87): read only share links
  app.route("/api/dashboards-plus", dashboardsPlusRoutes()); // R91: links, reports, alerts, sources, questions
  app.route("/api/dash-public", dashboardsPublicRoutes()); // R91: public dashboard links and report unsubscribe
  app.route("/s", sharePageRoutes()); // R26 (MB-87): the public page /s/<token>
  app.route("/d", sharePublicRoutes()); // Tools P2: share links, the public page /d/<token>
  app.route("/u", requestPublicRoutes()); // R88: file requests, the public upload page /u/<token>
  app.route("/p", portalPublicRoutes()); // R120: client portals, the public space /p/<key>
  app.route("/x", secretPublicRoutes()); // R88: secret links, the public page /x/<token>#key
  app.route("/l", linkPublicRoutes()); // R87: short links /l/<code>
  app.route("/bio", bioPublicRoutes()); // R87: link in bio pages /bio/<slug>
  app.route("/sign", esignPublicRoutes()); // Tools P2: e-sign, the public signing page /sign/<token>
  app.route("/r/o", openPixelRoutes()); // R31: read status open image /r/o/<token>.gif (public)
  // The public API is the biggest part of the app to build (about 150 OpenAPI routes, roughly
  // 10 ms of CPU), so it is built the first time an /api/v1 request arrives rather than on
  // every new isolate. On the Workers Free plan the first request of an isolate pays for
  // the build, and with it every API call there went over the 10 ms CPU limit and was
  // answered 503 with an empty body (round 8 and 9 load tests).
  let v1: ReturnType<typeof v1Routes> | undefined;
  const buildV1 = () => {
    if (v1) return;
    v1 = v1Routes();
    v1.notFound((c) => c.json({ error: { code: "not_found", message: "No such endpoint." } }, 404));
    v1.onError(errorHandler);
  };
  // R45 (MB-199): the Worker builds it at isolate startup instead (src/entry/worker.ts startupBoot, its own and much
  // larger CPU allowance), so the first /api/v1 request of a new isolate no longer pays for it.
  appPrebuild.set(app, buildV1);
  const v1Handler = (c: Context<AppEnv>) => {
    if (!v1) buildV1();
    const url = new URL(c.req.url);
    url.pathname = url.pathname.slice("/api/v1".length) || "/";
    const req = new Request(url, c.req.raw);
    v1ParentVars.set(req, { deps: c.var.deps, ip: c.var.ip, requestId: c.var.requestId, log: c.var.log });
    let ctx: Parameters<ReturnType<typeof v1Routes>["fetch"]>[2];
    try { ctx = c.executionCtx; } catch { ctx = undefined; }
    return v1!.fetch(req, c.env, ctx);
  };
  // Round 10 (chat, templates, goals, guest chat) is built on its first request too, for the same reason.
  type R10 = import("hono").Hono<AppEnv>;
  let r10: R10 | undefined;
  const r10Vars = new WeakMap<Request, { deps: Deps; ip: string; requestId: string; log: AppEnv["Variables"]["log"] }>();
  const r10Handler = async (c: Context<AppEnv>) => {
    if (!r10) {
      const { r10Routes } = await import("./routes/suite-r10");
      r10 = r10Routes(r10Vars) as unknown as R10;
      r10.notFound(notFoundHandler);
      r10.onError(errorHandler);
    }
    r10Vars.set(c.req.raw, { deps: c.var.deps, ip: c.var.ip, requestId: c.var.requestId, log: c.var.log });
    let ctx: Parameters<R10["fetch"]>[2];
    try { ctx = c.executionCtx; } catch { ctx = undefined; }
    return r10.fetch(c.req.raw, c.env, ctx);
  };
  for (const prefix of ["/api/chat", "/api/templates", "/api/goals", "/api/key-results", "/api/guest/chat"]) {
    app.all(prefix, r10Handler);
    app.all(`${prefix}/*`, r10Handler);
  }
  // Round 11 (integrations, incoming hooks, scheduling and the booking page), lazily for the same reason.
  let r11: R10 | undefined;
  const r11Vars = new WeakMap<Request, { deps: Deps; ip: string; requestId: string; log: AppEnv["Variables"]["log"] }>();
  const r11Handler = async (c: Context<AppEnv>) => {
    if (!r11) {
      const { r11Routes } = await import("./routes/suite-r11");
      r11 = r11Routes(r11Vars) as unknown as R10;
      r11.notFound(notFoundHandler);
      r11.onError(errorHandler);
    }
    r11Vars.set(c.req.raw, { deps: c.var.deps, ip: c.var.ip, requestId: c.var.requestId, log: c.var.log });
    let ctx: Parameters<R10["fetch"]>[2];
    try { ctx = c.executionCtx; } catch { ctx = undefined; }
    return r11.fetch(c.req.raw, c.env, ctx);
  };
  for (const prefix of ["/api/connectors", "/api/incoming-hooks", "/api/hooks/in", "/api/scheduling", "/api/book"]) {
    app.all(prefix, r11Handler);
    app.all(`${prefix}/*`, r11Handler);
  }
  app.route("/api/v1/app-config", appConfigRoutes()); // R29b: public mobile remote config, before the lazy v1 API
  app.all("/api/v1", v1Handler);
  app.all("/api/v1/*", v1Handler);
  app.route("/api/webhooks/resend", resendWebhookRoutes());
  app.route("/api/auth-hooks", authHookWebhookRoutes());
  app.route("/api/auth-email-settings", authEmailSettingsRoutes()); // R27: Sign-up emails settings
  app.route("/api/webhooks/meta", metaWebhookRoutes()); // C1: WhatsApp, Messenger and Instagram webhooks (signed)
  app.route("/api/webhooks/whatsapp-bridge", bridgeWebhookRoutes()); // WA-2: Linked-device WhatsApp bridge webhook
  app.route("/api/webhooks", providerWebhookRoutes());
  app.route("/api/deliverability", deliverabilityRoutes());
  app.route("/api/inbound-keys", inboundKeyRoutes());
  app.route("/api/inbound", inboundWebhookRoutes());

  app.notFound(notFoundHandler);
  app.onError(errorHandler);

  return app;
}

export type App = ReturnType<typeof createApp>;
