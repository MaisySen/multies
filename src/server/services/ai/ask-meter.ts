/**
 * R110 Ask meter: extracted so Workspace AI routing and Ask service share caps without a circular dependency.
 */
import { sql } from "drizzle-orm";
import type { Deps } from "../../context";
import type { PlanId } from "@/shared/plans";
import { dayKeyInZone } from "@/shared/teamai-td8";
import { adjustRow, planOf, reserve, reserveRow } from "../tools/ai-meter";
import { dayOf } from "../tools/usage";

export const ASK_DAILY_QUESTIONS: Record<PlanId, number> = {
  starter: 15,
  pro: 40,
  business: 80,
  enterprise: 250,
  owner: 1000,
};
export const ASK_GLOBAL_DAILY_UNITS = 2_500;
export const ASK_GLOBAL_ROW = "ask:*";
export const askRow = (orgId: string) => `ask:${orgId}`;

async function orgTimezone(deps: Deps, orgId: string): Promise<string> {
  const [o] = await deps.db.all<{ timezone: string | null }>(sql`select timezone from organizations where id = ${orgId} limit 1`);
  return o?.timezone || "UTC";
}

export interface AskUsage { used: number; cap: number; left: number; reached: boolean }

export async function askUsage(deps: Deps, orgId: string): Promise<AskUsage> {
  const utcDay = dayOf(deps.now());
  const [tz, plan] = await Promise.all([orgTimezone(deps, orgId), planOf(deps, orgId)]);
  const orgDay = dayKeyInZone(deps.now().getTime(), tz);
  const rows = await deps.db.all<{ org_id: string; units: number }>(
    sql`select org_id, units from ai_usage_daily where (day = ${orgDay} and org_id = ${askRow(orgId)}) or (day = ${utcDay} and org_id = ${ASK_GLOBAL_ROW})`,
  );
  const used = rows.find((r) => r.org_id === askRow(orgId))?.units ?? 0;
  const global = rows.find((r) => r.org_id === ASK_GLOBAL_ROW)?.units ?? 0;
  const cap = ASK_DAILY_QUESTIONS[plan];
  const reached = used >= cap || global >= ASK_GLOBAL_DAILY_UNITS - 60;
  return { used, cap, left: reached ? 0 : Math.max(0, cap - used), reached };
}

/** Counts one question and its units against every cap before the call; gives everything back when any cap says no. */
export async function reserveAsk(deps: Deps, orgId: string, plan: PlanId, units: number, day: string, orgDay = day): Promise<boolean> {
  if (!(await reserveRow(deps, orgDay, askRow(orgId), 1, ASK_DAILY_QUESTIONS[plan]))) return false;
  if (!(await reserveRow(deps, day, ASK_GLOBAL_ROW, units, ASK_GLOBAL_DAILY_UNITS))) {
    await adjustRow(deps, orgDay, askRow(orgId), -1, true);
    return false;
  }
  if (await reserve(deps, orgId, plan, units, day)) {
    await adjustRow(deps, day, ASK_GLOBAL_ROW, -units, true);
    await adjustRow(deps, orgDay, askRow(orgId), -1, true);
    return false;
  }
  return true;
}

export async function settleAsk(deps: Deps, orgId: string, day: string, reserved: number, actual: number) {
  const delta = Math.min(reserved, actual) - reserved;
  if (!delta) return;
  await adjustRow(deps, day, orgId, delta);
  await adjustRow(deps, day, "*", delta);
  await adjustRow(deps, day, ASK_GLOBAL_ROW, delta);
}
