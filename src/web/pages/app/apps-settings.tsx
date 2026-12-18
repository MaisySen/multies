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
import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { ApiError, api, errorMessage } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { cn } from "@/web/lib/cn";
import { timeAgo } from "@/web/lib/format";
import { Badge, Card, EmptyState, Skeleton } from "@/web/components/ui/misc";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Textarea } from "@/web/components/ui/input";
import { ConfirmButton, ConfirmDialog } from "@/web/components/ui/confirm";
import { IconDownload, IconKey, IconLock, IconMegaphone, IconMonitor, IconPlug, IconRefresh, IconSearch, IconSmartphone, IconTrash, IconWrench } from "@/web/components/ui/icon";
import { APP_GROUPS, NATIVE_APP_ROUTES, SOCIAL_FIRST, capabilitiesForApp, type AppAvailability, type AppCapability, type AppGroup, type ConnectedAccountView } from "@/shared/integrations";
import { DIRECT_NAMES, type DirectAccountView, type DirectStatusResponse } from "@/shared/direct-social";
import { GET_THE_APP } from "@/shared/get-the-app";
import { LoadErrorInline, LoadFailure } from "@/web/components/load-error-t1g";
import { useConfig } from "@/web/lib/queries";
import { ProviderTile, useChannelsStatus } from "./channels-ui";
import { BrandTile } from "@/web/components/ui/brand-icons";

// R82F (MB-279, MB-280): the two older panes load only when their tab opens, so the Apps tab stays light.
const MailAccounts = lazyPage(() => import("./connections"), "ConnectionsSettings", { quiet: true });
const Webhooks = lazyPage(() => import("./work/integrations"), "IntegrationsPage", { quiet: true });
const WorkSyncLazy = lazyPage(() => import("./work-sync-panel"), "WorkSyncPanel", { quiet: true });

export interface CatalogApp { slug: string; name: string; description: string; group: AppGroup; availability: AppAvailability; canPost: boolean; capabilities?: AppCapability[] }
interface AppsStatus { available: boolean; canManage: boolean }
interface RequirementField { name: string; displayName: string; type: string; required: boolean; description?: string; defaultValue?: string }
interface ConnectRequirements { app: string; appName: string; mode: "oauth_redirect" | "direct_fields" | "direct_social" | "native" | "needs_setup"; scheme: string | null; fields: RequirementField[]; nativeRoute?: string }
interface AccountTool { slug: string; name: string; description: string; tags?: string[]; parameters: Record<string, unknown>; required: string[] }
interface TestResultView { ok: boolean; code: string | null; message: string }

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

const SVG_BRANDS = new Set([
  "whatsapp", "instagram", "facebook", "messenger", "linkedin", "twitter", "x",
  "youtube", "tiktok", "threads", "reddit", "pinterest", "gmail", "outlook",
]);

/** App logo: official crisp vector SVG for social/messaging/mail brands, otherwise first-party proxy image. */
export function AppLogo({ slug, name, size = "md" }: { slug: string; name: string; size?: "sm" | "md" | "lg" }) {
  const [failed, setFailed] = useState(false);
  const norm = slug.trim().toLowerCase();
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
  if (SVG_BRANDS.has(norm)) {
    const sz = size === "sm" ? "sm" : size === "lg" ? "lg" : "md";
    return <BrandTile brand={norm} size={sz} />;
  }
  const dims = size === "sm" ? "h-7 w-7 rounded-md text-[12px]" : size === "lg" ? "h-12 w-12 rounded-xl text-lg" : "h-10 w-10 rounded-lg text-[15px]";
  const px = size === "sm" ? 28 : size === "lg" ? 48 : 40;
  return (
    <span ref={box} className={cn("relative grid shrink-0 place-items-center overflow-hidden border border-line bg-surface font-semibold text-muted", dims)} aria-hidden>
      {name.slice(0, 1).toUpperCase()}
      {!failed && near && <img src={`/api/apps/logo/${slug}`} alt="" width={px} height={px} loading="lazy" decoding="async" onError={() => setFailed(true)} className="absolute inset-0 h-full w-full bg-surface object-contain p-1.5" />}
    </span>
  );
}

