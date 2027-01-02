#!/usr/bin/env tsx
/**
 * #21097 item 4 (buzzygrok-approved, brief #21088 option 1):
 *  - settleDraftActionClaims: ungrounded first-person completed-action claims
 *    ("I have reviewed your account.") leave an outbound draft; claims the owner
 *    stated or the conversation context supports are kept; translations,
 *    explanations and non-draft replies are byte-identical; it runs
 *    independently of settleDraftNegativeFacts.
 *  - stripDraftOnlyTrailingTag: on an EXPLICIT draft-only ask, a FINAL
 *    standalone paragraph exactly "This draft." (or "Word file." when no Word
 *    file was requested) is stripped; closings like "Thanks" never are.
 *  - server.ts wiring: both settle sites run the new guards after the
 *    negative-fact settle, with conversation context passed in.
 *  - ONE_PERSONA carries the draft-only prompt instruction.
 * Pure offline tests only — no network, no model.
 *
 *   npx tsx scripts/test-sweep-draft-tail-action-claims.ts
 */
import { readFileSync } from "node:fs";
import {
  isExplicitDraftOnlyAsk,
  isOutboundDraftAsk,
  settleDraftActionClaims,
  settleDraftNegativeFacts,
  stripDraftOnlyTrailingTag,
} from "../src/lib/buzzy/draftPartyGuard";
import { ONE_PERSONA } from "../src/lib/buzzy/oneMode";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const PLUMBER_ONLY_ASK =
  "write me a short message i can give to my plumber about this job. The customer's name is Lena Ortiz, 48 Birch Lane, leaking kitchen sink pipe. Just show me the draft only.";
const PLUMBER_ASK =
  "write me a short message i can give to my plumber about this job. The customer's name is Lena Ortiz, 48 Birch Lane, leaking kitchen sink pipe.";
const CLEAN_DRAFT =
  "Hello,\n\nThere's a leaking kitchen sink pipe at 48 Birch Lane — can you come take a look this week?\n\nThanks";

// ── 1. Trailing-tag rule ─────────────────────────────────────────────────

check("isExplicitDraftOnlyAsk: 'Just show me the draft only.' is explicit", isExplicitDraftOnlyAsk(PLUMBER_ONLY_ASK) === true);
check("isExplicitDraftOnlyAsk: plain draft ask is NOT draft-only", isExplicitDraftOnlyAsk(PLUMBER_ASK) === false);
check("isExplicitDraftOnlyAsk: 'draft only' counts", isExplicitDraftOnlyAsk("draft only please") === true);
check("isExplicitDraftOnlyAsk: 'show only the draft' counts", isExplicitDraftOnlyAsk("show only the draft") === true);
check("isExplicitDraftOnlyAsk: 'just the draft' counts", isExplicitDraftOnlyAsk("just the draft") === true);
check("isExplicitDraftOnlyAsk: 'draft in chat only' counts", isExplicitDraftOnlyAsk("draft in chat only") === true);
check("isExplicitDraftOnlyAsk: 'write a reply to Sam' is not draft-only", isExplicitDraftOnlyAsk("write a reply to Sam about the delay") === false);

