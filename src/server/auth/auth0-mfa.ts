/**
 * Wave 2 Auth0 MFA & Passkey sync helpers:
 * - Captures and stores `amr` / `auth_time` MFA proof from Auth0 OIDC callbacks & /mobile/exchange.
 * - Syncs Auth0 Management API v2 authentication-methods (TOTP, SMS, recovery-code, WebAuthn/passkeys)
 *   into cached `appSettings` markers so per-request enforcement (guards.ts, workspace-security.ts)
 *   never adds per-request Auth0 HTTP latency while staying accurate.
 */
import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { and, eq, gt, gte, inArray, lt, notExists, or, sql } from "drizzle-orm"; // sql: json_set / json_extract (SQLite JSON1, on D1 too)
import type { Deps } from "../context";
import { accounts, appSettings, sessions, users } from "../db/schema";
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
/**
 * For someone the two-step wall blocks, a saved "not set up" is trusted only this long before the provider is asked
 * again (guards.ts), so a person who has just set up an authenticator gets through within seconds. At most one lookup
 * per window, failed lookups included.
 */
export const AUTH0_BLOCKED_RECHECK_MS = 20_000;
/**
 * Account and security's read (GET /api/account/auth0-mfa) asks the provider at most once per this window per person,
 * sharing the claim with the guard's lookups; loads inside it get the saved answer and method list, never an error.
 */
export const AUTH0_PAGE_WINDOW_MS = 10_000;
const AUTH0_MFA_METHODS_PREFIX = "auth0_mfa_methods:";
const MAX_SAVED_METHODS = 20;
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

/**
 * updatedAt: when the provider last answered. checkedAt: when someone last claimed a lookup, answered or not (bounds
 * retries and parallel lookups). v: HINT_VERSION once saved under the current rule of what counts as two-step; an
 * older hint is looked up again at the next check and is not reported meanwhile where it could be wrong.
 */
interface EnrolledHint {
  mfa: boolean;
  passkey: boolean;
  updatedAt: number;
  checkedAt?: number;
  v?: number;
}
const HINT_VERSION = 2;

