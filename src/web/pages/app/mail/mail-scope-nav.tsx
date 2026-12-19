import { Link } from "react-router";
import { cn } from "@/web/lib/cn";

const views = [
  { key: "personal", title: "Personal", path: "/app/mail" },
  { key: "shared", title: "Shared", path: "/app/inbox" },
] as const;

/** These links navigate between pages, so expose their semantics and the current page to assistive technology. */
export function MailScopeNav({ current, className }: { current: "personal" | "shared"; className?: string }) {
  return (
    <nav aria-label="Mail view" className={cn("grid grid-cols-2 rounded-lg bg-fill p-0.5", className)}>
      {views.map(({ key, title, path }) => (
        <Link key={key} to={path} aria-current={key === current ? "page" : undefined}
          className={cn("inline-flex items-center justify-center rounded-md px-3 py-1 text-center text-[12.5px] font-medium max-sm:min-h-11",
            key === current ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg")}>{title}</Link>
      ))}
    </nav>
  );
}
