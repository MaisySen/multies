/** Shared types and validation bounds for the in-app founder feedback & wish box. */
export const FEEDBACK_KINDS = ["feedback", "wish", "bug"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_PLATFORMS = ["web", "ios", "android"] as const;
export type FeedbackPlatform = (typeof FEEDBACK_PLATFORMS)[number];

export const FEEDBACK_STATUSES = ["new", "reviewed", "planned", "done", "archived"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string> = {
  feedback: "General feedback",
  wish: "Feature wish",
  bug: "Bug report",
};

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  new: "New",
  reviewed: "Reviewed",
  planned: "Planned",
  done: "Done",
  archived: "Archived",
};
