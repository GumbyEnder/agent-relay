/**
 * The price comes first.
 *
 * Owner, 26 December 2026: "Remember, it's got to be properly priced before it's committed to", "priced on
 * user end so they get the this costs $2 or we can do it with full video for $7".
 *
 * What this pins: an order without an amount is answered with every way to make the book and the most each
 * can cost; nothing is asked of any maker before one is picked; what is picked is made in that way and never
 * costs more than its price; a question, a wish or a no spends nothing; an order that names an amount starts.
 *
 * Run: npx tsx scripts/test-video-book-price.ts   (about 15 seconds; every model is a stand-in)
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${extra === undefined ? "" : ` — ${JSON.stringify(extra).slice(0, 700)}`}`);
  }
}

const port = await new Promise<number>((resolve) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});
const LOG = join(mkdtempSync(join(tmpdir(), "vb-price-")), "standin.jsonl");
const standin = spawn(process.execPath, ["scripts/standin-video-book-provider.mjs", "--port", String(port), "--log", LOG], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise<void>((resolve) => standin.stdout!.once("data", () => resolve()));
process.on("exit", () => standin.kill());
const base = `http://127.0.0.1:${port}`;
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: `${base}/v1`, BZ_CHAT_KEY: "standin", BZ_CHAT_MODEL: "stand-in", BZ_EXTRACT_MODEL: "stand-in",
  BZ_VISION_MODEL: "stand-in-eyes", BZ_IMAGE_MODEL: "stand-in-image", BZ_VOICE_MODEL: "stand-in-voice",
  BZ_MUSIC_VIA_GATEWAY: base, BZ_DEFAULT_PLAN: "pro", BZ_VB_REFUSED_RETRY_MS: "150", BZ_VB_CLOCK_MS: "100",
});
for (const k of ["DATABASE_URL", "BRAVE_API_KEY", "BZ_VB_VOICES", "BZ_VB_STARTER_BUDGET", "BZ_CLIP_KEY", "BZ_CLIP_BASE_URL"]) delete process.env[k];
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === base || url.protocol === "data:") return nativeFetch(input, init);
  throw new Error(`Blocked non-fixture URL in the offline price suite: ${url.origin}`);
};

const VB = await import("../src/lib/buzzy/videoBook");
const { budgetInWords } = await import("../src/lib/buzzy/videoBookJob");

console.log("the prices a person is told:");
{
  const est = VB.estimateFormats({ minutes: 50 / 60, characters: 3, objects: 0, fixedLength: true }, VB.DEFAULT_PRICES);
  const three = VB.bookOffers(est, { pictures: true, canMove: true, wants: null });
  ok(`Ruth 1:14–18: ${VB.offerLine(three)}`, three.map((w) => w.format).join() === "videobook,movie,audiobook" && three[0]!.dollars < three[1]!.dollars && three[2]!.dollars < three[0]!.dollars, three);
  ok("each price has room for a picture that is made again, and is a round amount", three.every((w) => w.dollars >= est.find((e) => e.format === w.format)!.dollars * 1.2 - 0.001 && Number.isInteger(w.dollars * 2)), three);
  ok("no full video is offered where it can't be made, no pictures where there are none", VB.bookOffers(est, { pictures: true, canMove: false, wants: "movie" }).map((w) => w.format).join() === "videobook,audiobook" && VB.bookOffers(est, { pictures: false, canMove: true, wants: null }).map((w) => w.format).join() === "audiobook");
  ok("asked for sound only, sound only is offered", VB.bookOffers(est, { pictures: true, canMove: true, wants: "audiobook" }).length === 1);
  const [pictures, movie, sound] = three as [typeof three[0], typeof three[0], typeof three[0]];
  // As the job reads them.
  const pick = (words: string, ways = three) => {
    const p = VB.pickOffer(words, ways, budgetInWords(words));
    return p === "no" ? "no" : !p ? null : "format" in p ? `${p.format} ${p.dollars}` : p.absent ? `absent ${p.absent}` : p.less ? `less ${p.less}` : "which?";
  };
  const P = `videobook ${pictures!.dollars}`, M = `movie ${movie!.dollars}`, S = `audiobook ${sound!.dollars}`;
  const said: Array<[string | null, string[]]> = [
    [P, [`Make it with pictures for $${pictures!.dollars}.`, "with pictures", "pictures please", "Ok, go ahead", "yes please, make it now!", "go ahead", "No problem, go ahead", `$${pictures!.dollars}`, "the first one", "I'd like the version with pictures"]],
    [M, [`Make it as a full video for $${movie!.dollars}.`, "the full video please", "I want the full video", "the second one", `the $${movie!.dollars} one`, "Can you make it a full video?"]],
    [S, [`Make it as sound only for $${sound!.dollars}.`, "just the audio", "no pictures, just the sound", "no pictures"]],
    // A refusal in it, or two ways: asked again, which costs nothing.
    ["which?", ["no full video, pictures please", "not the full video, the one with pictures", "pictures, not the video", "Full video? No thanks", "Pictures? No thanks.", "no to the full video, pictures", "not sound only, with pictures", "no pictures, the full video", "I don't want pictures, the full video please",
      "don't make a video, sound only", "sound only $0.50 and pictures $2.50", "pictures or the full video", "I won't take the full video", "the full video instead of pictures", "not sound only", "the first one, not the second", "skip the full video"]],
    ["movie 20", ["$20", "spend up to $20"]],
    // Too little for that way: nothing starts.
    ["less videobook", ["pictures $1", "$1", "pictures $0.50", "$0.50 for pictures", "No, $2 is fine"]], ["less movie", ["full video for $4", "full video $0.50"]], ["less audiobook", ["sound only $0.25"]],
    ["no", ["no thanks", "Not now", "cancel", "No."]],
    // Nothing starts on these.
    [null, ["yes", "ok", "sure", "thanks", "great", "perfect", "now", "Thank you!", "What does the full video look like?", "Why is it $7?", "how long does the video take?", "it's for my grandchildren", "make Dora's coat blue", "make it 3 minutes",
      "yes but make it longer", "The boy finds $20 under his bed", "the pictures should be dark", "put pictures of bees in it", "The first scene is at the beach", "I like pictures of the sea", "my son made the video", "the last one was better"]],
  ];
  const wrong = said.flatMap(([want, list]) => list.filter((w) => pick(w) !== want).map((w) => [w, pick(w), want]));
  ok(`${said.reduce((n, [, l]) => n + l.length, 0)} answers to a price: picks, prices, too little, no, and what is none of them`, wrong.length === 0, wrong);
  ok("with one way to choose, a yes is a yes", ["yes", "ok", "Sure, thanks", "yes please"].every((w) => pick(w, [sound!]) === S) && pick("thanks", [sound!]) === null);
  ok("a way that isn't offered is never swapped for another", pick("full video $6", [pictures!]) === "absent movie" && pick("with pictures", [sound!]) === "absent videobook" && pick("the full video please", [pictures!, sound!]) === "absent movie");
}

console.log("nothing is made before one is picked:");
const job = await import("../src/lib/buzzy/videoBookJob");
const { bookTurnKind, runBookTurn } = await import("../src/lib/buzzy/videoBookTurn");
const { getSql } = await import("../src/lib/db");
const sql = await getSql();
const userId = "vb-price-user";
const calls = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []);
const paid = () => calls().filter((c) => c.kind === "image" || c.kind === "audio" || c.kind === "music").length;
const say = async (message: string, sessionId: string) => {
  const turn = await bookTurnKind({ userId, sessionId, message, clipAsked: false, classifyEdit: async () => true });
  const result = turn ? await runBookTurn({ userId, sessionId, message, turn, lockdown: false }) : null;
  const row = await job.bookInSession(sql, userId, sessionId);
  return { turn, result, row };
};
{
  const s = "sess_vb_price", order = await say("Make me an audiobook about Dora and her kite", s);
  const options = order.result?.choice?.options ?? [];
  ok("the reply names each way and its price, and that nothing is made yet", /With pictures[^\n]*: \$\d/.test(order.result?.replyText ?? "") && /Sound only[^\n]*: \$\d/.test(order.result?.replyText ?? "") && /Nothing is made before you pick one/.test(order.result?.replyText ?? ""), order.result?.replyText);
  ok("…with a button for each", options.length === 2 && options.every((o) => /\$\d/.test(o.label) && /^Make it .* for \$\d/.test(o.send)), options);
  ok("the book waits: no maker was asked for anything, and it is not in the list of books", order.row?.status === "held" && Boolean(order.row.data.offer) && paid() === 0 && (await job.listBooks(sql, userId)).length === 0 && !order.result?.videoBook, [order.row?.status, paid()]);
  await job.resumeBooks(sql);
  const question = await say("What would it look like with pictures?", s), asked = await say("Is my audiobook finished?", s);
  ok("a question starts nothing; the prices stay", question.row?.status === "held" && asked.row?.status === "held" && Boolean(asked.row.data.offer) && paid() === 0 && (question.result?.choice?.options.length ?? 0) === 2, [question.turn?.kind, asked.result?.replyText]);
  const longer = await say("make it 3 minutes", s);
  ok("a new length gives new prices, still unspent", longer.row?.status === "held" && longer.row.data.offer!.ways[0]!.dollars > order.row!.data.offer!.ways[0]!.dollars && /new/.test(longer.result?.replyText ?? "") && paid() === 0, [longer.row?.data.offer?.ways, longer.result?.replyText]);
  const story = await say("The boy finds $20 under his bed", s), yes = await say("yes", s);
  ok("an amount from the story picks nothing, and a bare yes to two ways starts nothing", story.row?.status === "held" && yes.row?.status === "held" && Boolean(yes.row.data.offer) && paid() === 0, [story.row?.status, yes.turn?.kind, yes.row?.status]);
  const little = await say("pictures for $2", s);
  ok("too little for that way: nothing starts, and it says what it can be for that", little.row?.status === "held" && Boolean(little.row.data.offer) && /For \$2 it can be about .* with pictures|isn't enough/.test(little.result?.replyText ?? "") && paid() === 0 && (little.result?.choice?.options.length ?? 0) === 2, [little.row?.data.offer?.ways, little.result?.replyText]);
  const no = await say("no thanks", s);
  ok("a no ends it, and nothing was spent", no.row?.status === "stopped" && /won't make it/.test(no.result?.replyText ?? "") && paid() === 0, no.result?.replyText);
  const again = await say("Make me an audiobook about Dora and her kite", s);
  ok("asked again, there is one price open, not two", (await sql`SELECT id FROM buzzy_video_books WHERE user_id = ${userId}`).length === 1 && again.row?.status === "held", again.row?.status);
  const price = again.row!.data.offer!.ways[0]!.dollars;
  const go = await say(options.length ? again.result!.choice!.options[0]!.send : "yes", s);
  ok("a pick starts it, and the reply says how and for how much at most", /with pictures now\. It costs \$[\d.]+ at most/.test(go.result?.replyText ?? "") && go.result?.videoBook?.started === true, go.result?.replyText);
  await job.settled(go.row!.id);
  const done = (await job.getBook(sql, go.row!.id))!;
  ok("it is made whole, in that way, and never costs more than its price", done.status === "done" && done.data.brief.format === "videobook" && done.budget_cents === Math.round(price * 100) && VB.spentDollars(done.data.spend) <= price && !done.data.offer, { status: done.status, held: done.held_for, price, spent: VB.spentDollars(done.data.spend), log: done.data.log.slice(-3) });
}
{
  const before = paid();
  const named = await say("Make me an audiobook about Dora and her kite for $4", "sess_vb_price_named");
  ok("an order that names an amount is priced already: it starts, with that ceiling", named.row?.budget_cents === 400 && !named.row.data.offer && named.result?.videoBook?.started === true, [named.row?.status, named.row?.budget_cents]);
  await job.settled(named.row!.id);
  ok("…and makes it", paid() > before && (await job.getBook(sql, named.row!.id))!.status === "done");
  const story = await say("Make me an audiobook about a boy who finds $20", "sess_vb_price_story");
  ok("an amount in the story is no budget: the price comes first", story.row?.status === "held" && Boolean(story.row.data.offer), [story.row?.status, story.row?.budget_cents]);
}

// "or we can do it with full video for $7": where a maker of real video is switched on.
console.log("the full video:");
{
  Object.assign(process.env, { BZ_CLIP_KEY: "standin", BZ_CLIP_BASE_URL: `${base}/v1`, BZ_CLIP_API: "openrouter", BZ_VB_CLIP_POLL_MS: "40" });
  const s = "sess_vb_price_movie", order = await say("Make me an audiobook about Dora and her kite", s), ways = order.row!.data.offer!.ways;
  ok(`three ways: ${VB.offerLine(ways)}`, ways.map((w) => w.format).join() === "videobook,movie,audiobook" && /As a full video[^\n]*: \$\d/.test(order.result?.replyText ?? ""), order.result?.replyText);
  const clips = () => calls().filter((c) => c.kind === "clip" && !c.refused);
  const words = order.result!.choice!.options.find((o) => /Full video/.test(o.label))!.send;
  // The words name a video, so the maker of single clips would take them too: they belong to the open price.
  const turn = await bookTurnKind({ userId, sessionId: s, message: words, clipAsked: true, classifyEdit: async () => false });
  ok("its button's words go to the book, not to the maker of single clips", turn?.kind === "note" && turn.row.id === order.row!.id, [words, turn?.kind]);
  await runBookTurn({ userId, sessionId: s, message: words, turn, lockdown: false });
  await job.settled(order.row!.id);
  const film = (await job.getBook(sql, order.row!.id))!, shots = film.data.scenes.flatMap((x) => x.shots), price = ways[1]!.dollars;
  ok("every picture became a piece of real video", film.status === "done" && film.data.brief.format === "movie" && shots.length >= 4 && shots.every((x) => VB.clipOf(x)?.url), { status: film.status, held: film.held_for, log: film.data.log.slice(-4), clips: shots.map((x) => x.clip) });
  ok("each starts from its own picture, is wide, silent, and long enough for its time on the screen", clips().length === shots.length && clips().every((c) => c.firstFrame === true && c.aspect === "16:9" && c.audio === false) && shots.every((x) => x.clip!.seconds >= Math.min(8, x.end! - x.start! + VB.CROSSFADE - 0.06)), clips());
  ok("the maker is told one camera move and closed mouths", clips().every((c) => /camera moves slowly (?:closer|back)/.test(String(c.prompt)) && /mouths stay closed/.test(String(c.prompt))), clips()[0]?.prompt);
  ok(`it cost ${VB.dollars(VB.spentDollars(film.data.spend))}, never more than the ${VB.dollars(price)} that was picked`, VB.spentDollars(film.data.spend) <= price && film.data.spend.clipSeconds === shots.reduce((n, x) => n + x.clip!.seconds, 0));
  const tl = VB.buildTimeline(film.id, film.data);
  ok("the film knows each piece and still has its picture", tl.shots.every((x) => x.clip?.url && x.clip.seconds >= 4 && x.url && x.url !== x.clip.url), tl.shots.map((x) => x.clip));
  // A restart while the maker works: what was asked for is found again, never paid for twice.
  const before = clips().length, again = structuredClone(film.data), last = again.scenes[0]!;
  const spent = again.spend.clipSeconds, half = last.shots.slice(0, 2);
  for (const [i, x] of half.entries()) x.clip = { of: x.picture!.assetId, seconds: x.clip!.seconds, job: `job-${i + 1}` };
  last.state = "voiced";
  await sql`UPDATE buzzy_video_books SET data = ${JSON.stringify(again)}::jsonb, status = 'running', lease_until = NULL WHERE id = ${film.id}`;
  job.kick(film.id);
  await job.settled(film.id);
  const back = (await job.getBook(sql, film.id))!;
  ok("after a restart the pieces already asked for are fetched, not asked for again", back.status === "done" && clips().length === before && back.data.spend.clipSeconds === spent && back.data.scenes[0]!.shots.every((x) => VB.clipOf(x)?.url), [back.status, clips().length - before]);
  // Stop is a stop, also in the middle of asking.
  const halt = structuredClone(back.data);
  for (const x of halt.scenes[0]!.shots) delete x.clip;
  halt.scenes[0]!.state = "voiced";
  await sql`UPDATE buzzy_video_books SET data = ${JSON.stringify(halt)}::jsonb, status = 'running', lease_until = NULL WHERE id = ${film.id}`;
  process.env.BZ_VB_CLIP_POLL_MS = "400";
  job.kick(film.id);
  for (let i = 0; i < 200 && clips().length === before; i++) await new Promise((r) => setTimeout(r, 5));
  await sql`UPDATE buzzy_video_books SET status = 'stopped' WHERE id = ${film.id}`;
  await job.settled(film.id);
  const asked = clips().length - before;
  ok("Stop in the middle of asking for clips stops the asking", (await job.getBook(sql, film.id))!.status === "stopped" && asked >= 1 && asked < shots.length, [asked, shots.length]);
  process.env.BZ_VB_CLIP_POLL_MS = "40";
  const base0 = clips().length;
  // Sent, and the answer never came: it may have been paid for, so it is not sent again, and it stays counted.
  const lost = structuredClone(back.data), first = lost.scenes[0]!.shots[0]!;
  first.clip = { of: first.picture!.assetId, seconds: first.clip!.seconds, asked: true };
  lost.scenes[0]!.state = "voiced";
  await sql`UPDATE buzzy_video_books SET data = ${JSON.stringify(lost)}::jsonb, status = 'running', lease_until = NULL WHERE id = ${film.id}`;
  job.kick(film.id);
  await job.settled(film.id);
  const after = (await job.getBook(sql, film.id))!;
  ok("a piece that was sent and never answered is not sent and paid for a second time", after.status === "done" && clips().length === base0 && Boolean(after.data.scenes[0]!.shots[0]!.clip?.failed) && after.data.spend.clipSeconds === spent, [after.status, clips().length - base0, after.data.scenes[0]!.shots[0]!.clip, after.data.spend.clipSeconds, spent]);
  // The maker won't take one: that picture stays a picture, and its video is not counted.
  const refused = structuredClone(back.data), one = refused.scenes[0]!.shots[1]!;
  refused.spend.clipSeconds -= one.clip!.seconds;
  delete one.clip;
  one.prompt = `${one.prompt} FAILCLIP`;
  refused.scenes[0]!.state = "voiced";
  await sql`UPDATE buzzy_video_books SET data = ${JSON.stringify(refused)}::jsonb, status = 'running', lease_until = NULL WHERE id = ${film.id}`;
  job.kick(film.id);
  await job.settled(film.id);
  const kept = (await job.getBook(sql, film.id))!;
  ok("a picture the maker won't move stays a picture, unpaid, and the film is finished", kept.status === "done" && Boolean(kept.data.scenes[0]!.shots[1]!.clip?.failed) && !VB.buildTimeline(kept.id, kept.data).shots[1]!.clip && kept.data.spend.clipSeconds === spent - back.data.scenes[0]!.shots[1]!.clip!.seconds, [kept.status, kept.data.scenes[0]!.shots[1]!.clip, kept.data.spend.clipSeconds, spent]);
}

// Owner, 26 December 2026: "u must let it do ALL of it 1 take".
console.log("one take:");
/** Wait for a book to end and touch nothing: no page is open and nobody says "keep going". */
const watch = async (id: string, seconds = 240) => {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const row = (await job.getBook(sql, id))!;
    if (["done", "failed", "stopped"].includes(row.status) || Date.now() > until || (row.status === "held" && !row.resume_at)) return row;
    await new Promise((r) => setTimeout(r, 50));
  }
};
{
  const s = "sess_vb_price_long", order = await say("Make me a video book on the end of the Roman Republic, 6 minutes", s);
  // The picture company turns the first pictures away: nobody says "keep going".
  await nativeFetch(`${base}/refuse-pictures`, { method: "POST", body: JSON.stringify({ n: 5 }) });
  const go = await say(order.result!.choice!.options[0]!.send, s), long = await watch(go.row!.id);
  ok("a longer book is made to its end after one pick, with no stop after three scenes", long.status === "done" && long.data.scenes.length > 3 && long.data.scenes.every((x) => x.state === "done") && !long.data.previewFirst, { status: long.status, held: long.held_for, scenes: long.data.scenes.map((x) => x.state), log: long.data.log.slice(-3) });
  ok("refused pictures are tried again by itself with no page open, and it says so", calls().some((c) => c.kind === "refused-image") && long.data.log.filter((l) => /picture maker.*try again by myself/.test(l.text)).length === 1, long.data.log.slice(0, 8));
  ok("…and it stayed under the price that was picked", VB.spentDollars(long.data.spend) <= long.budget_cents! / 100, [VB.spentDollars(long.data.spend), long.budget_cents]);

  // The same words again with less money than their pictures cost: a set text can't be made shorter.
  const voices = VB.buildTimeline(long.id, long.data).voice.length;
  const again = async (share: number) => {
    const data = structuredClone(long.data);
    for (const x of data.scenes) { x.state = "voiced"; x.shots = []; }
    data.spend = VB.emptySpend();
    data.log = [];
    const need = data.scenes.reduce((n, x) => n + VB.shotsFromBeats(x).length, 0), cents = Math.ceil(need * share * 14.1);
    await sql`UPDATE buzzy_video_books SET data = ${JSON.stringify(data)}::jsonb, status = 'running', budget_cents = ${cents}, lease_until = NULL WHERE id = ${long.id}`;
    const row = await watch(long.id), timeline = VB.buildTimeline(row.id, row.data);
    return { row, need, cents, timeline, made: row.data.scenes.reduce((n, x) => n + x.shots.filter((y) => y.picture).length, 0) };
  };
  /** 1 for a picture that was made, 0 for one that wasn't, in the order of the film. */
  const row01 = (row: typeof long) => row.data.scenes.flatMap((x) => x.shots).map((x) => (x.picture ? 1 : 0)).join("");
  const tight = await again(0.8);
  ok(`a plan over its price is made whole, with ${tight.made} of ${tight.need} pictures, and never stops for money`, tight.row.status === "done" && tight.timeline.complete && tight.timeline.voice.length === voices && tight.made < tight.need && tight.made >= Math.floor(tight.need * 0.7) && VB.spentDollars(tight.row.data.spend) * 100 <= tight.cents, { status: tight.row.status, held: tight.row.held_for, made: tight.made, need: tight.need, cents: tight.cents, spent: VB.spentDollars(tight.row.data.spend), log: tight.row.data.log.slice(-4) });
  ok("a picture that is left out is covered by the one before it, never two in a row", tight.timeline.shots.every((x, i, all) => i === all.length - 1 || x.end >= all[i + 1]!.start) && /^1(?:1|0(?=1))*$/.test(row01(tight.row)), row01(tight.row));
  const poor = await again(0.3);
  ok("far too little money still asks before it makes a poor book", poor.row.status === "held" && poor.row.held_for === "budget", [poor.row.status, poor.row.held_for, poor.made]);
}
{
  const s = "sess_vb_price_unusable", order = await say("Make me an audiobook about Dora and her kite", s);
  await nativeFetch(`${base}/unusable-pictures`, { method: "POST", body: JSON.stringify({ after: 1, n: 2 }) });
  const go = await say(order.result!.choice!.options[0]!.send, s), row = await watch(go.row!.id);
  const shots = row.data.scenes.flatMap((x) => x.shots), timeline = VB.buildTimeline(row.id, row.data);
  ok("one picture the maker won't draw doesn't stop the book: the one before it stays up", row.status === "done" && shots.filter((x) => x.failed && !x.picture).length === 1 && timeline.shots.length === shots.length - 1 && timeline.shots.every((x, i, all) => i === all.length - 1 || x.end >= all[i + 1]!.start) && VB.spentDollars(row.data.spend) <= row.budget_cents! / 100, { status: row.status, held: row.held_for, shots: shots.map((x) => Boolean(x.picture)), log: row.data.log.slice(-5) });
}

