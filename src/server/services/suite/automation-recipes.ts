/**
 * R24.4 Automation recipes: list them with their on state, and turn one on. Turning a recipe on
 * writes normal automation rows (one per rule of the recipe) through createAutomation, so every
 * check of the engine applies: ids from another workspace are refused, read only keys can't write.
 * The recipe's key rides in conditions.recipe; no new column.
 */
import { and, eq, isNull } from "drizzle-orm";
import type { Deps } from "../../context";
import { automations, flows } from "../../db/schema";
import { HttpError, notFound } from "../../lib/errors";
import { AUTOMATION_RECIPES, fillRecipe, recipeByKey, RECIPE_CATEGORIES } from "@/shared/automation-recipes";
import { FLOW_TEMPLATES, type CrmFlowTrigger, type FlowGraph } from "@/shared/flows";
import { createAutomation, updateAutomation, type Automation } from "./automations";
import { assertWritable, type SuiteActor } from "./common";
import { createFlow, updateFlow } from "./flows";
import { isWorkspaceAdminRole } from "@/shared/roles";

export function canManageAutomations(a: SuiteActor) {
  return !a.agentId && isWorkspaceAdminRole(a.role);
}

/** Every recipe with whether it is on here and the rule ids it made. Reads one table; writes nothing. */
export async function listRecipes(deps: Deps, actor: SuiteActor) {
  const rows = await deps.db.select({ id: automations.id, conditions: automations.conditions, enabled: automations.enabled }).from(automations)
    .where(and(eq(automations.orgId, actor.orgId), isNull(automations.deletedAt)));
  const byKey = new Map<string, { id: string; enabled: boolean }[]>();
  for (const r of rows) {
    const key = (JSON.parse(r.conditions) as { recipe?: unknown }).recipe;
    if (typeof key === "string") byKey.set(key, [...(byKey.get(key) ?? []), { id: r.id, enabled: r.enabled }]);
  }
  return {
    categories: RECIPE_CATEGORIES,
    canManage: canManageAutomations(actor) && actor.scope !== "read",
    recipes: AUTOMATION_RECIPES.map((r) => {
      const made = byKey.get(r.key) ?? [];
      return { ...r, added: made.length > 0, on: made.some((m) => m.enabled), automationIds: made.map((m) => m.id) };
    }),
  };
}

/**
 * Turns a recipe on with its blanks filled. When it is already added, its rules are switched on
 * again (blanks given then replace the old ones on each rule). Answers the rules it made or changed.
 */
export async function enableRecipe(deps: Deps, actor: SuiteActor, key: string, blanks: Record<string, unknown> = {}) {
  assertWritable(actor);
  if (!canManageAutomations(actor)) throw new HttpError(403, "forbidden", "Only workspace admins can turn on recipes.");
  const recipe = recipeByKey(key);
  if (!recipe) throw notFound("Recipe");
  let rules;
  try { rules = fillRecipe(recipe, blanks); } catch (err) { throw new HttpError(422, "validation_failed", (err as Error).message); }
  const existing = (await listRecipes(deps, actor)).recipes.find((r) => r.key === key)!.automationIds;
  const out: Automation[] = [];
  if (existing.length === rules.length) {
    for (const [i, id] of existing.entries()) out.push(await updateAutomation(deps, actor, id, { enabled: true, ...(recipe.blanks.length ? { conditions: rules[i].conditions, actionConfig: rules[i].actionConfig } : {}) }));
    return { recipe: key, automations: out, created: false };
  }
  for (const r of rules) {
    out.push(await createAutomation(deps, actor, { name: recipe.name.slice(0, 120), trigger: r.trigger, conditions: r.conditions, action: r.action, actionConfig: r.actionConfig, enabled: true }));
  }
  return { recipe: key, automations: out, created: true };
}

export interface CrmStarterRecipe {
  key: "lead_content_viewed_alert" | "lead_escalated_followup";
  category: "CRM";
  name: string;
  description: string;
  trigger: CrmFlowTrigger;
  icon: string;
  graph: FlowGraph;
}

const CRM_RECIPE_META: Record<CrmStarterRecipe["key"], { icon: string }> = {
  lead_content_viewed_alert: { icon: "Eye" },
  lead_escalated_followup: { icon: "Siren" },
};

/** Starter CRM automation recipes backed by Flows triggers. */
export const CRM_STARTER_RECIPES: CrmStarterRecipe[] = (
  ["lead_content_viewed_alert", "lead_escalated_followup"] as const
).map((key) => {
  const tpl = FLOW_TEMPLATES.find((t) => t.key === key)!;
  return {
    key,
    category: "CRM",
    name: tpl.name,
    description: tpl.description,
    trigger: tpl.trigger as CrmFlowTrigger,
    icon: CRM_RECIPE_META[key].icon,
    graph: tpl.graph,
  };
});

/** Lists starter CRM flow recipes with their current workspace enabled state. */
export async function listCrmStarterRecipes(deps: Deps, actor: SuiteActor) {
  const rows = await deps.db
    .select({ id: flows.id, name: flows.name, triggerKind: flows.triggerKind, enabled: flows.enabled })
    .from(flows)
    .where(and(eq(flows.orgId, actor.orgId), isNull(flows.deletedAt)))
    .all();

  return {
    canManage: canManageAutomations(actor) && actor.scope !== "read",
    recipes: CRM_STARTER_RECIPES.map((r) => {
      const matched = rows.filter((f) => f.name === r.name && f.triggerKind === r.trigger);
      return {
        ...r,
        added: matched.length > 0,
        on: matched.some((m) => m.enabled),
        flowIds: matched.map((m) => m.id),
      };
    }),
  };
}

/** Creates and enables a starter CRM flow recipe (or turns it back on if already added). */
export async function enableCrmStarterRecipe(
  deps: Deps,
  actor: SuiteActor,
  key: string,
) {
  assertWritable(actor);
  if (!canManageAutomations(actor)) {
    throw new HttpError(403, "forbidden", "Only workspace admins can turn on recipes.");
  }
  const recipe = CRM_STARTER_RECIPES.find((r) => r.key === key);
  if (!recipe) throw notFound("Recipe");

  const existing = (await listCrmStarterRecipes(deps, actor)).recipes.find((r) => r.key === key);
  if (existing && existing.flowIds.length > 0) {
    const updated = await updateFlow(deps, actor, existing.flowIds[0], { enabled: true });
    return { recipe: key, flow: updated.flow, created: false };
  }

  const created = await createFlow(deps, actor, {
    name: recipe.name,
    description: recipe.description,
    graph: recipe.graph,
  });
  const enabled = await updateFlow(deps, actor, created.flow.id, { enabled: true });
  return { recipe: key, flow: enabled.flow, created: true };
}
