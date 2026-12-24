/**
 * CR-85 — follow-through ("Your next steps") gate tests.
 *
 * What is pinned here is the contract the brief (17486) and the reviewer pins
 * (17488) made: the approved document is the only content input; a date
 * survives the gate ONLY as stated; ungrounded wording is labelled, never
 * hidden; a model failure falls back to the deterministic derivation; a
 * document with neither stated dates nor actionable text yields NO card;
 * the .ics is built by calendarDates' own packer and the per-event chip is a
 * same-origin single-event .ics.
 *
 * Run: npx tsx scripts/test-follow-through.ts
 */
import {
  deriveFollowThrough,
  gateProposedItems,
  composeFollowThrough,
  buildFollowThroughIcs,
  proposeFollowThroughSteps,
  parseFollowThroughProposals,
  followThroughItemsOf,
  followThroughPromptLines,
  followThroughDocIdForJob,
  FOLLOW_THROUGH_MAX_ITEMS,
  FOLLOW_THROUGH_DOC_SUFFIX,
} from "../src/lib/buzzy/followThrough";
import { looksLikeCalendarIcs, singleEventIcs, extractStatedDates } from "../src/lib/buzzy/calendarDates";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const DOC = [
  "# Handover plan",
  "",
  "Send the report by 2026-12-20.",
  "Call the supplier on 2026-12-22.",
  "- [ ] Review the contract",
  "The launch is on 2026-12-24.",
  "",
  "This document describes the project scope.",
].join("\n");

const GENERATED = new Date("2026-12-18T12:00:00Z");

console.log("the derivation lifts stated dates and action lines, verbatim:");
{
  const d = deriveFollowThrough(DOC);
  check("the document is actionable", d.actionable);
  check("four items are lifted", d.items.length === 4, `got ${d.items.length}`);
  const kinds = d.items.map((i) => i.kind).join(",");
  check("do items come before the expect item", kinds === "do,do,do,expect", kinds);
  const send = d.items.find((i) => i.text.startsWith("Send the report"));
  check("a stated action line keeps its date", !!send && send.date === "2026-12-20", send ? String(send.date) : "missing");
  const call = d.items.find((i) => i.text.startsWith("Call the supplier"));
  check("the second stated action keeps its date", !!call && call.date === "2026-12-22", call ? String(call.date) : "missing");
  const review = d.items.find((i) => i.text === "Review the contract");
  check("the checkbox line is lifted clean and undated", !!review && review.date === null, review ? review.text : "missing");
  const launch = d.items.find((i) => i.text.startsWith("The launch"));
  check("a stated non-action line is an expectation", !!launch && launch.kind === "expect" && launch.date === "2026-12-24");
  check("lifted items are grounded by construction", d.items.every((i) => !i.inferred));
}

console.log("silence is honest — no actionable text means no card:");
{
  const d = deriveFollowThrough("This document describes the project scope.\nIt explains the background of the matter in general terms.");
  check("a text with no dates and no action lines is not actionable", !d.actionable);
  check("no items are produced", d.items.length === 0);
  const card = composeFollowThrough(
    "This document describes the project scope.\nIt explains the background of the matter in general terms.",
    [{ text: "do something", kind: "do" }],
    { jobId: "job_x", generatedAt: GENERATED },
  );
  check("a model proposal cannot manufacture a card from nothing", card === null);
  check("empty text yields no card", composeFollowThrough("", null) === null);
}

console.log("actions without dates still make a card (undated, no chip):");
{
  const d = deriveFollowThrough("- [ ] Review the contract\nSend the draft to the team.");
  check("the text is actionable", d.actionable);
  check("items carry no dates", d.items.every((i) => i.date === null));
  check("the checkbox is stripped", d.items.some((i) => i.text === "Review the contract"));
}

console.log("the gate: a date survives only as stated:");
{
  const statedRes = extractStatedDates(DOC);
  const stated = statedRes.ok ? statedRes.events : [];
  const kept = gateProposedItems([{ text: "Send the report", kind: "do", date: "2026-12-20" }], stated, DOC);
  check("a stated date is kept", kept.length === 1 && kept[0]!.date === "2026-12-20" && !kept[0]!.inferred_date);
  const demoted = gateProposedItems([{ text: "Send the report", kind: "do", date: "2026-12-25" }], stated, DOC);
  check("a date the document does not state is demoted", demoted.length === 1 && demoted[0]!.date === null && demoted[0]!.inferred_date);
  const malformed = gateProposedItems([{ text: "Send the report", kind: "do", date: "next friday" }], stated, DOC);
  check("a non-ISO date is demoted, never parsed", malformed.length === 1 && malformed[0]!.date === null && malformed[0]!.inferred_date);
  const badKind = gateProposedItems([{ text: "Send the report", kind: "maybe" }], stated, DOC);
  check("an invalid kind drops the item", badKind.length === 0);
  const noText = gateProposedItems([{ text: "  ", kind: "do" }], stated, DOC);
  check("an empty text drops the item", noText.length === 0);
}

