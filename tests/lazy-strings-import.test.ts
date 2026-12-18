/**
 * Some English strings load with the screens that use them, not with the app's first load (perf-r40): each such
 * namespace lives in its own module under src/web/i18n/w3/, which adds itself to the English bundle when imported.
 * A file that shows a key from one of those namespaces must import that module (directly, or through a module named
 * here that imports it), or the screen shows words made from the key instead of the English.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Namespace -> the module that holds its English, and modules that import it for their users. */
const LAZY: Record<string, { module: string; via: string[] }> = {
  twostep: { module: "@/web/i18n/w3/en-twostep", via: ["@/web/lib/two-step"] },
  branding: { module: "@/web/i18n/w3/en-branding", via: [] },
  meetingrec: { module: "@/web/i18n/w3/en-meetingrec", via: [] },
  onboarding: { module: "@/web/i18n/w3/en-onboarding", via: [] },
  priv1a: { module: "@/web/i18n/w3/en-priv1a", via: [] },
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return p.replace(/\\/g, "/").endsWith("src/web/i18n") ? [] : files(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

const imports = (src: string, spec: string) => new RegExp(`(?:import|from)\\s*["']${spec.replace(/[/.]/g, "\\$&")}["']`).test(src);

/** Files under src/web that use a lazily loaded namespace without importing its module. */
export function missingLazyImports(root = "src/web"): string[] {
  const out: string[] = [];
  for (const f of files(root)) {
    const src = readFileSync(f, "utf8");
    for (const [ns, { module, via }] of Object.entries(LAZY)) {
      if (!new RegExp(`\\b(?:tr|t|tl)\\(\\s*["'\`]${ns}\\.`).test(src)) continue;
      if (imports(src, module) || via.some((v) => imports(src, v))) continue;
      out.push(`${f.replace(/\\/g, "/")} uses ${ns}.* without importing ${module}`);
    }
  }
  return out;
}

describe("lazily loaded English strings", () => {
  it("every file that uses a lazy namespace imports its module", () => {
    expect(missingLazyImports()).toEqual([]);
  });

  it("the modules a file may import instead really import the namespace's module", () => {
    expect(imports(readFileSync("src/web/lib/two-step.ts", "utf8"), LAZY.twostep.module)).toBe(true);
  });

  it("finds a use without the import (the check itself works)", () => {
    expect(imports('import "@/web/i18n/w3/en-branding"; // x', LAZY.branding.module)).toBe(true);
    expect(imports('import { a } from "@/web/lib/two-step";', "@/web/lib/two-step")).toBe(true);
    expect(imports('import { a } from "@/web/lib/two-step-return";', "@/web/lib/two-step")).toBe(false);
  });
});
