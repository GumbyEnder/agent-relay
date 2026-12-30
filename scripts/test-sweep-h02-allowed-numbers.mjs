/**
 * H-02 (buzzygrok #20328 item 5 / #20332): pure unit test of the number-allowance
 * helper that decides which dollar figures a grounded reply may state.
 *
 * The reported false positive: the owner sent three vendor quotes ($8,400 /
 * $6,588 / $8,720); the reply computed the savings ($1,812 and $2,132) and
 * presented them as rounded figures ("~$1,800 vs A, ~$2,100 vs C"). The old
 * exact-token allow-list flagged $1,800 and $2,100 as invented numbers even
 * though they are standard roundings of already-allowed derived values.
 *
 * The allowance derivation (src/lib/buzzy/amounts.ts) now accepts an
 * explicitly-approximate figure when it is a standard rounding (nearest
 * 10/25/50/100/... band by magnitude) of an owner amount OR of simple
 * arithmetic over the owner's amounts (pairwise difference/sum, or total),
 * while genuinely fabricated numbers still flag.
 *
 * This file pins the PURE helpers deterministically — no network, no model,
 * no money spent. It is auto-picked up by scripts/run-sweep-tests.mjs
 * (no package.json edit needed).
 *
 * run: node scripts/test-sweep-h02-allowed-numbers.mjs
 *   (node >= 23.6 strips the TS types of the imported module natively;
 *    on older node use: npx tsx scripts/test-sweep-h02-allowed-numbers.mjs)
 */
import { fileURLToPath } from "node:url";

// Native type stripping needs node >= 22.18 / 23.6; on older node, re-exec
// through tsx so run-sweep-tests.mjs (plain `node file.mjs`) keeps working.
let amounts;
try {
  amounts = await import("../src/lib/buzzy/amounts.ts");
} catch {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync("npx", ["tsx", fileURLToPath(import.meta.url)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
const { mentionsInventedAmount, moneyDerivedValues, isStandardMoneyRounding } = amounts;

let failures = 0;
function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

// The owner's three vendor quotes (#921 H-02 message).
const MSG =
  "Acme quoted $8,400 for the steel plate job, Boreal quoted $6,588 for the same job, and Cinder quoted $8,720. Which vendor is cheaper and by how much?";

// ── the derived allow-set: exact values before rounding ────────────────────
const derived = moneyDerivedValues(MSG);
check("derived set includes owner figure $8,400", derived.has(8400));
check("derived set includes owner figure $6,588", derived.has(6588));
check("derived set includes owner figure $8,720", derived.has(8720));
check(
  "derived set includes the exact savings $1,812 ($8,400 − $6,588)",
  derived.has(1812),
  `got ${JSON.stringify([...derived].sort((a, b) => a - b))}`,
);
check(
  "derived set includes the exact savings $2,132 ($8,720 − $6,588)",
  derived.has(2132),
  `got ${JSON.stringify([...derived].sort((a, b) => a - b))}`,
);

// ── rounding helper: the rounded forms of those derived values ─────────────
check("$1,800 is the nearest-$100 rounding of $1,812", isStandardMoneyRounding(1800, 1812));
check("$2,100 is the nearest-$100 rounding of $2,132", isStandardMoneyRounding(2100, 2132));
check("exact value always rounds to itself", isStandardMoneyRounding(1812, 1812));
check("$1,810 is the nearest-$10 rounding of $1,812", isStandardMoneyRounding(1810, 1812));
check("$2,150 is the nearest-$50 rounding of $2,132", isStandardMoneyRounding(2150, 2132));
check("$1,750 is NOT a nearest-$50 rounding of $1,812 (that would be truncation)", !isStandardMoneyRounding(1750, 1812));

// Negative rounding assertions — near misses must NOT count.
check("$1,850 is not a standard rounding of $1,812", !isStandardMoneyRounding(1850, 1812));
check("$1,950 is not a standard rounding of $1,812 or $2,132", !isStandardMoneyRounding(1950, 1812) && !isStandardMoneyRounding(1950, 2132));
check("$1,950 is not a standard rounding of the $8,400 quote", !isStandardMoneyRounding(1950, 8400));

// ── end-to-end allowance: the actual H-02 reply is grounded ────────────────
const ROUNDED_REPLY =
  "Boreal is cheapest. You save ~$1,800 against Acme and ~$2,100 against Cinder.";
check(
  "the rounded-savings reply (~$1,800 / ~$2,100) is NOT flagged as invented",
  !mentionsInventedAmount(ROUNDED_REPLY, MSG),
  "H-02 false positive still present",
);
check(
  "an UNMARKED exact derived figure $1,812 still flags (conservative: only ~-marked roundings are relaxed)",
  mentionsInventedAmount("You save $1,812 against Acme.", MSG),
  "conservative flag lost",
);
check(
  "grounded spelling 'about $1,800' is allowed too",
  !mentionsInventedAmount("You save about $1,800 against Acme.", MSG),
);
check(
  "the owner's own figures restated never flag",
  !mentionsInventedAmount("Acme is $8,400, Boreal is $6,588 and Cinder is $8,720.", MSG),
);

// ── genuinely fabricated numbers must STILL flag ───────────────────────────
check(
  "an unrelated $9,999 still flags",
  mentionsInventedAmount("Total comes to $9,999.", MSG),
  "fabricated number was allowed",
);
check(
  "an approximate ~$9,999 that rounds to no owner/derived value still flags",
  mentionsInventedAmount("Total comes to ~$9,999.", MSG),
  "fabricated approximate number was allowed",
);
check(
  "~$1,950 (near a derived value but outside the rounding bands) still flags",
  mentionsInventedAmount("You save ~$1,950 against Acme.", MSG),
  "off-band rounding was allowed",
);
check(
  "an unmarked $1,800 (not explicitly approximate) still flags — conservative",
  mentionsInventedAmount("You save $1,800 against Acme.", MSG),
  "unmarked rounding was allowed",
);
check(
  "an unmarked, non-rounding $1,500 from nowhere still flags",
  mentionsInventedAmount("The fee is $1,500.", MSG),
  "fabricated unmarked number was allowed",
);
check(
  "~$5,000 IS allowed: a standard band rounding of the owner's own $6,588",
  !mentionsInventedAmount("You save ~$5,000.", MSG),
  "legit band rounding was flagged",
);

console.log(
  failures === 0
    ? "\nsweep-h02-allowed-numbers: all checks passed"
    : `\nsweep-h02-allowed-numbers: ${failures} failed`,
);
process.exit(failures === 0 ? 0 : 1);