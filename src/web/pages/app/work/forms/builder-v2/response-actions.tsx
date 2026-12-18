import { useState } from "react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { NextStepDialog, useCrmTimelineOn } from "../../crm-timeline";

type Answer = { id: string; label: string; value: string };

export function ResponseActions({ contactId, taskId, formTitle, answers }: {
  contactId?: string | null; taskId?: string | null; formTitle: string; answers: Answer[];
}) {
  const qc = useQueryClient();
  const crm = useCrmTimelineOn();
  const [mode, setMode] = useState<"doc" | "follow" | null>(null);
  const [title, setTitle] = useState(() => (formTitle.trim() || "Form response").slice(0, 180) + " • Brief");
  const [included, setIncluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ id: string; title: string } | null>(null);
  const [followUp, setFollowUp] = useState("");
  const selected = answers.filter(a => included.includes(a.id));
  const create = async () => {
    if (!title.trim() || !selected.length || busy || created) return;
    setBusy(true);
    try {
      // Use text nodes. A respondent's input must never become a link, embed or editor command.
      const content = selected.flatMap(({ label, value }) => [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: label }] },
        ...value.split(/\r?\n/).map(text => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] })),
      ]);
      const links = [
        ...(contactId ? [{ type: "contact", id: contactId }] : []),
        ...(taskId ? [{ type: "task", id: taskId }] : []),
      ];
      const { doc } = await api.post<{ doc: { id: string; title: string } }>("/docs",
        { title: title.trim(), content: { type: "doc", content }, links });
      setCreated(doc);
      setMode(null);
      for (const key of ["docs", "doc-tree", "linked-docs"]) void qc.invalidateQueries({ queryKey: [key] });
    } catch (error) { showError(error as Error); }
    finally { setBusy(false); }
  };
  if (!contactId && !answers.length) return null;
  return <section aria-label="Response actions" className="space-y-3 rounded-xl border border-line p-3 max-sm:[&_button]:min-h-11">
    <div className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:grid-cols-2 max-sm:[&>*:only-child]:col-span-2">
      {contactId && <Link className={`inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-3.5 text-sm font-medium text-white hover:underline ${crm.on && !followUp && answers.length && !created ? "max-sm:col-span-2" : ""}`}
        to={`/app/contacts/${encodeURIComponent(contactId)}`}>Open contact</Link>}
      {contactId && crm.on && !followUp && <Button variant="secondary" className="max-sm:px-1 aria-expanded:bg-brand-soft" disabled={busy} aria-expanded={mode === "follow"}
        onClick={() => setMode(mode === "follow" ? null : "follow")}>Follow up</Button>}
      {!!answers.length && !created && <Button variant="secondary" className="max-sm:px-1 aria-expanded:bg-brand-soft" disabled={busy} aria-expanded={mode === "doc"}
        onClick={() => setMode(mode === "doc" ? null : "doc")}>Create brief</Button>}
    </div>
    {contactId && mode === "follow" && <NextStepDialog type="contact" id={contactId}
      inlineTitle={("Follow up on " + (formTitle || "form response")).slice(0, 200)}
      onSaved={setFollowUp} onClose={() => setMode(null)} />}
    {followUp && <p role="status" className="text-sm text-fg">Next step added · {followUp}</p>}
    {created && <div role="status"><Link className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline"
      to={`/app/docs/${encodeURIComponent(created.id)}`}>Open brief · {created.title}</Link></div>}
    {mode === "doc" && <form onSubmit={e => { e.preventDefault(); void create(); }} className="space-y-3">
      <label className="block text-sm font-medium">Doc title
        <Input value={title} maxLength={200} onChange={e => setTitle(e.target.value)} className="mt-1" />
      </label>
      <p className="text-sm text-muted">Choose answers to include in a new workspace Doc. {contactId && taskId
        ? "It will link to the contact and task." : contactId ? "It will link to the contact." : taskId ? "It will link to the task." : ""} Nothing is sent.</p>
      <fieldset disabled={busy} className="min-w-0 divide-y divide-line">
        <legend className="sr-only">Answers for the brief</legend>
        {answers.map(a => <label key={a.id} className="flex min-h-11 cursor-pointer items-start gap-2 py-2 text-sm">
          <input type="checkbox" className="mt-1 size-4 shrink-0 accent-[var(--color-brand)]" aria-label={a.label}
            checked={included.includes(a.id)} onChange={e => setIncluded(e.target.checked ? [...included, a.id] : included.filter(id => id !== a.id))} />
          <span className="min-w-0"><span className="block font-medium">{a.label}</span>
            <span className="block whitespace-pre-wrap text-muted">{a.value}</span></span>
        </label>)}
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setMode(null)}>Cancel</Button>
        <Button type="submit" disabled={!title.trim() || !selected.length} loading={busy}>Create Doc ({selected.length})</Button>
      </div>
    </form>}
  </section>;
}
