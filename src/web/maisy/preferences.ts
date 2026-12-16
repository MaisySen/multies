import { useSyncExternalStore } from "react";

// A local, per-person and per-workspace preference. Maisy is enabled by default; sound stays off.
export type MaisyPrefs = { enabled: boolean; sound: boolean; quiet: boolean };
const defaults: MaisyPrefs = { enabled: true, sound: false, quiet: false };
const changed = "multies:maisy-preferences";
const inMemory = new Map<string, string>();

export function readPrefs(raw: string | null): MaisyPrefs {
  try {
    const p = JSON.parse(raw ?? "null");
    if (!p || typeof p !== "object") return defaults;
    return { enabled: p.enabled !== false, sound: p.sound === true, quiet: p.quiet === true };
  } catch { return defaults; }
}

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export function useMaisyPreferences(scope: string) {
  const key = "multies:maisy:v1:" + scope;
  const read = () => {
    if (!scope) return null;
    if (inMemory.has(key)) return inMemory.get(key)!;
    try { return localStorage.getItem(key); } catch { return null; }
  };
  const raw = useSyncExternalStore(subscribe, read, () => null);
  const update = (patch: Partial<MaisyPrefs>) => {
    if (!scope) return;
    const value = JSON.stringify({ ...readPrefs(read()), ...patch });
    try { localStorage.setItem(key, value); inMemory.delete(key); }
    catch { inMemory.set(key, value); }
    window.dispatchEvent(new Event(changed));
  };
  return { prefs: readPrefs(raw), update };
}
