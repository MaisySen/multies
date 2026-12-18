/**
 * R80C: Connections. Each workspace connects its own outside accounts (social networks first, then the rest of the
 * integration catalog) through the integration platform's hosted connect page or direct field setup. The platform keeps
 * the sign in tokens; we keep nothing but the platform's account ids on social post targets. One platform user per
 * workspace and host: "<host>:<orgId>", so staging and production never see each other's accounts inside one project.
 *
 * Everyone in the workspace can see what is connected; only owners and admins connect, reconnect, disconnect, run
 * tools or post. Every connect, disconnect and tool call is audited.
 */
import { and, desc, eq } from "drizzle-orm";
import { inIds } from "../../lib/sql-chunks";
import { socialPostTargets, socialPosts } from "../../db/schema";
import type { AuthContext, Deps } from "../../context";
import { audit } from "../audit";
import { HttpError, forbidden, tooMany } from "../../lib/errors";
import { RateLimiter } from "../../lib/rate-limit";
import { APP_NAME_OVERRIDES, canPostTo, type AccountStatus, type ConnectedAccountView } from "@/shared/integrations";
import { composioFrom, IntegrationError, type Composio, type CpAccount, type CpAuthConfig, type CpField, type CpTool, type CpToolkit } from "./composio";
import { featureOn } from "../console/flags"; // OPS1 feature flags

export const isAdmin = (a: Pick<AuthContext, "role">) => a.role === "owner" || a.role === "admin";

/** Connect, reconnect and disconnect per workspace: 20 a minute is far above a person and well below abuse. */
const writeLimiter = new RateLimiter(20, 60_000);
/** Reads per workspace (each is one platform call). */
const readLimiter = new RateLimiter(120, 60_000);

export function limitWrite(orgId: string) { if (!writeLimiter.take(orgId)) throw tooMany("Too many changes at once. Try again in a minute."); }
export function limitRead(orgId: string) { if (!readLimiter.take(orgId)) throw tooMany("Too many requests. Try again in a minute."); }

export function toHttp(err: unknown): never {
  if (err instanceof IntegrationError) {
    if (err.code === "not_found") throw new HttpError(404, "not_found", "That connection was not found.");
    if (err.code === "bad_request") throw new HttpError(422, "rejected", err.message);
    if (err.code === "rate_limited") throw new HttpError(429, "rate_limited", err.message);
    throw new HttpError(503, err.code, err.message);
  }
  throw err;
}

export function platform(deps: Deps): Composio {
  try { return composioFrom(deps); } catch (err) { return toHttp(err); }
}

/** For routes that name one connection: with Connections switched off there is no such connection (404, not 503). */
export function platformForId(deps: Deps): Composio {
  if (!deps.config.integrations.composio) throw new HttpError(404, "not_found", "That connection was not found.");
  return platform(deps);
}

export const platformUserId = (cp: Pick<Composio, "userPrefix">, orgId: string) => `${cp.userPrefix}:${orgId}`;

export function appLabel(slug: string): string {
  return APP_NAME_OVERRIDES[slug] ?? slug.split(/[_-]/).map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w)).join(" ");
}

export function statusOf(s: string | undefined): AccountStatus {
  switch ((s ?? "").toUpperCase()) {
    case "ACTIVE": return "active";
    case "INITIALIZING": case "INITIATED": return "pending";
    case "EXPIRED": return "expired";
    case "INACTIVE": case "DISABLED": return "disabled";
    default: return "failed";
  }
}

export function viewOf(a: CpAccount): ConnectedAccountView {
  const app = a.toolkit?.slug ?? "unknown";
  return {
    id: a.id,
    app,
    appName: appLabel(app),
    logo: `/api/apps/logo/${encodeURIComponent(app)}`,
    status: statusOf(a.status),
    label: a.alias?.trim() || null,
    createdAt: a.created_at ?? new Date(0).toISOString(),
  };
}

function withProfile(v: ConnectedAccountView, p: { name: string | null; avatarUrl: string | null } | null | undefined): ConnectedAccountView {
  return { ...v, name: p?.name ?? null, avatarUrl: p?.avatarUrl ?? null };
}

