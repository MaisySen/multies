import { useEffect, useId, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, buttonClass } from "@/web/components/ui/button";
import { Input, Select } from "@/web/components/ui/input";
import { ApiError } from "@/web/lib/api";
import { declineLink, deviceNameProblem, isMnetReturn, mnetApi, mnetHref, returnToMnet } from "@/web/lib/mnet";
import type { MnetLaunchInfo } from "@/web/lib/types";
import { NotFound } from "@/web/pages/not-found";
import { cn } from "@/web/lib/cn";

type LaunchInfo = MnetLaunchInfo;

export function MnetAuthorizePage() {
  const [params] = useSearchParams();
  const qs = params.toString();
  return <MnetAuthorization key={qs} qs={qs} enrollLink={params.get("capability") === "enroll"} />;
}

const card = (children: React.ReactNode) => <section className="rounded-2xl border border-line bg-surface p-5 shadow-pop sm:p-7">{children}</section>;

/** Mnet for Multies: a launch that asks to join the device to the workspace's network (capability=enroll). */
export const isEnrollLaunch = (d: Pick<LaunchInfo, "capabilities" | "request">) => !!d.capabilities?.includes("enroll") || d.request.capability === "enroll";

/** Explicit person approval only. Does not bootstrap membership or grant remote input. */
function MnetAuthorization({ qs, enrollLink }: { qs: string; enrollLink: boolean }) {
  const navigate = useNavigate();
  const [readId] = useState(() => crypto.randomUUID());
  const info = useQuery({ queryKey: ["mnet-authorize", qs, readId], gcTime: 0, queryFn: () => mnetApi.launchInfo(qs), retry: false });
  useEffect(() => {
    if (info.error instanceof ApiError && info.error.status === 401) navigate(`/login?next=${encodeURIComponent(`/mnet/authorize?${qs}`)}`, { replace: true });
  }, [info.error, navigate, qs]);
  if (info.isPending || (info.error instanceof ApiError && info.error.status === 401)) return card(<p role="status">Checking Multies sign in...</p>);
  // Mnet switched off: signed out visitors pass the page's gate (their /api/config has no Mnet switch), so the API says.
  // An enroll link says why in a sentence (adding devices can be off while the device list is on).
  if (info.error instanceof ApiError && info.error.status === 404) return enrollLink
    ? card(<><h1 className="text-xl font-semibold">Adding devices is not available right now.</h1><p className="mt-3 text-sm text-muted">Go back to Mnet. Nothing was added.</p></>)
    : <NotFound embedded />;
  if (info.error && enrollLink) return card(<EnrollProblem error={info.error} onRetry={() => void info.refetch()} busy={info.isFetching} />);
  if (info.error) return card(<><h1 className="text-xl font-semibold">Mnet sign in is unavailable</h1><p role="alert" className="mt-3 text-sm text-muted">{info.error.message}</p><p className="mt-3 text-sm text-muted">Return to Mnet and start sign in again. Nothing was approved.</p></>);
  return isEnrollLaunch(info.data) ? <EnrollApproval info={info.data} /> : <ListApproval info={info.data} />;
}

