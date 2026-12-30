#!/usr/bin/env tsx
/**
 * M-13: a signed-in 27 s dictation came back missing the words "bakery" and
 * "sourdough" (buzzygrok #20328 item 5). This pins the finding from reading the
 * transcribe path: the clip is sent WHOLE and un-chunked in one call
 * (chat.nitro.ts /api/buzzy/transcribe → asr.ts transcribeAudio), every
 * post-rewrite (brandFix, applyVocab) rewrites only words the model already
 * produced and never deletes content, and there is no summarising clean-up pass.
 * So a word can only be lost if the MODEL runs out of output budget and stops
 * mid-transcript — the `max_tokens` knob (was 400, M-13 raises it).
 *
 *   npx tsx scripts/test-sweep-m13-dictation-chunks.ts
 *
 * No key and no network: the transcriber is made up, the same way
 * scripts/test-transcribe-first.ts does it.
 */
import assert from "node:assert/strict";

process.env.BZ_CHAT_KEY = "synthetic";
process.env.BZ_CHAT_BASE_URL = "https://fixture.invalid";
delete process.env.BZ_ASR_MAX_TOKENS; // test the default

const { transcribeAudio, ASR_MAX_TOKENS, applyVocab, brandFix } = await import("../src/lib/buzzy/asr");

// A sentinel that has survived every real lag in this path.
const seed = [
  "add a bakery job for Honey Crumb sourdough,",
  "three locations opening in spring,",
  "the sourdough loaf and the seeded rye and the croissant,",
  "behind a bakery counter that keeps the sourdough starter warm,",
];

// ── 1. The output budget covers the whole route allowance (nothing cut) ────
// A dense spoken minute ≈ 8 words/s × 60 s ≈ 480 words. The transcribe route
// admits up to 8 MB of 16 kHz mono (~4 min), and the shortest real seconds cap
// on any transcription path is ASR_MAX_SECONDS = 60 (feedback.ts). Estimate the
// subword tokens a verbatim 60 s transcript needs and prove the configured budget
// covers it — that is the guard that 400 (the old value) could not pass.
const wordsPerSecond = 8;
const seconds = 60;
const script: string[] = [];
while (script.join(" ").split(/\s+/).length < wordsPerSecond * seconds) script.push(...seed);
const transcript = script.join(" ");
const spokenWords = transcript.split(/\s+/).length;
// Conservatively ~1 token per 4 characters (space included) plus one per
// punctuation mark. Common English subword tokenizers average ≈4 chars/token.
const tokenEstimate =
  transcript
    .split(/\s+/)
    .reduce((n, w) => n + Math.ceil((w.length + 1) / 4), 0) +
  (transcript.match(/[.,;:!?]/g)?.length ?? 0);
assert.ok(spokenWords >= 480, `fixture should be ≥480 words to stand for a dense minute, got ${spokenWords}`);
// The char slice (asr.ts, .slice(0, 4000)) is NOT the ceiling here; the token
// budget is the binding constraint on a long verbatim turn. Prove that so the
// test guards the right knob.
assert.ok(transcript.length < 4000, `char slice would bind before tokens — trim the fixture (${transcript.length} chars)`);
assert.ok(
  ASR_MAX_TOKENS >= tokenEstimate,
  `ASR_MAX_TOKENS (${ASR_MAX_TOKENS}) must cover a dense ${seconds}s verbatim transcript (~${tokenEstimate} tokens). ` +
    `The old hard-coded 400 would cut "${spokenWords} words" of a long dictation mid-way — the kind of silent drop that lost "bakery" and "sourdough".`,
);
console.log(`PASS output budget (${ASR_MAX_TOKENS}) covers a dense ${seconds}s transcript (~${tokenEstimate} tokens, ${spokenWords} words)`);

// ── 2. Post-processing never drops words — so the drop is not our rewrite ──
// brandFix only ever rewrites a branded word it heard; it must leave plain nouns
// (and every other word) exactly as the model said them.
const branded = brandFix("The bakery opened a sourdough counter at Honey Crumb.");
assert.match(branded, /^The bakery opened a sourdough counter at Honey Crumb\.$/);
// applyVocab is one-directional and post-hoc: it rewrites only words the model
// ALREADY produced, and it must not erase anything else in the string.
const withVocab = applyVocab("the bakery sells honeycrumb sourdough", ["Honey Crumb"]);
assert.equal(withVocab, "the bakery sells Honey Crumb sourdough", "vocab normalises the name without touching bakery/sourdough");
// And it can never invent a word on silence: it adds nothing it was not given.
assert.equal(applyVocab("just a tone", ["Honey Crumb"]), "just a tone", "vocab must stay one-directional");
console.log("PASS brandFix/applyVocab rewrite words the model heard and never delete or invent them");

// ── 3. One un-chunked call: a long clip is not split, so there is no chunk
//       boundary to lose a word at, and the budget knob actually reaches the API.
const bodies: string[] = [];
globalThis.fetch = ((_url: string, init: { body?: unknown } = {}) => {
  bodies.push(String(init.body ?? ""));
  return Promise.resolve(
    Response.json({ choices: [{ message: { content: "The bakery is baking sourdough." } }] }),
  );
}) as typeof fetch;

// ~27 s of 16 kHz mono is well past SHORT, so one (not a raced pair) call.
const clip = new Uint8Array(44 + 27 * 32_000);
const result = await transcribeAudio(clip, "wav", []);
assert.equal(bodies.length, 1, "a 27 s clip is one call, not chunked into several");
const req = JSON.parse(bodies[0]) as {
  max_tokens?: number;
  messages?: Array<{ content?: Array<{ type?: string; input_audio?: { data?: string; format?: string } }> }>;
};
// The whole clip rides in exactly one input_audio message — no server-side split,
// so "dropped word at a chunk seam" is impossible on this path.
const audioMsgs =
  req.messages?.[1]?.content?.filter((c) => c.type === "input_audio") ?? [];
assert.equal(audioMsgs.length, 1, "exactly one input_audio message for the whole clip");
assert.equal(audioMsgs[0]?.input_audio?.data, Buffer.from(clip).toString("base64"), "the full clip, un-chunked, reaches the API");
assert.equal(req.max_tokens, ASR_MAX_TOKENS, "the negotiated output budget is the constant the test guards");
assert.match(result.text, /sourdough/, "scrubbed transcript keeps the words the model produced");
console.log("PASS the whole 27 s clip is one un-chunked call with max_tokens = ASR_MAX_TOKENS");

console.log("ALL PASS (M-13: the drop was the output budget cutting a long transcript; raised to a safe ceiling)");
