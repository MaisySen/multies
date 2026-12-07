import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast } from "sonner";
import { IconBuilding, IconCrown, IconEdit, IconPlus, IconTrash, IconTeam, IconUserCheck } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { qk } from "@/web/lib/queries";
import { showError } from "@/web/lib/show-error";
import type { Role, TeamMember } from "@/web/lib/types";
import { Avatar, Badge, Card, EmptyState, Skeleton } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { ConfirmButton } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { UpgradeGate } from "@/web/components/upgrade-gate";
import { timeAgo } from "@/web/lib/format";
import {
  hasWorkspacePermission,
  LICENCE_TIER_META,
  LICENCE_TIERS,
  type LicenceTier,
} from "@/shared/roles";

export interface OrgUnitItem {
  id: string;
  orgId: string;
  kind: "department" | "team" | "group";
  name: string;
  slug: string;
  description: string;
  parentId: string | null;
  leadUserId: string | null;
  lead: { userId: string; name: string; email: string } | null;
  color: string | null;
  memberIds: string[];
  memberCount: number;
}

interface OrgUnitMemberItem {
  unitId: string;
  userId: string;
  name: string;
  email: string;
  workspaceRole: Role;
  unitRole: "lead" | "member";
  title: string | null;
  joinedAt: string;
}

interface LicenceOverview {
  tiers: {
    tier: LicenceTier;
    label: string;
    description: string;
    used: number;
    limit: number;
  }[];
}

interface WorkspaceGuestItem {
  id: string;
  projectId: string;
  projectName?: string;
  projectKey?: string;
  email: string;
  name: string;
  status: "pending" | "active" | "revoked";
  lastSeenAt: string | null;
  inviteExpiresAt: string | null;
  expiresAt: string | null;
  expired?: boolean;
  createdAt: string;
}

