#!/usr/bin/env tsx
/**
 * A short clip somebody is waiting for is asked about twice at once, and the first answer counts (src/lib/buzzy/asr.ts).
 *
 *   npx tsx scripts/test-transcribe-first.ts
 *
 * No key and no network: the transcriber is made up, and answers when the check says so.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.BZ_CHAT_KEY = "synthetic";
process.env.BZ_CHAT_BASE_URL = "https://fixture.invalid";
const asked: Array<(text: string | null) => void> = [];
globalThis.fetch = (() => new Promise<Response>((ok) => {
  asked.push((text) => ok(text === null ? new Response("busy", { status: 503 }) : Response.json({ choices: [{ message: { content: text } }] })));
})) as typeof fetch;
const { transcribeFirst } = await import("../src/lib/buzzy/asr");
const clip = (seconds: number) => new Uint8Array(44 + seconds * 32_000);
const start = (seconds: number) => { asked.length = 0; return transcribeFirst(clip(seconds), "wav", ["Honey Crumb"]); };

let words = start(2);
assert.equal(asked.length, 2);
asked[1]!("honeycrumb, stop.");
assert.equal((await words).text, "Honey Crumb, stop.");
asked[0]!("too late");
console.log("PASS a short clip is asked about twice, and the first answer counts");

words = start(2);
asked[0]!(null); asked[1]!("Stop.");
assert.equal((await words).text, "Stop.");
words = start(2);
asked.forEach((answer) => answer(null));
// Dec 29 incident + #20315: the raw provider body never reaches the message —
// asr.ts classifies the failure into a person-facing sentence (a 503 is an
// outage: "not your side, try again in a moment"; the 402 spend-limit and 429
// busy sentences are asserted in test-provider-error-classify.ts).
await assert.rejects(
  words,
  /^Error: The transcription provider is having trouble right now — that's not your side\. Try again in a moment\.$/,
);
console.log("PASS one that fails is no failure, two that fail are one");

words = start(1);
asked[0]!("SILENCE");
assert.equal((await words).text, "", "nothing said is an answer too");
words = start(9);
assert.equal(asked.length, 1);
asked[0]!("A long story.");
assert.equal((await words).text, "A long story.");
console.log("PASS a long clip is asked about once");

// Where it is used: the clip somebody waits for, never the guesses in the middle of a word (?partial=1), which come several at a time.
const route = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
assert.match(route, /path === "\/api\/buzzy\/transcribe"[\s\S]{0,5000}const r = await \(partial \? transcribeAudio : transcribeFirst\)\(audio, format, vocab\);/);
console.log("PASS a guess is asked about once, the clip they wait for twice");
