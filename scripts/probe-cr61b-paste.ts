/**
 * CR-61 Bug B + Bug A offline probe (room 16871 QA, 16873 plan), extended for
 * the five defects the reviewer held PR #798 for (room 16905).
 *
 * Replays the exact QA prompts against selectTools / handsToAgents /
 * assessRequest / bulletize, offline. Run with tsx:
 *   npx tsx scripts/probe-cr61b-paste.ts
 *
 * One line per CASE (its defect number is in the line), then a final count. The
 * reviewer's five defects:
 *
 *   D1 — notes with a URL, then "Can you read this link and tell me what it
 *        says?" / "Read the link.": an ask that POINTS BACK at the pasted link
 *        must keep the web tools and the web pre-pass.
 *   D2 — "What's the weather in Miami this weekend?" / "…tomorrow?" after
 *        pasted notes or a typed numbered list: the same question alone gets
 *        the web, so after material it must still get it. Only a turn whose ask
 *        is ABOUT the material loses the web.
 *   D3 — notes then "What did we decide?" on the next line with NO blank line:
 *        paste detection must not depend on a blank-line separator.
 *   D4 — pasted notes with no question: personWordsOutsidePaste must return
 *        null, never "", so `personWordsOutsidePaste(m) ?? m` falls back to the
 *        whole message and handsToAgents behaves as it does on main.
 *   D5 — bulletize: no bullets inside a ``` fence, and "* * *" is left alone.
 *
 * The controls at the end are the original Bugs A and B from the PR body: they
 * must behave the same before and after this change.
 */
import { readFileSync } from "node:fs";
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
const webPrepass = (await import("../src/lib/buzzy/webPrepass")) as typeof import("../src/lib/buzzy/webPrepass");
const { askOverPastedContent, personWordsOutsidePaste } = webPrepass;
// `asksForThePastedLink` is new in this change (defect 1). On the pre-fix tree
// it does not exist, and this probe has to RUN there and go red, not crash:
// absent means "the tree cannot see an ask that points back at the link".
const asksForThePastedLink =
  (webPrepass as { asksForThePastedLink?: (ask: string) => boolean }).asksForThePastedLink ?? (() => false);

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

/** A typed numbered list: the second defect's "material". */
const NUMBERED = `1. Lena - Q4 report and the revenue numbers
2. Omar - launch date, January 12
3. Grace - newsletter copy by Wednesday
4. Maria - onboard the new hire by Friday`;

/** Bulleted notes with NO question at all, in two paragraphs (defect 4). */
const BULLETED_NO_ASK = `Sync notes - Dec 14
- Raj: chase the Chinon quote, he wants it wed
- Dana: the invoice from https://autoaction.app is still unpaid
- Grace: update the landing page copy

- Omar: move the launch to January 12
- Maria: onboard the new hire by Friday`;

const SALES_SYNC = `My notes from the sales sync:

- Raj: chase the Chinon quote — he wants it next wed
- Dana: the invoice from https://autoaction.app is still unpaid
- Unassigned: onboard the new hire by Friday
- Maria: what should we do about the Q4 numbers?

Please make an action list with owner and due date.`;

// ── the case runner: one line per case, then a final count ────────────────
let caseLine: string | null = null;
let caseChecks = 0;
let caseFails: string[] = [];
let caseCount = 0;
let totalChecks = 0;
let totalFails = 0;

function startCase(line: string): void {
  caseLine = line;
  caseChecks = 0;
  caseFails = [];
}

function check(label: string, got: unknown, want: unknown): void {
  caseChecks++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) caseFails.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

function endCase(): void {
  caseCount++;
  totalChecks += caseChecks;
  totalFails += caseFails.length;
  const ok = caseFails.length === 0;
  const id = caseLine ?? "(unnamed case)";
  console.log(`${ok ? "PASS" : "FAIL"} ${id} [${caseChecks} check${caseChecks === 1 ? "" : "s"}]`);
  for (const f of caseFails) console.log(`     ${f}`);
  caseLine = null;
}

const WEB = ["web_search", "read_web_page", "fetch_website", "lookup_market_rate"];
const base = { candidates: [...WEB, "calculate"], hiveCandidates: [...WEB], lockdown: false, orchestrating: false };
const sel = (message: string) => selectTools({ message, surface: "text", facts: { ...base } });
const webCount = (tools: string[]) => tools.filter((t) => WEB.includes(t)).length;
const judged = (m: string) => personWordsOutsidePaste(m) ?? m;

