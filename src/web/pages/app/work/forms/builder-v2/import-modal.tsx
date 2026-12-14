/**
 * Multi-format Form Import Modal for Forms Engine v2.
 * Supports Typeform JSON, Tally JSON, Markdown/CSV, and PDF/Image OCR Text via POST /api/forms/import,
 * previews warnings and the "Imported draft, review before publishing" notice, and loads the
 * parsed FormDefinitionV2 into the studio.
 */
import { useRef, useState } from "react";
import type { FormDefinitionV2 } from "@/shared/form-engine-v2";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Textarea } from "@/web/components/ui/input";
import { Badge } from "@/web/components/ui/misc";
import { IconCheckCircle, IconFileUp, IconUpload, IconWarning } from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

type ImportTabId = "typeform_json" | "tally_json" | "markdown_csv" | "pdf_image_draft";

interface ImportApiResponse {
  definition: FormDefinitionV2;
  sourceFormat: string;
  warnings: string[];
  reviewNotice?: string;
}

const IMPORT_TABS: Array<{
  id: ImportTabId;
  label: string;
  accept: string;
  placeholder: string;
  hint: string;
}> = [
  {
    id: "typeform_json",
    label: "Typeform JSON",
    accept: ".json,application/json",
    placeholder: '{"title": "Customer Feedback", "fields": [{"type": "short_text", "title": "Your name"}]}',
    hint: "Paste a Typeform API form JSON export or upload a .json file.",
  },
  {
    id: "tally_json",
    label: "Tally JSON",
    accept: ".json,application/json",
    placeholder: '{"name": "Onboarding", "blocks": [{"type": "INPUT_TEXT", "payload": {"title": "Company"}}]}',
    hint: "Paste a Tally form JSON definition including blocks and conditional logic.",
  },
  {
    id: "markdown_csv",
    label: "Markdown / CSV",
    accept: ".md,.csv,.txt,text/markdown,text/csv,text/plain",
    placeholder: "# Contact Request\n- Your name* (text)\n- Email* (email)\n- Plan (select: Starter, Team, Scale)",
    hint: "Paste Markdown questions or a CSV table with label, type, required, and options columns.",
  },
  {
    id: "pdf_image_draft",
    label: "PDF / Image OCR Text",
    accept: ".txt,.md,text/plain",
    placeholder: "Paste OCR-extracted text from a PDF or scanned paper form...",
    hint: "Converts OCR text lines into draft blocks for review before publishing.",
  },
];

