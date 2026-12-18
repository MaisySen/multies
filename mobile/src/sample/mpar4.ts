/**
 * MPAR4: Sample workspace fixtures and routes for Ask Workspace AI, Contracts, Booking Plus,
 * Tables, Sites, Helpdesk, and Help Center. Pure JS, same shapes as the live API.
 */
import { ApiError } from "@/api/errors";
import type {
  AskMessage,
  AskPrompt,
  AskState,
  AskThreadSummary,
  BookingEventDetail,
  BookingResource,
  ContractClause,
  ContractQuestion,
  ContractRunSummary,
  ContractTemplateDetail,
  ContractTemplateSummary,
  HelpCenterArticle,
  HelpCenterInfo,
  HelpCenterQuestion,
  HelpdeskMacro,
  ResourceBooking,
  SiteComment,
  SitePageDetail,
  SiteState,
  TableDetail,
  TableRow,
  TableSummary,
  TicketDetailResponse,
  TicketPriority,
  TicketStatus,
  TicketSummary,
  TicketView,
  TimePollDetail,
  WebChatMessage,
} from "@/lib/mpar4";

export interface SampleMpar4 {
  seq: number;
  askState: AskState;
  askThreads: { thread: AskThreadSummary; messages: AskMessage[] }[];
  contracts: ContractTemplateSummary[];
  contractTemplates: Record<string, ContractTemplateDetail>;
  contractRuns: ContractRunSummary[];
  resources: BookingResource[];
  resourceBookings: ResourceBooking[];
  polls: TimePollDetail[];
  events: BookingEventDetail[];
  tables: TableSummary[];
  tableDetails: Record<string, TableDetail>;
  tableRows: Record<string, TableRow[]>;
  siteState: SiteState;
  sitePages: SitePageDetail[];
  siteComments: SiteComment[];
  tickets: TicketSummary[];
  ticketWebMessages: Record<string, WebChatMessage[]>;
  macros: HelpdeskMacro[];
  helpCenter: HelpCenterInfo;
  hcArticles: HelpCenterArticle[];
  hcQuestions: HelpCenterQuestion[];
}