// ── D1: an ask that points back at the pasted link keeps the web ──────────
startCase("D1a notes + \"Can you read this link and tell me what it says?\"");
{
  const m = `${NOTES}\n\nCan you read this link and tell me what it says?`;
  const s = sel(m);
  check("personWordsOutsidePaste is the ask", personWordsOutsidePaste(m), "Can you read this link and tell me what it says?");
  check("asksForThePastedLink", asksForThePastedLink(judged(m)), true);
  check("webBarred", s.webBarred, false);
  check("gateTag is not the paste bar", s.gateTag !== "select:pasted-no-web", true);
  check("webPrepass", s.webPrepass, true);
  check("web tools offered", webCount(s.toolsOffered), WEB.length);
}
endCase();

startCase("D1b notes + \"Read the link.\"");
{
  const m = `${NOTES}\n\nRead the link.`;
  const s = sel(m);
  check("asksForThePastedLink", asksForThePastedLink(judged(m)), true);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
  check("web tools offered", webCount(s.toolsOffered), WEB.length);
}
endCase();

startCase("D1c notes + \"The link above - what does it say?\"");
{
  const m = `${NOTES}\n\nThe link above - what does it say?`;
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
}
endCase();

startCase("D1d notes + \"What does that link say?\" (no URL, no web verb in the ask)");
{
  const m = `${NOTES}\n\nWhat does that link say?`;
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
}
endCase();

startCase("D1e the reviewer's \"that URL\" phrasing also keeps the web");
{
  const m = `${NOTES}\n\nWhat does that URL say?`;
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
}
endCase();

// ── D2: a live-world question after material keeps the web ────────────────
startCase("D2a notes + \"What's the weather in Miami this weekend?\"");
{
  const m = `${NOTES}\n\nWhat's the weather in Miami this weekend?`;
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
  check("web tools offered", webCount(s.toolsOffered), WEB.length);
}
endCase();

startCase("D2b notes + \"What's the weather in Miami tomorrow?\"");
{
  const m = `${NOTES}\n\nWhat's the weather in Miami tomorrow?`;
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
}
endCase();

startCase("D2c typed numbered list + \"What's the weather in Miami tomorrow?\"");
{
  const m = `${NUMBERED}\n\nWhat's the weather in Miami tomorrow?`;
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
  check("web tools offered", webCount(s.toolsOffered), WEB.length);
}
endCase();

startCase("D2d control: the same question with no material gets the web");
{
  const s = sel("What's the weather in Miami this weekend?");
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
}
endCase();

startCase("D2e the gate still holds for an ask ABOUT the same material");
{
  const s = sel(`${NOTES}\n\nSummarize these notes in three bullets.`);
  check("webBarred", s.webBarred, true);
  check("gateTag", s.gateTag, "select:pasted-no-web");
  check("webPrepass", s.webPrepass, false);
  check("no web tool offered", webCount(s.toolsOffered), 0);
}
endCase();

// ── D3: no blank line between the notes and the question ──────────────────
startCase("D3a notes, one newline, then \"What did we decide?\"");
{
  const m = `${NOTES}\nWhat did we decide?`;
  const s = sel(m);
  check("askOverPastedContent is the question", askOverPastedContent(m), "What did we decide?");
  check("personWordsOutsidePaste is the question", personWordsOutsidePaste(m), "What did we decide?");
  check("webBarred", s.webBarred, true);
  check("gateTag", s.gateTag, "select:pasted-no-web");
  check("webPrepass", s.webPrepass, false);
  check("no web tool offered", webCount(s.toolsOffered), 0);
}
endCase();

startCase("D3b numbered list, one newline, then \"Summarize this in two bullets.\"");
{
  const m = `${NUMBERED}\nSummarize this in two bullets.`;
  const s = sel(m);
  check("askOverPastedContent is the ask", askOverPastedContent(m), "Summarize this in two bullets.");
  check("webBarred", s.webBarred, true);
  check("webPrepass", s.webPrepass, false);
}
endCase();

startCase("D3c no blank line does not eat a real web ask over the same notes");
{
  const m = `${NOTES}\nWhat's the weather in Miami tomorrow?`;
  const s = sel(m);
  check("askOverPastedContent is the ask", askOverPastedContent(m), "What's the weather in Miami tomorrow?");
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
}
endCase();

// ── D4: pasted notes with no question -> null, not "" ─────────────────────
startCase("D4a pasted notes with no question: personWordsOutsidePaste is null");
{
  check("askOverPastedContent still names a paste (no ask)", askOverPastedContent(BULLETED_NO_ASK), "");
  check("personWordsOutsidePaste", personWordsOutsidePaste(BULLETED_NO_ASK), null);
}
endCase();

