/**
 * #542 — the false-delivery guard rewrites the claim, not the turn.
 *
 * Measured on production, 2026-12-01, on two different models: a person sent
 * "The budget is £12,000 and the rollout starts 12 January. Priya signs off."
 * and the bubble came back as "I did not actually produce anything that turn,
 * so nothing was saved to your Library." The guard had matched one delivery
 * phrase somewhere in the reply and replaced the WHOLE reply — so the facts the
 * person had just supplied, and any acknowledgement of them, were deleted. A
 * disclaimer about a Library nobody mentioned is not the honest answer; it is a
 * second wrong answer.
 *
 * The regression this file exists for: **on a turn with no deliverable, a reply
 * that contains a delivery phrase must still mention every fact the person just
 * supplied.** The canned line survives only as the fallback for a reply that
 * was nothing but the claim.
 *
 * Run: `npx tsx scripts/test-delivery-claims.ts` (wired into `test:ci`).
 */
import { readFileSync } from "node:fs";
import {
  claimsDelivery,
  withoutDeliveryClaims,
  deliveryDisclaimer,
} from "../src/lib/buzzy/deliveryClaims";

let failures = 0;
function expect(label: string, actual: unknown, want: unknown) {
  if (actual === want) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label} — got ${JSON.stringify(actual)}, want ${JSON.stringify(want)}`);
  }
}

/** Exactly what `server.ts` does on a false-delivery turn. */
function guard(reply: string, reason = ""): string {
  return withoutDeliveryClaims(reply) || deliveryDisclaimer(reason);
}

console.log("what counts as a delivery claim:");
expect("'saved the document to your Library' is a claim", claimsDelivery("I've saved the updated document to your Library."), true);
expect("'The track is in your Library' is a claim", claimsDelivery("The track is in your Library."), true);
expect("'ready for your approval' is a claim", claimsDelivery("Your site plan is ready for your approval."), true);
expect("'I've created it' is a claim", claimsDelivery("I've created it, with the four pages you asked for."), true);
expect("a failure report is not a claim", claimsDelivery("I couldn't save it — the export failed."), false);
expect("a denial is not a claim", claimsDelivery("Nothing was saved to your Library."), false);
expect("a plain acknowledgement is not a claim", claimsDelivery("Noted: £12,000, 12 January, Priya signs off."), false);

console.log("the fact the person just supplied survives the guard (#542):");
{
  const supplied = ["£12,000", "12 January", "Priya"];
  const reply =
    "Noted — the budget is £12,000 and the rollout starts 12 January. Priya signs off. " +
    "I've saved the updated document to your Library.";
  const out = guard(reply);
  for (const fact of supplied) expect(`"${fact}" is still in the reply`, out.includes(fact), true);
  expect("the Library claim is gone", /librar/i.test(out), false);
  expect("the answer was not replaced by the disclaimer", out === deliveryDisclaimer(), false);
  expect("nothing was added", out, "Noted — the budget is £12,000 and the rollout starts 12 January. Priya signs off.");
}

console.log("a fact packed into the claiming sentence still survives:");
{
  const out = guard("The budget is £12,000 and I've saved it to your Library.");
  expect("the fact clause is kept", out.includes("£12,000"), true);
  expect("the claim clause is gone", /librar/i.test(out), false);
  expect("the result reads as a sentence", out, "The budget is £12,000.");
}

console.log("a stripped Library clause restores its own sentence boundary:");
{
  const phrase = "The storyboard lands on your Idea Board and in your Library. Scene 1 is already watchable there now.";
  expect("the first sentence ends before Scene 1", guard(phrase),
    "The storyboard lands on your Idea Board. Scene 1 is already watchable there now.");
  expect("a comma before a stripped clause does not become comma-period",
    guard("The scene is on the board, and I've saved it to your Library. It opens there."),
    "The scene is on the board. It opens there.");
  expect("an unpunctuated surviving line is not given the claim's terminal punctuation",
    guard("The scene is on the board. I've saved it to your Library!"),
    "The scene is on the board.");
}

console.log("a list keeps its items and loses only the claim line:");
{
  const reply = [
    "Here's what I understood:",
    "- Budget: £12,000",
    "- Rollout starts 12 January",
    "- Priya signs off",
    "",
    "I've saved the updated document to your Library.",
  ].join("\n");
  const out = guard(reply);
  expect("all three items are kept", ["£12,000", "12 January", "Priya"].every((fact) => out.includes(fact)), true);
  expect("bullet markers are kept", (out.match(/^- /gm) ?? []).length, 3);
  expect("the claim line is gone", /librar/i.test(out), false);
}

console.log("the shapes #554 measured are claims, and no partial claim survives:");
{
  const rows = [
    "it's ready for your approval.",
    "Your report has been saved.",
    "I've created the document and it's ready for your approval.",
    "The draft is saved and it's in your Library.",
  ];
  for (const row of rows) {
    expect(`${JSON.stringify(row)} is a claim`, claimsDelivery(row), true);
    const out = guard(row);
    expect(`${JSON.stringify(row)} leaves no claim behind`, claimsDelivery(out), false);
    expect(`${JSON.stringify(row)} is the disclaimer, nothing partial`, out, deliveryDisclaimer());
  }
  // The noun is the shape, not a list: every one of these names a different thing.
  for (const noun of ["report", "proposal", "plan", "draft", "summary", "spreadsheet", "deck", "invoice"]) {
    expect(`"your ${noun} has been saved" is a claim`, claimsDelivery(`Your ${noun} has been saved.`), true);
  }
  // The contraction and the possessive form are the same claim as the full one.
  expect("'it's ready' is the same claim as 'it is ready'", claimsDelivery("It's ready for your approval."), true);
  expect("'the document's saved' is a claim", claimsDelivery("The document's saved."), true);
  // A fact beside a contraction claim still survives it.
  {
    const out = guard("The budget is £12,000 and it's ready for your approval.");
    expect("the fact survives the contraction claim", out.includes("£12,000"), true);
    expect("nothing about approval is left", /ready|approval/i.test(out), false);
  }
  // A denial, a failure or a promise is not a claim, whatever shape it borrows.
  expect("a denial with the shape is not a claim", claimsDelivery("The report isn't saved — the export failed."), false);
  expect("a failure with the shape is not a claim", claimsDelivery("Your document could not be saved."), false);
  expect("a future promise is not a claim", claimsDelivery("Your report will be saved once you approve it."), false);
}

console.log("a Honey balance is not a delivery claim (#564):");
{
  // The guard's shelf phrase said "in/to your|the (library|drops)". "Drops" is the
  // Honey wallet, so every ordinary balance sentence was rewritten into the Library
  // disclaimer — the answer to "how much Honey do I have?" was "I did not actually
  // produce anything that turn." The shelf is the Library; the wallet is not a shelf.
  const wallet = [
    "You have 20 Honey left in your Drops.",
    "There is enough Honey in your Drops to run this.",
    "Check the balance in your Drops.",
  ];
  for (const row of wallet) {
    expect(`${JSON.stringify(row)} is not a claim`, claimsDelivery(row), false);
    expect(`${JSON.stringify(row)} is left unchanged by the guard`, guard(row), row);
  }
  // Widening the shape must not cost the real shelf phrase it was doing work for.
  expect("'in your Library' is still a claim", claimsDelivery("The track is in your Library."), true);
  expect("'saved to your Library' is still a claim", claimsDelivery("I've saved the deck to your Library."), true);
}

console.log("a reply that was nothing but the claim still gets the true line:");
{
  const out = guard("I've saved the updated document to your Library.");
  expect("the fallback is the canned line", out, deliveryDisclaimer());
  expect("it says what did not happen", /did not actually produce anything/.test(out), true);
  expect("why-audio-is-missing is carried through", guard("Your track is in your Library.", " Music generation is not configured on this deployment, so no track was produced.").includes("Music generation is not configured"), true);
}

console.log("an honest reply is untouched:");
{
  const honest = "The budget is £12,000 and the rollout starts 12 January. Priya signs off.";
  expect("no claim, no rewrite", withoutDeliveryClaims(honest), honest);
  expect("the disclaimer is not used", guard(honest), honest);
}

console.log("the server uses the strip, and the canned line is only the fallback:");
{
  const server = readFileSync("src/lib/buzzy/server.ts", "utf8");
  expect(
    "the guard asks the same predicate the strip uses",
    /claimsDelivery\(finalReply\) &&\s*deliveryClaimIsFalse\(\{ document: deliversThisTurn, audio: Boolean\(renderedAudio\), image: Boolean\(renderedImage\) \}\)/.test(server),
    true,
  );
  expect("it strips the claim", /const kept = withoutDeliveryClaims\(finalReply\);/.test(server), true);
  expect("the canned line is the fallback", /finalReply = kept \|\| deliveryDisclaimer\(reason\);/.test(server), true);
  expect(
    "the inline whole-reply replacement has not come back",
    /"I did not actually produce anything that turn/.test(server),
    false,
  );
}

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("delivery claims: all checks passed");