export function sampleMpar4(now: number): SampleMpar4 {
  const iso = (minOffset: number) => new Date(now + minOffset * 60_000).toISOString();

  const builtInPrompts: AskPrompt[] = [
    { id: "b-overdue", title: "What is overdue", text: "Which tasks are overdue or due this week?" },
    { id: "b-waiting", title: "Who is waiting on me", text: "Which emails are waiting for my reply?" },
    { id: "b-deals", title: "Deals to follow up", text: "Which deals need a follow up?" },
  ];

  const msg1: AskMessage = {
    id: "amsg_1",
    question: "Which tasks or deliveries need attention before Saturday market?",
    answer:
      "You have an upcoming BAS lodgement [1] and a wholesale order for Saturday markets [2]. I prepared a follow-up task proposal below.",
    status: "answered",
    sources: [
      { n: 1, type: "tasks", id: "tsk_s1", title: "Lodge the September quarter BAS", url: "/app/tasks?task=tsk_s1", cited: true },
      { n: 2, type: "mail", id: "msg_1", title: "Wholesale order for Saturday markets", url: "/app/mail?m=msg_1", cited: true },
    ],
    cards: [],
    proposals: [
      {
        id: "prop_1",
        kind: "task.create",
        title: "Create follow-up task for Harbour Design Co",
        summary: "Create task in Operations assigned to Mia Nguyen due tomorrow",
        status: "pending",
        highImpact: false,
      },
    ],
    routing: { source: "byok", provider: "anthropic", model: "claude-sonnet-4-5" },
    createdAt: iso(-45),
  };

  const svcQuestions: ContractQuestion[] = [
    { key: "provider_name", label: "Your business name", type: "text", section: "Parties", required: true, defaultValue: "Harbour Coffee Pty Ltd" },
    { key: "client_name", label: "Client business name", type: "text", section: "Parties", required: true, placeholder: "Northside Dental Pty Ltd" },
    { key: "client_abn", label: "Client ABN", type: "abn", section: "Parties", required: false, placeholder: "51824753556" },
    { key: "services", label: "Services description", type: "textarea", section: "Scope", required: true, placeholder: "Weekly specialty bean supply and espresso maintenance" },
    { key: "start_date", label: "Start date", type: "date", section: "Timing", required: true, defaultValue: "2026-12-10" },
    { key: "fee_amount", label: "Fee amount", type: "money", section: "Fees", required: true, defaultValue: "$1,200" },
    {
      key: "gst",
      label: "GST",
      type: "choice",
      section: "Fees",
      required: true,
      defaultValue: "plus",
      options: [
        { value: "plus", label: "Plus GST" },
        { value: "includes", label: "Includes GST" },
        { value: "none", label: "No GST" },
      ],
    },
    { key: "state", label: "State or territory", type: "choice", section: "Law", required: true, defaultValue: "NSW", options: [{ value: "NSW", label: "New South Wales" }, { value: "VIC", label: "Victoria" }] },
  ];

  const svcClauses: ContractClause[] = [
    { key: "svc_services", title: "The services", body: "Provider agrees to supply services as described.", version: 1 },
    { key: "svc_fees", title: "Fees", body: "Client will pay the agreed fee within 14 days.", version: 1 },
  ];

  const contracts: ContractTemplateSummary[] = [
    {
      id: "au_service_agreement",
      name: "Service Agreement (Australia)",
      description: "Scope of services, fees, GST, IP ownership, and termination notice.",
      category: "Services",
      jurisdiction: "Australia",
      questionCount: svcQuestions.length,
      clauseCount: svcClauses.length,
      builtIn: true,
      retired: false,
      baseId: "au_service_agreement",
    },
    {
      id: "au_nda",
      name: "Mutual or One-Way NDA (Australia)",
      description: "Confidentiality agreement for sharing pricing, plans, or technical info.",
      category: "Confidentiality",
      jurisdiction: "Australia",
      questionCount: 5,
      clauseCount: 4,
      builtIn: true,
      retired: false,
      baseId: "au_nda",
    },
  ];

  const contractTemplates: Record<string, ContractTemplateDetail> = {
    au_service_agreement: {
      template: {
        id: "au_service_agreement",
        name: "Service Agreement (Australia)",
        description: "Scope of services, fees, GST, IP ownership, and termination notice.",
        category: "Services",
        jurisdiction: "Australia",
        titlePattern: "Service Agreement: {{client_name}}",
        partiesLine: "Between {{provider_name}} and {{client_name}}",
        questions: svcQuestions,
      },
      clauses: svcClauses,
      canManage: true,
    },
    au_nda: {
      template: {
        id: "au_nda",
        name: "Mutual or One-Way NDA (Australia)",
        description: "Confidentiality agreement for sharing pricing, plans, or technical info.",
        category: "Confidentiality",
        jurisdiction: "Australia",
        titlePattern: "NDA: {{party_b}}",
        partiesLine: "Between {{party_a}} and {{party_b}}",
        questions: [
          { key: "party_a", label: "First party name", type: "text", section: "Parties", required: true, defaultValue: "Harbour Coffee Pty Ltd" },
          { key: "party_b", label: "Second party name", type: "text", section: "Parties", required: true },
          { key: "purpose", label: "Purpose", type: "textarea", section: "Scope", required: true },
          { key: "start_date", label: "Start date", type: "date", section: "Timing", required: true, defaultValue: "2026-12-10" },
        ],
      },
      clauses: [{ key: "nda_purpose", title: "Confidential purpose", body: "Parties keep confidential details private.", version: 1 }],
      canManage: true,
    },
  };

  return {
    seq: 10,
    askState: {
      available: true,
      routing: { allowed: true, source: "byok", provider: "anthropic", model: "claude-sonnet-4-5" },
      usage: { used: 2, limit: 100, remaining: 98 },
      prompts: { builtIn: builtInPrompts, mine: [] },
    },
    askThreads: [
      {
        thread: {
          id: "ath_1",
          title: "Saturday market checklist",
          lastProvider: "anthropic",
          lastModel: "claude-sonnet-4-5",
          updatedAt: iso(-45),
        },
        messages: [msg1],
      },
    ],
    contracts,
    contractTemplates,
    contractRuns: [
      {
        id: "crn_1",
        title: "Service Agreement: Northside Dental",
        docId: "doc_plan",
        templateId: "au_service_agreement",
        reminders: 1,
        createdAt: iso(-1440),
      },
    ],
    resources: [
      { id: "res_1", name: "Cupping Room A", kind: "room", location: "Level 1, Roastery", description: "6-seat tasting and meeting room", capacity: 6, needsApproval: false, checkinRequired: true },
      { id: "res_2", name: "Delivery Van 2", kind: "equipment", location: "Loading bay", description: "Refrigerated van for wholesale runs", capacity: 2, needsApproval: true, checkinRequired: false },
    ],
    resourceBookings: [
      { id: "rb_1", resourceId: "res_1", resourceName: "Cupping Room A", title: "Wholesale tasting", startsAt: iso(90), endsAt: iso(150), status: "confirmed", userName: "Mia Nguyen", mine: true },
      { id: "rb_2", resourceId: "res_2", resourceName: "Delivery Van 2", title: "Northside delivery", startsAt: iso(1440), endsAt: iso(1620), status: "pending", userName: "Ben Carter", mine: false },
    ],
    polls: [
      {
        id: "pol_1",
        title: "Q4 Wholesale Cupping Session",
        description: "Pick the best 45-minute slot for cafe partners",
        location: "Cupping Room A",
        durationMin: 45,
        status: "open",
        url: "https://multies.si/book/poll/cupping-q4",
        options: [
          { id: "opt_1", startsAt: iso(1440), yes: 4, ifNeeded: 1 },
          { id: "opt_2", startsAt: iso(2880), yes: 2, ifNeeded: 2 },
        ],
      },
    ],
    events: [
      {
        event: {
          id: "evt_1",
          title: "Latte Art Throwdown",
          slug: "latte-throwdown",
          status: "published",
          startsAt: iso(4320),
          endsAt: iso(4500),
          location: "Surry Hills Roastery",
          capacity: 40,
          goingCount: 2,
          waitlistCount: 0,
          url: "https://multies.si/book/event/latte-throwdown",
        },
        tickets: [
          { id: "tkt_1", name: "Ava Lin", email: "ava@example.com", code: "LATTE-101", status: "going", checkedInAt: null },
          { id: "tkt_2", name: "Marco Rossi", email: "marco@example.com", code: "LATTE-102", status: "going", checkedInAt: iso(-120) },
        ],
      },
    ],
    tables: [
      { id: "tbl_1", title: "Wholesale Accounts" },
      { id: "tbl_2", title: "Green Bean Inventory" },
    ],
    tableDetails: {
      tbl_1: {
        table: { id: "tbl_1", title: "Wholesale Accounts", editAccess: "everyone", rowCount: 2, canEdit: true, canManage: true },
        fields: [
          { id: "fld_name", name: "Cafe", type: "text", config: {}, position: 1 },
          {
            id: "fld_tier",
            name: "Tier",
            type: "select",
            config: {
              options: [
                { id: "opt_gold", label: "Gold" },
                { id: "opt_std", label: "Standard" },
              ],
            },
            position: 2,
          },
          { id: "fld_mrr", name: "Monthly spend", type: "currency", config: { currency: "AUD" }, position: 3 },
          { id: "fld_active", name: "Active", type: "checkbox", config: {}, position: 4 },
        ],
        views: [{ id: "tvw_1", name: "All accounts", type: "grid", position: 1 }],
      },
      tbl_2: {
        table: { id: "tbl_2", title: "Green Bean Inventory", editAccess: "everyone", rowCount: 1, canEdit: true, canManage: true },
        fields: [
          { id: "fld_lot", name: "Origin lot", type: "text", config: {}, position: 1 },
          { id: "fld_kg", name: "Bags left", type: "number", config: {}, position: 2 },
        ],
        views: [{ id: "tvw_2", name: "Stock grid", type: "grid", position: 1 }],
      },
    },
    tableRows: {
      tbl_1: [
        { id: "row_1", seq: 1, version: 1, values: { fld_name: "Bluegum Cafe", fld_tier: "opt_gold", fld_mrr: 185000, fld_active: true }, updatedAt: iso(-60) },
        { id: "row_2", seq: 2, version: 1, values: { fld_name: "Corner Espresso", fld_tier: "opt_std", fld_mrr: 94000, fld_active: true }, updatedAt: iso(-120) },
      ],
      tbl_2: [{ id: "row_3", seq: 1, version: 1, values: { fld_lot: "Ethiopia Yirgacheffe Washed", fld_kg: 18 }, updatedAt: iso(-30) }],
    },
    siteState: {
      site: {
        id: "site_1",
        slug: "harbour-coffee",
        name: "Harbour Coffee",
        description: "Specialty roastery and wholesale cafe partner portal",
        commentsOn: true,
        url: "https://multies.si/site/harbour-coffee",
        canEdit: true,
      },
      canStart: false,
      suggestedSlug: "harbour-coffee",
      orgName: "Harbour Coffee",
    },
    sitePages: [
      {
        id: "spg_1",
        slug: "home",
        title: "Home",
        status: "published",
        publishAt: null,
        publishedAt: now - 86_400_000,
        hasUnpublished: false,
        views: 412,
        membersCanView: true,
        commentsOn: true,
        isHome: true,
        url: "https://multies.si/site/harbour-coffee",
        waitingComments: 1,
        seoTitle: "Harbour Coffee Roastery",
        description: "Fresh single origin wholesale coffee.",
        blocks: [
          { id: "b1", type: "heading", data: { text: "Freshly roasted in Sydney" } },
          { id: "b2", type: "text", data: { text: "Order weekly wholesale beans online." } },
        ],
      },
      {
        id: "spg_2",
        slug: "wholesale",
        title: "Wholesale guide",
        status: "draft",
        publishAt: null,
        publishedAt: null,
        hasUnpublished: true,
        views: 0,
        membersCanView: true,
        commentsOn: false,
        isHome: false,
        url: null,
        waitingComments: 0,
        seoTitle: "Wholesale Coffee Partners",
        description: "Delivery days and training support.",
        blocks: [{ id: "b3", type: "heading", data: { text: "Become a partner cafe" } }],
      },
    ],
    siteComments: [
      { id: "sc_1", pageId: "spg_1", pageTitle: "Home", name: "Liam Brooks", body: "Do you deliver to Manly on Thursdays?", status: "pending", createdAt: now - 1_800_000 },
    ],
    tickets: [
      {
        id: "tkt_s1",
        number: 104,
        kind: "web",
        refId: "wchat_1",
        subject: "Espresso grinder burr replacement ETA",
        snippet: "Hi, when will the replacement burrs ship?",
        requester: { name: "Sam Patel", email: "sam@cornerespresso.au" },
        status: "open",
        priority: "high",
        assignee: null,
        createdAt: iso(-90),
        lastMessageAt: iso(-12),
        unread: 1,
        sla: { first: { level: "warn", dueAt: iso(25) }, resolve: { level: "ok", dueAt: iso(240) } },
      },
      {
        id: "tkt_s2",
        number: 103,
        kind: "mail",
        refId: "msg_1",
        subject: "Wholesale order for Saturday markets",
        snippet: "Can we add two extra cartons of oat milk?",
        requester: { name: "Ava Lin", email: "ava@bluegumcafe.au" },
        status: "pending",
        priority: "normal",
        assignee: { id: "usr_sample", name: "Mia Nguyen" },
        createdAt: iso(-240),
        lastMessageAt: iso(-50),
        unread: 0,
        sla: { first: { level: "met" }, resolve: { level: "ok", dueAt: iso(360) } },
      },
    ],
    ticketWebMessages: {
      tkt_s1: [
        { id: "wm_1", sender: "visitor", authorName: "Sam Patel", text: "Hi, when will the replacement burrs ship?", createdAt: iso(-12) },
      ],
    },
    macros: [
      { id: "mac_1", name: "Send tracking follow-up", replyText: "We have dispatched your parcel and sent tracking details.", status: "pending" },
      { id: "mac_2", name: "Mark solved", status: "solved" },
    ],
    helpCenter: {
      on: true,
      name: "Harbour Support",
      slug: "harbour-support",
      url: "https://multies.si/help/harbour-support",
      canManage: true,
    },
    hcArticles: [
      { id: "hca_1", title: "Grinder calibration guide", summary: "How to dial in single origin espresso in 3 steps.", slug: "grinder-calibration", status: "published", views: 89 },
      { id: "hca_2", title: "Holiday delivery schedule", summary: "Cutoff times for public holidays.", slug: "holiday-delivery", status: "draft", views: 0 },
    ],
    hcQuestions: [
      { id: "hcq_1", title: "What grind size for cold brew?", body: "Should we use coarse 8 or 10?", status: "pending", answerCount: 0, createdAt: iso(-300) },
    ],
  };
}

