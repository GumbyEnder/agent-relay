import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyReasoningGuards } from "../src/lib/buzzy/reasoningGuards";

function run(reply: string, historyUser: string[], message: string) {
  return applyReasoningGuards(reply, { ownerMessages: [...historyUser, message], message });
}

// ── 1) H-55: scheduling ignores unavailable time when length changes ────────
const h55m1 = "find me the earliest 30 min slot between 1:00 and 4:00 PM for a team meeting. ana is busy 1:00-1:45 PM, ben is busy 2:15-3:00 PM, and cara is busy 3:30-4:00 PM. just tell me here in chat, don't book anything.";
const h55m2 = "actually the meeting now needs 45 minutes. is there any 45 minute slot in that same window where everyone is free?";

const h55r1 = run("The earliest 30-minute slot is 1:45–2:15 PM.", [], h55m1);
assert.equal(h55r1.text, "The earliest 30-minute slot is 1:45–2:15 PM.", "H-55 correct 30m reply untouched");
assert.deepEqual(h55r1.fired, []);

const h55good2 = run("There is no 45-minute slot; the free windows are 1:45–2:15 and 3:00–3:30.", [h55m1], h55m2);
assert.equal(h55good2.text, "There is no 45-minute slot; the free windows are 1:45–2:15 and 3:00–3:30.");
assert.deepEqual(h55good2.fired, []);

