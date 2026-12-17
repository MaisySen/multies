import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { Button } from "@/web/components/ui/button";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { Input } from "@/web/components/ui/input";
import { Avatar, Badge, Card, PageHeader } from "@/web/components/ui/misc";
import { IconCamera, IconPlus, IconSearch, IconShield, IconSmartphone, IconDevices, type IconComponent } from "@/web/components/ui/icon";
import { B, Frame } from "@/web/components/illustrations";
import { ApiError } from "@/web/lib/api";
import { useConfig, useMe } from "@/web/lib/queries";
import { NotFound } from "@/web/pages/not-found";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { mnetApi, removeAndRefresh } from "@/web/lib/mnet";
import type { MnetOwnSharing, MnetPolicy, MnetWorkspaceDevice, MnetWorkspaceDevices } from "@/web/lib/types";
import { cn } from "@/web/lib/cn";
import { initials } from "@/web/lib/format";
import { canRemove, clockText, dayText, deviceStatus, filterDevices, groupDevices, LEVEL_LABEL, platformLabel, sharedSummary, showSearch, type DeviceStatus } from "./devices-model";
import { AddDeviceDialog, CANT_REACH, problemText } from "./devices-add";
import { DEVICE_ICON, DeviceMark, ManageDeviceDialog, WorkspaceSettings } from "./devices-manage";

/**
 * Mnet for Multies: your devices with who can use them, the devices other people share with you and, for owners and
 * admins, the rest by name (to remove them) and the workspace's rules. Remove asks first and then reads the list again
 * from the server. Every read is new for this mount (a private query key, nothing kept after it unmounts), so a page
 * never shows an earlier visit's or another workspace's rows.
 */
/**
 * The /app/devices route. The page shows only while adding devices is set up (mnetEnroll: the bridge plus the service
 * secret and control address), else the plain not found page (like Tools). The gate lives here, in the lazily loaded
 * page, so it adds nothing to the first load. The older list only pages keep their own gate in the router.
 */
export function DevicesRoute() {
  const config = useConfig();
  if (config.isPending) return null;
  if (config.isError && !config.data) return <LoadFailure error={config.error} onRetry={() => config.refetch()} />;
  if (!config.data?.mnetEnroll) return <div className="fixed inset-0 z-[80] overflow-y-auto bg-bg" data-testid="mnet-not-found"><NotFound embedded /></div>;
  // The page's footer: what Mnet keeps about these devices. A plain link in a new tab, so the list stays as it was.
  return <><DevicesPage /><p className="mt-8 border-t border-line pt-4 text-xs text-muted" data-testid="mnet-privacy-link">What Mnet keeps about these devices, and for how long: <a href="/mnet/privacy" target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-fg">Mnet privacy policy</a></p></>;
}

export function DevicesPage() {
  const me = useMe();
  const org = me.data?.organization ?? null;
  if (!me.data) return <><DevicesHeader /><DevicesLoading /></>;
  if (!org) return <><DevicesHeader /><NotEligible /></>;
  return <WorkspaceDevices key={org.id} workspaceId={org.id} workspaceName={org.name} role={org.role} />;
}

const DESCRIPTION = "Nobody can use a device until its owner shares it.";

function DevicesHeader({ onAdd }: { onAdd?: () => void }) {
  return (
    <PageHeader
      title="Devices"
      description={DESCRIPTION}
      actions={onAdd && <Button onClick={onAdd} data-testid="mnet-add-device"><IconPlus className="h-4 w-4" aria-hidden />Add a device</Button>}
    />
  );
}

