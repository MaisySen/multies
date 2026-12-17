/**
 * R104C (LANG_R104): merges all Wave 3 English source objects for tests and coverage checks.
 * Not imported in main.tsx or i18n/index.ts; each page pulls only its own module.
 */
import { enFinance } from "./en-finance";
import { enWork } from "./en-work";
import { enChannels } from "./en-channels";
import { enAdmin } from "./en-admin";
import { enTwoStep } from "./en-twostep";
import { enBranding } from "./en-branding";
import { enMeetingRec } from "./en-meetingrec";
import { enOnboarding } from "./en-onboarding";
import { enPriv1a } from "./en-priv1a";

export const W3_EN = {
  ...enFinance,
  ...enWork,
  ...enChannels,
  ...enAdmin,
  ...enTwoStep,
  ...enBranding,
  ...enMeetingRec,
  ...enOnboarding,
  ...enPriv1a,
} as const;
