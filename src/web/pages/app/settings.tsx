import { useEffect, useMemo, useState } from "react";
import { ImportSection, XeroSection } from "./import-section";
import { AiSection } from "./ai-section";
import { AiTrustSection } from "./ai-trust-td1"; // TD1
import { SavedRepliesSection } from "./mail/saved-replies";
import { ReadStatusSection } from "./mail/splits"; // R31
import { AttachmentIndexSection } from "./attachment-index-settings"; // Tools P2 (17)
import { ShareLinksSetting } from "./work/share-sheet"; // R26 (MB-87)
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { isNavP2 } from "@/web/layouts/shell-nav"; // R121
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconFlag } from "@/web/components/ui/icons"; // R130
import { navTourId } from "@/shared/tours-r130"; // R130
import { IconArchive, IconActivity, IconShield, IconBack, IconBell, IconCalendar, IconCheck, IconChevronRight, IconCode, IconCreditCard, IconDownload, IconKey, IconMail, IconMailCheck, IconPlugZap, IconPlus, IconSearch, IconSend, IconShieldCheck, IconChats, IconSliders, IconSmartphone, IconSparkle, IconMoon, IconTeam, IconGlobe, IconTrash, IconWarning } from "@/web/components/ui/icon";
import { toast } from "sonner";
import { showError } from "@/web/lib/show-error";
import { api, ApiError } from "@/web/lib/api";
import { authClient, unwrap } from "@/web/lib/auth-client";
import { useConfig, useMe, useOrg, qk } from "@/web/lib/queries";
import { useMediaQuery } from "@/web/lib/use-compact";
import { TranslateSettingsLazy } from "@/web/components/lang-tools-r116-lazy"; // R116
import { Card, CopyButton, Kbd, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { useUndoSeconds } from "@/web/lib/undo-send";
import { UNDO_SEND_CHOICES } from "@/shared/undo-send";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select } from "@/web/components/ui/input";
import { timeAgo } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import { SendRulesSettings } from "./tools-automation/rules-section"; // Tools P2
import { COUNTRIES, DEFAULT_COUNTRY, DEFAULT_TIMEZONE, LANGUAGES, LOCALE, cleanLocale } from "@/shared/locale";
import { tr, tl } from "@/web/i18n"; // R104

/**
 * R38 premium pass 3: settings as a grouped rail (desktop) and a grouped list hub (phone), the way native settings
 * apps do it, instead of 12 tabs in one overflowing row. Every URL is unchanged. The large title names the pane you
 * are on, "Settings" sits above it as the eyebrow, and a search box filters panes by name and by what is inside them.
 * rea: files/teardowns/rea/linear/settings-nav-r38.md.
 */
