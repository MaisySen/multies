ALTER TABLE docs ADD COLUMN access_scope text NOT NULL DEFAULT 'org';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS doc_shares (
	doc_id text NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
	org_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
	user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	role text NOT NULL DEFAULT 'viewer',
	created_by text NOT NULL,
	created_at integer NOT NULL,
	PRIMARY KEY (doc_id, user_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS doc_shares_user_idx ON doc_shares (org_id, user_id);
--> statement-breakpoint
ALTER TABLE invoice_settings ADD COLUMN online_pay_enabled integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE invoice_settings ADD COLUMN stripe_account_id text;
--> statement-breakpoint
ALTER TABLE invoice_settings ADD COLUMN stripe_test_mode integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE invoice_payments ADD COLUMN checkout_session_id text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS invoice_payments_session_uq ON invoice_payments (checkout_session_id) WHERE checkout_session_id IS NOT NULL;
