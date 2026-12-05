import { Link } from "react-router";
import { buttonClass, ButtonLink } from "@/web/components/ui/button";
import { IconCheck, IconDownload, IconGlobe, IconMonitor, IconSmartphone } from "@/web/components/ui/icon";
import { getTheAppView } from "@/shared/get-the-app";

export function DownloadPage() {
  const v = getTheAppView();
  return (
    <div className="mx-auto max-w-5xl px-5 pb-24 pt-32 sm:pt-40" data-testid="download-page">
      <p className="text-sm font-medium text-brand-hover">Apps and downloads</p>
      <h1 className="mt-3 max-w-2xl text-4xl font-semibold tracking-tight sm:text-5xl">
        Multies on your iPhone, Mac, and browser.
      </h1>
      <p className="mt-4 max-w-2xl text-[17px] leading-relaxed text-muted">
        Take your domain email, tasks, chat, approvals, and meetings everywhere. Free to download, with no in-app purchases.
      </p>

      <div className="mt-12 grid gap-6 md:grid-cols-3">
        <section className="flex flex-col rounded-2xl border border-brand/50 bg-surface p-6" aria-labelledby="dl-ios">
          <span className="grid h-10 w-10 place-items-center rounded-lg bg-brand-soft text-brand-hover">
            <IconSmartphone className="h-5 w-5" aria-hidden />
          </span>
          <h2 id="dl-ios" className="mt-4 text-xl font-semibold">Multies for iPhone</h2>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-muted">
            Full workspace parity with mail, one-inbox triage, tasks, chat, calls, approvals, bookings, and sample mode. Requires iOS 16.4 or later.
          </p>
          <div className="mt-6 space-y-2">
            {v.appStore ? (
              <a href={v.appStore} className={buttonClass("primary", "lg", "w-full")} rel="noopener">
                <IconSmartphone className="h-4 w-4" aria-hidden />Download on the App Store
              </a>
            ) : v.beta ? (
              <a href={v.beta} target="_blank" rel="noopener noreferrer" className={buttonClass("primary", "lg", "w-full")}>
                <IconSmartphone className="h-4 w-4" aria-hidden />Join TestFlight beta
              </a>
            ) : null}
          </div>
        </section>

        <section className="flex flex-col rounded-2xl border border-line bg-surface p-6" aria-labelledby="dl-mac">
          <span className="grid h-10 w-10 place-items-center rounded-lg bg-fill text-fg">
            <IconMonitor className="h-5 w-5" aria-hidden />
          </span>
          <h2 id="dl-mac" className="mt-4 text-xl font-semibold">Mousy for macOS</h2>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-muted">
            Hands-free pointing for macOS 15 or later using head-tracking headphones so you can navigate Multies and your Mac without a mouse.
          </p>
          <div className="mt-6 space-y-2">
            <ButtonLink to="/mousy" variant="secondary" className="w-full">
              <IconDownload className="h-4 w-4" aria-hidden />Mousy for Mac
            </ButtonLink>
          </div>
        </section>

        <section className="flex flex-col rounded-2xl border border-line bg-surface p-6" aria-labelledby="dl-web">
          <span className="grid h-10 w-10 place-items-center rounded-lg bg-fill text-fg">
            <IconGlobe className="h-5 w-5" aria-hidden />
          </span>
          <h2 id="dl-web" className="mt-4 text-xl font-semibold">Web and Android</h2>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-muted">
            Use Multies directly in any desktop or mobile browser at multies.si, or explore the 24-hour live demo with one click. Android store listing is coming soon.
          </p>
          <div className="mt-6 flex flex-col gap-2">
            {v.googlePlay ? (
              <a href={v.googlePlay} className={buttonClass("secondary", "lg", "w-full")} rel="noopener">
                Get it on Google Play
              </a>
            ) : null}
            <ButtonLink to="/signup" variant="outline" className="w-full">Open web workspace</ButtonLink>
          </div>
        </section>
      </div>

      <section className="mt-16 rounded-2xl border border-line bg-surface p-6 sm:p-8" aria-labelledby="dl-highlights">
        <h2 id="dl-highlights" className="text-xl font-semibold">Included on mobile and web</h2>
        <ul className="mt-4 grid gap-3 text-sm text-muted sm:grid-cols-2">
          {[
            "Custom domain email with shared team inboxes and private boxes",
            "Approvals queue for AI agents with daily caps",
            "Tasks, sprint boards, calendars, and one-tap time tracking",
            "Encrypted credential storage and passkey / biometric app lock",
            "Instant workspace switching and sample preview without an account",
            "In-app account deletion and privacy controls",
          ].map((line) => (
            <li key={line} className="flex items-start gap-2.5">
              <IconCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-hover" aria-hidden />
              <span>{line}</span>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-sm text-muted">
          Need help setting up? Visit <Link to="/support" className="font-medium text-brand-hover hover:underline">Support</Link> or <Link to="/trust" className="font-medium text-brand-hover hover:underline">Security and data</Link>.
        </p>
      </section>
    </div>
  );
}
