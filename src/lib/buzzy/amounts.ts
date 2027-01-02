/**
 * Money tokens by VALUE, not by digit substring (C-04 live-QA follow-up,
 * defect 3, room 16005/16043).
 *
 * The old mentionsInventedAmount reduced a draft's "$80.00" to the digit
 * string "8000" and asked whether the owner's digits ("80") contained it —
 * they cannot, so a draft restating the owner's own $80 as $80.00 read as an
 * invented amount: the banner warned "a dollar amount you didn't mention"
 * while the money check on the SAME banner credited it ("the amount is the
 * one you typed").
 *
 * Both sides parse to the same normalised value money-check.js uses on the
 * client (moneyNumber → a 2-decimal string), so the server's invented-amount
 * warning and the banner's money check give the SAME verdict on every draft:
 * $80 and $80.00 agree, $80 and $800 do not, $1,200.00 matches $1200.
 */

/**
 * money-check.js moneyRe(): a $ amount, or a bare thousands-grouped figure
 * with exactly two decimals. One shape shared by both sides is the whole
 * point — a wider or narrower token here is the disagreement bug again.
 */
const MONEY_RE = /\$\s?\d[\d,]*(?:\.\d{2})?|\b\d{1,3}(?:,\d{3})*\.\d{2}\b|(?<![\d.,])\d{4,}\.\d{2}(?![\d.])|\b\d[\d,]*(?:\.\d{1,2})?\s*(?:dollars?|usd)\b/gi;

// #21120 item 2 (buzzygrok #1017): credit signs must survive to the sum.
// Exact mirror of money-check.js signedMoneyState()/scanSignedMoney(): a credit
// form (-$12.50, $-12.50, the Unicode minus −$12.50, the accounting paren
// ($12.50), a bare -12.50) reads negative; a hyphen inside a word ("well-
// $42.15") or a range ("3-4.50") is not a sign; a sign that cannot be read
// with confidence (doubled, set off by a space, spelled "minus"/"negative", an
// unclosed paren) makes the whole scan ambiguous and approves NOTHING.
function isSignChar(c: string): boolean {
  return c === "-" || c === "\u2212";
}

// #21140 item 2 (buzzygrok #1017): a hyphen list marker at the START of a
// line ("- $42.15 paper") is a bullet, not a credit sign — the amount after
// it reads positive. A detached minus AFTER an item name ("paper - $42.15")
// is not at a line start and keeps the existing ambiguous reading.
function isBulletMarkerAtLineStart(text: string, signIndex: number): boolean {
  return signIndex <= 0 || text[signIndex - 1] === "\n";
}

function signedMoneyState(text: string, index: number, match: string): "pos" | "neg" | "amb" {
  const prev = index > 0 ? text[index - 1] : "";
  const prev2 = index > 1 ? text[index - 2] : "";
  const next = index + match.length < text.length ? text[index + match.length] : "";
  if (/(?:^|[^A-Za-z])(?:minus|negative)[\s-]*$/i.test(text.slice(0, index))) return "amb";
  if (match.startsWith("$")) {
    if (isSignChar(prev)) {
      if (isSignChar(prev2) || prev2 === "(" || prev2 === "$") return "amb";
      if (/[A-Za-z0-9]/.test(prev2)) return "pos";
      return "neg";
    }
    if (prev === "(") return next === ")" ? "neg" : "amb";
    if (prev === "" || /\s/.test(prev)) {
      if (isSignChar(prev2) && !isBulletMarkerAtLineStart(text, index - 2)) return "amb";
      return "pos";
    }
    return "pos";
  }
  if (isSignChar(prev)) {
    if (prev2 === "$") return "neg";
    if (isSignChar(prev2) || prev2 === "(" || prev2 === ")") return "amb";
    if (/[A-Za-z0-9]/.test(prev2)) return "pos";
    return "neg";
  }
  if (prev === "(") return next === ")" ? "neg" : "amb";
  if (prev === "" || /\s/.test(prev)) {
    if (isSignChar(prev2) && !isBulletMarkerAtLineStart(text, index - 2)) return "amb";
    return "pos";
  }
  return "pos";
}

