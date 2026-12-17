import { eq } from "drizzle-orm";
import type { Deps } from "../context";
import { passkeysDes1 } from "../db/schema-des1";
import { isPrivilegedRole } from "@/shared/roles";

/** Grace window given to workspace owners and admins to enable 2FA or add a passkey. */
export const ADMIN_MFA_GRACE_DAYS = 7;

/** Start of the 7-day grace period for pre-existing owners and admins. */
export const DEFAULT_ADMIN_MFA_ROLLOUT_AT = new Date("2026-11-30T00:00:00.000Z");

export interface AdminMfaState {
  enforced: boolean;
  satisfied: boolean;
  blocked: boolean;
  graceEndsAt: string | null;
  daysLeft: number | null;
}

/** Computes whether an owner, admin, or workspace member satisfies MFA, is within grace, or is blocked (MPLAT-23 + MPLAT-11). */
export function adminMfaState(input: {
  role: string;
  isDemo: boolean;
  impersonating: boolean;
  twoFactorEnabled: boolean;
  hasPasskey: boolean;
  memberCreatedAt: Date;
  now: Date;
  required: boolean;
  rolloutAt: Date;
  workspaceMfaScope?: "off" | "admins" | "all";
  workspaceMfaGraceDays?: number;
  workspaceMfaEnforcedAt?: Date | null;
  requirePasskey?: boolean;
}): AdminMfaState {
  const globalEnforced = input.required && isPrivilegedRole(input.role);
  const wsScope = input.workspaceMfaScope ?? "off";
  const wsEnforced = wsScope === "all" || (wsScope === "admins" && isPrivilegedRole(input.role));
  const enforced = (globalEnforced || wsEnforced) && !input.isDemo && !input.impersonating;
  if (!enforced) return { enforced: false, satisfied: true, blocked: false, graceEndsAt: null, daysLeft: null };
  const satisfied = input.requirePasskey ? input.hasPasskey : (input.twoFactorEnabled || input.hasPasskey);
  if (satisfied) return { enforced: true, satisfied: true, blocked: false, graceEndsAt: null, daysLeft: null };

  const candidates: number[] = [];
  if (globalEnforced) {
    const start = Math.max(input.memberCreatedAt.getTime(), input.rolloutAt.getTime());
    candidates.push(start + ADMIN_MFA_GRACE_DAYS * 86_400_000);
  }
  if (wsEnforced) {
    const wsDays = Math.max(0, input.workspaceMfaGraceDays ?? ADMIN_MFA_GRACE_DAYS);
    const enforcedAtMs = input.workspaceMfaEnforcedAt ? input.workspaceMfaEnforcedAt.getTime() : input.rolloutAt.getTime();
    const start = Math.max(input.memberCreatedAt.getTime(), enforcedAtMs);
    candidates.push(start + wsDays * 86_400_000);
  }
  const graceEndMs = Math.min(...candidates);
  const blocked = input.now.getTime() > graceEndMs;
  const daysLeft = blocked ? 0 : Math.max(1, Math.ceil((graceEndMs - input.now.getTime()) / 86_400_000));
  return { enforced: true, satisfied: false, blocked, graceEndsAt: new Date(graceEndMs).toISOString(), daysLeft };
}

/** True when the user has registered at least one WebAuthn passkey. Safe if table is absent. */
export async function userHasPasskey(deps: Pick<Deps, "db">, userId: string): Promise<boolean> {
  try {
    const row = await deps.db.select({ id: passkeysDes1.id }).from(passkeysDes1).where(eq(passkeysDes1.userId, userId)).limit(1).get();
    return !!row;
  } catch {
    return false;
  }
}

/**
 * API routes an MFA-blocked owner or admin may still reach to enroll 2FA, add a passkey, or sign out. Signing out also
 * removes this device's own push registration (the route deletes only the caller's), so exactly those two DELETEs are
 * allowed; nothing else under /api/push.
 */
export function isMfaEnrollmentPath(method: string, path: string): boolean {
  if (method.toUpperCase() === "DELETE" && (path === "/api/push/web" || /^\/api\/push\/devices\/[^/]+$/.test(path))) return true;
  return path.startsWith("/api/account")
    || path.startsWith("/api/passkeys")
    || path.startsWith("/api/auth")
    || path.startsWith("/api/two-factor");
}
