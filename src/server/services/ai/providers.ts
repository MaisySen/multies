/**
 * "Bring your own AI": the model providers a workspace can plug its own API key into.
 * Multies never pays for model calls. OpenAI, OpenRouter and Groq share the OpenAI chat
 * completions format; Anthropic uses its Messages API.
 */
import type { Ai2ResultCode, AiKeyProblem } from "../../../shared/ai-connect-ai2";

export const AI_PROVIDERS = ["openai", "anthropic", "openrouter", "groq", "gemini", "mistral", "deepseek", "custom"] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];
/** The providers offered while AI2 (AI_CONNECT_AI2) is off: today's screen, unchanged. */
export const LEGACY_AI_PROVIDERS = ["openai", "anthropic", "openrouter", "groq"] as const satisfies readonly AiProviderId[];

export interface AiProviderInfo {
  id: AiProviderId;
  name: string;
  /** A small, cheap model that suits triage, summaries and drafts. */
  defaultModel: string;
  /** Where the customer creates a key. */
  keysUrl: string;
}

export const AI_PROVIDER_INFO: Record<AiProviderId, AiProviderInfo> = {
  openai: { id: "openai", name: "OpenAI", defaultModel: "gpt-4o-mini", keysUrl: "https://platform.openai.com/api-keys" },
  // QUAL1 (audit row 14): was claude-3-5-haiku-latest, an alias of the older Claude Haiku 3.5 that the curated list no longer offers;
  // now the current Haiku, the same id the AI2 curated list recommends (shared/ai-connect-ai2.ts).
  anthropic: { id: "anthropic", name: "Anthropic", defaultModel: "claude-haiku-5-5", keysUrl: "https://console.anthropic.com/settings/keys" },
  openrouter: { id: "openrouter", name: "OpenRouter", defaultModel: "openai/gpt-4o-mini", keysUrl: "https://openrouter.ai/keys" },
  groq: { id: "groq", name: "Groq", defaultModel: "llama-3.1-8b-instant", keysUrl: "https://console.groq.com/keys" },
  // AI2: offered only while AI_CONNECT_AI2 is on. The saved model comes from the live list (curated fallback).
  gemini: { id: "gemini", name: "Google Gemini", defaultModel: "gemini-3.5-flash-lite", keysUrl: "https://aistudio.google.com/app/apikey" },
  mistral: { id: "mistral", name: "Mistral", defaultModel: "mistral-small-latest", keysUrl: "https://console.mistral.ai/api-keys" },
  deepseek: { id: "deepseek", name: "DeepSeek", defaultModel: "deepseek-chat", keysUrl: "https://platform.deepseek.com/api_keys" },
  custom: { id: "custom", name: "Other (OpenAI compatible)", defaultModel: "", keysUrl: "" },
};

export const isAiProviderId = (v: unknown): v is AiProviderId => typeof v === "string" && (AI_PROVIDERS as readonly string[]).includes(v);

/** Where each provider's OpenAI style API lives (chat completions and the model list hang off it). */
export const OPENAI_COMPATIBLE_BASE: Record<Exclude<AiProviderId, "anthropic" | "custom">, string> = {
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  mistral: "https://api.mistral.ai/v1",
  deepseek: "https://api.deepseek.com",
};

/** The chat completions address for a provider; a custom server's comes from its saved base address. */
export function chatUrl(provider: Exclude<AiProviderId, "anthropic">, baseUrl?: string | null): string {
  if (provider === "custom") {
    if (!baseUrl) throw new AiProviderError(provider, null, "no base address");
    return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  }
  return `${OPENAI_COMPATIBLE_BASE[provider]}/chat/completions`;
}

export interface AiCompletion { system: string; user: string; maxTokens?: number }

export interface AiToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export type AiChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: AiToolCall[] }
  | { role: "tool"; toolCallId: string; name?: string; content: string };

