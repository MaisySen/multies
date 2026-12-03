import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { IconArrowRight, IconCheck, IconPlay } from "@/web/components/ui/icon";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { ProductShot } from "@/web/components/product-shot";
import { PlanCards } from "@/web/components/plan-cards";
import { AreaGrid } from "@/web/components/area-grid";
import { LiveProduct } from "@/web/components/live-product";
import { GetTheApp } from "@/web/components/get-the-app";
import { DemoPausedNote } from "@/web/components/demo-paused";
import { useConfig } from "@/web/lib/queries";
import { useStartDemo } from "@/web/lib/demo";
import { RESIDENCY_ANSWER } from "@/shared/residency-answer";
import { OFFER_COPY } from "@/shared/offers";
import { aiCostAnswer } from "@/shared/ai-public-copy";
import { STACK_MATHS_CHECKED, STACK_MATHS_ROWS } from "@/shared/marketing-funnel";
import { trackFunnel } from "@/web/lib/marketing-funnel";
import { tr } from "@/web/i18n"; // R104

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
    body: "Connect supported registrars automatically with Domain Connect or add the DNS records we check live, then open mailboxes in Multies, Apple Mail, Outlook, or Thunderbird.",
    points: [
      "Guided Domain Connect setup, live DNS checks, and downloadable autoconfig profiles for desktop and mobile mail apps.",
      "Every domain gets its own DKIM key, bounce handling, and DMARC reports.",
      "Shared team inboxes with assignments and private notes, plus helpdesk tickets and a live chat widget.",
      "Private personal mailboxes separated from workspace AI keys, alongside newsletters and searchable archive.",
    ],
    more: "/features/mail",
  },
  {
    id: "work",
    kicker: "Work",
    title: "Turn email into work, without another app.",
    body: "One click turns a thread into a task. Organize work in Team Spaces and Company Lobby across boards, sprints, calendars, docs with inline AI, and floating video calls.",
    shot: { name: "tasks", alt: "A Multies project board with task cards in columns." },
    points: [
      "Boards, lists, sprints, calendar, and timeline with folding columns, custom fields, goals, and automations.",
      "Team Spaces and Company Lobby beside My Day time blocking and team workload tracking.",
      "Docs with inline AI drafting, verified wikis, relational tables, whiteboards, and diagrams.",
      "Team chat and video calls with floating picture-in-picture controls, waiting lobbies, and local call recording.",
    ],
    more: "/features/tasks",
  },
  {
    id: "business",
    kicker: "Business",
    title: "Run the business side in the same place.",
    body: "Quote and invoice the client you just emailed, let people book a time or a room, and send the contract to sign, without copying anything between apps.",
    shot: { name: "invoices", alt: "A Multies invoice with line items and tax totals." },
    points: [
      "Quotes and invoices with a link to pay, part payments, and expense tracking.",
      "Booking pages, rooms and desks, time polls, and events with tickets.",
      "Contacts that build themselves, with a timeline, a deal pipeline, and client portals.",
      "Signing with an email code and a sealed record, and forms with file uploads, signatures, pages, and conditional logic.",
    ],
    more: "/features/invoices",
  },
  {
    id: "agents",
    kicker: "AI agents & Workspace AI",
    title: "AI that helps inside your permissions, with a person approving.",
    body: "Ask questions across your workspace from a unified AI sidecar, or give an AI agent its own inbox on your domain with one API call and default human approval.",
    shot: { name: "agents", alt: "The Multies approvals screen with a message an agent wrote, waiting for a person." },
    points: [
      "Agent inboxes that read mail as clean JSON and reply in the thread.",
      "Daily caps, allowed recipients, and an audit log of every action.",
      "Free built-in AI with a daily allowance that never bills, or your own key. Connect any AI app or agent through MCP, free.",
      "Unified Ask AI sidecar that searches only the mail, docs, tasks, and deals you can open, with cited answers.",
    ],
    more: "/features/agents",
  },
];

const steps = [
  {
    t: "Keep your domain where it is",
    b: "Connect supported registrars in a few clicks with Domain Connect, or add the DNS records we show and check each one live.",
  },
  {
    t: "Set up your mail apps fast",
    b: "Use Multies on the web or phone apps, or download ready-to-open Apple Mail, Outlook, and Thunderbird autoconfig profiles.",
  },
  {
    t: "Invite your team and clients",
    b: "Three people, three mailboxes, and three agent inboxes are free forever. Guests and client portals are always free.",
  },
  {
    t: "Bring your work and AI tools",
    b: "Import tasks from your current tool in minutes, connect your AI key or MCP client, and approve agent sends before they go.",
  },
];

