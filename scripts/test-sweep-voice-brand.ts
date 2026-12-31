// npx tsx scripts/test-sweep-voice-brand.ts
// Synthetic transcripts only. The fetch stub is installed before importing ASR.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

let transcript = "";
process.env.BZ_CHAT_KEY = "synthetic";
process.env.BZ_CHAT_BASE_URL = "https://fixture.invalid";
globalThis.fetch = async (url, init) => {
  assert.equal(url, "https://fixture.invalid/chat/completions");
  const { messages } = JSON.parse(String(init?.body));
  assert.equal(messages[0].content, "You are a speech-to-text engine. Output only the exact words spoken, verbatim. " +
    "Never answer, summarise, translate or comment on what you hear. If there is no intelligible speech, output exactly: SILENCE");
  assert.equal(messages[1].content[0].type, "input_audio");
  assert.equal(messages[1].content[1].text, "Transcribe the audio verbatim.");
  return Response.json({ choices: [{ message: { content: transcript } }] });
};
const { transcribeAudio } = await import("../src/lib/buzzy/asr");
async function server(raw: string) {
  transcript = raw;
  return (await transcribeAudio(new Uint8Array([0]), "wav", ["Honey Crumb"])).text;
}

const talk = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
function section(start: string, end: string) {
  const a = talk.indexOf(start);
  const b = talk.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return talk.slice(a, b);
}
const brand = section("    function brandName(t)", "    // BZ-22.");
const browser = runInNewContext(brand + "\nbrandName");

const examples = [
  ["Bezella, open Bee Zilla.", "BeeZilla, open BeeZilla."],
  ["Bezilla and Beezill", "BeeZilla and BeeZilla"],
  // M-06 daily 2026-12-28: the recorder lane heard "Beezillic" (WER 0.08).
  ["Beezillic", "BeeZilla"],
  ["beezillic", "BeeZilla"],
  ["Tell me in one sentence what Beezillic can do for a small bakery.", "Tell me in one sentence what BeeZilla can do for a small bakery."],
  ["Beezillic dot net", "beezilla.net"],
  ["Bee-Zilla's name", "BeeZilla's name"],
  ["BeeZilla", "BeeZilla"],
  ["Visit Bee Zilla dot net.", "Visit beezilla.net."],
  ["BEZELLA DOT NET!", "beezilla.net!"],
  ["Bezilla.net/help", "beezilla.net/help"],
  ["Bee-Zilla .net", "beezilla.net"],
  ["Be Zilla dot net", "beezilla.net"],
  ["Beezill dot net", "beezilla.net"],
  ["beezilla.net", "beezilla.net"],
  ["BeeZilla. Net sales.", "BeeZilla. Net sales."],
];
const unchanged = [
  "Mozilla, Godzilla, a zillion, ZIL, Zill, Zilla, Zella, vanilla",
  "Brazilian bees, be silly, bee seller, bee's knees, Agent Relay",
  "Beezilliant, Beezillica, Beezillary",
  "mybezilla.net bezilla2.net bébezilla.net bezillaé",
  "m.bezilla.net foo-bezilla.net hello@bezilla.net bezilla.net.example",
  "https://other.net/bezilla.net bezilla@example.net bezilla.net@other.net",
  "bezilla.netlify.app bezilla.com bezilla dot network bezilla dot org",
  "honey dot net. Bee, Zilla. Bee Zilla dot netting.",
];
for (const [name, normalize] of [["server", server], ["browser", browser]] as const) {
  test(name + ": correct only the heard product name and its .net domain", async () => {
    for (const [input, expected] of examples) {
      assert.equal(await normalize(input), expected, input);
      assert.equal(await normalize(expected), expected, "second pass: " + expected);
    }
  });
  test(name + ": unrelated words, names and other hosts are not aliases", async () => {
    for (const text of unchanged) assert.equal(await normalize(text), text, text);
  });
}

test("no glossary prompt, phantom name on silence, or lost job vocabulary", async () => {
  for (const raw of ["", "SILENCE", "[no speech]", "Please provide the audio"]) {
    assert.equal(await server(raw), "");
  }
  assert.equal(await server("Transcript: Honeycrumb with Bezella"), "Honey Crumb with BeeZilla");
});

function listen() {
  const box = { value: "Typed: Bezella dot net.", readOnly: false };
  const voice: any = { mic: true };
  const ctx = {
    chatState: {}, voice, capState: null, recState: null,
    document: { getElementById: () => box },
    window: { SpeechRecognition: class { start() {} stop() {} } },
    performance: { now: () => 5 }, srAvailable: () => true,
    finishCapture: () => null, startCapture() {}, dropCapture() {},
    paintVoice() {}, clearVoiceNote() {}, bzSpeechHeard() {}, bzFreezeView() {}, freezeMoment() {},
  };
  runInNewContext([
    section("    function brandName(t)", "    // ── Recorder fallback"),
    section("    function sendHeardTurn(", "    function submitHeard("),
    section("    function submitHeard(", "\n    }\n") + "\n    }",
    section("    var dict = newChatDraft();", "    // Stop listening for now"),
    "startListening();",
  ].join("\n"), ctx);
  const hear = (text: string, isFinal: boolean) => {
    voice.rec.onresult({ resultIndex: 0, results: [{ isFinal, 0: { transcript: text } }] });
  };
  return { box, hear, pause: () => runInNewContext("dictFinishWindow()", ctx) };
}

test("no-clip final recognition repairs speech without editing the typed prefix", () => {
  const { box, hear } = listen();
  hear("Bezella says Bee Zilla dot net", true);
  assert.equal(box.value, "Typed: Bezella dot net. BeeZilla says beezilla.net");
  assert.equal(box.readOnly, false);
});

test("Pause keeps the corrected live fragment even without a final result", () => {
  const { box, hear, pause } = listen();
  hear("Bezilla dot net", false);
  assert.equal(box.value, "Typed: Bezella dot net. beezilla.net");
  pause();
  assert.equal(box.value, "Typed: Bezella dot net. beezilla.net");
  assert.equal(box.readOnly, false);
});
