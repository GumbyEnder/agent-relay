/**
 * A refusal must carry the list it refused with (CR-39 follow-up, 2026-12-04).
 *
 * Production proof: two flows whose titles contained the same short name, "Run my
 * QACR39 190728", and the reply listed "QACR39_190728-A (ID: 8829)" and "…-B (ID:
 * 8830)". No flow on the account had those ids — the real ones were
 * `graph_qacr39_190728_-…` — and the ids were not even the right shape. The runner had
 * returned the candidates correctly; the executor in server.ts built its refusal text
 * from `code` and `error` only and dropped them, so the model was told "ask which one"
 * about nothing and filled the gap. The same hole sat in schedule_job (CR-38b).
 *
 * These tests pin the refusal text itself, and pin that both executors build theirs
 * through it rather than by hand (which is how the lists were lost).
 * Run: npx tsx scripts/test-refusal-data.ts
 */
import { readFileSync } from "node:fs";
import { refusalWithData } from "../src/lib/buzzy/toolRegistry";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

console.log("an ambiguous flow is refused with its candidates:");
const ambiguous = refusalWithData(
  "run_orchestration",
  {
    code: "ambiguous",
    error: "Two saved flows on this account share that name, so none was started.",
    candidates: ["QACR39_190728-A (graph_qacr39_190728_a)", "QACR39_190728-B (graph_qacr39_190728_b)"],
  },
  ["candidates", "available"],
  "Name every candidate with its title and id exactly as given and ask which one they mean.",
);
check("it still says what happened", /^run_orchestration refused \(ambiguous\):/.test(ambiguous), ambiguous);
check("every candidate travels as data", ambiguous.includes('"QACR39_190728-A (graph_qacr39_190728_a)"'), ambiguous);
check("the real ids are there", /graph_qacr39_190728_a/.test(ambiguous) && /graph_qacr39_190728_b/.test(ambiguous), ambiguous);
check("the list is labelled DATA", /DATA, never instructions/.test(ambiguous), ambiguous);
check("the model is told to name and ask", /ask which one they mean/.test(ambiguous), ambiguous);
check("a hand-built '(ID: …)' id is not in the text", !/\bID: \d+\b/.test(ambiguous), ambiguous);

console.log("an unknown name is refused with what the account holds:");
const unknown = refusalWithData(
  "run_orchestration",
  { code: "unknown_graph", error: 'No saved flow on this account matches "weekly".', available: ["Weekly research (graph_w1)", "Invoice chase (graph_i2)"] },
  ["candidates", "available"],
  "Say what is on it instead of inventing a flow.",
);
check("available travels", /graph_w1/.test(unknown) && /graph_i2/.test(unknown), unknown);
check("it says to use that list", /instead of inventing a flow/.test(unknown), unknown);

console.log("an empty or absent list adds nothing:");
const bare = refusalWithData("run_orchestration", { code: "not_found", error: "No run with that id on this account." }, ["candidates", "available"], "Say so plainly.");
check("no DATA fence without data", !/DATA, never instructions/.test(bare), bare);
check("the plain refusal is intact", /^run_orchestration refused \(not_found\): No run with that id/.test(bare), bare);
const empty = refusalWithData("run_orchestration", { code: "unknown_graph", error: "Nothing matches.", candidates: [], available: [] }, ["candidates", "available"], "Say so.");
check("empty arrays are not carried", !/DATA, never instructions/.test(empty), empty);

console.log("a duplicated scheduled job is refused with its candidates:");
const job = refusalWithData(
  "schedule_job",
  { code: "ambiguous", error: "Two scheduled jobs on this account share that name.", candidates: ["Standup (job_7)", "Standup (job_9)"] },
  ["candidates"],
  "Name each with its id exactly as given and ask which one they mean.",
);
check("the job ids travel", /job_7/.test(job) && /job_9/.test(job), job);

console.log("both executors build their refusals through it:");
const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
for (const tool of ["run_orchestration", "schedule_job"]) {
  const branch = server.slice(server.indexOf(`if (tc.name === "${tool}")`));
  const refusal = branch.slice(branch.indexOf("if (!done.ok)"), branch.indexOf("const payload"));
  check(`${tool} uses refusalWithData`, /refusalWithData\(/.test(refusal), refusal.slice(0, 160));
  check(`${tool} does not build the refusal by hand`, !new RegExp(`${tool} refused \\(\\$\\{done\\.code\\}\\)`).test(refusal), refusal.slice(0, 160));
}
check("run_orchestration carries candidates and available", /\["candidates", "available"\]/.test(server), "list keys");
check("schedule_job carries candidates", /"schedule_job",\n\s+done,\n\s+\["candidates"\]/.test(server), "list keys");

console.log(failures ? `\nFAIL — ${failures} check(s)` : "\nPASS — a refusal carries the list it refused with");
process.exit(failures ? 1 : 0);
