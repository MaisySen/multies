/**
 * Workspace AI Memory Tab (Workspace vs Personal scope, provenance, expiry, suggestions).
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { quickRetry } from "@/web/lib/quick-retry-pol1";
import { Button } from "@/web/components/ui/button";
import { useDialogs } from "@/web/components/ui/confirm";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Card, EmptyState, Skeleton } from "@/web/components/ui/misc";
import { IconSparkle } from "@/web/components/ui/icon";
import { LoadError } from "@/web/components/load-error-t1g";
import { TEAMAI_CAPS } from "@/shared/teamai-td8";
import type { MemoryEntry, TeamAiState } from "./types";

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function endOfLocalDayIso(dateStr: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

interface MemoryRollup {
  id: string;
  scope: "workspace" | "personal";
  tier: "daily" | "weekly" | "profile";
  periodKey: string;
  summary: string;
  sourceCount: number;
  updatedAt: string;
}

export function WorkspaceAiMemoryTab({ s }: { s: TeamAiState }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["team-ai", "memory"], queryFn: () => api.get<{ memory: MemoryEntry[] }>("/team-ai/memory"), ...quickRetry });
  const rollupsQ = useQuery({ queryKey: ["team-ai", "memory-rollups"], queryFn: () => api.get<{ rollups: MemoryRollup[] }>("/team-ai/memory/rollups"), ...quickRetry });
  const rebuildRollups = useMutation({
    mutationFn: () => api.post<{ updated: number }>("/team-ai/memory/rollup", {}),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["team-ai", "memory-rollups"] });
      toast.success("Memory summary updated");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const [text, setText] = useState("");
  const [scope, setScope] = useState<"workspace" | "personal">("personal");
  const [filterScope, setFilterScope] = useState<"all" | "workspace" | "personal">("all");
  const [expiresAt, setExpiresAt] = useState("");
  const minExpiryDate = localToday();
  const { confirm, prompt, dialogs } = useDialogs();

  const refresh = async () => {
    await Promise.all(["memory", "memory-rollups"].map((key) => qc.invalidateQueries({ queryKey: ["team-ai", key] })));
  };

  const downloadNotes = useMutation({
    mutationFn: async () => {
      // Re-check access and expiry at click time. Never export the cached list or rollups.
      const { memory } = await api.get<{ memory: MemoryEntry[] }>("/team-ai/memory");
      const now = Date.now();
      const notes = memory
        .filter((m) => m.scope === "personal" && m.mine && m.status === "active"
          && (!m.expiresAt || Date.parse(m.expiresAt) > now))
        .map(({ text, createdAt, updatedAt, expiresAt }) => ({
          text, createdAt, updatedAt, expiresAt: expiresAt ?? null,
        }));
      if (!notes.length) {
        toast.info("You have no active personal notes to download.");
        return;
      }
      const blob = new Blob([JSON.stringify({ version: 1, notes }, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "maisy-personal-memory.json";
      document.body.append(link);
      try { link.click(); } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const add = useMutation({
    mutationFn: () => {
      const expiresAtIso = expiresAt ? endOfLocalDayIso(expiresAt) : undefined;
      return api.create<MemoryEntry>("/team-ai/memory", {
        text,
        scope,
        ...(expiresAtIso ? { expiresAt: expiresAtIso } : {}),
      });
    },
    onSuccess: async (m) => {
      setText("");
      setScope("personal");
      setExpiresAt("");
      document.querySelector<HTMLElement>("[data-testid='memory-input']")?.focus();
      await refresh();
      toast.success(m.status === "active" ? "Memory added" : "Suggestion submitted to admins");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); await refresh(); toast.success(msg); } catch (e) { toast.error(errorMessage(e)); }
  };

  const edit = async (m: MemoryEntry) => {
    const v = await prompt({ title: "Edit memory note", label: "Note", initial: m.text, multiline: true, confirmLabel: "Save" });
    if (v !== null) await act(() => api.patch(`/team-ai/memory/${encodeURIComponent(m.id)}`, { text: v }), "Memory updated");
  };

  const remove = async (m: MemoryEntry) => {
    if (!(await confirm({ title: "Delete this memory note?", description: "Workspace AI will stop using it immediately.", confirmLabel: "Delete", tone: "danger" }))) return;
    await act(() => api.del(`/team-ai/memory/${encodeURIComponent(m.id)}`), "Memory deleted");
  };

  const items = (q.data?.memory ?? []).filter((m) => {
    if (filterScope === "all") return true;
    return (m.scope ?? "workspace") === filterScope;
  });

  return (
    <section aria-label="Memory" className="space-y-4">
      <Card className="p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim().length < 3) return;
            if (expiresAt && expiresAt < minExpiryDate) {
              toast.error("Expiry date cannot be in the past.");
              return;
            }
            add.mutate();
          }}
          className="space-y-3"
        >
          <Field
            label={scope === "personal" ? "Personal memory (visible only to you)" : s.isAdmin ? "Workspace memory note" : "Suggest a workspace memory note"}
            hint={scope === "personal" ? "Maisy can use this note in your workspace chats when memory is on." : "Active notes can guide answers and routines for your team."}
          >
            {(x) => (
              <Textarea
                {...x}
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={TEAMAI_CAPS.memoryChars}
                rows={2}
                data-testid="memory-input"
                placeholder={scope === "personal" ? "Start my updates with the next decision." : "Release freezes happen every Thursday at 17:00 AEST."}
              />
            )}
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Memory scope" value={scope} onChange={(e) => setScope(e.target.value as "workspace" | "personal")} className="max-w-[12rem]">
              <option value="workspace">{s.isAdmin ? "Workspace (shared)" : "Workspace (suggest)"}</option>
              <option value="personal">Personal (only me)</option>
            </Select>
            <Input
              type="date"
              aria-label="Optional expiry date"
              min={minExpiryDate}
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className="max-w-[11rem]"
            />
            <span className="flex-1 text-right text-[12px] text-muted">{text.length} / {TEAMAI_CAPS.memoryChars}</span>
            <Button type="submit" size="sm" loading={add.isPending} disabled={text.trim().length < 3} data-testid="memory-add">
              {scope === "personal" || s.isAdmin ? "Save note" : "Suggest"}
            </Button>
          </div>
        </form>
      </Card>

      <div className="flex flex-wrap items-center gap-1.5">
        {(["all", "workspace", "personal"] as const).map((f) => (
          <Button key={f} type="button" aria-pressed={filterScope === f} className="max-sm:min-h-11" size="sm" variant={filterScope === f ? "secondary" : "ghost"} onClick={() => setFilterScope(f)}>
            {f === "all" ? "All memory" : f === "workspace" ? "Workspace" : "Personal"}
          </Button>
        ))}
        <Button
          type="button" size="sm" variant="ghost" className="ml-auto max-sm:min-h-11"
          loading={downloadNotes.isPending} onClick={() => downloadNotes.mutate()} data-testid="download-memory"
        >
          Download my personal notes
        </Button>
      </div>

      <Card className="p-4" data-testid="memory-rollups-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-fg">Composed Memory Tiers</h3>
            <p className="text-[12px] text-muted">Daily, weekly, and long-lived profile summaries separated between shared workspace items and private personal notes.</p>
          </div>
          <Button size="sm" variant="secondary" loading={rebuildRollups.isPending} onClick={() => rebuildRollups.mutate()} data-testid="memory-rollup-refresh">
            Refresh tiers
          </Button>
        </div>
        {(rollupsQ.data?.rollups ?? []).filter((r) => filterScope === "all" || r.scope === filterScope).length > 0 ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {(rollupsQ.data?.rollups ?? []).filter((r) => filterScope === "all" || r.scope === filterScope).map((r) => (
              <div key={r.id} className="rounded-lg border border-line bg-fill/40 p-3 text-[12.5px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={r.scope === "personal" ? "brand" : "neutral"}>{r.scope}</Badge>
                  <Badge tone="neutral">{r.tier}</Badge>
                  <span className="font-mono text-[11px] text-subtle">{r.periodKey}</span>
                  <span className="ml-auto text-[11px] text-subtle">{r.sourceCount} items</span>
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-fg">{r.summary}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-[12px] text-subtle">Click Refresh tiers to compose daily, weekly, and profile summaries.</p>
        )}
      </Card>

      {q.isError && !q.data ? (
        <LoadError onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <div className="space-y-2"><Skeleton className="h-16 rounded-xl" /><Skeleton className="h-16 rounded-xl" /></div>
      ) : !items.length ? (
        <EmptyState icon={<IconSparkle />} title="No memory notes yet" body="Add workspace conventions or personal preferences that Workspace AI should always remember." />
      ) : (
        <ul className="space-y-2" data-testid="memory-list">
          {items.map((m) => {
            const isPersonal = m.scope === "personal";
            const canEdit = isPersonal ? m.mine : s.isAdmin;
            const canDelete = canEdit || m.mine;
            return (
              <li key={m.id}>
                <Card className="p-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={isPersonal ? "brand" : "neutral"}>{isPersonal ? "Personal" : "Workspace"}</Badge>
                        {m.status === "suggested" && <Badge tone="warn">Pending approval</Badge>}
                        {m.expiresAt && <Badge tone="neutral">Expires {new Date(m.expiresAt).toLocaleDateString()}</Badge>}
                        {m.sourceTitle && <span className="text-[11.5px] text-subtle">Source: {m.sourceTitle}</span>}
                      </div>
                      <p className="whitespace-pre-wrap break-words text-[13.5px] text-fg">{m.text}</p>
                      <p className="text-[11.5px] text-subtle">Added by {m.createdByName} on {new Date(m.createdAt).toLocaleDateString()}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1">
                      {s.isAdmin && m.status === "suggested" && (
                        <Button size="sm" variant="secondary" onClick={() => void act(() => api.post(`/team-ai/memory/${encodeURIComponent(m.id)}/accept`), "Suggestion approved")}>
                          Approve
                        </Button>
                      )}
                      {canEdit && <Button size="sm" variant="ghost" onClick={() => void edit(m)}>Edit</Button>}
                      {canDelete && <Button size="sm" variant="ghost" onClick={() => void remove(m)}>Delete</Button>}
                    </div>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      {dialogs}
    </section>
  );
}
