/**
 * Module 12 Workspace AI Tool Registry types, source registration, ACL provenance,
 * prompt-injection fencing, and sensitive egress scrubbing.
 */
import type { Deps } from "../../../context";
import type { SuiteActor } from "../../suite/common";
import { scrubSensitiveEgress } from "../../../lib/ai-egress-scrub";
import { detectPromptInjection, fenceSourceBody } from "../../../lib/prompt-injection";
import type { SearchType } from "../../search";

export type ToolSourceSystem = "Multies" | "Imported" | "Synced Mail";

export interface ToolSource {
  n: number;
  type: SearchType | "meetings" | "tables" | "helpdesk";
  id: string;
  title: string;
  subtitle: string;
  url: string;
  at: string | null;
  sourceSystem: ToolSourceSystem;
  isImported: boolean;
  completedAt?: string | null;
  flagged?: boolean;
  injectionReasons?: string[];
  /** Scrubbed plain body kept for grounded synthesis / safe partial fallback. Never persisted raw. */
  body?: string;
}

export interface ToolTraceEntry {
  tool: string;
  label: string;
  matchCount?: number;
  ms: number;
  ok: boolean;
}

export interface ProposalSummary {
  id: string;
  toolName: string;
  impactTier: "standard" | "high";
  title: string;
  summary: string;
  targetType: string | null;
  targetId: string | null;
  targetUrl: string | null;
  warning: string | null;
  status: "pending" | "applied" | "dismissed" | "expired" | "failed";
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

export interface ToolContext {
  deps: Deps;
  actor: SuiteActor;
  orgId: string;
  userId: string;
  threadId?: string | null;
  messageId?: string | null;
  runId?: string | null;
  agentIdentity: string;
  allowedTools: Set<string>;
  /** When set (e.g. @assistant in a chat channel), mail/chat reads intersect with every reader in this channel. */
  audienceChannelId?: string | null;
  collectedSources: ToolSource[];
  createdProposals: ProposalSummary[];
  toolTraces: ToolTraceEntry[];
}

export interface WorkspaceTool {
  name: string;
  group: "read" | "propose";
  impact?: "standard" | "high";
  description: string;
  parameters: Record<string, unknown>;
  execute: (ctx: ToolContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

export interface RawSourceInput {
  type: ToolSource["type"];
  id: string;
  title: string;
  subtitle?: string;
  url: string;
  at?: string | Date | number | null;
  sourceSystem?: ToolSourceSystem;
  isImported?: boolean;
  completedAt?: string | Date | number | null;
  body?: string;
}

function isoDate(v: string | Date | number | null | undefined): string | null {
  if (v == null || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Registers a verified record into `ctx.collectedSources`, scrubs sensitive secrets/OTPs/links,
 * flags prompt injection attempts, and returns both the numbered source and fenced text for the LLM.
 */
export function registerSource(ctx: ToolContext, raw: RawSourceInput, maxBodyChars = 1_500): { source: ToolSource; fencedBlock: string } {
  const key = `${raw.type}:${raw.id}`;
  const cleanTitle = scrubSensitiveEgress(raw.title || "(untitled)");
  const cleanSub = scrubSensitiveEgress(raw.subtitle ?? "");
  const cleanBody = scrubSensitiveEgress(raw.body ?? "").slice(0, maxBodyChars);
  const inj = detectPromptInjection(`${cleanTitle}\n${cleanBody}`);
  const atIso = isoDate(raw.at);
  const completedIso = isoDate(raw.completedAt);
  const sourceSystem: ToolSourceSystem = raw.sourceSystem ?? (raw.isImported ? "Imported" : "Multies");
  const isImported = !!raw.isImported || sourceSystem === "Imported";

  const existing = ctx.collectedSources.find((s) => `${s.type}:${s.id}` === key);
  const src: ToolSource = existing ?? {
    n: ctx.collectedSources.length + 1,
    type: raw.type,
    id: raw.id,
    title: cleanTitle,
    subtitle: cleanSub,
    url: raw.url,
    at: atIso,
    sourceSystem,
    isImported,
    ...(completedIso ? { completedAt: completedIso } : {}),
    ...(inj.flagged ? { flagged: true, injectionReasons: inj.reasons } : {}),
    body: cleanBody,
  };
  if (!existing) {
    ctx.collectedSources.push(src);
  } else if (cleanBody && (!existing.body || cleanBody.length > existing.body.length)) {
    existing.body = cleanBody;
  }

  const originTag = sourceSystem.toLowerCase().replace(/\s+/g, "_");
  const flagAttr = src.flagged ? ' flagged="contains-ai-instructions"' : "";
  const atAttr = src.at ? ` at="${src.at}"` : "";
  const compAttr = src.completedAt ? ` completed_at="${src.completedAt}"` : "";
  const fencedBody = fenceSourceBody(cleanBody);
  const fencedBlock = `[${src.n}] (${src.type}, ${src.sourceSystem}${src.at ? `, ${src.at}` : ""}) ${src.title}${src.subtitle ? ` - ${src.subtitle}` : ""}\n<source n="${src.n}" type="${src.type}" origin="${originTag}"${atAttr}${compAttr}${flagAttr}>\n${fencedBody}\n</source>`;
  return { source: src, fencedBlock };
}

export function strArg(args: Record<string, unknown>, key: string, maxLen = 300): string {
  const v = args[key];
  return typeof v === "string" ? v.trim().slice(0, maxLen) : "";
}

export function boolArg(args: Record<string, unknown>, key: string, def = false): boolean {
  const v = args[key];
  return typeof v === "boolean" ? v : def;
}

export function numArg(args: Record<string, unknown>, key: string, def: number, min: number, max: number): number {
  const v = args[key];
  if (typeof v === "number" && Number.isFinite(v)) return Math.max(min, Math.min(max, Math.floor(v)));
  return def;
}
