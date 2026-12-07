import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconAgent, IconBook, IconCheck, IconKey, IconPlus, IconSend, IconTrash, IconWebhook, IconWrench } from "@/web/components/ui/icon";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { useMe } from "@/web/lib/queries";
import { isWorkspaceAdminRole } from "@/shared/roles";
import { CopyButton, EmptyState, Skeleton, Switch } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select } from "@/web/components/ui/input";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { shortDate, timeAgo } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import { Section } from "./settings";

interface ApiKey { id: string; name: string; prefix: string; scope: string; showOnlyUsableTools?: boolean; scopeChips?: string[]; agentId?: string | null; lastUsedAt: string | null; expiresAt?: string | null; createdAt: string; /** Wave 1 review V6: its maker left; it acts as a member. */ makerLeft?: boolean }

/** Round 2: the end dates a new key can have. "" keeps the old behaviour: the key never ends. */
const EXPIRY_CHOICES = [["", "Never"], ["30", "In 30 days"], ["90", "In 90 days"], ["365", "In 1 year"]] as const;
interface Endpoint { id: string; url: string; description: string | null; events: string[]; enabled: boolean; disabledReason?: string | null; createdAt: string }
interface Delivery { id: string; eventType: string; status: "pending" | "delivered" | "failed"; attempts: number; responseStatus: number | null; lastError: string | null; createdAt: string }

