import { useSearchParams } from "react-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { IconArrowDownLeft, IconArrowRight, IconArrowUpRight, IconDownload, IconFileClock, IconMail } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import type { AuditEntry, Delivery } from "@/web/lib/types";
import { Badge, Card, EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { LoadError, LoadErrorInline } from "@/web/components/load-error-t1g";
import { Button } from "@/web/components/ui/button";
import { useConfig, useMe } from "@/web/lib/queries";
import { hasWorkspacePermission } from "@/shared/roles";
import { AUDIT_AREAS } from "@/shared/mail-archive";
import { auditWho } from "@/shared/audit-caller";
import { Input, Select } from "@/web/components/ui/input";
import { describeAudit } from "@/web/components/app-bits";
import { fullDate, timeAgo } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";

const statusTone: Record<Delivery["status"], "ok" | "warn" | "bad" | "brand" | "neutral"> = {
  delivered: "ok", received: "ok", sent: "ok", forwarded: "brand", queued: "warn", failed: "bad", rejected: "bad",
  bounced: "bad", complained: "bad", delayed: "warn", suppressed: "neutral",
};

export function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const direction = params.get("direction") ?? "";
  const role = useMe().data?.organization?.role;
  const canViewAudit = hasWorkspacePermission(role, "security.audit.read");
  const canExport = hasWorkspacePermission(role, "security.audit.export");
  // R39: the audit log is for roles with security.audit.read (the server answers 403 otherwise).
  const tab = params.get("tab") === "audit" && canViewAudit ? "audit" : "deliveries";
  // R111: Audit log filters (area, person, dates) while MAIL_ARCHIVE_R111 is on; the export keeps them.
  const filtersOn = !!useConfig().data?.mailArchive;
  const af = new URLSearchParams();
  if (filtersOn) for (const k of ["area", "actor", "since", "until"]) { const v = params.get(k); if (v) af.set(k, v); }
  const afq = af.toString();
  const setFilter = (k: string, v: string) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); n.set("tab", "audit"); setParams(n, { replace: true }); };
  return (
    <>
      <PageHeader title="Activity" description="Every message that moved through your domains, and every change anyone made." />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="Activity type" className="inline-flex rounded-lg bg-fill p-0.5">
          {([["deliveries", "Delivery log"], ["audit", "Audit log"]] as const).filter(([t]) => t !== "audit" || canViewAudit).map(([t, l]) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setParams(t === "audit" ? { tab: t } : {})}
              className={cn("rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors max-sm:min-h-11", tab === t ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg")}>{l}</button>
          ))}
        </div>
        {tab === "deliveries" && (
          <div className="inline-flex rounded-lg border border-line p-0.5 text-[12.5px]">
            {[["", "All"], ["inbound", "Inbound"], ["outbound", "Outbound"]].map(([d, l]) => (
              <button key={d} type="button" aria-pressed={direction === d} onClick={() => setParams(d ? { direction: d } : {})} className={cn("rounded-md px-2.5 py-1 max-sm:min-h-11", direction === d ? "bg-fill text-fg" : "text-muted hover:text-fg")}>{l}</button>
            ))}
          </div>
        )}
        {tab === "audit" && canExport && (
          <div className="ml-auto flex gap-2 text-[12.5px]">
            <a href={`/api/org/audit/export?format=csv${afq ? `&${afq}` : ""}`} download className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 font-medium text-muted hover:bg-hover hover:text-fg max-sm:min-h-11">
              <IconDownload className="h-3.5 w-3.5" aria-hidden />Export CSV
            </a>
            <a href={`/api/org/audit/export?format=json${afq ? `&${afq}` : ""}`} download className="inline-flex items-center justify-center rounded-md border border-line px-2.5 py-1 font-medium text-muted hover:bg-hover hover:text-fg max-sm:min-h-11 max-sm:min-w-11">JSON</a>
          </div>
        )}
      </div>
      {tab === "audit" && filtersOn && (
        <div className="mb-4 grid gap-2 sm:grid-cols-4" role="group" aria-label="Filter the audit log">
          <Select aria-label="Area" value={params.get("area") ?? ""} onChange={(e) => setFilter("area", e.target.value)}>
            <option value="">All areas</option>
            {AUDIT_AREAS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </Select>
          <Input aria-label="Person" type="search" placeholder="Person's email" defaultValue={params.get("actor") ?? ""} maxLength={254}
            onKeyDown={(e) => { if (e.key === "Enter") setFilter("actor", e.currentTarget.value.trim()); }} onBlur={(e) => setFilter("actor", e.currentTarget.value.trim())} />
          <Input aria-label="From date" type="date" value={params.get("since") ?? ""} onChange={(e) => setFilter("since", e.target.value)} />
          <Input aria-label="To date" type="date" value={params.get("until") ?? ""} onChange={(e) => setFilter("until", e.target.value)} />
        </div>
      )}
      {tab === "deliveries" ? <Deliveries direction={direction} /> : <Audit query={afq} />}
    </>
  );
}

function useCursorList<T extends { createdAt: string }>(key: unknown[], path: string, pick: (r: unknown) => T[]) {
  return useInfiniteQuery({
    queryKey: key,
    initialPageParam: "",
    queryFn: async ({ pageParam }) => pick(await api.get(`${path}${path.includes("?") ? "&" : "?"}limit=50${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ""}`)),
    getNextPageParam: (last) => (last.length === 50 ? last[last.length - 1].createdAt : undefined),
  });
}

