/**
 * M2 (1.10.10): the More grid on the phone, from the web's one menu model (GET /api/nav/menu, web R121). Pure data and
 * functions (no React): which sections and pages the server says this person can open, the count on each tile, where a
 * page opens (a screen in the app, else the web page in the in-app browser) and the person's own hidden sections.
 * When the server has no menu (an older server, an error, offline with nothing saved) the app shows FALLBACK_MENU:
 * only what the app itself can open today.
 */
import type { IconName, TileColor } from "@/components/ui";
import type { Counts } from "./counts";

export interface MenuPage { to: string; label: string; icon: string; count?: string; whenUsed?: string }
export interface MenuSection { id: string; label: string; icon: string; to: string; pages: MenuPage[] }
export interface NavMenu { version: number; navP2: boolean; sections: MenuSection[]; mailSetup: { to: string; label: string }[] }

const str = (v: unknown, max = 120): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);
const appPath = (v: unknown): string | null => { const s = str(v, 300); return s && s.startsWith("/app") ? s : null; };

/** Only a well formed answer survives; anything else is null and the app falls back. Unknown fields are dropped. */
export function parseMenu(raw: unknown): NavMenu | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.version !== "number" || o.version < 1 || !Array.isArray(o.sections)) return null;
  const sections: MenuSection[] = [];
  for (const s of o.sections as unknown[]) {
    if (!s || typeof s !== "object") continue;
    const r = s as Record<string, unknown>;
    const id = str(r.id, 40); const label = str(r.label); const to = appPath(r.to);
    if (!id || !label || !to || !Array.isArray(r.pages)) continue;
    const pages: MenuPage[] = [];
    for (const p of r.pages as unknown[]) {
      if (!p || typeof p !== "object") continue;
      const q = p as Record<string, unknown>;
      const pto = appPath(q.to); const pl = str(q.label);
      if (!pto || !pl) continue;
      pages.push({ to: pto, label: pl, icon: str(q.icon, 40) ?? "", ...(str(q.count, 60) ? { count: q.count as string } : {}),
        ...(str(q.whenUsed, 200)?.startsWith("/api/") ? { whenUsed: q.whenUsed as string } : {}) });
    }
    if (pages.length) sections.push({ id, label, icon: str(r.icon, 40) ?? "", to, pages });
  }
  if (!sections.length) return null;
  const mailSetup = Array.isArray(o.mailSetup) ? (o.mailSetup as unknown[]).flatMap((m) => {
    const r = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
    const to = appPath(r.to); const label = str(r.label);
    return to && label ? [{ to, label }] : [];
  }) : [];
  return { version: o.version, navP2: o.navP2 === true, sections, mailSetup };
}

/** What the app can open by itself today, in the web's order. Shown when the server has no menu for us. */
export const FALLBACK_MENU: NavMenu = {
  version: 0, navP2: false, mailSetup: [],
  sections: [
    { id: "home", label: "Home", icon: "home", to: "/app/my-work", pages: [
      { to: "/app/my-work", label: "My Work", icon: "today" },
      { to: "/app/notifications", label: "Notifications", icon: "bell", count: "notifications.unread" },
      { to: "/app/approvals", label: "Approvals", icon: "approvals" },
    ] },
    { id: "mail", label: "Mail", icon: "mail", to: "/app/mail", pages: [{ to: "/app/mail", label: "Mail", icon: "mail", count: "mail.inbox" }] },
    { id: "chat", label: "Chat", icon: "chat", to: "/app/chat", pages: [
      { to: "/app/chat", label: "Chat", icon: "chat", count: "chat.unread" },
      { to: "/app/meetings", label: "Meetings", icon: "meetings" },
    ] },
    { id: "tasks", label: "Tasks", icon: "tasks", to: "/app/tasks", pages: [
      { to: "/app/tasks", label: "All tasks", icon: "tasks" },
      { to: "/app/portfolio", label: "Portfolio", icon: "portfolio" },
    ] },
    { id: "docs", label: "Docs", icon: "docs", to: "/app/docs", pages: [
      { to: "/app/docs", label: "Docs", icon: "docs" },
      { to: "/app/files", label: "Files", icon: "files" },
    ] },
    { id: "social", label: "Social", icon: "social", to: "/app/social", pages: [{ to: "/app/social", label: "Planner", icon: "planner" }] },
    { id: "contacts", label: "Contacts", icon: "contacts", to: "/app/contacts", pages: [{ to: "/app/contacts", label: "People", icon: "people" }] },
    { id: "tools", label: "Tools", icon: "tools", to: "/app/tools", pages: [{ to: "/app/tools", label: "Tools", icon: "tools" }] },
    { id: "agents", label: "Agents", icon: "agents", to: "/app/agents", pages: [{ to: "/app/automations/runs", label: "Runs", icon: "activity" }] },
    { id: "workspace", label: "Settings", icon: "workspace", to: "/app/settings", pages: [
      { to: "/app/settings", label: "Settings", icon: "settings" },
      { to: "/app/activity", label: "Activity", icon: "activity" },
    ] },
  ],
};

