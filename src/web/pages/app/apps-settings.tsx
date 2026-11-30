/**
 * R80C: Settings, Connections. The workspace's outside apps (social networks first, then everything else in the
 * catalog). P1 layout: the Social posts tab moved out to Social (/app/social); its old address redirects there.
 * R82F (MB-279): the one home for outside apps. Mail accounts (was Settings, Connected accounts) and Webhooks (was
 * Workspace, Integrations) are tabs here too: /app/settings/apps/mail and /app/settings/apps/webhooks; the old
 * addresses redirect.
 * The big app list loads as its own file when the pane opens. Connecting opens the provider's sign in page and comes
 * back here (?connected_account_id=...), where we confirm it with the server. Server: /api/apps and /api/social
 * (contract in src/shared/integrations.ts). Sign in tokens never reach the browser.
 */
import { lazyPage } from "@/web/components/lazy-page";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { cn } from "@/web/lib/cn";
import { timeAgo } from "@/web/lib/format";
import { Badge, Card, EmptyState, Skeleton } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { IconClock, IconDownload, IconKey, IconLock, IconMegaphone, IconMonitor, IconPlug, IconRefresh, IconSearch, IconTrash } from "@/web/components/ui/icon";
import { APP_GROUPS, SOCIAL_FIRST, type AppAvailability, type AppGroup, type ConnectedAccountView } from "@/shared/integrations";
import { DIRECT_NAMES, type DirectAccountView, type DirectStatusResponse } from "@/shared/direct-social";
import { LoadErrorInline, LoadFailure } from "@/web/components/load-error-t1g";

// R82F (MB-279, MB-280): the two older panes load only when their tab opens, so the Apps tab stays light.
const MailAccounts = lazyPage(() => import("./connections"), "ConnectionsSettings", { quiet: true });
const Webhooks = lazyPage(() => import("./work/integrations"), "IntegrationsPage", { quiet: true });

export interface CatalogApp { slug: string; name: string; description: string; group: AppGroup; availability: AppAvailability; canPost: boolean }
interface AppsStatus { available: boolean; canManage: boolean }

export const appsKeys = { status: ["apps", "status"] as const, accounts: ["apps", "accounts"] as const, catalog: ["apps", "catalog"] as const };

/**
 * R82F (MB-280): opened straight on Connections, the two calls start as soon as this file runs (it is fetched beside
 * the settings frame), and the first query takes that answer instead of asking again. Used once; a failure asks again.
 */
const early: { status?: Promise<AppsStatus>; accounts?: Promise<{ accounts: ConnectedAccountView[] }> } = {};
if (typeof window !== "undefined" && window.location.pathname.startsWith("/app/settings/apps")) {
  early.status = api.get<AppsStatus>("/apps/status"); early.status.catch(() => {});
  early.accounts = api.get<{ accounts: ConnectedAccountView[] }>("/apps/accounts"); early.accounts.catch(() => {});
}
function takeEarly<K extends keyof typeof early>(k: K): (typeof early)[K] { const p = early[k]; early[k] = undefined; return p; }

export function useAppsStatus() {
  return useQuery({ queryKey: appsKeys.status, queryFn: () => takeEarly("status")?.catch(() => api.get<AppsStatus>("/apps/status")) ?? api.get<AppsStatus>("/apps/status"), staleTime: 60_000 });
}
export function useAppAccounts(enabled = true) {
  const get = () => api.get<{ accounts: ConnectedAccountView[] }>("/apps/accounts");
  return useQuery({ queryKey: appsKeys.accounts, queryFn: () => (takeEarly("accounts")?.catch(get) ?? get()).then((r) => r.accounts), enabled, staleTime: 15_000 });
}
/**
 * R82F (MB-280): the first screen reads a short list (social networks and the most used apps, about 5 KB); the whole
 * catalog (about 90 KB) loads once you search, pick a category, ask for more, or after the page has settled.
 */
// Started once, when this file loads, so the short list arrives with the page rather than after the status call.
let topLoad: Promise<{ total: number; apps: CatalogApp[] }> | null = null;
const loadTop = () => (topLoad ??= import("@/shared/connections-catalog-top.json").then((m) => m.default as { total: number; apps: CatalogApp[] }).catch((e) => { topLoad = null; throw e; }));
if (typeof window !== "undefined") void loadTop().catch(() => {});