function WorkspaceDevices({ workspaceId, workspaceName, role }: { workspaceId: string; workspaceName: string; role?: string | null }) {
  const [readId] = useState(() => crypto.randomUUID());
  const client = useQueryClient();
  const listKey = ["mnet-workspace-devices", workspaceId, readId];
  const devices = useQuery({
    queryKey: listKey, gcTime: 0, retry: false,
    queryFn: () => mnetApi.workspaceDevices(workspaceId), refetchOnWindowFocus: true, refetchInterval: 30_000,
  });
  const policyKey = ["mnet-policy", workspaceId, readId];
  const policy = useQuery({ queryKey: policyKey, gcTime: 0, retry: false, enabled: !!devices.data, queryFn: () => mnetApi.policy(workspaceId) });
  const savePolicy = useMutation({ mutationFn: (p: MnetPolicy) => mnetApi.setPolicy(workspaceId, p), onSuccess: (p) => { client.setQueryData(policyKey, p); void devices.refetch(); } });
  /** Puts the server's answer for one device into the list at once. A read already on its way is older, so it is dropped. */
  const patch = (id: string, change: Partial<MnetWorkspaceDevice>) => {
    void client.cancelQueries({ queryKey: listKey });
    client.setQueryData<MnetWorkspaceDevices>(listKey, (old) => old && { ...old, devices: old.devices.map((d) => (d.id === id ? { ...d, ...change } : d)) });
  };
  const [managing, setManaging] = useState<string | null>(null);
  const managed = devices.data?.devices.find((d) => d.id === managing && d.mine) ?? null;
  // A notice opens the device it is about (?device=), once, and only an own device.
  const [params, setParams] = useSearchParams();
  const asked = params.get("device");
  useEffect(() => {
    if (!asked || !devices.data) return;
    if (devices.data.devices.some((d) => d.id === asked && d.mine && !d.unconfirmedSince)) setManaging(asked);
    setParams((p) => { p.delete("device"); return p; }, { replace: true });
  }, [asked, devices.data, setParams]);
  const confirm = useMutation({ mutationFn: (d: MnetWorkspaceDevice) => mnetApi.confirmDevice(d.id), onSuccess: (_r, d) => patch(d.id, { unconfirmedSince: undefined }) });
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState<MnetWorkspaceDevice | null>(null);
  const [query, setQuery] = useState("");
  const remove = useMutation({
    mutationFn: (d: MnetWorkspaceDevice) => removeAndRefresh(d.id, { remove: mnetApi.removeEnrollment, refresh: () => devices.refetch() }),
  });
  const removing = remove.isPending ? remove.variables : null;
  const notEligible = devices.error instanceof ApiError && devices.error.status === 403;
  // Adding devices can be off on the server (no Mnet service configured) while this page's switch is on.
  const off = devices.error instanceof ApiError && devices.error.status === 404;
  return (
    <>
      <DevicesHeader onAdd={notEligible || off ? undefined : () => setAdding(true)} />
      {removing ? <p role="status" className="py-6 text-sm text-muted">Removing {removing.deviceName}…</p>
        : devices.isPending ? <DevicesLoading />
        : notEligible ? <NotEligible onRetry={() => void devices.refetch()} />
        : off ? <NotAvailable onRetry={() => void devices.refetch()} />
        : devices.isError ? <CantReach message={problemText(devices.error)} onRetry={() => void devices.refetch()} busy={devices.isFetching} />
        : <DevicesView data={devices.data} workspaceName={workspaceName} role={role} query={query} onQuery={setQuery} onAdd={() => setAdding(true)} onRemove={setAsking}
            onManage={(d) => setManaging(d.id)} onConfirm={(d) => confirm.mutate(d)} confirming={confirm.isPending ? confirm.variables.id : null} />}
      {devices.data?.canRemoveAll && !removing && devices.data.devices.length > 0 && (
        <div className="mt-6">
          <WorkspaceSettings policy={policy.data} error={policy.error} workspaceName={workspaceName} onRetry={() => void policy.refetch()} onSave={(p) => savePolicy.mutate(p)} saving={savePolicy.isPending} problem={savePolicy.error} />
        </div>
      )}
      {confirm.isError && <p role="alert" className="mt-4 text-sm text-bad">{problemText(confirm.error)}</p>}
      {remove.isError && !removing && <p role="alert" className="mt-4 text-sm text-bad">{problemText(remove.error)}</p>}
      {remove.isSuccess && !removing && remove.variables && <p role="status" className="mt-4 text-sm text-muted">Removed {remove.variables.deviceName}.</p>}
      <ConfirmDialog
        open={!!asking}
        onClose={() => setAsking(null)}
        onConfirm={() => { if (asking) remove.mutate(asking); setAsking(null); }}
        title={asking ? `Remove ${asking.deviceName}?` : ""}
        description={asking ? removeWording(asking, workspaceName) : undefined}
        confirmLabel="Remove"
      />
      <ManageDeviceDialog
        device={managed} others={(devices.data?.devices ?? []).filter((d) => d.mine && d.id !== managing)} workspaceId={workspaceId} workspaceName={workspaceName}
        policy={policy.data} admin={!!devices.data?.canRemoveAll} onClose={() => setManaging(null)}
        onSharing={(id: string, sharing: MnetOwnSharing) => patch(id, { sharing })} onRenamed={(id, deviceName) => patch(id, { deviceName })}
      />
      <AddDeviceDialog open={adding} onClose={() => setAdding(false)} workspaceId={workspaceId} />
    </>
  );
}

