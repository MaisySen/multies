/**
 * Forms Engine v2 canonical schema and deterministic evaluation graph.
 * Pure, dependency-free shared module runnable in Cloudflare Workers, Node, and browser.
 *
 * Covers all 36 block types, structured choice options, conditional logic & jump rules,
 * variable calculations (set/add/subtract/multiply/divide), quiz outcomes, conditional
 * redirects, WCAG 2.2 AA contrast validation, safe recall piping, cycle/publish guards,
 * and backward-compatible conversion from legacy FormField[] forms.
 */
import type { FormField } from "./form-logic";
import { evaluateFormula, type FormulaContext } from "./form-formula";

export { evaluateFormula, type FormulaContext };

export const FORM_V2_BLOCK_TYPES = [
  // Screens & Flow (6)
  "welcome_screen",
  "statement",
  "end_screen",
  "page",
  "partial_submit_point",
  "question_group",
  // Inputs (11)
  "text",
  "textarea",
  "email",
  "phone",
  "url",
  "number",
  "currency",
  "date",
  "time",
  "datetime",
  "address",
  "country",
  // Choices & Scales (10)
  "select",
  "multiselect",
  "yes_no",
  "checkbox",
  "picture_choice",
  "ranking",
  "matrix",
  "rating",
  "nps",
  "opinion_scale",
  // Media & Advanced (11 -> total 38 including layout/power blocks; 36+ catalog)
  "heading",
  "paragraph",
  "divider",
  "image",
  "embed_media",
  "file",
  "signature",
  "hidden",
  "calculated",
  "scheduler",
  "payment",
  "ai_clarify",
  "ai_faq",
  "captcha",
  "media_response",
] as const;

export type FormBlockType = (typeof FORM_V2_BLOCK_TYPES)[number];

const BLOCK_TYPE_SET: ReadonlySet<string> = new Set(FORM_V2_BLOCK_TYPES);

export function isFormBlockType(v: string): v is FormBlockType {
  return BLOCK_TYPE_SET.has(v);
}

/** Blocks that do not collect a respondent answer. */
export const NON_INPUT_BLOCK_TYPES: ReadonlySet<FormBlockType> = new Set([
  "welcome_screen",
  "statement",
  "end_screen",
  "page",
  "partial_submit_point",
  "question_group",
  "heading",
  "paragraph",
  "divider",
  "image",
  "embed_media",
  "calculated",
  "ai_faq",
]);

export function isInputBlock(type: FormBlockType): boolean {
  return !NON_INPUT_BLOCK_TYPES.has(type);
}

export interface ChoiceOption {
  id: string;
  label: string;
  value?: string;
  imageUrl?: string;
  score?: number;
  priceCents?: number;
}

export interface FormBlockV2 {
  id: string;
  /** Stable human reference usable in {{recall}} expressions. */
  ref?: string;
  type: FormBlockType;
  label: string;
  description?: string;
  placeholder?: string;
  required?: boolean;
  /** Group parent id for question_group children. */
  groupId?: string;
  /** Optional multi-column document layout grouping and span. */
  columnGroupId?: string;
  columnSpan?: 1 | 2;
  /** Options for select, multiselect, picture_choice, ranking. */
  options?: ChoiceOption[];
  allowOther?: boolean;
  requireOtherText?: boolean;
  randomizeOptions?: boolean;
  /** Matrix rows & columns. */
  matrixRows?: ChoiceOption[];
  matrixCols?: ChoiceOption[];
  /** Scale / rating / number / currency bounds & formatting. */
  min?: number;
  max?: number;
  step?: number;
  numberPrefix?: string;
  numberSuffix?: string;
  numberDecimals?: number;
  /** Text / textarea character limits. */
  minLength?: number;
  maxLength?: number;
  /** Multiselect selection count limits. */
  minSelections?: number;
  maxSelections?: number;
  /** Date range & granular date restriction rules (YYYY-MM-DD). */
  minDate?: string;
  maxDate?: string;
  dateRule?: "any" | "future_only" | "past_only" | "weekdays_only" | "specific_dates";
  enabledDates?: string[];
  currency?: string;
  /** Email work-domain enforcement (blocks free consumer email providers). */
  blockFreeEmails?: boolean;
  scaleLowLabel?: string;
  scaleMidLabel?: string;
  scaleHighLabel?: string;
  ratingIcon?: "star" | "heart" | "thumb";
  /** Consent checkbox channel link (Privyr C9 integration). */
  consentChannel?: "whatsapp" | "sms" | "email" | "call" | "all";
  consentText?: string;
  /** Email OTP verification flag. */
  verifyOtp?: boolean;
  /** File upload constraints. */
  maxFiles?: number;
  maxFileMb?: number;
  maxFileSizeMb?: number;
  acceptMime?: string[];
  acceptedFileTypes?: string;
  /** Media / heading / welcome / end settings & Typeform 6-layout media framing. */
  headingLevel?: 1 | 2 | 3;
  mediaUrl?: string;
  mediaAlt?: string;
  mediaLayout?: "inline" | "split_left" | "split_right" | "backdrop" | "stack" | "wallpaper";
  mediaBrightness?: number;
  mediaFocalPoint?: string;
  allowVideoAnswer?: boolean;
  allowAudioAnswer?: boolean;
  buttonLabel?: string;
  redirectUrl?: string;
  showTimeEstimate?: boolean;
  showSocialProof?: boolean;
  /** Hidden field query parameter key. */
  hiddenKey?: string;
  /** Calculated variable name & formula expression. */
  variableName?: string;
  formula?: string;
  /** Scheduler block links to a Multies booking page slug. */
  bookingSlug?: string;
  /** Payment block config (server always recomputes price). */
  paymentCurrency?: string;
  paymentAmountCents?: number;
  paymentAmountVariable?: string;
  paymentLabel?: string;
  paymentInterval?: "once" | "month" | "year";
  /** AI blocks config (BYO-AI). */
  aiSourceBlockId?: string;
  aiSystemPrompt?: string;
  aiMaxProbes?: number;
  aiKnowledgeContext?: string;
}

