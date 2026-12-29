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
// Speed checks count CPU time, not wall time: a busy machine must not fail
// them, while a quadratic scan still takes whole seconds of CPU at these sizes.
const cpuMs = fn => {
  const before = process.cpuUsage();
  const result = fn();
  const used = process.cpuUsage(before);
  return [result, (used.user + used.system) / 1000];
};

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
  ["multiline tags", 'Ready\n<audio\n title="a > b" >\n<source src="x" >\n</audio >', 'Ready'],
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
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, 'Intro\n' + ' '.repeat(200_000) + 'a');
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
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
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, text);
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
});

test("round 3: nested wrappers are processed quickly", () => {
  const text = 'Before' + '<p>'.repeat(8000) + '<audio></audio>' + '</p>'.repeat(8000) + 'After';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  // Every level held only the player, so every level goes.
  assert.equal(result, 'BeforeAfter');
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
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

// The outside review of f0e10070 found two must-fixes. Every case below
// failed on f0e10070's single regular expression.
const PLAYER = ' <audio src="/fixture/audio.mp3"></audio>';
for (const [name, text, expected] of [
  // 1. Code examples lost protection: a fence "closed" by a line with text after
  //    the backticks, an unclosed fence, and inline code spanning two lines.
  ["a fence line with text after it does not close the fence", '```md\n``` inside\n<audio src="x.mp3"></audio>\n```\n\nTrack ready.' + PLAYER, '```md\n``` inside\n<audio src="x.mp3"></audio>\n```\n\nTrack ready.'],
  ["a tilde line with text after it does not close the fence", '~~~\n~~~ not a closer\n<audio controls></audio>\n~~~\n\nDone.' + PLAYER, '~~~\n~~~ not a closer\n<audio controls></audio>\n~~~\n\nDone.'],
  ["an unclosed fence keeps its example to the end", 'Example:\n```html\n<audio src="x.mp3"></audio>', 'Example:\n```html\n<audio src="x.mp3"></audio>'],
  ["an unclosed tilde fence keeps its example to the end", '~~~\n<audio src="x.mp3"></audio>', '~~~\n<audio src="x.mp3"></audio>'],
  ["inline code across two lines keeps its example", 'Use `<audio\ncontrols>` in HTML.' + PLAYER, 'Use `<audio\ncontrols>` in HTML.'],
  ["double-backtick code across two lines keeps its example", 'Write ``<audio\nsrc="a.mp3">`` to embed.' + PLAYER, 'Write ``<audio\nsrc="a.mp3">`` to embed.'],
  // 2. The duplicate player's <source> tag stayed visible next to fallback text.
  ["the review's own example", '<audio controls><source src=x>fallback</audio>', 'fallback'],
  ["source and fallback after a caption", 'Here it is. <audio controls><source src="x.mp3" type="audio/mpeg">Your browser cannot play this.</audio>', 'Here it is. Your browser cannot play this.'],
  // The fallback line keeps its own indentation, as it would after kept text.
  ["two sources and fallback on their own lines", '<audio controls>\n  <source src="a.ogg">\n  <source src="a.mp3">\n  Not supported.\n</audio>', '  Not supported.'],
]) test(`f0e10070 review: ${name}`, () => assert.equal(run(text, true), expected));

// Two scans were quadratic: pairing many backtick runs on one line, and a "<"
// followed by a long run of whitespace. Each took seconds at these sizes.
test("speed: a line with many backtick runs is processed quickly", () => {
  const text = '`a'.repeat(50_000) + ' <audio src="x"></audio>';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, '`a'.repeat(50_000));
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
});

for (const [name, gap] of [["spaces", " "], ["line breaks", "\n"]]) {
  test(`speed: "<" followed by a long run of ${name} is processed quickly`, () => {
    // "=" cannot start a tag name, so a backtracking pattern retries every split of the run.
    const text = 'Ready <' + gap.repeat(60_000) + '= <audio src="x"></audio>';
    const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
    assert.equal(result, 'Ready <' + gap.repeat(60_000) + '=');
    assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
  });
}

// The second outside review (of the scanner, 2026-12-21) found these.
for (const [name, text, expected] of [
  // A player tag longer than 2,000 characters was left whole, or half removed.
  ["a long self-closed player", '<audio src="' + 'x'.repeat(1990) + '" />', 'Your track is attached below.'],
  ["a long player with a data address", 'Song: <audio controls src="data:audio/mpeg;base64,' + 'A'.repeat(5000) + '"></audio>', 'Song:'],
  // A fence-like line inside an HTML comment or raw text is not a fence, so it
  // must not hide the player that follows.
  ["a fence line inside a comment", '<!--\n```\n-->\n<audio src="/x"></audio>', '<!--\n```\n-->'],
  ["a fence line inside a script", '<script>\n```\n</script>\n<audio src="/x"></audio>', '<script>\n```\n</script>'],
  ["a fence line inside a style", '<style>\n~~~\n</style>\n<audio src="/x"></audio>', '<style>\n~~~\n</style>'],
  ["a fence line inside a textarea", '<textarea>\n```\n</textarea>\n<audio src="/x"></audio>', '<textarea>\n```\n</textarea>'],
  ["a fence line inside a quoted comment", '> <!--\n> ```\n> -->\n> Track ready. <audio src="/x"></audio>', '> <!--\n> ```\n> -->\n> Track ready.'],
  // A list item ends the paragraph: a backtick before it cannot pair with one after it.
  ["a bullet item ends an unclosed code span", '`unclosed\n- item <audio src="/x"></audio>\n`', '`unclosed\n- item\n`'],
  ["a numbered item ends an unclosed code span", '`unclosed\n1. item <audio src="/x"></audio>\n`', '`unclosed\n1. item\n`'],
  ["code across a list item's own lines is kept", '- Use `<audio\n  controls>` in HTML.' + PLAYER, '- Use `<audio\n  controls>` in HTML.'],
  // Wrapper cleanup stopped after eight levels.
  ["nine nested wrappers", '<p>'.repeat(9) + '<audio></audio>' + '</p>'.repeat(9), 'Your track is attached below.'],
]) test(`second review: ${name}`, () => assert.equal(run(text, true), expected));

// Found while fixing those: quoted lines, headings and inline comments.
for (const [name, text, expected] of [
  ["code across two quoted lines is kept", '> Use `<audio\n> controls>` in HTML.' + PLAYER, '> Use `<audio\n> controls>` in HTML.'],
  ["a player across two quoted lines is removed", '> Here it is: <audio\n> controls src="x"></audio>\n> Enjoy!', '> Here it is:\n> Enjoy!'],
  ["a heading ends a tag", 'See <audio\n# Title\ncontrols> here.' + PLAYER, 'See <audio\n# Title\ncontrols> here.'],
  ["a heading ends a code span", '# Use `x\nmore <audio src="/x"></audio> `', '# Use `x\nmore `'],
  ["an unclosed inline comment ends with its paragraph", 'Note <!-- unclosed\n\n<audio src="/x"></audio>', 'Note <!-- unclosed'],
  ["a closed inline comment still keeps its example", 'Note <!-- <audio src="/x"></audio> --> done.' + PLAYER, 'Note <!-- <audio src="/x"></audio> --> done.'],
  // A player that filled a quoted line leaves no empty ">" line behind.
  ["a player alone on a quoted line takes its marker along", '> 🎵 Your song:\n> <audio controls src="/a.mp3"></audio>\n> Enjoy!', '> 🎵 Your song:\n> Enjoy!'],
  ["a loose source tag alone on a quoted line takes its marker along", '> <source src="a.mp3">\n> text', '> text'],
  ["a player alone on a nested quoted line takes its markers along", '> > a\n> > <audio src="/x"></audio>\n> > b', '> > a\n> > b'],
  ["a player at the start of a quoted line keeps the line", '> <audio src="/x"></audio> text', '> text'],
]) test(`containers: ${name}`, () => assert.equal(run(text, true), expected));

// Numbered lists: as in CommonMark, "2." ends a paragraph inside a list (or when
// it leaves a blockquote), and is ordinary text inside a paragraph.
for (const [name, text, expected] of [
  ["a second numbered item ends an unclosed code span", '1. Open `the player\n2. Listen <audio src="/x"></audio>\n3. Run `npm start`', '1. Open `the player\n2. Listen\n3. Run `npm start`'],
  ["a list starting at 2 ends a code span at each item", 'Steps:\n\n2. Open `the player\n3. Listen <audio src="/x"></audio>\n4. Run `npm start`', 'Steps:\n\n2. Open `the player\n3. Listen\n4. Run `npm start`'],
  ["a numbered item that leaves a quote ends the quote's code span", '> Use `x\n2. Listen <audio src="/x"></audio> `', '> Use `x\n2. Listen `'],
  ["a numbered item after a lazy line ends the code span", '1. Open `the player\nlazy line\n2. Listen <audio src="/x"></audio>\n3. `x`', '1. Open `the player\nlazy line\n2. Listen\n3. `x`'],
  ["a \"2.\" line inside a paragraph is text, so code across it is kept", 'Use `<audio\n2. controls>` in HTML.' + PLAYER, 'Use `<audio\n2. controls>` in HTML.'],
  ["after a list ends, \"2.\" is text again", '1. a\n\nUse `<audio\n2. controls>` here.' + PLAYER, '1. a\n\nUse `<audio\n2. controls>` here.'],
  ["a fence at the left edge ends the list", '1. a\n```\nc\n```\nText `<audio\n2. src=x>` z' + PLAYER, '1. a\n```\nc\n```\nText `<audio\n2. src=x>` z'],
  ["a typical song reply in a numbered list", '1. **Title:** Sunrise\n2. **Listen:** <audio controls src="/a.mp3"></audio>\n3. **Mood:** calm', '1. **Title:** Sunrise\n2. **Listen:**\n3. **Mood:** calm'],
]) test(`numbered lists: ${name}`, () => assert.equal(run(text, true), expected));

test("speed: backtick runs of every length, none closed, are processed quickly", () => {
  // Each run looked for its partner to the end of the paragraph: about n^1.5.
  // That took about 3.4 s of CPU on a developer machine; the current code
  // takes about 0.3 s there, but 1 to 1.3 s of CPU in CI (CPU time counts
  // every thread, the garbage collector's included), so 1 s was too tight.
  const runs = Array.from({ length: 1500 }, (_, i) => '`'.repeat(i + 1) + 'a').join('');
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(runs + ' <audio src="x"></audio>'));
  assert.equal(result, runs);
  assert.ok(ms < 2500, `took ${ms.toFixed(1)} ms of CPU`);
});

