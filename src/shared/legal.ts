/**
 * Legal documents for Multies: privacy policy, terms of service, acceptable use policy and
 * data processing agreement. Final text, effective 30 October 2026 (the owner approved review of 30 October 2026 applied), issued by Fintex Australia
 * Pty Ltd and governed by the laws of New South Wales, Australia.
 */
import { PRIVACY } from "./legal-privacy";
import { TERMS } from "./legal-terms";
import { AUP } from "./legal-aup";
import { DPA } from "./legal-dpa";

export {
  LEGAL_ENTITY, LEGAL_LINE, LEGAL_LINE_TEXT,
  LEGAL_EFFECTIVE, LEGAL_UPDATED,
  PROVIDER_CATEGORIES, SUBPROCESSORS,
  type Block, type LegalSection, type LegalDoc, type LegalSlug,
} from "./legal-meta";
export { PRIVACY, TERMS, AUP, DPA };
export const LEGAL_DOCS = { privacy: PRIVACY, terms: TERMS, "acceptable-use": AUP, dpa: DPA } as const;
