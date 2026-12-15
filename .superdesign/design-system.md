# Multies  -  Warm Editorial Studio & Lead CRM Design System

## 1. Product Context & JTBD
Multies is an all-in-one business workspace combining Mail, Chat, Tasks, Docs, Forms (Typeform + Tally parity), and Phone-First Lead CRM (Privyr parity).
- **Form Studio (`/app/forms/:id/edit`)**: Creators build, style, branch, connect, and publish high-converting conversational & document forms. It must feel as effortless and calm as **Tally + Notion** in Document mode and as tactile and publish-ready as **Typeform + Linear** in Slide/Stage mode.
- **Lead CRM (`/app/leads`, `Follow-Ups`, `Sales Content`, `Revenue KPI`)**: Sales reps respond to inbound leads in seconds via WhatsApp/Call/Email, run follow-up sequences, share tracked brochures, and monitor speed-to-lead SLAs without dashboard bloat.

## 2. Visual Direction  -  Warm Editorial Craft (Synthesizing `impeccable`, `design-craft-systems`, `design-motion-references`, `ui-ux-pro-max`, `motion-ui-libraries`)

### Palette (Light Primary + Dark Parity, Strict WCAG AA >= 4.5:1)
- **Studio Alabaster Canvas**: `#FAF9F6` (outer studio ground & calm chrome)
- **Pure Editorial Paper**: `#FFFFFF` (active writing surface / hero form stage)
- **Warm Stone Tonal Rail**: `#F3F1EC` (collapsible side rails  -  distinct calm depth without harsh borders)
- **Warm Hover / Tinted Fill**: `#EBE8E1` / `#EFECE5`
- **Deep Obsidian Ink (Primary Text & Primary CTA)**: `#141518` (white `#FFFFFF` text on obsidian primary buttons)
- **Muted Stone Ink (Secondary Text)**: `#575960`
- **Subtle Ink (Metadata / Placeholders)**: `#767880`
- **Hairline Dividers**: `rgba(20, 21, 24, 0.08)` (strong: `rgba(20, 21, 24, 0.14)`)
- **Restrained Focus & Selection Accent**: Cobalt `#2563EB` (`rgba(37, 99, 235, 0.10)` soft wash) and Brushed Champagne Gold `#B58414` for active highlights only  -  never candy-colored badges or neon borders.
- **Semantic Status Only**: Success `#17692C` (`rgba(36, 138, 61, 0.10)`), Warning `#9A5B13` (`rgba(217, 119, 6, 0.12)`), Danger `#B42318` (`rgba(217, 45, 32, 0.10)`).

### Typography
- **Font Family**: `"Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif` (one crisp sans family for studio UI; optional editorial serif `"Georgia"` / `"Newsreader"` previewed only inside form themes).
- **Mono**: `ui-monospace, "SF Mono", "JetBrains Mono", monospace` (strictly for tokens, recall keys, webhooks, codes).
- **Scale & Tracking**:
  - Form Document Title: `36px` / `1.15` line-height / `700` weight / `-0.03em` tracking  -  MUST auto-wrap cleanly, NEVER truncate with ellipsis.
  - Form Description: `15px` / `1.6` line-height / `400` / `#575960`.
  - Question Headline: `16px` / `1.4` / `600` / `#141518`.
  - Choice Option / Input Text: `14px` / `1.45` / `400` / `#141518`.
  - Studio Chrome / Tabs / Buttons: `13px` / `500` weight.
  - Numbers & Counts: `font-variant-numeric: tabular-nums`.

### Concentric Geometry, Surfaces & Restrained Liquid Glass
- **Concentric Radii**: `r_inner = max(0, r_outer - padding)` (e.g., `20px` outer stage -> `12px` inner blocks -> `8px` controls; `16px` floating rails -> `10px` inner rows; `9999px` floating dock pills).
- **Declare Elevation Once**: Either a `1px` hairline border OR a soft ambient contact shadow (`0 1px 2px rgba(20,21,24,0.04), 0 8px 24px -8px rgba(20,21,24,0.08)`), NEVER heavy borders + heavy shadows, and **NEVER nested bordered cards inside bordered cards**.
- **Restrained Frosted Liquid Glass**: Reserved EXCLUSIVELY for floating navigation capsules (the bottom-center `Document | Slide` canvas dock and floating top capsules): `background: rgba(255, 255, 255, 0.86); backdrop-filter: blur(16px); border: 1px solid rgba(20, 21, 24, 0.08); box-shadow: 0 8px 28px -6px rgba(20, 21, 24, 0.14)`. Reading surfaces stay calm opaque paper.

### Motion Choreography
- `160ms cubic-bezier(0.22, 1, 0.36, 1)` for tab switches, hover tints, toggles, and focus rings.
- `240ms cubic-bezier(0.32, 0.72, 0, 1)` for drawers, modals, and floating dock transitions.
- Full `prefers-reduced-motion` support.

## 3. Non-Negotiable Anti-Slop Rules
1. **Dedicated Full-Viewport Form Studio (`100vw × 100vh`)**: Zero outer Multies icon rail, zero Docs sidebar, zero global Search/+Create topbar, zero 3rd sub-toolbar inside `/app/forms/:id/edit`.
2. **Single Calm `52px` Studio Bar**: Left = Multies Brand Asset logo + `←` + editable form title + quiet status dot; Center = `Build | Logic | Connect | Results`; Right = Inspector toggle, AI Copilot, Preview, Share, ONE obsidian `Publish` button, overflow `•••`.
3. **Frameless Editorial Document Canvas**: Zero `180px` blank cover voids, zero 3px top accent stripes, zero harsh blue selection rectangles, zero boxed grey borders around choice options, zero permanently visible `×` buttons, zero raw HTML checkboxes on the canvas.
4. **Zero-Redundancy 3-Tab Inspector (`Question | Design | Comments`)**: Never repeat Question Label or Description inputs already editable inline on the canvas. Tuck `Placeholder` and `Recall key` inside a collapsed `Advanced` disclosure. Integrate the live WCAG 2.2 AA Contrast check cleanly inside `Design` alongside visual Theme Swatch Cards.
5. **Clean Logic DAG & Results**: No blank minimap covering nodes, no React Flow watermark, full-height dotted canvas + docked `Rules | Simulator | Outcomes` side panel; accurate `0%` completion rate when responses are `0`.
6. **Calm Lead CRM**: Single active sidebar item (`end: true`), consistent metric counts, elevated clean settings cards with Switches (no loose grey-on-grey inputs or raw checkboxes), single primary CTA per empty state.
