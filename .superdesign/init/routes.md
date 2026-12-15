# Routes  -  Multies Web App (Form Studio & Lead CRM)

Framework: React 19 + React Router v7 + Tailwind CSS v4 (`src/web/App.tsx`).

## Key Routes

| Path | Layout | Entry Component | Summary |
|---|---|---|---|
| `/app/forms` | `AppLayout` | `src/web/pages/app/work/forms.tsx` | Forms directory, calm card grid, 1024px Create Form template gallery modal |
| `/app/forms/:id/edit` | `AppLayout` (target: immersive fullscreen studio) | `src/web/pages/app/work/forms/builder-v2/index.tsx` | Form Studio v2/v3: Build (Document / Slide), Logic DAG + Simulator, Connect (Integrations, Webhooks, Tracking), Results (Responses, Analytics, Insights), AI Copilot drawer, Share modal |
| `/f/:slug` | Public standalone | `src/web/pages/app/work/forms/unified-renderer.tsx` | Experience-mode public form renderer (One-at-a-time, Page, Chat, Keyboard shortcuts, Recall, Payments, Scheduler) |
| `/app/leads` | `AppLayout` | `src/web/pages/app/work/leads/lead-inbox.tsx` | Privyr-parity Lead Inbox, Quick Send, Activity/Details/Content panel, Dedupe Review, Power Dialer, Connect Sources |
| `/app/leads/sequences` | `AppLayout` | `src/web/pages/app/work/leads/sequences-actions.tsx` | Due Actions, Multi-step Follow-Up Sequences, Inbound Auto-Responder & WhatsApp Keyword Rules, WABA Broadcast Campaigns |
| `/app/contacts/content` | `AppLayout` | `src/web/pages/app/work/leads/content-library.tsx` | Sales Content Library: Folders, Message Templates, Tracked Files & PDFs, Personalized Micro-Pages, Sequences |
| `/app/leads/team` | `AppLayout` | `src/web/pages/app/work/leads/team-dashboard.tsx` | Revenue KPI: Median Speed-to-Lead, SLA Under 15m, Deals Won Value, Source-to-Revenue Funnel, Uncontacted Breaches, Rep Leaderboard |