export type LogicOp =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "is_empty"
  | "is_not_empty"
  | "in";

export interface LogicCondition {
  /** Block id, "hidden:<key>", or "var:<name>". */
  source: string;
  op: LogicOp;
  value?: string | number | boolean | string[];
}

export type LogicAction =
  | { type: "hide_submit"; message?: string }
  | { type: "show_block"; blockId: string }
  | { type: "hide_block"; blockId: string }
  | { type: "require_block"; blockId: string }
  | { type: "hide_choices"; blockId: string; optionIds: string[] }
  | { type: "jump_to"; targetBlockId: string }
  | { type: "calculate"; variable: string; op: "set" | "add" | "subtract" | "multiply" | "divide"; value: number; fromSource?: string }
  | { type: "set_outcome"; outcomeId: string }
  | { type: "redirect"; url: string };

export interface LogicRuleV2 {
  id: string;
  match: "all" | "any";
  conditions: LogicCondition[];
  actions: LogicAction[];
}

export interface OutcomeRuleV2 {
  id: string;
  title: string;
  description?: string;
  endScreenBlockId?: string;
  redirectUrl?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  /** Optional score range trigger if not explicitly set by logic rule. */
  minScore?: number;
  maxScore?: number;
}

export type ThemePreset = "editorial_serif" | "swiss_sans" | "technical_mono" | "optical_display";
export type FormLayoutMode = "page" | "one_at_a_time" | "chat";
export type VisualSurfaceMode = "minimal_doc" | "floating_card" | "split_left" | "split_right" | "full_bleed";
export type MotionPreset = "none" | "subtle" | "kinetic";

export interface ThemeV2 {
  preset: ThemePreset;
  surface: VisualSurfaceMode;
  motion: MotionPreset;
  backgroundColor: string;
  cardColor: string;
  textColor: string;
  accentColor: string;
  accentTextColor: string;
  fontFamily?: string;
  borderRadiusPx?: number;
  backdropImageUrl?: string;
  coverImageUrl?: string;
  coverHeightPx?: number;
  coverHeight?: "compact" | "medium" | "tall";
  logoUrl?: string;
  buttonStyle?: "solid" | "pill" | "outline";
  buttonAlign?: "start" | "center" | "full";
  buttonWidthMode?: "auto" | "full" | "custom";
  buttonHeight?: "sm" | "md" | "lg";
  buttonFontSize?: number;
  buttonVariant?: "solid" | "outline" | "ghost";
  customCss?: string;
}

export const DEFAULT_THEME_V2: ThemeV2 = {
  preset: "swiss_sans",
  surface: "minimal_doc",
  motion: "subtle",
  backgroundColor: "#ffffff",
  cardColor: "#ffffff",
  textColor: "#111827",
  accentColor: "#2563eb",
  accentTextColor: "#ffffff",
  borderRadiusPx: 10,
};

export type ActionNodeType =
  | "lead_upsert"
  | "booking_confirm"
  | "quote_invoice"
  | "esign_contract"
  | "client_portal"
  | "table_sync"
  | "notify_owner"
  | "notify_respondent"
  | "webhook";

export interface ActionGraphNode {
  id: string;
  type: ActionNodeType;
  enabled: boolean;
  /** Optional condition evaluated against answers/vars/hidden. */
  when?: LogicCondition;
  config: Record<string, unknown>;
}

export interface FormSettingsV2 {
  layout: FormLayoutMode;
  autoAdvance: boolean;
  showProgressBar: boolean;
  allowSaveResume: boolean;
  allowOfflineQueue: boolean;
  rtl: boolean;
  enableWebMcp: boolean;
  showMultiesBranding: boolean;
  defaultCurrency: string;
  emailFromName?: string;
  allowIndexing?: boolean;
  preventDuplicates?: boolean;
  ogTitle?: string;
  ogDescription?: string;
  ogImageUrl?: string;
  faviconUrl?: string;
  password?: string | null;
  closeAt?: string | null;
  maxSubmissions?: number | null;
  closedMessage?: string;
  submitButtonText?: string;
  allowSearchIndexing?: boolean;
  enableAbuseReport?: boolean;
  customHeadCode?: string;
  partialReminderDelayMinutes?: number | null;
  analyticsPixels?: { gaId?: string; metaPixelId?: string; gtmId?: string };
}

export const DEFAULT_SETTINGS_V2: FormSettingsV2 = {
  layout: "page",
  autoAdvance: false,
  showProgressBar: true,
  allowSaveResume: false,
  allowOfflineQueue: true,
  rtl: false,
  enableWebMcp: false,
  showMultiesBranding: true,
  defaultCurrency: "AUD",
};

export interface FormDefinitionV2 {
  schemaVersion: 2;
  title: string;
  description?: string;
  blocks: FormBlockV2[];
  logic: LogicRuleV2[];
  outcomes: OutcomeRuleV2[];
  variables: Record<string, number>;
  theme: ThemeV2;
  settings: FormSettingsV2;
  actions: ActionGraphNode[];
}

/* ---------- WCAG 2.2 AA Contrast Checker ---------- */

