/**
 * OAuth 2.1 for the MCP endpoint (round 20), so Claude, ChatGPT, Cursor and other MCP clients can add
 * Multies by its URL and sign in, instead of pasting an API key.
 *
 * - Dynamic client registration (RFC 7591): public clients only, PKCE with S256 is required.
 * - A grant is one person's sign in of one client to one workspace, as read only or read and write.
 * - The authorisation code and the refresh token carry the grant id and are kept only as hashes.
 * - Access tokens are signed with a key derived from APP_SECRET and never stored (0 writes). Each use
 *   reads the grant, so a revoke in Settings takes effect on the next request.
 * - Round 2: one person may sign in the same client on several devices; each sign in is its own grant and they live
 *   side by side, up to MAX_GRANTS_PER_CLIENT per person, workspace and client id (the oldest beyond ends, audited
 *   as oauth.disconnected with reason "limit"). Settings shows them as one row; Disconnect on it ends them all.
 * - D1 writes: registration 1 row; sign in 1 (grant row); code exchange 2 plus any grant ended by the cap;
 *   refresh 2; revoke 2; last used at most once an hour per grant (2). API keys keep working unchanged.
 */
import { and, desc, eq, gt, isNotNull, isNull, ne, notInArray } from "drizzle-orm";
import type { AuthContext, Deps } from "../../context";
import { members, oauthClients, oauthGrants, organizations, users } from "../../db/schema";
import { hmacSha256Hex, newId, randomToken, safeEqual, sha256Hex, tryFromB64 } from "../../lib/crypto";
import { HttpError, notFound } from "../../lib/errors";
import { inIds } from "../../lib/sql-chunks";
import type { ApiKeyAuth, ApiKeyScope } from "./api-keys";
import { deferrableWrite } from "../write-priority";
import { ssoBlocks } from "../../auth/session";
import { READ_SCOPES, grantedScopes, normalizeScopes, scopeChips, splitToolList, withToolList } from "../../lib/api-scopes";
import { audit } from "../audit";

export const ACCESS_TOKEN_TTL_S = 3600;
export const REFRESH_TOKEN_TTL_MS = 90 * 24 * 3600_000;
export const CODE_TTL_MS = 60_000;
/** last_used_at is written at most this often per grant (D1 daily write budget). */
export const GRANT_LAST_USED_EVERY_MS = 60 * 60_000;
export const OAUTH_SCOPES = ["mcp:read", "mcp:write"] as const;
/** Round 2: live sign ins one person may keep of one client in one workspace (devices); the oldest beyond ends. */
export const MAX_GRANTS_PER_CLIENT = 10;
/** Words MCP clients add from OpenID that are not a Multies scope. They are ignored, not a failed sign-in. */
const IGNORED_OAUTH_SCOPES = new Set(["openid", "profile", "email", "offline_access"]);
const MAX_REDIRECT_URIS = 10;

/** An OAuth error in the shape RFC 6749 section 5.2 asks for. */
export class OAuthError extends Error {
  constructor(public status: number, public error: string, public description: string) { super(description); }
  body() { return { error: this.error, error_description: this.description }; }
}

const b64url = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
// R49: the shared tolerant decode; a token part that is not base64url reads as "" so JSON.parse fails and the token is refused (401), never an atob throw.
const fromB64url = (s: string) => { const b = tryFromB64(s); return b ? new TextDecoder().decode(b) : ""; };

/** S256 of a PKCE verifier, base64url without padding (RFC 7636). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  let bin = "";
  for (const b of digest) bin += String.fromCharCode(b);
  return b64url(bin);
}

/**
 * Redirect URIs a client may register: https anywhere, http only on this machine (loopback, for
 * desktop clients), and app schemes such as cursor:// or vscode://. Never script, data or file URLs,
 * and never a fragment.
 */
