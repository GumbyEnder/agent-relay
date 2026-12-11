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
  reconcileProposalDraft,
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
ok("discoveryFor answers for every configured journey, and only those", () => {
  assert.equal(discoveryFor("customer-proposal").map((q) => q.id), ["reader_decision", "scope_exclusions", "price_assumptions", "timing", "acceptance"]);
  assert.equal(discoveryFor("overdue-reminder").map((q) => q.id), ["invoice_facts", "reminder_reader", "contact_history", "tone", "desired_response"]);
  assert.equal(discoveryFor("team-handover").map((q) => q.id), ["handover_reader", "handover_sequence", "handover_owners", "handover_deadlines", "handover_risks"]);
  // #202: the comparison is a configured journey too, and its five ids are the
  // ones the start route persists and the checks read.
  assert.equal(discoveryFor("quote-comparison").map((q) => q.id), ["quotes_in_play", "comparison_basis", "selection_criteria", "terms_gaps", "decision_deadline"]);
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
ok("a priced sheet serialised as pipe rows is read as line items", () => {
  const sheet = [
    "Line items",
    "| Line item | Price |",
    "| Steel frame survey | £6,000 |",
    "| Warehouse 4 fit-out | £9,000 |",
    "| Total | £12,000 |",
  ].join("\n");
  assert.equal(verdict(sheet).line_items_total, "warning", "a sheet's rows must be compared, not called empty");
});
ok("a sheet's bare amount counts only when the owner gave that figure as money", () => {
  const sheet = [
    "Line items",
    "| Item | Amount |",
    "| Steel frame survey | 6000 |",
    "| Warehouse 4 fit-out | 9000 |",
  ].join("\n");
  const owner = "Price: steel frame survey £6,000, warehouse 4 fit-out £9,000. Total £12,000.";
  const r = customerProposalChecks(sheet, owner).find((c) => c.id === "line_items_total")!;
  assert.equal(r.verdict, "warning", "two traced rows with no total must warn");
  assert.match(r.detail, /2 priced lines/i);
  const unknown = customerProposalChecks(sheet, "No figures were supplied.").find((c) => c.id === "line_items_total")!;
  assert.equal(unknown.verdict, "stated", "an untraced bare number is not money");
});
ok("the turn repairs a proposal's clash before the text becomes the document", () => {
  const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  assert.match(server, /reconcileProposalDraft\(renderedDocText, proposalOwnerText\)/, "the deliverable is repaired");
  assert.match(server, /renderedDocText = settled\.text/, "the repaired text is what materialises");
  assert.match(server, /reconcileProposalDraft\(cleanReply, proposalOwnerText\)/, "a reply-only draft is repaired too");
  assert.match(server, /"\| " \+ Object\.values/, "a rendered sheet serialises as a table row");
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
// ── a clash is repaired into an open decision, not printed twice ───────────
ok("the duplicated exclusion is removed and the clash is named once", () => {
  const fixed = reconcileProposalDraft(CONTRADICTORY_DRAFT);
  assert.noMatch(fixed.text, /^-\s*Warehouse 4\s*$/im, "the duplicate exclusion must be gone");
  assert.match(fixed.text, /- Hardware supply/i, "the rest of the exclusions survive");
  assert.match(fixed.text, /\[To settle \(scope\):[^\]]*warehouse 4[^\]]*\]/i, "the clash is named");
  assert.match(fixed.text, /Open question before this goes out/i);
  // The decision is still surfaced to the owner — a repair is not a pass.
  assert.equal(verdict(fixed.text).scope_exclusions, "warning", "the settlement is still a warning");
  const detail = customerProposalChecks(fixed.text, OWNER_TEXT).find((c) => c.id === "scope_exclusions")!.detail;
  assert.match(detail, /To settle \(scope\)/);
});
ok("an inline prose scope/exclusion clash keeps the rest of the line", () => {
  const inline = "In Scope: steel frame survey, warehouse 4 fit-out.\n\nOut of Scope: hardware supply, warehouse 4.";
  const fixed = reconcileProposalDraft(inline);
  const outLine = fixed.text.split("\n").find((l) => /Out of Scope:/i.test(l)) ?? "";
  assert.match(outLine, /hardware supply/i, "the owner's other exclusion survives");
  assert.noMatch(outLine, /warehouse 4/i, "the duplicate leaves the exclusion list");
  assert.match(fixed.text, /\[To settle \(scope\):[^\]]*warehouse 4[^\]]*\]/i);
});
ok("a total its line items contradict becomes the decision, not a false sum", () => {
  const fixed = reconcileProposalDraft(CONTRADICTORY_DRAFT);
  assert.match(fixed.text, /\[To settle \(total\):[^\]]*15,000[^\]]*12,000[^\]]*\]/i, "both figures are named");
  assert.match(fixed.text, /- Barcode scanning — £6,000/i, "the priced table stays");
  assert.equal(verdict(fixed.text).line_items_total, "warning", "the arithmetic mismatch still warns");
  const detail = customerProposalChecks(fixed.text, OWNER_TEXT).find((c) => c.id === "line_items_total")!.detail;
  assert.match(detail, /12,000/);
});
ok("the total repair edits the table cell, not a prose mention of the total", () => {
  const draft = [
    "| Item | Price |",
    "| Survey | £6,000 |",
    "| Fit-out | £9,000 |",
    "| Total | £12,000 |",
    "",
    "Confirm the correct total in the Pricing section — the line items sum to £15,000 against a stated total of £12,000.",
  ].join("\n");
  const fixed = reconcileProposalDraft(draft).text;
  assert.match(fixed, /\| Total \| \[To settle \(total\):/, "the table's total cell carries the decision");
  assert.match(fixed, /stated total of £12,000\./, "the prose sentence is left intact");
});
ok("a total that matches its items but not the owner's figure is still a decision", () => {
  const draft = [
    "In scope",
    "- Survey",
    "Out of scope",
    "- Hardware supply",
    "Pricing",
    "| Item | Price |",
    "| Survey | £6,000 |",
    "| Fit-out | £9,000 |",
    "| Total | £15,000 |",
  ].join("\n");
  // ownerText is the whole brief, so an exclusion the draft claims has to be in
  // it; "Hardware supply" is supplied here to keep this case about the total.
  const owner = "Price: survey £6,000, fit-out £9,000. Total £12,000. Out of scope: hardware supply.";
  const fixed = reconcileProposalDraft(draft, owner);
  assert.match(fixed.text, /\| Total \| \[To settle \(total\):[^\]]*15,000[^\]]*12,000/i, "the owner's figure is named");
  // The same document with an owner total that matches is left alone.
  const clean = reconcileProposalDraft(draft, "Price: survey £6,000, fit-out £9,000. Total £15,000. Out of scope: hardware supply.");
  assert.equal(clean.text, draft, "a matching owner total is not contested");
});
ok("an exclusion that names a technology the owner never mentioned is dropped", () => {
  const draft = [
    "Scope of Work",
    "We will deliver a monthly stock report.",
    "",
    "Exclusions",
    "It does not include physical stock audits, inventory management software integration, or the procurement of goods.",
  ].join("\n");
  const owner = "They described one requirement: a monthly stock report.";
  const fixed = reconcileProposalDraft(draft, owner).text;
  assert.noMatch(fixed, /software integration/i, "the invented technology is gone");
  assert.match(fixed, /physical stock audits/i, "the owner-level exclusions survive");
  // A technology the owner did name is not an invention.
  const kept = reconcileProposalDraft(draft, owner + " It must not include inventory management software integration.").text;
  assert.match(kept, /inventory management software integration/i, "a supplied technology stays");
  // The real missing walk produced "software implementation" (no "integration"),
  // so "software" itself has to be a technology marker or the guard misses it.
  const impl = draft.replace("software integration", "software implementation");
  const fixedImpl = reconcileProposalDraft(impl, owner).text;
  assert.noMatch(fixedImpl, /software implementation/i, "software without integration is still technology");
  assert.match(fixedImpl, /physical stock audits/i, "the rest of the exclusion list stays");
});
ok("an exclusion whose content words are nowhere in the brief is dropped", () => {
  const draft = [
    "Scope of Work",
    "We will deliver a monthly stock report.",
    "",
    "Exclusions",
    "It does not include physical inventory auditing, warehouse management, procurement services, or [any other excluded service].",
  ].join("\n");
  const owner = "They described one requirement: a monthly stock report. We have not agreed a price.";
  const fixed = reconcileProposalDraft(draft, owner).text;
  assert.noMatch(fixed, /inventory auditing/i, "the invented audit is gone");
  assert.noMatch(fixed, /warehouse management/i, "the invented warehouse line is gone");
  assert.noMatch(fixed, /procurement/i, "the invented procurement line is gone");
  assert.match(fixed, /monthly stock report/i, "the owner's scope survives");
  // A category the owner did name is the owner's, not an invention.
  const kept = reconcileProposalDraft(draft, owner + " Out of scope: warehouse management.").text;
  assert.match(kept, /warehouse management/i, "a supplied exclusion category stays");
});
ok("a clarifying sentence that excludes the clashing subject is dropped, not printed", () => {
  const draft = [
    "In scope",
    "- Steel frame survey",
    "- Warehouse 4 fit-out",
    "Explicitly out of scope",
    "- Hardware supply",
    "- Warehouse 4",
    "",
    "Note: the warehouse 4 fit-out listed in scope is the only warehouse 4 work included in this proposal. All other work relating to warehouse 4 is excluded, as is all hardware supply.",
  ].join("\n");
  const fixed = reconcileProposalDraft(draft).text;
  assert.noMatch(fixed, /All other work relating to warehouse 4 is excluded/i, "the excluded-side assertion is gone");
  assert.match(fixed, /the only warehouse 4 work included/i, "the in-scope half of the note survives");
  assert.match(fixed, /\[To settle \(scope\):/i);
});
ok("a plain-line scope list (no bullet glyph) is read and repaired", () => {
  const draft = [
    "## Scope of work — in scope",
    "",
    "Steel frame survey.",
    "",
    "Warehouse 4 fit-out.",
    "",
    "## Out of scope",
    "",
    "Hardware supply.",
    "",
    "Warehouse 4.",
  ].join("\n");
  const fixed = reconcileProposalDraft(draft).text;
  assert.noMatch(fixed, /^Warehouse 4\.$/m, "the duplicate line is gone");
  assert.match(fixed, /^Hardware supply\.$/m, "the other exclusion survives");
  assert.match(fixed, /\[To settle \(scope\):[^\]]*warehouse 4/i);
});
ok("a clean draft comes back byte-identical, and the repair is idempotent", () => {
  assert.equal(reconcileProposalDraft(CLEAN_DRAFT).text, CLEAN_DRAFT, "no clash, no edit");
  const once = reconcileProposalDraft(CONTRADICTORY_DRAFT).text;
  assert.equal(reconcileProposalDraft(once).text, once, "a second pass changes nothing");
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
    discovery_form: ["reader_decision", "price_assumptions"],
    statements: { challenge: "no proposal yet" },
    draft: "a draft must never be its own source",
    unrelated: 42,
  });
  assert.match(text, /Halden Group/);
  assert.match(text, /15,000/);
  assert.ok(!text.includes("draft must never"), "a draft must not become its own evidence");
});
// Room 15437/15439: the same provenance rule the reminder's reader gives —
// tag or token check; untagged with no transcript is excluded, not trusted.
ok("provenance: an untagged inferred date is absent without a transcript and present with it", () => {
  const row = { discovery: { timing: "Accepted by 15 March 2027" } };
  assert.ok(!ownerWordsFromJobData(row).includes("March"), "no transcript -> untagged excluded, not trusted");
  assert.match(ownerWordsFromJobData(row, "We accept by 15 March 2027."), /15 March 2027/);
  assert.ok(!ownerWordsFromJobData(row, "We accept whenever it suits.").includes("March"),
    "tokens the owner never said -> excluded");
  const tagged = { discovery: { timing: "Accepted by 15 March 2027" }, discovery_form: ["timing"] };
  assert.match(ownerWordsFromJobData(tagged), /15 March 2027/, "tagged -> present without a transcript");
});
ok("statements are untouched by the provenance gate either way", () => {
  const row = { discovery: { timing: "Accepted by 15 March 2027" }, statements: { challenge: "no proposal yet" } };
  assert.match(ownerWordsFromJobData(row), /no proposal yet/);
  assert.ok(!ownerWordsFromJobData(row).includes("March"), "the discovery value still gates");
  assert.match(ownerWordsFromJobData(row, "15 March 2027"), /no proposal yet/);
  assert.match(ownerWordsFromJobData(row, "15 March 2027"), /15 March 2027/);
});
ok("owner text tolerates a JSON string row and junk", () => {
  assert.match(ownerWordsFromJobData(JSON.stringify({
    discovery: { reader_decision: "Halden Group" },
    discovery_form: ["reader_decision"],
  })), /Halden/);
  assert.equal(ownerWordsFromJobData(null), "");
  assert.equal(ownerWordsFromJobData("not json"), "");
  assert.equal(ownerWordsFromJobData({ discovery: { a: "" } }), "");
});

console.log(`\n${checks} checks passed\n`);
