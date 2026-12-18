/**
 * Forms Engine v2 importers: Typeform JSON, Tally JSON, Markdown/CSV, and PDF/image OCR drafts.
 * Produces canonical FormDefinitionV2 objects with unique validated IDs and actionable warnings.
 */
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  checkThemeContrast,
  isFormBlockType,
  suggestAccessibleTextColor,
  type ChoiceOption,
  type FormBlockType,
  type FormBlockV2,
  type FormDefinitionV2,
  type LogicAction,
  type LogicCondition,
  type LogicOp,
  type LogicRuleV2,
} from "@/shared/form-engine-v2";

export type ImportSourceFormat =
  | "typeform_json"
  | "tally_json"
  | "tally_url"
  | "typeform_url"
  | "google_forms_url"
  | "web_url"
  | "markdown"
  | "csv"
  | "pdf_image_draft";

export interface ImportFormResult {
  definition: FormDefinitionV2;
  sourceFormat: ImportSourceFormat;
  warnings: string[];
  reviewNotice?: string;
}

export const PDF_IMAGE_REVIEW_NOTICE = "Imported draft, review before publishing";

type UnknownRecord = Record<string, unknown>;

function isRecord(v: unknown): v is UnknownRecord {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function asString(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function normalizeHexColor(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (!match) return null;
  return `#${match[1].toLowerCase()}`;
}

function sanitizeId(raw: unknown, fallback: string, seen: Set<string>): string {
  const base = asString(raw)
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 52) || fallback;
  let candidate = base;
  let n = 2;
  while (seen.has(candidate)) {
    const suffix = `_${n}`;
    candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    n++;
  }
  seen.add(candidate);
  return candidate;
}

function makeBaseDefinition(title: string, description?: string): FormDefinitionV2 {
  return {
    schemaVersion: 2,
    title: title.trim() || "Imported Form",
    ...(description ? { description } : {}),
    blocks: [],
    logic: [],
    outcomes: [],
    variables: {},
    theme: { ...DEFAULT_THEME_V2 },
    settings: { ...DEFAULT_SETTINGS_V2 },
    actions: [],
  };
}

function parseJsonInput(raw: unknown, formatLabel: string): UnknownRecord {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`Invalid ${formatLabel} JSON payload.`);
    }
  }
  if (!isRecord(parsed)) {
    throw new Error(`Expected an object for ${formatLabel} import.`);
  }
  return parsed;
}

/* ---------- Typeform JSON Importer ---------- */

function mapTypeformRatingIcon(shape: unknown): "star" | "heart" | "thumb" | undefined {
  const s = asString(shape).toLowerCase();
  if (s === "heart" || s === "hearts") return "heart";
  if (s === "thumb" || s === "thumbs_up" || s === "up") return "thumb";
  if (s) return "star";
  return undefined;
}

function mapTypeformLogicOp(op: string): LogicOp | null {
  switch (op.toLowerCase()) {
    case "equal":
    case "equals":
    case "is":
      return "equals";
    case "not_equal":
    case "not_equals":
    case "is_not":
      return "not_equals";
    case "contains":
    case "includes":
      return "contains";
    case "not_contains":
      return "not_contains";
    case "greater_than":
    case "gt":
      return "gt";
    case "greater_equal_than":
    case "gte":
      return "gte";
    case "lower_than":
    case "less_than":
    case "lt":
      return "lt";
    case "lower_equal_than":
    case "less_equal_than":
    case "lte":
      return "lte";
    case "is_empty":
    case "empty":
      return "is_empty";
    case "is_not_empty":
    case "not_empty":
      return "is_not_empty";
    case "in":
      return "in";
    default:
      return null;
  }
}

function parseTypeformCondition(
  cond: unknown,
  refToBlockId: Map<string, string>,
  choiceRefToValue: Map<string, string>,
): { match: "all" | "any"; conditions: LogicCondition[] } {
  if (!isRecord(cond)) return { match: "all", conditions: [] };
  const op = asString(cond.op).toLowerCase();
  if (op === "always") return { match: "all", conditions: [] };

  const vars = Array.isArray(cond.vars) ? cond.vars : [];
  if (op === "and" || op === "or") {
    const nested: LogicCondition[] = [];
    for (const v of vars) {
      const sub = parseTypeformCondition(v, refToBlockId, choiceRefToValue);
      nested.push(...sub.conditions);
    }
    return { match: op === "or" ? "any" : "all", conditions: nested };
  }

  const mappedOp = mapTypeformLogicOp(op);
  if (!mappedOp) return { match: "all", conditions: [] };

  const left = isRecord(vars[0]) ? vars[0] : null;
  const right = isRecord(vars[1]) ? vars[1] : null;
  if (!left) return { match: "all", conditions: [] };

  const leftType = asString(left.type).toLowerCase();
  const leftVal = asString(left.value);
  let source = refToBlockId.get(leftVal) ?? leftVal;
  if (leftType === "hidden") source = `hidden:${leftVal}`;
  else if (leftType === "variable") source = `var:${leftVal}`;

  let value: string | number | boolean | undefined;
  if (right) {
    const rightType = asString(right.type).toLowerCase();
    const rawRight = right.value;
    if (rightType === "choice" && typeof rawRight === "string") {
      value = choiceRefToValue.get(rawRight) ?? rawRight;
    } else if (typeof rawRight === "string" || typeof rawRight === "number" || typeof rawRight === "boolean") {
      value = rawRight;
    }
  }

  return {
    match: "all",
    conditions: [{ source, op: mappedOp, ...(value !== undefined ? { value } : {}) }],
  };
}

