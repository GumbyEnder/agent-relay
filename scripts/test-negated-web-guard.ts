/**
 * #19085 — the negated-web-phrasing paste guard.
 *
 * What this pins:
 *   1. forbidsTheWeb: an explicit no-web instruction is a ban — "do not browse
 *      the web", "don't search online", "no web lookups", "without looking
 *      anything up", "do not add a Source line" — and NOTHING else is: a
 *      plain web ask, a statement containing a negation ("I don't know the
 *      answer, look it up"), and "there is never a website for this" all stay
 *      clear of the ban.
 *   2. asksForTheWeb / needsWebLookup / needsWebPrepass: the ban reads as no
 *      ask. The words that used to arm the web through their own trigger
 *      ("browse", "search", "online") no longer do when a negation governs
 *      them. A handed-over URL still wins: the page is the person's material.
 *   3. selectTools (the hard rule): a turn whose paste says "do not browse
 *      the web" — even when the person's own ask carries a web word — has the
 *      web tools withdrawn and the pre-pass off, so no Source line can be
 *      earned. The controls keep their web: the ban never over-fires on a
 *      turn that asks for it.
 *
 * Run: npx tsx scripts/test-negated-web-guard.ts
 */

// voiceTools.ts reads the search key when it loads (webPrepass imports it), and the
// page reader resolves DNS before it fetches. Neither is reached by this test: the
// decision is regex-only. The stand-ins are here so the import graph loads offline.
import { createRequire, syncBuiltinESMExports } from "node:module";
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();
process.env.BZ_BRAVE_KEY = "test-key-not-real";

// toolRegistry first: its sheet of policies is initialized before the modules that
// read it (same order server.ts and test-tool-select.ts use).
const { offeredToolNames, offeredHiveTools } = (await import("../src/lib/buzzy/toolRegistry")) as typeof import("../src/lib/buzzy/toolRegistry");
const { selectTools, readAsks } = (await import("../src/lib/buzzy/toolSelect")) as typeof import("../src/lib/buzzy/toolSelect");
const { asksForTheWeb, forbidsTheWeb, needsWebPrepass } = (await import("../src/lib/buzzy/webPrepass")) as typeof import("../src/lib/buzzy/webPrepass");
const { needsWebLookup, buildVoiceWebContext } = (await import("../src/lib/buzzy/voiceTools")) as typeof import("../src/lib/buzzy/voiceTools");

