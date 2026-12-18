import { and, desc, eq, gt, isNull, sql, getTableColumns, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";
import type { Deps } from "../context";
import { mnetDevices, mnetEnrollments, members, organizations, sessions, users } from "../db/schema";
import { randomToken, toB64 } from "../lib/crypto";
import { HttpError } from "../lib/errors";
import { authHeaders } from "../lib/host-cookie";
import { authFor } from "../auth";
import { audit } from "./audit";
import { ssoBlocks } from "../auth/session";
import { featureOn, featureWorkspaces, flagOrgCond, loadFlagOverrides } from "./console/flags";
import { MNET_PHONE_REDIRECT, mnetDeviceNameOk, type MnetDecision, type MnetLaunchInfo, type MnetPrepared } from "@/shared/mnet";

export const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/).refine((s) => {
  try { const b = Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0)); return b.length === 32 && toB64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") === s; } catch { return false; }
});
// Literal IPv4 loopback only. No arbitrary hosts, credentials, fragments,
// alternate numeric forms, redirects or caller-chosen callback paths.
const desktopRedirect = (s: string) => {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/mnet\/callback$/.test(s)) return false;
  const u = new URL(s);
  return Number(u.port) >= 1024 && Number(u.port) <= 65535 && u.href === s;
};
/**
 * Platform, return address and capability bind together. A phone returns only to the app's own fixed address and
 * only to join the workspace network (the phone never holds a Multies credential); desktop keeps the loopback rule.
 */
export const redirectFits = (r: { platform: string; redirectUri: string; capability?: string }) =>
  r.platform === "android" || r.platform === "ios" ? r.redirectUri === MNET_PHONE_REDIRECT && r.capability === "enroll" : desktopRedirect(r.redirectUri);
export const mnetWorkspaceId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
export const mnetVerifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);
export const mnetPlatform = z.enum(["linux", "windows", "macos", "android", "ios"]);
/** 1 to 40 characters after trimming, no control or direction override characters. */
export const mnetDeviceName = z.string().max(400).transform((s) => s.normalize("NFC").trim()).refine(mnetDeviceNameOk);
const launchFields = {
  redirectUri: z.string().max(120),
  deviceKey: digest, challenge: digest, state: digest,
  platform: mnetPlatform,
  capability: z.enum(["list", "enroll"]).default("list"),
  deviceName: mnetDeviceName.optional(),
};
export const mnetLaunch = z.object(launchFields).strict().refine(redirectFits);
export const mnetRequest = z.object({ ...launchFields, workspaceId: mnetWorkspaceId }).strict().refine(redirectFits);
// The desktop list credential exchange keeps exactly its original fields and platforms.
export const mnetProof = z.object({
  code: digest, verifier: mnetVerifier, workspaceId: mnetWorkspaceId,
  redirectUri: z.string().max(120).refine(desktopRedirect), deviceKey: digest, challenge: digest, state: digest,
  platform: z.enum(["linux", "windows", "macos"]),
}).strict();
export const mnetCheck = z.object({ workspaceId: mnetWorkspaceId, capability: z.literal("list"), deviceKey: digest.optional() }).strict().refine((r) => r.deviceKey === undefined);
export const hash = async (s: string) => toB64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const denied = () => new HttpError(403, "mnet_denied", "Mnet access is unavailable.");
const now = (d: Deps) => d.now();
/**
 * Adding devices needs the bridge, the service secret Mnet control uses to finish the join, and control's address
 * (presence and removal notices). The same rule makes /api/config answer mnetEnroll for the Devices page.
 */
export const mnetEnrollOn = (d: Deps) => !!(d.config.mnetDeviceBridge && d.config.mnet?.serviceSecret && d.config.mnet.controlUrl);
export const enrollOff = () => new HttpError(404, "not_found", "Adding devices with Multies is not available right now.");
const workspaceOff = () => new HttpError(403, "mnet_workspace_off", "Mnet is not turned on for this workspace.");

/**
 * Reads the operator overrides for the workspace scoped flag "mnetEnroll" (60 seconds per isolate, like every flag).
 * Unlike the request path's safe load, a failed read is not ignored here: joining is refused (503, try again) rather
 * than decided on an old or default value. Only joining reads the flag; devices that already joined never do.
 */
