/**
 * MPAR5: Sample workspace fixtures and routes for Tasks overhaul (Sprints, Saved Views,
 * Bulk update/delete, Spaces filtering), Team Spaces, Lobby, Dashboards, Reports & Workload,
 * Agents & AI Control, Templates, Link Library, Short Link creation, Social Library/Analytics,
 * Team Management, Connections, Domains, Admin Console, and Security & Devices.
 * Pure JS, matching live API response shapes, ZERO em/en dashes.
 */
import { ApiError } from "@/api/errors";
import type { SampleWork } from "./tasks";
import type {
  AccountSessionItem,
  AdminOverviewData,
  AgentInboxItem,
  AiControlSummary,
  AiTrustState,
  AppConnectionAccount,
  Auth0MfaStatusResponse,
  BulkTaskPatch,
  DashboardDataResponse,
  DashboardSummary,
  DomainItem,
  LinkLibraryItem,
  LobbyData,
  PasskeyItem,
  ProjectWithMeta,
  ReportDashboardData,
  SavedTaskView,
  ScimTokenSummary,
  SocialAnalyticsData,
  SocialLibraryItem,
  Sprint,
  SsoProviderSummary,
  TeamAgentItem,
  TeamOverview,
  TeamSpaceDetail,
  TeamSpaceSummary,
  TemplateItem,
  WorkloadData,
  WorkspaceDelegation,
  WorkspacePolicy,
} from "@/lib/mpar5";

export interface SampleMpar5 {
  seq: number;
  spaces: TeamSpaceSummary[];
  extraProjects: ProjectWithMeta[];
  sprints: Sprint[];
  views: SavedTaskView[];
  lobby: LobbyData;
  dashboards: DashboardSummary[];
  aiTrust: AiTrustState;
  aiControl: AiControlSummary;
  agentInboxes: AgentInboxItem[];
  teamAgents: TeamAgentItem[];
  templates: TemplateItem[];
  linkLibrary: LinkLibraryItem[];
  socialLibrary: SocialLibraryItem[];
  socialAnalytics: SocialAnalyticsData;
  team: TeamOverview;
  appAccounts: AppConnectionAccount[];
  domains: DomainItem[];
  policy: WorkspacePolicy;
  delegations: WorkspaceDelegation[];
  ssoProviders: SsoProviderSummary[];
  scimTokens: ScimTokenSummary[];
  auth0Mfa: Auth0MfaStatusResponse;
  accountSessions: AccountSessionItem[];
  passkeys: PasskeyItem[];
}

