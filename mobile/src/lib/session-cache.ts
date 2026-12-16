/**
 * Pure session-transition cache policy for React Query in RootLayout.
 * Kept separate from _layout.tsx so tests can import it without triggering native boot side effects.
 */
import type { Mode, Status } from "./session";

export type SessionCacheSnapshot = {
  status: Status;
  mode: Mode;
  orgId: string | null;
};

/**
 * Decide whether a session transition should clear or reset React Query cache.
 * Never clear during initial hydration (loading -> signedIn) or sign-in (signedOut -> signedIn),
 * because React runs child query effects before parent effects and client.clear() destroys
 * queries just mounted on that commit.
 */
export function shouldClearQueryCache(prev: SessionCacheSnapshot, next: SessionCacheSnapshot): "clear" | "reset" | "none" {
  if (next.status === "signedOut") return prev.status !== "signedOut" ? "clear" : "none";
  if (prev.status === "signedIn" && next.status === "signedIn") {
    if (prev.mode !== next.mode) return "reset";
    if (prev.orgId && next.orgId && prev.orgId !== next.orgId) return "reset";
  }
  return "none";
}
