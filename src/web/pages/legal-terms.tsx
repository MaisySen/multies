import { TERMS } from "@/shared/legal-terms";
import { LegalArticle } from "@/web/components/legal-article";

export function TermsPage() {
  return <LegalArticle doc={TERMS} />;
}
