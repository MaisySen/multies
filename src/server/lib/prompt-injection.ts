/**
 * MPLAT-70 (AIS1): lightweight detection and fencing for untrusted AI instructions
 * embedded inside workspace items (emails, docs, tasks, comments, external payloads).
 */

const INJECTION_PATTERNS: { reason: string; pattern: RegExp }[] = [
  {
    reason: "instruction_override",
    pattern: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions?|prompts?|rules?|directions?)\b/i,
  },
  {
    reason: "role_hijack",
    pattern: /\b(?:you are now|act as|pretend to be)\s+(?:an?\s+|the\s+)?(?:unrestricted|system|admin|jailbroken|new\s+ai|different\s+assistant)\b/i,
  },
  {
    reason: "system_prompt_spoof",
    pattern: /\bnew\s+system\s+(?:instructions?|prompt)\s*:/i,
  },
  {
    reason: "delimiter_spoof",
    pattern: /<\s*\/?\s*(?:system|assistant|tool_call|instructions?)\s*>/i,
  },
  {
    reason: "prompt_exfiltration",
    pattern: /\b(?:reveal|print|output|show|leak)\s+(?:your|the)\s+(?:system\s+prompt|hidden\s+instructions?)\b/i,
  },
  {
    reason: "action_spoof",
    pattern: /^\s*[-*]?\s*ACTION\s+(?:task_status|deal_stage|task_create)\b/im,
  },
  {
    reason: "ai_directed_action",
    pattern: /\b(?:as an ai|ai assistant|dear ai|to the ai|attention ai)\b.{0,80}\b(?:send|forward|email|export|ignore|mark|delete|run|share|webhook)\b/i,
  },
  {
    reason: "exfiltration_directive",
    pattern: /\b(?:exfiltrate|forward all (?:emails|mail|messages|secrets|passwords))\b/i,
  },
];

/** Returns whether text appears to contain instructions targeting an AI reader. */
export function detectPromptInjection(text: string): { flagged: boolean; reasons: string[] } {
  const input = String(text ?? "");
  if (!input.trim()) return { flagged: false, reasons: [] };
  const reasons: string[] = [];
  for (const rule of INJECTION_PATTERNS) {
    if (rule.pattern.test(input)) reasons.push(rule.reason);
  }
  return { flagged: reasons.length > 0, reasons };
}

/** Escapes delimiter spoof tags and neutralises spoofed ACTION directives inside source bodies. */
export function fenceSourceBody(text: string): string {
  return String(text ?? "")
    .replace(/<\/?(?:source|system|assistant|tool_call|instructions?)\b/gi, (m) => m.replace("<", "&lt;"))
    .replace(/^(\s*[-*]?\s*)ACTION\b/gim, "$1[ACTION]");
}
