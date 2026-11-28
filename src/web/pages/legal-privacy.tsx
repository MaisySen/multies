import { PRIVACY } from "@/shared/legal-privacy";
import { LegalArticle } from "@/web/components/legal-article";

export function PrivacyPage() {
  return <LegalArticle doc={PRIVACY} />;
}
