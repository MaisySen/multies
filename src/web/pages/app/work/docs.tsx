import { useProgressiveList } from "@/web/components/ui/progressive-list";
import { NoDocsArt, NoSearchResultsArt } from "@/web/components/illustrations";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lazyPage } from "@/web/components/lazy-page";
import { toast } from "sonner";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { NewTableDialog, TableDoc, useTablesOn } from "./tables-r125";
import { CatchupCard } from "@/web/components/catchup-card"; // R31
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Transaction } from "@tiptap/pm/state";
import { IconArrowLeft, IconBold, IconDocs, IconDownload, IconFolderPlus, IconHeading2, IconImage, IconInfo, IconItalic, IconLink, IconList, IconListOrdered, IconMaximize, IconMinimize, IconPlay, IconPlus, IconQuote, IconShapes, IconSpellcheck, IconSparkle, IconBook, IconTable, IconTasks, IconTemplate, IconTrash, IconUser } from "@/web/components/ui/icon";
import { DocBubbleMenu, DocInlineAiPrompt } from "./doc-ai-k1";
import { api, ApiError } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { EditorExit } from "./editor-exit";
import { useDialogs } from "@/web/components/ui/confirm";
import { Dialog } from "@/web/components/ui/dialog";
import { Field, Input } from "@/web/components/ui/input";
import { EmptyState, PageHeader, Skeleton } from "@/web/components/ui/misc";
import { timeAgo } from "@/web/lib/format";
import { cn } from "@/web/lib/cn";
import { useDebounced } from "@/web/lib/search";
import { useConfig, useMe } from "@/web/lib/queries";
import { colourFor, meta, type CollabSession } from "./doc-collab";
import { docExtensions, liveDomEvents, liveKeyDown, useCollabDoc, useCollabSession } from "./collab-editor";
import { tone } from "@/web/components/app-bits";
import { MeetingNotesBacklink } from "./meeting-notes";
import { ShareButton } from "./share-sheet"; // R26 (MB-87)
import { IconMore } from "@/web/components/ui/icons"; // PAR1
import { Menu, MenuItem } from "@/web/components/ui/menu"; // PAR1
import { runSlashItem, SlashMenu } from "./slash-menu"; // R31: "/" menu for every block
import { SLASH_ITEMS } from "@/web/lib/slash-commands";
import { uploadDocImage } from "@/web/lib/docs-blocks"; // R32: table, image and callout blocks
import { ImageInsertDialog, ImageToolbar, TableMenu } from "./doc-block-menus";
import { DocBreadcrumbs, DocTreeSidebar, LinkedFrom, PageLinkPicker, deleteDocConfirm, useBracketTrigger, useDocTree } from "./doc-tree";
import { recordRecent } from "@/web/lib/palette-recents"; // R36
import { DocHistoryButton, DocHistoryPanel } from "./doc-history-r39"; // R39: page history
import { docKindOf, whiteboardDocContent } from "@/shared/docs-visual"; // R89: whiteboards, mind map, Present
import { pageBoardExport } from "./docs-visual/whiteboard-view";
import type { PMNode } from "@/web/lib/mindmap-tree";
import { DocCommentsButton, DocCommentsPanel } from "./doc-comments-r103"; // R103
import { CourseDoc, NewCourseDialog, useCoursesOn } from "./courses-r129"; // R129
import { TrashDialog, restoreDoc, usePolishOn } from "@/web/components/trash-pol1"; // POL1
import { SpellButton } from "@/web/components/spell-check-r103";
import { SpellAttrs, fixInEditor } from "./doc-spell-r103";
import { LoadError } from "@/web/components/load-error-t1g"; // T1G (T1-8)
import { AskAboutButton, askAboutHref, useAskAboutOn } from "@/web/components/ask-about-td1"; // TD1
import { DocLangLazy } from "@/web/components/lang-tools-r116-lazy"; // R116
import { ReferencesPanel } from "@/web/components/mentions-td5"; // TD5
import { tr } from "@/web/i18n"; // R104B
import "@/web/i18n/w2/en-docs"; // R104B

const MindMapView = lazyPage(() => import("./docs-visual/mindmap-view"), "MindMapView");
const PresentOverlay = lazyPage(() => import("./docs-visual/present"), "PresentOverlay");
const PresenterWindow = lazyPage(() => import("./docs-visual/present"), "PresenterWindow");

interface DocSummary { id: string; title: string; excerpt: string; updatedAt: string; projectId: string | null; kind?: "doc" | "whiteboard" | "table" | "course" }
interface Doc extends DocSummary { accessScope?: "org" | "restricted"; canEdit?: boolean; canManageShares?: boolean; myRole?: string; content: Record<string, unknown>; text: string; version: number; links: { type: string; id: string }[] }
type DocMode = "doc" | "mindmap";