/** The confirmation names the exact device and says what happens. */
export function removeWording(d: MnetWorkspaceDevice, workspaceName: string): string {
  if (d.unconfirmedSince) return "It leaves your account right away and can't ask to use your devices again. Then change your Multies password, in case someone else knows it.";
  return d.mine
    ? `It stops reaching ${workspaceName} right away. You can add it again at any time.`
    : `It stops reaching ${workspaceName} right away. ${d.userName} can add it again if they still need it.`;
}

function DevicesLoading() {
  return (
    <Card className="divide-y divide-line" aria-busy="true">
      <span className="sr-only" role="status">Loading devices</span>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3.5" aria-hidden>
          <span className="h-10 w-10 shrink-0 animate-pulse rounded-xl bg-fill" />
          <span className="flex-1 space-y-2"><span className="block h-3.5 w-40 max-w-full animate-pulse rounded bg-fill" /><span className="block h-3 w-24 animate-pulse rounded bg-fill" /></span>
        </div>
      ))}
    </Card>
  );
}

/** A failed read: the plan's "Can't reach Multies right now." when Multies did not answer, else the server's sentence. */
function CantReach({ message = CANT_REACH, onRetry, busy }: { message?: string; onRetry: () => void; busy?: boolean }) {
  return (
    <Card className="flex flex-col items-center px-6 py-12 text-center" role="alert" data-testid="mnet-devices-error">
      <h2 className="text-[16px] font-semibold">{message}</h2>
      <Button className="mt-4" variant="secondary" onClick={onRetry} loading={busy}>Try again</Button>
    </Card>
  );
}

function NotEligible({ onRetry }: { onRetry?: () => void }) {
  return (
    <Card className="flex flex-col items-center px-6 py-12 text-center" data-testid="mnet-devices-not-eligible">
      <span className="grid h-11 w-11 place-items-center rounded-2xl bg-fill text-muted" aria-hidden><IconShield className="h-5 w-5" /></span>
      <h2 className="mt-3 text-[16px] font-semibold">This workspace can't use Mnet.</h2>
      <p className="mt-1 max-w-sm text-sm text-muted">Demo workspaces, and accounts without a verified email, can't add devices.</p>
      {onRetry && <Button className="mt-4" variant="secondary" onClick={onRetry}>Try again</Button>}
    </Card>
  );
}

function NotAvailable({ onRetry }: { onRetry: () => void }) {
  return (
    <Card className="flex flex-col items-center px-6 py-12 text-center" data-testid="mnet-devices-off">
      <h2 className="text-[16px] font-semibold">Adding devices is not available right now.</h2>
      <Button className="mt-4" variant="secondary" onClick={onRetry}>Try again</Button>
    </Card>
  );
}

