/** Booking page settings: weekly hours, slot rules and the public link, plus the bookings guests made. */
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useSearchParams } from "react-router";
import { ResourcesTab } from "./booking-plus/resources-tab";
import { PollsTab } from "./booking-plus/polls-tab";
import { EventsTab } from "./booking-plus/events-tab";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { IconCalendarClock, IconExternalLink, IconPlus, IconTrash } from "@/web/components/ui/icon";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { useConfig } from "@/web/lib/queries";
import { Button } from "@/web/components/ui/button";
import { useDialogs } from "@/web/components/ui/confirm";
import { Field, Input, Select, Textarea, TimeInput } from "@/web/components/ui/input";
import { Badge, Card, CopyButton, EmptyState, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { LoadError } from "@/web/components/load-error-t1g";
import { BOOKING_QUESTION_LENGTH, BOOKING_QUESTION_LIMIT, type BookingAnswer, type BookingQuestion } from "@/shared/booking-questions";
import { AddressCard, AddressField, useMapsOn, type Place } from "./maps-r115"; // R115

type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
type Hours = Partial<Record<Day, [string, string][]>>;
interface Page { id: string; slug: string; title: string; description: string; timezone: string; hours: Hours; questions: BookingQuestion[]; slotMin: number; bufferMin: number; maxDaysAhead: number; minNoticeMin: number; video: boolean; enabled: boolean; url: string }
interface Booking { id: string; startsAt: string; durationMin: number; name: string; email: string; note: string; answers?: BookingAnswer[]; status: "confirmed" | "cancelled"; meetingUrl: string | null }

const DAYS: [Day, string][] = [["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"], ["fri", "Friday"], ["sat", "Saturday"], ["sun", "Sunday"]];
const ZONES = (() => {
  const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  return fn ? fn("timeZone") : ["UTC", "America/New_York", "America/Los_Angeles", "America/Sao_Paulo", "Europe/London", "Europe/Berlin", "Asia/Kolkata", "Asia/Kathmandu", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland"];
})();
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const fmt = (s: string) => new Date(s).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const WEEKDAYS: [string, string] = ["09:00", "17:00"];

function BookingPageTab({ embedded = false }: { embedded?: boolean }) {
  const { confirm, dialogs } = useDialogs();
  const config = useConfig();
  const qc = useQueryClient();
  const enabled = !!config.data?.scheduling;
  const maps = useMapsOn(); // R115
  const page = useQuery({ queryKey: ["scheduling", "page"], enabled, queryFn: async () => (await api.get<{ page: Page | null }>("/scheduling/page")).page });
  // R115: the list pages through every upcoming booking (Load more), not only the first 100.
  const bookingPages = useInfiniteQuery({
    queryKey: ["scheduling", "bookings"], enabled, initialPageParam: "",
    queryFn: async ({ pageParam }) => api.get<{ bookings: Booking[]; nextCursor: string | null }>(`/scheduling/bookings?upcoming=1&status=confirmed&limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const bookings = { isLoading: bookingPages.isLoading, data: bookingPages.data?.pages.flatMap((p) => p.bookings) };
  const [draft, setDraft] = useState<Omit<Page, "url" | "id"> | null>(null);
  const [newPlace, setNewPlace] = useState<{ address: string; lat: number | null; lon: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  useEffect(() => {
    if (page.isSuccess && !draft) {
      setDraft(page.data ?? { slug: "", title: "", description: "", timezone: localZone(), questions: [], hours: { mon: [WEEKDAYS], tue: [WEEKDAYS], wed: [WEEKDAYS], thu: [WEEKDAYS], fri: [WEEKDAYS] }, slotMin: 30, bufferMin: 0, maxDaysAhead: 30, minNoticeMin: 120, video: true, enabled: true });
    }
  }, [page.isSuccess, page.data, draft]);

  if (config.isError) return <LoadError onRetry={() => void config.refetch()} />;
  if (config.isSuccess && !enabled) {
    return <Card><EmptyState icon={<IconCalendarClock />} title="Booking pages are off" body="Booking pages aren't switched on for this server yet. Ask whoever runs it to switch them on." /></Card>;
  }
  if (page.isError) return <LoadError onRetry={() => void page.refetch()} />;
  if (!draft) return <Skeleton className="h-64" />;

  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft({ ...draft, [k]: v });
  const setDay = (d: Day, on: boolean) => set("hours", { ...draft.hours, [d]: on ? [WEEKDAYS] : [] });
  const setTime = (d: Day, i: 0 | 1, v: string) => {
    const r = [...(draft.hours[d]?.[0] ?? WEEKDAYS)] as [string, string];
    r[i] = v;
    set("hours", { ...draft.hours, [d]: [r] });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.put<{ page: Page }>("/scheduling/page", { ...draft, id: page.data?.id, slug: draft.slug || undefined, title: draft.title || undefined });
      setDraft(r.page);
      qc.setQueryData(["scheduling", "page"], r.page);
      if (maps && newPlace?.address.trim()) {
        try {
          const { place } = await api.put<{ place: Place }>("/maps/places", { entityType: "scheduling_page", entityId: r.page.id, ...newPlace });
          qc.setQueryData(["place", "scheduling_page", r.page.id], place);
          setNewPlace(null);
        } catch {
          toast.error("Booking page saved. The meeting place did not save. Your address is kept here; choose Save changes to retry.");
          return;
        }
      } else {
        setNewPlace(null);
      }
      toast.success("Booking page saved.");
    } catch (err) { showError(err as Error); } finally { setBusy(false); }
  };
  const changeAvailability = async () => {
    if (!page.data || busy) return;
    setBusy(true);
    try {
      const { page: updated } = await api.put<{ page: Page }>("/scheduling/page", { id: page.data.id, enabled: !page.data.enabled });
      setDraft((current) => current && { ...current, enabled: updated.enabled });
      qc.setQueryData(["scheduling", "page"], updated);
      toast.success(updated.enabled ? "Bookings resumed." : "Bookings paused.");
    } catch (err) { showError(err as Error); } finally { setBusy(false); }
  };
  const removePage = async () => {
    if (!page.data || busy) return;
    if (!(await confirm({ title: "Remove this booking page?", description: "Its public link will stop working. Existing bookings, meetings and guest cancellation links will stay. You can create a new page with a different link.", confirmLabel: "Remove page", tone: "danger" }))) return;
    setBusy(true);
    try {
      await api.del(`/scheduling/page/${page.data.id}`);
      qc.setQueryData(["scheduling", "page"], null);
      setDraft(null);
      setNewPlace(null);
      toast.success("Booking page removed.");
    } catch (err) { showError(err as Error); } finally { setBusy(false); }
  };
  const cancel = async (b: Booking) => {
    if (cancellingId === b.id) return;
    if (!(await confirm({ title: `Cancel ${b.name}'s booking?`, description: `${fmt(b.startsAt)}. They will get an email saying it is cancelled.`, confirmLabel: "Cancel booking" }))) return;
    setCancellingId(b.id);
    try {
      await api.post(`/scheduling/bookings/${b.id}/cancel`);
      await qc.invalidateQueries({ queryKey: ["scheduling", "bookings"] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setCancellingId(null);
    }
  };
  const url = page.data?.url;

  return (
    <div className="max-w-4xl space-y-6">
      {dialogs}
      {!embedded && <PageHeader title="Booking page" description="Share a link so clients and partners can pick a time that suits you. Bookings become meetings with a video link." />}
      {url && (
        <Card className="flex flex-wrap items-center gap-3 p-4">
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] text-muted">Your public link</div>
            <a href={url} target="_blank" rel="noreferrer" className="block truncate text-sm font-medium text-fg underline decoration-brand underline-offset-2 hover:text-brand" data-testid="booking-link">{url}</a>
          </div>
          {!page.data?.enabled && <Badge tone="warn">Paused</Badge>}
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void changeAvailability()}>{page.data?.enabled ? "Pause bookings" : "Resume bookings"}</Button>
          <CopyButton value={url} label="Copy link" />
          <a href={url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-hover hover:text-fg">Open<IconExternalLink className="h-3.5 w-3.5" aria-hidden /></a>
        </Card>
      )}

      <form onSubmit={save} className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card className="p-4">
          <h2 className="mb-3 text-[15px] font-semibold">Weekly hours</h2>
          <div className="divide-y divide-line">
            {DAYS.map(([d, label]) => {
              const r = draft.hours[d]?.[0];
              return (
                <div key={d} className="flex min-h-12 flex-wrap items-center gap-3 py-2">
                  <Switch checked={!!r} onChange={(v) => setDay(d, v)} label={`Open on ${label}`} />
                  <span className="w-24 text-sm">{label}</span>
                  {r ? (
                    <div className="flex items-center gap-2 text-sm">
                      <TimeInput aria-label={`${label} from`} className="w-32" value={r[0]} onChange={(e) => setTime(d, 0, e.target.value)} step={900} />
                      <span className="text-muted">to</span>
                      <TimeInput aria-label={`${label} until`} className="w-32" value={r[1]} onChange={(e) => setTime(d, 1, e.target.value)} step={900} />
                    </div>
                  ) : <span className="text-sm text-subtle">Unavailable</span>}
                </div>
              );
            })}
          </div>
        </Card>

        <Card className="space-y-4 p-4">
          <Field label="Link">{(p) => <Input {...p} value={draft.slug} onChange={(e) => set("slug", e.target.value.toLowerCase())} placeholder="your-name" maxLength={40} />}</Field>
          <Field label="Title">{(p) => <Input {...p} value={draft.title} onChange={(e) => set("title", e.target.value)} placeholder="Intro call" maxLength={120} />}</Field>
          <Field label="Description">{(p) => <Textarea {...p} value={draft.description} onChange={(e) => set("description", e.target.value)} rows={2} maxLength={1000} />}</Field>
          <Field label="Time zone">{(p) => <Select {...p} value={draft.timezone} onChange={(e) => set("timezone", e.target.value)}>{[...new Set([draft.timezone, "UTC", ...ZONES])].map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}</Select>}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Meeting length">{(p) => <Select {...p} value={draft.slotMin} onChange={(e) => set("slotMin", Number(e.target.value))}>{[15, 30, 45, 60].map((n) => <option key={n} value={n}>{n} min</option>)}</Select>}</Field>
            <Field label="Buffer">{(p) => <Select {...p} value={draft.bufferMin} onChange={(e) => set("bufferMin", Number(e.target.value))}>{[0, 5, 10, 15, 30, 60].map((n) => <option key={n} value={n}>{n ? `${n} min` : "None"}</option>)}</Select>}</Field>
            <Field label="Book up to">{(p) => <Select {...p} value={draft.maxDaysAhead} onChange={(e) => set("maxDaysAhead", Number(e.target.value))}>{[7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>{n} days ahead</option>)}</Select>}</Field>
            <Field label="Notice">{(p) => <Select {...p} value={draft.minNoticeMin} onChange={(e) => set("minNoticeMin", Number(e.target.value))}>{([[0, "None"], [60, "1 hour"], [120, "2 hours"], [240, "4 hours"], [1440, "1 day"], [2880, "2 days"]] as [number, string][]).map(([n, l]) => <option key={n} value={n}>{l}</option>)}</Select>}</Field>
          </div>
          <div className="flex items-center justify-between text-sm"><span>Video link on each booking</span><Switch checked={draft.video} onChange={(v) => set("video", v)} label="Video link on each booking" /></div>
          {maps && (!page.data || newPlace) && <fieldset className="space-y-2 rounded-lg border border-line p-3">
            <legend className="px-1 text-sm font-medium">Meeting place</legend>
            <p className="text-[12.5px] text-muted">Optional. This address and directions will appear on your public booking page.</p>
            <AddressField label="Meeting place address" initial={newPlace?.address} onChange={setNewPlace} />
          </fieldset>}
          {maps && page.data && !newPlace && <AddressCard key={page.data.id} type="scheduling_page" id={page.data.id} title="Meeting place" hint="Optional. This address and directions appear on your public booking page." />}
          <fieldset className="space-y-2 rounded-lg border border-line p-3">
            <legend className="px-1 text-sm font-medium">Questions for guests</legend>
            <p className="text-[12.5px] text-muted">Add up to {BOOKING_QUESTION_LIMIT} optional questions. Answers appear in Upcoming bookings.</p>
            {draft.questions.map((question, i) => <div key={question.id} className="flex items-end gap-1.5">
              <Field label={`Question ${i + 1}`}>{(p) => <Input {...p} required maxLength={BOOKING_QUESTION_LENGTH} value={question.label} onChange={(e) => set("questions", draft.questions.map((q) => q.id === question.id ? { ...q, label: e.target.value } : q))} />}</Field>
              <Button size="icon" variant="ghost" aria-label={`Remove question ${i + 1}`} onClick={() => set("questions", draft.questions.filter((q) => q.id !== question.id))}><IconTrash className="h-4 w-4" aria-hidden /></Button>
            </div>)}
            {draft.questions.length < BOOKING_QUESTION_LIMIT && <Button size="sm" variant="secondary" onClick={() => set("questions", [...draft.questions, { id: crypto.randomUUID(), label: "" }])}><IconPlus className="h-4 w-4" aria-hidden />Add question</Button>}
          </fieldset>
          {!page.data && <div className="flex items-center justify-between text-sm"><span>Accept bookings</span><Switch checked={draft.enabled} onChange={(v) => set("enabled", v)} label="Accept bookings" /></div>}
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Saving..." : url ? "Save changes" : "Create booking page"}</Button>
          {page.data && <Button type="button" variant="ghost" className="w-full text-bad" disabled={busy} onClick={() => void removePage()}><IconTrash className="h-4 w-4" />Remove booking page</Button>}
        </Card>
      </form>

      <section aria-labelledby="bk-upcoming" className="space-y-3">
        <h2 id="bk-upcoming" className="text-[15px] font-semibold">Upcoming bookings</h2>
        {bookingPages.isError ? <LoadError onRetry={() => void bookingPages.refetch()} />
          : bookings.isLoading ? <Skeleton className="h-16" /> : !bookings.data?.length ? (
          <Card><EmptyState icon={<IconCalendarClock />} title="No bookings yet" body="When someone picks a time on your page it shows here and in Meetings." /></Card>
        ) : (
          <Card className="divide-y divide-line">
            {bookings.data.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="w-40 shrink-0 text-sm tabular-nums">{fmt(b.startsAt)}</div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{b.name}</div>
                  <div className="truncate text-[12.5px] text-muted">{b.email}{b.note ? ` · ${b.note}` : ""}</div>
                  {!!b.answers?.length && <details className="mt-1 text-[12.5px] text-muted">
                    <summary className="cursor-pointer">Guest answers ({b.answers.length})</summary>
                    <dl className="mt-2 space-y-2 [overflow-wrap:anywhere]">{b.answers.map((answer) => <div key={answer.id}>
                      <dt className="font-medium text-fg">{answer.label}</dt><dd className="whitespace-pre-wrap">{answer.value}</dd>
                    </div>)}</dl>
                  </details>}
                </div>
                {b.status === "cancelled" ? <Badge>Cancelled</Badge> : (
                  <>
                    {b.meetingUrl && <a href={b.meetingUrl} className="text-sm text-fg underline decoration-brand underline-offset-2 hover:text-brand">Meeting</a>}
                    <Button size="sm" variant="ghost" onClick={() => void cancel(b)} loading={cancellingId === b.id} disabled={cancellingId === b.id} aria-label={`Cancel booking with ${b.name}`}>Cancel</Button>
                  </>
                )}
              </div>
            ))}
            {bookingPages.hasNextPage && (
              <div className="p-2"><Button variant="ghost" className="w-full max-md:min-h-11" loading={bookingPages.isFetchingNextPage} onClick={() => bookingPages.fetchNextPage()} data-testid="bookings-more">Load more</Button></div>
            )}
          </Card>
        )}
      </section>
    </div>
  );
}

/* R92 Booking plus: with BOOKING_PLUS on, this page gains tabs (the tab lives in ?tab= so links and Back work). */

type BookingTab = "page" | "resources" | "polls" | "events";
const BOOKING_TABS: { id: BookingTab; label: string; line: string }[] = [
  { id: "page", label: "Booking page", line: "Share a link so clients and partners can pick a time that suits you." },
  { id: "resources", label: "Resources", line: "Book rooms, desks, vehicles and equipment, with rules your admins set." },
  { id: "polls", label: "Time polls", line: "Find a time that suits a group. People vote without an account." },
  { id: "events", label: "Events", line: "Free events with QR tickets, a waitlist and check in at the door." },
];

export function SchedulingPage() {
  const config = useConfig();
  const [params, setParams] = useSearchParams();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  if (!config.data?.bookingPlus) return <BookingPageTab />;
  const asked = params.get("tab") as BookingTab | null;
  const active: BookingTab = BOOKING_TABS.find((t) => t.id === asked)?.id ?? "page";
  const pick = (id: BookingTab) => setParams((p) => { const n = new URLSearchParams(p); if (id === "page") n.delete("tab"); else n.set("tab", id); return n; }, { replace: true });
  const onKey = (e: KeyboardEvent) => {
    const i = BOOKING_TABS.findIndex((t) => t.id === active);
    const n = BOOKING_TABS.length;
    const next = e.key === "ArrowRight" ? BOOKING_TABS[(i + 1) % n] : e.key === "ArrowLeft" ? BOOKING_TABS[(i - 1 + n) % n] : e.key === "Home" ? BOOKING_TABS[0] : e.key === "End" ? BOOKING_TABS[n - 1] : null;
    if (!next) return;
    e.preventDefault(); pick(next.id); refs.current[next.id]?.focus();
  };
  return (
    <div className="space-y-5">
      <PageHeader title="Booking" description={BOOKING_TABS.find((t) => t.id === active)!.line} />
      <div role="tablist" aria-label="Booking" onKeyDown={onKey} className="-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1" data-testid="booking-tabs">
        {BOOKING_TABS.map((t) => (
          <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab" id={`booking-tab-${t.id}`} aria-selected={active === t.id} aria-controls={`booking-panel-${t.id}`} tabIndex={active === t.id ? 0 : -1}
            onClick={() => pick(t.id)}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2.5 text-[14px] font-medium outline-none transition-colors duration-150 focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-11 ${active === t.id ? "border-brand text-fg" : "border-transparent text-muted hover:text-fg"}`}>{t.label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`booking-panel-${active}`} aria-labelledby={`booking-tab-${active}`}>
        {active === "resources" ? <ResourcesTab /> : active === "polls" ? <PollsTab /> : active === "events" ? <EventsTab /> : <BookingPageTab embedded />}
      </div>
    </div>
  );
}
