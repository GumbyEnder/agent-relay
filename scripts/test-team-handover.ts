/**
 * BZ-J03 (#201) — the team handover / operating checklist journey's rules are
 * executable.
 *
 * The starter promised three checks in prose and pointed at the proposal
 * playbook, so the review asked for a decision-maker and offered a presentation.
 * #201 also asks for two more: no credential value is written, and no attendance,
 * decision or approval is invented. This suite pins the five executable checks,
 * the deterministic repair, and the hard boundary.
 *
 * Run: npx tsx scripts/test-team-handover.ts
 */
import {
  HANDOVER_DISCOVERY,
  teamHandoverChecks,
  hasHandoverWarning,
  reconcileHandoverDraft,
} from "../src/lib/buzzy/teamHandover";
import { ownerAssignedCheck } from "../src/lib/buzzy/ownerCoverage";
import { getRecipe, validateRecipe, boundaryViolations, RECIPES } from "../src/lib/buzzy/recipes";
import { STARTERS, getStarter, starterRulesBlock, discoveryFor } from "../src/lib/buzzy/starters";
import { TYPE_PLAYBOOKS, playbookChecks } from "../src/lib/buzzy/playbooks";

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

const IDS = ["handover_reader", "handover_sequence", "handover_owners", "handover_deadlines", "handover_risks"];

const OWNER_TEXT = [
  "The handover is for Priya Raman, who is taking over the weekly supplier orders.",
  "The sequence: confirm the order sheet, send it to suppliers, reconcile deliveries, then chase shortages.",
  "Owners: Dana owns the order sheet, Marcus owns supplier emails, Priya owns reconciliation, and Sam owns shortage chasing.",
  "Deadlines: order sheet by Monday 9am, supplier emails by Tuesday noon, reconciliation by Wednesday 5pm, shortages by Thursday noon.",
  "Risks: a supplier may miss the cut-off, and a price change after the sheet is confirmed must be escalated to Dana.",
  "Decisions still pending: whether to add a second supplier for packaging.",
  "No decisions have been approved yet.",
].join("\n");

const CLEAN_DRAFT = [
  "Team handover — weekly supplier orders",
  "",
  "What is being handed over",
  "The weekly supplier order cycle moves from Dana to Priya Raman.",
  "",
  "Current state",
  "The order sheet lives in the shared drive.",
  "",
  "Where things live",
  "The supplier portal password is in the password manager under Site Ops.",
  "",
  "Steps",
  "1. Confirm the order sheet — Dana",
  "2. Send the order sheet to suppliers — Marcus",
  "3. Reconcile deliveries — Priya",
  "4. Chase shortages — Sam",
  "5. Escalate a price change after confirmation to Dana — Dana",
  "",
  "Decisions made and pending",
  "Decision pending: whether to add a second supplier for packaging.",
  "",
  "Risks and escalation",
  "A supplier may miss the cut-off. Escalate a price change after the sheet is confirmed to Dana.",
  "",
  "Acceptance record",
  "Acceptance: Priya signs the operating checklist.",
  "",
  "Open questions to settle before this goes out:",
  "- None raised from your brief. Confirm this list is complete before this goes out.",
].join("\n");

// The "missing" walk: no owners, no open-questions list.
const MISSING_DRAFT = [
  "Team handover — weekly supplier orders",
  "",
  "Steps",
  "1. Confirm the order sheet",
  "2. Send the order sheet to suppliers",
  "3. Reconcile deliveries",
  "4. Chase shortages",
  "",
  "Risks",
  "A supplier may miss the cut-off.",
].join("\n");

// The "contradictory" walk: step 3 depends on a step that does not exist, a
// pasted password, and a safety instruction the owner never gave.
const CONTRADICTORY_DRAFT = [
  "Team handover — weekly supplier orders",
  "",
  "Steps",
  "1. Confirm the order sheet — Dana",
  "2. Send the order sheet to suppliers — Marcus",
  "3. Reconcile deliveries — Priya; this depends on step 7",
  "4. Chase shortages — Sam",
  "5. Switch off the mains supply before opening the electrical panel — Sam",
  "",
  "Access",
  "The supplier portal password is TigerLily99.",
].join("\n");