/** The workspace's accounts. Pending ones older than an hour are left-over connect attempts and are not shown. */
export async function listAccounts(deps: Deps, auth: AuthContext, opts: { readOnly?: boolean } = {}): Promise<ConnectedAccountView[]> {
  const cp = platform(deps);
  if (!opts.readOnly) limitRead(auth.orgId);
  let rows: CpAccount[];
  try { rows = await cp.accounts(platformUserId(cp, auth.orgId)); } catch (err) { return toHttp(err); }
  const staleBefore = deps.now().getTime() - 3_600_000;
  const userId = platformUserId(cp, auth.orgId);
  const mine = rows.filter((a) => a.user_id === userId);
  // SA1: names and pictures for connected accounts, and one row per network account (older duplicates fold in).
  let profiles = new Map<string, { name: string | null; avatarUrl: string | null }>();
  let merged = new Set<string>();
  let stuck = new Set<string>();
  // W6: every app can be folded (confirmConnect settles each one), so waiting connections are hidden and their removal
  // retried whatever the apps; read-only callers (like MCP list_integrations) and non-admins never mutate.
  if (mine.length) {
    try {
      const { backfillProfiles, PROFILE_READER_APPS } = await import("./account-profiles");
      const shouldProbe = (app: string) => canPostTo(app) || PROFILE_READER_APPS.has(app);
      ({ profiles, merged, stuck } = await backfillProfiles(deps, cp, auth.orgId, userId, mine, shouldProbe, { settle: !opts.readOnly && isAdmin(auth) }));
    } catch (err) { deps.log?.warn("social.profiles_failed", { error: err instanceof Error ? err.message.slice(0, 200) : String(err) }); }
  }
  // SOC1: whether LinkedIn granted organization access (company Pages), read from the login's granted scope.
  const soc1 = featureOn(deps, "socialMultiSoc1");
  const orgScope = (a: CpAccount) => { const v = (a as unknown as { state?: { val?: { scope?: unknown; scopes?: unknown } } }).state?.val; const sc = v?.scope ?? v?.scopes; return /w_organization_social/.test(typeof sc === "string" ? sc : Array.isArray(sc) ? sc.join(",") : ""); };
  return mine
    .filter((a) => !merged.has(a.id))
    .map((a) => { const v0 = withProfile(viewOf(a), profiles.get(a.id)); const v = stuck.has(a.id) ? { ...v0, removalStuck: true } : v0; return soc1 && v.app === "linkedin" ? { ...v, companyPages: orgScope(a) } : v; })
    .filter((v) => !(v.status === "pending" && Date.parse(v.createdAt) < staleBefore))
    .sort((a, b) => a.appName.localeCompare(b.appName) || a.createdAt.localeCompare(b.createdAt));
}

/** One account, only when it belongs to this workspace. */
export async function ownAccount(cp: Composio, orgId: string, id: string): Promise<CpAccount> {
  if (!/^[\w-]{3,64}$/.test(id)) throw new HttpError(404, "not_found", "That connection was not found.");
  let a: CpAccount;
  try { a = await cp.account(id); } catch (err) { return toHttp(err); }
  if (a.user_id !== platformUserId(cp, orgId)) throw new HttpError(404, "not_found", "That connection was not found.");
  return a;
}

type Scheme = { managed: true } | { scheme: string };

const OAUTH_SCHEMES = new Set(["OAUTH2", "OAUTH1", "OAUTH1A", "DCR_OAUTH"]);
const FIELD_SCHEMES = ["API_KEY", "BEARER_TOKEN", "BASIC", "BASIC_WITH_JWT"] as const;

/** How an app connects: the platform's managed sign in, a self registering sign in, or the person's own key.
 * The toolkit list carries auth_schemes; the single toolkit read does not, it carries composio_managed_auth_schemes
 * and auth_config_details[].mode, so every source counts. */
export function schemeFor(t: Pick<CpToolkit, "auth_schemes" | "composio_managed_auth_schemes" | "no_auth" | "auth_config_details">): Scheme | null {
  if (t.no_auth) return null;
  const managed = (t.composio_managed_auth_schemes ?? []).filter((s) => s && s !== "NO_AUTH");
  if (managed.length) return { managed: true };
  const schemes = [...(t.auth_schemes ?? []), ...(t.auth_config_details ?? []).map((d) => d?.mode ?? "")].map((s) => s.toUpperCase());
  if (!schemes.length || schemes.every((s) => s === "NO_AUTH" || !s)) return null;
  if (schemes.includes("DCR_OAUTH")) return { managed: true };
  for (const s of [...FIELD_SCHEMES, "GOOGLE_SERVICE_ACCOUNT"]) if (schemes.includes(s)) return { scheme: s };
  return null;
}

function authSchemeOf(c: CpAuthConfig): string {
  return String(c.auth_scheme ?? c.authScheme ?? "").toUpperCase();
}

