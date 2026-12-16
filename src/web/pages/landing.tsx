import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { IconArrowRight, IconCheck, IconPlay } from "@/web/components/ui/icon";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { AnimatedStepper, CursorGlowButton, Step } from "@/web/components/ui/kinetic-primitives";
import { ProductShot } from "@/web/components/product-shot";
import { PlanCards } from "@/web/components/plan-cards";
import { AreaGrid } from "@/web/components/area-grid";
import { LiveProduct } from "@/web/components/live-product";
import { GetTheApp } from "@/web/components/get-the-app";
import { DemoPausedNote } from "@/web/components/demo-paused";
import { useConfig } from "@/web/lib/queries";
import { useStartDemo } from "@/web/lib/demo";
import { OFFER_COPY } from "@/shared/offers";
import { STACK_MATHS_CHECKED, STACK_MATHS_ROWS } from "@/shared/marketing-funnel";
import { LANDING_FAQ } from "@/shared/landing-faq";
import { tr } from "@/web/i18n"; // R104

function fireFunnel(name: "hero_signup_start" | "demo_start", props?: Record<string, unknown>) {
  void import("@/web/lib/marketing-funnel").then(({ trackFunnel }) => trackFunnel(name, props));
}

/**
 * Multies home page: broad full-workspace story paired with direct email signup,
 * live shot explorer, per-business stack comparison, Waves K1/M6-M10 highlights, and FAQ.
 * Live demo is opt-in full page only: never an embedded workspace (trust + strict CSP).
 */

const deeper: { id: string; kicker: string; title: string; body: string; shot?: { name: string; alt: string }; points: string[]; more: string }[] = [
  {
    id: "mail",
    kicker: "Mail",
    title: "Email on the domain you already own.",
    body: "Connect registrars with Domain Connect or add the DNS records we check live.",
    points: [
      "Domain Connect setup, live DKIM/SPF/DMARC checks, and clear DNS setup instructions.",
      "Shared team inboxes with assignments, private notes, tickets, and website chat.",
      "Private personal mailboxes kept separate from workspace AI, plus newsletters.",
    ],
    more: "/features/mail",
  },
  {
    id: "work",
    kicker: "Work",
    title: "Turn email into work, without another app.",
    body: "Organise tasks in Team Spaces and Company Lobby across boards, sprints, docs, and calls.",
    shot: { name: "tasks", alt: "A Multies project board with task cards in columns." },
    points: [
      "Boards, lists, sprints, calendar, timeline, My Day, custom fields, and automations.",
      "Docs with inline AI drafting, verified wikis, relational tables, and whiteboards.",
      "Team chat and video calls with picture-in-picture controls, lobbies, and local recording.",
    ],
    more: "/features/tasks",
  },
  {
    id: "business",
    kicker: "Business",
    title: "Run the business side in the same place.",
    body: "Quote, invoice, schedule, and sign contracts from the same client timeline.",
    shot: { name: "invoices", alt: "A Multies invoice with line items and tax totals." },
    points: [
      "36-block Forms Studio with Cinema themes, visual logic graph, live coediting, six embed modes, and instant quotes or signing.",
      "Phone-first Lead CRM with automatic deduplication, duty routing, follow up sequences, tracked PDF page dwell alerts, and 50-lead power dialer.",
      "Australian tax invoices, booking pages, deal pipelines, sealed e-signing, and client portals in one timeline.",
    ],
    more: "/features/invoices",
  },
  {
    id: "agents",
    kicker: "AI agents & Workspace AI",
    title: "AI that helps inside your permissions, with a person approving.",
    body: "Ask the unified AI sidecar or give an agent its own inbox on your domain.",
    shot: { name: "agents", alt: "The Multies approvals screen with a message an agent wrote, waiting for a person." },
    points: [
      "Agent inboxes read mail as JSON and wait for human approval with daily caps.",
      "Free built-in AI up to a daily limit, or connect your own key and MCP clients free.",
      "Ask AI sidecar cites only the mail, docs, tasks, and deals you can open.",
    ],
    more: "/features/agents",
  },
];

const steps = [
  { t: "Connect your domain", b: "Use Domain Connect or add the DNS records we check live." },
  { t: "Open web and phone apps", b: "Sign in on web or the iPhone app, and sync calendar and contacts over DAV." },
  { t: "Invite your team", b: "Three people, mailboxes, and agent inboxes are free." },
  { t: "Bring work and AI tools", b: "Import tasks, connect MCP or AI keys, and approve agent sends." },
];

