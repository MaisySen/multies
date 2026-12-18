import { describe, expect, it } from "vitest";
import { makeTestApp, Client } from "./helpers";
import { MIGRATIONS } from "@/server/db/migrations.generated";

/**
 * R48 (0087, 0088): the counts the task lists show live on the task row, and the per project status counts live in a
 * summary table; triggers keep both. Every write path below is driven through the API, then the stored values are
 * compared with a fresh recount from the source rows for every task and project.
 */
type Raw = { prepare: (q: string) => { all: (...a: unknown[]) => Record<string, unknown>[]; run: (...a: unknown[]) => unknown } };
const raw = (db: unknown) => (db as { $client: Raw }).$client;

// The tests replay historical repair statements against an already migrated database. Those repairs
// rebuild the older all-task counters; apply the later visibility backfill just as an upgrade would.
function backfillVisible(r: Raw) {
  const sql = MIGRATIONS.find((m) => m.name === "0218_task_sidebar_counts")!.statements
    .find((st) => st.startsWith("UPDATE project_status_counts"))!;
  r.prepare(sql).run();
}

const RECOUNT = `select t.id,
  t.comment_count - (select count(*) from task_comments c where c.task_id = t.id and c.deleted_at is null) dc,
  t.checklist_total - (select count(*) from task_checklist_items i where i.task_id = t.id) dct,
  t.checklist_done - (select count(*) from task_checklist_items i where i.task_id = t.id and i.done = 1) dcd,
  t.subtask_total - (select count(*) from tasks s where s.parent_id = t.id and s.deleted_at is null) dst,
  t.subtask_done - (select count(*) from tasks s where s.parent_id = t.id and s.deleted_at is null and s.status = 'done') dsd,
  t.field_count - (select count(*) from task_field_values v where v.task_id = t.id) df
  from tasks t`;
const VISIBLE_SUMMARY = `select org_id, project_id, status, visible_n n from project_status_counts where visible_n != 0 order by 1, 2, 3`;
const VISIBLE_GROUPED = `select t.org_id, t.project_id, t.status, count(*) n from tasks t
  where t.deleted_at is null and t.triage_state is null
  and (t.parent_id is null or exists (select 1 from tasks ep where ep.id = t.parent_id and ep.type = 'epic'))
  group by 1, 2, 3 order by 1, 2, 3`;
const SUMMARY = `select org_id, project_id, status, n from project_status_counts where n > 0 order by 1, 2, 3`;
const GROUPED = `select org_id, project_id, status, count(*) n from tasks where deleted_at is null and triage_state is null group by 1, 2, 3 order by 1, 2, 3`;

function expectConsistent(db: unknown) {
  const c = raw(db);
  const off = c.prepare(RECOUNT).all().filter((r) => Object.entries(r).some(([k, v]) => k !== "id" && v !== 0));
  expect(off).toEqual([]);
  expect(c.prepare(SUMMARY).all()).toEqual(c.prepare(GROUPED).all());
  expect(c.prepare(VISIBLE_SUMMARY).all()).toEqual(c.prepare(VISIBLE_GROUPED).all());
}

async function seed() {
  const ctx = await makeTestApp();
  const c = new Client(ctx.app);
  await c.signup("owner@acme.io", "Olive Owner");
  const p = (await c.post("/api/projects", { name: "Launch", key: "LAU" })).body.project;
  const q = (await c.post("/api/projects", { name: "Other", key: "OTH" })).body.project;
  const done = p.statuses.find((s: { category: string }) => s.category === "done").id as string;
  const todo = p.statuses.find((s: { category: string }) => s.category === "todo").id as string;
  const task = async (body: Record<string, unknown>) => { const r = await c.post("/api/tasks", { projectId: p.id, ...body }); expect(r.status).toBe(201); return r.body.task; };
  return { ...ctx, c, p, q, done, todo, task };
}

