UPDATE `send_approvals` SET `status` = 'rejected', `note` = 'Guest invites from an agent now wait for a person in the project''s Guests.', `decided_at` = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE `status` = 'pending' AND `id` IN (SELECT `approval_id` FROM `project_guests` WHERE `approval_id` IS NOT NULL AND `status` = 'pending');--> statement-breakpoint
UPDATE `project_guests` SET `invite_hash` = NULL, `approval_id` = NULL WHERE `approval_id` IS NOT NULL AND `status` = 'pending';
