/** POL1 (MB-313) & MPLAT-71: who may move a doc, whiteboard, table or course to the trash and restore it. Pure, shared by the services and the tests. */
import type { SuiteActor } from "./suite/common";

export type TrashKind = "doc" | "whiteboard" | "table" | "course";

/** Who may move a doc, whiteboard, table or course to the trash (and restore it). Pure, for the UI flag and the tests. */
export function canTrash(a: Pick<SuiteActor, "role" | "scope" | "userId">, kind: TrashKind, createdBy: string | null | undefined): boolean {
  if (a.scope === "read") return false;
  if (a.role === "owner" || a.role === "admin") return true;
  if (kind === "course") return false;
  if (kind === "doc" || kind === "whiteboard") return true;
  return !!a.userId && !!createdBy && a.userId === createdBy;
}