async function loadEnrollFlag(d: Deps) {
  try { await loadFlagOverrides({ db: d.db, config: d.config, now: () => new Date() }); } catch (err) {
    d.log?.warn("mnet.enroll_flag_unreadable", { error: String(err).slice(0, 200) });
    throw new HttpError(503, "mnet_unavailable", "Mnet cannot add devices right now. Try again in a moment.");
  }
}
/** Whether a workspace may add devices now: the server settings and the workspace's flag. */
export async function mnetEnrollFor(d: Deps, workspaceId: string): Promise<boolean> {
  if (!mnetEnrollOn(d)) return false;
  await loadEnrollFlag(d);
  return featureOn(d, "mnetEnroll", workspaceId);
}
/** Refuses joining, add codes and the Devices list for a workspace that is not turned on (403). */
export async function requireEnrollWorkspace(d: Deps, workspaceId: string) {
  if (!(await mnetEnrollFor(d, workspaceId))) throw workspaceOff();
}

// Correlated check in the same statement as a grant transition or device read.
// A prior SELECT alone would leave a revocation race between checking and use.
export function liveEligibility(
  d: Deps,
  userId: string | SQLWrapper,
  workspaceId: string | SQLWrapper,
  sessionId: string | SQLWrapper,
  membershipId?: string | SQLWrapper | null,
  /** Joining the network (capability enroll): workspace guests are refused. The list-only flow passes false. */
  enroll = false,
) {
  const exactMembership = membershipId === undefined ? sql`` : sql`AND m.id = ${membershipId}`;
  const notGuest = enroll ? sql`AND m.role <> 'guest'` : sql``;
  return sql`EXISTS (SELECT 1 FROM users u
    JOIN members m ON m.user_id = u.id AND m.organization_id = ${workspaceId}
    JOIN organizations o ON o.id = m.organization_id
    JOIN sessions s ON s.user_id = u.id AND s.id = ${sessionId}
    WHERE u.id = ${userId} AND COALESCE(u.banned, 0) = 0 AND u.email_verified = 1
      AND COALESCE(o.is_demo, 0) = 0 AND o.suspended_at IS NULL
      AND m.kind = 'human' AND m.disabled_at IS NULL AND s.impersonated_by IS NULL
      AND s.expires_at > ${now(d).getTime()}
      ${exactMembership} ${notGuest}
      AND (COALESCE(o.require_sso, 0) = 0 OR m.role = 'owner' OR s.login_method IN ('auth0', 'google')))`;
}

// The same account, workspace and membership predicates for records that outlive a browser session (enrollments,
// add codes). There is no session, so no session expiry, impersonation or sign in method; those were checked when
// the person approved or made the code. The exact membership row is required: a NULL id never matches. Only enrollment
// uses it, so workspace guests are always refused: a member made a guest loses their devices at the next check.
export function memberEligibility(userId: string | SQLWrapper, workspaceId: string | SQLWrapper, membershipId: string | SQLWrapper | null) {
  return sql`EXISTS (SELECT 1 FROM users u
    JOIN members m ON m.user_id = u.id AND m.organization_id = ${workspaceId}
    JOIN organizations o ON o.id = m.organization_id
    WHERE u.id = ${userId} AND ${liveMember()} AND m.id = ${membershipId})`;
}
/** What makes a person eligible, over the aliases u (users), m (members) and o (organizations). One rule, used everywhere. */
export function liveMember() {
  return sql`COALESCE(u.banned, 0) = 0 AND u.email_verified = 1
      AND COALESCE(o.is_demo, 0) = 0 AND o.suspended_at IS NULL
      AND m.kind = 'human' AND m.disabled_at IS NULL AND m.role <> 'guest'`;
}