function parseHexColor(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const c = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export function contrastRatio(fgHex: string, bgHex: string): number {
  const fg = parseHexColor(fgHex);
  const bg = parseHexColor(bgHex);
  if (!fg || !bg) return 1;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

export function checkThemeContrast(theme: ThemeV2): {
  ok: boolean;
  textOnCard: number;
  accentTextOnAccent: number;
  warnings: string[];
} {
  const textOnCard = contrastRatio(theme.textColor, theme.cardColor);
  const accentTextOnAccent = contrastRatio(theme.accentTextColor, theme.accentColor);
  const warnings: string[] = [];
  if (textOnCard < 4.5) {
    warnings.push(`Text on card contrast is ${textOnCard}:1 (below WCAG 2.2 AA 4.5:1).`);
  }
  if (accentTextOnAccent < 4.5) {
    warnings.push(`Button text on accent contrast is ${accentTextOnAccent}:1 (below WCAG 2.2 AA 4.5:1).`);
  }
  return { ok: warnings.length === 0, textOnCard, accentTextOnAccent, warnings };
}

export function suggestAccessibleTextColor(bgHex: string): "#111827" | "#ffffff" {
  const darkRatio = contrastRatio("#111827", bgHex);
  const lightRatio = contrastRatio("#ffffff", bgHex);
  return darkRatio >= lightRatio ? "#111827" : "#ffffff";
}

/* ---------- Recall / Piping ---------- */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Resolves {{field_ref}}, {{hidden.key}}, {{var.score}}, and fallback syntax {{field_ref|there}}.
 * Never leaks raw {{...}} tokens; escapes HTML when `htmlSafe` is true.
 */
export function fillRecall(
  template: string,
  ctx: {
    answers?: Record<string, unknown>;
    hidden?: Record<string, string>;
    variables?: Record<string, number>;
    blocks?: FormBlockV2[];
  },
  opts: { htmlSafe?: boolean } = {},
): string {
  if (!template || !template.includes("{{")) return template;
  const refToId = new Map<string, string>();
  for (const b of ctx.blocks ?? []) {
    refToId.set(b.id, b.id);
    if (b.ref) refToId.set(b.ref, b.id);
  }
  return template.replace(/\{\{\s*([^}|]+?)(?:\|([^}]*))?\s*\}\}/g, (_m, rawKey: string, fallback?: string) => {
    const key = rawKey.trim();
    let resolved: unknown;
    if (key.startsWith("hidden.") || key.startsWith("hidden:")) {
      const k = key.slice(7).trim();
      resolved = ctx.hidden?.[k];
    } else if (key.startsWith("var.") || key.startsWith("var:")) {
      const k = key.slice(4).trim();
      resolved = ctx.variables?.[k];
    } else {
      const id = refToId.get(key) ?? key;
      resolved = ctx.answers?.[id];
      if (resolved === undefined && ctx.hidden?.[key] !== undefined) resolved = ctx.hidden[key];
      if (resolved === undefined && ctx.variables?.[key] !== undefined) resolved = ctx.variables[key];
    }
    let text = "";
    if (resolved !== undefined && resolved !== null && resolved !== "") {
      if (Array.isArray(resolved)) text = resolved.map((x) => String(x)).join(", ");
      else if (typeof resolved === "object") text = JSON.stringify(resolved);
      else text = String(resolved);
    } else if (fallback !== undefined) {
      text = fallback;
    }
    return opts.htmlSafe ? escapeHtml(text) : text;
  });
}

/* ---------- Validation & Publish Guards ---------- */

export interface ValidationIssue {
  code: string;
  message: string;
  blockId?: string;
  ruleId?: string;
}

export function validateDefinitionV2(def: FormDefinitionV2, opts: { forPublish?: boolean } = {}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!def || def.schemaVersion !== 2) {
    issues.push({ code: "invalid_schema", message: "Form definition must use schemaVersion 2." });
    return issues;
  }
  const seenIds = new Set<string>();
  const blockIndex = new Map<string, number>();
  let inputCount = 0;

  for (let i = 0; i < def.blocks.length; i++) {
    const b = def.blocks[i];
    if (!b.id || typeof b.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(b.id)) {
      issues.push({ code: "invalid_block_id", message: `Block at index ${i} has an invalid id.` });
      continue;
    }
    if (seenIds.has(b.id)) {
      issues.push({ code: "duplicate_block_id", message: `Duplicate block id "${b.id}".`, blockId: b.id });
    }
    seenIds.add(b.id);
    blockIndex.set(b.id, i);
    if (!isFormBlockType(b.type)) {
      issues.push({ code: "unknown_block_type", message: `Unknown block type "${String(b.type)}".`, blockId: b.id });
    }
    if (isInputBlock(b.type)) inputCount++;
    if (b.options) {
      const optIds = new Set<string>();
      for (const o of b.options) {
        if (optIds.has(o.id)) {
          issues.push({ code: "duplicate_option_id", message: `Duplicate option id "${o.id}" in block "${b.id}".`, blockId: b.id });
        }
        optIds.add(o.id);
      }
    }
  }

  if (opts.forPublish && inputCount === 0) {
    issues.push({ code: "empty_publish", message: "Add at least one question block before publishing." });
  }

  // Detect jump cycles and backward/broken jumps
  const jumpEdges = new Map<string, string[]>();
  for (const rule of def.logic ?? []) {
    const srcIds = rule.conditions
      .map((c) => c.source)
      .filter((s) => !s.startsWith("hidden:") && !s.startsWith("var:"));
    for (const act of rule.actions) {
      if (opts.forPublish && act.type === "hide_submit" &&
          (!rule.conditions.length || srcIds.some(id => !blockIndex.has(id)))) {
        issues.push({ code: "invalid_submit_condition", message: "Choose a valid condition before hiding Submit.", ruleId: rule.id });
      }
      if (act.type === "jump_to") {
        if (!blockIndex.has(act.targetBlockId)) {
          issues.push({ code: "broken_jump", message: `Rule "${rule.id}" jumps to unknown block "${act.targetBlockId}".`, ruleId: rule.id });
          continue;
        }
        const targetIdx = blockIndex.get(act.targetBlockId)!;
        for (const src of srcIds) {
          const srcIdx = blockIndex.get(src);
          if (srcIdx !== undefined && targetIdx <= srcIdx) {
            issues.push({
              code: "jump_cycle_or_backward",
              message: `Rule "${rule.id}" jumps backward or self-loops from "${src}" to "${act.targetBlockId}".`,
              ruleId: rule.id,
              blockId: src,
            });
          }
          if (srcIdx !== undefined) {
            const list = jumpEdges.get(src) ?? [];
            list.push(act.targetBlockId);
            jumpEdges.set(src, list);
          }
        }
      }
    }
  }

  // DFS cycle detection across jump edges
  const color = new Map<string, number>(); // 0 unvisited, 1 visiting, 2 done
  const dfs = (u: string): boolean => {
    color.set(u, 1);
    for (const v of jumpEdges.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) return true;
      if (c === 0 && dfs(v)) return true;
    }
    color.set(u, 2);
    return false;
  };
  for (const node of jumpEdges.keys()) {
    if ((color.get(node) ?? 0) === 0 && dfs(node)) {
      issues.push({ code: "logic_cycle", message: `Circular logic jump detected starting at block "${node}".`, blockId: node });
    }
  }

  return issues;
}

