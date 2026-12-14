// node --test scripts/test-desktop-talk-mic-privacy.mjs
// Exercise Talk's actual transcription callback, note rendering and log routing.
// All inputs and sinks are synthetic; no audio, network, microphone or account.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const code = ["micLog", "stageNote", "sendForTranscription"].map(name => {
  const start = html.indexOf("    function " + name + "(");
  const end = html.indexOf("\n    }", start);
  assert.ok(start > 0 && end > start);
  return html.slice(start, end + 6);
}).join("\n");
const speech = "private fixture speech 5043";

async function check(data, desktop = true) {
  const nodes = { chatInput: { value: "" }, micBtn: {} };
  const voice = {}, app = [], browser = [], sent = [], calls = [];
  let rearmed = 0;
  const context = {
    window: desktop ? { beezilla: { app: { log: msg => app.push(msg) } } } : {},
    console: { log: msg => browser.push(msg) },
    document: { getElementById: id => nodes[id] }, performance: { now: () => 123 },
    AbortController, setTimeout, clearTimeout,
    voice, setAvatarState() {}, paintVoice() {}, rearmListening() { rearmed++; },
    sendChatMessage() { sent.push(nodes.chatInput.value); },
    fetch: async (url, options) => {
      calls.push({ url, method: options.method, body: options.body });
      if (data instanceof Error) throw data;
      return { json: async () => data };
    },
  };
  runInNewContext(code, context);
  const placeholder = {};
  context.sendForTranscription(placeholder, { current: () => true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ url: "/api/buzzy/transcribe", method: "POST", body: placeholder }]);
  assert.equal((desktop ? browser : app).length, 0);
  return { log: (desktop ? app : browser).join("\n"), sent, nodes, voice, rearmed };
}

for (const desktop of [true, false]) {
  const sink = desktop ? "desktop log" : "console fallback";
  test(sink + ": keep the chat text, log only outcome and numeric latency", async () => {
    const f = await check({ ok: true, text: " " + speech + " ", model: "ASR", ms: 37 }, desktop);
    assert.deepEqual(f.sent, [speech]);
    assert.equal(f.nodes.chatInput.value, speech);
    assert.equal(f.rearmed, 0);
    assert.ok(!f.log.includes(speech), "transcript escaped into diagnostics");
    assert.match(f.log, /transcribe ok.*ms=37/);
    const malformed = await check({ ok: true, text: "", ms: speech, model: speech }, desktop);
    assert.ok(!malformed.log.includes(speech));
    assert.match(malformed.log, /no words detected/);
    assert.equal(malformed.rearmed, 1);
    assert.deepEqual(malformed.sent, []);
  });

  test(sink + ": a refused response stays on the voice stage, never in diagnostics", async () => {
    const f = await check({ ok: false, error: speech, text: speech, code: speech }, desktop);
    assert.equal(f.voice.note, speech);
    assert.equal(f.nodes.micBtn.title, speech);
    assert.deepEqual(f.sent, []);
    assert.equal(f.rearmed, 1);
    assert.ok(!f.log.includes(speech), "provider payload escaped into diagnostics");
    assert.match(f.log, /transcribe refused/);
  });
}

test("network errors do not log exception text or send a message", async () => {
  const f = await check(new Error(speech));
  assert.equal(f.rearmed, 1);
  assert.match(f.voice.note, /check the connection/);
  assert.deepEqual(f.sent, []);
  assert.ok(!f.log.includes(speech));
});
