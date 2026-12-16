/** W1: lightweight area summaries for Marketing nav, footer, seo-meta and Landing without importing full area feature copy. */
export interface AreaSummary {
  slug: string;
  name: string;
  line: string;
  title: string;
  description: string;
}

export const AREA_SUMMARIES: readonly AreaSummary[] = [
  { slug: "mail", name: "Mail", line: "Mailboxes and aliases on your own domain, guided Domain Connect setup, live DNS checks, and a shared inbox.", title: "Email on your own domain | Multies", description: "Mailboxes and aliases on the domain you own, a shared team inbox with helpdesk mode, live DNS checks, newsletters and mail archive. Free to start." },
  { slug: "tasks", name: "Tasks and projects", line: "Boards, lists, calendar and timeline, with My Day, time tracking and automations.", title: "Tasks and projects | Multies", description: "Turn any email into a task. Boards, lists, calendar and timeline, custom fields, My Day time blocking, time tracking, goals, automations and dashboards." },
  { slug: "chat", name: "Chat", line: "Channels, direct messages and threads beside your mail and tasks.", title: "Team chat | Multies", description: "Channels, direct messages and threads with mentions and files, topics, announcements and votes, beside your mail and tasks." },
  { slug: "docs", name: "Docs", line: "Docs with inline AI drafting, verified wikis, relational tables, diagrams, whiteboards, and a help center.", title: "Docs, whiteboards and a help center | Multies", description: "Write docs together, draw diagrams and whiteboards, present, publish a public help center, use contract templates and ask questions across your workspace." },
  { slug: "files", name: "Files", line: "A shared drive with folders, previews, a brand library and safe sharing.", title: "Files and secure sharing | Multies", description: "A shared drive with folders, versions and previews, office files you edit in the browser, a brand library, file request links, expiring shares and PDF tools." },
  { slug: "meetings", name: "Meetings", line: "Video meetings from any thread, task or chat, with floating call controls, waiting lobbies, and local recording.", title: "Video meetings | Multies", description: "Start a video meeting from an email, a task or a contact. Guests join in the browser, invites go from your own address, and meetings can be recorded." },
  { slug: "booking", name: "Booking", line: "Booking pages, rooms and desks, time polls and events with tickets.", title: "Booking pages, rooms and events | Multies", description: "Booking pages for clients, rooms, desks, vehicles and equipment with rules, time polls guests answer without an account, and free events with tickets and a waitlist." },
  { slug: "contacts", name: "Contacts and CRM", line: "Phone first lead inbox, follow up sequences, tracked brochures, deal pipelines and client portals.", title: "Contacts and Lead CRM | Multies", description: "Capture leads by phone or email with automatic deduplication, duty routing, multi channel follow up sequences, tracked PDF page dwell alerts, a 50 lead power dialer and client portals." },
  { slug: "invoices", name: "Invoices and quotes", line: "Quotes and Australian tax invoices with GST, links to pay and reports.", title: "Invoices and quotes | Multies", description: "Make quotes and Australian tax invoices with GST worked out, send a link with a PDF and how to pay, record part payments, and see aged and GST reports." },
  { slug: "sign", name: "Sign and forms", line: "36 block Forms Studio with logic graphs, embeds and payments, plus sealed document signing.", title: "E-signing and Forms Studio | Multies", description: "Build branded 36 block forms with visual logic graphs, live team coediting, six embed modes and post submit actions, plus sealed document signing with email codes." },
  { slug: "social", name: "Social", line: "Plan, approve and post to your social accounts, and answer comments in one place.", title: "Social posts and inbox | Multies", description: "Plan posts on a calendar, get drafts approved, keep images in a media library, answer comments in one inbox and see how posts did." },
  { slug: "agents", name: "AI agents", line: "Inboxes for AI agents, with a person approving what they send.", title: "AI agents with human approval | Multies", description: "Give each AI agent its own address on your domain. A person approves what agents send, with daily caps and an audit log. Connect any AI through MCP, free." },
];
