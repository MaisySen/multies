/**
 * Pure, zero-eval, zero-dependency arithmetic formula evaluator for Forms Engine v2.
 * Supports +, -, *, /, unary -, unary +, ( ), numbers, round/floor/ceil/min/max/abs,
 * var.<name> (and bare score / price_cents), and numeric block refs (answers[id] or bare id/ref).
 * Never throws; returns a cleanly rounded finite number or null if invalid.
 */

export interface FormulaContext {
  variables?: Record<string, number>;
  answers?: Record<string, unknown>;
  blocks?: ReadonlyArray<{ id: string; ref?: string }>;
}

type Token =
  | { type: "number"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "lbracket" }
  | { type: "rbracket" }
  | { type: "comma" }
  | { type: "string"; value: string };

const MAX_EXPR_LENGTH = 1000;
const MAX_DEPTH = 64;

function cleanNumber(n: number): number | null {
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n * 1e10) / 1e10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function toNumeric(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed === "") return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  if (v === null || v === undefined) return 0;
  return null;
}

/** Unwrap {{var.x}} or {{field|0}} tokens into bare expression identifiers/numbers. */
function preprocessExpression(raw: string): string {
  return raw.replace(/\{\{\s*([^}|]+?)(?:\|([^}]*))?\s*\}\}/g, (_m, key: string) => {
    return key.trim().replace(/^var:/i, "var.");
  });
}

function tokenize(input: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }

    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === "[") {
      tokens.push({ type: "lbracket" });
      i++;
      continue;
    }
    if (ch === "]") {
      tokens.push({ type: "rbracket" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let str = "";
      while (i < len && input[i] !== quote) {
        if (input[i] === "\\" && i + 1 < len) {
          i++;
        }
        str += input[i];
        i++;
      }
      if (i >= len || input[i] !== quote) return null;
      i++;
      tokens.push({ type: "string", value: str });
      continue;
    }

    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < len && input[i + 1] >= "0" && input[i + 1] <= "9")) {
      const start = i;
      let dots = 0;
      while (i < len && ((input[i] >= "0" && input[i] <= "9") || input[i] === ".")) {
        if (input[i] === ".") {
          dots++;
          if (dots > 1) return null;
        }
        i++;
      }
      const num = Number(input.slice(start, i));
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: "number", value: num });
      continue;
    }

    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      const start = i;
      while (
        i < len &&
        ((input[i] >= "a" && input[i] <= "z") ||
          (input[i] >= "A" && input[i] <= "Z") ||
          (input[i] >= "0" && input[i] <= "9") ||
          input[i] === "_" ||
          input[i] === "." ||
          input[i] === ":" ||
          input[i] === "-")
      ) {
        // Stop before '-' when it is a subtraction operator rather than part of an identifier.
        if (input[i] === "-") break;
        i++;
      }
      tokens.push({ type: "ident", value: input.slice(start, i) });
      continue;
    }

    // Unexpected character
    return null;
  }

  return tokens;
}

class FormulaParser {
  private pos = 0;
  private depth = 0;
  private readonly refToId: Map<string, string>;
  private readonly knownBlockIds: Set<string>;

  constructor(
    private readonly tokens: Token[],
    private readonly ctx: FormulaContext,
  ) {
    this.refToId = new Map<string, string>();
    this.knownBlockIds = new Set<string>();
    for (const b of ctx.blocks ?? []) {
      this.knownBlockIds.add(b.id);
      this.refToId.set(b.id, b.id);
      if (b.ref) this.refToId.set(b.ref, b.id);
    }
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  parse(): number | null {
    if (this.tokens.length === 0) return null;
    const val = this.parseAddSub();
    if (val === null || this.pos !== this.tokens.length) return null;
    return cleanNumber(val);
  }

  private parseAddSub(): number | null {
    let left = this.parseMulDiv();
    if (left === null) return null;

    while (true) {
      const tok = this.peek();
      if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
        this.next();
        const right = this.parseMulDiv();
        if (right === null) return null;
        left = tok.value === "+" ? left + right : left - right;
        if (!Number.isFinite(left)) return null;
      } else {
        break;
      }
    }
    return left;
  }

  private parseMulDiv(): number | null {
    let left = this.parseUnary();
    if (left === null) return null;

    while (true) {
      const tok = this.peek();
      if (tok?.type === "op" && (tok.value === "*" || tok.value === "/")) {
        this.next();
        const right = this.parseUnary();
        if (right === null) return null;
        if (tok.value === "/") {
          if (right === 0) return null;
          left = left / right;
        } else {
          left = left * right;
        }
        if (!Number.isFinite(left)) return null;
      } else {
        break;
      }
    }
    return left;
  }

  private parseUnary(): number | null {
    this.depth++;
    if (this.depth > MAX_DEPTH) return null;
    try {
      const tok = this.peek();
      if (tok?.type === "op" && (tok.value === "-" || tok.value === "+")) {
        this.next();
        const inner = this.parseUnary();
        if (inner === null) return null;
        return tok.value === "-" ? -inner : inner;
      }
      return this.parsePrimary();
    } finally {
      this.depth--;
    }
  }

