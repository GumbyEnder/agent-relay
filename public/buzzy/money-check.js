/* Compare a draft to the paper and the confirmed brief before approval.
   A wrong amount blocks approval. A number nobody supplied stays absent.
   This file is plain script, so the page and the server share one check. */
(function (root) {
  function moneyRe() {
    // Also bare uncommaed 4+ digit amounts with two decimals (1240.00 pasted as
    // a table row without $ or thousands comma). Digit guards keep dates like
    // 2026-11-03 and version strings like 1.1234.56 from tokenizing.
    return /\$\s?\d[\d,]*(?:\.\d{2})?|\b\d{1,3}(?:,\d{3})*\.\d{2}\b|(?<![\d.,])\d{4,}\.\d{2}(?![\d.])/g;
  }

  function dateRe() {
    return /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/gi;
  }

  function chargeRe() {
    return /(?:sales\s+tax|\btax\b|penalt(?:y|ies)|late\s+fee|\binterest\b|surcharge|finance\s+charge)/i;
  }

  // #21194 item 3 (buzzygrok #1017) + #21212 item 3 (buzzygrok): a charge
  // mention is negated ONLY by an explicit direct-denial form anchored to the
  // charge itself — the clause immediately before the charge noun is exactly a
  // bare denial ("No tax ...", "No extra tax ..."). Governance still stops at
  // commas, semicolons, colons, sentence end, newlines and dashes, so "No
  // tax, added late fee.", "No tax; late fee applies.", "Not only that, I
  // added a surcharge." and "If no payment, interest applies." are NOT
  // exempt. There is NO word-count gap: "No refund and late fee applies.",
  // "I didn't forget the late fee.", "If no payment then surcharge applies.",
  // "Without discount I added surcharge." and "No payment means interest
  // applies." all add an unrequested charge and all block. The server
  // money.ts wrapper VM-runs this same file, so both layers share this rule.
  function chargeMentionNegated(text, matchStart) {
    var before = String(text).slice(0, matchStart);
    var clauseStart = 0;
    for (var i = 0; i < before.length; i++) {
      if (",;:.!?\n\u2014\u2013".indexOf(before.charAt(i)) !== -1) clauseStart = i + 1;
    }
    var clause = before.slice(clauseStart).trim().toLowerCase();
    // #21228 item 2 (buzzygrok): a LIST BULLET before the denial is not part
    // of the clause — "- No tax …", "* No tax …", "• No tax …" and
    // "*No tax was added*" must read exactly like the bare "No tax …". The
    // clause slice stops at the last clause-break char, and -, * and • are
    // not clause breaks, so the bullet used to stay glued to the denial
    // ("• no") and the exemption missed it. Strip ONLY leading bullet
    // markers from the clause START, so a hyphen inside a word ("no-refund")
    // is untouched and the direct-denial allowlist below is unchanged:
    // "No tax, added late fee." (comma break → empty clause) and "No refund
    // and late fee applies." still block.
    clause = clause.replace(/^[\s\-*+\u2022]+/, "");
    // POSITIVE ALLOWLIST of explicit denial prefixes: the charge noun sits
    // IMMEDIATELY after the denial. Anything else is ungoverned and blocks.
    return clause === "no" || clause === "no extra";
  }

  // True when the text carries at least one charge mention a negation does
  // NOT govern — the only kind the invented-charge guard may block on.
  function hasUngovernedChargeMention(text) {
    var re = new RegExp(chargeRe().source, "gi");
    var src = String(text || "");
    var m = re.exec(src);
    while (m) {
      if (!chargeMentionNegated(src, m.index)) return true;
      m = re.exec(src);
    }
    return false;
  }

  function moneyNumber(token) {
    var n = Number(String(token).replace(/[$,\s]/g, ""));
    return Number.isFinite(n) ? n.toFixed(2) : "";
  }

  // Explicit currency words ONLY ("380 dollars", "380 USD"): bare numbers such
  // as "invoice 1042" or "30 days" never match because the currency word is
  // required. Owner words only — never widens what a draft/paper may claim.
  function wordMoneyRe() {
    return /\b\d[\d,]*(?:\.\d{1,2})?\s*(?:dollars?|usd)\b/gi;
  }

  function moneyTokens(text, includeWordMoney) {
    var found = (String(text || "").match(moneyRe()) || []).slice();
    if (includeWordMoney) {
      found = found.concat(String(text || "").match(wordMoneyRe()) || []);
    }
    var out = [];
    var seen = {};
    for (var i = 0; i < found.length; i++) {
      var cleaned = String(found[i]).replace(/\b(?:dollars?|usd)\b/gi, "");
      var num = moneyNumber(cleaned);
      if (!num || seen[num]) continue;
      seen[num] = true;
      out.push(num);
    }
    return out;
  }

  // #21120 item 2 (buzzygrok #1017): credit signs must survive to the sum.
  // The same token shapes moneyRe()/wordMoneyRe() match, as ONE global regex,
  // so the page and amounts.ts MONEY_RE tokenize a sheet identically.
  function signedMoneyRe() {
    return /\$\s?\d[\d,]*(?:\.\d{2})?|\b\d{1,3}(?:,\d{3})*\.\d{2}\b|(?<![\d.,])\d{4,}\.\d{2}(?![\d.])|\b\d[\d,]*(?:\.\d{1,2})?\s*(?:dollars?|usd)\b/gi;
  }

  function isSignChar(c) {
    return c === "-" || c === "\u2212";
  }

  // #21140 item 2 (buzzygrok #1017): a hyphen list marker at the START of a
  // line ("- $42.15 paper") is a bullet, not a credit sign — the amount after
  // it reads positive. A detached minus AFTER an item name ("paper - $42.15")
  // is not at a line start and keeps the existing ambiguous reading.
  // Mirrors isBulletMarkerAtLineStart() in src/lib/buzzy/amounts.ts.
  function isBulletMarkerAtLineStart(text, signIndex) {
    return signIndex <= 0 || text.charAt(signIndex - 1) === "\n";
  }

  // Sign state of one money match in its surrounding text. "neg" covers the
  // credit forms a paper writes: -$12.50, $-12.50, the Unicode minus −$12.50,
  // the accounting paren ($12.50) and a bare -12.50. "pos" is no sign at all
  // (a hyphen inside a word like "well-$42.15" or a range like "3-4.50" is
  // not a sign). "amb" is a sign that cannot be read with confidence — a
  // doubled sign, a sign set off by a space, "minus"/"negative" spelled out,
  // an unclosed paren — and never guesses a direction.
  function signedMoneyState(text, index, match) {
    var prev = index > 0 ? text.charAt(index - 1) : "";
    var prev2 = index > 1 ? text.charAt(index - 2) : "";
    var next = index + match.length < text.length ? text.charAt(index + match.length) : "";
    if (/(?:^|[^A-Za-z])(?:minus|negative)[\s-]*$/i.test(text.slice(0, index))) return "amb";
    if (match.charAt(0) === "$") {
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

  // Signed scan: every money match keeps the sign the paper wrote. Values keep
  // duplicates (an owner sheet may state $42.15 twice — each occurrence backs
  // one row); one ambiguous sign makes the WHOLE scan ambiguous, so the caller
  // computes no total rather than guess a positive sum that approves a wrong
  // one. Mirrors scanSignedMoney() in src/lib/buzzy/amounts.ts.
  function scanSignedMoney(text) {
    var src = String(text || "");
    var values = [];
    var ambiguous = false;
    var re = signedMoneyRe();
    var m = re.exec(src);
    while (m) {
      var state = signedMoneyState(src, m.index, m[0]);
      var num = state === "amb" ? "" : moneyNumber(m[0].replace(/\b(?:dollars?|usd)\b/gi, ""));
      if (!num) {
        ambiguous = true;
      } else {
        values.push(state === "neg" ? "-" + num : num);
      }
      m = re.exec(src);
    }
    return { values: values, ambiguous: ambiguous };
  }

  // #21212 item 3 (buzzygrok): the prose-only owner fallback may vouch a
  // stated total ONLY when every contributing owner row is unambiguous.
  // Correction/revision cues, exclusion cues, a row carrying TWO money
  // amounts, an unclear sign, or a refund-like label with an unsigned amount
  // all make the row set ambiguous: the fallback computes NOTHING (null), so
  // the stated total stays invented and blocks. Mirrored in
  // src/lib/buzzy/amounts.ts ownerRowsAmbiguous().
  function ownerRowsAmbiguous(ownerWords) {
    var lines = String(ownerWords || "").split(/[\n;]+/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line.trim()) continue;
      if (/\b(?:correction|corrected|revised|revision|actually|update|updated|instead)\b/i.test(line)) return true;
      if (/\b(?:ignore|ignored|cancelled|canceled|exclude|excluded|void|skip|skipped)\b/i.test(line)) return true;
      var scan = scanSignedMoney(line);
      if (scan.ambiguous) return true;
      if (scan.values.length > 1) return true;
      if (/\b(?:refund|refunded|credit|credited|return|returned|rebate|reimbursed|reimbursement)\b/i.test(line)) {
        var signed = false;
        for (var v = 0; v < scan.values.length; v++) {
          if (scan.values[v].charAt(0) === "-") signed = true;
        }
        if (!signed) return true;
      }
    }
    return false;
  }

  // #21241 item 2 (buzzygrok): a SUMMARY row is one whose own label declares
  // the total — after the leading bullets/table pipes are stripped, the label
  // starts with "total"/"subtotal". An item row that merely mentions "total"
  // mid-phrase ("- refund deducted from total, -$50.00") is an EXPENSE row:
  // the old "line contains total" skip silently dropped it and vouched the
  // refund-less sum instead. Mirrored in src/lib/buzzy/amounts.ts.
  function rowLabel(line) {
    return String(line || "").trim().replace(/^[\s|*+\u2022-]+/, "");
  }

  function isSummaryTotalLine(line) {
    return /^(?:sub)?totals?\b/i.test(rowLabel(line));
  }

  // #21241 item 2 (buzzygrok): the prose-only fallback may sum ONLY
  // IDENTIFIABLE expense rows — bullet/item rows ("- lunch, $100.00"),
  // recognized CSV rows ("2026-11-03, printer paper, 1240.00"), a plain
  // label+amount row ("Purchase $42.15", "refund -$12.50") with ONLY a
  // trailing sentence period stripped, or natural expense/refund prose
  // carrying a single amount ("I also paid $25.00 for a taxi.",
  // "I received a refund of -$50.00.").
  // #21264 item 2 (buzzygrok): ordinary punctuation must NOT silently drop
  // an amount-bearing owner line — a trailing "." ("$25.00."), an
  // abbreviation period ("St.") and the "was" copula on a bullet are all
  // recognizable. A budget/budgeted line is recognizable non-expense
  // CONTEXT and never an expense row, with or without the "is" verb
  // ("My budget $1,000.00"). A copula restatement ("remember lunch was
  // $100.00.") is context only when it restates an identifiable row's
  // amount; anything else amount-bearing is left to the caller's
  // conservative fallback (it blocks the prose-only total rather than
  // hiding the line). Mirrored in src/lib/buzzy/amounts.ts.
  function expenseCueRe() {
    return /\b(?:paid|pay|pays|spent|spend|cost|costs|bought|buy|purchase|purchased|purchases|charged|refund|refunded|rebate|reimbursed|reimbursement|credit|credited)\b/i;
  }

  // #21289 item 2 (buzzygrok): the budget exclusion is for GENUINE budget
  // PREAMBLES only — "budget"/"budgeted" acting as the allowance SUBJECT,
  // followed by a copula, a colon, a preposition, the amount itself, or the
  // end of the line ("My budget $1,000.00", "My budget is $1,000.00.",
  // "the budget for the trip was $1,000"). A merchant/label modifier
  // ("Budget rental car", "Budget hotel cost $80.00") has a NOUN after
  // "budget", so it is NOT budget context and stays a candidate expense row.
  // "budgeted" is always a budget statement, never a merchant name. Mirrored
  // in src/lib/buzzy/amounts.ts isBudgetContextLine().
  function isBudgetContextLine(line) {
    var t = String(line || "");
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
  // stays context. Mirrored in src/lib/buzzy/amounts.ts.
  function isAmbiguousProseLine(line) {
    var t = String(line || "").trim();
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
  // lines are NOT standalone statements. Mirrored in
  // src/lib/buzzy/amounts.ts isStandaloneExpenseStatement().
  function isStandaloneExpenseStatement(line) {
    var t = String(line || "").trim();
    if (!t) return false;
    var scan = scanSignedMoney(t);
    if (scan.ambiguous || scan.values.length !== 1) return false;
    // #21313 item 2 (buzzygrok): ONLY clear affirmative actual-expense
    // statements qualify — negated, hypothetical, question, summary and
    // discount/rebate lines are ambiguous and never standalone rows.
    if (isAmbiguousProseLine(t)) return false;
    if (/\b(?:make|making|sheet|remember|remind|reminder|note|noted|listed|please|total|subtotal|summary)\b/i.test(t)) return false;
    var bare = t.replace(/\s*[.!?]\s*$/, "");
    if (/[,;]/.test(bare)) return false;
    if (/\.\s+\S/.test(bare) && !/\b(?:St|Ave|Apt|No|etc|vs|Mr|Mrs|Ms|Dr|Jr|Sr)\.\s/i.test(bare)) return false;
    return /^(?:there\s+)?(?:[A-Za-z][A-Za-z0-9 .'()&/-]*\s+)?(?:was|were|is|are)\s+(?:[A-Za-z][A-Za-z0-9 .'()&/-]*\s+)?(?:(?:of|for|at|in|on|only|just|about|around|nearly|approximately|exactly)\s+)?[-\u2212(]?\$?\s?[\d,]+(?:\.\d{1,2})?\s*\)?$/i.test(bare);
  }

  function isIdentifiableExpenseLine(line) {
    var t = String(line || "").trim();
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
      // #21264 item 2: a copula sentence stating a SIGNED refund/credit is
      // still an identifiable row ("The refund was -$50.00."); an unsigned
      // copula clause is a restatement/preamble ("remember lunch was
      // $100.00.") and stays context.
      if (/\b(?:refund|refunded|rebate|reimbursed|reimbursement|credit|credited)\b/i.test(t)) {
        var cScan = scanSignedMoney(t);
        var signed = false;
        for (var ci = 0; ci < cScan.values.length; ci++) {
          if (cScan.values[ci].charAt(0) === "-") signed = true;
        }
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
    var bare = t.replace(/\s*[.!?]\s*$/, "");
    if ((bare.match(/,/g) || []).length >= 2) return true;
    return /^[A-Za-z][A-Za-z0-9 .'()&/-]*\s+[-\u2212(]?\$?\s?[\d,]+(?:\.\d{1,2})?\s*\)?$/.test(bare);
  }

  // #21241 item 2 (buzzygrok): the total the DRAFT itself asserts — the first
  // money figure on a summary row (label starts with "total"/"subtotal" after
  // the bullet/pipe strip), "total" rows preferred over "subtotal" rows. ""
  // when the draft asserts no readable total (no summary row, an ambiguous
  // sign, or an amount-less row): without an assertion there is nothing to
  // pin. Mirrored in src/lib/buzzy/amounts.ts assertedDraftTotal().
  function assertedDraftTotal(draft) {
    var lines = String(draft || "").split(/\r?\n/);
    var fallback = "";
    for (var i = 0; i < lines.length; i++) {
      var label = rowLabel(lines[i]);
      if (!/^(?:sub)?totals?\b/i.test(label)) continue;
      var scan = scanSignedMoney(lines[i]);
      if (scan.ambiguous || !scan.values.length) continue;
      if (/^totals?\b/i.test(label)) return scan.values[0];
      if (!fallback) fallback = scan.values[0];
    }
    return fallback;
  }

  // Sum in exact integer cents of a sheet's own line-item rows, ONLY for rows
  // whose money figures were all supplied by the owner (never assistant-only
  // figures), read WITH their credit signs (#21120 item 2). Requires a total
  // cue in the draft and at least two rows so single slot values or ordinary
  // prose never qualify. Returns integer cents (0 when no computed total
  // qualifies, null when a credit sign is unclear — an unclear sign approves
  // NOTHING instead of guessing a positive sum). Each computed row
  // also spends a DISTINCT owner-stated occurrence, so one stated $42.15 can
  // never validate two $42.15 rows summing to $84.30.
  function computedOwnerRowTotalCents(draft, ownerWords) {
    if (!/\btotal\b/i.test(draft)) return 0;
    var owner = scanSignedMoney(ownerWords);
    if (owner.ambiguous) return null;
    var remaining = {};
    var i;
    for (i = 0; i < owner.values.length; i++) {
      remaining[owner.values[i]] = (remaining[owner.values[i]] || 0) + 1;
    }
    var lines = String(draft).split(/\r?\n/);
    var sum = 0;
    var count = 0;
    for (var l = 0; l < lines.length; l++) {
      var line = lines[l];
      if (!line.trim()) continue;
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;
      // #21241 item 2 (buzzygrok): skip ONLY genuine summary rows — the label
      // itself declares the total. An item row that merely mentions "total"
      // mid-phrase ("- refund deducted from total, -$50.00") is an expense
      // row and keeps its signed amount.
      if (isSummaryTotalLine(line)) continue;
      var scan = scanSignedMoney(line);
      if (scan.ambiguous) return null;
      if (!scan.values.length) continue;
      var need = {};
      for (i = 0; i < scan.values.length; i++) {
        need[scan.values[i]] = (need[scan.values[i]] || 0) + 1;
      }
      var backed = true;
      for (i = 0; i < scan.values.length; i++) {
        if ((remaining[scan.values[i]] || 0) < need[scan.values[i]]) { backed = false; break; }
      }
      if (!backed) continue;
      for (i = 0; i < scan.values.length; i++) {
        remaining[scan.values[i]] -= 1;
      }
      sum += Math.round(Number(scan.values[scan.values.length - 1]) * 100);
      count++;
    }
    if (count >= 2) return sum;
    // #21212 item 3 (buzzygrok): vouch a prose-only total ONLY when every
    // contributing owner row is unambiguous — otherwise compute NOTHING (null)
    // so the stated total stays invented and blocks.
    if (ownerRowsAmbiguous(ownerWords)) return null;
    // #21180 item 1 (buzzygrok): a PROSE-ONLY total. The draft names a total
    // but carries no row lines of its own, so the draft-row sum above stays 0
    // and the stated total reads as invented even when it is the exact sum of
    // the owner's own rows ("Total: $2,500.49" over three owner bullets).
    // Vouch it with the OWNER's rows instead: the same row logic applied to
    // the owner's words — a newline OR a semicolon separates rows, each owner
    // row spends a DISTINCT owner-stated occurrence, total-cue lines and
    // unclear signs are excluded exactly as in the draft rows. Arithmetic on
    // the owner's numbers, never a blanket allow for any figure.
    var oRemaining = {};
    for (i = 0; i < owner.values.length; i++) {
      oRemaining[owner.values[i]] = (oRemaining[owner.values[i]] || 0) + 1;
    }
    var ownerLines = String(ownerWords).split(/[\n;]+/);
    var oSum = 0;
    var oCount = 0;
    for (var ol = 0; ol < ownerLines.length; ol++) {
      var oLine = ownerLines[ol];
      if (!oLine.trim()) continue;
      // #21241 item 2 (buzzygrok): a summary row is skipped ONLY when its own
      // label declares the total; an item row that mentions "total"
      // mid-phrase ("- refund deducted from total, -$50.00") is an expense row.
      if (isSummaryTotalLine(oLine)) continue;
      // #21264 item 2 (buzzygrok): CONSERVATIVE FALLBACK. An amount-bearing
      // owner line that is not a summary row and cannot be confidently
      // classified as an expense/refund row OR recognizable non-expense
      // context (budget line, copula restatement preamble) blocks the
      // prose-only total: compute NOTHING (null) so a stale figure can never
      // pass while the line's amount stays hidden. #21313 item 2: an AMBIGUOUS
      // line (question, negation, hypothetical, summary restatement,
      // discount/rebate subject) blocks EVEN WHEN it carries a copula — the
      // copula exemption only covers clean restatement preambles. Mirrored in
      // src/lib/buzzy/amounts.ts computedOwnerRowTotalCents().
      var oProbe = scanSignedMoney(oLine);
      if (!isIdentifiableExpenseLine(oLine) && oProbe.values.length && !isBudgetContextLine(oLine) && (isAmbiguousProseLine(oLine) || !/\b(?:am|is|was|were|are|be|been|being)\b/i.test(oLine))) {
        return null;
      }
      // #21241 item 2 (buzzygrok): sum IDENTIFIABLE expense rows ONLY —
      // free-form preamble prose ("My budget is $1,000.00.", "remember lunch
      // was $100.00.") states context, not a row, and its figure must not
      // ride into the prose-only total.
      if (!isIdentifiableExpenseLine(oLine)) continue;
      var oScan = scanSignedMoney(oLine);
      if (oScan.ambiguous) return null;
      if (!oScan.values.length) continue;
      var oNeed = {};
      for (i = 0; i < oScan.values.length; i++) {
        oNeed[oScan.values[i]] = (oNeed[oScan.values[i]] || 0) + 1;
      }
      var oBacked = true;
      for (i = 0; i < oScan.values.length; i++) {
        if ((oRemaining[oScan.values[i]] || 0) < oNeed[oScan.values[i]]) { oBacked = false; break; }
      }
      if (!oBacked) continue;
      for (i = 0; i < oScan.values.length; i++) {
        oRemaining[oScan.values[i]] -= 1;
      }
      oSum += Math.round(Number(oScan.values[oScan.values.length - 1]) * 100);
      oCount++;
    }
    return oCount >= 2 ? oSum : 0;
  }

  function displayMoney(num) {
    var n = Number(num);
    if (!Number.isFinite(n)) return String(num);
    var sign = n < 0 ? "-" : "";
    var fixed = Math.abs(n).toFixed(2);
    var parts = fixed.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return sign + "$" + parts[0] + "." + parts[1];
  }

  function moneyList(nums) {
    var out = [];
    for (var i = 0; i < nums.length; i++) out.push(displayMoney(nums[i]));
    return out.join(" and ");
  }

  function factByKey(facts, key) {
    for (var i = 0; i < facts.length; i++) {
      if (facts[i] && facts[i].key === key) return facts[i];
    }
    return null;
  }

  function usable(fact) {
    if (!fact) return false;
    var status = fact.status || "";
    if (status !== "proposed" && status !== "confirmed") return false;
    return String(fact.value || "").trim().length > 0;
  }

  function paperNoun(kind) {
    var k = String(kind || "").toLowerCase();
    if (k === "quote" || k === "invoice" || k === "letter" || k === "notice" || k === "form" || k === "photo") {
      return k;
    }
    return "paper";
  }

  function confirmedBrief(brief) {
    var lines = [];
    var amounts = [];
    var seen = {};
    var list = Array.isArray(brief) ? brief : [];
    for (var i = 0; i < list.length; i++) {
      var line = list[i] || {};
      if (line.status !== "confirmed") continue;
      var value = String(line.value || "").trim();
      if (!value || value === "skipped") continue;
      lines.push(value);
      var nums = moneyTokens(value);
      for (var j = 0; j < nums.length; j++) {
        if (seen[nums[j]]) continue;
        seen[nums[j]] = true;
        amounts.push(nums[j]);
      }
    }
    return { lines: lines, amounts: amounts };
  }

  function mentioned(draft, value) {
    var needle = String(value || "").trim().toLowerCase();
    if (!needle) return false;
    return String(draft || "").toLowerCase().indexOf(needle) !== -1;
  }

  function checkMoney(input) {
    var src = input || {};
    var draft = typeof src.draft === "string" ? src.draft : "";
    var facts = Array.isArray(src.facts) ? src.facts : [];
    var noun = paperNoun(src.kind);
    var items = [];
    var amountFact = factByKey(facts, "amount");
    var dateFact = factByKey(facts, "date");
    var dueFact = factByKey(facts, "due");
    var partiesFact = factByKey(facts, "parties");
    var hasPaper = facts.length > 0;
    var paperAmount = "";
    if (usable(amountFact)) {
      var parsed = moneyTokens(amountFact.value);
      if (parsed.length === 1) paperAmount = parsed[0];
    }
    var ownerEntered = !!(
      paperAmount &&
      amountFact.status === "confirmed" &&
      (amountFact.source === "You corrected this" || amountFact.source === "You added this")
    );
    var place = paperAmount && amountFact.place ? String(amountFact.place) : "";
    var briefInfo = confirmedBrief(src.brief);
    var draftAmounts = moneyTokens(draft);
    // C-04 (room 15576, door c): the amounts the owner typed in their own chat
    // messages in this conversation count as supplied, normalized the same way
    // as draft amounts ($80 and $80.00 are the same number). The caller passes
    // ONLY owner messages — never an assistant turn — so a figure that appears
    // only in a reply still reads as invented and still blocks. Paper facts and
    // the confirmed brief keep working exactly as before; this only ADDS to the
    // supplied set, it never widens the check to warn-not-block.
    var ownerWordsText = typeof src.ownerWords === "string" ? src.ownerWords : "";
    var ownerAmounts = moneyTokens(ownerWordsText, true);
    var matter = hasPaper || draftAmounts.length > 0 || briefInfo.amounts.length > 0;
    if (!matter) return { items: [], blocksApproval: false, draft: draft };

    var supplied = briefInfo.amounts.slice();
    if (paperAmount && supplied.indexOf(paperAmount) === -1) supplied.push(paperAmount);
    for (var o = 0; o < ownerAmounts.length; o++) {
      if (supplied.indexOf(ownerAmounts[o]) === -1) supplied.push(ownerAmounts[o]);
    }
    // Computed sheet total (#21002 item 2): an exact total row equal to the sum
    // of the owner's own rows is arithmetic on their numbers, not an invented
    // price. Derived from draft text + ownerWords only, so it survives reload.
    // #21120 item 2: read with credit signs, one row per DISTINCT owner-stated
    // occurrence; an unclear sign or a duplicated row yields no computed total.
    var computedCents = computedOwnerRowTotalCents(draft, ownerWordsText);
    var computedTotal = computedCents ? (computedCents / 100).toFixed(2) : "";
    if (computedTotal && supplied.indexOf(computedTotal) === -1) supplied.push(computedTotal);
    var computedTotalUsed = !!(computedTotal && ownerAmounts.indexOf(computedTotal) === -1 && draftAmounts.indexOf(computedTotal) !== -1);
    // #21241 item 2 (buzzygrok): the asserted-total pin. When the draft
    // ASSERTS its own total (a summary row) and the owner's identifiable
    // rows compute a DIFFERENT total, the asserted figure is not vouched by
    // the owner having typed it somewhere: "My budget is $1,000.00." plus
    // rows summing to $300.00 must NOT let "Total: $1,000.00" ride the
    // owner-typed path. The pin drops the asserted total from the supplied
    // set so it reads as invented and blocks. A figure the paper or the
    // confirmed brief supplies is an independent vouch and stays. Mirrored
    // in src/lib/buzzy/amounts.ts mentionsInventedAmount().
    var assertedTotal = computedTotal ? assertedDraftTotal(draft) : "";
    if (
      assertedTotal &&
      assertedTotal !== computedTotal &&
      assertedTotal !== paperAmount &&
      briefInfo.amounts.indexOf(assertedTotal) === -1
    ) {
      var pinIdx = supplied.indexOf(assertedTotal);
      if (pinIdx !== -1) supplied.splice(pinIdx, 1);
    }
    var invented = [];
    for (var i = 0; i < draftAmounts.length; i++) {
      if (supplied.indexOf(draftAmounts[i]) === -1) invented.push(draftAmounts[i]);
    }
    var hasPaperAmount = draftAmounts.indexOf(paperAmount) !== -1;
    var droppedPaperAmount = !!(paperAmount && draftAmounts.length > 0 && !hasPaperAmount);

    if (!paperAmount && !draftAmounts.length) {
      items.push({ tone: "blank", text: "No price was on the " + noun + ", so none was written." });
    } else if (!paperAmount && invented.length) {
      items.push({
        tone: "wrong",
        // A chat-born draft has no paper (hasPaper false): say what is actually
        // true instead of blaming a sheet the owner never handed over. The block
        // and the "$X, and nobody supplied that number" verdict are unchanged.
        text: hasPaper
          ? "No price was on the " +
            noun +
            ", so none was written. This draft names " +
            moneyList(invented) +
            ", and nobody supplied that number."
          : "You did not state a price. This draft names " +
            moneyList(invented) +
            ", and nobody supplied that number.",
      });
    } else if (!paperAmount) {
      items.push({
        tone: "match",
        text: computedTotalUsed
          ? "The row amounts are the ones you typed, and the total (" + displayMoney(computedTotal) + ") is their sum."
          : "The amount is the one you typed (" + moneyList(draftAmounts) + ").",
      });
    } else if (invented.length || droppedPaperAmount) {
      var shown = invented.length ? invented : draftAmounts;
      var expected = ownerEntered
        ? "The amount you entered is " + displayMoney(paperAmount) + "."
        : "The " + noun + " you supplied says " + displayMoney(paperAmount) + (place ? " (" + place + ")" : "") + ".";
      items.push({
        tone: "wrong",
        text:
          "This draft says " +
          moneyList(shown) +
          ". " +
          expected +
          " Approval stays closed until the amount matches.",
      });
    } else if (!draftAmounts.length) {
      items.push({ tone: "blank", text: "The amount is blank. Nothing was filled in." });
    } else if (ownerEntered) {
      items.push({
        tone: "match",
        text: "The amount is the one you entered (" + displayMoney(paperAmount) + ").",
      });
    } else if (amountFact.status === "confirmed") {
      items.push({
        tone: "match",
        text: "The amount matches the " + noun + " you supplied." + (place ? " It is from " + place + "." : ""),
      });
    } else {
      items.push({
        tone: "unconfirmed",
        text:
          "The amount matches the " +
          noun +
          " you supplied." +
          (place ? " It is from " + place + "." : "") +
          " You have not accepted that line yet.",
      });
    }

    if (paperAmount && hasPaperAmount && !invented.length && !droppedPaperAmount) {
      var extraOwned = [];
      for (var e = 0; e < draftAmounts.length; e++) {
        if (
          draftAmounts[e] !== paperAmount &&
          (briefInfo.amounts.indexOf(draftAmounts[e]) !== -1 || ownerAmounts.indexOf(draftAmounts[e]) !== -1)
        ) {
          extraOwned.push(draftAmounts[e]);
        }
      }
      if (extraOwned.length) {
        items.push({
          tone: "match",
          text: "Another figure is the one you typed (" + moneyList(extraOwned) + ").",
        });
      }
    }

    if (hasPaper) {
      pushLine(dueFact, "The due date is blank.", "The due date matches the " + noun + " you supplied.");
      pushLine(dateFact, "The date is blank.", "The date matches the " + noun + " you supplied.");
      pushParties();
      pushStrayDates();
    }
    pushCharge();

    return {
      items: items,
      blocksApproval: items.some(function (item) { return item.tone === "wrong"; }),
      draft: draft,
    };

    function pushLine(fact, blankText, matchText) {
      if (!usable(fact) || !mentioned(draft, fact.value)) {
        items.push({ tone: "blank", text: blankText });
        return;
      }
      if (fact.status === "confirmed") {
        items.push({ tone: "match", text: matchText });
        return;
      }
      items.push({ tone: "unconfirmed", text: matchText + " You have not accepted that line yet." });
    }

    function pushParties() {
      if (!usable(partiesFact)) {
        items.push({ tone: "blank", text: "Who it's between is blank." });
        return;
      }
      var value = String(partiesFact.value);
      var names = value.replace(/^from\s+/i, "").split(/\s+to\s+/i);
      var missing = [];
      for (var n = 0; n < names.length; n++) {
        var name = names[n].trim();
        if (name && !mentioned(draft, name)) missing.push(name);
      }
      if (!missing.length) {
        items.push({
          tone: partiesFact.status === "confirmed" ? "match" : "unconfirmed",
          text:
            partiesFact.status === "confirmed"
              ? "The names match what you confirmed."
              : "The names match the " + noun + " you supplied. You have not accepted that line yet.",
        });
        return;
      }
      if (missing.length === names.filter(function (name) { return name.trim(); }).length) {
        items.push({ tone: "blank", text: "Who it's between is blank." });
        return;
      }
      items.push({
        tone: "unconfirmed",
        text: "A name on the " + noun + " is not in this draft (" + missing.join(", ") + "). Nothing was filled in for you.",
      });
    }

    function pushStrayDates() {
      var allowed = [];
      if (usable(dueFact)) allowed.push(String(dueFact.value).toLowerCase());
      if (usable(dateFact)) allowed.push(String(dateFact.value).toLowerCase());
      for (var b = 0; b < briefInfo.lines.length; b++) allowed.push(briefInfo.lines[b].toLowerCase());
      var found = String(draft).match(dateRe()) || [];
      var stray = [];
      for (var d = 0; d < found.length; d++) {
        var token = found[d];
        var low = token.toLowerCase();
        var ok = false;
        for (var a = 0; a < allowed.length; a++) {
          if (allowed[a].indexOf(low) !== -1) ok = true;
        }
        if (!ok && stray.indexOf(token) === -1) stray.push(token);
      }
      if (!stray.length) return;
      items.push({
        tone: "unconfirmed",
        text: "A date in this draft (" + stray.join(", ") + ") could not be confirmed. Nothing was added in its place.",
      });
    }

    function pushCharge() {
      if (!chargeRe().test(draft)) return;
      var paperText = [];
      for (var f = 0; f < facts.length; f++) {
        if (usable(facts[f])) paperText.push(String(facts[f].value));
      }
      if (chargeRe().test(paperText.join("\n"))) return;
      if (chargeRe().test(briefInfo.lines.join("\n"))) return;
      // #21180 item 1: a charge word inside a NEGATED or meta sentence ("No
      // tax or category columns, since you didn't mention any.", "No tax was
      // added") describes the ABSENCE of a charge — it is not a charge the
      // draft adds and must not block. A real line item or claim ("Tax:
      // $50.00", "Late fee: $25", "plus tax") is still caught, and an
      // adversative after the negation resets its governance.
      if (!hasUngovernedChargeMention(draft)) return;
      items.push({
        tone: "wrong",
        text: "No tax, penalty, or fee was on the " + noun + ", so none was written. Approval stays closed while this draft adds one.",
      });
    }
  }

  root.checkMoney = checkMoney;
})(typeof globalThis !== "undefined" ? globalThis : this);
