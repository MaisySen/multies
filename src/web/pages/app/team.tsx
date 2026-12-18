import { useConfig } from "@/web/lib/queries"; // R126
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { IconAgent, IconAssign, IconClock, IconTeam, IconUserCheck, IconCrown, IconEdit, IconKey, IconLink, IconLock, IconMail, IconMore, IconPause, IconPlay, IconPlus, IconRefresh, IconShield, IconTrash, IconUserMinus, IconZap } from "@/web/components/ui/icon";
import { AgentTriggersDialog } from "./agent-triggers"; // R28 (DF-3 slice 3)
import { toast } from "sonner";
import { showError } from "@/web/lib/show-error";
import { api, ApiError, errorMessage } from "@/web/lib/api";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { qk, useDomains, useMailboxes, useMe, useTeam } from "@/web/lib/queries";
import { teamPickable } from "@/web/lib/mail-level-priv1b"; // PRIV1b (P24, P66)
import type { InvitableRole, InviteCreated, LicenceTier, Mailbox, PendingInvite, Role, TeamMember } from "@/web/lib/types";
import { Avatar, Badge, Card, CopyButton, EmptyState, Meter, Skeleton } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { ConfirmButton } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import { initials, timeAgo } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import { HeadlineTile } from "@/web/components/premium5-r39";
import { teamHeadline } from "@/web/lib/premium5-r39";
import { NoContactsArt } from "@/web/components/illustrations";
import { tr, useLang } from "@/web/i18n";
import "@/web/i18n/w3/en-admin";
import { planHasFeature } from "@/shared/plan-features";
import {
  hasWorkspacePermission,
  INVITABLE_ROLES,
  isPrivilegedRole,
  isWorkspaceAdminRole,
  LICENCE_TIER_META,
  LICENCE_TIERS,
  ROLE_META,
} from "@/shared/roles";
import { TeamGuestsPanel, TeamLicencesPanel, TeamStructurePanel } from "./team-panels";

function roleCopy(role: Role): string {
  if (role === "owner") return tr("team3.role_owner_desc");
  if (role === "admin") return tr("team3.role_admin_desc");
  if (role === "member") return tr("team3.role_member_desc");
  return ROLE_META[role].description;
}

function roleLabel(role: Role): string {
  if (role === "owner") return tr("team3.owner");
  if (role === "admin") return tr("team3.admin");
  if (role === "member") return tr("team3.member");
  return ROLE_META[role].label;
}

function RoleBadge({ role }: { role: Role }) {
  useLang();
  if (role === "owner") return <Badge tone="brand"><IconCrown className="h-3 w-3" />{tr("team3.owner")}</Badge>;
  if (role === "admin") return <Badge tone="ok"><IconShield className="h-3 w-3" />{tr("team3.admin")}</Badge>;
  if (role === "security_admin") return <Badge tone="warn"><IconShield className="h-3 w-3" />{ROLE_META[role].label}</Badge>;
  if (role === "billing_admin" || role === "team_lead") return <Badge tone="brand">{ROLE_META[role].label}</Badge>;
  if (role === "guest") return <Badge>{ROLE_META[role].label}</Badge>;
  return <Badge>{tr("team3.member")}</Badge>;
}

/** All plans can enforce an already available sign-in provider. Custom SAML/OIDC and SCIM are separate. */
function SsoEnforcement({ required }: { required: boolean }) {
  useLang();
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (next: boolean) => api.put("/org/sso", { required: next }),
    onSuccess: (_r, next) => { qc.invalidateQueries({ queryKey: qk.me }); toast.success(next ? "Members now sign in with SSO" : "SSO is optional again"); },
    onError: (e) => showError(e),
  });
  return (
    <Card className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h2 className="text-sm font-medium">{tr("team3.sso_title")}</h2>
        <p className="mt-0.5 text-xs text-muted">Require members to use an available sign-in provider, such as Google. The owner can still sign in with a password. Custom SAML, OIDC and SCIM are separate Enterprise features.</p>
      </div>
      <Button size="sm" variant={required ? "secondary" : "primary"} loading={toggle.isPending} onClick={() => toggle.mutate(!required)}>{required ? tr("team3.sso_turn_off") : tr("team3.sso_require")}</Button>
    </Card>
  );
}

