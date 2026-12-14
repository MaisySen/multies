/**
 * Doc Mode editor for Forms Engine v2.
 * Supports typing directly like a document, "/" searchable keyboard block palette covering
 * all FORM_V2_BLOCK_TYPES, "@" recall token insertion, @dnd-kit drag reordering,
 * structured choice option rows (commas never split options), and per-block settings.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  FORM_V2_BLOCK_TYPES,
  isInputBlock,
  type ChoiceOption,
  type FormBlockType,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import { Button } from "@/web/components/ui/button";
import { Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Switch } from "@/web/components/ui/misc";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconGrip,
  IconMention,
  IconPlus,
  IconSearch,
  IconSettings,
  IconTrash,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

type BlockCategory = "Screens" | "Inputs" | "Choices & Scales" | "Media & Advanced";

interface BlockCatalogEntry {
  type: FormBlockType;
  label: string;
  hint: string;
  category: BlockCategory;
}

const BLOCK_CATALOG_MAP: Record<FormBlockType, Omit<BlockCatalogEntry, "type">> = {
  // Screens
  welcome_screen: { label: "Welcome screen", hint: "Opening hero cover with Start button", category: "Screens" },
  statement: { label: "Statement", hint: "Interstitial message between questions", category: "Screens" },
  end_screen: { label: "End screen", hint: "Closing thank-you or redirect screen", category: "Screens" },
  page: { label: "Page break", hint: "Split long forms into separate steps", category: "Screens" },
  partial_submit_point: { label: "Partial submit checkpoint", hint: "Save progress before continuing", category: "Screens" },
  question_group: { label: "Question group", hint: "Group related fields under one section", category: "Screens" },
  // Inputs
  text: { label: "Short text", hint: "Single-line text answer", category: "Inputs" },
  textarea: { label: "Long text", hint: "Multi-line paragraph response", category: "Inputs" },
  email: { label: "Email", hint: "Validated email with optional OTP check", category: "Inputs" },
  phone: { label: "Phone", hint: "Telephone number input", category: "Inputs" },
  url: { label: "Website URL", hint: "Validated http(s) link", category: "Inputs" },
  number: { label: "Number", hint: "Numeric input with min/max bounds", category: "Inputs" },
  currency: { label: "Currency", hint: "Monetary amount with currency code", category: "Inputs" },
  date: { label: "Date", hint: "Calendar date picker", category: "Inputs" },
  time: { label: "Time", hint: "Time of day picker", category: "Inputs" },
  datetime: { label: "Date & time", hint: "Combined date and time input", category: "Inputs" },
  address: { label: "Address", hint: "Structured street and postal address", category: "Inputs" },
  country: { label: "Country", hint: "Country selector dropdown", category: "Inputs" },
  // Choices & Scales
  select: { label: "Single choice", hint: "Radio or dropdown with score and price", category: "Choices & Scales" },
  multiselect: { label: "Multiple choice", hint: "Select multiple options with score and price", category: "Choices & Scales" },
  yes_no: { label: "Yes / No", hint: "Binary toggle question", category: "Choices & Scales" },
  checkbox: { label: "Consent checkbox", hint: "Single checkbox with channel consent", category: "Choices & Scales" },
  picture_choice: { label: "Picture choice", hint: "Visual cards with image URLs", category: "Choices & Scales" },
  ranking: { label: "Ranking", hint: "Drag options into preferred order", category: "Choices & Scales" },
  matrix: { label: "Matrix grid", hint: "Rows and columns choice matrix", category: "Choices & Scales" },
  rating: { label: "Rating", hint: "Star, heart, or thumb rating scale", category: "Choices & Scales" },
  nps: { label: "NPS (0 to 10)", hint: "Net Promoter Score scale", category: "Choices & Scales" },
  opinion_scale: { label: "Opinion scale", hint: "Labeled numeric scale", category: "Choices & Scales" },
  // Media & Advanced
  heading: { label: "Heading", hint: "Section heading (H1, H2, or H3)", category: "Media & Advanced" },
  paragraph: { label: "Paragraph", hint: "Informational body text", category: "Media & Advanced" },
  divider: { label: "Divider", hint: "Horizontal visual separator", category: "Media & Advanced" },
  image: { label: "Image", hint: "Display an image with alt text", category: "Media & Advanced" },
  embed_media: { label: "Embed media", hint: "Embed video or external media URL", category: "Media & Advanced" },
  file: { label: "File upload", hint: "Collect documents or photos", category: "Media & Advanced" },
  signature: { label: "Signature", hint: "Capture drawn signature", category: "Media & Advanced" },
  hidden: { label: "Hidden field", hint: "Read URL query param without showing", category: "Media & Advanced" },
  calculated: { label: "Calculated variable", hint: "Compute score or price formula", category: "Media & Advanced" },
  scheduler: { label: "Scheduler", hint: "Link a Multies booking page slug", category: "Media & Advanced" },
  payment: { label: "Payment", hint: "Collect Stripe payment on submit", category: "Media & Advanced" },
  ai_clarify: { label: "AI clarify probe", hint: "BYO-AI brief follow-up for short answers", category: "Media & Advanced" },
  ai_faq: { label: "AI FAQ helper", hint: "BYO-AI grounded Q&A for respondents", category: "Media & Advanced" },
};

const CATEGORIES: BlockCategory[] = ["Screens", "Inputs", "Choices & Scales", "Media & Advanced"];

const BLOCK_CATALOG: BlockCatalogEntry[] = FORM_V2_BLOCK_TYPES.map((type) => ({
  type,
  ...BLOCK_CATALOG_MAP[type],
}));

const OPTION_BLOCK_TYPES: ReadonlySet<FormBlockType> = new Set([
  "select",
  "multiselect",
  "picture_choice",
  "ranking",
]);

const SCALE_BLOCK_TYPES: ReadonlySet<FormBlockType> = new Set([
  "rating",
  "nps",
  "opinion_scale",
  "number",
  "currency",
]);

function nextUniqueId(base: string, existing: Set<string>): string {
  const clean =
    base
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 44) || "block";
  let candidate = clean;
  let n = 1;
  while (existing.has(candidate)) {
    candidate = `${clean}_${n++}`;
  }
  return candidate;
}

function createDefaultBlock(type: FormBlockType, existingIds: Set<string>, seedLabel?: string): FormBlockV2 {
  const meta = BLOCK_CATALOG_MAP[type];
  const id = nextUniqueId(type, existingIds);
  const label = seedLabel?.trim() || meta.label;
  const block: FormBlockV2 = {
    id,
    ref: id,
    type,
    label,
  };

  if (OPTION_BLOCK_TYPES.has(type)) {
    block.options = [
      { id: `${id}_opt_1`, label: "Option 1", value: "option_1" },
      { id: `${id}_opt_2`, label: "Option 2", value: "option_2" },
    ];
  } else if (type === "matrix") {
    block.matrixRows = [
      { id: `${id}_row_1`, label: "Quality", value: "quality" },
      { id: `${id}_row_2`, label: "Speed", value: "speed" },
    ];
    block.matrixCols = [
      { id: `${id}_col_1`, label: "Low", value: "low" },
      { id: `${id}_col_2`, label: "Medium", value: "medium" },
      { id: `${id}_col_3`, label: "High", value: "high" },
    ];
  } else if (type === "rating") {
    block.min = 1;
    block.max = 5;
    block.ratingIcon = "star";
  } else if (type === "nps") {
    block.min = 0;
    block.max = 10;
    block.scaleLowLabel = "Not likely";
    block.scaleHighLabel = "Very likely";
  } else if (type === "opinion_scale") {
    block.min = 1;
    block.max = 7;
    block.scaleLowLabel = "Disagree";
    block.scaleHighLabel = "Agree";
  } else if (type === "currency") {
    block.currency = "AUD";
  } else if (type === "heading") {
    block.headingLevel = 2;
  } else if (type === "welcome_screen") {
    block.buttonLabel = "Start";
    block.showTimeEstimate = true;
  } else if (type === "end_screen") {
    block.label = "Thank you";
    block.description = "We have received your response.";
  } else if (type === "hidden") {
    block.hiddenKey = "utm_source";
    block.label = "utm_source";
  } else if (type === "calculated") {
    block.variableName = "score";
    block.formula = "score";
  } else if (type === "payment") {
    block.paymentCurrency = "AUD";
    block.paymentAmountCents = 2500;
    block.paymentLabel = "Order payment";
  } else if (type === "ai_clarify") {
    block.aiMaxProbes = 1;
  } else if (type === "file") {
    block.maxFiles = 3;
    block.maxFileMb = 10;
  } else if (type === "checkbox") {
    block.consentText = "I agree to be contacted regarding this request.";
  }

  return block;
}

interface RecallOption {
  token: string;
  label: string;
  group: "Blocks" | "Hidden" | "Variables";
}

function buildRecallOptions(definition: FormDefinitionV2, excludeBlockId?: string): RecallOption[] {
  const out: RecallOption[] = [];
  const seenTokens = new Set<string>();

  for (const b of definition.blocks) {
    if (b.id === excludeBlockId) continue;
    if (b.type === "hidden") {
      const key = (b.hiddenKey || b.ref || b.id).trim();
      const token = `{{hidden.${key}}}`;
      if (!seenTokens.has(token)) {
        seenTokens.add(token);
        out.push({ token, label: `Hidden: ${key}`, group: "Hidden" });
      }
      continue;
    }
    if (!isInputBlock(b.type)) continue;
    const ref = (b.ref || b.id).trim();
    const token = `{{${ref}}}`;
    if (!seenTokens.has(token)) {
      seenTokens.add(token);
      out.push({ token, label: b.label || ref, group: "Blocks" });
    }
  }

  const varKeys = new Set<string>(["score", "price_cents", ...Object.keys(definition.variables ?? {})]);
  for (const k of varKeys) {
    const token = `{{var.${k}}}`;
    if (!seenTokens.has(token)) {
      seenTokens.add(token);
      out.push({ token, label: `Variable: ${k}`, group: "Variables" });
    }
  }

  return out;
}

interface RecallPickerProps {
  options: RecallOption[];
  onPick: (token: string) => void;
  onClose: () => void;
}

function RecallPicker({ options, onPick, onClose }: RecallPickerProps) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.token.toLowerCase().includes(q));
  }, [options, query]);

  return (
    <div
      className="mt-1.5 rounded-lg border border-line-strong bg-elevated p-2 shadow-lg"
      role="listbox"
      aria-label="Insert recall token"
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter recall fields, hidden params, or vars..."
          className="h-7 text-xs"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            } else if (e.key === "Enter" && filtered[0]) {
              e.preventDefault();
              onPick(filtered[0].token);
            }
          }}
        />
        <Button size="sm" variant="ghost" onClick={onClose} className="h-7 px-2 text-xs">
          Close
        </Button>
      </div>
      {filtered.length === 0 ? (
        <p className="px-2 py-2 text-xs text-muted">No matching recall tokens.</p>
      ) : (
        <div className="max-h-44 space-y-1 overflow-y-auto">
          {filtered.map((opt) => (
            <button
              key={opt.token}
              type="button"
              onClick={() => onPick(opt.token)}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-hover"
            >
              <span className="min-w-0 truncate font-medium text-fg">{opt.label}</span>
              <code className="shrink-0 rounded bg-fill px-1.5 py-0.5 text-[11px] text-brand-hover">{opt.token}</code>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface SortableBlockCardProps {
  block: FormBlockV2;
  index: number;
  total: number;
  definition: FormDefinitionV2;
  onUpdate: (patch: Partial<FormBlockV2>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onMove: (delta: -1 | 1) => void;
}

function SortableBlockCard({
  block,
  index,
  total,
  definition,
  onUpdate,
  onDelete,
  onDuplicate,
  onMove,
}: SortableBlockCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: block.id });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [recallTarget, setRecallTarget] = useState<"label" | "description" | null>(null);

  const recallOptions = useMemo(() => buildRecallOptions(definition, block.id), [definition, block.id]);
  const meta = BLOCK_CATALOG_MAP[block.type];
  const isInput = isInputBlock(block.type);

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const handleTextWithRecallTrigger = (field: "label" | "description", value: string) => {
    onUpdate({ [field]: value });
    if (value.endsWith("@")) {
      setRecallTarget(field);
    }
  };

  const insertRecallToken = (token: string) => {
    if (!recallTarget) return;
    const current = (recallTarget === "label" ? block.label : block.description) ?? "";
    const next = current.endsWith("@") ? `${current.slice(0, -1)}${token}` : `${current}${current && !current.endsWith(" ") ? " " : ""}${token}`;
    onUpdate({ [recallTarget]: next });
    setRecallTarget(null);
  };

  const updateOption = (optIdx: number, patch: Partial<ChoiceOption>) => {
    const opts = block.options ?? [];
    onUpdate({
      options: opts.map((o, i) => (i === optIdx ? { ...o, ...patch } : o)),
    });
  };

  const addOption = () => {
    const opts = block.options ?? [];
    const seen = new Set(opts.map((o) => o.id));
    const optId = nextUniqueId(`${block.id}_opt_${opts.length + 1}`, seen);
    onUpdate({
      options: [...opts, { id: optId, label: `Option ${opts.length + 1}`, value: optId }],
    });
  };

  const removeOption = (optIdx: number) => {
    const opts = block.options ?? [];
    onUpdate({ options: opts.filter((_, i) => i !== optIdx) });
  };

  const updateMatrixList = (key: "matrixRows" | "matrixCols", idx: number, label: string) => {
    const list = block[key] ?? [];
    onUpdate({
      [key]: list.map((item, i) => (i === idx ? { ...item, label, value: label.toLowerCase().replace(/[^a-z0-9]+/g, "_") || item.id } : item)),
    });
  };

  const addMatrixItem = (key: "matrixRows" | "matrixCols") => {
    const list = block[key] ?? [];
    const seen = new Set(list.map((x) => x.id));
    const prefix = key === "matrixRows" ? "row" : "col";
    const id = nextUniqueId(`${block.id}_${prefix}_${list.length + 1}`, seen);
    onUpdate({
      [key]: [...list, { id, label: `${prefix === "row" ? "Row" : "Column"} ${list.length + 1}`, value: id }],
    });
  };

  const removeMatrixItem = (key: "matrixRows" | "matrixCols", idx: number) => {
    const list = block[key] ?? [];
    onUpdate({ [key]: list.filter((_, i) => i !== idx) });
  };

  const inputBlocksForAi = useMemo(
    () => definition.blocks.filter((b) => b.id !== block.id && isInputBlock(b.type)),
    [definition.blocks, block.id],
  );

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid={`doc-block-${block.id}`}
      className={cn(
        "group rounded-xl border border-line bg-surface p-3.5 transition-shadow",
        isDragging && "z-20 border-brand shadow-lg opacity-90",
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          className="mt-1.5 inline-flex h-7 w-7 shrink-0 cursor-grab items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg active:cursor-grabbing"
          aria-label={`Reorder ${block.label || meta.label}`}
          {...attributes}
          {...listeners}
        >
          <IconGrip className="h-4 w-4" />
        </button>

        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium tabular-nums text-subtle">{index + 1}.</span>
            <Badge tone="neutral">{meta.label}</Badge>
            {block.required && isInput && <Badge tone="brand">Required</Badge>}
            {block.ref && <code className="text-[11px] text-subtle">@{block.ref}</code>}

            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={() => setRecallTarget(recallTarget === "label" ? null : "label")}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted hover:bg-hover hover:text-fg"
                title="Insert @ recall token"
              >
                <IconMention className="h-3.5 w-3.5" />
                <span>Recall</span>
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen((v) => !v)}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs hover:bg-hover",
                  settingsOpen ? "bg-fill text-fg font-medium" : "text-muted hover:text-fg",
                )}
                aria-expanded={settingsOpen}
              >
                <IconSettings className="h-3.5 w-3.5" />
                <span>Settings</span>
                {settingsOpen ? <IconChevronDown className="h-3 w-3" /> : <IconChevronRight className="h-3 w-3" />}
              </button>
              <button
                type="button"
                disabled={index === 0}
                onClick={() => onMove(-1)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg disabled:opacity-30"
                aria-label="Move block up"
              >
                <IconArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={index === total - 1}
                onClick={() => onMove(1)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg disabled:opacity-30"
                aria-label="Move block down"
              >
                <IconArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onDuplicate}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg"
                aria-label="Duplicate block"
              >
                <IconCopy className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onDelete}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-bad"
                aria-label="Delete block"
              >
                <IconTrash className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {block.type !== "divider" && (
            <div className="space-y-1.5">
              <input
                type="text"
                value={block.label}
                onChange={(e) => handleTextWithRecallTrigger("label", e.target.value)}
                placeholder="Type your question or heading (type @ to insert recall)..."
                aria-label={`Block ${index + 1} label`}
                className="w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-[15px] font-medium text-fg placeholder:text-subtle hover:border-line focus:border-brand focus:bg-surface focus:outline-none"
              />
              <input
                type="text"
                value={block.description ?? ""}
                onChange={(e) => handleTextWithRecallTrigger("description", e.target.value)}
                placeholder="Optional description or helper text (type @ for recall)..."
                aria-label={`Block ${index + 1} description`}
                className="w-full rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-[13px] text-muted placeholder:text-subtle/70 hover:border-line focus:border-brand focus:bg-surface focus:outline-none"
              />
            </div>
          )}

          {recallTarget && (
            <RecallPicker
              options={recallOptions}
              onPick={insertRecallToken}
              onClose={() => setRecallTarget(null)}
            />
          )}

          {/* Structured Choice Option Rows: commas NEVER split options */}
          {OPTION_BLOCK_TYPES.has(block.type) && (
            <div className="space-y-1.5 rounded-lg bg-elevated/60 p-2.5">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-muted">
                <span>Options (commas stay inside each option)</span>
                <span className="hidden sm:inline">Score / Price (cents)</span>
              </div>
              {(block.options ?? []).map((opt, optIdx) => (
                <div
                  key={opt.id}
                  className="grid grid-cols-[1fr_76px_96px_auto] items-center gap-1.5"
                  data-testid={`option-row-${block.id}-${optIdx}`}
                >
                  <Input
                    aria-label={`Option ${optIdx + 1} label`}
                    value={opt.label}
                    onChange={(e) => updateOption(optIdx, { label: e.target.value, value: e.target.value })}
                    placeholder={`Option ${optIdx + 1}`}
                    className="h-8 text-xs"
                  />
                  <Input
                    aria-label={`Option ${optIdx + 1} score`}
                    type="number"
                    value={opt.score ?? ""}
                    onChange={(e) =>
                      updateOption(optIdx, {
                        score: e.target.value === "" ? undefined : Number(e.target.value),
                      })
                    }
                    placeholder="Score"
                    className="h-8 text-xs tabular-nums"
                  />
                  <Input
                    aria-label={`Option ${optIdx + 1} price cents`}
                    type="number"
                    min={0}
                    value={opt.priceCents ?? ""}
                    onChange={(e) =>
                      updateOption(optIdx, {
                        priceCents: e.target.value === "" ? undefined : Math.max(0, Math.round(Number(e.target.value))),
                      })
                    }
                    placeholder="Cents"
                    className="h-8 text-xs tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => removeOption(optIdx)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-bad"
                    aria-label={`Remove option ${optIdx + 1}`}
                  >
                    <IconTrash className="h-3.5 w-3.5" />
                  </button>
                  {block.type === "picture_choice" && (
                    <Input
                      aria-label={`Option ${optIdx + 1} image URL`}
                      value={opt.imageUrl ?? ""}
                      onChange={(e) => updateOption(optIdx, { imageUrl: e.target.value || undefined })}
                      placeholder="https://... image URL"
                      className="col-span-4 h-7 text-xs"
                    />
                  )}
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button size="sm" variant="ghost" onClick={addOption} className="h-7 px-2 text-xs">
                  <IconPlus className="h-3.5 w-3.5" />
                  Add option
                </Button>
                <label className="inline-flex items-center gap-1.5 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={!!block.allowOther}
                    onChange={(e) => onUpdate({ allowOther: e.target.checked })}
                  />
                  Allow "Other"
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={!!block.randomizeOptions}
                    onChange={(e) => onUpdate({ randomizeOptions: e.target.checked })}
                  />
                  Randomize order
                </label>
              </div>
            </div>
          )}

          {/* Matrix Rows & Columns */}
          {block.type === "matrix" && (
            <div className="grid gap-3 rounded-lg bg-elevated/60 p-2.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-muted">Rows</div>
                {(block.matrixRows ?? []).map((row, rIdx) => (
                  <div key={row.id} className="flex items-center gap-1.5">
                    <Input
                      value={row.label}
                      onChange={(e) => updateMatrixList("matrixRows", rIdx, e.target.value)}
                      className="h-8 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => removeMatrixItem("matrixRows", rIdx)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:text-bad"
                      aria-label="Remove matrix row"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                <Button size="sm" variant="ghost" onClick={() => addMatrixItem("matrixRows")} className="h-7 px-2 text-xs">
                  <IconPlus className="h-3.5 w-3.5" />
                  Add row
                </Button>
              </div>
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-muted">Columns</div>
                {(block.matrixCols ?? []).map((col, cIdx) => (
                  <div key={col.id} className="flex items-center gap-1.5">
                    <Input
                      value={col.label}
                      onChange={(e) => updateMatrixList("matrixCols", cIdx, e.target.value)}
                      className="h-8 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => removeMatrixItem("matrixCols", cIdx)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded text-subtle hover:text-bad"
                      aria-label="Remove matrix column"
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                <Button size="sm" variant="ghost" onClick={() => addMatrixItem("matrixCols")} className="h-7 px-2 text-xs">
                  <IconPlus className="h-3.5 w-3.5" />
                  Add column
                </Button>
              </div>
            </div>
          )}

          {/* Expandable Per-Block Settings */}
          {settingsOpen && (
            <div className="grid gap-3 rounded-lg border border-line bg-elevated/50 p-3 text-xs sm:grid-cols-2">
              <label className="space-y-1">
                <span className="font-medium text-muted">Block reference (recall key)</span>
                <Input
                  value={block.ref ?? ""}
                  onChange={(e) =>
                    onUpdate({
                      ref: e.target.value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || undefined,
                    })
                  }
                  placeholder={block.id}
                  className="h-8 font-mono text-xs"
                />
              </label>

              {isInput && (
                <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2">
                  <span className="font-medium text-fg">Required answer</span>
                  <Switch
                    checked={!!block.required}
                    onChange={(v) => onUpdate({ required: v })}
                    label={`Require ${block.label || block.id}`}
                  />
                </div>
              )}

              {isInput && block.type !== "checkbox" && block.type !== "yes_no" && (
                <label className="space-y-1">
                  <span className="font-medium text-muted">Placeholder</span>
                  <Input
                    value={block.placeholder ?? ""}
                    onChange={(e) => onUpdate({ placeholder: e.target.value || undefined })}
                    placeholder="Type placeholder text..."
                    className="h-8 text-xs"
                  />
                </label>
              )}

              {block.type === "email" && (
                <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2">
                  <div>
                    <div className="font-medium text-fg">Verify email via OTP</div>
                    <div className="text-[11px] text-muted">Require a 6-digit email verification code</div>
                  </div>
                  <Switch
                    checked={!!block.verifyOtp}
                    onChange={(v) => onUpdate({ verifyOtp: v })}
                    label="Verify email OTP"
                  />
                </div>
              )}

              {block.type === "checkbox" && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Consent channel</span>
                    <Select
                      value={block.consentChannel ?? ""}
                      onChange={(e) =>
                        onUpdate({
                          consentChannel: (e.target.value || undefined) as FormBlockV2["consentChannel"],
                        })
                      }
                      className="h-8 text-xs"
                    >
                      <option value="">None (regular checkbox)</option>
                      <option value="whatsapp">WhatsApp</option>
                      <option value="sms">SMS</option>
                      <option value="email">Email</option>
                      <option value="call">Phone call</option>
                      <option value="all">All channels</option>
                    </Select>
                  </label>
                  <label className="space-y-1 sm:col-span-2">
                    <span className="font-medium text-muted">Consent statement text</span>
                    <Input
                      value={block.consentText ?? ""}
                      onChange={(e) => onUpdate({ consentText: e.target.value || undefined })}
                      placeholder="I agree to receive updates..."
                      className="h-8 text-xs"
                    />
                  </label>
                </>
              )}

              {block.type === "scheduler" && (
                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-muted">Booking page slug</span>
                  <Input
                    value={block.bookingSlug ?? ""}
                    onChange={(e) => onUpdate({ bookingSlug: e.target.value.trim() || undefined })}
                    placeholder="e.g. intro-call-30m"
                    className="h-8 font-mono text-xs"
                  />
                </label>
              )}

              {block.type === "payment" && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Fixed amount (cents)</span>
                    <Input
                      type="number"
                      min={0}
                      value={block.paymentAmountCents ?? ""}
                      onChange={(e) =>
                        onUpdate({
                          paymentAmountCents:
                            e.target.value === "" ? undefined : Math.max(0, Math.round(Number(e.target.value))),
                        })
                      }
                      placeholder="2500 = $25.00"
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Currency</span>
                    <Input
                      value={block.paymentCurrency ?? "AUD"}
                      onChange={(e) => onUpdate({ paymentCurrency: e.target.value.toUpperCase().slice(0, 6) })}
                      placeholder="AUD"
                      className="h-8 font-mono text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Or dynamic price variable</span>
                    <Input
                      value={block.paymentAmountVariable ?? ""}
                      onChange={(e) => onUpdate({ paymentAmountVariable: e.target.value.trim() || undefined })}
                      placeholder="price_cents"
                      className="h-8 font-mono text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Payment line-item label</span>
                    <Input
                      value={block.paymentLabel ?? ""}
                      onChange={(e) => onUpdate({ paymentLabel: e.target.value || undefined })}
                      placeholder="Registration fee"
                      className="h-8 text-xs"
                    />
                  </label>
                </>
              )}

              {block.type === "ai_clarify" && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Max follow-up probes (0 to 3)</span>
                    <Input
                      type="number"
                      min={0}
                      max={3}
                      value={block.aiMaxProbes ?? 1}
                      onChange={(e) =>
                        onUpdate({
                          aiMaxProbes: Math.max(0, Math.min(3, Math.trunc(Number(e.target.value) || 0))),
                        })
                      }
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Source question block</span>
                    <Select
                      value={block.aiSourceBlockId ?? ""}
                      onChange={(e) => onUpdate({ aiSourceBlockId: e.target.value || undefined })}
                      className="h-8 text-xs"
                    >
                      <option value="">This block</option>
                      {inputBlocksForAi.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.label || b.id}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <label className="space-y-1 sm:col-span-2">
                    <span className="font-medium text-muted">Extra probing instructions</span>
                    <Textarea
                      rows={2}
                      value={block.aiSystemPrompt ?? ""}
                      onChange={(e) => onUpdate({ aiSystemPrompt: e.target.value || undefined })}
                      placeholder="Ask for concrete timeline or budget details if missing."
                      className="text-xs"
                    />
                  </label>
                </>
              )}

              {block.type === "ai_faq" && (
                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-muted">Grounded knowledge context</span>
                  <Textarea
                    rows={3}
                    value={block.aiKnowledgeContext ?? ""}
                    onChange={(e) => onUpdate({ aiKnowledgeContext: e.target.value || undefined })}
                    placeholder="Paste FAQs, pricing notes, or policies respondents can ask about..."
                    className="text-xs"
                  />
                </label>
              )}

              {SCALE_BLOCK_TYPES.has(block.type) && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Min</span>
                    <Input
                      type="number"
                      value={block.min ?? ""}
                      onChange={(e) => onUpdate({ min: e.target.value === "" ? undefined : Number(e.target.value) })}
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Max</span>
                    <Input
                      type="number"
                      value={block.max ?? ""}
                      onChange={(e) => onUpdate({ max: e.target.value === "" ? undefined : Number(e.target.value) })}
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                  {block.type === "rating" && (
                    <label className="space-y-1">
                      <span className="font-medium text-muted">Icon</span>
                      <Select
                        value={block.ratingIcon ?? "star"}
                        onChange={(e) => onUpdate({ ratingIcon: e.target.value as FormBlockV2["ratingIcon"] })}
                        className="h-8 text-xs"
                      >
                        <option value="star">Star</option>
                        <option value="heart">Heart</option>
                        <option value="thumb">Thumb</option>
                      </Select>
                    </label>
                  )}
                  {(block.type === "nps" || block.type === "opinion_scale") && (
                    <>
                      <label className="space-y-1">
                        <span className="font-medium text-muted">Low end label</span>
                        <Input
                          value={block.scaleLowLabel ?? ""}
                          onChange={(e) => onUpdate({ scaleLowLabel: e.target.value || undefined })}
                          className="h-8 text-xs"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-muted">High end label</span>
                        <Input
                          value={block.scaleHighLabel ?? ""}
                          onChange={(e) => onUpdate({ scaleHighLabel: e.target.value || undefined })}
                          className="h-8 text-xs"
                        />
                      </label>
                    </>
                  )}
                </>
              )}

              {block.type === "hidden" && (
                <label className="space-y-1 sm:col-span-2">
                  <span className="font-medium text-muted">URL query parameter key</span>
                  <Input
                    value={block.hiddenKey ?? ""}
                    onChange={(e) => onUpdate({ hiddenKey: e.target.value.trim() || undefined })}
                    placeholder="utm_campaign"
                    className="h-8 font-mono text-xs"
                  />
                </label>
              )}

              {block.type === "calculated" && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Variable name</span>
                    <Input
                      value={block.variableName ?? ""}
                      onChange={(e) => onUpdate({ variableName: e.target.value.trim() || undefined })}
                      placeholder="score"
                      className="h-8 font-mono text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Formula expression</span>
                    <Input
                      value={block.formula ?? ""}
                      onChange={(e) => onUpdate({ formula: e.target.value || undefined })}
                      placeholder="score * 10"
                      className="h-8 font-mono text-xs"
                    />
                  </label>
                </>
              )}

              {(block.type === "welcome_screen" || block.type === "statement" || block.type === "end_screen") && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Button label</span>
                    <Input
                      value={block.buttonLabel ?? ""}
                      onChange={(e) => onUpdate({ buttonLabel: e.target.value || undefined })}
                      placeholder="Continue"
                      className="h-8 text-xs"
                    />
                  </label>
                  {block.type === "end_screen" && (
                    <label className="space-y-1">
                      <span className="font-medium text-muted">Redirect URL</span>
                      <Input
                        value={block.redirectUrl ?? ""}
                        onChange={(e) => onUpdate({ redirectUrl: e.target.value || undefined })}
                        placeholder="https://example.com/thanks"
                        className="h-8 text-xs"
                      />
                    </label>
                  )}
                </>
              )}

              {(block.type === "image" || block.type === "embed_media") && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Media URL</span>
                    <Input
                      value={block.mediaUrl ?? ""}
                      onChange={(e) => onUpdate({ mediaUrl: e.target.value || undefined })}
                      placeholder="https://..."
                      className="h-8 text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Alt text</span>
                    <Input
                      value={block.mediaAlt ?? ""}
                      onChange={(e) => onUpdate({ mediaAlt: e.target.value || undefined })}
                      placeholder="Describe the media"
                      className="h-8 text-xs"
                    />
                  </label>
                </>
              )}

              {block.type === "file" && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Max files</span>
                    <Input
                      type="number"
                      min={1}
                      max={10}
                      value={block.maxFiles ?? 3}
                      onChange={(e) => onUpdate({ maxFiles: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })}
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Max file size (MB)</span>
                    <Input
                      type="number"
                      min={1}
                      max={50}
                      value={block.maxFileMb ?? 10}
                      onChange={(e) => onUpdate({ maxFileMb: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })}
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function DocModeEditor({
  definition,
  onChange,
}: {
  definition: FormDefinitionV2;
  onChange: (next: FormDefinitionV2) => void;
}) {
  const [composerText, setComposerText] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteSearch, setPaletteSearch] = useState("");
  const [activePaletteIdx, setActivePaletteIdx] = useState(0);
  const composerInputRef = useRef<HTMLInputElement>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const filteredCatalog = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    if (!q) return BLOCK_CATALOG;
    return BLOCK_CATALOG.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.type.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q),
    );
  }, [paletteSearch]);

  useEffect(() => {
    setActivePaletteIdx(0);
  }, [paletteSearch, paletteOpen]);

  const insertBlock = (type: FormBlockType, seedLabel?: string) => {
    const seen = new Set(definition.blocks.map((b) => b.id));
    const block = createDefaultBlock(type, seen, seedLabel);
    onChange({
      ...definition,
      blocks: [...definition.blocks, block],
    });
    setComposerText("");
    setPaletteSearch("");
    setPaletteOpen(false);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = definition.blocks.findIndex((b) => b.id === String(active.id));
    const newIndex = definition.blocks.findIndex((b) => b.id === String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    onChange({
      ...definition,
      blocks: arrayMove(definition.blocks, oldIndex, newIndex),
    });
  };

  const updateBlock = (id: string, patch: Partial<FormBlockV2>) => {
    onChange({
      ...definition,
      blocks: definition.blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    });
  };

  const deleteBlock = (id: string) => {
    onChange({
      ...definition,
      blocks: definition.blocks.filter((b) => b.id !== id),
    });
  };

  const duplicateBlock = (block: FormBlockV2) => {
    const seen = new Set(definition.blocks.map((b) => b.id));
    const copyId = nextUniqueId(`${block.id}_copy`, seen);
    const copy: FormBlockV2 = {
      ...block,
      id: copyId,
      ref: copyId,
      options: block.options?.map((o, idx) => ({ ...o, id: `${copyId}_opt_${idx + 1}` })),
    };
    const idx = definition.blocks.findIndex((b) => b.id === block.id);
    const nextBlocks = [...definition.blocks];
    nextBlocks.splice(idx + 1, 0, copy);
    onChange({ ...definition, blocks: nextBlocks });
  };

  const moveBlock = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= definition.blocks.length) return;
    onChange({
      ...definition,
      blocks: arrayMove(definition.blocks, index, target),
    });
  };

  const handleComposerChange = (value: string) => {
    setComposerText(value);
    if (value.startsWith("/")) {
      setPaletteOpen(true);
      setPaletteSearch(value.slice(1));
    } else if (paletteOpen && !value.startsWith("/")) {
      setPaletteOpen(false);
      setPaletteSearch("");
    }
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (paletteOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActivePaletteIdx((i) => (filteredCatalog.length ? (i + 1) % filteredCatalog.length : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActivePaletteIdx((i) => (filteredCatalog.length ? (i - 1 + filteredCatalog.length) % filteredCatalog.length : 0));
        return;
      }
      if (e.key === "Enter" && filteredCatalog[activePaletteIdx]) {
        e.preventDefault();
        insertBlock(filteredCatalog[activePaletteIdx].type);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setPaletteOpen(false);
        setPaletteSearch("");
        return;
      }
    } else if (e.key === "Enter" && composerText.trim()) {
      e.preventDefault();
      insertBlock("text", composerText.trim());
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4" data-testid="doc-mode-editor">
      {/* Document Header */}
      <div className="rounded-xl border border-line bg-surface p-5">
        <input
          type="text"
          value={definition.title}
          onChange={(e) => onChange({ ...definition, title: e.target.value })}
          placeholder="Untitled form"
          aria-label="Form title"
          className="w-full border-0 bg-transparent text-2xl font-semibold tracking-tight text-fg placeholder:text-subtle focus:outline-none"
        />
        <Textarea
          rows={2}
          value={definition.description ?? ""}
          onChange={(e) => onChange({ ...definition, description: e.target.value })}
          placeholder="Add a short introduction for respondents..."
          aria-label="Form description"
          className="mt-2 border-transparent bg-transparent px-0 py-1 text-sm text-muted focus:border-line focus:bg-surface focus:px-2"
        />
      </div>

      {/* Sortable Blocks */}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={definition.blocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
          <div className="space-y-2.5">
            {definition.blocks.map((block, idx) => (
              <SortableBlockCard
                key={block.id}
                block={block}
                index={idx}
                total={definition.blocks.length}
                definition={definition}
                onUpdate={(patch) => updateBlock(block.id, patch)}
                onDelete={() => deleteBlock(block.id)}
                onDuplicate={() => duplicateBlock(block)}
                onMove={(delta) => moveBlock(idx, delta)}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      {/* Slash-Command New Block Composer & Palette */}
      <div className="rounded-xl border border-dashed border-line-strong bg-surface p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            ref={composerInputRef}
            value={composerText}
            onChange={(e) => handleComposerChange(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            placeholder="Type a question and press Enter, or type / to open all 41 blocks..."
            aria-label="Add new block or slash command"
            className="min-w-[220px] flex-1"
            data-testid="doc-slash-input"
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setPaletteOpen((v) => !v);
              setPaletteSearch("");
            }}
            data-testid="doc-add-block-btn"
          >
            <IconPlus className="h-4 w-4" />
            Add block
          </Button>
        </div>

        {paletteOpen && (
          <div
            className="mt-3 rounded-xl border border-line-strong bg-elevated p-3 shadow-lg"
            role="dialog"
            aria-label="Block palette"
            data-testid="block-palette"
          >
            <div className="relative mb-3">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
              <Input
                value={paletteSearch}
                onChange={(e) => setPaletteSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setActivePaletteIdx((i) => (filteredCatalog.length ? (i + 1) % filteredCatalog.length : 0));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setActivePaletteIdx((i) =>
                      filteredCatalog.length ? (i - 1 + filteredCatalog.length) % filteredCatalog.length : 0,
                    );
                  } else if (e.key === "Enter" && filteredCatalog[activePaletteIdx]) {
                    e.preventDefault();
                    insertBlock(filteredCatalog[activePaletteIdx].type);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setPaletteOpen(false);
                  }
                }}
                placeholder="Search blocks (email, nps, payment, scheduler, ai_clarify...)"
                aria-label="Search block types"
                className="h-8 pl-8 text-xs"
              />
            </div>

            {filteredCatalog.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted">No blocks match "{paletteSearch}".</p>
            ) : (
              <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
                {CATEGORIES.map((category) => {
                  const items = filteredCatalog.filter((c) => c.category === category);
                  if (!items.length) return null;
                  return (
                    <div key={category}>
                      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-subtle">
                        {category} ({items.length})
                      </div>
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {items.map((item) => {
                          const flatIndex = filteredCatalog.indexOf(item);
                          const active = flatIndex === activePaletteIdx;
                          return (
                            <button
                              key={item.type}
                              type="button"
                              onClick={() => insertBlock(item.type)}
                              onMouseEnter={() => setActivePaletteIdx(flatIndex)}
                              className={cn(
                                "flex flex-col rounded-lg border px-2.5 py-2 text-left transition-colors",
                                active
                                  ? "border-brand bg-brand-soft/60 text-fg"
                                  : "border-line bg-surface hover:bg-hover",
                              )}
                              data-testid={`palette-item-${item.type}`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium text-fg">{item.label}</span>
                                <code className="text-[10px] text-subtle">{item.type}</code>
                              </div>
                              <span className="mt-0.5 text-[11px] text-muted">{item.hint}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