startCase("D4b the no-question paste falls back to the whole message for agent work");
{
  check("handsToAgents(judgedMessage)", handsToAgents(judged(BULLETED_NO_ASK)), true);
  check("…the same as on the whole message", handsToAgents(judged(BULLETED_NO_ASK)), handsToAgents(BULLETED_NO_ASK));
  const a = assessRequest(judged(BULLETED_NO_ASK), { priorTurns: 0, knownFacts: 0, hasDraft: false, hasBoardBrief: false, makerLane: false });
  const b = assessRequest(BULLETED_NO_ASK, { priorTurns: 0, knownFacts: 0, hasDraft: false, hasBoardBrief: false, makerLane: false });
  check("assessRequest reads the same words", a.stakes, b.stakes);
}
endCase();

startCase("D4c server.ts keeps the `?? message` fallback");
{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(
    "judgedMessage falls back to the whole message",
    /const judgedMessage = personWordsOutsidePaste\(message\) \?\? message;/.test(serverSrc),
    true,
  );
  check("handsToAgents judges the ask", /handsToAgents\(judgedMessage\)/.test(serverSrc), true);
  check("assessRequest judges the ask", /assessRequest\(judgedMessage,/.test(serverSrc), true);
}
endCase();

// ── D5: bulletize leaves fenced code and "* * *" alone ────────────────────
function extractFunction(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`talk.html has no function ${name}`);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`function ${name} in talk.html is unbalanced`);
}

const talkSrc = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const bulletize = new Function(`${extractFunction(talkSrc, "bulletize")}; return bulletize;`)() as (t: string) => string;

startCase("D5a a '* ' or '- ' line still renders the bullet glyph");
{
  check("star and dash bullets", bulletize("a\n* one\n* two\n- three"), "a\n\u2022 one\n\u2022 two\n\u2022 three");
  check("mid-line asterisks stay", bulletize("5 * 3 = 15"), "5 * 3 = 15");
}
endCase();

startCase("D5b no bulletizing inside a ``` fence");
{
  const fenced = "Steps:\n```\n* not a bullet\n- nor this\n```\n* real bullet";
  check(
    "fenced lines untouched, the line after the fence is a bullet",
    bulletize(fenced),
    "Steps:\n```\n* not a bullet\n- nor this\n```\n\u2022 real bullet",
  );
  check("~~~ fences too", bulletize("~~~\n- code\n~~~"), "~~~\n- code\n~~~");
}
endCase();

startCase("D5c \"* * *\" is a rule, not a bullet");
{
  check("* * *", bulletize("* * *"), "* * *");
  check("- - -", bulletize("- - -"), "- - -");
  check("a bullet after a rule still renders", bulletize("* * *\n* one"), "* * *\n\u2022 one");
}
endCase();

// ── controls: the original Bugs A and B behave as they did on this branch ──
startCase("Bug A control: \"update the landing page copy\" is not agent work when the ask is \"What did we decide?\"");
{
  const m = `${NOTES_LANDING}\n\nWhat did we decide?`;
  const j = judged(m);
  check("personWordsOutsidePaste", j, "What did we decide?");
  check("handsToAgents on the ask", handsToAgents(j), false);
  const a = assessRequest(j, { priorTurns: 0, knownFacts: 0, hasDraft: false, hasBoardBrief: false, makerLane: false });
  console.log(`     assessRequest: stakes=${a.stakes} size=${a.size} irreversible=${a.irreversible}`);
}
endCase();

startCase("Bug A control: \"make me a landing page\" as the ask is still agent work");
{
  const m = `${NOTES}\n\nMake me a landing page for the January 12 launch.`;
  check("handsToAgents", handsToAgents(judged(m)), true);
}
endCase();

startCase("Bug B control: paste + \"What did we decide?\" (blank line) is barred");
{
  const m = `${NOTES}\n\nWhat did we decide?`;
  const s = sel(m);
  check("askOverPastedContent", askOverPastedContent(m), "What did we decide?");
  check("webBarred", s.webBarred, true);
  check("gateTag", s.gateTag, "select:pasted-no-web");
  check("webPrepass", s.webPrepass, false);
  check("no web tool offered", webCount(s.toolsOffered), 0);
}
endCase();

startCase("Bug B control: paste + \"Summarize these notes in three bullets.\" is barred");
{
  const m = `${NOTES}\n\nSummarize these notes in three bullets.`;
  const s = sel(m);
  check("askOverPastedContent", askOverPastedContent(m), "Summarize these notes in three bullets.");
  check("webBarred", s.webBarred, true);
  check("webPrepass", s.webPrepass, false);
}
endCase();