test("speed: many unclosed inline comments and scripts are processed quickly", () => {
  const text = 'x <!-- y <script> '.repeat(20_000) + '<audio src="x"></audio>';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, 'x <!-- y <script> '.repeat(20_000).trimEnd());
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
});

// Third outside review: list items are containers, as in CommonMark, so a fence
// or an HTML block can open on an item's own line, and an item's lines are
// indented to its text. The wrapper cleanup reads nothing inside kept text.
for (const [name, text, expected] of [
  ["a script block opened on a list item's line keeps its fence-like line", '- <script>\n  ```\n  </script>\n\n<audio src="/x"></audio>', '- <script>\n  ```\n  </script>'],
  ["a fence opened on a list item's line keeps its example", '- ```html\n  <audio controls></audio>\n  ```\n\nSong:' + PLAYER, '- ```html\n  <audio controls></audio>\n  ```\n\nSong:'],
  ["a fence in a nested list item keeps its example", '1. Add the player:\n   - In `index.html`:\n     ```html\n     <audio controls src="song.mp3"></audio>\n     ```\n\nHere:' + PLAYER, '1. Add the player:\n   - In `index.html`:\n     ```html\n     <audio controls src="song.mp3"></audio>\n     ```\n\nHere:'],
  ["a fence in a list item ends with the item", '- ```\n  code\nOutside <audio src="/x"></audio>', '- ```\n  code\nOutside'],
  ["an item's text indented four spaces is not code", '1. Listen:\n\n    <audio src="/x"></audio>\n\n2. Enjoy', '1. Listen:\n\n2. Enjoy'],
  ["code in an item is indented four past the item's text", '1. Example:\n\n       <audio controls></audio>\n\nDone.' + PLAYER, '1. Example:\n\n       <audio controls></audio>\n\nDone.'],
  ["a quote inside an item keeps code across its lines", '- > Use `<audio\n  > controls>` here.' + PLAYER, '- > Use `<audio\n  > controls>` here.'],
  ["an empty item cannot interrupt a paragraph", 'Text `a\n*\n<audio src="/x"></audio> `', 'Text `a\n*\n<audio src="/x"></audio> `'],
  ["a dash alone under text is a heading underline", 'Text `a\n-\n` <audio src="/x"></audio>', 'Text `a\n-\n`'],
  ["a comment does not hide a wrapper's start", '<!-- <p title="-->\n"><audio></audio></p>', '<!-- <p title="-->\n"></p>'],
  ["a script does not hide a wrapper's start", '<script>var x = \'<p title="\';</script>\n"><audio></audio></p>', '<script>var x = \'<p title="\';</script>\n"></p>'],
  ["an escaped wrapper is text", '\\<p><audio src="/x"></audio></p>', '\\<p></p>'],
  ["a reply's own control characters stay", 'A\x01B\0C<audio></audio>D', 'A\x01B\0CD'],
]) test(`third review: ${name}`, () => assert.equal(run(text, true), expected));

// Raw HTML blocks (CommonMark types 1-2, 6 and 7): no Markdown inside, so no
// fence, code span or escape there, and a player there is a real player.
for (const [name, text, expected] of [
  ["a fence-like line inside a div block is not a fence", '<div>\n```\n<audio src="/x"></audio>\n</div>', '<div>\n```\n</div>'],
  ["backticks inside a div block are text", '<div>\n`<audio src="/x"></audio>`\n</div>', '<div>\n``\n</div>'],
  ["a lone player tag opens a raw block", '<audio controls>\n```\n<source src="a.mp3">\n</audio>', '\u200b```'],
  ["a lone tag cannot interrupt a paragraph", 'Text\n<audio controls>\n```\n<source src="a.mp3">', 'Text\n```\n<source src="a.mp3">'],
  ["an HTML block ends at a blank line", '<div>\n<audio src="/x"></audio>\n\n```\n<audio controls></audio>\n```', '<div>\n\n```\n<audio controls></audio>\n```'],
  ["a comment line is raw HTML to its end", '<!-- note --> `<audio src="/x"></audio>`', '<!-- note --> ``'],
  ["a figure around a player goes with it", '<figure>\n  <audio controls src="x.mp3"></audio>\n</figure>\n\nEnjoy', 'Enjoy'],
]) test(`raw HTML blocks: ${name}`, () => assert.equal(run(text, true), expected));

test("speed: blank lines under a deeply nested list are processed quickly", () => {
  // Each blank line went through every open list item.
  const list = '- '.repeat(50_000) + 'a';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(list + '\n'.repeat(100_000) + '<audio src="x"></audio>'));
  assert.equal(result, list);
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
});

test("speed: a line indented into a very deep list after a removed block is processed quickly", () => {
  // Each list item the line could go on in read the whole indentation again.
  const depth = 50_000;
  const text = '- '.repeat(depth) + 'a\n' + ' '.repeat(2 * (depth - 1)) + '<div><audio></audio></div>\n' + ' '.repeat(2 * depth - 2) + 'x';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, '- '.repeat(depth) + 'a\n\n' + ' '.repeat(2 * depth - 2) + 'x');
  assert.ok(ms < 2500, `took ${ms.toFixed(1)} ms of CPU`);
});

test("speed: many list markers on one line are processed quickly", () => {
  // A thematic-break check after each marker rescanned the rest of the line.
  const markers = '- '.repeat(100_000) + 'a';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(markers + ' <audio src="x"></audio>'));
  assert.equal(result, markers);
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
});

test("speed: very deep wrappers around one player are processed quickly", () => {
  // Each emptied wrapper refilled everything inside it: quadratic in the depth.
  const text = 'Before' + '<p>'.repeat(200_000) + '<audio></audio>' + '</p>'.repeat(200_000) + 'After';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, 'BeforeAfter');
  assert.ok(ms < 2500, `took ${ms.toFixed(1)} ms of CPU`);
});

test("speed: a long unclosed tag name on its own line is processed quickly", () => {
  // A lone-tag check let the name and the attributes split it every way.
  const name = '<' + 'a'.repeat(100_000) + '!';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(name + '\n\n<audio src="x"></audio>'));
  assert.equal(result, name);
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
});

// Fourth review (DeepSeek, round 3): only ASCII spaces and tabs count as
// whitespace in Markdown and HTML syntax; quote markers are not wrapper
// content; a list item can begin with at most one blank line; tags follow
// CommonMark's grammar, so a wrapper is exactly <p>, <div>, ... and what only
// looks like a tag is text.
for (const [name, text, expected] of [
  ["no-break space after a closing fence", '```\ncode\n```\u00a0\n<audio src="/x"></audio>', '```\ncode\n```\u00a0\n<audio src="/x"></audio>'],
  ["line separator and text after a closing fence", '```\ncode\n```\u2028x\n<audio src="/x"></audio>', '```\ncode\n```\u2028x\n<audio src="/x"></audio>'],
  ["backtick after a line separator in a fence's info", '```a\u2028`\n<audio src="/x"></audio>\n```', '```a\u2028`\n```'],
  ["spaces and tabs after a closing fence still close it", '```\ncode\n``` \t\n\n<audio src="/x"></audio>', '```\ncode\n``` \t\n'],
  ["no-break space in a script end tag", '<script>\nvar x=1;\n</script\u00a0>\n<audio src="/x"></audio>', '<script>\nvar x=1;\n</script\u00a0>\n<audio src="/x"></audio>'],
  ["space after </ in a script end tag", '<script>\nvar x=1;\n</ script>\n<audio src="/x"></audio>', '<script>\nvar x=1;\n</ script>\n<audio src="/x"></audio>'],
  ["no-break space in a style end tag", '<style>\np{}\n</style\u00a0>\n<audio src="/x"></audio>', '<style>\np{}\n</style\u00a0>\n<audio src="/x"></audio>'],
  ["no-break space after < is text", 'Hi <\u00a0audio> there <audio src="/x"></audio>', 'Hi <\u00a0audio> there'],
  ["inline script closer with a no-break space does not close", 'Text <script>"<audio src=1>"</script\u00a0> more</script> <audio src="/x"></audio>', 'Text <script>"<audio src=1>"</script\u00a0> more</script>'],
  ["wrapper across quoted lines", '> <p>\n> <audio src="x"></audio>\n> </p>', 'Your track is attached below.'],
  ["quoted wrapper between paragraphs", 'Intro\n\n> <p>\n> <audio src="x"></audio>\n> </p>\n\nOutro', 'Intro\n\nOutro'],
  ["wrapper open tag across a quoted line", '> <p\n> class="x"><audio src="x"></audio></p>', 'Your track is attached below.'],
  ["quoted wrapper with text stays", '> <p>\n> Hello <audio src="x"></audio>\n> </p>', '> <p>\n> Hello\n> </p>'],
  ["empty item, blank line, then a fence outside the list", '-\n\n  ```\n<audio src="/x"></audio>\n  ```', '-\n\n  ```\n<audio src="/x"></audio>\n  ```'],
  ["empty item with a trailing space, blank line, paragraph", '- \n\n  foo <audio src="/x"></audio>', '- \n\n  foo'],
  ["empty item then a fence without a blank line", '-\n  ```\n  <audio src="/x"></audio>\n  ```', '-\n  ```\n  <audio src="/x"></audio>\n  ```'],
  ["item with text goes on over a blank line", '- a\n\n  ```\n  <audio src="/x"></audio>\n  ```', '- a\n\n  ```\n  <audio src="/x"></audio>\n  ```'],
  ["empty quoted item ends at a quoted blank line", '> -\n>\n>   ```\n> <audio src="/x"></audio>\n>   ```', '> -\n>\n>   ```\n> <audio src="/x"></audio>\n>   ```'],
  ["nested empty item ends, the outer item goes on", '- -\n\n  ```\n  <audio src="/x"></audio>\n  ```', '- -\n\n  ```\n  <audio src="/x"></audio>\n  ```'],
  ["custom element named like p", 'Intro <p-custom><audio src="x"></audio></p> Outro', 'Intro <p-custom></p> Outro'],
  ["custom element named like span", '<span-x><audio src="x"></audio></span-x>', '<span-x></span-x>'],
  ["real wrapper with attributes still goes", 'Intro <div class="a"><audio src="x"></audio></div> Outro', 'Intro Outro'],
  ["what only looks like a tag is text, so its backtick opens code", '<a x`y> <audio src=1>` <audio src="/x"></audio>', '<a x`y> <audio src=1>`'],
  ["a spaced < audio > in prose is text", 'Compare: video < audio > text. <audio src="/x"></audio>', 'Compare: video < audio > text.'],
  ["player with an unquoted address holding = still goes", 'Here: <audio controls src=https://x.test/a.mp3?v=1></audio>', 'Here:'],
  ["look-alike player holding a backtick stays", 'Use <audio title=a`b=c> then `x` <audio src="/x"></audio>', 'Use <audio title=a`b=c> then `x`'],
  ["tag across quoted lines", '> Ready <audio\n> controls\n> src="x"></audio>', '> Ready'],
  ["wrapper inside a comment is not a wrapper", '<!-- <p> --><audio src="x"></audio></p>', '<!-- <p> --></p>'],
  ["look-alike wrapper around a player goes too", '<p class=a=b><audio src="x"></audio></p>', 'Your track is attached below.'],
  ["in an HTML block a forgiving tag's quoted value is no player", '<div>\n<b x=a=b title="<audio src=x>"> <audio src="/x"></audio>\n</div>', '<div>\n<b x=a=b title="<audio src=x>">\n</div>'],
  ["in an HTML block a forgiving player goes, and its empty div", '<div>\n<audio src=a`b=c></audio>\n</div>', 'Your track is attached below.'],
]) test(`fourth review: ${name}`, () => assert.equal(run(text, true), expected));

