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
  const gateStated = extractStatedDates(DOC);
  const stated = gateStated.ok ? gateStated.events : [];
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

console.log("the gate: wording the document cannot ground is labelled:");
{
  const stated = [{ date: "2026-12-20", source: "Send the report by 2026-12-20." }];
  const grounded = gateProposedItems([{ text: "Send the report by 2026-12-20", kind: "do" }], stated, DOC);
  check("grounded wording is not labelled", grounded.length === 1 && !grounded[0]!.inferred);
  const ungrounded = gateProposedItems([{ text: "Launch the rocket to mars", kind: "do" }], stated, DOC);
  check("ungrounded wording is labelled inferred", ungrounded.length === 1 && ungrounded[0]!.inferred);
}

console.log("the gate: cap and order:");
{
  const stated: Array<{ date: string; source?: string }> = [];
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
  check("six undated steps: the card still caps at seven", (c3?.items ?? []).length === FOLLOW_THROUGH_MAX_ITEMS, String((c3?.items ?? []).length));
}

// QA live run on c7e9febd (room 17850): approving a complaint draft returned
// and persisted a card that listed past timeline facts and a current-date
// line as next steps, and dated "Send the draft response to the customer" by
// the current-date line even though the document sets no send deadline.
const QA_DOC = [
  "# Complaint response — printer delivery",
  "",
  "Timeline",
  "December 2, 2026: The printer was delivered in a broken state with an open box.",
  "The printer was delivered on December 2, 2026.",
  "December 21, 2026: Current date; draft response prepared.",
  "Facts",
  "The customer purchased a printer on December 2, 2026.",
  "Next step",
  "Send the draft response to the customer.",
  "Confirm the replacement delivery date with the supplier.",
].join("\n");

console.log("QA 17850 — the derivation lifts future steps, never record:");
{
  const d = deriveFollowThrough(QA_DOC);
  check("the document is actionable (it holds future steps)", d.actionable);
  check("exactly the two future actions are lifted", d.items.length === 2, JSON.stringify(d.items.map((i) => i.text)));
  check("no past event is lifted as a step", d.items.every((i) => !/delivered|purchased|broken|open box/i.test(i.text)), JSON.stringify(d.items.map((i) => i.text)));
  check("the current-date narration is not lifted", d.items.every((i) => !/current date|draft response prepared/i.test(i.text)), JSON.stringify(d.items.map((i) => i.text)));
  check("no item carries a past or current-date date", d.items.every((i) => i.date !== "2026-12-02" && i.date !== "2026-12-21"), JSON.stringify(d.items.map((i) => i.date)));
  const send = d.items.find((i) => i.text.startsWith("Send the draft response"));
  check("the customer step is lifted undated — the document sets no send deadline", !!send && send.kind === "do" && send.date === null, send ? `${send.text} / ${String(send.date)}` : "missing");
  const confirm = d.items.find((i) => i.text.startsWith("Confirm the replacement"));
  check("the second future action is lifted undated", !!confirm && confirm.kind === "do" && confirm.date === null, confirm ? confirm.text : "missing");

  // The card as persisted: the fallback derivation keeps the same promise.
  const fb = composeFollowThrough(QA_DOC, null, { jobId: "job_qa", generatedAt: GENERATED });
  check("the fallback card holds only future steps", !!fb && fb.items.length === 2 && fb.items.every((i) => i.date === null));
  check("an undated card materializes no calendar row", fb?.calendar_doc === null);
}

console.log("QA 17850 — a date attaches only when the document ties it to the step:");
{
  const qaStated = extractStatedDates(QA_DOC);
  const qaEvents = qaStated.ok ? qaStated.events : [];
  // The exact QA failure: the model dates the customer step by the
  // current-date line's 2026-12-21 — stated, but never tied to sending.
  const tied = gateProposedItems(
    [{ text: "Send the draft response to the customer", kind: "do", date: "2026-12-21" }],
    qaEvents, QA_DOC,
  );
  check("a stated date on an unrelated line does not attach to the step", tied.length === 1 && tied[0]!.date === null && tied[0]!.inferred_date, JSON.stringify(tied[0]));
  const docStated = extractStatedDates(DOC);
  const docEvents = docStated.ok ? docStated.events : [];
  const own = gateProposedItems(
    [{ text: "Send the report", kind: "do", date: "2026-12-20" }],
    docEvents, DOC,
  );
  check("a date on the step's own line is kept", own.length === 1 && own[0]!.date === "2026-12-20" && !own[0]!.inferred_date, JSON.stringify(own[0]));
  const rephrased = gateProposedItems(
    [{ text: "Deliver the replacement unit", kind: "do", date: "2026-12-20" }],
    docEvents, DOC,
  );
  check("a date stated for a different step is demoted", rephrased.length === 1 && rephrased[0]!.date === null && rephrased[0]!.inferred_date, JSON.stringify(rephrased[0]));
  // End to end: even a model that tries to borrow the current date cannot
  // put it on the persisted card.
  const card = composeFollowThrough(QA_DOC, [
    { text: "Send the draft response to the customer", kind: "do", date: "2026-12-21" },
    { text: "Confirm the replacement delivery date with the supplier", kind: "do", date: "2026-12-02" },
  ], { jobId: "job_qa2", generatedAt: GENERATED });
  check("the composed card carries no date at all", !!card && card.items.every((i) => i.date === null && i.inferred_date), JSON.stringify(card?.items.map((i) => [i.text, i.date, i.inferred_date])));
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
