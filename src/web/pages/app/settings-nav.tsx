import { useState, type ComponentType } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import {
  IconActivity, IconArchive, IconBell, IconCalendar, IconChats, IconCode, IconCreditCard, IconDownload, IconFlag,
  IconGlobe, IconKey, IconMail, IconMailCheck, IconMoon, IconPlugZap, IconSearch, IconShield, IconShieldCheck, IconSliders,
  IconSmartphone, IconSparkle, IconTeam, IconDevices,
} from "@/web/components/ui/icon";
import { isNavP2 } from "@/web/layouts/shell-nav";
import { useConfig, useMe } from "@/web/lib/queries";
import { cn } from "@/web/lib/cn";
import { navTourId } from "@/shared/tours-r130";
import { hasWorkspacePermission, isWorkspaceAdminRole } from "@/shared/roles";
import { tl, tr } from "@/web/i18n";

export type Pane = { to: string; label: string; end?: boolean; icon: ComponentType<{ className?: string }>; tint: string; keywords: string; hint?: string };

export const SETTINGS_GROUPS: { label: string; items: Pane[] }[] = [
  { label: "Workspace", items: [
    { to: "/app/settings", label: "General", end: true, icon: IconSliders, tint: "#8E8E93", keywords: "time zone language country workspace name logo share links agents keys tools documents export delete workspace", hint: "Workspace defaults, time zone, AI toggle, share links and exports" },
    { to: "/app/settings/branding", label: "Branding", icon: IconSparkle, tint: "#FF2D55", keywords: "brand theme logo colours colors company font corners dark light preset accent sidebar", hint: "Logo, colours, typography and workspace theme" },
    { to: "/app/settings/team", label: "Team", icon: IconTeam, tint: "#0071E3", keywords: "members invite roles admin agents guests remove", hint: "Invite people, assign admin roles and manage seats" },
    { to: "/app/settings/team-ai", label: "Team AI", icon: IconSparkle, tint: "#AF52DE", keywords: "ai assistant memory remember instructions prompts routines schedule automation chat answers key", hint: "Shared memory, instructions and Team AI routines" },
    { to: "/app/settings/channels", label: "Chat channels", icon: IconChats, tint: "#25D366", keywords: "whatsapp messenger instagram facebook meta chat channels connect number customers", hint: "Connect WhatsApp, Messenger and Instagram channels" },
    { to: "/app/settings/apps", label: "Connections", icon: IconPlugZap, tint: "#5E5CE6", keywords: "apps integrations social media post schedule facebook instagram linkedin pinterest reddit youtube slack notion hubspot connect connected accounts mailbox imap smtp gmail outlook webhooks zapier", hint: "External mail accounts (Gmail, Outlook, IMAP), social and webhooks" },
    // Mnet for Multies: listed while MNET_DEVICE_BRIDGE is on (panesFor).
    { to: "/app/devices", label: "Devices", icon: IconDevices, tint: "#0A84FF", keywords: "mnet devices add a device phone computer laptop android windows mac remote access view screen online qr code", hint: "Phones and computers your team reaches with Mnet" },
    { to: "/app/settings/billing", label: "Billing", icon: IconCreditCard, tint: "#34C759", keywords: "plan invoices card upgrade receipts tax", hint: "Plan, add-ons, payment method and invoices" },
    { to: "/app/settings/tours", label: "Tours", icon: IconFlag, tint: "#FF9500", keywords: "tours onboarding get started checklist guide walk through new people help", hint: "Onboarding checklists and walkthrough guides" },
  ] },
  { label: "You", items: [
    { to: "/app/settings/account", label: "Account and security", icon: IconShieldCheck, tint: "#FF9500", keywords: "password two factor passkey sessions devices sign out delete account blocked people", hint: "Profile, password, passkeys, 2FA and active sessions" },
    { to: "/app/settings/appearance", label: "Appearance", icon: IconMoon, tint: "#5E5CE6", keywords: "theme dark light system accent colour color personal", hint: "Personal light/dark mode and accent preference" },
    { to: "/app/settings/notifications", label: "Notifications", icon: IconBell, tint: "#FF3B30", keywords: "push email digest quiet hours sounds badges", hint: "Push, digest timing and quiet hours" },
    { to: "/app/settings/calendar", label: "Calendar", icon: IconCalendar, tint: "#FF2D55", keywords: "sync working hours booking events time zone", hint: "Working hours, booking links and calendar sync" },
  ] },
  { label: "Mail", items: [
    { to: "/app/settings/mail", label: "Mail routing", icon: IconMail, tint: "#0A84FF", keywords: "inbound outbound forwarding undo send saved replies read status dns", hint: "Undo send, saved replies, forwarding and read receipts" },
    { to: "/app/settings/mail-apps", label: "Mail apps", icon: IconSmartphone, tint: "#32ADE6", keywords: "imap phone desktop app password apple mail", hint: "App passwords and IMAP/SMTP details for desktop and mobile apps" },
    { to: "/app/settings/mail-archive", label: "Archive and retention", icon: IconArchive, tint: "#8E8E93", keywords: "retention keep delete years legal hold ediscovery search export case mbox compliance archive", hint: "Retention policies, legal holds and eDiscovery exports" },
    { to: "/app/settings/import", label: "Import and export", icon: IconDownload, tint: "#636366", keywords: "import export move data backup download zip csv calendar contacts mail tasks from another app undo clickup notion sync work sync", hint: "Sync ClickUp and Notion or move mail, contacts, tasks and calendars into or out of Multies" },
  ] },
  { label: "Build", items: [
    { to: "/app/settings/developers", label: "Developers", icon: IconCode, tint: "#1C1C1E", keywords: "api keys scopes mcp webhooks oauth apps tokens", hint: "API keys, MCP endpoints and OAuth apps" },
    { to: "/app/settings/sign-up-emails", label: "Sign-up emails", icon: IconMailCheck, tint: "#AF52DE", keywords: "auth emails branded confirm reset hook secret", hint: "Branded auth emails and custom SMTP/webhook delivery" },
  ] },
  // P1 layout: one sidebar. The pages the old Workspace sidebar listed beside Settings are here now.
  { label: "Admin", items: [
    { to: "/app/activity", label: "Activity", icon: IconActivity, tint: "#8E8E93", keywords: "log audit history changes messages who did what", hint: "Workspace audit log and recent changes" },
    { to: "/app/settings/admin", label: "Admin console", icon: IconShield, tint: "#1C1C1E", keywords: "admin console people policies sessions usage audit export", hint: "Workspace overview, one-flow onboarding and offboarding, policies, and sessions" },
    { to: "/app/settings/delegations", label: "Delegations and eDiscovery", icon: IconKey, tint: "#5E5CE6", keywords: "delegations orphan mailbox compliance ediscovery search", hint: "Personal mailbox shares, orphaned mailboxes, and audited compliance search" },
    { to: "/app/settings/sso", label: "SSO and SCIM", icon: IconShieldCheck, tint: "#0A84FF", keywords: "sso saml oidc microsoft google okta scim provisioning", hint: "Enterprise SAML 2.0, OIDC single sign-on, and SCIM 2.0 provisioning" },
    { to: "/app/settings/data-requests", label: "Data requests", icon: IconShieldCheck, tint: "#30B0C7", keywords: "privacy export delete my data erasure access request personal information", hint: "Privacy access and erasure requests" },
    { to: "/console", label: "Operator", icon: IconShield, tint: "#1C1C1E", keywords: "operator platform admin moderation reports console", hint: "Platform operator console and moderation tools" },
  ] },
];
const ALL_PANES = SETTINGS_GROUPS.flatMap((g) => g.items);