/** Web menu icons to the app's icon names. */
const ICON: Record<string, IconName> = {
  home: "home", mail: "mail", tasks: "tasks", docs: "doc", tools: "wrench", chat: "chat", dashboards: "columns", workspace: "settings",
  today: "today", overview: "compass", bell: "bell", triage: "filter", approvals: "approvals", activity: "activity", sharedInbox: "inbox",
  mailboxes: "mail-open", domains: "globe", deliverability: "send", goals: "flag", portfolio: "briefcase", timesheet: "clock",
  templates: "layers", automations: "zap", files: "hard-drive", forms: "list", meetings: "meeting", booking: "calendar", contacts: "users",
  reports: "file-text", agents: "bot", integrations: "link", connections: "link", settings: "settings", operator: "shield",
  convert: "refresh-cw", social: "at-sign", planner: "calendar", posts: "edit", accounts: "user-check", library: "layers", help: "life-buoy",
  socialInbox: "inbox", analytics: "activity", sites: "globe", people: "user", deals: "dollar-sign",
  spaces: "users", lobby: "home", aiControl: "shield", admin: "shield", team: "users", security: "lock",
};
export const iconFor = (key: string): IconName => ICON[key] ?? "more-horizontal";

const COLOR: Record<string, TileColor> = {
  home: "brand", mail: "blue", chat: "green", tasks: "orange", docs: "indigo", social: "pink", contacts: "teal", tools: "gray",
  dashboards: "yellow", agents: "purple", workspace: "gray",
};
export const colorFor = (sectionId: string): TileColor => COLOR[sectionId] ?? "blue";