export function TeamSettings() {
  useLang();
  const team = useTeam();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  // PRIV1b (P24, P66): access is granted on team mailboxes only; someone's personal mailbox is never offered here.
  const mailboxes = useMailboxes();
  const grantable = teamPickable(mailboxes.data);
  const [inviting, setInviting] = useState(false);
  const [created, setCreated] = useState<(InviteCreated & { email: string }) | null>(null);
  const myRole = (me.data?.organization?.role ?? "member") as Role;
  const peopleOn = !!useConfig().data?.peopleR126; // R126
  const canManage = isWorkspaceAdminRole(myRole);
  const effectivePlan = me.data?.organization?.effectivePlan ?? me.data?.organization?.plan ?? "starter";
  const canSeeLicences = (hasWorkspacePermission(myRole, "billing.read") || hasWorkspacePermission(myRole, "licences.manage")) && planHasFeature(effectivePlan, "per_seat_licences");
  const canSeeGuests = hasWorkspacePermission(myRole, "guests.manage_workspace");
  const canManageSso = hasWorkspacePermission(myRole, "security.sso.manage");
  // R41 (MB-220 follow up): the demo can't send invites (the server answers demo_invites_off); say so before anyone tries.
  const isDemo = !!me.data?.organization?.isDemo;

  const tabs: { id: "members" | "structure" | "licences" | "guests"; label: string; shown: boolean }[] = [
    { id: "members", label: "Members", shown: true },
    { id: "structure", label: "Structure", shown: true },
    { id: "licences", label: "Licences", shown: canSeeLicences },
    { id: "guests", label: "Guests", shown: canSeeGuests },
  ];
  const requestedTab = params.get("tab");
  const activeTab = tabs.find((t) => t.shown && t.id === requestedTab)?.id ?? "members";

  if (team.isPending) return <Card className="p-6"><Skeleton className="h-5 w-40" /><Skeleton className="mt-4 h-12" /><Skeleton className="mt-2 h-12" /></Card>;
  if (team.error) return <Card className="p-6"><LoadFailure block error={team.error} onRetry={() => void team.refetch()} /></Card>;
  const { invites, seats } = team.data;
  const members = team.data.members.filter((m) => m.kind !== "agent");
  const agentMembers = team.data.members.filter((m) => m.kind === "agent");
  const used = seats.members + seats.pendingInvites;
  const head = teamHeadline({ members: seats.members, pendingInvites: seats.pendingInvites, limit: seats.limit });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Team sections" className="flex w-full overflow-x-auto rounded-lg bg-fill p-0.5 sm:w-fit" data-testid="team-tabs">
          {tabs.filter((t) => t.shown).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              onClick={() => setParams(t.id === "members" ? {} : { tab: t.id })}
              data-testid={`team-tab-${t.id}`}
              className={cn(
                "min-h-9 shrink-0 rounded-md px-3 py-1.5 text-[13px] max-sm:min-h-11",
                activeTab === t.id ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
        {(hasWorkspacePermission(myRole, "admin.console.read") || canManageSso) && (
          <div className="flex flex-wrap items-center gap-2">
            {hasWorkspacePermission(myRole, "admin.console.read") && (
              <Link to="/app/settings/admin" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover">
                <IconShield className="h-3.5 w-3.5" aria-hidden />Admin Console
              </Link>
            )}
            {canManageSso && (
              <Link to="/app/settings/sso" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover">
                <IconLock className="h-3.5 w-3.5" aria-hidden />SSO and SCIM
              </Link>
            )}
          </div>
        )}
      </div>

      {activeTab === "structure" ? (
        <TeamStructurePanel members={members} myRole={myRole} myId={me.data?.user.id ?? ""} />
      ) : activeTab === "licences" ? (
        <TeamLicencesPanel members={members} myRole={myRole} />
      ) : activeTab === "guests" ? (
        <TeamGuestsPanel myRole={myRole} />
      ) : (
        <>
          {/* R39 premium pass 5: three headline numbers before the lists. */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 max-sm:[&>*:last-child:nth-child(odd)]:col-span-2" data-testid="team-headline">
            <HeadlineTile icon={<IconTeam />} value={head.people} label={head.people === 1 ? tr("team3.person") : tr("team3.people")} />
            <HeadlineTile icon={<IconClock />} value={head.pending} label={tr("team3.invites_pending")} tone={head.pending ? "warn" : "neutral"} />
            <HeadlineTile icon={<IconUserCheck />} value={head.seatsLeft} label={tr("team3.seats_left")} tone={head.seatsLeft ? "ok" : "warn"} />
          </div>
          {peopleOn && canManage && (
            <Card className="flex flex-wrap items-center gap-3 p-5" data-testid="team-onboarding">{/* R126 */}
              <div className="min-w-0 flex-1"><h2 className="text-[15px] font-semibold">{tr("team3.onboarding_title")}</h2><p className="mt-1 text-sm text-muted">{tr("team3.onboarding_desc")}</p></div>
              <Link to="/app/settings/team/onboarding" className="inline-flex h-9 items-center rounded-lg border border-line-strong px-3.5 text-sm hover:bg-hover max-sm:min-h-11">{tr("team3.open_checklists")}</Link>
            </Card>
          )}
          <Card>
            <div className="flex flex-col gap-4 border-b border-line p-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-[15px] font-semibold">{tr("team3.members")}</h2>
                <p className="mt-1 text-sm text-muted">{tr("team3.members_desc")}</p>
                {/* R82F (MB-277): at the seat limit, say so in words anyone can see (a hover title never shows on a phone). */}
                {!isDemo && canManage && used >= seats.limit && (
                  <p id="seats-full" role="status" className="mt-2 inline-flex flex-wrap items-start gap-x-1.5 gap-y-1 rounded-lg bg-warn-soft px-2.5 py-1.5 text-[12.5px] text-fg" data-testid="seats-full">
                    <IconLock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
                    <span>All {seats.limit} seats are in use{seats.pendingInvites ? `, ${seats.pendingInvites} by pending ${seats.pendingInvites === 1 ? "invite" : "invites"}` : ""}. To invite someone, {seats.pendingInvites ? "cancel an invite or remove someone" : "remove someone"}, or <Link to="/app/settings/billing" className="font-medium text-brand-hover underline-offset-2 hover:underline">see plans with more seats</Link>.</span>
                  </p>
                )}
                {isDemo && canManage && <p id="demo-invites-off" className="mt-2 inline-flex items-start gap-1.5 rounded-lg bg-fill px-2.5 py-1.5 text-[12.5px] text-muted" data-testid="demo-invites-off"><IconLock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{DEMO_INVITES_OFF_COPY}</p>}
              </div>
              <div className="flex items-center gap-4">
                <div className="w-36">
                  <div className="mb-1.5 flex justify-between text-xs text-muted"><span>{tr("team3.seats")}</span><span className="tabular-nums">{used} / {seats.limit}</span></div>
                  <Meter value={used} max={seats.limit} />
                  <div className="mt-1.5 text-xs text-subtle tabular-nums" data-testid="agent-seats">{agentMembers.length} agent{agentMembers.length === 1 ? "" : "s"}, no seat needed</div>
                </div>
                {canManage && <Button onClick={() => setInviting(true)} disabled={isDemo || used >= seats.limit} aria-describedby={isDemo ? "demo-invites-off" : used >= seats.limit ? "seats-full" : undefined} title={isDemo ? DEMO_INVITES_OFF_COPY : used >= seats.limit ? "All seats are in use" : undefined} data-testid="team-invite-button"><IconAssign className="h-4 w-4" />{tr("team3.invite")}</Button>}
              </div>
            </div>
            <ul className="divide-y divide-line" aria-label={tr("team3.members")}>
              {members.map((m) => <MemberRow key={m.userId} m={m} myRole={myRole} myId={me.data?.user.id ?? ""} mailboxes={grantable} />)}
            </ul>
          </Card>

          <AgentsCard agents={agentMembers} limit={team.data.agentMembers?.limit ?? 10} canManage={canManage} myId={me.data?.user.id ?? ""} />

          {canManage && (
            <Card>
              <div className="border-b border-line p-5">
                <h2 className="text-[15px] font-semibold">{tr("team3.pending_invitations")}</h2>
                <p className="mt-1 text-sm text-muted">{tr("team3.pending_invitations_desc")}</p>
              </div>
              {invites.length === 0 ? (
                <EmptyState className="py-10" icon={<IconMail />} art={<NoContactsArt />} title={tr("team3.no_pending_title")} body={tr("team3.no_pending_body")} />
              ) : (
                <ul className="divide-y divide-line">
                  {invites.map((i) => <InviteRow key={i.id} inv={i} onReissued={(r) => setCreated({ ...r, email: i.email })} />)}
                </ul>
              )}
            </Card>
          )}

          {canManageSso && <SsoEnforcement required={!!me.data?.organization?.requireSso} />}
        </>
      )}

      <InviteDialog open={inviting} demo={isDemo} onClose={() => setInviting(false)} myRole={myRole} mailboxes={grantable}
        onCreated={(r) => { setInviting(false); setCreated(r); }} />
      <Dialog open={!!created} onClose={() => setCreated(null)} title={tr("team3.invitation_ready")}
        description={created?.emailed ? `We emailed ${created.email}. You can also share the link yourself.` : `We couldn't email this invite. Copy the link instead and send it to ${created?.email} yourself.`}
        footer={<Button onClick={() => setCreated(null)}>{tr("team3.done")}</Button>}>
        {created && (
          <div className="flex items-center gap-2 rounded-lg border border-line bg-surface p-2 pl-3">
            <IconLink className="h-4 w-4 shrink-0 text-subtle" />
            <code className="min-w-0 flex-1 truncate font-mono text-xs" data-testid="invite-link">{created.link}</code>
            <CopyButton value={created.link} label={tr("team3.copy_link")} />
          </div>
        )}
        {created && !created.emailed && created.emailDetail && <p className="mt-2 text-xs text-muted" data-testid="invite-not-emailed">{created.emailDetail}</p>}
        <p className="mt-3 text-xs text-subtle">For your security this link is shown once. Resend the invitation to get a fresh one.</p>
      </Dialog>
    </div>
  );
}

function accessSummary(m: TeamMember, mailboxes: Mailbox[]) {
  if (m.mailboxIds === null) return "All mailboxes";
  if (m.mailboxIds.length === 0) return "No mailboxes yet";
  const names = m.mailboxIds.map((id) => mailboxes.find((b) => b.id === id)?.address).filter(Boolean);
  return names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

function MemberRow({ m, myRole, myId, mailboxes }: { m: TeamMember; myRole: Role; myId: string; mailboxes: Mailbox[] }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [editingRole, setEditingRole] = useState(false);
  const [editingLicence, setEditingLicence] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [profiling, setProfiling] = useState(false);
  const self = m.userId === myId;
  const canProfile = self || myRole === "owner" || (myRole === "admin" && !isPrivilegedRole(m.role));
  const canEdit = !self && m.role !== "owner" && (myRole === "owner" || (myRole === "admin" && !isPrivilegedRole(m.role)));
  const canChangeLicence = hasWorkspacePermission(myRole, "licences.manage");
  const setRole = useMutation({
    mutationFn: (role: InvitableRole) => api.patch(`/team/members/${m.userId}`, { role }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.team }); toast.success(`${m.name} updated`); },
    onError: (e) => showError(e),
  });
  return (
    <li className="flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-hover/40 max-sm:px-4">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <Avatar label={initials(m.name)} />
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-medium"><span className="truncate">{m.name}</span>{self && <span className="text-xs font-normal text-subtle">(you)</span>}
            {m.licenceTier && m.licenceTier !== "standard" && <Badge>{LICENCE_TIER_META[m.licenceTier].label}</Badge>}
            {m.agentInbox && <span title="This member's address is an AI agent's inbox, so an AI joined as a person. Remove them, then add the agent in Agents." data-testid="member-agent-inbox"><Badge tone="warn"><IconAgent className="h-3 w-3" />AI</Badge></span>}</div>
          <div className="truncate text-xs text-muted">{m.title ? <><span className="text-fg/80">{m.title}</span> · </> : null}{m.email}</div>
          {m.bio && <div className="mt-0.5 line-clamp-2 text-xs text-subtle">{m.bio}</div>}
          <div className="mt-0.5 text-[11px] text-subtle lg:hidden" data-testid="member-last-active">{m.lastActiveAt ? `Active ${timeAgo(m.lastActiveAt)}` : "Not signed in yet"}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 sm:gap-4">
        <div className="hidden w-48 truncate text-xs text-muted md:block" title={accessSummary(m, mailboxes)}>{accessSummary(m, mailboxes)}</div>
        <div className="hidden w-24 text-xs text-subtle lg:block">{m.lastActiveAt ? `Active ${timeAgo(m.lastActiveAt)}` : "Not signed in"}</div>
        <div className="sm:w-28"><RoleBadge role={m.role} /></div>
        <div className="w-8 max-sm:w-11">
          {(canEdit || canProfile || canChangeLicence) && (
            <Menu label={`Actions for ${m.name}`} trigger={<button type="button" className="grid place-items-center rounded-md p-1.5 text-subtle transition-colors hover:bg-hover hover:text-fg max-sm:h-11 max-sm:w-11" aria-label={`Actions for ${m.name}`}><IconMore className="h-4 w-4" /></button>}>
              {canProfile && <MenuItem icon={<IconEdit />} onSelect={() => setProfiling(true)}>Edit title and bio</MenuItem>}
              {canEdit && !isWorkspaceAdminRole(m.role) && <MenuItem icon={<IconMail />} onSelect={() => setEditing(true)}>Mailbox access</MenuItem>}
              {canEdit && <MenuItem icon={<IconShield />} onSelect={() => setEditingRole(true)}>Change role</MenuItem>}
              {canChangeLicence && <MenuItem icon={<IconCrown />} onSelect={() => setEditingLicence(true)}>Licence tier</MenuItem>}
              {canEdit && myRole === "owner" && m.role === "member" && <MenuItem icon={<IconShield />} onSelect={() => setRole.mutate("admin")}>Make admin</MenuItem>}
              {canEdit && myRole === "owner" && m.role === "admin" && <MenuItem icon={<IconUserMinus />} onSelect={() => setRole.mutate("member")}>Make member</MenuItem>}
              {myRole === "owner" && !self && <MenuItem icon={<IconCrown />} onSelect={() => setTransferring(true)}>Transfer ownership</MenuItem>}
              {(canEdit || (self && m.role !== "owner")) && <MenuItem icon={<IconTrash />} danger onSelect={() => setRemoving(true)}>{self ? "Leave workspace" : "Remove"}</MenuItem>}
            </Menu>
          )}
        </div>
      </div>
      <AccessDialog open={editing} onClose={() => setEditing(false)} member={m} mailboxes={mailboxes} />
      {editingRole && <RoleDialog onClose={() => setEditingRole(false)} member={m} myRole={myRole} />}
      {editingLicence && <LicenceDialog onClose={() => setEditingLicence(false)} member={m} />}
      <RemoveDialog open={removing} onClose={() => setRemoving(false)} member={m} self={self} />
      <TransferDialog open={transferring} onClose={() => setTransferring(false)} member={m} />
      {profiling && <ProfileDialog onClose={() => setProfiling(false)} member={m} />}
    </li>
  );
}

function RoleDialog({ onClose, member, myRole }: { onClose: () => void; member: TeamMember; myRole: Role }) {
  const qc = useQueryClient();
  const choices = INVITABLE_ROLES.filter((r) => myRole === "owner" || !isPrivilegedRole(r));
  const [role, setRole] = useState<InvitableRole>((choices.includes(member.role as InvitableRole) ? member.role : "member") as InvitableRole);
  const save = useMutation({
    mutationFn: () => api.patch(`/team/members/${member.userId}`, { role }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.team }); toast.success(`${member.name} updated`); onClose(); },
    onError: (e) => showError(e),
  });
  return (
    <Dialog open onClose={onClose} title={`Change role for ${member.name}`} description={roleCopy(role)}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Save role</Button></>}>
      <div className="space-y-2">
        {choices.map((r) => (
          <label key={r} className={cn("flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors", role === r ? "border-brand bg-brand-soft" : "border-line hover:bg-hover")}>
            <input type="radio" name="member-role" value={r} checked={role === r} onChange={() => setRole(r)} className="mt-0.5 h-4 w-4 accent-[var(--color-brand)]" />
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{roleLabel(r)}</span>
              <span className="mt-0.5 block text-xs text-muted">{roleCopy(r)}</span>
            </span>
          </label>
        ))}
      </div>
    </Dialog>
  );
}

