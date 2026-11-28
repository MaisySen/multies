import { AUP } from "@/shared/legal-aup";
import { LegalArticle } from "@/web/components/legal-article";

export function AcceptableUsePage() {
  return <LegalArticle doc={AUP} />;
}
