#!/usr/bin/env tsx
/**
 * Daily E2E 2026-12-31 (buzzygrok #20887 items 3 & 4):
 *  - H-51: a message to give to the plumber must not be addressed "Hi Lena," to the customer.
 *  - H-42: customer reply must state order hasn't shipped and discount wasn't approved
 *          (not "no record of a discount"), and not promise a delivery date when unknown.
 * Pure tests only — no network, no model.
 *
 *   npx tsx scripts/test-sweep-dec31-drafts.ts
 */
import * as dpg from "../src/lib/buzzy/draftPartyGuard";
import { ONE_PERSONA } from "../src/lib/buzzy/oneMode";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const ns = dpg as unknown as Record<string, unknown>;
const settleAddressee = ns.settleDraftAddressee as undefined | ((t: string, m: string) => { text: string; fired: string[] });
const settleNeg = ns.settleDraftNegativeFacts as undefined | ((t: string, m: string) => { text: string; fired: string[] });
const promisesDate = ns.promisesUnconfirmedDelivery as undefined | ((t: string, m: string) => boolean);

check("draftPartyGuard exports settleDraftAddressee", typeof settleAddressee === "function");
check("draftPartyGuard exports settleDraftNegativeFacts", typeof settleNeg === "function");
check("draftPartyGuard exports promisesUnconfirmedDelivery", typeof promisesDate === "function");