function pickExistingAuthConfig(existing: CpAuthConfig[], scheme: Scheme | null): CpAuthConfig | undefined {
  const enabled = existing.filter((c) => (c.status ?? "ENABLED").toUpperCase() !== "DISABLED");
  if (!enabled.length) return undefined;
  // Always honor an enabled custom OAuth config first if an operator set up a developer app in the platform dashboard.
  const customOauth = enabled.find((c) => c.is_composio_managed !== true && OAUTH_SCHEMES.has(authSchemeOf(c)));
  if (customOauth) return customOauth;
  if (scheme && "managed" in scheme) {
    return enabled.find((c) => c.is_composio_managed === true) ?? enabled[0];
  }
  if (scheme) {
    return enabled.find((c) => authSchemeOf(c) === scheme.scheme) ?? enabled[0];
  }
  return enabled[0];
}

/** Reuses the project's sign in setup for this app (preferring custom OAuth when present), or creates it cleanly. */
async function authConfigFor(cp: Composio, app: string, scheme: Scheme, existing?: CpAuthConfig[]): Promise<{ id: string; scheme: string }> {
  const list = existing ?? await cp.authConfigs(app);
  const fit = pickExistingAuthConfig(list, scheme);
  if (fit) return { id: fit.id, scheme: authSchemeOf(fit) || ("managed" in scheme ? "OAUTH2" : scheme.scheme) };
  const id = await cp.createAuthConfig(app, scheme, `Multies ${appLabel(app)}`);
  return { id, scheme: "managed" in scheme ? "OAUTH2" : scheme.scheme };
}

export interface ConnectFieldSpec {
  name: string;
  label: string;
  description: string;
  type: string;
  required: boolean;
  secret: boolean;
}

export interface ConnectRequirements {
  app: string;
  appName: string;
  mode: "oauth_redirect" | "direct_fields" | "direct_social" | "native" | "needs_setup";
  scheme: string | null;
  fields: ConnectFieldSpec[];
  nativeRoute?: string;
}

const SECRET_FIELD_RE = /key|token|secret|password|pass|credential|private/i;

function defaultFieldsForScheme(scheme: string): ConnectFieldSpec[] {
  if (scheme === "API_KEY") {
    return [{ name: "api_key", label: "API key", description: "Paste the API key from your app settings.", type: "string", required: true, secret: true }];
  }
  if (scheme === "BEARER_TOKEN") {
    return [{ name: "token", label: "Access token", description: "Paste your personal or app bearer token.", type: "string", required: true, secret: true }];
  }
  if (scheme === "BASIC" || scheme === "BASIC_WITH_JWT") {
    return [
      { name: "username", label: "Username", description: "Account username or email.", type: "string", required: true, secret: false },
      { name: "password", label: "Password or API token", description: "Account password or API token.", type: "string", required: true, secret: true },
    ];
  }
  return [];
}

function mapField(f: CpField, required: boolean): ConnectFieldSpec | null {
  const name = (f.name ?? "").trim();
  if (!name) return null;
  const label = (f.displayName ?? f.display_name ?? name.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase())).trim();
  return {
    name,
    label,
    description: (f.description ?? "").trim(),
    type: (f.type ?? "string").toLowerCase(),
    required,
    secret: SECRET_FIELD_RE.test(name) || f.type?.toLowerCase() === "password",
  };
}

export function extractToolkitFields(t: Pick<CpToolkit, "auth_config_details">, scheme: Scheme | null): ConnectFieldSpec[] {
  const details = t.auth_config_details ?? [];
  const want = scheme && "scheme" in scheme ? scheme.scheme.toUpperCase() : null;
  const match = (want ? details.find((d) => (d.mode ?? "").toUpperCase() === want) : undefined) ?? details[0];
  const init = match?.fields?.connected_account_initiation;
  const req = (init?.required ?? []).map((f) => mapField(f, true)).filter((x): x is ConnectFieldSpec => !!x);
  const opt = (init?.optional ?? []).map((f) => mapField(f, false)).filter((x): x is ConnectFieldSpec => !!x);
  const combined = [...req, ...opt];
  if (combined.length) return combined;
  return want ? defaultFieldsForScheme(want) : [];
}

const APP_SLUG = /^[a-z0-9_]{1,64}$/;
const DIRECT_SOCIAL_SLUGS = new Set(["tiktok", "threads"]);

