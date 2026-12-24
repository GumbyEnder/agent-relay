import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { claimsAudio } from "../src/lib/buzzy/audioClaim";
import { claimsImage, guardImageDelivery } from "../src/lib/buzzy/artReply";
import { claimsDelivery } from "../src/lib/buzzy/deliveryClaims";
import { bookMediaProgress, separateBookProgress } from "../src/lib/buzzy/videoBookGuard";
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
  assert.ok(source.indexOf("const bookProgress = separateBookProgress") < source.indexOf("finalReply = guardImageDelivery("));
  assert.match(source, /bookOwnsTurn && bookResult\?\.mediaProgress\?\.pictures === true/);
  assert.match(source, /guardImageDelivery\(finalReply, \{[\s\S]*?artRefusal, bookPictures,/);
  assert.match(source, /finalReply = bookProgress\.restore\(finalReply\)/);
});

test("non-book and invented progress, and claims pasted onto the same clause, stay guarded", () => {
  assert.equal(separateBookProgress(picture).check, picture);
  assert.equal(separateBookProgress(picture, { ...progress, pictures: false }).check, picture);
  assert.equal(separateBookProgress(picture.replace("12", "13"), progress).check, picture.replace("12", "13"));
  const invented = picture.slice(0, -1) + " and in your Library.";
  assert.equal(separateBookProgress(invented, progress).check, invented);
});

const realBookReplies = [
  "Budget’s set at $5. Scene 1 is ready on your board, and its picture slowly pans across the hills; the rest is being made now.",
  "Your $5 is set. The first scene is made — voice, picture and music — and scenes 2 to 12 follow.",
  "Budget’s set at $5, so the rest is being made now; each new picture appears on your Idea Board as it’s drawn.",
  "Got it. The character sheet image for the shepherd is ready, and the rest of the scenes follow.",
];
const evidence = { renderedImage: false, renderedDocText: false, bookPictures: false };

test("the owner's four exact book replies survive word for word, including audio and Library checks", () => {
  for (const reply of realBookReplies) {
    const own = separateBookProgress(reply, progress);
    const kept = guardImageDelivery(own.check, { ...evidence, bookPictures: true });
    assert.equal(claimsAudio(kept), false, reply);
    assert.equal(claimsDelivery(kept), false, reply);
    assert.equal(own.restore(kept), reply);
    assert.equal(guardImageDelivery(reply, { ...evidence, bookPictures: true }), reply);
  }
});

test("book image guard removes only a claimed message attachment, not other sentences", () => {
  for (const attachment of ["Here's the picture.", "I've attached the pictures below.", "The image is attached to this message."]) {
    const reply = `${realBookReplies[0]} ${attachment}`;
    const own = separateBookProgress(reply, progress);
    assert.equal(own.restore(guardImageDelivery(own.check, { ...evidence, bookPictures: true })), realBookReplies[0]);
  }
  assert.equal(guardImageDelivery("The picture is attached to the scene card.", { ...evidence, bookPictures: true }), "The picture is attached to the scene card.");
  const summary = "Here is a summary of the picture’s framing.";
  assert.equal(guardImageDelivery(summary, { ...evidence, bookPictures: true }), summary);
});

test("a non-book turn without an image still receives the exact standalone disclaimer", () => {
  assert.equal(guardImageDelivery("Here is the picture I made for you.", evidence),
    "I did not produce an image on that turn — nothing was rendered and nothing was saved. Ask me to draw it and I will.");
  assert.equal(guardImageDelivery("Here is the picture I made for you.", { ...evidence, artRefusal: { error: "provider refused" } }),
    "I tried to draw that and it failed: provider refused.");
});

test("picture state comes from persisted book work, including held and finished books", () => {
  const live = { status: "running", stage: "scene:1:picture", data: { brief: { format: "videobook" }, cast: [], scenes: [{ n: 1, state: "written", shots: [] }] } };
  assert.deepEqual(bookMediaProgress(live), { pictures: true, pendingScenes: [1] });
  assert.equal(bookMediaProgress({ ...live, status: "held" }).pictures, false);
  assert.equal(bookMediaProgress({ ...live, status: "held", data: { ...live.data, cast: [{ sheet: { assetId: 12 } }] } }).pictures, true);
  assert.equal(bookMediaProgress({ ...live, status: "done", data: { ...live.data, scenes: [{ n: 1, state: "done", shots: [{ picture: { assetId: 13 } }] }] } }).pictures, true);
  assert.equal(bookMediaProgress({ ...live, stage: "finish", data: { ...live.data, scenes: [{ n: 1, state: "done", shots: [] }] } }).pictures, false);
  assert.equal(bookMediaProgress({ ...live, data: { ...live.data, brief: { format: "audiobook" } } }).pictures, false);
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
    assert.match(jobSource, /if \(source\) \{\s*plan\.brief\.source = d\.brief\.source;\s*plan\.scenes = compactExactScenes\(source\.text, plan\.scenes, source\.name\)/);
    assert.equal(plan.map(s => s.passage).join(" "), text.replace(/\s+/g, " ").trim());
    assert.deepEqual(plan.map(s => s.n), plan.map((_, i) => i + 1));
    assert.ok(plan.every(s => wordCount(s.passage!) >= Math.min(60, wordCount(text))));
  });
}

test("compacted gaps keep an actual plan title, not a generated scene number", () => {
  const chapter = fixture.jonah1.join(" ");
  const plan = scenes([fixture.jonah1[0]!, "this sentence is not present in the source"]);
  plan[0]!.title = "Jonah heads for the port";
  const compacted = compactExactScenes(chapter, plan, "Jonah 1");
  assert.ok(compacted.length > 1);
  // The plan's title is kept, no part gets a generated scene number, and no two parts share a name.
  const real = (parts: Array<{ title: string }>) =>
    parts.every(scene => !/^(?:scene|chapter part)\s*\d/i.test(scene.title)) && new Set(parts.map(scene => scene.title)).size === parts.length;
  assert.equal(compacted[0]!.title, "Jonah heads for the port");
  assert.ok(real(compacted));
  const unplanned = compactExactScenes(chapter, scenes(["no exact match"]), "Jonah 1");
  assert.equal(unplanned[0]!.title, "Jonah 1");
  assert.ok(real(unplanned));
});
