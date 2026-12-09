/** Opt-in proof of a fresh Auth0 challenge on one web authorization-code callback. */
import { defineRequestState, tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { addOAuthServerContext, getOAuthState } from "better-auth/api";
import { and, eq, exists, gt, gte, isNull, lt, notExists, or, sql, type SQLWrapper } from "drizzle-orm";
import type { Deps } from "../context";
import { accounts, appSettings, sessions, users } from "../db/schema";
import { idpIssuer } from "./config";
import { verifyOperatorIdpMfa } from "./tokens";

type Settings = Pick<Deps, "config">;
type DbSettings = Pick<Deps, "db" | "config">;
type Clock = Pick<Deps, "db" | "config" | "now">;
type Endpoint = { path?: string; params?: Record<string, string | undefined>; request?: Request };
type Proof = { linkId: string; userId: string };
const state = defineRequestState<Proof | null>(() => null);
const prefix = "operator_idp_mfa_native_v1:";
const scopeKey = "multiesOperatorMfaStartedAt";
export const CONSOLE_MFA_ACR = "http://schemas.openid.net/pape/policies/2007/06/multi-factor";

function idpOf({ config }: Settings) {
  return config.operator.ssoMethods.includes("auth0") ? config.auth.auth0 : null;
}
export function operatorIdpMfaEnabled(deps: Settings): boolean { return !!idpOf(deps); }

function isWebCallback(deps: Settings, ctx: Endpoint | null | undefined) {
  if (ctx?.path !== "/callback/:id" || ctx.params?.id !== "auth0" || ctx.request?.method !== "GET") return false;
  const u = new URL(ctx.request.url);
  return u.origin === new URL(deps.config.appUrl).origin && u.pathname === "/api/auth/callback/auth0";
}

/** Only this server-set value in Better Auth's stored/code-bound OAuth state counts, never additionalData. */
export async function startOperatorIdpMfa(deps: Clock, callback: unknown): Promise<boolean> {
  if (!operatorIdpMfaEnabled(deps) || typeof callback !== "string") return false;
  try {
    const site = new URL(deps.config.appUrl), target = new URL(callback, site);
    if (target.origin !== site.origin || !(target.pathname === "/console" || target.pathname.startsWith("/console/") || target.pathname === "/app/admin")) return false;
    await addOAuthServerContext({ [scopeKey]: Math.floor(deps.now().getTime() / 1000) });
    return true;
  } catch { return false; }
}

/** Runs before Better Auth can link a new identity by email. No credentials or token leave this request. */
export async function collectOperatorIdpMfa(deps: Clock, token: string | undefined, subject: string | number | undefined) {
  const idp = idpOf(deps);
  if (!idp || !token || typeof subject !== "string" || !subject || !isWebCallback(deps, tryGetCurrentAuthEndpointContext())) return;
  try {
    const oauth = await getOAuthState();
    const nonce = oauth?.idTokenNonce;
    const startedAt = oauth?.serverContext?.[scopeKey];
    if (oauth?.link || typeof nonce !== "string" || !/^[a-zA-Z0-9_-]{20,128}$/.test(nonce) || typeof startedAt !== "number") return;
    const email = await verifyOperatorIdpMfa(token, {
      domain: idp.domain, audience: idp.clientId, nonce, subject, startedAt, now: deps.now(),
    });
    if (!email) return;
    const rows = await deps.db.select({ linkId: accounts.id, userId: users.id }).from(accounts)
      .innerJoin(users, eq(users.id, accounts.userId)).where(and(
        eq(accounts.providerId, "auth0"), eq(accounts.accountId, subject), eq(users.email, email),
        eq(users.emailVerified, true), or(eq(users.banned, false), isNull(users.banned)),
      )).limit(2).all();
    if (rows.length === 1) await state.set(rows[0]!);
  } catch { /* Additional proof is optional for ordinary sign-in, never inferred after a read/verification failure. */ }
}

function binding(deps: Settings) {
  const idp = idpOf(deps);
  return idp ? `${JSON.stringify([idpIssuer(idp.domain), idp.clientId])}:` : null;
}

/** Only the new app session for the pre-linked subject receives proof; not mobile, links or cookie refresh. */
export async function recordOperatorIdpMfa(deps: Clock, s: { id: string; userId: string }, ctx: Endpoint | null) {
  const bind = binding(deps);
  if (!bind || !isWebCallback(deps, ctx)) return;
  try {
    const p = await state.get();
    if (!p || p.userId !== s.userId) return;
    const base = `${prefix}${s.userId}:`;
    await deps.db.insert(appSettings).values({ key: base + s.id, value: bind + p.linkId }).onConflictDoNothing();
    const live = deps.db.select({ id: sessions.id }).from(sessions).where(and(
      eq(sessions.userId, s.userId), gt(sessions.expiresAt, deps.now()), eq(appSettings.key, sql`${base} || ${sessions.id}`),
    ));
    await deps.db.delete(appSettings).where(and(gte(appSettings.key, base), lt(appSettings.key, `${base}\uffff`), notExists(live)));
  } catch { /* Fail closed for Console without breaking ordinary app sign-in. */ }
}

/** The same exact evidence predicate drives Console access, recovery readiness and role hand-offs. */
export function operatorIdpEvidence(deps: DbSettings, uid: string | SQLWrapper, sid: string | SQLWrapper) {
  const bind = binding(deps);
  const key = sql`${prefix} || ${uid} || ':' || ${sid}`;
  return deps.db.select({ key: appSettings.key }).from(appSettings)
    .innerJoin(accounts, and(eq(accounts.userId, uid), eq(accounts.providerId, "auth0"), eq(appSettings.value, sql`${bind} || ${accounts.id}`)))
    .where(bind ? eq(appSettings.key, key) : sql`0`);
}

export async function sessionHasOperatorIdpMfa(deps: DbSettings, auth: { loginMethod?: string | null; userId?: string | null; sessionId?: string | null }): Promise<boolean> {
  return !!(operatorIdpMfaEnabled(deps) && auth.loginMethod === "auth0" && auth.userId && auth.sessionId
    && await operatorIdpEvidence(deps, auth.userId, auth.sessionId).get());
}

/** A prospective backup can prove a fresh login as a regular member, without already being an operator. */
export function recentOperatorIdpMfa(deps: Clock, uid: string | SQLWrapper) {
  const now = deps.now();
  return exists(deps.db.select({ id: sessions.id }).from(sessions).where(and(
    eq(sessions.userId, uid), eq(sessions.loginMethod, "auth0"), isNull(sessions.impersonatedBy),
    gte(sessions.createdAt, new Date(now.getTime() - deps.config.operator.freshMinutes * 60_000)),
    lt(sessions.createdAt, new Date(now.getTime() + 1)), gt(sessions.expiresAt, now),
    exists(operatorIdpEvidence(deps, sessions.userId, sessions.id)),
  )));
}
