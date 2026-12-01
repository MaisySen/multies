import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LiveKitRoom, VideoConference } from "@livekit/components-react";
import "@livekit/components-styles";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { loadPrefs, roomMedia } from "@/web/lib/prejoin-prefs";
import { meetingPageClosed, meetingPageOpened, setCallView, useCallSession } from "@/web/lib/call-session-meet";
import { beginCall, CallStage, leaveCall } from "./call-session-room";
import { CallPipButton, CallRoomExtras } from "./call-dock-r23";
import { Badge, Card, CopyButton, PageHeader, Skeleton, Switch } from "@/web/components/ui/misc";
import { Button, ButtonLink } from "@/web/components/ui/button";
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

  const list = rooms.data ?? [];

  return (
    <section className="mt-8" data-testid="fixed-rooms-section">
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
                <Switch
                  checked={r.active}
                  onChange={(next) => toggleActive.mutate({ id: r.id, active: next })}
                  label={r.active ? "Active" : "Paused"}
                />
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
                <Button size="sm" variant="ghost" aria-label={`Delete ${r.title}`} onClick={() => remove.mutate(r.id)}>
                  <IconTrash className="h-3.5 w-3.5" />
                </Button>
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
            <Button disabled={!title.trim()} loading={create.isPending} onClick={() => create.mutate()}>Create room</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Title">
            {(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Daily Standup" autoFocus />}
          </Field>
          <Field label="Custom slug (optional)">
            {(p) => <Input {...p} value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="daily-standup" className="font-mono" />}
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
        </div>
      </Dialog>
    </section>
  );
}

export function RoomCallPage() {
  const { id = "" } = useParams();
  const me = useMe();
  const session = useCallSession();
  const activeCall = session && session.meetingId === id ? session : null;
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
        returnPath: `/app/rooms/${id}`,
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
  const r = q.data;
  if (!r) {
    return (
      <Card className="p-6">
        <p className="text-sm text-bad">Meeting room not found.</p>
        <ButtonLink to="/app/meetings" size="sm" variant="secondary" className="mt-3">Back to meetings</ButtonLink>
      </Card>
    );
  }

  if (activeCall && activeCall.view === "full") {
    return (
      <div
        ref={setRoomEl}
        className="flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0f1117] text-white shadow-xl"
        data-testid="call-screen"
      >
        <header
          data-testid="call-header-bar"
          className="flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#14171f]/95 px-3 py-2 backdrop-blur sm:px-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-ok ring-2 ring-ok/25" aria-hidden />
            <h1 className="min-w-0 truncate text-[15px] font-semibold text-white">{r.title}</h1>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <CopyButton value={r.publicUrl} />
            <CallPipButton root={roomEl} title={r.title} showLabel className="h-8 bg-white/10 px-2.5 text-white/90 hover:bg-white/15 max-sm:min-h-11" testId="room-popout" />
            <button
              type="button"
              onClick={() => setCallView(activeCall.meetingId, "dock")}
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
        <div data-lk-theme="default" className="relative h-[72dvh] min-h-[420px] overflow-hidden bg-[#0f1117]" data-testid="room-active">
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
              <VideoConference />
              <CallRoomExtras meetingId={activeCall.meetingId} reportOnUnmount={false} />
            </CallStage>
          )}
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
      <Card className="p-4 sm:p-6">
        <PreJoin
          title={r.title}
          who={{ mode: "member", name: me.data?.user?.name || me.data?.user?.email || "Member", workspace: me.data?.organization?.name }}
          busy={busy}
          joinLabel={r.active ? "Join room" : "Room paused"}
          onJoin={(p) => { if (r.active) void enter(p); }}
          onCancel={() => { window.history.back(); }}
        />
      </Card>
      <div className="flex items-center gap-2 text-[12.5px] text-muted">
        <span>Public link:</span>
        <Link to={new URL(r.publicUrl).pathname} className="font-mono text-brand-hover hover:underline">{r.publicUrl}</Link>
        <CopyButton value={r.publicUrl} />
      </div>
    </div>
  );
}

export function PublicRoomPage() {
  const { orgSlug = "", slug = "" } = useParams();
  const [join, setJoin] = useState<{ url: string; token: string; title: string } | null>(null);
  const [prefs, setPrefs] = useState<JoinPrefs | undefined>();
  const [busy, setBusy] = useState(false);

  const q = useQuery({
    queryKey: ["public-room", orgSlug, slug],
    enabled: !!orgSlug && !!slug,
    retry: false,
    queryFn: async () =>
      (await api.get<{ room: { title: string; description: string; host: string; active: boolean; guestLobby: boolean; videoEnabled: boolean } }>(`/public/rooms/${encodeURIComponent(orgSlug)}/${encodeURIComponent(slug)}`)).room,
  });

  const enter = async (p: JoinPrefs) => {
    setBusy(true);
    try {
      const r = await api.post<{ url: string; token: string; title: string }>(
        `/public/rooms/${encodeURIComponent(orgSlug)}/${encodeURIComponent(slug)}/join`,
        { name: (p.name ?? "").trim() || "Guest" },
      );
      setPrefs(p);
      setJoin(r);
    } catch (e) {
      showError(e as Error);
    } finally {
      setBusy(false);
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
        ) : !r ? (
          <Card className="p-8 text-center">
            <h1 className="text-lg font-semibold">This meeting room link does not exist</h1>
            <p className="mt-1 text-[13px] text-muted">Ask the person who sent the link for an updated address.</p>
          </Card>
        ) : join ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-xl bg-[#10131a] px-4 py-2.5 text-white">
              <span className="font-medium">{join.title}</span>
              <Button size="sm" variant="danger" onClick={() => setJoin(null)}>Leave</Button>
            </div>
            {(() => {
              const gm = roomMedia(prefs ?? loadPrefs());
              return (
                <div data-lk-theme="default" className="h-[72dvh] min-h-[420px] overflow-hidden rounded-xl bg-[#0f1117]">
                  <LiveKitRoom serverUrl={join.url} token={join.token} connect video={gm.video} audio={gm.audio} options={gm.options} onDisconnected={() => setJoin(null)} style={{ height: "100%" }}>
                    <VideoConference />
                  </LiveKitRoom>
                </div>
              );
            })()}
          </div>
        ) : (
          <Card className="mx-auto max-w-3xl p-4 sm:p-6">
            <p className="text-[12.5px] text-muted">{r.host}</p>
            <h1 className="mt-1 text-xl font-semibold">{r.title}</h1>
            {r.description && <p className="mt-1 text-[13px] text-muted">{r.description}</p>}
            {!r.active ? (
              <p className="mt-4 text-[13px] text-muted">This room is currently paused.</p>
            ) : !r.videoEnabled ? (
              <p className="mt-4 text-[13px] text-muted">Video calling is not switched on for this workspace yet.</p>
            ) : (
              <div className="mt-5">
                <PreJoin bare title={r.title} who={{ mode: "guest" }} busy={busy} joinLabel="Join room" onJoin={(p) => void enter(p)} />
              </div>
            )}
          </Card>
        )}
      </div>
    </main>
  );
}
