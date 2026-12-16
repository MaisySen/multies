// A successful write can reach only the instance that was listening when it began.
// Never include titles, task ids, conversation text or approval contents.
type Reaction = "task" | "approval";
type Listener = (kind: Reaction) => void;
let listener: Listener | undefined;

export function listenForSuccess(fn: Listener) {
  listener = fn;
  return () => { if (listener === fn) listener = undefined; };
}

export function afterSuccess(kind: Reaction) {
  const atStart = listener;
  return () => {
    if (atStart && atStart === listener) {
      try { atStart(kind); } catch { /* A reaction must never affect the write. */ }
    }
  };
}

export function completedTask(patch: Record<string, unknown>, previous?: string) {
  if (previous === "done" || (patch.status !== "done" && typeof patch.statusId !== "string")) return;
  const done = afterSuccess("task");
  return (answer: { task?: { status?: string } } | undefined) => {
    if (answer?.task?.status === "done") done();
  };
}

export type Counts = { approvals?: number; unread?: number };
export function newNotice(before: Counts, next: Counts) {
  const rose = (a?: number, b?: number) => a !== undefined && b !== undefined && b > a;
  if (rose(before.approvals, next.approvals)) return "approval";
  if (rose(before.unread, next.unread)) return "notification";
  return undefined;
}

export function responseState(pending: boolean, hasText: boolean, failed: boolean) {
  if (failed) return "error";
  if (!pending) return "idle";
  return hasText ? "responding" : "thinking";
}