// No resolveAuth/requireAuth: those may bootstrap a workspace. Resolve only an
// existing person's session, then explicitly check the requested membership.
export async function mnetPerson(d: Deps, headers: Headers) {
  const s = await authFor(d).api.getSession({ headers: authHeaders(headers, d.config.mode === "production"), query: { disableCookieCache: true } });
  if (!s) throw new HttpError(401, "mnet_sign_in", "Sign in to Multies to continue.");
  const row = await d.db.select().from(sessions).where(and(eq(sessions.id, s.session.id), gt(sessions.expiresAt, now(d)))).get();
  if (!row || row.impersonatedBy) throw denied();
  return row;
}
export async function eligible(d: Deps, userId: string, workspaceId: string, sessionId: string, enroll = false) {
  const row = await d.db.select({ user: users, org: organizations, member: members, session: sessions }).from(users)
    .innerJoin(members, and(eq(members.userId, users.id), eq(members.organizationId, workspaceId)))
    .innerJoin(organizations, eq(organizations.id, members.organizationId))
    .innerJoin(sessions, and(eq(sessions.userId, users.id), eq(sessions.id, sessionId)))
    .where(eq(users.id, userId)).get();
  if (!row || row.user.banned || !row.user.emailVerified || row.org.isDemo || row.org.suspendedAt || row.member.kind !== "human" || row.member.disabledAt || row.session.impersonatedBy || row.session.expiresAt <= now(d) || ssoBlocks(row.org.requireSso, row.member.role, row.session.loginMethod) || (enroll && row.member.role === "guest")) throw denied();
  return row;
}
export async function mnetLaunchInfo(d: Deps, headers: Headers, request: z.infer<typeof mnetLaunch>): Promise<MnetLaunchInfo> {
  if (request.capability === "enroll" && !mnetEnrollOn(d)) throw enrollOff();
  const s = await mnetPerson(d, headers);
  // To enroll, only workspaces with Mnet turned on are offered (the flag as one SQL condition, from the loaded overrides).
  const enroll = request.capability === "enroll";
  if (enroll) await loadEnrollFlag(d);
  const turnedOn = enroll ? flagOrgCond(organizations.id, featureWorkspaces(d, "mnetEnroll")) : undefined;
  // The session's current workspace first (the last one used), then by name.
  const rows = await d.db.select({ id: organizations.id, name: organizations.name }).from(organizations)
    .where(and(liveEligibility(d, s.userId, organizations.id, s.id, undefined, enroll), turnedOn))
    .orderBy(sql`CASE WHEN ${organizations.id} = ${s.activeOrganizationId ?? ""} THEN 0 ELSE 1 END`, organizations.name, organizations.id).limit(101);
  const user = await d.db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, s.userId)).get();
  const workspaces = rows.slice(0, 100);
  return {
    request, email: user!.email, name: user!.name, workspaces, truncated: rows.length > 100,
    capabilities: [request.capability], deviceName: request.deviceName ?? null,
    ...(enroll ? { suggestedWorkspaceId: await suggestedWorkspace(d, s.userId, request.deviceKey, workspaces) } : {}),
    inputAuthorized: false,
  };
}
/**
 * Which offered workspace an enroll launch preselects, so one quick Allow never joins the wrong company's network.
 * One offered: that one. Several: where this person last enrolled this same device key (any status, so Join again
 * after a removal goes back to the same place), only if it is still offered; otherwise none and the person picks.
 * The query is limited to this person's own enrollments, so it never reveals anyone else's.
 */
