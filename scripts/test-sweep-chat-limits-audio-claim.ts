import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { claimsAudio } from '../src/lib/buzzy/audioClaim.ts';
assert.equal(claimsAudio('The music was created in 1980.'), false);
assert.equal(claimsAudio('I created the music in 1980.'), false);
assert.equal(claimsAudio('I created your song and saved it.'), true);
assert.equal(claimsAudio("I'm generating the music now."), true);
assert.equal(claimsAudio('The track is in your Library.'), true);
assert.equal(claimsAudio("I can't generate music."), false);
assert.equal(claimsAudio('The track is ready.'), true);
assert.equal(claimsAudio('Your song is done.'), true);
assert.equal(claimsAudio("It's in your Library."), true);

const source = readFileSync("src/lib/buzzy/server.ts", "utf8");
const turn = readFileSync("src/lib/buzzy/videoBookTurn.ts", "utf8");
// Exercise the actual narrow correction branch with ordinary mocked results. No
// model, provider, audio generation, database, or server is started.
const body = source.match(/if \(!renderedAudio && claimsAudio\(finalReply\)\) \{([\s\S]*?)\n {2}\} else if \(/)?.[1];
assert.ok(body);
const correct = new Function("finalReply", "bookOwnsTurn", "bookResult", "musicConfigured", "console",
  body + "\nreturn finalReply;");
const fix = (reply: string, owns: boolean, result: unknown, configured = true) =>
  claimsAudio(reply) ? correct(reply, owns, result, () => configured, { warn() {} }) : reply;
const reply = "I'm recording the audio again for Ruth's lines in scenes 4 and 5, and the audio is being generated now.";
const accepted = "Your change has been passed to the audiobook. No audio file is attached to this reply.";
test("a persisted audiobook change is acknowledged without claiming a file or denying the work", () => {
  assert.equal(fix(reply, true, { audioChangeQueued: true }), accepted);
  assert.equal(claimsAudio(accepted), false);
  assert.equal(fix(reply, true, { audioChangeQueued: true, videoBook: { status: "held" } }), "Your change has been passed to the audiobook. The book was on hold when I checked. No audio file is attached to this reply.");
  assert.equal(fix(reply, true, { audioChangeQueued: true, videoBook: { status: "done" } }), accepted);
});
test("ordinary standalone or unaccepted work still receives the existing audio correction", () => {
  for (const [owns, result] of [[false, { audioChangeQueued: true }], [true, null], [true, { audioChangeQueued: false }]] as const) {
    assert.match(fix(reply, owns, result), /^I didn't produce audio on that turn/);
    assert.match(fix(reply, owns, result, false), /Music isn't configured/);
  }
});
test("a separate unverified track or attachment is never kept on a book turn", () => {
  const text = "My separate track is in your Library. " + reply;
  assert.equal(fix(text, true, { audioChangeQueued: true }), accepted);
  assert.doesNotMatch(fix(text, true, { audioChangeQueued: true }), /track|Library/);
});
test("the book result takes evidence only from the persisted change note and audiobook format", () => {
  assert.match(turn, /const applied = await noteFromPerson\(sql, t\.row, opts\.message\);\s*const row = \(await getBook\(sql, t\.row\.id\)\) \?\? t\.row;/);
  assert.match(turn, /audioChangeQueued: applied\.queued && row\.data\.brief\.format === "audiobook"/);
});

test("queued book instructions acknowledge the change without claiming any remake", () => {
  assert.match(turn, /applied\.queued \? \(row\.data\.brief\.format === "audiobook"\s*\? "Their change was passed to the audiobook\. Say the confirmed book status, without claiming a new recording is complete or attached to this reply\."/);
  assert.match(turn, /Their change was passed to the book\. Say the confirmed book status, without claiming that any scene, recording or picture has been remade/);
});
