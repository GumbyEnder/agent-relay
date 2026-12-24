// node scripts/test-sweep-live-duplex.mjs. Live talk's judgement (public/buzzy/voice-duplex.js) on made-up
// sound: no browser, no microphone, no model. What a real page does with it: scripts/probe-live-talk.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const box = { window: {} };
vm.createContext(box);
vm.runInContext(readFileSync(new URL("../public/buzzy/voice-duplex.js", import.meta.url), "utf8"), box);
const D = box.window.BeeZillaDuplex;

const RATE = 48000, FRAME = 2048, MS = (FRAME / RATE) * 1000;
let seed = 7;
const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1;
/** One frame whose RMS is `level`. */
const frame = (level) => Float32Array.from({ length: FRAME }, () => noise() * level * Math.sqrt(3));

/** A room: BeeZilla's side is a few variables, the person's side is say(ms, words). */
function room({ echo = 0, hum = 0.002, saying = "Here are three things to check before you sign the quote." } = {}) {
  const log = [], sent = [], r = { phase: "listening", level: 0, duck: 1, held: false, saying, sent, log, words: [], clip: [] };
  const io = {
    rate: RATE,
    phase: () => r.phase,
    far: () => (r.phase === "speaking" && !r.held ? r.level * r.duck : 0),
    words: async (f32) => { r.clip.push(f32); const w = r.words.shift(); if (w instanceof Error) throw w; return w ?? ""; },
    saying: () => r.saying,
    duck: (on) => { r.duck = on ? 0.25 : 1; log.push(on ? "down" : "up"); },
    hold: () => { r.held = true; log.push("hold"); },
    release: () => { r.held = false; log.push("release"); },
    cut: (keep) => { r.held = false; r.duck = 1; r.phase = "thinking"; log.push(keep ? "cut-keep" : "cut"); },
    send: (t) => { sent.push(t); r.phase = "thinking"; log.push("send"); },
    missed: () => log.push("missed"),
    changed: () => {},
  };
  const e = (r.engine = D.create(io));
  r.run = async (ms, level = 0) => {
    for (let t = 0; t < ms; t += MS) {
      const far = io.far();
      e.feed(frame(Math.hypot(level, hum, far * echo)));
      // Words come back some frames later, as they would.
      await new Promise((ok) => setImmediate(ok));
    }
  };
  r.say = async (ms, words, level = 0.12) => { r.words.push(words); await r.run(ms, level); };
  r.speak = () => { r.phase = "speaking"; r.level = 0.25; };
  return r;
}

test("an ordinary sentence is sent by itself, once, with its first sound in it", async () => {
  const r = room();
  await r.run(1000);
  await r.say(1500, "What should I check first?");
  await r.run(1200);
  assert.deepEqual(r.sent, ["What should I check first?"]);
  const ms = (r.clip[0].length / RATE) * 1000;
  assert.ok(ms > 1500 + 400, "the clip keeps the moment before the first loud frame, " + ms);
});

test("a quiet room and a click send nothing and ask nobody for words", async () => {
  const r = room();
  await r.run(4000);
  await r.run(40, 0.4);
  await r.run(2000);
  assert.equal(r.clip.length, 0);
  assert.deepEqual(r.sent, []);
});

for (const echo of [0, 0.05, 0.2, 0.4]) {
  test(`BeeZilla's own voice coming back at ${echo} never stops it`, async () => {
    const r = room({ echo });
    await r.run(500);
    r.speak();
    await r.run(8000);
    assert.deepEqual(r.log, []);
  });
}

test("the reply getting louder part way does not stop it for good", async () => {
  const r = room({ echo: 0.1 });
  r.speak(); r.level = 0.08;
  await r.run(2000);
  r.words.push("check before you sign the quote", "three things to check before you sign");
  r.level = 0.5;
  await r.run(5000);
  assert.ok(!r.log.includes("cut"), r.log.join());
  assert.equal(r.held, false);
});

for (const nod of ["Uh-huh.", "Yeah.", "Okay, right.", "Mm-hmm", "I see.", "Got it, thanks."]) {
  test(`"${nod}" over the reply: it turns down, then carries on`, async () => {
    const r = room({ echo: 0.05 });
    r.speak();
    await r.run(1500);
    await r.say(350, nod);
    await r.run(1500);
    assert.deepEqual(r.log, ["down", "up"]);
    assert.deepEqual(r.sent, []);
    assert.equal(r.phase, "speaking");
  });
}

test("a long string of nods pauses it, and it goes on from there", async () => {
  const r = room();
  r.speak();
  await r.run(1500);
  await r.say(1100, "Yeah, yeah, okay, sure.");
  await r.run(1500);
  assert.deepEqual(r.log, ["down", "hold", "release", "up"]);
  assert.equal(r.phase, "speaking");
});

test("one short word that means stop, stops it", async () => {
  const r = room();
  r.speak();
  await r.run(1500);
  await r.say(300, "Stop.");
  await r.run(1500);
  assert.deepEqual(r.log, ["down", "cut"]);
  r.phase = "listening";                     // the cut reply has finished arriving
  await r.run(200);
  assert.deepEqual(r.sent, ["Stop."]);
});

test("a real interruption: down at once, paused within a second, answered whole", async () => {
  const r = room({ echo: 0.05 });
  r.speak();
  await r.run(2000);
  const from = r.log.length;
  await r.say(200, "Hold on, that's not what I asked.");
  assert.deepEqual(r.log.slice(from), ["down"], "turned down inside 200 ms");
  await r.run(700, 0.12);
  assert.deepEqual(r.log.slice(from), ["down", "hold"], "paused before the sentence is over");
  await r.run(900, 0.12);
  await r.run(1300);
  assert.equal(r.log.at(-1), "cut");
  assert.deepEqual(r.sent, [], "waits until the cut reply is out of the way");
  r.phase = "listening";
  await r.run(100);
  assert.deepEqual(r.sent, ["Hold on, that's not what I asked."]);
  assert.ok((r.clip[0].length / RATE) * 1000 > 1800 + 400, "every word is in the clip");
});

