/**
 * Round 32: who may open the live chat socket. A signed in person (cookie session, not an API
 * key) on a page of this same site. Which channels they hear is decided per event by its
 * audience (see hub.ts), so private channels and DMs only ever reach their members.
 */
import { eq } from "drizzle-orm";
import type { Deps } from "../context";
import { forgetCachedAuth } from "../auth/guards";
import { sessions } from "../db/schema";
import { HttpError } from "../lib/errors";
import { resolveAuthFor } from "../middleware";
import { getOrgSecurityPolicySafe } from "../services/workspace-security";

/** OPS1 security (L2): sessionId and, for an operator's impersonation session, when it expires (epoch ms). */
export type ChatLiveAccess = { ok: true; userId: string; orgId: string; sessionId: string; until?: number } | { ok: false; status: number; message: string };

export async function chatLiveAccess(deps: Deps, request: Request): Promise<ChatLiveAccess> {
  if (request.method !== "GET" || (request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
    return { ok: false, status: 426, message: "Expected a WebSocket upgrade." };
  }
  // Browsers always send Origin on a WebSocket handshake. A page on another site must not
  // ride the person's cookie into their workspace's chat.
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  if (!origin || !sameHost(origin, request.headers.get("host") ?? url.host)) {
    return { ok: false, status: 403, message: "Cross site connections are not allowed." };
  }
  if (!request.headers.get("cookie")) return { ok: false, status: 401, message: "Sign in first." };
  const headers = new Headers();
  for (const name of ["cookie", "user-agent", "cf-connecting-ip", "x-forwarded-for", "x-real-ip"]) {
    const v = request.headers.get(name);
    if (v) headers.set(name, v);
  }
  // OPS1 impersonation: through the shared check. The socket only ever receives (the hub answers pings and nothing else),
  // so view and act sessions both may listen; typing and presence are HTTP writes that requireAuth refuses in view mode.
  let auth: Awaited<ReturnType<typeof resolveAuthFor>>;
  try {
    auth = await resolveAuthFor(deps, headers, { method: "GET", path: "/api/chat/live" });
  } catch (err) {
    if (err instanceof HttpError) return { ok: false, status: err.status, message: err.message.replace(/[\r\n]+/g, " ") };
    throw err;
  }
  if (!auth?.userId || !auth.orgId || !auth.sessionId) return { ok: false, status: 401, message: "Sign in first." };
  if (auth.ssoBlocked) {
    return { ok: false, status: 403, message: "This workspace requires single sign on. Sign out, then sign in with your company's SSO." };
  }
  const wsPolicy = auth.impersonatedBy ? null : await getOrgSecurityPolicySafe(deps.db, auth.orgId);
  if (auth.mfaBlocked) {
    // The same words as requireAuth (auth/guards.ts): a workspace that requires everyone is not only about admins.
    return { ok: false, status: 403, message: wsPolicy?.mfaScope === "all"
      ? "This workspace requires two-step verification or a passkey. Open Settings, Account and security to finish setup."
      : "Workspace owners and admins must enable two-step verification or add a passkey. Open Settings, Account and security to finish setup." };
  }
  if (wsPolicy && wsPolicy.sessionMaxHours < 720 && auth.sessionCreatedAt) {
    const maxMs = wsPolicy.sessionMaxHours * 3_600_000;
    if (deps.now().getTime() - auth.sessionCreatedAt.getTime() > maxMs) {
      forgetCachedAuth(headers);
      await deps.db.delete(sessions).where(eq(sessions.id, auth.sessionId)).catch(() => undefined);
      return { ok: false, status: 401, message: "Your session reached this workspace's maximum session duration. Please sign in again." };
    }
  }
  return { ok: true, userId: auth.userId, orgId: auth.orgId, sessionId: auth.sessionId, ...(auth.impersonation ? { until: auth.impersonation.expiresAt.getTime() } : {}) };
}

export function sameHost(origin: string, host: string) {
  try { return new URL(origin).host === host; } catch { return false; }
}
