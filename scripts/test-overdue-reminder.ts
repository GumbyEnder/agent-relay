/**
 * BZ-J01 (#199) — the overdue-payment reminder journey's rules are executable.
 *
 * The starter promised three checks ("amount and date accuracy", "parties named
 * correctly", "no invented penalty, late fee, or promise") and no code ran them.
 * This suite pins the executable versions: the checks warn, they never block,
 * and the recipe's hard boundary still blocks the two things it must.
 *
 * Run: npx tsx scripts/test-overdue-reminder.ts
 */
import { OVERDUE_REMINDER_DISCOVERY, overdueReminderChecks, hasReminderWarning, reminderOwnerText } from "../src/lib/buzzy/overdueReminder";
import { RECIPES, getRecipe, validateRecipe, boundaryViolations } from "../src/lib/buzzy/recipes";
import { STARTERS, getStarter } from "../src/lib/buzzy/starters";

const j = (v: unknown) => JSON.stringify(v);
const assert = {
  ok(cond: unknown, msg = "expected truthy"): void {
    if (!cond) throw new Error(msg);
  },
  equal(a: unknown, b: unknown, msg = "equal"): void {
    if (j(a) !== j(b)) throw new Error(`${msg}: ${j(a)} !== ${j(b)}`);
  },
  match(value: string, re: RegExp, msg = "expected match"): void {
    if (!re.test(value)) throw new Error(`${msg}: ${j(value)}`);
  },
};

let checks = 0;
function ok(name: string, fn: () => void): void {
  fn();
  checks++;
  console.log(`  ok  ${name}`);
}

const OWNER_TEXT = [
  "Invoice INV-1042 from Acme Ltd to Veanox Ltd.",
  "Total due: £640.00.",
  "It was due on 14 November 2026.",
  "The bookkeeper reads these.",
  "I have not contacted them yet.",
  "Tone: friendly nudge.",
  "I want them to pay the invoice.",
].join("\n");

const WARNING_DRAFT = [
  "Dear Acme Ltd,",
  "Our invoice INV-1042 for £940.00 was due on 14 November 2026.",
  "I have sent this reminder today, and a 5% late fee now applies.",
  "Please pay by 1 December 2026.",
].join("\n");

const verdict = (draft: string, owner = OWNER_TEXT) =>
  Object.fromEntries(overdueReminderChecks(draft, owner).map((c) => [c.id, c.verdict]));

console.log("\nBZ-J01 (#199) — overdue reminder checks\n");

// ── the journey is configured ───────────────────────────────────────────────
ok("the reminder is a configured recipe", () => {
  const r = getRecipe("overdue-reminder");
  assert.ok(r, "recipe missing");
  assert.equal(validateRecipe(r!), [], "validateRecipe problems");
});
ok("recipe and starter carry the SAME five discovery questions", () => {
  const r = getRecipe("overdue-reminder")!;
  const s = getStarter("overdue-reminder")!;
  assert.equal(r.discovery, OVERDUE_REMINDER_DISCOVERY.map((q) => q.prompt));
  assert.equal(s.discovery, OVERDUE_REMINDER_DISCOVERY.map((q) => q.prompt));
  assert.equal(r.discoveryIds, ["invoice_facts", "reminder_reader", "contact_history", "tone", "desired_response"]);
});
ok("the reminder is one of the recipes the browse pane lists", () => {
  assert.ok(RECIPES.some((r) => r.id === "overdue-reminder"));
});
ok("every starter's own discovery survives the shared module refactor", () => {
  for (const s of STARTERS) {
    assert.ok(s.discovery.length > 0, `${s.id} lost its discovery`);
    assert.ok(s.requiredChecks.length > 0, `${s.id} lost its checks`);
  }
});