  private parsePrimary(): number | null {
    const tok = this.next();
    if (!tok) return null;

    if (tok.type === "number") {
      return tok.value;
    }

    if (tok.type === "lparen") {
      const inner = this.parseAddSub();
      if (inner === null) return null;
      const close = this.next();
      if (close?.type !== "rparen") return null;
      return inner;
    }

    if (tok.type === "ident") {
      const nextTok = this.peek();

      // Function call: round(...), floor(...), ceil(...), min(...), max(...), abs(...)
      if (nextTok?.type === "lparen") {
        this.next(); // consume '('
        const args: number[] = [];
        if (this.peek()?.type !== "rparen") {
          while (true) {
            const arg = this.parseAddSub();
            if (arg === null) return null;
            args.push(arg);
            if (this.peek()?.type === "comma") {
              this.next();
              continue;
            }
            break;
          }
        }
        if (this.next()?.type !== "rparen") return null;
        return this.evalFunction(tok.value.toLowerCase(), args);
      }

      // Indexed answer lookup: answers[id] / answers['id'] / answers["ref"]
      if (tok.value.toLowerCase() === "answers" && nextTok?.type === "lbracket") {
        this.next(); // consume '['
        const keyTok = this.next();
        if (!keyTok || (keyTok.type !== "ident" && keyTok.type !== "string")) return null;
        let key = keyTok.value;
        // Support hyphenated block IDs inside brackets like answers[my-field]
        while (keyTok.type === "ident" && this.peek()?.type !== "rbracket") {
          const part = this.next();
          if (!part) return null;
          if (part.type === "op" && part.value === "-") key += "-";
          else if (part.type === "ident") key += part.value;
          else if (part.type === "number") key += String(part.value);
          else return null;
        }
        if (this.next()?.type !== "rbracket") return null;
        return this.resolveAnswer(key, true);
      }

      return this.resolveIdentifier(tok.value);
    }

    return null;
  }

  private evalFunction(name: string, args: number[]): number | null {
    switch (name) {
      case "round": {
        if (args.length === 1) return Math.round(args[0]);
        if (args.length === 2) {
          const digits = Math.max(0, Math.min(10, Math.trunc(args[1])));
          const factor = Math.pow(10, digits);
          return Math.round(args[0] * factor) / factor;
        }
        return null;
      }
      case "floor":
        return args.length === 1 ? Math.floor(args[0]) : null;
      case "ceil":
        return args.length === 1 ? Math.ceil(args[0]) : null;
      case "abs":
        return args.length === 1 ? Math.abs(args[0]) : null;
      case "min":
        return args.length >= 1 ? Math.min(...args) : null;
      case "max":
        return args.length >= 1 ? Math.max(...args) : null;
      default:
        return null;
    }
  }

  private resolveAnswer(rawKey: string, defaultZeroIfMissing: boolean): number | null {
    const key = rawKey.trim();
    if (!key) return null;
    const blockId = this.refToId.get(key) ?? key;
    if (this.ctx.answers && Object.prototype.hasOwnProperty.call(this.ctx.answers, blockId)) {
      return toNumeric(this.ctx.answers[blockId]);
    }
    if (this.ctx.answers && Object.prototype.hasOwnProperty.call(this.ctx.answers, key)) {
      return toNumeric(this.ctx.answers[key]);
    }
    if (defaultZeroIfMissing || this.knownBlockIds.has(blockId)) {
      return 0;
    }
    return null;
  }

  private resolveIdentifier(name: string): number | null {
    const lower = name.toLowerCase();

    // Explicit var.<name> or var:<name>
    if (lower.startsWith("var.") || lower.startsWith("var:")) {
      const varName = name.slice(4).trim();
      if (!varName) return null;
      const val = this.ctx.variables?.[varName];
      if (val !== undefined) return Number.isFinite(val) ? val : null;
      return 0;
    }

    // Explicit answers.<id>
    if (lower.startsWith("answers.")) {
      const key = name.slice(8).trim();
      return this.resolveAnswer(key, true);
    }

    // Variable match (exact)
    if (this.ctx.variables && Object.prototype.hasOwnProperty.call(this.ctx.variables, name)) {
      const v = this.ctx.variables[name];
      return Number.isFinite(v) ? v : null;
    }

    // Bare score / price_cents
    if (lower === "score" || lower === "price_cents") {
      const v = this.ctx.variables?.[lower];
      if (v !== undefined) return Number.isFinite(v) ? v : null;
      const fromAns = this.resolveAnswer(lower, false);
      return fromAns !== null ? fromAns : 0;
    }

    // Numeric block ref or answer key
    return this.resolveAnswer(name, false);
  }
}

/**
 * Safely evaluate an arithmetic formula expression against form variables and answers.
 * Never throws; returns a cleanly rounded finite number or null if invalid.
 */
export function evaluateFormula(expr: string, ctx: FormulaContext = {}): number | null {
  try {
    if (typeof expr !== "string") return null;
    const trimmed = expr.trim();
    if (!trimmed || trimmed.length > MAX_EXPR_LENGTH) return null;

    const prepared = preprocessExpression(trimmed);
    const tokens = tokenize(prepared);
    if (!tokens || tokens.length === 0) return null;

    const parser = new FormulaParser(tokens, ctx);
    return parser.parse();
  } catch {
    return null;
  }
}
