/**
 * Video books: the camera goes in and out of people's faces, and the saved film sounds the same from
 * its first line to its last.
 *
 * Owner, 25 December 2026: "The key feature is that the audiobook has a video that pans in and out of
 * people's faces, generates a character sheet, and does all that stuff as an orchestration."
 *
 * The first picture book beezilla.net made by itself (Ruth 1:14-18, that evening) had good sheets and
 * good pictures, and four faults this pins:
 *   1. the camera never came near a face (1.2 times closer at most), two of eight pictures had nobody in
 *      them, and pictures meant as "Ruth's eyes" were full-length;
 *   2. saved in Brave, the sound faded by 15 dB from the first line to the last: Brave changes a sound a
 *      little each time a page reads it, and the exporter read it once per block;
 *   3. nobody asked for paintings, yet the look was "classical biblical oil paintings";
 *   4. "I have updated the character sheets" while nothing had been made yet.
 *
 * Run: npx tsx scripts/test-video-book-faces.ts
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${extra === undefined ? "" : ` — ${JSON.stringify(extra).slice(0, 700)}`}`);
  }
}

const VB = await import("../src/lib/buzzy/videoBook");
const job = await import("../src/lib/buzzy/videoBookJob");
await import("../public/buzzy/videobook-motion.js");
type Crop = { x: number; y: number; w: number; h: number };
type Zoom = { from: number; to: number };
const Motion = (globalThis as unknown as { BeeZillaMotion: {
  cropAt: (move: unknown, t: number, iw: number, ih: number, ow: number, oh: number) => Crop;
  isOneWay: (move: unknown, iw: number, ih: number, ow: number, oh: number, steps?: number) => boolean;
  settle: (move: unknown, iw: number, ih: number, ow: number, oh: number) => Zoom;
  FACE_SPEED: number; PLACE_SPEED: number;
} }).BeeZillaMotion;

// ── The camera ────────────────────────────────────────────────────────────────────────────────
console.log("in and out of faces:");
{
  const W = 2752, H = 1536;
  const face = (h: number, x = 0.4, y = 0.35) => ({ x, y, w: h * 0.45, h });
  const move = (type: string, h: number, seconds = 7, x?: number, y?: number) => ({ type, face: true, seconds, focus: face(h, x, y) });
  const share = (m: ReturnType<typeof move>, t: number) => (m.focus.h * H) / Motion.cropAt(m, t, W, H, 1920, 1080).h;
  for (const h of [0.18, 0.25, 0.33]) {
    const push = move("push", h), pull = move("pull", h);
    ok(`a push into a face ${Math.round(h * 100)}% of the picture high: ${Math.round(share(push, 0) * 100)}% → ${Math.round(share(push, 1) * 100)}% of the frame`, share(push, 1) >= share(push, 0) * 1.3 && share(push, 1) >= 0.32, [share(push, 0), share(push, 1)]);
    ok(`a pull starts on it and opens out: ${Math.round(share(pull, 0) * 100)}% → ${Math.round(share(pull, 1) * 100)}%`, share(pull, 0) >= share(pull, 1) * 1.3 && Motion.settle(pull, W, H, 1920, 1080).to <= 1.06, [share(pull, 0), share(pull, 1)]);
  }
  let bad = 0, cut = 0, fast = 0, soft = 0;
  for (let i = 0; i < 400; i++) {
    const type = i % 2 ? "push" : "pull", h = 0.05 + (i % 23) / 24.5, seconds = 4.5 + (i % 10) / 2;
    const x = 0.12 + ((i * 37) % 76) / 100, y = 0.16 + ((i * 53) % 55) / 100;
    const m = move(type, h, seconds, x, y);
    if (!Motion.isOneWay(m, W, H, 1920, 1080, 60)) bad++;
    const c = Motion.cropAt(m, type === "push" ? 1 : 0, W, H, 1920, 1080);
    const top = Math.max(0, (y - h / 2) * H), bottom = Math.min(H, (y + h / 2) * H), side = (W - (H * 16) / 9) / 2;   // a 2752×1536 picture is 11 px wider on each side than a 16:9 film
    const left = Math.max(side, (x - m.focus.w / 2) * W), right = Math.min(W - side, (x + m.focus.w / 2) * W);
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const at = Motion.cropAt(m, t, W, H, 1920, 1080);
      if (top < at.y - 1 || bottom > at.y + at.h + 1 || left < at.x - 1 || right > at.x + at.w + 1) { cut++; break; }
    }
    const z = Motion.settle(m, W, H, 1920, 1080), ratio = Math.max(z.from, z.to) / Math.min(z.from, z.to);
    if (Math.log(ratio) / seconds > Math.max(Motion.FACE_SPEED + 1e-6, 0.03)) fast++;
    if (1920 / c.w > 1.31) soft++;
  }
  ok(`400 moves on faces: none bounces (${bad}), none cuts the head or chin at any moment (${cut})`, bad === 0 && cut === 0);
  ok(`none rushes (${fast}), none stretches the picture until it is soft (${soft})`, fast === 0 && soft === 0);
  // Owner, 26 December 2026: "it hits the edge of the screen and then goes sideways instead of continuing to pan
  // out ... it stops before that scene is over, and then it just waits there ... It shouldn't go super fast and
  // then slow down and stop."
  let uneven = 0, bent = 0, slid = 0, faces = 0;
  for (let i = 0; i < 400; i++) {
    const m = i % 4 === 3 ? { type: i % 8 === 3 ? "push" : "pull", focus: face(0.1 + (i % 7) / 20, 0.1 + ((i * 37) % 80) / 100, 0.1 + ((i * 53) % 80) / 100), seconds: 3 + (i % 11) }
      : move(i % 2 ? "push" : "pull", 0.06 + (i % 19) / 40, 3 + (i % 11), 0.08 + ((i * 37) % 84) / 100, 0.12 + ((i * 53) % 70) / 100);
    const c = Array.from({ length: 21 }, (_, k) => Motion.cropAt(m, k / 20, W, H, 1920, 1080));
    const step = c.slice(1).map((x, k) => Math.log(x.w / c[k]!.w));
    if (step.some((x) => Math.abs(x - step[0]!) > 1e-6) || Math.abs(step[0]!) < 1e-4) uneven++;
    // The one point of the picture that stands still: the same from the first moment to the last means a straight zoom.
    const still = c.slice(1).map((x, k) => [(c[k]!.x * x.w - x.x * c[k]!.w) / (x.w - c[k]!.w), (c[k]!.y * x.w - x.y * c[k]!.w) / (x.w - c[k]!.w)]);
    if (still.some((x) => Math.abs(x[0]! - still[0]![0]!) > 0.5 || Math.abs(x[1]! - still[0]![1]!) > 0.5)) bent++;
    if (c.some((x) => x.x < -0.01 || x.y < -0.01 || x.x + x.w > W + 0.01 || x.y + x.h > H + 0.01)) bent++;
    if ("face" in m && m.focus.x > 0.3 && m.focus.x < 0.7 && m.focus.y > 0.32 && m.focus.y < 0.58 && m.focus.h < 0.3) {
      faces++;
      const at = c.map((x) => (m.focus.x * W - x.x) / x.w);
      if (Math.max(...at) - Math.min(...at) > 0.03) slid++;
    }
  }
  ok(`400 zooms: each second brings the picture closer or further by the same share, to the very end (${uneven} don't)`, uneven === 0);
  ok(`every one goes straight from its first frame to its last, never along an edge (${bent} bend)`, bent === 0);
  ok(`the face stays in its place on the screen while the picture opens around it (${slid} of ${faces} slide)`, slid === 0 && faces > 20, { slid, faces });
  const square = [0.3, 0.5, 0.6, 0.7, 0.9].flatMap((h) => ["push", "pull"].map((type) => {
    const m = { type, face: true, seconds: 6, focus: { x: 0.5, y: 0.45, w: h * 0.7, h } };
    return Math.abs(Math.log(Motion.cropAt(m, 0, 1024, 1024, 1920, 1080).w / Motion.cropAt(m, 1, 1024, 1024, 1920, 1080).w));
  }));
  ok("a big face in a square picture still moves", square.every((x) => x > 0.025), square);
  const small = Motion.cropAt(move("push", 0.25), 0.4, W, H, 480, 270), full = Motion.cropAt(move("push", 0.25), 0.4, W, H, 1920, 1080);
  ok("the board's small player and the saved film show the same move", Math.abs(small.w - full.w) < 1 && Math.abs(small.x - full.x) < 1 && Math.abs(small.y - full.y) < 1, { small, full });
  const low = Motion.cropAt(move("push", 0.2), 1, 1376, 768, 1920, 1080);
  ok("a small picture is not blown up: it gets the gentle move", 1376 / low.w <= 1.21, low);
}

// ── Which pictures are taken ──────────────────────────────────────────────────────────────────
console.log("pictures of people:");
{
  const people = [{ id: "ruth", name: "Ruth" }, { id: "naomi", name: "Naomi" }];
  type Beat = import("../src/lib/buzzy/videoBook").Beat;
  const beat = (id: string, over: Partial<Beat>): Beat => ({ id, visualBeat: id, say: "words ".repeat(18), who: "ruth", picture: `picture ${id}`, cast: ["ruth"], focus: "Ruth's face", ...over });
  // Ruth speaks for four pictures: the live book showed a landscape, her "hands", her "eyes" and a rock.
  const vow = VB.shotsFromBeats({ id: "s1", beats: [beat("b1", {}), beat("b2", {}), beat("b3", { focus: "Ruth's eyes" }), beat("b4", { focus: "Ruth" })] }, [], undefined, people);
  ok("one speaker over four pictures: speaker, listener, speaker, listener", vow.map((s) => s.focusWords).join() === "Ruth's face,Naomi's face,Ruth's eyes,Naomi's face" && vow.every((s) => s.size === "face"), vow.map((s) => [s.size, s.focusWords, s.cast]));
  ok("the listener's picture still says what the words say", /The moment: picture b2/.test(vow[1]!.prompt) && vow[1]!.cast.join() === "naomi,ruth", vow[1]);
  const nobody = VB.shotsFromBeats({ id: "s1", beats: [beat("b1", { size: "medium", cast: [], focus: "the crowd", who: "narrator" }), beat("b2", { size: "wide", cast: [], focus: "the hills", who: "narrator" })] }, [], undefined, people);
  ok("a picture that names nobody is not counted as a face", nobody.map((s) => s.size).join() === "wide,face", nobody.map((s) => [s.size, s.focusWords]));
  const alone = VB.shotsFromBeats({ id: "s1", beats: [beat("b1", {}), beat("b2", {}), beat("b3", {})] }, [], undefined, [people[0]!]);
  ok("somebody alone is seen closer and further, never left out", alone.map((s) => s.size).join() === "face,medium,face" && alone.every((s) => s.cast.join() === "ruth"), alone.map((s) => [s.size, s.focusWords]));
  const empty = VB.shotsFromBeats({ id: "s1", beats: [beat("b1", { size: "wide", cast: [], focus: "the road", who: "narrator" }), beat("b2", { size: "wide", cast: [], focus: "the hills", who: "narrator" }), beat("b3", { size: "detail", cast: [], focus: "the dust", who: "naomi" })] }, [], undefined, people);
  ok("a second picture without a face becomes the face of someone in the scene", empty.map((s) => s.size).join() === "wide,face,detail" && empty[1]!.focusWords === "Ruth's face", empty.map((s) => [s.size, s.focusWords]));
  const both = VB.shotsFromBeats({ id: "s1", beats: [beat("b1", { size: "face", cast: ["ruth", "naomi"], focus: "Naomi and Ruth" })] }, [], undefined, people);
  ok("a close picture of two is of the one who speaks", both[0]!.size === "face" && both[0]!.focusWords === "Ruth's face", both);
  const trio = [...people, { id: "orpah", name: "Orpah" }].reverse();   // Orpah, Naomi, Ruth
  const gone = VB.shotsFromBeats({ id: "s1", beats: [beat("b1", { size: "medium", cast: ["orpah", "naomi"], focus: "Orpah and Naomi" }), beat("b2", { cast: ["ruth", "naomi"], focus: "Naomi's face" }), beat("b3", {}), beat("b4", {})] }, [], undefined, trio);
  ok("the listener is who was seen last, not somebody who left the scene", gone.at(-1)!.focusWords === "Naomi's face", gone.map((s) => [s.size, s.focusWords]));
  const old = VB.shotsFromBeats({ id: "s1", beats: [beat("b1", {}), beat("b2", {})] });
  ok("without people to name, the plan stays as it was", old[1]!.cast.length === 0 && old[1]!.size == null, old);

  const pillars = { brand: "", palette: [], look: "realistic cinematic photographs", feel: "", emotion: "", writing: "", music: "", era: "Moab, about 1100 BC", rules: [] };
  const scene = { n: 1, id: "s1", title: "The vow", summary: "", emotion: "love", cast: ["ruth", "naomi"], beats: [], shots: [], state: "voiced" as const };
  const words = VB.shotPrompt(vow[0]!, scene, pillars, []);
  ok("a face is asked for as a close shot, a third of the picture high, never full length", /Framing: a close shot/.test(words) && /a third of the picture's height/.test(words) && /Nobody is shown full length/.test(words), words);
  ok("a photograph is asked for outright, in scenes and in sheets", /This is a real photograph/.test(words) && /This is a real photograph/.test(VB.sheetPrompt({ id: "ruth", name: "Ruth", kind: "person", look: "a young woman", head: "", speaks: true, gender: "female", age: "" }, pillars)));
  ok("…and not when the look is painted", !/real photograph/.test(VB.shotPrompt(vow[0]!, scene, { ...pillars, look: "storybook watercolour" }, [])));
  ok("the prompt still fits what the picture maker takes", VB.shotPrompt({ ...vow[1]!, prompt: "x".repeat(900) }, scene, { ...pillars, rules: Array.from({ length: 8 }, () => "r".repeat(200)) }, [{ role: "sheet", name: "Naomi" }, { role: "previous" }]).length <= 3900);
  ok("the writer is told how close, and to go between speaker and listener", /"shot": "face" \| "medium" \| "wide" \| "detail"/.test(job.__test.prompts.SCENE_SYSTEM) && /between the speaker and the listener/.test(job.__test.prompts.SCENE_SYSTEM));
  ok("the closeness the writer planned is kept", VB.cleanBeats({ beats: [{ say: "a", picture: "p", shot: "medium" }, { say: "b", picture: "p", shot: "huge" }] }, new Set()).map((b) => b.size ?? "-").join() === "medium,-");
}

// ── The same side ─────────────────────────────────────────────────────────────────────────────
// Owner, 2026-12-29: "if you're on the left side of them, you always film both of them from the left side".
console.log("the camera stays on one side of two people:");
{
  const people = [{ id: "ruth", name: "Ruth" }, { id: "naomi", name: "Naomi" }], orpah = { id: "orpah", name: "Orpah" };
  const shot = (id: string, focusWords: string, cast: string[], size: "face" | "medium" | "wide" | "detail" = "face") => ({ id, beats: [], prompt: `picture ${id}`, cast, focusWords, size, move: { type: "push" as const } });
  const shots = [shot("a", "Ruth's face", ["ruth"]), shot("b", "Naomi's face", ["naomi", "ruth"]), shot("c", "Ruth and Naomi", ["ruth", "naomi"], "medium")];
  const sides = VB.sceneSides(shots, people);
  ok("two who talk are on opposite sides", sides.ruth === "left" && sides.naomi === "right", sides);
  const pillars = { brand: "", palette: [], look: "realistic cinematic photographs", feel: "", emotion: "", writing: "", music: "", era: "", rules: [] };
  const scene = { n: 1, id: "s1", title: "The vow", summary: "", emotion: "love", cast: ["ruth", "naomi"], beats: [], shots, sides, state: "voiced" as const };
  const said = shots.map((s) => VB.shotPrompt(s, scene, pillars, [{ role: "previous" }], people));
  const ruth = /Ruth is on the left of the picture, turned toward the right and looking right/, naomi = /Naomi is on the right of the picture, turned toward the left and looking left/;
  ok("every picture says it: alone, over the shoulder and together", ruth.test(said[0]!) && !naomi.test(said[0]!) && [said[1]!, said[2]!].every((x) => ruth.test(x) && naomi.test(x)), said);
  ok("nothing asks for another side or angle", said.every((x) => /stays on the same side/.test(x) && !/change the camera angle/.test(x)) && !/Vary the angle|the side and the light/.test(job.__test.prompts.SCENE_SYSTEM) && /never the side/.test(job.__test.prompts.SCENE_SYSTEM));
  ok("a detail and somebody alone need no side", !/Camera side/.test(VB.shotPrompt(shot("d", "Ruth's hand", ["ruth"], "detail"), scene, pillars, [], people)) && Object.keys(VB.sceneSides(shots, [people[0]!])).length === 0);
  ok("places hold when the pictures change", VB.sceneSides([...shots].reverse(), people, { ruth: "right", naomi: "left" }).ruth === "right");
  ok("the next scene keeps them", VB.sceneSides(shots, people, {}, { ruth: "right", naomi: "left" }).naomi === "left");
  const parted = VB.sceneSides(shots, people, {}, { ruth: "left", naomi: "left" });
  ok("…but never leaves two who talk on one side", parted.ruth !== parted.naomi, parted);
  const three = VB.sceneSides([shot("a", "Naomi's face", ["naomi"]), shot("b", "Orpah's face", ["orpah"]), shot("c", "Naomi's face", ["naomi"]), shot("d", "Ruth's face", ["ruth"])], [...people, orpah]);
  ok("one who talks to two is across from both", three.naomi !== three.orpah && three.naomi !== three.ruth, three);
  const face = (who: string, looks: unknown) => ({ who, x: 0.5, y: 0.4, w: 0.12, h: 0.24, looks });
  const fault = (...faces: unknown[]) => VB.pictureFault(VB.cleanCheck({ faces, kind: "photo", faults: [] }), "realistic photographs", false, { sides, people });
  ok("a face turned the wrong way is a mistake", /Naomi looks right and must be on the right, looking left/.test(fault(face("Naomi", "right"))), fault(face("Naomi", "right")));
  ok("the right way, straight ahead or not said is none", fault(face("Naomi", "left"), face("Ruth", "right")) === "" && fault(face("Naomi", "front")) === "" && fault(face("Ruth", undefined)) === "");
  ok("BeeZilla's eyes are asked which way", /"looks": "left" \| "right" \| "front"/.test(job.__test.shotQuestion(shots[2]!, people, [])));
  ok("the question still fits what the eyes read", job.__test.shotQuestion({ ...shots[2]!, focusWords: "f".repeat(90) }, Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, name: "n".repeat(40) })), Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, name: "n", kind: "person" as const, look: "l".repeat(200), head: "", speaks: true, gender: "any" as const, age: "" }))).length <= 1600);
}

// ── What BeeZilla's eyes say ──────────────────────────────────────────────────────────────────
console.log("looking over a picture:");
{
  const people = [{ id: "ruth", name: "Ruth" }, { id: "naomi", name: "Naomi" }];
  const seen = VB.cleanCheck({ faces: [{ who: "Naomi", x: 0.3, y: 0.3, w: 0.1, h: 0.2 }, { who: "Ruth", x: 0.45, y: 0.35, w: 0.12, h: 0.24 }], main: { x: 0.5, y: 0.6, w: 0.4, h: 0.4 }, kind: "Photograph", faults: ["none", "her sleeve is a slightly different blue", "a third arm on Ruth"] });
  ok("clear mistakes count, taste does not", seen.kind === "photo" && seen.faults.join() === "a third arm on Ruth", seen);
  const aim = (focusWords: string, size: "face" | "medium" | "wide" | "detail" = "face") => VB.aimAt(seen, { focusWords, cast: [], size }, people);
  ok("the camera goes to the face that is named", aim("Naomi's face").focus?.x === 0.3 && aim("Ruth's eyes").focus?.x === 0.45 && aim("Naomi's face").face);
  const both = aim("Orpah, Naomi and Ruth", "medium");
  ok("two named faces are kept in the frame together", both.face && Math.abs(both.focus!.x - 0.38) < 0.01 && Math.abs(both.focus!.w - 0.26) < 0.011, both);
  ok("a detail is not a face", aim("Ruth's hands", "detail").face === false && aim("Ruth's hands", "detail").focus?.y === 0.6);
  ok("nobody in it: its main subject", JSON.stringify(VB.aimAt(VB.cleanCheck({ faces: [], main: { x: 0.7, y: 0.8, w: 0.2, h: 0.2 } }), { focusWords: "the road", cast: [], size: "wide" }, people)) === JSON.stringify({ focus: { x: 0.7, y: 0.8, w: 0.2, h: 0.2 }, face: false }));
  const drawn = VB.cleanCheck({ kind: "digital painting", head: false, faults: [] });
  ok("a painting in a book of photographs is made again, in a watercolour book it is right", /must be a real photograph/.test(VB.pictureFault(drawn, "realistic cinematic photographs")) && VB.pictureFault(drawn, "storybook watercolour") === "");
  ok("a sheet without its enlarged head is made again", /enlarged head is missing/.test(VB.pictureFault({ ...drawn, kind: "photo" }, "realistic film", true)));
  ok("a look that couldn't be read changes nothing", VB.pictureFault(VB.cleanCheck(null), "realistic film", true) === "" && VB.aimAt(VB.cleanCheck(null), { focusWords: "Ruth's face", cast: [] }, people).focus === null);
  const { lookPrompt } = await import("../src/lib/buzzy/vision");
  const cast = ["Ruth", "Naomi", "Orpah", "Boaz"].map((name) => ({ id: name.toLowerCase(), name, kind: "person" as const, look: "word ".repeat(120), head: "", speaks: true, gender: "any" as const, age: "" }));
  const long = lookPrompt(job.__test.shotQuestion({ id: "x", beats: [], prompt: "", cast: [], focusWords: "f".repeat(120), move: { type: "push" } }, cast, cast));
  ok("the whole question reaches BeeZilla's eyes, with four people in it", long.endsWith("faults is [] when there are none.") && long.includes("Boaz ("), long.slice(-80));
  const thousand = VB.cleanCheck({ faces: [{ who: "Ruth", box_2d: [200, 300, 400, 420] }, { who: "Naomi", x: 640, y: 300, w: 90, h: 200 }, { who: "Orpah", x: 20, y: 30, w: 9, h: 18 }] });
  ok("boxes out of a thousand and out of a hundred are read too", JSON.stringify(thousand.faces.map((f) => [f.x, f.y, f.w, f.h])) === JSON.stringify([[0.36, 0.3, 0.12, 0.2], [0.64, 0.3, 0.09, 0.2], [0.2, 0.3, 0.09, 0.18]]), thousand.faces);
  ok("a small box out of a thousand stays small", JSON.stringify(VB.cleanCheck({ faces: [{ who: "Ruth", box_2d: [20, 30, 120, 90] }] }).faces[0]) === JSON.stringify({ x: 0.06, y: 0.07, w: 0.06, h: 0.1, who: "Ruth" }), VB.cleanCheck({ faces: [{ who: "Ruth", box_2d: [20, 30, 120, 90] }] }).faces);
  const older = VB.cleanCheck({ x: 0.36, y: 0.27, w: 0.08, h: 0.18 });
  ok("an answer in the old shape still gives the camera its place", older.main?.x === 0.36);
  ok("books made before this get the camera too: their focus was a face", VB.onAFace({ type: "push", focus: { x: 0.36, y: 0.27, w: 0.08, h: 0.18 } }) && !VB.onAFace({ type: "push", focus: null }) && !VB.onAFace({ type: "push", focus: { x: 0.5, y: 0.5, w: 0.9, h: 0.8 } }));
}

// ── The look ──────────────────────────────────────────────────────────────────────────────────
console.log("the look nobody asked to change:");
{
  const ask = "Make me an audiobook of Ruth chapter 1, verses 14 to 18.";
  ok("Scripture: a guess of oil paintings becomes real photographs", job.settledLook("classical biblical oil paintings", ask, true) === VB.PHOTO_LOOK);
  ok("their own words win", job.settledLook("storybook watercolour", `${ask} In watercolour, please.`, true) === "storybook watercolour" && job.settledLook("bright cartoon", "Ruth 1 for kids", true) === "bright cartoon"
    && ["classical oil paintings", "Rembrandt-style painting", "tempera on board"].every((g) => job.settledLook(g, "Ruth 1 for kids", true) === VB.PHOTO_LOOK));
  ok("no era, painter or manuscript slips in for Scripture", ["classical biblical Renaissance style", "Dutch old masters", "Rembrandt light and shadow", "illuminated manuscript", "ancient tapestry style", "sacred art"].every((g) => job.settledLook(g, ask, true) === VB.PHOTO_LOOK)
    && job.settledLook("realistic cinematic photographs, dusk light", ask, true) === "realistic cinematic photographs, dusk light");
  ok("a story that is only described keeps the photographs", job.settledLook("classical biblical oil paintings", `${ask} It looks like a story about loyalty, read in a simple style.`, true) === VB.PHOTO_LOOK);
  ok("asked for photographs, they get photographs", job.settledLook("classical biblical oil paintings", "Make an audiobook of Ruth 1 with pictures that look like real photographs.", true) === VB.PHOTO_LOOK && job.settledLook("storybook watercolour", "a video book about snails, realistic please", false) === VB.PHOTO_LOOK);
  ok("…unless they ask for it", job.settledLook("Rembrandt light and shadow", `${ask} In the style of Rembrandt.`, true) === "Rembrandt light and shadow" && job.settledLook("gold-leaf icons", `${ask} It should look like an old icon.`, true) === "gold-leaf icons");
  ok("other books keep the guess", job.settledLook("storybook watercolour", "a video book about a brave snail", false) === "storybook watercolour");
  ok("oil on canvas, fresco and tempera are paintings; an oil lamp is not", ["classical oil on canvas", "Renaissance oil-on-canvas", "classical oil portraits", "a fresco", "egg tempera", "in pastels", "charcoal drawing", "Renaissance oils", "classical oils"].every(VB.paintedLook)
    && !["realistic film, light of an oil lamp", "realistic film, lit in oil-lamp light", "realistic cinematic photographs, charcoal shadows", "photographs in pastel colours"].some(VB.paintedLook));
  ok('"like a real film, not oil paintings" is a photograph', VB.photoLook("realistic cinematic, like a real film, not oil paintings") && !VB.paintedLook("a real film instead of illustrations") && VB.paintedLook("classical oil paintings"));
  ok("a length is said the way people say it", VB.lengthWords(0.8333333333333334) === "50 seconds" && VB.lengthWords(1.5) === "1 minute 30 seconds" && VB.lengthWords(12) === "12 minutes", VB.lengthWords(0.8333333333333334));
}

// ── The sound of the saved film ───────────────────────────────────────────────────────────────
console.log("as loud at the end as at the start:");
{
  const window: Record<string, unknown> = { BeeZillaMotion: Motion };
  const sent: Float32Array[] = [];
  class AudioData { data: Float32Array; constructor(o: { data: Float32Array }) { this.data = o.data; } close() { /* nothing to free */ } }
  class AudioEncoder { encodeQueueSize = 0; state = "configured"; configure() { /* any */ } encode(f: AudioData) { sent.push(f.data); } async flush() { /* done */ } close() { this.state = "closed"; } }
  vm.runInNewContext(readFileSync("public/buzzy/videobook.js", "utf8"), { window, AudioData, AudioEncoder, Float32Array, Math, Number, String, Object, Array, Promise, setTimeout, console });
  const Book = window.BeeZillaVideoBook as {
    audioEncoderFor: (c: unknown, m: unknown) => { push: (b: unknown, at: number) => Promise<void> };
    levelled: (d: Float32Array, level: number, rate: number) => Float32Array;
    filename: (t: { title: string }) => string;
  };
  // A minute of one steady tone in a browser that turns it down a little every time it is read, as Brave does.
  const rate = 48_000, data = new Float32Array(rate * 60).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / rate));
  let reads = 0;
  const buffer = { length: data.length, numberOfChannels: 2, sampleRate: rate, getChannelData: () => { reads++; for (let i = 0; i < data.length; i += 1) data[i]! *= 0.9992; return data; } };
  await Book.audioEncoderFor({ codec: "mp4a.40.2" }, { addAudioChunk() { /* not looked at */ } }).push(buffer, 0);
  const loud = (x: Float32Array) => Math.sqrt(x.reduce((t, v) => t + v * v, 0) / x.length);
  const first = loud(sent[3]!), last = loud(sent.at(-3)!);
  ok(`a minute saved in Brave keeps its loudness (${(20 * Math.log10(last / first)).toFixed(1)} dB from start to end, ${reads} reads)`, sent.length > 2000 && reads === 2 && Math.abs(20 * Math.log10(last / first)) < 0.5);
  const speech = new Float32Array(rate).map((_, i) => (i > 20_000 && i < 21_000 ? 0.75 : 0.1) * Math.sin((2 * Math.PI * 180 * i) / rate));
  const out = Book.levelled(speech, 1.8, rate);
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  ok(`a loud word is held under −1.9 dB (${peak.toFixed(3)}) and the rest stays as loud as it was meant to be`, peak <= 0.8001 && Math.abs(loud(out.subarray(0, 12_000)) / loud(speech.subarray(0, 12_000)) - 1.8) < 0.01);
  ok('"Ruth 1:14-18" is saved as "Ruth 1.14-18", not "Ruth 114-18"', Book.filename({ title: "Ruth 1:14-18 — Whither Thou Goest" }) === "Ruth 1.14-18 - Whither Thou Goest", Book.filename({ title: "Ruth 1:14-18 — Whither Thou Goest" }));
  ok("…with the long dash of a printed reference too", Book.filename({ title: "Ruth 1:14–18" }) === "Ruth 1.14-18", Book.filename({ title: "Ruth 1:14–18" }));
  ok("…and with a minus sign", Book.filename({ title: "Ruth 1:14\u221218" }) === "Ruth 1.14-18", Book.filename({ title: "Ruth 1:14\u221218" }));
  ok("a name of only signs still has a name", Book.filename({ title: "…!?" }) === "Video book" && Book.filename({ title: "Dr. Who? No. 5" }) === "Dr Who No 5", Book.filename({ title: "Dr. Who? No. 5" }));
}