export function callbackUrl(deps: Deps, app: string, replacesAccountId?: string) {
  // P1 layout: networks used in Social return to Social, Accounts; every other app returns to Settings, Connections.
  const page = canPostTo(app) || app === "youtube" ? "/app/social/accounts" : "/app/settings/apps";
  const u = new URL(`${deps.config.appUrl}${page}`);
  u.searchParams.set("app", app);
  if (replacesAccountId) u.searchParams.set("replaces", replacesAccountId);
  return u.toString();
}

export async function inspectConnectRequirements(deps: Deps, auth: AuthContext, app: string): Promise<ConnectRequirements> {
  if (!isAdmin(auth)) throw forbidden("Only owners and admins can inspect app setup.");
  if (!APP_SLUG.test(app)) throw new HttpError(404, "not_found", "That app was not found.");
  if (DIRECT_SOCIAL_SLUGS.has(app)) {
    return { app, appName: appLabel(app), mode: "direct_social", scheme: "OAUTH2", fields: [], nativeRoute: "/app/social/accounts" };
  }
  if (app === "xero" && deps.config.xero) {
    return { app, appName: appLabel(app), mode: "native", scheme: "OAUTH2", fields: [], nativeRoute: "/app/settings/apps#xero" };
  }
  const cp = platform(deps);
  limitRead(auth.orgId);
  try {
    const [toolkit, existing] = await Promise.all([cp.toolkit(app), cp.authConfigs(app).catch(() => [] as CpAuthConfig[])]);
    const scheme = schemeFor(toolkit);
    const activeCfg = pickExistingAuthConfig(existing, scheme);
    if (!activeCfg && !scheme) {
      return { app, appName: appLabel(app), mode: "needs_setup", scheme: null, fields: [] };
    }
    const defaultManagedScheme = !(toolkit.composio_managed_auth_schemes ?? []).length && (
      (toolkit.auth_schemes ?? []).some((s) => s.toUpperCase() === "DCR_OAUTH")
      || (toolkit.auth_config_details ?? []).some((d) => (d.mode ?? "").toUpperCase() === "DCR_OAUTH")
    ) ? "DCR_OAUTH" : "OAUTH2";
    const resolvedScheme = activeCfg ? authSchemeOf(activeCfg) || (scheme && "scheme" in scheme ? scheme.scheme : defaultManagedScheme) : (scheme && "scheme" in scheme ? scheme.scheme : defaultManagedScheme);
    const isFieldScheme = (FIELD_SCHEMES as readonly string[]).includes(resolvedScheme) || resolvedScheme === "GOOGLE_SERVICE_ACCOUNT";
    if (isFieldScheme) {
      const fields = extractToolkitFields(toolkit, { scheme: resolvedScheme });
      return { app, appName: appLabel(app), mode: fields.length ? "direct_fields" : "oauth_redirect", scheme: resolvedScheme, fields };
    }
    return { app, appName: appLabel(app), mode: "oauth_redirect", scheme: resolvedScheme, fields: [] };
  } catch (err) { return toHttp(err); }
}

export async function startConnect(deps: Deps, auth: AuthContext, app: string, ip?: string | null): Promise<{ redirectUrl: string; accountId: string }> {
  if (!isAdmin(auth)) throw forbidden("Only owners and admins can connect apps.");
  if (!APP_SLUG.test(app)) throw new HttpError(404, "not_found", "That app was not found.");
  if (DIRECT_SOCIAL_SLUGS.has(app)) {
    throw new HttpError(409, "use_direct_social", `Connect ${appLabel(app)} from Social accounts.`);
  }
  const cp = platform(deps);
  limitWrite(auth.orgId);
  try {
    const [toolkit, existing] = await Promise.all([cp.toolkit(app), cp.authConfigs(app).catch(() => [] as CpAuthConfig[])]);
    const scheme = schemeFor(toolkit);
    const activeCfg = pickExistingAuthConfig(existing, scheme);
    if (!activeCfg && !scheme) throw new HttpError(409, "needs_setup", `${appLabel(app)} is not ready to connect yet. We are setting it up.`);
    const resolved = activeCfg
      ? { id: activeCfg.id, scheme: authSchemeOf(activeCfg) }
      : await authConfigFor(cp, app, scheme!, existing);
    const link = await cp.link(resolved.id, platformUserId(cp, auth.orgId), callbackUrl(deps, app));
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "integration.connect_started", targetType: "integration", targetId: link.accountId, metadata: { app }, ip: ip ?? null });
    return link;
  } catch (err) { return toHttp(err); }
}