export function importTypeformJson(raw: unknown): ImportFormResult {
  const root = parseJsonInput(raw, "Typeform");
  const doc = isRecord(root.form) ? root.form : root;
  const warnings: string[] = [];
  const seenBlockIds = new Set<string>();
  const refToBlockId = new Map<string, string>();
  const choiceRefToValue = new Map<string, string>();

  const title = asString(doc.title) || "Imported Typeform";
  const description = asString(doc.description) || undefined;
  const def = makeBaseDefinition(title, description);
  def.settings.layout = "one_at_a_time";

  // Theme colors
  if (isRecord(doc.theme)) {
    const themeObj = doc.theme;
    const colors = isRecord(themeObj.colors) ? themeObj.colors : themeObj;
    const bg = normalizeHexColor(colors.background ?? colors.backgroundColor);
    const text = normalizeHexColor(colors.question ?? colors.text ?? colors.textColor);
    const accent = normalizeHexColor(colors.button ?? colors.accent ?? colors.accentColor);
    const card = normalizeHexColor(colors.card ?? colors.cardColor) ?? bg;
    const accentText = normalizeHexColor(colors.button_text ?? colors.accentTextColor);

    if (bg) def.theme.backgroundColor = bg;
    if (card) def.theme.cardColor = card;
    if (text) def.theme.textColor = text;
    if (accent) {
      def.theme.accentColor = accent;
      def.theme.accentTextColor = accentText ?? suggestAccessibleTextColor(accent);
    }
    const font = asString(themeObj.font ?? themeObj.fontFamily);
    if (font) def.theme.fontFamily = font;

    const contrast = checkThemeContrast(def.theme);
    if (!contrast.ok) {
      warnings.push(...contrast.warnings);
    }
  }

  // Welcome screens
  if (Array.isArray(doc.welcome_screens)) {
    doc.welcome_screens.forEach((screen, idx) => {
      if (!isRecord(screen)) return;
      const props = isRecord(screen.properties) ? screen.properties : {};
      const id = sanitizeId(screen.ref ?? screen.id, `welcome_${idx + 1}`, seenBlockIds);
      if (asString(screen.id)) refToBlockId.set(asString(screen.id), id);
      if (asString(screen.ref)) refToBlockId.set(asString(screen.ref), id);
      def.blocks.push({
        id,
        ref: asString(screen.ref) || id,
        type: "welcome_screen",
        label: asString(screen.title) || title,
        description: asString(props.description) || undefined,
        buttonLabel: asString(props.button_text) || "Start",
      });
    });
  }

  // Recursive field mapper (supports nested question groups)
  const mapField = (field: unknown, idx: number, groupId?: string) => {
    if (!isRecord(field)) return;
    const rawType = asString(field.type).toLowerCase();
    const props = isRecord(field.properties) ? field.properties : {};
    const validations = isRecord(field.validations) ? field.validations : {};
    const id = sanitizeId(field.ref ?? field.id, `tf_q_${idx + 1}`, seenBlockIds);
    if (asString(field.id)) refToBlockId.set(asString(field.id), id);
    if (asString(field.ref)) refToBlockId.set(asString(field.ref), id);

    const label = asString(field.title) || asString(field.label) || `Question ${idx + 1}`;
    const desc = asString(props.description ?? field.description) || undefined;
    const required = Boolean(validations.required ?? field.required);

    let mappedType: FormBlockType;
    const block: FormBlockV2 = {
      id,
      ref: asString(field.ref) || id,
      type: "text",
      label,
      ...(desc ? { description: desc } : {}),
      ...(required ? { required: true } : {}),
      ...(groupId ? { groupId } : {}),
    };

    switch (rawType) {
      case "short_text":
        mappedType = "text";
        break;
      case "long_text":
        mappedType = "textarea";
        break;
      case "email":
        mappedType = "email";
        break;
      case "phone_number":
        mappedType = "phone";
        break;
      case "website":
        mappedType = "url";
        break;
      case "number":
        mappedType = "number";
        if (asNumber(validations.min_value) !== undefined) block.min = asNumber(validations.min_value);
        if (asNumber(validations.max_value) !== undefined) block.max = asNumber(validations.max_value);
        break;
      case "date":
        mappedType = "date";
        break;
      case "multiple_choice":
        mappedType = props.allow_multiple_selection ? "multiselect" : "select";
        break;
      case "dropdown":
        mappedType = "select";
        break;
      case "picture_choice":
        mappedType = "picture_choice";
        break;
      case "yes_no":
        mappedType = "yes_no";
        break;
      case "legal":
        mappedType = "checkbox";
        block.consentText = desc ?? label;
        break;
      case "opinion_scale": {
        mappedType = "opinion_scale";
        const startAtOne = props.start_at_one !== false;
        const steps = asNumber(props.steps) ?? 10;
        block.min = startAtOne ? 1 : 0;
        block.max = block.min + steps - 1;
        if (isRecord(props.labels)) {
          if (asString(props.labels.left)) block.scaleLowLabel = asString(props.labels.left);
          if (asString(props.labels.center)) block.scaleMidLabel = asString(props.labels.center);
          if (asString(props.labels.right)) block.scaleHighLabel = asString(props.labels.right);
        }
        break;
      }
      case "rating":
        mappedType = "rating";
        block.min = 1;
        block.max = asNumber(props.steps) ?? 5;
        block.ratingIcon = mapTypeformRatingIcon(props.shape);
        break;
      case "nps":
        mappedType = "nps";
        block.min = 0;
        block.max = 10;
        if (isRecord(props.labels)) {
          if (asString(props.labels.left)) block.scaleLowLabel = asString(props.labels.left);
          if (asString(props.labels.right)) block.scaleHighLabel = asString(props.labels.right);
        }
        break;
      case "file_upload":
        mappedType = "file";
        break;
      case "statement":
        mappedType = "statement";
        if (asString(props.button_text)) block.buttonLabel = asString(props.button_text);
        break;
      case "payment": {
        mappedType = "payment";
        block.paymentCurrency = asString(props.currency) || "USD";
        block.paymentLabel = desc || label;
        if (isRecord(props.price)) {
          const rawVal = asNumber(props.price.value);
          if (rawVal !== undefined) block.paymentAmountCents = Math.round(rawVal * 100);
        } else if (asNumber(props.amount_cents) !== undefined) {
          block.paymentAmountCents = Math.round(asNumber(props.amount_cents)!);
        }
        break;
      }
      case "ranking":
        mappedType = "ranking";
        break;
      case "matrix": {
        mappedType = "matrix";
        const rowSeen = new Set<string>();
        const colSeen = new Set<string>();
        const rawRows = Array.isArray(props.fields)
          ? props.fields
          : Array.isArray(props.rows)
            ? props.rows
            : [];
        const rawCols = Array.isArray(props.columns)
          ? props.columns
          : isRecord(rawRows[0]) && isRecord(rawRows[0].properties) && Array.isArray(rawRows[0].properties.choices)
            ? rawRows[0].properties.choices
            : [];
        block.matrixRows = rawRows.map((r, rIdx) => {
          const rec = isRecord(r) ? r : { label: String(r) };
          const rLabel = asString(rec.title ?? rec.label) || `Row ${rIdx + 1}`;
          return {
            id: sanitizeId(rec.ref ?? rec.id, `${id}_row_${rIdx + 1}`, rowSeen),
            label: rLabel,
            value: asString(rec.ref ?? rec.value) || rLabel,
          };
        });
        block.matrixCols = rawCols.map((c, cIdx) => {
          const rec = isRecord(c) ? c : { label: String(c) };
          const cLabel = asString(rec.label ?? rec.title) || `Col ${cIdx + 1}`;
          return {
            id: sanitizeId(rec.ref ?? rec.id, `${id}_col_${cIdx + 1}`, colSeen),
            label: cLabel,
            value: asString(rec.ref ?? rec.value) || cLabel,
          };
        });
        break;
      }
      case "group":
      case "contact_info":
        mappedType = "question_group";
        break;
      default:
        mappedType = "text";
        warnings.push(`Unsupported Typeform field type "${rawType || "unknown"}" for "${label}", mapped to text.`);
        break;
    }

    block.type = mappedType;

    // Choices for select, multiselect, picture_choice, ranking
    const rawChoices = Array.isArray(props.choices)
      ? props.choices
      : Array.isArray(field.choices)
        ? field.choices
        : [];
    if (rawChoices.length > 0) {
      const optSeen = new Set<string>();
      block.options = rawChoices.map((ch, cIdx) => {
        const rec = isRecord(ch) ? ch : { label: String(ch) };
        const optLabel = asString(rec.label ?? rec.title) || `Option ${cIdx + 1}`;
        const optId = sanitizeId(rec.ref ?? rec.id, `${id}_opt_${cIdx + 1}`, optSeen);
        const optVal = asString(rec.value ?? rec.label) || optLabel;
        if (asString(rec.ref)) choiceRefToValue.set(asString(rec.ref), optVal);
        if (asString(rec.id)) choiceRefToValue.set(asString(rec.id), optVal);
        const attachment = isRecord(rec.attachment) ? rec.attachment : null;
        const imageUrl = asString(attachment?.href ?? rec.image_url ?? rec.imageUrl) || undefined;
        return {
          id: optId,
          label: optLabel,
          value: optVal,
          ...(imageUrl ? { imageUrl } : {}),
        };
      });
    }

    if (props.allow_other_choice) block.allowOther = true;
    if (props.randomize) block.randomizeOptions = true;

    def.blocks.push(block);

    if ((rawType === "group" || rawType === "contact_info") && Array.isArray(props.fields)) {
      props.fields.forEach((child, cIdx) => mapField(child, cIdx, id));
    }
  };

  const fields = Array.isArray(doc.fields) ? doc.fields : [];
  fields.forEach((f, idx) => mapField(f, idx));

  // Hidden fields
  if (Array.isArray(doc.hidden)) {
    doc.hidden.forEach((h, idx) => {
      const key = asString(h);
      if (!key) return;
      const id = sanitizeId(`hidden_${key}`, `hidden_${idx + 1}`, seenBlockIds);
      refToBlockId.set(key, id);
      def.blocks.push({
        id,
        ref: key,
        type: "hidden",
        label: key,
        hiddenKey: key,
      });
    });
  }

  // Thank you screens
  if (Array.isArray(doc.thankyou_screens)) {
    doc.thankyou_screens.forEach((screen, idx) => {
      if (!isRecord(screen)) return;
      const props = isRecord(screen.properties) ? screen.properties : {};
      const id = sanitizeId(screen.ref ?? screen.id, `end_${idx + 1}`, seenBlockIds);
      if (asString(screen.id)) refToBlockId.set(asString(screen.id), id);
      if (asString(screen.ref)) refToBlockId.set(asString(screen.ref), id);
      def.blocks.push({
        id,
        ref: asString(screen.ref) || id,
        type: "end_screen",
        label: asString(screen.title) || "Thank you",
        description: asString(props.description) || undefined,
        redirectUrl: asString(props.redirect_url) || undefined,
        buttonLabel: asString(props.button_text) || undefined,
      });
    });
  }

  // Variables
  if (isRecord(doc.variables)) {
    for (const [k, v] of Object.entries(doc.variables)) {
      const n = asNumber(v);
      if (n !== undefined) def.variables[k] = n;
    }
  }

  // Logic jumps and calculations
  if (Array.isArray(doc.logic)) {
    let ruleSeq = 1;
    for (const entry of doc.logic) {
      if (!isRecord(entry)) continue;
      const entryRef = asString(entry.ref);
      const entryActions = Array.isArray(entry.actions) ? entry.actions : [];
      for (const act of entryActions) {
        if (!isRecord(act)) continue;
        const actionName = asString(act.action).toLowerCase();
        const details = isRecord(act.details) ? act.details : {};
        const parsedCond = parseTypeformCondition(act.condition, refToBlockId, choiceRefToValue);
        const mappedActions: LogicAction[] = [];

        if (actionName === "jump") {
          const to = isRecord(details.to) ? details.to : {};
          const targetRef = asString(to.value);
          const targetBlockId = refToBlockId.get(targetRef);
          if (targetBlockId) {
            mappedActions.push({ type: "jump_to", targetBlockId });
          } else {
            warnings.push(`Skipped Typeform jump to unknown target "${targetRef}".`);
          }
        } else if (["add", "subtract", "multiply", "divide", "set"].includes(actionName)) {
          const target = isRecord(details.target) ? details.target : {};
          const valObj = isRecord(details.value) ? details.value : {};
          const varName = asString(target.value) || "score";
          const numVal = asNumber(valObj.value) ?? 0;
          mappedActions.push({
            type: "calculate",
            variable: varName,
            op: actionName as "set" | "add" | "subtract" | "multiply" | "divide",
            value: numVal,
          });
        }

        if (mappedActions.length > 0) {
          // Ensure jump rules anchor on the originating field when condition was "always"
          const conditions = [...parsedCond.conditions];
          if (conditions.length === 0 && entryRef && refToBlockId.has(entryRef)) {
            conditions.push({ source: refToBlockId.get(entryRef)!, op: "is_not_empty" });
          }
          const rule: LogicRuleV2 = {
            id: `tf_rule_${ruleSeq++}`,
            match: parsedCond.match,
            conditions,
            actions: mappedActions,
          };
          def.logic.push(rule);
        }
      }
    }
  }

  return {
    definition: def,
    sourceFormat: "typeform_json",
    warnings,
  };
}

