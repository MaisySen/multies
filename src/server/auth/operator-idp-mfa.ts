/**
 * OPS1 live security parity: binds Console Auth0 step-up logins to interactive native MFA proofs
 * (acr_values + max_age=0 + verified amr=["mfa"] + fresh auth_time) and stores per-session proof under
 * operator_idp_mfa_native_v1:<userId>:<sessionId> in app_settings.
 */
import { and, eq, exists, gt, gte, isNull, lt, lte, notExists, or, sql, type AnyColumn } from "drizzle-orm";
import { defineRequestState, tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { addOAuthServerContext, getOAuthState } from "better-auth/api";
import type { Deps } from "../context";
import { accounts, appSettings, sessions, users } from "../db/schema";
import { idpIssuer } from "./config";
import { verifyOperatorIdpMfaToken } from "./tokens";

export const OPERATOR_IDP_MFA_PREFIX = "operator_idp_mfa_native_v1:";
export const OPERATOR_MFA_STARTED_KEY = "multiesOperatorMfaStartedAt";
export const PAPE_MFA_ACR = "http://schemas.openid.net/pape/policies/2007/06/multi-factor";

const NONCE_RE = /^[a-zA-Z0-9_-]{20,128}$/;

interface PendingOperatorMfa {
  linkId: string;
  userId: string;
}

const pendingOperatorMfa = defineRequestState<PendingOperatorMfa | null>(() => null);

/** Returns the Auth0 IdP config when both `auth0` in OPERATOR_SSO_METHODS and AUTH0_* creds are active. */
export function operatorIdpConfig(deps: Pick<Deps, "config">) {
  return deps.config.operator.ssoMethods.includes("auth0") ? deps.config.auth.auth0 ?? null : null;
}

/** True when Console sign-ins use Auth0 native MFA proof (`operator_idp_mfa_native_v1:`). */
export function usesOperatorIdpMfa(deps: Pick<Deps, "config">): boolean {
  return !!operatorIdpConfig(deps);
}

/** True only for the interactive GET /api/auth/callback/auth0 request on the app's own origin. */
export function isAuth0Callback(
  deps: Pick<Deps, "config">,
  ctx: { path?: string; params?: Record<string, string | undefined>; request?: Request } | undefined | null,
): boolean {
  if (ctx?.path !== "/callback/:id" || ctx.params?.id !== "auth0" || ctx.request?.method !== "GET") return false;
  const reqUrl = new URL(ctx.request.url);
  return reqUrl.origin === new URL(deps.config.appUrl).origin && reqUrl.pathname === "/api/auth/callback/auth0";
}

/** Records a start timestamp into server-signed OAuth state when a Console Auth0 step-up sign-in starts. */
export async function noteOperatorMfaSignIn(deps: Pick<Deps, "config" | "now">, callbackURL: unknown): Promise<boolean> {
  if (!usesOperatorIdpMfa(deps) || typeof callbackURL !== "string") return false;
  try {
    const base = new URL(deps.config.appUrl);
    const target = new URL(callbackURL, base);
    if (
      target.origin !== base.origin ||
      !(target.pathname === "/console" || target.pathname.startsWith("/console/") || target.pathname === "/app/admin")
    ) {
      return false;
    }
    await addOAuthServerContext({ [OPERATOR_MFA_STARTED_KEY]: Math.floor(deps.now().getTime() / 1000) });
    return true;
  } catch {
    return false;
  }
}

/** Captures verified Auth0 MFA proof during accountSubject on /api/auth/callback/auth0. */
export async function captureOperatorIdpMfaProof(
  deps: Pick<Deps, "config" | "db" | "now">,
  idToken: string | undefined,
  subject: string,
): Promise<void> {
  const idp = operatorIdpConfig(deps);
  if (!idp || !idToken || typeof subject !== "string" || !subject) return;
  if (!isAuth0Callback(deps, tryGetCurrentAuthEndpointContext())) return;
  try {
    const state = await getOAuthState();
    const nonce = state?.idTokenNonce;
    const startedAt = state?.serverContext?.[OPERATOR_MFA_STARTED_KEY];
    if (state?.link || typeof nonce !== "string" || !NONCE_RE.test(nonce) || typeof startedAt !== "number") return;
    const email = await verifyOperatorIdpMfaToken(idToken, {
      domain: idp.domain,
      audience: idp.clientId,
      nonce,
      subject,
      startedAt,
      now: deps.now(),
    });
    if (!email) return;
    const matches = await deps.db
      .select({ linkId: accounts.id, userId: users.id })
      .from(accounts)
      .innerJoin(users, eq(users.id, accounts.userId))
      .where(and(
        eq(accounts.providerId, "auth0"),
        eq(accounts.accountId, subject),
        eq(users.email, email),
        eq(users.emailVerified, true),
        or(eq(users.banned, false), isNull(users.banned)),
      ))
      .limit(2)
      .all();
    if (matches.length === 1) await pendingOperatorMfa.set(matches[0]);
  } catch {
    // Failure leaves request state empty so session creation records no proof.
  }
}

/** Prefix encoding the configured Auth0 issuer and client id bound to each proof value. */
export function operatorIdpProofScope(deps: Pick<Deps, "config">): string | null {
  const idp = operatorIdpConfig(deps);
  return idp ? `${JSON.stringify([idpIssuer(idp.domain), idp.clientId])}:` : null;
}

/** Persists the per-session Auth0 MFA proof after session creation and prunes expired session marks. */
export async function persistOperatorIdpMfaProof(
  deps: Pick<Deps, "config" | "db" | "now">,
  session: { id: string; userId: string },
  ctx: { path?: string; params?: Record<string, string | undefined>; request?: Request } | undefined | null,
): Promise<void> {
  const scope = operatorIdpProofScope(deps);
  if (!scope || !isAuth0Callback(deps, ctx)) return;
  try {
    const proof = await pendingOperatorMfa.get();
    if (!proof || proof.userId !== session.userId) return;
    const prefix = `${OPERATOR_IDP_MFA_PREFIX}${session.userId}:`;
    await deps.db.insert(appSettings).values({ key: `${prefix}${session.id}`, value: `${scope}${proof.linkId}` }).onConflictDoNothing();
    const liveSession = deps.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(
        eq(sessions.userId, session.userId),
        gt(sessions.expiresAt, deps.now()),
        eq(appSettings.key, sql`${prefix} || ${sessions.id}`),
      ));
    await deps.db.delete(appSettings).where(and(
      gte(appSettings.key, prefix),
      lt(appSettings.key, `${prefix}\uFFFF`),
      notExists(liveSession),
    ));
  } catch {
    // Non-fatal: missing mark causes fail-closed Console denial.
  }
}

