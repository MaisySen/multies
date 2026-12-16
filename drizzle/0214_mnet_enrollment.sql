ALTER TABLE mnet_devices ADD COLUMN capability text NOT NULL DEFAULT 'list';
--> statement-breakpoint
ALTER TABLE mnet_devices ADD COLUMN device_name text;
--> statement-breakpoint
CREATE TABLE mnet_enrollments (
 id text PRIMARY KEY NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 workspace_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 membership_id text REFERENCES members(id) ON DELETE SET NULL,
 device_key text NOT NULL, device_name text NOT NULL, platform text NOT NULL,
 status text NOT NULL, created_at integer NOT NULL, removed_at integer, removed_by text
);
--> statement-breakpoint
CREATE UNIQUE INDEX mnet_enrollment_active_uq ON mnet_enrollments(workspace_id, device_key) WHERE status = 'active';
--> statement-breakpoint
CREATE INDEX mnet_enrollment_owner_idx ON mnet_enrollments(user_id, workspace_id);
--> statement-breakpoint
CREATE INDEX mnet_enrollment_workspace_idx ON mnet_enrollments(workspace_id, status);
--> statement-breakpoint
CREATE TABLE mnet_add_codes (
 id text PRIMARY KEY NOT NULL,
 code_hash text NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 workspace_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 membership_id text REFERENCES members(id) ON DELETE SET NULL,
 expires_at integer NOT NULL, used_at integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX mnet_add_code_uq ON mnet_add_codes(code_hash);
--> statement-breakpoint
CREATE INDEX mnet_add_code_owner_idx ON mnet_add_codes(user_id, workspace_id);
