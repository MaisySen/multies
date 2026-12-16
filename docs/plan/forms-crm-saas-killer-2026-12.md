# Multies SaaS-Killer Master Blueprint: Forms + Phone-First Lead CRM

Date: 2026-12-14
Status: Approved Master Plan (v2)
Scope: Urgent Project/Task Delete Fix (0209) + Phases 0 to 5 (Migrations 0210 to 0212)
Target Benchmark: Full parity and architectural superiority over Typeform, Tally, and Privyr inside one workspace.

## 1. Executive Thesis

Small businesses currently stitch together three paid SaaS tools to run intake and sales follow-up:
1. Typeform (US$28 to US$379/mo) for conversational forms, branching logic, calculations, and brand themes.
2. Tally (free basic tier, US$29/mo Pro, US$89/mo Business) for document-style form authoring, Stripe Connect payments, webhook retries, and submission PDFs.
3. Privyr (US$25/user/mo plus US$0.10/lead distribution and paid WhatsApp add-ons) for phone-first lead capture from Meta/Instagram Lead Ads, WhatsApp quick outreach, follow-up sequences, and tracked PDF files.

Even after paying A$250 to A$600+ per month across these three vendors plus Zapier/Make glue, the customer still has no shared inbox, no booking calendar, no quotes or invoices, no e-sign contracts, no client portals, no multiplayer editing, and no AI approval queue.

Multies collapses all three categories into one platform backed by Cloudflare Workers, D1, R2, Durable Objects, Yjs, Stripe Connect, WhatsApp coexistence, native email hosting, MCP, and mobile apps. Every workspace starts on Free Forever with 1,000 form submissions/month, all 36 form blocks, unlimited leads, 3 follow-up sequences, 10 content templates, and full consent compliance at A$0.

---

## 2. Ten Super-Engines Architecture

The v2 blueprint organizes all Forms and Lead CRM work into 10 composable engines that share a single SQLite/D1 schema, shared Zod validation contracts, and unified event pipelines:

1. **Unified Form Schema and Deterministic Logic Engine (`FormDefinitionV2`)**:
   - 36 typed block kinds covering text, long text, email, phone (E.164), URL, number, currency, date, time, date range, dropdown, single choice, multi-choice, picture choice, rating, opinion scale, NPS, Likert/matrix, ranking, yes/no, checkbox/legal consent, file upload (R2 signed URLs), signature pad, Stripe Connect payment, scheduler/booking embed, hidden field, calculated variable, statement/welcome screen, thank-you/ending screen, page break, heading, paragraph, divider, image/video media, OTP email verification, and address/location.
   - Branching rules, jump logic, conditional visibility, arithmetic/scoring calculations, custom variables, recall tokens (`@field` / `@var`), and multi-outcome ending screens.
   - Authoritative server-side re-evaluation on submit so calculated prices, scores, and hidden fields cannot be tampered with in the browser.

2. **Hybrid 3-Mode Multiplayer Form Studio**:
   - **Doc Mode**: Slash-command (`/`) document-style block list with flat sibling options (`groupUuid`) and keyboard-first editing.
   - **Cinema / Typescale Mode**: Full-bleed conversational 1-question-at-a-time theme designer with live WCAG AA contrast guard, custom fonts, cover layouts, and instant preview.
   - **Logic DAG Simulator (`@xyflow/react`)**: Interactive directed acyclic graph of branches, scores, variables, and ending screens with step-through test playback and unreachable-node warnings.
   - **Live Yjs Multiplayer**: Real-time presence, concurrent block editing, draft vs published snapshots, 30/90-day version history, and 90-day Trash restore.

3. **Zero-Glue Post-Submit Action Graph**:
   - Replaces Zapier/Make glue with native atomic post-submit actions executed inside Multies:
     - Create or merge Lead in CRM (`C1/C2`) with source attribution and consent record (`C9`).
     - Book a calendar slot directly against Multies Bookings.
     - Generate a Quote or Invoice with line items derived from form calculations.
     - Launch an E-Sign Contract pre-filled with submission fields.
     - Provision a Client Portal invite and welcome email.
     - Append a typed row to a Multies Table or create a Task in a Project.
   - Durable webhook delivery with HMAC-SHA256 signing (enabled by default), 5-step retry ladder (5m, 30m, 1h, 6h, 1d), one-time owner failure notification email, and one-click replay.

