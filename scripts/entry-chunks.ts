import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const EXTS = [".ts", ".tsx", ".mts", ".cts"];

function resolveImport(fromFile: string, spec: string, srcRoot: string): string | null {
  let base: string | null = null;
  if (spec.startsWith("@/")) base = path.join(srcRoot, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  if (!base) return null;
  const candidates = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => path.join(base, `index${e}`))];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) return path.normalize(c);
  }
  return null;
}

const STATIC_IMPORT = /^(?:import|export)\s+(?!type\s+)(?:[\s\S]*?from\s+)?["']([^"']+)["']/gm;

/** Static transitive closure inside `src/` from `entries`, stopping before `exclude` (seed entries are always traversed). */
export function staticClosure(root: string, entries: string[], exclude = new Set<string>()): Set<string> {
  const srcRoot = path.join(root, "src");
  const seeds = new Set(entries.map((e) => path.normalize(path.resolve(root, e))));
  const seen = new Set<string>();
  const q = [...seeds];
  while (q.length) {
    const file = q.pop()!;
    if (seen.has(file) || (!seeds.has(file) && exclude.has(file)) || !existsSync(file)) continue;
    seen.add(file);
    const body = readFileSync(file, "utf8");
    for (const m of body.matchAll(STATIC_IMPORT)) {
      const resolved = resolveImport(file, m[1], srcRoot);
      if (resolved && resolved.startsWith(srcRoot)) q.push(resolved);
    }
  }
  return seen;
}

/** Strict disjoint layer sets for Vite chunking with guaranteed DAG direction. */
export function publicSplitSets(root: string) {
  const src = path.join(root, "src");
  const isIgnored = (f: string) =>
    /[\\/]components[\\/]ui[\\/](?:icons[\\/]|icon\.tsx|icon-base\.tsx)$/.test(f)
    || /[\\/]shared[\\/]legal(?:-(?:meta|privacy|terms|aup|dpa))?\.ts$/.test(f)
    || /[\\/]shared[\\/](?:ai-public-copy|residency-answer)\.ts$/.test(f)
    || /[\\/]shared[\\/]locale\.ts$/.test(f)
    || /[\\/]web[\\/]lib[\\/]auth-client\.ts$/.test(f)
    || !f.startsWith(src);

  const norm = (rel: string) => path.normalize(path.join(root, rel));
  // Preserve manifest entry files queried directly by scripts/prerender-landing.ts.
  const keepOwn = new Set([
    "src/web/main.tsx",
    "src/web/pages/auth.tsx",
    "src/web/pages/landing.tsx",
    "src/web/layouts/app.tsx",
    "src/web/pages/app/my-work.tsx",
    "src/web/pages/app/work/tasks.tsx",
    "src/web/pages/app/webmail.tsx",
  ].map(norm));

  const rawEntry = staticClosure(root, [
    "src/web/main.tsx",
    "src/web/lib/demo.ts",
    "src/web/components/demo-paused.tsx",
    "src/web/components/logo.tsx",
  ]);
  const entryShared = new Set([...rawEntry].filter((f) => !keepOwn.has(f) && !isIgnored(f)));

  const stopForLayout = new Set([...keepOwn, ...entryShared]);
  const rawLayout = staticClosure(root, ["src/web/layouts/marketing.tsx"], stopForLayout);
  const marketingLayout = new Set([...rawLayout].filter((f) => !stopForLayout.has(f) && !isIgnored(f)));

  const stopForMarketing = new Set([...keepOwn, ...entryShared, ...marketingLayout]);
  const rawMarketing = staticClosure(root, [
    "src/web/components/area-grid.tsx",
    "src/web/components/get-the-app.tsx",
    "src/web/components/plan-cards.tsx",
    "src/web/components/product-shot.tsx",
    "src/shared/offers.ts",
  ], stopForMarketing);
  const marketingShared = new Set([...rawMarketing].filter((f) => !stopForMarketing.has(f) && !isIgnored(f)));

  const stopForAuth = new Set([...keepOwn, ...entryShared, ...marketingLayout, ...marketingShared]);
  const rawAuth = staticClosure(root, ["src/web/pages/auth.tsx"], stopForAuth);
  const authShared = new Set([...rawAuth].filter((f) => !keepOwn.has(f) && !stopForAuth.has(f) && !isIgnored(f)));

  return { entryShared, marketingLayout, marketingShared, authShared };
}
