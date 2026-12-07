/**
 * MPAR5: React Query hooks for Tasks overhaul (Sprints, Saved Views, Bulk actions),
 * Spaces, Lobby, Dashboards, Reports, Agents, AI Control, Templates, Link Library,
 * Social Library/Analytics, Team Management, Connections, Domains, Admin Console,
 * and Security & Devices.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "./session";
import { keys } from "./queries";
import { APPS_RETURN, SOCIAL_RETURN, signInInBrowser, socialKeys } from "./social-queries";
import type { Task, TaskCreate } from "@/api/types";
import { canPostTo, type ConnectedAccountView, type DirectStatusResponse } from "./social";
import type { ConnectionView } from "./mail-connect";
import {
  normalizeAiTrustState,
  type AccountSessionItem,
  type AdminOverviewData,
  type AgentInboxItem,
  type AiControlSummary,
  type AiTrustState,
  type Auth0MfaStatusResponse,
  type BulkTaskPatch,
  type DashboardDataResponse,
  type DashboardSummary,
  type DomainItem,
  type LinkLibraryItem,
  type LobbyData,
  type PasskeyItem,
  type ReportDashboardData,
  type SavedTaskView,
  type ScimTokenSummary,
  type SocialAnalyticsData,
  type SocialLibraryItem,
  type Sprint,
  type SsoProviderSummary,
  type TeamAgentItem,
  type TeamOverview,
  type TeamSpaceDetail,
  type TeamSpaceSummary,
  type TemplateItem,
  type WorkloadData,
  type WorkspaceDelegation,
  type WorkspacePolicy,
} from "./mpar5";

const statusOf = (e: unknown) => (e as { status?: number } | null)?.status;
const retry = (k: number, e: unknown) => {
  const s = statusOf(e);
  return !(s && s >= 400 && s < 500) && k < 2;
};
const enc = encodeURIComponent;
const inv = (qc: ReturnType<typeof useQueryClient>, queryKey: readonly unknown[]) =>
  qc.invalidateQueries({ queryKey });

export const mpar5Keys = {
  sprints: (projectId?: string | null) => ["mpar5", "sprints", projectId ?? "all"] as const,
  taskViews: (projectId?: string | null) => ["mpar5", "taskViews", projectId ?? "all"] as const,
  spaces: ["mpar5", "spaces"] as const,
  space: (id: string) => ["mpar5", "space", id] as const,
  lobby: ["mpar5", "lobby"] as const,
  dashboards: ["mpar5", "dashboards"] as const,
  dashboardData: (id: string) => ["mpar5", "dashboard", id, "data"] as const,
  reports: (days: number, projectId?: string | null) => ["mpar5", "reports", days, projectId ?? "all"] as const,
  workload: ["mpar5", "workload"] as const,
  agentInboxes: ["mpar5", "agentInboxes"] as const,
  teamAgents: ["mpar5", "teamAgents"] as const,
  aiControl: ["mpar5", "aiControl"] as const,
  aiTrust: ["mpar5", "aiTrust"] as const,
  templates: (kind?: string) => ["mpar5", "templates", kind ?? "all"] as const,
  linkLibrary: (q: string) => ["mpar5", "linkLibrary", q] as const,
  socialLibrary: ["mpar5", "socialLibrary"] as const,
  socialAnalytics: (range: string) => ["mpar5", "socialAnalytics", range] as const,
  team: ["mpar5", "team"] as const,
  appStatus: ["mpar5", "appStatus"] as const,
  appAccounts: ["mpar5", "appAccounts"] as const,
  domains: ["mpar5", "domains"] as const,
  adminOverview: ["mpar5", "adminOverview"] as const,
  orgInfo: ["mpar5", "orgInfo"] as const,
  policies: ["mpar5", "policies"] as const,
  delegations: ["mpar5", "delegations"] as const,
  ssoProviders: ["mpar5", "ssoProviders"] as const,
  scimTokens: ["mpar5", "scimTokens"] as const,
  adminSessions: ["mpar5", "adminSessions"] as const,
  auth0Mfa: ["mpar5", "auth0Mfa"] as const,
  accountSessions: ["mpar5", "accountSessions"] as const,
  passkeys: ["mpar5", "passkeys"] as const,
};

// ---------------------------------------------------------------- Tasks Overhaul

export function useSprints(projectId?: string | null) {
  const { transport } = useSession();
  const path = projectId ? `/sprints?projectId=${enc(projectId)}` : "/sprints";
  return useQuery({
    queryKey: mpar5Keys.sprints(projectId),
    queryFn: () => transport.request<{ sprints: Sprint[] }>("GET", path),
    select: (d) => d.sprints ?? [],
    retry,
  });
}

export function useSavedTaskViews(projectId?: string | null) {
  const { transport } = useSession();
  const path = projectId ? `/tasks/views?projectId=${enc(projectId)}` : "/tasks/views";
  return useQuery({
    queryKey: mpar5Keys.taskViews(projectId),
    queryFn: () => transport.request<{ views: SavedTaskView[] }>("GET", path),
    select: (d) => d.views ?? [],
    retry,
  });
}

export function useSavedTaskViewMutations() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["mpar5", "taskViews"] });
  return {
    create: useMutation({
      mutationFn: (body: { name: string; projectId?: string | null; view: SavedTaskView["view"]; filters: Record<string, string>; shared?: boolean; pinned?: boolean }) =>
        transport.request<{ view: SavedTaskView }>("POST", "/tasks/views", body),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: string) => transport.request<{ ok: true }>("DELETE", `/tasks/views/${enc(id)}`),
      onSuccess: refresh,
    }),
  };
}

export function useBulkTaskMutations() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: keys.tasks });
    qc.invalidateQueries({ queryKey: keys.projects });
    qc.invalidateQueries({ queryKey: keys.counts });
  };
  return {
    bulkUpdate: useMutation({
      mutationFn: (body: { ids: string[]; patch: BulkTaskPatch }) =>
        transport.request<{ updated: number }>("POST", "/tasks/bulk", body),
      onSuccess: refresh,
    }),
    bulkDelete: useMutation({
      mutationFn: (ids: string[]) =>
        transport.request<{ deleted: number }>("POST", "/tasks/bulk-delete", { ids }),
      onSuccess: refresh,
    }),
    quickCreate: useMutation({
      mutationFn: (input: TaskCreate) =>
        transport.request<{ task: Task }>("POST", "/tasks", input).then((r) => r.task),
      onSuccess: refresh,
    }),
  };
}

// ---------------------------------------------------------------- Spaces & Lobby

export function useSpaces() {
  const { transport } = useSession();
  return useQuery({
    queryKey: mpar5Keys.spaces,
    queryFn: () => transport.request<{ spaces: TeamSpaceSummary[] }>("GET", "/spaces"),
    select: (d) => d.spaces ?? [],
    retry,
  });
}

export function useSpaceDetail(unitId: string) {
  const { transport } = useSession();
  return useQuery({
    queryKey: mpar5Keys.space(unitId),
    queryFn: () => transport.request<TeamSpaceDetail>("GET", `/spaces/${enc(unitId)}`),
    enabled: !!unitId,
    retry,
  });
}

export function useLobby() {
  const { transport } = useSession();
  return useQuery({
    queryKey: mpar5Keys.lobby,
    queryFn: () => transport.request<LobbyData>("GET", "/lobby"),
    retry,
  });
}

export function usePostLobbyAnnouncement() {
  const { transport } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { body: string; channelId?: string }) =>
      transport.request("POST", "/lobby/announcements", body),
    onSuccess: () => inv(qc, mpar5Keys.lobby),
  });
}

// ---------------------------------------------------------------- Dashboards & Reports

export function useDashboards() {
  const { transport } = useSession();
  return useQuery({
    queryKey: mpar5Keys.dashboards,
    queryFn: () => transport.request<{ dashboards: DashboardSummary[] }>("GET", "/dashboards"),
    select: (d) => d.dashboards ?? [],
    retry,
  });
}

export function useDashboardData(id: string | null) {
  const { transport } = useSession();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return useQuery({
    queryKey: mpar5Keys.dashboardData(id ?? ""),
    queryFn: () => transport.request<DashboardDataResponse>("GET", `/dashboards/${enc(id!)}/data?tz=${enc(tz)}`),
    enabled: !!id,
    retry,
  });
}

export function useDashboardMutations() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const refresh = () => inv(qc, mpar5Keys.dashboards);
  return {
    createStarter: useMutation({
      mutationFn: (name?: string) =>
        transport.request<{ dashboard: DashboardSummary }>("POST", "/dashboards", { starter: "team", ...(name ? { name } : {}) }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: string) => transport.request("DELETE", `/dashboards/${enc(id)}`),
      onSuccess: refresh,
    }),
  };
}

export function useReportsDashboard(days = 30, projectId?: string | null) {
  const { transport } = useSession();
  const qp = `days=${days}${projectId ? `&projectId=${enc(projectId)}` : ""}`;
  return useQuery({
    queryKey: mpar5Keys.reports(days, projectId),
    queryFn: () => transport.request<ReportDashboardData>("GET", `/reports/dashboard?${qp}`),
    retry,
  });
}

export function useWorkload() {
  const { transport } = useSession();
  return useQuery({
    queryKey: mpar5Keys.workload,
    queryFn: () => transport.request<WorkloadData>("GET", "/workload"),
    retry,
  });
}

// ---------------------------------------------------------------- Agents & AI Control

export function useAgentsDirectory() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const inboxes = useQuery({
    queryKey: mpar5Keys.agentInboxes,
    queryFn: () => transport.request<{ agents: AgentInboxItem[] }>("GET", "/agents"),
    select: (d) => d.agents ?? [],
    retry,
  });
  const members = useQuery({
    queryKey: mpar5Keys.teamAgents,
    queryFn: () => transport.request<{ agents: TeamAgentItem[] }>("GET", "/team/agents"),
    select: (d) => d.agents ?? [],
    retry,
  });
  const toggleInbox = useMutation({
    mutationFn: (v: { id: string; status: "active" | "paused" }) =>
      transport.request("PATCH", `/agents/${enc(v.id)}`, { status: v.status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mpar5Keys.agentInboxes });
      qc.invalidateQueries({ queryKey: mpar5Keys.aiControl });
    },
  });
  const toggleMember = useMutation({
    mutationFn: (v: { userId: string; paused: boolean }) =>
      transport.request("PATCH", `/team/agents/${enc(v.userId)}`, { disabled: v.paused }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mpar5Keys.teamAgents });
      qc.invalidateQueries({ queryKey: keys.assignees });
      qc.invalidateQueries({ queryKey: mpar5Keys.aiControl });
    },
  });
  return { inboxes, members, toggleInbox, toggleMember };
}

export function useAiControl() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const control = useQuery({
    queryKey: mpar5Keys.aiControl,
    queryFn: () => transport.request<AiControlSummary>("GET", "/ai-control"),
    retry,
  });
  const trust = useQuery({
    queryKey: mpar5Keys.aiTrust,
    queryFn: async () => normalizeAiTrustState(await transport.request<AiTrustState>("GET", "/ai-trust"))!,
    retry,
  });
  const setTrust = useMutation({
    mutationFn: async (enabled: boolean) => normalizeAiTrustState(await transport.request<AiTrustState>("PUT", "/ai-trust", { enabled }))!,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mpar5Keys.aiTrust });
      qc.invalidateQueries({ queryKey: ["ask"] });
    },
  });
  const toggleItem = useMutation({
    mutationFn: (v: { id: string; kind: string; active: boolean }) =>
      transport.request("POST", "/ai-control/toggle", v),
    onSuccess: () => inv(qc, mpar5Keys.aiControl),
  });
  const pauseAll = useMutation({
    mutationFn: () => transport.request("POST", "/ai-control/pause-all", { confirm: true }),
    onSuccess: () => {
      inv(qc, mpar5Keys.aiControl);
      inv(qc, mpar5Keys.agentInboxes);
      inv(qc, mpar5Keys.teamAgents);
    },
  });
  return { control, trust, setTrust, toggleItem, pauseAll };
}

// ---------------------------------------------------------------- Templates & Link Library

export function useTemplates(kind?: "project" | "task" | "doc") {
  const { transport } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: mpar5Keys.templates(kind),
    queryFn: () => transport.request<{ templates: TemplateItem[] }>("GET", kind ? `/templates?kind=${kind}` : "/templates"),
    select: (d) => d.templates ?? [],
    retry,
  });
  const useTpl = useMutation({
    mutationFn: (v: { id: string; name?: string; projectId?: string }) => {
      const body: { name?: string; projectId?: string } = {};
      if (v.name) body.name = v.name;
      if (v.projectId) body.projectId = v.projectId;
      return transport.request<{ project?: { id: string }; task?: { id: string }; doc?: { id: string } }>(
        "POST",
        `/templates/${enc(v.id)}/use`,
        body,
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.projects });
      qc.invalidateQueries({ queryKey: keys.tasks });
    },
  });
  return { ...q, useTpl };
}

export function useLinkLibrary(search = "") {
  const { transport } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: mpar5Keys.linkLibrary(search),
    queryFn: () =>
      transport.request<{ links: LinkLibraryItem[] }>("GET", search.trim() ? `/docs-plus/links?q=${enc(search.trim())}` : "/docs-plus/links"),
    select: (d) => d.links ?? [],
    retry,
  });
  const save = useMutation({
    mutationFn: (body: { url: string; title?: string; note?: string; tags?: string[] }) =>
      transport.request("POST", "/docs-plus/links", body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mpar5", "linkLibrary"] }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => transport.request("DELETE", `/docs-plus/links/${enc(id)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mpar5", "linkLibrary"] }),
  });
  return { ...q, save, remove };
}

export function useCreateShortLink() {
  const { transport } = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { url: string; code?: string; title?: string }) =>
      transport.request("POST", "/links", body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["links"] }),
  });
}

// ---------------------------------------------------------------- Social Library & Analytics

export function useSocialLibrary() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: mpar5Keys.socialLibrary,
    queryFn: () => transport.request<{ items: SocialLibraryItem[] }>("GET", "/social/library"),
    select: (d) => d.items ?? [],
    retry,
  });
  const add = useMutation({
    mutationFn: (body: { kind: "image" | "caption" | "hashtags"; name: string; body?: string | null; campaign?: string | null }) =>
      transport.request("POST", "/social/library", body),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.socialLibrary }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => transport.request("DELETE", `/social/library/${enc(id)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.socialLibrary }),
  });
  return { ...q, add, remove };
}

export function useSocialAnalytics(range: "7" | "30" | "90" = "30") {
  const { transport } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: mpar5Keys.socialAnalytics(range),
    queryFn: () => transport.request<SocialAnalyticsData>("GET", `/social/analytics?range=${enc(range)}`),
    retry,
  });
  const syncNow = useMutation({
    mutationFn: () => transport.request("POST", "/social/analytics/sync", {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mpar5", "socialAnalytics"] }),
  });
  return { ...q, syncNow };
}

// ---------------------------------------------------------------- Team, Connections, Domains

export function useTeamManagement() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: mpar5Keys.team,
    queryFn: () => transport.request<TeamOverview>("GET", "/team"),
    retry,
  });
  const invite = useMutation({
    mutationFn: (body: { email: string; role: string }) =>
      transport.request("POST", "/team/invites", body),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.team }),
  });
  const revokeInvite = useMutation({
    mutationFn: (id: string) => transport.request("DELETE", `/team/invites/${enc(id)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.team }),
  });
  const changeRole = useMutation({
    mutationFn: (v: { userId: string; role: string }) =>
      transport.request("PATCH", `/team/members/${enc(v.userId)}`, { role: v.role }),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.team }),
  });
  return { ...q, invite, revokeInvite, changeRole };
}

export function useConnectionsHub() {
  const { api, transport } = useSession();
  const qc = useQueryClient();
  const mailConns = useQuery({
    queryKey: keys.connections,
    queryFn: () => transport.request<{ enabled: boolean; connections: ConnectionView[] }>("GET", "/connections"),
    retry,
  });
  const appStatus = useQuery({
    queryKey: mpar5Keys.appStatus,
    queryFn: () => transport.request<{ available?: boolean; canManage?: boolean }>("GET", "/apps/status"),
    retry,
  });
  const appAccounts = useQuery({
    queryKey: mpar5Keys.appAccounts,
    queryFn: () => transport.request<{ accounts: ConnectedAccountView[] }>("GET", "/apps/accounts"),
    select: (d) => d.accounts ?? [],
    retry,
  });
  const directStatus = useQuery({
    queryKey: ["mpar5", "directStatus"],
    queryFn: () => transport.request<DirectStatusResponse>("GET", "/direct/status"),
    retry,
  });
  const testApp = useMutation({
    mutationFn: (id: string) => api.testApp(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: mpar5Keys.appAccounts }),
  });
  const reconnectApp = useMutation({
    mutationFn: async (v: string | { id: string; app?: string }) => {
      const id = typeof v === "string" ? v : v.id;
      const app = typeof v === "string" ? undefined : v.app;
      const r = await api.reconnectApp(id);
      const returnUrl = app && (canPostTo(app) || app === "youtube") ? SOCIAL_RETURN : APPS_RETURN;
      await signInInBrowser(r.redirectUrl, returnUrl);
      const nextId = r.accountId || id;
      const replaces = nextId !== id ? id : undefined;
      return (await api.confirmApp(nextId, replaces)).account;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: mpar5Keys.appAccounts });
      void qc.invalidateQueries({ queryKey: socialKeys.accounts });
      void qc.invalidateQueries({ queryKey: socialKeys.health });
    },
  });
  const disconnectApp = useMutation({
    mutationFn: (id: string) => transport.request("DELETE", `/apps/accounts/${enc(id)}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: mpar5Keys.appAccounts });
      void qc.invalidateQueries({ queryKey: socialKeys.accounts });
      void qc.invalidateQueries({ queryKey: socialKeys.health });
      void qc.invalidateQueries({ queryKey: mpar5Keys.appStatus });
    },
  });
  return { mailConns, appStatus, appAccounts, directStatus, testApp, reconnectApp, disconnectApp };
}

export function useDomains() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: mpar5Keys.domains,
    queryFn: () => transport.request<{ domains: DomainItem[] }>("GET", "/domains"),
    select: (d) => d.domains ?? [],
    retry,
  });
  const add = useMutation({
    mutationFn: (domain: string) => transport.request("POST", "/domains", { name: domain }),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.domains }),
  });
  const verify = useMutation({
    mutationFn: (id: string) => transport.request("POST", `/domains/${enc(id)}/verify`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.domains }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => transport.request("DELETE", `/domains/${enc(id)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.domains }),
  });
  return { ...q, add, verify, remove };
}

// ---------------------------------------------------------------- Admin Console & Security

export function useWorkspaceAdmin() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const overview = useQuery({
    queryKey: mpar5Keys.adminOverview,
    queryFn: () => transport.request<AdminOverviewData>("GET", "/org/admin/overview"),
    retry,
  });
  const orgInfo = useQuery({
    queryKey: mpar5Keys.orgInfo,
    queryFn: () => transport.request<{ organization: { id: string; name: string }; plan?: { name?: string }; usage?: Record<string, number> }>("GET", "/org"),
    retry,
  });
  const policies = useQuery({
    queryKey: mpar5Keys.policies,
    queryFn: () => transport.request<{ policy: WorkspacePolicy }>("GET", "/org/policies"),
    select: (d) => d.policy,
    retry,
  });
  const delegations = useQuery({
    queryKey: mpar5Keys.delegations,
    queryFn: () => transport.request<{ delegations: WorkspaceDelegation[] }>("GET", "/org/delegations"),
    select: (d) => d.delegations ?? [],
    retry,
  });
  const ssoProviders = useQuery({
    queryKey: mpar5Keys.ssoProviders,
    queryFn: () => transport.request<{ providers: SsoProviderSummary[] }>("GET", "/org/sso/providers"),
    select: (d) => d.providers ?? [],
    retry,
  });
  const scimTokens = useQuery({
    queryKey: mpar5Keys.scimTokens,
    queryFn: () => transport.request<{ tokens: ScimTokenSummary[] }>("GET", "/org/scim/tokens"),
    select: (d) => d.tokens ?? [],
    retry,
  });
  const updatePolicy = useMutation({
    mutationFn: (patch: Partial<WorkspacePolicy>) =>
      transport.request<{ policy: WorkspacePolicy }>("PUT", "/org/policies", patch),
    onSuccess: () => inv(qc, mpar5Keys.policies),
  });
  const revokeDelegation = useMutation({
    mutationFn: (v: { mailboxId: string; userId: string }) =>
      transport.request("DELETE", `/org/delegations/${enc(v.mailboxId)}/${enc(v.userId)}`),
    onSuccess: () => inv(qc, mpar5Keys.delegations),
  });
  return { overview, orgInfo, policies, delegations, ssoProviders, scimTokens, updatePolicy, revokeDelegation };
}

export function useAccountSecurity() {
  const { transport } = useSession();
  const qc = useQueryClient();
  const mfa = useQuery({
    queryKey: mpar5Keys.auth0Mfa,
    queryFn: () => transport.request<Auth0MfaStatusResponse>("GET", "/account/auth0-mfa"),
    retry,
  });
  const sessions = useQuery({
    queryKey: mpar5Keys.accountSessions,
    queryFn: () => transport.request<{ sessions: AccountSessionItem[] }>("GET", "/account/sessions"),
    select: (d) => d.sessions ?? [],
    retry,
  });
  const passkeys = useQuery({
    queryKey: mpar5Keys.passkeys,
    queryFn: () => transport.request<{ passkeys: PasskeyItem[] }>("GET", "/passkeys"),
    select: (d) => d.passkeys ?? [],
    retry,
  });
  const enrollMfa = useMutation({
    mutationFn: () =>
      transport.request<{ ok: boolean; ticketUrl: string | null; fallbackStepUpUrl: string }>("POST", "/account/auth0-mfa/enroll", {}),
  });
  const removeMfaMethod = useMutation({
    mutationFn: (methodId: string) =>
      transport.request<{ ok: boolean; status: Auth0MfaStatusResponse }>("DELETE", `/account/auth0-mfa/${enc(methodId)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.auth0Mfa }),
  });
  const revokeSession = useMutation({
    mutationFn: (id: string) => transport.request("POST", `/account/sessions/${enc(id)}/revoke`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: mpar5Keys.accountSessions }),
  });
  return { mfa, sessions, passkeys, enrollMfa, removeMfaMethod, revokeSession };
}
