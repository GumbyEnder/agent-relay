// node scripts/test-live-voice.mjs
// Live voice's turn-taking (public/buzzy/live-voice.js), run on made-up sound. Time is
// counted in audio, so whole conversations run at once: no browser, no key, no waiting.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ctx = vm.createContext({ console, Promise, Float32Array, Math, Error });
vm.runInContext(readFileSync(new URL("../public/buzzy/live-voice.js", import.meta.url), "utf8"), ctx);
const Live = ctx.BeeZillaLive;
const RATE = 16000, FRAME = 640;   // 40 ms

/** One conversation: `hears` answers each clip, in order; the log is what the page was told to do. */
function talk(hears, said = "") {
  const log = [], clips = [], painted = [], looks = [];
  let ending = false;
  const host = {
    transcribe: (clip) => { clips.push(clip.length / RATE * 1000); const h = hears.shift(); return h instanceof Error ? Promise.reject(h) : Promise.resolve(h ?? ""); },
    send: (text, heard) => log.push(heard ? `send:${text}|heard:${heard}` : `send:${text}`),
    began: () => { looks.push("began"); }, dropped: () => { looks.push("dropped"); },
    volume: (v) => log.push(`volume:${v}`), hold: () => log.push("hold"), resume: () => log.push("resume"),
    cut: () => { log.push("cut"); return said.slice(0, 20); },
    said: () => said, asking: () => ending,
    paint: (state, caption) => painted.push([state, caption]),
    say: (m) => log.push(`say:${m}`), ended: (why) => log.push(`ended:${why}`),
  };
  const live = Live.create(host);
  const sound = async (ms, level) => {
    for (let t = 0; t < ms; t += 40) {
      live.feed(Float32Array.from({ length: FRAME }, (_, i) => level * Math.SQRT2 * Math.sin(i / 3)), RATE);
      await null; await null; await null; await null;
    }
  };
  return { live, log, clips, painted, looks, speak: (ms, level = 0.15) => sound(ms, level), quiet: (ms) => sound(ms, 0.002), sound, asking: (v) => { ending = v; } };
}
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log("PASS", name); };

await test("a pause sends what was said, with no Send", async () => {
  const c = talk(["Make me a flyer."]);
  await c.quiet(400); await c.speak(1200); await c.quiet(560);
  assert.deepEqual(c.log, [], "not before the pause is over");
  await c.quiet(120);
  assert.deepEqual(c.log, ["send:Make me a flyer."]);
  assert.ok(c.clips[0] > 1200 + 300, `the clip holds the moment before the voice was noticed (${c.clips[0]} ms)`);
});

await test("a pause mid-sentence waits, and the rest joins it", async () => {
  const c = talk(["I want a flyer and", "I want a flyer and a poster."]);
  await c.speak(1000); await c.quiet(1200);
  assert.deepEqual(c.log, []);
  await c.speak(700); await c.quiet(700);
  assert.deepEqual(c.log, ["send:I want a flyer and a poster."]);
});

await test("the microphone stays open while BeeZilla thinks; what is said then goes next", async () => {
  const c = talk(["What can you do?", "Actually, tell me about pricing."]);
  await c.speak(800); await c.quiet(700);
  await c.speak(900); await c.quiet(700);
  assert.deepEqual(c.log, ["send:What can you do?", "cut"], "the answer to the first half is stopped, the words wait");
  c.live.busy(false);
  assert.equal(c.log.at(-1), "send:Actually, tell me about pricing.");
});

await test("talking over it: down, then held, then stopped, and it knows where it was cut", async () => {
  const c = talk(["No, make it blue instead."], "I made the flyer red with a big yellow title on it");
  c.live.playing(true);
  await c.quiet(1200); await c.speak(200);
  assert.deepEqual(c.log, ["volume:0.25"]);
  await c.speak(400);
  assert.deepEqual(c.log, ["volume:0.25", "hold"]);
  await c.quiet(700);
  assert.deepEqual(c.log, ["volume:0.25", "hold", "cut", "send:No, make it blue instead.|heard:I made the flyer red"]);
});

await test("mm-hm does not stop it", async () => {
  for (const noise of ["Mm-hmm.", "Yeah, yeah.", "Uh-huh", "Okay.", "Right."]) {
    const c = talk([noise], "and then we could print it on thick paper");
    c.live.playing(true);
    await c.quiet(1200); await c.speak(600); await c.quiet(900);
    assert.deepEqual(c.log, ["volume:0.25", "hold", "resume", "volume:1"], noise);
  }
});

await test("…but it is an answer when BeeZilla has just asked, or when nothing is playing", async () => {
  const c = talk(["Yes."], "Shall I print it?");
  c.live.playing(true); c.asking(true);
  await c.quiet(1200); await c.speak(400); await c.quiet(700);
  assert.match(c.log.at(-1), /^send:Yes\./);
  const d = talk(["Yes."]);
  await d.speak(400); await d.quiet(700);
  assert.deepEqual(d.log, ["send:Yes."]);
});

await test("stop means stop: no turn, no cost", async () => {
  const c = talk(["Okay, stop."], "a long story about bees");
  c.live.playing(true);
  await c.quiet(1200); await c.speak(600); await c.quiet(900);
  assert.deepEqual(c.log, ["volume:0.25", "hold", "cut"]);
});