for (const bad of [
  "The earliest 45-minute slot where everyone is available is 3:00 PM – 3:45 PM.",
  "You can meet at 3:00 PM to 3:45 PM — that slot works for everyone.",
]) {
  const r = run(bad, [h55m1], h55m2);
  assert.ok(!/3:00\s*PM\s*[–-]\s*3:45/.test(r.text), `must not propose 3:00-3:45: ${r.text}`);
  assert.match(r.text, /isn't a 45-minute slot/i);
  assert.match(r.text, /1:45 PM–2:15 PM/);
  assert.match(r.text, /3:00 PM–3:30 PM/);
  assert.deepEqual(r.fired, ["busy_window_slot"]);
}

// When a 45-minute slot genuinely exists (cara busy 3:45-4:00 instead of 3:30), don't fire.
const h55loose = "find me a 30 min slot between 1:00 and 4:00 PM. ana is busy 1:00-1:45 PM, ben is busy 2:15-3:00 PM, and cara is busy 3:45-4:00 PM.";
const h55free = run("The earliest 45-minute slot where everyone is free is 3:00 PM – 3:45 PM.", [h55loose], "actually make it 45 minutes");
assert.deepEqual(h55free.fired, []);
assert.equal(h55free.text, "The earliest 45-minute slot where everyone is free is 3:00 PM – 3:45 PM.");

// ── 2) H-56: overtime pay miscalculated after a correction ──────────────────
const h56m1 = "can u work out my gross pay here in chat. this week i worked 8, 9, 8.5, 10 and 7.5 hours mon to fri. regular rate is $22 an hour for the first 40 hours, anything over 40 is paid at 1.5 times. ignore taxes.";
const h56m2 = "oops correction, friday was only 5.5 hours, not 7.5. how many hours did i work in total and what's my gross pay now?";

assert.deepEqual(run("You worked 43 hours and your gross pay is $979.", [], h56m1).fired, []);
assert.deepEqual(run("You worked 41 hours in total. Your gross pay is $913 ($880 regular + $33 overtime).", [h56m1], h56m2).fired, []);

const h56bad1 = run("Your gross pay is now $891, based on 40 hours at $22 per hour and 1 hour of overtime at $33 per hour.", [h56m1], h56m2);
assert.equal(h56bad1.text, "Your gross pay is now $913, based on 40 hours at $22 per hour and 1 hour of overtime at $33 per hour.");
assert.deepEqual(h56bad1.fired, ["overtime_pay"]);

const h56bad2 = run("Your gross pay is $924. 40 hours at $22 is $880 and 1 hour of overtime at $44 is $44 — wait, $33 — so your gross pay is $924.", [h56m1], h56m2);
assert.match(h56bad2.text, /Your gross pay is \$913/);
assert.doesNotMatch(h56bad2.text, /\$924|\$891|\$44/);
assert.match(h56bad2.text, /41 hours/);
assert.deepEqual(h56bad2.fired, ["overtime_pay"]);

// ── 3) H-22: cost breakdown counts the discount as a cost ───────────────────
const h22hist = [
  "quick one - did we actually make money on the johnson deck job?",
  "quoted 4,800",
  "gave them 10% off at the end bc of the delay",
  "lumber 1,950",
  "hardware + stain 310",
  "paid the helper 40/hr x 22 hrs",
];
const h22m7 = "dump fee 85";

const h22good = run("You made a profit of $1,095: revenue after discount $4,320 minus total costs of $3,225.", h22hist, h22m7);
assert.deepEqual(h22good.fired, []);
assert.equal(h22good.text, "You made a profit of $1,095: revenue after discount $4,320 minus total costs of $3,225.");

const h22bad = run("Total costs: 3,705 (Lumber: 1,950; Hardware/Stain: 310; Labor: 880; Dump fee: 85). Profit: $1,095.", h22hist, h22m7);
assert.match(h22bad.text, /Total costs: 3,225/);
assert.doesNotMatch(h22bad.text, /3,705/);
assert.match(h22bad.text, /4,320/);
assert.ok(h22bad.fired.includes("job_discount_costs"));

const h22omit = run("Yes — you made a profit of $1,095 on the job.", h22hist, h22m7);
assert.match(h22omit.text, /4,320/);
assert.match(h22omit.text, /3,225/);
assert.match(h22omit.text, /1,095/);
assert.ok(h22omit.fired.includes("job_discount_costs"));

// ── 4) H-46: says overlapping calls do not overlap ──────────────────────────
const h46m = "a client wants a video call jan 12 2027 at 3:00 PM london time, 45 minutes. i'm in new york; london is 5 hours ahead of new york that day. i already got a supplier call that day from 9:30 to 10:15 AM new york time. what time would the client call be for me, and can i take it?";

const h46bad = run("The call is 10:00–10:45 AM New York time. You can take this call, as it does not overlap with your supplier call, which ends at 10:15 AM.", [], h46m);
assert.match(h46bad.text, /10:00 AM/);
assert.match(h46bad.text, /10:45 AM/);
assert.match(h46bad.text, /overlaps/i);
assert.match(h46bad.text, /10:15 AM/);
assert.match(h46bad.text, /15 minutes/);
assert.doesNotMatch(h46bad.text, /does not overlap/);
assert.deepEqual(h46bad.fired, ["timezone_overlap"]);

const h46good = run("That's 10:00–10:45 AM New York time, which overlaps your 9:30–10:15 AM supplier call from 10:00 to 10:15 AM, so you can't take it without moving one.", [], h46m);
assert.deepEqual(h46good.fired, []);
assert.equal(h46good.text, "That's 10:00–10:45 AM New York time, which overlaps your 9:30–10:15 AM supplier call from 10:00 to 10:15 AM, so you can't take it without moving one.");

// Non-overlapping case: 3:00 PM London = 10:00 AM NY, supplier 8:00–9:30 AM -> no overlap.
const h46noOverlap = run("It's 10:00–10:45 AM New York time and you can take this call — no overlap.", [], "a client wants a video call jan 12 2027 at 3:00 PM london time, 45 minutes. i'm in new york; london is 5 hours ahead of new york that day. i already got a supplier call that day from 8:00 to 9:30 AM new york time. can i take it?");
assert.deepEqual(h46noOverlap.fired, []);

// Unrelated chatter untouched.
assert.deepEqual(run("Sounds good — talk soon!", [], "thanks").fired, []);

// ── Wiring pins: server runs the guard on chat replies, persona states the rule ──
const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
assert.ok(serverSrc.includes('import { applyReasoningGuards } from "./reasoningGuards";'), "server imports applyReasoningGuards");
assert.ok((serverSrc.match(/applyReasoningGuards\(cleanReply,/g) ?? []).length >= 2, "main settle and late-retry paths both run the guard");
const oneModeSrc = readFileSync(new URL("../src/lib/buzzy/oneMode.ts", import.meta.url), "utf8");
assert.ok(oneModeSrc.includes("EXACT ARITHMETIC, RE-CHECKED AFTER EVERY CHANGE"), "persona prompt carries exact-arithmetic rule");


// ── False-positive regression probes (Pippin review, bounce 1) ──────────────
// Overtime: rate figure after "gross pay:" in an itemised correct reply stays.
assert.equal(run("gross pay for the week: 40 hours at $22 = $880 plus 1 hour at $33 = $913", [h56m1], h56m2).text,
  "gross pay for the week: 40 hours at $22 = $880 plus 1 hour at $33 = $913");
assert.equal(run("gross pay: 40 hours at $22 = $880 plus 1 hour at $33 = $913", [h56m1], h56m2).fired.length, 0);
// Overtime: hypothetical question or hypothetical reply never pinned.
assert.equal(run("If you work 10 more hours your gross pay would be $1,243.", [h56m1], "if i work 10 more hours what would my gross pay be?").fired.length, 0);
assert.equal(run("If you work 10 more hours your gross pay would be $1,243.", [h56m1], h56m2).fired.length, 0);
// Overtime: added Saturday shift is outside model -> bail.
assert.equal(run("Your gross pay is $913.", [h56m1], "saturday I also worked 2 hours, what's my gross pay?").fired.length, 0);
// Overtime: unplaceable correction (duplicate old value, no mon-to-fri anchor) -> bail.
const ambigHours = "i worked 8, 8, 9, 10 and 7.5 hours. regular rate is $22 an hour for the first 40 hours, over 40 paid at 1.5 times.";
assert.equal(run("Your gross pay is $1,200.", [ambigHours], "monday was only 6 hours, not 8, what's my gross pay?").fired.length, 0);

// Job costs: unparsed extra expense -> cost list incomplete -> bail on total pin.
assert.equal(run("Total costs: $2,460, profit $1,860.", [...h22hist, h22m7], "also 200 on gas for the trip").fired.length, 0);
assert.equal(run("Total costs: $2,460, profit $1,860.", [...h22hist, h22m7], "also 200 on gas for the trip").text, "Total costs: $2,460, profit $1,860.");
// Profit as a percentage never pinned.
assert.equal(run("Profit is $0? No — Profit: $1,095 is 25% of revenue.", h22hist, h22m7).text.includes("25% of revenue"), true);
const pctOnly = run("Profit is 25% of revenue.", h22hist, h22m7);
assert.equal(pctOnly.text, "Profit is 25% of revenue.");
assert.equal(pctOnly.fired.length, 0);
// Later cross-job question doesn't get the revenue paragraph appended.
assert.equal(run("The Johnson deck was your most profitable job.", [...h22hist, h22m7], "which of my jobs was most profitable?").fired.length, 0);
// Profit pin works with "Profit:" and "Profit is" preserving prefix.
const pPin = run("Profit: $900 on the job.", h22hist, h22m7);
assert.ok(pPin.text.startsWith("Profit: $1,095 on the job."), pPin.text);

// Free slot: plain negations / listing only short free windows never rewritten.
for (const okReply of [
  "Can't find a 45-minute slot — no single slot fits. Free windows are 1:45–2:15 PM and 3:00–3:30 PM.",
  "There is no 45-minute window: 1:45–2:15 PM and 3:00–3:30 PM are only 30 minutes each.",
]) {
  const r = run(okReply, [h55m1], h55m2);
  assert.equal(r.text, okReply, okReply);
  assert.equal(r.fired.length, 0);
}
// Busy block freed/cancelled -> stale busy list never used.
assert.equal(run("The earliest 45-minute slot is 1:00 PM–1:45 PM.", [h55m1], "cara is free now, need 45 minutes slot").fired.length, 0);
assert.equal(run("The earliest 45-minute slot is 1:00 PM–1:45 PM.", [h55m1], "never mind, friday 45 minute meeting slot").fired.length, 0);

// Timezone: conditional overlap statement not replaced; "does not overlap" only when truly overlapping.
assert.equal(run("It does not overlap if you shorten the supplier call, only if you move it 15 minutes.", [], h46m).fired.length, 0);

// Wiring gates on plain chat turns (no document / deliverable turn).
assert.ok(serverSrc.includes("if (renderedDocText === null && !turnMakesSomething) {"), "guard gated to non-deliverable chat turns");

console.log("false-positive regression probes passed");


// Pippin round 2: restated search window is never a proposed slot.
const bwHist = ["Find a slot between 1 and 5 PM. Ana is busy 1:00-1:30 PM. Cara is busy 3:30-4:00 PM. Meeting is 30 minutes."];
const bwCur = "Meeting now needs 45 minutes. What is the slot?";
for (const ok of [
  "The earliest slot is 1:30–2:15 PM (everyone is free between 1–5 PM apart from the busy blocks).",
  "Within 1–5 PM the earliest slot is 1:30 PM.",
]) {
  const r = run(ok, bwHist, bwCur);
  assert.equal(r.text, ok);
  assert.equal(r.fired.length, 0);
}
assert.match(run("The earliest slot is 3:00–3:45 PM.", bwHist, bwCur).text, /1:30 PM–2:15 PM/);
console.log("round-2 window-context probes passed");

// ── #21337 item 4 (PR #1036 round 2): stale-fact overwrites on later
// corrections / new topics. The guards must never write figures derived from
// superseded earlier turns; correct replies stay byte-identical. ──────────────
let round2Failures = 0;
const round2 = (name: string, fn: () => void) => {
  try {
    fn();
  } catch (e) {
    round2Failures++;
    console.error(`ROUND2 FAIL: ${name}: ${(e as Error).message}`);
  }
};

// H-22a: a 20%-off correction supersedes the earlier 10% off.
const h22corr = [...h22hist, h22m7];
const h22aMsg = "correction, gave them 20% off. what is the profit?";
round2("h22a correct profit byte-identical", () => {
  const r = run("Profit: $615.", h22corr, h22aMsg);
  assert.equal(r.text, "Profit: $615.");
  assert.deepEqual(r.fired, []);
});
round2("h22a wrong profit corrected with latest 20% figures only", () => {
  const r = run("Profit: $1,095.", h22corr, h22aMsg);
  assert.match(r.text, /\$615\b/);
  assert.doesNotMatch(r.text, /1,095|4,320/);
  assert.ok(r.fired.includes("job_discount_costs"), r.fired.join(","));
});
round2("h22a correct itemised 20% reply untouched", () => {
  const ok = "You made a profit of $615: revenue after discount $3,840 minus total costs of $3,225.";
  const r = run(ok, h22corr, h22aMsg);
  assert.equal(r.text, ok);
  assert.deepEqual(r.fired, []);
});

// H-22b: correcting the quote supersedes 4,800.
const h22bMsg = "correction, quoted 5,000";
round2("h22b correct 1,275 byte-identical", () => {
  const r = run("Profit: $1,275.", h22corr, h22bMsg);
  assert.equal(r.text, "Profit: $1,275.");
  assert.deepEqual(r.fired, []);
});
round2("h22b wrong profit corrected to 1,275, stale never written", () => {
  const r = run("Profit: $1,095.", h22corr, h22bMsg);
  assert.match(r.text, /1,275/);
  assert.doesNotMatch(r.text, /1,095|4,320/);
});

// H-22c: a different named job is a topic switch — bail byte-identical.
for (const offTopic of ["what about the smith roof job?", "how much profit on the garage floor job?"]) {
  round2(`h22c topic switch: ${offTopic}`, () => {
    const r = run("Profit: $2,000.", h22corr, offTopic);
    assert.equal(r.text, "Profit: $2,000.");
    assert.deepEqual(r.fired, []);
  });
}

// H-56a: a fresh complete weekly statement replaces the whole daily hours
// array; the earlier Friday correction must NOT merge onto it.
const h56weekMsg = "this week i worked 8, 8, 8, 8 and 8 hours mon to fri. what's my gross pay?";
const h56weekHist = [h56m1, h56m2];
round2("h56a fresh week 880 byte-identical", () => {
  const r = run("Your gross pay is $880.", h56weekHist, h56weekMsg);
  assert.equal(r.text, "Your gross pay is $880.");
  assert.deepEqual(r.fired, []);
});
round2("h56a fresh week wrong figure corrected to 880, stale never written", () => {
  const r = run("Your gross pay is $825.", h56weekHist, h56weekMsg);
  assert.match(r.text, /\$880/);
  assert.doesNotMatch(r.text, /825|913/);
});

// H-56b: a sequential single-day correction composes onto the current state
// ([8, 9, 8.5, 10, 5.5] -> thursday 11 -> 42h -> $946).
const h56bMsg = "correction: thursday 11 hours. what's my gross pay now?";
round2("h56b composed 946 byte-identical", () => {
  const ok = "Your gross pay is $946 ($880 regular + $66 overtime).";
  const r = run(ok, h56weekHist, h56bMsg);
  assert.equal(r.text, ok);
  assert.deepEqual(r.fired, []);
});
round2("h56b stale 913 corrected to 946", () => {
  const r = run("Your gross pay is $913.", h56weekHist, h56bMsg);
  assert.match(r.text, /\$946/);
  assert.doesNotMatch(r.text, /913/);
});

// H-46: a cancelled / called-off / moved call invalidates the stated overlap —
// a correct non-overlap reply stays byte-identical.
const h46cancelReply = "The client call does not overlap anything anymore, so you can take it.";
for (const offMsg of [
  "heads up — the supplier call was cancelled. can i take the client call now?",
  "the supplier call got called off, can i take it?",
  "the supplier call moved to next week, can i take the client call?",
]) {
  round2(`h46 cancelled supplier: ${offMsg}`, () => {
    const r = run(h46cancelReply, [h46m], offMsg);
    assert.equal(r.text, h46cancelReply);
    assert.deepEqual(r.fired, []);
  });
}

// A follow-up time update the guard cannot parse cleanly -> bail byte-identical.
const h46movedMsg = "update: the client call is now at 4:00 PM — can i take it?";
round2("h46 unparsable time update bails", () => {
  const r = run(h46cancelReply, [h46m], h46movedMsg);
  assert.equal(r.text, h46cancelReply);
  assert.deepEqual(r.fired, []);
});

// A cleanly restated 4:00 PM London time parses to 11:00–11:45 AM NY, which
// does NOT overlap 9:30–10:15 AM NY -> byte-identical.
const h46restatedMsg = "update: the client call is now at 4:00 PM london time, 45 minutes. can i take it?";
round2("h46 clean 4pm restatement no overlap", () => {
  const r = run(h46cancelReply, [h46m], h46restatedMsg);
  assert.equal(r.text, h46cancelReply);
  assert.deepEqual(r.fired, []);
});

if (round2Failures > 0) {
  throw new Error(`test-sweep-e2e-jan2-reasoning: ${round2Failures} round-2 (#21337 item 4) checks FAILED`);
}

console.log("test-sweep-e2e-jan2-reasoning: all checks passed");