export function checkRedirectUri(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new OAuthError(400, "invalid_redirect_uri", `Not a valid URL: ${raw.slice(0, 200)}`); }
  if (raw.length > 2000) throw new OAuthError(400, "invalid_redirect_uri", "A redirect URI can be at most 2,000 characters.");
  if (u.hash) throw new OAuthError(400, "invalid_redirect_uri", "A redirect URI can't have a fragment.");
  const scheme = u.protocol.slice(0, -1).toLowerCase();
  if (scheme === "https") return raw;
  if (scheme === "http") {
    if (["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return raw;
    throw new OAuthError(400, "invalid_redirect_uri", "Plain http redirect URIs are allowed only for localhost.");
  }
  if (["javascript", "data", "file", "blob", "vbscript", "about", "ftp", "ws", "wss"].includes(scheme)) throw new OAuthError(400, "invalid_redirect_uri", `The ${scheme}: scheme can't be a redirect URI.`);
  if (!/^[a-z][a-z0-9+.-]*$/.test(scheme)) throw new OAuthError(400, "invalid_redirect_uri", "That redirect URI scheme is not valid.");
  return raw;
}

export interface ClientRegistration { redirect_uris?: unknown; client_name?: unknown; client_uri?: unknown; token_endpoint_auth_method?: unknown; grant_types?: unknown; response_types?: unknown }

/** RFC 7591 registration. One row, no index. */
export async function registerClient(deps: Deps, input: ClientRegistration) {
  const uris = Array.isArray(input.redirect_uris) ? input.redirect_uris : [];
  if (!uris.length || uris.some((u) => typeof u !== "string")) throw new OAuthError(400, "invalid_redirect_uri", "Send redirect_uris: a list of one or more URLs.");
  if (uris.length > MAX_REDIRECT_URIS) throw new OAuthError(400, "invalid_redirect_uri", `Up to ${MAX_REDIRECT_URIS} redirect URIs per client.`);
  const redirectUris = (uris as string[]).map(checkRedirectUri);
  const method = input.token_endpoint_auth_method ?? "none";
  if (method !== "none") throw new OAuthError(400, "invalid_client_metadata", "Multies registers public clients: use token_endpoint_auth_method none with PKCE.");
  const grantTypes = Array.isArray(input.grant_types) ? input.grant_types : ["authorization_code", "refresh_token"];
  if (grantTypes.some((g) => g !== "authorization_code" && g !== "refresh_token")) throw new OAuthError(400, "invalid_client_metadata", "Supported grant types: authorization_code and refresh_token.");
  const name = typeof input.client_name === "string" && input.client_name.trim() ? input.client_name.trim().slice(0, 80) : "An MCP client";
  let clientUri: string | null = null;
  if (typeof input.client_uri === "string" && /^https:\/\//.test(input.client_uri) && input.client_uri.length <= 500) clientUri = input.client_uri;
  const id = newId("mcpc");
  const now = deps.now();
  await deps.db.insert(oauthClients).values({ id, name, redirectUris: JSON.stringify(redirectUris), clientUri, createdAt: now });
  return {
    client_id: id, client_id_issued_at: Math.floor(now.getTime() / 1000), client_name: name, redirect_uris: redirectUris,
    ...(clientUri ? { client_uri: clientUri } : {}),
    token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
  };
}

export async function getClient(deps: Deps, clientId: string) {
  const row = await deps.db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get();
  if (!row) return null;
  return { ...row, redirectUris: JSON.parse(row.redirectUris) as string[] };
}

export interface AuthorizeRequest { client_id?: string; redirect_uri?: string; response_type?: string; code_challenge?: string; code_challenge_method?: string; scope?: string; state?: string; resource?: string }

/** Keys that must appear once. RFC 6749 section 3.1: request parameters must not be included more than once. */
const SINGLE_AUTHORIZE_KEYS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource"] as const;

/**
 * Reads an authorisation request from its query string. The consent screen (GET) and Allow or Cancel (POST)
 * both read the raw link with this, so what is approved is exactly what was shown: a repeated client_id,
 * redirect_uri or code_challenge is refused instead of one side reading the first value and the other the last.
 * A repeated `scope` is joined.
 */
export function parseAuthorizeQuery(params: URLSearchParams): AuthorizeRequest {
  const q: Record<string, string> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    if (key === "scope") { q.scope = all.join(" "); continue; }
    if (all.length > 1 && (SINGLE_AUTHORIZE_KEYS as readonly string[]).includes(key)) {
      throw new OAuthError(400, "invalid_request", `This sign in link repeats ${key}. Start again from the app you are connecting.`);
    }
    q[key] = all[0] ?? "";
  }
  return q as AuthorizeRequest;
}

/**
 * Checks an authorisation request. Errors that make the redirect URI untrustworthy are shown to the
 * person (never redirected); the rest go back to the client as ?error=.
 */
export async function checkAuthorizeRequest(deps: Deps, q: AuthorizeRequest) {
  if (!q.client_id) throw new OAuthError(400, "invalid_request", "This sign in link has no client_id. Start again from the app you are connecting.");
  const client = await getClient(deps, q.client_id);
  if (!client) throw new OAuthError(400, "invalid_client", "This app is not registered with Multies. Start again from the app you are connecting.");
  const redirectUri = q.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) throw new OAuthError(400, "invalid_request", "The redirect address does not match what this app registered.");
  if (q.response_type !== "code") throw new OAuthError(400, "unsupported_response_type", "Only response_type=code is supported.");
  if (!q.code_challenge || q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) throw new OAuthError(400, "invalid_request", "PKCE is required: send code_challenge with code_challenge_method=S256.");
  const requestedScope = requestedScopeOf(q.scope);
  return { client: { id: client.id, name: client.name, clientUri: client.clientUri }, redirectUri, requestedScope, state: q.state ?? null, codeChallenge: q.code_challenge };
}

