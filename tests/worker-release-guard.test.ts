import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sealWorkerRelease, verifyWorkerRelease } from "../scripts/verify-worker-release.mjs";

const temps: string[] = [];
function fixture(label: string, chunk: string) {
  const temp = mkdtempSync(join(tmpdir(), "worker-release-test-")); temps.push(temp);
  const dir = join(temp, "worker"), seal = join(temp, "worker-release.json");
  mkdirSync(join(dir, "assets"), { recursive: true });
  const module = `assets/index-${chunk}.js`, style = `assets/index-${chunk}.css`;
  const lazy = `assets/console-${chunk}.js`, page = `assets/login-${chunk}.js`;
  const shell = `<script type="module" src="/${module}"></script><link rel="stylesheet" href="/${style}">`;
  const prerender = { providers: [`<link rel="modulepreload" href="/${page}?v=1">`] };
  const put = (p: string, contents: string) => writeFileSync(join(dir, p), contents);
  put("_worker.js", `const shell=${JSON.stringify(shell)};const pages=${JSON.stringify(prerender)};`);
  put("_headers", "/*\n  x-content-type-options: nosniff\n");
  put("tab-site.json", "{}");
  put(".assetsignore", "_worker.js\n_worker.js.map\ntab-site.json\n.assetsignore\n");
  put(module, `export const release = ${JSON.stringify(label)};`);
  put(style, ".console { display: grid }");
  put(lazy, "export default 'console';");
  put(page, "export default 'login';");
  const spec = { dir, seal, release: label, pages: { shell, prerender } };
  return { ...spec, temp, module, style, lazy, page, put, sealBuild: () => sealWorkerRelease(spec), verify: () => verifyWorkerRelease(spec) };
}
afterEach(() => { for (const path of temps.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe("paired Worker release artifact", () => {
  it("seals the Worker, direct and prerendered dependencies, lazy chunks and hosting files", () => {
    const f = fixture("current", "abcdefgh");
    expect(f.sealBuild()).toEqual({ release: "current", boot: 3, files: 8 });
    expect(f.verify()).toMatchObject({ release: "current", boot: 3, carried: 0, previousFiles: 0 });
    expect(() => verifyWorkerRelease({ ...f, release: "wrong" })).toThrow(/wrong release/i);
  });
  it("refuses the previous Worker, even if all new immutable files are present", () => {
    const f = fixture("current", "abcdefgh"); f.sealBuild();
    f.put("_worker.js", "const shell = '/assets/index-ZYXWVUTS.js';");
    expect(() => f.verify()).toThrow(/sealed file changed: _worker\.js/);
  });
  it("refuses unpaired boot HTML at build time, before a new artifact receives a seal", () => {
    const f = fixture("current", "abcdefgh");
    f.put("_worker.js", "const shell='/assets/index-ZYXWVUTS.js';");
    expect(() => f.sealBuild()).toThrow(/does not embed/);
  });
  it("refuses a missing prerendered dependency during the paired build", () => {
    const f = fixture("current", "abcdefgh"); unlinkSync(join(f.dir, f.page));
    expect(() => f.sealBuild()).toThrow(/embedded HTML points to missing asset: assets\/login/);
  });
  it("detects an altered lazy route chunk and a missing CSS file separately", () => {
    const f = fixture("current", "abcdefgh"); f.sealBuild();
    f.put(f.lazy, "export default 'changed';");
    expect(() => f.verify()).toThrow(/sealed file changed: assets\/console/);
    f.put(f.lazy, "export default 'console';"); unlinkSync(join(f.dir, f.style));
    expect(() => f.verify()).toThrow(/missing sealed file: assets\/index-.*\.css/);
  });
  it("refuses a static app shell, and refuses a symlink instead of an immutable file", () => {
    const f = fixture("current", "abcdefgh"); f.sealBuild();
    f.put("index.html", "<!doctype html><title>Old static app</title>");
    expect(() => f.verify()).toThrow(/must not be uploaded as static: index\.html/);
    unlinkSync(join(f.dir, "index.html")); symlinkSync(join(f.dir, f.module), join(f.dir, "assets/to-other-abcdefgh.js"));
    expect(() => f.verify()).toThrow(/unexpected symlink/);
  });
  it("permits retained old versioned assets but rejects an HTML error page or stray file", () => {
    const f = fixture("current", "abcdefgh"); f.sealBuild();
    f.put("assets/console-HGFEDCBA.js", "export default 'prior';");
    expect(f.verify()).toMatchObject({ carried: 1 });
    f.put("assets/console-HGFEDCBA.js", "\n <!doctype html><title>Not found</title>");
    expect(() => f.verify()).toThrow(/HTML response saved as script/);
    unlinkSync(join(f.dir, "assets/console-HGFEDCBA.js")); f.put("release-debug.txt", "unsealed");
    expect(() => f.verify()).toThrow(/unexpected unsealed static file/);
  });
  it("can check both generations exactly, including the old lazy chunk", () => {
    const next = fixture("current", "abcdefgh"), prev = fixture("previous", "ZYXWVUTS");
    next.sealBuild(); prev.sealBuild();
    expect(() => verifyWorkerRelease({ ...next, previous: prev.seal })).toThrow(/missing sealed file/);
    next.put(prev.module, 'export const release = "previous";');
    next.put(prev.style, ".console { display: grid }");
    next.put(prev.lazy, "export default 'console';");
    next.put(prev.page, "export default 'login';");
    expect(verifyWorkerRelease({ ...next, previous: prev.seal })).toMatchObject({ carried: 4, previousFiles: 4 });
    next.put(prev.lazy, "export default 'not the prior build';");
    expect(() => verifyWorkerRelease({ ...next, previous: prev.seal })).toThrow(/sealed file changed: assets\/console/);
  });
});
