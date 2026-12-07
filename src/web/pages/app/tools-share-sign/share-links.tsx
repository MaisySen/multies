/**
 * Tools P2: secure share links. Send a big file as a link with an expiry (1 hour to 30 days), an optional password
 * and download limit, and see each download. The file comes from an upload, a Tools result (?result=<token>) or a
 * mail attachment (?attachment=<id>). Hidden unless GET /api/tools lists the "share" feature.
 */
import { useEffect, useRef, useState, type DragEvent } from "react";
import { peekCarried, takeCarried } from "@/web/lib/carried-files";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { useConfig } from "@/web/lib/queries";
import { Button } from "@/web/components/ui/button";
import { ConfirmDialog } from "@/web/components/ui/confirm";
import { Select } from "@/web/components/ui/input";
import { Badge, Card, EmptyState, Meter, Skeleton } from "@/web/components/ui/misc";
import { LoadFailure } from "@/web/components/load-error-t1g";
import { ToolsFrame } from "@/web/components/tools/tools-frame";
import { IconCopy, IconFileUp, IconLink, IconLock, IconMail, IconTrash } from "@/web/components/ui/icon";
import { SHARE_EXPIRY_CHOICES, type KeptUsage, type ShareLinkInfo } from "@/shared/share-sign";
import type { ToolsInfo } from "@/shared/tools";
import { attachToNewEmail } from "@/web/lib/compose-files";
import { RequestsTab } from "./requests-tab"; // R88
import { SecretsTab } from "./secrets-tab"; // R88

const sizeOf = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const STATUS: Record<ShareLinkInfo["status"], { label: string; tone: "ok" | "neutral" | "warn" | "bad" }> = {
  active: { label: "Active", tone: "ok" }, expired: { label: "Expired", tone: "neutral" }, revoked: { label: "Turned off", tone: "neutral" }, used_up: { label: "Used up", tone: "warn" },
  paused: { label: "Paused after reports", tone: "bad" }, // R88
};

/** Opens a new email with the link in it, through the one "Attach to a new email" path (lib/compose-files). */
export function composeWithLink(navigate: (to: string) => void, name: string, url: string) {
  const text = `Hi,\n\nHere is ${name}: ${url}\n`;
  attachToNewEmail(navigate, {}, { subject: name, text });
}

function upload(file: File, fields: Record<string, string>): Promise<{ link: ShareLinkInfo }> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/tools/share");
    xhr.withCredentials = true;
    xhr.setRequestHeader("x-multies-upload", "1");
    xhr.onerror = () => reject(new Error("Couldn't reach Multies. Check your connection and try again."));
    xhr.onload = () => {
      let body: { error?: { message?: string } } & Partial<{ link: ShareLinkInfo }> = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status === 201 && body.link) resolve(body as { link: ShareLinkInfo });
      else reject(new Error(body.error?.message || "That didn't work. Try again."));
    };
    xhr.send(fd);
  });
}