/**
 * Every scope word, including ones joined from a repeated `scope` query parameter.
 * `mcp:read` alone stays read only. No scope, or any request that includes `mcp:write`, asks for read and write.
 * `openid`, `profile`, `email` and `offline_access` are ignored. Any other word fails the sign-in.
 * A request that names scopes but none of them are Multies scopes fails too.
 */
export function requestedScopeOf(scope: string | undefined): ApiKeyScope {
  const asked = (scope ?? "").split(/\s+/).filter(Boolean);
  const multies = asked.filter((s) => (OAUTH_SCOPES as readonly string[]).includes(s));
  const unknown = asked.filter((s) => !(OAUTH_SCOPES as readonly string[]).includes(s) && !IGNORED_OAUTH_SCOPES.has(s));
  if (unknown.length) throw new OAuthError(400, "invalid_scope", `Unknown scope: ${unknown.join(" ")}. Use mcp:read or mcp:write.`);
  if (asked.length && !multies.length) throw new OAuthError(400, "invalid_scope", "No Multies scope was requested. Use mcp:read or mcp:write.");
  return multies.length && !multies.includes("mcp:write") ? "read" : "full";
}

/** Host (or scheme, for app redirects) that identifies one connected app across client ids. */
export function redirectHostOf(uri: string): string {
  try { const u = new URL(uri); return (u.host || u.protocol).toLowerCase(); } catch { return ""; }
}

/** The workspaces a person can connect: every human membership, with its role. */
export async function workspacesFor(deps: Deps, userId: string) {
  return deps.db.select({ id: organizations.id, name: organizations.name, role: members.role, suspendedAt: organizations.suspendedAt, requireSso: organizations.requireSso })
    .from(members).innerJoin(organizations, eq(organizations.id, members.organizationId))
    .where(and(eq(members.userId, userId), eq(members.kind, "human"))).all();
}

export const scopeWord = (s: ApiKeyScope) => {
  const plain = splitToolList(s).scope;
  if (plain === "read") return "mcp:read";
  if (plain === "full") return "mcp:read mcp:write";
  const g = grantedScopes(plain);
  return [...g].every((sc) => (READ_SCOPES as readonly string[]).includes(sc)) ? "mcp:read" : "mcp:read mcp:write";
};

function clampRequestedScope(requested: ApiKeyScope, chosen: ApiKeyScope): ApiKeyScope {
  const clean = splitToolList(chosen).scope;
  if (requested !== "read") return clean;
  if (clean === "full" || clean === "read") return "read";
  const onlyReads = [...grantedScopes(clean)].filter((s) => (READ_SCOPES as readonly string[]).includes(s));
  if (!onlyReads.length) return "read";
  const norm = normalizeScopes(onlyReads);
  return norm.ok ? norm.value : "read";
}

