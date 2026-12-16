-- CRM Engagement v2 (Privyr C4/C5/I8/I10 + DocSend PDF heatmaps + AI SDR Co-Pilot):
-- sequences with pinned pause/resume, content library, tracked links & per-page dwell views,
-- idempotent outbound send ledger, sequential Power Dialer sessions, and AI draft approval queue.

CREATE TABLE IF NOT EXISTS `crm_sequences` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `name` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `status` text NOT NULL DEFAULT 'active',
  `stop_on_reply` integer NOT NULL DEFAULT 1,
  `timezone` text NOT NULL DEFAULT 'UTC',
  `business_hours_json` text,
  `steps_json` text NOT NULL DEFAULT '[]',
  `is_starter` integer NOT NULL DEFAULT 0,
  `created_by` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_sequences_org_idx` ON `crm_sequences` (`org_id`, `status`);

CREATE TABLE IF NOT EXISTS `crm_sequence_enrollments` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `sequence_id` text NOT NULL REFERENCES `crm_sequences`(`id`) ON DELETE cascade,
  `contact_id` text NOT NULL,
  `status` text NOT NULL DEFAULT 'active',
  `current_step_index` integer NOT NULL DEFAULT 0,
  `next_due_at` integer,
  `paused_at` integer,
  `remaining_ms_at_pause` integer,
  `stop_reason` text,
  `enrolled_by` text,
  `enrolled_at` integer NOT NULL,
  `completed_at` integer,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_seq_enroll_due_idx` ON `crm_sequence_enrollments` (`org_id`, `status`, `next_due_at`);
CREATE INDEX IF NOT EXISTS `crm_seq_enroll_contact_idx` ON `crm_sequence_enrollments` (`org_id`, `contact_id`, `status`);

CREATE TABLE IF NOT EXISTS `crm_content_folders` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `name` text NOT NULL,
  `kind` text NOT NULL DEFAULT 'all',
  `created_at` integer NOT NULL,
  UNIQUE(`org_id`, `name`)
);

CREATE TABLE IF NOT EXISTS `crm_message_templates` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `folder_id` text,
  `title` text NOT NULL,
  `channel` text NOT NULL DEFAULT 'whatsapp',
  `subject` text NOT NULL DEFAULT '',
  `body` text NOT NULL DEFAULT '',
  `use_count` integer NOT NULL DEFAULT 0,
  `created_by` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_msg_templates_org_idx` ON `crm_message_templates` (`org_id`, `channel`);

CREATE TABLE IF NOT EXISTS `crm_tracked_assets` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `folder_id` text,
  `kind` text NOT NULL DEFAULT 'pdf',
  `title` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `file_key` text,
  `file_name` text,
  `mime_type` text,
  `page_count` integer,
  `page_blocks_json` text,
  `external_url` text,
  `created_by` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_tracked_assets_org_idx` ON `crm_tracked_assets` (`org_id`, `kind`);

CREATE TABLE IF NOT EXISTS `crm_tracked_links` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `asset_id` text NOT NULL REFERENCES `crm_tracked_assets`(`id`) ON DELETE cascade,
  `contact_id` text NOT NULL,
  `token` text NOT NULL UNIQUE,
  `created_by` text,
  `view_count` integer NOT NULL DEFAULT 0,
  `total_dwell_ms` integer NOT NULL DEFAULT 0,
  `last_viewed_at` integer,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_tracked_links_contact_idx` ON `crm_tracked_links` (`org_id`, `contact_id`, `last_viewed_at`);

CREATE TABLE IF NOT EXISTS `crm_tracked_views` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `link_id` text NOT NULL REFERENCES `crm_tracked_links`(`id`) ON DELETE cascade,
  `asset_id` text NOT NULL,
  `contact_id` text NOT NULL,
  `session_id` text NOT NULL,
  `user_agent` text NOT NULL DEFAULT '',
  `is_bot` integer NOT NULL DEFAULT 0,
  `page_dwell_json` text NOT NULL DEFAULT '{}',
  `total_dwell_ms` integer NOT NULL DEFAULT 0,
  `started_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_tracked_views_link_idx` ON `crm_tracked_views` (`link_id`, `started_at`);

CREATE TABLE IF NOT EXISTS `crm_outbound_requests` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `request_id` text NOT NULL,
  `contact_id` text NOT NULL,
  `channel` text NOT NULL,
  `status` text NOT NULL DEFAULT 'sent',
  `recipient` text NOT NULL DEFAULT '',
  `subject` text NOT NULL DEFAULT '',
  `rendered_body` text NOT NULL DEFAULT '',
  `handoff_url` text,
  `provider_ref` text,
  `error` text,
  `sent_by` text NOT NULL,
  `created_at` integer NOT NULL,
  UNIQUE(`org_id`, `request_id`)
);
CREATE INDEX IF NOT EXISTS `crm_outbound_contact_idx` ON `crm_outbound_requests` (`org_id`, `contact_id`, `created_at`);

CREATE TABLE IF NOT EXISTS `crm_ai_drafts` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `contact_id` text NOT NULL,
  `channel` text NOT NULL DEFAULT 'whatsapp',
  `subject` text NOT NULL DEFAULT '',
  `body` text NOT NULL DEFAULT '',
  `suggested_asset_id` text,
  `suggested_slots_json` text NOT NULL DEFAULT '[]',
  `status` text NOT NULL DEFAULT 'pending',
  `source` text NOT NULL DEFAULT 'deterministic',
  `approved_by` text,
  `approved_at` integer,
  `outbound_request_id` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_ai_drafts_org_status_idx` ON `crm_ai_drafts` (`org_id`, `status`, `created_at`);

CREATE TABLE IF NOT EXISTS `crm_dialer_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `user_id` text NOT NULL,
  `name` text NOT NULL DEFAULT 'Outreach queue',
  `channel` text NOT NULL DEFAULT 'call',
  `template_id` text,
  `contact_ids_json` text NOT NULL DEFAULT '[]',
  `current_index` integer NOT NULL DEFAULT 0,
  `outcomes_json` text NOT NULL DEFAULT '{}',
  `status` text NOT NULL DEFAULT 'active',
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_dialer_sessions_user_idx` ON `crm_dialer_sessions` (`org_id`, `user_id`, `status`);
