/**
 * The Inbox lane's subtitle says what the lane actually holds.
 *
 * Ready is a triage flag, not a lifecycle stage, so `app-shell.tsx` renders
 * `ready` cards inside the Inbox lane (KANBAN-A1). The lane's static hint —
 * "Untriaged missions" — then contradicted the Ready chip on those same cards.
 * A brand-new account saw exactly that on their first board: the three welcome
 * missions are created in `ready` on purpose (`welcomeBoard.server.ts`), so a
 * person who connects an agent on their first visit has something claimable.
 * The board therefore opened with a lane labelled "untriaged" holding three
 * already-triaged, claimable cards.
 *
 *   - the static hint stands when no card in the lane is ready;
 *   - a lane of nothing but ready cards states how many there are;
 *   - a mixed lane states both parts, and singulars read as singulars;
 *   - every other column's hint is untouched;
 *   - the real welcome seed produces the corrected hint.
 *
 *   npx tsx scripts/test-lane-hint.ts
 */
import { laneHint } from "../src/lib/board-lane";
import { WELCOME_MISSIONS } from "../src/lib/welcomeBoard.server";
import { COLUMNS, type Mission, type MissionColumn } from "../src/lib/types";

let pass = 0;
let fail = 0;
const ok = (name: string, fn: () => void) => {
  try { fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
};
const eq = (a: unknown, b: unknown, msg = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
  }
};

let seq = 0;
const card = (column: MissionColumn): Mission => ({
  id: `msn_test_${++seq}`,
  projectId: "board_welcome_test",
  title: `t${seq}`,
  objective: "",
  context: "",
  constraints: "",
  acceptance: "",
  column,
  priority: "p1",
  tags: [],
  assigneeId: null,
  claimedBy: null,
  claimedAt: null,
  lastHeartbeat: null,
  progressNote: "",
  artifacts: [],
  createdAt: 0,
  updatedAt: 0,
});

const staticHint = (id: MissionColumn) => COLUMNS.find((c) => c.id === id)!.hint;

ok("an empty Inbox keeps the static hint", () => {
  eq(laneHint("inbox", []), staticHint("inbox"));
});

ok("an Inbox of only untriaged cards keeps the static hint", () => {
  eq(laneHint("inbox", [card("inbox"), card("inbox"), card("inbox")]), staticHint("inbox"));
});

ok("an Inbox of only ready cards never calls them untriaged", () => {
  const hint = laneHint("inbox", [card("ready"), card("ready"), card("ready")]);
  eq(hint, "3 ready to claim");
});

ok("one ready card reads as a singular", () => {
  eq(laneHint("inbox", [card("ready")]), "1 ready to claim");
  eq(laneHint("inbox", [card("ready"), card("inbox")]), "1 ready to claim · 1 untriaged");
});

ok("a mixed lane states both parts", () => {
  eq(
    laneHint("inbox", [card("ready"), card("inbox"), card("inbox")]),
    "1 ready to claim · 2 untriaged",
  );
});

ok("cards in other columns do not colour the Inbox hint", () => {
  // A running/review card is not in the Inbox lane; if a caller passes the whole
  // board the hint must still only count what the lane holds.
  eq(laneHint("inbox", [card("ready"), card("running"), card("review")]), "1 ready to claim");
});

ok("every other column's hint is unchanged", () => {
  for (const c of COLUMNS) {
    if (c.id === "inbox") continue;
    eq(laneHint(c.id, [card("ready"), card("inbox")]), c.hint, `${c.id}:`);
  }
});

ok("the real welcome seed produces a truthful first-board hint", () => {
  // The seed writes column "ready" for every WELCOME_MISSIONS entry.
  const seeded = WELCOME_MISSIONS.map(() => card("ready"));
  eq(laneHint("inbox", seeded), `${WELCOME_MISSIONS.length} ready to claim`);
});

ok("the welcome hint is not the untriaged claim", () => {
  const seeded = WELCOME_MISSIONS.map(() => card("ready"));
  if (laneHint("inbox", seeded) === staticHint("inbox")) {
    throw new Error("the first board still says untriaged");
  }
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
