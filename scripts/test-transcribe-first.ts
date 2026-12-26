#!/usr/bin/env tsx
/**
 * A short clip somebody is waiting for is asked about twice at once, and the first answer counts (src/lib/buzzy/asr.ts).
 *
 *   npx tsx scripts/test-transcribe-first.ts
 *
 * No key and no network: the transcriber is made up, and answers when the check says so.
 */
import assert from "node:assert/strict";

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
await assert.rejects(words, /^Error: transcription failed \(503\): busy$/);
console.log("PASS one that fails is no failure, two that fail are one");

words = start(1);
asked[0]!("SILENCE");
assert.equal((await words).text, "", "nothing said is an answer too");
words = start(9);
assert.equal(asked.length, 1);
asked[0]!("A long story.");
assert.equal((await words).text, "A long story.");
console.log("PASS a long clip is asked about once");