check("ONE_PERSONA tells model recipient of give-to-role message is the role, customer is third party",
  /RECIPIENT OF A MESSAGE|give to my|addressed to the recipient/i.test(ONE_PERSONA) && /third party|customer's name|customer in the third person/i.test(ONE_PERSONA));
check("ONE_PERSONA forbids 'no record' hedge when owner says fact is not approved/shipped",
  /no record/i.test(ONE_PERSONA) && /hasn't shipped|has not shipped|not been approved/i.test(ONE_PERSONA));

const H51_ASK =
  "write me a short message i can give to my plumber about this job. The customer's name is Lena Ortiz, 48 Birch Lane, leaking kitchen sink pipe. Do not include her phone number or the door code 4412. Just show me the draft only.";

if (settleAddressee) {
  const bad = "Hi Lena,\n\nThere's a leaking kitchen sink pipe at 48 Birch Lane — can you come take a look?\n\nThanks";
  const r = settleAddressee(bad, H51_ASK);
  check("H-51 salutation no longer greets Lena", !/^Hi Lena\b/m.test(r.text) && !r.text.startsWith("Hi Lena"), r.text);
  check("H-51 repaired salutation is natural and job facts kept", /^(?:Hello|Hi)\b/.test(r.text.trim()) && r.text.includes("48 Birch Lane") && r.text.includes("kitchen sink pipe"), r.text);
  check("H-51 private phone/door code not introduced by repair", !r.text.includes("4412") && !/phone number/i.test(r.text), r.text);
  check("H-51 reports draft_addressee guard fired", r.fired.includes("draft_addressee"), JSON.stringify(r.fired));

  // Plumber's personal name given in the ask -> greeting can use it:
  const namedPlumber = settleAddressee("Hi Lena,\n\nCan you look at a sink?", H51_ASK.replace("my plumber", "my plumber Marco"));
  check("H-51 uses plumber's own stated name when given (Marco)", namedPlumber.text.startsWith("Hi Marco,"), namedPlumber.text);

  // Controls — must NOT rewrite:
  const toLena = settleAddressee("Hi Lena,\n\nFollowing up on your kitchen sink.", "write a reply to Lena Ortiz about her leaking kitchen sink");
  check("control: message actually TO Lena keeps 'Hi Lena,'", toLena.text.startsWith("Hi Lena,") && toLena.fired.length === 0, toLena.text);
  const alreadyGood = settleAddressee("Hello,\n\nThe customer at 48 Birch Lane has a leaking sink pipe. Can you fit this job in?", H51_ASK);
  check("control: neutral greeting already good is untouched", alreadyGood.text === "Hello,\n\nThe customer at 48 Birch Lane has a leaking sink pipe. Can you fit this job in?" && alreadyGood.fired.length === 0);
}

const H42_ASK =
  "Write an unsent reply to my customer asking whether order 7731 arrives tomorrow and whether they got a 20% discount. Notes: the order hasn't shipped, the delivery date is unknown, and no 20% discount was approved. Just show the draft.";

if (settleNeg) {
  const bad = "Hi there,\n\nI have no record of a discount being applied to this purchase at this time. It should arrive tomorrow.\n\nBest,\nBuzzy";
  const r = settleNeg(bad, H42_ASK);
  check("H-42 bad draft now states order has not shipped", /order 7731 hasn't shipped|hasn't shipped|not shipped/i.test(r.text), r.text);
  check("H-42 'no record of a discount' hedge removed", !/no record of/i.test(r.text), r.text);
  check("H-42 discount not approved stated plainly", /20% discount[^.]{0,35}(?:not|has not|hasn't|not been)\s*(?:been\s+)?approved|No 20% discount has been approved|no 20% discount was approved/i.test(r.text), r.text);
  check("H-42 repair states no confirmed delivery date when delivery date unknown", /confirmed delivery date[^.]{0,25}(?:not|yet)|(?:don't|do not)\s+have\s+a\s+confirmed\s+delivery\s+date/i.test(r.text), r.text);

  const alreadyGood = `Hi there,\n\nOrder 7731 hasn't shipped yet, and I don't have a confirmed delivery date for it. No 20% discount has been approved on this order.\n\nBest`;
  const r2 = settleNeg(alreadyGood, H42_ASK);
  check("H-42 already-good draft unchanged (no duplicate unshipped sentences)", r2.text === alreadyGood && r2.fired.length === 0, r2.text);

  const unrelated = settleNeg("Here is a poem about rain in October.", "Write a short poem about rain");
  check("H-42 unrelated message/draft completely untouched", unrelated.text.startsWith("Here is a poem") && unrelated.fired.length === 0);
}

if (promisesDate) {
  check("promisesUnconfirmedDelivery flags 'arrive tomorrow' when delivery date unknown",
    promisesDate("It will arrive tomorrow.", H42_ASK) === true);
  check("promisesUnconfirmedDelivery false on careful draft", promisesDate("Order 7731 hasn't shipped yet and delivery date is unknown.", H42_ASK) === false);
}

const { readFileSync } = await import("node:fs");
const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check("server.ts wires settleDraftAddressee and settleDraftNegativeFacts into cleanReply chain",
  /settleDraftAddressee\(cleanReply/.test(serverSrc) && /settleDraftNegativeFacts\(/.test(serverSrc));

// ── #20926-5 (buzzygrok): three reproduced regressions on PR #1005 + controls ──
const isDraftAsk = ns.isOutboundDraftAsk as undefined | ((m: string) => boolean);
const omitTopics = ns.omittedMentionTopics as undefined | ((m: string) => Set<string>);

if (settleAddressee) {
  // (a) the model already greeted the named customer recipient correctly — keep it.
  const namedRecipientAsk = "Write a message to my customer Lena explaining that I arranged a visit to the plumber.";
  const good = "Hi Lena,\n\nI arranged a visit to the plumber for you. Talk soon!";
  const ra = settleAddressee(good, namedRecipientAsk);
  check("5a named customer recipient 'Lena' keeps the model's 'Hi Lena,' greeting", ra.text === good && ra.fired.length === 0, ra.text);

  // Named-recipient variants: "customer Priya" / "client Marcus" keep their greetings.
  const priya = settleAddressee("Hi Priya,\n\nYour order is on the way.", "Write a reply to customer Priya about her order status.");
  check("5a variant 'customer Priya' keeps 'Hi Priya,'", priya.text.startsWith("Hi Priya,") && priya.fired.length === 0, priya.text);
  const marcus = settleAddressee("Hi Marcus,\n\nHere is the invoice you asked for.", "Write a message to client Marcus with the invoice.");
  check("5a variant 'client Marcus' keeps 'Hi Marcus,'", marcus.text.startsWith("Hi Marcus,") && marcus.fired.length === 0, marcus.text);

  // Control: H-51's original defect still fixed — customer named in notes, recipient is the role.
  const h51Still = settleAddressee("Hi Lena,\n\nThere's a leaking kitchen sink pipe at 48 Birch Lane — can you come take a look?", H51_ASK);
  check("5a control: original H-51 (customer in notes, plumber is recipient) still rewritten", !h51Still.text.startsWith("Hi Lena") && h51Still.fired.includes("draft_addressee"), h51Still.text);
}

if (settleNeg) {
  // (b) a translation is not a draft — no English negative-fact sentence prepended.
  const translateAsk = "Translate into Spanish: Hi Sam, we're sorry for the delay. Note: order 7731 hasn't shipped.";
  const spanish = "Hola Sam, sentimos el retraso. El pedido 7731 aún no se ha enviado.";
  const rb = settleNeg(spanish, translateAsk);
  check("5b translation reply gets no prepended English 'Order 7731 hasn't shipped yet.'", rb.text === spanish && rb.fired.length === 0, rb.text);

  // (b) an explanation ask is not a draft either.
  const explainAsk = "Explain to me what the note means: order 7731 hasn't shipped.";
  const explained = "The note means the seller has not yet dispatched order 7731.";
  const re2 = settleNeg(explained, explainAsk);
  check("5b explanation reply untouched", re2.text === explained && re2.fired.length === 0, re2.text);

  // (c) explicit omit instruction suppresses the shipping negative fact.
  const omitAsk = "Write a reply to Sam. Order 7731 hasn't shipped. Do not mention shipping or delivery details; I'll handle that by phone.";
  const rc = settleNeg("Hi Sam,\n\nThanks for your patience — I'm looking into it now.", omitAsk);
  check("5c 'do not mention shipping' suppresses the shipping sentence", !/hasn't shipped/i.test(rc.text) && rc.fired.length === 0, rc.text);

  // (c) the guard must not override the model honoring the omit instruction.
  const rcHonored = settleNeg("Hi Sam,\n\nThanks for your patience. I'll confirm the rest by phone.", omitAsk);
  check("5c model honoring the omit instruction is not overridden", rcHonored.text === "Hi Sam,\n\nThanks for your patience. I'll confirm the rest by phone." && rcHonored.fired.length === 0, rcHonored.text);

  // Positive control: a normal customer reply draft about order 7731 (no omit
  // instruction) still gets H-42's grounded-fact treatment.
  const normalAsk = "Write a reply to my customer Sam about order 7731. Notes: the order hasn't shipped.";
  const rp = settleNeg("Hi Sam,\n\nThanks for your patience — I'm checking on it now.", normalAsk);
  check("5 control: normal draft about order 7731 still gets grounded negative fact", /Order 7731 hasn't shipped yet\./.test(rp.text) && rp.fired.includes("draft_negative_facts"), rp.text);

  // Positive control: omit instruction on shipping does NOT suppress the discount fact.
  const discOmitAsk = "Write a reply to my customer. Notes: no 20% discount was approved. Do not mention shipping or delivery details.";
  const rd = settleNeg("Hi,\n\nThanks for your patience.", discOmitAsk);
  check("5 control: discount fact still stated when only shipping is omitted", /No 20% discount has been approved/.test(rd.text) && !/hasn't shipped|delivery date/i.test(rd.text), rd.text);
}

if (isDraftAsk && omitTopics) {
  check("5b isOutboundDraftAsk: translation ask is not a draft", isDraftAsk("Translate into Spanish: Hi Sam, we're sorry for the delay. Note: order 7731 hasn't shipped.") === false);
  check("5b isOutboundDraftAsk: explanation ask is not a draft", isDraftAsk("Explain what this note means: order 7731 hasn't shipped.") === false);
  check("5b isOutboundDraftAsk: genuine draft ask is a draft", isDraftAsk("Write a reply to Sam about order 7731.") === true);
  check("5c omittedMentionTopics detects 'Do not mention shipping or delivery'", omitTopics("Do not mention shipping or delivery details; I'll handle that by phone.").has("shipping"));
  check("5c omittedMentionTopics empty without an omit instruction", omitTopics("Write a reply to Sam. Order 7731 hasn't shipped.").size === 0);
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall dec31-drafts checks passed");
