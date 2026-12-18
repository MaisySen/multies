import { useState } from "react";
import { api, errorMessage } from "@/web/lib/api";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { Input } from "./ui/input";

type Pick = { type: string; id: string; title: string; subtitle?: string };
const key = (row: Pick) => row.type + ":" + row.id;

export function useMaisyRecords() {
  const [records, setRecords] = useState<Pick[]>([]);
  const refs = records.map(({ type, id }) => ({ type, id }));
  return { records, setRecords, refs };
}

export function RecordPicker({
  initial,
  recent,
  limit,
  close,
  save,
}: {
  initial: Pick[];
  recent?: Pick[];
  limit: number;
  close: () => void;
  save: (items: Pick[]) => void;
}) {
  const [picked, setPicked] = useState(initial);
  const [text, setText] = useState("");
  const [hits, setHits] = useState<Pick[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const search = async () => {
    const query = text.trim();
    if (query.length < 3 || busy) return;
    setBusy(true);
    setError("");
    setHits(null);
    try {
      const res = await api.post<{ items: Pick[] }>("/ask/records", { query });
      setHits(res.items);
    } catch (err) {
      setError(errorMessage(err, "Search failed. Try again."));
    } finally {
      setBusy(false);
    }
  };
  const showRecent = !text.trim() && !busy && !!recent?.length;
  const remove = (item: Pick) =>
    setPicked(picked.filter((p) => key(p) !== key(item)));
  return (
    <Dialog
      open
      title="Choose records"
      onClose={close}
      description={`Choose up to ${limit} items. Searching stays in Multies. Only excerpts from these records go to the model when you send your question.`}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!picked.length}
            onClick={() => save(picked)}
            data-testid="accept-records"
          >
            {picked.length
              ? `Use ${picked.length} ${picked.length === 1 ? "record" : "records"}`
              : "Use selection"}
          </Button>
        </>
      }
    >
      <div className="min-w-0 space-y-3">
        <div className="flex items-center gap-2">
          <Input
            type="search"
            className="min-w-0 flex-1"
            placeholder="Search by keyword"
            aria-label="Find records"
            value={text}
            disabled={busy}
            maxLength={200}
            onChange={(e) => {
              setText(e.target.value);
              setHits(null);
              setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void search();
              }
            }}
          />
          <Button
            variant="secondary"
            onClick={() => void search()}
            loading={busy}
            disabled={text.trim().length < 3 || busy}
          >
            Search
          </Button>
        </div>
        {picked.length > 0 && (
          <div
            className="flex max-h-32 flex-wrap gap-1 overflow-y-auto"
            aria-label="Selected records"
          >
            {picked.map((item) => (
              <button
                type="button"
                key={key(item)}
                onClick={() => remove(item)}
                aria-label={`Remove ${item.title}`}
                className="inline-flex min-h-10 max-w-full items-center gap-2 rounded-lg bg-brand-soft px-2 text-left text-xs text-brand-hover"
              >
                <span className="truncate">{item.title}</span>
                <span aria-hidden>×</span>
              </button>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <p role="status" className="text-xs text-muted">
          {picked.length >= limit
            ? "Selection full. Remove an item to choose another."
            : busy
              ? "Searching Multies…"
              : hits?.length === 0
                ? "No matches. Try another keyword."
                : hits
                  ? `${hits.length} ${hits.length === 1 ? "result" : "results"} · ${picked.length} of ${limit} selected`
                  : "Enter at least three characters. Keep your selection across searches."}
        </p>
        {showRecent && (
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
            <span className="font-medium text-fg">From your last answer</span>
            {!picked.length && recent.length <= limit && (
              <Button size="sm" variant="ghost" onClick={() => setPicked(recent)}>
                Select all {recent.length}
              </Button>
            )}
          </div>
        )}
        <div className="max-h-[37dvh] divide-y divide-line overflow-y-auto">
          {(showRecent ? recent : hits)?.map((item) => {
            const checked = picked.some((p) => key(item) === key(p));
            return (
              <label
                key={key(item)}
                className="flex min-h-12 cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-hover has-[:disabled]:opacity-50"
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-brand"
                  checked={checked}
                  disabled={!checked && picked.length >= limit}
                  onChange={() =>
                    checked ? remove(item) : setPicked([...picked, item])
                  }
                />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-sm font-medium text-fg">
                    {item.title}
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {item.type}
                    {item.subtitle ? " · " + item.subtitle : ""}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </div>
    </Dialog>
  );
}
