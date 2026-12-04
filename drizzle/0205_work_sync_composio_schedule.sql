-- Wave 4 (Work Sync overhaul): optional Composio OAuth account link and scheduled auto-sync interval.

ALTER TABLE `work_sync_connections` ADD `composio_account_id` text;
--> statement-breakpoint
ALTER TABLE `work_sync_connections` ADD `sync_interval_minutes` integer DEFAULT 0 NOT NULL;
