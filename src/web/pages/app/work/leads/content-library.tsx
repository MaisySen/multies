import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { QrCode } from "@/web/components/qr";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Badge, Card, CopyButton, EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import {
  IconChart,
  IconCheck,
  IconEdit,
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
  IconShare,
  IconTemplate,
  IconTrash,
  IconUpload,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { renderLeadTokens } from "./outreach-composer";
import { formatDwellDuration } from "./lead-format";

type LibraryTab = "sequences" | "templates" | "files" | "pages";
type TemplateChannel = "whatsapp" | "email" | "sms" | "call";
type MicroPageBlockType = "heading" | "paragraph" | "image" | "youtube" | "map" | "button";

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

interface AssetAnalyticsResponse {
  assetId: string;
  title: string;
  kind: "pdf" | "page" | "link";
  linkCount: number;
  totalViews: number;
  uniqueViewers: number;
  totalDwellMs: number;
  avgDwellMs: number;
  pageDwellMs: Record<string, number>;
  recentViewers: Array<{
    contactId: string;
    contactName: string;
    contactPhone: string | null;
    contactEmail: string | null;
    linkId: string;
    viewCount: number;
    totalDwellMs: number;
    lastViewedAt: string | null;
  }>;
}

interface ContactOption {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
}

interface MicroPageDraftBlock {
  localId: string;
  type: MicroPageBlockType;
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

function parseDraftBlocks(raw: string | null): MicroPageDraftBlock[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item, idx) => {
      const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const rawType = typeof rec.type === "string" ? rec.type : "paragraph";
      const type: MicroPageBlockType =
        rawType === "cta" || rawType === "button"
          ? "button"
          : rawType === "heading" ||
              rawType === "paragraph" ||
              rawType === "image" ||
              rawType === "youtube" ||
              rawType === "map"
            ? rawType
            : "paragraph";
      return {
        localId: `blk-edit-${idx}-${Date.now()}`,
        type,
        text: typeof rec.text === "string" ? rec.text : "",
        url: typeof rec.url === "string" ? rec.url : "",
      };
    });
  } catch {
    return [];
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

function defaultMicroPageBlocks(): MicroPageDraftBlock[] {
  return [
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
      type: "button",
      text: "Book a 15-minute call",
      url: "https://multies.si",
    },
  ];
}

