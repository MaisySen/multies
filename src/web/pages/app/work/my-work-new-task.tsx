/**
 * F13b (MB-306): New task from My Work opens the task dialog right here (loaded on first use) and stays on My Work.
 */
import { Dialog } from "@/web/components/ui/dialog";
import { Skeleton } from "@/web/components/ui/misc";
import { LoadErrorInline } from "@/web/components/load-error-t1g";
import { tr } from "@/web/i18n";
import { NewTaskDialog } from "./tasks";
import { useProjects, useTaskMutations } from "./data";

export function MyWorkNewTask({ onClose, onMade }: { onClose: () => void; onMade: (task: { id: string; ref: string }) => Promise<void> }) {
  const projects = useProjects();
  const { create } = useTaskMutations();
  if (projects.isPending) {
    return (
      <Dialog open onClose={onClose} title={tr("tasks.new_task")}>
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      </Dialog>
    );
  }
  if (projects.isError || !projects.data) {
    return (
      <Dialog open onClose={onClose} title={tr("tasks.new_task")}>
        <LoadErrorInline onRetry={() => projects.refetch()} />
      </Dialog>
    );
  }
  const open = projects.data.filter((p) => !p.archived);
  return (
    <NewTaskDialog projects={open} projectId={open[0]?.id} onClose={onClose}
      onCreate={async (body, more) => { const r = await create.mutateAsync(body); await onMade(r.task); if (!more) onClose(); }} />
  );
}