/** The person said yes: a grant row with the code's hash. Returns the URL to send the browser to. */
export async function approve(deps: Deps, user: Pick<AuthContext, "userId" | "loginMethod">, q: AuthorizeRequest, choice: { orgId: string; scope: ApiKeyScope; showOnlyUsableTools?: boolean }, issuer = deps.config.appUrl) {
  const req = await checkAuthorizeRequest(deps, q);
  const ws = (await workspacesFor(deps, user.userId)).find((w) => w.id === choice.orgId);
  if (!ws) throw new HttpError(403, "forbidden", "You are not a member of that workspace.");
  if (ws.suspendedAt) throw new HttpError(403, "workspace_suspended", "This workspace is suspended.");
  // PRIV1b (P41): the guards' "Require SSO" rule holds for the chosen workspace, not only the session's active one.
  if (ssoBlocks(ws.requireSso, ws.role, user.loginMethod)) throw new HttpError(403, "sso_required", "This workspace requires single sign on. Sign out, then sign in with your company's SSO.");
  // Never more than the app asked for.
  const scope = clampRequestedScope(req.requestedScope, choice.scope);
  const showOnlyUsableTools = scope === "full" ? false : choice.showOnlyUsableTools ?? true;
  const storedScope = withToolList(scope, showOnlyUsableTools);
  const id = newId("mcpg");
  const secret = randomToken(24);
  const code = `${id}.${secret}`;
  const now = deps.now();
  await deps.db.insert(oauthGrants).values({
    id, clientId: req.client.id, orgId: ws.id, userId: user.userId, scope: storedScope, redirectUri: req.redirectUri,
    codeHash: await sha256Hex(code), codeChallenge: req.codeChallenge, codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS), createdAt: now,
  });
  // Older live grants stay until this code is exchanged. An abandoned reconnect (closed browser, bad PKCE, expired code)
  // must not revoke the tokens the person already has.
  const url = new URL(req.redirectUri);
  url.searchParams.set("code", code);
  if (req.state) url.searchParams.set("state", req.state);
  url.searchParams.set("iss", issuer);
  return { redirectTo: url.toString(), grantId: id, scope, showOnlyUsableTools, orgId: ws.id };
}

/** The person said no: the client hears access_denied. */
export async function deny(deps: Deps, q: AuthorizeRequest) {
  const req = await checkAuthorizeRequest(deps, q);
  const url = new URL(req.redirectUri);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", "The person did not allow access.");
  if (req.state) url.searchParams.set("state", req.state);
  return { redirectTo: url.toString() };
}

// Semgrep (QUAL1): the string is the derivation label; the key is the deployment's APP_SECRET.
async function signingKey(deps: Deps) { return hmacSha256Hex(deps.config.appSecret, "multies-mcp-oauth-access-v1"); } // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret

async function issueTokens(deps: Deps, grant: typeof oauthGrants.$inferSelect) {
  const now = deps.now();
  const exp = Math.floor(now.getTime() / 1000) + ACCESS_TOKEN_TTL_S;
  const payload = b64url(JSON.stringify({ g: grant.id, exp }));
  const sig = await hmacSha256Hex(await signingKey(deps), payload);
  const access = `mm_oat_${payload}.${sig}`;
  const refresh = `mm_ort_${grant.id}.${randomToken(30)}`;
  return { access, refresh, refreshHash: await sha256Hex(refresh), refreshExpiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS) };
}

const tokenBody = (t: { access: string; refresh: string }, scope: ApiKeyScope) => ({ access_token: t.access, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_S, refresh_token: t.refresh, scope: scopeWord(scope) });

async function grantByToken(deps: Deps, token: string, prefix: string) {
  const m = token.startsWith(prefix) ? token.slice(prefix.length) : token;
  const id = m.split(".")[0];
  if (!/^mcpg_[A-Za-z0-9]+$/.test(id ?? "")) return null;
  return (await deps.db.select().from(oauthGrants).where(eq(oauthGrants.id, id)).get()) ?? null;
}

export interface TokenRequest { grant_type?: string; code?: string; redirect_uri?: string; client_id?: string; code_verifier?: string; refresh_token?: string; resource?: string }

