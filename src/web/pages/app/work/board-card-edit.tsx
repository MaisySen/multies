/**
 * R36: inline editing on board cards (rea: files/teardowns/rea/clickup/inline-edit-r36.md). The title edits in place
 * (pencil or double click; Enter saves, Escape cancels, leaving the field saves), and status, priority, due date
 * and assignee change from small popovers on the card, without opening the task. Optimistic with rollback
 * (lib/inline-task-edit.ts). Keys and pointer presses inside an editor stay inside it, so they never start a drag.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { IconAgent, IconCalendar, IconCheck, IconFileEdit, IconFlag, IconUser } from "@/web/components/ui/icon";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import { Avatar } from "@/web/components/ui/misc";
import { cn } from "@/web/lib/cn";
import { initials, initialsLabel } from "@/web/lib/format";
import { cleanTitle, dueInputValue, editTask } from "@/web/lib/inline-task-edit";
import { isAgentLike, PRIORITY_COLOR, PRIORITY_LABEL, dueLabel, isOverdue, useAssignees, useProjects, type Priority, type Project, type Task } from "./data";

const keep = { onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation(), onPointerDown: (e: React.PointerEvent) => e.stopPropagation() };
const PRIORITIES: Priority[] = ["urgent", "high", "medium", "low", "none"];
const chip = "inline-flex h-6 pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center shrink-0 items-center whitespace-nowrap gap-1 rounded-md px-1.5 text-[11.5px] text-subtle transition-colors duration-100 hover:bg-hover hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand motion-reduce:transition-none";

export function CardTitle({ t, onOpen }: { t: Task; onOpen?: () => void }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(t.title);
  const done = useRef(false);
  useEffect(() => { if (!editing) setV(t.title); }, [t.title, editing]);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    const next = save ? cleanTitle(v, t.title) : null;
    if (next) void editTask(qc, t, { title: next }, (x) => ({ ...x, title: next }));
  };
  if (editing) {
    return (
      <span {...keep} className="block">
        <textarea autoFocus aria-label="Task title" value={v} rows={Math.min(4, Math.max(1, Math.ceil(v.length / 34)))} maxLength={500}
          onChange={(e) => setV(e.target.value)} onBlur={() => finish(true)} onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); } else if (e.key === "Escape") { e.preventDefault(); finish(false); } }}
          data-testid="card-title-input"
          className="block w-full resize-none rounded-md border border-brand/50 bg-surface px-1.5 py-1 text-[13.5px] font-medium leading-snug text-fg outline-none ring-2 ring-brand/20" />
        <span className="mt-1 block text-[10.5px] text-subtle">Enter to save, Esc to cancel</span>
      </span>
    );
  }
  return (
    <span className="flex items-start gap-1">
      <button type="button" onClick={onOpen} onDoubleClick={(e) => { e.preventDefault(); done.current = false; setEditing(true); }}
        className="block min-h-6 min-w-0 flex-1 text-left text-[13.5px] font-medium leading-snug text-fg outline-none focus-visible:underline">{t.title}</button>
      <button type="button" {...keep} onClick={() => { done.current = false; setEditing(true); }} aria-label={`Rename ${t.title}`} data-testid="card-rename"
        className="grid h-6 w-6 shrink-0 place-items-center rounded text-subtle opacity-0 transition-opacity duration-100 hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:hidden motion-reduce:transition-none">
        <IconFileEdit className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}

/** Status, priority, due and assignee as one tap popovers on the card's footer. */
export function CardQuickEdits({ t, project }: { t: Task; project: Project }) {
  const qc = useQueryClient();
  const people = useAssignees();
  const [dueOpen, setDueOpen] = useState(false);
  const [assignAt, setAssignAt] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const assignOpen = !!assignAt;
  const assignRef = useRef<HTMLSpanElement>(null);
  const assignBoxRef = useRef<HTMLDivElement>(null);
  const placeAssign = (r: DOMRect) => {
    const up = window.innerHeight - r.bottom < 320 && r.top > window.innerHeight - r.bottom;
    return { top: up ? r.top - 6 : r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 224)), up };
  };
  useEffect(() => {
    if (!assignOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!assignRef.current?.contains(e.target as Node) && !assignBoxRef.current?.contains(e.target as Node)) setAssignAt(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setAssignAt(null); } };
    const onScroll = (e: Event) => {
      const target = e.target as Node;
      if (assignBoxRef.current?.contains(target)) return;
      const el = assignRef.current;
      if (!el || !(target === document || target.contains?.(el))) return;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) { setAssignAt(null); return; }
      setAssignAt((cur) => (cur ? placeAssign(r) : cur));
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); window.removeEventListener("scroll", onScroll, true); };
  }, [assignOpen]);
  const currentAssignees = t.assignees?.length ? t.assignees : (t.assignee ? [t.assignee] : []);
  const currentKeys = currentAssignees.map((a) => `${a.type}:${a.id}`);
  const visInitials = currentAssignees.slice(0, 3).map((a) => initials(a.name)).join(" ") + (currentAssignees.length > 3 ? ` +${currentAssignees.length - 3}` : "");
  const assignLabel = currentAssignees.length === 0
    ? "Assign"
    : currentAssignees.length === 1
      ? initialsLabel("Assignee", currentAssignees[0]!.name)
      : `Assignees ${visInitials}: ${currentAssignees.map((a) => a.name).join(", ")}`;
  const save = (patch: Record<string, unknown>, display: (x: Task) => Task, doneMsg?: string) => void editTask(qc, t, patch, display, doneMsg);
  const togglePerson = (p: NonNullable<typeof people.data>[number]) => {
    const nextKeys = currentKeys.includes(p.id)
      ? currentKeys.filter((k) => k !== p.id)
      : [...currentKeys, p.id].slice(0, 10);
    const byKey = new Map<string, Task["assignees"] extends (infer A)[] | undefined ? A : never>();
    for (const a of currentAssignees) byKey.set(`${a.type}:${a.id}`, a);
    if (!byKey.has(p.id)) {
      byKey.set(p.id, { type: p.type, id: p.id.split(":")[1] ?? p.id, name: p.name, email: p.email });
    }
    const nextList = nextKeys.map((k) => byKey.get(k)!).filter(Boolean);
    save({ assignees: nextKeys }, (x) => ({ ...x, assignees: nextList, assignee: nextList[0] ?? null, assigneeId: nextKeys[0] ?? null }));
  };
  return (
    <span {...keep} className="flex min-w-0 flex-wrap items-center gap-0.5" data-testid="card-quick-edits">
      {/* The column already says the status, so its chip shows on hover or keyboard focus only (no extra ink at rest). */}
      <span className="hidden pointer-coarse:inline-flex group-focus-within:inline-flex group-hover:inline-flex">
      <Menu align="start" label={`Status: ${t.statusName}, ${t.title}`} trigger={
        <button type="button" className={chip} title={t.statusName} data-testid="card-status"><span className="h-2.5 w-2.5 rounded-full border-2" style={{ borderColor: t.statusColor }} /></button>}>
        {project.statuses.map((s) => (
          <MenuItem key={s.id} onSelect={() => s.id !== t.statusId && save({ statusId: s.id }, (x) => ({ ...x, statusId: s.id, statusName: s.name, statusColor: s.color, status: s.category }), `Moved to ${s.name}`)}
            icon={<span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />}>
            <span className="flex-1">{s.name}</span>{s.id === t.statusId && <IconCheck className="h-3.5 w-3.5 text-brand" />}
          </MenuItem>
        ))}
      </Menu>
      </span>
      <Menu align="start" label={`Priority: ${PRIORITY_LABEL[t.priority]}, ${t.title}`} trigger={
        <button type="button" className={cn(chip, t.priority !== "none" && PRIORITY_COLOR[t.priority])} data-testid="card-priority">
          <IconFlag className="h-3 w-3" />{t.priority !== "none" && <span>{PRIORITY_LABEL[t.priority]}</span>}
        </button>}>
        {PRIORITIES.map((p) => (
          <MenuItem key={p} onSelect={() => p !== t.priority && save({ priority: p }, (x) => ({ ...x, priority: p }))} icon={<IconFlag className={cn("h-3.5 w-3.5", PRIORITY_COLOR[p])} />}>
            <span className="flex-1">{PRIORITY_LABEL[p]}</span>{p === t.priority && <IconCheck className="h-3.5 w-3.5 text-brand" />}
          </MenuItem>
        ))}
      </Menu>
      <span className="relative">
        <button type="button" className={cn(chip, isOverdue(t) && "text-bad")} aria-label={`${t.due ? `Due ${dueLabel(t.due)}, change` : "Set a due date"} for ${t.title}`} aria-expanded={dueOpen} onClick={() => setDueOpen((o) => !o)} data-testid="card-due">
          <IconCalendar className="h-3 w-3" />{t.due && <span>{dueLabel(t.due)}</span>}
        </button>
        {dueOpen && (
          <span className="absolute left-0 z-50 mt-1.5 flex animate-pop-in items-center gap-1.5 rounded-[var(--radius-r14)] border border-line bg-elevated p-2 shadow-pop">
            <input type="date" autoFocus aria-label="Due date" defaultValue={dueInputValue(t.due)}
              onKeyDown={(e) => { if (e.key === "Escape") setDueOpen(false); if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur(); }}
              onBlur={(e) => { const v = e.currentTarget.value; setDueOpen(false); if (v !== dueInputValue(t.due)) save({ dueAt: v || null }, (x) => ({ ...x, due: v ? `${v}T00:00:00.000Z` : null })); }}
              className="h-8 rounded-md border border-line bg-surface px-2 text-[13px]" />
          </span>
        )}
      </span>
      {/* R44: the avatar's initials are visible text (axe reads on screen text, aria-hidden or not), so the name must contain
          them as a whole word (WCAG 2.5.3). Not in brackets: axe drops parenthetical text before it compares, which is why
          R43's "Assignee: Ann Brown (AB)" still failed. */}
      <span ref={assignRef} className="relative">
        <button type="button" className={chip} aria-label={`${assignLabel} for ${t.title}`} aria-expanded={assignOpen} aria-haspopup="listbox"
          onClick={() => {
            if (assignOpen) { setAssignAt(null); return; }
            const r = assignRef.current?.getBoundingClientRect();
            if (r) setAssignAt(placeAssign(r));
          }} data-testid="card-assignee">
          {currentAssignees.length > 1 ? (
            <span className="inline-flex items-center">
              {currentAssignees.slice(0, 3).map((a, i) => (
                <Avatar key={`${a.type}:${a.id}`} label={initials(a.name)} className={cn("h-5 w-5 text-[9px] ring-2 ring-surface", i > 0 && "-ml-1.5")} />
              ))}
              {currentAssignees.length > 3 && (
                <span className="-ml-1.5 grid h-5 w-5 place-items-center rounded-full bg-fill text-[9px] font-semibold text-muted ring-2 ring-surface">+{currentAssignees.length - 3}</span>
              )}
            </span>
          ) : currentAssignees.length === 1 ? (
            isAgentLike(currentAssignees[0]!)
              ? <span className="grid h-5 w-5 place-items-center rounded-full bg-brand-soft text-brand-hover"><IconAgent className="h-3 w-3" /></span>
              : <Avatar label={initials(currentAssignees[0]!.name)} className="h-5 w-5 text-[9px]" />
          ) : (
            <IconUser className="h-3.5 w-3.5" />
          )}
        </button>
        {assignAt && createPortal(
          <div ref={assignBoxRef} role="listbox" aria-label="Assignees" aria-multiselectable="true" {...keep}
            className="fixed z-[61] max-h-[60vh] min-w-52 overflow-y-auto animate-pop-in rounded-[var(--radius-r14)] border border-line bg-elevated p-1 shadow-pop"
            style={{ left: assignAt.left, ...(assignAt.up ? { bottom: window.innerHeight - assignAt.top } : { top: assignAt.top }) }}>
            <button type="button" role="option" aria-selected={currentKeys.length === 0}
              onClick={() => { if (currentKeys.length > 0) save({ assignees: [] }, (x) => ({ ...x, assignees: [], assigneeId: null, assignee: null })); }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-fg/90 outline-none transition-colors hover:bg-hover focus-visible:bg-hover">
              <IconUser className="h-3.5 w-3.5 shrink-0" />
              <span className="flex-1">No one</span>
            </button>
            {(people.data ?? []).slice(0, 12).map((p) => {
              const selected = currentKeys.includes(p.id);
              return (
                <button key={p.id} type="button" role="option" aria-selected={selected} onClick={() => togglePerson(p)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] text-fg/90 outline-none transition-colors hover:bg-hover focus-visible:bg-hover">
                  <Avatar label={initials(p.name)} className="h-5 w-5 shrink-0 text-[9px]" />
                  <span className="flex-1 truncate">{p.name}</span>
                  {selected && <IconCheck className="h-3.5 w-3.5 shrink-0 text-brand" />}
                </button>
              );
            })}
          </div>, document.body)}
      </span>
    </span>
  );
}

