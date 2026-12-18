import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/web/components/ui/button";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Input } from "@/web/components/ui/input";
import { Avatar, Card, Switch } from "@/web/components/ui/misc";
import { IconArrowLeft, IconDevices, IconHistory, IconLaptop, IconLock, IconPlus, IconSettings, IconSmartphone, IconTeam, IconTrash, type IconComponent } from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { initials } from "@/web/lib/format";
import { deviceNameProblem, mnetApi } from "@/web/lib/mnet";
import { useDebounced } from "@/web/lib/search";
import type { MnetGrantKind, MnetLevel, MnetOwnSharing, MnetPolicy, MnetSession, MnetWorkspaceDevice } from "@/web/lib/types";
import { problemText } from "./devices-add";
import {
  alwaysElsewhere, alwaysFor, canBeOpened, clockText, historyDays, LEVEL_LABEL, levelLine, levelOff, LEVELS, nounOf, peopleSearch, sessionLine, showSearch,
  targetKey, targetName, untilText,
} from "./devices-model";

/**
 * A person's own device on the Devices page: its name, who can use it and who did. Always allow shows here and can be
 * stopped here, never turned on: that is done at the device. Nobody else, an admin included, ever opens this.
 */

export const DEVICE_ICON: Record<string, IconComponent> = { android: IconSmartphone, ios: IconSmartphone, windows: IconLaptop, macos: IconLaptop, linux: IconLaptop };
type GivenLevel = Exclude<MnetLevel, "none">;
type Target = { kind: MnetGrantKind; id: string; name: string; platform?: string };

export function DeviceMark({ icon: Icon, small, quiet }: { icon: IconComponent; small?: boolean; quiet?: boolean }) {
  return <span className={cn("grid shrink-0 place-items-center bg-fill", small ? "h-8 w-8 rounded-lg" : "h-10 w-10 rounded-xl", quiet ? "text-subtle" : "text-fg")} aria-hidden><Icon className={small ? "h-4 w-4" : "h-5 w-5"} /></span>;
}
function TargetMark({ target, small }: { target: Target; small?: boolean }) {
  if (target.kind === "person") return <Avatar label={initials(target.name)} className={small ? "h-8 w-8" : "h-10 w-10 text-[13px]"} />;
  return <DeviceMark small={small} icon={target.kind === "everyone" ? IconTeam : target.kind === "mine" ? IconDevices : DEVICE_ICON[target.platform ?? ""] ?? IconDevices} />;
}

/** See, View, Control. One button is pressed; the rest of the sentence is in the group's name. */
export function LevelButtons({ value, onPick, label, off, busy, wide }: {
  value: GivenLevel | null; onPick: (l: GivenLevel) => void; label: string; off?: (l: GivenLevel) => boolean; busy?: boolean; wide?: boolean;
}) {
  return (
    <div role="group" aria-label={label} aria-busy={busy || undefined} className={cn("grid grid-cols-3 gap-0.5 rounded-xl bg-fill p-0.5", wide ? "w-full" : "w-full sm:w-auto")}>
      {LEVELS.map((l) => (
        <button
          key={l} type="button" aria-pressed={l === value} disabled={off?.(l)} onClick={() => { if (l !== value && !busy) onPick(l); }}
          className={cn("min-h-9 rounded-[10px] px-3.5 text-[13px] font-medium transition-colors max-sm:min-h-11 disabled:cursor-not-allowed disabled:opacity-45",
            l === value ? "bg-surface text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg")}
        >{LEVEL_LABEL[l]}</button>
      ))}
    </div>
  );
}

export interface ManageProps {
  device: MnetWorkspaceDevice;
  /** The person's other devices in this workspace. */
  others: MnetWorkspaceDevice[];
  workspaceId: string;
  workspaceName: string;
  /** Undefined while it loads or when it could not be read. */
  policy?: MnetPolicy;
  admin: boolean;
  onClose: () => void;
  onSharing: (id: string, sharing: MnetOwnSharing) => void;
  onRenamed: (id: string, name: string) => void;
}
type View = "main" | "share" | "history";

export function ManageDeviceDialog(props: Omit<ManageProps, "device"> & { device: MnetWorkspaceDevice | null }) {
  const { device } = props;
  const [view, setView] = useState<View>("main");
  const id = device?.id;
  useEffect(() => { setView("main"); }, [id]);
  const title = !device ? "" : view === "share" ? `Share ${device.deviceName}` : view === "history" ? `History of ${device.deviceName}` : device.deviceName;
  return (
    <Dialog open={!!device} onClose={props.onClose} title={title} size="lg">
      {device && <ManageBody key={device.id} {...props} device={device} view={view} setView={setView} />}
    </Dialog>
  );
}

