import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast } from "sonner";
import { IconArrowRight, IconRefresh, IconTrash } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { timeAgo } from "@/web/lib/format";
import { showError } from "@/web/lib/show-error";
import { Badge, Card } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select } from "@/web/components/ui/input";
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
  status: "active" | "paused" | "error";
  lastSyncedAt: string | null;
  lastError: string | null;
  lastSummary: SyncSummary | null;
}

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

  const [provider, setProvider] = useState<"clickup" | "notion">("clickup");
  const [name, setName] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [token, setToken] = useState("");
  const [targetProjectId, setTargetProjectId] = useState("");
  const [previewData, setPreviewData] = useState<{ connName: string; data: PreviewOut } | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api.create<{ connection: SyncConnection }>("/work-sync", {
        provider,
        name: name.trim(),
        sourceId: sourceId.trim(),
        token: token.trim(),
        targetProjectId: targetProjectId || null,
      }),
    onSuccess: () => {
      toast.success("Sync connection saved");
      setName("");
      setSourceId("");
      setToken("");
      setTargetProjectId("");
      void qc.invalidateQueries({ queryKey: ["work-sync"] });
    },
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

  if (listQ.isError) return null;

  const conns = listQ.data?.connections ?? [];

  return (
    <Section
      id="work-sync"
      title="Live ClickUp and Notion sync"
      description="Connect a ClickUp List or Notion Database directly with an API token. Preview items safely or sync changes on demand without duplicating existing tasks."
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
                    </div>
                    <p className="text-[12.5px] text-muted">
                      Source: <code className="rounded bg-fill px-1">{c.sourceId}</code>
                      {" | "}Token ending <code className="rounded bg-fill px-1">****{c.tokenHint}</code>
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
                      onClick={() => preview.mutate(c)}
                      loading={preview.isPending && preview.variables?.id === c.id}
                      data-testid={`work-sync-preview-${c.id}`}
                    >
                      Preview
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => syncNow.mutate(c)}
                      loading={syncNow.isPending && syncNow.variables?.id === c.id}
                      data-testid={`work-sync-run-${c.id}`}
                    >
                      <IconRefresh className="h-3.5 w-3.5" aria-hidden />Sync now
                    </Button>
                    {c.targetProjectId && (
                      <Link
                        to={`/app/tasks?project=${c.targetProjectId}&view=list`}
                        className="inline-flex min-h-[36px] items-center gap-1 px-2 text-xs font-medium text-brand hover:underline"
                      >
                        Project<IconArrowRight className="h-3.5 w-3.5" aria-hidden />
                      </Link>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${c.name}`}
                      onClick={() => remove.mutate(c.id)}
                      data-testid={`work-sync-del-${c.id}`}
                    >
                      <IconTrash className="h-4 w-4 text-muted" aria-hidden />
                    </Button>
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
              <Select {...props} value={provider} onChange={(e) => setProvider(e.target.value as "clickup" | "notion")}>
                <option value="clickup">ClickUp list</option>
                <option value="notion">Notion database</option>
              </Select>
            )}
          </Field>
          <Field label="Connection name">
            {(props) => <Input {...props} value={name} maxLength={120} placeholder="Product roadmap sync" onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label={provider === "clickup" ? "ClickUp list ID" : "Notion database ID"}>
            {(props) => <Input {...props} value={sourceId} maxLength={80} placeholder={provider === "clickup" ? "901416947608" : "32 hex characters"} onChange={(e) => setSourceId(e.target.value)} />}
          </Field>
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
          <div className="sm:col-span-2">
            <Button
              type="submit"
              size="sm"
              loading={create.isPending}
              disabled={!name.trim() || !sourceId.trim() || token.trim().length < 8}
              data-testid="work-sync-save"
            >
              Connect {provider === "clickup" ? "ClickUp" : "Notion"}
            </Button>
          </div>
        </form>
      </div>
    </Section>
  );
}
