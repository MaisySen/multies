-- Repair orphaned subtasks left behind in an old project after their parent moved projects,
-- soft-delete live subtasks whose parent is already deleted, and rebuild project_status_counts.
-- Three passes cover nested subtasks cleanly without recursive CTEs.
UPDATE `tasks`
SET
  `project_id` = (SELECT `p`.`project_id` FROM `tasks` `p` WHERE `p`.`id` = `tasks`.`parent_id`),
  `status_id` = COALESCE(
    (
      SELECT `ps`.`id`
      FROM `project_statuses` `ps`
      WHERE `ps`.`project_id` = (SELECT `p`.`project_id` FROM `tasks` `p` WHERE `p`.`id` = `tasks`.`parent_id`)
        AND `ps`.`category` = `tasks`.`status`
        AND `ps`.`deleted_at` IS NULL
      ORDER BY `ps`.`position` ASC
      LIMIT 1
    ),
    `tasks`.`status_id`
  ),
  `sprint_id` = NULL
WHERE `parent_id` IS NOT NULL
  AND `deleted_at` IS NULL
  AND EXISTS (
    SELECT 1 FROM `tasks` `p`
    WHERE `p`.`id` = `tasks`.`parent_id`
      AND `p`.`deleted_at` IS NULL
      AND `p`.`project_id` <> `tasks`.`project_id`
  );--> statement-breakpoint
UPDATE `tasks`
SET
  `project_id` = (SELECT `p`.`project_id` FROM `tasks` `p` WHERE `p`.`id` = `tasks`.`parent_id`),
  `status_id` = COALESCE(
    (
      SELECT `ps`.`id`
      FROM `project_statuses` `ps`
      WHERE `ps`.`project_id` = (SELECT `p`.`project_id` FROM `tasks` `p` WHERE `p`.`id` = `tasks`.`parent_id`)
        AND `ps`.`category` = `tasks`.`status`
        AND `ps`.`deleted_at` IS NULL
      ORDER BY `ps`.`position` ASC
      LIMIT 1
    ),
    `tasks`.`status_id`
  ),
  `sprint_id` = NULL
WHERE `parent_id` IS NOT NULL
  AND `deleted_at` IS NULL
  AND EXISTS (
    SELECT 1 FROM `tasks` `p`
    WHERE `p`.`id` = `tasks`.`parent_id`
      AND `p`.`deleted_at` IS NULL
      AND `p`.`project_id` <> `tasks`.`project_id`
  );--> statement-breakpoint
UPDATE `tasks`
SET
  `project_id` = (SELECT `p`.`project_id` FROM `tasks` `p` WHERE `p`.`id` = `tasks`.`parent_id`),
  `status_id` = COALESCE(
    (
      SELECT `ps`.`id`
      FROM `project_statuses` `ps`
      WHERE `ps`.`project_id` = (SELECT `p`.`project_id` FROM `tasks` `p` WHERE `p`.`id` = `tasks`.`parent_id`)
        AND `ps`.`category` = `tasks`.`status`
        AND `ps`.`deleted_at` IS NULL
      ORDER BY `ps`.`position` ASC
      LIMIT 1
    ),
    `tasks`.`status_id`
  ),
  `sprint_id` = NULL
WHERE `parent_id` IS NOT NULL
  AND `deleted_at` IS NULL
  AND EXISTS (
    SELECT 1 FROM `tasks` `p`
    WHERE `p`.`id` = `tasks`.`parent_id`
      AND `p`.`deleted_at` IS NULL
      AND `p`.`project_id` <> `tasks`.`project_id`
  );--> statement-breakpoint
UPDATE `tasks`
SET `deleted_at` = COALESCE((SELECT `p`.`deleted_at` FROM `tasks` `p` WHERE `p`.`id` = `tasks`.`parent_id`), `updated_at`)
WHERE `parent_id` IS NOT NULL
  AND `deleted_at` IS NULL
  AND EXISTS (
    SELECT 1 FROM `tasks` `p`
    WHERE `p`.`id` = `tasks`.`parent_id`
      AND `p`.`deleted_at` IS NOT NULL
  );--> statement-breakpoint
DELETE FROM `project_status_counts`;--> statement-breakpoint
INSERT INTO `project_status_counts` (`org_id`, `project_id`, `status`, `n`)
SELECT `org_id`, `project_id`, `status`, count(*)
FROM `tasks`
WHERE `deleted_at` IS NULL AND `triage_state` IS NULL
GROUP BY `org_id`, `project_id`, `status`;