/** Subquery matching a valid operator_idp_mfa_native_v1 proof bound to an active Auth0 link row. */
export function operatorIdpMfaEvidence(deps: Pick<Deps, "config" | "db">, userId: string | AnyColumn, sessionId: string | AnyColumn) {
  const scope = operatorIdpProofScope(deps);
  const keyExpr = sql`${OPERATOR_IDP_MFA_PREFIX} || ${userId} || ':' || ${sessionId}`;
  return deps.db
    .select({ key: appSettings.key })
    .from(appSettings)
    .innerJoin(accounts, and(
      typeof userId === "string" ? eq(accounts.userId, userId) : sql`${accounts.userId} = ${userId}`,
      eq(accounts.providerId, "auth0"),
      eq(appSettings.value, sql`${scope ?? ""} || ${accounts.id}`),
    ))
    .where(scope ? eq(appSettings.key, keyExpr) : sql`0`);
}

/** True when `auth` holds an Auth0 session backed by a matching native MFA proof record. */
export async function sessionHasOperatorIdpMfa(
  deps: Pick<Deps, "config" | "db">,
  auth: { loginMethod?: string | null; userId?: string; sessionId?: string },
): Promise<boolean> {
  if (!usesOperatorIdpMfa(deps) || auth.loginMethod !== "auth0" || !auth.userId || !auth.sessionId) return false;
  return !!(await operatorIdpMfaEvidence(deps, auth.userId, auth.sessionId).get());
}

/** EXISTS predicate matching a fresh, live non-impersonated Auth0 MFA session for `userId`. */
export function hasFreshOperatorIdpMfa(deps: Pick<Deps, "config" | "db" | "now">, userId: string | AnyColumn) {
  const now = deps.now();
  const minCreated = new Date(now.getTime() - deps.config.operator.freshMinutes * 60_000);
  const maxCreated = new Date(now.getTime() + 1);
  return exists(
    deps.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(
        typeof userId === "string" ? eq(sessions.userId, userId) : sql`${sessions.userId} = ${userId}`,
        eq(sessions.loginMethod, "auth0"),
        isNull(sessions.impersonatedBy),
        gte(sessions.createdAt, minCreated),
        lte(sessions.createdAt, maxCreated),
        gt(sessions.expiresAt, now),
        exists(operatorIdpMfaEvidence(deps, sessions.userId, sessions.id)),
      )),
  );
}
