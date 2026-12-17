import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { claimsAudio } from "../src/lib/buzzy/audioClaim";
import { claimsImage } from "../src/lib/buzzy/artReply";
import { claimsDelivery } from "../src/lib/buzzy/deliveryClaims";
import { separateBookProgress } from "../src/lib/buzzy/videoBookGuard";
import { compactExactScenes } from "../src/lib/buzzy/videoBookExactPlan";

const picture = "The pictures for scenes 2 to 12 are being made now.";
const audio = "Audio for scenes 2 to 12 is being generated now.";
const foreign = "My separate track is in your Library. I've attached a picture below.";
const progress = { pictures: true, pendingScenes: Array.from({ length: 11 }, (_, i) => i + 2) };
const source = readFileSync("src/lib/buzzy/server.ts", "utf8");
const jobSource = readFileSync("src/lib/buzzy/videoBookJob.ts", "utf8");

test("own running book keeps its exact status; unrelated standalone claims remain visible to their guards", () => {
  const reply = `${picture} ${audio}`;
  assert.equal(claimsImage("The picture for scene 2 is being made now."), true);
  assert.equal(claimsAudio(audio), true);
  const own = separateBookProgress(reply, progress);
  assert.equal(claimsImage(own.check), false);
  assert.equal(claimsAudio(own.check), false);
  assert.equal(own.restore(own.check), reply);
  const mixed = separateBookProgress(`${reply} ${foreign}`, progress);
  assert.equal(claimsDelivery(mixed.check), true);
  assert.equal(claimsImage(mixed.check), true);
  assert.equal(mixed.restore("The standalone claim was not verified."), `${reply} The standalone claim was not verified.`);
  assert.match(source, /separateBookProgress\(finalReply, bookOwnsTurn \? bookResult\?\.mediaProgress : undefined\)/);
  assert.ok(source.indexOf("const bookProgress = separateBookProgress") < source.indexOf("if (!renderedImage && claimsImage(finalReply))"));
  assert.match(source, /finalReply = bookProgress\.restore\(finalReply\)/);
});

test("non-book and invented progress, and claims pasted onto the same clause, stay guarded", () => {
  assert.equal(separateBookProgress(picture).check, picture);
  assert.equal(separateBookProgress(picture, { ...progress, pictures: false }).check, picture);
  assert.equal(separateBookProgress(picture.replace("12", "13"), progress).check, picture.replace("12", "13"));
  const invented = picture.slice(0, -1) + " and in your Library.";
  assert.equal(separateBookProgress(invented, progress).check, invented);
});

const fixture = JSON.parse(readFileSync("scripts/fixtures/vb5-jonah1-web.json", "utf8")) as { jonah1: string[]; psalm23: string[] };
fixture.psalm23 = [
  "The LORD is my shepherd: I shall lack nothing.",
  "He makes me lie down in green pastures. He leads me beside still waters.",
  "He restores my soul. He guides me in the paths of righteousness for his name’s sake.",
  "Even though I walk through the valley of the shadow of death, I will fear no evil, for you are with me. Your rod and your staff, they comfort me.",
  "You prepare a table before me in the presence of my enemies. You anoint my head with oil. My cup runs over.",
  "Surely goodness and loving kindness shall follow me all the days of my life, and I will dwell in the LORD’s house forever.",
];
const wordCount = (text: string) => text.trim().split(/\s+/).length;
const scenes = (passages: string[]) => passages.map((passage, i) => ({
  n: i + 1, id: `s${i + 1}`, title: `Chapter part ${i + 1}`, summary: "", emotion: "", cast: [], passage,
}));

for (const [name, min, max] of [["psalm23", 1, 2], ["jonah1", 4, 6]] as const) {
  test(`${name}: compact numbering, no lost or reordered source words`, () => {
    const passages = fixture[name];
    const text = passages.join(" ");
    // Proposed fragments include fabricated speech; only the actual source may be read.
    const plan = compactExactScenes(text, scenes([passages[0]!, "wrong inserted line.", ...passages.slice(1, -1)]));
    assert.ok(plan.length >= min && plan.length <= max, String(plan.length));
    assert.match(jobSource, /if \(source\) \{\s*plan\.brief\.source = d\.brief\.source;\s*plan\.scenes = compactExactScenes\(source\.text, plan\.scenes\)/);
    assert.equal(plan.map(s => s.passage).join(" "), text.replace(/\s+/g, " ").trim());
    assert.deepEqual(plan.map(s => s.n), plan.map((_, i) => i + 1));
    assert.ok(plan.every(s => wordCount(s.passage!) >= Math.min(60, wordCount(text))));
  });
}
