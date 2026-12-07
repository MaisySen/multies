import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { IconDownload, IconKey, IconLock, IconSearch, IconShieldCheck, IconTrash, IconWarning } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { formatBytes, timeAgo } from "@/web/lib/format";
import { qk, useMe, useTeam } from "@/web/lib/queries";
import { Badge, Card, Skeleton, Switch } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { ConfirmButton } from "@/web/components/ui/confirm";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { UpgradeGate } from "@/web/components/upgrade-gate";
import { MailboxPrivacyPanel } from "@/web/components/mailbox-privacy-priv1a";
import { cn } from "@/web/lib/cn";
import {
  COMPLIANCE_SCOPES,
  type ComplianceScope,
  type ComplianceSearchHit,
  type ComplianceSearchRecord,
  type OrphanMailboxItem,
  type WorkspaceDelegationItem,
} from "@/shared/admin-compliance";
import { hasWorkspacePermission, type WorkspaceRole } from "@/shared/roles";

type TabId = "mine" | "admin" | "compliance";

export function DelegationsPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const role = (me.data?.organization?.role ?? "member") as WorkspaceRole;
  const canAdminDelegations = hasWorkspacePermission(role, "delegations.admin");
  const canCompliance = hasWorkspacePermission(role, "security.compliance.search");

  const tabs: { id: TabId; label: string; shown: boolean }[] = [
    { id: "mine", label: "Personal mailboxes", shown: true },
    { id: "admin", label: "Workspace delegations", shown: canAdminDelegations },
    { id: "compliance", label: "Compliance eDiscovery", shown: canCompliance },
  ];
  const rawTab = params.get("tab") as TabId | null;
  const visibleTabs = tabs.filter((t) => t.shown);
  const activeTab: TabId = visibleTabs.find((t) => t.id === rawTab)?.id ?? "mine";
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const selectTab = (id: TabId) => setParams(id === "mine" ? {} : { tab: id }, { replace: true });
  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!visibleTabs.length) return;
    const i = visibleTabs.findIndex((t) => t.id === activeTab);
    const next =
      e.key === "ArrowRight" ? visibleTabs[(i + 1) % visibleTabs.length]
      : e.key === "ArrowLeft" ? visibleTabs[(i - 1 + visibleTabs.length) % visibleTabs.length]
      : e.key === "Home" ? visibleTabs[0]
      : e.key === "End" ? visibleTabs[visibleTabs.length - 1]
      : null;
    if (!next) return;
    e.preventDefault();
    selectTab(next.id);
    tabRefs.current[next.id]?.focus();
  };

  return (
    <div className="space-y-5" data-testid="delegations-page">
      <div>
        <h2 className="text-base font-semibold text-fg">Delegations and Compliance</h2>
        <p className="text-sm text-muted">
          Manage personal mailbox sharing, handle orphaned mailboxes when someone leaves, and run audited Enterprise eDiscovery searches.
        </p>
      </div>

      <div role="tablist" aria-label="Delegations and compliance sections" onKeyDown={onTabKeyDown} className="flex w-full flex-wrap gap-0.5 rounded-lg bg-fill p-0.5 sm:w-fit">
        {visibleTabs.map((t) => (
          <button
            key={t.id}
            ref={(el) => { tabRefs.current[t.id] = el; }}
            id={`delegation-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            aria-controls={`delegation-panel-${t.id}`}
            tabIndex={activeTab === t.id ? 0 : -1}
            onClick={() => selectTab(t.id)}
            data-testid={`delegation-tab-${t.id}`}
            className={cn(
              "min-h-9 rounded-md px-3 py-1.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-11",
              activeTab === t.id ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`delegation-panel-${activeTab}`} aria-labelledby={`delegation-tab-${activeTab}`}>
        {activeTab === "mine" && (
          <Card className="p-5">
            <MailboxPrivacyPanel />
          </Card>
        )}
        {activeTab === "admin" && canAdminDelegations && (
          <UpgradeGate feature="delegation_admin">
            <WorkspaceDelegationsAdminPanel />
          </UpgradeGate>
        )}
        {activeTab === "compliance" && canCompliance && (
          <UpgradeGate feature="compliance_search">
            <ComplianceSearchPanel />
          </UpgradeGate>
        )}
      </div>
    </div>
  );
}

function WorkspaceDelegationsAdminPanel() {
  const qc = useQueryClient();
  const team = useTeam();
  const [assigneeByMailbox, setAssigneeByMailbox] = useState<Record<string, string>>({});

  const q = useQuery({
    queryKey: ["org", "delegations"],
    queryFn: () => api.get<{ delegations: WorkspaceDelegationItem[]; orphans: OrphanMailboxItem[] }>("/org/delegations"),
  });

  const revoke = useMutation({
    mutationFn: (d: { mailboxId: string; userId: string }) =>
      api.del(`/org/delegations/${encodeURIComponent(d.mailboxId)}/${encodeURIComponent(d.userId)}`),
    onSuccess: () => {
      toast.success("Delegation revoked");
      void Promise.all([qc.invalidateQueries({ queryKey: ["org", "delegations"] }), qc.invalidateQueries({ queryKey: qk.mailboxes })]);
    },
    onError: showError,
  });

  const reassign = useMutation({
    mutationFn: (v: { mailboxId: string; mode: "assign_owner" | "convert_shared"; ownerUserId?: string }) =>
      api.post(`/org/delegations/orphans/${encodeURIComponent(v.mailboxId)}/reassign`, {
        mode: v.mode,
        ownerUserId: v.ownerUserId,
      }),
    onSuccess: () => {
      toast.success("Orphan mailbox updated");
      void Promise.all([qc.invalidateQueries({ queryKey: ["org", "delegations"] }), qc.invalidateQueries({ queryKey: qk.mailboxes })]);
    },
    onError: showError,
  });

  if (q.isPending) return <Card className="p-5"><Skeleton className="h-24 w-full" /></Card>;
  if (q.isError) return <LoadFailure error={q.error} onRetry={() => void q.refetch()} block />;

  const activeHumans = (team.data?.members ?? []).filter((m) => m.kind !== "agent");

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <div className="flex items-center gap-2">
          <IconKey className="h-4 w-4 text-brand-hover" />
          <h3 className="text-sm font-semibold">Workspace delegation inventory (metadata only)</h3>
        </div>
        <p className="mt-1 text-xs text-muted">
          Admins see who delegated access to whom and can revoke stale shares without reading private mailbox messages.
        </p>
        {!q.data.delegations.length ? (
          <p className="mt-4 text-xs text-muted">No personal mailbox delegations exist in this workspace.</p>
        ) : (
          <div className="mt-4 divide-y divide-line rounded-lg border border-line text-xs">
            {q.data.delegations.map((d) => (
              <div key={`${d.mailboxId}:${d.delegateUserId}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div>
                  <div className="font-medium text-fg">
                    {d.mailboxAddress} <Badge>{d.level}</Badge> {!d.ownerActive && <Badge tone="warn">Owner departed</Badge>}
                  </div>
                  <div className="text-muted">
                    Owner: {d.ownerEmail ?? "Unknown"} · Delegate: {d.delegateName} ({d.delegateEmail})
                    {d.expiresAt ? ` · Expires ${timeAgo(d.expiresAt)}` : ""}
                  </div>
                </div>
                <ConfirmButton
                  size="sm"
                  variant="secondary"
                  title={`Revoke ${d.delegateEmail} access to ${d.mailboxAddress}?`}
                  armedLabel="Revoke share?"
                  onConfirm={() => revoke.mutate({ mailboxId: d.mailboxId, userId: d.delegateUserId })}
                >
                  <IconTrash className="h-3.5 w-3.5" />
                  Revoke
                </ConfirmButton>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-5">
        <h3 className="text-sm font-semibold">Orphan personal mailboxes</h3>
        <p className="mt-1 text-xs text-muted">Personal mailboxes whose owner left the workspace can be assigned to a new owner or converted into a shared team mailbox.</p>
        {!q.data.orphans.length ? (
          <p className="mt-4 text-xs text-muted">No orphaned personal mailboxes.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {q.data.orphans.map((o) => (
              <div key={o.mailboxId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line p-3 text-xs">
                <div>
                  <div className="font-medium text-fg">{o.address}</div>
                  <div className="text-muted">{formatBytes(o.usedBytes)} · Status: {o.status}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label={`Assign ${o.address} to`}
                    className="w-48"
                    value={assigneeByMailbox[o.mailboxId] ?? ""}
                    onChange={(e) => setAssigneeByMailbox({ ...assigneeByMailbox, [o.mailboxId]: e.target.value })}
                  >
                    <option value="">Select new owner...</option>
                    {activeHumans.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
                  </Select>
                  <Button
                    size="sm"
                    disabled={!assigneeByMailbox[o.mailboxId] || reassign.isPending}
                    onClick={() => reassign.mutate({ mailboxId: o.mailboxId, mode: "assign_owner", ownerUserId: assigneeByMailbox[o.mailboxId] })}
                  >
                    Assign owner
                  </Button>
                  <ConfirmButton
                    size="sm"
                    variant="secondary"
                    title={`Convert ${o.address} to shared team mailbox?`}
                    armedLabel="Make shared?"
                    onConfirm={() => reassign.mutate({ mailboxId: o.mailboxId, mode: "convert_shared" })}
                  >
                    Make shared
                  </ConfirmButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function ComplianceSearchPanel() {
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const [reason, setReason] = useState("");
  const [matterRef, setMatterRef] = useState("");
  const [scopes, setScopes] = useState<ComplianceScope[]>(["mail", "tasks", "docs", "chat"]);
  const [includePersonal, setIncludePersonal] = useState(false);
  const [latest, setLatest] = useState<{ search: ComplianceSearchRecord; hits: ComplianceSearchHit[] } | null>(null);

  const historyQ = useQuery({
    queryKey: ["org", "compliance-searches"],
    queryFn: () => api.get<{ searches: ComplianceSearchRecord[] }>("/org/compliance/searches"),
  });

  const run = useMutation({
    mutationFn: () =>
      api.post<{ search: ComplianceSearchRecord; hits: ComplianceSearchHit[] }>("/org/compliance/search", {
        query,
        reason,
        matterRef: matterRef.trim() || null,
        scopes,
        includePersonal,
        limit: 50,
      }),
    onSuccess: (res) => {
      setLatest(res);
      toast.success(`Compliance search logged (${res.hits.length} matches)`);
      void qc.invalidateQueries({ queryKey: ["org", "compliance-searches"] });
    },
    onError: showError,
  });

  const toggleScope = (s: ComplianceScope) => {
    setScopes(scopes.includes(s) ? (scopes.length > 1 ? scopes.filter((x) => x !== s) : scopes) : [...scopes, s]);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate();
  };

  return (
    <div className="space-y-5">
      <Card className="p-5">
        <div className="flex items-center gap-2">
          <IconShieldCheck className="h-4 w-4 text-brand-hover" />
          <h3 className="text-sm font-semibold">Audited Compliance eDiscovery Search</h3>
        </div>
        <form className="mt-4 space-y-4" onSubmit={onSubmit}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Keywords or sender / subject">{(p) => <Input {...p} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="termination notice or invoice-992" required />}</Field>
            <Field label="Matter / Case reference (optional)">{(p) => <Input {...p} value={matterRef} onChange={(e) => setMatterRef(e.target.value)} placeholder="CASE-2026-104" />}</Field>
          </div>
          <Field label="Documented reason (mandatory, min 10 chars, written to audit log)">
            {(p) => <Textarea {...p} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Legal hold discovery request authorised by General Counsel" required />}
          </Field>
          <div>
            <div className="mb-1.5 text-xs font-medium text-fg">Workspace scopes</div>
            <div className="flex flex-wrap gap-1.5">
              {COMPLIANCE_SCOPES.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => toggleScope(s)}
                  className={cn("rounded-full border px-3 py-1 text-xs capitalize", scopes.includes(s) ? "border-brand bg-brand-soft text-fg" : "border-line text-muted")}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div className="rounded-lg border border-warn/30 bg-warn-soft p-3">
            <Switch
              checked={includePersonal}
              onChange={setIncludePersonal}
              label="Include personal mailboxes and private channels (logs access and notifies affected mailbox owners)"
              showLabel
            />
          </div>
          <Button type="submit" loading={run.isPending} disabled={reason.trim().length < 10 || !query.trim()}>
            <IconSearch className="h-4 w-4" />
            Run audited search
          </Button>
        </form>
      </Card>

      {latest && (
        <Card className="p-5" data-testid="compliance-results">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Results ({latest.hits.length})</h3>
              <p className="text-xs text-muted">Search {latest.search.id} · Notified owners: {latest.search.notifiedOwners.length}</p>
            </div>
            <div className="flex gap-2">
              <a href={`/api/org/compliance/searches/${encodeURIComponent(latest.search.id)}/export?format=csv`} download className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconDownload className="h-3.5 w-3.5" />CSV</a>
              <a href={`/api/org/compliance/searches/${encodeURIComponent(latest.search.id)}/export?format=json`} download className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-3 text-xs font-medium hover:bg-hover"><IconDownload className="h-3.5 w-3.5" />JSON</a>
            </div>
          </div>
          {!latest.hits.length ? (
            <p className="mt-3 text-xs text-muted">No matching items found.</p>
          ) : (
            <div className="mt-3 divide-y divide-line rounded-lg border border-line text-xs">
              {latest.hits.map((h) => (
                <div key={`${h.scope}:${h.id}`} className="p-3">
                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-fg">
                    <Badge>{h.scope}</Badge>
                    {h.personal && <Badge tone="warn"><IconLock className="h-3 w-3" />Personal</Badge>}
                    {h.held && <Badge tone="brand"><IconWarning className="h-3 w-3" />Held</Badge>}
                    <span>{h.title}</span>
                  </div>
                  <div className="mt-0.5 text-muted">{h.sourceLabel} · {timeAgo(h.createdAt)}</div>
                  {h.snippet && <p className="mt-1 line-clamp-2 text-subtle">{h.snippet}</p>}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <Card className="p-5">
        <h3 className="text-sm font-semibold">Compliance search audit log</h3>
        {historyQ.isPending ? (
          <Skeleton className="mt-3 h-20 w-full" />
        ) : historyQ.isError ? (
          <LoadFailure error={historyQ.error} onRetry={() => void historyQ.refetch()} block />
        ) : !historyQ.data.searches.length ? (
          <p className="mt-2 text-xs text-muted">No compliance searches have been run yet.</p>
        ) : (
          <div className="mt-3 divide-y divide-line text-xs">
            {historyQ.data.searches.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <div className="font-medium text-fg">
                    "{s.queryText}" ({s.resultCount} hits) {s.matterRef && <Badge>{s.matterRef}</Badge>}
                  </div>
                  <div className="text-muted">Reason: {s.reason} · By {s.actorEmail} · {timeAgo(s.createdAt)}</div>
                </div>
                <a href={`/api/org/compliance/searches/${encodeURIComponent(s.id)}/export?format=csv`} download className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-xs hover:bg-hover"><IconDownload className="h-3 w-3" />Export CSV</a>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