/**
 * Signed scan: every MONEY_RE match keeps the sign the paper wrote. Values keep
 * duplicates (an owner sheet may state $42.15 twice — each occurrence backs
 * one row); one ambiguous sign makes the WHOLE scan ambiguous, so the caller
 * computes no total rather than guess a positive sum that approves a wrong one.
 */
function scanSignedMoney(text: string): { values: string[]; ambiguous: boolean } {
  const src = String(text ?? "");
  const values: string[] = [];
  let ambiguous = false;
  const re = new RegExp(MONEY_RE.source, "gi");
  let m = re.exec(src);
  while (m) {
    const state = signedMoneyState(src, m.index, m[0]);
    const cleaned = m[0].replace(/\b(?:dollars?|usd)\b/gi, "").replace(/[$,\s]/g, "");
    const n = Number(cleaned);
    if (state === "amb" || cleaned === "" || !Number.isFinite(n)) {
      ambiguous = true;
    } else {
      const num = n.toFixed(2);
      values.push(state === "neg" ? `-${num}` : num);
    }
    m = re.exec(src);
  }
  return { values, ambiguous };
}

// #21212 item 3 (buzzygrok): exact mirror of money-check.js ownerRowsAmbiguous()
// — the prose-only owner fallback may vouch a stated total ONLY when every
// contributing owner row is unambiguous. Correction/revision cues, exclusion
// cues, a row carrying TWO money amounts, an unclear sign, or a refund-like
// label with an unsigned amount all make the row set ambiguous.
function ownerRowsAmbiguous(ownerText: string): boolean {
  for (const line of String(ownerText ?? "").split(/[\n;]+/)) {
    if (!line.trim()) continue;
    if (/\b(?:correction|corrected|revised|revision|actually|update|updated|instead)\b/i.test(line)) return true;
    if (/\b(?:ignore|ignored|cancelled|canceled|exclude|excluded|void|skip|skipped)\b/i.test(line)) return true;
    const scan = scanSignedMoney(line);
    if (scan.ambiguous) return true;
    if (scan.values.length > 1) return true;
    if (/\b(?:refund|refunded|credit|credited|return|returned|rebate|reimbursed|reimbursement)\b/i.test(line)) {
      if (!scan.values.some((v) => v.startsWith("-"))) return true;
    }
  }
  return false;
}

// #21241 item 2 (buzzygrok): exact mirror of money-check.js summary-row and
// identifiable-expense-row helpers — the prose-only fallback sums ONLY
// identifiable expense rows and never skips a refund row merely because its
// label mentions "total" mid-phrase.
// #21264 item 2 (buzzygrok): ordinary punctuation must NOT silently drop an
// amount-bearing owner line — a trailing "." ("$25.00."), an abbreviation
// period ("St.") and the "was" copula on a bullet are all recognizable.
// Budget/budgeted lines are recognizable non-expense CONTEXT (with or
// without the "is" verb: "My budget $1,000.00"). Mirror of money-check.js
// expenseCueRe()/isBudgetContextLine()/isIdentifiableExpenseLine().
function expenseCueRe(): RegExp {
  return /\b(?:paid|pay|pays|spent|spend|cost|costs|bought|buy|purchase|purchased|purchases|charged|refund|refunded|rebate|reimbursed|reimbursement|credit|credited)\b/i;
}