test("speed: many attributes on a lone tag line are processed quickly", () => {
  const attributes = ' a=b'.repeat(50_000);
  const line = '<x' + attributes + ' !';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(line + '\n' + line + '>\n\n<audio src="x"></audio>'));
  assert.equal(result, line + '\n' + line + '>');
  assert.ok(ms < 1000, `took ${ms.toFixed(1)} ms of CPU`);
});

// Fifth review (DeepSeek, round 4): a tag is delimited the way the browser
// reads it (a quote opens a value only right after "="; a form feed ends a
// name), an unquoted value holds no control character, and inline raw text
// needs a whole opening tag.
for (const [name, text, expected] of [
  ["an apostrophe in an unquoted value opens no quote", "Here <audio title=don't controls> it's > world", "Here it's > world"],
  ["a single apostrophe in an unquoted value", "Here <audio title=it's controls></audio> now.", "Here now."],
  ["a double quote in an unquoted value", 'Here <audio title=a"b controls></audio> "x" > y', 'Here "x" > y'],
  ["a quoted value after = still holds a >", 'Here <audio title="a > b" src=x=y></audio> now', 'Here now'],
  ["a quoted value after = and spaces", "Here <audio title = 'a > b'></audio> now", 'Here now'],
  ["a form feed in an unquoted value makes no tag", "<span x=a\u000cb>\n```\n<audio controls></audio>\n```", "<span x=a\u000cb>\n```\n<audio controls></audio>\n```"],
  ["a control character in an unquoted value makes no tag", "<span x=a\u0001b>\n```\n<audio controls></audio>\n```", "<span x=a\u0001b>\n```\n<audio controls></audio>\n```"],
  ["an invalid script opener starts no raw text", '<script/foo> <audio src="/x"></audio> </script>', '<script/foo> </script>'],
  ["a forgiving script opener in an HTML block keeps its text", '<div>\n<script/foo>\n<audio src="/x"></audio>\n</script>\n</div>', '<div>\n<script/foo>\n<audio src="/x"></audio>\n</script>\n</div>'],
  ["a form feed after a player's name", 'Here <audio\u000ccontrols src="/x"></audio> now.', 'Here now.'],
  ["a form feed after a player's name in an HTML block", '<div>\n<audio\u000ccontrols src="/x"></audio>\n</div>', 'Your track is attached below.'],
]) test(`fifth review: ${name}`, () => assert.equal(run(text, true), expected));

test("speed: tags read at once through overlapping quoted values are processed quickly", () => {
  // Each "<x " starts a tag that ends up in step with the one before it, so
  // reading the tags one by one would read the rest of the reply each time.
  const tags = '<x ' + '="<x =\'"\''.repeat(100_000);
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(tags + '\n\n<audio src="x"></audio>'));
  assert.equal(result, tags);
  assert.ok(ms < 1500, `took ${ms.toFixed(1)} ms of CPU`);
});

// Sixth review (DeepSeek, round 5): a "=" before any attribute name starts a
// name, as in the browser (only a "=" after a name opens a value), a tag's
// name runs to where the browser ends it, and each tag's grammar check is
// read in one shared pass instead of once per tag.
for (const [name, text, expected] of [
  ["a = before any name opens no quote", 'Here <audio =" >z"> after', 'Here z"> after'],
  ["a = before any name opens no single quote", "Here <audio =' >z'> after", "Here z'> after"],
  ["a script block's opening tag ends at its first >", '<script =" ></script> <audio src="/x"></audio>', '<script =" ></script>'],
  ["a = right after a quoted value starts a name", 'Here <audio title="a"=" >z"> now', 'Here z"> now'],
  ["a = right after a / starts a name", 'Here <audio/=" >z"> now', 'Here z"> now'],
  ["a = after an unquoted value and a space starts a name", 'Here <audio src=x =" >z"> now', 'Here z"> now'],
  ["a = after a name and a space still opens a value", 'Here <audio title ="a > b"></audio> now', 'Here now'],
  ["an odd tag name in an HTML block is one tag", '<div>\n<audio.x title="<audio controls>">\n</div>', '<div>\n<audio.x title="<audio controls>">\n</div>'],
  ["an odd tag name in Markdown is text", 'Here <audio.x title="<audio controls>"> now', 'Here <audio.x title=""> now'],
]) test(`sixth review: ${name}`, () => assert.equal(run(text, true), expected));

test("speed: many tags that all end at one far > are checked quickly", () => {
  // Every "<x " here runs to the last ">"; checking each against the grammar
  // from its own start would read the rest of the reply again for each one.
  const tags = '<x ' + '="<x =\'"\''.repeat(100_000) + '>';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(tags + '\n\n<audio src="x"></audio>'));
  assert.equal(result, tags);
  assert.ok(ms < 1500, `took ${ms.toFixed(1)} ms of CPU`);
});

// Seventh review (DeepSeek, round 6): inside an HTML block an unclosed
// comment or raw text keeps the rest of the block, and before any kept text
// the next line keeps its indentation. Also CommonMark's other raw HTML: in
// Markdown a processing instruction, a declaration or a CDATA section is kept
// whole like a comment; in an HTML block the browser reads any other "<?",
// "<!" or "</" that starts no tag as a comment up to its first ">".
for (const [name, text, expected] of [
  ["an unclosed script on a later line of an HTML block", '<div>\n<script>\n<audio src="/x"></audio>\n</div>', '<div>\n<script>\n<audio src="/x"></audio>\n</div>'],
  ["an unclosed comment on a later line of an HTML block", '<div>\n<!-- <audio src="/x"></audio>\n</div>', '<div>\n<!-- <audio src="/x"></audio>\n</div>'],
  ["an unclosed style on a later line of an HTML block", '<div>\n<style>\n<audio src="/x"></audio>\n</div>', '<div>\n<style>\n<audio src="/x"></audio>\n</div>'],
  ["an unclosed textarea on a later line of an HTML block", '<div>\n<textarea>\n<audio src="/x"></audio>\n</div>', '<div>\n<textarea>\n<audio src="/x"></audio>\n</div>'],
  ["after the HTML block Markdown reads on", '<div>\n<!-- x\n</div>\n\n<audio src="/x"></audio>', '<div>\n<!-- x\n</div>'],
  ["the first kept line keeps its indentation", '<audio></audio>\n  Hello', '  Hello'],
  ["the first kept line keeps its indentation after a CRLF", '<audio></audio>\r\n  Hello', '  Hello'],
  ["but not so much that it would become code", '<audio></audio>\n    Hello', 'Hello'],
  ["a declaration keeps a tag-like text", 'Here <!x <audio src="/x">> now', 'Here <!x <audio src="/x">> now'],
  ["a processing instruction keeps it", 'Here <?x <audio src="/x"> ?> now', 'Here <?x <audio src="/x"> ?> now'],
  ["a CDATA section keeps it", 'Here <![CDATA[ <audio src="/x"> ]]> now', 'Here <![CDATA[ <audio src="/x"> ]]> now'],
  ["a processing instruction is raw HTML to its end", 'Here <?x > <audio controls></audio> ?> now', 'Here <?x > <audio controls></audio> ?> now'],
  ["an unclosed processing instruction is text", 'Here <?x <audio src="/x"> now', 'Here <?x now'],
  ["a declaration starts with a letter", 'Here <!1 <audio src="/x">> now', 'Here <!1 > now'],
  ["a processing instruction ends with its paragraph", 'Here <?x <audio src="/x">\n\n?> now', 'Here <?x\n\n?> now'],
  ["a bogus comment in an HTML block: <!", '<div>\n<!x <audio controls src="/x">\n</div>', '<div>\n<!x <audio controls src="/x">\n</div>'],
  ["a bogus comment in an HTML block: </", '<div>\n</ <audio controls src="/x">\n</div>', '<div>\n</ <audio controls src="/x">\n</div>'],
  ["a bogus comment in an HTML block: <?", '<div>\n<? <audio controls src="/x">\n</div>', '<div>\n<? <audio controls src="/x">\n</div>'],
  ["a player after a bogus comment is real", '<div>\n<!x> <audio controls src="/x"></audio>\n</div>', '<div>\n<!x>\n</div>'],
  ["a bogus comment ends at its first >", '<div>\n<!x\n<audio controls src="/x"></audio>\n</div>', '<div>\n<!x\n<audio controls src="/x">\n</div>'],
  ["</> starts no comment", '<div>\n</> <audio controls src="/x"></audio>\n</div>', '<div>\n</>\n</div>'],
  ["a declaration ends at a > that is no quote marker", '> Here <!x\n> <audio src="/x">> now', '> Here <!x\n> <audio src="/x">> now'],
]) test(`seventh review: ${name}`, () => assert.equal(run(text, true), expected));

