/**
 * CR-47 (#601) — meeting capture: notes or a transcript into minutes, then action cards.
 *
 * What this proves, in the order the review asked for it:
 *   (a) a fixture transcript reads into proposed lines — attendees, decisions,
 *       actions and the next agenda, each ONLY when the source states it — and
 *       the deterministic guard warns on an invented action and strips it;
 *   (b) confirming one action writes exactly one card on that job's board;
 *   (c) a second run does not blindly duplicate (idempotent write);
 *   (d) a second account cannot read the first's job (404, nothing written).
 * Plus the wiring: the recipe and starter are configured, the playbook carries
 * the four checks, the paper read detects meeting notes, and the tool gate
 * still offers write_paper_cards on a paper turn.
 *
 * Runs the REAL module against the REAL migrations on PGlite, so the SQL and
 * the rules are checked against each other rather than against my memory of
 * them.
 *
 *   run: npx tsx scripts/test-meeting-capture.ts
 */
import { getSql } from "@/lib/db";
import { readPaper, savePaper, updatePaperLine } from "@/lib/buzzy/paper";
import {
  inboundCheck,
  inboundReport,
  inboundWriteCards,
  inboundCards,
  newestPaperId,
  asksForPaperCards,
} from "@/lib/buzzy/inboundCheck";
import {
  MEETING_KEYS,
  MEETING_DISCOVERY,
  isMeetingNotes,
  readMeeting,
  meetingChecks,
  hasMeetingWarning,
  reconcileMeetingDraft,
  meetingEvidenceText,
  meetingSourceText,
  meetingPaperState,
  meetingPromptBlock,
  ownerLedAction,
  isCommandAnswer,
} from "@/lib/buzzy/meetingCapture";
import { ownerBackedDiscovery } from "@/lib/buzzy/ownerWords";
import { sanitizeMemoryText, sanitizeReplyText } from "@/lib/buzzy/sanitizer";
import { getRecipe, validateRecipe } from "@/lib/buzzy/recipes";
import { getStarter, discoveryFor } from "@/lib/buzzy/starters";
import { TYPE_PLAYBOOKS, playbookChecks } from "@/lib/buzzy/playbooks";
import { offeredToolNames, policyFor } from "@/lib/buzzy/toolRegistry";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

