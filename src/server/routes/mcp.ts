/**
 * The MCP endpoint. The MCP SDK is loaded on the first MCP request, not at Worker startup,
 * to keep startup inside Cloudflare's CPU limit.
 */
import type { Context } from "hono";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../context";
import type { Scoped } from "./mcp-server";
import { toolListChoice } from "../lib/api-scopes";

function isJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { return false; }
}

function isCompactRequest(c: { req: { path: string; query: (k: string) => string | undefined; header: (k: string) => string | undefined } }): boolean {
  if (c.req.path === "/mcp/compact" || c.req.path.endsWith("/mcp/compact")) return true;
  if (c.req.query("mode") === "compact") return true;
  return (c.req.header("x-multies-mcp-mode") ?? "").toLowerCase() === "compact";
}

export function registerMcpRoute(api: OpenAPIHono<AppEnv>) {
  const dispatch = async (c: Context<AppEnv>) => {
    const base = c.var.auth as Scoped;
    // T1G (T1-1): a body that is not JSON is the caller's mistake: a JSON-RPC parse error (400), never a 500.
    if (c.req.method === "POST") {
      const raw = await c.req.raw.clone().text();
      if (!isJson(raw)) return c.json({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error: the request body is not valid JSON." }, id: null }, 400);
    }
    // R37: per connection choice (?tools=scoped or ?tools=all, or the X-Multies-Tools header) beats the key's own setting.
    const choice = toolListChoice(c.req.query("tools"), c.req.header("x-multies-tools"));
    const toolList = choice ?? base.toolList;
    const actor = { ...base, toolList, sessionId: `mcp:${base.sessionId}` };
    if (isCompactRequest(c)) {
      const { handleCompactMcp } = await import("./mcp-compact");
      return handleCompactMcp(c, actor);
    }
    const { handleMcp } = await import("./mcp-server");
    return handleMcp(c, actor);
  };
  api.all("/mcp", dispatch);
  api.all("/mcp/compact", dispatch);
}