// Keep the launch code as literal words so pricing-r62 and marketing-funnel hold the page to the real code.
const faqs = LANDING_FAQ.map((item) => item.q === "Is it really free?"
  ? { ...item, a: `Yes. One domain, three mailboxes, 3 GB, three agent inboxes, every feature, no card. Add-ons are A$1 to A$5 a month for the whole business. Pay yearly for two months free, or use the code LAUNCH30 for 30 percent off your first 3 months of monthly billing. ${OFFER_COPY.launchEligibility}` }
  : item);

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function HeroSignup() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  const go = (e: FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    if (!value) {
      setError("Enter your work email to get started.");
      return;
    }
    if (!EMAIL_OK.test(value)) {
      setError("That email does not look quite right. Check it and try again.");
      return;
    }
    setError(null);
    fireFunnel("hero_signup_start", { source: "homepage", cta: "start_free" });
    navigate(`/signup?email=${encodeURIComponent(value)}`);
  };

  return (
    <form onSubmit={go} className="mx-auto mt-7 w-full max-w-md" data-hero-cta data-testid="hero-cta" noValidate>
      <label className="sr-only" htmlFor="hero-email">Work email</label>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
        <input
          id="hero-email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="you@company.com"
          value={email}
          onChange={(ev) => { setEmail(ev.target.value); if (error) setError(null); }}
          aria-invalid={error ? true : undefined}
          className="h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-subtle transition-[border-color,box-shadow] duration-150 ease-out focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/15 aria-[invalid=true]:border-bad aria-[invalid=true]:focus:ring-bad/15 max-sm:h-11 max-sm:text-base sm:flex-1"
          data-testid="hero-email"
        />
        <CursorGlowButton type="submit" className="h-10 max-sm:h-11 w-full shrink-0 px-5 sm:w-auto">
          {tr("landing.start_free")}
        </CursorGlowButton>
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
    fireFunnel("demo_start", { source: "homepage", cta: "launch" });
    void demo.start();
  };

  useEffect(() => {
    const n = navigator as Navigator & { globalPrivacyControl?: boolean };
    if (n.globalPrivacyControl || n.doNotTrack === "1" || n.doNotTrack === "yes") return;
    navigator.sendBeacon?.("/api/marketing/funnel", new Blob([JSON.stringify({ events: [{ name: "homepage_view", props: { source: "homepage" } }] })], { type: "application/json" }));
  }, []);

  return (
    <>
      <section className="relative overflow-hidden pt-28 sm:pt-36">
        <div className="relative mx-auto max-w-6xl px-5 text-center">
          <h1 className="mx-auto max-w-4xl text-[40px] font-semibold leading-[1.05] tracking-[-0.035em] text-fg sm:text-5xl md:text-6xl">
            {tr("landing.one_workspace_for_your_team")}
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-[17px] leading-relaxed text-muted">
            {tr("landing.mail_on_your_own_domain_with_tasks_chat_docs_fil")}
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
          {/* R60 (trust): try it without a client mailbox, stated where people decide. */}
          <p className="mt-1 text-xs text-subtle" data-testid="hero-safe-trial">
            {tr("landing.testing_first_use_the_live_demo_or_a_free_test_a")}{" "}
            <Link to="/trust#try" className="font-medium text-brand-hover underline underline-offset-2">{tr("landing.how_to_try_it_safely")}</Link>
          </p>
          {demo.paused ? <div className="mx-auto mt-4 max-w-lg"><DemoPausedNote /></div> : null}
        </div>

        <LiveProduct demoEnabled={demoEnabled} onLaunchDemo={demoEnabled ? launchDemo : undefined} demoLoading={demo.loading} />
      </section>

      <section id="proof" className="border-t border-line bg-surface/40" aria-label="Proof">
        <div className="mx-auto max-w-6xl px-5 py-6 text-center" data-testid="proof-strip">
          <p className="text-sm text-muted">Free forever for three people. Priced per business, never per seat. Keep your domain where it is.</p>
        </div>
      </section>

      <section id="features" className="scroll-mt-20 border-t border-line" aria-labelledby="areas-title">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:py-24">
          <p className="text-sm font-medium text-brand-hover">{tr("landing.everything_in_one_place")}</p>
          <h2 id="areas-title" className="mt-2 max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">{tr("landing.stop_paying_for_ten_apps_that_don_t_talk_to_each")}</h2>
          <p className="mt-4 max-w-2xl text-muted">{tr("landing.every_area_works_with_the_others_a_thread_become")}</p>
          <div className="mt-10"><AreaGrid /></div>
          <p className="mt-6 text-sm"><Link to="/features" className="font-medium text-brand-hover hover:underline">{tr("landing.see_every_feature")}</Link></p>
        </div>
      </section>

      {deeper.map((d, i) => (
        <section key={d.id} id={d.id} className="scroll-mt-20 border-t border-line" aria-labelledby={`${d.id}-title`}>
          <div className={`mx-auto grid max-w-6xl items-center gap-10 px-5 py-20 sm:py-24 ${d.shot ? "lg:grid-cols-2" : ""}`}>
            <div className={d.shot && i % 2 === 0 ? "lg:order-2" : ""}>
              <p className="text-sm font-medium text-brand-hover">{d.kicker}</p>
              <h2 id={`${d.id}-title`} className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">{d.title}</h2>
              <p className="mt-4 max-w-xl text-muted">{d.body}</p>
              <ul className={`mt-6 grid gap-3 text-[15px] ${d.shot ? "" : "sm:grid-cols-2"}`}>
                {d.points.map((p) => (
                  <li key={p} className="flex items-start gap-2.5 text-fg/85"><IconCheck className="mt-1 h-4 w-4 shrink-0 text-brand-hover" aria-hidden />{p}</li>
                ))}
              </ul>
              <p className="mt-6 text-sm"><Link to={d.more} className="font-medium text-brand-hover hover:underline">More about {d.kicker === "AI agents & Workspace AI" ? "AI agents" : d.kicker.toLowerCase()}</Link></p>
            </div>
            {d.shot && <ProductShot name={d.shot.name} alt={d.shot.alt} />}
          </div>
        </section>
      ))}

      <section id="trust" className="scroll-mt-20 border-y border-line bg-surface/40" aria-labelledby="trust-title">
        <div className="mx-auto grid max-w-6xl gap-8 px-5 py-16 md:grid-cols-3">
          <div className="md:col-span-1">
            <h2 id="trust-title" className="text-2xl font-semibold tracking-tight">{tr("landing.built_for_small_businesses_that_own_their_domain")}</h2>
          </div>
          <ul className="grid gap-5 text-[15px] text-muted sm:grid-cols-2 md:col-span-2">
            <li><span className="font-semibold text-fg">{tr("landing.your_data_in_oceania")}</span> Workspace data is stored in the Oceania region, with app servers in Sydney. Some services run in the United States, and the <Link to="/trust" className="text-brand-hover underline underline-offset-2">{tr("landing.trust_page")}</Link> lists each one.</li>
            <li><span className="font-semibold text-fg">{tr("landing.free_to_start")}</span> {tr("landing.one_domain_three_mailboxes_and_every_feature_wit")}</li>
            <li><span className="font-semibold text-fg">{tr("landing.priced_per_business")}</span> Add-ons raise limits for the whole workspace, never per person. Guests are free.</li>
            <li><span className="font-semibold text-fg">{tr("landing.open_to_your_tools")}</span> {tr("landing.a_rest_api_an_mcp_server_and_signed_webhooks")} <Link to="/developers" className="text-brand-hover underline underline-offset-2">{tr("landing.developer_hub")}</Link></li>
          </ul>
        </div>
      </section>

      <section id="how" className="scroll-mt-20" aria-labelledby="how-title">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:py-24">
          <h2 id="how-title" className="text-3xl font-semibold tracking-tight sm:text-4xl">Switching mail without the scare.</h2>
          <p className="mt-3 max-w-2xl text-muted">Keep your domain where it is registered and move at your own pace, even one person first. Most teams finish in about five minutes.</p>
          <div className="mt-10 grid items-start gap-8 lg:grid-cols-[1.15fr_1fr]">
            <AnimatedStepper
              nextButtonText="Next step"
              backButtonText="Previous"
              data-testid="landing-setup-stepper"
            >
              {steps.map((step, i) => (
                <Step key={step.t} kicker={`Step ${i + 1} of ${steps.length}`} title={step.t}>
                  <p>{step.b}</p>
                </Step>
              ))}
            </AnimatedStepper>
            <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              {steps.map((step, i) => (
                <li key={step.t} className="flex items-start gap-3 rounded-xl border border-line bg-surface px-4 py-3.5">
                  <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-semibold tabular-nums text-brand-hover">
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-fg">{step.t}</h3>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted">{step.b}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <p className="mt-6 text-sm text-muted">
            <Link to="/check" className="font-medium text-brand-hover hover:underline">Check your domain's email</Link>
            <span aria-hidden> · </span>
            <Link to="/contact?topic=migration" className="font-medium text-brand-hover hover:underline">Book a migration call</Link>
          </p>
        </div>
      </section>

      <section id="stack" className="scroll-mt-20 border-t border-line" aria-labelledby="stack-title">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:py-24">
          <h2 id="stack-title" className="text-3xl font-semibold tracking-tight sm:text-4xl">What a five-person team pays a year for email</h2>
          <p className="mt-3 max-w-2xl text-muted">Most email suites charge per person, every month. Multies Free is A$0 for up to 3 people, or A$30 a year with one Mailbox pack for up to 8 people.</p>
          <div className="mt-8 overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label="Five-person email cost comparison table">
            <table className="w-full min-w-[28rem] text-left text-sm" data-testid="stack-maths">
              <thead>
                <tr className="border-b border-line bg-surface/60">
                  <th className="px-4 py-3 font-medium text-fg">Product</th>
                  <th className="px-4 py-3 text-right font-medium text-fg">5 people, per year</th>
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
            {`Other figures cover email and documents only. Multies Free also includes tasks, chat, meetings, invoices, signing and booking. Prices checked ${STACK_MATHS_CHECKED}.`}{" "}
            <Link to="/pricing" className="font-medium text-brand-hover hover:underline">{tr("landing.work_out_your_price")}</Link>
          </p>
        </div>
      </section>

      <section id="pricing" className="scroll-mt-20 border-t border-line" aria-labelledby="pricing-title">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:py-24">
          <p className="text-sm font-medium text-brand-hover">{tr("landing.pricing")}</p>
          <h2 id="pricing-title" className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">{tr("landing.free_then_only_what_you_need")}</h2>
          <div className="mt-10"><PlanCards headingLevel={3} /></div>
          <p className="mt-6 text-sm"><Link to="/pricing" className="font-medium text-brand-hover hover:underline">{tr("landing.work_out_your_price")}</Link></p>
        </div>
      </section>

      <section id="faq" className="scroll-mt-20 border-t border-line" aria-labelledby="faq-title">
        <div className="mx-auto max-w-3xl px-5 py-20 sm:py-24">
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
            More detail: <Link to="/trust" className="font-medium text-brand-hover underline underline-offset-2">Trust</Link>
            <span aria-hidden> · </span>
            <Link to="/pricing" className="font-medium text-brand-hover underline underline-offset-2">Pricing</Link>
          </p>
        </div>
      </section>

      <section id="get-the-app" className="scroll-mt-20 border-t border-line" aria-labelledby="get-app-title">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:py-24"><GetTheApp /></div>
      </section>

      <section className="border-t border-line">
        <div className="mx-auto max-w-6xl px-5 py-20 text-center sm:py-24">
          <h2 className="mx-auto max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">{tr("landing.bring_your_team_your_clients_and_your_agents_int")}</h2>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <ButtonLink to="/signup" size="lg" className="w-full sm:w-auto" onClick={() => fireFunnel("hero_signup_start", { source: "homepage", cta: "footer" })}>
              {tr("landing.start_free")} <IconArrowRight className="h-4 w-4" aria-hidden />
            </ButtonLink>
            {demoEnabled ? (
              <Button size="lg" variant="secondary" onClick={() => { fireFunnel("demo_start", { source: "homepage", cta: "footer" }); void demo.start(); }} loading={demo.loading} className="w-full sm:w-auto">
                <IconPlay className="h-4 w-4" aria-hidden /> {tr("landing.try_the_live_demo")}
              </Button>
            ) : null}
            <ButtonLink to="/features" size="lg" variant="secondary" className="w-full sm:w-auto">{tr("landing.see_every_feature")}</ButtonLink>
          </div>
        </div>
      </section>
    </>
  );
}
