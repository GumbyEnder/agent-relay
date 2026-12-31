/**
 * C-04 — the chat-born payment reminder must arrive as a deliverable, not as
 * throwaway prose (room 15576, one PR, three doors).
 *
 * What this proves, per the ruling's guard list:
 *   1. door a — "Can you make a payment reminder…" is a draft request
 *      (isDraftRequest nouns), and a GO turn in a conversation whose OWNER
 *      words asked for a written reminder/notice/letter/email is treated as
 *      requested (server wiring: requestedDraft set from the conversation's
 *      own words, never the reply's shape, never a size guess).
 *   2. door b — a one-off "make/write/draft a payment reminder" with no
 *      cadence anywhere is NOT a schedule ask (schedule_job not offered or
 *      run); the real schedule asks keep their doors.
 *   3. door c — the amounts the owner typed in their own chat messages count
 *      as supplied ($80 and $80.00 are the same number), so the chat-born
 *      draft naming them can be approved; an amount that appears only in an
 *      assistant message or nowhere in the owner's words still blocks.
 *   4. producesDeliverable is NOT widened: "what is a fence quote?" and
 *      "Reply with exactly: pong" still get no draft and no new version of
 *      an existing document.
 *
 * Runs the REAL modules against main-source too (the watched-red pass), so a
 * missing export prints a FAIL line instead of crashing the run.
 *
 *   run: npx tsx scripts/test-chat-deliver-turn.ts
 */
import { readFileSync } from "node:fs";
import * as intentModule from "../src/lib/buzzy/intent";
import type { MoneyCheck } from "../src/lib/buzzy/money";
import { checkMoney } from "../src/lib/buzzy/money";
import * as scheduleModule from "../src/lib/buzzy/scheduleJob";

const intent = intentModule as Record<string, unknown> as {
  isDraftRequest: (m: string) => boolean;
  producesDeliverable: (i: { renderedDocText: string | null; requestedDraft: boolean; draftGateOpen: boolean; hasExistingDraft: boolean; message: string }) => boolean;
  conversationAsksForWrittenMessage?: (m: string) => boolean;
};
const schedule = scheduleModule as unknown as { asksToManageSchedule: (m: string) => boolean };
const conversationAsks = intent.conversationAsksForWrittenMessage ?? (() => false);

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const src = (p: string) => readFileSync(p, "utf8");

const REPRO = "I need to send a payment reminder to Acme about invoice 1042 — it's $80 and it was due last Friday. Can you help me with it?";
const MAKE_REPRO = "Can you make a payment reminder for invoice 1042? It's $80 for Acme, 30 days late";
const REPRO_DRAFT = "Subject: Friendly reminder — Invoice 1042 was due last Friday.\nThe outstanding balance is $80.00. Please arrange payment at your convenience.";

function texts(check: MoneyCheck, tone?: string) {
  return check.items.filter((item) => !tone || item.tone === tone).map((item) => item.text);
}

