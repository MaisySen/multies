# Product Marketing Context

*Last updated: 3 December 2026*

## Product Overview
**One-liner:** One workspace for your team, on your own domain.
**What it does:** Multies brings mail on your own domain together with tasks, chat, docs, files, meetings, booking, contacts, invoices, signing, and AI agents (with a person approving what agents send). One login, one bill, priced per business never per seat.
**Product category:** Business email and all-in-one team workspace (per-business alternative to per-seat office suites and fragmented point tools).
**Product type:** SaaS (freemium)
**Business model:** Free forever for 1 domain, 3 mailboxes, 3 people, 3 agent inboxes, and every product area. Paid add-ons per business (extra domain, mailbox pack, storage, send boost, agent inbox). Yearly = 10x monthly. LAUNCH30: 30% off first 3 months of monthly billing (expiry and eligibility published on the pricing and legal terms pages).

## Target Audience
**Target companies:** Small businesses, startups, and teams that own a domain and want email plus project/team operations in one place without per-seat pricing compounding as they hire.
**Decision-makers:** Founders, directors, operations leads, or partners paying for a multi-tool stack.
**Primary use case:** Run domain email, tasks, docs, chat, meetings, booking, invoicing, signing, and AI workflows from one connected workspace.
**Jobs to be done:**
- Stop paying per-person subscriptions for separate email, tasks, docs, booking, invoicing, and e-signing tools.
- Turn client or internal email directly into tracked tasks, docs, invoices, and meetings without copy-paste.
- Switch domain email safely with Domain Connect, live DNS checks, and ready-to-open desktop/mobile mail profiles.

## Positioning and Differentiation
**Key differentiators:**
- Per business, never per seat; free tier includes every core product area and free guest/client portal seats.
- Guided mail onboarding: Domain Connect support for compatible registrars, live DNS verification, and Apple Mail / Outlook / Thunderbird autoconfig profile downloads.
- Oceania-first data residency: workspace data stored in Oceania, app servers in Sydney, transparent sub-processor list on the Trust page, clear AUD billing (Fintex is not GST registered).
- AI that respects workspace permissions: Ask AI sidecar and inline Doc AI cite only accessible records, while agent inboxes require human approval by default.

## Brand Voice & Copy Guardrails
**Tone:** Plain, specific, calm, and honest. Say what the software does today and state limits openly.
**Avoid:** Hype superlatives, em or en dashes (`\u2013` / `\u2014`), invented user counts, or naming unverified customer logos.
**Words to use:** domain, per business, never per seat, live DNS check, Domain Connect, human approval, export everything.

## Conversion & Activation Metrics
**Homepage conversion flow:**
- Hero work-email form (`hero_signup_start`) -> `/signup?email=...` (`signup_page_view`) -> `workspace_created`.
- Equal-weight opt-in demo (`demo_start`) -> full-page sample workspace (no embedded `/app` iframe, keeping strict `frame-ancestors 'none'` security headers).
**Activation definition:** First email sent from own domain or test address (`mail_sent`) plus one cross-feature action (`task_created`, `doc_created`, `social_post_created`, or `invite_sent`) within 7 days of signup (`src/shared/marketing-funnel.ts`).
