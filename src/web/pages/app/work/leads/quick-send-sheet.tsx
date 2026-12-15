import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { randomUuid } from "@/shared/random";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, EmptyState, Skeleton } from "@/web/components/ui/misc";
import {
  IconCalendarClock,
  IconCheck,
  IconExternalLink,
  IconFilePdf,
  IconGlobe,
  IconMail,
  IconMessageCircle,
  IconSearch,
  IconSend,
  IconTemplate,
  IconWhatsapp,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import {
  renderLeadTokens,
  type TemplateOption,
  type TrackedAssetOption,
} from "./outreach-composer";
import type { LeadRecord } from "./lead-detail-panel";
import { followUpPresets } from "./lead-format";

export type QuickSendTab = "messages" | "files" | "pages";
export type QuickSendChannel = "whatsapp" | "whatsapp_link" | "email" | "sms";

export interface QuickSendSheetProps {
  open: boolean;
  onClose: () => void;
  contact: LeadRecord;
  initialTab?: QuickSendTab;
  initialChannel?: QuickSendChannel;
  timelineEvents?: Array<{
    kind: string;
    title?: string;
    summary?: string;
    metadata?: Record<string, unknown>;
  }>;
  trackedViews?: Array<{ assetId: string; viewCount: number }>;
  onSent?: () => void;
}

const CHANNEL_OPTIONS: ReadonlyArray<{
  id: QuickSendChannel;
  label: string;
  icon: typeof IconWhatsapp;
}> = [
  { id: "whatsapp", label: "WhatsApp", icon: IconWhatsapp },
  { id: "whatsapp_link", label: "WA Link", icon: IconExternalLink },
  { id: "email", label: "Email", icon: IconMail },
  { id: "sms", label: "SMS", icon: IconMessageCircle },
];

export function QuickSendSheet({
  open,
  onClose,
  contact,
  initialTab = "messages",
  initialChannel = "whatsapp",
  timelineEvents = [],
  trackedViews = [],
  onSent,
}: QuickSendSheetProps) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<QuickSendTab>(initialTab);
  const [channel, setChannel] = useState<QuickSendChannel>(initialChannel);
  const [search, setSearch] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedAssetId, setSelectedAssetId] = useState<string>("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [justSent, setJustSent] = useState(false);

  const displayName =
    contact.name?.trim() || contact.phoneE164 || contact.phone || contact.email || "Lead";

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    const hasPhone = Boolean(contact.phoneE164 || contact.phone || contact.whatsappId);
    const defaultChan: QuickSendChannel =
      initialChannel === "email" || (!hasPhone && contact.email)
        ? "email"
        : initialChannel;
    setChannel(defaultChan);
    setSearch("");
    setSelectedTemplateId(null);
    setSelectedAssetId("");
    setSubject("");
    setBody(`Hi ${contact.name?.trim() || "there"}, thanks for reaching out. How can I help today?`);
    setJustSent(false);
  }, [open, initialTab, initialChannel, contact.id, contact.name, contact.phone, contact.phoneE164, contact.whatsappId, contact.email]);

  const templatesQuery = useQuery({
    queryKey: ["crm-engage-templates"],
    queryFn: async () => {
      const res = await api.get<{ templates?: TemplateOption[]; items?: TemplateOption[] }>(
        "/crm/engage/templates",
      );
      return res.templates ?? res.items ?? [];
    },
    enabled: open,
    staleTime: 30_000,
  });

  const assetsQuery = useQuery({
    queryKey: ["crm-engage-assets"],
    queryFn: async () => {
      const res = await api.get<{ assets?: TrackedAssetOption[]; items?: TrackedAssetOption[] }>(
        "/crm/engage/assets",
      );
      return res.assets ?? res.items ?? [];
    },
    enabled: open,
    staleTime: 30_000,
  });

  const templates = useMemo(() => templatesQuery.data ?? [], [templatesQuery.data]);
  const assets = useMemo(() => assetsQuery.data ?? [], [assetsQuery.data]);
  const files = useMemo(() => assets.filter((a) => a.kind === "pdf" || a.kind === "link"), [assets]);
  const pages = useMemo(() => assets.filter((a) => a.kind === "page"), [assets]);

  // Determine which templates and assets were already sent to this lead
  const sentAssetIds = useMemo(() => {
    const ids = new Set<string>();
    for (const v of trackedViews) ids.add(v.assetId);
    for (const ev of timelineEvents) {
      const metaAssetId = typeof ev.metadata?.assetId === "string" ? ev.metadata.assetId : null;
      if (metaAssetId) ids.add(metaAssetId);
    }
    return ids;
  }, [trackedViews, timelineEvents]);

  const sentTextBlobs = useMemo(() => {
    return timelineEvents
      .filter((ev) => ev.kind.includes("outreach") || ev.kind.includes("activity"))
      .map((ev) => `${ev.title ?? ""} ${ev.summary ?? ""}`.toLowerCase());
  }, [timelineEvents]);

  const wasTemplateSentBefore = (tpl: TemplateOption) => {
    const mergedSnippet = renderLeadTokens(tpl.body, contact).trim().slice(0, 36).toLowerCase();
    const titleLower = tpl.title.trim().toLowerCase();
    return sentTextBlobs.some(
      (blob) =>
        (mergedSnippet.length > 10 && blob.includes(mergedSnippet)) ||
        (titleLower.length > 3 && blob.includes(titleLower)),
    );
  };

  const q = search.trim().toLowerCase();
  const filteredTemplates = useMemo(
    () =>
      templates.filter(
        (t) =>
          !q ||
          t.title.toLowerCase().includes(q) ||
          t.body.toLowerCase().includes(q),
      ),
    [templates, q],
  );
  const filteredFiles = useMemo(
    () =>
      files.filter(
        (a) =>
          !q ||
          a.title.toLowerCase().includes(q) ||
          (a.description ?? "").toLowerCase().includes(q),
      ),
    [files, q],
  );
  const filteredPages = useMemo(
    () =>
      pages.filter(
        (a) =>
          !q ||
          a.title.toLowerCase().includes(q) ||
          (a.description ?? "").toLowerCase().includes(q),
      ),
    [pages, q],
  );

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === selectedAssetId) ?? null,
    [assets, selectedAssetId],
  );

  const handlePickTemplate = (tpl: TemplateOption) => {
    setSelectedTemplateId(tpl.id);
    setSubject(renderLeadTokens(tpl.subject || "", contact, selectedAsset?.title ?? null));
    setBody(renderLeadTokens(tpl.body, contact, selectedAsset?.title ?? null));
    setJustSent(false);
  };

  const handlePickAsset = (asset: TrackedAssetOption) => {
    setSelectedAssetId(asset.id);
    const intro = `Hi ${contact.name?.trim() || "there"}, sharing ${asset.title} for your review: {{link}}`;
    setBody(renderLeadTokens(intro, contact, asset.title).replace(`[Tracked link: ${asset.title}]`, "{{link}}"));
    if (channel === "email" && !subject.trim()) {
      setSubject(`${asset.title} for ${contact.name?.trim() || "you"}`);
    }
    setJustSent(false);
  };

  const sendMutation = useMutation({
    mutationFn: () =>
      api.post<{
        ok?: boolean;
        outboundId?: string;
        handoffUrl?: string | null;
      }>("/crm/engage/outreach/send", {
        requestId: `qs-${randomUuid()}`,
        contactId: contact.id,
        channel,
        body: body.trim(),
        subject: channel === "email" ? subject.trim() || `Follow-up for ${displayName}` : undefined,
        assetId: selectedAssetId || undefined,
        humanInitiated: true,
      }),
    onSuccess: (res) => {
      if (res.handoffUrl && typeof window !== "undefined") {
        window.open(res.handoffUrl, "_blank", "noopener,noreferrer");
      }
      toast.success(`Message sent via ${CHANNEL_OPTIONS.find((c) => c.id === channel)?.label ?? channel}.`);
      setJustSent(true);
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["contacts"] });
      void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
      void qc.invalidateQueries({ queryKey: ["crm-contact-tracked-views", contact.id] });
      onSent?.();
    },
    onError: (err) => showError(err as Error),
  });

  const followUpMutation = useMutation({
    mutationFn: (iso: string) =>
      api.put(`/crm/leads/contacts/${encodeURIComponent(contact.id)}/follow-up`, {
        followUpAt: iso,
      }),
    onSuccess: () => {
      toast.success("Follow-up scheduled.");
      void qc.invalidateQueries({ queryKey: ["crm-leads"] });
      void qc.invalidateQueries({ queryKey: ["crm-contact-timeline", contact.id] });
      onSent?.();
      onClose();
    },
    onError: (err) => showError(err as Error),
  });

  const presets = useMemo(() => followUpPresets(new Date(), 9), []);
  const threeDaysPreset = presets.find((p) => p.id === "three_days") ?? presets[3]!;
  const tomorrowPreset = presets.find((p) => p.id === "tomorrow") ?? presets[2]!;
  const activeChannelLabel = CHANNEL_OPTIONS.find((c) => c.id === channel)?.label ?? "WhatsApp";
  const missingTarget =
    channel === "email"
      ? !contact.email
      : !contact.phoneE164 && !contact.phone && !contact.whatsappId;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Quick Send to ${displayName}`}
      description="Pick a saved message, PDF, or micro-page. Tokens merge automatically and Uncontacted clears on send."
      className="max-w-2xl"
    >
      <div className="space-y-4" data-testid="quick-send-sheet">
        {/* Channel selector pills */}
        <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Send channel">
          {CHANNEL_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = channel === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setChannel(opt.id)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors",
                  active
                    ? "border-brand bg-brand-soft text-brand-hover"
                    : "border-line bg-surface text-muted hover:text-fg",
                )}
                data-testid={`quick-send-channel-${opt.id}`}
              >
                <Icon className="h-3.5 w-3.5" />
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Auto-Follow-Up banner after sending */}
        {justSent && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ok/30 bg-ok-soft/60 p-3.5"
            data-testid="quick-send-followup-banner"
          >
            <div className="flex items-center gap-2 text-xs text-fg">
              <IconCalendarClock className="h-4 w-4 shrink-0 text-ok" />
              <span className="font-medium">
                Schedule follow-up for 3 days from now (9:00 AM)?
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="primary"
                loading={followUpMutation.isPending}
                onClick={() => followUpMutation.mutate(threeDaysPreset.iso)}
                data-testid="quick-send-followup-3d"
              >
                Set 3 days
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={followUpMutation.isPending}
                onClick={() => followUpMutation.mutate(tomorrowPreset.iso)}
              >
                Tomorrow
              </Button>
              <Button size="sm" variant="ghost" onClick={onClose}>
                Skip
              </Button>
            </div>
          </div>
        )}

        {/* Tabs + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-lg bg-fill p-0.5" role="tablist" aria-label="Quick Send content type">
            {(
              [
                { id: "messages", label: `Messages (${templates.length})` },
                { id: "files", label: `Tracked Files (${files.length})` },
                { id: "pages", label: `Micro-Pages (${pages.length})` },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  tab === item.id ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg",
                )}
                data-testid={`quick-send-tab-${item.id}`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-52">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
            <Input
              aria-label="Filter content"
              placeholder="Search items..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>

        {/* Item Picker List */}
        <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-xl border border-line bg-fill/25 p-2">
          {tab === "messages" && (
            templatesQuery.isPending ? (
              <Skeleton className="h-20" />
            ) : filteredTemplates.length === 0 ? (
              <EmptyState
                icon={<IconTemplate />}
                title="No saved message templates"
                body="Type a message below or save reusable scripts in Content Library."
                className="py-5"
              />
            ) : (
              filteredTemplates.map((tpl) => {
                const sentBefore = wasTemplateSentBefore(tpl);
                const selected = selectedTemplateId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => handlePickTemplate(tpl)}
                    className={cn(
                      "flex w-full items-start justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors",
                      selected
                        ? "border-brand bg-brand-soft/35"
                        : "border-transparent bg-surface hover:border-line-strong",
                    )}
                    data-testid={`quick-send-template-${tpl.id}`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-fg">{tpl.title}</p>
                      <p className="mt-0.5 line-clamp-1 text-[11.5px] text-muted">{tpl.body}</p>
                    </div>
                    <Badge tone={sentBefore ? "warn" : "ok"} className="shrink-0 text-[10.5px]">
                      {sentBefore ? "Sent before" : "Not sent yet"}
                    </Badge>
                  </button>
                );
              })
            )
          )}

          {tab === "files" && (
            assetsQuery.isPending ? (
              <Skeleton className="h-20" />
            ) : filteredFiles.length === 0 ? (
              <EmptyState
                icon={<IconFilePdf />}
                title="No tracked files yet"
                body="Upload PDFs or tracked links in Content Library to share them with dwell tracking."
                className="py-5"
              />
            ) : (
              filteredFiles.map((asset) => {
                const sentBefore = sentAssetIds.has(asset.id);
                const selected = selectedAssetId === asset.id;
                return (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => handlePickAsset(asset)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors",
                      selected
                        ? "border-brand bg-brand-soft/35"
                        : "border-transparent bg-surface hover:border-line-strong",
                    )}
                    data-testid={`quick-send-file-${asset.id}`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <IconFilePdf className="h-4 w-4 shrink-0 text-brand-hover" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-fg">{asset.title}</p>
                        {asset.fileName && (
                          <p className="truncate text-[11px] text-muted">{asset.fileName}</p>
                        )}
                      </div>
                    </div>
                    <Badge tone={sentBefore ? "warn" : "ok"} className="shrink-0 text-[10.5px]">
                      {sentBefore ? "Sent before" : "Not sent yet"}
                    </Badge>
                  </button>
                );
              })
            )
          )}

          {tab === "pages" && (
            assetsQuery.isPending ? (
              <Skeleton className="h-20" />
            ) : filteredPages.length === 0 ? (
              <EmptyState
                icon={<IconGlobe />}
                title="No micro-pages yet"
                body="Create personalized micro-pages in Content Library to greet each lead by name."
                className="py-5"
              />
            ) : (
              filteredPages.map((page) => {
                const sentBefore = sentAssetIds.has(page.id);
                const selected = selectedAssetId === page.id;
                return (
                  <button
                    key={page.id}
                    type="button"
                    onClick={() => handlePickAsset(page)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors",
                      selected
                        ? "border-brand bg-brand-soft/35"
                        : "border-transparent bg-surface hover:border-line-strong",
                    )}
                    data-testid={`quick-send-page-${page.id}`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <IconGlobe className="h-4 w-4 shrink-0 text-brand-hover" />
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-fg">{page.title}</p>
                        {page.description && (
                          <p className="truncate text-[11px] text-muted">{page.description}</p>
                        )}
                      </div>
                    </div>
                    <Badge tone={sentBefore ? "warn" : "ok"} className="shrink-0 text-[10.5px]">
                      {sentBefore ? "Sent before" : "Not sent yet"}
                    </Badge>
                  </button>
                );
              })
            )
          )}
        </div>

        {/* Editable live merged preview */}
        <div className="space-y-2.5">
          {channel === "email" && (
            <Field label="Email subject">
              {(props) => (
                <Input
                  {...props}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={`Quick follow-up for ${displayName}`}
                />
              )}
            </Field>
          )}

          <Field label="Optional tracked file or micro-page attachment">
            {(props) => (
              <Select
                {...props}
                value={selectedAssetId}
                onChange={(e) => setSelectedAssetId(e.target.value)}
              >
                <option value="">No tracked attachment</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    [{a.kind.toUpperCase()}] {a.title}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          <Field label="Live personalized message">
            {(props) => (
              <Textarea
                {...props}
                rows={4}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write or pick a message..."
                data-testid="quick-send-message-input"
              />
            )}
          </Field>

          {missingTarget && (
            <p className="text-xs text-warn">
              This lead does not have {channel === "email" ? "an email address" : "a phone number"} saved yet.
            </p>
          )}

          <Button
            variant="primary"
            className="w-full"
            disabled={!body.trim() || missingTarget}
            loading={sendMutation.isPending}
            onClick={() => sendMutation.mutate()}
            data-testid="quick-send-submit-btn"
          >
            {justSent ? <IconCheck className="h-4 w-4" /> : <IconSend className="h-4 w-4" />}
            Send via {activeChannelLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
