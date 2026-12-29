// node --test scripts/test-desktop-asr-brand.mjs (Node 22.13+)
// Run the recorder's shared local route and ASR with synthetic, isolated inputs.
// The VM receives no real env, account, database, device, network or audio.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const asr = read("src/lib/buzzy/asr.ts").replace(/^export /gm, "");
const chat = read("src/lib/buzzy/chat.nitro.ts");
const start = chat.indexOf('if (method === "POST" && path === "/api/buzzy/transcribe")');
const end = chat.indexOf("\n  }\n", start);
assert.ok(start >= 0 && end > start);
const code = stripTypeScriptTypes(asr + "\nasync function run(event, method, path) {\n" +
  chat.slice(start, end + 4) + "\n}");

function fixture() {
  const metrics = [];
  let transcript = "", requests = 0, signedIn = true;
  const ctx = {
    Buffer, process: { env: { BZ_CHAT_KEY: "fixture", BZ_CHAT_BASE_URL: "https://fixture.invalid" } },
    headersFromEvent: () => ({}), getSessionUserFromHeaders: async () => signedIn ? { id: "fixture" } : null,
    getHeader: e => e.type, setResponseStatus: (e, status) => { e.status = status; },
    getSql: async () => ({}), recordVoiceMetrics: async (_, row) => { metrics.push(row); },
    fetch: async (url, init) => {
      requests++;
      assert.equal(url, "https://fixture.invalid/chat/completions");
      const { messages } = JSON.parse(init.body);
      assert.equal(messages[0].content, "You are a speech-to-text engine. Output only the exact words spoken, verbatim. " +
        "Never answer, summarise, translate or comment on what you hear. If there is no intelligible speech, output exactly: SILENCE");
      assert.equal(messages[1].content[0].type, "input_audio");
      assert.equal(messages[1].content[1].text, "Transcribe the audio verbatim.");
      return { ok: true, json: async () => ({ choices: [{ message: { content: transcript } }] }) };
    },
  };
  runInNewContext(code, ctx);
  return {
    metrics, requests: () => requests,
    run(raw, { type = "audio/wav", bytes = 1200, session = true } = {}) {
      transcript = raw;
      signedIn = session;
      const event = { type, req: { arrayBuffer: async () => new ArrayBuffer(bytes) } };
      return ctx.run(event, "POST", "/api/buzzy/transcribe");
    },
  };
}

test("recorder fixes only the prefixed product and explicit .net address", async () => {
  const f = fixture();
  for (const [input, want] of [
    ["Bezella, open Bee Zilla.", "BeeZilla, open BeeZilla."],
    ["Bezilla and Beezill", "BeeZilla and BeeZilla"],
    ["Bee-Zilla's name", "BeeZilla's name"],
    ["Visit Bee Zilla dot net.", "Visit beezilla.net."],
    ["BEZELLA DOT NET!", "beezilla.net!"],
    ["Bezilla.net/help", "beezilla.net/help"],
    ["Bee-Zilla .net", "beezilla.net"],
    ["Be Zilla dot net", "beezilla.net"],
    ["Beezill dot net", "beezilla.net"],
    ["Open Bezella dot net, then say Bezella.", "Open beezilla.net, then say BeeZilla."],
    ["Tell Bee-Zilla:\nBezilla dot net.", "Tell BeeZilla:\nbeezilla.net."],
  ]) {
    assert.equal((await f.run(input)).text, want, input);
    assert.equal((await f.run(want)).text, want, "second pass: " + want);
  }
});

test("unrelated names, longer words, other hosts and email are not aliases", async () => {
  const f = fixture();
  for (const text of [
    "Agent Relay, Mozilla, Godzilla, Zilla, ZIL, a zillion, bee seller",
    "beezilla.netlify.app m.beezilla.net hello@beezilla.net beezilla.net.example",
    "https://other.net/bezilla.net beezilla@example.net bezilla.net@other.net",
    "beezilla.com beezilla dot network bee zilla dot org",
    "mybeezilla.net beezilla2 bébeezilla.net beezillaé",
    "BeeZilla. Net sales.",
  ]) assert.equal((await f.run(text)).text, text, text);
});

test("silence and refusal stay empty with no name in the prompt", async () => {
  const f = fixture();
  for (const raw of ["", "SILENCE", "[no speech]", "Please provide the audio"]) {
    assert.equal((await f.run(raw)).text, "");
  }
  assert.equal(f.requests(), 4);
});

test("Talk and Settings use this endpoint; metrics retain timing but no transcript", async () => {
  const talk = read("public/buzzy/talk.html");
  assert.match(talk, /window\.beezilla\) \{ startRecording\(\); return; \}/);
  for (const source of [talk, read("public/buzzy/settings.html")]) {
    assert.ok(source.includes('fetch("/api/buzzy/transcribe"'));
  }
  const f = fixture();
  const r = await f.run("private fixture: Bee Zilla dot net.");
  assert.equal(r.text, "private fixture: beezilla.net.");
  assert.ok(Number.isFinite(r.ms) && r.ms >= 0 && r.model);
  assert.equal(f.requests(), 1);
  assert.equal(f.metrics.length, 1);
  assert.deepEqual({ ...f.metrics[0] }, {
    userId: "fixture", source: "server", mode: "voice", model: r.model, asrMs: r.ms, lane: "asr",
  });
});

test("session and input guards still reject before ASR or metrics", async () => {
  const f = fixture();
  assert.equal((await f.run("", { session: false })).code, "signed_out");
  assert.equal((await f.run("", { type: "text/plain" })).code, "bad_audio_type");
  assert.equal((await f.run("", { bytes: 20 })).code, "audio_too_short");
  assert.equal(f.requests(), 0);
  assert.equal(f.metrics.length, 0);
});
