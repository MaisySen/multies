CREATE TABLE IF NOT EXISTS `app_feedback` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL,
  `user_id` text NOT NULL,
  `user_email` text NOT NULL,
  `user_name` text,
  `kind` text NOT NULL DEFAULT 'feedback',
  `rating` integer,
  `message` text NOT NULL,
  `page_path` text,
  `platform` text NOT NULL DEFAULT 'web',
  `app_version` text,
  `status` text NOT NULL DEFAULT 'new',
  `operator_note` text,
  `reviewed_by` text,
  `reviewed_at` integer,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `app_feedback_status_created_idx` ON `app_feedback` (`status`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `app_feedback_org_created_idx` ON `app_feedback` (`org_id`, `created_at`);
