/**
 * Shared cross-entity inline search operator parser (zero regex backtracking, D1 bind-cost bounded).
 * Supports: type:, from:, by:, assignee:, in:, project:, status:, priority:, after:, before:,
 * OR between same-key operators, quoted phrases, and -term exclusions.
 */

export type UnifiedSearchKind =
  | "mail"
  | "tasks"
  | "docs"
  | "chat"
  | "contacts"
  | "deals"
  | "attachments"
  | "files"
  | "notes";

export interface ParsedSearchOperators {
  /** Positive free-text words/phrases remaining after stripping operators and exclusions. */
  text: string;
  /** Positive terms as tokenized words (capped at 6). */
  terms: string[];
  /** Excluded words/phrases prefixed with `-`. */
  excludeTerms: string[];
  /** Narrowed entity types when `type:` is supplied (empty = all types). */
  types: UnifiedSearchKind[];
  /** Sender / author tokens (e.g. `me`, email, name). */
  from: string[];
  /** Assignee tokens (e.g. `me`, name). */
  assignee: string[];
  /** Channel, project, or inbox targets from `in:` / `project:`. */
  inTarget: string[];
  /** Status filter tokens (e.g. `todo`, `doing`, `done`, `open`, `won`). */
  status: string[];
  /** Priority filter tokens (e.g. `urgent`, `high`, `medium`, `low`). */
  priority: string[];
  /** Inclusive YYYY-MM-DD lower bound from `after:`. */
  after: string | null;
  /** Inclusive YYYY-MM-DD upper bound from `before:`. */
  before: string | null;
  /** Estimated D1 SQL bind variables for this query (must stay <= MAX_SEARCH_BIND_COST). */
  cost: number;
  hasOperators: boolean;
  problems: string[];
}

export const MAX_SEARCH_BIND_COST = 80;
export const MAX_SEARCH_QUERY_CHARS = 500;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const TYPE_MAP: Record<string, UnifiedSearchKind[]> = {
  mail: ["mail", "attachments"],
  email: ["mail", "attachments"],
  emails: ["mail", "attachments"],
  task: ["tasks"],
  tasks: ["tasks"],
  doc: ["docs"],
  docs: ["docs"],
  chat: ["chat"],
  message: ["chat"],
  messages: ["chat"],
  channel: ["chat"],
  channels: ["chat"],
  contact: ["contacts"],
  contacts: ["contacts"],
  deal: ["deals"],
  deals: ["deals"],
  file: ["files"],
  files: ["files"],
  attachment: ["attachments"],
  attachments: ["attachments"],
  note: ["notes"],
  notes: ["notes"],
  meeting: ["notes"],
  meetings: ["notes"],
  call: ["notes"],
  calls: ["notes"],
};

function tokenizeRaw(input: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"') {
      inQuote = !inQuote;
      cur += ch;
      continue;
    }
    if (!inQuote && /\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function unquote(s: string): string {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).trim() : s.trim();
}

export function parseSearchOperators(rawInput: string): ParsedSearchOperators {
  const clipped = rawInput.slice(0, MAX_SEARCH_QUERY_CHARS).trim();
  const tokens = tokenizeRaw(clipped);
  const terms: string[] = [];
  const excludeTerms: string[] = [];
  const types = new Set<UnifiedSearchKind>();
  const from: string[] = [];
  const assignee: string[] = [];
  const inTarget: string[] = [];
  const status: string[] = [];
  const priority: string[] = [];
  const problems: string[] = [];
  let after: string | null = null;
  let before: string | null = null;
  let hasOperators = false;
  let lastOpKey: string | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "OR" && lastOpKey && i + 1 < tokens.length) {
      const next = tokens[i + 1];
      const colon = next.indexOf(":");
      if (colon > 0 && next.slice(0, colon).toLowerCase() === lastOpKey) {
        continue; // valid same-key OR connector
      }
      continue; // stray OR beside operator is safely ignored
    }

    if (tok.startsWith("-") && tok.length > 1) {
      const rest = unquote(tok.slice(1));
      if (rest && !rest.includes(":")) {
        excludeTerms.push(rest.toLowerCase());
        hasOperators = true;
        lastOpKey = null;
        continue;
      }
    }

    const colon = tok.indexOf(":");
    if (colon > 0 && colon < tok.length - 1) {
      const key = tok.slice(0, colon).toLowerCase();
      const val = unquote(tok.slice(colon + 1));
      if (key === "type" && val) {
        hasOperators = true;
        lastOpKey = "type";
        const mapped = TYPE_MAP[val.toLowerCase()];
        if (mapped) mapped.forEach((t) => types.add(t));
        else problems.push(`No type called ${val}`);
        continue;
      }
      if ((key === "from" || key === "by") && val) {
        hasOperators = true;
        lastOpKey = key;
        from.push(val);
        continue;
      }
      if (key === "assignee" && val) {
        hasOperators = true;
        lastOpKey = "assignee";
        assignee.push(val);
        continue;
      }
      if ((key === "in" || key === "project" || key === "inbox") && val) {
        hasOperators = true;
        lastOpKey = key;
        inTarget.push(val.replace(/^#/, ""));
        continue;
      }
      if (key === "status" && val) {
        hasOperators = true;
        lastOpKey = "status";
        status.push(val.toLowerCase());
        continue;
      }
      if (key === "priority" && val) {
        hasOperators = true;
        lastOpKey = "priority";
        priority.push(val.toLowerCase());
        continue;
      }
      if ((key === "after" || key === "before") && val) {
        hasOperators = true;
        lastOpKey = key;
        if (DAY_RE.test(val) && !Number.isNaN(Date.parse(`${val}T00:00:00Z`))) {
          if (key === "after") after = val;
          else before = val;
        } else {
          problems.push(`Use a date like 2026-10-31 after ${key}:`);
        }
        continue;
      }
    }

    lastOpKey = null;
    const clean = unquote(tok);
    if (clean) terms.push(clean);
  }

  if (after && before && after > before) {
    problems.push("The after: date is later than the before: date.");
  }

  const cappedTerms = terms.slice(0, 6);
  const cappedExcludes = excludeTerms.slice(0, 6);
  const cost =
    cappedTerms.length * 4 +
    cappedExcludes.length * 2 +
    from.length * 2 +
    assignee.length * 2 +
    inTarget.length * 2 +
    status.length +
    priority.length +
    (after ? 1 : 0) +
    (before ? 1 : 0);

  if (cost > MAX_SEARCH_BIND_COST) {
    problems.push("Too many search filters in one query.");
  }

  return {
    text: cappedTerms.join(" "),
    terms: cappedTerms,
    excludeTerms: cappedExcludes,
    types: [...types],
    from,
    assignee,
    inTarget,
    status,
    priority,
    after,
    before,
    cost,
    hasOperators,
    problems,
  };
}

/** Returns true if an item title+body should be excluded by `-term` filters. */
export function matchesExclusions(title: string, body: string, excludeTerms: string[]): boolean {
  if (!excludeTerms.length) return true;
  const hay = `${title}\n${body}`.toLowerCase();
  return !excludeTerms.some((term) => hay.includes(term));
}
