import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LiveKitRoom, VideoConference } from "@livekit/components-react";
import "@livekit/components-styles";
import { toast } from "sonner";
import { api, ApiError } from "@/web/lib/api";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { cn } from "@/web/lib/cn";
import { showError } from "@/web/lib/show-error";
import { loadPrefs, roomMedia } from "@/web/lib/prejoin-prefs";
import {
  meetingPageClosed, meetingPageOpened, setCallView, useCallElapsed, useCallSession,
} from "@/web/lib/call-session-meet";
import { beginCall, CallStage, leaveCall } from "./call-session-room";
import { CallPipButton, CallRoomExtras } from "./call-dock-r23";
import { GuestLobby, LobbyRequests, lobbyKey } from "./lobby-r32";
import { formatCallChatMessage } from "@/web/components/linked-text";
import { Badge, Card, CopyButton, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { useDialogs } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select } from "@/web/components/ui/input";
import { Logo } from "@/web/components/logo";
import { IconMinimize, IconPhoneOff, IconPlus, IconTrash, IconVideo, IconVideoOff } from "@/web/components/ui/icon";
import { useMe } from "@/web/lib/queries";
import { PreJoin, type JoinPrefs } from "./prejoin-r31";
import type { MeetingRoomView } from "@/shared/team-spaces";
import type { TeamSpaceSummary } from "../spaces";

export function FixedRoomsSection() {
  const qc = useQueryClient();
  const { confirm, dialogs } = useDialogs();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [unitId, setUnitId] = useState("");
  const [guestLobby, setGuestLobby] = useState(true);

  const rooms = useQuery({
    queryKey: ["meeting-rooms"],
    queryFn: async () => (await api.get<{ rooms: MeetingRoomView[] }>("/meeting-rooms")).rooms,
  });

  const spaces = useQuery({
    queryKey: ["spaces"],
    enabled: open,
    queryFn: async () => (await api.get<{ spaces: TeamSpaceSummary[] }>("/spaces")).spaces,
  });

  const create = useMutation({
    mutationFn: () =>
      api.post<{ room: MeetingRoomView }>("/meeting-rooms", {
        title,
        ...(slug.trim() ? { slug: slug.trim() } : {}),
        ...(unitId ? { unitId } : {}),
        guestLobby,
      }),
    onSuccess: () => {
      toast.success("Fixed meeting room created");
      setOpen(false);
      setTitle("");
      setSlug("");
      setUnitId("");
      void qc.invalidateQueries({ queryKey: ["meeting-rooms"] });
    },
    onError: (e) => showError(e),
  });

  const toggleActive = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) => api.patch(`/meeting-rooms/${id}`, { active }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["meeting-rooms"] }),
    onError: (e) => showError(e),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/meeting-rooms/${id}`),
    onSuccess: () => {
      toast.success("Room deleted");
      void qc.invalidateQueries({ queryKey: ["meeting-rooms"] });
    },
    onError: (e) => showError(e),
  });

  const askDelete = async (r: MeetingRoomView) => {
    const ok = await confirm({
      title: `Delete "${r.title}"?`,
      description: "The permanent room link will stop working for everyone.",
      confirmLabel: "Delete room",
    });
    if (ok) remove.mutate(r.id);
  };

  const list = rooms.data ?? [];

  return (
    <section className="mt-8" data-testid="fixed-rooms-section">
      {dialogs}
      <div className="mb-2 flex items-center justify-between px-1">
        <h2 className="text-[12px] font-semibold uppercase tracking-wide text-subtle">
          Fixed Meeting Rooms ({list.length})
        </h2>
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
          <IconPlus className="h-3.5 w-3.5" />New fixed room
        </Button>
      </div>
      <Card className="divide-y divide-line">
        {rooms.isPending ? (
          <div className="p-4"><Skeleton className="h-12" /></div>
        ) : rooms.isError ? (
          <div className="p-4"><LoadFailure error={rooms.error} onRetry={() => rooms.refetch()} /></div>
        ) : !list.length ? (
          <div className="p-4 text-[13px] text-muted">
            Create permanent named rooms with a reusable link that never expires.
          </div>
        ) : (
          list.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium">{r.title}</span>
                  {r.unitName && <Badge tone="neutral">{r.unitName}</Badge>}
                  {!r.active && <Badge tone="warn">Paused</Badge>}
                </div>
                <div className="truncate font-mono text-[12px] text-muted">{r.publicUrl}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {r.canManage && (
                  <Switch
                    checked={r.active}
                    disabled={toggleActive.isPending && toggleActive.variables?.id === r.id}
                    onChange={(next) => toggleActive.mutate({ id: r.id, active: next })}
                    label={r.active ? "Active" : "Paused"}
                  />
                )}
                <CopyButton value={r.publicUrl} />
                {r.active ? (
                  <ButtonLink to={`/app/rooms/${r.id}`} size="sm">
                    <IconVideo className="h-3.5 w-3.5" />Join
                  </ButtonLink>
                ) : (
                  <Button size="sm" disabled>
                    <IconVideo className="h-3.5 w-3.5" />Paused
                  </Button>
                )}
                {r.canManage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${r.title}`}
                    loading={remove.isPending && remove.variables === r.id}
                    onClick={() => void askDelete(r)}
                  >
                    <IconTrash className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </Card>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="New fixed meeting room"
        description="Permanent room with a fixed link you can share any time."
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" form={formId} disabled={!title.trim()} loading={create.isPending}>Create room</Button>
          </>
        }
      >
        <form
          id={formId}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim() && !create.isPending) create.mutate();
          }}
        >
          <Field label="Title">
            {(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Daily Standup" autoFocus />}
          </Field>
          <Field label="Custom slug (optional)" hint="Leave blank to create a unique link from the title.">
            {(p) => <Input {...p} value={slug} onChange={(e) => setSlug(e.target.value)} maxLength={60} placeholder="daily-standup" className="font-mono" />}
          </Field>
          <Field label="Team space (optional)">
            {(p) => (
              <Select {...p} value={unitId} onChange={(e) => setUnitId(e.target.value)}>
                <option value="">Workspace-wide room</option>
                {(spaces.data ?? []).map((s) => (
                  <option key={s.unit.id} value={s.unit.id}>{s.unit.name}</option>
                ))}
              </Select>
            )}
          </Field>
          <div className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2.5">
            <span className="text-[13px] font-medium">Guest lobby enabled</span>
            <Switch checked={guestLobby} onChange={setGuestLobby} label="Guest lobby" />
          </div>
        </form>
      </Dialog>
    </section>
  );
}

