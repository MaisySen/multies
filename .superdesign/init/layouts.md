# Shared Layouts  -  Multies

## AppLayout (`src/web/layouts/app.tsx`)
Root authenticated shell: desktop `IconRail` (64px) + resizable `ContextSidebar` (220px-248px) + raised rounded content canvas with 48px `[data-desktop-topbar]` (breadcrumbs, search, Feedback, AI, Layout, + Create) and `<main id="main"><Outlet /></main>`.
For `/app/forms/:id/edit`, the target redesign converts this route into a **dedicated full-viewport immersive studio (`100vw x 100vh`)**, hiding `IconRail`, `ContextSidebar`, and `[data-desktop-topbar]` so the Form Studio owns 100% of the screen.

```tsx
<div className="app-shell flex h-dvh overflow-hidden">
  {desktop ? (
    <>
      <IconRail sections={sections} active={section.id} counts={navCounts} footer={accountButton} />
      <DesktopShellPanels userId={userId} sidebarHidden={sidebarHidden} mainHost={mainHost} sidebarNode={sidebarSlot} />
    </>
  ) : mainSlot}
</div>
```

## ContextSidebar (`src/web/layouts/shell.tsx`)
Section sidebar rendering workspace logo, `WorkspaceSwitcher`, section title, and `<NavLink>` page entries.

```tsx
<div className="flex h-full min-w-0 flex-col" data-testid="context-sidebar">
  {logo && <div className="flex h-12 shrink-0 items-center px-4">{logo}</div>}
  <div className="shrink-0 px-2.5 pt-1">{header}</div>
  <div className="px-4 pb-1 pt-3 text-[15px] font-semibold tracking-[-0.01em]">{section.label}</div>
  <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
    {section.pages.map((p) => (
      <NavLink key={p.to} to={p.to} end={p.end} className={cn(row, on ? "bg-brand-soft font-medium text-fg" : "text-fg/85 hover:bg-hover")}>
        <Icon filled={on} className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{p.label}</span>
      </NavLink>
    ))}
  </nav>
</div>
```