type Pane = { to: string; label: string; end?: boolean; icon: React.ComponentType<{ className?: string }>; tint: string; keywords: string; hint?: string };
export const SETTINGS_GROUPS: { label: string; items: Pane[] }[] = [
  { label: "Workspace", items: [
    { to: "/app/settings", label: "General", end: true, icon: IconSliders, tint: "#8E8E93", keywords: "time zone language country workspace name logo share links agents keys tools documents export delete workspace", hint: "Workspace defaults, time zone, AI toggle, share links and exports" },
    { to: "/app/settings/branding", label: "Branding", icon: IconSparkle, tint: "#FF2D55", keywords: "brand theme logo colours colors company font corners dark light preset accent sidebar", hint: "Logo, colours, typography and workspace theme" }, // R77
    { to: "/app/settings/team", label: "Team", icon: IconTeam, tint: "#0071E3", keywords: "members invite roles admin agents guests remove", hint: "Invite people, assign admin roles and manage seats" },
    { to: "/app/settings/team-ai", label: "Team AI", icon: IconSparkle, tint: "#AF52DE", keywords: "ai assistant memory remember instructions prompts routines schedule automation chat answers key", hint: "Shared memory, instructions and Team AI routines" }, // TD8
    { to: "/app/settings/channels", label: "Chat channels", icon: IconChats, tint: "#25D366", keywords: "whatsapp messenger instagram facebook meta chat channels connect number customers", hint: "Connect WhatsApp, Messenger and Instagram channels" }, // C1
    { to: "/app/settings/apps", label: "Connections", icon: IconPlugZap, tint: "#5E5CE6", keywords: "apps integrations social media post schedule facebook instagram linkedin pinterest reddit youtube slack notion hubspot connect connected accounts mailbox imap smtp gmail outlook webhooks zapier", hint: "External mail accounts (Gmail, Outlook, IMAP), social and webhooks" }, // R80C; R82F (MB-279): mail accounts and webhooks live here too
    { to: "/app/settings/billing", label: "Billing", icon: IconCreditCard, tint: "#34C759", keywords: "plan invoices card upgrade receipts tax", hint: "Plan, add-ons, payment method and invoices" },
    { to: "/app/settings/tours", label: "Tours", icon: IconFlag, tint: "#FF9500", keywords: "tours onboarding get started checklist guide walk through new people help", hint: "Onboarding checklists and walkthrough guides" }, // R130
  ] },
  { label: "You", items: [
    { to: "/app/settings/account", label: "Account and security", icon: IconShieldCheck, tint: "#FF9500", keywords: "password two factor passkey sessions devices sign out delete account blocked people", hint: "Profile, password, passkeys, 2FA and active sessions" },
    { to: "/app/settings/appearance", label: "Appearance", icon: IconMoon, tint: "#5E5CE6", keywords: "theme dark light system accent colour color personal", hint: "Personal light/dark mode and accent preference" }, // R77
    { to: "/app/settings/notifications", label: "Notifications", icon: IconBell, tint: "#FF3B30", keywords: "push email digest quiet hours sounds badges", hint: "Push, digest timing and quiet hours" },
    { to: "/app/settings/calendar", label: "Calendar", icon: IconCalendar, tint: "#FF2D55", keywords: "sync working hours booking events time zone", hint: "Working hours, booking links and calendar sync" },
  ] },
  { label: "Mail", items: [
    { to: "/app/settings/mail", label: "Mail routing", icon: IconMail, tint: "#0A84FF", keywords: "inbound outbound forwarding undo send saved replies read status dns", hint: "Undo send, saved replies, forwarding and read receipts" },
    { to: "/app/settings/mail-apps", label: "Mail apps", icon: IconSmartphone, tint: "#32ADE6", keywords: "imap phone desktop app password apple mail", hint: "App passwords and IMAP/SMTP details for desktop and mobile apps" },
    { to: "/app/settings/mail-archive", label: "Archive and retention", icon: IconArchive, tint: "#8E8E93", keywords: "retention keep delete years legal hold ediscovery search export case mbox compliance archive", hint: "Retention policies, legal holds and eDiscovery exports" }, // R111
    { to: "/app/settings/sign-up-emails", label: "Sign-up emails", icon: IconMailCheck, tint: "#AF52DE", keywords: "auth emails branded confirm reset hook secret", hint: "Branded auth emails and custom SMTP/webhook delivery" },
    { to: "/app/settings/import", label: "Import and export", icon: IconDownload, tint: "#636366", keywords: "import export move data backup download zip csv calendar contacts mail tasks from another app undo", hint: "Move mail, contacts, tasks and calendars into or out of Multies" },
  ] },
  { label: "Build", items: [
    { to: "/app/settings/developers", label: "Developers", icon: IconCode, tint: "#1C1C1E", keywords: "api keys scopes mcp webhooks oauth apps tokens", hint: "API keys, MCP endpoints and OAuth apps" },
  ] },
  // P1 layout: one sidebar. The pages the old Workspace sidebar listed beside Settings are here now.
  { label: "Admin", items: [
    { to: "/app/activity", label: "Activity", icon: IconActivity, tint: "#8E8E93", keywords: "log audit history changes messages who did what", hint: "Workspace audit log and recent changes" },
    { to: "/app/settings/data-requests", label: "Data requests", icon: IconShieldCheck, tint: "#30B0C7", keywords: "privacy export delete my data erasure access request personal information", hint: "Privacy access and erasure requests" }, // R112
    { to: "/console", label: "Operator", icon: IconShield, tint: "#1C1C1E", keywords: "operator platform admin moderation reports console", hint: "Platform operator console and moderation tools" }, // OPS1
  ] },
];
const ALL_PANES = SETTINGS_GROUPS.flatMap((g) => g.items);

/**
 * R121 (layout plan P2, NAV_P2_R121): Mail setup. Mailboxes, Domains and Deliverability leave the Mail sidebar for the one
 * Settings sidebar, next to Routing (was Mail routing), Mail apps, Archive and Sign-up emails. Import and export, which
 * covers more than mail, joins Workspace. Every other group is unchanged.
 */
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
const groupsNow = () => (isNavP2() ? SETTINGS_GROUPS_P2 : SETTINGS_GROUPS);
const panesNow = () => (isNavP2() ? ALL_PANES_P2 : ALL_PANES);

