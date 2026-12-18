/**
 * Module 12 Unified Workspace AI Router:
 * Routes Ask AI & Team AI through the workspace's connected BYOK key first (Anthropic, OpenAI,
 * Gemini, OpenRouter, Groq, Mistral, DeepSeek, Custom) with full multi-turn tool calling, and
 * explicitly falls back to Cloudflare Workers AI STRONG_CHAT_MODEL inside the free daily meter
 * when no BYOK key is set or on permitted key/provider failures. Never falls back on content refusal.
 */
import type { Deps } from "../../context";
import { HttpError } from "../../lib/errors";
import { aiFallbackText, aiKeyProblemText, type AiKeyProblem } from "@/shared/ai-connect-ai2";
import { assertAiAllowed, aiAllowed } from "../ai-trust-td1";
import { keyFallbackOn, keyFor, aiKeyStatus } from "./keys";
import {
  AI_PROVIDER_INFO, AiProviderError, keyProblemOf, mapFailure,
  type AiChatRequest, type AiChatResponse, type AiProviderId, type AiToolCall,
} from "./providers";
import {
  adjustRow, aiUsage, CHAT_MODEL, estimateTokens, planOf, reserve, STRONG_CHAT_MODEL, unitsFor,
} from "../tools/ai-meter";
import { dayOf } from "../tools/usage";
import { dayKeyInZone } from "@/shared/teamai-td8";
import { sql } from "drizzle-orm";
import { ASK_GLOBAL_ROW, reserveAskTurn } from "./ask-meter";
import { ASK_LIMIT_COPY } from "@/shared/ask-usage";

export type WorkspaceRoutingSource = "own_key" | "built_in";

export interface RoutingFallbackNotice {
  reason: AiKeyProblem | "provider_error" | "timeout";
  fromProvider: AiProviderId;
  providerName: string;
  toModel: string;
  message: string;
}

export interface WorkspaceRoutingMeta {
  source: WorkspaceRoutingSource;
  provider: string;
  model: string;
  units: number;
  fallback?: RoutingFallbackNotice;
}

export interface RoutedChatResult {
  response: AiChatResponse;
  routing: WorkspaceRoutingMeta;
}

export interface RouteChatOptions {
  /** Which meter to check when running on built-in Workers AI. BYOK bypasses built-in meters. */
  meter?: "ask" | "ask_followup" | "teamai" | "none";
  skipOwnKey?: boolean;
  /** Prefer deps.askAi test hook / Ask built-in runner when using built-in AI. */
  allowAskAiHook?: boolean;
  /** Keep legacy single-shot Workers AI model (@cf/meta/llama-3.1-8b-instruct-fp8-fast) only if caller asks. */
  modelOverride?: string;
}

const CONTENT_REFUSAL_RE = /moderat|flagged|guardrail|content[ _-]?(policy|filter|management)|context[ _-]?length|maximum context|too many tokens|prompt is too long|input is too long|reduce the length/i;

function isContentRefusal(err: unknown): boolean {
  return err instanceof AiProviderError && err.status !== null && err.status >= 400 && err.status < 500
    && err.status !== 401 && err.status !== 402 && err.status !== 429 && CONTENT_REFUSAL_RE.test(err.message);
}

function isTransientProviderFailure(err: unknown): boolean {
  if (!(err instanceof AiProviderError)) return false;
  if (err.status === null) return true;
  if (err.status >= 500) return true;
  if (err.status === 429 && !keyProblemOf(err)) return true;
  return false;
}