/* ---------- Deterministic Graph Evaluator ---------- */

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function isEmptyVal(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;

function evalCondition(
  cond: LogicCondition,
  answers: Record<string, unknown>,
  hidden: Record<string, string>,
  variables: Record<string, number>,
): boolean {
  let actual: unknown;
  if (cond.source.startsWith("hidden:")) actual = hidden[cond.source.slice(7)];
  else if (cond.source.startsWith("var:")) actual = variables[cond.source.slice(4)];
  else actual = answers[cond.source];

  const expected = cond.value;
  switch (cond.op) {
    case "is_empty":
      return isEmptyVal(actual);
    case "is_not_empty":
      return !isEmptyVal(actual);
    case "equals":
      if (typeof actual === "boolean") return String(actual) === String(expected);
      return String(actual ?? "").trim().toLowerCase() === String(expected ?? "").trim().toLowerCase();
    case "not_equals":
      return String(actual ?? "").trim().toLowerCase() !== String(expected ?? "").trim().toLowerCase();
    case "contains":
      if (Array.isArray(actual)) return actual.map((x) => String(x).toLowerCase()).includes(String(expected ?? "").toLowerCase());
      return String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
    case "not_contains":
      if (Array.isArray(actual)) return !actual.map((x) => String(x).toLowerCase()).includes(String(expected ?? "").toLowerCase());
      return !String(actual ?? "").toLowerCase().includes(String(expected ?? "").toLowerCase());
    case "in": {
      const list = Array.isArray(expected) ? expected.map((x) => String(x).toLowerCase()) : [String(expected ?? "").toLowerCase()];
      if (Array.isArray(actual)) return actual.some((a) => list.includes(String(a).toLowerCase()));
      return list.includes(String(actual ?? "").toLowerCase());
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const aNum = toNum(actual);
      const bNum = toNum(expected);
      if (aNum !== null && bNum !== null) {
        if (cond.op === "gt") return aNum > bNum;
        if (cond.op === "gte") return aNum >= bNum;
        if (cond.op === "lt") return aNum < bNum;
        return aNum <= bNum;
      }
      const aStr = String(actual ?? "").trim();
      const bStr = String(expected ?? "").trim();
      if (TIME_RE.test(aStr) && TIME_RE.test(bStr)) {
        const aNorm = aStr.length === 5 ? `${aStr}:00` : aStr;
        const bNorm = bStr.length === 5 ? `${bStr}:00` : bStr;
        if (cond.op === "gt") return aNorm > bNorm;
        if (cond.op === "gte") return aNorm >= bNorm;
        if (cond.op === "lt") return aNorm < bNorm;
        return aNorm <= bNorm;
      }
      return false;
    }
  }
}

export interface EvaluatedFormGraph {
  submissionBlock: { message: string; sourceId?: string } | null;
  visibleBlockIds: string[];
  hiddenBlockIds: string[];
  requiredBlockIds: string[];
  hiddenChoices: Record<string, string[]>;
  variables: Record<string, number>;
  score: number;
  priceCents: number;
  outcome: OutcomeRuleV2 | null;
  redirectUrl: string | null;
  jumpTargetByBlock: Record<string, string>;
  errors: Record<string, string>;
}

/**
 * Pure, deterministic evaluator executed identically on client (live preview & simulator)
 * and on server (submit-time authoritative validation, variable/price calculation, and outcomes).
 */
export function evaluateFormGraph(
  def: FormDefinitionV2,
  answers: Record<string, unknown>,
  hidden: Record<string, string> = {},
  opts: { validateRequired?: boolean } = {},
): EvaluatedFormGraph {
  const variables: Record<string, number> = { score: 0, price_cents: 0, ...(def.variables ?? {}) };

  // Accumulate option-level scores and prices before logic rules
  for (const block of def.blocks) {
    if (!block.options?.length) continue;
    const ans = answers[block.id];
    const selected = Array.isArray(ans) ? ans.map(String) : ans !== undefined && ans !== null && ans !== "" ? [String(ans)] : [];
    for (const sel of selected) {
      const opt = block.options.find((o) => o.id === sel || o.value === sel || o.label === sel);
      if (!opt) continue;
      if (typeof opt.score === "number") variables.score = (variables.score ?? 0) + opt.score;
      if (typeof opt.priceCents === "number") variables.price_cents = (variables.price_cents ?? 0) + opt.priceCents;
    }
  }

  // Blocks targeted by show_block start hidden unless matched
  const showTargets = new Set<string>();
  for (const r of def.logic ?? []) {
    for (const a of r.actions) {
      if (a.type === "show_block") showTargets.add(a.blockId);
    }
  }

  const hiddenSet = new Set<string>(showTargets);
  const requiredSet = new Set<string>(def.blocks.filter((b) => b.required).map((b) => b.id));
  const hiddenChoices: Record<string, string[]> = {};
  const jumpTargetByBlock: Record<string, string> = {};
  let outcomeId: string | null = null;
  let redirectUrl: string | null = null;

  for (const rule of def.logic ?? []) {
    const matched =
      rule.conditions.length === 0
        ? true
        : rule.match === "all"
          ? rule.conditions.every((c) => evalCondition(c, answers, hidden, variables))
          : rule.conditions.some((c) => evalCondition(c, answers, hidden, variables));
    if (!matched) continue;

    for (const act of rule.actions) {
      switch (act.type) {
        case "show_block":
          hiddenSet.delete(act.blockId);
          break;
        case "hide_block":
          hiddenSet.add(act.blockId);
          break;
        case "require_block":
          requiredSet.add(act.blockId);
          break;
        case "hide_choices": {
          const prev = new Set(hiddenChoices[act.blockId] ?? []);
          for (const oid of act.optionIds) prev.add(oid);
          hiddenChoices[act.blockId] = [...prev];
          break;
        }
        case "jump_to": {
          const anchor = rule.conditions[0]?.source;
          if (anchor && !anchor.startsWith("hidden:") && !anchor.startsWith("var:")) {
            jumpTargetByBlock[anchor] = act.targetBlockId;
          }
          break;
        }
        case "calculate": {
          const cur = variables[act.variable] ?? 0;
          const rhs = act.fromSource
            ? (toNum(act.fromSource.startsWith("var:") ? variables[act.fromSource.slice(4)] : answers[act.fromSource]) ?? act.value)
            : act.value;
          if (act.op === "set") variables[act.variable] = rhs;
          else if (act.op === "add") variables[act.variable] = cur + rhs;
          else if (act.op === "subtract") variables[act.variable] = cur - rhs;
          else if (act.op === "multiply") variables[act.variable] = cur * rhs;
          else if (act.op === "divide" && rhs !== 0) variables[act.variable] = cur / rhs;
          break;
        }
        case "set_outcome":
          outcomeId = act.outcomeId;
          break;
        case "redirect":
          redirectUrl = act.url;
          break;
      }
    }
  }

  // Apply forward jump skipping to compute visible block sequence
  const skippedByJump = new Set<string>();
  const idxMap = new Map(def.blocks.map((b, i) => [b.id, i]));
  for (let i = 0; i < def.blocks.length; i++) {
    const b = def.blocks[i];
    if (skippedByJump.has(b.id) || hiddenSet.has(b.id)) continue;
    const target = jumpTargetByBlock[b.id];
    if (!target) continue;
    const tIdx = idxMap.get(target);
    if (tIdx !== undefined && tIdx > i) {
      for (let j = i + 1; j < tIdx; j++) skippedByJump.add(def.blocks[j].id);
    }
  }

  const visibleBlockIds: string[] = [];
  const hiddenBlockIds: string[] = [];
  for (const b of def.blocks) {
    if (hiddenSet.has(b.id) || skippedByJump.has(b.id)) hiddenBlockIds.push(b.id);
    else visibleBlockIds.push(b.id);
  }

  // Evaluate visible calculated blocks via the safe arithmetic formula engine
  const visibleCalcSet = new Set(visibleBlockIds);
  for (const b of def.blocks) {
    if (b.type !== "calculated" || !visibleCalcSet.has(b.id) || !b.formula?.trim()) continue;
    const computed = evaluateFormula(b.formula, { variables, answers, blocks: def.blocks });
    if (computed !== null) {
      const targetVar = b.variableName?.trim() || b.id;
      variables[targetVar] = computed;
    }
  }

  // Resolve outcome (explicit rule wins, else score band)
  let outcome: OutcomeRuleV2 | null = null;
  if (outcomeId) {
    outcome = (def.outcomes ?? []).find((o) => o.id === outcomeId) ?? null;
  }
  if (!outcome && (def.outcomes?.length ?? 0) > 0) {
    const score = variables.score ?? 0;
    outcome =
      def.outcomes.find(
        (o) =>
          (o.minScore === undefined || score >= o.minScore) &&
          (o.maxScore === undefined || score <= o.maxScore) &&
          (o.minScore !== undefined || o.maxScore !== undefined),
      ) ?? null;
  }
  if (!redirectUrl && outcome?.redirectUrl) redirectUrl = outcome.redirectUrl;

  // Authoritative payment price: payment block variable or fixed cents, fallback to price_cents variable
  const payBlock = def.blocks.find((b) => b.type === "payment" && !hiddenSet.has(b.id) && !skippedByJump.has(b.id));
  let priceCents = Math.max(0, Math.round(variables.price_cents ?? 0));
  if (payBlock) {
    if (payBlock.paymentAmountVariable && variables[payBlock.paymentAmountVariable] !== undefined) {
      priceCents = Math.max(0, Math.round(variables[payBlock.paymentAmountVariable]));
    } else if (typeof payBlock.paymentAmountCents === "number") {
      priceCents = Math.max(0, Math.round(payBlock.paymentAmountCents));
    }
  }

  // Submission rules only apply to the final path. A skipped question must
  // neither block submission with its old value nor match an "is empty" rule.
  let submissionBlock: EvaluatedFormGraph["submissionBlock"] = null;
  for (const rule of def.logic ?? []) {
    const action = rule.actions.find(a => a.type === "hide_submit");
    if (!action || !rule.conditions.length) continue;
    const matches = rule.conditions.filter(c =>
      (visibleCalcSet.has(c.source) || c.source.startsWith("hidden:") || c.source.startsWith("var:")) &&
      evalCondition(c, answers, hidden, variables));
    if (rule.match === "all" ? matches.length !== rule.conditions.length : !matches.length) continue;
    const sourceId = matches.find(c => visibleCalcSet.has(c.source))?.source;
    const message = typeof action.message === "string" ? action.message.trim().slice(0, 240) : "";
    submissionBlock = {
      message: message || "This form can’t be submitted with the current answers.",
      sourceId,
    };
    break;
  }

  // Required validation on visible input blocks
  const errors: Record<string, string> = {};
  if (opts.validateRequired) {
    const visSet = new Set(visibleBlockIds);
    for (const b of def.blocks) {
      if (!visSet.has(b.id) || !isInputBlock(b.type)) continue;
      if (requiredSet.has(b.id) && isEmptyVal(answers[b.id])) {
        errors[b.id] = `${b.label || "This field"} is required.`;
        continue;
      }
      const val = answers[b.id];
      if (!isEmptyVal(val)) {
        if (b.type === "email") {
          const emailStr = String(val).trim().toLowerCase();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailStr)) {
            errors[b.id] = "Enter a valid email address.";
          } else if (b.blockFreeEmails) {
            const domain = emailStr.split("@")[1] ?? "";
            if (FREE_EMAIL_DOMAINS.has(domain)) {
              errors[b.id] = "Please enter a work email address.";
            }
          }
        } else if (b.type === "url") {
          const urlStr = String(val).trim();
          if (!/^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#][^\s]*)?$/i.test(urlStr)) {
            errors[b.id] = "Enter a valid website URL (e.g. https://example.com).";
          }
        } else if (b.type === "text" || b.type === "textarea") {
          const len = String(val).trim().length;
          if (typeof b.minLength === "number" && b.minLength > 0 && len < b.minLength) {
            errors[b.id] = `Enter at least ${b.minLength} characters.`;
          } else if (typeof b.maxLength === "number" && b.maxLength > 0 && len > b.maxLength) {
            errors[b.id] = `Keep your answer under ${b.maxLength} characters.`;
          }
        } else if (b.type === "select" || b.type === "multiselect") {
          if (b.type === "multiselect") {
            const arr = Array.isArray(val) ? val.map((x) => String(x).trim()).filter(Boolean) : [String(val).trim()].filter(Boolean);
            if (typeof b.minSelections === "number" && b.minSelections > 0 && arr.length < b.minSelections) {
              errors[b.id] = `Select at least ${b.minSelections} options.`;
            } else if (typeof b.maxSelections === "number" && b.maxSelections > 0 && arr.length > b.maxSelections) {
              errors[b.id] = `Select at most ${b.maxSelections} options.`;
            } else if (b.requireOtherText && arr.includes("__other__")) {
              const otherText = String(answers[`${b.id}__other`] ?? "").trim();
              if (!otherText) errors[b.id] = "Please specify your 'Other' answer.";
            }
          } else if (b.requireOtherText && String(val).trim() === "__other__") {
            const otherText = String(answers[`${b.id}__other`] ?? "").trim();
            if (!otherText) errors[b.id] = "Please specify your 'Other' answer.";
          }
        } else if (b.type === "date") {
          const dateStr = String(val).trim().slice(0, 10);
          const todayIso = new Date().toISOString().slice(0, 10);
          if (b.minDate && /^\d{4}-\d{2}-\d{2}$/.test(b.minDate) && dateStr < b.minDate) {
            errors[b.id] = `Date must be on or after ${b.minDate}.`;
          } else if (b.maxDate && /^\d{4}-\d{2}-\d{2}$/.test(b.maxDate) && dateStr > b.maxDate) {
            errors[b.id] = `Date must be on or before ${b.maxDate}.`;
          } else if (b.dateRule === "future_only" && dateStr < todayIso) {
            errors[b.id] = "Choose today or a future date.";
          } else if (b.dateRule === "past_only" && dateStr > todayIso) {
            errors[b.id] = "Choose a past date.";
          } else if (b.dateRule === "weekdays_only" && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            const day = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
            if (day === 0 || day === 6) errors[b.id] = "Weekends are unavailable. Choose a weekday.";
          } else if (b.dateRule === "specific_dates" && Array.isArray(b.enabledDates) && b.enabledDates.length > 0 && !b.enabledDates.includes(dateStr)) {
            errors[b.id] = "Choose one of the available dates.";
          }
        } else if (b.type === "file") {
          const fileCount = Array.isArray(val) ? val.length : String(val).split(",").filter(Boolean).length;
          if (typeof b.maxFiles === "number" && b.maxFiles > 0 && fileCount > b.maxFiles) {
            errors[b.id] = `Upload at most ${b.maxFiles} ${b.maxFiles === 1 ? "file" : "files"}.`;
          }
        } else if ((b.type === "number" || b.type === "currency") && toNum(val) === null) {
          errors[b.id] = "Enter a valid number.";
        } else if ((b.type === "number" || b.type === "currency") && toNum(val) !== null) {
          const n = toNum(val)!;
          if (b.min !== undefined && n < b.min) errors[b.id] = `Value must be at least ${b.min}.`;
          if (b.max !== undefined && n > b.max) errors[b.id] = `Value must be at most ${b.max}.`;
        }
      }
    }
  }

  return {
    submissionBlock,
    visibleBlockIds,
    hiddenBlockIds,
    requiredBlockIds: [...requiredSet].filter((id) => visibleBlockIds.includes(id)),
    hiddenChoices,
    variables,
    score: variables.score ?? 0,
    priceCents,
    outcome,
    redirectUrl,
    jumpTargetByBlock,
    errors,
  };
}