export function paneFor(path: string): Pane {
  const clean = path.replace(/\/+$/, "") || "/app/settings";
  const all = panesNow();
  return all.find((p) => p.to !== "/app/settings" && (clean === p.to || clean.startsWith(p.to + "/"))) ?? all[0];
}
/** R59: panes tied to a server switch (chat channels, CHAT_CHANNELS) are listed only while it is on. */
export function panesFor(config: { chatChannels?: boolean; mailArchive?: boolean; reporting?: boolean; toursR130?: boolean; teamaiTd8?: boolean } | undefined, role?: string | null): (p: Pane) => boolean {
  return (p) => (p.to !== "/app/settings/tours" || (!!config?.toursR130 && (role === "owner" || role === "admin"))) && (p.to !== "/app/settings/channels" || !!config?.chatChannels) && (p.to !== "/app/settings/mail-archive" || !!config?.mailArchive) && (p.to !== "/app/settings/data-requests" || !!config?.reporting) && (p.to !== "/app/settings/team-ai" || !!config?.teamaiTd8);
}
export function matchPanes(q: string): Pane[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = panesNow();
  if (!words.length) return all;
  return all.filter((p) => { const hay = `${tl("nav", p.label)} ${p.label} ${p.keywords}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
}

function Tile({ pane, size = "md" }: { pane: Pane; size?: "sm" | "md" }) {
  const I = pane.icon;
  return (
    <span className={cn("grid shrink-0 place-items-center text-white shadow-[inset_0_0_0_0.5px_rgb(255_255_255/0.18),0_1px_1px_rgb(0_0_0/0.12)]", size === "sm" ? "h-[22px] w-[22px] rounded-[6px] [&_svg]:h-[13px] [&_svg]:w-[13px]" : "h-[29px] w-[29px] rounded-[7px] [&_svg]:h-4 [&_svg]:w-4")} style={{ background: pane.tint }} aria-hidden>
      <I />
    </span>
  );
}

function SettingsSearch({ value, onChange, onEnter }: { value: string; onChange: (v: string) => void; onEnter: () => void }) {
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

export function SettingsLayout() {
  const loc = useLocation();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const desktopPane = useMediaQuery("(min-width: 768px)");
  useEffect(() => { if (loc.hash) setTimeout(() => document.getElementById(loc.hash.slice(1))?.scrollIntoView({ behavior: "smooth" }), 100); }, [loc.hash]);
  const pane = paneFor(loc.pathname);
  const atHub = (loc.pathname.replace(/\/+$/, "") === "/app/settings") && !loc.hash;
  // R82F (MB-283): the tab title comes from the app shell (pageTitle), the same for every page.
  const config = useConfig();
  const me = useMe();
  const shown = matchPanes(q).filter(panesFor(config.data, me.data?.organization?.role)).filter((p) => p.to !== "/console" || !!me.data?.user.platformAdmin);
  const groups = groupsNow().map((g) => ({ ...g, items: g.items.filter((i) => shown.includes(i)) })).filter((g) => g.items.length);
  const go = () => { if (shown[0]) { navigate(shown[0].to); setQ(""); } };
  return (
    <div className="md:grid md:grid-cols-[236px_minmax(0,1fr)] md:gap-8 lg:gap-10">
      {/* Desktop: a sticky grouped rail. */}
      <aside className="max-md:hidden">
        <div className="sticky top-4 space-y-4">
          <SettingsSearch value={q} onChange={setQ} onEnter={go} />
          <nav aria-label={tr("common.settings")} className="space-y-4" data-testid="settings-rail">
            {groups.map((g) => (
              <div key={tl("nav", g.label)}>
                <p className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-subtle">{tl("nav", g.label)}</p>
                <ul className="space-y-px">
                  {g.items.map((t) => (
                    <li key={t.to}>
                      <NavLink to={t.to} end={t.end} data-tour={navTourId(t.to, "pane")} onClick={() => setQ("")} aria-current={pane.to === t.to ? "page" : undefined} className={() => cn(
                        "group flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13.5px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60",
                        pane.to === t.to ? "bg-brand-soft font-medium text-fg shadow-[inset_0_0_0_0.5px_rgb(0_113_227/0.25)]" : "text-muted hover:bg-hover hover:text-fg",
                      )}>
                        <Tile pane={t} size="sm" />
                        <span className="truncate">{tl("nav", t.label)}</span>
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {!groups.length && <p className="px-2 text-[13px] text-muted">No setting matches “{q}”.</p>}
          </nav>
        </div>
      </aside>

      <div className="min-w-0">
        {/* Phone: the hub is a grouped list; every pane gets a back row. */}
        {atHub ? (
          <div className="md:hidden">
            <PageHeader title={tr("common.settings")} />
            <div className="mb-5"><SettingsSearch value={q} onChange={setQ} onEnter={go} /></div>
            <nav aria-label={tr("common.settings")} className="space-y-6" data-testid="settings-hub">
              {groups.map((g) => (
                <section key={tl("nav", g.label)}>
                  <h2 className="mb-1.5 px-4 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">{tl("nav", g.label)}</h2>
                  <ul className="overflow-hidden rounded-[14px] border border-line bg-surface shadow-card">
                    {g.items.map((t, i) => (
                      <li key={t.to}>
                        <NavLink to={t.to === "/app/settings" ? "/app/settings/general" : t.to} data-tour={navTourId(t.to, "pane")} className="flex min-h-[48px] items-center gap-3 pl-4 pr-3 transition-colors duration-150 active:bg-hover">
                          <Tile pane={t} />
                          <span className={cn("flex min-h-[48px] flex-1 items-center justify-between gap-2 py-2 text-[16px]", i > 0 && "border-t border-line")}>
                            <span className="min-w-0">
                              <span className="block truncate">{tl("nav", t.label)}</span>
                              {t.hint && <span aria-hidden="true" className="mt-0.5 block truncate text-[12px] text-subtle">{t.hint}</span>}
                            </span>
                            <IconChevronRight className="h-4 w-4 shrink-0 text-subtle" />
                          </span>
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {!groups.length && <p className="px-4 text-[15px] text-muted">No setting matches “{q}”.</p>}
            </nav>
          </div>
        ) : (
          <NavLink to="/app/settings" end className="mb-2 inline-flex min-h-11 items-center gap-1 text-[16px] text-brand-hover md:hidden" data-testid="settings-back">
            <IconBack className="h-5 w-5" />{tr("common.settings")}
          </NavLink>
        )}
        <div className={cn(atHub && "max-md:hidden")}>
          <div className="mb-6 flex items-center gap-3 max-md:mb-4">
            <span className="max-md:hidden"><Tile pane={pane} /></span>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-brand-hover max-md:hidden">{tr("common.settings")}</p>
              <h1 className="large-title" data-testid="settings-title">{tl("nav", pane.label)}</h1>
              {pane.hint && desktopPane && <p className="mt-0.5 text-[13px] text-muted">{pane.hint}</p>}
            </div>
          </div>
          <div className="settings-pane"><Outlet /></div>
        </div>
      </div>
    </div>
  );
}

export function GeneralSettings() {
  const translateOn = !!useConfig().data?.translateR116; // R116
  return (
    <div className="space-y-6">
      <PreferencesSection />
      {translateOn && <Section id="translate" title={tr("settings.translate_and_read_aloud")} description={tr("settings.just_for_you_on_this_device_translate_mail_docs")}><TranslateSettingsLazy /></Section>}
      <WorkspaceSection />
      <Section id="share-links" title={tr("settings.share_links")} description={tr("settings.read_only_links_to_a_doc_or_a_board_for_people_o")}><ShareLinksSetting /></Section>
      <AiTrustSection />
      <AiSection />
      <ToolsSection />
      <AttachmentIndexSection Section={Section} />
      <SendRulesSettings Section={Section} /> {/* Tools P2: auto rules before sending */}
      <XeroSection />
      <WorkspaceExport />
      <DangerZone />
    </div>
  );
}

/** R63: workspace admins turn document Tools off (or back on). Listed only where the deployment has Tools. */
function ToolsSection() {
  const config = useConfig();
  const me = useMe();
  const qc = useQueryClient();
  const on = !!config.data?.tools;
  const q = useQuery({ queryKey: ["tools-settings"], enabled: on, queryFn: () => api.get<{ on: boolean }>("/tools/settings") });
  const m = useMutation({
    mutationFn: (v: boolean) => api.put<{ on: boolean }>("/tools/settings", { on: v }),
    onSuccess: (r) => { qc.setQueryData(["tools-settings"], r); qc.invalidateQueries({ queryKey: ["tools"] }); toast.success(r.on ? "Tools turned on" : "Tools turned off"); },
    onError: (e) => showError(e),
  });
  if (!on) return null;
  const isAdmin = me.data?.organization?.role !== "member";
  return (
    <Section id="tools" title={tr("settings.tools")} description={tr("settings.compress_merge_convert_and_the_other_document_to")}>
      {q.isPending ? <Skeleton className="h-6 w-64" /> : (
        <div className="space-y-2 text-sm">
          <Switch checked={!!q.data?.on} disabled={!isAdmin || m.isPending} onChange={(v) => m.mutate(v)} label={tr("settings.let_people_in_this_workspace_use_tools")} showLabel />
          {!isAdmin && <p className="text-muted">{tr("settings.only_workspace_admins_can_change_this")}</p>}
        </div>
      )}
    </Section>
  );
}

export function MailSettings() {
  return (
    <div className="space-y-6">
      <UndoSendSection />
      <ReadStatusSection Section={Section} />
      <SavedRepliesSection Section={Section} />
      <InboundSection />
      <OutboundSection />
      <ImportSection />
    </div>
  );
}

/** How long Send waits before posting, so a message can be taken back. Kept on this device, per browser. */
function UndoSendSection() {
  const [seconds, setSeconds] = useUndoSeconds();
  return (
    <Section id="undo-send" title={tr("settings.undo_send")} description={<>After you press Send, Multies holds the message for a few seconds so you can take it back. Press <Kbd>Z</Kbd> or Undo while it counts down. This choice is saved on this device.</>}>
      <div role="radiogroup" aria-label={tr("settings.undo_send_window")} className="inline-flex rounded-lg bg-fill p-0.5">
        {UNDO_SEND_CHOICES.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={seconds === n} onClick={() => setSeconds(n)}
            className={cn("h-8 min-w-14 rounded-md px-3 text-[13px] transition-colors max-sm:min-h-11", seconds === n ? "bg-elevated font-medium text-fg shadow-sm" : "text-muted hover:text-fg")}>
            {n} seconds
          </button>
        ))}
      </div>
    </Section>
  );
}

/** Owners and admins can take everything with them: settings, members, audit log and mail. */
function WorkspaceExport() {
  const me = useMe();
  const role = me.data?.organization?.role;
  if (role !== "owner" && role !== "admin") return null;
  return (
    <Section title={tr("settings.export_workspace_data")} description={tr("settings.a_zip_with_your_settings_members_domains_mailbox")}>
      <a href="/api/account/workspace/export" download className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-sm font-medium hover:bg-hover">
        <IconDownload className="h-4 w-4" aria-hidden />{tr("settings.download_zip")}
      </a>
    </Section>
  );
}

function DangerZone() {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmWord, setConfirmWord] = useState("");
  const hasPassword = me.data?.hasPassword !== false;
  const del = useMutation({
    mutationFn: () => api.del<{ remaining: boolean }>("/account/workspace", hasPassword ? { password } : {}),
    onSuccess: () => { qc.clear(); toast.success(tr("settings.workspace_deleted")); navigate("/app"); },
  });
  const needsReauth = del.error instanceof ApiError && del.error.code === "reauth_required";
  if (me.data?.organization?.role !== "owner") return null;
  return (
    <Section title={tr("settings.danger_zone")} description={tr("settings.deleting_a_workspace_removes_its_domains_mailbox")}>
      <Button variant="danger" onClick={() => setOpen(true)}><IconTrash className="h-4 w-4" />{tr("settings.delete_workspace")}</Button>
      <Dialog open={open} onClose={() => { setOpen(false); del.reset(); }} title={`Delete ${me.data.organization.name}?`} description={tr("settings.everything_in_this_workspace_is_permanently_dele")}
        footer={<><Button variant="secondary" onClick={() => { setOpen(false); del.reset(); }}>{tr("common.cancel")}</Button><Button variant="danger" loading={del.isPending} disabled={hasPassword ? !password : confirmWord !== "DELETE"} onClick={() => del.mutate()}>{tr("settings.delete_workspace")}</Button></>}>
        <div className="space-y-3">
          {del.error instanceof ApiError && (
            <div role="alert" className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2.5 text-sm text-bad">
              {del.error.message}
              {needsReauth && <> <a href="/login?next=/app/settings" className="font-medium underline underline-offset-2">{tr("settings.sign_in_again")}</a></>}
            </div>
          )}
          {hasPassword ? (
            <Field label={tr("settings.confirm_with_your_password")}>
              {(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
            </Field>
          ) : (
            <Field label={tr("settings.type_delete_to_confirm")} hint={tr("settings.you_signed_in_with_multies_sign_in_so_there_s_no")}>
              {(p) => <Input {...p} autoComplete="off" autoCapitalize="characters" value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} />}
            </Field>
          )}
        </div>
      </Dialog>
    </Section>
  );
}

export function Section({ id, title, description, children }: { id?: string; title: string; description: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card id={id} className="scroll-mt-6">
      <div className="grid gap-6 p-5 md:grid-cols-[260px_1fr] md:p-6">
        <div><h2 className="text-[15px] font-semibold">{title}</h2><div className="mt-1 text-sm text-muted">{description}</div></div>
        <div className="min-w-0">{children}</div>
      </div>
    </Card>
  );
}

/** The person's own time zone and language. Every date in the app shows in their zone. */
function PreferencesSection() {
  const me = useMe();
  const langOn = !!useConfig().data?.langR104; // R104: the app itself follows this language
  const qc = useQueryClient();
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [timezone, setTimezone] = useState<string>("");
  const [locale, setLocale] = useState<string>("");
  useEffect(() => {
    if (!me.data) return;
    setTimezone(me.data.user.timezone ?? own ?? me.data.organization?.timezone ?? DEFAULT_TIMEZONE);
    setLocale(me.data.user.locale ?? cleanLocale(navigator.language) ?? "en");
  }, [me.data, own]);
  const zones = useMemo(() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [DEFAULT_TIMEZONE];
    return own && all.includes(own) ? [own, ...all.filter((z) => z !== own)] : all;
  }, [own]);
  const names = useMemo(() => { try { return new Intl.DisplayNames([locale || "en", "en"], { type: "language" }); } catch { return null; } }, [locale]);
  const langs = useMemo(() => (LANGUAGES as readonly string[]).includes(locale) || !locale ? [...LANGUAGES] : [locale, ...LANGUAGES], [locale]);
  const m = useMutation({
    mutationFn: () => api.patch("/account/preferences", { timezone, locale }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.me }); toast.success(tr("settings.saved")); },
    onError: (e) => showError(e),
  });
  const dirty = !!me.data && (timezone !== (me.data.user.timezone ?? "") || locale !== (me.data.user.locale ?? ""));
  return (
    <Section id="preferences" title={tr("settings.your_time_zone_and_language")} description={tr("settings.just_for_you_chat_mail_meetings_and_reminders_sh")}>
      {me.isPending ? <Skeleton className="h-10 max-w-md" /> : (
        <form className="grid max-w-xl gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
          <Field label={tr("settings.your_time_zone")}>{(p) => (
            <Select {...p} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </Select>
          )}</Field>
          <Field label={tr("settings.your_language")} hint={langOn ? tr("settings.language_hint") : "Multies is in English for now. This sets dates and numbers."}>{(p) => (
            <Select {...p} value={locale} onChange={(e) => setLocale(e.target.value)}>
              {langs.map((l) => <option key={l} value={l}>{names?.of(l) ?? l}</option>)}
            </Select>
          )}</Field>
          <div className="sm:col-span-2">
            <Button type="submit" variant="secondary" loading={m.isPending} disabled={!dirty}>{tr("common.save")}</Button>
          </div>
        </form>
      )}
    </Section>
  );
}

function WorkspaceSection() {
  const org = useOrg();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState<string>(DEFAULT_TIMEZONE);
  const [country, setCountry] = useState<string>(DEFAULT_COUNTRY);
  useEffect(() => {
    if (!org.data) return;
    setName(org.data.organization.name);
    setTimezone(org.data.organization.timezone);
    setCountry(org.data.organization.country);
  }, [org.data]);
  const zones = useMemo(() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [DEFAULT_TIMEZONE];
    // The browser's own zone first, then every zone.
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return own && all.includes(own) ? [own, ...all.filter((z) => z !== own)] : all;
  }, []);
  const regionName = useMemo(() => new Intl.DisplayNames([LOCALE], { type: "region" }), []);
  const o = org.data?.organization;
  const dirty = !!o && (name !== o.name || timezone !== o.timezone || country !== o.country);
  const m = useMutation({
    mutationFn: () => api.patch("/org", { name, timezone, country }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.org }); qc.invalidateQueries({ queryKey: qk.me }); toast.success(tr("settings.workspace_saved")); },
    onError: (e) => showError(e),
  });
  return (
    <Section title={tr("settings.workspace")} description={tr("settings.the_name_your_team_sees_and_where_dates_and_bill")}>
      {org.isPending ? <Skeleton className="h-10 max-w-md" /> : (
        <form className="grid max-w-xl gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
          <Field label={tr("settings.workspace_name")} className="sm:col-span-2">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />}</Field>
          <Field label={tr("settings.time_zone")}>{(p) => (
            <Select {...p} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </Select>
          )}</Field>
          <Field label={tr("settings.country")}>{(p) => (
            <Select {...p} value={country} onChange={(e) => setCountry(e.target.value)}>
              {[...COUNTRIES].map((c) => ({ c, n: regionName.of(c) ?? c })).sort((a, b) => a.n.localeCompare(b.n)).map(({ c, n }) => <option key={c} value={c}>{n}</option>)}
            </Select>
          )}</Field>
          <div className="sm:col-span-2">
            <Button type="submit" variant="secondary" loading={m.isPending} disabled={!name.trim() || !dirty}>{tr("common.save")}</Button>
          </div>
        </form>
      )}
    </Section>
  );
}

interface InboundKey { id: string; createdAt: string; lastUsedAt: string | null }

function InboundSection() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ["inbound-keys"], queryFn: async () => (await api.get<{ keys: InboundKey[] }>("/inbound-keys")).keys });
  const [created, setCreated] = useState<{ id: string; secret: string; webhookUrl: string } | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<{ key: { id: string; secret: string }; webhookUrl: string }>("/inbound-keys"),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["inbound-keys"] }); setCreated({ ...r.key, webhookUrl: r.webhookUrl }); },
    onError: (e) => showError(e),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/inbound-keys/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inbound-keys"] }); toast.success(tr("settings.key_revoked")); },
    onError: (e) => showError(e),
  });
  const webhook = `${window.location.origin}/api/inbound/cloudflare`;
  return (
    <Section id="inbound" title={tr("settings.inbound_mail")} description={<>{tr("settings.cloudflare_email_routing_receives_your_mail_and")}</>}>
      <ol className="space-y-4 text-sm">
        <Step n={1} title={tr("settings.point_your_domain_at_cloudflare_email_routing")}>Add the domain to Cloudflare and enable <b className="font-medium">Email → Email Routing</b>. Your domain page will show the MX and SPF checks turn green.</Step>
        <Step n={2} title={tr("settings.create_a_signing_key")}>
          <div className="mt-2 space-y-2">
            {keys.isPending ? <Skeleton className="h-12" /> : keys.data?.map((k) => (
              <div key={k.id} className="flex items-center justify-between gap-3 border-b border-line py-2.5 last:border-b-0">
                <div className="flex min-w-0 items-center gap-2.5"><IconKey className="h-4 w-4 shrink-0 text-subtle" /><code className="truncate font-mono text-[12.5px]">{k.id}</code></div>
                <div className="flex shrink-0 items-center gap-3 text-xs text-subtle">
                  <span>{k.lastUsedAt ? `used ${timeAgo(k.lastUsedAt)}` : "never used"}</span>
                  <button onClick={() => revoke.mutate(k.id)} className="rounded p-1 hover:bg-hover hover:text-bad" aria-label={`Revoke ${k.id}`}><IconTrash className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ))}
            <Button size="sm" variant="secondary" onClick={() => create.mutate()} loading={create.isPending}><IconPlus className="h-4 w-4" />{tr("settings.create_key")}</Button>
          </div>
        </Step>
        <Step n={3} title={tr("settings.deploy_the_email_worker")}>
          <p>Route your domain catch-all to the Multies inbound email handler so incoming messages arrive in your mailboxes.</p>
          <details className="mt-2 rounded-lg border border-line bg-elevated/40 px-3 py-2 text-xs">
            <summary className="cursor-pointer font-medium text-fg">Self-hosted and operator worker setup</summary>
            <p className="mt-2 text-muted">From the <code className="font-mono text-[12px]">email-worker/</code> folder, set the webhook URL and key, then route your catch-all to the worker.</p>
            <pre tabIndex={0} aria-label={tr("settings.email_worker_settings")} className="mt-2 overflow-x-auto rounded-lg border border-line bg-bg/60 p-3 font-mono text-[12px] leading-relaxed text-fg/85">{`MULTIES_WEBHOOK_URL = "${webhook}"
MULTIES_KEY_ID      = "${keys.data?.[0]?.id ?? "ink_…"}"
npx wrangler deploy
npx wrangler secret put MULTIES_KEY_SECRET`}</pre>
          </details>
        </Step>
      </ol>
      <Dialog open={!!created} onClose={() => setCreated(null)} title={tr("settings.your_new_signing_key")} description={tr("settings.copy_the_secret_now_it_won_t_be_shown_again")}
        footer={<Button onClick={() => setCreated(null)}><IconCheck className="h-4 w-4" />{tr("settings.i_ve_saved_it")}</Button>}>
        {created && (
          <div className="space-y-3 text-sm">
            <Secret label="MULTIES_KEY_ID" value={created.id} />
            <Secret label="MULTIES_KEY_SECRET" value={created.secret} />
            <Secret label="MULTIES_WEBHOOK_URL" value={webhook} />
          </div>
        )}
      </Dialog>
    </Section>
  );
}

function Secret({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-muted">{label}</div>
      <div className="flex items-center gap-2 rounded-lg border border-line bg-bg/60 px-3 py-2"><code className="min-w-0 flex-1 break-all font-mono text-[12.5px]">{value}</code><CopyButton value={value} /></div>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line-strong text-[11px] font-semibold text-muted">{n}</span>
      <div className="min-w-0 flex-1"><div className="font-medium">{title}</div><div className="mt-0.5 text-muted">{children}</div></div>
    </li>
  );
}

function OutboundSection() {
  const config = useConfig();
  const live = config.data?.outboundDriver && config.data.outboundDriver !== "log";
  return (
    <Section title={tr("settings.outbound_mail")} description={tr("settings.how_mail_to_addresses_outside_multies_leaves_the")}>
      <div className={cn("flex gap-3 border-l-2 py-1 pl-4 text-sm", live ? "border-ok" : "border-warn")}>
        {live ? <IconSend className="mt-0.5 h-4 w-4 shrink-0 text-ok" /> : <IconWarning className="mt-0.5 h-4 w-4 shrink-0 text-warn" />}
        <div>
          <div className="font-medium">{live ? "Sending to outside addresses is on" : "No email provider connected"}</div>
          <p className="mt-0.5 text-muted">
            {live ? "Mail to outside addresses goes out once your domain is verified for sending too (the sending service gives you its own SPF and DKIM records). Until then, mail to outside addresses is saved to Sent and marked held in Activity." : "Mail between Multies addresses is delivered instantly. Mail to outside addresses is saved to Sent and logged as queued until the server has an email provider key."}
          </p>
        </div>
      </div>
    </Section>
  );
}

export function AccountSection() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [deleting, setDeleting] = useState(false);
  const [confirmPw, setConfirmPw] = useState("");
  const change = useMutation({
    mutationFn: () => unwrap(authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true })),
    onSuccess: () => { setCurrent(""); setNext(""); setFields({}); toast.success(tr("settings.password_changed"), { description: "Other devices were signed out." }); },
    onError: (e) => { if (e instanceof ApiError && e.fields) setFields(e.fields); else showError(e); },
  });
  const me = useMe();
  const hasPassword = me.data?.hasPassword !== false;
  const [confirmWord, setConfirmWord] = useState("");
  // Goes through /api/account, which handles password and Auth0 sign ins alike and removes the Auth0 login too.
  const del = useMutation({
    mutationFn: () => api.del("/account", { confirm: "DELETE", password: hasPassword ? confirmPw : undefined }),
    onSuccess: () => { qc.clear(); navigate("/"); toast.success(tr("settings.your_account_was_deleted")); },
  });
  const delError = del.error instanceof Error ? del.error : null;
  const needsReauth = del.error instanceof ApiError && del.error.code === "reauth_required";
  return (
    <Section title={hasPassword ? tr("common.password") : "Sign-in and account"} description={hasPassword ? tr("settings.changing_it_signs_you_out_on_every_other_device") : "You signed in through your identity provider, so your password is managed there."}>
      {hasPassword ? (
        <form className="max-w-md space-y-3" onSubmit={(e) => { e.preventDefault(); setFields({}); change.mutate(); }}>
          <Field label={tr("settings.current_password")} error={fields.currentPassword}>{(p) => <Input {...p} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
          <Field label={tr("settings.new_password")} hint={tr("settings.at_least_10_characters")} error={fields.newPassword}>{(p) => <Input {...p} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="secondary" loading={change.isPending} disabled={!current || next.length < 10}>{tr("settings.update_password")}</Button>
          </div>
        </form>
      ) : (
        <p className="max-w-md text-sm text-muted">Your account uses single sign-on. Passkeys and active devices are managed below.</p>
      )}
      <div className="mt-6 flex max-w-md flex-col gap-3 border-t border-line pt-6 sm:flex-row sm:items-center sm:justify-between">
        <div><h3 className="text-sm font-medium">{tr("settings.delete_account")}</h3><p className="text-xs text-subtle">{tr("settings.removes_you_and_any_workspace_where_you_re_the_o")}</p></div>
        <Button variant="danger" size="sm" onClick={() => setDeleting(true)}>{tr("settings.delete_account")}</Button>
      </div>
      <Dialog open={deleting} onClose={() => { setDeleting(false); del.reset(); }} title={tr("settings.delete_your_account")} description={tr("settings.this_permanently_deletes_your_account_and_any_wo")}
        footer={<><Button variant="ghost" onClick={() => { setDeleting(false); del.reset(); }}>{tr("common.cancel")}</Button><Button variant="danger" disabled={hasPassword ? !confirmPw : confirmWord !== "DELETE"} loading={del.isPending} onClick={() => del.mutate()} data-testid="delete-account-confirm">{tr("settings.delete_forever")}</Button></>}>
        <div className="space-y-3">
          {delError && (
            <div role="alert" data-testid="delete-account-error" className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2.5 text-sm text-bad">
              {delError.message}
              {needsReauth && <> <a href="/login?next=/app/settings/account" className="font-medium underline underline-offset-2">{tr("settings.sign_in_again")}</a></>}
            </div>
          )}
          {hasPassword
            ? <Field label={tr("settings.confirm_with_your_password")}>{(p) => <Input {...p} type="password" autoComplete="current-password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} />}</Field>
            : <Field label={tr("settings.type_delete_to_confirm")} hint={tr("settings.you_signed_in_with_multies_sign_in_so_there_s_no")}>{(p) => <Input {...p} autoComplete="off" autoCapitalize="characters" value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} />}</Field>}
        </div>
      </Dialog>
    </Section>
  );
}