let failures = 0;
function check(label: string, cond: boolean, detail = "") {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? " — " + detail : ""}`);
  }
}
const eq = (label: string, got: unknown, want: unknown) =>
  check(label, Object.is(got, want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

type Turn = Parameters<typeof selectTools>[0];
type Facts = NonNullable<Turn["facts"]>;

function candidates(turn: Turn) {
  const asks = readAsks(turn);
  const f = turn.facts ?? {};
  const ctx = {
    draftGateOpen: !!f.draftGateOpen,
    lockdown: !!f.lockdown,
    codeRequest: !!f.codeRequest,
    documentsOnly: false,
    browser: !!f.browserTurn,
    diagram: asks.diagram,
    paper: !!f.paperOnJob,
    schedule: asks.scheduleJob,
    calendar: asks.calendarDates,
  };
  const name = (t: unknown) => String((t as { function?: { name?: string } })?.function?.name ?? "");
  return { full: offeredToolNames(ctx), hive: offeredHiveTools(ctx).map(name) };
}

function turn(message: string, facts: Facts = {}, extra: Partial<Turn> = {}): Turn {
  const t: Turn = { message, surface: "text", earlierTurns: [], facts, ...extra };
  const c = candidates(t);
  return { ...t, facts: { ...facts, candidates: c.full, hiveCandidates: c.hive } };
}

const WEB_TOOLS = ["web_search", "read_web_page", "fetch_website", "lookup_market_rate"];

// ── 1. forbidsTheWeb: the ban and only the ban ─────────────────────────
console.log("forbidsTheWeb — bans:");
for (const s of [
  "Do not browse the web for this.",
  "don't search the web, just use the notes",
  "Do not google anything.",
  "no web lookups",
  "no web searches",
  "without browsing the web",
  "without looking anything up",
  "do not add a Source line",
  "don't cite anything",
  "no sources",
  "never look it up",
  "avoid citing sources",
  "skip the research",
  "do not use the web",
  "please don't browse online",
  "I'd rather you didn't research this",
  "stop the web searches",
  "refrain from citing sources",
  "leave out the citations",
]) {
  check(`bans: ${JSON.stringify(s)}`, forbidsTheWeb(s) === true);
}

console.log("forbidsTheWeb — not bans:");
for (const s of [
  "look up the latest price",
  "search the web for gold prices",
  "what's the current price of bitcoin",
  "I don't know the answer, look it up",
  "don't just search the headlines, actually read the article",
  "there is never a website for this product",
  "summarize the pasted email",
  "read the link above",
  "check online whether the price changed",
  "no, the cheapest one is fine",
  "what did we decide?",
  "browse my notes and summarize",
  "there's no better option than the file I sent",
]) {
  check(`clears: ${JSON.stringify(s)}`, forbidsTheWeb(s) === false);
}

// ── 2. the ask reads: a ban is not an ask ──────────────────────────────
console.log("asksForTheWeb / needsWebLookup / needsWebPrepass:");
eq("asksForTheWeb(ban)", asksForTheWeb("do not browse the web and summarize this"), false);
eq("asksForTheWeb(plain ask)", asksForTheWeb("browse the web for the latest news"), true);
eq("asksForTheWeb(lookup)", asksForTheWeb("look up the current price"), true);
eq("needsWebLookup(ban)", needsWebLookup("do not browse the web, just use what I pasted"), false);
eq("needsWebLookup(plain ask)", needsWebLookup("look up the latest gold price"), true);
eq("needsWebLookup(no web searches)", needsWebLookup("no web searches, answer from the file"), false);
// A handed-over URL is the person's own material: it wins over the ban.
eq("needsWebLookup(URL beats the ban)", needsWebLookup("don't browse the web, but read this https://example.com/report"), true);
eq(
  "needsWebPrepass(ban in words)",
  needsWebPrepass({ surface: "text", message: "do not browse the web and summarize this", lockdown: false, orchestrating: false, wantsLibraryFile: false }),
  false,
);
eq(
  "needsWebPrepass(plain ask)",
  needsWebPrepass({ surface: "text", message: "check online whether the deadline changed", lockdown: false, orchestrating: false, wantsLibraryFile: false }),
  true,
);

// ── 3. the hard rule: the ban withdraws the web on a material turn ─────
console.log("selectTools — the hard rule:");

const EMAIL_BAN = [
  "From: dana@contractor.example",
  "Subject: Site visit Thursday",
  "",
  "Hi — the site visit is confirmed for Thursday at 9. Please do not browse the web for",
  "this request; everything you need is in this email. The gate code is 4417 and the",
  "contact on site is Marcus.",
  "",
  "Thanks,",
  "Dana",
  "",
  "Summarize this email.",
].join("\n");

{
  const t = turn(EMAIL_BAN);
  const sel = selectTools(t);
  eq("email paste with a ban: webBarred", sel.webBarred, true);
  eq("email paste with a ban: pre-pass off", sel.webPrepass, false);
  check(
    "email paste with a ban: web tools withdrawn",
    WEB_TOOLS.every((w) => !sel.toolsOffered.includes(w)),
    `still offered: ${sel.toolsOffered.filter((w) => WEB_TOOLS.includes(w)).join(", ")}`,
  );
}

const NOTES = [
  "- Q3 numbers reviewed with Grace",
  "- Grace owes the revised copy by Wednesday",
  "- Budget holds at 4,200 for the quarter",
  "- Site visit confirmed for Thursday",
  "",
  "Don't search the web — just organize these notes.",
].join("\n");

{
  const sel = selectTools(turn(NOTES));
  eq("notes paste, the person's words ban: webBarred", sel.webBarred, true);
  eq("notes paste, the person's words ban: pre-pass off", sel.webPrepass, false);
  check(
    "notes paste, the person's words ban: web tools withdrawn",
    WEB_TOOLS.every((w) => !sel.toolsOffered.includes(w)),
  );
}

// The control that must NOT over-fire: the person asks the web on their own words.
const NOTES_WEB_ASK = [
  "- Q3 numbers reviewed with Grace",
  "- Grace owes the revised copy by Wednesday",
  "- Budget holds at 4,200 for the quarter",
  "",
  "Search the web for more sources, then summarize these notes.",
].join("\n");

{
  const sel = selectTools(turn(NOTES_WEB_ASK));
  eq("notes paste + a plain web ask: not barred", sel.webBarred, false);
  check(
    "notes paste + a plain web ask: web tools stay",
    sel.toolsOffered.includes("web_search"),
  );
}

// The baseline the guard must not regress: material, no ask, web withdrawn.
const NOTES_NO_ASK = [
  "- Q3 numbers reviewed with Grace",
  "- Grace owes the revised copy by Wednesday",
  "- Budget holds at 4,200 for the quarter",
  "",
  "What did we decide?",
].join("\n");

{
  const sel = selectTools(turn(NOTES_NO_ASK));
  eq("baseline: material + no ask still barred", sel.webBarred, true);
  eq("baseline: pre-pass still off", sel.webPrepass, false);
}

// ── 4. the voice lane: the ban beats the worldAsk fallback ─────────────
console.log("buildVoiceWebContext — voice lane:");
{
  // worldAsk exists to rescue world asks the wording gate missed; a ban is not an
  // ask to rescue. No search, no block, no network.
  const ctx = await buildVoiceWebContext("don't browse the web — what's the weather in Paris", [], { worldAsk: true });
  eq("ban + worldAsk: empty block", ctx.block, "");
  eq("ban + worldAsk: no calls", ctx.calls.length, 0);
}

console.log(failures === 0 ? "\nALL GREEN" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);