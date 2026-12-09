import { and, eq, inArray, sql, type SQLWrapper } from "drizzle-orm";
import type { DB } from "../db";
import { operatorAccessAudit as audit } from "../db/schema";

const INITIAL_GRANT = "first_operator_v1_initial_grant";
const LEGACY_DECISIONS = [INITIAL_GRANT, "first_operator_v1_disable", "first_operator_v1_end_sessions"];
const RELEASE_ACTOR_PREFIX = "release-owner:first-operator:";

/** The same earlier cutoff rule serves both sign-in and the atomic owner-safety predicate. */
export function legacyOwnerDenials(db: DB, userId: string | SQLWrapper) {
  return db.select({ id: audit.id }).from(audit).where(and(eq(audit.targetId, userId), inArray(audit.id, LEGACY_DECISIONS), sql`
    case when ${audit.id} = ${INITIAL_GRANT} and ${audit.action} = 'role_change'
      and ${audit.requestedOperator} = 1 and ${audit.outcome} = 'applied'
      and substr(${audit.actorId}, 1, ${RELEASE_ACTOR_PREFIX.length}) = ${RELEASE_ACTOR_PREFIX}
    then 0 else 1 end = 1
  `)).limit(1);
}

/** Preserve the deployed owner's deny rule. It cannot grant a role, satisfy MFA, or reopen recovery. */
export async function legacyOwnerAccessPermits(db: DB, userId: string): Promise<boolean> {
  try {
    return !(await legacyOwnerDenials(db, userId).get());
  } catch {
    // A missing or unavailable ledger must not turn a previous denial into access.
    return false;
  }
}