function parseEnrolledHint(raw: string | null | undefined): EnrolledHint | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<EnrolledHint>;
    return {
      mfa: !!parsed.mfa,
      passkey: !!parsed.passkey,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
      ...(typeof parsed.checkedAt === "number" ? { checkedAt: parsed.checkedAt } : {}),
      ...(typeof parsed.v === "number" ? { v: parsed.v } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * What a saved hint may be trusted to say. With the Management API configured, a hint saved under the older rule
 * (which counted a password) says nothing until a lookup saves it again, in the guard and in Workspace Security alike,
 * even while the provider can't answer. Without it, hints only ever came from a sign in's own two-step claim.
 */
function trustedHint(deps: Pick<Deps, "config">, h: EnrolledHint | null): { mfa: boolean; passkey: boolean } {
  if (!h || (deps.config.auth.auth0Management && (h.v ?? 0) < HINT_VERSION)) return { mfa: false, passkey: false };
  return { mfa: h.mfa, passkey: h.passkey };
}

/** When the provider was last asked about this person (an older rule's answer counts as never). */
const lastLook = (h: EnrolledHint) => Math.max((h.v ?? 0) >= HINT_VERSION ? h.updatedAt : 0, h.checkedAt ?? 0);
/** The same as lastLook, in SQL over app_settings.value, for the atomic claim. */
const lastLookSql = sql`max(case when coalesce(json_extract(${appSettings.value}, '$.v'), 0) >= ${HINT_VERSION} then coalesce(json_extract(${appSettings.value}, '$.updatedAt'), 0) else 0 end, coalesce(json_extract(${appSettings.value}, '$.checkedAt'), 0))`;

/**
 * Stamps checkedAt on the hint and nothing else (one statement, so a hint that just became true is never overwritten),
 * creating a "not set up" row when there is none. Used for a failed lookup, so the next waits for the window.
 */
async function stampChecked(deps: Pick<Deps, "db" | "now">, userId: string): Promise<void> {
  const nowMs = deps.now().getTime();
  await writeForUser(deps, userId, enrolledKey(userId), JSON.stringify({ mfa: false, passkey: false, updatedAt: 0, checkedAt: nowMs } satisfies EnrolledHint), { stampMs: nowMs });
}

/**
 * Claims the next lookup for this person, atomically across servers: true for the one caller that may ask the provider
 * now. A row is created, or its checkedAt moved to now only while its last look is older than maxAgeMs; whoever's
 * statement changes the row holds the claim, everyone else uses the saved hint. If the holder's lookup fails, the
 * stamp stays and the next window claims again.
 */
async function claimLookup(deps: Pick<Deps, "db" | "now">, userId: string, maxAgeMs: number): Promise<boolean> {
  const nowMs = deps.now().getTime();
  const key = enrolledKey(userId);
  // Created only while the account exists (as writeForUser), so a deleted person's lookup is never claimed.
  const placeholder = JSON.stringify({ mfa: false, passkey: false, updatedAt: 0, checkedAt: nowMs } satisfies EnrolledHint);
  const created = await deps.db.all<{ key: string }>(sql`insert into ${appSettings} (key, value) select ${key}, ${placeholder} where exists (select 1 from ${users} where ${users.id} = ${userId}) on conflict (key) do nothing returning key`);
  if (created.length) return true;
  const claimed = await deps.db.update(appSettings).set({ value: sql`json_set(${appSettings.value}, '$.checkedAt', ${nowMs})` })
    .where(and(eq(appSettings.key, key), sql`${lastLookSql} < ${nowMs - maxAgeMs}`)).returning({ key: appSettings.key }).all();
  return claimed.length > 0;
}

/**
 * Someone started setting up an authenticator at the provider: the next guard check asks the provider again. Only the
 * timestamps change (one statement), so what the hint knows is kept, including a "set up" written meanwhile. No row:
 * nothing to mark, since a missing hint is looked up anyway.
 */
export async function markAuth0HintStale(deps: Pick<Deps, "db">, userId: string): Promise<void> {
  await deps.db.update(appSettings).set({ value: sql`json_remove(json_set(${appSettings.value}, '$.updatedAt', 0), '$.checkedAt')` })
    .where(eq(appSettings.key, enrolledKey(userId)));
}

/**
 * Writes one of a person's rows only while their account exists, in one statement, so a lookup or a sign in that
 * finishes just after the account was deleted can't put its row back. onConflict: what an existing row becomes.
 */
async function writeForUser(deps: Pick<Deps, "db">, userId: string, key: string, value: string, onConflict: "replace" | { stampMs: number }): Promise<void> {
  const update = onConflict === "replace" ? sql`excluded.value` : sql`json_set(${appSettings.value}, '$.checkedAt', ${onConflict.stampMs})`;
  await deps.db.run(sql`insert into ${appSettings} (key, value) select ${key}, ${value} where exists (select 1 from ${users} where ${users.id} = ${userId}) on conflict (key) do update set value = ${update}`);
}

/**
 * Saves a lookup's answer, as of when the lookup started (updatedAt = startedAt), and only if no answer from a lookup
 * that started later was saved meanwhile (one conditional statement; also only while the account exists). Answers
 * whether it was saved: a slower, older lookup never overwrites a newer answer.
 */
async function saveEnrolledHint(deps: Pick<Deps, "db">, userId: string, hint: Pick<EnrolledHint, "mfa" | "passkey">, startedAt: number): Promise<boolean> {
  const value = JSON.stringify({ mfa: hint.mfa, passkey: hint.passkey, updatedAt: startedAt, v: HINT_VERSION } satisfies EnrolledHint);
  const saved = await deps.db.all<{ key: string }>(sql`insert into ${appSettings} (key, value) select ${enrolledKey(userId)}, ${value}
    where exists (select 1 from ${users} where ${users.id} = ${userId})
    on conflict (key) do update set value = excluded.value
    where coalesce(json_extract(${appSettings.value}, '$.updatedAt'), 0) <= ${startedAt} returning key`);
  return saved.length > 0;
}

/**
 * Removes everything saved about a person's provider two-step: the hint, the saved method list and each session's
 * proof. Exact keys, and for the session proofs the bounded range ["auth0_mfa_session:<id>:", ...:U+FFFF), so one id
 * never clears another's (usr_1 never touches usr_10). Called before and after an account is deleted.
 */
export async function forgetAuth0Data(deps: Pick<Deps, "db">, userIds: readonly string[]): Promise<void> {
  for (const id of new Set(userIds)) {
    const proofs = `${AUTH0_MFA_SESSION_PREFIX}${id}:`;
    await deps.db.delete(appSettings).where(or(
      inArray(appSettings.key, [enrolledKey(id), `${AUTH0_MFA_METHODS_PREFIX}${id}`]),
      and(gte(appSettings.key, proofs), lt(appSettings.key, `${proofs}￿`)),
    ));
  }
}

/**
 * forgetAuth0Data again once the account row is gone, for a lookup that wrote in the moment between the clean up
 * before the delete and the delete itself (writes after it are refused by writeForUser). Never throws: the account is
 * already deleted, so a failure is logged and reported, as the other after delete steps are.
 */
export async function sweepAuth0DataAfterDelete(deps: Pick<Deps, "db" | "log" | "reportError">, userIds: readonly string[]): Promise<void> {
  try {
    await forgetAuth0Data(deps, userIds);
  } catch (err) {
    deps.log?.warn("auth0_data.after_delete_failed", { count: userIds.length });
    deps.reportError?.(err, { where: "auth0_data.after_delete" });
  }
}

/** Forgets the saved method list (a method was removed, so it is out of date until the next lookup). */
export async function forgetAuth0MethodList(deps: Pick<Deps, "db">, userId: string): Promise<void> {
  await deps.db.delete(appSettings).where(eq(appSettings.key, `${AUTH0_MFA_METHODS_PREFIX}${userId}`));
}

/**
 * The provider's authentication method types that are a real second factor. Password, email, email verification and
 * recovery codes are not (a recovery code only backs up one of these). An unknown type does not count and is logged
 * by its type name only.
 */
const SECOND_FACTOR_TYPES = new Set([
  "totp", "otp", "push", "push-notification", "guardian", "phone", "sms", "voice",
  "webauthn", "webauthn-roaming", "webauthn-platform", "passkey", "fido", "fido2",
]);
const NOT_TWO_STEP_TYPES = new Set(["password", "email", "email-verification", "recovery-code"]);
function isSecondFactor(deps: Pick<Deps, "log">, m: Pick<Auth0AuthMethod, "type">): boolean {
  const t = m.type.trim().toLowerCase();
  if (SECOND_FACTOR_TYPES.has(t)) return true;
  if (!NOT_TWO_STEP_TYPES.has(t)) deps.log?.warn("auth0.unknown_method_type", { type: t.replace(/[^a-z0-9._-]/g, "").slice(0, 40) });
  return false;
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
  await writeForUser(deps, userId, sessionKey(userId, sessionId), payload, "replace");

  // "Set up" from this sign in's own claim. It is not a lookup at the provider, so the hint keeps the time of the last
  // one: the next check still asks, and Account and security still fetches the method list.
  const existing = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get();
  const prev = parseEnrolledHint(existing?.value);
  const claimed = JSON.stringify({
    mfa: true, passkey: (prev?.passkey ?? false) || amrHasPasskey(amr), updatedAt: prev?.updatedAt ?? 0, v: HINT_VERSION,
    ...(prev?.checkedAt === undefined ? {} : { checkedAt: prev.checkedAt }),
  } satisfies EnrolledHint);
  await writeForUser(deps, userId, enrolledKey(userId), claimed, "replace");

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
  deps: Pick<Deps, "config" | "db" | "now" | "log">,
  userId: string,
  opts?: { skipRemote?: boolean },
): Promise<Auth0MfaStatus> {
  const managed = !!deps.config.auth.auth0;
  const managementConfigured = !!deps.config.auth.auth0Management;
  const accountId = managed ? await findAuth0AccountId(deps, userId) : null;
  const existingRow = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get();
  const hint = parseEnrolledHint(existingRow?.value);

  if (!managed || !accountId) {
    // No provider account linked any more (unlinked): what was saved about it is out of date, so it goes.
    if (managed && existingRow) await deps.db.delete(appSettings).where(inArray(appSettings.key, [enrolledKey(userId), `${AUTH0_MFA_METHODS_PREFIX}${userId}`]));
    return { managed, linked: false, managementConfigured, enrolled: false, passkeyEnrolled: false, methods: [] };
  }

  const known = trustedHint(deps, hint);
  if (!managementConfigured || opts?.skipRemote) {
    return { managed, linked: true, managementConfigured, enrolled: known.mfa, passkeyEnrolled: known.passkey, methods: [] };
  }

  const startedAt = deps.now().getTime();
  const res = await listAuth0AuthMethods(deps.config.auth.auth0Management, accountId);
  if (!res.ok) {
    await stampChecked(deps, userId).catch(() => undefined);
    return { managed, linked: true, managementConfigured, enrolled: known.mfa, passkeyEnrolled: known.passkey, methods: [] };
  }
  const confirmed = res.methods.filter((m) => m.confirmed !== false);
  // Only a real second factor counts (a password or a confirmed email is not one); the page still lists every method.
  const enrolled = confirmed.filter((m) => isSecondFactor(deps, m)).length > 0;
  const passkeyEnrolled = confirmed.some(authMethodIsPasskey);
  if (!(await saveEnrolledHint(deps, userId, { mfa: enrolled, passkey: passkeyEnrolled }, startedAt))) {
    // A lookup that started later already saved its answer: that one stands, and is what this caller gets too.
    const now = trustedHint(deps, parseEnrolledHint((await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get())?.value));
    return { managed, linked: true, managementConfigured, enrolled: now.mfa, passkeyEnrolled: now.passkey, methods: await savedMethods(deps, userId) };
  }
  await saveMethods(deps, userId, res.methods, startedAt).catch(() => undefined);
  return {
    managed,
    linked: true,
    managementConfigured,
    enrolled,
    passkeyEnrolled,
    methods: res.methods,
  };
}

/** The method list from the last successful lookup, for Account and security's loads inside the window. */
const methodsKey = (userId: string) => `${AUTH0_MFA_METHODS_PREFIX}${userId}`;
/**
 * Saves the method list with its hint: only while the hint still holds this lookup's answer (updatedAt = startedAt),
 * so a newer lookup's hint and list are never mixed with an older list, and only while the account exists.
 */
async function saveMethods(deps: Pick<Deps, "db">, userId: string, methods: Auth0AuthMethod[], startedAt: number): Promise<void> {
  const value = JSON.stringify(methods.slice(0, MAX_SAVED_METHODS).map((m) => ({
    id: m.id, type: m.type, ...(m.name ? { name: m.name } : {}), ...(m.confirmed === undefined ? {} : { confirmed: m.confirmed }),
    ...(m.createdAt ? { createdAt: m.createdAt } : {}), ...(m.lastUsedAt ? { lastUsedAt: m.lastUsedAt } : {}),
  })));
  await deps.db.run(sql`insert into ${appSettings} (key, value) select ${methodsKey(userId)}, ${value}
    where exists (select 1 from ${users} where ${users.id} = ${userId})
      and exists (select 1 from ${appSettings} h where h.key = ${enrolledKey(userId)} and json_extract(h.value, '$.updatedAt') = ${startedAt})
    on conflict (key) do update set value = excluded.value`);
}
async function savedMethods(deps: Pick<Deps, "db">, userId: string): Promise<Auth0AuthMethod[]> {
  const row = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, methodsKey(userId))).get();
  try {
    const list = row?.value ? (JSON.parse(row.value) as unknown) : [];
    return Array.isArray(list) ? (list as Auth0AuthMethod[]) : [];
  } catch {
    return [];
  }
}

