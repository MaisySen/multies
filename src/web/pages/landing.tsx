import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { IconArrowRight, IconPlay } from "@/web/components/ui/icon";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { PlanCards } from "@/web/components/plan-cards";
import { LiveProduct } from "@/web/components/live-product";
import { GetTheApp } from "@/web/components/get-the-app";
import { DemoPausedNote } from "@/web/components/demo-paused";
import { useConfig } from "@/web/lib/queries";
import { useStartDemo } from "@/web/lib/demo";
import { OFFER_COPY } from "@/shared/offers";
import { STACK_MATHS_CHECKED, STACK_MATHS_ROWS } from "@/shared/marketing-funnel";
import { trackFunnel } from "@/web/lib/marketing-funnel";
import { tr } from "@/web/i18n"; // R104

/**
 * Conversion-first homepage: who / what / price, shot explorer, start free.
 * Live demo is opt-in full page only: never an embedded workspace (trust + session surface).
 */

const faqs = [
  { q: "Will my mail break if I switch?", a: "It should not. Keep your domain where it is. Supported registrars connect with a few guided clicks via Domain Connect, or we show the exact DNS records to add, check each one live, and let you move one person first. Most firms finish in a few minutes." },
  // Keep the launch code as literal words so pricing-r62 can hold the page to the real code.
  { q: "Is it really free?", a: `Yes. One domain, three mailboxes, 3 GB, three agent inboxes, every feature, no card. Add-ons are A$1 to A$3 a month for the whole business. Pay yearly and get two months free, or use the code LAUNCH30 for 30 percent off your first 3 months of monthly billing. ${OFFER_COPY.launchEligibility}` },
  { q: "Do I need to move my domain?", a: "No need. Leave it at your registrar. Supported registrars configure via Domain Connect, or you only add a few DNS records and we check them live." },
  { q: "Where is my data?", a: "Workspace data lives in Oceania, with app servers in Sydney. Some supporting services sit outside Australia; the Trust page lists each one." },
  { q: "What if I leave?", a: "Export everything and cancel in one click. Your domain stays yours." },
];

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function HeroSignup() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  const go = (e: FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    if (!value) {
      setError(tr("landing.add_your_email_to_start"));
      return;
    }
    if (!EMAIL_OK.test(value)) {
      setError(tr("landing.that_email_does_not_look_right"));
      return;
    }
    setError(null);
    trackFunnel("hero_signup_start", { source: "homepage", cta: "start_free" });
    navigate(`/signup?email=${encodeURIComponent(value)}`);
  };

  return (
    <form onSubmit={go} className="mx-auto mt-9 w-full max-w-md" data-hero-cta data-testid="hero-cta" noValidate>
      <label className="sr-only" htmlFor="hero-email">{tr("landing.email_placeholder")}</label>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
        <Input
          id="hero-email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder={tr("landing.email_placeholder")}
          value={email}
          onChange={(ev) => { setEmail(ev.target.value); if (error) setError(null); }}
          aria-invalid={error ? true : undefined}
          className="sm:flex-1"
          data-testid="hero-email"
        />
        <Button type="submit" size="lg" className="w-full shrink-0 sm:w-auto">
          {tr("landing.start_free")} <IconArrowRight className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      {error && <p role="alert" className="mt-2 text-left text-sm text-bad" data-testid="hero-email-error">{error}</p>}
    </form>
  );
}

