// BZ024: delayed dictation belongs to the draft in which it was spoken, including
// a new conversation that has never had a server id. Runs the page's actual code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

const source = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const fn = (name) => {
  const match = source.match(new RegExp(`    (?:async )?function ${name}\\([^]*?\\n    }`));
  assert.ok(match, name);
  return match[0];
};

function sandbox(sessionId = "old") {
  const box = { value: "", readOnly: false, focus() {} };
  const empty = { closest() { return null; }, remove() {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } };
  const nodes = { chatInput: box };
  const requests = [], sends = [], timers = [];
  const c = vm.createContext({
    console, Promise, Map, Set, AbortSignal,
    chatEpoch: 0, chatState: { sessionId, jobId: null, messages: [], boundCompanyId: "co" },
    pendingExecute: false, pendingChoice: null,
    voice: { mic: false, sending: false, uttId: 1 }, recState: null, capState: null,
    bzAgent: null, paperLoad: 0,
    document: { getElementById: (id) => nodes[id] || empty, querySelector() { return null; } },
    window: {}, localStorage: { removeItem() {}, setItem() {} },
    setTimeout: (f) => { timers.push(f); }, clearInterval() {},
    bzFreezeView() {}, paintVoice() {}, rearmListening() {}, quietWindow() {},
    dropCapture() {}, stopSpeaking() {}, resetContextMeter() {}, renderPaper() {},
    bzJobUrl() {}, resetDraftGate() {}, setChatMascot() {}, renderChatMessages() {},
    updateChrome() {}, renderSlotChecklist() {}, setBackVisible() {},
    welcomeMessage: () => "Hello", brandName: (s) => s, jobNameFix: (s) => s, asrQueryString: () => "",
    listenFailed: (s) => { c.voice.note = s; }, sendChatMessage: () => { sends.push(box.value); box.value = ""; },
    performance, activeCompanyId: () => "co", syncAgentFor() {}, closeSessionsDrawer() {},
    showChatScreen() {}, loadCompanyPaper() {}, sessionsError: (s) => { throw Error(s); },
    fetch: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
  });
  vm.runInContext(section("    var dict =", "    function toggleMic()"), c);
  vm.runInContext(section("    let openSeq = 0;", "    function renameSession("), c);
  for (const name of ["clearVoiceNote", "advanceChatEpoch", "newChatNow", "sendForTranscription", "applyChatCompany", "dictationAccepted"]) vm.runInContext(fn(name), c);
  const finish = async (text) => {
    requests.shift().resolve({ ok: true, json: async () => ({ ok: true, text }) });
    await new Promise((resolve) => setImmediate(resolve));
  };
  const open = async (id) => {
    const p = c.openSession({ id, companyId: "co" });
    requests.shift().resolve({ ok: true, json: async () => ({ messages: [] }) });
    await p;
  };
  return { c, box, requests, sends, timers, finish, open };
}

test("late words and a pending Send stay out of the next conversation", async () => {
  const h = sandbox();
  h.box.value = "typed first";
  h.c.dictLive(1, "live guess");
  h.c.sendForTranscription({}, 1, "live guess");
  h.c.sendFromBox();
  h.c.pendingExecute = true;
  h.c.pendingChoice = "go";
  h.c.newChatNow();
  assert.equal(h.c.pendingExecute, false);
  assert.equal(h.c.pendingChoice, null);
  assert.equal(h.box.value, "", "New conversation starts with an empty composer");
  h.box.value = "different message";
  await h.finish("final dictated words");
  assert.equal(h.box.value, "different message");
  assert.deepEqual(h.sends, [], "the old Send cannot send a different draft");
  await h.open("old");
  assert.equal(h.box.value, "typed first final dictated words");
  assert.equal(h.box.readOnly, false);
  h.c.sendFromBox();
  assert.deepEqual(h.sends, ["typed first final dictated words"]);
});

test("a draft with no server id remains recoverable after multiple new conversations", async () => {
  const h = sandbox(null);
  h.box.value = "brand new typed words";
  h.c.dictLive(1, "guess");
  h.c.sendForTranscription({}, 1, "guess");
  const original = h.c.dict;
  h.c.newChatNow();
  h.box.value = "second unnamed draft";
  h.c.newChatNow();
  await h.finish("dictated words");
  assert.equal(h.box.value, "");
  assert.ok(h.c.chatDrafts.includes(original), "the no-id draft has an address in History");
  h.c.openChatDraft(original);
  assert.equal(h.box.value, "brand new typed words dictated words");
  assert.equal(h.c.chatState.sessionId, null);
  assert.deepEqual(h.sends, []);
});