export function DocsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [raw, setQ] = useState("");
  const term = useDebounced(raw.trim());
  const q = raw.trim() ? term : "";
  const search = useRef<HTMLInputElement>(null);
  const docs = useQuery({ queryKey: ["docs", q], queryFn: async () => (await api.get<{ docs: DocSummary[] }>(`/docs${q ? `?q=${encodeURIComponent(q)}` : ""}`)).docs });
  const results = useProgressiveList(q, raw.trim() === q ? docs.data?.length ?? 0 : 0);
  const visual = useConfig().data?.docsVisual !== false; // R89
  const [creating, setCreating] = useState<"doc" | "whiteboard" | "folder" | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const create = async (kind: "doc" | "whiteboard" = "doc") => {
    if (creating) return;
    setCreating(kind);
    try {
      const r = await api.post<{ doc: Doc }>("/docs", kind === "whiteboard" ? { title: "Untitled whiteboard", content: whiteboardDocContent() } : { title: "Untitled", text: "" });
      qc.setQueryData(["doc", r.doc.id], r.doc);
      navigate(`/app/docs/${r.doc.id}`);
    } catch (e) { showError(e as Error); } finally { setCreating(null); }
  };
  // R30: /app/docs?new=1 (from the command menu) starts a new doc once, then opens it. R89: ?new=whiteboard.
  const [params] = useSearchParams();
  const started = useRef(false);
  const tablesOn = useTablesOn(); // R125
  const [newTable, setNewTable] = useState(false);
  const coursesOn = useCoursesOn(); // R129
  const [newCourse, setNewCourse] = useState(false);
  const polishOn = usePolishOn(); // POL1: Docs, Trash for deleted tables and courses
  const [trashOpen, setTrashOpen] = useState(false);
  useEffect(() => {
    const n = params.get("new");
    if (n === "table" && tablesOn && !started.current) { started.current = true; setNewTable(true); return; }
    if (n === "course" && coursesOn && !started.current) { started.current = true; setNewCourse(true); return; } // R129
    if ((n !== "1" && n !== "whiteboard") || started.current) return;
    started.current = true;
    void create(n === "whiteboard" ? "whiteboard" : "doc");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, tablesOn, coursesOn]);
  return (
    <div className="flex flex-col gap-2 lg:flex-row lg:gap-6">
      {folderName !== null && <Dialog open onClose={() => { if (!creating) setFolderName(null); }} title={tr("docs.new_folder")} description={tr("docs.folder_hint")}>
        <form className="space-y-3" onSubmit={async (event) => {
          event.preventDefault();
          if (!folderName.trim() || creating) return;
          setCreating("folder");
          try {
            const { doc } = await api.post<{ doc: Doc }>("/docs", { title: folderName.trim(), text: "" });
            void qc.invalidateQueries({ queryKey: ["doc-tree"] });
            void qc.invalidateQueries({ queryKey: ["docs"] });
            navigate(`/app/docs/${doc.id}`);
          } catch (error) { showError(error as Error); }
          finally { setCreating(null); }
        }}>
          <Field label={tr("docs.folder_name")}>{(p) => <Input {...p} autoFocus maxLength={200} value={folderName} onChange={(e) => setFolderName(e.target.value)} />}</Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" disabled={!!creating} onClick={() => setFolderName(null)}>{tr("common.cancel")}</Button><Button type="submit" disabled={!folderName.trim() || !!creating} loading={creating === "folder"}>{tr("common.create")}</Button></div>
        </form>
      </Dialog>}
      {newTable && <NewTableDialog open onClose={() => setNewTable(false)} />}
      <DocTreeSidebar />
      <div className="min-w-0 flex-1">
      {newCourse && <NewCourseDialog open onClose={() => setNewCourse(false)} />}
      {trashOpen && <TrashDialog open onClose={() => setTrashOpen(false)} />}
      <PageHeader title={tr("nav.docs")} description={tr("docs.briefs_meeting_notes_and_plans_linked_to_tasks_p")} actions={<div className="flex flex-wrap items-center gap-1.5 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:[&>*]:justify-center"><Link to="/app/templates?kind=doc" className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] max-sm:min-h-11 font-medium text-muted hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"><IconTemplate className="h-4 w-4" />{tr("docs.doc_templates")}</Link><Button size="sm" variant="ghost" onClick={() => setFolderName("")} disabled={creating !== null}><IconFolderPlus className="h-4 w-4" />{tr("docs.new_folder")}</Button>{polishOn && <Button variant="ghost" size="sm" onClick={() => setTrashOpen(true)} data-testid="docs-trash"><IconTrash className="h-4 w-4" />{tr("mailfolder.trash")}</Button>}{coursesOn && <Link to="/app/docs/learning" className="inline-flex min-h-8 max-sm:min-h-11 items-center rounded-lg px-2.5 text-[13px] font-medium text-muted hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" data-testid="my-learning-link">{tr("docs.my_learning")}</Link>}{coursesOn && <Button variant="ghost" size="sm" onClick={() => setNewCourse(true)} data-testid="new-course"><IconBook className="h-4 w-4" />{tr("docs.new_course")}</Button>}{tablesOn && <Button variant="ghost" size="sm" onClick={() => setNewTable(true)} data-testid="new-table"><IconTable className="h-4 w-4" />{tr("docs.new_table")}</Button>}{visual && <Button variant="ghost" size="sm" onClick={() => void create("whiteboard")} disabled={creating !== null} loading={creating === "whiteboard"} data-testid="new-whiteboard"><IconShapes className="h-4 w-4" />{tr("docs.new_whiteboard")}</Button>}<Button size="sm" onClick={() => void create()} disabled={creating !== null} loading={creating === "doc"}><IconPlus className="h-4 w-4" />{tr("mywork.new_doc")}</Button></div>} />
      <Input ref={search} type="search" aria-label={tr("docs.search_docs")} placeholder={tr("docs.search_docs")} value={raw} onChange={(e) => setQ(e.target.value)} className="mb-4 max-w-sm" />
      {raw.trim() !== q ? <Skeleton className="h-40" /> : docs.isError && !docs.data ? <LoadError onRetry={() => docs.refetch()} /> : docs.isPending ? <Skeleton className="h-40" /> : !docs.data?.length ? (
        <EmptyState icon={<IconDocs />} art={q ? <NoSearchResultsArt /> : <NoDocsArt />} title={q ? tr("docs.no_docs_match") : tr("docs.no_docs_yet")} body={q ? tr("docs.try_another_search") : "Write a brief or notes and link it to the work it belongs to."}
          action={q ? <Button variant="secondary" onClick={() => { setQ(""); search.current?.focus(); }}>{tr("mail.clear_search")}</Button> : <Button variant="secondary" onClick={() => void create()} disabled={creating !== null} loading={creating === "doc"}>{tr("mywork.new_doc")}</Button>} />
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-3" data-testid="doc-list">
          {docs.data.slice(0, results.limit).map((d) => (
            <li key={d.id} className="min-w-0"><Link to={`/app/docs/${d.id}`} className="block h-full [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-brand rounded-xl border border-line bg-surface p-4 transition-colors hover:border-line-strong">
              <div className="flex items-center gap-2 text-[14px] font-medium [&>svg]:shrink-0">{d.kind === "course" ? <IconBook className="h-4 w-4 text-muted" aria-label={tr("docs.course")} /> : d.kind === "table" ? <IconTable className="h-4 w-4 text-muted" aria-label={tr("docs.table")} /> : d.kind === "whiteboard" ? <IconShapes className="h-4 w-4 text-muted" aria-label={tr("docs.whiteboard")} /> : <IconDocs className="h-4 w-4 text-muted" />}{d.title || tr("docs.untitled")}</div>
              <p className="mt-2 line-clamp-3 whitespace-pre-line text-[13px] leading-relaxed text-muted">{d.excerpt || tr("docs.empty")}</p>
              <p className="mt-3 text-[12px] text-subtle">{tr("docs.edited_updatedat", { updatedAt: timeAgo(d.updatedAt) })}</p>
            </Link></li>
          ))}
        </ul>
      )}
      {results.next}
      </div>
    </div>
  );
}

