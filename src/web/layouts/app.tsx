import { setDisplayLocale } from "@/web/lib/date-input";
import { badgeCount } from "@/web/lib/format-count";
import { pageFrameClass, pageWidth } from "@/web/lib/page-width"; // R75: page widths next to the sidebar
import { Suspense, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HostSlot, useStableHost } from "./stable-host"; // R100: the page survives the 1024 px layout switch
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDevices, IconLayers, IconFlag, IconMapPin, IconActivity, IconAgent, IconAttachment, IconMegaphone, IconBell, IconBriefcase, IconCalendarClock, IconChart, IconChats, IconCheck, IconChevronsUpDown, IconClipboardCheck, IconClipboardList, IconClose, IconContacts, IconDashboard, IconDocs, IconFlask, IconGlobe, IconInbox, IconKeyboard, IconLogOut, IconMenu, IconMessageCircle, IconPlug, IconPlus, IconSearch, IconSettings, IconShield, IconShieldCheck, IconSparkle, IconTarget, IconTasks, IconTeam, IconTemplate, IconTimer, IconToday, IconTodo, IconUserCog, IconVideo, IconWrench, IconZap, type IconComponent } from "@/web/components/ui/icon";
import { Logo } from "@/web/components/logo";
import { BrandTokens, WorkspaceMark, WorkspaceWideLogo } from "@/web/lib/brand"; // R77: workspace brand
import { AppearanceControl } from "@/web/components/theme";
import { Avatar, Kbd } from "@/web/components/ui/misc";
import { UpdatePill } from "@/web/components/update-pill"; // R32
import { PaletteHost } from "@/web/components/palette-host"; // R31: the menu itself loads on demand
import { useMaisyPreferences } from "@/web/maisy/preferences";
import { AiSidecarHost } from "@/web/components/ai-sidecar-host"; // Wave K1: lazy Cmd+J AI sidecar
import { ChecklistRing, openGetStarted, openToursList, toursKey, useToursMe, useTourStore } from "@/web/components/tours-r130-entry"; // R130
const ToursHost = lazyPage(() => import("@/web/components/tours-r130"), "ToursHost", { quiet: true });
import { OPEN_CUSTOMISE_MENU_EVENT } from "@/web/lib/customise-menu";
import { OPEN_FEEDBACK_EVENT, OPEN_SHORTCUTS_EVENT, openAiSidecar, openFeedbackDialog, openPalette, openShortcutsSheet } from "@/web/lib/shortcut-events";
import { useAfterFirstPaint } from "@/web/lib/after-first-paint";
const ShortcutsHost = lazyPage(() => import("@/web/components/shortcuts-sheet"), "ShortcutsHost", { quiet: true }); // R30
const FeedbackHost = lazyPage(() => import("@/web/components/feedback-dialog"), "FeedbackHost", { quiet: true });
import { PhoneTabBar } from "@/web/components/phone-tab-bar"; // R46 mobile web
import { watchKeyboardInset } from "@/web/lib/keyboard-inset"; // R49 mobile web
// R31 / R40: the call dock, timer chip, menu customisation, desktop resizable panels and onboarding load on demand.
const CallDockHost = lazyPage(() => import("@/web/pages/app/work/call-r23"), "CallDockHost", { quiet: true });
const Onboarding = lazyPage(() => import("@/web/pages/app/onboarding"), "Onboarding");
const TimerChip = lazyPage(() => import("@/web/components/timer-chip"), "TimerChip", { quiet: true });
const MaisySettings = lazyPage(() => import("@/web/maisy/settings"), "MaisySettings", { quiet: true });
const CustomiseMenuHost = lazyPage(() => import("@/web/components/nav-p2-r121"), "CustomiseMenuHost", { quiet: true });
const MoreSheet = lazyPage(() => import("@/web/components/nav-p2-r121"), "MoreSheet", { quiet: true });
const DesktopShellPanels = lazyPage(() => import("./desktop-shell-r79"), "DesktopShellPanels", { quiet: true });
import { Menu, MenuItem, MenuLabel } from "@/web/components/ui/menu";
import { useWhatsNew } from "@/web/lib/whats-new"; // R53 (MB-133)
import { pickAnnouncement, qk, useConfig, useMe, useWorkspaces } from "@/web/lib/queries";
import { useDemoSeedCatchUp } from "@/web/lib/demo";
import type { Me } from "@/web/lib/types";
import { Dialog } from "@/web/components/ui/dialog";
import { ReadOnlyBanner } from "@/web/lib/read-only";
import { Button } from "@/web/components/ui/button";
import { Field, Input } from "@/web/components/ui/input";
import type { AuthProviders } from "@/web/lib/auth-client";
// R45 (MB-203): the auth client (14 KB) loads when someone signs out, not with every page's first load.
const authClientModule = () => import("@/web/lib/auth-client");
import { clearOfflineData } from "@/web/lib/sw-client"; // R32
import { scopeOf, setOfflineScope } from "@/web/lib/offline-lists"; // R33
import { OfflineBanner } from "@/web/components/offline-banner-r32"; // R32
const ImpersonationBanner = lazyPage(() => import("@/web/components/impersonation-banner"), "ImpersonationBanner", { quiet: true }); // OPS1 impersonation
const AnnouncementBanner = lazyPage(() => import("@/web/components/announcement-banner"), "AnnouncementBanner", { quiet: true }); // OPS1 announcements
import { useAnnounceWorkspace, useBehindWorkspace, WorkspaceSwitchedBanner } from "@/web/components/workspace-switched-banner-r58"; // R58 (MB-245)
import { workspaceTabs } from "@/web/lib/workspace-tabs-r58"; // R58 (MB-245)
const PendingInviteBanner = lazyPage(() => import("@/web/components/pending-invite-banner-r39"), "PendingInviteBanner", { quiet: true }); // R39 (MB-202)
const PrivateInboxNotice = lazyPage(() => import("@/web/components/mailbox-privacy-priv1a"), "PrivateInboxNotice", { quiet: true }); // PRIV1a (MB-366)
const JoinInvitePrompt = lazyPage(() => import("@/web/components/join-invite-prompt-r41"), "JoinInvitePrompt"); // R41 (MB-221)

import { api } from "@/web/lib/api";
import { toastError } from "@/web/lib/toast-lazy";
import { endCallForAccountChange } from "@/web/lib/call-session-meet";

/** Wave 3 review Y5: the tab's call ends (and the server hears the person left) before the account or workspace changes. */
const leaveCallForAccountChange = () => endCallForAccountChange((id) => api.post(`/chat/calls/${id}/left`, {}));
import { ONE_INBOX_PATH, useOneInboxCount } from "@/web/lib/one-inbox-td6"; // TD6
import { watchMfaRequired } from "@/web/lib/mfa-watch"; // MPLAT-23
import { clearMeCache, isSignedOut } from "@/web/lib/me-cache"; // R40 (MB-200)
import { ReconnectingPill, ReconnectScreen } from "@/web/components/reconnecting-r40"; // R40 (MB-200)
import { LoadErrorStrip } from "@/web/components/load-error-t1g"; // T1G (T1-8)
import { browserTimeZone, initials, setDisplayTimeZone } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import { AppSkeleton } from "./app-skeleton";
import { PLAN_NAMES } from "@/shared/plan-names";
import { prefetchWhenIdle } from "@/web/lib/prefetch";
import { useCollapsingTitle } from "@/web/lib/large-title";
import { badgeTotal, mailBadgeCount, useCounts, useTitleCount } from "@/web/lib/counts"; // R34: one counts query for every badge
import { useOpenReportCount } from "@/web/lib/open-report-count"; // R35 (R45: its own module, not the moderation page)
import { lazyPage } from "@/web/components/lazy-page";
import type { TwoStepGateProps } from "@/web/components/two-step-gate";
import { Spinner } from "@/web/components/ui/spinner";
import { setLayoutUser, sidebarHiddenOn, useLayout } from "@/web/lib/layout-prefs"; // R79
import { useMediaQuery } from "@/web/lib/use-compact";
import { Breadcrumbs, ContextSidebar, CreateMenu, IconRail, MOD, SearchEntry, ViewMenu, useSidebarShortcut, type NavCounts } from "./shell"; // R79
import { registerAppTitleResolver } from "@/web/components/seo";
import { pageTitle, sectionFor, setNavModel, visibleSections } from "./shell-nav"; // R79; R82F (MB-283) titles; R121 model
import { addEnglish, tr, tl } from "@/web/i18n"; // R104
import { enApp } from "@/web/i18n/en-app"; // R104

