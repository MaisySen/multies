import { planHasFeature } from "@/shared/plan-features";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  IconActivity,
  IconArchive,
  IconDownload,
  IconGlobe,
  IconKey,
  IconLaptop,
  IconPlus,
  IconRefresh,
  IconShield,
  IconShieldCheck,
  IconTeam,
  IconTrash,
  IconUserMinus,
} from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { formatBytes, shortDate, timeAgo } from "@/web/lib/format";
import { qk, useDomains, useMailboxes, useMe, useTeam } from "@/web/lib/queries";
import { teamPickable } from "@/web/lib/mail-level-priv1b";
import { Avatar, Badge, Card, EmptyState, Skeleton, Switch } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { ConfirmButton } from "@/web/components/ui/confirm";
import { Field, Input, Select } from "@/web/components/ui/input";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { UpgradeGate } from "@/web/components/upgrade-gate";
import { cn } from "@/web/lib/cn";
import {
  type AdminOverview,
  type GuestInvitePolicy,
  type MfaScope,
  type OffboardingReceipt,
  type UsageReport,
  type WorkspaceSecurityPolicy,
  type WorkspaceSessionView,
  type MemberMfaSummary,
} from "@/shared/admin-compliance";
import {
  hasWorkspacePermission,
  INVITABLE_ROLES,
  LICENCE_TIER_META,
  LICENCE_TIERS,
  ROLE_META,
  type InvitableRole,
  type LicenceTier,
  type WorkspaceRole,
} from "@/shared/roles";
import type { TeamMember } from "@/web/lib/types";
import { describeUserAgent } from "@/shared/user-agent";

type TabId = "overview" | "people" | "policies" | "usage";
const TABS: { id: TabId; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "people", label: "People flows" },
  { id: "policies", label: "Policies and sessions" },
  { id: "usage", label: "Usage and audit" },
];

export function AdminConsolePage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const role = (me.data?.organization?.role ?? "member") as WorkspaceRole;
  const allowed = hasWorkspacePermission(role, "admin.console.read");

  const overview = useQuery({
    queryKey: ["org", "admin-overview"],
    enabled: allowed,
    queryFn: () => api.get<AdminOverview>("/org/admin/overview"),
  });

  if (me.isPending) {
    return (
      <Card className="p-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="mt-4 h-24 w-full" />
      </Card>
    );
  }
  if (!allowed) {
    return (
      <Card className="p-6">
        <EmptyState
          icon={<IconShield />}
          title="Workspace admin access required"
          body="Owners, admins, billing admins, and security admins can open the Admin Console."
        />
      </Card>
    );
  }
  if (overview.isPending) {
    return (
      <Card className="p-6">
        <Skeleton className="h-6 w-56" />
        <Skeleton className="mt-4 h-36 w-full" />
      </Card>
    );
  }
  if (overview.isError) {
    return <LoadFailure error={overview.error} onRetry={() => void overview.refetch()} block />;
  }

  const rawTab = params.get("tab") as TabId | null;
  const tab: TabId = TABS.some((t) => t.id === rawTab) ? (rawTab as TabId) : "overview";
  const data = overview.data;

  return (
    <div className="space-y-6" data-testid="admin-console-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-fg">Workspace Admin Console</h2>
          <p className="text-sm text-muted">
            Central governance for people, roles, licences, policies, sessions, usage, retention, and enterprise identity.
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void overview.refetch()}>
          <IconRefresh className="h-3.5 w-3.5" aria-hidden />
          Refresh
        </Button>
      </div>

      <div role="tablist" aria-label="Admin Console sections" className="flex w-full flex-wrap gap-1 rounded-lg bg-fill p-0.5 sm:w-fit sm:flex-nowrap sm:gap-0">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setParams(t.id === "overview" ? {} : { tab: t.id }, { replace: true })}
            data-testid={`admin-tab-${t.id}`}
            className={cn(
              "min-h-9 shrink-0 rounded-md px-3 py-1.5 text-[13px] max-sm:min-h-11",
              tab === t.id ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" && <OverviewTab data={data} role={role} />}
      {tab === "people" && <PeopleFlowsTab role={role} myId={me.data?.user.id ?? ""} />}
      {tab === "policies" && <PoliciesAndSessionsTab initialPolicy={data.policy} role={role} />}
      {tab === "usage" && <UsageAndAuditTab overview={data} role={role} />}
    </div>
  );
}