/** The token endpoint: authorization_code (with PKCE) and refresh_token (rotating). */
export async function token(deps: Deps, r: TokenRequest) {
  const now = deps.now();
  if (r.grant_type === "authorization_code") {
    if (!r.code || !r.code_verifier || !r.client_id) throw new OAuthError(400, "invalid_request", "Send code, code_verifier and client_id.");
    const grant = await grantByToken(deps, r.code, "");
    if (!grant || !grant.codeHash || !safeEqual(grant.codeHash, await sha256Hex(r.code))) throw new OAuthError(400, "invalid_grant", "That code is not valid.");
    if (grant.codeUsedAt) {
      // A code used twice may have been stolen: end the grant (OAuth 2.1, section 4.1.3).
      await deps.db.update(oauthGrants).set({ revokedAt: now, refreshHash: null }).where(eq(oauthGrants.id, grant.id));
      throw new OAuthError(400, "invalid_grant", "That code was already used.");
    }
    if (grant.revokedAt || !grant.codeExpiresAt || grant.codeExpiresAt.getTime() < now.getTime()) throw new OAuthError(400, "invalid_grant", "That code has expired. Sign in again.");
    if (grant.clientId !== r.client_id) throw new OAuthError(400, "invalid_grant", "That code belongs to another client.");
    if (r.redirect_uri && r.redirect_uri !== grant.redirectUri) throw new OAuthError(400, "invalid_grant", "redirect_uri does not match the sign in request.");
    if (!grant.codeChallenge || (await pkceChallenge(r.code_verifier)) !== grant.codeChallenge) throw new OAuthError(400, "invalid_grant", "The PKCE code_verifier does not match.");
    const t = await issueTokens(deps, grant);
    // PRIV1b (P70): tokens only when this request is the one that marked the code used; a racing second exchange ends the grant.
    const won = await deps.db.update(oauthGrants).set({ codeUsedAt: now, refreshHash: t.refreshHash, refreshExpiresAt: t.refreshExpiresAt, lastUsedAt: now })
      .where(and(eq(oauthGrants.id, grant.id), isNull(oauthGrants.codeUsedAt), isNull(oauthGrants.revokedAt))).returning({ id: oauthGrants.id }).get();
    if (!won) {
      await deps.db.update(oauthGrants).set({ revokedAt: now, refreshHash: null }).where(eq(oauthGrants.id, grant.id));
      throw new OAuthError(400, "invalid_grant", "That code was already used.");
    }
    // Round 2: a sign in on another device keeps the others; only the cap ends the oldest. Best effort: the tokens are
    // already issued, and a 500 here would make the client retry with a code that is now used, which ends the new grant too.
    try { await capGrants(deps, grant); }
    catch (err) { deps.log?.warn("oauth.cap_failed", { error: err instanceof Error ? err.message.slice(0, 200) : String(err) }); }
    return tokenBody(t, grant.scope);
  }
  if (r.grant_type === "refresh_token") {
    if (!r.refresh_token) throw new OAuthError(400, "invalid_request", "Send refresh_token.");
    const grant = await grantByToken(deps, r.refresh_token, "mm_ort_");
    const presented = await sha256Hex(r.refresh_token);
    if (!grant || grant.revokedAt || !grant.refreshHash) throw new OAuthError(400, "invalid_grant", "That refresh token is not valid. Sign in again.");
    if (!safeEqual(grant.refreshHash, presented)) {
      // PRIV1b (P70): an old (rotated) refresh token for a live grant was replayed: one copy is stolen, so end the grant (OAuth 2.1 section 4.3.1).
      await revokeGrantRow(deps, grant.id);
      throw new OAuthError(400, "invalid_grant", "That refresh token is not valid. Sign in again.");
    }
    if (r.client_id && r.client_id !== grant.clientId) throw new OAuthError(400, "invalid_grant", "That refresh token belongs to another client.");
    if (!grant.refreshExpiresAt || grant.refreshExpiresAt.getTime() < now.getTime()) throw new OAuthError(400, "invalid_grant", "That refresh token has expired. Sign in again.");
    const t = await issueTokens(deps, grant);
    // PRIV1b (P70): rotate only from the token just checked; a racing refresh with the same token loses and ends the grant.
    const won = await deps.db.update(oauthGrants).set({ refreshHash: t.refreshHash, refreshExpiresAt: t.refreshExpiresAt, lastUsedAt: now })
      .where(and(eq(oauthGrants.id, grant.id), eq(oauthGrants.refreshHash, presented), isNull(oauthGrants.revokedAt))).returning({ id: oauthGrants.id }).get();
    if (!won) {
      await revokeGrantRow(deps, grant.id);
      throw new OAuthError(400, "invalid_grant", "That refresh token is not valid. Sign in again.");
    }
    return tokenBody(t, grant.scope);
  }
  throw new OAuthError(400, "unsupported_grant_type", "Supported grant types: authorization_code and refresh_token.");
}

