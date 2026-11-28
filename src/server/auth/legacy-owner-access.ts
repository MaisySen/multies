/**
 * OPS1 live security parity: preserves the 0171 operator_access_audit cutoff so a revoked or incomplete legacy
 * first-operator grant cannot grant Console access or sustain an active impersonation. Fails closed if the audit
 * table cannot be queried.
 */
import { and, eq, sql, type AnyColumn } from "drizzle-orm";
import type { DB } from "../db";
import { operatorAccessAudit } from "../db/schema";
import { inIds } from "../lib/sql-chunks";

const INITIAL_GRANT_ID = "first_operator_v1_initial_grant";
const FIRST_OPERATOR_AUDIT_IDS = [
  INITIAL_GRANT_ID,
  "first_operator_v1_disable",
  "first_operator_v1_end_sessions",
];
const RELEASE_OWNER_PREFIX = "release-owner:first-operator:";

/** Subquery returning a row when `targetId` has an operator_access_audit block or incomplete initial grant. */
export function legacyOwnerAccessBlockedQuery(db: Pick<DB, "select">, targetId: string | AnyColumn) {
  const targetCond = typeof targetId === "string"
    ? eq(operatorAccessAudit.targetId, targetId)
    : sql`${operatorAccessAudit.targetId} = ${targetId}`;
  return db
    .select({ id: operatorAccessAudit.id })
    .from(operatorAccessAudit)
    .where(and(
      targetCond,
      inIds(operatorAccessAudit.id, FIRST_OPERATOR_AUDIT_IDS),
      sql`case when ${operatorAccessAudit.id} = ${INITIAL_GRANT_ID} and ${operatorAccessAudit.action} = 'role_change' and ${operatorAccessAudit.requestedOperator} = 1 and ${operatorAccessAudit.outcome} = 'applied' and substr(${operatorAccessAudit.actorId}, 1, ${RELEASE_OWNER_PREFIX.length}) = ${RELEASE_OWNER_PREFIX} then 0 else 1 end = 1`,
    ))
    .limit(1);
}

/** False when `targetId` is cut off by operator_access_audit (or if the audit table check fails). */
export async function legacyOwnerAccessAllowed(db: Pick<DB, "select">, targetId: string): Promise<boolean> {
  try {
    return !(await legacyOwnerAccessBlockedQuery(db, targetId).get());
  } catch {
    return false;
  }
}
