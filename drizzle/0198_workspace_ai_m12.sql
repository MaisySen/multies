-- Module 12 Workspace AI, agent skills, grounded retrieval and safe actions (additive only).
ALTER TABLE `ask_threads` ADD COLUMN `skill_id` text;
--> statement-breakpoint
ALTER TABLE `ask_threads` ADD COLUMN `skill_version` integer;
--> statement-breakpoint
ALTER TABLE `ask_threads` ADD COLUMN `about_ref` text;
--> statement-breakpoint
ALTER TABLE `ask_threads` ADD COLUMN `memory_consent` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `ask_threads` ADD COLUMN `summary` text;
--> statement-breakpoint
ALTER TABLE `ask_threads` ADD COLUMN `last_provider` text;
--> statement-breakpoint
ALTER TABLE `ask_threads` ADD COLUMN `last_model` text;
--> statement-breakpoint
ALTER TABLE `ask_threads` ADD COLUMN `archived_at` integer;
--> statement-breakpoint
ALTER TABLE `teamai_memory` ADD COLUMN `scope` text DEFAULT 'workspace' NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_memory` ADD COLUMN `owner_user_id` text;
--> statement-breakpoint
ALTER TABLE `teamai_memory` ADD COLUMN `source_type` text;
--> statement-breakpoint
ALTER TABLE `teamai_memory` ADD COLUMN `source_id` text;
--> statement-breakpoint
ALTER TABLE `teamai_memory` ADD COLUMN `source_title` text;
--> statement-breakpoint
ALTER TABLE `teamai_memory` ADD COLUMN `expires_at` integer;
--> statement-breakpoint
ALTER TABLE `teamai_instructions` ADD COLUMN `version` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_instructions` ADD COLUMN `description` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_instructions` ADD COLUMN `allowed_tools` text DEFAULT '["read"]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_instructions` ADD COLUMN `default_scope` text;
--> statement-breakpoint
ALTER TABLE `teamai_instructions` ADD COLUMN `require_approval` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_instructions` ADD COLUMN `archived_at` integer;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `owner_user_id` text;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `budget_daily_units` integer DEFAULT 200 NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `max_tool_calls` integer DEFAULT 6 NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `stop_conditions` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `recipients` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `review_mode` text DEFAULT 'review_queue' NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `allowed_tools` text DEFAULT '["read"]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `consecutive_failures` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_routines` ADD COLUMN `paused_reason` text;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `provider` text;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `model` text;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `fallback_reason` text;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `tokens_in` integer;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `tokens_out` integer;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `units` integer;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `tool_trace` text;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `sources` text;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `review_status` text DEFAULT 'not_needed' NOT NULL;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `reviewed_by` text;
--> statement-breakpoint
ALTER TABLE `teamai_runs` ADD COLUMN `reviewed_at` integer;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `ai_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL REFERENCES `ask_threads`(`id`) ON DELETE CASCADE,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`seq` integer NOT NULL,
	`role` text NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`tool_calls` text,
	`tool_call_id` text,
	`tool_name` text,
	`sources` text DEFAULT '[]' NOT NULL,
	`provider` text,
	`model` text,
	`fallback` text,
	`usage` text,
	`status` text DEFAULT 'answered' NOT NULL,
	`trace_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ai_messages_thread_seq_idx` ON `ai_messages` (`thread_id`,`seq`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ai_messages_org_user_idx` ON `ai_messages` (`org_id`,`user_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `ai_skill_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`skill_id` text NOT NULL REFERENCES `teamai_instructions`(`id`) ON DELETE CASCADE,
	`version` integer NOT NULL,
	`name` text NOT NULL,
	`body` text NOT NULL,
	`allowed_tools` text DEFAULT '["read"]' NOT NULL,
	`changelog` text,
	`created_by` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `ai_skill_versions_skill_ver_uq` ON `ai_skill_versions` (`skill_id`,`version`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `ai_skill_evals` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`skill_id` text NOT NULL REFERENCES `teamai_instructions`(`id`) ON DELETE CASCADE,
	`name` text NOT NULL,
	`prompt` text NOT NULL,
	`assertions` text DEFAULT '{}' NOT NULL,
	`last_run_at` integer,
	`last_passed` integer,
	`last_report` text,
	`created_by` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ai_skill_evals_org_skill_idx` ON `ai_skill_evals` (`org_id`,`skill_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `ai_action_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`thread_id` text,
	`message_id` text,
	`run_id` text,
	`actor_user_id` text NOT NULL,
	`agent_identity` text NOT NULL,
	`tool_name` text NOT NULL,
	`impact_tier` text NOT NULL,
	`target_type` text,
	`target_id` text,
	`title` text NOT NULL,
	`preview` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`receipt` text,
	`audit_log_id` text,
	`expires_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ai_action_proposals_actor_idx` ON `ai_action_proposals` (`org_id`,`actor_user_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ai_action_proposals_msg_idx` ON `ai_action_proposals` (`message_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `ai_action_proposals_run_idx` ON `ai_action_proposals` (`run_id`);