async function revokeGrantRow(deps: Deps, id: string) {
  await deps.db.update(oauthGrants).set({ revokedAt: deps.now(), refreshHash: null }).where(and(eq(oauthGrants.id, id), isNull(oauthGrants.revokedAt)));
}

/** PRIV1b (P48): account recovery (password change or reset, sign out everywhere, a ban) ends every app the person signed in. */
export async function revokeUserGrants(deps: Deps, userId: string) {
  await deps.db.update(oauthGrants).set({ revokedAt: deps.now(), refreshHash: null }).where(and(eq(oauthGrants.userId, userId), isNull(oauthGrants.revokedAt)));
}

/**
 * PRIV1b (P41): when a workspace starts requiring SSO, grants made before (possibly from a password session) end,
 * except the owner's (the break glass account the rule exempts). New grants pass the same rule in approve().
 */
export async function revokeGrantsForSso(deps: Deps, orgId: string) {
  const owners = (await deps.db.select({ userId: members.userId }).from(members).where(and(eq(members.organizationId, orgId), eq(members.role, "owner"))).all()).map((m) => m.userId);
  await deps.db.update(oauthGrants).set({ revokedAt: deps.now(), refreshHash: null })
    .where(and(eq(oauthGrants.orgId, orgId), isNull(oauthGrants.revokedAt), owners.length ? notInArray(oauthGrants.userId, owners) : undefined));
}

/** A platform ban that is in force (Better Auth's admin plugin lifts an expired one at the next sign in). */
export const banActive = (u: { banned: boolean | null; banExpires: Date | null }, now: Date) => !!u.banned && (!u.banExpires || u.banExpires.getTime() > now.getTime());

/** RFC 7009: revoking either token ends the grant. Unknown tokens are not an error. */
export async function revokeToken(deps: Deps, tokenValue: string) {
  let grantId: string | null = null;
  if (tokenValue.startsWith("mm_oat_")) grantId = (await verifyAccessToken(deps, tokenValue))?.g ?? null;
  else if (tokenValue.startsWith("mm_ort_")) {
    const g = await grantByToken(deps, tokenValue, "mm_ort_");
    if (g?.refreshHash && safeEqual(g.refreshHash, await sha256Hex(tokenValue))) grantId = g.id;
  }
  if (grantId) await deps.db.update(oauthGrants).set({ revokedAt: deps.now(), refreshHash: null }).where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)));
}

async function verifyAccessToken(deps: Deps, tokenValue: string): Promise<{ g: string; exp: number } | null> {
  const m = tokenValue.match(/^mm_oat_([A-Za-z0-9_-]+)\.([a-f0-9]{64})$/);
  if (!m) return null;
  if (!safeEqual(await hmacSha256Hex(await signingKey(deps), m[1]), m[2])) return null;
  try {
    const p = JSON.parse(fromB64url(m[1])) as { g?: unknown; exp?: unknown };
    if (typeof p.g !== "string" || typeof p.exp !== "number") return null;
    if (p.exp * 1000 < deps.now().getTime()) return null;
    return { g: p.g, exp: p.exp };
  } catch { return null; }
}

/**
 * Resolves `Authorization: Bearer mm_oat_...` to the same shape an API key gives, acting as the person
 * who signed in, with their role in the workspace. Read only grants are limited exactly like read keys.
 */