function StatTile({ label, value, hint, to }: { label: string; value: string | number; hint: string; to?: string }) {
  const inner = (
    <Card className="p-4 transition-colors hover:border-line-strong">
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-fg">{value}</div>
      <div className="mt-0.5 text-xs text-subtle">{hint}</div>
    </Card>
  );
  return to ? <Link to={to} className="block">{inner}</Link> : inner;
}

function OverviewTab({ data, role }: { data: AdminOverview; role: WorkspaceRole }) {
  const c = data.counts;
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Seats used" value={`${data.seats.used} / ${data.seats.limit}`} hint={`${c.pendingInvites} pending invites, ${c.guests} guests`} to="/app/settings/team" />
        <StatTile label="Teams and spaces" value={c.units} hint="Departments, teams, and groups" to="/app/settings/team?tab=structure" />
        <StatTile label="Domains and mail" value={`${c.verifiedDomains} / ${c.domains}`} hint={`${c.teamMailboxes} team, ${c.personalMailboxes} personal, ${c.orphanMailboxes} orphan`} to="/app/settings/mailboxes" />
        <StatTile label="Multies-managed MFA" value={`${c.mfaEnrolledMembers} / ${c.members}`} hint="Does not include MFA managed by a sign-in provider." />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Licences</h3>
            {planHasFeature(data.organization.effectivePlan, "per_seat_licences") && <Link to="/app/settings/team?tab=licences" className="text-xs font-medium text-brand-hover hover:underline">Manage</Link>}
          </div>
          {planHasFeature(data.organization.effectivePlan, "per_seat_licences") ? <ul className="mt-3 space-y-1.5 text-xs">
            {data.licences.map((l) => (
              <li key={l.tier} className="flex items-center justify-between">
                <span className="text-muted">{l.label}</span>
                <span className="font-medium tabular-nums">{l.used}{l.limit > 0 ? ` / ${l.limit}` : " (unlimited)"}</span>
              </li>
            ))}
          </ul> : <p className="mt-3 text-xs text-muted">Seats are included in your plan. Per-seat licence tiers are not available on this plan.</p>}
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Compliance and privacy</h3>
            <Link to="/app/settings/delegations" className="text-xs font-medium text-brand-hover hover:underline">Open</Link>
          </div>
          <ul className="mt-3 space-y-1.5 text-xs text-muted">
            <li className="flex justify-between"><span>Active mailbox delegations</span><span className="font-medium text-fg tabular-nums">{c.activeDelegations}</span></li>
            <li className="flex justify-between"><span>Orphan personal mailboxes</span><span className="font-medium text-fg tabular-nums">{c.orphanMailboxes}</span></li>
            <li className="flex justify-between"><span>Active legal holds</span><span className="font-medium text-fg tabular-nums">{c.activeHolds}</span></li>
          </ul>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">SSO and SCIM 2.0</h3>
            <Link to="/app/settings/sso" className="text-xs font-medium text-brand-hover hover:underline">Configure</Link>
          </div>
          <ul className="mt-3 space-y-1.5 text-xs text-muted">
            <li className="flex justify-between"><span>Configured SSO providers</span><span className="font-medium text-fg tabular-nums">{c.enabledSsoProviders} / {c.ssoProviders} enabled</span></li>
            <li className="flex justify-between"><span>SSO required</span><span className="font-medium text-fg">{data.organization.requireSso ? "Enforced" : "Optional"}</span></li>
            <li className="flex justify-between"><span>Active SCIM tokens</span><span className="font-medium text-fg tabular-nums">{c.scimTokens}</span></li>
          </ul>
        </Card>
      </div>

      <Card className="p-4">
        <h3 className="text-sm font-semibold">Quick links</h3>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link to="/app/settings/team" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconTeam className="h-3.5 w-3.5" />Team and structure</Link>
          <Link to="/app/settings/domains" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconGlobe className="h-3.5 w-3.5" />Domains and DNS</Link>
          <Link to="/app/settings/billing" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover">Billing and plans</Link>
          <Link to="/app/settings/delegations" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconKey className="h-3.5 w-3.5" />Delegations and eDiscovery</Link>
          <Link to="/app/settings/sso" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconShieldCheck className="h-3.5 w-3.5" />Enterprise SSO and SCIM</Link>
          <Link to="/app/settings/mail-archive" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconArchive className="h-3.5 w-3.5" />Archive and retention</Link>
          <Link to="/app/settings/import" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconDownload className="h-3.5 w-3.5" />Data export and import</Link>
          {hasWorkspacePermission(role, "security.audit.read") && (
            <Link to="/app/activity?tab=audit" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconActivity className="h-3.5 w-3.5" />Full audit log</Link>
          )}
        </div>
      </Card>
    </div>
  );
}