export async function connectWithFields(
  deps: Deps,
  auth: AuthContext,
  app: string,
  fields: Record<string, string>,
  label?: string | null,
  ip?: string | null,
): Promise<ConnectedAccountView> {
  if (!isAdmin(auth)) throw forbidden("Only owners and admins can connect apps.");
  if (!APP_SLUG.test(app)) throw new HttpError(404, "not_found", "That app was not found.");
  if (DIRECT_SOCIAL_SLUGS.has(app)) {
    throw new HttpError(409, "use_direct_social", `Connect ${appLabel(app)} from Social accounts.`);
  }
  const cp = platform(deps);
  limitWrite(auth.orgId);
  try {
    const [toolkit, existing] = await Promise.all([cp.toolkit(app), cp.authConfigs(app).catch(() => [] as CpAuthConfig[])]);
    const scheme = schemeFor(toolkit);
    const activeCfg = pickExistingAuthConfig(existing, scheme);
    if (!activeCfg && !scheme) throw new HttpError(409, "needs_setup", `${appLabel(app)} is not ready to connect yet.`);
    const effectiveScheme = activeCfg ? (authSchemeOf(activeCfg) || (scheme && "scheme" in scheme ? scheme.scheme : "API_KEY")) : (scheme && "scheme" in scheme ? scheme.scheme : "API_KEY");
    const specs = extractToolkitFields(toolkit, { scheme: effectiveScheme });
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (typeof v === "string" && v.trim()) cleaned[k.trim()] = v.trim();
    }
    const missing = specs.filter((s) => s.required && !cleaned[s.name]);
    if (missing.length) {
      throw new HttpError(422, "missing_fields", `Enter ${missing.map((m) => m.label).join(", ")}.`);
    }
    if (!Object.keys(cleaned).length) {
      throw new HttpError(422, "missing_fields", "Enter the required connection details.");
    }
    const resolved = activeCfg
      ? { id: activeCfg.id, scheme: effectiveScheme }
      : await authConfigFor(cp, app, scheme ?? { scheme: effectiveScheme }, existing);
    const acct = await cp.createConnectedAccount(resolved.id, platformUserId(cp, auth.orgId), resolved.scheme, cleaned, label);
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "integration.connect_started", targetType: "integration", targetId: acct.id, metadata: { app, via: "fields" }, ip: ip ?? null });
    const view = await confirmConnect(deps, auth, acct.id, ip);
    const trimmedLabel = label?.trim().slice(0, 80);
    return trimmedLabel && !view.label ? { ...view, label: trimmedLabel } : view;
  } catch (err) { return toHttp(err); }
}

/** The person came back from the connect page: read the account and record it. */
export async function confirmConnect(deps: Deps, auth: AuthContext, accountId: string, ip?: string | null, replacesAccountId?: string | null): Promise<ConnectedAccountView> {
  // Confirming can fold an older connection into this one (and remove it), so it is an admin action like connect.
  if (!isAdmin(auth)) throw forbidden("Only owners and admins can connect apps.");
  const cp = platformForId(deps);
  limitWrite(auth.orgId);
  const a = await ownAccount(cp, auth.orgId, accountId);
  let view = viewOf(a);
  if (view.status === "active") {
    try {
      const { settleAccount } = await import("./account-profiles");
      const r = await settleAccount(deps, cp, auth.orgId, platformUserId(cp, auth.orgId), a, { userId: auth.userId, email: auth.email, ip: ip ?? null });
      view = { ...withProfile(view, r.profile), refreshed: r.merged.length > 0 };
    } catch (err) {
      deps.log?.warn("integration.settle_failed", { app: view.app, error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
      view = { ...view, refreshed: false, warning: SETTLE_WARNING };
    }
    // When reconnect created a fresh account id (fallback link), retire the replaced predecessor cleanly.
    if (replacesAccountId && replacesAccountId !== a.id && /^[\w-]{3,64}$/.test(replacesAccountId)) {
      try {
        const old = await ownAccount(cp, auth.orgId, replacesAccountId);
        if ((old.toolkit?.slug ?? "") === view.app) {
          const { pointerSteps } = await import("./account-profiles");
          for (const step of pointerSteps(auth.orgId, old.id, a.id)) await deps.db.run(step).catch(() => undefined);
          await cp.remove(old.id).catch(() => undefined);
          view = { ...view, refreshed: true };
        }
      } catch { /* predecessor already removed or not owned */ }
    }
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "integration.connected", targetType: "integration", targetId: a.id, metadata: { app: view.app, refreshed: view.refreshed === true, ...(view.warning ? { checked: false } : {}) }, ip: ip ?? null });
  }
  return view;
}

