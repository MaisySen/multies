CREATE TABLE IF NOT EXISTS `meeting_room_lobby` (
  `id` text PRIMARY KEY NOT NULL,
  `room_id` text NOT NULL REFERENCES `meeting_rooms`(`id`) ON DELETE CASCADE,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE CASCADE,
  `guest_name` text NOT NULL,
  `status` text NOT NULL DEFAULT 'pending',
  `created_at` integer NOT NULL,
  `decided_by` text,
  `decided_at` integer,
  `room_key` text
);
CREATE INDEX IF NOT EXISTS `meeting_room_lobby_room_idx` ON `meeting_room_lobby` (`room_id`, `status`);
