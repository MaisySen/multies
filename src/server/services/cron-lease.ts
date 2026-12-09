/** A scheduled Worker can run for up to 15 minutes. One D1 writer arbitrates the tick across isolates. */
const LEASE_SECONDS = 17 * 60;
const CLAIM = `INSERT INTO scheduled_run_leases (name, holder, expires_at)
VALUES ('worker-tick', ?, unixepoch() + ?)
ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
WHERE scheduled_run_leases.expires_at <= unixepoch()
RETURNING holder`;
const RELEASE = "DELETE FROM scheduled_run_leases WHERE name = 'worker-tick' AND holder = ?";

// Keep the interface narrow: production uses D1, while the test uses a disposable SQLite DB.
export interface CronLeaseDatabase { prepare(query: string): unknown }
interface Claimer {
  bind(...values: Array<string | number>): { first<T>(): Promise<T | null>; run(): Promise<unknown> };
}
export type CronLeaseOutcome = "ran" | "contended" | "unavailable";

/** Fail closed when the lock cannot be observed. Never log raw queries, bindings or errors. */
export async function withCronRunLease(db: CronLeaseDatabase, work: () => Promise<void>, onReleaseFailure: () => void): Promise<CronLeaseOutcome> {
  const holder = crypto.randomUUID();
  try {
    const row = await (db.prepare(CLAIM) as Claimer).bind(holder, LEASE_SECONDS).first<{ holder: string }>();
    if (row === null) return "contended";
    if (row.holder !== holder) return "unavailable";
  } catch { return "unavailable"; }
  try {
    await work();
    return "ran";
  } finally {
    try { await (db.prepare(RELEASE) as Claimer).bind(holder).run(); }
    catch { onReleaseFailure(); /* Expiry recovers an unacknowledged release. */ }
  }
}
