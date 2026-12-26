/**
 * BeeZilla's answers about itself (src/lib/buzzy/self-knowledge).
 *
 * The anti-fabrication check: every answer cites files and exact phrases in them,
 * and this test fails the moment a cited phrase disappears from the code — an
 * answer cannot outlive the behaviour it describes. Also pins which messages count
 * as questions about BeeZilla, which answers they find, and the note's size.
 *
 * Run: npx tsx scripts/test-self-knowledge.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SELF_ANSWERS, isAboutBeeZilla, relevantAnswers, selfKnowledgeNote } from "../src/lib/buzzy/self-knowledge";

let failures = 0;
function check(ok: unknown, label: string): void {
  if (ok) return;
  failures++;
  console.error("FAIL", label);
}

// ── The answer base ──────────────────────────────────────────────────
// 50 until 2026-11-20; the owner: "Beezilla has got to know about itself. That is a core
// principle" (what it can do, what makes it different, working and reading the board).
// 57 since main's "What is a colony?" (sk-056) and this branch's "Can BeeZilla see and
// understand my pictures?" (sk-057) met in one merge, 2026-11-29.
// 61 since the cloud and the BeeZilla app on a computer (sk-058…061, owner 2026-11-30: "the
// agents should know that and make that clear to the user").
// 69 since the Hive, approvals and what BeeZilla does by itself (sk-062…069, issue #874; decided
// 2026-12-23: people must be able to see plainly that it does).
// 70 since the people in a company (sk-070, owner 2026-12-25: "share what you know with a company or a group of people").
check(SELF_ANSWERS.length === 70, `exactly 70 answers (got ${SELF_ANSWERS.length})`);
const ids = new Set<string>();
const root = resolve(import.meta.dirname, "..");
const fileText = new Map<string, string>();
for (const e of SELF_ANSWERS) {
  check(/^sk-\d{3}$/.test(e.id), `${e.id}: id shape`);
  check(!ids.has(e.id), `${e.id}: unique id`);
  ids.add(e.id);
  check(e.q.trim().length > 8 && e.q.trim().endsWith("?"), `${e.id}: question`);
  check(e.a.trim().length > 20, `${e.id}: answer`);
  check(e.surfaces.length > 0 && e.surfaces.every((s) => s === "website" || s === "desktop"), `${e.id}: surfaces`);
  check(e.sources.length > 0, `${e.id}: at least one source`);
  for (const src of e.sources) {
    const path = resolve(root, src.file);
    if (!existsSync(path)) { check(false, `${e.id}: source file ${src.file} exists`); continue; }
    if (!fileText.has(path)) fileText.set(path, readFileSync(path, "utf8"));
    check(fileText.get(path)!.includes(src.symbol), `${e.id}: "${src.symbol}" is still in ${src.file}`);
  }
}

// ── Which messages are questions about BeeZilla ───────────────────────
const about = [
  "What is BeeZilla?",
  "what can you do?",
  "Can you make music?",
  "can you make 3D models?",
  "Are you able to read my files?",
  "How do I share a document?",
  "how do I invite a teammate?",
  "What does Lockdown do?",
  "what's advocate mode",
  "Does open mode publish my work?",
  "what is a recipe?",
  "What are Honey Drops?",
  "Is my whiteboard saved?",
  "How many chats left do I have on the free plan?",
  "Can I download it as a PDF?",
  "how long does a public link last?",
  "Can BeeZilla send emails for me?",
  "can you look things up on the web?",
  "What is the Inspiration wall?",
  "What is Colony?",
  "What is a colony?",
  "what is the hive?",
  "Is there a desktop app?",
  "what does the do it button do?",
  "can you remember things about my business?",
  "What makes you unique?",
  "what can you do that others can't?",
  "How are you different from ChatGPT?",
  "how do I connect two cards?",
  "How do I zoom out?",
  "what are the controls on the idea board?",
  "I'm lost on the board, what do I do?",
  "Does what I make in the BeeZilla app go to the cloud?",
  "Will what I make on the website show up in the app?",
  "how do I link my computer to my account?",
  "how do I push this to the cloud?",
  "Is this conversation in the cloud version?",
];
const notAbout = [
  "Write a menu for my cafe.",
  "make me a song about rain",
  "What's the capital of France?",
  "Draft a letter to my landlord about the leak.",
  "How do I fix a leaking tap?",
  "What's a good recipe for banana bread?",
  "Can you make me a song about the sea?",
  "Make a 3D model of a chair",
  "Summarise this contract for me.",
  "What is the history of Rome?",
  "Create a spreadsheet of my monthly costs",
  "How much does a plumber charge per hour?",
  "Write an invitation for my daughter's birthday party",
  "Plan a three-day trip to Lisbon",
  "what's the weather tomorrow?",
  "Translate this into Spanish please",
  "Help me write a cover letter",
  "Give me five names for a bakery",
  "turn this into a slide deck",
  "Who won the World Cup in 2022?",
  "How do I connect my printer to wifi?",
  "What makes a logo memorable?",
  "What is cloud computing?",
  "Should my business have an app or a website?",
  "How do I back up my photos to the cloud?",
  "",
];
for (const m of about) check(isAboutBeeZilla(m), `about BeeZilla: ${JSON.stringify(m)}`);
for (const m of notAbout) check(!isAboutBeeZilla(m), `not about BeeZilla: ${JSON.stringify(m)}`);

// ── Finding the right answer ──────────────────────────────────────────
function idOf(question: string): string {
  const hit = SELF_ANSWERS.find((e) => e.q === question);
  if (!hit) throw new Error(`no answer with question ${question}`);
  return hit.id;
}
const expected: [string, string][] = [
  ["What does Lockdown do?", "What exactly does Lockdown turn off?"],
  ["How do I share a document?", "How do I share a document?"],
  ["What are Honey Drops?", "What are Honey Drops?"],
  ["What is Colony?", "What is a colony?"],
  ["what is a colony?", "What is a colony?"],
  ["Can I make music on the free plan?", "Can I make music on the free plan?"],
  ["how do I invite a teammate?", "How do I invite a teammate?"],
  ["How long does a public link last?", "How long does a public link last, and can I turn it off?"],
  ["Is my whiteboard saved to my account?", "Is my Idea Board (formerly the Whiteboard) saved to my account?"],
  ["What is the idea board?", "What is the Idea Board (formerly the Whiteboard)?"],
  ["Can BeeZilla send emails?", "Can BeeZilla send emails for me?"],
  ["what formats can I download?", "What file formats can I download?"],
  ["What makes you unique?", "What makes BeeZilla unique, and different from other AI tools?"],
  ["what can you do that others can't?", "What makes BeeZilla unique, and different from other AI tools?"],
  ["what can you do?", "What can you do?"],
  ["can you work the idea board for me?", "Can BeeZilla work the Idea Board for me?"],
  ["what are the controls on the idea board?", "How do I use the Idea Board's controls?"],
  ["I'm lost on the board, how do I see everything?", "I'm lost on the Idea Board. How do I see everything again?"],
  ["Does what I make in the app go to the cloud?", "Does what I make in the BeeZilla app on my computer go to the cloud?"],
  ["Will what I make on the website show up in the app?", "Will what I make on the website show up in the BeeZilla app on my computer?"],
  ["how do I link my computer to my account?", "How do I link my computer to my BeeZilla account?"],
  ["what is the hive?", "What is the Hive?"],
  ["does anyone see who I am on the hive?", "Does anyone on the Hive see who I am?"],
  ["what does the hive cost?", "What does the Hive cost?"],
  ["Is a skill from the hive safe?", "What is a skill from the Hive, and is it safe?"],
  ["Does Lockdown stop the Hive?", "Do Lockdown, Advocate and Open change what BeeZilla does on the Hive?"],
  ["what if I change something on my computer and on the website?", "What happens if I change the same thing on my computer and on the website?"],
];
for (const [message, question] of expected) {
  const top = relevantAnswers(message, 3).map((e) => e.id);
  check(top.includes(idOf(question)), `"${message}" finds "${question}" in the top 3 (got ${top.join(", ")})`);
}
check(relevantAnswers("zzzz qqqq").length === 0, "nonsense finds nothing");

// ── The note added to the chat ────────────────────────────────────────
check(selfKnowledgeNote("Write a menu for my cafe.") === null, "no note for a work request");
const note = selfKnowledgeNote("What does Lockdown do?");
check(typeof note === "string" && note.startsWith("VERIFIED FACTS ABOUT BEEZILLA"), "note for a question about BeeZilla");
check(typeof note === "string" && note.length <= 2600, `note stays short (${note?.length})`);
check(typeof note === "string" && note.includes("not sure rather than guessing"), "note forbids guessing");

// #450 QA: "What is Colony?" was answered as the Colony DAO (smart contracts,
// reputation voting) with a "What I assumed for you" card on the board. The word
// is BeeZilla's own, and the note must carry our meaning, not the world's.
const colony = selfKnowledgeNote("What is Colony?");
check(typeof colony === "string", "a note for \"What is Colony?\"");
check(typeof colony === "string" && /Zillas/.test(colony), "the Colony note is about Zillas");
check(typeof colony === "string" && /named/.test(colony), "the Colony note says the group is named");
check(
  typeof colony === "string" && !/\b(dao|smart contracts?|blockchain|reputation voting)\b/i.test(colony),
  "the Colony note does not carry the blockchain Colony",
);

// What Lockdown stops doesn't all come back the same way, and a mode belongs to one place.
const answerTo = (q: string): string => SELF_ANSWERS.find((e) => e.q === q)?.a ?? "";
for (const q of ["What are the privacy modes?", "What exactly does Lockdown turn off?"]) {
  check(/document links work again by themselves/.test(answerTo(q)) && /boards and page links need a new yes/.test(answerTo(q)), `"${q}" says what comes back after Lockdown`);
}
check(/each keep their own mode/.test(answerTo("Which privacy mode do I start in?")) && !/everywhere you sign in/.test(answerTo("Which privacy mode do I start in?")), "the website and the app each keep their own mode");

if (failures) {
  console.error(`self-knowledge: ${failures} check(s) failed`);
  process.exit(1);
}
console.log(`self-knowledge: all checks passed (${SELF_ANSWERS.length} answers, ${about.length + notAbout.length} routing cases)`);