/** Account and security's loads in flight in this isolate, by person. */
const pageInFlight = new Map<string, Promise<Auth0MfaStatus>>();

/**
 * Account and security's read of the provider's methods (GET /api/account/auth0-mfa). It asks the provider only when
 * the last look is older than AUTH0_PAGE_WINDOW_MS (or the hint was marked for a fresh look after a setup started),
 * once at a time: parallel loads in this isolate share it, and across servers the window is claimed in the database
 * first, with the guard's lookups. Other loads get the saved answer and the saved method list. The shape is
 * getAuth0MfaStatus's, and "couldn't check" reads as before (no methods, the saved yes or no): when the last look got
 * no answer, the saved list is not shown either.
 */
export async function getAuth0MfaStatusForPage(deps: Pick<Deps, "config" | "db" | "now" | "log">, userId: string): Promise<Auth0MfaStatus> {
  if (!deps.config.auth.auth0 || !deps.config.auth.auth0Management) return getAuth0MfaStatus(deps, userId);
  // A lookup already running here is shared first: its claim's fresh stamp must not make a parallel load skip it.
  const running = pageInFlight.get(userId);
  if (running) return running;
  const row = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get();
  const hint = parseEnrolledHint(row?.value);
  const started = pageInFlight.get(userId);
  if (started) return started;
  const fromSaved = async (): Promise<Auth0MfaStatus> => {
    const h = parseEnrolledHint((await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get())?.value);
    const known = trustedHint(deps, h);
    const answered = !!h && (h.v ?? 0) >= HINT_VERSION && h.updatedAt >= (h.checkedAt ?? 0);
    const linked = !!(await findAuth0AccountId(deps, userId));
    return { managed: true, linked, managementConfigured: true, enrolled: linked && known.mfa, passkeyEnrolled: linked && known.passkey, methods: linked && answered ? await savedMethods(deps, userId) : [] };
  };
  if (hint && deps.now().getTime() - lastLook(hint) <= AUTH0_PAGE_WINDOW_MS) return fromSaved();
  const lookup = (async () => {
    if (!(await claimLookup(deps, userId, AUTH0_PAGE_WINDOW_MS))) return fromSaved(); // another server is asking
    return getAuth0MfaStatus(deps, userId);
  })().finally(() => pageInFlight.delete(userId));
  pageInFlight.set(userId, lookup);
  return lookup;
}