export function useCatalog(wantAll: boolean) {
  const top = useQuery({
    queryKey: [...appsKeys.catalog, "top"],
    queryFn: loadTop,
    staleTime: Infinity,
  });
  const [idle, setIdle] = useState(false);
  useEffect(() => { const t = setTimeout(() => setIdle(true), 4000); return () => clearTimeout(t); }, []);
  const full = useQuery({
    queryKey: appsKeys.catalog,
    queryFn: async () => ((await import("@/shared/connections-catalog.json")).default as { apps: CatalogApp[] }).apps,
    staleTime: Infinity,
    enabled: wantAll || idle || top.isError,
  });
  const data = full.data ?? top.data?.apps;
  return {
    data,
    total: full.data?.length ?? top.data?.total ?? 0,
    complete: !!full.data,
    loadingMore: !full.data && full.isFetching,
    isPending: !data && (top.isPending || full.isPending),
    error: data ? null : full.error ?? (top.isError && !full.isFetching ? top.error : null),
    refetch: () => { void top.refetch(); void full.refetch(); },
  };
}

/** App logo through our own origin, with the first letter as a stand in while it loads or when there is none. */
export function AppLogo({ slug, name, size = "md" }: { slug: string; name: string; size?: "sm" | "md" | "lg" }) {
  const [failed, setFailed] = useState(false);
  // R82F (MB-280): a logo is fetched only when its card is about to show (the browser's own lazy loading starts
  // thousands of pixels early on a slow connection, which fetched every logo on the page at once).
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  const dims = size === "sm" ? "h-7 w-7 rounded-md text-[12px]" : size === "lg" ? "h-12 w-12 rounded-xl text-lg" : "h-10 w-10 rounded-lg text-[15px]";
  return (
    <span ref={box} className={cn("relative grid shrink-0 place-items-center overflow-hidden border border-line bg-surface font-semibold text-muted", dims)} aria-hidden>
      {name.slice(0, 1).toUpperCase()}
      {!failed && near && <img src={`/api/apps/logo/${slug}`} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="absolute inset-0 h-full w-full bg-surface object-contain p-1.5" />}
    </span>
  );
}

/** SA1: the account's own picture with its network's logo in the corner; the network logo alone when there is none. */
export function AccountAvatar({ account, size = "md" }: { account: Pick<ConnectedAccountView, "app" | "appName" | "avatarUrl" | "name">; size?: "sm" | "md" }) {
  const [failed, setFailed] = useState(false);
  if (!account.avatarUrl || failed) return <AppLogo slug={account.app} name={account.appName} size={size} />;
  const dims = size === "sm" ? "h-7 w-7" : "h-10 w-10";
  return (
    <span className={cn("relative shrink-0", dims)} aria-hidden data-testid="account-avatar">
      <img src={account.avatarUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} className={cn("rounded-full border border-line bg-fill object-cover", dims)} />
      <span className={cn("absolute -bottom-1 -right-1 overflow-hidden rounded-md bg-surface ring-2 ring-surface", size === "sm" ? "h-3.5 w-3.5" : "h-[18px] w-[18px]")}>
        <img src={`/api/apps/logo/${account.app}`} alt="" loading="lazy" decoding="async" className="h-full w-full object-contain" />
      </span>
    </span>
  );
}

const STATUS_COPY: Record<ConnectedAccountView["status"], { label: string; tone: "ok" | "warn" | "bad" | "neutral" }> = {
  active: { label: "Connected", tone: "ok" },
  pending: { label: "Sign in not finished", tone: "warn" }, // R82F (MB-284): an abandoned sign in must not read as connected
  expired: { label: "Sign in expired", tone: "warn" },
  failed: { label: "Needs attention", tone: "bad" },
  disabled: { label: "Turned off", tone: "neutral" },
};

