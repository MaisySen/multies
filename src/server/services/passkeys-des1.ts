/**
 * DES1 passkeys (WebAuthn) for the web app, flag PASSKEY_DES1. Our own session layer, so the identity provider's
 * shared tenant (staging and production) is not changed.
 *
 * - The relying party is this deployment's APP_URL: rpId is its host, the expected origin is its origin, exactly.
 * - User verification is required on add and on sign in (Face ID, fingerprint, the device PIN or the security key PIN).
 * - Challenges are single use and short lived: a random nonce in an HttpOnly cookie names a row in `verifications`
 *   (stored as a SHA-256 hash), and the row is deleted in the same statement that reads it, so a replay finds nothing.
 * - Only public material is stored (credential id, COSE public key, counter, transports). A counter that goes back is
 *   refused and audited (a cloned authenticator).
 * - The WebAuthn library is loaded inside these calls only (dynamic import), so the Worker's startup cost is unchanged.
 * - Recovery is the normal sign in. Nothing here can sign anyone in without a verified passkey assertion.
 * - Adding or removing one needs a session signed in during the last 15 minutes, checked when the challenge is taken
 *   and again when the passkey is saved. A passkey outlives the session that added it (and an identity provider block),
 *   so an old or stolen session must not be able to add one. Each change is emailed to the account's address.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Deps } from "../context";
import { members, sessions, users, verifications } from "../db/schema";
import { passkeysDes1 } from "../db/schema-des1";
import { HttpError } from "../lib/errors";
import { newId } from "../lib/crypto";
import { audit } from "./audit";

export const PK_COOKIE = "multies_pk_des1";
export const CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_PASSKEYS = 10;
/** Adding or removing a passkey needs a session signed in during the last 15 minutes (Better Auth's freshAge). */
export const FRESH_MS = 15 * 60_000;
const ADD_AGAIN = "For your safety, sign out and sign in again, then add the passkey.";
const ALGS = [-7, -8, -257]; // ES256, EdDSA, RS256

type Purpose = "reg" | "auth";
interface Stored { c: string; p: Purpose; u?: string }

export function relyingParty(appUrl: string): { rpID: string; origin: string } {
  const u = new URL(appUrl);
  return { rpID: u.hostname, origin: u.origin };
}

const lib = () => import("@simplewebauthn/server");

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function sha(s: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
}
const ident = async (nonce: string) => `pkdes1:${await sha(nonce)}`;
export const isNonce = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{32,64}$/.test(v);

async function saveChallenge(deps: Deps, stored: Stored): Promise<string> {
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = deps.now().getTime();
  await deps.db.insert(verifications).values({ id: newId("vrf"), identifier: await ident(nonce), value: JSON.stringify(stored), expiresAt: new Date(now + CHALLENGE_TTL_MS) });
  return nonce;
}

/** Burns the challenge: one atomic delete; a second use (or a racing one) finds nothing. */
async function takeChallenge(deps: Deps, nonce: unknown, purpose: Purpose): Promise<Stored> {
  if (!isNonce(nonce)) throw new HttpError(400, "challenge_missing", "That took too long. Try again.");
  const row = await deps.db.delete(verifications).where(eq(verifications.identifier, await ident(nonce)))
    .returning({ value: verifications.value, expiresAt: verifications.expiresAt }).get();
  if (!row) throw new HttpError(400, "challenge_used", "That took too long. Try again.");
  if (new Date(row.expiresAt).getTime() <= deps.now().getTime()) throw new HttpError(400, "challenge_expired", "That took too long. Try again.");
  let s: Stored;
  try { s = JSON.parse(row.value) as Stored; } catch { throw new HttpError(400, "challenge_used", "That took too long. Try again."); }
  if (s.p !== purpose || typeof s.c !== "string") throw new HttpError(400, "challenge_used", "That took too long. Try again.");
  return s;
}

