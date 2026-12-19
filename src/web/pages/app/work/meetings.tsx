import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { quickRetry } from "@/web/lib/quick-retry-pol1"; // POL1
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LiveKitRoom, VideoConference } from "@livekit/components-react";
import "@livekit/components-styles";
import { IconCalendarClock, IconCheck, IconCopy, IconDownload, IconEdit, IconMail, IconMegaphone, IconMinimize, IconPhoneOff, IconRepeat, IconTrash, IconVideo, IconVideoOff } from "@/web/components/ui/icon";
import { LoadFailure } from "@/web/components/load-error-t1g"; // POL1 (MB-312)
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { isoToZonedInput, tz, zonedDateTime, zonedInputToIso } from "@/web/lib/format";
import { showError } from "@/web/lib/show-error";
import { cn } from "@/web/lib/cn";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { useDialogs } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select } from "@/web/components/ui/input";
import { Badge, Card, CopyButton, EmptyState, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { Logo } from "@/web/components/logo";
import { formatCallChatMessage } from "@/web/components/linked-text";
import { MeetingNotes } from "./meeting-notes";
import { MeetingSuggestions } from "./meeting-suggest-td3"; // TD3
import { duration as formatElapsed, RecordingLayer, RecordingSection } from "./meeting-recording";
import { RecoverRecording } from "./video-vid2-ui"; // VID2
import { PhoneSaves } from "./video-phone-vid3"; // VID3
import { isPhoneDevice } from "@/web/lib/video-phone-vid3"; // VID3
import { useJoinFromDock } from "./call-r23";
import { CallPipButton, CallRoomExtras } from "./call-dock-r23";
import { beginCall, CallStage, leaveCall } from "./call-session-room"; // MEET fixes
import { meetingPageClosed, meetingPageOpened, setCallView, useCallElapsed, useCallSession, type CallSession } from "@/web/lib/call-session-meet"; // MEET fixes
import { OtherWorkspace, useAccountKept } from "./meeting-account-meet"; // MEET fixes
import { PreJoin, type JoinPrefs } from "./prejoin-r31";
import { askToJoin, GuestLobby, GuestsWaitSetting, LobbyRequests } from "./lobby-r32";
import { CallSidePanel, CallToolbar, useCallPanel } from "./call-panel-r31";
import { loadPrefs, roomMedia } from "@/web/lib/prejoin-prefs";
import { useConfig, useMe } from "@/web/lib/queries";
import { ReferencesPanel } from "@/web/components/mentions-td5"; // TD5
import { CallMinutesBanner, CallMinutesUsage } from "./call-minutes-r34"; // R34 (MB-171)
import { NoMeetingsArt } from "@/web/components/illustrations"; // R36
import { startMeetingNow } from "./meeting-start"; // R40 (MB-207)
import { FixedRoomsSection } from "./meeting-rooms-ui";
import { useWebinarOn, WebinarCard } from "./webinar-r114"; // R114
import { AskAboutButton, useAskAboutOn } from "@/web/components/ask-about-td1"; // TD1
import { tr } from "@/web/i18n"; // R104B
import "@/web/i18n/w2/en-meetings"; // R104B

export interface Meeting {
  id: string; title: string; room: string; startsAt: string; durationMin: number; endsAt: string; status: "scheduled" | "ended" | "cancelled";
  callDurationSec?: number | null;
  source: { type: "thread" | "task" | "contact"; id: string } | null; invitees: string[]; invitesSentAt: string | null; joinUrl: string; guestUrl: string; videoEnabled: boolean; guestsWait?: boolean; /** Review Z8 */ canReopen?: boolean;
  /** A weekly series. In the upcoming list each occurrence is its own entry with the series' id. */
  recurrence: Series | null;
  seriesStartsAt: string | null;
}
type Day = "mo" | "tu" | "we" | "th" | "fr" | "sa" | "su";
interface Series { interval: 1 | 2; days: Day[]; until: string | null; count: number | null; rrule: string; timezone: string; summary: string }
const DAYS: [Day, string][] = [["mo", "Mon"], ["tu", "Tue"], ["we", "Wed"], ["th", "Thu"], ["fr", "Fri"], ["sa", "Sat"], ["su", "Sun"]];
const dayOfInput = (local: string): Day => {
  if (!local || !/^\d{4}-\d{2}-\d{2}/.test(local)) return "mo";
  const idx = (new Date(`${local.slice(0, 10)}T12:00:00Z`).getUTCDay() + 6) % 7;
  return Number.isFinite(idx) && DAYS[idx] ? DAYS[idx][0] : "mo";
};

/** Repeat settings shared by scheduling and editing a series. Weekly only. */
interface RepeatState { every: "none" | "1" | "2"; days: Day[]; end: "never" | "until" | "count"; until: string; count: string }
const noRepeat = (): RepeatState => ({ every: "none", days: [], end: "never", until: "", count: "10" });
const repeatOf = (s: Series | null): RepeatState => s ? { every: String(s.interval) as "1" | "2", days: s.days, end: s.count ? "count" : s.until ? "until" : "never", until: s.until ?? "", count: String(s.count ?? 10) } : noRepeat();
const repeatBody = (r: RepeatState) => r.every === "none" ? null : {
  interval: Number(r.every), days: r.days, timezone: tz(),
  until: r.end === "until" && r.until ? r.until : null, count: r.end === "count" ? Number(r.count) || 1 : null,
};

function RepeatFields({ value, onChange, startDay }: { value: RepeatState; onChange: (v: RepeatState) => void; startDay: Day }) {
  const set = (p: Partial<RepeatState>) => onChange({ ...value, ...p });
  return (
    <div className="space-y-3">
      <Field label={tr("meetings.repeat")}>{(fp) => (
        <Select {...fp} value={value.every} onChange={(e) => set({ every: e.target.value as RepeatState["every"] })}>
          <option value="none">{tr("meetings.does_not_repeat")}</option>
          <option value="1">{tr("meetings.every_week")}</option>
          <option value="2">{tr("meetings.every_2_weeks")}</option>
        </Select>
      )}</Field>
      {value.every !== "none" && (
        <>
          <div role="group" aria-label={tr("notifications.days")} className="flex flex-wrap gap-1.5">
            {DAYS.map(([d, label]) => {
              const on = d === startDay || value.days.includes(d);
              return (
                <button key={d} type="button" aria-pressed={on} disabled={d === startDay}
                  onClick={() => set({ days: on ? value.days.filter((x) => x !== d) : [...value.days, d] })}
                  className={`h-8 min-w-11 rounded-full border px-2.5 text-[12.5px] font-medium transition-colors ${on ? "border-brand bg-brand text-white" : "border-line text-muted hover:bg-hover"} disabled:cursor-default`}>
                  {label}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-[1fr_1fr] gap-3">
            <Field label={tr("meetings.ends")}>{(fp) => (
              <Select {...fp} value={value.end} onChange={(e) => set({ end: e.target.value as RepeatState["end"] })}>
                <option value="never">{tr("meetings.never")}</option>
                <option value="until">{tr("meetings.on_a_date")}</option>
                <option value="count">{tr("meetings.after_a_number_of_meetings")}</option>
              </Select>
            )}</Field>
            {value.end === "until" && <Field label={tr("meetings.last_day")}>{(fp) => (<Input {...fp} type="date" value={value.until} onChange={(e) => set({ until: e.target.value })} />)}</Field>}
            {value.end === "count" && <Field label={tr("calendar.meetings")}>{(fp) => (<Input {...fp} type="number" min={1} max={520} value={value.count} onChange={(e) => set({ count: e.target.value })} />)}</Field>}
          </div>
        </>
      )}
    </div>
  );
}
interface Join { url: string; token: string; room: string; meeting?: { id: string } }

const when = zonedDateTime;

function CallElapsedTimer({ connectedAt }: { connectedAt?: number | null }) {
  const text = useCallElapsed(connectedAt);
  return (
    <span data-testid="call-elapsed" className="inline-flex items-center rounded-full bg-white/10 px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-white/85">
      {text}
    </span>
  );
}

/**
 * The call, with the Round 31 side panel (Notes, So far). A connect that never succeeded shows a
 * message instead of silently leaving; once connected, a disconnect leaves.
 */
function Room({ join, onLeave, onMinimize, prefs, member, guestToken, guestUrl, title, session }: { join: Join; onLeave: () => void; onMinimize?: () => void; prefs?: JoinPrefs; member: boolean; guestToken?: string; guestUrl?: string; title?: string;
  /** MEET fixes: a member's call is the tab's call session, so leaving this page keeps it (in the floating window). */
  session?: CallSession }) {
  const meetingId = session?.meetingId ?? join.meeting?.id;
  const panel = useCallPanel(meetingId, member);
  const connected = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [roomEl, setRoomEl] = useState<HTMLElement | null>(null);
  const media = useMemo(() => roomMedia(prefs ?? loadPrefs()), [prefs]);
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  const handleConnected = useCallback(() => { connected.current = true; }, []);
  const handleError = useCallback((e: Error) => { if (!connected.current) setFailed(e.message); }, []);
  const handleDisconnected = useCallback(() => {
    if (connected.current) onLeaveRef.current();
    else setFailed("disconnected");
  }, []);
  const copyInvite = async () => {
    if (!guestUrl) return;
    try {
      await navigator.clipboard?.writeText(guestUrl);
      setCopiedLink(true);
      toast.success("Invite link copied");
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch { toast.error("Couldn't copy invite link"); }
  };
  return (
    // MPLAT-97 + R49 mobile: dark Zoom/Teams cinema shell; fills the phone screen edge to edge cleanly.
    <div
      ref={setRoomEl}
      className={cn(
        "flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0f1117] text-white shadow-xl",
        member
          ? "max-md:fixed max-md:inset-x-0 max-md:bottom-[var(--tabbar-h,0px)] max-md:top-[calc(3rem+env(safe-area-inset-top))] max-md:z-20 max-md:rounded-none max-md:border-0"
          : "max-md:fixed max-md:inset-0 max-md:z-30 max-md:rounded-none max-md:border-0",
      )}
      data-testid="call-screen"
    >
      <header
        data-testid="call-header-bar"
        className="flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#14171f]/95 px-3 py-2 backdrop-blur sm:px-4"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full ring-2", session?.state === "reconnecting" ? "bg-amber-400 ring-amber-400/25 animate-pulse" : "bg-ok ring-ok/25")} aria-hidden />
          <h1 className="min-w-0 truncate text-[14.5px] font-semibold tracking-[-0.01em] text-white sm:text-[15.5px]">{title ?? tr("meetings.video_meeting")}</h1>
          <CallElapsedTimer connectedAt={session?.connectedAt} />
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 sm:gap-2">
          {member && guestUrl && (
            <button
              type="button"
              onClick={() => void copyInvite()}
              data-testid="call-copy-link"
              aria-label="Copy invite link"
              title="Copy invite link"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-[12.5px] font-medium text-white/90 transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-11 max-sm:min-w-11 max-sm:px-3"
            >
              {copiedLink ? <IconCheck className="h-3.5 w-3.5 text-ok" aria-hidden /> : <IconCopy className="h-3.5 w-3.5" aria-hidden />}
              <span className="max-sm:sr-only">{copiedLink ? "Copied" : "Copy link"}</span>
            </button>
          )}
          <span data-rec-slot="" className="contents" />
          <CallPipButton root={roomEl} onLeave={onLeave} title={title ?? tr("meetings.video_meeting")} showLabel className="h-8 bg-white/10 px-2.5 text-white/90 hover:bg-white/15 max-sm:min-h-11 max-sm:min-w-11 max-sm:px-3" testId="meeting-popout" />
          {member && session && (
            <button
              type="button"
              onClick={() => { if (onMinimize) onMinimize(); else setCallView(session.meetingId, "dock"); }}
              data-testid="meeting-minimize"
              aria-label="Minimize call"
              title="Minimize call"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-[12.5px] font-medium text-white/90 transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-11 max-sm:min-w-11 max-sm:px-3"
            >
              <IconMinimize className="h-3.5 w-3.5" aria-hidden />
              <span className="max-sm:sr-only">Minimize</span>
            </button>
          )}
          <CallToolbar tab={panel.tab} setTab={panel.setTab} member={member} cinema />
          <button
            type="button"
            onClick={onLeave}
            data-testid="meeting-leave"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[#dc2626] px-3.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#b91c1c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-11 max-sm:px-3.5"
          >
            <IconPhoneOff className="h-3.5 w-3.5" aria-hidden />
            <span>{tr("meetings.leave")}</span>
          </button>
        </div>
      </header>
      <div className={cn("relative flex min-h-0 flex-1 flex-col md:flex-row", "md:h-[calc(100dvh-180px)] md:min-h-[480px]")}>
        <div data-lk-theme="default" className="relative min-h-[360px] min-w-0 flex-1 overflow-hidden bg-[#0f1117] max-md:min-h-0" data-testid="meeting-room">
          <div data-rec-overlay-slot="" className="pointer-events-none absolute inset-x-0 top-2 z-20 flex flex-col items-center gap-2 px-3" />
          {session?.state === "reconnecting" && (
            <div role="status" className="absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-full bg-amber-500/95 px-3.5 py-1 text-[12px] font-semibold text-black shadow-lg" data-testid="call-reconnecting">
              Reconnecting to call...
            </div>
          )}
          {session ? (
            session.state === "failed" ? (
              <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 bg-[#10131a] p-6 text-center text-[13px] text-white/85" data-testid="meeting-connect-failed">
                <p>{tr("meetings.couldn_t_connect_to_the_call_check_your_connecti")}</p>
                <Button variant="secondary" onClick={onLeave}>{tr("common.back")}</Button>
              </div>
            ) : (
              <CallStage session={session}>
                <VideoConference chatMessageFormatter={formatCallChatMessage} />
                <CallRoomExtras meetingId={meetingId} reportOnUnmount={false} />
              </CallStage>
            )
          ) : failed ? (
            <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 bg-[#10131a] p-6 text-center text-[13px] text-white/85" data-testid="meeting-connect-failed">
              <p>{tr("meetings.couldn_t_connect_to_the_call_check_your_connecti")}</p>
              <Button variant="secondary" onClick={onLeave}>{tr("common.back")}</Button>
            </div>
          ) : (
            <LiveKitRoom serverUrl={join.url} token={join.token} connect video={media.video} audio={media.audio} options={media.options}
              onConnected={handleConnected}
              onError={handleError}
              onDisconnected={handleDisconnected} style={{ height: "100%" }}>
              <RecordingLayer join={join} title={title} member={false} />
              <VideoConference chatMessageFormatter={formatCallChatMessage} />
              <CallRoomExtras meetingId={meetingId} />
            </LiveKitRoom>
          )}
          {member && <LobbyRequests meetingId={meetingId} className="absolute right-3 top-3 z-30" />}
          {member && <CallMinutesBanner meetingId={meetingId} className="absolute bottom-20 left-3 z-30" />}
        </div>
        {panel.tab && (
          <div className="flex shrink-0 md:border-l md:border-white/10 max-md:absolute max-md:inset-x-2 max-md:bottom-[76px] max-md:top-2 max-md:z-40 max-md:[&>aside]:elev-3">
            <CallSidePanel meetingId={meetingId} guestToken={guestToken} member={member} tab={panel.tab} onClose={panel.close} so={panel.so} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Round 31: the pre-join footnote (recording is always visible to everyone in the call). */
const PREJOIN_NOTE = "Press Enter to join. If the call is recorded, you see a banner while it is on.";

/** POL5 (MB-363): read when shown, so it follows the picked language. */
const videoOff = () => tr("meetings.video_off");

export function MeetingsPage() {
  const scheduling = useConfig().data?.scheduling;
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ["meetings"], ...quickRetry, queryFn: () => api.get<{ meetings: Meeting[]; videoEnabled: boolean }>("/meetings") });
  // Weekly series come back as one entry per upcoming occurrence (worked out on the server, nothing stored).
  const soon = useQuery({ queryKey: ["meetings", "upcoming"], queryFn: () => api.get<{ meetings: Meeting[] }>("/meetings?upcoming=1") });
  // R79: the shell's Create menu opens Schedule a meeting with ?new=1.
  const [open, setOpen] = useState(() => params.get("new") === "1");
  useEffect(() => {
    if (params.get("new") === "1") setOpen(true);
  }, [params]);
  const closeDialog = () => {
    setOpen(false);
    if (params.get("new") === "1") {
      setParams((p) => { p.delete("new"); return p; }, { replace: true });
    }
  };
  const [starting, setStarting] = useState(false);
  const [asWebinar, setAsWebinar] = useState(false); // POL1 (MB-318): the Webinar button opens Schedule with webinar mode on
  const webinarOn = useWebinarOn();
  const navigate = useNavigate();
  const now = Date.now();
  const upcoming = (soon.data?.meetings ?? q.data?.meetings ?? []).filter((m) => m.status === "scheduled" && new Date(m.endsAt).getTime() > now - 3600_000).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const upcomingIds = new Set(upcoming.map((m) => m.id));
  const past = q.data?.meetings.filter((m) => !upcomingIds.has(m.id)) ?? [];
  return (
    <div>
      <PageHeader title={tr("calendar.meetings")} description={tr("meetings.video_meetings_in_the_browser_started_from_a_thr")} actions={<div className="flex flex-wrap items-center gap-2">{scheduling && <Link className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-line px-3.5 text-sm hover:bg-elevated max-sm:min-h-11" to="/app/scheduling"><IconCalendarClock className="h-4 w-4" aria-hidden />Booking page</Link>}<Button variant="secondary" className="max-sm:min-h-11" onClick={() => { setAsWebinar(false); setOpen(true); }} data-testid="meeting-schedule"><IconCalendarClock className="h-4 w-4" />{tr("myday.schedule")}</Button>{webinarOn && <Button variant="secondary" className="max-sm:min-h-11" onClick={() => { setAsWebinar(true); setOpen(true); }} data-testid="meeting-new-webinar"><IconMegaphone className="h-4 w-4" />{tr("meetings.webinar")}</Button>}<Button className="max-sm:min-h-11" onClick={() => { setStarting(true); void startMeetingNow(navigate).finally(() => setStarting(false)); }} loading={starting} data-testid="meeting-start-now"><IconVideo className="h-4 w-4" />{tr("meetings.start_now")}</Button></div>} />
      <CallMinutesUsage className="-mt-3 mb-4" />
      {q.data && !q.data.videoEnabled && <Card className="mb-4 flex items-start gap-3 p-4 text-[13px] text-muted" data-testid="meetings-off"><IconVideoOff className="mt-0.5 h-4 w-4 shrink-0" />{videoOff()}</Card>}
      {q.isPending ? <Skeleton className="h-40" /> : q.error || !q.data ? <Card data-testid="meetings-error"><LoadFailure error={q.error} onRetry={() => q.refetch()} block /></Card> : !q.data.meetings.length ? (
        <Card><EmptyState icon={<IconVideo />} art={<NoMeetingsArt />} title={tr("meetings.no_meetings_yet")} body={tr("meetings.empty_body")} /></Card>
      ) : (
        <div className="space-y-6">
          {[[tr("meetings.upcoming"), upcoming], [tr("meetings.earlier"), past]].map(([label, list]) => (list as Meeting[]).length ? (
            <section key={label as string}>
              <h2 className="mb-2 px-1 text-[12px] font-semibold uppercase tracking-wide text-subtle">{label as string}</h2>
              <Card className="divide-y divide-line">
                {(list as Meeting[]).map((m) => (
                  <Link key={`${m.id}:${m.startsAt}`} to={`/app/meetings/${m.id}`} className="flex items-center gap-3 px-4 py-3 transition-colors duration-150 ease-out first:rounded-t-xl last:rounded-b-xl hover:bg-hover focus-visible:bg-hover focus-visible:outline-none max-sm:min-h-14" data-testid="meeting-row">
                    {m.recurrence ? <IconRepeat className="h-4 w-4 shrink-0 text-muted" aria-label={tr("meetings.repeats")} /> : <IconCalendarClock className="h-4 w-4 shrink-0 text-muted" />}
                    <div className="min-w-0 flex-1"><div className="truncate text-[14px] font-medium">{m.title}</div><div className="text-[12.5px] text-muted">{when(m.startsAt)} · {m.callDurationSec == null ? `${m.durationMin} ${tr("meetings.min")}` : formatElapsed(m.callDurationSec)}{m.invitees.length ? ` · ${tr("meetings.guest_count", { count: m.invitees.length })}` : ""}{m.recurrence ? ` · ${m.recurrence.summary}` : ""}</div></div>
                    {m.status !== "scheduled" && <Badge>{m.status === "ended" ? tr("meetings.ended") : tr("meetings.cancelled")}</Badge>}
                    {m.invitesSentAt && <Badge tone="ok">{tr("meetings.invited")}</Badge>}
                  </Link>
                ))}
              </Card>
            </section>
          ) : null)}
        </div>
      )}
      <FixedRoomsSection />
      <ScheduleDialog key={asWebinar ? "webinar" : "meeting"} open={open} webinar={asWebinar} webinarOn={webinarOn} onClose={closeDialog} onMade={(id) => { void qc.invalidateQueries({ queryKey: ["meetings"] }); void qc.invalidateQueries({ queryKey: ["meetings", "upcoming"] }); navigate(`/app/meetings/${id}`); }} />
    </div>
  );
}

function defaultStartInput() {
  const d = new Date(Date.now() + 3600_000);
  d.setUTCMinutes(0, 0, 0);
  return isoToZonedInput(d);
}

function ScheduleDialog({ open, onClose, onMade, webinar: startAsWebinar = false, webinarOn = false }: { open: boolean; onClose: () => void; onMade: (id: string) => void; webinar?: boolean; webinarOn?: boolean }) {
  const [title, setTitle] = useState("");
  const [webinar, setWebinar] = useState(startAsWebinar); // POL1 (MB-318)
  const [at, setAt] = useState(defaultStartInput);
  const [duration, setDuration] = useState("30");
  const [guests, setGuests] = useState("");
  const [repeat, setRepeat] = useState<RepeatState>(noRepeat);
  const [busy, setBusy] = useState(false);
  const formId = useId();

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setWebinar(startAsWebinar);
    setAt(defaultStartInput());
    setDuration("30");
    setGuests("");
    setRepeat(noRepeat());
  }, [open, startAsWebinar]);

  const hasGuests = guests.trim().length > 0;
  const isWebinar = webinar && webinarOn;

  const save = async (send: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const invitees = guests.split(/[\s,;]+/).map((g) => g.trim()).filter(Boolean);
      const r = await api.post<{ meeting: Meeting; invites: { status: string } | null }>("/meetings", {
        title: title || undefined,
        startsAt: zonedInputToIso(at),
        durationMin: Number(duration),
        invitees,
        sendInvites: !isWebinar && send && invitees.length > 0,
        ...(repeat.every !== "none" ? { recurrence: repeatBody(repeat) } : {}),
      });
      if (r.invites?.status === "sent") toast.success(tr("meetings.invites_sent"));
      // POL1 (MB-318): webinar mode in the same step BEFORE sending standard meeting invites.
      if (isWebinar) {
        try { await api.patch(`/webinars/${r.meeting.id}`, { enabled: true }); toast.success(tr("meetings.webinar_scheduled_share_the_registration_link_fr")); }
        catch (e) { showError(e as Error); }
      }
      onClose(); onMade(r.meeting.id);
    } catch (e) { showError(e as Error); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title={isWebinar ? tr("meetings.schedule_a_webinar") : tr("meetings.schedule_a_meeting")} footer={hasGuests && !isWebinar ? <><Button variant="ghost" onClick={() => void save(false)} loading={busy}>{tr("meetings.save_without_inviting")}</Button><Button type="submit" form={formId} loading={busy}>{tr("meetings.save_and_send_invites")}</Button></> : <><Button variant="ghost" onClick={onClose}>{tr("common.cancel")}</Button><Button type="submit" form={formId} loading={busy}>{tr("meetings.save_without_inviting")}</Button></>}>
      <form id={formId} onSubmit={(e) => { e.preventDefault(); void save(hasGuests && !isWebinar); }} className="space-y-3">
        <Field label={tr("common.title")}>{(fp) => (<Input {...fp} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={isWebinar ? tr("meetings.webinar") : tr("mywork.meeting")} />)}</Field>
        {webinarOn && (
          <div className="flex items-start justify-between gap-3 rounded-lg border border-line p-3" data-testid="schedule-webinar">
            <div className="min-w-0 text-[13px]"><div className="font-medium text-fg">{tr("meetings.make_it_a_webinar")}</div><div className="text-muted">{tr("meetings.hosts_and_panelists_are_on_stage_everyone_else_r")}</div></div>
            <Switch checked={webinar} onChange={setWebinar} label={tr("meetings.make_it_a_webinar")} />
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
          <Field label={`Starts (${tz()})`}>{(fp) => (<Input {...fp} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />)}</Field>
          <Field label={tr("meetings.minutes")}>{(fp) => (<Input {...fp} type="number" min={5} max={480} value={duration} onChange={(e) => setDuration(e.target.value)} />)}</Field>
        </div>
        <RepeatFields value={repeat} onChange={setRepeat} startDay={dayOfInput(at)} />
        <Field label={tr("tasks.guests")} hint={tr("meetings.email_addresses_separated_by_commas_each_gets_a")}>{(fp) => (<Input {...fp} value={guests} onChange={(e) => setGuests(e.target.value)} placeholder="maria@blueharbor.co" />)}</Field>
      </form>
    </Dialog>
  );
}

export function MeetingPage() {
  const askOn = useAskAboutOn(); // TD1
  const { id } = useParams();
  const navigate = useNavigate();
  const { confirm, dialogs } = useDialogs();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["meeting", id], queryFn: async () => (await api.get<{ meeting: Meeting }>(`/meetings/${id}`)).meeting });
  // MEET fixes: the call is the tab's call session. Leaving this page keeps it in the floating window, coming back shows it here.
  const session = useCallSession();
  const call = session && session.meetingId === id ? session : null;
  useEffect(() => { meetingPageOpened(id); return () => meetingPageClosed(id); }, [id]);
  const accountKept = useAccountKept();
  const [busy, setBusy] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState<"scheduled" | "ended" | "cancelled" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const cfg = useConfig().data;
  // VID3: on a phone, videos recorded in the call wait here for a Save tap after hanging up.
  const phonePage = !!(cfg?.videoRecVid2 && cfg?.videoPhoneVid3) && typeof navigator !== "undefined" && isPhoneDevice({ ua: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints });
  const meetTd3 = !!cfg?.meetTd3; // TD3: meetings to tasks
  // Round 31: Join now opens the pre-join screen; its choices carry into the call.
  // R40 (MB-207): Start now opens the meeting with ?join=1, straight to the camera and name check.
  const [prejoin, setPrejoin] = useState(() => new URLSearchParams(window.location.search).get("join") === "1");
  const [prefs, setPrefs] = useState<JoinPrefs | undefined>();
  const me = useMe();
  const webinarOn = useWebinarOn();
  const m = q.data;
  const inCall = useQuery({
    queryKey: ["call-status", id], enabled: prejoin && !!id, refetchInterval: prejoin ? 15_000 : false,
    queryFn: () => api.get<{ participants: { name: string }[] }>(`/chat/calls/${id}`),
  });
  const enter = async (p?: JoinPrefs) => {
    setBusy(true);
    try {
      const j = await api.post<Join>(`/meetings/${id}/join`, p?.name ? { name: p.name } : {});
      beginCall({ meetingId: id!, title: m?.title ?? "", path: `/app/meetings/${id}`, returnPath: "/app/meetings", join: j, prefs: p, view: "full" });
      setPrefs(p); setPrejoin(false);
    } catch (e) { showError(e as Error); } finally { setBusy(false); }
  };
  useJoinFromDock(!!m?.videoEnabled && m.status === "scheduled" && !call, () => void enter(), id); // Round 23 (?fromDock=1)
  const invite = async () => {
    if (inviting) return;
    setInviting(true);
    try { const r = await api.post<{ status: string }>(`/meetings/${id}/invite`, {}); toast.success(r.status === "sent" ? tr("meetings.invites_sent") : tr("meetings.invites_are_waiting_for_approval")); void qc.invalidateQueries({ queryKey: ["meeting", id] }); } catch (e) { showError(e as Error); } finally { setInviting(false); }
  };
  const setStatus = async (status: "scheduled" | "ended" | "cancelled") => {
    if (updatingStatus) return;
    if (status === "cancelled" && m) {
      const ok = await confirm({
        title: m.recurrence ? `Cancel series "${m.title}"?` : `Cancel "${m.title}"?`,
        description: m.recurrence ? "This cancels every meeting in the series." : "This cancels the meeting for everyone.",
        confirmLabel: m.recurrence ? tr("meetings.cancel_series") : tr("meetings.cancel_meeting"),
      });
      if (!ok) return;
    }
    setUpdatingStatus(status);
    try {
      await api.patch(`/meetings/${id}`, { status });
      void qc.invalidateQueries({ queryKey: ["meeting", id] });
      void qc.invalidateQueries({ queryKey: ["meetings"] });
      void qc.invalidateQueries({ queryKey: ["meetings", "upcoming"] });
    } catch (e) { showError(e as Error); } finally { setUpdatingStatus(null); }
  };
  const deleteMtg = async () => {
    if (!m || deleting) return;
    const ok = await confirm({
      title: `Delete "${m.title}"?`,
      description: "This removes the meeting, its notes links, and its guest link.",
      confirmLabel: "Delete meeting",
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api.del(`/meetings/${m.id}`);
      void qc.invalidateQueries({ queryKey: ["meetings"] });
      void qc.invalidateQueries({ queryKey: ["meetings", "upcoming"] });
      toast.success("Meeting deleted");
      navigate("/app/meetings");
    } catch (e) { showError(e as Error); } finally { setDeleting(false); }
  };
  // Login fix: the ?account=kept notice shows here too: this account can't open the meeting because it is another person's.
  if (!m) return q.error ? <div>{accountKept}<Card data-testid="meeting-error"><OtherWorkspace error={q.error} /><LoadFailure error={q.error} onRetry={() => q.refetch()} block /></Card></div> : <Skeleton className="h-40" />; // POL1
  if (call && call.view === "full") {
    return (
      <div>
        {accountKept}
        <Room
          join={call.join}
          session={call}
          prefs={call.prefs ?? prefs}
          member
          title={m.title}
          guestUrl={m.guestUrl}
          onMinimize={() => {
            setCallView(call.meetingId, "dock");
            navigate(call.returnPath && call.returnPath !== `/app/meetings/${call.meetingId}` ? call.returnPath : "/app/meetings");
          }}
          onLeave={() => leaveCall(call.meetingId)}
        />
      </div>
    );
  }
  if (prejoin && m.videoEnabled) return <div className="py-2">{accountKept}<PreJoin title={m.title} who={{ mode: "member", name: me.data?.user?.name || me.data?.user?.email || "you", workspace: me.data?.organization?.name }} inCall={inCall.data?.participants.map((p) => p.name)} busy={busy} footnote={PREJOIN_NOTE} onJoin={(p) => void enter(p)} onCancel={() => setPrejoin(false)} /></div>;
  const source = m.source ? (m.source.type === "task" ? { to: `/app/tasks?task=${m.source.id}`, label: tr("meetings.the_task") } : m.source.type === "contact" ? { to: `/app/contacts/${m.source.id}`, label: tr("meetings.the_contact") } : { to: `/app/mail?thread=${m.source.id}`, label: tr("meetings.the_thread") }) : null;
  return (
    <div data-testid="meeting-page">
      {dialogs}
      {accountKept}
      <PageHeader title={m.title} description={<>{when(m.startsAt)} · {m.callDurationSec == null ? `${m.durationMin} ${tr("meetings.minutes_2")}` : formatElapsed(m.callDurationSec)}{source && <> {tr("meetings.started_from")} <Link className="text-brand-hover underline underline-offset-2" to={source.to}>{source.label}</Link></>}</>}
        actions={askOn ? <div className="flex flex-wrap items-center gap-2"><AskAboutButton kind="meetings" id={m.id} title={m.title} />{m.status === "scheduled" ? <Button className="max-sm:min-h-11" onClick={() => setPrejoin(true)} loading={busy} disabled={!m.videoEnabled} data-testid="join-meeting"><IconVideo className="h-4 w-4" />{tr("meetings.join_now")}</Button> : <Badge>{m.status === "ended" ? tr("meetings.ended") : tr("meetings.cancelled")}</Badge>}</div> : m.status === "scheduled" ? <Button className="max-sm:min-h-11" onClick={() => setPrejoin(true)} loading={busy} disabled={!m.videoEnabled} data-testid="join-meeting"><IconVideo className="h-4 w-4" />{tr("meetings.join_now")}</Button> : <Badge>{m.status === "ended" ? tr("meetings.ended") : tr("meetings.cancelled")}</Badge>} />
      {call && call.view === "dock" && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4" data-testid="meeting-minimized-banner">
          <div className="text-[13px]">
            <span className="font-semibold">Call is minimized</span>
            <span className="ml-2 text-muted">Audio and video are running in the floating window.</span>
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setCallView(call.meetingId, "full")}>Expand call</Button>
            <Button size="sm" variant="danger" onClick={() => leaveCall(call.meetingId)}>{tr("meetings.leave")}</Button>
          </div>
        </Card>
      )}
      {!m.videoEnabled && <Card className="mb-4 flex items-start gap-3 p-4 text-[13px] text-muted" data-testid="meetings-off"><IconVideoOff className="mt-0.5 h-4 w-4 shrink-0" />{videoOff()}</Card>}
      {phonePage && <PhoneSaves className="mb-4" />}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="text-[13px] font-semibold">{tr("meetings.guest_link")}</h2>
          <p className="mt-1 text-[13px] text-muted">{tr("meetings.anyone_with_this_link_can_join_from_a_browser_no")}</p>
          <div className="mt-3 flex items-center gap-2"><Input readOnly value={m.guestUrl} aria-label={tr("meetings.guest_link")} className="font-mono text-[12.5px]" /><CopyButton value={m.guestUrl} toastText="Guest link copied" /></div>
          <GuestsWaitSetting meetingId={m.id} value={m.guestsWait !== false} />
        </Card>
        <Card className="p-5">
          <h2 className="text-[13px] font-semibold">{tr("tasks.guests")}</h2>
          {m.invitees.length ? <ul className="mt-2 space-y-1 text-[13px]">{m.invitees.map((g) => <li key={g} className="flex items-center gap-2"><IconMail className="h-3.5 w-3.5 text-muted" />{g}</li>)}</ul> : <p className="mt-1 text-[13px] text-muted">{tr("meetings.no_guests_yet_share_the_link_or_schedule_with_gu")}</p>}
          {m.invitees.length > 0 && m.status === "scheduled" && <div className="mt-3 flex items-center gap-3"><Button size="sm" variant="secondary" loading={inviting} disabled={inviting || !!updatingStatus} onClick={() => void invite()}>{m.invitesSentAt ? tr("meetings.send_invites_again") : tr("meetings.send_calendar_invites")}</Button>{m.invitesSentAt && <span className="text-[12px] text-subtle">{tr("mailfolder.sent")} {when(m.invitesSentAt)}</span>}</div>}
        </Card>
      </div>
      {webinarOn && <WebinarCard meetingId={m.id} status={m.status} />}
      {m.recurrence && (
        <Card className="mt-4 flex items-start gap-3 p-5" data-testid="meeting-series">
          <IconRepeat className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <h2 className="text-[13px] font-semibold">{m.recurrence.summary}</h2>
            <p className="mt-1 text-[13px] text-muted">{tr("meetings.first_meeting")} {when(m.startsAt)}{tr("meetings.changes_apply_to_every_meeting_in_the_series_and")}</p>
          </div>
        </Card>
      )}
      {cfg?.videoRecVid2 && (me.data?.organization?.role === "owner" || me.data?.organization?.role === "admin") && <RecoverRecording meetingId={m.id} className="mb-4" phone={phonePage} />}
      <RecordingSection meetingId={m.id} title={m.title} />
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" className="max-sm:min-h-11" onClick={() => setEditing(true)}><IconEdit className="h-4 w-4" />{m.recurrence ? tr("meetings.edit_series") : tr("meetings.edit")}</Button>
        <a href={`/api/meetings/${m.id}/ics`} download className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-muted hover:bg-hover hover:text-fg max-sm:min-h-11"><IconDownload className="h-4 w-4" />{tr("meetings.calendar_file")}</a>
        {m.status === "scheduled" && <><Button size="sm" variant="ghost" className="max-sm:min-h-11" loading={updatingStatus === "ended"} disabled={!!updatingStatus || deleting} onClick={() => void setStatus("ended")}>{tr("meetings.mark_as_ended")}</Button><Button size="sm" variant="ghost" className="max-sm:min-h-11" loading={updatingStatus === "cancelled"} disabled={!!updatingStatus || deleting} onClick={() => void setStatus("cancelled")}>{m.recurrence ? tr("meetings.cancel_series") : tr("meetings.cancel_meeting")}</Button></>}
        {/* Review Z8: canReopen is false for a series between its meetings (it opens again on its own). */}
        {(m.canReopen ?? m.status !== "scheduled") && (me.data?.organization?.role === "owner" || me.data?.organization?.role === "admin") && <Button size="sm" variant="ghost" className="max-sm:min-h-11" data-testid="meeting-reopen" loading={updatingStatus === "scheduled"} disabled={!!updatingStatus || deleting} onClick={() => void setStatus("scheduled")}>{tr("meetings.reopen")}</Button>}
        <Button size="sm" variant="ghost" className="text-bad hover:bg-bad/10 max-sm:min-h-11" data-testid="meeting-delete" loading={deleting} disabled={deleting || !!updatingStatus} onClick={() => void deleteMtg()}><IconTrash className="h-4 w-4" />Delete</Button>
      </div>
      <MeetingNotes meetingId={m.id} />
      {meetTd3 && <MeetingSuggestions meetingId={m.id} />}
      <ReferencesPanel type="meeting" id={m.id} />
      {editing && <EditMeetingDialog m={m} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void qc.invalidateQueries({ queryKey: ["meeting", id] }); void qc.invalidateQueries({ queryKey: ["meetings"] }); void qc.invalidateQueries({ queryKey: ["meetings", "upcoming"] }); }} />}
    </div>
  );
}

/** Edits the meeting, or the whole series when it repeats. */
function EditMeetingDialog({ m, onClose, onSaved }: { m: Meeting; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(m.title);
  const [at, setAt] = useState(() => isoToZonedInput(new Date(m.startsAt)));
  const [duration, setDuration] = useState(String(m.durationMin));
  const [guests, setGuests] = useState(() => m.invitees.join(", "));
  const [repeat, setRepeat] = useState<RepeatState>(() => repeatOf(m.recurrence));
  const [busy, setBusy] = useState(false);
  const formId = useId();
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const startsAt = zonedInputToIso(at);
      const invitees = guests.split(/[\s,;]+/).map((g) => g.trim()).filter(Boolean);
      await api.patch(`/meetings/${m.id}`, { title, durationMin: Number(duration), invitees, ...(startsAt !== m.startsAt ? { startsAt } : {}), recurrence: repeatBody(repeat) });
      toast.success(m.recurrence || repeat.every !== "none" ? tr("meetings.series_saved") : tr("meetings.meeting_saved"));
      onSaved();
    } catch (e) { showError(e as Error); } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose} title={m.recurrence ? tr("meetings.edit_series") : tr("meetings.edit_meeting")} description={m.recurrence ? tr("meetings.changes_apply_to_every_meeting_in_the_series") : undefined}
      footer={<><Button variant="ghost" onClick={onClose}>{tr("common.cancel")}</Button><Button type="submit" form={formId} loading={busy}>{tr("common.save")}</Button></>}>
      <form id={formId} onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-3">
        <Field label={tr("common.title")}>{(fp) => (<Input {...fp} value={title} onChange={(e) => setTitle(e.target.value)} />)}</Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
          <Field label={`${m.recurrence ? "First meeting" : "Starts"} (${tz()})`}>{(fp) => (<Input {...fp} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />)}</Field>
          <Field label={tr("meetings.minutes")}>{(fp) => (<Input {...fp} type="number" min={5} max={480} value={duration} onChange={(e) => setDuration(e.target.value)} />)}</Field>
        </div>
        <RepeatFields value={repeat} onChange={setRepeat} startDay={dayOfInput(at)} />
        <Field label={tr("tasks.guests")} hint={tr("meetings.email_addresses_separated_by_commas_each_gets_a")}>{(fp) => (<Input {...fp} value={guests} onChange={(e) => setGuests(e.target.value)} placeholder="maria@blueharbor.co" />)}</Field>
      </form>
    </Dialog>
  );
}

/** The guest page at /m/<token>: a name, then the call. */
export function GuestMeetingPage() {
  const { token } = useParams();
  const [lobby, setLobby] = useState<{ id: string; name: string } | null>(null);
  const [name, setName] = useState("");
  const [join, setJoin] = useState<Join | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [left, setLeft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prefs, setPrefs] = useState<JoinPrefs | undefined>();

  const q = useQuery({
    queryKey: ["guest-meeting", token],
    queryFn: async () => (await api.get<{ meeting: { title: string; startsAt: string; durationMin: number; status: string; host: string; videoEnabled: boolean; guestsWait?: boolean; memberPath?: string } }>(`/public/meetings/${token}`)).meeting,
    retry: false,
  });
  // Round 32: who is already in ("Maya and 2 others are here"), stopped automatically once waiting or in-call.
  const here = useQuery({
    queryKey: ["guest-here", token], enabled: !!q.data && q.data.status === "scheduled" && q.data.videoEnabled && !join && !lobby, refetchInterval: 15_000, retry: false,
    queryFn: () => api.get<{ names: string[]; count: number }>(`/public/meeting-lobby/${token}/here`),
  });

  const go = async (p?: JoinPrefs, lobbyId?: string) => {
    setBusy(true);
    setJoinError(null);
    try { setJoin(await api.post<Join>(`/public/meetings/${token}/join`, { name: p?.name ?? name, ...(lobbyId ? { lobbyId } : {}) })); setPrefs(p); setLeft(false); setLobby(null); } catch (e) { setJoinError((e as Error).message); showError(e as Error); } finally { setBusy(false); }
  };
  /**
   * With the waiting room on, ask first and wait; otherwise join straight away. MEET fixes: one ask at a time (a
   * double tap or Enter plus a click used to send two, and the host saw the guest twice), and an earlier request
   * from this tab is reused (askToJoin). A request the host already admitted goes straight in.
   */
  const asking = useRef(false);
  const ask = async (p: JoinPrefs) => {
    if (!q.data?.guestsWait) return go(p);
    if (asking.current) return;
    asking.current = true;
    setBusy(true);
    setJoinError(null);
    try {
      const r = await askToJoin(token!, p.name ?? name);
      setPrefs(p);
      if (r.lobbyId && r.status === "admitted") { setBusy(false); return go(p, r.lobbyId); }
      if (r.lobbyId) setLobby({ id: r.lobbyId, name: p.name ?? name }); else { setBusy(false); return go(p); }
    } catch (e) { showError(e as Error); } finally { setBusy(false); asking.current = false; }
  };
  const m = q.data;
  return (
    <main className="min-h-dvh bg-bg px-3 py-4 text-fg sm:px-4 sm:py-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-5 flex items-center justify-between sm:mb-6"><Logo /><span className="text-[12px] text-subtle">{tr("meetings.video_meeting")}</span></div>
        {q.isPending ? <Skeleton className="h-40" /> : !m ? <Card className="p-8 text-center"><h1 className="text-lg font-semibold">{tr("meetings.this_meeting_link_doesn_t_work")}</h1><p className="mt-1 text-[13px] text-muted">{tr("meetings.ask_whoever_invited_you_for_a_new_link")}</p></Card>
          : join ? <Room join={join} prefs={prefs} member={false} title={m.title} guestToken={token} onLeave={() => { setJoin(null); setLeft(true); }} />
          : lobby ? <Card className="mx-auto max-w-3xl p-4 sm:p-6"><GuestLobby token={token!} lobbyId={lobby.id} name={lobby.name} prefs={prefs} title={m.title} joinError={joinError} onAdmitted={() => void go(prefs, lobby.id)} onLeave={() => { setLobby(null); setJoinError(null); }} onAskAgain={() => { if (prefs) void ask(prefs); }} /></Card>
          : (
            <Card className={m.status === "scheduled" && m.videoEnabled ? "mx-auto max-w-3xl p-4 sm:p-6" : "mx-auto max-w-md p-4 sm:p-6"} data-testid="guest-meeting">
              {m.memberPath && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand/30 bg-brand/5 px-3 py-2 text-[13px]" data-testid="guest-meeting-member-banner">
                  <span>You're signed in to <strong>{m.host}</strong>.</span>
                  <ButtonLink to={m.memberPath} size="sm">Open as team member</ButtonLink>
                </div>
              )}
              <p className="text-[12.5px] text-muted">{m.host} {tr("meetings.invited_you_to")}</p>
              <h1 className="mt-1 text-xl font-semibold">{m.title}</h1>
              <p className="mt-1 text-[13px] text-muted">{when(m.startsAt)} · {m.durationMin} {tr("meetings.minutes_2")}</p>
              {left && <p className="mt-3 text-[13px] text-muted">{tr("meetings.you_left_the_meeting_join_again_below")}</p>}
              {m.status !== "scheduled" ? <p className="mt-4 text-[13px]">{m.status === "cancelled" ? tr("meetings.this_meeting_was_cancelled") : tr("meetings.this_meeting_has_ended")}</p>
                : !m.videoEnabled ? <p className="mt-4 text-[13px] text-muted">{tr("meetings.the_video_service_isn_t_switched_on_yet_try_agai")}</p>
                : (
                  <div className="mt-5"><PreJoin bare title={m.title} who={{ mode: "guest" }} inCall={here.data?.names} inCallCount={here.data?.count} busy={busy} joinLabel={m.guestsWait ? "Ask to join" : "Join meeting"} footnote={PREJOIN_NOTE} onJoin={(p) => { setName(p.name ?? ""); void ask(p); }} /></div>
                )}
            </Card>
          )}
      </div>
    </main>
  );
}