/** SA1: the account's own picture with its network's logo in the corner; the network logo alone when there is none. */
export function AccountAvatar({ account, size = "md" }: { account: Pick<ConnectedAccountView, "app" | "appName" | "avatarUrl" | "name">; size?: "sm" | "md" }) {
  const [failed, setFailed] = useState(false);
  if (!account.avatarUrl || failed) return <AppLogo slug={account.app} name={account.appName} size={size} />;
  const dims = size === "sm" ? "h-7 w-7" : "h-10 w-10";
  const px = size === "sm" ? 28 : 40;
  const badgePx = size === "sm" ? 14 : 18;
  return (
    <span className={cn("relative shrink-0", dims)} aria-hidden data-testid="account-avatar">
      <img src={account.avatarUrl} alt="" width={px} height={px} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} className={cn("rounded-full border border-line bg-fill object-cover", dims)} />
      <span className={cn("absolute -bottom-1 -right-1 overflow-hidden rounded-md bg-surface ring-2 ring-surface", size === "sm" ? "h-3.5 w-3.5" : "h-[18px] w-[18px]")}>
        <img src={`/api/apps/logo/${account.app}`} alt="" width={badgePx} height={badgePx} loading="lazy" decoding="async" className="h-full w-full object-contain" />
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
  const replaces = params.get("replaces");
  const confirming = !!(id || st);
  useEffect(() => {
    const key = `${id ?? ""}:${st ?? ""}`;
    if (!confirming || handled.current === key) return;
    handled.current = key;
    const clean = () => setParams((p) => { p.delete("connected_account_id"); p.delete("status"); p.delete("app"); p.delete("replaces"); return p; }, { replace: true });
    if (st && st !== "success") { toast.error("The connection was not finished. Try again when you are ready."); clean(); return; }
    if (!id) { clean(); return; }
    api.post<{ account: ConnectedAccountView }>(`/apps/accounts/${encodeURIComponent(id)}/confirm`, replaces ? { replacesAccountId: replaces } : undefined)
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
  const [showWorkSync, setShowWorkSync] = useState(() => typeof window !== "undefined" && window.location.hash === "#work-sync");
  const [removing, setRemoving] = useState<ConnectedAccountView | null>(null);
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, TestResultView>>({});
  const [toolsAccount, setToolsAccount] = useState<ConnectedAccountView | null>(null);
  const [fieldsReq, setFieldsReq] = useState<ConnectRequirements | null>(null);
  const [inspectingApp, setInspectingApp] = useState<string | null>(null);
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
  const config = useConfig();
  const channelsInfo = useChannelsStatus();
  const xeroInfo = useQuery({ queryKey: ["integrations"], queryFn: async () => (await api.get<{ xero: { configured: boolean; connected: boolean; tenantName?: string | null } }>("/integrations")).xero, staleTime: 60_000, retry: false });
  const workSyncInfo = useQuery({ queryKey: ["work-sync"], queryFn: () => api.get<{ connections: { id: string; provider: string; name: string; status: string }[] }>("/work-sync"), staleTime: 60_000, retry: false });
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
      .filter((a) => a.availability !== "soon")
      .filter((a) => group === "all" || a.group === group)
      .filter((a) => !words.length || words.every((w) => `${a.name} ${a.slug} ${a.description}`.toLowerCase().includes(w)))
      .sort((x, y) => (order.get(x.slug) ?? 999) - (order.get(y.slug) ?? 999) || (x.availability === "ready" ? 0 : 1) - (y.availability === "ready" ? 0 : 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps, group, q]);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const a of apps) if (a.availability !== "soon") c.set(a.group, (c.get(a.group) ?? 0) + 1);
    return c;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apps, q]);
  useEffect(() => { setLimit(PAGE); }, [q, group]);
  // Until the whole catalog is here, the first screen still says how many apps there are in all.
  const shownCount = matches.length;
  const more = matches.length > limit || (!catalog.complete && !q.trim() && group === "all" && catalog.total > limit);

  const testAccount = async (a: ConnectedAccountView) => {
    setTesting(prev => ({ ...prev, [a.id]: true }));
    try {
      const r = await api.post<TestResultView>(`/apps/accounts/${encodeURIComponent(a.id)}/test`, {});
      setTestResults((prev) => ({ ...prev, [a.id]: r }));
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    } catch (e) {
      const message = errorMessage(e, "Could not test this connection.");
      setTestResults(prev => ({ ...prev, [a.id]: { ok: false, code: "unverified", message } }));
      toast.error(message);
    } finally {
      setTesting(prev => ({ ...prev, [a.id]: false }));
    }
  };

  const startAppConnect = async (a: CatalogApp) => {
    if (own.has(a.slug)) {
      window.location.assign(`/api/connections/oauth/${a.slug}/start`);
      return;
    }
    setInspectingApp(a.slug);
    try {
      const req = await api.get<ConnectRequirements>(`/apps/requirements/${encodeURIComponent(a.slug)}`);
      if (req.mode === "direct_fields") {
        setFieldsReq(req);
      } else if (req.mode === "direct_social") {
        navigate(req.nativeRoute || "/app/social/accounts");
      } else if (req.mode === "native") {
        navigate(req.nativeRoute || "/app/settings/general#xero");
      } else if (req.mode === "needs_setup") {
        toast.info(`${req.appName} is not ready to connect yet.`);
      } else {
        connect.mutate(a.slug);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        connect.mutate(a.slug);
      } else {
        showError(e instanceof Error ? e : new Error(errorMessage(e)));
      }
    } finally {
      setInspectingApp(null);
    }
  };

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
            const acctName = a.name || a.label;
            const probe = testResults[a.id];
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid={`account-${a.app}`}>
                <AccountAvatar account={a} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-medium">{a.appName}{acctName ? <span className="text-muted">, {acctName}</span> : n ? <span className="text-muted">, account {n}</span> : null}</p>
                  <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
                    <Badge tone={probe && !probe.ok ? "bad" : s.tone} dot>
                      {probe && !probe.ok && a.status === "active" ? "Check connection" : s.label}
                    </Badge>
                    <span>{a.status === "pending" ? "Started" : "Added"} {timeAgo(a.createdAt)}</span>
                  </p>
                  <p role="status" className={cn("break-words text-[13px]", testing[a.id] ? "text-muted" : probe?.ok ? "text-ok" : "text-bad")}>
                    {testing[a.id] ? "Checking connection…" : probe?.message}
                  </p>
                  {a.removalStuck && <p className="mt-1 text-[13px] text-warn" data-testid="account-removal-stuck">An older sign in to this account that we couldn't remove for you. Disconnect it here.</p>}
                </div>
                {canManage && (
                  <div className="flex flex-wrap gap-2 max-sm:w-full">
                    <Button variant="secondary" size="sm" loading={!!testing[a.id]} onClick={() => void testAccount(a)} aria-label={`Test ${a.appName}`}>
                      Test
                    </Button>
                    {a.status === "active" && (
                      <Button variant="secondary" size="sm" onClick={() => setToolsAccount(a)} aria-label={`Tools for ${a.appName}`} data-testid={`tools-${a.app}`}>
                        <IconWrench className="h-3.5 w-3.5" aria-hidden />Tools
                      </Button>
                    )}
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

      <section aria-labelledby="apps-workspace-sync" className="space-y-2" id="work-sync">
        <h2 id="apps-workspace-sync" className="px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">Built-in workspace connections</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {config.data?.chatChannels && (() => {
            const activeWa = (channelsInfo.data?.channels ?? []).filter((c) => c.status === "active");
            const pairedWa = activeWa.filter((c) => c.bridgeMode !== "linked_device" || c.healthStatus === "connected" || c.healthStatus === "ok");
            return (
              <Card className="flex flex-wrap items-center justify-between gap-3 p-4 sm:col-span-2" data-testid="apps-whatsapp-card">
                <div className="flex min-w-0 items-center gap-3">
                  <ProviderTile provider="whatsapp" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[15px] font-medium">WhatsApp &amp; Channels</p>
                      {pairedWa.length > 0 ? (
                        <Badge tone="ok" dot>{pairedWa.length} connected</Badge>
                      ) : activeWa.length > 0 ? (
                        <Badge tone="warn" dot>Waiting for scan</Badge>
                      ) : (
                        <Badge tone="brand">10-sec setup</Badge>
                      )}
                    </div>
                    <p className="text-[13px] text-muted">
                      {pairedWa.length > 0
                        ? pairedWa.map((c) => c.handle || c.name).join(", ")
                        : activeWa.length > 0
                          ? "Finish QR scan or enter pairing code."
                          : "QR scan or 8-digit phone code, right inside Chat."}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {pairedWa.length > 0 && (
                    <Link to="/app/chat?tab=customers" className="inline-flex h-8 shrink-0 items-center rounded-lg border border-line bg-surface px-3 text-[13px] font-medium hover:bg-hover">
                      Open chats
                    </Link>
                  )}
                  <Link to="/app/settings/channels" className="inline-flex h-8 shrink-0 items-center rounded-lg border border-line bg-surface px-3 text-[13px] font-medium hover:bg-hover">
                    {pairedWa.length > 0 ? "Manage" : activeWa.length > 0 ? "Finish setup" : "Connect WhatsApp"}
                  </Link>
                </div>
              </Card>
            );
          })()}
          <Card className="flex items-center justify-between gap-3 p-4">
            <div className="min-w-0">
              <p className="text-[15px] font-medium">Work Sync (ClickUp &amp; Notion)</p>
              <p className="text-[13px] text-muted">
                {workSyncInfo.data?.connections.length ? `${workSyncInfo.data.connections.length} live sync connection(s)` : "Sync lists and databases into Multies projects on demand or on a schedule."}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" variant="secondary" onClick={() => setShowWorkSync((v) => !v)}>
                {showWorkSync ? "Hide setup" : "Configure"}
              </Button>
            </div>
          </Card>
          {xeroInfo.data?.configured && (
            <Card className="flex items-center justify-between gap-3 p-4" id="xero">
              <div className="min-w-0">
                <p className="text-[15px] font-medium">Xero Accounting</p>
                <p className="text-[13px] text-muted">
                  {xeroInfo.data.connected ? `Connected to ${xeroInfo.data.tenantName ?? "Xero"}` : "See unpaid invoices in email reminders."}
                </p>
              </div>
              <Link to="/app/settings/general#xero" className="inline-flex h-8 shrink-0 items-center rounded-lg border border-line px-3 text-[13px] font-medium hover:bg-hover">
                {xeroInfo.data.connected ? "Manage" : "Connect"}
              </Link>
            </Card>
          )}
        </div>
        {showWorkSync && (
          <Suspense fallback={<TabFallback />}>
            <WorkSyncLazy />
          </Suspense>
        )}
      </section>

      <section aria-labelledby="apps-companions" className="space-y-2.5">
        <h2 id="apps-companions" className="mb-2 px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">Multies for your devices</h2>
        {GET_THE_APP.appStoreUrl && (
          <Card className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid="companion-iphone">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-fill text-muted" aria-hidden><IconSmartphone className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-medium">Multies for iPhone</p>
              <p className="text-[13px] text-muted">Full workspace parity for mail, tasks, chat, calls, and approvals on iOS. Free on the App Store.</p>
            </div>
            <a
              href={GET_THE_APP.appStoreUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover max-sm:w-full max-sm:justify-center"
            >
              <IconDownload className="h-4 w-4" aria-hidden />Download on the App Store
            </a>
          </Card>
        )}
        <Card className="flex flex-wrap items-center gap-3 p-4 md:px-5" data-testid="companion-mousy">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-fill text-muted" aria-hidden><IconMonitor className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-medium">Mousy · Hands-free pointing</p>
            <p className="text-[13px] text-muted">A Multies feature for your Mac. Point with your head and pause to click. macOS 15+ and head-tracking headphones required. <Link to="/mousy" className="text-brand underline">Setup and requirements</Link></p>
          </div>
          {MOUSY_DOWNLOAD_URL ? (
            <Button variant="outline" size="sm" className="max-sm:w-full" onClick={() => window.open(MOUSY_DOWNLOAD_URL, "_blank", "noopener")} aria-label="Download Mousy for macOS, ZIP archive">
              <IconDownload className="h-4 w-4" aria-hidden />Download
            </Button>
          ) : (
            <Link to="/mousy" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-fg hover:bg-hover max-sm:w-full max-sm:justify-center">
              Learn more
            </Link>
          )}
        </Card>
      </section>

      <section aria-labelledby="apps-all" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 id="apps-all" className="px-1 text-[12.5px] font-medium uppercase tracking-[0.04em] text-subtle">Add an app</h2>
          <div className="flex flex-wrap items-center gap-3">
            {catalog.data && <p className="px-1 text-[12.5px] text-subtle" aria-live="polite">{catalog.loadingMore && (q.trim() || group !== "all") ? "Looking through every app" : `${shownCount} ${shownCount === 1 ? "app" : "apps"}`}</p>}
          </div>
        </div>
        <label className="relative block">
          <span className="sr-only">Search apps</span>
          <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search apps, for example Instagram or Slack" className="pl-9" data-testid="apps-search" type="search" />
        </label>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Categories" data-testid="apps-groups">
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
                  canManage={own.has(a.slug) ? !!direct.data?.canManage : canManage} busy={inspectingApp === a.slug || (connect.isPending && connect.variables === a.slug)}
                  onConnect={() => void startAppConnect(a)} />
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
      {fieldsReq && (
        <ConnectFieldsDialog
          req={fieldsReq}
          onClose={() => setFieldsReq(null)}
          onConnected={() => {
            setFieldsReq(null);
            void qc.invalidateQueries({ queryKey: appsKeys.accounts });
          }}
        />
      )}
      {toolsAccount && (
        <AppToolsDrawer
          account={toolsAccount}
          onClose={() => setToolsAccount(null)}
        />
      )}
    </div>
  );
}

/** In-app connection form for API key, bearer, basic, or custom subdomain apps. */
function ConnectFieldsDialog({ req, onClose, onConnected }: { req: ConnectRequirements; onClose: () => void; onConnected: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(req.fields.map((f) => [f.name, f.defaultValue ?? ""])),
  );
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post("/apps/connect/fields", {
        app: req.app,
        fields: values,
        ...(label.trim() ? { label: label.trim() } : {}),
      });
      toast.success(`${req.appName} connected`);
      onConnected();
    } catch (err) {
      toast.error(errorMessage(err, `Could not connect ${req.appName}. Check your credentials.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Connect ${req.appName}`}
      description="Credentials are encrypted on the server and never sent back to the browser."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="connect-fields-form" disabled={busy}>{busy ? "Connecting..." : "Connect"}</Button></>}
    >
      <form id="connect-fields-form" onSubmit={submit} className="space-y-4">
        <Field label="Account label (optional)">
          {(p) => <Input {...p} value={label} maxLength={80} placeholder="Workspaces / Team account" onChange={(e) => setLabel(e.target.value)} />}
        </Field>
        {req.fields.map((f) => (
          <Field key={f.name} label={f.displayName} hint={f.description}>
            {(p) => (
              <Input
                {...p}
                type={f.type === "password" ? "password" : "text"}
                required={f.required}
                value={values[f.name] ?? ""}
                autoComplete="off"
                onChange={(e) => setValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
              />
            )}
          </Field>
        ))}
      </form>
    </Dialog>
  );
}

/** Universal App Drawer: inspect actions on any connected app and test read/write actions safely. */
function AppToolsDrawer({ account, onClose }: { account: ConnectedAccountView; onClose: () => void }) {
  const [search, setSearch] = useState("");
  const [selectedSlug, setSelectedSlug] = useState("");
  const [argsJson, setArgsJson] = useState("{}");
  const [output, setOutput] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const toolsQ = useQuery({
    queryKey: ["app-account-tools", account.id],
    queryFn: () => api.get<{ tools: AccountTool[] }>(`/apps/accounts/${encodeURIComponent(account.id)}/tools`),
  });

  const tools = useMemo(() => toolsQ.data?.tools ?? [], [toolsQ.data?.tools]);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? tools.filter((t) => `${t.name} ${t.slug} ${t.description}`.toLowerCase().includes(term)) : tools;
  }, [tools, search]);
  const selected = tools.find((t) => t.slug === selectedSlug) ?? filtered[0] ?? null;
  const isRead = selected ? /^(GET|LIST|FETCH|SEARCH|FIND|READ|CHECK|DESCRIBE|LOOKUP)_|_GET_|_LIST_|_SEARCH_/i.test(selected.slug) : false;

  const runSelected = async () => {
    if (!selected) return;
    let parsed: Record<string, unknown> = {};
    try {
      const raw = JSON.parse(argsJson || "{}");
      if (raw && typeof raw === "object" && !Array.isArray(raw)) parsed = raw as Record<string, unknown>;
    } catch {
      toast.error("Arguments must be a valid JSON object.");
      return;
    }
    setRunning(true);
    try {
      const res = await api.post<{ ok: boolean; data: Record<string, unknown>; error: string | null }>(
        `/apps/accounts/${encodeURIComponent(account.id)}/execute`,
        { toolSlug: selected.slug, args: parsed },
      );
      setOutput(JSON.stringify(res, null, 2));
      if (res.ok) toast.success(`${selected.name || selected.slug} completed`);
      else toast.error(res.error || "Action returned an error");
    } catch (err) {
      toast.error(errorMessage(err, "Could not run action."));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={`${account.appName} tools`} description={account.name || account.label || "Inspect and run available actions on this connection."}>
      <div className="space-y-4">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter actions..." />
        {toolsQ.isPending ? (
          <Skeleton className="h-24" />
        ) : toolsQ.isError ? (
          <LoadErrorInline onRetry={() => toolsQ.refetch()} />
        ) : !filtered.length ? (
          <p className="text-sm text-muted">No actions match this filter.</p>
        ) : (
          <>
            <div className="max-h-44 divide-y divide-line overflow-y-auto rounded-lg border border-line">
              {filtered.slice(0, 40).map((t) => (
                <button
                  key={t.slug}
                  type="button"
                  onClick={() => { setSelectedSlug(t.slug); setOutput(null); }}
                  className={cn("block w-full px-3 py-2 text-left text-xs transition-colors hover:bg-hover", selected?.slug === t.slug && "bg-fill")}
                >
                  <div className="font-medium text-fg">{t.name || t.slug}</div>
                  {t.description && <div className="line-clamp-1 text-subtle">{t.description}</div>}
                </button>
              ))}
            </div>
            {selected && (
              <div className="space-y-3 rounded-lg border border-line bg-surface p-3">
                <div className="text-xs">
                  <span className="font-semibold">{selected.slug}</span>
                  {selected.required.length > 0 && <span className="ml-2 text-subtle">Required: {selected.required.join(", ")}</span>}
                </div>
                <Field label="Arguments (JSON)">
                  {(p) => <Textarea {...p} rows={3} value={argsJson} onChange={(e) => setArgsJson(e.target.value)} />}
                </Field>
                <div className="flex justify-end gap-2">
                  {isRead ? (
                    <Button size="sm" loading={running} onClick={() => void runSelected()}>Run read action</Button>
                  ) : (
                    <ConfirmButton size="sm" armedLabel="Confirm write action" disabled={running} onConfirm={() => void runSelected()}>Run write action</ConfirmButton>
                  )}
                </div>
              </div>
            )}
            {output && (
              <pre className="max-h-48 overflow-auto rounded-lg bg-fill p-3 text-[11px] leading-relaxed text-fg">{output}</pre>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** `single`: one account per workspace (our own TikTok and Threads sign in), so a connected card offers no second one. */
function AppCard({ app, count, canManage, busy, onConnect, single = false }: { app: CatalogApp; count: number; canManage: boolean; busy: boolean; onConnect: () => void; single?: boolean }) {
  const caps = app.capabilities ?? capabilitiesForApp(app.slug, app.availability, app.canPost);
  const native = NATIVE_APP_ROUTES[app.slug];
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
            : app.canPost ? <span className="inline-flex items-center gap-1"><IconMegaphone className="h-3.5 w-3.5" aria-hidden />Post from Multies</span>
            : native ? <span>{native.label}</span>
            : caps.includes("ai_tools") ? <span>AI &amp; flows ready</span> : null}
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