export function ImportFormV2Modal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: (def: FormDefinitionV2, meta: { warnings: string[]; reviewNotice?: string }) => void;
}) {
  const [tab, setTab] = useState<ImportTabId>("typeform_json");
  const [markdownSubFormat, setMarkdownSubFormat] = useState<"markdown" | "csv">("markdown");
  const [titleOverride, setTitleOverride] = useState("");
  const [payloadText, setPayloadText] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportApiResponse | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const activeTab = IMPORT_TABS.find((t) => t.id === tab) ?? IMPORT_TABS[0];

  const resolveApiFormat = (): string => {
    if (tab === "markdown_csv") return markdownSubFormat;
    return tab;
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1_000_000) {
      showError(new Error("File is too large. Keep imports under 1 MB."));
      return;
    }
    const text = await file.text();
    setPayloadText(text);
    if (tab === "markdown_csv" && file.name.toLowerCase().endsWith(".csv")) {
      setMarkdownSubFormat("csv");
    }
    setPreview(null);
  };

  const runPreview = async () => {
    if (!payloadText.trim()) return;
    setBusy(true);
    try {
      const res = await api.post<ImportApiResponse>("/forms/import", {
        format: resolveApiFormat(),
        payload: payloadText,
        title: titleOverride.trim() || undefined,
        create: false,
      });
      setPreview(res);
    } catch (err) {
      showError(err as Error);
    } finally {
      setBusy(false);
    }
  };

  const handleApply = () => {
    if (!preview) return;
    onImported(preview.definition, {
      warnings: preview.warnings,
      reviewNotice: preview.reviewNotice,
    });
    setPreview(null);
    setPayloadText("");
    setTitleOverride("");
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Import form into Studio"
      description="Convert Typeform, Tally, Markdown, CSV, or OCR text into a Forms v2 draft."
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {!preview ? (
            <Button onClick={() => void runPreview()} loading={busy} disabled={!payloadText.trim()} data-testid="import-parse-btn">
              <IconUpload className="h-4 w-4" />
              Parse & preview
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setPreview(null)}>
                Edit source
              </Button>
              <Button onClick={handleApply} data-testid="import-apply-btn">
                Load into studio
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-4" data-testid="import-form-v2-modal">
        {/* Source Format Tabs */}
        <div role="tablist" aria-label="Import source format" className="flex flex-wrap gap-1 border-b border-line pb-2">
          {IMPORT_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => {
                setTab(t.id);
                setPreview(null);
              }}
              className={cn(
                "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                tab === t.id ? "bg-brand text-brand-fg" : "bg-fill text-muted hover:text-fg",
              )}
              data-testid={`import-tab-${t.id}`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === "markdown_csv" && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted">Parser mode:</span>
            <button
              type="button"
              onClick={() => setMarkdownSubFormat("markdown")}
              className={cn(
                "rounded-md border px-2.5 py-1 font-medium",
                markdownSubFormat === "markdown" ? "border-brand bg-brand-soft text-fg" : "border-line text-muted",
              )}
            >
              Markdown
            </button>
            <button
              type="button"
              onClick={() => setMarkdownSubFormat("csv")}
              className={cn(
                "rounded-md border px-2.5 py-1 font-medium",
                markdownSubFormat === "csv" ? "border-brand bg-brand-soft text-fg" : "border-line text-muted",
              )}
            >
              CSV
            </button>
          </div>
        )}

        {!preview ? (
          <div className="space-y-3">
            <Field label="Optional title override">
              {(fp) => (
                <Input
                  {...fp}
                  value={titleOverride}
                  onChange={(e) => setTitleOverride(e.target.value)}
                  placeholder="Keep imported title if empty"
                />
              )}
            </Field>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">{activeTab.hint}</span>
              <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>
                <IconFileUp className="h-3.5 w-3.5" />
                Upload file
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept={activeTab.accept}
                className="sr-only"
                onChange={(e) => {
                  void handleFileUpload(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </div>

            <Field label="Source content">
              {(fp) => (
                <Textarea
                  {...fp}
                  rows={8}
                  value={payloadText}
                  onChange={(e) => setPayloadText(e.target.value)}
                  placeholder={activeTab.placeholder}
                  className="font-mono text-xs"
                  data-testid="import-payload-input"
                />
              )}
            </Field>
          </div>
        ) : (
          <div className="space-y-3" data-testid="import-preview">
            {(preview.reviewNotice || tab === "pdf_image_draft") && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-xs text-warn"
                data-testid="import-review-banner"
              >
                <IconWarning className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{preview.reviewNotice || "Imported draft, review before publishing"}</span>
              </div>
            )}

            <div className="rounded-xl border border-line bg-surface p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <IconCheckCircle className="h-4 w-4 text-ok" />
                  <span className="text-sm font-semibold">{preview.definition.title}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Badge tone="brand">{preview.definition.blocks.length} blocks</Badge>
                  <Badge tone="neutral">{preview.definition.logic.length} rules</Badge>
                  <Badge tone="neutral">{preview.sourceFormat}</Badge>
                </div>
              </div>
              <ul className="mt-3 max-h-44 space-y-1 overflow-y-auto text-xs text-muted">
                {preview.definition.blocks.map((b, idx) => (
                  <li key={b.id} className="flex items-center justify-between gap-2 border-b border-line/60 py-1 last:border-0">
                    <span className="truncate text-fg">
                      {idx + 1}. {b.label || b.id}
                    </span>
                    <code className="shrink-0 text-[11px] text-subtle">{b.type}</code>
                  </li>
                ))}
              </ul>
            </div>

            {preview.warnings.length > 0 && (
              <div className="rounded-xl border border-warn/30 bg-warn-soft/60 p-3 text-xs text-warn" data-testid="import-warnings">
                <div className="font-semibold">Import warnings ({preview.warnings.length})</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {preview.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