// ── QA bug (room 17850, CR-85 FAIL on content): past events and narration
// lines must not become steps, and a date attaches to an action only when the
// document ties that date to that action. The live complaint draft carried:
//   - "December 2, 2026: The printer was delivered in a broken state…" (past)
//   - "The printer was delivered on December 2, 2026." (past, duplicate)
//   - "December 21, 2026: Current date; draft response prepared…" (narration)
//   - "Send the draft response to the customer" dated "by 2026-12-21" — the
//     date lifted from the current-date line the document never ties to it.
console.log("the derivation drops past timeline facts and narration lines:");
{
  const QA_DOC = [
    "Case Summary — Customer complaint: printer delivered broken",
    "",
    "The facts:",
    "- December 2, 2026: The printer was delivered in a broken state with an open box.",
    "- The printer was delivered on December 2, 2026.",
    "",
    "Timeline:",
    "- December 21, 2026: Current date; draft response prepared.",
    "",
    "Next steps:",
    "- Send the draft response to the customer",
  ].join("\n");
  const TODAY = new Date("2026-12-21T12:00:00Z");
  const d = deriveFollowThrough(QA_DOC, TODAY);
  check("the QA document is actionable (the real step survives)", d.actionable);
  const texts = d.items.map((i) => i.text).join(" | ");
  check("past timeline facts are not steps", !d.items.some((i) => i.date === "2026-12-02"), texts);
  check("the current-date narration line is not a step", !d.items.some((i) => /current date/i.test(i.text) && i.date === "2026-12-21"), texts);
  check("only the send action is lifted", d.items.length === 1 && d.items[0]!.text === "Send the draft response to the customer" && d.items[0]!.date === null, texts);
  // The narration filter is unconditional (a "Current date" note is never a
  // step, whatever the clock says); only the PAST filter is today-gated. A
  // past-dated line with no narration marker proves the split:
  {
    const PAST_DOC = "- Delivery expected on 2026-12-02.\n- Send the letter to the customer";
    const withToday = deriveFollowThrough(PAST_DOC, TODAY);
    check("with today a past-dated expectation is dropped", !withToday.items.some((i) => i.date === "2026-12-02"), withToday.items.map((i) => i.text).join(" | "));
    const noToday = deriveFollowThrough(PAST_DOC);
    check("without today the past filter is inert (opt-in)", noToday.items.some((i) => i.date === "2026-12-02"), noToday.items.map((i) => i.text).join(" | "));
    check("the narration filter still applies without today (QA doc)", !deriveFollowThrough(QA_DOC).items.some((i) => /current date/i.test(i.text) || /was delivered/i.test(i.text)), deriveFollowThrough(QA_DOC).items.map((i) => i.text).join(" | "));
  }
}

console.log("future steps and their stated dates survive the derivation (room 17873 keep-list):");
{
  // #835's derivation ate these and dropped the stated dates from two of
  // them; the card keeps every FUTURE step, dated exactly as the document
  // states it. ("Delivery expected on 2026-12-02." — the past case — is
  // pinned above with today-gating.)
  const KEEP_DOC = [
    "Next steps:",
    "- December 30, 2026: Replacement delivery expected.",
    "- December 30, 2026: Refund expected.",
    "- January 5, 2027: Follow up if no reply received.",
    "- Follow up on January 5, 2027 if no reply is received.",
    "- Call the supplier on December 28, 2026 as planned.",
  ].join("\n");
  const TODAY = new Date("2026-12-21T12:00:00Z");
  const d = deriveFollowThrough(KEEP_DOC, TODAY);
  const shown = d.items.map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  const byDate = (iso: string) => d.items.filter((i) => i.date === iso).length;
  check("both December 30, 2026 lines survive with their date", byDate("2026-12-30") === 2, shown);
  check("both January 5, 2027 lines survive with their date", byDate("2027-01-05") === 2, shown);
  check("the inline 'Follow up on January 5, 2027' keeps its stated date", d.items.some((i) => i.text.startsWith("Follow up on January 5, 2027") && i.date === "2027-01-05"), shown);
  check("'Call the supplier on December 28, 2026' keeps its stated date", d.items.some((i) => i.text.startsWith("Call the supplier") && i.date === "2026-12-28"), shown);
  check("no line was dropped", d.items.length === 5, shown);
}

