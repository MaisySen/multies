-- Keep "visible_n" beside the existing all-task total. It follows topLevelCondition(): root tasks and direct
-- epic items appear in List and Board; ordinary subtasks are opened under their parent. This keeps sidebar
-- reads proportional to the number of projects rather than the number of tasks.
ALTER TABLE project_status_counts ADD COLUMN visible_n integer NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE project_status_counts SET visible_n = grouped.n
FROM (
  SELECT t.org_id, t.project_id, t.status, count(*) AS n
  FROM tasks t WHERE t.deleted_at IS NULL AND t.triage_state IS NULL AND (t.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = t.parent_id AND ep.type = 'epic'))
  GROUP BY t.org_id, t.project_id, t.status
) grouped
WHERE project_status_counts.org_id = grouped.org_id AND project_status_counts.project_id = grouped.project_id AND project_status_counts.status = grouped.status;
--> statement-breakpoint
DROP TRIGGER tasks_project_counts_ai;
--> statement-breakpoint
DROP TRIGGER tasks_project_counts_ad;
--> statement-breakpoint
DROP TRIGGER tasks_project_counts_au_old;
--> statement-breakpoint
DROP TRIGGER tasks_project_counts_au_new;
--> statement-breakpoint
CREATE TRIGGER tasks_project_counts_ai AFTER INSERT ON tasks WHEN NEW.deleted_at IS NULL AND NEW.triage_state IS NULL
BEGIN
  INSERT INTO project_status_counts (org_id, project_id, status, n, visible_n)
  VALUES (NEW.org_id, NEW.project_id, NEW.status, 1, (NEW.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = NEW.parent_id AND ep.type = 'epic')))
  ON CONFLICT (org_id, project_id, status) DO UPDATE SET n = n + 1, visible_n = visible_n + excluded.visible_n;
END;
--> statement-breakpoint
CREATE TRIGGER tasks_project_counts_ad AFTER DELETE ON tasks WHEN OLD.deleted_at IS NULL AND OLD.triage_state IS NULL
BEGIN
  UPDATE project_status_counts SET n = max(n - 1, 0), visible_n = max(visible_n - (OLD.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = OLD.parent_id AND ep.type = 'epic')), 0)
  WHERE org_id = OLD.org_id AND project_id = OLD.project_id AND status = OLD.status;
END;
--> statement-breakpoint
CREATE TRIGGER tasks_project_counts_au_old AFTER UPDATE OF org_id, project_id, status, deleted_at, triage_state ON tasks
WHEN OLD.deleted_at IS NULL AND OLD.triage_state IS NULL AND (NOT (NEW.deleted_at IS NULL AND NEW.triage_state IS NULL) OR NOT (NEW.project_id IS OLD.project_id AND NEW.status IS OLD.status AND NEW.org_id IS OLD.org_id))
BEGIN
  UPDATE project_status_counts SET n = max(n - 1, 0), visible_n = max(visible_n - (OLD.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = OLD.parent_id AND ep.type = 'epic')), 0)
  WHERE org_id = OLD.org_id AND project_id = OLD.project_id AND status = OLD.status;
END;
--> statement-breakpoint
CREATE TRIGGER tasks_project_counts_au_new AFTER UPDATE OF org_id, project_id, status, deleted_at, triage_state ON tasks
WHEN NEW.deleted_at IS NULL AND NEW.triage_state IS NULL AND (NOT (OLD.deleted_at IS NULL AND OLD.triage_state IS NULL) OR NOT (NEW.project_id IS OLD.project_id AND NEW.status IS OLD.status AND NEW.org_id IS OLD.org_id))
BEGIN
  INSERT INTO project_status_counts (org_id, project_id, status, n, visible_n)
  VALUES (NEW.org_id, NEW.project_id, NEW.status, 1, (NEW.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = NEW.parent_id AND ep.type = 'epic')))
  ON CONFLICT (org_id, project_id, status) DO UPDATE SET n = n + 1, visible_n = visible_n + excluded.visible_n;
END;
--> statement-breakpoint
CREATE TRIGGER tasks_project_counts_au_parent AFTER UPDATE OF parent_id ON tasks
WHEN NEW.parent_id IS NOT OLD.parent_id AND OLD.deleted_at IS NULL AND OLD.triage_state IS NULL AND NEW.deleted_at IS NULL AND NEW.triage_state IS NULL
  AND NEW.project_id IS OLD.project_id AND NEW.status IS OLD.status AND NEW.org_id IS OLD.org_id
  AND (NEW.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = NEW.parent_id AND ep.type = 'epic')) != (OLD.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = OLD.parent_id AND ep.type = 'epic'))
BEGIN
  UPDATE project_status_counts SET visible_n = visible_n + (NEW.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = NEW.parent_id AND ep.type = 'epic')) - (OLD.parent_id IS NULL OR EXISTS (SELECT 1 FROM tasks ep WHERE ep.id = OLD.parent_id AND ep.type = 'epic'))
  WHERE org_id = NEW.org_id AND project_id = NEW.project_id AND status = NEW.status;
END;
--> statement-breakpoint
-- Direct database imports can insert an epic after its items, physically remove it, or change its type.
CREATE TRIGGER tasks_project_counts_epic_insert
AFTER INSERT ON tasks WHEN NEW.type = 'epic'
BEGIN
  UPDATE project_status_counts
  SET visible_n = visible_n + (SELECT count(*) FROM tasks ch
    WHERE ch.parent_id = NEW.id AND ch.deleted_at IS NULL AND ch.triage_state IS NULL
      AND ch.org_id = project_status_counts.org_id AND ch.project_id = project_status_counts.project_id AND ch.status = project_status_counts.status)
  WHERE (org_id, project_id, status) IN (SELECT ch.org_id, ch.project_id, ch.status FROM tasks ch WHERE ch.parent_id = NEW.id AND ch.deleted_at IS NULL AND ch.triage_state IS NULL);
END;
--> statement-breakpoint
CREATE TRIGGER tasks_project_counts_epic_delete
AFTER DELETE ON tasks WHEN OLD.type = 'epic'
BEGIN
  UPDATE project_status_counts
  SET visible_n = visible_n - (SELECT count(*) FROM tasks ch
    WHERE ch.parent_id = OLD.id AND ch.deleted_at IS NULL AND ch.triage_state IS NULL
      AND ch.org_id = project_status_counts.org_id AND ch.project_id = project_status_counts.project_id AND ch.status = project_status_counts.status)
  WHERE (org_id, project_id, status) IN (SELECT ch.org_id, ch.project_id, ch.status FROM tasks ch WHERE ch.parent_id = OLD.id AND ch.deleted_at IS NULL AND ch.triage_state IS NULL);
END;
--> statement-breakpoint
CREATE TRIGGER tasks_project_counts_epic_update
AFTER UPDATE OF type ON tasks WHEN NEW.type != OLD.type AND (NEW.type = 'epic' OR OLD.type = 'epic')
BEGIN
  UPDATE project_status_counts
  SET visible_n = visible_n + (CASE WHEN NEW.type = 'epic' THEN 1 ELSE -1 END) * (SELECT count(*) FROM tasks ch
    WHERE ch.parent_id = NEW.id AND ch.deleted_at IS NULL AND ch.triage_state IS NULL
      AND ch.org_id = project_status_counts.org_id AND ch.project_id = project_status_counts.project_id AND ch.status = project_status_counts.status)
  WHERE (org_id, project_id, status) IN (SELECT ch.org_id, ch.project_id, ch.status FROM tasks ch WHERE ch.parent_id = NEW.id AND ch.deleted_at IS NULL AND ch.triage_state IS NULL);
END;
