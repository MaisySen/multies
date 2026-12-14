-- CRM Leads v2 (Privyr C1-C9 / I1-I11): phone-first nullable email contacts rebuild,
-- deterministic dedupe, assignment rules + duty/escalation, immutable consent ledger,
-- canonical timeline, groups, custom fields, lead stages, and async conversation linkage.

CREATE TABLE `contacts_new` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL,
  `company_id` text,
  `name` text DEFAULT '' NOT NULL,
  `email` text,
  `phone` text,
  `phone_e164` text,
  `whatsapp_id` text,
  `title` text,
  `notes` text DEFAULT '' NOT NULL,
  `source` text DEFAULT 'mail' NOT NULL,
  `owner_user_id` text,
  `subteam_id` text,
  `lead_state` text DEFAULT 'ASSIGNED' NOT NULL,
  `lead_status` text DEFAULT 'new' NOT NULL,
  `canonical_contact_id` text,
  `lead_source` text,
  `lead_source_ref` text,
  `assigned_at` integer,
  `first_response_at` integer,
  `follow_up_at` integer,
  `last_viewed_content_at` integer,
  `message_count` integer DEFAULT 0 NOT NULL,
  `first_contact_at` integer,
  `last_contact_at` integer,
  `created_by_type` text DEFAULT 'member' NOT NULL,
  `created_by_id` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `version` integer DEFAULT 1 NOT NULL,
  `deleted_at` integer,
  FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);

INSERT INTO `contacts_new` (
  `id`, `org_id`, `company_id`, `name`, `email`, `phone`, `title`, `notes`,
  `source`, `owner_user_id`, `message_count`, `first_contact_at`, `last_contact_at`,
  `created_by_type`, `created_by_id`, `created_at`, `updated_at`, `version`, `deleted_at`
)
SELECT
  `id`, `org_id`, `company_id`, `name`, `email`, `phone`, `title`, `notes`,
  `source`, `owner_user_id`, `message_count`, `first_contact_at`, `last_contact_at`,
  `created_by_type`, `created_by_id`, `created_at`, `updated_at`, `version`, `deleted_at`
FROM `contacts`;

DROP TABLE `contacts`;
ALTER TABLE `contacts_new` RENAME TO `contacts`;

CREATE UNIQUE INDEX `contacts_org_email_uq`
  ON `contacts` (`org_id`, `email`)
  WHERE `deleted_at` IS NULL
    AND `email` IS NOT NULL
    AND `email` <> ''
    AND (`canonical_contact_id` IS NULL OR `canonical_contact_id` = `id`);

CREATE UNIQUE INDEX `contacts_org_phone_e164_uq`
  ON `contacts` (`org_id`, `phone_e164`)
  WHERE `deleted_at` IS NULL
    AND `phone_e164` IS NOT NULL
    AND `phone_e164` <> ''
    AND (`canonical_contact_id` IS NULL OR `canonical_contact_id` = `id`);

CREATE INDEX `contacts_org_last_idx` ON `contacts` (`org_id`, `last_contact_at`);
CREATE INDEX `contacts_company_idx` ON `contacts` (`company_id`) WHERE `company_id` IS NOT NULL;
CREATE INDEX `contacts_org_recent_live_idx` ON `contacts` (`org_id`, coalesce(`last_contact_at`, `updated_at`)) WHERE `deleted_at` IS NULL;
CREATE INDEX `contacts_org_lead_state_idx` ON `contacts` (`org_id`, `lead_state`, `assigned_at`) WHERE `deleted_at` IS NULL;
CREATE INDEX `contacts_org_owner_idx` ON `contacts` (`org_id`, `owner_user_id`) WHERE `owner_user_id` IS NOT NULL;
CREATE INDEX `contacts_org_kept_email_idx` ON `contacts` (`org_id`, lower(`email`)) WHERE `source` <> 'mail';

ALTER TABLE `msg_conversations` ADD COLUMN `contact_id` text;
CREATE INDEX IF NOT EXISTS `msg_conversations_contact_idx`
  ON `msg_conversations` (`org_id`, `contact_id`)
  WHERE `contact_id` IS NOT NULL;

CREATE TABLE IF NOT EXISTS `lead_events` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `source` text NOT NULL,
  `external_event_id` text NOT NULL,
  `contact_id` text,
  `canonical_contact_id` text,
  `payload_json` text NOT NULL DEFAULT '{}',
  `status` text NOT NULL DEFAULT 'received',
  `received_at` integer NOT NULL,
  `created_at` integer NOT NULL,
  UNIQUE(`org_id`, `source`, `external_event_id`)
);
CREATE INDEX IF NOT EXISTS `lead_events_org_idx` ON `lead_events` (`org_id`, `received_at`);

