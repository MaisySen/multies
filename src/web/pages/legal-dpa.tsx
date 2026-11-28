import { DPA } from "@/shared/legal-dpa";
import { LegalArticle } from "@/web/components/legal-article";

export function DpaPage() {
  return <LegalArticle doc={DPA} />;
}
