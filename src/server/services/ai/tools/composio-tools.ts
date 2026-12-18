/**
 * Connected external app tools for Workspace AI (Module 12).
 * Reads run read-only connected app actions with source registration & egress scrubbing;
 * external write/mutation actions ALWAYS go through high-impact Preview Card proposals.
 */
import type { AuthContext } from "../../../context";
import { scrubSensitiveEgress } from "../../../lib/ai-egress-scrub";
import { isReadOnlyToolSlug } from "../../integrations/composio";
import {
  appLabel,
  executeAccountTool,
  listAccountTools,
  listAccounts,
  ownAccount,
  platformForId,
  statusOf,
} from "../../integrations/service";
import { createProposalRow } from "./proposal-tools";
import { registerSource, strArg, type ToolContext, type WorkspaceTool } from "./types";

function authFromCtx(ctx: ToolContext): AuthContext {
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    email: ctx.actor.email,
    name: ctx.actor.name,
    role: ctx.actor.role ?? "member",
    sessionId: "",
  };
}

function recordObj(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { /* ignore invalid JSON */ }
  }
  return {};
}

/** Only link to a specific native record returned by the matching provider.
 * Search lists and unknown response shapes keep the connection link. */
export function connectedRecordLink(slug: string, data: Record<string, unknown>): string {
  const fallback = "/app/settings/apps";
  const obj = recordObj(data.response_data ?? data);
  const raw = slug.startsWith("GITHUB_") ? obj.html_url : obj.url;
  if (typeof raw !== "string" || raw.length > 1024) return fallback;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return fallback;
    const supported = (slug.startsWith("GITHUB_") && url.hostname === "github.com"
      && /^\/[\w.-]+\/[\w.-]+\/(issues|pull|commit)\/[\da-f]+\/?$/i.test(url.pathname))
      || (slug.startsWith("CLICKUP_") && url.hostname === "app.clickup.com" && /^\/t\/(?:\d+\/)?[\w-]+\/?$/.test(url.pathname))
      || (slug.startsWith("NOTION_") && ["notion.so", "www.notion.so"].includes(url.hostname)
        && /\/[\w%-]*[\da-f]{32}\/?$/i.test(url.pathname));
    return supported ? url.origin + url.pathname : fallback;
  } catch { return fallback; }
}