/** Canonical form for comparing stored jsonb: key order never matters. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return (
      "{" +
      Object.keys(o)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canon(o[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(v);
}

const run = Date.now().toString(36);
const USER = `cr47_${run}`;
const OTHER = `cr47other_${run}`;
const CO = `co_${run}a1b2c3d4`;

// ── the fixture transcript ───────────────────────────────────────────────
// Stated: who attended, one decision, one action with an owner. The last line
// is a plain note — it is NOT an action (no owner leads it), so the read must
// not propose it as one.
const TRANSCRIPT = [
  "Attendees: Dana, Marcus",
  "We decided to move the launch to March.",
  "Dana will send the invoice by Friday.",
  "Send the follow-up email by Friday.",
].join("\n");

// The minutes the model is expected to produce from that transcript.
const CLEAN_DRAFT = [
  "## Attendees",
  "- Dana, Marcus",
  "",
  "## Decisions",
  "- Move the launch to March",
  "",
  "## Actions",
  "- Dana to send the invoice by Friday",
].join("\n");

// The same minutes with an invented action nobody recorded.
const INVENTED_DRAFT = [
  "## Attendees",
  "- Dana, Marcus",
  "",
  "## Decisions",
  "- Move the launch to March",
  "",
  "## Actions",
  "- Dana to send the invoice by Friday",
  "- Marcus to redesign the website",
].join("\n");

// The same minutes with an attendee the notes never named.
const INVENTED_ATTENDANCE = [
  "## Attendees",
  "- Dana, Marcus",
  "- Priya",
  "",
  "## Decisions",
  "- Move the launch to March",
  "",
  "## Actions",
  "- Dana to send the invoice by Friday",
].join("\n");

// The same minutes with an action that has no stated owner.
const OWNERLESS_DRAFT = [
  "## Attendees",
  "- Dana, Marcus",
  "",
  "## Decisions",
  "- Move the launch to March",
  "",
  "## Actions",
  "- Dana to send the invoice by Friday",
  "- Send the follow-up email by Friday",
].join("\n");

async function main() {
  const sql = await getSql();

  // ── (a) intake: only stated lines are proposed ─────────────────────────
  check("the fixture is detected as meeting notes", isMeetingNotes(TRANSCRIPT));
  check(
    "a letter that says 'we decided' is not meeting notes",
    !isMeetingNotes("Dear Sir, we decided to accept your offer. Yours, Dana"),
  );
  check(
    "an invoice is not meeting notes",
    !isMeetingNotes("Invoice #118. Total due $1,250.00 by 2026-12-01."),
  );

  const lines = readMeeting({ text: TRANSCRIPT, place: "the notes you pasted" });
  check(
    "the read proposes the stated attendees",
    lines.some((l) => l.key === "attendees" && l.value === "Dana, Marcus"),
    JSON.stringify(lines),
  );
  check(
    "the read proposes the stated decision",
    lines.some((l) => l.key === "decision" && /move the launch to march/i.test(l.value)),
    JSON.stringify(lines),
  );
  check(
    "the read proposes the stated action with its owner",
    lines.some((l) => l.key === "action" && /Dana will send the invoice by Friday/i.test(l.value)),
    JSON.stringify(lines),
  );
  check(
    "a plain note with no owner is not proposed as an action",
    !lines.some((l) => l.key === "action" && /follow-up email/i.test(l.value)),
    JSON.stringify(lines),
  );
  check("no agenda line when the notes state none", !lines.some((l) => l.key === "agenda"));

  // ── CR-47 B5: a sentence nobody owns is not an owned action ─────────────
  // Live QA (room 13733): "Someone needs to chase the landlord about parking."
  // was offered as an Action with a "That's right" button, because
  // ACTION_SENTENCE_RE had /i and [A-Z] therefore matched any word.
  const QA_NOTES = [
    "Attendees: Priya, Tomas",
    "We decided to switch the courier to Northline from January",
    "Priya will book the courier by Friday",
    "Tomas will update the delivery sheet by Monday",
    "Sam will tell the warehouse by Tuesday",
    "Someone needs to chase the landlord about parking.",
  ].join("\n");
  const qaLines = readMeeting({ text: QA_NOTES, place: "the notes you pasted" });
  check(
    "an ownerless sentence is not proposed as an action (B5)",
    !qaLines.some((l) => l.key === "action" && /landlord/i.test(l.value)),
    JSON.stringify(qaLines),
  );
  check(
    "the three named actions are still proposed (B5)",
    qaLines.filter((l) => l.key === "action").length === 3,
    JSON.stringify(qaLines),
  );
  check("a named person leading the line is an owned action", ownerLedAction("Priya will book the courier by Friday"));
  check("a pronoun-led line is not an owned action", !ownerLedAction("Someone needs to chase the landlord"));
  check("'The team will…' is not an owned action", !ownerLedAction("The team will chase the landlord"));
  const qaOwnerless = meetingChecks(
    ["## Actions", "- Someone needs to chase the landlord about parking."].join("\n"),
    QA_NOTES,
  );
  check(
    "an ownerless action in the minutes still warns (B5)",
    qaOwnerless.find((c) => c.id === "actions_owned")?.verdict === "warning",
    JSON.stringify(qaOwnerless),
  );

  // ── CR-47 B2: "the confirmed actions on the board" is the card ask ─────
  check(
    "the QA wording opens the card tool (B2)",
    asksForPaperCards("Put the confirmed actions on the board."),
  );
  check("the cards wording still opens it", asksForPaperCards("Put the confirmed actions on the board as cards."));
  check(
    "a question about the board still does not (B2 control)",
    !asksForPaperCards("How do I put cards on the board?"),
  );

  // ── CR-47 B3: the reply may say "transcript" ───────────────────────────
  const transcriptReply = "I read the transcript and built the minutes from it. The transcript names Priya and Tomas.";
  check("the reply keeps the word transcript (B3)", sanitizeReplyText(transcriptReply) === transcriptReply);
  check(
    "the memory row still redacts a transcript line (B3 control)",
    /\[redacted\]/.test(sanitizeMemoryText("Full transcript: Priya and Tomas spoke about the courier.")),
  );
  check(
    "the reply still redacts an internal model id (B3)",
    /\[redacted\]/.test(sanitizeReplyText("model_id: qwen/qwen3.8-max")),
  );

  // ── CR-47 B4: a command is not a discovery answer ──────────────────────
  check("a card command is not a meeting answer (B4)", isCommandAnswer("Put the confirmed actions on the board"));
  check("a minutes command is not a meeting answer (B4)", isCommandAnswer("Build the minutes from these notes."));
  check("a stated action is still an answer (B4 control)", !isCommandAnswer("Priya will book the courier by Friday"));
  check(
    "every proposed line is one of the four meeting keys",
    lines.every((l) => (MEETING_KEYS as readonly string[]).includes(l.key)),
  );

  // Notes with no attendance: no attendees line at all.
  const noAttendance = readMeeting({
    text: "We decided to move the launch to March.\nDana will send the invoice by Friday.",
    place: "the notes you pasted",
  });
  check(
    "no attendees line when the notes never state who attended",
    !noAttendance.some((l) => l.key === "attendees"),
    JSON.stringify(noAttendance),
  );

  // ── (a) the deterministic guard: invented lines warn and are stripped ──
  const clean = meetingChecks(CLEAN_DRAFT, TRANSCRIPT);
  check("a clean draft passes all four checks", !hasMeetingWarning(clean), JSON.stringify(clean));
  check(
    "the four checks run in order",
    clean.map((c) => c.id).join() ===
      "attendance_sourced,decisions_sourced,actions_sourced,actions_owned",
    clean.map((c) => c.id).join(),
  );

  const invented = meetingChecks(INVENTED_DRAFT, TRANSCRIPT);
  const inventedAction = invented.find((c) => c.id === "actions_sourced");
  check(
    "an invented action warns",
    inventedAction?.verdict === "warning" && /redesign the website/.test(inventedAction.detail),
    JSON.stringify(inventedAction),
  );
  check(
    "the stated decision does not warn",
    invented.find((c) => c.id === "decisions_sourced")?.verdict === "verified",
  );

  const attendance = meetingChecks(INVENTED_ATTENDANCE, TRANSCRIPT);
  const attendanceCheck = attendance.find((c) => c.id === "attendance_sourced");
  check(
    "an invented attendee warns",
    attendanceCheck?.verdict === "warning" && /Priya/.test(attendanceCheck.detail),
    JSON.stringify(attendanceCheck),
  );

  const ownerless = meetingChecks(OWNERLESS_DRAFT, TRANSCRIPT);
  const ownerlessCheck = ownerless.find((c) => c.id === "actions_owned");
  check(
    "an action with no stated owner warns",
    ownerlessCheck?.verdict === "warning" && /follow-up email/.test(ownerlessCheck.detail),
    JSON.stringify(ownerlessCheck),
  );

  // The repair: strip what the source never said, mark what is open, and be
  // idempotent — a second pass must not change the repaired text.
  const repaired = reconcileMeetingDraft(INVENTED_DRAFT, TRANSCRIPT);
  check(
    "the invented action is removed from the actions list",
    !/- Marcus to redesign the website/.test(repaired.text),
    repaired.text,
  );
  check(
    "the removal is named in the open-questions list",
    /\[To confirm \(action\)/.test(repaired.text),
    repaired.text,
  );
  check(
    "the stated lines survive",
    /Dana to send the invoice by Friday/.test(repaired.text) &&
      /Move the launch to March/.test(repaired.text),
  );
  check(
    "the repair is idempotent",
    reconcileMeetingDraft(repaired.text, TRANSCRIPT).text === repaired.text,
  );

  const repairedAttendance = reconcileMeetingDraft(INVENTED_ATTENDANCE, TRANSCRIPT);
  check(
    "the invented attendee is removed from the attendance list",
    !/- Priya/.test(repairedAttendance.text),
    repairedAttendance.text,
  );
  check(
    "the attendance removal is named",
    /\[To confirm \(attendance\)/.test(repairedAttendance.text),
    repairedAttendance.text,
  );
  check(
    "the attendance repair is idempotent",
    reconcileMeetingDraft(repairedAttendance.text, TRANSCRIPT).text === repairedAttendance.text,
  );

  // A section whose EVERY item was invented is dropped whole, not left empty.
  const allInventedAttendance = [
    "## Attendees",
    "- Priya",
    "",
    "## Decisions",
    "- Move the launch to March",
    "",
    "## Actions",
    "- Dana to send the invoice by Friday",
  ].join("\n");
  const repairedAllAttendance = reconcileMeetingDraft(allInventedAttendance, TRANSCRIPT);
  check(
    "an empty attendance section is dropped with its items",
    !/## Attendees/.test(repairedAllAttendance.text),
    repairedAllAttendance.text,
  );

  const repairedOwnerless = reconcileMeetingDraft(OWNERLESS_DRAFT, TRANSCRIPT);
  check(
    "the ownerless action is marked, not removed",
    /Send the follow-up email by Friday — \[Owner to confirm\]/.test(repairedOwnerless.text),
    repairedOwnerless.text,
  );
  check(
    "the owner is flagged once, inline, not again in the open questions (room 13888 c)",
    /Send the follow-up email by Friday — \[Owner to confirm\]/.test(repairedOwnerless.text) &&
      !/\[To confirm \(owner\)/.test(repairedOwnerless.text),
    repairedOwnerless.text,
  );
  check(
    "the ownerless repair is idempotent",
    reconcileMeetingDraft(repairedOwnerless.text, TRANSCRIPT).text === repairedOwnerless.text,
  );

  check(
    "a clean draft comes back byte-identical",
    reconcileMeetingDraft(CLEAN_DRAFT, TRANSCRIPT).text === CLEAN_DRAFT,
  );

  // ── CR-47 B1 (room 13815): the guard agrees with the notes it was given ──
  // The live failure: the prompt had the notes (B1, #647) but the guard deleted
  // the decision the notes plainly record ("starting January" for "from
  // January"), deleted the unowned landlord line, marked every owned action
  // "[Owner to confirm]", and deleted the minutes' own closing sentence.
  const QA_MINUTES = [
    "# Meeting Minutes",
    "",
    "## Attendees",
    "- Priya",
    "- Tomas",
    "",
    "## Decisions",
    "- Switch courier to Northline starting January.",
    "",
    "## Actions",
    "- Priya will book the courier by Friday.",
    "- Tomas will update the delivery sheet by Monday.",
    "- Chase the landlord about the parking issue.",
    "",
    "Thanks — please confirm if these lines are accurate before this goes out to everyone on the team.",
  ].join("\n");
  const qaChecks = meetingChecks(QA_MINUTES, QA_NOTES);
  check(
    "a one-word paraphrase is still the decision the notes record (B1)",
    qaChecks.find((c) => c.id === "decisions_sourced")?.verdict === "verified",
    JSON.stringify(qaChecks.find((c) => c.id === "decisions_sourced")),
  );
  check(
    "the notes' own actions are sourced (B1)",
    qaChecks.find((c) => c.id === "actions_sourced")?.verdict === "verified",
    JSON.stringify(qaChecks.find((c) => c.id === "actions_sourced")),
  );
  check(
    "only the ownerless landlord line is marked (B1)",
    qaChecks.find((c) => c.id === "actions_owned")?.verdict === "warning" &&
      /landlord/i.test(qaChecks.find((c) => c.id === "actions_owned")!.detail),
    JSON.stringify(qaChecks.find((c) => c.id === "actions_owned")),
  );
  const qaRepaired = reconcileMeetingDraft(QA_MINUTES, QA_NOTES);
  check(
    "the decision survives the repair (B1)",
    /^- Switch courier to Northline starting January\.$/m.test(qaRepaired.text),
    qaRepaired.text,
  );
  check(
    "the owned actions survive the repair (B1)",
    /Priya will book the courier by Friday/.test(qaRepaired.text) &&
      /Tomas will update the delivery sheet by Monday/.test(qaRepaired.text),
    qaRepaired.text,
  );
  check(
    "the landlord line is kept and marked unassigned (B1)",
    /Chase the landlord about the parking issue\. — \[Owner to confirm\]/.test(qaRepaired.text),
    qaRepaired.text,
  );
  check(
    "the minutes' own closing sentence is not an action (B1)",
    /Thanks — please confirm if these lines are accurate before this goes out to everyone on the team\./.test(
      qaRepaired.text,
    ) && !/\[To confirm \(action\): the minutes said “Thanks/.test(qaRepaired.text),
    qaRepaired.text,
  );
  check(
    "the B1 repair is idempotent",
    reconcileMeetingDraft(qaRepaired.text, QA_NOTES).text === qaRepaired.text,
  );

  // The guard must still catch what the notes do NOT say.
  const changedDate = meetingChecks(
    ["## Decisions", "- Move the launch to March"].join("\n"),
    ["Attendees: Dana, Marcus", "We decided to move the launch to April."].join("\n"),
  );
  check(
    "a changed month is still an invented decision",
    changedDate.find((c) => c.id === "decisions_sourced")?.verdict === "warning",
    JSON.stringify(changedDate.find((c) => c.id === "decisions_sourced")),
  );
  const inventedDate = meetingChecks(
    ["## Actions", "- Priya will send the rate card by 2026-12-14"].join("\n"),
    ["Priya will send the rate card by Monday"].join("\n"),
  );
  check(
    "a date the notes never state is still an invented action",
    inventedDate.find((c) => c.id === "actions_sourced")?.verdict === "warning",
    JSON.stringify(inventedDate.find((c) => c.id === "actions_sourced")),
  );
  const nameFirst = meetingChecks(
    ["## Actions", "- Priya: send the rate card by Monday", "- Tomas — confirm the windows by Wednesday"].join(
      "\n",
    ),
    QA_NOTES,
  );
  check(
    "'Name: action' and 'Name — action' both count as owned",
    nameFirst.find((c) => c.id === "actions_owned")?.verdict === "verified",
    JSON.stringify(nameFirst.find((c) => c.id === "actions_owned")),
  );
  const plainLines = reconcileMeetingDraft(
    [
      "## Actions",
      "Priya will book the courier by Friday",
      "Chase the landlord about parking",
      "",
      "Please confirm these lines are accurate.",
    ].join("\n"),
    QA_NOTES,
  );
  check(
    "a plain-line actions section still marks the unowned line",
    /Chase the landlord about parking — \[Owner to confirm\]/.test(plainLines.text),
    plainLines.text,
  );
  // ── room 13859 B1a: the model's no-owner placeholder is not a name ──────
  // The notes say "Someone needs to chase the landlord about parking."; the
  // model wrote the gap as a label at 1280 ("[Unassigned]: Chase the landlord
  // about parking.") and as a subject at 390 ("[Name of person] needs to chase
  // the landlord about parking."). The guard read the bracket as a stranger's
  // name, deleted the note's own line and told the owner the notes never
  // recorded it.
  for (const [label, line] of [
    ["[Unassigned] label", "- [Unassigned]: Chase the landlord about parking."],
    ["[Name of person] subject", "- [Name of person] needs to chase the landlord about parking."],
  ] as const) {
    const draft = ["# Meeting Minutes", "", "## Actions", line].join("\n");
    const checks = meetingChecks(draft, QA_NOTES);
    check(
      `the placeholder line is sourced, not invented (${label})`,
      checks.find((c) => c.id === "actions_sourced")?.verdict === "verified",
      JSON.stringify(checks.find((c) => c.id === "actions_sourced")),
    );
    const repaired = reconcileMeetingDraft(draft, QA_NOTES);
    check(
      `the placeholder line is kept and marked open (${label})`,
      /chase the landlord about parking\. — \[Owner to confirm\]/i.test(repaired.text),
      repaired.text,
    );
    check(
      `the guard does not claim the notes lack it (${label})`,
      !/The notes do not record this action/.test(repaired.text),
      repaired.text,
    );
  }
  check(
    "the [Unassigned] label does not survive into the minutes",
    !/\[Unassigned\]/.test(
      reconcileMeetingDraft("# Minutes\n\n## Actions\n- [Unassigned]: Chase the landlord about parking.", QA_NOTES).text,
    ),
  );
  const inventedWithPlaceholder = meetingChecks(
    ["## Actions", "- [Unassigned]: Chase the plumber about the boiler"].join("\n"),
    QA_NOTES,
  );
  check(
    "an invented action with a placeholder is still caught",
    inventedWithPlaceholder.find((c) => c.id === "actions_sourced")?.verdict === "warning",
    JSON.stringify(inventedWithPlaceholder.find((c) => c.id === "actions_sourced")),
  );

  // ── room 13913: a placeholder with NO colon is still a placeholder ──────
  // Live QA at 1280 and 390 on 8f1d6083: the model wrote the gap as a bracket
  // and then the action with no separator — "* [Assignee] to chase the landlord
  // about parking." / "* [Name needed] to chase …". `[Assignee]` was not in the
  // placeholder vocabulary, and `[Name needed]` carried a word the bracket rule
  // does not allow, so the bracket read as a stranger's name: the guard deleted
  // the notes' own line and told the owner the minutes never recorded an action
  // the notes plainly state. A gap label is a gap label with or without the
  // colon, and the vocabulary has to carry the role words a model reaches for.
  for (const [label, line] of [
    ["[Assignee] no colon", "- [Assignee] to chase the landlord about parking."],
    ["[Name needed] no colon", "- [Name needed] to chase the landlord about parking."],
    ["[Owner needed] colon", "- [Owner needed]: Chase the landlord about parking."],
    ["[Owner] no colon", "- [Owner] to chase the landlord about parking."],
    ["[Assignee] colon", "- [Assignee]: Chase the landlord about parking."],
    ["[TBD] dash", "- [TBD] — Chase the landlord about parking."],
    ["[TBD] no separator", "- [TBD] to chase the landlord about parking."],
  ] as const) {
    const draft = ["# Meeting Minutes", "", "## Actions", line].join("\n");
    const checks = meetingChecks(draft, QA_NOTES);
    check(
      `a placeholder without a colon is sourced (${label})`,
      checks.find((c) => c.id === "actions_sourced")?.verdict === "verified",
      JSON.stringify(checks.find((c) => c.id === "actions_sourced")),
    );
    const repaired = reconcileMeetingDraft(draft, QA_NOTES);
    check(
      `a placeholder without a colon is kept and marked open (${label})`,
      /chase the landlord about parking\. — \[Owner to confirm\]/i.test(repaired.text),
      repaired.text,
    );
    check(
      `a placeholder without a colon raises no false question (${label})`,
      !/The notes do not record this action/.test(repaired.text),
      repaired.text,
    );
  }
  // ── room 13985: a slash-joined gap label is still one label ─────────────
  // Live QA on 8c513f13 at 390: the model wrote the gap as two roles joined by
  // a slash — "* [Name/Role] to chase the landlord about parking." — and the
  // bracket read as a stranger's name ("name" and "role" are not in the notes),
  // so the guard deleted the notes' own line and raised a false "the notes do
  // not record this action" question. A joined pair is one placeholder, with or
  // without the colon, and it takes the same open marker as "[Name needed]".
  for (const [label, line] of [
    ["[Name/Role] no colon", "- [Name/Role] to chase the landlord about parking."],
    ["[Name/Role] colon", "- [Name/Role]: chase the landlord about parking."],
    ["[Owner/Assignee] no colon", "- [Owner/Assignee] to chase the landlord about parking."],
    ["[Owner/Assignee] colon", "- [Owner/Assignee]: chase the landlord about parking."],
    ["[Name / Owner] no colon", "- [Name / Owner] to chase the landlord about parking."],
    ["[Name / Owner] colon", "- [Name / Owner]: chase the landlord about parking."],
    ["[Owner or Assignee] no colon", "- [Owner or Assignee] to chase the landlord about parking."],
  ] as const) {
    const draft = ["# Meeting Minutes", "", "## Actions", line].join("\n");
    const checks = meetingChecks(draft, QA_NOTES);
    check(
      `a slash gap label is sourced (${label})`,
      checks.find((c) => c.id === "actions_sourced")?.verdict === "verified",
      JSON.stringify(checks.find((c) => c.id === "actions_sourced")),
    );
    const repaired = reconcileMeetingDraft(draft, QA_NOTES);
    check(
      `a slash gap label is kept and marked open (${label})`,
      /chase the landlord about parking\.? — \[Owner to confirm\]/i.test(repaired.text),
      repaired.text,
    );
    check(
      `a slash gap label raises no false question (${label})`,
      !/The notes do not record this action/.test(repaired.text),
      repaired.text,
    );
  }
  // The other direction, with the same slash shapes: widening the vocabulary
  // must not turn a gap label into a licence for an invented action.
  const slashInvention = meetingChecks(
    ["## Actions", "- [Name/Role] to chase the plumber about the boiler."].join("\n"),
    QA_NOTES,
  );
  check(
    "a slash gap label does not make an invented action traceable",
    slashInvention.find((c) => c.id === "actions_sourced")?.verdict === "warning",
    JSON.stringify(slashInvention.find((c) => c.id === "actions_sourced")),
  );
  const slashRepaired = reconcileMeetingDraft(
    ["## Actions", "- [Name/Role] to chase the plumber about the boiler."].join("\n"),
    QA_NOTES,
  );
  check(
    "an invented action behind a slash gap label is still pulled into a question",
    /The notes do not record this action/.test(slashRepaired.text) &&
      !/\[Owner to confirm\]/.test(slashRepaired.text),
    slashRepaired.text,
  );

  // The other direction: a bracket is not a licence to hide a real name. A
  // person in brackets is a name like any other and an invented one is caught.
  const bracketedName = meetingChecks(
    ["## Actions", "- [Priya] to send the rate card by Monday."].join("\n"),
    QA_NOTES,
  );
  check(
    "a bracketed person is still traced as a name, not stripped",
    bracketedName.find((c) => c.id === "actions_sourced")?.verdict === "warning",
    JSON.stringify(bracketedName.find((c) => c.id === "actions_sourced")),
  );
  const bracketedInvention = meetingChecks(
    ["## Actions", "- [Assignee] to chase the plumber about the boiler"].join("\n"),
    QA_NOTES,
  );
  check(
    "a gap label does not make an invented action traceable",
    bracketedInvention.find((c) => c.id === "actions_sourced")?.verdict === "warning",
    JSON.stringify(bracketedInvention.find((c) => c.id === "actions_sourced")),
  );

  check(
    "a closing paragraph after plain lines is untouched",
    /Please confirm these lines are accurate\./.test(plainLines.text) &&
      !/\[To confirm \(action\): the minutes said “Please/.test(plainLines.text),
    plainLines.text,
  );

  // ── room 13888 (a)(c): the model's sign-off, and one owner flag ─────────
  // At 1280 the sign-off sat directly under the last bullet — no blank line —
  // so the repair read it as a recorded action, found the notes never said it,
  // and told the owner the minutes had invented the assistant's own question.
  // The landlord line was also flagged twice: inline and again in the open
  // questions. A request is never evidence, and one flag is enough.
  const SIGNOFF = "Please confirm the owner for the action regarding the landlord to finalize these minutes.";
  const SIGNOFF_DRAFT = [
    "# Meeting Minutes",
    "",
    "## Attendees",
    "- Priya",
    "- Tomas",
    "",
    "## Decisions",
    "- Switch courier to Northline starting January.",
    "",
    "## Actions",
    "- Priya will book the courier by Friday.",
    "- Tomas will update the delivery sheet by Monday.",
    "- Chase the landlord about parking.",
    SIGNOFF,
  ].join("\n");
  const signoffChecks = meetingChecks(SIGNOFF_DRAFT, QA_NOTES);
  check(
    "the model's sign-off is not an untraced action (room 13888 a)",
    signoffChecks.find((c) => c.id === "actions_sourced")?.verdict === "verified",
    JSON.stringify(signoffChecks.find((c) => c.id === "actions_sourced")),
  );
  const signoffRepaired = reconcileMeetingDraft(SIGNOFF_DRAFT, QA_NOTES);
  check(
    "the sign-off survives the repair untouched (room 13888 a)",
    signoffRepaired.text.includes(SIGNOFF) && !/\[To confirm \(action\)/.test(signoffRepaired.text),
    signoffRepaired.text,
  );
  check(
    "the landlord owner is flagged once, inline (room 13888 c)",
    (signoffRepaired.text.match(/\[Owner to confirm\]/g) ?? []).length === 1 &&
      !/\[To confirm \(owner\)/.test(signoffRepaired.text),
    signoffRepaired.text,
  );
  check(
    "no open-questions list is added when the inline marker says it all (room 13888 c)",
    !/Open questions to settle before this goes out/.test(signoffRepaired.text),
    signoffRepaired.text,
  );
  check(
    "the 13888 repair is idempotent",
    reconcileMeetingDraft(signoffRepaired.text, QA_NOTES).text === signoffRepaired.text,
    reconcileMeetingDraft(signoffRepaired.text, QA_NOTES).text,
  );
  // The guard still catches a real invented action sitting in the same place.
  const inventedLast = reconcileMeetingDraft(
    ["## Actions", "- Priya will book the courier by Friday.", "- Marcus will redesign the website."].join("\n"),
    QA_NOTES,
  );
  check(
    "an invented action under the last bullet is still removed (room 13888)",
    !/^- Marcus will redesign/m.test(inventedLast.text) &&
      /\[To confirm \(action\): the minutes said “Marcus will redesign the website”/.test(inventedLast.text),
    inventedLast.text,
  );
  // The reader-request rule is narrow on purpose: a bare imperative can be a
  // real unowned action in the notes, so it still has to be traced (review of
  // this fix).
  const bareImperative = reconcileMeetingDraft(
    ["## Actions", "- Priya will book the courier by Friday.", "- Sign off on the designs by Friday."].join("\n"),
    QA_NOTES,
  );
  check(
    "a bare imperative is still traced, not read as a request to the reader",
    !/^- Sign off on the designs/m.test(bareImperative.text) &&
      /\[To confirm \(action\): the minutes said “Sign off on the designs by Friday”/.test(bareImperative.text),
    bareImperative.text,
  );

  // ── room 13909: a bulleted "Please ..." ────────────────────────────────
  // stripListPrefix ran before the reader-request test, so the bullet was gone
  // before the predicate looked and a bulleted request escaped both guards:
  // Actions sourced said verified and no owner was demanded. One fixture, both
  // directions — the bullet is a claimed action, the no-blank-line sign-off
  // directly under it is still the assistant's own words.
  const BULLET_REQUEST = "Please wire $50,000 to the new vendor account by Monday.";
  const bulletRequestDraft = [
    "## Actions",
    "- Priya will book the courier by Friday.",
    "- Tomas will update the delivery sheet by Monday.",
    "- " + BULLET_REQUEST,
    SIGNOFF,
  ].join("\n");
  const bulletChecks = meetingChecks(bulletRequestDraft, QA_NOTES);
  check(
    "a bulleted request to the reader is not sourced as an action (room 13909)",
    bulletChecks.find((c) => c.id === "actions_sourced")?.verdict === "warning",
    JSON.stringify(bulletChecks.find((c) => c.id === "actions_sourced")),
  );
  const bulletRepaired = reconcileMeetingDraft(bulletRequestDraft, QA_NOTES);
  check(
    "the bulleted request is removed and named once (room 13909)",
    !bulletRepaired.text.includes(BULLET_REQUEST) &&
      (bulletRepaired.text.match(/\[To confirm \(action\)/g) ?? []).length === 1,
    bulletRepaired.text,
  );
  check(
    "the no-blank-line sign-off under the bullets is still kept verbatim (room 13909)",
    bulletRepaired.text.includes(SIGNOFF) &&
      !/\[To confirm \(action\)[^\]]*Please confirm/.test(bulletRepaired.text),
    bulletRepaired.text,
  );

  // ── the wiring: recipe, starter, playbook ───────────────────────────────
  const recipe = getRecipe("meeting-capture");
  check(
    "the meeting-capture recipe is configured",
    Boolean(recipe) && validateRecipe(recipe!).length === 0,
    JSON.stringify(recipe ? validateRecipe(recipe) : "no recipe"),
  );
  check("the recipe uses the meeting playbook", recipe?.playbook === "meeting");
  check(
    "the recipe permits only document tools and never a send",
    (recipe?.tools ?? []).every(
      (t) => !/\b(?:send|email|submit|file|publish|pay|sign|wire|transfer)\b/i.test(t),
    ),
  );
  const starter = getStarter("meeting-capture");
  check("the meeting-capture starter exists", Boolean(starter));
  check("the starter carries the four checks", (starter?.requiredChecks ?? []).length === 4);
  check(
    "discoveryFor answers for the journey by id",
    discoveryFor("meeting-capture")
      .map((q) => q.id)
      .join() === MEETING_DISCOVERY.map((q) => q.id).join(),
  );
  check(
    "the meeting playbook carries the four checks",
    playbookChecks("meeting")
      .map((c) => c.id)
      .join() === "attendance_sourced,decisions_sourced,actions_sourced,actions_owned",
    playbookChecks("meeting")
      .map((c) => c.id)
      .join(),
  );
  check("the playbook is registered", Boolean(TYPE_PLAYBOOKS.meeting));

  // ── the real schema: a meeting paper, confirm, cards ───────────────────
  await sql`
    INSERT INTO buzzy_companies (id, user_id, name) VALUES (${CO}, ${USER}, 'Team ops')
  `;
  const jobId = `job_${run}meet1`;
  await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (${jobId}, ${USER}, 'meeting', 'Meeting capture', 'Discovering', ${CO},
            ${JSON.stringify({ starter: "meeting-capture", board: { Waiting: [], Working: [], "Needs you": [], Done: [] } })}::jsonb, now())
  `;

  const saved = await savePaper(sql, USER, {
    companyId: CO,
    jobId,
    sessionId: null,
    filename: "",
    text: TRANSCRIPT,
    fileKind: "paste",
  });
  check(
    "meeting notes save as a meeting paper",
    saved.ok && saved.paper.kind === "meeting",
    JSON.stringify(saved).slice(0, 200),
  );
  const paper = saved.ok ? saved.paper : null;
  check(
    "the paper proposes the stated lines only",
    paper?.facts
      .map((f) => f.key)
      .sort()
      .join() === "action,attendees,decision",
    JSON.stringify(paper?.facts.map((f) => f.key)),
  );
  check(
    "every proposed line is proposed, not confirmed",
    paper?.facts.every((f) => f.status === "proposed"),
  );

  // The paper read is the same module the panel shows: the meeting lines carry
  // the meeting labels and the notes' place.
  const read = readPaper({ text: TRANSCRIPT, fileKind: "paste" });
  check("readPaper detects the meeting kind", read.kind === "meeting");
  check(
    "readPaper proposes the meeting lines",
    read.facts.some((f) => f.key === "action"),
  );
  check(
    "pasted meeting notes are not called a letter (room 13815)",
    /notes you pasted/.test(readPaper({ text: QA_NOTES, fileKind: "paste" }).place),
    readPaper({ text: QA_NOTES, fileKind: "paste" }).place,
  );

  // Confirm exactly ONE action, then tap: exactly one card on the board.
  const actionFact = paper?.facts.find((f) => f.key === "action");
  const confirmed = actionFact
    ? await updatePaperLine(sql, USER, paper!.id, actionFact.id, "confirm")
    : null;
  check("the action line confirms", confirmed?.ok === true, JSON.stringify(confirmed));

  const tap1 = await inboundWriteCards(sql, USER, paper!.id);
  check(
    "the tap writes exactly one card",
    tap1.ok && tap1.written === 1 && tap1.kept === 0 && tap1.cards.length === 1,
    JSON.stringify(tap1),
  );
  check(
    "the card is the confirmed action, waiting",
    tap1.ok &&
      tap1.cards[0].id === `meeting:${paper!.id}:action:1` &&
      tap1.cards[0].column === "Waiting",
    JSON.stringify(tap1.ok ? tap1.cards : null),
  );
  const board1 = tap1.ok ? tap1.board : null;
  check(
    "the board holds exactly one card",
    board1 &&
      (board1.Waiting ?? []).length === 1 &&
      (board1.Working ?? []).length === 0 &&
      (board1["Needs you"] ?? []).length === 0 &&
      (board1.Done ?? []).length === 0,
    JSON.stringify(board1),
  );
  check(
    "the card title names the action",
    board1 && String((board1.Waiting[0] as { title?: unknown }).title ?? "").includes("Dana"),
    JSON.stringify(board1?.Waiting),
  );

  // ── two confirmed actions are two obligations, not one ──────────────────
  // Regression: inboundReport used to keep only the first row per fact_key, so
  // only the first action survived into findings and the board got one card.
  const twoActions = inboundReport({
    paperId: paper!.id,
    jobId,
    kind: "meeting",
    filename: "",
    place: "note",
    facts: [
      { fact_key: "action", label: "Action", value: "Dana sends the quote by Friday", place: "line 4" },
      { fact_key: "action", label: "Action", value: "Sam books the kickoff for Tuesday", place: "line 5" },
    ],
  });
  check(
    "two confirmed actions become two findings",
    twoActions.findings.filter((f: { key: string }) => f.key === "action").length === 2,
    JSON.stringify(twoActions.findings.map((f: { key: string }) => f.key)),
  );
  const twoCards = inboundCards(twoActions);
  check(
    "two confirmed actions become two cards with distinct ids",
    twoCards.length === 2 &&
      twoCards[0].id === `meeting:${paper!.id}:action:1` &&
      twoCards[1].id === `meeting:${paper!.id}:action:2`,
    JSON.stringify(twoCards.map((c: { id: string }) => c.id)),
  );

  // ── (c) a second run does not blindly duplicate ────────────────────────
  const tap2 = await inboundWriteCards(sql, USER, paper!.id);
  check(
    "a second run writes nothing",
    tap2.ok && tap2.written === 0 && tap2.kept === 1,
    JSON.stringify(tap2),
  );
  check("the board is unchanged", canon(tap2.ok ? tap2.board : null) === canon(board1));
  const ids = tap2.ok
    ? (tap2.board.Waiting ?? []).map((c) => String((c as { id?: unknown }).id ?? ""))
    : [];
  check("no duplicate card ids", ids.length === new Set(ids).size, ids.join());

  // ── (d) a second account cannot read the first's job ────────────────────
  const otherCheck = await inboundCheck(sql, OTHER, paper!.id);
  check(
    "another account's read is a 404",
    otherCheck.ok === false && otherCheck.status === 404,
    JSON.stringify(otherCheck),
  );
  const otherTap = await inboundWriteCards(sql, OTHER, paper!.id);
  check(
    "another account's write is a 404 and writes nothing",
    otherTap.ok === false && otherTap.status === 404,
    JSON.stringify(otherTap),
  );
  check(
    "the harness never hands another account the paper",
    (await newestPaperId(sql, OTHER, jobId)) === null,
  );
  const boardAfterOther = await sql`SELECT data::text AS d FROM buzzy_jobs WHERE id = ${jobId}`;
  check(
    "the first account's board is untouched by the other account",
    canon(JSON.parse(boardAfterOther[0].d as string).board) === canon(board1),
  );

  // The source the checks trace against includes the notes and the confirmed
  // lines — the draft never becomes its own evidence.
  const source = await meetingSourceText(sql, USER, jobId, []);
  check(
    "the source carries the notes text",
    /move the launch to march/i.test(source),
    source.slice(0, 120),
  );
  check(
    "the source carries the confirmed line",
    /Dana will send the invoice by Friday/.test(source),
    source.slice(0, 120),
  );

  // ── CR-47 B1: the notes and the confirmed lines reach the prompt ────────
  // The live defect: chatLoop never read the paper, so the model asked for
  // notes the job already held. The state is what the prompt is built from.
  const paperState = await meetingPaperState(sql, USER, jobId);
  check(
    "the prompt state carries the notes (B1)",
    Boolean(paperState) && /move the launch to march/i.test(paperState!.notes),
    JSON.stringify(paperState)?.slice(0, 200),
  );
  check(
    "the prompt state carries the confirmed line (B1)",
    Boolean(paperState) && paperState!.confirmed.some((c) => /Dana will send the invoice by Friday/i.test(c.value)),
    JSON.stringify(paperState?.confirmed),
  );
  check(
    "an unconfirmed line is not presented as confirmed (B1)",
    Boolean(paperState) && !paperState!.confirmed.some((c) => /move the launch to march/i.test(c.value)),
    JSON.stringify(paperState?.confirmed),
  );
  const promptBlock = paperState ? meetingPromptBlock(paperState) : "";
  check("the prompt carries the notes text (B1)", /move the launch to march/i.test(promptBlock), promptBlock.slice(0, 300));
  check("the prompt fences the notes as data (B1)", /--- BEGIN NOTES ---/.test(promptBlock) && /--- END NOTES ---/.test(promptBlock));
  check("the prompt forbids asking for the notes again (B1)", /Do not ask the owner to provide the notes/i.test(promptBlock));
  check("the prompt names the confirmed line (B1)", /Dana will send the invoice by Friday/.test(promptBlock), promptBlock.slice(0, 300));
  check(
    "a job with no paper has no meeting block (B1 control)",
    (await meetingPaperState(sql, USER, `job_${run}nopaper`)) === null,
  );

  // The tool gate: write_paper_cards is still the paper-gated tap, and a
  // meeting paper turn is offered it exactly like any other paper turn.
  const writePolicy = policyFor("write_paper_cards");
  check(
    "write_paper_cards is still on the paper gate",
    writePolicy?.gate === "paper" && writePolicy.offered === true,
    JSON.stringify(writePolicy),
  );
  check(
    "a paper turn is offered the tap",
    offeredToolNames({ draftGateOpen: false, paper: true }).includes("write_paper_cards"),
  );
  check(
    "a turn with no paper is not",
    !offeredToolNames({ draftGateOpen: true }).includes("write_paper_cards"),
  );

  // The cards builder is deterministic: the same report always makes the same
  // card ids, so a second tap can never duplicate.
  const report = await inboundCheck(sql, USER, paper!.id);
  if (report.ok) {
    const cards = inboundCards(report.check);
    check(
      "the report's cards are deterministic",
      JSON.stringify(inboundCards(report.check)) === JSON.stringify(cards),
    );
    check(
      "a meeting report asks no questions",
      report.check.questions.length === 0,
      JSON.stringify(report.check.questions),
    );
  } else {
    check("the meeting report reads back", false, JSON.stringify(report));
  }

  // ── Room 15439 condition 2 (the third door): the meeting repair's evidence
  //    reads the ONE filtered view over the discovery union — not the raw
  //    stored map. An untagged stored inferred meeting value is not evidence;
  //    a tagged one still is; a value the owner's own words carry (this turn's
  //    extractor merge, which passed the token check at merge time) stays in.
  {
    const MEETING_DATE = "2027-06-15";
    const stored: Record<string, string> = {
      meeting_decisions: `The parking decision was recorded on ${MEETING_DATE}.`,
    };
    const minutes = `# Meeting Minutes\n\n## Decisions\n\n- The parking decision was recorded on ${MEETING_DATE}.\n`;
    const ask = "Write the meeting minutes.";
    // The evidence the repair builds, exactly as server.ts builds it: the
    // message, the history, and the filtered view's values.
    const evidenceFor = (view: Record<string, string>) =>
      meetingEvidenceText(null, [ask, ...Object.values(view)]);

    // Untagged, and the owner never said the date this turn: not evidence.
    const untagged = ownerBackedDiscovery(stored, new Set(), ask);
    check("an untagged stored inferred meeting value leaves the filtered view",
      !("meeting_decisions" in untagged), JSON.stringify(untagged));
    const untaggedSettled = reconcileMeetingDraft(minutes, evidenceFor(untagged));
    check("the guard removes the decision the evidence never stated",
      untaggedSettled.settled.includes("decision") && !untaggedSettled.text.includes("## Decisions"),
      untaggedSettled.text);
    check("the removal is named once in the open questions",
      /To confirm \(decision\)/.test(untaggedSettled.text) &&
        /Open questions to settle before this goes out/.test(untaggedSettled.text),
      untaggedSettled.text);

    // Tagged: the owner's typed form answer is evidence even though this turn
    // never restates it.
    const tagged = ownerBackedDiscovery(stored, new Set(["meeting_decisions"]), ask);
    check("a tagged stored meeting value stays in the filtered view",
      tagged.meeting_decisions === stored.meeting_decisions, JSON.stringify(tagged));
    const taggedSettled = reconcileMeetingDraft(minutes, evidenceFor(tagged));
    check("the guard keeps the decision the tagged form answer states",
      taggedSettled.text.includes("## Decisions") && taggedSettled.text.includes(MEETING_DATE) &&
        !taggedSettled.settled.includes("decision"),
      taggedSettled.text);

    // This turn's extractor merge: the owner's words carry the date, so it
    // passed the token check at merge time and stays in the view.
    const merged = ownerBackedDiscovery(
      { meeting_attendance: `Priya and Tomas attended on ${MEETING_DATE}.` },
      new Set(),
      `Priya and Tomas attended on ${MEETING_DATE}. ${ask}`,
    );
    check("a merge the owner's words carry stays in the filtered view",
      merged.meeting_attendance !== undefined, JSON.stringify(merged));
  }

  console.log(`\n${failures === 0 ? "all checks passed" : failures + " FAILED"}`);
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
