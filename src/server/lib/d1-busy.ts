/**
 * R28 (found by Haajir, tsk_0mvomqzifj95btq7snu): a database that is briefly unavailable is a 503, not a 500.
 *
 * At 02:20 UTC on 26 Oct 2026 a `wrangler d1 export` of the production database ran. D1 blocks
 * queries for the length of an export, so three writes failed within seconds and the API answered
 * 500 "Something went wrong". Those failures are not bugs: the client should wait and try again.
 * The error handler answers them with 503, `Retry-After` and the code "busy", and they are logged
 * as warnings instead of being sent to error tracking. Every other error stays a 500 and still
 * goes to error tracking, so real bugs are not hidden.
 *
 * The messages are Cloudflare's documented D1 errors that are safe to retry
 * (developers.cloudflare.com/d1/observability/debug-d1/), plus SQLite's busy and locked errors
 * for the self hosted Node build. Drizzle wraps the driver's error as `cause`, so the chain is read.
 */

export type BusyKind = "export" | "overloaded" | "network" | "reset" | "locked" | "unavailable";

const CLASSES: { kind: BusyKind; pattern: RegExp; retryAfter: number }[] = [
  // "D1_ERROR: Currently processing a long-running export." An export can take a minute or more.
  { kind: "export", pattern: /long[- ]running export|export (is )?(currently )?(in progress|running)|processing (an? )?(long[- ]running )?export/i, retryAfter: 30 },
  // "D1 DB is overloaded. Too many requests queued." and "Requests queued for too long."
  { kind: "overloaded", pattern: /\boverloaded\b|too many requests( queued)?|requests? queued for too long|capacity temporarily exceeded|too busy|throttl|rate[- ]limit|query timeout/i, retryAfter: 5 },
  // "D1_ERROR: Network connection lost." and "Cannot resolve D1 DB due to transient issue on remote node."
  { kind: "network", pattern: /network connection lost|transient issue on remote node|cannot resolve d1 db|connection reset|econnreset|socket hang up/i, retryAfter: 2 },
  // "Internal error while starting up D1 DB storage caused object to be reset.", "D1 DB storage operation
  // exceeded timeout which caused object to be reset.", "Durable Object reset because its code was updated."
  { kind: "reset", pattern: /caused object to be reset|object (was )?reset because its code was updated|code (was|has been) updated, this version can no longer access storage|D1_RESET_DO|starting up D1 DB/i, retryAfter: 2 },
  // SQLite (self hosted): SQLITE_BUSY, SQLITE_LOCKED, "database is locked".
  { kind: "locked", pattern: /SQLITE_BUSY|SQLITE_LOCKED|database (table )?is locked/i, retryAfter: 2 },
  // Any other D1 error that says it is temporary.
  { kind: "unavailable", pattern: /D1_ERROR.*(temporarily unavailable|try again later|please retry|internal error)|internal error;\s*reference\s*=/i, retryAfter: 5 },
];

/** The busy class of an error (or of its causes), or null for every other error. */
export function d1BusyKind(err: unknown): { kind: BusyKind; retryAfter: number } | null {
  let cur: unknown = err;
  for (let depth = 0; cur && depth < 5; depth++) {
    const code = typeof (cur as { code?: unknown }).code === "string" ? (cur as { code: string }).code : "";
    const message = cur instanceof Error ? cur.message : typeof cur === "string" ? cur : typeof (cur as { message?: unknown }).message === "string" ? (cur as { message: string }).message : "";
    const text = `${code} ${message}`;
    for (const c of CLASSES) if (c.pattern.test(text)) return { kind: c.kind, retryAfter: c.retryAfter };
    cur = typeof cur === "object" ? (cur as { cause?: unknown }).cause : undefined;
  }
  return null;
}

export const isD1BusyError = (err: unknown) => d1BusyKind(err) !== null;

export const BUSY_MESSAGE = "The database is busy for a moment. Please try again in a few seconds.";
export const busyBody = (kind: BusyKind) => ({ error: { code: "busy", message: BUSY_MESSAGE, details: { reason: kind } } });

const READ_ONLY_SQL = /^\s*select\b/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Stmt = { bind?: (...args: unknown[]) => Stmt; all?: (...a: unknown[]) => Promise<unknown>; raw?: (...a: unknown[]) => Promise<unknown>; first?: (...a: unknown[]) => Promise<unknown> };

/**
 * Reads retry up to `retries` times (default 2) with exponential backoff when D1 is briefly unavailable
 * (a lost connection or a reset usually clears quickly). Only plain SELECT statements (and read-only
 * `batch` calls) retry, so a write is never sent twice. The real statement objects are kept, so D1's
 * batch() still receives D1 statements.
 */
export function withReadRetry<T extends object>(db: T, opts: { delayMs?: number; retries?: number; wait?: (ms: number) => Promise<void>; onRetry?: (kind: BusyKind) => void } = {}): T {
  const d = db as T & { prepare?: (sql: string) => Stmt; batch?: (stmts: object[]) => Promise<unknown>; __readRetry?: boolean };
  if (typeof d.prepare !== "function" || d.__readRetry) return db;
  const delay = opts.delayMs ?? 150;
  const retries = Math.max(0, opts.retries ?? 2);
  const wait = opts.wait ?? sleep;
  const jitter = opts.wait ? () => 0 : () => Math.floor(Math.random() * 50);
  const prepare = d.prepare.bind(db);
  const stmtSql = new WeakMap<object, string>();
  const runRead = async <R>(fn: () => Promise<R>): Promise<R> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        const busy = d1BusyKind(err);
        if (!busy || busy.kind === "export" || attempt >= retries) throw err;
        opts.onRetry?.(busy.kind);
        await wait(delay * 2 ** attempt + jitter());
      }
    }
  };
  const wrap = (stmt: Stmt, sql: string): Stmt => {
    if (!stmt || typeof stmt !== "object") return stmt;
    stmtSql.set(stmt, sql);
    if (typeof stmt.bind === "function") {
      const bind = stmt.bind.bind(stmt);
      stmt.bind = (...args: unknown[]) => wrap(bind(...args), sql);
    }
    if (!READ_ONLY_SQL.test(sql)) return stmt;
    for (const m of ["all", "raw", "first"] as const) {
      const fn = stmt[m];
      if (typeof fn !== "function") continue;
      const call = fn.bind(stmt);
      stmt[m] = (...args: unknown[]) => runRead(() => call(...args));
    }
    return stmt;
  };
  try {
    Object.defineProperty(d, "prepare", { value: (sql: string) => wrap(prepare(sql), sql), configurable: true, writable: true });
    if (typeof d.batch === "function") {
      const batch = d.batch.bind(db);
      Object.defineProperty(d, "batch", {
        value: (stmts: object[]) => {
          const readOnly = stmts.length > 0 && stmts.every((s) => READ_ONLY_SQL.test(stmtSql.get(s) ?? ""));
          return readOnly ? runRead(() => batch(stmts)) : batch(stmts);
        },
        configurable: true,
        writable: true,
      });
    }
    Object.defineProperty(d, "__readRetry", { value: true });
  } catch { /* a binding that can't be extended works as before, without the retry */ }
  return db;
}
