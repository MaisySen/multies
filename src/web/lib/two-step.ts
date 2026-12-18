/**
 * The way past the two-step wall with a Multies passkey, shared by the wall (components/two-step-gate.tsx) and the
 * note on Account and security after the provider's authenticator setup (components/two-step-return.tsx).
 *
 * Adds a passkey, then reads /me again. Before any error is shown /me is read again too, so someone the server no
 * longer blocks (two-step finished in another tab, say) simply continues. A closed passkey prompt stays quiet.
 * Also remembers which page the person wanted while they visit the provider, so they can be led back to it.
 */
import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/web/lib/api";
import { addPasskey, passkeyMessage, wasCancelled } from "@/web/lib/passkeys-des1";
import { qk } from "@/web/lib/queries";
import type { Me } from "@/web/lib/types";
import { tr } from "@/web/i18n";
import "@/web/i18n/w3/en-twostep"; // the wall's words load with it, not with the app

/**
 * "again": a plain message, with Try again when trying again can help. "recheck": the passkey is added and only /me
 * needs reading again (Check again never asks for another passkey). A too old session is not a problem: it sets
 * needsSignIn, and the caller shows the calm "sign in again first" step (lib/fresh-sign-in.ts).
 */
export type TwoStepProblem = { message: string; kind: "again" | "recheck"; retry?: "passkey" | "authenticator" };

export { forgetTwoStepReturn, rememberTwoStepReturn, twoStepReturn } from "@/web/lib/two-step-return";

/**
 * Reads /me again: true while it still says blocked, "unknown" when Multies couldn't be reached to ask. The shell
 * shows the page by itself once it doesn't say blocked (and keeps asking by itself while unreachable).
 */
export function useStillBlocked() {
  const qc = useQueryClient();
  return useCallback(async (): Promise<boolean | "unknown"> => {
    await qc.refetchQueries({ queryKey: qk.me, exact: true });
    const st = qc.getQueryState<Me>(qk.me);
    if (!st || st.errorUpdatedAt > st.dataUpdatedAt) return "unknown";
    return !!st.data?.mfa?.blocked;
  }, [qc]);
}

/** Add a passkey as the way past the wall. `done` tells the caller the passkey went on and /me no longer blocks. */
export function usePasskeyWayOut() {
  const stillBlocked = useStillBlocked();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<TwoStepProblem | null>(null);
  const [done, setDone] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);

  const recheckAfterAdd = async () => {
    const after = await stillBlocked();
    if (after === "unknown") setProblem({ kind: "recheck", message: tr("twostep.check_failed") });
    else if (after) setProblem({ kind: "recheck", message: tr("twostep.added_still_blocked") });
    else setDone(true);
  };

  /** Resolves "cancelled" when the person closed the prompt, else "finished" (done, or a problem to show). */
  const add = async (): Promise<"cancelled" | "finished"> => {
    setBusy(true);
    setProblem(null);
    try {
      try {
        await addPasskey();
      } catch (err) {
        // This device's passkey is already on the account: nothing to add, so look again instead of failing.
        if ((err as { code?: string } | null)?.code !== "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") throw err;
      }
      await recheckAfterAdd();
      return "finished";
    } catch (err) {
      if (wasCancelled(err)) return "cancelled";
      // Before saying anything went wrong: if the server no longer blocks this person, they simply continue.
      if ((await stillBlocked()) === false) { setDone(true); return "finished"; }
      if (err instanceof ApiError && err.code === "reauth_required") setNeedsSignIn(true);
      else if (err instanceof ApiError && err.code === "two_factor_required") setProblem({ kind: "again", message: err.message }); // the server says what to do; trying again can't help
      else setProblem({ kind: "again", retry: "passkey", message: passkeyMessage(err, tr("twostep.passkey_failed")) });
      return "finished";
    } finally {
      setBusy(false);
    }
  };

  const recheck = async () => {
    setBusy(true);
    setProblem(null);
    try { await recheckAfterAdd(); } finally { setBusy(false); }
  };

  return { busy, problem, setProblem, done, needsSignIn, setNeedsSignIn, add, recheck, resetBusy: () => setBusy(false) };
}
