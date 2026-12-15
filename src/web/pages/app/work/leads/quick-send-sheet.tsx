import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { randomUuid } from "@/shared/random";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { EmptyState, Skeleton } from "@/web/components/ui/misc";
import { SlideOverDrawer } from "@/web/components/ui/studio-primitives";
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
  }, [
    open,
    initialTab,
    initialChannel,
    contact.id,
    contact.name,
    contact.phone,
    contact.phoneE164,
    contact.whatsappId,
    contact.email,
  ]);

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
    setBody(
      renderLeadTokens(intro, contact, asset.title).replace(
        `[Tracked link: ${asset.title}]`,
        "{{link}}",
      ),
    );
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
      toast.success(
        `Message sent via ${CHANNEL_OPTIONS.find((c) => c.id === channel)?.label ?? channel}.`,
      );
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
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      size="lg"
      title={`Quick Send to ${displayName}`}
      description="Pick a saved message, brochure, or micro-page. Merge tokens fill automatically."
      testId="quick-send-sheet"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            variant="primary"
            disabled={!body.trim() || missingTarget}
            loading={sendMutation.isPending}
            onClick={() => sendMutation.mutate()}
            data-testid="quick-send-submit-btn"
          >
            {justSent ? <IconCheck className="h-4 w-4" /> : <IconSend className="h-4 w-4" />}
            Send via {activeChannelLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {/* Channel segmented control */}
        <div
          className="grid grid-cols-4 gap-1 rounded-xl bg-fill p-1"
          role="radiogroup"
          aria-label="Send channel"
        >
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
                  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors",
                  active
                    ? "bg-surface text-fg shadow-card"
                    : "text-muted hover:text-fg",
                )}
                data-testid={`quick-send-channel-${opt.id}`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{opt.label}</span>
              </button>
            );
          })}
        </div>

        {/* Auto-follow-up prompt after sending */}
        {justSent && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-ok-soft/60 px-4 py-3"
            data-testid="quick-send-followup-banner"
          >
            <div className="flex items-center gap-2 text-xs text-fg">
              <IconCalendarClock className="h-4 w-4 shrink-0 text-ok" />
              <span className="font-medium">
                Schedule a follow-up for 3 days from now at 9:00 AM?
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

        {/* Content picker header: editorial underline tabs + search */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line">
            <div className="flex items-center gap-5" role="tablist" data-tab-style="underline" aria-label="Quick Send content type">
              {(
                [
                  { id: "messages", label: "Messages", count: templates.length },
                  { id: "files", label: "Files", count: files.length },
                  { id: "pages", label: "Micro-Pages", count: pages.length },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    "-mb-px border-b-2 pb-2.5 text-[13px] transition-colors",
                    tab === item.id
                      ? "border-brand font-medium text-fg"
                      : "border-transparent text-muted hover:text-fg",
                  )}
                  data-testid={`quick-send-tab-${item.id}`}
                >
                  {item.label}
                  <span className="ml-1.5 text-[11.5px] tabular-nums text-subtle">{item.count}</span>
                </button>
              ))}
            </div>

            <div className="relative mb-2 w-full sm:w-48">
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

          {/* Hairline item picker list */}
          <div className="max-h-56 divide-y divide-line overflow-y-auto rounded-xl bg-fill/35">
            {tab === "messages" &&
              (templatesQuery.isPending ? (
                <div className="p-3">
                  <Skeleton className="h-16" />
                </div>
              ) : filteredTemplates.length === 0 ? (
                <EmptyState
                  icon={<IconTemplate />}
                  title="No saved message templates"
                  body="Write a custom reply below or save scripts in Sales Content."
                  className="py-6"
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
                        "flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left transition-colors",
                        selected ? "bg-brand-soft/45" : "hover:bg-hover/60",
                      )}
                      data-testid={`quick-send-template-${tpl.id}`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-fg">{tpl.title}</p>
                        <p className="mt-0.5 line-clamp-1 text-xs text-muted">{tpl.body}</p>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 pt-0.5 text-[11.5px] font-medium",
                          sentBefore ? "text-warn" : "text-ok",
                        )}
                      >
                        {sentBefore ? "Sent before" : "New"}
                      </span>
                    </button>
                  );
                })
              ))}

            {tab === "files" &&
              (assetsQuery.isPending ? (
                <div className="p-3">
                  <Skeleton className="h-16" />
                </div>
              ) : filteredFiles.length === 0 ? (
                <EmptyState
                  icon={<IconFilePdf />}
                  title="No tracked files yet"
                  body="Upload PDFs or tracked links in Sales Content to share them with dwell tracking."
                  className="py-6"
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
                        "flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors",
                        selected ? "bg-brand-soft/45" : "hover:bg-hover/60",
                      )}
                      data-testid={`quick-send-file-${asset.id}`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <IconFilePdf className="h-4 w-4 shrink-0 text-brand-hover" />
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-medium text-fg">{asset.title}</p>
                          {asset.fileName && (
                            <p className="truncate text-xs text-muted">{asset.fileName}</p>
                          )}
                        </div>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 text-[11.5px] font-medium",
                          sentBefore ? "text-warn" : "text-ok",
                        )}
                      >
                        {sentBefore ? "Sent before" : "New"}
                      </span>
                    </button>
                  );
                })
              ))}

            {tab === "pages" &&
              (assetsQuery.isPending ? (
                <div className="p-3">
                  <Skeleton className="h-16" />
                </div>
              ) : filteredPages.length === 0 ? (
                <EmptyState
                  icon={<IconGlobe />}
                  title="No micro-pages yet"
                  body="Create personalized micro-pages in Sales Content to greet each lead by name."
                  className="py-6"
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
                        "flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors",
                        selected ? "bg-brand-soft/45" : "hover:bg-hover/60",
                      )}
                      data-testid={`quick-send-page-${page.id}`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <IconGlobe className="h-4 w-4 shrink-0 text-brand-hover" />
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-medium text-fg">{page.title}</p>
                          {page.description && (
                            <p className="truncate text-xs text-muted">{page.description}</p>
                          )}
                        </div>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 text-[11.5px] font-medium",
                          sentBefore ? "text-warn" : "text-ok",
                        )}
                      >
                        {sentBefore ? "Sent before" : "New"}
                      </span>
                    </button>
                  );
                })
              ))}
          </div>
        </div>

        {/* Editable live merged message */}
        <div className="space-y-3 border-t border-line pt-4">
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

          <Field label="Tracked file or micro-page attachment (optional)">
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

          <Field label="Personalized message">
            {(props) => (
              <Textarea
                {...props}
                rows={5}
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
        </div>
      </div>
    </SlideOverDrawer>
  );
}
