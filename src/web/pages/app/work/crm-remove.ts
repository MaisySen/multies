import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useDialogs } from "@/web/components/ui/confirm";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";

export function useRemoveCrmRecord(kind: "contact" | "lead" | "deal", id: string, name: string, onRemoved?: () => void) {
  const qc = useQueryClient();
  const { confirm, dialogs } = useDialogs();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const path = `/${kind === "deal" ? "deals" : "contacts"}/${encodeURIComponent(id)}`;
  const refresh = () => Promise.all(["contacts", "contact", "crm-leads", "crm-leads-stats-by-source", "deals", "crm-forecast"].map(
    (key) => qc.invalidateQueries({ queryKey: [key] }),
  ));
  const remove = async () => {
    if (!id || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      if (!(await confirm({
        title: `Delete ${kind}?`,
        description: `${name} will be removed from active lists. Its history is kept and you can undo this right after deleting it.`,
        confirmLabel: `Delete ${kind}`,
      }))) return;
      const { version } = await api.del<{ ok: true; version: number }>(path);
      await refresh();
      onRemoved?.();
      toast.success(`${kind[0].toUpperCase() + kind.slice(1)} deleted.`, {
        duration: 15_000,
        action: { label: "Undo", onClick: () => {
          void api.post(`${path}/restore`, { version }).then(async () => {
            await refresh();
            toast.success(`${kind[0].toUpperCase() + kind.slice(1)} restored.`);
          }).catch((e: Error) => showError(e));
        } },
      });
    } catch (e) { showError(e as Error); } finally { inFlight.current = false; setPending(false); }
  };
  return { remove, dialogs, pending };
}