addEnglish(enApp);
registerAppTitleResolver(pageTitle);

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

type NavItem = { to: string; label: string; icon: IconComponent; end?: boolean; group: "work" | "mail" | "admin" };
const nav: NavItem[] = [
  { to: "/app/my-work", label: "My Work", icon: IconToday, group: "work" },
  { to: "/app", label: "Overview", icon: IconDashboard, end: true, group: "work" },
  { to: "/app/lobby", label: "Company lobby", icon: IconDashboard, group: "work" },
  { to: "/app/spaces", label: "Spaces", icon: IconSettings, group: "work" },
  { to: "/app/notifications", label: "Notifications", icon: IconBell, group: "work" },
  { to: "/app/chat", label: "Chat", icon: IconMessageCircle, group: "work" },
  { to: "/app/tasks", label: "Tasks", icon: IconTasks, group: "work" },
  { to: "/app/triage", label: "Triage", icon: IconTodo, group: "work" },
  { to: "/app/docs", label: "Docs", icon: IconDocs, group: "work" },
  { to: "/app/social", label: "Social", icon: IconMegaphone, group: "work" }, // P1 layout: posting left Settings
  { to: "/app/agents", label: "Agents", icon: IconAgent, group: "work" }, // P1 layout: a daily tool, not a setting
  { to: "/app/meetings", label: "Meetings", icon: IconVideo, group: "work" },
  { to: "/app/goals", label: "Goals", icon: IconTarget, group: "work" },
  { to: "/app/contacts", label: "Contacts", icon: IconContacts, group: "work" },
  { to: "/app/time", label: "Timesheet", icon: IconTimer, group: "work" },
  { to: "/app/forms", label: "Forms", icon: IconClipboardList, group: "work" },
  { to: "/app/dashboards", label: "Dashboards", icon: IconDashboard, group: "work" }, // R24.3
  { to: "/app/reports", label: "Reports", icon: IconChart, group: "work" },
  { to: "/app/portfolio", label: "Portfolio", icon: IconBriefcase, group: "work" },
  { to: "/app/templates", label: "Project templates", icon: IconTemplate, group: "work" },
  { to: "/app/automations", label: "Automations", icon: IconZap, group: "work" },
  { to: "/app/mail", label: "Mail", icon: IconInbox, group: "mail" },
  { to: "/app/inbox", label: "Shared", icon: IconChats, group: "mail" },
  { to: "/app/mailboxes", label: "Mailboxes", icon: IconTeam, group: "mail" },
  { to: "/app/domains", label: "Domains", icon: IconGlobe, group: "mail" },
  { to: "/app/deliverability", label: "Deliverability", icon: IconShieldCheck, group: "mail" },
  { to: "/app/approvals", label: "Approvals", icon: IconClipboardCheck, group: "admin" },
  { to: "/app/settings/apps", label: "Connections", icon: IconPlug, group: "admin" }, // R82F (MB-279): the one home for outside apps
  { to: "/app/activity", label: "Activity", icon: IconActivity, group: "admin" },
  { to: "/app/settings", label: "Settings", icon: IconSettings, group: "admin" },
];
// "Workspace", not "Admin": everyone sees this group (settings, people, billing); the operator's console is gated separately.
// P1 layout: the group is called Settings, like the rail.
const GROUP_LABEL = { work: "Work", mail: "Mail", admin: "Settings" } as const;

/** Nav items in their groups, in the order the groups first appear. */
function navGroups(items: NavItem[]): { group: NavItem["group"]; items: NavItem[] }[] {
  const out: { group: NavItem["group"]; items: NavItem[] }[] = [];
  for (const it of items) { const last = out[out.length - 1]; if (last && last.group === it.group) last.items.push(it); else out.push({ group: it.group, items: [it] }); }
  return out;
}

/** Tools P1: Tools sits under Docs when the server has Tools on. */
const withTools = (items: NavItem[], files = false): NavItem[] => items.flatMap((n) => (n.to === "/app/docs" ? [n, { to: "/app/tools", label: "Tools", icon: IconWrench, group: "work" as const },
  // Tools P2 (16): Files (smart folders of mail attachments) under Tools, while the folders feature is on.
  ...(files ? [{ to: "/app/files", label: "Files", icon: IconAttachment, group: "work" as const }] : [])] : [n]));

/** The booking page sits under Meetings when the server has scheduling switched on. */
/** TD6: One inbox sits above Notifications in the phone drawer while INBOX_TD6 is on. */
const withOneInbox = (on: boolean, items: NavItem[]): NavItem[] => (on ? items.flatMap((n) => (n.to === "/app/notifications" ? [{ to: ONE_INBOX_PATH, label: "Inbox", icon: IconLayers, group: "work" as const }, n] : [n])) : items);
const withWorkspaceAi = (on: boolean, items: NavItem[]): NavItem[] => (on ? items.flatMap((n) => (n.to === "/app/agents" ? [{ to: "/app/ai", label: "Workspace AI", icon: IconAgent, group: "work" as const }, n] : [n])) : items);
/** Mnet for Multies: Devices sits under Connections in the phone drawer while adding devices is set up (mnetEnroll; the rail has it too). */
const withDevices = (on: boolean, items: NavItem[]): NavItem[] => (on ? items.flatMap((n) => (n.to === "/app/settings/apps" ? [n, { to: "/app/devices", label: "Devices", icon: IconDevices, group: "admin" as const }] : [n])) : items);
const withCrmLeads = (on: boolean, items: NavItem[]): NavItem[] => (on ? items.flatMap((n) => (n.to === "/app/contacts" ? [n, { to: "/app/leads", label: "Leads", icon: IconTodo, group: "work" as const }, { to: "/app/leads/sequences", label: "Follow-Ups", icon: IconZap, group: "work" as const }, { to: "/app/contacts/content", label: "Sales Content", icon: IconDocs, group: "work" as const }, { to: "/app/leads/team", label: "Revenue KPI", icon: IconChart, group: "work" as const }] : [n])) : items);
const withScheduling: NavItem[] = nav.flatMap((n) => (n.to === "/app/meetings" ? [n, { to: "/app/scheduling", label: "Booking page", icon: IconCalendarClock, group: "work" as const }] : [n]));

