/**
 * Module 12 AI egress scrubbing: strips one-time verification codes, auth/reset/invite links,
 * OAuth credentials, API tokens, and private key blocks before workspace content enters an LLM prompt.
 */

const PROVIDER_TOKEN_RE = /\b(?:sk-(?:ant|proj|svcacct|admin|or)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|mm_live_[A-Za-z0-9_-]{10,}|mm_ag_[A-Za-z0-9_-]{10,})\b/g;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi;
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
const KV_CREDENTIAL_RE = /\b(access_token|refresh_token|id_token|client_secret|api_key|apikey|password|passcode|secret)\s*[:=]\s*["']?([A-Za-z0-9._~+/=-]{10,})["']?/gi;
const PEM_RE = /-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+PRIVATE KEY-----/g;
const AUTH_URL_RE = /https?:\/\/[^\s<>"')\]]+(?:verify|reset-password|forgot-password|magic|invite|oauth|auth\/callback|\/g\/|\/m\/|[?&](?:token|code|key|sig|secret)=)[^\s<>"')\]]*/gi;
const OTP_CONTEXT_RE = /\b(?:code|passcode|otp|one[- ]time|verification|verify|pin|2fa|two[- ]factor|login|sign[- ]in)\b/i;
const OTP_CODE_RE = /(?<![\w-])(\d{3}[ -]?\d{3}|\d{4,8}|(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8})(?![\w-])/g;

/** Removes sensitive tokens, auth links, and OTPs from retrieved text before sending to an AI provider. */
export function scrubSensitiveEgress(text: string): string {
  const input = String(text ?? "");
  if (!input) return "";

  let clean = input
    // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
    .replace(PEM_RE, "[redacted]")
    // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
    .replace(AUTH_URL_RE, "[redacted-link]")
    // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
    .replace(PROVIDER_TOKEN_RE, "[redacted]")
    // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
    .replace(BEARER_RE, "$1[redacted]")
    // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
    .replace(KV_CREDENTIAL_RE, (_m, k: string) => `${k}=[redacted]`);

  const lines = clean.split(/\r?\n/);
  const redactedLines = lines.map((line, i) => {
    const context = `${lines[i - 1] ?? ""} ${line} ${lines[i + 1] ?? ""}`;
    if (!OTP_CONTEXT_RE.test(context)) return line;
    return line.replace(OTP_CODE_RE, (full, code: string) => {
      const compact = code.replace(/[ -]/g, "");
      if (/^(19|20)\d{2}$/.test(compact)) return full;
      return "[redacted-code]";
    });
  });

  clean = redactedLines.join("\n");
  return clean;
}
