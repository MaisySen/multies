export type MaisyMode = "workspace" | "local" | "message";

const modes = [
  {
    id: "workspace",
    label: "Workspace",
    help: "Use accessible records and review suggested actions.",
  },
  {
    id: "local",
    label: "Local lookup",
    help: "Search Multies without a model. Try “My overdue tasks” or a keyword. Results stay in chat history.",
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
}: {
  mode: MaisyMode;
  onChange: (mode: MaisyMode) => void;
  disabled: boolean;
  lookupOnly?: boolean;
}) {
  return (
    <div className="mb-2 min-w-0 space-y-1.5">
      <div
        className="flex flex-wrap items-center gap-1"
        role="group"
        aria-label="Maisy answer mode"
      >
        {modes
          .filter(({ id }) => !lookupOnly || id === "local")
          .map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              aria-pressed={mode === item.id}
              onClick={() => onChange(item.id)}
              className="min-h-11 rounded-lg border border-transparent px-2.5 text-[13px] font-medium text-muted hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand aria-pressed:border-line aria-pressed:bg-brand-soft aria-pressed:text-brand-hover sm:min-h-9"
            >
              {item.label}
            </button>
          ))}
      </div>
      <p className="text-xs leading-relaxed text-muted" aria-live="polite">
        {modes.find((item) => item.id === mode)?.help}
      </p>
    </div>
  );
}