/** The desktop device list approval, as before (list only). */
export function ListApproval({ info: d }: { info: LaunchInfo }) {
  const [workspaceId, setWorkspaceId] = useState("");
  const [keyMatches, setKeyMatches] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const allow = useMutation({
    mutationFn: async () => {
      const prepared = await mnetApi.prepare({ ...d.request, workspaceId });
      return mnetApi.decide(prepared.id, "allow");
    },
    onSuccess: (r) => { window.location.assign(mnetHref(r.redirectTo)); },
  });
  if (cancelled) return card(<><h1 className="text-xl font-semibold">Device not approved</h1><p className="mt-3 text-sm text-muted">You can close this tab. Mnet has no access from this request.</p></>);
  const platform = { linux: "Linux", windows: "Windows", macos: "macOS", android: "Android", ios: "iPhone" }[d.request.platform] ?? d.request.platform;
  return card(<>
    <h1 className="text-2xl font-semibold tracking-tight">Connect Mnet to Multies</h1>
    <p className="mt-2 break-all text-sm text-muted">Signed in as {d.email}</p>
    <div className="mt-5 rounded-xl border border-line bg-fill/40 p-3.5 text-sm">
      <p className="font-medium">Device list access · {platform}</p>
      <p className="mt-1 text-muted">See your own Mnet devices in the workspace you choose for up to 10 minutes. Screen sharing, remote control and file access require separate permission.</p>
    </div>
    <form onSubmit={(event) => { event.preventDefault(); if (workspaceId && keyMatches && !allow.isPending && !allow.isSuccess) allow.mutate(); }}>
      {d.workspaces.length ? <div className="mt-5">
        <label htmlFor="mnet-workspace" className="block text-sm font-medium">Workspace</label>
        <Select id="mnet-workspace" required className="mt-1.5 w-full" value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)}>
          <option value="">Choose a workspace</option>
          {d.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
        </Select>
      </div> : <p className="mt-5 text-sm text-muted">This account has no eligible workspace. Return to Mnet and sign in with an account that belongs to your workspace.</p>}
      {d.truncated && <p className="mt-2 text-xs text-muted">Only the first 100 eligible workspaces are shown.</p>}
      {d.workspaces.length > 0 && <div className="mt-5 text-sm">
        <p className="font-medium">Verify this device</p>
        <p className="mt-1 text-muted">Compare this key with the one displayed in Mnet on this computer.</p>
        <code className="mt-2 block break-all rounded-lg border border-line px-2 py-2.5 font-mono text-xs" data-testid="mnet-device-key">{d.request.deviceKey}</code>
        <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-3">
          <input type="checkbox" required checked={keyMatches} onChange={(event) => setKeyMatches(event.target.checked)} className="h-4 w-4 shrink-0 accent-[var(--brand)]" />
          <span>I started this request and the key matches.</span>
        </label>
      </div>}
      {allow.error && <p role="alert" className="mt-4 text-sm text-bad">{allow.error.message} Return to Mnet and start again if this request expired.</p>}
      {allow.isSuccess && <p role="status" className="mt-4 text-sm">Device approved. Returning to Mnet on this computer…</p>}
      <div className="mt-5 grid grid-cols-2 gap-3">
        <Button variant="secondary" disabled={allow.isPending || allow.isSuccess} onClick={() => {
          setCancelled(true);
          window.location.assign(mnetHref(declineLink(d.request.redirectUri, d.request.state)));
        }}>Cancel</Button>
        <Button type="submit" disabled={!workspaceId || !keyMatches || allow.isSuccess} loading={allow.isPending}>Approve device</Button>
      </div>
    </form>
    <Link to="/mnet/devices" className="mt-3 inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4">Manage device approvals</Link>
  </>);
}

/** The same plain names the server gives a device that sent none. */
const ENROLL_PLATFORM_NAME: Record<string, string> = { android: "Android phone", ios: "iPhone", windows: "Windows PC", macos: "Mac", linux: "Linux computer" };

/** The device name the field starts with: the one Mnet sent, else a plain one for the kind of device. */
export function initialDeviceName(d: Pick<LaunchInfo, "deviceName" | "request">): string {
  const sent = (d.deviceName ?? d.request.deviceName ?? "").trim();
  return sent && !deviceNameProblem(sent) ? sent : ENROLL_PLATFORM_NAME[d.request.platform] ?? "Device";
}

type Finished = { kind: "allowed" | "declined"; href: string };

/**
 * Mnet for Multies, way A: the Allow page. The same words as the phone: who you are, the device name (filled in and
 * editable), the workspace (no chooser for one; a list, last used first, for several) and what joining means. No
 * network words: the exact device check happens between Mnet and its service, not by eye.
 */