/** Extracts JSON tool calls if Workers AI emitted structured tool JSON in text instead of `tool_calls`. */
export function parseFallbackToolCalls(text: string, allowedNames: Set<string>): { toolCalls: AiToolCall[]; cleanText: string } {
  const trimmed = text.trim();
  if (!trimmed || !allowedNames.size) return { toolCalls: [], cleanText: text };
  const tryParse = (candidate: string): AiToolCall[] => {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const out: AiToolCall[] = [];
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as { name?: unknown; tool?: unknown; arguments?: unknown; input?: unknown };
        const name = typeof item?.name === "string" ? item.name : typeof item?.tool === "string" ? item.tool : "";
        if (!name || !allowedNames.has(name)) continue;
        const args = item.arguments ?? item.input ?? {};
        out.push({
          id: `wf_tc_${i}_${Math.random().toString(36).slice(2, 7)}`,
          name,
          argumentsJson: typeof args === "string" ? args : JSON.stringify(args),
        });
      }
      return out;
    } catch {
      return [];
    }
  };

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const direct = tryParse(trimmed);
    if (direct.length) return { toolCalls: direct, cleanText: "" };
  }
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence) {
    const inside = tryParse(fence[1].trim());
    if (inside.length) return { toolCalls: inside, cleanText: trimmed.replace(fence[0], "").trim() };
  }
  const xmlMatches = [...trimmed.matchAll(/<function=([A-Za-z0-9_]+)>\s*([\s\S]*?)<\/function>/gi)];
  if (xmlMatches.length) {
    const xmlCalls: AiToolCall[] = [];
    let remaining = trimmed;
    for (let i = 0; i < xmlMatches.length; i++) {
      const m = xmlMatches[i];
      if (!allowedNames.has(m[1])) continue;
      let argsJson = "{}";
      try { const p = JSON.parse(m[2].trim()); if (p && typeof p === "object") argsJson = JSON.stringify(p); } catch { /* empty */ }
      xmlCalls.push({ id: `wf_xml_${i}_${Math.random().toString(36).slice(2, 7)}`, name: m[1], argumentsJson: argsJson });
      remaining = remaining.replace(m[0], "");
    }
    if (xmlCalls.length) return { toolCalls: xmlCalls, cleanText: remaining.trim() };
  }
  return { toolCalls: [], cleanText: text };
}

function toWorkersMessages(req: AiChatRequest, preserveToolRoles = false): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (req.system) out.push({ role: "system", content: req.system });
  for (const m of req.messages) {
    if (m.role === "tool") {
      if (preserveToolRoles) {
        out.push({ role: "tool", tool_call_id: m.toolCallId, ...(m.name ? { name: m.name } : {}), content: m.content });
      } else {
        out.push({ role: "user", content: `[Tool result: ${m.name ?? m.toolCallId}]\n${m.content}` });
      }
    } else if (m.role === "assistant" && m.toolCalls?.length) {
      if (preserveToolRoles) {
        out.push({
          role: "assistant",
          content: m.content || "",
          tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: "function", function: { name: tc.name, arguments: tc.argumentsJson } })),
        });
      } else {
        const callsText = m.toolCalls.map((tc) => `Called ${tc.name}(${tc.argumentsJson})`).join("\n");
        out.push({ role: "assistant", content: [m.content, callsText].filter(Boolean).join("\n") });
      }
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

async function orgTimezone(deps: Deps, orgId: string): Promise<string> {
  const [o] = await deps.db.all<{ timezone: string | null }>(sql`select timezone from organizations where id = ${orgId} limit 1`);
  return o?.timezone || "UTC";
}

function keyHttpError(providerId: AiProviderId, problem: AiKeyProblem): HttpError {
  const name = AI_PROVIDER_INFO[providerId].name;
  const code = problem === "key_refused" ? "ai_key_refused" : problem === "no_credit" ? "ai_no_credit" : "ai_model_unavailable";
  return new HttpError(409, code, aiKeyProblemText(problem, name));
}

/** Transparent routing state for Settings & Workspace AI header bar (never includes keys). */
export async function workspaceAiRoutingStatus(deps: Deps, orgId: string) {
  const [allowed, key, meter] = await Promise.all([
    aiAllowed(deps, orgId),
    aiKeyStatus(deps, orgId),
    aiUsage(deps, orgId),
  ]);
  const builtinReady = !!(deps.ai ?? deps.askAi);
  const canFallback = !!deps.ai && keyFallbackOn(deps);
  if (!allowed) {
    return {
      allowed: false,
      source: null as WorkspaceRoutingSource | null,
      provider: null as string | null,
      providerName: null as string | null,
      model: null as string | null,
      key,
      fallbackAvailable: canFallback,
      meter: { percent: meter.percent, calls: meter.calls, units: meter.units, limit: meter.cap, resetsAt: `${meter.day}T23:59:59Z` },
    };
  }
  if (key.connected && (!key.problem || !canFallback)) {
    return {
      allowed: true,
      source: "own_key" as const,
      provider: key.provider,
      providerName: key.providerName,
      model: key.model,
      key,
      fallbackAvailable: canFallback,
      meter: { percent: meter.percent, calls: meter.calls, units: meter.units, limit: meter.cap, resetsAt: `${meter.day}T23:59:59Z` },
    };
  }
  return {
    allowed: true,
    source: builtinReady ? ("built_in" as const) : null,
    provider: "workers_ai",
    providerName: "Built-in AI",
    model: STRONG_CHAT_MODEL,
    key,
    fallbackAvailable: canFallback,
    meter: { percent: meter.percent, calls: meter.calls, units: meter.units, limit: meter.cap, resetsAt: `${meter.day}T23:59:59Z` },
  };
}

