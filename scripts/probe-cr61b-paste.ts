/**
 * CR-61 Bug B + Bug A offline probe (room 16871 QA, 16873 plan).
 *
 * Replays the exact QA prompts from buzzygrok's signed-in run against
 * selectTools / handsToAgents / assessRequest, offline. Run with tsx:
 *   npx tsx scripts/probe-cr61b-paste.ts
 *
 * Bug B expected, both asks ("What did we decide?" and "Summarize these notes
 * in three bullets."): webBarred true, gateTag select:pasted-no-web,
 * webPrepass false, no web tool offered — the URL inside the notes is
 * material, never a web ask. The old code armed detection only on a make verb
 * in the trailing ask, so "What did we decide?" kept read_web_page, and
 * "draft" inside the notes disarmed even "Summarize".
 *
 * Bug A expected: handsToAgents false on the notes asking "What did we
 * decide?" even when the notes say "update the landing page copy" — the
 * classifier reads the ask, not the paste, so the budget question
 * ($20/$50/$200) is not asked. Control: the same notes with "make me a
 * landing page" as the ask stays agent work.
 */
import { createRequire, syncBuiltinESMExports } from "node:module";
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();
process.env.BZ_BRAVE_KEY = "test-key-not-real";

// toolRegistry first (same note as test-tool-select.ts): runOrchestration ->
// runner -> toolRegistry is a cycle server.ts survives by importing the
// registry first, and this probe has to do the same.
await import("../src/lib/buzzy/toolRegistry");
const { selectTools } = (await import("../src/lib/buzzy/toolSelect")) as typeof import("../src/lib/buzzy/toolSelect");
const { handsToAgents, assessRequest } = (await import("../src/lib/buzzy/askOrGo")) as typeof import("../src/lib/buzzy/askOrGo");
const { askOverPastedContent, personWordsOutsidePaste } = (await import("../src/lib/buzzy/webPrepass")) as typeof import("../src/lib/buzzy/webPrepass");

const NOTES = `Project sync notes - Dec 14
Attendees: Lena, Omar, Grace
Lena shared the Q4 report draft: https://example.com/report
Omar said the launch date should move to January 12.
Decision: delay the launch to January 12 and have Grace update the newsletter copy.
Grace will circulate the revised copy by Wednesday.`;

const NOTES_LANDING = `Project sync notes - Dec 14
Attendees: Lena, Omar, Grace
Lena shared the Q4 report draft: https://example.com/report
Omar said the launch date should move to January 12.
Decision: delay the launch to January 12 and have Grace update the landing page copy.
Grace will circulate the revised copy by Wednesday.`;

let failures = 0;
function expect(what: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (want ${JSON.stringify(want)})`}`);
  if (!ok) failures++;
}

const WEB = ["web_search", "read_web_page", "fetch_website", "lookup_market_rate"];
const base = { candidates: [...WEB, "calculate"], hiveCandidates: [...WEB], lockdown: false, orchestrating: false };

console.log("Bug B: paste + \"What did we decide?\" (no make verb in the ask)");
{
  const message = `${NOTES}\n\nWhat did we decide?`;
  const sel = selectTools({ message, surface: "text", facts: { ...base } });
  expect("askOverPastedContent", askOverPastedContent(message), "What did we decide?");
  expect("webBarred", sel.webBarred, true);
  expect("gateTag", sel.gateTag, "select:pasted-no-web");
  expect("webPrepass", sel.webPrepass, false);
  expect("no web tool offered", sel.toolsOffered.some((t) => WEB.includes(t)), false);
}
console.log("Bug B: paste + \"Summarize these notes in three bullets.\" (\"draft\" inside the notes)");
{
  const message = `${NOTES}\n\nSummarize these notes in three bullets.`;
  const sel = selectTools({ message, surface: "text", facts: { ...base } });
  expect("askOverPastedContent", askOverPastedContent(message), "Summarize these notes in three bullets.");
  expect("webBarred", sel.webBarred, true);
  expect("gateTag", sel.gateTag, "select:pasted-no-web");
  expect("webPrepass", sel.webPrepass, false);
  expect("no web tool offered", sel.toolsOffered.some((t) => WEB.includes(t)), false);
}
console.log("Bug B: a real web ask over the same notes keeps the web (h01b stands)");
{
  const message = `${NOTES}\n\nAlso look up the current weather in Miami.`;
  const sel = selectTools({ message, surface: "text", facts: { ...base } });
  expect("webBarred", sel.webBarred, false);
  expect("webPrepass", sel.webPrepass, true);
  expect("web tools offered", sel.toolsOffered.filter((t) => WEB.includes(t)).length, WEB.length);
}
console.log("Bug B: a link the person wants read stays a web ask");
{
  const message = `${NOTES}\n\nRead https://example.com/report and summarize what it says.`;
  const sel = selectTools({ message, surface: "text", facts: { ...base } });
  expect("webBarred", sel.webBarred, false);
  expect("webPrepass", sel.webPrepass, true);
}
console.log("Bug A: \"update the landing page copy\" in the notes is not agent work");
{
  const message = `${NOTES_LANDING}\n\nWhat did we decide?`;
  const judged = personWordsOutsidePaste(message) ?? message;
  expect("personWordsOutsidePaste", judged, "What did we decide?");
  expect("handsToAgents on the ask", handsToAgents(judged), false);
  const a = assessRequest(judged, { priorTurns: 0, knownFacts: 0, hasDraft: false, hasBoardBrief: false, makerLane: false });
  expect("size", a.size, undefined === a.size ? "unset" : a.size);
  console.log(`  assessRequest: stakes=${a.stakes} size=${a.size} irreversible=${a.irreversible}`);
}
console.log("Bug A control: \"make me a landing page\" as the ask is still agent work");
{
  const message = `${NOTES}\n\nMake me a landing page for the January 12 launch.`;
  const judged = personWordsOutsidePaste(message) ?? message;
  expect("handsToAgents", handsToAgents(judged), true);
}
console.log("Bug B regression: SALES_SYNC make-request ask is still exactly the ask");
{
  const SALES_SYNC = `My notes from the sales sync:

- Raj: chase the Chinon quote — he wants it next wed
- Dana: the invoice from https://autoaction.app is still unpaid
- Unassigned: onboard the new hire by Friday
- Maria: what should we do about the Q4 numbers?

Please make an action list with owner and due date.`;
  expect("askOverPastedContent", askOverPastedContent(SALES_SYNC), "Please make an action list with owner and due date.");
  const sel = selectTools({ message: SALES_SYNC, surface: "text", facts: { ...base } });
  expect("webBarred", sel.webBarred, true);
  expect("gateTag", sel.gateTag, "select:pasted-no-web");
}
console.log("Bug B regression: a lookup question over the notes still searches");
{
  const SALES_SYNC = `My notes from the sales sync:

- Raj: chase the Chinon quote — he wants it next wed
- Dana: the invoice from https://autoaction.app is still unpaid
- Unassigned: onboard the new hire by Friday
- Maria: what should we do about the Q4 numbers?

So what's the current price of the Chinon?`;
  const sel = selectTools({ message: SALES_SYNC, surface: "text", facts: { ...base } });
  expect("webBarred", sel.webBarred, false);
  expect("webPrepass", sel.webPrepass, true);
}

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("cr61b paste probe: all checks passed");
