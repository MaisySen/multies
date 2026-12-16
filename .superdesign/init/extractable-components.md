# Extractable Components  -  Multies

#### Layout Components

## StudioTopBar
- Source: `src/web/pages/app/work/forms/builder-v2/index.tsx`
- Category: layout
- Description: Single 52px full-viewport studio header with Multies logo mark, Back to Forms, inline form title, subtle status dot, 4-tab switcher (Build / Logic / Connect / Results), AI Copilot, Preview, Share, Publish, and overflow menu.
- Extractable props: `activeTab` (string, default: "build"), `formTitle` (string, default: "DeskPilot support and enquiries"), `statusText` (string, default: "Published")
- Hardcoded: Multies brand logo `<img>`, icons, tab labels, button styling, CSS layout.

## FloatingCanvasDock
- Source: `src/web/pages/app/work/forms/builder-v2/index.tsx`
- Category: layout
- Description: Restrained frosted-glass floating bottom-center dock switching between Document (Tally editorial sheet) and Slide (Typeform live stage) with device switcher.
- Extractable props: `canvasMode` (string, default: "document"), `device` (string, default: "desktop")
- Hardcoded: Pill geometry, backdrop blur, icons, labels.

## ContextSidebar
- Source: `src/web/layouts/shell.tsx`
- Category: layout
- Description: Workspace section sidebar for Leads / Contacts / Docs with single-active `end` route highlighting.
- Extractable props: `activeRoute` (string, default: "/app/leads")
- Hardcoded: Multies brand logo `<img>`, workspace switcher, nav items, CSS classes.