/** Executes one chat completion turn using BYOK first, then explicit Workers AI fallback inside the meter. */
export async function routeWorkspaceChat(
  deps: Deps,
  orgId: string,
  req: AiChatRequest,
  opts: RouteChatOptions = {},
): Promise<RoutedChatResult> {
  await assertAiAllowed(deps, orgId);

  const key = opts.skipOwnKey ? null : await keyFor(deps, orgId);
  let fallbackNotice: RoutingFallbackNotice | undefined;

  if (key?.provider.completeChat) {
    const providerName = AI_PROVIDER_INFO[key.providerId].name;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await key.provider.completeChat(req);
        return {
          response,
          routing: { source: "own_key", provider: key.providerId, model: response.model, units: 0 },
        };
      } catch (err) {
        lastErr = err;
        if (attempt === 0 && isTransientProviderFailure(err) && !req.signal?.aborted) {
          await new Promise((r) => setTimeout(r, 60));
          continue;
        }
        break;
      }
    }

    if (isContentRefusal(lastErr)) {
      throw new HttpError(422, "ai_content_refused", "Your AI provider refused to process that content.");
    }
    const problem = keyProblemOf(lastErr);
    const reason: RoutingFallbackNotice["reason"] = problem
      ?? (lastErr instanceof AiProviderError && lastErr.status === null ? "timeout" : "provider_error");
    const fallbackEnabled = keyFallbackOn(deps) && !!(deps.ai ?? (opts.allowAskAiHook ? deps.askAi : undefined));
    if (!fallbackEnabled) {
      if (problem) throw keyHttpError(key.providerId, problem);
      throw new HttpError(502, "ai_failed", "The workspace AI provider failed to answer. Try again shortly.");
    }

    fallbackNotice = {
      reason,
      fromProvider: key.providerId,
      providerName,
      toModel: STRONG_CHAT_MODEL,
      message: problem
        ? aiFallbackText(problem, providerName)
        : `Answered with Built-in AI because ${providerName} is temporarily unavailable.`,
    };
  }

  // Built-in Workers AI path (respects shared daily unit meter and Ask question limit when meter="ask").
  const runner = (opts.allowAskAiHook ? deps.askAi : undefined) ?? deps.ai;
  if (!runner) {
    throw new HttpError(503, "ai_unavailable", "AI is not available right now. Connect your own AI key in Settings.");
  }

  const workersModel = opts.modelOverride ?? (opts.allowAskAiHook && deps.askAi && !deps.ai ? CHAT_MODEL : STRONG_CHAT_MODEL);
  const meterKind = opts.meter ?? "teamai";
  const hasNativeTools = !!(req.tools?.length && !(opts.allowAskAiHook && deps.askAi === runner));
  // A final turn has no new tools, but must still carry the prior tool results.
  const nativeToolHistory = req.messages.some((m) => m.role === "tool") && !(opts.allowAskAiHook && deps.askAi === runner);
  const workersMessages = toWorkersMessages(req, hasNativeTools || nativeToolHistory);
  const estTokensIn = estimateTokens(workersMessages.map((m) => String(m.content ?? "")).join("\n")) + 40;
  const maxTokens = req.maxTokens ?? 900;
  const meterModel = workersModel === CHAT_MODEL ? CHAT_MODEL : STRONG_CHAT_MODEL;
  const estUnits = unitsFor(meterModel, estTokensIn, maxTokens);
  const day = dayOf(deps.now());
  const plan = await planOf(deps, orgId);

  const reservedAsk = meterKind === "ask" || meterKind === "ask_followup";
  if (reservedAsk) {
    const orgDay = meterKind === "ask" ? dayKeyInZone(deps.now().getTime(), await orgTimezone(deps, orgId)) : null;
    const refusal = await reserveAskTurn(deps, orgId, plan, estUnits, day, orgDay);
    if (refusal === "too_big") {
      throw new HttpError(422, "ai_request_too_large", "That is too much text for one AI request. Try a shorter question or start a new chat.");
    }
    if (refusal) throw new HttpError(429, "ask_limit_reached", ASK_LIMIT_COPY[refusal]);
  } else if (meterKind === "teamai") {
    const refused = await reserve(deps, orgId, plan, estUnits, day);
    if (refused) {
      throw new HttpError(429, "builtin_ai_limit", "The built-in AI capacity for this workspace or service is used up. Try again tomorrow or use your own AI key in Settings.");
    }
  }

  let actualUnits = estUnits;
  try {
    type WorkersOut = {
      response?: unknown;
      tool_calls?: { id?: string; name?: string; arguments?: unknown; function?: { name?: string; arguments?: unknown } }[];
      choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const invokeWorkers = (msgs: Record<string, unknown>[]) => runner.run(workersModel, {
      messages: msgs,
      ...(hasNativeTools ? { tools: req.tools!.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
      max_tokens: maxTokens,
      temperature: req.temperature ?? 0.2,
    }) as Promise<WorkersOut>;

    let out: WorkersOut;
    try {
      out = await invokeWorkers(workersMessages);
    } catch (firstErr) {
      if (!hasNativeTools) throw firstErr;
      out = await invokeWorkers(toWorkersMessages(req, false));
    }

    const choiceMsg = out?.choices?.[0]?.message;
    const rawText = typeof out?.response === "string"
      ? out.response
      : out?.response != null && typeof out.response === "object"
        ? JSON.stringify(out.response)
        : typeof choiceMsg?.content === "string"
          ? choiceMsg.content
          : "";
    const pin = out?.usage?.prompt_tokens;
    const pout = out?.usage?.completion_tokens;
    if (typeof pin === "number" && typeof pout === "number") actualUnits = unitsFor(meterModel, pin, pout);

    const rawToolCalls = out?.tool_calls?.length ? out.tool_calls : (choiceMsg?.tool_calls ?? []);
    const nativeCalls: AiToolCall[] = rawToolCalls
      .map((tc) => ({
        id: tc.id,
        name: "name" in tc && typeof tc.name === "string" ? tc.name : tc.function?.name,
        arguments: "arguments" in tc && tc.arguments !== undefined ? tc.arguments : tc.function?.arguments,
      }))
      .filter((tc) => typeof tc.name === "string" && tc.name)
      .map((tc, i) => ({
        id: typeof tc.id === "string" && tc.id ? tc.id : `wai_tc_${i}`,
        name: String(tc.name),
        argumentsJson: typeof tc.arguments === "string" ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
      }));

    let toolCalls = nativeCalls;
    let finalText = rawText.trim();
    if (!toolCalls.length && req.tools?.length) {
      const allowed = new Set(req.tools.map((t) => t.name));
      const parsed = parseFallbackToolCalls(rawText, allowed);
      if (parsed.toolCalls.length) {
        toolCalls = parsed.toolCalls;
        finalText = parsed.cleanText;
      }
    }
    if (finalText && req.onDelta) req.onDelta(finalText);

    return {
      response: {
        text: finalText,
        toolCalls,
        finishReason: toolCalls.length ? "tool_calls" : out.choices?.[0]?.finish_reason === "length" ? "length" : "stop",
        ...(typeof pin === "number" && typeof pout === "number" ? { usage: { promptTokens: pin, completionTokens: pout } } : {}),
        model: workersModel,
      },
      routing: {
        source: "built_in",
        provider: "workers_ai",
        model: workersModel,
        units: Math.min(estUnits, actualUnits),
        ...(fallbackNotice ? { fallback: fallbackNotice } : {}),
      },
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    deps.log?.warn("ai.workers_chat_failed", { model: workersModel, error: msg.slice(0, 240) });
    const failureKind = mapFailure(null, msg);
    void failureKind;
    throw new HttpError(502, "ai_failed", "The answer failed. Try again in a moment.");
  } finally {
    if (meterKind !== "none") {
      const delta = Math.min(estUnits, actualUnits) - estUnits;
      if (delta) {
        await adjustRow(deps, day, orgId, delta).catch(() => undefined);
        await adjustRow(deps, day, "*", delta).catch(() => undefined);
        if (reservedAsk) await adjustRow(deps, day, ASK_GLOBAL_ROW, delta).catch(() => undefined);
      }
    }
  }
}

export { ASK_DAILY_QUESTIONS, ASK_GLOBAL_DAILY_UNITS, askRow } from "./ask-meter";
