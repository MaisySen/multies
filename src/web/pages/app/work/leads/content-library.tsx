import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { timeAgo } from "@/web/lib/format";
import { LoadError } from "@/web/components/load-error-t1g";
import { QrCode } from "@/web/components/qr";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/web/components/ui/input";
import { Menu, MenuItem } from "@/web/components/ui/menu";
import {
  Badge,
  Card,
  CopyButton,
  EmptyState,
  PageHeader,
  Skeleton,
} from "@/web/components/ui/misc";
import { ScrollRow } from "@/web/components/ui/scroll-row";
import { SlideOverDrawer } from "@/web/components/ui/studio-primitives";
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
  IconMore,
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

type LibraryTab = "templates" | "files" | "pages" | "sequences";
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
  subteamId?: string | null;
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

interface DutyMemberSubteamRow {
  userId: string;
  subteamId: string | null;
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
  address: string;
}

const QUICK_TOKENS = ["@clientName", "{{contact.email}}", "{{contact.phone}}", "{{link}}"] as const;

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
      const text =
        type === "youtube"
          ? (typeof rec.title === "string" && rec.title) ||
            (typeof rec.caption === "string" && rec.caption) ||
            (typeof rec.text === "string" ? rec.text : "")
          : type === "map"
            ? (typeof rec.label === "string" && rec.label) ||
              (typeof rec.text === "string" ? rec.text : "")
            : typeof rec.text === "string"
              ? rec.text
              : "";
      const url =
        type === "youtube"
          ? (typeof rec.watchUrl === "string" && rec.watchUrl) ||
            (typeof rec.url === "string" && rec.url) ||
            (typeof rec.embedUrl === "string" && rec.embedUrl) ||
            (typeof rec.videoId === "string" ? rec.videoId : "")
          : type === "map"
            ? (typeof rec.url === "string" && rec.url) ||
              (typeof rec.googleMapsUrl === "string" ? rec.googleMapsUrl : "")
            : typeof rec.url === "string"
              ? rec.url
              : "";
      const address =
        type === "map"
          ? (typeof rec.address === "string" && rec.address) ||
            (typeof rec.text === "string" ? rec.text : "")
          : "";
      return {
        localId: `blk-edit-${idx}-${Date.now()}`,
        type,
        text,
        url,
        address,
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
      address: "",
    },
    {
      localId: "blk-2",
      type: "paragraph",
      text: "Thanks for connecting with us. Below are the details tailored for {{contact.name}}.",
      url: "",
      address: "",
    },
    {
      localId: "blk-3",
      type: "button",
      text: "Book a 15-minute call",
      url: "https://multies.si",
      address: "",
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

  // Create / Edit template drawer
  const [templateDrawerOpen, setTemplateDrawerOpen] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [tplTitle, setTplTitle] = useState("");
  const [tplChannel, setTplChannel] = useState<TemplateChannel>("whatsapp");
  const [tplFolderId, setTplFolderId] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplBody, setTplBody] = useState(
    "Hi @clientName, thanks for reaching out. Here is the overview: {{link}}",
  );
  const tplBodyRef = useRef<HTMLTextAreaElement>(null);

  // Create / Edit PDF / Link drawer
  const [fileDrawerOpen, setFileDrawerOpen] = useState(false);
  const [editingFileId, setEditingFileId] = useState<string | null>(null);
  const [fileKind, setFileKind] = useState<"pdf" | "link">("pdf");
  const [fileTitle, setFileTitle] = useState("");
  const [fileDesc, setFileDesc] = useState("");
  const [fileFolderId, setFileFolderId] = useState("");
  const [fileSubteamId, setFileSubteamId] = useState("");
  const [fileCustomSubteam, setFileCustomSubteam] = useState(false);
  const [fileExternalUrl, setFileExternalUrl] = useState("");
  const [fileKey, setFileKey] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [fileMimeType, setFileMimeType] = useState<string | null>(null);
  const [filePageCount, setFilePageCount] = useState("5");
  const [uploadingFile, setUploadingFile] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  // Create / Edit Dynamic Micro-Page drawer
  const [pageDrawerOpen, setPageDrawerOpen] = useState(false);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [pageTitle, setPageTitle] = useState("Proposal for @clientName");
  const [pageDesc, setPageDesc] = useState("Personalized summary and next steps.");
  const [pageFolderId, setPageFolderId] = useState("");
  const [pageSubteamId, setPageSubteamId] = useState("");
  const [pageCustomSubteam, setPageCustomSubteam] = useState(false);
  const [pageBlocks, setPageBlocks] = useState<MicroPageDraftBlock[]>(defaultMicroPageBlocks);

  // Share / Generate Tracked Link & QR dialog
  const [shareAsset, setShareAsset] = useState<TrackedAssetRow | null>(null);
  const [shareShowQr, setShareShowQr] = useState(false);
  const [shareContactId, setShareContactId] = useState("");
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);

  // Analytics dialog
  const [analyticsAsset, setAnalyticsAsset] = useState<TrackedAssetRow | null>(null);

  const foldersQuery = useQuery({
    queryKey: ["crm-engage-folders"],
    queryFn: async () => (await api.get<{ folders: ContentFolder[] }>("/crm/engage/folders")).folders,
  });

  const sequencesQuery = useQuery({
    queryKey: ["crm-engage-sequences"],
    queryFn: async () =>
      (await api.get<{ sequences: SequenceRow[] }>("/crm/engage/sequences")).sequences,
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

  const dutySubteamsQuery = useQuery({
    queryKey: ["crm-leads-duty"],
    queryFn: () => api.get<{ members: DutyMemberSubteamRow[] }>("/crm/leads/duty"),
    select: (data) => data.members,
    staleTime: 60_000,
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
      setTemplateDrawerOpen(false);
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
        subteamId: fileSubteamId.trim() || null,
        title: fileTitle.trim(),
        description: fileDesc.trim(),
        fileKey: fileKey || null,
        fileName:
          fileKind === "pdf" ? fileName.trim() || `${fileTitle.trim()}.pdf` : null,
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
      setFileSubteamId("");
      setFileCustomSubteam(false);
      setFileExternalUrl("");
      setFileKey(null);
      setFileName("");
      setFileMimeType(null);
      setFileDrawerOpen(false);
      void qc.invalidateQueries({ queryKey: ["crm-engage-assets"] });
    },
    onError: (err) => showError(err as Error),
  });

  const saveMicroPageMutation = useMutation({
    mutationFn: () => {
      const payload = {
        folderId: pageFolderId || null,
        subteamId: pageSubteamId.trim() || null,
        title: pageTitle.trim(),
        description: pageDesc.trim(),
        pageBlocks: pageBlocks.map((b) => {
          if (b.type === "youtube") {
            return {
              type: "youtube",
              text: b.text.trim(),
              title: b.text.trim() || undefined,
              url: b.url.trim(),
            };
          }
          if (b.type === "map") {
            const addr = b.address.trim() || b.text.trim();
            return {
              type: "map",
              address: addr,
              label: b.text.trim() || addr,
              text: b.text.trim() || addr,
              ...(b.url.trim() ? { url: b.url.trim() } : {}),
            };
          }
          return {
            type: b.type,
            text: b.text,
            ...(b.url.trim() ? { url: b.url.trim() } : {}),
          };
        }),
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
      setPageSubteamId("");
      setPageCustomSubteam(false);
      setPageDrawerOpen(false);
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
  const tabQuery = tab === "templates" ? templatesQuery : tab === "sequences" ? sequencesQuery : assetsQuery;
  const subteamOptions = useMemo(() => {
    const set = new Set<string>();
    for (const m of dutySubteamsQuery.data ?? []) {
      if (m.subteamId?.trim()) set.add(m.subteamId.trim());
    }
    for (const a of assetsQuery.data ?? []) {
      if (a.subteamId?.trim()) set.add(a.subteamId.trim());
    }
    return [...set].sort();
  }, [dutySubteamsQuery.data, assetsQuery.data]);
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
    setTemplateDrawerOpen(true);
  };

  const openEditTemplate = (tpl: MessageTemplateRow) => {
    setEditingTemplateId(tpl.id);
    setTplTitle(tpl.title);
    setTplChannel(tpl.channel);
    setTplFolderId(tpl.folderId || "");
    setTplSubject(tpl.subject || "");
    setTplBody(tpl.body);
    setTemplateDrawerOpen(true);
  };

  const openCreateFile = () => {
    setEditingFileId(null);
    setFileKind("pdf");
    setFileTitle("");
    setFileDesc("");
    setFileFolderId(selectedFolderId || "");
    setFileSubteamId("");
    setFileCustomSubteam(false);
    setFileExternalUrl("");
    setFileKey(null);
    setFileName("");
    setFileMimeType(null);
    setFilePageCount("5");
    setFileDrawerOpen(true);
  };

  const openEditFile = (asset: TrackedAssetRow) => {
    setEditingFileId(asset.id);
    setFileKind(asset.kind === "link" ? "link" : "pdf");
    setFileTitle(asset.title);
    setFileDesc(asset.description || "");
    setFileFolderId(asset.folderId || "");
    const existingSubteam = asset.subteamId?.trim() || "";
    setFileSubteamId(existingSubteam);
    setFileCustomSubteam(Boolean(existingSubteam && !subteamOptions.includes(existingSubteam)));
    setFileExternalUrl(asset.externalUrl || "");
    setFileKey(asset.fileKey || null);
    setFileName(asset.fileName || "");
    setFileMimeType(asset.mimeType || null);
    setFilePageCount(String(asset.pageCount ?? 5));
    setFileDrawerOpen(true);
  };

  const openCreatePage = () => {
    setEditingPageId(null);
    setPageTitle("Proposal for @clientName");
    setPageDesc("Personalized summary and next steps.");
    setPageFolderId(selectedFolderId || "");
    setPageSubteamId("");
    setPageCustomSubteam(false);
    setPageBlocks(defaultMicroPageBlocks());
    setPageDrawerOpen(true);
  };

  const openEditPage = (page: TrackedAssetRow) => {
    setEditingPageId(page.id);
    setPageTitle(page.title);
    setPageDesc(page.description || "");
    setPageFolderId(page.folderId || "");
    const existingSubteam = page.subteamId?.trim() || "";
    setPageSubteamId(existingSubteam);
    setPageCustomSubteam(Boolean(existingSubteam && !subteamOptions.includes(existingSubteam)));
    const parsed = parseDraftBlocks(page.pageBlocksJson);
    setPageBlocks(parsed.length > 0 ? parsed : defaultMicroPageBlocks());
    setPageDrawerOpen(true);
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

  const canSaveFileAsset = Boolean(fileTitle.trim() && (fileKey || fileExternalUrl.trim()));

  return (
    <div data-testid="content-library-page">
      <PageHeader
        title="Sales Content"
        description="Message templates, tracked brochures, personalized micro-pages, and sequences ready to share."
        actions={
          tab === "sequences" ? (
            <Link
              to="/app/leads/sequences"
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-brand-fg hover:bg-brand-press"
            >
              <IconRepeat className="h-4 w-4" />
              Manage Sequences
            </Link>
          ) : (
            <Button
              onClick={openPrimaryCreate}
              className="!bg-fg !text-bg shadow-xs hover:opacity-90"
              data-testid="content-library-create-btn"
            >
              <IconPlus className="h-4 w-4" />
              {tab === "templates"
                ? "New Template"
                : tab === "files"
                  ? "Add File or Link"
                  : "New Micro-Page"}
            </Button>
          )
        }
      />

      {tabQuery.isError && !tabQuery.data && <LoadError onRetry={() => void tabQuery.refetch()} />}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[220px_1fr] lg:items-start">
        {/* Clean 220px Folder Sidebar */}
        <aside aria-label="Content folders" data-testid="content-folder-sidebar">
          <div className="mb-2 flex items-center justify-between px-2">
            <h2 className="text-[13px] font-semibold text-fg">Folders</h2>
            <button
              type="button"
              onClick={() => setAddingFolder((v) => !v)}
              className="rounded-md p-1 text-muted transition-colors hover:bg-hover hover:text-fg"
              aria-label="New folder"
              data-testid="new-folder-toggle"
            >
              <IconFolderPlus className="h-4 w-4" />
            </button>
          </div>

          {addingFolder && (
            <form
              className="mb-2.5 flex items-center gap-1.5 px-1"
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
                className="h-8 px-2.5 text-xs"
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
                "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
                selectedFolderId === null
                  ? "bg-brand-soft/60 font-medium text-brand-hover"
                  : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              <IconFolder className="h-4 w-4 shrink-0" />
              <span className="truncate">All content</span>
            </button>
            {folders.map((folder) =>
              editingFolderId === folder.id ? (
                <form
                  key={folder.id}
                  className="flex items-center gap-1 px-1 py-1"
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
                    "group flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-[13px] transition-colors",
                    selectedFolderId === folder.id
                      ? "bg-brand-soft/60 font-medium text-brand-hover"
                      : "text-muted hover:bg-hover hover:text-fg",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId(folder.id)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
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
        </aside>

        {/* Main Content Grid */}
        <div className="min-w-0 space-y-5">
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
                  { id: "templates", label: "Templates" },
                  { id: "files", label: "Files & Links" },
                  { id: "pages", label: "Micro-Pages" },
                  { id: "sequences", label: "Sequences" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-[13px] transition-colors max-sm:min-h-11",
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
              <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
              <Input
                aria-label="Search content library"
                placeholder="Search content..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 pl-8.5 text-xs"
              />
            </div>
          </div>

          {/* Tab 1: Message Templates */}
          {tab === "templates" &&
            (templatesQuery.isPending ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                <Skeleton className="h-44 rounded-xl" />
                <Skeleton className="h-44 rounded-xl" />
                <Skeleton className="h-44 rounded-xl" />
              </div>
            ) : filteredTemplates.length === 0 ? (
              <Card className="rounded-2xl shadow-card">
                <EmptyState
                  icon={<IconTemplate />}
                  title="No message templates yet"
                  body="Save WhatsApp, email, SMS, and call scripts with @clientName merge tokens for fast outreach."
                  action={
                    <Button variant="secondary" onClick={openCreateTemplate}>
                      <IconPlus className="h-4 w-4" />
                      Create Template
                    </Button>
                  }
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {filteredTemplates.map((tpl) => (
                  <Card
                    key={tpl.id}
                    className="flex flex-col justify-between overflow-hidden"
                    data-testid={`template-card-${tpl.id}`}
                  >
                    <div className="p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-[14px] font-semibold text-fg">{tpl.title}</h3>
                          <p className="mt-0.5 text-xs capitalize text-muted">
                            {tpl.channel}
                            {tpl.subject ? ` · ${tpl.subject}` : ""}
                          </p>
                        </div>
                        <Menu
                          label={`Actions for ${tpl.title}`}
                          align="end"
                          trigger={
                            <Button
                              size="icon"
                              variant="ghost"
                              aria-label={`Actions for ${tpl.title}`}
                            >
                              <IconMore className="h-4 w-4" />
                            </Button>
                          }
                        >
                          <MenuItem icon={<IconEdit />} onSelect={() => openEditTemplate(tpl)}>
                            Edit template
                          </MenuItem>
                          <MenuItem
                            icon={<IconTrash />}
                            danger
                            onSelect={() => deleteTemplateMutation.mutate(tpl.id)}
                          >
                            Delete
                          </MenuItem>
                        </Menu>
                      </div>
                      <p className="mt-3 line-clamp-4 whitespace-pre-wrap text-xs leading-relaxed text-muted">
                        {tpl.body}
                      </p>
                    </div>
                    <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-xs">
                      <span className="tabular-nums text-subtle">
                        Used {tpl.useCount} {tpl.useCount === 1 ? "time" : "times"}
                      </span>
                      <CopyButton value={tpl.body} label="Copy" toastText="Template copied" />
                    </div>
                  </Card>
                ))}
              </div>
            ))}

          {/* Tab 2: Tracked PDFs & Files */}
          {tab === "files" &&
            (assetsQuery.isPending ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                <Skeleton className="h-56 rounded-xl" />
                <Skeleton className="h-56 rounded-xl" />
                <Skeleton className="h-56 rounded-xl" />
              </div>
            ) : filteredFiles.length === 0 ? (
              <Card className="rounded-2xl shadow-card">
                <EmptyState
                  icon={<IconFilePdf />}
                  title="No tracked files or links yet"
                  body="Upload brochures, proposals, or add links to generate per-lead tracked URLs with page dwell."
                  action={
                    <Button variant="secondary" onClick={openCreateFile}>
                      <IconPlus className="h-4 w-4" />
                      Add File or Link
                    </Button>
                  }
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {filteredFiles.map((asset) => (
                  <Card
                    key={asset.id}
                    className="flex flex-col justify-between overflow-hidden"
                    data-testid={`asset-card-${asset.id}`}
                  >
                    <div>
                      {/* Clean cover preview header */}
                      <div className="flex h-28 items-center justify-between bg-fill/45 px-5">
                        <div className="grid h-11 w-11 place-items-center rounded-xl bg-surface text-brand-hover shadow-card">
                          {asset.kind === "pdf" ? (
                            <IconFilePdf className="h-5 w-5" />
                          ) : (
                            <IconLink className="h-5 w-5" />
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-muted">
                          {asset.subteamId ? (
                            <Badge tone="neutral">{asset.subteamId}</Badge>
                          ) : null}
                          {asset.pageCount ? (
                            <span className="tabular-nums">{asset.pageCount} pages</span>
                          ) : null}
                          <Badge tone={asset.fileKey ? "ok" : "neutral"}>
                            {asset.fileKey ? "Hosted" : asset.kind.toUpperCase()}
                          </Badge>
                        </div>
                      </div>
                      <div className="p-4">
                        <h3 className="truncate text-[14px] font-semibold text-fg">{asset.title}</h3>
                        {asset.description ? (
                          <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">
                            {asset.description}
                          </p>
                        ) : (
                          <p className="mt-1 truncate text-xs text-subtle">
                            {asset.fileName || asset.externalUrl || "Tracked link"}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => openShareModal(asset, false)}
                      >
                        <IconExternalLink className="h-3.5 w-3.5" />
                        Share Link
                      </Button>

                      <Menu
                        label={`Actions for ${asset.title}`}
                        align="end"
                        trigger={
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`More actions for ${asset.title}`}
                          >
                            <IconMore className="h-4 w-4" />
                          </Button>
                        }
                      >
                        <MenuItem
                          icon={<IconShare />}
                          onSelect={() => openShareModal(asset, true)}
                          data-testid={`asset-qr-${asset.id}`}
                        >
                          Show QR Code
                        </MenuItem>
                        <MenuItem
                          icon={<IconChart />}
                          onSelect={() => setAnalyticsAsset(asset)}
                          data-testid={`asset-analytics-${asset.id}`}
                        >
                          View Analytics
                        </MenuItem>
                        <MenuItem icon={<IconEdit />} onSelect={() => openEditFile(asset)}>
                          Edit
                        </MenuItem>
                        <MenuItem
                          icon={<IconTrash />}
                          danger
                          onSelect={() => deleteAssetMutation.mutate(asset.id)}
                        >
                          Delete
                        </MenuItem>
                      </Menu>
                    </div>
                  </Card>
                ))}
              </div>
            ))}

          {/* Tab 3: Dynamic Micro-Pages */}
          {tab === "pages" &&
            (assetsQuery.isPending ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                <Skeleton className="h-56 rounded-xl" />
                <Skeleton className="h-56 rounded-xl" />
              </div>
            ) : filteredPages.length === 0 ? (
              <Card className="rounded-2xl shadow-card">
                <EmptyState
                  icon={<IconGlobe />}
                  title="No dynamic micro-pages yet"
                  body="Build personalized proposal or property pages with @clientName tokens, videos, maps, and CTA buttons."
                  action={
                    <Button variant="secondary" onClick={openCreatePage}>
                      <IconPlus className="h-4 w-4" />
                      Create Micro-Page
                    </Button>
                  }
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {filteredPages.map((page) => (
                  <Card
                    key={page.id}
                    className="flex flex-col justify-between overflow-hidden"
                    data-testid={`micropage-card-${page.id}`}
                  >
                    <div>
                      <div className="flex h-28 flex-col justify-between bg-brand-soft/35 p-4">
                        <div className="flex items-center justify-between">
                          <span className="grid h-8 w-8 place-items-center rounded-lg bg-surface text-brand-hover shadow-card">
                            <IconGlobe className="h-4 w-4" />
                          </span>
                          <span className="flex items-center gap-1.5 text-xs font-medium tabular-nums text-muted">
                            {page.subteamId ? <Badge tone="neutral">{page.subteamId}</Badge> : null}
                            <span>{countPageBlocks(page.pageBlocksJson)} blocks</span>
                          </span>
                        </div>
                        <p className="truncate text-[13px] font-semibold text-fg">{page.title}</p>
                      </div>
                      <div className="p-4">
                        <p className="line-clamp-2 text-xs leading-relaxed text-muted">
                          {page.description || "Personalized dynamic micro-page."}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => openShareModal(page, false)}
                      >
                        <IconExternalLink className="h-3.5 w-3.5" />
                        Lead Link
                      </Button>

                      <Menu
                        label={`Actions for ${page.title}`}
                        align="end"
                        trigger={
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`More actions for ${page.title}`}
                          >
                            <IconMore className="h-4 w-4" />
                          </Button>
                        }
                      >
                        <MenuItem
                          icon={<IconShare />}
                          onSelect={() => openShareModal(page, true)}
                        >
                          Show QR Code
                        </MenuItem>
                        <MenuItem
                          icon={<IconChart />}
                          onSelect={() => setAnalyticsAsset(page)}
                        >
                          View Analytics
                        </MenuItem>
                        <MenuItem icon={<IconEdit />} onSelect={() => openEditPage(page)}>
                          Edit Micro-Page
                        </MenuItem>
                        <MenuItem
                          icon={<IconTrash />}
                          danger
                          onSelect={() => deleteAssetMutation.mutate(page.id)}
                        >
                          Delete
                        </MenuItem>
                      </Menu>
                    </div>
                  </Card>
                ))}
              </div>
            ))}

          {/* Tab 4: Sequences overview */}
          {tab === "sequences" &&
            (sequencesQuery.isPending ? (
              <Skeleton className="h-40 rounded-xl" />
            ) : filteredSequences.length === 0 ? (
              <Card>
                <EmptyState
                  icon={<IconRepeat />}
                  title="No sequences match"
                  body="Create multi-step follow-up sequences in Follow-Ups."
                />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {filteredSequences.map((seq) => {
                  const paused = seq.status === "paused";
                  return (
                    <Card key={seq.id} className="flex flex-col justify-between p-4">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-[14px] font-semibold text-fg">{seq.name}</h3>
                          <Badge tone={paused ? "warn" : "ok"} dot>
                            {seq.status}
                          </Badge>
                        </div>
                        {seq.description && (
                          <p className="mt-1 text-xs leading-relaxed text-muted">{seq.description}</p>
                        )}
                      </div>
                      <div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-xs">
                        <span className="tabular-nums text-subtle">
                          {countSequenceSteps(seq)} steps · {seq.timezone}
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
                          {paused ? (
                            <IconPlay className="h-3.5 w-3.5" />
                          ) : (
                            <IconPause className="h-3.5 w-3.5" />
                          )}
                          {paused ? "Resume" : "Pause"}
                        </Button>
                      </div>
                    </Card>
                  );
                })}
              </div>
            ))}
        </div>
      </div>

      {/* Create / Edit Message Template SlideOverDrawer */}
      <SlideOverDrawer
        open={templateDrawerOpen}
        onClose={() => setTemplateDrawerOpen(false)}
        size="lg"
        title={editingTemplateId ? "Edit Message Template" : "New Message Template"}
        description="Use @clientName and {{link}} tokens to personalize every message automatically."
        footer={
          <>
            <Button variant="ghost" onClick={() => setTemplateDrawerOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!tplTitle.trim() || !tplBody.trim()}
              loading={saveTemplateMutation.isPending}
              onClick={() => saveTemplateMutation.mutate()}
              data-testid="save-template-btn"
            >
              <IconCheck className="h-4 w-4" />
              {editingTemplateId ? "Update Template" : "Save Template"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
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

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="tpl-body-editor" className="text-[13px] font-medium text-fg">
                Message body
              </label>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_TOKENS.map((tok) => (
                  <button
                    key={tok}
                    type="button"
                    onClick={() => insertTokenIntoTemplate(tok)}
                    className="rounded-md bg-fill px-2 py-0.5 font-mono text-[11px] text-muted transition-colors hover:bg-hover hover:text-fg"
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
              rows={6}
              value={tplBody}
              onChange={(e) => setTplBody(e.target.value)}
            />
          </div>

          <div className="rounded-xl bg-fill/45 p-4 text-xs">
            <p className="mb-1.5 font-semibold text-muted">Preview for Maya Patel</p>
            <p className="whitespace-pre-wrap leading-relaxed text-fg">
              {renderLeadTokens(tplBody, SAMPLE_PREVIEW_CONTACT, "Brochure PDF")}
            </p>
          </div>
        </div>
      </SlideOverDrawer>

      {/* Create / Edit Tracked PDF / File SlideOverDrawer */}
      <SlideOverDrawer
        open={fileDrawerOpen}
        onClose={() => setFileDrawerOpen(false)}
        size="lg"
        title={editingFileId ? "Edit Tracked File or Link" : "Add Tracked File or Link"}
        description="Upload a PDF or image, or link an external page to track lead opens and dwell time."
        footer={
          <>
            <Button variant="ghost" onClick={() => setFileDrawerOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!canSaveFileAsset || uploadingFile}
              loading={saveFileAssetMutation.isPending}
              onClick={() => saveFileAssetMutation.mutate()}
              data-testid="save-file-asset-btn"
            >
              <IconCheck className="h-4 w-4" />
              {editingFileId ? "Update Asset" : "Save Asset"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-brand/40 bg-brand-soft/20 p-4">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-fg">
                {fileKey ? `Uploaded: ${fileName}` : "Upload PDF or Image (max 15 MB)"}
              </p>
              <p className="mt-0.5 text-xs text-muted">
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
                {fileKey ? "Replace File" : "Upload File"}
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

          <Field label="Subteam visibility">
            {(props) => (
              <div className="space-y-2">
                <Select
                  {...props}
                  value={fileCustomSubteam ? "__custom__" : fileSubteamId}
                  onChange={(e) => {
                    if (e.target.value === "__custom__") {
                      setFileCustomSubteam(true);
                    } else {
                      setFileCustomSubteam(false);
                      setFileSubteamId(e.target.value);
                    }
                  }}
                  data-testid="file-subteam-select"
                >
                  <option value="">All workspace</option>
                  {subteamOptions.map((st) => (
                    <option key={st} value={st}>
                      Subteam: {st}
                    </option>
                  ))}
                  <option value="__custom__">Specific subteam...</option>
                </Select>
                {fileCustomSubteam && (
                  <Input
                    aria-label="Subteam identifier"
                    placeholder="e.g. sydney-sales"
                    value={fileSubteamId}
                    onChange={(e) => setFileSubteamId(e.target.value)}
                    data-testid="file-subteam-input"
                  />
                )}
              </div>
            )}
          </Field>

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
                rows={3}
                value={fileDesc}
                onChange={(e) => setFileDesc(e.target.value)}
              />
            )}
          </Field>
        </div>
      </SlideOverDrawer>

      {/* Create / Edit Dynamic Micro-Page SlideOverDrawer */}
      <SlideOverDrawer
        open={pageDrawerOpen}
        onClose={() => setPageDrawerOpen(false)}
        size="xl"
        title={editingPageId ? "Edit Micro-Page" : "New Dynamic Micro-Page"}
        description="Use @clientName, {{contact.name}}, {{contact.email}}, or {{contact.phone}} in any block."
        footer={
          <>
            <Button variant="ghost" onClick={() => setPageDrawerOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!pageTitle.trim() || pageBlocks.length === 0}
              loading={saveMicroPageMutation.isPending}
              onClick={() => saveMicroPageMutation.mutate()}
              data-testid="save-micropage-btn"
            >
              <IconCheck className="h-4 w-4" />
              {editingPageId ? "Update Micro-Page" : "Create Micro-Page"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Subtitle / description">
              {(props) => (
                <Input
                  {...props}
                  value={pageDesc}
                  onChange={(e) => setPageDesc(e.target.value)}
                />
              )}
            </Field>
            <Field label="Subteam visibility">
              {(props) => (
                <div className="space-y-2">
                  <Select
                    {...props}
                    value={pageCustomSubteam ? "__custom__" : pageSubteamId}
                    onChange={(e) => {
                      if (e.target.value === "__custom__") {
                        setPageCustomSubteam(true);
                      } else {
                        setPageCustomSubteam(false);
                        setPageSubteamId(e.target.value);
                      }
                    }}
                    data-testid="page-subteam-select"
                  >
                    <option value="">All workspace</option>
                    {subteamOptions.map((st) => (
                      <option key={st} value={st}>
                        Subteam: {st}
                      </option>
                    ))}
                    <option value="__custom__">Specific subteam...</option>
                  </Select>
                  {pageCustomSubteam && (
                    <Input
                      aria-label="Micro-page subteam identifier"
                      placeholder="e.g. sydney-sales"
                      value={pageSubteamId}
                      onChange={(e) => setPageSubteamId(e.target.value)}
                      data-testid="page-subteam-input"
                    />
                  )}
                </div>
              )}
            </Field>
          </div>

          <div className="space-y-3 border-t border-line pt-4">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-fg">
                Page Blocks ({pageBlocks.length})
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setPageBlocks((prev) => [
                    ...prev,
                    {
                      localId: `blk-${Date.now()}`,
                      type: "paragraph",
                      text: "",
                      url: "",
                      address: "",
                    },
                  ])
                }
              >
                <IconPlus className="h-3.5 w-3.5" />
                Add Block
              </Button>
            </div>

            {pageBlocks.map((block, index) => (
              <div key={block.localId} className="space-y-2.5 rounded-xl bg-fill/40 p-3.5">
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
                    className="h-8 !w-44 text-xs"
                  >
                    <option value="heading">Heading</option>
                    <option value="paragraph">Paragraph</option>
                    <option value="image">Image</option>
                    <option value="youtube">YouTube Video</option>
                    <option value="map">Location Map</option>
                    <option value="button">CTA Button</option>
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
                {block.type === "map" ? (
                  <div className="space-y-2">
                    <Input
                      aria-label={`Block ${index + 1} address`}
                      placeholder="Street address, e.g. 42 Harbour St, Sydney NSW"
                      value={block.address}
                      onChange={(e) =>
                        setPageBlocks((prev) =>
                          prev.map((b) =>
                            b.localId === block.localId ? { ...b, address: e.target.value } : b,
                          ),
                        )
                      }
                    />
                    <Input
                      aria-label={`Block ${index + 1} location label`}
                      placeholder="Location label (optional, e.g. Display Suite)"
                      value={block.text}
                      onChange={(e) =>
                        setPageBlocks((prev) =>
                          prev.map((b) =>
                            b.localId === block.localId ? { ...b, text: e.target.value } : b,
                          ),
                        )
                      }
                    />
                  </div>
                ) : (
                  <Textarea
                    aria-label={`Block ${index + 1} content`}
                    rows={2}
                    placeholder={
                      block.type === "image"
                        ? "Image caption or alt text"
                        : block.type === "youtube"
                          ? "Video title or caption"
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
                )}
                {(block.type === "button" ||
                  block.type === "image" ||
                  block.type === "youtube") && (
                  <Input
                    aria-label={`Block ${index + 1} URL`}
                    type="url"
                    placeholder={
                      block.type === "youtube"
                        ? "https://www.youtube.com/watch?v=..."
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
      </SlideOverDrawer>

      {/* Generate Per-Lead Tracked Link + QR Code Modal */}
      <Dialog
        open={Boolean(shareAsset)}
        onClose={() => setShareAsset(null)}
        title={
          shareShowQr
            ? `QR Code & Link: ${shareAsset?.title ?? ""}`
            : `Create Tracked Link: ${shareAsset?.title ?? ""}`
        }
        description="Every lead receives a unique /t/:token link so page-by-page dwell time attributes cleanly."
        footer={
          <Button variant="secondary" onClick={() => setShareAsset(null)}>
            Close
          </Button>
        }
      >
        <div className="space-y-4">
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
            Generate Tracked Link{shareShowQr ? " and QR" : ""}
          </Button>

          {generatedLink && (
            <div className="space-y-3 rounded-xl bg-ok-soft/40 p-4">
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
                <div className="rounded-xl bg-white p-3 shadow-sm">
                  <QrCode
                    value={generatedLink}
                    size={184}
                    label={`QR code for ${shareAsset?.title ?? "tracked asset"}`}
                  />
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
        size="2xl"
        title={`Engagement Analytics: ${analyticsAsset?.title ?? ""}`}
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
          <div className="space-y-5" data-testid="asset-analytics-modal">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-fill/40 p-3.5">
                <p className="text-xs text-muted">Shared Links</p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-fg">
                  {analyticsQuery.data.linkCount}
                </p>
              </div>
              <div className="rounded-xl bg-fill/40 p-3.5">
                <p className="text-xs text-muted">Total Views</p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-fg">
                  {analyticsQuery.data.totalViews}
                </p>
              </div>
              <div className="rounded-xl bg-fill/40 p-3.5">
                <p className="text-xs text-muted">Unique Leads</p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-fg">
                  {analyticsQuery.data.uniqueViewers}
                </p>
              </div>
              <div className="rounded-xl bg-fill/40 p-3.5">
                <p className="text-xs text-muted">Avg Dwell</p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-fg">
                  {formatDwellDuration(analyticsQuery.data.avgDwellMs)}
                </p>
              </div>
            </div>

            {Object.keys(analyticsQuery.data.pageDwellMs).length > 0 && (
              <div className="space-y-2 border-t border-line pt-4">
                <p className="text-[13px] font-semibold text-fg">Per-page total dwell</p>
                {Object.entries(analyticsQuery.data.pageDwellMs)
                  .sort((a, b) => Number(a[0]) - Number(b[0]))
                  .map(([page, ms]) => (
                    <div key={page} className="flex items-center justify-between text-xs">
                      <span className="text-muted">Page {page}</span>
                      <span className="font-mono tabular-nums text-fg">
                        {formatDwellDuration(ms)}
                      </span>
                    </div>
                  ))}
              </div>
            )}

            <div className="space-y-2 border-t border-line pt-4">
              <p className="text-[13px] font-semibold text-fg">Recent viewers</p>
              {analyticsQuery.data.recentViewers.length === 0 ? (
                <p className="text-xs text-muted">No leads have opened this asset yet.</p>
              ) : (
                <div className="divide-y divide-line border-t border-line">
                  {analyticsQuery.data.recentViewers.map((v) => (
                    <div
                      key={v.linkId}
                      className="flex items-center justify-between gap-2 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-fg">
                          {v.contactName || v.contactPhone || v.contactEmail || "Lead"}
                        </p>
                        <p className="text-[11.5px] text-muted">
                          {v.viewCount} {v.viewCount === 1 ? "view" : "views"} ·{" "}
                          {formatDwellDuration(v.totalDwellMs)}
                        </p>
                      </div>
                      {v.lastViewedAt && (
                        <span className="shrink-0 tabular-nums text-[11.5px] text-subtle">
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
