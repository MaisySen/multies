CREATE TABLE mnet_control_state (
 scope text NOT NULL, generation integer NOT NULL, epoch integer NOT NULL, write_id text NOT NULL, writer text NOT NULL,
 sha256 text NOT NULL, size integer NOT NULL, created_at integer NOT NULL, data text NOT NULL,
 PRIMARY KEY (scope, generation)
);