export function DeveloperSettings() {
  const me = useMe();
  if (me.isPending) return <Skeleton className="h-40 rounded-2xl" />;
  if (me.isError) return <LoadFailure error={me.error} onRetry={() => void me.refetch()} block />;
  if (!isWorkspaceAdminRole(me.data?.organization?.role)) {
    return (
      <div className="space-y-6">
        <ConnectedApps />
        <p className="text-sm text-muted">API keys and webhooks are managed by workspace admins.</p>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {/* R39 premium pass 4: the two ways in as tappable tiles instead of a grey strip. */}
      <div className="grid gap-3 sm:grid-cols-2" data-testid="developer-tiles">
        {([
          ["/api/v1/reference", "REST API", "Domains, mailboxes, aliases, mail and the work suite, with an OpenAPI spec.", <IconBook key="b" />],
          ["/developers/mcp", "MCP tools", "Every tool an agent can call, with real example results.", <IconAgent key="a" />],
          // Tools P2: the document tools API (scope tools:read, tools:run), documented in docs/api.md.
          ["/docs/api.md", "Document tools API", "Compress, convert, OCR and protect files, or run a saved workflow, with curl examples.", <IconWrench key="w" />],
        ] as const).map(([href, title, body, icon]) => (
          <a key={href} href={href} target="_blank" rel="noreferrer"
            className="group flex items-start gap-3 rounded-xl border border-line bg-surface p-4 shadow-card transition-[transform,box-shadow] duration-150 hover:-translate-y-px hover:shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand motion-reduce:transition-none motion-reduce:hover:translate-y-0">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[11px] bg-brand-soft text-brand-hover [&_svg]:h-5 [&_svg]:w-5" aria-hidden>{icon}</span>
            <span className="min-w-0">
              <span className="block text-[14.5px] font-semibold">{title}<span className="ml-1 text-subtle transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden>{"\u203A"}</span></span>
              <span className="mt-0.5 block text-[12.5px] leading-relaxed text-muted">{body}</span>
            </span>
          </a>
        ))}
      </div>
      <ConnectedApps />
      <ApiKeys />
      <Webhooks />
    </div>
  );
}

interface ScopeExtra { scope: string; label: string }
interface ScopeArea { area: string; label: string; read: string; write: string; readLabel: string; writeLabel: string; note: string; extra?: ScopeExtra[] }
type Preset = "full" | "read" | "custom";

/** R36: the stored value for a picked preset or list ("full" and "read" stay presets, so old keys are unchanged). */
const scopeValue = (preset: Preset, picked: string[]) => (preset === "custom" ? picked : preset);
const presetOf = (scope: string): { preset: Preset; picked: string[] } => (scope === "full" || scope === "read" ? { preset: scope, picked: [] } : { preset: "custom", picked: scope.split(/\s+/).filter(Boolean) });

function ScopeChips({ chips }: { chips: string[] }) {
  return <>{chips.map((c) => <span key={c} data-testid="scope-chip" className={cn("rounded-full border px-2 py-0.5 text-[11px]", c === "Full access" ? "border-brand/40 bg-brand-soft text-brand-hover" : "border-line text-muted")}>{c}</span>)}</>;
}

/** R36: presets plus a checkbox per area and level. Picking write also picks read. */
function ScopePicker({ preset, picked, onChange }: { preset: Preset; picked: string[]; onChange: (preset: Preset, picked: string[]) => void }) {
  const areas = useQuery({ queryKey: ["api-scopes"], queryFn: async () => (await api.get<{ areas: ScopeArea[] }>("/developer/scopes")).areas, staleTime: Infinity });
  const set = new Set(picked);
  const toggle = (a: ScopeArea, level: "read" | "write" | string, on: boolean) => {
    const next = new Set(set);
    if (level === "write") { if (on) { next.add(a.write); next.add(a.read); } else next.delete(a.write); }
    else if (level === "read") {
      if (on) next.add(a.read);
      else { next.delete(a.read); next.delete(a.write); for (const ex of a.extra ?? []) next.delete(ex.scope); }
    } else {
      if (on) { next.add(level); next.add(a.read); } else next.delete(level);
    }
    onChange("custom", [...next]);
  };
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-[13px] font-medium">Access</legend>
      <div role="radiogroup" aria-label="Access preset" className="grid grid-cols-3 gap-1 rounded-lg bg-fill p-0.5 text-sm">
        {([["full", "Full access"], ["read", "Read only"], ["custom", "Choose areas"]] as const).map(([id, label]) => (
          <button key={id} type="button" role="radio" aria-checked={preset === id} onClick={() => onChange(id, id === "custom" && !picked.length ? ["tasks:read"] : picked)}
            className={cn("min-h-9 rounded-md px-2 py-1.5 transition-colors", preset === id ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg")}>{label}</button>
        ))}
      </div>
      <p className="mt-2 text-xs text-subtle">{preset === "full" ? "Everything a workspace admin can do through the API and MCP." : preset === "read" ? "Reads every area. Any change or send is refused." : "Only the areas you tick. Calls outside them get insufficient_scope."}</p>
      {preset === "custom" ? (
        <div className="mt-3 divide-y divide-line overflow-hidden rounded-xl border border-line">
          {areas.isPending ? <Skeleton className="h-40" /> : areas.isError ? (
            <div className="p-3"><LoadFailure error={areas.error} onRetry={() => void areas.refetch()} /></div>
          ) : (areas.data ?? []).map((a) => (
            <div key={a.area} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5">
              <div className="min-w-0 basis-full sm:basis-0 sm:flex-1"><p className="text-sm font-medium">{a.label}</p><p className="truncate text-xs text-subtle">{a.note}</p></div>
              <label className="flex min-h-9 items-center gap-1.5 text-[13px]"><input type="checkbox" className="h-4 w-4 accent-brand" checked={set.has(a.read)} onChange={(e) => toggle(a, "read", e.target.checked)} aria-label={`${a.label}: read`} />Read</label>
              <label className="flex min-h-9 items-center gap-1.5 text-[13px]"><input type="checkbox" className="h-4 w-4 accent-brand" checked={set.has(a.write)} onChange={(e) => toggle(a, "write", e.target.checked)} aria-label={`${a.label}: ${a.writeLabel.toLowerCase()}`} />{a.writeLabel}</label>
              {(a.extra ?? []).map((ex) => (
                <label key={ex.scope} className="flex min-h-9 items-center gap-1.5 text-[13px]"><input type="checkbox" className="h-4 w-4 accent-brand" checked={set.has(ex.scope)} onChange={(e) => toggle(a, ex.scope, e.target.checked)} aria-label={`${a.label}: ${ex.label.toLowerCase()}`} />{ex.label}</label>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </fieldset>
  );
}

/**
 * R37: "Show only the tools this key can use". Shows how many MCP tools an agent with these scopes sees,
 * from the same catalog the docs page reads (/api/mcp-tools?scope=...).
 */
function ToolListToggle({ preset, picked, on, onChange }: { preset: Preset; picked: string[]; on: boolean; onChange: (v: boolean) => void }) {
  const scope = preset === "custom" ? picked.join(" ") : preset;
  const view = useQuery({
    queryKey: ["mcp-tools-view", scope],
    enabled: preset !== "full" && !!scope,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await fetch(`/api/mcp-tools?scope=${encodeURIComponent(scope)}`);
      if (!r.ok) throw new Error(String(r.status));
      const b = (await r.json()) as { total: number; tools: unknown[] };
      return { usable: b.tools.length, total: b.total };
    },
  });
  if (preset === "full") return <p className="rounded-lg bg-hover/60 px-3 py-2.5 text-xs text-subtle" data-testid="tool-list-note">Full access keys see every MCP tool.</p>;
  const count = view.data ? `${view.data.usable} of ${view.data.total} tools` : "Only the tools it can use";
  return (
    <div className="flex items-start gap-3 rounded-lg border border-line px-3 py-2.5" data-testid="tool-list-toggle">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Show only the tools this key can use</p>
        <p className="mt-0.5 text-xs text-subtle">{on ? `Agents see ${count}. Shorter lists help an agent pick the right tool.` : "Agents see every tool. Ones outside the scopes answer insufficient_scope."} A connection can still ask with <code className="whitespace-nowrap font-mono">?tools=all</code> or <code className="whitespace-nowrap font-mono">?tools=scoped</code>.</p>
      </div>
      <Switch checked={on} onChange={onChange} label="Show only the tools this key can use" />
    </div>
  );
}

function ApiKeys() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ["api-keys"], queryFn: async () => (await api.get<{ apiKeys: ApiKey[] }>("/developer/keys")).apiKeys });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<Preset>("read");
  const [picked, setPicked] = useState<string[]>([]);
  const [secret, setSecret] = useState<string | null>(null);
  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [editPreset, setEditPreset] = useState<Preset>("read");
  const [editPicked, setEditPicked] = useState<string[]>([]);
  const [hideTools, setHideTools] = useState(true); // AIS1 + R37: on by default for new scoped/read keys
  const [expiry, setExpiry] = useState(""); // Round 2: days until the key ends; "" never
  const [editHide, setEditHide] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ApiKey | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<{ secret: string }>("/developer/keys", { name, scope: scopeValue(preset, picked), showOnlyUsableTools: preset !== "full" && hideTools, ...(expiry ? { expiresInDays: Number(expiry) } : {}) }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["api-keys"] }); setOpen(false); setName(""); setPreset("read"); setPicked([]); setHideTools(true); setExpiry(""); setSecret(r.secret); },
    onError: (e) => showError(e as Error),
  });
  const edit = useMutation({
    mutationFn: () => api.patch(`/developer/keys/${editing!.id}`, { scope: scopeValue(editPreset, editPicked), showOnlyUsableTools: editPreset !== "full" && editHide }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["api-keys"] }); setEditing(null); toast.success("Scopes saved. They apply to the next request."); },
    onError: (e) => showError(e as Error),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/developer/keys/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["api-keys"] }); setConfirmDelete(null); toast.success("Key deleted. Requests using it now fail."); },
    onError: (e) => showError(e as Error),
  });
  const startEdit = (k: ApiKey) => { edit.reset(); const p = presetOf(k.scope); setEditPreset(p.preset); setEditPicked(p.picked); setEditHide(!!k.showOnlyUsableTools); setEditing(k); };
  const customEmpty = (p: Preset, list: string[]) => p === "custom" && list.length === 0;
  return (
    <Section title="API keys" description="Give each app or script its own key with only the access it needs, so you can change or delete one without breaking the rest.">
      <div>
        {/* R40: keys as a card list with an icon tile per key, a masked value, and a drawn empty state. */}
        {keys.isPending ? <Skeleton className="h-24 rounded-2xl" /> : keys.isError ? (
          <div className="rounded-2xl border border-line bg-surface"><LoadFailure error={keys.error} onRetry={() => void keys.refetch()} block /></div>
        ) : keys.data?.length ? (
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-1,0_1px_2px_rgb(0_0_0/0.06))]" data-testid="api-key-list">
            {keys.data.map((k) => (
              <li key={k.id} className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3" data-testid="api-key-row">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand" aria-hidden>{k.agentId ? <IconAgent className="h-[18px] w-[18px]" /> : <IconKey className="h-[18px] w-[18px]" />}</span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">{k.name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <code className="rounded-md bg-fill px-1.5 py-0.5 font-mono text-[11.5px] text-muted" aria-label={`Key starts ${k.prefix}`}>{k.prefix}{"\u2022".repeat(6)}</code>
                      <ScopeChips chips={k.scopeChips ?? (k.scope === "read" ? ["Read only"] : ["Full access"])} />
                      {k.showOnlyUsableTools ? <span data-testid="tool-list-chip" className="rounded-full bg-hover px-2 py-0.5 text-[11px] text-muted">Shows only its tools</span> : null}
                      {k.makerLeft ? <span data-testid="key-maker-left-chip" title="The person who made this key left the workspace, so it now acts with a member's access. Revoke it, or have someone on the team make a new key for this app." className="rounded-full bg-warn-soft px-2 py-0.5 text-[11px] text-warn">Maker left: revoke or replace</span> : null}
                      {k.expiresAt ? <span data-testid="key-expiry-chip" className={cn("rounded-full px-2 py-0.5 text-[11px]", Date.parse(k.expiresAt) <= Date.now() ? "bg-bad-soft text-bad" : "bg-hover text-muted")}>{Date.parse(k.expiresAt) <= Date.now() ? `Expired ${shortDate(k.expiresAt)}` : `Expires ${shortDate(k.expiresAt)}`}</span> : null}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 pl-12 text-xs text-subtle sm:pl-0">
                  <span className="mr-auto whitespace-nowrap sm:mr-1">{k.lastUsedAt ? `Used ${timeAgo(k.lastUsedAt)}` : "Never used"}</span>
                  {!k.agentId ? <button type="button" onClick={() => startEdit(k)} className="rounded-lg px-2.5 py-1.5 font-medium text-brand-hover transition-colors duration-150 hover:bg-hover motion-reduce:transition-none max-sm:min-h-11" aria-label={`Edit scopes of ${k.name}`}>Edit scopes</button> : null}
                  <button type="button" disabled={del.isPending} onClick={() => setConfirmDelete(k)} className="grid place-items-center rounded-lg p-2 transition-colors duration-150 hover:bg-hover hover:text-bad disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none max-sm:min-h-11 max-sm:min-w-11" aria-label={`Delete key ${k.name}`}><IconTrash className="h-4 w-4" /></button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState className="rounded-2xl border border-dashed border-line py-10" icon={<IconKey />} title="No API keys yet"
            body="Make one key per app or script, with only the access it needs. You see the full key once, then only its first characters." />
        )}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary" onClick={() => { create.reset(); setOpen(true); }}><IconPlus className="h-4 w-4" />Create API key</Button>
          <a href="/developers/mcp" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline"><IconBook className="h-4 w-4" />MCP tools and the scope each needs</a>
        </div>
      </div>
      <Dialog open={open} onClose={() => setOpen(false)} title="New API key"
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={create.isPending} disabled={!name.trim() || customEmpty(preset, picked)} onClick={() => create.mutate()}>Create</Button></>}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !customEmpty(preset, picked)) create.mutate(); }}>
          <Field label="Name" hint="What will use it, for example: Billing service" error={create.error ? errorMessage(create.error) : undefined}>
            {(p) => <Input {...p} autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <ScopePicker preset={preset} picked={picked} onChange={(pr, list) => { if (pr !== preset) setHideTools(pr !== "full"); setPreset(pr); setPicked(list); }} />
          <ToolListToggle preset={preset} picked={picked} on={hideTools} onChange={setHideTools} />
          <Field label="Expires" hint="After this date the key stops working and apps using it get api_key_expired.">
            {(p) => <Select {...p} data-testid="key-expiry" value={expiry} onChange={(e) => setExpiry(e.target.value)}>{EXPIRY_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>}
          </Field>
        </form>
      </Dialog>
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing ? `Scopes for ${editing.name}` : "Scopes"} description="Apps using this key keep working; calls outside the new scopes get insufficient_scope."
        footer={<><Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button><Button loading={edit.isPending} disabled={customEmpty(editPreset, editPicked)} onClick={() => edit.mutate()}>Save scopes</Button></>}>
        <ScopePicker preset={editPreset} picked={editPicked} onChange={(pr, list) => { setEditPreset(pr); setEditPicked(list); }} />
        <div className="mt-4"><ToolListToggle preset={editPreset} picked={editPicked} on={editHide} onChange={setEditHide} /></div>
        {edit.error ? <p className="mt-2 text-sm text-bad" role="alert">{errorMessage(edit.error)}</p> : null}
      </Dialog>
      <ConfirmDialog
        open={!!confirmDelete}
        onClose={() => { if (!del.isPending) setConfirmDelete(null); }}
        onConfirm={() => { if (confirmDelete) del.mutate(confirmDelete.id); }}
        title={confirmDelete ? `Delete API key "${confirmDelete.name}"?` : "Delete API key?"}
        description="Any app or script using this key will stop working immediately."
        confirmLabel="Delete key"
        busy={del.isPending}
      />
      <Dialog open={!!secret} onClose={() => setSecret(null)} title="Copy your API key" description="It is shown once. Store it in your app's secret settings."
        footer={<Button onClick={() => setSecret(null)}><IconCheck className="h-4 w-4" />Done</Button>}>
        {secret && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-lg border border-line bg-bg/60 px-3 py-2"><code className="min-w-0 flex-1 break-all font-mono text-[12.5px]">{secret}</code><CopyButton value={secret} /></div>
            <pre tabIndex={0} aria-label="Example request" className="overflow-x-auto rounded-lg border border-line bg-bg/60 p-3 font-mono text-[12px] text-muted">{`curl ${location.origin}/api/v1/mailboxes \\\n  -H "Authorization: Bearer ${secret.slice(0, 16)}..."`}</pre>
          </div>
        )}
      </Dialog>
    </Section>
  );
}