export function EnrollApproval({ info: d, initialStay = false }: { info: LaunchInfo; initialStay?: boolean }) {
  const [name, setName] = useState(() => initialDeviceName(d));
  const [picked, setPicked] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);
  const [stayed, setStayed] = useState(initialStay);
  const nameId = useId();
  // One workspace: that one. Several: the person's pick, else the server's suggestion (where this device last joined),
  // else none, and Allow waits for a pick, so one quick tap never joins the wrong company's network.
  const suggested = d.workspaces.length === 1 ? d.workspaces[0].id : d.workspaces.some((w) => w.id === d.suggestedWorkspaceId) ? (d.suggestedWorkspaceId ?? "") : "";
  const workspaceId = picked || suggested;
  const workspace = d.workspaces.find((w) => w.id === workspaceId);
  const leave = (f: Finished) => {
    setFinished(f);
    if (!returnToMnet(f.href, { assign: (u) => window.location.assign(u), later: (fn, ms) => window.setTimeout(fn, ms) }, () => setStayed(true))) setStayed(true);
  };
  const allow = useMutation({
    mutationFn: async () => {
      const prepared = await mnetApi.prepare({ ...d.request, capability: "enroll", deviceName: name.trim(), workspaceId });
      return mnetApi.decide(prepared.id, "allow");
    },
    onSuccess: (r) => leave({ kind: "allowed", href: r.redirectTo }),
  });
  const submit = () => {
    if (allow.isPending || allow.isSuccess || !workspaceId) return;
    const problem = deviceNameProblem(name);
    setNameError(problem);
    if (!problem) allow.mutate();
  };
  if (finished) return card(<EnrollFinished finished={finished} stayed={stayed} />);
  if (!d.workspaces.length) return card(<>
    <h1 className="text-2xl font-semibold tracking-tight">Allow Mnet</h1>
    <SignedInAs info={d} />
    <p role="alert" className="mt-5 text-[15px] text-fg">This account isn't in a workspace that can use Mnet.</p>
    <a href={mnetHref(declineLink(d.request.redirectUri, d.request.state))} className={buttonClass("secondary", "lg", "mt-5 w-full")}>Return to Mnet</a>
  </>);
  return card(<>
    <h1 className="text-2xl font-semibold tracking-tight">Allow Mnet</h1>
    <SignedInAs info={d} />
    <form className="mt-5 space-y-5" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="space-y-1.5">
        <label htmlFor={nameId} className="block text-[13px] font-medium text-fg/90">Device name</label>
        <Input id={nameId} value={name} maxLength={40} autoComplete="off" onChange={(e) => { setName(e.target.value); if (nameError) setNameError(deviceNameProblem(e.target.value)); }}
          aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? `${nameId}-error` : undefined} data-testid="mnet-device-name" />
        {nameError && <p id={`${nameId}-error`} role="alert" className="text-xs text-bad">{nameError}</p>}
      </div>
      {d.workspaces.length === 1 ? (
        <div>
          <p className="text-[13px] font-medium text-fg/90">Workspace</p>
          <p className="mt-1 text-[15px] font-medium [overflow-wrap:anywhere]" data-testid="mnet-workspace-name">{d.workspaces[0].name}</p>
        </div>
      ) : (
        <fieldset>
          <legend className="text-[13px] font-medium text-fg/90">Workspace</legend>
          <div className="mt-1.5 overflow-hidden rounded-xl border border-line" data-testid="mnet-workspace-list">
            {d.workspaces.map((w) => (
              <label key={w.id} className={cn("flex min-h-12 cursor-pointer items-center gap-3 border-b border-line px-3.5 py-2.5 text-[15px] last:border-b-0", w.id === workspaceId && "bg-brand-soft")}>
                <input type="radio" name="mnet-workspace" value={w.id} checked={w.id === workspaceId} onChange={() => setPicked(w.id)} className="h-4 w-4 shrink-0 accent-[var(--brand)]" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{w.name}</span>
              </label>
            ))}
          </div>
          {d.truncated && <p className="mt-2 text-xs text-muted">Only the first 100 workspaces are shown.</p>}
        </fieldset>
      )}
      <p id={`${nameId}-join`} className="rounded-xl bg-fill/60 p-3.5 text-sm leading-relaxed text-fg" data-testid="mnet-join-sentence">
        {workspace
          ? <>This device will join the {workspace.name} network in Mnet. People in {workspace.name} can see it, and nobody can view its screen without your OK.</>
          : "Choose the workspace this device joins."}
      </p>
      {allow.error && <p role="alert" className="text-sm text-bad">{enrollErrorText(allow.error)}</p>}
      <div className="grid grid-cols-2 gap-3">
        <a href={mnetHref(declineLink(d.request.redirectUri, d.request.state))}
          onClick={(e) => { e.preventDefault(); if (!allow.isPending) leave({ kind: "declined", href: declineLink(d.request.redirectUri, d.request.state) }); }}
          aria-disabled={allow.isPending || undefined}
          className={buttonClass("secondary", "lg", cn("w-full", allow.isPending && "pointer-events-none opacity-40"))}>Decline</a>
        <Button type="submit" size="lg" className="w-full" loading={allow.isPending} disabled={!workspace} aria-describedby={workspace ? undefined : `${nameId}-join`} data-testid="mnet-allow">Allow</Button>
      </div>
    </form>
  </>);
}

