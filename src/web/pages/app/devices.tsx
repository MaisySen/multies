import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/web/components/ui/button";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { Input } from "@/web/components/ui/input";
import { Avatar, Card, PageHeader } from "@/web/components/ui/misc";
import { IconCamera, IconLaptop, IconPlus, IconSearch, IconShield, IconSmartphone, IconDevices, type IconComponent } from "@/web/components/ui/icon";
import { B, Frame } from "@/web/components/illustrations";
import { ApiError } from "@/web/lib/api";
import { useConfig, useMe } from "@/web/lib/queries";
import { NotFound } from "@/web/pages/not-found";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { mnetApi, removeAndRefresh } from "@/web/lib/mnet";
import type { MnetWorkspaceDevice, MnetWorkspaceDevices } from "@/web/lib/types";
import { cn } from "@/web/lib/cn";
import { canRemove, deviceStatus, filterDevices, groupDevices, platformLabel, showSearch, type DeviceStatus } from "./devices-model";
import { AddDeviceDialog, CANT_REACH, problemText } from "./devices-add";

/**
 * Mnet for Multies: the workspace's devices, grouped by person (yours first), online first. Remove asks first and then
 * reads the list again from the server. Every read is new for this mount (a private query key, nothing kept after it
 * unmounts), so a page never shows an earlier visit's or another workspace's rows.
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
  return <WorkspaceDevices key={org.id} workspaceId={org.id} workspaceName={org.name} />;
}

const DESCRIPTION = "Phones and computers your team reaches with Mnet. Nobody can view a screen without its owner's OK.";

function DevicesHeader({ onAdd }: { onAdd?: () => void }) {
  return (
    <PageHeader
      title="Devices"
      description={DESCRIPTION}
      actions={onAdd && <Button onClick={onAdd} data-testid="mnet-add-device"><IconPlus className="h-4 w-4" aria-hidden />Add a device</Button>}
    />
  );
}

function WorkspaceDevices({ workspaceId, workspaceName }: { workspaceId: string; workspaceName: string }) {
  const [readId] = useState(() => crypto.randomUUID());
  const devices = useQuery({
    queryKey: ["mnet-workspace-devices", workspaceId, readId], gcTime: 0, retry: false,
    queryFn: () => mnetApi.workspaceDevices(workspaceId), refetchOnWindowFocus: true, refetchInterval: 30_000,
  });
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
        : <DevicesView data={devices.data} workspaceName={workspaceName} query={query} onQuery={setQuery} onAdd={() => setAdding(true)} onRemove={setAsking} />}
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
      <AddDeviceDialog open={adding} onClose={() => setAdding(false)} workspaceId={workspaceId} />
    </>
  );
}

/** The confirmation names the exact device and says what happens. */
export function removeWording(d: MnetWorkspaceDevice, workspaceName: string): string {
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

const PLATFORM_ICON: Record<string, IconComponent> = { android: IconSmartphone, ios: IconSmartphone, windows: IconLaptop, macos: IconLaptop, linux: IconLaptop };

/** The list itself, from plain props (rendered in tests). */
export function DevicesView({ data, workspaceName, query, onQuery, onAdd, onRemove }: {
  data: MnetWorkspaceDevices; workspaceName: string; query: string; onQuery: (q: string) => void; onAdd: () => void; onRemove: (d: MnetWorkspaceDevice) => void;
}) {
  if (!data.devices.length) return <DevicesEmpty workspaceName={workspaceName} onAdd={onAdd} />;
  // The search only applies while its box shows, so a filter can never stay on after the list shrinks to 8 or fewer.
  const searching = showSearch(data.devices.length);
  const q = searching ? query.trim() : "";
  const groups = groupDevices(filterDevices(data.devices, q));
  const hasMine = data.devices.some((d) => d.mine);
  return (
    <div className="space-y-6" data-testid="mnet-devices">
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
      {groups.map((g) => {
        const headingId = `mnet-person-${g.userId}`;
        return (
          <section key={g.userId} aria-labelledby={headingId} data-testid="mnet-device-group">
            <h2 id={headingId} className="mb-2 flex items-center gap-2 px-1 text-[13px] font-semibold text-muted">
              {!g.mine && <Avatar label={initials(g.name)} className="h-6 w-6 text-[10px]" />}
              {g.mine ? "Your devices" : g.name}
            </h2>
            <Card>
              <ul className="divide-y divide-line">
                {g.devices.map((d) => <DeviceRow key={d.id} d={d} removable={canRemove(d, data.canRemoveAll)} onRemove={onRemove} />)}
              </ul>
            </Card>
          </section>
        );
      })}
      {!groups.length && <p role="status" className="px-1 text-sm text-muted">{`No devices match "${q}".`}</p>}
      {data.truncated && <p className="px-1 text-xs text-muted">This list is too long to show in full.</p>}
    </div>
  );
}

function DeviceRow({ d, removable, onRemove }: { d: MnetWorkspaceDevice; removable: boolean; onRemove: (d: MnetWorkspaceDevice) => void }) {
  const status = deviceStatus(d);
  const Icon = PLATFORM_ICON[d.platform] ?? IconDevices;
  const away = status.kind !== "online";
  return (
    // Wraps rather than squeezes: at 200% zoom on a phone, Remove moves under the name instead of crushing it.
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3" data-testid="mnet-device-row" data-device-id={d.id}>
      <span className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-fill", away ? "text-subtle" : "text-fg")} aria-hidden><Icon className="h-5 w-5" /></span>
      <div className="min-w-[6rem] flex-1">
        <p className={cn("text-[14px] font-medium [overflow-wrap:anywhere]", away ? "text-muted" : "text-fg")}>{d.deviceName}</p>
        {/* No separator dot: at large text the line wraps, and a dot left at the start of a line reads as noise. */}
        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px] text-muted">
          <StatusText status={status} />
          <span>{platformLabel(d.platform)}</span>
        </p>
      </div>
      {removable && (
        <Button variant="ghost" size="sm" className="ml-auto shrink-0" aria-label={`Remove ${d.deviceName}`} onClick={() => onRemove(d)}>Remove</Button>
      )}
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
      <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted">Everyone in {workspaceName} sees who is online and can ask to view a screen. The owner always decides.</p>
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

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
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