// Eighth review (DeepSeek, round 7): an end tag ends raw text only when it
// closes inside its paragraph or HTML block (a blockquote marker is never its
// ">"); in an HTML block the browser also ends a comment at "--!>"; and a line
// that only went on with a paragraph, indented four columns or more, loses
// that indentation when it now starts the paragraph, after kept text too.
for (const [name, text, expected] of [
  ["a script end tag past its paragraph is no end tag", 'Text <script> x </script\n\n> <audio src="/x"></audio>', 'Text <script> x </script'],
  ["a style end tag past its paragraph is no end tag", 'Text <style> x </style\n\n> <audio src="/x"></audio>', 'Text <style> x </style'],
  ["a textarea end tag past its paragraph is no end tag", 'Text <textarea> x </textarea\n\n> <audio src="/x"></audio>', 'Text <textarea> x </textarea'],
  ["an end tag past its HTML block is no end tag", '<div>\n<script>\nx </script\n\n> <audio src="/x"></audio>', '<div>\n<script>\nx </script'],
  ["a script block runs on past blank lines, and so does its end tag", '<script>\nx </script\n\n> <audio src="/x"></audio>', '<script>\nx </script\n\n>'],
  ["a blockquote marker is never an end tag's >, so this script has none", '> a <script> <audio src="/x"></audio> </script\n> b', '> a <script> </script\n> b'],
  ["in quoted lines of an HTML block an end tag reads through the markers", '> <div>\n> <script>\n> <audio src="/x">\n> </script\n> >\n> <audio src="/y"></audio>\n> </div>', '> <div>\n> <script>\n> <audio src="/x">\n> </script\n> >\n> </div>'],
  ['a "/" before an end tag\'s ">" is fine', 'Here <script> <audio src="/x"> </script/> now', 'Here <script> <audio src="/x"> </script/> now'],
  ["in an HTML block a comment ends at --!>", '<div>\n<!-- x --!> <audio controls src="/x"></audio>\n</div>', '<div>\n<!-- x --!>\n</div>'],
  ["so does a comment that opens the block", '<!-- x --!> <audio controls src="/x"></audio>\n-->', '<!-- x --!>\n-->'],
  ["but not the --!> of <!--!>", '<div>\n<!--!> <audio controls src="/x"></audio>\n</div>', '<div>\n<!--!> <audio controls src="/x"></audio>\n</div>'],
  ["nor the --!> of <!---!>", '<div>\n<!---!> <audio controls src="/x"></audio>\n</div>', '<div>\n<!---!> <audio controls src="/x"></audio>\n</div>'],
  ["<!----!> is a whole comment", '<div>\n<!----!> <audio controls src="/x"></audio>\n</div>', '<div>\n<!----!>\n</div>'],
  ["<!--> is a whole comment", '<div>\n<!--> <audio controls src="/x"></audio>\n</div>', '<div>\n<!-->\n</div>'],
  ["in Markdown only --> ends a comment", 'Here <!-- x --!> <audio src="/x"> --> now', 'Here <!-- x --!> <audio src="/x"> --> now'],
  ["an indented line that now starts its paragraph is not code", 'Intro\n\n<audio></audio>\n    Hello', 'Intro\n\nHello'],
  ["in a list item it keeps the item's own indentation", '- a\n\n  <audio></audio>\n      Hello', '- a\n\n  Hello'],
  ["in a blockquote", '> <audio></audio>\n>     Hello', '> Hello'],
  ["after a heading", '# Title\n<audio></audio>\n    Hello', '# Title\nHello'],
  // (Since round 12 the line keeps its indentation: after the item's zero-width
  // space it goes on with that paragraph, as it did in the reply.)
  ["after a bare list marker", '- <audio></audio>\n      Hello', '- \u200b\n      Hello'],
  ["indented with tabs", '<audio></audio>\n\t\tHello', 'Hello'],
  ["after kept text of its paragraph it goes on with it", 'Intro\n<audio></audio>\n    Hello', 'Intro\n    Hello'],
  ["only the first kept line starts the paragraph", 'Intro\n\n<audio></audio>\n    Hello\n    again', 'Intro\n\nHello\n    again'],
  ["a removed indented line passes that on", '<audio></audio>\n    <audio></audio>\n    Hello', 'Hello'],
  ["indented code after a blank line stays code", 'Intro\n\n<audio></audio>\n\n    code', 'Intro\n\n    code'],
  // Text that would open another block keeps its indentation instead: only
  // an escape could keep it paragraph text, and a fence would take in the
  // rest of the reply.
  ["an indented fence-like line does not open a fence", '<audio></audio>\n    ```\n    x\n\nafter', '\u200b```\n    x\n\nafter'],
  ["an indented heading-like line does not become a heading", 'Intro\n\n<audio></audio>\n    # x', 'Intro\n\n\u200b# x'],
  ["an indented item-like line does not become a list", 'Intro\n\n<audio></audio>\n    - x', 'Intro\n\n\u200b- x'],
  ["an indented quote-like line does not become a blockquote", 'Intro\n\n<audio></audio>\n    > x', 'Intro\n\n\u200b> x'],
  ["an indented tag line does not become an HTML block", 'Intro\n\n<audio></audio>\n    <div>', 'Intro\n\n\u200b<div>'],
]) test(`eighth review: ${name}`, () => assert.equal(run(text, true), expected));

// Ninth review (DeepSeek, round 8): removing markup must not turn paragraph
// text into another block. A line that only went on with a paragraph, and
// would now open a block, starts with a zero-width space instead (round 9
// found that joining it to the line above could complete a tag or a rule
// there); a line indented four columns or more keeps that indentation after
// kept text, and loses it where it now starts the paragraph.
for (const [name, text, expected] of [
  ["a removed wrapper leaves a fence-like line indented", 'Intro\n\n<audio></audio>\n    <div><audio src="/x"></audio></div>```\nafter', 'Intro\n\n\u200b```\nafter'],
  ["a removed player leaves a fence-like line indented", 'Intro\n\n<audio></audio>\n    <audio src="/x"></audio>```\nafter', 'Intro\n\n\u200b```\nafter'],
  ["a removed player leaves a heading-like line indented", 'Intro\n\n<audio></audio>\n    <audio></audio># x', 'Intro\n\n\u200b# x'],
  ["after kept text a heading-like line stays text", 'Text\n<audio></audio># x', 'Text\n\u200b# x'],
  ["after kept text a setext underline stays text", 'Text\n<audio></audio>===', 'Text\n\u200b==='],
  ["markup inside a rule-like line", 'Text\n-<audio></audio>--', 'Text\n\u200b---'],
  ["markup inside an item-like line", 'Text\n-<audio></audio> x', 'Text\n\u200b- x'],
  ["markup inside a numbered item-like line", 'Text\n1<audio></audio>. x', 'Text\n\u200b1. x'],
  ["a 2. cannot interrupt a paragraph, so it stays on its line", 'Text\n2<audio></audio>. x', 'Text\n2. x'],
  ["a quote-like line in a blockquote", '> Text\n> <audio></audio>> x', '> Text\n> \u200b> x'],
  ["a lazy line", '> Text\n<audio></audio># x', '> Text\n\u200b# x'],
  ["a lazy setext-like line stays (it cannot be an underline)", '> Text\n<audio></audio>===', '> Text\n==='],
  ["in a list item", '- Text\n  <audio></audio># x', '- Text\n  \u200b# x'],
  ["an indented line keeps its indentation instead", 'Text\n    <audio></audio># x', 'Text\n    # x'],
  ["a fence-like line opens nothing", 'Text\n<audio></audio>```\nmore', 'Text\n\u200b```\nmore'],
  ["line after line", 'Text\n<audio></audio># a\n<audio></audio># b', 'Text\n\u200b# a\n\u200b# b'],
  ["over a removed line", '> Text\n> <audio></audio>\n> <audio></audio># x', '> Text\n> \u200b# x'],
  ["an HTML-block-like line", 'Text\n<<audio></audio>div>', 'Text\n<\u200bdiv>'],
  ["plain text keeps its own line", 'Text\n<audio></audio>Hello', 'Text\nHello'],
]) test(`ninth review: ${name}`, () => assert.equal(run(text, true), expected));

