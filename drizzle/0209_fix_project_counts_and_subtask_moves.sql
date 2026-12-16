-- Repair orphaned subtasks left behind in an old project after their parent moved projects,
-- reassigning non-colliding task numbers in the destination project, syncing project_counters,
-- soft-deleting live subtasks whose parent is already deleted, and rebuilding project_status_counts.
-- Three passes cover nested subtasks cleanly without recursive CTEs.
UPDATE `tasks`
SET
  `project_id` = `m`.`target_project_id`,
  `number` = `m`.`new_number`,
  `status_id` = COALESCE(
    (
      SELECT `ps`.`id`
      FROM `project_statuses` `ps`
      WHERE `ps`.`project_id` = `m`.`target_project_id`
        AND `ps`.`category` = `tasks`.`status`
        AND `ps`.`deleted_at` IS NULL
      ORDER BY `ps`.`position` ASC
      LIMIT 1
    ),
    `tasks`.`status_id`
  ),
  `sprint_id` = NULL
FROM (
  SELECT
    `c`.`id` AS `task_id`,
    `p`.`project_id` AS `target_project_id`,
    MAX(
      COALESCE((SELECT MAX(`t2`.`number`) FROM `tasks` `t2` WHERE `t2`.`project_id` = `p`.`project_id`), 0),
      COALESCE((SELECT `pc`.`next_number` - 1 FROM `project_counters` `pc` WHERE `pc`.`project_id` = `p`.`project_id`), 0),
      COALESCE((SELECT `pr`.`next_number` - 1 FROM `projects` `pr` WHERE `pr`.`id` = `p`.`project_id`), 0)
    ) + ROW_NUMBER() OVER (PARTITION BY `p`.`project_id` ORDER BY `c`.`created_at` ASC, `c`.`id` ASC) AS `new_number`
  FROM `tasks` `c`
  JOIN `tasks` `p` ON `p`.`id` = `c`.`parent_id`
  WHERE `c`.`parent_id` IS NOT NULL
    AND `c`.`deleted_at` IS NULL
    AND `p`.`deleted_at` IS NULL
    AND `c`.`project_id` <> `p`.`project_id`
) AS `m`
WHERE `tasks`.`id` = `m`.`task_id`;--> statement-breakpoint
UPDATE `tasks`
SET
  `project_id` = `m`.`target_project_id`,
  `number` = `m`.`new_number`,
  `status_id` = COALESCE(
    (
      SELECT `ps`.`id`
      FROM `project_statuses` `ps`
      WHERE `ps`.`project_id` = `m`.`target_project_id`
        AND `ps`.`category` = `tasks`.`status`
        AND `ps`.`deleted_at` IS NULL
      ORDER BY `ps`.`position` ASC
      LIMIT 1
    ),
    `tasks`.`status_id`
  ),
  `sprint_id` = NULL
FROM (
  SELECT
    `c`.`id` AS `task_id`,
    `p`.`project_id` AS `target_project_id`,
    MAX(
      COALESCE((SELECT MAX(`t2`.`number`) FROM `tasks` `t2` WHERE `t2`.`project_id` = `p`.`project_id`), 0),
      COALESCE((SELECT `pc`.`next_number` - 1 FROM `project_counters` `pc` WHERE `pc`.`project_id` = `p`.`project_id`), 0),
      COALESCE((SELECT `pr`.`next_number` - 1 FROM `projects` `pr` WHERE `pr`.`id` = `p`.`project_id`), 0)
    ) + ROW_NUMBER() OVER (PARTITION BY `p`.`project_id` ORDER BY `c`.`created_at` ASC, `c`.`id` ASC) AS `new_number`
  FROM `tasks` `c`
  JOIN `tasks` `p` ON `p`.`id` = `c`.`parent_id`
  WHERE `c`.`parent_id` IS NOT NULL
    AND `c`.`deleted_at` IS NULL
    AND `p`.`deleted_at` IS NULL
    AND `c`.`project_id` <> `p`.`project_id`
) AS `m`
WHERE `tasks`.`id` = `m`.`task_id`;--> statement-breakpoint
UPDATE `tasks`
SET
  `project_id` = `m`.`target_project_id`,
  `number` = `m`.`new_number`,
  `status_id` = COALESCE(
    (
      SELECT `ps`.`id`
      FROM `project_statuses` `ps`
      WHERE `ps`.`project_id` = `m`.`target_project_id`
        AND `ps`.`category` = `tasks`.`status`
        AND `ps`.`deleted_at` IS NULL
      ORDER BY `ps`.`position` ASC
      LIMIT 1
    ),
    `tasks`.`status_id`
  ),
  `sprint_id` = NULL
FROM (
  SELECT
    `c`.`id` AS `task_id`,
    `p`.`project_id` AS `target_project_id`,
    MAX(
      COALESCE((SELECT MAX(`t2`.`number`) FROM `tasks` `t2` WHERE `t2`.`project_id` = `p`.`project_id`), 0),
      COALESCE((SELECT `pc`.`next_number` - 1 FROM `project_counters` `pc` WHERE `pc`.`project_id` = `p`.`project_id`), 0),
      COALESCE((SELECT `pr`.`next_number` - 1 FROM `projects` `pr` WHERE `pr`.`id` = `p`.`project_id`), 0)
    ) + ROW_NUMBER() OVER (PARTITION BY `p`.`project_id` ORDER BY `c`.`created_at` ASC, `c`.`id` ASC) AS `new_number`
  FROM `tasks` `c`
  JOIN `tasks` `p` ON `p`.`id` = `c`.`parent_id`
  WHERE `c`.`parent_id` IS NOT NULL
    AND `c`.`deleted_at` IS NULL
    AND `p`.`deleted_at` IS NULL
    AND `c`.`project_id` <> `p`.`project_id`
) AS `m`
WHERE `tasks`.`id` = `m`.`task_id`;--> statement-breakpoint
INSERT INTO `project_counters` (`project_id`, `next_number`)
SELECT `t`.`project_id`, MAX(`t`.`number`) + 1
FROM `tasks` `t`
GROUP BY `t`.`project_id`
ON CONFLICT(`project_id`) DO UPDATE SET
  `next_number` = MAX(`project_counters`.`next_number`, excluded.`next_number`);--> statement-breakpoint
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