function main() {
  // ── 1. door a: the ask is a draft request ─────────────────────────────
  check("the helper exists (conversationAsksForWrittenMessage)", typeof intent.conversationAsksForWrittenMessage === "function");
  check("make a payment reminder is a draft request", intent.isDraftRequest(MAKE_REPRO), "returned false");
  check("write me a payment reminder is a draft request", intent.isDraftRequest("write me a payment reminder for the client"), "returned false");
  check("draft a notice is a draft request", intent.isDraftRequest("draft a notice to the tenant about the inspection"), "returned false");
  check("a fence-quote question is still not a draft request", !intent.isDraftRequest("what is a fence quote?"), "returned true");
  check("an exact-pong instruction is still not a draft request", !intent.isDraftRequest("Reply with exactly: pong"), "returned true");
  check("remind-me-to is not a draft request (the schedule's door)", !intent.isDraftRequest("remind me to check invoices"), "returned true");

  // ── 1b. door a: the conversation's own words, owner turns only ────────
  check("the repro corpus asks for the written message", conversationAsks(REPRO), "returned false");
  check("an earlier owner turn asking for a reminder counts (starter door)", conversationAsks("ok, go ahead\n" + REPRO), "returned false");
  check("Just go, write the reminder asks for the written message", conversationAsks("Just go, write the reminder"), "returned false");
  check("a making ask for a notice counts", conversationAsks("I'd like you to prepare a notice for the tenants about the inspection"), "returned false");
  check("narration about a notice does not count", !conversationAsks("the notice arrived yesterday"), "returned true");
  check("a received email does not count", !conversationAsks("I got an email from the supplier about the order"), "returned true");
  check("no written thing, no ask", !conversationAsks("where is my order"), "returned true");
  check("empty corpus is no ask", !conversationAsks(""), "returned true");

  // ── 1c. door a: the server wiring ─────────────────────────────────────
  const serverSrc = src("src/lib/buzzy/server.ts");
  const wiring = (serverSrc.match(/if \(\s*step\.kind === "go"[\s\S]{0,900}?\)\s*\{[\s\S]{0,200}requestedDraft = true;/) ?? [""])[0];
  // C-04 follow-up: the corpus moved into the writtenAsk gate just above the
  // if-block, so the owner-turns assertion reads the gate, not the if-block.
  const gateBlock = (serverSrc.match(/const writtenAsk =[\s\S]{0,900}?requestedDraft = true;/) ?? [""])[0];
  check("the go turn consults the conversation's words (via the gate)", /conversationAsksForWrittenMessage\(|writtenAsk/.test(wiring), wiring.slice(0, 160));
  check("the corpus is OWNER turns only", /history\.filter\(\(h\) => h\.role === "user"\)/.test(gateBlock), gateBlock.slice(0, 300));
  check("an already-requested turn is untouched", /!requestedDraft/.test(wiring), wiring.slice(0, 200));
  check("a schedule ask keeps its own door (no double gate)", /!scheduleJobAsk/.test(wiring), wiring.slice(0, 200));
  check("the conversation rule is NOT producesDeliverable or a size change (only complaint corrections excepted)", /goMakesSomething = !complaintCorrectionSlot && step\.kind === "go" && assessment\.size !== "small" && !orchestrating && !browserGo && !scheduleAsk && !scheduleJobAsk;/.test(serverSrc) && !/goMakesSomethingBase/.test(serverSrc), "goMakesSomething changed without the exact complaint-correction-only exception");

  // ── 1d. C-04 follow-up (defect 1, room 16043): the rule arms only the
  //        DELIVERING turn — an ordinary question in a chat that already
  //        holds a delivered draft must not re-arm the gate from history. ──
  // The gate, exactly as wired in server.ts: with a draft on file only the
  // CURRENT turn's words arm the rule; with none, the conversation's words
  // (this turn + earlier owner turns) still decide.
  const armsOn = (turnMessage: string, draftOnFile: boolean, earlierOwnerTurns: string[]) =>
    draftOnFile
      ? conversationAsks(turnMessage)
      : conversationAsks([turnMessage, ...earlierOwnerTurns].join("\n"));
  check("the wiring narrows on hasExistingDraft", /const writtenAsk = hasExistingDraft\s*\?\s*conversationAsksForWrittenMessage\(message\)/.test(serverSrc), "the hasExistingDraft narrowing is missing");
  check("the wiring keeps the owner-turns history scan for a chat with no draft on file", /: conversationAsksForWrittenMessage\(\s*\[message, \.\.\.history\.filter\(\(h\) => h\.role === "user"\)\.map\(\(h\) => h\.content\)\]\.join\("\\n"\),\s*\)/.test(serverSrc), "the history scan is gone");
  check("the go rule consumes the gate (not a second scan of its own)", /!scheduleJobAsk &&\s*writtenAsk\s*\)/.test(serverSrc), "the go rule does not read writtenAsk");
  check("ordinary question after a delivered draft does not arm (the repro)", !armsOn("what is a fence quote?", true, [REPRO]), "armed");
  check("the second genuine written ask after a delivered draft still arms", armsOn("now write a late notice for the same invoice", true, [REPRO]), "not armed");
  check("no draft on file: the ask in history still arms (the C-04 repro)", armsOn("Just go for it", false, [REPRO]), "not armed");
  check("no draft on file: no written ask anywhere does not arm", !armsOn("Just go for it", false, ["where is my order"]), "armed");

  // ── 2. door b: routing ─────────────────────────────────────────────────
  check("the repro (need to send) is not a schedule ask", !schedule.asksToManageSchedule(REPRO), "returned true");
  check("make a payment reminder is not a schedule ask", !schedule.asksToManageSchedule(MAKE_REPRO), "returned true");
  check("write a reminder for the client is not a schedule ask", !schedule.asksToManageSchedule("write a reminder for the client about the overdue balance"), "returned true");
  check("draft a payment reminder with no cadence is not a schedule ask", !schedule.asksToManageSchedule("draft a payment reminder for invoice 77"), "returned true");
  check("remind me every Monday to check invoices still schedules", schedule.asksToManageSchedule("Remind me every Monday to check invoices"), "returned false");
  check("remind me to call the plumber tomorrow still schedules", schedule.asksToManageSchedule("remind me to call the plumber tomorrow"), "returned false");
  check("set up a reminder to check the invoices still schedules", schedule.asksToManageSchedule("set up a reminder to check the invoices"), "returned false");
  check("a cadence makes make-a-reminder a schedule again", schedule.asksToManageSchedule("make a reminder to chase the supplier monthly"), "returned false");
  check("a reminder letter is still a document, not a schedule", !schedule.asksToManageSchedule("draft a reminder letter to the supplier"), "returned true");
  check("weekly summary by email is still a schedule ask", schedule.asksToManageSchedule("send me a weekly summary of invoices"), "returned false");

  // ── 3. door c: the money check ────────────────────────────────────────
  const chatBorn = checkMoney({ draft: REPRO_DRAFT, facts: [], brief: [], kind: "", ownerWords: REPRO });
  check("the chat-born repro is not blocked", !chatBorn.blocksApproval, JSON.stringify(chatBorn.items));
  check("the amount reads as the one the owner typed", texts(chatBorn, "match").some((t) => t.includes("The amount is the one you typed ($80.00).")), texts(chatBorn).join(" | "));
  check("$80 and $80.00 are the same number", !checkMoney({ draft: "Please pay $80.00.", facts: [], brief: [], kind: "", ownerWords: "it's $80 and it was due" }).blocksApproval, "blocked");

  const assistantOnly = checkMoney({ draft: REPRO_DRAFT, facts: [], brief: [], kind: "", ownerWords: "hello" });
  check("an amount nowhere in the owner's words still blocks", assistantOnly.blocksApproval, JSON.stringify(assistantOnly.items));
  check("the block says nobody supplied it", texts(assistantOnly, "wrong").some((t) => t.includes("nobody supplied") && t.includes("$80.00")), texts(assistantOnly).join(" | "));

  const invented = checkMoney({ draft: "The balance due is $120.00.", facts: [], brief: [], kind: "", ownerWords: REPRO });
  check("a different amount the owner never typed still blocks", invented.blocksApproval, JSON.stringify(invented.items));

  // Paper facts and the confirmed brief keep working as today (existing
  // suite test-money-check covers the rest; these pin the interaction).
  const paper: Parameters<typeof checkMoney>[0] = {
    draft: "",
    facts: [{ key: "amount", label: "Amount", value: "$420.00", status: "proposed", place: "the file invoice.txt", source: "" }],
    brief: [],
    kind: "invoice",
  };
  const paperStillWins = checkMoney({ ...paper, draft: "Please pay $420.00.", ownerWords: REPRO });
  check("the paper amount still matches as before", !paperStillWins.blocksApproval, JSON.stringify(paperStillWins.items));
  const paperConflict = checkMoney({ ...paper, draft: "Please pay $80.00.", ownerWords: REPRO });
  check("an owner-typed amount does not override the paper's amount", paperConflict.blocksApproval, JSON.stringify(paperConflict.items));
  check("the money check takes ownerWords as an input", /ownerWords/.test(src("public/buzzy/money-check.js")), "ownerWords not read");

  // The caller passes ONLY owner messages — an amount that appears only in a
  // reply can never ride in as ownerWords.
  const talkSrc = src("public/buzzy/talk.html");
  const ownerFn = (talkSrc.match(/function ownerWordsForCheck\(\) \{[\s\S]{0,400}/) ?? [""])[0];
  check("talk.html builds ownerWords from the transcript", /ownerWordsForCheck/.test(talkSrc) && /ownerWords: ownerWordsForCheck\(\)/.test(talkSrc), "wiring missing");
  check("talk.html passes only user-role messages", /msgs\[i\]\.role === "user"/.test(ownerFn), ownerFn.slice(0, 200));

  // ── 4. producesDeliverable is not widened ──────────────────────────────
  check("an ordinary question in a draft-holding chat delivers nothing", !intent.producesDeliverable({ renderedDocText: null, requestedDraft: false, draftGateOpen: true, hasExistingDraft: true, message: "what is a fence quote?" }), "delivered");
  check("an exact-pong turn delivers nothing", !intent.producesDeliverable({ renderedDocText: null, requestedDraft: false, draftGateOpen: false, hasExistingDraft: false, message: "Reply with exactly: pong" }), "delivered");
  check("a requested turn still delivers", intent.producesDeliverable({ renderedDocText: null, requestedDraft: true, draftGateOpen: true, hasExistingDraft: false, message: "go" }), "not delivered");
  const intentSrc = src("src/lib/buzzy/intent.ts");
  check(
    "producesDeliverable keeps exactly its three conditions",
    /return \(\s*!!input\.renderedDocText \|\|\s*input\.requestedDraft \|\|\s*\(input\.hasExistingDraft && isRevisionRequest\(input\.message\)\)\s*\);/.test(intentSrc),
    "producesDeliverable changed",
  );

  // ── result ──────────────────────────────────────────────────────────────
  console.log(failures === 0 ? "\nchat-deliver-turn: all checks passed" : `\nchat-deliver-turn: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
