// H-10 follow-up (room 16051 §2, ruled in 16054 §4/§5): the ok:false bubble
// shows the tool_limit sentence, and ONLY that sentence — every other failure
// keeps the generic bubble so no internal error text reaches the conversation.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import vm from "node:vm";

const source = readFileSync("public/buzzy/talk.html", "utf8");
const slice = source.slice(
  source.indexOf("    var pendingExecute = false;"),
  source.indexOf("    // ── Plan handed over from Orchestrate"),
);
assert.ok(slice.includes("data.code === \"tool_limit\""), "the tool_limit branch is in the sliced sendChatMessage");

async function runFailure(data) {
  const input = { value: "compare these for me", focus() {} };
  const send = {};
  const container = { insertBefore(el) { el.parentNode = this; }, removeChild(el) { el.parentNode = null; } };
  const errorBox = { textContent: "", classList: { remove() {}, add() {} } };
  const elements = { chatInput: input, chatSend: send, chatMessages: container, chatError: errorBox };
  const c = {
    document: { getElementById: (id) => elements[id], createElement: () => ({}) },
    window: {},
    chatEpoch: 0,
    chatState: { sessionId: "session", messages: [] },
    bzTakeView: () => null,
    readThisBody: () => null,
    ensureChatSession: async () => {},
    submitPaper: () => {},
    bzAgent: null,
    pendingChoice: null,
    setChatMascot() {},
    paintContext() {},
    renderChatMessages() {},
    announceChatReply() {},
    setInterval: () => 1,
    clearInterval() {},
    voice: { turnSeq: 0 },
    crypto: { randomUUID: () => "abc" },
    activeCompanyId: () => null,
    selectedModel: () => null,
    performance: { now: () => 0 },
    ReadableStream,
    streamTextTurn: async () => data,
  };
  vm.createContext(c);
  vm.runInContext(slice, c);
  await c.sendChatMessage();
  return { messages: c.chatState.messages, errorBox, input };
}

// The tool_limit failure: the sentence pendingToolError writes for the person
// is the bubble (16054 §4).
const LIMIT = "I reached the tool limit before finishing. The next step did not run; please try again.";
let r = await runFailure({ ok: false, code: "tool_limit", error: LIMIT, context: null, slots: null });
assert.equal(r.messages.at(-1).role, "assistant");
assert.equal(r.messages.at(-1).content, LIMIT, "the tool_limit sentence is the bubble");
assert.equal(r.errorBox.textContent, LIMIT, "and the same sentence sits on the chatError line");

// Any other failure: the generic bubble, internal text on the chatError line only.
const INTERNAL = "internal provider noise 0xdeadbeef";
r = await runFailure({ ok: false, code: "empty_reply", error: INTERNAL, context: null, slots: null });
assert.equal(
  r.messages.at(-1).content,
  "Sorry about that — I couldn't process your message. Please try again.",
  "another failure keeps the generic bubble",
);
assert.equal(r.errorBox.textContent, INTERNAL, "the internal text still reaches the chatError line");
assert.ok(!r.messages.some((m) => m.content.includes("0xdeadbeef")), "no internal error text reaches the conversation");

// Dec 29 incident: provider_outage earns the bubble on the same principle as
// tool_limit — the server's reply is a person-facing sentence, and the generic
// one tells the person to retry when retrying cannot help.
const OUTAGE = "Our AI provider is out of budget right now — that's on BeeZilla's side, not yours.";
r = await runFailure({ ok: false, code: "provider_outage", reply: OUTAGE, error: "Provider outage — the AI key has reached its spend limit.", context: null, slots: null });
assert.equal(r.messages.at(-1).content, OUTAGE, "the provider_outage sentence is the bubble");
assert.equal(r.errorBox.textContent, "Provider outage — the AI key has reached its spend limit.", "the outage detail stays on the chatError line");
assert.ok(!r.messages.some((m) => m.content.includes("spend limit")), "provider internals stay out of the conversation");
assert.equal(r.input.value, "compare these for me", "the typed message stays in the composer so it can be re-sent");

// The generic failure still clears the composer — retention is outage-only.
r = await runFailure({ ok: false, code: "empty_reply", error: INTERNAL, context: null, slots: null });
assert.equal(r.input.value, "", "a generic failure does not touch the composer");

console.log("PASS compare-tool-limit-bubble");
