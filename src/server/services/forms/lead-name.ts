import type { ActionGraphNode, FormDefinitionV2 } from "@/shared/form-engine-v2";

/** Never guess an identity from free text on an anonymous form. Only an
 * explicit mapping and a stored (visible) answer opt into name-only intake. */
export function mappedLeadName(def: FormDefinitionV2, answers: Record<string, unknown>, node: ActionGraphNode) {
  if (node.type !== "lead_upsert" || !node.enabled || node.config?.allowNameOnly !== true) return "";
  const block = def.blocks.find(b => b.id === node.config.nameField && b.type === "text");
  const value = block && answers[block.id];
  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}
