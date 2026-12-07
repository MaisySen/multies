import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo, tz, zonedDateTime } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import { Badge, Card, CopyButton, EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { Button, ButtonLink } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { useDialogs } from "@/web/components/ui/confirm";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { Field, Input, Select } from "@/web/components/ui/input";
import {
  IconBuilding,
  IconChat,
  IconDownload,
  IconFolder,
  IconFolderPlus,
  IconMail,
  IconMegaphone,
  IconPlus,
  IconUpload,
  IconVideo,
} from "@/web/components/ui/icon";
import type { DriveList } from "@/shared/drive";
import type { MeetingRoomView } from "@/shared/team-spaces";

export interface TeamSpaceSummary {
  unit: {
    id: string;
    orgId: string;
    kind: "department" | "team" | "group";
    name: string;
    slug: string;
    description: string;
    parentId: string | null;
    leadUserId: string | null;
    lead: { userId: string; name: string; email: string } | null;
    color: string | null;
    memberIds: string[];
    memberCount: number;
  };
  isMember: boolean;
  isLead: boolean;
  counts: {
    members: number;
    channels: number;
    mailboxes: number;
    projects: number;
    goals: number;
    rooms: number;
    files: number;
  };
}

interface TeamSpaceDetail {
  unit: TeamSpaceSummary["unit"];
  members: { unitId: string; userId: string; name: string; email: string; workspaceRole: string; unitRole: "lead" | "member"; title: string | null }[];
  isMember: boolean;
  canManage: boolean;
  channels: { id: string; name: string; topic: string; private: boolean; lastMessageAt: string | null }[];
  mailboxes: { id: string; address: string; displayName: string; kind: string; status: string }[];
  projects: { id: string; name: string; key: string; color: string; health: string | null; triage: boolean }[];
  goals: { id: string; name: string; health: string | null; due: string | null }[];
  rooms: MeetingRoomView[];
  files: { id: string; kind: string; name: string; sizeBytes: number; contentType: string | null; createdByName: string; updatedAt: string }[];
  canReadDrive: boolean;
  announcements: { id: string; channelId: string; body: string; authorName: string; createdAt: string }[];
}

interface TeamCalendarData {
  window: { from: string; to: string };
  meetings: { id: string; title: string; startsAt: string; endsAt: string; status: string }[];
  tasks: { id: string; ref: string; title: string; status: string; priority: string; dueAt: string | null; projectId: string; projectName: string; projectColor: string }[];
  away: { id: string; userId: string; userName: string; startDate: string; endDate: string; kind: string; status: string; note: string }[];
}

const KIND_LABEL: Record<"department" | "team" | "group", string> = {
  department: "Department",
  team: "Team",
  group: "Group",
};

export function SpacesIndexPage() {
  const q = useQuery({
    queryKey: ["spaces"],
    queryFn: async () => (await api.get<{ spaces: TeamSpaceSummary[] }>("/spaces")).spaces,
  });

  const spaces = q.data ?? [];

  return (
    <div className="space-y-6" data-testid="spaces-index">
      <PageHeader
        title="Team Spaces"
        description="A shared home for each department, team, or group: its channels, shared inboxes, projects, files, calendar, and meeting room."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ButtonLink to="/app/lobby" variant="secondary" size="sm">
              <IconMegaphone className="h-4 w-4" />Company lobby
            </ButtonLink>
            <ButtonLink to="/app/settings/team?tab=structure" variant="primary" size="sm">
              <IconBuilding className="h-4 w-4" />Manage structure
            </ButtonLink>
          </div>
        }
      />

      {q.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-36 rounded-xl" />)}
        </div>
      ) : q.isError ? (
        <Card className="p-6">
          <LoadFailure block error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : !spaces.length ? (
        <Card className="p-8">
          <EmptyState
            icon={<IconBuilding />}
            title="No team spaces yet"
            body="Create departments, teams, or groups in Workspace Settings to give each team its own space."
            action={
              <ButtonLink to="/app/settings/team?tab=structure" size="sm">
                <IconPlus className="h-4 w-4" />Open organisation settings
              </ButtonLink>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {spaces.map((s) => (
            <Link key={s.unit.id} to={`/app/spaces/${s.unit.id}`} className="group block">
              <Card className="flex h-full flex-col p-5 transition-colors hover:border-line-strong">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="h-3 w-3 shrink-0 rounded-full"
                      style={{ background: s.unit.color || "#6366f1" }}
                      aria-hidden
                    />
                    <h2 className="truncate text-[15px] font-semibold group-hover:text-brand-hover">{s.unit.name}</h2>
                  </div>
                  <Badge tone="neutral">{KIND_LABEL[s.unit.kind]}</Badge>
                </div>
                {s.unit.description && (
                  <p className="mt-2 line-clamp-2 text-[13px] text-muted">{s.unit.description}</p>
                )}
                <div className="mt-auto pt-4 text-[12px] text-subtle">
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    <span>{s.counts.members} members</span>
                    <span>{s.counts.projects} projects</span>
                    <span>{s.counts.channels} channels</span>
                    <span>{s.counts.mailboxes} inboxes</span>
                  </div>
                  {s.unit.lead && (
                    <div className="mt-1.5 truncate text-[12px] text-muted">
                      Lead: {s.unit.lead.name}
                    </div>
                  )}
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

type SpaceTab = "overview" | "work" | "channels" | "drive" | "calendar" | "rooms";

export function SpaceDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [tab, setTab] = useState<SpaceTab>("overview");
  const [channelOpen, setChannelOpen] = useState(false);
  const [channelName, setChannelName] = useState("");
  const [channelPrivate, setChannelPrivate] = useState(false);
  const [mailboxId, setMailboxId] = useState("");
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [roomOpen, setRoomOpen] = useState(false);
  const [roomTitle, setRoomTitle] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Partial<Record<SpaceTab, HTMLButtonElement | null>>>({});
  const tabsId = useId();
  const channelFormId = useId();
  const folderFormId = useId();
  const roomFormId = useId();
  const { confirm, dialogs } = useDialogs();

  const detail = useQuery({
    queryKey: ["space", id],
    enabled: !!id,
    queryFn: () => api.get<TeamSpaceDetail>(`/spaces/${id}`),
  });

  const allMailboxes = useQuery({
    queryKey: ["mailboxes"],
    enabled: !!detail.data?.canManage && (tab === "channels" || tab === "overview"),
    queryFn: async () =>
      (await api.get<{ mailboxes: { id: string; address: string; displayName: string; personal: boolean }[] }>("/mailboxes")).mailboxes,
  });

  const driveList = useQuery({
    queryKey: ["drive", "space", id],
    enabled: !!id && tab === "drive" && !!detail.data?.canReadDrive,
    queryFn: () => api.get<DriveList>(`/drive/list?view=team&unitId=${encodeURIComponent(id)}`),
  });

  const cal = useQuery({
    queryKey: ["space-calendar", id],
    enabled: !!id && tab === "calendar",
    queryFn: () => api.get<TeamCalendarData>(`/spaces/${id}/calendar`),
  });

  const refreshSpace = () => {
    void qc.invalidateQueries({ queryKey: ["space", id] });
    void qc.invalidateQueries({ queryKey: ["spaces"] });
    void qc.invalidateQueries({ queryKey: ["spaces-nav"] });
  };

  const createChannel = useMutation({
    mutationFn: () =>
      api.post(`/spaces/${id}/channel`, {
        name: channelName.trim() || undefined,
        private: channelPrivate,
      }),
    onSuccess: () => {
      toast.success("Space channel created");
      setChannelOpen(false);
      setChannelName("");
      refreshSpace();
    },
    onError: (e) => showError(e),
  });

  const linkMailbox = useMutation({
    mutationFn: () => api.post(`/spaces/${id}/mailboxes`, { mailboxId }),
    onSuccess: () => {
      toast.success("Shared inbox linked to space");
      setMailboxId("");
      refreshSpace();
    },
    onError: (e) => showError(e),
  });

  const unlinkMailbox = useMutation({
    mutationFn: (mbId: string) => api.del(`/spaces/${id}/mailboxes/${mbId}`),
    onSuccess: () => {
      toast.success("Shared inbox removed from space");
      refreshSpace();
    },
    onError: (e) => showError(e),
  });

  const makeFolder = useMutation({
    mutationFn: () => api.post("/drive/folders", { space: "team", unitId: id, name: folderName }),
    onSuccess: () => {
      toast.success("Folder added to space drive");
      setFolderOpen(false);
      setFolderName("");
      void qc.invalidateQueries({ queryKey: ["drive", "space", id] });
      refreshSpace();
    },
    onError: (e) => showError(e),
  });

  const makeRoom = useMutation({
    mutationFn: () => api.post("/meeting-rooms", { title: roomTitle, unitId: id }),
    onSuccess: () => {
      toast.success("Fixed meeting room created");
      setRoomOpen(false);
      setRoomTitle("");
      refreshSpace();
    },
    onError: (e) => showError(e),
  });

  const uploadFile = async (file: File) => {
    if (uploading) return;
    setUploading(true);
    try {
      const res = await fetch(`/api/drive/upload?space=team&unitId=${encodeURIComponent(id)}&name=${encodeURIComponent(file.name)}`, {
        method: "PUT",
        headers: {
          "x-multies-upload": "1",
          "content-type": file.type || "application/octet-stream",
        },
        body: file,
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(j.error?.message || "Upload failed");
      }
      toast.success(`Uploaded ${file.name}`);
      void qc.invalidateQueries({ queryKey: ["drive", "space", id] });
      refreshSpace();
    } catch (e) {
      showError(e as Error);
    } finally {
      setUploading(false);
    }
  };

  const d = detail.data;
  const availableTeamMailboxes = useMemo(() => {
    const linked = new Set((d?.mailboxes ?? []).map((m) => m.id));
    return (allMailboxes.data ?? []).filter((m) => !m.personal && !linked.has(m.id));
  }, [allMailboxes.data, d?.mailboxes]);

  if (detail.isPending) return <Skeleton className="h-64 rounded-xl" />;
  if (detail.isError) {
    return (
      <Card className="p-6">
        <h1 className="sr-only">Space</h1>
        <LoadFailure block error={detail.error} onRetry={() => detail.refetch()} />
        <div className="mt-2 flex justify-center">
          <Button variant="secondary" size="sm" onClick={() => navigate("/app/spaces")}>
            Back to spaces
          </Button>
        </div>
      </Card>
    );
  }
  if (!d) {
    return (
      <Card className="p-6">
        <p className="text-sm text-bad">Team space not found.</p>
        <Button className="mt-3" variant="secondary" size="sm" onClick={() => navigate("/app/spaces")}>
          Back to spaces
        </Button>
      </Card>
    );
  }

  const spaceTabs: [SpaceTab, string][] = [
    ["overview", "Overview"],
    ["work", `Work (${d.projects.length})`],
    ["channels", `Channels & Mail (${d.channels.length + d.mailboxes.length})`],
    ["drive", "Drive"],
    ["calendar", "Calendar"],
    ["rooms", `Rooms (${d.rooms.length})`],
  ];

  const onTabKeyDown = (e: KeyboardEvent) => {
    const i = spaceTabs.findIndex(([k]) => k === tab);
    const next =
      e.key === "ArrowRight"
        ? spaceTabs[(i + 1) % spaceTabs.length]
        : e.key === "ArrowLeft"
          ? spaceTabs[(i - 1 + spaceTabs.length) % spaceTabs.length]
          : e.key === "Home"
            ? spaceTabs[0]
            : e.key === "End"
              ? spaceTabs[spaceTabs.length - 1]
              : null;
    if (!next) return;
    e.preventDefault();
    setTab(next[0]);
    tabRefs.current[next[0]]?.focus();
  };

  return (
    <div className="space-y-6" data-testid="space-detail">
      <PageHeader
        title={d.unit.name}
        description={d.unit.description || `${KIND_LABEL[d.unit.kind]} space · ${d.members.length} members`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ButtonLink to="/app/spaces" variant="ghost" size="sm">All spaces</ButtonLink>
            <ButtonLink to={`/app/tasks?newProject=1&unitId=${encodeURIComponent(d.unit.id)}`} variant="secondary" size="sm">
              <IconPlus className="h-4 w-4" />New project
            </ButtonLink>
            {d.canManage && (
              <Button size="sm" onClick={() => { setChannelName(d.unit.slug); setChannelOpen(true); }}>
                <IconChat className="h-4 w-4" />Add channel
              </Button>
            )}
          </div>
        }
      />

      <div
        className="flex flex-wrap gap-1 rounded-lg bg-fill p-0.5 text-sm sm:w-fit"
        role="tablist"
        aria-label="Space sections"
        onKeyDown={onTabKeyDown}
      >
        {spaceTabs.map(([key, label]) => (
          <button
            key={key}
            ref={(el) => { tabRefs.current[key] = el; }}
            type="button"
            role="tab"
            id={`${tabsId}-tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`${tabsId}-panel-${key}`}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            className={cn(
              "rounded-md px-3 py-1.5 text-[13px] transition-colors",
              tab === key ? "bg-surface font-medium text-fg shadow-card" : "text-muted hover:text-fg",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`${tabsId}-panel-${tab}`} aria-labelledby={`${tabsId}-tab-${tab}`}>

      {tab === "overview" && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="p-5 lg:col-span-2">
            <h2 className="text-[14px] font-semibold">Members ({d.members.length})</h2>
            <ul className="mt-3 divide-y divide-line">
              {d.members.map((m) => (
                <li key={m.userId} className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{m.name || m.email}</div>
                    <div className="truncate text-[12px] text-muted">{m.title || m.email}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {m.unitRole === "lead" && <Badge tone="brand">Lead</Badge>}
                    <Badge tone="neutral">{m.workspaceRole}</Badge>
                  </div>
                </li>
              ))}
              {!d.members.length && <li className="py-4 text-[13px] text-muted">No members assigned yet.</li>}
            </ul>
          </Card>

          <div className="space-y-4">
            <Card className="p-5">
              <h2 className="text-[14px] font-semibold">Quick access</h2>
              <div className="mt-3 space-y-2 text-[13px]">
                {d.channels[0] && (
                  <Link to={`/app/chat/${d.channels[0].id}`} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                    <IconChat className="h-4 w-4 text-muted" />#{d.channels[0].name}
                  </Link>
                )}
                {d.mailboxes.map((mb) => (
                  <Link key={mb.id} to="/app/mail" className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                    <IconMail className="h-4 w-4 text-muted" />
                    <span className="truncate">{mb.address}</span>
                  </Link>
                ))}
                {d.rooms[0] && (
                  <Link to={`/app/rooms/${d.rooms[0].id}`} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                    <IconVideo className="h-4 w-4 text-muted" />{d.rooms[0].title}
                  </Link>
                )}
              </div>
            </Card>

            <Card className="p-5">
              <h2 className="text-[14px] font-semibold">Space announcements</h2>
              {d.announcements.length ? (
                <ul className="mt-3 space-y-3 text-[13px]">
                  {d.announcements.map((a) => (
                    <li key={a.id} className="rounded-lg border border-line p-3">
                      <p className="whitespace-pre-wrap">{a.body}</p>
                      <div className="mt-1.5 text-[11.5px] text-subtle">
                        {a.authorName} · {timeAgo(a.createdAt)}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-[13px] text-muted">No announcements posted in this space yet.</p>
              )}
            </Card>
          </div>
        </div>
      )}

      {tab === "work" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold">Projects ({d.projects.length})</h2>
              <ButtonLink to={`/app/tasks?unitId=${encodeURIComponent(d.unit.id)}`} size="sm" variant="ghost">Open Tasks</ButtonLink>
            </div>
            <ul className="mt-3 divide-y divide-line">
              {d.projects.map((p) => (
                <li key={p.id}>
                  <Link to={`/app/tasks?project=${encodeURIComponent(p.id)}`} className="flex items-center gap-2.5 py-2.5 text-[13px] hover:text-brand-hover">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: p.color }} aria-hidden />
                    <span className="font-mono text-[11.5px] text-muted">{p.key}</span>
                    <span className="truncate font-medium">{p.name}</span>
                  </Link>
                </li>
              ))}
              {!d.projects.length && <li className="py-4 text-[13px] text-muted">No projects linked to this space yet.</li>}
            </ul>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold">Goals ({d.goals.length})</h2>
              <ButtonLink to="/app/goals" size="sm" variant="ghost">All goals</ButtonLink>
            </div>
            <ul className="mt-3 divide-y divide-line">
              {d.goals.map((g) => (
                <li key={g.id} className="flex items-center justify-between gap-2 py-2.5 text-[13px]">
                  <span className="truncate font-medium">{g.name}</span>
                  {g.due && <span className="text-[12px] text-muted">Due {g.due.slice(0, 10)}</span>}
                </li>
              ))}
              {!d.goals.length && <li className="py-4 text-[13px] text-muted">No goals linked to this space yet.</li>}
            </ul>
          </Card>
        </div>
      )}

      {tab === "channels" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold">Team channels</h2>
              {d.canManage && (
                <Button size="sm" variant="secondary" onClick={() => { setChannelName(d.unit.slug); setChannelOpen(true); }}>
                  <IconPlus className="h-3.5 w-3.5" />Create channel
                </Button>
              )}
            </div>
            <ul className="mt-3 divide-y divide-line">
              {d.channels.map((ch) => (
                <li key={ch.id} className="flex items-center justify-between gap-2 py-2.5 text-[13px]">
                  <Link to={`/app/chat/${ch.id}`} className="min-w-0 font-medium hover:text-brand-hover">
                    #{ch.name}
                    {ch.topic && <span className="ml-2 text-[12px] font-normal text-muted">{ch.topic}</span>}
                  </Link>
                  {ch.private && <Badge tone="neutral">Private</Badge>}
                </li>
              ))}
              {!d.channels.length && <li className="py-4 text-[13px] text-muted">No channel linked to this space yet.</li>}
            </ul>
          </Card>

          <Card className="p-5">
            <h2 className="text-[14px] font-semibold">Shared team inboxes</h2>
            <p className="mt-1 text-[12.5px] text-muted">Members of this team space automatically receive access to linked shared inboxes. Personal mailboxes cannot be linked.</p>
            {d.canManage && (
              <div className="mt-3 flex gap-2">
                <Select aria-label="Shared mailbox" value={mailboxId} onChange={(e) => setMailboxId(e.target.value)} className="h-9 flex-1 text-[13px]">
                  <option value="">Select shared mailbox...</option>
                  {availableTeamMailboxes.map((m) => (
                    <option key={m.id} value={m.id}>{m.address}{m.displayName ? ` (${m.displayName})` : ""}</option>
                  ))}
                </Select>
                <Button size="sm" disabled={!mailboxId} loading={linkMailbox.isPending} onClick={() => linkMailbox.mutate()}>
                  Link inbox
                </Button>
              </div>
            )}
            <ul className="mt-3 divide-y divide-line">
              {d.mailboxes.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2 py-2.5 text-[13px]">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{m.address}</div>
                    {m.displayName && <div className="truncate text-[12px] text-muted">{m.displayName}</div>}
                  </div>
                  {d.canManage && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={unlinkMailbox.isPending && unlinkMailbox.variables === m.id}
                      onClick={async () => {
                        if (!(await confirm({
                          title: `Remove ${m.address} from this space?`,
                          description: "Members of this team space will lose automatic access to this shared inbox.",
                          confirmLabel: "Remove",
                          tone: "danger",
                        }))) return;
                        unlinkMailbox.mutate(m.id);
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
              {!d.mailboxes.length && <li className="py-4 text-[13px] text-muted">No shared team mailboxes linked yet.</li>}
            </ul>
          </Card>
        </div>
      )}

      {tab === "drive" && (
        <Card className="p-5">
          {!d.canReadDrive ? (
            <EmptyState icon={<IconFolder />} title="Space drive is restricted" body="Join this team space to browse and upload team files here." />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold">Team drive ({driveList.data?.items.length ?? d.files.length})</h2>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setFolderOpen(true)}>
                    <IconFolderPlus className="h-4 w-4" />New folder
                  </Button>
                  <Button size="sm" loading={uploading} onClick={() => fileRef.current?.click()}>
                    <IconUpload className="h-4 w-4" />Upload file
                  </Button>
                  <input
                    ref={fileRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void uploadFile(f);
                      e.target.value = "";
                    }}
                  />
                </div>
              </div>
              {driveList.isPending ? (
                <Skeleton className="mt-4 h-32" />
              ) : driveList.isError ? (
                <LoadFailure className="mt-4" error={driveList.error} onRetry={() => driveList.refetch()} />
              ) : (
                <ul className="mt-3 divide-y divide-line">
                  {(driveList.data?.items ?? []).map((item) => (
                    <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
                      <div className="flex min-w-0 items-center gap-2">
                        <IconFolder className="h-4 w-4 shrink-0 text-muted" />
                        <span className="truncate font-medium">{item.name}</span>
                      </div>
                      <span className="text-[12px] text-muted">{item.kind} · {item.createdBy.name}</span>
                    </li>
                  ))}
                  {!(driveList.data?.items.length ?? 0) && (
                    <li className="py-4 text-[13px] text-muted">No files in this team drive yet.</li>
                  )}
                </ul>
              )}
            </>
          )}
        </Card>
      )}

      {tab === "calendar" && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold">Team calendar</h2>
              <p className="text-[12.5px] text-muted">Unit meetings, due project tasks, and approved time away ({tz()}).</p>
            </div>
            <a
              href={`/api/spaces/${encodeURIComponent(id)}/calendar.ics`}
              download
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-[13px] font-medium hover:bg-hover"
            >
              <IconDownload className="h-4 w-4" />Download .ics
            </a>
          </div>
          {cal.isPending ? (
            <Skeleton className="mt-4 h-40" />
          ) : cal.isError ? (
            <LoadFailure className="mt-4" error={cal.error} onRetry={() => cal.refetch()} />
          ) : cal.data ? (
            <div className="mt-4 grid gap-4 lg:grid-cols-3">
              <div>
                <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-subtle">Meetings ({cal.data.meetings.length})</h3>
                <ul className="space-y-2 text-[13px]">
                  {cal.data.meetings.map((m) => (
                    <li key={m.id} className="rounded-lg border border-line p-2.5">
                      <Link to={`/app/meetings/${m.id}`} className="font-medium hover:text-brand-hover">{m.title}</Link>
                      <div className="text-[12px] text-muted">{zonedDateTime(m.startsAt)}</div>
                    </li>
                  ))}
                  {!cal.data.meetings.length && <li className="text-[12.5px] text-muted">None in window.</li>}
                </ul>
              </div>
              <div>
                <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-subtle">Due tasks ({cal.data.tasks.length})</h3>
                <ul className="space-y-2 text-[13px]">
                  {cal.data.tasks.map((t) => (
                    <li key={t.id} className="rounded-lg border border-line p-2.5">
                      <Link to={`/app/tasks/${t.ref}`} className="font-medium hover:text-brand-hover">{t.ref}: {t.title}</Link>
                      <div className="text-[12px] text-muted">{t.projectName}{t.dueAt ? ` · ${t.dueAt.slice(0, 10)}` : ""}</div>
                    </li>
                  ))}
                  {!cal.data.tasks.length && <li className="text-[12.5px] text-muted">None in window.</li>}
                </ul>
              </div>
              <div>
                <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-subtle">Time away ({cal.data.away.length})</h3>
                <ul className="space-y-2 text-[13px]">
                  {cal.data.away.map((a) => (
                    <li key={a.id} className="rounded-lg border border-line p-2.5">
                      <div className="flex items-center justify-between gap-2 font-medium">
                        <span>{a.userName}</span>
                        <Badge tone={a.status === "approved" ? "ok" : "warn"}>{a.status}</Badge>
                      </div>
                      <div className="text-[12px] text-muted">{a.startDate} to {a.endDate} · {a.kind}</div>
                    </li>
                  ))}
                  {!cal.data.away.length && <li className="text-[12.5px] text-muted">Nobody away in window.</li>}
                </ul>
              </div>
            </div>
          ) : null}
        </Card>
      )}

      {tab === "rooms" && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold">Fixed meeting rooms</h2>
              <p className="text-[12.5px] text-muted">Permanent named rooms with reusable invite links.</p>
            </div>
            <Button size="sm" onClick={() => setRoomOpen(true)}>
              <IconPlus className="h-4 w-4" />New room
            </Button>
          </div>
          <ul className="mt-4 divide-y divide-line">
            {d.rooms.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-[13px]">
                <div className="min-w-0">
                  <div className="font-medium">{r.title}</div>
                  <div className="truncate font-mono text-[12px] text-muted">{r.publicUrl}</div>
                </div>
                <div className="flex items-center gap-2">
                  <CopyButton value={r.publicUrl} />
                  {r.active ? (
                    <ButtonLink to={`/app/rooms/${r.id}`} size="sm">
                      <IconVideo className="h-4 w-4" />Join
                    </ButtonLink>
                  ) : (
                    <Button size="sm" disabled>
                      <IconVideo className="h-4 w-4" />Paused
                    </Button>
                  )}
                </div>
              </li>
            ))}
            {!d.rooms.length && <li className="py-4 text-[13px] text-muted">No fixed meeting rooms for this space yet.</li>}
          </ul>
        </Card>
      )}
      </div>

      <Dialog
        open={channelOpen}
        onClose={() => setChannelOpen(false)}
        title="Create space channel"
        footer={
          <>
            <Button variant="secondary" onClick={() => setChannelOpen(false)}>Cancel</Button>
            <Button type="submit" form={channelFormId} loading={createChannel.isPending}>Create channel</Button>
          </>
        }
      >
        <form
          id={channelFormId}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!createChannel.isPending) createChannel.mutate();
          }}
        >
          <Field label="Channel name">
            {(p) => <Input {...p} value={channelName} onChange={(e) => setChannelName(e.target.value)} placeholder={d.unit.slug} />}
          </Field>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={channelPrivate} onChange={(e) => setChannelPrivate(e.target.checked)} />
            Private to space members only
          </label>
        </form>
      </Dialog>

      <Dialog
        open={folderOpen}
        onClose={() => setFolderOpen(false)}
        title="New folder in team drive"
        footer={
          <>
            <Button variant="secondary" onClick={() => setFolderOpen(false)}>Cancel</Button>
            <Button type="submit" form={folderFormId} disabled={!folderName.trim()} loading={makeFolder.isPending}>Create folder</Button>
          </>
        }
      >
        <form
          id={folderFormId}
          onSubmit={(e) => {
            e.preventDefault();
            if (folderName.trim() && !makeFolder.isPending) makeFolder.mutate();
          }}
        >
          <Field label="Folder name">
            {(p) => <Input {...p} value={folderName} onChange={(e) => setFolderName(e.target.value)} placeholder="Runbooks" autoFocus />}
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={roomOpen}
        onClose={() => setRoomOpen(false)}
        title="New fixed meeting room"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRoomOpen(false)}>Cancel</Button>
            <Button type="submit" form={roomFormId} disabled={!roomTitle.trim()} loading={makeRoom.isPending}>Create room</Button>
          </>
        }
      >
        <form
          id={roomFormId}
          onSubmit={(e) => {
            e.preventDefault();
            if (roomTitle.trim() && !makeRoom.isPending) makeRoom.mutate();
          }}
        >
          <Field label="Room title">
            {(p) => <Input {...p} value={roomTitle} onChange={(e) => setRoomTitle(e.target.value)} placeholder={`${d.unit.name} Standup`} autoFocus />}
          </Field>
        </form>
      </Dialog>

      {dialogs}
    </div>
  );
}
