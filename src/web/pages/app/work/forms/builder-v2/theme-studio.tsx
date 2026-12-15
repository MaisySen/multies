/**
 * Design, Branding, Access, SEO & Multilingual Studio for Forms Engine v2.
 * Includes 8 curated designer themes, live WCAG 2.2 AA Contrast Guard, Cover/Logo/Font/Button
 * controls, Scoped Custom CSS, Access & Open Graph metadata, and a Multilingual Translations Editor.
 */
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  checkThemeContrast,
  suggestAccessibleTextColor,
  type FormDefinitionV2,
  type FormLayoutMode,
  type FormSettingsV2,
  type MotionPreset,
  type ThemePreset,
  type ThemeV2,
  type VisualSurfaceMode,
} from "@/shared/form-engine-v2";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Card, Switch } from "@/web/components/ui/misc";
import {
  IconCheckCircle,
  IconGlobe,
  IconPalette,
  IconPlus,
  IconShieldCheck,
  IconTrash,
  IconWarning,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { UnifiedFormRenderer, type FormTranslationBundle } from "../unified-renderer";

interface DesignerThemeOption {
  id: string;
  preset: ThemePreset;
  label: string;
  description: string;
  fontStack: string;
  defaults: Partial<ThemeV2>;
}

const DESIGNER_THEMES: DesignerThemeOption[] = [
  {
    id: "editorial_serif",
    preset: "editorial_serif",
    label: "Editorial Serif",
    description: "Warm paper canvas with classic serif headings",
    fontStack: "Georgia, 'Times New Roman', serif",
    defaults: {
      backgroundColor: "#faf7f2",
      cardColor: "#ffffff",
      textColor: "#1c1917",
      accentColor: "#9a3412",
      accentTextColor: "#ffffff",
      borderRadiusPx: 6,
    },
  },
  {
    id: "swiss_sans",
    preset: "swiss_sans",
    label: "Swiss Sans",
    description: "Clean geometric proportions with crisp contrast",
    fontStack: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif",
    defaults: {
      backgroundColor: "#f8fafc",
      cardColor: "#ffffff",
      textColor: "#111827",
      accentColor: "#2563eb",
      accentTextColor: "#ffffff",
      borderRadiusPx: 10,
    },
  },
  {
    id: "technical_mono",
    preset: "technical_mono",
    label: "Technical Mono",
    description: "Structured monospace grid for specs and engineering intake",
    fontStack: "ui-monospace, SFMono-Regular, Menlo, monospace",
    defaults: {
      backgroundColor: "#0f172a",
      cardColor: "#1e293b",
      textColor: "#f8fafc",
      accentColor: "#38bdf8",
      accentTextColor: "#111827",
      borderRadiusPx: 4,
    },
  },
  {
    id: "optical_display",
    preset: "optical_display",
    label: "Optical Display",
    description: "Expressive headlines with bold interactive controls",
    fontStack: "'Trebuchet MS', 'Segoe UI', sans-serif",
    defaults: {
      backgroundColor: "#f3f0ff",
      cardColor: "#ffffff",
      textColor: "#1e1b4b",
      accentColor: "#6d28d9",
      accentTextColor: "#ffffff",
      borderRadiusPx: 16,
    },
  },
  {
    id: "obsidian_studio",
    preset: "swiss_sans",
    label: "Obsidian Studio",
    description: "Deep charcoal ink with warm amber highlights",
    fontStack: "Inter, system-ui, -apple-system, sans-serif",
    defaults: {
      backgroundColor: "#09090b",
      cardColor: "#18181b",
      textColor: "#fafafa",
      accentColor: "#f59e0b",
      accentTextColor: "#111827",
      borderRadiusPx: 10,
    },
  },
  {
    id: "editorial_forest",
    preset: "editorial_serif",
    label: "Editorial Forest",
    description: "Sage parchment paired with deep botanical green",
    fontStack: "Georgia, 'Iowan Old Style', serif",
    defaults: {
      backgroundColor: "#f2f7f4",
      cardColor: "#ffffff",
      textColor: "#14261c",
      accentColor: "#166534",
      accentTextColor: "#ffffff",
      borderRadiusPx: 8,
    },
  },
  {
    id: "terracotta_clay",
    preset: "editorial_serif",
    label: "Terracotta Clay",
    description: "Sunlit clay wash with rich sienna actions",
    fontStack: "Georgia, 'Times New Roman', serif",
    defaults: {
      backgroundColor: "#fdf6f3",
      cardColor: "#ffffff",
      textColor: "#291811",
      accentColor: "#c2410c",
      accentTextColor: "#ffffff",
      borderRadiusPx: 8,
    },
  },
  {
    id: "midnight_glass",
    preset: "optical_display",
    label: "Midnight Glass",
    description: "Indigo night sky with luminous periwinkle buttons",
    fontStack: "'SF Pro Display', Inter, system-ui, sans-serif",
    defaults: {
      backgroundColor: "#0b1020",
      cardColor: "#161d33",
      textColor: "#f1f5f9",
      accentColor: "#818cf8",
      accentTextColor: "#0f172a",
      borderRadiusPx: 14,
    },
  },
];

const SURFACES: Array<{ id: VisualSurfaceMode; label: string; description: string }> = [
  { id: "minimal_doc", label: "Minimal Document", description: "Centered document sheet without heavy chrome" },
  { id: "floating_card", label: "Floating Card", description: "Elevated card centered on a tinted backdrop" },
  { id: "split_left", label: "Split Left Media", description: "Visual media panel on the left, questions on the right" },
  { id: "split_right", label: "Split Right Media", description: "Questions on the left, media showcase on the right" },
  { id: "full_bleed", label: "Full-Bleed Backdrop", description: "Edge-to-edge backdrop behind a crisp foreground card" },
];

const LAYOUTS: Array<{ id: FormLayoutMode; label: string; hint: string }> = [
  { id: "page", label: "All-in-one page", hint: "Classic scrollable document form" },
  { id: "one_at_a_time", label: "One at a time", hint: "Focused step-by-step card transitions" },
  { id: "chat", label: "Conversational chat", hint: "Interactive message-thread experience" },
];

const MOTIONS: Array<{ id: MotionPreset; label: string }> = [
  { id: "none", label: "None (instant)" },
  { id: "subtle", label: "Subtle fade" },
  { id: "kinetic", label: "Kinetic spring" },
];

const FONT_CHOICES: Array<{ label: string; value: string }> = [
  { label: "Preset default", value: "" },
  { label: "Inter / System Sans", value: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
  { label: "Editorial Serif", value: "Georgia, 'Iowan Old Style', 'Palatino Linotype', serif" },
  { label: "Geometric Display", value: "'SF Pro Display', 'Trebuchet MS', Inter, sans-serif" },
  { label: "Technical Mono", value: "ui-monospace, 'JetBrains Mono Variable', Menlo, monospace" },
];

const COMMON_LANGS: Array<{ code: string; label: string }> = [
  { code: "es", label: "Spanish (es)" },
  { code: "fr", label: "French (fr)" },
  { code: "de", label: "German (de)" },
  { code: "ar", label: "Arabic (ar)" },
  { code: "hi", label: "Hindi (hi)" },
  { code: "ne", label: "Nepali (ne)" },
];

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  return (
    <label className="space-y-1 text-xs">
      <span className="block font-medium text-muted">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#111827"}
          onChange={(e) => onChange(e.target.value)}
          aria-label={`${label} color picker`}
          className="h-8 w-9 cursor-pointer rounded-md border border-line bg-transparent p-0.5"
        />
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={`${label} hex`}
          className="h-8 font-mono text-xs"
        />
      </div>
    </label>
  );
}

function parseTranslationsSafe(raw?: string | null): Record<string, FormTranslationBundle> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, FormTranslationBundle>;
    }
  } catch {
    // Ignore malformed JSON.
  }
  return {};
}

