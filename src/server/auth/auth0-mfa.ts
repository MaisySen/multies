/**
 * Wave 2 Auth0 MFA & Passkey sync helpers:
 * - Captures and stores `amr` / `auth_time` MFA proof from Auth0 OIDC callbacks & /mobile/exchange.
 * - Syncs Auth0 Management API v2 authentication-methods (TOTP, SMS, recovery-code, WebAuthn/passkeys)
 *   into cached `appSettings` markers so per-request enforcement (guards.ts, workspace-security.ts)
 *   never adds per-request Auth0 HTTP latency while staying accurate.
 */
import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { and, eq, gt, gte, lt, notExists, sql } from "drizzle-orm";
import type { Deps } from "../context";
import { accounts, appSettings, sessions } from "../db/schema";
import { inIds } from "../lib/sql-chunks";
import {
  listAuth0AuthMethods,
  type Auth0AuthMethod,
} from "../services/auth0-management";
import { verifyIdToken } from "./tokens";

export const AUTH0_MFA_SESSION_PREFIX = "auth0_mfa_session:";
export const AUTH0_MFA_ENROLLED_PREFIX = "auth0_mfa_enrolled:";
const AUTH0_PROVIDER_ID = "auth0";
const CACHE_TTL_MS = 5 * 60_000;
const STEP_UP_FRESH_MS = 15 * 60_000;

export const AMR_MFA_VALUES = new Set([
  "mfa",
  "otp",
  "totp",
  "sms",
  "hwk",
  "swk",
  "fido",
  "webauthn",
  "passkey",
  "recovery-code",
]);

interface PendingAuth0Mfa {
  subject: string;
  amr: string[];
  authTime?: number;
}

const pendingByRequest = new WeakMap<Request, PendingAuth0Mfa>();

/** True when any `amr` claim proves a second factor or WebAuthn passkey in Auth0. */
export function amrHasMfa(amr?: readonly string[]): boolean {
  if (!amr?.length) return false;
  return amr.some((v) => AMR_MFA_VALUES.has(v.trim().toLowerCase()));
}

/** True when an Auth0 `amr` claim specifically proves WebAuthn / FIDO / passkey. */
export function amrHasPasskey(amr?: readonly string[]): boolean {
  if (!amr?.length) return false;
  return amr.some((v) => {
    const n = v.trim().toLowerCase();
    return n === "fido" || n === "webauthn" || n === "passkey" || n === "hwk";
  });
}

/** True when an Auth0 Management API v2 authentication-method record is a passkey / WebAuthn credential. */
export function authMethodIsPasskey(m: Pick<Auth0AuthMethod, "type">): boolean {
  const t = m.type.trim().toLowerCase();
  return t === "passkey" || t === "webauthn-roaming" || t === "webauthn-platform" || t === "webauthn" || t === "fido" || t === "fido2";
}

/** True when the callbackURL targets a same-origin `/app` page requesting Auth0 interactive MFA step-up. */
export function wantsAuth0StepUpMfa(deps: Pick<Deps, "config">, callbackURL: unknown): boolean {
  if (!deps.config.auth.auth0 || typeof callbackURL !== "string") return false;
  try {
    const base = new URL(deps.config.appUrl);
    const target = new URL(callbackURL, base);
    if (target.origin !== base.origin) return false;
    if (!(target.pathname === "/app" || target.pathname.startsWith("/app/"))) return false;
    return target.searchParams.get("stepup") === "mfa";
  } catch {
    return false;
  }
}

/** Finds the linked Auth0 user_id (`sub`) for an app user, if any. */
export async function findAuth0AccountId(deps: Pick<Deps, "db">, userId: string): Promise<string | null> {
  const row = await deps.db
    .select({ accountId: accounts.accountId })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, AUTH0_PROVIDER_ID)))
    .get();
  return row?.accountId ?? null;
}

const sessionKey = (userId: string, sessionId: string) => `${AUTH0_MFA_SESSION_PREFIX}${userId}:${sessionId}`;
const enrolledKey = (userId: string) => `${AUTH0_MFA_ENROLLED_PREFIX}${userId}`;

interface EnrolledHint {
  mfa: boolean;
  passkey: boolean;
  updatedAt: number;
}