export function TeamStructurePanel({
  members,
  myRole,
  myId,
}: {
  members: TeamMember[];
  myRole: Role;
  myId: string;
}) {
  const qc = useQueryClient();
  const canManageUnits = hasWorkspacePermission(myRole, "org.units.manage");
  const [kindFilter, setKindFilter] = useState<"" | "department" | "team" | "group">("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<OrgUnitItem | null>(null);
  const [managingMembers, setManagingMembers] = useState<OrgUnitItem | null>(null);

  const unitsQuery = useQuery({
    queryKey: [...qk.org, "units"],
    queryFn: async () => (await api.get<{ units: OrgUnitItem[] }>("/org/units")).units,
  });

  const delUnit = useMutation({
    mutationFn: (id: string) => api.del(`/org/units/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [...qk.org, "units"] });
      qc.invalidateQueries({ queryKey: qk.team });
      toast.success("Unit deleted");
    },
    onError: (e) => showError(e),
  });

  const units = useMemo(() => unitsQuery.data ?? [], [unitsQuery.data]);
  const byId = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const filtered = kindFilter ? units.filter((u) => u.kind === kindFilter) : units;

  if (unitsQuery.isPending) {
    return (
      <Card className="p-6" data-testid="team-structure-panel">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="mt-4 h-20" />
      </Card>
    );
  }
  if (unitsQuery.isError) {
    return (
      <Card className="p-6" data-testid="team-structure-panel">
        <LoadFailure block error={unitsQuery.error} onRetry={() => unitsQuery.refetch()} />
      </Card>
    );
  }

  return (
    <div className="space-y-4" data-testid="team-structure-panel">
      <Card>
        <div className="flex flex-col gap-3 border-b border-line p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-[15px] font-semibold">Company structure</h2>
            <p className="mt-1 text-sm text-muted">
              Organize members into departments, teams, and working groups with hierarchy and leads.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter units by type"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as "" | "department" | "team" | "group")}
              className="w-36"
            >
              <option value="">All types</option>
              <option value="department">Departments</option>
              <option value="team">Teams</option>
              <option value="group">Groups</option>
            </Select>
            <Link
              to="/app/contacts/staff?view=org"
              className="inline-flex h-9 items-center rounded-lg border border-line-strong px-3 text-sm hover:bg-hover"
            >
              Org chart
            </Link>
            {canManageUnits && (
              <Button onClick={() => setCreating(true)} data-testid="org-unit-create">
                <IconPlus className="h-4 w-4" />
                New unit
              </Button>
            )}
          </div>
        </div>

        {filtered.length === 0 ? (
          <EmptyState
            className="py-10"
            icon={<IconBuilding />}
            title="No organizational units yet"
            body="Create departments, teams, or cross-functional groups so people know where each teammate belongs."
            action={canManageUnits ? <Button onClick={() => setCreating(true)}>Create unit</Button> : undefined}
          />
        ) : (
          <ul className="divide-y divide-line">
            {filtered.map((u) => {
              const parent = u.parentId ? byId.get(u.parentId) : null;
              const isUnitLead = myRole === "team_lead" && u.leadUserId === myId;
              const canEditMembers = canManageUnits || isUnitLead;
              return (
                <li
                  key={u.id}
                  className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  data-testid="org-unit-row"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {u.color && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: u.color }} aria-hidden />}
                      <span className="font-medium text-fg">{u.name}</span>
                      <Badge tone={u.kind === "department" ? "brand" : "neutral"}>{u.kind}</Badge>
                      {parent && <span className="text-xs text-muted">in {parent.name}</span>}
                    </div>
                    {u.description && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{u.description}</p>}
                    <div className="mt-1 flex flex-wrap gap-3 text-xs text-subtle">
                      <span>{u.memberCount} {u.memberCount === 1 ? "member" : "members"}</span>
                      {u.lead && <span>Lead: {u.lead.name}</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canEditMembers && (
                      <Button size="sm" variant="secondary" onClick={() => setManagingMembers(u)}>
                        <IconTeam className="h-3.5 w-3.5" />
                        Members ({u.memberCount})
                      </Button>
                    )}
                    {canManageUnits && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => setEditing(u)} aria-label={`Edit ${u.name}`}>
                          <IconEdit className="h-3.5 w-3.5" />
                        </Button>
                        <ConfirmButton
                          armedLabel="Delete?"
                          loading={delUnit.isPending && delUnit.variables === u.id}
                          disabled={delUnit.isPending}
                          onConfirm={() => delUnit.mutate(u.id)}
                          aria-label={`Delete ${u.name}`}
                        >
                          <IconTrash className="h-3.5 w-3.5" />
                        </ConfirmButton>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {(creating || editing) && (
        <UnitFormDialog
          unit={editing}
          units={units}
          members={members}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
        />
      )}
      {managingMembers && (
        <UnitMembersDialog
          unit={managingMembers}
          workspaceMembers={members}
          onClose={() => setManagingMembers(null)}
        />
      )}
    </div>
  );
}

function UnitFormDialog({
  unit,
  units,
  members,
  onClose,
}: {
  unit: OrgUnitItem | null;
  units: OrgUnitItem[];
  members: TeamMember[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(unit?.name ?? "");
  const [kind, setKind] = useState<"department" | "team" | "group">(unit?.kind ?? "team");
  const [description, setDescription] = useState(unit?.description ?? "");
  const [parentId, setParentId] = useState(unit?.parentId ?? "");
  const [leadUserId, setLeadUserId] = useState(unit?.leadUserId ?? "");

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        kind,
        description: description.trim(),
        parentId: parentId || null,
        leadUserId: leadUserId || null,
      };
      return unit
        ? api.patch(`/org/units/${unit.id}`, payload)
        : api.post("/org/units", payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [...qk.org, "units"] });
      qc.invalidateQueries({ queryKey: qk.team });
      toast.success(unit ? "Unit updated" : "Unit created");
      onClose();
    },
    onError: (e) => showError(e),
  });

  const parentChoices = units.filter((u) => !unit || u.id !== unit.id);

  return (
    <Dialog
      open
      onClose={onClose}
      title={unit ? `Edit ${unit.name}` : "New organizational unit"}
      description="Group teammates by department, team, or cross-functional working group."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            {unit ? "Save changes" : "Create unit"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <Field label="Name">
          {(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Platform Engineering" autoFocus />}
        </Field>
        <Field label="Type">
          {(p) => (
            <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as "department" | "team" | "group")}>
              <option value="department">Department</option>
              <option value="team">Team</option>
              <option value="group">Group</option>
            </Select>
          )}
        </Field>
        <Field label="Parent unit" hint="Optional. Nest teams inside a department.">
          {(p) => (
            <Select {...p} value={parentId} onChange={(e) => setParentId(e.target.value)}>
              <option value="">None (top level)</option>
              {parentChoices.map((u) => (
                <option key={u.id} value={u.id}>{u.name} ({u.kind})</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Unit lead" hint="Optional. Team leads can manage members inside units they lead.">
          {(p) => (
            <Select {...p} value={leadUserId} onChange={(e) => setLeadUserId(e.target.value)}>
              <option value="">No lead assigned</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Description">
          {(p) => <Textarea {...p} rows={2} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function UnitMembersDialog({
  unit,
  workspaceMembers,
  onClose,
}: {
  unit: OrgUnitItem;
  workspaceMembers: TeamMember[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [selectedUserId, setSelectedUserId] = useState("");
  const [unitRole, setUnitRole] = useState<"member" | "lead">("member");

  const list = useQuery({
    queryKey: [...qk.org, "units", unit.id, "members"],
    queryFn: async () => (await api.get<{ members: OrgUnitMemberItem[] }>(`/org/units/${unit.id}/members`)).members,
  });

  const add = useMutation({
    mutationFn: () => api.post(`/org/units/${unit.id}/members`, { userId: selectedUserId, role: unitRole }),
    onSuccess: () => {
      setSelectedUserId("");
      qc.invalidateQueries({ queryKey: [...qk.org, "units"] });
      qc.invalidateQueries({ queryKey: [...qk.org, "units", unit.id, "members"] });
      toast.success("Member added to unit");
    },
    onError: (e) => showError(e),
  });

  const remove = useMutation({
    mutationFn: (userId: string) => api.del(`/org/units/${unit.id}/members/${userId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [...qk.org, "units"] });
      qc.invalidateQueries({ queryKey: [...qk.org, "units", unit.id, "members"] });
      toast.success("Member removed from unit");
    },
    onError: (e) => showError(e),
  });

  const currentIds = new Set((list.data ?? []).map((m) => m.userId));
  const addable = workspaceMembers.filter((m) => !currentIds.has(m.userId));

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${unit.name} members`}
      description="Add or remove workspace teammates in this unit."
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Select
            aria-label="Choose teammate to add"
            value={selectedUserId}
            onChange={(e) => setSelectedUserId(e.target.value)}
            className="min-w-0 flex-1"
          >
            <option value="">Select teammate...</option>
            {addable.map((m) => (
              <option key={m.userId} value={m.userId}>{m.name}</option>
            ))}
          </Select>
          <Select
            aria-label="Unit role"
            value={unitRole}
            onChange={(e) => setUnitRole(e.target.value as "member" | "lead")}
            className="w-28"
          >
            <option value="member">Member</option>
            <option value="lead">Lead</option>
          </Select>
          <Button size="sm" disabled={!selectedUserId} loading={add.isPending} onClick={() => add.mutate()}>
            Add
          </Button>
        </div>

        {list.isPending ? (
          <Skeleton className="h-24" />
        ) : list.isError ? (
          <LoadFailure error={list.error} onRetry={() => list.refetch()} />
        ) : !(list.data ?? []).length ? (
          <p className="text-sm text-muted">No members in this unit yet.</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {(list.data ?? []).map((m) => (
              <li key={m.userId} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate">{m.name}</span>
                    {m.unitRole === "lead" && <Badge tone="brand">Lead</Badge>}
                  </div>
                  <p className="truncate text-xs text-muted">{m.email}</p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={remove.isPending && remove.variables === m.userId}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(m.userId)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

export function TeamLicencesPanel({
  members,
  myRole,
}: {
  members: TeamMember[];
  myRole: Role;
}) {
  const qc = useQueryClient();
  const canManageLicences = hasWorkspacePermission(myRole, "licences.manage");
  const licencesQuery = useQuery({
    queryKey: [...qk.team, "licences"],
    queryFn: () => api.get<LicenceOverview>("/team/licences"),
  });

  const [draftLimits, setDraftLimits] = useState<Partial<Record<LicenceTier, number>>>({});

  const saveCaps = useMutation({
    mutationFn: () => {
      const current = licencesQuery.data?.tiers ?? [];
      const limits: Partial<Record<LicenceTier, number>> = {};
      for (const item of current) {
        limits[item.tier] = draftLimits[item.tier] ?? item.limit;
      }
      return api.put("/team/licences", { limits });
    },
    onSuccess: () => {
      setDraftLimits({});
      qc.invalidateQueries({ queryKey: [...qk.team, "licences"] });
      toast.success("Seat licence caps saved");
    },
    onError: (e) => showError(e),
  });

  const assignTier = useMutation({
    mutationFn: ({ userId, licenceTier }: { userId: string; licenceTier: LicenceTier }) =>
      api.patch(`/team/members/${userId}`, { licenceTier }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.team });
      qc.invalidateQueries({ queryKey: [...qk.team, "licences"] });
      toast.success("Member licence updated");
    },
    onError: (e) => showError(e),
  });

  if (licencesQuery.isPending) {
    return (
      <Card className="p-6" data-testid="team-licences-panel">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="mt-4 h-28" />
      </Card>
    );
  }
  if (licencesQuery.isError) {
    return (
      <Card className="p-6" data-testid="team-licences-panel">
        <LoadFailure block error={licencesQuery.error} onRetry={() => licencesQuery.refetch()} />
      </Card>
    );
  }

  const tiers = licencesQuery.data?.tiers ?? [];

  return (
    <div className="space-y-6" data-testid="team-licences-panel">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {tiers.map((t) => (
          <Card key={t.tier} className="p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">{t.label}</span>
              <Badge tone={t.limit > 0 && t.used >= t.limit ? "warn" : "neutral"}>
                {t.used}{t.limit > 0 ? ` / ${t.limit}` : " active"}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted">{t.description}</p>
          </Card>
        ))}
      </div>

      <UpgradeGate feature="per_seat_licences">
        <Card>
          <div className="flex flex-col gap-2 border-b border-line p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-[15px] font-semibold flex items-center gap-2">
                <IconCrown className="h-4 w-4 text-brand-hover" />
                Licence seat limits
              </h2>
              <p className="mt-1 text-sm text-muted">
                Set per-tier seat caps (0 leaves a tier uncapped inside your workspace seats).
              </p>
            </div>
            {canManageLicences && (
              <Button loading={saveCaps.isPending} onClick={() => saveCaps.mutate()} data-testid="licence-caps-save">
                Save caps
              </Button>
            )}
          </div>
          <ul className="divide-y divide-line">
            {tiers.map((t) => {
              const val = draftLimits[t.tier] ?? t.limit;
              return (
                <li key={t.tier} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <div>
                    <div className="text-sm font-medium">{t.label}</div>
                    <div className="text-xs text-muted">{t.used} currently assigned</div>
                  </div>
                  <Input
                    type="number"
                    min={0}
                    max={50000}
                    disabled={!canManageLicences}
                    aria-label={`${t.label} seat limit`}
                    value={String(val)}
                    onChange={(e) => setDraftLimits((prev) => ({ ...prev, [t.tier]: Math.max(0, Number(e.target.value) || 0) }))}
                    className="w-28"
                  />
                </li>
              );
            })}
          </ul>
        </Card>
      </UpgradeGate>

      <Card>
        <div className="border-b border-line p-5">
          <h2 className="text-[15px] font-semibold">Member licence tiers</h2>
          <p className="mt-1 text-sm text-muted">Assign each workspace member to their licence tier.</p>
        </div>
        <ul className="divide-y divide-line">
          {members.map((m) => (
            <li key={m.userId} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar label={m.name} />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{m.name}</div>
                  <div className="truncate text-xs text-muted">{m.email}</div>
                </div>
              </div>
              <Select
                aria-label={`Licence tier for ${m.name}`}
                disabled={!canManageLicences || assignTier.isPending}
                value={m.licenceTier ?? "standard"}
                onChange={(e) => assignTier.mutate({ userId: m.userId, licenceTier: e.target.value as LicenceTier })}
                className="w-40"
              >
                {LICENCE_TIERS.map((tier) => (
                  <option key={tier} value={tier}>{LICENCE_TIER_META[tier].label}</option>
                ))}
              </Select>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

export function TeamGuestsPanel({ myRole }: { myRole: Role }) {
  const qc = useQueryClient();
  const canManage = hasWorkspacePermission(myRole, "guests.manage_workspace");
  const [selected, setSelected] = useState<string[]>([]);
  const guestsQuery = useQuery({
    queryKey: ["workspace-guests"],
    queryFn: async () => (await api.get<{ guests: WorkspaceGuestItem[] }>("/guests")).guests,
    enabled: canManage,
  });

  const setExpiry = useMutation({
    mutationFn: ({ id, ymd }: { id: string; ymd: string }) =>
      api.patch(`/guests/${id}`, { expiresAt: ymd ? new Date(`${ymd}T23:59:59.000Z`).toISOString() : null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["workspace-guests"] });
      toast.success("Guest expiry updated");
    },
    onError: (e) => showError(e),
  });

  const revokeOne = useMutation({
    mutationFn: (id: string) => api.del(`/guests/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["workspace-guests"] });
      toast.success("Guest access revoked");
    },
    onError: (e) => showError(e),
  });

  const bulkRevoke = useMutation({
    mutationFn: () => api.post("/guests/bulk-revoke", { ids: selected }),
    onSuccess: () => {
      setSelected([]);
      qc.invalidateQueries({ queryKey: ["workspace-guests"] });
      toast.success("Selected guests revoked");
    },
    onError: (e) => showError(e),
  });

  if (!canManage) {
    return (
      <Card className="p-6 text-sm text-muted" data-testid="team-guests-panel">
        Only workspace owners, admins, and security admins can manage workspace guests.
      </Card>
    );
  }
  if (guestsQuery.isPending) {
    return (
      <Card className="p-6" data-testid="team-guests-panel">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="mt-4 h-20" />
      </Card>
    );
  }
  if (guestsQuery.isError) {
    return (
      <Card className="p-6" data-testid="team-guests-panel">
        <LoadFailure block error={guestsQuery.error} onRetry={() => guestsQuery.refetch()} />
      </Card>
    );
  }

  const guests = guestsQuery.data ?? [];

  return (
    <Card data-testid="team-guests-panel">
      <div className="flex flex-col gap-3 border-b border-line p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[15px] font-semibold">Workspace guests</h2>
          <p className="mt-1 text-sm text-muted">
            External collaborators invited across all projects, with optional access expiry and bulk revoke.
          </p>
        </div>
        {selected.length > 0 && (
          <Button
            variant="danger"
            size="sm"
            loading={bulkRevoke.isPending}
            onClick={() => bulkRevoke.mutate()}
            data-testid="guests-bulk-revoke"
          >
            <IconTrash className="h-3.5 w-3.5" />
            Revoke selected ({selected.length})
          </Button>
        )}
      </div>

      {guests.length === 0 ? (
        <EmptyState
          className="py-10"
          icon={<IconUserCheck />}
          title="No active or pending guests"
          body="Guests invited to any project appear here so admins and security admins can review expiry and revoke access."
        />
      ) : (
        <ul className="divide-y divide-line">
          {guests.map((g) => {
            const checked = selected.includes(g.id);
            const ymd = g.expiresAt ? g.expiresAt.slice(0, 10) : "";
            return (
              <li
                key={g.id}
                className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                data-testid="workspace-guest-row"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <input
                    type="checkbox"
                    aria-label={`Select guest ${g.email}`}
                    checked={checked}
                    onChange={() =>
                      setSelected((prev) => (checked ? prev.filter((x) => x !== g.id) : [...prev, g.id]))
                    }
                    className="mt-1 h-4 w-4 accent-[var(--color-brand)]"
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <span className="truncate">{g.name || g.email}</span>
                      <Badge tone={g.expired ? "bad" : g.status === "active" ? "ok" : "warn"}>
                        {g.expired ? "Expired" : g.status}
                      </Badge>
                      {g.projectName && <Badge tone="brand">{g.projectName}</Badge>}
                    </div>
                    <p className="truncate text-xs text-muted">
                      {g.email}
                      {g.lastSeenAt ? `, last seen ${timeAgo(g.lastSeenAt)}` : ", not signed in yet"}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    <span>Expires</span>
                    <Input
                      type="date"
                      value={ymd}
                      aria-label={`Access expiry for ${g.email}`}
                      onChange={(e) => setExpiry.mutate({ id: g.id, ymd: e.target.value })}
                      className="h-8 w-36 text-xs"
                    />
                  </label>
                  <ConfirmButton
                    armedLabel="Revoke?"
                    loading={revokeOne.isPending && revokeOne.variables === g.id}
                    disabled={revokeOne.isPending}
                    onConfirm={() => revokeOne.mutate(g.id)}
                    aria-label={`Revoke guest ${g.email}`}
                  >
                    <IconTrash className="h-3.5 w-3.5" />
                  </ConfirmButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
