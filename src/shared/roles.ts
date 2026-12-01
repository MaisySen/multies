/**
 * Shared workspace roles, permission matrix, and per-seat licence tiers.
 *
 * Seven workspace roles cover full leadership, delegated security and billing operations,
 * scoped team leadership, standard members, and workspace guest seats:
 *   owner -> admin -> security_admin / billing_admin -> team_lead -> member -> guest
 */

export const WORKSPACE_ROLES = [
  "owner",
  "admin",
  "billing_admin",
  "security_admin",
  "team_lead",
  "member",
  "guest",
] as const;

export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/** Roles that can be assigned on invitations or member updates (ownership moves only via transfer). */
export const INVITABLE_ROLES = [
  "admin",
  "billing_admin",
  "security_admin",
  "team_lead",
  "member",
  "guest",
] as const;

export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export const LICENCE_TIERS = ["free", "standard", "business", "enterprise"] as const;
export type LicenceTier = (typeof LICENCE_TIERS)[number];

export const LICENCE_TIER_META: Record<LicenceTier, { label: string; description: string }> = {
  free: {
    label: "Free",
    description: "Light collaborator access to tasks, docs, chat, and meetings.",
  },
  standard: {
    label: "Standard",
    description: "Full everyday workspace seat across mail, work, docs, chat, and CRM.",
  },
  business: {
    label: "Business",
    description: "Advanced approvals, custom fields, automations, and workload controls.",
  },
  enterprise: {
    label: "Enterprise",
    description: "Compliance hold, eDiscovery, SSO, SCIM, and security administration.",
  },
};

export const ROLE_ORDER: Record<WorkspaceRole, number> = {
  owner: 0,
  admin: 1,
  security_admin: 2,
  billing_admin: 3,
  team_lead: 4,
  member: 5,
  guest: 6,
};

export const ROLE_META: Record<
  WorkspaceRole,
  {
    label: string;
    description: string;
    privileged: boolean;
    fullAdmin: boolean;
    mailboxScoped: boolean;
  }
> = {
  owner: {
    label: "Owner",
    description: "Owns the workspace and billing. Manages everyone and opens team mailboxes.",
    privileged: true,
    fullAdmin: true,
    mailboxScoped: false,
  },
  admin: {
    label: "Admin",
    description: "Manages domains, mailboxes, people, structure, and settings. Opens every team mailbox.",
    privileged: true,
    fullAdmin: true,
    mailboxScoped: false,
  },
  billing_admin: {
    label: "Billing admin",
    description: "Manages billing, add-ons, invoices, and per-seat licences. Sees only granted mailboxes.",
    privileged: true,
    fullAdmin: false,
    mailboxScoped: true,
  },
  security_admin: {
    label: "Security admin",
    description: "Manages audit logs, archive holds, SSO enforcement, and workspace guests. Sees only granted mailboxes.",
    privileged: true,
    fullAdmin: false,
    mailboxScoped: true,
  },
  team_lead: {
    label: "Team lead",
    description: "Manages members in departments or teams they lead. Sees only granted mailboxes.",
    privileged: false,
    fullAdmin: false,
    mailboxScoped: true,
  },
  member: {
    label: "Member",
    description: "Collaborates across projects and docs, and uses the mailboxes granted to them.",
    privileged: false,
    fullAdmin: false,
    mailboxScoped: true,
  },
  guest: {
    label: "Guest",
    description: "External collaborator with access scoped to assigned items and mailboxes.",
    privileged: false,
    fullAdmin: false,
    mailboxScoped: true,
  },
};

export const WORKSPACE_PERMISSIONS = {
  "workspace.settings": ["owner", "admin"],
  "workspace.delete": ["owner"],
  "workspace.transfer": ["owner"],
  "team.invite": ["owner", "admin"],
  "team.manage_members": ["owner", "admin"],
  "team.manage_admins": ["owner"],
  "org.units.read": ["owner", "admin", "billing_admin", "security_admin", "team_lead", "member", "guest"],
  "org.units.manage": ["owner", "admin"],
  "org.units.manage_own": ["owner", "admin", "team_lead"],
  "guests.manage_workspace": ["owner", "admin", "security_admin"],
  "billing.read": ["owner", "admin", "billing_admin"],
  "billing.manage": ["owner", "billing_admin"],
  "licences.manage": ["owner", "admin", "billing_admin"],
  "security.audit.read": ["owner", "admin", "security_admin"],
  "security.audit.export": ["owner", "admin", "security_admin"],
  "security.sso.manage": ["owner", "security_admin"],
  "security.archive.manage": ["owner", "admin", "security_admin"],
  "admin.console.read": ["owner", "admin", "billing_admin", "security_admin"],
  "security.policies.manage": ["owner", "admin", "security_admin"],
  "security.sessions.manage": ["owner", "admin", "security_admin"],
  "security.compliance.search": ["owner", "security_admin"],
  "delegations.admin": ["owner", "admin", "security_admin"],
  "mail.team_all": ["owner", "admin"],
} as const satisfies Record<string, readonly WorkspaceRole[]>;

export type WorkspacePermission = keyof typeof WORKSPACE_PERMISSIONS;

export function isWorkspaceRole(v: unknown): v is WorkspaceRole {
  return typeof v === "string" && (WORKSPACE_ROLES as readonly string[]).includes(v);
}

export function isInvitableRole(v: unknown): v is InvitableRole {
  return typeof v === "string" && (INVITABLE_ROLES as readonly string[]).includes(v);
}

export function isLicenceTier(v: unknown): v is LicenceTier {
  return typeof v === "string" && (LICENCE_TIERS as readonly string[]).includes(v);
}

/** Full workspace administration (owner or admin): opens team mailboxes and manages workspace setup. */
export function isWorkspaceAdminRole(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Privileged roles that require workspace owner approval to assign and MFA enforcement when active. */
export function isPrivilegedRole(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "billing_admin" || role === "security_admin";
}

export function hasWorkspacePermission(role: string | null | undefined, perm: WorkspacePermission): boolean {
  if (!isWorkspaceRole(role)) return false;
  return (WORKSPACE_PERMISSIONS[perm] as readonly WorkspaceRole[]).includes(role);
}

export function permissionsForRole(role: string | null | undefined): WorkspacePermission[] {
  if (!isWorkspaceRole(role)) return [];
  return (Object.keys(WORKSPACE_PERMISSIONS) as WorkspacePermission[]).filter((p) => hasWorkspacePermission(role, p));
}