/* ---------- Tally JSON Importer ---------- */

interface TallyRawBlock {
  uuid: string;
  type: string;
  groupUuid?: string;
  groupType?: string;
  payload: UnknownRecord;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : "";
    });
}

function stripHtmlTags(s: string): string {
  return decodeHtmlEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/**
 * Extracts visible text from Tally's Notion-like `safeHTMLSchema` nested arrays,
 * e.g. `[["First Name"]]` or `[["Australian ", [["b"]]], ["Migration &amp; Education"]]`.
 */
function extractSafeHtmlSchemaText(schema: unknown): string {
  if (typeof schema === "string") return stripHtmlTags(schema);
  if (!Array.isArray(schema)) return "";
  const parts: string[] = [];
  for (const entry of schema) {
    if (typeof entry === "string") {
      parts.push(entry);
    } else if (Array.isArray(entry) && typeof entry[0] === "string") {
      // Tuple form: [text, optionalFormattingMarks]
      parts.push(entry[0]);
    }
  }
  return stripHtmlTags(parts.join(""));
}

function extractTallyText(payload: UnknownRecord): string {
  const fromSchema = extractSafeHtmlSchemaText(payload.safeHTMLSchema);
  const raw =
    asString(payload.text) ||
    asString(payload.title) ||
    asString(payload.label) ||
    fromSchema ||
    asString(payload.html);
  return raw ? stripHtmlTags(raw) : "";
}

function mapTallyConditionOp(op: string): LogicOp {
  switch (op.toUpperCase()) {
    case "IS":
    case "EQUALS":
    case "EQUAL":
      return "equals";
    case "IS_NOT":
    case "NOT_EQUALS":
      return "not_equals";
    case "CONTAINS":
      return "contains";
    case "DOES_NOT_CONTAIN":
    case "NOT_CONTAINS":
      return "not_contains";
    case "GREATER_THAN":
    case "GT":
      return "gt";
    case "GREATER_THAN_OR_EQUAL":
    case "GTE":
      return "gte";
    case "LESS_THAN":
    case "LT":
      return "lt";
    case "LESS_THAN_OR_EQUAL":
    case "LTE":
      return "lte";
    case "IS_EMPTY":
    case "EMPTY":
      return "is_empty";
    case "IS_NOT_EMPTY":
    case "NOT_EMPTY":
      return "is_not_empty";
    default:
      return "equals";
  }
}

export function importTallyJson(raw: unknown): ImportFormResult {
  const root = parseJsonInput(raw, "Tally");
  const doc = isRecord(root.data) && Array.isArray(root.data.blocks) ? root.data : root;
  const warnings: string[] = [];
  const seenBlockIds = new Set<string>();
  const uuidToBlockId = new Map<string, string>();
  const optionUuidToLabel = new Map<string, string>();

  const title = asString(doc.name ?? doc.title) || "Imported Tally Form";
  const def = makeBaseDefinition(title, asString(doc.description) || undefined);

  const rawBlocks: TallyRawBlock[] = (Array.isArray(doc.blocks) ? doc.blocks : [])
    .filter(isRecord)
    .map((b, idx) => ({
      uuid: asString(b.uuid ?? b.id) || `tally_blk_${idx + 1}`,
      type: asString(b.type).toUpperCase(),
      groupUuid: asString(b.groupUuid) || undefined,
      groupType: asString(b.groupType).toUpperCase() || undefined,
      payload: isRecord(b.payload) ? b.payload : {},
    }));

  // Pre-count checkbox blocks per groupUuid so we distinguish single consent checkbox vs multi-checkboxes
  const checkboxCountByGroup = new Map<string, number>();
  for (const b of rawBlocks) {
    if (b.type === "CHECKBOX" && b.groupUuid) {
      checkboxCountByGroup.set(b.groupUuid, (checkboxCountByGroup.get(b.groupUuid) ?? 0) + 1);
    }
  }

  const pendingLogicBlocks: TallyRawBlock[] = [];
  const groupBlocks = new Map<string, FormBlockV2>();
  let pendingTitle: { text: string; groupUuid?: string } | null = null;

  const consumeTitle = (fallback: string, groupUuid?: string): string => {
    if (pendingTitle) {
      const text = pendingTitle.text;
      // Only keep pendingTitle for same group or immediately following input
      if (!groupUuid || !pendingTitle.groupUuid || pendingTitle.groupUuid === groupUuid) {
        pendingTitle = null;
        return text;
      }
      pendingTitle = null;
      return text;
    }
    return fallback;
  };

  const flushPendingTitle = () => {
    if (!pendingTitle) return;
    const id = sanitizeId("heading", "heading", seenBlockIds);
    def.blocks.push({
      id,
      ref: id,
      type: "heading",
      headingLevel: 2,
      label: pendingTitle.text,
    });
    pendingTitle = null;
  };

  for (let i = 0; i < rawBlocks.length; i++) {
    const b = rawBlocks[i];
    const p = b.payload;

    if (b.type === "FORM_TITLE") {
      const t = extractTallyText(p);
      if (t) def.title = t;
      const logo = asString(p.logo);
      if (/^https?:\/\//i.test(logo)) def.theme.logoUrl = logo;
      const cover = asString(p.cover);
      if (/^https?:\/\//i.test(cover)) def.theme.coverImageUrl = cover;
      continue;
    }

    if (b.type === "TITLE" || b.type === "LABEL") {
      const t = extractTallyText(p);
      if (!t) continue;
      // If a previous title was not consumed by an input, emit it as a heading
      if (pendingTitle) flushPendingTitle();
      pendingTitle = { text: t, groupUuid: b.groupUuid };
      continue;
    }

    if (b.type === "CONDITIONAL_LOGIC") {
      pendingLogicBlocks.push(b);
      continue;
    }

    if (b.type === "HIDDEN_FIELDS") {
      flushPendingTitle();
      const hiddenList = Array.isArray(p.hiddenFields)
        ? p.hiddenFields
        : Array.isArray(p.fields)
          ? p.fields
          : p.name
            ? [{ uuid: b.uuid, name: p.name }]
            : [];
      for (let hIdx = 0; hIdx < hiddenList.length; hIdx++) {
        const item = hiddenList[hIdx];
        const key = isRecord(item) ? asString(item.name ?? item.key ?? item.text) : asString(item);
        if (!key) continue;
        const hId = sanitizeId(`hidden_${key}`, `hidden_${hIdx + 1}`, seenBlockIds);
        if (isRecord(item) && asString(item.uuid)) uuidToBlockId.set(asString(item.uuid), hId);
        def.blocks.push({
          id: hId,
          ref: key,
          type: "hidden",
          label: key,
          hiddenKey: key,
        });
      }
      continue;
    }

    if (b.type === "CALCULATED_FIELDS") {
      flushPendingTitle();
      const calcList = Array.isArray(p.calculatedFields)
        ? p.calculatedFields
        : Array.isArray(p.fields)
          ? p.fields
          : [p];
      for (let cIdx = 0; cIdx < calcList.length; cIdx++) {
        const item = isRecord(calcList[cIdx]) ? calcList[cIdx] : {};
        const varName = asString(item.name ?? item.variableName) || `calc_${cIdx + 1}`;
        const initVal = asNumber(item.value) ?? 0;
        def.variables[varName] = initVal;
        const cId = sanitizeId(item.uuid ?? `calc_${varName}`, `calc_${cIdx + 1}`, seenBlockIds);
        if (asString(item.uuid)) uuidToBlockId.set(asString(item.uuid), cId);
        uuidToBlockId.set(b.uuid, cId);
        def.blocks.push({
          id: cId,
          ref: varName,
          type: "calculated",
          label: asString(item.label ?? item.name) || varName,
          variableName: varName,
          formula: asString(item.formula) || String(initVal),
        });
      }
      continue;
    }

    // Grouped option blocks: MULTIPLE_CHOICE_OPTION, DROPDOWN_OPTION, multi-CHECKBOX
    const isGroupedCheckbox =
      b.type === "CHECKBOX" &&
      Boolean(b.groupUuid) &&
      ((checkboxCountByGroup.get(b.groupUuid!) ?? 0) > 1 || b.groupType === "CHECKBOXES");

    if (
      b.type === "MULTIPLE_CHOICE_OPTION" ||
      b.type === "DROPDOWN_OPTION" ||
      b.type === "RANKING_OPTION" ||
      isGroupedCheckbox
    ) {
      const grpKey = b.groupUuid || `${b.type}_${i}`;
      let parent = groupBlocks.get(grpKey);
      if (!parent) {
        const blockType: FormBlockType =
          b.type === "RANKING_OPTION"
            ? "ranking"
            : isGroupedCheckbox || p.allowMultiple || b.groupType === "CHECKBOXES"
              ? "multiselect"
              : "select";
        const blockId = sanitizeId(grpKey, `tally_grp_${def.blocks.length + 1}`, seenBlockIds);
        const label = consumeTitle(asString(p.questionTitle) || "Choose an option", b.groupUuid);
        parent = {
          id: blockId,
          ref: blockId,
          type: blockType,
          label,
          required: Boolean(p.isRequired ?? p.required),
          ...(p.hasOtherOption ? { allowOther: true } : {}),
          ...(p.randomize ? { randomizeOptions: true } : {}),
          options: [],
        };
        groupBlocks.set(grpKey, parent);
        uuidToBlockId.set(grpKey, blockId);
        def.blocks.push(parent);
      } else {
        if (p.isRequired || p.required) parent.required = true;
        if (p.hasOtherOption) parent.allowOther = true;
        if (p.randomize) parent.randomizeOptions = true;
      }

      if (p.isOtherOption === true) {
        parent.allowOther = true;
        uuidToBlockId.set(b.uuid, parent.id);
        continue;
      }

      const optLabel = extractTallyText(p) || `Option ${(parent.options?.length ?? 0) + 1}`;
      const existingOptIds = new Set((parent.options ?? []).map((o) => o.id));
      const optId = sanitizeId(b.uuid, `${parent.id}_opt_${(parent.options?.length ?? 0) + 1}`, existingOptIds);
      const opt: ChoiceOption = {
        id: optId,
        label: optLabel,
        value: optLabel,
        ...(asNumber(p.score) !== undefined ? { score: asNumber(p.score) } : {}),
        ...(asNumber(p.priceCents) !== undefined ? { priceCents: asNumber(p.priceCents) } : {}),
      };
      parent.options = [...(parent.options ?? []), opt];
      optionUuidToLabel.set(b.uuid, optLabel);
      uuidToBlockId.set(b.uuid, parent.id);
      continue;
    }

    // Standalone blocks
    const blockId = sanitizeId(b.uuid, `tally_q_${def.blocks.length + 1}`, seenBlockIds);
    uuidToBlockId.set(b.uuid, blockId);
    if (b.groupUuid && !uuidToBlockId.has(b.groupUuid)) {
      uuidToBlockId.set(b.groupUuid, blockId);
    }

    const explicitLabel = extractTallyText(p);
    const required = Boolean(p.isRequired ?? p.required);
    const placeholder = asString(p.placeholder) || undefined;

    const pushInput = (type: FormBlockType, extra: Partial<FormBlockV2> = {}) => {
      const label = consumeTitle(explicitLabel || `Question ${def.blocks.length + 1}`, b.groupUuid);
      def.blocks.push({
        id: blockId,
        ref: blockId,
        type,
        label,
        ...(required ? { required: true } : {}),
        ...(placeholder ? { placeholder } : {}),
        ...extra,
      });
    };

    switch (b.type) {
      case "INPUT_TEXT":
        pushInput("text");
        break;
      case "TEXTAREA":
      case "LONG_ANSWER":
        pushInput("textarea");
        break;
      case "INPUT_EMAIL":
        pushInput("email");
        break;
      case "INPUT_PHONE_NUMBER":
        pushInput("phone");
        break;
      case "INPUT_LINK":
      case "INPUT_URL":
        pushInput("url");
        break;
      case "INPUT_NUMBER":
        pushInput("number", {
          ...(asNumber(p.min) !== undefined ? { min: asNumber(p.min) } : {}),
          ...(asNumber(p.max) !== undefined ? { max: asNumber(p.max) } : {}),
        });
        break;
      case "INPUT_DATE":
        pushInput("date");
        break;
      case "INPUT_TIME":
        pushInput("time");
        break;
      case "CHECKBOX": {
        const label = explicitLabel || consumeTitle("I agree", b.groupUuid);
        def.blocks.push({
          id: blockId,
          ref: blockId,
          type: "checkbox",
          label,
          consentText: label,
          ...(required ? { required: true } : {}),
        });
        break;
      }
      case "LINEAR_SCALE":
        pushInput("opinion_scale", {
          min: asNumber(p.start ?? p.min) ?? 1,
          max: asNumber(p.end ?? p.max) ?? 5,
          step: asNumber(p.step) ?? 1,
          ...(asString(p.leftLabel ?? p.minLabel) ? { scaleLowLabel: asString(p.leftLabel ?? p.minLabel) } : {}),
          ...(asString(p.rightLabel ?? p.maxLabel) ? { scaleHighLabel: asString(p.rightLabel ?? p.maxLabel) } : {}),
        });
        break;
      case "RATING":
        pushInput("rating", {
          min: 1,
          max: asNumber(p.maxRating ?? p.steps ?? p.max) ?? 5,
          ratingIcon: mapTypeformRatingIcon(p.shape) ?? "star",
        });
        break;
      case "FILE_UPLOAD":
        pushInput("file", {
          ...(asNumber(p.maxFiles) !== undefined ? { maxFiles: asNumber(p.maxFiles) } : {}),
          ...(asNumber(p.maxFileSizeMb ?? p.maxFileMb) !== undefined
            ? { maxFileMb: asNumber(p.maxFileSizeMb ?? p.maxFileMb) }
            : {}),
        });
        break;
      case "SIGNATURE":
        pushInput("signature");
        break;
      case "PAYMENT": {
        const cents =
          asNumber(p.amountCents) !== undefined
            ? Math.round(asNumber(p.amountCents)!)
            : asNumber(p.amount ?? p.price) !== undefined
              ? Math.round(asNumber(p.amount ?? p.price)! * 100)
              : 0;
        pushInput("payment", {
          paymentCurrency: asString(p.currency) || "USD",
          paymentAmountCents: cents,
          paymentLabel: explicitLabel || asString(p.description) || "Payment",
        });
        break;
      }
      case "HEADING_1":
      case "HEADING_2":
      case "HEADING_3": {
        flushPendingTitle();
        const level = b.type === "HEADING_1" ? 1 : b.type === "HEADING_3" ? 3 : 2;
        def.blocks.push({
          id: blockId,
          ref: blockId,
          type: "heading",
          headingLevel: level,
          label: explicitLabel || "Section",
        });
        break;
      }
      case "TEXT":
      case "PARAGRAPH":
        if (!explicitLabel) break;
        flushPendingTitle();
        def.blocks.push({
          id: blockId,
          ref: blockId,
          type: "paragraph",
          label: explicitLabel,
        });
        break;
      case "DIVIDER":
        flushPendingTitle();
        def.blocks.push({ id: blockId, ref: blockId, type: "divider", label: "" });
        break;
      case "IMAGE":
        flushPendingTitle();
        def.blocks.push({
          id: blockId,
          ref: blockId,
          type: "image",
          label: explicitLabel || "Image",
          mediaUrl: asString(p.url ?? p.src) || undefined,
        });
        break;
      case "PAGE_BREAK":
        flushPendingTitle();
        if (b.groupUuid) uuidToBlockId.set(b.groupUuid, blockId);
        if (p.isQualifiedForThankYouPage === true) {
          def.blocks.push({
            id: blockId,
            ref: blockId,
            type: "end_screen",
            label: explicitLabel || "Thank you",
          });
        } else {
          def.blocks.push({ id: blockId, ref: blockId, type: "page", label: explicitLabel || "Next Page" });
        }
        break;
      case "THANK_YOU_PAGE":
        flushPendingTitle();
        def.blocks.push({
          id: blockId,
          ref: blockId,
          type: "end_screen",
          label: explicitLabel || "Thank you",
          description: asString(p.description) || undefined,
        });
        break;
      default:
        warnings.push(`Unsupported Tally block type "${b.type || "unknown"}", skipped.`);
        break;
    }
  }

  flushPendingTitle();

  // Second pass: resolve Tally CONDITIONAL_LOGIC blocks
  let ruleIdx = 1;
  for (const lb of pendingLogicBlocks) {
    const p = lb.payload;
    const match: "all" | "any" = asString(p.logicalOperator).toUpperCase() === "OR" ? "any" : "all";
    const rawConds = Array.isArray(p.conditionals)
      ? p.conditionals
      : Array.isArray(p.conditions)
        ? p.conditions
        : [];
    const conditions: LogicCondition[] = [];

    for (const rc of rawConds) {
      if (!isRecord(rc)) continue;
      const cPayload = isRecord(rc.payload) ? rc.payload : rc;
      const fieldObj = isRecord(cPayload.field) ? cPayload.field : null;
      const srcUuid = asString(
        fieldObj?.blockGroupUuid ??
          fieldObj?.uuid ??
          cPayload.fieldUuid ??
          cPayload.blockUuid ??
          cPayload.groupUuid ??
          cPayload.source ??
          rc.fieldUuid ??
          rc.blockUuid ??
          rc.groupUuid ??
          rc.source,
      );
      const source = uuidToBlockId.get(srcUuid) ?? srcUuid;
      if (!source) continue;
      const op = mapTallyConditionOp(
        asString(cPayload.comparison ?? cPayload.operator ?? cPayload.op ?? rc.comparison ?? rc.operator ?? rc.op),
      );
      let val: unknown = cPayload.value !== undefined ? cPayload.value : rc.value;
      if (Array.isArray(val) && val.length > 0) {
        val = val[0];
      }
      if (typeof val === "string" && optionUuidToLabel.has(val)) {
        val = optionUuidToLabel.get(val);
      }
      conditions.push({
        source,
        op,
        ...(typeof val === "string" || typeof val === "number" || typeof val === "boolean" ? { value: val } : {}),
      });
    }

    const rawActs = Array.isArray(p.actions) ? p.actions : [];
    const actions: LogicAction[] = [];
    for (const ra of rawActs) {
      if (!isRecord(ra)) continue;
      const actType = asString(ra.type).toUpperCase();
      const aPayload = isRecord(ra.payload) ? ra.payload : ra;
      const rawTargetList = Array.isArray(aPayload.showBlocks)
        ? aPayload.showBlocks
        : Array.isArray(aPayload.hideBlocks)
          ? aPayload.hideBlocks
          : Array.isArray(aPayload.requireAnswer)
            ? aPayload.requireAnswer
            : Array.isArray(aPayload.blockUuids)
              ? aPayload.blockUuids
              : Array.isArray(ra.blockUuids)
                ? ra.blockUuids
                : [];
      const singleTarget = asString(
        aPayload.jumpToPage ??
          aPayload.targetBlockUuid ??
          aPayload.blockUuid ??
          aPayload.target ??
          ra.targetBlockUuid ??
          ra.blockUuid ??
          ra.target,
      );
      const targetUuids: string[] =
        rawTargetList.length > 0
          ? rawTargetList.map(asString).filter(Boolean)
          : singleTarget
            ? [singleTarget]
            : [];

      if (actType === "HIDE_SUBMIT_BUTTON" || actType === "HIDE_SUBMIT") {
        if (!conditions.length || conditions.length !== rawConds.length) {
          warnings.push("Check the imported Submit rule. One or more conditions could not be read.");
        } else {
          actions.push({ type: "hide_submit" });
        }
      } else if (actType === "SHOW_BLOCKS" || actType === "SHOW_BLOCK") {
        for (const u of targetUuids) {
          const tid = uuidToBlockId.get(u);
          if (tid) actions.push({ type: "show_block", blockId: tid });
        }
      } else if (actType === "HIDE_BLOCKS" || actType === "HIDE_BLOCK") {
        for (const u of targetUuids) {
          const tid = uuidToBlockId.get(u);
          if (tid) actions.push({ type: "hide_block", blockId: tid });
        }
      } else if (actType === "REQUIRE_ANSWER" || actType === "REQUIRE_BLOCK") {
        for (const u of targetUuids) {
          const tid = uuidToBlockId.get(u);
          if (tid) actions.push({ type: "require_block", blockId: tid });
        }
      } else if (actType === "JUMP_TO_PAGE" || actType === "JUMP_TO") {
        const tid = targetUuids[0] ? uuidToBlockId.get(targetUuids[0]) : undefined;
        if (tid) actions.push({ type: "jump_to", targetBlockId: tid });
      } else if (actType === "REDIRECT_ON_COMPLETION" || actType === "REDIRECT") {
        const url = asString(aPayload.redirectUrl ?? aPayload.url ?? aPayload.value ?? ra.url ?? ra.value);
        if (url) actions.push({ type: "redirect", url });
      } else if (actType === "CALCULATE") {
        const variable = asString(aPayload.variable ?? aPayload.fieldName ?? ra.variable ?? ra.fieldName) || "score";
        const opRaw = asString(aPayload.op ?? aPayload.operator ?? ra.op ?? ra.operator).toLowerCase();
        const op = (["set", "add", "subtract", "multiply", "divide"].includes(opRaw) ? opRaw : "add") as
          | "set"
          | "add"
          | "subtract"
          | "multiply"
          | "divide";
        actions.push({ type: "calculate", variable, op, value: asNumber(aPayload.value ?? ra.value) ?? 0 });
      }
    }

    if (actions.length > 0) {
      def.logic.push({
        id: `tally_rule_${ruleIdx++}`,
        match,
        conditions,
        actions,
      });
    }
  }

  return {
    definition: def,
    sourceFormat: "tally_json",
    warnings,
  };
}

/* ---------- Markdown & CSV Importer ---------- */

const TYPE_ALIASES: Record<string, FormBlockType> = {
  text: "text",
  short_text: "text",
  short: "text",
  string: "text",
  textarea: "textarea",
  long_text: "textarea",
  long: "textarea",
  paragraph_input: "textarea",
  email: "email",
  mail: "email",
  phone: "phone",
  tel: "phone",
  phone_number: "phone",
  url: "url",
  website: "url",
  link: "url",
  number: "number",
  numeric: "number",
  int: "number",
  currency: "currency",
  money: "currency",
  price: "currency",
  date: "date",
  time: "time",
  datetime: "datetime",
  address: "address",
  country: "country",
  select: "select",
  dropdown: "select",
  radio: "select",
  single_choice: "select",
  multiple_choice: "select",
  multiselect: "multiselect",
  multi_select: "multiselect",
  checkboxes: "multiselect",
  yes_no: "yes_no",
  boolean: "yes_no",
  checkbox: "checkbox",
  consent: "checkbox",
  legal: "checkbox",
  picture_choice: "picture_choice",
  ranking: "ranking",
  matrix: "matrix",
  rating: "rating",
  stars: "rating",
  nps: "nps",
  opinion_scale: "opinion_scale",
  scale: "opinion_scale",
  linear_scale: "opinion_scale",
  file: "file",
  file_upload: "file",
  upload: "file",
  signature: "signature",
  hidden: "hidden",
  calculated: "calculated",
  scheduler: "scheduler",
  payment: "payment",
  statement: "statement",
  heading: "heading",
  paragraph: "paragraph",
  divider: "divider",
};

function resolveTypeHint(hint: string): FormBlockType | null {
  const norm = hint.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (TYPE_ALIASES[norm]) return TYPE_ALIASES[norm];
  if (isFormBlockType(norm)) return norm;
  return null;
}

function inferBlockTypeFromLabel(label: string, hasOptions: boolean): FormBlockType {
  if (hasOptions) return "select";
  const l = label.toLowerCase();
  if (/\b(e-?mail)\b/.test(l)) return "email";
  if (/\b(phone|mobile|telephone|whatsapp)\b/.test(l)) return "phone";
  if (/\b(website|url|homepage|linkedin|portfolio)\b/.test(l)) return "url";
  if (/\b(signature|sign here|authorized sign)\b/.test(l)) return "signature";
  if (/\b(upload|attach|attachment|resume|cv|file)\b/.test(l)) return "file";
  if (/\b(date of birth|dob|birthday|start date|end date|date)\b/.test(l)) return "date";
  if (/\b(preferred time|appointment time|time)\b/.test(l) && !/\b(how many times|timezone)\b/.test(l)) return "time";
  if (/\b(street address|mailing address|billing address|address)\b/.test(l)) return "address";
  if (/\b(country)\b/.test(l)) return "country";
  if (/\b(nps|0-10|how likely are you to recommend)\b/.test(l)) return "nps";
  if (/\b(rating|rate us|stars|1-5)\b/.test(l)) return "rating";
  if (/\b(budget|price|salary|amount|fee|cost)\b/.test(l)) return "currency";
  if (/\b(age|quantity|count|how many|number of|headcount|years of)\b/.test(l)) return "number";
  if (/\b(agree|consent|terms|privacy policy|acknowledge)\b/.test(l)) return "checkbox";
  if (/\b(yes\/no|yes or no)\b/.test(l)) return "yes_no";
  if (/\b(message|comment|comments|notes|feedback|describe|details|bio|summary|tell us)\b/.test(l)) return "textarea";
  return "text";
}

function parseCsvLine(line: string): string[] {
  const cols: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

const CSV_KNOWN_HEADERS = new Set([
  "label",
  "question",
  "title",
  "name",
  "field",
  "type",
  "field_type",
  "kind",
  "required",
  "req",
  "mandatory",
  "options",
  "choices",
  "values",
  "description",
  "help",
  "placeholder",
]);

function looksLikeCsv(lines: string[]): boolean {
  if (lines.length < 2) return false;
  const headerCols = parseCsvLine(lines[0]).map((c) => c.toLowerCase().replace(/[\s-]+/g, "_"));
  if (headerCols.length < 2) return false;
  let known = 0;
  for (const h of headerCols) {
    if (CSV_KNOWN_HEADERS.has(h)) known++;
  }
  return known >= 2;
}

function makeOptions(blockId: string, rawOpts: string[]): ChoiceOption[] {
  const seen = new Set<string>();
  return rawOpts
    .map((o) => o.trim())
    .filter(Boolean)
    .map((label, idx) => ({
      id: sanitizeId(`${blockId}_opt_${idx + 1}`, `${blockId}_opt_${idx + 1}`, seen),
      label,
      value: label,
    }));
}

function parseTruthyFlag(val: string): boolean {
  const v = val.trim().toLowerCase();
  return v === "true" || v === "yes" || v === "y" || v === "1" || v === "*" || v === "required";
}

export function importMarkdownOrCsv(text: string): ImportFormResult {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const nonEmptyLines = rawLines.map((l) => l.trim()).filter(Boolean);
  const warnings: string[] = [];
  const seenBlockIds = new Set<string>();

  if (nonEmptyLines.length === 0) {
    warnings.push("Input text was empty. No blocks were created.");
    return {
      definition: makeBaseDefinition("Imported Form"),
      sourceFormat: "markdown",
      warnings,
    };
  }

  // CSV detection & parsing
  if (looksLikeCsv(nonEmptyLines)) {
    const def = makeBaseDefinition("Imported CSV Form");
    const headers = parseCsvLine(nonEmptyLines[0]).map((h) => h.toLowerCase().replace(/[\s-]+/g, "_"));
    const findCol = (names: string[]) => headers.findIndex((h) => names.includes(h));

    const labelCol = findCol(["label", "question", "title", "name", "field"]);
    const typeCol = findCol(["type", "field_type", "kind"]);
    const reqCol = findCol(["required", "req", "mandatory"]);
    const optsCol = findCol(["options", "choices", "values"]);
    const descCol = findCol(["description", "help"]);
    const phCol = findCol(["placeholder"]);

    for (let r = 1; r < nonEmptyLines.length; r++) {
      const cols = parseCsvLine(nonEmptyLines[r]);
      let label = (labelCol >= 0 ? cols[labelCol] : cols[0])?.trim() ?? "";
      if (!label) continue;

      let required = reqCol >= 0 ? parseTruthyFlag(cols[reqCol] ?? "") : false;
      if (label.endsWith("*")) {
        required = true;
        label = label.slice(0, -1).trim();
      }

      const rawOptsStr = optsCol >= 0 ? (cols[optsCol] ?? "") : "";
      const rawOpts = rawOptsStr
        ? rawOptsStr.split(/[|;]/).map((s) => s.trim()).filter(Boolean)
        : [];

      const rawTypeHint = typeCol >= 0 ? (cols[typeCol] ?? "") : "";
      const resolvedType = rawTypeHint ? resolveTypeHint(rawTypeHint) : null;
      if (rawTypeHint && !resolvedType) {
        warnings.push(`Row ${r + 1}: unknown field type "${rawTypeHint}", inferred automatically.`);
      }
      const type = resolvedType ?? inferBlockTypeFromLabel(label, rawOpts.length > 0);

      const id = sanitizeId(label.toLowerCase().replace(/[^a-z0-9]+/g, "_"), `q_${r}`, seenBlockIds);
      const block: FormBlockV2 = {
        id,
        ref: id,
        type,
        label,
        ...(required ? { required: true } : {}),
        ...(rawOpts.length > 0 ? { options: makeOptions(id, rawOpts) } : {}),
        ...(descCol >= 0 && cols[descCol] ? { description: cols[descCol] } : {}),
        ...(phCol >= 0 && cols[phCol] ? { placeholder: cols[phCol] } : {}),
      };
      def.blocks.push(block);
    }

    return {
      definition: def,
      sourceFormat: "csv",
      warnings,
    };
  }

  // Markdown / plain question list parsing
  const def = makeBaseDefinition("Imported Form");
  let titleSet = false;
  let lastBlock: FormBlockV2 | null = null;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Divider
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      const id = sanitizeId(`divider_${i + 1}`, `divider_${i + 1}`, seenBlockIds);
      def.blocks.push({ id, ref: id, type: "divider", label: "" });
      lastBlock = null;
      continue;
    }

    // Markdown headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3;
      const textVal = headingMatch[2].trim();
      if (level === 1 && !titleSet && def.blocks.length === 0) {
        def.title = textVal;
        titleSet = true;
      } else {
        const id = sanitizeId(`heading_${i + 1}`, `heading_${i + 1}`, seenBlockIds);
        def.blocks.push({ id, ref: id, type: "heading", headingLevel: level, label: textVal });
      }
      lastBlock = null;
      continue;
    }

    // Indented option sub-item under the previous question
    const indentMatch = /^(?: {2}|\t)+(?:[-*+]|\d+[.)])\s+(\[[ xX]\]\s*)?(.+)$/.exec(rawLine);
    if (indentMatch && lastBlock) {
      const isCheckboxOpt = Boolean(indentMatch[1]);
      const optLabel = indentMatch[2].trim();
      if (optLabel) {
        if (!lastBlock.options) {
          lastBlock.options = [];
          if (lastBlock.type === "text") {
            lastBlock.type = isCheckboxOpt ? "multiselect" : "select";
          }
        }
        const existing = new Set(lastBlock.options.map((o) => o.id));
        const optId = sanitizeId(`${lastBlock.id}_opt_${lastBlock.options.length + 1}`, `opt_${lastBlock.options.length + 1}`, existing);
        lastBlock.options.push({ id: optId, label: optLabel, value: optLabel });
      }
      continue;
    }

    // Strip leading bullet or numbering
    let line = trimmed.replace(/^(?:[-*+]|\d+[.)])\s+/, "").trim();
    if (!line) continue;

    // Extract pipe-separated options (e.g. "Plan*: Free | Pro | Team" or "Pick one? A | B | C")
    let rawOpts: string[] = [];
    if (line.includes("|")) {
      const colonIdx = line.indexOf(":");
      const qIdx = line.indexOf("?");
      const splitIdx = colonIdx > 0 && line.slice(colonIdx + 1).includes("|")
        ? colonIdx
        : qIdx > 0 && line.slice(qIdx + 1).includes("|")
          ? qIdx
          : -1;
      if (splitIdx > 0) {
        const optsPart = line.slice(splitIdx + 1);
        rawOpts = optsPart.split("|").map((s) => s.trim()).filter(Boolean);
        line = line.slice(0, splitIdx + (line[splitIdx] === "?" ? 1 : 0)).trim();
      }
    }

    // Extract explicit type hint like "[email]" or "(number)" or "{date}"
    let explicitType: FormBlockType | null = null;
    const hintMatch = /\s*(?:\[([A-Za-z0-9_\s-]+)\]|\(([A-Za-z0-9_\s-]+)\)|\{([A-Za-z0-9_\s-]+)\})\s*(\*)?\s*$/.exec(line);
    let trailingStarAfterHint = false;
    if (hintMatch) {
      const candidateHint = hintMatch[1] ?? hintMatch[2] ?? hintMatch[3] ?? "";
      const resolved = resolveTypeHint(candidateHint);
      if (resolved) {
        explicitType = resolved;
        trailingStarAfterHint = Boolean(hintMatch[4]);
        line = line.slice(0, hintMatch.index).trim();
      }
    }

    // Check required marker "*"
    let required = trailingStarAfterHint;
    if (line.endsWith("*")) {
      required = true;
      line = line.slice(0, -1).trim();
    } else if (line.endsWith("*:")) {
      required = true;
      line = line.slice(0, -2).trim();
    } else if (line.endsWith(":")) {
      line = line.slice(0, -1).trim();
    }

    // Check again for type hint right before stripped colon/star
    if (!explicitType) {
      const innerHint = /\s*(?:\[([A-Za-z0-9_\s-]+)\]|\(([A-Za-z0-9_\s-]+)\))\s*$/.exec(line);
      if (innerHint) {
        const resolved = resolveTypeHint(innerHint[1] ?? innerHint[2] ?? "");
        if (resolved) {
          explicitType = resolved;
          line = line.slice(0, innerHint.index).trim();
          if (line.endsWith("*")) {
            required = true;
            line = line.slice(0, -1).trim();
          }
        }
      }
    }

    if (!line) continue;

    const type = explicitType ?? inferBlockTypeFromLabel(line, rawOpts.length > 0);
    const id = sanitizeId(line.toLowerCase().replace(/[^a-z0-9]+/g, "_"), `q_${def.blocks.length + 1}`, seenBlockIds);
    const block: FormBlockV2 = {
      id,
      ref: id,
      type,
      label: line,
      ...(required ? { required: true } : {}),
      ...(rawOpts.length > 0 ? { options: makeOptions(id, rawOpts) } : {}),
      ...(type === "rating" ? { min: 1, max: 5 } : {}),
      ...(type === "nps" ? { min: 0, max: 10 } : {}),
    };
    def.blocks.push(block);
    lastBlock = block;
  }

  return {
    definition: def,
    sourceFormat: "markdown",
    warnings,
  };
}