export function Landing() {
  const config = useConfig();
  const demo = useStartDemo();
  const demoEnabled = config.data?.demoEnabled;

  const launchDemo = () => {
    trackFunnel("demo_start", { source: "homepage", cta: "launch" });
    void demo.start();
  };

  useEffect(() => {
    trackFunnel("homepage_view", { source: "homepage" });
  }, []);

  return (
    <>
      <section className="relative pt-32 sm:pt-40">
        <div className="relative mx-auto max-w-6xl px-5 text-center">
          <h1 className="mx-auto max-w-4xl text-[40px] font-semibold leading-[1.05] tracking-[-0.035em] text-fg sm:text-5xl md:text-6xl">
            {tr("landing.one_workspace_for_your_team")}
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-[17px] leading-relaxed text-muted">
            {tr("landing.hero_subhead")}
          </p>
          <HeroSignup />
          {demoEnabled ? (
            <div className="mt-4 flex justify-center">
              <Button
                type="button"
                size="lg"
                variant="secondary"
                onClick={launchDemo}
                loading={demo.loading}
                data-testid="hero-launch-demo-secondary"
              >
                <IconPlay className="h-4 w-4" aria-hidden /> {tr("landing.try_the_live_demo")}
              </Button>
            </div>
          ) : null}
          <p className="mt-4 text-xs text-subtle">{tr("landing.free_forever_for_1_domain_3_mailboxes_and_3_agen")}</p>
          <p className="mt-1 text-xs text-subtle" data-testid="hero-safe-trial">
            {tr("landing.hero_trust_line")}
          </p>
          {demo.paused ? <div className="mx-auto mt-4 max-w-lg"><DemoPausedNote /></div> : null}
        </div>

        <LiveProduct demoEnabled={demoEnabled} onLaunchDemo={demoEnabled ? launchDemo : undefined} demoLoading={demo.loading} />
      </section>

      <section id="proof" className="border-t border-line bg-surface/40" aria-label="Proof">
        <div className="mx-auto max-w-6xl px-5 py-6 text-center" data-testid="proof-strip">
          <p className="text-sm text-muted">Free for three people. One bill for the whole firm, never per seat. Keep your domain where it is.</p>
        </div>
      </section>

      <section id="stack" className="scroll-mt-20 border-t border-line" aria-labelledby="stack-title">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:py-20">
          <h2 id="stack-title" className="text-3xl font-semibold tracking-tight sm:text-4xl">{tr("landing.stack_maths_headline")}</h2>
          <p className="mt-3 max-w-2xl text-muted">Most email tools charge per person. Multies Free is A$0 for the whole business.</p>
          <div className="mt-8 overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-labelledby="stack-title">
            <table className="w-full min-w-[28rem] text-left text-sm" data-testid="stack-maths">
              <thead>
                <tr className="border-b border-line bg-surface/60">
                  <th className="px-4 py-3 font-medium text-fg">Product</th>
                  <th className="px-4 py-3 text-right font-medium text-fg">5 people / year</th>
                </tr>
              </thead>
              <tbody>
                {STACK_MATHS_ROWS.map((row) => (
                  <tr key={row.product} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 text-fg/85">
                      <span className={row.product.startsWith("Multies") ? "font-semibold text-fg" : undefined}>{row.product}</span>
                      {row.note ? <span className="mt-0.5 block text-xs text-subtle">{row.note}</span> : null}
                    </td>
                    <td className={`px-4 py-3 text-right tabular-nums ${row.product.startsWith("Multies") ? "font-semibold text-fg" : "text-muted"}`}>
                      {row.perYear}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 text-sm text-muted">
            {tr("landing.stack_maths_footnote", { date: STACK_MATHS_CHECKED })}{" "}
            <Link to="/pricing" className="font-medium text-brand-hover hover:underline">{tr("landing.work_out_your_price")}</Link>
          </p>
        </div>
      </section>

      <section id="switch" className="scroll-mt-20 border-t border-line" aria-labelledby="switch-title">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:py-20">
          <h2 id="switch-title" className="text-3xl font-semibold tracking-tight sm:text-4xl">Switching mail without the scare</h2>
          <p className="mt-3 max-w-2xl text-muted">
            Leave your domain at your registrar. Connect supported domains automatically with Domain Connect, or add the DNS records we show and check live. Download ready-to-open Apple Mail, Outlook, and Thunderbird profiles, and move one person first if you prefer. Most firms finish in a few minutes.
          </p>
          <p className="mt-6 text-sm">
            <Link to="/features/mail" className="font-medium text-brand-hover hover:underline">See how mail works</Link>
            <span className="text-subtle"> · </span>
            <Link to="/features" className="font-medium text-brand-hover hover:underline">Everything in one place</Link>
          </p>
        </div>
      </section>

      <section id="pricing" className="scroll-mt-20 border-t border-line" aria-labelledby="pricing-title">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:py-20">
          <h2 id="pricing-title" className="text-3xl font-semibold tracking-tight sm:text-4xl">{tr("landing.free_then_only_what_you_need")}</h2>
          <p className="mt-3 max-w-2xl text-muted">Begin on Free. Add capacity only when the firm needs it, never charged per person.</p>
          <div className="mt-10"><PlanCards headingLevel={3} /></div>
          <p className="mt-6 text-sm"><Link to="/pricing" className="font-medium text-brand-hover hover:underline">{tr("landing.work_out_your_price")}</Link></p>
        </div>
      </section>

      <section id="faq" className="scroll-mt-20 border-t border-line" aria-labelledby="faq-title">
        <div className="mx-auto max-w-3xl px-5 py-16 sm:py-20">
          <h2 id="faq-title" className="text-3xl font-semibold tracking-tight">{tr("landing.questions_answered")}</h2>
          <dl className="mt-8 divide-y divide-line border-y border-line">
            {faqs.map((f) => (
              <div key={f.q} className="py-5">
                <dt className="text-[15px] font-semibold text-fg">{f.q}</dt>
                <dd className="mt-2 text-[15px] leading-relaxed text-muted">{f.a}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-6 text-sm text-muted">
            More detail: <Link to="/trust" className="font-medium text-brand-hover hover:underline">Trust</Link>
            <span aria-hidden> · </span>
            <Link to="/pricing" className="font-medium text-brand-hover hover:underline">Pricing</Link>
          </p>
        </div>
      </section>

      <section id="get-the-app" className="scroll-mt-20 border-t border-line" aria-labelledby="get-app-title">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:py-20">
          <GetTheApp />
        </div>
      </section>

      <section className="border-t border-line">
        <div className="mx-auto max-w-6xl px-5 py-16 text-center sm:py-20">
          <h2 className="mx-auto max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">{tr("landing.bring_your_team_your_clients_and_your_agents_int")}</h2>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <ButtonLink to="/signup" size="lg" className="w-full sm:w-auto" onClick={() => trackFunnel("hero_signup_start", { source: "homepage", cta: "footer" })}>
              {tr("landing.start_free")} <IconArrowRight className="h-4 w-4" aria-hidden />
            </ButtonLink>
            {demoEnabled ? (
              <Button size="lg" variant="secondary" onClick={() => { trackFunnel("demo_start", { source: "homepage", cta: "footer" }); void demo.start(); }} loading={demo.loading} className="w-full sm:w-auto">
                <IconPlay className="h-4 w-4" aria-hidden /> {tr("landing.try_the_live_demo")}
              </Button>
            ) : null}
          </div>
        </div>
      </section>
    </>
  );
}
