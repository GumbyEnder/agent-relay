// BZ033: a slow History open must not undo a newer quiet transcript refresh.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync("public/buzzy/talk.html", "utf8");
const openSource = source.slice(source.indexOf("    let openSeq = 0;"), source.indexOf("    function renameSession("));

function setup() {
  const requests = [], renders = [];
  const context = {
    chatEpoch: 0,
    chatState: { sessionId: "shown", boundCompanyId: "company" },
    fetch: () => new Promise(resolve => requests.push(resolve)),
    advanceChatEpoch() { context.chatEpoch++; },
    syncAgentFor() {}, bzJobUrl() {}, loadCompanyPaper() {}, setBackVisible() {},
    resetDraftGate() {}, setChatMascot() {}, renderSlotChecklist() {}, closeSessionsDrawer() {},
    renderChatMessages() { renders.push(context.chatState.messages.map(m => m.content)); },
    sessionsError(message) { assert.fail(message); },
    localStorage: { setItem() {} },
    document: { getElementById: () => ({ classList: { add() {} } }) },
  };
  vm.createContext(context);
  vm.runInContext(openSource, context);
  const open = (id = "shown", wanted) => context.openSession({ id, companyId: "company" }, wanted);
  async function respond(index, text) {
    requests[index]({ ok: true, json: async () => ({
      messages: [{ role: "assistant", content: text }], slots: { problem: text }, pictures: [text],
    }) });
    // Drain fetch/json continuations without a wall-clock delay.
    await Promise.resolve();
    await Promise.resolve();
  }
  return { context, open, respond, renders };
}

{
  const t = setup();
  const history = t.open(), refresh = t.open("shown", () => true);
  await t.respond(1, "new reply"); await refresh;
  await t.respond(0, "old transcript"); await history;
  assert.equal(t.context.chatState.messages[0].content, "new reply", "late History cannot erase the refreshed reply");
  assert.equal(t.context.chatState.slots.problem, "new reply");
  assert.equal(t.context.chatState.picturesFor.ids[0], "new reply");
  assert.equal(t.renders.length, 1, "stale History must not render or run restore side effects");
}

{
  const t = setup();
  const refresh = t.open("shown", () => true), history = t.open();
  await t.respond(1, "new History"); await history;
  await t.respond(0, "old refresh"); await refresh;
  assert.equal(t.context.chatState.messages[0].content, "new History", "older refresh gives way to a newer History open");
}

{
  const t = setup();
  const history = t.open(), refresh = t.open("shown", () => true);
  await t.respond(0, "old transcript"); await history;
  await t.respond(1, "new reply"); await refresh;
  assert.equal(t.context.chatState.messages[0].content, "new reply", "refresh still applies after the History response");
  assert.equal(t.renders.length, 2);
}

// A quiet update of the current conversation cannot steal the person's pending
// choice of a different one, regardless of which request was started first.
for (const refreshFirst of [false, true]) {
  const t = setup();
  const pending = refreshFirst
    ? [t.open("shown", () => true), t.open("other")]
    : [t.open("other"), t.open("shown", () => true)];
  const refreshIndex = refreshFirst ? 0 : 1;
  await t.respond(refreshIndex, "updated current"); await pending[refreshIndex];
  await t.respond(1 - refreshIndex, "chosen other"); await pending[1 - refreshIndex];
  assert.equal(t.context.chatState.sessionId, "other");
  assert.equal(t.context.chatState.messages[0].content, "chosen other");
}

{
  const t = setup();
  const first = t.open(), second = t.open();
  await t.respond(1, "second open"); await second;
  await t.respond(0, "first open"); await first;
  assert.equal(t.context.chatState.messages[0].content, "second open", "latest explicit open wins");
}

{
  const t = setup();
  const first = t.open("shown", () => true), second = t.open("shown", () => true);
  await t.respond(1, "second refresh"); await second;
  await t.respond(0, "first refresh"); await first;
  assert.equal(t.context.chatState.messages[0].content, "second refresh", "refreshes also respect response ordering");
}

for (const quiet of [false, true]) {
  const t = setup();
  const pending = t.open("shown", quiet ? () => true : undefined);
  t.context.chatEpoch++;
  await t.respond(0, "left behind"); await pending;
  assert.equal(t.renders.length, 0, "conversation changes still revoke pending loads");
}

{
  const t = setup();
  let wanted = true;
  const refresh = t.open("shown", () => wanted);
  wanted = false;
  await t.respond(0, "unwanted"); await refresh;
  assert.equal(t.renders.length, 0, "quiet refresh still checks whether its turn is wanted");
}

console.log("PASS History/quiet-refresh response ordering (10 scenarios)");