/** The list itself, from plain props (rendered in tests). */
export function DevicesView({ data, workspaceName, role, query, onQuery, onAdd, onRemove, onManage, onConfirm, confirming }: {
  data: MnetWorkspaceDevices; workspaceName: string; role?: string | null; query: string; onQuery: (q: string) => void; onAdd: () => void; onRemove: (d: MnetWorkspaceDevice) => void;
  onManage: (d: MnetWorkspaceDevice) => void; onConfirm: (d: MnetWorkspaceDevice) => void; confirming?: string | null;
}) {
  if (!data.devices.length) return <DevicesEmpty workspaceName={workspaceName} onAdd={onAdd} />;
  // The search only applies while its box shows, so a filter can never stay on after the list shrinks to 8 or fewer.
  const searching = showSearch(data.devices.length);
  const q = searching ? query.trim() : "";
  const groups = groupDevices(filterDevices(data.devices, q));
  const mine = groups.filter((g) => g.mine), team = groups.filter((g) => !g.mine);
  const hasMine = data.devices.some((d) => d.mine);
  const group = (g: (typeof groups)[number]) => {
    const headingId = `mnet-person-${g.userId}`;
    return (
      <section key={g.userId} aria-labelledby={headingId} data-testid="mnet-device-group">
        <Card className="divide-y divide-line">
          <h2 id={headingId} className="flex items-center gap-2.5 px-4 py-3 text-[14px] font-semibold">
            <Avatar label={initials(g.name)} className="h-7 w-7 text-[11px]" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{g.name}</span>
            {g.mine && <Badge>{`You${role === "owner" ? " · Owner" : role === "admin" ? " · Admin" : ""}`}</Badge>}
          </h2>
          <ul className="divide-y divide-line">
            {g.devices.map((d) => <DeviceRow key={d.id} d={d} removable={canRemove(d, data.canRemoveAll)} onRemove={onRemove} onManage={onManage} />)}
          </ul>
        </Card>
      </section>
    );
  };
  return (
    <div className="space-y-6" data-testid="mnet-devices">
      {data.devices.filter((d) => d.mine && d.unconfirmedSince).map((d) => <JoinedNotice key={d.id} d={d} onConfirm={onConfirm} onRemove={onRemove} busy={confirming === d.id} />)}
      {searching && (
        <div className="relative max-w-sm">
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input type="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search devices or people" aria-label="Search devices or people" className="pl-9" data-testid="mnet-devices-search" />
        </div>
      )}
      {!hasMine && !q && (
        <section aria-labelledby="mnet-yours">
          <h2 id="mnet-yours" className="mb-2 px-1 text-[13px] font-semibold text-muted">Your devices</h2>
          <Card className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
            <p className="text-sm text-muted">You haven't added a device yet.</p>
            <Button size="sm" variant="secondary" onClick={onAdd}>Add a device</Button>
          </Card>
        </section>
      )}
      {mine.map(group)}
      {!!team.length && data.canRemoveAll && <p className="px-1 text-sm leading-relaxed text-muted">Your team's devices. As an {role === "owner" ? "owner" : "admin"} you can remove them, but only the person they belong to decides who can use them.</p>}
      {team.map(group)}
      {!groups.length && <p role="status" className="px-1 text-sm text-muted">{`No devices match "${q}".`}</p>}
      {data.truncated && <p className="px-1 text-xs text-muted">This list is too long to show in full.</p>}
    </div>
  );
}

/** A device joined with this person's account. Until they say it was them, it is told nothing about the others. */
function JoinedNotice({ d, onConfirm, onRemove, busy }: { d: MnetWorkspaceDevice; onConfirm: (d: MnetWorkspaceDevice) => void; onRemove: (d: MnetWorkspaceDevice) => void; busy: boolean }) {
  const at = Date.parse(d.unconfirmedSince ?? "");
  return (
    <Card className="flex flex-wrap items-center gap-x-3 gap-y-3 border-warn/40 px-4 py-3.5" role="region" aria-label={`New device: ${d.deviceName}`} data-testid="mnet-joined">
      <DeviceMark icon={DEVICE_ICON[d.platform] ?? IconDevices} />
      <div className="min-w-[12rem] flex-1">
        <p className="text-[14px] font-semibold [overflow-wrap:anywhere]">{d.deviceName} joined your account</p>
        <p className="mt-0.5 text-[13px] text-muted">{dayText(at, Date.now())} at {clockText(at)}. It can ask to use your devices. It can't open them by itself.</p>
      </div>
      <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
        <Button size="sm" variant="secondary" loading={busy} onClick={() => onConfirm(d)}>It was me</Button>
        <Button size="sm" variant="danger" onClick={() => onRemove(d)}>It wasn't me</Button>
      </div>
    </Card>
  );
}

function DeviceRow({ d, removable, onRemove, onManage }: { d: MnetWorkspaceDevice; removable: boolean; onRemove: (d: MnetWorkspaceDevice) => void; onManage: (d: MnetWorkspaceDevice) => void }) {
  const status = deviceStatus(d);
  // Owners and admins see that a device exists and whose it is, not whether it is online.
  const away = d.shared && status.kind !== "online";
  const access = d.access && d.access !== "none" ? d.access : null;
  return (
    // Wraps rather than squeezes: at 200% zoom on a phone, the buttons move under the name instead of crushing it.
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3" data-testid="mnet-device-row" data-device-id={d.id}>
      <DeviceMark icon={DEVICE_ICON[d.platform] ?? IconDevices} quiet={away} />
      <div className="min-w-[8rem] flex-1">
        <p className={cn("text-[14px] font-medium [overflow-wrap:anywhere]", away ? "text-muted" : "text-fg")}>{d.deviceName}</p>
        {/* No separator dot: at large text the line wraps, and a dot left at the start of a line reads as noise. */}
        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px] text-muted">
          {d.shared && <StatusText status={status} />}
          <span>{platformLabel(d.platform)}</span>
          {d.mine ? d.sharing && <span data-testid="mnet-shared-with">{sharedSummary(d)}</span> : <span>{access ? `Shared with you: ${LEVEL_LABEL[access]}` : `Owner: ${d.userName}`}</span>}
        </p>
      </div>
      <span className="ml-auto flex shrink-0 items-center">
        {d.mine && d.sharing && <Button variant="ghost" size="sm" className="text-brand-hover hover:text-brand-hover" aria-label={`Manage ${d.deviceName}`} onClick={() => onManage(d)}>Manage</Button>}
        {removable && <Button variant="ghost" size="sm" aria-label={`Remove ${d.deviceName}`} onClick={() => onRemove(d)}>Remove</Button>}
      </span>
    </li>
  );
}

