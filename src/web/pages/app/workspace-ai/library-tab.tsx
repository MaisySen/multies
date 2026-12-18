import { useState } from "react";
import { Link } from "react-router";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { Button } from "@/web/components/ui/button";
import { Input, Textarea } from "@/web/components/ui/input";
import { Card, CopyButton } from "@/web/components/ui/misc";
import { Dialog } from "@/web/components/ui/dialog";
import { useDialogs } from "@/web/components/ui/confirm";

type Revision = { title: string; text: string; savedAt: number; restoredFrom?: number };
type Entry = { id: string; threadId: string; revision: number; updatedAt: number; favorite: boolean;
  current: Revision; sources: { n: number; title: string; url: string }[] };
type Detail = Entry & { versions: Revision[] };
const key = ["maisy-library"];
const path = (id: string) => "/ask/library/" + encodeURIComponent(id);

function Editor({ entry, close }: { entry: Detail; close: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(entry.current.title);
  const [text, setText] = useState(entry.current.text);
  const [view, setView] = useState(entry.versions.length);
  const old = view !== entry.versions.length;
  const version = entry.versions[view - 1];
  const save = useMutation({
    mutationFn: () => api.patch(path(entry.id), { revision: entry.revision, ...(old ? { restore: view } : { title, text }) }),
    onSuccess: () => { close(); void qc.invalidateQueries({ queryKey: key }); toast.success("Version saved"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onClose={close} title="Private versions"
      description="Edits stay in your library. Check the original evidence before sharing changes."
      footer={<>
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button loading={save.isPending} disabled={!old && (!title.trim() || !text.trim() || (title === entry.current.title && text === entry.current.text))}
          onClick={() => save.mutate()}>{old ? "Restore as new version" : "Save version"}</Button>
      </>}>
      <div className="space-y-3">
        <select className="w-full rounded-lg border border-line bg-elevated p-2" aria-label="Version" value={view}
          onChange={e => setView(Number(e.target.value))}>
          {entry.versions.map((v, i) => <option key={i} value={i + 1}>
            Version {i + 1} · {new Date(v.savedAt).toLocaleString()}{v.restoredFrom ? " · Restored from " + v.restoredFrom : ""}
          </option>)}
        </select>
        <Input aria-label="Entry title" value={old ? version.title : title} readOnly={old} maxLength={120} onChange={e => setTitle(e.target.value)} />
        <Textarea aria-label="Entry text" value={old ? version.text : text} readOnly={old} rows={8} maxLength={16000} onChange={e => setText(e.target.value)} />
        <CopyButton label="Copy version" value={old ? version.text : text} />
        {entry.sources.map(s => <Link key={s.n} to={s.url} className="block truncate text-sm text-brand-hover underline">[{s.n}] {s.title}</Link>)}
      </div>
    </Dialog>
  );
}

export function LibraryTab() {
  const qc = useQueryClient();
  const { confirm, dialogs } = useDialogs();
  const [query, setQuery] = useState("");
  const [stars, setStars] = useState(false);
  const [edit, setEdit] = useState("");
  const list = useInfiniteQuery({
    queryKey: key, initialPageParam: "", gcTime: 0, retry: false,
    queryFn: ({ pageParam }) => api.get<{ items: Entry[]; next: string | null }>("/ask/library?cursor=" + encodeURIComponent(pageParam)),
    getNextPageParam: last => last.next ?? undefined,
  });
  const detail = useQuery({
    queryKey: [...key, edit], queryFn: () => api.get<Detail>(path(edit)), enabled: !!edit, gcTime: 0, retry: false,
  });
  const change = useMutation({
    mutationFn: ({ item, remove }: { item: Entry; remove?: boolean }) => remove
      ? api.del(path(item.id) + "?revision=" + item.revision)
      : api.patch(path(item.id), { revision: item.revision, favorite: !item.favorite }),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const entries = (list.data?.pages.flatMap(p => p.items) ?? [])
    .filter(i => (!stars || i.favorite) && (i.current.title + " " + i.current.text).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt - a.updatedAt);
  return <section className="space-y-3" aria-label="Private library">
    <p className="text-sm text-muted">Only you can see these entries. Deleting the original chat deletes its saved versions.</p>
    <div className="flex flex-wrap gap-2">
      <Input className="min-w-0 flex-1" aria-label="Search loaded entries" placeholder="Search loaded entries" value={query} onChange={e => setQuery(e.target.value)} />
      <Button variant={stars ? "secondary" : "ghost"} aria-pressed={stars} onClick={() => setStars(!stars)}>Favorites</Button>
    </div>
    {list.isError || (edit && detail.isError) ? <Button variant="secondary" onClick={() => { setEdit(""); void list.refetch(); }}>Reload library</Button> :
      list.isPending ? <p role="status">Loading your library…</p> :
      entries.length === 0 ? <p>No matching entries. Save an answer from chat to keep a private copy.</p> :
      entries.map(item => <Card key={item.id} className="space-y-2 p-4">
        <h3 className="break-words font-semibold">{item.current.title}</h3>
        <p className="line-clamp-4 whitespace-pre-wrap break-words text-sm">{item.current.text}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setEdit(item.id)}>Edit &amp; versions</Button>
          <Button size="sm" variant="ghost" aria-pressed={item.favorite} disabled={change.isPending} onClick={() => change.mutate({ item })}>{item.favorite ? "Unfavorite" : "Favorite"}</Button>
          <Link className="text-sm text-brand-hover underline" to={"/app/ai?thread=" + encodeURIComponent(item.threadId)}>Original chat</Link>
          <Button size="sm" variant="ghost" disabled={change.isPending} onClick={async () => {
            if (await confirm({ title: "Remove all saved versions?", description: "Your original conversation stays in chat.", confirmLabel: "Remove", tone: "danger" })) change.mutate({item, remove: true});
          }}>Remove</Button>
        </div>
      </Card>)}
    {list.hasNextPage && <Button variant="secondary" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load more</Button>}
    {edit && detail.data && !detail.isError && <Editor key={edit} entry={detail.data} close={() => setEdit("")} />}
    {dialogs}
  </section>;
}