function parseEnrolledHint(raw: string | null | undefined): EnrolledHint | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<EnrolledHint>;
    return {
      mfa: !!parsed.mfa,
      passkey: !!parsed.passkey,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

async function saveEnrolledHint(deps: Pick<Deps, "db" | "now">, userId: string, hint: Omit<EnrolledHint, "updatedAt">): Promise<void> {
  const value = JSON.stringify({ mfa: hint.mfa, passkey: hint.passkey, updatedAt: deps.now().getTime() } satisfies EnrolledHint);
  await deps.db.insert(appSettings).values({ key: enrolledKey(userId), value }).onConflictDoUpdate({
    target: appSettings.key,
    set: { value },
  });
}

/** Persists session-level Auth0 MFA proof and keeps the user's enrollment hint fresh. */
export async function recordAuth0SessionMfa(
  deps: Pick<Deps, "db" | "now">,
  userId: string,
  sessionId: string,
  amr: readonly string[] | undefined,
  authTime?: number,
): Promise<void> {
  if (!amrHasMfa(amr)) return;
  const nowMs = deps.now().getTime();
  const payload = JSON.stringify({ amr: [...(amr ?? [])], authTime: authTime ?? null, recordedAt: nowMs });
  const prefix = `${AUTH0_MFA_SESSION_PREFIX}${userId}:`;
  await deps.db.insert(appSettings).values({ key: sessionKey(userId, sessionId), value: payload }).onConflictDoUpdate({
    target: appSettings.key,
    set: { value: payload },
  });

  const existing = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get();
  const prev = parseEnrolledHint(existing?.value);
  await saveEnrolledHint(deps, userId, {
    mfa: true,
    passkey: (prev?.passkey ?? false) || amrHasPasskey(amr),
  });

  const liveSession = deps.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, deps.now()), eq(appSettings.key, sql`${prefix} || ${sessions.id}`)));
  await deps.db.delete(appSettings).where(and(
    gte(appSettings.key, prefix),
    lt(appSettings.key, `${prefix}\uFFFF`),
    notExists(liveSession),
  )).catch(() => undefined);
}

/** Reads verified `amr` / `auth_time` from the Auth0 callback's ID token and stashes it on the active request. */
export async function captureAuth0MfaProof(
  deps: Pick<Deps, "config">,
  idToken: string | undefined,
  subject: string,
): Promise<void> {
  const idp = deps.config.auth.auth0;
  const req = tryGetCurrentAuthEndpointContext()?.request;
  if (!idp || !idToken || !subject || !req) return;
  try {
    const claims = await verifyIdToken(idToken, { domain: idp.domain, audience: idp.clientId });
    if (claims.sub !== subject) return;
    if (amrHasMfa(claims.amr)) {
      pendingByRequest.set(req, { subject, amr: claims.amr ?? [], authTime: claims.authTime });
    }
  } catch {
    // Non-fatal: Auth0 callback continues; session MFA proof remains unset if token verification fails.
  }
}

/** Persists stashed request Auth0 MFA proof once Better Auth creates the session row. */
export async function persistAuth0MfaProof(
  deps: Pick<Deps, "db" | "now">,
  session: { id: string; userId: string },
  ctx: { request?: Request } | undefined | null,
): Promise<void> {
  const req = ctx?.request;
  if (!req) return;
  const proof = pendingByRequest.get(req);
  if (!proof) return;
  pendingByRequest.delete(req);
  try {
    const linked = await findAuth0AccountId(deps, session.userId);
    if (linked !== proof.subject) return;
    await recordAuth0SessionMfa(deps, session.userId, session.id, proof.amr, proof.authTime);
  } catch {
    // Non-fatal on login path.
  }
}

/** True when this session presented Auth0 MFA in `amr` (optionally requiring recent step-up within `maxAgeMs`). */
export async function sessionHasAuth0Mfa(
  deps: Pick<Deps, "db" | "now">,
  userId: string,
  sessionId: string,
  maxAgeMs?: number,
): Promise<boolean> {
  if (!userId || !sessionId) return false;
  const row = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, sessionKey(userId, sessionId))).get();
  if (!row?.value) return false;
  if (maxAgeMs === undefined) return true;
  try {
    const parsed = JSON.parse(row.value) as { authTime?: number | null; recordedAt?: number };
    const tsMs = typeof parsed.authTime === "number" && parsed.authTime > 0
      ? parsed.authTime * 1000
      : typeof parsed.recordedAt === "number"
        ? parsed.recordedAt
        : 0;
    return tsMs > 0 && deps.now().getTime() - tsMs <= maxAgeMs;
  } catch {
    return false;
  }
}

