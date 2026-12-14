import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Card, CopyButton, EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import {
  IconCheck,
  IconExternalLink,
  IconFilePdf,
  IconFolder,
  IconFolderPlus,
  IconGlobe,
  IconLink,
  IconPause,
  IconPlay,
  IconPlus,
  IconRepeat,
  IconSearch,
  IconTemplate,
  IconTrash,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { renderLeadTokens } from "./outreach-composer";

type LibraryTab = "sequences" | "templates" | "files" | "pages";
type TemplateChannel = "whatsapp" | "email" | "sms" | "call";

interface ContentFolder {
  id: string;
  name: string;
  kind: string;
  createdAt?: string;
}

interface SequenceRow {
  id: string;
  name: string;
  description: string;
  status: "active" | "paused" | "archived";
  stopOnReply: boolean;
  timezone: string;
  steps?: Array<{ id: string; kind: string; title: string; delayMs: number }>;
  stepsJson?: string;
}

interface MessageTemplateRow {
  id: string;
  folderId: string | null;
  title: string;
  channel: TemplateChannel;
  subject: string;
  body: string;
  useCount: number;
  updatedAt?: string;
}

interface TrackedAssetRow {
  id: string;
  folderId: string | null;
  kind: "pdf" | "page" | "link";
  title: string;
  description: string;
  fileKey: string | null;
  fileName: string | null;
  mimeType: string | null;
  pageCount: number | null;
  pageBlocksJson: string | null;
  externalUrl: string | null;
  createdAt?: string;
}

interface ContactOption {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
}

interface MicroPageDraftBlock {
  localId: string;
  type: "heading" | "paragraph" | "cta" | "image";
  text: string;
  url: string;
}

const TEMPLATE_TOKENS = [
  { token: "@clientName", desc: "Lead full name (falls back to 'there')" },
  { token: "{{contact.name}}", desc: "Contact full name" },
  { token: "{{contact.email}}", desc: "Contact email address" },
  { token: "{{contact.phone}}", desc: "Contact phone number" },
  { token: "{{sender.name}}", desc: "Your name" },
  { token: "{{link}}", desc: "Auto-injected tracked PDF or micro-page link" },
] as const;

const SAMPLE_PREVIEW_CONTACT = {
  name: "Maya Patel",
  email: "maya@harbourstudio.com.au",
  phone: "+61412345678",
  phoneE164: "+61412345678",
  company: { id: "cmp-demo", name: "Harbour Studio" },
};

function countSequenceSteps(seq: SequenceRow): number {
  if (Array.isArray(seq.steps)) return seq.steps.length;
  if (!seq.stepsJson) return 0;
  try {
    const parsed: unknown = JSON.parse(seq.stepsJson);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function countPageBlocks(raw: string | null): number {
  if (!raw) return 0;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export function ContentLibraryPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<LibraryTab>("templates");
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [newFolderName, setNewFolderName] = useState("");
  const [addingFolder, setAddingFolder] = useState(false);

  // Create template modal
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [tplTitle, setTplTitle] = useState("");
  const [tplChannel, setTplChannel] = useState<TemplateChannel>("whatsapp");
  const [tplFolderId, setTplFolderId] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplBody, setTplBody] = useState("Hi @clientName, thanks for reaching out. Here is the overview: {{link}}");
  const tplBodyRef = useRef<HTMLTextAreaElement>(null);

  // Create PDF / Link modal
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [fileKind, setFileKind] = useState<"pdf" | "link">("pdf");
  const [fileTitle, setFileTitle] = useState("");
  const [fileDesc, setFileDesc] = useState("");
  const [fileFolderId, setFileFolderId] = useState("");
  const [fileExternalUrl, setFileExternalUrl] = useState("");
  const [fileName, setFileName] = useState("");
  const [filePageCount, setFilePageCount] = useState("5");

  // Create Dynamic Micro-Page modal
  const [pageModalOpen, setPageModalOpen] = useState(false);
  const [pageTitle, setPageTitle] = useState("Proposal for @clientName");
  const [pageDesc, setPageDesc] = useState("Personalized summary and next steps.");
  const [pageFolderId, setPageFolderId] = useState("");
  const [pageBlocks, setPageBlocks] = useState<MicroPageDraftBlock[]>([
    {
      localId: "blk-1",
      type: "heading",
      text: "Prepared for @clientName",
      url: "",
    },
    {
      localId: "blk-2",
      type: "paragraph",
      text: "Thanks for connecting with us. Below are the details tailored for {{contact.name}}.",
      url: "",
    },
    {
      localId: "blk-3",
      type: "cta",
      text: "Book a 15-minute call",
      url: "https://multies.si",
    },
  ]);

  // Share / Generate Tracked Link modal
  const [shareAsset, setShareAsset] = useState<TrackedAssetRow | null>(null);
  const [shareContactId, setShareContactId] = useState("");
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);

  const foldersQuery = useQuery({
    queryKey: ["crm-engage-folders"],
    queryFn: async () => (await api.get<{ folders: ContentFolder[] }>("/crm/engage/folders")).folders,
  });

  const sequencesQuery = useQuery({
    queryKey: ["crm-engage-sequences"],
    queryFn: async () => (await api.get<{ sequences: SequenceRow[] }>("/crm/engage/sequences")).sequences,
  });

  const templatesQuery = useQuery({
    queryKey: ["crm-engage-templates"],
    queryFn: async () =>
      (await api.get<{ templates: MessageTemplateRow[] }>("/crm/engage/templates")).templates,
  });

  const assetsQuery = useQuery({
    queryKey: ["crm-engage-assets"],
    queryFn: async () =>
      (await api.get<{ assets: TrackedAssetRow[] }>("/crm/engage/assets")).assets,
  });

  const contactsQuery = useQuery({
    queryKey: ["contacts", "picker"],
    queryFn: async () =>
      (await api.get<{ contacts: ContactOption[] }>("/contacts?limit=100")).contacts,
    enabled: Boolean(shareAsset),
    staleTime: 60_000,
  });

  const createFolderMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string }>("/crm/engage/folders", {
        name: newFolderName.trim(),
        kind: "all",
      }),
    onSuccess: () => {
      setNewFolderName("");
      setAddingFolder(false);
      toast.success("Folder created.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-folders"] });
    },
    onError: (err) => showError(err as Error),
  });

  const createTemplateMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string }>("/crm/engage/templates", {
        folderId: tplFolderId || selectedFolderId || null,
        title: tplTitle.trim(),
        channel: tplChannel,
        subject: tplChannel === "email" ? tplSubject.trim() : "",
        body: tplBody,
      }),
    onSuccess: () => {
      toast.success("Message template saved.");
      setTplTitle("");
      setTplSubject("");
      setTemplateModalOpen(false);
      void qc.invalidateQueries({ queryKey: ["crm-engage-templates"] });
    },
    onError: (err) => showError(err as Error),
  });

  const deleteTemplateMutation = useMutation({
    mutationFn: (id: string) => api.del(`/crm/engage/templates/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success("Template deleted.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-templates"] });
    },
    onError: (err) => showError(err as Error),
  });

  const createFileAssetMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string }>("/crm/engage/assets", {
        folderId: fileFolderId || selectedFolderId || null,
        kind: fileKind,
        title: fileTitle.trim(),
        description: fileDesc.trim(),
        fileName: fileKind === "pdf" ? fileName.trim() || `${fileTitle.trim()}.pdf` : null,
        mimeType: fileKind === "pdf" ? "application/pdf" : null,
        pageCount: fileKind === "pdf" ? Math.max(1, Number(filePageCount) || 1) : null,
        externalUrl: fileExternalUrl.trim() || null,
      }),
    onSuccess: () => {
      toast.success(fileKind === "pdf" ? "Tracked PDF added." : "Tracked link added.");
      setFileTitle("");
      setFileDesc("");
      setFileExternalUrl("");
      setFileName("");
      setFileModalOpen(false);
      void qc.invalidateQueries({ queryKey: ["crm-engage-assets"] });
    },
    onError: (err) => showError(err as Error),
  });

  const createMicroPageMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string }>("/crm/engage/assets", {
        folderId: pageFolderId || selectedFolderId || null,
        kind: "page",
        title: pageTitle.trim(),
        description: pageDesc.trim(),
        pageBlocks: pageBlocks.map((b) => ({
          type: b.type,
          text: b.text,
          ...(b.url.trim() ? { url: b.url.trim() } : {}),
        })),
      }),
    onSuccess: () => {
      toast.success("Dynamic micro-page created.");
      setPageModalOpen(false);
      void qc.invalidateQueries({ queryKey: ["crm-engage-assets"] });
    },
    onError: (err) => showError(err as Error),
  });

  const deleteAssetMutation = useMutation({
    mutationFn: (id: string) => api.del(`/crm/engage/assets/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success("Tracked asset deleted.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-assets"] });
    },
    onError: (err) => showError(err as Error),
  });

  const generateLinkMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string; token: string; path: string; url: string }>("/crm/engage/tracked-links", {
        assetId: shareAsset!.id,
        contactId: shareContactId,
      }),
    onSuccess: (res) => {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      setGeneratedLink(res.url || `${origin}${res.path}`);
      toast.success("Per-lead tracked link ready.");
    },
    onError: (err) => showError(err as Error),
  });

  const toggleSequenceMutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "pause" | "resume" }) =>
      api.post(`/crm/engage/sequences/${encodeURIComponent(id)}/${action}`, {}),
    onSuccess: (_data, vars) => {
      toast.success(vars.action === "pause" ? "Sequence paused." : "Sequence resumed.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-sequences"] });
    },
    onError: (err) => showError(err as Error),
  });

  const folders = foldersQuery.data ?? [];
  const q = search.trim().toLowerCase();

  const filteredSequences = useMemo(() => {
    const list = sequencesQuery.data ?? [];
    if (!q) return list;
    return list.filter(
      (s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q),
    );
  }, [sequencesQuery.data, q]);

  const filteredTemplates = useMemo(() => {
    const list = templatesQuery.data ?? [];
    return list.filter((t) => {
      if (selectedFolderId && t.folderId !== selectedFolderId) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.body.toLowerCase().includes(q) ||
        t.channel.toLowerCase().includes(q)
      );
    });
  }, [templatesQuery.data, selectedFolderId, q]);

  const filteredFiles = useMemo(() => {
    const list = (assetsQuery.data ?? []).filter((a) => a.kind === "pdf" || a.kind === "link");
    return list.filter((a) => {
      if (selectedFolderId && a.folderId !== selectedFolderId) return false;
      if (!q) return true;
      return (
        a.title.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        (a.fileName ?? "").toLowerCase().includes(q)
      );
    });
  }, [assetsQuery.data, selectedFolderId, q]);

  const filteredPages = useMemo(() => {
    const list = (assetsQuery.data ?? []).filter((a) => a.kind === "page");
    return list.filter((a) => {
      if (selectedFolderId && a.folderId !== selectedFolderId) return false;
      if (!q) return true;
      return a.title.toLowerCase().includes(q) || a.description.toLowerCase().includes(q);
    });
  }, [assetsQuery.data, selectedFolderId, q]);

  const insertTokenIntoTemplate = (token: string) => {
    const el = tplBodyRef.current;
    if (!el) {
      setTplBody((prev) => `${prev}${prev.endsWith(" ") || !prev ? "" : " "}${token}`);
      return;
    }
    const start = el.selectionStart ?? tplBody.length;
    const end = el.selectionEnd ?? tplBody.length;
    const next = `${tplBody.slice(0, start)}${token}${tplBody.slice(end)}`;
    setTplBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const openPrimaryCreate = () => {
    if (tab === "templates") setTemplateModalOpen(true);
    else if (tab === "files") setFileModalOpen(true);
    else if (tab === "pages") setPageModalOpen(true);
  };

  return (
    <div data-testid="content-library-page">
      <PageHeader
        title="Content Library"
        description="Reusable follow-up sequences, personalized message templates, tracked PDFs, and dynamic micro-pages."
        actions={
          tab === "sequences" ? (
            <Link
              to="/app/leads/actions"
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-brand-fg hover:bg-brand-press"
            >
              <IconRepeat className="h-4 w-4" />
              Manage sequences
            </Link>
          ) : (
            <Button onClick={openPrimaryCreate} data-testid="content-library-create-btn">
              <IconPlus className="h-4 w-4" />
              {tab === "templates"
                ? "New template"
                : tab === "files"
                  ? "Add tracked PDF / file"
                  : "New micro-page"}
            </Button>
          )
        }
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[220px_1fr]">
        {/* Folder sidebar */}
        <aside aria-label="Content folders" className="space-y-2" data-testid="content-folder-sidebar">
          <Card className="p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-subtle">Folders</h2>
              <button
                type="button"
                onClick={() => setAddingFolder((v) => !v)}
                className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg"
                aria-label="New folder"
                data-testid="new-folder-toggle"
              >
                <IconFolderPlus className="h-4 w-4" />
              </button>
            </div>

            {addingFolder && (
              <form
                className="mb-2 flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (newFolderName.trim()) createFolderMutation.mutate();
                }}
              >
                <Input
                  aria-label="Folder name"
                  placeholder="Folder name..."
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  className="h-8 text-xs"
                />
                <Button
                  size="sm"
                  type="submit"
                  loading={createFolderMutation.isPending}
                  className="h-8 px-2 text-xs"
                >
                  Add
                </Button>
              </form>
            )}

            <nav className="space-y-0.5">
              <button
                type="button"
                onClick={() => setSelectedFolderId(null)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors",
                  selectedFolderId === null
                    ? "bg-brand-soft font-medium text-brand-hover"
                    : "text-muted hover:bg-hover hover:text-fg",
                )}
              >
                <IconFolder className="h-4 w-4 shrink-0" />
                <span className="truncate">All folders</span>
              </button>
              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => setSelectedFolderId(folder.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors",
                    selectedFolderId === folder.id
                      ? "bg-brand-soft font-medium text-brand-hover"
                      : "text-muted hover:bg-hover hover:text-fg",
                  )}
                >
                  <IconFolder className="h-4 w-4 shrink-0" />
                  <span className="truncate">{folder.name}</span>
                </button>
              ))}
            </nav>
          </Card>
        </aside>

        {/* Main tabs and content */}
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ScrollRow
              role="tablist"
              aria-label="Content library sections"
              activeKey={tab}
              outerClassName="w-full sm:w-auto"
              className="flex rounded-lg bg-fill p-0.5 [&>*]:shrink-0 [&>*]:whitespace-nowrap"
            >
              {(
                [
                  { id: "sequences", label: "Sequences" },
                  { id: "templates", label: "Message Templates" },
                  { id: "files", label: "Tracked PDFs & Files" },
                  { id: "pages", label: "Dynamic Micro-Pages" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-[13px] max-sm:min-h-11",
                    tab === item.id
                      ? "bg-surface font-medium text-fg shadow-card"
                      : "text-muted hover:text-fg",
                  )}
                  data-testid={`library-tab-${item.id}`}
                >
                  {item.label}
                </button>
              ))}
            </ScrollRow>

            <div className="relative w-full sm:w-60">
              <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
              <Input
                aria-label="Search content library"
                placeholder="Search library..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 pl-9"
              />
            </div>
          </div>

          {/* Tab 1: Sequences */}
          {tab === "sequences" && (
            sequencesQuery.isPending ? (
              <Skeleton className="h-40" />
            ) : filteredSequences.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<IconRepeat />}
                  title="No sequences match"
                  body="Create multi-step follow-up sequences in Actions and Sequences."
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredSequences.map((seq) => {
                  const paused = seq.status === "paused";
                  return (
                    <Card key={seq.id} className="flex flex-col justify-between p-4">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-fg">{seq.name}</h3>
                          <Badge tone={paused ? "warn" : "ok"} dot>
                            {seq.status}
                          </Badge>
                        </div>
                        {seq.description && (
                          <p className="mt-1 text-xs text-muted">{seq.description}</p>
                        )}
                      </div>
                      <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5 text-xs">
                        <span className="text-subtle">
                          {countSequenceSteps(seq)} steps | {seq.timezone}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            toggleSequenceMutation.mutate({
                              id: seq.id,
                              action: paused ? "resume" : "pause",
                            })
                          }
                        >
                          {paused ? <IconPlay className="h-3.5 w-3.5" /> : <IconPause className="h-3.5 w-3.5" />}
                          {paused ? "Resume" : "Pause"}
                        </Button>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )
          )}

          {/* Tab 2: Message Templates */}
          {tab === "templates" && (
            templatesQuery.isPending ? (
              <Skeleton className="h-40" />
            ) : filteredTemplates.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<IconTemplate />}
                  title="No message templates yet"
                  body="Save WhatsApp, email, SMS, and call scripts with @clientName merge tokens for 1-tap outreach."
                  action={
                    <Button onClick={() => setTemplateModalOpen(true)}>
                      <IconPlus className="h-4 w-4" />
                      Create template
                    </Button>
                  }
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredTemplates.map((tpl) => (
                  <Card key={tpl.id} className="flex flex-col justify-between p-4" data-testid={`template-card-${tpl.id}`}>
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-semibold text-fg">{tpl.title}</h3>
                          {tpl.subject && (
                            <p className="mt-0.5 truncate text-xs text-muted">Subject: {tpl.subject}</p>
                          )}
                        </div>
                        <Badge tone="brand">{tpl.channel}</Badge>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap rounded-lg bg-fill/40 p-2.5 text-xs leading-relaxed text-fg/90">
                        {tpl.body}
                      </p>
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5 text-xs">
                      <span className="text-subtle">
                        Used {tpl.useCount} {tpl.useCount === 1 ? "time" : "times"}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <CopyButton value={tpl.body} label="Copy" toastText="Template copied" />
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Delete template ${tpl.title}`}
                          onClick={() => deleteTemplateMutation.mutate(tpl.id)}
                        >
                          <IconTrash className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            )
          )}

          {/* Tab 3: Tracked PDFs & Files */}
          {tab === "files" && (
            assetsQuery.isPending ? (
              <Skeleton className="h-40" />
            ) : filteredFiles.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<IconFilePdf />}
                  title="No tracked PDFs or links yet"
                  body="Add brochures, proposals, or external links to generate per-lead /t/:token URLs with page-by-page dwell heatmaps."
                  action={
                    <Button onClick={() => setFileModalOpen(true)}>
                      <IconPlus className="h-4 w-4" />
                      Add tracked PDF or link
                    </Button>
                  }
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredFiles.map((asset) => (
                  <Card key={asset.id} className="flex flex-col justify-between p-4" data-testid={`asset-card-${asset.id}`}>
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {asset.kind === "pdf" ? (
                            <IconFilePdf className="h-4 w-4 text-brand-hover" />
                          ) : (
                            <IconLink className="h-4 w-4 text-brand-hover" />
                          )}
                          <h3 className="text-sm font-semibold text-fg">{asset.title}</h3>
                        </div>
                        <Badge tone="neutral">{asset.kind.toUpperCase()}</Badge>
                      </div>
                      {asset.description && (
                        <p className="mt-1.5 text-xs text-muted">{asset.description}</p>
                      )}
                      <div className="mt-2 flex flex-wrap gap-2 text-xs text-subtle">
                        {asset.fileName && <span>{asset.fileName}</span>}
                        {asset.pageCount && <span>{asset.pageCount} pages</span>}
                        {asset.createdAt && <span>Added {timeAgo(asset.createdAt)}</span>}
                      </div>
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setShareAsset(asset);
                          setGeneratedLink(null);
                          setShareContactId("");
                        }}
                      >
                        <IconExternalLink className="h-3.5 w-3.5" />
                        Create tracked link
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${asset.title}`}
                        onClick={() => deleteAssetMutation.mutate(asset.id)}
                      >
                        <IconTrash className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </Card>
                ))}
              </div>
            )
          )}

          {/* Tab 4: Dynamic Micro-Pages + Live Token Guide */}
          {tab === "pages" && (
            <div className="space-y-4">
              <Card className="border-brand/25 bg-brand-soft/15 p-4" data-testid="live-token-guide">
                <h3 className="text-sm font-semibold text-fg">Live token guide</h3>
                <p className="mt-0.5 text-xs text-muted">
                  Insert any token in a micro-page title or block. Each recipient sees their own details when opening their unique /t/:token link.
                </p>
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {TEMPLATE_TOKENS.map((item) => (
                    <div
                      key={item.token}
                      className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs"
                    >
                      <div>
                        <code className="font-mono font-semibold text-brand-hover">{item.token}</code>
                        <p className="text-[11px] text-subtle">{item.desc}</p>
                      </div>
                      <CopyButton value={item.token} label="Copy" />
                    </div>
                  ))}
                </div>
              </Card>

              {assetsQuery.isPending ? (
                <Skeleton className="h-40" />
              ) : filteredPages.length === 0 ? (
                <Card>
                  <EmptyState
                    icon={<IconGlobe />}
                    title="No dynamic micro-pages yet"
                    body="Build lightweight personalized proposal or onboarding pages that greet every lead by name and track dwell time."
                    action={
                      <Button onClick={() => setPageModalOpen(true)}>
                        <IconPlus className="h-4 w-4" />
                        Create micro-page
                      </Button>
                    }
                  />
                </Card>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filteredPages.map((page) => (
                    <Card key={page.id} className="flex flex-col justify-between p-4" data-testid={`micropage-card-${page.id}`}>
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-fg">{page.title}</h3>
                          <Badge tone="brand">
                            {countPageBlocks(page.pageBlocksJson)} blocks
                          </Badge>
                        </div>
                        {page.description && (
                          <p className="mt-1 text-xs text-muted">{page.description}</p>
                        )}
                      </div>
                      <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setShareAsset(page);
                            setGeneratedLink(null);
                            setShareContactId("");
                          }}
                        >
                          <IconExternalLink className="h-3.5 w-3.5" />
                          Generate lead link
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Delete micro-page ${page.title}`}
                          onClick={() => deleteAssetMutation.mutate(page.id)}
                        >
                          <IconTrash className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Create Message Template Modal */}
      <Dialog
        open={templateModalOpen}
        onClose={() => setTemplateModalOpen(false)}
        title="New message template"
        className="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setTemplateModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!tplTitle.trim() || !tplBody.trim()}
              loading={createTemplateMutation.isPending}
              onClick={() => createTemplateMutation.mutate()}
              data-testid="save-template-btn"
            >
              <IconCheck className="h-4 w-4" />
              Save template
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Title">
              {(props) => (
                <Input
                  {...props}
                  autoFocus
                  placeholder="e.g. First WhatsApp Intro"
                  value={tplTitle}
                  onChange={(e) => setTplTitle(e.target.value)}
                />
              )}
            </Field>
            <Field label="Channel">
              {(props) => (
                <Select
                  {...props}
                  value={tplChannel}
                  onChange={(e) => setTplChannel(e.target.value as TemplateChannel)}
                >
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                  <option value="sms">SMS</option>
                  <option value="call">Call script</option>
                </Select>
              )}
            </Field>
          </div>

          {folders.length > 0 && (
            <Field label="Folder">
              {(props) => (
                <Select
                  {...props}
                  value={tplFolderId}
                  onChange={(e) => setTplFolderId(e.target.value)}
                >
                  <option value="">No folder</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}

          {tplChannel === "email" && (
            <Field label="Email subject">
              {(props) => (
                <Input
                  {...props}
                  placeholder="Quick follow-up for @clientName"
                  value={tplSubject}
                  onChange={(e) => setTplSubject(e.target.value)}
                />
              )}
            </Field>
          )}

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <label htmlFor="tpl-body-editor" className="text-[13px] font-medium text-fg/90">
                Message body
              </label>
              <div className="flex flex-wrap gap-1">
                {["@clientName", "{{contact.email}}", "{{contact.phone}}", "{{link}}"].map((tok) => (
                  <button
                    key={tok}
                    type="button"
                    onClick={() => insertTokenIntoTemplate(tok)}
                    className="rounded border border-line bg-fill px-1.5 py-0.5 font-mono text-[11px] text-muted hover:border-brand/40 hover:text-fg"
                    data-testid={`insert-token-${tok}`}
                  >
                    + {tok}
                  </button>
                ))}
              </div>
            </div>
            <Textarea
              ref={tplBodyRef}
              id="tpl-body-editor"
              rows={4}
              value={tplBody}
              onChange={(e) => setTplBody(e.target.value)}
            />
          </div>

          <div className="rounded-lg border border-line bg-fill/40 p-3 text-xs">
            <p className="mb-1 font-semibold text-muted">Live preview (Maya Patel)</p>
            <p className="whitespace-pre-wrap text-fg">
              {renderLeadTokens(tplBody, SAMPLE_PREVIEW_CONTACT, "Brochure PDF")}
            </p>
          </div>
        </div>
      </Dialog>

      {/* Create Tracked PDF / File Modal */}
      <Dialog
        open={fileModalOpen}
        onClose={() => setFileModalOpen(false)}
        title="Add tracked PDF or link"
        footer={
          <>
            <Button variant="secondary" onClick={() => setFileModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!fileTitle.trim() || !fileExternalUrl.trim()}
              loading={createFileAssetMutation.isPending}
              onClick={() => createFileAssetMutation.mutate()}
              data-testid="save-file-asset-btn"
            >
              <IconCheck className="h-4 w-4" />
              Save tracked asset
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Asset type">
              {(props) => (
                <Select
                  {...props}
                  value={fileKind}
                  onChange={(e) => setFileKind(e.target.value as "pdf" | "link")}
                >
                  <option value="pdf">Tracked PDF</option>
                  <option value="link">Tracked External Link</option>
                </Select>
              )}
            </Field>
            <Field label="Folder">
              {(props) => (
                <Select
                  {...props}
                  value={fileFolderId}
                  onChange={(e) => setFileFolderId(e.target.value)}
                >
                  <option value="">No folder</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>

          <Field label="Title">
            {(props) => (
              <Input
                {...props}
                autoFocus
                placeholder="e.g. 2026 Service Brochure"
                value={fileTitle}
                onChange={(e) => setFileTitle(e.target.value)}
              />
            )}
          </Field>

          <Field label={fileKind === "pdf" ? "PDF source URL" : "Destination URL"}>
            {(props) => (
              <Input
                {...props}
                type="url"
                placeholder="https://example.com/brochure.pdf"
                value={fileExternalUrl}
                onChange={(e) => setFileExternalUrl(e.target.value)}
              />
            )}
          </Field>

          {fileKind === "pdf" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="File name">
                {(props) => (
                  <Input
                    {...props}
                    placeholder="brochure.pdf"
                    value={fileName}
                    onChange={(e) => setFileName(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Page count">
                {(props) => (
                  <Input
                    {...props}
                    type="number"
                    min={1}
                    max={500}
                    value={filePageCount}
                    onChange={(e) => setFilePageCount(e.target.value)}
                  />
                )}
              </Field>
            </div>
          )}

          <Field label="Description (optional)">
            {(props) => (
              <Textarea
                {...props}
                rows={2}
                value={fileDesc}
                onChange={(e) => setFileDesc(e.target.value)}
              />
            )}
          </Field>
        </div>
      </Dialog>

      {/* Create Dynamic Micro-Page Modal */}
      <Dialog
        open={pageModalOpen}
        onClose={() => setPageModalOpen(false)}
        title="New dynamic micro-page"
        description="Use @clientName, {{contact.name}}, {{contact.email}}, or {{contact.phone}} in any block."
        className="max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPageModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!pageTitle.trim() || pageBlocks.length === 0}
              loading={createMicroPageMutation.isPending}
              onClick={() => createMicroPageMutation.mutate()}
              data-testid="save-micropage-btn"
            >
              <IconCheck className="h-4 w-4" />
              Create micro-page
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Page title">
              {(props) => (
                <Input
                  {...props}
                  autoFocus
                  value={pageTitle}
                  onChange={(e) => setPageTitle(e.target.value)}
                />
              )}
            </Field>
            <Field label="Folder">
              {(props) => (
                <Select
                  {...props}
                  value={pageFolderId}
                  onChange={(e) => setPageFolderId(e.target.value)}
                >
                  <option value="">No folder</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>

          <Field label="Subtitle / description">
            {(props) => (
              <Input
                {...props}
                value={pageDesc}
                onChange={(e) => setPageDesc(e.target.value)}
              />
            )}
          </Field>

          <div className="space-y-2 border-t border-line pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-subtle">
                Page blocks ({pageBlocks.length})
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setPageBlocks((prev) => [
                    ...prev,
                    { localId: `blk-${Date.now()}`, type: "paragraph", text: "", url: "" },
                  ])
                }
              >
                <IconPlus className="h-3.5 w-3.5" />
                Add block
              </Button>
            </div>

            {pageBlocks.map((block, index) => (
              <div key={block.localId} className="space-y-2 rounded-lg border border-line bg-fill/30 p-3">
                <div className="flex items-center justify-between gap-2">
                  <Select
                    aria-label={`Block ${index + 1} type`}
                    value={block.type}
                    onChange={(e) =>
                      setPageBlocks((prev) =>
                        prev.map((b) =>
                          b.localId === block.localId
                            ? { ...b, type: e.target.value as MicroPageDraftBlock["type"] }
                            : b,
                        ),
                      )
                    }
                    className="h-8 w-40 text-xs"
                  >
                    <option value="heading">Heading</option>
                    <option value="paragraph">Paragraph</option>
                    <option value="cta">CTA button</option>
                    <option value="image">Image</option>
                  </Select>
                  {pageBlocks.length > 1 && (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove block ${index + 1}`}
                      onClick={() =>
                        setPageBlocks((prev) => prev.filter((b) => b.localId !== block.localId))
                      }
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
                <Textarea
                  aria-label={`Block ${index + 1} content`}
                  rows={2}
                  placeholder={block.type === "image" ? "Image alt caption" : "Text with @clientName tokens..."}
                  value={block.text}
                  onChange={(e) =>
                    setPageBlocks((prev) =>
                      prev.map((b) =>
                        b.localId === block.localId ? { ...b, text: e.target.value } : b,
                      ),
                    )
                  }
                />
                {(block.type === "cta" || block.type === "image") && (
                  <Input
                    aria-label={`Block ${index + 1} URL`}
                    type="url"
                    placeholder="https://..."
                    value={block.url}
                    onChange={(e) =>
                      setPageBlocks((prev) =>
                        prev.map((b) =>
                          b.localId === block.localId ? { ...b, url: e.target.value } : b,
                        ),
                      )
                    }
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      </Dialog>

      {/* Generate Per-Lead Tracked Link Modal */}
      <Dialog
        open={Boolean(shareAsset)}
        onClose={() => setShareAsset(null)}
        title={`Create tracked link: ${shareAsset?.title ?? ""}`}
        description="Every lead receives a unique /t/:token link so page-by-page dwell time is attributed cleanly."
        footer={
          <Button variant="secondary" onClick={() => setShareAsset(null)}>
            Close
          </Button>
        }
      >
        <div className="space-y-3">
          <Field label="Select lead">
            {(props) => (
              <Select
                {...props}
                value={shareContactId}
                onChange={(e) => {
                  setShareContactId(e.target.value);
                  setGeneratedLink(null);
                }}
              >
                <option value="">Choose a contact...</option>
                {(contactsQuery.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name || c.phone || c.email || c.id}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          <Button
            variant="primary"
            disabled={!shareContactId}
            loading={generateLinkMutation.isPending}
            onClick={() => generateLinkMutation.mutate()}
          >
            <IconLink className="h-4 w-4" />
            Generate tracked link
          </Button>

          {generatedLink && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-ok/30 bg-ok-soft p-3 text-xs">
              <a
                href={generatedLink}
                target="_blank"
                rel="noopener noreferrer"
                className="truncate font-mono text-fg underline"
              >
                {generatedLink}
              </a>
              <CopyButton value={generatedLink} label="Copy" toastText="Tracked link copied" />
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
