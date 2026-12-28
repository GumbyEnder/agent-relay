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
const postgresProbe = process.env.BZ_VB_POSTGRES_PROBE === "1";
if (postgresProbe) {
  const db = new URL(process.env.DATABASE_URL ?? "");
  if (db.protocol !== "postgresql:" || db.hostname !== "127.0.0.1" || db.port !== "5432" ||
      db.username !== "postgres" || db.password || db.pathname !== "/beezilla_video_book_fixture" ||
      db.search !== "?sslmode=disable") throw new Error("Postgres probe requires the disposable loopback fixture");
}
const port = await freePort();
const standin: ChildProcess = spawn(process.execPath, ["scripts/standin-video-book-provider.mjs", "--port", String(port), "--log", LOG, "--voice-extra", "fixture", ...(postgresProbe ? ["--large-picture-probe", "1"] : [])], { stdio: ["ignore", "pipe", "inherit"] });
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
  BZ_VB_CLOCK_MS: "0",
});
if (!postgresProbe) delete process.env.DATABASE_URL;
delete process.env.BRAVE_API_KEY;
delete process.env.BZ_VB_VOICES;

// Only the local stand-in may receive a request. Chapter scenarios below replace this guard
// temporarily with their in-memory WEB responses, falling back to the same offline allowlist.
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === base || url.protocol === "data:") return nativeFetch(input, init);
  throw new Error(`Blocked non-fixture URL in the offline video-book suite: ${url.origin}`);
};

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

// ── VB6: source-aligned scene descriptions, default music and the Questions card ────────────────
{
  const { compactExactScenes } = await import("../src/lib/buzzy/videoBookExactPlan");
  const section = (name: string) => Array.from({ length: 85 }, (_, i) => `${name}${i + 1}${i === 84 ? "." : ""}`).join(" ");
  const parts = ["garden", "river", "hill"].map(section);
  const source = parts.join(" ");
  const proposed = parts.map((passage, i) => ({
    id: "s" + (i + 1), n: i + 1, title: ["Garden story", "River story", "Hill story"][i]!,
    summary: ["Garden summary", "River summary", "Hill summary"][i]!, emotion: ["hope", "wonder", "peace"][i]!,
    cast: ["actor-" + i], passage,
  }));
  const loose = compactExactScenes(source, proposed.map((s, i) => ({ ...s, passage: i === 1 ? s.passage.toUpperCase().replace(/[.]/g, "!") : s.passage })), "Source");
  ok("VB6: differently cased/punctuated proposed text maps to the matching scene without changing source words",
    loose.map(s => s.passage).join(" ") === source && loose[1]?.title === "River story" && loose[1]?.emotion === "wonder" &&
    JSON.stringify(loose[1]?.cast) === JSON.stringify(["actor-1"]), loose);
  const positional = compactExactScenes(source, proposed.map(s => ({ ...s, passage: "no match" })), "Source");
  ok("VB6: missing metadata matches fall back in source order, not onto the first scene",
    positional.map(s => s.title).join("|") === "Garden story|River story|Hill story" &&
    positional[1]?.summary === "River summary" && positional[2]?.emotion === "peace" &&
    positional.every((s, i) => JSON.stringify(s.cast) === JSON.stringify(["actor-" + i])) &&
    positional.map(s => s.passage).join(" ") === source, positional);
  const duplicates = compactExactScenes(source, proposed.map(s => ({ ...s, title: "One title" })), "Source");
  ok("VB6: every chapter title is distinct even when the planner repeats a title",
    new Set(duplicates.map(s => s.title.toLowerCase())).size === duplicates.length && duplicates.map(s => s.passage).join(" ") === source, duplicates);
  const gap = compactExactScenes(source, proposed.slice(0, 1), "Source");
  ok("VB6: source-only tail does not reuse the first scene's title, cast, summary or emotion",
    gap[1]?.title !== "Garden story" && gap[1]?.summary !== "Garden summary" && gap[1]?.emotion === "" &&
    gap[1]?.cast.length === 0 && gap.map(s => s.passage).join(" ") === source, gap);
  const plan = VB.cleanPlan({ pillars: { music: "No music" } }, "An audiobook", "Example");
  ok("VB6: a planner's silence guess cannot turn off the default music",
    plan.pillars.music !== "No music" && /instruments/i.test(plan.pillars.music), plan.pillars.music);
  const questions = { questions: [
    { id: "q1", ask: "Who is it for?", why: "I'm going with: Teens", options: ["Teens", "Adults"] },
    { id: "q2", ask: "What music?", why: "I'm going with: quiet harp", options: ["Harp", "Strings"] },
  ] } as import("../src/lib/buzzy/videoBook").BookData;
  const card = VB.questionsText(questions);
  ok("VB6: the Questions card shows each actual guess next to its question",
    card.includes("I'm going with: Teens") && card.includes("I'm going with: quiet harp"), card);
  const choice = (VB as typeof VB & { explicitBookMusic?: (words: string, answer?: boolean) => boolean | undefined }).explicitBookMusic;
  ok("VB6: explicit user music instructions, not quoted source, govern music",
    !!choice && choice("Make an audiobook without background music") === false &&
    choice("No music, please.") === false && choice("Remove the music.") === false &&
    choice("Make a book from the line “No music.”") === undefined &&
    choice("Make a book from the line 'No music.'") === undefined &&
    choice("Add music.") === true && choice("None", true) === false && choice("quiet harp", true) === true);
  const data = { ...plan, research: { notes: [], sources: [], searches: 0 }, spend: VB.emptySpend(), written: {}, log: [], inbox: [],
    scenes: [{ id: "s1", n: 1, title: "Example", summary: "", emotion: "", cast: [], beats: [], shots: [], state: "done" as const,
      music: { assetId: 1, url: "/music.mp3", seconds: 20, prompt: "harp" } }] };
  const withMusic = VB.buildTimeline("example", data);
  const withoutMusic = VB.buildTimeline("example", { ...data, musicOff: true } as typeof data);
  ok("VB6: default timeline plays music; explicit opt-out removes it without deleting the made piece",
    withMusic.music.length === 1 && withoutMusic.music.length === 0 && !!data.scenes[0]?.music, { withMusic: withMusic.music, withoutMusic: withoutMusic.music });
}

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
// Owner, 23 Dec 2026: an audiobook here is sound AND pictures; sound only is their own words.
ok("an audiobook means sound and pictures", VB.videoBookAsk("make an audiobook about stoicism")?.wants === "videobook");
ok("talk about audiobooks starts no book", VB.videoBookAsk("Tell me about audiobooks") === null &&
  VB.videoBookAsk("I watched a great documentary yesterday") === null && VB.videoBookAsk("I love a good documentary. Make me one about bees")?.sure === true);
ok("a subject about radio or audio-only is not sound only", ["Make a video book about the history of radio drama", "Make a video book about audio-only podcasts"]
  .every((m) => !VB.soundOnlyAsked(m) && VB.videoBookAsk(m)?.wants === "videobook"));
ok("asking for a drama or no pictures is sound only", ["Turn the book of Ruth into an audio drama", "An audiobook of Ruth, audio only", "stop making pictures please", "I don't want any pictures."]
  .every((m) => VB.soundOnlyAsked(m)) && !VB.soundOnlyAsked("Don't make the pictures so dark"));
ok("a Bible passage with pictures keeps them", VB.videoBookAsk("Make Psalm 23 as audio with pictures")?.wants === "videobook" &&
  VB.videoBookAsk("I want to listen to Psalm 23")?.wants === "audiobook");
ok("sound only when they say so", [
  "make an audiobook about stoicism, audio only", "make an audiobook of Ruth, just the audio", "an audiobook with no pictures please",
  "make me a radio drama about Jonah", "make an audiobook of Psalm 23, audio with no video",
].every((w) => VB.videoBookAsk(w)?.wants === "audiobook"));
ok("a picture rule is not a sound-only ask", [
  "make an audiobook of Genesis 1, no pictures of God's face", "make just an audio book about bees",
  "make an audiobook of Ruth without images showing blood",
].every((w) => VB.videoBookAsk(w)?.wants === "videobook"));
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
  ok("they asked for sound only: sound only", VB.chooseFormat(est, 1000, "audiobook") === "audiobook");
  ok("a budget short of the whole video book still keeps the pictures", VB.chooseFormat(est, by.videobook!.dollars - 1, null) === "videobook" && VB.chooseFormat(est, 1, "videobook") === "videobook");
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
  const pair = VB.shotsFromBeats({ id: "same-subject", beats: [
    { id: "p1", say: "From the deck Jonah watches the sea and turns to the sailors around him.", who: "narrator", picture: "Jonah looks up.", cast: ["jonah"], focus: "Jonah’s upturned face", visualBeat: "p1" },
    { id: "p2", say: "Across the deck Jonah hears the crew calling from the bow of the ship.", who: "narrator", picture: "A nearer portrait.", cast: ["jonah"], focus: "Jonah's upturned face", visualBeat: "p2" },
  ] });
  ok("consecutive shots with the same intended subject switch to a real cutaway", pair.length === 2 && pair[0]!.focusWords !== pair[1]!.focusWords && pair[1]!.cast.length === 0 && pair[1]!.prompt.includes("Do not center the prior subject"), pair);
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
  const zr = Motion.cropAt({ type: "push", focus: { x: 0.5, y: 0.4, w: 0.2, h: 0.2 } }, 0.9, 2048, 1152, 1920, 1080);
  ok("the camera never waits: the last tenth of a shot moves as much as every other", Math.abs(Math.log(zr.w / z1.w) - Math.log(z0.w / z1.w) / 10) < 1e-6 && zr.w > z1.w, { z0, zr, z1 });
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
  const { divineName, bibleRef, passageBeats, isBookControl, asksToGo } = await import("../src/lib/buzzy/videoBookJob");
  ok('"the LORD", never Yahweh', divineName("Yahweh spoke. The word of Yahweh came. O Yahweh, hear! Thus says the Lord Yahweh. Yahweh's hand.") === "The LORD spoke. The word of the LORD came. O LORD, hear! Thus says the Lord GOD. The LORD's hand.", divineName("Yahweh spoke. The word of Yahweh came. O Yahweh, hear! Thus says the Lord Yahweh. Yahweh's hand."));
  ok("keep going in the person's own words is a go-ahead, and a change with it is still a note",
    ["Okay, keep going,", "Can you keep going with the audiobook?", "Continue with my audiobook."].every((w) => isBookControl(w))
    && !isBookControl("Keep going but make the narrator softer")
    && ["Keep going, no music", "Keep going, but read the line more slowly"].every((w) => asksToGo(w))
    && !["Keep going, but only after I approve", "Yes, continue the story with a dragon"].some((w) => asksToGo(w)));
  ok("a verse range said in words is not read as the whole chapter",
    bibleRef("Make an audiobook of Ruth 1, verses 14 to 18, word for word", true) === "ruth 1:14-18"
    && bibleRef("Read Ruth chapter 1 verses 14-18", true) === "ruth 1:14-18" && bibleRef("Ruth 1 verse 16", true) === "ruth 1:16"
    && bibleRef("Read Ruth 1, from verse 14 to verse 18", true) === "ruth 1:14-18" && bibleRef("Ruth 1 verses 14 through verse 18", true) === "ruth 1:14-18");
  ok("Scripture references are found", bibleRef("Ezekiel 1 (World English Bible)") === "ezekiel 1" && bibleRef("the book of Jonah") === "jonah 1" && bibleRef("Psalm 23") === "psalms 23" && bibleRef("a book about cats") === null);
  ok("a video book about a person's vision is not an exact chapter request",
    bibleRef("Make me a video book of Ezekiel's vision by the river", true) === null
    && bibleRef("Make the book of Ezekiel as a video", true) === "ezekiel 1"
    && bibleRef("Make a video book of Ezekiel chapter 1", true) === "ezekiel 1");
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

// The final capacity pass must retain the actual narrator, and reserve voice slots for a group.
{
  const cast = VB.cleanPlan({
    cast: [
      { id: "narrator-voice", name: "The narrator's voice", speaks: true, voice: "female" },
      { id: "mariners", speaks: true, group: true, gender: "male", direction: "warm, expressive" },
      { id: "jonah", speaks: true, gender: "male", direction: "calm, measured" },
    ],
    scenes: [{ cast: ["mariners", "jonah"] }],
  }, "Jonah 1", "Jonah 1");
  const known = VB.DEFAULT_VOICES.filter((v) => ["marin", "ballad", "echo", "verse"].includes(v.name));
  const plan = VB.enforceBookVoiceCapacity(cast.cast, cast.scenes, known, { [VB.NARRATOR]: cast.narratorVoice! });
  const group = cast.cast[0]!.groupVoices!;
  ok("cap reserves the selected female narrator and gives the Mariners distinct slots after Jonah",
    plan.narrator === "marin" && cast.cast.length === 2 && group.length === 2 &&
    new Set([plan.narrator, cast.cast[1]!.voice, ...group]).size === 4, { plan, group });
}

