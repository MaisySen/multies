import type { LicenceTier, WorkspaceRole } from "./roles";
import type { PlanId } from "./plans";

export type MfaScope = "off" | "admins" | "all";
export type GuestInvitePolicy = "admins" | "members" | "off";

export interface WorkspaceSecurityPolicy {
  orgId: string;
  mfaScope: MfaScope;
  requirePasskey: boolean;
  mfaGraceDays: number;
  mfaEnforcedAt: number | null;
  sessionMaxHours: number;
  allowGuestInvites: GuestInvitePolicy;
  allowPublicShares: boolean;
  allowPersonalMailConnect: boolean;
  retentionDaysTasks: number | null;
  retentionDaysDocs: number | null;
  retentionDaysChat: number | null;
  updatedBy: string | null;
  updatedAt: number | null;
}

export const DEFAULT_WORKSPACE_SECURITY_POLICY: Omit<WorkspaceSecurityPolicy, "orgId"> = {
  mfaScope: "off",
  requirePasskey: false,
  mfaGraceDays: 7,
  mfaEnforcedAt: null,
  sessionMaxHours: 720,
  allowGuestInvites: "admins",
  allowPublicShares: true,
  allowPersonalMailConnect: true,
  retentionDaysTasks: null,
  retentionDaysDocs: null,
  retentionDaysChat: null,
  updatedBy: null,
  updatedAt: null,
};

export interface AdminAuditPreview {
  id: string;
  action: string;
  actorEmail: string | null;
  targetType: string | null;
  targetId: string | null;
  createdAt: string;
}

export interface AdminOverview {
  organization: {
    id: string;
    name: string;
    slug: string;
    plan: string;
    effectivePlan: PlanId;
    requireSso: boolean;
    timezone: string;
    country: string;
  };
  counts: {
    members: number;
    pendingInvites: number;
    guests: number;
    units: number;
    domains: number;
    verifiedDomains: number;
    teamMailboxes: number;
    personalMailboxes: number;
    orphanMailboxes: number;
    activeDelegations: number;
    activeHolds: number;
    activeSessions: number;
    mfaEnrolledMembers: number;
    ssoProviders: number;
    enabledSsoProviders: number;
    scimTokens: number;
  };
  seats: {
    used: number;
    limit: number;
  };
  licences: {
    tier: LicenceTier;
    label: string;
    used: number;
    limit: number;
  }[];
  policy: WorkspaceSecurityPolicy;
  recentAudit: AdminAuditPreview[];
}

export interface UsageReport {
  generatedAt: string;
  totals: {
    members: number;
    mailboxes: number;
    storageBytes: number;
    messages: number;
    openTasks: number;
    docs: number;
  };
  mailboxes: {
    id: string;
    address: string;
    personal: boolean;
    quotaMb: number;
    usedBytes: number;
    messageCount: number;
  }[];
  members: {
    userId: string;
    name: string;
    email: string;
    role: WorkspaceRole;
    licenceTier: LicenceTier;
    twoFactorEnabled: boolean;
    lastActiveAt: string | null;
    openTasks: number;
    docsCreated: number;
  }[];
  monthlyCounters: {
    period: string;
    metric: string;
    count: number;
  }[];
}

export interface OffboardingReceipt {
  id: string;
  targetUserId: string;
  targetEmail: string;
  targetName: string;
  actorUserId: string;
  actorEmail: string;
  transferToUserId: string | null;
  tasksTransferred: number;
  dealsTransferred: number;
  sessionsRevoked: number;
  unitsRemoved: number;
  orphanMailboxes: number;
  underLegalHold: boolean;
  reason: string | null;
  createdAt: string;
}

export interface WorkspaceDelegationItem {
  mailboxId: string;
  mailboxAddress: string;
  ownerUserId: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  ownerActive: boolean;
  delegateUserId: string;
  delegateName: string;
  delegateEmail: string;
  level: "read" | "reply" | "send_as";
  createdAt: string;
  expiresAt: string | null;
  note: string | null;
}

export interface OrphanMailboxItem {
  mailboxId: string;
  address: string;
  displayName: string;
  formerOwnerUserId: string | null;
  status: string;
  usedBytes: number;
}

export type ComplianceScope = "mail" | "tasks" | "docs" | "chat" | "deals";
export const COMPLIANCE_SCOPES: ComplianceScope[] = ["mail", "tasks", "docs", "chat", "deals"];

export interface ComplianceSearchHit {
  id: string;
  scope: ComplianceScope;
  title: string;
  snippet: string;
  sourceLabel: string;
  personal: boolean;
  mailboxId?: string;
  createdAt: string;
  held?: boolean;
}

export interface ComplianceSearchRecord {
  id: string;
  actorUserId: string;
  actorEmail: string;
  reason: string;
  matterRef: string | null;
  queryText: string;
  scopes: ComplianceScope[];
  includePersonal: boolean;
  resultCount: number;
  affectedMailboxIds: string[];
  notifiedOwners: string[];
  createdAt: string;
}

export type SsoVendor = "microsoft" | "google" | "okta" | "custom";
export type SsoProtocol = "oidc" | "saml";

export const SSO_VENDOR_PRESETS: Record<
  SsoVendor,
  {
    label: string;
    protocol: SsoProtocol;
    issuerHint: string;
    authorizationUrl: string;
    tokenUrl: string;
    userinfoUrl: string;
  }
> = {
  microsoft: {
    label: "Microsoft Entra ID",
    protocol: "oidc",
    issuerHint: "https://login.microsoftonline.com/<tenant-id>/v2.0",
    authorizationUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    userinfoUrl: "https://graph.microsoft.com/oidc/userinfo",
  },
  google: {
    label: "Google Workspace",
    protocol: "oidc",
    issuerHint: "https://accounts.google.com",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
  },
  okta: {
    label: "Okta",
    protocol: "oidc",
    issuerHint: "https://your-domain.okta.com/oauth2/default",
    authorizationUrl: "https://your-domain.okta.com/oauth2/default/v1/authorize",
    tokenUrl: "https://your-domain.okta.com/oauth2/default/v1/token",
    userinfoUrl: "https://your-domain.okta.com/oauth2/default/v1/userinfo",
  },
  custom: {
    label: "Custom SAML 2.0 / OIDC",
    protocol: "saml",
    issuerHint: "https://idp.example.com",
    authorizationUrl: "",
    tokenUrl: "",
    userinfoUrl: "",
  },
};

export interface SsoProviderView {
  id: string;
  vendor: SsoVendor;
  protocol: SsoProtocol;
  name: string;
  enabled: boolean;
  enforced: boolean;
  domains: string[];
  issuerUrl: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  authorizationUrl: string | null;
  tokenUrl: string | null;
  userinfoUrl: string | null;
  samlSsoUrl: string | null;
  samlEntityId: string | null;
  hasSamlCert: boolean;
  jitProvisioning: boolean;
  defaultRole: string;
  defaultLicenceTier: string;
  oidcCallbackUrl: string;
  samlAcsUrl: string;
  samlMetadataUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScimTokenView {
  id: string;
  name: string;
  tokenPrefix: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface ScimMappingView {
  resourceType: "user" | "group";
  externalId: string;
  internalId: string;
  active: boolean;
  syncedAt: string;
}

export interface MemberMfaSummary {
  userId: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  twoFactorEnabled: boolean;
  passkeyCount: number;
  mfaSatisfied: boolean;
  activeSessions: number;
  lastActiveAt: string | null;
}

export interface WorkspaceSessionView {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  userRole: WorkspaceRole;
  loginMethod: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}