const MAIL_SETUP_PANES: Pane[] = [
  { to: "/app/settings/mailboxes", label: "Mailboxes", icon: IconTeam, tint: "#0071E3", keywords: "mailbox inbox address alias forward role sales support catch all", hint: "Step 2: create team mailboxes and aliases (add your domain first)" },
  { to: "/app/settings/domains", label: "Domains", icon: IconGlobe, tint: "#30B0C7", keywords: "domain dns records mx spf dkim dmarc verify own name", hint: "Step 1: add your custom domain and verify MX, SPF and DKIM" },
  { to: "/app/settings/deliverability", label: "Deliverability", icon: IconShieldCheck, tint: "#34C759", keywords: "spam inbox placement health score bounces suppression dmarc reports", hint: "Step 3: monitor DNS health, DMARC reports and bounce suppression" },
];
export const SETTINGS_GROUPS_P2: { label: string; items: Pane[] }[] = SETTINGS_GROUPS.map((g) => {
  const importPane = SETTINGS_GROUPS.flatMap((x) => x.items).find((p) => p.to === "/app/settings/import");
  if (g.label === "Workspace") return { ...g, items: importPane ? [...g.items, importPane] : g.items };
  if (g.label === "Mail") return { label: "Mail setup", items: [...MAIL_SETUP_PANES, ...g.items.filter((p) => p.to !== "/app/settings/import").map((p) => (p.to === "/app/settings/mail" ? { ...p, label: "Routing" } : p))] };
  return g;
});
const ALL_PANES_P2 = SETTINGS_GROUPS_P2.flatMap((g) => g.items);
export const groupsNow = () => (isNavP2() ? SETTINGS_GROUPS_P2 : SETTINGS_GROUPS);
const panesNow = () => (isNavP2() ? ALL_PANES_P2 : ALL_PANES);

export function paneFor(path: string): Pane {
  const clean = path.replace(/\/+$/, "") || "/app/settings";
  const all = panesNow();
  return all.find((p) => p.to !== "/app/settings" && (clean === p.to || clean.startsWith(p.to + "/"))) ?? all[0];
}