// Live QA on a68595ff (room 17942, CR-85 card FAIL): the revised draft wrote
// its Timeline as ONE paragraph — "December 2, 2026: Delivery of the initial
// unit. December 23, 2026: Deadline to send… December 28, 2026: Deadline to
// ship…" — and extractStatedDates keys events by (date, whole line), so the
// card listed the WHOLE paragraph twice, both dated 2026-12-23, starting with
// the past Dec 2 fact. The split must happen before the past/narration filter.
console.log("a multi-sentence dated timeline lifts one item per dated sentence:");
{
  const PARA_DOC = [
    "Next steps:",
    "[Your business name] will send this response to Dana Ruiz by December 23, 2026. A replacement printer will be shipped by December 28, 2026. Dana Ruiz is asked to return the defective unit.",
    "",
    "Timeline:",
    "December 2, 2026: Delivery of the initial unit. December 23, 2026: Deadline to send this response to Dana Ruiz. December 28, 2026: Deadline to ship the replacement printer.",
  ].join("\n");
  const TODAY = new Date("2026-12-21T12:00:00Z");
  const d = deriveFollowThrough(PARA_DOC, TODAY);
  const shown = d.items.map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("the paragraph document is actionable", d.actionable);
  check("the past Dec 2 delivery fact is not on the card", !d.items.some((i) => i.date === "2026-12-02" || /initial unit/i.test(i.text)), shown);
  check("the Dec 23 deadline survives with its own date", d.items.some((i) => i.date === "2026-12-23"), shown);
  check("the Dec 28 deadline survives with its own date", d.items.some((i) => i.date === "2026-12-28"), shown);
  check("no item is the whole timeline paragraph", !d.items.some((i) => /initial unit/.test(i.text) && /Deadline to ship/.test(i.text)), shown);
  check("no item carries two stated dates", d.items.every((i) => (i.text.match(/December \d{1,2}, 2026/g) ?? []).length <= 1), shown);

  // The compose path (model proposes the three real steps) must keep them
  // separate and dated, and must never re-attach the paragraph.
  const card = composeFollowThrough(PARA_DOC, [
    { text: "Send this response to Dana Ruiz", kind: "do", date: "2026-12-23" },
    { text: "Ship the replacement printer", kind: "do", date: "2026-12-28" },
    { text: "Ask Dana Ruiz to return the defective unit", kind: "do" },
  ], { jobId: "job_para", generatedAt: TODAY });
  const cardShown = (card?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("the card renders", card !== null);
  check("card: no past fact from the timeline paragraph", !(card?.items ?? []).some((i) => /initial unit/i.test(i.text)), cardShown);
  check("card: the send step keeps December 23", (card?.items ?? []).some((i) => /send this response/i.test(i.text) && i.date === "2026-12-23"), cardShown);
  check("card: the ship step keeps December 28", (card?.items ?? []).some((i) => /replacement printer/i.test(i.text) && i.date === "2026-12-28"), cardShown);
  check("card: the undated return step stays undated", (card?.items ?? []).some((i) => /return the defective unit/i.test(i.text) && i.date === null), cardShown);
  check("card: no whole-paragraph item", !(card?.items ?? []).some((i) => /initial unit/.test(i.text) && /Deadline/.test(i.text)), cardShown);

  // The derivation-only fallback (model null) keeps the same promise.
  const fb = composeFollowThrough(PARA_DOC, null, { jobId: "job_para2", generatedAt: TODAY });
  const fbShown = (fb?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("fallback: no past fact", !(fb?.items ?? []).some((i) => i.date === "2026-12-02" || /initial unit/i.test(i.text)), fbShown);
  check("fallback: both future deadlines are dated separately", (fb?.items ?? []).some((i) => i.date === "2026-12-23") && (fb?.items ?? []).some((i) => i.date === "2026-12-28"), fbShown);

  // Split-rule guards: no ". " + uppercase inside the sentence means ONE unit.
  // (Abbreviated "Dec 23, 2026" states no event at all today — calendarDates
  // maps "dec" to month 13, a pre-existing bug reported separately in room;
  // this PR does not widen into that module.)
  const guardDoc = "Send the summary by December 23, 2026 and confirm the schedule.";
  const guardStated = extractStatedDates(guardDoc);
  check("the guard sentence states one date", guardStated.ok && guardStated.events.length === 1 && guardStated.events[0]!.date === "2026-12-23", JSON.stringify(guardStated));
  const guardItem = deriveFollowThrough(guardDoc, new Date("2026-12-21T12:00:00Z"));
  check("a sentence with no '. ' boundary lifts as one item", guardItem.items.length === 1 && guardItem.items[0]!.text === guardDoc, JSON.stringify(guardItem.items));
  const single = deriveFollowThrough("The launch is on January 5, 2027.", new Date("2026-12-21T12:00:00Z"));
  check("a single-sentence line lifts unchanged", single.items.length === 1 && single.items[0]!.text === "The launch is on January 5, 2027." && single.items[0]!.date === "2027-01-05", JSON.stringify(single.items));
}

// Reviewer HOLD 17965 on 36517fc: the split is right, but Next steps and
// Timeline restate the SAME deadline in different words, and each restatement
// became its own item — the live card listed Dec 23 and Dec 28 twice (4 items
// on the fallback path, and a 4th "A replacement printer will be shipped by
// December 28, 2026." joining the model's three steps). Restatements of the
// same step — same stated date, same content words after the date is
// stripped — collapse to one item; two different steps sharing a date do not.
console.log("restatements of the same step collapse to one item (HOLD 17965):");
{
  const PARA_DOC = [
    "Next steps:",
    "[Your business name] will send this response to Dana Ruiz by December 23, 2026. A replacement printer will be shipped by December 28, 2026. Dana Ruiz is asked to return the defective unit.",
    "",
    "Timeline:",
    "December 2, 2026: Delivery of the initial unit. December 23, 2026: Deadline to send this response to Dana Ruiz. December 28, 2026: Deadline to ship the replacement printer.",
  ].join("\n");
  const TODAY = new Date("2026-12-21T12:00:00Z");

  // Case 1 — the derivation / model-null fallback, the path the live card
  // used: each deadline was listed twice. Collapse keeps one per step.
  const fb = composeFollowThrough(PARA_DOC, null, { jobId: "job_para3", generatedAt: TODAY });
  const fbShown = (fb?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("fallback: one item per deadline, not two", (fb?.items ?? []).length === 2, fbShown);
  check("fallback: December 23 is listed exactly once", (fb?.items ?? []).filter((i) => i.date === "2026-12-23").length === 1, fbShown);
  check("fallback: December 28 is listed exactly once", (fb?.items ?? []).filter((i) => i.date === "2026-12-28").length === 1, fbShown);
  check("fallback: the Timeline restatements are gone", !(fb?.items ?? []).some((i) => /deadline to/i.test(i.text)), fbShown);

  // Case 2 — the model path: the model proposes the three real steps; the
  // derivation's "A replacement printer will be shipped by December 28,
  // 2026." restatement must NOT join as a 4th item.
  const card = composeFollowThrough(PARA_DOC, [
    { text: "Send this response to Dana Ruiz", kind: "do", date: "2026-12-23" },
    { text: "Ship the replacement printer", kind: "do", date: "2026-12-28" },
    { text: "Ask Dana Ruiz to return the defective unit", kind: "do" },
  ], { jobId: "job_para4", generatedAt: TODAY });
  const cardShown = (card?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("model path: the card holds the model's three steps only", (card?.items ?? []).length === 3, cardShown);
  check("model path: the derivation's ship restatement did not join", !(card?.items ?? []).some((i) => /will be shipped/i.test(i.text)), cardShown);
  check("model path: the ship step keeps December 28", (card?.items ?? []).some((i) => /ship the replacement printer/i.test(i.text) && i.date === "2026-12-28"), cardShown);

  // Case 3 — the model copies the Next steps wording verbatim: the two
  // Timeline sentences still join in the merge, then collapse back out.
  const card2 = composeFollowThrough(PARA_DOC, [
    { text: "[Your business name] will send this response to Dana Ruiz by December 23, 2026.", kind: "do", date: "2026-12-23" },
    { text: "A replacement printer will be shipped by December 28, 2026.", kind: "do", date: "2026-12-28" },
  ], { jobId: "job_para5", generatedAt: TODAY });
  const card2Shown = (card2?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("copied wording: the Timeline restatements collapse too", (card2?.items ?? []).length === 2, card2Shown);
  check("copied wording: each deadline is listed exactly once",
    (card2?.items ?? []).filter((i) => i.date === "2026-12-23").length === 1 && (card2?.items ?? []).filter((i) => i.date === "2026-12-28").length === 1,
    card2Shown);

  // The guard: two DIFFERENT steps sharing one date both survive — the
  // keep-list promise from room 17873 holds on the card, not just in the
  // derivation.
  const TWO_STEPS = [
    "- December 30, 2026: Replacement delivery expected.",
    "- December 30, 2026: Refund expected.",
  ].join("\n");
  const two = composeFollowThrough(TWO_STEPS, null, { jobId: "job_para6", generatedAt: TODAY });
  const twoShown = (two?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("two different steps sharing a date are NOT collapsed",
    (two?.items ?? []).length === 2 && (two?.items ?? []).every((i) => i.date === "2026-12-30"), twoShown);
}

// Reviewer Re 17992 on eba24557: the ≥2-shared-words + Jaccard ≥ 0.4 match
// collapsed DIFFERENT steps that shared a date and a few content words —
// shared names and objects (Dana, Ruiz, replacement) are not the step, and
// the match ignored the verb. The tightened match collapses only equal
// content-word sets, and collapses an undated restatement of a dated step
// too. The 17965 cases above and the Dec 30 guard must keep holding.
console.log("different steps sharing a date survive; same-step restatements collapse (Re 17992):");
{
  const TODAY = new Date("2026-12-21T12:00:00Z");

  // The reviewer's pairs 1–3: same date, shared names/objects, different
  // verbs or objects — every line stays on the card. One step per line:
  // extractStatedDates keys events by (date, whole line), so two same-date
  // sentences on ONE line are a single stated unit — the pairs only reach
  // the collapse as separate lines.
  const PAIRS_DOC = [
    "Timeline:",
    "December 23, 2026: Send the invoice to Dana Ruiz.",
    "December 23, 2026: Send the receipt to Dana Ruiz.",
    "December 23, 2026: Review the response to Dana Ruiz.",
    "December 23, 2026: Send the response to Dana Ruiz.",
    "December 28, 2026: Ship the replacement printer.",
    "December 28, 2026: Ship the replacement cable.",
  ].join("\n");
  const pairs = composeFollowThrough(PAIRS_DOC, null, { jobId: "job_17992a", generatedAt: TODAY });
  const pairsShown = (pairs?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("pair 1: invoice and receipt both survive",
    (pairs?.items ?? []).some((i) => /invoice/i.test(i.text)) && (pairs?.items ?? []).some((i) => /receipt/i.test(i.text)), pairsShown);
  check("pair 2: review and send both survive",
    (pairs?.items ?? []).some((i) => /review the response/i.test(i.text)) && (pairs?.items ?? []).some((i) => /send the response/i.test(i.text)), pairsShown);
  check("pair 3: printer and cable both survive",
    (pairs?.items ?? []).some((i) => /printer/i.test(i.text)) && (pairs?.items ?? []).some((i) => /cable/i.test(i.text)), pairsShown);
  check("pairs 1–3: nothing collapsed, six items", (pairs?.items ?? []).length === 6, pairsShown);

  // Pair 4: the model's dated call and the document's dated ship share Dana,
  // Ruiz and the replacement printer — call ≠ ship, both stay.
  const CALL_DOC = [
    "Next steps:",
    "Call Dana Ruiz about the replacement printer by December 28, 2026.",
    "Timeline:",
    "December 28, 2026: Ship the replacement printer to Dana Ruiz.",
  ].join("\n");
  const pair4 = composeFollowThrough(CALL_DOC, [
    { text: "Call Dana Ruiz about the replacement printer", kind: "do", date: "2026-12-28" },
  ], { jobId: "job_17992b", generatedAt: TODAY });
  const pair4Shown = (pair4?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("pair 4: the call and the ship both survive",
    (pair4?.items ?? []).some((i) => /call dana ruiz/i.test(i.text)) && (pair4?.items ?? []).some((i) => /ship the replacement printer/i.test(i.text)), pair4Shown);
  check("pair 4: the call keeps its stated date",
    (pair4?.items ?? []).some((i) => /call dana ruiz/i.test(i.text) && i.date === "2026-12-28"), pair4Shown);

  // The undated ship: the model writes the step with its date inline, the
  // gate demotes the date (the document states it on a differently-worded
  // line), and the dated derivation restatement must not join as a second
  // item — the undated line collapses into the dated one.
  const SHIP_DOC = "Timeline:\nA replacement printer will be shipped by December 28, 2026.";
  const ship = composeFollowThrough(SHIP_DOC, [
    { text: "Ship the replacement printer by December 28, 2026.", kind: "do", date: "2026-12-28" },
  ], { jobId: "job_17992c", generatedAt: TODAY });
  const shipShown = (ship?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("undated ship: the step is listed once", (ship?.items ?? []).length === 1, shipShown);
  check("undated ship: the surviving line carries December 28",
    (ship?.items ?? []).some((i) => i.date === "2026-12-28"), shipShown);
  check("undated ship: the demoted model line is gone",
    !(ship?.items ?? []).some((i) => i.inferred_date), shipShown);
}

// Re 18016 on 1b6daac1: the equal-set collapse of Re 17992 stopped dropping
// the ORIGINAL multi-sentence line when that line starts with an action verb
// — the fallback card listed the container beside its own split units:
//   "Send the response by December 23, 2026. Ship the replacement by
//    December 28, 2026." → three items, the whole line next to both
//    sentences. The split lifts the sentences; the container must not re-
//    join. Structural containment only — the 17992 word-set pairs above
//    keep holding, and the over-broad collapse never comes back.
console.log("an action-verb paragraph lifts its sentences, not the container (re 18016):");
{
  const TODAY = new Date("2026-12-21T12:00:00Z");
  const FORMS: Array<[string, string, string, string]> = [
    ["long form",
      "Send the response by December 23, 2026. Ship the replacement by December 28, 2026.",
      "Send the response by December 23, 2026.",
      "Ship the replacement by December 28, 2026."],
    ["Dec. form",
      "Send the response by Dec. 23, 2026. Ship the replacement by Dec. 28, 2026.",
      "Send the response by Dec. 23, 2026.",
      "Ship the replacement by Dec. 28, 2026."],
  ];
  for (const [label, para, sendText, shipText] of FORMS) {
    // The fallback (model null) — the path the live card used.
    const fb = composeFollowThrough(para, null, { jobId: "job_18016a", generatedAt: TODAY });
    const fbShown = (fb?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}|${i.kind}]`).join(" | ");
    check(`${label}: the fallback holds exactly the two sentences`, (fb?.items ?? []).length === 2, fbShown);
    check(`${label}: the send sentence is one item, kind do, dated December 23`,
      (fb?.items ?? []).filter((i) => i.date === "2026-12-23").length === 1
        && (fb?.items ?? []).some((i) => i.text === sendText && i.kind === "do"), fbShown);
    check(`${label}: the ship sentence is one item, dated December 28`,
      (fb?.items ?? []).filter((i) => i.date === "2026-12-28").length === 1
        && (fb?.items ?? []).some((i) => i.text === shipText), fbShown);
    check(`${label}: the whole paragraph is not an item`, !(fb?.items ?? []).some((i) => i.text === para), fbShown);

    // The model path stays two items — the container never joins.
    const card = composeFollowThrough(para, [
      { text: "Send the response", kind: "do", date: "2026-12-23" },
      { text: "Ship the replacement", kind: "do", date: "2026-12-28" },
    ], { jobId: "job_18016b", generatedAt: TODAY });
    const cardShown = (card?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
    check(`${label} model path: the card holds two items`, (card?.items ?? []).length === 2, cardShown);
    check(`${label} model path: the container never joins`, !(card?.items ?? []).some((i) => i.text === para), cardShown);
  }

  // A split line whose second sentence is a step the dated lift has not
  // taken keeps that step — lifted in the container's place, never dropped.
  const MIXED = "Send the response by December 23, 2026. Call Dana about it.";
  const mixed = composeFollowThrough(MIXED, null, { jobId: "job_18016c", generatedAt: TODAY });
  const mixedShown = (mixed?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("a split line with an undated step lifts the step in the container's place",
    (mixed?.items ?? []).some((i) => i.text === "Call Dana about it." && i.date === null), mixedShown);
  check("a split line with an undated step keeps the dated sentence",
    (mixed?.items ?? []).some((i) => i.date === "2026-12-23"), mixedShown);
  check("a split line with an undated step never lists the container",
    !(mixed?.items ?? []).some((i) => i.text === MIXED), mixedShown);

  // The room 17850 discipline survives the split: a past-dated sentence in
  // the same line is a timeline fact, never a step in disguise.
  const PAST_MIXED = "Send the report by December 2, 2026. Call Dana about it.";
  const pastMixed = composeFollowThrough(PAST_MIXED, null, { jobId: "job_18016d", generatedAt: TODAY });
  const pastShown = (pastMixed?.items ?? []).map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
  check("a past sentence in a split line is not resurrected as an undated step",
    !(pastMixed?.items ?? []).some((i) => /december 2, 2026/i.test(i.text)), pastShown);
  check("a past sentence in a split line leaves the future step",
    (pastMixed?.items ?? []).some((i) => i.text === "Call Dana about it."), pastShown);
}

console.log("the gate: a stated date is a fact only for the line that states it:");
{
  const QA_DOC = [
    "Timeline:",
    "- December 21, 2026: Current date; draft response prepared.",
    "- Pay the invoice by December 23, 2026.",
  ].join("\n");
  const statedResult = extractStatedDates(QA_DOC);
  const events = statedResult.ok ? statedResult.events : [];
  const looted = gateProposedItems(
    [{ text: "Send the draft response to the customer", kind: "do", date: "2026-12-21" }],
    events, QA_DOC,
  );
  check("a date stated only by an unrelated line is demoted", looted.length === 1 && looted[0]!.date === null && looted[0]!.inferred_date, JSON.stringify(looted));
  const tied = gateProposedItems(
    [{ text: "Pay the invoice", kind: "do", date: events.find((e) => e.date.endsWith("-23"))?.date ?? "" }],
    events, QA_DOC,
  );
  check("a date the document ties to the action is kept", tied.length === 1 && tied[0]!.date !== null && !tied[0]!.inferred_date, JSON.stringify(tied));
}

console.log("compose: the QA card holds only the real step, undated:");
{
  const QA_DOC = [
    "The facts:",
    "- December 2, 2026: The printer was delivered in a broken state with an open box.",
    "- December 21, 2026: Current date; draft response prepared.",
    "- Send the draft response to the customer",
  ].join("\n");
  const card = composeFollowThrough(QA_DOC, [
    { text: "Send the draft response to the customer", kind: "do", date: "2026-12-21" },
    { text: "Review the delivery photos", kind: "do" },
  ], { generatedAt: new Date("2026-12-21T12:00:00Z") });
  check("the card renders", card !== null);
  if (card) {
    const joined = card.items.map((i) => `${i.text} [${i.date ?? "-"}]`).join(" | ");
    check("no past or narration item is on the card", card.items.every((i) => i.date === null || (i.date !== "2026-12-02" && !/current date/i.test(i.text))), joined);
    check("the looted 2026-12-21 is demoted off the send step", card.items.every((i) => !(i.text.startsWith("Send the draft") && i.date === "2026-12-21")), joined);
  }
}

// Reviewer HOLD on 6c644f85: the card's past-date rule judged "today" on the
// UTC day, so every evening (ET evening = UTC next day) a step due TODAY lost
// its date and its calendar chip. "Today" is the owner's Eastern day.
console.log("the card's today is the owner's Eastern day, not the UTC day (7:30 PM ET):");
{
  // 2026-12-22T00:30Z is 7:30 PM on December 21 for the owner: the UTC clock
  // has already rolled to December 22, but the owner's day has not.
  const EVENING = new Date("2026-12-22T00:30:00Z");
  const NOON = new Date("2026-12-21T17:00:00Z"); // noon ET, same Eastern day
  const dueTodayDoc = "- Pay the invoice by December 21, 2026.";
  const dueTodayProposal = [{ text: "Pay the invoice", kind: "do", date: "2026-12-21" }];

  const derivedEvening = deriveFollowThrough(dueTodayDoc, EVENING);
  check(
    "7:30 PM ET: a step due today keeps its date through the past filter",
    derivedEvening.items.some((i) => i.date === "2026-12-21"),
    JSON.stringify(derivedEvening.items.map((i) => `${i.text} [${i.date ?? "-"}]`)),
  );

  const cardEvening = composeFollowThrough(dueTodayDoc, dueTodayProposal, { generatedAt: EVENING });
  const eveningItem = cardEvening?.items.find((i) => /pay the invoice/i.test(i.text));
  check(
    "7:30 PM ET: the card still lists the step due today",
    eveningItem !== undefined,
    JSON.stringify(cardEvening?.items.map((i) => i.text)),
  );
  check(
    "7:30 PM ET: the dated chip stays on the card",
    eveningItem?.date === "2026-12-21",
    String(eveningItem?.date),
  );

  const cardNoon = composeFollowThrough(dueTodayDoc, dueTodayProposal, { generatedAt: NOON });
  const noonItem = cardNoon?.items.find((i) => /pay the invoice/i.test(i.text));
  check(
    "noon ET: the same step is listed with the same date",
    noonItem?.date === "2026-12-21",
    String(noonItem?.date),
  );

  const yesterdayDoc = "- Pay the invoice by December 20, 2026.\n- Confirm the receipt.";
  const cardYesterday = composeFollowThrough(yesterdayDoc, [
    { text: "Pay the invoice", kind: "do", date: "2026-12-20" },
    { text: "Confirm the receipt", kind: "do" },
  ], { generatedAt: EVENING });
  const yesterdayTexts = (cardYesterday?.items ?? []).map((i) => i.text);
  check(
    "7:30 PM ET: a step due yesterday is still dropped",
    !yesterdayTexts.some((t) => /pay the invoice/i.test(t)),
    JSON.stringify(yesterdayTexts),
  );
}

console.log("the gate: wording the document cannot ground is labelled:");
{
  const g2 = extractStatedDates(DOC);
  const grounded = gateProposedItems([{ text: "Send the report by 2026-12-20", kind: "do" }], g2.ok ? g2.events : [], DOC);
  check("grounded wording is not labelled", grounded.length === 1 && !grounded[0]!.inferred);
  const ungrounded = gateProposedItems([{ text: "Launch the rocket to mars", kind: "do" }], g2.ok ? g2.events : [], DOC);
  check("ungrounded wording is labelled inferred", ungrounded.length === 1 && ungrounded[0]!.inferred);
}

console.log("the gate: cap and order:");
{
  const stated: Parameters<typeof gateProposedItems>[1] = [];
  const many = Array.from({ length: 12 }, (_, i) => ({ text: `Step number ${i + 1} of the plan`, kind: "do" }));
  const gated = gateProposedItems(many, stated, DOC + "\n" + many.map((m) => m.text).join("\n"));
  check("the gate caps at the brief's ceiling", gated.length === FOLLOW_THROUGH_MAX_ITEMS, `got ${gated.length}`);
  const mixed = gateProposedItems([
    { text: "Watch out for the missing signature", kind: "watch" },
    { text: "Expect the supplier to confirm", kind: "expect" },
    { text: "Send the report", kind: "do" },
  ], stated, DOC);
  check("items are ordered do, expect, watch", mixed.map((i) => i.kind).join(",") === "do,expect,watch", mixed.map((i) => i.kind).join(","));
}

console.log("composition: the model path, the fallback, and the chips:");
{
  const proposed = [
    { text: "Send the report by 2026-12-20", kind: "do", date: "2026-12-20" },
    { text: "Call the supplier on 2026-12-22", kind: "do", date: "2026-12-22" },
    { text: "Expect the launch on 2026-12-24", kind: "expect", date: "2026-12-25" }, // NOT stated -> demoted
  ];
  const ft = composeFollowThrough(DOC, proposed, { jobId: "job_x", title: "Handover", generatedAt: GENERATED });
  check("a card is composed", !!ft);
  check("the model path is recorded", ft?.source === "model");
  check("the follow-through row id is namespaced", ft?.calendar_doc === followThroughDocIdForJob("job_x"));
  check("the doc id suffix is stable", FOLLOW_THROUGH_DOC_SUFFIX === "_followthrough" && followThroughDocIdForJob("job_x") === "doc_job_x_followthrough");
  const send = ft?.items.find((i) => i.text.startsWith("Send the report"));
  const call = ft?.items.find((i) => i.text.startsWith("Call the supplier"));
  const launch = ft?.items.find((i) => i.text.startsWith("Expect the launch"));
  check("the stated date keeps its event index", !!send && send.ics_event === 1, String(send?.ics_event));
  check("the second stated date is numbered next", !!call && call.ics_event === 2, String(call?.ics_event));
  check("the demoted date has no value and no chip", !!launch && launch.date === null && launch.inferred_date && launch.ics_event === null);

  const fb = composeFollowThrough(DOC, null, { jobId: "job_x", title: "Handover", generatedAt: GENERATED });
  check("a model failure falls back to the derivation", fb?.source === "document" && !!fb && fb.items.length === 4);
  const fbSend = fb?.items.find((i) => i.text.startsWith("Send the report"));
  const fbReview = fb?.items.find((i) => i.text === "Review the contract");
  const fbLaunch = fb?.items.find((i) => i.text.startsWith("The launch"));
  check("fallback dated items are numbered", !!fbSend && fbSend.ics_event === 1 && !!fbLaunch && fbLaunch.ics_event === 3);
  check("undated fallback items carry no chip", !!fbReview && fbReview.ics_event === null);

  const emptyModel = composeFollowThrough(DOC, [], { jobId: "job_x", generatedAt: GENERATED });
  check("an empty model answer still yields the derived card", emptyModel?.source === "document" && !!emptyModel && emptyModel.items.length > 0);

  const noJob = composeFollowThrough(DOC, null, { generatedAt: GENERATED });
  check("without a job there is no calendar row", noJob?.calendar_doc === null && noJob?.source_document === null);
}

console.log("HOLD 17504 §1 — the model's list never drops a stated date:");
{
  // The reviewer's exact probe (room 17504): a document stating two dates in
  // prose, and a model answer that carries no dates at all.
  const PROBE = [
    "Send the report by December 20, 2026.",
    "The launch is on January 5, 2027.",
    "- [ ] Review the contract",
  ].join("\n");
  const stated = extractStatedDates(PROBE);
  const statedSet = stated.ok ? stated.events.map((e) => e.date) : [];
  check("the probe document states two dates", statedSet.length === 2, JSON.stringify(statedSet));

  const card = composeFollowThrough(PROBE, [
    { text: "Send the report", kind: "do" },
    { text: "Review the contract", kind: "do" },
    { text: "Book the venue", kind: "do" },
  ], { jobId: "job_probe", generatedAt: GENERATED });
  const cardDates = (card?.items ?? []).filter((i) => i.date).map((i) => i.date);
  for (const d of statedSet) {
    check(`the stated date ${d} survives a dateless model list`, cardDates.includes(d), JSON.stringify(cardDates));
  }
  check("every dated item carries its .ics chip", (card?.items ?? []).every((i) => (i.date ? i.ics_event !== null : true)));
  check("the dated steps materialize as a calendar row", card?.calendar_doc === followThroughDocIdForJob("job_probe"));
  const sends = (card?.items ?? []).filter((i) => i.text.startsWith("Send the report"));
  check("the step the model kept is not duplicated", sends.length === 1, JSON.stringify(sends.map((s) => s.text)));
  check("the lent date is the stated one, never demoted", !!sends[0] && sends[0]!.date === "2026-12-20" && !sends[0]!.inferred_date);

  // Second probe from 17504: a proposal of only the first dated step.
  const card2 = composeFollowThrough(PROBE, [
    { text: "Send the report by December 20, 2026", kind: "do", date: "2026-12-20" },
  ], { jobId: "job_probe2", generatedAt: GENERATED });
  const dates2 = (card2?.items ?? []).filter((i) => i.date).map((i) => i.date);
  check("a one-step proposal does not drop the other stated date", dates2.includes("2027-01-05"), JSON.stringify(dates2));

  // The cap still holds with the merge in play — and dated items outrank
  // undated model steps when the ceiling bites.
  const fiveDates = Array.from({ length: 5 }, (_, i) => `Send item ${i + 1} by 2027-02-0${i + 1}.`).join("\n");
  const sevenSteps = Array.from({ length: 7 }, (_, i) => ({ text: `Step number ${i + 1} of the plan`, kind: "do" as const }));
  const card3 = composeFollowThrough(fiveDates, sevenSteps, { generatedAt: GENERATED });
  check("the merged card still caps at the brief's ceiling", (card3?.items ?? []).length === FOLLOW_THROUGH_MAX_ITEMS, String(card3?.items?.length));
  check("under the cap the dated items come first", (card3?.items ?? []).filter((i) => i.date).length === 5, String((card3?.items ?? []).filter((i) => i.date).length));
}

console.log("HOLD 17504 §1 — a stated date reserves room before the cap drops it:");
{
  // The reviewer's probe (room 17684): seven undated "do" lines fill the
  // ceiling and one prose date used to be sliced away before the merge ever
  // saw it. Every date the document states stays on the card, with its chip,
  // while the 7 cap and the do/expect/watch order hold.
  const PROBE2 = [
    "Send the draft to the team.",
    "Call the vendor about the quote.",
    "Book the room for the workshop.",
    "Pay the invoice.",
    "Sign the contract.",
    "Review the budget.",
    "Confirm the schedule.",
    "The launch is on January 5, 2027.",
  ].join("\n");
  const stated2 = extractStatedDates(PROBE2);
  const statedSet2 = stated2.ok ? stated2.events.map((e) => e.date) : [];
  check("the probe document states exactly one date", statedSet2.length === 1 && statedSet2[0] === "2027-01-05", JSON.stringify(statedSet2));

  // (a) model null — the deterministic fallback keeps the stated date.
  const fb = composeFollowThrough(PROBE2, null, { jobId: "job_p2a", generatedAt: GENERATED });
  const fbDates = (fb?.items ?? []).filter((i) => i.date).map((i) => i.date);
  check("model null: the stated date survives the seven undated steps", fbDates.includes("2027-01-05"), JSON.stringify(fbDates));
  check("model null: the card still caps at seven", (fb?.items ?? []).length === FOLLOW_THROUGH_MAX_ITEMS, String(fb?.items?.length));
  check("model null: do steps still come before the dated expectation", (fb?.items ?? []).map((i) => i.kind).join(",") === "do,do,do,do,do,do,expect", (fb?.items ?? []).map((i) => i.kind).join(","));
  const fbLaunch = (fb?.items ?? []).find((i) => i.date === "2027-01-05");
  check("model null: the stated date keeps its .ics chip", !!fbLaunch && fbLaunch.ics_event !== null, String(fbLaunch?.ics_event));
  check("model null: the dated line materializes the calendar row", fb?.calendar_doc === followThroughDocIdForJob("job_p2a"));

  // (b) a model list of the same seven undated steps — the merge must put
  // the stated date on the card instead of the model answer replacing it.
  const modelList = [
    { text: "Send the draft to the team.", kind: "do" as const },
    { text: "Call the vendor about the quote.", kind: "do" as const },
    { text: "Book the room for the workshop.", kind: "do" as const },
    { text: "Pay the invoice.", kind: "do" as const },
    { text: "Sign the contract.", kind: "do" as const },
    { text: "Review the budget.", kind: "do" as const },
    { text: "Confirm the schedule.", kind: "do" as const },
  ];
  const md = composeFollowThrough(PROBE2, modelList, { jobId: "job_p2b", generatedAt: GENERATED });
  const mdDates = (md?.items ?? []).filter((i) => i.date).map((i) => i.date);
  check("model list: the stated date survives the seven undated steps", mdDates.includes("2027-01-05"), JSON.stringify(mdDates));
  check("model list: the card still caps at seven", (md?.items ?? []).length === FOLLOW_THROUGH_MAX_ITEMS, String(md?.items?.length));
  const mdLaunch = (md?.items ?? []).find((i) => i.date === "2027-01-05");
  check("model list: the stated date keeps its .ics chip", !!mdLaunch && mdLaunch.ics_event !== null, String(mdLaunch?.ics_event));
  check("model list: the dated expectation is not duplicated", (md?.items ?? []).filter((i) => i.text.startsWith("The launch")).length === 1);
  check("model list: do steps still come before the dated expectation", (md?.items ?? []).map((i) => i.kind).join(",") === "do,do,do,do,do,do,expect", (md?.items ?? []).map((i) => i.kind).join(","));

  // (c) the reviewer's third probe: six undated steps in the document, and a
  // model list of seven undated steps (one of them invented). The date holds.
  const PROBE3 = [
    "Send the draft to the team.",
    "Call the vendor about the quote.",
    "Book the room for the workshop.",
    "Pay the invoice.",
    "Sign the contract.",
    "Review the budget.",
    "The launch is on January 5, 2027.",
  ].join("\n");
  const model3 = [...modelList.slice(0, 6), { text: "Check the venue", kind: "do" as const }];
  const c3 = composeFollowThrough(PROBE3, model3, { jobId: "job_p2c", generatedAt: GENERATED });
  const c3Dates = (c3?.items ?? []).filter((i) => i.date).map((i) => i.date);
  check("six undated steps plus a full model list: the stated date survives", c3Dates.includes("2027-01-05"), JSON.stringify(c3Dates));
  check("six undated steps: the card still caps at seven", (c3?.items ?? []).length === FOLLOW_THROUGH_MAX_ITEMS, String(c3?.items?.length));
}

console.log("the .ics is calendarDates' own packer, chip-by-chip:");
{
  const ft = composeFollowThrough(DOC, null, { jobId: "job_x", title: "Handover", generatedAt: GENERATED });
  const ics = buildFollowThroughIcs(ft!, GENERATED, "Handover", "job_x");
  check("the output is a calendar", looksLikeCalendarIcs(ics));
  const eventCount = (ics.match(/BEGIN:VEVENT/g) ?? []).length;
  const dated = ft!.items.filter((i) => i.date).length;
  check("one VEVENT per dated item", eventCount === dated, `${eventCount} vs ${dated}`);
  check("the first event is the first dated step", singleEventIcs(ics, 1)?.includes("Send the report") ?? false);
  check("an index beyond the calendar is a clean null", singleEventIcs(ics, 9) === null);
  check("the calendar names the work item", ics.includes("Handover — next steps"));
}

console.log("the light-lane call: parse, failure, and what it is told:");
{
  const parsed = parseFollowThroughProposals('```json\n[{"text":"Send the report","kind":"do","date":"2026-12-20"}]\n```');
  check("a fenced JSON array parses", Array.isArray(parsed) && parsed.length === 1);
  check("garbage parses to null", parseFollowThroughProposals("I cannot do that") === null);
  check("a non-array parses to null", parseFollowThroughProposals('{"text":"x"}') === null);

  const stored = {
    items: [
      { text: "Send the report", kind: "do", date: "2026-12-20", ics_event: 1 },
      { text: "Bad kind", kind: "maybe" },
      { text: "Bad date", kind: "do", date: "soon" },
      "not an object",
    ],
  };
  const items = followThroughItemsOf(stored);
  check("the read side validates persisted items", items.length === 2 && items[0]!.date === "2026-12-20" && items[1]!.date === null);
  check("a missing payload reads as no items", followThroughItemsOf(null).length === 0 && followThroughItemsOf({}).length === 0);

  const lines = followThroughPromptLines({ items: [{ text: "Send the report", kind: "do", date: "2026-12-20" }, { text: "Guess", kind: "do", inferred_date: true }] });
  check("the prompt block names the step and its stated date", lines.includes("Send the report") && lines.includes("(by 2026-12-20)"));
  check("a demoted date never reaches the prompt", !lines.includes("Guess"));
  check("no card means no prompt lines", followThroughPromptLines(null) === "" && followThroughPromptLines({ items: [] }) === "");

  (async () => {
    const thrown = await proposeFollowThroughSteps({
      approvedText: DOC, title: "Handover",
      callChat: async () => { throw new Error("timeout"); },
    });
    check("a failed call returns null (the caller falls back)", thrown === null);

    let seenUser = "";
    const ok = await proposeFollowThroughSteps({
      approvedText: DOC, title: "Handover",
      callChat: async (_messages, _opts) => { seenUser = String(_messages[1]?.content ?? ""); return '[{"text":"Send the report","kind":"do","date":"2026-12-20"}]'; },
    });
    check("a good call returns the proposal", Array.isArray(ok) && ok.length === 1);
    check("the prompt carries the document", seenUser.includes("Send the report by 2026-12-20."));
    check("the prompt lists the stated dates", seenUser.includes("2026-12-20"));

    const emptyDates = await proposeFollowThroughSteps({
      approvedText: "- [ ] Review the contract", title: null,
      callChat: async () => "[]",
    });
    check("an empty proposal array is usable (falls back downstream)", Array.isArray(emptyDates) && emptyDates.length === 0);

    if (failures) {
      console.error(`\n${failures} FAILURE(S)`);
      process.exit(1);
    }
    console.log("\nfollow-through: all checks passed");
  })();
}