// #21289 item 2 (buzzygrok): the budget exclusion is for GENUINE budget
// PREAMBLES only — "budget"/"budgeted" acting as the allowance SUBJECT,
// followed by a copula, a colon, a preposition, the amount itself, or the
// end of the line ("My budget $1,000.00", "My budget is $1,000.00.",
// "the budget for the trip was $1,000"). A merchant/label modifier
// ("Budget rental car", "Budget hotel cost $80.00") has a NOUN after
// "budget", so it is NOT budget context and stays a candidate expense row.
// "budgeted" is always a budget statement, never a merchant name. Mirror of
// money-check.js isBudgetContextLine().
function isBudgetContextLine(line: string): boolean {
  const t = String(line ?? "");
  if (!/\b(?:budget|budgeted)\b/i.test(t)) return false;
  if (/\bbudgeted\b/i.test(t)) return true;
  // #21313 item 2 (buzzygrok): a budget LIMIT / REMAINING statement is
  // context too — "budget limit", "budget remains", "remaining budget",
  // "budget of $", "budget is". The follow-word set below recognises those
  // phrasings BEFORE isStandaloneExpenseStatement() runs, so they never
  // become expense rows and never hit the ambiguous fallback. A
  // merchant/label modifier ("Budget rental car", "Budget hotel cost $80.00")
  // has a NOUN after "budget", so it stays a candidate expense row.
  return /\bbudget\b\s*(?:(?:is|was|were|are|will\s+be|should\s+be|of|for|about|around|limit|remains|remaining|left|max|min|cap|amount|available)\b|:|[-\u2212(]?\$?\s?[\d,]|$)/i.test(t);
}

// #21313 item 2 (buzzygrok): an AMBIGUOUS prose line states NO clear actual
// expense. It is a question ("Was the taxi $25.00?"), a negation ("The taxi
// was not $25.00."), a hypothetical/future/plan/estimate ("The taxi will
// cost $25.00.", "... is expected to be ...", "... might be ...", "... is
// estimated at ..."), a summary/restatement ("The combined amount is
// $300.00.", "... the total ...", "... in all ..."), or a discount/rebate
// subject ("The discount was $25.00."). Such lines are never clear expense
// rows AND, in the prose-only loop, they trigger the conservative null
// (block) instead of being silently skipped. Bullet rows, CSV date rows and
// budget-context lines are handled BEFORE this gate, so "- refund deducted
// from total, -$50.00" stays a signed row and "My budget limit of $1,000.00."
// stays context. Mirror of money-check.js isAmbiguousProseLine().
function isAmbiguousProseLine(line: string): boolean {
  const t = String(line ?? "").trim();
  if (!t) return false;
  // Question: a trailing "?" (checked before any punctuation is stripped) or
  // a leading question word with a copula (copula inversion).
  if (/\?\s*$/.test(t)) return true;
  if (/^(?:was|were|is|are|am|be|did|does|how|what|when|where|why|which|who)\b/i.test(t) && /\b(?:was|were|is|are|am|be|been|being|did|does)\b/i.test(t)) return true;
  // Negation.
  if (/\b(?:not|never|no)\b|n['\u2019]t\b/i.test(t)) return true;
  // Hypothetical / future / plan / estimate.
  if (/\b(?:expected\s+to|expect\s+to|will|would|could|might|plan\s+to|planning\s+to|going\s+to|supposed\s+to|estimat\w*|hypothetically|if)\b/i.test(t)) return true;
  // Summary / restatement.
  if (/\b(?:combined|altogether|overall|in\s+all|grand\s+total|subtotals?|totals?|sum|so\s+far)\b/i.test(t)) return true;
  // Discount / rebate subject.
  if (/\b(?:discount\w*|rebate\w*)\b/i.test(t)) return true;
  return false;
}

// #21289 item 2 (buzzygrok): a STANDALONE expense statement is a short
// single-clause sentence whose ONE money amount is stated with a copula and
// sits at the END of the line ("The taxi was $25.00.", "There were airport
// tolls of $25.00.", "Fuel was $25.00"). Preamble/instruction framing
// ("Make a sheet, and remember lunch was $100.00."), summary-total
// restatements ("the total was $15"), multi-amount lines and multi-clause
// lines are NOT standalone statements. Mirror of money-check.js
// isStandaloneExpenseStatement().
function isStandaloneExpenseStatement(line: string): boolean {
  const t = String(line ?? "").trim();
  if (!t) return false;
  const scan = scanSignedMoney(t);
  if (scan.ambiguous || scan.values.length !== 1) return false;
  // #21313 item 2 (buzzygrok): ONLY clear affirmative actual-expense
  // statements qualify — negated, hypothetical, question, summary and
  // discount/rebate lines are ambiguous and never standalone rows.
  if (isAmbiguousProseLine(t)) return false;
  if (/\b(?:make|making|sheet|remember|remind|reminder|note|noted|listed|please|total|subtotal|summary)\b/i.test(t)) return false;
  const bare = t.replace(/\s*[.!?]\s*$/, "");
  if (/[,;]/.test(bare)) return false;
  if (/\.\s+\S/.test(bare) && !/\b(?:St|Ave|Apt|No|etc|vs|Mr|Mrs|Ms|Dr|Jr|Sr)\.\s/i.test(bare)) return false;
  return /^(?:there\s+)?(?:[A-Za-z][A-Za-z0-9 .'()&/-]*\s+)?(?:was|were|is|are)\s+(?:[A-Za-z][A-Za-z0-9 .'()&/-]*\s+)?(?:(?:of|for|at|in|on|only|just|about|around|nearly|approximately|exactly)\s+)?[-\u2212(]?\$?\s?[\d,]+(?:\.\d{1,2})?\s*\)?$/i.test(bare);
}

function rowLabel(line: string): string {
  return String(line ?? "").trim().replace(/^[\s|*+\u2022-]+/, "");
}

function isSummaryTotalLine(line: string): boolean {
  return /^(?:sub)?totals?\b/i.test(rowLabel(line));
}

function isIdentifiableExpenseLine(line: string): boolean {
  const t = String(line ?? "").trim();
  if (!t) return false;
  if (isBudgetContextLine(t)) return false;
  // A bullet row is a row whatever its punctuation or copula reads like:
  // "- taxi, $25.00.", "- St. Louis trip, $25.00", "- fuel was $25.00".
  if (/^[-*+\u2022](?:\s|$)/.test(t)) return true;
  if (/^\d{4}-\d{2}-\d{2}\s*,/.test(t)) return true;
  // #21313 item 2 (buzzygrok): an AMBIGUOUS prose line (question, negation,
  // hypothetical, summary restatement, discount/rebate subject) states no
  // clear actual expense — it is never an identifiable row. Bullets, CSV
  // date rows and budget-context lines were handled above, so signed refund
  // rows and budget limits are unaffected; the prose-only fallback turns
  // these amount-bearing lines into the conservative null (block).
  if (isAmbiguousProseLine(t)) return false;
  if (/\b(?:am|is|was|were|are|be|been|being)\b/i.test(t)) {
    // A copula sentence stating a SIGNED refund/credit is still an
    // identifiable row ("The refund was -$50.00."); an unsigned copula
    // clause is a restatement/preamble ("remember lunch was $100.00.")
    // and stays context.
    if (/\b(?:refund|refunded|rebate|reimbursed|reimbursement|credit|credited)\b/i.test(t)) {
      const cScan = scanSignedMoney(t);
      const signed = cScan.values.some((v) => v.startsWith("-"));
      if (!cScan.ambiguous && signed) return true;
    }
    // #21289 item 2 (buzzygrok): a short STANDALONE expense statement — one
    // unambiguous amount stated with a copula at the END of a single clause
    // ("The taxi was $25.00.", "There were airport tolls of $25.00.") — IS
    // an expense row, not harmless context. Preamble/instruction framing and
    // multi-clause/multi-amount restatements are not.
    if (isStandaloneExpenseStatement(t)) return true;
    return false;
  }
  if (expenseCueRe().test(t)) return true;
  // Strip ONLY a trailing sentence terminator (never a decimal ".00" —
  // that is inside the money token) before the shape checks. An
  // abbreviation period inside the label ("St. Louis trip, $25.00") is
  // ordinary punctuation and stays allowed.
  const bare = t.replace(/\s*[.!?]\s*$/, "");
  if ((bare.match(/,/g) ?? []).length >= 2) return true;
  return /^[A-Za-z][A-Za-z0-9 .'()&/-]*\s+[-\u2212(]?\$?\s?[\d,]+(?:\.\d{1,2})?\s*\)?$/.test(bare);
}

// #21241 item 2 (buzzygrok): the total the DRAFT itself asserts — the first
// money figure on a summary row (label starts with "total"/"subtotal" after
// the bullet/pipe strip), "total" rows preferred over "subtotal" rows. ""
// when the draft asserts no readable total (no summary row, an ambiguous
// sign, or an amount-less row): without an assertion there is nothing to
// pin. Mirror of money-check.js assertedDraftTotal().
function assertedDraftTotal(draft: string): string {
  const lines = String(draft ?? "").split(/\r?\n/);
  let fallback = "";
  for (const line of lines) {
    const label = rowLabel(line);
    if (!/^(?:sub)?totals?\b/i.test(label)) continue;
    const scan = scanSignedMoney(line);
    if (scan.ambiguous || !scan.values.length) continue;
    if (/^totals?\b/i.test(label)) return scan.values[0];
    if (!fallback) fallback = scan.values[0];
  }
  return fallback;
}

// Mirror of money-check.js computedOwnerRowTotalCents: exact integer-cents sum
// of line-item rows whose money figures the owner supplied, only when the text
// carries a total cue and at least two such rows. Pure and reload-independent.
// #21120 item 2: rows and owner words are read WITH their credit signs and each
// computed row spends a DISTINCT owner-stated occurrence, so a duplicated row
// can never inflate a new approved total. Returns null when a sign is unclear
// (approves nothing) instead of guessing a positive sum.
function computedOwnerRowTotalCents(draft: string, ownerText: string): number | null {
  if (!/\btotal\b/i.test(draft)) return 0;
  const owner = scanSignedMoney(ownerText);
  if (owner.ambiguous) return null;
  const remaining = new Map<string, number>();
  for (const value of owner.values) remaining.set(value, (remaining.get(value) ?? 0) + 1);
  let sum = 0;
  let count = 0;
  for (const line of draft.split(/\r?\n/)) {
    if (!line.trim() || /^\s*\|[\s:|-]+\|\s*$/.test(line) || isSummaryTotalLine(line)) continue;
    const scan = scanSignedMoney(line);
    if (scan.ambiguous) return null;
    if (!scan.values.length) continue;
    const need = new Map<string, number>();
    for (const value of scan.values) need.set(value, (need.get(value) ?? 0) + 1);
    let backed = true;
    for (const [value, n] of need) {
      if ((remaining.get(value) ?? 0) < n) { backed = false; break; }
    }
    if (!backed) continue;
    for (const [value, n] of need) remaining.set(value, (remaining.get(value) ?? 0) - n);
    sum += Math.round(Number(scan.values[scan.values.length - 1]) * 100);
    count++;
  }
  if (count >= 2) return sum;
  // #21212 item 3 (buzzygrok): vouch a prose-only total ONLY when every
  // contributing owner row is unambiguous — otherwise compute NOTHING (null)
  // so the stated total stays invented and blocks.
  if (ownerRowsAmbiguous(ownerText)) return null;
  // #21180 item 1 (buzzygrok) — exact mirror of money-check.js: a PROSE-ONLY
  // total. The draft names a total but carries no row lines of its own, so
  // the draft-row sum above stays 0 and the stated total reads as invented
  // even when it is the exact sum of the owner's own rows. Vouch it with the
  // OWNER's rows instead: the same row logic applied to the owner's words — a
  // newline OR a semicolon separates rows, each owner row spends a DISTINCT
  // owner-stated occurrence, total-cue lines and unclear signs are excluded
  // exactly as in the draft rows. Arithmetic on the owner's numbers, never a
  // blanket allow for any figure.
  const oRemaining = new Map<string, number>();
  for (const value of owner.values) oRemaining.set(value, (oRemaining.get(value) ?? 0) + 1);
  let oSum = 0;
  let oCount = 0;
  for (const oLine of ownerText.split(/[\n;]+/)) {
    if (!oLine.trim() || isSummaryTotalLine(oLine)) continue;
    // #21264 item 2 (buzzygrok): CONSERVATIVE FALLBACK — mirror of
    // money-check.js computedOwnerRowTotalCents(). An amount-bearing owner
    // line that is not a summary row and cannot be confidently classified as
    // an expense/refund row OR recognizable non-expense context (budget
    // line, copula restatement preamble) blocks the prose-only total:
    // compute NOTHING (null) so a stale figure can never pass while the
    // line's amount stays hidden. #21313 item 2: an AMBIGUOUS line
    // (question, negation, hypothetical, summary restatement, discount/
    // rebate subject) blocks EVEN WHEN it carries a copula — the copula
    // exemption only covers clean restatement preambles.
    const oProbe = scanSignedMoney(oLine);
    if (
      !isIdentifiableExpenseLine(oLine) &&
      oProbe.values.length &&
      !isBudgetContextLine(oLine) &&
      (isAmbiguousProseLine(oLine) || !/\b(?:am|is|was|were|are|be|been|being)\b/i.test(oLine))
    ) {
      return null;
    }
    if (!isIdentifiableExpenseLine(oLine)) continue;
    const oScan = scanSignedMoney(oLine);
    if (oScan.ambiguous) return null;
    if (!oScan.values.length) continue;
    const oNeed = new Map<string, number>();
    for (const value of oScan.values) oNeed.set(value, (oNeed.get(value) ?? 0) + 1);
    let oBacked = true;
    for (const [value, n] of oNeed) {
      if ((oRemaining.get(value) ?? 0) < n) { oBacked = false; break; }
    }
    if (!oBacked) continue;
    for (const [value, n] of oNeed) oRemaining.set(value, (oRemaining.get(value) ?? 0) - n);
    oSum += Math.round(Number(oScan.values[oScan.values.length - 1]) * 100);
    oCount++;
  }
  return oCount >= 2 ? oSum : 0;
}

/**
 * The normalised money values a text carries — the same values money-check.js
 * returns from moneyTokens(): "80.00" for $80, "1200.00" for $1,200.00.
 * Explicit currency words ("380 dollars", "380 USD") also count, so the server
 * warning agrees with the banner's owner-words check; bare numbers ("invoice
 * 1042", "30 days") carry no currency word and never match.
 */
export function moneyTokenValues(text: string): string[] {
  const tokens = String(text ?? "").match(MONEY_RE) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const cleaned = token.replace(/\b(?:dollars?|usd)\b/gi, "");
    const n = Number(cleaned.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n)) continue;
    const value = n.toFixed(2);
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * A dollar amount in the extract that the owner did not type is not a fact.
 * Compares parsed values per token, never digit substrings: $80.00 IS $80,
 * $5 inside $15 is not $5, and a figure the owner never named stays invented.
 */
export function mentionsInventedAmount(value: string, source: string): boolean {
  const amounts = moneyTokenValues(value);
  if (!amounts.length) return false;
  const ownerValues = new Set(moneyTokenValues(source));
  // #21002 item 2: admit the exact integer-cents total of the owner's own sheet
  // rows (never an invented row or mismatched total). Slot callers pass single
  // values with no total row and are unaffected.
  // #21120 item 2: read with credit signs, one row per DISTINCT owner-stated
  // occurrence; an unclear sign or a duplicated row yields no computed total.
  const rowCents = computedOwnerRowTotalCents(value, source);
  if (rowCents) ownerValues.add((rowCents / 100).toFixed(2));
  // #21241 item 2 (buzzygrok): the asserted-total pin — mirror of the one in
  // money-check.js checkMoney(). When the draft ASSERTS a summary total that
  // contradicts the total computed from the owner's identifiable rows, the
  // asserted figure is not vouched by the owner having typed it somewhere
  // ("My budget is $1,000.00." over rows summing to $300.00 must not let
  // "Total: $1,000.00" ride the owner-typed path): drop it from the owner
  // values so it reads as invented. This function has no paper/brief context
  // (slot callers pass bare values with no total row and are unaffected).
  if (rowCents) {
    const computedTotal = (rowCents / 100).toFixed(2);
    const asserted = assertedDraftTotal(value);
    if (asserted && asserted !== computedTotal) ownerValues.delete(asserted);
  }
  return amounts.some((amount) => !ownerValues.has(amount));
}
