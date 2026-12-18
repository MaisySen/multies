/**
 * Module 12 Workspace AI Tool Registry: combines read-only tools and write-proposal tools,
 * filters strictly by explicit skill/routine allowlists (default: read-only unless proposals
 * are permitted), and never exposes external HTTP, webhooks, public links, or exports.
 */
import type { AiToolDef } from "../providers";
import { COMPOSIO_TOOLS } from "./composio-tools";
import { PROPOSAL_TOOLS } from "./proposal-tools";
import { READ_TOOLS } from "./read-tools";
import type { ToolContext, WorkspaceTool } from "./types";

const ALL_TOOLS: WorkspaceTool[] = [...READ_TOOLS, ...COMPOSIO_TOOLS, ...PROPOSAL_TOOLS];
const BY_NAME = new Map<string, WorkspaceTool>(ALL_TOOLS.map((t) => [t.name, t]));

/** Resolves which tool definitions are active for the current run's allowlist. */
export function activeToolsFor(allowlist: Set<string>): WorkspaceTool[] {
  const allowAllRead = allowlist.has("read") || allowlist.has("*");
  const allowAllPropose = allowlist.has("propose") || allowlist.has("*");
  return ALL_TOOLS.filter((t) => {
    if (allowlist.has(t.name)) return true;
    if (t.group === "read" && allowAllRead) return true;
    if (t.group === "propose" && allowAllPropose) return true;
    return false;
  });
}

/** Only this search intersects the entire target audience before returning content.
 * An explicit empty set must stay empty, never expand back to the default tools. */
export function effectiveToolNames(allowed: string[], channelId?: string | null, skill?: string[]): string[] {
  const constraint = skill ? new Set(activeToolsFor(new Set(skill)).map(t => t.name)) : null;
  return activeToolsFor(new Set(allowed))
    .filter(t => (!constraint || constraint.has(t.name)) && (!channelId || t.name === "search_workspace"))
    .map(t => t.name);
}

export function toAiToolDefs(tools: WorkspaceTool[]): AiToolDef[] {
  return tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
}

export async function executeWorkspaceTool(
  ctx: ToolContext,
  toolName: string,
  rawArgs: string | Record<string, unknown>,
  onTrace?: (event: "start" | "done", info: { tool: string; label: string; matchCount?: number; ms?: number }) => void,
): Promise<{ ok: boolean; output: Record<string, unknown>; parseError?: boolean }> {
  const tool = BY_NAME.get(toolName);
  const allowed = activeToolsFor(ctx.allowedTools).some((t) => t.name === toolName);
  if (!tool || !allowed || (ctx.audienceChannelId && toolName !== "search_workspace")) {
    return {
      ok: false,
      output: { error: `Tool "${toolName}" is not available or not allowed in this context.` },
    };
  }

  let parsedArgs: Record<string, unknown>;
  if (typeof rawArgs === "string") {
    try {
      const p = JSON.parse(rawArgs || "{}") as unknown;
      if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("Arguments must be a JSON object");
      parsedArgs = p as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        parseError: true,
        output: { error: `Malformed JSON arguments for ${toolName}. Re-issue with a valid JSON object matching schema.` },
      };
    }
  } else {
    parsedArgs = rawArgs;
  }

  const label = `${tool.name}${parsedArgs.project ? ` (${String(parsedArgs.project)})` : parsedArgs.query ? ` ("${String(parsedArgs.query).slice(0, 40)}")` : ""}`;
  onTrace?.("start", { tool: tool.name, label });
  const t0 = Date.now();
  try {
    const out = await tool.execute(ctx, parsedArgs);
    const ms = Date.now() - t0;
    const matchCount = typeof out.totalCount === "number"
      ? out.totalCount
      : Array.isArray(out.items) ? out.items.length : undefined;
    ctx.toolTraces.push({ tool: tool.name, label, matchCount, ms, ok: !out.error });
    onTrace?.("done", { tool: tool.name, label, matchCount, ms });
    return { ok: !out.error, output: out };
  } catch (err) {
    const ms = Date.now() - t0;
    ctx.toolTraces.push({ tool: tool.name, label, ms, ok: false });
    onTrace?.("done", { tool: tool.name, label, ms });
    return {
      ok: false,
      output: { error: err instanceof Error ? err.message.slice(0, 200) : "Tool failed" },
    };
  }
}
