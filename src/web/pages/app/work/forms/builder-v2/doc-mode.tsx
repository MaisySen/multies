/**
 * Tally-style Notion-like Document Canvas for Forms Engine v2.
 * Pure editorial document sheet with hover-revealed Cover / Logo / Layout controls,
 * borderless WYSIWYG block rows, left [+] / drag gutters, caret-aware @ recall picker,
 * Enter/Backspace keyboard choice editing, 2-column pairing, and 2-pane Block Picker.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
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
  isInputBlock,
  type ChoiceOption,
  type FormBlockType,
  type FormBlockV2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import { Button } from "@/web/components/ui/button";
import { Input, Select, Textarea } from "@/web/components/ui/input";
import { Switch } from "@/web/components/ui/misc";
import {
  IconArrowDown,
  IconArrowUp,
  IconCalendarClock,
  IconCheck,
  IconClose,
  IconColumns,
  IconCopy,
  IconCreditCard,
  IconFileUp,
  IconGrip,
  IconHeart,
  IconImage,
  IconLayers,
  IconMention,
  IconPenLine,
  IconPlus,
  IconSettings,
  IconSparkle,
  IconStar,
  IconTrash,
  IconVideo,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import {
  BLOCK_CATALOG_MAP,
  BlockPickerModal,
  BlockPickerPopover,
  createDefaultBlock,
  nextUniqueId,
} from "./block-picker";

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

const COVER_PRESETS: Array<{ id: string; label: string; value: string }> = [
  {
    id: "warm_linen",
    label: "Warm Linen",
    value: "linear-gradient(135deg, #fef3c7 0%, #fde68a 45%, #fed7aa 100%)",
  },
  {
    id: "studio_slate",
    label: "Studio Slate",
    value: "linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #334155 100%)",
  },
  {
    id: "editorial_forest",
    label: "Editorial Forest",
    value: "linear-gradient(135deg, #064e3b 0%, #047857 50%, #34d399 100%)",
  },
  {
    id: "terracotta_dusk",
    label: "Terracotta Dusk",
    value: "linear-gradient(135deg, #7c2d12 0%, #c2410c 50%, #fb923c 100%)",
  },
];

const COVER_HEIGHTS: Array<{ label: string; px: number }> = [
  { label: "Compact", px: 160 },
  { label: "Standard", px: 220 },
  { label: "Tall", px: 280 },
];

function coverBackgroundStyle(raw?: string): React.CSSProperties {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (/^(linear|radial|conic)-gradient\(/i.test(trimmed)) {
    return { backgroundImage: trimmed };
  }
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) {
    return { backgroundColor: trimmed };
  }
  return {
    backgroundImage: `url(${trimmed})`,
    backgroundSize: "cover",
    backgroundPosition: "center",
  };
}

function optionLetter(idx: number): string {
  return String.fromCharCode(65 + (idx % 26));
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
  const [activeIdx, setActiveIdx] = useState(0);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.token.toLowerCase().includes(q));
  }, [options, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  return (
    <div
      className="mt-1.5 rounded-xl border border-line-strong bg-surface p-2 shadow-lg"
      role="listbox"
      aria-label="Insert recall token"
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Recall an earlier answer, hidden field, or variable..."
          className="h-7 text-xs"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              if (filtered.length) setActiveIdx((i) => (i + 1) % filtered.length);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              if (filtered.length) setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
            } else if (e.key === "Enter" && filtered[activeIdx]) {
              e.preventDefault();
              onPick(filtered[activeIdx].token);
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
        <div className="max-h-44 space-y-0.5 overflow-y-auto">
          {filtered.map((opt, idx) => (
            <button
              key={opt.token}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => onPick(opt.token)}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                idx === activeIdx ? "bg-brand-soft/60 text-fg" : "hover:bg-hover",
              )}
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

interface SortableBlockRowProps {
  block: FormBlockV2;
  nextBlock?: FormBlockV2;
  index: number;
  questionNumber: number | null;
  total: number;
  definition: FormDefinitionV2;
  selected?: boolean;
  activeDragId?: string | null;
  onSelect?: () => void;
  onUpdate: (patch: Partial<FormBlockV2>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onMove: (delta: -1 | 1) => void;
  onInsertBelow: () => void;
  onTogglePairWithNext: () => void;
}

function SortableBlockRow({
  block,
  nextBlock,
  index,
  questionNumber,
  total,
  definition,
  selected = false,
  activeDragId = null,
  onSelect,
  onUpdate,
  onDelete,
  onDuplicate,
  onMove,
  onInsertBelow,
  onTogglePairWithNext,
}: SortableBlockRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: block.id });
  const canDropBeside =
    Boolean(activeDragId) &&
    activeDragId !== block.id &&
    block.type !== "page" &&
    block.type !== "divider" &&
    block.type !== "welcome_screen" &&
    block.type !== "end_screen";
  const { setNodeRef: setSideDropRef, isOver: isOverSide } = useDroppable({
    id: `side:${block.id}`,
    disabled: !canDropBeside,
  });
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [showScoringPricing, setShowScoringPricing] = useState(
    () => (block.options ?? []).some((o) => o.score !== undefined || o.priceCents !== undefined),
  );
  const [recallTarget, setRecallTarget] = useState<{
    field: "label" | "description";
    caret: number;
    replaceAt: boolean;
  } | null>(null);

  const labelInputRef = useRef<HTMLTextAreaElement>(null);
  const pageLabelInputRef = useRef<HTMLInputElement>(null);
  const descInputRef = useRef<HTMLInputElement>(null);
  const optionInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [pendingFocusOptIdx, setPendingFocusOptIdx] = useState<number | null>(null);

  useEffect(() => {
    if (pendingFocusOptIdx !== null) {
      const el = optionInputRefs.current[pendingFocusOptIdx];
      if (el) el.focus();
      setPendingFocusOptIdx(null);
    }
  }, [pendingFocusOptIdx, block.options?.length]);

  const recallOptions = useMemo(() => buildRecallOptions(definition, block.id), [definition, block.id]);
  const meta = BLOCK_CATALOG_MAP[block.type];
  const isInput = isInputBlock(block.type);
  const accentColor = definition.theme.accentColor || "#2563eb";
  const isPairedWithNext = Boolean(block.columnGroupId && nextBlock?.columnGroupId === block.columnGroupId);

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const handleTextChange = (
    field: "label" | "description",
    value: string,
    caretPos: number | null,
  ) => {
    onUpdate({ [field]: value });
    const pos = caretPos ?? value.length;
    if (pos > 0 && value[pos - 1] === "@") {
      // Trigger caret-aware recall anywhere in the string (not only at the end).
      const prevChar = pos > 1 ? value[pos - 2] : " ";
      if (/\s|[([{,;]/.test(prevChar) || pos === 1) {
        setRecallTarget({ field, caret: pos, replaceAt: true });
      }
    }
  };

  const openRecallFromButton = () => {
    if (recallTarget) {
      setRecallTarget(null);
      return;
    }
    const input = labelInputRef.current;
    const caret = input?.selectionStart ?? block.label.length;
    setRecallTarget({ field: "label", caret, replaceAt: false });
  };

  const insertRecallToken = (token: string) => {
    if (!recallTarget) return;
    const current = (recallTarget.field === "label" ? block.label : block.description) ?? "";
    const pos = Math.max(0, Math.min(current.length, recallTarget.caret));
    const start = recallTarget.replaceAt && pos > 0 && current[pos - 1] === "@" ? pos - 1 : pos;
    const before = current.slice(0, start);
    const after = current.slice(pos);
    const needsSpaceBefore = !recallTarget.replaceAt && before.length > 0 && !/\s$/.test(before);
    const next = `${before}${needsSpaceBefore ? " " : ""}${token}${after}`;
    onUpdate({ [recallTarget.field]: next });
    const nextCaret = before.length + (needsSpaceBefore ? 1 : 0) + token.length;
    const fieldRef = recallTarget.field === "label" ? labelInputRef : descInputRef;
    setRecallTarget(null);
    requestAnimationFrame(() => {
      fieldRef.current?.focus();
      fieldRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const updateOption = (optIdx: number, patch: Partial<ChoiceOption>) => {
    const opts = block.options ?? [];
    onUpdate({
      options: opts.map((o, i) => (i === optIdx ? { ...o, ...patch } : o)),
    });
  };

  const insertOptionAt = (afterIdx: number) => {
    const opts = block.options ?? [];
    const seen = new Set(opts.map((o) => o.id));
    const optId = nextUniqueId(`${block.id}_opt_${opts.length + 1}`, seen);
    const next = [...opts];
    next.splice(afterIdx + 1, 0, { id: optId, label: "", value: optId });
    onUpdate({ options: next });
    setPendingFocusOptIdx(afterIdx + 1);
  };

  const addOption = () => {
    const opts = block.options ?? [];
    const seen = new Set(opts.map((o) => o.id));
    const optId = nextUniqueId(`${block.id}_opt_${opts.length + 1}`, seen);
    onUpdate({
      options: [...opts, { id: optId, label: `Option ${opts.length + 1}`, value: optId }],
    });
    setPendingFocusOptIdx(opts.length);
  };

  const removeOption = (optIdx: number) => {
    const opts = block.options ?? [];
    onUpdate({ options: opts.filter((_, i) => i !== optIdx) });
    if (optIdx > 0) setPendingFocusOptIdx(optIdx - 1);
  };

  const updateMatrixList = (key: "matrixRows" | "matrixCols", idx: number, label: string) => {
    const list = block[key] ?? [];
    onUpdate({
      [key]: list.map((item, i) =>
        i === idx
          ? { ...item, label, value: label.toLowerCase().replace(/[^a-z0-9]+/g, "_") || item.id }
          : item,
      ),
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

  const labelSizeClass =
    block.type === "welcome_screen" || block.type === "end_screen"
      ? "text-xl font-bold tracking-tight"
      : block.type === "heading"
        ? block.headingLevel === 1
          ? "text-2xl font-bold tracking-tight"
          : block.headingLevel === 3
            ? "text-base font-semibold"
            : "text-lg font-bold tracking-tight"
        : block.type === "paragraph"
          ? "text-[14.5px] font-normal text-muted"
          : "text-[15.5px] font-semibold";

  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={() => onSelect?.()}
      onFocusCapture={() => onSelect?.()}
      data-testid={`doc-block-${block.id}`}
      className={cn(
        "group relative -mx-3 rounded-xl px-3 py-3 transition-colors",
        selected ? "bg-fill/45" : "hover:bg-fill/25 focus-within:bg-fill/35",
        isDragging && "z-20 bg-surface shadow-lg ring-1 ring-line-strong opacity-95",
      )}
    >
      {/* Horizontal Drag-Beside 2-Column Drop Zone (visible while dragging another block) */}
      {canDropBeside && (
        <div
          ref={setSideDropRef}
          data-testid={`side-drop-zone-${block.id}`}
          className={cn(
            "absolute inset-y-1 right-0 z-30 flex w-10 items-center justify-end pr-1 transition-all",
            isOverSide ? "opacity-100" : "opacity-60",
          )}
        >
          <span
            className={cn(
              "h-full rounded-full transition-all",
              isOverSide ? "w-1 bg-brand shadow-[0_0_0_3px_rgba(37,99,235,0.18)]" : "w-0.5 bg-line-strong",
            )}
          />
          {isOverSide && (
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 whitespace-nowrap rounded-md bg-brand px-2 py-0.5 text-[10.5px] font-semibold text-brand-fg shadow-sm">
              Place side by side
            </span>
          )}
        </div>
      )}

      {/* Left Hover Gutter: [+] insert below & [drag] handle */}
      <div className="mb-1 flex items-center gap-0.5 sm:absolute sm:left-0 sm:top-2.5 sm:mb-0 sm:-ml-11 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
        <button
          type="button"
          onClick={onInsertBelow}
          title="Insert block below"
          aria-label={`Insert block below ${block.label || meta.label}`}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg"
          data-testid={`block-insert-below-${block.id}`}
        >
          <IconPlus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          className="inline-flex h-6 w-6 cursor-grab items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg active:cursor-grabbing"
          aria-label={`Reorder ${block.label || meta.label}`}
          {...attributes}
          {...listeners}
        >
          <IconGrip className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Right Hover Floating Controls */}
      <div className="mb-1 flex items-center justify-end gap-0.5 sm:absolute sm:right-2 sm:top-2 sm:z-10 sm:mb-0 sm:rounded-lg sm:border sm:border-line/70 sm:bg-surface/95 sm:px-1 sm:py-0.5 sm:shadow-xs sm:opacity-0 sm:backdrop-blur sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
        {block.type !== "divider" && (
          <button
            type="button"
            onClick={openRecallFromButton}
            className={cn(
              "inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg",
              recallTarget && "bg-brand-soft text-brand-hover",
            )}
            title="Insert @ recall token"
            aria-label="Insert recall token"
          >
            <IconMention className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setInspectorOpen((v) => !v)}
          className={cn(
            "inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg",
            inspectorOpen && "bg-fill text-fg",
          )}
          title="Block settings"
          aria-label="Block settings"
          aria-expanded={inspectorOpen}
        >
          <IconSettings className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onDuplicate}
          className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
          title="Duplicate block"
          aria-label="Duplicate block"
        >
          <IconCopy className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="inline-flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-bad"
          title="Delete block"
          aria-label="Delete block"
        >
          <IconTrash className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Block Body: Borderless Editorial WYSIWYG */}
      <div className="min-w-0 space-y-2">
        {/* Divider & Page Break special visual blocks */}
        {block.type === "divider" ? (
          <div className="py-3">
            <div className="h-px w-full bg-line-strong" />
          </div>
        ) : block.type === "page" ? (
          <div className="flex items-center gap-3 py-2">
            <span className="h-px flex-1 border-t border-dashed border-line-strong" />
            <input
              ref={pageLabelInputRef}
              type="text"
              value={block.label}
              onChange={(e) => handleTextChange("label", e.target.value, e.target.selectionStart)}
              aria-label={`Block ${index + 1} label`}
              className="w-40 rounded-full border border-line bg-elevated px-3 py-0.5 text-center text-xs font-medium text-muted focus:border-brand focus:bg-surface focus:text-fg focus:outline-none"
            />
            <span className="h-px flex-1 border-t border-dashed border-line-strong" />
          </div>
        ) : (
          <div className="space-y-0.5 pr-2">
            {/* Subtle metadata tag only for non-obvious structural blocks or 2-col indicator */}
            {(block.type === "welcome_screen" ||
              block.type === "end_screen" ||
              block.type === "statement" ||
              block.type === "partial_submit_point" ||
              block.type === "question_group" ||
              block.type === "hidden" ||
              block.type === "calculated" ||
              block.type === "ai_clarify" ||
              block.type === "ai_faq" ||
              isPairedWithNext) && (
              <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-subtle">
                <span className="rounded-md bg-fill/80 px-1.5 py-0.5 text-muted">{meta.label}</span>
                {isPairedWithNext && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTogglePairWithNext();
                    }}
                    title="Unpair 2-column row"
                    className="inline-flex items-center gap-1 rounded-md bg-brand-soft/60 px-1.5 py-0.5 text-brand-hover transition-colors hover:bg-brand-soft"
                  >
                    <IconColumns className="h-3 w-3" />
                    2-col paired · Unpair
                  </button>
                )}
              </div>
            )}

            {/* Question / Heading Editable Title */}
            <div className="flex items-baseline gap-2">
              {questionNumber !== null && (
                <span
                  className={cn(
                    "shrink-0 text-[13px] font-semibold tabular-nums transition-colors",
                    selected ? "text-brand" : "text-subtle",
                  )}
                >
                  {questionNumber}.
                  {block.required && isInput && (
                    <span className="ml-0.5 text-brand" title="Required">
                      *
                    </span>
                  )}
                </span>
              )}
              {questionNumber === null && block.required && isInput && (
                <span className="shrink-0 text-xs font-bold text-brand" title="Required">
                  *
                </span>
              )}
              <textarea
                ref={(el) => {
                  labelInputRef.current = el;
                  if (el) {
                    el.style.height = "auto";
                    el.style.height = `${el.scrollHeight}px`;
                  }
                }}
                rows={1}
                value={block.label}
                onChange={(e) => {
                  e.currentTarget.style.height = "auto";
                  e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
                  handleTextChange("label", e.target.value, e.target.selectionStart);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                  }
                }}
                placeholder={
                  block.type === "heading"
                    ? "Section heading..."
                    : block.type === "paragraph"
                      ? "Write instructions or context (type @ for recall)..."
                      : "Type your question (type @ for recall)..."
                }
                aria-label={`Block ${index + 1} label`}
                className={cn(
                  "w-full resize-none overflow-hidden border-0 bg-transparent px-0 py-0.5 leading-snug text-fg placeholder:text-subtle/75 focus:outline-none",
                  labelSizeClass,
                )}
              />
            </div>

            {/* Quiet Description Input */}
            <input
              ref={descInputRef}
              type="text"
              value={block.description ?? ""}
              onChange={(e) => handleTextChange("description", e.target.value, e.target.selectionStart)}
              placeholder="Add description (optional)..."
              aria-label={`Block ${index + 1} description`}
              className={cn(
                "w-full border-0 bg-transparent px-0 py-0.5 text-[13px] text-muted placeholder:text-subtle/50 focus:outline-none",
                !block.description && "opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100",
              )}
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

        {/* Inline WYSIWYG Field Preview & Direct Editing */}
        {(block.type === "text" ||
          block.type === "email" ||
          block.type === "phone" ||
          block.type === "url" ||
          block.type === "number" ||
          block.type === "currency" ||
          block.type === "date" ||
          block.type === "time" ||
          block.type === "datetime" ||
          block.type === "country") && (
          <div className="max-w-md pt-1">
            <div className="flex h-10 items-center gap-2 rounded-lg border border-line/70 bg-bg/50 px-3.5 text-[13.5px] text-subtle/80">
              {block.type === "currency" && (
                <span className="rounded bg-fill px-1.5 py-0.5 text-[11px] font-medium text-muted">
                  {block.currency || "AUD"}
                </span>
              )}
              <span className="truncate">
                {block.placeholder ||
                  (block.type === "email"
                    ? "name@example.com"
                    : block.type === "phone"
                      ? "+61 412 555 019"
                      : block.type === "url"
                        ? "https://"
                        : block.type === "date"
                          ? "YYYY-MM-DD"
                          : block.type === "time"
                            ? "HH:MM"
                            : block.type === "datetime"
                              ? "YYYY-MM-DD HH:MM"
                              : block.type === "country"
                                ? "Select a country..."
                                : block.type === "number"
                                  ? "0"
                                  : "Type your answer...")}
              </span>
            </div>
          </div>
        )}

        {block.type === "textarea" && (
          <div className="max-w-lg rounded-lg border border-line/80 bg-elevated/35 px-3 py-2.5 text-[13px] text-subtle/80">
            {block.placeholder || "Long answer text..."}
          </div>
        )}

        {block.type === "address" && (
          <div className="max-w-md space-y-1.5 pt-0.5 text-xs text-subtle">
            <div className="rounded-lg border border-line/80 bg-elevated/30 px-3 py-2">Street address</div>
            <div className="grid grid-cols-2 gap-1.5">
              <div className="rounded-lg border border-line/80 bg-elevated/30 px-3 py-2">City</div>
              <div className="rounded-lg border border-line/80 bg-elevated/30 px-3 py-2">Postal code</div>
            </div>
          </div>
        )}

        {/* Choices: Frameless Tally-style Inline [A] / [B] Rows */}
        {OPTION_BLOCK_TYPES.has(block.type) && (
          <div className="max-w-lg space-y-1 pt-1">
            {(block.options ?? []).map((opt, optIdx) => (
              <div
                key={opt.id}
                data-testid={`option-row-${block.id}-${optIdx}`}
                className="space-y-1"
              >
                <div className="group/opt flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-fill/55 focus-within:bg-fill/65">
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-fill text-[10.5px] font-semibold text-muted">
                    {block.type === "ranking" ? optIdx + 1 : optionLetter(optIdx)}
                  </span>
                  <input
                    ref={(el) => {
                      optionInputRefs.current[optIdx] = el;
                    }}
                    type="text"
                    aria-label={`Option ${optIdx + 1} label`}
                    value={opt.label}
                    onChange={(e) => updateOption(optIdx, { label: e.target.value, value: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        insertOptionAt(optIdx);
                      } else if (e.key === "Backspace" && opt.label === "" && (block.options?.length ?? 0) > 1) {
                        e.preventDefault();
                        removeOption(optIdx);
                      }
                    }}
                    placeholder={`Option ${optIdx + 1}`}
                    className="min-w-0 flex-1 border-0 bg-transparent text-[14px] text-fg placeholder:text-subtle/65 focus:outline-none"
                  />
                  {showScoringPricing && (
                    <div className="flex items-center gap-1.5">
                      <input
                        aria-label={`Option ${optIdx + 1} score`}
                        type="number"
                        value={opt.score ?? ""}
                        onChange={(e) =>
                          updateOption(optIdx, {
                            score: e.target.value === "" ? undefined : Number(e.target.value),
                          })
                        }
                        placeholder="Score"
                        className="h-6 w-16 rounded-md border border-line bg-surface px-1.5 text-[11px] tabular-nums text-fg focus:border-brand focus:outline-none"
                      />
                      <input
                        aria-label={`Option ${optIdx + 1} price cents`}
                        type="number"
                        min={0}
                        value={opt.priceCents ?? ""}
                        onChange={(e) =>
                          updateOption(optIdx, {
                            priceCents:
                              e.target.value === "" ? undefined : Math.max(0, Math.round(Number(e.target.value))),
                          })
                        }
                        placeholder="Cents"
                        className="h-6 w-20 rounded-md border border-line bg-surface px-1.5 text-[11px] tabular-nums text-fg focus:border-brand focus:outline-none"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => removeOption(optIdx)}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-subtle opacity-0 transition-opacity hover:bg-hover hover:text-bad group-hover/opt:opacity-100 group-focus-within/opt:opacity-100"
                    aria-label={`Remove option ${optIdx + 1}`}
                  >
                    <IconClose className="h-3 w-3" />
                  </button>
                </div>

                {block.type === "picture_choice" && (
                  <Input
                    aria-label={`Option ${optIdx + 1} image URL`}
                    value={opt.imageUrl ?? ""}
                    onChange={(e) => updateOption(optIdx, { imageUrl: e.target.value || undefined })}
                    placeholder="https://... image URL for this option"
                    className="ml-7 h-7 text-xs"
                  />
                )}
              </div>
            ))}

            <div className="flex items-center gap-3 px-2 pt-1 text-xs">
              <button
                type="button"
                onClick={addOption}
                className="inline-flex items-center gap-1.5 rounded-md py-1 font-medium text-subtle transition-colors hover:text-fg"
              >
                <IconPlus className="h-3.5 w-3.5" />
                <span>Add option</span>
              </button>
              {(selected || showScoringPricing) && (
                <button
                  type="button"
                  onClick={() => setShowScoringPricing((v) => !v)}
                  className={cn(
                    "rounded-md py-1 text-xs transition-colors",
                    showScoringPricing ? "font-medium text-brand-hover" : "text-subtle hover:text-fg",
                  )}
                >
                  {showScoringPricing ? "Hide scoring & pricing" : "Scoring & pricing"}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Yes / No inline preview */}
        {block.type === "yes_no" && (
          <div className="flex items-center gap-2 pt-1">
            {[
              { key: "Y", label: "Yes" },
              { key: "N", label: "No" },
            ].map((item) => (
              <div
                key={item.key}
                className="inline-flex items-center gap-2 rounded-lg border border-line bg-elevated/35 px-3.5 py-2 text-xs font-medium text-fg"
              >
                <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-line bg-surface text-[10px] font-semibold text-muted">
                  {item.key}
                </span>
                <span>{item.label}</span>
              </div>
            ))}
          </div>
        )}

        {/* Checkbox inline consent editor */}
        {block.type === "checkbox" && (
          <div className="flex items-center gap-2.5 pt-1">
            <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border border-line-strong bg-surface" />
            <input
              type="text"
              value={block.consentText ?? ""}
              onChange={(e) => onUpdate({ consentText: e.target.value })}
              placeholder="I agree to be contacted regarding this request."
              aria-label="Consent text"
              className="w-full border-0 bg-transparent text-[13.5px] text-muted placeholder:text-subtle/70 focus:outline-none"
            />
          </div>
        )}

        {/* Rating stars/hearts preview */}
        {block.type === "rating" && (
          <div className="flex items-center gap-1.5 pt-1">
            {Array.from({ length: Math.min(10, Math.max(2, block.max ?? 5)) }, (_, i) => (
              <span
                key={i}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-elevated/30 text-subtle"
              >
                {block.ratingIcon === "heart" ? (
                  <IconHeart className="h-4 w-4" />
                ) : (
                  <IconStar className="h-4 w-4" />
                )}
              </span>
            ))}
          </div>
        )}

        {/* NPS 0 to 10 strip */}
        {block.type === "nps" && (
          <div className="max-w-lg space-y-1 pt-1">
            <div className="grid grid-cols-11 gap-1">
              {Array.from({ length: 11 }, (_, n) => (
                <span
                  key={n}
                  className="inline-flex h-8 items-center justify-center rounded-md border border-line bg-elevated/35 text-xs font-medium tabular-nums text-muted"
                >
                  {n}
                </span>
              ))}
            </div>
            <div className="flex justify-between text-[11px] text-subtle">
              <span>{block.scaleLowLabel || "Not likely"}</span>
              <span>{block.scaleHighLabel || "Very likely"}</span>
            </div>
          </div>
        )}

        {/* Opinion scale strip */}
        {block.type === "opinion_scale" && (
          <div className="max-w-lg space-y-1 pt-1">
            <div className="flex flex-wrap gap-1.5">
              {Array.from(
                { length: Math.min(11, Math.max(2, (block.max ?? 7) - (block.min ?? 1) + 1)) },
                (_, idx) => (block.min ?? 1) + idx,
              ).map((n) => (
                <span
                  key={n}
                  className="inline-flex h-8 min-w-8 items-center justify-center rounded-md border border-line bg-elevated/35 px-2 text-xs font-medium tabular-nums text-muted"
                >
                  {n}
                </span>
              ))}
            </div>
            <div className="flex justify-between text-[11px] text-subtle">
              <span>{block.scaleLowLabel || "Disagree"}</span>
              <span>{block.scaleHighLabel || "Agree"}</span>
            </div>
          </div>
        )}

        {/* Matrix inline editor */}
        {block.type === "matrix" && (
          <div className="grid gap-3 rounded-xl border border-line/70 bg-elevated/35 p-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-subtle">Rows</div>
              {(block.matrixRows ?? []).map((row, rIdx) => (
                <div key={row.id} className="flex items-center gap-1.5">
                  <Input
                    value={row.label}
                    onChange={(e) => updateMatrixList("matrixRows", rIdx, e.target.value)}
                    className="h-7 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => removeMatrixItem("matrixRows", rIdx)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-subtle hover:text-bad"
                    aria-label="Remove matrix row"
                  >
                    <IconTrash className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => addMatrixItem("matrixRows")}
                className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"
              >
                <IconPlus className="h-3.5 w-3.5" /> Add row
              </button>
            </div>
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-subtle">Columns</div>
              {(block.matrixCols ?? []).map((col, cIdx) => (
                <div key={col.id} className="flex items-center gap-1.5">
                  <Input
                    value={col.label}
                    onChange={(e) => updateMatrixList("matrixCols", cIdx, e.target.value)}
                    className="h-7 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => removeMatrixItem("matrixCols", cIdx)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-subtle hover:text-bad"
                    aria-label="Remove matrix column"
                  >
                    <IconTrash className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => addMatrixItem("matrixCols")}
                className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"
              >
                <IconPlus className="h-3.5 w-3.5" /> Add column
              </button>
            </div>
          </div>
        )}

        {/* File upload / Signature / Payment / Scheduler / Media / AI / Screen previews */}
        {block.type === "file" && (
          <div className="flex max-w-md items-center gap-2.5 rounded-lg border border-dashed border-line-strong bg-elevated/30 px-3.5 py-3 text-xs text-muted">
            <IconFileUp className="h-4 w-4 text-subtle" />
            <span>
              Upload up to {block.maxFiles ?? 3} files (max {block.maxFileMb ?? 10} MB each)
            </span>
          </div>
        )}

        {block.type === "signature" && (
          <div className="flex h-16 max-w-md items-end justify-between rounded-lg border border-line bg-elevated/30 px-3.5 py-2 text-xs text-subtle">
            <span className="inline-flex items-center gap-1.5">
              <IconPenLine className="h-3.5 w-3.5" /> Sign here
            </span>
            <span>Draw with mouse or touch</span>
          </div>
        )}

        {block.type === "payment" && (
          <div className="flex max-w-md items-center justify-between rounded-lg border border-line bg-elevated/35 px-3.5 py-2.5 text-xs">
            <span className="inline-flex items-center gap-2 font-medium text-fg">
              <IconCreditCard className="h-4 w-4 text-brand" />
              {block.paymentLabel || "Stripe Checkout"}
            </span>
            <span className="font-semibold tabular-nums text-fg">
              {block.paymentAmountVariable
                ? `Dynamic (${block.paymentAmountVariable})`
                : `${block.paymentCurrency || "AUD"} ${((block.paymentAmountCents ?? 0) / 100).toFixed(2)}`}
            </span>
          </div>
        )}

        {block.type === "scheduler" && (
          <div className="flex max-w-md items-center gap-2 rounded-lg border border-line bg-elevated/35 px-3.5 py-2.5 text-xs text-muted">
            <IconCalendarClock className="h-4 w-4 text-brand" />
            <span>
              {block.bookingSlug ? `Booking page: /book/${block.bookingSlug}` : "Connect a booking page slug in settings"}
            </span>
          </div>
        )}

        {(block.type === "welcome_screen" || block.type === "end_screen" || block.type === "statement") && (
          <div className="pt-1">
            <span
              className="inline-flex items-center rounded-lg px-3.5 py-1.5 text-xs font-semibold"
              style={{
                backgroundColor: accentColor,
                color: definition.theme.accentTextColor || "#ffffff",
              }}
            >
              {block.buttonLabel || (block.type === "welcome_screen" ? "Start" : block.type === "end_screen" ? "Done" : "Continue")}
            </span>
          </div>
        )}

        {(block.type === "image" || block.type === "embed_media") && (
          <div className="flex max-w-md items-center gap-2 rounded-lg border border-dashed border-line bg-elevated/30 px-3.5 py-3 text-xs text-muted">
            {block.type === "embed_media" ? <IconVideo className="h-4 w-4" /> : <IconImage className="h-4 w-4" />}
            <span className="truncate">{block.mediaUrl || "Paste media URL in block settings"}</span>
          </div>
        )}

        {(block.type === "hidden" || block.type === "calculated") && (
          <div className="inline-flex items-center gap-2 rounded-lg border border-dashed border-line bg-elevated/40 px-2.5 py-1 font-mono text-[11px] text-muted">
            {block.type === "hidden"
              ? `?${block.hiddenKey || block.ref || block.id}=...`
              : `${block.variableName || "score"} = ${block.formula || "score"}`}
          </div>
        )}

        {(block.type === "ai_clarify" || block.type === "ai_faq") && (
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-brand/25 bg-brand-soft/30 px-2.5 py-1 text-xs text-brand-hover">
            <IconSparkle className="h-3.5 w-3.5" />
            <span>
              {block.type === "ai_clarify"
                ? `Up to ${block.aiMaxProbes ?? 1} smart follow-up probe`
                : "Grounded respondent FAQ helper"}
            </span>
          </div>
        )}

        {/* Collapsible Block Inspector */}
        {inspectorOpen && (
          <div className="mt-2 space-y-3 rounded-xl border border-line bg-elevated/60 p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 pb-2">
              <span className="font-semibold text-fg">{meta.label} settings</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => onMove(-1)}
                  className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-muted hover:bg-hover hover:text-fg disabled:opacity-30"
                >
                  <IconArrowUp className="h-3 w-3" /> Up
                </button>
                <button
                  type="button"
                  disabled={index === total - 1}
                  onClick={() => onMove(1)}
                  className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-muted hover:bg-hover hover:text-fg disabled:opacity-30"
                >
                  <IconArrowDown className="h-3 w-3" /> Down
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="font-medium text-muted">Recall key</span>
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

              {index < total - 1 && (
                <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2 sm:col-span-2">
                  <div>
                    <div className="font-medium text-fg">Place side by side with next block</div>
                    <div className="text-[11px] text-muted">
                      Creates a Tally 2-column row on desktop screens
                    </div>
                  </div>
                  <Switch
                    checked={isPairedWithNext}
                    onChange={onTogglePairWithNext}
                    label="Place side by side with next block"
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

              {block.type === "heading" && (
                <label className="space-y-1">
                  <span className="font-medium text-muted">Heading size</span>
                  <Select
                    value={String(block.headingLevel ?? 2)}
                    onChange={(e) => onUpdate({ headingLevel: Number(e.target.value) as 1 | 2 | 3 })}
                    className="h-8 text-xs"
                  >
                    <option value="1">H1 (Large)</option>
                    <option value="2">H2 (Medium)</option>
                    <option value="3">H3 (Small)</option>
                  </Select>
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
                  {block.type === "currency" && (
                    <label className="space-y-1">
                      <span className="font-medium text-muted">Currency code</span>
                      <Input
                        value={block.currency ?? "AUD"}
                        onChange={(e) => onUpdate({ currency: e.target.value.toUpperCase().slice(0, 6) })}
                        className="h-8 font-mono text-xs"
                      />
                    </label>
                  )}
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

              {(block.type === "text" || block.type === "textarea") && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Min characters</span>
                    <Input
                      type="number"
                      min={0}
                      max={10000}
                      value={block.minLength ?? ""}
                      onChange={(e) =>
                        onUpdate({
                          minLength: e.target.value === "" ? undefined : Math.max(0, Math.trunc(Number(e.target.value))),
                        })
                      }
                      placeholder="None"
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Max characters</span>
                    <Input
                      type="number"
                      min={1}
                      max={20000}
                      value={block.maxLength ?? ""}
                      onChange={(e) =>
                        onUpdate({
                          maxLength: e.target.value === "" ? undefined : Math.max(1, Math.trunc(Number(e.target.value))),
                        })
                      }
                      placeholder="None"
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                </>
              )}

              {block.type === "multiselect" && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Min selections</span>
                    <Input
                      type="number"
                      min={0}
                      max={50}
                      value={block.minSelections ?? ""}
                      onChange={(e) =>
                        onUpdate({
                          minSelections: e.target.value === "" ? undefined : Math.max(0, Math.trunc(Number(e.target.value))),
                        })
                      }
                      placeholder="None"
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Max selections</span>
                    <Input
                      type="number"
                      min={1}
                      max={50}
                      value={block.maxSelections ?? ""}
                      onChange={(e) =>
                        onUpdate({
                          maxSelections: e.target.value === "" ? undefined : Math.max(1, Math.trunc(Number(e.target.value))),
                        })
                      }
                      placeholder="None"
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                </>
              )}

              {block.type === "date" && (
                <>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Earliest date</span>
                    <Input
                      type="date"
                      value={block.minDate ?? ""}
                      onChange={(e) => onUpdate({ minDate: e.target.value || undefined })}
                      className="h-8 text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-muted">Latest date</span>
                    <Input
                      type="date"
                      value={block.maxDate ?? ""}
                      onChange={(e) => onUpdate({ maxDate: e.target.value || undefined })}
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
                      value={block.maxFileSizeMb ?? block.maxFileMb ?? 10}
                      onChange={(e) => {
                        const mb = Math.max(1, Math.min(50, Number(e.target.value) || 1));
                        onUpdate({ maxFileMb: mb, maxFileSizeMb: mb });
                      }}
                      className="h-8 text-xs tabular-nums"
                    />
                  </label>
                  <label className="space-y-1 sm:col-span-2">
                    <span className="font-medium text-muted">Allowed file types (optional)</span>
                    <Input
                      value={block.acceptedFileTypes ?? ""}
                      onChange={(e) => onUpdate({ acceptedFileTypes: e.target.value || undefined })}
                      placeholder=".pdf,.png,.jpg,image/*"
                      className="h-8 font-mono text-xs"
                    />
                  </label>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function DocModeEditor({
  definition,
  onChange,
  selectedBlockId,
  onSelectBlock,
  onRequestDeleteBlock,
}: {
  definition: FormDefinitionV2;
  onChange: (next: FormDefinitionV2) => void;
  selectedBlockId?: string | null;
  onSelectBlock?: (blockId: string) => void;
  onRequestDeleteBlock?: (block: FormBlockV2) => void;
}) {
  const [composerText, setComposerText] = useState("");
  const [bottomPaletteOpen, setBottomPaletteOpen] = useState(false);
  const [insertAfterIndex, setInsertAfterIndex] = useState<number | null>(null);
  const [coverPopoverOpen, setCoverPopoverOpen] = useState(false);
  const [logoPopoverOpen, setLogoPopoverOpen] = useState(false);
  const [coverUrlDraft, setCoverUrlDraft] = useState("");
  const [logoUrlDraft, setLogoUrlDraft] = useState("");
  const [coverLoadFailed, setCoverLoadFailed] = useState(false);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const composerInputRef = useRef<HTMLInputElement>(null);

  const rawCover = (definition.theme.coverImageUrl ?? "").trim();
  const isGradientOrColorCover =
    /^(linear|radial|conic)-gradient\(/i.test(rawCover) ||
    /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawCover);
  const isBlankWhiteHex = /^#(fff|ffffff)$/i.test(rawCover);
  const hasVisibleCover = Boolean(rawCover && !isBlankWhiteHex && !coverLoadFailed);

  useEffect(() => {
    setCoverLoadFailed(false);
  }, [rawCover]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const insertBlockAt = (type: FormBlockType, afterIndex: number | null, seedLabel?: string) => {
    const seen = new Set(definition.blocks.map((b) => b.id));
    const block = createDefaultBlock(type, seen, seedLabel);
    const nextBlocks = [...definition.blocks];
    if (afterIndex !== null && afterIndex >= 0 && afterIndex < nextBlocks.length) {
      nextBlocks.splice(afterIndex + 1, 0, block);
    } else {
      nextBlocks.push(block);
    }
    onChange({
      ...definition,
      blocks: nextBlocks,
    });
    onSelectBlock?.(block.id);
    setComposerText("");
    setBottomPaletteOpen(false);
    setInsertAfterIndex(null);
  };

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragId(String(event.active.id));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragId(null);
    const { active, over } = event;
    if (!over) return;
    const activeId = String(active.id);
    const overId = String(over.id);

    // Horizontal drag-beside 2-column drop zone
    if (overId.startsWith("side:")) {
      const targetId = overId.slice(5);
      if (!targetId || targetId === activeId) return;
      const oldIndex = definition.blocks.findIndex((b) => b.id === activeId);
      const targetIndex = definition.blocks.findIndex((b) => b.id === targetId);
      if (oldIndex < 0 || targetIndex < 0) return;

      const moving = definition.blocks[oldIndex];
      const without = definition.blocks.filter((b) => b.id !== activeId);
      const insertAt = without.findIndex((b) => b.id === targetId) + 1;
      const groupId = `col_${Date.now().toString(36)}`;
      const pairedNext: FormBlockV2[] = [...without];
      pairedNext.splice(insertAt, 0, { ...moving, columnGroupId: groupId, columnSpan: 1 as const });
      const normalized: FormBlockV2[] = pairedNext.map((b) =>
        b.id === targetId || b.id === activeId
          ? { ...b, columnGroupId: groupId, columnSpan: 1 as const }
          : b.columnGroupId === moving.columnGroupId && moving.columnGroupId
            ? { ...b, columnGroupId: undefined, columnSpan: undefined }
            : b,
      );
      onChange({ ...definition, blocks: normalized });
      return;
    }

    if (activeId === overId) return;
    const oldIndex = definition.blocks.findIndex((b) => b.id === activeId);
    const newIndex = definition.blocks.findIndex((b) => b.id === overId);
    if (oldIndex < 0 || newIndex < 0) return;
    const movedGroup = definition.blocks[oldIndex]?.columnGroupId;
    const reordered = arrayMove(definition.blocks, oldIndex, newIndex).map((b) =>
      movedGroup && b.columnGroupId === movedGroup
        ? { ...b, columnGroupId: undefined, columnSpan: undefined }
        : b,
    );
    onChange({
      ...definition,
      blocks: reordered,
    });
  };

  const updateBlock = (id: string, patch: Partial<FormBlockV2>) => {
    onChange({
      ...definition,
      blocks: definition.blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    });
  };

  const deleteBlock = (block: FormBlockV2) => {
    if (onRequestDeleteBlock) {
      onRequestDeleteBlock(block);
      return;
    }
    onChange({
      ...definition,
      blocks: definition.blocks.filter((b) => b.id !== block.id),
    });
  };

  const duplicateBlock = (block: FormBlockV2) => {
    const seen = new Set(definition.blocks.map((b) => b.id));
    const copyId = nextUniqueId(`${block.id}_copy`, seen);
    const copy: FormBlockV2 = {
      ...block,
      id: copyId,
      ref: copyId,
      columnGroupId: undefined,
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

  const togglePairWithNext = (index: number) => {
    const curr = definition.blocks[index];
    const next = definition.blocks[index + 1];
    if (!curr || !next) return;
    const alreadyPaired = Boolean(curr.columnGroupId && curr.columnGroupId === next.columnGroupId);
    const groupId = alreadyPaired ? undefined : `col_${Date.now().toString(36)}`;
    onChange({
      ...definition,
      blocks: definition.blocks.map((b, i) =>
        i === index || i === index + 1
          ? { ...b, columnGroupId: groupId, columnSpan: groupId ? 1 : undefined }
          : b,
      ),
    });
  };

  const handleComposerChange = (value: string) => {
    setComposerText(value);
    if (value.startsWith("/")) {
      setBottomPaletteOpen(true);
    } else if (bottomPaletteOpen && !value.startsWith("/")) {
      setBottomPaletteOpen(false);
    }
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!bottomPaletteOpen && e.key === "Enter" && composerText.trim()) {
      e.preventDefault();
      insertBlockAt("text", null, composerText.trim());
    } else if (bottomPaletteOpen && e.key === "Escape") {
      e.preventDefault();
      setBottomPaletteOpen(false);
      setComposerText("");
    }
  };

  const toggleLayout = () => {
    const nextLayout = definition.settings.layout === "one_at_a_time" ? "page" : "one_at_a_time";
    onChange({
      ...definition,
      settings: {
        ...definition.settings,
        layout: nextLayout,
        autoAdvance: nextLayout === "one_at_a_time",
      },
    });
  };

  // Compute human question numbers for input blocks
  const questionNumbers = useMemo(() => {
    let q = 0;
    return definition.blocks.map((b) => (isInputBlock(b.type) && b.type !== "hidden" ? ++q : null));
  }, [definition.blocks]);

  const coverHeight = definition.theme.coverHeightPx ?? 180;
  const slashQuery = composerText.startsWith("/") ? composerText.slice(1) : "";

  return (
    <div className="mx-auto max-w-[700px] px-6 pb-28 pt-8 sm:px-12" data-testid="doc-mode-editor">
      {/* Live Cover Image Banner (only when valid & loaded; broken images collapse cleanly) */}
      {hasVisibleCover && (
        <div
          className="group/cover relative mb-6 w-full overflow-hidden rounded-2xl transition-all"
          style={{
            height: `${coverHeight}px`,
            ...(isGradientOrColorCover ? coverBackgroundStyle(rawCover) : undefined),
          }}
        >
          {!isGradientOrColorCover && (
            <img
              src={rawCover}
              alt=""
              onError={() => setCoverLoadFailed(true)}
              className="h-full w-full object-cover"
            />
          )}
          <div className="absolute right-3 top-3 flex items-center gap-1 rounded-lg bg-black/55 p-1 text-[11px] text-white opacity-0 backdrop-blur-xs transition-opacity group-hover/cover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={() => {
                setCoverUrlDraft(definition.theme.coverImageUrl ?? "");
                setCoverPopoverOpen((v) => !v);
              }}
              className="rounded px-2 py-1 hover:bg-white/15"
            >
              Replace
            </button>
            {COVER_HEIGHTS.map((h) => (
              <button
                key={h.px}
                type="button"
                onClick={() =>
                  onChange({ ...definition, theme: { ...definition.theme, coverHeightPx: h.px } })
                }
                className={cn(
                  "rounded px-1.5 py-1 hover:bg-white/15",
                  coverHeight === h.px && "bg-white/25 font-semibold",
                )}
              >
                {h.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...definition,
                  theme: { ...definition.theme, coverImageUrl: undefined },
                })
              }
              className="rounded px-2 py-1 hover:bg-red-500/60"
            >
              Remove
            </button>
          </div>
        </div>
      )}

      <div>
        {/* Live Logo Badge (when set) */}
        {definition.theme.logoUrl && (
          <div
            className={cn(
              "group/logo relative mb-4 inline-flex items-center gap-2",
              hasVisibleCover && "-mt-14 ml-4 rounded-2xl border-4 border-surface bg-surface p-1 shadow-sm",
            )}
          >
            <img
              src={definition.theme.logoUrl}
              alt="Form logo"
              className="h-14 w-14 rounded-xl object-contain"
            />
            <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover/logo:opacity-100">
              <button
                type="button"
                onClick={() => {
                  setLogoUrlDraft(definition.theme.logoUrl ?? "");
                  setLogoPopoverOpen(true);
                }}
                className="rounded-md bg-fill px-2 py-1 text-[11px] font-medium text-fg hover:bg-hover"
              >
                Change
              </button>
              <button
                type="button"
                onClick={() =>
                  onChange({ ...definition, theme: { ...definition.theme, logoUrl: undefined } })
                }
                className="rounded-md bg-fill px-2 py-1 text-[11px] font-medium text-muted hover:text-bad"
              >
                Remove
              </button>
            </div>
          </div>
        )}

        {/* Quiet Hover-Revealed Cover / Logo / Layout Header Bar */}
        <div className="group/header mb-8">
          <div className="mb-2.5 flex flex-wrap items-center gap-1 text-xs text-subtle/80 transition-opacity sm:opacity-60 sm:group-hover/header:opacity-100 sm:focus-within/header:opacity-100">
            {!definition.theme.logoUrl && (
              <button
                type="button"
                onClick={() => {
                  setLogoPopoverOpen((v) => !v);
                  setCoverPopoverOpen(false);
                  setLogoUrlDraft("");
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-hover hover:text-fg"
              >
                <IconPlus className="h-3 w-3" />
                <span>Add logo</span>
              </button>
            )}
            {!hasVisibleCover && (
              <button
                type="button"
                onClick={() => {
                  setCoverPopoverOpen((v) => !v);
                  setLogoPopoverOpen(false);
                  setCoverUrlDraft("");
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-hover hover:text-fg"
              >
                <IconImage className="h-3 w-3" />
                <span>Add cover</span>
              </button>
            )}
            <button
              type="button"
              onClick={toggleLayout}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-hover hover:text-fg"
              title="Switch between One-at-a-time and Page layout"
            >
              <IconLayers className="h-3 w-3" />
              <span>
                {definition.settings.layout === "one_at_a_time" ? "One-at-a-time" : "Page"}
              </span>
            </button>
          </div>

            {/* Cover Picker Popover */}
            {coverPopoverOpen && (
              <div className="mb-4 space-y-3 rounded-xl border border-line-strong bg-elevated/80 p-3.5 text-xs shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-fg">Choose a cover</span>
                  <button
                    type="button"
                    onClick={() => setCoverPopoverOpen(false)}
                    className="text-subtle hover:text-fg"
                    aria-label="Close cover picker"
                  >
                    <IconClose className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {COVER_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        onChange({
                          ...definition,
                          theme: { ...definition.theme, coverImageUrl: p.value },
                        });
                        setCoverPopoverOpen(false);
                      }}
                      className="group/p overflow-hidden rounded-lg border border-line text-left transition-all hover:border-brand"
                    >
                      <div className="h-11 w-full" style={{ backgroundImage: p.value }} />
                      <div className="bg-surface px-2 py-1 text-[11px] font-medium text-fg">{p.label}</div>
                    </button>
                  ))}
                </div>
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!coverUrlDraft.trim()) return;
                    onChange({
                      ...definition,
                      theme: { ...definition.theme, coverImageUrl: coverUrlDraft.trim() },
                    });
                    setCoverPopoverOpen(false);
                  }}
                >
                  <Input
                    value={coverUrlDraft}
                    onChange={(e) => setCoverUrlDraft(e.target.value)}
                    placeholder="Or paste cover image URL (https://...)"
                    className="h-8 flex-1 text-xs"
                  />
                  <Button type="submit" size="sm" variant="secondary">
                    <IconCheck className="h-3.5 w-3.5" /> Apply
                  </Button>
                </form>
              </div>
            )}

            {/* Logo Picker Popover */}
            {logoPopoverOpen && (
              <div className="mb-4 space-y-2 rounded-xl border border-line-strong bg-elevated/80 p-3.5 text-xs shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-fg">Form logo URL</span>
                  <button
                    type="button"
                    onClick={() => setLogoPopoverOpen(false)}
                    className="text-subtle hover:text-fg"
                    aria-label="Close logo picker"
                  >
                    <IconClose className="h-3.5 w-3.5" />
                  </button>
                </div>
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!logoUrlDraft.trim()) return;
                    onChange({
                      ...definition,
                      theme: { ...definition.theme, logoUrl: logoUrlDraft.trim() },
                    });
                    setLogoPopoverOpen(false);
                  }}
                >
                  <Input
                    value={logoUrlDraft}
                    onChange={(e) => setLogoUrlDraft(e.target.value)}
                    placeholder="https://your-brand.com/logo.png"
                    className="h-8 flex-1 text-xs"
                    autoFocus
                  />
                  <Button type="submit" size="sm" variant="secondary">
                    Apply
                  </Button>
                </form>
              </div>
            )}

            {/* Form Title (Auto-Wrapping Editorial Headline) & Description */}
            <textarea
              ref={(el) => {
                if (el) {
                  el.style.height = "auto";
                  el.style.height = `${el.scrollHeight}px`;
                }
              }}
              rows={1}
              value={definition.title}
              onChange={(e) => {
                e.currentTarget.style.height = "auto";
                e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
                onChange({ ...definition, title: e.target.value });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                }
              }}
              placeholder="Form title"
              aria-label="Form title"
              className="block w-full resize-none overflow-hidden border-0 bg-transparent px-0 py-0 text-[32px] font-bold leading-[1.15] tracking-[-0.03em] text-fg shadow-none placeholder:text-subtle/60 focus:outline-none sm:text-[38px]"
            />
            <textarea
              ref={(el) => {
                if (el) {
                  el.style.height = "auto";
                  el.style.height = `${el.scrollHeight}px`;
                }
              }}
              rows={1}
              value={definition.description ?? ""}
              onChange={(e) => {
                e.currentTarget.style.height = "auto";
                e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
                onChange({ ...definition, description: e.target.value });
              }}
              placeholder="Add an introduction or note for respondents..."
              aria-label="Form description"
              className="mt-2.5 block w-full resize-none overflow-hidden border-0 bg-transparent px-0 py-1 text-[15px] leading-relaxed text-muted shadow-none placeholder:text-subtle/60 focus:outline-none"
            />
          </div>

          {/* Sortable Borderless WYSIWYG Block List with Horizontal Drag-to-Columns */}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragCancel={() => setActiveDragId(null)}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={definition.blocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
              <div className="space-y-4">
                {(() => {
                  const rows: React.ReactNode[] = [];
                  for (let idx = 0; idx < definition.blocks.length; idx++) {
                    const block = definition.blocks[idx];
                    const next = definition.blocks[idx + 1];
                    const paired = Boolean(block.columnGroupId && next && next.columnGroupId === block.columnGroupId);
                    if (paired && next) {
                      rows.push(
                        <div
                          key={`pair-${block.id}-${next.id}`}
                          className="grid grid-cols-1 gap-4 rounded-xl border border-dashed border-line/70 px-3 py-1 md:grid-cols-2"
                          data-testid={`doc-2col-row-${block.columnGroupId}`}
                        >
                          <SortableBlockRow
                            block={block}
                            nextBlock={next}
                            index={idx}
                            questionNumber={questionNumbers[idx]}
                            total={definition.blocks.length}
                            definition={definition}
                            selected={selectedBlockId === block.id}
                            activeDragId={activeDragId}
                            onSelect={() => onSelectBlock?.(block.id)}
                            onUpdate={(patch) => updateBlock(block.id, patch)}
                            onDelete={() => deleteBlock(block)}
                            onDuplicate={() => duplicateBlock(block)}
                            onMove={(delta) => moveBlock(idx, delta)}
                            onInsertBelow={() => setInsertAfterIndex(idx)}
                            onTogglePairWithNext={() => togglePairWithNext(idx)}
                          />
                          <SortableBlockRow
                            block={next}
                            nextBlock={definition.blocks[idx + 2]}
                            index={idx + 1}
                            questionNumber={questionNumbers[idx + 1]}
                            total={definition.blocks.length}
                            definition={definition}
                            selected={selectedBlockId === next.id}
                            activeDragId={activeDragId}
                            onSelect={() => onSelectBlock?.(next.id)}
                            onUpdate={(patch) => updateBlock(next.id, patch)}
                            onDelete={() => deleteBlock(next)}
                            onDuplicate={() => duplicateBlock(next)}
                            onMove={(delta) => moveBlock(idx + 1, delta)}
                            onInsertBelow={() => setInsertAfterIndex(idx + 1)}
                            onTogglePairWithNext={() => togglePairWithNext(idx + 1)}
                          />
                        </div>,
                      );
                      idx++;
                      continue;
                    }
                    rows.push(
                      <SortableBlockRow
                        key={block.id}
                        block={block}
                        nextBlock={next}
                        index={idx}
                        questionNumber={questionNumbers[idx]}
                        total={definition.blocks.length}
                        definition={definition}
                        selected={selectedBlockId === block.id}
                        activeDragId={activeDragId}
                        onSelect={() => onSelectBlock?.(block.id)}
                        onUpdate={(patch) => updateBlock(block.id, patch)}
                        onDelete={() => deleteBlock(block)}
                        onDuplicate={() => duplicateBlock(block)}
                        onMove={(delta) => moveBlock(idx, delta)}
                        onInsertBelow={() => setInsertAfterIndex(idx)}
                        onTogglePairWithNext={() => togglePairWithNext(idx)}
                      />,
                    );
                  }
                  return rows;
                })()}
              </div>
            </SortableContext>
          </DndContext>

          {/* Bottom Quick-Add Slash Bar */}
          <div className="mt-8 border-t border-line/60 pt-5">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                ref={composerInputRef}
                value={composerText}
                onChange={(e) => handleComposerChange(e.target.value)}
                onKeyDown={handleComposerKeyDown}
                placeholder="Type a question and press Enter, or type / to insert any block..."
                aria-label="Add new block or slash command"
                className="min-w-[200px] flex-1 border-transparent bg-fill/45 text-[13.5px] focus:border-brand focus:bg-surface"
                data-testid="doc-slash-input"
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setBottomPaletteOpen((v) => !v);
                  if (composerText.startsWith("/")) setComposerText("");
                }}
                data-testid="doc-add-block-btn"
              >
                <IconPlus className="h-4 w-4" />
                Add block
              </Button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {(
                [
                  { type: "text", label: "Short text" },
                  { type: "select", label: "Choice" },
                  { type: "email", label: "Email" },
                  { type: "rating", label: "Rating" },
                  { type: "page", label: "Page break" },
                ] as Array<{ type: FormBlockType; label: string }>
              ).map((item) => (
                <button
                  key={item.type}
                  type="button"
                  onClick={() => insertBlockAt(item.type, null)}
                  className="inline-flex items-center gap-1 rounded-full bg-fill/60 px-2.5 py-1 text-[11.5px] font-medium text-muted transition-colors hover:bg-hover hover:text-fg"
                >
                  <IconPlus className="h-3 w-3" />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>

            {bottomPaletteOpen && (
              <div className="mt-3">
                <BlockPickerPopover
                  initialQuery={slashQuery}
                  autoFocusSearch={!composerText.startsWith("/")}
                  onSelect={(type) => insertBlockAt(type, null)}
                  onClose={() => {
                    setBottomPaletteOpen(false);
                    setComposerText("");
                  }}
                />
              </div>
            )}
          </div>
      </div>

      {/* Modal Block Picker when clicking [+] in a block's left gutter */}
      <BlockPickerModal
        open={insertAfterIndex !== null}
        onSelect={(type) => insertBlockAt(type, insertAfterIndex)}
        onClose={() => setInsertAfterIndex(null)}
      />
    </div>
  );
}
