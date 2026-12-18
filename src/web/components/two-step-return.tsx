/**
 * Back on Account and security from the sign-in provider's authenticator setup (?stepup=mfa, or ?error=stepup when it
 * failed). That setup often doesn't tell Multies it finished, so this says plainly what happened:
 * - still blocked: one line that it didn't finish, with a passkey as the way forward (or the authenticator again where
 *   this browser can't make passkeys, or the "sign in again first" step when the session is too old);
 * - no longer blocked: that it worked, with a link back to the page they wanted before they left (kept for this tab).
 * Shown only to someone blocked, or who left from the two-step wall. Nothing here redirects by itself.
 */
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { Button } from "@/web/components/ui/button";
import { IconKey, IconShieldCheck, IconSmartphone } from "@/web/components/ui/icon";
import { useConfig, useMe } from "@/web/lib/queries";
import { passkeysSupported } from "@/web/lib/passkeys-des1";
import { forgetTwoStepReturn, rememberTwoStepReturn, twoStepReturn, usePasskeyWayOut } from "@/web/lib/two-step";
import { FreshSignInStep } from "@/web/components/fresh-sign-in";
import { useSessionIsOld } from "@/web/lib/fresh-sign-in";
import { ApiError } from "@/web/lib/api";
import { useResetOnRestore } from "@/web/lib/page-show";
import { tr } from "@/web/i18n";

const ACTION = "inline-flex min-h-11 items-center font-medium underline underline-offset-2 hover:opacity-80 disabled:opacity-40 sm:min-h-0";

export function TwoStepReturn() {
  const loc = useLocation();
  const me = useMe();
  const config = useConfig();
  const way = usePasskeyWayOut();
  const params = new URLSearchParams(loc.search);
  const back = params.get("stepup") === "mfa" || params.get("error") === "stepup";
  const [started] = useState(() => twoStepReturn());
  // Someone else signing in at the provider (a page was remembered for another person) gets neutral words and no link
  // to the first person's page. Otherwise it says plainly whether two-step finished, with "Continue where you were"
  // only when the wall remembered where that was (not when the check started here, from "Verify two-step now").
  const otherPerson = !!started && started.userId !== me.data?.user.id;
  const wanted = started && !otherPerson ? started.path : null;
  // Remembered once: it stays, saying it worked, after the passkey lifts the wall on this page.
  const [show] = useState(() => back && (!!me.data?.mfa?.blocked || !!started));
  const blocked = !!me.data?.mfa?.blocked;
  const sessionOld = useSessionIsOld(show && blocked);
  const [authBusy, setAuthBusy] = useState(false);
  const [authNeedsSignIn, setAuthNeedsSignIn] = useState(false);
  const [authFailed, setAuthFailed] = useState(false);
  useResetOnRestore(() => { setAuthBusy(false); way.resetBusy(); });
  useEffect(() => { if (show && (!blocked || otherPerson)) forgetTwoStepReturn(); }, [show, blocked, otherPerson]);
  if (!show || !me.data) return null;

  const passkeyWay = !!config.data?.passkeyDes1 && passkeysSupported();
  const authenticatorWay = !!me.data.mfa?.auth0Managed && !me.data.mfa?.passkeyOnly;
  const retryAuthenticator = async () => {
    setAuthBusy(true);
    setAuthFailed(false);
    try {
      if (wanted) rememberTwoStepReturn(wanted, me.data!.user.id);
      else forgetTwoStepReturn();
      await (await import("@/web/lib/auth0-mfa")).startAuth0MfaEnrollOrStepUp();
    } catch (e) {
      if (e instanceof ApiError && e.code === "reauth_required") setAuthNeedsSignIn(true);
      else setAuthFailed(true);
      setAuthBusy(false);
    }
  };

  if (!blocked && otherPerson) {
    return (
      <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-fill/50 p-4 text-sm" data-testid="two-step-return">
        <IconShieldCheck className="h-5 w-5 shrink-0 text-muted" aria-hidden />
        <p className="min-w-[12rem] flex-1 [overflow-wrap:anywhere]">{tr("twostep.return_signed_in_as", { email: me.data.user.email })}</p>
      </div>
    );
  }

  if (!blocked) {
    return (
      <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-ok/25 bg-ok-soft p-4 text-sm" data-testid="two-step-return">
        <IconShieldCheck className="h-5 w-5 shrink-0 text-ok" aria-hidden />
        <p className="min-w-[12rem] flex-1 font-medium">{tr("twostep.return_done")}</p>
        {wanted && (
          <Link to={wanted} className="inline-flex min-h-11 items-center font-medium text-fg underline underline-offset-2 hover:opacity-80 sm:min-h-0" onClick={forgetTwoStepReturn}>
            {tr("twostep.return_continue")}
          </Link>
        )}
      </div>
    );
  }

  const needsSignIn = sessionOld === true || way.needsSignIn || authNeedsSignIn;
  return (
    <div role="status" className="space-y-3 rounded-xl border border-warn/25 bg-warn-soft p-4 text-sm" data-testid="two-step-return">
      <p className="font-medium">{otherPerson ? tr("twostep.intro") : tr("twostep.return_unfinished")}</p>
      {needsSignIn ? (
        <FreshSignInStep returnTo={wanted ?? "/app/settings/account#passkeys"} testId="two-step-return-sign-in" className="bg-surface" />
      ) : passkeyWay ? (
        <Button loading={way.busy} onClick={() => void way.add()}><IconKey className="h-4 w-4" aria-hidden />{tr("twostep.use_passkey")}</Button>
      ) : authenticatorWay ? (
        <Button variant="secondary" loading={authBusy} onClick={() => void retryAuthenticator()}><IconSmartphone className="h-4 w-4" aria-hidden />{tr("twostep.return_try_authenticator")}</Button>
      ) : (
        <p className="text-muted">{tr("twostep.passkey_only_unsupported")}</p>
      )}
      {(way.problem || authFailed) && (
        <div role="alert" className="text-[13px] text-bad">
          <p>{way.problem?.message ?? tr("twostep.authenticator_failed")}</p>
          {way.problem?.kind === "recheck" && <button type="button" className={ACTION} disabled={way.busy} onClick={() => void way.recheck()}>{tr("twostep.check_again")}</button>}
        </div>
      )}
    </div>
  );
}
