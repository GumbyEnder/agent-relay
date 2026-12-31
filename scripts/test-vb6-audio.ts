import test from "node:test";
import assert from "node:assert/strict";
import { cleanVoiceTake, lineToSay, sayOrder, speechParts, verifiedVoiceTake, VoiceVerificationExhausted, mergeShortNarrationTags, mixGroupPcm16 } from "../src/lib/buzzy/videoBookAudio";

function tone(seconds: number, value = 4000) {
  const pcm = Buffer.alloc(Math.round(seconds * 24_000) * 2);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(value, i);
  return pcm;
}

test("a clean short tag is accepted; extra words always fail even if no intended words are missing", () => {
  assert.equal(cleanVoiceTake("He said.", "he said", tone(.9)), true);
  assert.equal(cleanVoiceTake("He said.", "He said.", tone(1.3)), true);
  for (const said of ["He said, hello.", "He said he said", "He", "Said he"]) {
    assert.equal(cleanVoiceTake("He said.", said, tone(.9)), false, said);
  }
  assert.equal(cleanVoiceTake("Don’t leave.", "Don't leave.", tone(1)), true);
});

test("duration rejects suspect tags despite a matching reported transcript", () => {
  for (const seconds of [2.85, 6.3, 7.2, .01]) assert.equal(cleanVoiceTake("He said", "He said", tone(seconds)), false);
  assert.equal(cleanVoiceTake("He said", "He said", Buffer.alloc(48_000)), false);
});

test("the accepted take is the correction, never the first rejected audio", async () => {
  let calls = 0;
  const good = { pcm: tone(1.3), transcript: "He said." };
  const rejected = { pcm: tone(2.85), transcript: "He said. And then." };
  const actual = await verifiedVoiceTake("He said.", 2, async () => ++calls === 1 ? rejected : good);
  assert.equal(calls, 2);
  assert.equal(actual, good);
  assert.equal(actual.pcm.length, 62_400);
});

test("bad takes always are bounded and leave no accepted result", async () => {
  let calls = 0;
  await assert.rejects(verifiedVoiceTake("He said.", 2, async () => {
    calls++;
    return { pcm: tone(6.3), transcript: "He said." };
  }), error => error instanceof VoiceVerificationExhausted && /could not read/.test(error.message));
  assert.equal(calls, 2);
});

test("unrelated recorder error passes through without retry or verification reclassification", async () => {
  const failure = new Error("ordinary transport failure");
  let calls = 0;
  await assert.rejects(verifiedVoiceTake("He said.", 2, async () => { calls++; throw failure; }), error => error === failure);
  assert.equal(calls, 1);
});

test("a spelling variant or a number written another way does not count as a wrong word", () => {
  assert.equal(cleanVoiceTake("Call me Mara.", "Call me Marah.", tone(1.2)), true);
  assert.equal(cleanVoiceTake("In 49 BC he crossed.", "In forty-nine BC he crossed.", tone(2.4)), true);
  assert.equal(cleanVoiceTake("Call me Mara.", "Call me Mary then.", tone(1.2)), false);
  assert.equal(cleanVoiceTake("He went home.", "He went hope now.", tone(1.2)), false);
  assert.equal(cleanVoiceTake("She said,", "She said two", tone(1)), false);
});

test("one differently written word in a longer line does not stop the book; a short line stays strict", async () => {
  const line = "Then Mr. Boaz came from Bethlehem to the field.";
  const other = { pcm: tone(3.5), transcript: "Then Mister Boaz came from Bethlehum to the field." };
  assert.equal((await verifiedVoiceTake(line, 3, async () => other)).transcript, other.transcript);
  await assert.rejects(verifiedVoiceTake("Naomi wept.", 3, async () => ({ pcm: tone(1.2), transcript: "Naomi slept." })), VoiceVerificationExhausted);
});

test("a stubborn dropped word does not stop the book, but added words always do", async () => {
  const line = "So the two of them went on until they came to Bethlehem.";
  const dropped = { pcm: tone(4), transcript: "So the two of them went on until they came Bethlehem." };
  assert.equal((await verifiedVoiceTake(line, 3, async () => dropped)).transcript, dropped.transcript);
  const added = { pcm: tone(4), transcript: line + " And Ruth wept." };
  await assert.rejects(verifiedVoiceTake(line, 3, async () => added), VoiceVerificationExhausted);
  await assert.rejects(verifiedVoiceTake(line, 3, async () => ({ pcm: tone(12), transcript: line })), VoiceVerificationExhausted);
});

test("numbers must match: an added number is caught, and a number-only line needs sound that says it", () => {
  assert.equal(cleanVoiceTake("He took two apples.", "He took two three apples.", tone(1.5)), false);
  assert.equal(cleanVoiceTake("49.", "", tone(1)), false);
  assert.equal(cleanVoiceTake("49.", "Forty-nine.", tone(1)), true);
  assert.equal(cleanVoiceTake("One hundred forty-four thousand were sealed.", "144,000 were sealed.", tone(3)), true);
  assert.equal(cleanVoiceTake("In 1984 she left.", "In nineteen eighty-four she left.", tone(2.5)), true);
  assert.equal(cleanVoiceTake("It was the first day.", "It was the 1st day.", tone(1.5)), true);
  assert.equal(cleanVoiceTake("It was day five.", "It was day zero five.", tone(1.5)), false);
});

