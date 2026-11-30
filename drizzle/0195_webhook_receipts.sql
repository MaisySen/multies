CREATE TABLE IF NOT EXISTS `webhook_receipts` (
	`source` text NOT NULL,
	`receipt_id` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`source`, `receipt_id`)
) WITHOUT ROWID;