// Tenth review (DeepSeek, round 9): what a removal leaves must read as it
// did beside the player. Joining a line to the one above could finish a tag
// or a rule there, and the two sides of a removal could meet as a tag, a
// comment, a code span or a block. A zero-width space (U+200B) keeps them
// apart where they would; a line that held only removed markup and broke off
// a paragraph leaves a blank line; an HTML block that lost its opening tag is
// read again as the Markdown it now is.
const tenthReview = [
  ["a tag cut by a player on the next line stays text", '<audio src="/x"\n<audio></audio>>', '<\u200baudio src="/x"\n\u200b>'],
  ["a tag over a removed line opens no HTML block", '<b\n<audio></audio>>\n```\n<audio src="/y"></audio>\n```', '<\u200bb\n\u200b>\n```\n<audio src="/y"></audio>\n```'],
  ["a line left as *** stays text", '**\n<audio></audio>***', '**\n\u200b***'],
  ["a removal cannot finish a player's <", '<<audio></audio>audio src=x>', '<\u200baudio src=x>'],
  ["a removal cannot finish a player's name", '<au<audio></audio>dio src=x>', '<\u200baudio src=x>'],
  ["a removal cannot finish a player's attributes", '<audio src="/x" <audio></audio>title=y>', '<\u200baudio src="/x" title=y>'],
  ["a removal cannot finish a player's end", '<audio src="/x"<audio></audio>>', '<\u200baudio src="/x">'],
  ["a removal cannot finish a player over a line end", '<audio\n<audio></audio>src="/x">', '<\u200baudio\nsrc="/x">'],
  ["a removal cannot make an end tag", '</<audio></audio>audio>', '<\u200b/audio>'],
  ["a rule after a line that went on", 'Text\n_ _\n<audio></audio>___', 'Text\n_ _\n\u200b___'],
  ["a heading after an empty item that went on", 'Text\n1.\n<audio></audio># x', 'Text\n1.\n\u200b# x'],
  ["backticks a removal brings together do not merge", '``<audio></audio>` <audio src=y> `', '``\u200b` <audio src=y> `'],
  ["two code spans stay two", '`x`<audio></audio>`y`', '`x`\u200b`y`'],
  ["a fence-like start of a paragraph stays text", '<audio></audio>```\nx\n```', '\u200b```\nx\n```'],
  ["an HTML-block-like start of a paragraph stays text", '<audio></audio><div>\n```\n<audio src=y></audio>\n```', '\u200b<div>\n```\n<audio src=y></audio>\n```'],
  ["a lone tag that now starts the paragraph stays text", '<audio></audio>\n<b>\n```\n<audio src=y></audio>\n```', '\u200b<b>\n```\n<audio src=y></audio>\n```'],
  ["lines of an HTML block that lost its opening tag are Markdown", '<audio controls>\n```\n<b>hi</b>\n\n```\n<audio src=y></audio>\n```', '\u200b```\n<b>hi</b>\n\n```\n<audio src=y></audio>\n```'],
  ["a player that only a browser's bogus comment hid goes with the block", '<div><audio></audio></div>\n</ <audio controls src="/x">', '</'],
  ["a player after <!1 goes with the block", '<div><audio></audio></div>\n<!1 <audio controls src="/x">>', '<!1 >'],
  ["an emptied block that broke off a paragraph leaves a blank line", 'Text\n<div><audio></audio></div>\nmore', 'Text\n\nmore'],
  ["what a block's first line keeps stays apart from the paragraph before it: no tag", 'Text <audio x\n<div><audio></audio></div> y>', 'Text <audio x\n\ny>'],
  ["what a block's first line keeps stays apart from the paragraph before it: no underline", 'Text\n<div><audio></audio></div>-- ', 'Text\n\n-- '],
  ["an underline under removed text goes", '<audio></audio>\n===', 'Your track is attached below.'],
  ["a --- underline under removed text goes", 'Intro\n\n<audio></audio>\n---\nmore', 'Intro\n\nmore'],
  ["an item that held only a player goes with its marker", 'Text\n- <audio></audio>', 'Text'],
  ["a rule after such an item stays a rule", 'Text\n- <audio></audio>\n---', 'Text\n\n---'],
  ["an item with more keeps its marker", '- <audio></audio>\n  Hello', '- \u200b\n  Hello'],
  ["an item with a lazy line keeps its marker", '- <audio></audio>\nfoo', '- \u200b\nfoo'],
  ["a nested item with more keeps both markers", '- - <audio></audio>\n    x', '- - \u200b\n    x'],
  ["an item with more after a paragraph is no underline", 'Text\n- <audio></audio>\n    Hello', 'Text\n- \u200b\n    Hello'],
  ["markers and text that would make a rule", '* * <audio></audio>*', '* * \u200b*'],
  ["markers alone go", '- - - <audio></audio>', 'Your track is attached below.'],
  ["an item between items goes", '- A\n- <audio></audio>\n- C', '- A\n- C'],
  ["an emptied item with more in a quote", '> a\n> - <audio></audio>\n> more', '> a\n> - \u200b\n> more'],
  // (Since round 12 the quote line stays, with a zero-width space, and the
  // lazy line stays in the blockquote, as it was.)
  ["a quote line that broke off a paragraph keeps its lazy line apart from it", 'Text\n> <audio></audio>\nfoo', 'Text\n> \u200b\nfoo'],
  ["so a lazy === stays text", 'Text\n> <audio></audio>\n===', 'Text\n> \u200b\n==='],
  ["so code spans keep their pairs", 'a `\n> <audio></audio>\n> b ` <audio src=y> `', 'a `\n\n> b ` <audio src=y> `'],
  ["an entity cannot form", '&am<audio></audio>p;', '&am\u200bp;'],
  ["a comment cannot close", 'Note <!-- a -<audio></audio>-> `x` <audio src=y>', 'Note <\u200b!-- a --> `x`'],
  ["a processing instruction cannot close", 'Note <? a ?<audio></audio>> b', 'Note <\u200b? a ?> b'],
  ["CDATA cannot close", 'Note <![CDATA[ a ]<audio></audio>]> b', 'Note <\u200b![CDATA[ a ]]> b'],
  ["a comment cannot open", '<!<audio></audio>-- x --> <audio src=y>', '<\u200b!-- x -->'],
  ["a < before a far removal it cannot reach stays plain", 'a <b> and <i x=`y`> then <audio></audio> end', 'a <b> and <i x=`y`> then end'],
  ["an unclosed comment with no closer formed stays plain", 'x <!-- y <script> <audio src="x"></audio>', 'x <!-- y <script>'],
];
for (const [name, text, expected] of tenthReview) {
  test(`tenth review: ${name}`, () => assert.equal(run(text, true), expected));
}
test("tenth review: a second pass finds nothing more in any of those", () => {
  for (const [, text] of tenthReview) {
    const once = sanitizer.stripAttachedAudioMarkup(text);
    assert.equal(sanitizer.stripAttachedAudioMarkup(once), once, JSON.stringify(text));
  }
});
// Eleventh review (DeepSeek, round 10): an HTML block whose opening line
// loses what opened it is read again from the start as the paragraph it now
// is, so Markdown decides what is code there before anything is removed (no
// longer read back from the output). A list item goes with its marker when
// none of its lines keeps text. Such a paragraph stays apart from text before
// and after it that would otherwise run into it: a blank line, holding the
// blockquote markers of the text before it so no blockquote splits in two.
const eleventhReview = [
  ["a player in a code span on a line of such a block stays code", '<audio controls>\nUse `<audio src="/x"></audio>` example.', 'Use `<audio src="/x"></audio>` example.'],
  ["so does one after a paragraph the block broke off", 'Intro\n<div><audio></audio></div>\n`<audio></audio>`', 'Intro\n\n`<audio></audio>`'],
  ["so does one after a wrapper that opened the block", '<div>\n<audio></audio>\n</div>\n`<audio></audio>`', '`<audio></audio>`'],
  ["an escaped < on such a line stays text", '<div><audio></audio></div>\n\\<audio src=x>', '\\<audio src=x>'],
  ["a comment only the browser ends hides no player there", '<div><audio></audio></div>\n<!-- <audio src=x> --!> y', '\u200b<!-- --!> y'],
  ["a deep line that starts such a paragraph is no code: its player goes", '<div><audio></audio></div>\n    <audio src="/x"></audio>', 'Your track is attached below.'],
  ["and its text stays, unindented", '<div><audio></audio></div>\n    x <audio src="/x"></audio>', 'x'],
  ["an item whose lines held only players goes with its marker", '- <audio></audio>\n  <audio></audio>', 'Your track is attached below.'],
  ["also with a wrapper on its later line", '- <audio></audio>\n  <p><audio></audio></p>', 'Your track is attached below.'],
  ["also with quotes in it", '- > <audio></audio>\n  > <audio></audio>', 'Your track is attached below.'],
  ["also with an item in it", '- <audio></audio>\n  - <audio></audio>', 'Your track is attached below.'],
  ["also over a blank line", '1. <audio></audio>\n\n   <audio></audio>', 'Your track is attached below.'],
  ["such a paragraph in a quote stays apart from a lazy line after it", '> <div><audio></audio></div>x\nlazy', '> x\n>\nlazy'],
  ["also when its text is on its second line", '> <div><audio></audio></div>\n> text\nlazy', '> text\n>\nlazy'],
  ["and from text after an emptied line", '> <div><audio></audio></div>x\n<audio></audio>\nlazy', '> x\n>\nlazy'],
  ["and from indented code after it", '> <div><audio></audio></div>x\n    code <audio></audio>', '> x\n>\n    code <audio></audio>'],
  ["and from a lone tag after it", '> <div><audio></audio></div>x\n<span>', '> x\n>\n<span>'],
  ["and from the paragraph before it, in one quote", '> text\n> <div><audio></audio></div>x', '> text\n>\n> x'],
  ["and from a quoted paragraph before it", '> text\n<div><audio></audio></div>x', '> text\n>\nx'],
  ["inside nested quotes", '> > <div><audio></audio></div>x\n> y', '> > x\n> >\n> y'],
  ["inside a quote in a list item", '- > <div><audio></audio></div>x\n  y', '- > x\n  >\n  y'],
  ["inside a nested item (the list loosens)", '- a\n  - <div><audio></audio></div>x\n  y', '- a\n  - x\n\n  y'],
  ["with Windows line ends", '> <div><audio></audio></div>x\r\nlazy', '> x\r\n>\r\nlazy'],
  ["so code spans do not pair across it", '> a`\n> <div><audio></audio></div>x\n`<audio src=y>`', '> a`\n>\n> x\n>\n`<audio src=y>`'],
  ["but not from a new item: the list stays tight", '- <div><audio></audio></div>x\n- y', '- x\n- y'],
  ["nor from a heading", '> <div><audio></audio></div>x\n# h', '> x\n# h'],
  ["two such blocks, in and after an item, stay apart", '- <track src=t>```\n<audio src=c3>\n```', '- \u200b```\n\n\u200b```'],
  ["an emptied line before such a paragraph still breaks off the one above", '`a\n> <audio></audio>\n<div><audio></audio></div>x `', '`a\n\nx `'],
  ["an emptied block in a quote still breaks off a lazy line", '> a\n> <div><audio></audio></div>\nb', '> a\n\nb'],
  ["an emptied quote line keeps two backticks apart", '`<audio></audio>\n> <audio controls>\n`', '`\n\n`'],
  ["a removal at a line's start never indents it into code", 'x\n\n<audio></audio>\n    <audio></audio>    more', 'x\n\nmore'],
  ["nor after a code block", '```\nc\n```\n<audio></audio>    text', '```\nc\n```\ntext'],
];
for (const [name, text, expected] of eleventhReview) {
  test(`eleventh review: ${name}`, () => assert.equal(run(text, true), expected));
}
test("eleventh review: a second pass finds nothing more in any of those", () => {
  for (const [, text] of eleventhReview) {
    const once = sanitizer.stripAttachedAudioMarkup(text);
    assert.equal(sanitizer.stripAttachedAudioMarkup(once), once, JSON.stringify(text));
  }
});
test("speed: many HTML blocks read as paragraphs and kept apart are processed quickly", () => {
  const text = '> <div><audio></audio></div>x\nlazy\n'.repeat(20_000);
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, '> x\n>\nlazy\n'.repeat(20_000));
  assert.ok(ms < 2500, `took ${ms.toFixed(1)} ms of CPU`);
});
test("speed: a blank line in very deep blockquotes is processed quickly", () => {
  const text = '> '.repeat(200_000) + 'text\n<div><audio></audio></div>x';
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, '> '.repeat(200_000) + 'text\n' + '> '.repeat(200_000).trimEnd() + '\nx');
  assert.ok(ms < 1500, `took ${ms.toFixed(1)} ms of CPU`);
});