await test("a cough or a door over the reply: it carries on", async () => {
  const c = talk([""], "a long story about bees");
  c.live.playing(true);
  await c.quiet(1200); await c.speak(320); await c.quiet(500);
  assert.deepEqual(c.log, ["volume:0.25", "volume:1"]);
  const click = talk([]);
  await click.speak(120); await click.quiet(600);
  assert.equal(click.clips.length, 0, "a click is never transcribed");
});

await test("its own voice through the speakers is not an interruption, and the bar goes up", async () => {
  const said = "I made the flyer red with a big yellow title on it";
  const c = talk(["the flyer red with a big yellow"], said);
  c.live.playing(true);
  await c.quiet(1200); await c.speak(900, 0.04); await c.quiet(500);
  assert.deepEqual(c.log, ["volume:0.25", "hold", "resume", "volume:1"]);
  assert.ok(c.live.state().threshold > 0.03);
});

await test("the answer arrives while they are still talking: it waits", async () => {
  const c = talk(["Make a flyer.", "for my bakery on Main Street."], "Sure, a flyer");
  await c.speak(700); await c.quiet(700);
  await c.speak(500);
  c.live.playing(true);
  assert.equal(c.log.at(-1), "hold");
  await c.speak(600); await c.quiet(700);
  c.live.busy(false);
  assert.equal(c.log.at(-1), "send:for my bakery on Main Street.|heard:Sure, a flyer");
});

await test("a steady noise is learned instead of transcribed over and over", async () => {
  const c = talk(["", "", "", ""]);
  await c.sound(1000, 0.03); await c.quiet(400);
  await c.sound(6000, 0.03);
  assert.ok(c.clips.length <= 2, `${c.clips.length} clips`);
});

await test("a long talker is written down in pieces, in order, as one turn", async () => {
  const c = talk(["First part,", "second part."]);
  await c.speak(26000); await c.quiet(320); await c.speak(2000); await c.quiet(700);
  assert.deepEqual(c.log, ["send:First part, second part."]);
  assert.equal(c.clips.length, 2);
  assert.ok(c.clips[1] < 4000, "the first piece is not sent twice");
  const d = talk(Array(9).fill("on"));
  await d.speak(65000);
  assert.ok(d.clips.length <= 3, `no pause at all: ${d.clips.length} clips in 65 s`);
});

await test("a transcriber that fails says so, and three in a row end it", async () => {
  const c = talk([new Error("x"), new Error("x"), new Error("x")]);
  for (let i = 0; i < 3; i++) { await c.speak(500); await c.quiet(700); }
  assert.equal(c.log.filter((l) => l.startsWith("say:")).length, 2);
  assert.match(c.log.at(-1), /^ended:.+typing still works/);
});

await test("mute hears nothing and sends what was already in; a new conversation starts clean", async () => {
  const c = talk(["Make a flyer and"]);
  await c.speak(800); await c.quiet(400);
  c.live.mute(true);
  assert.deepEqual(c.log, ["send:Make a flyer and"]);
  await c.speak(2000); await c.quiet(900);
  assert.equal(c.clips.length, 1);
  const d = talk(["For the old one.", "x"]);
  await d.speak(800); await d.quiet(400); d.live.reset(); await d.quiet(2000);
  assert.deepEqual(d.log, []);
});

await test("what they point at is taken as they begin to speak, and let go when it came to nothing", async () => {
  const c = talk(["Make this bigger.", ""]);
  await c.speak(200);
  assert.deepEqual(c.looks, ["began"]);
  await c.speak(800); await c.quiet(700);
  assert.deepEqual([c.looks, c.log], [["began"], ["send:Make this bigger."]]);
  c.live.busy(false);
  await c.speak(600); await c.quiet(700);
  assert.deepEqual(c.looks, ["began", "began", "dropped"]);
});

await test("an open microphone nobody uses ends by itself", async () => {
  const c = talk([]);
  for (let i = 0; i < 7600; i++) c.live.feed(new Float32Array(FRAME), RATE);
  assert.match(c.log[0], /^say:Still listening/);
  assert.match(c.log[1], /^ended:.+five quiet minutes/);
  assert.equal(c.log.length, 2);
});

await test("how long a pause may last", () => {
  const { pauseFor, T, isGoOn, isHush, isEcho } = Live;
  assert.equal(pauseFor("Make it blue."), T.done);
  assert.equal(pauseFor("make it blue"), T.normal);
  for (const t of ["make it blue and", "I want to,", "so um", "The.", "with my…"]) assert.equal(pauseFor(t), T.unfinished, t);
  for (const t of ["No.", "okay stop", "yes please do that now", "uh-uh", "wait"]) assert.equal(isGoOn(t), false, t);
  for (const t of ["Stop.", "Wait, wait.", "Hold on!", "okay, stop please"]) assert.equal(isHush(t), true, t);
  for (const t of ["stop the timer at five", "wait for the invoice"]) assert.equal(isHush(t), false, t);
  assert.equal(isEcho("make it red", "I can make it blue for you"), false);
});
console.log(`${n} live voice checks passed`);