/** Web pages the app has its own screen for. Anything else opens the web page in the in-app browser. */
const NATIVE: Record<string, string> = {
  "/app": "/today", "/app/my-work": "/today", "/app/notifications": "/notifications", "/app/approvals": "/review",
  "/app/mail": "/inbox", "/app/chat": "/chat", "/app/channels": "/channels", "/app/settings/channels": "/channels", "/app/meetings": "/meetings", "/app/tasks": "/tasks", "/app/portfolio": "/portfolio",
  "/app/docs": "/docs", "/app/files": "/files", "/app/social": "/social", "/app/contacts": "/contacts", "/app/deals": "/deals", "/app/expenses": "/expenses", "/app/tools": "/tools",
  "/app/automations/runs": "/runs", "/app/activity": "/notifications", "/app/settings": "/settings",
  // M3 (1.10.11): new app screens, and web pages an existing app screen already covers.
  "/app/people": "/people", "/app/goals": "/goals", "/app/forms": "/forms", "/app/time": "/time", "/app/automations": "/automations",
  "/app/triage": "/notifications", "/app/inbox": "/inbox?scope=shared", "/app/tools/convert": "/tools",
  "/app/social/inbox": "/social?tab=inbox", "/app/social/posts": "/social?tab=posts", "/app/social/new": "/social?tab=new", "/app/social/accounts": "/social?tab=accounts",
  "/app/mailboxes": "/email-setup",
  "/app/settings/mail": "/mail-settings", "/app/settings/mailboxes": "/email-setup",
  "/app/settings/billing": "/billing",
  "/app/settings/notifications": "/notification-settings",
  "/app/settings/appearance": "/appearance",
  "/app/settings/mail-archive": "/mail-archive",
  // M4: invoices (read, share, pay state), the booking page with upcoming bookings, short links.
  "/app/contacts/invoices": "/invoices", "/app/scheduling": "/scheduling", "/app/tools/links": "/links",
  // MPAR3 (1.10.15): Calendar with its settings, and One inbox.
  "/app/calendar": "/calendar", "/app/settings/calendar": "/calendar-settings", "/app/one-inbox": "/one-inbox",
  // MPAR4: Workspace AI Ask, Contracts, Tables, Sites, Helpdesk, Help Center.
  "/app/ai": "/ask", "/app/tools/ask": "/ask",
  "/app/tools/contracts": "/contracts", "/app/templates": "/templates",
  "/app/tables": "/tables",
  "/app/docs/sites": "/sites",
  "/app/inbox/helpdesk": "/helpdesk", "/app/docs/help-center": "/help-center",
  // MPAR5 (1.10.21): Spaces, Lobby, Dashboards, Reports, Agents, AI Control, Templates, Link Library, Social tabs, Team/Admin/Security.
  "/app/spaces": "/spaces", "/app/lobby": "/lobby",
  "/app/dashboards": "/dashboards", "/app/reports": "/reports",
  "/app/agents": "/agents", "/app/ai-control": "/ai-control",
  "/app/docs/links": "/link-library",
  "/app/social/library": "/social?tab=library", "/app/social/analytics": "/social?tab=analytics",
  "/app/settings/team": "/team-manage",
  "/app/settings/connections": "/connections", "/app/settings/apps": "/connections",
  "/app/settings/domains": "/domains", "/app/domains": "/domains",
  "/app/settings/admin": "/admin-console",
  "/app/settings/delegations": "/admin-console?tab=delegations",
  "/app/settings/sso": "/admin-console?tab=sso",
  "/app/settings/security": "/security-devices", "/app/settings/account": "/security-devices",
  // Lead CRM native screens
  "/app/leads": "/leads",
  "/app/leads/sequences": "/leads-actions",
  "/app/contacts/content": "/leads-content",
  "/app/leads/team": "/leads-team",
};
/** The app screen for a web page, or null when it opens on the web. Tasks needs the app's tasks switch. */
export function nativeRoute(to: string, opts: { tasks: boolean } = { tasks: true }): string | null {
  const path = to.split(/[?#]/)[0].replace(/\/+$/, "") || "/app";
  if (path === "/app/tasks" && !opts.tasks) return null;
  const inv = /^\/app\/contacts\/invoices\/([^/]+)$/.exec(path);
  if (inv) return `/invoice/${inv[1]}`;
  const spg = /^\/app\/docs\/sites\/([^/]+)$/.exec(path);
  if (spg) return `/site-page/${spg[1]}`;
  const tbl = /^\/app\/tables\/([^/]+)$/.exec(path);
  if (tbl) return `/table/${tbl[1]}`;
  const spc = /^\/app\/spaces\/([^/]+)$/.exec(path);
  if (spc) return `/space/${spc[1]}`;
  return NATIVE[path] ?? null;
}

/**
 * Canonical native destination used to detect duplicate buttons that open the exact same mobile screen
 * (for example /app/social and /app/social/posts both land on the Posts tab of /social).
 */
export function canonicalNativeTarget(to: string, opts: { tasks: boolean } = { tasks: true }): string | null {
  const n = nativeRoute(to, opts);
  if (!n) return null;
  return n === "/social" ? "/social?tab=posts" : n;
}

/**
 * Deduplicate pages in a More section by canonical mobile destination (not raw web URL), so two rows like
 * Connections (/app/settings/apps and /app/settings/connections) or Mail / Shared inbox never open the same screen twice.
 */
export function dedupeSectionPages<T extends { to: string; label: string }>(pages: readonly T[], opts: { tasks: boolean } = { tasks: true }): T[] {
  const hasSocialPosts = pages.some((p) => p.to.split(/[?#]/)[0].replace(/\/+$/, "") === "/app/social/posts");
  const seenNative = new Set<string>();
  const seenWeb = new Set<string>();
  const out: T[] = [];
  for (const p of pages) {
    const cleanTo = p.to.split(/[?#]/)[0].replace(/\/+$/, "") || "/app";
    if (cleanTo === "/app/social" && hasSocialPosts) continue;
    const canon = canonicalNativeTarget(p.to, opts);
    if (canon) {
      if (seenNative.has(canon)) continue;
      seenNative.add(canon);
    } else {
      if (seenWeb.has(cleanTo)) continue;
      seenWeb.add(cleanTo);
    }
    out.push(p);
  }
  return out;
}

/** The number a count key names in GET /api/counts ("mail.inbox", "triage"). 0 when missing. */
export function countOf(counts: Counts | null | undefined, key: string | undefined): number {
  if (!counts || !key) return 0;
  let v: unknown = counts;
  for (const part of key.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[part] : undefined;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/** One number per tile: the sum of its pages' counts, the same number the web's More sheet shows. */
export const sectionCount = (s: MenuSection, counts: Counts | null | undefined) => s.pages.reduce((n, p) => n + countOf(counts, p.count), 0);

/** Short words for a count on a tile, for screen readers too. */
export const countText = (n: number) => (n > 99 ? "99+" : String(n));

/** Home and Settings always stay, as on the web: there must be a way home and a way to undo hiding. */
export const UNHIDEABLE = ["home", "workspace"] as const;
export const canHide = (id: string) => !(UNHIDEABLE as readonly string[]).includes(id);

export function cleanHidden(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const x of raw) if (typeof x === "string" && x.length <= 40 && canHide(x) && !out.includes(x)) out.push(x);
  return out.slice(0, 20);
}
export const visibleSections = (m: NavMenu, hidden: readonly string[]) => m.sections.filter((s) => !canHide(s.id) || !hidden.includes(s.id));

/** Resolve shortcuts from the visible server menu, including older menus with Inbox under Mail. */
export function moreShortcuts(sections: readonly MenuSection[], flags?: Record<string, unknown>) {
  const visible = new Set(sections.flatMap((s) => s.pages.map((p) => p.to)));
  if (flags?.inboxTd6 === true && sections.some((s) => s.id === "mail")) visible.add("/app/one-inbox");
  if (flags?.inboxTd6 === false) visible.delete("/app/one-inbox");
  const shortcuts = [
    { id: "inbox", to: "/app/one-inbox", label: "Inbox", icon: "inbox" },
    { id: "docs", to: "/app/docs", label: "Docs", icon: "doc" },
    { id: "forms", to: "/app/forms", label: "Forms", icon: "list" },
    { id: "contacts", to: "/app/contacts", label: "Contacts", icon: "users" },
  ] as const;
  return shortcuts.flatMap((s) => {
    const route = visible.has(s.to) && nativeRoute(s.to);
    return route ? [{ ...s, route }] : [];
  });
}

/** Drops pages the server marked "shown once used" when the workspace does not use them (Sites before a site exists). */
export function withUsed(m: NavMenu, used: Record<string, boolean>): NavMenu {
  const sections = m.sections.map((s) => ({ ...s, pages: s.pages.filter((p) => !p.whenUsed || used[p.whenUsed] === true) })).filter((s) => s.pages.length > 0);
  return { ...m, sections };
}

/**
 * Pages the web reaches from inside a section's own pages (not in the menu model), that the app lists in that section
 * when the workspace has them switched on (GET /api/config flags): Expenses and Invoices live under Contacts on the web.
 * The server still decides who may open them.
 */
export function sectionExtras(sectionId: string, flags: Record<string, unknown> | null | undefined, have: readonly string[], opts?: { role?: string | null }): MenuPage[] {
  const on = (k: string) => !!flags && flags[k] === true;
  const notExplicitlyOff = (k: string) => !flags || flags[k] !== false;
  const out: MenuPage[] = [];
  if (sectionId === "home") {
    out.push({ to: "/app/lobby", label: "Company Lobby", icon: "lobby" });
    out.push({ to: "/app/spaces", label: "Team Spaces", icon: "spaces" });
  }
  if (sectionId === "tasks") {
    out.push({ to: "/app/calendar", label: "Calendar", icon: "calendar" });
    out.push({ to: "/app/templates", label: "Templates", icon: "templates" });
  }
  if (sectionId === "mail") {
    if (on("inboxTd6")) out.push({ to: "/app/one-inbox", label: "Inbox", icon: "inbox" });
    if (on("helpdesk")) out.push({ to: "/app/inbox/helpdesk", label: "Helpdesk", icon: "help" });
  }
  if (sectionId === "dashboards") {
    out.push({ to: "/app/dashboards", label: "Dashboards", icon: "dashboards" });
    out.push({ to: "/app/reports", label: "Reports", icon: "reports" });
  }
  if (sectionId === "agents") {
    if (on("askR110")) out.push({ to: "/app/ai", label: "Workspace AI", icon: "agents" });
    out.push({ to: "/app/ai-control", label: "AI Control", icon: "aiControl" });
  }
  if (sectionId === "chat") {
    out.push({ to: "/app/channels", label: "WhatsApp & Channels", icon: "chat" });
  }
  if (sectionId === "tools" && on("contractsR108")) out.push({ to: "/app/tools/contracts", label: "Contracts", icon: "reports" });
  if (sectionId === "docs") {
    if (on("tablesR125")) out.push({ to: "/app/tables", label: "Tables", icon: "columns" });
    if (notExplicitlyOff("docsPlus")) out.push({ to: "/app/docs/links", label: "Link Library", icon: "library" });
  }
  if (sectionId === "social") {
    if (notExplicitlyOff("socialP2")) out.push({ to: "/app/social/library", label: "Library", icon: "library" });
    if (notExplicitlyOff("socialP2b")) out.push({ to: "/app/social/analytics", label: "Analytics", icon: "analytics" });
  }
  if (sectionId === "contacts") {
    out.push({ to: "/app/people", label: "Team", icon: "people" }); // M3: was only in Settings
    if (on("expenses")) out.push({ to: "/app/expenses", label: "Expenses", icon: "deals" });
    if (on("invoices")) out.push({ to: "/app/contacts/invoices", label: "Invoices", icon: "reports" });
  }
  if (sectionId === "workspace") {
    const canAdmin = opts ? (opts.role === "owner" || opts.role === "admin") : true;
    out.push({ to: "/app/settings/team", label: "Team & Invites", icon: "team" });
    out.push({ to: "/app/settings/connections", label: "Connections", icon: "connections" });
    out.push({ to: "/app/settings/domains", label: "Domains", icon: "domains" });
    if (canAdmin) out.push({ to: "/app/settings/admin", label: "Admin Console", icon: "admin" });
    out.push({ to: "/app/settings/security", label: "Security & Devices", icon: "security" });
  }
  const haveNative = new Set(have.map((h) => canonicalNativeTarget(h)).filter((x): x is string => !!x));
  return out.filter((p) => {
    if (have.includes(p.to)) return false;
    const canon = canonicalNativeTarget(p.to);
    return !canon || !haveNative.has(canon);
  });
}

/**
 * Resolves whether tapping a More grid tile should open a single native screen directly (saving a redundant
 * intermediate menu tap) or push `/more/[section]` to choose between multiple distinct pages.
 */
export function singlePageTarget(
  s: MenuSection,
  cfgFlags: Record<string, unknown> | undefined,
  mailSetup: readonly { to: string; label: string }[] | undefined,
  tasksOn: boolean,
): { kind: "direct"; to: string } | { kind: "section" } {
  // Workspace Settings (`settings.tsx`) already hosts every setting screen in one clean grouped list.
  if (s.id === "workspace") return { kind: "direct", to: "/app/settings" };
  const extras = sectionExtras(s.id, cfgFlags, s.pages.map((p) => p.to));
  const combined = [...s.pages, ...extras, ...(s.id === "workspace" && mailSetup ? mailSetup : [])];
  const deduped = dedupeSectionPages(combined, { tasks: tasksOn });
  if (deduped.length === 1) return { kind: "direct", to: deduped[0]!.to };
  return { kind: "section" };
}
