import { Dialog } from "@/web/components/ui/dialog";
import { Switch } from "@/web/components/ui/misc";
import type { MaisyPrefs } from "./preferences";

export function MaisySettings({ prefs, update, onClose }: {
  prefs: MaisyPrefs;
  update: (patch: Partial<MaisyPrefs>) => void;
  onClose: () => void;
}) {
  const items = [
    ["enabled", "Show Maisy", "Tap Maisy to open Workspace AI. Drag her paws to move her. Press Home while focused to reset."],
    ["quiet", "Quiet mode", "Pause reactions and sounds. Calls and scheduled quiet hours do this automatically."],
    ["sound", "Sound effects", "Play a short sound for a pat or workspace update."],
  ] as const;
  return (
    <Dialog open onClose={onClose} title="Maisy companion" description="These choices apply to this workspace in this browser."
      returnFocus={() => document.querySelector<HTMLElement>('[data-testid="sidebar-account"], [data-testid="topbar-account"]')}>
      <div className="divide-y divide-line">
        {items.map(([key, title, description]) => (
          <div key={key} className="flex items-center justify-between gap-4 py-4">
            <div>
              <div className="text-sm font-medium text-fg">{title}</div>
              <p className="mt-1 text-[13px] text-muted">{description}</p>
            </div>
            <Switch label={title} testId={`maisy-${key}`} checked={prefs[key]} disabled={key !== "enabled" && !prefs.enabled}
              onChange={(value) => update({ [key]: value })} />
          </div>
        ))}
      </div>
    </Dialog>
  );
}
