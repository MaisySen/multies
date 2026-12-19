import { useRef, useState } from "react";
import { handleTabKeys } from "@/web/lib/tab-keys";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import { useProgressiveList } from "@/web/components/ui/progressive-list";
import { useDebounced } from "@/web/lib/search";
import { CONTACT_TABS as TAB_LABEL } from "@/web/layouts/shell-nav";
import { useConfig } from "@/web/lib/queries"; // R126
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconArrowLeft, IconDownload, IconReceipt, IconBuilding, IconHandshake, IconMail, IconMore, IconPhone, IconPlus, IconTasks, IconTeam, IconTrash, IconUpload, IconVideo } from "@/web/components/ui/icon";
import { startMeeting } from "./meeting-start";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { requireText, useDialogs } from "@/web/components/ui/confirm";
import { formatLeadPhone } from "./leads/lead-format";
import { useRemoveCrmRecord } from "./crm-remove";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Textarea } from "@/web/components/ui/input";
import { Avatar, Badge, Card, EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { formatBytes, initials, mailDate, shortDate, timeAgo } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import type { Contact, Task } from "./data";
import { NoContactsArt, NoSearchResultsArt } from "@/web/components/illustrations"; // R36
import { aud, CrmTimeline, useCrmTimelineOn } from "./crm-timeline"; // R94
export { aud };
import { AddressCard, VisitsPlanner, useMapsOn } from "./maps-r115"; // R115
import { CompanyPicker, ImportContactsDialog, NewCompanyDialog, SegmentBar, filtersQuery, hasFilters, type SegFilters, type Segment } from "./crm-contacts-r94"; // R94
import { ContactPortalButton, PortalsTab, usePortalsOn } from "./portals"; // R120
import { useInvoicesOn } from "./invoices-r105"; // R105
import { SuggestionsTab, useCrmTd10On, useSuggestions } from "./crm-suggestions-td10"; // TD10
import { useCommandHandlers } from "@/web/lib/commands"; // TD10
import { walkRows } from "@/web/lib/crm-keys-td10"; // TD10
import { LoadError } from "@/web/components/load-error-t1g"; // T1G (T1-8)
import { isServerLoadError } from "@/web/lib/load-errors-t1g";
import { ReferencesPanel } from "@/web/components/mentions-td5"; // TD5
import { ScrollRow } from "@/web/components/ui/scroll-row"; // POL2
import { tr } from "@/web/i18n"; // R104B
import "@/web/i18n/w2/en-contacts"; // R104B

interface Company { id: string; name: string; domain: string | null; contactCount: number; lastContactAt: string | null }
interface ThreadRow { threadId: string; subject: string; lastAt: string; firstAt: string; count: number; lastDirection: "inbound" | "outbound"; snippet: string; messageId: string }
interface Deal { id: string; title: string; stage: string; value: number; contactId: string | null; companyId: string | null; expectedClose: string | null }
type TimelineItem = { kind: "thread"; at: string; thread: ThreadRow } | { kind: "task"; at: string; task: Task } | { kind: "deal"; at: string; deal: Deal };
type DirectoryContact = Contact & { isLead?: boolean; phoneE164?: string | null };
interface ContactDetail { contact: DirectoryContact; threads: ThreadRow[]; tasks: Task[]; deals: Deal[]; timeline: TimelineItem[] }


export function ContactsPage() {
  const [params, setParams] = useSearchParams();
  const contactParam = params.get("contact")?.trim();
  const maps = useMapsOn(); // R115
  const crmTd10 = useCrmTd10On(); // TD10: suggestions from mail
  const portalsOn = usePortalsOn().on; // R120
  const tab = params.get("tab") === "suggestions" && crmTd10 ? "suggestions" : params.get("tab") === "companies" ? "companies" : params.get("tab") === "portals" && portalsOn ? "portals" : params.get("tab") === "visits" && maps ? "visits" : "people"; // R120: portals; R115: visits
  const search = useRef<HTMLInputElement>(null);
  const [queries, setQueries] = useState<Partial<Record<keyof typeof TAB_LABEL, string>>>({});
  const raw = queries[tab] ?? "";
  const terms = useDebounced(queries);
  const q = tab === "portals" || !raw.trim() ? raw.trim() : terms[tab]?.trim() ?? "";
  const setQ = (value: string, scope: keyof typeof TAB_LABEL = tab) =>
    setQueries((prev) => ({ ...prev, [scope]: value }));
  const searchLabel = tab === "people" ? tr("contacts.search_contacts") : tab === "portals" ? tr("contacts.search_portals") : tr("contacts.search_companies");
  const clearSearch = <Button size="sm" variant="secondary" onClick={() => { setQ(""); search.current?.focus(); }}>{tr("mail.clear_search")}</Button>;
  const [adding, setAdding] = useState(false);
  const cfg = useConfig().data;
  const peopleOn = !!cfg?.peopleR126; // R126: Staff tab
  const crmLeadsOn = !!cfg?.crmLeadsV2; // CRM Leads v2 tabs
  const invoicesOn = useInvoicesOn(); // R105
  // R94: segments, filters, import and companies by hand (CRM_TIMELINE).
  const crm = useCrmTimelineOn();
  const [segment, setSegment] = useState<Segment | null>(null);
  const [directoryFilters, setFilters] = useState<SegFilters>({ membership: "contact" });
  const filters = crmLeadsOn ? directoryFilters : { ...directoryFilters, membership: undefined };
  const [importing, setImporting] = useState(false);
  const [newCompany, setNewCompany] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const qc = useQueryClient();
  const filtered = crm.on && (!!segment || hasFilters(filters));
  const people = useInfiniteQuery({
    queryKey: ["contacts", "directory", q, segment?.id ?? "", filters],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams(filtered && !segment ? filtersQuery(filters, q) : "");
      if (filtered && segment) params.set("segment", segment.id);
      if (!segment && filters.membership) params.set("membership", filters.membership);
      if (q) params.set("q", q);
      if (pageParam) params.set("offset", String(pageParam));
      return api.get<{ contacts: DirectoryContact[]; total: number }>(`${filtered ? "/crm" : ""}/contacts${params.size ? "?" + params : ""}`);
    },
    getNextPageParam: (last, _pages, offset) => {
      const next = offset + last.contacts.length;
      return last.contacts.length && next < last.total ? next : undefined;
    },
    select: ({ pages }) => ({
      total: pages[0].total,
      contacts: Array.from(new Map(pages.flatMap(p => p.contacts.map(c => [c.id, c] as const))).values()),
    }),
    enabled: !!cfg && tab === "people" && !contactParam,
  });
  const cleanup = useQuery({
    queryKey: ["contacts", "cleanup"],
    queryFn: () => api.get<{ count: number; contacts: { id: string; name: string; email: string }[] }>("/contacts/cleanup"),
    enabled: tab === "people" && !contactParam,
  });
  const suggestions = useSuggestions(crmTd10); // TD10: the tab count
  // TD10: CRM keys on Contacts (only bound while CRM_TD10 is on; the registry offers them only then).
  useCommandHandlers({
    "crm-next": () => walkRows(1),
    "crm-prev": () => walkRows(-1),
    "crm-new": () => { setAdding(true); },
    "crm-search": () => { if (!search.current) return false; search.current.focus(); },
    "crm-suggestions": () => { setParams({ tab: "suggestions" }); },
  }, crmTd10);
  const companies = useQuery({ queryKey: ["companies", q], queryFn: async () => (await api.get<{ companies: Company[] }>(`/companies${q ? `?q=${encodeURIComponent(q)}` : ""}`)).companies, enabled: tab === "companies" && !contactParam });
  const total = tab === "people" ? people.data?.contacts.length : tab === "companies" ? companies.data?.length : 0;
  const results = useProgressiveList(JSON.stringify([tab, q, segment?.id, filters]), raw.trim() === q && !contactParam ? total ?? 0 : 0);
  if (contactParam) {
    return <Navigate to={`/app/contacts/${encodeURIComponent(contactParam)}`} replace />;
  }
  return (
    <div>
      <PageHeader title={tr("nav.contacts")} description={tr("contacts.everyone_you_email_with_added_automatically_with")}
        actions={<div className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:[&>*]:justify-center max-sm:[&>*:last-child:nth-child(odd)]:col-span-2"><Link to="/app/deals" className="inline-flex h-9 items-center gap-2 rounded-lg border border-line px-3.5 text-sm hover:bg-elevated max-sm:h-11"><IconHandshake className="h-4 w-4" />{tr("nav.deals")}</Link>{invoicesOn && <Link to="/app/contacts/invoices" className="inline-flex h-9 items-center gap-2 rounded-lg border border-line px-3.5 text-sm hover:bg-elevated max-sm:h-11"><IconReceipt className="h-4 w-4" />{tr("contacts.invoices")}</Link>}{crm.on && (tab === "companies" ? <Button variant="secondary" onClick={() => setNewCompany(true)} data-testid="new-company"><IconBuilding className="h-4 w-4" />{tr("contacts.new_company")}</Button> : <Button variant="secondary" onClick={() => setImporting(true)} data-testid="import-contacts"><IconUpload className="h-4 w-4" />{tr("nav.import")}</Button>)}<Button onClick={() => setAdding(true)}><IconPlus className="h-4 w-4" />{tr("contacts.add_contact")}</Button></div>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {/* POL2 (HQ MB-326): one row that scrolls inside itself at phone widths, never wrapping or cutting Staff. */}
        <ScrollRow activeKey={tab} outerClassName="w-full sm:w-auto" className="flex rounded-lg bg-fill p-0.5 [&>*]:shrink-0 [&>*]:whitespace-nowrap">
          <div role="tablist" aria-label={tr("nav.contacts")} onKeyDown={handleTabKeys} className="inline-flex">
            {(["people", "companies", ...(portalsOn ? (["portals"] as const) : []), ...(maps ? (["visits"] as const) : []), ...(crmTd10 ? (["suggestions"] as const) : [])] as const).map((t) => (
              <button key={t} role="tab" tabIndex={tab === t ? 0 : -1} aria-selected={tab === t} onClick={() => setParams(t === "people" ? {} : { tab: t })} className={cn("rounded-md px-3 py-1.5 text-[13px] max-sm:min-h-11", tab === t ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg")} data-testid={`contacts-tab-${t}`}>{TAB_LABEL[t]}{t === "suggestions" && !!suggestions.data?.length && <span className="ml-1.5 rounded-full bg-brand/15 px-1.5 text-[11px] font-semibold text-fg" aria-label={tr("contacts.length_waiting", { length: suggestions.data.length })}>{suggestions.data.length}</span>}</button>
            ))}
          </div>
          {peopleOn && <Link to="/app/contacts/staff" className="rounded-md px-3 py-1.5 text-[13px] text-muted hover:text-fg max-sm:inline-flex max-sm:min-h-11 max-sm:items-center" data-testid="contacts-tab-staff">{tr("nav.staff")}</Link>}{/* R126 */}
          {crmLeadsOn && (
            <>
              <Link to="/app/leads" className="rounded-md px-3 py-1.5 text-[13px] text-muted hover:text-fg max-sm:inline-flex max-sm:min-h-11 max-sm:items-center" data-testid="contacts-tab-leads">Leads</Link>
              <Link to="/app/leads/sequences" className="rounded-md px-3 py-1.5 text-[13px] text-muted hover:text-fg max-sm:inline-flex max-sm:min-h-11 max-sm:items-center" data-testid="contacts-tab-sequences">Follow-Ups</Link>
              <Link to="/app/contacts/content" className="rounded-md px-3 py-1.5 text-[13px] text-muted hover:text-fg max-sm:inline-flex max-sm:min-h-11 max-sm:items-center" data-testid="contacts-tab-content">Sales Content</Link>
              <Link to="/app/leads/team" className="rounded-md px-3 py-1.5 text-[13px] text-muted hover:text-fg max-sm:inline-flex max-sm:min-h-11 max-sm:items-center" data-testid="contacts-tab-team">Revenue KPI</Link>
            </>
          )}
        </ScrollRow>
        {tab !== "visits" && tab !== "suggestions" && <Input ref={search} type="search" aria-label={searchLabel} placeholder={tab === "people" ? tr("contacts.search_by_name_or_email") : searchLabel} value={raw} onChange={(e) => setQ(e.target.value)} className="h-9 sm:max-w-xs" />}
        {tab === "people" && raw.trim() === q && people.data && <span className="text-[12.5px] text-subtle">{people.data.total} {people.data.total === 1 ? "person" : "people"}</span>}
      </div>
      {crm.on && tab === "people" && <SegmentBar segment={segment} setSegment={setSegment} filters={filters} setFilters={setFilters} />}
      {tab === "people" && (cleanup.data?.count ?? 0) > 0 && (
        <div data-testid="contacts-cleanup-banner" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-elevated px-3.5 py-2.5 text-[13px]">
          <span className="text-muted">
            <strong className="font-medium text-fg">{cleanup.data!.count}</strong> automated {cleanup.data!.count === 1 ? "sender address" : "sender addresses"} from old notifications or mailers can be removed.
          </span>
          <Button variant="secondary" size="sm" onClick={() => setConfirmCleanup(true)} data-testid="contacts-cleanup-open">
            Review &amp; clean up
          </Button>
        </div>
      )}
      {raw.trim() !== q ? <Skeleton className="h-48" /> : tab === "suggestions" ? <SuggestionsTab /> : tab === "portals" ? <PortalsTab query={q} /> : tab === "visits" ? <VisitsPlanner /> : tab === "people" ? (
        people.isError && !people.data ? <LoadError onRetry={() => people.refetch()} /> : people.isPending ? <Skeleton className="h-48" /> : !people.data?.contacts.length ? (
          <EmptyState icon={<IconTeam />} art={q ? <NoSearchResultsArt /> : <NoContactsArt />} title={q || filtered ? tr("contacts.nobody_matches") : tr("contacts.no_contacts_yet")} action={q ? clearSearch : undefined} body={q ? tr("contacts.try_another_person") : filtered ? "Nobody fits these filters right now. Change them or pick Everyone." : "When mail arrives or you send to someone outside your team, they show up here with their company."} />
        ) : (
          <Card className="divide-y divide-line overflow-hidden" data-testid="contact-list">
            {people.data.contacts.slice(0, results.limit).map((c) => (
              <Link key={c.id} to={`/app/contacts/${c.id}`} data-crm-row className="flex items-center gap-3 px-4 py-3 hover:bg-hover">
                <Avatar label={initials(contactName(c).replace(/^\+/, ""))} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2"><span className="truncate text-[14px] font-medium">{contactName(c)}</span>{crmLeadsOn && c.isLead === true && <Badge>Lead</Badge>}</div>
                  <div className="truncate text-[12.5px] text-muted">{c.name || c.displayName ? c.email || formatLeadPhone(c.phoneE164 || c.phone) : c.email && formatLeadPhone(c.phoneE164 || c.phone)}{c.company && <> · {c.company.name}</>}</div>
                </div>
                <div className="hidden text-right text-[12px] text-subtle sm:block">
                  <div>{c.messageCount} {c.messageCount === 1 ? "email" : "emails"}</div>
                  <div>{c.lastContactAt ? tr("contacts.last_lastcontactat", { lastContactAt: timeAgo(c.lastContactAt) }) : ""}</div>
                </div>
              </Link>
            ))}
          </Card>
        )
      ) : companies.isError && !companies.data ? <LoadError onRetry={() => companies.refetch()} /> : companies.isPending ? <Skeleton className="h-48" /> : !companies.data?.length ? (
        <EmptyState icon={<IconBuilding />} art={q ? <NoSearchResultsArt /> : <NoContactsArt />} title={q ? tr("contacts.no_matching_companies") : tr("contacts.no_companies_yet")} action={q ? clearSearch : undefined} body={q ? tr("contacts.try_another_company") : "Companies come from your contacts' work email domains. Free mail like Gmail never makes a company."} />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {companies.data.slice(0, results.limit).map((c) => (
            <Link key={c.id} to={crm.on ? `/app/contacts/companies/${c.id}` : `/app/contacts?company=${c.id}`} onClick={(e) => { if (crm.on) return; e.preventDefault(); setQ(c.domain ?? c.name, "people"); setParams({}); }} className="flex items-center gap-3 px-4 py-3 hover:bg-hover">
              <span className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-elevated"><IconBuilding className="h-4 w-4 text-muted" /></span>
              <div className="min-w-0 flex-1"><div className="text-[14px] font-medium">{c.name}</div><div className="text-[12.5px] text-muted">{c.domain}</div></div>
              <div className="text-right text-[12px] text-subtle">{c.contactCount} {c.contactCount === 1 ? "person" : "people"}</div>
            </Link>
          ))}
        </Card>
      )}
      {results.next}
      {tab === "people" && raw.trim() === q && people.hasNextPage && !results.next && (
        <div className="flex justify-center py-3">
          <Button variant="secondary" loading={people.isFetchingNextPage} disabled={people.isFetching} onClick={() => void people.fetchNextPage()}>
            {people.isFetchNextPageError ? "Retry loading contacts" : `Load more contacts (${total} of ${people.data?.total})`}
          </Button>
        </div>
      )}
      {adding && <AddContact onClose={() => setAdding(false)} />}
      {importing && <ImportContactsDialog onClose={() => setImporting(false)} />}
      {newCompany && <NewCompanyDialog onClose={() => setNewCompany(false)} />}
      <Dialog
        open={confirmCleanup}
        onClose={() => { if (!cleaning) setConfirmCleanup(false); }}
        title="Remove automated contacts"
        description={`Remove ${cleanup.data?.count ?? 0} automated sender addresses created from inbound mail? Manually saved contacts, contacts with notes, and deal contacts are kept.`}
      >
        <div className="space-y-3">
          <div className="max-h-56 overflow-y-auto rounded-lg border border-line divide-y divide-line">
            {(cleanup.data?.contacts ?? []).map((c) => (
              <div key={c.id} className="px-3 py-2 text-[12.5px]">
                <div className="font-medium text-fg">{c.name || c.email}</div>
                {c.name && <div className="text-subtle">{c.email}</div>}
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirmCleanup(false)} disabled={cleaning}>Cancel</Button>
            <Button
              loading={cleaning}
              data-testid="contacts-cleanup-confirm"
              onClick={async () => {
                setCleaning(true);
                try {
                  const res = await api.post<{ removed: number }>("/contacts/cleanup", {});
                  toast.success(`Removed ${res.removed} automated ${res.removed === 1 ? "contact" : "contacts"}`);
                  setConfirmCleanup(false);
                  await qc.invalidateQueries({ queryKey: ["contacts"] });
                } catch (err) {
                  showError(err as Error);
                } finally {
                  setCleaning(false);
                }
              }}
            >
              Remove automated contacts
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function contactName(c: DirectoryContact) {
  return c.displayName?.trim() || c.name?.trim() || c.email || formatLeadPhone(c.phoneE164 || c.phone) || "Unnamed contact";
}

function AddContact({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: "", name: "", phone: "", title: "" });
  const [busy, setBusy] = useState(false);
  const leads = useConfig().data?.crmLeadsV2;
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim());
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const r = await api.post<{ contact: Contact }>("/contacts", Object.fromEntries(Object.entries(form).filter(([, v]) => v)));
      await qc.invalidateQueries({ queryKey: ["contacts"] });
      navigate(`/app/contacts/${r.contact.id}`);
    } catch (e) { showError(e as Error); } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose} title={tr("contacts.add_a_contact")} footer={<><Button variant="secondary" onClick={onClose}>{tr("common.cancel")}</Button><Button loading={busy} disabled={!valid} onClick={submit}>{tr("contacts.add_contact")}</Button></>}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label={tr("common.email")}>{(f) => <Input {...f} type="email" required maxLength={254} autoFocus value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
        <Field label={tr("common.name")}>{(f) => <Input {...f} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("notifications.phone")}>{(f) => <Input {...f} type="tel" maxLength={40} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+61 4..." />}</Field>
          <Field label={tr("contacts.job_title")}>{(f) => <Input {...f} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}</Field>
        </div>
        {leads && !form.email.trim() && !form.title.trim() && (
          <Link className="inline-flex min-h-11 items-center text-sm text-brand underline" to="/app/leads" state={{ addLead: { name: form.name, phone: form.phone } }}>
            Add a phone-only lead
          </Link>
        )}
      </form>
    </Dialog>
  );
}

export function ContactPage() {
  const { prompt, dialogs } = useDialogs();
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ["contact", id], queryFn: () => api.get<ContactDetail>(`/contacts/${id}`) });
  const [notes, setNotes] = useState<string | null>(null);
  const crm = useCrmTimelineOn(); // R94
  const config = useConfig().data;
  const showCanonicalTimeline = config?.crmTimeline !== false;
  const maps = useMapsOn(); // R115
  const removal = useRemoveCrmRecord("contact", id, q.data ? contactName(q.data.contact) : "", () => navigate("/app/contacts"));
  const promote = useMutation({
    mutationFn: (contactId: string) => api.post<{ contactId: string; isLead: true }>(`/crm/leads/contacts/${encodeURIComponent(contactId)}/promote`),
    onSuccess: ({ contactId, isLead }) => {
      qc.setQueryData<ContactDetail>(["contact", contactId], (detail) => detail && { ...detail, contact: { ...detail.contact, isLead } });
      for (const key of [["contact", contactId], ["contacts"], ["crm-leads"], ["crm-leads-stats-by-source"]]) {
        void qc.invalidateQueries({ queryKey: key });
      }
      toast.success("Added to Leads");
    },
    onError: (err) => showError(err as Error),
  });
  if (q.isPending) return <div className="space-y-3"><Skeleton className="h-10 w-1/2" /><Skeleton className="h-64" /></div>;
  if (q.error && !isServerLoadError(q.error)) return <EmptyState icon={<IconTeam />} title={tr("contacts.contact_not_found")} body="It may have been removed." action={<Button onClick={() => navigate("/app/contacts")}>{tr("contacts.all_contacts")}</Button>} />;
  if (!q.data) return <LoadError onRetry={() => q.refetch()} />; // T1G (T1-8): a server failure is not "not found"
  const { contact: c, timeline, tasks, deals } = q.data;
  const saveNotes = async () => {
    if (notes === null || notes === c.notes) return;
    try { await api.patch(`/contacts/${c.id}`, { notes }); await qc.invalidateQueries({ queryKey: ["contact", id] }); } catch (e) { showError(e as Error); }
  };
  const makeDeal = async () => {
    const title = (await prompt({ title: tr("contacts.new_deal"), label: tr("contacts.deal_name"), initial: c.company ? `${c.company.name} deal` : `${contactName(c)} deal`, confirmLabel: tr("contacts.create_deal"), validate: requireText("a deal name") }))?.trim();
    if (!title) return;
    try { await api.post("/deals", { title, contactId: c.id }); await qc.invalidateQueries({ queryKey: ["contact", id] }); } catch (e) { showError(e as Error); }
  };
  return (
    <div>
      {dialogs}
      {removal.dialogs}
      <Link to="/app/contacts" className="mb-4 inline-flex items-center gap-1 text-[12.5px] max-sm:mb-2 max-sm:min-h-11 text-subtle hover:text-fg"><IconArrowLeft className="h-3.5 w-3.5" />{tr("nav.contacts")}</Link>
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <Avatar label={initials(contactName(c).replace(/^\+/, ""))} className="h-12 w-12 text-sm" />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <h1 className="large-title" data-testid="contact-name">{contactName(c)}</h1>
          <p className="text-[13.5px] text-muted">{[c.email, c.phone].filter((v) => v && v !== contactName(c)).join(" · ")}{c.title && <> · {c.title}</>}{c.company && <> · {crm.on ? <Link to={`/app/contacts/companies/${c.company.id}`} className="hover:text-fg hover:underline">{c.company.name}</Link> : c.company.name}</>}</p>
        </div>
        <div data-testid="contact-actions" className="ml-auto flex flex-wrap gap-2 max-lg:w-full max-sm:grid max-sm:grid-cols-2 max-sm:[&>*]:min-h-11 max-sm:[&>*]:justify-center max-sm:[&>*]:px-2">
          <Menu trigger={<Button variant="secondary" aria-label="More contact actions"><IconMore className="h-4 w-4" /></Button>}>
            <MenuItem danger disabled={removal.pending} onSelect={() => void removal.remove()} icon={<IconTrash />}>Delete contact</MenuItem>
          </Menu>
          <ContactPortalButton contactId={c.id} />
          {config?.crmLeadsV2 && c.isLead === false && (
            <Button variant="secondary" loading={promote.isPending} disabled={promote.isPending} onClick={() => promote.mutate(c.id)}>Add to Leads</Button>
          )}
          {config?.crmLeadsV2 && c.isLead === true && (
            <Link to={`/app/leads?contact=${encodeURIComponent(c.id)}`} className="inline-flex h-9 items-center gap-2 rounded-lg border border-line px-3.5 text-sm hover:bg-elevated">View in Leads</Link>
          )}
          {c.phone && /\d/.test(c.phone) && <a href={`tel:${c.phone.trim().replace(/(?!^)\+|[^+0-9]/g, "")}`} className="inline-flex h-9 items-center gap-2 rounded-lg border border-line px-3.5 text-sm hover:bg-elevated"><IconPhone className="h-4 w-4" />Call</a>}
          {c.email && <Link to={`/app/mail?compose=${encodeURIComponent(c.email)}`} className="inline-flex h-9 items-center gap-2 rounded-lg border border-line px-3.5 text-sm hover:bg-elevated max-sm:h-11"><IconMail className="h-4 w-4" />{tr("common.email")}</Link>}
          <Button variant="secondary" onClick={() => void startMeeting({ type: "contact", id: c.id }, navigate)}><IconVideo className="h-4 w-4" />{tr("mywork.meeting")}</Button>
          <Button variant="secondary" onClick={makeDeal}><IconHandshake className="h-4 w-4" />{tr("contacts.new_deal")}</Button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-6 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1fr)_300px]">
        {showCanonicalTimeline ? <div className="min-w-0"><LinkedContactDocs key={c.id} id={c.id} /><CrmTimeline type="contact" id={c.id} /></div> : (
        <section aria-label={tr("taskview.timeline")}>
          <h2 className="mb-3 text-[12px] font-semibold uppercase tracking-wide text-subtle">{tr("taskview.timeline")}</h2>
          {!timeline.length ? <p className="text-sm text-muted">{tr("contacts.nothing_yet")}</p> : (
            <ol className="relative space-y-3 border-l border-line pl-5" data-testid="contact-timeline">
              {timeline.map((i) => (
                <li key={`${i.kind}:${i.kind === "thread" ? i.thread.threadId : i.kind === "task" ? i.task.id : i.deal.id}`} className="relative">
                  <span className="absolute -left-[27px] top-3 grid h-3.5 w-3.5 place-items-center rounded-full border border-line-strong bg-surface" aria-hidden />
                  {i.kind === "thread" ? (
                    <Link to={`/app/mail?m=${i.thread.messageId}`} className="block rounded-lg border border-line bg-surface p-3 hover:border-line-strong">
                      <div className="flex items-center gap-2 text-[12px] text-subtle"><IconMail className="h-3.5 w-3.5" />{i.thread.count} {i.thread.count === 1 ? "email" : "emails"} · {i.thread.lastDirection === "inbound" ? tr("contacts.they_wrote_last") : tr("contacts.you_wrote_last")}<span className="ml-auto">{mailDate(i.thread.lastAt)}</span></div>
                      <div className="mt-1 text-[14px] font-medium">{i.thread.subject || tr("contacts.no_subject")}</div>
                      <p className="mt-0.5 line-clamp-2 text-[13px] text-muted">{i.thread.snippet}</p>
                    </Link>
                  ) : i.kind === "task" ? (
                    <Link to={`/app/tasks?view=list&task=${i.task.id}`} className="block rounded-lg border border-line bg-surface p-3 hover:border-line-strong">
                      <div className="flex items-center gap-2 text-[12px] text-subtle"><IconTasks className="h-3.5 w-3.5" />{tr("nav.task")} {i.task.ref}<span className="ml-auto">{shortDate(i.task.createdAt)}</span></div>
                      <div className="mt-1 flex items-center gap-2 text-[14px] font-medium">{i.task.title}<Badge>{i.task.statusName}</Badge></div>
                    </Link>
                  ) : (
                    <Link to="/app/deals" className="block rounded-lg border border-line bg-surface p-3 hover:border-line-strong">
                      <div className="flex items-center gap-2 text-[12px] text-subtle"><IconHandshake className="h-3.5 w-3.5" />{tr("contacts.deal")}<span className="ml-auto">{aud(i.deal.value)}</span></div>
                      <div className="mt-1 text-[14px] font-medium">{i.deal.title} <span className="text-[12.5px] font-normal capitalize text-muted">{i.deal.stage}</span></div>
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
        )}
        <aside className="min-w-0 space-y-4">
          {!showCanonicalTimeline && <LinkedContactDocs key={c.id} id={c.id} />}
          <Card className="p-4 text-[13px]">
            <dl className="grid grid-cols-[90px_1fr] gap-y-2">
              <dt className="text-subtle">{tr("contacts.emails")}</dt><dd>{c.messageCount}</dd>
              <dt className="text-subtle">{tr("contacts.first")}</dt><dd>{c.firstContactAt ? shortDate(c.firstContactAt) : tr("contacts.not_yet")}</dd>
              <dt className="text-subtle">{tr("contacts.last")}</dt><dd>{c.lastContactAt ? timeAgo(c.lastContactAt) : tr("contacts.not_yet")}</dd>
              <dt className="text-subtle">{tr("contacts.open_tasks")}</dt><dd>{tasks.filter((t) => t.status !== "done").length}</dd>
              <dt className="text-subtle">{tr("nav.deals")}</dt><dd>{deals.length ? aud(deals.reduce((n, d) => n + d.value, 0)) : tr("tasks.none")}</dd>
              <dt className="text-subtle">{tr("contacts.added")}</dt><dd className="capitalize">{c.source === "mail" ? tr("contacts.from_email") : c.source}</dd>
            </dl>
          </Card>
          {crm.on && <CompanyPicker contactId={c.id} companyId={c.company?.id ?? null} />}
          {maps && <AddressCard type="contact" id={c.id} />}
          <div>
            <label htmlFor="contact-notes" className="text-[12px] font-semibold uppercase tracking-wide text-subtle">{tr("contacts.notes")}</label>
            <Textarea id="contact-notes" className="mt-2 min-h-28 text-[13px]" value={notes ?? c.notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} placeholder={tr("contacts.what_matters_about_this_person")} />
          </div>
          <ContactFiles key={c.id} id={c.id} />
          <ReferencesPanel type="contact" id={c.id} className="mt-0" />
        </aside>
      </div>
    </div>
  );
}

function ContactFiles({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["contact-files", id], enabled: open,
    queryFn: () => api.get<{ files: { id: string; filename: string; sizeBytes: number; date: string; messageId: string; available: boolean }[] }>(`/contacts/${encodeURIComponent(id)}/files`),
  });
  return <Card className="overflow-hidden">
    <button type="button" className="flex min-h-11 w-full items-center justify-between px-4 text-sm font-medium hover:bg-hover"
      onClick={() => setOpen((v) => !v)} aria-expanded={open}>Files <span className="text-xs text-muted">{open ? "Hide" : "Show"}</span></button>
    {open && <div className="max-h-72 overflow-auto border-t border-line px-4" data-testid="contact-files">
      <p className="pt-3 text-xs text-muted">Recent attachments from mail you can open.</p>
      {q.isPending ? <Skeleton className="my-2 h-8" /> : q.isError ? <LoadError compact onRetry={() => void q.refetch()} /> :
        q.data.files.length ? <ul className="divide-y divide-line">{q.data.files.map((f) => <li key={f.id} className="flex items-center justify-between gap-2 py-2">
          <div className="min-w-0"><span className="block break-words text-sm">{f.filename}</span>
            <Link className="text-xs text-muted underline" to={`/app/mail?m=${encodeURIComponent(f.messageId)}`}>{mailDate(f.date)} · {formatBytes(f.sizeBytes)}</Link>
            {!f.available && <div className="text-xs text-muted">Download unavailable</div>}
          </div>
          {f.available && <a className="grid h-10 w-10 shrink-0 place-items-center rounded-lg hover:bg-hover" href={`/api/mail/attachments/${encodeURIComponent(f.id)}`} download={f.filename} aria-label={`Download ${f.filename}`}><IconDownload className="h-4 w-4" aria-hidden /></a>}
        </li>)}</ul> : <p className="py-3 text-sm text-muted">No email attachments for this contact yet.</p>}
    </div>}
  </Card>;
}

function LinkedContactDocs({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["linked-docs", "contact", id],
    enabled: open,
    queryFn: () => api.get<{ docs: { id: string; title: string }[] }>(`/docs?linkedType=contact&linkedId=${encodeURIComponent(id)}`),
  });
  return <Card className="mb-3 overflow-hidden">
    <button className="flex min-h-11 w-full items-center justify-between px-4 text-sm font-medium hover:bg-hover"
      onClick={() => setOpen(v => !v)} aria-expanded={open}>
      Linked Docs <span className="text-xs text-muted">{open ? "Hide" : "Show"}</span>
    </button>
    {open && <div className="max-h-64 overflow-auto border-t border-line px-4">
      {q.isPending ? <Skeleton className="my-2 h-8" /> : q.isError ? <LoadError compact onRetry={() => void q.refetch()} />
        : q.data.docs.length ? q.data.docs.map(d => <Link key={d.id} to={`/app/docs/${encodeURIComponent(d.id)}`}
          className="flex min-h-11 items-center border-b border-line py-2 text-sm text-brand last:border-0 hover:underline">
          {d.title || "Untitled"}
        </Link>) : <p className="py-3 text-sm text-muted">A brief created from this contact’s form response will appear here.</p>}
    </div>}
  </Card>;
}