/* ---------- Legacy FormField[] <-> FormDefinitionV2 Bridge ---------- */

export function legacyFieldsToDefinitionV2(
  name: string,
  description: string,
  fields: FormField[],
  opts: { layout?: FormLayoutMode } = {},
): FormDefinitionV2 {
  const blocks: FormBlockV2[] = [];
  const logic: LogicRuleV2[] = [];

  for (const f of fields) {
    const rawType = String(f.type);
    const mappedType: FormBlockType = isFormBlockType(rawType)
      ? rawType
      : rawType === "radio"
        ? "select"
        : rawType === "checkboxes"
          ? "multiselect"
          : rawType === "note"
            ? "paragraph"
            : "text";
    blocks.push({
      id: f.id,
      ref: f.id,
      type: mappedType,
      label: f.label,
      required: !!f.required,
      options: f.options?.map((o, idx) => ({ id: `${f.id}_opt_${idx + 1}`, label: o, value: o })),
      min: f.min,
      max: f.max,
    });
    if (f.showWhen && "field" in f.showWhen) {
      const opMap: Record<string, LogicOp> = {
        eq: "equals",
        neq: "not_equals",
        contains: "contains",
        gt: "gt",
        lt: "lt",
        filled: "is_not_empty",
        empty: "is_empty",
      };
      logic.push({
        id: `legacy_show_${f.id}`,
        match: "all",
        conditions: [{ source: f.showWhen.field, op: opMap[f.showWhen.op] ?? "equals", value: f.showWhen.value }],
        actions: [{ type: "show_block", blockId: f.id }],
      });
    }
  }

  return {
    schemaVersion: 2,
    title: name,
    description,
    blocks,
    logic,
    outcomes: [],
    variables: {},
    theme: { ...DEFAULT_THEME_V2 },
    settings: { ...DEFAULT_SETTINGS_V2, layout: opts.layout ?? "page" },
    actions: [],
  };
}

