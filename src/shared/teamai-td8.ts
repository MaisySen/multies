/**
 * TD8 Team AI (flag TEAMAI_TD8): the shared rules for workspace AI memory, saved instruction sets, routines and the
 * assistant in chat channels. Pure functions only (server and web); the server enforces every limit here.
 */

export const TEAMAI_CAPS = {
  memoryMax: 200,
  memoryChars: 500,
  instructionsPerPerson: 50,
  instructionsPerWorkspace: 200,
  nameChars: 80,
  bodyChars: 4_000,
  routinesMax: 20,
  runsPerDay: 100,
  runsPerPass: 10,
  answerTokens: 600,
  callTimeoutMs: 25_000,
  /**
   * AIS1 (audit row 15): the run log is kept for a year (it was 30 days). The audit log itself is kept for the life of
   * the workspace, but a run row holds the answer or draft text (up to draftChars) and a workspace may make runsPerDay
   * runs, so keeping runs forever would grow without limit on the free plan's database. A year bounds it at
   * runsPerDay x 365 rows a workspace. Change it here; the prune in services/teamai-td8.ts and the page read it.
   */
  keepRunsDays: 365,
  questionChars: 1_000,
  draftChars: 8_000,
  audienceMax: 50,
  sourcesMax: 6,
} as const;

export const ROUTINE_TRIGGERS = ["daily", "weekly", "task_created", "form_response"] as const;
export type RoutineTrigger = (typeof ROUTINE_TRIGGERS)[number];
export const ROUTINE_OUTPUTS = ["draft", "chat"] as const;
export type RoutineOutput = (typeof ROUTINE_OUTPUTS)[number];
export const RUN_STATUSES = ["queued", "running", "done", "skipped", "failed"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
/** AIS1: the statuses a run ends in, which the year's prune may delete. Every status but queued and running. */
export const FINISHED_RUN_STATUSES: readonly RunStatus[] = RUN_STATUSES.filter((s) => s !== "queued" && s !== "running");
export type RunKind = "routine" | "mention" | "try";

export const TRIGGER_LABEL: Record<RoutineTrigger, string> = {
  daily: "Every day",
  weekly: "Every week",
  task_created: "When a task is created",
  form_response: "When a form gets a response",
};
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** Why a run did not finish, in words people read in the run log. */
export const REASON_TEXT: Record<string, string> = {
  ai_off: "AI is off for this workspace",
  no_key: "No AI key is connected",
  free_limit: "Free AI limit for this workspace reached. Add your own AI key in Settings for unlimited use",
  ai_unavailable: "Built in AI is not available right now. Try again later or add your own AI key",
  too_big: "Too much text for one free AI request",
  cap: "Daily limit reached",
  provider_error: "The AI provider did not answer",
  timeout: "The AI provider took too long",
  instruction_gone: "The instruction set was deleted",
  channel_gone: "The channel is gone or archived",
  owner_gone: "The person who made the routine left the workspace",
  item_gone: "The item it was about is gone",
  empty: "The AI gave an empty answer",
  preview_incomplete: "The AI didn’t finish the draft. Try again or make the instruction more specific.",
  // QUAL1 (audit row 14): the provider refused the workspace's own key, its credit or its model.
  key_refused: "Your AI provider refused the workspace's AI key. An admin can fix it in Settings, AI",
  no_credit: "Your AI provider account has no credit left. An admin can fix it in Settings, AI",
  model_unavailable: "The saved AI model is not offered any more. An admin can pick another in Settings, AI",
  budget_exceeded: "Routine daily unit budget reached",
  stop_condition: "Routine paused automatically after repeated failures",
};

export interface MemoryEntry {
  id: string; text: string; status: "active" | "suggested";
  scope?: "workspace" | "personal"; ownerUserId?: string | null;
  sourceType?: string | null; sourceId?: string | null; sourceTitle?: string | null;
  expiresAt?: string | null;
  createdBy: string | null; createdByName: string; createdAt: string;
  updatedBy: string | null; updatedByName: string; updatedAt: string;
  mine: boolean;
}
export interface InstructionSet {
  id: string; name: string; body: string; shared: boolean; ownerId: string; ownerName: string; mine: boolean; canEdit: boolean; updatedAt: string;
  version?: number; description?: string; allowedTools?: string[]; defaultScope?: string | null; requireApproval?: boolean;
}
export type KnobKind = "text" | "number" | "boolean" | "select";
export interface KnobSpec {
  key: string;
  label: string;
  kind: KnobKind;
  defaultValue?: string | number | boolean;
  options?: string[];
  required?: boolean;
}
export interface UnusableItem {
  id: string;
  label: string;
  reason: string;
}

export interface Routine {
  id: string; name: string; instructionId: string; instructionName: string | null; trigger: RoutineTrigger; hour: number; weekday: number;
  formId: string | null; projectId: string | null; output: RoutineOutput; channelId: string | null; channelName: string | null;
  enabled: boolean; createdByName: string; nextRunAt: string | null; lastRunAt: string | null; lastStatus: string | null;
  ownerUserId?: string | null; budgetDailyUnits?: number; maxToolCalls?: number;
  stopConditions?: { maxConsecutiveFailures?: number };
  recipients?: string[]; reviewMode?: "review_queue" | "auto"; allowedTools?: string[];
  knobs?: KnobSpec[];
  consecutiveFailures?: number; pausedReason?: string | null;
}

export function normalizeKnobs(raw: unknown): KnobSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: KnobSpec[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const key = String(o.key ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
    const label = String(o.label ?? key).trim().slice(0, 80);
    const kind = o.kind === "number" || o.kind === "boolean" || o.kind === "select" ? o.kind : "text";
    if (!key || !label || seen.has(key)) continue;
    seen.add(key);
    const options = kind === "select" && Array.isArray(o.options)
      ? o.options.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().slice(0, 60)).slice(0, 20)
      : undefined;
    out.push({
      key,
      label,
      kind,
      ...(o.defaultValue !== undefined ? { defaultValue: o.defaultValue as string | number | boolean } : {}),
      ...(options?.length ? { options } : {}),
      ...(o.required ? { required: true } : {}),
    });
  }
  return out;
}