/** Said when a live connection could not be checked against the workspace's other connections. */
export const SETTLE_WARNING = "Connected. We could not check whether this account was already connected, so it may show twice. If it does, disconnect the older one.";

export async function reconnect(deps: Deps, auth: AuthContext, accountId: string, ip?: string | null): Promise<{ redirectUrl: string; accountId: string }> {
  if (!isAdmin(auth)) throw forbidden("Only owners and admins can reconnect apps.");
  const cp = platformForId(deps);
  limitWrite(auth.orgId);
  const a = await ownAccount(cp, auth.orgId, accountId);
  const app = a.toolkit?.slug ?? "";
  try {
    let redirectUrl: string | null = null;
    let nextAccountId = a.id;
    try { redirectUrl = (await cp.refresh(a.id, callbackUrl(deps, app))).redirectUrl; } catch (err) {
      if (!(err instanceof IntegrationError) || err.code === "not_configured") throw err;
    }
    if (!redirectUrl) {
      // No sign in to renew here (or /refresh is unavailable): start a fresh connection while tagging the predecessor.
      if (!a.auth_config?.id) throw new HttpError(409, "needs_setup", "Disconnect this account and connect it again.");
      const linked = await cp.link(a.auth_config.id, platformUserId(cp, auth.orgId), callbackUrl(deps, app, a.id));
      redirectUrl = linked.redirectUrl;
      nextAccountId = linked.accountId;
    }
    await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "integration.reconnect_started", targetType: "integration", targetId: a.id, metadata: { app, nextAccountId }, ip: ip ?? null });
    return { redirectUrl, accountId: nextAccountId };
  } catch (err) { return toHttp(err); }
}

export async function disconnect(deps: Deps, auth: AuthContext, accountId: string, ip?: string | null): Promise<{ ok: true }> {
  if (!isAdmin(auth)) throw forbidden("Only owners and admins can disconnect apps.");
  const cp = platformForId(deps);
  limitWrite(auth.orgId);
  const a = await ownAccount(cp, auth.orgId, accountId);
  try { await cp.remove(a.id); } catch (err) { return toHttp(err); }
  // SOC1: the Pages chosen through this login go with it.
  if (featureOn(deps, "socialMultiSoc1")) await (await import("./social-pages-soc1")).dropForAccount(deps, auth.orgId, a.id).catch(() => 0);
  await audit(deps.db, { orgId: auth.orgId, actorUserId: auth.userId, actorEmail: auth.email, action: "integration.disconnected", targetType: "integration", targetId: a.id, metadata: { app: a.toolkit?.slug ?? null }, ip: ip ?? null });
  return { ok: true };
}

/* ---------------------------------------------------------------- health checks & universal tool execution */

export interface ConnectionTestResult {
  ok: boolean;
  accountId: string;
  app: string;
  status: AccountStatus;
  code: string | null;
  message: string;
  profile: { name: string | null; avatarUrl: string | null } | null;
  toolCount: number | null;
  checkedAt: string;
}

const TOOL_CACHE_TTL_MS = 10 * 60_000;
const toolkitToolsCache = new Map<string, { at: number; tools: CpTool[] }>();

export async function listAccountTools(deps: Deps, auth: AuthContext, accountId: string, search?: string): Promise<{ app: string; accountId: string; tools: CpTool[] }> {
  const cp = platformForId(deps);
  limitRead(auth.orgId);
  const a = await ownAccount(cp, auth.orgId, accountId);
  const app = a.toolkit?.slug ?? "";
  if (!app) throw new HttpError(404, "not_found", "That app was not found.");
  const now = deps.now().getTime();
  let hit = toolkitToolsCache.get(app);
  if (!hit || now - hit.at > TOOL_CACHE_TTL_MS) {
    let tools: CpTool[];
    try { tools = await cp.listTools(app, { limit: 100 }); } catch (err) { return toHttp(err); }
    hit = { at: now, tools };
    toolkitToolsCache.set(app, hit);
  }
  const q = (search ?? "").trim().toLowerCase();
  const tools = q
    ? hit.tools.filter((t) => t.slug.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q))
    : hit.tools;
  return { app, accountId: a.id, tools };
}

const TOOL_SLUG_RE = /^[A-Z0-9_]{2,120}$/i;