function ManageBody({ view, setView, ...props }: ManageProps & { view: View; setView: (v: View) => void }) {
  const top = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  // Going to another part of the dialog moves focus to it, so a keyboard or screen reader follows. data-autofocus: the
  // dialog opens here rather than in the name field, which would bring up a phone's keyboard over the list.
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    top.current?.focus();
  }, [view]);
  return (
    <div ref={top} tabIndex={-1} data-autofocus="" className="outline-none" data-testid="mnet-manage" data-view={view}>
      {view === "main" && <DeviceMain {...props} onShare={() => setView("share")} onHistory={() => setView("history")} />}
      {view === "share" && <SharePicker {...props} onBack={() => setView("main")} />}
      {view === "history" && <DeviceHistory device={props.device} onBack={() => setView("main")} />}
    </div>
  );
}

/** "Name": saved by its button or Enter. */
function NameField({ device, onRenamed }: { device: MnetWorkspaceDevice; onRenamed: ManageProps["onRenamed"] }) {
  const [name, setName] = useState(device.deviceName);
  const [problem, setProblem] = useState<string | null>(null);
  const fieldId = useId();
  const save = useMutation({ mutationFn: (n: string) => mnetApi.rename(device.id, n), onSuccess: (r) => { setName(r.deviceName); onRenamed(device.id, r.deviceName); } });
  const error = problem ?? (save.isError ? problemText(save.error) : null);
  return (
    <form onSubmit={(e) => { e.preventDefault(); const bad = deviceNameProblem(name); setProblem(bad); if (!bad) save.mutate(name.normalize("NFC").trim()); }} noValidate>
      <label htmlFor={fieldId} className="mb-1.5 block text-[13px] font-medium text-muted">Name</label>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Input id={fieldId} value={name} maxLength={80} autoComplete="off" aria-invalid={!!error || undefined} aria-describedby={`${fieldId}-note`}
            onChange={(e) => { setName(e.target.value); setProblem(null); save.reset(); }} data-testid="mnet-device-rename" />
        </div>
        <Button type="submit" variant="secondary" loading={save.isPending}>Save name</Button>
      </div>
      <p id={`${fieldId}-note`} role={error ? "alert" : "status"} className={cn("text-[13px]", (error || save.isSuccess) && "mt-1.5", error ? "text-bad" : "text-muted")}>{error ?? (save.isSuccess ? "Name saved." : "")}</p>
    </form>
  );
}

/** The change being saved, shown at once; the server's answer replaces it, and a failure puts the old one back. */
type Change = { kind: MnetGrantKind; targetId: string; level: MnetLevel };

