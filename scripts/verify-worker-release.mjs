import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const VERSION = 1;
const ENTRY = '_worker.js';
const MUST_HAVE = [ENTRY, '.assetsignore', '_headers', 'tab-site.json'];
const EMBEDDED = new Set(['index.html', 'landing.html', 'auth.html', 'public-pages.json', 'auth-login.json']);
const FINGERPRINTED = /^assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8}\.(?:m?js|css|woff2?|ttf|otf|svg|png|jpe?g|webp|avif|gif|ico|wasm|json)$/;
const PATH = /^[A-Za-z0-9_@.\-/]+$/;
const RELEASE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const digest = data => createHash('sha256').update(data).digest('hex');
const fail = why => { throw new Error(`worker release: ${why}`); };

function assertSafePath(name) {
  if (!PATH.test(name) || name.split('/').some(part => !part || part === '.' || part === '..')) fail(`invalid artifact path: ${JSON.stringify(name)}`);
}
function assertOutside(dir, seal) {
  if (realpathSync(dirname(seal)) + sep === dir + sep || realpathSync(dirname(seal)).startsWith(dir + sep)) fail('put the seal outside the public Worker directory');
}
function filesIn(dir) {
  const out = new Map();
  function visit(relative = '') {
    const entries = readdirSync(join(dir, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      assertSafePath(name);
      if (entry.isSymbolicLink()) fail(`unexpected symlink: ${name}`);
      if (entry.isDirectory()) { visit(name); continue; }
      if (!entry.isFile()) fail(`not a regular file: ${name}`);
      if (name.endsWith('.map')) {
        if (name !== '_worker.js.map') fail(`browser/source map in upload: ${name}`);
        continue;
      }
      const f = join(dir, name);
      const body = readFileSync(f);
      out.set(name, { bytes: body.length, sha256: digest(body) });
    }
  }
  visit();
  for (const name of MUST_HAVE) if (!out.get(name)?.bytes) fail(`missing required artifact: ${name}`);
  for (const name of EMBEDDED) if (out.has(name)) fail(`Worker-embedded document must not be uploaded as static: ${name}`);
  const ignore = readFileSync(join(dir, '.assetsignore'), 'utf8').split(/\r?\n/).map(x => x.trim());
  for (const name of [ENTRY, '_worker.js.map', 'tab-site.json', '.assetsignore']) if (!ignore.includes(name)) fail(`.assetsignore must explicitly exclude ${name}`);
  return out;
}
function assetRefs(input, into = new Set()) {
  if (typeof input === 'string') {
    for (const [, name] of input.matchAll(/(?:^|["'\x60\s=(,\\])\/?(assets\/[A-Za-z0-9_.-]+\.[A-Za-z0-9]+)(?=["'\x60\s,?)<>#;\\]|$)/g)) into.add(name);
  } else if (input && typeof input === 'object') {
    for (const part of Object.values(input)) assetRefs(part, into);
  }
  return into;
}
function validAssetBody(dir, name, row) {
  if (!row.bytes) fail(`empty immutable file: ${name}`);
  if (/\.(?:m?js|css)$/.test(name)) {
    const start = readFileSync(join(dir, name)).subarray(0, 512).toString('utf8').trimStart();
    if (/^\s*</.test(start)) fail(`HTML response saved as script or style: ${name}`);
  }
}
function checkBoot(dir, entries, roots, worker) {
  if (!Array.isArray(roots) || !roots.some(n => /^assets\/index-.+\.js$/.test(n)) || !roots.some(n => /\.css$/.test(n))) fail('no browser entry module or stylesheet in Worker boot manifest');
  for (const name of roots) {
    if (typeof name !== 'string') fail('invalid boot entry');
    assertSafePath(name);
    if (!name.startsWith('assets/') || !entries.has(name)) fail(`embedded HTML points to missing asset: ${name}`);
    if (!worker.includes(name)) fail(`sealed server does not embed the expected boot reference: ${name}`);
    validAssetBody(dir, name, entries.get(name));
  }
}
function validateSeal(seal, expectedRelease) {
  const raw = JSON.parse(readFileSync(seal, 'utf8'));
  if (raw.version !== VERSION || !RELEASE.test(raw.release ?? '') || !raw.files || Array.isArray(raw.files) || typeof raw.files !== 'object') fail('invalid or unsupported build seal');
  if (expectedRelease !== undefined && raw.release !== expectedRelease) fail(`wrong release in build seal (expected ${expectedRelease})`);
  for (const [name, row] of Object.entries(raw.files)) {
    assertSafePath(name);
    if (!row || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !/^[a-f0-9]{64}$/.test(row.sha256)) fail(`invalid seal entry: ${name}`);
  }
  for (const name of MUST_HAVE) if (!Object.hasOwn(raw.files, name)) fail(`build seal omits ${name}`);
  return raw;
}
function verifyHashes(entries, expected) {
  for (const [name, want] of Object.entries(expected)) {
    const got = entries.get(name);
    if (!got) fail(`missing sealed file: ${name}`);
    if (got.sha256 !== want.sha256 || got.bytes !== want.bytes) fail(`sealed file changed: ${name}`);
  }
}

// Build-only API: snapshots the bytes right after the same compile embedded the pages.
// The CLI ONLY verifies; it never creates a new seal over an untrusted artifact.
export function sealWorkerRelease({ dir, seal, pages, release }) {
  dir = realpathSync(dir); seal = resolve(seal); assertOutside(dir, seal);
  if (!RELEASE.test(release)) fail('invalid release label');
  if (typeof pages?.shell !== 'string' || !/<script\b[^>]+\btype=["']module["']/i.test(pages.shell)) fail('app shell has no module script');
  const roots = [...assetRefs(pages)].sort();
  const entries = filesIn(dir);
  checkBoot(dir, entries, roots, readFileSync(join(dir, ENTRY)));
  for (const [name, row] of entries) if (FINGERPRINTED.test(name)) validAssetBody(dir, name, row);
  const doc = { version: VERSION, release, boot: roots, files: Object.fromEntries(entries) };
  const tmp = join(dirname(seal), `.${basename(seal)}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx' });
  renameSync(tmp, seal);
  return { release, boot: roots.length, files: entries.size };
}

// Historical files may only be an immutable /assets content graph; the original graph,
// the Worker, and release headers must still match byte for byte. --previous verifies that
// both release generations are present (including shared files) instead of trusting paths.
export function verifyWorkerRelease({ dir, seal, release, previous }) {
  dir = realpathSync(dir); seal = resolve(seal); assertOutside(dir, seal);
  if (!lstatSync(seal).isFile()) fail('build seal must be a regular file');
  const spec = validateSeal(seal, release);
  const entries = filesIn(dir);
  verifyHashes(entries, spec.files);
  checkBoot(dir, entries, spec.boot, readFileSync(join(dir, ENTRY)));
  let prior = 0, carried = 0;
  if (previous) {
    const old = validateSeal(previous);
    if (old.files[ENTRY].sha256 === spec.files[ENTRY].sha256) fail('previous seal must identify a distinct Worker build');
    const immutable = Object.fromEntries(Object.entries(old.files).filter(([name]) => FINGERPRINTED.test(name)));
    if (!Object.keys(immutable).length || !old.boot?.every(name => Object.hasOwn(immutable, name))) fail('invalid previous immutable boot set');
    verifyHashes(entries, immutable);
    prior = Object.keys(immutable).length;
  }
  for (const [name, row] of entries) {
    if (Object.hasOwn(spec.files, name)) continue;
    if (!FINGERPRINTED.test(name)) fail(`unexpected unsealed static file: ${name}`);
    validAssetBody(dir, name, row);
    carried++;
  }
  return { release: spec.release, boot: spec.boot.length, files: Object.keys(spec.files).length, carried, previousFiles: prior };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const opt = { dir: 'dist/worker', seal: 'dist/worker-release.json' };
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i += 2) {
      const key = args[i].slice(2);
      if (!['--dir', '--seal', '--release', '--previous'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--')) fail('usage: verify-worker-release.mjs [--dir folder] [--seal file] [--release label] [--previous file]');
      opt[key] = args[i + 1];
    }
    console.log(JSON.stringify(verifyWorkerRelease(opt)));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