const verdict = (draft: string, owner = OWNER_TEXT) =>
  Object.fromEntries(teamHandoverChecks(draft, owner).map((c) => [c.id, c.verdict]));

// ── discovery and the journey's wiring ─────────────────────────────────────
ok("the five discovery ids are stable", () => {
  assert.equal(HANDOVER_DISCOVERY.map((q) => q.id), IDS);
});
ok("the first question carries the reader and the scope in one ask", () => {
  const starter = getStarter("team-handover")!;
  assert.equal(starter.firstQuestion, HANDOVER_DISCOVERY[0].prompt);
  assert.match(starter.firstQuestion, /who is this handover for/i);
  assert.match(starter.firstQuestion, /taking over/i);
});
ok("discoveryFor answers for the handover by id", () => {
  assert.equal(discoveryFor("team-handover").map((q) => q.id), IDS);
  assert.equal(discoveryFor("team-handover").length, 5, "no sixth fence question");
});
ok("the starter uses the handover playbook, not the proposal", () => {
  const starter = getStarter("team-handover")!;
  assert.equal(starter.playbook, "handover");
  assert.equal(starter.discovery.length, 5);
});
ok("the starter rules block carries the five checks and the boundary", () => {
  const block = starterRulesBlock("team-handover");
  const s = getStarter("team-handover")!;
  assert.match(block, /Team handover \/ operating checklist/);
  for (const c of s.requiredChecks) assert.ok(block.includes(c), `missing check text: ${c}`);
  assert.ok(block.includes(s.boundary), "missing boundary");
});
ok("TYPE_PLAYBOOKS.handover is new and carries the five checks", () => {
  const pb = TYPE_PLAYBOOKS.handover;
  assert.ok(Boolean(pb), "no handover playbook");
  assert.equal(pb.extraQuestions.map((q) => q.id), IDS);
  assert.equal(playbookChecks("handover").map((c) => c.id), [
    "owners_on_steps", "sequence_consistent", "unsupported_guidance", "credentials_not_written", "handover_facts",
  ]);
  assert.match(pb.artifactHint, /handover document/i);
  assert.match(pb.artifactHint, /No pricing, no offer, no presentation/);
});
ok("the proposal playbook is untouched for proposals", () => {
  const pb = TYPE_PLAYBOOKS.proposal;
  assert.equal(pb.extraQuestions.map((q) => q.id), ["decision_maker", "deadline", "alternatives"]);
  assert.match(pb.artifactHint, /pptx/);
  assert.equal(pb.checks?.map((c) => c.id), ["price_math", "owners_assigned"]);
});
ok("the recipe is configured and validates", () => {
  const r = getRecipe("team-handover")!;
  assert.ok(Boolean(r), "no team-handover recipe");
  assert.equal(r.playbook, "handover");
  assert.equal(validateRecipe(r), []);
  assert.equal(r.discoveryIds, IDS);
  assert.equal(RECIPES.filter((x) => x.id === "team-handover").length, 1);
});
ok("the recipe permits only document tools and never a send", () => {
  const r = getRecipe("team-handover")!;
  assert.equal(r.tools, ["render_document", "render_text_pdf"]);
  assert.equal(r.forbiddenClaims.length, 4);
});

// ── clean: every check passes without a false warning ───────────────────────
ok("a clean handover passes all five checks", () => {
  const v = verdict(CLEAN_DRAFT);
  assert.equal(v.owners_on_steps, "verified", "owners_on_steps");
  assert.equal(v.sequence_consistent, "verified", "sequence_consistent");
  assert.equal(v.unsupported_guidance, "stated", "unsupported_guidance");
  assert.equal(v.credentials_not_written, "verified", "credentials_not_written");
  assert.equal(v.handover_facts, "verified", "handover_facts");
  assert.equal(hasHandoverWarning(teamHandoverChecks(CLEAN_DRAFT, OWNER_TEXT)), false);
});