function ToolButton({ on, label, active, children }: { on: () => void; label: string; active?: boolean; children: React.ReactNode }) {
  return <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={on} aria-label={label} aria-pressed={active} title={label}
    className={cn("inline-flex shrink-0 items-center justify-center rounded-md p-1.5 text-muted transition-colors duration-150 ease-out hover:bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:h-11 max-sm:w-11 max-sm:rounded-lg [&_svg]:h-4 [&_svg]:w-4 max-sm:[&_svg]:h-5 max-sm:[&_svg]:w-5", active && "bg-brand-soft text-brand-hover hover:bg-brand-soft hover:text-brand-hover")}>{children}</button>;
}

export function DocPage() {
  // R89: the presenter's second window shows only the presenter view (and never joins the room, so it can not
  // become the client that saves).
  const [sp] = useSearchParams();
  return sp.get("present") === "presenter" ? <PresenterDoc start={Number(sp.get("slide")) || 0} /> : <DocPageMain />;
}

function PresenterDoc({ start }: { start: number }) {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: ["doc", id], queryFn: async () => (await api.get<{ doc: Doc }>(`/docs/${id}`)).doc, refetchOnWindowFocus: false });
  if (!q.data && q.isError) return <div className="p-6"><LoadError onRetry={() => q.refetch()} /></div>; // T1G (T1-8)
  if (!q.data) return <div className="p-6"><Skeleton className="h-64" /></div>;
  return <Suspense fallback={null}><PresenterWindow docId={id} doc={q.data.content as unknown as PMNode} title={q.data.title} start={start} /></Suspense>;
}

function DocPageMain() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ["doc", id], queryFn: async () => (await api.get<{ doc: Doc }>(`/docs/${id}`)).doc, refetchOnWindowFocus: false, staleTime: 5_000 });
  // Co-editing when the room answers; otherwise the single person editor.
  const collab = useCollabSession(id);
  // R39: a restore from page history replaces the page; the editor starts again from the restored doc.
  const qc = useQueryClient();
  const [replaced, setReplaced] = useState(0);
  const onReplaced = useCallback((d: Doc) => { qc.setQueryData(["doc", id], d); setReplaced((n) => n + 1); }, [qc, id]);

  // R129: a course doc is its own page (learn, build, assign, progress). R125: a table doc is its own page (grid, kanban, calendar, form) instead of the text editor.
  const body = q.error instanceof ApiError && q.error.status === 403
    ? <EmptyState icon={<IconDocs />} title="You don't have access to this doc" body="Ask the doc owner or a workspace admin to share it with you." action={<Button onClick={() => navigate("/app/docs")}>{tr("docs.all_docs")}</Button>} />
    : q.error instanceof ApiError && q.error.status === 404
    ? <EmptyState icon={<IconDocs />} title={tr("docs.doc_not_found")} body="It may have been deleted." action={<Button onClick={() => navigate("/app/docs")}>{tr("docs.all_docs")}</Button>} />
    : (q.data as { kind?: string } | undefined)?.kind === "course" ? <CourseDoc docId={id} /> : q.data?.kind === "table" ? <><AskAboutButton kind="tables" id={id} title={q.data?.title} wrap="mb-2 flex justify-end" /><TableDoc docId={id} /></> : q.isPending || (q.data && !collab) ? <div className="mx-auto max-w-3xl space-y-3" aria-busy="true" data-testid="doc-opening">
      {q.data ? <><div className="min-h-11" /><h1 className="text-[26px] font-semibold tracking-tight">{q.data.title || tr("docs.untitled")}</h1><p className="text-[12px] text-muted" role="status">Opening the editor…</p>{q.data.text && <div className="min-h-64 whitespace-pre-wrap break-words">{q.data.text.slice(0, 4000)}</div>}</>
        : <><Skeleton className="h-11 w-full" /><Skeleton className="h-9 w-1/2" /><Skeleton className="h-64" /></>}
    </div>
    : q.data === undefined || !collab ? <LoadError onRetry={() => q.refetch()} /> // T1G (T1-8): a server failure is not "not found"
    : <DocEditor key={`${id}:${collab.session ? "live" : "solo"}:${replaced}`} doc={q.data} session={collab.session} onReplaced={onReplaced} />;
  // R24.5: the page tree beside the doc.
  return <div className="flex flex-col gap-2 lg:flex-row lg:gap-6"><DocTreeSidebar currentId={id} /><div className="min-w-0 flex-1">{body}{q.data && <ReferencesPanel type="doc" id={id} className="mx-auto max-w-3xl px-1" />}</div></div>;
}

