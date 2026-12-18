/**
 * R110 Ask meter: extracted so Workspace AI routing and Ask service share caps without a circular dependency.
 */
import { sql } from "drizzle-orm";
import type { Deps } from "../../context";
import type { PlanId } from "@/shared/plans";
import { dayKeyInZone } from "@/shared/teamai-td8";
import { AI_DAILY_UNITS, GLOBAL_ROW, globalCap, adjustRow, planOf, reserve, reserveRow } from "../tools/ai-meter";
import type { AskLimit, AskUsage } from "@/shared/ask-usage";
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

export type { AskUsage };

export async function askUsage(deps: Deps, orgId: string): Promise<AskUsage> {
  const utcDay = dayOf(deps.now());
  const [tz, plan] = await Promise.all([orgTimezone(deps, orgId), planOf(deps, orgId)]);
  const orgDay = dayKeyInZone(deps.now().getTime(), tz);
  const rows = await deps.db.all<{ org_id: string; units: number }>(
    sql`select org_id, units from ai_usage_daily where (day = ${orgDay} and org_id = ${askRow(orgId)}) or (day = ${utcDay} and org_id in (${ASK_GLOBAL_ROW}, ${GLOBAL_ROW}, ${orgId}))`,
  );
  const used = rows.find((r) => r.org_id === askRow(orgId))?.units ?? 0;
  const units = (id: string) => rows.find((r) => r.org_id === id)?.units ?? 0;
  const cap = ASK_DAILY_QUESTIONS[plan];
  const blocker: AskLimit | undefined = used >= cap ? "questions"
    : units(orgId) >= AI_DAILY_UNITS[plan] ? "workspace_compute"
    : units(ASK_GLOBAL_ROW) >= ASK_GLOBAL_DAILY_UNITS || units(GLOBAL_ROW) >= globalCap(deps) ? "service_compute"
    : undefined;
  return { used, cap, left: Math.max(0, cap - used), reached: !!blocker, ...(blocker ? { blocker } : {}) };
}

/** Count a question once, but reserve model capacity on every turn. Roll back each hold on refusal. */
export async function reserveAskTurn(
  deps: Deps, orgId: string, plan: PlanId, units: number, day: string, orgDay: string | null,
): Promise<AskLimit | "too_big" | null> {
  if (orgDay && !(await reserveRow(deps, orgDay, askRow(orgId), 1, ASK_DAILY_QUESTIONS[plan]))) return "questions";
  const releaseQuestion = () => orgDay ? adjustRow(deps, orgDay, askRow(orgId), -1, true) : Promise.resolve();
  if (!(await reserveRow(deps, day, ASK_GLOBAL_ROW, units, ASK_GLOBAL_DAILY_UNITS))) {
    await releaseQuestion();
    return "service_compute";
  }
  const refused = await reserve(deps, orgId, plan, units, day);
  if (refused) {
    await adjustRow(deps, day, ASK_GLOBAL_ROW, -units, true);
    await releaseQuestion();
    return refused.reason === "workspace_limit" ? "workspace_compute" : refused.reason === "too_big" ? "too_big" : "service_compute";
  }
  return null;
}

export async function reserveAsk(deps: Deps, orgId: string, plan: PlanId, units: number, day: string, orgDay = day): Promise<boolean> {
  return !(await reserveAskTurn(deps, orgId, plan, units, day, orgDay));
}
