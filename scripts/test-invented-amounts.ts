/**
 * C-04 live-QA follow-up — defect 3 (room 16005/16043): the invented-amount
 * guard compares money VALUES (cents), never digit substrings.
 *
 * The old mentionsInventedAmount in server.ts reduced the draft's "$80.00" to
 * the digit string "8000" and asked whether the owner's digits ("80")
 * contained it — they cannot, so a draft restating the owner's own number
 * read as invented: the banner warned "a dollar amount you didn't mention"
 * while the money check on the SAME banner credited it ("the amount is the
 * one you typed"). The guard now lives in src/lib/buzzy/amounts.ts and parses
 * both sides with the SAME token shape money-check.js uses on the client, so
 * the warning and the money check give the same verdict on every draft.
 *
 * run: npx tsx scripts/test-invented-amounts.ts
 */
import { readFileSync } from "node:fs";
import { mentionsInventedAmount, moneyTokenValues } from "../src/lib/buzzy/amounts";
import { checkMoney } from "../src/lib/buzzy/money";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const src = (p: string) => readFileSync(p, "utf8");

/** The client's money check with only the owner's words in play — the exact
 *  slice the banner warning competes with (paper facts and the confirmed brief
 *  add MORE supplied amounts, never fewer, so ownerWords-only agreement is the
 *  hard pair). */
function moneyCheckBlocks(draft: string, ownerWords: string): boolean {
  return checkMoney({ draft, facts: [], brief: [], kind: "", ownerWords }).blocksApproval;
}

function main() {
  // ── 1. the ruling's three amount pairs (room 16043, condition 3) ─────────
  check("$80 and $80.00 agree (the live repro)", !mentionsInventedAmount("Please pay $80.00.", "it's $80 and it was due last Friday"), "flagged as invented");
  check("$80 and $800 do not agree", mentionsInventedAmount("Please pay $800.", "it's $80 and it was due last Friday"), "credited");
  check("$1,200.00 matches $1200", !mentionsInventedAmount("The balance is $1,200.00.", "the invoice is for $1200"), "flagged as invented");

  // ── 2. whole-value discipline (a "$5" inside "$15" is not $5) ────────────
  check("$5 inside $15 is still not $5", mentionsInventedAmount("Please pay $5.", "the total was $15"), "credited");
  check("a genuinely invented number still warns", mentionsInventedAmount("The balance due is $120.00.", "it's $80 and it was due last Friday"), "credited");
  check("an amount only an assistant said still warns", mentionsInventedAmount("Please pay $80.00.", "hello"), "credited");
  check("a draft with no money token never warns", !mentionsInventedAmount("Here is the letter you asked for.", "it's $80"), "flagged as invented");
  check("a bare 2-decimal figure counts on both sides", !mentionsInventedAmount("The total is 1,234.56.", "you told me 1,234.56 over the phone"), "flagged as invented");

  // ── 3. the normalisation money-check.js already uses ────────────────────
  check("moneyTokenValues normalises $80 to 80.00", moneyTokenValues("it's $80").includes("80.00"), JSON.stringify(moneyTokenValues("it's $80")));
  check("moneyTokenValues normalises $1,200.00 to 1200.00", moneyTokenValues("$1,200.00").includes("1200.00"), JSON.stringify(moneyTokenValues("$1,200.00")));
  check("moneyTokenValues dedupes the same value", moneyTokenValues("$80 $80.00").length === 1, JSON.stringify(moneyTokenValues("$80 $80.00")));
  check("moneyTokenValues ignores bare integers (no decimals, no $)", moneyTokenValues("invoice 1042 was due").length === 0, JSON.stringify(moneyTokenValues("invoice 1042 was due")));

  // ── 4. the warning and the money check agree on every draft ─────────────
  // Same token shape on both sides is what makes this hold; this is the pair
  // the ruling asks for as one test case ("the banner warning and the money
  // check must give the same verdict on every draft").
  const corpus: Array<[string, string]> = [
    ["Please pay $80.00.", "it's $80 and it was due last Friday"],
    ["Please pay $800.", "it's $80 and it was due last Friday"],
    ["The balance is $1,200.00.", "the invoice is for $1200"],
    ["Please pay $5.", "the total was $15"],
    ["The balance due is $120.00.", "it's $80 and it was due last Friday"],
    ["Please pay $80.00.", "hello"],
    ["The total is 1,234.56.", "you told me 1,234.56 over the phone"],
    ["Here is the letter you asked for.", "it's $80"],
    ["Please pay $30 plus the $45 insurance.", "the insurance is $45 and the fee is $30"],
    ["A 5 day rental at $45 per day plus a $30 fee.", "5 days at $45 a day plus $30 once"],
  ];
  let agree = true;
  let disagree = "";
  for (const [draft, owner] of corpus) {
    const warn = mentionsInventedAmount(draft, owner);
    const blocks = moneyCheckBlocks(draft, owner);
    if (warn !== blocks) {
      agree = false;
      disagree += ` [warn=${warn} blocks=${blocks} draft="${draft}" owner="${owner}"]`;
    }
  }
  check("the banner warning and the money check give the same verdict on every draft", agree, disagree);

  // Word/USD currency amounts (#20623): owner words supply them, bare numbers do not.
  const wordCorpus: Array<[string, string, boolean]> = [
    ["Please pay $380.00 for invoice 1042.", "Write a polite payment reminder to a customer 30 days late on invoice 1042 for 380 dollars", false],
    ["Please pay $380.00 for invoice 1042.", "Invoice 1042 — 380 USD", false],
    ["Please pay $380.00 for invoice 1042.", "Write a payment reminder on invoice 1042, 30 days late", true],
    ["Please pay $1042.00 for the invoice.", "Invoice 1042 is 30 days late", true],
    ["Please pay $30.00 late fee note.", "30 days late on invoice 1042", true],
    ["Please pay $400.00.", "380 dollars", true],
    ["Please pay $380.00.", "", true],
  ];
  for (const [draft, owner, shouldBlock] of wordCorpus) {
    const warn = mentionsInventedAmount(draft, owner);
    const blocks = moneyCheckBlocks(draft, owner);
    check(`word/USD case draft=${JSON.stringify(draft)} owner=${JSON.stringify(owner)} blocks=${shouldBlock}`,
      warn === shouldBlock && blocks === shouldBlock, `warn=${warn} blocks=${blocks}`);
  }

  // ── 5. the server has ONE definition, the shared module ──────────────────
  const serverSrc = src("src/lib/buzzy/server.ts");
  check("server.ts imports the guard from ./amounts", /import \{ mentionsInventedAmount \} from "\.\/amounts";/.test(serverSrc), "the import is missing");
  check("server.ts keeps no digit-substring copy of the guard", !/function mentionsInventedAmount/.test(serverSrc), "a local definition survived");
  check("the banner warning judges the body the banner shows (renderedDocText ?? cleanReply)", /mentionsInventedAmount\(renderedDocText \?\? cleanReply, ownerText\)/.test(serverSrc), "the warning does not read the banner body");
  const callSites = serverSrc.split("mentionsInventedAmount(").length - 1;
  check("every call site goes through the shared guard", callSites >= 5, `found ${callSites} call sites`);

  // ── result ───────────────────────────────────────────────────────────────
  console.log(failures === 0 ? "\ninvented-amounts: all checks passed" : `\ninvented-amounts: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
