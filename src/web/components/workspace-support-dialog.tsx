import { Link } from "react-router";
import { LEGAL_ENTITY } from "@/shared/legal-entity";
import { Dialog } from "@/web/components/ui/dialog";

export function WorkspaceSupportDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title="Multies help & support"
      description="Get help with your Multies account, mail or workspace.">
      <div className="grid gap-3 text-sm [&>a]:font-medium [&>a]:text-brand-hover [&>a]:underline">
        <Link to="/support" onClick={onClose}>Browse support options</Link>
        <Link to="/contact" onClick={onClose}>Contact Multies support</Link>
        <a href={`mailto:${LEGAL_ENTITY.supportEmail}`}>Email support</a>
        <Link to="/status" onClick={onClose}>Check service status</Link>
      </div>
    </Dialog>
  );
}