// ── A change or a question ────────────────────────────────────────────────────────────────────
console.log("changes are answered from the record, questions by the model:");
{
  const { asksSomething } = await import("../src/lib/buzzy/videoBookWords");
  const changes = ["Make Ruth older", "Make Ruth older, ok?", "Can you make Naomi's dress green?", "Use the realistic cinematic look, like a real film, not oil paintings.", "Ruth's character sheet looks like a drawing. Make her sheet again as a real photograph.", "it's for children", "Do the voices again", "please redo scene 2", "Give Ruth a red dress", "Let Naomi cry at the end", "Show me the sheet and make her older", "Show me the sheet. Make her older.", "Show me the sheet and also make her older", "Describe the look. Make it brighter.", "What does it cost? Then redo scene 2.", "Can we make Naomi older?", "Why not make her older?", "How about making it longer?", "It's for children, ok?", "Would you do it for $5?", "Let's use $5 for it", "Could Naomi be older?"];
  const questions = ["What does it cost so far?", "Is Ruth in the sheet", "Can you tell me how long it will be?", "how many scenes are there", "Did you use my colours?", "Do you have the music yet?", "Give me a summary of the book", "Let me know how many scenes there are", "Would $50 cover the whole book?", "Is $5 enough", "why did it cost $2?", "Is my audiobook finished?", "Would fifty dollars be enough for the whole book", "Can it be finished today"];
  ok("changes", changes.every((m) => !asksSomething(m)), changes.filter(asksSomething));
  ok("questions", questions.every(asksSomething), questions.filter((m) => !asksSomething(m)));
}

