import type { Priority, Project, Task, TaskStatus } from "@/api/types";

/**
 * MPAR5: Shared types and pure helpers for Tasks overhaul (Spaces, Sprints, Saved Views,
 * Custom Statuses, Bulk Updates) and MPAR5 parity screens (Spaces, Lobby, Dashboards,
 * Reports, Agents, AI Control, Templates, Link Library, Social Library/Analytics,
 * Team Management, Connections, Domains, Admin Console, Security & Devices).
 */

export interface ProjectStatus {
  id: string;
  name: string;
  category: TaskStatus;
  color: string | null;
  position: number;
}

export type ProjectWithMeta = Project & {
  unitId?: string | null;
  statuses: ProjectStatus[];
};

export interface Sprint {
  id: string;
  projectId: string;
  name: string;
  status: "planned" | "active" | "completed";
  goal?: string | null;
  start?: string | null;
  end?: string | null;
  startAt?: string | null;
  endAt?: string | null;
}

export interface SavedTaskView {
  id: string;
  projectId: string | null;
  name: string;
  view: "list" | "board" | "calendar" | "timeline" | "sprints" | "workload" | string;
  filters: Record<string, string>;
  shared?: boolean;
  pinned?: boolean;
}

/**
 * Server BulkPatch (src/server/routes/tasks-bulk.ts) is strict and uses `assignee` + `dueAt`
 * rather than single-task PATCH's `assigneeId` + `due`.
 */
export interface BulkTaskPatch {
  status?: TaskStatus;
  statusId?: string;
  assignee?: string | null;
  priority?: Priority;
  dueAt?: string | null;
  projectId?: string;
}