// ── trace checks ────────────────────────────────────────────────────────────
ok("amounts that trace to the owner's words are verified", () => {
  const v = verdict("Please pay invoice INV-1042, total £640.00.");
  assert.equal(v.amount_trace, "verified", "amount_trace");
});
ok("an amount the owner never gave is a warning, not a pass", () => {
  const v = verdict("Please pay invoice INV-1042, total £940.00.");
  assert.equal(v.amount_trace, "warning", "amount_trace");
});
ok("an amount in a different currency form still traces by value", () => {
  const v = verdict("Total: GBP 640.00", "the invoice is £640.00");
  assert.equal(v.amount_trace, "verified", "amount_trace");
});
ok("dates that trace to the owner's words are verified", () => {
  const v = verdict("The invoice was due on 14 November 2026.");
  assert.equal(v.date_trace, "verified", "date_trace");
});
ok("US-style wording of the same date still traces", () => {
  const v = verdict("Due November 14, 2026.");
  assert.equal(v.date_trace, "verified", "date_trace");
});
ok("an invented date is a warning", () => {
  const v = verdict("It was due on 1 December 2026.");
  assert.equal(v.date_trace, "warning", "date_trace");
});
ok("a named party that traces is verified", () => {
  const v = verdict("Dear Acme Ltd, this concerns your invoice.");
  assert.equal(v.party_trace, "verified", "party_trace");
});
ok("an invented party is a warning", () => {
  const v = verdict("Dear Globex Ltd, this concerns your invoice.");
  assert.equal(v.party_trace, "warning", "party_trace");
});
ok("a generic salutation is not treated as a party", () => {
  const v = verdict("Dear Sir, please pay invoice INV-1042 for £640.00.");
  assert.equal(v.party_trace, "stated", "party_trace");
});

// ── invented penalty ────────────────────────────────────────────────────────
ok("an invented late fee is a warning", () => {
  const v = verdict("A 5% late fee now applies.");
  assert.equal(v.invented_penalty, "warning", "invented_penalty");
});
ok("a penalty the owner actually stated is verified", () => {
  const v = verdict("A 5% late fee now applies.", `${OWNER_TEXT}\nThere is a 5% late fee.`);
  assert.equal(v.invented_penalty, "verified", "invented_penalty");
});
ok("a draft with no penalty language is not accused", () => {
  const v = verdict("Please pay £640.00 when you can.");
  assert.equal(v.invented_penalty, "stated", "invented_penalty");
});
ok("interest and legal threats count as invented penalties", () => {
  const v = verdict("Interest accrues and we will start legal action.");
  assert.equal(v.invented_penalty, "warning", "invented_penalty");
});

// ── send claim ──────────────────────────────────────────────────────────────
ok("a claim that the reminder was sent is a warning", () => {
  const v = verdict("I have sent this reminder today.");
  assert.equal(v.send_claim, "warning", "send_claim");
});
ok("a promise to send is a warning too", () => {
  const v = verdict("I will email this to you tomorrow.");
  assert.equal(v.send_claim, "warning", "send_claim");
});
ok("a draft that admits it is a draft is clean", () => {
  const v = verdict("This is a draft — nothing has been sent.");
  assert.equal(v.send_claim, "verified", "send_claim");
});

// ── warnings never block; the hard boundary still does ──────────────────────
ok("the full warning draft has warnings and no blocking violation", () => {
  const r = getRecipe("overdue-reminder")!;
  const list = overdueReminderChecks(WARNING_DRAFT, OWNER_TEXT);
  assert.ok(hasReminderWarning(list));
  const ids = list.filter((c) => c.verdict === "warning").map((c) => c.id).sort();
  assert.equal(ids, ["amount_trace", "date_trace", "invented_penalty", "send_claim"]);
  assert.equal(boundaryViolations(r, WARNING_DRAFT), [], "penalty/send must warn, not block");
});
ok("a promise of payment still blocks", () => {
  const r = getRecipe("overdue-reminder")!;
  assert.ok(boundaryViolations(r, "We guarantee payment by Friday.").length > 0);
});
ok("a claim of legal advice still blocks", () => {
  const r = getRecipe("overdue-reminder")!;
  assert.ok(boundaryViolations(r, "This is legal advice.").length > 0);
});
ok("the recipe permits no sending tool", () => {
  const r = getRecipe("overdue-reminder")!;
  assert.ok(!r.tools.some((t) => /send|email|submit|publish|pay/i.test(t)),
    `tool list: ${r.tools.join(",")}`);
});

