/**
 * Compact MCP transport: exposes four meta-tools over the full workspace tool registry
 * (`multies_discover_tools`, `multies_describe_tool`, `multies_call_tool`, `multies_batch_read`)
 * so token-constrained agents can inspect and run tools on demand within the exact same API key
 * or OAuth scope checks as the standard `/api/v1/mcp` endpoint.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker-provider.js";
import { StreamableHTTPTransport } from "@hono/mcp";
import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context";
import { canUseTool, toolArea, toolScope } from "../lib/api-scopes";
import { mcpPostReply, withNormalizedMcpAccept } from "./mcp-accept";
import { buildMcpServer, mcpCallContext, type Scoped } from "./mcp-server";

interface RegisteredToolEntry {
  title?: string;
  description?: string;
  inputSchema?: z.ZodType;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  enabled?: boolean;
  handler: (args: unknown, extra: unknown) => Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }>;
}

const ok = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});

const fail = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});

function visibleToolsFor(full: McpServer, actor: Scoped): Map<string, RegisteredToolEntry> {
  const raw = (full as unknown as { _registeredTools?: Record<string, RegisteredToolEntry> })._registeredTools ?? {};
  const visible = new Map<string, RegisteredToolEntry>();
  const scope = actor.scope ?? "full";
  for (const [name, entry] of Object.entries(raw)) {
    if (!entry || entry.enabled === false) continue;
    const readOnly = !!entry.annotations?.readOnlyHint;
    if (actor.toolList === "scoped" && !canUseTool(scope, name, readOnly)) continue;
    visible.set(name, entry);
  }
  return visible;
}

async function runWrappedTool(entry: RegisteredToolEntry, args: unknown, extra: unknown) {
  let parsed: unknown = args ?? {};
  if (entry.inputSchema) {
    const check = await entry.inputSchema.safeParseAsync(parsed);
    if (!check.success) {
      return fail(`invalid_arguments: ${check.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
    }
    parsed = check.data as unknown;
  }
  return entry.handler(parsed, extra);
}

export function buildCompactMcpServer(full: McpServer, deps: Context<AppEnv>["var"]["deps"], actor: Scoped, origin: string) {
  const visible = visibleToolsFor(full, actor);
  const compact = new McpServer(
    { name: "multies-compact", title: "Multies (Compact)", version: deps.config.release, websiteUrl: origin },
    {
      jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
      instructions: "Compact Multies MCP mode. Use multies_discover_tools to search available tools, multies_describe_tool for parameter JSON schemas, multies_batch_read for parallel read-only lookups, and multies_call_tool to execute one tool.",
    },
  );

  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  compact.registerTool("multies_discover_tools", {
    title: "Discover Multies tools",
    annotations: ro,
    description: "Search authorized Multies tools by keyword or area without loading all parameter schemas up front.",
    inputSchema: {
      query: z.string().max(120).optional().describe("Optional search phrase matching tool name, title, or description."),
      area: z.string().max(40).optional().describe("Optional scope area filter such as mail, tasks, chat, docs, calendar, contacts, channels, admin."),
      readOnlyOnly: z.boolean().optional().describe("When true, only return read-only tools."),
      limit: z.number().int().min(1).max(100).default(30),
    },
  }, async (input: { query?: string; area?: string; readOnlyOnly?: boolean; limit?: number }) => {
    const q = (input.query ?? "").trim().toLowerCase();
    const areaFilter = (input.area ?? "").trim().toLowerCase();
    const max = Math.min(Math.max(input.limit ?? 30, 1), 100);
    const out: { name: string; title: string; area: string; scope: string; readOnly: boolean; destructive: boolean; idempotent: boolean }[] = [];
    for (const [name, entry] of visible) {
      const readOnly = !!entry.annotations?.readOnlyHint;
      if (input.readOnlyOnly && !readOnly) continue;
      const area = toolArea(name) ?? "admin";
      if (areaFilter && area.toLowerCase() !== areaFilter) continue;
      const title = entry.title ?? name;
      const desc = entry.description ?? "";
      if (q && !name.toLowerCase().includes(q) && !title.toLowerCase().includes(q) && !desc.toLowerCase().includes(q)) continue;
      out.push({
        name,
        title,
        area,
        scope: toolScope(name, readOnly),
        readOnly,
        destructive: !!entry.annotations?.destructiveHint,
        idempotent: !!entry.annotations?.idempotentHint,
      });
      if (out.length >= max) break;
    }
    return ok({ totalAuthorized: visible.size, returned: out.length, tools: out });
  });

  compact.registerTool("multies_describe_tool", {
    title: "Describe Multies tools",
    annotations: ro,
    description: "Return full JSON schemas, descriptions, and annotations for up to 10 named Multies tools.",
    inputSchema: {
      names: z.array(z.string().min(1).max(100)).min(1).max(10),
    },
  }, async (input: { names: string[] }) => {
    const tools: Record<string, unknown>[] = [];
    const unknown: string[] = [];
    for (const name of input.names) {
      const entry = visible.get(name);
      if (!entry) {
        unknown.push(name);
        continue;
      }
      let inputJsonSchema: Record<string, unknown> = { type: "object", properties: {} };
      if (entry.inputSchema) {
        try {
          inputJsonSchema = z.toJSONSchema(entry.inputSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
        } catch {
          inputJsonSchema = { type: "object", properties: {} };
        }
      }
      const readOnly = !!entry.annotations?.readOnlyHint;
      tools.push({
        name,
        title: entry.title ?? name,
        description: entry.description ?? "",
        area: toolArea(name) ?? "admin",
        scope: toolScope(name, readOnly),
        annotations: entry.annotations ?? { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false },
        inputSchema: inputJsonSchema,
      });
    }
    return ok({ tools, ...(unknown.length ? { unknown } : {}) });
  });

  compact.registerTool("multies_call_tool", {
    title: "Call a Multies tool",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Invoke any authorized Multies tool by name with its arguments object.",
    inputSchema: {
      name: z.string().min(1).max(100),
      arguments: z.record(z.string(), z.unknown()).optional(),
    },
  }, async (input: { name: string; arguments?: Record<string, unknown> }, extra: unknown) => {
    const entry = visible.get(input.name);
    if (!entry) return fail(`unknown_tool: ${input.name} is not available for this connection.`);
    return runWrappedTool(entry, input.arguments ?? {}, extra);
  });

  compact.registerTool("multies_batch_read", {
    title: "Batch read-only Multies tools",
    annotations: ro,
    description: "Execute up to 8 read-only Multies tools in parallel. Refuses any non-read-only tool.",
    inputSchema: {
      calls: z.array(z.object({
        name: z.string().min(1).max(100),
        arguments: z.record(z.string(), z.unknown()).optional(),
      })).min(1).max(8),
    },
  }, async (input: { calls: { name: string; arguments?: Record<string, unknown> }[] }, extra: unknown) => {
    for (const c of input.calls) {
      const entry = visible.get(c.name);
      if (!entry) return fail(`unknown_tool: ${c.name} is not available for this connection.`);
      if (!entry.annotations?.readOnlyHint) {
        return fail(`read_only_required: ${c.name} is not a read-only tool and cannot run inside multies_batch_read.`);
      }
    }
    const results = await Promise.all(input.calls.map(async (c) => {
      const entry = visible.get(c.name)!;
      const res = (await runWrappedTool(entry, c.arguments ?? {}, extra)) as { isError?: boolean; content?: { type: string; text?: string }[] };
      const text = res?.content?.[0]?.text ?? "";
      let parsed: unknown = text;
      if (!res?.isError) {
        try { parsed = JSON.parse(text); } catch { /* keep text */ }
      }
      return { name: c.name, ok: !res?.isError, result: parsed };
    }));
    return ok({ results });
  });

  return compact;
}

export async function handleCompactMcp(c: Context<AppEnv>, actor: Scoped) {
  const mode = c.req.method === "POST" ? mcpPostReply(c.req.header("accept")) : "json";
  if (!mode) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Not Acceptable: request JSON or an event stream." } }, 406);
  if (c.req.method === "POST") {
    try { await c.req.raw.clone().json(); }
    catch { return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON body." } }, 400); }
  }
  const origin = new URL(c.req.url).origin;
  const full = buildMcpServer(c.var.deps, actor, origin, await mcpCallContext(c.req.raw));
  const compact = buildCompactMcpServer(full, c.var.deps, actor, origin);
  const transport = new StreamableHTTPTransport({ sessionIdGenerator: undefined, enableJsonResponse: mode === "json" });
  await compact.connect(transport);
  const res = await transport.handleRequest(c.req.method === "POST" ? withNormalizedMcpAccept(c) : c);
  return res ?? c.body(null, 202);
}
