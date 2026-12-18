ALTER TABLE scheduling_pages ADD COLUMN questions text NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN answers text NOT NULL DEFAULT '[]';
