import { useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo, zonedDateTime } from "@/web/lib/format";
import { Badge, Card, CopyButton, EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { Textarea } from "@/web/components/ui/input";
import { IconBuilding, IconCalendarDays, IconMegaphone, IconTeam, IconVideo } from "@/web/components/ui/icon";
import type { TeamSpaceSummary } from "./spaces";
import type { MeetingRoomView } from "@/shared/team-spaces";

interface LobbyData {
  announcements: {
    id: string;
    body: string;
    authorName: string;
    createdAt: string;
    channelId: string;
    channelName: string;
    unitId: string | null;
    seenByMe: boolean;
  }[];
  spaces: TeamSpaceSummary[];
  rooms: MeetingRoomView[];
  upcomingMeetings: { id: string; title: string; startsAt: string; durationMin: number }[];
  awayToday: { id: string; userId: string; name: string; startDate: string; endDate: string; kind: string }[];
  videoEnabled: boolean;
  canPostAnnouncement: boolean;
}

export function LobbyPage() {
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const lobby = useQuery({
    queryKey: ["company-lobby"],
    queryFn: () => api.get<LobbyData>("/lobby"),
  });

  const post = useMutation({
    mutationFn: () => api.post("/lobby/announcements", { body }),
    onSuccess: () => {
      setBody("");
      toast.success("Announcement posted");
      void qc.invalidateQueries({ queryKey: ["company-lobby"] });
    },
    onError: (e) => showError(e),
  });

  const d = lobby.data;

  return (
    <div className="space-y-6" data-testid="company-lobby">
      <PageHeader
        title="Company Lobby"
        description="Company-wide announcements, team spaces, permanent meeting rooms, and who is away today."
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink to="/app/spaces" variant="secondary" size="sm">
              <IconBuilding className="h-4 w-4" />All team spaces
            </ButtonLink>
            <ButtonLink to="/app/meetings" variant="secondary" size="sm">
              <IconVideo className="h-4 w-4" />Meetings
            </ButtonLink>
          </div>
        }
      />

      {lobby.isPending ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : lobby.error || !d ? (
        <Card><LoadFailure error={lobby.error} onRetry={() => lobby.refetch()} block /></Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            {d.canPostAnnouncement && (
              <Card className="p-5">
                <h2 className="flex items-center gap-2 text-[14px] font-semibold">
                  <IconMegaphone className="h-4 w-4 text-brand" />Post company announcement
                </h2>
                <Textarea
                  className="mt-3"
                  rows={3}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Share an update with the whole company..."
                  aria-label="Company announcement"
                />
                <div className="mt-3 flex justify-end">
                  <Button size="sm" disabled={!body.trim()} loading={post.isPending} onClick={() => post.mutate()}>
                    Post to #announcements
                  </Button>
                </div>
              </Card>
            )}

            <Card className="p-5">
              <h2 className="text-[14px] font-semibold">Announcements</h2>
              {d.announcements.length ? (
                <ul className="mt-3 space-y-3">
                  {d.announcements.map((a) => (
                    <li key={a.id} className="rounded-xl border border-line p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-subtle">
                        <span className="font-medium text-fg">{a.authorName}</span>
                        <span>#{a.channelName} · {timeAgo(a.createdAt)}</span>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap text-[13.5px] leading-relaxed">{a.body}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState
                  icon={<IconMegaphone />}
                  title="No announcements yet"
                  body="Workspace admins and team leads can post company updates here."
                />
              )}
            </Card>

            <Card className="p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold">Team spaces ({d.spaces.length})</h2>
                <Link to="/app/spaces" className="text-[12.5px] text-brand-hover hover:underline">View all</Link>
              </div>
              {d.spaces.length ? (
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {d.spaces.map((s) => (
                    <Link key={s.unit.id} to={`/app/spaces/${s.unit.id}`} className="rounded-xl border border-line p-3.5 transition-colors hover:border-line-strong">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.unit.color || "#6366f1" }} aria-hidden />
                          <span className="truncate text-[13.5px] font-semibold">{s.unit.name}</span>
                        </div>
                        <span className="text-[12px] text-muted">{s.counts.members} people</span>
                      </div>
                      {s.unit.description && <p className="mt-1 line-clamp-1 text-[12px] text-muted">{s.unit.description}</p>}
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-[13px] text-muted">No team spaces created yet.</p>
              )}
            </Card>
          </div>

          <div className="space-y-5">
            <Card className="p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-[14px] font-semibold">Fixed meeting rooms</h2>
                <Link to="/app/meetings" className="text-[12px] text-brand-hover hover:underline">Manage</Link>
              </div>
              {d.rooms.length ? (
                <ul className="mt-3 space-y-2.5">
                  {d.rooms.map((r) => (
                    <li key={r.id} className="rounded-lg border border-line p-3 text-[13px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium">{r.title}</span>
                        {r.unitName && <Badge tone="neutral">{r.unitName}</Badge>}
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <ButtonLink to={`/app/rooms/${r.id}`} size="sm" className="flex-1">
                          <IconVideo className="h-3.5 w-3.5" />Join room
                        </ButtonLink>
                        <CopyButton value={r.publicUrl} />
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[13px] text-muted">No fixed meeting rooms yet.</p>
              )}
            </Card>

            <Card className="p-5">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold">
                <IconTeam className="h-4 w-4 text-muted" />Away today
              </h2>
              {d.awayToday.length ? (
                <ul className="mt-3 divide-y divide-line text-[13px]">
                  {d.awayToday.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-2 py-2">
                      <span className="truncate font-medium">{a.name}</span>
                      <span className="text-[12px] text-muted">until {a.endDate}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[13px] text-muted">Everyone is in today.</p>
              )}
            </Card>

            <Card className="p-5">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold">
                <IconCalendarDays className="h-4 w-4 text-muted" />Upcoming meetings
              </h2>
              {d.upcomingMeetings.length ? (
                <ul className="mt-3 divide-y divide-line text-[13px]">
                  {d.upcomingMeetings.map((m) => (
                    <li key={m.id} className="py-2">
                      <Link to={`/app/meetings/${m.id}`} className="font-medium hover:text-brand-hover">{m.title}</Link>
                      <div className="text-[12px] text-muted">{zonedDateTime(m.startsAt)} · {m.durationMin}m</div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[13px] text-muted">No upcoming scheduled meetings.</p>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