function LicenceDialog({ onClose, member }: { onClose: () => void; member: TeamMember }) {
  const qc = useQueryClient();
  const [tier, setTier] = useState<LicenceTier>(member.licenceTier ?? "standard");
  const save = useMutation({
    mutationFn: () => api.patch(`/team/members/${member.userId}`, { licenceTier: tier }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.team });
      qc.invalidateQueries({ queryKey: [...qk.team, "licences"] });
      toast.success(`${member.name} updated`);
      onClose();
    },
    onError: (e) => showError(e),
  });
  return (
    <Dialog open onClose={onClose} title={`Licence tier for ${member.name}`} description="Assign a seat licence tier to this member."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Save licence</Button></>}>
      <Select aria-label="Licence tier" value={tier} onChange={(e) => setTier(e.target.value as LicenceTier)}>
        {LICENCE_TIERS.map((t) => <option key={t} value={t}>{LICENCE_TIER_META[t].label} - {LICENCE_TIER_META[t].description}</option>)}
      </Select>
    </Dialog>
  );
}

function MailboxPicker({ mailboxes, value, onChange }: { mailboxes: Mailbox[]; value: string[]; onChange: (v: string[]) => void }) {
  if (!mailboxes.length) return <p className="rounded-lg border border-dashed border-line p-3 text-sm text-muted">No mailboxes yet. You can grant access after you create some.</p>;
  return (
    <fieldset className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-line p-1.5">
      <legend className="sr-only">Mailboxes</legend>
      {mailboxes.map((b) => {
        const on = value.includes(b.id);
        return (
          <label key={b.id} htmlFor={`team-mb-${b.id}`} className={cn("flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-hover", on && "bg-fill/60")}>
            <input id={`team-mb-${b.id}`} name="mailboxes" value={b.id} aria-label={b.address} type="checkbox" className="h-4 w-4 accent-[var(--color-brand)]" checked={on} onChange={() => onChange(on ? value.filter((v) => v !== b.id) : [...value, b.id])} />
            <span className="truncate">{b.address}</span>
            <span className="ml-auto truncate text-xs text-subtle">{b.displayName}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

/** R41: shown on the disabled Invite button and inside the invite dialog in a demo workspace. */
export const DEMO_INVITES_OFF_COPY = "Invites are off in the demo. Create your own workspace to invite your team.";

/** R41: the invite dialog's body in a demo workspace: the reason and the way out, instead of a form that would fail. */
function DemoInvitesOff({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 py-2 text-center" data-testid="invite-demo-off">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-brand-soft text-brand-hover" aria-hidden><IconLock className="h-5 w-5" /></span>
      <p className="max-w-xs text-[15px] font-medium leading-snug">{DEMO_INVITES_OFF_COPY}</p>
      <p className="max-w-xs text-sm text-muted">Everything else in the demo works, so look around first. Your own workspace keeps your team, mail and tasks.</p>
      <div className="mt-1 flex gap-2">
        <Button variant="secondary" onClick={onClose}>Keep exploring</Button>
        <a href="/signup" className="inline-flex h-10 items-center rounded-lg bg-brand px-4 text-sm font-medium text-white transition-colors duration-150 hover:bg-brand-press max-sm:h-11">Create your workspace</a>
      </div>
    </div>
  );
}

function InviteDialog({ open, onClose, myRole, mailboxes, onCreated, demo }: { open: boolean; onClose: () => void; demo?: boolean; myRole: Role; mailboxes: Mailbox[]; onCreated: (r: InviteCreated & { email: string }) => void }) {
  const qc = useQueryClient();
  const domains = useDomains().data ?? [];
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InvitableRole>("member");
  const [ids, setIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [bio, setBio] = useState("");
  const [createPersonal, setCreatePersonal] = useState(false);
  const [domainId, setDomainId] = useState("");
  const [localPart, setLocalPart] = useState("");
  const [mailboxName, setMailboxName] = useState("");
  const effectiveDomainId = domainId || domains[0]?.id || "";
  const assignableRoles = INVITABLE_ROLES.filter((r) => myRole === "owner" || !isPrivilegedRole(r));
  const invite = useMutation({
    mutationFn: () => api.create<InviteCreated>("/team/invites", {
      email,
      role,
      mailboxIds: !isWorkspaceAdminRole(role) ? ids : [],
      ...(title.trim() ? { title } : {}),
      ...(bio.trim() ? { bio } : {}),
      ...(createPersonal && effectiveDomainId && localPart.trim()
        ? { newMailbox: { domainId: effectiveDomainId, localPart: localPart.trim(), ...(mailboxName.trim() ? { displayName: mailboxName.trim() } : {}) } }
        : {}),
    }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: qk.team });
      onCreated({ ...r, email: email.toLowerCase() });
      setEmail(""); setIds([]); setRole("member"); setTitle(""); setBio("");
      setCreatePersonal(false); setLocalPart(""); setMailboxName("");
    },
  });
  const err = invite.error instanceof ApiError ? invite.error : null;
  const formError = invite.error && !err?.fields?.email ? errorMessage(invite.error, "Could not create invitation. Try again.") : null;
  if (demo || err?.code === "demo_invites_off") return <Dialog open={open} onClose={onClose} title="Invite a teammate"><DemoInvitesOff onClose={onClose} /></Dialog>;
  return (
    <Dialog open={open} onClose={onClose} title="Invite a teammate" description="They'll get a link to join this workspace."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={invite.isPending} disabled={!email || (createPersonal && (!effectiveDomainId || !localPart.trim()))} onClick={() => invite.mutate()}>Create invitation</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!invite.isPending && email && (!createPersonal || (effectiveDomainId && localPart.trim()))) invite.mutate(); }}>
        {formError && <p role="alert" className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-sm text-bad">{formError}</p>}
        <Field label="Email" error={err?.fields?.email}>{(p) => <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@company.com" autoFocus />}</Field>
        {/* R39 premium pass 5: the role as two tappable cards, each with one line on what it can do. */}
        <fieldset className="space-y-1.5" data-testid="invite-role">
          <legend className="mb-1.5 text-[13px] font-medium text-fg/90">Role</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {assignableRoles.map((r) => (
              <label key={r} className={cn("flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[12px] border p-3 transition-colors duration-150 motion-reduce:transition-none focus-within:ring-2 focus-within:ring-brand",
                role === r ? "border-brand bg-brand-soft" : "border-line hover:bg-hover")}>
                <input type="radio" name="invite-role" value={r} checked={role === r} onChange={() => setRole(r)} className="mt-0.5 h-4 w-4 accent-[var(--color-brand)]" />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm font-semibold">{r === "admin" ? <IconShield className="h-3.5 w-3.5" aria-hidden /> : <IconMail className="h-3.5 w-3.5" aria-hidden />}{roleLabel(r)}</span>
                  <span className="mt-0.5 block text-xs leading-snug text-muted">{roleCopy(r)}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {domains.length > 0 && (
          <div className="space-y-2 rounded-[12px] border border-line bg-elevated/40 p-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={createPersonal} onChange={(e) => setCreatePersonal(e.target.checked)} className="h-4 w-4 rounded accent-[var(--color-brand)]" />
              Create a personal mailbox on your domain when they join
            </label>
            {createPersonal && (
              <div className="space-y-2 pt-1">
                <Field label="Address" error={err?.fields?.["newMailbox.localPart"]}>
                  {(p) => (
                    <div className="flex items-stretch overflow-hidden rounded-lg border border-line focus-within:border-brand/70">
                      <input {...p} value={localPart} onChange={(e) => setLocalPart(e.target.value)} placeholder="pat.lee" autoComplete="off" spellCheck={false}
                        className="h-10 min-w-0 flex-1 bg-surface px-3 text-sm outline-none placeholder:text-subtle" />
                      <span className="grid place-items-center border-l border-line bg-elevated px-2 text-sm text-subtle">@</span>
                      <Select bare aria-label="Domain" value={effectiveDomainId} onChange={(e) => setDomainId(e.target.value)} className="h-10 max-w-[55%] border-l border-line bg-elevated px-2 text-sm outline-none"
                        phoneClassName="flex h-11 min-w-0 max-w-[55%] items-center truncate border-l border-line bg-elevated px-3 text-left text-base text-fg">
                        {domains.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </Select>
                    </div>
                  )}
                </Field>
                <Field label="Mailbox display name" hint="Optional. Defaults to their name when they accept.">
                  {(p) => <Input {...p} value={mailboxName} maxLength={100} onChange={(e) => setMailboxName(e.target.value)} placeholder="Pat Lee" />}
                </Field>
              </div>
            )}
          </div>
        )}
        <Field label="Title" hint="Optional. Shown in People once they join.">{(p) => <Input {...p} value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="Head of Product" />}</Field>
        <Field label="Bio" hint="Optional. They can change both later.">{(p) => <Textarea {...p} rows={2} value={bio} maxLength={500} onChange={(e) => setBio(e.target.value)} />}</Field>
        {!isWorkspaceAdminRole(role) && (
          <div className="space-y-1.5">
            <div className="text-[13px] font-medium text-fg/90">Mailbox access</div>
            <MailboxPicker mailboxes={mailboxes} value={ids} onChange={setIds} />
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function AccessDialog({ open, onClose, member, mailboxes }: { open: boolean; onClose: () => void; member: TeamMember; mailboxes: Mailbox[] }) {
  const qc = useQueryClient();
  const [ids, setIds] = useState<string[]>(member.mailboxIds ?? []);
  const save = useMutation({
    // PRIV1b (P24): an old grant on a mailbox not offered here (now personal) is left out, so Save is not refused for it (what the
    // picker shows is what is saved).
    mutationFn: () => api.patch(`/team/members/${member.userId}`, { mailboxIds: ids.filter((id) => mailboxes.some((b) => b.id === id)) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.team }); toast.success("Access updated"); onClose(); },
    onError: (e) => showError(e),
  });
  return (
    <Dialog open={open} onClose={onClose} title={`Mailbox access for ${member.name}`} description="They can read, search and send from these mailboxes only."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!mailboxes.length} onClick={() => save.mutate()}>Save access</Button></>}>
      <MailboxPicker mailboxes={mailboxes} value={ids} onChange={setIds} />
    </Dialog>
  );
}

function RemoveDialog({ open, onClose, member, self }: { open: boolean; onClose: () => void; member: TeamMember; self: boolean }) {
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.del(`/team/members/${member.userId}`),
    onSuccess: () => {
      if (self) { qc.clear(); window.location.assign("/app"); return; }
      qc.invalidateQueries({ queryKey: qk.team }); toast.success(`${member.name} removed`); onClose();
    },
    onError: (e) => showError(e),
  });
  return (
    <Dialog open={open} onClose={onClose} title={self ? "Leave this workspace?" : `Remove ${member.name}?`}
      description={self ? "You'll lose access to its mailboxes until someone invites you again." : "They're signed out of this workspace right away. Their mail stays in the mailboxes."}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>{self ? "Leave" : "Remove"}</Button></>} />
  );
}

function TransferDialog({ open, onClose, member }: { open: boolean; onClose: () => void; member: TeamMember }) {
  const qc = useQueryClient();
  const hasPassword = useMe().data?.hasPassword !== false;
  const [password, setPassword] = useState("");
  const transfer = useMutation({
    mutationFn: () => api.post("/team/transfer", { userId: member.userId, password: hasPassword ? password : "" }),
    onSuccess: () => { qc.invalidateQueries(); toast.success(`${member.name} now owns this workspace`); onClose(); },
  });
  return (
    <Dialog open={open} onClose={onClose} title={`Make ${member.name} the owner?`} description="You'll become an admin. Only the new owner can change billing or transfer ownership again."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={transfer.isPending} disabled={hasPassword && !password} onClick={() => transfer.mutate()}>Transfer ownership</Button></>}>
      {hasPassword ? (
        <Field label="Confirm with your password" error={transfer.error?.message}>{(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
      ) : (
        <div className="space-y-2 text-sm">
          <p className="text-muted">You signed in with your identity provider, so no password is needed.</p>
          {transfer.error && <p role="alert" className="text-bad">{transfer.error.message}</p>}
        </div>
      )}
    </Dialog>
  );
}

function InviteRow({ inv, onReissued }: { inv: PendingInvite; onReissued: (r: InviteCreated) => void }) {
  const qc = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.del(`/team/invites/${inv.id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.team }); toast.success("Invitation revoked"); },
    onError: (e) => showError(e),
  });
  const resend = useMutation({
    mutationFn: () => api.post<InviteCreated>(`/team/invites/${inv.id}/resend`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: qk.team }); onReissued(r); },
    onError: (e) => showError(e),
  });
  // AIS1: an invite an API key or a connected app made sends nothing until a person here confirms it.
  const confirm = useMutation({
    mutationFn: () => api.post<InviteCreated>(`/team/invites/${inv.id}/confirm`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: qk.team }); onReissued(r); },
    onError: (e) => showError(e),
  });
  const held = !!inv.awaitingApproval;
  return (
    <li className="flex flex-col gap-3 px-5 py-3.5 transition-colors hover:bg-hover/40 sm:flex-row sm:items-center max-sm:px-4">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-dashed border-line-strong text-subtle"><IconMail className="h-3.5 w-3.5" /></div>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{inv.email}{inv.title && <span className="font-normal text-muted"> · {inv.title}</span>}</div>
          <div className="text-xs text-muted">{held ? "Made by an API key or app. Not sent until you confirm it." : inv.expired ? "Expired" : `Expires ${timeAgo(inv.expiresAt)}`}{inv.invitedByName ? ` · invited by ${inv.invitedByName}` : ""}{inv.newMailbox ? ` · mailbox ${inv.newMailbox.address}` : ""}</div>
        </div>
      </div>
      <div className="flex items-center gap-2 pl-11 sm:pl-0">
        {held && <Badge tone="warn">Needs you</Badge>}
        <RoleBadge role={inv.role} />
        {held
          ? <Button size="sm" loading={confirm.isPending} onClick={() => confirm.mutate()} aria-label={`Confirm and send the invitation for ${inv.email}`} data-testid="invite-confirm"><IconUserCheck className="h-3.5 w-3.5" />Confirm and send</Button>
          : <Button size="sm" variant="secondary" loading={resend.isPending} onClick={() => resend.mutate()}><IconRefresh className="h-3.5 w-3.5" />{inv.expired ? "Renew" : "New link"}</Button>}
        <ConfirmButton armedLabel="Revoke?" loading={revoke.isPending} onConfirm={() => revoke.mutate()} aria-label={`Revoke invitation for ${inv.email}`}><IconTrash className="h-3.5 w-3.5" /></ConfirmButton>
      </div>
    </li>
  );
}

/** Title and bio for anyone; an agent member's name too. */
function ProfileDialog({ onClose, member }: { onClose: () => void; member: TeamMember }) {
  const qc = useQueryClient();
  const agent = member.kind === "agent";
  const [name, setName] = useState(member.name);
  const [title, setTitle] = useState(member.title ?? "");
  const [bio, setBio] = useState(member.bio ?? "");
  const save = useMutation({
    mutationFn: () => api.patch(`/team/people/${member.userId}`, { title, bio, ...(agent ? { name } : {}) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.team }); toast.success("Profile saved"); onClose(); },
    onError: (e) => showError(e),
  });
  return (
    <Dialog open onClose={onClose} title={`Profile for ${member.name}`} description="Shown in People and on the member card."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={agent && !name.trim()} onClick={() => save.mutate()}>Save</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {agent && <Field label="Name">{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>}
        <Field label="Title" hint="For example Head of Product.">{(p) => <Input {...p} value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />}</Field>
        <Field label="Bio">{(p) => <Textarea {...p} rows={3} value={bio} maxLength={500} onChange={(e) => setBio(e.target.value)} />}</Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

type AgentCreated = { member: { userId: string; name: string }; secret: string };
type AgentExtra = { userId: string; avatar: { color: string; initials: string }; disabled: boolean; inbox: { agentId: string; address: string } | null; keys: number };

/** AI agent members: no seat, no mailbox, their own API keys. */
function AgentsCard({ agents, limit, canManage, myId }: { agents: TeamMember[]; limit: number; canManage: boolean; myId: string }) {
  useLang();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null);
  // R26 (DF-3): avatar colour, paused state and linked inbox per agent member.
  const extras = useQuery({ queryKey: [...qk.team, "agents"], queryFn: async () => (await api.get<{ agents: AgentExtra[] }>("/team/agents")).agents, enabled: agents.length > 0 });
  const extraOf = (id: string) => extras.data?.find((x) => x.userId === id);
  if (!canManage && !agents.length) return null;
  return (
    <Card>
      <div className="flex flex-col gap-4 border-b border-line p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[15px] font-semibold">{tr("team3.ai_agents")}</h2>
          <p className="mt-1 text-sm text-muted">{tr("team3.ai_agents_desc")}</p>
        </div>
        {canManage && (
          <div className="flex items-center gap-4">
            <div className="w-36">
              <div className="mb-1.5 flex justify-between text-xs text-muted"><span>{tr("team3.agents_label")}</span><span className="tabular-nums">{agents.length} / {limit}</span></div>
              <Meter value={agents.length} max={limit} />
            </div>
            <Button onClick={() => setAdding(true)} disabled={agents.length >= limit} title={agents.length >= limit ? "Your plan's agent limit is reached" : undefined}><IconPlus className="h-4 w-4" />{tr("team3.add_agent")}</Button>
          </div>
        )}
      </div>
      {agents.length === 0 ? (
        <EmptyState className="py-10" icon={<IconAgent />} title={tr("team3.no_agents_title")} body={tr("team3.no_agents_body")} />
      ) : (
        <ul className="divide-y divide-line" aria-label={tr("team3.ai_agents")}>
          {agents.map((a) => <AgentRow key={a.userId} a={a} extra={extraOf(a.userId)} canManage={canManage} self={a.userId === myId} onKey={(s) => setSecret({ name: a.name, secret: s })} />)}
        </ul>
      )}
      {adding && <AddAgentDialog onClose={() => setAdding(false)} onCreated={(r) => { setAdding(false); setSecret({ name: r.member.name, secret: r.secret }); }} />}
      <Dialog open={!!secret} onClose={() => setSecret(null)} title={`API key for ${secret?.name ?? ""}`} description="Copy it now. For your security it is shown once."
        footer={<Button onClick={() => setSecret(null)}>{tr("team3.done")}</Button>}>
        {secret && (
          <div className="flex items-center gap-2 rounded-lg border border-line bg-surface p-2 pl-3">
            <IconKey className="h-4 w-4 shrink-0 text-subtle" />
            <code className="min-w-0 flex-1 truncate font-mono text-xs" data-testid="agent-key">{secret.secret}</code>
            <CopyButton value={secret.secret} label={tr("team3.copy_key")} />
          </div>
        )}
        <p className="mt-3 text-xs text-subtle">Send it as Authorization: Bearer on the REST API or the MCP server. It acts as this agent with the member role.</p>
      </Dialog>
    </Card>
  );
}

function AgentRow({ a, extra, canManage, self, onKey }: { a: TeamMember; extra?: AgentExtra; canManage: boolean; self: boolean; onKey: (secret: string) => void }) {
  useLang();
  const qc = useQueryClient();
  const paused = !!extra?.disabled;
  const pause = useMutation({
    mutationFn: () => api.patch(`/team/agents/${a.userId}`, { disabled: !paused }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.team }); toast.success(paused ? `${a.name} resumed` : `${a.name} paused. Its keys stop working until you resume it.`); },
    onError: (e) => showError(e),
  });
  const [profiling, setProfiling] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [triggers, setTriggers] = useState(false);
  const newKey = useMutation({
    mutationFn: () => api.post<{ secret: string }>(`/team/agents/${a.userId}/keys`, {}),
    onSuccess: (r) => onKey(r.secret),
    onError: (e) => showError(e),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/team/members/${a.userId}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.team }); toast.success(`${a.name} removed`); setRemoving(false); },
    onError: (e) => showError(e),
  });
  return (
    <li className="flex items-start gap-3 px-5 py-3.5" data-testid="agent-member">
      {extra
        ? <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-white", paused && "opacity-50")} style={{ background: extra.avatar.color }} aria-hidden>{extra.avatar.initials}</span>
        : <Avatar label={initials(a.name)} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="truncate">{a.name}</span>
          <Badge tone="brand"><IconAgent className="h-3 w-3" />{tr("team3.agent_badge")}</Badge>
          {paused && <span data-testid="agent-paused"><Badge>{tr("team3.agent_paused")}</Badge></span>}
          {extra?.inbox && <span className="inline-flex items-center gap-1 text-xs font-normal text-muted"><IconMail className="h-3 w-3" aria-hidden />{extra.inbox.address}</span>}
        </div>
        {a.title && <div className="truncate text-xs text-fg/80">{a.title}</div>}
        {a.bio && <div className="mt-0.5 line-clamp-2 text-xs text-muted">{a.bio}</div>}
        <div className="mt-0.5 text-xs text-subtle">{a.lastActiveAt ? `Active ${timeAgo(a.lastActiveAt)}` : `Added ${timeAgo(a.joinedAt)}`}</div>
      </div>
      {(canManage || self) && (
        <Menu label={`Actions for ${a.name}`} trigger={<button type="button" className="rounded-md p-1.5 text-subtle hover:bg-hover hover:text-fg" aria-label={`Actions for ${a.name}`}><IconMore className="h-4 w-4" /></button>}>
          <MenuItem icon={<IconEdit />} onSelect={() => setProfiling(true)}>{tr("team3.edit_profile")}</MenuItem>
          {canManage && <MenuItem icon={<IconKey />} onSelect={() => newKey.mutate()}>{tr("team3.new_api_key")}</MenuItem>}
          {canManage && <MenuItem icon={<IconZap />} onSelect={() => setTriggers(true)}>{tr("team3.triggers")}</MenuItem>}
          {canManage && <MenuItem icon={paused ? <IconPlay /> : <IconPause />} onSelect={() => pause.mutate()}>{paused ? tr("team3.resume") : tr("team3.pause")}</MenuItem>}
          {canManage && <MenuItem icon={<IconTrash />} danger onSelect={() => setRemoving(true)}>{tr("team3.remove")}</MenuItem>}
        </Menu>
      )}
      {profiling && <ProfileDialog onClose={() => setProfiling(false)} member={a} />}
      {triggers && <AgentTriggersDialog agentUserId={a.userId} agentName={a.name} onClose={() => setTriggers(false)} />}
      <Dialog open={removing} onClose={() => setRemoving(false)} title={`Remove ${a.name}?`} description="Its API keys stop working at once. What it posted stays, under its name."
        footer={<><Button variant="secondary" onClick={() => setRemoving(false)}>{tr("team3.cancel")}</Button><Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>{tr("team3.remove")}</Button></>} />
    </li>
  );
}

function AddAgentDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (r: AgentCreated) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [bio, setBio] = useState("");
  const [scope, setScope] = useState<"full" | "read">("full");
  const add = useMutation({
    mutationFn: () => api.post<AgentCreated>("/team/agents", { name, title, bio, scope }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: qk.team }); onCreated(r); },
  });
  return (
    <Dialog open onClose={onClose} title="Add an AI agent" description="It joins People with its own API key. No seat and no mailbox needed."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={add.isPending} disabled={!name.trim()} onClick={() => add.mutate()}>Add agent</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
        {add.error && <p className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-sm text-bad">{add.error.message}</p>}
        <Field label="Name">{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Builder" autoFocus />}</Field>
        <Field label="Title">{(p) => <Input {...p} value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="Engineering lead" />}</Field>
        <Field label="Bio">{(p) => <Textarea {...p} rows={3} value={bio} maxLength={500} onChange={(e) => setBio(e.target.value)} placeholder="What it does and who it reports to." />}</Field>
        <Field label="Key access" hint={scope === "full" ? "Reads and writes tasks, projects, docs, chat, meetings and goals." : "Reads only."}>
          {(p) => (
            <Select {...p} value={scope} onChange={(e) => setScope(e.target.value as "full" | "read")}>
              <option value="full">Read and write</option>
              <option value="read">Read only</option>
            </Select>
          )}
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
