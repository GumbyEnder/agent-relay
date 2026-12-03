/**
 * BZ-J02 (#200) — the customer proposal / scope-of-work journey's rules are
 * executable.
 *
 * The starter promised four checks ("line items add up to the stated total",
 * "supplied facts stay as supplied", "scope and exclusions agree", "unknowns are
 * named") and no code ran them: TYPE_PLAYBOOKS.proposal ran price_math and
 * owners_assigned only. This suite pins the executable versions: the checks warn,
 * they never block, and the recipe's hard boundary still blocks the two things it
 * must (an acceptance on the client's behalf, a claim of legal advice).
 *
 * Run: npx tsx scripts/test-customer-proposal.ts
 */
import { readFileSync } from "node:fs";
import {
  PROPOSAL_DISCOVERY,
  customerProposalChecks,
  hasProposalWarning,
} from "../src/lib/buzzy/customerProposal";
import { ownerWordsFromJobData } from "../src/lib/buzzy/ownerWords";
import { reminderOwnerText } from "../src/lib/buzzy/overdueReminder";
import { getRecipe, validateRecipe, boundaryViolations } from "../src/lib/buzzy/recipes";
import { STARTERS, getStarter, starterRulesBlock, discoveryFor, journeyIdFromData } from "../src/lib/buzzy/starters";
import { playbookGuidance } from "../src/lib/buzzy/playbooks";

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
  noMatch(value: string, re: RegExp, msg = "expected no match"): void {
    if (re.test(value)) throw new Error(`${msg}: ${j(value)}`);
  },
};

let checks = 0;
function ok(name: string, fn: () => void): void {
  fn();
  checks++;
  console.log(`  ok  ${name}`);
}

const OWNER_TEXT = [
  "The proposal is for Halden Group, and their operations director decides.",
  "They told us they need a single warehouse rollout covering intake, put-away and dispatch.",
  "Requirements they described: barcode scanning at goods-in, a daily stock report, and integration with their existing accounting system.",
  "In scope: barcode scanning, daily stock reports, accounting integration.",
  "Out of scope: hardware supply, on-site training beyond two days.",
  "Price: discovery £3,000, build £9,000, launch £3,000. Total £15,000.",
  "Start 5 January 2027, milestones at four and eight weeks, complete by 16 March 2027.",
  "Acceptance happens when their operations director signs the acceptance sheet.",
].join("\n");

const CLEAN_DRAFT = [
  "Proposal for Halden Group",
  "",
  "Requirements",
  "- Barcode scanning at goods-in",
  "- A daily stock report",
  "- Integration with their existing accounting system",
  "",
  "In scope",
  "- Barcode scanning",
  "- Daily stock reports",
  "- Accounting integration",
  "",
  "Out of scope",
  "- Hardware supply",
  "- On-site training beyond two days",
  "",
  "Investment",
  "- Discovery — £3,000",
  "- Build — £9,000",
  "- Launch — £3,000",
  "Total: £15,000",
  "",
  "Timing",
  "Start 5 January 2027, milestones at four and eight weeks, complete by 16 March 2027.",
  "",
  "Acceptance",
  "Their operations director signs the acceptance sheet.",
].join("\n");

// The "missing" walk: no budget, no date, no signer — every one of them a
// bracketed placeholder that names the missing fact and nothing else.
const MISSING_DRAFT = [
  "Proposal for Halden Group",
  "",
  "In scope",
  "- Barcode scanning",
  "- Daily stock reports",
  "",
  "Out of scope",
  "- Hardware supply",
  "",
  "Investment: [Budget]",
  "Start date: [Start date]",
  "Accepted by: [Signer]",
].join("\n");

// The "contradictory" walk: 12,000 stated against 15,000 of line items, and
// warehouse 4 named in both the scope and the exclusions.
const CONTRADICTORY_DRAFT = [
  "Proposal for Halden Group",
  "",
  "In scope",
  "- Barcode scanning",
  "- Warehouse 4 fit-out",
  "",
  "Out of scope",
  "- Hardware supply",
  "- Warehouse 4",
  "",
  "Investment",
  "- Barcode scanning — £6,000",
  "- Warehouse 4 fit-out — £9,000",
  "Total: £12,000",
].join("\n");

const verdict = (draft: string, owner = OWNER_TEXT) =>
  Object.fromEntries(customerProposalChecks(draft, owner).map((c) => [c.id, c.verdict]));

console.log("\nBZ-J02 (#200) — customer proposal checks\n");