const faqs = [
  {
    q: "Will my mail break if I switch?",
    a: "It should not. Keep your domain where it is. Supported registrars configure via Domain Connect, or we read your existing records and show the exact DNS records to add (including merged SPF), checking each one live. You can move one person first if you prefer.",
  },
  // Keep the launch code as literal words so pricing-r62 can hold the page to the real code.
  {
    q: "Is it really free?",
    a: `Yes. One domain, three mailboxes, 3 GB, three agent inboxes, for as long as you like, with no card. Add-ons cost A$1 to A$3 a month each, for the whole business, never per person. Pay yearly and get two months free, or use the code LAUNCH30 for 30 percent off your first 3 months of monthly billing. ${OFFER_COPY.launchEligibility}`,
  },
  { q: "Do you reward referrals?", a: OFFER_COPY.referral },
  {
    q: "Are tasks, docs, booking and invoices extra?",
    a: "No. Tasks, chat, docs, files, meetings, booking, contacts, invoices, signing, and social come with every workspace, the free plan too. Add-ons only raise limits like mailboxes and storage.",
  },
  { q: "What does the AI cost?", a: aiCostAnswer() },
  {
    q: "Can an agent send email without me?",
    a: "Only if you let it. New agents need a person to approve every message. You can relax that to only mail leaving Multies, or turn it off, and set a daily cap and a list of who it may write to.",
  },
  { q: "Do I need to move my domain?", a: "No. Keep your domain wherever it is registered. You authorize Domain Connect or add a few DNS records, and we verify them live." },
  { q: "Where is my email stored?", a: RESIDENCY_ANSWER },
  {
    q: "Can I try it without connecting a client mailbox?",
    a: "Yes. Open the live demo, a sample workspace with made-up mail and no sign up, deleted after 24 hours. Or take a free test address like yourname@mail.multies.si. Connect a real mailbox only when you are ready; removing it deletes our copy.",
  },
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
    <form onSubmit={go} className="mx-auto mt-7 w-full max-w-md" data-hero-cta data-testid="hero-cta" noValidate>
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
      <section className="relative overflow-hidden pt-28 sm:pt-36">
        <div className="relative mx-auto max-w-6xl px-5 text-center">
          <h1 className="mx-auto max-w-4xl text-[40px] font-semibold leading-[1.05] tracking-[-0.035em] text-fg sm:text-5xl md:text-6xl">
            {tr("landing.one_workspace_for_your_team")}
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-[17px] leading-relaxed text-muted">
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
          {/* R60 (trust): try it without a client mailbox, stated where people decide. */}
          <p className="mt-1 text-xs text-subtle" data-testid="hero-safe-trial">
            {tr("landing.hero_trust_line")}{" "}
            <Link to="/trust#try" className="font-medium text-brand-hover hover:underline">{tr("landing.how_to_try_it_safely")}</Link>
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
          <ol className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((step, i) => (
              <li key={step.t} className="rounded-xl border border-line bg-surface p-5">
                <span className="text-sm font-semibold tabular-nums text-brand-hover">{i + 1}</span>
                <h3 className="mt-2 text-[15px] font-semibold">{step.t}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">{step.b}</p>
              </li>
            ))}
          </ol>
          <p className="mt-6 text-sm text-muted">
            <Link to="/check" className="font-medium text-brand-hover hover:underline">Check your domain's email</Link>
            <span aria-hidden> · </span>
            <Link to="/contact?topic=migration" className="font-medium text-brand-hover hover:underline">{tr("landing.book_a_migration_call")}</Link>
          </p>
        </div>
      </section>

      <section id="stack" className="scroll-mt-20 border-t border-line" aria-labelledby="stack-title">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:py-24">
          <h2 id="stack-title" className="text-3xl font-semibold tracking-tight sm:text-4xl">{tr("landing.stack_maths_headline")}</h2>
          <p className="mt-3 max-w-2xl text-muted">Most email suites charge per person, every month. Multies Free is A$0 for the whole business.</p>
          <div className="mt-8 overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-labelledby="stack-title">
            <table className="w-full min-w-[28rem] text-left text-sm" data-testid="stack-maths">
              <thead>
                <tr className="border-b border-line bg-surface/60">
                  <th className="px-4 py-3 font-medium text-fg">Product</th>
                  <th className="px-4 py-3 text-right font-medium text-fg">{tr("landing.stack_maths_per_year")}</th>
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
            More detail: <Link to="/trust" className="font-medium text-brand-hover hover:underline">Trust</Link>
            <span aria-hidden> · </span>
            <Link to="/pricing" className="font-medium text-brand-hover hover:underline">Pricing</Link>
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
            <ButtonLink to="/signup" size="lg" className="w-full sm:w-auto" onClick={() => trackFunnel("hero_signup_start", { source: "homepage", cta: "footer" })}>
              {tr("landing.start_free")} <IconArrowRight className="h-4 w-4" aria-hidden />
            </ButtonLink>
            {demoEnabled ? (
              <Button size="lg" variant="secondary" onClick={() => { trackFunnel("demo_start", { source: "homepage", cta: "footer" }); void demo.start(); }} loading={demo.loading} className="w-full sm:w-auto">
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