function LinkRow({ l }: { l: ShareLinkInfo }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const detail = useQuery({ queryKey: ["tools-share", l.id], enabled: open, queryFn: () => api.get<ShareLinkInfo>(`/tools/share/${l.id}`) });
  const revoke = useMutation({
    mutationFn: () => api.del<ShareLinkInfo>(`/tools/share/${l.id}`),
    onSuccess: () => { setConfirm(false); toast.success("Link turned off"); void qc.invalidateQueries({ queryKey: ["tools-share"] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const st = STATUS[l.status];
  return (
    <li className="border-b border-line py-3 last:border-0" data-testid="share-row">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 truncate font-medium">{l.name}</span>
        <Badge tone={st.tone}>{st.label}</Badge>
        {l.hasPassword && <Badge><IconLock className="h-3 w-3" />Password</Badge>}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted">
        <span>{sizeOf(l.bytes)}</span>
        <span>{l.downloads} {l.downloads === 1 ? "download" : "downloads"}{l.maxDownloads !== null ? ` of ${l.maxDownloads}` : ""}</span>
        {!!l.views && <span>{l.views} {l.views === 1 ? "view" : "views"}</span>}
        <span>{l.status === "active" ? "Expires" : "Ended"} {when(l.expiresAt)}</span>
        <span className="ml-auto flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? "Hide activity" : "Activity"}</Button>
          {l.status === "active" && <Button size="sm" variant="ghost" onClick={() => setConfirm(true)} disabled={revoke.isPending}><IconTrash className="h-3.5 w-3.5" />Turn off</Button>}
        </span>
      </div>
      {open && (
        <div className="mt-2 overflow-x-auto rounded-lg bg-fill p-3 text-[13px]">
          {detail.isLoading ? <Skeleton className="h-4 w-40" /> : detail.isError ? <LoadFailure error={detail.error} onRetry={() => detail.refetch()} /> : !detail.data?.log?.length ? <p className="text-muted">No views or downloads yet.</p> : (
            <table className="w-full min-w-[360px]"><thead><tr className="text-left text-muted"><th className="py-1 font-medium">When</th><th className="font-medium">What</th><th className="font-medium">Where</th><th className="font-medium">Browser</th></tr></thead>
              <tbody>{detail.data.log.map((d, i) => <tr key={i}><td className="py-1">{when(d.at)}</td><td>{d.kind === "view" ? "Viewed" : "Downloaded"}</td><td>{[d.region, d.country].filter(Boolean).join(", ") || "Unknown"}</td><td>{d.agent ?? "Unknown"}</td></tr>)}</tbody></table>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => revoke.mutate()}
        busy={revoke.isPending}
        title={`Turn off ${l.name}?`}
        description="The link stops working and the shared file is deleted for good. You can't undo this."
        confirmLabel="Turn off and delete"
      />
    </li>
  );
}

function ShareFilesTab() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const list = useQuery({ queryKey: ["tools-share"], queryFn: () => api.get<{ links: ShareLinkInfo[]; usage: KeptUsage }>("/tools/share") });
  const result = params.get("result");
  const attachment = params.get("attachment");
  const fromName = params.get("name") ?? "";
  const [file, setFile] = useState<File | null>(() => (result || attachment ? null : peekCarried()[0] ?? null));
  useEffect(() => { takeCarried(); }, []);
  const [expires, setExpires] = useState(String(7 * 86_400));
  const [password, setPassword] = useState("");
  const [limit, setLimit] = useState("");
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<ShareLinkInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const source = result ? "result" : attachment ? "attachment" : file ? "upload" : null;
  const create = async () => {
    setError(null); setBusy(true);
    try {
      const opts = { expiresInSeconds: Number(expires), password: password || null, maxDownloads: limit ? Number(limit) : null, notifyFirst: notify };
      const r = source === "upload" && file
        ? await upload(file, { expiresInSeconds: expires, password, maxDownloads: limit, notifyFirst: notify ? "true" : "false" })
        : await api.post<{ link: ShareLinkInfo }>("/tools/share/from", source === "result" ? { source: "result", token: result, ...opts } : { source: "attachment", attachmentId: attachment, ...opts });
      setMade(r.link);
      void qc.invalidateQueries({ queryKey: ["tools-share"] });
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  const drop = (e: DragEvent) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) setFile(f); };
  const field = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand";

  return (
    <div className="space-y-5" data-testid="share-files-tab">
      <Card className="space-y-4 p-5">
        {made?.url ? (
          <div className="space-y-3" data-testid="share-made">
            <p className="font-medium">Your link is ready</p>
            <div className="flex gap-2 max-sm:flex-col">
              <input readOnly value={made.url} className={field} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} />
              <Button variant="outline" onClick={() => { void navigator.clipboard?.writeText(made.url!); toast.success("Link copied"); }}><IconCopy className="h-4 w-4" />Copy</Button>
              <Button onClick={() => composeWithLink(navigate, made.name, made.url!)}><IconMail className="h-4 w-4" />Email it</Button>
            </div>
            <p className="text-[13px] text-muted">This is the only time the full link is shown. It expires {when(made.expiresAt)}.</p>
            <Button variant="ghost" size="sm" onClick={() => { setMade(null); setFile(null); setPassword(""); }}>Share another file</Button>
          </div>
        ) : (
          <>
            {source === "result" || source === "attachment" ? (
              <div className="flex items-center gap-3 rounded-lg bg-fill px-3 py-2.5 text-sm"><IconLink className="h-4 w-4 text-muted" /><span className="truncate">{fromName || "Chosen file"}</span><span className="text-muted">{source === "result" ? "from Tools" : "from your mail"}</span></div>
            ) : (
              <div onDragOver={(e) => e.preventDefault()} onDrop={drop} className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line-strong px-4 py-8 text-center">
                <IconFileUp className="h-6 w-6 text-muted" />
                {file ? <p className="text-sm"><span className="font-medium">{file.name}</span> <span className="text-muted">{sizeOf(file.size)}</span></p> : <p className="text-sm text-muted">Drop a file here, up to 25 MB</p>}
                <input ref={input} type="file" className="hidden" data-testid="share-file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                <Button variant="outline" size="sm" onClick={() => input.current?.click()}>{file ? "Choose another file" : "Choose a file"}</Button>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1 text-[13px] font-medium">Expires after
                <Select value={expires} onChange={(e) => setExpires(e.target.value)} data-testid="share-expiry">
                  {SHARE_EXPIRY_CHOICES.map((c) => <option key={c.seconds} value={c.seconds}>{c.label}</option>)}
                </Select>
              </label>
              <label className="space-y-1 text-[13px] font-medium">Download limit <span className="font-normal text-muted">(optional)</span>
                <input className={field} type="number" min={1} max={1000} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="No limit" />
              </label>
              <label className="space-y-1 text-[13px] font-medium sm:col-span-2">Password <span className="font-normal text-muted">(optional, tell it to them another way)</span>
                <input className={field} type="password" autoComplete="new-password" minLength={4} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />Email me when it is first downloaded</label>
            {error && <p role="alert" className="text-sm text-bad">{error}</p>}
            <Button onClick={create} loading={busy} disabled={!source || (password.length > 0 && password.length < 4)} data-testid="share-create"><IconLink className="h-4 w-4" />Create link</Button>
          </>
        )}
      </Card>
      <section>
        <div className="mb-2 flex items-center justify-between gap-4">
          <h2 className="text-[15px] font-semibold">Your links</h2>
          {list.data && <div className="w-48 text-right text-[12px] text-muted"><Meter value={list.data.usage.bytes} max={list.data.usage.cap} label="Storage for shared files" /><span>{sizeOf(list.data.usage.bytes)} of {sizeOf(list.data.usage.cap)} used</span></div>}
        </div>
        <Card className="px-5 py-1">
          {list.isLoading ? <div className="py-4"><Skeleton className="h-5 w-2/3" /></div> : list.isError ? <LoadFailure error={list.error} onRetry={() => list.refetch()} className="py-4" /> : !list.data?.links.length ? <p className="py-6 text-center text-sm text-muted">No share links yet.</p> : <ul>{list.data.links.map((l) => <LinkRow key={l.id} l={l} />)}</ul>}
        </Card>
        <p className="mt-3 text-[12px] text-muted">Shared files are deleted when the link expires or is turned off. The activity log keeps the time, the region and the browser, never the full address. Link previews in chat apps are not counted as views.</p>
      </section>
    </div>
  );
}

type ShareTab = "files" | "requests" | "secrets";
const TABS: { id: ShareTab; label: string; feature: string; line: string }[] = [
  { id: "files", label: "Share files", feature: "share", line: "Send big files as links that expire, and see every view and download." },
  { id: "requests", label: "File requests", feature: "file_requests", line: "Ask anyone for files with a link. No account needed." },
  { id: "secrets", label: "Secret links", feature: "secrets", line: "Send a password or a file that deletes itself once opened." },
];

/** R88: Secure share. One page, three tabs (each behind its own Tools feature), the tab in ?tab= so links and Back work. */
export function ShareLinksPage() {
  const config = useConfig();
  const [params, setParams] = useSearchParams();
  const tools = useQuery({ queryKey: ["tools"], enabled: !!config.data?.tools, queryFn: () => api.get<ToolsInfo>("/tools") });
  const features = tools.data?.features ?? [];
  const tabs = TABS.filter((t) => (features as string[]).includes(t.feature));
  const asked = params.get("tab") as ShareTab | null;
  const active: ShareTab = tabs.find((t) => t.id === asked)?.id ?? tabs[0]?.id ?? "files";
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const unavailable = !!config.data && (!config.data.tools || (!!tools.data && !tabs.length));
  const loadError = config.isError && !config.data
    ? { error: config.error, retry: () => config.refetch() }
    : tools.isError && !tools.data
      ? { error: tools.error, retry: () => tools.refetch() }
      : null;
  const pick = (id: ShareTab) => setParams((p) => { const n = new URLSearchParams(p); n.set("tab", id); if (id !== "requests") n.delete("request"); return n; }, { replace: true });
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === active);
    const next = e.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(i - 1 + tabs.length) % tabs.length] : e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[tabs.length - 1] : null;
    if (!next) return;
    e.preventDefault(); pick(next.id); refs.current[next.id]?.focus();
  };
  const line = TABS.find((t) => t.id === active)?.line ?? TABS[0].line;
  return (
    <ToolsFrame entryKey="share" title="Secure share" description={line} usage={false} testId="share-page">
      {unavailable ? (
        <EmptyState title="Secure share is not available" body="Ask your workspace admin about Tools." />
      ) : loadError ? (
        <LoadFailure block error={loadError.error} onRetry={loadError.retry} />
      ) : config.isPending || tools.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          {tabs.length > 1 && (
            <div role="tablist" aria-label="Secure share" onKeyDown={onKey} className="-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1" data-testid="share-tabs">
              {tabs.map((t) => (
                <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab" id={`share-tab-${t.id}`} aria-selected={active === t.id} aria-controls={`share-panel-${t.id}`} tabIndex={active === t.id ? 0 : -1}
                  onClick={() => pick(t.id)}
                  className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2.5 text-[14px] font-medium outline-none transition-colors focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-brand max-sm:min-h-11 ${active === t.id ? "border-brand text-fg" : "border-transparent text-muted hover:text-fg"}`}>{t.label}</button>
              ))}
            </div>
          )}
          <div role="tabpanel" id={`share-panel-${active}`} aria-labelledby={tabs.length > 1 ? `share-tab-${active}` : undefined}>
            {active === "requests" ? <RequestsTab /> : active === "secrets" ? <SecretsTab /> : <ShareFilesTab />}
          </div>
        </>
      )}
    </ToolsFrame>
  );
}
