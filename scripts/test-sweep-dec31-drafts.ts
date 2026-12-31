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

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall dec31-drafts checks passed");