export function RoomCallPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const me = useMe();
  const session = useCallSession();
  const activeCall = session && session.meetingId === id ? session : null;
  const elapsed = useCallElapsed(activeCall?.connectedAt);
  const [roomEl, setRoomEl] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    meetingPageOpened(id);
    return () => meetingPageClosed(id);
  }, [id]);

  const q = useQuery({
    queryKey: ["meeting-room", id],
    enabled: !!id,
    queryFn: async () => (await api.get<{ room: MeetingRoomView }>(`/meeting-rooms/${id}`)).room,
  });

  const enter = async (p: JoinPrefs) => {
    setBusy(true);
    try {
      const joined = await api.post<{ url: string; token: string; room: MeetingRoomView }>(`/meeting-rooms/${id}/join`, p.name ? { name: p.name } : {});
      beginCall({
        meetingId: id,
        title: joined.room.title || q.data?.title || "Meeting room",
        path: `/app/rooms/${id}`,
        kind: "room",
        returnPath: "/app/meetings",
        join: { url: joined.url, token: joined.token, room: joined.room.id },
        prefs: p,
        view: "full",
      });
    } catch (e) {
      showError(e as Error);
    } finally {
      setBusy(false);
    }
  };

  if (q.isPending) return <Skeleton className="h-48 rounded-xl" />;
  const isNotFound = q.error instanceof ApiError && q.error.status === 404;
  if (q.isError && !isNotFound) {
    return (
      <Card className="p-6">
        <h1 className="sr-only">Meeting room</h1>
        <LoadFailure error={q.error} onRetry={() => q.refetch()} />
      </Card>
    );
  }
  const r = q.data;
  if (!r) {
    return (
      <Card className="p-6">
        <h1 className="text-base font-semibold text-bad">Meeting room not found.</h1>
        <ButtonLink to="/app/meetings" size="sm" variant="secondary" className="mt-3">Back to meetings</ButtonLink>
      </Card>
    );
  }

  if (activeCall && activeCall.view === "full") {
    return (
      <div
        ref={setRoomEl}
        className="flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0f1117] text-white shadow-xl max-md:fixed max-md:inset-x-0 max-md:bottom-[var(--tabbar-h,0px)] max-md:top-[calc(3rem+env(safe-area-inset-top))] max-md:z-20 max-md:rounded-none max-md:border-0"
        data-testid="call-screen"
      >
        <header
          data-testid="call-header-bar"
          className="flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#14171f]/95 px-3 py-2 backdrop-blur sm:px-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full ring-2", activeCall.state === "reconnecting" ? "bg-amber-400 ring-amber-400/25 animate-pulse" : "bg-ok ring-ok/25")} aria-hidden />
            <h1 className="min-w-0 truncate text-[15px] font-semibold text-white">{r.title}</h1>
            <span data-testid="call-elapsed" className="inline-flex items-center rounded-full bg-white/10 px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-white/85">
              {elapsed}
            </span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <CopyButton
              value={r.publicUrl}
              label="Copy link"
              toastText="Room link copied"
              className="h-8 bg-white/10 px-2.5 text-white/90 hover:bg-white/15 hover:text-white max-sm:min-h-11"
            />
            <CallPipButton root={roomEl} title={r.title} showLabel className="h-8 bg-white/10 px-2.5 text-white/90 hover:bg-white/15 max-sm:min-h-11" testId="room-popout" />
            <button
              type="button"
              onClick={() => {
                setCallView(activeCall.meetingId, "dock");
                navigate("/app/meetings");
              }}
              data-testid="room-minimize"
              aria-label="Minimize call"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-[12.5px] font-medium text-white/90 hover:bg-white/15 max-sm:min-h-11"
            >
              <IconMinimize className="h-3.5 w-3.5" aria-hidden />
              <span className="max-sm:sr-only">Minimize</span>
            </button>
            <button
              type="button"
              onClick={() => leaveCall(activeCall.meetingId)}
              data-testid="meeting-leave"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[#dc2626] px-3.5 text-[13px] font-semibold text-white hover:bg-[#b91c1c] max-sm:min-h-11"
            >
              <IconPhoneOff className="h-3.5 w-3.5" aria-hidden />
              <span>Leave</span>
            </button>
          </div>
        </header>
        <div data-lk-theme="default" className="relative min-h-[360px] flex-1 overflow-hidden bg-[#0f1117] md:h-[72dvh] max-md:min-h-0" data-testid="room-active">
          {activeCall.state === "reconnecting" && (
            <div role="status" className="absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-full bg-amber-500/95 px-3.5 py-1 text-[12px] font-semibold text-black shadow-lg" data-testid="call-reconnecting">
              Reconnecting to room...
            </div>
          )}
          {activeCall.state === "failed" ? (
            <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-white/85">
              <p>Couldn't connect to the room. Check your connection and try again.</p>
              <Button variant="secondary" onClick={() => leaveCall(activeCall.meetingId)}>Back</Button>
            </div>
          ) : (
            <CallStage session={activeCall}>
              <VideoConference chatMessageFormatter={formatCallChatMessage} />
              <CallRoomExtras meetingId={activeCall.meetingId} reportOnUnmount={false} />
            </CallStage>
          )}
          <LobbyRequests roomId={activeCall.meetingId} className="absolute right-3 top-3 z-30" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="room-prejoin">
      <PageHeader
        title={r.title}
        description={r.description || `Permanent room · ${r.publicUrl}`}
        actions={<ButtonLink to="/app/meetings" variant="ghost" size="sm">All meetings</ButtonLink>}
      />
      {activeCall && activeCall.view === "dock" && (
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4" data-testid="room-minimized-banner">
          <div className="text-[13px]">
            <span className="font-semibold">Room call is minimized</span>
            <span className="ml-2 text-muted">Audio and camera continue in the floating call window.</span>
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setCallView(activeCall.meetingId, "full")}>Expand call</Button>
            <Button size="sm" variant="danger" onClick={() => leaveCall(activeCall.meetingId)}>Leave</Button>
          </div>
        </Card>
      )}
      {!r.active && (
        <Card className="p-4 text-[13px] text-warn">
          This room is currently paused. Re-enable it on the Meetings page before joining.
        </Card>
      )}
      {!r.videoEnabled && (
        <Card className="flex items-start gap-3 p-4 text-[13px] text-muted">
          <IconVideoOff className="mt-0.5 h-4 w-4 shrink-0" />
          Video calling is not configured for this workspace yet.
        </Card>
      )}
      {!activeCall && r.active && r.videoEnabled && (
        <Card className="p-4 sm:p-6">
          <PreJoin
            title={r.title}
            who={{ mode: "member", name: me.data?.user?.name || me.data?.user?.email || "Member", workspace: me.data?.organization?.name }}
            busy={busy}
            joinLabel="Join room"
            onJoin={(p) => void enter(p)}
            onCancel={() => { navigate("/app/meetings"); }}
          />
        </Card>
      )}
      <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
        <span>Public link:</span>
        <Link to={new URL(r.publicUrl).pathname} className="font-mono text-brand-hover hover:underline">{r.publicUrl}</Link>
        <CopyButton value={r.publicUrl} toastText="Room link copied" />
      </div>
    </div>
  );
}