export function sampleMpar5(now: number): SampleMpar5 {
  const iso = (minOffset: number) => new Date(now + minOffset * 60_000).toISOString();
  const spaces: TeamSpaceSummary[] = [
    {
      unit: {
        id: "unit_ops",
        name: "Operations",
        description: "Roastery logistics, wholesale dispatch, and cafe compliance.",
        slug: "operations",
        leadUserId: "usr_sample",
        color: "#0071E3",
      },
      isMember: true,
      isLead: true,
      counts: { members: 4, channels: 2, mailboxes: 1, projects: 1, goals: 2, rooms: 1, files: 4 },
    },
    {
      unit: {
        id: "unit_retail",
        name: "Retail & Markets",
        description: "Marrickville and Bondi weekend stalls, staff rosters, and stock.",
        slug: "retail-markets",
        leadUserId: "usr_josh",
        color: "#2fbf71",
      },
      isMember: true,
      isLead: false,
      counts: { members: 3, channels: 1, mailboxes: 1, projects: 1, goals: 1, rooms: 1, files: 2 },
    },
  ];

  const extraProjects: ProjectWithMeta[] = [
    {
      id: "prj_retail",
      name: "Weekend Markets",
      key: "MKT",
      color: "#2fbf71",
      unitId: "unit_retail",
      counts: { todo: 1, doing: 1, done: 0 },
      statuses: [
        { id: "sts_mkt_todo", name: "Planned", category: "todo", color: "#8a8f98", position: 0 },
        { id: "sts_mkt_prep", name: "Packing", category: "doing", color: "#f5a524", position: 1 },
        { id: "sts_mkt_ready", name: "On stall", category: "doing", color: "#3b82f6", position: 2 },
        { id: "sts_mkt_done", name: "Packed up", category: "done", color: "#2fbf71", position: 3 },
      ],
    },
  ];

  const sprints: Sprint[] = [
    {
      id: "spr_dec1",
      projectId: "prj_ops",
      name: "Sprint 14 (December Rush)",
      status: "active",
      goal: "Clear wholesale invoices and market prep before Saturday",
      start: iso(-60 * 24 * 3).slice(0, 10),
      end: iso(60 * 24 * 11).slice(0, 10),
    },
    {
      id: "spr_dec2",
      projectId: "prj_ops",
      name: "Sprint 15 (Summer Stock)",
      status: "planned",
      goal: "Cold brew bottles and Surry Hills fit-out",
      start: iso(60 * 24 * 12).slice(0, 10),
      end: iso(60 * 24 * 25).slice(0, 10),
    },
  ];

  const views: SavedTaskView[] = [
    { id: "vw_urgent", projectId: null, name: "Urgent & Overdue", view: "list", filters: { filter: "overdue", sort: "due" }, shared: true, pinned: true },
    { id: "vw_mine", projectId: "prj_ops", name: "My Ops Queue", view: "list", filters: { filter: "mine", group: "status" }, shared: false, pinned: true },
    { id: "vw_board", projectId: "prj_ops", name: "Ops Board", view: "board", filters: { group: "none" }, shared: true, pinned: false },
  ];

  const lobby: LobbyData = {
    announcements: [
      {
        id: "ann_1",
        body: "Saturday Marrickville stall starts at 06:30. House blend bags are packed in Crate B.",
        authorName: "Mia Nguyen",
        createdAt: iso(-95),
        channelId: "chn_general",
        channelName: "general",
        seenByMe: true,
      },
      {
        id: "ann_2",
        body: "Two-step sign-in enforcement is enabled for all workspace admins from this week.",
        authorName: "Mia Nguyen",
        createdAt: iso(-60 * 26),
        channelId: null,
        channelName: null,
        seenByMe: true,
      },
    ],
    spaces,
    rooms: [
      { id: "rm_daily", name: "Roastery Morning Standup", unitId: "unit_ops" },
      { id: "rm_retail", name: "Weekend Market Huddle", unitId: "unit_retail" },
    ],
    upcomingMeetings: [
      { id: "mtg_1", title: "Green Roof Cafe Wholesale Review", startAt: iso(90), endAt: iso(120) },
      { id: "mtg_2", title: "Surry Hills Kiosk Quotes", startAt: iso(60 * 24), endAt: iso(60 * 24 + 45) },
    ],
    awayToday: [{ userId: "usr_li", name: "Li Wei", until: iso(60 * 8).slice(0, 10), note: "Afternoon delivery run" }],
    videoEnabled: true,
    canPostAnnouncement: true,
  };

  const dashboards: DashboardSummary[] = [
    {
      id: "dsh_ops",
      name: "Weekly Operations Pulse",
      shared: true,
      ownerId: "usr_sample",
      widgets: [
        { id: "w_open", type: "kpi", title: "Open tasks" },
        { id: "w_overdue", type: "kpi", title: "Overdue items" },
        { id: "w_time", type: "kpi", title: "Time logged this week" },
      ],
      version: 1,
      updatedAt: iso(-120),
    },
  ];

  const agentInboxes: AgentInboxItem[] = [
    {
      id: "agt_invoice",
      name: "Invoice chaser",
      description: "Follows up overdue wholesale invoices after approval.",
      address: "accounts-agent@harbourcoffee.com.au",
      approvalMode: "always",
      status: "active",
      pendingApprovals: 1,
      paused: false,
    },
    {
      id: "agt_support",
      name: "Support triage",
      description: "Tags incoming wholesale and retail questions.",
      address: "support-agent@harbourcoffee.com.au",
      approvalMode: "external",
      status: "active",
      pendingApprovals: 0,
      paused: false,
    },
  ];

  const teamAgents: TeamAgentItem[] = [
    { userId: "agt_invoice", name: "Invoice chaser", title: "Finance Assistant", disabled: false, inbox: { id: "agt_invoice", address: "accounts-agent@harbourcoffee.com.au" } },
    { userId: "agt_support", name: "Support triage", title: "Inbox Triage", disabled: false, inbox: { id: "agt_support", address: "support-agent@harbourcoffee.com.au" } },
  ];

  const aiTrust: AiTrustState = {
    enabled: true,
    provider: "Anthropic Claude",
    region: "Global",
    canManage: true,
  };

  const aiControl: AiControlSummary = {
    items: [
      {
        id: "agt_invoice",
        kind: "agent",
        name: "Invoice chaser",
        subtitle: "accounts-agent@harbourcoffee.com.au",
        owner: "Mia Nguyen",
        scope: "Draft replies (Always approve)",
        lastActionAt: iso(-35),
        createdAt: iso(-60 * 24 * 14),
        active: true,
        pauseMode: "toggle",
        href: "/app/agents",
      },
      {
        id: "agt_support",
        kind: "agent",
        name: "Support triage",
        subtitle: "support-agent@harbourcoffee.com.au",
        owner: "Mia Nguyen",
        scope: "Tag & route inbound mail",
        lastActionAt: iso(-140),
        createdAt: iso(-60 * 24 * 20),
        active: true,
        pauseMode: "toggle",
        href: "/app/agents",
      },
      {
        id: "rtn_morning",
        kind: "ai_routine",
        name: "Daily Triage Digest",
        subtitle: "Runs weekdays at 08:00 AEST",
        owner: "Mia Nguyen",
        scope: "Read mail & tasks -> Triage",
        lastActionAt: iso(-60 * 5),
        createdAt: iso(-60 * 24 * 7),
        active: true,
        pauseMode: "toggle",
        href: "/app/ai",
      },
    ],
    counts: { total: 3, active: 3, paused: 0, agents: 2, keysAndOauth: 0, flowsAndRules: 0, triggers: 0, aiRoutines: 1, webhooks: 0 },
    canManage: true,
  };

  const templates: TemplateItem[] = [
    { id: "tpl_onboard", kind: "project", name: "Wholesale Client Onboarding", description: "5-step roastery setup and tasting follow-up checklist.", category: "Client delivery", builtIn: true },
    { id: "tpl_sprint", kind: "project", name: "Two-Week Roastery Sprint", description: "Backlog, Active, Review, and Done board statuses.", category: "Operations", builtIn: true },
    { id: "tpl_stock", kind: "task", name: "Weekly Green Bean Order", description: "Recurring inventory check with supplier quote subtask.", category: "Procurement", builtIn: false },
    { id: "tpl_sop", kind: "doc", name: "Market Stall Closing SOP", description: "Float count, machine purge, and square terminal sync.", category: "Retail", builtIn: false },
  ];

  const linkLibrary: LinkLibraryItem[] = [
    {
      id: "lnklib_1",
      url: "https://multies.si/docs",
      title: "Multies Platform Documentation",
      note: "Core workspace API, team spaces, and mobile release guide.",
      tags: ["docs", "reference"],
      clipped: false,
      createdAt: iso(-60 * 12),
    },
    {
      id: "lnklib_2",
      url: "https://www.fairtrade.com.au",
      title: "Ethical Sourcing Checklist 2026",
      note: "Required annual supplier form before Q3 roast contracts.",
      tags: ["suppliers", "compliance"],
      clipped: true,
      createdAt: iso(-60 * 48),
    },
  ];

  const socialLibrary: SocialLibraryItem[] = [
    {
      id: "slib_1",
      kind: "caption",
      name: "Saturday Marrickville Pour-Over Caption",
      body: "Fresh washed Ethiopian single origin pouring from 7am at Stall 14.",
      campaign: "markets",
      createdAt: iso(-60 * 18),
    },
    {
      id: "slib_2",
      kind: "caption",
      name: "Wholesale Partner Enquiry CTA",
      body: "Looking for locally roasted beans for your cafe? Taste samples next Tuesday.",
      campaign: "wholesale",
      createdAt: iso(-60 * 72),
    },
  ];

  const socialAnalytics: SocialAnalyticsData = {
    range: 30,
    sent: 12,
    rows: [
      { postId: "sp_1", accountId: "app_ig", app: "instagram", label: "Instagram", text: "Single origin pour-over", url: null, sentAt: iso(-60 * 24), reach: 10200, engagement: 740, clicks: 190 },
      { postId: "sp_2", accountId: "app_li", app: "linkedin", label: "LinkedIn", text: "Wholesale roastery tour", url: null, sentAt: iso(-60 * 48), reach: 5400, engagement: 265, clicks: 94 },
      { postId: "sp_3", accountId: "app_fb", app: "facebook", label: "Facebook Pages", text: "Weekend market schedule", url: null, sentAt: iso(-60 * 72), reach: 2820, engagement: 135, clicks: 44 },
    ],
    syncedAt: iso(-22),
    stale: false,
    accounts: [
      { accountId: "app_ig", app: "instagram", label: "@harbourcoffee", supported: true },
      { accountId: "app_li", app: "linkedin", label: "Harbour Coffee", supported: true },
      { accountId: "app_fb", app: "facebook", label: "Harbour Coffee", supported: true },
    ],
  };

  const team: TeamOverview = {
    members: [
      { userId: "usr_sample", name: "Mia Nguyen", email: "mia@harbourcoffee.com.au", role: "owner", title: "Head Roaster", licenceTier: "full" },
      { userId: "usr_josh", name: "Josh Tran", email: "josh@harbourcoffee.com.au", role: "admin", title: "Wholesale Manager", licenceTier: "full" },
      { userId: "usr_li", name: "Li Wei", email: "li@harbourcoffee.com.au", role: "member", title: "Barista Lead", licenceTier: "standard" },
    ],
    invites: [
      { id: "inv_1", email: "sam@harbourcoffee.com.au", role: "member", status: "pending", expiresAt: iso(60 * 24 * 6), needsConfirm: false },
    ],
    seats: { used: 3, limit: 10 },
    agentMembers: teamAgents,
  };

  const appAccounts: AppConnectionAccount[] = [
    { id: "app_ig", provider: "instagram", label: "@harbourcoffee", email: "social@harbourcoffee.com.au", status: "connected" },
    { id: "app_li", provider: "linkedin", label: "Harbour Coffee Pty Ltd", email: "mia@harbourcoffee.com.au", status: "connected" },
  ];

  const domains: DomainItem[] = [
    {
      id: "dom_1",
      name: "harbourcoffee.com.au",
      status: "verified",
      records: [
        { type: "MX", host: "@", value: "mx.multies.si", ok: true },
        { type: "TXT", host: "@", value: "v=spf1 include:_spf.multies.si ~all", ok: true },
      ],
      lastCheck: {
        checkedAt: iso(-30),
        verified: true,
        records: [
          { id: "mx", status: "pass" },
          { id: "spf", status: "pass" },
          { id: "dkim", status: "pass" },
        ],
      },
    },
  ];

  const policy: WorkspacePolicy = {
    mfaScope: "admins",
    requirePasskey: false,
    mfaGraceDays: 7,
    sessionMaxHours: 168,
    allowGuestInvites: "admins",
    allowPublicShares: true,
    allowPersonalMailConnect: true,
  };

  const delegations: WorkspaceDelegation[] = [
    { mailboxId: "mbx_hello", mailboxAddress: "hello@harbourcoffee.com.au", delegateUserId: "usr_josh", delegateEmail: "josh@harbourcoffee.com.au", delegateName: "Josh Tran", level: "send_and_read" },
  ];

  const ssoProviders: SsoProviderSummary[] = [
    { id: "sso_google", name: "Google Workspace", vendor: "google", protocol: "oidc", enabled: true, enforced: false, domains: ["harbourcoffee.com.au"] },
  ];

  const scimTokens: ScimTokenSummary[] = [];

  const auth0Mfa: Auth0MfaStatusResponse = {
    enrolled: true,
    methods: [
      { id: "mfa_totp_1", type: "totp", name: "Authenticator App", createdAt: iso(-60 * 24 * 45) },
      { id: "mfa_passkey_1", type: "webauthn-platform", name: "Device Passkey", createdAt: iso(-60 * 24 * 12) },
    ],
    sessionMfaVerified: true,
    stepUpFresh: true,
    managedByProvider: true,
  };

  const accountSessions: AccountSessionItem[] = [
    { id: "ses_phone", ipAddress: "203.0.113.42", userAgent: "Multies Mobile (Android 13)", createdAt: iso(-60 * 4), updatedAt: iso(-2), current: true },
    { id: "ses_mac", ipAddress: "203.0.113.10", userAgent: "Chrome 132 on macOS", createdAt: iso(-60 * 48), updatedAt: iso(-90), current: false },
  ];

  const passkeys: PasskeyItem[] = [
    { id: "pk_1", name: "Galaxy A12s Fingerprint", device: "Single device", deviceType: "singleDevice", backedUp: false, createdAt: iso(-60 * 24 * 10), lastUsedAt: iso(-5) },
  ];

  return {
    seq: 100,
    spaces,
    extraProjects,
    sprints,
    views,
    lobby,
    dashboards,
    aiTrust,
    aiControl,
    agentInboxes,
    teamAgents,
    templates,
    linkLibrary,
    socialLibrary,
    socialAnalytics,
    team,
    appAccounts,
    domains,
    policy,
    delegations,
    ssoProviders,
    scimTokens,
    auth0Mfa,
    accountSessions,
    passkeys,
  };
}

