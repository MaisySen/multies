/**
 * R104 (LANG_R104): the English source and fallback for every translated string.
 */
import type { Bundle } from "./core";
import { enPublic } from "./en-public";
import { enApp } from "./en-app";

export { enPublic } from "./en-public";
export { enApp } from "./en-app";
export const en: Bundle = { ...enPublic, ...enApp };
