import type { FormSettingsV2 } from "./form-engine-v2";

type Limits = Pick<FormSettingsV2, "closeAt" | "maxSubmissions">;

/** All dates are absolute instants. A response that fills the last place is allowed. */
export function formClosure(settings: Limits, count: number, now: number): "deadline" | "limit" | null {
  if (settings.closeAt && Date.parse(settings.closeAt) <= now) return "deadline";
  const max = settings.maxSubmissions;
  return typeof max === "number" && max > 0 && count >= max ? "limit" : null;
}

/** datetime-local needs wall time at the chosen date, including its DST offset. */
export function formLocalTime(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
