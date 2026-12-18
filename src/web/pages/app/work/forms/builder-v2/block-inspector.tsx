/**
 * Calm 300px Right Inspector for the 3-Pane Spatial Form Studio.
 * 4 clean underline tabs: Question | Design | Comments | A11y.
 * Zero nested bordered card boxes, zero eyebrow kickers, DES1 semantic tokens only.
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  checkThemeContrast,
  FORM_V2_BLOCK_TYPES,
  isInputBlock,
  suggestAccessibleTextColor,
  type FormBlockType,
  type FormBlockV2,
  type FormDefinitionV2,
  type FormLayoutMode,
  type MotionPreset,
  type ThemePreset,
  type ThemeV2,
  type VisualSurfaceMode,
} from "@/shared/form-engine-v2";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { handleTabKeys } from "@/web/lib/tab-keys";
import { cn } from "@/web/lib/cn";
import { Button } from "@/web/components/ui/button";
import { Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Skeleton, Switch } from "@/web/components/ui/misc";
import {
  IconCheck,
  IconCheckCircle,
  IconGlobe,
  IconImage,
  IconMessageCircle,
  IconPalette,
  IconRefresh,
  IconSliders,
  IconSparkle,
  IconTrash,
  IconWarning,
} from "@/web/components/ui/icon";
import { BLOCK_CATALOG_MAP } from "./block-picker";
import { CuratedMediaPickerModal } from "./media-picker-modal";

export type InspectorTab = "question" | "design" | "comments" | "a11y";

interface BrandKitItem {
  id: string;
  name: string;
  sourceUrl: string | null;
  logoUrl: string | null;
  primaryColor: string;
  bgColor: string;
  cardColor: string;
  textColor: string;
  fontFamily: string;
  buttonStyle: string;
  isDefault?: boolean;
}

interface BlockCommentItem {
  id: string;
  blockId: string;
  authorName: string;
  body: string;
  resolved: boolean;
  createdAt: string;
}

interface A11yIssueItem {
  code: string;
  severity: "error" | "warning";
  message: string;
  blockId?: string;
}

interface A11yAuditPayload {
  score: number;
  issues: A11yIssueItem[];
  contrast: {
    ok: boolean;
    textOnCard: number;
    accentTextOnAccent: number;
    warnings: string[];
  };
  suggestedPalette: {
    backgroundColor: string;
    cardColor: string;
    textColor: string;
    accentColor: string;
    accentTextColor: string;
  };
}

const MEDIA_LAYOUTS: Array<{
  id: NonNullable<FormBlockV2["mediaLayout"]>;
  label: string;
}> = [
  { id: "inline", label: "Inline" },
  { id: "split_left", label: "Split Left" },
  { id: "split_right", label: "Split Right" },
  { id: "backdrop", label: "Backdrop" },
  { id: "stack", label: "Stack" },
  { id: "wallpaper", label: "Wallpaper" },
];

const FOCAL_POINTS: Array<{ value: string; label: string }> = [
  { value: "center", label: "Center" },
  { value: "top", label: "Top" },
  { value: "bottom", label: "Bottom" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
];

const THEME_PRESETS: Array<{
  id: string;
  preset: ThemePreset;
  label: string;
  defaults: Partial<ThemeV2>;
}> = [
  {
    id: "warm_alabaster",
    preset: "swiss_sans",
    label: "Warm Alabaster",
    defaults: {
      backgroundColor: "#faf9f6",
      cardColor: "#ffffff",
      textColor: "#141518",
      accentColor: "#2563eb",
      accentTextColor: "#ffffff",
      borderRadiusPx: 12,
      fontFamily: "Inter, system-ui, -apple-system, sans-serif",
    },
  },
  {
    id: "swiss_sans",
    preset: "swiss_sans",
    label: "Swiss Sans",
    defaults: {
      backgroundColor: "#f8fafc",
      cardColor: "#ffffff",
      textColor: "#111827",
      accentColor: "#2563eb",
      accentTextColor: "#ffffff",
      borderRadiusPx: 10,
      fontFamily: "Inter, system-ui, -apple-system, sans-serif",
    },
  },
  {
    id: "editorial_serif",
    preset: "editorial_serif",
    label: "Editorial Serif",
    defaults: {
      backgroundColor: "#faf7f2",
      cardColor: "#ffffff",
      textColor: "#1c1917",
      accentColor: "#9a3412",
      accentTextColor: "#ffffff",
      borderRadiusPx: 6,
      fontFamily: "Georgia, 'Iowan Old Style', serif",
    },
  },
  {
    id: "obsidian",
    preset: "swiss_sans",
    label: "Obsidian Cinema",
    defaults: {
      backgroundColor: "#141518",
      cardColor: "#1f2024",
      textColor: "#fafafa",
      accentColor: "#f59e0b",
      accentTextColor: "#111827",
      borderRadiusPx: 10,
      fontFamily: "Inter, system-ui, sans-serif",
    },
  },
  {
    id: "botanical",
    preset: "editorial_serif",
    label: "Botanical",
    defaults: {
      backgroundColor: "#f2f7f4",
      cardColor: "#ffffff",
      textColor: "#14261c",
      accentColor: "#166534",
      accentTextColor: "#ffffff",
      borderRadiusPx: 8,
      fontFamily: "Georgia, 'Iowan Old Style', serif",
    },
  },
  {
    id: "optical_display",
    preset: "optical_display",
    label: "Optical",
    defaults: {
      backgroundColor: "#f4f2ff",
      cardColor: "#ffffff",
      textColor: "#1e1b4b",
      accentColor: "#6d28d9",
      accentTextColor: "#ffffff",
      borderRadiusPx: 16,
      fontFamily: "'SF Pro Display', 'Trebuchet MS', Inter, sans-serif",
    },
  },
];

const FONT_STACKS: Array<{ label: string; value: string }> = [
  { label: "Preset default", value: "" },
  { label: "Inter / System Sans", value: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
  { label: "Editorial Serif", value: "Georgia, 'Iowan Old Style', 'Palatino Linotype', serif" },
  { label: "Geometric Display", value: "'SF Pro Display', 'Trebuchet MS', Inter, sans-serif" },
  { label: "Technical Mono", value: "ui-monospace, SFMono-Regular, Menlo, monospace" },
];

const OPTION_TYPES: ReadonlySet<FormBlockType> = new Set([
  "select",
  "multiselect",
  "picture_choice",
  "ranking",
]);

function CompactColorRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-xs">
      <span className="text-muted">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#111827"}
          onChange={(e) => onChange(e.target.value)}
          aria-label={`${label} color`}
          className="h-6 w-6 cursor-pointer rounded border border-line bg-transparent p-0.5"
        />
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={`${label} hex`}
          className="h-7 w-24 font-mono text-[11px]"
        />
      </div>
    </label>
  );
}

function SectionHeading({ children }: { children: string }) {
  return <h3 className="text-xs font-semibold text-fg">{children}</h3>;
}

export function BlockInspector({
  formId,
  definition,
  selectedBlockId,
  activeTab,
  onTabChange,
  onSelectBlock,
  onDefinitionChange,
}: {
  formId: string;
  definition: FormDefinitionV2;
  selectedBlockId: string | null;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onSelectBlock: (blockId: string | null) => void;
  onDefinitionChange: (next: FormDefinitionV2) => void;
}) {
  const qc = useQueryClient();

  const selectedBlock = useMemo(
    () => definition.blocks.find((b) => b.id === selectedBlockId) ?? definition.blocks[0] ?? null,
    [definition.blocks, selectedBlockId],
  );

  // Media picker modal target: either selected block media or form cover
  const [mediaPickerTarget, setMediaPickerTarget] = useState<"block" | "cover" | null>(null);

  // Brand kit extractor state
  const [brandUrl, setBrandUrl] = useState("");
  const [saveExtractedKit, setSaveExtractedKit] = useState(true);
  const [extractingBrand, setExtractingBrand] = useState(false);

  // Comments state
  const [commentFilter, setCommentFilter] = useState<"block" | "all">("block");
  const [commentDraft, setCommentDraft] = useState("");
  const [postingComment, setPostingComment] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const brandKitsQuery = useQuery({
    queryKey: ["forms-v2-brand-kits"],
    enabled: activeTab === "design",
    queryFn: () => api.get<{ items: BrandKitItem[] }>("/forms/v2/brand-kits"),
  });

  const commentsQuery = useQuery({
    queryKey: ["forms-v2-comments", formId],
    enabled: Boolean(formId) && activeTab === "comments",
    queryFn: () => api.get<{ items: BlockCommentItem[] }>(`/forms/${encodeURIComponent(formId)}/v2/comments`),
  });

  const a11yQuery = useQuery({
    queryKey: ["forms-v2-a11y", formId, definition.theme, definition.blocks.length],
    enabled: Boolean(formId) && (activeTab === "design" || activeTab === "a11y"),
    queryFn: () => api.get<A11yAuditPayload>(`/forms/${encodeURIComponent(formId)}/v2/accessibility`),
  });

  const contrast = useMemo(() => checkThemeContrast(definition.theme), [definition.theme]);

  const patchSelectedBlock = (patch: Partial<FormBlockV2>) => {
    if (!selectedBlock) return;
    onDefinitionChange({
      ...definition,
      blocks: definition.blocks.map((b) => (b.id === selectedBlock.id ? { ...b, ...patch } : b)),
    });
  };

  const patchTheme = (patch: Partial<ThemeV2>) => {
    onDefinitionChange({
      ...definition,
      theme: { ...definition.theme, ...patch },
    });
  };

  const patchSettings = (patch: Partial<FormDefinitionV2["settings"]>) => {
    onDefinitionChange({
      ...definition,
      settings: { ...definition.settings, ...patch },
    });
  };

  const applyBrandKit = (kit: {
    name?: string;
    logoUrl?: string | null;
    primaryColor: string;
    bgColor: string;
    cardColor: string;
    textColor: string;
    fontFamily?: string;
  }) => {
    const accentTextColor = suggestAccessibleTextColor(kit.primaryColor);
    const textColor = kit.textColor || suggestAccessibleTextColor(kit.cardColor);
    patchTheme({
      backgroundColor: kit.bgColor,
      cardColor: kit.cardColor,
      textColor,
      accentColor: kit.primaryColor,
      accentTextColor,
      ...(kit.fontFamily ? { fontFamily: kit.fontFamily } : {}),
      ...(kit.logoUrl ? { logoUrl: kit.logoUrl } : {}),
    });
    toast.success(kit.name ? `Applied ${kit.name} brand kit` : "Applied brand kit");
  };

  const handleExtractBrandKit = async () => {
    const raw = brandUrl.trim();
    if (!raw) return;
    const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    setExtractingBrand(true);
    try {
      const res = await api.post<{ draft: BrandKitItem; brandKit?: BrandKitItem }>(
        "/forms/v2/brand-kits/extract",
        {
          url: normalized,
          save: saveExtractedKit,
        },
      );
      const kit = res.brandKit ?? res.draft;
      applyBrandKit(kit);
      setBrandUrl("");
      if (saveExtractedKit) {
        void qc.invalidateQueries({ queryKey: ["forms-v2-brand-kits"] });
      }
    } catch (err) {
      showError(err as Error);
    } finally {
      setExtractingBrand(false);
    }
  };

  const handleDeleteBrandKit = async (kitId: string) => {
    try {
      await api.del(`/forms/v2/brand-kits/${encodeURIComponent(kitId)}`);
      toast.success("Brand kit removed");
      void qc.invalidateQueries({ queryKey: ["forms-v2-brand-kits"] });
    } catch (err) {
      showError(err as Error);
    }
  };

  const handleAddComment = async () => {
    const body = commentDraft.trim();
    const targetBlockId = selectedBlock?.id ?? definition.blocks[0]?.id ?? "form";
    if (!body || !formId) return;
    setPostingComment(true);
    try {
      await api.post(`/forms/${encodeURIComponent(formId)}/v2/comments`, {
        blockId: targetBlockId,
        body,
      });
      setCommentDraft("");
      toast.success("Comment added");
      void qc.invalidateQueries({ queryKey: ["forms-v2-comments", formId] });
    } catch (err) {
      showError(err as Error);
    } finally {
      setPostingComment(false);
    }
  };

  const handleToggleCommentResolved = async (c: BlockCommentItem) => {
    try {
      await api.patch(`/forms/${encodeURIComponent(formId)}/v2/comments/${encodeURIComponent(c.id)}`, {
        resolved: !c.resolved,
      });
      void qc.invalidateQueries({ queryKey: ["forms-v2-comments", formId] });
    } catch (err) {
      showError(err as Error);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    try {
      await api.del(`/forms/${encodeURIComponent(formId)}/v2/comments/${encodeURIComponent(commentId)}`);
      void qc.invalidateQueries({ queryKey: ["forms-v2-comments", formId] });
    } catch (err) {
      showError(err as Error);
    }
  };

  const handleApplyAccessiblePalette = () => {
    const suggested = a11yQuery.data?.suggestedPalette;
    if (suggested) {
      patchTheme({
        backgroundColor: suggested.backgroundColor,
        cardColor: suggested.cardColor,
        textColor: suggested.textColor,
        accentColor: suggested.accentColor,
        accentTextColor: suggested.accentTextColor,
      });
    } else {
      patchTheme({
        textColor: suggestAccessibleTextColor(definition.theme.cardColor),
        accentTextColor: suggestAccessibleTextColor(definition.theme.accentColor),
      });
    }
    toast.success("Accessible WCAG 2.2 AA palette applied");
    void qc.invalidateQueries({ queryKey: ["forms-v2-a11y", formId] });
  };

  const filteredComments = useMemo(() => {
    const list = commentsQuery.data?.items ?? [];
    if (commentFilter === "all" || !selectedBlock) return list;
    return list.filter((c) => c.blockId === selectedBlock.id);
  }, [commentsQuery.data?.items, commentFilter, selectedBlock]);

  const blockLabelById = useMemo(
    () => new Map(definition.blocks.map((b) => [b.id, b.label || b.id])),
    [definition.blocks],
  );

  const tabs: Array<{ id: InspectorTab; label: string; srSuffix?: string; icon: typeof IconSliders }> = [
    { id: "question", label: "Question", icon: IconSliders },
    { id: "design", label: "Design", srSuffix: " (Cinema Theme)", icon: IconPalette },
    { id: "comments", label: "Comments", icon: IconMessageCircle },
  ];

  const effectiveTab: InspectorTab = activeTab === "a11y" ? "design" : activeTab;

  return (
    <aside
      className="flex h-full w-full flex-col border-l border-line/80 bg-[var(--studio-rail)] lg:w-[292px] lg:shrink-0"
      aria-label="Form studio inspector"
      data-testid="studio-right-inspector"
    >
      {/* 3 Calm Underline Tabs (WCAG 2.2 AA Contrast lives cleanly inside Design) */}
      <div
        role="tablist"
        data-tab-style="underline"
        aria-label="Inspector sections"
        onKeyDown={handleTabKeys}
        className="grid shrink-0 grid-cols-3 border-b border-line/80 bg-[var(--studio-rail)] px-2"
      >
        {tabs.map((t) => {
          const active = effectiveTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => onTabChange(t.id)}
              className={cn(
                "relative py-2.5 text-center text-xs font-medium transition-colors",
                active ? "text-fg" : "text-muted hover:text-fg",
              )}
              data-testid={`inspector-tab-${t.id}`}
            >
              <span>{t.label}</span>
              {t.srSuffix && <span className="sr-only">{t.srSuffix}</span>}
              {active && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-brand" />}
            </button>
          );
        })}
      </div>

      {/* Scrollable Inspector Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {/* Keep the question editable when the inspector replaces the canvas on phones. */}
        {effectiveTab === "question" && (
          <div className="space-y-5" data-testid="inspector-panel-question">
            {!selectedBlock ? (
              <p className="py-8 text-center text-xs text-muted">
                Select a block on the canvas or in the outline to configure it.
              </p>
            ) : (
              <>
                <div className="space-y-3.5">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-muted">{isInputBlock(selectedBlock.type) ? "Question text" : "Block text"}</span>
                    <Textarea rows={2} value={selectedBlock.label ?? ""} data-testid="inspector-question-text"
                      onChange={e => patchSelectedBlock({ label: e.target.value })}
                      className="min-h-16 bg-surface text-sm max-sm:text-base"
                      placeholder={BLOCK_CATALOG_MAP[selectedBlock.type].label} />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-muted">{isInputBlock(selectedBlock.type) ? "Question type" : "Block type"}</span>
                    <Select
                      value={selectedBlock.type}
                      onChange={(e) => patchSelectedBlock({ type: e.target.value as FormBlockType })}
                      className="h-8 bg-surface text-xs"
                      data-testid="inspector-block-type"
                    >
                      {FORM_V2_BLOCK_TYPES.filter((t) => isInputBlock(t) === isInputBlock(selectedBlock.type)).map((t) => (
                        <option key={t} value={t}>
                          {BLOCK_CATALOG_MAP[t].label}
                        </option>
                      ))}
                    </Select>
                  </label>

                  {isInputBlock(selectedBlock.type) && <div className="flex items-center justify-between pt-0.5">
                    <span className="text-xs font-medium text-fg">Required</span>
                    <Switch
                      checked={Boolean(selectedBlock.required)}
                      onChange={(required) => patchSelectedBlock({ required })}
                      label="Required field"
                      testId="inspector-required-toggle"
                    />
                  </div>}
                </div>

                {/* Granular Validations by Block Type */}
                <div className="space-y-3 border-t border-line pt-4">
                  <SectionHeading>Validation & rules</SectionHeading>

                  {selectedBlock.type === "email" && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-xs font-medium text-fg">Work email only</div>
                          <div className="text-[11px] text-muted">Blocks Gmail, Yahoo, and free domains</div>
                        </div>
                        <Switch
                          checked={Boolean(selectedBlock.blockFreeEmails)}
                          onChange={(blockFreeEmails) => patchSelectedBlock({ blockFreeEmails })}
                          label="Block free email providers"
                          testId="inspector-block-free-emails"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-xs font-medium text-fg">Email OTP check</div>
                          <div className="text-[11px] text-muted">Verify with 6-digit code before submit</div>
                        </div>
                        <Switch
                          checked={Boolean(selectedBlock.verifyOtp)}
                          onChange={(verifyOtp) => patchSelectedBlock({ verifyOtp })}
                          label="Require email OTP verification"
                        />
                      </div>
                    </div>
                  )}

                  {selectedBlock.type === "date" && (
                    <div className="space-y-2.5">
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-muted">Date rule</span>
                        <Select
                          value={selectedBlock.dateRule ?? "any"}
                          onChange={(e) =>
                            patchSelectedBlock({
                              dateRule: e.target.value as NonNullable<FormBlockV2["dateRule"]>,
                            })
                          }
                          className="h-8 text-xs"
                          data-testid="inspector-date-rule"
                        >
                          <option value="any">Any date</option>
                          <option value="future_only">Future dates only</option>
                          <option value="past_only">Past dates only</option>
                          <option value="weekdays_only">Weekdays only (Mon to Fri)</option>
                          <option value="specific_dates">Specific allowed dates</option>
                        </Select>
                      </label>
                      {selectedBlock.dateRule === "specific_dates" && (
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-muted">
                            Allowed dates (YYYY-MM-DD, comma separated)
                          </span>
                          <Textarea
                            rows={2}
                            value={(selectedBlock.enabledDates ?? []).join(", ")}
                            onChange={(e) =>
                              patchSelectedBlock({
                                enabledDates: e.target.value
                                  .split(",")
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              })
                            }
                            placeholder="2026-06-15, 2026-06-16"
                            className="font-mono text-xs"
                          />
                        </label>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Min date</span>
                          <Input
                            type="date"
                            value={selectedBlock.minDate ?? ""}
                            onChange={(e) => patchSelectedBlock({ minDate: e.target.value || undefined })}
                            className="h-8 text-xs"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Max date</span>
                          <Input
                            type="date"
                            value={selectedBlock.maxDate ?? ""}
                            onChange={(e) => patchSelectedBlock({ maxDate: e.target.value || undefined })}
                            className="h-8 text-xs"
                          />
                        </label>
                      </div>
                    </div>
                  )}

                  {(selectedBlock.type === "number" || selectedBlock.type === "currency") && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Prefix</span>
                          <Input
                            value={selectedBlock.numberPrefix ?? ""}
                            onChange={(e) => patchSelectedBlock({ numberPrefix: e.target.value || undefined })}
                            placeholder="$ or #"
                            className="h-8 text-xs"
                            data-testid="inspector-number-prefix"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Suffix</span>
                          <Input
                            value={selectedBlock.numberSuffix ?? ""}
                            onChange={(e) => patchSelectedBlock({ numberSuffix: e.target.value || undefined })}
                            placeholder="% or kg"
                            className="h-8 text-xs"
                            data-testid="inspector-number-suffix"
                          />
                        </label>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Min</span>
                          <Input
                            type="number"
                            value={selectedBlock.min ?? ""}
                            onChange={(e) =>
                              patchSelectedBlock({ min: e.target.value === "" ? undefined : Number(e.target.value) })
                            }
                            className="h-8 text-xs tabular-nums"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Max</span>
                          <Input
                            type="number"
                            value={selectedBlock.max ?? ""}
                            onChange={(e) =>
                              patchSelectedBlock({ max: e.target.value === "" ? undefined : Number(e.target.value) })
                            }
                            className="h-8 text-xs tabular-nums"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Decimals</span>
                          <Input
                            type="number"
                            min={0}
                            max={6}
                            value={selectedBlock.numberDecimals ?? ""}
                            onChange={(e) =>
                              patchSelectedBlock({
                                numberDecimals:
                                  e.target.value === "" ? undefined : Math.max(0, Math.min(6, Math.trunc(Number(e.target.value)))),
                              })
                            }
                            className="h-8 text-xs tabular-nums"
                          />
                        </label>
                      </div>
                      {selectedBlock.type === "currency" && (
                        <label className="block space-y-1">
                          <span className="text-[11px] text-muted">Currency code</span>
                          <Input
                            value={selectedBlock.currency ?? "AUD"}
                            onChange={(e) => patchSelectedBlock({ currency: e.target.value.toUpperCase().slice(0, 3) })}
                            className="h-8 font-mono text-xs uppercase"
                          />
                        </label>
                      )}
                    </div>
                  )}

                  {(selectedBlock.type === "text" || selectedBlock.type === "textarea") && (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="text-[11px] text-muted">Min length</span>
                        <Input
                          type="number"
                          min={0}
                          value={selectedBlock.minLength ?? ""}
                          onChange={(e) =>
                            patchSelectedBlock({
                              minLength: e.target.value === "" ? undefined : Math.max(0, Math.trunc(Number(e.target.value))),
                            })
                          }
                          className="h-8 text-xs tabular-nums"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-muted">Max length</span>
                        <Input
                          type="number"
                          min={1}
                          value={selectedBlock.maxLength ?? ""}
                          onChange={(e) =>
                            patchSelectedBlock({
                              maxLength: e.target.value === "" ? undefined : Math.max(1, Math.trunc(Number(e.target.value))),
                            })
                          }
                          className="h-8 text-xs tabular-nums"
                        />
                      </label>
                    </div>
                  )}

                  {OPTION_TYPES.has(selectedBlock.type) && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-fg">Allow "Other" option</span>
                        <Switch
                          checked={Boolean(selectedBlock.allowOther)}
                          onChange={(allowOther) => patchSelectedBlock({ allowOther })}
                          label="Allow Other choice"
                        />
                      </div>
                      {selectedBlock.allowOther && (
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-fg">Require text for "Other"</span>
                          <Switch
                            checked={Boolean(selectedBlock.requireOtherText)}
                            onChange={(requireOtherText) => patchSelectedBlock({ requireOtherText })}
                            label="Require text when Other is chosen"
                            testId="inspector-require-other-text"
                          />
                        </div>
                      )}
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-fg">Randomize option order</span>
                        <Switch
                          checked={Boolean(selectedBlock.randomizeOptions)}
                          onChange={(randomizeOptions) => patchSelectedBlock({ randomizeOptions })}
                          label="Randomize options"
                        />
                      </div>
                      {selectedBlock.type === "multiselect" && (
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-1">
                            <span className="text-[11px] text-muted">Min picks</span>
                            <Input
                              type="number"
                              min={0}
                              value={selectedBlock.minSelections ?? ""}
                              onChange={(e) =>
                                patchSelectedBlock({
                                  minSelections: e.target.value === "" ? undefined : Math.max(0, Math.trunc(Number(e.target.value))),
                                })
                              }
                              className="h-8 text-xs tabular-nums"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-[11px] text-muted">Max picks</span>
                            <Input
                              type="number"
                              min={1}
                              value={selectedBlock.maxSelections ?? ""}
                              onChange={(e) =>
                                patchSelectedBlock({
                                  maxSelections: e.target.value === "" ? undefined : Math.max(1, Math.trunc(Number(e.target.value))),
                                })
                              }
                              className="h-8 text-xs tabular-nums"
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  )}

                  {selectedBlock.type === "media_response" && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-fg">Allow video response</span>
                        <Switch
                          checked={selectedBlock.allowVideoAnswer !== false}
                          onChange={(allowVideoAnswer) => patchSelectedBlock({ allowVideoAnswer })}
                          label="Allow video answer"
                          testId="inspector-allow-video"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-fg">Allow audio response</span>
                        <Switch
                          checked={selectedBlock.allowAudioAnswer !== false}
                          onChange={(allowAudioAnswer) => patchSelectedBlock({ allowAudioAnswer })}
                          label="Allow audio answer"
                          testId="inspector-allow-audio"
                        />
                      </div>
                    </div>
                  )}

                  {selectedBlock.type === "payment" && (
                    <div className="space-y-2.5">
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-muted">Billing interval</span>
                        <Select
                          value={selectedBlock.paymentInterval ?? "once"}
                          onChange={(e) =>
                            patchSelectedBlock({
                              paymentInterval: e.target.value as "once" | "month" | "year",
                            })
                          }
                          className="h-8 text-xs"
                          data-testid="inspector-payment-interval"
                        >
                          <option value="once">One-time</option>
                          <option value="month">Monthly subscription</option>
                          <option value="year">Yearly subscription</option>
                        </Select>
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Amount (cents)</span>
                          <Input
                            type="number"
                            min={0}
                            value={selectedBlock.paymentAmountCents ?? 2500}
                            onChange={(e) =>
                              patchSelectedBlock({
                                paymentAmountCents: Math.max(0, Math.trunc(Number(e.target.value) || 0)),
                              })
                            }
                            className="h-8 text-xs tabular-nums"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Currency</span>
                          <Input
                            value={selectedBlock.paymentCurrency ?? "AUD"}
                            onChange={(e) =>
                              patchSelectedBlock({ paymentCurrency: e.target.value.toUpperCase().slice(0, 3) })
                            }
                            className="h-8 font-mono text-xs uppercase"
                          />
                        </label>
                      </div>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted">Line item label</span>
                        <Input
                          value={selectedBlock.paymentLabel ?? ""}
                          onChange={(e) => patchSelectedBlock({ paymentLabel: e.target.value || undefined })}
                          placeholder="Order payment"
                          className="h-8 text-xs"
                        />
                      </label>
                    </div>
                  )}

                  {selectedBlock.type === "file" && (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Max files</span>
                          <Input
                            type="number"
                            min={1}
                            max={10}
                            value={selectedBlock.maxFiles ?? 3}
                            onChange={(e) => patchSelectedBlock({ maxFiles: Math.max(1, Number(e.target.value) || 1) })}
                            className="h-8 text-xs tabular-nums"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Max size (MB)</span>
                          <Input
                            type="number"
                            min={1}
                            max={100}
                            value={selectedBlock.maxFileMb ?? 10}
                            onChange={(e) => patchSelectedBlock({ maxFileMb: Math.max(1, Number(e.target.value) || 1) })}
                            className="h-8 text-xs tabular-nums"
                          />
                        </label>
                      </div>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted">Accepted file types</span>
                        <Input
                          value={selectedBlock.acceptedFileTypes ?? ""}
                          onChange={(e) => patchSelectedBlock({ acceptedFileTypes: e.target.value || undefined })}
                          placeholder=".pdf,.png,.jpg"
                          className="h-8 font-mono text-xs"
                        />
                      </label>
                    </div>
                  )}

                  {selectedBlock.type === "checkbox" && (
                    <div className="space-y-2">
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted">Consent channel</span>
                        <Select
                          value={selectedBlock.consentChannel ?? "all"}
                          onChange={(e) =>
                            patchSelectedBlock({
                              consentChannel: e.target.value as NonNullable<FormBlockV2["consentChannel"]>,
                            })
                          }
                          className="h-8 text-xs"
                        >
                          <option value="all">All channels</option>
                          <option value="email">Email</option>
                          <option value="whatsapp">WhatsApp</option>
                          <option value="sms">SMS</option>
                          <option value="call">Phone call</option>
                        </Select>
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted">Consent copy</span>
                        <Textarea
                          rows={2}
                          value={selectedBlock.consentText ?? ""}
                          onChange={(e) => patchSelectedBlock({ consentText: e.target.value || undefined })}
                          className="text-xs"
                        />
                      </label>
                    </div>
                  )}

                  {selectedBlock.type === "hidden" && (
                    <label className="block space-y-1">
                      <span className="text-[11px] text-muted">URL query key</span>
                      <Input
                        value={selectedBlock.hiddenKey ?? ""}
                        onChange={(e) => patchSelectedBlock({ hiddenKey: e.target.value.trim() || undefined })}
                        placeholder="utm_source"
                        className="h-8 font-mono text-xs"
                      />
                    </label>
                  )}

                  {selectedBlock.type === "calculated" && (
                    <div className="space-y-2">
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted">Target variable</span>
                        <Input
                          value={selectedBlock.variableName ?? "score"}
                          onChange={(e) => patchSelectedBlock({ variableName: e.target.value.trim() || "score" })}
                          className="h-8 font-mono text-xs"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted">Formula</span>
                        <Input
                          value={selectedBlock.formula ?? ""}
                          onChange={(e) => patchSelectedBlock({ formula: e.target.value })}
                          placeholder="score * 10"
                          className="h-8 font-mono text-xs"
                        />
                      </label>
                    </div>
                  )}

                  {selectedBlock.type === "scheduler" && (
                    <label className="block space-y-1">
                      <span className="text-[11px] text-muted">Booking page slug</span>
                      <Input
                        value={selectedBlock.bookingSlug ?? ""}
                        onChange={(e) => patchSelectedBlock({ bookingSlug: e.target.value.trim() || undefined })}
                        placeholder="intro-call-30m"
                        className="h-8 font-mono text-xs"
                      />
                    </label>
                  )}

                  {(selectedBlock.type === "welcome_screen" || selectedBlock.type === "end_screen") && (
                    <div className="space-y-2">
                      <label className="block space-y-1">
                        <span className="text-[11px] text-muted">Button label</span>
                        <Input
                          value={selectedBlock.buttonLabel ?? ""}
                          onChange={(e) => patchSelectedBlock({ buttonLabel: e.target.value || undefined })}
                          placeholder={selectedBlock.type === "welcome_screen" ? "Start" : "Continue"}
                          className="h-8 text-xs"
                        />
                      </label>
                      {selectedBlock.type === "end_screen" && (
                        <label className="block space-y-1">
                          <span className="text-[11px] text-muted">Redirect URL</span>
                          <Input
                            value={selectedBlock.redirectUrl ?? ""}
                            onChange={(e) => patchSelectedBlock({ redirectUrl: e.target.value.trim() || undefined })}
                            placeholder="https://example.com/thanks"
                            className="h-8 text-xs"
                          />
                        </label>
                      )}
                      {selectedBlock.type === "welcome_screen" && (
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-fg">Show time estimate</span>
                          <Switch
                            checked={selectedBlock.showTimeEstimate !== false}
                            onChange={(showTimeEstimate) => patchSelectedBlock({ showTimeEstimate })}
                            label="Show completion time estimate"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {selectedBlock.type === "ai_faq" && (
                    <label className="block space-y-1">
                      <span className="text-[11px] text-muted">Knowledge context</span>
                      <Textarea
                        rows={3}
                        value={selectedBlock.aiKnowledgeContext ?? ""}
                        onChange={(e) => patchSelectedBlock({ aiKnowledgeContext: e.target.value || undefined })}
                        placeholder="Paste pricing, timelines, or policies..."
                        className="text-xs"
                      />
                    </label>
                  )}

                  {selectedBlock.type === "ai_clarify" && (
                    <label className="block space-y-1">
                      <span className="text-[11px] text-muted">Clarification instructions</span>
                      <Textarea
                        rows={2}
                        value={selectedBlock.aiSystemPrompt ?? ""}
                        onChange={(e) => patchSelectedBlock({ aiSystemPrompt: e.target.value || undefined })}
                        placeholder="Ask about budget or timeline if brief..."
                        className="text-xs"
                      />
                    </label>
                  )}
                </div>

                {/* Per-Question 6 Media Layouts + Curated Media Picker */}
                <div className="space-y-3 border-t border-line pt-4">
                  <div className="flex items-center justify-between">
                    <SectionHeading>Question media</SectionHeading>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() => setMediaPickerTarget("block")}
                      data-testid="open-question-media-picker"
                    >
                      <IconImage className="h-3.5 w-3.5" />
                      Browse
                    </Button>
                  </div>

                  {selectedBlock.mediaUrl && (
                    <div className="relative overflow-hidden rounded-lg border border-line bg-fill">
                      <img
                        src={selectedBlock.mediaUrl}
                        alt={selectedBlock.mediaAlt || "Question media"}
                        className="h-24 w-full object-cover"
                        style={{
                          filter: `brightness(${selectedBlock.mediaBrightness ?? 1})`,
                          objectPosition: selectedBlock.mediaFocalPoint || "center",
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => patchSelectedBlock({ mediaUrl: undefined, mediaAlt: undefined })}
                        className="absolute right-1.5 top-1.5 rounded bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-black/80"
                      >
                        Remove
                      </button>
                    </div>
                  )}

                  <label className="block space-y-1">
                    <span className="text-[11px] text-muted">Media URL</span>
                    <Input
                      value={selectedBlock.mediaUrl ?? ""}
                      onChange={(e) => patchSelectedBlock({ mediaUrl: e.target.value.trim() || undefined })}
                      placeholder="https://... or browse collections"
                      className="h-8 text-xs"
                    />
                  </label>

                  {selectedBlock.mediaUrl && (
                    <>
                      <div className="space-y-1.5">
                        <span className="text-[11px] font-medium text-muted">Layout framing</span>
                        <div className="grid grid-cols-3 gap-1">
                          {MEDIA_LAYOUTS.map((m) => {
                            const active = (selectedBlock.mediaLayout ?? "inline") === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => patchSelectedBlock({ mediaLayout: m.id })}
                                className={cn(
                                  "rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors",
                                  active
                                    ? "border-brand bg-brand-soft/60 text-brand-hover"
                                    : "border-line text-muted hover:bg-hover hover:text-fg",
                                )}
                                data-testid={`media-layout-${m.id}`}
                              >
                                {m.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <label className="block space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-muted">Brightness</span>
                          <span className="tabular-nums text-fg">
                            {Math.round((selectedBlock.mediaBrightness ?? 1) * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.3}
                          max={1.3}
                          step={0.05}
                          value={selectedBlock.mediaBrightness ?? 1}
                          onChange={(e) => patchSelectedBlock({ mediaBrightness: Number(e.target.value) })}
                          className="w-full accent-brand"
                        />
                      </label>

                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Focal point</span>
                          <Select
                            value={selectedBlock.mediaFocalPoint ?? "center"}
                            onChange={(e) => patchSelectedBlock({ mediaFocalPoint: e.target.value })}
                            className="h-8 text-xs"
                          >
                            {FOCAL_POINTS.map((fp) => (
                              <option key={fp.value} value={fp.value}>
                                {fp.label}
                              </option>
                            ))}
                          </Select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-muted">Alt text</span>
                          <Input
                            value={selectedBlock.mediaAlt ?? ""}
                            onChange={(e) => patchSelectedBlock({ mediaAlt: e.target.value || undefined })}
                            placeholder="Describe image"
                            className="h-8 text-xs"
                          />
                        </label>
                      </div>
                    </>
                  )}
                </div>

                {/* Collapsible Advanced Disclosure (Placeholder & Recall Key) */}
                <div className="border-t border-line pt-3">
                  <button
                    type="button"
                    onClick={() => setAdvancedOpen((v) => !v)}
                    className="flex w-full items-center justify-between py-1 text-xs font-medium text-muted hover:text-fg"
                    aria-expanded={advancedOpen}
                  >
                    <span>Advanced</span>
                    <span className="text-[11px] text-subtle">{advancedOpen ? "Hide" : "Show"}</span>
                  </button>
                  {advancedOpen && (
                    <div className="mt-2.5 space-y-3">
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-muted">Placeholder</span>
                        <Input
                          value={selectedBlock.placeholder ?? ""}
                          onChange={(e) => patchSelectedBlock({ placeholder: e.target.value || undefined })}
                          placeholder="Type your answer..."
                          className="h-8 bg-surface text-xs"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[11px] font-medium text-muted">Recall reference key</span>
                        <Input
                          value={selectedBlock.ref ?? selectedBlock.id}
                          onChange={(e) =>
                            patchSelectedBlock({
                              ref: e.target.value.replace(/[^a-zA-Z0-9_-]/g, "") || selectedBlock.id,
                            })
                          }
                          className="h-8 bg-surface font-mono text-xs"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 2: DESIGN (Visual Theme Swatches, Brand Kit, Tokens & Integrated WCAG 2.2 AA Audit) */}
        {effectiveTab === "design" && (
          <div className="space-y-5" data-testid="inspector-panel-design">
            {/* Visual Theme Preset Swatch Cards */}
            <div className="space-y-2.5">
              <SectionHeading>Themes</SectionHeading>
              <div className="grid grid-cols-2 gap-2">
                {THEME_PRESETS.map((p) => {
                  const active =
                    definition.theme.backgroundColor === p.defaults.backgroundColor &&
                    definition.theme.accentColor === p.defaults.accentColor;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => patchTheme({ ...p.defaults, preset: p.preset })}
                      className={cn(
                        "group overflow-hidden rounded-xl border text-left transition-all",
                        active
                          ? "border-brand ring-2 ring-brand/20"
                          : "border-line/80 hover:border-line-strong",
                      )}
                    >
                      <div
                        className="flex h-12 flex-col justify-between p-2"
                        style={{ backgroundColor: p.defaults.backgroundColor }}
                      >
                        <div
                          className="flex items-center justify-between rounded-md px-1.5 py-1 shadow-2xs"
                          style={{ backgroundColor: p.defaults.cardColor }}
                        >
                          <span
                            className="text-[10px] font-semibold"
                            style={{ color: p.defaults.textColor, fontFamily: p.defaults.fontFamily }}
                          >
                            Aa
                          </span>
                          <span
                            className="h-2.5 w-6 rounded-full"
                            style={{ backgroundColor: p.defaults.accentColor }}
                          />
                        </div>
                      </div>
                      <div className="bg-surface px-2.5 py-1.5 text-[11.5px] font-medium text-fg">
                        {p.label}
                      </div>
                    </button>
                  );
                })}
              </div>

              <label className="block space-y-1 pt-1">
                <span className="text-[11px] font-medium text-muted">Font family</span>
                <Select
                  value={definition.theme.fontFamily ?? ""}
                  onChange={(e) => patchTheme({ fontFamily: e.target.value || undefined })}
                  className="h-8 bg-surface text-xs"
                >
                  {FONT_STACKS.map((f) => (
                    <option key={f.label} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </label>
            </div>

            {/* Auto Brand Kit Extractor (Included on all plans) */}
            <div className="space-y-2.5 border-t border-line pt-4">
              <div className="flex items-center justify-between">
                <SectionHeading>Brand Kit URL</SectionHeading>
                <span className="text-[11px] font-medium text-ok">Included</span>
              </div>
              <p className="text-[11.5px] leading-relaxed text-muted">
                Pull logo, palette, and font from any website URL.
              </p>
              <form
                className="flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleExtractBrandKit();
                }}
              >
                <Input
                  value={brandUrl}
                  onChange={(e) => setBrandUrl(e.target.value)}
                  placeholder="https://yourbrand.com"
                  className="h-8 flex-1 bg-surface text-xs"
                  data-testid="brand-kit-url-input"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="secondary"
                  loading={extractingBrand}
                  disabled={!brandUrl.trim()}
                  data-testid="brand-kit-extract-btn"
                >
                  <IconGlobe className="h-3.5 w-3.5" />
                  Pull
                </Button>
              </form>
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span>Save to workspace kits</span>
                <Switch
                  checked={saveExtractedKit}
                  onChange={setSaveExtractedKit}
                  label="Save extracted brand kit"
                />
              </div>

              {(brandKitsQuery.data?.items ?? []).length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-medium text-muted">Saved workspace kits</div>
                  <div className="space-y-1">
                    {(brandKitsQuery.data?.items ?? []).map((kit) => (
                      <div
                        key={kit.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => applyBrandKit(kit)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-brand-hover"
                        >
                          <span className="flex shrink-0 items-center -space-x-1">
                            <span
                              className="h-3.5 w-3.5 rounded-full border border-line"
                              style={{ backgroundColor: kit.bgColor }}
                            />
                            <span
                              className="h-3.5 w-3.5 rounded-full border border-line"
                              style={{ backgroundColor: kit.primaryColor }}
                            />
                          </span>
                          <span className="truncate font-medium text-fg">{kit.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteBrandKit(kit.id)}
                          className="text-subtle hover:text-bad"
                          aria-label={`Delete ${kit.name} brand kit`}
                        >
                          <IconTrash className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Color Tokens + Live Contrast Check */}
            <div className="space-y-2.5 border-t border-line pt-4">
              <div className="flex items-center justify-between">
                <SectionHeading>Colors</SectionHeading>
                <Badge tone={contrast.ok ? "ok" : "warn"}>
                  Contrast {contrast.textOnCard}:1
                </Badge>
              </div>

              <div className="space-y-2">
                <CompactColorRow
                  label="Background"
                  value={definition.theme.backgroundColor}
                  onChange={(backgroundColor) => patchTheme({ backgroundColor })}
                />
                <CompactColorRow
                  label="Card surface"
                  value={definition.theme.cardColor}
                  onChange={(cardColor) => patchTheme({ cardColor })}
                />
                <CompactColorRow
                  label="Text"
                  value={definition.theme.textColor}
                  onChange={(textColor) => patchTheme({ textColor })}
                />
                <CompactColorRow
                  label="Accent"
                  value={definition.theme.accentColor}
                  onChange={(accentColor) => patchTheme({ accentColor })}
                />
                <CompactColorRow
                  label="Accent text"
                  value={definition.theme.accentTextColor}
                  onChange={(accentTextColor) => patchTheme({ accentTextColor })}
                />
              </div>

              {!contrast.ok && (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-warn-soft px-2.5 py-2 text-[11px] text-warn">
                  <span>Contrast below 4.5:1 AA</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-[11px]"
                    onClick={() =>
                      patchTheme({
                        textColor: suggestAccessibleTextColor(definition.theme.cardColor),
                        accentTextColor: suggestAccessibleTextColor(definition.theme.accentColor),
                      })
                    }
                  >
                    Fix
                  </Button>
                </div>
              )}
            </div>

            {/* Fine-Grained Geometry */}
            <div className="space-y-3 border-t border-line pt-4">
              <SectionHeading>Geometry & buttons</SectionHeading>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-muted">Cover media</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => setMediaPickerTarget("cover")}
                >
                  <IconImage className="h-3.5 w-3.5" />
                  {definition.theme.coverImageUrl ? "Change" : "Add cover"}
                </Button>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-muted">Cover height</span>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: "compact", label: "Compact", px: 160 },
                      { id: "medium", label: "Medium", px: 220 },
                      { id: "tall", label: "Tall", px: 280 },
                    ] as const
                  ).map((h) => {
                    const active = (definition.theme.coverHeight ?? "medium") === h.id;
                    return (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => patchTheme({ coverHeight: h.id, coverHeightPx: h.px })}
                        className={cn(
                          "rounded-md border py-1 text-[11px] font-medium transition-colors",
                          active
                            ? "border-brand bg-brand-soft/60 text-brand-hover"
                            : "border-line text-muted hover:bg-hover",
                        )}
                      >
                        {h.label}
                      </button>
                    );
                  })}
                </div>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-muted">Button width</span>
                <div className="grid grid-cols-2 gap-1">
                  {(["auto", "full"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => patchTheme({ buttonWidthMode: mode })}
                      className={cn(
                        "rounded-md border py-1 text-[11px] font-medium capitalize transition-colors",
                        (definition.theme.buttonWidthMode ?? "auto") === mode
                          ? "border-brand bg-brand-soft/60 text-brand-hover"
                          : "border-line text-muted hover:bg-hover",
                      )}
                    >
                      {mode === "auto" ? "Auto fit" : "Full width"}
                    </button>
                  ))}
                </div>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-muted">Button height</span>
                <div className="grid grid-cols-3 gap-1">
                  {(["sm", "md", "lg"] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => patchTheme({ buttonHeight: sz })}
                      className={cn(
                        "rounded-md border py-1 text-[11px] font-medium uppercase transition-colors",
                        (definition.theme.buttonHeight ?? "md") === sz
                          ? "border-brand bg-brand-soft/60 text-brand-hover"
                          : "border-line text-muted hover:bg-hover",
                      )}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-muted">Button variant</span>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: "solid", label: "Solid" },
                      { id: "outline", label: "Outline" },
                      { id: "ghost", label: "Soft" },
                    ] as const
                  ).map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => patchTheme({ buttonVariant: v.id })}
                      className={cn(
                        "rounded-md border py-1 text-[11px] font-medium transition-colors",
                        (definition.theme.buttonVariant ?? "solid") === v.id
                          ? "border-brand bg-brand-soft/60 text-brand-hover"
                          : "border-line text-muted hover:bg-hover",
                      )}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-muted">Button font (px)</span>
                  <Input
                    type="number"
                    min={12}
                    max={22}
                    value={definition.theme.buttonFontSize ?? 14}
                    onChange={(e) =>
                      patchTheme({
                        buttonFontSize: Math.max(12, Math.min(22, Number(e.target.value) || 14)),
                      })
                    }
                    className="h-8 text-xs tabular-nums"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted">Corner radius</span>
                  <Input
                    type="number"
                    min={0}
                    max={28}
                    value={definition.theme.borderRadiusPx ?? 10}
                    onChange={(e) =>
                      patchTheme({
                        borderRadiusPx: Math.max(0, Math.min(28, Number(e.target.value) || 0)),
                      })
                    }
                    className="h-8 text-xs tabular-nums"
                  />
                </label>
              </div>
            </div>

            {/* Layout & Progress Settings */}
            <div className="space-y-3 border-t border-line pt-4">
              <SectionHeading>Layout & flow</SectionHeading>
              <label className="block space-y-1">
                <span className="text-[11px] text-muted">Form layout</span>
                <Select
                  value={definition.settings.layout}
                  onChange={(e) => patchSettings({ layout: e.target.value as FormLayoutMode })}
                  className="h-8 text-xs"
                >
                  <option value="page">All-in-one document</option>
                  <option value="one_at_a_time">One question at a time</option>
                  <option value="chat">Conversational chat</option>
                </Select>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-muted">Surface</span>
                  <Select
                    value={definition.theme.surface}
                    onChange={(e) => patchTheme({ surface: e.target.value as VisualSurfaceMode })}
                    className="h-8 text-xs"
                  >
                    <option value="minimal_doc">Minimal doc</option>
                    <option value="floating_card">Floating card</option>
                    <option value="split_left">Split left</option>
                    <option value="split_right">Split right</option>
                    <option value="full_bleed">Full bleed</option>
                  </Select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-muted">Motion</span>
                  <Select
                    value={definition.theme.motion}
                    onChange={(e) => patchTheme({ motion: e.target.value as MotionPreset })}
                    className="h-8 text-xs"
                  >
                    <option value="none">None</option>
                    <option value="subtle">Subtle</option>
                    <option value="kinetic">Kinetic</option>
                  </Select>
                </label>
              </div>

              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-fg">Progress bar</span>
                  <Switch
                    checked={definition.settings.showProgressBar}
                    onChange={(showProgressBar) => patchSettings({ showProgressBar })}
                    label="Show progress bar"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-fg">Auto-advance on choice</span>
                  <Switch
                    checked={definition.settings.autoAdvance}
                    onChange={(autoAdvance) => patchSettings({ autoAdvance })}
                    label="Auto-advance on choice"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-fg">Allow save & resume</span>
                  <Switch
                    checked={definition.settings.allowSaveResume}
                    onChange={(allowSaveResume) => patchSettings({ allowSaveResume })}
                    label="Allow save and resume"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-fg">Right-to-left (RTL)</span>
                  <Switch
                    checked={definition.settings.rtl}
                    onChange={(rtl) => patchSettings({ rtl })}
                    label="Right-to-left text direction"
                  />
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-muted">Submit button label</span>
                <Input
                  value={definition.settings.submitButtonText ?? ""}
                  onChange={(e) => patchSettings({ submitButtonText: e.target.value || undefined })}
                  placeholder="Submit"
                  className="h-8 bg-surface text-xs"
                />
              </label>
            </div>

            {/* Integrated WCAG 2.2 AA Accessibility & Contrast Card */}
            <div
              className="space-y-2.5 rounded-xl border border-line bg-surface p-3.5 shadow-[0_1px_2px_rgba(20,21,24,0.04)]"
              data-testid="inspector-panel-a11y"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-fg">
                    <IconCheckCircle
                      className={cn(
                        "h-3.5 w-3.5 shrink-0",
                        contrast.ok ? "text-ok" : "text-warn",
                      )}
                    />
                    <span>WCAG 2.2 AA Contrast</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-[1.45] text-muted">
                    Text {a11yQuery.data?.contrast.textOnCard ?? contrast.textOnCard}:1 · Button{" "}
                    {a11yQuery.data?.contrast.accentTextOnAccent ?? contrast.accentTextOnAccent}:1
                  </p>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <div
                    className={cn(
                      "text-[16px] font-bold leading-none",
                      (a11yQuery.data?.score ?? (contrast.ok ? 100 : 78)) >= 90 ? "text-ok" : "text-warn",
                    )}
                  >
                    {a11yQuery.data?.score ?? (contrast.ok ? 100 : 78)}
                    <span className="text-[10.5px] font-normal text-subtle">/100</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void a11yQuery.refetch()}
                    className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-subtle hover:text-fg"
                  >
                    <IconRefresh className="h-2.5 w-2.5" />
                    Recheck
                  </button>
                </div>
              </div>
              {(a11yQuery.data?.issues ?? []).length === 0 && contrast.ok ? (
                <div className="flex items-center gap-1.5 rounded-lg bg-ok-soft px-2.5 py-2 text-[11.5px] text-ok">
                  <IconCheck className="h-3.5 w-3.5 shrink-0" />
                  <span>All WCAG 2.2 AA checks passed.</span>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  className="w-full"
                  onClick={handleApplyAccessiblePalette}
                  data-testid="apply-accessible-palette-btn"
                >
                  <IconSparkle className="h-3.5 w-3.5" />
                  Apply Accessible Palette
                </Button>
              )}
              {(a11yQuery.data?.issues ?? []).length > 0 && (
                <ul className="space-y-1.5 pt-1">
                  {(a11yQuery.data?.issues ?? []).map((iss, idx) => (
                    <li key={`${iss.code}-${idx}`} className="rounded-lg border border-line bg-surface p-2 text-[11.5px]">
                      <div className="flex items-start gap-1.5">
                        <IconWarning className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", iss.severity === "error" ? "text-bad" : "text-warn")} />
                        <span className="leading-snug text-fg">{iss.message}</span>
                      </div>
                      {iss.blockId && (
                        <button
                          type="button"
                          onClick={() => {
                            onSelectBlock(iss.blockId!);
                            onTabChange("question");
                          }}
                          className="mt-1 pl-5 text-[11px] font-medium text-brand-hover hover:underline"
                        >
                          Jump to {blockLabelById.get(iss.blockId) ?? iss.blockId}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: COMMENTS */}
        {effectiveTab === "comments" && (
          <div className="space-y-4" data-testid="inspector-panel-comments">
            <div className="flex items-center justify-between gap-2">
              <SectionHeading>Block comments</SectionHeading>
              <div className="inline-flex rounded-lg bg-fill p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setCommentFilter("block")}
                  className={cn(
                    "rounded-md px-2 py-0.5 font-medium transition-colors",
                    commentFilter === "block" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                  )}
                >
                  Selected
                </button>
                <button
                  type="button"
                  onClick={() => setCommentFilter("all")}
                  className={cn(
                    "rounded-md px-2 py-0.5 font-medium transition-colors",
                    commentFilter === "all" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                  )}
                >
                  All
                </button>
              </div>
            </div>

            {selectedBlock && (
              <div className="text-[11.5px] text-muted">
                Commenting on <span className="font-medium text-fg">{selectedBlock.label || selectedBlock.id}</span>
              </div>
            )}

            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void handleAddComment();
              }}
            >
              <Textarea
                rows={2}
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                placeholder="Leave feedback for your team..."
                className="text-xs"
                data-testid="block-comment-input"
              />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                className="w-full"
                loading={postingComment}
                disabled={!commentDraft.trim()}
                data-testid="block-comment-submit"
              >
                Post comment
              </Button>
            </form>

            {commentsQuery.isPending ? (
              <div className="space-y-2">
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            ) : filteredComments.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted">
                No comments yet{commentFilter === "block" ? " on this block" : ""}.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {filteredComments.map((c) => (
                  <li key={c.id} className="space-y-1.5 py-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-fg">{c.authorName}</span>
                      <span className="shrink-0 text-[10.5px] text-subtle">{timeAgo(c.createdAt)}</span>
                    </div>
                    {commentFilter === "all" && (
                      <button
                        type="button"
                        onClick={() => onSelectBlock(c.blockId)}
                        className="text-[11px] font-medium text-brand-hover hover:underline"
                      >
                        {blockLabelById.get(c.blockId) ?? c.blockId}
                      </button>
                    )}
                    <p className={cn("leading-relaxed text-fg/90", c.resolved && "text-muted line-through")}>
                      {c.body}
                    </p>
                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => void handleToggleCommentResolved(c)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-muted hover:text-fg"
                      >
                        <IconCheckCircle className="h-3.5 w-3.5" />
                        {c.resolved ? "Reopen" : "Resolve"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteComment(c.id)}
                        className="inline-flex items-center gap-1 text-[11px] text-subtle hover:text-bad"
                      >
                        <IconTrash className="h-3 w-3" />
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Curated Media Picker Modal */}
      <CuratedMediaPickerModal
        open={mediaPickerTarget !== null}
        onClose={() => setMediaPickerTarget(null)}
        title={mediaPickerTarget === "cover" ? "Choose cover media" : "Choose question media"}
        selectedUrl={mediaPickerTarget === "cover" ? definition.theme.coverImageUrl : selectedBlock?.mediaUrl}
        onPick={(asset) => {
          if (mediaPickerTarget === "cover") {
            patchTheme({ coverImageUrl: asset.url });
          } else {
            patchSelectedBlock({
              mediaUrl: asset.url,
              mediaAlt: asset.alt || selectedBlock?.mediaAlt,
              mediaLayout: selectedBlock?.mediaLayout ?? "split_right",
            });
          }
        }}
      />
    </aside>
  );
}