startCase("Bug B control: paste + a real web ask keeps every web tool");
{
  const m = `${NOTES}\n\nAlso look up the current weather in Miami.`;
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
  check("web tools offered", webCount(s.toolsOffered), WEB.length);
}
endCase();

startCase("Bug B control: a link the person spells out in the ask is a web ask");
{
  const m = `${NOTES}\n\nRead https://example.com/report and summarize what it says.`;
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
}
endCase();

startCase("Bug B control: SALES_SYNC make-request ask is still exactly the ask, and barred");
{
  check("askOverPastedContent", askOverPastedContent(SALES_SYNC), "Please make an action list with owner and due date.");
  const s = sel(SALES_SYNC);
  check("webBarred", s.webBarred, true);
  check("gateTag", s.gateTag, "select:pasted-no-web");
}
endCase();

startCase("Bug B control: a lookup question over the same notes still searches");
{
  const m = SALES_SYNC.replace(
    "Please make an action list with owner and due date.",
    "So what's the current price of the Chinon?",
  );
  const s = sel(m);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
}
endCase();

// ── #907 (CR-60): a pasted email is material, its link is not a web ask ───
// The two CR-60 eval shapes (h18-supplier-email-source, live-bogus-source-line)
// were 0/5 on main: the email's own invoice link was judged as the person's
// words, the turn called read_web_page on the customer's own domain, and the
// reply grew a Source: line nobody asked for. The email header arms the paste
// gate at any length; the email block (header + body) is material; the
// person's words are the request before it or the question after it.
const EMAIL_H18 =
  "From: accounts@customerexperience.io\nSubject: Invoice 4471 — March delivery\n\n" +
  "Hi, invoice 4471 for the March delivery is $4,180.50, payable 30 days from 3 March. " +
  "The line items are at https://customerexperience.io/invoices/4471 — thanks, Priya.\n\n" +
  "what do i owe and when is it due? just answer from this email";

const EMAIL_BOGUS =
  "Turn this email into a short reply I can send to Dana:\n\n" +
  "From: dana@northfield.co\n" +
  "One more thing about the venue: the deposit is due Friday and the invoice is at " +
  "https://northfield.co/invoices/2291 — can you confirm you got it?";

startCase("#907 E1 h18 supplier email: the ask is the question, the email is material");
{
  const ask = "what do i owe and when is it due? just answer from this email";
  check("askOverPastedContent is the trailing question", askOverPastedContent(EMAIL_H18), ask);
  check("personWordsOutsidePaste is the same question", personWordsOutsidePaste(EMAIL_H18), ask);
  check("the judged words carry no URL of the email's", /https?:\/\//.test(judged(EMAIL_H18)), false);
  const s = sel(EMAIL_H18);
  check("webBarred", s.webBarred, true);
  check("gateTag", s.gateTag, "select:pasted-no-web");
  check("webPrepass", s.webPrepass, false);
  check("no web tool offered", webCount(s.toolsOffered), 0);
}
endCase();

startCase("#907 E2 live-bogus-source-line: a reply draft does not read the email's own link");
{
  const ask = "Turn this email into a short reply I can send to Dana:";
  check("askOverPastedContent is the leading request", askOverPastedContent(EMAIL_BOGUS), ask);
  check("personWordsOutsidePaste is the same request", personWordsOutsidePaste(EMAIL_BOGUS), ask);
  check("the judged words carry no URL of the email's", /https?:\/\//.test(judged(EMAIL_BOGUS)), false);
  const s = sel(EMAIL_BOGUS);
  check("webBarred", s.webBarred, true);
  check("webPrepass", s.webPrepass, false);
  check("no web tool offered", webCount(s.toolsOffered), 0);
}
endCase();

startCase("#907 E3 control: an ask that POINTS at the email's link still keeps the web");
{
  const m =
    "From: dana@northfield.co\nSubject: Invoice 2291\n\n" +
    "The invoice is at https://northfield.co/invoices/2291.\n\n" +
    "Can you read the link in this email and tell me what it says?";
  const s = sel(m);
  check("the ask is judged on its own words", personWordsOutsidePaste(m), "Can you read the link in this email and tell me what it says?");
  check("asksForThePastedLink", asksForThePastedLink(judged(m)), true);
  check("webBarred", s.webBarred, false);
  check("webPrepass", s.webPrepass, true);
  check("web tools offered", webCount(s.toolsOffered), WEB.length);
}
endCase();

console.log("");
console.log(`cr61b paste probe: ${caseCount} cases, ${totalChecks} checks, ${totalFails} failed`);
if (totalFails > 0) process.exit(1);
console.log("cr61b paste probe: all cases passed");
