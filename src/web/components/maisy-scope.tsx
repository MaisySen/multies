import { useState } from "react";
import { RecordPicker, type useMaisyRecords } from "./maisy-records";
export type MaisyMode = "workspace" | "local" | "message" | "selected";

const modes = [
  {
    id: "workspace",
    label: "Workspace",
    help: "Use an AI model with accessible workspace records. Suggested changes require your review.",
  },
  {
    id: "local",
    label: "Local lookup",
    help: "Search Multies without a model. Try “My overdue tasks” or a keyword. Results stay in chat history.",
  },
  {
    id: "selected",
    label: "Selected records",
    help: "Only this message and the chosen excerpts. No memory or actions. Selection clears after sending.",
  },
  {
    id: "message",
    label: "Text only",
    help: "Send just this message to the model. No workspace search, tools or earlier turns. Saved in chat history.",
  },
] as const;

export function MaisyScope({
  mode,
  onChange,
  disabled,
  lookupOnly,
  selectionMax,
  selection,
  previous,
}: {
  mode: MaisyMode;
  onChange: (mode: MaisyMode) => void;
  disabled: boolean;
  lookupOnly?: boolean;
  selectionMax?: number;
  selection: ReturnType<typeof useMaisyRecords>;
  previous?: { mode?: string; status: string; sources: ReturnType<typeof useMaisyRecords>["records"] };
}) {
  const [picking, setPicking] = useState(false);
  return (
    <div className="mb-2 min-w-0 space-y-1.5">
      <div
        className={
          selectionMax && !lookupOnly
            ? "grid grid-cols-2 items-center gap-1 sm:flex sm:flex-wrap"
            : "flex flex-wrap items-center gap-1"
        }
        role="group"
        aria-label="Maisy answer mode"
      >
        {modes
          .filter(
            ({ id }) =>
              (!lookupOnly || id === "local") &&
              (id !== "selected" || !!selectionMax),
          )
          .map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              aria-pressed={mode === item.id}
              onClick={() => {
                if (item.id !== mode) selection.setRecords([]);
                onChange(item.id);
                if (item.id === "selected") setPicking(true);
              }}
              className="min-h-11 rounded-lg border border-transparent px-2.5 text-[13px] font-medium text-muted hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand aria-pressed:border-line aria-pressed:bg-brand-soft aria-pressed:text-brand-hover sm:min-h-9"
            >
              {item.label}
            </button>
          ))}
      </div>
      {mode === "selected" && !!selectionMax && (
        <>
          <button
            type="button"
            data-testid="pick-records"
            disabled={disabled}
            onClick={() => setPicking(true)}
            className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg border border-line px-3 text-left text-[13px] hover:bg-hover"
          >
            <span className="shrink-0 font-medium text-brand-hover">
              {selection.records.length
                ? `Edit (${selection.records.length})`
                : "Choose records"}
            </span>
            <span className="truncate text-muted">
              {selection.records.map((r) => r.title).join(", ")}
            </span>
          </button>
          {picking && (
            <RecordPicker
              initial={selection.records}
              recent={previous?.status !== "restricted" && (previous?.mode === "local" || previous?.mode === "selected")
                ? previous.sources : undefined}
              limit={selectionMax}
              close={() => setPicking(false)}
              save={(items) => {
                selection.setRecords(items);
                setPicking(false);
              }}
            />
          )}
        </>
      )}
      <p className="text-xs leading-relaxed text-muted" aria-live="polite">
        {modes.find((item) => item.id === mode)?.help}
      </p>
    </div>
  );
}