/** A short device hint for the list, from what the authenticator told us (no tracking, no AAGUID lookups). */
export function deviceHint(row: { transports: string | null; deviceType: string | null; backedUp: boolean }): string {
  let t: string[];
  try { t = row.transports ? (JSON.parse(row.transports) as string[]) : []; } catch { t = []; }
  if (row.backedUp || row.deviceType === "multiDevice") return "Synced passkey";
  if (t.includes("usb") || t.includes("nfc") || t.includes("ble")) return "Security key";
  if (t.includes("internal")) return "This device only";
  return "Passkey";
}

export function cleanName(v: unknown, fallback: string): string {
  const s = typeof v === "string" ? [...v].filter((ch) => { const n = ch.charCodeAt(0); return n > 31 && n !== 127; }).join("").replace(/\s+/g, " ").trim().slice(0, 60) : "";
  return s || fallback;
}

export function defaultName(ua: string | undefined): string {
  const u = ua ?? "";
  if (/iPhone|iPad/.test(u)) return "iPhone or iPad";
  if (/Mac OS X/.test(u)) return "Mac";
  if (/Android/.test(u)) return "Android phone";
  if (/Windows/.test(u)) return "Windows computer";
  if (/CrOS/.test(u)) return "Chromebook";
  return "Passkey";
}

async function firstOrg(deps: Deps, userId: string): Promise<string | null> {
  const s = await deps.db.select({ org: sessions.activeOrganizationId }).from(sessions)
    .where(and(eq(sessions.userId, userId), sql`${sessions.activeOrganizationId} is not null`)).orderBy(desc(sessions.updatedAt)).limit(1).get();
  if (s?.org) {
    const m = await deps.db.select({ id: members.id }).from(members).where(and(eq(members.userId, userId), eq(members.organizationId, s.org))).get();
    if (m) return s.org;
  }
  const m = await deps.db.select({ org: members.organizationId }).from(members).where(eq(members.userId, userId)).orderBy(asc(members.createdAt)).limit(1).get();
  return m?.org ?? null;
}

async function note(deps: Deps, orgId: string | null, e: { userId: string; email?: string | null; action: string; targetId?: string; ip?: string | null; metadata?: Record<string, unknown> }) {
  if (!orgId) { deps.log?.info(e.action, { user: e.userId }); return; }
  await audit(deps.db, { orgId, actorUserId: e.userId, actorEmail: e.email ?? null, action: e.action, targetType: "passkey", targetId: e.targetId, ip: e.ip ?? null, metadata: e.metadata });
}

export interface Who { userId: string; email: string; name: string; orgId: string; sessionId: string }

/** True when this session signed in during the last FRESH_MS. A session that can't be found is never fresh. */
export async function signedInRecently(deps: Deps, sessionId: string): Promise<boolean> {
  const s = await deps.db.select({ createdAt: sessions.createdAt }).from(sessions).where(eq(sessions.id, sessionId)).get();
  const age = s ? deps.now().getTime() - new Date(s.createdAt).getTime() : Infinity;
  return age >= 0 && age <= FRESH_MS;
}

/** What kind of passkey, in words we wrote (never the name whoever added it chose). */
function passkeyKind(row: { transports: string | null; deviceType: string | null; backedUp: boolean }): string {
  const hint = deviceHint(row);
  return hint === "Synced passkey" ? "a synced passkey" : hint === "Security key" ? "a security key" : hint === "This device only" ? "a passkey kept on one device" : "a passkey";
}

type PasskeyChange =
  | { kind: "added" | "removed"; passkey: { transports: string | null; deviceType: string | null; backedUp: boolean }; ip?: string | null }
  | { kind: "removed_by_support"; count: number };

/**
 * Emails the account's address that a passkey was added or removed: what kind, when, from which IP address, and where
 * to check. Only to a confirmed address. Account security mail (never through an alias or catch all). A failure is
 * logged and never undoes the change.
 */