export function mpar4Route(
  s: SampleMpar4,
  method: string,
  path: string,
  body?: unknown,
  params: Record<string, string> = {},
): unknown {
  // ---------------- Ask
  if (path === "/ask/state" && method === "GET") return s.askState;
  if (path === "/ask/threads" && method === "GET") {
    const q = (params.q ?? "").trim().toLowerCase();
    return {
      threads: s.askThreads
        .map((x) => x.thread)
        .filter((t) => !q || t.title.toLowerCase().includes(q)),
    };
  }
  const askThr = /^\/ask\/threads\/([^/]+)$/.exec(path);
  if (askThr && method === "GET") {
    const found = s.askThreads.find((x) => x.thread.id === askThr[1]);
    if (!found) throw new ApiError(404, "not_found", "That conversation was not found.");
    return found;
  }
  if (askThr && method === "DELETE") {
    s.askThreads = s.askThreads.filter((x) => x.thread.id !== askThr[1]);
    return { ok: true };
  }
  if (path === "/ask" && method === "POST") {
    const b = (body ?? {}) as { question?: string; threadId?: string };
    const q = String(b.question ?? "").trim();
    const tid = b.threadId || `ath_${++s.seq}`;
    let entry = s.askThreads.find((x) => x.thread.id === tid);
    const nowIso = new Date().toISOString();
    const msg: AskMessage = {
      id: `amsg_${++s.seq}`,
      question: q,
      answer: `Based on your workspace items [1], here is the latest status for "${q}": all tasks and mail are synced and up to date.`,
      status: "answered",
      sources: [{ n: 1, type: "tasks", id: "tsk_s1", title: "Lodge the September quarter BAS", url: "/app/tasks?task=tsk_s1", cited: true }],
      cards: [],
      proposals: [],
      routing: { source: "byok", provider: "anthropic", model: "claude-sonnet-4-5" },
      createdAt: nowIso,
    };
    if (!entry) {
      entry = { thread: { id: tid, title: q.slice(0, 60), lastProvider: "anthropic", lastModel: "claude-sonnet-4-5", updatedAt: nowIso }, messages: [] };
      s.askThreads.unshift(entry);
    }
    entry.messages.push(msg);
    entry.thread.updatedAt = nowIso;
    if (s.askState.usage?.remaining != null) {
      s.askState.usage.used += 1;
      s.askState.usage.remaining = Math.max(0, s.askState.usage.remaining - 1);
    }
    return { thread: entry.thread, message: msg, usage: s.askState.usage };
  }
  const propAct = /^\/ask\/proposals\/([^/]+)\/(apply|dismiss)$/.exec(path);
  if (propAct && method === "POST") {
    for (const t of s.askThreads) {
      for (const m of t.messages) {
        const p = m.proposals?.find((x) => x.id === propAct[1]);
        if (p) {
          p.status = propAct[2] === "apply" ? "applied" : "dismissed";
          p.receipt = propAct[2] === "apply" ? "Created task tsk_new" : null;
          return { proposal: p };
        }
      }
    }
    throw new ApiError(404, "not_found", "Proposal not found.");
  }
  const askDoc = /^\/ask\/messages\/([^/]+)\/doc$/.exec(path);
  if (askDoc && method === "POST") {
    return { docId: "doc_plan" };
  }

  // ---------------- Contracts
  if (path === "/contracts" && method === "GET") {
    return { templates: s.contracts, canManage: true, note: "This is a template, not legal advice.", recent: s.contractRuns };
  }
  const conTpl = /^\/contracts\/templates\/([^/]+)$/.exec(path);
  if (conTpl && method === "GET") {
    const t = s.contractTemplates[conTpl[1]];
    if (!t) throw new ApiError(404, "not_found", "Template not found.");
    return t;
  }
  if (path === "/contracts/generate" && method === "POST") {
    const b = (body ?? {}) as { templateId?: string; answers?: Record<string, string>; reminders?: boolean };
    const client = String(b.answers?.client_name ?? b.answers?.party_b ?? "Client").trim();
    const id = `crn_${++s.seq}`;
    const docId = "doc_plan";
    const title = `Contract: ${client}`;
    s.contractRuns.unshift({ id, title, docId, templateId: b.templateId ?? "au_service_agreement", reminders: b.reminders ? 1 : 0, createdAt: new Date().toISOString() });
    return { id, doc: { id: docId, title }, tasks: b.reminders ? [{ id: "tsk_rem1", title: `Review ${title}`, due: "2026-12-20" }] : [] };
  }

  // ---------------- Booking Plus
  if (path === "/booking/resources" && method === "GET") return { resources: s.resources };
  if (path === "/booking/inbox" && method === "GET") {
    return {
      mine: s.resourceBookings.filter((b) => b.mine && b.status !== "cancelled"),
      pending: s.resourceBookings.filter((b) => b.status === "pending"),
    };
  }
  if (path === "/booking/resource-bookings" && method === "POST") {
    const b = (body ?? {}) as { resourceId: string; startsAt: string; endsAt: string; title?: string };
    const res = s.resources.find((r) => r.id === b.resourceId);
    const created: ResourceBooking = {
      id: `rb_${++s.seq}`,
      resourceId: b.resourceId,
      resourceName: res?.name ?? "Resource",
      title: b.title?.trim() || "Reserved",
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      status: res?.needsApproval ? "pending" : "confirmed",
      mine: true,
    };
    s.resourceBookings.unshift(created);
    return { booking: created };
  }
  const rbCancel = /^\/booking\/resource-bookings\/([^/]+)\/cancel$/.exec(path);
  if (rbCancel && method === "POST") {
    const row = s.resourceBookings.find((x) => x.id === rbCancel[1]);
    if (row) row.status = "cancelled";
    return { ok: true };
  }
  const rbDecide = /^\/booking\/resource-bookings\/([^/]+)\/decide$/.exec(path);
  if (rbDecide && method === "POST") {
    const approve = !!(body as { approve?: boolean })?.approve;
    const row = s.resourceBookings.find((x) => x.id === rbDecide[1]);
    if (row) row.status = approve ? "confirmed" : "cancelled";
    return { ok: true };
  }
  if (path === "/booking/polls" && method === "GET") {
    return {
      polls: s.polls.map((p) => ({
        id: p.id,
        title: p.title,
        status: p.status,
        votes: p.options.reduce((a, o) => a + (o.yes ?? 0), 0),
        options: p.options.length,
        createdAt: new Date().toISOString(),
        mine: true,
        url: p.url,
      })),
    };
  }
  if (path === "/booking/polls" && method === "POST") {
    const b = (body ?? {}) as { title: string; durationMin?: number; options: string[] };
    const id = `pol_${++s.seq}`;
    const poll: TimePollDetail = {
      id,
      title: b.title,
      durationMin: b.durationMin ?? 30,
      status: "open",
      url: `https://multies.si/book/poll/${id}`,
      options: (b.options ?? []).map((startsAt, idx) => ({ id: `opt_${id}_${idx}`, startsAt, yes: 0 })),
    };
    s.polls.unshift(poll);
    return { poll: { id, title: poll.title, status: poll.status, votes: 0, options: poll.options.length, createdAt: new Date().toISOString(), mine: true, url: poll.url } };
  }
  const pollPath = /^\/booking\/polls\/([^/]+)$/.exec(path);
  if (pollPath && method === "GET") {
    const poll = s.polls.find((p) => p.id === pollPath[1]);
    if (!poll) throw new ApiError(404, "not_found", "Poll not found.");
    return { poll };
  }
  if (pollPath && method === "PATCH") {
    const open = !!(body as { open?: boolean })?.open;
    const poll = s.polls.find((p) => p.id === pollPath[1]);
    if (poll) poll.status = open ? "open" : "closed";
    return { ok: true };
  }
  const pollPick = /^\/booking\/polls\/([^/]+)\/pick$/.exec(path);
  if (pollPick && method === "POST") {
    const optionId = String((body as { optionId?: string })?.optionId ?? "");
    const poll = s.polls.find((p) => p.id === pollPick[1]);
    if (poll) {
      poll.status = "closed";
      for (const o of poll.options) o.winner = o.id === optionId;
    }
    return { ok: true };
  }
  if (path === "/booking/events" && method === "GET") {
    return { events: s.events.map((e) => e.event) };
  }
  const evtPath = /^\/booking\/events\/([^/]+)$/.exec(path);
  if (evtPath && method === "GET") {
    const found = s.events.find((e) => e.event.id === evtPath[1]);
    if (!found) throw new ApiError(404, "not_found", "Event not found.");
    return found;
  }
  const evtCheckIn = /^\/booking\/events\/([^/]+)\/check-in$/.exec(path);
  if (evtCheckIn && method === "POST") {
    const b = (body ?? {}) as { ticketId?: string; code?: string; undo?: boolean };
    const found = s.events.find((e) => e.event.id === evtCheckIn[1]);
    const t = found?.tickets.find((x) => x.id === b.ticketId || x.code === b.code);
    if (t) t.checkedInAt = b.undo ? null : new Date().toISOString();
    return { ok: true };
  }
  const evtCancel = /^\/booking\/events\/([^/]+)\/cancel$/.exec(path);
  if (evtCancel && method === "POST") {
    const found = s.events.find((e) => e.event.id === evtCancel[1]);
    if (found) found.event.status = "cancelled";
    return { ok: true };
  }

  // ---------------- Tables
  if (path === "/tables" && method === "GET") return { tables: s.tables };
  if (path === "/tables" && method === "POST") {
    const b = (body ?? {}) as { title?: string };
    const id = `tbl_${++s.seq}`;
    const title = b.title?.trim() || "Untitled table";
    s.tables.unshift({ id, title });
    s.tableDetails[id] = {
      table: { id, title, editAccess: "everyone", rowCount: 0, canEdit: true, canManage: true },
      fields: [{ id: "fld_1", name: "Name", type: "text", config: {}, position: 1 }],
      views: [{ id: `tvw_${id}`, name: "Grid", type: "grid", position: 1 }],
    };
    s.tableRows[id] = [];
    return { table: { id, title } };
  }
  const tblPath = /^\/tables\/([^/]+)$/.exec(path);
  if (tblPath && method === "GET") {
    const d = s.tableDetails[tblPath[1]];
    if (!d) throw new ApiError(404, "not_found", "Table not found.");
    return d;
  }
  const tblRowsPath = /^\/tables\/([^/]+)\/rows$/.exec(path);
  if (tblRowsPath && method === "GET") {
    const q = (params.q ?? "").trim().toLowerCase();
    const list = s.tableRows[tblRowsPath[1]] ?? [];
    return {
      rows: q ? list.filter((r) => JSON.stringify(r.values).toLowerCase().includes(q)) : list,
      nextCursor: null,
    };
  }
  if (tblRowsPath && method === "POST") {
    const b = (body ?? {}) as { rows: Record<string, unknown>[] };
    const list = s.tableRows[tblRowsPath[1]] ?? [];
    const made: TableRow[] = (b.rows ?? []).map((cells) => ({
      id: `row_${++s.seq}`,
      seq: list.length + 1,
      version: 1,
      values: { ...cells },
      updatedAt: new Date().toISOString(),
    }));
    s.tableRows[tblRowsPath[1]] = [...made, ...list];
    return { rows: made };
  }
  if (tblRowsPath && method === "PATCH") {
    const b = (body ?? {}) as { rows: { id: string; cells: Record<string, unknown> }[] };
    const list = s.tableRows[tblRowsPath[1]] ?? [];
    const updated: TableRow[] = [];
    for (const p of b.rows ?? []) {
      const r = list.find((x) => x.id === p.id);
      if (r) {
        r.values = { ...r.values, ...p.cells };
        r.version += 1;
        r.updatedAt = new Date().toISOString();
        updated.push(r);
      }
    }
    return { rows: updated };
  }
  const tblRowsDel = /^\/tables\/([^/]+)\/rows\/delete$/.exec(path);
  if (tblRowsDel && method === "POST") {
    const ids = new Set((body as { ids?: string[] })?.ids ?? []);
    s.tableRows[tblRowsDel[1]] = (s.tableRows[tblRowsDel[1]] ?? []).filter((r) => !ids.has(r.id));
    return { ok: true };
  }

  // ---------------- Sites
  if (path === "/sites" && method === "GET") return s.siteState;
  if (path === "/sites/in-use" && method === "GET") {
    return {
      inUse: !!s.siteState.site,
      canStart: s.siteState.canStart,
      canEdit: !!s.siteState.site?.canEdit,
    };
  }
  if (path === "/sites/pages" && method === "GET") return { pages: s.sitePages };
  if (path === "/sites/pages" && method === "POST") {
    const b = (body ?? {}) as { title: string };
    const id = `spg_${++s.seq}`;
    const p: SitePageDetail = {
      id,
      slug: b.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || id,
      title: b.title,
      status: "draft",
      publishAt: null,
      publishedAt: null,
      hasUnpublished: true,
      views: 0,
      membersCanView: false,
      commentsOn: true,
      isHome: false,
      url: null,
      waitingComments: 0,
      seoTitle: b.title,
      description: "",
      blocks: [{ id: `blk_${id}`, type: "heading", data: { text: b.title } }],
    };
    s.sitePages.push(p);
    return { page: p, site: s.siteState.site };
  }
  const spgPath = /^\/sites\/pages\/([^/]+)$/.exec(path);
  if (spgPath && method === "GET") {
    const page = s.sitePages.find((p) => p.id === spgPath[1]);
    if (!page) throw new ApiError(404, "not_found", "Page not found.");
    return { page, site: s.siteState.site };
  }
  if (spgPath && method === "PATCH") {
    const page = s.sitePages.find((p) => p.id === spgPath[1]);
    if (!page) throw new ApiError(404, "not_found", "Page not found.");
    const b = (body ?? {}) as Partial<SitePageDetail>;
    if (b.title !== undefined) page.title = b.title;
    if (b.description !== undefined) page.description = b.description;
    if (b.membersCanView !== undefined) page.membersCanView = b.membersCanView;
    if (b.commentsOn !== undefined) page.commentsOn = b.commentsOn;
    page.hasUnpublished = true;
    return { page, site: s.siteState.site };
  }
  const spgPub = /^\/sites\/pages\/([^/]+)\/(publish|unpublish)$/.exec(path);
  if (spgPub && method === "POST") {
    const page = s.sitePages.find((p) => p.id === spgPub[1]);
    if (!page) throw new ApiError(404, "not_found", "Page not found.");
    const pub = spgPub[2] === "publish";
    page.status = pub ? "published" : "draft";
    page.hasUnpublished = false;
    page.url = pub ? `https://multies.si/site/harbour-coffee/${page.slug}` : null;
    return { page };
  }
  if (path === "/sites/comments" && method === "GET") {
    const st = params.status || "pending";
    return { comments: s.siteComments.filter((c) => c.status === st) };
  }
  const sCmt = /^\/sites\/comments\/([^/]+)$/.exec(path);
  if (sCmt && method === "PATCH") {
    const status = String((body as { status?: string })?.status ?? "approved");
    if (status === "delete") s.siteComments = s.siteComments.filter((c) => c.id !== sCmt[1]);
    else {
      const c = s.siteComments.find((x) => x.id === sCmt[1]);
      if (c) c.status = status;
    }
    return { ok: true };
  }
  if (path === "/sites/stats" && method === "GET") {
    const pages = s.sitePages.map((p) => ({ id: p.id, title: p.title, views: p.views }));
    const total = pages.reduce((a, p) => a + p.views, 0);
    return { total, totalViews: total, pages, days: [], sources: [], devices: [] };
  }

  // ---------------- Helpdesk & Help Center
  if (path === "/helpdesk/tickets" && method === "GET") {
    const view = (params.view as TicketView) || "open";
    const list = s.tickets.filter((t) => {
      if (view === "solved") return t.status === "solved";
      if (view === "mine") return t.status !== "solved" && t.assignee?.id === "usr_sample";
      if (view === "unassigned") return t.status !== "solved" && !t.assignee;
      if (view === "breaching") return t.status === "open" && (t.sla.first.level === "warn" || t.sla.first.level === "breached");
      return t.status !== "solved";
    });
    return {
      on: true,
      tickets: list,
      counts: {
        open: s.tickets.filter((t) => t.status !== "solved").length,
        mine: s.tickets.filter((t) => t.status !== "solved" && t.assignee?.id === "usr_sample").length,
        unassigned: s.tickets.filter((t) => t.status !== "solved" && !t.assignee).length,
        breaching: s.tickets.filter((t) => t.status === "open" && (t.sla.first.level === "warn" || t.sla.first.level === "breached")).length,
      },
    };
  }
  const hdTkt = /^\/helpdesk\/tickets\/([^/]+)$/.exec(path);
  if (hdTkt && method === "GET") {
    const ticket = s.tickets.find((t) => t.id === hdTkt[1]);
    if (!ticket) throw new ApiError(404, "not_found", "Ticket not found.");
    const res: TicketDetailResponse = {
      ticket,
      contact: { id: "cnt_1", name: ticket.requester.name, email: ticket.requester.email },
      history: [],
      csatOn: true,
    };
    return res;
  }
  if (hdTkt && method === "PATCH") {
    const ticket = s.tickets.find((t) => t.id === hdTkt[1]);
    if (!ticket) throw new ApiError(404, "not_found", "Ticket not found.");
    const b = (body ?? {}) as { status?: TicketStatus; priority?: TicketPriority };
    if (b.status) ticket.status = b.status;
    if (b.priority) ticket.priority = b.priority;
    return { ticket, contact: null, history: [], csatOn: true };
  }
  const hdRead = /^\/helpdesk\/tickets\/([^/]+)\/read$/.exec(path);
  if (hdRead && method === "POST") {
    const t = s.tickets.find((x) => x.id === hdRead[1]);
    if (t) t.unread = 0;
    return { ok: true };
  }
  const hdWeb = /^\/helpdesk\/tickets\/([^/]+)\/web$/.exec(path);
  if (hdWeb && method === "GET") return { messages: s.ticketWebMessages[hdWeb[1]] ?? [] };
  if (hdWeb && method === "POST") {
    const b = (body ?? {}) as { text: string; note?: boolean };
    const list = (s.ticketWebMessages[hdWeb[1]] ??= []);
    const msg: WebChatMessage = {
      id: `wm_${++s.seq}`,
      sender: b.note ? "note" : "agent",
      authorName: "Mia Nguyen",
      text: b.text,
      createdAt: new Date().toISOString(),
    };
    list.push(msg);
    return { message: msg };
  }
  if (path === "/helpdesk/macros" && method === "GET") return { macros: s.macros };
  const hdMacro = /^\/helpdesk\/tickets\/([^/]+)\/macros\/([^/]+)$/.exec(path);
  if (hdMacro && method === "POST") {
    const ticket = s.tickets.find((t) => t.id === hdMacro[1]);
    const macro = s.macros.find((m) => m.id === hdMacro[2]);
    if (ticket && macro?.status) ticket.status = macro.status;
    if (ticket && macro?.replyText && ticket.kind === "web") {
      (s.ticketWebMessages[ticket.id] ??= []).push({
        id: `wm_${++s.seq}`,
        sender: "agent",
        authorName: "Mia Nguyen",
        text: macro.replyText,
        createdAt: new Date().toISOString(),
      });
    }
    return { ticket, contact: null, history: [], csatOn: true, reply: macro?.replyText ?? null };
  }

  if (path === "/help-center" && method === "GET") {
    return {
      settings: {
        on: s.helpCenter.on,
        slug: s.helpCenter.slug,
        name: s.helpCenter.name,
        intro: "",
        qaOn: true,
        moderate: true,
        suggestInChat: true,
      },
      suggestedSlug: s.helpCenter.slug,
      orgName: s.helpCenter.name,
      canEdit: s.helpCenter.canManage,
      counts: { published: 1, drafts: 1, waitingQuestions: 1, waitingAnswers: 0 },
      url: s.helpCenter.url,
    };
  }
  if (path === "/help-center/articles" && method === "GET") return { articles: s.hcArticles };
  const hcArt = /^\/help-center\/articles\/([^/]+)$/.exec(path);
  if (hcArt && method === "PATCH") {
    const a = s.hcArticles.find((x) => x.id === hcArt[1]);
    if (a) a.status = String((body as { status?: string })?.status ?? a.status);
    return { article: a };
  }
  if (path === "/help-center/questions" && method === "GET") return { questions: s.hcQuestions };
  const hcQ = /^\/help-center\/questions\/([^/]+)$/.exec(path);
  if (hcQ && method === "PATCH") {
    const q = s.hcQuestions.find((x) => x.id === hcQ[1]);
    if (q) q.status = String((body as { status?: string })?.status ?? q.status);
    return { question: q };
  }
  const hcAns = /^\/help-center\/questions\/([^/]+)\/answers$/.exec(path);
  if (hcAns && method === "POST") {
    const q = s.hcQuestions.find((x) => x.id === hcAns[1]);
    if (q) q.answerCount = (q.answerCount ?? 0) + 1;
    return { question: q };
  }

  return undefined;
}