export function validateKnobValues(specs: KnobSpec[], values: Record<string, unknown> = {}): { resolved: Record<string, unknown>; errors: string[] } {
  const resolved: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const k of specs) {
    const raw = values[k.key] !== undefined ? values[k.key] : k.defaultValue;
    if (raw === undefined || raw === null || raw === "") {
      if (k.required) errors.push(`${k.label} is required.`);
      continue;
    }
    if (k.kind === "number") {
      const n = Number(raw);
      if (!Number.isFinite(n)) errors.push(`${k.label} must be a number.`);
      else resolved[k.key] = n;
    } else if (k.kind === "boolean") {
      resolved[k.key] = Boolean(raw);
    } else if (k.kind === "select") {
      const s = String(raw);
      if (k.options?.length && !k.options.includes(s)) errors.push(`${k.label} must be one of: ${k.options.join(", ")}.`);
      else resolved[k.key] = s;
    } else {
      resolved[k.key] = String(raw).slice(0, 500);
    }
  }
  return { resolved, errors };
}
export interface RunEntry {
  id: string; kind: RunKind; label: string; status: RunStatus; reason: string | null; reasonText: string | null;
  output: "draft" | "chat" | "none"; result: string | null; channelId: string | null; messageId: string | null;
  actorName: string; createdAt: string; finishedAt: string | null; mine: boolean;
  provider?: string | null; model?: string | null; fallbackReason?: string | null;
  tokensIn?: number | null; tokensOut?: number | null; units?: number | null;
  toolTrace?: { tool: string; label: string; matchCount?: number; ms: number; ok: boolean }[];
  sources?: { n: number; type: string; id: string; title: string; url: string; at?: string | null; sourceSystem?: string; isImported?: boolean }[];
  reviewStatus?: "not_needed" | "pending_review" | "approved" | "rejected";
  reviewedBy?: string | null; reviewedAt?: string | null;
  proposals?: { id: string; toolName: string; impactTier: "standard" | "high"; status: string; title: string; summary: string; targetUrl: string | null; warning: string | null }[];
}
/** Try it can show the routing notice separately without changing the run log's result. */
export interface TryRunEntry extends RunEntry {
  preview?: { draft: string; fallbackMessage: string };
}