function DeviceMain({ device, others, workspaceName, policy, admin, onSharing, onRenamed, onShare, onHistory }: ManageProps & { onShare: () => void; onHistory: () => void }) {
  const sharing = device.sharing ?? { rev: 0, grants: [], always: [], paused: false };
  const opens = canBeOpened(device.platform);
  const noun = nounOf(device.platform);
  const headingId = useId();
  const shareButton = useRef<HTMLButtonElement>(null);
  const [said, setSaid] = useState("");
  const change = useMutation({
    mutationFn: (c: Change) => mnetApi.setGrant(device.id, c),
    onMutate: () => setSaid(""),
    onSuccess: (s, c) => {
      const name = targetName({ kind: c.kind, name: sharing.grants.find((g) => g.kind === c.kind && g.id === c.targetId)?.name ?? "" }, workspaceName);
      onSharing(device.id, s);
      setSaid(c.level === "none" ? `${name} can no longer use this ${noun}.` : `Saved. ${name}: ${LEVEL_LABEL[c.level]}.`);
      if (c.level === "none") requestAnimationFrame(() => shareButton.current?.focus()); // its row is gone
    },
  });
  const stop = useMutation({
    mutationFn: () => mnetApi.stopAlways(device.id),
    onSuccess: (s) => { onSharing(device.id, s); setSaid(`Always allow is off. To turn it on again, use the ${noun} itself.`); requestAnimationFrame(() => shareButton.current?.focus()); },
  });
  const pending = change.isPending ? change.variables : null;
  // Mnet can't show an iPhone's screen yet, so My devices means nothing there; what matters is who sees it.
  const rows = opens ? sharing.grants : sharing.grants.filter((g) => g.kind !== "mine");
  const elsewhere = alwaysElsewhere(sharing);
  const single = sharing.always.length === 1;
  const error = change.error ?? stop.error;
  return (
    <div className="space-y-5">
      <NameField device={device} onRenamed={onRenamed} />
      <section aria-labelledby={headingId}>
        <h3 id={headingId} className="mb-2 text-[15px] font-semibold">{opens ? `Who can use this ${noun}` : "Who can see this iPhone"}</h3>
        {!opens && <p className="mb-3 text-sm leading-relaxed text-muted">Mnet can't show an iPhone's screen yet. You can still use it to open your other devices.</p>}
        {rows.length ? (
          <ul className="divide-y divide-line rounded-2xl border border-line" data-testid="mnet-grants">
            {rows.map((g) => {
              const target: Target = { ...g, platform: others.find((o) => o.id === g.id)?.platform };
              const name = targetName(g, workspaceName);
              const always = alwaysFor(sharing, g.kind, g.id);
              const mine = pending?.kind === g.kind && pending.targetId === g.id;
              const shown = mine && pending.level !== "none" ? pending.level : g.level;
              return (
                <li key={targetKey(g.kind, g.id)} className={cn("px-3 py-3", mine && pending.level === "none" && "opacity-50")} data-testid="mnet-grant-row">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
                    <TargetMark target={target} />
                    <span className="min-w-[7rem] flex-1">
                      <span className="block text-[14px] font-medium [overflow-wrap:anywhere]">{name}</span>
                      <span className="block text-[12.5px] text-muted">{!opens || shown === "see" ? "Can't open it" : always ? (sharing.paused ? "Asks each time for now" : "No need to ask") : "Asks each time"}</span>
                    </span>
                    {opens && (
                      <span className="max-sm:order-last max-sm:w-full">
                        <LevelButtons value={shown} busy={change.isPending} label={`What ${g.kind === "mine" ? "your devices" : name} can do`} off={(l) => levelOff(always, g.level, l)}
                          onPick={(level) => change.mutate({ kind: g.kind, targetId: g.id, level })} />
                      </span>
                    )}
                    <Button variant="ghost" size="icon" aria-label={`Stop sharing with ${g.kind === "mine" ? "my devices" : name}`} disabled={change.isPending}
                      onClick={() => change.mutate({ kind: g.kind, targetId: g.id, level: "none" })}><IconTrash className="h-4 w-4" aria-hidden /></Button>
                  </div>
                  {always && (
                    <AlwaysNote until={always.until} paused={sharing.paused} noun={noun} onStop={single ? () => stop.mutate() : undefined} stopping={stop.isPending} stopLabel={`Stop Always allow for ${name}`} />
                  )}
                </li>
              );
            })}
          </ul>
        ) : <p className="text-sm text-muted">{opens ? "Nobody. It is shared with no one." : "Only you."}</p>}
        {elsewhere.map((a) => (
          <AlwaysNote key={targetKey(a.kind, a.id)} who={a.name} until={a.until} paused={sharing.paused} noun={noun} onStop={single ? () => stop.mutate() : undefined} stopping={stop.isPending} stopLabel={`Stop Always allow for ${a.name}`} />
        ))}
        {sharing.always.length > 1 && (
          <Button variant="danger" className="mt-3 w-full sm:w-auto" loading={stop.isPending} onClick={() => stop.mutate()}>Stop Always allow for all {sharing.always.length}</Button>
        )}
        {error && <p role="alert" className="mt-2 text-sm text-bad">{problemText(error)}</p>}
        <p role="status" className={cn("text-[13px] text-muted", said && "mt-2")}>{said}</p>
        {opens && <Button ref={shareButton} variant="secondary" className="mt-3" onClick={onShare}><IconPlus className="h-4 w-4" aria-hidden />Share with someone</Button>}
        {opens && (
          <p className="mt-4 flex gap-2 text-[13px] leading-relaxed text-muted">
            <IconLock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span><strong className="font-semibold text-fg">Always allow:</strong> {policy && !policy.alwaysAllowed
              ? `${workspaceName} doesn't allow this. ${admin ? "You can change it in Workspace settings on this page." : "Ask an admin."}`
              : "Turn this on at the device. Here you can only stop it."}</span>
          </p>
        )}
      </section>
      {opens && (
        <Button variant="ghost" className="-ml-3" onClick={onHistory} data-testid="mnet-history-open"><IconHistory className="h-4 w-4" aria-hidden />History: who used it, and when</Button>
      )}
    </div>
  );
}

