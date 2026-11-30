-- Wave J: company structure (org_units), per-seat licences, and guest expiry (additive only).
CREATE TABLE IF NOT EXISTS `org_units` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `kind` text DEFAULT 'team' NOT NULL,
  `name` text NOT NULL,
  `slug` text NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `parent_id` text REFERENCES `org_units`(`id`) ON DELETE SET NULL,
  `lead_user_id` text REFERENCES `users`(`id`) ON DELETE SET NULL,
  `color` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `org_units_org_slug_uq` ON `org_units` (`org_id`, `slug`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `org_units_org_kind_idx` ON `org_units` (`org_id`, `kind`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `org_units_parent_idx` ON `org_units` (`parent_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `org_unit_members` (
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `unit_id` text NOT NULL REFERENCES `org_units`(`id`) ON DELETE CASCADE,
  `user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE CASCADE,
  `role` text DEFAULT 'member' NOT NULL,
  `joined_at` integer NOT NULL,
  PRIMARY KEY(`unit_id`, `user_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `org_unit_members_org_user_idx` ON `org_unit_members` (`org_id`, `user_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `org_licences` (
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `tier` text NOT NULL,
  `seat_limit` integer DEFAULT 0 NOT NULL,
  `updated_by` text,
  `updated_at` integer NOT NULL,
  PRIMARY KEY(`org_id`, `tier`)
);
--> statement-breakpoint
ALTER TABLE `members` ADD COLUMN `licence_tier` text DEFAULT 'standard' NOT NULL;
--> statement-breakpoint
ALTER TABLE `project_guests` ADD COLUMN `expires_at` integer;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_guests_org_expires_idx` ON `project_guests` (`org_id`, `expires_at`);