// "why 0 videos in my beezilla history then?": the page puts the finished film in the Library and the book remembers it.
console.log("the finished film in the Library:");
{
  const book = (await sql<{ id: string }>`SELECT id FROM buzzy_video_books WHERE user_id = ${userId} AND status = 'done' LIMIT 1`)[0]!, row = (await job.getBook(sql, book.id))!;
  const file = async (who: string, type: string) => Number((await sql<{ id: number }>`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES (${who}, ${`${who}-${type}-film`}, 'f', 'f', ${type}, 3, ${Buffer.from("abc")}) RETURNING id`)[0]!.id);
  const mine = await file(userId, "video/mp4"), theirs = await file("somebody-else", "video/mp4"), text = await file(userId, "text/plain");
  const answers = [await job.rememberFilm(sql, row, theirs, "v1-abc-1f"), await job.rememberFilm(sql, row, text, "v1-abc-1f"), await job.rememberFilm(sql, row, mine, "x"), await job.rememberFilm(sql, { ...row, status: "running" }, mine, "v1-abc-1f"), await job.rememberFilm(sql, row, mine, "v1-abc-1f")];
  const after = (await job.getBook(sql, book.id))!;
  ok("only the person's own video of a finished book is remembered as its film", answers.join() === "false,false,false,false,true" && after.data.film?.assetId === mine && (await job.bookSummary(sql, after)).film?.version === "v1-abc-1f", [answers, after.data.film]);
  const newer = Number((await sql<{ id: number }>`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES (${userId}, 'newer-film', 'f', 'f', 'video/mp4', 3, ${Buffer.from("abd")}) RETURNING id`)[0]!.id);
  await job.rememberFilm(sql, after, newer, "v1-abd-1f");
  const second = (await job.getBook(sql, book.id))!;
  ok("a newer film takes its place, and the older one is known as such", second.data.film?.assetId === newer && second.data.oldFilms?.join() === String(mine), [second.data.film, second.data.oldFilms]);
}

standin.kill();
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
