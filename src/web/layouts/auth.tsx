import { Suspense, type ReactNode } from "react";
import { Link, Outlet } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Logo } from "@/web/components/logo";
import { authProvidersQuery } from "@/web/lib/auth-providers";
import { tr } from "@/web/i18n"; // R104
import { LanguageSwitch } from "@/web/i18n/switch"; // R104

/**
 * R30: the logo and the card paint together, once, at their final size. The card is centred, so
 * painting the logo first (while the page's code or the providers read was still on its way) and the
 * card later moved everything already on screen: 0.37 of layout shift on sign in (Lighthouse mobile).
 * Until both are ready the screen holds an empty full height block, exactly as before.
 */
const hold = <div className="min-h-dvh" aria-busy="true" data-testid="auth-hold" />;

function WhenProvidersKnown({ children }: { children: ReactNode }) {
  const providers = useQuery(authProvidersQuery);
  // An error still shows the page (it handles a missing providers answer itself).
  return providers.isPending ? hold : <>{children}</>;
}

export function AuthLayout() {
  return (
    <div className="ds-auth relative grid min-h-dvh place-items-center overflow-hidden px-4 py-10 sm:px-5 sm:py-12">
      <Suspense fallback={hold}>
        <WhenProvidersKnown>
          <main className="relative w-full max-w-[420px]">
            <Link to="/" className="mx-auto mb-6 flex w-fit items-center justify-center max-sm:min-h-11" aria-label={tr("auth.multies_home")}><Logo /></Link>
            <Outlet />
            <footer className="mt-6 flex flex-wrap items-center justify-center gap-x-4 max-sm:gap-x-1 gap-y-1 text-xs text-subtle">
              <LanguageSwitch />
              <Link to="/terms" className="hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:min-w-11 max-sm:items-center max-sm:justify-center max-sm:px-2">{tr("auth.terms")}</Link>
              <Link to="/privacy" className="hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:min-w-11 max-sm:items-center max-sm:justify-center max-sm:px-2">{tr("auth.privacy_policy")}</Link>
              <Link to="/status" className="hover:text-fg hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:min-w-11 max-sm:items-center max-sm:justify-center max-sm:px-2">{tr("auth.status")}</Link>
            </footer>
          </main>
        </WhenProvidersKnown>
      </Suspense>
    </div>
  );
}
