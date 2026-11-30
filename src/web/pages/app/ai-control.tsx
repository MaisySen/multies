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

type Kind = "agent" | "agent_member" | "api_key" | "oauth_app" | "flow" | "rule" | "trigger" | "webhook" | "incoming_hook";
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

const KIND_LABEL: Record<Kind, string> = {
  agent: "Agent inbox",
  agent_member: "Agent member",
  api_key: "API key",
  oauth_app: "OAuth app",
  flow: "Flow",
  rule: "Rule",
  trigger: "Trigger",
  webhook: "Webhook",
  incoming_hook: "Incoming hook",
};

const CATEGORIES: { key: Category; label: string }[] = [
  { key: "all", label: "All" },
  { key: "agents", label: "Agents" },
  { key: "keys", label: "Keys and OAuth" },
  { key: "automation", label: "Flows and rules" },
  { key: "triggers", label: "Triggers" },
  { key: "webhooks", label: "Webhooks" },
];

function matchesCategory(kind: Kind, category: Category): boolean {
  switch (category) {
    case "all": return true;
    case "agents": return kind === "agent" || kind === "agent_member";
    case "keys": return kind === "api_key" || kind === "oauth_app";
    case "automation": return kind === "flow" || kind === "rule";
    case "triggers": return kind === "trigger";
    case "webhooks": return kind === "webhook" || kind === "incoming_hook";
  }
}

/** MPLAT-32: unified AI and automation control inventory with per-item switches and Pause all. */
export function AiControlPage() {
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
      return `${it.name} ${it.subtitle} ${it.owner ?? ""} ${it.scope} ${KIND_LABEL[it.kind]}`.toLowerCase().includes(term);
    });
  }, [q.data?.items, category, query]);

  return (
    <>
      <PageHeader
        title="AI and automation"
        description="Every agent, API key, connected AI app, flow, rule, trigger and webhook in one place."
        actions={q.data?.canManage ? (
          <ConfirmButton
            size="sm"
            variant="secondary"
            armedLabel="Confirm pause all"
            disabled={pauseAll.isPending}
            data-testid="ai-control-pause-all"
            onConfirm={() => pauseAll.mutate()}
          >
            <IconPause className="h-4 w-4" />Pause all
          </ConfirmButton>
        ) : undefined}
      />

      {q.data && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="ai-control-summary">
          <Card className="p-3"><div className="text-xs text-subtle">Total</div><div className="mt-1 text-lg font-semibold tabular-nums">{q.data.counts.total}</div></Card>
          <Card className="p-3"><div className="text-xs text-subtle">Active</div><div className="mt-1 text-lg font-semibold tabular-nums">{q.data.counts.active}</div></Card>
          <Card className="p-3"><div className="text-xs text-subtle">Paused</div><div className="mt-1 text-lg font-semibold tabular-nums">{q.data.counts.paused}</div></Card>
          <Card className="p-3"><div className="text-xs text-subtle">Keys and OAuth</div><div className="mt-1 text-lg font-semibold tabular-nums">{q.data.counts.keysAndOauth}</div></Card>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="AI and automation categories" className="inline-flex max-w-full overflow-x-auto rounded-lg border border-line bg-surface p-0.5 text-[13px]">
          {CATEGORIES.map((c) => (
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
          <span className="sr-only">Filter AI and automation</span>
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, owner or scope" className="pl-8" data-testid="ai-control-search" />
        </label>
      </div>

      {q.isPending ? (
        <Card className="space-y-3 p-5"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></Card>
      ) : q.isError ? (
        <Card className="p-6"><LoadFailure error={q.error} onRetry={() => q.refetch()} /></Card>
      ) : !filtered.length ? (
        <Card><EmptyState icon={<IconAgent />} title="Nothing matching here" body="No agents, keys, flows, triggers or webhooks match this filter yet." /></Card>
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="ai-control-list">
          {filtered.map((item) => (
            <div key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center gap-3 p-4 sm:flex-nowrap" data-testid={`ai-control-row-${item.kind}`}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={item.href} className="truncate font-medium text-fg hover:underline">{item.name}</Link>
                  <Badge tone="neutral">{KIND_LABEL[item.kind]}</Badge>
                  {item.active ? <Badge tone="ok" dot>Active</Badge> : <Badge tone="warn" dot>Paused</Badge>}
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
                      armedLabel="Tap again to revoke"
                      onConfirm={() => toggle.mutate({ kind: item.kind, id: item.id, active: false })}
                    >
                      Revoke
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
