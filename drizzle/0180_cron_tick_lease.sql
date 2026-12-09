-- Add only a scheduler-owned lock; existing rows, audits and feature flags are unchanged.
CREATE TABLE IF NOT EXISTS `scheduled_run_leases` (
  `name` TEXT PRIMARY KEY NOT NULL,
  `holder` TEXT NOT NULL,
  `expires_at` INTEGER NOT NULL CHECK (`expires_at` > 0)
) WITHOUT ROWID;
