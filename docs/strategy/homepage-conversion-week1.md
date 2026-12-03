# Homepage conversion: Week 1 checklist

Prepared 3 December 2026. Design frozen: copy, CTAs, proof, law, and measurement only.

## Shipped in code

- [x] Product marketing context: `.agents/product-marketing.md`
- [x] Hero: who / what / price, email field -> `/signup?email=`, Start free, equal-weight demo button
- [x] Short proof strip (free / per business / keep your domain)
- [x] Stack maths led by Multies Free A$0 (not a misleading A$36 "total")
- [x] Hero product surface: guided shot explorer (tabs + real screenshots); live demo opt-in full page only with sample-data banner (no homepage iframe, strict `/app` CSP preserved)
- [x] FAQ short; self-serve switch with Domain Connect + autoconfig profile downloads; Get the app section preserved
- [x] Feature catalogue and multi-screenshot sections removed from homepage
- [x] Remove "excluding GST" from public pricing; Terms section 4 updated (Fintex not GST registered)
- [x] Marketing funnel beacons: `homepage_view`, `hero_signup_start`, `demo_start`, `signup_page_view`, `workspace_created`
- [x] Activation definition documented in `src/shared/marketing-funnel.ts` (uses existing `mail_sent` + cross-feature product actions)
- [x] Sitemap `lastmod` refreshed to 2026-12-03
- [x] Trust residency check date refreshed to 3 December 2026

## Bidur / ops (cannot be done from the repo alone)

- [ ] Google Search Console: verify `multies.si`, submit `https://multies.si/sitemap.xml`, request indexing for `/`, `/pricing`, `/features`, `/trust`
- [ ] Confirm robots.txt and meta robots are not blocking (repo `public/robots.txt` already allows `/`)
- [x] Re-run `scripts/build-llms.ts` so `llms.generated.ts` picks up AUD pricing wording
- [ ] Send the three beachhead emails below from the founder address
- [ ] Confirm ANALYTICS_PH + PostHog secrets are on in production so funnel events land

## Funnel events (report weekly)

| Event | When | Where |
|-------|------|--------|
| `homepage_view` | Landing mounts | `landing.tsx` |
| `hero_signup_start` | Hero email submit or footer Start free | `landing.tsx` |
| `demo_start` | Live demo button | `landing.tsx` |
| `signup_page_view` | `/signup` mounts | `auth.tsx` |
| `workspace_created` | Local email/password signup completes | `auth.tsx` |
| Activation | `mail_sent` + one of `task_created`, `doc_created`, `social_post_created`, `invite_sent` within 7 days | Product analytics actions |

North Star: activated workspaces / homepage visits, by signup cohort.

## Beachhead emails (founder sends)

To: JD Scott + Co; Independent Wealth Advice; Equil Advisory
Subject: White-glove mail move for your firm (Multies)

```
Hi {name},

I'm Bidur, founder of Multies (multies.si). We built one workspace for small Sydney practices: mail on your own domain, with tasks, invoices and signing in the same place. Free for three people, priced per business never per seat.

We're hand-migrating our first ten firms. That means we set up DNS, import mail, build your invoice template, and send the first invoice with you on a 30-minute call. In return we ask for an honest quote and logo permission when you're happy.

If useful, reply with a couple of times that work this week (Sydney), or book via https://multies.si/contact?topic=migration

Bidur
Fintex Australia Pty Ltd
```

## Evidence file (stack maths)

Keep dated screenshots or PDFs of competitor AU pricing pages (checked 29 November 2026) able to answer a substantiation notice in 21 days. Re-check before any public launch and quarterly.
