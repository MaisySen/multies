import { getPlatformProxy } from "wrangler";
import { drizzle } from "drizzle-orm/d1";
import { migrate, schema, type DB } from "@/server/db";
import { withReadRetry } from "@/server/lib/d1-busy";
import { withWriteMeter } from "@/server/services/workspace-budget";

/**
 * Cloudflare's own D1 engine (workerd, run locally), opened the way src/entry/worker.ts opens it. The other tests use
 * better-sqlite3, which has no `batch`, so code that branches on `db.batch` runs its production half only here.
 */
export async function openD1(opts: { migrated?: boolean; /** A folder wrangler keeps a local database in (its --persist-to). */ at?: string; onRead?: (rows: number) => void } = {}): Promise<{ db: DB; close: () => Promise<void> }> {
  // In memory and local only: no persisted state, no Cloudflare account, a made-up database id.
  const local = await getPlatformProxy<{ DB: object }>({ configPath: "tests/fixtures/d1-wrangler.json", persist: opts.at ? { path: `${opts.at}/v3` } : false, remoteBindings: false, envFiles: [] });
  const binding = opts.onRead ? countReads(local.env.DB, opts.onRead) : local.env.DB;
  const db = drizzle(withWriteMeter(withReadRetry(binding)) as never, { schema }) as unknown as DB;
  // `migrated: false`: empty, for a test that applies the migrations itself.
  if (opts.migrated !== false) await migrate(db);
  return { db, close: () => local.dispose() };
}

/** Reports the rows each statement read, as D1 bills them. */
function countReads(binding: object, onRead: (rows: number) => void): object {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wrap = (stmt: any): any => ({
    bind: (...v: unknown[]) => wrap(stmt.bind(...v)),
    all: async () => { const out = await stmt.all(); onRead(Number(out.meta?.rows_read ?? 0)); return out; },
    run: async () => { const out = await stmt.run(); onRead(Number(out.meta?.rows_read ?? 0)); return out; }, first: (c?: string) => stmt.first(c), raw: (o?: unknown) => stmt.raw(o),
    inner: stmt,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = binding as any;
  return { prepare: (q: string) => wrap(db.prepare(q)), exec: (q: string) => db.exec(q), 
    batch: async (list: { inner?: unknown }[]) => { const out = await db.batch(list.map((s) => s.inner ?? s)); for (const r of out) onRead(Number(r.meta?.rows_read ?? 0)); return out; } };
}