async function mailPasskeyChange(deps: Deps, userId: string, orgId: string | null, change: PasskeyChange) {
  try {
    const u = await deps.db.select({ email: users.email, verified: users.emailVerified }).from(users).where(eq(users.id, userId)).get();
    if (!u?.verified) { deps.log?.info("passkey.mail_skipped", { reason: "address_not_confirmed" }); return; }
    const app = deps.config.appName || "Multies";
    const when = deps.now().toISOString().replace("T", " ").slice(0, 16) + " UTC";
    let subject: string;
    let text: string;
    if (change.kind === "removed_by_support") {
      subject = `Your ${app} passkeys were removed`;
      text = `${app} support removed ${change.count === 1 ? "your passkey" : `all ${change.count} of your passkeys`} from your ${app} account (${u.email}) `
        + `on ${when}, and signed you out everywhere, to secure the account.\n\nYou can add a passkey again in Account and security after you sign in.`;
    } else {
      const ip = change.ip && !change.ip.startsWith("unknown") ? change.ip : null;
      const from = ip ? `from the IP address ${ip}` : "from an IP address we couldn't see";
      const kind = passkeyKind(change.passkey);
      subject = change.kind === "added" ? `A passkey was added to your ${app} account` : `A passkey was removed from your ${app} account`;
      text = `${kind[0]!.toUpperCase()}${kind.slice(1)} was ${change.kind} ${change.kind === "added" ? "to" : "from"} your ${app} account (${u.email}) on ${when}, ${from}.\n\n`
        + "If this was you, there is nothing to do. If it wasn't, open Account and security, remove any passkey you don't recognise, "
        + "sign out everywhere, and change your password.";
    }
    const { sendSystemEmail } = await import("./system-mail");
    const r = await sendSystemEmail(deps, {
      to: u.email, orgId: orgId || undefined, subject, text, template: "notice", accountSecurity: true, // orgId: a demo workspace sends none
      action: { label: "Open Account and security", url: `${deps.config.appUrl}/app/settings/account` },
    });
    if (!r.delivered && r.via !== "none") deps.log?.warn("passkey.mail_failed", { change: change.kind, detail: r.detail ?? null });
  } catch (err) {
    deps.log?.warn("passkey.mail_failed", { change: change.kind, error: String(err instanceof Error ? err.message : err).slice(0, 120) });
    deps.reportError?.(err, { where: "passkey.mail" });
  }
}

/**
 * Removes every Multies passkey a person has (an operator securing a compromised account): their two-step marks go too,
 * the person's workspace activity log says so (by: operator), and they are emailed. Returns how many were removed.
 */
export async function removeAllPasskeys(deps: Deps, userId: string, by: { operatorId: string; operatorEmail?: string | null; reason?: string | null }): Promise<number> {
  const gone = await deps.db.delete(passkeysDes1).where(eq(passkeysDes1.userId, userId)).returning({ id: passkeysDes1.id });
  if (!gone.length) return 0;
  const { forgetPasskey } = await import("../auth/two-factor-session");
  for (const p of gone) await forgetPasskey(deps, userId, p.id);
  const orgId = await firstOrg(deps, userId);
  if (orgId) {
    await audit(deps.db, {
      orgId, actorUserId: by.operatorId, actorEmail: by.operatorEmail ?? null, action: "passkeys.removed_by_operator", targetType: "user", targetId: userId,
      metadata: { by: "operator", count: gone.length, ...(by.reason ? { reason: by.reason } : {}) },
    });
  }
  await mailPasskeyChange(deps, userId, orgId, { kind: "removed_by_support", count: gone.length });
  return gone.length;
}

export async function listPasskeys(deps: Deps, userId: string) {
  const rows = await deps.db.select().from(passkeysDes1).where(eq(passkeysDes1.userId, userId)).orderBy(asc(passkeysDes1.createdAt)).limit(MAX_PASSKEYS + 5).all();
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, device: deviceHint(r) }));
}

