import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { Badge, Card, EmptyState, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { ConfirmButton } from "@/web/components/ui/confirm";
import { Input } from "@/web/components/ui/input";
import { IconAgent, IconPause, IconSearch } from "@/web/components/ui/icon";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { tr, useLang } from "@/web/i18n";
import "@/web/i18n/w3/en-admin";

type Kind = "agent" | "agent_member" | "api_key" | "oauth_app" | "flow" | "rule" | "trigger" | "ai_routine" | "work_sync" | "webhook" | "incoming_hook";
type Category = "all" | "agents" | "keys" | "automation" | "triggers" | "webhooks";

interface AiControlItem {
  id: string;
  kind: Kind;
  name: string;
  subtitle: string;
  owner: string | null;
  scope: string;
  lastActionAt: string | null;
  createdAt: string;
  active: boolean;
  pauseMode: "toggle" | "revoke";
  href: string;
}

interface AiControlResponse {
  items: AiControlItem[];
  counts: {
    total: number;
    active: number;
    paused: number;
    agents: number;
    keysAndOauth: number;
    flowsAndRules: number;
    triggers: number;
    webhooks: number;
  };
  canManage: boolean;
}

function kindLabel(kind: Kind): string {
  switch (kind) {
    case "agent": return tr("aicontrol.kind.agent");
    case "agent_member": return tr("aicontrol.kind.agent_member");
    case "api_key": return tr("aicontrol.kind.api_key");
    case "oauth_app": return tr("aicontrol.kind.oauth_app");
    case "flow": return tr("aicontrol.kind.flow");
    case "rule": return tr("aicontrol.kind.rule");
    case "trigger": return tr("aicontrol.kind.trigger");
    case "ai_routine": return tr("aicontrol.kind.ai_routine");
    case "work_sync": return tr("aicontrol.kind.work_sync");
    case "webhook": return tr("aicontrol.kind.webhook");
    case "incoming_hook": return tr("aicontrol.kind.incoming_hook");
  }
}

function categories(): { key: Category; label: string }[] {
  return [
    { key: "all", label: tr("aicontrol.cat.all") },
    { key: "agents", label: tr("aicontrol.cat.agents") },
    { key: "keys", label: tr("aicontrol.cat.keys") },
    { key: "automation", label: tr("aicontrol.cat.automation") },
    { key: "triggers", label: tr("aicontrol.cat.triggers") },
    { key: "webhooks", label: tr("aicontrol.cat.webhooks") },
  ];
}

function matchesCategory(kind: Kind, category: Category): boolean {
  switch (category) {
    case "all": return true;
    case "agents": return kind === "agent" || kind === "agent_member";
    case "keys": return kind === "api_key" || kind === "oauth_app";
    case "automation": return kind === "flow" || kind === "rule" || kind === "ai_routine" || kind === "work_sync";
    case "triggers": return kind === "trigger";
    case "webhooks": return kind === "webhook" || kind === "incoming_hook";
  }
}

/** MPLAT-32: unified AI and automation control inventory with per-item switches and Pause all. */
export function AiControlPage() {
  useLang();
  const qc = useQueryClient();
  const [category, setCategory] = useState<Category>("all");
  const [query, setQuery] = useState("");
  const q = useQuery({ queryKey: ["ai-control"], queryFn: () => api.get<AiControlResponse>("/ai-control") });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["ai-control"] });
    void qc.invalidateQueries({ queryKey: ["agents"] });
    void qc.invalidateQueries({ queryKey: ["api-keys"] });
    void qc.invalidateQueries({ queryKey: ["oauth-grants"] });
  };

  const toggle = useMutation({
    mutationFn: ({ kind, id, active }: { kind: Kind; id: string; active: boolean }) =>
      api.post("/ai-control/toggle", { kind, id, active }),
    onSuccess: refresh,
    onError: (e) => showError(e),
  });

  const pauseAll = useMutation({
    mutationFn: () => api.post<{ paused: { total: number } }>("/ai-control/pause-all", {}),
    onSuccess: (res) => {
      refresh();
      toast.success(res.paused.total ? `Paused ${res.paused.total} active automations` : "Everything pauseable is already paused");
    },
    onError: (e) => showError(e),
  });

  const filtered = useMemo(() => {
    const list = q.data?.items ?? [];
    const term = query.trim().toLowerCase();
    return list.filter((it) => {
      if (!matchesCategory(it.kind, category)) return false;
      if (!term) return true;
      return `${it.name} ${it.subtitle} ${it.owner ?? ""} ${it.scope} ${kindLabel(it.kind)}`.toLowerCase().includes(term);
    });
  }, [q.data?.items, category, query]);

  return (
    <>
      <PageHeader
        title={tr("aicontrol.title")}
        description={tr("aicontrol.description")}
        actions={q.data?.canManage ? (
          <ConfirmButton
            size="sm"
            variant="secondary"
            armedLabel={tr("aicontrol.pause_all_armed")}
            disabled={pauseAll.isPending}
            data-testid="ai-control-pause-all"
            onConfirm={() => pauseAll.mutate()}
          >
            <IconPause className="h-4 w-4" />{tr("aicontrol.pause_all")}
          </ConfirmButton>
        ) : undefined}
      />

      {q.data && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="ai-control-summary">
          <Card className="p-3"><div className="text-xs text-subtle">{tr("aicontrol.stat.total")}</div><div className="mt-1 text-lg font-semibold tabular-nums">{q.data.counts.total}</div></Card>
          <Card className="p-3"><div className="text-xs text-subtle">{tr("aicontrol.stat.active")}</div><div className="mt-1 text-lg font-semibold tabular-nums">{q.data.counts.active}</div></Card>
          <Card className="p-3"><div className="text-xs text-subtle">{tr("aicontrol.stat.paused")}</div><div className="mt-1 text-lg font-semibold tabular-nums">{q.data.counts.paused}</div></Card>
          <Card className="p-3"><div className="text-xs text-subtle">{tr("aicontrol.stat.keys_oauth")}</div><div className="mt-1 text-lg font-semibold tabular-nums">{q.data.counts.keysAndOauth}</div></Card>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label={tr("aicontrol.cats_aria")} className="inline-flex max-w-full overflow-x-auto rounded-lg border border-line bg-surface p-0.5 text-[13px]">
          {categories().map((c) => (
            <button
              key={c.key}
              type="button"
              role="tab"
              aria-selected={category === c.key}
              onClick={() => setCategory(c.key)}
              className={`shrink-0 rounded-md px-3 py-1.5 font-medium transition-colors max-sm:min-h-11 ${category === c.key ? "bg-brand text-brand-fg" : "text-muted hover:text-fg"}`}
            >
              {c.label}
            </button>
          ))}
        </div>
        <label className="relative w-full sm:w-64">
          <span className="sr-only">{tr("aicontrol.search_aria")}</span>
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("aicontrol.search_placeholder")} className="pl-8" data-testid="ai-control-search" />
        </label>
      </div>

      {q.isPending ? (
        <Card className="space-y-3 p-5"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></Card>
      ) : q.isError ? (
        <Card className="p-6"><LoadFailure error={q.error} onRetry={() => q.refetch()} /></Card>
      ) : !filtered.length ? (
        <Card><EmptyState icon={<IconAgent />} title={tr("aicontrol.empty_title")} body={tr("aicontrol.empty_body")} /></Card>
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="ai-control-list">
          {filtered.map((item) => (
            <div key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center gap-3 p-4 sm:flex-nowrap" data-testid={`ai-control-row-${item.kind}`}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={item.href} className="truncate font-medium text-fg hover:underline">{item.name}</Link>
                  <Badge tone="neutral">{kindLabel(item.kind)}</Badge>
                  {item.active ? <Badge tone="ok" dot>{tr("aicontrol.status.active")}</Badge> : <Badge tone="warn" dot>{tr("aicontrol.status.paused")}</Badge>}
                </div>
                <p className="mt-0.5 truncate text-xs text-subtle">
                  {item.subtitle}
                  {item.owner ? ` | Owner: ${item.owner}` : ""}
                  {` | ${item.scope}`}
                  {item.lastActionAt ? ` | Last active ${timeAgo(item.lastActionAt)}` : ""}
                </p>
              </div>
              {q.data.canManage && (
                <div className="shrink-0">
                  {item.pauseMode === "toggle" ? (
                    <Switch
                      checked={item.active}
                      onChange={(next) => toggle.mutate({ kind: item.kind, id: item.id, active: next })}
                      label={`${item.active ? "Pause" : "Resume"} ${item.name}`}
                    />
                  ) : (
                    <ConfirmButton
                      size="sm"
                      variant="ghost"
                      armedLabel={tr("aicontrol.revoke_armed")}
                      onConfirm={() => toggle.mutate({ kind: item.kind, id: item.id, active: false })}
                    >
                      {tr("aicontrol.revoke")}
                    </ConfirmButton>
                  )}
                </div>
              )}
            </div>
          ))}
        </Card>
      )}
    </>
  );
}