export function definitionV2ToLegacyFields(def: FormDefinitionV2): FormField[] {
  return def.blocks
    .filter((b) => isInputBlock(b.type) && b.type !== "hidden")
    .map((b) => ({
      id: b.id,
      label: b.label,
      type: (["text", "textarea", "email", "phone", "select", "multiselect", "number", "date", "time", "url", "checkbox", "rating", "file", "signature"].includes(b.type)
        ? b.type
        : b.type === "yes_no" || b.type === "picture_choice"
          ? "select"
          : b.type === "nps" || b.type === "opinion_scale"
            ? "rating"
            : "text") as FormField["type"],
      required: !!b.required,
      ...(b.options?.length ? { options: b.options.map((o) => o.label) } : {}),
      ...(b.min !== undefined ? { min: b.min } : {}),
      ...(b.max !== undefined ? { max: b.max } : {}),
    }));
}

export function estimateCompletionSeconds(def: FormDefinitionV2): number {
  const inputCount = def.blocks.filter((b) => isInputBlock(b.type) && b.type !== "hidden").length;
  return Math.max(15, inputCount * 12);
}

/** Generate an email-safe table HTML snippet for Question 1 (interactive email embed). */
export function buildEmailEmbedQuestion1Html(def: FormDefinitionV2, publicFormUrl: string): string {
  const q1 = def.blocks.find((b) => isInputBlock(b.type) && b.type !== "hidden");
  if (!q1) return "";
  const safeTitle = escapeHtml(q1.label || def.title);
  const safeAccent = /^#[0-9a-f]{3,6}$/i.test(def.theme.accentColor) ? def.theme.accentColor : "#2563eb";
  const safeBtnText = /^#[0-9a-f]{3,6}$/i.test(def.theme.accentTextColor) ? def.theme.accentTextColor : "#ffffff";
  const baseUrl = publicFormUrl.replace(/#.*$/, "");
  const sep = baseUrl.includes("?") ? "&" : "?";

  let choices: { label: string; value: string }[] = [];
  if (q1.type === "yes_no") {
    choices = [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }];
  } else if (q1.type === "nps") {
    choices = Array.from({ length: 11 }, (_, i) => ({ label: String(i), value: String(i) }));
  } else if (q1.type === "rating" || q1.type === "opinion_scale") {
    const lo = q1.min ?? 1;
    const hi = q1.max ?? 5;
    for (let i = lo; i <= hi; i++) choices.push({ label: String(i), value: String(i) });
  } else if (q1.options?.length) {
    choices = q1.options.slice(0, 8).map((o) => ({ label: o.label, value: o.value ?? o.id }));
  } else {
    choices = [{ label: q1.buttonLabel || "Answer now", value: "" }];
  }

  const cells = choices
    .map((c) => {
      const href = c.value
        ? `${baseUrl}${sep}${encodeURIComponent(`prefill_${q1.id}`)}=${encodeURIComponent(c.value)}`
        : baseUrl;
      return `<a href="${escapeHtml(href)}" style="display:inline-block;margin:4px;padding:10px 16px;background:${safeAccent};color:${safeBtnText};text-decoration:none;border-radius:8px;font-family:sans-serif;font-size:14px;font-weight:600;">${escapeHtml(c.label)}</a>`;
    })
    .join("");

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;border:1px solid #e5e7eb;border-radius:12px;background:#ffffff;"><tr><td style="padding:24px;font-family:sans-serif;"><p style="margin:0 0 16px 0;font-size:18px;font-weight:600;color:#111827;">${safeTitle}</p><div>${cells}</div></td></tr></table>`;
}

