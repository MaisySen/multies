/**
 * Cinema Theme Studio for Forms Engine v2.
 * Configures typography presets, visual surfaces, layout modes, motion presets, colors,
 * border radius, scoped custom CSS, RTL and WebMCP toggles, with a live WCAG 2.2 AA
 * 4.5:1 Contrast Guard and 1-click "Fix contrast" action.
 */
import { useMemo } from "react";
import {
  checkThemeContrast,
  suggestAccessibleTextColor,
  type FormLayoutMode,
  type FormSettingsV2,
  type MotionPreset,
  type ThemePreset,
  type ThemeV2,
  type VisualSurfaceMode,
} from "@/shared/form-engine-v2";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Card, Switch } from "@/web/components/ui/misc";
import { IconCheckCircle, IconPalette, IconShieldCheck, IconWarning } from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

const PRESETS: Array<{
  id: ThemePreset;
  label: string;
  description: string;
  fontStack: string;
  defaults: Partial<ThemeV2>;
}> = [
  {
    id: "editorial_serif",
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
    label: "Swiss Sans",
    description: "Clean geometric proportions with crisp contrast",
    fontStack: "system-ui, -apple-system, 'Segoe UI', sans-serif",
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
    label: "Optical Display",
    description: "High-impact expressive headlines with bold controls",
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

export function ThemeStudio({
  theme,
  settings,
  onThemeChange,
  onSettingsChange,
}: {
  theme: ThemeV2;
  settings: FormSettingsV2;
  onThemeChange: (next: ThemeV2) => void;
  onSettingsChange: (next: FormSettingsV2) => void;
}) {
  const contrast = useMemo(() => checkThemeContrast(theme), [theme]);
  const presetMeta = PRESETS.find((p) => p.id === theme.preset) ?? PRESETS[1];
  const needsMediaUrl =
    theme.surface === "split_left" || theme.surface === "split_right" || theme.surface === "full_bleed";

  const applyPreset = (presetId: ThemePreset) => {
    const found = PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    onThemeChange({
      ...theme,
      ...found.defaults,
      preset: presetId,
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

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]" data-testid="theme-studio">
      {/* Left: Controls */}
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

        {/* Typography & Style Presets */}
        <Card className="p-4">
          <div className="mb-3 flex items-center gap-2">
            <IconPalette className="h-4 w-4 text-brand-hover" />
            <h3 className="text-sm font-semibold">Theme preset</h3>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {PRESETS.map((p) => {
              const selected = theme.preset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p.id)}
                  className={cn(
                    "flex flex-col rounded-lg border p-3 text-left transition-colors",
                    selected ? "border-brand bg-brand-soft/40" : "border-line bg-surface hover:bg-hover",
                  )}
                  data-testid={`preset-${p.id}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold" style={{ fontFamily: p.fontStack }}>
                      {p.label}
                    </span>
                    {selected && <IconCheckCircle className="h-4 w-4 text-brand-hover" />}
                  </div>
                  <span className="mt-1 text-xs text-muted">{p.description}</span>
                </button>
              );
            })}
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

        {/* Colors & Shape */}
        <Card className="space-y-4 p-4">
          <h3 className="text-sm font-semibold">Colors & corners</h3>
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
            hint="Applied inside the form root container only. Avoid global body selectors."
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
      </div>

      {/* Right: Sticky Cinema Preview */}
      <div className="lg:sticky lg:top-4 lg:self-start">
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-3.5 py-2 text-xs text-muted">
            <span className="font-medium text-fg">Live preview</span>
            <span>
              {presetMeta.label} · {settings.layout}
            </span>
          </div>
          <div
            dir={settings.rtl ? "rtl" : "ltr"}
            className={cn(
              "min-h-[360px] p-5 transition-colors",
              theme.surface === "split_left" || theme.surface === "split_right" ? "grid grid-cols-2 gap-3 p-3" : "flex items-center justify-center",
            )}
            style={{
              backgroundColor: theme.backgroundColor,
              fontFamily: theme.fontFamily || presetMeta.fontStack,
              backgroundImage:
                theme.surface === "full_bleed" && theme.backdropImageUrl
                  ? `linear-gradient(rgba(0,0,0,0.28), rgba(0,0,0,0.28)), url(${theme.backdropImageUrl})`
                  : undefined,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          >
            {theme.surface === "split_left" && (
              <div
                className="flex items-center justify-center rounded-lg border border-black/10 bg-black/10 p-3 text-center text-xs"
                style={{
                  color: theme.textColor,
                  backgroundImage: theme.backdropImageUrl ? `url(${theme.backdropImageUrl})` : undefined,
                  backgroundSize: "cover",
                  backgroundPosition: "center",
                }}
              >
                {!theme.backdropImageUrl && "Split media"}
              </div>
            )}

            <div
              className={cn(
                "w-full p-5",
                theme.surface === "floating_card" || theme.surface === "full_bleed" ? "shadow-xl" : "border border-black/10",
              )}
              style={{
                backgroundColor: theme.cardColor,
                color: theme.textColor,
                borderRadius: `${theme.borderRadiusPx ?? 10}px`,
              }}
            >
              {settings.showProgressBar && (
                <div className="mb-4 h-1.5 w-full overflow-hidden rounded-full bg-black/10">
                  <div className="h-full w-2/5 rounded-full" style={{ backgroundColor: theme.accentColor }} />
                </div>
              )}
              <div className="text-xs opacity-70">Question 1 of 4</div>
              <div className="mt-1 text-base font-semibold">How can our team help you today?</div>
              <p className="mt-1 text-xs opacity-75">Pick an option or enter a short note below.</p>
              <div
                className="mt-3 border px-3 py-2 text-xs opacity-80"
                style={{
                  borderColor: "currentColor",
                  borderRadius: `${Math.max(4, (theme.borderRadiusPx ?? 10) - 2)}px`,
                }}
              >
                Sample answer...
              </div>
              <button
                type="button"
                className="mt-4 inline-flex items-center justify-center px-4 py-2 text-xs font-semibold"
                style={{
                  backgroundColor: theme.accentColor,
                  color: theme.accentTextColor,
                  borderRadius: `${Math.max(4, (theme.borderRadiusPx ?? 10) - 2)}px`,
                }}
              >
                Continue
              </button>
            </div>

            {theme.surface === "split_right" && (
              <div
                className="flex items-center justify-center rounded-lg border border-black/10 bg-black/10 p-3 text-center text-xs"
                style={{
                  color: theme.textColor,
                  backgroundImage: theme.backdropImageUrl ? `url(${theme.backdropImageUrl})` : undefined,
                  backgroundSize: "cover",
                  backgroundPosition: "center",
                }}
              >
                {!theme.backdropImageUrl && "Split media"}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
