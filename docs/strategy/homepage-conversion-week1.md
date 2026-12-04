# Homepage Conversion: Week 1 Checklist

Prepared 3 December 2026. Reconciled with Multies' full product positioning, Waves K1 and M6-M10 capabilities, and strict `/app` CSP boundaries.

## Shipped in code

- [x] Product marketing context adapted to Multies' broad small-business and startup audience: `.agents/product-marketing.md`
- [x] Hero: `One workspace for your team.`, direct work-email field -> `/signup?email=`, Start free, equal-weight live demo button, compact mobile height above the fold
- [x] Guided 6-tab shot explorer (`src/web/components/live-product.tsx`: Mail, Tasks, Docs, Meetings, Invoices, AI agents) with Desktop/Phone framing and opt-in full-page demo launch (strict `/app` `frame-ancestors 'none'` preserved)
- [x] Proof strip + restored full-product discovery: `<AreaGrid />`, 4 deep-dive capability pillars (`#mail`, `#work`, `#business`, `#agents`), Oceania Trust section, 4-step switching guide (with Domain Connect + autoconfig profiles + `/contact?topic=migration`), dated A$0 Stack Maths comparison (`tabIndex={0}` accessible scroll region), Pricing cards, comprehensive FAQ, and `<GetTheApp />`
- [x] Updated pricing/GST clarity ("Prices in AUD. The price is the price.", Terms section 4 updated for non-GST registration, `LAUNCH30` expiry and eligibility published)
- [x] Cookieless marketing funnel beacons (`POST /api/marketing/funnel`): `homepage_view`, `hero_signup_start`, `demo_start`, `signup_page_view`, `workspace_created`
- [x] Activation definition documented in `src/shared/marketing-funnel.ts` (`mail_sent` + cross-feature product action within 7 days)
- [x] Sitemap `lastmod`, Trust check date, and Residency check date refreshed to 3 December 2026; `llms.generated.ts` rebuilt

## Ops Checklist (outside the repo)

- [ ] Google Search Console: verify `multies.si`, submit `https://multies.si/sitemap.xml`, request indexing for `/`, `/pricing`, `/features`, `/trust`
- [ ] Confirm `robots.txt` and meta robots match production rules
- [x] Confirm `ANALYTICS_PH` and PostHog secrets are configured in production so `/api/marketing/funnel` events record (US Cloud `Multies` project `789654` and production `POSTHOG_KEY` secret configured; events begin recording in US Cloud once `wrangler.toml` `POSTHOG_HOST` deploys)
- [ ] Keep dated screenshots or PDFs of competitor pricing pages listed in `STACK_MATHS_ROWS` (checked 29 November 2026) and re-check quarterly

## Funnel Events

| Event | When | Where |
|-------|------|-------|
| `homepage_view` | Landing mounts | `src/web/pages/landing.tsx` |
| `hero_signup_start` | Hero email submit or footer Start free | `src/web/pages/landing.tsx` |
| `demo_start` | Live demo button | `src/web/pages/landing.tsx` |
| `signup_page_view` | `/signup` mounts | `src/web/pages/auth.tsx` |
| `workspace_created` | Local email/password signup completes | `src/web/pages/auth.tsx` |
| Activation | `mail_sent` + one of `task_created`, `doc_created`, `social_post_created`, `invite_sent` within 7 days | Product analytics actions |
