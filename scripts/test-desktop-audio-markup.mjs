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

for (const [name, text, expected] of [
  ["unclosed fence", '```html\n<audio>\n  ', '```html\n<audio>\n  '],
  ["tilde fence", '~~~html\n<audio>\n~~~', '~~~html\n<audio>\n~~~'],
  ["long fence and info", '````html\n```\n<audio>\n```\n````', '````html\n```\n<audio>\n```\n````'],
  ["indented code", '    <audio>\n    <source>\n', '    <audio>\n    <source>\n'],
  ["double inline delimiter", 'Use ``<audio> ` example``.', 'Use ``<audio> ` example``.'],
  ["multiline fenced tag and CRLF", '```html\r\n<audio\r\n controls>\r\n```\r\n', '```html\r\n<audio\r\n controls>\r\n```\r\n'],
  ["trailing code whitespace", 'Intro\n\n```\ncode  \n```\n  ', 'Intro\n\n```\ncode  \n```\n  '],
  ["self closed player", 'Before <audio src="x" /> after', 'Before after'],
  ["loose source and track", 'Start <source src="x"> middle <track src="y"> end', 'Start middle end'],
  ["fallback markup", '<audio><source src="x"><span>Listen here</span><track src="y"></audio>', '<span>Listen here</span>'],
  ["multiline and spaced tags", 'Ready\n< audio\n title="a > b" >\n< source src="x" >\n</ audio >', 'Ready'],
  ["indented multiline attributes", "Ready\n<audio\n    src=\"x\"\n    controls>\n</audio>", "Ready"],
  ["player only", '<audio src="x" />', 'Your track is attached below.'],
  ["empty paragraph wrapper", 'Before\n\n<p><audio controls></audio></p>\n\nAfter', 'Before\n\nAfter'],
  ["empty figure wrapper", '<figure>\n<audio controls><source src="x"></audio>\n</figure>', 'Your track is attached below.'],
  ["unicode before code and player", "🎵 `<audio>` <audio src=\"x\" />", "🎵 `<audio>`"],
  ["preserves surrounding whitespace", '  Before  <audio></audio>  after  ', '  Before  after  '],
  ["indented source inside a player", 'Here you go.\n<audio controls>\n    <source src="x" type="audio/mpeg">\n</audio>', 'Here you go.'],
  ["indented player continuing a paragraph", 'Your song:\n    <audio src="x"></audio>', 'Your song:'],
  ["second tag on a line continues indented", 'Ready <audio controls><source\n    src="x">\n</audio>', 'Ready'],
  ["indented code after a blank line", 'Example:\n\n    <audio src="x"></audio>\n\nDone.', 'Example:\n\n    <audio src="x"></audio>\n\nDone.'],
  ["indented code after a fence", '```\na\n```\n    <audio src="x"></audio>', '```\na\n```\n    <audio src="x"></audio>'],
  ["indented code after a heading", '# Example\n    <audio src="x"></audio>', '# Example\n    <audio src="x"></audio>'],
]) test(`regression: ${name}`, () => assert.equal(run(text, true), expected));

for (const [name, text, expected] of [
  ["space then tab indentation", ' \t<audio src="/x"></audio>', ' \t<audio src="/x"></audio>'],
  ["code after thematic break", '---\n    <audio src="/x"></audio>', '---\n    <audio src="/x"></audio>'],
  ["code after setext heading", 'Title\n===\n    <audio src="/x"></audio>', 'Title\n===\n    <audio src="/x"></audio>'],
  ["code inside blockquote", '>     <audio src="/x"></audio>', '>     <audio src="/x"></audio>'],
  ["inline code cannot cross blank line", '`unclosed\n\n<audio src="/x"></audio> `', '`unclosed\n\n`'],
  ["escaped backticks", '\\`<audio src="/x"></audio>\\`', '\\`\\`'],
  ["backticks in player attribute", '<audio title="`x`" src="/x"></audio>', ''],
  ["invalid fence", '``` x` <audio src="/x"></audio>', '``` x`'],
  ["player text in another tag attribute", '<div title="<audio src=x>">Hello</div>', '<div title="<audio src=x>">Hello</div>'],
]) test(`review: ${name}`, () => assert.equal(sanitizer.stripAttachedAudioMarkup(text), expected));

test("review: long leading whitespace is processed quickly", () => {
  const text = 'Intro\n' + ' '.repeat(200_000) + 'a <audio src="x"></audio>';
  const start = performance.now();
  const result = sanitizer.stripAttachedAudioMarkup(text);
  const elapsed = performance.now() - start;
  assert.equal(result, 'Intro\n' + ' '.repeat(200_000) + 'a');
  assert.ok(elapsed < 1000, `took ${elapsed.toFixed(1)} ms`);
});