export interface TeamAiState {
  isAdmin: boolean;
  /** source: own_key = the workspace's key (no daily free limit); built_in = free built in AI under the daily limit; none = nothing can run. */
  /** keyProblem (QUAL1): set while the provider refuses the saved key (then source is built_in or none), with the plain sentence. */
  ai: { on: boolean; key: boolean; provider: string | null; source: "own_key" | "built_in" | "none"; freeUsed: number; freeLimit: number; freePeriod: "day" | "week"; keyProblem?: "key_refused" | "no_credit" | "model_unavailable"; keyProblemMessage?: string | null };
  usedToday: number;
  /** POL2 (HQ MB-329): the workspace time zone routines run in (an IANA name, UTC when unset). */
  zone?: string;
  caps: { runsPerDay: number; routinesMax: number; memoryMax: number };
  channels: { id: string; name: string; private: boolean }[];
  forms: { id: string; name: string }[];
  projects: { id: string; name: string }[];
}

/** One line of text: trims, folds runs of spaces and drops control characters (keeps new lines when asked). */
export function cleanText(raw: unknown, max: number, keepLines = false): string {
  const s = [...String(raw ?? "").replace(/\r\n?/g, "\n")].filter((ch) => { const c = ch.charCodeAt(0); return c === 9 || c === 10 || (c >= 32 && c !== 127); }).join("");
  const out = keepLines ? s.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim() : s.replace(/\s+/g, " ").trim();
  return out.slice(0, max);
}

const MENTION = /(^|[\s(])@(?:assistant|agent|ai)\b[:,]?/i;
const AGENT_TAG_RE = /<@agent:([A-Za-z0-9_-]{1,64})>/;
const MEMBER_TAG_RE = /<@member:([A-Za-z0-9_-]{1,64})>/g;

/** True when a chat message asks the assistant or an AI agent (not inside code). */
export function mentionsAssistant(body: string, agentMemberIds?: ReadonlySet<string>): boolean {
  const text = String(body ?? "").replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ");
  if (MENTION.test(text) || AGENT_TAG_RE.test(text)) return true;
  if (agentMemberIds?.size) {
    for (const m of text.matchAll(MEMBER_TAG_RE)) {
      if (agentMemberIds.has(m[1])) return true;
    }
  }
  return false;
}

/** Returns the targeted custom AI agent or agent member id mentioned in `body`, if any. */
export function extractMentionedAgentTarget(body: string, agentMemberIds?: ReadonlySet<string>): { kind: "agent" | "member"; id: string } | null {
  const text = String(body ?? "").replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ");
  const agentMatch = AGENT_TAG_RE.exec(text);
  if (agentMatch) return { kind: "agent", id: agentMatch[1] };
  if (agentMemberIds?.size) {
    for (const m of text.matchAll(MEMBER_TAG_RE)) {
      if (agentMemberIds.has(m[1])) return { kind: "member", id: m[1] };
    }
  }
  return null;
}

/** The question with "@assistant", "@agent", "@ai" and mention tags taken out. */
export function questionOf(body: string): string {
  return cleanText(String(body ?? "").replace(/<@(member|agent):[A-Za-z0-9_-]{1,64}>/g, " ").replace(new RegExp(MENTION.source, "gi"), " "), TEAMAI_CAPS.questionChars);
}

/** The offset of a time zone from UTC at an instant, in ms (positive east of UTC). */
export function zoneOffsetMs(at: number, tz: string): number {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(at))) if (x.type !== "literal") p[x.type] = Number(x.value);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, p.second);
  return asUtc - Math.floor(at / 1000) * 1000;
}

function validZone(tz: string): string {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return "UTC"; }
}