const FREE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.com.au", "yahoo.co.uk",
  "hotmail.com", "outlook.com", "live.com", "msn.com", "icloud.com", "me.com",
  "mac.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "yandex.com",
]);

/* ---------- Typeform-Grade Accessibility Checker, Delete-Impact Inspector & Smart Mapping ---------- */

export interface FormA11yIssue {
  id: string;
  severity: "error" | "warning";
  blockId?: string;
  title: string;
  fixHint: string;
}

export function auditFormAccessibility(def: FormDefinitionV2): { score: number; issues: FormA11yIssue[] } {
  const issues: FormA11yIssue[] = [];
  const textRatio = contrastRatio(def.theme.textColor, def.theme.cardColor || def.theme.backgroundColor);
  if (textRatio !== null && textRatio < 4.5) {
    issues.push({
      id: "contrast_text",
      severity: "error",
      title: `Body text contrast is ${textRatio.toFixed(2)}:1 (WCAG AA requires 4.5:1).`,
      fixHint: "Darken your text color or lighten the form card background in Design.",
    });
  }
  const btnRatio = contrastRatio(def.theme.accentTextColor, def.theme.accentColor);
  if (btnRatio !== null && btnRatio < 4.5) {
    issues.push({
      id: "contrast_button",
      severity: "error",
      title: `Primary button contrast is ${btnRatio.toFixed(2)}:1 (WCAG AA requires 4.5:1).`,
      fixHint: "Switch button text color to white or near-black to restore legibility.",
    });
  }

  let lastHeadingLevel = 1;
  for (const b of def.blocks) {
    if (isInputBlock(b.type) && b.type !== "hidden" && !b.label?.trim()) {
      issues.push({
        id: `label_${b.id}`,
        severity: "error",
        blockId: b.id,
        title: `Question (${b.type}) is missing an accessible label.`,
        fixHint: "Add a clear question label so screen readers can announce this input.",
      });
    }
    if ((b.type === "image" || b.mediaUrl) && !b.mediaAlt?.trim()) {
      issues.push({
        id: `alt_${b.id}`,
        severity: "warning",
        blockId: b.id,
        title: `"${b.label || b.id}" has an image without alternative text.`,
        fixHint: "Add a concise alt text description in the Question inspector.",
      });
    }
    if (b.type === "heading") {
      const lvl = b.headingLevel ?? 2;
      if (lvl > lastHeadingLevel + 1) {
        issues.push({
          id: `heading_${b.id}`,
          severity: "warning",
          blockId: b.id,
          title: `Heading "${b.label || b.id}" skips from H${lastHeadingLevel} to H${lvl}.`,
          fixHint: "Use sequential heading levels (H1, H2, H3) for clean keyboard navigation.",
        });
      }
      lastHeadingLevel = lvl;
    }
    if (b.type === "picture_choice" && (b.options ?? []).some((o) => !o.label?.trim())) {
      issues.push({
        id: `pic_label_${b.id}`,
        severity: "warning",
        blockId: b.id,
        title: `Picture choice "${b.label || b.id}" has an option without a text label.`,
        fixHint: "Give every visual choice a short text caption.",
      });
    }
  }

  const penalty = issues.reduce((sum, iss) => sum + (iss.severity === "error" ? 20 : 8), 0);
  return { score: Math.max(0, 100 - penalty), issues };
}