export async function registrationOptions(deps: Deps, who: Who) {
  const existing = await deps.db.select({ credentialId: passkeysDes1.credentialId, transports: passkeysDes1.transports }).from(passkeysDes1).where(eq(passkeysDes1.userId, who.userId)).all();
  if (existing.length >= MAX_PASSKEYS) throw new HttpError(409, "passkey_limit", `You can keep up to ${MAX_PASSKEYS} passkeys. Remove one first.`);
  if (!(await signedInRecently(deps, who.sessionId))) throw new HttpError(403, "reauth_required", ADD_AGAIN);
  const { generateRegistrationOptions } = await lib();
  const { rpID } = relyingParty(deps.config.appUrl);
  const options = await generateRegistrationOptions({
    rpName: deps.config.appName || "Multies",
    rpID,
    userName: who.email,
    userDisplayName: who.name || who.email,
    userID: new TextEncoder().encode(who.userId),
    attestationType: "none",
    timeout: CHALLENGE_TTL_MS,
    excludeCredentials: existing.map((e) => ({ id: e.credentialId, transports: parseTransports(e.transports) })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    supportedAlgorithmIDs: ALGS,
  });
  const nonce = await saveChallenge(deps, { c: options.challenge, p: "reg", u: who.userId });
  return { options, nonce };
}

function parseTransports(t: string | null) {
  try { return t ? (JSON.parse(t) as ("ble" | "cable" | "hybrid" | "internal" | "nfc" | "smart-card" | "usb")[]) : undefined; } catch { return undefined; }
}

export async function registerPasskey(deps: Deps, who: Who, nonce: unknown, body: { response?: unknown; name?: unknown }, meta: { ip?: string | null; ua?: string }) {
  const stored = await takeChallenge(deps, nonce, "reg");
  if (stored.u !== who.userId) throw new HttpError(400, "challenge_used", "That took too long. Try again.");
  // Checked again here: a challenge taken while the session was recent must not add a passkey once it no longer is.
  if (!(await signedInRecently(deps, who.sessionId))) throw new HttpError(403, "reauth_required", ADD_AGAIN);
  if (!body.response || typeof body.response !== "object") throw new HttpError(400, "bad_request", "Something went wrong. Try again.");
  const { verifyRegistrationResponse } = await lib();
  const rp = relyingParty(deps.config.appUrl);
  let v;
  try {
    v = await verifyRegistrationResponse({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      response: body.response as any,
      expectedChallenge: stored.c, expectedOrigin: rp.origin, expectedRPID: rp.rpID,
      requireUserVerification: true, supportedAlgorithmIDs: ALGS,
    });
  } catch (err) {
    deps.log?.warn("passkey.add_refused", { reason: String(err instanceof Error ? err.message : err).slice(0, 120) });
    await note(deps, who.orgId, { userId: who.userId, email: who.email, action: "passkey.add_refused", ip: meta.ip });
    throw new HttpError(400, "passkey_refused", "That passkey could not be checked. Try again.");
  }
  if (!v.verified || !v.registrationInfo) throw new HttpError(400, "passkey_refused", "That passkey could not be checked. Try again.");
  const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
  const count = await deps.db.select({ n: sql<number>`count(*)` }).from(passkeysDes1).where(eq(passkeysDes1.userId, who.userId)).get();
  if ((count?.n ?? 0) >= MAX_PASSKEYS) throw new HttpError(409, "passkey_limit", `You can keep up to ${MAX_PASSKEYS} passkeys. Remove one first.`);
  const dup = await deps.db.select({ id: passkeysDes1.id }).from(passkeysDes1).where(eq(passkeysDes1.credentialId, credential.id)).get();
  if (dup) throw new HttpError(409, "passkey_exists", "This passkey is already added.");
  const id = newId("pk");
  const now = deps.now();
  const name = cleanName(body.name, defaultName(meta.ua));
  await deps.db.insert(passkeysDes1).values({
    id, userId: who.userId, credentialId: credential.id, publicKey: b64url(credential.publicKey), counter: credential.counter,
    transports: credential.transports?.length ? JSON.stringify(credential.transports) : null,
    deviceType: credentialDeviceType, backedUp: !!credentialBackedUp, name, createdAt: now,
  });
  await note(deps, who.orgId, { userId: who.userId, email: who.email, action: "passkey.added", targetId: id, ip: meta.ip });
  await mailPasskeyChange(deps, who.userId, who.orgId, {
    kind: "added", ip: meta.ip,
    passkey: { transports: credential.transports?.length ? JSON.stringify(credential.transports) : null, deviceType: credentialDeviceType, backedUp: !!credentialBackedUp },
  });
  return { id };
}

export async function authenticationOptions(deps: Deps) {
  const { generateAuthenticationOptions } = await lib();
  const { rpID } = relyingParty(deps.config.appUrl);
  const options = await generateAuthenticationOptions({ rpID, userVerification: "required", timeout: CHALLENGE_TTL_MS, allowCredentials: [] });
  const nonce = await saveChallenge(deps, { c: options.challenge, p: "auth" });
  return { options, nonce };
}

/** The one refusal a passkey sign in gives, whatever the reason (nothing about which check failed). */
export const passkeyRefused = () => new HttpError(401, "passkey_refused", "That passkey did not work here. Sign in another way, then add it again in Account and security.");

/**
 * Verifies a sign in assertion and answers the person it belongs to; the caller opens the session, then calls
 * passkeySignInStillAllowed and, if so, notePasskeySignIn. The counter is saved here (so a clone is caught), and only
 * while the passkey still exists; when and from where it was last used is recorded only for a sign in that completes.
 */
export async function verifyAuthentication(deps: Deps, nonce: unknown, body: { response?: unknown }, meta: { ip?: string | null }) {
  const stored = await takeChallenge(deps, nonce, "auth");
  const resp = body.response as { id?: unknown } | undefined;
  const credId = resp && typeof resp.id === "string" && resp.id.length <= 1400 ? resp.id : null;
  const generic = passkeyRefused;
  if (!credId) throw generic();
  const row = await deps.db.select().from(passkeysDes1).where(eq(passkeysDes1.credentialId, credId)).get();
  if (!row) { deps.log?.warn("passkey.unknown_credential", {}); throw generic(); }
  const user = await deps.db.select({ id: users.id, email: users.email, banned: users.banned }).from(users).where(eq(users.id, row.userId)).get();
  const orgId = await firstOrg(deps, row.userId);
  const fail = async (reason: string) => {
    await note(deps, orgId, { userId: row.userId, email: user?.email, action: reason === "counter" ? "passkey.counter_regression" : "passkey.sign_in_failed", targetId: row.id, ip: meta.ip, metadata: { reason } });
    return generic();
  };
  if (!user || user.banned) throw await fail("user");
  const { verifyAuthenticationResponse } = await lib();
  const rp = relyingParty(deps.config.appUrl);
  let v;
  try {
    v = await verifyAuthenticationResponse({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      response: body.response as any,
      expectedChallenge: stored.c, expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: true,
      credential: { id: row.credentialId, publicKey: fromB64url(row.publicKey), counter: row.counter, transports: parseTransports(row.transports) },
    });
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err);
    deps.log?.warn("passkey.sign_in_refused", { reason: msg.slice(0, 120) });
    throw await fail(/counter/i.test(msg) ? "counter" : "verify");
  }
  if (!v.verified) throw await fail("verify");
  const next = v.authenticationInfo.newCounter;
  // The library refuses a counter that did not go up when either side is not zero; this keeps the rule here as well.
  if ((next > 0 || row.counter > 0) && next <= row.counter) throw await fail("counter");
  // Removed meanwhile (an operator securing the account, or the person on another device): nothing to sign in with.
  const saved = await deps.db.update(passkeysDes1).set({ counter: next, backedUp: !!v.authenticationInfo.credentialBackedUp })
    .where(and(eq(passkeysDes1.id, row.id), eq(passkeysDes1.userId, row.userId))).returning({ id: passkeysDes1.id });
  if (!saved.length) throw await fail("removed");
  return { userId: row.userId, orgId, passkeyId: row.id, email: user.email };
}

