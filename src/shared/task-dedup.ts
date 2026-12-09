/**
 * Zero-AI local duplicate task detector using normalized word Jaccard + character trigram similarity.
 * Pure TypeScript so web and mobile quick-add flows warn instantaneously without network calls.
 */

export interface DedupCandidate {
  id: string;
  ref?: string | null;
  title: string;
  status?: string | null;
}

export interface DuplicateMatch {
  id: string;
  ref?: string | null;
  title: string;
  status?: string | null;
  score: number;
}

export function normalizeTaskTitle(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function trigrams(text: string): Set<string> {
  const padded = `  ${text}  `;
  const out = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) {
    out.add(padded.slice(i, i + 3));
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

export function scoreTaskTitleSimilarity(draft: string, existing: string): number {
  const n1 = normalizeTaskTitle(draft);
  const n2 = normalizeTaskTitle(existing);
  if (n1.length < 4 || n2.length < 4) return 0;
  if (n1 === n2) return 1;
  const w1 = new Set(n1.split(" ").filter((w) => w.length >= 2));
  const w2 = new Set(n2.split(" ").filter((w) => w.length >= 2));
  const wordScore = jaccard(w1, w2);
  const triScore = jaccard(trigrams(n1), trigrams(n2));
  const containsBonus = (n1.length >= 8 && n2.includes(n1)) || (n2.length >= 8 && n1.includes(n2)) ? 0.15 : 0;
  return Math.min(1, 0.55 * wordScore + 0.45 * triScore + containsBonus);
}

export function findDuplicateTasks(
  draftTitle: string,
  existingTasks: readonly DedupCandidate[],
  opts: { threshold?: number; limit?: number; excludeDone?: boolean } = {},
): DuplicateMatch[] {
  const threshold = opts.threshold ?? 0.52;
  const limit = opts.limit ?? 3;
  const clean = normalizeTaskTitle(draftTitle);
  if (clean.length < 4) return [];

  const matches: DuplicateMatch[] = [];
  for (const t of existingTasks) {
    if (opts.excludeDone !== false && t.status === "done") continue;
    const score = scoreTaskTitleSimilarity(clean, t.title);
    if (score >= threshold) {
      matches.push({ id: t.id, ref: t.ref, title: t.title, status: t.status, score: Number(score.toFixed(3)) });
    }
  }
  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, limit);
}
