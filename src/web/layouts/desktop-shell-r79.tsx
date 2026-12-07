/**
 * R79 desktop resizable shell panels: loaded lazily only on desktop viewports so phones do not
 * download react-resizable-panels on cold /app/my-work boot.
 */
import type { ReactNode } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { panelStorage, setLayoutUser, useLayoutGeneration } from "@/web/lib/layout-prefs";
import { setInspectorEl, useInspectorOpen } from "@/web/lib/inspector";
import { useMediaQuery } from "@/web/lib/use-compact";
import { HostSlot } from "./stable-host";
import { tr } from "@/web/i18n";

export function DesktopShellPanels({
  userId,
  sidebarHidden,
  sidebarNode,
  mainHost,
}: {
  userId?: string;
  sidebarHidden: boolean;
  sidebarNode: ReactNode;
  mainHost: HTMLElement;
}) {
  if (userId) setLayoutUser(userId, { silent: true });
  const layoutGen = useLayoutGeneration();
  const inspectorOpen = useInspectorOpen();
  const narrowDesktop = useMediaQuery("(max-width: 1120px)");
  const shellLayout = useDefaultLayout({
    id: "shell",
    storage: panelStorage,
    panelIds: [...(sidebarHidden ? [] : ["shell-sidebar"]), "shell-main", ...(inspectorOpen ? ["shell-inspector"] : [])],
  });

  return (
    <Group key={layoutGen} id="shell" orientation="horizontal" className="min-w-0 flex-1" defaultLayout={shellLayout.defaultLayout} onLayoutChanged={shellLayout.onLayoutChanged}>
      {!sidebarHidden && (
        <>
          <Panel id="shell-sidebar" defaultSize={narrowDesktop ? "216px" : "248px"} minSize={narrowDesktop ? "180px" : "200px"} maxSize="420px" className="glass-sidebar">
            <aside aria-label={tr("common.sidebar")} className="h-full">{sidebarNode}</aside>
          </Panel>
          {/* R82F: named by title (still read out), so axe does not count the handle as page content outside a landmark. */}
          <Separator className="shell-separator" title={tr("shell.resize_sidebar")} />
        </>
      )}
      <Panel id="shell-main" minSize={narrowDesktop ? "360px" : "480px"}><HostSlot host={mainHost} className="flex h-full min-w-0 flex-col" /></Panel>
      {inspectorOpen && (
        <>
          <Separator className="shell-separator" title={tr("shell.resize_details_panel")} />
          <Panel id="shell-inspector" defaultSize={narrowDesktop ? "320px" : "420px"} minSize={narrowDesktop ? "300px" : "340px"} maxSize="760px">
            <div ref={setInspectorEl} className="h-full min-w-0 overflow-hidden" />
          </Panel>
        </>
      )}
    </Group>
  );
}
