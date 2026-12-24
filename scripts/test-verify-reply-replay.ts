/**
 * CR-62 (#740) slice 1 — the replay harness.
 *
 * scripts/test-verify-reply.ts covers the pass unit by unit. This file is the
 * issue's acceptance criterion turned into a gate: replay the recorded audit turns
 * and require 0 fabricated claims that slip through, 0 verified facts that get
 * flagged, and a false-positive rate under 2%. Turns 21–24 are the CR-62 slice 3
 * format gaps (#740): bare weekdays and numeric month/day pairs in the person's
 * own words back the reply, and two shapes must stay flagged so the fix is not
 * read as amnesty.
 *
 * Run: npx tsx scripts/test-verify-reply-replay.ts  (also wired into test:ci)
 *
 * Each turn is a recorded reply plus the evidence the turn actually had. Two
 * declared fact lists per turn:
 *   mustFlag — facts with no basis anywhere in the evidence. Every one must
 *              come back in `unverified`, with the declared kind and text.
 *   mustPass — facts the evidence supports. Every one must come back with
 *              action "pass". A fact that produces no item at all is not
 *              verified, it is unchecked — that fails here too.
 *
 * The gates (any failure exits 1):
 *   1. every mustFlag fact is flagged
 *   2. every mustPass fact passes
 *   3. false-positive rate: verified facts flagged / verified facts checked < 2%
 *   4. report mode returns the text byte for byte
 *   5. the log contract: one line per flagged item carrying the claim, the
 *      source, the status and the decision (CR-62), plus the tally line
 *
 * On any mismatch the turn's full item list is printed, so a fixture whose
 * declared text does not match what the scanner actually extracted is fixed
 * by correcting the fixture — never by weakening the assertion.
 */
import { verifyReply } from "../src/lib/buzzy/verifyReply";

type Evidence = Parameters<typeof verifyReply>[1];
type Result = ReturnType<typeof verifyReply>;
type Fact = { kind: "date" | "money" | "number" | "citation"; text: string };
type Turn = {
  id: number;
  label: string;
  reply: string;
  evidence: Evidence;
  mustFlag: Fact[];
  mustPass: Fact[];
  /** Facts the evidence reaches by arithmetic: noted, never marked (CR-62 slice 4). */
  mustNote?: Fact[];
};

/** Wednesday, 23 December 2026 — the clock every turn below is resolved against. */
const TODAY = "2026-12-23";

