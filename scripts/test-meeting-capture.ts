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
} from "@/lib/buzzy/inboundCheck";
import {
  MEETING_KEYS,
  MEETING_DISCOVERY,
  isMeetingNotes,
  readMeeting,
  meetingChecks,
  hasMeetingWarning,
  reconcileMeetingDraft,
  meetingSourceText,
} from "@/lib/buzzy/meetingCapture";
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
    "the owner marker is named in the open-questions list",
    /\[To confirm \(owner\)/.test(repairedOwnerless.text),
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

  console.log(`\n${failures === 0 ? "all checks passed" : failures + " FAILED"}`);
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
