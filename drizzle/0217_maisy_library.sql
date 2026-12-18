-- The source message is the access boundary. Deleting a thread removes its private library entries.
CREATE TABLE `maisy_library` (
  `message_id` text PRIMARY KEY NOT NULL REFERENCES `ask_messages`(`id`) ON DELETE CASCADE,
  `favorite` integer NOT NULL DEFAULT 0,
  `revision` integer NOT NULL DEFAULT 1,
  `versions` text NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `maisy_handoffs` (
  `source_id` text PRIMARY KEY NOT NULL REFERENCES `ask_messages`(`id`) ON DELETE CASCADE,
  `result_id` text REFERENCES `ask_messages`(`id`) ON DELETE SET NULL,
  `status` text NOT NULL,
  `started_at` integer NOT NULL
);