export type ConnectionsTab = "apps" | "mail" | "webhooks";
/** `short` is the phone label, so all tabs fit at 390 px without a cut off last tab. P1 layout: Social posts left for Social. */
export const CONNECTION_TABS: { id: ConnectionsTab; label: string; short: string; to: string }[] = [
  { id: "apps", label: "Apps", short: "Apps", to: "/app/settings/apps" },
  { id: "mail", label: "Mail accounts", short: "Mail", to: "/app/settings/apps/mail" },
  { id: "webhooks", label: "Webhooks", short: "Webhooks", to: "/app/settings/apps/webhooks" },
];
export function connectionsTabFor(pathname: string): ConnectionsTab {
  const last = pathname.replace(/\/+$/, "").split("/").pop();
  return last === "mail" || last === "webhooks" ? last : "apps";
}

function Tabs({ current }: { current: ConnectionsTab }) {
  const tab = "relative inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-md px-3 text-sm font-medium text-muted transition-colors duration-150 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 max-sm:min-h-11 max-sm:px-2.5";
  return (
    <nav aria-label="Connections" className="-mx-1 max-w-full overflow-x-auto px-1 [scrollbar-width:none]">
      <div className="inline-flex gap-1 rounded-lg bg-fill p-1" data-testid="apps-tabs">
        {CONNECTION_TABS.map((t) => (
          <NavLink key={t.id} to={t.to} end aria-current={current === t.id ? "page" : undefined} className={() => cn(tab, current === t.id && "bg-surface text-fg shadow-card")}><span className="sm:hidden">{t.short}</span><span className="max-sm:hidden">{t.label}</span></NavLink>
        ))}
      </div>
    </nav>
  );
}

function TabFallback() { return <div className="space-y-3" aria-busy="true"><Skeleton className="h-11 rounded-lg" /><Skeleton className="h-40 rounded-xl" /></div>; }

/**
 * Download for the Mousy macOS companion build. The archive ships in this repo at
 * public/downloads/Mousy.app.zip and is served as a plain static asset (like /samples/*),
 * so this path works on staging and production with no extra infrastructure. Replace the
 * zip in a new commit to ship a newer build. Setup lives in the Multies /mousy route.
 */
export const MOUSY_DOWNLOAD_URL = "/downloads/Mousy.app.zip";

export function AppsSettings() {
  const loc = useLocation();
  const current = connectionsTabFor(loc.pathname);
  return (
    <div className="space-y-5" data-testid="connections-hub" data-tab={current}>
      <Tabs current={current} />
      {current === "mail" ? <Suspense fallback={<TabFallback />}><MailAccounts /></Suspense>
        : current === "webhooks" ? <Suspense fallback={<TabFallback />}><Webhooks embedded /></Suspense>
        : <OutsideApps />}
    </div>
  );
}

function OutsideApps() {
  const status = useAppsStatus();
  useAppAccounts(); // R82F (MB-280): asked at the same time as the status, not after it
  if (status.isPending) return <div className="space-y-4" data-testid="apps-settings"><Skeleton className="h-11 rounded-lg" /><GridSkeleton /></div>;
  if (status.error || !status.data) {
    return (
      <Card className="p-6" data-testid="apps-settings">
        <LoadFailure error={status.error} onRetry={() => status.refetch()} />
      </Card>
    );
  }
  if (!status.data.available) {
    return (
      <Card data-testid="apps-settings">
        <EmptyState icon={<IconPlug />} title="Connections are almost ready" body="Social networks and other apps will connect here. We are finishing setup for this workspace." />
      </Card>
    );
  }
  return (
    <div className="space-y-5" data-testid="apps-settings">
      {!status.data.canManage && <p className="inline-flex items-center gap-1.5 text-[13px] text-subtle"><IconLock className="h-3.5 w-3.5" aria-hidden />Only owners and admins can connect apps or post.</p>}
      <SocialPointer />
      <AppsGallery canManage={status.data.canManage} />
    </div>
  );
}

/** P1 layout: one line that says where posting went, so nobody looks for it here. */
function SocialPointer() {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-fill px-3 py-2.5 text-[13px] text-muted" data-testid="social-pointer">
      <IconMegaphone className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">Writing, planning and checking social posts now lives in Social.</span>
      <NavLink to="/app/social" className="inline-flex min-h-8 items-center font-medium text-fg underline underline-offset-2 hover:text-muted">Open Social</NavLink>
    </p>
  );
}