export interface Auth0MfaStatus {
  managed: boolean;
  linked: boolean;
  managementConfigured: boolean;
  enrolled: boolean;
  passkeyEnrolled: boolean;
  methods: Auth0AuthMethod[];
}

/**
 * Resolves a user's Auth0 authentication methods via Management API v2 when configured, falling back to
 * the locally cached Auth0 enrollment hint (`auth0_mfa_enrolled:<userId>`) when Management API is absent or offline.
 */
export async function getAuth0MfaStatus(
  deps: Pick<Deps, "config" | "db" | "now">,
  userId: string,
  opts?: { skipRemote?: boolean },
): Promise<Auth0MfaStatus> {
  const managed = !!deps.config.auth.auth0;
  const managementConfigured = !!deps.config.auth.auth0Management;
  const accountId = managed ? await findAuth0AccountId(deps, userId) : null;
  const existingRow = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get();
  const hint = parseEnrolledHint(existingRow?.value);

  if (!managed || !accountId) {
    return { managed, linked: false, managementConfigured, enrolled: false, passkeyEnrolled: false, methods: [] };
  }

  if (!managementConfigured || opts?.skipRemote) {
    return {
      managed,
      linked: true,
      managementConfigured,
      enrolled: hint?.mfa ?? false,
      passkeyEnrolled: hint?.passkey ?? false,
      methods: [],
    };
  }

  const res = await listAuth0AuthMethods(deps.config.auth.auth0Management, accountId);
  if (!res.ok) {
    return {
      managed,
      linked: true,
      managementConfigured,
      enrolled: hint?.mfa ?? false,
      passkeyEnrolled: hint?.passkey ?? false,
      methods: [],
    };
  }
  const confirmed = res.methods.filter((m) => m.confirmed !== false);
  const enrolled = confirmed.length > 0;
  const passkeyEnrolled = confirmed.some(authMethodIsPasskey);
  await saveEnrolledHint(deps, userId, { mfa: enrolled, passkey: passkeyEnrolled });
  return {
    managed,
    linked: true,
    managementConfigured,
    enrolled,
    passkeyEnrolled,
    methods: res.methods,
  };
}

/** Fast local check (with 5-minute background Mgmt API sync) for per-request MFA & passkey policy guards. */
export async function getAuth0GuardHints(
  deps: Pick<Deps, "config" | "db" | "now">,
  userId: string,
): Promise<{ mfa: boolean; passkey: boolean }> {
  if (!deps.config.auth.auth0) return { mfa: false, passkey: false };
  const row = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get();
  const hint = parseEnrolledHint(row?.value);
  const nowMs = deps.now().getTime();
  if (hint && nowMs - hint.updatedAt <= CACHE_TTL_MS) {
    return { mfa: hint.mfa, passkey: hint.passkey };
  }
  if (deps.config.auth.auth0Management) {
    const status = await getAuth0MfaStatus(deps, userId);
    return { mfa: status.enrolled, passkey: status.passkeyEnrolled };
  }
  return { mfa: hint?.mfa ?? false, passkey: hint?.passkey ?? false };
}

/** Batch reads cached Auth0 MFA & passkey hints for Workspace Security reporting without N+1 HTTP calls. */
export async function listAuth0GuardHints(
  deps: Pick<Deps, "config" | "db">,
  userIds: readonly string[],
): Promise<Map<string, { mfa: boolean; passkey: boolean }>> {
  const out = new Map<string, { mfa: boolean; passkey: boolean }>();
  if (!deps.config.auth.auth0 || !userIds.length) return out;
  const keys = userIds.map(enrolledKey);
  const rows = await deps.db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings).where(inIds(appSettings.key, keys)).all();
  for (const r of rows) {
    const uid = r.key.slice(AUTH0_MFA_ENROLLED_PREFIX.length);
    const h = parseEnrolledHint(r.value);
    if (h) out.set(uid, { mfa: h.mfa, passkey: h.passkey });
  }
  return out;
}

export { STEP_UP_FRESH_MS };