export async function resolveOAuthToken(deps: Deps, header: string | undefined): Promise<(ApiKeyAuth & { oauthGrantId: string; clientName: string }) | null> {
  const tokenValue = header?.match(/^Bearer\s+(mm_oat_\S+)$/)?.[1];
  if (!tokenValue) return null;
  const p = await verifyAccessToken(deps, tokenValue);
  if (!p) return null;
  const row = await deps.db.select({ g: oauthGrants, role: members.role, kind: members.kind, name: users.name, email: users.email, banned: users.banned, banExpires: users.banExpires, suspendedAt: organizations.suspendedAt, clientName: oauthClients.name })
    .from(oauthGrants)
    .innerJoin(organizations, eq(organizations.id, oauthGrants.orgId))
    .innerJoin(users, eq(users.id, oauthGrants.userId))
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .leftJoin(members, and(eq(members.userId, oauthGrants.userId), eq(members.organizationId, oauthGrants.orgId), eq(members.kind, "human")))
    .where(eq(oauthGrants.id, p.g)).get();
  // Revoked, or the person left the workspace: the token stops working at once.
  if (!row || row.g.revokedAt || !row.role || row.kind !== "human") return null;
  const now = deps.now();
  if (banActive(row, now)) return null; // PRIV1b (P48): a banned person's apps stop at once
  if (!row.g.lastUsedAt || now.getTime() - row.g.lastUsedAt.getTime() > GRANT_LAST_USED_EVERY_MS) {
    await deferrableWrite(deps, "last_used", `grant:${row.g.id}`, () => deps.db.update(oauthGrants).set({ lastUsedAt: now }).where(eq(oauthGrants.id, row.g.id))); // R32: deferrable
  }
  const { scope, scopedList } = splitToolList(row.g.scope);
  return {
    userId: row.g.userId, email: row.email, name: row.name, orgId: row.g.orgId, role: row.role,
    sessionId: `oauth:${row.g.id}`, apiKeyId: `oauth:${row.g.id}`, scope, ...(scopedList ? { toolList: "scoped" as const } : {}), orgSuspended: !!row.suspendedAt, agentId: null,
    oauthGrantId: row.g.id, clientName: row.clientName,
  };
}

/** Settings, Developers: the AI apps signed in to this workspace. Admins see all; members see their own. */
export async function listGrants(deps: Deps, auth: Pick<AuthContext, "orgId" | "userId" | "role">) {
  const admin = auth.role === "owner" || auth.role === "admin";
  const rows = await deps.db.select({ g: oauthGrants, clientName: oauthClients.name, userName: users.name, userEmail: users.email })
    .from(oauthGrants).innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId)).innerJoin(users, eq(users.id, oauthGrants.userId))
    // A code nobody exchanged, a revoked grant and one whose refresh token expired are not connections. Filtered here,
    // before the limit, so they never crowd live grants out of the 200 rows.
    .where(and(eq(oauthGrants.orgId, auth.orgId), admin ? undefined : eq(oauthGrants.userId, auth.userId), isNull(oauthGrants.revokedAt),
      isNotNull(oauthGrants.codeUsedAt), gt(oauthGrants.refreshExpiresAt, deps.now())))
    .orderBy(desc(oauthGrants.createdAt)).limit(200).all();
  // One row per person and app (name plus redirect host), for display
  // only: Disconnect on the row ends every grant in it (revokeSameApp), and nothing else groups grants by name.
  // R5: the row stands for every live grant in its group, so it shows the widest scope among them, the latest use and
  // how many there are (an older, wider grant stays live beside a newer read only one until Disconnect).
  type Row = { id: string; client: string; scope: ApiKeyScope; scopeChips: string[]; showOnlyUsableTools: boolean; user: { id: string; name: string; email: string }; createdAt: Date; lastUsedAt: Date | null; mine: boolean; grants: number };
  const groups = new Map<string, Row>();
  for (const r of rows) {
    const key = displayGroup(r.g.userId, r.clientName, r.g.redirectUri);
    const { scope, scopedList } = splitToolList(r.g.scope);
    const had = groups.get(key);
    if (!had) {
      groups.set(key, {
        id: r.g.id, client: r.clientName, scope, scopeChips: scopeChips(scope), showOnlyUsableTools: scopedList, user: { id: r.g.userId, name: r.userName, email: r.userEmail },
        createdAt: r.g.createdAt, lastUsedAt: r.g.lastUsedAt, mine: r.g.userId === auth.userId, grants: 1,
      });
      continue;
    }
    had.grants++;
    if (had.scope !== scope) {
      const norm = normalizeScopes([...grantedScopes(had.scope), ...grantedScopes(scope)]);
      if (norm.ok) {
        had.scope = norm.value as ApiKeyScope;
        had.scopeChips = scopeChips(had.scope);
      }
    }
    had.showOnlyUsableTools = had.showOnlyUsableTools && scopedList;
    if (r.g.lastUsedAt && (!had.lastUsedAt || r.g.lastUsedAt > had.lastUsedAt)) had.lastUsedAt = r.g.lastUsedAt;
  }
  return [...groups.values()];
}