/** Someone can connect with nobody there. Said plainly wherever it is true, with the way to stop it. */
function AlwaysNote({ who, until, paused, noun, onStop, stopping, stopLabel }: {
  who?: string; until: number | null; paused: boolean; noun: string; onStop?: () => void; stopping: boolean; stopLabel: string;
}) {
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-warn-soft px-3 py-2.5 text-[13px] leading-relaxed" data-testid="mnet-always">
      <IconLock className="h-4 w-4 shrink-0 text-warn" aria-hidden />
      <p className="min-w-[10rem] flex-1 text-fg">
        <strong className="font-semibold">{who ? `${who}: ` : ""}Always allow, {paused ? "paused" : untilText(until, Date.now())}.</strong> {paused ? `Turn it back on at the ${noun}.` : `To give more, use the ${noun} itself.`}
      </p>
      {onStop && <Button size="sm" variant="danger" loading={stopping} onClick={onStop} aria-label={stopLabel}>Stop</Button>}
    </div>
  );
}

const BackButton = ({ onBack }: { onBack: () => void }) => <Button variant="secondary" onClick={onBack}><IconArrowLeft className="h-4 w-4" aria-hidden />Back</Button>;

/**
 * Share with someone: who, then what they can do. People who already have a row are changed there, not here. A workspace
 * with more people than one list holds is searched in Multies as the person types; the one picked stays picked.
 */
function SharePicker({ device, others, workspaceId, workspaceName, onSharing, onBack }: ManageProps & { onBack: () => void }) {
  const [readId] = useState(() => crypto.randomUUID());
  const people = useQuery({ queryKey: ["mnet-people", workspaceId, readId], gcTime: 0, retry: false, queryFn: () => mnetApi.people(workspaceId) });
  const [picked, setPicked] = useState<Target | null>(null);
  const [level, setLevel] = useState<GivenLevel>("view");
  const [query, setQuery] = useState("");
  const more = people.data?.more === true;
  const asked = useDebounced(peopleSearch(query, more), 250);
  const found = useQuery({
    queryKey: ["mnet-people", workspaceId, readId, asked], enabled: asked !== "", gcTime: 0, retry: false, placeholderData: keepPreviousData,
    queryFn: () => mnetApi.people(workspaceId, asked),
  });
  const shown = asked ? found : people;
  const share = useMutation({
    mutationFn: (t: Target) => mnetApi.setGrant(device.id, { kind: t.kind, targetId: t.id, level }),
    onSuccess: (s) => { onSharing(device.id, s); onBack(); },
  });
  const has = new Set((device.sharing?.grants ?? []).map((g) => targetKey(g.kind, g.id)));
  const all = ([
    ...(shown.data?.people ?? []).map((p) => ({ kind: "person" as const, ...p })),
    { kind: "everyone", id: "", name: "" }, { kind: "mine", id: "", name: "" },
    ...others.map((o) => ({ kind: "device" as const, id: o.id, name: o.deviceName, platform: o.platform })),
  ] as Target[]).filter((t) => !has.has(targetKey(t.kind, t.id)));
  const label = (t: Target) => (t.kind === "mine" ? "All my devices" : targetName(t, workspaceName));
  const searching = more || showSearch(all.length);
  const q = searching ? query.trim().toLowerCase() : "";
  const list = all.filter((t) => label(t).toLowerCase().includes(q));
  return (
    <SharePickerView
      state={shown.isPending ? "loading" : shown.isError ? "error" : "ready"} error={shown.error} onRetry={() => void shown.refetch()}
      list={list.map((t) => ({ target: t, label: label(t) }))} query={searching ? query : null} onQuery={setQuery} more={shown.data?.more === true}
      picked={picked} onPick={setPicked} level={level} onLevel={setLevel}
      line={picked ? levelLine(picked, level, device.platform, workspaceName) : "Choose who, then what they can do."}
      saving={share.isPending} problem={share.error} onBack={onBack} onShare={() => { if (picked) share.mutate(picked); }}
    />
  );
}

