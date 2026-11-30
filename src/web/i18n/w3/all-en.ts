/**
 * R104C (LANG_R104): merges all Wave 3 English source objects for tests and coverage checks.
 * Not imported in main.tsx or i18n/index.ts; each page pulls only its own module.
 */
import { enFinance } from "./en-finance";
import { enWork } from "./en-work";
import { enChannels } from "./en-channels";
import { enAdmin } from "./en-admin";

export const W3_EN = {
  ...enFinance,
  ...enWork,
  ...enChannels,
  ...enAdmin,
} as const;
