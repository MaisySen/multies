import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast } from "sonner";
import { IconArrowRight, IconEdit, IconRefresh, IconTrash } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { timeAgo } from "@/web/lib/format";
import { showError } from "@/web/lib/show-error";
import { Badge, Card } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { ConfirmButton } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select } from "@/web/components/ui/input";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { useProjects } from "./work/data";
import { Section } from "./settings";

interface SyncSummary {
  fetched: number;
  created: number;
  updated: number;
  skipped: number;
  stopped: null | "daily_cap" | "write_budget";
}

interface SyncConnection {
  id: string;
  provider: "clickup" | "notion";
  name: string;
  sourceId: string;
  targetProjectId: string | null;
  tokenHint: string;
  composioAccountId: string | null;
  syncIntervalMinutes: number;
  status: "active" | "paused" | "error";
  lastSyncedAt: string | null;
  lastError: string | null;
  lastSummary: SyncSummary | null;
}

interface DiscoveredSource {
  id: string;
  name: string;
  group?: string;
}

const SCHEDULE_LABEL: Record<number, string> = {
  0: "Manual only",
  15: "Every 15 min",
  60: "Hourly",
  360: "Every 6 hours",
  1440: "Daily",
};

interface PreviewItem {
  externalId: string;
  title: string;
  statusName: string;
  category: "todo" | "doing" | "done";
  priority: string;
  due: string | null;
  alreadySynced: boolean;
}

interface PreviewOut {
  provider: "clickup" | "notion";
  total: number;
  alreadySynced: number;
  items: PreviewItem[];
}

const PROVIDER_LABEL: Record<"clickup" | "notion", string> = {
  clickup: "ClickUp list",
  notion: "Notion database",
};

const TONE: Record<SyncConnection["status"], "ok" | "neutral" | "bad"> = {
  active: "ok",
  paused: "neutral",
  error: "bad",
};

