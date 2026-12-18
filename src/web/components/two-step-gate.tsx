/**
 * The two-step wall (MPLAT-23; login fix part 1). It stands in for the app while /me says this person must add a
 * second way to confirm it's them. The main way out is a Multies passkey (Face ID, a fingerprint or the device PIN),
 * which the server counts at once: /me is read again and the page the person opened shows by itself, with no reload
 * and no redirect. Where people sign in through the identity provider, its authenticator app stays as another way,
 * except in a workspace that accepts only a passkey (me.mfa.passkeyOnly).
 * Nothing here leaves the page on its own: every way out is a button the person presses. A closed passkey prompt
 * stays quiet, /me is read again before any error is shown and whenever the tab comes back, and every error says what
 * to do next. Focus starts on the heading and returns to the button after a closed prompt.
 */
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Button, buttonClass } from "@/web/components/ui/button";
import { IconKey, IconShieldCheck, IconSmartphone } from "@/web/components/ui/icon";
import { Skeleton } from "@/web/components/ui/misc";
import { passkeysSupported } from "@/web/lib/passkeys-des1";
import { qk } from "@/web/lib/queries";
import { rememberTwoStepReturn, usePasskeyWayOut, useStillBlocked } from "@/web/lib/two-step";
import { signedInThroughProvider, signInAgain, useSessionIsOld } from "@/web/lib/fresh-sign-in";
import { ApiError } from "@/web/lib/api";
import type { Me } from "@/web/lib/types";
import { tr } from "@/web/i18n";

/** Full width; the words wrap on a narrow phone instead of running into the edges. */
const WIDE = "!h-auto min-h-11 w-full !whitespace-normal py-2.5 text-center leading-snug text-balance";
const LINK = "inline-flex min-h-11 items-center rounded-md px-1 font-medium text-fg/85 underline-offset-4 hover:text-fg hover:underline disabled:opacity-40";
const ALERT_ACTION = "mt-1.5 inline-flex min-h-11 items-center font-medium underline underline-offset-2 hover:opacity-80 disabled:opacity-40 sm:min-h-0";

type Busy = "authenticator" | "signout" | "signin" | null;

export interface TwoStepGateProps {
  me: Me;
  /** PASSKEY_DES1 from /api/config; undefined while the config is still loading. */
  passkeysOn: boolean | undefined;
  /** Signs out on this device only and goes to `target` (the shell's local sign out). */
  onSignOut: (target: string) => Promise<void>;
}

