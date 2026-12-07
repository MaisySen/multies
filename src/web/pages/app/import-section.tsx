import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { useOpenableMailboxes, useMe } from "@/web/lib/queries";
import { isWorkspaceAdminRole } from "@/shared/roles";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { Badge, Skeleton } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { Field, Input, Select } from "@/web/components/ui/input";
import { timeAgo } from "@/web/lib/format";
import { Section } from "./settings";

interface ImportJob { id: string; mailboxId: string; provider: string; sourceUser: string; status: "queued" | "running" | "done" | "failed" | "cancelled"; messagesDone: number; messagesTotal: number | null; error: string | null; createdAt: string }
interface Provider { id: "gmail" | "outlook" | "imap"; label: string; help: string; host: string }
interface ImportsInfo { enabled: boolean; providers: Provider[]; imports: ImportJob[] }

const TONE = { queued: "neutral", running: "brand", done: "ok", failed: "bad", cancelled: "neutral" } as const;
const LABEL = { queued: "Waiting to start", running: "Copying", done: "Done", failed: "Failed", cancelled: "Cancelled" } as const;

/** Bring old mail over from Gmail, Outlook or IMAP. Shown when importing is switched on. */
export function ImportSection() {
  const me = useMe();
  const qc = useQueryClient();
  const isAdmin = isWorkspaceAdminRole(me.data?.organization?.role);
  const info = useQuery({ queryKey: ["imports"], queryFn: () => api.get<ImportsInfo>("/imports"), enabled: isAdmin,
    refetchInterval: (q) => (q.state.data?.imports.some((j) => j.status === "queued" || j.status === "running") ? 5000 : false) });
  const mailboxes = useOpenableMailboxes(); // PRIV1b (WC5): only mailboxes this person can open
  const [f, setF] = useState({ provider: "gmail" as Provider["id"], mailboxId: "", sourceUser: "", appPassword: "", sourceHost: "" });
  const start = useMutation({
    mutationFn: () => api.post("/imports", { ...f, mailboxId: f.mailboxId || mailboxes.data?.[0]?.id, ...(f.provider === "imap" ? {} : { sourceHost: undefined }) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["imports"] }); setF({ ...f, appPassword: "" }); toast.success("Import started. You can close this page."); },
  });
  const cancel = useMutation({ mutationFn: (id: string) => api.post(`/imports/${id}/cancel`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: ["imports"] }), onError: (e) => showError(e as Error) });
  if (!isAdmin || info.data?.enabled === false) return null;
  const provider = info.data?.providers.find((p) => p.id === f.provider);
  return (
    <Section id="import" title="Import old mail" description="Copy mail from Gmail, Outlook or another IMAP server into a mailbox. It runs in the background, and running it again only adds new mail.">
      {info.isPending ? <Skeleton className="h-24" /> : info.isError && !info.data ? (
        <LoadFailure error={info.error} onRetry={() => info.refetch()} />
      ) : (
        <div className="space-y-5">
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!start.isPending) start.mutate(); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="From">{(p) => <Select {...p} value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value as Provider["id"] })}>{info.data?.providers.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</Select>}</Field>
              <Field label="Into mailbox">{(p) => <Select {...p} value={f.mailboxId} onChange={(e) => setF({ ...f, mailboxId: e.target.value })}>{mailboxes.data?.map((m) => <option key={m.id} value={m.id}>{m.address}</option>)}</Select>}</Field>
              <Field label="Old address">{(p) => <Input {...p} type="email" autoComplete="off" value={f.sourceUser} onChange={(e) => setF({ ...f, sourceUser: e.target.value })} placeholder="you@gmail.com" />}</Field>
              <Field label="App password" hint={provider?.help}>{(p) => <Input {...p} type="password" autoComplete="new-password" value={f.appPassword} onChange={(e) => setF({ ...f, appPassword: e.target.value })} />}</Field>
              {f.provider === "imap" && <Field label="IMAP server">{(p) => <Input {...p} value={f.sourceHost} onChange={(e) => setF({ ...f, sourceHost: e.target.value })} placeholder="imap.example.com" />}</Field>}
            </div>
            {start.error && <p className="text-sm text-bad" role="alert">{errorMessage(start.error, "Could not start import. Try again.")}</p>}
            <Button type="submit" size="sm" loading={start.isPending} disabled={!f.sourceUser || !f.appPassword || !mailboxes.data?.length}>Start import</Button>
          </form>
          {!!info.data?.imports.length && (
            <ul className="divide-y divide-line border-y border-line text-sm">
              {info.data.imports.map((j) => (
                <li key={j.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <span className="min-w-0 flex-1 truncate">{j.sourceUser} <span className="text-subtle">into {mailboxes.data?.find((m) => m.id === j.mailboxId)?.address ?? "a mailbox"}</span></span>
                  <Badge tone={TONE[j.status]} dot>{LABEL[j.status]}</Badge>
                  <span className="text-xs tabular-nums text-subtle">{j.messagesDone}{j.messagesTotal ? ` of ${j.messagesTotal}` : ""} messages, {timeAgo(j.createdAt)}</span>
                  {(j.status === "queued" || j.status === "running") && <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(j.id)}>Cancel</Button>}
                  {j.error && <p className="w-full text-xs text-bad">{j.error}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}

interface XeroInfo {
  configured: boolean;
  connected: boolean;
  tenantId?: string | null;
  tenantName?: string | null;
  tenants?: { tenantId: string; tenantName: string }[];
}

/** Xero, when this server has it set up: connect to chase unpaid invoices from the reminder dialog. */
export function XeroSection() {
  const me = useMe();
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const info = useQuery({ queryKey: ["integrations"], queryFn: async () => (await api.get<{ xero: XeroInfo }>("/integrations")).xero });
  const off = useMutation({
    mutationFn: () => api.del("/integrations/xero"),
    onSuccess: () => { setConfirmDisconnect(false); void qc.invalidateQueries({ queryKey: ["integrations"] }); toast.success("Xero disconnected."); },
    onError: (e) => showError(e as Error),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ ok: boolean; tenantName: string | null; message: string }>("/integrations/xero/test", {}),
    onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message)),
    onError: (e) => showError(e as Error),
  });
  const pickTenant = useMutation({
    mutationFn: (tenantId: string) => api.post("/integrations/xero/tenant", { tenantId }),
    onSuccess: () => {
      toast.success("Xero organisation updated");
      void qc.invalidateQueries({ queryKey: ["integrations"] });
    },
    onError: (e) => showError(e as Error),
  });
  useEffect(() => {
    const state = searchParams.get("xero");
    if (!state) return;
    if (state === "connected") toast.success("Xero connected.");
    else if (state === "failed") toast.error("Could not finish connecting Xero. Try again.");
    const next = new URLSearchParams(searchParams);
    next.delete("xero");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  if (!info.data?.configured) return null;
  const isAdmin = isWorkspaceAdminRole(me.data?.organization?.role);
  const tenants = info.data.tenants ?? [];
  return (
    <Section id="xero" title="Xero" description="See unpaid invoices when you write a reminder. Multies only reads invoices and contacts.">
      {info.data.connected ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Badge tone="ok" dot>Connected</Badge>
          {isAdmin && tenants.length > 1 ? (
            <Select
              aria-label="Xero organisation"
              value={info.data.tenantId ?? ""}
              onChange={(e) => e.target.value && pickTenant.mutate(e.target.value)}
            >
              {tenants.map((t) => <option key={t.tenantId} value={t.tenantId}>{t.tenantName}</option>)}
            </Select>
          ) : (
            <span>{info.data.tenantName}</span>
          )}
          {isAdmin && <Button size="sm" variant="secondary" loading={test.isPending} onClick={() => test.mutate()}>Test</Button>}
          {isAdmin && <Button size="sm" variant="ghost" disabled={off.isPending} onClick={() => setConfirmDisconnect(true)}>Disconnect</Button>}
        </div>
      ) : isAdmin ? <a className="inline-flex items-center rounded-lg border border-line px-3 py-1.5 text-sm font-medium hover:bg-hover" href="/api/integrations/xero/connect">Connect Xero</a>
        : <p className="text-sm text-muted">An admin can connect Xero.</p>}
      <ConfirmDialog
        open={confirmDisconnect}
        onClose={() => setConfirmDisconnect(false)}
        onConfirm={() => off.mutate()}
        busy={off.isPending}
        title="Disconnect Xero?"
        description="Unpaid invoices from Xero will no longer show in reminders until you connect again."
        confirmLabel="Disconnect"
      />
    </Section>
  );
}