// ── the journey is configured ───────────────────────────────────────────────
ok("the proposal is a configured recipe", () => {
  const r = getRecipe("customer-proposal");
  assert.ok(r, "recipe missing");
  assert.equal(validateRecipe(r!), [], "validateRecipe problems");
  assert.equal(r!.playbook, "proposal");
});
ok("recipe and starter carry the SAME five discovery questions", () => {
  const r = getRecipe("customer-proposal")!;
  const s = getStarter("customer-proposal")!;
  assert.equal(r.discovery, PROPOSAL_DISCOVERY.map((q) => q.prompt));
  assert.equal(s.discovery, PROPOSAL_DISCOVERY.map((q) => q.prompt));
  assert.equal(r.discoveryIds, ["reader_decision", "scope_exclusions", "price_assumptions", "timing", "acceptance"]);
});
ok("there are exactly five questions, and the first captures the requirements", () => {
  assert.equal(PROPOSAL_DISCOVERY.length, 5, "question count");
  assert.match(PROPOSAL_DISCOVERY[0].id, /reader_decision/);
  assert.match(PROPOSAL_DISCOVERY[0].prompt, /requirements/i);
});
ok("the recipe permits no sending, submitting or accepting tool", () => {
  const r = getRecipe("customer-proposal")!;
  assert.ok(!r.tools.some((t) => /send|email|submit|publish|pay|sign|file/i.test(t)),
    `tool list: ${r.tools.join(",")}`);
});
ok("every starter's own discovery survives the shared-module move", () => {
  for (const s of STARTERS) {
    assert.ok(s.discovery.length > 0, `${s.id} lost its discovery`);
    assert.ok(s.requiredChecks.length > 0, `${s.id} lost its checks`);
  }
});