// Live, 26 December 2026: a wish for an audiobook after a book's own status drew a picture for $0.14.
{
  const { isImageRequest } = await import("../src/lib/buzzy/intent");
  const status = [{ role: "user", content: "Is my audiobook finished?" }, { role: "assistant", content: `"Ruth" isn't going on by itself right now: 0 of 1 scenes made, Pictures aren't coming through right now, so I've paused before spending more, spent $1.23 of $3.` }];
  const priced = [{ role: "assistant", content: "I can make it two ways:\nWith pictures, the camera going in and out of the faces: $2.50.\nSound only, no pictures: $0.50." }];
  ok("talk about a book's pictures is no order for a picture", !isImageRequest("I'd like an audiobook of Jonah someday, but I'm not sure yet.", { history: status }) && !isImageRequest("It is for a friend of the family", { history: status }) && !isImageRequest("It is for a friend of the family", { history: priced }));
  ok("a scene described after a real picture still is one", isImageRequest("a lighthouse in the storm at night", { history: [{ role: "assistant", content: "Here is your picture of the harbour." }] }) && isImageRequest("draw me a duck", { history: status }));
}

// Live, 25 December 2026: "Is my audiobook finished?" ordered a new 10-minute book and began to spend.
console.log("only an order orders a book:");
{
  // Said outright: starts at once.
  const orders = ["Make me an audiobook of Ruth chapter 1, verses 14 to 18.", "An audiobook of Psalm 23, please", "audiobook about bees", "Can you make an audiobook about my grandmother?", "Could you please do an audiobook on stoicism",
    "Turn the gospel of Mark into an audiobook", "Turn the story into an audiobook", "I need a short audiobook for kids about Jonah", "Let's make a video book on the Romans", "do Ezekiel chapter 1 as a narrated video", "Could we have a documentary on Rome?",
    "Audiobook: Ruth 1", "audiobook psalm 23", "Short audiobook on stoicism, please", "hey beezilla, make an audio book of Jonah", "Make me a calm, gentle, five-minute audiobook of Psalm 1",
    "I want an audiobook of Proverbs", "We need another documentary", "please make a picture audiobook of Ruth 1", "I'd like an audiobook about Saskatchewan", "Ok now make me another audiobook, this time about bees", 
    "Make me a full length documentary about the Romans with $20", "Can I have an audiobook about bees?", "Make Psalm 23 into a video book", "I love a good documentary. Make me one about bees", "Is my audiobook finished? Make me another audiobook about bees.", "Hi BeeZilla! Make me an audiobook about hope.", 
    "Give me an audiobook of Psalm 23", "Make an audiobook in Spanish about bees", "Make a documentary film about bees", "Make an audiobook version of my story", "Make Psalm 23 into a film", "Turn the book of Ruth into a movie", "Can you make Psalm 23 into a video?", "Make the book of Ezekiel as a video with voices", "Make an audiobook about love and hope", "I need a Psalm 23 video for Sunday."];
  // Could be one: the model reads them, and nothing starts without its yes.
  const maybe = ["Here is my story. Make it an audiobook.", "Make me an audiobook of Ruth. Actually, forget it.", "Make an audiobook about a boy who lost his dog", "I want an audiobook that I can listen to in the car",
    "I want an audiobook of Ruth, forget it.", "Make an audiobook of Ruth, nevermind.", "Make it a documentary.", "Audiobook about bees, please delete it.", "Make a documentary about cats, the one I saw had no sound.", "I'd like an audiobook to listen to on the bus.",
    "I want the audiobook of Ruth", "Start my audiobook about bees", "I'd like my audiobook to be about bees", "Ezekiel chapter 1: make it a video book", "Can we turn this into an audiobook?", "Should I make an audiobook of Ruth 1?", "Great, now make the audiobook",
    "Can you make an audiobook?", "Can you turn a PDF into an audiobook?", "Is it possible to make an audiobook of Ruth 1?", "How about an audiobook of Ruth?", "I don't have an audiobook of Ruth yet, make me one", "I loved the documentary, make me another one about bees",
    "I want to listen to Moby Dick as an audiobook", "Audiobook done yet?", "Any audiobook of Ruth?", "audiobook has no sound", "audiobook finished", "This is an audiobook about bees", "The documentary was great", "Got an audiobook about bees.", "make a list of audiobooks about bees",
    "make this a better audiobook", "make it sound as good as an audiobook", "Audiobook for my mother has no sound", "Audiobook about bees has no sound", "audiobook of Ruth broken", "audiobook from yesterday", "audiobook scene 3 darker please", "make an audiobook cover",
    "write a documentary script about bees", "Make the audiobook of Ruth longer.", "We want to make a documentary about bees next year, how much would it cost?",
    "I'd like an audiobook of Ruth, but I'm not sure yet.", "I'd love an audiobook of Ruth one day", "I want an audiobook of Ruth for next Christmas.", "Make a documentary about Rome. Not now, next week is fine.", "Make me an audiobook of Ruth, never mind", "Make me an audiobook about bees. How much will it cost?",
    "Audiobook about bees, lol.", "Audiobook about bees, I heard it's great.", "Could I get an audiobook of Ruth on Spotify?", "Can you make an audiobook for free?", "Can you make an audiobook on my phone?", "Can you make an audiobook about any book?", "audiobooks about bees", "good documentary about Rome",
    "Make a documentary-style intro for my channel.", "Generate an audiobook-quality voice sample for me.", "I need an audiobook recommendation", "Do an audiobook comparison", "Audiobook: how does it work", "audiobook: cancel", "Turn it into an audiobook later", "I want to make an audiobook myself", "Make the Psalm 23 video shorter.",
    "Make an audiobook of Ruth and show me the script first.", "Make an audiobook of Ruth when I get paid.", "I want an audiobook of Ruth in a few months.", "I'd like an audiobook of Ruth eventually.", "Make an audiobook of Ruth no thanks.", "Audiobook of Ruth I love it so much.",
    "Make Psalm 23 into a film I can watch", "Let's watch Psalm 23 video tonight.", "We do watch Psalm 23 video every Sunday.", "Psalm 23 video is lovely, I want to share it with my nan.", "Make me a video about the history of Rome, ask me first.", "We do have a video on the Roman Republic.",
    "Make a Psalm 23 video script", "Build a Psalm 23 video quiz", "I want a video about the history of Rome report", "Audiobook of Ruth looks amazing", "Audiobook of Ruth got 5 stars", "Audiobook of Ruth made my nan cry", "Make sure Psalm 23 video looks good", "Us kids do watch Psalm 23 video every Sunday."];
  // A question, a complaint, a wish about one that is there: never.
  const never = ["Is my audiobook finished?", "Where is my audiobook?", "Does the audiobook have music?", "Did the audiobook of Ruth work?", "Will my audiobook be saved?", "Can the audiobook have music?", "My audiobook has no sound", "The audiobook is too quiet",
    "I can't find my audiobook", "I don't like the audiobook", "The audiobook I ordered yesterday never arrived", "Finish my audiobook", "Make my audiobook longer", "Can you fix my audiobook?", "I ordered an audiobook yesterday", "Is there an audiobook of Ruth?",
    "Has the video book got captions?", "Thanks for the audiobook!", "I made a documentary last year", "I don't want an audiobook", "Do not make a video book about this", "Have you got an audiobook of Ruth?", "I used to make audiobooks for my kids.", "I like a good documentary",
    "How do I make an audiobook?", "How much would it cost to make an audiobook of Ruth?", "Can you play my audiobook?", "Where can I get an audiobook of Ruth?", "Make some changes to the audiobook", "make another picture for the audiobook", "Make a cover for the audiobook",
    "Make it a bit louder in the audiobook", "I need a refund for the audiobook", "I'd like some music in the audiobook", "Can you tell me what Psalm 23 looks like in pictures?", "Can you play Psalm 23 video for me", "Can you find me a video about the history of Rome"];
  const kind = (m: string) => { const a = VB.videoBookAsk(m); return !a ? "no" : a.unclear ? "maybe" : a.sure ? "yes" : a.maybeClip ? "clip or book" : "?"; };
  const wrong = (list: string[], want: string) => list.filter((m) => kind(m) !== want).map((m) => `${kind(m)}: ${m}`);
  ok("orders", !wrong(orders, "yes").length, wrong(orders, "yes"));
  const subjects = ["Make a video on the end of the Roman Republic", "Can you make a video about the history of Rome?", "I want a video about the life of Abraham Lincoln"];
  ok("a video about a subject is a clip or a book: the model is asked which", !wrong(subjects, "clip or book").length, wrong(subjects, "clip or book"));
  ok("words that only may be one are left to the model", !wrong(maybe, "maybe").length, wrong(maybe, "maybe"));
  ok("questions, complaints and wishes about a book that is there", !wrong(never, "no").length, wrong(never, "no"));
  const { statementsIn } = await import("../src/lib/buzzy/videoBookWords");
  const story = "Once upon a time there was a dog who walked home through the snow. ".repeat(50);
  ok("an order before or after a long text is read", kind(`Make this an audiobook: ${story}`) === "maybe" && kind(`${story} Make me an audiobook of this story.`) === "yes" && kind(`${story} My audiobook was quiet. ${story}`) !== "yes", [kind(`Make this an audiobook: ${story}`), kind(`${story} Make me an audiobook of this story.`)]);
  const slow = ["make it a ", "audiobook ", "not make ", "audiobook about bees, ", "make me a calm "].map((x) => { const t = performance.now(); VB.videoBookAsk(x.repeat(400).slice(0, 4000)); return Math.round(performance.now() - t); });
  ok("no message makes the check slow", Math.max(...slow) < 400, slow);
  const { budgetInWords } = await import("../src/lib/buzzy/videoBookJob");
  const amount = (m: string) => budgetInWords(statementsIn(m));
  const talk = ["Would $50 be enough? Also make her older.", "Is $5 enough? Make Ruth older.", "Should I add $5?", "The $20 is too much for the audiobook, make it shorter.", "It cost $2.41, make the next one cheaper.", "That's $20 more than I expected.",
    "$20 is a lot for that, honestly.", "It's about $5 for a sketch.", "I won't spend $20 on that.", "Make me an audiobook about a boy who finds $20", "He paid $20 for it", "$25 is more than I wanted to spend.", "My friend's app does it for $5 a month"];
  ok("an amount in a question, a complaint or a story sets no limit", talk.every((m) => amount(m) === null), talk.map((m) => [amount(m), m]).filter(([n]) => n !== null));
  const given = ["Let's use $5 for it", "Would you do it for $5?", "$5", "$5?", "Use $5. Is that enough?", "$20 is too much, use $5", "That is too expensive, $5 at most", "Don't charge me more than $5.", "Never pay more than $5.", "I only have $5 for this.", "It shouldn't cost over $5.", "Make an audiobook of bees, I'd pay $5.", "$5 is my top price.", "Keep it cheap at around $5.", "$5 is about right.", "Make it cost $5.", "Keep going, $5", "ok $5", "five dollars", "my budget is $5",
    "$5 more", "You can spend $5 on it", "Make it longer, you can have $5", "Make a video book about Rome, budget $5", "Make me an audiobook of Ruth 1 for $5", "Make me a full length documentary about the Romans with $5", "keep it under $5", "Yes, $5 is fine", "raise the limit to $5"];
  ok("…and one that is given does", given.every((m) => amount(m) === 5), given.map((m) => [amount(m), m]).filter(([n]) => n !== 5));
}

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
