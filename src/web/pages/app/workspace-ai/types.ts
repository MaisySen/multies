/**
 * Shared TypeScript types for Unified Workspace AI UI (/app/ai).
 */
import type { AskUsage } from "@/shared/ask-usage";
import type { AskCoverage } from "@/shared/ask-td1";
import type {
  InstructionSet, MemoryEntry, Routine, RunEntry, TeamAiState,
} from "@/shared/teamai-td8";

export type WorkspaceSourceType =
  | "mail"
  | "tasks"
  | "docs"
  | "contacts"
  | "deals"
  | "files"
  | "chat"
  | "notes"
  | "tables"
  | "meetings"
  | "helpdesk";

export interface WorkspaceSource {
  n: number;
  type: WorkspaceSourceType | string;
  id: string;
  title: string;
  subtitle: string;
  url: string;
  at?: string | null;
  sourceSystem?: string;
  isImported?: boolean;
  cited: boolean;
  flagged?: boolean;
}

export interface LegacyChangeCard {
  id: string;
  kind: "task_status" | "deal_stage" | "task_create";
  status: "pending" | "applied" | "dismissed";
  label: string;
  detail: string;
  targetUrl: string | null;
}

export interface ActionProposalReceipt {
  resultId: string | null;
  resultUrl: string | null;
  summary: string;
  appliedAt: string;
  actorEmail: string;
  agentIdentity: string;
  auditLogId: string | null;
}

export interface WorkspaceActionProposal {
  id: string;
  toolName: string;
  impactTier: "standard" | "high";
  status: "pending" | "applied" | "dismissed" | "expired" | "failed";
  title: string;
  summary: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  targetType: string | null;
  targetId: string | null;
  targetUrl: string | null;
  warning: string | null;
  agentIdentity: string;
  receipt: ActionProposalReceipt | null;
  createdAt: string;
}

export interface ToolTraceItem {
  tool: string;
  label: string;
  matchCount?: number;
  ms: number;
  ok: boolean;
  error?: string;
}

export interface WorkspaceRoutingInfo {
  allowed?: boolean;
  source: "own_key" | "built_in" | null;
  provider: string | null;
  providerName?: string | null;
  model: string | null;
  units?: number;
  fallback?: {
    reason: string;
    fromProvider: string;
    providerName: string;
    toModel: string;
    message: string;
  };
  key?: {
    connected: boolean;
    provider: string | null;
    providerName: string | null;
    model: string | null;
    problem: string | null;
  };
  fallbackAvailable?: boolean;
  meter?: {
    percent: number;
    calls: number;
    units: number;
    limit: number;
    resetsAt: string;
  };
}

export interface WorkspaceAskMessage {
  mode?: "local" | "message" | "selected";
  presentation?: "records";
  id: string;
  question: string;
  answer: string;
  status: "answered" | "partial" | "no_sources" | "limit" | "restricted";
  sources: WorkspaceSource[];
  cards: LegacyChangeCard[];
  proposals?: WorkspaceActionProposal[];
  routing?: WorkspaceRoutingInfo | null;
  toolTraces?: ToolTraceItem[];
  createdAt: string;
  gone?: number;
  coverage?: AskCoverage | null;
  about?: { type: string; id: string; title: string; url: string } | null;
}

export type AskUsageState = AskUsage;

export interface PromptItem {
  id: string;
  title: string;
  text: string;
}

export interface WorkspaceThreadSummary {
  id: string;
  title: string;
  skillId?: string | null;
  memoryConsent?: boolean;
  lastProvider?: string | null;
  lastModel?: string | null;
  updatedAt: string;
}

export interface WorkspaceThreadDetail {
  thread: {
    id: string;
    title: string;
    skillId?: string | null;
    memoryConsent?: boolean;
  };
  messages: WorkspaceAskMessage[];
}

export interface WorkspaceAskState {
  available: boolean;
  lookupOnly?: boolean;
  selectionMax?: number;
  reason?: string;
  aiOff?: boolean;
  canEnable?: boolean;
  routing?: WorkspaceRoutingInfo;
  usage?: AskUsageState;
  prompts?: { builtIn: PromptItem[]; mine: PromptItem[] };
}

export interface SkillVersionRow {
  id: string;
  version: number;
  name: string;
  body: string;
  allowedTools: string[];
  changelog: string;
  createdAt: string;
}

export interface SkillEvalRow {
  id: string;
  name: string;
  prompt: string;
  assertions: { expectedKeywords?: string[]; mustNotPropose?: boolean };
  lastPassed: boolean | null;
  lastReport: { passed?: boolean; answerPreview?: string; toolCount?: number; sourceCount?: number } | null;
  lastRunAt: string | null;
}

export interface LiveToolStep {
  id: string;
  tool: string;
  label: string;
  done: boolean;
  ok?: boolean;
  ms?: number;
  matchCount?: number;
}

export type WorkspaceAiTab = "chat" | "skills" | "memory" | "schedules";

export type { InstructionSet, MemoryEntry, Routine, RunEntry, TeamAiState };
