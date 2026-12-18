import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button, buttonClass } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input } from "@/web/components/ui/input";
import { CopyButton, Skeleton, Switch } from "@/web/components/ui/misc";
import { LoadFailure } from "@/web/components/load-error-t1g";
import {
  IconCode,
  IconDownload,
  IconExternalLink,
  IconGlobe,
  IconGrid,
  IconLink,
  IconMail,
  IconPlus,
  IconTrash,
} from "@/web/components/ui/icon";
import { handleTabKeys } from "@/web/lib/tab-keys";
import { cn } from "@/web/lib/cn";

export interface ShareFormV2ModalProps {
  formId: string;
  slug: string;
  name: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImageUrl?: string;
  open: boolean;
  onClose: () => void;
}

type ShareTab = "link" | "embed" | "email" | "qr" | "domain";
type EmbedMode = "standard" | "fullpage" | "popup" | "slider" | "popover" | "sidetab";

interface HiddenParamRow {
  id: number;
  key: string;
  value: string;
}

interface EmailEmbedResponse {
  html: string;
  url: string;
}

interface FormV2SettingsResponse {
  settings: {
    customDomain: string | null;
  };
}

const SHARE_TABS: ReadonlyArray<{ id: ShareTab; label: string; hint: string; icon: typeof IconLink }> = [
  { id: "link", label: "Direct Link", hint: "URL, UTM builder & OG preview", icon: IconLink },
  { id: "embed", label: "Embed", hint: "6 responsive embed modes", icon: IconCode },
  { id: "email", label: "Email Question 1", hint: "Interactive HTML email block", icon: IconMail },
  { id: "qr", label: "QR Code", hint: "Printable PNG & vector SVG", icon: IconGrid },
  { id: "domain", label: "Custom Domain", hint: "Host on your own subdomain", icon: IconGlobe },
];

const EMBED_MODES: ReadonlyArray<{ id: EmbedMode; label: string; summary: string }> = [
  { id: "standard", label: "Standard", summary: "Inline iframe with automatic height sizing." },
  { id: "fullpage", label: "Full page", summary: "Fills the full viewport from edge to edge." },
  { id: "popup", label: "Popup", summary: "Centered modal overlay with backdrop close." },
  { id: "slider", label: "Slider", summary: "Slide-in drawer anchored to left or right edge." },
  { id: "popover", label: "Popover", summary: "Floating corner trigger button and compact card." },
  { id: "sidetab", label: "Side tab", summary: "Rotated tab pinned to the side of the page." },
];

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function getAppOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "https://multies.si";
}

