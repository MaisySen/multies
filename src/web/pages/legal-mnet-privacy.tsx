import { MNET_PRIVACY } from "@/shared/legal-mnet-privacy";
import { LegalArticle } from "@/web/components/legal-article";

/** multies.si/mnet/privacy: the Mnet apps' privacy policy. Public, no sign in; prerendered like the other legal pages. */
export function MnetPrivacyPage() {
  return <LegalArticle doc={MNET_PRIVACY} />;
}