test("the reply's own words, heard back and written down, are not a person", async () => {
  const r = room();
  r.speak();
  await r.run(1000);
  await r.say(1200, "three things to check before you sign");
  await r.run(1500);
  assert.deepEqual(r.log, ["down", "hold", "release", "up"]);
  assert.deepEqual(r.sent, []);
});

test("something added while it is thinking is kept and answered next", async () => {
  const r = room();
  r.phase = "thinking";
  await r.run(300);
  await r.say(1200, "And keep it under two hundred dollars.");
  await r.run(1200);
  assert.deepEqual(r.sent, []);
  assert.equal(r.engine.state().queued, 1);
  r.speak();                                  // it starts on an answer that is already out of date
  await r.run(60);
  assert.deepEqual(r.log, ["cut-keep"]);
  r.phase = "listening";
  await r.run(100);
  assert.deepEqual(r.sent, ["And keep it under two hundred dollars."]);
});

test("a reply that starts while the person is talking makes room at once", async () => {
  const r = room();
  r.phase = "thinking";
  r.words.push("Actually make it blue.");
  await r.run(400, 0.12);
  r.speak();
  await r.run(900, 0.12);
  await r.run(1200);
  assert.deepEqual(r.log, ["down", "hold", "cut"]);
});

test("a pause after 'and' is not the end of the sentence", async () => {
  const r = room();
  await r.say(900, "I need a logo and");
  await r.run(1000);
  assert.deepEqual(r.sent, []);
  await r.say(900, "a business card.");
  await r.run(1200);
  assert.deepEqual(r.sent, ["I need a logo and a business card."]);
  const q = room();
  await q.say(900, "I need a logo and");
  await q.run(3000);
  assert.deepEqual(q.sent, ["I need a logo and"], "but it is not waited for forever");
});

test("'yes' right after a question is an answer; after a statement it is a nod", async () => {
  for (const [saying, want] of [["Should I book it?", ["Yes."]], ["It is booked.", []]]) {
    const r = room({ saying });
    r.speak();
    await r.run(1000);
    r.words.push("Yes.");
    await r.run(200, 0.12);
    r.phase = "listening";                    // the reply ends under the word
    await r.run(150, 0.12);
    await r.run(1500);
    assert.deepEqual(r.sent, want, saying);
  }
});

test("words that could not be read give the reply back and say so", async () => {
  const r = room();
  r.speak();
  await r.run(1000);
  await r.say(1200, new Error("offline"));
  await r.run(1500);
  assert.deepEqual(r.log, ["down", "hold", "release", "up", "missed"]);
});

test("two sentences keep their order when the first is slow to read", async () => {
  const r = room();
  let first;
  r.words.push(new Promise((ok) => (first = ok)), "Then the second.");
  await r.run(900, 0.12);
  await r.run(1000);
  await r.run(900, 0.12);
  await r.run(1000);
  assert.deepEqual(r.sent, []);
  first("The first one goes here.");
  await r.run(300);
  assert.deepEqual(r.sent, ["The first one goes here. Then the second."]);
});

test("very long talk is taken in pieces and sent as one", async () => {
  const r = room();
  r.words.push("part one", "part two.");
  await r.run(30000, 0.12);
  assert.deepEqual(r.sent, []);
  await r.run(2500);
  assert.deepEqual(r.sent, ["part one part two."]);
});

test("switched off, it does nothing more", async () => {
  const r = room();
  let done;
  r.words.push(new Promise((ok) => (done = ok)));
  await r.run(900, 0.12);
  await r.run(1000);
  r.engine.stop();
  done("Too late.");
  await r.run(500, 0.12);
  assert.deepEqual(r.sent, []);
});

test("words", () => {
  for (const s of ["uh huh", "Yeah, okay.", "Right right", "That makes sense."]) assert.ok(D.isNod(s), s);
  for (const s of ["no", "stop", "wait", "what?", "yes but make it blue", "hold on", "okay stop", "", "right side"]) assert.ok(!D.isNod(s), s);
  for (const s of ["I want the", "because", "red, green,", "so um"]) assert.ok(D.unfinished(s), s);
  for (const s of ["turn it on", "like that", "Is it the?", "a logo."]) assert.ok(!D.unfinished(s), s);
  assert.ok(!D.isEcho("the quote", "sign the quote"), "short answers may repeat the reply");
});

test("where they stopped listening", () => {
  const text = "One two three four. Five six seven eight. Nine ten.";
  const h = D.heardOf();
  h.part(0, 20); h.sound(1); h.sound(1);
  h.part(20, 22); h.sound(2);
  h.part(42, 9);
  assert.equal(h.upTo(text, 0), "");
  assert.equal(h.upTo(text, 1), "One two");
  assert.equal(h.upTo(text, 2), "One two three four.");
  assert.equal(h.upTo(text, 3), "One two three four. Five six");
  h.sound(1); h.end();
  assert.equal(h.upTo(text, 9), text);
  const flow = D.heardOf();                   // spoken as it is written, no parts
  flow.sound(4);
  assert.equal(flow.upTo("aaaa bbbb cccc dddd", 2), "aaaa bbbb");
  assert.equal(flow.upTo("aaaa bbbb cccc dddd", 4), "aaaa bbbb cccc dddd");
});