/** Lookups in flight in this isolate, by person: parallel requests share one answer. */
const inFlight = new Map<string, Promise<{ mfa: boolean; passkey: boolean }>>();

/**
 * Fast local check for per-request MFA & passkey policy guards: the saved hint while it is younger than maxAgeMs
 * (default 5 minutes), else one Management API lookup when it is configured. One lookup per person at a time: in this
 * isolate parallel requests share it (inFlight), and across servers the window is claimed in the database first
 * (claimLookup), so the provider is asked at most once per window whatever it answers; the others use the saved hint.
 */
export async function getAuth0GuardHints(
  deps: Pick<Deps, "config" | "db" | "now" | "log">,
  userId: string,
  opts?: { maxAgeMs?: number },
): Promise<{ mfa: boolean; passkey: boolean }> {
  if (!deps.config.auth.auth0) return { mfa: false, passkey: false };
  const row = await deps.db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, enrolledKey(userId))).get();
  const hint = parseEnrolledHint(row?.value);
  const saved = trustedHint(deps, hint);
  if (!deps.config.auth.auth0Management) return saved;
  // A lookup already running here is shared first: its claim's fresh stamp must not make a parallel request skip it.
  const shared = inFlight.get(userId);
  if (shared) return shared;
  const maxAgeMs = opts?.maxAgeMs ?? CACHE_TTL_MS;
  if (hint && deps.now().getTime() - lastLook(hint) <= maxAgeMs) return saved;
  const lookup = (async () => {
    if (!(await claimLookup(deps, userId, maxAgeMs))) return saved; // another server is asking
    const status = await getAuth0MfaStatus(deps, userId);
    return { mfa: status.enrolled, passkey: status.passkeyEnrolled };
  })().finally(() => inFlight.delete(userId));
  inFlight.set(userId, lookup);
  return lookup;
}

/**
 * Batch reads cached Auth0 MFA & passkey hints for Workspace Security reporting without N+1 HTTP calls. With the
 * Management API configured, a hint saved under the older rule (which counted a password) is not reported until a
 * check saves it again; without it, hints only ever came from a sign in's two-step claim and are kept.
 */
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
    if (h) out.set(uid, trustedHint(deps, h));
  }
  return out;
}

export { STEP_UP_FRESH_MS };