function StatusText({ status }: { status: DeviceStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" data-status={status.kind}>
      <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full",
        status.kind === "online" ? "bg-ok" : status.kind === "unknown" ? "border border-line-strong bg-transparent" : "bg-line-strong")} />
      <span className={status.kind === "online" ? "font-medium text-fg" : undefined}>{status.text}</span>
    </span>
  );
}

function DevicesEmpty({ workspaceName, onAdd }: { workspaceName: string; onAdd: () => void }) {
  const steps: [IconComponent, string][] = [
    [IconPlus, "Choose Add a device to get a code."],
    [IconCamera, "Scan the code with the phone's camera."],
    [IconSmartphone, "Tap Open in Mnet, and it shows up here."],
  ];
  return (
    <Card className="flex flex-col items-center px-6 py-12 text-center" data-testid="mnet-devices-empty">
      <DevicesArt />
      <h2 className="mt-4 text-[17px] font-semibold">Add your first device</h2>
      <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted">Reach your phones and computers from anywhere. Only you can use a device you add to {workspaceName}, until you share it with someone.</p>
      <ol className="mt-6 grid w-full max-w-md gap-2 text-left">
        {steps.map(([Icon, text], i) => (
          <li key={text} className="flex items-center gap-3 rounded-xl bg-fill/60 px-3.5 py-2.5 text-sm">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface text-brand-hover" aria-hidden><Icon className="h-4 w-4" /></span>
            <span><span className="sr-only">Step {i + 1}: </span>{text}</span>
          </li>
        ))}
      </ol>
      <Button className="mt-6" size="lg" onClick={onAdd}><IconPlus className="h-4 w-4" aria-hidden />Add a device</Button>
    </Card>
  );
}

/**
 * A laptop and a phone joined by a dotted line, for a workspace with no devices yet. It lives here, not with the other
 * pictures, so pages that load the shared illustrations (My Work) do not carry it.
 */
function DevicesArt() {
  return (
    <Frame label="A laptop and a phone joined together">
      <rect x="14" y="24" width="56" height="38" rx="6" fill={B} opacity="0.12" />
      <rect x="14" y="24" width="56" height="38" rx="6" fill="none" stroke={B} strokeWidth="3" />
      <path d="M6 70h72" fill="none" stroke={B} strokeWidth="3.5" strokeLinecap="round" />
      <rect x="84" y="20" width="26" height="48" rx="6" fill={B} />
      <rect x="93" y="25" width="8" height="2.5" rx="1.25" fill="var(--color-surface, #fff)" />
      <path d="M72 44h9" fill="none" stroke={B} strokeWidth="3" strokeLinecap="round" strokeDasharray="0.1 6" />
      <circle cx="97" cy="46" r="7" fill="var(--color-surface, #fff)" />
      <path d="M93.5 46l2.5 2.5 4.5-5" fill="none" stroke={B} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </Frame>
  );
}
