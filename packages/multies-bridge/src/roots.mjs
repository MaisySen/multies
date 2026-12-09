import fs from "node:fs";
import path from "node:path";

/**
 * Normalizes caller-supplied root directories into canonical real paths.
 * Non-existent or non-directory roots are dropped.
 */
export function normalizeRoots(rawRoots) {
  const out = [];
  for (const r of rawRoots ?? []) {
    if (typeof r !== "string" || !r.trim() || r.includes("\0")) continue;
    try {
      const real = fs.realpathSync(path.resolve(r.trim()));
      const st = fs.statSync(real);
      if (st.isDirectory() && !out.includes(real)) out.push(real);
    } catch {
      /* ignore inaccessible root */
    }
  }
  return out;
}

function isWithinRoot(realTarget, realRoot) {
  const rel = path.relative(realRoot, realTarget);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolves a relative path against the first allowlisted root containing it,
 * rejecting traversal (`..`), NUL bytes, and symlinks pointing outside any root.
 */
export function resolveSafePath(roots, targetPath = ".") {
  if (typeof targetPath !== "string" || targetPath.includes("\0")) {
    throw new Error("Invalid path");
  }
  const cleanRoots = normalizeRoots(roots);
  if (!cleanRoots.length) throw new Error("No allowlisted root directories");

  const trimmed = targetPath.trim() || ".";
  if (path.isAbsolute(trimmed)) {
    const realAbs = fs.realpathSync(trimmed);
    const matchingRoot = cleanRoots.find((r) => isWithinRoot(realAbs, r));
    if (!matchingRoot) throw new Error("Path outside allowlisted roots");
    return { root: matchingRoot, realPath: realAbs };
  }

  for (const root of cleanRoots) {
    const candidate = path.resolve(root, trimmed);
    if (!isWithinRoot(candidate, root)) continue;
    if (!fs.existsSync(candidate)) continue;
    const real = fs.realpathSync(candidate);
    if (!isWithinRoot(real, root)) {
      throw new Error("Symlink escapes allowlisted root");
    }
    return { root, realPath: real };
  }

  throw new Error("Path not found or outside allowlisted roots");
}

/** Lists directory entries (list-only metadata, never reads file contents or executes commands). */
export function listSafeDirectory(roots, relPath = ".") {
  const { root, realPath } = resolveSafePath(roots, relPath);
  const stat = fs.statSync(realPath);
  if (!stat.isDirectory()) throw new Error("Target is not a directory");

  const entries = fs.readdirSync(realPath, { withFileTypes: true });
  const items = [];
  for (const entry of entries) {
    const full = path.join(realPath, entry.name);
    let realEntry;
    try {
      realEntry = fs.realpathSync(full);
    } catch {
      continue;
    }
    if (!isWithinRoot(realEntry, root)) continue;
    let info;
    try {
      info = fs.statSync(realEntry);
    } catch {
      continue;
    }
    items.push({
      name: entry.name,
      kind: info.isDirectory() ? "dir" : "file",
      size: info.isDirectory() ? 0 : info.size,
      mtimeMs: Math.round(info.mtimeMs),
    });
  }
  items.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
  return { root, path: realPath, entries: items };
}
