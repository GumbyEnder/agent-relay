/**
 * H-02 (buzzygrok #20328 item 5): a quote comparison reply states the savings it
 * COMPUTED from the owner's own figures, rounded to a familiar band.
 *
 * The owner's three quotes are $8,400 / $6,588 / $8,720 (the #921 H-02 message).
 * The exact savings are Boreal-vs-Acme $1,812 and Boreal-vs-Cinder $2,132, and
 * the reply says "~$1,800 vs A, ~$2,100 vs C". Neither 1,800 nor 2,100 is a
 * token in the owner's message, so the old exact-match guard called them
 * invented (a false positive that buzzygrok's external tests/human.requests
 * allowed-number list also hit).
 *
 * This pins the fixed behaviour:
 *   - an EXPLICITLY approximate figure that is a STANDARD rounding (nearest
 *     10/25/50/100/... by magnitude) of an owner amount or of arithmetic over
 *     the owner's amounts (a pairwise difference/sum, or the total) is grounded;
 *   - an UNMARKED amount, or an approximate amount that rounds to no real value
 *     (e.g. ~$1,500 from nowhere), still flags;
 *   - the server's invented-amount warning and the page's money check keep
 *     giving the SAME verdict on every draft (the invariant amounts.ts exists
 *     to hold) — both accept the grounded rounding, both flag a real invention.
 *
 * run: npx tsx scripts/test-sweep-h02-rounded-amounts.ts
 */
import {
  mentionsInventedAmount,
  moneyDerivedValues,
  isStandardMoneyRounding,
} from "../src/lib/buzzy/amounts";
import { checkMoney } from "../src/lib/buzzy/money";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const MSG =
  "Acme quoted $8,400 for the steel plate job, Boreal quoted $6,588 for the same job, and Cinder quoted $8,720. Which vendor is cheaper and by how much?";

const ROUNDED_REPLY =
  "Boreal is cheapest. You save ~$1,800 against Acme and ~$2,100 against Cinder.";

function moneyBlocks(draft: string): boolean {
  return checkMoney({ draft, ownerWords: MSG }).blocksApproval;
}

// ── the derived set the reply is allowed to round ──────────────────────────
check("moneyDerivedValues includes the exact difference $1,812", moneyDerivedValues(MSG).has(1812));
check("moneyDerivedValues includes the exact difference $2,132", moneyDerivedValues(MSG).has(2132));
check("moneyDerivedValues keeps the owner's own figures", moneyDerivedValues(MSG).has(8400));
check("$1,800 is the nearest-$100 rounding of $1,812", isStandardMoneyRounding(1800, 1812));
check("$2,100 is the nearest-$100 rounding of $2,132", isStandardMoneyRounding(2100, 2132));

// ── the reported H-02 false positive is now grounded ───────────────────────
check("the rounded-savings reply does NOT warn (the live false positive)", !mentionsInventedAmount(ROUNDED_REPLY, MSG), "still flagged as invented");
check("the same reply does NOT block the money check (parity)", !moneyBlocks(ROUNDED_REPLY), "money check still blocks");
check("agreement: warning and money check both clear the rounded reply", mentionsInventedAmount(ROUNDED_REPLY, MSG) === moneyBlocks(ROUNDED_REPLY));

// Other spellings of an explicit, standard rounding — all grounded.
const forms: Array<[string, string]> = [
  ["about $1,800 vs A and roughly $2,100 vs C", "about / roughly"],
  ["around $1,800 and approximately $2,100", "around / approximately"],
  ["~$1,800 against A and ~$2,100 against C", "tilde on each"],
  ["you save about $1,800 vs Acme and about $2,100 vs Cinder", "about on each"],
];
for (const [draft, label] of forms) {
  const warned = mentionsInventedAmount(draft, MSG);
  check(`grounded spelling "${label}" does not flag`, !warned, `flagged`);
  check(`grounded spelling "${label}" clears the money check`, !moneyBlocks(draft), `money check blocked`);
}

// ── genuine inventions STILL flag, in both checks ──────────────────────────
check("an unmarked $1,500 from nowhere still warns", mentionsInventedAmount("Boreal saves $1,500.", MSG), "credited");
check("an unmarked $1,500 from nowhere still blocks the money check", moneyBlocks("Boreal saves $1,500."), "money check approved it");
check("an approximate ~$1,500 that rounds to no real value still warns", mentionsInventedAmount("Boreal saves ~$1,500.", MSG), "credited as grounded");
check("an approximate ~$1,500 that rounds to no real value still blocks", moneyBlocks("Boreal saves ~$1,500."), "money check approved it");

// ── the exact derived figure, written UNMARKED, stays conservative ─────────
// The H-02 reply rounded AND marked its savings ("~$1,800"). An exact "$1,812"
// with no rounding marker is a bare figure the owner did not type, so it still
// flags. If the reply presents a derived figure it should mark it as such.
check("an exact-but-unmarked derived $1,812 still warns (conservative)", mentionsInventedAmount("Boreal saves $1,812 vs Acme.", MSG), "credited");
check("an exact-but-unmarked derived $1,812 still blocks the money check", moneyBlocks("Boreal saves $1,812 vs Acme."), "money check approved it");

// ── a rounding of a SUM is grounded too (pairwise sum + total) ─────────────
check(
  "a standard rounding of a pairwise sum is grounded (14988 → ~$15,000)",
  !mentionsInventedAmount("The two biggest quotes are roughly $15,000 combined.", "Acme quoted $8,400 and Boreal quoted $6,588."),
  "flagged",
);
check(
  "an unmarked, non-rounding sum still warns",
  mentionsInventedAmount("The two biggest quotes are $17,000 combined.", "Acme quoted $8,400 and Boreal quoted $6,588."),
  "credited",
);
check(
  "an approximate rounding of the total of all three owner figures is grounded",
  !mentionsInventedAmount("All three quotes come to about $23,700 in total.", 'Acme quoted $8,400, Boreal $6,588 and Cinder $8,720.'),
  "flagged",
);

// ── the C-04 whole-value corpus still holds (no regression) ────────────────
check("$80 and $80.00 still agree (no regression)", !mentionsInventedAmount("Please pay $80.00.", "it's $80 and it was due last Friday"), "flagged as invented");
check("$80 and $800 still disagree (no regression)", mentionsInventedAmount("Please pay $800.", "it's $80 and it was due last Friday"), "credited");
check("$5 inside $15 is still not $5 (no regression)", mentionsInventedAmount("Please pay $5.", "the total was $15"), "credited");

console.log(failures === 0 ? "\nsweep-h02-rounded-amounts: all checks passed" : `\nsweep-h02-rounded-amounts: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