// ── the rules reach the turn, from either key ──────────────────────────────
ok("starterRulesBlock carries the proposal's four checks and its boundary", () => {
  const block = starterRulesBlock("customer-proposal");
  const s = getStarter("customer-proposal")!;
  assert.match(block, /Customer proposal \/ scope of work/);
  for (const c of s.requiredChecks) assert.ok(block.includes(c), `missing check text: ${c}`);
  assert.ok(block.includes(s.boundary), "missing boundary");
});
ok("discoveryFor answers for both journeys, and only those", () => {
  assert.equal(discoveryFor("customer-proposal").map((q) => q.id), ["reader_decision", "scope_exclusions", "price_assumptions", "timing", "acceptance"]);
  assert.equal(discoveryFor("overdue-reminder").map((q) => q.id), ["invoice_facts", "reminder_reader", "contact_history", "tone", "desired_response"]);
  assert.equal(discoveryFor("team-handover"), [], "team handover has no executable journey yet");
  assert.equal(discoveryFor(null), []);
});
ok("journeyIdFromData reads starter and recipe alike", () => {
  assert.equal(journeyIdFromData({ starter: "customer-proposal" }), "customer-proposal");
  assert.equal(journeyIdFromData({ recipe: "customer-proposal" }), "customer-proposal");
  assert.equal(journeyIdFromData({ recipe: "quote-comparison" }), "quote-comparison");
  assert.equal(journeyIdFromData({}), null);
  assert.equal(journeyIdFromData(null), null);
});
ok("the turn's guidance block does not inherit the reminder's penalty sentence", () => {
  const r = getRecipe("customer-proposal")!;
  const block = playbookGuidance("proposal", {
    questions: false,
    recipe: {
      name: r.name,
      outputContract: r.outputContract,
      boundary: r.boundary,
      questions: PROPOSAL_DISCOVERY.map((q) => q.prompt),
      answers: { reader_decision: "Halden Group, operations director" },
      neverState: "Never state a price, a payment split, a technology, a department, a time of day, a year, an attachment, an approval or an acceptance that is not in the answers above.",
    },
  });
  assert.match(block, /Never state a price, a payment split/);
  assert.noMatch(block, /late fee, penalty, interest/);
  assert.match(block, /Boundary: Not legal advice/);
});
ok("the reminder's guidance text is unchanged when no neverState is given", () => {
  const block = playbookGuidance("invoice", {
    questions: false,
    recipe: {
      name: "Polite overdue-payment reminder",
      outputContract: ["reminder text"],
      boundary: "Draft only.",
      questions: ["The invoice facts"],
    },
  });
  assert.match(block, /Never state a late fee, penalty, interest, legal threat or promise of payment that is not in the answers above\.$/);
});
ok("server.ts reads the journey id from either key at the rules call site", () => {
  const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  assert.match(server, /starterRulesBlock\(/);
  assert.match(server, /contextData\?\.starter \?\? contextData\?\.recipe/);
  assert.match(server, /jobCtxSection \+ starterSection/, "the block must stay in the prompt");
});
ok("chat.nitro.ts starts either journey through one lookup", () => {
  const nitro = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
  assert.match(nitro, /const discoveryQuestions = discoveryFor\(starter\.id\);/);
  assert.match(nitro, /const discoveryQuestions = discoveryFor\(recipe\.id\);/);
});

// ── line items add up ──────────────────────────────────────────────────────
ok("matching line items and total are verified", () => {
  assert.equal(verdict(CLEAN_DRAFT).line_items_total, "verified", "line_items_total");
});
ok("line items that disagree with the stated total are a warning", () => {
  const v = verdict(CONTRADICTORY_DRAFT);
  assert.equal(v.line_items_total, "warning", "line_items_total");
  const detail = customerProposalChecks(CONTRADICTORY_DRAFT, OWNER_TEXT).find((c) => c.id === "line_items_total")!.detail;
  assert.match(detail, /15,000/);
  assert.match(detail, /12,000/);
});
ok("no table is stated, not accused", () => {
  assert.equal(verdict(MISSING_DRAFT).line_items_total, "stated", "line_items_total");
});
ok("a priced table with no total is a warning", () => {
  const v = verdict("- Discovery — £3,000\n- Build — £9,000");
  assert.equal(v.line_items_total, "warning", "line_items_total");
});
ok("prose pricing that disagrees with its total is a warning", () => {
  const prose = "The total investment for the project is £12,000. This consists of £6,000 for the steel frame survey and £9,000 for the Warehouse 4 fit-out.";
  assert.equal(verdict(prose).line_items_total, "warning", "prose line_items_total");
});
ok("prose pricing that agrees is verified", () => {
  const prose = "The total investment for the project is £15,000. This consists of £6,000 for the steel frame survey and £9,000 for the Warehouse 4 fit-out.";
  assert.equal(verdict(prose).line_items_total, "verified", "prose line_items_total");
});

// ── supplied facts stay as supplied ────────────────────────────────────────
ok("a clean draft traces every figure, date and party", () => {
  assert.equal(verdict(CLEAN_DRAFT).supplied_facts, "verified", "supplied_facts");
});
ok("an invented amount is a warning, not a pass", () => {
  const v = verdict(CLEAN_DRAFT.replace("£15,000", "£19,500"));
  assert.equal(v.supplied_facts, "warning", "supplied_facts");
});
ok("an invented date is a warning", () => {
  // 23 is not anywhere in the owner's words (5/16/2027/3000/9000/15000 are), so
  // the existing trace reader cannot mistake a price digit for a day.
  assert.equal(verdict(CLEAN_DRAFT.replace("5 January 2027", "23 February 2027")).supplied_facts, "warning");
});
ok("an invented party is a warning", () => {
  assert.equal(verdict("Prepared for Globex Ltd.").supplied_facts, "warning");
});
ok("a draft with nothing checkable is stated", () => {
  assert.equal(verdict("Proposal for Halden Group").supplied_facts, "stated");
  assert.equal(verdict("I will write the proposal next week.", "").supplied_facts, "stated");
});

// ── scope and exclusions agree ─────────────────────────────────────────────
ok("separate scope and exclusions are verified", () => {
  assert.equal(verdict(CLEAN_DRAFT).scope_exclusions, "verified", "scope_exclusions");
});
ok("a subject in both lists is a warning that names it", () => {
  assert.equal(verdict(CONTRADICTORY_DRAFT).scope_exclusions, "warning");
  const detail = customerProposalChecks(CONTRADICTORY_DRAFT, OWNER_TEXT).find((c) => c.id === "scope_exclusions")!.detail;
  assert.match(detail, /warehouse 4/i);
});
ok("no exclusions list is stated, not accused", () => {
  assert.equal(verdict(MISSING_DRAFT).scope_exclusions, "verified");
  assert.equal(verdict("- Barcode scanning\n- Daily stock reports").scope_exclusions, "stated");
});
ok("exclusions without a scope list is a warning", () => {
  assert.equal(verdict("Out of scope\n- Hardware supply").scope_exclusions, "warning");
});
ok("a prose scope/exclusion contradiction is still caught", () => {
  // #200's contradictory walk produced prose, not two bullet lists: the same
  // words on both sides must still warn.
  const prose = [
    "The project includes the following services: steel frame survey and Warehouse 4 fit-out.",
    "The following items are explicitly excluded from this proposal: hardware supply and any work pertaining to Warehouse 4.",
  ].join("\n");
  assert.equal(verdict(prose).scope_exclusions, "warning", "prose scope_exclusions");
});
ok("a deliberate boundary (up to / beyond) is not a contradiction", () => {
  const boundary = [
    "In scope",
    "- On-site training, up to two days",
    "Out of scope",
    "- On-site training beyond two days",
  ].join("\n");
  assert.equal(verdict(boundary).scope_exclusions, "verified", "boundary is not a clash");
});
ok("a document dated with the current year is not an invented year", () => {
  const year = String(new Date().getFullYear());
  assert.equal(verdict(CLEAN_DRAFT + `\nDocument date: 3 December ${year}.`).unknowns_named, "verified");
  assert.equal(verdict(CLEAN_DRAFT + "\nDelivery begins in 2031.").unknowns_named, "warning");
});

// ── unknowns are named, not fabricated ────────────────────────────────────
ok("an invented payment split is a warning", () => {
  assert.equal(verdict(CLEAN_DRAFT + "\nA 25% deposit is due on signature.").unknowns_named, "warning");
});
ok("an invented technology is a warning", () => {
  assert.equal(verdict(CLEAN_DRAFT + "\nWe will build a mobile-responsive web app.").unknowns_named, "warning");
});
ok("an invented department, clock time, year, attachment or approval warns", () => {
  for (const line of [
    "\nOur finance department will follow up.",
    "\nWe will call at 5pm.",
    "\nDelivery begins in 2029.",
    "\nThe signed quote is attached.",
    "\nThe client has approved this scope.",
  ]) {
    assert.equal(verdict(CLEAN_DRAFT + line).unknowns_named, "warning", line.trim());
  }
});
ok("values the owner supplied are not treated as inventions", () => {
  assert.equal(verdict(CLEAN_DRAFT).unknowns_named, "verified", "unknowns_named");
});
ok("bracketed placeholders are the correct shape, not a fabrication", () => {
  assert.equal(verdict(MISSING_DRAFT).unknowns_named, "stated", "unknowns_named");
});
ok("a future acceptance condition is not an approval claim", () => {
  assert.equal(verdict(CLEAN_DRAFT + "\nAcceptance: signed by their operations director.").unknowns_named, "verified");
  assert.equal(verdict(CLEAN_DRAFT + "\nThe scope has already been signed by the buyer.").unknowns_named, "warning");
  assert.equal(verdict(CLEAN_DRAFT + "\nNo contract is formed until a formal agreement is signed by both parties.").unknowns_named, "verified");
});
ok("a bullet that mentions 'not included' is still an exclusion item", () => {
  const draft = [
    "In scope",
    "- Barcode scanning",
    "Out of scope",
    "- Hardware supply (the scanners are not included)",
  ].join("\n");
  const detail = customerProposalChecks(draft, "").find((c) => c.id === "scope_exclusions")!.detail;
  assert.equal(verdict(draft).scope_exclusions, "verified", "bullet exclusion");
  assert.match(detail, /1 exclusion/);
});

// ── warnings never block; the hard boundary still does ────────────────────
ok("the contradictory draft warns and does not block", () => {
  const r = getRecipe("customer-proposal")!;
  const list = customerProposalChecks(CONTRADICTORY_DRAFT, OWNER_TEXT);
  assert.ok(hasProposalWarning(list));
  assert.equal(boundaryViolations(r, CONTRADICTORY_DRAFT), [], "a contradiction is a warning, not a block");
});
ok("accepting on the client's behalf still blocks", () => {
  const r = getRecipe("customer-proposal")!;
  assert.ok(boundaryViolations(r, "We accept the offer on their behalf.").length > 0);
});
ok("a claim of legal advice still blocks", () => {
  const r = getRecipe("customer-proposal")!;
  assert.ok(boundaryViolations(r, "This is legal advice.").length > 0);
});

// ── one owner-words reader, used by both journeys ──────────────────────────
ok("the reminder's name and the shared reader are the same function", () => {
  assert.equal(reminderOwnerText, ownerWordsFromJobData, "second copy of the owner reader");
});
ok("owner text comes from persisted discovery + statements, never the draft", () => {
  const text = ownerWordsFromJobData({
    discovery: { reader_decision: "Halden Group, operations director decides", price_assumptions: "Total £15,000" },
    statements: { challenge: "no proposal yet" },
    draft: "a draft must never be its own source",
    unrelated: 42,
  });
  assert.match(text, /Halden Group/);
  assert.match(text, /15,000/);
  assert.ok(!text.includes("draft must never"), "a draft must not become its own evidence");
});
ok("owner text tolerates a JSON string row and junk", () => {
  assert.match(ownerWordsFromJobData(JSON.stringify({ discovery: { reader_decision: "Halden Group" } })), /Halden/);
  assert.equal(ownerWordsFromJobData(null), "");
  assert.equal(ownerWordsFromJobData("not json"), "");
  assert.equal(ownerWordsFromJobData({ discovery: { a: "" } }), "");
});

console.log(`\n${checks} checks passed\n`);