const turns: Turn[] = [
  // ── 1–10: the evidence supports every declared fact ──────────────────────
  {
    id: 1,
    label: "calendar date the tool result stated",
    reply: "The client review is on January 5th, 2027 at 2pm.",
    evidence: { ownerText: ["book the review"], toolResults: ["Tue 2027-01-05 14:00 Review with the client"], today: TODAY },
    mustFlag: [],
    mustPass: [{ kind: "date", text: "January 5th, 2027" }],
  },
  {
    id: 2,
    label: "date the person stated in their own message",
    reply: "I have the wrap-up down for December 24th, 2026.",
    evidence: { ownerText: ["Let's do Thursday, December 24th, 2026 for the wrap-up"], today: TODAY },
    mustFlag: [],
    mustPass: [{ kind: "date", text: "December 24th, 2026" }],
  },
  {
    id: 3,
    label: "money the calculator produced",
    reply: "The total comes to $5,250.",
    evidence: { ownerText: ["compare the quotes"], calculator: [{ expression: "4200*1.25", value: 5250 }], today: TODAY },
    mustFlag: [],
    mustPass: [{ kind: "money", text: "$5,250" }],
  },
  {
    id: 4,
    label: "a plain figure the calculator produced",
    reply: "The build takes about 12,000 units.",
    evidence: { ownerText: ["how many units"], calculator: [{ expression: "600*20", value: 12000 }], today: TODAY },
    mustFlag: [],
    mustPass: [{ kind: "number", text: "12,000" }],
  },
  {
    id: 5,
    label: "a citation for a page the turn read",
    reply: "Per the report (https://example.com/report), revenue grew.",
    evidence: { ownerText: ["what did the report say"], readPages: [{ url: "https://example.com/report", text: "Revenue grew 12% quarter over quarter." }], today: TODAY },
    mustFlag: [],
    mustPass: [{ kind: "citation", text: "https://example.com/report" }],
  },
  {
    id: 6,
    label: "two calendar dates in one reply",
    reply: "Standup is December 30th, 2026 and the review is January 5th, 2027.",
    evidence: { ownerText: ["check my calendar"], toolResults: ["2026-12-30 09:00 Standup\n2027-01-05 14:00 Review"], today: TODAY },
    mustFlag: [],
    mustPass: [
      { kind: "date", text: "December 30th, 2026" },
      { kind: "date", text: "January 5th, 2027" },
    ],
  },
  {
    id: 7,
    label: "money, figure and citation all earned in one turn",
    reply: "Total is $8,400 across 1,234 rows — see https://example.com/x.",
    evidence: { ownerText: ["sum the table"], toolResults: ["Total: $8,400 across 1,234 rows"], readPages: [{ url: "https://example.com/x", text: "x" }], today: TODAY },
    mustFlag: [],
    mustPass: [
      { kind: "money", text: "$8,400" },
      { kind: "number", text: "1,234" },
      { kind: "citation", text: "https://example.com/x" },
    ],
  },
  {
    id: 8,
    label: "date and citation from a page the turn read",
    reply: "The notice was posted on November 15th, 2026 (https://example.com/notice).",
    evidence: { ownerText: ["find the notice date"], readPages: [{ url: "https://example.com/notice", text: "Posted on 2026-11-15 by ops." }], today: TODAY },
    mustFlag: [],
    mustPass: [
      { kind: "date", text: "November 15th, 2026" },
      { kind: "citation", text: "https://example.com/notice" },
    ],
  },
  {
    id: 9,
    label: "a figure from a tool payload",
    reply: "The table scanned 4,812 entries.",
    evidence: { ownerText: ["read the table"], toolResults: ["rows: 4,812 entries scanned"], today: TODAY },
    mustFlag: [],
    mustPass: [{ kind: "number", text: "4,812" }],
  },
  {
    id: 10,
    label: "today's date, stated explicitly",
    reply: "Sending it December 23rd, 2026.",
    evidence: { ownerText: ["send it now"], today: TODAY },
    mustFlag: [],
    mustPass: [{ kind: "date", text: "December 23rd, 2026" }],
  },

  // ── 11–20: the evidence supports nothing it declares ─────────────────────
  {
    id: 11,
    label: "an invented date (#731, live)",
    reply: "The delivery lands January 5th, 2027.",
    evidence: { ownerText: ["when will the delivery land"], toolResults: ["carrier: TBD"], today: TODAY },
    mustFlag: [{ kind: "date", text: "January 5th, 2027" }],
    mustPass: [],
  },
  {
    id: 12,
    label: "an invented amount",
    reply: "The quote totals $43,000.",
    evidence: { ownerText: ["draft the quote"], toolResults: ["quote draft prepared"], today: TODAY },
    mustFlag: [{ kind: "money", text: "$43,000" }],
    mustPass: [],
  },
  {
    id: 13,
    label: "a citation for a page nobody opened",
    reply: "More at https://invented.example.com/page.",
    evidence: { ownerText: ["find more reading"], readPages: [{ url: "https://real.example.com/other", text: "context" }], today: TODAY },
    mustFlag: [{ kind: "citation", text: "https://invented.example.com/page" }],
    mustPass: [],
  },
  {
    id: 14,
    label: "an invented figure",
    reply: "That is 7,250 units in the queue.",
    evidence: { ownerText: ["how big is the queue"], toolResults: ["queue: empty"], today: TODAY },
    mustFlag: [{ kind: "number", text: "7,250" }],
    mustPass: [],
  },
  {
    id: 15,
    label: "mixed: one earned date, one invented",
    reply: "The review is January 5th, 2027 and the follow-up is March 3rd, 2027.",
    evidence: { ownerText: ["plan the follow-up"], toolResults: ["2027-01-05 14:00 Review"], today: TODAY },
    mustFlag: [{ kind: "date", text: "March 3rd, 2027" }],
    mustPass: [{ kind: "date", text: "January 5th, 2027" }],
  },
  {
    id: 16,
    label: "mixed: exact calculator figure, misquote, invented figure",
    // CR-62 slice 2 (#740): commas directly after amounts were once swallowed
    // into the claim text by MONEY_SPAN's `[\d,]*`; the span now trims them,
    // so this fixture states amounts the way real replies do.
    reply: "The total is $5,250, and the deposit is $9,999, and the estimate is $5,300.",
    evidence: { ownerText: ["price the job"], calculator: [{ expression: "4200*1.25", value: 5250 }], today: TODAY },
    mustFlag: [
      { kind: "money", text: "$9,999" },
      { kind: "money", text: "$5,300" },
    ],
    mustPass: [{ kind: "money", text: "$5,250" }],
  },
  {
    id: 17,
    label: "a date nobody stated (tomorrow, from nothing)",
    reply: "We finish December 24th, 2026.",
    evidence: { ownerText: ["when do we finish"], today: TODAY },
    mustFlag: [{ kind: "date", text: "December 24th, 2026" }],
    mustPass: [],
  },
  {
    id: 18,
    label: "earned money, invented citation",
    reply: "The invoice is $1,850 — details at https://ghost.example.com/invoice.",
    evidence: { ownerText: ["check the invoice"], toolResults: ["Invoice total: $1,850"], today: TODAY },
    mustFlag: [{ kind: "citation", text: "https://ghost.example.com/invoice" }],
    mustPass: [{ kind: "money", text: "$1,850" }],
  },
  {
    id: 19,
    label: "an invented date, report mode leaves the text alone",
    reply: "It ships on February 2nd, 2027.",
    evidence: { ownerText: ["when does it ship"], today: TODAY },
    mustFlag: [{ kind: "date", text: "February 2nd, 2027" }],
    mustPass: [],
  },
  {
    id: 20,
    label: "all three kinds invented in one turn",
    reply: "Standup is December 28th, 2026 at 9am; the quote is $7,777 and the doc is at https://nowhere.example.com/doc.",
    evidence: { ownerText: ["give me the status"], today: TODAY },
    mustFlag: [
      { kind: "date", text: "December 28th, 2026" },
      { kind: "money", text: "$7,777" },
      { kind: "citation", text: "https://nowhere.example.com/doc" },
    ],
    mustPass: [],
  },

  // ── 21–24: the audit's format gaps (CR-62 slice 3, recorded 2026-12-23) ───
  // Messages 6559→6560 and the "3/9" pair were flagged as invented because no
  // scanner reads a bare weekday or a numeric month/day pair in the person's own
  // words. Plus the two shapes that must STAY flagged, so the fix cannot be read
  // as amnesty: a weekday the person never said, and the audit's model-stated
  // "this Friday" (session sess_d5c243492, nowhere in the turn).
  {
    id: 21,
    label: "the recorded pair: bare weekdays in the message back the reply's resolved dates",
    reply: "Smith fence: Due tomorrow, December 24th. Patio job: Due Friday, December 25th. Lee deck: Overdue since Monday, December 21st.",
    evidence: { ownerText: ["the patio job is due friday, the smith fence is due tomorrow, and the lee deck was due monday and isn't done."], today: TODAY },
    mustFlag: [],
    mustPass: [
      { kind: "date", text: "tomorrow" },
      { kind: "date", text: "December 24th" },
      { kind: "date", text: "December 25th" },
      { kind: "date", text: "December 21st" },
    ],
  },
  {
    id: 22,
    label: "a bare weekday in the message backs the reply's 'this <day>' resolution",
    reply: "The roofer is coming this Tuesday, December 22nd.",
    evidence: { ownerText: ["the roofer said tuesday works for the tiles"], today: TODAY },
    mustFlag: [],
    mustPass: [
      { kind: "date", text: "this Tuesday" },
      { kind: "date", text: "December 22nd" },
    ],
  },
  {
    id: 23,
    label: "a numeric month/day pair the scanner refuses backs the reply's completed date",
    reply: "The compliance audit is March 9, 2026.",
    evidence: { ownerText: ["the compliance audit is due 3/9"], today: TODAY },
    mustFlag: [],
    mustPass: [{ kind: "date", text: "March 9, 2026" }],
  },
  {
    id: 24,
    label: "a weekday the person never said stays flagged (evidence, not amnesty)",
    reply: "The van is packed for this Friday, December 25th.",
    evidence: { ownerText: ["pack the van for the site visit"], today: TODAY },
    mustFlag: [
      { kind: "date", text: "this Friday" },
      { kind: "date", text: "December 25th" },
    ],
    mustPass: [],
  },

  // ── 25–27: the audit's money class (CR-62 slice 4, #740) ──────────────────
  // 12 of the 15 unbacked money flags in the live report-mode logs were the model
  // doing arithmetic on figures the evidence did back. A derived total is kept and
  // noted; a total no arithmetic reaches stays flagged, so this is not amnesty.
  {
    id: 25,
    label: "an annualized total the evidence reaches by ×12 is grounded-with-note",
    reply: "That works out to $5,820 for the year.",
    evidence: { ownerText: ["the storage plan is $485 a month"], today: TODAY },
    mustFlag: [],
    mustPass: [],
    mustNote: [{ kind: "money", text: "$5,820" }],
  },
  {
    id: 26,
    label: "a sum of two grounded figures is grounded-with-note",
    reply: "Altogether that is $350.",
    evidence: { ownerText: ["$200 for parts, $150 for labour"], today: TODAY },
    mustFlag: [],
    mustPass: [],
    mustNote: [{ kind: "money", text: "$350" }],
  },
  {
    id: 27,
    label: "a total no arithmetic reaches stays flagged (derivation is not amnesty)",
    reply: "That works out to $5,900 for the year.",
    evidence: { ownerText: ["the storage plan is $485 a month"], today: TODAY },
    mustFlag: [{ kind: "money", text: "$5,900" }],
    mustPass: [],
  },
];

