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
  // Or one explicit arithmetic line: "240/6", "$400 - $90", "12 x 7" — an operator
  // BETWEEN numbers is unambiguous, whether or not the words ask. "Unambiguous" is
  // the operative word: realOperatorIn() is what keeps a date, a phone number, a
  // ratio, a dimension and a range out of it.
  if (realOperatorIn(m)) return true;
  return asks && numbers.length >= 2;
}

/**
 * CR-56 follow-up (room 14983) — is one of these operators actually a sum?
 *
 * Booking QA on a867cbe6 sent four messages that carry no arithmetic and all four
 * were forced onto the calculator: "What happened on 2026-12-10?" (tools calculate),
 * "Are you open 24/7?" (tools calculate, reply "…totals 168 hours per week"),
 * "My number is 555-123-4567, can you remember it?", and a "3-5" range. The old test
 * was a bare digit-whitespace-operator-whitespace-digit pattern, which also swallows
 * 12/15, 1920x1080 and 2x4.
 * Every one of those is a date, a phone number, a ratio, a dimension or a range — and
 * a false positive is not free: a tool surface on a plain chat turn turns streaming
 * off, and on the voice lane it takes the turn off the audio model.
 *
 * The rules, per operator:
 *   - `-` is a sum when it is not a date and either (a) spaced with money, a decimal
 *     or a number over 100 on a side — "$400 - $90", "400 - 90", "7-1.45" — or
 *     (b) unspaced with a decimal. "3-5", "12 - 5", "2026-2027" and "2026 - 10 - 12"
 *     are ranges and dates, not sums.
 *   - `/` is a sum unless both sides are 31 or less: "12/15", "24/7" and "9/11" are
 *     dates and ratios, while "240/6" and "400/7" compute.
 *   - `x` / `×` is a sum only when spaced: 1920x1080 and 2x4 are dimensions.
 *   - `+`, `*`, `%`, `÷` are always a sum: no everyday token is shaped like them.
 *
 * Shapes that are never a sum are masked out before the scan (a date, a phone
 * number, a clock time, an unspaced dimension, a two-number date or range), so a
 * match that starts inside one of them is skipped rather than argued about.
 */
function notASumSpans(m: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const shapes = [
    /\b\d{4}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2}\b/g, // 2026-12-10, 2026 / 10 / 12
    /\b\d{1,2}\s*[/.]\s*\d{1,2}\s*[/.]\s*\d{2,4}\b/g, // 10/12/2026, 10.12.26 (never "7-1.45")
    /\b\d{1,2}\s*[-/]\s*\d{1,2}(?![.,]\d)\b/g, // 3-5, 12 / 15, 24/7, 9/11 — never "7-1.45"
    /\b[+(\s]?\d{3}\s*[-.]\s*\d{3}\s*[-.]\s*\d{4}\b/g, // 555-123-4567, (555) 123-4567
    /\b\d{1,2}:\d{2}(?::\d{2})?\b/g, // 14:30, 09:00:00
    /\b\d+[x×]\d+\b/g, // 1920x1080, 2x4 — a dimension, no spaces
  ];
  for (const shape of shapes) {
    for (const hit of m.matchAll(shape)) {
      const at = hit.index ?? 0;
      spans.push([at, at + hit[0].length]);
    }
  }
  return spans;
}

function realOperatorIn(m: string): boolean {
  const masked = notASumSpans(m);
  // An optional currency sign on either side, so "$400 - $90" is seen as one line.
  const line = /([$€£]?)(\d[\d,]*(?:\.\d+)?)(\s*)([+\-*/×÷%xX])(\s*)([$€£]?)(\d[\d,]*(?:\.\d+)?)/g;
  let hit: RegExpExecArray | null;
  while ((hit = line.exec(m))) {
    const [raw, curL, leftRaw, gapL, operator, gapR, curR, rightRaw] = hit;
    const start = hit.index ?? 0;
    if (masked.some(([a, b]) => start < b && start + raw.length > a)) continue;
    const left = Number(leftRaw.replace(/,/g, ""));
    const right = Number(rightRaw.replace(/,/g, ""));
    if (!Number.isFinite(left) || !Number.isFinite(right)) continue;
    const spaced = gapL.length > 0 && gapR.length > 0;
    const decimal = leftRaw.includes(".") || rightRaw.includes(".");
    const money = curL.length > 0 || curR.length > 0;
    const op = operator.toLowerCase();
    if (op === "-") {
      const years = (v: number) => v >= 1900 && v <= 2100;
      if (years(left) && years(right)) continue;
      if (spaced && (money || decimal || Math.max(left, right) > 100)) return true;
      if (!spaced && decimal) return true;
      continue;
    }
    if (op === "/") {
      if (left <= 31 && right <= 31) continue; // a date or a ratio
      return true;
    }
    if (op === "x") {
      if (spaced) return true; // "12 x 7" is a sum; 1920x1080 was masked out
      continue;
    }
    return true;
  }
  return false;
}

/**
 * CR-56 follow-up — is the ask a COUNT of discrete things ("how many loaves")?
 * A count is a whole number: 400 / (7 - 1.45) = 72.07, and the answer is 73
 * loaves. The calculator still returns the exact quotient; the turn learns to
 * speak the ceiling, in the tool's own words and in the reply itself.
 */
export function asksForCount(message: string): boolean {
  return /\bhow many\b/i.test(String(message || ""));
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