function Webhooks() {
  const qc = useQueryClient();
  const endpoints = useQuery({ queryKey: ["webhooks"], queryFn: async () => (await api.get<{ endpoints: Endpoint[] }>("/developer/webhooks")).endpoints });
  const events = useQuery({ queryKey: ["webhook-events"], queryFn: async () => (await api.get<{ events: string[] }>("/developer/events")).events, staleTime: Infinity });
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [picked, setPicked] = useState<string[]>(["*"]);
  const [secret, setSecret] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api.post<{ secret: string }>("/developer/webhooks", { url, events: picked }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["webhooks"] }); setOpen(false); setUrl(""); setPicked(["*"]); setSecret(r.secret); },
    onError: (e) => showError(e as Error),
  });
  const toggle = (ev: string) => setPicked((cur) => (ev === "*" ? ["*"] : cur.includes(ev) ? cur.filter((x) => x !== ev) : [...cur.filter((x) => x !== "*"), ev]));
  return (
    <Section title="Webhooks" description="We POST events to your URL, signed with the Standard Webhooks spec. Failed deliveries retry for about nine hours, then wait in the log for you to replay them.">
      <div>
        {endpoints.isPending ? <Skeleton className="h-24 rounded-2xl" /> : endpoints.isError ? (
          <div className="rounded-2xl border border-line bg-surface"><LoadFailure error={endpoints.error} onRetry={() => void endpoints.refetch()} block /></div>
        ) : endpoints.data?.length ? (
          <div className="overflow-hidden rounded-2xl border border-line bg-surface px-3.5 shadow-[var(--shadow-1,0_1px_2px_rgb(0_0_0/0.06))]" data-testid="webhook-list">{endpoints.data.map((e) => <EndpointRow key={e.id} e={e} />)}</div>
        ) : (
          <EmptyState className="rounded-2xl border border-dashed border-line py-10" icon={<IconWebhook />} title="No endpoints yet"
            body="Add a URL and we send it signed events as they happen, like new mail or a finished task, so your own systems stay in step." />
        )}
        <Button size="sm" variant="secondary" className="mt-3" onClick={() => { create.reset(); setOpen(true); }}><IconPlus className="h-4 w-4" />Add endpoint</Button>
      </div>
      <Dialog open={open} onClose={() => setOpen(false)} title="New webhook endpoint"
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button loading={create.isPending} disabled={!url.trim() || !picked.length} onClick={() => create.mutate()}>Add endpoint</Button></>}>
        <div className="space-y-4">
          <Field label="URL" hint="Must be https and reachable from the internet." error={create.error ? errorMessage(create.error) : undefined}>
            {(p) => <Input {...p} autoFocus inputMode="url" placeholder="https://example.com/webhooks/multies" value={url} onChange={(e) => setUrl(e.target.value)} />}
          </Field>
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium">Events</legend>
            {events.isError ? <div className="mb-2"><LoadFailure error={events.error} onRetry={() => void events.refetch()} /></div> : null}
            <div className="flex flex-wrap gap-2">
              {["*", ...(events.data ?? [])].map((ev) => (
                <button type="button" key={ev} onClick={() => toggle(ev)} aria-pressed={picked.includes(ev)}
                  className={cn("rounded-md border px-2.5 py-1 font-mono text-[12px] transition-colors", picked.includes(ev) ? "border-brand bg-brand/10 text-fg" : "border-line text-muted hover:text-fg")}>
                  {ev === "*" ? "all events" : ev}
                </button>
              ))}
            </div>
            {events.isPending ? <Skeleton className="mt-2 h-8" /> : null}
          </fieldset>
        </div>
      </Dialog>
      <Dialog open={!!secret} onClose={() => setSecret(null)} title="Signing secret" description="Verify each request with this secret and any Standard Webhooks library. You can see it again from the endpoint."
        footer={<Button onClick={() => setSecret(null)}><IconCheck className="h-4 w-4" />Done</Button>}>
        {secret && <div className="flex items-center gap-2 rounded-lg border border-line bg-bg/60 px-3 py-2"><code className="min-w-0 flex-1 break-all font-mono text-[12.5px]">{secret}</code><CopyButton value={secret} /></div>}
      </Dialog>
    </Section>
  );
}