export interface BlockDeleteImpact {
  blockId: string;
  logicCount: number;
  recallCount: number;
  actionCount: number;
  details: string[];
}

export function analyzeBlockDeleteImpact(def: FormDefinitionV2, blockId: string): BlockDeleteImpact {
  const target = def.blocks.find((b) => b.id === blockId);
  const refs = new Set<string>([blockId]);
  if (target?.ref) refs.add(target.ref);

  let logicCount = 0;
  let recallCount = 0;
  let actionCount = 0;
  const details: string[] = [];

  for (const rule of def.logic ?? []) {
    const hitsCond = rule.conditions.some((c) => refs.has(c.source));
    const hitsAct = rule.actions.some(
      (a) =>
        ("blockId" in a && refs.has(a.blockId)) ||
        ("targetBlockId" in a && refs.has(a.targetBlockId)) ||
        ("fromSource" in a && a.fromSource && refs.has(a.fromSource)),
    );
    if (hitsCond || hitsAct) {
      logicCount += 1;
      details.push(`Referenced in logic rule "${rule.id}".`);
    }
  }

  for (const b of def.blocks) {
    if (b.id === blockId) continue;
    const hay = `${b.label ?? ""} ${b.description ?? ""} ${b.formula ?? ""}`;
    for (const r of refs) {
      if (hay.includes(`{{${r}}}`) || hay.includes(`{{${r}|`) || (b.type === "calculated" && b.formula?.includes(r))) {
        recallCount += 1;
        details.push(`Used by "${b.label || b.id}".`);
        break;
      }
    }
  }

  for (const act of def.actions ?? []) {
    const raw = JSON.stringify(act);
    for (const r of refs) {
      if (raw.includes(`"${r}"`) || raw.includes(`{{${r}}}`)) {
        actionCount += 1;
        details.push(`Mapped in post-submit action "${act.type}".`);
        break;
      }
    }
  }

  return { blockId, logicCount, recallCount, actionCount, details };
}

export interface SmartFieldMappingSuggestion {
  blockId: string;
  blockLabel: string;
  suggestedTarget: "contact.name" | "contact.displayName" | "contact.email" | "contact.phone" | "contact.company" | "contact.notes" | "sheet.column";
  columnHeader: string;
  confidence: "high" | "medium";
}

export function suggestSmartFieldMappings(def: FormDefinitionV2): SmartFieldMappingSuggestion[] {
  const out: SmartFieldMappingSuggestion[] = [];
  for (const b of def.blocks) {
    if (!isInputBlock(b.type) || b.type === "hidden") continue;
    const hay = `${b.ref ?? ""} ${b.label ?? ""}`.toLowerCase();
    let suggestedTarget: SmartFieldMappingSuggestion["suggestedTarget"] = "sheet.column";
    let confidence: "high" | "medium" = "medium";

    if (b.type === "email" || /\b(e-?mail)\b/.test(hay)) {
      suggestedTarget = "contact.email";
      confidence = "high";
    } else if (b.type === "phone" || /\b(phone|mobile|whatsapp|tel)\b/.test(hay)) {
      suggestedTarget = "contact.phone";
      confidence = "high";
    } else if (/\b(company|organization|business|brand)\b/.test(hay)) {
      suggestedTarget = "contact.company";
      confidence = "high";
    } else if (/\b(first\s*name|nickname|preferred\s*name|call\s*you)\b/.test(hay)) {
      suggestedTarget = "contact.displayName";
      confidence = "high";
    } else if (/\b(full\s*name|your\s*name|name)\b/.test(hay) && b.type === "text") {
      suggestedTarget = "contact.name";
      confidence = "high";
    } else if (b.type === "textarea" || /\b(notes?|message|details?|brief)\b/.test(hay)) {
      suggestedTarget = "contact.notes";
      confidence = "medium";
    }

    out.push({
      blockId: b.id,
      blockLabel: b.label || b.id,
      suggestedTarget,
      columnHeader: (b.label || b.ref || b.id).replace(/\s+/g, " ").trim().slice(0, 60),
      confidence,
    });
  }
  return out;
}
