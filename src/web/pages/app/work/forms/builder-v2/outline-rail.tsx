/**
 * Left Outline Rail (240px, collapsible) for the 3-Pane Spatial Form Studio.
 * Ordered vertical list of blocks/questions/pages with drag-reorder, quick + Add block,
 * duplicate, and impact-checked delete.
 */
import { useMemo, useState } from "react";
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
  isInputBlock,
  type FormBlockType,
  type FormBlockV2,
} from "@/shared/form-engine-v2";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import {
  IconCopy,
  IconGrip,
  IconPlus,
  IconTrash,
} from "@/web/components/ui/icon";
import {
  BLOCK_CATALOG_MAP,
  BlockPickerModal,
  createDefaultBlock,
  nextUniqueId,
} from "./block-picker";

function OutlineRow({
  block,
  questionNumber,
  selected,
  onSelect,
  onDuplicate,
  onRequestDelete,
}: {
  block: FormBlockV2;
  questionNumber: number | null;
  selected: boolean;
  onSelect: () => void;
  onDuplicate: () => void;
  onRequestDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: block.id });
  const meta = BLOCK_CATALOG_MAP[block.type];
  const Icon = meta.icon;

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "group relative flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors",
        selected
          ? "bg-surface font-medium text-fg shadow-[0_1px_2px_rgba(20,21,24,0.05)]"
          : "text-muted hover:bg-hover hover:text-fg",
        isDragging && "z-20 bg-surface shadow-md ring-1 ring-brand/40",
      )}
      data-testid={`outline-block-${block.id}`}
    >
      <button
        type="button"
        className="hidden h-5 w-3.5 shrink-0 cursor-grab items-center justify-center text-subtle hover:text-fg group-hover:inline-flex focus:inline-flex active:cursor-grabbing"
        aria-label={`Drag to reorder ${block.label || meta.label}`}
        {...attributes}
        {...listeners}
      >
        <IconGrip className="h-3 w-3" />
      </button>

      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <span
          className={cn(
            "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] font-semibold tabular-nums",
            selected ? "bg-brand text-brand-fg" : "bg-fill text-muted",
          )}
        >
          {questionNumber !== null ? questionNumber : <Icon className="h-3 w-3" />}
        </span>
        <span className="min-w-0 flex-1 truncate">{block.label || meta.label}</span>
        {block.required && isInputBlock(block.type) && (
          <span className="shrink-0 text-brand" title="Required">
            *
          </span>
        )}
      </button>

      <div className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded-md border border-line/80 bg-surface/95 px-0.5 py-0.5 shadow-xs group-hover:flex group-focus-within:flex">
        <button
          type="button"
          onClick={onDuplicate}
          title="Duplicate block"
          aria-label={`Duplicate ${block.label || meta.label}`}
          className="inline-flex h-5 w-5 items-center justify-center rounded text-subtle hover:bg-hover hover:text-fg"
          data-testid={`outline-duplicate-${block.id}`}
        >
          <IconCopy className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={onRequestDelete}
          title="Delete block"
          aria-label={`Delete ${block.label || meta.label}`}
          className="inline-flex h-5 w-5 items-center justify-center rounded text-subtle hover:bg-hover hover:text-bad"
          data-testid={`outline-delete-${block.id}`}
        >
          <IconTrash className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}

export function OutlineRail({
  blocks,
  selectedBlockId,
  onSelectBlock,
  onChangeBlocks,
  onRequestDeleteBlock,
}: {
  blocks: FormBlockV2[];
  selectedBlockId: string | null;
  onSelectBlock: (blockId: string) => void;
  onChangeBlocks: (nextBlocks: FormBlockV2[]) => void;
  onRequestDeleteBlock: (block: FormBlockV2) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const questionNumbers = useMemo(() => {
    let q = 0;
    return blocks.map((b) => (isInputBlock(b.type) && b.type !== "hidden" ? ++q : null));
  }, [blocks]);

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = blocks.findIndex((b) => b.id === String(active.id));
    const newIndex = blocks.findIndex((b) => b.id === String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    onChangeBlocks(arrayMove(blocks, oldIndex, newIndex));
  };

  const handleAddBlock = (type: FormBlockType) => {
    const seen = new Set(blocks.map((b) => b.id));
    const block = createDefaultBlock(type, seen);
    const selectedIdx = selectedBlockId ? blocks.findIndex((b) => b.id === selectedBlockId) : -1;
    const nextBlocks = [...blocks];
    if (selectedIdx >= 0) {
      nextBlocks.splice(selectedIdx + 1, 0, block);
    } else {
      nextBlocks.push(block);
    }
    onChangeBlocks(nextBlocks);
    onSelectBlock(block.id);
    setPickerOpen(false);
  };

  const handleDuplicate = (block: FormBlockV2) => {
    const seen = new Set(blocks.map((b) => b.id));
    const copyId = nextUniqueId(`${block.id}_copy`, seen);
    const copy: FormBlockV2 = {
      ...block,
      id: copyId,
      ref: copyId,
      columnGroupId: undefined,
      options: block.options?.map((o, idx) => ({ ...o, id: `${copyId}_opt_${idx + 1}` })),
    };
    const idx = blocks.findIndex((b) => b.id === block.id);
    const nextBlocks = [...blocks];
    nextBlocks.splice(idx + 1, 0, copy);
    onChangeBlocks(nextBlocks);
    onSelectBlock(copy.id);
  };

  return (
    <aside
      className="flex h-full w-full flex-col border-r border-line/80 bg-[var(--studio-rail)] lg:w-[232px] lg:shrink-0"
      aria-label="Form outline"
      data-testid="studio-outline-rail"
    >
      <div className="flex items-center justify-between px-3.5 py-3">
        <span className="text-xs font-semibold text-fg">
          Questions <span className="ml-1 font-normal tabular-nums text-subtle">{blocks.length}</span>
        </span>
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          title="Add block"
          aria-label="Add block"
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg"
          data-testid="outline-add-block-btn"
        >
          <IconPlus className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {blocks.length === 0 ? (
          <div className="px-2 py-8 text-center text-xs text-muted">
            No questions yet. Click + to add one.
          </div>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={blocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
              <div className="space-y-0.5">
                {blocks.map((block, idx) => (
                  <OutlineRow
                    key={block.id}
                    block={block}
                    questionNumber={questionNumbers[idx]}
                    selected={selectedBlockId === block.id}
                    onSelect={() => onSelectBlock(block.id)}
                    onDuplicate={() => handleDuplicate(block)}
                    onRequestDelete={() => onRequestDeleteBlock(block)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        )}
      </div>

      <div className="border-t border-line/70 p-2">
        <Button
          size="sm"
          variant="ghost"
          className="w-full justify-center text-xs text-muted hover:text-fg"
          onClick={() => setPickerOpen(true)}
        >
          <IconPlus className="h-3.5 w-3.5" />
          Add block
        </Button>
      </div>

      <BlockPickerModal
        open={pickerOpen}
        onSelect={handleAddBlock}
        onClose={() => setPickerOpen(false)}
      />
    </aside>
  );
}