/**
 * After the session for a passkey sign in is made: true only while the passkey still exists and the account is not
 * banned. An operator's "remove passkeys" or a ban can land between the check and the session; the caller then
 * deletes that session and gives the normal refusal.
 */
export async function passkeySignInStillAllowed(deps: Deps, userId: string, passkeyId: string): Promise<boolean> {
  const [pk, u] = await Promise.all([
    deps.db.select({ id: passkeysDes1.id }).from(passkeysDes1).where(and(eq(passkeysDes1.id, passkeyId), eq(passkeysDes1.userId, userId))).get(),
    deps.db.select({ banned: users.banned }).from(users).where(eq(users.id, userId)).get(),
  ]);
  return !!pk && !!u && !u.banned;
}

/** A passkey sign in that completed: when it was last used, and the workspace's audit row. */
export async function notePasskeySignIn(deps: Deps, s: { userId: string; orgId: string | null; passkeyId: string; email: string; ip?: string | null }) {
  await deps.db.update(passkeysDes1).set({ lastUsedAt: deps.now() }).where(eq(passkeysDes1.id, s.passkeyId));
  await note(deps, s.orgId, { userId: s.userId, email: s.email, action: "passkey.signed_in", targetId: s.passkeyId, ip: s.ip });
}

/** A passkey sign in refused after its session was made (removed or banned meanwhile): the audit row says so. */
export async function notePasskeySignInRevoked(deps: Deps, s: { userId: string; orgId: string | null; passkeyId: string; email: string; ip?: string | null }) {
  await note(deps, s.orgId, { userId: s.userId, email: s.email, action: "passkey.sign_in_failed", targetId: s.passkeyId, ip: s.ip, metadata: { reason: "revoked_during_sign_in" } });
}