// A line that held only player markup and left containers of the text before
// it (a blockquote, a list item) goes; the line after it must not go on in
// them where it did not (found by our own random checks). A blockquote stays
// closed at a blank line in the containers the line stayed in, a list item at
// a line of its own outside it (a zero-width space), with a blank line before
// it where a paragraph would take it in, and one after it.
const leftContainers = [
  ["a list item line that left a quote: the next quote stays apart, its code span with it", '> a `\n- <audio></audio>\n> b ` <audio src=y> `', '> a `\n\n> b ` <audio src=y> `'],
  ["a list item line that left a quote: the quotes stay two", '> a\n- <audio></audio>\n> b', '> a\n\n> b'],
  ["a list item line that left an inner quote: a blank line in the outer one", '> > a\n> - <audio></audio>\n> > b', '> > a\n>\n> > b'],
  ["a list item line that left a quote's HTML block: the next quote's code span stays code", '> <span>\n- <audio></audio>\n> `<audio src=c></audio>`', '> <span>\n\n> `<audio src=c></audio>`'],
  ["a list item line that left a quote's fence: the next quote is no code", '> ```\n> <audio src=c>\n- <audio></audio>\n> x <audio></audio>', '> ```\n> <audio src=c>\n\n> x'],
  ["a list item line that left a quote's comment block", '> <!-- x\n1. <audio controls>\n> `<audio src=c1></audio>`', '> <!-- x\n\n> `<audio src=c1></audio>`'],
  ["a line that left a list item: indented code after it stays code", '- a\n<div><audio></audio></div>\n\n    code <audio></audio>', '- a\n\n\u200b\n\n    code <audio></audio>'],
  ["a line that left a list item: a fence after it stays out of the item", '- a\n<div><audio></audio></div>\n\n  ```\n<audio src=c3>\n```\n', '- a\n\n\u200b\n\n  ```\n<audio src=c3>\n```\n'],
  ["a quote line that left a list item: indented code after it stays code", '1. <span>\n><div><audio></audio></div>\n    <audio src=c2></audio><</span>\n', '1. <span>\n\u200b\n\n    <audio src=c2></audio><</span>\n'],
  ["a quote line that left a list item's HTML block: a lazy code span stays code", '- <span>\n> <audio></audio>\n  `<audio src=c></audio>`', '- <span>\n> \u200b\n  `<audio src=c></audio>`'],
  ["a line that left a list item inside a quote: code after it stays code", '> - a\n> <div><audio></audio></div>\n>\n>     code <audio></audio>', '> - a\n>\n> \u200b\n>\n>\n>     code <audio></audio>'],
  ["a player paragraph that left a list item: the text after it stays out of the item", '1. Verse\n\n<audio controls src="a.mp3"></audio>\n\n   More', '1. Verse\n\n\u200b\n\n   More'],
  ["with Windows line ends", '> a\r\n- <audio></audio>\r\n> b', '> a\r\n\r\n> b'],
  ["a lazy player line leaves nothing", '> a\n<audio controls>\n> b', '> a\n> b'],
  ["nothing added when the text after does not go on in the item", '- a\n\n<audio controls src="a.mp3"></audio>\n\nMore', '- a\n\nMore'],
  ["nor when the line left no container", 'Text\n- <audio></audio>\n> b', 'Text\n> b'],
];
for (const [name, text, expected] of leftContainers) {
  test(`left containers: ${name}`, () => assert.equal(run(text, true), expected));
}
test("left containers: a second pass finds nothing more in any of those", () => {
  for (const [, text] of leftContainers) {
    const once = sanitizer.stripAttachedAudioMarkup(text);
    assert.equal(sanitizer.stripAttachedAudioMarkup(once), once, JSON.stringify(text));
  }
});
test("speed: many lines that left deep blockquotes are processed quickly", () => {
  const text = ('> '.repeat(500) + 'a\n' + '> '.repeat(499) + '- <audio></audio>\n' + '> '.repeat(500) + 'b\n').repeat(400);
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, ('> '.repeat(500) + 'a\n' + '> '.repeat(499).trimEnd() + '\n' + '> '.repeat(500) + 'b\n').repeat(400));
  assert.ok(ms < 2500, `took ${ms.toFixed(1)} ms of CPU`);
});
test("speed: many lines that left deep list items are processed quickly", () => {
  const text = ('- '.repeat(300) + 'a\n' + ' '.repeat(598) + '> <audio></audio>\n' + ' '.repeat(600) + 'b\n').repeat(400);
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, ('- '.repeat(300) + 'a\n' + ' '.repeat(598) + '> \u200b\n' + ' '.repeat(600) + 'b\n').repeat(400));
  assert.ok(ms < 2500, `took ${ms.toFixed(1)} ms of CPU`);
});