/**
 * R70 (MB-251): the card's move handle. Dragging works as before (pointer anywhere on the card, keyboard on this
 * handle); a click or tap now opens a menu: another column of this project, or another project (the task lands in
 * that project's first column). A keyboard press still starts the keyboard drag, so the menu opens on pointer clicks
 * only. The menu is drawn over the page (a column scrolls and would cut it off); on a phone it is a sheet at the bottom.
 */
/** Where the move menu sits for a handle at this box: below it, or above when there is more room there. */
function place(r: DOMRect): { top: number; left: number; up: boolean } {
  const up = window.innerHeight - r.bottom < 320 && r.top > window.innerHeight - r.bottom;
  return { top: up ? r.top - 6 : r.bottom + 6, left: Math.max(8, Math.min(r.right - 224, window.innerWidth - 232)), up };
}

export function MoveHandle({ t, project, dragProps, children }: { t: Task; project: Project; dragProps: Record<string, unknown>; children: React.ReactNode }) {
  const qc = useQueryClient();
  const projects = useProjects();
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const phone = typeof window !== "undefined" && window.matchMedia?.("(max-width: 639px)").matches;
  const others = (projects.data ?? []).filter((p) => p.id !== project.id && p.statuses.length > 0).slice(0, 8);
  const close = () => setAt(null);
  useEffect(() => {
    if (!at) return;
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { close(); btn.current?.focus({ preventScroll: true }); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus({ preventScroll: true });
      }
    };
    // R71 (MB-261): only a scroll that moves the card closes the menu, and only once the card has left the screen; any
    // other scroll (the menu's own list, another column, the browser bringing the focused handle into view) keeps it
    // open and the menu follows the card. Before, the focus scroll on some cards closed it the moment it opened.
    const onScroll = (e: Event) => {
      const target = e.target as Node;
      if (box.current?.contains(target)) return;
      const b = btn.current;
      if (!b || !(target === document || target.contains?.(b))) return;
      const r = b.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) { close(); return; }
      setAt((cur) => (cur ? place(r) : cur));
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    setTimeout(() => box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true }), 0);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); window.removeEventListener("scroll", onScroll, true); window.removeEventListener("resize", close); };
  }, [at]);
  const open = () => {
    const r = btn.current?.getBoundingClientRect();
    if (r) setAt(place(r));
  };
  const toStatus = (s: Project["statuses"][number]) => void editTask(qc, t, { statusId: s.id }, (x) => ({ ...x, statusId: s.id, statusName: s.name, statusColor: s.color, status: s.category }), `Moved to ${s.name}`);
  const toProject = (p: Project) => {
    const s = p.statuses[0];
    void editTask(qc, t, { projectId: p.id, statusId: s.id }, (x) => ({ ...x, projectId: p.id, statusId: s.id, statusName: s.name, statusColor: s.color, status: s.category }), `Moved to ${p.name}`)
      .then((ok) => { if (ok) void qc.invalidateQueries({ queryKey: ["tasks"] }); });
  };
  const menu = at ? createPortal(
    <>
      {phone && <div className="fixed inset-0 z-[60] bg-black/30" aria-hidden onClick={close} />}
      <div ref={box} role="menu" aria-label={`Move ${t.title}`} data-testid="card-move-menu" onClick={(e) => { if ((e.target as HTMLElement).closest("[role=menuitem]")) close(); }}
        className={cn("z-[61] animate-pop-in border border-line bg-elevated p-1 shadow-pop",
          phone ? "fixed inset-x-2 bottom-2 max-h-[70dvh] overflow-y-auto rounded-2xl p-2 pb-[max(8px,env(safe-area-inset-bottom))]" : "fixed max-h-[60vh] w-56 overflow-y-auto rounded-[var(--radius-r14)]")}
        style={phone ? undefined : { left: at.left, ...(at.up ? { bottom: window.innerHeight - at.top } : { top: at.top }) }}>
        <div className="px-2.5 pb-1 pt-1.5 text-[11.5px] font-medium text-subtle">Move to</div>
        {project.statuses.map((s) => (
          <MenuItem key={s.id} onSelect={() => s.id !== t.statusId && toStatus(s)} icon={<span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />}>
            <span className="flex-1">{s.name}</span>{s.id === t.statusId && <IconCheck className="h-3.5 w-3.5 text-brand" />}
          </MenuItem>
        ))}
        {others.length > 0 && <div className="mt-1 border-t border-line px-2.5 pb-1 pt-2 text-[11.5px] font-medium text-subtle">Another project</div>}
        {others.map((p) => (
          <MenuItem key={p.id} onSelect={() => toProject(p)} icon={<span className="h-2.5 w-2.5 rounded-sm bg-fill" />}><span className="flex-1 truncate">{p.name}</span></MenuItem>
        ))}
      </div>
    </>, document.body) : null;
  const dragKeyDown = typeof dragProps?.onKeyDown === "function" ? (dragProps.onKeyDown as (e: React.KeyboardEvent<HTMLButtonElement>) => void) : undefined;
  return (
    <>
      <button ref={btn} type="button" {...dragProps} aria-roledescription="Draggable task" aria-label={`Move ${t.title}`} aria-haspopup="menu" aria-expanded={!!at} data-testid="card-move"
        onMouseDown={(e) => e.preventDefault()}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (at) close(); else open(); } else dragKeyDown?.(e); }}
        onClick={(e) => { e.stopPropagation(); if (at) close(); else open(); }}
        className="grid h-6 w-6 place-items-center rounded text-subtle hover:bg-surface hover:text-fg max-sm:h-9 max-sm:w-9">{children}</button>
      {menu}
    </>
  );
}