export interface TeamSpaceSummary {
  unit: {
    id: string;
    name: string;
    description?: string | null;
    slug?: string | null;
    leadUserId?: string | null;
    color?: string | null;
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

export interface TeamSpaceDetail {
  unit: TeamSpaceSummary["unit"];
  isMember: boolean;
  canManage: boolean;
  members: { userId: string; name: string | null; email: string; role: string }[];
  channels: { id: string; name: string; private?: boolean }[];
  mailboxes: { id: string; address: string; displayName?: string | null }[];
  projects: ProjectWithMeta[];
  goals: { id: string; name: string; progress?: number; health?: string | null }[];
  rooms: { id: string; title?: string; name?: string; active?: boolean; joinUrl?: string; publicUrl?: string }[];
  files: { id: string; name: string; mime?: string | null }[];
  canReadDrive: boolean;
  announcements: LobbyAnnouncement[];
}

export interface LobbyAnnouncement {
  id: string;
  body: string;
  authorName: string;
  createdAt: string;
  channelId?: string | null;
  channelName?: string | null;
  unitId?: string | null;
  seenByMe?: boolean;
}

export interface LobbyData {
  announcements: LobbyAnnouncement[];
  spaces: TeamSpaceSummary[];
  rooms: { id: string; title?: string; name?: string; active?: boolean; joinUrl?: string; publicUrl?: string; unitId?: string | null }[];
  upcomingMeetings: { id: string; title: string; startsAt?: string; startAt?: string; endAt?: string | null; durationMin?: number }[];
  awayToday: { userId: string; name: string; endDate?: string; until?: string | null; kind?: string; note?: string | null }[];
  videoEnabled: boolean;
  canPostAnnouncement: boolean;
}

export interface DashboardSummary {
  id: string;
  name: string;
  shared: boolean;
  ownerId?: string | null;
  widgets: { id: string; type: string; title?: string }[];
  version?: number;
  updatedAt?: string;
}

export interface DashboardWidgetResult {
  id: string;
  type: string;
  data: Record<string, unknown> | null;
  error: string | null;
}

export interface DashboardDataResponse {
  dashboard: DashboardSummary;
  timeZone: string;
  generatedAt: string;
  weekStart: string;
  widgets: DashboardWidgetResult[];
}

export interface ReportDashboardData {
  range: { days: number; from: string; to: string };
  tasks: {
    total: number;
    open: number;
    done: number;
    overdue: number;
    createdInRange: number;
    completedInRange: number;
    byCategory: Record<string, number>;
    byStatus: { name: string; category: string; color: string; count: number }[];
    byAssignee: { assigneeId: string | null; name: string; open: number; overdue: number }[];
    overdueList: { id: string; ref: string; title: string; due: string | null; assignee: string | null; priority: string }[];
    completedByDay: { day: string; count: number }[];
  };
  time: {
    totalSeconds: number;
    byProject: { projectId: string | null; name: string; color: string; seconds: number }[];
  };
  deals: {
    currency: string;
    pipeline: { stage: string; name: string; count: number; value: number }[];
    openValue: number;
    openCount: number;
    wonValue: number;
  };
}

export interface WorkloadCell {
  count: number;
  points?: number;
  hours?: number;
  noEstimate?: number;
  load?: number;
  over?: boolean;
  near?: boolean;
}

export interface WorkloadPerson {
  id: string | null;
  name: string;
  type: string;
  assigned?: number;
  capacity?: number | null;
  overdue?: number | WorkloadCell;
  total?: {
    count?: number;
    points?: number;
    hours?: number;
    noEstimate?: number;
    load?: number;
    overAnyWeek?: boolean;
  };
}

export interface WorkloadData {
  from?: string;
  weeks?: number;
  unit?: "points" | "hours";
  people?: WorkloadPerson[];
  summary?: {
    totalTasks?: number;
    overloaded?: number;
  };
}

export interface AgentInboxItem {
  id: string;
  name: string;
  description?: string | null;
  address?: string | null;
  approvalMode?: "always" | "external" | "never";
  status?: "active" | "paused";
  pendingApprovals?: number;
  paused?: boolean;
}

export interface TeamAgentItem {
  userId: string;
  name: string;
  email?: string;
  title?: string | null;
  disabled?: boolean;
  paused?: boolean;
  inbox?: { id?: string; address?: string | null } | null;
  avatar?: string | null;
  avatarUrl?: string | null;
}

export interface AiControlItem {
  id: string;
  kind: string;
  name: string;
  subtitle: string;
  owner: string | null;
  scope: string;
  lastActionAt: string | null;
  createdAt: string;
  active: boolean;
  pauseMode: "toggle" | "revoke";
  href: string;
}

export interface AiControlSummary {
  items: AiControlItem[];
  counts: {
    total: number;
    active: number;
    paused: number;
    agents: number;
    keysAndOauth: number;
    flowsAndRules: number;
    triggers: number;
    aiRoutines: number;
    webhooks: number;
  };
  canManage: boolean;
}

export interface AiTrustState {
  enabled: boolean;
  on?: boolean;
  provider?: string | null;
  region?: string | null;
  canManage?: boolean;
  canChange?: boolean;
  providers?: { use?: string; name?: string; region?: string }[];
}

export function normalizeAiTrustState(raw: AiTrustState | null | undefined): AiTrustState | undefined {
  if (!raw) return undefined;
  const active = raw.providers?.[0];
  return {
    ...raw,
    enabled: typeof raw.on === "boolean" ? raw.on : !!raw.enabled,
    canManage: typeof raw.canChange === "boolean" ? raw.canChange : raw.canManage,
    provider: raw.provider ?? active?.name ?? null,
    region: raw.region ?? active?.region ?? null,
  };
}

export interface TemplateItem {
  id: string;
  kind: "project" | "task" | "doc";
  name: string;
  description?: string | null;
  category?: string | null;
  builtIn?: boolean;
}

export interface LinkLibraryItem {
  id: string;
  url: string;
  title: string;
  note?: string | null;
  tags: string[];
  clipped?: boolean;
  docId?: string | null;
  createdAt: string;
}

export interface SocialLibraryItem {
  id: string;
  kind: "image" | "caption" | "hashtags";
  name: string;
  body?: string | null;
  imageUrl?: string | null;
  campaign?: string | null;
  createdAt: string;
}

export interface SocialAnalyticsRow {
  postId: string;
  accountId: string;
  app: string;
  label: string;
  text: string;
  url: string | null;
  sentAt: string;
  reach: number | null;
  engagement: number | null;
  clicks: number | null;
}

export interface SocialAnalyticsData {
  range?: number | string;
  rows?: SocialAnalyticsRow[];
  sent?: number;
  syncedAt?: string | null;
  stale?: boolean;
  accounts?: { accountId: string; app: string; label: string; supported: boolean }[];
}

export interface TeamMemberRow {
  userId: string;
  name: string | null;
  email: string;
  role: string;
  title?: string | null;
  licenceTier?: string | null;
}

export interface TeamInviteRow {
  id: string;
  email: string;
  role: string;
  status?: string;
  expiresAt?: string;
  needsConfirm?: boolean;
}

export interface TeamOverview {
  members: TeamMemberRow[];
  invites: TeamInviteRow[];
  seats?: { used: number; limit: number | null };
  agentMembers?: TeamAgentItem[];
}

export interface AppConnectionAccount {
  id: string;
  provider: string;
  label?: string | null;
  email?: string | null;
  status: string;
  lastError?: string | null;
}

export interface DomainRecordCheck {
  id: string;
  status: "pass" | "warn" | "fail" | "error" | "pending";
  found?: string[];
  message?: string;
}

export interface DomainItem {
  id: string;
  name: string;
  domain?: string;
  status: string;
  verified?: boolean;
  mxVerified?: boolean;
  spfVerified?: boolean;
  dkimVerified?: boolean;
  records?: { id?: string; type: string; host: string; value: string; ok?: boolean }[];
  lastCheck?: { checkedAt?: string; verified?: boolean; records?: DomainRecordCheck[] } | null;
}

export interface WorkspacePolicy {
  mfaScope: "off" | "admins" | "all";
  requirePasskey: boolean;
  mfaGraceDays: number;
  sessionMaxHours: number;
  allowGuestInvites: "admins" | "members" | "off";
  allowPublicShares: boolean;
  allowPersonalMailConnect: boolean;
}

export interface AdminOverviewData {
  counts?: {
    members?: number;
    teamMailboxes?: number;
    personalMailboxes?: number;
    domains?: number;
    openTasks?: number;
    activeDelegations?: number;
  };
  membersCount?: number;
  mailboxesCount?: number;
  domainsCount?: number;
  openTasksCount?: number;
  offboardingCount?: number;
  activeSessionsCount?: number;
  delegationsCount?: number;
}

export interface WorkspaceDelegation {
  mailboxId: string;
  mailboxAddress?: string;
  delegateUserId: string;
  delegateEmail?: string | null;
  delegateName?: string | null;
  level?: string;
  userId?: string;
  userEmail?: string;
  userName?: string | null;
  role?: string;
}

export interface SsoProviderSummary {
  id: string;
  name: string;
  vendor: string;
  protocol: string;
  enabled: boolean;
  enforced: boolean;
  domains: string[];
}

export interface ScimTokenSummary {
  id: string;
  name: string;
  prefix?: string;
  tokenPrefix?: string;
  createdAt: string;
  expiresAt?: string | null;
  revokedAt?: string | null;
}

export interface Auth0MfaMethod {
  id: string;
  type: string;
  name?: string | null;
  createdAt?: string | null;
}

export interface Auth0MfaStatusResponse {
  enrolled: boolean;
  methods: Auth0MfaMethod[];
  sessionMfaVerified: boolean;
  stepUpFresh: boolean;
  managedByProvider?: boolean;
}

export interface AccountSessionItem {
  id: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt: string;
  updatedAt: string;
  current: boolean;
}

export interface PasskeyItem {
  id: string;
  name: string;
  device?: string | null;
  deviceType?: string | null;
  backedUp?: boolean;
  createdAt: string;
  lastUsedAt?: string | null;
}

/**
 * Filters tasks by Team Space using projects whose `unitId` matches `spaceId`.
 * Never send `unitId` as a query param to `GET /api/tasks` because unknownTaskParams rejects it with 400.
 */
export function filterTasksBySpace(
  tasks: readonly Task[],
  projects: readonly ProjectWithMeta[],
  spaceId: string | null,
): Task[] {
  if (!spaceId) return [...tasks];
  const projectIds = new Set(projects.filter((p) => p.unitId === spaceId).map((p) => p.id));
  return tasks.filter((t) => !!t.projectId && projectIds.has(t.projectId));
}

export function formatDurationHours(seconds: number): string {
  const totalMins = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (!h) return `${m}m`;
  if (!m) return `${h}h`;
  return `${h}h ${m}m`;
}
