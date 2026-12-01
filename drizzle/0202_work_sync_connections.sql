-- Wave P (Module 13): Direct ClickUp & Notion live API work sync connections and run history.

CREATE TABLE IF NOT EXISTS `work_sync_connections` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `provider` text NOT NULL,
  `name` text NOT NULL,
  `source_id` text NOT NULL,
  `target_project_id` text REFERENCES `projects`(`id`) ON DELETE SET NULL,
  `token_enc` text NOT NULL,
  `token_hint` text NOT NULL,
  `status` text NOT NULL DEFAULT 'active',
  `last_synced_at` integer,
  `last_error` text,
  `last_summary_json` text,
  `created_by` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `work_sync_connections_org_idx` ON `work_sync_connections` (`org_id`, `provider`);

CREATE TABLE IF NOT EXISTS `work_sync_runs` (
  `id` text PRIMARY KEY NOT NULL,
  `connection_id` text NOT NULL REFERENCES `work_sync_connections`(`id`) ON DELETE CASCADE,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `actor_user_id` text,
  `status` text NOT NULL,
  `fetched_count` integer NOT NULL DEFAULT 0,
  `created_count` integer NOT NULL DEFAULT 0,
  `updated_count` integer NOT NULL DEFAULT 0,
  `skipped_count` integer NOT NULL DEFAULT 0,
  `error_message` text,
  `started_at` integer NOT NULL,
  `finished_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `work_sync_runs_conn_idx` ON `work_sync_runs` (`connection_id`, `started_at`);
CREATE INDEX IF NOT EXISTS `work_sync_runs_org_idx` ON `work_sync_runs` (`org_id`, `started_at`);