/* ---------- PDF / Image OCR Draft Importer ---------- */

export function importPdfOrImageDraft(input: { title?: string; extractedText: string }): ImportFormResult {
  const warnings: string[] = [
    "Imported from extracted document text. Verify every field label, type, required flag, and option before publishing.",
  ];
  const seenBlockIds = new Set<string>();
  const rawLines = (input.extractedText ?? "").replace(/\r\n/g, "\n").split("\n");
  const def = makeBaseDefinition(input.title?.trim() || "Imported Document Draft");
  let inferredTitle = Boolean(input.title?.trim());

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i].trim();
    if (!line) continue;

    // Skip OCR page numbers and boilerplate dividers
    if (/^page\s+\d+(\s+of\s+\d+)?$/i.test(line)) continue;
    if (/^[-_=*.]{4,}$/.test(line)) continue;

    // Strip blank fill lines (e.g. "Full Name: __________" -> "Full Name")
    const hadFillBlank = /_{3,}|\.{4,}/.test(line);
    line = line.replace(/\s*_{3,}\s*/g, " ").replace(/\s*\.{4,}\s*/g, " ").trim();
    if (!line) continue;

    // Detect inline checkbox group like "[ ] Option A  [ ] Option B" or "☐ A ☐ B"
    const cbParts = line.split(/(?:\[\s*\]|\(\s*\)|☐|□)\s*/).map((s) => s.trim()).filter(Boolean);
    const hasCheckboxGlyphs = /(?:\[\s*\]|\(\s*\)|☐|□)/.test(line);
    if (hasCheckboxGlyphs && cbParts.length >= 2) {
      const startsWithGlyph = /^(?:\[\s*\]|\(\s*\)|☐|□)/.test(line);
      const label = startsWithGlyph ? "Select all that apply" : cbParts[0].replace(/[:*]+$/, "").trim();
      const opts = startsWithGlyph ? cbParts : cbParts.slice(1);
      const id = sanitizeId(label.toLowerCase().replace(/[^a-z0-9]+/g, "_"), `ocr_multi_${i + 1}`, seenBlockIds);
      def.blocks.push({
        id,
        ref: id,
        type: "multiselect",
        label,
        options: makeOptions(id, opts),
      });
      continue;
    }

    // First short title-like line when no explicit title was provided
    if (!inferredTitle && !hadFillBlank && !line.endsWith(":") && !line.endsWith("?") && line.length <= 80 && def.blocks.length === 0) {
      def.title = line.replace(/^\d+[.)]\s*/, "").trim() || def.title;
      inferredTitle = true;
      continue;
    }

    // Section heading heuristic: ALL CAPS short line without fill blanks or question mark
    if (!hadFillBlank && !line.endsWith(":") && !line.endsWith("?") && line === line.toUpperCase() && /[A-Z]{3,}/.test(line) && line.length <= 60) {
      const id = sanitizeId(`sec_${i + 1}`, `sec_${i + 1}`, seenBlockIds);
      def.blocks.push({
        id,
        ref: id,
        type: "heading",
        headingLevel: 2,
        label: line,
      });
      continue;
    }

    // Clean bullet/number prefix and required marker
    line = line.replace(/^(?:[-*+•]|\d+[.)])\s+/, "").trim();
    let required = false;
    if (line.includes("*")) {
      required = true;
      line = line.replace(/\*/g, "").trim();
    }
    line = line.replace(/:+$/, "").trim();
    if (!line) continue;

    // Inline pipe choices if OCR captured options
    let rawOpts: string[] = [];
    if (line.includes("|")) {
      const parts = line.split("|").map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        rawOpts = parts.slice(1);
        line = parts[0];
      }
    }

    const type = inferBlockTypeFromLabel(line, rawOpts.length > 0);
    const id = sanitizeId(line.toLowerCase().replace(/[^a-z0-9]+/g, "_"), `ocr_q_${def.blocks.length + 1}`, seenBlockIds);
    def.blocks.push({
      id,
      ref: id,
      type,
      label: line,
      ...(required ? { required: true } : {}),
      ...(rawOpts.length > 0 ? { options: makeOptions(id, rawOpts) } : {}),
    });
  }

  if (def.blocks.length === 0) {
    warnings.push("No fields could be detected from the extracted text.");
  }

  return {
    definition: def,
    sourceFormat: "pdf_image_draft",
    warnings,
    reviewNotice: PDF_IMAGE_REVIEW_NOTICE,
  };
}