/** Wave P (Module 13): Direct ClickUp & Notion live API sync management panel inside Settings > Import. */
export function WorkSyncPanel() {
  const qc = useQueryClient();
  const projects = useProjects();
  const listQ = useQuery({
    queryKey: ["work-sync"],
    retry: false,
    queryFn: () => api.get<{ connections: SyncConnection[] }>("/work-sync"),
  });
  const appsQ = useQuery({
    queryKey: ["work-sync-oauth-accounts"],
    retry: false,
    queryFn: async () => {
      const res = await api.get<{ configured: boolean; accounts: { id: string; app: string; appName: string; name?: string | null; status: string }[] }>("/apps/accounts");
      return res.configured ? res.accounts.filter((a) => a.status === "active" && (a.app === "clickup" || a.app === "notion")) : [];
    },
  });

  const [provider, setProvider] = useState<"clickup" | "notion">("clickup");
  const [name, setName] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [token, setToken] = useState("");
  const [composioAccountId, setComposioAccountId] = useState("");
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState(0);
  const [targetProjectId, setTargetProjectId] = useState("");
  const [discovered, setDiscovered] = useState<DiscoveredSource[]>([]);
  const [editingConn, setEditingConn] = useState<SyncConnection | null>(null);
  const [previewData, setPreviewData] = useState<{ connName: string; data: PreviewOut } | null>(null);

  const matchingOauth = (appsQ.data ?? []).filter((a) => a.app === provider);

  const discover = useMutation({
    mutationFn: () =>
      api.post<{ sources: DiscoveredSource[] }>("/work-sync/discover", {
        provider,
        ...(composioAccountId ? { composioAccountId } : { token: token.trim() }),
      }),
    onSuccess: (res) => {
      setDiscovered(res.sources);
      if (!res.sources.length) {
        toast.info("No accessible lists or databases found. Paste the ID directly.");
      } else {
        toast.success(`Found ${res.sources.length} sources`);
        if (!sourceId.trim()) setSourceId(res.sources[0].id);
        if (!name.trim()) setName(res.sources[0].name);
      }
    },
    onError: (e) => showError(e as Error),
  });

  const create = useMutation({
    mutationFn: () =>
      api.create<{ connection: SyncConnection }>("/work-sync", {
        provider,
        name: name.trim(),
        sourceId: sourceId.trim(),
        ...(composioAccountId ? { composioAccountId } : { token: token.trim() }),
        syncIntervalMinutes,
        targetProjectId: targetProjectId || null,
      }),
    onSuccess: () => {
      toast.success("Sync connection saved");
      setName("");
      setSourceId("");
      setToken("");
      setComposioAccountId("");
      setSyncIntervalMinutes(0);
      setTargetProjectId("");
      setDiscovered([]);
      void qc.invalidateQueries({ queryKey: ["work-sync"] });
    },
    onError: (e) => showError(e as Error),
  });

  const testConn = useMutation({
    mutationFn: (conn: SyncConnection) =>
      api.post<{ ok: boolean; count?: number; error?: string }>(`/work-sync/${conn.id}/test`, {}),
    onSuccess: (res) => {
      if (res.ok) toast.success(`Connection works (${res.count ?? 0} items checked on first page)`);
      else toast.error(res.error || "Connection test failed");
      void qc.invalidateQueries({ queryKey: ["work-sync"] });
    },
    onError: (e) => showError(e as Error),
  });

  const toggleStatus = useMutation({
    mutationFn: (conn: SyncConnection) =>
      api.patch<{ connection: SyncConnection }>(`/work-sync/${conn.id}`, {
        status: conn.status === "paused" ? "active" : "paused",
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["work-sync"] }),
    onError: (e) => showError(e as Error),
  });

  const preview = useMutation({
    mutationFn: (conn: SyncConnection) => api.post<PreviewOut>(`/work-sync/${conn.id}/preview`, {}),
    onSuccess: (data, conn) => setPreviewData({ connName: conn.name, data }),
    onError: (e) => showError(e as Error),
  });

  const syncNow = useMutation({
    mutationFn: (conn: SyncConnection) =>
      api.post<{ summary: SyncSummary; projectId?: string; run: { status: string; error: string | null } }>(
        `/work-sync/${conn.id}/sync`,
        {},
      ),
    onSuccess: (res) => {
      if (res.run.status === "error") {
        toast.error(res.run.error || "Sync failed");
      } else {
        toast.success(`Synced: ${res.summary.created} created, ${res.summary.updated} updated`);
      }
      void qc.invalidateQueries({ queryKey: ["work-sync"] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
    },
    onError: (e) => showError(e as Error),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/work-sync/${id}`),
    onSuccess: () => {
      toast.success("Sync connection removed");
      void qc.invalidateQueries({ queryKey: ["work-sync"] });
    },
    onError: (e) => showError(e as Error),
  });

  if (listQ.isError) {
    return (
      <Section
        id="work-sync"
        title="Live ClickUp and Notion sync"
        description="Connect a ClickUp List or Notion Database with a connected account or API token. Preview items safely, run syncs on a schedule, or trigger them on demand without duplicating existing tasks."
      >
        <LoadFailure block error={listQ.error} onRetry={() => listQ.refetch()} />
      </Section>
    );
  }

  const conns = listQ.data?.connections ?? [];
  const hasAuth = Boolean(composioAccountId || token.trim().length >= 8);

  return (
    <Section
      id="work-sync"
      title="Live ClickUp and Notion sync"
      description="Connect a ClickUp List or Notion Database with a connected account or API token. Preview items safely, run syncs on a schedule, or trigger them on demand without duplicating existing tasks."
    >
      <div className="space-y-4">
        {conns.length > 0 && (
          <div className="space-y-3" data-testid="work-sync-list">
            {conns.map((c) => (
              <Card key={c.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[15px]">{c.name}</span>
                      <Badge tone={TONE[c.status]} dot>{c.status}</Badge>
                      <Badge tone="neutral">{PROVIDER_LABEL[c.provider]}</Badge>
                      {c.syncIntervalMinutes > 0 && <Badge tone="neutral">{SCHEDULE_LABEL[c.syncIntervalMinutes] ?? `Every ${c.syncIntervalMinutes}m`}</Badge>}
                    </div>
                    <p className="text-[12.5px] text-muted">
                      Source: <code className="rounded bg-fill px-1">{c.sourceId}</code>
                      {" | "}
                      {c.composioAccountId ? "Connected via OAuth" : <>Token ending <code className="rounded bg-fill px-1">****{c.tokenHint}</code></>}
                      {c.lastSyncedAt ? ` | Last synced ${timeAgo(c.lastSyncedAt)}` : " | Not synced yet"}
                    </p>
                    {c.lastSummary && (
                      <p className="text-[12.5px] text-muted">
                        Last run: {c.lastSummary.created} created, {c.lastSummary.updated} updated, {c.lastSummary.skipped} unchanged
                      </p>
                    )}
                    {c.lastError && <p className="text-[12.5px] text-bad">{c.lastError}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => testConn.mutate(c)}
                      loading={testConn.isPending && testConn.variables?.id === c.id}
                      data-testid={`work-sync-test-${c.id}`}
                    >
                      Test
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => preview.mutate(c)}
                      loading={preview.isPending && preview.variables?.id === c.id}
                      data-testid={`work-sync-preview-${c.id}`}
                    >
                      Preview
                    </Button>
                    <Button
                      size="sm"
                      disabled={c.status === "paused"}
                      onClick={() => syncNow.mutate(c)}
                      loading={syncNow.isPending && syncNow.variables?.id === c.id}
                      data-testid={`work-sync-run-${c.id}`}
                    >
                      <IconRefresh className="h-3.5 w-3.5" aria-hidden />Sync now
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={toggleStatus.isPending}
                      loading={toggleStatus.isPending && toggleStatus.variables?.id === c.id}
                      onClick={() => toggleStatus.mutate(c)}
                    >
                      {c.status === "paused" ? "Resume" : "Pause"}
                    </Button>
                    <Button size="sm" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setEditingConn(c)}>
                      <IconEdit className="h-4 w-4 text-muted" aria-hidden />
                    </Button>
                    {c.targetProjectId && (
                      <Link
                        to={`/app/tasks?project=${c.targetProjectId}&view=list`}
                        className="inline-flex min-h-[36px] items-center gap-1 px-2 text-xs font-medium text-brand hover:underline"
                      >
                        Project<IconArrowRight className="h-3.5 w-3.5" aria-hidden />
                      </Link>
                    )}
                    <ConfirmButton
                      size="sm"
                      variant="ghost"
                      armedLabel="Remove?"
                      aria-label={`Remove ${c.name}`}
                      onConfirm={() => void remove.mutateAsync(c.id)}
                      data-testid={`work-sync-del-${c.id}`}
                    >
                      <IconTrash className="h-4 w-4 text-muted" aria-hidden />
                    </ConfirmButton>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}

        {previewData && (
          <Card className="p-4" data-testid="work-sync-preview-card">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-sm font-medium">
                Preview for {previewData.connName}: {previewData.data.total} items ({previewData.data.alreadySynced} already synced)
              </p>
              <Button size="sm" variant="ghost" onClick={() => setPreviewData(null)}>Close</Button>
            </div>
            <div className="max-h-56 overflow-y-auto rounded-lg border border-line">
              <table className="w-full text-left text-xs">
                <thead className="bg-fill/70 text-muted">
                  <tr>
                    <th className="px-3 py-2">Title</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Priority</th>
                    <th className="px-3 py-2">State</th>
                  </tr>
                </thead>
                <tbody>
                  {previewData.data.items.map((it) => (
                    <tr key={it.externalId} className="border-t border-line">
                      <td className="px-3 py-1.5 font-medium">{it.title}</td>
                      <td className="px-3 py-1.5 text-muted">{it.statusName}</td>
                      <td className="px-3 py-1.5 text-muted">{it.priority}</td>
                      <td className="px-3 py-1.5">
                        <Badge tone={it.alreadySynced ? "neutral" : "brand"}>
                          {it.alreadySynced ? "Synced" : "New"}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        <form
          className="grid gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
          data-testid="work-sync-form"
        >
          <Field label="Provider">
            {(props) => (
              <Select
                {...props}
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value as "clickup" | "notion");
                  setComposioAccountId("");
                  setDiscovered([]);
                }}
              >
                <option value="clickup">ClickUp list</option>
                <option value="notion">Notion database</option>
              </Select>
            )}
          </Field>
          <Field label="Connection name">
            {(props) => <Input {...props} value={name} maxLength={120} placeholder="Product roadmap sync" onChange={(e) => setName(e.target.value)} />}
          </Field>
          {matchingOauth.length > 0 && (
            <div className="sm:col-span-2">
              <Field label={`Connected ${provider === "clickup" ? "ClickUp" : "Notion"} account (OAuth)`}>
                {(props) => (
                  <Select {...props} value={composioAccountId} onChange={(e) => setComposioAccountId(e.target.value)}>
                    <option value="">Use an API token instead</option>
                    {matchingOauth.map((a) => (
                      <option key={a.id} value={a.id}>{a.appName}{a.name ? ` (${a.name})` : ""}</option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          )}
          {!composioAccountId && (
            <div className="sm:col-span-2">
              <Field label={provider === "clickup" ? "ClickUp API token" : "Notion integration secret"}>
                {(props) => (
                  <Input
                    {...props}
                    type="password"
                    value={token}
                    maxLength={400}
                    placeholder="Stored encrypted; only the last 4 characters are shown after saving"
                    onChange={(e) => setToken(e.target.value)}
                  />
                )}
              </Field>
            </div>
          )}
          <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
            <div className="min-w-[200px] flex-1">
              <Field label={provider === "clickup" ? "ClickUp list ID" : "Notion database ID"}>
                {(props) => <Input {...props} value={sourceId} maxLength={80} placeholder={provider === "clickup" ? "901416947608" : "32 hex characters"} onChange={(e) => setSourceId(e.target.value)} />}
              </Field>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!hasAuth}
              loading={discover.isPending}
              onClick={() => discover.mutate()}
              data-testid="work-sync-discover"
            >
              Discover sources
            </Button>
          </div>
          {discovered.length > 0 && (
            <div className="sm:col-span-2">
              <Field label={provider === "clickup" ? "Pick discovered ClickUp list" : "Pick discovered Notion database"}>
                {(props) => (
                  <Select
                    {...props}
                    value={sourceId}
                    onChange={(e) => {
                      const picked = discovered.find((d) => d.id === e.target.value);
                      setSourceId(e.target.value);
                      if (picked && !name.trim()) setName(picked.name);
                    }}
                  >
                    <option value="">Choose a source</option>
                    {discovered.map((d) => (
                      <option key={d.id} value={d.id}>{d.group ? `${d.group} - ${d.name}` : d.name}</option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          )}
          <Field label="Target project">
            {(props) => (
              <Select {...props} value={targetProjectId} onChange={(e) => setTargetProjectId(e.target.value)}>
                <option value="">Create new project</option>
                {projects.data?.filter((x) => !x.archived).map((x) => (
                  <option key={x.id} value={x.id}>{x.name}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Auto-sync schedule">
            {(props) => (
              <Select {...props} value={String(syncIntervalMinutes)} onChange={(e) => setSyncIntervalMinutes(Number(e.target.value))}>
                <option value="0">Manual only</option>
                <option value="15">Every 15 min</option>
                <option value="60">Hourly</option>
                <option value="360">Every 6 hours</option>
                <option value="1440">Daily</option>
              </Select>
            )}
          </Field>
          <div className="sm:col-span-2">
            <Button
              type="submit"
              size="sm"
              loading={create.isPending}
              disabled={!name.trim() || !sourceId.trim() || !hasAuth}
              data-testid="work-sync-save"
            >
              Connect {provider === "clickup" ? "ClickUp" : "Notion"}
            </Button>
          </div>
        </form>
      </div>
      {editingConn && (
        <EditWorkSyncDialog
          connection={editingConn}
          projects={projects.data?.filter((x) => !x.archived) ?? []}
          onClose={() => setEditingConn(null)}
          onSaved={() => void qc.invalidateQueries({ queryKey: ["work-sync"] })}
        />
      )}
    </Section>
  );
}

function EditWorkSyncDialog({
  connection,
  projects,
  onClose,
  onSaved,
}: {
  connection: SyncConnection;
  projects: { id: string; name: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(connection.name);
  const [sourceId, setSourceId] = useState(connection.sourceId);
  const [targetProjectId, setTargetProjectId] = useState(connection.targetProjectId ?? "");
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState(connection.syncIntervalMinutes ?? 0);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.patch(`/work-sync/${connection.id}`, {
        name: name.trim(),
        sourceId: sourceId.trim(),
        targetProjectId: targetProjectId || null,
        syncIntervalMinutes,
        ...(token.trim().length >= 8 ? { token: token.trim() } : {}),
      });
      toast.success("Sync connection updated");
      onSaved();
      onClose();
    } catch (err) {
      showError(err as Error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Edit ${connection.name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="edit-wsy-form" disabled={busy}>{busy ? "Saving..." : "Save changes"}</Button></>}
    >
      <form id="edit-wsy-form" onSubmit={submit} className="space-y-4">
        <Field label="Connection name">{(p) => <Input {...p} required value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label={connection.provider === "clickup" ? "ClickUp list ID" : "Notion database ID"}>{(p) => <Input {...p} required value={sourceId} maxLength={80} onChange={(e) => setSourceId(e.target.value)} />}</Field>
        <Field label="Target project">
          {(p) => (
            <Select {...p} value={targetProjectId} onChange={(e) => setTargetProjectId(e.target.value)}>
              <option value="">Create new project</option>
              {projects.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Auto-sync schedule">
          {(p) => (
            <Select {...p} value={String(syncIntervalMinutes)} onChange={(e) => setSyncIntervalMinutes(Number(e.target.value))}>
              <option value="0">Manual only</option>
              <option value="15">Every 15 min</option>
              <option value="60">Hourly</option>
              <option value="360">Every 6 hours</option>
              <option value="1440">Daily</option>
            </Select>
          )}
        </Field>
        <Field label="Replace API token (optional)">{(p) => <Input {...p} type="password" value={token} maxLength={400} placeholder="Leave blank to keep existing credentials" onChange={(e) => setToken(e.target.value)} />}</Field>
      </form>
    </Dialog>
  );
}
