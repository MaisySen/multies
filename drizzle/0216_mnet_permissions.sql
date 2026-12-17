ALTER TABLE mnet_enrollments ADD COLUMN sharing_rev integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE mnet_enrollments ADD COLUMN always_stop integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE mnet_enrollments ADD COLUMN always_copy text;
--> statement-breakpoint
ALTER TABLE mnet_enrollments ADD COLUMN always_paused integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE mnet_enrollments ADD COLUMN join_seen_at integer;
--> statement-breakpoint
ALTER TABLE mnet_enrollments ADD COLUMN joined_at integer;
--> statement-breakpoint
CREATE TABLE mnet_grants (
 id text PRIMARY KEY NOT NULL,
 enrollment_id text NOT NULL REFERENCES mnet_enrollments(id) ON DELETE CASCADE,
 kind text NOT NULL, target_id text NOT NULL DEFAULT '', level text NOT NULL,
 created_at integer NOT NULL, updated_at integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX mnet_grant_target_uq ON mnet_grants(enrollment_id, kind, target_id);
--> statement-breakpoint
CREATE INDEX mnet_grant_target_idx ON mnet_grants(target_id, kind);
--> statement-breakpoint
CREATE TABLE mnet_policies (
 workspace_id text PRIMARY KEY NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 always_allowed integer NOT NULL DEFAULT 1, fresh text NOT NULL DEFAULT 'none',
 updated_by text REFERENCES users(id) ON DELETE SET NULL, updated_at integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE mnet_sessions (
 id text PRIMARY KEY NOT NULL,
 workspace_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
 host_enrollment_id text NOT NULL REFERENCES mnet_enrollments(id) ON DELETE CASCADE,
 host_user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 viewer_enrollment_id text REFERENCES mnet_enrollments(id) ON DELETE SET NULL,
 viewer_user_id text REFERENCES users(id) ON DELETE SET NULL,
 viewer_name text, level text NOT NULL, unattended integer NOT NULL,
 started_at integer NOT NULL, ended_at integer, ended_by text, seen_at integer
);
--> statement-breakpoint
CREATE INDEX mnet_session_host_idx ON mnet_sessions(host_enrollment_id, started_at);
--> statement-breakpoint
CREATE INDEX mnet_session_owner_idx ON mnet_sessions(host_user_id, workspace_id, started_at);
--> statement-breakpoint
CREATE INDEX mnet_session_workspace_idx ON mnet_sessions(workspace_id);
--> statement-breakpoint
CREATE INDEX mnet_session_viewer_idx ON mnet_sessions(viewer_user_id);
--> statement-breakpoint
CREATE INDEX mnet_session_viewer_device_idx ON mnet_sessions(viewer_enrollment_id);
--> statement-breakpoint
CREATE INDEX mnet_session_started_idx ON mnet_sessions(started_at);
--> statement-breakpoint
UPDATE mnet_enrollments SET join_seen_at = created_at;
--> statement-breakpoint
INSERT INTO mnet_grants (id, enrollment_id, kind, target_id, level, created_at, updated_at)
 SELECT 'mgr_' || lower(hex(randomblob(8))), id, 'mine', '', 'control', created_at, created_at FROM mnet_enrollments WHERE status = 'active';