CREATE TABLE IF NOT EXISTS `lead_dedupe_outcomes` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `lead_event_id` text NOT NULL,
  `incoming_contact_id` text NOT NULL,
  `matched_contact_id` text,
  `outcome` text NOT NULL,
  `match_reason` text,
  `status` text NOT NULL DEFAULT 'open',
  `resolved_by` text,
  `resolved_at` integer,
  `resolution` text,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `lead_dedupe_org_status_idx` ON `lead_dedupe_outcomes` (`org_id`, `status`, `created_at`);

CREATE TABLE IF NOT EXISTS `member_duty_status` (
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `user_id` text NOT NULL,
  `on_duty` integer NOT NULL DEFAULT 1,
  `subteam_id` text,
  `timezone` text NOT NULL DEFAULT 'UTC',
  `working_hours_json` text,
  `updated_at` integer NOT NULL,
  PRIMARY KEY (`org_id`, `user_id`)
);

CREATE TABLE IF NOT EXISTS `lead_assignment_rules` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `name` text NOT NULL,
  `priority` integer NOT NULL DEFAULT 100,
  `enabled` integer NOT NULL DEFAULT 1,
  `conditions_json` text NOT NULL DEFAULT '{}',
  `strategy` text NOT NULL DEFAULT 'round_robin',
  `member_ids_json` text NOT NULL DEFAULT '[]',
  `weights_json` text NOT NULL DEFAULT '{}',
  `subteam_id` text,
  `escalation_minutes` integer,
  `escalation_user_id` text,
  `cursor_index` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `lead_assignment_rules_org_idx` ON `lead_assignment_rules` (`org_id`, `priority`);

CREATE TABLE IF NOT EXISTS `lead_assignments` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `contact_id` text NOT NULL,
  `rule_id` text,
  `assignee_user_id` text NOT NULL,
  `reason` text NOT NULL DEFAULT 'rule',
  `skipped_off_duty_json` text NOT NULL DEFAULT '[]',
  `escalated_from_user_id` text,
  `assigned_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `lead_assignments_org_contact_idx` ON `lead_assignments` (`org_id`, `contact_id`, `assigned_at`);

CREATE TABLE IF NOT EXISTS `contact_consents` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `contact_id` text NOT NULL,
  `channel` text NOT NULL,
  `status` text NOT NULL,
  `method` text NOT NULL,
  `source_ref` text,
  `supersedes_consent_id` text,
  `recorded_by` text NOT NULL,
  `recorded_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `contact_consents_lookup_idx` ON `contact_consents` (`org_id`, `contact_id`, `channel`, `recorded_at`);

CREATE TABLE IF NOT EXISTS `contact_timeline_events` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `contact_id` text NOT NULL,
  `kind` text NOT NULL,
  `title` text NOT NULL,
  `summary` text NOT NULL DEFAULT '',
  `metadata_json` text NOT NULL DEFAULT '{}',
  `actor_id` text,
  `occurred_at` integer NOT NULL,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `contact_timeline_events_idx` ON `contact_timeline_events` (`org_id`, `contact_id`, `occurred_at`);

CREATE TABLE IF NOT EXISTS `crm_groups` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `name` text NOT NULL,
  `color` text NOT NULL DEFAULT '#2563eb',
  `created_at` integer NOT NULL,
  UNIQUE(`org_id`, `name`)
);

CREATE TABLE IF NOT EXISTS `contact_groups` (
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `contact_id` text NOT NULL,
  `group_id` text NOT NULL REFERENCES `crm_groups`(`id`) ON DELETE cascade,
  `added_at` integer NOT NULL,
  PRIMARY KEY (`contact_id`, `group_id`)
);
CREATE INDEX IF NOT EXISTS `contact_groups_org_group_idx` ON `contact_groups` (`org_id`, `group_id`);

CREATE TABLE IF NOT EXISTS `crm_custom_fields` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `entity_type` text NOT NULL DEFAULT 'contact',
  `key` text NOT NULL,
  `label` text NOT NULL,
  `field_type` text NOT NULL DEFAULT 'text',
  `options_json` text NOT NULL DEFAULT '[]',
  `position` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL,
  UNIQUE(`org_id`, `entity_type`, `key`)
);

CREATE TABLE IF NOT EXISTS `crm_custom_values` (
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `field_id` text NOT NULL REFERENCES `crm_custom_fields`(`id`) ON DELETE cascade,
  `entity_id` text NOT NULL,
  `value_json` text NOT NULL DEFAULT '""',
  `updated_at` integer NOT NULL,
  PRIMARY KEY (`field_id`, `entity_id`)
);
CREATE INDEX IF NOT EXISTS `crm_custom_values_entity_idx` ON `crm_custom_values` (`org_id`, `entity_id`);

CREATE TABLE IF NOT EXISTS `crm_lead_stages` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `key` text NOT NULL,
  `label` text NOT NULL,
  `color` text NOT NULL DEFAULT '#64748b',
  `position` integer NOT NULL DEFAULT 0,
  `is_default` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL,
  UNIQUE(`org_id`, `key`)
);
