/**
 * Changing a picture by talking about it (owner, 2026-11-19): "So let's say we make an
 * image together. I can iterate on that image by just talking about the image."
 *
 *   - which messages are a change to the newest picture, and which are a new one;
 *   - what goes to the picture maker with the picture;
 *   - the list of what the conversation made, as the model reads it.
 *
 * Run: npx tsx scripts/test-picture-change.ts
 */
import { isPictureChange, isNewPictureAsk, changePrompt, pictureDataUrl, madeThingsSection, takeBoardArtifacts, boardArtifactsSection, artifactKindOf, pastedAssetIds } from "../src/lib/buzzy/pictureChange";

let failures = 0;
let passes = 0;
function expect(label: string, actual: unknown, want: unknown) {
  if (actual === want) { passes++; console.log(`  ok   ${label}`); }
  else { failures++; console.error(`  FAIL ${label} — got ${JSON.stringify(actual)}, want ${JSON.stringify(want)}`); }
}

console.log("a change to the picture in front of them:");
for (const m of [
  "make the sky darker",
  "make it darker",
  "Make it at night",
  "now make it at night",
  "can you make the sky a little bit darker?",
  "um can you make the roof red",
  "add a dog on the porch",
  "Add a rainbow",
  "remove the tree on the left",
  "take out the boat",
  "get rid of the clouds",
  "change the roof to red",
  "turn it into a winter scene",
  "give it a red roof",
  "put a moon in the sky",
  "zoom out a bit",
  "darker",
  "a bit brighter",
  "more colorful",
  "less busy please",
  "at sunset",
  "in watercolour",
  "same but bigger",
  "the same picture but at night",
  "another version",
  "try again",
  "do it again but with snow",
  "with a red door",
  "without the fence",
  "the sky is too dark",
  "it needs more light",
  "I like it but the sky should be pink",
  "how about a red roof?",
  "ok great, now add some birds",
  "keep everything but make the house blue",
  "same house but at night",
  "a version with a cat in the window",
]) expect(m, isPictureChange(m), true);

console.log("not a change (a new picture, a question, or something else):");
for (const m of [
  "draw me a cat",
  "make me a picture of a dog",
  "make a logo for my bakery",
  "paint a lighthouse on a cliff",
  "draw a cat instead",
  "a new picture of a boat",
  "what's in the picture?",
  "why is it so dark?",
  "is it saved in my library?",
  "save it to my library",
  "put it on the board",
  "share it with my team",
  "I love it",
  "thanks!",
  "it's perfect, thank you",
  "make me a short happy song",
  "write a letter to my landlord",
  "make the song longer",
  "let's move on",
  "how do I download it?",
  "delete it",
  "",
]) expect(m || "(empty)", isPictureChange(m), false);

console.log("a new subject is a new picture:");
expect("draw me a duck", isNewPictureAsk("draw me a duck"), true);
expect("make a poster for the bake sale", isNewPictureAsk("make a poster for the bake sale"), true);
expect("create a different picture of a forest", isNewPictureAsk("create a different picture of a forest"), true);
expect("the same picture but at night is not new", isNewPictureAsk("the same picture but at night"), false);
expect("make it darker is not new", isNewPictureAsk("make it darker"), false);

console.log("what goes to the picture maker with the picture:");
const p = changePrompt("make the sky darker");
expect("it says what to change", p.includes("The change: make the sky darker"), true);
expect("and to keep the rest", /keep everything else/.test(p), true);
expect("long changes are capped", changePrompt("x".repeat(5000)).length < 1300, true);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
expect("a stored PNG becomes a data URL", pictureDataUrl(png, "image/png"), "data:image/png;base64," + png.toString("base64"));
expect("a song is not a picture", pictureDataUrl(png, "audio/mpeg"), null);
expect("nothing stored, nothing sent", pictureDataUrl(Buffer.alloc(0), "image/png"), null);
expect("too big to send is drawn without it", pictureDataUrl(Buffer.alloc(9 * 1024 * 1024), "image/png"), null);