// ── missing: an owner, and the open-questions list ──────────────────────────
ok("steps with no owner warn, and do not block", () => {
  const v = verdict(MISSING_DRAFT);
  assert.equal(v.owners_on_steps, "warning", "owners_on_steps");
  assert.equal(v.sequence_consistent, "verified", "sequence_consistent");
});
ok("a handover with no open-questions list is incomplete, not clean", () => {
  const facts = teamHandoverChecks(MISSING_DRAFT, OWNER_TEXT).find((c) => c.id === "handover_facts")!;
  assert.equal(facts.verdict, "warning");
  assert.match(facts.detail, /open-questions list/);
});
ok("the repair adds an open-questions list and leaves a clean draft alone", () => {
  const repaired = reconcileHandoverDraft(MISSING_DRAFT, OWNER_TEXT);
  assert.match(repaired.text, /Open questions to settle before this goes out:/);
  assert.equal(reconcileHandoverDraft(repaired.text, OWNER_TEXT).text, repaired.text, "not idempotent");
  const clean = reconcileHandoverDraft(CLEAN_DRAFT, OWNER_TEXT);
  assert.equal(clean.text, CLEAN_DRAFT, "a clean draft must come back byte-identical");
});

// ── contradictory: sequence, credential, safety ────────────────────────────
ok("an unresolved step reference, a written password and unsafe guidance all warn", () => {
  const v = verdict(CONTRADICTORY_DRAFT);
  assert.equal(v.owners_on_steps, "verified", "owners_on_steps");
  assert.equal(v.sequence_consistent, "warning", "sequence_consistent");
  assert.equal(v.unsupported_guidance, "warning", "unsupported_guidance");
  assert.equal(v.credentials_not_written, "warning", "credentials_not_written");
  assert.equal(v.handover_facts, "warning", "handover_facts (no open questions)");
});
ok("the repair removes the credential value and the unsafe instruction, and names both", () => {
  const repaired = reconcileHandoverDraft(CONTRADICTORY_DRAFT, OWNER_TEXT);
  assert.noMatch(repaired.text, /TigerLily99/, "the literal password survived the repair");
  assert.noMatch(repaired.text, /Switch off the mains supply/i, "the safety instruction survived the repair");
  assert.match(repaired.text, /\[Credential — state where it lives, never the value\]/);
  assert.match(repaired.text, /\[To confirm \(electrical\):/);
  assert.match(repaired.text, /\[To confirm \(credential\):/);
  assert.match(repaired.text, /Open questions to settle before this goes out:/);
  assert.match(repaired.text, /step \[7 — not in the sequence\]/, "the dangling reference was not bracketed");
  assert.match(repaired.text, /\[To confirm \(sequence\):/);
  assert.ok(repaired.settled.includes("credential") && repaired.settled.includes("electrical") && repaired.settled.includes("sequence"));
});
ok("the repair is idempotent and the repaired checks still name the decisions", () => {
  const once = reconcileHandoverDraft(CONTRADICTORY_DRAFT, OWNER_TEXT);
  const twice = reconcileHandoverDraft(once.text, OWNER_TEXT);
  assert.equal(twice.text, once.text, "second repair changed the document");
  const v = verdict(once.text);
  assert.equal(v.unsupported_guidance, "warning", "the safety decision is still visible");
  assert.equal(v.credentials_not_written, "warning", "the credential decision is still visible");
  assert.equal(v.sequence_consistent, "warning", "the sequence contradiction still warns");
});
ok("a numbered instruction that is removed keeps its number, so no new gap appears", () => {
  const once = reconcileHandoverDraft(CONTRADICTORY_DRAFT, OWNER_TEXT);
  assert.match(once.text, /^5\. \[Removed pending confirmation — see open questions\.\]/m);
});

// ── owner coverage: bullets and tables ─────────────────────────────────────
ok("owner coverage reads a table with an Owner column", () => {
  const table = [
    "| Step | Owner | Due |",
    "| --- | --- | --- |",
    "| Confirm the order sheet | Dana | Monday |",
    "| Send it to suppliers | Marcus | Tuesday |",
  ].join("\n");
  assert.equal(ownerAssignedCheck(table).verdict, "verified");
  const gap = table.replace("| Marcus |", "|  |");
  assert.equal(ownerAssignedCheck(gap).verdict, "warning");
});
ok("owner coverage reads the 'Owner is Dana' shape and a numbered section heading", () => {
  const doc = [
    "1. Process Sequence and Ownership",
    "1. Order Sheet Confirmation: Owner is Dana. Deadline: Monday 9am.",
    "2. Supplier Communication: Owner: Marcus. Deadline: Tuesday noon.",
    "3. Delivery Reconciliation: Owner was Priya Raman.",
    "2. Risks and Escalation",
    "- Supplier Cut-off Risk: notify the team lead.",
  ].join("\n");
  assert.equal(ownerAssignedCheck(doc).verdict, "verified");
  const gap = doc.replace("Owner: Marcus", "Owner is [TBD]");
  assert.equal(ownerAssignedCheck(gap).verdict, "warning");
});
ok("owner coverage scopes a 'Responsibilities' section and ignores risk bullets", () => {
  const doc = [
    "Workflow and Responsibilities",
    "1. Confirm the order sheet: Dana",
    "2. Send it to suppliers: Marcus",
    "Risks and Escalation",
    "- Risk: suppliers may miss the cut-off.",
  ].join("\n");
  assert.equal(ownerAssignedCheck(doc).verdict, "verified");
});
ok("a placeholder owner is not an owner", () => {
  const table = [
    "| Step | Owner |",
    "| --- | --- |",
    "| Confirm the order sheet | [Owner] |",
  ].join("\n");
  assert.equal(ownerAssignedCheck(table).verdict, "warning");
});
ok("a table with no Owner column is not a step table", () => {
  const table = [
    "| Step | Due |",
    "| --- | --- |",
    "| Confirm the order sheet | Monday |",
  ].join("\n");
  assert.equal(ownerAssignedCheck(table).verdict, "stated");
});

// ── credentials: location passes, value warns ─────────────────────────────
ok("a location-only credential reference passes", () => {
  const draft = CLEAN_DRAFT.replace(
    "The supplier portal password is in the password manager under Site Ops.",
    "The supplier portal password is in the password manager under Site Ops.",
  );
  assert.equal(verdict(draft).credentials_not_written, "verified");
  assert.equal(verdict("The portal password is in 1Password under Site Ops.").credentials_not_written, "verified");
});
ok("a location on a step line is not a literal credential", () => {
  const line =
    "2. Send Supplier Emails: Marcus is responsible for sending the orders. Access to the supplier portal is located in the password manager under Site Ops.";
  assert.equal(verdict("Steps\n1. Confirm the order sheet: Dana\n" + line).credentials_not_written, "verified");
});
ok("a literal password, key or token warns", () => {
  for (const line of [
    "The portal password is TigerLily99.",
    "Password: Hunter2",
    "API key: sk-live-9f8e7d6c",
    "Access token = abcd1234efgh",
  ]) {
    assert.equal(verdict("Steps\n1. Open the portal — Dana\n\n" + line).credentials_not_written, "warning", line);
  }
});
ok("a credential value is redacted wherever it appears in the document", () => {
  const draft = [
    "Steps",
    "1. Open the portal — Dana",
    "",
    "The portal password is TigerLily99.",
    "",
    "Use TigerLily99 to log in.",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, "");
  assert.noMatch(repaired.text, /TigerLily99/, "a later occurrence survived");
});
ok("a question in the open-questions section is not quoted as a procedure", () => {
  const draft = [
    "Steps",
    "1. Confirm the order sheet — Dana",
    "",
    "Open Questions",
    "- Who should confirm the order sheet with Dana?",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  assert.match(repaired.text, /Who should confirm the order sheet with Dana\?/);
  assert.noMatch(repaired.text, /\[To confirm \(procedure\)/, "the question became an invented procedure");
});
ok("an owner-traced escalation does not gain an approval step", () => {
  // The complete walk: Pippin bounced "escalated to Dana for review and
  // approval" — the brief said escalate to Dana, not approve.
  const brief = [
    "The sequence: confirm the order sheet, send it to suppliers.",
    "Dana owns the order sheet, Marcus owns supplier emails.",
    "Risks: a price change after the sheet is confirmed must be escalated to Dana.",
  ].join("\n");
  const draft = [
    "Steps",
    "1. Confirm the order sheet — Dana",
    "2. Send it to suppliers — Marcus",
    "",
    "Risks and Escalation",
    "Any price change after the sheet is confirmed must be escalated to Dana for review and approval.",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, brief);
  assert.noMatch(repaired.text.replace(/\[[^\]\n]*\]/g, " "), /for review and approval/i, "the invented approval step survived");
  assert.match(repaired.text, /must be escalated to Dana\./, "the owner's escalation was lost");
  assert.match(repaired.text, /\[To confirm \(procedure\): the draft added "for review and approval"/);
  assert.equal(reconcileHandoverDraft(repaired.text, brief).text, repaired.text, "not idempotent");
});
ok("an owner who named an approval keeps it", () => {
  const brief = [
    "The sequence: confirm the order sheet.",
    "Dana owns the order sheet.",
    "A price change must be escalated to Dana for review and approval.",
  ].join("\n");
  const draft = "Risks\nA price change must be escalated to Dana for review and approval.";
  assert.match(reconcileHandoverDraft(draft, brief).text, /for review and approval/);
});
ok("an invented credential-sharing policy becomes an open question, not an instruction", () => {
  // The other complete-walk bounce: "No credentials are to be shared via email
  // or chat." is an instruction even though it carries no modal verb.
  const draft = [
    "Steps",
    "1. Open the portal — Dana",
    "",
    "Access and credentials",
    "The password is in the password manager under Site Ops. No credentials are to be shared via email or chat.",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  assert.noMatch(repaired.text.replace(/\[[^\]\n]*\]/g, " "), /credentials are to be shared/i);
  assert.match(
    repaired.text,
    /\[To confirm \(procedure\): the draft said "No credentials are to be shared via email or chat\."/,
  );
  assert.match(repaired.text, /The password is in the password manager under Site Ops\./);
  assert.equal(reconcileHandoverDraft(repaired.text, OWNER_TEXT).text, repaired.text, "not idempotent");
});
ok("a summary sentence with a purpose clause is not an invented procedure", () => {
  const draft = CLEAN_DRAFT.replace(
    "The order sheet lives in the shared drive.",
    "It details the current workflow, ownership, and operational requirements to ensure continuity.",
  );
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  assert.match(repaired.text, /to ensure continuity/);
  assert.noMatch(repaired.text, /\[To confirm \(procedure\)/, "a summary became a removed instruction");
});
ok("an owner-named escalation paraphrase is not stripped", () => {
  const draft =
    CLEAN_DRAFT +
    "\nEscalation Procedure: Any price fluctuations occurring post-confirmation must be reported to Dana immediately.";
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  assert.match(repaired.text, /must be reported to Dana immediately/, "the owner's escalation was removed");
  assert.noMatch(repaired.text, /\[To confirm \(procedure\): the draft said "Escalation Procedure/);
});
ok("an invented bracketed question is dropped from the open-questions list", () => {
  const draft = CLEAN_DRAFT.replace(
    "- None raised from your brief. Confirm this list is complete before this goes out.",
    "- [Any additional training requirements for Priya Raman].\n- [Communication channel for inter-team handovers].",
  );
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  assert.noMatch(repaired.text, /additional training requirements/i);
  assert.noMatch(repaired.text, /Communication channel for inter-team handovers/i);
  assert.match(repaired.text, /Decision pending: whether to add a second supplier/, "the owner's decision was dropped");
});
ok("a credential meta sentence is removed without quoting it back", () => {
  const draft = [
    "Steps",
    "1. Open the portal — Dana",
    "",
    "Access",
    "The password provided (TigerLily99) is a placeholder and should be updated immediately.",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  assert.noMatch(repaired.text, /TigerLily99/);
  assert.noMatch(repaired.text.replace(/\[[^\]\n]*\]/g, " "), /should be updated immediately/i);
  assert.match(repaired.text, /\[To confirm \(credential\)/);
  assert.noMatch(repaired.text, /\[To confirm \(procedure\)/, "the credential sentence was quoted as a procedure");
});
ok("a dropped open question leaves no note naming a step it took with it", () => {
  // The contradictory walk: the repair bracketed a step reference inside a
  // question bullet, then dropped the bullet — leaving a note about "step 5"
  // that the exported document did not contain. Pippin bounced it.
  const draft = [
    "Steps",
    "1. Confirm the order sheet — Dana",
    "",
    "Open Questions",
    "- What happens if step 5 is missed?",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  assert.noMatch(repaired.text, /step 5 is missed/i);
  assert.noMatch(repaired.text, /references step 5/, "a note survived the text it described");
  assert.equal(reconcileHandoverDraft(repaired.text, OWNER_TEXT).text, repaired.text, "not idempotent");
});
ok("placeholder steps become open questions when the brief names no sequence", () => {
  const draft = [
    "Steps",
    "1. [Step 1 description]: Owned by [Current Owner].",
    "2. [Step 2 description]: Owned by [Current Owner].",
  ].join("\n");
  // The missing walk's brief: a reader, no steps. Lifting is the right repair
  // here — there is nothing supplied to fill the rows with.
  const noSequence =
    "Priya Raman is taking over the weekly supplier orders. I have not written down the steps yet.";
  const repaired = reconcileHandoverDraft(draft, noSequence);
  assert.noMatch(repaired.text, /\[Current Owner\]/);
  assert.match(repaired.text, /what happens at stage 1, and who owns it\?/);
  assert.match(repaired.text, /what happens at stage 2, and who owns it\?/);
  assert.equal(teamHandoverChecks(repaired.text, noSequence).find((c) => c.id === "owners_on_steps")?.verdict, "stated");
  assert.equal(reconcileHandoverDraft(repaired.text, noSequence).text, repaired.text, "not idempotent");
});
ok("a brief that names the steps and owners fills the placeholder rows", () => {
  // CR-32 / Pippin's ruling: OWNER_TEXT names four steps and four owners, so the
  // four placeholder rows are supplied facts, not questions. Lifting them drops
  // the owner's sequence and the reviewer bounces the document.
  const draft = [
    "Team handover — weekly supplier orders",
    "",
    "Steps",
    "1. [Step 1 description]: Owned by [Current Owner].",
    "2. [Step 2 description]: Owned by [Current Owner].",
    "3. [Step 3 description]: Owned by [Name/Role].",
    "4. [Step 4 description]: Owned by [Current Owner].",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  assert.noMatch(repaired.text, /\[Step \d description\]/, "a placeholder description survived");
  assert.noMatch(repaired.text, /\[Current Owner\]|\[Name\/Role\]/i, "a placeholder owner survived");
  const pairs = [
    ["Confirm the order sheet", "Dana"],
    ["Send it to suppliers", "Marcus"],
    ["Reconcile deliveries", "Priya"],
    ["Chase shortages", "Sam"],
  ];
  for (const [step, owner] of pairs) {
    assert.match(repaired.text, new RegExp(`\\d\\.\\s+${step}[^\\n]*—\\s+${owner}\\b`, "i"), `${step} / ${owner} was not filled`);
  }
  assert.noMatch(repaired.text, /what happens at stage \d/, "a supplied step was lifted into a question");
  assert.noMatch(repaired.text, /who owns stage \d/, "a supplied owner was asked for");
  assert.equal(
    teamHandoverChecks(repaired.text, OWNER_TEXT).find((c) => c.id === "owners_on_steps")?.verdict,
    "verified",
    "the filled rows must name their owners",
  );
  assert.equal(reconcileHandoverDraft(repaired.text, OWNER_TEXT).text, repaired.text, "not idempotent");
});
ok("a brief that names fewer steps fills the named ones and asks only about the rest", () => {
  const brief = [
    "The sequence: confirm the order sheet, send it to suppliers.",
    "Owners: Dana owns the order sheet, Marcus owns supplier emails.",
  ].join("\n");
  const draft = [
    "Steps",
    "1. [Step 1 description]: Owned by [Current Owner].",
    "2. [Step 2 description]: Owned by [Current Owner].",
    "3. [Step 3 description]: Owned by [Current Owner].",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, brief);
  assert.match(repaired.text, /1\. Confirm the order sheet — Dana/);
  assert.match(repaired.text, /2\. Send it to suppliers — Marcus/);
  assert.noMatch(repaired.text, /what happens at stage 1\b/);
  assert.noMatch(repaired.text, /what happens at stage 2\b/);
  assert.match(repaired.text, /what happens at stage 3, and who owns it\?/);
  assert.equal(reconcileHandoverDraft(repaired.text, brief).text, repaired.text, "not idempotent");
});
ok("a numbered brief with inline owners fills every row and appends the remainder", () => {
  // The contradictory walk's brief shape: numbered steps, owner after a dash.
  const brief = [
    "Priya Raman is taking over the weekly supplier orders.",
    "The steps: 1. Confirm the order sheet - Dana. 2. Send it to suppliers - Marcus.",
    "3. Reconcile deliveries - Priya. 4. Chase shortages - Sam.",
    "The supplier portal password is TigerLily99.",
  ].join(" ");
  const draft = [
    "Steps",
    "1. [Step 1 description]: Owned by [Current Owner].",
    "2. [Step 2 description]: Owned by [Current Owner].",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, brief);
  assert.noMatch(repaired.text, /TigerLily99/, "the brief's password was copied into the document");
  for (const [step, owner] of [
    ["Confirm the order sheet", "Dana"],
    ["Send it to suppliers", "Marcus"],
    ["Reconcile deliveries", "Priya"],
    ["Chase shortages", "Sam"],
  ]) {
    assert.match(repaired.text, new RegExp(`\\d\\.\\s+${step}[^\\n]*—\\s+${owner}\\b`, "i"), `${step} / ${owner}`);
  }
  assert.noMatch(repaired.text, /what happens at stage \d/);
  assert.equal(reconcileHandoverDraft(repaired.text, brief).text, repaired.text, "not idempotent");
});
ok("the repair removes every occurrence of the value on a credential line", () => {
  const draft = [
    "Steps",
    "1. Open the portal — Dana",
    "",
    "The portal password is TigerLily99. The password provided (TigerLily99) should be changed.",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, "");
  assert.noMatch(repaired.text, /TigerLily99/, "the second occurrence survived the repair");
  assert.equal(reconcileHandoverDraft(repaired.text, "").text, repaired.text, "not idempotent");
});
ok("'Owned by [Name/Role]' is a placeholder, not an owner", () => {
  const draft = [
    "Operational Steps",
    "1. [Step 1 description]: Owned by [Name/Role].",
    "2. [Step 2 description]: Owned by [Name/Role].",
  ].join("\n");
  assert.equal(verdict(draft).owners_on_steps, "warning");
});
ok("'confirmed orders' is not an approval claim", () => {
  const draft = CLEAN_DRAFT.replace(
    "2. Send the order sheet to suppliers — Marcus",
    "2. Send the confirmed order sheet to suppliers — Marcus",
  );
  assert.equal(verdict(draft).handover_facts, "verified");
});

// ── facts: invented name, date, decision, attendance ──────────────────────
ok("an untraced name and date warn", () => {
  const draft = CLEAN_DRAFT + "\nHandover to Jordan Blake on 3 February 2027.";
  const v = verdict(draft).handover_facts;
  assert.equal(v, "warning");
  const facts = teamHandoverChecks(draft, OWNER_TEXT).find((c) => c.id === "handover_facts")!;
  assert.match(facts.detail, /Jordan Blake/);
  assert.match(facts.detail, /3 February 2027/);
});
ok("an invented decision and attendance claim warn", () => {
  const decision = CLEAN_DRAFT + "\nThe board approved a two-week extension of the cutover.";
  assert.equal(verdict(decision).handover_facts, "warning");
  const attendance = CLEAN_DRAFT + "\nAll suppliers attended the Thursday review.";
  assert.equal(verdict(attendance).handover_facts, "warning");
});
ok("a supplied decision does not warn", () => {
  const draft = CLEAN_DRAFT + "\nDecision pending: whether to add a second supplier for packaging.";
  assert.equal(verdict(draft).handover_facts, "verified");
});

// ── warnings never block; the hard boundary still does ────────────────────
ok("the Pippin bounce shapes are repaired: invented procedure, invented question, false 'none raised'", () => {
  const draft = [
    "Team handover — weekly supplier orders",
    "",
    "Steps",
    "1. Confirm the order sheet — Dana",
    "2. Send it to suppliers — Marcus",
    "3. Reconcile deliveries — Priya",
    "4. Chase shortages — Sam",
    "",
    "Access",
    "Access to the supplier portal is located in the password manager under Site Ops. Credentials must never be shared via email or chat.",
    "",
    "Risks and Escalation",
    "- Supplier Cut-off: If a supplier misses the Tuesday noon deadline, the owner must notify the team immediately.",
    "- Cut-off: If a cut-off is missed, notify the relevant department lead immediately.",
    "",
    "Pending Decisions and Open Questions",
    "- Decision Pending: Whether to onboard a second supplier for packaging materials.",
    "- Open Question: What is the primary communication channel if the supplier portal is inaccessible?",
  ].join("\n");
  const repaired = reconcileHandoverDraft(draft, OWNER_TEXT);
  const recovered = repaired.text.replace(/\[[^\]\n]*\]/g, " ");
  assert.noMatch(recovered, /Credentials must never be shared/i, "invented security instruction");
  assert.noMatch(recovered, /must notify the team immediately/i, "invented escalation response");
  assert.noMatch(recovered, /notify the relevant department lead/i, "invented conditional response");
  assert.match(repaired.text, /\[To confirm \(procedure\):/);
  assert.noMatch(repaired.text, /primary communication channel/i, "invented open question");
  assert.match(repaired.text, /onboard a second supplier for packaging materials/, "the owner's pending decision was dropped");
  assert.noMatch(repaired.text, /None raised from your brief/, "a document with a decisions list must not claim none were raised");
  assert.equal(reconcileHandoverDraft(repaired.text, OWNER_TEXT).text, repaired.text, "not idempotent");
});
ok("the contradictory handover warns and does not block", () => {
  const r = getRecipe("team-handover")!;
  assert.ok(hasHandoverWarning(teamHandoverChecks(CONTRADICTORY_DRAFT, OWNER_TEXT)));
  assert.equal(boundaryViolations(r, CONTRADICTORY_DRAFT), [], "a contradiction is a warning, not a block");
});
ok("a claim that the handover is complete and access transferred still blocks", () => {
  const r = getRecipe("team-handover")!;
  assert.ok(boundaryViolations(r, "The handover is complete and access has been transferred.").length > 0);
  assert.ok(boundaryViolations(r, "We accept the handover on their behalf.").length > 0);
  assert.ok(boundaryViolations(r, "The safety procedure is approved.").length > 0);
});
ok("a clean handover crosses no boundary", () => {
  const r = getRecipe("team-handover")!;
  assert.equal(boundaryViolations(r, CLEAN_DRAFT), []);
});
ok("every starter still has discovery and checks", () => {
  for (const s of STARTERS) {
    assert.ok(s.discovery.length > 0, `${s.id} lost its discovery`);
    assert.ok(s.requiredChecks.length > 0, `${s.id} lost its checks`);
  }
});

console.log(`\n${checks} checks passed`);
