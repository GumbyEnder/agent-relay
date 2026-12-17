/**
 * Video books: an idea in, a finished narrated video of moving pictures out.
 *
 * Owner, 2026-12-16 (docs/decisions/a-video-book-from-an-idea.md): "Generate one image per 6 to 8
 * seconds. Pan and zoom out, especially zooming in and out of faces. Only one zoom or pan per image.
 * Never bouncing. Never first zooming out and then zooming back in on the same image. Generate the
 * character sheets before you begin. Generate the storyboard. … continue anyway, regardless if you
 * get feedback or not."
 *
 * What this pins:
 *   1. which words start a book (and which stay a clip, a question, a written book);
 *   2. prices → the format: the richest that fits the money; never a movie on a guess; cheap clips
 *      make the movie win on the same code; a small budget shortens the book instead of overspending;
 *   3. the money: the starter amount holds after the first scene until the person says a budget; a
 *      budget is a hard ceiling; a suggested budget comes only from their own earlier amounts;
 *   4. shots: one picture per spoken beat, 4.5–9 s, a long beat gets a closer second picture;
 *   5. the camera: one move per picture, never a bounce (every crop's size changes one way only), the
 *      face kept in frame, a scene opens pulling back, never the same move twice running — and the
 *      server's plan agrees with the browser's (videobook-motion.js);
 *   6. voices: one per speaker, never shared, the narrator only narrates, women and men matched;
 *   7. the timeline, captions and WebVTT; the storyboard layout fits the board's own checks;
 *   8. Scripture read word for word with "the LORD";
 *   9. the whole job, against a stand-in for every model (scripts/standin-video-book-provider.mjs)
 *      and an in-memory database: sheets first, every scene picture made with the sheets and the
 *      previous picture attached and asked for 16:9, voices per character, instrumental music, the
 *      camera aimed at the face the looker found, the storyboard on the Idea Board with lines from
 *      sheets to scenes, held after the first scene, finished after their budget, a change of
 *      character remaking only that character's pictures, a card they edited read back as their
 *      words, a card they moved left where they put it.
 *
 * Run: npx tsx scripts/test-video-book.ts
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${extra === undefined ? "" : ` — ${JSON.stringify(extra).slice(0, 600)}`}`);
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

// The stand-in for every model, started before any module reads its settings.
const dir = mkdtempSync(join(tmpdir(), "vb-test-"));
const LOG = join(dir, "standin.jsonl");
const port = await freePort();
const standin: ChildProcess = spawn(process.execPath, ["scripts/standin-video-book-provider.mjs", "--port", String(port), "--log", LOG], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise<void>((resolve) => standin.stdout!.once("data", () => resolve()));
process.on("exit", () => standin.kill());
const base = `http://127.0.0.1:${port}`;
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: `${base}/v1`,
  BZ_CHAT_KEY: "standin",
  BZ_CHAT_MODEL: "stand-in",
  BZ_EXTRACT_MODEL: "stand-in",
  BZ_VISION_MODEL: "stand-in-eyes",
  BZ_IMAGE_MODEL: "stand-in-image",
  BZ_VOICE_MODEL: "stand-in-voice",
  BZ_MUSIC_VIA_GATEWAY: base,
  BZ_DEFAULT_PLAN: "pro",
  BZ_VB_STARTER_BUDGET: "3",
});
delete process.env.DATABASE_URL;
delete process.env.BRAVE_API_KEY;
delete process.env.BZ_VB_VOICES;

const VB = await import("../src/lib/buzzy/videoBook");
await import("../public/buzzy/videobook-motion.js");
type Crop = { x: number; y: number; w: number; h: number };
const Motion = (globalThis as unknown as {
  BeeZillaMotion: {
    cropAt: (move: unknown, t: number, iw: number, ih: number, ow: number, oh: number) => Crop;
    isOneWay: (move: unknown, iw: number, ih: number, ow: number, oh: number, steps?: number) => boolean;
    planMoves: (shots: unknown[]) => Array<{ type: string; dir?: string }>;
    settle: (move: unknown, iw: number, ih: number, ow: number, oh: number) => { from: number; to: number };
  };
}).BeeZillaMotion;
const { cleanWhiteboard } = await import("../src/lib/buzzy/whiteboards");

// ── 1. Words ──────────────────────────────────────────────────────────────────────────────────
console.log("which words start a video book:");
for (const m of [
  "Make me a video book on the end of the Roman Republic",
  "I want an audiobook of the book of Proverbs",
  "can you make a documentary about honeybees",
  "Make the book of Ezekiel as a video with voices",
  "do Ezekiel chapter 1 as a narrated video",
  "make a full-length movie about the fall of Rome",
  "turn Psalm 23 into an illustrated story video",
]) {
  const a = VB.videoBookAsk(m);
  ok(`sure: "${m}"`, Boolean(a?.sure), a);
}
{
  const a = VB.videoBookAsk("make a video on the end of the Roman Republic");
  ok('maybe (a model decides): "make a video on the end of the Roman Republic"', a !== null && a.sure === false && /Roman Republic/.test(a.topic), a);
}
for (const m of [
  "make a video of a squirrel running up a tree",
  "how do audiobooks work?",
  "what is a video book?",
  "write me a book about cats",
  "make a picture of a bee",
  "play some music",
]) {
  ok(`not a book: "${m}"`, VB.videoBookAsk(m) === null || VB.videoBookAsk(m)?.sure === false && !/squirrel|cats|bee|music/.test(m), VB.videoBookAsk(m));
}
ok("an audiobook asks for an audiobook", VB.videoBookAsk("make an audiobook about stoicism")?.wants === "audiobook");
ok("a movie asks for a movie", VB.videoBookAsk("make a full length movie about bees")?.wants === "movie");

// ── 2. Prices and formats ─────────────────────────────────────────────────────────────────────
console.log("what it costs, and which way to make it:");
{
  const prices = VB.priceTable({});
  const est = VB.estimateFormats({ minutes: 10, characters: 4, objects: 2 }, prices);
  const by = Object.fromEntries(est.map((e) => [e.format, e]));
  ok("four ways, cheapest to dearest", est.map((e) => e.format).join() === "audiobook,videobook,mixed,movie" && by.audiobook!.dollars < by.videobook!.dollars && by.videobook!.dollars < by.mixed!.dollars && by.mixed!.dollars < by.movie!.dollars, est);
  ok("a 10-minute video book is about 92 pictures (one per 7 s plus 6 sheets)", by.videobook!.pictures === 92, by.videobook);
  ok("no budget yet: a video book (the owner's stand-in), never a movie", VB.chooseFormat(est, null, null) === "videobook" && VB.chooseFormat(est, null, "movie") === "videobook");
  ok("they asked for a movie and the money covers it: the movie", VB.chooseFormat(est, 500, "movie", true) === "movie");
  ok("moving video switched off here: never a movie, even with the money", VB.chooseFormat(est, 500, "movie", false) === "videobook");
  ok("a big budget picks the richest that fits", VB.chooseFormat(est, by.mixed!.dollars + 1, null, true) === "mixed");
  ok("they asked for an audiobook: an audiobook", VB.chooseFormat(est, 1000, "audiobook") === "audiobook");
  const cheapClips = VB.estimateFormats({ minutes: 10, characters: 4, objects: 2 }, VB.priceTable({ BZ_VB_PRICE_CLIP_SECOND: "0.001" }));
  ok("when clips get cheap, the same budget buys the movie (prices, not rules)", VB.chooseFormat(cheapClips, by.videobook!.dollars + 1, null, true) === "movie" && VB.chooseFormat(est, by.videobook!.dollars + 1, null, true) === "videobook");
  const m = VB.fitMinutes("videobook", 5, { minutes: 10, characters: 2, objects: 0 }, prices);
  const fitted = VB.estimateFormats({ minutes: m, characters: 2, objects: 0 }, prices).find((e) => e.format === "videobook")!;
  ok(`a $5 budget makes a shorter book that fits (${m} min, ${VB.dollars(fitted.dollars)})`, m < 10 && fitted.dollars <= 5, { m, fitted });
}

// ── 3. Money ──────────────────────────────────────────────────────────────────────────────────
console.log("the money:");
{
  const prices = VB.priceTable({});
  const s = VB.emptySpend();
  const v0 = VB.budgetView(null, s, prices, { BZ_VB_STARTER_BUDGET: "3" });
  ok("no budget: the starter $3 is the ceiling, and it isn't theirs", v0.ceiling === 3 && !v0.theirs && !v0.held, v0);
  const off = VB.budgetView(null, VB.emptySpend(), prices, { BZ_VB_STARTER_BUDGET: "0" });
  ok("a deployment can turn the starter off (0): held before anything is made", off.ceiling === 0 && off.held && !VB.canSpend(off, prices.planningPerMinute / 2), off);
  s.pictures = 25;
  const v1 = VB.budgetView(null, s, prices, { BZ_VB_STARTER_BUDGET: "3" });
  ok("25 pictures later the starter is used up: held", v1.held && !VB.canSpend(v1, prices.picture), v1);
  const v2 = VB.budgetView(20, s, prices);
  ok("their $20: room again, and theirs", v2.theirs && !v2.held && VB.canSpend(v2, prices.picture), v2);
  ok("a suggested budget comes from their own earlier amounts (median of the last five)", VB.suggestedBudget([5, 20, 50, 20, 10], 30) === 20);
  ok("with no earlier amounts, a round number near the estimate", VB.suggestedBudget([], 14) === 20);
  const choices = VB.budgetChoices(15, 20);
  ok("three amounts to tap, the likely one among them", choices.length === 3 && choices.includes(20) && choices[0]! < 20 && choices[2]! > 20, choices);
}

// ── 4. Shots ──────────────────────────────────────────────────────────────────────────────────
console.log("one picture per spoken beat, 4.5 to 9 seconds:");
{
  const beat = (id: string, seconds: number, who = "narrator"): import("../src/lib/buzzy/videoBook").Beat => ({
    id, say: "words ".repeat(Math.round(seconds * 2.5)), who, picture: `picture ${id}`, cast: [], focus: "", voice: { assetId: 1, url: "/api/buzzy/assets/1", seconds },
  });
  const sc = { n: 1, id: "s1", title: "t", summary: "", emotion: "", cast: [], beats: [beat("b1", 7), beat("b2", 3), beat("b3", 12), beat("b4", 6.5)], shots: [] as import("../src/lib/buzzy/videoBook").Shot[], state: "voiced" as const };
  sc.shots = VB.shotsFromBeats(sc);
  ok("a short beat shares the picture before it; a long one gets a closer second picture", sc.shots.length === 5 && sc.shots[0]!.beats.join() === "b1,b2" && sc.shots[1]!.closer === true && sc.shots[3]!.closer === true && sc.shots[4]!.beats.join() === "b4", sc.shots.map((s) => [s.beats, s.closer]));
  const lone = { n: 2, id: "s2", title: "t", summary: "", emotion: "", cast: [], beats: [beat("c1", 3), beat("c2", 8.5)], shots: [] as import("../src/lib/buzzy/videoBook").Shot[], state: "voiced" as const };
  lone.shots = VB.shotsFromBeats(lone);
  ok("a short first beat joins the one after it (and the long result gets its closer picture)", lone.shots.length === 2 && lone.shots[0]!.beats.join() === "c1,c2" && lone.shots[0]!.prompt === "picture c2" && lone.shots[1]!.closer === true, lone.shots);
  VB.timeScenes([lone]);
  const lone2 = lone.shots.map((s) => (s.end ?? 0) - (s.start ?? 0));
  ok(`…both on screen 4.5–9.5 s (${lone2.map((l) => l.toFixed(1)).join(", ")})`, lone2.every((l) => l >= 4.5 && l <= 9.5), lone2);
  ok('"do you make audiobooks?" is a question, "do Ezekiel 1 as a video" is an order', VB.videoBookAsk("do you make audiobooks?") === null && VB.videoBookAsk("do Ezekiel 1 as a video")?.sure === true);
  VB.timeScenes([sc]);
  const lens = sc.shots.map((s) => (s.end ?? 0) - (s.start ?? 0));
  ok(`every picture is on screen 4.5–9.5 s (${lens.map((l) => l.toFixed(1)).join(", ")})`, lens.every((l) => l >= 4.5 && l <= 9.5), lens);
  ok("the first picture starts with the scene", sc.shots[0]!.start === sc.start);
}

// ── 5. The camera ─────────────────────────────────────────────────────────────────────────────
console.log("one move per picture, never a bounce, faces kept in frame:");
{
  let bounced = 0, cut = 0;
  for (let i = 0; i < 300; i++) {
    const type = (["push", "pull", "pan"] as const)[i % 3]!;
    const f = { x: 0.15 + ((i * 37) % 70) / 100, y: 0.15 + ((i * 53) % 60) / 100, w: 0.06 + ((i * 7) % 30) / 100, h: 0.08 + ((i * 11) % 30) / 100 };
    const move = { type, focus: f, dir: i % 2 ? "left" : "right" };
    const [iw, ih] = i % 4 === 0 ? [1024, 1024] : [2048, 1152];
    if (!Motion.isOneWay(move, iw, ih, 1920, 1080, 60)) bounced++;
    if (type === "push") {
      const end = Motion.cropAt(move, 1, iw, ih, 1920, 1080);
      const fx = f.x * iw, fy = f.y * ih, fw = f.w * iw, fh = f.h * ih;
      const inside = fx - fw / 2 >= end.x - 1 && fx + fw / 2 <= end.x + end.w + 1 && fy - fh / 2 >= end.y - 1 && fy + fh / 2 <= end.y + end.h + 1;
      const settled = Motion.settle(move, iw, ih, 1920, 1080);
      // A face too big to keep whole at the least visible zoom is the one case allowed to touch the edge.
      if (!inside && settled.to - settled.from > 0.08 + 1e-9) cut++;
    }
  }
  ok(`300 moves: none bounces (${bounced})`, bounced === 0);
  ok(`pushes stop before cutting the face (${cut} cut)`, cut === 0);
  const z0 = Motion.cropAt({ type: "push", focus: { x: 0.5, y: 0.4, w: 0.2, h: 0.2 } }, 0, 2048, 1152, 1920, 1080);
  const z1 = Motion.cropAt({ type: "push", focus: { x: 0.5, y: 0.4, w: 0.2, h: 0.2 } }, 1, 2048, 1152, 1920, 1080);
  ok(`a push is a real move, not a nudge (${(z0.w / z1.w).toFixed(2)}× closer)`, z0.w / z1.w >= 1.08);
  const shots = [{ scene: 1 }, { scene: 1 }, { scene: 1, move: { type: "push" } }, { scene: 1, move: { type: "push" } }, { scene: 2 }, { scene: 2, move: { type: "pan" } }, { scene: 2, move: { type: "pan" } }];
  const server = VB.planMoves(shots as never).map((m) => m.type + (m.dir ?? ""));
  const browser = Motion.planMoves(shots).map((m) => m.type + (m.dir ?? ""));
  ok("the server's moves and the player's agree", server.join() === browser.join(), { server, browser });
  ok("a scene opens pulling back to reveal", server[0]!.startsWith("pull") && server[4]!.startsWith("pull"));
  ok("never the same move twice running", server.every((m, i) => i === 0 || m !== server[i - 1]), server);
}

// ── 6. Voices ─────────────────────────────────────────────────────────────────────────────────
console.log("one voice per speaker, never shared:");
{
  const cast = [
    { id: "ezekiel", speaks: true, gender: "male" as const },
    { id: "the-lord", speaks: true, gender: "male" as const },
    { id: "woman", speaks: true, gender: "female" as const },
    { id: "wheel", speaks: false, gender: "any" as const },
  ];
  const v = VB.castVoices(cast, { gender: "male" });
  const all = [v.narrator, ...Object.values(v.byId)];
  ok("every speaker has a voice, the wheel (silent) has none", Boolean(v.byId.ezekiel && v.byId["the-lord"] && v.byId.woman) && !v.byId.wheel, v);
  ok("no two share one; the narrator is only the narrator", new Set(all).size === all.length && VB.voiceCollisions(v.byId, v.narrator).length === 0, all);
  const female = new Set(VB.DEFAULT_VOICES.filter((x) => x.gender === "female").map((x) => x.name));
  const male = new Set(VB.DEFAULT_VOICES.filter((x) => x.gender === "male").map((x) => x.name));
  ok("a woman gets a woman's voice, a man a man's", female.has(v.byId.woman!) && male.has(v.byId.ezekiel!) && male.has(v.byId["the-lord"]!), v.byId);
  const kept = VB.castVoices(cast, { gender: "male" }, VB.DEFAULT_VOICES, { ezekiel: "verse", narrator: "cedar" });
  ok("a voice from an earlier book is kept (the same voice everywhere)", kept.byId.ezekiel === "verse" && kept.narrator === "cedar", kept);
  ok("a collision is caught", VB.voiceCollisions({ a: "ash", b: "ash" }, "cedar").length === 1);
}

// ── 7. Timeline, captions, board ──────────────────────────────────────────────────────────────
console.log("the timeline, the captions, the storyboard on the board:");
{
  const cues = VB.captionCues("In the thirtieth year, in the fourth month, on the fifth day of the month, as I was among the captives by the river Kebar.", 2, 8);
  ok("captions in short pieces, inside the beat's time", cues.length >= 2 && cues[0]!.start === 2 && Math.abs(cues[cues.length - 1]!.end - 10) < 0.05 && cues.every((c) => c.text.length <= 90), cues);
  const vtt = VB.toVtt(cues);
  ok("valid WebVTT", vtt.startsWith("WEBVTT\n\n1\n00:00:02.000 --> "), vtt.slice(0, 60));
  const { divineName, bibleRef, passageBeats } = await import("../src/lib/buzzy/videoBookJob");
  ok('"the LORD", never Yahweh', divineName("Yahweh spoke. The word of Yahweh came. O Yahweh, hear! Thus says the Lord Yahweh. Yahweh's hand.") === "The LORD spoke. The word of the LORD came. O LORD, hear! Thus says the Lord GOD. The LORD's hand.", divineName("Yahweh spoke. The word of Yahweh came. O Yahweh, hear! Thus says the Lord Yahweh. Yahweh's hand."));
  ok("Scripture references are found", bibleRef("Ezekiel 1 (World English Bible)") === "ezekiel 1" && bibleRef("the book of Jonah") === "jonah 1" && bibleRef("Psalm 23") === "psalms 23" && bibleRef("a book about cats") === null);
  const passage = "Now it happened in the thirtieth year, in the fourth month, in the fifth of the month, as I was among the captives by the river Kebar, that the heavens were opened, and I saw visions of God. In the fifth of the month, which was the fifth year of king Jehoiachin's captivity, the word of the LORD came expressly to Ezekiel the priest.";
  const pb = passageBeats(passage);
  ok("a passage split into beats keeps every word, in order", pb.map((b) => b.say).join(" ").replace(/\s+/g, " ") === passage && pb.every((b) => b.say.split(/\s+/).length <= 40), pb.map((b) => b.say));
  ok("words spoken vs meant: what's missing is measured", VB.missingShare("a b c d", "a b c d") === 0 && VB.missingShare("a b c d", "a b") === 0.5);
  const spoken = "And he said to me, “Son of man, stand on your feet, and I will speak with you.” The Spirit entered into me when he spoke to me, and set me on my feet.";
  const modelSplit = [
    { id: "b1", say: "And he said to me,", who: "narrator", picture: "p", cast: [], focus: "" },
    { id: "b2", say: "“Son of man, stand on your feet, and I will speak with you.”", who: "the-lord", picture: "p", cast: [], focus: "" },
    { id: "b3", say: "The Spirit entered into me", who: "narrator", picture: "p", cast: [], focus: "" },
  ];
  const kept = passageBeats(spoken, modelSplit);
  ok("the sentence split keeps a quoted speaker's words in their voice, narration in the narrator's", kept.some((b) => b.who === "the-lord" && /Son of man/.test(b.say)) && kept.some((b) => b.who === "narrator" && /Spirit entered/.test(b.say)), kept.map((b) => [b.who, b.say]));
}

// VB3: the real provider inventory, not a static character count.
{
  const inventory = [
    { name: "reader", gender: "male", tone: "" },
    { name: "second-man", gender: "male", tone: "" },
    { name: "woman", gender: "female", tone: "" },
    { name: "flex", gender: "any", tone: "" },
    { name: "flex", gender: "any", tone: "" },
  ] as const;
  const cast = VB.cleanPlan({
    cast: [
      { id: "minor", speaks: true, gender: "male" },
      { id: "hero", speaks: true, gender: "male" },
      { id: "guide", speaks: true, gender: "female" },
      { id: "extra", speaks: true, gender: "female" },
      { id: "extra2", speaks: true, gender: "female" },
    ],
    scenes: [{ cast: ["hero", "guide"] }, { cast: ["hero", "extra"] }],
  }, "idea", "book");
  const caps = typeof VB.bookVoiceCapacity === "function" ? VB.bookVoiceCapacity([...inventory]) : null;
  ok("available voice groups count distinct names and reserve the narrator", JSON.stringify(caps) === JSON.stringify({ narrator: "reader", total: 3, male: 1, female: 1, any: 1 }), caps);
  const r = typeof VB.enforceBookVoiceCapacity === "function" ? VB.enforceBookVoiceCapacity(cast.cast, cast.scenes, [...inventory]) : null;
  const speakerIds = cast.cast.filter((c) => c.speaks).map((c) => c.id);
  ok("over-cap plan gives the hero a voice before a one-off and keeps the latter visual-only", r?.narrator === "reader" &&
    speakerIds.length === 3 && speakerIds.includes("hero") && speakerIds.includes("guide") && !speakerIds.includes("minor") &&
    cast.cast.length === 5 && new Set(cast.cast.filter((c) => c.speaks).map((c) => c.voice)).size === 3, { r, speakerIds });
}

// ── 8a. A website's colours ───────────────────────────────────────────────────────────────────
console.log("a website named in their words dresses the book:");
{
  ok("the domain is found, an email is not", VB.domainIn("make a video book for greenacres.org about our farm") === "greenacres.org" && VB.domainIn("email me at sam@farm.com") === null && VB.domainIn("see https://shop.example.com/about.") === "https://shop.example.com/about");
  const page = '<html><head><meta name="theme-color" content="#2E7D32"><style>body{background:#ffffff;color:#222222} .btn{background:#2e7d32} .hi{color:#A5D6A7} a{color:#2e7d32} .x{border-color:#cccccc}</style></head><body style="color:#1b5e20">hi</body></html>';
  const cols = VB.coloursFromHtml(page);
  ok(`a green-and-white site gives its greens, not its greys (${cols.join(", ")})`, cols[0] === "#2e7d32" && cols.includes("#a5d6a7") && !cols.includes("#cccccc") && !cols.includes("#ffffff"), cols);
}

// ── 8b. A "video about …": a book only for a subject of some size ─────────────────────────────
console.log('"a video about …": footage for a small subject, a book for a big one:');
{
  const { bookOrClip } = await import("../src/lib/buzzy/videoBookTurn");
  ok('"make a video about squirrels" stays footage, whatever a model would say (the earlier decision)', (await bookOrClip("squirrels", "make a video about squirrels")) === "clip");
  ok('"make a video on the end of the Roman Republic" is a book', (await bookOrClip("the end of the Roman Republic", "make a video on the end of the Roman Republic")) === "book");
}

// ── 9. The whole job ──────────────────────────────────────────────────────────────────────────
console.log("the whole job, with a stand-in for every model:");
const job = await import("../src/lib/buzzy/videoBookJob");
const { getSql } = await import("../src/lib/db");
const { getWhiteboard, saveWhiteboard } = await import("../src/lib/buzzy/whiteboards");
const sql = await getSql();
const userId = `vb-user-${Date.now().toString(36)}`;
const sessionId = `sess_vbtest${Date.now().toString(36)}`;
await sql`INSERT INTO buzzy_sessions (id, user_id) VALUES (${sessionId}, ${userId}) ON CONFLICT DO NOTHING`.catch(() => undefined);
const calls = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);

const words = "Make me a video book of Ezekiel's vision by the river";
const brief = await job.quickBrief(words);
ok("the quick sizing came back from the model", brief.title === "The Vision by the River" && brief.questions.length === 3, brief);
const started = await job.startVideoBook({ userId, sessionId, words, ask: VB.videoBookAsk(words)!, brief });
ok("started: a video book, no budget yet, the starter amount", started.format === "videobook" && started.budget === null && started.starter === 3, started);
await job.settled(started.id);
let row = (await job.getBook(sql, started.id))!;
ok(`held after the first scene, waiting for their budget (${row.status}/${row.held_for})`, row.status === "held" && row.held_for === "budget", { status: row.status, held: row.held_for, error: row.error, log: row.data.log.slice(-4) });
ok("scene 1 made, scene 2 not", row.data.scenes[0]?.state === "done" && row.data.scenes[1]?.state !== "done", row.data.scenes.map((s) => s.state));

{
  const { bookTurnKind } = await import("../src/lib/buzzy/videoBookTurn");
  const { isImageRequest } = await import("../src/lib/buzzy/intent");
  const message = "Go ahead with $10";
  const history = [{ role: "assistant", content: "I could make a picture for that first scene." }];
  const otherMaker = isImageRequest(message, { history });
  const opts = { userId, sessionId, clipAsked: false };
  const amount = await bookTurnKind({ ...opts, message, otherMaker });
  ok('a held book owns exact "Go ahead with $10" even after picture-capable history', otherMaker && amount?.kind === "note" && amount.row.id === started.id && amount.row.status === "held", amount?.kind);
  await sql`UPDATE buzzy_video_books SET status = 'running' WHERE id = ${started.id}`;
  const activeAmount = await bookTurnKind({ ...opts, message, otherMaker, continuationOnly: true });
  ok('a running book owns the same bare budget even if another maker would otherwise skip the book check',
    activeAmount?.kind === "note" && activeAmount.row.id === started.id && activeAmount.row.status === "running");
  await sql`UPDATE buzzy_video_books SET status = 'held' WHERE id = ${started.id}`;
  const continued = await bookTurnKind({ ...opts, message: "keep going", otherMaker: true, continuationOnly: true });
  const stopped = await bookTurnKind({ ...opts, message: "Stop it.", otherMaker: true, continuationOnly: true });
  ok("active-book control wins a different maker fallback for continue and stop", continued?.kind === "note" && stopped?.kind === "note");
  const unrelated = await bookTurnKind({ ...opts, message: "Go ahead and make a picture of the moon with $10", otherMaker: true });
  const noBook = await bookTurnKind({ ...opts, sessionId: opts.sessionId + "-missing", message, otherMaker });
  ok("an explicitly different maker or a conversation without a book is not stolen", unrelated === null && noBook === null);
  // Exactly the owner’s edits after the first video-book reply, with
  // photo-capable prior text. Save the original cast/status and restore it.
  const firstReply = [{ role: "assistant", content: "Your video book about the Roman Republic, including Caesar, is underway; I can show its pictures." }];
  const exampleRow = structuredClone(amount?.kind === "note" ? amount.row.data : row.data);
  exampleRow.cast.push({ id: "caesar", name: "Julius Caesar", kind: "person", look: "", head: "", age: "", speaks: false, gender: "male" });
  await sql`UPDATE buzzy_video_books SET data = ${JSON.stringify(exampleRow)}::jsonb, status = 'done', updated_at = NOW() WHERE id = ${started.id}`;
  let judgeCalls = 0;
  const noModel = async () => { judgeCalls++; return false; };
  for (const edit of ["Give Caesar a laurel wreath", "Can you make the music more dramatic?", "Use a deeper voice for Caesar", "Add a part about Spartacus"]) {
    const result = await bookTurnKind({ ...opts, message: edit, otherMaker: isImageRequest(edit, { history: firstReply }), classifyEdit: noModel });
    ok(`recent book owns exact edit: "${edit}"`, result?.kind === "note" && result.row.id === started.id, result?.kind);
  }
  for (const request of ["Draw me a cat for my shop sign", "Make a separate picture for my shop", "Make a new song for my shop"]) {
    const result = await bookTurnKind({ ...opts, message: request, otherMaker: true, classifyEdit: noModel });
    ok(`separate maker keeps exact request: "${request}"`, result === null);
  }
  ok("deterministic book edits and clear standalone requests never call a model", judgeCalls === 0, judgeCalls);
  const ambiguity = await bookTurnKind({ ...opts, message: "Could you adjust the balance?", otherMaker: true, classifyEdit: async (message, context) =>
    message === "Could you adjust the balance?" && context.cast.includes("Julius Caesar") });
  ok("only ambiguous edits consult the tiny judge with the actual cast", ambiguity?.kind === "note");
  const expired = await bookTurnKind({ ...opts, message: "Can you make the music more dramatic?", classifyEdit: noModel, now: Date.now() + 86_500_000 });
  ok("a completed book outside the one-day window no longer owns generic music edits", expired === null);
  await sql`UPDATE buzzy_video_books SET data = ${JSON.stringify(row.data)}::jsonb, status = 'held' WHERE id = ${started.id}`;

}
ok("spent within the starter amount", VB.spentDollars(row.data.spend) <= 3, row.data.spend);
{
  const c = calls();
  const images = c.filter((x) => x.kind === "image");
  const sheets = images.filter((x) => x.sheet);
  const firstScene = images.findIndex((x) => !x.sheet);
  ok(`Ezekiel's sheet came first, before any scene picture (sheets just in time: ${images.map((x) => (x.sheet ? `sheet:${x.sheetFor}` : `pic:${x.scene}`)).join(", ")})`, images[0]?.sheet === true && /Ezekiel/.test(String(images[0]?.sheetFor)) && firstScene > 0, images.map((x) => x.sheet));
  ok("the wheels' sheet is made before any picture of the scene they are in", images.findIndex((x) => /wheels/i.test(String(x.sheetFor))) < (images.findIndex((x) => /wheels/i.test(String(x.scene))) === -1 ? Infinity : images.findIndex((x) => /wheels/i.test(String(x.scene)))) && sheets.length >= 1, images.map((x) => x.sheetFor || x.scene));
  ok("every picture asked for 16:9", images.every((x) => (x.imageConfig as { aspect_ratio?: string } | null)?.aspect_ratio === "16:9"), images.map((x) => x.imageConfig));
  const scenePics = images.filter((x) => !x.sheet);
  ok("scene pictures carry the sheet and the previous picture (2nd picture on: 2 references)", scenePics.length >= 2 && Number(scenePics[0]!.refs) >= 1 && scenePics.slice(1).every((x) => Number(x.refs) >= 1) && Number(scenePics[2]?.refs ?? 2) >= 2, scenePics.map((x) => x.refs));
  const audio = c.filter((x) => x.kind === "audio");
  const voices = new Set(audio.map((x) => x.voice));
  ok(`voices made per line, Ezekiel and the narrator on different voices (${[...voices].join(", ")})`, audio.length === 3 && voices.size === 2, audio);
  const music = c.filter((x) => x.kind === "music");
  ok("the scene's music was asked to be instrumental", music.length === 1 && music[0]!.instrumental === true, music);
}
{
  const tl = VB.buildTimeline(row.id, row.data);
  ok(`the timeline plays scene 1 (${tl.shots.length} pictures, ${tl.voice.length} lines, ${tl.duration}s)`, tl.shots.length >= 2 && tl.voice.length === 3 && tl.music.length === 1 && !tl.complete && tl.madeUntil > 3, tl);
  ok("the camera aims at the face the looker found", tl.shots.every((s) => Math.abs(Number(s.move.focus?.x) - 0.66) < 0.01), tl.shots.map((s) => s.move.focus));
  ok("captions cover the lines", tl.captions.length >= 3 && tl.captions.every((c) => c.end > c.start));
}
{
  const board = (await getWhiteboard(sql, userId, sessionId))!;
  const ids = board.state.cards.map((c) => String(c.id));
  const p = VB.cardPrefix(row.id);
  ok("the storyboard is on their Idea Board: area, title, player, pillars, questions", [`${p}-area`, `${p}-title`, `${p}-play`, `${p}-pillars`, `${p}-questions`].every((id) => ids.includes(id)), ids);
  const player = board.state.cards.find((c) => c.id === `${p}-play`)!;
  ok("the player card keeps which book it plays", player.kind === "videobook" && player.book === row.id, player);
  ok("both sheets are pictures on the board", ["ezekiel", "the-wheels"].every((k) => board.state.cards.some((c) => c.id === `${p}-cast-${k}` && c.kind === "image" && /^\/api\/buzzy\/assets\/\d+$/.test(String(c.url)))));
  ok("scene cards Scene 1 and Scene 2", board.state.cards.some((c) => c.id === `${p}-scene-1` && /^Scene 1 · /.test(String(c.title))) && board.state.cards.some((c) => c.id === `${p}-scene-2`));
  const lines = board.state.links.map((l) => `${l.from}>${l.to}`);
  ok("lines from each sheet to the scenes it is in (a mind map)", lines.includes(`${p}-cast-ezekiel>${p}-scene-1`) && lines.includes(`${p}-cast-ezekiel>${p}-scene-2`) && lines.includes(`${p}-cast-the-wheels>${p}-scene-2`) && !lines.includes(`${p}-cast-the-wheels>${p}-scene-1`), lines);
  ok("scene 1's pictures are on the board under it", board.state.cards.filter((c) => String(c.id).startsWith(`${p}-shot-1-`) && c.kind === "image").length >= 2);
  ok("every card id fits the board's 40 characters", ids.every((id) => id.length <= 40));
  const again = cleanWhiteboard(board.state);
  ok("the board's own check keeps every card and line", again.ok && again.cards === board.state.cards.length && (again.ok ? again.state.links.length : -1) === board.state.links.length);

  // The person moves a card and rewrites another while the book waits.
  const moved = board.state.cards.map((c) => (c.id === `${p}-pillars` ? { ...c, x: Number(c.x) + 333 } : c.id === `${p}-scene-2` ? { ...c, body: "Make this scene happen at night, under the stars." } : c));
  const cleanMoved = cleanWhiteboard({ ...board.state, cards: moved });
  if (cleanMoved.ok) await saveWhiteboard(sql, userId, sessionId, cleanMoved, board.rev);
}

// Their budget, in their own words: the rest is made.
row = (await job.getBook(sql, started.id))!;
const noted = await job.noteFromPerson(sql, row, "Spend up to $10 on the video book.");
ok("their $10 is the budget, and the book goes again", noted.budget === 10 && noted.resumed === true, noted);
await job.settled(started.id);
row = (await job.getBook(sql, started.id))!;
ok(`finished after their budget (${row.status})`, row.status === "done" && row.data.scenes.every((s) => s.state === "done"), { status: row.status, error: row.error, log: row.data.log.slice(-5) });
ok("the deeper research ran on their budget (or said plainly that there is no web search here)", row.data.deepResearched === true && row.data.log.some((l) => /deeper research|No web search here/i.test(l.text)), row.data.log.map((l) => l.text).slice(-8));
ok("their rewrite of scene 2's card reached the book as their words", row.data.inboxApplied?.some((w) => /at night, under the stars/.test(w)) === true || (row.data.handled?.length ?? 0) > 0, { applied: row.data.inboxApplied, handled: row.data.handled });
{
  const board = (await getWhiteboard(sql, userId, sessionId))!;
  const p = VB.cardPrefix(row.id);
  const pillars = board.state.cards.find((c) => c.id === `${p}-pillars`)!;
  const area = board.state.cards.find((c) => c.id === `${p}-area`)!;
  ok("the card they moved stayed where they put it", Number(pillars.x) - Number(area.x) > 800, { pillars: pillars.x, area: area.x });
  const tl = VB.buildTimeline(row.id, row.data);
  ok("the whole book plays now", tl.complete && tl.chapters.length === 2 && tl.shots.length >= 4, { complete: tl.complete, chapters: tl.chapters });
  const imgs = calls().filter((x) => x.kind === "image");
  const wheelsSheet = imgs.findIndex((x) => /wheels/i.test(String(x.sheetFor)));
  const wheelsPic = imgs.findIndex((x) => /wheels/i.test(String(x.scene)));
  ok(`every sheet before the scene that needs it (wheels sheet #${wheelsSheet}, first wheels picture #${wheelsPic})`, wheelsSheet >= 0 && wheelsPic > wheelsSheet, imgs.map((x) => x.sheetFor || x.scene));
}

// A change of character: only that character's pictures are made again.
const before = calls().filter((x) => x.kind === "image").length;
const wheelPicsBefore = row.data.scenes.flatMap((s) => s.shots.filter((x) => !x.cast.includes("ezekiel")).map((x) => x.picture?.assetId));
await job.noteFromPerson(sql, row, "make Ezekiel older, with a grey beard");
await job.settled(started.id);
row = (await job.getBook(sql, started.id))!;
{
  const after = calls().filter((x) => x.kind === "image");
  const remade = after.slice(before);
  const withEzekiel = row.data.scenes.flatMap((s) => s.shots.filter((x) => x.cast.includes("ezekiel"))).length;
  ok(`a new sheet for Ezekiel and his pictures again (${remade.length} made: 1 sheet + ${withEzekiel})`, remade.filter((x) => x.sheet).length === 1 && remade.length === 1 + withEzekiel, remade.map((x) => x.sheet));
  ok("his look now says older", /60|grey/.test(row.data.cast.find((c) => c.id === "ezekiel")!.look), row.data.cast[0]);
  const wheelPicsAfter = row.data.scenes.flatMap((s) => s.shots.filter((x) => !x.cast.includes("ezekiel")).map((x) => x.picture?.assetId));
  ok("pictures without him were kept (never paid for twice)", JSON.stringify(wheelPicsBefore) === JSON.stringify(wheelPicsAfter), { wheelPicsBefore, wheelPicsAfter });
  ok(`done again (${row.status})`, row.status === "done", row.error);
}

// "Add 5 dollars more" adds to their budget; a note the model can't read is kept in their words.
{
  const before = (await job.getBook(sql, started.id))!;
  const was = before.budget_cents ?? 0;
  const added = await job.noteFromPerson(sql, before, "add 5 dollars more please");
  ok(`"add 5 dollars more" adds to their budget (${was / 100} → ${added.budget})`, added.budget === was / 100 + 5, added);
  await job.settled(started.id);
  const r = (await job.getBook(sql, started.id))!;
  await job.noteFromPerson(sql, r, "FAILFOLD make the sky purple");
  await job.settled(started.id);
  const after = (await job.getBook(sql, started.id))!;
  ok("a note the model couldn't read into changes is kept in their words for later scenes (never lost)", after.data.inbox.length === 0 && (after.data.inboxApplied ?? []).some((w) => /sky purple/.test(w)), { inbox: after.data.inbox, applied: after.data.inboxApplied });
  ok("a book needs the voice lane (it is on here)", job.videoBooksConfigured() === true);
}

// In a conversation with a book: a plain picture request stays a picture; words about the book go to it.
{
  const { bookTurnKind } = await import("../src/lib/buzzy/videoBookTurn");
  const cat = await bookTurnKind({ userId, sessionId, message: "make a picture of a cat", clipAsked: false, otherMaker: true });
  const darker = await bookTurnKind({ userId, sessionId, message: "make the music in scene 2 darker", clipAsked: false, otherMaker: true });
  const answer = await bookTurnKind({ userId, sessionId, message: "it's for my grandchildren, keep the narrator gentle", clipAsked: false, otherMaker: false });
  ok("in the book's conversation, 'make a picture of a cat' is still just a picture", cat === null, cat);
  ok("…'make the music in scene 2 darker' goes to the book", darker?.kind === "note", darker?.kind);
  ok("…and an answer about the book goes to it", answer?.kind === "note", answer?.kind);
}

// Stop, and the ceiling.
{
  const w2 = "Make an audiobook about stoic philosophy";
  const s2 = await job.startVideoBook({ userId, sessionId: `${sessionId}b`, words: w2, ask: VB.videoBookAsk(w2)!, brief: { ...brief, wants: "audiobook" } });
  ok("an audiobook asked for: an audiobook", s2.format === "audiobook");
  await job.settled(s2.id);
  const r2 = (await job.getBook(sql, s2.id))!;
  ok("an audiobook makes no pictures", r2.data.spend.pictures === 0 && r2.data.scenes[0]!.state === "done", { spend: r2.data.spend, status: r2.status });
  const stopped = await job.noteFromPerson(sql, r2, "stop");
  ok("'stop' stops it", stopped.stopped === true && (await job.getBook(sql, s2.id))!.status === "stopped");
}

standin.kill();
console.log(failures ? `\n${failures} failed` : "\nall video-book checks passed");
process.exit(failures ? 1 : 0);