export function ContentLibraryPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<LibraryTab>("templates");
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [newFolderName, setNewFolderName] = useState("");
  const [addingFolder, setAddingFolder] = useState(false);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState("");

  // Create / Edit template modal
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [tplTitle, setTplTitle] = useState("");
  const [tplChannel, setTplChannel] = useState<TemplateChannel>("whatsapp");
  const [tplFolderId, setTplFolderId] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplBody, setTplBody] = useState(
    "Hi @clientName, thanks for reaching out. Here is the overview: {{link}}",
  );
  const tplBodyRef = useRef<HTMLTextAreaElement>(null);

  // Create / Edit PDF / Link modal (+ real file upload)
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [editingFileId, setEditingFileId] = useState<string | null>(null);
  const [fileKind, setFileKind] = useState<"pdf" | "link">("pdf");
  const [fileTitle, setFileTitle] = useState("");
  const [fileDesc, setFileDesc] = useState("");
  const [fileFolderId, setFileFolderId] = useState("");
  const [fileExternalUrl, setFileExternalUrl] = useState("");
  const [fileKey, setFileKey] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [fileMimeType, setFileMimeType] = useState<string | null>(null);
  const [filePageCount, setFilePageCount] = useState("5");
  const [uploadingFile, setUploadingFile] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  // Create / Edit Dynamic Micro-Page modal
  const [pageModalOpen, setPageModalOpen] = useState(false);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [pageTitle, setPageTitle] = useState("Proposal for @clientName");
  const [pageDesc, setPageDesc] = useState("Personalized summary and next steps.");
  const [pageFolderId, setPageFolderId] = useState("");
  const [pageBlocks, setPageBlocks] = useState<MicroPageDraftBlock[]>(defaultMicroPageBlocks);

  // Share / Generate Tracked Link & QR modal
  const [shareAsset, setShareAsset] = useState<TrackedAssetRow | null>(null);
  const [shareShowQr, setShareShowQr] = useState(false);
  const [shareContactId, setShareContactId] = useState("");
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);

  // Analytics modal
  const [analyticsAsset, setAnalyticsAsset] = useState<TrackedAssetRow | null>(null);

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

  const analyticsQuery = useQuery({
    queryKey: ["crm-asset-analytics", analyticsAsset?.id],
    queryFn: () =>
      api.get<AssetAnalyticsResponse>(
        `/crm/engage/assets/${encodeURIComponent(analyticsAsset!.id)}/analytics`,
      ),
    enabled: Boolean(analyticsAsset),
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

  const updateFolderMutation = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      api.patch(`/crm/engage/folders/${encodeURIComponent(id)}`, { name }),
    onSuccess: () => {
      setEditingFolderId(null);
      setEditingFolderName("");
      toast.success("Folder renamed.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-folders"] });
    },
    onError: (err) => showError(err as Error),
  });

  const deleteFolderMutation = useMutation({
    mutationFn: (id: string) => api.del(`/crm/engage/folders/${encodeURIComponent(id)}`),
    onSuccess: (_d, id) => {
      if (selectedFolderId === id) setSelectedFolderId(null);
      toast.success("Folder deleted.");
      void qc.invalidateQueries({ queryKey: ["crm-engage-folders"] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-templates"] });
      void qc.invalidateQueries({ queryKey: ["crm-engage-assets"] });
    },
    onError: (err) => showError(err as Error),
  });

  const saveTemplateMutation = useMutation({
    mutationFn: () => {
      const payload = {
        folderId: tplFolderId || null,
        title: tplTitle.trim(),
        channel: tplChannel,
        subject: tplChannel === "email" ? tplSubject.trim() : "",
        body: tplBody,
      };
      if (editingTemplateId) {
        return api.patch(
          `/crm/engage/templates/${encodeURIComponent(editingTemplateId)}`,
          payload,
        );
      }
      return api.post<{ id: string }>("/crm/engage/templates", {
        ...payload,
        folderId: tplFolderId || selectedFolderId || null,
      });
    },
    onSuccess: () => {
      toast.success(editingTemplateId ? "Template updated." : "Message template saved.");
      setEditingTemplateId(null);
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

  const handleUploadAssetFile = async (file: File | null) => {
    if (!file) return;
    setUploadingFile(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/crm/engage/assets/upload", {
        method: "POST",
        credentials: "same-origin",
        body: formData,
      });
      const data = (await res.json().catch(() => null)) as
        | { fileKey?: string; fileName?: string; mimeType?: string; error?: { message?: string } }
        | null;
      if (!res.ok || !data?.fileKey) {
        throw new Error(data?.error?.message || "Failed to upload file.");
      }
      setFileKey(data.fileKey);
      setFileName(data.fileName || file.name);
      setFileMimeType(data.mimeType || file.type || "application/pdf");
      if (!fileTitle.trim()) {
        setFileTitle(file.name.replace(/\.[^.]+$/, ""));
      }
      setFileKind("pdf");
      toast.success(`Uploaded ${data.fileName || file.name}`);
    } catch (err) {
      showError(err instanceof Error ? err : new Error("Upload failed"));
    } finally {
      setUploadingFile(false);
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  };

  const saveFileAssetMutation = useMutation({
    mutationFn: () => {
      const payload = {
        folderId: fileFolderId || null,
        title: fileTitle.trim(),
        description: fileDesc.trim(),
        fileKey: fileKey || null,
        fileName:
          fileKind === "pdf"
            ? fileName.trim() || `${fileTitle.trim()}.pdf`
            : null,
        mimeType: fileKind === "pdf" ? fileMimeType || "application/pdf" : null,
        pageCount: fileKind === "pdf" ? Math.max(1, Number(filePageCount) || 1) : null,
        externalUrl: fileExternalUrl.trim() || null,
      };
      if (editingFileId) {
        return api.patch(`/crm/engage/assets/${encodeURIComponent(editingFileId)}`, payload);
      }
      return api.post<{ id: string }>("/crm/engage/assets", {
        ...payload,
        folderId: fileFolderId || selectedFolderId || null,
        kind: fileKind,
      });
    },
    onSuccess: () => {
      toast.success(
        editingFileId
          ? "Tracked asset updated."
          : fileKind === "pdf"
            ? "Tracked PDF added."
            : "Tracked link added.",
      );
      setEditingFileId(null);
      setFileTitle("");
      setFileDesc("");
      setFileExternalUrl("");
      setFileKey(null);
      setFileName("");
      setFileMimeType(null);
      setFileModalOpen(false);
      void qc.invalidateQueries({ queryKey: ["crm-engage-assets"] });
    },
    onError: (err) => showError(err as Error),
  });

  const saveMicroPageMutation = useMutation({
    mutationFn: () => {
      const payload = {
        folderId: pageFolderId || null,
        title: pageTitle.trim(),
        description: pageDesc.trim(),
        pageBlocks: pageBlocks.map((b) => ({
          type: b.type,
          text: b.text,
          ...(b.url.trim() ? { url: b.url.trim() } : {}),
        })),
      };
      if (editingPageId) {
        return api.patch(`/crm/engage/assets/${encodeURIComponent(editingPageId)}`, payload);
      }
      return api.post<{ id: string }>("/crm/engage/assets", {
        ...payload,
        folderId: pageFolderId || selectedFolderId || null,
        kind: "page",
      });
    },
    onSuccess: () => {
      toast.success(editingPageId ? "Micro-page updated." : "Dynamic micro-page created.");
      setEditingPageId(null);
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
      api.post<{ id: string; token: string; path: string; url: string }>(
        "/crm/engage/tracked-links",
        {
          assetId: shareAsset!.id,
          contactId: shareContactId,
        },
      ),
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

  const openCreateTemplate = () => {
    setEditingTemplateId(null);
    setTplTitle("");
    setTplChannel("whatsapp");
    setTplFolderId(selectedFolderId || "");
    setTplSubject("");
    setTplBody("Hi @clientName, thanks for reaching out. Here is the overview: {{link}}");
    setTemplateModalOpen(true);
  };

  const openEditTemplate = (tpl: MessageTemplateRow) => {
    setEditingTemplateId(tpl.id);
    setTplTitle(tpl.title);
    setTplChannel(tpl.channel);
    setTplFolderId(tpl.folderId || "");
    setTplSubject(tpl.subject || "");
    setTplBody(tpl.body);
    setTemplateModalOpen(true);
  };

  const openCreateFile = () => {
    setEditingFileId(null);
    setFileKind("pdf");
    setFileTitle("");
    setFileDesc("");
    setFileFolderId(selectedFolderId || "");
    setFileExternalUrl("");
    setFileKey(null);
    setFileName("");
    setFileMimeType(null);
    setFilePageCount("5");
    setFileModalOpen(true);
  };

  const openEditFile = (asset: TrackedAssetRow) => {
    setEditingFileId(asset.id);
    setFileKind(asset.kind === "link" ? "link" : "pdf");
    setFileTitle(asset.title);
    setFileDesc(asset.description || "");
    setFileFolderId(asset.folderId || "");
    setFileExternalUrl(asset.externalUrl || "");
    setFileKey(asset.fileKey || null);
    setFileName(asset.fileName || "");
    setFileMimeType(asset.mimeType || null);
    setFilePageCount(String(asset.pageCount ?? 5));
    setFileModalOpen(true);
  };

  const openCreatePage = () => {
    setEditingPageId(null);
    setPageTitle("Proposal for @clientName");
    setPageDesc("Personalized summary and next steps.");
    setPageFolderId(selectedFolderId || "");
    setPageBlocks(defaultMicroPageBlocks());
    setPageModalOpen(true);
  };

  const openEditPage = (page: TrackedAssetRow) => {
    setEditingPageId(page.id);
    setPageTitle(page.title);
    setPageDesc(page.description || "");
    setPageFolderId(page.folderId || "");
    const parsed = parseDraftBlocks(page.pageBlocksJson);
    setPageBlocks(parsed.length > 0 ? parsed : defaultMicroPageBlocks());
    setPageModalOpen(true);
  };

  const openShareModal = (asset: TrackedAssetRow, showQr = false) => {
    setShareAsset(asset);
    setShareShowQr(showQr);
    setGeneratedLink(null);
    setShareContactId("");
  };

  const openPrimaryCreate = () => {
    if (tab === "templates") openCreateTemplate();
    else if (tab === "files") openCreateFile();
    else if (tab === "pages") openCreatePage();
  };

  const canSaveFileAsset = Boolean(
    fileTitle.trim() && (fileKey || fileExternalUrl.trim()),
  );

  return (
    <div data-testid="content-library-page">
      <PageHeader
        title="Content Library"
        description="Reusable follow-up sequences, personalized message templates, uploaded tracked PDFs, and dynamic micro-pages."
        actions={
          tab === "sequences" ? (
            <Link
              to="/app/leads/sequences"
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

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[240px_1fr]">
        {/* Folder sidebar with Rename & Delete */}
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
              {folders.map((folder) =>
                editingFolderId === folder.id ? (
                  <form
                    key={folder.id}
                    className="flex items-center gap-1 py-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (editingFolderName.trim()) {
                        updateFolderMutation.mutate({
                          id: folder.id,
                          name: editingFolderName.trim(),
                        });
                      }
                    }}
                  >
                    <Input
                      aria-label="Rename folder"
                      value={editingFolderName}
                      onChange={(e) => setEditingFolderName(e.target.value)}
                      className="h-7 text-xs"
                    />
                    <Button
                      size="sm"
                      type="submit"
                      loading={updateFolderMutation.isPending}
                      className="h-7 px-2 text-xs"
                    >
                      Save
                    </Button>
                  </form>
                ) : (
                  <div
                    key={folder.id}
                    className={cn(
                      "group flex items-center justify-between gap-1 rounded-lg px-2 py-1 text-[13px] transition-colors",
                      selectedFolderId === folder.id
                        ? "bg-brand-soft font-medium text-brand-hover"
                        : "text-muted hover:bg-hover hover:text-fg",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedFolderId(folder.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <IconFolder className="h-4 w-4 shrink-0" />
                      <span className="truncate">{folder.name}</span>
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingFolderId(folder.id);
                          setEditingFolderName(folder.name);
                        }}
                        aria-label={`Rename folder ${folder.name}`}
                        className="rounded p-1 text-subtle hover:text-fg"
                      >
                        <IconEdit className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteFolderMutation.mutate(folder.id)}
                        aria-label={`Delete folder ${folder.name}`}
                        className="rounded p-1 text-subtle hover:text-bad"
                      >
                        <IconTrash className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ),
              )}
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
          {tab === "sequences" &&
            (sequencesQuery.isPending ? (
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
            ))}

          {/* Tab 2: Message Templates */}
          {tab === "templates" &&
            (templatesQuery.isPending ? (
              <Skeleton className="h-40" />
            ) : filteredTemplates.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<IconTemplate />}
                  title="No message templates yet"
                  body="Save WhatsApp, email, SMS, and call scripts with @clientName merge tokens for 1-tap outreach."
                  action={
                    <Button onClick={openCreateTemplate}>
                      <IconPlus className="h-4 w-4" />
                      Create template
                    </Button>
                  }
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredTemplates.map((tpl) => (
                  <Card
                    key={tpl.id}
                    className="flex flex-col justify-between p-4"
                    data-testid={`template-card-${tpl.id}`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-semibold text-fg">{tpl.title}</h3>
                          {tpl.subject && (
                            <p className="mt-0.5 truncate text-xs text-muted">
                              Subject: {tpl.subject}
                            </p>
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
                      <div className="flex items-center gap-1">
                        <CopyButton value={tpl.body} label="Copy" toastText="Template copied" />
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Edit template ${tpl.title}`}
                          onClick={() => openEditTemplate(tpl)}
                        >
                          <IconEdit className="h-3.5 w-3.5" />
                        </Button>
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
            ))}

          {/* Tab 3: Tracked PDFs & Files */}
          {tab === "files" &&
            (assetsQuery.isPending ? (
              <Skeleton className="h-40" />
            ) : filteredFiles.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<IconFilePdf />}
                  title="No tracked PDFs or links yet"
                  body="Upload brochures, proposals, or add external links to generate per-lead /t/:token URLs with page-by-page dwell heatmaps."
                  action={
                    <Button onClick={openCreateFile}>
                      <IconPlus className="h-4 w-4" />
                      Add tracked PDF or link
                    </Button>
                  }
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {filteredFiles.map((asset) => (
                  <Card
                    key={asset.id}
                    className="flex flex-col justify-between p-4"
                    data-testid={`asset-card-${asset.id}`}
                  >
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
                        <div className="flex items-center gap-1">
                          {asset.fileKey && <Badge tone="ok">Uploaded</Badge>}
                          <Badge tone="neutral">{asset.kind.toUpperCase()}</Badge>
                        </div>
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
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-line pt-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => openShareModal(asset, false)}
                        >
                          <IconExternalLink className="h-3.5 w-3.5" />
                          Share link
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => openShareModal(asset, true)}
                          data-testid={`asset-qr-${asset.id}`}
                        >
                          <IconShare className="h-3.5 w-3.5" />
                          Show QR
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setAnalyticsAsset(asset)}
                          data-testid={`asset-analytics-${asset.id}`}
                        >
                          <IconChart className="h-3.5 w-3.5" />
                          Stats
                        </Button>
                      </div>
                      <div className="flex items-center gap-0.5">
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Edit ${asset.title}`}
                          onClick={() => openEditFile(asset)}
                        >
                          <IconEdit className="h-3.5 w-3.5" />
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
                    </div>
                  </Card>
                ))}
              </div>
            ))}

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
                    body="Build lightweight personalized proposal or property pages with images, YouTube videos, map pins, and CTA buttons."
                    action={
                      <Button onClick={openCreatePage}>
                        <IconPlus className="h-4 w-4" />
                        Create micro-page
                      </Button>
                    }
                  />
                </Card>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filteredPages.map((page) => (
                    <Card
                      key={page.id}
                      className="flex flex-col justify-between p-4"
                      data-testid={`micropage-card-${page.id}`}
                    >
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
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-line pt-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => openShareModal(page, false)}
                          >
                            <IconExternalLink className="h-3.5 w-3.5" />
                            Generate lead link
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openShareModal(page, true)}
                          >
                            <IconShare className="h-3.5 w-3.5" />
                            Show QR
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setAnalyticsAsset(page)}
                          >
                            <IconChart className="h-3.5 w-3.5" />
                            Stats
                          </Button>
                        </div>
                        <div className="flex items-center gap-0.5">
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`Edit micro-page ${page.title}`}
                            onClick={() => openEditPage(page)}
                          >
                            <IconEdit className="h-3.5 w-3.5" />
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
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Create / Edit Message Template Modal */}
      <Dialog
        open={templateModalOpen}
        onClose={() => setTemplateModalOpen(false)}
        title={editingTemplateId ? "Edit message template" : "New message template"}
        className="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setTemplateModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!tplTitle.trim() || !tplBody.trim()}
              loading={saveTemplateMutation.isPending}
              onClick={() => saveTemplateMutation.mutate()}
              data-testid="save-template-btn"
            >
              <IconCheck className="h-4 w-4" />
              {editingTemplateId ? "Update template" : "Save template"}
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
                {["@clientName", "{{contact.email}}", "{{contact.phone}}", "{{link}}"].map(
                  (tok) => (
                    <button
                      key={tok}
                      type="button"
                      onClick={() => insertTokenIntoTemplate(tok)}
                      className="rounded border border-line bg-fill px-1.5 py-0.5 font-mono text-[11px] text-muted hover:border-brand/40 hover:text-fg"
                      data-testid={`insert-token-${tok}`}
                    >
                      + {tok}
                    </button>
                  ),
                )}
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

      {/* Create / Edit Tracked PDF / File Modal (+ Direct R2 Upload) */}
      <Dialog
        open={fileModalOpen}
        onClose={() => setFileModalOpen(false)}
        title={editingFileId ? "Edit tracked PDF or link" : "Add tracked PDF or link"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setFileModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!canSaveFileAsset || uploadingFile}
              loading={saveFileAssetMutation.isPending}
              onClick={() => saveFileAssetMutation.mutate()}
              data-testid="save-file-asset-btn"
            >
              <IconCheck className="h-4 w-4" />
              {editingFileId ? "Update asset" : "Save tracked asset"}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {/* Direct PDF / Image File Upload Zone */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-brand/40 bg-brand-soft/15 p-3.5">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-fg">
                {fileKey ? `Uploaded: ${fileName}` : "Upload PDF or Image (max 15 MB)"}
              </p>
              <p className="text-[11.5px] text-muted">
                Supports PDF, PNG, JPEG, and WebP hosted directly for tracked viewing.
              </p>
            </div>
            <div>
              <input
                ref={uploadInputRef}
                type="file"
                accept="application/pdf,image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => void handleUploadAssetFile(e.target.files?.[0] ?? null)}
              />
              <Button
                size="sm"
                variant="secondary"
                loading={uploadingFile}
                onClick={() => uploadInputRef.current?.click()}
                data-testid="upload-asset-file-btn"
              >
                <IconUpload className="h-3.5 w-3.5" />
                {fileKey ? "Replace file" : "Upload file"}
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Asset type">
              {(props) => (
                <Select
                  {...props}
                  value={fileKind}
                  disabled={Boolean(editingFileId)}
                  onChange={(e) => setFileKind(e.target.value as "pdf" | "link")}
                >
                  <option value="pdf">Tracked PDF / File</option>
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

          <Field
            label={
              fileKind === "pdf"
                ? fileKey
                  ? "External URL (optional since file is uploaded)"
                  : "PDF source URL (or upload a file above)"
                : "Destination URL"
            }
          >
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

      {/* Create / Edit Dynamic Micro-Page Modal (with rich block types) */}
      <Dialog
        open={pageModalOpen}
        onClose={() => setPageModalOpen(false)}
        title={editingPageId ? "Edit dynamic micro-page" : "New dynamic micro-page"}
        description="Use @clientName, {{contact.name}}, {{contact.email}}, or {{contact.phone}} in any block."
        className="max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPageModalOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!pageTitle.trim() || pageBlocks.length === 0}
              loading={saveMicroPageMutation.isPending}
              onClick={() => saveMicroPageMutation.mutate()}
              data-testid="save-micropage-btn"
            >
              <IconCheck className="h-4 w-4" />
              {editingPageId ? "Update micro-page" : "Create micro-page"}
            </Button>
          </>
        }
      >
        <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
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
              <div
                key={block.localId}
                className="space-y-2 rounded-lg border border-line bg-fill/30 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <Select
                    aria-label={`Block ${index + 1} type`}
                    value={block.type}
                    onChange={(e) =>
                      setPageBlocks((prev) =>
                        prev.map((b) =>
                          b.localId === block.localId
                            ? { ...b, type: e.target.value as MicroPageBlockType }
                            : b,
                        ),
                      )
                    }
                    className="h-8 w-44 text-xs"
                  >
                    <option value="heading">Heading</option>
                    <option value="paragraph">Paragraph</option>
                    <option value="image">Image</option>
                    <option value="youtube">YouTube Video</option>
                    <option value="map">Map Location</option>
                    <option value="button">CTA Button</option>
                  </Select>
                  {pageBlocks.length > 1 && (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove block ${index + 1}`}
                      onClick={() =>
                        setPageBlocks((prev) =>
                          prev.filter((b) => b.localId !== block.localId),
                        )
                      }
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
                <Textarea
                  aria-label={`Block ${index + 1} content`}
                  rows={2}
                  placeholder={
                    block.type === "image"
                      ? "Image caption or alt text"
                      : block.type === "youtube"
                        ? "Video title or caption"
                        : block.type === "map"
                          ? "Street address, e.g. 42 Harbour St, Sydney NSW"
                          : block.type === "button"
                            ? "Button label, e.g. Book a consultation"
                            : "Text with @clientName tokens..."
                  }
                  value={block.text}
                  onChange={(e) =>
                    setPageBlocks((prev) =>
                      prev.map((b) =>
                        b.localId === block.localId ? { ...b, text: e.target.value } : b,
                      ),
                    )
                  }
                />
                {(block.type === "button" ||
                  block.type === "image" ||
                  block.type === "youtube" ||
                  block.type === "map") && (
                  <Input
                    aria-label={`Block ${index + 1} URL`}
                    type="url"
                    placeholder={
                      block.type === "youtube"
                        ? "https://www.youtube.com/watch?v=..."
                        : block.type === "map"
                          ? "Optional Google Maps URL (auto-generated from address if blank)"
                          : "https://..."
                    }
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

      {/* Generate Per-Lead Tracked Link + QR Code Modal */}
      <Dialog
        open={Boolean(shareAsset)}
        onClose={() => setShareAsset(null)}
        title={
          shareShowQr
            ? `QR Code & Link: ${shareAsset?.title ?? ""}`
            : `Create tracked link: ${shareAsset?.title ?? ""}`
        }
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
            Generate tracked link{shareShowQr ? " and QR" : ""}
          </Button>

          {generatedLink && (
            <div className="space-y-3 rounded-xl border border-ok/30 bg-ok-soft/40 p-4">
              <div className="flex items-center justify-between gap-2 text-xs">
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
              <div className="flex flex-col items-center gap-2 pt-2">
                <div className="rounded-xl border border-line bg-white p-3 shadow-sm">
                  <QrCode value={generatedLink} size={184} label={`QR code for ${shareAsset?.title ?? "tracked asset"}`} />
                </div>
                <p className="text-[11.5px] text-muted">
                  Scan on a phone camera to open this personalized tracked link in person.
                </p>
              </div>
            </div>
          )}
        </div>
      </Dialog>

      {/* Tracked Asset Analytics Modal */}
      <Dialog
        open={Boolean(analyticsAsset)}
        onClose={() => setAnalyticsAsset(null)}
        title={`Engagement Analytics: ${analyticsAsset?.title ?? ""}`}
        className="max-w-xl"
        footer={
          <Button variant="secondary" onClick={() => setAnalyticsAsset(null)}>
            Close
          </Button>
        }
      >
        {analyticsQuery.isPending ? (
          <Skeleton className="h-40" />
        ) : !analyticsQuery.data ? (
          <p className="text-sm text-muted">No analytics data available yet.</p>
        ) : (
          <div className="space-y-4" data-testid="asset-analytics-modal">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-line bg-fill/35 p-3">
                <p className="text-[11px] text-muted">Shared Links</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-fg">
                  {analyticsQuery.data.linkCount}
                </p>
              </div>
              <div className="rounded-lg border border-line bg-fill/35 p-3">
                <p className="text-[11px] text-muted">Total Views</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-fg">
                  {analyticsQuery.data.totalViews}
                </p>
              </div>
              <div className="rounded-lg border border-line bg-fill/35 p-3">
                <p className="text-[11px] text-muted">Unique Leads</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-fg">
                  {analyticsQuery.data.uniqueViewers}
                </p>
              </div>
              <div className="rounded-lg border border-line bg-fill/35 p-3">
                <p className="text-[11px] text-muted">Avg Dwell</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-fg">
                  {formatDwellDuration(analyticsQuery.data.avgDwellMs)}
                </p>
              </div>
            </div>

            {Object.keys(analyticsQuery.data.pageDwellMs).length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-line p-3">
                <p className="text-xs font-semibold text-fg">Per-page total dwell</p>
                {Object.entries(analyticsQuery.data.pageDwellMs)
                  .sort((a, b) => Number(a[0]) - Number(b[0]))
                  .map(([page, ms]) => (
                    <div key={page} className="flex items-center justify-between text-xs">
                      <span className="text-muted">Page {page}</span>
                      <span className="font-mono text-fg">{formatDwellDuration(ms)}</span>
                    </div>
                  ))}
              </div>
            )}

            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-fg">Recent viewers</p>
              {analyticsQuery.data.recentViewers.length === 0 ? (
                <p className="text-xs text-muted">No leads have opened this asset yet.</p>
              ) : (
                <div className="divide-y divide-line rounded-lg border border-line">
                  {analyticsQuery.data.recentViewers.map((v) => (
                    <div
                      key={v.linkId}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-fg">
                          {v.contactName || v.contactPhone || v.contactEmail || "Lead"}
                        </p>
                        <p className="text-[11px] text-muted">
                          {v.viewCount} {v.viewCount === 1 ? "view" : "views"} ·{" "}
                          {formatDwellDuration(v.totalDwellMs)}
                        </p>
                      </div>
                      {v.lastViewedAt && (
                        <span className="shrink-0 text-[11px] text-subtle">
                          {timeAgo(v.lastViewedAt)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
