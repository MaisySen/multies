-- Wave 3: idempotent table row inserts, table stage requirements, and routine parameter knobs.
ALTER TABLE `table_rows` ADD COLUMN `intent_id` text;
CREATE UNIQUE INDEX IF NOT EXISTS `table_rows_intent_uq` ON `table_rows` (`org_id`, `doc_id`, `intent_id`) WHERE `intent_id` IS NOT NULL;
ALTER TABLE `doc_tables` ADD COLUMN `stage_requirements_json` text;
ALTER TABLE `teamai_routines` ADD COLUMN `knobs_json` text NOT NULL DEFAULT '[]';