const DRAWER_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const visibleFocusables = (root: HTMLElement | null) =>
  Array.from(root?.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE) ?? []).filter(
    (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden",
  );

const WorkspaceSupportDialog = lazyPage(() => import("@/web/components/workspace-support-dialog"), "WorkspaceSupportDialog", { quiet: true });
const WhatsNewDialog = lazyPage(() => import("@/web/components/whats-new-dialog"), "WhatsNewDialog", { quiet: true });

export function AppLayout() {
  const me = useMe();
  // MPLAT-23: while /me says blocked, every other API answers 403 mfa_required, so the shell's own reads wait until
  // it doesn't (each query below is enabled again then, and starts by itself).
  const blocked = !!me.data?.mfa?.blocked;
  const live = !!me.data?.organization && !blocked;
  const [skipInvite, setSkipInvite] = useState(false); // R41: "Set up my own workspace instead"
  const [mfaNoticeDismissed, setMfaNoticeDismissed] = useState(false); // MPLAT-23
  const [ssoSigningOut, setSsoSigningOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const signingOutRef = useRef(false);
  // R33: stored list copies are keyed by this person and workspace; set during render so lists started now see it.
  if (me.data) setOfflineScope(scopeOf(me.data));
  const config = useConfig();
  setNavModel(!!config.data?.navP2); // R121: P2 navigation (NAV_P2_R121); set during render so the rail and titles agree
  // R123: Docs shows Sites when it exists or this person can start one.
  const loc = useLocation();
  // Account and security stays open while blocked (to set a method up there); every other page shows the wall.
  const onAccountPage = loc.pathname.startsWith("/app/settings/account") || loc.pathname.startsWith("/app/settings/security");
  const wallUp = blocked && !onAccountPage;
  const [drawer, setDrawer] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerOpenerRef = useRef<HTMLElement | null>(null);
  const [sitesRequested, setSitesRequested] = useState(false);
  const inDocsOrSites = loc.pathname.startsWith("/app/docs") || loc.pathname.startsWith("/app/sites");
  const sitesUse = useQuery({ queryKey: ["sites", "in-use"], enabled: !!config.data?.sites && live && (inDocsOrSites || sitesRequested || drawer), staleTime: 600_000, refetchOnWindowFocus: false, retry: false, queryFn: () => api.get<{ inUse: boolean; canStart: boolean; canEdit?: boolean }>("/sites/in-use") });
  useDemoSeedCatchUp(!!me.data?.organization?.isDemo);
  useAnnounceWorkspace(me.data?.organization); // R58 (MB-245): other tabs learn which workspace is open
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null);
  const barTitle = useCollapsingTitle(mainEl, loc.pathname); // R35: large title folds into the bar on phones
  const navigate = useNavigate();
  useEffect(() => {
    if (!live) return;
    const openNotifications = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || (event.code !== "KeyT" && event.key.toLowerCase() !== "t")) return;
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest("input, textarea, select, [role=dialog]"))) return;
      event.preventDefault();
      void navigate("/app/notifications");
    };
    window.addEventListener("keydown", openNotifications);
    return () => window.removeEventListener("keydown", openNotifications);
  }, [live, navigate]);
  const qc = useQueryClient();
  const [hostsReady, setHostsReady] = useState(false);
  const [customiseMounted, setCustomiseMounted] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const painted = useAfterFirstPaint();
  const [shortcutsTriggered, setShortcutsTriggered] = useState(false);
  const tourStore = useTourStore();
  const hasMe = !!me.data;
  useEffect(() => {
    const onCustomise = () => setCustomiseMounted(true);
    const onFeedback = () => setFeedbackOpen(true);
    window.addEventListener(OPEN_CUSTOMISE_MENU_EVENT, onCustomise);
    window.addEventListener(OPEN_FEEDBACK_EVENT, onFeedback);
    return () => {
      window.removeEventListener(OPEN_CUSTOMISE_MENU_EVENT, onCustomise);
      window.removeEventListener(OPEN_FEEDBACK_EVENT, onFeedback);
    };
  }, []);
  useEffect(() => {
    if (shortcutsTriggered || painted) return;
    const arm = () => setShortcutsTriggered(true);
    window.addEventListener("keydown", arm, { once: true, capture: true });
    window.addEventListener(OPEN_SHORTCUTS_EVENT, arm, { once: true });
    return () => {
      window.removeEventListener("keydown", arm, { capture: true });
      window.removeEventListener(OPEN_SHORTCUTS_EVENT, arm);
    };
  }, [painted, shortcutsTriggered]);
  useEffect(() => {
    if (!hasMe) return;
    let idle: number | undefined;
    const t = window.setTimeout(() => {
      if (typeof requestIdleCallback === "function") idle = requestIdleCallback(() => setHostsReady(true), { timeout: 1000 });
      else setHostsReady(true);
    }, 1000);
    return () => {
      clearTimeout(t);
      if (idle !== undefined && typeof cancelIdleCallback === "function") cancelIdleCallback(idle);
    };
  }, [hasMe]);
  // F13 (R121 bug 2): Escape or a tap on the backdrop closes the phone menu and puts focus back on the opener.
  const closeDrawerBack = () => {
    const saved = drawerOpenerRef.current;
    drawerOpenerRef.current = null;
    setDrawer(false);
    requestAnimationFrame(() => {
      const target = saved?.isConnected && saved.getClientRects().length > 0
        ? saved
        : document.querySelector<HTMLElement>('[data-testid="tab-more"]');
      target?.focus();
    });
  };
  useEffect(() => {
    if (!drawer) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !drawerRef.current?.contains(active)) {
      drawerOpenerRef.current = active;
    }
    const raf = requestAnimationFrame(() => {
      const root = drawerRef.current;
      if (!root || root.contains(document.activeElement)) return;
      (visibleFocusables(root)[0] ?? root).focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "Escape") {
        if (drawerRef.current?.querySelector('[role="menu"]')) return;
        e.preventDefault();
        closeDrawerBack();
        return;
      }
      if (e.key === "Tab") {
        const root = drawerRef.current;
        if (!root) return;
        const focusables = visibleFocusables(root);
        if (focusables.length === 0) {
          e.preventDefault();
          root.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const current = document.activeElement;
        if (!root.contains(current)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && (current === first || current === root)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && current === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
    };
  }, [drawer]);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const whatsNew = useWhatsNew(); // R53 (MB-133): unread dot, localStorage only
  const tours = useToursMe(); // R130: Get started checklist and tours (TOURS_R130)
  const qcTours = useQueryClient();
  const resumeChecklist = () => {
    if (tours.data?.checklist?.dismissed || tours.data?.checklist?.celebrated) {
      void api.post("/tours/checklist", { action: "resume" }).then(
        (d) => { qcTours.setQueryData(toursKey, d); openGetStarted(); },
        (e) => { toastError(e instanceof Error && e.message ? e.message : "Couldn't open Get started. Try again."); },
      );
    } else openGetStarted();
  };
  // R79: the person's own layout (read before first paint once they are known) and the desktop shell's hooks.
  if (me.data?.user?.id) setLayoutUser(me.data.user.id, { silent: true });
  const layout = useLayout();
  // On Mail the page's own folder list is the sidebar, so the shell's folds away unless the person shows it there.
  const sidebarHidden = sidebarHiddenOn(layout, loc.pathname);
  const desktop = useMediaQuery("(min-width: 1024px)");
  const mainHost = useStableHost("flex h-full min-h-0 min-w-0 flex-1 flex-col");
  // R40: the desktop sidebar renders into its own host, so the lazy panels arriving after the first render move it
  // instead of drawing it again (an open workspace menu would close).
  const sidebarHost = useStableHost("h-full");
  useSidebarShortcut();
  const projectParam = loc.pathname === "/app/tasks" ? new URLSearchParams(loc.search).get("project") : null;
  const projectList = useQuery({ queryKey: ["projects"], enabled: !!projectParam && live, staleTime: 30_000,
    queryFn: async () => (await api.get<{ projects: { id: string; name: string }[] }>("/projects")).projects });
  const projectName = projectParam ? projectList.data?.find((p) => p.id === projectParam)?.name ?? null : null;
  // R111: a message whose tab closed during its undo send hold is confirmed as sent or put back in Compose.
  // PRIV1b (P52): only once this person's account answers, and only their own copies (another person's are dropped).
  const heldOwner = me.data ? scopeOf(me.data) : null;
  const heldOwnerKey = heldOwner ? `${heldOwner.userId}|${heldOwner.orgId}` : "";
  const behind = useBehindWorkspace();
  const maisyAllowed = import.meta.env.VITE_MAISY !== "0" && !!config.data?.askR110 && !!me.data?.organization
    && !behind && !me.data.session?.impersonation && !me.data.mfa?.blocked && !signingOut;
  const { prefs: maisy, update: updateMaisy } = useMaisyPreferences(maisyAllowed ? heldOwnerKey : "");
  const [maisySettingsFor, setMaisySettingsFor] = useState("");
  useEffect(() => {
    if (!heldOwnerKey || blocked) return; // MPLAT-23: its status checks would only answer 403 while blocked
    const [userId, orgId] = heldOwnerKey.split("|");
    const t = setTimeout(() => { void import("@/web/lib/undo-send").then((m) => m.recoverHeldSends({ owner: { userId, orgId } })); }, 1500);
    return () => clearTimeout(t);
  }, [heldOwnerKey, blocked]);
  useEffect(() => watchKeyboardInset(), []); // R49 mobile: composers stay above the on screen keyboard
  const approvals = useQuery({
    queryKey: ["approvals", "pending"], enabled: live, staleTime: 60_000, refetchInterval: 60_000, refetchIntervalInBackground: false, refetchOnWindowFocus: false,
    queryFn: async () => (await api.get<{ approvals: unknown[] }>("/approvals?status=pending")).approvals,
  });
  const pendingCount = approvals.data?.length ?? 0;
  // R34: every badge reads GET /api/counts (one query, 304 when nothing moved) instead of one request per area.
  const counts = useCounts(live);
  const oneInbox = useOneInboxCount(!!config.data?.inboxTd6 && live); // TD6
  const unreadNotes = { data: counts.data?.notifications.unread };
  const notificationBell = (mobile: boolean) => live && (
    <Link to="/app/notifications" data-testid="topbar-notifications" aria-keyshortcuts="Alt+T"
      aria-label={`${tr("nav.notifications")}${unreadNotes.data ? `, ${unreadNotes.data} unread` : ""}`}
      className={cn("relative grid shrink-0 place-items-center rounded-full text-fg/80 hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-brand",
        mobile ? "h-11 w-11" : "h-8 w-8")}>
      <IconBell className={mobile ? "h-5 w-5" : "h-4 w-4"} aria-hidden />
      {!!unreadNotes.data && <span aria-hidden className="absolute right-0 top-0 rounded-full bg-brand px-1 text-[9px] font-semibold leading-tight text-brand-fg">{badgeCount(unreadNotes.data)}</span>}
    </Link>
  );
  const triageCount = { data: counts.data?.triage };
  const openReports = useOpenReportCount(!!me.data?.user.platformAdmin && !blocked); // R35: moderation queue badge
  // MPLAT-23: once /me stops saying blocked, reads that failed meanwhile (Account and security stays open while
  // blocked, and its sections read other areas) are read again, so nothing is left showing a 403. Other server
  // instances may keep the blocked answer for up to 15 seconds (auth/guards.ts AUTH_CACHE_MS), so whatever failed is
  // read once more after 16.
  const wasBlocked = useRef(blocked);
  useEffect(() => {
    const lifted = wasBlocked.current && !blocked;
    wasBlocked.current = blocked;
    if (!lifted) return;
    void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== qk.me[0] });
    const again = window.setTimeout(() => void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== qk.me[0] && q.state.status === "error" }), 16_000);
    return () => window.clearTimeout(again);
  }, [blocked, qc]);
  // A 403 mfa_required while the copy on screen doesn't say blocked reads /me again (at most every 30 s).
  useEffect(() => watchMfaRequired(qc), [qc]);
  // When the wall lifts, focus moves to the page it was covering (screen readers start there, not at the top).
  const wallWasUp = useRef(wallUp);
  useEffect(() => {
    if (wallWasUp.current && !wallUp) requestAnimationFrame(() => document.getElementById("main")?.focus());
    wallWasUp.current = wallUp;
  }, [wallUp]);
  const chatUnread = { data: counts.data ? { total: counts.data.chat.unread, mentions: counts.data.chat.mentions } : undefined };
  const mailUnread = mailBadgeCount(counts.data);
  useTitleCount(badgeTotal(counts.data));
  useEffect(() => setDrawer(false), [loc.pathname]);
  // R25: the likely next pages load once the shell is settled and the browser is idle (links warm on hover, see main.tsx).
  useEffect(() => { if (hostsReady) return prefetchWhenIdle(); }, [hostsReady]);
  // R82F (MB-283): every app page names itself in the browser tab ("Tasks · Multies"); the unread count keeps its "(n) ".
  // While the two-step wall is up the tab says so, not the page it covers.
  useEffect(() => { document.title = wallUp ? `${tr("shell.twostep_title")} · Multies` : pageTitle(loc.pathname, loc.search); }, [loc.pathname, loc.search, wallUp]);
  // Assigned during render so the first paint already uses the person's zone: their own, their browser's, else the workspace's.
  setDisplayTimeZone(me.data?.user?.timezone, browserTimeZone(), me.data?.organization?.timezone);
  // R67 (MB-250): date fields follow the workspace's country (dd/mm/yyyy in Australia), in the person's language.
  setDisplayLocale(me.data?.user?.locale, me.data?.organization?.country);

  // R40 (MB-200): only a 401 means signed out. A failed check with a saved copy keeps the app on screen
  // (Reconnecting pill, background retries); with no copy at all the shell frame stays with a calm Retry.
  if (me.error && isSignedOut(me.error)) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (!me.data) {
    if (me.isPending) return <AppSkeleton />;
    return <ReconnectScreen retrying={me.isFetching} onRetry={() => void me.refetch()} />;
  }
  const { user, organization } = me.data;
  const signOutLocal = async (target: string) => {
    await leaveCallForAccountChange(); await clearOfflineData(); try { await (await authClientModule()).authClient.signOut(); } catch { /* already signed out */ }
    await clearOfflineData();
    qc.clear();
    navigate(target);
  };
  if (me.data.session?.ssoBlocked) {
    return (
      <div className="grid min-h-dvh place-items-center p-6 text-center">
        <div className="max-w-sm">
          <h1 className="text-lg font-semibold">{organization?.name} requires single sign on</h1>
          <p className="mt-2 text-sm text-muted">{tr("shell.sso_required_sign_out_then_choose")}</p>
          <Button
            type="button"
            loading={ssoSigningOut}
            disabled={ssoSigningOut}
            className="mt-5 min-h-11"
            onClick={async () => {
              if (ssoSigningOut) return;
              setSsoSigningOut(true);
              try { await signOutLocal("/login?sso=required"); } finally { setSsoSigningOut(false); }
            }}
          >
            {tr("shell.sign_out_and_use_sso")}
          </Button>
        </div>
      </div>
    );
  }
  // MPLAT-23: the two-step wall (components/two-step-gate.tsx). Account and security stays open so the person can set
  // a method up there too. Once /me stops saying blocked the page they opened shows by itself.
  if (wallUp) {
    // Painted from the saved account copy and /me is still answering for the first time: wait for it rather than flash
    // the wall at someone it no longer applies to. Once a read has failed the wall stays (no flicker while /me keeps
    // failing and retrying).
    if (me.dataUpdatedAt === 0 && me.isFetching && !me.error && me.failureCount === 0) return <AppSkeleton />;
    return <TwoStepGateHost me={me.data} passkeysOn={config.data ? !!config.data.passkeyDes1 : undefined} onSignOut={signOutLocal} />;
  }
  // R41 (MB-221, MB-202): a pending invite comes before setting up a personal workspace.
  const firstInvite = me.data.pendingInvites?.[0];
  if (firstInvite && me.data.onboarding?.workspace && !skipInvite) return <Suspense fallback={<AppSkeleton />}><JoinInvitePrompt invite={firstInvite} onSkip={() => setSkipInvite(true)} /></Suspense>;
  if (me.data.onboarding?.needed) return <Suspense fallback={<AppSkeleton />}><Onboarding me={me.data} /></Suspense>;
  const isMail = /^\/app\/mail(\/|$)/.test(loc.pathname);
  const isFormStudio = /^\/app\/forms\/[^/]+\/edit(\/|$)/.test(loc.pathname);
  const isChat = /^\/app\/chat(\/|$)/.test(loc.pathname);
  // Mobile Mail and Chat own the bottom edge for composer/actions; Workspace AI stays in the top bar.
  const maisySurfaceHidden = isChat || isFormStudio || (isMail && !desktop) || /^\/app\/meetings\/[^/]+\/webinar(\/|$)/.test(loc.pathname);
  const fullViewport = isMail || isChat || /^\/app\/tasks\/?$/.test(loc.pathname) || isFormStudio;

  const signOut = async (redirectTo = "/login") => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    try {
      await leaveCallForAccountChange(); // Y5: before the session goes, so the left report still counts
      clearMeCache(); // R40: the saved account copy goes with the session
      const providers = qc.getQueryData<AuthProviders>(["auth-providers"]) ?? await api.get<AuthProviders>("/account/providers").catch(() => null);
      qc.clear();
      if (await (await authClientModule()).signOutEverywhere({ idp: !!providers?.idp }) === "done") navigate(redirectTo);
    } finally {
      signingOutRef.current = false;
      setSigningOut(false);
    }
  };

  /** The account menu: in the sidebar footer, and behind the avatar in the phone top bar (R46 mobile). */
  const accountMenu = (trigger: ReactElement, align: "start" | "end") => (
    <Menu align={align} trigger={trigger}>
          <MenuLabel>{user.email}</MenuLabel>
          <div className="px-1.5 pb-1.5 pt-0.5"><AppearanceControl className="w-full [&>button]:flex-1 [&>button]:justify-center" /></div>
          <MenuItem icon={<IconUserCog />} onSelect={() => navigate("/app/settings/account")}>{tr("shell.account_and_security")}</MenuItem>
          <MenuItem icon={<IconSettings />} onSelect={() => navigate("/app/settings")}>{tr("shell.workspace_settings")}</MenuItem>
          {maisyAllowed && <MenuItem icon={<IconSparkle />} data-testid="menu-maisy" onSelect={() => setMaisySettingsFor(heldOwnerKey)}>Maisy companion</MenuItem>}
          <MenuItem icon={<IconKeyboard />} onSelect={openShortcutsSheet}>{tr("common.keyboard_shortcuts")}</MenuItem>
          {tours.on && <MenuItem icon={<IconFlag />} onSelect={resumeChecklist}>{tr("common.get_started")}</MenuItem>}{/* R130 */}
          {tours.on && <MenuItem icon={<IconMapPin />} onSelect={openToursList}>{tr("shell.tours")}</MenuItem>}
          <MenuItem icon={<IconMessageCircle />} onSelect={() => setSupportOpen(true)} data-testid="menu-multies-support">
            Multies help &amp; support
          </MenuItem>
          <MenuItem icon={<IconMessageCircle />} onSelect={openFeedbackDialog} data-testid="menu-send-feedback">
            Send feedback / Wish
          </MenuItem>
          <MenuItem icon={<IconZap />} onSelect={() => { whatsNew.markSeen(); setWhatsNewOpen(true); }}>
            What's new
            {whatsNew.unread && <span className="ml-auto flex items-center" data-testid="whats-new-dot"><span className="h-2 w-2 rounded-full bg-brand" aria-hidden /><span className="sr-only">(new)</span></span>}
          </MenuItem>
          <MenuItem icon={<IconLogOut />} onSelect={() => void signOut()} danger>{tr("common.sign_out")}</MenuItem>
    </Menu>
  );

  // R79: the desktop shell: icon rail, a resizable sidebar for the open section (Cmd or Ctrl + backslash folds it),
  // and a top bar with breadcrumbs, search, Create and View. Tablets and phones keep their own bars (R46).
  const navFlags = { inboxTd6: !!config.data?.inboxTd6, sites: !!config.data?.sites && (!!sitesUse.data?.canStart || !!sitesUse.data?.inUse), coursesR129: !!config.data?.coursesR129, sitesCreate: !!config.data?.sites && (!!sitesUse.data?.canStart || !!sitesUse.data?.inUse), blogCreate: !!config.data?.sites && !!config.data?.blog && !!sitesUse.data?.canEdit, // R124
    helpCenter: !!config.data?.helpCenter, docsPlus: !!config.data?.docsPlus, flows: config.data?.flows !== false, tools: !!config.data?.tools, files: !!config.data?.tools && (!!config.data?.toolFeatures?.includes("folders") || !!config.data?.filesPlus), scheduling: !!config.data?.scheduling, links: !!config.data?.tools && !!config.data?.toolFeatures?.includes("links"), operator: !!me.data?.user.platformAdmin, social: me.data?.organization?.role === "owner" || me.data?.organization?.role === "admin" || (!!config.data?.socialP2 && !!me.data?.organization), socialP2: !!config.data?.socialP2, socialP2b: !!config.data?.socialP2 && config.data?.socialP2b !== false, invoices: !!config.data?.invoices, workspaceAi: !!config.data?.askR110 || !!config.data?.teamaiTd8, crmLeadsV2: !!config.data?.crmLeadsV2, mnet: !!config.data?.mnetEnroll };
  const sections = visibleSections(navFlags);
  const section = sectionFor(loc.pathname, sections);
  const navCounts: NavCounts = {
    [ONE_INBOX_PATH]: { n: oneInbox.data ?? 0, label: `${oneInbox.data ?? 0} unread important`, alert: true }, // TD6
    "/app/notifications": { n: unreadNotes.data ?? 0, label: `${unreadNotes.data ?? 0} unread`, alert: true },
    "/app/triage": { n: triageCount.data ?? 0, label: `${triageCount.data ?? 0} waiting in Triage`, alert: true },
    "/app/approvals": { n: pendingCount, label: `${pendingCount} waiting`, alert: true },
    "/app/mail": { n: mailUnread, label: `${mailUnread} unread in Inbox` },
    "/app/chat": { n: chatUnread.data?.total ?? 0, label: `${chatUnread.data?.total ?? 0} unread messages` },
    "/console": { n: openReports.data ?? 0, label: `${openReports.data ?? 0} reports to review`, alert: true },
  };
  const renderDemoBanner = (marginClass: string) => organization?.isDemo ? (
    <div className={cn("shrink-0 rounded-lg bg-fill p-3 text-[12.5px]", marginClass)}>
      <div className="flex items-center gap-1.5 font-medium text-fg"><IconFlask className="h-3.5 w-3.5 text-muted" aria-hidden />{tr("shell.demo_workspace")}</div>
      <p className="mt-1 text-muted">{tr("shell.sample_data_private_to_you_deleted_after_24_hour")}</p>
      <Link
        to="/signup"
        onClick={(e) => { e.preventDefault(); void signOut("/signup"); }}
        aria-disabled={signingOut || undefined}
        className={cn("mt-2 inline-block font-medium text-fg hover:underline", signingOut && "pointer-events-none opacity-60")}
      >
        {tr("shell.create_a_real_account")}
      </Link>
    </div>
  ) : null;
  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between px-4">
        <Link to="/app" aria-label={tr("shell.multies_overview")}><WorkspaceWideLogo onSidebar markName={me.data?.organization?.name ?? ""} fallback={<Logo className="h-6" />} /></Link>
        <button type="button" className="grid h-11 w-11 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-fg lg:hidden" onClick={closeDrawerBack} aria-label={tr("shell.close_navigation")}><IconClose className="h-5 w-5" /></button>
      </div>
      <div className="shrink-0 px-3">
        <WorkspaceSwitcher current={organization} />
      </div>
      <div className="mt-3 shrink-0 px-3">
        <button type="button" onClick={() => { setDrawer(false); openPalette(); }} className="flex w-full items-center gap-2.5 rounded-lg bg-fill px-2.5 py-[6px] text-[13px] text-subtle transition-colors hover:bg-hover hover:text-muted max-sm:min-h-11">
          <IconSearch className="h-4 w-4" aria-hidden /><span className="flex-1 text-left">{tr("common.search")}</span><span className="[@media(hover:none)]:hidden"><Kbd>{isMac ? "⌘" : "Ctrl"} K</Kbd></span>
        </button>
      </div>
      {/* R121 (P2 menu): every section as a tile with its count, then New social post and Settings (plan section 9). */}
      {config.data?.navP2 ? (
        <Suspense fallback={null}><MoreSheet sections={sections} counts={navCounts} active={section.id} canPost={navFlags.social} onNavigate={() => setDrawer(false)} /></Suspense>
      ) : (
      <nav className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 max-lg:pb-[calc(0.75rem+env(safe-area-inset-bottom))]" aria-label={tr("shell.app")}>
        {navGroups(withDevices(navFlags.mnet, withCrmLeads(navFlags.crmLeadsV2, withWorkspaceAi(navFlags.workspaceAi, withOneInbox(!!config.data?.inboxTd6, ([...((config.data?.tools ? (x: NavItem[]) => withTools(x, !!config.data?.toolFeatures?.includes("folders") || !!config.data?.filesPlus) : (x: NavItem[]) => x)(config.data?.scheduling ? withScheduling : nav)), ...(me.data?.user.platformAdmin ? [{ to: "/console", label: "Operator", icon: IconShield, end: false, group: "admin" as const }] : [])] as NavItem[])))))).map(({ group, items }, gi) => (
          <div key={group} className={cn(gi > 0 && "pt-4 max-lg:pt-5")}>
          <div data-testid="nav-group" className="px-2.5 pb-1 text-[11.5px] font-semibold text-subtle max-lg:pb-1.5 max-lg:text-[12px] max-lg:uppercase max-lg:tracking-[0.05em]">{tl("nav", GROUP_LABEL[group])}</div>
          {/* R46 mobile: on a phone each group is one rounded card, like the system settings lists. */}
          <div className="space-y-0.5 max-lg:overflow-hidden max-lg:rounded-[14px] max-lg:bg-surface max-lg:p-1 max-lg:shadow-[var(--shadow-e1)]">
          {items.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={({ isActive }) => cn(
              "flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[13.5px] transition-colors duration-150 max-lg:min-h-11 max-lg:text-[15px]",
              isActive ? "bg-brand-soft font-medium text-fg" : "text-fg/85 hover:bg-hover hover:text-fg",
            )}>
              {({ isActive }) => (<>
              {/* R79: calm monochrome glyphs; colour is kept for the active item and for counts that need you. */}
              <Icon filled={isActive} className="h-[18px] w-[18px] shrink-0 opacity-90" aria-hidden />{tl("nav", label)}
              {to === "/app/notifications" && (unreadNotes.data ?? 0) > 0 && <span className="ml-auto rounded-full bg-brand px-1.5 text-[11px] font-semibold tabular-nums text-brand-fg" data-badge aria-label={`${unreadNotes.data} unread`}>{badgeCount(unreadNotes.data ?? 0)}</span>}
              {to === "/app/mail" && mailUnread > 0 && <span className="ml-auto rounded-full bg-fill px-1.5 text-[11px] font-semibold tabular-nums text-fg" data-badge aria-label={`${mailUnread} unread in Inbox`}>{badgeCount(mailUnread)}</span>}
              {to === "/app/chat" && (chatUnread.data?.total ?? 0) > 0 && <span className="ml-auto rounded-full bg-fill px-1.5 text-[11px] font-semibold tabular-nums text-fg" data-badge aria-label={`${chatUnread.data?.total} unread messages`}>{badgeCount(chatUnread.data?.total ?? 0)}</span>}
              {to === "/app/triage" && (triageCount.data ?? 0) > 0 && <span className="ml-auto rounded-full bg-brand px-1.5 text-[11px] font-semibold tabular-nums text-brand-fg" data-badge aria-label={`${triageCount.data} waiting in Triage`}>{badgeCount(triageCount.data ?? 0)}</span>}
              {to === "/console" && (openReports.data ?? 0) > 0 && <span className="ml-auto rounded-full bg-bad px-1.5 text-[11px] font-semibold tabular-nums text-white" data-badge aria-label={`${openReports.data} reports to review`} data-testid="nav-reports-badge">{openReports.data}</span>}
              {to === "/app/approvals" && pendingCount > 0 && <span className="ml-auto rounded-full bg-brand px-1.5 text-[11px] font-semibold tabular-nums text-brand-fg" data-badge aria-label={`${pendingCount} waiting`}>{pendingCount}</span>}
              </>)}
            </NavLink>
          ))}
          </div>
          </div>
        ))}
      </nav>
      )}
      {renderDemoBanner("mx-3 mb-3")}
      <div className="shrink-0 border-t border-line p-3">
        <button
          type="button"
          onClick={() => { setDrawer(false); openFeedbackDialog(); }}
          data-testid="drawer-send-feedback"
          className="mb-2 flex min-h-11 w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-left text-[13.5px] font-medium text-fg transition-colors hover:bg-hover"
        >
          <IconMessageCircle className="h-4 w-4 shrink-0 text-brand-hover" aria-hidden />
          <span>Send feedback / Wish</span>
        </button>
        {accountMenu(<button type="button" className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-hover" data-testid="sidebar-account">
            <span className="relative shrink-0"><Avatar label={initials(user.name)} className="h-7 w-7" />{whatsNew.unread && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-brand ring-2 ring-surface" aria-hidden data-testid="whats-new-unread" />}</span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">{user.name}</div>
              <div className="truncate text-[11.5px] text-subtle">{user.email}</div>
            </div>
            <IconChevronsUpDown className="h-4 w-4 text-subtle" />
          </button>, "start")}
      </div>
    </div>
  );

  // R82F (MB-281): the button's name is its words ("Account, Dana Lee"); the initials beside them are decoration, so
  // the name never disagrees with what is shown (axe label in name).
  const accountButton = accountMenu(<button type="button" className="relative grid h-10 w-10 place-items-center rounded-full hover:bg-hover" data-testid="sidebar-account">
      <span aria-hidden><Avatar label={initials(user.name)} className="h-8 w-8" /></span><span className="sr-only">{`Account, ${user.name}`}</span>{whatsNew.unread && <span className="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full bg-brand ring-2 ring-surface" aria-hidden data-testid="whats-new-unread" />}
    </button>, "start");
  const demoNote = renderDemoBanner("mx-2.5 mb-2.5");
  const announcement = pickAnnouncement(me.data, config.data);
  const content = (
    <div className="flex h-full min-w-0 flex-1 flex-col">
        {/* OPS1 announcements: the console's banner, the first row of the page column under the impersonation bar (the
            shell's own height is fixed, so it is not put above it). pickAnnouncement: the polled config for "everyone"
            ones, /me (load and refocus) for "admins" ones. */}
        {announcement && (
          <div className="shrink-0">
            <Suspense fallback={null}><AnnouncementBanner announcement={announcement} role={me.data?.organization?.role} /></Suspense>
          </div>
        )}
        {desktop && !isFormStudio && (
          <header className="@container hairline-b flex h-12 shrink-0 items-center gap-3 px-4" data-desktop-topbar>
            <Breadcrumbs projectName={projectName} />
            <div className="flex shrink-0 justify-center @[52rem]:flex-1"><SearchEntry /></div>
            <div className="flex shrink-0 items-center justify-end gap-1.5 @[52rem]:flex-1">
              <ChecklistRing />
              {notificationBell(false)}
              <button
                type="button"
                onClick={() => openFeedbackDialog()}
                data-testid="topbar-feedback"
                title="Send feedback or a feature wish"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium text-fg transition-colors hover:bg-hover"
              >
                <IconMessageCircle className="h-3.5 w-3.5 text-brand-hover" aria-hidden />
                <span className="@max-[44rem]:sr-only">Feedback</span>
              </button>
              {!!config.data?.askR110 && (
                <button
                  type="button"
                  onClick={() => openAiSidecar({ toggle: true })}
                  data-testid="topbar-ai-sidecar"
                  title={`Workspace AI (${MOD} .)`}
                  aria-keyshortcuts={isMac ? "Meta+." : "Control+."}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium text-fg transition-colors hover:bg-hover"
                >
                  <IconSparkle className="h-3.5 w-3.5 text-brand-hover" aria-hidden />
                  <span className="@max-[44rem]:sr-only">AI</span>
                  <span className="hidden @[56rem]:inline-flex"><Kbd>{MOD} .</Kbd></span>
                </button>
              )}
              <ViewMenu />
              <CreateMenu flags={navFlags} onOpenChange={(open) => { if (open) setSitesRequested(true); }} />
            </div>
          </header>
        )}
        {!desktop && !isFormStudio && <header className="sticky top-0 z-20 flex h-[calc(3rem+env(safe-area-inset-top))] shrink-0 items-center gap-1 glass hairline-b pl-[max(0.375rem,env(safe-area-inset-left))] pr-[max(0.375rem,env(safe-area-inset-right))] pt-[env(safe-area-inset-top)] lg:hidden" data-topbar>
          {/* R46 mobile: phones get the tab bar (More opens the menu); a tablet keeps the menu button here. */}
          <button type="button" className="hidden h-11 w-11 shrink-0 place-items-center rounded-full text-brand-hover transition-colors hover:bg-hover md:grid" onClick={() => setDrawer(true)} aria-label={tr("shell.open_navigation")}><IconMenu className="h-[22px] w-[22px]" /></button>
          <div className="min-w-0"><WorkspaceSwitcher current={organization} variant="chip" compact={!!barTitle} /></div>
          {barTitle && <span className="pointer-events-none flex h-12 min-w-0 flex-1 animate-fade-in items-center justify-center px-1 text-[16px] font-semibold tracking-[-0.01em] text-fg" aria-hidden data-testid="bar-title"><span className="truncate">{barTitle}</span></span>}
          <div className="ml-auto flex shrink-0 items-center">
            <ChecklistRing />
            {notificationBell(true)}
            <button
              type="button"
              onClick={() => openFeedbackDialog()}
              className="hidden h-11 w-11 place-items-center rounded-full text-fg/80 transition-colors hover:bg-hover hover:text-fg md:grid"
              aria-label="Send feedback or wish"
              data-testid="topbar-feedback-mobile"
            >
              <IconMessageCircle className="h-5 w-5" />
            </button>
            {!!config.data?.askR110 && (
              <button type="button" onClick={() => openAiSidecar({ toggle: true })} className="grid h-11 w-11 place-items-center rounded-full text-fg/80 transition-colors hover:bg-hover hover:text-fg" aria-label="Open AI sidecar" data-testid="topbar-ai-sidecar-mobile"><IconSparkle className="h-5 w-5" /></button>
            )}
            <button type="button" onClick={() => openPalette()} className="grid h-11 w-11 place-items-center rounded-full text-fg/80 transition-colors hover:bg-hover hover:text-fg" aria-label={tr("common.search")} data-testid="topbar-search"><IconSearch className="h-[22px] w-[22px]" /></button>
            {accountMenu(<button type="button" className="grid h-11 w-11 place-items-center rounded-full transition-colors hover:bg-hover" aria-label={tr("common.account")} data-testid="topbar-account"><span className="relative"><Avatar label={initials(user.name)} className="h-8 w-8" drawn />{whatsNew.unread && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-brand ring-2 ring-surface" aria-hidden data-testid="whats-new-unread" />}</span></button>, "end")}
          </div>
        </header>}
        {supportOpen && <Suspense fallback={null}><WorkspaceSupportDialog onClose={() => setSupportOpen(false)} /></Suspense>}
        <WorkspaceSwitchedBanner />
        <ReadOnlyBanner />
        <OfflineBanner />
        {!me.data.mfa?.blocked && me.data.mfa?.graceEndsAt && !mfaNoticeDismissed && (
          <div role="status" data-testid="mfa-grace-banner" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-warn/25 bg-warn-soft px-4 py-1.5 text-xs text-fg max-sm:py-1">
            <span>Turn on two-step verification or add a passkey within {me.data.mfa.daysLeft ?? 7} {(me.data.mfa.daysLeft ?? 7) === 1 ? "day" : "days"} to keep admin access.</span>
            <span className="flex items-center gap-2">
              <Link to="/app/settings/account" className="inline-flex items-center justify-center rounded font-medium text-fg underline underline-offset-2 hover:text-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 max-sm:min-h-11 max-sm:min-w-11 max-sm:px-2">Account and security</Link>
              <button type="button" onClick={() => setMfaNoticeDismissed(true)} className="inline-flex items-center justify-center rounded text-fg/85 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 max-sm:min-h-11 max-sm:min-w-11 max-sm:px-2" aria-label="Dismiss security reminder">Dismiss</button>
            </span>
          </div>
        )}
        {!!me.error && <ReconnectingPill onRetry={() => void me.refetch()} />}
        {hostsReady && <Suspense fallback={null}><PendingInviteBanner />{!blocked && <PrivateInboxNotice />}</Suspense>}
        <LoadErrorStrip />{/* T1G (T1-8): a failed read never leaves a page on skeletons without a word */}
        <main id="main" tabIndex={-1} ref={setMainEl} className={cn("min-h-0 flex-1 overflow-x-hidden outline-none", isFormStudio ? "h-dvh overflow-hidden bg-surface" : fullViewport ? "overflow-hidden" : "overflow-y-auto overscroll-y-contain")}>
          {fullViewport ? <Outlet /> : <div key={loc.pathname.split("/").slice(0, 3).join("/")} className={pageFrameClass(loc.pathname)} data-page-width={pageWidth(loc.pathname)}><Outlet /></div>}
        </main>
        {!isFormStudio && <PhoneTabBar mailUnread={mailUnread} moreOpen={drawer} onMore={() => setDrawer((d) => !d)} p2={!!config.data?.navP2} chatUnread={chatUnread.data?.total ?? 0} fourth={layout.fourthTab} />}
        <PaletteHost onSignOut={() => void signOut()} />
        <AiSidecarHost key={heldOwnerKey} enabled={!!config.data?.askR110}
          companion={hostsReady && maisyAllowed && maisy.enabled && !maisySurfaceHidden ? { prefs: maisy, unread: unreadNotes.data, approvals: approvals.data?.length } : undefined} />
        {maisyAllowed && heldOwnerKey && maisySettingsFor === heldOwnerKey && (
          <Suspense fallback={null}><MaisySettings prefs={maisy} update={updateMaisy} onClose={() => setMaisySettingsFor("")} /></Suspense>
        )}
        {(hostsReady || tourStore.panel || !!tourStore.running || tourStore.list) && <Suspense fallback={null}><ToursHost /></Suspense>}
        {whatsNewOpen && <Suspense fallback={null}><WhatsNewDialog onClose={() => setWhatsNewOpen(false)} /></Suspense>}
        <UpdatePill />{/* R32: new version prompt */}
        {(painted || shortcutsTriggered) && <Suspense fallback={null}><ShortcutsHost /></Suspense>}
        {feedbackOpen && <Suspense fallback={null}><FeedbackHost open={feedbackOpen} onOpenChange={setFeedbackOpen} /></Suspense>}
        {config.data?.navP2 && customiseMounted && <Suspense fallback={null}><CustomiseMenuHost sections={sections} /></Suspense>}{/* R121 */}
        {hostsReady && !blocked && <div className="pointer-events-none fixed bottom-[calc(1rem+var(--tabbar-h,0px))] right-4 z-30 [&>*]:pointer-events-auto"><Suspense fallback={null}><TimerChip /></Suspense></div>}
        <Suspense fallback={null}><CallDockHost /></Suspense>
    </div>
  );

  const sidebarSlot = <HostSlot host={sidebarHost} className="h-full" />;
  const mainSlot = <HostSlot host={mainHost} className="flex h-full min-w-0 flex-1 flex-col" />;
  const desktopSidebar = <ContextSidebar section={section} counts={navCounts} logo={<Link to="/app" aria-label={`${me.data?.organization?.name || "Multies"} overview`}><WorkspaceWideLogo onSidebar markName={me.data?.organization?.name ?? ""} fallback={<Logo className="h-6" />} /></Link>} header={<WorkspaceSwitcher current={organization} />} footer={demoNote} />;

  return (
    <div className="app-shell flex h-dvh overflow-hidden">
      {!!me.data.session?.impersonation && <Suspense fallback={null}><ImpersonationBanner /></Suspense>}{/* OPS1 impersonation: fixed at the very top while an operator views as this person */}
      <BrandTokens orgId={organization?.id} />
      {createPortal(content, mainHost)}
      {desktop && !isFormStudio && createPortal(desktopSidebar, sidebarHost)}
      {/* R79 (MB-278): the first Tab stop jumps past the navigation to the page. */}
      <a href="#main" data-testid="skip-link" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-fg focus:px-3 focus:py-2 focus:text-[13px] focus:font-medium focus:text-bg">{tr("shell.skip_to_content")}</a>
      {/* R82F (MB-282): the second Tab stop opens Create (it sat 24 stops in, behind the rail and the sidebar). */}
      {desktop && !isFormStudio && <a href="#create" data-testid="skip-create" onClick={(e) => { e.preventDefault(); const b = document.querySelector<HTMLElement>("[data-testid=create-menu]"); b?.focus(); b?.click(); }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:bg-fg focus:px-3 focus:py-2 focus:text-[13px] focus:font-medium focus:text-bg">{tr("shell.create_something")}</a>}
      {desktop && !isFormStudio ? (<>
        <IconRail sections={sections} active={section.id} counts={navCounts} footer={accountButton} />
        <Suspense fallback={<div className="flex min-w-0 flex-1">
          {!sidebarHidden && <aside aria-label={tr("common.sidebar")} className="glass-sidebar w-[248px] shrink-0">{sidebarSlot}</aside>}
          {mainSlot}
        </div>}>
          <DesktopShellPanels
            userId={me.data?.user?.id}
            sidebarHidden={sidebarHidden}
            mainHost={mainHost}
            sidebarNode={sidebarSlot}
          />
        </Suspense>
      </>) : mainSlot}
      {drawer && (
        <div ref={drawerRef} tabIndex={-1} className="fixed inset-0 z-50 outline-none lg:hidden" role="dialog" aria-modal="true" aria-label={tr("common.navigation")}>
          <div className="absolute inset-0 animate-fade-in bg-black/40" data-testid="drawer-backdrop" onClick={closeDrawerBack} />
          <aside aria-label={tr("common.sidebar")} className="absolute inset-y-0 left-0 w-72 max-w-[85vw] animate-drawer-in border-r border-line bg-surface pt-[env(safe-area-inset-top)] elev-3 max-md:w-[min(20rem,88vw)] max-md:bg-bg">{sidebar}</aside>
        </div>
      )}
    </div>
  );
}

/**
 * MPLAT-23: the two-step wall's code (its screen, the passkey prompt and its words) loads only when someone is
 * blocked, not with every first load. Until it arrives: a plain screen, never the app it covers. It loads through
 * lazyPage, so a failure gets the same recovery as any page: the note with Retry, a reload after two taps that didn't
 * help (only on a tap, so it can't loop), a load again by itself when back online, and a newer release is reloaded
 * into. The wall's frame adds Sign out.
 */
const TwoStepGate = lazyPage(() => import("@/web/components/two-step-gate"), "TwoStepGate", {
  failed: (props, note) => <TwoStepGateLoadFailed note={note} onSignOut={props.onSignOut} />,
});
const WALL_FRAME = "grid min-h-dvh grid-cols-1 place-items-center bg-canvas p-5";

function TwoStepGateHost(props: TwoStepGateProps) {
  const loading = (
    <div className={WALL_FRAME} data-testid="mfa-required-screen">
      <div role="status" aria-busy="true" aria-label={tr("shell.loading")}><Spinner className="h-5 w-5 text-muted" /><span className="sr-only">{tr("shell.loading")}</span></div>
    </div>
  );
  return <Suspense fallback={loading}><TwoStepGate {...props} /></Suspense>;
}

function TwoStepGateLoadFailed({ note, onSignOut }: { note: ReactNode; onSignOut: TwoStepGateProps["onSignOut"] }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={WALL_FRAME} data-testid="mfa-required-screen">
      <div className="w-full max-w-[420px] rounded-2xl border border-line bg-surface p-5 [&_[data-testid=page-load-failed]]:min-h-0 [&_[data-testid=page-load-failed]]:py-6">
        {note}
        <div className="text-center">
          <Button variant="ghost" loading={busy} onClick={() => { if (busy) return; setBusy(true); void onSignOut("/login").finally(() => setBusy(false)); }}>{tr("common.sign_out")}</Button>
        </div>
      </div>
    </div>
  );
}

function WorkspaceSwitcher({ current, variant = "sidebar", compact = false }: { current: Me["organization"]; /** R46 mobile: "chip" is the phone top bar's workspace button. */ variant?: "sidebar" | "chip"; compact?: boolean }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const ws = useWorkspaces(menuOpen || creating);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  // Multiws: a switch that fails says so (before, nothing happened and the person stayed put without a word).
  const go = async (id: string) => {
    if (id === current?.id || switching) return;
    setSwitching(id); setSwitchError(null);
    try {
      await leaveCallForAccountChange(); // Y5
      await api.post(`/account/workspaces/${id}/switch`);
      workspaceTabs()?.switchedHere(); // R58 (MB-245): up to date again; other tabs hear the workspace opened
      qc.clear();
      navigate("/app");
    } catch (e) {
      setSwitchError(e instanceof Error && e.message ? e.message : "Couldn't open that workspace. Try again.");
      void ws.refetch();
    } finally { setSwitching(null); }
  };
  const closeCreate = () => {
    setCreating(false);
    setError(null);
    setName("");
  };
  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true); setError(null);
    try { await leaveCallForAccountChange(); await api.post("/account/workspaces", { name: trimmed }); workspaceTabs()?.switchedHere(); qc.clear(); setCreating(false); setName(""); navigate("/app"); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't create it."); }
    finally { setBusy(false); }
  };
  return (
    <>
      <Menu align="start" onOpenChange={setMenuOpen} trigger={variant === "chip" ? (
        <button type="button" className="flex h-11 min-w-0 max-w-[58vw] items-center gap-2 rounded-full pl-1 pr-2 text-left transition-colors hover:bg-hover" aria-label={`${current?.name ?? "Workspace"}, switch workspace`} /* R54: the name a screen reader hears starts with the words on the button (WCAG 2.5.3) */ data-testid="topbar-workspace">
          <WorkspaceMark name={current?.name} rounded="rounded-[9px]" className="h-8 w-8 text-[14px] shadow-[var(--shadow-e1)]" /* R54: the initial is drawn by CSS, not a text node; R77: the workspace logo when it has one */ />
          {!compact && <span className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.01em] text-fg">{current?.name}</span>}
          {!compact && <IconChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden />}
        </button>
      ) : (
        <button type="button" className="flex w-full items-center gap-2.5 rounded-lg border border-line bg-elevated/60 px-2.5 py-2 text-left transition-colors hover:border-line-strong">
          <WorkspaceMark name={current?.name} className="h-6 w-6 text-[11px]" onSidebar />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{current?.name}</span>
            <span className="block text-[11px] text-subtle">{current ? PLAN_NAMES[current.plan] : ""} plan</span>
          </span>
          <IconChevronsUpDown className="h-4 w-4 shrink-0 text-subtle" />
        </button>)      }>
        <MenuLabel>{tr("shell.workspaces")}</MenuLabel>
        {(ws.data?.workspaces ?? []).map((w) => (
          <MenuItem key={w.id} icon={w.id === current?.id ? <IconCheck /> : <span className="grid h-4 w-4 place-items-center rounded bg-fill text-[11px] font-bold">{w.name[0]?.toUpperCase()}</span>} onSelect={() => go(w.id)}>
            <span className="truncate" data-testid="workspace-option">{w.name}{switching === w.id ? "…" : ""}</span>
          </MenuItem>
        ))}
        <div className="my-1 border-t border-line" />
        <MenuItem icon={<IconPlus />} onSelect={() => setCreating(true)}>{tr("shell.new_workspace")}</MenuItem>
      </Menu>
      {switchError && (
        <div
          role="alert"
          className={variant === "chip"
            ? "fixed inset-x-3 top-[calc(3.5rem+env(safe-area-inset-top))] z-40 flex items-center justify-between gap-2 rounded-xl bg-elevated p-3 text-[13px] text-bad elev-3"
            : "mt-1.5 flex items-start justify-between gap-1.5 px-1 text-[12px] text-bad"}
          data-testid="workspace-switch-error"
        >
          <span>{switchError}</span>
          <button
            type="button"
            onClick={() => setSwitchError(null)}
            aria-label="Dismiss error"
            className={variant === "chip"
              ? "-mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-full text-bad/80 hover:bg-hover hover:text-bad max-sm:h-11 max-sm:w-11"
              : "grid h-5 w-5 shrink-0 place-items-center rounded text-bad/80 hover:bg-hover hover:text-bad"}
          >
            <IconClose className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <Dialog open={creating} onClose={closeCreate} title={tr("shell.create_a_workspace")} description={tr("shell.a_separate_space_with_its_own_domains_mailboxes")}
        footer={<><Button variant="secondary" onClick={closeCreate}>{tr("common.cancel")}</Button><Button loading={busy} disabled={!name.trim()} onClick={create}>{tr("shell.create_workspace")}</Button></>}>
        <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <Field label={tr("common.name")} error={error ?? undefined}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Inc." autoFocus />}</Field>
        </form>
      </Dialog>
    </>
  );
}
