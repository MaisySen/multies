-- Forms Engine v2: 36-block canonical definition, draft/published versions,
-- durable 5-step webhook delivery log, field hesitation/error telemetry,
-- post-submit action graph, Stripe Connect (live/test), custom domains, and retention.

ALTER TABLE forms ADD COLUMN definition_v2 TEXT;
ALTER TABLE forms ADD COLUMN published_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE forms ADD COLUMN draft_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE forms ADD COLUMN retention_days INTEGER;
ALTER TABLE forms ADD COLUMN custom_domain TEXT;
ALTER TABLE forms ADD COLUMN locale TEXT NOT NULL DEFAULT 'en';
ALTER TABLE forms ADD COLUMN translations_json TEXT;
ALTER TABLE forms ADD COLUMN actions_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE forms ADD COLUMN webhook_headers_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE forms ADD COLUMN webhook_signing_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE forms ADD COLUMN webhook_failure_notified_at INTEGER;
ALTER TABLE forms ADD COLUMN stripe_account_id TEXT;
ALTER TABLE forms ADD COLUMN stripe_test_mode INTEGER NOT NULL DEFAULT 0;
ALTER TABLE forms ADD COLUMN webmcp_enabled INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS forms_custom_domain_idx
  ON forms (custom_domain)
  WHERE custom_domain IS NOT NULL;

CREATE TABLE IF NOT EXISTS form_versions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  definition_json TEXT NOT NULL,
  created_by_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(form_id, version)
);
CREATE INDEX IF NOT EXISTS form_versions_form_idx ON form_versions (form_id, version);
CREATE INDEX IF NOT EXISTS form_versions_org_idx ON form_versions (org_id, created_at);

CREATE TABLE IF NOT EXISTS form_webhook_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  http_status INTEGER,
  duration_ms INTEGER,
  request_id TEXT NOT NULL,
  response_snippet TEXT,
  next_retry_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS form_webhook_events_form_idx ON form_webhook_events (form_id, created_at);
CREATE INDEX IF NOT EXISTS form_webhook_events_status_idx ON form_webhook_events (status, next_retry_at);

CREATE TABLE IF NOT EXISTS form_field_errors (
  form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  field_id TEXT NOT NULL,
  error_count INTEGER NOT NULL DEFAULT 0,
  total_dwell_ms INTEGER NOT NULL DEFAULT 0,
  samples INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (form_id, field_id)
);

ALTER TABLE form_submissions ADD COLUMN version INTEGER;
ALTER TABLE form_submissions ADD COLUMN variables_json TEXT;
ALTER TABLE form_submissions ADD COLUMN outcome_id TEXT;
ALTER TABLE form_submissions ADD COLUMN payment_status TEXT;
ALTER TABLE form_submissions ADD COLUMN payment_intent_id TEXT;
ALTER TABLE form_submissions ADD COLUMN payment_amount_cents INTEGER;
ALTER TABLE form_submissions ADD COLUMN payment_currency TEXT;
ALTER TABLE form_submissions ADD COLUMN duration_ms INTEGER;
ALTER TABLE form_submissions ADD COLUMN utm_json TEXT;
ALTER TABLE form_submissions ADD COLUMN pdf_token TEXT;
ALTER TABLE form_submissions ADD COLUMN deleted_at INTEGER;

CREATE INDEX IF NOT EXISTS form_submissions_deleted_idx
  ON form_submissions (org_id, form_id, deleted_at);
