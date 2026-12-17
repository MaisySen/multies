import { Link, useSearchParams } from "react-router";
import { Logo } from "@/web/components/logo";
import { buttonClass } from "@/web/components/ui/button";
import { IconLaptop, IconSmartphone } from "@/web/components/ui/icon";
import { ADD_CODE, isIPhoneBrowser, mnetAddHref, MNET_PLAY_URL } from "@/web/lib/mnet";

const card = "ds-auth-card rounded-2xl border border-line bg-surface/95 p-7 max-sm:p-5 shadow-pop backdrop-blur";

/**
 * Mnet for Multies, way B: the page a phone opens after scanning the QR code on Devices. It works signed out and calls
 * no API, so it never shows who made the code or which workspace it is for. The code is a one use, five minute token
 * that only the Mnet app can redeem; this page just hands it to the app.
 */
export function MnetAddPage() {
  const [params] = useSearchParams();
  const codes = params.getAll("c");
  return <MnetAddView code={codes.length === 1 && ADD_CODE.test(codes[0]) ? codes[0] : null} />;
}

/** How to get Mnet on this phone. The iPhone app is not in the App Store yet, so it never points to Google Play there. */
function GetMnet({ iphone, className }: { iphone: boolean; className: string }) {
  if (iphone) return <p className="mt-6 text-sm leading-relaxed text-muted" data-testid="mnet-iphone">Mnet for iPhone is in testing. If it is not on this iPhone yet, ask the person who runs your workspace for an invitation to test it.</p>;
  return <a href={MNET_PLAY_URL} rel="noopener noreferrer" className={buttonClass("secondary", "lg", className)} data-testid="mnet-play">Get Mnet on Google Play</a>;
}

export function MnetAddView({ code, iphone = isIPhoneBrowser() }: { code: string | null; iphone?: boolean }) {
  return (
    <div className="ds-auth relative grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center overflow-hidden px-4 py-10 sm:px-5 sm:py-12">
      <main className="relative w-full max-w-[420px]">
        <Link to="/" className="mx-auto mb-6 flex w-fit items-center justify-center max-sm:min-h-11" aria-label="Multies home"><Logo /></Link>
        <section className={card} aria-labelledby="mnet-add-title">
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-brand-soft text-brand-hover" aria-hidden><IconSmartphone className="h-6 w-6" /></span>
          {code ? (
            <>
              <h1 id="mnet-add-title" className="mt-4 text-2xl font-semibold tracking-tight">Add this phone to Mnet</h1>
              <p className="mt-2 text-[15px] leading-relaxed text-muted">Tap Open in Mnet to finish. The code works once and lasts 5 minutes.</p>
              <a href={mnetAddHref(code)} className={buttonClass("primary", "lg", "mt-6 !h-auto min-h-14 w-full !whitespace-normal py-3 text-center text-base")} data-testid="mnet-open">Open in Mnet</a>
              {!iphone && <p className="mt-6 text-sm leading-relaxed text-muted">No Mnet on this phone yet? Get it from Google Play, then come back to this page and tap Open in Mnet.</p>}
              <GetMnet iphone={iphone} className="mt-3 !h-auto min-h-11 w-full !whitespace-normal py-2.5 text-center" />
            </>
          ) : (
            <>
              <h1 id="mnet-add-title" className="mt-4 text-2xl font-semibold tracking-tight">This link has no code</h1>
              <p className="mt-2 text-[15px] leading-relaxed text-muted">Get a new code in Multies: open Devices, then Add a device, and scan it with this phone.</p>
              <GetMnet iphone={iphone} className="mt-6 !h-auto min-h-11 w-full !whitespace-normal py-2.5 text-center" />
            </>
          )}
          <p className="mt-6 flex items-start gap-2.5 border-t border-line pt-5 text-sm text-muted">
            <IconLaptop className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>On a computer? Open this page on the phone you want to add.</span>
          </p>
        </section>
        <footer className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-subtle">
          <Link to="/terms" className="hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Terms</Link>
          <Link to="/privacy" className="hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Privacy policy</Link>
          <Link to="/mnet/privacy" className="hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center" data-testid="mnet-privacy-link">Mnet privacy policy</Link>
        </footer>
      </main>
    </div>
  );
}