// ── WEB quote attribution, divine grammar and ensemble voices ──────────────────────────────────
{
  const { divineName, passageBeats, passageSpeechContext, mixGroupPcm16, wavFromPcm16 } = await import("../src/lib/buzzy/videoBookJob");
  const { compactExactScenes, quoteStateAtWordBoundaries } = await import("../src/lib/buzzy/videoBookExactPlan");
  const web = JSON.parse(readFileSync(new URL("./fixtures/video-book-web.json", import.meta.url), "utf8")) as {
    jonah1: string[]; ruth1: string[]; habakkuk3v2: string; psalms8v1: string; psalms23v1: string; psalms23: string[]; genesis15v8: string; samuel1_23v10: string;
  };
  const beat = (say: string, who: string, index: number) => ({ id: `b${index}`, say, who, picture: `Shot ${index}`, cast: [who], focus: "faces" });
  const castByVerse: Record<number, string> = { 2: "lord", 6: "captain", 7: "mariners", 8: "mariners", 9: "jonah", 10: "mariners", 11: "mariners", 12: "jonah", 14: "mariners" };
  const passage = divineName(web.jonah1.join(" "));
  const hints = web.jonah1.flatMap((verse, i) => {
    const parts = i === 7 ? divineName(verse).split(/(?<=occupation\?) /) : [divineName(verse)];
    return parts.map((say, j) => beat(say, j ? VB.NARRATOR : castByVerse[i + 1] ?? VB.NARRATOR, (i + 1) * 10 + j));
  });
  const fullJonahCast = VB.cleanPlan({cast:[
    {id:"jonah",name:"Jonah",kind:"person",speaks:true},
    {id:"captain",name:"Captain",kind:"person",speaks:true},
    {id:"mariners",name:"Mariners",kind:"person",speaks:true,group:true},
    {id:"lord",name:"The LORD",kind:"person",speaks:true},
  ]}, "Jonah", "Jonah").cast;
  const jonahScope = new Set(fullJonahCast.map(v=>v.id));
  const got = VB.splitSpeechBeats(hints, { exact: true, cast: fullJonahCast, sceneCast: jonahScope });
  const fallback = passageBeats(passage, hints.map((b, i) => i ? b : { ...b, say: b.say.replace("Now ", "") }), {cast:fullJonahCast,sceneCast:jonahScope});
  const words = (t: string) => t.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [];
  const expected = web.jonah1.flatMap((v, i) => divineName(v).split(/[“”]/).flatMap((part, j) =>
    words(part).map((w) => [j % 2 ? castByVerse[i + 1] : VB.NARRATOR, w])));
  const spoken = (lines: typeof got) => lines.flatMap((b) => words(b.say).map((w) => [b.who, w]));
  ok("exact Jonah 1 model split: every word once, in order, spoken by its intended character", JSON.stringify(spoken(got)) === JSON.stringify(expected));
  ok("exact Jonah 1 deterministic fallback: positional speaker cues, every word once, in order", JSON.stringify(spoken(fallback)) === JSON.stringify(expected));
  ok("Jonah 1:8's questions stay with the Mariners past the original beat boundary", got.some((b) => b.id === "b81" && b.who === "mariners" && b.say.includes("Of what people are you?")));
  const straight = VB.splitSpeechBeats([
    { ...beat(`He said, "It’s a sailor’s ‘good day.’`, "captain", 1), quoteSpeakers: ["captain"] },
    { ...beat(`Don't worry." Jonah answered, "I am ready." The crew waited.`, "narrator", 2), focus: "Jonah answers the crew", cast: ["jonah"], quoteSpeakers: ["jonah"] },
  ], { exact: true });
  ok("ASCII-quote carry, nested single quotes, apostrophes and a second speaker", JSON.stringify(straight.map(({ who, say }) => [who, say])) === JSON.stringify([
    ["narrator", "He said,"], ["captain", '"It’s a sailor’s ‘good day.’'], ["captain", 'Don\'t worry."'],
    ["narrator", "Jonah answered,"], ["jonah", '"I am ready."'], ["narrator", "The crew waited."],
  ]), straight);
  // QA of #810 (buzzygrok, 17080): a quote that crossed a scene boundary lost its voice — the
  // continuation read as the narrator's, and the closing mark at the scene start opened a phantom
  // quote that shifted the scene's quoteSpeakers hints. The carry threads the walk between scenes.
  const sceneOne = [{ ...beat("And Naomi said, “Call me not Naomi,", "narrator", 1), quoteSpeakers: ["naomi"] }];
  const sceneTwo = [
    { ...beat("call me Mara; for the Lord has dealt very bitterly with me.”", "narrator", 2), quoteSpeakers: [] },
    { ...beat("Then she said, “Only return.”", "narrator", 3), quoteSpeakers: ["ruth"] },
  ];
  const carryEnd = { open: false, speaker: "" };
  VB.splitSpeechBeats(sceneOne, { carryOut: carryEnd });
  ok("a scene that ends mid-quote hands the next scene the open speaker", carryEnd.open && carryEnd.speaker === "naomi", carryEnd);
  const carried = VB.splitSpeechBeats(sceneTwo, { carry: carryEnd });
  ok("a quote crossing a scene boundary keeps its speaker", carried.some((b) => b.who === "naomi" && /call me Mara/.test(b.say)) && carried.some((b) => b.who === "ruth" && /Only return/.test(b.say)), carried.map((b) => [b.who, b.say]));
  const fresh = VB.splitSpeechBeats(sceneTwo);
  ok("without the carry the continuation read as narration (the bug this pins)", fresh.some((b) => b.who === "narrator" && /call me Mara/.test(b.say)), fresh.map((b) => [b.who, b.say]));
  const join = VB.shotsFromBeats({ id: "s1", beats: straight });
  ok("all fragments keep their original visual beat, even when short", join.filter((s) => !s.closer).length === 2 &&
    join[0]!.prompt === "Shot 1" && join[0]!.beats.length === 2 &&
    join[1]!.prompt === "Shot 2" && join[1]!.beats.length === 4, join);
  const bare = (text: string) => text.replace(/["“”.?!,:;]/g, "");
  const castFor = (names: string[], group?: string) => VB.cleanPlan({ cast: names.map(name => ({
    id: name.toLowerCase(), name, speaks: true, kind: "person", group: name === group,
  })) }, "Source", "Source").cast;
  type BookData = import("../src/lib/buzzy/videoBook").BookData;
  type Scene = import("../src/lib/buzzy/videoBook").Scene;
  const jonahCast = castFor(["Jonah", "Sailors", "Captain"], "Sailors");
  const jonahSource = divineName(web.jonah1.join(" "));
  const missing = { id: "s1", n: 1, title: "Jonah 1", summary: "", emotion: "", cast: [], passage: "no model match" };
  const compacted = compactExactScenes(jonahSource, [missing], "Jonah 1");
  const states = quoteStateAtWordBoundaries(jonahSource.split(/\s+/));
  let consumed = 0;
  ok("Jonah 1 WEB makes six scenes, all cuts outside quotations and every source word retained", compacted.length === 6 &&
    compacted.every(sc => { consumed += sc.passage!.split(/\s+/).length; const q = states[consumed]; return q && !q.double && !q.single; }) &&
    compacted.map(sc => sc.passage).join(" ") === jonahSource);
  const longQuote = "“" + Array.from({ length: 240 }, (_, i) => "speech" + i).join(" ") + ".”";
  const longSource = "Before. " + longQuote + " " + "Narration. ".repeat(70).trim();
  const longPlan = compactExactScenes(longSource, [missing], "Long speech");
  ok("a single quote longer than the target remains in one scene",
    longPlan.some(scene => scene.passage?.includes(longQuote)) && longPlan.map(scene => scene.passage).join(" ") === longSource);
  const verse8 = divineName(web.jonah1[7]!), verse14 = divineName(web.jonah1[13]!);
  for (const [verse, passage] of [[8, verse8], [14, verse14]] as const) {
    const beforeQuote = passage.slice(0, passage.indexOf("“")).trim();
    const quote = passage.slice(passage.indexOf("“"));
    const masked = passageBeats(passage, [beat(bare(beforeQuote), VB.NARRATOR, 1), beat(bare(quote), "sailors", 2)], { cast: jonahCast, source: { prefix: divineName(web.jonah1.slice(0, verse - 1).join(" ")) } });
    ok("Jonah 1:" + verse + ": narrator tag, sailors read the whole quote with source punctuation",
      masked.filter(line => line.who === VB.NARRATOR).map(line => line.say).join(" ") === beforeQuote &&
      masked.filter(line => line.who === "sailors").map(line => line.say).join(" ") === quote, masked);
    for (const line of masked) console.log("JONAH 1:" + verse + " " + (line.who === "sailors" ? "Sailors" : "Narrator") + ": " + line.say);
    const boundary = verse === 8 ? "Where do you" : "don’t let us";
    const cut = passage.indexOf(boundary);
    const prev = { n: 1, passage: passage.slice(0, cut).trim(), beats: [beat("Already spoken", "sailors", 1)] } as Scene;
    const next = { n: 2, passage: passage.slice(cut), beats: [] } as unknown as Scene;
    const book = { sourceText: passage, scenes: [prev, next] } as unknown as BookData;
    const context = passageSpeechContext(book, next);
    const continuation = passageBeats(next.passage!, [beat(bare(next.passage!), VB.NARRATOR, 1)], { source: context, cast: jonahCast });
    ok("legacy Jonah 1:" + verse + " scene starts inside the source quote and keeps the sailors' voice",
      !!context.continuation && continuation.every(line => line.who === "sailors") && continuation.map(line => line.say).join(" ") === next.passage);
  }

  const ruth = divineName(web.ruth1.join(" "));
  const ruthCast = castFor(["Naomi", "Ruth", "Orpah", "Bethlehem women"], "Bethlehem women");
  ruthCast.find(role => role.id === "orpah")!.speaks = false; // The source still identifies a line shared with Ruth.
  const expectedVoices = ["naomi", "ruth+orpah", "naomi", "naomi", "ruth", "bethlehem-women", "naomi"];
  const ruthModel: ReturnType<typeof beat>[] = [];
  const expectedRuth: Array<{ words: string; who: string }> = [];
  let prevEnd = 0;
  for (const [i, match] of Array.from(ruth.matchAll(/“[^”]*”/g)).entries()) {
    const at = match.index!;
    const tag = ruth.slice(prevEnd, at).trim();
    if (tag) { expectedRuth.push({ words: tag, who: VB.NARRATOR }); ruthModel.push(beat(bare(tag), VB.NARRATOR, ruthModel.length)); }
    const who = expectedVoices[i]!;
    expectedRuth.push({ words: match[0], who });
    const first = match[0].split(/(?<=[.!?])\s+/);
    first.forEach((part, k) => ruthModel.push(k ? beat(bare(part), VB.NARRATOR, ruthModel.length) : {
      ...beat(bare(part), who === "ruth+orpah" ? "ruth" : who, ruthModel.length),
      quoteMembers: [who === "ruth+orpah" ? ["ruth","orpah"] : [who]],
    }));
    prevEnd = at + match[0].length;
  }
  const lastTag = ruth.slice(prevEnd).trim();
  expectedRuth.push({ words: lastTag, who: VB.NARRATOR });
  ruthModel.push(beat(bare(lastTag), VB.NARRATOR, ruthModel.length));
  const ruthAudio = passageBeats(ruth, ruthModel, { cast: ruthCast });
  const actualRuth = ruthAudio.flatMap(line => words(line.say).map(w => [line.speakers?.join("+") || line.who, w]));
  const wantedRuth = expectedRuth.flatMap(line => words(line.words).map(w => [line.who, w]));
  ok("Ruth 1 WEB preserves punctuation and assigns every word to the source speaker even when model punctuation is removed",
    ruthAudio.map(line => line.say).join(" ") === ruth && JSON.stringify(actualRuth) === JSON.stringify(wantedRuth),
    { mismatches: actualRuth.map((pair, i) => [pair, wantedRuth[i]]).filter(([a, b]) => JSON.stringify(a) !== JSON.stringify(b)).slice(0, 8) });
  ok("Ruth and Orpah share their reply; the reporting tag stays with the narrator",
    ruthAudio.some(line => line.say.includes("No, but we will return") && line.who === VB.NARRATOR && line.speakers?.join("+") === "ruth+orpah") &&
    ruthAudio.some(line => line.say.endsWith("They said to her,") && line.who === VB.NARRATOR && !line.speakers));

  const followThrough = VB.splitSpeechBeats([beat('Still with you.” She replied, “Here is my reply.”', VB.NARRATOR, 21)], {
    exact: true, source: { continuation: { tag: "", who: "ruth" } },
    model: [{ ...beat("Still with you. She replied, Here is my reply.", VB.NARRATOR, 22), quoteSpeakers: ["orpah"] }],
  });
  ok("a carried quote leaves the first local model speaker hint for the new quotation",
    followThrough[0]?.who === "ruth" && followThrough[1]?.who === VB.NARRATOR && followThrough[2]?.who === "orpah", followThrough);

  const names = castFor(["Mary", "Mary Magdalene", "Jane", "Mary Jane", "Ruth"]);
  const namedLines = VB.splitSpeechBeats([beat('Mary Magdalene said, “The first.” Mary Jane and Ruth said, “Together.” Jane said, “Mine next.”', VB.NARRATOR, 23)],
    { exact: true, cast: names }).filter(line => line.say.startsWith("“"));
  ok("longer names outrank nested cast names without swallowing distinct group members",
    namedLines[0]?.who === "mary-magdalene" && namedLines[1]?.speakers?.slice().sort().join("+") === "mary-jane+ruth" && namedLines[2]?.who === "jane", namedLines);

  for (const { text, who, count } of [
    { text: '“Go,” said Naomi, “for I will return.”', who: "naomi", count: 2 },
    { text: 'Jonah said, “Listen.” “Go,” he said, “for I will return.”', who: "jonah", count: 3 },
    { text: '“Go,” Naomi said, “for I will return,” and she wept.', who: "naomi", count: 2 },
  ]) {
    const speech = VB.splitSpeechBeats([beat(text, VB.NARRATOR, 24)], { exact: true, cast: [
      {id:"naomi",name:"Naomi",gender:"female",speaks:true},
      {id:"jonah",name:"Jonah",gender:"male",speaks:true},
    ] });
    const quotes = speech.filter(line => line.say.startsWith("“"));
    ok("both halves keep the source speaker: " + text,
      quotes.length === count && quotes.every(line => line.who === who) &&
      speech.filter(line => !line.say.startsWith("“")).every(line => line.who === VB.NARRATOR));
  }
  const postTag = VB.splitSpeechBeats([beat('“We will go,”', VB.NARRATOR, 24), beat("said Orpah and Ruth.", VB.NARRATOR, 25)],
    { exact: true, cast: ruthCast });
  ok("a following inverted reporting tag names both shared speakers without model hints, and the tag stays narration",
    postTag[0]?.speakers?.slice().sort().join("+") === "orpah+ruth" && postTag[1]?.who === VB.NARRATOR && !postTag[1]?.speakers, postTag);

  const pronounCast = castFor(["Naomi", "Jonah"]).map(role => ({ ...role, gender: role.id === "naomi" ? "female" as const : "male" as const }));
  const pronounLines = VB.splitSpeechBeats([beat('Naomi said, “First.” She said to them, “Second.” Jonah said, “Third.” She said, “Unknown.”', VB.NARRATOR, 26)],
    { exact: true, cast: pronounCast });
  const pronounQuotes = pronounLines.filter(line => line.say.startsWith("“"));
  ok("an unhinted singular pronoun keeps the previous speaker only when the cast metadata fits",
    pronounQuotes.map(line => line.who).join(",") === ["naomi", "naomi", "jonah", VB.NARRATOR].join(",") &&
    pronounLines.filter(line => !line.say.startsWith("“")).every(line => line.who === VB.NARRATOR), pronounLines);

  // The live model's full cast includes deceased family, a divine role, and the
  // woman who has already left. Neither false ensemble hint is authoritative.
  const fullRuthCast = castFor(["Elimelech","Chilion","The LORD","Orpah","Mahlon","Naomi","Ruth","Women of Bethlehem"], "Women of Bethlehem");
  const fullModel = ruthModel.map(b => b.say.includes("No but we will return") ? { ...b, who: "chilion", quoteMembers: [["orpah","ruth","chilion","the-lord"]] }
    : b.say.includes("Is this Naomi") ? { ...b, who: "orpah", quoteMembers: [["women-of-bethlehem","orpah","the-lord"]] } : b);
  const handoff = passageBeats(ruth, fullModel, { cast: fullRuthCast, sceneCast: new Set(["naomi","ruth","orpah","women-of-bethlehem"]) });
  const town = passageBeats(divineName(web.ruth1[18]!), fullModel.slice(-8), {
    cast:fullRuthCast, sceneCast:new Set(["naomi","ruth","women-of-bethlehem","the-lord"]),
  });
  ok("Ruth 1:10 names only Orpah and Ruth despite dead relatives and the divine role in the full cast",
    handoff.some(b => b.say.includes("we will return") && b.speakers?.slice().sort().join("+") === "orpah+ruth"), handoff);
  ok("Ruth 1:19 voices only the Women of Bethlehem, never Orpah or the divine role",
    town.some(b => b.say.includes("Is this Naomi") && b.who === "women-of-bethlehem" && !b.speakers), town);
  const unnamed = VB.splitSpeechBeats([beat('Mahlon died. Orpah went back. They asked, “Who is there?”', VB.NARRATOR, 29)],
    { exact: true, cast: fullRuthCast, model: [beat("Mahlon died Orpah went back They asked Who is there", "the-lord", 30)] });
  ok("an unidentified plural speaks in one neutral crowd voice instead of guesses from nearby cast", unnamed.at(-1)?.who === VB.NEUTRAL_CROWD && !unnamed.at(-1)?.speakers, unnamed);
  for (const line of [...handoff.filter(b => !b.say.includes("Is this Naomi")), ...town.filter(b=>b.say.includes("Is this Naomi"))].filter(b => b.say.startsWith("“") || b.who !== VB.NARRATOR || b.speakers?.length)) {
    console.log("RUTH 1 " + (line.speakers?.join(" and ") || line.who) + ": " + line.say);
  }

  // WEB Acts 4:19–24 excerpts (source: https://ebible.org/engwebp/ACT04.htm).
  const acts1 = 'But Peter and John answered them, “Whether it is right in the sight of God to listen to you rather than to God, judge for yourselves.”';
  const acts2 = 'When they heard it, they lifted up their voice to God with one accord and said, “O Lord, you are God, who made the sky, the earth, the sea, and all that is in them;';
  const actsCast = VB.cleanPlan({cast:[
    {id:"peter",name:"Peter",speaks:true,kind:"person"}, {id:"john",name:"John",speaks:true,kind:"person"},
    {id:"god",name:"God",speaks:true,kind:"person"}, {id:"pilate",name:"Pilate",speaks:true,kind:"person"},
    {id:"temple",name:"Temple",speaks:true,kind:"place"}, {id:"scroll",name:"Scroll",speaks:true,kind:"object"},
  ]},"Acts","Acts").cast;
  const actsBeats = VB.splitSpeechBeats([beat(acts1,VB.NARRATOR,30),beat(acts2,VB.NARRATOR,31)], {
    exact:true,cast:actsCast,sceneCast:new Set(["peter","john","god","temple","scroll"]),
    model:[{...beat(bare(acts1),VB.NARRATOR,30),quoteMembers:[["peter","john","god","pilate","temple"]]},
      {...beat(bare(acts2),VB.NARRATOR,31),quoteMembers:[["god","pilate","temple","scroll"]]}],
  });
  const actsQuotes=actsBeats.filter(b=>b.say.startsWith("“"));
  ok("Acts 4:19: only the two people named by the source speak together", actsQuotes[0]?.speakers?.join("+")==="peter+john",actsQuotes);
  ok("Acts 4:24: a prayer to God is a neutral crowd, never God's voice", actsQuotes[1]?.who===VB.NEUTRAL_CROWD && !actsQuotes[1]?.speakers,actsQuotes);
  for (const line of actsQuotes) console.log("ACTS 4 " + (line.speakers?.join(" and ") || line.who) + ": " + line.say);

  const unsupported = VB.splitSpeechBeats([beat('God was mentioned. He said, “It is late.”', VB.NARRATOR, 32)], {
    exact:true,cast:actsCast,sceneCast:new Set(["god"]),
    model:[{...beat("God was mentioned He said It is late",VB.NARRATOR,32),quoteMembers:[["god"]]}],
  });
  ok("a singular pronoun with no earlier speaker can use an eligible divine model hint", unsupported.at(-1)?.who==="god",unsupported);
  const angelCast = [...actsCast, ...castFor(["Angel"]).map(c=>({...c,gender:"male" as const}))];
  const angelLine = 'The angel said, “First.” He said, “Second.”';
  const angelFollowup = VB.splitSpeechBeats([beat(angelLine,VB.NARRATOR,33)], {
    exact:true,cast:angelCast,sceneCast:new Set(["angel","god"]),
    model:[{...beat(bare(angelLine),VB.NARRATOR,33),quoteMembers:[["angel"],["god"]]}],
  }).filter(b => b.say.startsWith("“"));
  ok("a divine model hint does not replace an earlier source-identified angel",
    angelFollowup.length===2 && angelFollowup.every(b=>b.who==="angel"),angelFollowup);

  const firstVerse = divineName(web.jonah1[0]!);
  const prayer = divineName(web.jonah1[13]!);
  const expectedPrayer = "Therefore they cried to the LORD, and said, “We beg you, LORD, we beg you, don’t let us die for this man’s life, and don’t lay on us innocent blood; for you, LORD, have done as it pleased you.”";
  ok("WEB Jonah 1:14: both vocatives are LORD; narrative Yahweh is the LORD", prayer === expectedPrayer, prayer);
  ok("WEB Habakkuk 3:2: both opening and sentence-final direct address", divineName(web.habakkuk3v2) === "LORD, I have heard of your fame. I stand in awe of your deeds, LORD. Renew your work in the middle of the years. In the middle of the years make it known. In wrath, you remember mercy.");
  ok("WEB Psalm 8:1: LORD, our Lord", divineName(web.psalms8v1) === "LORD, our Lord, how majestic is your name in all the earth, who has set your glory above the heavens!");
  ok("WEB Psalm 23:1: The LORD is my shepherd", divineName(web.psalms23v1) === "The LORD is my shepherd: I shall lack nothing.");
  ok("WEB Jonah 1:1, Genesis 15:8 and 1 Samuel 23:10: preserve possessive, Lord GOD, O LORD", firstVerse.startsWith("Now the LORD’s word") &&
    divineName(web.genesis15v8) === "He said, “Lord GOD, how will I know that I will inherit it?”" &&
    divineName(web.samuel1_23v10) === "Then David said, “O LORD, the God of Israel, your servant has surely heard that Saul seeks to come to Keilah, to destroy the city for my sake.");

  const psalm = divineName(web.psalms23.join(" "));
  const misleadingPsalm = web.psalms23.map((v, i) => beat(divineName(v), i % 2 ? "lord" : "the-narrators-voice", i + 1));
  const psalmLines = VB.splitSpeechBeats(misleadingPsalm, { exact: true });
  const psalmFallback = passageBeats(psalm, misleadingPsalm);
  ok("all six WEB Psalm 23 verses are genuine narration on both paths, even if model assigns characters",
    [psalmLines, psalmFallback].every((lines) => lines.every((b) => b.who === VB.NARRATOR) &&
      lines.map((b) => b.say).join(" ") === psalm));
  const aliasPlan = VB.cleanPlan({ cast: [
    { id: "narrator", name: "Narrator", speaks: true, voice: "female" },
    { id: "narrator-voice", name: "The Narrator’s Voice", speaks: true, voice: "male" },
    { id: "psalm-reader-wrapper", name: "The narrator's voice", speaks: true, voice: "deep" },
    { id: "jonah", name: "Jonah", speaks: true, voice: "deep" },
  ] }, "Psalm 23", "Psalm 23");
  ok("narrator aliases fold into the real slot; cast keeps only genuine characters and provider IDs",
    aliasPlan.narratorVoice === "marin" && aliasPlan.cast.length === 1 && aliasPlan.cast[0]!.id === "jonah" && !aliasPlan.cast[0]!.voice, aliasPlan);
  const aliasBeats = VB.cleanBeats({ beats: [
    { who: "narrator-voice", say: "One", picture: "Shot" },
    { who: "the narrator's voice", say: "Two", picture: "Shot" },
    { who: "narrator-2", say: "Three", picture: "Shot" },
  ] }, new Set(["narrator-voice", "the-narrators-voice", "narrator-2"]));
  ok("old narrator IDs and display-name aliases cannot become a separate speaking role", aliasBeats.length === 3 && aliasBeats.every((b) => b.who === VB.NARRATOR));
  const catalogue = VB.DEFAULT_VOICES;
  const reserved = new Set(["marin"]);
  ok("female, male and deep are directions, never IDs; a taken voice is skipped", [
    VB.resolveRoleVoice({voice: "female"}, catalogue, reserved, "narrator"),
    VB.resolveRoleVoice({voice: "male"}, catalogue, new Set(), "narrator"),
    VB.resolveRoleVoice({voice: "deep"}, catalogue, new Set(), "narrator"),
  ].every((v) => catalogue.some((c) => c.name === v) && v !== "marin"));
  ok("no free female voice leaves the narrator unassigned, never colliding or choosing a man's voice",
    VB.resolveRoleVoice({voice: "female"}, catalogue, new Set(catalogue.filter((v) => v.gender === "female").map((v) => v.name)), "narrator") === undefined);
  if (process.argv.includes("--print-jonah")) for (const b of psalmLines) console.log(`PSALM ${b.who}: ${b.say}`);

  const cleaned = VB.cleanPlan({ cast: [
    { id: "lord", name: "The LORD’s Voice", speaks: true, gender: "any", direction: "deep, resonant, majestic" },
    { id: "jonah", name: "Jonah", speaks: true, gender: "male", direction: "calm, measured" },
    { id: "captain", name: "Ship Master", speaks: true, gender: "male", direction: "dramatic, dynamic" },
    { id: "mariners", name: "Mariners", speaks: true, gender: "male", direction: "expressive, urgent", group: true },
  ] }, "Jonah 1", "Jonah 1");
  const cast = VB.castVoices(cleaned.cast, { gender: "male" }, VB.DEFAULT_VOICES);
  const group = cast.groupById.mariners ?? [];
  const allVoices = [cast.narrator, cast.byId.lord, cast.byId.jonah, cast.byId.captain, ...group];
  ok("tone matching casts Jonah 1 and does not give the divine voice a narrator's tone", cast.narrator === "cedar" &&
    cast.byId.lord === "ash" && cast.byId.jonah === "echo" && cast.byId.captain === "verse", cast);
  ok("Mariners get at least two exclusive voices, and groups persist through cleanPlan", cleaned.cast.at(-1)?.group === true &&
    group.length >= 2 && group.length <= 3 && new Set(allVoices).size === allVoices.length && group[0] === cast.byId.mariners, cast);
  const voiced = VB.castVoices([{ ...cleaned.cast[0]!, voice: "marin" }, ...cleaned.cast.slice(1)], { voice: "cedar" }, VB.DEFAULT_VOICES);
  ok("an explicitly chosen voice wins over tone matching", voiced.byId.lord === "marin", voiced);

  const samples = (value: number) => { const out = Buffer.alloc(4_800 * 2); for (let i = 0; i < 4_800; i++) out.writeInt16LE(value, i * 2); return out; };
  const mix = mixGroupPcm16([samples(32767), samples(32767), samples(32767)]);
  const wav = wavFromPcm16(mix);
  ok("three aligned voices enter at 0/40/80ms, with bounded levels and one playable PCM16 WAV",
    wav.toString("ascii", 0, 4) === "RIFF" && wav.readUInt32LE(24) === 24_000 && wav.readUInt32LE(40) === mix.length &&
    mix.length === (4800 + 1920) * 2 && mix.readInt16LE(0) === 10922 &&
    mix.readInt16LE(960 * 2) === 21845 && mix.readInt16LE(1920 * 2) === 32767);
  if (process.argv.includes("--print-jonah")) {
    for (const b of got) console.log(`JONAH ${b.who}: ${b.say}`);
    console.log("WEB " + [firstVerse, prayer, divineName(web.habakkuk3v2), divineName(web.psalms8v1), divineName(web.psalms23v1)].join("\nWEB "));
    console.log("CAST " + JSON.stringify(cast));
  }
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

// ── 8c. The picture prompt paints the moment, never the words (QA bug D, room 17135) ───────────
console.log("the picture prompt carries no spoken words:");
{
  const pillars: import("../src/lib/buzzy/videoBook").Pillars = {
    brand: "honey", palette: ["#F4C600", "#3B2F2F"], look: "realistic cinematic photographs, natural light",
    feel: "wonder", emotion: "wonder", writing: "spoken to one person, plain words", music: "warm strings",
    era: "a modern apiary", rules: ["no invented facts"],
  };
  const shot: import("../src/lib/buzzy/videoBook").Shot = {
    id: "s1-b1", beats: ["b1"], prompt: "a beekeeper lifting a frame from a hive, sunlight on the smoke",
    cast: [], focusWords: "the frame", move: { type: "pull" },
  };
  const scene = { n: 1, id: "s1", title: "The first frame", summary: "", emotion: "wonder", cast: [], beats: [], shots: [], state: "voiced" as const } as unknown as Parameters<typeof VB.shotPrompt>[1];
  const narration = "The beekeeper lifts the frame slowly, and the whole hive turns to look at him.";
  const prompt = VB.shotPrompt(shot, scene, pillars, [{ role: "sheet", name: "The Queen" }]);
  ok("the spoken words are never painted into the picture", !prompt.includes(narration) && !prompt.includes("beekeeper lifts the frame") && !/words being spoken/i.test(prompt), prompt.slice(0, 160));
  ok("the no-words clause stays", prompt.includes("No words, letters, numbers, captions or watermarks in the image."));
  ok("the moment is still described", prompt.includes("a beekeeper lifting a frame from a hive") && prompt.includes("The first frame"));
  const { __test: vbJob } = await import("../src/lib/buzzy/videoBookJob");
  ok("the scene writer never opens narration with a greeting", /Never open narration with a greeting/.test(vbJob.prompts.SCENE_SYSTEM));
}

// ── 8d. An unstarted sheet waits when the book is not running (QA bug E, room 17135 item 5) ────
// Two character-sheet cards spun WORKING for 25 min while the book sat at the $3 starter budget
// hold: the board card was told the player's display text, not the book's status, and every sheet
// without a picture read as "running". The board now gets the raw status and a held/stopped/failed
// book marks its unstarted sheets WAITING with what they wait for.
{
  console.log("unstarted sheet cards wait when the book is not running:");
  const cast = [{ id: "ezekiel", name: "Ezekiel", kind: "person", look: "an old prophet", head: "a weathered face", speaks: true, gender: "male", age: "old" }];
  const data = {
    v: 1,
    brief: { title: "Ezekiel", audience: "everyone" },
    pillars: { brand: "", palette: [], look: "warm", feel: "wonder", emotion: "awe", writing: "plain", music: "quiet", era: "", rules: [] },
    cast,
    scenes: [],
    questions: [],
  } as unknown as import("../src/lib/buzzy/videoBook").BookData;
  const sheet = (bookState?: string, heldFor?: string | null) =>
    VB.layoutBoard("vb_test_e", data, { x: 0, y: 0 }, bookState === undefined && heldFor === undefined ? {} : { bookState, heldFor })
      .cards.find((c) => c.id.includes("-cast-"))!;
  const running = sheet("running");
  ok("a running book still shows the sheet being made", running.state === "running" && running.body!.startsWith("Making the sheet…"), `${running.state} ${running.body}`);
  const heldBudget = sheet("held", "budget");
  ok("a budget hold waits, honestly", heldBudget.state === "waiting" && heldBudget.body!.startsWith("Waiting for the budget — made next when the book goes again"), `${heldBudget.state} ${heldBudget.body}`);
  ok("a quota hold says what it waits for", sheet("held", "quota").body!.includes("today's picture or music limit"));
  ok("a provider hold says what it waits for", sheet("held", "provider").body!.includes("Waiting for the picture maker"));
  ok("an unknown hold waits for the person's answer", sheet("held", null).body!.includes("Waiting for your answer"));
  ok("a stopped book's sheets wait", sheet("stopped").state === "waiting" && sheet("stopped").body!.includes("the book is stopped"));
  ok("a failed book's sheets wait", sheet("failed").state === "waiting" && sheet("failed").body!.includes("stopped by a problem"));
  ok("a finished book's sheets do not claim to be made", sheet("done").state === "waiting" && sheet("done").body!.includes("The book is finished"));
  const made = VB.layoutBoard("vb_test_e", { ...data, cast: [{ ...cast[0], sheet: { url: "/api/buzzy/assets/9" } }] } as unknown as import("../src/lib/buzzy/videoBook").BookData, { x: 0, y: 0 }, { bookState: "held", heldFor: "budget" })
    .cards.find((c) => c.id.includes("-cast-"))!;
  ok("a sheet that exists never waits", made.state === undefined, String(made.state));
  const omitted = VB.layoutBoard("vb_test_e", data, { x: 0, y: 0 }).cards.find((c) => c.id.includes("-cast-"))!;
  ok("no status given keeps the old running behaviour", omitted.state === "running", String(omitted.state));}

// ── 8e. Audiobook cast cards are voices rather than picture sheets (VB6 item 6) ───────────────
{
  const cast = [
    { id: "ruth", name: "Ruth", kind: "person", look: "a young woman", speaks: true, voice: "voice-a", direction: "warm and clear" },
    { id: "naomi", name: "Naomi", kind: "person", look: "an older woman", speaks: true },
    { id: "field", name: "Field", kind: "place", look: "a barley field", speaks: false },
  ];
  const data = {
    v: 1, brief: { title: "Ruth", audience: "everyone", format: "audiobook" },
    pillars: { brand: "", palette: [], look: "", feel: "calm", emotion: "awe", writing: "plain", music: "quiet", era: "", rules: [] },
    cast, scenes: [{ id: "s1", n: 1, title: "Ruth", summary: "", emotion: "", cast: ["ruth", "naomi", "field"], beats: [], shots: [], state: "planned" }],
    questions: [],
  } as unknown as import("../src/lib/buzzy/videoBook").BookData;
  const layout = (bookState: string, heldFor?: string) =>
    VB.layoutBoard("vb_test_audio", data, { x: 0, y: 0 }, { bookState, heldFor });
  for (const [state, heldFor] of [["running", undefined], ["held", "budget"], ["held", "quota"], ["held", "provider"], ["stopped", undefined], ["failed", undefined], ["done", undefined]] as const) {
    const drawn = layout(state, heldFor);
    const voices = drawn.cards.filter(c => c.id.includes("-cast-") && c.title.startsWith("Voice ·"));
    ok(`audiobook ${state}${heldFor ? "/" + heldFor : ""}: voices are plain, never waiting for a sheet`,
      voices.length === 2 && voices.every(c => c.kind === "note" && c.state === undefined && !c.url && !/sheet|made/i.test(c.body ?? "")) &&
      voices.some(c => c.title === "Voice · Ruth" && c.body?.includes("voice-a") && c.body.includes("warm and clear")) &&
      voices.some(c => c.title === "Voice · Naomi" && c.body?.includes("Not chosen yet")));
  }
  const drawn = layout("running");
  const heading = drawn.cards.find(c => c.id.endsWith("-title"))!;
  const player = drawn.cards.find(c => c.id.endsWith("-play"))!;
  ok("a named audiobook keeps the title and calls its player listen", heading.title === "Ruth" && player.title === "Ruth — listen");
  const untitled = (format: import("../src/lib/buzzy/videoBook").BookFormat) =>
    VB.layoutBoard("vb_test_audio", { ...data, brief: { ...data.brief, format, title: "" } }, { x: 0, y: 0 }).cards;
  const audioCards = untitled("audiobook");
  ok("an untitled audiobook falls back to Audiobook and listen",
    audioCards.find(c => c.id.endsWith("-title"))?.title === "Audiobook" && audioCards.find(c => c.id.endsWith("-play"))?.title === "Audiobook — listen");
  const videoCards = untitled("videobook");
  ok("an untitled video book still says Video book and watch",
    videoCards.find(c => c.id.endsWith("-title"))?.title === "Video book" && videoCards.find(c => c.id.endsWith("-play"))?.title === "Video book — watch");
  ok("a named audiobook area says Audiobook", drawn.cards.find(c => c.kind === "area")?.title === "Audiobook · Ruth");
  ok("an untitled audiobook area says Audiobook", audioCards.find(c => c.kind === "area")?.title === "Audiobook");
  ok("a video book keeps its area label", videoCards.find(c => c.kind === "area")?.title === "Video book · ");
  const place = drawn.cards.find(c => c.title === "Place · Field");
  ok("a silent audiobook cast member has no picture job, and its scene links stay", !!place && place.kind === "note" && place.state === undefined && !place.url &&
    drawn.links.filter(l => l.to.endsWith("-scene-1")).length === 3);
  const reused = { ...data, cast: [{ ...data.cast[0]!, sheet: { assetId: 9, version: 1, url: "/api/buzzy/assets/9" } }] };
  const voice = VB.layoutBoard("vb_test_audio", reused, { x: 0, y: 0 }, { bookState: "done" }).cards.find(c => c.id.includes("-cast-"))!;
  ok("a reused visual cast still has a voice-only audiobook card", voice.title === "Voice · Ruth" && voice.kind === "note" && !voice.url && voice.state === undefined);
  const visual = VB.layoutBoard("vb_test_audio", { ...reused, brief: { ...reused.brief, format: "videobook" } }, { x: 0, y: 0 }).cards.find(c => c.id.includes("-cast-"))!;
  ok("a visual book keeps its real character sheet", visual.title === "Character sheet · Ruth" && visual.kind === "image" && visual.url === "/api/buzzy/assets/9");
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
ok("the vision retelling keeps both planned chapters and original narration",
  row.data.brief.source.kind === "original" && JSON.stringify(row.data.scenes.map(s => s.title)) === JSON.stringify(["By the river", "The wheels"]));
ok("scene 1 made, scene 2 not", row.data.scenes[0]?.state === "done" && row.data.scenes[1]?.state !== "done", row.data.scenes.map((s) => s.state));

{
  const { bookTurnKind, plainBookReply } = await import("../src/lib/buzzy/videoBookTurn");
  ok("book updates render as plain Talk text",
    plainBookReply("*Narration:* Exact words. (I am going with this)") === "Narration: Exact words.");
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
  ok("bare animation continuation and stop do not go to a held book", continued === null && stopped === null);
  const heldBudget = await bookTurnKind({ ...opts, message, otherMaker: true, continuationOnly: true });
  const named = await bookTurnKind({ ...opts, message: "Continue the video book", otherMaker: true, continuationOnly: true });
  for (const [words, dollars] of [
    ["Let’s use $5 for it", 5], ["Let’s spend $10 on it", 10], ["OK, $10 is fine", 10], ["You can spend $20", 20],
    ["Sure, use $3", 3], ["Spend up to $10 on this", 10], ["Yes go ahead, $10", 10], ["I’ll give it $5", 5],
  ] as const) {
    const next = await bookTurnKind({ ...opts, message: words, otherMaker: true, continuationOnly: true });
    ok("natural budget keeps its amount and reaches the held book: " + words,
      next?.kind === "note" && next.row.id === started.id && next.row.status === "held" && job.budgetInWords(words) === dollars);
  }
  ok("explicit budget and a named book still reach the held book during animation continuation",
    heldBudget?.kind === "note" && heldBudget.row.status === "held" && heldBudget.row.id === started.id && named?.kind === "note");
  for (const offline of [false, true]) {
    let questions = 0;
    const classifyEdit = async () => { questions++; if (offline) throw new Error("stand-in model unavailable"); return true; };
    const mode = { ...opts, classifyEdit, lockdown: !offline };
    const media = ["Make me a video about volcanoes", "Create a short clip of birds", "Make me an animation of waves",
      "Generate a GIF of a lighthouse", "Make a 3D model of a race car", "Make a song about autumn", "Make a picture of the moon"];
    await sql`UPDATE buzzy_video_books SET status = 'running' WHERE id = ${started.id}`;
    for (const words of media) {
      const action = await bookTurnKind({ ...mode, message: words });
      ok((offline ? "model unavailable" : "Lockdown") + ": explicit standalone request stays separate: " + words, action === null);
    }
    const modeled = await bookTurnKind({ ...mode, message: "Make a 3D model of a race car", continuationOnly: true });
    const clip = await bookTurnKind({ ...mode, message: media[0]!, clipAsked: true });
    const edit = await bookTurnKind({ ...mode, message: "Make the music in scene 2 darker" });
    ok("standalone routing does not ask the model; scene edits remain with the book", modeled === null && clip === null && questions === 0 && edit?.kind === "note");
    await sql`UPDATE buzzy_video_books SET status = 'held' WHERE id = ${started.id}`;
  }
  const cover = await bookTurnKind({ ...opts, message: "make a separate GIF of the book cover",
    classifyEdit: async () => true, lockdown: true });
  ok("a separate GIF of the book cover goes to its own maker", cover === null);
  await sql`UPDATE buzzy_video_books SET status = 'failed' WHERE id = ${started.id}`;
  const failedRetry = await bookTurnKind({ ...opts, message: "keep going" });
  const failedMoney = await bookTurnKind({ ...opts, message: "Let’s use $5 for it", otherMaker: true, continuationOnly: true });
  ok("a failed book receives the retry and natural budget controls",
    failedRetry?.kind === "note" && failedRetry.row.status === "failed" &&
    failedMoney?.kind === "note" && failedMoney.row.id === started.id);
  await sql`UPDATE buzzy_video_books SET status = 'held' WHERE id = ${started.id}`;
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

// QA bug G (room 17139): the usage ledger's money is the meter's money. Every priced
// piece writes a bz_usage row with the price the meter counted; refused and failed
// attempts are rows at 0, never NULL-as-free; the pieces the ledger never had before
// (looks, voice, music, searches) are units 0, so no quota moved.
{
  const usage = await sql.query<Record<string, unknown>>(
    "SELECT scope, code, status, units, cost_usd FROM bz_usage WHERE user_id = $1",
    [userId],
  );
  const priced = usage.filter((r) => r.cost_usd !== null && r.cost_usd !== undefined);
  const total = priced.reduce((n, r) => n + Number(r.cost_usd), 0);
  const meter = VB.spentDollars(row.data.spend);
  ok(`the ledger's cost rows sum to the book's meter (${total.toFixed(2)} vs ${meter.toFixed(2)})`,
    Math.abs(total - meter) < 0.005, { total, meter, spend: row.data.spend });
  const pieces = usage.filter((r) => r.scope === "videobook");
  ok("the ledger's new pieces (looks, voice, music, searches) are all rows at units 0 — no quota moved",
    pieces.every((r) => Number(r.units) === 0), pieces.slice(0, 3));
  ok("every refused or failed attempt is a row at 0, never null-as-free",
    [...pieces, ...usage.filter((r) => r.code === "vb_plan")]
      .filter((r) => r.status !== "ok")
      .every((r) => r.cost_usd !== null && Number(r.cost_usd) === 0), "");
  const okPics = usage.filter((r) => r.scope === "image" && r.status === "ok").length;
  ok(`every picture the meter counted has one cost row (${okPics} vs ${row.data.spend.pictures})`,
    okPics === row.data.spend.pictures, { okPics, pictures: row.data.spend.pictures });
  const okLooks = usage.filter((r) => r.code === "look" && r.status === "ok").length;
  ok(`every look has one cost row (${okLooks} vs ${row.data.spend.looks})`,
    okLooks === row.data.spend.looks, { okLooks, looks: row.data.spend.looks });
  const voiceRows = usage.filter((r) => r.code === "voice" && r.status === "ok");
  const voiceSum = voiceRows.reduce((n, r) => n + Number(r.cost_usd), 0);
  const voiceMeter = (Number(row.data.spend.voiceSeconds) / 60) * VB.priceTable().voicePerMinute;
  ok(`the voice rows sum to the meter's voice line (${voiceSum.toFixed(4)} vs ${voiceMeter.toFixed(4)})`,
    Math.abs(voiceSum - voiceMeter) < 0.005, { voiceSum, voiceMeter, seconds: row.data.spend.voiceSeconds });
}

// A change of character: only that character's pictures are made again.
const before = calls().filter((x) => x.kind === "image").length;
if (postgresProbe) {
  const pictures = calls().filter(c => c.kind === "image");
  ok("Postgres and the delayed large gateway envelope store consecutive successful images",
    row.status === "done" && pictures.length >= 5 && row.data.scenes.flatMap(sc => sc.shots).every(shot => !!shot.picture)
      && pictures.every(image => Number(image.refs) <= 4), { pictures: pictures.length, status: row.status });
  process.exit(failures ? 1 : 0);
}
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
  const w2 = "Make an audiobook about stoic philosophy, audio only";
  const s2 = await job.startVideoBook({ userId, sessionId: `${sessionId}b`, words: w2, ask: VB.videoBookAsk(w2)!, brief: { ...brief, wants: "audiobook" } });
  ok("sound only asked for: sound only", s2.format === "audiobook");
  await job.settled(s2.id);
  const r2 = (await job.getBook(sql, s2.id))!;
  ok("sound only makes no pictures", r2.data.spend.pictures === 0 && r2.data.scenes[0]!.state === "done", { spend: r2.data.spend, status: r2.status });
  // Owner, 24 Dec 2026: "None of the books seem to have any video component". A sound-only book gets its
  // pictures on the person's press; its voices and music are kept, and nothing is spent before the press.
  const cost = job.addPicturesCost(r2);
  ok("a finished sound-only book says what its pictures would cost", cost != null && cost > 0, { cost, status: r2.status });
  const voicesOf = (row: typeof r2) => row.data.scenes.flatMap((s) => s.beats.flatMap((b) => (b.voice ? [`${b.id} ${b.voice.assetId}`] : [])));
  const added = structuredClone(r2);
  ok("their press adds pictures", await job.addPictures(sql, added) === true);
  job.kick(s2.id);
  await job.settled(s2.id);
  const r3 = (await job.getBook(sql, s2.id))!;
  ok("…it is a video book now, with a picture for every shot", r3.data.brief.format === "videobook" && r3.data.scenes.flatMap((s) => s.shots).length > 0 && r3.data.scenes.flatMap((s) => s.shots).every((x) => !!x.picture), { status: r3.status, held: r3.held_for, log: r3.data.log.slice(-4) });
  ok("…the voices it had are the ones it has", voicesOf(r2).length > 0 && voicesOf(r2).every((v) => voicesOf(r3).includes(v)), { before: voicesOf(r2), after: voicesOf(r3) });
  ok("…and there is nothing left to add", job.addPicturesCost(r3) === null);
  const stopped = await job.noteFromPerson(sql, r2, "stop");
  ok("'stop' stops it", stopped.stopped === true && (await job.getBook(sql, s2.id))!.status === "stopped");
}

// Replay the old model's bogus cast edit against a ready book. Psalm 23 was mislabeled by that model.
{
  const legacy = structuredClone(row);
  const web = JSON.parse(readFileSync(new URL("./fixtures/video-book-web.json", import.meta.url), "utf8")) as { psalms23: string[] };
  const psalm = job.divineName(web.psalms23.join(" "));
  const existing = legacy.data.scenes[0]!.beats.find((b) => b.who === VB.NARRATOR && b.voice)!.voice!;
  const alias = { id: "narrator-voice", name: "The narrator’s voice", kind: "person" as const, speaks: true,
    gender: "female" as const, look: "", head: "", age: "", voice: "female" };
  legacy.data.cast.push(alias);
  legacy.data.brief.source.kind = "text";
  const scene: import("../src/lib/buzzy/videoBook").Scene = {
    ...structuredClone(legacy.data.scenes[0]!),
    n: 3, id: "s3", title: "Psalm 23", passage: psalm, cast: [],
    beats: job.passageBeats(psalm).map((b) => ({ ...b, who: alias.id, voice: { ...existing } })),
  };
  scene.shots = scene.shots.map((s, i) => ({ ...s, beats: scene.beats[i] ? [scene.beats[i]!.id] : [] }));
  legacy.data.scenes.push(scene);
  const collect = (book: typeof legacy) => ({
    still: book.data.scenes.flatMap((s) => s.shots.map((shot) => shot.picture?.assetId)),
    music: book.data.scenes.map((s) => s.music?.assetId),
    castVoice: book.data.cast.filter((c) => c.id !== alias.id).map((c) => c.voice),
    castLines: book.data.scenes.flatMap((s) => s.beats.filter((b) => b.who !== VB.NARRATOR && b.who !== alias.id).map((b) => b.voice?.assetId)),
  });
  const readOnly = collect(legacy);
  const oldShape = structuredClone(legacy);
  oldShape.data.inbox = [{ at: new Date().toISOString(), words: "I would rather hear a female narrator." }];
  await job.__test.foldInbox(oldShape);
  ok("legacy model alias/descriptor is handled even without the direct phrase guard",
    oldShape.data.narratorVoice === "marin" && oldShape.data.scenes[2]!.beats.every((b) => b.who === VB.NARRATOR && !b.voice));
  const calledBefore = calls().length;
  await job.noteFromPerson(sql, legacy, "Make the narrator a woman’s voice");
  await job.settled(legacy.id);
  const after = (await job.getBook(sql, legacy.id))!;
  const newCalls = calls().slice(calledBefore);
  const voiced = newCalls.filter((c) => c.kind === "audio");
  ok("legacy cast-shaped edit picks a real female narrator voice; narrator aliases are not cast",
    after.data.narratorVoice === "marin" && !after.data.cast.some((c) => VB.isNarratorAlias(c.id) || VB.isNarratorAlias(c.name)));
  ok("all six Psalm 23 verses are re-recorded in that female narrator's voice only, in order",
    after.status === "done" && after.data.scenes[2]?.beats.every((b) => b.who === VB.NARRATOR && !!b.voice && b.voice.assetId !== existing.assetId) === true &&
    after.data.scenes[2]!.beats.map((b) => b.say).join(" ") === psalm &&
    voiced.length === after.data.scenes.flatMap((s) => s.beats).filter((b) => b.who === VB.NARRATOR).length &&
    voiced.every((c) => c.voice === "marin"), { status: after.status, voiced, error: after.error });
  ok("a narrator edit preserves pictures, music, and every other speaking role’s voice and recorded line",
    JSON.stringify(readOnly) === JSON.stringify(collect(after)) && !newCalls.some((c) => c.kind === "image" || c.kind === "music"));
  row = after;
}

// Run the actual worker line path against the stand-in, without opening a second production book.
{
  const ensemble = structuredClone(row);
  const group = { id: "mariners", name: "Mariners", kind: "person" as const, speaks: true,
    group: true, gender: "male" as const, look: "", head: "", age: "", voice: "ballad", groupVoices: ["ballad", "echo"] };
  ensemble.data.cast.push(group);
  const sc = {
    ...ensemble.data.scenes[0]!, n: 90, id: "s90", state: "written" as const, shots: [],
    beats: [{ id: "b1", who: group.id, say: "Come, let us cast lots to find out what happened here today.", picture: "The sailors", cast: [group.id], focus: "faces" }],
  };
  ensemble.data.scenes = [sc];
  const beforeAudio = calls().filter((c) => c.kind === "audio").length;
  const beforeSeconds = ensemble.data.spend.voiceSeconds;
  await job.__test.sceneStep(sql, ensemble, sc);
  const made = calls().filter((c) => c.kind === "audio").slice(beforeAudio);
  const voice = (sc.beats[0] as import("../src/lib/buzzy/videoBook").Beat).voice;
  const files = voice ? await sql<{ content_type: string; body: Buffer }>`SELECT content_type, body FROM buzzy_assets WHERE id = ${voice.assetId}` : [];
  const pcm = Buffer.from(files[0]?.body ?? []);
  ok("the group line makes two separate cast requests and stores one mixed WAV/timing asset",
    JSON.stringify(made.map((c) => c.voice)) === JSON.stringify(group.groupVoices) &&
    files.length === 1 && files[0]?.content_type === "audio/wav" && pcm.toString("ascii", 0, 4) === "RIFF" &&
    !!voice && voice.seconds * 1.5 < ensemble.data.spend.voiceSeconds - beforeSeconds, { voices: made, voice });
}

// Individually assigned speakers can share one timed line without becoming one character's solo.
{
  const ensemble = structuredClone(row);
  const actors = [
    { id: "ruth-fixture", name: "Ruth", kind: "person" as const, speaks: true, gender: "female" as const, look: "", head: "", age: "", voice: "marin" },
    { id: "orpah-fixture", name: "Orpah", kind: "person" as const, speaks: false, gender: "female" as const, look: "", head: "", age: "" },
  ];
  ensemble.data.cast.push(...actors);
  ensemble.budget_cents = 500;
  ensemble.data.spend = VB.emptySpend();
  const shared = { id: "mixed-line", who: VB.NARRATOR, speakers: actors.map(actor => actor.id), say: "“No, but we will return with you to your people.”", picture: "Two women on the road", cast: actors.map(actor => actor.id), focus: "the women" };
  const sc: import("../src/lib/buzzy/videoBook").Scene = {
    ...ensemble.data.scenes[0]!, id: "mixed-scene", n: 1, state: "written", shots: [], beats: [shared],
  };
  ensemble.data.scenes = [sc];
  const before = calls().filter(c => c.kind === "audio").length;
  await job.__test.sceneStep(sql, ensemble, sc);
  const recorded = calls().filter(c => c.kind === "audio").slice(before);
  const audio = sc.beats[0]?.voice;
  sc.state = "done";
  const timeline = VB.buildTimeline(ensemble.id, ensemble.data);
  ok("Ruth and Orpah render two distinct voice takes mixed into one timed line with both names",
    recorded.length === 2 && recorded[0]?.voice === "marin" && recorded[1]?.voice !== recorded[0]?.voice &&
    !!audio && audio.spokenBy?.length === 2 && timeline.voice[0]?.speaker === "Ruth and Orpah" &&
    ensemble.data.spend.voiceSeconds > audio.seconds, { recorded, speaker: timeline.voice[0]?.speaker });
}

// Seen live, 26 December 2026: "Ruth said," read alone came back with the vow behind it, every time.
{
  const fixture: import("../src/lib/buzzy/videoBookJob").BookRow = { ...structuredClone(row), id: job.newBookId(), status: "running", held_for: null, resume_at: null, error: null, budget_cents: 500 };
  fixture.data.spend = VB.emptySpend();
  delete fixture.data.providerFailure;
  const line = (say: string) => ({ id: `tag-${say.length}`, who: VB.NARRATOR, say, picture: "A road", cast: [], focus: "" });
  const sc: import("../src/lib/buzzy/videoBook").Scene = { ...fixture.data.scenes[0]!, id: "voice-tag", n: 92, state: "written", shots: [], beats: [line("Ruth said,")] };
  fixture.data.scenes = [sc];
  const before = calls().filter((c) => c.kind === "audio").length;
  await job.__test.attemptStep(sql, fixture, async () => job.__test.sceneStep(sql, fixture, sc));
  const takes = calls().filter((c) => c.kind === "audio").length - before;
  ok("a tag of two words that ends in a comma is read alone in one take, and its words stay as written", takes === 1 && sc.beats[0]!.voice?.transcript === "Ruth said." && sc.beats[0]!.say === "Ruth said," && fixture.status === "running", { takes, voice: sc.beats[0]!.voice, status: fixture.status });
  // A line that failed a round is read in shorter pieces.
  sc.beats = [line("“Don’t urge me to leave you, and to return from following you, for where you go, I will go;")];
  fixture.data.providerFailure = { stage: "scene:92:voices", maker: "voice", count: 1, charged: 1 };
  const from = calls().filter((c) => c.kind === "audio").length;
  await job.__test.attemptStep(sql, fixture, async () => job.__test.sceneStep(sql, fixture, sc));
  const pieces = calls().filter((c) => c.kind === "audio").slice(from);
  ok("a line that came out wrong before is read in shorter pieces, every word once", pieces.length === 2 && pieces.reduce((n, c) => n + Number(c.words), 0) === 19 && Boolean(sc.beats[0]!.voice) && !fixture.data.providerFailure, { pieces: pieces.map((c) => c.words), voice: sc.beats[0]!.voice?.transcript });
}

// A rejected voice take must never become the saved line, even after all attempts.
{
  for (const mode of ["once", "always"] as const) {
    const fixture: import("../src/lib/buzzy/videoBookJob").BookRow = { ...structuredClone(row), id: job.newBookId(), status: "running",
      held_for: null, resume_at: null, error: null, budget_cents: 500 };
    fixture.data.spend = VB.emptySpend();
    const words = "A voice verification " + mode + " fixture.";
    const sc: import("../src/lib/buzzy/videoBook").Scene = {
      ...fixture.data.scenes[0]!, id: "voice-extra", n: 91, state: "written", shots: [],
      beats: [{ id: "voice-extra-line", who: VB.NARRATOR, say: words, picture: "A road", cast: [], focus: "" }],
    };
    fixture.data.scenes = [sc];
    const before = calls().filter(c => c.kind === "audio").length;
    const resultsBefore = Number((await sql<{ n: number }>`SELECT COUNT(*) AS n FROM buzzy_assets WHERE user_id = ${fixture.user_id}`)[0]?.n ?? 0);
    await job.__test.attemptStep(sql, fixture, async () => job.__test.sceneStep(sql, fixture, sc));
    const takes = calls().filter(c => c.kind === "audio").slice(before);
    const voice = sc.beats[0]!.voice;
    const resultsAfter = Number((await sql<{ n: number }>`SELECT COUNT(*) AS n FROM buzzy_assets WHERE user_id = ${fixture.user_id}`)[0]?.n ?? 0);
    ok("stand-in extra words " + mode + " takes " + (mode === "once" ? "two" : "all three") + " tries and keeps no added words",
      takes.length === (mode === "once" ? 2 : 3) && takes[0]?.extraWords === true &&
      takes.slice(1).every(take => take.extraWords === (mode === "always")), takes);
    if (mode === "once") {
      ok("one bad take is discarded and the exact corrected transcript and duration are saved",
        !!voice && voice.transcript === words && voice.seconds === 2 && fixture.status === "running", voice);
    } else {
      ok("bad takes leave no audio asset; the line is recorded again by itself in a few minutes",
        !voice && resultsAfter === resultsBefore && fixture.status === "held" &&
        fixture.held_for === "provider" && Date.parse(fixture.resume_at ?? "") > Date.now() + 200_000 &&
        fixture.data.providerFailure?.maker === "voice" && fixture.data.providerFailure.charged === 1 &&
        /voice maker.*try again by myself/i.test(job.statusLine(fixture)) &&
        /could not read this line exactly/i.test(fixture.data.log.at(-1)?.text ?? ""), { status: fixture.status, voice, line: job.statusLine(fixture) });
    }
  }
}

/** VB2: the real reply instructions and verifier, with the public text fetch
 * mocked and the same stand-in providers used by the rest of this file. */
{
  const { runBookTurn } = await import("../src/lib/buzzy/videoBookTurn");
  const { verifyReply } = await import("../src/lib/buzzy/verifyReply");
  const request = "Make me a video book of Jonah chapter 1 for kids";
  const ask = VB.videoBookAsk(request)!;
  const originalFetch = globalThis.fetch;
  const web = JSON.parse(readFileSync(new URL("./fixtures/video-book-web.json", import.meta.url), "utf8")) as { jonah1: string[] };
  const text = web.jonah1.join(" ");
  let requested = 0;
  try {
    globalThis.fetch = async (input, init) => {
      if (!String(input).startsWith("https://bible-api.com/")) return originalFetch(input, init);
      requested++;
      ok("the first reply fetches the requested chapter in WEB", String(input).includes("jonah%201?translation=web") && !!init?.signal);
      return Response.json({ reference: "Jonah 1", verses: [{ text }] });
    };
    const sent = await runBookTurn({ userId, sessionId: sessionId + "-fixed", message: request, turn: { kind: "start", ask }, lockdown: false });
    const prices = VB.estimateFormats({ minutes: 209 / 60, characters: 1, objects: 1, fixedLength: true });
    const quote = VB.dollars(prices.find((e) => e.format === "videobook")!.dollars);
    const movie = VB.dollars(prices.find((e) => e.format === "movie")!.dollars);
    ok("fixed chapter is quoted at 3 minutes 29 seconds from 491 WEB words and realistic pauses, not the fallback", !!sent?.note.includes("3 minutes 29 seconds") && !!sent.note.includes(quote) && requested === 1, sent?.quoteEvidence);
    ok("Jonah's displayed receipt uses the exact source estimate and adds no intro or effects",
      !!sent?.replyText?.includes("3 minutes 29 seconds") && sent.replyText.includes(quote) &&
      !/[\x60*_]|single narrator|storm sounds|full series|30-second intro|I am going with this/i.test(sent.replyText), sent?.replyText);
    ok("fixed-text runtime is not a follow-up question", !!sent && !sent.note.includes("How long should it be?") && sent.note.includes("Who is it for?"));
    const first = "The video book costs about " + quote + " for 3 minutes 29 seconds. A movie would cost " + movie + ". The starter amount is $3.";
    const verified = verifyReply(first, { toolResults: [sent?.quoteEvidence] }, "enforce");
    ok("the real first turn's duration and prices are confirmed unchanged in enforce mode", verified.text === first && verified.items.length >= 4 && !verified.unverified.length, verified);
    if (sent?.videoBook) await job.settled(sent.videoBook.id);
    ok("the worker reuses the fetched chapter instead of fetching it again", requested === 1);
    globalThis.fetch = async (input, init) => {
      if (!String(input).startsWith("https://bible-api.com/")) return originalFetch(input, init);
      throw new Error("fixture timeout");
    };
    const fallback = await runBookTurn({ userId, sessionId: sessionId + "-fallback", message: request, turn: { kind: "start", ask }, lockdown: false });
    ok("the first reply keeps the ordinary quote and length question when scripture is unavailable", !!fallback?.note.includes("about 2 minutes") && fallback.note.includes("How long should it be?"));
    if (fallback?.videoBook) await job.settled(fallback.videoBook.id);
  } finally {
    globalThis.fetch = originalFetch;
  }
  ok("a raw title needs a real passage, and numbered book names are not shortened", job.bibleRef("Make Mark a video book about his job", true) === null && job.bibleRef("Read 1 John 1", true) === "1 john 1");
}

{
  const local = (stage = "plan") => ({
    ...structuredClone(row), id: "vb-worker-fixture-not-in-db", stage, status: "running" as const,
    held_for: null, resume_at: null, error: null,
  }) as NonNullable<Awaited<ReturnType<typeof job.getBook>>>;
  // A maker that turns orders away costs nothing: the book goes on trying by itself, often for half a day and then
  // every hour for a week. Tries that were paid for and gave nothing stop it after six.
  const failing = async (paid: boolean, most: number) => {
    const waits: number[] = [];
    let row = local(), named = true;
    for (let i = 1; i <= most && row.status !== "failed"; i++) {
      await job.__test.attemptStep(sql, row, async () => { if (paid) row.data.spend.planningCalls++; throw job.__test.providerHold("writing"); });
      if (row.status !== "held") break;
      waits.push(Math.round((Date.parse(row.resume_at!) - Date.now()) / 60_000));
      named &&= row.held_for === "provider" && /writing model/.test(job.statusLine(row)) && !/picture|voice/.test(job.statusLine(row));
      // Simulate reloading the persisted JSON after an automatic retry became due.
      row = { ...structuredClone(row), status: "running", held_for: null, resume_at: null };
    }
    return { row, named, waits };
  };
  const free = await failing(false, 400), hours = (list: number[]) => list.reduce((a, b) => a + b, 0) / 60, often = free.waits.filter((m) => m < 60);
  ok("refused writing is tried again by itself: every five, then every ten minutes for half a day, then every hour for about a week, and names writing only",
    free.named && free.waits[0] === 5 && often.at(-1) === 10 && hours(often) > 10 && hours(often) < 14 && free.waits.at(-1) === 60 && hours(free.waits) / 24 > 6 && hours(free.waits) / 24 < 8 && free.row.status === "failed", { hours: hours(free.waits), often: often.length, tries: free.waits.length, status: free.row.status });
  const charged = await failing(true, 200);
  let stuck = charged.row;
  ok("six paid tries that gave nothing fail without an automatic resume and tell the person how to try again",
    charged.named && charged.waits.length === 5 && stuck.status === "failed" && stuck.resume_at === null && stuck.held_for === null &&
    !!stuck.error?.includes("6 tries") && stuck.error.includes("say keep going"), { waits: charged.waits, error: stuck.error });
  const budget = await job.noteFromPerson(sql, stuck, "Let's use $10 for it");
  ok("a budget-only message changes the ceiling but cannot restart an exhausted maker or queue a paid change",
    budget.budget === 10 && !budget.queued && !budget.resumed && stuck.status === "failed");
  const resumed = await job.noteFromPerson(sql, stuck, "keep going");
  await job.settled(stuck.id);
  ok("explicit keep going starts a new retry sequence without change-folding",
    !!resumed.resumed && !resumed.queued && !stuck.data.providerFailure);

  for (const maker of ["pictures", "voice", "music"] as const) {
    const testRow = local("scene:2:" + maker);
    await job.__test.attemptStep(sql, testRow, async () => { throw job.__test.providerHold(maker); });
    ok("the " + maker + " hold identifies only its maker",
      job.statusLine(testRow).includes(maker === "pictures" ? "picture maker" : maker + " maker"));
    await job.__test.attemptStep(sql, testRow, async () => true);
    ok("a successful " + maker + " step clears its failure streak", !testRow.data.providerFailure);
  }
  stuck = local("scene:1:pictures");
  job.__test.applyHold(stuck, job.__test.providerHold("pictures"));
  job.__test.applyHold(stuck, job.__test.providerHold("pictures"));
  stuck.stage = "scene:2:pictures";
  job.__test.applyHold(stuck, job.__test.providerHold("pictures"));
  ok("a different scene stage has a fresh retry count", stuck.data.providerFailure?.count === 1);

  for (const words of ["add 5 dollars more please", "Spend up to $10 on the video book.", "stop", "please stop", "please keep going"]) {
    const r = local();
    const applied = await job.noteFromPerson(sql, r, words);
    await job.settled(r.id);
    ok("operational text is not added to the change inbox: " + words, !applied.queued);
  }
  const combined = local();
  const applied = await job.noteFromPerson(sql, combined, "Use $10, and make scene 2 darker.");
  await job.settled(combined.id);
  ok("a budget-plus-edit preserves the edit", applied.budget === 10 && applied.queued && !!combined.data.inbox.find((n) => n.words.includes("darker")));
}

{
  const { runBookTurn } = await import("../src/lib/buzzy/videoBookTurn");
  const request = "Make me an audiobook of Ruth chapter 1, just audio, no video";
  const oldFetch = globalThis.fetch;
  const began = calls().length;
  try {
    // Synthetic source long enough for more than one scene; never fetch or quote a live passage.
    const fixtureVerses = Array.from({ length: 14 }, (_, i) => ({
      text: "In part " + (i + 1) + ", the family remembered the fields and the road while they made their way home.",
    }));
    globalThis.fetch = async (input, init) => String(input).startsWith("https://bible-api.com/")
      ? Response.json({ reference: "Ruth 1", verses: fixtureVerses })
      : oldFetch(input, init);
    const started = await runBookTurn({ userId, sessionId: sessionId + "-ruth", message: request, turn: { kind: "start", ask: VB.videoBookAsk(request)! }, lockdown: false });
    ok("Ruth's first reply uses the requested audiobook format and says the starter covers the first scene", !!started?.note.includes("AN AUDIOBOOK") && !!started.note.includes("covers the first scene") && !/sheet|full movie/i.test(started.note));
    ok("Ruth's first reply never asks against the recipe but includes the music question and actual default",
      !!started && !/Narrator only|separate voices|prefer audiobook or video|How long should it be/.test(started.note) && started.note.includes("What music should accompany it?") && started.note.includes("quiet acoustic harp"));
    const displayed = started?.replyText ?? "";
    ok("Ruth's displayed receipt is plain and audio-only, with no invented scenes or movie price",
      displayed.includes("audiobook") && displayed.includes("starter amount covers the first scene") &&
      !/[\x60*_]|sheet|watch|storyboard|movie|single narrator|sound effects|full series|30-second intro|I am going with this/i.test(displayed), displayed);
    ok("Ruth's budget choices do not promise sheets", !!started?.choice?.note?.includes("first scene") && !/sheet/i.test(started.choice.note));
    if (started?.videoBook) await job.settled(started.videoBook.id);
    const ruth = started?.videoBook ? await job.getBook(sql, started.videoBook.id) : null;
    const ruthSeconds = job.__test.fixedTextSeconds(ruth?.data.sourceText ?? "");
    const expectedDuration = [Math.floor(ruthSeconds / 60) ? `${Math.floor(ruthSeconds / 60)} minute${Math.floor(ruthSeconds / 60) === 1 ? "" : "s"}` : "",
      ruthSeconds % 60 ? `${ruthSeconds % 60} second${ruthSeconds % 60 === 1 ? "" : "s"}` : ""].filter(Boolean).join(" ");
    ok("Ruth's first reply and plan use one fixed-source duration, not the quick brief guess",
      !!ruth?.data.sourceText && ruth.data.brief.minutes === ruthSeconds / 60 && displayed.includes(expectedDuration),
      { minutes: ruth?.data.brief.minutes, expectedDuration, displayed });
    ok("Ruth's planner uses the stated default and produces no pictures, without asking the person to wait",
      ruth?.data.brief.format === "audiobook" && ruth.data.pillars.music === "quiet acoustic harp" &&
      ruth.data.questions.length === 1 && !calls().slice(began).some((x) => x.kind === "image"),
      { format: ruth?.data.brief.format, music: ruth?.data.pillars.music, questions: ruth?.data.questions });
    if (!ruth) throw new Error("Missing Ruth audiobook fixture");
    ok("Ruth fixture reaches the continuation boundary before the $2 approval", ruth.status === "held" && ruth.held_for === "budget" && ruth.data.scenes.length > 1);
    const ruthLog = ruth.data.log.map(line => line.text);
    ok("an audiobook's first scene and budget hold are ready to listen to, not watch",
      ruthLog.filter(line => line.includes("ready to listen to")).length >= 2 &&
      !ruthLog.some(line => /ready to watch/i.test(line)) &&
      !!started?.note && !/storyboard|\bwatch\b|Idea Board/i.test(started.note));
    const twoDollars = await job.noteFromPerson(sql, ruth, "Let's use $2 for it");
    await job.settled(ruth.id);
    const finished = (await job.getBook(sql, ruth.id))!;
    ok("Ruth 1 at $2 finishes without a deep research round and says why exactly once",
      twoDollars.budget === 2 && finished.status === "done" && finished.data.research.searches === 0 &&
      finished.data.spend.searches === 0 && finished.data.research.notes.length === 0 &&
      finished.data.log.filter(l => l.text === "Skipped web research because this audiobook reads the source word for word and has no pictures.").length === 1,
      { status: finished.status, research: finished.data.research, budget: finished.budget_cents });
  } finally {
    globalThis.fetch = oldFetch;
  }
}

{
  const prices = { ...VB.priceTable(), look: 0.004 };
  const spend = { ...VB.emptySpend(), looks: 1 };
  ok("fractional accumulated cost is checked before another provider authorization", !VB.canSpend(VB.budgetView(0.01, spend, prices), 0.007));
}

{
  const { quoteRemaining } = await import("../src/lib/buzzy/videoBookRefit");
  const plan = structuredClone(row.data);
  plan.brief.format = "audiobook";
  plan.brief.source.kind = "original";
  const waiting = { ...plan.scenes[0]!, id: "s2", n: 2, title: "Next scene", state: "planned" as const,
    passage: undefined, cast: [], beats: [], shots: [], music: undefined, plannedSeconds: 60 };
  plan.scenes = [{ ...plan.scenes[0]!, state: "done" }, waiting];
  const prices = { ...VB.priceTable(), planningPerMinute: 2, voicePerMinute: 0, musicPerMinute: 0 };
  const plain = quoteRemaining(plan, 1, prices);
  const speaking = plan.cast.find(role => role.kind === "person" && role.speaks && role.voice);
  waiting.cast = speaking ? [speaking.id] : [];
  const cast = quoteRemaining(plan, 2, prices);
  ok("refit and spend agree on one planning call, and two for a speaking scene",
    plain.fits && plain.fullRemaining === VB.spentDollars({ ...VB.emptySpend(), planningCalls: 1 }, prices) &&
    !!speaking && cast.fits && cast.fullRemaining === VB.spentDollars({ ...VB.emptySpend(), planningCalls: 2 }, prices) &&
    cast.scenes.length === 2);
}

{
  const check = structuredClone(row);
  check.budget_cents = 200;
  check.data.brief.format = "videobook";
  check.data.brief.source = { kind: "text", name: "Fixture chapter" };
  check.data.sourceText = "A fixed source from the offline fixture.";
  check.data.cast = [];
  check.data.scenes = [{ ...check.data.scenes[0]!, state: "done" }, {
    ...check.data.scenes[1]!, n: 2, state: "planned", cast: [], beats: [], shots: [], music: undefined, plannedSeconds: 15,
  }];
  check.data.spend = VB.emptySpend();
  check.data.research = { notes: [], sources: [], searches: 0 };
  let queries = 0;
  const before = VB.budgetView(2, check.data.spend).left;
  await job.__test.deepResearch(sql, check, async (query) => {
    queries++;
    return { ok: true, query, results: [{ title: "Synthetic period reference", snippet: "No network was contacted.", url: "https://fixture.invalid/reference" }] };
  });
  const cost = before - VB.budgetView(2, check.data.spend).left;
  ok("fixed-text video deep research charges probe, searches, planning and notes within one tenth",
    queries > 4 && check.data.spend.searches === queries && check.data.spend.planningCalls >= 2
      && cost <= before * 0.1 + 1e-9 && check.data.sourceText === "A fixed source from the offline fixture.",
    { queries, cost, spend: check.data.spend });
}

// The original $10 continuation finishes its actual ending rather than part-way through the outline.
{
  const w = "Make a video book on the end of the Roman Republic";
  const sid = `${sessionId}roman`;
  await sql`INSERT INTO buzzy_sessions (id, user_id) VALUES (${sid}, ${userId}) ON CONFLICT DO NOTHING`;
  const start = await job.startVideoBook({userId, sessionId:sid, words:w, ask:VB.videoBookAsk(w)!, brief:{...brief, title:"The End of the Roman Republic", minutes:14, text:"", wants:null,
    questions:brief.questions.filter((q)=>!/how long|duration|length/i.test(q.ask))}});
  await job.settled(start.id);
  const before = (await job.getBook(sql,start.id))!;
  ok("Roman Republic: fourteen planned, starter opening ready and held", before.data.brief.minutes === 14 && before.data.scenes.length === 14 && before.data.scenes[0]?.state === "done" && before.held_for === "budget", before.data.log.slice(-4));
  const pre = structuredClone(before);
  pre.budget_cents = 1000;
  const note = job.continuationBudgetNote(pre);
  const { quoteRemaining } = await import("../src/lib/buzzy/videoBookRefit");
  const quote = quoteRemaining(pre.data, 10 - VB.spentDollars(pre.data.spend), VB.priceTable());
  const unfit = quoteRemaining(pre.data, 0.001, VB.priceTable());
  const exact = structuredClone(pre.data);
  exact.brief.source.kind = "text";
  const exactQuote = quoteRemaining(exact, 0.001, VB.priceTable());
  ok("Roman Republic: planning keeps the cap, rejects an impossible cap and never cuts exact-source text",
    quote.remaining + VB.spentDollars(pre.data.spend) <= 10 && quote.scenes.at(-1)?.title === "The Ides of March" &&
    !unfit.fits && unfit.scenes === pre.data.scenes && !exactQuote.fits && exactQuote.scenes === exact.scenes,
    {full:quote.fullRemaining,remaining:quote.remaining,minutes:quote.minutes});

  ok("Roman Republic: quote explains both lengths, both costs and the ending before any continuation", /estimated to make a [\d.]+-minute book with its ending.*full 14 minutes.*cost about/.test(note), note);
  await job.noteFromPerson(sql,before,"$10");
  await job.settled(start.id);
  const three = (await job.getBook(sql,start.id))!;
  ok("Roman Republic: the $10 goes up to scene 3 first, then waits", three.status === "held" && three.data.previewHeld === true && three.data.scenes.filter((s)=>s.state === "done").length === 3,
    {status:three.status, log:three.data.log.slice(-3)});
  await job.noteFromPerson(sql,three,"keep going");
  await job.settled(start.id);
  const after = (await job.getBook(sql,start.id))!;
  // The same-second race: the worker loaded the book, the person's "$10" was saved in the same second, and
  // the worker's next save must keep the person's budget (the worker never sets a budget itself).
  {
    const stale = structuredClone(after);
    stale.budget_cents = 500;
    await sql`UPDATE buzzy_video_books SET budget_cents = 1000, updated_at = ${after.updated_at}::timestamptz WHERE id = ${after.id}`;
    await job.mergeAndSave(sql, stale);
    const kept = (await job.getBook(sql, after.id))!;
    ok("a budget the person set in the same second as the worker's copy is kept, not overwritten", stale.budget_cents === 1000 && kept.budget_cents === 1000, {mine: stale.budget_cents, saved: kept.budget_cents});
  }
  const last = after.data.scenes.at(-1);
  ok("Roman Republic: $10 finishes the ending and every retained scene, without remaking the opener",
    after.status === "done" && after.data.scenes.length < 14 && after.data.scenes.every((s)=>s.state === "done") &&
    last?.title === "The Ides of March" && last.beats.some((b)=>b.say.includes("failed to restore")) &&
    after.data.scenes[0]?.beats[0]?.voice?.assetId === before.data.scenes[0]?.beats[0]?.voice?.assetId &&
    VB.spentDollars(after.data.spend) <= 10, {spent:VB.spentDollars(after.data.spend),log:after.data.log.slice(-9)});
  ok("Roman Republic: actual cast ID is retained and voiced separately from narrator",
    after.data.scenes.every((s)=>s.beats.filter((b)=>b.who === "caesar" && b.voice).length === 1) &&
    after.data.cast.find((c)=>c.id === "caesar")?.voice !== after.data.narratorVoice, after.data.scenes.map((s)=>s.beats.map((b)=>b.who)));
  ok("Roman Republic: rejects an invented speaker and retries the Rubicon quote with Caesar's own voice",
    after.data.scenes.find((s)=>s.title === "The Rubicon")?.beats.some((b)=>b.who === "caesar" && b.say === "The die is cast.") === true);
  console.log(`Roman Republic quote: ${note}`);
  console.log(`Roman Republic plan: ${after.data.brief.minutes} estimated min, fixture ${VB.spentDollars(after.data.spend)} dollars, scenes: ${after.data.scenes.map((s)=>`${s.title} (${s.plannedSeconds == null ? "starter" : (s.plannedSeconds / 60).toFixed(2) + " min planned"})`).join(" | ")}`);
}

// A new book shows its first three scenes and waits, even with a budget already said.
{
  const w = "Make a video book on the end of the Roman Republic. Spend up to $20.";
  const sid = `${sessionId}preview`;
  await sql`INSERT INTO buzzy_sessions (id, user_id) VALUES (${sid}, ${userId}) ON CONFLICT DO NOTHING`;
  const start = await job.startVideoBook({ userId, sessionId: sid, words: w, ask: VB.videoBookAsk(w)!, brief: { ...brief, title: "The End of the Roman Republic", minutes: 14, text: "", wants: null,
    questions: brief.questions.filter((q) => !/how long|duration|length/i.test(q.ask)) } });
  await job.settled(start.id);
  const held = (await job.getBook(sql, start.id))!;
  const doneScenes = held.data.scenes.filter((s) => s.state === "done").length;
  ok("a new book with a budget shows its first 3 scenes, then waits",
    held.status === "held" && held.held_for === "budget" && held.data.previewHeld === true && doneScenes === 3 && held.data.scenes.length > 3,
    { status: held.status, held: held.held_for, doneScenes, scenes: held.data.scenes.length, log: held.data.log.slice(-3) });
  ok("it says what the rest costs and how to go on",
    /first 3 scenes are ready to watch.*rest would cost about \$.*keep going/i.test(held.data.log.at(-1)?.text ?? "") && /keep going/.test(job.statusLine(held)),
    { line: job.statusLine(held), log: held.data.log.slice(-4).map((l) => l.text) });
  ok("nothing past the preview was paid for", held.data.scenes.slice(3).every((s) => !s.shots.some((x) => x.picture)));
  const view = await job.bookSummary(sql, held);
  ok("the page gets the Make-the-rest button", view.previewHeld === true && view.rest > 0, view);
  await job.noteFromPerson(sql, held, "keep going");
  await job.settled(start.id);
  const after = (await job.getBook(sql, start.id))!;
  ok("'keep going' makes the rest", after.status === "done" && after.data.scenes.every((s) => s.state === "done") && !after.data.previewFirst && !after.data.previewHeld,
    { status: after.status, log: after.data.log.slice(-3) });
}

// With no budget said, the first scene comes on the starter amount; a budget then makes up to scene
// three and stops again, so the first try is never the whole book.
{
  const w = "Make a video book on the end of the Roman Republic.";
  const sid = `${sessionId}previewlater`;
  await sql`INSERT INTO buzzy_sessions (id, user_id) VALUES (${sid}, ${userId}) ON CONFLICT DO NOTHING`;
  const start = await job.startVideoBook({ userId, sessionId: sid, words: w, ask: VB.videoBookAsk(w)!, brief: { ...brief, title: "The End of the Roman Republic", minutes: 14, text: "", wants: null,
    questions: brief.questions.filter((q) => !/how long|duration|length/i.test(q.ask)) } });
  await job.settled(start.id);
  const one = (await job.getBook(sql, start.id))!;
  ok("with no budget it stops after the first scene and says a budget brings it to scene 3",
    one.status === "held" && one.data.scenes.filter((s) => s.state === "done").length === 1 && /up to scene 3, then stop again/.test(one.data.log.at(-1)?.text ?? ""),
    { status: one.status, log: one.data.log.slice(-3) });
  await job.noteFromPerson(sql, one, "Spend up to $20.");
  await job.settled(start.id);
  const three = (await job.getBook(sql, start.id))!;
  ok("a budget after scene 1 makes up to scene 3, then stops again",
    three.status === "held" && three.data.previewHeld === true && three.data.scenes.filter((s) => s.state === "done").length === 3,
    { status: three.status, done: three.data.scenes.filter((s) => s.state === "done").length, log: three.data.log.slice(-3) });
  await job.noteFromPerson(sql, three, "why does the rest cost $9?");
  await job.settled(start.id);
  const asked = (await job.getBook(sql, start.id))!;
  ok("a question with a price in it does not lift the stop", asked.status === "held" && asked.data.previewFirst === true &&
    asked.data.scenes.filter((s) => s.state === "done").length === 3, { status: asked.status, log: asked.data.log.slice(-3) });
  await job.noteFromPerson(sql, asked, "$25");
  await job.settled(start.id);
  const all = (await job.getBook(sql, start.id))!;
  ok("an amount at that stop makes the rest", all.status === "done" && !all.data.previewFirst, { status: all.status, log: all.data.log.slice(-3) });
}

// Owner, 25 December 2026: "The key feature is that the audiobook has a video that pans in and out of
// people's faces, generates a character sheet, and does all that stuff as an orchestration."
{
  const began = calls().length;
  const brief = { title: "The Kite on the Hill", minutes: 1, characters: 2, objects: 0, audience: "everyone", look: "realistic cinematic photographs", wants: null, text: "", questions: [], rules: [] };
  const start = await job.startVideoBook({ userId, sessionId: "sess_vb_faces", words: "Make me an audiobook about Dora and her kite", ask: { sure: true, topic: "Dora and her kite", wants: "videobook" }, brief });
  await job.settled(start.id);
  const kite = (await job.getBook(sql, start.id))!;
  const mine = calls().slice(began).filter((c) => c.kind === "image").map((c) => ({ prompt: String(c.prompt) }));
  const sheets = mine.filter((c) => /character sheet for/i.test(c.prompt));
  ok("a book of one scene is made whole on the starter amount", kite.status === "done" && kite.budget_cents == null, { status: kite.status, held: kite.held_for, log: kite.data.log.slice(-3) });
  ok("a sheet that came out as a drawing is made again as a photograph, once", sheets.filter((c) => /sheet for Dora/.test(c.prompt)).length === 2 && sheets.filter((c) => /sheet for Milo/.test(c.prompt)).length === 1
    && kite.data.cast.find((c) => c.id === "dora")?.sheet?.version === 2 && /looks like a drawing/.test(sheets.filter((c) => /sheet for Dora/.test(c.prompt))[1]!.prompt), sheets.map((c) => c.prompt.slice(0, 160)));
  const shots = kite.data.scenes[0]!.shots;
  const face = (s: (typeof shots)[number]) => s.size === "face" || s.size === "medium";
  ok("never two pictures in a row without a face to go into", shots.length >= 6 && shots.every((s, i) => i === 0 || face(s) || face(shots[i - 1]!)), shots.map((s) => [s.size, s.focusWords]));
  ok("words that stay on one person go to the face of the one who hears them, not to an empty place", shots.every((s, i) => i === 0 || !(s.size === "face" && shots[i - 1]!.size === "face" && s.focusWords === shots[i - 1]!.focusWords)) && shots.some((s) => s.focusWords === "Milo's face") && shots.filter(face).every((s) => s.cast.length > 0), shots.map((s) => [s.size, s.focusWords, s.cast]));
  const milo = mine.filter((c) => /third arm/.test(c.prompt));
  ok("a picture with a clear mistake is made once more, told what was wrong, and the second one is used", milo.length === 1 && kite.data.remade === 2 && kite.data.log.some((l) => /third arm.*made it again/.test(l.text)), { again: milo.length, remade: kite.data.remade, log: kite.data.log.map((l) => l.text) });
  ok("every picture is counted, the second tries too", kite.data.spend.pictures === mine.length, { spend: kite.data.spend.pictures, made: mine.length });
  // Live, 25 December 2026: "Is my audiobook finished?" ordered a new book ($15.05) and began to spend.
  {
    const { bookTurnKind, runBookTurn } = await import("../src/lib/buzzy/videoBookTurn");
    const books = async () => (await job.listBooks(sql, userId)).length;
    const at = async (status: string, budget: number | null = null) => { await sql`UPDATE buzzy_video_books SET status = ${status}, held_for = ${status === "held" ? "budget" : null}, budget_cents = ${budget} WHERE id = ${start.id}`; };
    const say = async (message: string, sessionId = "sess_vb_faces") => {
      const turn = await bookTurnKind({ userId, sessionId, message, clipAsked: false, classifyEdit: async () => true });
      const reply = turn ? await runBookTurn({ userId, sessionId, message, turn, lockdown: false }) : null;
      if (turn?.kind === "note") await job.settled(turn.row.id);
      return { turn, reply, row: (await job.getBook(sql, start.id))! };
    };
    const count = await books(), calledBefore = calls().length;
    const kept: string[] = [];
    for (const status of ["done", "held", "stopped"]) for (const message of ["Is my audiobook finished?", "Audiobook done yet?", "Would $50 cover the whole book?", "Would fifty dollars be enough for the whole book", "Should I add $5?", "What did the audiobook cost so far?"]) {
      await at(status, 300);
      const r = await say(message);
      if (r.turn?.kind === "start" || r.row.status !== status || r.row.budget_cents !== 300 || r.row.data.inbox.length) kept.push(`${status}: ${message} → ${r.turn?.kind} ${r.row.status} ${r.row.budget_cents}`);
    }
    ok("a question about a finished, waiting or stopped book orders nothing, sets no limit and starts nothing again", !kept.length && (await books()) === count && calls().length === calledBefore, kept);
    await at("done");
    const done = await say("Is it finished?"), elsewhere = await say("Where is my audiobook?", "sess_vb_somewhere_else");
    ok("…and is answered from the record, in another conversation too", /"The Kite on the Hill" is finished: /.test(done.reply?.replyText ?? "") && elsewhere.turn?.kind === "note" && elsewhere.turn.row.user_id === userId, [done.reply?.replyText, elsewhere.turn?.kind]);
    await at("stopped");
    const change = await say("Make Dora's coat blue");
    ok("a change to a stopped book is kept and starts nothing", change.row.status === "stopped" && change.row.data.inbox.length === 1 && /It is stopped: say "keep going"/.test(change.reply?.replyText ?? "") && calls().length === calledBefore, [change.row.status, change.row.data.inbox, change.reply?.replyText]);
    const going = await say("keep going");
    ok("…until they say keep going", going.row.status === "done" && !going.row.data.inbox.length && calls().length > calledBefore, [going.row.status, going.row.data.inbox]);
    await at("held");
    const stop = await say("Stop my audiobook");
    ok('"Stop my audiobook" stops it, and orders no other', stop.row.status === "stopped" && (await books()) === count && /I've stopped your book/.test(stop.reply?.replyText ?? ""), [stop.row.status, stop.reply?.replyText]);
    ok("control words where there is no book do nothing", (await bookTurnKind({ userId, sessionId: "sess_vb_none", message: "Stop my audiobook", clipAsked: false })) === null && (await bookTurnKind({ userId, sessionId: "sess_vb_none", message: "Finish my audiobook", clipAsked: false })) === null);
    await at("held", 300);
    const mixed = await say("Would $50 be enough? Also make Dora's coat green.");
    ok("an amount somebody only asks about never becomes the limit, whatever else they say", mixed.turn?.kind === "note" && mixed.row.budget_cents === 300 && !mixed.row.data.inbox.length, [mixed.turn?.kind, mixed.row.status, mixed.row.budget_cents, mixed.row.data.inbox]);
    // Words that only name one are read by the model; without its yes nothing starts.
    const asked = () => calls().filter((c) => c.answered === "classify").length;
    const read = async (message: string, lockdown = false) => { const before = asked(); const turn = await bookTurnKind({ userId, sessionId: "sess_vb_none", message, clipAsked: false, lockdown }); return [turn?.kind ?? null, asked() - before]; };
    const cases = [await read("Great, now make the audiobook"), await read("Can we turn this into an audiobook?"), await read("audiobook has no sound"), await read("Great, now make the audiobook", true), await read("Make me an audiobook about bees"), await read("Is there an audiobook of Ruth?")];
    ok("unclear words are read by the model: its yes orders, its no does not, and in Lockdown nothing is asked or ordered", JSON.stringify(cases) === JSON.stringify([["start", 1], ["start", 1], [null, 1], [null, 0], ["start", 0], [null, 0]]), cases);
    await at("done");
    const here = async (message: string) => (await bookTurnKind({ userId, sessionId: "sess_vb_faces", message, clipAsked: false, classifyEdit: async () => true }))?.kind ?? null;
    const more = [await here("It is lovely, thank you. Now make me another audiobook, about bees."), await here("Make it a documentary."), await here("The audiobook has no sound")];
    ok("where a book is, another one is a new book, and \"it\" is the one that is there", JSON.stringify(more) === JSON.stringify(["start", "note", "note"]), more);
    await sql`UPDATE buzzy_video_books SET data = ${JSON.stringify(kite.data)}::jsonb, status = 'done', budget_cents = NULL WHERE id = ${start.id}`;
  }
  const tl = VB.buildTimeline(kite.id, kite.data);
  ok("the camera moves exactly as long as its picture is up, the fade into the next one included, and never sideways", tl.shots.every((s, i) => s.move.type !== "pan" && Math.abs(Number(s.move.seconds) - (s.end - s.start + (i === tl.shots.length - 1 ? 0 : s.fade))) < 0.011 && s.end === (tl.shots[i + 1]?.start ?? tl.duration)), tl.shots.map((s) => [s.start, s.end, s.fade, s.move.type, s.move.seconds]));
  ok("the camera is told which pictures have a face, for how long, and never only slides past one", tl.shots.every((s, i) => Number(s.move.seconds) > 3 && (shots[i]!.size === "detail" ? s.move.face === false : s.move.face === true && s.move.type !== "pan")), tl.shots.map((s) => s.move));
}

// A thrown vision lookup releases its reservation unless the provider already answered.
{
  const focusRow = structuredClone(row);
  focusRow.budget_cents = 200;
  focusRow.data.spend = VB.emptySpend();
  const noAnswer = await job.__test.lookOver(sql, focusRow, 1, "a face", async () => { throw new Error("synthetic lookup error"); });
  const released = focusRow.data.spend.looks === 0;
  const afterAnswer = await job.__test.lookOver(sql, focusRow, 1, "a face", async (_sql, _user, _pick, config) => {
    config.onProviderAnswer?.();
    throw new Error("synthetic unusable answer");
  });
  ok("a thrown lookup refunds only when no provider answered", noAnswer === null && afterAnswer === null && released && focusRow.data.spend.looks === 1);
}

// An HTTP failure must release the reservation before a same-budget retry.
{
  const oldFetch = globalThis.fetch;
  const oldPrice = process.env.BZ_VB_PRICE_PICTURE;
  let attempts = 0;
  process.env.BZ_VB_PRICE_PICTURE = "0.14";
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    if (url.startsWith(base + "/v1/") && body.modalities?.includes("image") && ++attempts === 1) {
      return new Response("synthetic uncharged failure", { status: 500 });
    }
    return oldFetch(input, init);
  };
  try {
    const single = structuredClone(row);
    single.budget_cents = 14;
    single.data.spend = VB.emptySpend();
    const picture = await job.__test.paidPicture(sql, single, "A lantern on a ship", []);
    ok("one remaining picture budget covers a successful retry after an uncharged HTTP 500",
      attempts === 2 && picture.bytes.length > 0 && single.data.spend.pictures === 1, { attempts, spend: single.data.spend });
  } finally {
    if (oldPrice === undefined) delete process.env.BZ_VB_PRICE_PICTURE;
    else process.env.BZ_VB_PRICE_PICTURE = oldPrice;
    globalThis.fetch = oldFetch;
  }
}

// Exercise post-fetch stack containment and the exact manual spending pause without calling a provider.
{
  const { generateImage, describePayload } = await import("../src/lib/buzzy/art");
  const priorFetch = globalThis.fetch;
  let deep: Record<string, unknown> = {};
  for (let i = 0; i < 15_000; i++) deep = { child: deep };
  const shape = JSON.stringify(describePayload({ choices: [{ message: { content: deep, refusal: deep, images: deep } }] }));
  ok("a deeply nested image response is logged as a bounded shape, not serialized into the stack", shape.length < 400 && !shape.includes("child"));
  let requests = 0;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    if (url.startsWith(base + "/v1/") && body.modalities?.includes("image")) {
      requests++;
      const response = new Response("{}");
      response.json = async () => ({ get choices() { throw new RangeError("Maximum call stack size exceeded"); } });
      return response;
    }
    return priorFetch(input, init);
  };
  let heldId: string | null = null;
  try {
    const handled = await generateImage("Synthetic stack failure");
    ok("an exception after image fetch returns a typed failure, not a bare RangeError",
      !handled.ok && handled.code === "response_error" && /call stack/i.test(handled.error ?? ""));
    requests = 0;
    const start = await job.startVideoBook({ userId, sessionId: sessionId + "-image-hold", words, ask: VB.videoBookAsk(words)!, brief });
    heldId = start.id;
    await job.settled(start.id);
    const paused = (await job.getBook(sql, start.id))!;
    ok("two unusable pictures of a character sheet make the book wait ten minutes, without another paid try before that",
      requests === 2 && paused.status === "held" && paused.held_for === "provider" && Math.round((Date.parse(paused.resume_at ?? "") - Date.now()) / 60_000) === 10
      && paused.data.pictureFailures === 2 && paused.data.spend.pictures === 2 && /try again by myself/.test(job.statusLine(paused))
      && paused.data.log.some(line => JSON.stringify(line).includes("paidPicture")), { requests, status: paused.status, resume: paused.resume_at, log: paused.data.log.slice(-4) });
    // Each time it goes on by itself it pays for one try; after five in all it stops spending.
    for (let i = 0; i < 6; i++) {
      await sql`UPDATE buzzy_video_books SET resume_at = now() - interval '1 second' WHERE id = ${start.id} AND resume_at IS NOT NULL`;
      await job.resumeBooks(sql, userId);
      await job.settled(start.id);
    }
    const enough = (await job.getBook(sql, start.id))!;
    ok("after five unusable pictures it pauses before spending more, until the person says go on",
      requests === 5 && enough.status === "held" && enough.held_for === "provider" && enough.resume_at === null && enough.data.spend.pictures === 5
      && /paused before spending more/.test(job.statusLine(enough)), { requests, status: enough.status, resume: enough.resume_at, line: job.statusLine(enough) });
    const view = await job.bookSummary(sql, paused);
    ok("the page says why a picture is missing, without code details",
      view.problems.some((p) => /call stack/i.test(p)) && !view.problems.some((p) => /videoBookJob\.ts:\d/.test(p)), view.problems);
    await job.noteFromPerson(sql, enough, "Let's use $10 for it");
    await job.settled(start.id);
    ok("changing the budget does not bypass the picture failure pause", requests === 5 && (await job.getBook(sql, start.id))?.status === "held");
  } finally {
    globalThis.fetch = priorFetch;
  }
  if (heldId) {
    const paused = (await job.getBook(sql, heldId))!;
    const resumed = await job.noteFromPerson(sql, paused, "keep going");
    await job.settled(heldId);
    const advanced = (await job.getBook(sql, heldId))!;
    ok("explicit continuation retries the image and clears the streak after a successful picture",
      resumed.resumed === true && !advanced.data.pictureFailures && advanced.data.cast.some(role => !!role.sheet),
      { status: advanced.status, streak: advanced.data.pictureFailures });
  }
}

{
  const { runInNewContext } = await import("node:vm");
  const events: string[] = [];
  const localWindow = { BeeZillaMotion: { cropAt: () => ({ x: 0, y: 0, w: 40, h: 30 }) }, BeeZillaVideoBook: undefined as unknown as { drawFrame: (ctx: unknown, timeline: unknown, images: unknown, time: number, w: number, h: number) => void } };
  runInNewContext(readFileSync("public/buzzy/videobook.js", "utf8"), { window: localWindow });
  const ctx = { save() {}, restore() {}, fillRect() {}, drawImage() { events.push("picture"); }, fillText(title: string) { events.push(title); } };
  const sim = { title: "Jonah", palette: {}, chapters: [{ start: 0, title: "At the port" }, { start: 5, title: "The storm" }],
    shots: [{ id: "first", start: 0, end: 12, fade: 0.6 }, { id: "later", start: 10, end: 12, fade: 0.6 }] };
  localWindow.BeeZillaVideoBook.drawFrame(ctx, sim, { first: { width: 40, height: 30 } }, 6, 640, 360);
  ok("the last good picture stays up through a missing scene", events.join() === "picture", events);
  // The camera's clock runs from the moment a picture appears to the moment it is gone.
  const clock: number[] = [];
  localWindow.BeeZillaMotion.cropAt = ((_m: unknown, t: number) => { clock.push(Math.round(t * 1000) / 1000); return { x: 0, y: 0, w: 40, h: 30 }; }) as never;
  const one = { ...sim, shots: [{ id: "first", start: 0, end: 6, fade: 0.6 }, { id: "first", start: 6, end: 12, fade: 0.6 }] };
  for (const at of [0, 3.3, 6.59]) localWindow.BeeZillaVideoBook.drawFrame(ctx, one, { first: { width: 40, height: 30 } }, at, 640, 360);
  ok("the move starts with the picture and ends with it, the fade included", clock[0] === 0 && clock[1] === 0.5 && clock[2]! > 0.997 && clock[3]! > 0.08, clock);
  events.length = 0;
  localWindow.BeeZillaMotion.cropAt = () => ({ x: 0, y: 0, w: 40, h: 30 });
  events.length = 0;
  localWindow.BeeZillaVideoBook.drawFrame(ctx, sim, {}, 6, 640, 360);
  ok("a scene with no available pictures draws its chapter title instead of black", events.join() === "The storm", events);
}

// BZ-1217-VOICES: source subjects outrank the scene planner and model hints.
{
  const beat = (say: string, who = VB.NARRATOR, members?: string[]) => ({
    id: "source", say, who, picture: "Fixture", cast: [], focus: "",
    ...(members ? { quoteMembers: [members] } : {}),
  });
  const person = (id:string, name:string, gender:"female"|"male"|"any" = "any", group = false) =>
    ({ id, name, group, gender, speaks:true, kind:"person" as const });
  const god = person("lord", "The LORD God Almighty", "male");
  const angel = person("angel", "The LORD’s angel", "male");
  const hagar = person("hagar", "Hagar", "female");
  const jesus = person("jesus", "Jesus", "male");
  const people = person("people", "the people", "any", true);
  const naomi = person("naomi", "Naomi", "female");
  const ruth = person("ruth", "Ruth", "female");
  const moses = person("moses", "Moses", "male");
  const speakers = (text: string, cast: ReturnType<typeof person>[], model?: ReturnType<typeof beat>[], sceneCast?: string[]) =>
    VB.splitSpeechBeats([beat(text)], {exact:true,cast,model,sceneCast:sceneCast && new Set(sceneCast)}).filter(b=>b.say.startsWith("“"));
  const canonical = [
    ["Jonah 1:1–2", 'Now the LORD’s word came to Jonah the son of Amittai, saying, “Arise, go to Nineveh.”'],
    ["Jonah 3:1–2", 'The word of the LORD came to Jonah the second time, saying, “Arise, go to Nineveh.”'],
    ["Jeremiah 1:4–5", 'Now Yahweh’s word came to me, saying, “Before I formed you in the womb, I knew you.”'],
    ["Named word reporting subject", 'The word of God said, “Listen.”'],
  ] as const;
  for (const [reference, passage] of canonical) {
    const named = speakers(passage, [god], [], []);
    const omitted = speakers(passage, [], [], []);
    const unknownId = speakers(passage, [], [beat(passage,"god")], []);
    ok(reference + " attributes quoted words to the LORD without model hints",
      named[0]?.who === god.id && omitted[0]?.who === VB.SOURCE_DIVINE_SPEAKER && unknownId[0]?.who === VB.SOURCE_DIVINE_SPEAKER, {named, omitted, unknownId});
  }
  const cases = [
    { label:"an angel of the LORD is not the divine voice when the angel is not cast", text:'The angel of the LORD said to her, “Behold, you are with child.”', cast:[god,hagar], hints:["lord"], want:[VB.NARRATOR] },
    { label:"the cast angel speaks even when the model guesses the LORD", text:'The angel of the LORD said to her, “Behold, you are with child.”', cast:[god,hagar,angel], hints:["lord"], want:["angel"] },
    { label:"a subordinate clause does not make the people the speaker", text:'When the people heard this, Jesus said, “Follow me.”', cast:[jesus,people], hints:["people"], want:["jesus"] },
    { label:"an earlier clause object is not a second voice", text:'When Naomi saw Ruth, Naomi said, “Go back.”', cast:[naomi,ruth], hints:["naomi","ruth"], want:["naomi"] },
    { label:"regular postposed reporting tag identifies the speaker", text:'“Go back,” Naomi said.', cast:[naomi], want:["naomi"] },
    { label:"inverted postposed reporting tag identifies a divine title", text:'“Let there be light,” said God.', cast:[god], want:["lord"] },
    { label:"an unhinted singular pronoun carries a previous explicit divine speaker", text:'God said, “First.” He said, “Second.”', cast:[god], want:["lord","lord"] },
    { label:"spoke identifies its subject, not its plural listener", text:'Moses spoke to the people, “Do not fear.”', cast:[moses,people], want:["moses"] },
    { label:"source names outrank model groups and bypass only the scene cast gate", text:'Naomi warned Ruth, “Go back.”', cast:[naomi,ruth,people], hints:["people","ruth"], scene:["people","ruth"], want:["naomi"] },
    { label:"a model-only speaker outside the scene does not pass validation", text:'Someone called, “Hello.”', cast:[naomi,ruth], hints:["naomi"], scene:["ruth"], want:[VB.NARRATOR] },
    { label:"a full divine title is recognized", text:'The LORD God Almighty proclaimed, “Listen.”', cast:[god], want:["lord"] },
    { label:"a generic unnamed plural is neutral when there are no validated model speakers", text:'These witnesses responded, “We agree.”', cast:[god,naomi], want:[VB.NEUTRAL_CROWD] },
    { label:"a quoted pronoun favors its previous matching source speaker over a model suggestion", text:'Naomi declared, “First.” She said, “Second.”', cast:[naomi,ruth], hints:["ruth"], want:["naomi","naomi"] },
  ];
  for(const c of cases){
    const got = speakers(c.text,c.cast,c.hints?[beat(c.text,VB.NARRATOR,c.hints)]:undefined,c.scene);
    ok(c.label,JSON.stringify(got.map(b=>b.speakers?.join("+")??b.who))===JSON.stringify(c.want), got);
  }
  for(const title of ["the man of God","the Son of God"]) {
    const text = title + ' said, “Listen to me.”';
    const got = speakers(text,[god],[beat(text,"lord")]);
    ok("a title mentioning God is not the divine speaker: "+title,got[0]?.who===VB.NARRATOR,got);
  }

  // World English Bible (public domain), 66-book edition, dialogue excerpts:
  // https://ebible.org/engwebp/GEN01.htm; https://ebible.org/engwebp/GEN16.htm;
  // https://ebible.org/engwebp/EXO03.htm.
  const tests = [
    { reference:"Genesis 1:1–8", cast:[god], rows:[
      ['God said, “Let there be light,” and there was light.', ["lord"]],
      ['God called the light “day”, and the darkness he called “night”.', ["lord","lord"]],
      ['God said, “Let there be an expanse in the middle of the waters, and let it divide the waters from the waters.”', ["lord"]],
      ['God called the expanse “sky”.', ["lord"]],
    ]},
    { reference:"Genesis 16:7–13", cast:[god,angel,hagar], rows:[
      ['The LORD’s angel found her by a fountain of water in the wilderness, by the fountain on the way to Shur. He said, “Hagar, Sarai’s servant, where did you come from? Where are you going?”', ["angel"]],
      ['She said, “I am fleeing from the face of my mistress Sarai.”', ["hagar"]],
      ['The LORD’s angel said to her, “Return to your mistress, and submit yourself under her hands.”', ["angel"]],
      ['The LORD’s angel said to her, “I will greatly multiply your offspring, that they will not be counted for multitude.”', ["angel"]],
      ['The LORD’s angel said to her, “Behold, you are with child, and will bear a son. You shall call his name Ishmael, because the LORD has heard your affliction. He will be like a wild donkey among men. His hand will be against every man, and every man’s hand against him. He will live opposed to all of his brothers.”', ["angel"]],
      ['She called the name of the LORD who spoke to her, “You are a God who sees,” for she said, “Have I even stayed alive after seeing him?”', ["hagar","hagar"]],
    ]},
    { reference:"Exodus 3:1–6", cast:[god,angel,moses], rows:[
      ['Moses said, “I will go now, and see this great sight, why the bush is not burned.”', ["moses"]],
      ['When the LORD saw that he came over to see, God called to him out of the middle of the bush, and said, “Moses! Moses!”', ["lord"]],
      ['He said, “Here I am.”', ["moses"]],
      ['He said, “Don’t come close. Take off your sandals, for the place you are standing on is holy ground.”', ["lord"]],
      ['Moreover he said, “I am the God of your father, the God of Abraham, the God of Isaac, and the God of Jacob.”', ["lord"]],
    ]},
  ] as const;
  for (const t of tests) {
    const source = t.rows.map(([text])=>text).join(" ");
    const model = t.rows.map(([text,voices],i)=>({ ...beat(text),id:"fixture-"+i,quoteSpeakers:[...voices] }));
    const got = speakers(source,[...t.cast],model);
    const want = t.rows.flatMap(([,voices])=>[...voices]);
    ok(t.reference+" WEB: every quotation has the expected speaker",JSON.stringify(got.map(b=>b.who))===JSON.stringify(want),got);
    for (const line of got) console.log(t.reference+" "+(t.cast.find(r=>r.id===line.who)?.name??line.who)+": "+line.say);
  }
}

standin.kill();
console.log(failures ? `\n${failures} failed` : "\nall video-book checks passed");
process.exit(failures ? 1 : 0);