/* ---------- Auto-Detect Entrypoint ---------- */

export function detectAndImportForm(input: {
  format?: string;
  payload: unknown;
  title?: string;
}): ImportFormResult {
  const fmt = (input.format ?? "auto").trim().toLowerCase();
  let result: ImportFormResult;

  if (fmt === "typeform" || fmt === "typeform_json") {
    result = importTypeformJson(input.payload);
  } else if (fmt === "tally" || fmt === "tally_json") {
    result = importTallyJson(input.payload);
  } else if (fmt === "markdown" || fmt === "csv" || fmt === "text") {
    const text = typeof input.payload === "string" ? input.payload : JSON.stringify(input.payload ?? "");
    result = importMarkdownOrCsv(text);
  } else if (fmt === "pdf" || fmt === "image" || fmt === "pdf_image_draft" || fmt === "ocr") {
    const extractedText =
      typeof input.payload === "string"
        ? input.payload
        : isRecord(input.payload)
          ? asString(input.payload.extractedText ?? input.payload.text)
          : "";
    result = importPdfOrImageDraft({ title: input.title, extractedText });
  } else {
    // Auto-detect
    let parsed: unknown = input.payload;
    if (typeof parsed === "string") {
      const trimmed = parsed.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          // Keep as plain text for Markdown/CSV
        }
      }
    }

    if (isRecord(parsed)) {
      const inner = isRecord(parsed.data) ? parsed.data : parsed;
      const formObj = isRecord(parsed.form) ? parsed.form : parsed;
      if (Array.isArray(inner.blocks)) {
        result = importTallyJson(parsed);
      } else if (Array.isArray(formObj.fields) || Array.isArray(formObj.welcome_screens)) {
        result = importTypeformJson(parsed);
      } else if (typeof parsed.extractedText === "string") {
        result = importPdfOrImageDraft({ title: input.title, extractedText: parsed.extractedText });
      } else {
        throw new Error("Could not detect form format from JSON object. Specify format explicitly.");
      }
    } else if (typeof input.payload === "string") {
      result = importMarkdownOrCsv(input.payload);
    } else {
      throw new Error("Unsupported import payload.");
    }
  }

  if (input.title?.trim()) {
    result.definition.title = input.title.trim();
  }
  return result;
}