/** R124: the doc editor inside another page (a blog post): same editor, co editing and saving, without the tree, back link or delete. */
export function EmbeddedDoc({ docId }: { docId: string }) {
  const q = useQuery({ queryKey: ["doc", docId], queryFn: async () => (await api.get<{ doc: Doc }>(`/docs/${docId}`)).doc, refetchOnWindowFocus: false });
  const collab = useCollabSession(docId);
  const qc = useQueryClient();
  const [replaced, setReplaced] = useState(0);
  const onReplaced = useCallback((d: Doc) => { qc.setQueryData(["doc", docId], d); setReplaced((n) => n + 1); }, [qc, docId]);
  if (q.isPending || !collab) return <div className="space-y-3" aria-busy="true"><Skeleton className="h-9 w-1/2" /><Skeleton className="h-64" /></div>;
  if (!q.data) return <LoadError onRetry={() => q.refetch()} />;
  return <DocEditor key={`${docId}:${collab.session ? "live" : "solo"}:${replaced}`} doc={q.data} session={collab.session} onReplaced={onReplaced} embed />;
}

const EDITOR_PROPS = { attributes: { class: "mm-prose min-h-[50vh] outline-none", "aria-label": "Doc body", role: "textbox", "aria-multiline": "true" } };

const LIVE_EDITOR_PROPS = { ...EDITOR_PROPS, handleKeyDown: liveKeyDown, handleDOMEvents: liveDomEvents };

// R89: a whiteboard doc is one board; typing outside the board (into the hidden lines around it) is ignored, and
// keys can not delete the board itself.
const BOARD_KEYS = new Set(["Enter", "Backspace", "Delete"]);
const BOARD_PROPS = { attributes: { class: "mm-board-doc outline-none", "aria-label": "Whiteboard" }, handleTextInput: () => true, handlePaste: () => true, handleDrop: () => true, handleKeyDown: (_v: unknown, e: KeyboardEvent) => BOARD_KEYS.has(e.key) };
const LIVE_BOARD_PROPS = { ...BOARD_PROPS, handleDOMEvents: liveDomEvents };

