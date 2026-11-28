/** W1: lightweight area summaries for Marketing nav, footer, seo-meta and Landing without importing full area feature copy. */
export interface AreaSummary {
  slug: string;
  name: string;
  line: string;
  title: string;
  description: string;
}

export const AREA_SUMMARIES: readonly AreaSummary[] = [
  { slug: "mail", name: "Mail", line: "Mailboxes and aliases on your own domain, a shared team inbox and live DNS checks.", title: "Email on your own domain | Multies", description: "Mailboxes and aliases on the domain you own, a shared team inbox with helpdesk mode, live DNS checks, newsletters and mail archive. Free to start." },
  { slug: "tasks", name: "Tasks and projects", line: "Boards, lists, calendar and timeline, with My Day, time tracking and automations.", title: "Tasks and projects | Multies", description: "Turn any email into a task. Boards, lists, calendar and timeline, custom fields, My Day time blocking, time tracking, goals, automations and dashboards." },
  { slug: "chat", name: "Team chat", line: "Channels, direct messages, voice and video calls with AI transcripts.", title: "Team chat and meetings | Multies", description: "Team channels, direct messages, emoji reactions and threads alongside email and tasks, plus voice and video meetings with optional AI transcripts." },
  { slug: "docs", name: "Docs and sites", line: "Nested pages, live co editing, diagrams, whiteboards, help centers and blogs.", title: "Docs, wikis, diagrams and sites | Multies", description: "Live co edited docs, nested wikis, diagrams and whiteboards, plus public sites, blogs, learning hubs, help centers and a saved link library." },
  { slug: "files", name: "Files and signing", line: "Team folders, live document editing, smart naming and sealed e signing.", title: "Files, smart inbox and e signing | Multies", description: "Shared files, browser editing for Word, spreadsheet and presentation files, smart naming rules, expiring share links and legally compliant e signing." },
  { slug: "meetings", name: "Booking and events", line: "Scheduling links, team round robin, rooms and desks, polls and event tickets.", title: "Scheduling, booking, polls and webinars | Multies", description: "One to one and team booking links, room and desk booking, meeting time polls, events with QR tickets and hosted webinars. Free in every workspace." },
  { slug: "contacts", name: "Contacts and pipeline", line: "Shared address book with timelines, deals, client portals and social posts.", title: "Contacts, deals and client portals | Multies", description: "A team address book that builds itself from mail, visual deal pipelines, company records, client portals and scheduled social posts." },
  { slug: "invoices", name: "Invoices and forms", line: "Quotes and tax invoices with GST, custom forms, approval steps and feedback boards.", title: "Invoices, quotes and smart forms | Multies", description: "Australian tax invoices with GST, quotes and payment links, plus multi page smart forms, feedback boards and anonymous reporting." },
  { slug: "agents", name: "AI agents and Ask", line: "Agent inboxes on your domain, human approval queues, MCP server and Ask.", title: "AI agents, MCP server and Ask | Multies", description: "Agent email inboxes with daily caps and approval queues, an MCP server for Claude and other tools, and AI search that cites your own workspace." },
];