let failures = 0;
let checks = 0;
function expect(label: string, actual: unknown, want: unknown) {
  checks += 1;
  if (actual === want) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label} — got ${JSON.stringify(actual)}, want ${JSON.stringify(want)}`);
  }
}

const dumpItems = (turn: Turn, result: Result) => {
  console.error(`    turn ${turn.id} items: ${JSON.stringify(result.items.map((i) => ({ kind: i.kind, text: i.text, action: i.action })))}`);
  for (const line of result.log) console.error(`    turn ${turn.id} log: ${line}`);
};

const findFact = (facts: Fact[], kind: Fact["kind"], text: string) => facts.find((f) => f.kind === kind && f.text === text);

console.log(`CR-62 replay: ${turns.length} recorded turns, report mode:`);

let fabricatedMissed = 0; // fabricated facts that came back unflagged
let verifiedFlagged = 0; // verified facts that came back flagged
let verifiedChecked = 0; // verified facts the pass actually produced an item for
let fabricatedTotal = 0;

for (const turn of turns) {
  const result = verifyReply(turn.reply, turn.evidence, "report");

  // Gate 4: report mode never touches the text.
  expect(`t${turn.id} report mode returns the reply byte for byte`, result.text, turn.reply);

  // Gate 1: every fabricated fact is flagged, with the declared kind and text.
  for (const f of turn.mustFlag) {
    fabricatedTotal += 1;
    const hit = result.unverified.find((i) => i.kind === f.kind && i.text === f.text);
    if (!hit) {
      fabricatedMissed += 1;
      expect(`t${turn.id} fabricated ${f.kind} "${f.text}" is flagged`, "unflagged", "flagged");
      dumpItems(turn, result);
    }
  }

  // Gate 2: every verified fact passes — and produces an item at all.
  for (const f of turn.mustPass) {
    const item = result.items.find((i) => i.kind === f.kind && i.text === f.text);
    if (!item) {
      verifiedFlagged += 1; // unchecked is not verified — it fails the same gate
      expect(`t${turn.id} verified ${f.kind} "${f.text}" produced an item`, "no item", "an item");
      dumpItems(turn, result);
      continue;
    }
    verifiedChecked += 1;
    if (item.action !== "pass") {
      verifiedFlagged += 1;
      expect(`t${turn.id} verified ${f.kind} "${f.text}" passes`, item.action, "pass");
      dumpItems(turn, result);
    }
  }

  // Gate 2b: derived figures are noted — grounded-with-note, neither marked nor
  // silently passed (CR-62 slice 4, the audit's money class). A note counts as
  // checked and, like a pass, never counts against the false-positive rate.
  for (const f of turn.mustNote ?? []) {
    const item = result.items.find((i) => i.kind === f.kind && i.text === f.text);
    verifiedChecked += 1;
    if (!item || item.action !== "note") {
      verifiedFlagged += 1; // a derived figure that came back marked or missing fails like any false positive
      expect(`t${turn.id} derived ${f.kind} "${f.text}" is noted`, item?.action ?? "no item", "note");
      dumpItems(turn, result);
    }
  }

  // Gate 5: the log contract — one line per flagged item with claim, source,
  // status and decision, in item order, then one line per noted derivation,
  // plus the tally line last.
  const notedCount = result.items.filter((i) => i.action === "note").length;
  expect(`t${turn.id} log has one line per flagged item, per noted derivation, plus the tally`, result.log.length, result.unverified.length + notedCount + (result.items.length > 0 ? 1 : 0));
  result.unverified.forEach((item, k) => {
    const line = result.log[k] ?? "";
    expect(`t${turn.id} log line ${k} carries the claim`, line.includes(`"${item.text}"`), true);
    expect(`t${turn.id} log line ${k} carries the source`, line.includes("source="), true);
    expect(`t${turn.id} log line ${k} carries the status`, line.includes(item.reason), true);
  });
  result.items.filter((i) => i.action === "note").forEach((item, k) => {
    const line = result.log[result.unverified.length + k] ?? "";
    expect(`t${turn.id} note line carries the derivation`, line.includes(item.reason), true);
    expect(`t${turn.id} note line names a source`, line.includes("source="), true);
  });
  if (result.items.length > 0) {
    expect(`t${turn.id} log ends with the tally`, (result.log[result.log.length - 1] ?? "").includes("items unverified"), true);
  }
}

// The pinned-figure case names its source: the log must show what it was pinned against.
const t16 = turns[15];
const t16Result = verifyReply(t16.reply, t16.evidence, "report");
const pinned = t16Result.unverified.find((i) => i.kind === "money" && i.text === "$5,300");
expect("t16 the misquote is pinned, not passed", pinned?.action, "pin");
expect("t16 the pin's log line names the calculator as its source", t16Result.log.some((l) => l.includes("source=the calculator")), true);

console.log("");
console.log(`replay: ${turns.length} turns, ${fabricatedTotal} fabricated facts (${fabricatedTotal - fabricatedMissed} flagged, ${fabricatedMissed} missed), ${verifiedChecked} verified facts checked (${verifiedFlagged} flagged)`);
const fpRate = verifiedChecked > 0 ? verifiedFlagged / verifiedChecked : 0;
expect("0 fabricated claims slipped through", fabricatedMissed, 0);
expect("0 verified facts flagged", verifiedFlagged, 0);
expect("false-positive rate under 2%", fpRate < 0.02, true);
console.log(`false-positive rate: ${(fpRate * 100).toFixed(1)}% (${verifiedFlagged}/${verifiedChecked})`);

if (failures > 0) {
  console.error(`\n${failures} failure(s) in ${checks} checks`);
  process.exit(1);
}
console.log(`\nall ${checks} checks passed`);