export function mpar5Route(
  s: SampleMpar5,
  work: SampleWork,
  method: string,
  path: string,
  body: unknown,
  params: Record<string, string>,
  extraLinks?: { addShortLink?: (url: string, code?: string, title?: string) => unknown },
): unknown {
  const nowIso = new Date().toISOString();

  // Enrich GET /projects with unitId for Operations and Weekend Markets sample project
  if (path === "/projects" && method === "GET") {
    const opsCounts = {
      todo: work.tasks.filter((t) => t.projectId === work.project.id && t.status === "todo" && !t.parentId).length,
      doing: work.tasks.filter((t) => t.projectId === work.project.id && t.status === "doing" && !t.parentId).length,
      done: work.tasks.filter((t) => t.projectId === work.project.id && t.status === "done" && !t.parentId).length,
    };
    const opsProject: ProjectWithMeta = { ...work.project, unitId: "unit_ops", counts: opsCounts };
    return { projects: [opsProject, ...s.extraProjects] };
  }

  // Sprints
  if (path === "/sprints" && method === "GET") {
    const list = params.projectId ? s.sprints.filter((x) => x.projectId === params.projectId) : s.sprints;
    return { sprints: list };
  }

  // Saved Task Views
  if (path === "/tasks/views" && method === "GET") {
    const list = params.projectId ? s.views.filter((v) => !v.projectId || v.projectId === params.projectId) : s.views;
    return { views: list };
  }
  if (path === "/tasks/views" && method === "POST") {
    const b = (body ?? {}) as { name?: string; projectId?: string | null; view?: string; filters?: Record<string, string>; shared?: boolean; pinned?: boolean };
    const created: SavedTaskView = {
      id: `vw_${++s.seq}`,
      name: (b.name ?? "Saved view").trim() || "Saved view",
      projectId: b.projectId ?? null,
      view: b.view ?? "list",
      filters: b.filters ?? {},
      shared: !!b.shared,
      pinned: b.pinned ?? true,
    };
    s.views.unshift(created);
    return { view: created };
  }
  const viewDel = /^\/tasks\/views\/([^/]+)$/.exec(path);
  if (viewDel && method === "DELETE") {
    s.views = s.views.filter((v) => v.id !== viewDel[1]);
    return { ok: true };
  }

  // Bulk Task Update & Delete
  if (path === "/tasks/bulk" && method === "POST") {
    const b = (body ?? {}) as { ids?: string[]; patch?: BulkTaskPatch };
    const ids = new Set(b.ids ?? []);
    const p = b.patch ?? {};
    let updated = 0;
    for (const t of work.tasks) {
      if (!ids.has(t.id)) continue;
      if (p.status) {
        t.status = p.status;
        const proj = [work.project, ...s.extraProjects].find((x) => x.id === t.projectId) ?? work.project;
        const st = proj.statuses.find((x) => x.id === p.statusId || x.category === p.status);
        if (st) {
          t.statusId = st.id;
          t.statusName = st.name;
          t.statusColor = st.color;
        }
        t.completedAt = p.status === "done" ? nowIso : null;
      }
      if (p.priority) t.priority = p.priority;
      if (p.dueAt !== undefined) t.due = p.dueAt;
      if (p.assignee !== undefined) {
        if (!p.assignee) {
          t.assignee = null;
          t.assigneeId = null;
        } else {
          const found = work.assignees.find((a) => a.id === p.assignee);
          if (found) {
            t.assigneeId = found.id;
            t.assignee = { type: found.type, id: found.id.split(":")[1] ?? found.id, name: found.name, email: found.email };
          }
        }
      }
      t.version++;
      t.updatedAt = nowIso;
      updated++;
    }
    return { updated };
  }
  if (path === "/tasks/bulk-delete" && method === "POST") {
    const b = (body ?? {}) as { ids?: string[] };
    const ids = new Set(b.ids ?? []);
    const before = work.tasks.length;
    work.tasks = work.tasks.filter((t) => !ids.has(t.id));
    return { deleted: before - work.tasks.length };
  }

  // Team Spaces & Lobby
  if (path === "/spaces" && method === "GET") return { spaces: s.spaces };
  const spaceOne = /^\/spaces\/([^/]+)$/.exec(path);
  if (spaceOne && method === "GET") {
    const sp = s.spaces.find((x) => x.unit.id === spaceOne[1]);
    if (!sp) throw new ApiError(404, "not_found", "Space not found.");
    const opsProject: ProjectWithMeta = { ...work.project, unitId: "unit_ops" };
    const allProjects = [opsProject, ...s.extraProjects];
    const detail: TeamSpaceDetail = {
      unit: sp.unit,
      isMember: sp.isMember,
      canManage: sp.isLead,
      members: s.team.members,
      channels: [{ id: "chn_general", name: sp.unit.id === "unit_ops" ? "operations" : "retail-markets", private: false }],
      mailboxes: [{ id: "mbx_hello", address: "hello@harbourcoffee.com.au", displayName: "Harbour Coffee" }],
      projects: allProjects.filter((p) => p.unitId === sp.unit.id),
      goals: [{ id: "gol_1", name: "98% on-time wholesale dispatch", progress: 78, health: "on_track" }],
      rooms: s.lobby.rooms.filter((r) => r.unitId === sp.unit.id),
      files: [{ id: "fil_1", name: "Roastery-SOP-2026.pdf", mime: "application/pdf" }],
      canReadDrive: true,
      announcements: s.lobby.announcements,
    };
    return detail;
  }

  if (path === "/lobby" && method === "GET") return s.lobby;
  if (path === "/lobby/announcements" && method === "POST") {
    const text = String((body as { body?: string })?.body ?? "").trim();
    if (!text) throw new ApiError(422, "validation_failed", "Write an announcement first.");
    const item = { id: `ann_${++s.seq}`, body: text, authorName: "Mia Nguyen", createdAt: nowIso, channelId: null, channelName: null, seenByMe: true };
    s.lobby.announcements.unshift(item);
    return { announcement: item };
  }

  // Dashboards
  if (path === "/dashboards" && method === "GET") return { dashboards: s.dashboards };
  if (path === "/dashboards" && method === "POST") {
    const b = (body ?? {}) as { name?: string };
    const created: DashboardSummary = {
      id: `dsh_${++s.seq}`,
      name: (b.name ?? "Team Overview").trim() || "Team Overview",
      shared: false,
      ownerId: "usr_sample",
      widgets: [
        { id: `w_${++s.seq}`, type: "kpi", title: "Tasks completed" },
        { id: `w_${++s.seq}`, type: "kpi", title: "Team workload" },
      ],
      version: 1,
      updatedAt: nowIso,
    };
    s.dashboards.push(created);
    return { dashboard: created };
  }
  const dshData = /^\/dashboards\/([^/]+)\/data$/.exec(path);
  if (dshData && method === "GET") {
    const d = s.dashboards.find((x) => x.id === dshData[1]) ?? s.dashboards[0];
    if (!d) throw new ApiError(404, "not_found", "Dashboard not found.");
    const openCount = work.tasks.filter((t) => t.status !== "done").length;
    const overdueCount = work.tasks.filter((t) => t.status !== "done" && t.priority === "urgent").length;
    const resp: DashboardDataResponse = {
      dashboard: d,
      timeZone: "Australia/Sydney",
      generatedAt: nowIso,
      weekStart: nowIso.slice(0, 10),
      widgets: d.widgets.map((w, i) => ({
        id: w.id,
        type: w.type,
        error: null,
        data: { label: w.title ?? `Metric ${i + 1}`, value: i === 0 ? openCount : i === 1 ? overdueCount : 14, unit: i === 2 ? "h" : "tasks" },
      })),
    };
    return resp;
  }
  const dshDel = /^\/dashboards\/([^/]+)$/.exec(path);
  if (dshDel && method === "DELETE") {
    s.dashboards = s.dashboards.filter((x) => x.id !== dshDel[1]);
    return { ok: true };
  }

  // Reports & Workload
  if (path === "/reports/dashboard" && method === "GET") {
    const open = work.tasks.filter((t) => t.status !== "done").length;
    const done = work.tasks.filter((t) => t.status === "done").length;
    const report: ReportDashboardData = {
      range: { days: Number(params.days ?? 30) || 30, from: nowIso, to: nowIso },
      tasks: {
        total: work.tasks.length,
        open,
        done,
        overdue: work.tasks.filter((t) => t.status !== "done" && t.due && t.due < nowIso.slice(0, 10)).length,
        createdInRange: work.tasks.length,
        completedInRange: done,
        byCategory: { todo: work.tasks.filter((t) => t.status === "todo").length, doing: work.tasks.filter((t) => t.status === "doing").length, done },
        byStatus: [
          { name: "To do", category: "todo", color: "#8a8f98", count: work.tasks.filter((t) => t.status === "todo").length },
          { name: "In progress", category: "doing", color: "#f5a524", count: work.tasks.filter((t) => t.status === "doing").length },
          { name: "Done", category: "done", color: "#2fbf71", count: done },
        ],
        byAssignee: [
          { assigneeId: "member:usr_sample", name: "Mia Nguyen", open: 1, overdue: 0 },
          { assigneeId: "member:usr_josh", name: "Josh Tran", open: 1, overdue: 0 },
          { assigneeId: "agent:agt_invoice", name: "Invoice chaser", open: 1, overdue: 1 },
        ],
        overdueList: work.tasks
          .filter((t) => t.status !== "done")
          .slice(0, 5)
          .map((t) => ({ id: t.id, ref: t.ref, title: t.title, due: t.due, assignee: t.assignee?.name ?? null, priority: t.priority })),
        completedByDay: [],
      },
      time: {
        totalSeconds: 18_900,
        byProject: [{ projectId: work.project.id, name: work.project.name, color: work.project.color ?? "#0071E3", seconds: 18_900 }],
      },
      deals: {
        currency: "AUD",
        pipeline: [
          { stage: "proposal", name: "Proposal", count: 2, value: 8400 },
          { stage: "won", name: "Won", count: 3, value: 14200 },
        ],
        openValue: 8400,
        openCount: 2,
        wonValue: 14200,
      },
    };
    return report;
  }
  if (path === "/workload" && method === "GET") {
    const wl: WorkloadData = {
      from: nowIso.slice(0, 10),
      weeks: 2,
      unit: "hours",
      people: [
        { id: "member:usr_sample", name: "Mia Nguyen", type: "member", assigned: 18, capacity: 38, overdue: 0 },
        { id: "member:usr_josh", name: "Josh Tran", type: "member", assigned: 24, capacity: 38, overdue: 0 },
        { id: "agent:agt_invoice", name: "Invoice chaser", type: "agent", assigned: 6, capacity: 40, overdue: 1 },
      ],
      summary: { totalTasks: work.tasks.length, overloaded: 0 },
    };
    return wl;
  }

  // Agents & AI Control
  const agPatch = /^\/agents\/([^/]+)$/.exec(path);
  if (agPatch && method === "PATCH") {
    const a = s.agentInboxes.find((x) => x.id === agPatch[1]);
    if (!a) throw new ApiError(404, "not_found", "Agent not found.");
    const nextStatus = (body as { status?: "active" | "paused" })?.status ?? (a.status === "paused" ? "active" : "paused");
    syncAgentActive(s, a.id, nextStatus === "active");
    return { agent: a };
  }
  if (path === "/team/agents" && method === "GET") return { agents: s.teamAgents };
  const tmAgPatch = /^\/team\/agents\/([^/]+)$/.exec(path);
  if (tmAgPatch && method === "PATCH") {
    const m = s.teamAgents.find((x) => x.userId === tmAgPatch[1]);
    if (!m) throw new ApiError(404, "not_found", "Agent not found.");
    const b = (body ?? {}) as { disabled?: boolean; paused?: boolean };
    const paused = typeof b.disabled === "boolean" ? b.disabled : !!b.paused;
    syncAgentActive(s, m.userId, !paused);
    return { agent: m };
  }
  if (path === "/ai-trust" && method === "GET") return s.aiTrust;
  if (path === "/ai-trust" && method === "PUT") {
    s.aiTrust.enabled = !!(body as { enabled?: boolean })?.enabled;
    return s.aiTrust;
  }
  if (path === "/ai-control" && method === "GET") return s.aiControl;
  if (path === "/ai-control/toggle" && method === "POST") {
    const b = (body ?? {}) as { id?: string; active?: boolean };
    const item = s.aiControl.items.find((x) => x.id === b.id);
    if (item) {
      const active = !!b.active;
      item.active = active;
      if (item.kind === "agent") syncAgentActive(s, item.id, active);
      else recountAiControl(s);
    }
    return { ok: true };
  }
  if (path === "/ai-control/pause-all" && method === "POST") {
    for (const x of s.aiControl.items) {
      x.active = false;
      if (x.kind === "agent") syncAgentActive(s, x.id, false);
    }
    for (const a of s.agentInboxes) {
      a.status = "paused";
      a.paused = true;
    }
    for (const m of s.teamAgents) {
      m.disabled = true;
      m.paused = true;
    }
    recountAiControl(s);
    return { ok: true, paused: s.aiControl.items.length };
  }

  // Templates
  if (path === "/templates" && method === "GET") {
    const list = params.kind ? s.templates.filter((t) => t.kind === params.kind) : s.templates;
    return { templates: list };
  }
  const tplUse = /^\/templates\/([^/]+)\/use$/.exec(path);
  if (tplUse && method === "POST") {
    const tpl = s.templates.find((t) => t.id === tplUse[1]);
    if (!tpl) throw new ApiError(404, "not_found", "Template not found.");
    const customName = String((body as { name?: string })?.name ?? "").trim();
    if (tpl.kind === "task") {
      const id = `tsk_s${++work.seq}`;
      const ref = `${work.project.key}-${work.seq}`;
      work.tasks.unshift({
        id,
        ref,
        projectId: work.project.id,
        number: work.seq,
        title: customName || tpl.name,
        notes: tpl.description ?? "",
        statusId: work.project.statuses[0].id,
        statusName: work.project.statuses[0].name,
        statusColor: work.project.statuses[0].color,
        status: "todo",
        assignee: null,
        assigneeId: null,
        priority: "medium",
        labels: [],
        start: null,
        due: null,
        parentId: null,
        position: 1000,
        source: null,
        subtasks: { total: 0, done: 0 },
        checklist: { total: 0, done: 0 },
        commentCount: 0,
        completedAt: null,
        createdBy: { type: "member", id: "usr_sample" },
        createdAt: nowIso,
        updatedAt: nowIso,
        version: 1,
      });
      return { task: { id } };
    }
    if (tpl.kind === "doc") {
      return { doc: { id: "doc_plan" } };
    }
    return { project: { id: work.project.id } };
  }

  // Docs Plus Link Library & Short Link Creation
  if (path === "/docs-plus/links" && method === "GET") {
    const q = (params.q ?? "").toLowerCase().trim();
    const list = q
      ? s.linkLibrary.filter((l) => `${l.title} ${l.url} ${l.note ?? ""} ${l.tags.join(" ")}`.toLowerCase().includes(q))
      : s.linkLibrary;
    return { links: list };
  }
  if (path === "/docs-plus/links" && method === "POST") {
    const b = (body ?? {}) as { url?: string; title?: string; note?: string; tags?: string[] };
    const url = (b.url ?? "").trim();
    if (!url) throw new ApiError(422, "validation_failed", "Add a web address.");
    const item: LinkLibraryItem = {
      id: `lnklib_${++s.seq}`,
      url,
      title: b.title?.trim() || url,
      note: b.note?.trim() || null,
      tags: Array.isArray(b.tags) ? b.tags : [],
      clipped: false,
      createdAt: nowIso,
    };
    s.linkLibrary.unshift(item);
    return { link: item, existing: false };
  }
  const libDel = /^\/docs-plus\/links\/([^/]+)$/.exec(path);
  if (libDel && method === "DELETE") {
    s.linkLibrary = s.linkLibrary.filter((l) => l.id !== libDel[1]);
    return { ok: true };
  }

  if (path === "/links" && method === "POST") {
    const b = (body ?? {}) as { url?: string; code?: string; title?: string };
    const url = (b.url ?? "").trim();
    if (!url) throw new ApiError(422, "validation_failed", "Enter a destination URL.");
    const link = extraLinks?.addShortLink ? extraLinks.addShortLink(url, b.code?.trim(), b.title?.trim()) : { id: `lnk_${++s.seq}`, url };
    return { link };
  }

  // Social Library & Analytics
  if (path === "/social/library" && method === "GET") return { items: s.socialLibrary };
  if (path === "/social/library" && method === "POST") {
    const b = (body ?? {}) as { kind?: SocialLibraryItem["kind"]; name?: string; body?: string | null; campaign?: string | null };
    const name = (b.name ?? "").trim();
    if (!name) throw new ApiError(422, "validation_failed", "Give this template a name.");
    const item: SocialLibraryItem = {
      id: `slib_${++s.seq}`,
      kind: b.kind ?? "caption",
      name,
      body: b.body?.trim() || null,
      campaign: b.campaign?.trim() || null,
      createdAt: nowIso,
    };
    s.socialLibrary.unshift(item);
    return { item };
  }
  const slibDel = /^\/social\/library\/([^/]+)$/.exec(path);
  if (slibDel && method === "DELETE") {
    s.socialLibrary = s.socialLibrary.filter((x) => x.id !== slibDel[1]);
    return { ok: true };
  }
  if (path === "/social/analytics" && method === "GET") return { ...s.socialAnalytics, range: Number(params.range) || 30 };
  if (path === "/social/analytics/sync" && method === "POST") {
    s.socialAnalytics.syncedAt = nowIso;
    return { ok: true, synced: 3 };
  }

  // Team, Apps Connections, Domains
  if (path === "/team" && method === "GET") return s.team;
  if (path === "/team/invites" && method === "POST") {
    const b = (body ?? {}) as { email?: string; role?: string };
    const email = (b.email ?? "").trim();
    if (!email || !email.includes("@")) throw new ApiError(422, "validation_failed", "Enter a valid email address.");
    const inv = { id: `inv_${++s.seq}`, email, role: b.role || "member", status: "pending", expiresAt: isoFrom(nowIso, 7) };
    s.team.invites.unshift(inv);
    return inv;
  }
  const invDel = /^\/team\/invites\/([^/]+)$/.exec(path);
  if (invDel && method === "DELETE") {
    s.team.invites = s.team.invites.filter((x) => x.id !== invDel[1]);
    return { ok: true };
  }
  const memPatch = /^\/team\/members\/([^/]+)$/.exec(path);
  if (memPatch && method === "PATCH") {
    const m = s.team.members.find((x) => x.userId === memPatch[1]);
    if (m && (body as { role?: string })?.role) m.role = (body as { role: string }).role;
    return { ok: true };
  }

  if (path === "/domains" && method === "GET") return { domains: s.domains };
  if (path === "/domains" && method === "POST") {
    const b = (body ?? {}) as { name?: string; domain?: string };
    const domain = String(b.name ?? b.domain ?? "").trim().toLowerCase();
    if (!domain || !domain.includes(".")) throw new ApiError(422, "validation_failed", "Enter a valid domain name.");
    const d: DomainItem = {
      id: `dom_${++s.seq}`,
      name: domain,
      status: "pending",
      records: [
        { type: "MX", host: "@", value: "mx.multies.si", ok: false },
        { type: "TXT", host: "@", value: "v=spf1 include:_spf.multies.si ~all", ok: false },
      ],
      lastCheck: null,
    };
    s.domains.push(d);
    return { domain: d };
  }
  const domVerify = /^\/domains\/([^/]+)\/verify$/.exec(path);
  if (domVerify && method === "POST") {
    const d = s.domains.find((x) => x.id === domVerify[1]);
    if (d) {
      d.status = "verified";
      d.records?.forEach((r) => { r.ok = true; });
      d.lastCheck = {
        checkedAt: nowIso,
        verified: true,
        records: [
          { id: "mx", status: "pass" },
          { id: "spf", status: "pass" },
          { id: "dkim", status: "pass" },
        ],
      };
    }
    return { domain: d };
  }
  const domDel = /^\/domains\/([^/]+)$/.exec(path);
  if (domDel && method === "DELETE") {
    s.domains = s.domains.filter((x) => x.id !== domDel[1]);
    return { ok: true };
  }

  // Workspace Admin Console (/api/org/*)
  if (path === "/org" && method === "GET") {
    return {
      organization: { id: "org_sample", name: "Harbour Coffee Co" },
      plan: { name: "Business" },
      usage: { seats: s.team.members.length, mailboxes: 2, domains: s.domains.length },
    };
  }
  if (path === "/org/admin/overview" && method === "GET") {
    const ov: AdminOverviewData = {
      counts: {
        members: s.team.members.length,
        teamMailboxes: 1,
        personalMailboxes: 1,
        domains: s.domains.length,
        openTasks: work.tasks.filter((t) => t.status !== "done").length,
        activeDelegations: s.delegations.length,
      },
    };
    return ov;
  }
  if (path === "/org/policies" && method === "GET") return { policy: s.policy };
  if (path === "/org/policies" && method === "PUT") {
    Object.assign(s.policy, (body ?? {}) as Partial<WorkspacePolicy>);
    return { policy: s.policy };
  }
  if (path === "/org/delegations" && method === "GET") return { delegations: s.delegations };
  const delRevoke = /^\/org\/delegations\/([^/]+)\/([^/]+)$/.exec(path);
  if (delRevoke && method === "DELETE") {
    s.delegations = s.delegations.filter((d) => !(d.mailboxId === delRevoke[1] && (d.delegateUserId ?? d.userId) === delRevoke[2]));
    return { ok: true };
  }
  if (path === "/org/sso/providers" && method === "GET") return { providers: s.ssoProviders };
  if (path === "/org/scim/tokens" && method === "GET") return { tokens: s.scimTokens };

  // Account Security, Auth0 MFA, Passkeys & Devices
  if (path === "/account/auth0-mfa" && method === "GET") return s.auth0Mfa;
  if (path === "/account/auth0-mfa/enroll" && method === "POST") {
    return { ok: true, ticketUrl: null, fallbackStepUpUrl: "/app/settings/account?stepup=mfa" };
  }
  const mfaDel = /^\/account\/auth0-mfa\/([^/]+)$/.exec(path);
  if (mfaDel && method === "DELETE") {
    s.auth0Mfa.methods = s.auth0Mfa.methods.filter((m) => m.id !== mfaDel[1]);
    s.auth0Mfa.enrolled = s.auth0Mfa.methods.length > 0;
    return { ok: true, status: s.auth0Mfa };
  }
  if (path === "/account/sessions" && method === "GET") return { sessions: s.accountSessions };
  const sesRevoke = /^\/account\/sessions\/([^/]+)\/revoke$/.exec(path);
  if (sesRevoke && method === "POST") {
    s.accountSessions = s.accountSessions.filter((x) => x.id !== sesRevoke[1] || x.current);
    return { ok: true };
  }
  if (path === "/passkeys" && method === "GET") return { passkeys: s.passkeys };

  return undefined;
}

function recountAiControl(s: SampleMpar5) {
  s.aiControl.counts.active = s.aiControl.items.filter((x) => x.active).length;
  s.aiControl.counts.paused = s.aiControl.items.filter((x) => !x.active).length;
}

function syncAgentActive(s: SampleMpar5, id: string, active: boolean) {
  const inbox = s.agentInboxes.find((x) => x.id === id);
  if (inbox) {
    inbox.status = active ? "active" : "paused";
    inbox.paused = !active;
  }
  const teamAgent = s.teamAgents.find((x) => x.userId === id || x.inbox?.id === id);
  if (teamAgent) {
    teamAgent.disabled = !active;
    teamAgent.paused = !active;
  }
  const ctrl = s.aiControl.items.find((x) => x.id === id && x.kind === "agent");
  if (ctrl) {
    ctrl.active = active;
  }
  recountAiControl(s);
}

function isoFrom(baseIso: string, addDays: number): string {
  const t = Date.parse(baseIso) + addDays * 86_400_000;
  return new Date(t).toISOString();
}
