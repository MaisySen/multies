import { queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { api } from "./api";
import { clearMeCache, isSignedOut, meRetry, meRetryDelay, readMeCache, writeMeCache } from "./me-cache";
import type { Alias, Dashboard, Domain, Mailbox, MailboxOverview, Me, OrgInfo, PublicConfig, TeamInfo, Workspace } from "./types";
import type { PublicAnnouncement } from "@/shared/announcement";

export const qk = {
  me: ["me"] as const,
  config: ["config"] as const,
  dashboard: ["dashboard"] as const,
  domains: ["domains"] as const,
  domain: (id: string) => ["domains", id] as const,
  mailboxes: ["mailboxes"] as const,
  aliases: ["aliases"] as const,
  org: ["org"] as const,
  overview: ["mail", "overview"] as const,
  team: ["team"] as const,
  workspaces: ["workspaces"] as const,
};

/**
 * Whether a session exists, without a 401 for signed-out visitors (public pages use
 * this; Better Auth answers get-session with null when nobody is signed in).
 */
export const useSession = () => useQuery({
  queryKey: ["session"],
  queryFn: async () => {
    const res = await fetch("/api/auth/get-session", { credentials: "same-origin" });
    return res.ok ? ((await res.json()) as { user?: { email?: string } } | null) : null;
  },
  retry: false,
  staleTime: 60_000,
});
export const useSignedIn = () => !!useSession().data?.user;

/**
 * OPS1 announcements: /me is never polled (D1 read budget). It is read on load and again on a window refocus once its
 * copy is 5 minutes old. The public config, which costs no database work once warm, is read again every 5 minutes while
 * the tab is visible, so an announcement for everyone shows in open tabs.
 */
export const ME_STALE_MS = 5 * 60_000;
export const CONFIG_POLL_MS = 5 * 60_000;
/**
 * R40 (MB-200): the account check retries with backoff on a dropped request or an empty 5xx, starts from the
 * last good copy (so the shell paints at once and refreshes behind it), and keeps polling calmly while
 * Multies is unreachable. Only a 401 means signed out; it also drops the saved copy.
 */
export const meQueryOptions = queryOptions({
  queryKey: qk.me,
  queryFn: async () => {
    try {
      const me = await api.get<Me>("/account/me");
      writeMeCache(me);
      return me;
    } catch (err) {
      if (isSignedOut(err)) clearMeCache();
      throw err;
    }
  },
  initialData: readMeCache,
  initialDataUpdatedAt: 0,
  retry: meRetry,
  retryDelay: meRetryDelay,
  // OPS1: a refocus reads /me again once the copy is 5 minutes old (announcements for owners and admins, flags).
  staleTime: ME_STALE_MS,
  // Only while Multies is unreachable (never a periodic read of a healthy session).
  refetchInterval: (query) => (query.state.status === "error" && !isSignedOut(query.state.error) ? 15_000 : false),
});
export const useMe = (enabled = true) => useQuery({ ...meQueryOptions, enabled });
/**
 * OPS1 feature flags: the workspace's flag differences from a fetched /account/me (an operator's workspace override),
 * read from the query cache without starting a request, so signed out pages (no /me) are untouched. A copy painted
 * from the saved me (initialData, updatedAt 0) is not used: it can belong to another workspace or be old.
 */
export function meFlagsFrom(qc: QueryClient): Record<string, boolean> | undefined {
  const state = qc.getQueryState<Me>(qk.me);
  if (!state?.dataUpdatedAt) return undefined;
  const f = state.data?.flags;
  return f && Object.keys(f).length ? f : undefined;
}

export function meWorkspaceFlagsFrom(qc: QueryClient): Record<string, boolean> | undefined {
  const state = qc.getQueryState<Me>(qk.me);
  if (!state?.dataUpdatedAt) return undefined;
  const wf = state.data?.workspaceFlags;
  return wf && Object.keys(wf).length ? wf : undefined;
}

/** The public config with workspace defaults underneath (for pre-login cache transitions) and workspace overrides on top. */
export function mergeConfigFlags(config: PublicConfig | undefined, flags: Record<string, boolean> | undefined, workspaceFlags?: Record<string, boolean>): PublicConfig | undefined {
  if (!config || (!flags && !workspaceFlags)) return config;
  return { ...workspaceFlags, ...config, ...flags } as PublicConfig;
}

function useMeFlags(): Record<string, boolean> | undefined {
  const qc = useQueryClient();
  return useSyncExternalStore(
    (onChange) => qc.getQueryCache().subscribe((e) => { if (e.query.queryHash === ME_HASH) onChange(); }),
    () => meFlagsFrom(qc),
    () => undefined,
  );
}

function useMeWorkspaceFlags(): Record<string, boolean> | undefined {
  const qc = useQueryClient();
  return useSyncExternalStore(
    (onChange) => qc.getQueryCache().subscribe((e) => { if (e.query.queryHash === ME_HASH) onChange(); }),
    () => meWorkspaceFlagsFrom(qc),
    () => undefined,
  );
}
const ME_HASH = JSON.stringify(qk.me);

/** The public config: fetched once, then again every 5 minutes while the tab is visible (OPS1 announcements). */
export const configQueryOptions = queryOptions({ queryKey: qk.config, queryFn: () => api.get<PublicConfig>("/config"), staleTime: Infinity, refetchInterval: CONFIG_POLL_MS, refetchOnWindowFocus: false });

/**
 * OPS1 announcements: which one the banner shows. /me (read on load and on refocus) carries "admins" ones, which the
 * public config never does; the config is re-read every 5 minutes, so for an "everyone" one it is the fresher answer:
 * a new one shows from it, and a cleared one is gone from it even while an older /me still has it.
 */
export function pickAnnouncement(me: Pick<Me, "announcement"> | undefined, config: Pick<PublicConfig, "announcement"> | undefined): PublicAnnouncement | null {
  if (!config) return me?.announcement ?? null;
  if (config.announcement) return config.announcement;
  return me?.announcement?.audience === "admins" ? me.announcement : null;
}

/**
 * The public config (fetched once, see configQueryOptions). OPS1: merged with /account/me's `flags` for signed in people, so every call site
 * sees its workspace's value. A workspace switch clears the query cache (layouts/app.tsx), so /me, and with it the
 * merge, is evaluated again for the new workspace.
 */
export const useConfig = () => {
  const query = useQuery(configQueryOptions);
  const flags = useMeFlags();
  const workspaceFlags = useMeWorkspaceFlags();
  const data = useMemo(() => mergeConfigFlags(query.data, flags, workspaceFlags), [query.data, flags, workspaceFlags]);
  return data === query.data ? query : ({ ...query, data } as typeof query);
};
export const useDashboard = () => useQuery({ queryKey: qk.dashboard, queryFn: () => api.get<Dashboard>("/dashboard") });
export const useDomains = () => useQuery({ queryKey: qk.domains, queryFn: async () => (await api.get<{ domains: Domain[] }>("/domains")).domains });
export const useDomain = (id: string) => useQuery({ queryKey: qk.domain(id), queryFn: async () => (await api.get<{ domain: Domain }>(`/domains/${id}`)).domain });
export const useMailboxes = () => useQuery({ queryKey: qk.mailboxes, queryFn: async () => (await api.get<{ mailboxes: Mailbox[] }>("/mailboxes")).mailboxes });
const openRows = (l: Mailbox[]) => l.filter((b) => b.openable !== false);
/** PRIV1b (WC5): the same list, only rows this person can open (an admin also sees others' private mailboxes as rows). For pickers. */
export const useOpenableMailboxes = () => useQuery({ queryKey: qk.mailboxes, queryFn: async () => (await api.get<{ mailboxes: Mailbox[] }>("/mailboxes")).mailboxes, select: openRows });
/** PRIV1b (WC3): the mailboxes this person can open with their level in each (shared with Mail and the shared inbox). */
export const useMailOverview = () => useQuery({ queryKey: qk.overview, queryFn: async () => (await api.get<{ mailboxes: MailboxOverview[] }>("/mail/overview")).mailboxes });
export const useAliases = () => useQuery({ queryKey: qk.aliases, queryFn: async () => (await api.get<{ aliases: Alias[] }>("/aliases")).aliases });
export const useOrg = () => useQuery({ queryKey: qk.org, queryFn: () => api.get<OrgInfo>("/org") });
export const useTeam = () => useQuery({ queryKey: qk.team, queryFn: () => api.get<TeamInfo>("/team") });
export const useWorkspaces = (enabled = true) => useQuery({
  queryKey: qk.workspaces,
  enabled,
  staleTime: 5 * 60_000,
  refetchOnWindowFocus: false,
  queryFn: () => api.get<{ workspaces: Workspace[]; currentId: string }>("/account/workspaces"),
});
