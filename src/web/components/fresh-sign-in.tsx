/**
 * The calm "sign in again first" step (lib/fresh-sign-in.ts) for Account and security: one line and one button that
 * comes straight back to `returnTo`. It says plainly that this signs the browser out. Used by Passkeys and by
 * Two-factor authentication.
 */
import { useState } from "react";
import { Button } from "@/web/components/ui/button";
import { IconShieldCheck } from "@/web/components/ui/icon";
import { useMe } from "@/web/lib/queries";
import { signedInThroughProvider, signInAgain } from "@/web/lib/fresh-sign-in";
import { useResetOnRestore } from "@/web/lib/page-show";

export function FreshSignInStep({ returnTo, purpose = "add", className, testId = "fresh-sign-in" }: { returnTo: string; purpose?: "add" | "remove"; className?: string; testId?: string }) {
  const me = useMe();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useResetOnRestore(() => setBusy(false));
  const go = async () => {
    setBusy(true);
    setFailed(false);
    try { await signInAgain(returnTo, signedInThroughProvider(me.data)); }
    catch { setFailed(true); setBusy(false); }
  };
  return (
    <div role="status" className={`flex flex-wrap items-center gap-3 rounded-xl border border-line bg-fill/50 p-3 text-[13px] ${className ?? ""}`} data-testid={testId}>
      <IconShieldCheck className="h-4 w-4 shrink-0 text-muted" aria-hidden />
      <p className="min-w-[12rem] flex-1">
        {purpose === "remove"
          ? "To remove this safely, sign in again first. This signs this browser out, then brings you straight back here to remove it."
          : "To add this safely, sign in again first. This signs this browser out, then brings you straight back here."}
        {failed && <span role="alert" className="mt-1 block text-bad">Couldn't start signing in. You're still signed in. Try again.</span>}
      </p>
      <Button size="sm" loading={busy} onClick={() => void go()}>Sign in again</Button>
    </div>
  );
}