export async function executeAccountTool(
  deps: Deps,
  auth: AuthContext,
  accountId: string,
  toolSlug: string,
  args: Record<string, unknown>,
  ipOrOpts?: string | null | { ip?: string | null; allowMemberRead?: boolean },
): Promise<{ ok: boolean; data: Record<string, unknown>; error: string | null }> {
  const opts = typeof ipOrOpts === "object" && ipOrOpts !== null ? ipOrOpts : { ip: ipOrOpts ?? null, allowMemberRead: false };
  const ip = opts.ip ?? null;
  if (!TOOL_SLUG_RE.test(toolSlug)) throw new HttpError(422, "bad_tool", "That action identifier is not valid.");
  if (!isAdmin(auth)) {
    const { isReadOnlyToolSlug } = await import("./composio");
    if (!(opts.allowMemberRead && isReadOnlyToolSlug(toolSlug))) {
      throw forbidden("Only owners and admins can run app actions.");
    }
  }
  const cp = platformForId(deps);
  limitWrite(auth.orgId);
  const a = await ownAccount(cp, auth.orgId, accountId);
  if (statusOf(a.status) !== "active") {
    throw new HttpError(409, "not_active", "This connection is not active. Reconnect it first.");
  }
  const app = a.toolkit?.slug ?? "";
  const prefix = `${app.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_`;
  const listRes = await listAccountTools(deps, auth, a.id).catch(() => null);
  const known = listRes?.tools.find((t) => t.slug.toUpperCase() === toolSlug.toUpperCase());
  if (!known && !toolSlug.toUpperCase().startsWith(prefix)) {
    throw new HttpError(422, "bad_tool", `That action does not belong to ${appLabel(app)}.`);
  }
  const slugToRun = known?.slug ?? toolSlug;
  const uid = platformUserId(cp, auth.orgId);
  let res: { ok: boolean; data: Record<string, unknown>; error: string | null };
  try {
    res = await cp.execute(slugToRun, a.id, uid, args, { ...(known?.version ? { version: known.version } : {}) });
  } catch (err) {
    return toHttp(err);
  }
  await audit(deps.db, {
    orgId: auth.orgId,
    actorUserId: auth.userId,
    actorEmail: auth.email,
    action: "integration.tool_executed",
    targetType: "integration",
    targetId: a.id,
    metadata: { app, toolSlug: slugToRun, ok: res.ok },
    ip: ip ?? null,
  });
  return res;
}

