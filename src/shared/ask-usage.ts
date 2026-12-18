/** Workspace Ask has a question quota and separately bounded built-in model work. */
export const ASK_LIMIT_COPY = {
  questions: "Workspace AI has reached its daily built-in question limit. Try again tomorrow.",
  workspace_compute: "This workspace doesn’t have enough built-in AI capacity left for this request. Try a shorter question or try again tomorrow.",
  service_compute: "Multies doesn’t have enough shared built-in AI capacity left for this request. Try again later or use Local lookup.",
} as const;

export type AskLimit = keyof typeof ASK_LIMIT_COPY;
export interface AskUsage {
  used: number;
  cap: number;
  left: number;
  reached: boolean;
  blocker?: AskLimit;
}

export function askUsageLine(usage: AskUsage): string {
  const questions = `${usage.left} of ${usage.cap} built-in Workspace AI questions left today`;
  if (usage.blocker === "questions") return ASK_LIMIT_COPY.questions;
  if (usage.blocker) return `${questions}. ${ASK_LIMIT_COPY[usage.blocker]}`;
  return questions;
}
