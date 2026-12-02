export const DOC_ASSIST_ACTIONS = [
  "draft",
  "improve",
  "shorten",
  "expand",
  "tone_formal",
  "tone_friendly",
  "summarize",
  "action_items",
  "custom",
] as const;

export type DocAssistAction = (typeof DOC_ASSIST_ACTIONS)[number];