function TableSkeleton() {
  return <Card className="divide-y divide-line">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="flex gap-4 p-4"><Skeleton className="h-4 w-24" /><Skeleton className="h-4 flex-1" /><Skeleton className="h-4 w-16" /></div>)}</Card>;
}

const isLegacyInternal = (p: string) => p.length === 6 && p.startsWith("my") && p.endsWith("mail");
const providerLabel = (p: string) => (isLegacyInternal(p) ? "Multies" : ({ cloudflare: "Inbound", resend: "Outbound", internal: "Multies", connected: "Connected mailbox", smtp: "Connected mailbox", imap: "Connected mailbox" }[p] ?? p));

function Deliveries({ direction }: { direction: string }) {
  const q = useCursorList<Delivery>(["deliveries", direction], `/deliveries${direction ? `?direction=${direction}` : ""}`, (r) => (r as { deliveries: Delivery[] }).deliveries);
  const rows = q.data?.pages.flat() ?? [];
  if (q.isPending) return <TableSkeleton />;
  if (q.isError && !rows.length) return <Card><LoadError onRetry={() => q.refetch()} /></Card>;
  if (!rows.length) return <Card><EmptyState icon={<IconMail />} title="No deliveries yet" body="Inbound, outbound and forwarded mail will be logged here with its status and the reason behind it." /></Card>;
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Log entries">
        <table className="w-full min-w-[720px] text-[13px]">
          <thead><tr className="border-b border-line text-left text-xs text-subtle">
            <th scope="col" className="px-4 py-2.5 font-medium">When</th><th scope="col" className="px-4 py-2.5 font-medium">Route</th>
            <th scope="col" className="px-4 py-2.5 font-medium">Subject</th><th scope="col" className="px-4 py-2.5 font-medium">Status</th><th scope="col" className="px-4 py-2.5 font-medium">Detail</th>
          </tr></thead>
          <tbody className="divide-y divide-line">
            {rows.map((d) => (
              <tr key={d.id} className="hover:bg-hover">
                <td className="whitespace-nowrap px-4 py-3 text-muted" title={fullDate(d.createdAt)}>{timeAgo(d.createdAt)}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    {d.direction === "inbound" ? <IconArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-brand-hover" aria-label="Inbound" /> : <IconArrowUpRight className="h-3.5 w-3.5 shrink-0 text-ok" aria-label="Outbound" />}
                    <span className="max-w-44 truncate text-muted">{d.fromAddress}</span><IconArrowRight className="h-3.5 w-3.5 shrink-0 text-subtle" aria-label="to" /><span className="max-w-44 truncate">{d.toAddress}</span>
                  </div>
                </td>
                <td className="max-w-56 truncate px-4 py-3">{d.subject || <span className="text-subtle">(no subject)</span>}</td>
                <td className="px-4 py-3"><Badge tone={statusTone[d.status]}>{d.status}</Badge></td>
                <td className="max-w-72 truncate px-4 py-3 text-xs text-subtle" title={d.detail ?? ""}>{providerLabel(d.provider)}{d.detail ? ` · ${d.detail}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {q.isFetchNextPageError ? (
        <div className="border-t border-line p-3"><LoadErrorInline onRetry={() => q.fetchNextPage()} /></div>
      ) : q.isError ? (
        <div className="border-t border-line p-3"><LoadErrorInline onRetry={() => q.refetch()} /></div>
      ) : q.hasNextPage ? (
        <div className="border-t border-line p-2"><Button variant="ghost" className="w-full" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Load more</Button></div>
      ) : null}
    </Card>
  );
}

function Audit({ query = "" }: { query?: string }) {
  const q = useCursorList<AuditEntry>(["audit", query], `/org/audit${query ? `?${query}` : ""}`, (r) => (r as { entries: AuditEntry[] }).entries);
  const rows = q.data?.pages.flat() ?? [];
  if (q.isPending) return <TableSkeleton />;
  if (q.isError && !rows.length) return <Card><LoadError onRetry={() => q.refetch()} /></Card>;
  if (!rows.length && query) return <Card><EmptyState icon={<IconFileClock />} title="Nothing matches these filters" body="Try another area, person or date range." /></Card>;
  if (!rows.length) return <Card><EmptyState icon={<IconFileClock />} title="No activity yet" body="Changes to domains, mailboxes, aliases, keys and plans are recorded here." /></Card>;
  return (
    <Card className="divide-y divide-line">
      {rows.map((e) => {
        const { verb, object, subject } = describeAudit(e);
        const who = auditWho(e); // AIS1: a key by name and prefix, a connected app by name
        return (
          <div key={e.id} className="flex flex-col gap-1 px-4 py-3 text-[13px] sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0"><span className="font-medium">{subject ?? who.actor ?? "System"}</span> <span className="text-muted">{verb}</span>{object && <span className="font-medium"> {object}</span>}{who.via && <span className="text-subtle"> {who.via}</span>}</span>
            <span className="flex shrink-0 items-center gap-3 text-xs text-subtle">{e.ip && e.ip !== "unknown" && <span className="font-mono">{e.ip}</span>}<time dateTime={e.createdAt} title={fullDate(e.createdAt)}>{timeAgo(e.createdAt)}</time></span>
          </div>
        );
      })}
      {q.isFetchNextPageError ? (
        <div className="p-3"><LoadErrorInline onRetry={() => q.fetchNextPage()} /></div>
      ) : q.isError ? (
        <div className="p-3"><LoadErrorInline onRetry={() => q.refetch()} /></div>
      ) : q.hasNextPage ? (
        <div className="p-2"><Button variant="ghost" className="w-full" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Load more</Button></div>
      ) : null}
    </Card>
  );
}