/** The picker from plain props (rendered in tests). */
export function SharePickerView({ state, error, onRetry, list, query, onQuery, more, picked, onPick, level, onLevel, line, saving, problem, onBack, onShare }: {
  state: "loading" | "error" | "ready"; error?: unknown; onRetry: () => void; list: { target: Target; label: string }[];
  /** Null: too few to need a search box. */
  query: string | null; onQuery: (q: string) => void;
  /** Multies has more people than it listed: say that a search finds them. */
  more?: boolean;
  picked: Target | null; onPick: (t: Target) => void; level: GivenLevel; onLevel: (l: GivenLevel) => void;
  line: string; saving: boolean; problem?: unknown; onBack: () => void; onShare: () => void;
}) {
  const group = useId();
  const on = picked ? targetKey(picked.kind, picked.id) : null;
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onShare(); }} data-testid="mnet-share">
      {query !== null && <Input type="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search people and devices" aria-label="Search people and devices" />}
      {state === "loading" && <div className="space-y-2" role="status" aria-label="Loading people">{[0, 1, 2].map((i) => <span key={i} className="block h-12 animate-pulse rounded-xl bg-fill" aria-hidden />)}</div>}
      {state === "error" && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line px-4 py-3 text-sm">
          <span>{problemText(error)} People can't be shown.</span><Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>
        </div>
      )}
      {state !== "loading" && (list.length ? (
        <fieldset className="max-h-[min(22rem,45vh)] overflow-y-auto rounded-2xl border border-line">
          <legend className="sr-only">Who</legend>
          <div className="divide-y divide-line">
            {list.map(({ target, label }) => {
              const key = targetKey(target.kind, target.id);
              return (
                <label key={key} className="flex min-h-12 cursor-pointer items-center gap-3 px-3.5 py-2 hover:bg-hover has-[:focus-visible]:bg-hover">
                  <input type="radio" name={group} value={key} checked={on === key} onChange={() => onPick(target)} className="h-[18px] w-[18px] shrink-0 accent-[var(--color-brand)]" />
                  <TargetMark target={target} small />
                  <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{label}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : <p role="status" className="text-sm text-muted">{query ? `Nobody matches "${query.trim()}".` : "It is already shared with everyone you can choose."}</p>)}
      {state === "ready" && more && (
        <p className="text-[13px] text-muted" data-testid="mnet-share-more">{query?.trim() ? "More people match. Type more of the name." : "Not everyone is listed here. Search by name to find someone."}</p>
      )}
      <LevelButtons value={level} onPick={onLevel} label="What they can do" wide />
      <p className="min-h-10 text-sm leading-relaxed text-muted" aria-live="polite">{line}</p>
      {!!problem && <p role="alert" className="text-sm text-bad">{problemText(problem)}</p>}
      <div className="flex justify-end gap-2"><BackButton onBack={onBack} /><Button type="submit" disabled={!picked} loading={saving}>Share</Button></div>
    </form>
  );
}

function DeviceHistory({ device, onBack }: { device: MnetWorkspaceDevice; onBack: () => void }) {
  const [readId] = useState(() => crypto.randomUUID());
  const sessions = useQuery({ queryKey: ["mnet-sessions", device.id, readId], gcTime: 0, retry: false, queryFn: () => mnetApi.sessions(device.id) });
  return (
    <div className="space-y-4">
      {sessions.isPending ? <div className="space-y-2" role="status" aria-label="Loading history">{[0, 1, 2].map((i) => <span key={i} className="block h-14 animate-pulse rounded-xl bg-fill" aria-hidden />)}</div>
        : sessions.isError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line px-4 py-3 text-sm"><span>{problemText(sessions.error)}</span><Button size="sm" variant="secondary" onClick={() => void sessions.refetch()} loading={sessions.isFetching}>Try again</Button></div>
        : <HistoryList sessions={sessions.data.sessions} now={Date.now()} />}
      <div className="flex justify-end"><BackButton onBack={onBack} /></div>
    </div>
  );
}

/** Who used the device, by day (rendered in tests). */
export function HistoryList({ sessions, now }: { sessions: MnetSession[]; now: number }) {
  if (!sessions.length) return <p className="rounded-2xl border border-dashed border-line-strong px-4 py-8 text-center text-sm text-muted">Nobody has used it yet.</p>;
  return (
    <div className="space-y-4" data-testid="mnet-history">
      {historyDays(sessions, now).map(({ day, sessions: list }) => (
        <section key={day}>
          <h3 className="mb-1.5 text-[13px] font-semibold text-muted">{day}</h3>
          <ul className="divide-y divide-line rounded-2xl border border-line">
            {list.map((s) => (
              <li key={s.id} className="flex items-start gap-3 px-3 py-2.5">
                {s.own ? <DeviceMark small icon={IconDevices} /> : <Avatar label={initials(s.viewer)} />}
                <span className="min-w-0 flex-1 text-[12.5px] text-muted">
                  <span className="block text-sm font-medium text-fg [overflow-wrap:anywhere]">{s.own ? s.viewerDevice || s.viewer : s.viewer}</span>
                  <span className="block">{sessionLine(s, now)}</span>
                  {!s.own && s.viewerDevice && <span className="block [overflow-wrap:anywhere]">{s.viewerDevice}</span>}
                  {s.unattended && <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-warn-soft px-2 py-0.5 text-[12px] font-medium text-warn"><IconLock className="h-3 w-3" aria-hidden />Opened without asking</span>}
                </span>
                <time dateTime={s.startedAt} className="shrink-0 text-[12.5px] text-muted">{clockText(Date.parse(s.startedAt))}</time>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-xs text-muted">Kept for 90 days. Only you can see this.</p>
    </div>
  );
}

/** Workspace settings, for owners and admins. Turning Always allow off asks first, because it ends what is open now. */
export function WorkspaceSettings({ policy, error, workspaceName, onRetry, onSave, saving, problem }: {
  policy?: MnetPolicy; error?: unknown; workspaceName: string; onRetry: () => void; onSave: (p: MnetPolicy) => void; saving: boolean; problem?: unknown;
}) {
  const [asking, setAsking] = useState(false);
  const headingId = useId();
  const row = (title: string, text: string, control: ReactNode) => (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5">
      <div className="min-w-[12rem] flex-1"><p className="text-[14px] font-medium">{title}</p><p className="mt-0.5 text-[12.5px] text-muted">{text}</p></div>
      {control}
    </div>
  );
  return (
    <section aria-labelledby={headingId} data-testid="mnet-settings">
      <Card className="divide-y divide-line">
        <h2 id={headingId} className="flex items-center gap-2 px-4 py-3 text-[14px] font-semibold"><IconSettings className="h-[18px] w-[18px]" aria-hidden />Workspace settings</h2>
        {policy ? (
          <>
            {row("Allow 'Always allow' in this workspace", policy.alwaysAllowed ? "Each device's owner can let someone connect when nobody is there." : "Off. Someone at the device taps Allow each time.",
              <Switch checked={policy.alwaysAllowed} disabled={saving} label="Allow 'Always allow' in this workspace" onChange={(on) => { if (on) onSave({ ...policy, alwaysAllowed: true }); else setAsking(true); }} />)}
            {row("New devices", policy.fresh === "see" ? "The team sees a new device in their list. They can't open it." : "The team sees nothing until the owner shares it.",
              <div role="group" aria-label="What the team sees of new devices" className="grid grid-cols-2 gap-0.5 rounded-xl bg-fill p-0.5 max-sm:w-full">
                {(["none", "see"] as const).map((fresh) => (
                  <button key={fresh} type="button" aria-pressed={policy.fresh === fresh} disabled={saving} onClick={() => { if (policy.fresh !== fresh) onSave({ ...policy, fresh }); }}
                    className={cn("min-h-9 rounded-[10px] px-3.5 text-[13px] font-medium max-sm:min-h-11", policy.fresh === fresh ? "bg-surface text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg")}>{fresh === "none" ? "Nothing" : "See"}</button>
                ))}
              </div>)}
          </>
        ) : error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-sm"><span>{problemText(error)}</span><Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button></div>
        ) : <div className="px-4 py-4" role="status" aria-label="Loading workspace settings"><span className="block h-10 animate-pulse rounded-xl bg-fill" aria-hidden /></div>}
      </Card>
      {!!problem && <p role="alert" className="mt-2 px-1 text-sm text-bad">{problemText(problem)}</p>}
      <ConfirmDialog
        open={asking} onClose={() => setAsking(false)} onConfirm={() => { setAsking(false); if (policy) onSave({ ...policy, alwaysAllowed: false }); }}
        title={`Turn off 'Always allow' in ${workspaceName}?`} confirmLabel="Turn off"
        description={<>It stops now on every device in {workspaceName}, and anyone connected that way is disconnected. After this, someone at the device taps Allow each time.<span className="mt-2 block">If you allow it again later, each owner has to turn it on again at their device.</span></>}
      />
    </section>
  );
}