function PeopleFlowsTab({ role, myId }: { role: WorkspaceRole; myId: string }) {
  const qc = useQueryClient();
  const canManagePeople = hasWorkspacePermission(role, "team.manage_members");
  const team = useTeam();
  const domains = useDomains();
  const mailboxes = useMailboxes();
  const unitsQ = useQuery({ queryKey: ["org", "units"], enabled: canManagePeople, queryFn: () => api.get<{ units: { id: string; name: string; kind: string }[] }>("/org/units") });
  const offboardingsQ = useQuery({ queryKey: ["org", "offboardings"], enabled: canManagePeople, queryFn: () => api.get<{ offboardings: OffboardingReceipt[] }>("/org/admin/offboardings") });

  const [onboardOpen, setOnboardOpen] = useState(false);
  const [offboardTarget, setOffboardTarget] = useState<TeamMember | null>(null);
  const [inviteLinkShown, setInviteLinkShown] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);

  // Onboard form state
  const [email, setEmail] = useState("");
  const [newRole, setNewRole] = useState<InvitableRole>("member");
  const [licenceTier, setLicenceTier] = useState<LicenceTier>("standard");
  const [title, setTitle] = useState("");
  const [selectedUnits, setSelectedUnits] = useState<string[]>([]);
  const [selectedBoxes, setSelectedBoxes] = useState<string[]>([]);
  const [managerId, setManagerId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [makePersonalBox, setMakePersonalBox] = useState(false);
  const [localPart, setLocalPart] = useState("");
  const [domainId, setDomainId] = useState("");

  // Offboard form state
  const [transferTo, setTransferTo] = useState("");
  const [reason, setReason] = useState("");
  const [revokeSessions, setRevokeSessions] = useState(true);
  const [removeUnits, setRemoveUnits] = useState(true);

  const humanMembers = (team.data?.members ?? []).filter((m) => m.kind !== "agent");
  const teamMailboxes = teamPickable(mailboxes.data);
  const verifiedDomains = (domains.data ?? []).filter((d) => d.status === "verified");

  const onboard = useMutation({
    mutationFn: () =>
      api.post<{ link: string }>("/org/admin/people/onboard", {
        email,
        role: newRole,
        licenceTier,
        title: title.trim() || undefined,
        mailboxIds: selectedBoxes,
        unitIds: selectedUnits,
        managerUserId: managerId || null,
        startDate: startDate || null,
        newMailbox: makePersonalBox && (domainId || verifiedDomains[0]?.id) && localPart.trim()
          ? { domainId: domainId || verifiedDomains[0]!.id, localPart: localPart.trim() }
          : null,
      }),
    onSuccess: (res) => {
      setInviteLinkShown(res.link);
      setCopyError(false);
      setOnboardOpen(false);
      setEmail("");
      setTitle("");
      setSelectedUnits([]);
      setSelectedBoxes([]);
      toast.success("Onboarding invitation created");
      void Promise.all([qc.invalidateQueries({ queryKey: qk.team }), qc.invalidateQueries({ queryKey: ["org", "admin-overview"] })]);
    },
    onError: showError,
  });

  const offboard = useMutation({
    mutationFn: () =>
      api.post<{ receipt: OffboardingReceipt }>(`/org/admin/people/${encodeURIComponent(offboardTarget!.userId)}/offboard`, {
        transferToUserId: transferTo || null,
        revokeSessions,
        removeFromUnits: removeUnits,
        reason: reason.trim() || null,
      }),
    onSuccess: (res) => {
      toast.success(`Offboarded ${res.receipt.targetEmail} (${res.receipt.tasksTransferred} tasks moved, ${res.receipt.sessionsRevoked} sessions revoked)`);
      setOffboardTarget(null);
      setTransferTo("");
      setReason("");
      void Promise.all([
        qc.invalidateQueries({ queryKey: qk.team }),
        qc.invalidateQueries({ queryKey: ["org", "offboardings"] }),
        qc.invalidateQueries({ queryKey: ["org", "admin-overview"] }),
      ]);
    },
    onError: showError,
  });

  const toggleArr = (arr: string[], id: string, setArr: (next: string[]) => void) => {
    setArr(arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);
  };

  const copyInviteLink = async () => {
    if (!inviteLinkShown) return;
    setCopyError(false);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(inviteLinkShown);
      toast.success("Copied invite link");
    } catch {
      setCopyError(true);
      toast.error("Couldn't copy automatically. Select and copy the link manually.");
    }
  };

  return (
    <div className="space-y-5">
      {inviteLinkShown && (
        <Card className="border-ok/30 bg-ok-soft p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1 text-sm">
              <div className="font-medium text-fg">Invite link ready</div>
              <code className={cn("mt-1 block text-xs text-muted", copyError ? "select-all break-all" : "truncate")}>{inviteLinkShown}</code>
              {copyError && <p className="mt-1 text-xs text-warn" role="status">Clipboard access was blocked. Copy the invite link above manually.</p>}
            </div>
            <Button size="sm" variant="secondary" onClick={() => void copyInviteLink()}>Copy link</Button>
          </div>
        </Card>
      )}

      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">Add or offboard a person in one flow</h3>
            <p className="mt-0.5 text-xs text-muted">Assign role, licence tier, team spaces, mailboxes, manager, and start date together, or offboard with full asset transfer and session revocation.</p>
          </div>
          {canManagePeople && (
            <Button size="sm" onClick={() => setOnboardOpen(true)} data-testid="admin-onboard-btn">
              <IconPlus className="h-4 w-4" />
              Add person
            </Button>
          )}
        </div>

        <div className="mt-4 divide-y divide-line">
          {humanMembers.map((m) => (
            <div key={m.userId} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar label={(m.name || m.email || "?").slice(0, 2).toUpperCase()} className="h-8 w-8" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-fg">
                    <span className="truncate">{m.name}</span>
                    <Badge>{ROLE_META[m.role].label}</Badge>
                    <Badge tone="neutral">{LICENCE_TIER_META[m.licenceTier ?? "standard"].label}</Badge>
                  </div>
                  <div className="truncate text-xs text-muted">{m.email}</div>
                </div>
              </div>
              {canManagePeople && m.userId !== myId && m.role !== "owner" && (
                <Button size="sm" variant="secondary" onClick={() => setOffboardTarget(m)} data-testid={`offboard-${m.userId}`}>
                  <IconUserMinus className="h-3.5 w-3.5" />
                  Offboard
                </Button>
              )}
            </div>
          ))}
        </div>
      </Card>

      {canManagePeople && (
        <Card className="p-5">
          <h3 className="text-sm font-semibold">Offboarding audit receipts</h3>
          {offboardingsQ.isPending ? (
            <Skeleton className="mt-3 h-16 w-full" />
          ) : offboardingsQ.isError ? (
            <LoadFailure error={offboardingsQ.error} onRetry={() => void offboardingsQ.refetch()} block />
          ) : !offboardingsQ.data.offboardings.length ? (
            <p className="mt-2 text-xs text-muted">No offboardings recorded yet.</p>
          ) : (
            <div className="mt-3 space-y-2 text-xs">
              {offboardingsQ.data.offboardings.map((o) => (
                <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3">
                  <div>
                    <div className="font-medium text-fg">{o.targetName || o.targetEmail} ({o.targetEmail})</div>
                    <div className="text-muted">
                      Tasks moved: {o.tasksTransferred} · Deals moved: {o.dealsTransferred} · Sessions revoked: {o.sessionsRevoked} · Orphan mailboxes: {o.orphanMailboxes}
                      {o.underLegalHold ? " · Legal hold active" : ""}
                    </div>
                  </div>
                  <span className="text-subtle">{timeAgo(o.createdAt)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <Dialog
        open={onboardOpen}
        onClose={() => setOnboardOpen(false)}
        title="Add person (one flow)"
        description="Send one workspace invitation carrying role, licence seat, teams, and mailboxes."
        footer={
          <>
            <Button variant="secondary" onClick={() => setOnboardOpen(false)}>Cancel</Button>
            <Button loading={onboard.isPending} disabled={!email.trim()} onClick={() => onboard.mutate()}>Create onboard invite</Button>
          </>
        }
      >
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); onboard.mutate(); }}>
          <Field label="Email address">{(p) => <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="alex@company.com" required />}</Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Role">
              {(p) => (
                <Select {...p} value={newRole} onChange={(e) => setNewRole(e.target.value as InvitableRole)}>
                  {INVITABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_META[r].label}</option>)}
                </Select>
              )}
            </Field>
            <Field label="Licence tier">
              {(p) => (
                <Select {...p} value={licenceTier} onChange={(e) => setLicenceTier(e.target.value as LicenceTier)}>
                  {LICENCE_TIERS.map((t) => <option key={t} value={t}>{LICENCE_TIER_META[t].label}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Job title">{(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Product Engineer" />}</Field>
            <Field label="Start date">{(p) => <Input {...p} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />}</Field>
          </div>
          <Field label="Reports to (manager)">
            {(p) => (
              <Select {...p} value={managerId} onChange={(e) => setManagerId(e.target.value)}>
                <option value="">None</option>
                {humanMembers.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
              </Select>
            )}
          </Field>
          {(unitsQ.data?.units?.length ?? 0) > 0 && (
            <div>
              <div className="mb-1 text-xs font-medium text-fg">Team spaces</div>
              <div className="flex flex-wrap gap-1.5">
                {unitsQ.data!.units.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => toggleArr(selectedUnits, u.id, setSelectedUnits)}
                    className={cn("rounded-full border px-2.5 py-1 text-xs", selectedUnits.includes(u.id) ? "border-brand bg-brand-soft text-fg" : "border-line text-muted")}
                  >
                    {u.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {teamMailboxes.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-medium text-fg">Shared mailboxes</div>
              <div className="flex flex-wrap gap-1.5">
                {teamMailboxes.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => toggleArr(selectedBoxes, b.id, setSelectedBoxes)}
                    className={cn("rounded-full border px-2.5 py-1 text-xs", selectedBoxes.includes(b.id) ? "border-brand bg-brand-soft text-fg" : "border-line text-muted")}
                  >
                    {b.address}
                  </button>
                ))}
              </div>
            </div>
          )}
          {verifiedDomains.length > 0 && (
            <div className="rounded-lg border border-line p-3 space-y-2">
              <Switch checked={makePersonalBox} onChange={setMakePersonalBox} label="Provision personal mailbox on verified domain" showLabel />
              {makePersonalBox && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input value={localPart} onChange={(e) => setLocalPart(e.target.value)} placeholder="alex" />
                  <Select value={domainId || verifiedDomains[0]?.id} onChange={(e) => setDomainId(e.target.value)}>
                    {verifiedDomains.map((d) => <option key={d.id} value={d.id}>@{d.name}</option>)}
                  </Select>
                </div>
              )}
            </div>
          )}
        </form>
      </Dialog>

      <Dialog
        open={!!offboardTarget}
        onClose={() => setOffboardTarget(null)}
        title={offboardTarget ? `Offboard ${offboardTarget.name}` : "Offboard person"}
        description="Transfer open tasks and deals, remove team memberships, revoke active sessions, and log an audit receipt."
        footer={
          <>
            <Button variant="secondary" onClick={() => setOffboardTarget(null)}>Cancel</Button>
            <Button variant="danger" loading={offboard.isPending} onClick={() => offboard.mutate()}>Confirm offboarding</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Transfer open tasks and deals to">
            {(p) => (
              <Select {...p} value={transferTo} onChange={(e) => setTransferTo(e.target.value)}>
                <option value="">Leave unassigned / unchanged</option>
                {humanMembers.filter((m) => m.userId !== offboardTarget?.userId).map((m) => (
                  <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>
                ))}
              </Select>
            )}
          </Field>
          <Switch checked={revokeSessions} onChange={setRevokeSessions} label="Revoke all active devices and sessions immediately" showLabel />
          <Switch checked={removeUnits} onChange={setRemoveUnits} label="Remove from all team spaces and space channels" showLabel />
          <Field label="Offboarding note (optional)">
            {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Departure, role transition, or contract end" />}
          </Field>
        </div>
      </Dialog>
    </div>
  );
}

function PoliciesAndSessionsTab({ initialPolicy, role }: { initialPolicy: WorkspaceSecurityPolicy; role: WorkspaceRole }) {
  const qc = useQueryClient();
  const canEditPolicy = hasWorkspacePermission(role, "security.policies.manage");
  const [policy, setPolicy] = useState(initialPolicy);
  useEffect(() => setPolicy(initialPolicy), [initialPolicy]);

  const sessionsQ = useQuery({
    queryKey: ["org", "security-sessions"],
    enabled: canEditPolicy,
    queryFn: () => api.get<{ members: MemberMfaSummary[]; sessions: WorkspaceSessionView[] }>("/org/security/sessions"),
  });

  const savePolicy = useMutation({
    mutationFn: (next: Partial<WorkspaceSecurityPolicy>) => api.put<{ policy: WorkspaceSecurityPolicy }>("/org/policies", next),
    onSuccess: (r) => {
      setPolicy(r.policy);
      qc.invalidateQueries({ queryKey: ["org", "admin-overview"] });
      toast.success("Workspace policy saved");
    },
    onError: showError,
  });

  const revokeOne = useMutation({
    mutationFn: (sessionId: string) => api.post(`/org/security/sessions/${encodeURIComponent(sessionId)}/revoke`, {}),
    onSuccess: () => { toast.success("Session revoked"); void qc.invalidateQueries({ queryKey: ["org", "security-sessions"] }); },
    onError: showError,
  });

  const revokeAllForMember = useMutation({
    mutationFn: (userId: string) => api.post(`/org/security/members/${encodeURIComponent(userId)}/revoke-sessions`, {}),
    onSuccess: () => { toast.success("All sessions signed out"); void qc.invalidateQueries({ queryKey: ["org", "security-sessions"] }); },
    onError: showError,
  });

  const saveForm = (e: FormEvent) => {
    e.preventDefault();
    savePolicy.mutate({
      mfaScope: policy.mfaScope,
      requirePasskey: policy.requirePasskey,
      mfaGraceDays: Number(policy.mfaGraceDays),
      sessionMaxHours: Number(policy.sessionMaxHours),
      allowGuestInvites: policy.allowGuestInvites,
      allowPublicShares: policy.allowPublicShares,
      allowPersonalMailConnect: policy.allowPersonalMailConnect,
      retentionDaysTasks: policy.retentionDaysTasks,
      retentionDaysDocs: policy.retentionDaysDocs,
      retentionDaysChat: policy.retentionDaysChat,
    });
  };

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <h3 className="text-sm font-semibold">Workspace security and retention policies</h3>
        <form className="mt-4 space-y-4" onSubmit={saveForm}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Session max lifetime (hours)">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={720}
                  disabled={!canEditPolicy}
                  value={policy.sessionMaxHours}
                  onChange={(e) => setPolicy({ ...policy, sessionMaxHours: Number(e.target.value) || 720 })}
                />
              )}
            </Field>
            <Field label="Who may invite guests">
              {(p) => (
                <Select
                  {...p}
                  disabled={!canEditPolicy}
                  value={policy.allowGuestInvites}
                  onChange={(e) => setPolicy({ ...policy, allowGuestInvites: e.target.value as GuestInvitePolicy })}
                >
                  <option value="admins">Admins and security admins</option>
                  <option value="members">Any workspace member</option>
                  <option value="off">Disabled</option>
                </Select>
              )}
            </Field>
            <Field label="MFA grace window (days)">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={0}
                  max={90}
                  disabled={!canEditPolicy}
                  value={policy.mfaGraceDays}
                  onChange={(e) => setPolicy({ ...policy, mfaGraceDays: Number(e.target.value) || 0 })}
                />
              )}
            </Field>
          </div>

          <div className="space-y-2">
            <Switch disabled={!canEditPolicy} checked={policy.allowPublicShares} onChange={(v) => setPolicy({ ...policy, allowPublicShares: v })} label="Allow read-only public share links for docs and views" showLabel />
            <Switch disabled={!canEditPolicy} checked={policy.allowPersonalMailConnect} onChange={(v) => setPolicy({ ...policy, allowPersonalMailConnect: v })} label="Allow members to connect personal Gmail / Outlook / IMAP mailboxes" showLabel />
          </div>

          <UpgradeGate feature="enforced_mfa" mode="inline" title="Enforced MFA & passkey policy">
            <div className="grid gap-3 rounded-lg border border-line bg-surface p-3 sm:grid-cols-2">
              <Field label="Enforced 2FA / MFA requirement">
                {(p) => (
                  <Select
                    {...p}
                    disabled={!canEditPolicy}
                    value={policy.mfaScope}
                    onChange={(e) => setPolicy({ ...policy, mfaScope: e.target.value as MfaScope })}
                  >
                    <option value="off">Off (recommended optionally)</option>
                    <option value="admins">Required for privileged roles</option>
                    <option value="all">Required for all members</option>
                  </Select>
                )}
              </Field>
              <div className="flex items-end pb-1">
                <Switch disabled={!canEditPolicy} checked={policy.requirePasskey} onChange={(v) => setPolicy({ ...policy, requirePasskey: v })} label="Require hardware / WebAuthn passkey (not TOTP alone)" showLabel />
              </div>
            </div>
          </UpgradeGate>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Tasks retention (days, blank = forever)">
              {(p) => <Input {...p} type="number" min={7} max={3650} disabled={!canEditPolicy} value={policy.retentionDaysTasks ?? ""} onChange={(e) => setPolicy({ ...policy, retentionDaysTasks: e.target.value ? Number(e.target.value) : null })} />}
            </Field>
            <Field label="Docs retention (days, blank = forever)">
              {(p) => <Input {...p} type="number" min={7} max={3650} disabled={!canEditPolicy} value={policy.retentionDaysDocs ?? ""} onChange={(e) => setPolicy({ ...policy, retentionDaysDocs: e.target.value ? Number(e.target.value) : null })} />}
            </Field>
            <Field label="Chat retention (days, blank = forever)">
              {(p) => <Input {...p} type="number" min={7} max={3650} disabled={!canEditPolicy} value={policy.retentionDaysChat ?? ""} onChange={(e) => setPolicy({ ...policy, retentionDaysChat: e.target.value ? Number(e.target.value) : null })} />}
            </Field>
          </div>

          {canEditPolicy && (
            <Button type="submit" loading={savePolicy.isPending}>Save policies</Button>
          )}
        </form>
      </Card>

      {canEditPolicy && (
        <Card className="p-5">
          <h3 className="text-sm font-semibold">Member MFA posture and active sessions</h3>
          {sessionsQ.isPending ? (
            <Skeleton className="mt-3 h-24 w-full" />
          ) : sessionsQ.isError ? (
            <LoadFailure error={sessionsQ.error} onRetry={() => void sessionsQ.refetch()} block />
          ) : (
            <div className="mt-4 space-y-5">
              <div className="space-y-2">
                {sessionsQ.data.members.map((m) => (
                  <div key={m.userId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-xs">
                    <div>
                      <span className="font-medium text-fg">{m.name}</span> <span className="text-muted">({m.email})</span>
                      <div className="text-subtle">
                        2FA: {m.twoFactorEnabled ? "Enabled" : "Off"} · Passkeys: {m.passkeyCount} · Active sessions: {m.activeSessions}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={m.mfaSatisfied ? "ok" : "warn"}>{m.mfaSatisfied ? "MFA protected" : "No MFA"}</Badge>
                      {m.activeSessions > 0 && (
                        <ConfirmButton
                          size="sm"
                          variant="secondary"
                          title={`Sign out all sessions for ${m.name}?`}
                          armedLabel="Sign out everywhere?"
                          onConfirm={() => revokeAllForMember.mutate(m.userId)}
                        >
                          Sign out all
                        </ConfirmButton>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Active workspace sessions ({sessionsQ.data.sessions.length})</h4>
                <div className="divide-y divide-line rounded-lg border border-line">
                  {sessionsQ.data.sessions.map((s) => {
                    const ua = describeUserAgent(s.userAgent);
                    return (
                      <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <IconLaptop className="h-4 w-4 shrink-0 text-muted" />
                          <div className="min-w-0">
                            <div className="font-medium text-fg truncate">
                              {s.userName} · {ua.browser} on {ua.os} {s.current && <Badge tone="brand">This device</Badge>}
                            </div>
                            <div className="text-subtle">
                              Method: {s.loginMethod} · IP: {s.ipAddress ?? "unknown"} · Active {timeAgo(s.updatedAt)} · Expires {shortDate(s.expiresAt)}
                            </div>
                          </div>
                        </div>
                        {!s.current && (
                          <Button size="sm" variant="secondary" disabled={revokeOne.isPending} onClick={() => revokeOne.mutate(s.id)}>
                            <IconTrash className="h-3.5 w-3.5" />
                            Revoke
                          </Button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

function UsageAndAuditTab({ overview, role }: { overview: AdminOverview; role: WorkspaceRole }) {
  const usageQ = useQuery({
    queryKey: ["org", "usage-report"],
    queryFn: () => api.get<{ report: UsageReport }>("/org/admin/usage-report"),
  });

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Workspace usage report</h3>
            <p className="text-xs text-muted">Per-member activity and storage across mailboxes.</p>
          </div>
          <a href="/api/org/admin/usage-report?format=csv" download className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover">
            <IconDownload className="h-3.5 w-3.5" />
            Download usage CSV
          </a>
        </div>
        {usageQ.isPending ? (
          <Skeleton className="mt-4 h-32 w-full" />
        ) : usageQ.isError ? (
          <LoadFailure error={usageQ.error} onRetry={() => void usageQ.refetch()} block />
        ) : (
          <div className="mt-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-line p-3"><div className="text-xs text-muted">Storage used</div><div className="text-lg font-semibold">{formatBytes(usageQ.data.report.totals.storageBytes)}</div></div>
              <div className="rounded-lg border border-line p-3"><div className="text-xs text-muted">Messages stored</div><div className="text-lg font-semibold">{usageQ.data.report.totals.messages}</div></div>
              <div className="rounded-lg border border-line p-3"><div className="text-xs text-muted">Open tasks / Docs</div><div className="text-lg font-semibold">{usageQ.data.report.totals.openTasks} / {usageQ.data.report.totals.docs}</div></div>
            </div>

            <div className="divide-y divide-line rounded-lg border border-line text-xs">
              {usageQ.data.report.mailboxes.map((b) => (
                <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <div>
                    <span className="font-medium text-fg">{b.address}</span>{" "}
                    <Badge tone={b.personal ? "neutral" : "brand"}>{b.personal ? "Personal" : "Team"}</Badge>
                  </div>
                  <div className="text-muted tabular-nums">
                    {formatBytes(b.usedBytes)} / {b.quotaMb} MB · {b.messageCount} messages
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      {hasWorkspacePermission(role, "security.audit.export") && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Audit log and export</h3>
              <p className="text-xs text-muted">Latest security and admin events in this workspace.</p>
            </div>
            <div className="flex gap-2">
              <a href="/api/org/audit/export?format=csv" download className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconDownload className="h-3.5 w-3.5" />CSV</a>
              <a href="/api/org/audit/export?format=json" download className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconDownload className="h-3.5 w-3.5" />JSON</a>
            </div>
          </div>
          <div className="mt-3 divide-y divide-line text-xs">
            {overview.recentAudit.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <span className="font-mono font-medium text-fg">{a.action}</span>
                  {a.actorEmail && <span className="text-muted"> · {a.actorEmail}</span>}
                </div>
                <span className="text-subtle">{timeAgo(a.createdAt)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
