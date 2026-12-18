import { useEffect } from "react";
import { useBlocker } from "react-router";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";

// Wait for the editor's autosave, including edits made during an outstanding request.
// Only abandon local changes when the user explicitly chooses to do so.
export function EditorExit({ pending, error, retry }: { pending: boolean; error?: string | null; retry?: () => void }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    pending && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!pending && blocker.state === "blocked") blocker.proceed();
  }, [blocker, pending]);
  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);

  if (blocker.state !== "blocked" || !pending) return null;
  return (
    <Dialog open title={error ? "Changes are still unsaved" : "Saving changes…"} onClose={blocker.reset}
      description={error || "This page will close once your changes are saved."}
      footer={<>
        <Button variant="secondary" onClick={blocker.reset}>Keep editing</Button>
        {error && <Button variant="secondary" onClick={blocker.proceed}>Leave without saving</Button>}
        {error && retry && <Button onClick={retry}>Retry save</Button>}
      </>} />
  );
}
