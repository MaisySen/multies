import { formLocalTime } from "@/shared/form-availability";
import type { FormSettingsV2 } from "@/shared/form-engine-v2";
import { Field, Input } from "@/web/components/ui/input";

export function ResponseLimits({ settings, onChange }: {
  settings: FormSettingsV2;
  onChange: (next: FormSettingsV2) => void;
}) {
  return (
    <>
      <Field label="Close form on date (optional)">
        {props => (
          <div>
            <Input {...props} type="datetime-local" className="min-h-11 min-w-0 max-w-full text-base sm:text-sm"
              value={formLocalTime(settings.closeAt)}
              onChange={e => {
                const value = e.target.value;
                if (e.target.validity.badInput) return;
                const date = new Date(value);
                if (!value || Number.isFinite(date.getTime())) {
                  onChange({ ...settings, closeAt: value ? date.toISOString() : null });
                }
              }} />
            <p className="mt-1 text-xs text-muted">Local time in {Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
          </div>
        )}
      </Field>
      <Field label="Maximum submissions (optional)">
        {props => (
          <Input {...props} type="number" min={1} inputMode="numeric" placeholder="Unlimited"
            value={settings.maxSubmissions ?? ""} className="min-h-11 text-base sm:text-sm"
            onChange={e => onChange({ ...settings, maxSubmissions: e.target.value === "" ? null :
              Math.max(1, Math.trunc(Number(e.target.value))) })} />
        )}
      </Field>
      <Field label="Closed message" className="sm:col-span-2">
        {props => (
          <Input {...props} placeholder="This form is no longer accepting responses."
            className="min-h-11 text-base sm:text-sm" value={settings.closedMessage ?? ""}
            onChange={e => onChange({ ...settings, closedMessage: e.target.value || undefined })} />
        )}
      </Field>
    </>
  );
}
