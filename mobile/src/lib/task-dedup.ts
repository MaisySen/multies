/**
 * Zero-AI local duplicate task detector for mobile quick-add (matches shared web algorithm).
 */
export interface MobileDedupCandidate {
  id: string;
  ref?: string | null;
  title: string;
  status?: string | null;
}

export interface MobileDuplicateMatch extends MobileDedupCandidate {
  score: number;
}

export function normalizeMobileTaskTitle(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function trigrams(text: string): Set<string> {
  const padded = `  ${text}  `;
  const out = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) out.add(padded.slice(i, i + 3));
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

export function findMobileDuplicateTasks(
  draftTitle: string,
  existing: readonly MobileDedupCandidate[],
  threshold = 0.52,
): MobileDuplicateMatch[] {
  const n1 = normalizeMobileTaskTitle(draftTitle);
  if (n1.length < 4) return [];
  const w1 = new Set(n1.split(" ").filter((w) => w.length >= 2));
  const t1 = trigrams(n1);
  const out: MobileDuplicateMatch[] = [];
  for (const item of existing) {
    if (item.status === "done") continue;
    const n2 = normalizeMobileTaskTitle(item.title);
    if (n2.length < 4) continue;
    let score = 1;
    if (n1 !== n2) {
      const w2 = new Set(n2.split(" ").filter((w) => w.length >= 2));
      const bonus = (n1.length >= 8 && n2.includes(n1)) || (n2.length >= 8 && n1.includes(n2)) ? 0.15 : 0;
      score = Math.min(1, 0.55 * jaccard(w1, w2) + 0.45 * jaccard(t1, trigrams(n2)) + bonus);
    }
    if (score >= threshold) out.push({ ...item, score: Number(score.toFixed(3)) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 3);
}
