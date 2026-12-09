-- 3-tier composed memory rollups (daily, weekly, profile) with workspace vs personal isolation.
CREATE TABLE IF NOT EXISTS `ai_memory_rollups` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL,
  `scope` text NOT NULL DEFAULT 'workspace',
  `user_id` text NOT NULL DEFAULT '',
  `tier` text NOT NULL,
  `period_key` text NOT NULL,
  `summary` text NOT NULL,
  `source_count` integer NOT NULL DEFAULT 0,
  `source_ids_json` text NOT NULL DEFAULT '[]',
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS `ai_memory_rollups_uq` ON `ai_memory_rollups` (`org_id`, `scope`, `user_id`, `tier`, `period_key`);
CREATE INDEX IF NOT EXISTS `ai_memory_rollups_org_idx` ON `ai_memory_rollups` (`org_id`, `scope`, `user_id`, `updated_at`);
