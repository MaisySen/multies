import { useState, type FormEvent } from "react";
import { appHref } from "@/web/layouts/shell-nav"; // R121: Mail setup lives in Settings when P2 is on
import { Link, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { IconCheckCircle, IconChevronRight, IconGlobe, IconMails, IconPlus } from "@/web/components/ui/icon";
import { toast } from "sonner";
import { useDomains, useMe, qk } from "@/web/lib/queries";
import { isWorkspaceAdminRole } from "@/shared/roles";
import { api, ApiError } from "@/web/lib/api";
import type { Domain } from "@/web/lib/types";
import { Button } from "@/web/components/ui/button";
import { Card, EmptyState, PageHeader, Skeleton, StatTile } from "@/web/components/ui/misc";
import { GlobeArt } from "@/web/components/illustrations"; // R39 premium pass 4
import { usageRing } from "@/web/lib/premium4-r39";
import { cn } from "@/web/lib/cn";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input } from "@/web/components/ui/input";
import { DomainStatusBadge } from "@/web/components/app-bits";
import { timeAgo } from "@/web/lib/format";
import { tr, useLang } from "@/web/i18n";
import "@/web/i18n/w3/en-admin";

export function DomainsPage() {
  useLang();
  const { data, isPending, error } = useDomains();
  const me = useMe();
  const isAdmin = isWorkspaceAdminRole(me.data?.organization?.role);
  const [params, setParams] = useSearchParams();
  const [open, setOpenState] = useState(params.get("add") === "1");
  const setOpen = (v: boolean) => { setOpenState(v); if (!v && params.has("add")) setParams({}, { replace: true }); };
  return (
    <>
      <PageHeader title={tr("domains3.title")} description={tr("domains3.description")} actions={isAdmin ? <Button size="sm" onClick={() => setOpen(true)}><IconPlus className="h-4 w-4" />{tr("domains3.add_domain")}</Button> : undefined} />
      {error && <Card className="p-6 text-sm text-bad">{error.message}</Card>}
      {isPending ? (
        <Card className="divide-y divide-line">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="flex items-center gap-4 p-5"><Skeleton className="h-9 w-9 rounded-lg" /><Skeleton className="h-4 w-48" /><Skeleton className="ml-auto h-5 w-20 rounded-full" /></div>)}</Card>
      ) : data?.length === 0 ? (
        <Card><EmptyState icon={<IconGlobe />} art={<GlobeArt />} title={tr("domains3.empty_title")} body={tr("domains3.empty_body")} action={isAdmin ? <Button onClick={() => setOpen(true)}><IconPlus className="h-4 w-4" />{tr("domains3.add_domain")}</Button> : undefined} /></Card>
      ) : (
        <>
          {/* R39 premium pass 4: three headline numbers above the list. */}
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 max-sm:[&>*:last-child:nth-child(odd)]:col-span-2" data-testid="domain-stats">
            <StatTile label={tr("domains3.stat.domains")} value={data?.length ?? 0} icon={<IconGlobe />} tone="brand" />
            <StatTile label={tr("domains3.stat.verified")} value={data?.filter((d) => d.status === "verified").length ?? 0} icon={<IconCheckCircle />} tone="ok" />
            <StatTile label={tr("domains3.stat.mailboxes")} value={(data ?? []).reduce((s, d) => s + (d.counts?.mailboxes ?? 0), 0)} icon={<IconMails />} />
          </div>
          <Card className="divide-y divide-line overflow-hidden">
            {data?.map((d) => <DomainRow key={d.id} d={d} />)}
          </Card>
        </>
      )}
      <AddDomainDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function DomainRow({ d }: { d: Domain }) {
  const passed = d.lastCheck?.records.filter((r) => r.status === "pass").length ?? 0;
  const total = d.lastCheck?.records.length || 5;
  const ring = usageRing(passed, total);
  const verified = d.status === "verified";
  const r = 13, c = 2 * Math.PI * r;
  return (
    <Link to={appHref(`/app/domains/${d.id}`)} className="group flex items-center gap-4 p-4 transition-colors duration-150 hover:bg-hover motion-reduce:transition-none sm:p-5">
      <div className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-[11px] [&_svg]:h-5 [&_svg]:w-5", verified ? "bg-ok-soft text-ok" : d.status === "failed" ? "bg-bad-soft text-bad" : "bg-brand-soft text-brand-hover")} aria-hidden><IconGlobe /></div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2"><span className="truncate text-[15px] font-semibold">{d.name}</span><DomainStatusBadge status={d.status} /></div>
        <div className="mt-0.5 text-xs text-subtle">
          {d.counts ? `${d.counts.mailboxes} mailbox${d.counts.mailboxes === 1 ? "" : "es"} · ${d.counts.aliases} alias${d.counts.aliases === 1 ? "" : "es"} · ` : ""}
          {passed}/{total} records passing · checked {timeAgo(d.lastCheckedAt)}
        </div>
      </div>
      <span className="relative hidden h-8 w-8 shrink-0 min-[420px]:block" role="img" aria-label={`${passed} of ${total} records passing`}>
        <svg width="32" height="32" viewBox="0 0 32 32" className="-rotate-90" aria-hidden>
          <circle cx="16" cy="16" r={r} fill="none" strokeWidth="3.5" style={{ stroke: "var(--color-fill)" }} />
          <circle cx="16" cy="16" r={r} fill="none" strokeWidth="3.5" strokeLinecap="round" stroke="currentColor" className={verified ? "text-ok" : ring.pct > 0 ? "text-brand" : "text-fill"} strokeDasharray={c} strokeDashoffset={c - (c * ring.pct) / 100} />
        </svg>
        <span className="absolute inset-0 grid place-items-center text-[9.5px] font-semibold tabular-nums">{passed}/{total}</span>
      </span>
      <IconChevronRight className="h-4 w-4 text-subtle transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />
    </Link>
  );
}

export function AddDomainDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useLang();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: (n: string) => api.post<{ domain: Domain }>("/domains", { name: n }),
    onSuccess: ({ domain }) => {
      qc.invalidateQueries({ queryKey: qk.domains });
      qc.invalidateQueries({ queryKey: qk.dashboard });
      toast.success(`${domain.name} added`, { description: "Next: publish its DNS records." });
      onClose();
      setName("");
      navigate(appHref(`/app/domains/${domain.id}`));
    },
    onError: (e) => setErr(e instanceof ApiError ? e.message : "Couldn't add the domain."),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setErr(null); m.mutate(name); };
  return (
    <Dialog open={open} onClose={onClose} title={tr("domains3.connect_title")} description={tr("domains3.connect_desc")}
      footer={<><Button variant="ghost" onClick={onClose}>{tr("domains3.cancel")}</Button><Button type="submit" form="add-domain" loading={m.isPending} disabled={!name.trim()}>{tr("domains3.add_domain")}</Button></>}>
      <form id="add-domain" onSubmit={submit}>
        <Field label={tr("domains3.domain_label")} error={err ?? undefined} hint={tr("domains3.domain_hint")}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="yourcompany.com" autoFocus autoComplete="off" spellCheck={false} />}
        </Field>
      </form>
    </Dialog>
  );
}