{
  const tagged = CLEAN_DRAFT + "\n\nThis draft.";
  const r = stripDraftOnlyTrailingTag(tagged, PLUMBER_ONLY_ASK);
  check("explicit draft-only + trailing 'This draft.' is stripped", r.text === CLEAN_DRAFT && r.fired.includes("draft_only_trailing_tag"), r.text);
}
{
  const tagged = CLEAN_DRAFT + "\n\nWord file.";
  const r = stripDraftOnlyTrailingTag(tagged, PLUMBER_ONLY_ASK);
  check("explicit draft-only + trailing 'Word file.' is stripped when no Word ask", r.text === CLEAN_DRAFT && r.fired.length === 1, r.text);
}
{
  const ask = PLUMBER_ONLY_ASK.replace("Just show me the draft only.", "Save it as a Word file. Just show me the draft only.");
  const tagged = CLEAN_DRAFT + "\n\nWord file.";
  const r = stripDraftOnlyTrailingTag(tagged, ask);
  check("explicit draft-only + 'Word file.' KEPT when owner requested a Word file", r.text === tagged && r.fired.length === 0, r.text);
}
{
  const tagged = CLEAN_DRAFT + "\n\nThis draft.";
  const r = stripDraftOnlyTrailingTag(tagged, PLUMBER_ASK); // ordinary ask, NOT draft-only
  check("non-draft-only ask + 'This draft.' KEPT", r.text === tagged && r.fired.length === 0, r.text);
}
for (const closing of ["Thanks", "Thanks,", "Best,", "Best regards"]) {
  const tagged = CLEAN_DRAFT + "\n\n" + closing;
  const r = stripDraftOnlyTrailingTag(tagged, PLUMBER_ONLY_ASK);
  check(`closing '${closing}' is never stripped`, r.text === tagged && r.fired.length === 0, r.text);
}
{
  // Tag not at the very end: never touched.
  const mid = "Hello,\n\nThis draft.\n\nThere's a leak at 48 Birch Lane.\n\nThanks";
  const r = stripDraftOnlyTrailingTag(mid, PLUMBER_ONLY_ASK);
  check("'This draft.' mid-text is never touched", r.text === mid && r.fired.length === 0, r.text);
}
{
  // Similar-but-not-exact paragraphs are not fuzzy-matched.
  const near = CLEAN_DRAFT + "\n\nThis is the draft.";
  const r = stripDraftOnlyTrailingTag(near, PLUMBER_ONLY_ASK);
  check("near-miss 'This is the draft.' is KEPT (exact means exact)", r.text === near && r.fired.length === 0, r.text);
}
{
  const r = stripDraftOnlyTrailingTag(CLEAN_DRAFT, PLUMBER_ONLY_ASK);
  check("clean draft ending in 'Thanks' is byte-identical", r.text === CLEAN_DRAFT && r.fired.length === 0, r.text);
}

// ── 2. Action-claim guard ────────────────────────────────────────────────

const SAM_ASK = "Write an unsent reply to my customer Sam. Notes: the order hasn't shipped, the delivery date is unknown, and no 20% discount was approved. Just show the draft.";
const CLEAN_REPLY_ASK = "Write a short reply to Sam confirming the plumber visit on Thursday.";