function DocEditor({ doc, session, onReplaced, embed = false }: { doc: Doc; session: CollabSession | null; onReplaced: (d: Doc) => void; /** R124: inside the blog post editor (no back link, breadcrumbs or delete). */ embed?: boolean }) {
  const docsPlus = !!useConfig().data?.docsPlus; // R103
  const translateOn = !!useConfig().data?.translateR116; // R116
  const [commentsOpen, setCommentsOpen] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("comments") === "1");
  // R36: an opened doc joins "Recently opened" in the command menu (device only, no server write).
  useEffect(() => { recordRecent({ kind: "item", id: `/app/docs/${doc.id}`, label: doc.title || tr("docs.untitled"), url: `/app/docs/${doc.id}`, hint: tr("nav.doc") }); }, [doc.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const { confirm, dialogs } = useDialogs();
  const id = doc.id;
  const navigate = useNavigate();
  const askAboutOn = useAskAboutOn();
  const qc = useQueryClient();
  const me = useMe();
  const spellOpenRef = useRef<(() => void) | null>(null);
  const [title, setTitle] = useState(doc.title);
  const [titleTouched, setTitleTouched] = useState(false);
  const placeholderTitle = !titleTouched && doc.version === 1 && title === "Untitled" && !doc.text.trim();
  const onUpdate = useRef<(tr?: Transaction) => void>(() => {});
  const userName = me.data?.user.name || me.data?.user.email || "Someone";
  const userColour = colourFor(me.data?.user.id ?? userName);
  // Stable options: a new extensions array or editorProps object on a render makes Tiptap
  // reconfigure the view, which redraws the shared document and drops the cursor.
  // R89: boards and diagrams read the title (file names) and the person's name and colour (cursors) through refs.
  const titleRef = useRef(title);
  titleRef.current = title;
  const userRef = useRef({ name: userName, color: userColour });
  userRef.current = { name: userName, color: userColour };
  const extensions = useMemo(() => docExtensions(session, { upload: (f: File) => uploadDocImage(id, f), onError: showError }, { title: () => titleRef.current, user: () => userRef.current }), [session, id]);
  const canEdit = doc.canEdit !== false;
  const isBoard = (doc.kind ?? docKindOf(doc.content)) === "whiteboard";
  const editor = useEditor({
    extensions,
    editable: canEdit,
    // No content key at all in a live session: the room is the content, and an option
    // that differs from the editor's own makes Tiptap reconfigure on every render.
    ...(session ? {} : { content: doc.content as never }),
    editorProps: isBoard ? (session ? LIVE_BOARD_PROPS : BOARD_PROPS) : session ? LIVE_EDITOR_PROPS : EDITOR_PROPS,
    onUpdate: ({ transaction }) => onUpdate.current(transaction),
    immediatelyRender: true,
  });
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.setEditable(canEdit);
  }, [editor, canEdit]);

  // The save loop (leader only when live) is shared with the meeting notes: collab-editor.ts.
  const { state, peers, save, schedule, saveFailed } = useCollabDoc({
    doc, session, editor, delayMs: 900, user: { name: userName, color: userColour },
    soloExtra: () => ({ title: titleRef.current }),
    onSaved: () => {
      void qc.invalidateQueries({ queryKey: ["docs"] });
      void qc.invalidateQueries({ queryKey: ["doc-tree"] }); // R24.5: titles in the tree
      void qc.invalidateQueries({ queryKey: ["backlinks"] });
    },
  });
  onUpdate.current = schedule;

  const rename = (next: string) => {
    if (!canEdit) return;
    titleRef.current = next;
    setTitleTouched(true);
    setTitle(next);
    if (session) meta(session.ydoc).set("title", next);
    schedule(undefined, next);
  };

  // Live session: follow the shared title.
  useEffect(() => {
    if (!session) return;
    const m = meta(session.ydoc);
    const onMeta = () => { const t = m.get("title"); if (typeof t === "string") setTitle(t); };
    m.observe(onMeta);
    onMeta();
    return () => m.unobserve(onMeta);
  }, [session]);

  const e = editor;
  const tree = useDocTree();
  const [picker, setPicker] = useState(false);
  const openPicker = useCallback(() => setPicker(true), []);
  const [imageDialog, setImageDialog] = useState(false);
  const openImageDialog = useCallback(() => setImageDialog(true), []);
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const openInlineAi = useCallback(() => setInlineAiOpen(true), []);
  const [wide, setWide] = useState(() => {
    try { return localStorage.getItem(`mm.docWidth.${id}`) === "wide"; } catch { return false; }
  });
  const toggleWide = () => {
    setWide((prev) => {
      const next = !prev;
      try { if (next) localStorage.setItem(`mm.docWidth.${id}`, "wide"); else localStorage.removeItem(`mm.docWidth.${id}`); } catch { /* private mode */ }
      return next;
    });
  };
  const aiOn = !!useConfig().data?.askR110;
  const uploadImage = useCallback((f: File) => uploadDocImage(id, f), [id]);
  useBracketTrigger(editor, openPicker);
  const [history, setHistory] = useState(false); // R39: page history panel
  const openHistory = useCallback(() => setHistory(true), []);
  // R89: mind map mode (?mode=mindmap) and Present (?present=1), both off the same editor.
  const visual = useConfig().data?.docsVisual !== false;
  const [sp, setSp] = useSearchParams();
  const mode: DocMode = visual && !isBoard && sp.get("mode") === "mindmap" ? "mindmap" : "doc";
  const presenting = visual && !isBoard && sp.get("present") === "1";
  const setParam = (k: string, v: string | null) => setSp((p) => { const n = new URLSearchParams(p); if (v === null) n.delete(k); else n.set(k, v); return n; }, { replace: true });
  const [savingTemplate, setSavingTemplate] = useState(false);
  const templateInFlight = useRef(false);
  const saveAsTemplate = async () => {
    if (!editor || editor.isDestroyed || templateInFlight.current) return;
    templateInFlight.current = true;
    setSavingTemplate(true);
    try {
      // Save the visible editor snapshot, including edits the collaboration leader has not persisted yet.
      await api.post("/templates", {
        kind: "doc", fromDocId: id, name: titleRef.current.trim().slice(0, 120) || undefined,
        docSnapshot: { title: titleRef.current.trim().slice(0, 200), content: editor.getJSON() },
      });
      void qc.invalidateQueries({ queryKey: ["templates"] });
      toast.success(tr("docs.saved_as_a_doc_template"), {
        action: { label: tr("docs.doc_templates"), onClick: () => navigate("/app/templates?kind=doc") },
      });
    } catch (err) { showError(err as Error); }
    finally { templateInFlight.current = false; setSavingTemplate(false); }
  };
  const [exporting, setExporting] = useState(false);
  const exportPdf = async () => {
    if (!editor || editor.isDestroyed || exporting) return;
    setExporting(true);
    try {
      const { downloadDocPdf } = await import("@/web/lib/doc-pdf-r103");
      await downloadDocPdf(titleRef.current || "Untitled", editor.getJSON());
    } catch (err) { showError(err as Error); }
    finally { setExporting(false); }
  };
  const polishOn = usePolishOn();
  const deleteDoc = async () => {
    if (!(await confirm({ ...deleteDocConfirm(tree.data?.tree, id, title), confirmLabel: tr("docs.delete_doc") }))) return;
    if (state !== "saved" && !(await save())) return;
    try {
      await api.del(`/docs/${id}`);
      void qc.invalidateQueries({ queryKey: ["docs"] });
      void qc.invalidateQueries({ queryKey: ["doc-tree"] });
      void qc.invalidateQueries({ queryKey: ["doc-trash"] });
      qc.removeQueries({ queryKey: ["doc", id], exact: true });
      void qc.invalidateQueries({ queryKey: ["docs-links-r103"] });
      navigate("/app/docs");
      if (polishOn) {
        toast.success(`${isBoard ? "Whiteboard" : "Doc"} moved to the trash`, {
          duration: 10_000,
          action: { label: "Undo", onClick: () => void restoreDoc(qc, id).then((ok) => { if (ok) { toast.success("Restored"); navigate(`/app/docs/${id}`); } }) },
        });
      }
    } catch (err) {
      showError(err as Error);
    }
  };
  const status = !canEdit ? "View only" : state === "saving" ? "Saving" : state === "unsaved" ? "Unsaved changes" : state === "conflict" ? "Changed elsewhere. Reload to see the latest." : "Saved";
  return (
    <div className={cn("mx-auto transition-[max-width] duration-200", isBoard ? "max-w-none" : mode === "mindmap" || wide ? "max-w-6xl" : "max-w-3xl")} data-doc-kind={isBoard ? "whiteboard" : "doc"} data-mode={mode}>
      {dialogs}
      {!embed && <EditorExit pending={state !== "saved"} error={state === "conflict" ? status : saveFailed ? "The doc could not be saved. Your changes are still here." : null}
        retry={state === "conflict" ? undefined : () => void save()} />}
      {saveFailed && <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-bad-soft p-2 text-sm" role="alert">
        Couldn’t save this doc. Your changes are still here.
        <Button variant="secondary" onClick={() => void save()}>Retry</Button>
      </div>}
      <div className="mb-3 flex min-h-11 flex-wrap items-center gap-2 text-[12.5px] text-subtle sm:flex-wrap max-sm:-mx-2 max-sm:-mt-3 max-sm:mb-1 max-sm:gap-0" data-testid="doc-bar">
        {!embed && <Link to="/app/docs" className="inline-flex items-center gap-1 hover:text-fg max-sm:h-11 max-sm:shrink-0 max-sm:gap-0.5 max-sm:rounded-lg max-sm:pl-1 max-sm:pr-2 max-sm:text-[16px] max-sm:text-brand-hover max-sm:active:bg-hover"><IconArrowLeft className="h-3.5 w-3.5 max-sm:h-5 max-sm:w-5" />{tr("nav.docs")}</Link>}
        {session && (
          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 max-sm:mr-1" data-testid="collab-presence" aria-label={peers.length ? `Also here: ${peers.map((p) => p.name).join(", ")}` : tr("docs.only_you_are_here")}>
            <span className="inline-flex items-center gap-1 text-[12px]"><span className="h-1.5 w-1.5 rounded-full bg-good max-sm:h-2 max-sm:w-2" aria-hidden /><span className="max-sm:sr-only">{tr("docs.live")}</span></span>
            {peers.map((p) => (
              <span key={p.clientId} data-testid="collab-peer" title={p.name} className="inline-flex max-w-[10rem] items-center gap-1 whitespace-nowrap rounded-full border border-line px-2 py-0.5 text-[12px] text-fg">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: tone(p.color) }} aria-hidden /><span className="truncate">{p.name.split(" ")[0]}</span>
              </span>
            ))}
          </div>
        )}
        <span className={cn(!session && "ml-auto", "shrink-0 whitespace-nowrap max-sm:mr-1", state === "saved" && "max-sm:sr-only", state === "conflict" && "max-sm:order-last max-sm:basis-full max-sm:whitespace-normal max-sm:px-2 max-sm:pt-1 max-sm:text-bad")} role="status">{status}</span>
        {visual && !isBoard && (
          <div role="group" aria-label={tr("tasks.view")} className="inline-flex shrink-0 rounded-lg border border-line p-0.5 max-sm:hidden" data-testid="doc-mode">
            {(["doc", "mindmap"] as DocMode[]).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setParam("mode", m === "doc" ? null : "mindmap")}
                className={cn("rounded-md px-2 py-0.5 text-[12.5px] transition-colors duration-150", mode === m ? "bg-brand-soft font-medium text-brand-hover" : "text-muted hover:text-fg")}>{m === "doc" ? tr("nav.doc") : tr("taskview.mind_map")}</button>
            ))}
          </div>
        )}
        {visual && !isBoard && (
          <button type="button" aria-label={tr("docs.present")} title={tr("docs.present")} data-testid="present-button" onClick={() => setParam("present", "1")}
            className="inline-flex shrink-0 items-center justify-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-fg max-sm:h-11 max-sm:min-w-11 max-sm:rounded-lg">
            <IconPlay className="h-4 w-4 max-sm:h-5 max-sm:w-5" /><span className="max-lg:hidden">{tr("docs.present")}</span>
          </button>
        )}
        {isBoard && (
          <>
            <button type="button" aria-label={tr("docs.download_as_png")} onClick={() => void pageBoardExport.current?.("png")} className="inline-flex shrink-0 items-center justify-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-fg max-sm:h-11 max-sm:min-w-11 max-sm:rounded-lg"><IconDownload className="h-4 w-4" /><span className="max-sm:hidden">PNG</span></button>
            <button type="button" aria-label={tr("docs.download_as_svg")} onClick={() => void pageBoardExport.current?.("svg")} className="inline-flex shrink-0 items-center justify-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-fg max-sm:hidden"><IconDownload className="h-4 w-4" />SVG</button>
          </>
        )}
        <ShareButton kind="doc" targetId={id} onExport={isBoard || !editor ? undefined : () => void exportPdf()} />
        {docsPlus && <DocCommentsButton docId={id} open={commentsOpen} onToggle={() => setCommentsOpen((o) => !o)} />}
        {!embed && <AskAboutButton kind="docs" id={id} title={title} compact wrap="max-sm:hidden" />}
        {!isBoard && mode === "doc" && (
          <button
            type="button"
            aria-label={wide ? "Standard page width" : "Full page width"}
            aria-pressed={wide}
            title={wide ? "Standard page width" : "Full page width"}
            data-testid="doc-width-toggle"
            onClick={toggleWide}
            className={cn("inline-flex shrink-0 items-center justify-center rounded px-1.5 py-1 hover:bg-hover hover:text-fg max-md:hidden", wide && "bg-brand-soft text-brand-hover")}
          >
            {wide ? <IconMinimize className="h-4 w-4" /> : <IconMaximize className="h-4 w-4" />}
          </button>
        )}
        {!isBoard && <button type="button" aria-label={tr("docs.download_text_pdf")} title={tr("docs.text_pdf_tooltip")} className="inline-flex items-center rounded p-1.5 hover:bg-hover hover:text-fg max-sm:hidden" disabled={exporting || !editor} aria-busy={exporting} onClick={() => void exportPdf()}><IconDownload className="h-4 w-4" /></button>}
        {translateOn && !isBoard && <DocLangLazy editor={editor} title={title} />}
        <DocHistoryButton onOpen={openHistory} />
        {canEdit && <button type="button" aria-label={tr("docs.save_as_template")} title={tr("docs.save_as_template")} className="inline-flex items-center justify-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-fg max-sm:hidden" onClick={() => void saveAsTemplate()} disabled={savingTemplate || !editor} aria-busy={savingTemplate}>
          <IconTemplate className="h-4 w-4" /><span className="max-2xl:hidden">{tr("docs.save_as_template")}</span>
        </button>}
        {!embed && canEdit && <button type="button" aria-label={tr("docs.delete_doc")} className="inline-flex shrink-0 items-center justify-center rounded p-1 hover:text-bad max-sm:hidden" onClick={() => void deleteDoc()}><IconTrash className="h-4 w-4" /></button>}
        {/* PAR1: on a phone the bar has no room for every action, so the less used ones sit in More (nothing is off screen). */}
        <div className="shrink-0" data-testid="doc-more">
          <Menu label={tr("docs.more_doc_actions")} sheet trigger={<button type="button" aria-label={tr("docs.more_doc_actions")} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg max-sm:h-11 max-sm:w-11"><IconMore className="h-5 w-5" aria-hidden /></button>}>
            {!embed && askAboutOn && <MenuItem icon={<IconSparkle />} title="Ask a question about this item" onSelect={() => navigate(askAboutHref("docs", id, title))}>Ask about this</MenuItem>}
            {!isBoard && mode === "doc" && <MenuItem icon={wide ? <IconMinimize /> : <IconMaximize />} onSelect={toggleWide}>{wide ? "Standard page width" : "Full page width"}</MenuItem>}
            {docsPlus && e && !isBoard && mode === "doc" && <MenuItem icon={<IconSpellcheck />} onSelect={() => spellOpenRef.current?.()}>{tr("docs.spelling")}</MenuItem>}
            {!isBoard && <MenuItem icon={<IconDownload />} title={tr("docs.text_pdf_tooltip")} disabled={exporting || !editor} onSelect={() => void exportPdf()}>{tr("docs.download_text_pdf")}</MenuItem>}
            {canEdit && <MenuItem icon={<IconTemplate />} disabled={savingTemplate || !editor} onSelect={() => void saveAsTemplate()}>{tr("docs.save_as_template")}</MenuItem>}
            {!embed && canEdit && <MenuItem icon={<IconTrash />} danger onSelect={() => void deleteDoc()}>{tr("docs.delete_doc")}</MenuItem>}
          </Menu>
        </div>
      </div>
      {!embed && <DocBreadcrumbs docId={id} title={title} />}
      <h1 className="sr-only">{title || tr("docs.untitled_doc")}</h1>
      <input aria-label={tr("docs.doc_title")} value={placeholderTitle ? "" : title}
        readOnly={!canEdit}
        onChange={(ev) => rename(ev.target.value)}
        onBlur={() => { if (canEdit && state === "unsaved" && !saveFailed) void save(); }}
        className={cn("w-full bg-transparent font-semibold tracking-tight outline-none", isBoard ? "text-[20px]" : "text-[26px]")} placeholder={tr("docs.untitled")} />
      {!isBoard && <MeetingNotesBacklink docId={doc.id} />}
      {!isBoard && mode === "doc" && <CatchupCard key={`catchup-${doc.id}`} type="doc" id={doc.id} className="mx-0" />}
      {!isBoard && doc.links.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {doc.links.map((l) => (
            <Link key={`${l.type}:${l.id}`} to={l.type === "task" ? `/app/tasks?view=list&task=${l.id}` : l.type === "contact" ? `/app/contacts/${l.id}` : l.type === "project" ? `/app/tasks?project=${l.id}` : "#"}
              className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[12px] text-muted hover:text-fg">
              {l.type === "task" ? <IconTasks className="h-3 w-3" /> : l.type === "contact" ? <IconUser className="h-3 w-3" /> : <IconDocs className="h-3 w-3" />}{tr("docs.linked")} {l.type}
            </Link>
          ))}
        </div>
      )}
      {visual && !isBoard && (
        <div role="group" aria-label={tr("tasks.view")} className="mt-3 inline-flex rounded-lg border border-line p-0.5 sm:hidden">
          {(["doc", "mindmap"] as DocMode[]).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => setParam("mode", m === "doc" ? null : "mindmap")}
              className={cn("min-h-10 rounded-md px-3 text-[14px]", mode === m ? "bg-brand-soft font-medium text-brand-hover" : "text-muted")}>{m === "doc" ? tr("nav.doc") : tr("taskview.mind_map")}</button>
          ))}
        </div>
      )}
      {e && canEdit && !isBoard && mode === "doc" && (
        <div className={cn("sticky top-0 z-10 mt-4 flex flex-wrap gap-0.5 rounded-lg border border-line/60 bg-surface/85 p-1 backdrop-blur max-sm:mt-3 max-sm:flex-wrap max-sm:gap-0 max-sm:border-line max-sm:bg-surface/95 max-sm:p-0.5 max-sm:shadow-card",
          // Let the toolbar wrap on narrow phones so every control stays reachable.
          embed ? "max-sm:-mx-1 max-sm:rounded-xl" : "max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0")} role="toolbar" aria-label={tr("docs.formatting")} data-testid="doc-toolbar">
          <ToolButton label={tr("docs.bold")} active={e.isActive("bold")} on={() => e.chain().focus().toggleBold().run()}><IconBold /></ToolButton>
          <ToolButton label={tr("docs.italic")} active={e.isActive("italic")} on={() => e.chain().focus().toggleItalic().run()}><IconItalic /></ToolButton>
          <ToolButton label={tr("docs.heading")} active={e.isActive("heading", { level: 2 })} on={() => e.chain().focus().toggleHeading({ level: 2 }).run()}><IconHeading2 /></ToolButton>
          <ToolButton label={tr("docs.bulleted_list")} active={e.isActive("bulletList")} on={() => e.chain().focus().toggleBulletList().run()}><IconList /></ToolButton>
          <ToolButton label={tr("docs.numbered_list")} active={e.isActive("orderedList")} on={() => e.chain().focus().toggleOrderedList().run()}><IconListOrdered /></ToolButton>
          <ToolButton label={tr("nav.quote")} active={e.isActive("blockquote")} on={() => e.chain().focus().toggleBlockquote().run()}><IconQuote /></ToolButton>
          {docsPlus && <SpellButton compact openRef={spellOpenRef} wrapClassName="max-sm:hidden" getText={() => e.getText({ blockSeparator: "\n" })} onFix={(f) => fixInEditor(e, f)} />}
          <ToolButton label={tr("docs.link_a_page_or_task")} active={picker} on={() => setPicker((p) => !p)}><IconLink /></ToolButton>
          <Menu label="Insert block" sheet trigger={<button type="button" aria-label="Insert block" title="Insert block. You can also type / in the document." onMouseDown={(event) => event.preventDefault()} className="inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-muted hover:bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand max-sm:h-11 max-sm:min-w-11"><IconPlus className="h-4 w-4" /><span className="max-sm:sr-only">Insert</span></button>}>
            <MenuItem icon={<IconTable />} onSelect={() => {
              const item = SLASH_ITEMS.find((block) => block.id === "table");
              if (item) { const pos = e.state.selection.from; runSlashItem(e, item, { from: pos, to: pos }); }
            }}>Table</MenuItem>
            <MenuItem icon={<IconImage />} onSelect={openImageDialog}>Image</MenuItem>
            <MenuItem icon={<IconTasks />} onSelect={() => e.chain().focus().toggleTaskList().run()}>Checklist</MenuItem>
            <MenuItem icon={<IconInfo />} onSelect={() => e.chain().focus().setCallout("info").run()}>Callout</MenuItem>
            {docsPlus && <MenuItem icon={<IconTasks />} onSelect={() => setCommentsOpen(true)}>Comment</MenuItem>}
            <span className="block px-2.5 py-1 text-[12px] text-muted">Type / in the document for all blocks</span>
          </Menu>
          <PageLinkPicker editor={e} open={picker} onClose={() => setPicker(false)} selfId={id} />
        </div>
      )}
      {mode === "mindmap" && editor && (
        <div className="mt-4 flex h-[calc(100dvh-220px)] min-h-[420px] flex-col">
          <Suspense fallback={<Skeleton className="h-full" />}>
            <MindMapView editor={editor} title={title} readOnly={!editor.isEditable} onRenameTitle={rename} />
          </Suspense>
        </div>
      )}
      {!isBoard && mode === "doc" && (
        <DocInlineAiPrompt editor={editor} open={inlineAiOpen} onClose={() => setInlineAiOpen(false)} docTitle={title} />
      )}
      <div className={cn(isBoard ? "mt-2 h-[calc(100dvh-170px)] min-h-[420px] max-sm:h-[calc(100dvh-150px)]" : "mt-4", mode === "mindmap" && "hidden")}><EditorContent editor={editor} className={isBoard ? "h-full" : undefined} /></div>
      {presenting && editor && (
        <Suspense fallback={null}>
          <PresentOverlay docId={id} doc={editor.getJSON() as PMNode} title={title} start={Number(sp.get("slide")) || 0} onClose={() => setParam("present", null)} />
        </Suspense>
      )}
      {!isBoard && mode === "doc" && <DocBubbleMenu editor={editor} docId={id} docTitle={title} aiEnabled={aiOn} />}
      <SlashMenu editor={editor} onLinkPicker={openPicker} onImage={openImageDialog} onAi={openInlineAi} />
      {docsPlus && <SpellAttrs editor={editor} />}
      {docsPlus && <DocCommentsPanel docId={id} open={commentsOpen} onClose={() => setCommentsOpen(false)} />}
      <TableMenu editor={editor} />
      <ImageToolbar editor={editor} />
      <ImageInsertDialog editor={editor} open={imageDialog} onClose={() => setImageDialog(false)} upload={uploadImage} />
      {!isBoard && <div className="pb-24"><LinkedFrom docId={id} /></div>}
      <DocHistoryPanel docId={id} open={history} onClose={() => setHistory(false)} currentText={editor?.getText({ blockSeparator: "\n" }) ?? doc.text}
        beforeChange={async () => { if (state !== "saved" && !(await save())) throw new Error("Save your changes before changing page history."); }} onRestored={(d) => onReplaced(d as Doc)} />
    </div>
  );
}