export const COMPOSIO_TOOLS: WorkspaceTool[] = [
  {
    name: "list_connected_apps",
    group: "read",
    description: "List connected external apps in this workspace (e.g. Slack, GitHub, Jira, HubSpot, Notion, ClickUp) and their active accounts. Use before reading or proposing an external app action.",
    parameters: {
      type: "object",
      properties: {
        includeToolsForAccountId: { type: "string", description: "Optional connected account id to also list available actions for that app." },
        toolSearch: { type: "string", description: "Optional keyword filter when listing actions for an account." },
      },
    },
    execute: async (ctx, args) => {
      if (!ctx.deps.config.integrations.composio) {
        return { configured: false, accounts: [], note: "Connected app integrations are not enabled for this workspace." };
      }
      const auth = authFromCtx(ctx);
      const accounts = await listAccounts(ctx.deps, auth, { readOnly: true });
      const active = accounts.filter((a) => a.status === "active").map((a) => ({
        id: a.id,
        app: a.app,
        appName: a.appName,
        label: a.label,
        name: a.name ?? null,
        status: a.status,
      }));
      const acctId = strArg(args, "includeToolsForAccountId", 64);
      let tools: { slug: string; name: string; description: string; readOnly: boolean }[] | undefined;
      if (acctId) {
        const search = strArg(args, "toolSearch", 80) || undefined;
        const listed = await listAccountTools(ctx.deps, auth, acctId, search).catch(() => null);
        tools = listed?.tools.slice(0, 30).map((t) => ({
          slug: t.slug,
          name: t.name,
          description: t.description.slice(0, 180),
          readOnly: isReadOnlyToolSlug(t.slug),
        }));
      }
      return {
        configured: true,
        accounts: active,
        ...(tools ? { toolsForAccount: { accountId: acctId, tools } } : {}),
      };
    },
  },
  {
    name: "run_connected_app_read",
    group: "read",
    description: "Execute a READ-ONLY action on a connected external app (e.g. GET_, LIST_, FETCH_, SEARCH_, FIND_). Never use for writes; use propose_connected_app_action instead.",
    parameters: {
      type: "object",
      properties: {
        accountId: { type: "string", description: "Connected account id from list_connected_apps." },
        toolSlug: { type: "string", description: "Read-only action identifier (for example GITHUB_LIST_REPOSITORIES or SLACK_LIST_CHANNELS)." },
        args: { type: "object", description: "Arguments matching the action parameters." },
      },
      required: ["accountId", "toolSlug"],
    },
    execute: async (ctx, args) => {
      if (!ctx.deps.config.integrations.composio) {
        return { ok: false, error: "Connected app integrations are not enabled for this workspace." };
      }
      const accountId = strArg(args, "accountId", 64);
      const toolSlug = strArg(args, "toolSlug", 120);
      if (!accountId || !toolSlug) return { ok: false, error: "accountId and toolSlug are required." };
      if (!isReadOnlyToolSlug(toolSlug)) {
        return {
          ok: false,
          error: `${toolSlug} may change external data. Use propose_connected_app_action so a person can review and confirm it first.`,
        };
      }
      const auth = authFromCtx(ctx);
      const toolArgs = recordObj(args.args);
      const res = await executeAccountTool(ctx.deps, auth, accountId, toolSlug, toolArgs, { allowMemberRead: true });
      if (!res.ok || res.error) return { ok: false, error: "Connected app read failed. No record was verified." };
      const rawText = scrubSensitiveEgress(JSON.stringify(res.data ?? {}, null, 2));
      const { source, fencedBlock } = registerSource(ctx, {
        type: "tables",
        id: `app:${accountId}:${toolSlug}:${ctx.collectedSources.length + 1}`,
        title: toolSlug.replaceAll("_", " "),
        subtitle: "Connected app read",
        url: connectedRecordLink(toolSlug, res.data),
        at: ctx.deps.now(),
        sourceSystem: "Imported",
        isImported: true,
        body: rawText,
      });
      return {
        ok: res.ok,
        error: res.error,
        source: `[${source.n}]`,
        fenced: fencedBlock,
      };
    },
  },
  {
    name: "propose_connected_app_action",
    group: "propose",
    impact: "high",
    description: "Create a human-approval Preview Card to run an external connected app action (create/update/post/send). Requires explicit human confirmation before execution.",
    parameters: {
      type: "object",
      properties: {
        accountId: { type: "string", description: "Connected account id from list_connected_apps." },
        toolSlug: { type: "string", description: "Action identifier (for example SLACK_SEND_MESSAGE or GITHUB_CREATE_ISSUE)." },
        title: { type: "string", description: "Short human-readable summary of what will happen." },
        summary: { type: "string", description: "Details of the external change for the reviewer." },
        args: { type: "object", description: "Arguments to pass when approved." },
      },
      required: ["accountId", "toolSlug", "title"],
    },
    execute: async (ctx, args) => {
      if (!ctx.deps.config.integrations.composio) {
        return { error: "Connected app integrations are not enabled for this workspace." };
      }
      const accountId = strArg(args, "accountId", 64);
      const toolSlug = strArg(args, "toolSlug", 120);
      const title = strArg(args, "title", 200);
      if (!accountId || !toolSlug || !title) {
        return { error: "accountId, toolSlug, and title are required." };
      }
      if (!/^[A-Z0-9_]{2,120}$/i.test(toolSlug)) {
        return { error: "That action identifier is not valid." };
      }
      const cp = platformForId(ctx.deps);
      const acct = await ownAccount(cp, ctx.orgId, accountId);
      if (statusOf(acct.status) !== "active") {
        return { error: `${appLabel(acct.toolkit?.slug ?? "")} is not active right now. Reconnect it in Settings, Connections.` };
      }
      const summary = strArg(args, "summary", 600) || `Run ${toolSlug} on ${appLabel(acct.toolkit?.slug ?? "")}`;
      const toolArgs = recordObj(args.args);
      return createProposalRow(ctx, {
        toolName: "propose_connected_app_action",
        impactTier: "high",
        targetType: "connected_app",
        targetId: acct.id,
        title,
        summary,
        targetUrl: "/app/settings/apps",
        warning: `Runs external action ${toolSlug} on ${appLabel(acct.toolkit?.slug ?? "")}.`,
        after: { accountId: acct.id, app: acct.toolkit?.slug ?? "", toolSlug, args: toolArgs },
        payload: { accountId: acct.id, app: acct.toolkit?.slug ?? "", toolSlug, args: toolArgs },
      });
    },
  },
];