// More from our own random checks of replies that mix blockquotes and list
// items with player lines. A removed line that an HTML block read as a
// paragraph ended at keeps the next line apart from that paragraph, as one
// that broke off a paragraph does; no blank line is added before a line that
// is blank anyway; a blank line left in a list item the removed line left
// must not go into a fence or a raw HTML block open there; after code a line
// keeps its own indentation before a removal (it keeps the line in its list
// item: our last change lost it); a blockquote's player line keeps its
// markers, with a zero-width space, when the paragraph goes on lazily after
// it (else that text would leave the blockquote); so does a list item's first
// line after an empty marker line, when the item keeps more (an empty item
// ends at a blank line), kept apart from code that its HTML block ended at,
// and a list item's player line when the paragraph goes on lazily after it;
// and a line of "=" or "-" after such a zero-width space stays text (it would
// make that space a heading).
const ownChecks = [
  ["a removed line after a former HTML block in quotes: indented code after it stays code", '>><p><audio></audio></p>x\n><audio controls>\n\t<audio src=c></audio>', '>>x\n\n\t<audio src=c></audio>'],
  ["a removed quote line after a former HTML block in a list item: the backticks do not pair", '- <audio controls>\n  `\n><div><audio></audio></div>\n`', '- \u200b\n  `\n\n`'],
  ["a removed line after a former HTML block in a quote in a list item", '- ><p><audio></audio></p>`\n  <audio controls>\n`', '- >`\n\n`'],
  ["a quote with a blank line after a removed list item stays one quote", '> a\n> - <audio></audio>\n>\n> b', '> a\n>\n> b'],
  ["nor is a blank line added there after a former HTML block", '>><p><audio></audio></p>x\n> <audio controls>\n>\n> b', '>>x\n>\n> b'],
  ["a comment block in a list item takes in no blank line", '- <!--\n<audio></audio>\n\nx', '- <!--\n\u200b\n\nx'],
  ["a fence in a list item takes in no blank line", '- ```\n  code\n<div><audio></audio></div>\n\nx', '- ```\n  code\n\u200b\n\nx'],
  ["nor does a raw HTML block, nor the line after the blank line", '1. <pre>\n<audio controls>\n\n   y', '1. <pre>\n\u200b\n\n   y'],
  ["nothing added after a paragraph in the item", '- a\n<div><audio></audio></div>\n\nb', '- a\n\nb'],
  ["nor in a quote, where the blank line closes the quote", '> - ```\n> <audio></audio>\n\nx', '> - ```\n\nx'],
  ["a line after a fence in a list item keeps its indentation", '- ```\n  x\n  ```\n  <audio></audio>y', '- ```\n  x\n  ```\n  y'],
  ["an install step with a player line after its code stays one step", '1. Install:\n   ```\n   npm i\n   ```\n   <audio controls src="x.mp3"></audio> Listen to the sample.\n2. Next', '1. Install:\n   ```\n   npm i\n   ```\n   Listen to the sample.\n2. Next'],
  ["a line after a comment block in a quote in a list item keeps its indentation", '- ><!--\n  <audio></audio>y', '- ><!--\n  y'],
  ["after code the whitespace after a removal still goes", '```\nx\n```\n<audio></audio>    more', '```\nx\n```\nmore'],
  ["a quote's player line before a lazy line keeps the quote open", '> <audio></audio>\nlazy text', '> \u200b\nlazy text'],
  ["a code span from a lazy line into a later quoted line stays code", '> <audio></audio>\n`code\n> more <audio src=c></audio>`', '> \u200b\n`code\n> more <audio src=c></audio>`'],
  ["the same in a list item and in nested quotes", '- > <audio></audio>\nlazy\n\n> > <audio controls></audio>\n`x\n> > <audio src=c></audio>`', '- > \u200b\nlazy\n\n> > \u200b\n`x\n> > <audio src=c></audio>`'],
  ["no quote line kept when the next text is quoted", '> <audio></audio>\n> b', '> b'],
  ["nor when a blank line follows", '> <audio></audio>\n\nb', 'b'],
  ["a code line holding only \">\" is not blank: code after a removed quote line stays code", 'y\n><audio controls>\n    >\n    <audio src=c></audio>', 'y\n\n    >\n    <audio src=c></audio>'],
  ["an emptied list item keeps all the spacing after its marker (it sets where the item's text starts)", '* \t<audio></audio>\n    <!--\n  <audio></audio>x', '* \t\u200b\n    <!--\n  x'],
  ["an item's first line after an empty marker line keeps a zero-width space: the item goes on past a blank line", '*\n  <audio>\n\n  ```\n-<audio>`', '*\n  \u200b\n\n  ```\n-`'],
  ["so text after that blank line stays text in the item", '-\n  <audio></audio>\n\n    <audio></audio>y', '-\n  \u200b\n\n    y'],
  ["the same when that line opens a blockquote or a list item", '*\n  ><audio>\n\n  ```\n-<audio>`\n\n*\n  - <audio></audio>\n\n  more', '*\n  >\u200b\n\n  ```\n-`\n\n*\n  - \u200b\n\n  more'],
  ["no such line when the item keeps nothing more", '*\n  <audio></audio>\n\nout', '*\n\nout'],
  ["such a line holding a blockquote stays apart from code after it that its HTML block ended at", '*\n  ><div><audio></div>\n      <audio>', '*\n  >\u200b\n  >\n      <audio>'],
  ["a line of = after an emptied item's zero-width space stays text", '* <audio>\n  =\n      <audio>x', '* \u200b\n  \u200b=\n      x'],
  ["a list item's player line before a lazy line keeps the item open, so a fence later in it stays in it", '- a\n\n  <audio></audio>\nb\n  ```\n-<audio>x', '- a\n\n  \u200b\nb\n  ```\n-x'],
  ["no such line when the next text is in the item", '- a\n\n  <audio></audio>\n  b', '- a\n\n  b'],
  // Round 15 review (DeepSeek, in parts). A line that stays for one of its
  // markers keeps all of them, the marker of an inner item that held only
  // the player too: taking it away could let the next line go on with what
  // is left of the line (indented code would then read as text). When those
  // list markers alone would read as a thematic break, the last item gets a
  // zero-width space as its text.
  ["fifteenth review: an emptied item on an empty item's first line keeps its marker, with a zero-width space", '*\n  - <audio>\n\n  after', '*\n  - \u200b\n\n  after'],
  ["taking that marker away would let indented code after it go on with that line as text", '*\n     - <div><audio></div>\n      <audio>', '*\n     - \u200b\n\n      <audio>'],
  ["the same in a blockquote", '> *\n>      - <div><audio></div>\n>       <audio>', '> *\n>      - \u200b\n>\n>       <audio>'],
  ["an emptied item inside an item that keeps more keeps its marker too", '- - <audio></audio>\n\n  more', '- -\n\n  more'],
  ["markers left on such a line make no thematic break: the last item gets a zero-width space, and text stays text", '- - - <audio></audio>\n\n    more', '- - - \u200b\n\n    more'],
  ["the same with * markers", '* * * <audio></audio>\n\n    more', '* * * \u200b\n\n    more'],
  ["the same with CRLF line ends", '- - - <audio></audio>\r\n\r\n    more', '- - - \u200b\r\n\r\n    more'],
  ["the same when the next line left that item", '- - - <div><audio></div>\n    x', '- - - \u200b\n\n    x'],
  ["an item that keeps more keeps its marker there", '*\n  - <audio>\n    more\n\n  after', '*\n  - \u200b\n    more\n\n  after'],
  ["a fence closed by a quoted line that held only the player stays closed", '> - ```\n>   code\n> <audio></audio>\n>\n> x', '> - ```\n>   code\n> \u200b\n>\n>\n> x'],
  ["indented text after an emptied paragraph line opens no fence", 'x\n\n<audio></audio>\n    <audio></audio>~~~\nnot code', 'x\n\n\u200b~~~\nnot code'],
  ["a line of a block read as a paragraph opens no heading, even where a code span then reaches it", '<div><audio></audio></div> intro\n`code\n  # head`', 'intro\n`code\n  \u200b# head`'],
  // Round 16 review (DeepSeek, in parts). The markers left from any list
  // marker on, not just the whole line's, must read as no thematic break.
  ["sixteenth review: an outer bullet of another kind does not hide a thematic break in the item", '* - - - <audio></audio>\n\n      code', '* - - - \u200b\n\n      code'],
  ["the same the other way round", '- * * * <audio></audio>\n\n      code', '- * * * \u200b\n\n      code'],
  ["the same after an ordered marker", '1. - - - <audio></audio>\n\n       code', '1. - - - \u200b\n\n       code'],
  ["the same after a blockquote marker in an item", '- > * * * <audio></audio>\n\n      code', '- > * * * \u200b\n\n      code'],
  ["the same in a blockquote", '> * - - - <audio></audio>\n>\n>       code', '> * - - - \u200b\n>\n>       code'],
  ["markers that read as no thematic break get no zero-width space", '- - > - <audio></audio>\n\n  more', '- - > -\n\n  more'],
  ["kept dashes after the player that would make a thematic break are kept apart", '- <audio></audio>- -\n\n    more', '- \u200b- -\n\n    more'],
  ["a dash kept as text right before the player makes no thematic break with the markers before it", '- - -<audio></audio>\n\n    more', '- - \u200b-\n\n    more'],
  ["the same under an outer bullet of another kind", '* - - -<audio></audio>\n\n      more', '* - - \u200b-\n\n      more'],
  // Round 19 review (DeepSeek, testing the real code). An item numbered
  // other than 1 (or an empty one) cannot interrupt a paragraph: where a
  // removal brings it right after a paragraph in the containers it stays in,
  // a blank line keeps the list a list.
  ["nineteenth review: an item numbered 2 after a removed first item does not go on with the paragraph before it", 'a\n1. <audio></audio>\n2. item', 'a\n\n2. item'],
  ["the same in a reply that lists its players", 'Listen to these:\n1. <audio src="a.mp3"></audio>\n2. The second one is text', 'Listen to these:\n\n2. The second one is text'],
  ["the same in a list item", '- a\n  1. <audio></audio>\n  2. item', '- a\n\n  2. item'],
  ["the same in a blockquote", '> a\n> 1. <audio></audio>\n> 2. item', '> a\n>\n> 2. item'],
  ["the same in a new blockquote", '> a\n1. <audio></audio>\n> 2. item', '> a\n\n> 2. item'],
  ["the same in a list item in a blockquote", '> - a\n>   1. <audio></audio>\n>   2. item', '> - a\n>\n>   2. item'],
  ["the same with CRLF line ends", 'a\r\n1. <audio></audio>\r\n2. item', 'a\r\n\r\n2. item'],
  ["the same after an item kept for what follows it", 'a\n- <audio></audio>\n  1. <audio></audio>\n  2. item', 'a\n- \u200b\n\n  2. item'],
  ["a blockquote a removed line opened, the line opens again: nothing to add", 'a\n> 1. <audio></audio>\n> 2. item', 'a\n> 2. item'],
  ["and so where the paragraph was in a list item the removed lines left", '2. **\n> > - <audio></audio>\n> 3. more', '2. **\n> 3. more'],
  ["and in a blockquote where the paragraph was in an item there", '> 1. item\n> > - <audio></audio>\n> > 2. item', '> 1. item\n> > 2. item'],
  // Round 20 review (DeepSeek): a paragraph the removed lines held whole is
  // not above the line in the output; what is (here a heading) lets the list start.
  ["twentieth review: no blank line after a heading where the paragraph the item broke off went", '- a\n  # h\n  <audio></audio>\n  1. <audio></audio>\n  2. item\n- b', '- a\n  # h\n  2. item\n- b'],
  ["the same in a reply that heads its players", '## Your tracks\n<audio src="a.mp3"></audio>\n1. <audio src="b.mp3"></audio>\n2. Notes', '## Your tracks\n2. Notes'],
  ["the same after indented code", '    ```\n<audio src="x.mp3" controls></audio>\n* <audio></audio>\n2. item', '    ```\n2. item'],
  // A line that leaves the paragraph's blockquote starts a list at any
  // number (in cmark and commonmark.js the list marker is checked against
  // the last container the line matched, not the paragraph): nothing to add.
  ["a line that leaves the blockquote starts its list at 2 as it did", '> a\n1. <audio></audio>\n2. item', '> a\n2. item'],
  ["and so after a block read as a paragraph in the blockquote", '> <div><audio></audio></div>x\n2. item', '> x\n2. item'],
  ["and when that item holds the block", '> a\n2. <div><audio></audio></div>x', '> a\n2. x'],
  ["a sibling item numbered 2 stays in its list, tight", '1. <div><audio></audio></div>x\n2. item', '1. x\n2. item'],
  ["and so after a removed nested item", '1. a\n   1. <audio></audio>\n2. item', '1. a\n2. item'],
  ["a bullet there still starts a list of its own", '> a\n- <audio></audio>\n- item', '> a\n- item'],
  ["and so does an item numbered 1", 'a\n1. <audio></audio>\n1. item', 'a\n1. item'],
  ["text dashes after a list marker make no thematic break from that marker", '> - --<audio></audio>', '> - \u200b--'],
  ["the same under an outer bullet", '* - --<audio></audio>', '* - \u200b--'],
  ["the same with asterisks", '> * **<audio></audio>', '> * \u200b**'],
  ["the same under an ordered marker", '1. - --<audio></audio>', '1. - \u200b--'],
  ["a setext underline in a block read as a paragraph stays text", '<div><audio></audio></div>x\n===', 'x\n\u200b==='],
  ["a quoted item that held only the player stays when the paragraph goes on, and a code span in it still protects", '> - <audio></audio>\n`code\n> more <audio src=c></audio>`', '> - \u200b\n`code\n> more <audio src=c></audio>`'],
  ["the same with a quoted line after it", '> - <audio></audio>\n> b', '> - \u200b\n> b'],
];
for (const [name, text, expected] of ownChecks) {
  test(`own checks: ${name}`, () => assert.equal(run(text, true), expected));
}
test("own checks: a second pass finds nothing more in any of those", () => {
  for (const [, text] of ownChecks) {
    const once = sanitizer.stripAttachedAudioMarkup(text);
    assert.equal(sanitizer.stripAttachedAudioMarkup(once), once, JSON.stringify(text));
  }
});