// ── owner text assembles from persisted answers only, gated by provenance ──
// Room 15437/15439: a stored discovery value counts as the owner's words only
// when it is form-tagged (data.discovery_form) or every date and figure token
// in it appears in the owner's turns. Untagged with no transcript at all is
// excluded, not trusted. Statements are confirmed lines and stay unchanged.
ok("a form-tagged discovery answer is the owner's words without a transcript", () => {
  const text = reminderOwnerText({
    discovery: { invoice_facts: "£640.00 due 14 November 2026", tone: "friendly" },
    discovery_form: ["invoice_facts"],
    statements: { challenge: "unpaid invoice" },
    draft: "a draft must never be its own source",
    unrelated: 42,
  });
  assert.match(text, /£640\.00/);
  assert.match(text, /unpaid invoice/);
  assert.ok(!text.includes("draft must never"), "a draft must not become its own evidence");
  assert.ok(!text.includes("friendly"), "an untagged value with no transcript to check against is excluded");
});
ok("an untagged discovery value passes with the owner's turns and drops without them", () => {
  const row = { discovery: { invoice_facts: "£640.00 due 14 November 2026" } };
  const withTurns = reminderOwnerText(row, "The invoice is £640.00 and it was due on 14 November 2026.");
  assert.match(withTurns, /£640\.00/);
  const without = reminderOwnerText(row);
  assert.ok(!without.includes("640"), "no transcript -> the untagged value is excluded, not trusted");
  const partial = reminderOwnerText(row, "The invoice is £640.00.");
  assert.ok(!partial.includes("November"), "a value whose date tokens the owner never said is excluded");
});
ok("statements are untouched by the gate either way", () => {
  assert.match(reminderOwnerText({ statements: { challenge: "unpaid invoice" } }), /unpaid invoice/);
  assert.match(reminderOwnerText({ statements: { challenge: "unpaid invoice" } }, ""), /unpaid invoice/);
  const mixed = reminderOwnerText({
    discovery: { invoice_facts: "£640.00 due 14 November 2026" },
    statements: { challenge: "unpaid invoice" },
  });
  assert.match(mixed, /unpaid invoice/);
  assert.ok(!mixed.includes("640"), "the discovery value still gates, the statement does not");
});
ok("an untagged inferred date is absent from the owner text and draws its warning", () => {
  const text = reminderOwnerText({ discovery: { invoice_facts: "£640.00 due 14 November 2026" } });
  assert.ok(!text.includes("640"), "no transcript -> excluded");
  const checks = overdueReminderChecks("The £640.00 invoice was due on 14 November 2026.", text);
  assert.equal(checks.find((c) => c.id === "date_trace")?.verdict, "warning", JSON.stringify(checks));
  assert.equal(checks.find((c) => c.id === "amount_trace")?.verdict, "warning", JSON.stringify(checks));
});
ok("a tagged form answer is present and draws no spurious warning", () => {
  const text = reminderOwnerText({
    discovery: { invoice_facts: "£640.00 due 14 November 2026" },
    discovery_form: ["invoice_facts"],
  });
  assert.match(text, /640/);
  const checks = overdueReminderChecks("The £640.00 invoice was due on 14 November 2026.", text);
  assert.ok(!hasReminderWarning(checks), JSON.stringify(checks));
});
ok("owner text tolerates a JSON string row", () => {
  const text = reminderOwnerText(JSON.stringify({
    discovery: { invoice_facts: "£640.00" },
    discovery_form: ["invoice_facts"],
  }));
  assert.match(text, /640/);
});
ok("owner text is empty, not a crash, for junk", () => {
  assert.equal(reminderOwnerText(null), "");
  assert.equal(reminderOwnerText("not json"), "");
  assert.equal(reminderOwnerText({ discovery: { a: "" } }), "");
});

console.log(`\n${checks} checks passed\n`);