{
  // Fires on a CLEAN draft with zero negative-fact words.
  const draft = "Hi Sam,\n\nI have reviewed your account. The visit is booked for Thursday.\n\nThanks";
  const r = settleDraftActionClaims(draft, CLEAN_REPLY_ASK);
  check("ungrounded 'I have reviewed your account.' is removed", !r.text.includes("reviewed") && r.fired.includes("draft_action_claims"), r.text);
  check("clean draft's real content survives the removal", r.text.includes("The visit is booked for Thursday.") && r.text.includes("Thanks"), r.text);
}
{
  const draft = "Hi Sam,\n\nI have checked your account.\n\nThanks";
  const r = settleDraftActionClaims(draft, CLEAN_REPLY_ASK);
  check("ungrounded 'I have checked your account.' is removed", !r.text.includes("checked") && r.fired.length === 1, r.text);
}
{
  // #21120 item 6: COMPOUND sentences are preserved byte-identical — removing
  // them would destroy the second clause's facts (reviewer: "removed the whole
  // sentence, including the fact that the order hasn't shipped").
  const draft = "Hi Sam,\n\nI checked the account records this morning and everything is in order.\n\nThanks";
  const r = settleDraftActionClaims(draft, CLEAN_REPLY_ASK);
  check("compound 'I checked the account records … and everything is in order.' is KEPT byte-identical", r.text === draft && r.fired.length === 0, r.text);
}
{
  const draft = "Hi Sam,\n\nI verified your file.\n\nThanks";
  const r = settleDraftActionClaims(draft, CLEAN_REPLY_ASK);
  check("ungrounded 'I verified your file.' is removed", !r.text.includes("verified") && r.fired.length === 1, r.text);
}
{
  // #21120 item 6: "X and confirmed Y" is COMPOUND — the reviewer rejected
  // removing such sentences; single-clause declaratives only.
  const draft = "Hi Sam,\n\nI looked into your case and confirmed the balance is correct.\n\nThanks";
  const r = settleDraftActionClaims(draft, CLEAN_REPLY_ASK);
  check("compound 'I looked into your case and confirmed …' is KEPT byte-identical", r.text === draft && r.fired.length === 0, r.text);
}
{
  // The single-clause form of the same claim IS removed.
  const draft = "Hi Sam,\n\nI looked into your case.\n\nThanks";
  const r = settleDraftActionClaims(draft, CLEAN_REPLY_ASK);
  check("single-clause 'I looked into your case.' is removed", !r.text.includes("looked into") && r.fired.length === 1, r.text);
}
{
  // Owner-stated claim survives.
  const ask = "Write a reply to Sam. I reviewed their account yesterday, so say that in the reply.";
  const draft = "Hi Sam,\n\nI have reviewed your account. Everything looks fine.\n\nThanks";
  const r = settleDraftActionClaims(draft, ask);
  check("owner-stated claim 'I have reviewed your account.' is KEPT", r.text === draft && r.fired.length === 0, r.text);
}
{
  // Context-stated claim survives.
  const draft = "Hi Sam,\n\nI have reviewed your account. Everything looks fine.\n\nThanks";
  const r = settleDraftActionClaims(draft, CLEAN_REPLY_ASK, "Them: yes please mention it. BeeZilla: I reviewed your account earlier and it's all fine.");
  check("context-stated claim is KEPT when the conversation already said it", r.text === draft && r.fired.length === 0, r.text);
}
{
  // Promises and negations are never claims of completed action.
  const promise = "Hi Sam,\n\nI will check this tomorrow and get back to you.\n\nThanks";
  const r1 = settleDraftActionClaims(promise, CLEAN_REPLY_ASK);
  check("promise 'I will check this' is untouched", r1.text === promise && r1.fired.length === 0, r1.text);
  const negation = "Hi Sam,\n\nI haven't shipped the order yet.\n\nThanks";
  const r2 = settleDraftActionClaims(negation, SAM_ASK);
  check("negation 'I haven't shipped the order yet.' is untouched", r2.text === negation && r2.fired.length === 0, r2.text);
  const recap = "Hi Sam,\n\nI reviewed the notes you gave me and drafted this reply from them.\n\nThanks";
  const r3 = settleDraftActionClaims(recap, CLEAN_REPLY_ASK);
  check("owner-sourced recap 'I reviewed the notes you gave me …' is untouched", r3.text === recap && r3.fired.length === 0, r3.text);
}
{
  // Runs alongside settleDraftNegativeFacts without disturbing negative facts.
  const draft = "Hi Sam,\n\nI have reviewed your account.\n\nThe order hasn't shipped and there is no confirmed delivery date. No 20% discount has been approved.\n\nThanks";
  const afterNeg = settleDraftNegativeFacts(draft, SAM_ASK);
  const afterClaims = settleDraftActionClaims(afterNeg.text, SAM_ASK);
  check("negative-fact settle still runs cleanly before the claim guard", afterNeg.fired.length === 0 || afterNeg.text.includes("hasn't shipped"), afterNeg.text);
  check("claim guard removes the claim but keeps 'hasn't shipped'", !afterClaims.text.includes("reviewed") && afterClaims.text.includes("hasn't shipped"), afterClaims.text);
  check("claim guard keeps 'no confirmed delivery date'", afterClaims.text.includes("no confirmed delivery date"), afterClaims.text);
  check("claim guard keeps 'No 20% discount has been approved.'", afterClaims.text.includes("No 20% discount has been approved."), afterClaims.text);
}
{
  // Translations, explanations and non-draft replies are byte-identical.
  const draft = "Hola Sam, he revisado tu cuenta. Todo está bien.";
  const transAsk = "Translate this reply to Spanish: Hi Sam, I have reviewed your account. Everything is fine.";
  const rt = settleDraftActionClaims(draft, transAsk);
  check("translation ask leaves the reply byte-identical", rt.text === draft && rt.fired.length === 0, rt.text);
  const explainAsk = "Explain why the delivery date is unknown in this reply about Sam.";
  const re = settleDraftActionClaims(draft, explainAsk);
  check("explanation ask leaves the reply byte-identical", re.text === draft && re.fired.length === 0, re.text);
  const plainText = "Sam's order status: pending shipment, no confirmed delivery date.";
  const rp = settleDraftActionClaims(plainText, "What is the status of Sam's order?");
  check("non-draft reply is byte-identical", rp.text === plainText && rp.fired.length === 0, rp.text);
  check("isOutboundDraftAsk: translation ask is not a draft ask (gate holds)", isOutboundDraftAsk(transAsk) === false);
  check("isOutboundDraftAsk: explanation ask is not a draft ask (gate holds)", isOutboundDraftAsk(explainAsk) === false);
}