/** The local calendar day of an instant in a zone, as [year, month (1 to 12), day, weekday (0 Sunday)]. */
function localDay(at: number, tz: string): [number, number, number, number] {
  const d = new Date(at + zoneOffsetMs(at, tz));
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCDay()];
}

/** The UTC instant of a local wall time in a zone (the first match when clocks go back; the next hour when it is skipped). */
export function zonedTime(y: number, m: number, d: number, hour: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, hour);
  let at = guess - zoneOffsetMs(guess, tz);
  const again = guess - zoneOffsetMs(at, tz);
  if (again !== at) at = Math.min(at, again);
  return at;
}

/** The next time a daily or weekly routine runs, strictly after `now`, in the workspace's zone. */
export function nextRunAt(now: number, tzRaw: string, trigger: RoutineTrigger, hour: number, weekday: number): number | null {
  if (trigger !== "daily" && trigger !== "weekly") return null;
  const tz = validZone(tzRaw || "UTC");
  const h = Math.min(23, Math.max(0, Math.trunc(hour)));
  const [y, m, d] = localDay(now, tz);
  for (let i = 0; i < 9; i++) {
    const base = new Date(Date.UTC(y, m - 1, d + i, 12));
    if (trigger === "weekly" && base.getUTCDay() !== weekday) continue;
    const at = zonedTime(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), h, tz);
    if (at > now) return at;
  }
  return null;
}

/** Numbers like [2] the answer cites, in order, only those that exist. */
export function citedNumbers(answer: string, count: number): number[] {
  const out: number[] = [];
  for (const m of answer.matchAll(/\[(\d{1,2})\]/g)) { const n = Number(m[1]); if (n >= 1 && n <= count && !out.includes(n)) out.push(n); }
  return out;
}

/** Local calendar date YYYY-MM-DD in the given timezone (default UTC). */
export function dayKeyInZone(now: number, tz?: string | null): string {
  const z = validZone(tz || "UTC");
  const [y, m, d] = localDay(now, z);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The local midnight day start for the daily cap (UTC by default). */
export function dayStart(now: number, tz = "UTC"): number {
  const z = validZone(tz || "UTC");
  if (z === "UTC") {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  const [y, m, d] = localDay(now, z);
  return zonedTime(y, m, d, 0, z);
}

export function describeSchedule(r: Pick<Routine, "trigger" | "hour" | "weekday">): string {
  const hh = `${String(r.hour).padStart(2, "0")}:00`;
  if (r.trigger === "daily") return `Every day at ${hh}`;
  if (r.trigger === "weekly") return `Every ${WEEKDAYS[r.weekday] ?? "Monday"} at ${hh}`;
  return TRIGGER_LABEL[r.trigger];
}

/** The friendly line the assistant posts in a thread when the workspace's free built in AI runs are used up (no AI call is made). */
export const FREE_LIMIT_REPLY = "This workspace's free AI runs are used up for now. Add your own AI key in Settings for unlimited use, or ask again later.";

/** Start of the free limit window: the workspace day, or the week from Monday 00:00 in `tz`. */
export function freeWindowStart(now: number, period: "day" | "week", tz = "UTC"): number {
  const z = validZone(tz || "UTC");
  const [y, m, d, wd] = localDay(now, z);
  if (period === "day") return dayStart(now, z);
  const back = (wd + 6) % 7;
  const mon = new Date(Date.UTC(y, m - 1, d - back, 12));
  return zonedTime(mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate(), 0, z);
}

/** POL2 (HQ MB-329): a time in the workspace's zone, so "Every day at 09:00" and "Next ..." read on one clock.
 * The zone name is added only when the viewer's own clock differs. */
export function whenInZone(iso: string | null, zone: string | undefined, viewerZone?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  let tz = zone || "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { tz = "UTC"; }
  const mine = viewerZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const opts: Intl.DateTimeFormatOptions = { timeZone: tz, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };
  if (mine !== tz) opts.timeZoneName = "short";
  return d.toLocaleString(undefined, opts);
}