export function ShareFormV2Modal({
  formId,
  slug,
  name,
  ogTitle,
  ogDescription,
  ogImageUrl,
  open,
  onClose,
}: ShareFormV2ModalProps) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<ShareTab>("link");

  // Direct link hidden-param builder state
  const nextRowId = useRef(2);
  const [hiddenParams, setHiddenParams] = useState<HiddenParamRow[]>([{ id: 1, key: "", value: "" }]);

  // Embed tab state
  const [embedMode, setEmbedMode] = useState<EmbedMode>("standard");
  const [embedLang, setEmbedLang] = useState<"html" | "react" | "js">("html");
  const [hideHeaders, setHideHeaders] = useState(false);
  const [transparentBackground, setTransparentBackground] = useState(false);
  const [fullScreenMobile, setFullScreenMobile] = useState(true);
  const [triggerLabel, setTriggerLabel] = useState("Open form");
  const [position, setPosition] = useState<"right" | "left">("right");

  // Custom domain state
  const [domainDraft, setDomainDraft] = useState<string | null>(null);
  const [savingDomain, setSavingDomain] = useState(false);

  const origin = getAppOrigin();
  const baseUrl = `${origin}/f/${slug}`;

  const directUrl = useMemo(() => {
    const q = new URLSearchParams();
    for (const row of hiddenParams) {
      const cleanKey = row.key.trim().replace(/[^a-zA-Z0-9_-]/g, "");
      if (cleanKey) q.set(cleanKey, row.value.trim());
    }
    const qs = q.toString();
    return qs ? `${baseUrl}?${qs}` : baseUrl;
  }, [baseUrl, hiddenParams]);

  const embedSnippet = useMemo(() => {
    const attrs: string[] = [
      `data-multies-form="${escapeHtmlAttr(slug)}"`,
      `data-multies-mode="${embedMode}"`,
    ];
    const hasTrigger = embedMode === "popup" || embedMode === "slider" || embedMode === "popover" || embedMode === "sidetab";
    const hasPosition = embedMode === "slider" || embedMode === "popover" || embedMode === "sidetab";
    if (hasTrigger && triggerLabel.trim()) {
      attrs.push(`data-label="${escapeHtmlAttr(triggerLabel.trim().slice(0, 40))}"`);
    }
    if (hasPosition && position === "left") {
      attrs.push(`data-position="left"`);
    }
    if (hideHeaders) attrs.push(`data-hide-headers="true"`);
    if (transparentBackground) attrs.push(`data-transparent-background="true"`);
    if (!fullScreenMobile) attrs.push(`data-full-screen-mobile="false"`);
    attrs.push(`data-loading="lazy"`);

    if (embedLang === "react") {
      const iframeParams = new URLSearchParams();
      if (hideHeaders) iframeParams.set("hideHeaders", "1");
      if (transparentBackground) iframeParams.set("transparentBackground", "1");
      const iframeQuery = iframeParams.toString() ? `?${iframeParams.toString()}` : "";
      if (embedMode === "standard" || embedMode === "fullpage") {
        return `import { useEffect } from "react";

export function MultiesFormEmbed() {
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "multies:form:submission") {
        console.log("Form submitted:", e.data);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <iframe
      src="${origin}/f/${slug}/embed${iframeQuery}"
      loading="lazy"
      title="${escapeHtmlAttr(name)}"
      style={{ width: "100%", minHeight: "${embedMode === "fullpage" ? "100vh" : "560px"}", border: 0 }}
    />
  );
}`;
      }
      return `import { useEffect } from "react";

export function MultiesFormWidget() {
  useEffect(() => {
    const s = document.createElement("script");
    s.src = "${origin}/forms-embed.js";
    s.async = true;
    document.body.appendChild(s);
    const onSubmit = (e: Event) => {
      console.log("Form submitted:", (e as CustomEvent).detail);
    };
    window.addEventListener("multies:form:submission", onSubmit);
    return () => {
      window.removeEventListener("multies:form:submission", onSubmit);
      s.remove();
    };
  }, []);

  return <div ${attrs.join(" ")} />;
}`;
    }

    if (embedLang === "js") {
      return `<script src="${origin}/forms-embed.js" async></script>
<button onclick="window.MultiesForms?.openPopup('${slug}', { hideHeaders: ${hideHeaders}, transparentBackground: ${transparentBackground} })">
  ${triggerLabel || "Open form"}
</button>
<!-- Close programmatically anytime: window.MultiesForms?.closePopup() -->`;
    }

    if (embedMode === "standard") {
      return `<div ${attrs.join(" ")}></div>
<script src="${origin}/forms-embed.js" async></script>
<script>
  window.addEventListener("message", function (e) {
    if (e.data && e.data.type === "multies:form:submission") {
      console.log("Form submitted:", e.data);
    }
  });
</script>`;
    }

    return `<div ${attrs.join(" ")}></div>\n<script src="${origin}/forms-embed.js" async></script>`;
  }, [embedLang, embedMode, fullScreenMobile, hideHeaders, name, origin, position, slug, transparentBackground, triggerLabel]);

  const emailQuery = useQuery({
    queryKey: ["form-v2-email-embed", formId],
    queryFn: () => api.get<EmailEmbedResponse>(`/forms/${formId}/v2/email-embed`),
    enabled: open && tab === "email",
  });

  const v2Query = useQuery({
    queryKey: ["form-v2-share-settings", formId],
    queryFn: () => api.get<FormV2SettingsResponse>(`/forms/${formId}/v2`),
    enabled: open && tab === "domain",
  });

  const savedDomain = v2Query.data?.settings?.customDomain ?? "";
  const currentDomain = domainDraft ?? savedDomain;

  const updateParamRow = (id: number, field: "key" | "value", value: string) => {
    setHiddenParams((rows) => rows.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
  };

  const addParamRow = () => {
    const id = nextRowId.current++;
    setHiddenParams((rows) => [...rows, { id, key: "", value: "" }]);
  };

  const removeParamRow = (id: number) => {
    setHiddenParams((rows) => (rows.length > 1 ? rows.filter((r) => r.id !== id) : [{ id: rows[0].id, key: "", value: "" }]));
  };

  const saveCustomDomain = async (nextValue: string | null) => {
    setSavingDomain(true);
    try {
      const res = await api.put<{ customDomain: string | null }>(`/forms/${formId}/v2/settings`, {
        customDomain: nextValue,
      });
      setDomainDraft(res.customDomain ?? "");
      void qc.invalidateQueries({ queryKey: ["form-v2-share-settings", formId] });
      void qc.invalidateQueries({ queryKey: ["forms"] });
      toast.success(res.customDomain ? "Custom domain saved" : "Custom domain cleared");
    } catch (err) {
      showError(err as Error);
    } finally {
      setSavingDomain(false);
    }
  };

  const qrPngUrl = `/api/forms/${encodeURIComponent(formId)}/v2/qr?format=png`;
  const qrSvgUrl = `/api/forms/${encodeURIComponent(formId)}/v2/qr?format=svg`;
  const hasTriggerOption = embedMode === "popup" || embedMode === "slider" || embedMode === "popover" || embedMode === "sidetab";
  const hasSideOption = embedMode === "slider" || embedMode === "popover" || embedMode === "sidetab";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="4xl"
      title={`Share ${name}`}
      description="Publish via direct link, 6 responsive embed modes, interactive email, QR code, or custom domain."
      footer={<Button variant="ghost" onClick={onClose}>Done</Button>}
    >
      <div className="grid grid-cols-1 gap-6 md:grid-cols-[200px_minmax(0,1fr)]">
        {/* Clean Left Navigation Rail */}
        <div
          role="tablist" onKeyDown={handleTabKeys}
          aria-label="Share options"
          className="flex gap-1 overflow-x-auto border-b border-line pb-3 md:flex-col md:border-b-0 md:border-r md:pb-0 md:pr-4"
        >
          {SHARE_TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`share-v2-tab-${t.id}`}
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                aria-controls={`share-v2-panel-${t.id}`}
                onClick={() => setTab(t.id)}
                className={cn(
                  "flex min-h-11 shrink-0 items-start gap-2.5 rounded-xl max-md:items-center px-3 py-2 text-left transition-colors",
                  active ? "bg-brand-soft/60 text-fg" : "text-muted hover:bg-hover hover:text-fg",
                )}
              >
                <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", active && "text-brand-hover")} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium leading-tight">{t.label}</span>
                  <span className="mt-0.5 hidden text-[11px] leading-snug text-muted md:block">{t.hint}</span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Spacious Right Content Pane */}
        <div className="min-w-0">
          {tab === "link" && (
            <div role="tabpanel" id="share-v2-panel-link" aria-labelledby="share-v2-tab-link" className="space-y-6">
              <div className="space-y-2">
                <div className="text-[13px] font-semibold text-fg">Public form URL</div>
                <div className="flex flex-wrap items-center gap-2 rounded-xl bg-fill p-2.5">
                  <code className="min-w-0 flex-1 break-all text-[12.5px] text-fg" data-testid="share-direct-url">
                    {directUrl}
                  </code>
                  <CopyButton value={directUrl} label="Copy link" toastText="Form link copied" />
                  <a
                    href={directUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonClass("outline", "sm")}
                  >
                    <IconExternalLink className="h-3.5 w-3.5" aria-hidden />
                    <span>Open</span>
                  </a>
                </div>
              </div>

              {/* Social Open Graph Preview */}
              <div className="space-y-2 border-t border-line pt-5">
                <div className="text-[13px] font-semibold text-fg">Social & link preview (Open Graph)</div>
                <div className="grid gap-4 sm:grid-cols-[200px_1fr] items-center rounded-xl border border-line bg-surface overflow-hidden">
                  <div
                    className="h-28 w-full bg-fill sm:h-full"
                    style={
                      ogImageUrl
                        ? /^(linear|radial|conic)-gradient\(/i.test(ogImageUrl)
                          ? { backgroundImage: ogImageUrl }
                          : { backgroundImage: `url(${ogImageUrl})`, backgroundSize: "cover", backgroundPosition: "center" }
                        : undefined
                    }
                  />
                  <div className="space-y-1 p-3.5">
                    <div className="text-[11px] font-medium text-subtle">
                      {origin.replace(/^https?:\/\//, "")}
                    </div>
                    <div className="truncate text-[14px] font-semibold text-fg">
                      {ogTitle || name}
                    </div>
                    <p className="line-clamp-2 text-xs text-muted">
                      {ogDescription || "Fill out this form on Multies."}
                    </p>
                  </div>
                </div>
              </div>

              {/* Hidden Param & UTM Builder */}
              <div className="space-y-3 border-t border-line pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[13px] font-semibold text-fg">Hidden fields & UTM parameters</h3>
                    <p className="text-xs text-muted">Append query parameters to pre-populate hidden fields and attribution tags.</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={addParamRow}>
                    <IconPlus className="h-3.5 w-3.5" aria-hidden />
                    <span>Add parameter</span>
                  </Button>
                </div>
                <div className="space-y-2">
                  {hiddenParams.map((row) => (
                    <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
                      <Input
                        value={row.key}
                        onChange={(e) => updateParamRow(row.id, "key", e.target.value)}
                        placeholder="Parameter (e.g. utm_source)"
                        aria-label="Hidden parameter name"
                        className="h-8 text-xs"
                      />
                      <Input
                        value={row.value}
                        onChange={(e) => updateParamRow(row.id, "value", e.target.value)}
                        placeholder="Value (e.g. newsletter)"
                        aria-label="Hidden parameter value"
                        className="h-8 text-xs"
                      />
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => removeParamRow(row.id)}
                        aria-label="Remove parameter"
                      >
                        <IconTrash className="h-4 w-4" aria-hidden />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === "embed" && (
            <div role="tabpanel" id="share-v2-panel-embed" aria-labelledby="share-v2-tab-embed" className="space-y-5">
              <fieldset className="space-y-2">
                <legend className="text-[13px] font-semibold text-fg">Choose embed mode</legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  {EMBED_MODES.map((m) => {
                    const selected = embedMode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setEmbedMode(m.id)}
                        aria-pressed={selected}
                        data-testid={`embed-mode-${m.id}`}
                        className={cn(
                          "rounded-xl border p-3 text-left transition-colors",
                          selected ? "border-brand bg-brand-soft/40" : "border-line hover:bg-hover",
                        )}
                      >
                        <div className="text-[13px] font-semibold text-fg">{m.label}</div>
                        <div className="mt-0.5 text-[11.5px] leading-snug text-muted">{m.summary}</div>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              {(hasTriggerOption || hasSideOption) && (
                <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
                  {hasTriggerOption && (
                    <Field label="Trigger button text">
                      {(fp) => (
                        <Input
                          {...fp}
                          value={triggerLabel}
                          maxLength={40}
                          onChange={(e) => setTriggerLabel(e.target.value)}
                          placeholder="Open form"
                          className="h-8 text-xs"
                        />
                      )}
                    </Field>
                  )}
                  {hasSideOption && (
                    <div className="space-y-1.5">
                      <div className="text-[12.5px] font-medium text-fg">Edge position</div>
                      <div className="flex gap-2">
                        {(["right", "left"] as const).map((side) => (
                          <Button
                            key={side}
                            size="sm"
                            variant={position === side ? "primary" : "outline"}
                            onClick={() => setPosition(side)}
                          >
                            {side === "right" ? "Right" : "Left"}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-5 border-y border-line py-3">
                <Switch
                  checked={hideHeaders}
                  onChange={setHideHeaders}
                  label="Hide headers"
                  showLabel
                  testId="embed-toggle-hide-headers"
                />
                <Switch
                  checked={transparentBackground}
                  onChange={setTransparentBackground}
                  label="Transparent background"
                  showLabel
                  testId="embed-toggle-transparent"
                />
                <Switch
                  checked={fullScreenMobile}
                  onChange={setFullScreenMobile}
                  label="Full screen on mobile"
                  showLabel
                  testId="embed-toggle-fullscreen-mobile"
                />
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-lg bg-fill p-0.5">
                    <button
                      type="button"
                      onClick={() => setEmbedLang("html")}
                      className={cn(
                        "rounded-md px-3 py-1 text-xs font-medium transition-colors",
                        embedLang === "html" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                      )}
                      data-testid="embed-lang-html"
                    >
                      HTML
                    </button>
                    <button
                      type="button"
                      onClick={() => setEmbedLang("react")}
                      className={cn(
                        "rounded-md px-3 py-1 text-xs font-medium transition-colors",
                        embedLang === "react" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                      )}
                      data-testid="embed-lang-react"
                    >
                      React / Next.js
                    </button>
                    <button
                      type="button"
                      onClick={() => setEmbedLang("js")}
                      className={cn(
                        "rounded-md px-3 py-1 text-xs font-medium transition-colors",
                        embedLang === "js" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg",
                      )}
                      data-testid="embed-lang-js"
                    >
                      JS Popup API
                    </button>
                  </div>
                  <CopyButton value={embedSnippet} label="Copy snippet" toastText="Embed snippet copied" />
                </div>
                <pre
                  className="max-h-56 overflow-auto rounded-xl bg-fill p-3.5 text-xs leading-relaxed text-fg"
                  data-testid="share-embed-snippet"
                >
                  <code>{embedSnippet}</code>
                </pre>
                <p className="text-xs text-muted">
                  Host page query parameters are forwarded into hidden fields, and the embed emits{" "}
                  <code className="rounded bg-fill px-1 text-[11px]">multies:form:submission</code> on completion.
                </p>
              </div>
            </div>
          )}

          {tab === "email" && (
            <div role="tabpanel" id="share-v2-panel-email" aria-labelledby="share-v2-tab-email" className="space-y-4">
              {emailQuery.isPending ? (
                <Skeleton className="h-64" />
              ) : emailQuery.isError ? (
                <LoadFailure error={emailQuery.error} onRetry={() => void emailQuery.refetch()} />
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[13.5px] font-semibold text-fg">Interactive Question 1 email block</h3>
                      <p className="text-xs text-muted">
                        Paste this table-safe HTML into any newsletter or email campaign. Clicking an answer opens your form pre-filled.
                      </p>
                    </div>
                    <CopyButton
                      value={emailQuery.data.html}
                      label="Copy Email HTML"
                      toastText="Email HTML copied"
                    />
                  </div>
                  <div className="overflow-hidden rounded-xl border border-line bg-white">
                    <iframe
                      title="Email question preview"
                      srcDoc={emailQuery.data.html}
                      sandbox=""
                      className="h-72 w-full border-0"
                    />
                  </div>
                  <details className="rounded-xl bg-fill p-3">
                    <summary className="cursor-pointer text-xs font-medium text-muted">View HTML source</summary>
                    <pre className="mt-2 max-h-40 overflow-auto text-[11px] text-fg">
                      <code>{emailQuery.data.html}</code>
                    </pre>
                  </details>
                </>
              )}
            </div>
          )}

          {tab === "qr" && (
            <div role="tabpanel" id="share-v2-panel-qr" aria-labelledby="share-v2-tab-qr" className="space-y-4">
              <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
                <div className="shrink-0 rounded-2xl border border-line bg-white p-4">
                  <img
                    src={qrSvgUrl}
                    alt={`QR code for ${name}`}
                    className="h-48 w-48"
                    data-testid="share-qr-preview"
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-4 text-center sm:text-left">
                  <div>
                    <h3 className="text-[15px] font-semibold text-fg">Scannable QR code</h3>
                    <p className="mt-1 text-xs leading-relaxed text-muted">
                      Points directly to <span className="break-all font-mono text-fg">{baseUrl}</span>. Ideal for print flyers, event signage, packaging, or presentation slides.
                    </p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
                    <a href={qrPngUrl} download={`${slug}-qr.png`} className={buttonClass("primary", "sm")}>
                      <IconDownload className="h-3.5 w-3.5" aria-hidden />
                      <span>Download PNG</span>
                    </a>
                    <a href={qrSvgUrl} download={`${slug}-qr.svg`} className={buttonClass("outline", "sm")}>
                      <IconDownload className="h-3.5 w-3.5" aria-hidden />
                      <span>Download SVG</span>
                    </a>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === "domain" && (
            <div role="tabpanel" id="share-v2-panel-domain" aria-labelledby="share-v2-tab-domain" className="space-y-5">
              {v2Query.isPending ? (
                <Skeleton className="h-40" />
              ) : (
                <>
                  <form
                    className="space-y-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void saveCustomDomain(currentDomain.trim() || null);
                    }}
                  >
                    <Field
                      label="Custom domain hostname"
                      hint="Use a subdomain such as forms.yourdomain.com. Requests to that host load this form."
                    >
                      {(fp) => (
                        <Input
                          {...fp}
                          value={currentDomain}
                          onChange={(e) => setDomainDraft(e.target.value)}
                          placeholder="forms.example.com"
                          data-testid="share-custom-domain-input"
                        />
                      )}
                    </Field>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" loading={savingDomain} data-testid="share-custom-domain-save">
                        Save domain
                      </Button>
                      {savedDomain && (
                        <Button
                          variant="outline"
                          disabled={savingDomain}
                          onClick={() => void saveCustomDomain(null)}
                        >
                          Remove domain
                        </Button>
                      )}
                    </div>
                  </form>

                  <div className="space-y-3 border-t border-line pt-4 text-xs">
                    <div>
                      <h3 className="text-[13px] font-semibold text-fg">DNS CNAME setup</h3>
                      <p className="mt-0.5 text-muted">
                        Add this CNAME record at your DNS provider. Propagation usually completes in a few minutes.
                      </p>
                    </div>
                    <div className="grid gap-3 rounded-xl bg-fill p-3.5 sm:grid-cols-3">
                      <div>
                        <div className="text-[11px] font-medium text-muted">Type</div>
                        <div className="mt-0.5 font-mono font-semibold text-fg">CNAME</div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-muted">Host</div>
                        <div className="mt-0.5 break-all font-mono text-fg">{currentDomain.trim() || "forms.example.com"}</div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-muted">Target</div>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <span className="truncate font-mono text-fg">forms.multies.si</span>
                          <CopyButton value="forms.multies.si" label="Copy" toastText="CNAME target copied" />
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
