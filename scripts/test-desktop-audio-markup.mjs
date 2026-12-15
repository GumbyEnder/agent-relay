import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as sanitizer from "../src/lib/buzzy/sanitizer.ts";

// Exercise the exact settled-reply boundary without creating or playing audio.
const source = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = source.indexOf("  let guardedReply = stripSlotMarkers(sanitizedReply);");
const end = source.indexOf("  let capabilityLieStripped", start);
assert.ok(start >= 0 && end > start);
const settle = new Function("sanitizedReply", "renderedAudio", "stripSlotMarkers", "stripAttachedAudioMarkup",
  source.slice(start, end) + "\nreturn guardedReply;");
const run = (text, audio) => settle(text, audio ? { url: "/fixture/audio.mp3" } : null, x => x, sanitizer.stripAttachedAudioMarkup);

for (const [name, text, audio, expected] of [
  ["keeps an explanation beside real audio", 'Here is your track. <audio src="/fixture/audio.mp3" controls></audio>', true, "Here is your track."],
  ["supplies a caption for an otherwise empty reply", '<audio controls><source src="/fixture/audio.mp3"></audio>', true, "Your track is attached below."],
  ["supports quoted angle brackets in attributes", 'Ready. <AUDIO title="a > b" src="/fixture/audio.mp3"></AUDIO>', true, "Ready."],
  ["keeps playback fallback text", '<audio controls>Playback is attached below.</audio>', true, "Playback is attached below."],
  ["leaves ordinary replies alone", '<audio src="/example.mp3"></audio>', false, '<audio src="/example.mp3"></audio>'],
  ["preserves fenced examples", '```html\n<audio controls></audio>\n```', true, '```html\n<audio controls></audio>\n```'],
  ["preserves inline examples", 'Use `<audio>` in HTML. <audio src="/fixture/audio.mp3"></audio>', true, 'Use `<audio>` in HTML.'],
  ["does not remove distinct tags", '<audio-track>sample</audio-track>', true, '<audio-track>sample</audio-track>'],
  ["does not rewrite escaped examples", '&lt;audio controls&gt;', true, '&lt;audio controls&gt;'],
]) test(name, () => assert.equal(run(text, audio), expected));