describe("task row counts and project status counts (R48)", () => {
  it("stay equal to a fresh recount through every write path", async () => {
    const { db, app, c, p, q, done, todo, task } = await seed();
    const a = await task({ title: "Parent" });
    const b = await task({ title: "Checklist" });
    // subtasks: create, finish, move to another parent, delete
    const s1 = await task({ title: "Sub one", parentId: a.id });
    const s2 = await task({ title: "Sub two", parentId: a.id });
    const s3 = await task({ title: "Sub three", parentId: a.id });
    expect((await c.patch(`/api/tasks/${s1.id}`, { statusId: done })).status).toBe(200);
    expectConsistent(db);
    expect((await c.patch(`/api/tasks/${s2.id}`, { parentId: b.id })).status).toBe(200);
    expect((await c.del(`/api/tasks/${s3.id}`)).status).toBe(200);
    expectConsistent(db);
    // comments: app, then v1 delete (soft delete)
    const k = (await c.post("/api/developer/keys", { name: "API", scope: "full" })).body.secret as string;
    const v1 = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(`/api/v1${path}`, { method, headers: { authorization: `Bearer ${k}`, host: "localhost", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    const c1 = await c.post(`/api/tasks/${a.id}/comments`, { body: "First" });
    expect(c1.status).toBe(201);
    await c.post(`/api/tasks/${a.id}/comments`, { body: "Second" });
    await v1("POST", `/tasks/${a.id}/comments`, { body: "From the API" });
    const cid = (c1.body.comment?.id ?? c1.body.id) as string;
    expect((await v1("DELETE", `/comments/${cid}`)).status).toBe(200);
    expectConsistent(db);
    // checklist: add, tick, untick, delete, turn into a subtask
    const items = (await c.post(`/api/tasks/${b.id}/checklist`, { items: [{ title: "One" }, { title: "Two" }, { title: "Three" }, { title: "Four" }] })).body.items as { id: string }[];
    expect((await c.patch(`/api/checklist-items/${items[0].id}`, { done: true })).status).toBe(200);
    expect((await c.patch(`/api/checklist-items/${items[1].id}`, { done: true })).status).toBe(200);
    expect((await c.patch(`/api/checklist-items/${items[1].id}`, { done: false })).status).toBe(200);
    expect((await c.del(`/api/checklist-items/${items[2].id}`)).status).toBe(200);
    expect([200, 201]).toContain((await c.post(`/api/checklist-items/${items[3].id}/to-subtask`, {})).status);
    expectConsistent(db);
    // fields: set, clear, delete the field
    const f = (await c.post("/api/fields", { projectId: p.id, name: "Hours", type: "number" })).body.field;
    expect((await c.patch(`/api/tasks/${a.id}`, { fields: { [f.id]: 3 } })).status).toBe(200);
    expect((await c.patch(`/api/tasks/${b.id}`, { fields: { [f.id]: 5 } })).status).toBe(200);
    expectConsistent(db);
    expect((await c.patch(`/api/tasks/${b.id}`, { fields: { [f.id]: null } })).status).toBe(200);
    expectConsistent(db);
    // bulk: status, project move, delete
    const x = await task({ title: "Bulk one" });
    const y = await task({ title: "Bulk two", parentId: a.id });
    expect((await c.post("/api/tasks/bulk", { ids: [x.id, y.id], patch: { statusId: done } })).status).toBe(200);
    expectConsistent(db);
    expect((await c.post("/api/tasks/bulk", { ids: [x.id], patch: { projectId: q.id } })).status).toBe(200);
    expectConsistent(db);
    expect((await c.patch(`/api/tasks/${x.id}`, { statusId: todo })).status).toBeLessThan(500);
    expect((await c.post("/api/tasks/bulk-delete", { ids: [y.id] })).status).toBe(200);
    expectConsistent(db);
    // parent delete takes its subtasks with it; project delete takes every task
    expect((await c.del(`/api/tasks/${a.id}`)).status).toBe(200);
    expectConsistent(db);
    expect((await c.del(`/api/projects/${q.id}`)).status).toBe(200);
    expectConsistent(db);

    // the list shows the row's counts
    const list = (await c.get(`/api/tasks?projectId=${p.id}`)).body.tasks as { id: string; checklist: unknown; subtasks: unknown; commentCount: number }[];
    const row = list.find((t) => t.id === b.id)!;
    expect(row.checklist).toEqual({ total: 2, done: 1 }); // the fourth item became a subtask
    expect(row.subtasks).toEqual({ total: 2, done: 0 });
    const counts = (await c.get("/api/projects")).body.projects.find((x: { id: string }) => x.id === p.id).counts;
    expect(counts).toEqual({ todo: 3, doing: 0, done: 0 }); // the checklist task and its two subtasks (the list hides subtasks)
  });

  it("reports the usual totals and a separate count matching the main task views", async () => {
    const { db, c, p, task, done } = await seed();
    const parent = await task({ title: "Parent" });
    const sub = await task({ title: "Hidden subtask", parentId: parent.id });
    const epic = await task({ title: "Epic", type: "epic" });
    const item = await task({ title: "Visible epic item", parentId: epic.id });
    const get = async () => (await c.get("/api/projects")).body.projects.find((x: { id: string }) => x.id === p.id);
    expect(await get()).toMatchObject({ counts: { todo: 4 }, visibleCounts: { todo: 3 } });
    expect((await c.patch(`/api/tasks/${sub.id}`, { parentId: epic.id })).status).toBe(200);
    expect(await get()).toMatchObject({ counts: { todo: 4 }, visibleCounts: { todo: 4 } });
    expect((await c.patch(`/api/tasks/${item.id}`, { statusId: done, parentId: parent.id })).status).toBe(200);
    expect(await get()).toMatchObject({ counts: { todo: 3, done: 1 }, visibleCounts: { todo: 3, done: 0 } });
    expectConsistent(db);
    const sql = raw(db);
    sql.prepare("update tasks set type = 'task' where id = ?").run(epic.id);
    expectConsistent(db);
    sql.prepare("update tasks set type = 'epic' where id = ?").run(epic.id);
    expectConsistent(db);
    sql.prepare("delete from tasks where id = ?").run(epic.id);
    expectConsistent(db);
  });

  it("counts raw writes too (imports and data moves write rows directly)", async () => {
    const { db, task, p } = await seed();
    const a = await task({ title: "Imported parent" });
    const c = raw(db);
    const org = (c.prepare("select org_id from tasks where id = ?").all(a.id)[0] as { org_id: string }).org_id;
    c.prepare("insert into task_comments (id, org_id, task_id, author_name, body, created_by_type, created_by_id, created_at, updated_at, version) values ('cm1', ?, ?, 'X', 'hi', 'member', 'u', 0, 0, 1)").run(org, a.id);
    c.prepare("insert into task_checklist_items (id, org_id, task_id, title, done, position, created_at, updated_at) values ('ci1', ?, ?, 'x', 1, 0, 0, 0)").run(org, a.id);
    c.prepare("update tasks set triage_state = 'pending' where id = ?").run(a.id);
    expectConsistent(db);
    c.prepare("update tasks set triage_state = null, project_id = ? where id = ?").run(p.id, a.id);
    c.prepare("delete from task_checklist_items where id = 'ci1'").run();
    c.prepare("delete from tasks where id = ?").run(a.id);
    expectConsistent(db);
  });

  it("the migration backfill gives old rows the right counts", async () => {
    const { db, c, p, done, task } = await seed();
    const a = await task({ title: "Old parent" });
    const s = await task({ title: "Old sub", parentId: a.id });
    await c.patch(`/api/tasks/${s.id}`, { statusId: done });
    await c.post(`/api/tasks/${a.id}/comments`, { body: "Old comment" });
    await c.post(`/api/tasks/${a.id}/checklist`, { items: [{ title: "Old item" }] });
    const r = raw(db);
    // as before 0087 and 0088: zero counts, empty summary
    r.prepare("update tasks set comment_count = 0, checklist_total = 0, checklist_done = 0, subtask_total = 0, subtask_done = 0, field_count = 0").run();
    r.prepare("delete from project_status_counts").run();
    const backfill = MIGRATIONS.filter((m) => /^0087|^0088/.test(m.name)).flatMap((m) => m.statements)
      .map((st) => st.replace(/^(--[^\n]*\n)+/, "")).filter((st) => /^(UPDATE|INSERT)/.test(st));
    expect(backfill.length).toBe(5);
    for (const st of backfill) r.prepare(st).run();
    backfillVisible(r);
    expectConsistent(db);
    expect(r.prepare("select comment_count, checklist_total, subtask_total, subtask_done from tasks where id = ?").all(a.id)[0]).toEqual({ comment_count: 1, checklist_total: 1, subtask_total: 1, subtask_done: 1 });
    expect(p.id).toBeTruthy();
  });

  it("moves descendant subtasks with their parent on single and bulk project move, and deletes projects cleanly", async () => {
    const { db, c, p, q, task } = await seed();
    const parent = await task({ title: "Bug parent" });
    const sub1 = await task({ title: "Sub 1", parentId: parent.id });
    const sub2 = await task({ title: "Sub 2", parentId: parent.id });
    const grand = await task({ title: "Grandchild", parentId: sub1.id });

    // Single task move must bring every descendant along so the old project drops to 0.
    const moved = await c.patch(`/api/tasks/${parent.id}`, { projectId: q.id });
    expect(moved.status).toBe(200);
    expectConsistent(db);
    const afterSingle = (await c.get("/api/projects")).body.projects as { id: string; counts: Record<string, number> }[];
    expect(afterSingle.find((x) => x.id === p.id)?.counts).toEqual({ todo: 0, doing: 0, done: 0 });
    expect(afterSingle.find((x) => x.id === q.id)?.counts).toEqual({ todo: 4, doing: 0, done: 0 });
    expect((await c.get(`/api/tasks/${grand.id}`)).body.task.projectId).toBe(q.id);

    // Bulk move back to p must also bring all descendants along.
    const bulkMoved = await c.post("/api/tasks/bulk", { ids: [parent.id], patch: { projectId: p.id } });
    expect(bulkMoved.status).toBe(200);
    expectConsistent(db);
    const afterBulk = (await c.get("/api/projects")).body.projects as { id: string; counts: Record<string, number> }[];
    expect(afterBulk.find((x) => x.id === q.id)?.counts).toEqual({ todo: 0, doing: 0, done: 0 });
    expect(afterBulk.find((x) => x.id === p.id)?.counts).toEqual({ todo: 4, doing: 0, done: 0 });

    // Simulate historical orphaned subtask left in q, then replay migration 0209 statements to verify repair.
    const r = raw(db);
    r.prepare("update tasks set project_id = ? where id = ?").run(q.id, sub2.id);
    const fix0209 = MIGRATIONS.filter((m) => /^0209_/.test(m.name)).flatMap((m) => m.statements);
    expect(fix0209.length).toBeGreaterThanOrEqual(5);
    for (const st of fix0209) r.prepare(st).run();
    backfillVisible(r);
    expectConsistent(db);
    expect((r.prepare("select project_id from tasks where id = ?").all(sub2.id)[0] as { project_id: string }).project_id).toBe(p.id);

    // Deleting the empty project q succeeds and removes it from the project list.
    const delRes = await c.del(`/api/projects/${q.id}`);
    expect(delRes.status).toBe(200);
    const remaining = (await c.get("/api/projects")).body.projects as { id: string }[];
    expect(remaining.some((x) => x.id === q.id)).toBe(false);
    expectConsistent(db);
  });

  it("migration 0209 re-homes orphaned subtasks with colliding (project_id, number) and advances project_counters", async () => {
    const { db, c, p, q } = await seed();
    // Create tasks #1 and #2 in both projects p and q so their numbers collide.
    const p1 = (await c.post("/api/tasks", { projectId: p.id, title: "P task 1" })).body.task as { id: string; number: number };
    const p2 = (await c.post("/api/tasks", { projectId: p.id, title: "P task 2" })).body.task as { id: string; number: number };
    const q1 = (await c.post("/api/tasks", { projectId: q.id, title: "Q parent 1" })).body.task as { id: string; number: number };
    const q2 = (await c.post("/api/tasks", { projectId: q.id, title: "Q task 2" })).body.task as { id: string; number: number };
    expect(p1.number).toBe(1);
    expect(p2.number).toBe(2);
    expect(q1.number).toBe(1);
    expect(q2.number).toBe(2);

    // Force p1 (#1 in p) and p2 (#2 in p) to be orphaned subtasks whose parent is q1 (in q).
    const r = raw(db);
    r.prepare("update tasks set parent_id = ? where id in (?, ?)").run(q1.id, p1.id, p2.id);

    // Replaying 0209 must not fail UNIQUE(project_id, number); it reassigns fresh numbers in q and syncs project_counters.
    const fix0209 = MIGRATIONS.filter((m) => /^0209_/.test(m.name)).flatMap((m) => m.statements);
    for (const st of fix0209) r.prepare(st).run();
    backfillVisible(r);
    expectConsistent(db);

    const movedP1 = r.prepare("select project_id, number from tasks where id = ?").all(p1.id)[0] as { project_id: string; number: number };
    const movedP2 = r.prepare("select project_id, number from tasks where id = ?").all(p2.id)[0] as { project_id: string; number: number };
    expect(movedP1.project_id).toBe(q.id);
    expect(movedP2.project_id).toBe(q.id);
    expect(movedP1.number).toBeGreaterThan(2);
    expect(movedP2.number).toBeGreaterThan(2);
    expect(movedP1.number).not.toBe(movedP2.number);

    // Creating a new task in q must allocate the next sequential number without colliding.
    const qNext = await c.post("/api/tasks", { projectId: q.id, title: "Q task after 0209" });
    expect(qNext.status).toBe(201);
    expect((qNext.body.task as { number: number }).number).toBe(Math.max(movedP1.number, movedP2.number) + 1);

    // Emptied project p must now report 0 tasks in project_status_counts.
    const countsP = r.prepare("select coalesce(sum(n), 0) as total from project_status_counts where project_id = ?").all(p.id)[0] as { total: number };
    expect(countsP.total).toBe(0);
  });
});