// ── 2b. #21120 item 6: reviewer failure repros (exact outputs) ────────────

{
  // Repro 1: negated context must NOT count as grounding.
  const draft = "I have reviewed your account.";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer only", "I have not reviewed the account yet.");
  check("#21120-6 negated context does not ground: ungrounded claim REMOVED", !r.text.includes("reviewed") && r.fired.includes("draft_action_claims"), JSON.stringify(r.text));
}
{
  // Repro 2: compound sentence with a second fact is preserved byte-identical.
  const draft = "I reviewed your account, and your order hasn't shipped.";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer.");
  check("#21120-6 compound '…and your order hasn't shipped.' is BYTE-IDENTICAL", r.text === draft && r.fired.length === 0, JSON.stringify(r.text));
}
{
  // Repro 3: conditional prefix is preserved byte-identical (never 'If').
  const draft = "If I checked your account correctly, the order is pending.";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer.");
  check("#21120-6 conditional 'If I checked…' is BYTE-IDENTICAL (never 'If')", r.text === draft && r.fired.length === 0, JSON.stringify(r.text));
}
{
  // Repro 4: interrogative frame is preserved byte-identical (never truncated).
  const draft = "Could you tell me whether I confirmed your file?";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer.");
  check("#21120-6 interrogative '…whether I confirmed your file?' is BYTE-IDENTICAL", r.text === draft && r.fired.length === 0, JSON.stringify(r.text));
}
{
  // Two standalone sentences: only the claim goes, the order fact stays clean.
  const draft = "I have reviewed your account. Your order hasn't shipped.";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer.");
  check("#21120-6 mixed standalone sentences: claim removed, fact kept exactly", r.text === "Your order hasn't shipped." && r.fired.length === 1, JSON.stringify(r.text));
}
{
  // Pure ungrounded standalone claim removed alongside negative facts.
  const draft = "I have reviewed your account.\n\nNo 20% discount has been approved.";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer. Notes: no 20% discount was approved.");
  check("#21120-6 standalone claim removed, negative-fact sentence kept", !r.text.includes("reviewed") && r.text === "No 20% discount has been approved." && r.fired.length === 1, JSON.stringify(r.text));
}

// ── 2c. #21120 item 6: preservation + grounding hardening ─────────────────

