// H-10 follow-up (room 16051 §2, ruled in 16054 §4/§5): the ok:false bubble
// shows the tool_limit sentence, and ONLY that sentence — every other failure
// keeps the generic bubble so no internal error text reaches the conversation.
// #20315 extension: the provider-fault codes (provider_outage, provider_busy,
// provider_refused) earn the bubble and keep the typed text, because the
// server's reply for them is a person-facing sentence.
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

// #20315: busy (429) is not outage (5xx), and a refusal is neither — all
// three are provider faults, so all three keep the typed text and earn the
// bubble. The sentences are the ones classifyProviderFailure (llm.ts) writes.
const BUSY =
  "The model's provider is getting too many requests right now — that's on their side, not yours. Your message wasn't lost; it's still in your box, so you can send it again in a moment.";
r = await runFailure({
  ok: false,
  code: "provider_busy",
  reply: BUSY,
  error: "The provider is busy — it is rate-limiting requests. This is not your side; try again in a moment.",
  context: null,
  slots: null,
});
assert.equal(r.messages.at(-1).content, BUSY, "the provider_busy sentence is the bubble");
assert.equal(
  r.errorBox.textContent,
  "The provider is busy — it is rate-limiting requests. This is not your side; try again in a moment.",
  "the busy detail sits on the chatError line",
);
assert.equal(r.input.value, "compare these for me", "a 429 keeps the typed message in the composer");

const REFUSED =
  "The model refused this request — the key or the model it names is not accepted. Your message wasn't lost; it's still in your box, so check the model in Settings and send it again.";
r = await runFailure({
  ok: false,
  code: "provider_refused",
  reply: REFUSED,
  error: "The provider refused this request. Check the model in Settings, then send it again.",
  context: null,
  slots: null,
});
assert.equal(r.messages.at(-1).content, REFUSED, "the refusal sentence is the bubble");
assert.equal(r.errorBox.textContent, "The provider refused this request. Check the model in Settings, then send it again.", "the refusal detail sits on the chatError line");
assert.equal(r.input.value, "compare these for me", "a refusal keeps the typed message in the composer");

const DOWN =
  "The model's provider had a server error, so I stopped — that's on their side, not yours. Your message wasn't lost; it's still in your box, so you can send it again.";
r = await runFailure({
  ok: false,
  code: "provider_outage",
  reply: DOWN,
  error: "Provider outage — the model's provider had a server error. Try again in a moment.",
  context: null,
  slots: null,
});
assert.equal(r.messages.at(-1).content, DOWN, "a 5xx outage sentence is the bubble");
assert.equal(r.input.value, "compare these for me", "a 5xx outage keeps the typed message in the composer");

// The generic failure still clears the composer — retention is provider-fault only.
r = await runFailure({ ok: false, code: "empty_reply", error: INTERNAL, context: null, slots: null });
assert.equal(r.input.value, "", "a generic failure does not touch the composer");

console.log("PASS compare-tool-limit-bubble");