export async function testAccountConnection(deps: Deps, auth: AuthContext, accountId: string): Promise<ConnectionTestResult> {
  const cp = platformForId(deps);
  limitRead(auth.orgId);
  const a = await ownAccount(cp, auth.orgId, accountId);
  const app = a.toolkit?.slug ?? "";
  const st = statusOf(a.status);
  const checkedAt = deps.now().toISOString();
  if (st !== "active") {
    return {
      ok: false,
      accountId: a.id,
      app,
      status: st,
      code: st === "pending" ? "not_finished" : "reconnect",
      message: st === "pending" ? "Finish connecting this account first." : "This connection expired. Reconnect it to continue.",
      profile: null,
      toolCount: null,
      checkedAt,
    };
  }
  let profile: { name: string | null; avatarUrl: string | null } | null = null;
  let code: string | null = null;
  let message = `${appLabel(app)} connection is active.`;
  let ok = true;

  const socialMod = await import("./social");
  const profMod = await import("./account-profiles");
  if (canPostTo(app) || app === "youtube") {
    const rows = await socialMod.accountHealth(deps, auth, { fresh: true });
    const hit = rows.find((r) => r.accountId === a.id);
    if (hit && !hit.ok) {
      ok = false;
      code = hit.code;
      message = hit.text ?? "Needs attention. Reconnect this account.";
    }
  }
  if (profMod.PROFILE_READER_APPS.has(app)) {
    try {
      const p = await profMod.readProfile({ cp, userId: platformUserId(cp, auth.orgId), accountId: a.id, text: "", imageUrl: null, image: null, target: null, now: deps.now() }, app, { throwOnAuth: true });
      if (p) {
        profile = { name: p.name, avatarUrl: p.avatarUrl };
        if (isAdmin(auth)) {
          await profMod.settleAccount(deps, cp, auth.orgId, platformUserId(cp, auth.orgId), a, { userId: auth.userId, email: auth.email }).catch(() => undefined);
        }
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (/reconnect|401|expired|revoked/i.test(raw)) {
        ok = false;
        code = "reconnect";
        message = "Sign in expired. Reconnect this account.";
      } else if (/permission|403/i.test(raw)) {
        ok = false;
        code = "no_permission";
        message = "Required permissions were not granted.";
      }
    }
  }

  // A provider outage or missing identity can still leave a cached catalog
  // of tools. That catalog cannot verify the user's current credentials.
  if (ok && profMod.PROFILE_READER_APPS.has(app) && !profile) {
    ok = false;
    code = "unverified";
    message = "Could not verify the account with the provider. Test again shortly.";
  }
  const toolsRes = ok ? await listAccountTools(deps, auth, a.id).catch(() => null) : null;
  const toolCount = toolsRes ? toolsRes.tools.length : null;
  if (ok && !profile && toolCount === null) {
    ok = false;
    code = "unverified";
    message = "Could not check this connection. Test again shortly.";
  }
  if (ok && profile && profile.name) {
    message = `Connected as ${profile.name}${toolCount !== null ? ` (${toolCount} actions ready)` : ""}.`;
  } else if (ok && toolCount !== null) {
    message = `${appLabel(app)} is active (${toolCount} actions ready).`;
  }

  return { ok, accountId: a.id, app, status: st, code, message, profile, toolCount, checkedAt };
}

/* ---------------------------------------------------------------- targets (pages, boards) */

export interface TargetOption { id: string; name: string }

/** Digs a list out of a tool's answer: the platform wraps answers differently per network. */
export function findList(data: unknown, keys = ["data", "items", "pages", "boards", "response_data"]): Record<string, unknown>[] {
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  if (!data || typeof data !== "object") return [];
  for (const k of keys) {
    const v = (data as Record<string, unknown>)[k];
    if (Array.isArray(v)) return v as Record<string, unknown>[];
    if (v && typeof v === "object") { const inner = findList(v, keys); if (inner.length) return inner; }
  }
  return [];
}

/**
 * SOCFIX: the Page, board or community this workspace last chose for one account (newest of its last 50 posts), so the
 * composer can offer it again. Two small reads; nothing new is stored.
 */
export async function lastTarget(deps: Deps, auth: AuthContext, accountId: string): Promise<TargetOption | null> {
  const recent = await deps.db.select({ id: socialPosts.id }).from(socialPosts).where(eq(socialPosts.orgId, auth.orgId)).orderBy(desc(socialPosts.createdAt)).limit(50).all();
  if (!recent.length) return null;
  const rows = await deps.db.select({ postId: socialPostTargets.postId, target: socialPostTargets.target, targetName: socialPostTargets.targetName }).from(socialPostTargets)
    .where(and(eq(socialPostTargets.accountId, accountId), inIds(socialPostTargets.postId, recent.map((r) => r.id)))).all();
  const order = new Map(recent.map((r, i) => [r.id, i]));
  const best = rows.filter((r) => (r.target ?? "").trim()).sort((x, y) => order.get(x.postId)! - order.get(y.postId)!)[0];
  return best ? { id: best.target!, name: (best.targetName ?? best.target!).slice(0, 200) } : null;
}

export async function listTargets(deps: Deps, auth: AuthContext, accountId: string): Promise<TargetOption[]> {
  const cp = platformForId(deps);
  limitRead(auth.orgId);
  const a = await ownAccount(cp, auth.orgId, accountId);
  const app = a.toolkit?.slug ?? "";
  const uid = platformUserId(cp, auth.orgId);
  const pick = (rows: Record<string, unknown>[]) => rows
    .map((r) => ({ id: String(r.id ?? ""), name: String(r.name ?? r.title ?? r.id ?? "") }))
    .filter((r) => r.id).slice(0, 100);
  try {
    if (app === "facebook") {
      // SOC1: once an admin chose Pages for this login, only those are offered (the phone app uses this list too).
      if (featureOn(deps, "socialMultiSoc1")) {
        const chosen = await (await import("./social-pages-soc1")).chosenFor(deps, auth.orgId, a.id);
        if (chosen.length) return chosen;
      }
      const r = await cp.execute("FACEBOOK_GET_USER_PAGES", a.id, uid, { fields: "id,name" });
      return pick(findList(r.data));
    }
    if (app === "pinterest") {
      const r = await cp.execute("PINTEREST_LIST_BOARDS", a.id, uid, { page_size: 100 });
      // SOCFIX: a refused read is an error the picker can retry, never a silent "no boards".
      if (!r.ok) throw new IntegrationError("unavailable", "Pinterest didn't list the boards. Try again.");
      return pick(findList(r.data));
    }
    return [];
  } catch (err) { return toHttp(err); }
}