/** R59: panes tied to a server switch (chat channels, CHAT_CHANNELS) are listed only while it is on. */
export function panesFor(config: { mailApps?: boolean; chatChannels?: boolean; mailArchive?: boolean; reporting?: boolean; toursR130?: boolean; teamaiTd8?: boolean; mnetDeviceBridge?: boolean } | undefined, role?: string | null): (p: Pane) => boolean {
  return (p) =>
    (p.to !== "/app/settings/mail-apps" || !!config?.mailApps) &&
    (p.to !== "/app/devices" || !!config?.mnetDeviceBridge) &&
    (p.to !== "/app/settings/admin" || isWorkspaceAdminRole(role)) &&
    (p.to !== "/app/settings/sso" || isWorkspaceAdminRole(role)) &&
    (p.to !== "/app/settings/delegations" || isWorkspaceAdminRole(role) || hasWorkspacePermission(role, "security.archive.manage")) &&
    (p.to !== "/app/settings/tours" || (!!config?.toursR130 && isWorkspaceAdminRole(role))) &&
    (p.to !== "/app/settings/channels" || !!config?.chatChannels) &&
    (p.to !== "/app/settings/mail-archive" || (!!config?.mailArchive && (!role || hasWorkspacePermission(role, "security.archive.manage") || role === "member"))) &&
    (p.to !== "/app/settings/data-requests" || (!!config?.reporting && (!role || isWorkspaceAdminRole(role)))) &&
    (p.to !== "/app/settings/team-ai" || !!config?.teamaiTd8) &&
    (p.to !== "/app/settings/sign-up-emails" || !role || isWorkspaceAdminRole(role)) &&
    (p.to !== "/app/settings/developers" || !role || isWorkspaceAdminRole(role)) &&
    (p.to !== "/app/settings/import" || !role || isWorkspaceAdminRole(role)) &&
    (p.to !== "/app/settings/domains" || isWorkspaceAdminRole(role));
}

export function matchPanes(q: string): Pane[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = panesNow();
  if (!words.length) return all;
  return all.filter((p) => { const hay = `${tl("nav", p.label)} ${p.label} ${p.keywords}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
}

export function SettingsSearch({ value, onChange, onEnter }: { value: string; onChange: (v: string) => void; onEnter: () => void }) {
  return (
    <label className="relative block">
      <span className="sr-only">{tr("settings.search_settings")}</span>
      <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
      <input
        type="search" value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onEnter(); } if (e.key === "Escape") onChange(""); }}
        placeholder={tr("settings.search_settings")} data-testid="settings-search"
        className="h-8 w-full rounded-lg border border-line bg-fill/60 pl-8 pr-2 text-[13px] outline-none transition-[box-shadow,border-color] duration-150 placeholder:text-subtle focus:border-brand focus:bg-surface focus:shadow-[0_0_0_3px_rgb(0_113_227/0.18)] max-md:h-11 max-md:rounded-xl max-md:text-[16px]"
      />
    </label>
  );
}

/** Shared grouped Settings navigation rail rendered inside ContextSidebar (desktop) and tablet fallback aside. */
export function SettingsNavRail({ className }: { className?: string }) {
  const loc = useLocation();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const pane = paneFor(loc.pathname);
  const config = useConfig();
  const me = useMe();
  const shown = matchPanes(q).filter(panesFor(config.data, me.data?.organization?.role)).filter((p) => p.to !== "/console" || !!me.data?.user.platformAdmin);
  const groups = groupsNow().map((g) => ({ ...g, items: g.items.filter((i) => shown.includes(i)) })).filter((g) => g.items.length);
  const go = () => { if (shown[0]) { navigate(shown[0].to); setQ(""); } };
  return (
    <div className={cn("space-y-3", className)}>
      <SettingsSearch value={q} onChange={setQ} onEnter={go} />
      <nav aria-label={tr("common.settings")} className="space-y-4" data-testid="settings-rail">
        {groups.map((g) => (
          <div key={tl("nav", g.label)}>
            <p className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-subtle">{tl("nav", g.label)}</p>
            <ul className="space-y-px">
              {g.items.map((t) => {
                const I = t.icon;
                const active = pane.to === t.to;
                return (
                  <li key={t.to}>
                    <NavLink to={t.to} end={t.end} data-tour={navTourId(t.to, "pane")} onClick={() => setQ("")} aria-current={active ? "page" : undefined} className={() => cn(
                      "group flex items-center gap-2.5 rounded-md px-2 py-[6px] text-[13.5px] transition-colors duration-100 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60",
                      active ? "bg-brand-soft font-medium text-fg" : "text-fg/85 hover:bg-hover hover:text-fg",
                    )}>
                      <I className="h-4 w-4 shrink-0" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{tl("nav", t.label)}</span>
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {!groups.length && <p className="px-2 text-[13px] text-muted">No setting matches “{q}”.</p>}
      </nav>
    </div>
  );
}