async function own(deps: Deps, userId: string, id: string) {
  const row = await deps.db.select({ id: passkeysDes1.id, name: passkeysDes1.name, transports: passkeysDes1.transports, deviceType: passkeysDes1.deviceType, backedUp: passkeysDes1.backedUp })
    .from(passkeysDes1).where(and(eq(passkeysDes1.id, id), eq(passkeysDes1.userId, userId))).get();
  if (!row) throw new HttpError(404, "not_found", "Passkey not found.");
  return row;
}

export async function renamePasskey(deps: Deps, who: Who, id: string, name: unknown, meta: { ip?: string | null }) {
  const row = await own(deps, who.userId, id);
  const clean = cleanName(name, "");
  if (!clean) throw new HttpError(400, "bad_name", "Give the passkey a name.");
  await deps.db.update(passkeysDes1).set({ name: clean }).where(eq(passkeysDes1.id, row.id));
  await note(deps, who.orgId, { userId: who.userId, email: who.email, action: "passkey.renamed", targetId: row.id, ip: meta.ip });
  return { ok: true };
}

export async function removePasskey(deps: Deps, who: Who, id: string, meta: { ip?: string | null }) {
  const row = await own(deps, who.userId, id);
  if (!(await signedInRecently(deps, who.sessionId))) throw new HttpError(403, "reauth_required", "For your safety, sign in again to remove a passkey.");
  await deps.db.delete(passkeysDes1).where(and(eq(passkeysDes1.id, row.id), eq(passkeysDes1.userId, who.userId)));
  await note(deps, who.orgId, { userId: who.userId, email: who.email, action: "passkey.removed", targetId: row.id, ip: meta.ip });
  await mailPasskeyChange(deps, who.userId, who.orgId, { kind: "removed", passkey: row, ip: meta.ip });
  return { ok: true };
}