export function PublicRoomPage() {
  const { orgSlug = "", slug = "" } = useParams();
  const [join, setJoin] = useState<{ url: string; token: string; title: string } | null>(null);
  const [lobby, setLobby] = useState<{ id: string; name: string } | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [prefs, setPrefs] = useState<JoinPrefs | undefined>();
  const [busy, setBusy] = useState(false);
  const [roomEl, setRoomEl] = useState<HTMLElement | null>(null);
  const connectedRef = useRef(false);
  const askingRef = useRef(false);

  const q = useQuery({
    queryKey: ["public-room", orgSlug, slug],
    enabled: !!orgSlug && !!slug,
    retry: false,
    queryFn: async () =>
      (await api.get<{ room: { title: string; description: string; host: string; active: boolean; guestLobby: boolean; videoEnabled: boolean; memberPath?: string } }>(
        `/public/rooms/${encodeURIComponent(orgSlug)}/${encodeURIComponent(slug)}`,
      )).room,
  });

  const gm = useMemo(() => roomMedia(prefs ?? loadPrefs()), [prefs]);
  const onConnected = useCallback(() => { connectedRef.current = true; setFailed(null); }, []);
  const onError = useCallback((e: Error) => { if (!connectedRef.current) setFailed(e.message); }, []);
  const onDisconnected = useCallback(() => {
    if (connectedRef.current) {
      connectedRef.current = false;
      setJoin(null);
    } else {
      setFailed("disconnected");
    }
  }, []);

  const guestElapsed = useCallElapsed(join ? undefined : null);

  const enter = async (p?: JoinPrefs, lobbyId?: string) => {
    setBusy(true);
    setJoinError(null);
    setFailed(null);
    try {
      const r = await api.post<{ url: string; token: string; title: string }>(
        `/public/rooms/${encodeURIComponent(orgSlug)}/${encodeURIComponent(slug)}/join`,
        { name: ((p?.name ?? name) || "Guest").trim() || "Guest", ...(lobbyId ? { lobbyId } : {}) },
      );
      connectedRef.current = false;
      setPrefs(p);
      setLobby(null);
      setJoin(r);
    } catch (e) {
      setJoinError((e as Error).message);
      showError(e as Error);
    } finally {
      setBusy(false);
    }
  };

  const ask = async (p: JoinPrefs) => {
    if (!q.data?.guestLobby) return enter(p);
    if (askingRef.current) return;
    askingRef.current = true;
    setBusy(true);
    setJoinError(null);
    try {
      const storageKey = lobbyKey(`room:${orgSlug}:${slug}`);
      let previous: string | null = null;
      try { previous = sessionStorage.getItem(storageKey); } catch { /* ignore */ }
      const r = await api.post<{ lobbyId: string | null; status: "pending" | "admitted"; waitingRoom: boolean }>(
        `/public/rooms/${encodeURIComponent(orgSlug)}/${encodeURIComponent(slug)}/lobby`,
        { name: p.name ?? name, ...(previous ? { lobbyId: previous } : {}) },
      );
      try { if (r.lobbyId) sessionStorage.setItem(storageKey, r.lobbyId); } catch { /* ignore */ }
      setPrefs(p);
      if (r.lobbyId && r.status === "admitted") { setBusy(false); return enter(p, r.lobbyId); }
      if (r.lobbyId) setLobby({ id: r.lobbyId, name: p.name ?? name });
      else { setBusy(false); return enter(p); }
    } catch (e) {
      showError(e as Error);
    } finally {
      setBusy(false);
      askingRef.current = false;
    }
  };

  const r = q.data;

  return (
    <main className="min-h-dvh bg-bg px-3 py-4 text-fg sm:px-4 sm:py-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-5 flex items-center justify-between sm:mb-6">
          <Logo />
          <span className="text-[12px] text-subtle">Meeting room</span>
        </div>
        {q.isPending ? (
          <Skeleton className="h-40" />
        ) : q.isError && !(q.error instanceof ApiError && q.error.status === 404) ? (
          <Card className="p-8">
            <LoadFailure error={q.error} onRetry={() => q.refetch()} block />
          </Card>
        ) : !r ? (
          <Card className="p-8 text-center">
            <h1 className="text-lg font-semibold">This meeting room link does not exist</h1>
            <p className="mt-1 text-[13px] text-muted">Ask the person who sent the link for an updated address.</p>
          </Card>
        ) : join ? (
          <div
            ref={setRoomEl}
            className="flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0f1117] text-white shadow-xl max-md:fixed max-md:inset-0 max-md:z-30 max-md:rounded-none max-md:border-0"
            data-testid="call-screen"
          >
            <header
              data-testid="call-header-bar"
              className="flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#14171f]/95 px-3 py-2 backdrop-blur sm:px-4"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-ok ring-2 ring-ok/25" aria-hidden />
                <h1 className="min-w-0 truncate text-[15px] font-semibold text-white">{join.title}</h1>
                <span data-testid="call-elapsed" className="inline-flex items-center rounded-full bg-white/10 px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-white/85">
                  {guestElapsed}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <CallPipButton root={roomEl} title={join.title} onLeave={() => setJoin(null)} showLabel className="h-8 bg-white/10 px-2.5 text-white/90 hover:bg-white/15 max-sm:min-h-11" testId="public-room-popout" />
                <button
                  type="button"
                  onClick={() => setJoin(null)}
                  data-testid="meeting-leave"
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[#dc2626] px-3.5 text-[13px] font-semibold text-white hover:bg-[#b91c1c] max-sm:min-h-11"
                >
                  <IconPhoneOff className="h-3.5 w-3.5" aria-hidden />
                  <span>Leave</span>
                </button>
              </div>
            </header>
            <div data-lk-theme="default" className="relative min-h-[360px] flex-1 overflow-hidden bg-[#0f1117] md:h-[72dvh] max-md:min-h-0">
              {failed ? (
                <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-[13px] text-white/85" data-testid="meeting-connect-failed">
                  <p>Couldn't connect to the room. Check your connection and try again.</p>
                  <Button variant="secondary" onClick={() => setJoin(null)}>Back</Button>
                </div>
              ) : (
                <LiveKitRoom
                  serverUrl={join.url}
                  token={join.token}
                  connect
                  video={gm.video}
                  audio={gm.audio}
                  options={gm.options}
                  onConnected={onConnected}
                  onError={onError}
                  onDisconnected={onDisconnected}
                  style={{ height: "100%" }}
                >
                  <VideoConference chatMessageFormatter={formatCallChatMessage} />
                  <CallRoomExtras reportOnUnmount={false} />
                </LiveKitRoom>
              )}
            </div>
          </div>
        ) : lobby ? (
          <Card className="mx-auto max-w-3xl p-4 sm:p-6">
            <GuestLobby
              token={`room:${orgSlug}:${slug}`}
              lobbyId={lobby.id}
              name={lobby.name}
              prefs={prefs}
              title={r.title}
              statusUrl={`/public/rooms/${encodeURIComponent(orgSlug)}/${encodeURIComponent(slug)}/lobby/${encodeURIComponent(lobby.id)}`}
              joinError={joinError}
              onAdmitted={() => void enter(prefs, lobby.id)}
              onLeave={() => { setLobby(null); setJoinError(null); }}
              onAskAgain={() => { if (prefs) void ask(prefs); }}
            />
          </Card>
        ) : (
          <Card className="mx-auto max-w-3xl p-4 sm:p-6">
            {r.memberPath && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand/30 bg-brand/5 px-3 py-2 text-[13px]" data-testid="public-room-member-banner">
                <span>You're signed in to <strong>{r.host}</strong>.</span>
                <ButtonLink to={r.memberPath} size="sm">Open as team member</ButtonLink>
              </div>
            )}
            <p className="text-[12.5px] text-muted">{r.host}</p>
            <h1 className="mt-1 text-xl font-semibold">{r.title}</h1>
            {r.description && <p className="mt-1 text-[13px] text-muted">{r.description}</p>}
            {!r.active ? (
              <p className="mt-4 text-[13px] text-muted">This room is currently paused.</p>
            ) : !r.videoEnabled ? (
              <p className="mt-4 text-[13px] text-muted">Video calling is not switched on for this workspace yet.</p>
            ) : (
              <div className="mt-5">
                <PreJoin
                  bare
                  title={r.title}
                  who={{ mode: "guest" }}
                  busy={busy}
                  joinLabel={r.guestLobby ? "Ask to join" : "Join room"}
                  onJoin={(p) => { setName(p.name ?? ""); void ask(p); }}
                />
              </div>
            )}
          </Card>
        )}
      </div>
    </main>
  );
}