console.log("what the conversation made, as the model reads it:");
const now = Date.parse("2026-11-19T18:00:00Z");
const made = madeThingsSection([
  { id: 1, filename: "art-2026-11-19-17-48-00.png", contentType: "image/png", createdAt: "2026-11-19T17:48:00Z", brief: "draw me a house by a lake" },
  { id: 2, filename: "music-2026-11-19-17-55-00.mp3", contentType: "audio/mpeg", createdAt: "2026-11-19T17:55:00Z", brief: "make me a calm song to go with it" },
  { id: 3, filename: "art-2026-11-19-17-59-30.png", contentType: "image/png", createdAt: "2026-11-19T17:59:30Z", brief: "make the sky darker" },
], now);
expect("it is numbered, oldest first", /1\. A picture BeeZilla made — asked as: "draw me a house by a lake" \(12 minutes ago\)/.test(made), true);
expect("a song is a song", /2\. A song BeeZilla made — asked as: "make me a calm song to go with it" \(5 minutes ago\)/.test(made), true);
expect("the newest picture is the one a change draws from", /3\. A picture BeeZilla made — asked as: "make the sky darker" \(just now\)/.test(made) && /draws the new version FROM it/.test(made), true);
expect("no file names reach the model", /art-2026|music-2026|\.png|\.mp3/.test(made), false);
expect("nothing made, nothing said", madeThingsSection([], now), "");
const songLast = madeThingsSection([
  { id: 1, filename: "art-a.png", contentType: "image/png", createdAt: "2026-11-19T17:48:00Z" },
  { id: 2, filename: "music-b.mp3", contentType: "audio/mpeg", createdAt: "2026-11-19T17:58:00Z" },
], now);
expect("when the newest is a song, nothing says a picture change draws from it", /draws the new version FROM it/.test(songLast), false);
const many = madeThingsSection(Array.from({ length: 20 }, (_, i) => ({ id: i, filename: `art-${i}.png`, contentType: "image/png", createdAt: "2026-11-19T17:00:00Z", brief: `picture ${i}` })), now);
expect("only the last twelve are listed", /^12\. /m.test(many) && !/^13\. /m.test(many) && /picture 19/.test(many) && !/picture 7"/.test(many), true);

console.log("the board's artifacts, not only pictures (CR-75, room 16665 #1):");
const artText = "[[board-pictures: 12]]\n[[board-seen: 12:Garden]]\n[[board-artifacts: 8562:video:NYC helicopter clip; 8557:image:garden]]\nThis question comes from a chat card.";
const taken = takeBoardArtifacts(artText);
expect("the artifacts line is taken off the top", /\[\[board-artifacts/.test(taken.text), false);
expect("and the pictures lines survive for their own takers", /\[\[board-pictures/.test(taken.text), true);
expect("each artifact is id, kind and name", JSON.stringify(taken.artifacts), JSON.stringify([
  { id: 8562, kind: "video", label: "NYC helicopter clip" },
  { id: 8557, kind: "image", label: "garden" },
]));
const noArt = takeBoardArtifacts("No marks at all.\nSecond line.");
expect("a board with no artifacts line passes through", noArt.text, "No marks at all.\nSecond line.");
expect("and names none", noArt.artifacts.length, 0);
const junkArt = takeBoardArtifacts("[[board-artifacts: abc:video:x; -1:video:y; 42:video:z]]\nrest");
expect("a made-up id is dropped, a real one kept", JSON.stringify(junkArt.artifacts), JSON.stringify([{ id: 42, kind: "video", label: "z" }]));
expect("the label can hold a colon", takeBoardArtifacts("[[board-artifacts: 7:document:Note: meeting 3]]\nx").artifacts[0].label, "Note: meeting 3");

console.log("the section the model reads about them:");
const sec = boardArtifactsSection([
  { id: 12, kind: "image", label: "Garden" },
  { id: 8562, kind: "video", label: "NYC helicopter clip" },
  { id: 90, kind: "model", label: "bee.glb" },
]);
expect("newest last, named by kind", /- a picture “Garden” \(id 12\)\n- a video “NYC helicopter clip” \(id 8562\)\n- a 3D model “bee\.glb” \(id 90\)/.test(sec), true);
expect("\"the video\" resolves to the newest video", /The person can mean any of these/.test(sec) && /\"The video\" means the newest video/.test(sec), true);
expect("the video honesty rule is baked in", /You cannot watch a video/.test(sec) && /\"Grab a frame\"/.test(sec), true);
expect("nothing on the board, no section", boardArtifactsSection([]), "");

console.log("what a stored row is, shortly:");
expect("a clip is a video", artifactKindOf("video/mp4", "clip-2026-12-15.mp4"), "video");
expect("a png is a picture", artifactKindOf("image/png", "art-1.png"), "image");
expect("a glb is a model even with no content type", artifactKindOf(null, "bee.glb"), "model");
expect("a pdf is a document", artifactKindOf("application/pdf", "x.pdf"), "document");
expect("an mp3 is a track", artifactKindOf("audio/mpeg", "music-x.mp3"), "track");

console.log("their own links, pasted into the words (CR-75, room 16665 #2):");
expect("a bare path resolves", JSON.stringify(pastedAssetIds("use the file at /api/buzzy/assets/8562")), "[8562]");
expect("a full URL resolves too", JSON.stringify(pastedAssetIds("https://beezilla.net/api/buzzy/assets/8562 please")), "[8562]");
expect("the same id twice is one", JSON.stringify(pastedAssetIds("/api/buzzy/assets/8562 /api/buzzy/assets/8562")), "[8562]");
expect("several ids, in order, capped at four", JSON.stringify(pastedAssetIds("/api/buzzy/assets/1 /api/buzzy/assets/2 /api/buzzy/assets/3 /api/buzzy/assets/4 /api/buzzy/assets/5")), "[1,2,3,4]");
expect("a document link is not an asset path", pastedAssetIds("see /api/buzzy/documents/9").length, 0);

console.log(`\n${passes} passed, ${failures} failed\n`);
process.exit(failures ? 1 : 0);