async function suggestedWorkspace(d: Deps, userId: string, deviceKey: string, offered: { id: string }[]): Promise<string | null> {
  if (offered.length === 1) return offered[0].id;
  if (!offered.length) return null;
  const last = await d.db.select({ workspaceId: mnetEnrollments.workspaceId }).from(mnetEnrollments)
    .where(and(eq(mnetEnrollments.userId, userId), eq(mnetEnrollments.deviceKey, deviceKey)))
    .orderBy(desc(mnetEnrollments.createdAt), desc(mnetEnrollments.id)).limit(1).get();
  return last && offered.some((w) => w.id === last.workspaceId) ? last.workspaceId : null;
}
export async function prepareMnet(d: Deps, headers: Headers, input: Omit<z.infer<typeof mnetRequest>, "capability"> & { capability?: "list" | "enroll" }): Promise<MnetPrepared> {
  const request = { ...input, capability: input.capability ?? "list" };
  if (request.capability === "enroll" && !mnetEnrollOn(d)) throw enrollOff();
  const s = await mnetPerson(d, headers);
  const { member } = await eligible(d, s.userId, request.workspaceId, s.id, request.capability === "enroll");
  if (request.capability === "enroll") await requireEnrollWorkspace(d, request.workspaceId);
  const id = randomToken();
  const at = now(d).getTime();
  // Prune this person's old handoffs only. Keep recent records for diagnostics;
  // immutable audit rows remain separate. Cap current handoffs atomically.
  await d.db.run(sql`DELETE FROM mnet_devices WHERE user_id = ${s.userId} AND COALESCE(credential_expires_at, expires_at) < ${at - 86_400_000}`);
  await d.db.run(sql`INSERT INTO mnet_devices
    (id, user_id, session_id, workspace_id, membership_id, device_key, challenge, state, platform, redirect_uri, status, expires_at, capability, device_name)
    SELECT ${id}, ${s.userId}, ${s.id}, ${request.workspaceId}, ${member.id}, ${request.deviceKey}, ${request.challenge}, ${request.state}, ${request.platform}, ${request.redirectUri}, 'pending', ${at + 120_000}, ${request.capability}, ${request.deviceName ?? null}
    WHERE (SELECT COUNT(*) FROM mnet_devices WHERE user_id = ${s.userId}
      AND membership_id IS NOT NULL
      AND status IN ('pending', 'approved', 'active') AND COALESCE(credential_expires_at, expires_at) > ${at}) < 20
      AND ${liveEligibility(d, s.userId, request.workspaceId, s.id, member.id, request.capability === "enroll")}`);
  const inserted = await d.db.select({ id: mnetDevices.id }).from(mnetDevices).where(eq(mnetDevices.id, id)).get();
  if (!inserted) throw new HttpError(429, "mnet_capacity", "Too many current Mnet sign in requests. Wait for an existing request to expire or revoke a device approval.");
  return { id, audience: "mnet", request, capabilities: [request.capability], deviceName: request.deviceName ?? null, inputAuthorized: false, expiresIn: 120 };
}
export async function decideMnet(d: Deps, headers: Headers, id: string, allow: boolean): Promise<MnetDecision> {
  const s = await mnetPerson(d, headers);
  const row = await d.db.select().from(mnetDevices).where(and(eq(mnetDevices.id, id), eq(mnetDevices.userId, s.userId))).get();
  if (!row) throw denied();
  await eligible(d, s.userId, row.workspaceId, s.id, row.capability === "enroll");
  // Allowing needs the workspace turned on; declining never does (it only sends the device back).
  if (allow && row.capability === "enroll") await requireEnrollWorkspace(d, row.workspaceId);
  const code = randomToken();
  const changed = await d.db.update(mnetDevices).set({ status: allow ? "approved" : "declined", codeHash: allow ? await hash(code) : null }).where(and(
    eq(mnetDevices.id, id), eq(mnetDevices.userId, s.userId), eq(mnetDevices.sessionId, s.id),
    eq(mnetDevices.status, "pending"), gt(mnetDevices.expiresAt, now(d)),
    liveEligibility(d, s.userId, row.workspaceId, s.id, row.membershipId, row.capability === "enroll"),
  )).returning({ id: mnetDevices.id }).get();
  if (!changed) throw denied();
  await audit(d.db, { orgId: row.workspaceId, actorUserId: s.userId, action: allow ? "mnet.approved" : "mnet.declined", targetType: "mnet_device", targetId: row.id, at: now(d) });
  const redirect = new URL(row.redirectUri);
  redirect.searchParams.set("state", row.state);
  redirect.searchParams.set("workspaceId", row.workspaceId);
  if (allow) redirect.searchParams.set("code", code);
  else redirect.searchParams.set("error", "access_denied");
  return allow ? { code, redirectTo: redirect.href, expiresIn: Math.max(0, Math.floor((row.expiresAt.getTime() - now(d).getTime()) / 1000)), state: row.state, audience: "mnet" } : { declined: true, redirectTo: redirect.href };
}
export async function exchangeMnet(d: Deps, proof: z.infer<typeof mnetProof>) {
  const codeHash = await hash(proof.code);
  const row = await d.db.select().from(mnetDevices).where(eq(mnetDevices.codeHash, codeHash)).get();
  // An enroll approval is consumed only by Mnet control (service/exchange), never as a device-list credential here.
  if (!row || row.status !== "approved" || row.capability !== "list" || row.workspaceId !== proof.workspaceId || row.deviceKey !== proof.deviceKey || row.platform !== proof.platform || row.redirectUri !== proof.redirectUri || row.state !== proof.state || row.challenge !== proof.challenge || row.challenge !== await hash(proof.verifier)) throw denied();
  await eligible(d, row.userId, row.workspaceId, row.sessionId);
  const credential = randomToken();
  const expires = new Date(now(d).getTime() + 600_000);
  const won = await d.db.update(mnetDevices).set({ status: "active", credentialHash: await hash(credential), credentialExpiresAt: expires, codeHash: null }).where(and(
    eq(mnetDevices.id, row.id), eq(mnetDevices.codeHash, codeHash), eq(mnetDevices.status, "approved"), eq(mnetDevices.capability, "list"),
    isNull(mnetDevices.credentialHash), gt(mnetDevices.expiresAt, now(d)),
    liveEligibility(d, row.userId, row.workspaceId, row.sessionId, row.membershipId),
  )).returning({ id: mnetDevices.id }).get();
  if (!won) throw denied();
  return { credential, tokenType: "Bearer", expiresIn: 600, audience: "mnet", deviceKey: row.deviceKey, workspaceId: row.workspaceId, capabilities: ["list"], inputAuthorized: false };
}
export async function mnetCredential(d: Deps, token: string) {
  if (!digest.safeParse(token).success) throw denied();
  const row = await d.db.select({ ...getTableColumns(mnetDevices), sessionExpiresAt: sessions.expiresAt }).from(mnetDevices)
    .innerJoin(sessions, eq(sessions.id, mnetDevices.sessionId)).where(and(
      eq(mnetDevices.credentialHash, await hash(token)), eq(mnetDevices.status, "active"), gt(mnetDevices.credentialExpiresAt, now(d)),
      liveEligibility(d, mnetDevices.userId, mnetDevices.workspaceId, mnetDevices.sessionId, mnetDevices.membershipId),
    )).get();
  if (!row) throw denied();
  return row;
}
export async function checkMnet(d: Deps, token: string, request: z.infer<typeof mnetCheck>) {
  const checkedAt = now(d);
  const owner = await mnetCredential(d, token);
  if (owner.workspaceId !== request.workspaceId) throw denied();
  return { userId: owner.userId, workspaceId: owner.workspaceId, deviceKey: request.deviceKey ?? "", audience: "mnet", accountState: "active", workspaceState: "active", membershipState: "active", verifiedEmail: true, demo: false, guest: false, ssoBlocked: false, allowed: [request.capability], checkedAt, expiresAt: new Date(Math.min(checkedAt.getTime() + 30_000, owner.credentialExpiresAt!.getTime(), owner.sessionExpiresAt.getTime())) };
}
export async function listMnet(d: Deps, token: string) {
  const owner = await mnetCredential(d, token);
  const rows = await d.db.select({ id: mnetDevices.id, deviceKey: mnetDevices.deviceKey, platform: mnetDevices.platform }).from(mnetDevices).where(and(
    eq(mnetDevices.userId, owner.userId), eq(mnetDevices.workspaceId, owner.workspaceId),
    eq(mnetDevices.status, "active"), gt(mnetDevices.credentialExpiresAt, now(d)),
    liveEligibility(d, mnetDevices.userId, mnetDevices.workspaceId, mnetDevices.sessionId, mnetDevices.membershipId),
    sql`EXISTS (SELECT 1 FROM mnet_devices auth WHERE auth.id = ${owner.id}
      AND auth.status = 'active' AND auth.credential_hash = ${owner.credentialHash}
      AND auth.credential_expires_at > ${now(d).getTime()}
      AND ${liveEligibility(d, sql`auth.user_id`, sql`auth.workspace_id`, sql`auth.session_id`, sql`auth.membership_id`)})`,
  )).limit(101);
  // A current credential always includes its own approval in this query.
  if (!rows.length) throw denied();
  return { workspaceId: owner.workspaceId, devices: rows.slice(0, 100), truncated: rows.length > 100, ownDevicesOnly: true, inputAuthorized: false };
}
export async function ownMnetDevices(d: Deps, headers: Headers) {
  const s = await mnetPerson(d, headers);
  const rows = await d.db.select({ id: mnetDevices.id, deviceKey: mnetDevices.deviceKey, platform: mnetDevices.platform, expiresAt: mnetDevices.credentialExpiresAt, workspace: organizations.name }).from(mnetDevices)
    .innerJoin(organizations, eq(organizations.id, mnetDevices.workspaceId))
    .where(and(
      eq(mnetDevices.userId, s.userId), eq(mnetDevices.status, "active"), gt(mnetDevices.credentialExpiresAt, now(d)),
      liveEligibility(d, mnetDevices.userId, mnetDevices.workspaceId, mnetDevices.sessionId, mnetDevices.membershipId),
      liveEligibility(d, s.userId, mnetDevices.workspaceId, s.id),
    )).limit(101);
  return { devices: rows.slice(0, 100), truncated: rows.length > 100 };
}
export async function revokeMnet(d: Deps, headers: Headers, id: string) {
  const s = await mnetPerson(d, headers);
  const row = await d.db.select().from(mnetDevices).where(and(eq(mnetDevices.id, id), eq(mnetDevices.userId, s.userId))).get();
  if (!row) throw denied();
  // The owner can revoke an old grant even after losing workspace access.
  await d.db.update(mnetDevices).set({ status: "revoked", credentialHash: null, codeHash: null }).where(and(eq(mnetDevices.id, id), eq(mnetDevices.userId, s.userId)));
  await audit(d.db, { orgId: row.workspaceId, actorUserId: s.userId, action: "mnet.revoked", targetType: "mnet_device", targetId: row.id, at: now(d) });
  return { revoked: true };
}