test("another word is not a spelling: it is never accepted outright, and a real substitution is never kept", async () => {
  assert.equal(cleanVoiceTake("He went home.", "He went hope.", tone(1.2)), false);
  assert.equal(cleanVoiceTake("Naomi said to Orpah.", "Naomi said to Orpa.", tone(1.5)), true);
  const away = { pcm: tone(2), transcript: "Then he went away again." };
  await assert.rejects(verifiedVoiceTake("Then he went home again.", 3, async () => away), VoiceVerificationExhausted);
  const three = { pcm: tone(3), transcript: "They lived there about three years." };
  await assert.rejects(verifiedVoiceTake("They lived there about ten years.", 3, async () => three), VoiceVerificationExhausted);
  const name = { pcm: tone(3), transcript: "So Kilion and Mahlon both died." };
  assert.equal((await verifiedVoiceTake("So Chilion and Mahlon both died.", 3, async () => name)).transcript, name.transcript);
});

test("decimals, signs, money and look-alike spellings stay exact", async () => {
  assert.equal(cleanVoiceTake("They paid 2.5 shekels.", "They paid 25 shekels.", tone(2)), false);
  assert.equal(cleanVoiceTake("They paid 2.5 shekels.", "They paid two point five shekels.", tone(2)), true);
  assert.equal(cleanVoiceTake("It was -5 degrees.", "It was 5 degrees.", tone(1.5)), false);
  assert.equal(cleanVoiceTake("It cost $5 then.", "It cost five dollars then.", tone(1.5)), true);
  assert.equal(cleanVoiceTake("He kept hoping.", "He kept hopping.", tone(1.2)), false);
  const hope = { pcm: tone(2), transcript: "Then he went hope again." };
  await assert.rejects(verifiedVoiceTake("Then he went home again.", 3, async () => hope), VoiceVerificationExhausted);
});

test("British spellings, cents and long decimals are the same words; common words are never names", async () => {
  assert.equal(cleanVoiceTake("The women were travelling together.", "The women were traveling together.", tone(2)), true);
  assert.equal(cleanVoiceTake("It was cancelled at the centre.", "It was canceled at the center.", tone(2)), true);
  assert.equal(cleanVoiceTake("It is 2.05 metres.", "It is two point zero five meters.", tone(2.5)), true);
  assert.equal(cleanVoiceTake("It cost $2.50 then.", "It cost two dollars and fifty cents then.", tone(2.5)), true);
  assert.equal(cleanVoiceTake("He filled it.", "He filed it.", tone(1.2)), false);
  const those = { pcm: tone(2.4), transcript: "Those are the words of the Lord." };
  await assert.rejects(verifiedVoiceTake("These are the words of the Lord.", 3, async () => those), VoiceVerificationExhausted);
});

test("a slow reading of a long line passes; a take with no transcript gets less room", () => {
  const line = "So the two of them went on until they came.";
  assert.equal(cleanVoiceTake(line, line, tone(8)), true);
  assert.equal(cleanVoiceTake("She said,", "She said,", tone(2.2)), true);
  assert.equal(cleanVoiceTake("She said,", "She said,", tone(2.2), true), false);
  assert.equal(cleanVoiceTake("She said,", "She said,", tone(1.2), true), true);
});

test("a short tag joins adjacent narration, but never moves across character dialogue", () => {
  const lines = [
    { id: "n1", who: "narrator", say: "The road was empty." },
    { id: "n2", who: "narrator", say: "He said," },
    { id: "c1", who: "jonah", say: "Wait." },
    { id: "n3", who: "narrator", say: "She replied." },
  ];
  const actual = mergeShortNarrationTags(lines, "narrator");
  assert.deepEqual(actual.map(line => line.id), ["n1", "c1", "n3"]);
  assert.equal(actual.map(line => line.say).join(" "), lines.map(line => line.say).join(" "));
  assert.equal(lines[0]!.say, "The road was empty.");
});

test("quiet group is raised by 6dB, a loud group stays bounded and staggering remains", () => {
  const quiet = tone(.2, 3000);
  const group = mixGroupPcm16([quiet, quiet, quiet]);
  assert.equal(group.length, (4800 + 1920) * 2);
  assert.equal(group.readInt16LE(0), 2000);
  assert.equal(group.readInt16LE(960 * 2), 4000);
  assert.equal(group.readInt16LE(1920 * 2), 6000);
  const loud = tone(.2, 32767);
  const full = mixGroupPcm16([loud, loud, loud]);
  assert.equal(full.readInt16LE(0), 10922);
  assert.equal(full.readInt16LE(1920 * 2), 32767);
  assert.equal(mixGroupPcm16([quiet]), quiet);
});

test("a line that stops in the middle of a sentence is closed for the voice, with the same words", () => {
  assert.equal(lineToSay("Ruth said,", 0), "Ruth said.");
  assert.equal(lineToSay("She said: ", 0), "She said.");
  assert.equal(lineToSay("“Where you go;”", 0), "“Where you go.”");
  assert.equal(lineToSay("I will go;", 1), "I will go.");
  // A whole sentence, and the first try of a longer line, are sent as they are written.
  for (const whole of ["He wept.", "Why?", "“Follow her.”", "Wait…"]) for (const go of [0, 1]) assert.equal(lineToSay(whole, go), whole);
  const long = "Don’t urge me to leave you, and to return from following you, for where you go, I will go;";
  assert.equal(lineToSay(long, 0), long);
  assert.equal(lineToSay(long, 1), long.slice(0, -1) + ".");
  assert.match(sayOrder("Ruth said,", 0), /few words.*stop there.*do not go on/);
  assert.match(sayOrder(long, 1), /every word exactly as written/);
});

test("a line in shorter pieces loses no word", () => {
  const long = "“Don’t urge me to leave you, and to return from following you, for where you go, I will go; and where you stay, I will stay. Your people will be my people, and your God my God.”";
  assert.deepEqual(speechParts(long), [long]);
  const pieces = speechParts(long, 90, true);
  assert.ok(pieces.length >= 2 && pieces.every((p) => p.length <= 90), JSON.stringify(pieces));
  assert.equal(pieces.join(" "), long);
});