// Random replies of tag, comment, code and line pieces with players among
// them (a fixed seed): a second pass finds nothing more to remove (no player
// was made or uncovered), and what is kept is the reply's own text (a blank
// line that keeps text apart, or the line that keeps a list item closed, may
// hold blockquote markers).
test("random stitches: a second pass finds nothing more", () => {
  let seed = 20261221;
  const random = count => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 2147483648 * count);
  };
  const pieces = ["<", "<audio", "audio", " ", "\n", "\n\n", "    ", ">", "> ", "- ", "* ", "1. ", "```", "`", "``", "<div>",
    "</div>", "<p>", "===", "---", "***", "-", "--", "->", "#", "# ", "</ ", "<?", "?", "!", "<!", "<!--", "]", "x", "y z", "<b",
    " src=x", "&am", "p;", "\\"];
  const players = ["<audio></audio>", "<source src=y>", "<audio controls>", "</audio>"];
  const keptOnly = (kept, text) => {
    let j = 0;
    const small = kept.replace(/(^|\n)[ \t]*>[ \t>\u200b]*(?=\r?\n)/g, "$1").replace(/[\s\u200b]/g, "");
    for (let i = 0; i < text.length && j < small.length; i++) if (text[i] === small[j]) j++;
    return j === small.length;
  };
  for (let k = 0; k < 20000; k++) {
    let text = "";
    for (let count = 1 + random(14); count > 0; count--) {
      text += random(3) === 0 ? players[random(players.length)] : pieces[random(pieces.length)];
    }
    const once = sanitizer.stripAttachedAudioMarkup(text);
    assert.equal(sanitizer.stripAttachedAudioMarkup(once), once, JSON.stringify(text));
    assert.ok(keptOnly(once, text), JSON.stringify(text));
  }
});

test("speed: many removals after a long reply are processed quickly", () => {
  // Each removal that left a line end read back into the output so far,
  // which copied all of it each time: quadratic over many removals.
  const text = 'x'.repeat(1_000_000) + '\n<audio src="x"></audio>\ny'.repeat(40_000);
  const [result, ms] = cpuMs(() => sanitizer.stripAttachedAudioMarkup(text));
  assert.equal(result, 'x'.repeat(1_000_000) + '\ny'.repeat(40_000));
  assert.ok(ms < 2500, `took ${ms.toFixed(1)} ms of CPU`);
});

// The two tag readers against references spelled out here, on random tags
// (a fixed seed, so the same cases every run): CommonMark's tag grammar as
// the regular expression the cleanup used to run per tag, and the browser's
// tokenizer states read one tag at a time.
{
  let seed = 20261221;
  const random = count => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 2147483648 * count);
  };
  const space = "(?:[ \\t]+(?:\\r?\\n[ \\t]*)?|\\r?\\n[ \\t]*)";
  const optionalSpace = "[ \\t]*(?:\\r?\\n[ \\t]*)?";
  const value = "(?:[^\"'=<>`\\x00-\\x20]+|'[^']*'|\"[^\"]*\")";
  const grammar = new RegExp("^<[a-z][a-z0-9-]*(?:" + space + "[a-z_:][a-z0-9_.:-]*(?:" + optionalSpace + "=" + optionalSpace +
    value + ")?)*" + optionalSpace + "\\/?>$", "i");
  // Mostly well-formed attributes, now and then broken by a stray piece.
  const separators = [" ", "\t", "\n", "\r\n", "  ", " \n ", "\f", "\r"];
  const names = ["a", "B", "_c", ":d", "e.f", "g-h", "x1"];
  const values = ["v", "v/", "'q'", '"q"', "'a b'", '"a\'b"', "''", '""', "'>'", '">"'];
  const strays = [" ", "\n", "\r", "\f", "=", "/", '"', "'", "\u0001", "\u00a0", ">"];
  const pick = list => list[random(list.length)];
  const randomAttributes = () => {
    let attributes = "";
    for (let count = random(4); count > 0; count--) {
      attributes += pick(separators) + pick(names);
      if (random(2)) attributes += (random(3) ? "" : pick(separators)) + "=" + (random(3) ? "" : pick(separators)) + pick(values);
    }
    if (random(4) === 0) attributes += pick(separators);
    for (let count = random(3) === 0 ? 1 + random(2) : 0; count > 0; count--) {
      const at = random(attributes.length + 1);
      attributes = attributes.slice(0, at) + pick(strays) + attributes.slice(at);
    }
    return attributes;
  };
  // Lines inside a tag must go on with the paragraph (no blank line, no
  // block start) for the regular expression alone to be the reference.
  const staysInParagraph = tag => tag.split("\n").slice(1).every(line => {
    const first = line.replace(/^[ \t\r\f]*/, "")[0] ?? "";
    return (/[a-zA-Z"'/:._\u00a0]/.test(first) || first === "\u0001") && !/^ {4}/.test(line.replace(/\t/g, "    "));
  });
  // Where the browser ends a tag: 0 name, 1 before a name, 2 a name or after
  // one, 3 before a value, 4 and 5 quoted values, 6 an unquoted value.
  const browserEnd = (text, from) => {
    let state = 0;
    for (let p = from; p < text.length; p++) {
      const char = text[p];
      const blank = " \t\n\r\f".includes(char);
      if (state === 4 || state === 5) {
        if (char === (state === 4 ? '"' : "'")) state = 1;
        continue;
      }
      if (char === ">") return p;
      if (char === "<") return -1;
      if (state === 0) state = blank || char === "/" ? 1 : 0;
      else if (state === 1) state = blank || char === "/" ? 1 : 2;
      else if (state === 2) state = char === "=" ? 3 : char === "/" ? 1 : 2;
      else if (state === 3) state = blank ? 3 : char === '"' ? 4 : char === "'" ? 5 : 6;
      else state = blank ? 1 : 6;
    }
    return -1;
  };
  test("random tags: a tag by CommonMark's grammar is kept whole, text that is no tag is read through", () => {
    let checked = 0;
    for (let k = 0; k < 4000; k++) {
      const before = randomAttributes();
      const after = randomAttributes();
      const tag = "<x" + before + ' t="<audio src=y>"' + after + ">";
      if (!staysInParagraph(tag)) continue;
      checked++;
      const output = run("Here " + tag + " now", true);
      // The tag is what the browser reads up to its ">"; the player inside
      // its quoted value stays only when that is a tag by the grammar.
      const end = browserEnd(tag, 2);
      const read = end < 0 ? "" : tag.slice(0, end + 1);
      assert.equal(output.includes("<audio src=y>"), grammar.test(read) && read.includes("<audio src=y>"), JSON.stringify(tag));
    }
    assert.ok(checked > 1000, `only ${checked} cases`);
  });
  test("random tags: a player look-alike goes up to where the browser ends it", () => {
    let checked = 0;
    for (let k = 0; k < 4000; k++) {
      const attributes = randomAttributes();
      if (!staysInParagraph("<audio" + attributes)) continue;
      checked++;
      const text = "Here <audio" + attributes + ">Z>Y>X now";
      const end = browserEnd(text, 6);
      // The name is "audio" only when the browser ends it right there.
      const player = /[\t\n\f\r />]/.test(text[11]);
      const expected = end < 0 || !player ? text : "Here " + text.slice(end + 1);
      // Where the tag ends is the point here, not how the spaces around a
      // removal are tidied: runs of ASCII whitespace compare as one space,
      // and the zero-width spaces that keep what a removal leaves reading as
      // it did are left out.
      const spaces = string => string.replace(/\u200b/g, "").replace(/[ \t\r\n\f]+/g, " ");
      assert.equal(spaces(run(text, true)), spaces(expected), JSON.stringify(text));
    }
    assert.ok(checked > 1000, `only ${checked} cases`);
  });
  // Where the browser ends a comment that "<!--" at `from` opens (just past
  // its ">"), by the tokenizer's comment states; -1 when it runs on. Each
  // state gives the next one for a character, and whether that character is
  // read again in the next state.
  const commentStates = {
    start: char => char === "-" ? ["startDash"] : char === ">" ? ["closed"] : ["comment", true],
    startDash: char => char === "-" ? ["end"] : char === ">" ? ["closed"] : ["comment", true],
    comment: char => char === "<" ? ["lessThan"] : char === "-" ? ["endDash"] : ["comment"],
    lessThan: char => char === "!" ? ["lessThanBang"] : char === "<" ? ["lessThan"] : ["comment", true],
    lessThanBang: char => char === "-" ? ["lessThanBangDash"] : ["comment", true],
    lessThanBangDash: char => char === "-" ? ["lessThanBangDashDash"] : ["endDash", true],
    lessThanBangDashDash: () => ["end", true],
    endDash: char => char === "-" ? ["end"] : ["comment", true],
    end: char => char === ">" ? ["closed"] : char === "!" ? ["endBang"] : char === "-" ? ["end"] : ["comment", true],
    endBang: char => char === "-" ? ["endDash"] : char === ">" ? ["closed"] : ["comment", true],
  };
  const commentEnd = (text, from) => {
    let state = "start";
    for (let p = from + 4; p < text.length; p++) {
      let again = true;
      while (again) [state, again] = commentStates[state](text[p]);
      if (state === "closed") return p + 1;
    }
    return -1;
  };
  test("random comments in an HTML block end where the browser's comment states end them", () => {
    const parts = ["-", "-", "--", "!", ">", " ", "x", "-->", "--!>", "<!--", "<!x>"];
    const counts = { kept: 0, removed: 0 };
    for (let k = 0; k < 3000; k++) {
      let line = "<!--";
      for (let count = random(10); count > 0; count--) line += pick(parts);
      const text = "<div>\n" + line + ' <audio controls src="/x"></audio>\n</div>';
      const player = text.indexOf("<audio");
      // The browser reads comments (and "<!x>", a bogus one) up to the player.
      let kept = false;
      for (let p = text.indexOf("<!"); p >= 0 && p < player;) {
        const end = text.startsWith("<!--", p) ? commentEnd(text, p) : text.indexOf(">", p) + 1;
        if (end <= 0 || end > player) { kept = true; break; }
        p = text.indexOf("<!", end);
      }
      counts[kept ? "kept" : "removed"]++;
      const expected = kept ? text : "<div>\n" + line.replace(/ +$/, "") + "\n</div>";
      assert.equal(run(text, true), expected, JSON.stringify(text));
    }
    assert.ok(counts.kept > 500 && counts.removed > 500, JSON.stringify(counts));
  });
}
