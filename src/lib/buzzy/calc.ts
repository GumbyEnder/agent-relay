/**
 * BZ-F038 — deterministic calculator.
 *
 * Arithmetic runs HERE, never in the model: + - * / % and parentheses over
 * plain decimals. Recursive-descent parse, no eval, no names, no units
 * guessing. Anything else is an explicit error — a failed calculation is
 * never silently final (QA-11); missing numbers stay missing.
 */

export type CalcResult =
  | { ok: true; value: number; expression: string; steps: string }
  | { ok: false; error: string };

const MAX_LEN = 200;

export function calculate(expression: string): CalcResult {
  const expr = String(expression ?? "").trim();
  if (!expr || expr.length > MAX_LEN) {
    return { ok: false, error: "Give me one arithmetic line, like 3*1200+450." };
  }
  if (!/^[\d\s.+\-*/()%]+$/.test(expr)) {
    return { ok: false, error: "I can only calculate numbers and + - * / % ( ) — no letters or formulas." };
  }

  const checked = (value: number): number => {
    if (Math.abs(value) > Number.MAX_SAFE_INTEGER) throw new Error("precision limit exceeded");
    return value;
  };
  let pos = 0;
  const peek = () => expr[pos];
  const skipWs = () => { while (expr[pos] === " ") pos++; };

  function parseExpr(): number {
    let value = parseTerm();
    for (;;) {
      skipWs();
      if (peek() === "+") { pos++; value = checked(value + parseTerm()); }
      else if (peek() === "-") { pos++; value = checked(value - parseTerm()); }
      else return value;
    }
  }
  function parseTerm(): number {
    let value = parseFactor();
    for (;;) {
      skipWs();
      if (peek() === "*") { pos++; value = checked(value * parseFactor()); }
      else if (peek() === "/") {
        pos++;
        const d = parseFactor();
        if (d === 0) throw new Error("division by zero");
        value = checked(value / d);
      } else if (peek() === "%") { pos++; value = checked(value % parseFactor()); }
      else return value;
    }
  }
  function parseFactor(): number {
    skipWs();
    if (peek() === "(") {
      pos++;
      const v = parseExpr();
      skipWs();
      if (peek() !== ")") throw new Error("missing closing parenthesis");
      pos++;
      return v;
    }
    if (peek() === "-") { pos++; return -parseFactor(); }
    if (peek() === "+") { pos++; return parseFactor(); }
    const m = /^[\d.]+/.exec(expr.slice(pos));
    if (!m) throw new Error(`unexpected character at position ${pos + 1}`);
    const num = Number(m[0]);
    if (!Number.isFinite(num)) throw new Error(`bad number "${m[0]}"`);
    checked(num);
    pos += m[0].length;
    return num;
  }

  try {
    const value = parseExpr();
    skipWs();
    if (pos < expr.length) throw new Error(`leftover input at position ${pos + 1}`);
    if (!Number.isFinite(value)) throw new Error("result is not a finite number");
    const cleaned = Number.isInteger(value) ? value : Number(value.toPrecision(15));
    return { ok: true, value: cleaned, expression: expr, steps: `${expr} = ${cleaned}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * CR-56 — is this message asking for arithmetic?
 *
 * A spoken turn ("loaves at $7, each costing $1.45, to cover $400 rent — how
 * many?") was answered 57, then 58: the margin never entered the sum, and
 * 400 / 5.55 = 72.07 → 73 loaves. The audio lane carries no tools at all, so the
 * model did the sum in prose and drifted. This detector is what puts the
 * calculator on the table for that turn (server.ts: arithmeticAsk), and it is
 * deliberately narrow, because a tool list on a plain chat turn also turns
 * streaming off:
 *   - the message has to ASK ("…?", "how many/much", "what's the total",
 *     "calculate", "work out"), not merely contain numbers — "invoice 1042 for
 *     380 dollars, 30 days late" is a drafting request, not a sum;
 *   - and it has to carry something to compute: two numbers, or an explicit
 *     operator between numbers.
 * Anything the calculator cannot do (units, rates it has to invent) is not an
 * ask: the tool answers with an error and the reply says what is missing.
 */
export function asksForArithmetic(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;
  // It has to ASK for a number in words: "how many", "what's the total", "calculate".
  // A bare trailing "?" is NOT enough — "draft a reminder … invoice 1042 for 380
  // dollars, 30 days late?" and "compare 2 sites and 3 prices?" both end in a question
  // mark and carry two numbers, and neither is a sum (review, CR-56).
  const asks =
    /\b(?:how many|how much|how often|what(?:'s| is) the (?:total|cost|profit|margin|difference|balance|change|average)|calculate|compute|work (?:it|that) out|work out|figure out|add (?:it |them )?up|divide|divided by|multiply|subtract|sum)\b/i.test(m);
  // Two numbers anywhere in the words (a reference like "1042" counts here; the
  // ASK test above is what keeps a document request out).
  const numbers = m.match(/(?:^|[^\w.])\d[\d,]*(?:\.\d+)?/g) ?? [];
  // Or one explicit arithmetic line: "12*7", "$400 - $90", "240/6" — an operator
  // BETWEEN numbers is unambiguous, whether or not the words ask.
  if (/\d\s*(?:\+|-|\*|x|×|\/|÷|%)\s*\d/i.test(m)) return true;
  return asks && numbers.length >= 2;
}

/** JSON schema for the calculate tool. */
export const CALCULATE_TOOL = {
  type: "function",
  function: {
    name: "calculate",
    description:
      "Evaluate ONE arithmetic line deterministically (numbers, + - * / %, parentheses). " +
      "Use for any total, sum, or checkable arithmetic — never compute in prose. " +
      "Missing inputs stay missing: do not invent numbers to fill the expression.",
    parameters: {
      type: "object",
      properties: {
        expression: { type: "string", description: "One arithmetic line, e.g. 3*1200+450" },
      },
      required: ["expression"],
      additionalProperties: false,
    },
  },
} as const;
