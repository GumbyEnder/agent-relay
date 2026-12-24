/**
 * BeeZilla works its own screen (src/lib/buzzy/pilot.ts).
 *
 * Pins which messages become on-screen actions and which stay ordinary chat,
 * that less privacy or the microphone always waits for the owner's Allow, that a
 * plan never half-does a message, and that a page change can only be last. The
 * page's own controls are checked by name in public/buzzy/talk.html and
 * browse.js, so a renamed button fails here instead of in front of the owner.
 *
 * Run: npx tsx scripts/test-app-actions.ts
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { appActionsNote, planAppActions, type AppAction } from "../src/lib/buzzy/pilot";

let failures = 0;
function check(ok: unknown, label: string): void {
  if (ok) return;
  failures++;
  console.error("FAIL", label);
}

function brief(plan: AppAction[] | null): string {
  return plan ? plan.map((s) => `${s.do}${s.value ? ":" + s.value : ""}${s.ask ? "?" : ""}`).join(" + ") : "null";
}

// ── Commands and the plans they make ────────────────────────────────
const commands: [string, string, ("advocate" | "lockdown" | "open")?][] = [
  ["Open the whiteboard", "whiteboard:open"],
  ["can you open the whiteboard please?", "whiteboard:open"],
  ["Hey BeeZilla, close the whiteboard.", "whiteboard:close"],
  ["show me only music", "inspiration:audio"],
  ["Show pictures on the inspiration wall", "inspiration:photo"],
  ["just show 3D models", "inspiration:3d"],
  ["show me everything", "inspiration:all"],
  ["show my library", "tab:library"],
  ["open the inspiration wall", "tab:inspiration"],
  ["take me to my library", "go:library"],
  ["go to recipes", "go:recipes"],
  ["open my business profile", "go:profile"],
  ["switch to lockdown", "privacy:lockdown", "open"],
  ["lock it down", "privacy:lockdown", "advocate"],
  ["switch to open mode", "privacy:open?", "advocate"],
  ["set my privacy to advocate", "privacy:advocate?", "lockdown"],
  ["set my privacy to advocate", "privacy:advocate", "open"],
  ["turn off lockdown", "privacy:advocate?", "lockdown"],
  ["switch to open", "privacy:open?"],
  ["show my history", "history"],
  ["start a new chat", "newChat"],
  ["read your replies out loud", "speak:on"],
  ["turn off speak replies", "speak:off"],
  ["let's talk", "voice?"],
  ["start voice", "voice?"],
  ["switch to lockdown and open the whiteboard", "privacy:lockdown + whiteboard:open", "open"],
  ["open the whiteboard, then show me only music", "whiteboard:open + inspiration:audio"],
  ["show me only pictures and take me to my library", "inspiration:photo + go:library"],
];
for (const [message, want, privacy] of commands) {
  const got = brief(planAppActions(message, privacy));
  check(got === want, `${JSON.stringify(message)} (privacy ${privacy ?? "unknown"}) → ${want} (got ${got})`);
}

// ── Ordinary chat stays chat ─────────────────────────────────────────
const chat = [
  "How do I open the whiteboard?",
  "What's on the whiteboard?",
  "Can you make music?",
  "make me a song about rain",
  "show me pictures of my cafe",
  "Write a menu for my cafe.",
  "open a document about our sales",
  "let's talk about my business plan",
  "What does Lockdown do?",
  "Is my whiteboard saved?",
  "go to the shops",
  "take me to Lisbon",
  "switch to the other supplier",
  // One mode (oneMode.ts): there is no Chat/Work switch to press any more, so this is
  // a question BeeZilla answers (from its self-knowledge), not a step on the page.
  "switch to work mode",
  "open the whiteboard and write a poem",
  "take me to my library and open the whiteboard",
  "show me only music and pictures and documents and 3d and everything",
  "",
  "open the whiteboard ".repeat(12),
];
for (const message of chat) check(planAppActions(message) === null, `chat stays chat: ${JSON.stringify(message.slice(0, 60))}`);

// ── Less privacy and the microphone always wait for Allow ───────────
for (const message of ["switch to open mode", "turn on advocate", "start the microphone"]) {
  const plan = planAppActions(message, "lockdown");
  check(plan?.[0]?.ask === true, `${JSON.stringify(message)} from Lockdown waits for Allow`);
}
check(!planAppActions("switch to lockdown", "open")?.[0]?.ask, "more privacy needs no Allow");

// ── The note tells the model what the page is doing ──────────────────
const note = appActionsNote(planAppActions("switch to open mode", "lockdown")!);
check(note.startsWith("ON-SCREEN ACTIONS"), "note heading");
check(note.includes("Switch privacy to Open") && note.includes("waits for the owner to press Allow"), "note names the step and the Allow");

// ── The page still has every control the plans press ────────────────
const root = resolve(import.meta.dirname, "..");
const talk = readFileSync(resolve(root, "public/buzzy/talk.html"), "utf8");
const browse = readFileSync(resolve(root, "public/buzzy/browse.js"), "utf8");
const pilot = readFileSync(resolve(root, "public/buzzy/pilot.js"), "utf8");
const navjs = readFileSync(resolve(root, "public/buzzy/nav.js"), "utf8");
for (const id of ["boardToggle", "privacyBtn", "privacyClose", "newSessionBtn", "micBtn"]) {
  check(talk.includes(`id="${id}"`), `talk.html still has #${id}`);
  check(pilot.includes(`#${id}`), `pilot.js presses #${id}`);
}
// One voice switch: Talk to BeeZilla (#micBtn, checked above), not a page-level pill
// and, since the owner's 2026-11-18 top-bar cleanup, not a header control either.
// nav.js keeps only the live-mic pill that shows and stops a running session.
check(!navjs.includes('"bzVoiceMic"'), "nav.js builds no header voice switch");
check(navjs.includes('live.id = "bzMicLive"'), "nav.js builds the live-mic pill");
check(!pilot.includes("#bzVoiceMic"), "pilot.js presses no header voice switch");
// Live words in every browser (owner, 2026-11-19: "the text is literally showing up as
// I'm speaking"). Chrome's recogniser streams its guesses; the recorder lane (Brave,
// Firefox, the desktop app) asks the transcriber about the clip so far while the person
// talks, and the route keeps those guesses out of the time-to-transcript numbers.
const chatRoutes = readFileSync(resolve(root, "src/lib/buzzy/chat.nitro.ts"), "utf8");
const voiceStage = readFileSync(resolve(root, "public/buzzy/voice-stage.js"), "utf8");
check(talk.includes("if (speechSeen) liveWords(recState);") && talk.includes('"partial=1"'), "the recorder lane shows live words while the person talks");
check(/const partial = queryValue\(fullPath, "partial"\) === "1";[\s\S]{0,600}if \(!partial\) \{\s*const sql = await getSql\(\);\s*await recordVoiceMetrics/.test(chatRoutes), "live guesses are not counted as time to transcript");
// Talk → Pause → Continue (owner, 2026-11-19: "You can click on that pause anytime, think
// as much as you want, and then continue clicking on it and dictate it"). What is said
// collects in the box; only the person's own send reaches BeeZilla.
// "Talk to <who>": BeeZilla unless the person is talking to one of their Zilla agents (talkWho()).
// Since the one-colour pass (owner, 2026-11-30) the header on every page names the agent the
// strip has selected too, before this Talk instance restores its own conversation.
check(talk.includes('var word = voice.mic ? "Pause" : voice.paused ? "Continue" : "Talk to " + talkWho();') &&
  talk.includes('var current = bzAgent || (window.BeeZillaAgents && window.BeeZillaAgents.current());') &&
  talk.includes('return current && current.name ? current.name : "BeeZilla";'), "the button reads Talk to BeeZilla (or the agent), then Pause, then Continue");
check((talk.match(/(?<!function )sendChatMessage\(\)/g) || []).length === 1 && talk.includes("Promise.resolve(sendChatMessage()).then(after, after);"), "only the person's own send reaches BeeZilla (no voice path sends by itself)");
// Live talk is the one exception, and it is a switch the person presses (2026-12-24, full duplex voice).
check((talk.match(/sendChatMessage\((?!\)|spoken\b)/g) || []).length === 1 &&
  /send: function \(text\) \{[^}]*?voice\.sending = true;[\s\S]{0,400}?sendChatMessage\(text\)/.test(talk) &&
  talk.includes("if (voice.live) liveFeed(copy, p.rate);") && !/setLive\(true\)/.test(talk),
  "a sentence goes by itself only in Live talk, which nothing but its own button switches on");
check(talk.includes('document.getElementById("chatSend").onclick = sendFromBox;'), "the Send arrow finishes the words still coming, then sends");
check(talk.includes("function pauseVoice()") && /function pauseVoice\(\) \{\s*dictFinishWindow\(\);/.test(talk), "Pause keeps the words already said");
check(voiceStage.includes("!!state().paused"), "a paused session keeps its Idea Board open");
// History is a place in the row under the search bar now (owner, 2026-11-18), not a
// button up top: "show my history" presses that tab.
check(pilot.includes(`'[data-tab="history"]'`), "pilot.js presses the History place");
for (const tab of ["inspiration", "history", "scheduled", "library", "memory", "experts", "recipes"]) check(talk.includes(`data-tab="${tab}"`), `talk.html has the ${tab} tab`);
for (const mode of ["advocate", "lockdown", "open"]) check(talk.includes(`data-mode="${mode}"`), `talk.html has the ${mode} privacy choice`);
for (const kind of ["all", "photo", "audio", "3d", "document"]) check(browse.includes(`"${kind}"`), `browse.js offers the ${kind} kind`);
check(browse.includes("bz-insp-kinds"), "browse.js draws the kind choices pilot.js presses");
check(talk.includes('<script src="/buzzy/pilot.js"></script>') && talk.includes("window.BeeZillaPilot.run(data.actions)"), "talk.html loads pilot.js and runs a reply's actions");

if (failures) {
  console.error(`app-actions: ${failures} check(s) failed`);
  process.exit(1);
}
console.log(`app-actions: all checks passed (${commands.length} commands, ${chat.length} chat messages)`);
