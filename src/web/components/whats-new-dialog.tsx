import { Link } from "react-router";
import { formatWhatsNewDate, WHATS_NEW } from "@/shared/whats-new";
import { Dialog } from "@/web/components/ui/dialog";
import { tr } from "@/web/i18n";

export function WhatsNewDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={tr("whatsnew.heading")}
      description="Recent Multies updates"
      returnFocus={() => document.querySelector<HTMLElement>('[data-testid="sidebar-account"], [data-testid="topbar-account"]')}
      footer={<Link to="/whats-new" onClick={onClose} className="text-sm font-medium text-brand-hover underline underline-offset-2">Full public changelog</Link>}>
      <ol className="max-h-[55vh] divide-y divide-line overflow-y-auto" aria-label="Recent updates">
        {WHATS_NEW.map((entry) => <li key={entry.id} className="py-3">
          <time dateTime={entry.date} className="text-xs text-muted">{formatWhatsNewDate(entry.date)}</time>
          <h3 className="mt-1 text-sm font-semibold">{tr(`whatsnew.${entry.id}.title`, undefined, entry.title)}</h3>
          <p className="mt-1 text-sm text-muted">{tr(`whatsnew.${entry.id}.body`, undefined, entry.body)}</p>
        </li>)}
      </ol>
    </Dialog>
  );
}
