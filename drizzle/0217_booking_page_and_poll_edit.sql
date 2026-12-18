ALTER TABLE scheduling_pages ADD COLUMN removed_at integer;
--> statement-breakpoint
DROP INDEX scheduling_pages_user_uq;
--> statement-breakpoint
CREATE UNIQUE INDEX scheduling_pages_user_uq ON scheduling_pages (org_id, user_id) WHERE removed_at IS NULL;
--> statement-breakpoint
ALTER TABLE time_polls ADD COLUMN edit_revision integer DEFAULT 0 NOT NULL;