function EndpointRow({ e }: { e: Endpoint }) {
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deliveries = useQuery({ queryKey: ["deliveries", e.id], enabled: expanded, queryFn: async () => (await api.get<{ deliveries: Delivery[] }>(`/developer/webhooks/${e.id}/deliveries`)).deliveries });
  const test = useMutation({
    mutationFn: () => api.post<{ delivery: Delivery }>(`/developer/webhooks/${e.id}/test`, {}),
    onSuccess: (r) => { setExpanded(true); qc.invalidateQueries({ queryKey: ["deliveries", e.id] }); if (r.delivery.status === "delivered") toast.success(`Test delivered (${r.delivery.responseStatus})`); else toast.error(r.delivery.lastError ?? "Test failed"); },
    onError: (err) => showError(err as Error),
  });
  const reveal = useMutation({
    mutationFn: () => api.get<{ secret: string }>(`/developer/webhooks/${e.id}/secret`),
    onError: (err) => showError(err as Error),
  });
  const del = useMutation({
    mutationFn: () => api.del(`/developer/webhooks/${e.id}`),
    onSuccess: () => { setConfirmDelete(false); qc.invalidateQueries({ queryKey: ["webhooks"] }); toast.success("Webhook endpoint deleted"); },
    onError: (err) => showError(err as Error),
  });
  const toggle = useMutation({
    mutationFn: () => api.patch(`/developer/webhooks/${e.id}`, { enabled: !e.enabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["webhooks"] }),
    onError: (err) => showError(err as Error),
  });
  const replay = useMutation({
    mutationFn: () => api.post<{ replayed: number }>(`/developer/webhooks/${e.id}/replay`, {}),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["webhooks"] }); qc.invalidateQueries({ queryKey: ["deliveries", e.id] }); toast.success(r.replayed ? `Sending ${r.replayed} failed ${r.replayed === 1 ? "delivery" : "deliveries"} again` : "No failed deliveries to replay"); },
    onError: (err) => showError(err as Error),
  });
  const failedCount = deliveries.data?.filter((d) => d.status === "failed").length ?? 0;
  return (
    <div className="border-b border-line last:border-b-0">
      <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <button type="button" className="flex min-w-0 items-center gap-3 text-left" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand/10 text-brand" aria-hidden><IconWebhook className="h-[18px] w-[18px]" /></span>
          <span className="min-w-0">
            <span className="block truncate font-mono text-[12.5px]">{e.url}</span>
            <span className={cn("mt-1 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium", e.enabled ? "bg-ok-soft text-ok" : "bg-fill text-muted")} data-testid="webhook-state">
              <span className={cn("h-1.5 w-1.5 rounded-full", e.enabled ? "bg-ok" : "bg-subtle")} aria-hidden />{e.enabled ? "Active" : "Paused"}
            </span>
          </span>
        </button>
        <div className="flex items-center gap-1 pl-12 sm:pl-0">
          <Button size="sm" variant="ghost" loading={test.isPending} onClick={() => test.mutate()}><IconSend className="h-3.5 w-3.5" />Send test</Button>
          <Button size="sm" variant="ghost" loading={toggle.isPending} onClick={() => toggle.mutate()}>{e.enabled ? "Pause" : "Resume"}</Button>
          <button type="button" disabled={del.isPending} onClick={() => setConfirmDelete(true)} className="rounded p-1.5 text-subtle hover:bg-hover hover:text-bad disabled:pointer-events-none disabled:opacity-40 max-sm:min-h-11 max-sm:min-w-11" aria-label={`Delete endpoint ${e.url}`}><IconTrash className="h-3.5 w-3.5" /></button>
        </div>
      </div>
      {expanded && (
        <div className="space-y-3 pb-4 pl-6 text-sm">
          {e.disabledReason && <p className="rounded-md border border-bad/30 bg-bad/5 px-2.5 py-2 text-xs text-bad" role="alert">{e.disabledReason}</p>}
          <div className="text-xs text-muted">Events: <span className="font-mono">{e.events.join(", ")}</span></div>
          <div className="flex items-center gap-2 text-xs">
            {reveal.data ? <><code className="min-w-0 flex-1 break-all font-mono">{reveal.data.secret}</code><CopyButton value={reveal.data.secret} /></>
              : <button type="button" disabled={reveal.isPending} className="font-medium text-brand hover:underline disabled:pointer-events-none disabled:opacity-40" onClick={() => reveal.mutate()}>{reveal.isPending ? "Loading secret..." : "Show signing secret"}</button>}
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">Recent deliveries</span>
              {(failedCount > 0 || e.disabledReason) && (
                <Button size="sm" variant="ghost" loading={replay.isPending} onClick={() => replay.mutate()}>Replay failed</Button>
              )}
            </div>
            {deliveries.isPending ? <Skeleton className="h-8" /> : deliveries.isError ? (
              <LoadFailure error={deliveries.error} onRetry={() => void deliveries.refetch()} />
            ) : deliveries.data?.length ? (
              <ul className="divide-y divide-line rounded-md border border-line">
                {deliveries.data.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-xs">
                    <span className="font-mono">{d.eventType}</span>
                    <span className={cn(d.status === "delivered" ? "text-ok" : d.status === "failed" ? "text-bad" : "text-warn")}>
                      {d.status}{d.responseStatus ? ` ${d.responseStatus}` : ""}{d.attempts > 1 ? `, ${d.attempts} tries` : ""}
                    </span>
                    <span className="text-subtle">{timeAgo(d.createdAt)}</span>
                    {d.lastError && d.status !== "delivered" && <span className="w-full text-subtle">{d.lastError}</span>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-muted">Nothing sent yet. Use "Send test" to try it.</p>}
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => { if (!del.isPending) setConfirmDelete(false); }}
        onConfirm={() => del.mutate()}
        title="Delete webhook endpoint?"
        description={<span className="break-all">Stop sending events to {e.url}?</span>}
        confirmLabel="Delete endpoint"
        busy={del.isPending}
      />
    </div>
  );
}

interface Grant { id: string; client: string; scope: string; scopeChips?: string[]; showOnlyUsableTools?: boolean; user: { id: string; name: string; email: string }; createdAt: string; lastUsedAt: string | null; mine: boolean; grants?: number }

/** AI apps and other MCP clients signed in with OAuth, round 20. */
function ConnectedApps() {
  const qc = useQueryClient();
  const grants = useQuery({ queryKey: ["oauth-grants"], queryFn: async () => (await api.get<{ grants: Grant[] }>("/oauth/grants")).grants });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/oauth/grants/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["oauth-grants"] }); toast.success("Disconnected"); },
    onError: (e) => showError(e as Error),
  });
  const mcpUrl = `${window.location.origin}/api/v1/mcp`;
  return (
    <Section title="Connected AI apps" description="Add Multies to your chat app, code editor or any MCP client with this URL. The app asks you to sign in and pick a workspace; no key to copy.">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-elevated px-3 py-2">
        <code className="min-w-0 flex-1 truncate font-mono text-[13px]" data-testid="mcp-url">{mcpUrl}</code>
        <CopyButton value={mcpUrl} />
      </div>
      <div className="mt-3" data-testid="connected-apps">
        {grants.isPending ? <Skeleton className="h-12" /> : grants.isError ? (
          <LoadFailure error={grants.error} onRetry={() => void grants.refetch()} />
        ) : grants.data?.length ? grants.data.map((g) => (
          <div key={g.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-2.5 last:border-b-0">
            <div className="flex min-w-0 items-center gap-2.5">
              <IconAgent className="h-4 w-4 shrink-0 text-subtle" aria-hidden />
              <span className="truncate text-sm font-medium">{g.client}</span>
              {!g.mine && <span className="truncate text-xs text-muted">{g.user.name || g.user.email}</span>}
              <ScopeChips chips={g.scopeChips ?? [g.scope === "read" ? "Read only" : g.scope === "full" ? "Read and write" : "Limited"]} />
              {g.showOnlyUsableTools ? <span data-testid="grant-tool-list-chip" className="rounded-full bg-hover px-2 py-0.5 text-[11px] text-muted">Shows only its tools</span> : null}
            </div>
            <div className="flex items-center gap-3 text-xs text-subtle">
              {(g.grants ?? 1) > 1 && <span title="Disconnect ends every sign in of this app.">{g.grants} sign ins</span>}
              <span>{g.lastUsedAt ? `used ${timeAgo(g.lastUsedAt)}` : `connected ${timeAgo(g.createdAt)}`}</span>
              <Button size="sm" variant="ghost" aria-label={`Disconnect ${g.client}`} loading={revoke.isPending && revoke.variables === g.id} onClick={() => revoke.mutate(g.id)}>Disconnect</Button>
            </div>
          </div>
        )) : <p className="text-sm text-muted">No AI apps connected yet.</p>}
      </div>
    </Section>
  );
}