export function TwoStepGate({ me, passkeysOn, onSignOut }: TwoStepGateProps) {
  const qc = useQueryClient();
  const loc = useLocation();
  const way = usePasskeyWayOut();
  const stillBlocked = useStillBlocked();
  const [busy, setBusy] = useState<Busy>(null);
  const [ownProblem, setOwnProblem] = useState<{ message: string; retry?: "authenticator" } | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const configReady = passkeysOn !== undefined;
  const passkeyOnly = !!me.mfa?.passkeyOnly;
  const passkeyWay = !!passkeysOn && passkeysSupported();
  const authenticatorWay = !!me.mfa?.auth0Managed && !passkeyOnly;
  const stuck = configReady && passkeyOnly && !passkeyWay; // only a passkey will do, and this browser can't make one
  // Adding any way in needs a sign in from the last 15 minutes. Known before any press when this session is already
  // older (GET /api/account/sessions), else learnt from the server's reauth_required: a calm step, not an error.
  const sessionOld = useSessionIsOld(configReady && !stuck);
  const [authNeedsSignIn, setAuthNeedsSignIn] = useState(false);
  const freshStep = configReady && !stuck && (sessionOld === true || way.needsSignIn || authNeedsSignIn);
  const name = me.organization?.name?.trim();
  const here = loc.pathname + loc.search + loc.hash;
  const anyBusy = way.busy || busy !== null;
  const problem = ownProblem ? { kind: "again" as const, ...ownProblem } : freshStep ? null : way.problem;
  const resetWay = useRef(way.resetBusy);
  resetWay.current = way.resetBusy;

  // Screen readers start on the heading. When the tab comes back (two-step finished elsewhere, say), /me is read
  // again. A page restored from the back-forward cache never keeps a button spinning.
  useEffect(() => { headingRef.current?.focus(); }, []);
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void qc.refetchQueries({ queryKey: qk.me, exact: true }); };
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) { setBusy(null); resetWay.current(); } };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onShow);
    return () => { document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("pageshow", onShow); };
  }, [qc]);

  // Still here after a passkey try (a closed prompt, or a problem to read): focus goes back to the main button, not to
  // the page's top. Done once the button is enabled again (after React commits busy=false): a focus() on the still
  // disabled button is ignored, which a frame scheduled from the try's own continuation could hit on a busy page.
  const refocusAfterTry = useRef(false);
  useEffect(() => {
    if (way.busy || !refocusAfterTry.current) return;
    refocusAfterTry.current = false;
    primaryRef.current?.focus();
  }, [way.busy]);

  const addWithPasskey = async () => {
    if (anyBusy) return;
    setOwnProblem(null);
    refocusAfterTry.current = true;
    await way.add();
  };

  const openAuthenticator = async () => {
    if (anyBusy) return;
    setBusy("authenticator");
    setOwnProblem(null);
    way.setProblem(null);
    try {
      // The person asked for it: the provider's setup opens in this tab (an enrolment ticket, else a step up sign in)
      // and comes back to Account and security, which can lead back here.
      rememberTwoStepReturn(here, me.user.id);
      const { startAuth0MfaEnrollOrStepUp } = await import("@/web/lib/auth0-mfa");
      await startAuth0MfaEnrollOrStepUp();
    } catch (e) {
      // Before showing anything: if the server no longer blocks this person, they simply continue.
      if ((await stillBlocked()) === false) { setBusy(null); return; }
      if (e instanceof ApiError && e.code === "reauth_required") setAuthNeedsSignIn(true);
      else setOwnProblem({ message: tr("twostep.authenticator_failed"), retry: "authenticator" });
      setBusy(null);
    }
  };

  /** Ends this session and signs in again; the new session comes straight back to this page, the wall ready to use. */
  const freshSignIn = async () => {
    if (anyBusy) return;
    setBusy("signin");
    setOwnProblem(null);
    try { await signInAgain(here, signedInThroughProvider(me)); }
    catch { setOwnProblem({ message: tr("twostep.sign_in_failed") }); setBusy(null); }
  };

  const signOut = async (target: string) => {
    if (busy === "signout") return;
    setBusy("signout");
    try { await onSignOut(target); } finally { setBusy(null); }
  };

  const accountLink = (primary: boolean) => (
    <Link to="/app/settings/account" className={primary ? buttonClass("primary", "lg", WIDE) : LINK}>
      {tr("shell.account_and_security")}
    </Link>
  );

  const lead = !configReady ? null
    : stuck ? tr("twostep.passkey_only_unsupported")
    : freshStep ? tr("twostep.sign_in_again_lead")
    : passkeyWay ? (passkeyOnly ? tr("twostep.passkey_only_lead") : tr("twostep.passkey_lead"))
    : authenticatorWay ? tr("twostep.authenticator_lead") : tr("twostep.account_lead");

  return (
    <div className="grid min-h-dvh grid-cols-1 place-items-center bg-canvas p-5" data-testid="mfa-required-screen">
      <div className="w-full max-w-[420px] rounded-2xl border border-line bg-surface/90 p-7 shadow-pop backdrop-blur max-sm:p-5">
        <span className="grid h-12 w-12 place-items-center rounded-2xl bg-brand-soft text-brand-hover" aria-hidden>
          <IconShieldCheck className="h-6 w-6" />
        </span>
        <h1 ref={headingRef} tabIndex={-1} className="mt-4 text-[22px] font-semibold leading-tight tracking-[-0.02em] outline-none">{tr("shell.twostep_title")}</h1>
        <p className="mt-1.5 text-sm text-muted">
          {name ? tr("twostep.intro_named", { name }) : tr("twostep.intro")}
          {lead && <> {lead}</>}
        </p>

        {!configReady ? (
          <div className="mt-6 space-y-2.5" role="status" aria-busy="true" aria-label={tr("twostep.loading")}>
            <Skeleton className="h-11 w-full rounded-lg" />
          </div>
        ) : (
          <div className="mt-6 space-y-2.5">
            {freshStep ? (
              <Button ref={primaryRef} size="lg" className={WIDE} loading={busy === "signin"} disabled={anyBusy && busy !== "signin"} onClick={() => void freshSignIn()} data-testid="two-step-sign-in-again">
                {tr("twostep.sign_in_again")}
              </Button>
            ) : passkeyWay ? (
              <Button ref={primaryRef} size="lg" className={WIDE} loading={way.busy} disabled={busy !== null} onClick={() => void addWithPasskey()} data-testid="two-step-passkey">
                <IconKey className="h-[18px] w-[18px]" aria-hidden />{tr("twostep.use_passkey")}
              </Button>
            ) : authenticatorWay ? (
              <Button ref={primaryRef} size="lg" className={WIDE} loading={busy === "authenticator"} disabled={anyBusy && busy !== "authenticator"} onClick={() => void openAuthenticator()} data-testid="two-step-authenticator">
                <IconSmartphone className="h-[18px] w-[18px]" aria-hidden />{tr("twostep.set_up_authenticator")}
              </Button>
            ) : stuck ? (
              <Button size="lg" variant="outline" className={WIDE} loading={busy === "signout"} disabled={anyBusy && busy !== "signout"} onClick={() => void signOut("/login")}>
                {tr("common.sign_out")}
              </Button>
            ) : accountLink(true)}
            {!freshStep && passkeyWay && authenticatorWay && (
              <Button variant="outline" size="lg" className={WIDE} loading={busy === "authenticator"} disabled={anyBusy && busy !== "authenticator"} onClick={() => void openAuthenticator()} data-testid="two-step-authenticator">
                <IconSmartphone className="h-[18px] w-[18px] text-muted" aria-hidden />{tr("twostep.use_authenticator")}
              </Button>
            )}
          </div>
        )}

        {problem && (
          <div role="alert" className="mt-4 rounded-lg border border-bad/25 bg-bad-soft px-3.5 py-2.5 text-[13px] text-bad" data-testid="two-step-problem">
            <p>{problem.message}</p>
            {problem.kind === "recheck" ? (
              <button type="button" className={ALERT_ACTION} disabled={anyBusy} onClick={() => void way.recheck()}>{tr("twostep.check_again")}</button>
            ) : problem.retry ? (
              <button type="button" className={ALERT_ACTION} disabled={anyBusy}
                onClick={() => void (problem.retry === "authenticator" ? openAuthenticator() : addWithPasskey())}>{tr("common.try_again")}</button>
            ) : null}
          </div>
        )}

        {!stuck && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 border-t border-line pt-4 text-sm">
            {(passkeyWay || authenticatorWay || !configReady) && accountLink(false)}
            <button type="button" className={LINK} disabled={busy === "signout"} aria-busy={busy === "signout" || undefined} onClick={() => void signOut("/login")} data-testid="two-step-sign-out">
              {tr("common.sign_out")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
