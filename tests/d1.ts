import { getPlatformProxy } from "wrangler";
import { drizzle } from "drizzle-orm/d1";
import { migrate, schema, type DB } from "@/server/db";
import { withReadRetry } from "@/server/lib/d1-busy";
import { withWriteMeter } from "@/server/services/workspace-budget";

/**
 * Cloudflare's own D1 engine (workerd, run locally), opened the way src/entry/worker.ts opens it. The other tests use
 * better-sqlite3, which has no `batch`, so code that branches on `db.batch` runs its production half only here.
 */
export async function openD1(): Promise<{ db: DB; close: () => Promise<void> }> {
  // In memory and local only: no persisted state, no Cloudflare account, a made-up database id.
  const local = await getPlatformProxy<{ DB: object }>({ configPath: "tests/fixtures/d1-wrangler.json", persist: false, remoteBindings: false, envFiles: [] });
  const db = drizzle(withWriteMeter(withReadRetry(local.env.DB)) as never, { schema }) as unknown as DB;
  await migrate(db);
  return { db, close: () => local.dispose() };
}