test("reopening before transcription finishes restores only that draft and its order", async () => {
  const h = sandbox();
  h.c.dictLive(1, "first guess");
  h.c.sendForTranscription({}, 1, "first guess");
  h.c.dictLive(2, "second guess");
  h.c.sendForTranscription({}, 2, "second guess");
  const first = h.requests.shift();
  h.c.newChatNow();
  await h.finish("second final");
  await h.open("old");
  assert.equal(h.box.value, "first guess second final");
  assert.equal(h.box.readOnly, true);
  first.resolve({ ok: true, json: async () => ({ ok: true, text: "first final" }) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.box.value, "first final second final");
  assert.equal(h.box.readOnly, false);
});

test("an old transcription failure preserves its fallback without stopping the new listen", async () => {
  const h = sandbox();
  h.c.sendForTranscription({}, 1, "kept guess");
  h.c.newChatNow();
  h.c.voice.note = "new conversation status";
  h.requests.shift().reject(Error("offline"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.box.value, "");
  assert.equal(h.c.voice.note, "new conversation status");
  await h.open("old");
  assert.equal(h.box.value, "kept guess");
});

test("a pending Send cannot transmit words typed after a switch", async () => {
  const h = sandbox();
  h.c.sendForTranscription({}, 1, "");
  h.c.sendFromBox();
  h.c.newChatNow();
  h.box.value = "private words for the next conversation";
  await h.finish("words for the first conversation");
  assert.deepEqual(h.sends, []);
  assert.equal(h.box.value, "private words for the next conversation");
});

test("Send still waits for transcription and sends once when the conversation stays open", async () => {
  const h = sandbox();
  h.box.value = "typed";
  h.c.sendForTranscription({}, 1, "");
  h.c.sendFromBox();
  await h.finish("and dictated");
  assert.deepEqual(h.sends, ["typed and dictated"]);
  h.c.dictFinal(1, "duplicate callback");
  assert.deepEqual(h.sends, ["typed and dictated"]);
  assert.equal(h.box.value, "");
});

test("typed drafts survive session creation and return through the assigned id", async () => {
  const h = sandbox(null);
  h.box.value = "typed without dictation";
  h.c.chatState.sessionId = "promoted";
  h.c.newChatNow();
  h.box.value = "another draft";
  await h.open("promoted");
  assert.equal(h.box.value, "typed without dictation");
  assert.equal(h.box.readOnly, false);
});

test("an old failure without fallback cannot stop the new conversation's microphone", async () => {
  const h = sandbox();
  h.c.sendForTranscription({}, 1, "");
  h.c.newChatNow();
  h.c.voice.note = "new status";
  h.requests.shift().reject(Error("offline"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.c.voice.note, "new status");
  assert.equal(h.box.value, "");
});

test("switching finishes the active recognizer in its original draft", async () => {
  const h = sandbox();
  let stopped = 0;
  const recognizer = { stop() { stopped++; } };
  h.c.voice.rec = recognizer;
  h.c.dictOwners.set(1, h.c.dict);
  h.c.dictLive(1, "still speaking");
  h.c.newChatNow();
  assert.equal(stopped, 1);
  assert.equal(recognizer._bzStale, true);
  assert.equal(h.c.voice.rec, null);
  assert.equal(h.box.value, "");
  await h.open("old");
  assert.equal(h.box.value, "still speaking");
  assert.equal(h.box.readOnly, false);
});

test("an utterance owns its draft even before any live words arrive", async () => {
  const h = sandbox();
  h.box.value = "typed in A";
  h.c.dictOwners.set(1, h.c.dict);
  h.c.newChatNow();
  h.box.value = "typed in B";
  h.c.dictLive(1, "late guess for A");
  h.c.dictFinal(1, "late final for A");
  assert.equal(h.box.value, "typed in B");
  await h.open("old");
  assert.equal(h.box.value, "typed in A late final for A");
});

test("switching companies keeps the original company on the pending draft", async () => {
  const h = sandbox();
  h.box.value = "first company's words";
  h.c.sendForTranscription({}, 1, "");
  h.c.applyChatCompany({ id: "other", name: "Other company" });
  const original = h.c.chatDrafts[0];
  assert.equal(original.state.boundCompanyId, "co");
  assert.equal(h.c.chatState.boundCompanyId, "other");
  h.box.value = "other company's words";
  await h.finish("dictation for the first company");
  assert.equal(h.box.value, "other company's words");
  assert.equal(original.text, "first company's words dictation for the first company");
});

test("opening a job cannot borrow a draft owned by another session of that job", () => {
  const h = sandbox("saved-session");
  h.c.chatState.jobId = "same-job";
  h.box.value = "private draft for saved-session";
  h.c.advanceChatEpoch({ jobId: "same-job" });
  assert.equal(h.box.value, "", "a job with no selected session gets its own draft");
  assert.equal(h.c.chatDrafts[0].text, "private draft for saved-session");
});