export async function revokeGrant(deps: Deps, auth: Pick<AuthContext, "orgId" | "userId" | "role">, id: string) {
  const g = await deps.db.select().from(oauthGrants).where(and(eq(oauthGrants.id, id), eq(oauthGrants.orgId, auth.orgId))).get();
  if (!g || g.revokedAt) throw notFound("Connected app");
  const admin = auth.role === "owner" || auth.role === "admin";
  if (!admin && g.userId !== auth.userId) throw new HttpError(403, "forbidden", "Only an admin can disconnect someone else's app.");
  await deps.db.update(oauthGrants).set({ revokedAt: deps.now(), refreshHash: null }).where(eq(oauthGrants.id, g.id));
  const alsoRevoked = await revokeSameApp(deps, g);
  return { ...g, alsoRevoked };
}

/** The Settings row a grant shows in: one per person, app name and redirect host. Display only. */
const displayGroup = (userId: string, clientName: string, redirectUri: string) => `${userId}\n${clientName}\n${redirectHostOf(redirectUri)}`;

/**
 * Disconnect on a Settings row: ends every other live grant of this person in this workspace that shows in the same
 * row, so the row goes away. It is the person's (or an admin's) own choice on what the row showed; the sign in itself
 * never groups by name (capGrants matches the client id only). Returns the ids it ended.
 */
async function revokeSameApp(deps: Deps, g: typeof oauthGrants.$inferSelect): Promise<string[]> {
  const client = await getClient(deps, g.clientId);
  if (!client) return [];
  const group = displayGroup(g.userId, client.name, g.redirectUri);
  const rows = await deps.db.select({ id: oauthGrants.id, redirectUri: oauthGrants.redirectUri, name: oauthClients.name })
    .from(oauthGrants).innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .where(and(eq(oauthGrants.orgId, g.orgId), eq(oauthGrants.userId, g.userId), isNull(oauthGrants.revokedAt), ne(oauthGrants.id, g.id))).all();
  const ids = rows.filter((r) => displayGroup(g.userId, r.name, r.redirectUri) === group).map((r) => r.id);
  if (ids.length) await deps.db.update(oauthGrants).set({ revokedAt: deps.now(), refreshHash: null }).where(inIds(oauthGrants.id, ids));
  return ids;
}

/**
 * Round 2, after a code exchange: this person keeps at most MAX_GRANTS_PER_CLIENT live grants of this client id in this
 * workspace (one per device). Beyond that the oldest end, each audited as a Disconnect is, with reason "limit". Only the
 * client id counts: client names are self registered, so a look alike client never ends another app's grant. Live means
 * exchanged, not revoked and not expired; newest first, ties broken by id, so the grant just made always stays.
 */
export async function capGrants(deps: Deps, g: Pick<typeof oauthGrants.$inferSelect, "id" | "userId" | "orgId" | "clientId">) {
  const rows = await deps.db.select({ id: oauthGrants.id }).from(oauthGrants)
    .where(and(eq(oauthGrants.orgId, g.orgId), eq(oauthGrants.userId, g.userId), eq(oauthGrants.clientId, g.clientId), isNull(oauthGrants.revokedAt),
      isNotNull(oauthGrants.codeUsedAt), gt(oauthGrants.refreshExpiresAt, deps.now())))
    .orderBy(desc(oauthGrants.createdAt), desc(oauthGrants.id)).all();
  const ids = rows.map((r) => r.id).filter((id) => id !== g.id).slice(MAX_GRANTS_PER_CLIENT - 1);
  if (!ids.length) return [];
  await deps.db.update(oauthGrants).set({ revokedAt: deps.now(), refreshHash: null }).where(and(inIds(oauthGrants.id, ids), isNull(oauthGrants.revokedAt)));
  for (const id of ids) {
    await audit(deps.db, { orgId: g.orgId, actorUserId: g.userId, action: "oauth.disconnected", targetType: "oauth_grant", targetId: id, metadata: { reason: "limit", by: g.id } });
  }
  return ids;
}

/** RFC 9728 and RFC 8414 metadata. */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/v1/mcp`, authorization_servers: [origin], scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"], resource_name: "Multies", resource_documentation: `${origin}/agents`,
  };
}
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...OAUTH_SCOPES],
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${origin}/agents`,
  };
}