for (const [name, text, expected] of [
  ["inline code stops at heading", '`unclosed\n# Heading\nUse `<audio src="/x"></audio>` example.', '`unclosed\n# Heading\nUse `<audio src="/x"></audio>` example.'],
  ["inline code stops at fence", '`unclosed\n~~~\nexample\n~~~\nUse `<audio></audio>`', '`unclosed\n~~~\nexample\n~~~\nUse `<audio></audio>`'],
  ["inline code stops at thematic break", '`unclosed\n---\nUse `<audio></audio>`', '`unclosed\n---\nUse `<audio></audio>`'],
  ["inline code stops at blockquote", '`unclosed\n> quoted\nUse `<audio></audio>`', '`unclosed\n> quoted\nUse `<audio></audio>`'],
  ["inline tag state does not leak", 'Use `<audio ` inline.\n\n    <audio src="/x"></audio>', 'Use `<audio ` inline.\n\n    <audio src="/x"></audio>'],
  ["blank line resets tag state", 'Prose <audio\n\n    <audio src="/x"></audio>', 'Prose <audio\n\n    <audio src="/x"></audio>'],
  ["player line in paragraph", 'Before\n<audio></audio>\nAfter', 'Before\nAfter'],
  ["player line in CRLF paragraph", 'Before\r\n<audio></audio>\r\nAfter', 'Before\r\nAfter'],
  ["paragraph wrapper retains blank line", 'Before\n\n<p><audio controls></audio></p>\n\nAfter', 'Before\n\nAfter'],
  ["script content", '<script>var x = "<audio src=/x></audio>";</script>', '<script>var x = "<audio src=/x></audio>";</script>'],
  ["style content", '<style>/* <audio></audio> */</style>', '<style>/* <audio></audio> */</style>'],
  ["textarea content", '<textarea><audio></audio></textarea>', '<textarea><audio></audio></textarea>'],
  ["HTML comment", '<!-- <audio src="/x"></audio> -->', '<!-- <audio src="/x"></audio> -->'],
]) test(`round 3: ${name}`, () => assert.equal(sanitizer.stripAttachedAudioMarkup(text), expected));

test("round 3: unclosed tags are processed quickly", () => {
  const text = '<audio '.repeat(40_000);
  const start = performance.now();
  assert.equal(sanitizer.stripAttachedAudioMarkup(text), text);
  assert.ok(performance.now() - start < 1000, `took ${(performance.now() - start).toFixed(1)} ms`);
});

test("round 3: nested wrappers are processed quickly", () => {
  const text = 'Before' + '<p>'.repeat(8000) + '<audio></audio>' + '</p>'.repeat(8000) + 'After';
  const start = performance.now();
  const result = sanitizer.stripAttachedAudioMarkup(text);
  assert.ok(!result.includes('<audio>'));
  assert.ok(result.startsWith('Before') && result.endsWith('After'));
  assert.ok(performance.now() - start < 1000, `took ${(performance.now() - start).toFixed(1)} ms`);
});

for (const [name, text, expected] of [
  ["code block, player, text", '```\ncode\n```\n\n<audio src="song.mp3"></audio>\n\nDone.', '```\ncode\n```\n\nDone.'],
  ["indented code, player, text", 'Example:\n\n    code\n\n<audio src="x"></audio>\n\nDone.', 'Example:\n\n    code\n\nDone.'],
  ["player between two fences", '```\na\n```\n<audio></audio>\n```\nb\n```', '```\na\n```\n```\nb\n```'],
  ["next line keeps its indentation", 'Track ready!\n\n<audio controls src="song.mp3"></audio>\n\n  - First\n  - Second', 'Track ready!\n\n  - First\n  - Second'],
  ["next line keeps its indentation after one line break", 'Song!\n<audio src="song.mp3"></audio>\n  Hope you like it!', 'Song!\n  Hope you like it!'],
  ["wrapper with attributes", '<p align="center"><audio controls src="song.mp3"></audio></p>', 'Your track is attached below.'],
  ["figure with a class", 'Here it is:\n<figure class="audio-player"><audio controls><source src="x"></audio></figure>', 'Here it is:'],
  ["div wrapper over lines", '<div class="player">\n  <audio controls src="x"></audio>\n</div>\nEnjoy!', 'Enjoy!'],
  ["an empty pre is not a player wrapper", '<pre></pre> <audio src="x"></audio>', '<pre></pre>'],
]) test(`round 4: ${name}`, () => assert.equal(run(text, true), expected));

for (const [name, expected] of [
  [
    "quoted fence ends at the end of its quote",
    "> ```html\n> <audio src=\"example.wav\"></audio>\n\nTrack ready."
  ],
  [
    "an unquoted line cannot lazily continue a quoted fenced code block",
    "> ```html\n> <audio src=\"example.wav\"></audio>\nTrack ready."
  ],
  [
    "a quote marker cannot close a top-level fence",
    "```markdown\n> ```\n<audio src=\"example.wav\"></audio>\n```\n\nTrack ready."
  ],
  [
    "outdenting a nested quote ends its inner fence",
    "> > ```html\n> > <audio src=\"example.wav\"></audio>\n> Track ready."
  ],
  [
    "an extra quote marker cannot close a quoted fence",
    "> ```markdown\n> > ```\n> <audio src=\"example.wav\"></audio>\n> ```\n\nTrack ready."
  ],
  [
    "an explicit closer at the opening quote depth still closes the fence",
    "> ```html\n> <audio src=\"example.wav\"></audio>\n> ```\n\nTrack ready."
  ]
]) {
  test(`quote-container regression: ${name}`, () => {
    const text = expected + " <audio controls src=\"/fixture/audio.mp3\"></audio>";
    assert.equal(run(text, true), expected);
    assert.equal(run(text, false), text);
  });
}
