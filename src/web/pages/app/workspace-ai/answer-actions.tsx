import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/web/lib/api";
import { Button } from "@/web/components/ui/button";
import { useDialogs } from "@/web/components/ui/confirm";
import type { WorkspaceAskMessage } from "./types";

export function AnswerActions({ m, memory, model }: { m: WorkspaceAskMessage; memory: boolean; model: boolean }) {
  const { confirm, prompt, dialogs } = useDialogs();
  const qc = useQueryClient();
  const action = useMutation({
    mutationFn: async (kind: "save" | "handoff" | "correct") => {
      if (kind === "correct") {
        const note = await prompt({ title: "Teach Maisy a correction", label: "What should Maisy remember in future workspace chats? Only this note will be saved, privately.", multiline: true, confirmLabel: "Save personal note" });
        if (!note?.trim()) return null;
        await api.create("/team-ai/memory", { scope: "personal", text: note.trim() });
        await qc.invalidateQueries({ queryKey: ["team-ai", "memory"] });
        toast.success("Personal note saved. Manage it in Memory.");
        return kind;
      }
      if (kind === "handoff" && !await confirm({
        title: "Prepare a private handoff?",
        description: "Maisy will send current excerpts from all " + m.sources.length + " listed records to the model. It will compare them, draft next steps and save a private version if every record is cited. No changes or messages will be sent to others.",
        confirmLabel: "Run handoff",
      })) return null;
      await api.post("/ask/" + (kind === "save" ? "library/" : "handoffs/") + encodeURIComponent(m.id));
      await Promise.all([qc.invalidateQueries({ queryKey: ["maisy-library"] }), qc.invalidateQueries({queryKey:["ask-state"]}), qc.invalidateQueries({queryKey:["ask-threads"]})]);
      return kind;
    },
    onError: e => toast.error(errorMessage(e)),
  });
  return <div className="flex flex-wrap items-center gap-1">
    <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => action.mutate("save")}>Save privately</Button>
    {memory && !m.mode && <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => action.mutate("correct")}>Teach a correction</Button>}
    {model && (m.mode === "local" || m.mode === "selected") && m.sources.length > 0 && m.sources.length <= 6 &&
      <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => action.mutate("handoff")}>Prepare handoff</Button>}
    {action.isPending && <span role="status" className="text-xs text-muted">Working…</span>}
    {action.isSuccess && (action.data === "save" || action.data === "handoff") &&
      <Link to="/app/ai?tab=library" className="text-sm text-brand-hover underline">Open library</Link>}
    {dialogs}
  </div>;
}
