import { sql } from "drizzle-orm";
import type { Deps } from "../context";

/**
 * Mnet control's registry, held in Multies (contract Addendum 2): one encrypted blob per stored generation of one
 * control deployment (scope). Multies never decodes, parses or logs a blob; it only orders writes so that two control
 * instances can never both store on top of the same generation, and keeps a few older generations for recovery.
 */

export const MNET_STATE_SCOPE = /^[a-z0-9][a-z0-9.-]{0,62}$/;
export const MNET_STATE_MAX_CHARS = 900_000;
/** A stored write is kept while it is among the newest 5, or the newest of one of the last 7 UTC days. */
const KEEP_NEWEST = 5;
const KEEP_DAYS = 7;
/** Deployments (scopes) one Multies holds state for. */
const MAX_SCOPES = 4;
const DAY_MS = 86_400_000;

export interface StateHead { generation: number; epoch: number; writeId: string }
export interface StoredState extends StateHead { data: string; sha256: string }

export interface StateWrite {
  base: number;
  /** The epoch of a normal write, or null for a claim. */
  epoch: number | null;
  writeId: string;
  writer: string;
  sha256: string;
  data: string;
}

export type StateWriteResult =
  | { status: 200; generation: number; epoch: number }
  | { status: 409; code: "state_superseded"; generation: number; epoch: number }
  | { status: 409; code: "state_scope_limit" }
  | { status: 412; code: "state_conflict"; generation: number; epoch: number; writeId: string };

const changed = (r: unknown) => Number((r as { changes?: number }).changes ?? (r as { meta?: { changes?: number } }).meta?.changes ?? 0);

/** The newest stored generation's numbers, without its blob. */
export async function readHead(d: Deps, scope: string): Promise<StateHead | null> {
  const row = await d.db.get<{ generation: number; epoch: number; write_id: string }>(
    sql`SELECT generation, epoch, write_id FROM mnet_control_state WHERE scope = ${scope} ORDER BY generation DESC LIMIT 1`);
  return row ? { generation: Number(row.generation), epoch: Number(row.epoch), writeId: row.write_id } : null;
}

/**
 * The newest blob for the scope. With no row: "none" when nothing depends on it yet, "missing" when an active Mnet
 * enrollment exists (control lost a registry it must have had, so starting empty would silently drop devices) unless
 * control asks to start anyway.
 */
export async function readState(d: Deps, scope: string, force: boolean): Promise<StoredState | "none" | "missing"> {
  const row = await d.db.get<{ generation: number; epoch: number; write_id: string; sha256: string; data: string }>(
    sql`SELECT generation, epoch, write_id, sha256, data FROM mnet_control_state WHERE scope = ${scope} ORDER BY generation DESC LIMIT 1`);
  if (row) return { generation: Number(row.generation), epoch: Number(row.epoch), writeId: row.write_id, sha256: row.sha256, data: row.data };
  if (force) return "none";
  const active = await d.db.get<{ one: number }>(sql`SELECT 1 AS one FROM mnet_enrollments WHERE status = 'active' LIMIT 1`);
  return active ? "missing" : "none";
}

/** Decisions a to c of the contract against a head (generation 0, epoch 0 when the scope has none). */
function refuse(head: StateHead, w: StateWrite): StateWriteResult | null {
  if (head.writeId && head.writeId === w.writeId) return { status: 200, generation: head.generation, epoch: head.epoch };
  if (w.epoch !== null && head.epoch > w.epoch) return { status: 409, code: "state_superseded", generation: head.generation, epoch: head.epoch };
  if (head.generation !== w.base || (w.epoch !== null && (w.epoch !== head.epoch || w.base === 0))) {
    return { status: 412, code: "state_conflict", generation: head.generation, epoch: head.epoch, writeId: head.writeId };
  }
  return null;
}

const EMPTY: StateHead = { generation: 0, epoch: 0, writeId: "" };

/**
 * Stores one write, or says why not. The store is a single INSERT .. SELECT .. WHERE that tests the head again inside
 * itself, so of two concurrent writes on one base exactly one is stored; the other is answered from a fresh head.
 */
export async function writeState(d: Deps, scope: string, w: StateWrite): Promise<StateWriteResult> {
  const head = (await readHead(d, scope)) ?? EMPTY;
  const early = refuse(head, w);
  if (early) return early;
  const claim = w.epoch === null;
  const generation = w.base + 1;
  const epoch = claim ? head.epoch + 1 : head.epoch;
  const now = d.now().getTime();
  // A new deployment may start only while fewer than MAX_SCOPES hold state.
  const newScope = w.base === 0 && head.generation === 0;
  if (newScope && claim) {
    const scopes = await d.db.get<{ n: number }>(sql`SELECT COUNT(DISTINCT scope) AS n FROM mnet_control_state`);
    if (Number(scopes?.n ?? 0) >= MAX_SCOPES) return { status: 409, code: "state_scope_limit" };
  }
  let stored = 0;
  try {
    stored = changed(await d.db.run(sql`INSERT INTO mnet_control_state (scope, generation, epoch, write_id, writer, sha256, size, created_at, data)
      SELECT ${scope}, ${generation}, ${epoch}, ${w.writeId}, ${w.writer}, ${w.sha256}, ${w.data.length}, ${now}, ${w.data}
      WHERE COALESCE((SELECT generation FROM mnet_control_state WHERE scope = ${scope} ORDER BY generation DESC LIMIT 1), 0) = ${head.generation}
        AND COALESCE((SELECT epoch FROM mnet_control_state WHERE scope = ${scope} ORDER BY generation DESC LIMIT 1), 0) = ${head.epoch}
        AND (${newScope ? 1 : 0} = 0 OR (SELECT COUNT(DISTINCT scope) FROM mnet_control_state) < ${MAX_SCOPES})`));
  } catch (err) {
    // Two writers on one base: the loser's primary key collides. Anything else is a real database failure.
    if (!/UNIQUE|PRIMARY KEY|constraint/i.test(String((err as Error)?.message ?? err))) throw err;
  }
  if (stored !== 1) {
    const fresh = (await readHead(d, scope)) ?? EMPTY;
    return refuse(fresh, w) ?? (newScope && claim ? { status: 409, code: "state_scope_limit" } : { status: 412, code: "state_conflict", generation: fresh.generation, epoch: fresh.epoch, writeId: fresh.writeId });
  }
  await pruneState(d, scope, now).catch(() => undefined);
  return { status: 200, generation, epoch };
}

/** Keeps the newest 5 generations and the newest generation of each of the last 7 UTC days. Never the newest row. */
export async function pruneState(d: Deps, scope: string, now: number): Promise<void> {
  const since = (Math.floor(now / DAY_MS) - (KEEP_DAYS - 1)) * DAY_MS;
  // Integer literals, not bound numbers: a driver may bind a number as a REAL, and REAL division would put every row
  // in a day of its own.
  await d.db.run(sql`DELETE FROM mnet_control_state WHERE scope = ${scope}
    AND generation NOT IN (SELECT generation FROM mnet_control_state WHERE scope = ${scope} ORDER BY generation DESC LIMIT ${sql.raw(String(KEEP_NEWEST))})
    AND generation NOT IN (SELECT MAX(generation) FROM mnet_control_state WHERE scope = ${scope} AND created_at >= ${since}
      GROUP BY CAST(created_at AS INTEGER) / ${sql.raw(String(DAY_MS))})`);
}
