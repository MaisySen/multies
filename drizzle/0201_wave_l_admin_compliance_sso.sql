-- Wave L (MPLAT-9 TEAM4 + MPLAT-10 PRIV1b/c + MPLAT-11 Enterprise SSO & SCIM):
-- Separate normalized tables so core Better Auth tables stay untouched and pre-0182 compatibility holds.

CREATE TABLE IF NOT EXISTS `org_security_policies` (
  `org_id` text PRIMARY KEY NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `mfa_scope` text NOT NULL DEFAULT 'off',
  `require_passkey` integer NOT NULL DEFAULT 0,
  `mfa_grace_days` integer NOT NULL DEFAULT 7,
  `mfa_enforced_at` integer,
  `session_max_hours` integer NOT NULL DEFAULT 720,
  `allow_guest_invites` text NOT NULL DEFAULT 'admins',
  `allow_public_shares` integer NOT NULL DEFAULT 1,
  `allow_personal_mail_connect` integer NOT NULL DEFAULT 1,
  `retention_days_tasks` integer,
  `retention_days_docs` integer,
  `retention_days_chat` integer,
  `updated_by` text,
  `updated_at` integer NOT NULL
);

CREATE TABLE IF NOT EXISTS `org_invite_extras` (
  `invitation_id` text PRIMARY KEY NOT NULL REFERENCES `invitations`(`id`) ON DELETE CASCADE,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `licence_tier` text,
  `unit_ids_json` text NOT NULL DEFAULT '[]',
  `manager_user_id` text,
  `start_date` text,
  `onboarding_template_id` text,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `org_invite_extras_org_idx` ON `org_invite_extras` (`org_id`);

CREATE TABLE IF NOT EXISTS `org_offboarding_logs` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `target_user_id` text NOT NULL,
  `target_email` text NOT NULL,
  `target_name` text NOT NULL DEFAULT '',
  `actor_user_id` text NOT NULL,
  `actor_email` text NOT NULL DEFAULT '',
  `transfer_to_user_id` text,
  `tasks_transferred` integer NOT NULL DEFAULT 0,
  `deals_transferred` integer NOT NULL DEFAULT 0,
  `sessions_revoked` integer NOT NULL DEFAULT 0,
  `units_removed` integer NOT NULL DEFAULT 0,
  `orphan_mailboxes` integer NOT NULL DEFAULT 0,
  `under_legal_hold` integer NOT NULL DEFAULT 0,
  `reason` text,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `org_offboarding_logs_org_idx` ON `org_offboarding_logs` (`org_id`, `created_at`);

CREATE TABLE IF NOT EXISTS `mailbox_delegation_meta` (
  `mailbox_id` text NOT NULL REFERENCES `mailboxes`(`id`) ON DELETE CASCADE,
  `user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE CASCADE,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `expires_at` integer,
  `note` text,
  `updated_at` integer NOT NULL,
  PRIMARY KEY (`mailbox_id`, `user_id`)
);
CREATE INDEX IF NOT EXISTS `mailbox_delegation_meta_org_idx` ON `mailbox_delegation_meta` (`org_id`, `expires_at`);

CREATE TABLE IF NOT EXISTS `compliance_searches` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `actor_user_id` text NOT NULL,
  `actor_email` text NOT NULL,
  `reason` text NOT NULL,
  `matter_ref` text,
  `query_text` text NOT NULL,
  `scopes_json` text NOT NULL DEFAULT '["mail","tasks","docs","chat"]',
  `include_personal` integer NOT NULL DEFAULT 0,
  `result_count` integer NOT NULL DEFAULT 0,
  `affected_mailbox_ids_json` text NOT NULL DEFAULT '[]',
  `notified_owners_json` text NOT NULL DEFAULT '[]',
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `compliance_searches_org_idx` ON `compliance_searches` (`org_id`, `created_at`);

CREATE TABLE IF NOT EXISTS `org_sso_providers` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `vendor` text NOT NULL DEFAULT 'custom',
  `protocol` text NOT NULL DEFAULT 'oidc',
  `name` text NOT NULL,
  `enabled` integer NOT NULL DEFAULT 0,
  `enforced` integer NOT NULL DEFAULT 0,
  `domains_json` text NOT NULL DEFAULT '[]',
  `issuer_url` text,
  `client_id` text,
  `client_secret_enc` text,
  `authorization_url` text,
  `token_url` text,
  `userinfo_url` text,
  `saml_sso_url` text,
  `saml_entity_id` text,
  `saml_cert_pem` text,
  `jit_provisioning` integer NOT NULL DEFAULT 1,
  `default_role` text NOT NULL DEFAULT 'member',
  `default_licence_tier` text NOT NULL DEFAULT 'standard',
  `created_by` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `org_sso_providers_org_idx` ON `org_sso_providers` (`org_id`);

CREATE TABLE IF NOT EXISTS `org_sso_domains` (
  `domain` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `provider_id` text NOT NULL REFERENCES `org_sso_providers`(`id`) ON DELETE CASCADE,
  `verified` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `org_sso_domains_org_idx` ON `org_sso_domains` (`org_id`);
CREATE INDEX IF NOT EXISTS `org_sso_domains_provider_idx` ON `org_sso_domains` (`provider_id`);

CREATE TABLE IF NOT EXISTS `org_scim_tokens` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `name` text NOT NULL,
  `token_prefix` text NOT NULL,
  `token_hash` text NOT NULL,
  `last_used_at` integer,
  `expires_at` integer,
  `revoked_at` integer,
  `created_by` text,
  `created_at` integer NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS `org_scim_tokens_hash_uq` ON `org_scim_tokens` (`token_hash`);
CREATE INDEX IF NOT EXISTS `org_scim_tokens_org_idx` ON `org_scim_tokens` (`org_id`);

CREATE TABLE IF NOT EXISTS `org_scim_mappings` (
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `resource_type` text NOT NULL,
  `external_id` text NOT NULL,
  `internal_id` text NOT NULL,
  `active` integer NOT NULL DEFAULT 1,
  `synced_at` integer NOT NULL,
  PRIMARY KEY (`org_id`, `resource_type`, `external_id`)
);
CREATE INDEX IF NOT EXISTS `org_scim_mappings_internal_idx` ON `org_scim_mappings` (`org_id`, `resource_type`, `internal_id`);
