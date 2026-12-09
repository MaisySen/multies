import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { withCronRunLease } from "../src/server/services/cron-lease";

const migration = readFileSync(new URL("../drizzle/0180_cron_tick_lease.sql", import.meta.url), "utf8");
let local: InstanceType<typeof Database>;
const db = () => ({ prepare(sql: string) { return { bind(...values: Array<string | number>) {
  return { first: async () => local.prepare(sql).get(...values) ?? null, run: async () => local.prepare(sql).run(...values) };
} }; } });
function held() {
  let release = () => {};
  const waiting = new Promise<void>(resolve => { release = resolve; });
  return { waiting, release };
}
beforeEach(() => { local = new Database(":memory:"); local.exec(migration); });
afterEach(() => local.close());

it("does not overlap distinct scheduled invocations and admits the next invocation after release", async () => {
  const entered = held(), finish = held(), signal = vi.fn();
  const first = withCronRunLease(db(), async () => { entered.release(); await finish.waiting; }, signal);
  try {
    await entered.waiting;
    const noWork = vi.fn(async () => {});
    expect(await withCronRunLease(db(), noWork, signal)).toBe("contended");
    expect(noWork).not.toHaveBeenCalled();
    expect(local.prepare("SELECT expires_at - unixepoch() AS seconds FROM scheduled_run_leases").get()).toEqual({ seconds: expect.any(Number) });
  } finally { finish.release(); }
  expect(await first).toBe("ran");
  expect(await withCronRunLease(db(), async () => {}, signal)).toBe("ran");
  expect(signal).not.toHaveBeenCalled();
});

it("ignores an old lock only after expiry and never releases another invocation's lock", async () => {
  local.prepare("INSERT INTO scheduled_run_leases VALUES ('worker-tick', 'fixture-old', unixepoch() - 1)").run();
  expect(await withCronRunLease(db(), async () => {
    local.prepare("UPDATE scheduled_run_leases SET holder = 'fixture-next'").run();
  }, vi.fn())).toBe("ran");
  expect(local.prepare("SELECT holder FROM scheduled_run_leases").get()).toEqual({ holder: "fixture-next" });
});

it("releases after a pass fails and skips when the database or migration is unavailable", async () => {
  const signal = vi.fn();
  await expect(withCronRunLease(db(), async () => { throw new Error("fixture pass failed"); }, signal)).rejects.toThrow("fixture pass failed");
  expect(await withCronRunLease(db(), async () => {}, signal)).toBe("ran");
  local.exec("DROP TABLE scheduled_run_leases");
  const noWork = vi.fn(async () => {});
  expect(await withCronRunLease(db(), noWork, signal)).toBe("unavailable");
  expect(noWork).not.toHaveBeenCalled();
});