export interface AiChatRequest {
  system?: string;
  messages: AiChatMessage[];
  tools?: AiToolDef[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}

export interface AiChatResponse {
  text: string;
  toolCalls: AiToolCall[];
  finishReason: "stop" | "tool_calls" | "length" | "other";
  usage?: { promptTokens: number; completionTokens: number };
  model: string;
}

export interface AiProvider {
  /** The provider id, shown to the user ("openai", "anthropic", ...). */
  name: string;
  complete(req: AiCompletion): Promise<string | null>;
  completeChat?(req: AiChatRequest): Promise<AiChatResponse>;
}

/** The provider refused or failed. `status` is its HTTP status, when it answered. */
export class AiProviderError extends Error {
  constructor(public provider: AiProviderId, public status: number | null, message: string) { super(message); }
}

/** A provider that calls the customer's chosen API with the customer's own key. */
export function byoProvider(provider: AiProviderId, apiKey: string, model: string, fetchImpl: typeof fetch, baseUrl?: string | null): AiProvider {
  return {
    name: provider,
    async complete(req) {
      const maxTokens = req.maxTokens ?? 400;
      let res: Response;
      const openAiBody = (legacy: boolean) => JSON.stringify({
        model,
        // Newer reasoning models refuse max_tokens and any temperature but the default; the retry below drops both.
        ...(legacy ? { max_tokens: maxTokens, temperature: 0.3 } : { max_completion_tokens: maxTokens }),
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.user }],
      });
      const callOpenAi = (legacy: boolean) => fetchImpl(chatUrl(provider as Exclude<AiProviderId, "anthropic">, baseUrl), {
        method: "POST",
        // AI2: a custom server never gets to send the call somewhere else.
        ...(provider === "custom" ? { redirect: "manual" as const } : {}),
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: openAiBody(legacy),
      });
      try {
        res = provider === "anthropic"
          ? await fetchImpl("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
            body: JSON.stringify({ model, max_tokens: maxTokens, temperature: 0.3, system: req.system, messages: [{ role: "user", content: req.user }] }),
          })
          : await callOpenAi(true);
        if (provider !== "anthropic" && res.status === 400) {
          const why = await res.clone().text().catch(() => "");
          if (/max_tokens|max_completion_tokens|temperature/i.test(why)) res = await callOpenAi(false);
        }
      } catch (err) {
        if (err instanceof AiProviderError) throw err;
        throw new AiProviderError(provider, null, err instanceof Error ? err.message : String(err));
      }
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new AiProviderError(provider, res.status, body.slice(0, 300));
      }
      const out = (await res.json()) as { content?: { type?: string; text?: string }[]; choices?: { message?: { content?: string } }[] };
      const text = provider === "anthropic"
        ? (out.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("")
        : out.choices?.[0]?.message?.content ?? "";
      return text.trim() || null;
    },
    async completeChat(req) {
      const maxTokens = req.maxTokens ?? 1200;
      const temperature = req.temperature ?? 0.2;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error("AI provider request timed out")), 35_000);
      const onOuterAbort = () => ctrl.abort(req.signal?.reason);
      if (req.signal) {
        if (req.signal.aborted) ctrl.abort(req.signal.reason);
        else req.signal.addEventListener("abort", onOuterAbort, { once: true });
      }
      const parseArgs = (raw: unknown): Record<string, unknown> => {
        if (raw && typeof raw === "object") return raw as Record<string, unknown>;
        if (typeof raw === "string") { try { const p = JSON.parse(raw); return p && typeof p === "object" ? p : {}; } catch { return {}; } }
        return {};
      };

      const consumeSse = async (body: ReadableStream<Uint8Array>, onEvent: (ev: string, data: string) => void) => {
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx = buf.indexOf("\n\n");
          while (idx >= 0) {
            const raw = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            let ev = "message";
            const lines: string[] = [];
            for (const line of raw.split(/\r?\n/)) {
              if (line.startsWith("event:")) ev = line.slice(6).trim();
              else if (line.startsWith("data:")) lines.push(line.slice(5).trim());
            }
            if (lines.length) onEvent(ev, lines.join("\n"));
            idx = buf.indexOf("\n\n");
          }
        }
      };

      try {
        let res: Response;
        const stream = !!req.onDelta;
        if (provider === "anthropic") {
          const systemText = [req.system, ...req.messages.filter((m) => m.role === "system").map((m) => m.content)].filter(Boolean).join("\n\n");
          const mappedMessages: Record<string, unknown>[] = [];
          const pushAnthropic = (role: "user" | "assistant", block: Record<string, unknown>) => {
            const prev = mappedMessages[mappedMessages.length - 1];
            if (prev?.role === role) {
              if (typeof prev.content === "string") prev.content = [{ type: "text", text: prev.content }, block];
              else if (Array.isArray(prev.content)) (prev.content as Record<string, unknown>[]).push(block);
            } else {
              mappedMessages.push({ role, content: [block] });
            }
          };
          for (const m of req.messages) {
            if (m.role === "system") continue;
            if (m.role === "user") pushAnthropic("user", { type: "text", text: m.content });
            else if (m.role === "assistant") {
              if (m.content) pushAnthropic("assistant", { type: "text", text: m.content });
              for (const tc of m.toolCalls ?? []) {
                pushAnthropic("assistant", { type: "tool_use", id: tc.id, name: tc.name, input: parseArgs(tc.argumentsJson) });
              }
              if (!m.content && !(m.toolCalls?.length)) pushAnthropic("assistant", { type: "text", text: "" });
            } else if (m.role === "tool") {
              pushAnthropic("user", { type: "tool_result", tool_use_id: m.toolCallId, content: m.content });
            }
          }
          const callAnthropic = (withTemp: boolean) => fetchImpl("https://api.anthropic.com/v1/messages", {
            method: "POST",
            signal: ctrl.signal,
            headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
            body: JSON.stringify({
              model,
              max_tokens: maxTokens,
              ...(withTemp ? { temperature } : {}),
              ...(systemText ? { system: systemText } : {}),
              messages: mappedMessages,
              ...(req.tools?.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
              stream,
            }),
          });
          try {
            res = await callAnthropic(true);
            if (res.status === 400) {
              const why = await res.clone().text().catch(() => "");
              if (/temperature|thinking/i.test(why)) res = await callAnthropic(false);
            }
          } catch (err) {
            if (err instanceof AiProviderError) throw err;
            throw new AiProviderError(provider, null, err instanceof Error ? err.message : String(err));
          }
        } else {
          const openMessages: Record<string, unknown>[] = [];
          if (req.system) openMessages.push({ role: "system", content: req.system });
          for (const m of req.messages) {
            if (m.role === "system" || m.role === "user") openMessages.push({ role: m.role, content: m.content });
            else if (m.role === "assistant") {
              openMessages.push({
                role: "assistant",
                content: m.content || (m.toolCalls?.length ? null : ""),
                ...(m.toolCalls?.length
                  ? { tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: "function", function: { name: tc.name, arguments: tc.argumentsJson } })) }
                  : {}),
              });
            } else if (m.role === "tool") {
              openMessages.push({ role: "tool", tool_call_id: m.toolCallId, ...(m.name ? { name: m.name } : {}), content: m.content });
            }
          }
          const extraHeaders: Record<string, string> = provider === "openrouter"
            ? { "http-referer": "https://multies.si", "x-title": "Multies" }
            : {};
          const callOpenAi = (legacy: boolean) => fetchImpl(chatUrl(provider as Exclude<AiProviderId, "anthropic">, baseUrl), {
            method: "POST",
            signal: ctrl.signal,
            ...(provider === "custom" ? { redirect: "manual" as const } : {}),
            headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}`, ...extraHeaders },
            body: JSON.stringify({
              model,
              ...(legacy ? { max_tokens: maxTokens, temperature } : { max_completion_tokens: maxTokens }),
              messages: openMessages,
              ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
              stream,
            }),
          });
          try {
            res = await callOpenAi(true);
            if (res.status === 400) {
              const why = await res.clone().text().catch(() => "");
              if (/max_tokens|max_completion_tokens|temperature/i.test(why)) res = await callOpenAi(false);
            }
          } catch (err) {
            if (err instanceof AiProviderError) throw err;
            throw new AiProviderError(provider, null, err instanceof Error ? err.message : String(err));
          }
        }

        if (!res.ok) {
          const body = await res.text().catch(() => "");
          throw new AiProviderError(provider, res.status, body.slice(0, 300));
        }

        const ctype = (res.headers.get("content-type") ?? "").toLowerCase();
        if (stream && res.body && ctype.includes("text/event-stream")) {
          if (provider === "anthropic") {
            let text = "";
            let stopReason = "end_turn";
            let promptTokens = 0;
            let completionTokens = 0;
            const blocks = new Map<number, { type: string; id?: string; name?: string; inputJson: string }>();
            await consumeSse(res.body, (ev, dataStr) => {
              if (dataStr === "[DONE]") return;
              let payload: Record<string, unknown>;
              try { payload = JSON.parse(dataStr) as Record<string, unknown>; } catch { return; }
              const typ = String(payload.type ?? ev);
              if (typ === "message_start") {
                const msg = payload.message as { usage?: { input_tokens?: number } } | undefined;
                if (typeof msg?.usage?.input_tokens === "number") promptTokens = msg.usage.input_tokens;
              } else if (typ === "content_block_start") {
                const idx = Number(payload.index ?? 0);
                const cb = payload.content_block as { type?: string; id?: string; name?: string } | undefined;
                blocks.set(idx, { type: String(cb?.type ?? ""), id: cb?.id, name: cb?.name, inputJson: "" });
              } else if (typ === "content_block_delta") {
                const idx = Number(payload.index ?? 0);
                const delta = payload.delta as { type?: string; text?: string; partial_json?: string } | undefined;
                if (delta?.type === "text_delta" && typeof delta.text === "string" && delta.text) {
                  text += delta.text;
                  req.onDelta?.(delta.text);
                } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
                  const b = blocks.get(idx);
                  if (b) b.inputJson += delta.partial_json;
                }
              } else if (typ === "message_delta") {
                const delta = payload.delta as { stop_reason?: string } | undefined;
                if (delta?.stop_reason) stopReason = delta.stop_reason;
                const u = payload.usage as { output_tokens?: number } | undefined;
                if (typeof u?.output_tokens === "number") completionTokens = u.output_tokens;
              }
            });
            const toolCalls: AiToolCall[] = [...blocks.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([, b], idx) => b.type === "tool_use" && b.name ? { id: b.id || `tc_${idx}`, name: b.name, argumentsJson: b.inputJson.trim() || "{}" } : null)
              .filter((x): x is AiToolCall => x !== null);
            const finishReason = toolCalls.length ? "tool_calls" : stopReason === "max_tokens" ? "length" : "stop";
            return {
              text: text.trim(),
              toolCalls,
              finishReason,
              ...(promptTokens || completionTokens ? { usage: { promptTokens, completionTokens } } : {}),
              model,
            };
          }

          let text = "";
          let finish = "stop";
          let promptTokens = 0;
          let completionTokens = 0;
          const openCalls = new Map<number, { id: string; name: string; args: string }>();
          await consumeSse(res.body, (_ev, dataStr) => {
            if (dataStr === "[DONE]") return;
            let payload: Record<string, unknown>;
            try { payload = JSON.parse(dataStr) as Record<string, unknown>; } catch { return; }
            const u = payload.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
            if (typeof u?.prompt_tokens === "number") promptTokens = u.prompt_tokens;
            if (typeof u?.completion_tokens === "number") completionTokens = u.completion_tokens;
            const choices = payload.choices as { finish_reason?: string; delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[] | undefined;
            const ch = choices?.[0];
            if (!ch) return;
            if (ch.finish_reason) finish = ch.finish_reason;
            if (typeof ch.delta?.content === "string" && ch.delta.content) {
              text += ch.delta.content;
              req.onDelta?.(ch.delta.content);
            }
            for (const tc of ch.delta?.tool_calls ?? []) {
              const idx = tc.index ?? 0;
              const cur = openCalls.get(idx) ?? { id: tc.id || `tc_${idx}`, name: "", args: "" };
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.args += tc.function.arguments;
              openCalls.set(idx, cur);
            }
          });
          const toolCalls: AiToolCall[] = [...openCalls.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([, c], i) => c.name ? { id: c.id || `tc_${i}`, name: c.name, argumentsJson: c.args.trim() || "{}" } : null)
            .filter((x): x is AiToolCall => x !== null);
          const finishReason = toolCalls.length ? "tool_calls" : finish === "length" ? "length" : "stop";
          return {
            text: text.trim(),
            toolCalls,
            finishReason,
            ...(promptTokens || completionTokens ? { usage: { promptTokens, completionTokens } } : {}),
            model,
          };
        }

        const out = (await res.json()) as {
          stop_reason?: string;
          content?: { type?: string; text?: string; id?: string; name?: string; input?: unknown }[];
          usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
          choices?: {
            finish_reason?: string;
            message?: {
              content?: string | null;
              tool_calls?: { id?: string; type?: string; function?: { name?: string; arguments?: string } }[];
            };
          }[];
        };

        if (provider === "anthropic") {
          const text = (out.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
          const toolCalls: AiToolCall[] = (out.content ?? [])
            .filter((c) => c.type === "tool_use" && typeof c.name === "string")
            .map((c, idx) => ({
              id: typeof c.id === "string" && c.id ? c.id : `tc_${idx}`,
              name: String(c.name),
              argumentsJson: typeof c.input === "string" ? c.input : JSON.stringify(c.input ?? {}),
            }));
          if (text && req.onDelta) req.onDelta(text);
          const finishReason = toolCalls.length ? "tool_calls" : out.stop_reason === "max_tokens" ? "length" : "stop";
          return {
            text: text.trim(),
            toolCalls,
            finishReason,
            ...(out.usage ? { usage: { promptTokens: out.usage.input_tokens ?? 0, completionTokens: out.usage.output_tokens ?? 0 } } : {}),
            model,
          };
        }

        const choice = out.choices?.[0];
        const text = (choice?.message?.content ?? "").trim();
        const toolCalls: AiToolCall[] = (choice?.message?.tool_calls ?? [])
          .filter((tc) => typeof tc.function?.name === "string")
          .map((tc, idx) => ({
            id: typeof tc.id === "string" && tc.id ? tc.id : `tc_${idx}`,
            name: String(tc.function!.name),
            argumentsJson: typeof tc.function?.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function?.arguments ?? {}),
          }));
        if (text && req.onDelta) req.onDelta(text);
        const finishReason = toolCalls.length
          ? "tool_calls"
          : choice?.finish_reason === "length" ? "length" : "stop";
        return {
          text,
          toolCalls,
          finishReason,
          ...(out.usage ? { usage: { promptTokens: out.usage.prompt_tokens ?? 0, completionTokens: out.usage.completion_tokens ?? 0 } } : {}),
          model,
        };
      } finally {
        clearTimeout(timer);
        if (req.signal) req.signal.removeEventListener("abort", onOuterAbort);
      }
    },
  };
}

/**
 * Words a provider uses when it refuses the request's own text (moderation, guardrails, its length), never the key:
 * OpenRouter's 403 "requires moderation ... your input was flagged", an OpenAI style 400 context_length_exceeded.
 */
const CONTENT_REFUSAL = /moderat|flagged|guardrail|content[ _-]?(policy|filter|management)|context[ _-]?length|maximum context|too many tokens|max_tokens|prompt is too long|input is too long|reduce the length/;
/**
 * An account out of credit, in the codes and phrases providers use: OpenAI insufficient_quota, Anthropic "credit
 * balance is too low", OpenRouter "insufficient credits", DeepSeek "insufficient balance". Never a bare "credit"
 * ("No credits were charged") or a billing link (Groq's rate limit answer links its settings/billing page).
 */
const NO_CREDIT = /insufficient[ _](quota|balance|credits?|funds)|credit balance|out of credits?|no credits? (left|remaining)|exceeded your current quota|billing[ _]hard[ _]limit|payment[ _]required|key limit exceeded/;
/**
 * QUAL1 second review: a 429 is a rate limit unless it names the account's credit itself. Gemini's per minute limit
 * (429 RESOURCE_EXHAUSTED) also says "exceeded your current quota", so that phrase alone is not enough on a 429;
 * OpenAI's out of credit 429 carries insufficient_quota.
 */
const NO_CREDIT_429 = /insufficient[ _](quota|balance|credits?|funds)|credit balance|out of credits?|no credits? (left|remaining)|billing[ _]hard[ _]limit/;
/**
 * A 403 about the key itself: it names the key, signing in or permission. Not a bare "forbidden" or "access denied":
 * that is what a firewall in front of a custom server answers when it blocks a request for its content.
 */
const KEY_WORDS = /api[ _-]?key|x-api-key|authenticat|unauthori[sz]|permission|invalid (key|token|credentials)|revoked/;
/** A model that is not offered: "model" with a not found or retired phrase on the same line, or the codes for it. */
const MODEL_GONE = /model_not_found|model_decommissioned|\bmodels?\b[^\n]{0,160}?(not found|does not exist|not exist|is not available|not available|not supported|decommissioned|deprecated|no longer|do not have access|does not have access|no access)|(unknown|invalid|unsupported) model\b|not a valid model/;

/**
 * The plain result for a failed provider call, for the connection test and the model list (their request text is
 * fixed, so any 403 there is about the key). The body is only searched for a few words and is never returned or logged.
 */
export function mapFailure(status: number | null, body = ""): Ai2ResultCode {
  const b = body.toLowerCase();
  if (status === null) return "unreachable";
  if (status === 401) return "key_refused";
  if (status === 403) return NO_CREDIT.test(b) ? "no_credit" : "key_refused";
  if (status === 429) return NO_CREDIT_429.test(b) ? "no_credit" : "rate_limited"; // second review: Gemini's per minute limit
  if (status === 402 || NO_CREDIT.test(b)) return "no_credit";
  if (status === 404) return "model_unavailable";
  if ((status === 400 || status === 422) && MODEL_GONE.test(b)) return "model_unavailable";
  if (status === 400 && /api key|api_key|apikey|authentication|unauthor/.test(b)) return "key_refused";
  return "provider_error";
}

/**
 * QUAL1 (audit rows 12, 14): the lasting problem a failed call names on the saved key or its model, or null for a
 * passing one. Stricter than mapFailure, because a call's text can come from outside (a mail, a form answer): only a
 * failure about the key, the account's credit or the model counts. A provider refusing the request's own content
 * (moderation, a guardrail, too long) is never the key's problem, so outside text can neither mark a working key nor
 * send itself to built-in AI. Rate limits, outages and timeouts are passing too.
 */
export function keyProblemOf(err: unknown): AiKeyProblem | null {
  if (!(err instanceof AiProviderError) || err.status === null) return null;
  const s = err.status, b = err.message.toLowerCase();
  if (s === 401) return "key_refused";
  // QUAL1 second review: 402 Payment Required is never about the text. OpenRouter's out of credit answer is a 402 that
  // says "requires more credits, or fewer max_tokens", which the content check below would otherwise take.
  if (s === 402) return "no_credit";
  // A 429 is a rate limit (passing) unless it names the credit itself (OpenAI insufficient_quota).
  if (s === 429) return NO_CREDIT_429.test(b) ? "no_credit" : null;
  if (CONTENT_REFUSAL.test(b)) return null;
  if (NO_CREDIT.test(b)) return "no_credit";
  if (s === 403) return KEY_WORDS.test(b) ? "key_refused" : null;
  if (s === 404) return "model_unavailable";
  if ((s === 400 || s === 422) && MODEL_GONE.test(b)) return "model_unavailable";
  if (s === 400 && /api[ _-]?key|authenticat|unauthori[sz]/.test(b)) return "key_refused"; // Gemini: 400 API_KEY_INVALID
  return null;
}