function GridSkeleton() {
  return (
    <div role="status" className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3" aria-busy="true" aria-label="Loading apps">
      {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[104px] rounded-xl" />)}
    </div>
  );
}

/** Coming back from the provider's sign in page: confirm the account, say so, and tidy the address bar. */
export function useConnectReturn(onConnected?: (a: ConnectedAccountView) => void): { confirming: boolean } {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const handled = useRef<string | null>(null);
  const id = params.get("connected_account_id");
  const st = params.get("status");
  const confirming = !!(id || st);
  useEffect(() => {
    const key = `${id ?? ""}:${st ?? ""}`;
    if (!confirming || handled.current === key) return;
    handled.current = key;
    const clean = () => setParams((p) => { p.delete("connected_account_id"); p.delete("status"); p.delete("app"); return p; }, { replace: true });
    if (st && st !== "success") { toast.error("The connection was not finished. Try again when you are ready."); clean(); return; }
    if (!id) { clean(); return; }
    api.post<{ account: ConnectedAccountView }>(`/apps/accounts/${encodeURIComponent(id)}/confirm`)
      .then((r) => {
        // SA1: the same account signed in again is one row with a fresh sign in, and the toast says so.
        if (r.account.status === "active" && r.account.warning) toast.message(r.account.warning);
        else if (r.account.status === "active" && r.account.refreshed) toast.success(`${r.account.appName}${r.account.name ? `, ${r.account.name},` : ""} was already connected. Its sign in is refreshed.`);
        else if (r.account.status === "active") toast.success(`${r.account.appName} connected${r.account.name ? ` as ${r.account.name}` : ""}`);
        if (r.account.status === "active") onConnected?.(r.account); // SOC1: the Page picker opens for a new Facebook login
        else toast.message(`${r.account.appName} is still finishing sign in. It shows here when it is ready.`);
      })
      .catch((e) => toast.error(errorMessage(e, "Couldn't confirm the connection. Refresh to check.")))
      .finally(() => { void qc.invalidateQueries({ queryKey: appsKeys.accounts }); clean(); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirming, id, st, qc, setParams]);
  return { confirming };
}

export function useConnect() {
  return useMutation({
    mutationFn: (app: string) => api.post<{ redirectUrl: string }>("/apps/connect", { app }),
    onSuccess: (r) => { window.location.assign(r.redirectUrl); },
    onError: (e) => toast.error(errorMessage(e, "Couldn't start the connection. Try again.")),
  });
}

const PAGE = 24; // R82F (MB-280): a lighter first screen; "Show more apps" adds more

function AppsGallery({ canManage }: { canManage: boolean }) {
  const { confirming } = useConnectReturn();
  const qc = useQueryClient();
  const accounts = useAppAccounts(!confirming);
  const connect = useConnect();
  // R82F (MB-284): the search and the category live in the address, so Back from a sign in page (or a link to
  // ?group=social) lands on the same list.
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(() => params.get("q") ?? "");
  const [group, setGroup] = useState<AppGroup | "all">(() => { const g = params.get("group"); return APP_GROUPS.some((x) => x.id === g) ? (g as AppGroup) : "all"; });
  useEffect(() => {
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (q.trim()) next.set("q", q); else next.delete("q");
      if (group !== "all") next.set("group", group); else next.delete("group");
      return next.toString() === p.toString() ? p : next;
    }, { replace: true });
  }, [q, group, setParams]);
  const [limit, setLimit] = useState(PAGE);
  const [removing, setRemoving] = useState<ConnectedAccountView | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const catalog = useCatalog(!!q.trim() || group !== "all" || limit > PAGE);
  const navigate = useNavigate();

  // "/" jumps to search, the way it does in lists across the app.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !(t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName)))) { e.preventDefault(); search.current?.focus(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const reconnect = useMutation({
    mutationFn: (id: string) => api.post<{ redirectUrl: string }>(`/apps/accounts/${encodeURIComponent(id)}/reconnect`),
    onSuccess: (r) => { window.location.assign(r.redirectUrl); },
    onError: (e) => toast.error(errorMessage(e, "Couldn't reconnect. Try again.")),
  });
  const disconnect = useMutation({
    mutationFn: (a: ConnectedAccountView) => api.del<{ ok: true }>(`/apps/accounts/${encodeURIComponent(a.id)}`),
    onSuccess: (_r, a) => { toast.success(`${a.appName} disconnected`); setRemoving(null); void qc.invalidateQueries({ queryKey: appsKeys.accounts }); },
    onError: (e) => toast.error(errorMessage(e, "Couldn't disconnect. Try again.")),
  });

  const byApp = useMemo(() => {
    const m = new Map<string, ConnectedAccountView[]>();
    for (const a of accounts.data ?? []) m.set(a.app, [...(m.get(a.app) ?? []), a]);
    return m;
  }, [accounts.data]);

  // R83: TikTok and Threads connect through our own sign in (apps-direct), not the shared platform.
  const direct = useQuery({ queryKey: ["direct", "status"] as const, queryFn: () => api.get<DirectStatusResponse>("/direct/status"), staleTime: 15_000 });
  const own = useMemo(() => new Map<string, DirectAccountView>((direct.data?.accounts ?? []).map((a) => [a.provider, a])), [direct.data]);
  const ownConnected = useMemo(() => (direct.data?.accounts ?? []).filter((a) => a.connected), [direct.data]);
  const apps = useMemo(() => (catalog.data ?? []).map((a): CatalogApp => {
    const o = own.get(a.slug);
    return o && !o.available && !o.connected ? { ...a, availability: "soon" } : a;
  }), [catalog.data, own]);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = useMemo(() => {
    const order = new Map<string, number>(SOCIAL_FIRST.map((s, i) => [s, i]));
    return apps
      .filter((a) => group === "all" || a.group === group)
      .filter((a) => !words.length || words.every((w) => `${a.name} ${a.slug} ${a.description}`.toLowerCase().includes(w)))
      .sort((x, y) => (order.get(x.slug) ?? 999) - (order.get(y.slug) ?? 999) || (x.availability === "ready" ? 0 : 1) - (y.availability === "ready" ? 0 : 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps, group, q]);
  const counts = useMemo(() => { const c = new Map<string, number>(); for (const a of apps) c.set(a.group, (c.get(a.group) ?? 0) + 1); return c; }, [apps]);
  useEffect(() => { setLimit(PAGE); }, [q, group]);
  // Until the whole catalog is here, the first screen still says how many apps there are in all.
  const shownCount = !catalog.complete && !q.trim() && group === "all" ? catalog.total : matches.length;
  const more = matches.length > limit || (!catalog.complete && !q.trim() && group === "all" && catalog.total > limit);

  const connected = accounts.data ?? [];
  return (
    <div className="space-y-6">
      <section aria-labelledby="apps-connected">
        <h2 id="apps-connected" className="mb-2 px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">Connected</h2>
        <Card className="divide-y divide-line" data-testid="apps-connected-list">
          {accounts.isPending ? (
            <div className="space-y-3 p-4"><Skeleton className="h-10 rounded-lg" /><Skeleton className="h-10 rounded-lg" /></div>
          ) : accounts.error ? (
            <div className="flex flex-wrap items-center gap-3 p-4">
              <LoadFailure error={accounts.error} onRetry={() => accounts.refetch()} />
            </div>
          ) : connected.length === 0 && ownConnected.length === 0 ? (
            <div className="flex items-center gap-3 p-4 text-sm text-muted" data-testid="apps-none">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-fill text-muted" aria-hidden><IconPlug className="h-4 w-4" /></span>
              <p>Nothing connected yet. Pick an app below to connect your first account.</p>
            </div>
          ) : connected.map((a) => {
            const s = STATUS_COPY[a.status];
            const same = byApp.get(a.app) ?? [];
            const n = same.length > 1 ? same.indexOf(a) + 1 : 0;
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid={`account-${a.app}`}>
                <AppLogo slug={a.app} name={a.appName} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-medium">{a.appName}{a.label ? <span className="text-muted">, {a.label}</span> : n ? <span className="text-muted">, account {n}</span> : null}</p>
                  <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted"><Badge tone={s.tone} dot>{s.label}</Badge><span>{a.status === "pending" ? "Started" : "Connected"} {timeAgo(a.createdAt)}</span></p>
                  {a.removalStuck && <p className="mt-1 text-[13px] text-warn" data-testid="account-removal-stuck">An older sign in to this account that we couldn't remove for you. Disconnect it here.</p>}
                </div>
                {canManage && (
                  <div className="flex gap-2 max-sm:w-full">
                    <Button variant={a.status === "active" ? "ghost" : "outline"} size="sm" className="max-sm:flex-1" loading={reconnect.isPending && reconnect.variables === a.id} onClick={() => reconnect.mutate(a.id)} aria-label={a.status === "pending" ? `Finish sign in to ${a.appName}` : `Reconnect ${a.appName}`}>
                      <IconRefresh className="h-4 w-4" aria-hidden />{a.status === "pending" ? "Finish sign in" : "Reconnect"}
                    </Button>
                    <Button variant="ghost" size="sm" className="text-bad hover:text-bad max-sm:flex-1" onClick={() => setRemoving(a)} aria-label={`Disconnect ${a.appName}`}>
                      <IconTrash className="h-4 w-4" aria-hidden />Disconnect
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
          {!accounts.isPending && !accounts.error && ownConnected.map((a) => (
            <div key={a.provider} className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid={`account-${a.provider}`}>
              <AppLogo slug={a.provider} name={DIRECT_NAMES[a.provider]} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-medium">{DIRECT_NAMES[a.provider]}{a.username ? <span className="text-muted">, @{a.username}</span> : null}</p>
                <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
                  {a.status === "expired" ? <Badge tone="warn" dot>Sign in expired</Badge> : <Badge tone="ok" dot>Connected</Badge>}
                  {a.connectedAt && <span>Connected {timeAgo(a.connectedAt)}</span>}
                </p>
              </div>
              <Button variant="outline" size="sm" className="max-sm:w-full" onClick={() => navigate("/app/social/accounts")} aria-label={`Manage ${DIRECT_NAMES[a.provider]}`}>
                <IconMegaphone className="h-4 w-4" aria-hidden />Manage and post
              </Button>
            </div>
          ))}
        </Card>
        {connected.some((a) => a.status === "active" && a.app in { facebook: 1, instagram: 1, linkedin: 1, pinterest: 1, reddit: 1 }) && (
          <Button variant="outline" size="sm" className="mt-3" onClick={() => navigate("/app/social/new")}>
            <IconMegaphone className="h-4 w-4" aria-hidden />Write a social post
          </Button>
        )}
      </section>

      <section aria-labelledby="apps-companions">
        <h2 id="apps-companions" className="mb-2 px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">Multies for your devices</h2>
        <Card className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid="companion-mousy">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-fill text-muted" aria-hidden><IconMonitor className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-medium">Mousy · Hands-free pointing</p>
            <p className="text-[13px] text-muted">A Multies feature for your Mac. Point with your head and pause to click. macOS 15+ and head-tracking headphones required. <Link to="/mousy" className="text-brand underline">Setup and requirements</Link></p>
          </div>
          <Button variant="outline" size="sm" className="max-sm:w-full" disabled={!MOUSY_DOWNLOAD_URL} onClick={() => { if (MOUSY_DOWNLOAD_URL) window.open(MOUSY_DOWNLOAD_URL, "_blank", "noopener"); }} aria-label="Download Mousy for macOS, ZIP archive">
            <IconDownload className="h-4 w-4" aria-hidden />{MOUSY_DOWNLOAD_URL ? "Download" : "Coming soon"}
          </Button>
        </Card>
      </section>

      <section aria-labelledby="apps-all" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 id="apps-all" className="px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">Add an app</h2>
          {catalog.data && <p className="px-1 text-[12.5px] text-subtle" aria-live="polite">{catalog.loadingMore && (q.trim() || group !== "all") ? "Looking through every app" : `${shownCount} ${shownCount === 1 ? "app" : "apps"}`}</p>}
        </div>
        <label className="relative block">
          <span className="sr-only">Search apps</span>
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search apps, for example Instagram or Slack" className="pl-9" data-testid="apps-search" type="search" />
        </label>
        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none]" role="group" aria-label="Categories" data-testid="apps-groups">
          {[{ id: "all" as const, label: "All" }, ...APP_GROUPS].map((g) => {
            const n = g.id === "all" ? catalog.total : counts.get(g.id) ?? 0;
            if (g.id !== "all" && catalog.complete && !n) return null;
            const on = group === g.id;
            return (
              <button key={g.id} type="button" aria-pressed={on} onClick={() => setGroup(g.id)}
                className={cn("inline-flex h-8 shrink-0 items-center rounded-full border px-3 text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 max-sm:min-h-11",
                  on ? "border-brand bg-brand-soft text-brand-hover" : "border-line text-muted hover:bg-hover hover:text-fg")}>
                {g.label}
              </button>
            );
          })}
        </div>

        {catalog.isPending || (!matches.length && !catalog.complete && !catalog.error) ? <GridSkeleton /> : catalog.error ? (
          <Card className="p-6">
            <LoadErrorInline onRetry={() => catalog.refetch()} />
          </Card>
        ) : matches.length === 0 ? (
          <Card><EmptyState icon={<IconSearch />} title="No apps match" body={`Nothing matches "${q.trim()}". Try a shorter word or another category.`} action={<Button variant="outline" size="sm" onClick={() => { setQ(""); setGroup("all"); }}>Clear search</Button>} /></Card>
        ) : (
          <>
            <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3" data-testid="apps-grid">
              {matches.slice(0, limit).map((a) => (
                <AppCard key={a.slug} app={a} single={own.has(a.slug)}
                  count={own.has(a.slug) ? (own.get(a.slug)?.connected ? 1 : 0) : byApp.get(a.slug)?.filter((x) => x.status === "active").length ?? 0}
                  canManage={own.has(a.slug) ? !!direct.data?.canManage : canManage} busy={connect.isPending && connect.variables === a.slug}
                  onConnect={() => (own.has(a.slug) ? window.location.assign(`/api/connections/oauth/${a.slug}/start`) : connect.mutate(a.slug))} />
              ))}
            </ul>
            {more && (
              <div className="flex justify-center"><Button variant="outline" onClick={() => setLimit((l) => l + PAGE * 2)}>Show more apps</Button></div>
            )}
          </>
        )}
      </section>

      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} onConfirm={() => removing && disconnect.mutate(removing)} busy={disconnect.isPending}
        title={removing ? `Disconnect ${removing.appName}?` : "Disconnect"}
        description="Multies stops using this account right away. Scheduled posts to it will not go out. You can connect it again any time."
        confirmLabel="Disconnect" />
    </div>
  );
}

/** `single`: one account per workspace (our own TikTok and Threads sign in), so a connected card offers no second one. */
function AppCard({ app, count, canManage, busy, onConnect, single = false }: { app: CatalogApp; count: number; canManage: boolean; busy: boolean; onConnect: () => void; single?: boolean }) {
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card transition-colors duration-150 hover:border-line-strong" data-testid={`app-${app.slug}`}>
      <div className="flex min-w-0 items-start gap-3">
        <AppLogo slug={app.slug} name={app.name} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] font-medium leading-5">
            <span className="truncate">{app.name}</span>
            {count > 0 && <Badge tone="ok" dot>{count === 1 ? "Connected" : `Connected · ${count}`}</Badge>}
          </p>
          <p className="mt-1 line-clamp-2 text-[13px] leading-[18px] text-muted">{app.description}</p>
        </div>
      </div>
      <div className="mt-auto flex items-center justify-between gap-2">
        <span className="min-w-0 truncate whitespace-nowrap text-[12px] text-subtle">
          {app.availability === "key" ? <span className="inline-flex items-center gap-1"><IconKey className="h-3.5 w-3.5" aria-hidden />Uses your own key</span>
            : app.availability === "soon" ? <span className="inline-flex items-center gap-1"><IconClock className="h-3.5 w-3.5" aria-hidden />Coming soon</span>
            : app.canPost ? <span className="inline-flex items-center gap-1"><IconMegaphone className="h-3.5 w-3.5" aria-hidden />Post from Multies</span> : null}
        </span>
        {app.availability !== "soon" && canManage && !(single && count > 0) && (
          <Button size="sm" variant={count ? "outline" : "primary"} loading={busy} onClick={onConnect} className="shrink-0" aria-label={count ? `Add another ${app.name} account` : `Connect ${app.name}`}>
            <IconPlug className="h-4 w-4" aria-hidden />{count ? "Add another account" : "Connect"}
          </Button>
        )}
      </div>
    </li>
  );
}