4. **7-Mode Fast Form Distribution and Unified Code-Split Renderer**:
   - Unified renderer supporting Classic Page, Conversational 1-at-a-time, and Chat layouts from the same `FormDefinitionV2` JSON.
   - Sub-1s cold boot with zero ad pixels (compared to Typeform's 15 to 20s SPA boot carrying 13 tracking pixels).
   - Full keyboard parity (Enter, Tab, A/B/C choice hotkeys, arrow navigation), partial submission auto-save, RTL layout support, WebMCP manifest exposure, and WCAG 2.2 AA compliance.
   - 7 distribution modes: hosted link, inline embed, popup modal, slider drawer, popover widget, full-page embed via `/forms-embed.js` SDK, plus Email-Embedded Question 1 (interactive first question inside outbound email), QR code generator (`uqr`), dynamic OG preview cards, and custom form domains.

5. **Commerce, Documents, and 1-Click Competitor Migration**:
   - Stripe Connect payment block with 0% Multies platform fee, calculation-driven dynamic pricing, and full live + test mode card support.
   - Single-submission PDF generation (`pdf-lib`) with signed R2 download URLs, XLSX export (`write-excel-file`), customizable owner and respondent confirmation emails, and OTP email verification.
   - 1-Click Competitor Importer supporting Typeform JSON/URL import, Tally export import, CSV, Markdown, and PDF-to-form extraction.

6. **Phone-First Deterministic Lead Core (Privyr C1-C9 / I1-I11)**:
   - Nullable `contacts.email` with canonical `phone_e164` index so WhatsApp and phone leads never require fake placeholder emails.
   - Idempotent intake (`C1`), phone auto-merge + email review dedupe (`C2`), rule + round-robin assignment skipping off-duty reps with uncontacted SLA escalation (`C3`), append-only `ConsentRecord` with grant provenance and `supersedesConsentId` (`C9`), and append-only `TimelineEvent` ledger (`I1-I11`).
   - Direct link to `msg_conversations` for unified WhatsApp, SMS, and email history.

7. **Multi-Source Lead Capture Mesh**:
   - Native Multies Forms bridge, Meta/Instagram Lead Ads webhook ingestion, Smart Incoming Hooks with JSON path mapping, async WhatsApp message capture (zero synchronous D1 writes on the hot inbound path), Email AI lead parser (BYO AI), and CSV import with dry-run preview and dedupe report.

8. **Follow-Up Sequences (`C4`) and Trackable Content Heatmaps**:
   - Multi-step follow-up sequences (`FollowUpEnrollment`) with pinned pause/resume arithmetic (`I8`), automatic Stop-on-Reply across email and WhatsApp, and a unified Actions due queue.
   - Trackable Content Library (`/t/:token`) for PDFs (`pdfjs-dist`), decks, and landing pages with per-lead unique links, page-by-page dwell heatmaps, bot/preview user-agent filtering, "Viewing Now" live push alerts, and Recently Viewed Content feed.

9. **Omnichannel Outreach Composer (`C5`), 50-Lead Power Dialer, and AI SDR Co-Pilot**:
   - Idempotent `OutboundRequest` (`C5/I10`) with one-tap WhatsApp, SMS, Email, and Phone outreach using live merge tokens and template variables.
   - 50-Lead Power Dialer with disposition logging, next-step scheduling, and automatic timeline capture.
   - AI SDR Co-Pilot running on workspace BYO AI keys with strict human-in-the-loop 1-tap approval before any external message is sent.
   - Complete 5-surface Lead UI (`S1` Inbox, `S2` Lead Detail + Timeline, `S3` Actions/Sequences Queue, `S4` Content Library + Heatmaps, `S5` Team Speed-to-Lead Dashboard).

10. **Alerts, Flows, Revenue Command Center, Date-Pinned API v1, 25+ MCP Tools, and Mobile Parity**:
    - Instant push notifications for new leads, live content views, and due follow-ups, plus DST-safe daily digest.
    - CRM Flows triggers, actions, and ready-to-enable recipes.
    - Speed-to-Lead SLA analytics, Source-to-Revenue attribution funnel, MapLibre field sales route planner, and `crmVisibility` RBAC (`own`, `team`, `all`).
    - Date-pinned REST API v1 (`Multies-Version: YYYY-MM-DD`) with version-guarded `PATCH /blocks`, 25+ Forms and CRM MCP tools with explicit publish/delete safety confirmations, and full native iOS/Android mobile parity.

---

## 3. Founder Pricing Architecture and Entitlement Context (C8)

Multies keeps its core pricing promise: every business starts on Free Forever, every add-on is priced per workspace (never per seat), prices are in Australian dollars (AUD, no GST), and AI runs on Bring Your Own AI (BYO AI) keys plus free MCP access.

### 3.1 Plan and Pack Structure

| Tier / Pack | Price (AUD) | Billing Scope | Key Limits and Capabilities |
| :--- | :--- | :--- | :--- |
| **Free Forever (`starter`)** | A$0/mo | Per workspace | 1 domain, 3 mailboxes, 3 people, 3 GB shared storage, 1,000 form submissions/mo, **all 36 form blocks** (including Stripe Connect at 0% fee, file uploads, signatures, logic, calculations, PDF receipts), **unlimited CRM leads**, 3 active follow-up sequences, 10 trackable content templates, full GDPR/consent ledger (`C9`) free, 3 agent inboxes, 1,000 automation runs/mo, web + mobile apps, MCP access. |
| **Brand Pack (`brand_pack`)** | A$5/mo | Per workspace | Remove Multies branding on forms, portals, and tracked links; custom form/link domains; custom OG cards; advanced themes and custom fonts; 10,000 form submissions/mo; 90-day version history and extended retention controls. |
| **Leads Pack (`leads_pack`)** | A$5/mo | Per workspace | Unlimited follow-up sequences, unlimited trackable content templates and PDF heatmaps, Meta/IG Lead Ads native sync, round-robin + SLA escalation routing (`C3`), 50-Lead Power Dialer, Team Speed-to-Lead SLA dashboard, Source-to-Revenue funnel, and `crmVisibility` RBAC. |
| **Mailbox Pack (`mailboxes`)** | A$3/mo | Per workspace | Existing add-on: +5 mailboxes, +5 people (seats), +50 aliases. |
| **Storage Pack (`storage`)** | A$2/mo | Per workspace | Existing add-on: +20 GB shared storage (and per-mailbox cap increase). |
| **1-Click Team Growth Preset** | **A$15/mo** | Per workspace (8 people) | Bundles `mailboxes` (A$3, bringing team to 8 people) + `storage` (A$2, bringing storage to 23 GB) + `brand_pack` (A$5) + `leads_pack` (A$5) in one checkout click. Yearly billing: 10 months for 12 (A$150/yr, saving A$30/yr). |
| **Enterprise (`enterprise`)** | A$149/mo | Per workspace | Up to 250 domains, 1,000 seats, 5,000 GB storage, SSO, SCIM, enforced MFA, legal holds, audit exports, custom retention, and both `brand_pack` and `leads_pack` capabilities included at enterprise scale. |

### 3.2 EntitlementContext (C8) and Fair-Use Burst Buffer

- **Single Source of Truth (`EntitlementContext` C8)**: Every server route, background job, MCP tool, and UI gate reads from one typed `EntitlementContext` computed from `src/shared/plans.ts` and workspace add-ons. No hardcoded plan string checks or ad-hoc feature flags.
- **Soft Fair-Use Burst Buffer (25% / 7-Day Grace)**:
  - Crossing a monthly metered ceiling (such as 1,000 free form submissions/mo) NEVER drops live customer submissions or breaks a running campaign at submission #1,001.
  - Workspaces automatically receive a **25% burst allowance** (e.g., up to 1,250 submissions on Free) and a **7-day grace window** with clear owner notifications and an upgrade link.
  - Only after both the burst buffer and grace window expire does soft throttling apply (new submissions are still accepted into a held buffer for 7 days rather than silently lost, or the workspace upgrades cleanly).
- **Compliance Always Free**: Consent recording (`ConsentRecord`), opt-out enforcement, data export, and deletion compliance are NEVER paywalled.
- **No Trial-Mode Publish Ambush**: Unlike Typeform (which lets users build with paid blocks and blocks publishing at the finish line), Multies makes all 36 blocks free to publish on day one. Any paid pack feature (`brand_pack` or `leads_pack`) is clearly badged before configuration and never holds a draft hostage.

### 3.3 Competitive Cost Comparison (8-Person Team)

| Stack | Monthly Cost (AUD equiv.) | What Is Still Missing |
| :--- | :--- | :--- |
| Typeform Plus/Business + Tally Pro + Privyr (8 seats) + Zapier | ~A$420 to A$650/mo | Still no email hosting, chat, tasks, bookings, invoices, contracts, portals, or MCP. |
| **Multies Team Growth Preset (8 people)** | **A$15/mo** | Nothing. Includes custom-domain email, chat, tasks, docs, forms, lead CRM, bookings, invoices, contracts, portals, mobile apps, and MCP. |

---

## 4. Phased Delivery Plan and Verification Gates

### Urgent Fix Track (Migration 0209)
Goal: Resolve critical Project and Task deletion gaps, orphaned subtasks, and stale counters before Phase 0 ships.
- **Task 1.1**: Update `updateTask` and `bulkUpdateTasks` so moving a parent task to another project atomically moves all descendant subtasks along with it.
- **Task 1.2**: Author Migration `0209` to repair any existing orphaned subtasks whose `project_id` disagrees with their parent and recompute `project_status_counts`.
- **Task 1.3**: Add Delete Project, Archive Project, and direct Delete Task actions across sidebar, project header, task dialog, and mobile views with safe confirmation.
- **Gate**: Zero orphaned subtasks in D1, accurate `project_status_counts` after move/delete, and full UI + unit test pass.

### Phase 0: Pricing Architecture (C8), Flag Consolidation, and 14 Audit Bug Fixes
- **Task 2.1**: Implement `brand_pack` (A$5/mo), `leads_pack` (A$5/mo), 1-click Team Growth Preset (A$15/mo for 8 people), `EntitlementContext` (C8), and 25% / 7-day soft fair-use burst buffer in `src/shared/plans.ts` and billing routes.
- **Task 2.2**: Graduate already-shipped Forms and CRM feature flags, remove the legacy `vv8k` hack and dead Turnstile code paths, and fix 9 audited Forms bugs (validation, submission counting, slug collisions, field ordering, error states, and response exports).
- **Task 2.3**: Unify CRM helper modules, fix incoming-hook `409` duplicate race condition, repair `helpdesk.addToContacts`, and establish one canonical contact timeline writer.
- **Gate**: `npm run check` green, billing unit tests verify C8 burst math, and all 14 audit bugs covered by regression tests.

### Phase 1: Forms Engine v2 Core (Migration 0210)
- **Task 3.1**: Migration `0210` and `FormDefinitionV2`: 36 blocks, branching/jump logic, calculations, variables, recall tokens, multi-outcome endings, and authoritative server-side re-evaluation on submit.
- **Task 3.2**: Draft vs published versioning, 30/90-day version history, 90-day Trash soft delete + restore, retention purge job, and durable HMAC-SHA256 webhook delivery with 5-step retry ladder (5m, 30m, 1h, 6h, 1d), one-time owner failure email, and replay endpoint.
- **Task 3.3**: Single-submission PDF generation (`pdf-lib`) with signed R2 URLs, XLSX export (`write-excel-file`), owner/respondent notification emails, and OTP email verification block.
- **Task 3.4**: Zero-glue Post-Submit Action Graph (Lead, Booking, Quote/Invoice, E-Sign Contract, Client Portal, Table row, Task) with idempotent execution logs.
- **Task 3.5**: Stripe Connect 0% platform fee payment block (live + test mode cards, calculation-driven amount) and 1-Click Competitor Importer (Typeform, Tally, CSV, Markdown, PDF).
- **Gate**: Deterministic logic engine test suite, webhook retry state machine tests, Stripe Connect test-mode integration test, and PDF/XLSX export verification.

### Phase 2: Unified Forms Renderer, 7 Distribution Modes, and Hybrid Multiplayer Studio
- **Task 4.1**: Code-split unified renderer supporting Page, 1-at-a-time Conversational, and Chat modes; total keyboard parity; recall interpolation; partial submission auto-save; RTL support; WebMCP metadata; and WCAG 2.2 AA audit pass.
- **Task 4.2**: 6-mode `/forms-embed.js` SDK (inline, popup, slider, popover, full-page, button trigger), Email-Embedded Question 1, QR codes, OG social cards, and custom form domains.
- **Task 4.3**: Hybrid 3-mode Form Studio: Doc mode (`/` slash menu + flat `groupUuid` options), Cinema/Typescale designer with WCAG contrast guard, `@xyflow/react` Logic DAG Simulator, and live Yjs multiplayer presence.
- **Gate**: Lighthouse performance >= 95 on public form route, `@axe-core/playwright` zero AA violations, embed SDK E2E suite across all 6 modes, and Yjs concurrent edit test.

### Phase 3: Phone-First CRM and Deterministic Lead Core (Migration 0211)
- **Task 5.1**: Migration `0211`: nullable `contacts.email`, indexed `phone_e164`, lead status/stage lifecycle, lead groups, typed custom fields, and `msg_conversations` foreign link.
- **Task 5.2**: Deterministic Lead Engine implementing Privyr parity contracts: idempotent intake (`C1`), phone auto-merge + email review dedupe (`C2`), rule + round-robin routing skipping off-duty reps + uncontacted escalation (`C3`), append-only `ConsentRecord` with grant provenance and `supersedesConsentId` (`C9`), and append-only `TimelineEvent`.
- **Task 5.3**: Multi-source lead adapters: Multies Forms bridge, Meta/IG Lead Ads webhook adapter, Smart Hooks, async WhatsApp capture (zero synchronous D1 writes on inbound webhook hot path), Email AI lead parser, and CSV dry-run importer.
- **Gate**: Zero-email phone lead CRUD tests, idempotency + dedupe + round-robin + consent invariant tests, and zero synchronous D1 write assertion on WhatsApp inbound path.

### Phase 4: Sequences (C4), Tracked PDF Heatmaps, Omnichannel Composer (C5), AI Co-Pilot, and UI S1-S5
- **Task 6.1**: Migration `0212` and Follow-up Sequences (`C4/I8`): `FollowUpEnrollment` with pinned pause/resume arithmetic, Stop-on-Reply detection, and unified Actions tab.
- **Task 6.2**: Trackable Content Library and PDF page-dwell heatmaps (`/t/:token`, `pdfjs-dist` viewer, bot/prefetch filter, "Viewing Now" push alert, Recently Viewed Content).
- **Task 6.3**: Omnichannel Outreach Composer (`C5/I10` idempotent `OutboundRequest`), 50-Lead Power Dialer, AI SDR Co-Pilot with 1-tap human approval, and Lead CRM UI surfaces `S1` to `S5`.
- **Task 6.4**: Privyr deterministic offline verification suite `T1` through `T13` running with `MockClock`, `MockChannel`, and poisoned global `fetch` to prove 100% deterministic offline behavior.
- **Gate**: All 13 deterministic traces (`T1-T13`) passing offline, PDF heatmap dwell accuracy tests, and UI Playwright coverage for `S1-S5`.

### Phase 5: Instant Alerts, Flows, Revenue Command Center, Date-Pinned API v1, 25+ MCP Tools, and Mobile Parity
- **Task 7.1**: Instant push alerts (new lead, live view, due action), DST-safe daily digest scheduler, and CRM Flows triggers/actions/recipes.
- **Task 7.2**: Speed-to-Lead SLA dashboard, Source-to-Revenue attribution funnel, MapLibre field sales route planner, and `crmVisibility` RBAC (`own`, `team`, `all`).
- **Task 7.3**: Date-pinned REST API v1 (`Multies-Version`), version-guarded non-destructive `PATCH /blocks`, and 25+ Forms and CRM MCP tools with explicit publish/delete safety confirmations.
- **Task 7.4**: Native Mobile Lead Inbox, 1-Tap Outreach Composer, Power Dialer, Deal creation, and push notification deep-links.
- **Gate**: OpenAPI schema parity, MCP safety confirmation tests, RBAC isolation tests, DST boundary tests, and mobile E2E smoke suite.

---

## 5. Competitor Research Synthesis

### 5.1 Typeform Standards and Weaknesses

**Standards we match or exceed:**
- 24+ interactive question types plus layout screens (Multies delivers 36 blocks).
- Conversational 1-question-at-a-time renderer with smooth keyboard transitions (`Enter`, letter shortcuts `A/B/C`, arrow keys).
- Visual DAG logic builder with branching, calculations, scoring, variables, recall piping, and multi-outcome ending screens.
- 6 embed modes (standard inline, full-page, popup, slider, popover, side-tab) backed by a lightweight embed SDK.
- Rich theming, custom typography, partial response capture, drop-off funnel analytics, and WebMCP discoverability.

**Weaknesses we eliminate:**
- Punitive free tier capped at 10 responses/month (Multies gives 1,000/month free forever).
- Steep SaaS pricing from US$28 to US$379/month per tier.
- Heavy 15 to 20 second SPA boot carrying 13 third-party ad and telemetry pixels (Multies renders clean, code-split, zero-pixel forms in under 1 second).
- Trial-mode publish ambush: lets users add paid blocks while editing, then locks publishing behind an upgrade wall.
- Siloed tool: no email hosting, no WhatsApp, no invoicing, no e-sign contracts, no client portals, and no lead CRM.

### 5.2 Tally Standards and Weaknesses

**Standards we match or exceed:**
- Document-style flat block editor with `/` slash commands and sibling choice options linked by `groupUuid`.
- 40+ block variations mapped cleanly into Multies's 36 typed blocks plus rich layout/media primitives.
- Draft vs published separation, 30/90-day version history, and 90-day Trash recovery.
- Stripe Connect payments with 0% platform fee and calculation-driven dynamic prices.
- Single-submission PDF generation with signed download URLs.
- HMAC-SHA256 signed webhooks with a 5-step retry ladder (5m, 30m, 1h, 6h, 1d), one-time owner failure alert email, and manual replay.
- Date-pinned API versioning, cursor pagination, and MCP tooling that respects publish asymmetry (agents can draft safely without silently pushing breaking changes live).

**Weaknesses we eliminate:**
- No native mobile app.
- No live multiplayer collaboration (Multies ships Yjs live co-editing).
- Unscoped API keys (Multies uses granular scoped tokens and RBAC).
- Webhook HMAC signing off by default (Multies enables HMAC signing by default).
- Destructive `PATCH /blocks` that risks wiping concurrent edits (Multies enforces version-guarded optimistic concurrency on `PATCH /blocks`).
- US$89/month retention gate (Multies includes fair retention and compliance free, with extended controls in `brand_pack` at A$5/mo).
- No Stripe test-card flow inside form builder preview (Multies supports both live and test mode Stripe Connect cards).

### 5.3 Privyr Standards, Deterministic Contracts (C1-C9), Invariants (I1-I11), Traces (T1-T13), and Weaknesses

**Standards we match or exceed:**
- Phone-first lead engagement CRM built for mobile and WhatsApp-heavy sales teams.
- 18+ lead sources (Meta/Instagram Lead Ads, webhooks, web forms, WhatsApp inbound, email parsing, CSV).
- Instant lead alerts, per-lead tracked files and pages with "Recently Viewed Content" feed, Team Speed-to-Lead dashboard, source conversion funnel, and native mobile app.

**Deterministic Vertical Slice Contracts (`C1` to `C9`):**
- **C1 (Idempotent Intake)**: Every inbound lead event carries a deterministic `(source, externalEventId)` idempotency key so webhook retries never create duplicate leads or duplicate timeline entries.
- **C2 (Dedupe and Merge)**: Exact E.164 phone match auto-merges into the canonical lead without losing source history; email-only collision without matching phone queues a safe review merge suggestion rather than silently overwriting phone owners.
- **C3 (Routing, Duty, and Escalation)**: Rule-based plus round-robin assignment skips off-duty reps, respects workspace schedules, and triggers deterministic uncontacted SLA escalation when first response times out.
- **C4 (Follow-Up Sequences)**: `FollowUpEnrollment` records due timestamps using pinned pause/resume arithmetic so pausing for `N` seconds shifts remaining steps by exact elapsed pause time; any inbound lead reply triggers automatic Stop-on-Reply.
- **C5 (Idempotent Outbound Delivery)**: Every WhatsApp, SMS, or Email send creates an `OutboundRequest` keyed by `(enrollmentId, stepIndex)` or explicit client idempotency key so retries never double-message a prospect.
- **C6 (Tracked Content Events)**: Per-lead share tokens (`/t/:token`) record page-level dwell sessions while filtering known preview bots and link unfurlers.
- **C7 (Append-Only Timeline)**: Every intake, merge, assignment, escalation, outreach, reply, view, and consent change appends an immutable `TimelineEvent`.
- **C8 (EntitlementContext)**: Unified workspace entitlement check with 25% / 7-day soft fair-use burst buffer and zero paywalls on compliance.
- **C9 (Consent Ledger)**: Append-only `ConsentRecord` capturing channel, status (`granted`, `revoked`), grant provenance (form submission ID, IP/UA hash, timestamp, legal text version), and `supersedesConsentId` chaining.

**Core System Invariants (`I1` to `I11`):**
- **I1**: No duplicate lead created for repeated `(source, externalEventId)`.
- **I2**: Canonical `phone_e164` is unique per workspace among active non-merged leads; `contacts.email` is nullable.
- **I3**: Merging never deletes historical `TimelineEvent` or `ConsentRecord` rows; all history re-parents cleanly to the surviving lead.
- **I4**: Off-duty reps never receive round-robin assignments while on-duty reps exist.
- **I5**: Uncontacted escalation fires at most once per escalation tier per lead assignment cycle.
- **I6**: `ConsentRecord` rows are strictly append-only; revocation supersedes prior grants via `supersedesConsentId` and blocks automated outreach immediately.
- **I7**: Inbound hot paths (especially WhatsApp webhooks) perform zero synchronous D1 writes before ack/queue handoff.
- **I8**: Sequence pause/resume arithmetic is monotonic and pinned to `MockClock` / server UTC timestamps; paused enrollments emit zero sends.
- **I9**: Any inbound reply from a lead transitions active enrollments with `stopOnReply=true` to `stopped_replied` atomically.
- **I10**: `OutboundRequest` idempotency guarantees at-most-once external channel dispatch per logical send key.
- **I11**: `TimelineEvent` ordering is strictly append-only and deterministic for audit and UI replay.

**Deterministic Offline Verification Traces (`T1` to `T13`):**
All 13 traces execute offline in Vitest with `MockClock`, `MockChannel`, and poisoned `globalThis.fetch`:
- **T1**: Duplicate webhook intake replays idempotently (`C1`, `I1`).
- **T2**: Phone-only lead creation with null email and E.164 normalization (`I2`).
- **T3**: Phone auto-merge preserves timeline, sources, and consent records (`C2`, `I3`).
- **T4**: Email-only collision queues review merge without silent overwrite (`C2`).
- **T5**: Rule + round-robin routing skips off-duty rep and assigns next available rep (`C3`, `I4`).
- **T6**: Uncontacted lead triggers SLA escalation after deadline and does not double-escalate (`C3`, `I5`).
- **T7**: Consent grant -> outreach allowed -> consent revocation (`supersedesConsentId`) -> automated outreach blocked (`C9`, `I6`).
- **T8**: Sequence enrollment fires step 1, pauses for 4 hours, resumes, and shifts step 2 by exact 4-hour delta (`C4`, `I8`).
- **T9**: Lead reply mid-sequence immediately triggers Stop-on-Reply (`C4`, `I9`).
- **T10**: Outbound channel retry with same idempotency key dispatches exactly once (`C5`, `I10`).
- **T11**: Tracked PDF viewer logs per-page dwell and ignores bot/unfurler user agents (`C6`).
- **T12**: Free-tier burst buffer allows +25% overage during 7-day grace window without dropping leads/submissions (`C8`).
- **T13**: End-to-end Form Submit -> Action Graph -> Lead Intake -> Consent -> Assignment -> Sequence -> Tracked PDF View -> Reply -> Complete Append-Only Timeline (`I11`).

**Privyr Weaknesses we eliminate:**
- Free tier caps visibility to only the 1 most-recent lead (Multies offers unlimited leads free forever).
- US$0.10/lead distribution fees and paid WhatsApp add-ons (Multies charges A$0 per lead and includes WhatsApp coexistence).
- "View on Phone" web dead-ends where desktop users cannot finish outreach (Multies gives full omnichannel parity on both web and native mobile).
- Missing ecosystem: no conversational forms, no hosted email, no contracts, no quotes/invoices, no client portals, and no AI approval queue.