{
  // Question/conditional/subordinate frames in the draft are never claims.
  const ask = "Draft a reply to the customer.";
  for (const draft of [
    "Did I review your account? Please advise.",
    "Whether I confirmed your file is unclear to me.",
    "When I checked the account, everything looked fine.",
    "I will check your account tomorrow.",
    "I have not reviewed your account yet.",
    "Could you confirm the file yourself?",
  ]) {
    const r = settleDraftActionClaims(draft, ask);
    check(`preserved byte-identical: ${JSON.stringify(draft)}`, r.text === draft && r.fired.length === 0, JSON.stringify(r.text));
  }
}
{
  // Positive grounding still works: owner states it in the ask.
  const draft = "Hi Sam,\n\nI have reviewed your account.\n\nThanks";
  const r = settleDraftActionClaims(draft, "Write a reply to Sam. I reviewed their account yesterday, so say that in the reply.");
  check("positive owner-stated grounding keeps the claim", r.text === draft && r.fired.length === 0, r.text);
}
{
  // Positive grounding still works: conversation context states it affirmatively.
  const draft = "Hi Sam,\n\nI have reviewed your account.\n\nThanks";
  const r = settleDraftActionClaims(draft, "Write a short reply to Sam.", "Owner: yes — I have reviewed the account, mention it in the reply.");
  check("positive context-stated grounding keeps the claim", r.text === draft && r.fired.length === 0, r.text);
}
{
  // Negated context still does not ground even when the verb+noun appears.
  const draft = "I have checked your file.";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer.", "I haven't checked the file yet, and I never reviewed the account.");
  check("denied context verbs ('haven't checked', 'never reviewed') do not ground", !r.text.includes("checked") && r.fired.length === 1, JSON.stringify(r.text));
}
{
  // Bullet list item: whole bullet line removed cleanly, no dangling "- ".
  const draft = "Notes:\n- I have reviewed your account.\n- The visit is booked for Thursday.";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer.");
  check("bullet claim line removed cleanly (no orphan bullet)", r.text === "Notes:\n- The visit is booked for Thursday." && r.fired.length === 1, JSON.stringify(r.text));
}
{
  // Standalone claim on its own line: no orphan blank runs left behind.
  const draft = "Hi Sam,\n\nI have reviewed your account.\n\nThanks for your patience.";
  const r = settleDraftActionClaims(draft, "Draft a reply to the customer.");
  check("own-line claim removed without orphan blank runs", r.text === "Hi Sam,\n\nThanks for your patience." && r.fired.length === 1, JSON.stringify(r.text));
}

// ── 3. server.ts wiring pins ─────────────────────────────────────────────

{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  const callSites = serverSrc.split("\n").filter((l) => l.includes("settleDraftActionClaims(") && l.includes("cleanReply"));
  check("server.ts calls settleDraftActionClaims at both settle sites", callSites.length === 2, `${callSites.length} call sites`);
  check("both call sites pass conversation context", callSites.every((l) => /draftContext\)/.test(l) || /DraftContext\)/.test(l)), callSites.join(" | "));
  const tagSites = serverSrc.split("\n").filter((l) => l.includes("stripDraftOnlyTrailingTag(") && l.includes("cleanReply"));
  check("server.ts calls stripDraftOnlyTrailingTag at both settle sites", tagSites.length === 2, `${tagSites.length} call sites`);
  // Both guards run AFTER the negative-fact settle at each site.
  const negIdx = [...serverSrc.matchAll(/settleDraftNegativeFacts\(/g)].map((m) => m.index ?? 0);
  const claimIdx = [...serverSrc.matchAll(/cleanReply = settleDraftActionClaims\(/g)].map((m) => m.index ?? 0);
  const tagIdx = [...serverSrc.matchAll(/cleanReply = stripDraftOnlyTrailingTag\(/g)].map((m) => m.index ?? 0);
  check("every action-claim call follows a negative-fact settle", claimIdx.every((ci) => negIdx.some((ni) => ni < ci)), JSON.stringify({ negIdx, claimIdx }));
  check("every trailing-tag call follows an action-claim call", tagIdx.every((ti) => claimIdx.some((ci) => ci < ti && ti - ci < 400)), JSON.stringify({ claimIdx, tagIdx }));
  check("conversation context is history-derived at both sites", /const draftContext = history\.map/.test(serverSrc) && /const lateDraftContext = history\.map/.test(serverSrc));
}

// ── 4. ONE_PERSONA prompt instruction ────────────────────────────────────

check("ONE_PERSONA carries the draft-only ends-with-the-draft rule", /DRAFT-ONLY ENDS WITH THE DRAFT/.test(ONE_PERSONA));
check("ONE_PERSONA forbids 'This draft.'/'Word file.' meta closings", /never a closing line like "This draft\." or "Word file\."/.test(ONE_PERSONA));
check("ONE_PERSONA forbids unstated action claims in drafts", /never claims an action you did not do or they did not state/.test(ONE_PERSONA));

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall draft-tail-action-claims checks passed");