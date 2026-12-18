/**
 * The sign-in provider wants its own two-step check before a change (removing a passkey or a two-step method answers
 * step_up_required). Offered as a button: pressing it opens the provider's check in this tab, which comes back to
 * Account and security. Nothing leaves the page on its own. Shared by Passkeys and Two-factor authentication.
 */
import { useState } from "react";
import { Button } from "@/web/components/ui/button";
import { IconShieldCheck } from "@/web/components/ui/icon";
import { useResetOnRestore } from "@/web/lib/page-show";
import { forgetTwoStepReturn } from "@/web/lib/two-step-return";

export function ProviderStepUpNotice({ what, className }: { what: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useResetOnRestore(() => setBusy(false));
  const go = async () => {
    setBusy(true);
    setFailed(false);
    forgetTwoStepReturn(); // not from the two-step wall: its remembered page is not offered on the way back
    try {
      await (await import("@/web/lib/auth0-mfa")).startAuth0StepUp();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <div role="status" className={`flex flex-wrap items-center gap-3 rounded-xl border border-line bg-fill/50 p-3 text-[13px] ${className ?? ""}`} data-testid="provider-step-up">
      <IconShieldCheck className="h-4 w-4 shrink-0 text-muted" aria-hidden />
      <p className="min-w-[12rem] flex-1">
        To remove {what}, your sign-in provider asks you to confirm two-step first. You'll come back here, then remove it again.
        {failed && <span className="mt-1 block text-bad">Couldn't open your sign-in provider. Try again.</span>}
      </p>
      <Button size="sm" variant="secondary" loading={busy} onClick={() => void go()}>Confirm two-step with your sign-in provider</Button>
    </div>
  );
}
