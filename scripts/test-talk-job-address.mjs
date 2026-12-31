#!/usr/bin/env node
/**
 * test-talk-job-address.mjs — Talk writes the job into the address of the page showing
 * now, and into no other page's.
 *
 * WHY THIS EXISTS: a ?job= link is the only way back to a job's sheet (CR-14b). Talk's
 * scripts run once per document, but which page is showing changes under them: a page
 * opened directly gets Talk's header by a quiet fetch (ensureHead in nav.js), and the
 * same copy of Talk is later shown as Talk itself. The guard used to be computed once,
 * so that copy never wrote ?job= again (open /buzzy/library, then
 * BeeZillaShell.go("/buzzy/talk?job=…"): the job showed under a bare /buzzy/talk and a
 * reload lost it, confirmed 2026-12-21). The other way round, a Talk loaded first kept
 * writing after the person had moved on, into the address of whatever page was showing.
 *
 * The witnesses run the REAL guard, address writers and bz:page listener sliced out of
 * talk.html in node:vm against a stub window (same pattern as test-shell-head-race.mjs).
 *
 * Usage: node scripts/test-talk-job-address.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "public", "buzzy", "talk.html"), "utf8");
const ORIGIN = "http://bee.test";

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  ok   " + name); return; }
  fails.push(name + (detail ? " — " + detail : ""));
  console.log("  FAIL " + name + (detail ? " — " + detail : ""));
}

// The guard, the two address writers, and everything that runs on them as the script
// loads: forgetting the conversation id, reading ?expert= and ?job=.
const FROM = SRC.indexOf("// ── Is this document actually Talk?");
const TO = SRC.indexOf("// ── Form tab", FROM);
const GUARD = FROM >= 0 && TO > FROM ? SRC.slice(FROM, TO) : "";

// The listener the shell wakes when a kept Talk is shown again (by brace count).
function pageListener() {
  const start = SRC.indexOf('window.addEventListener("bz:page", function (e) {');
  if (start < 0) return "";
  let depth = 0;
  for (let i = SRC.indexOf("{", start); i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}") { depth--; if (depth === 0) return SRC.slice(start, i + 1) + ");"; }
  }
  return "";
}

// Switching agent: the one method that leaves a job without saying so to the others.
function talkAsSource() {
  const start = SRC.indexOf("talkAs: function (agent) {");
  if (start < 0) return "";
  let depth = 0;
  for (let i = SRC.indexOf("{", start); i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}") { depth--; if (depth === 0) return "var talkAs = " + SRC.slice(start + "talkAs: ".length, i + 1) + ";"; }
  }
  return "";
}

// A document running Talk's script while the shell shows `address`. `show` moves to
// another page the way nav.js does: the shell's key and the address together.
function world(address) {
  const listeners = [];
  const timers = [];
  const forgot = [];
  const g = {
    URL,
    URLSearchParams,
    location: new URL(address, ORIGIN),
    localStorage: { removeItem: (k) => forgot.push(k) },
    BeeZillaShell: { currentKey: address.replace(/#.*$/, "") },
    chatState: { jobId: null, sessionId: null, messages: [] },
    sessionStorage: { getItem: () => null },
    applyOrchHandoff() {},
    applyOrchToBoard() {},
    addEventListener: (type, fn) => { if (type === "bz:page") listeners.push(fn); },
    setTimeout: (fn) => timers.push(fn),
    // What talkAs touches besides the address.
    bzAgent: null,
    paintVoice() {}, resetContextMeter() {}, resetDraftGate() {}, renderChatMessages() {}, updateChrome() {},
    // #862 added "save the outgoing draft before switching agents" as an
    // advanceChatEpoch() call inside talkAs (green at a27073ab the call lived
    // outside it, so this stub didn't exist); a pure side-effect hook — a no-op
    // keeps the address assertions the judges.
    advanceChatEpoch() {},
    scrollTo() {}, dispatchEvent() {}, StorageEvent: class {},
    document: { getElementById: () => null, documentElement: { classList: { contains: () => false } } },
  };
  g.window = g;
  g.history = { replaceState: (_s, _t, url) => { g.location = new URL(url, g.location.href); } };
  vm.createContext(g);
  vm.runInContext(GUARD + "\n" + pageListener() + "\n" + talkAsSource(), g, { filename: "talk.html" });
  return {
    g,
    forgot,
    at: () => g.location.pathname + g.location.search,
    show(next) { g.location = new URL(next, ORIGIN); g.BeeZillaShell.currentKey = next; },
    // The shell has finished showing a page (finish() in nav.js).
    arrived() { listeners.forEach((fn) => fn({ detail: { key: g.BeeZillaShell.currentKey } })); },
    flush() { while (timers.length) timers.shift()(); },
  };
}

console.log("talk job address");
check("SRC-1 talk.html still has the guard, the writers, talkAs and the bz:page listener", GUARD && pageListener() && talkAsSource());

// ── what the script reads from the address as it loads ────────────────────────
{
  const w = world("/buzzy/library?job=theirs&expert=roofer");
  check("LOAD-1 another page's ?job= and ?expert= are not read by a header run",
    w.g.chatState.jobId === null && !w.g.chatState.expert && w.at() === "/buzzy/library?job=theirs&expert=roofer",
    JSON.stringify(w.g.chatState) + " " + w.at());
}
{
  const w = world("/buzzy/talk?job=mine&expert=roofer");
  check("LOAD-2 a visit to Talk takes both, and keeps only the job in the address",
    w.g.chatState.jobId === "mine" && w.g.chatState.expert === "roofer" && w.at() === "/buzzy/talk?job=mine",
    JSON.stringify(w.g.chatState) + " " + w.at());
}

// ── Talk fetched for another page's header, then shown ────────────────────────
{
  const w = world("/buzzy/library");
  check("DONOR-1 running as another page's header keeps the conversation id", w.forgot.length === 0, String(w.forgot));
  w.g.chatState.jobId = "job-1";
  w.g.bzJobUrl();
  check("DONOR-2 …and leaves that page's address alone", w.at() === "/buzzy/library", w.at());
  w.show("/buzzy/talk");
  w.g.bzJobUrl(); // BeeZillaTalk.openJob
  check("DONOR-3 once Talk shows, opening a job names it in the address", w.at() === "/buzzy/talk?job=job-1", w.at());
  w.g.chatState.jobId = null;
  w.g.bzJobUrl(); // New conversation
  check("DONOR-4 …and New conversation takes it out again", w.at() === "/buzzy/talk", w.at());
}

// ── Talk loaded first, then another page showing ──────────────────────────────
{
  const w = world("/buzzy/talk");
  check("TALK-1 a visit to Talk starts a new conversation", w.forgot.join() === "bz_session_id", String(w.forgot));
  w.show("/buzzy/library?job=theirs");
  w.g.chatState.jobId = "job-2";
  w.g.bzJobUrl();
  w.g.bzDropParam("job");
  check("TALK-2 never rewrites another page's address", w.at() === "/buzzy/library?job=theirs", w.at());
  w.show("/buzzy/sketch");
  w.g.chatState.jobId = null;
  w.g.bzJobUrl();
  w.g.chatState.jobId = "job-2";
  w.g.bzJobUrl();
  check("TALK-3 …nor adds a job to one without", w.at() === "/buzzy/sketch", w.at());
}

// ── the shell's key and the address must both say Talk ────────────────────────
{
  const w = world("/buzzy/talk");
  w.g.chatState.jobId = "job-3";
  w.g.location = new URL("/buzzy/library", ORIGIN); // Back: the address moves first
  w.g.bzJobUrl();
  check("BOTH-1 Back to another page is not written over before the shell catches up", w.at() === "/buzzy/library", w.at());
  w.show("/buzzy/studio");
  w.g.location = new URL("/buzzy/talk", ORIGIN); // a page that rewrote its own address
  w.g.bzJobUrl();
  check("BOTH-2 a page calling itself /buzzy/talk in the address is still not Talk", w.at() === "/buzzy/talk", w.at());
}
{
  const w = world("/buzzy/talk.html");
  w.g.chatState.jobId = "job-4";
  w.g.bzJobUrl();
  check("BOTH-3 /buzzy/talk.html is Talk", w.at() === "/buzzy/talk.html?job=job-4", w.at());
}

// ── back on Talk, the address catches up with the job on screen ───────────────
{
  const w = world("/buzzy/library");
  w.show("/buzzy/sketch");
  w.g.chatState.jobId = "job-5"; // a job started from the header on another page
  w.g.bzJobUrl();
  w.arrived();
  w.flush();
  check("BACK-1 arriving at another page changes nothing", w.at() === "/buzzy/sketch", w.at());
  w.show("/buzzy/talk");
  w.arrived();
  w.flush();
  check("BACK-2 arriving at Talk names the job it is showing", w.at() === "/buzzy/talk?job=job-5", w.at());
}
{
  const w = world("/buzzy/talk");
  w.g.chatState.jobId = "job-old";
  w.show("/buzzy/talk?job=job-new"); // Back to another job's entry
  w.arrived();
  w.g.chatState.jobId = "job-new"; // the shell hands Talk the job right after (handTalk)
  w.g.bzJobUrl();
  w.flush();
  check("BACK-3 …without overriding the job the address asked for", w.at() === "/buzzy/talk?job=job-new", w.at());
}

// ── switching agent leaves the job ────────────────────────────────────────────
{
  const w = world("/buzzy/talk?job=job-6");
  w.g.talkAs({ id: "a1", name: "Ada", opening: "Hi" });
  check("AGENT-1 talking to an agent takes the old job out of the address", w.at() === "/buzzy/talk", w.at());
}

console.log(`\n${pass} passed, ${fails.length} failed`);
if (fails.length) process.exit(1);
