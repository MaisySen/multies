-- Wave K (MPLAT-7 TEAM2 + MPLAT-8 TEAM3): Team Spaces, shared team mailboxes,
-- fixed-link meeting rooms, space links on channels/drive/projects/goals, and leave approvals.

CREATE TABLE IF NOT EXISTS `meeting_rooms` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `unit_id` text REFERENCES `org_units`(`id`) ON DELETE SET NULL,
  `slug` text NOT NULL,
  `title` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `room_name` text NOT NULL,
  `guest_lobby` integer NOT NULL DEFAULT 1,
  `active` integer NOT NULL DEFAULT 1,
  `created_by` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS `meeting_rooms_org_slug_uq` ON `meeting_rooms` (`org_id`, `slug`);
CREATE INDEX IF NOT EXISTS `meeting_rooms_org_unit_idx` ON `meeting_rooms` (`org_id`, `unit_id`);

CREATE TABLE IF NOT EXISTS `org_unit_mailboxes` (
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `unit_id` text NOT NULL REFERENCES `org_units`(`id`) ON DELETE CASCADE,
  `mailbox_id` text NOT NULL REFERENCES `mailboxes`(`id`) ON DELETE CASCADE,
  `granted_by` text,
  `created_at` integer NOT NULL,
  PRIMARY KEY (`unit_id`, `mailbox_id`)
);
CREATE INDEX IF NOT EXISTS `org_unit_mailboxes_org_unit_idx` ON `org_unit_mailboxes` (`org_id`, `unit_id`, `mailbox_id`);
CREATE INDEX IF NOT EXISTS `org_unit_mailboxes_org_mb_idx` ON `org_unit_mailboxes` (`org_id`, `mailbox_id`);

ALTER TABLE `chat_channels` ADD COLUMN `unit_id` text;
CREATE INDEX IF NOT EXISTS `chat_channels_org_unit_idx` ON `chat_channels` (`org_id`, `unit_id`) WHERE `unit_id` IS NOT NULL;

ALTER TABLE `drive_items` ADD COLUMN `unit_id` text;
CREATE INDEX IF NOT EXISTS `drive_items_org_unit_idx` ON `drive_items` (`org_id`, `space`, `unit_id`, `parent_id`);

ALTER TABLE `projects` ADD COLUMN `unit_id` text;
CREATE INDEX IF NOT EXISTS `projects_org_unit_idx` ON `projects` (`org_id`, `unit_id`);

ALTER TABLE `goals` ADD COLUMN `unit_id` text;
CREATE INDEX IF NOT EXISTS `goals_org_unit_idx` ON `goals` (`org_id`, `unit_id`);

ALTER TABLE `staff_away` ADD COLUMN `kind` text NOT NULL DEFAULT 'annual';
ALTER TABLE `staff_away` ADD COLUMN `status` text NOT NULL DEFAULT 'approved';
ALTER TABLE `staff_away` ADD COLUMN `decided_by` text;
ALTER TABLE `staff_away` ADD COLUMN `decided_at` integer;
ALTER TABLE `staff_away` ADD COLUMN `reject_reason` text;
CREATE INDEX IF NOT EXISTS `staff_away_org_status_idx` ON `staff_away` (`org_id`, `status`, `start_date`);
