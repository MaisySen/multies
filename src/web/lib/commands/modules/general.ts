import { IconClose, IconKeyboard, IconMegaphone, IconMessageCircle, IconSearch, IconSparkle } from "@/web/components/ui/icon";
import { openAiSidecar, openFeedbackDialog } from "@/web/lib/shortcut-events";
import type { Command } from "../types";

/** Keys that work on every page. */
export const generalCommands: Command[] = [
  { id: "palette", title: "Open the command menu", group: "General", scope: "global", keys: ["Mod", "K"], keywords: ["search", "jump", "palette"], icon: IconSearch, palette: false, handler: "local" },
  { id: "ai-sidecar", title: "Open AI sidecar", group: "General", scope: "global", keys: ["Mod", "."], keywords: ["ai", "assistant", "ask", "sidecar", "brief", "copilot"], icon: IconSparkle, palette: true, flag: "askR110", handler: "run", run: () => openAiSidecar() },
  { id: "send-feedback", title: "Send feedback / Wish", group: "General", scope: "global", keywords: ["feedback", "wish", "bug", "feature", "founder", "report", "idea"], icon: IconMessageCircle, palette: true, handler: "run", run: () => openFeedbackDialog() },
  { id: "sheet", title: "Show keyboard shortcuts", group: "General", scope: "global", keys: ["?"], keywords: ["help", "keys", "hotkeys"], icon: IconKeyboard, palette: false, handler: "run", run: (c) => c.openSheet() },
  { id: "escape", title: "Close a menu, dialog or message", group: "General", scope: "global", keys: ["Esc"], icon: IconClose, palette: false, handler: "local" },
  // P1 layout: P opens the Social composer from anywhere (it is not a key on any page).
  { id: "social-new", title: "New social post", group: "General", scope: "global", keys: ["P"], keywords: ["post", "social", "publish"], icon: IconMegaphone, palette: false, handler: "run", run: (c) => c.navigate("/app/social/new") },
];