export function ThemeStudio({
  theme,
  settings,
  onThemeChange,
  onSettingsChange,
  formId,
  slug,
  definition,
  initialTranslationsJson,
  hideStandalonePreview = false,
}: {
  theme: ThemeV2;
  settings: FormSettingsV2;
  onThemeChange: (next: ThemeV2) => void;
  onSettingsChange: (next: FormSettingsV2) => void;
  formId?: string;
  slug?: string;
  definition?: FormDefinitionV2;
  initialTranslationsJson?: string | null;
  hideStandalonePreview?: boolean;
}) {
  const contrast = useMemo(() => checkThemeContrast(theme), [theme]);
  const needsMediaUrl =
    theme.surface === "split_left" || theme.surface === "split_right" || theme.surface === "full_bleed";

  // Multilingual Translations Editor state
  const [translations, setTranslations] = useState<Record<string, FormTranslationBundle>>(() =>
    parseTranslationsSafe(initialTranslationsJson),
  );
  const [activeLang, setActiveLang] = useState<string>(() => Object.keys(parseTranslationsSafe(initialTranslationsJson))[0] ?? "");
  const [newLangCode, setNewLangCode] = useState("es");
  const [savingTranslations, setSavingTranslations] = useState(false);

  useEffect(() => {
    const parsed = parseTranslationsSafe(initialTranslationsJson);
    setTranslations(parsed);
    const first = Object.keys(parsed)[0] ?? "";
    setActiveLang((prev) => (prev && parsed[prev] ? prev : first));
  }, [initialTranslationsJson]);

  const applyDesignerTheme = (item: DesignerThemeOption) => {
    onThemeChange({
      ...theme,
      ...item.defaults,
      preset: item.preset,
    });
  };

  const fixContrast = () => {
    const next: ThemeV2 = { ...theme };
    if (contrast.textOnCard < 4.5) {
      next.textColor = suggestAccessibleTextColor(next.cardColor);
    }
    if (contrast.accentTextOnAccent < 4.5) {
      next.accentTextColor = suggestAccessibleTextColor(next.accentColor);
    }
    onThemeChange(next);
  };

  const isSelectedTheme = (item: DesignerThemeOption) =>
    theme.preset === item.preset &&
    theme.backgroundColor.toLowerCase() === (item.defaults.backgroundColor ?? "").toLowerCase() &&
    theme.accentColor.toLowerCase() === (item.defaults.accentColor ?? "").toLowerCase();

  const knownFontValue = FONT_CHOICES.some((f) => f.value === (theme.fontFamily ?? ""))
    ? (theme.fontFamily ?? "")
    : "__custom__";

  const addLanguage = () => {
    const clean = newLangCode.trim().toLowerCase().replace(/[^a-z-]/g, "").slice(0, 10);
    if (!clean) return;
    if (!translations[clean]) {
      const presetLabel = COMMON_LANGS.find((l) => l.code === clean)?.label ?? clean.toUpperCase();
      setTranslations((prev) => ({
        ...prev,
        [clean]: {
          label: presetLabel,
          title: definition?.title ?? "",
          description: definition?.description ?? "",
          blocks: {},
        },
      }));
    }
    setActiveLang(clean);
  };

  const removeLanguage = (code: string) => {
    setTranslations((prev) => {
      const next = { ...prev };
      delete next[code];
      const remaining = Object.keys(next);
      setActiveLang(remaining[0] ?? "");
      return next;
    });
  };

  const updateLangBundle = (code: string, patch: Partial<FormTranslationBundle>) => {
    setTranslations((prev) => ({
      ...prev,
      [code]: { ...(prev[code] ?? {}), ...patch },
    }));
  };

  const updateBlockTranslation = (code: string, blockId: string, label: string) => {
    setTranslations((prev) => {
      const bundle = prev[code] ?? {};
      const blocks = { ...(bundle.blocks ?? {}) };
      blocks[blockId] = { ...(blocks[blockId] ?? {}), label };
      return {
        ...prev,
        [code]: { ...bundle, blocks },
      };
    });
  };

  const saveTranslations = async () => {
    if (!formId) return;
    setSavingTranslations(true);
    try {
      const hasEntries = Object.keys(translations).length > 0;
      await api.put(`/forms/${encodeURIComponent(formId)}/v2/settings`, {
        translationsJson: hasEntries ? JSON.stringify(translations) : null,
      });
      toast.success("Translations saved");
    } catch (err) {
      showError(err as Error);
    } finally {
      setSavingTranslations(false);
    }
  };

  const showStandalonePreview = !hideStandalonePreview && Boolean(definition && slug);

  return (
    <div
      className={cn(showStandalonePreview && "grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px]")}
      data-testid="theme-studio"
    >
      <div className="space-y-5">
        {/* WCAG 2.2 AA Contrast Guard */}
        <Card className="p-4" data-testid="contrast-guard">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {contrast.ok ? (
                <IconShieldCheck className="h-4 w-4 text-ok" />
              ) : (
                <IconWarning className="h-4 w-4 text-warn" />
              )}
              <h3 className="text-sm font-semibold text-fg">WCAG 2.2 AA Contrast Guard (4.5:1)</h3>
            </div>
            {!contrast.ok && (
              <Button size="sm" variant="primary" onClick={fixContrast} data-testid="fix-contrast-btn">
                Fix contrast
              </Button>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Badge tone={contrast.textOnCard >= 4.5 ? "ok" : "bad"}>
              Text on card: {contrast.textOnCard}:1 {contrast.textOnCard >= 4.5 ? "AA Pass" : "Fail"}
            </Badge>
            <Badge tone={contrast.accentTextOnAccent >= 4.5 ? "ok" : "bad"}>
              Button text on accent: {contrast.accentTextOnAccent}:1{" "}
              {contrast.accentTextOnAccent >= 4.5 ? "AA Pass" : "Fail"}
            </Badge>
          </div>
          {contrast.warnings.length > 0 && (
            <ul className="mt-2.5 space-y-1 text-xs text-warn">
              {contrast.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </Card>

        {/* 8 Curated Designer Themes */}
        <Card className="p-4">
          <div className="mb-3 flex items-center gap-2">
            <IconPalette className="h-4 w-4 text-brand-hover" />
            <h3 className="text-sm font-semibold">Designer themes</h3>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {DESIGNER_THEMES.map((p) => {
              const selected = isSelectedTheme(p);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyDesignerTheme(p)}
                  className={cn(
                    "flex flex-col rounded-xl border p-3 text-left transition-all",
                    selected
                      ? "border-brand bg-brand-soft/35 ring-1 ring-brand/30"
                      : "border-line bg-surface hover:border-line-strong hover:bg-hover/50",
                  )}
                  data-testid={`preset-${p.id}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex items-center -space-x-1">
                        <span
                          className="h-4 w-4 rounded-full border border-black/15"
                          style={{ backgroundColor: p.defaults.backgroundColor }}
                        />
                        <span
                          className="h-4 w-4 rounded-full border border-black/15"
                          style={{ backgroundColor: p.defaults.accentColor }}
                        />
                      </span>
                      <span className="text-[13.5px] font-semibold text-fg" style={{ fontFamily: p.fontStack }}>
                        {p.label}
                      </span>
                    </div>
                    {selected && <IconCheckCircle className="h-4 w-4 shrink-0 text-brand-hover" />}
                  </div>
                  <span className="mt-1 text-xs text-muted">{p.description}</span>
                </button>
              );
            })}
          </div>
        </Card>

        {/* Cover, Logo, Typography & Button Style */}
        <Card className="space-y-4 p-4">
          <h3 className="text-sm font-semibold">Cover, logo, typography & buttons</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Cover image URL or gradient">
              {(fp) => (
                <Input
                  {...fp}
                  value={theme.coverImageUrl ?? ""}
                  onChange={(e) => onThemeChange({ ...theme, coverImageUrl: e.target.value || undefined })}
                  placeholder="https://images.example.com/banner.jpg"
                  className="text-xs"
                />
              )}
            </Field>
            <Field label="Cover height">
              {(fp) => (
                <Select
                  {...fp}
                  value={String(theme.coverHeightPx ?? 220)}
                  onChange={(e) => onThemeChange({ ...theme, coverHeightPx: Number(e.target.value) })}
                  className="text-xs"
                >
                  <option value="160">Compact (160px)</option>
                  <option value="220">Standard (220px)</option>
                  <option value="280">Tall (280px)</option>
                </Select>
              )}
            </Field>
            <Field label="Logo URL">
              {(fp) => (
                <Input
                  {...fp}
                  value={theme.logoUrl ?? ""}
                  onChange={(e) => onThemeChange({ ...theme, logoUrl: e.target.value || undefined })}
                  placeholder="https://your-brand.com/logo.png"
                  className="text-xs"
                />
              )}
            </Field>
            <Field label="Font family">
              {(fp) => (
                <Select
                  {...fp}
                  value={knownFontValue}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "__custom__") return;
                    onThemeChange({ ...theme, fontFamily: v || undefined });
                  }}
                  className="text-xs"
                >
                  {FONT_CHOICES.map((f) => (
                    <option key={f.label} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                  {knownFontValue === "__custom__" && <option value="__custom__">Custom font stack</option>}
                </Select>
              )}
            </Field>
          </div>

          <Field label="Custom font stack (optional)" hint="Override with any CSS font-family value.">
            {(fp) => (
              <Input
                {...fp}
                value={theme.fontFamily ?? ""}
                onChange={(e) => onThemeChange({ ...theme, fontFamily: e.target.value || undefined })}
                placeholder="Inter, system-ui, sans-serif"
                className="font-mono text-xs"
              />
            )}
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted">Button style</div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: "solid", label: "Solid" },
                    { id: "pill", label: "Pill" },
                    { id: "outline", label: "Outline" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onThemeChange({ ...theme, buttonStyle: opt.id })}
                    className={cn(
                      "rounded-lg border py-1.5 text-xs font-medium transition-colors",
                      (theme.buttonStyle ?? "solid") === opt.id
                        ? "border-brand bg-brand-soft/50 text-fg"
                        : "border-line text-muted hover:bg-hover",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted">Button alignment</div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: "start", label: "Left" },
                    { id: "center", label: "Center" },
                    { id: "full", label: "Full width" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onThemeChange({ ...theme, buttonAlign: opt.id })}
                    className={cn(
                      "rounded-lg border py-1.5 text-xs font-medium transition-colors",
                      (theme.buttonAlign ?? "start") === opt.id
                        ? "border-brand bg-brand-soft/50 text-fg"
                        : "border-line text-muted hover:bg-hover",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
            <div>
              <div className="text-xs font-medium text-fg">Show Multies branding</div>
              <div className="text-[11px] text-muted">Display a subtle "Powered by Multies" footer badge</div>
            </div>
            <Switch
              checked={settings.showMultiesBranding}
              onChange={(showMultiesBranding) => onSettingsChange({ ...settings, showMultiesBranding })}
              label="Show Multies branding"
            />
          </div>
        </Card>

        {/* Surface, Layout & Motion */}
        <Card className="space-y-4 p-4">
          <h3 className="text-sm font-semibold">Surface, layout & motion</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {SURFACES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onThemeChange({ ...theme, surface: s.id })}
                className={cn(
                  "rounded-lg border px-3 py-2 text-left text-xs transition-colors",
                  theme.surface === s.id ? "border-brand bg-brand-soft/40" : "border-line hover:bg-hover",
                )}
                data-testid={`surface-${s.id}`}
              >
                <div className="font-semibold text-fg">{s.label}</div>
                <div className="mt-0.5 text-muted">{s.description}</div>
              </button>
            ))}
          </div>

          {needsMediaUrl && (
            <Field label="Backdrop / split media image URL">
              {(fp) => (
                <Input
                  {...fp}
                  value={theme.backdropImageUrl ?? ""}
                  onChange={(e) => onThemeChange({ ...theme, backdropImageUrl: e.target.value || undefined })}
                  placeholder="https://images.example.com/cover.jpg"
                />
              )}
            </Field>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Form layout">
              {(fp) => (
                <Select
                  {...fp}
                  value={settings.layout}
                  onChange={(e) => onSettingsChange({ ...settings, layout: e.target.value as FormLayoutMode })}
                >
                  {LAYOUTS.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label} ({l.hint})
                    </option>
                  ))}
                </Select>
              )}
            </Field>

            <Field label="Motion preset">
              {(fp) => (
                <Select
                  {...fp}
                  value={theme.motion}
                  onChange={(e) => onThemeChange({ ...theme, motion: e.target.value as MotionPreset })}
                >
                  {MOTIONS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        </Card>

        {/* Colors, Corners & Scoped Custom CSS */}
        <Card className="space-y-4 p-4">
          <h3 className="text-sm font-semibold">Colors, corners & custom CSS</h3>
          <div className="grid gap-3 sm:grid-cols-3">
            <ColorField
              label="Background"
              value={theme.backgroundColor}
              onChange={(backgroundColor) => onThemeChange({ ...theme, backgroundColor })}
            />
            <ColorField
              label="Card surface"
              value={theme.cardColor}
              onChange={(cardColor) => onThemeChange({ ...theme, cardColor })}
            />
            <ColorField
              label="Text"
              value={theme.textColor}
              onChange={(textColor) => onThemeChange({ ...theme, textColor })}
            />
            <ColorField
              label="Accent"
              value={theme.accentColor}
              onChange={(accentColor) => onThemeChange({ ...theme, accentColor })}
            />
            <ColorField
              label="Accent text"
              value={theme.accentTextColor}
              onChange={(accentTextColor) => onThemeChange({ ...theme, accentTextColor })}
            />
            <label className="space-y-1 text-xs">
              <span className="block font-medium text-muted">
                Border radius ({theme.borderRadiusPx ?? 10}px)
              </span>
              <input
                type="range"
                min={0}
                max={24}
                value={theme.borderRadiusPx ?? 10}
                onChange={(e) => onThemeChange({ ...theme, borderRadiusPx: Number(e.target.value) })}
                className="mt-2 w-full accent-brand"
              />
            </label>
          </div>

          <Field
            label="Scoped custom CSS"
            hint="Applied strictly inside the form container. Avoid global body selectors."
          >
            {(fp) => (
              <Textarea
                {...fp}
                rows={4}
                value={theme.customCss ?? ""}
                onChange={(e) => onThemeChange({ ...theme, customCss: e.target.value || undefined })}
                placeholder=".form-v2-card { box-shadow: 0 20px 40px rgba(0,0,0,0.08); }"
                className="font-mono text-xs"
              />
            )}
          </Field>
        </Card>

        {/* Experience, RTL & WebMCP Toggles */}
        <Card className="space-y-3 p-4">
          <h3 className="text-sm font-semibold">Respondent experience & protocols</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-fg">Right-to-left (RTL)</div>
                <div className="text-[11px] text-muted">Mirror text and layout for Arabic/Hebrew</div>
              </div>
              <Switch
                checked={settings.rtl}
                onChange={(rtl) => onSettingsChange({ ...settings, rtl })}
                label="Enable RTL layout"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-fg">WebMCP tool manifest</div>
                <div className="text-[11px] text-muted">Publish structured JSON schema for AI agents</div>
              </div>
              <Switch
                checked={settings.enableWebMcp}
                onChange={(enableWebMcp) => onSettingsChange({ ...settings, enableWebMcp })}
                label="Enable WebMCP manifest"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-fg">Progress bar</div>
                <div className="text-[11px] text-muted">Show completion percentage header</div>
              </div>
              <Switch
                checked={settings.showProgressBar}
                onChange={(showProgressBar) => onSettingsChange({ ...settings, showProgressBar })}
                label="Show progress bar"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-fg">Auto-advance</div>
                <div className="text-[11px] text-muted">Move to next card on single-choice pick</div>
              </div>
              <Switch
                checked={settings.autoAdvance}
                onChange={(autoAdvance) => onSettingsChange({ ...settings, autoAdvance })}
                label="Enable auto-advance"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-fg">Save & resume later</div>
                <div className="text-[11px] text-muted">Allow respondents to pause with a resume link</div>
              </div>
              <Switch
                checked={settings.allowSaveResume}
                onChange={(allowSaveResume) => onSettingsChange({ ...settings, allowSaveResume })}
                label="Allow save and resume"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-fg">Offline queue</div>
                <div className="text-[11px] text-muted">Queue responses locally if connection drops</div>
              </div>
              <Switch
                checked={settings.allowOfflineQueue}
                onChange={(allowOfflineQueue) => onSettingsChange({ ...settings, allowOfflineQueue })}
                label="Allow offline queue"
              />
            </div>
          </div>
        </Card>

        {/* Access, SEO & Open Graph */}
        <Card className="space-y-4 p-4">
          <h3 className="text-sm font-semibold">Access limits, SEO & social preview</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Close form on date (optional)">
              {(fp) => (
                <Input
                  {...fp}
                  type="datetime-local"
                  value={settings.closeAt ? settings.closeAt.slice(0, 16) : ""}
                  onChange={(e) =>
                    onSettingsChange({
                      ...settings,
                      closeAt: e.target.value ? new Date(e.target.value).toISOString() : null,
                    })
                  }
                  className="text-xs"
                />
              )}
            </Field>
            <Field label="Maximum submissions (optional)">
              {(fp) => (
                <Input
                  {...fp}
                  type="number"
                  min={1}
                  value={settings.maxSubmissions ?? ""}
                  onChange={(e) =>
                    onSettingsChange({
                      ...settings,
                      maxSubmissions:
                        e.target.value === "" ? null : Math.max(1, Math.trunc(Number(e.target.value))),
                    })
                  }
                  placeholder="Unlimited"
                  className="text-xs tabular-nums"
                />
              )}
            </Field>
            <Field label="Closed message" className="sm:col-span-2">
              {(fp) => (
                <Input
                  {...fp}
                  value={settings.closedMessage ?? ""}
                  onChange={(e) => onSettingsChange({ ...settings, closedMessage: e.target.value || undefined })}
                  placeholder="This form is no longer accepting responses."
                  className="text-xs"
                />
              )}
            </Field>
            <Field label="Password protection (optional)">
              {(fp) => (
                <Input
                  {...fp}
                  type="password"
                  value={settings.password ?? ""}
                  onChange={(e) => onSettingsChange({ ...settings, password: e.target.value || null })}
                  placeholder="Leave blank for public access"
                  className="text-xs"
                  data-testid="form-password-input"
                />
              )}
            </Field>
            <Field label="Submit button text">
              {(fp) => (
                <Input
                  {...fp}
                  value={settings.submitButtonText ?? ""}
                  onChange={(e) => onSettingsChange({ ...settings, submitButtonText: e.target.value || undefined })}
                  placeholder="Submit"
                  className="text-xs"
                  data-testid="form-submit-label-input"
                />
              )}
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-fg">Prevent duplicate submissions</div>
                <div className="text-[11px] text-muted">Block repeat submissions from the same browser</div>
              </div>
              <Switch
                checked={!!settings.preventDuplicates}
                onChange={(preventDuplicates) => onSettingsChange({ ...settings, preventDuplicates })}
                label="Prevent duplicate submissions"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-fg">Search engine indexing</div>
                <div className="text-[11px] text-muted">Allow Google and search engines to index this form</div>
              </div>
              <Switch
                checked={settings.allowIndexing !== false}
                onChange={(allowIndexing) => onSettingsChange({ ...settings, allowIndexing })}
                label="Allow search engine indexing"
              />
            </div>
          </div>

          <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
            <Field label="Link preview title (OG title)">
              {(fp) => (
                <Input
                  {...fp}
                  value={settings.ogTitle ?? ""}
                  onChange={(e) => onSettingsChange({ ...settings, ogTitle: e.target.value || undefined })}
                  placeholder={definition?.title || "Form title"}
                  className="text-xs"
                />
              )}
            </Field>
            <Field label="Social preview image URL (OG image)">
              {(fp) => (
                <Input
                  {...fp}
                  value={settings.ogImageUrl ?? ""}
                  onChange={(e) => onSettingsChange({ ...settings, ogImageUrl: e.target.value || undefined })}
                  placeholder="https://your-site.com/og-cover.png"
                  className="text-xs"
                />
              )}
            </Field>
            <Field label="Link preview description (OG description)" className="sm:col-span-2">
              {(fp) => (
                <Input
                  {...fp}
                  value={settings.ogDescription ?? ""}
                  onChange={(e) => onSettingsChange({ ...settings, ogDescription: e.target.value || undefined })}
                  placeholder={definition?.description || "Short summary shown when shared on Slack, LinkedIn, or X."}
                  className="text-xs"
                />
              )}
            </Field>
          </div>
        </Card>

        {/* Multilingual Translations Editor */}
        {formId && (
          <Card className="space-y-4 p-4" data-testid="multilingual-editor">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <IconGlobe className="h-4 w-4 text-brand-hover" />
                <div>
                  <h3 className="text-sm font-semibold">Multilingual translations</h3>
                  <p className="text-xs text-muted">
                    Add languages so respondents can switch language right on your public form.
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="secondary"
                loading={savingTranslations}
                onClick={() => void saveTranslations()}
              >
                Save translations
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label="Choose language to add"
                value={newLangCode}
                onChange={(e) => setNewLangCode(e.target.value)}
                className="h-8 w-44 text-xs"
              >
                {COMMON_LANGS.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="outline" onClick={addLanguage}>
                <IconPlus className="h-3.5 w-3.5" />
                Add language
              </Button>
            </div>

            {Object.keys(translations).length > 0 && (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-1.5 border-b border-line pb-2">
                  {Object.keys(translations).map((code) => (
                    <div
                      key={code}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs",
                        activeLang === code
                          ? "border-brand bg-brand-soft/50 font-semibold text-fg"
                          : "border-line bg-surface text-muted",
                      )}
                    >
                      <button type="button" onClick={() => setActiveLang(code)}>
                        {code.toUpperCase()}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeLanguage(code)}
                        aria-label={`Remove ${code} translation`}
                        className="ml-1 text-subtle hover:text-bad"
                      >
                        <IconTrash className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>

                {activeLang && translations[activeLang] && (
                  <div className="space-y-3 text-xs">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1">
                        <span className="font-medium text-muted">Translated title ({activeLang})</span>
                        <Input
                          value={translations[activeLang].title ?? ""}
                          onChange={(e) => updateLangBundle(activeLang, { title: e.target.value })}
                          placeholder={definition?.title || "Form title"}
                          className="h-8 text-xs"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-muted">Translated description ({activeLang})</span>
                        <Input
                          value={translations[activeLang].description ?? ""}
                          onChange={(e) => updateLangBundle(activeLang, { description: e.target.value })}
                          placeholder={definition?.description || "Form description"}
                          className="h-8 text-xs"
                        />
                      </label>
                    </div>

                    {(definition?.blocks ?? []).length > 0 && (
                      <div className="space-y-2 rounded-lg border border-line bg-elevated/40 p-3">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-subtle">
                          Block labels ({activeLang})
                        </div>
                        <div className="space-y-2">
                          {(definition?.blocks ?? [])
                            .filter((b) => b.type !== "divider" && b.type !== "hidden")
                            .map((b) => (
                              <div key={b.id} className="grid items-center gap-2 sm:grid-cols-[1fr_1.4fr]">
                                <span className="truncate text-muted" title={b.label}>
                                  {b.label || b.id}
                                </span>
                                <Input
                                  value={translations[activeLang].blocks?.[b.id]?.label ?? ""}
                                  onChange={(e) => updateBlockTranslation(activeLang, b.id, e.target.value)}
                                  placeholder={`Translate "${b.label || b.id}"...`}
                                  className="h-7 text-xs"
                                />
                              </div>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>
        )}
      </div>

      {/* Standalone Real Live Preview (only when rendered outside split-screen Studio) */}
      {showStandalonePreview && definition && slug && (
        <div className="lg:sticky lg:top-4 lg:self-start">
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-3.5 py-2 text-xs text-muted">
              <span className="font-medium text-fg">Live preview</span>
              <span>{settings.layout}</span>
            </div>
            <div className="max-h-[75vh] overflow-y-auto">
              <UnifiedFormRenderer
                slug={slug}
                definition={definition}
                previewMode
                shieldEnabled={false}
              />
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