/** Who you are: the name when the server sends it, and always the email (the account that is approving). */
function SignedInAs({ info }: { info: LaunchInfo }) {
  const name = info.name?.trim();
  return <p className="mt-2 text-sm text-muted [overflow-wrap:anywhere]" data-testid="mnet-who">{"Signed in as "}{name ? <><span className="font-medium text-fg">{name}</span>{` (${info.email})`}</> : info.email}</p>;
}

function enrollErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status > 0 && err.status < 500 && err.code !== "network" && err.code !== "unreachable") return `${err.message} Return to Mnet and start again.`;
  return "Can't reach Multies right now. Tap Allow to try again.";
}

/** After Allow or Decline: the browser goes back to Mnet; if it stays on this page, one button takes the person there. */
export function EnrollFinished({ finished, stayed }: { finished: Finished; stayed: boolean }) {
  const allowed = finished.kind === "allowed";
  return <>
    <h1 className="text-2xl font-semibold tracking-tight">{allowed ? "Allowed" : "Nothing was added"}</h1>
    <p role="status" className="mt-2 text-[15px] text-muted">{allowed ? "Returning to Mnet…" : "You can close this tab."}</p>
    {stayed && isMnetReturn(finished.href) && (
      <a href={mnetHref(finished.href)} className={buttonClass(allowed ? "primary" : "secondary", "lg", "mt-6 w-full")} data-testid="mnet-return">Return to Mnet</a>
    )}
  </>;
}

/** A failed launch read on an enroll link: one sentence, one button (the plan's states). */
function EnrollProblem({ error, onRetry, busy }: { error: unknown; onRetry: () => void; busy: boolean }) {
  const unreachable = !(error instanceof ApiError) || error.status === 0 || error.status >= 500 || error.code === "network" || error.code === "unreachable";
  if (unreachable) return <>
    <h1 className="text-xl font-semibold" role="alert">Can't reach Multies right now.</h1>
    <Button className="mt-5 w-full" size="lg" variant="secondary" onClick={onRetry} loading={busy}>Try again</Button>
  </>;
  return <>
    <h1 className="text-xl font-semibold">Start again from Mnet</h1>
    <p role="alert" className="mt-3 text-sm text-muted">{error instanceof ApiError ? `${error.message} ` : ""}Go back to Mnet and tap Continue with Multies. Nothing was added.</p>
  </>;
}
