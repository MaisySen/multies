/**
 * MPLAT-23: any request answered 403 mfa_required (lib/api.ts announces it) while the account copy on screen doesn't
 * say blocked (the rule was turned on since /me was read, in this or another tab) reads /me again, so the two-step
 * wall shows on the next request instead of every page failing quietly. At most once every 30 seconds, so a page
 * full of failing reads asks once.
 */
import type { QueryClient } from "@tanstack/react-query";
import { MFA_REQUIRED_EVENT } from "@/web/lib/api";
import { qk } from "@/web/lib/queries";
import type { Me } from "@/web/lib/types";

export const MFA_RECHECK_MS = 30_000;

export function watchMfaRequired(qc: QueryClient, now: () => number = Date.now): () => void {
  let last = -Infinity;
  const check = () => {
    const me = qc.getQueryData<Me>(qk.me);
    if (!me || me.mfa?.blocked) return;
    if (now() - last < MFA_RECHECK_MS) return;
    last = now();
    void qc.refetchQueries({ queryKey: qk.me, exact: true });
  };
  window.addEventListener(MFA_REQUIRED_EVENT, check);
  return () => window.removeEventListener(MFA_REQUIRED_EVENT, check);
}
