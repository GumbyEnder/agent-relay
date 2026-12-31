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

/** One conversation: `hears` answers each clip, in order; the log is what the page was told to do. `guesses` are the clips asked about early. */
function talk(hears, said = "") {
  const log = [], clips = [], painted = [], looks = [], guesses = [];
  let ending = false, own = false;
  const host = {
    transcribe: (clip, _rate, soon) => {
      if (soon) { guesses.push(clip.length / RATE * 1000); return Promise.resolve(""); }
      clips.push(clip.length / RATE * 1000); const h = hears.shift(); return h instanceof Error ? Promise.reject(h) : Promise.resolve(h ?? "");
    },
    send: (text, heard) => log.push(heard ? `send:${text}|heard:${heard}` : `send:${text}`),
    began: () => { looks.push("began"); }, dropped: () => { looks.push("dropped"); },
    volume: (v, count) => log.push(count === undefined ? `volume:${v}` : `volume:${v}, count:${count}`), hold: () => log.push("hold"), resume: () => log.push("resume"),
    cut: () => { log.push("cut"); return said.slice(0, 20); },
    said: () => said, asking: () => ending,
    // While it counts: "ask" is for BeeZilla, everything else is done by the page (on-the-beat.js command).
    // `early` is asked with every answer of the transcriber; once they have finished it is asked again without it.
    counted: (text, early) => {
      if (early) log.push(`counted:${text}`); else if (/^(?:wait|hold on|slower)/i.test(text)) log.push(`at the end:${text}`);
      if (/stop\.$/i.test(text) || (!early && /^(?:wait|hold on)\b[^?]*$/i.test(text))) live.counting(false);
      return /\?$/.test(text) ? "ask" : early && /^(?:wait|hold on)\b/i.test(text) ? "wait" : "";
    },
    sounding: () => own,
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
  // Air: as loud as a voice, and nothing in it repeats itself.
  let air = 1, low = 0;
  const breath = async (ms, level = 0.15) => {
    for (let t = 0; t < ms; t += 40) {
      live.feed(Float32Array.from({ length: FRAME }, () => { air = (air * 16807) % 2147483647; low += (air / 1073741823 - 1 - low) * 0.35; return low * level * 3.6; }), RATE);
      await null; await null; await null; await null;
    }
  };
  return { live, host, log, clips, guesses, painted, looks, breath, speak: (ms, level = 0.15) => sound(ms, level), quiet: (ms) => sound(ms, 0.002), sound, asking: (v) => { ending = v; }, own: (v) => { own = v; } };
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
  // The next word doesn't have to be louder for it, even when the reply is a long one.
  await c.speak(320, 0.04); await c.quiet(500);
  assert.equal(c.clips.length, 2, "a quieter word after the door is still heard");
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
  // The first answer is the look at five seconds of sound with no pause: is anybody speaking at all?
  const c = talk(["First", "First part,", "second part."]);
  await c.speak(26000); await c.quiet(320); await c.speak(2000); await c.quiet(700);
  assert.deepEqual(c.log, ["send:First part, second part."]);
  assert.equal(c.clips.length, 3);
  assert.ok(c.clips[2] < 4000, "the first piece is not sent twice");
  const d = talk(Array(9).fill("on"));
  await d.speak(65000);
  assert.ok(d.clips.length <= 4 && d.clips[0] < 6000, `no pause at all: ${d.clips.length} clips in 65 s`);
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

await test("a noise that never stops is given up on within seconds, and an open microphone still ends", async () => {
  // A fan, a fridge, a road: steady, and louder than the bar a quiet room has.
  for (const level of [0.03, 0.2]) {
    const c = talk([]);
    await c.quiet(400); await c.sound(8000, level);
    const { hearing } = c.live.state();
    if (level < 0.05) assert.ok(!hearing && c.clips.length === 1, `${level}: ${c.clips.length} clips, hearing ${hearing}`);
    await c.sound(310_000, level);
    assert.match(c.log.at(-1), /^ended:.+five quiet minutes/, `${level}: ${c.log}`);
    assert.ok(c.clips.length <= 20, `${level}: ${c.clips.length} paid clips of nothing`);
  }
  // …and the reply is heard over it.
  const d = talk(Array(9).fill(""), "a long story about bees");
  await d.sound(9000, 0.03);
  d.live.playing(true);
  await d.sound(1000, 0.03);
  assert.ok(!d.live.state().held, `${d.log}`);
  // It stops while BeeZilla talks: the bar comes down again without waiting for the reply to end.
  await d.quiet(3000);
  assert.ok(d.live.state().threshold < 0.03, `${d.live.state().threshold}`);
  // Words after five seconds without a pause are words, not noise.
  const e = talk(["I was thinking that", "I was thinking that we need a flyer."]);
  await e.speak(9000); await e.quiet(700);
  assert.deepEqual(e.log, ["send:I was thinking that we need a flyer."]);
});

await test("muting right after speaking: what was said still goes, once its words are in", async () => {
  const c = talk(["Make me a flyer."]);
  await c.speak(1000); await c.quiet(80);
  c.live.mute(true);
  assert.equal(c.clips.length, 1, "it is written down at once");
  await c.speak(1500);
  assert.deepEqual([c.log, c.clips.length, c.painted.at(-1)[0]], [["send:Make me a flyer."], 1, "muted"], "and nothing after it");
  // Muted in the middle of their words over a reply: a cough leaves the reply alone.
  const d = talk([""], "a long story about bees");
  d.live.playing(true);
  await d.quiet(1200); await d.speak(600); d.live.mute(true); await d.quiet(200);
  assert.deepEqual(d.log, ["volume:0.25", "hold", "resume", "volume:1"]);
});

await test("a word or two of its own voice, turned down as soon as it is heard, is not an interruption either", async () => {
  const said = "Bees live in colonies of thousands. No bee lives alone";
  for (const [text, echo] of [["Bees live", true], ["colonies", true], ["Bees sting?", false], ["No.", false], ["Why?", false]]) {
    const c = talk([text], said);
    c.live.playing(true);
    await c.quiet(1200); await c.speak(320, 0.05); await c.quiet(1000);
    assert.equal(c.log.includes("cut"), !echo, `${text}: ${c.log}`);
  }
  // Said on, louder than an echo that was turned down: theirs, though the words are the reply's.
  const d = talk(["In colonies?"], said);
  d.live.playing(true);
  await d.quiet(1200); await d.speak(700); await d.quiet(1000);
  assert.deepEqual(d.log.at(-1), "send:In colonies?|heard:Bees live in colonie");
});

await test("while it counts, breathing is not a voice: nothing is turned down, held, written out or sent", async () => {
  const c = talk([]);
  c.live.counting(true);
  for (let i = 0; i < 4; i++) { await c.quiet(1000); await c.breath(3800); await c.quiet(3200); }
  assert.deepEqual([c.log, c.clips], [[], []]);
  assert.ok(!c.painted.some(([s]) => s === "hearing"), "and it never looks as if somebody spoke");
  assert.equal(c.painted.at(-1)[0], "counting");
  for (const level of [0.03, 0.08, 0.2]) { const x = Float32Array.from({ length: 1920 }, () => (Math.random() * 2 - 1) * level); assert.ok(Live.voiced(x, 48000) < 0.5, "hiss"); }
  for (const hz of [85, 120, 210, 330]) for (const rate of [16000, 44100, 48000]) {
    const x = Float32Array.from({ length: Math.round(rate * 0.04) }, (_, i) => { let v = 0; for (let h = 1; h < 9; h++) v += Math.sin((2 * Math.PI * hz * h * i) / rate + h) / h; return v * 0.05 + (Math.random() - 0.5) * 0.02; });
    assert.ok(Live.voiced(x, rate) > 0.6, `a voice of ${hz} Hz at ${rate}: ${Live.voiced(x, rate)}`);
  }
});

await test("while it counts, words turn it down and never hold it; what is about the count is done, a question is a turn", async () => {
  const c = talk(["Two, three, four.", "Slower.", "How many rounds?"]);
  c.live.counting(true);
  await c.quiet(1500); await c.speak(1200); await c.quiet(900);
  assert.deepEqual(c.log, ["volume:1, count:0.5", "counted:Two, three, four.", "volume:1"]);
  await c.quiet(1500); await c.speak(280); await c.quiet(900);
  assert.deepEqual(c.log.slice(3), ["counted:Slower."], "a word as short as a count turns nothing down");
  await c.quiet(1500); await c.speak(1200); await c.quiet(1000);
  assert.deepEqual(c.log.slice(4), ["volume:1, count:0.5", "counted:How many rounds?", "volume:1", "send:How many rounds?"]);
  assert.ok(!c.log.includes("hold") && !c.log.includes("cut"));
});

await test("BeeZilla answers over the count: talking over that ends the answer, not the count, and “stop” ends both", async () => {
  const c = talk(["Wait, what do you mean?", "Stop."], "You have done three rounds so far");
  c.live.counting(true); c.live.playing(true);
  await c.quiet(1200); await c.speak(900); await c.quiet(1000);
  assert.deepEqual(c.log, ["volume:0.4, count:1", "volume:0, count:1", "counted:Wait, what do you mean?", "cut", "at the end:Wait, what do you mean?", "volume:1", "send:Wait, what do you mean?|heard:You have done three "]);
  assert.equal(c.live.state().counting, true);
  c.live.busy(false); c.live.playing(true);
  await c.quiet(1200); await c.speak(320); await c.quiet(900);
  assert.deepEqual(c.log.slice(7).filter((l) => !/volume/.test(l)), ["counted:Stop.", "cut"]);
  assert.equal(c.live.state().counting, false);
});

await test("its own counts, given back by the room, turn nothing down; somebody talking through them does", async () => {
  const c = talk(Array(40).fill("two"));
  c.live.counting(true);
  for (let i = 0; i < 8; i++) { c.own(true); await c.speak(400, 0.1); await c.quiet(160); c.own(false); await c.quiet(440); }
  assert.ok(!c.log.some((l) => /volume|cut|hold|send/.test(l)), `${c.log}`);
  assert.ok(!c.painted.some(([s]) => s === "hearing"));
  assert.ok(c.live.state().threshold <= 0.03, `a quiet "stop" is still heard: ${c.live.state().threshold}`);
  const d = talk(["How many rounds have we done?"]);
  d.live.counting(true);
  await d.quiet(1000);
  for (let i = 0; i < 3; i++) { d.own(true); await d.speak(560); d.own(false); await d.speak(440); }
  await d.quiet(1000);
  assert.deepEqual(d.log, ["volume:1, count:0.5", "counted:How many rounds have we done?", "volume:1", "send:How many rounds have we done?"]);
});

await test("its opening line, given back by the room, is silent for a moment and goes on: no turn, nothing ended", async () => {
  const c = talk(["Box breathing. Breathe all the way out."], "Box breathing. Breathe all the way out. And breathe normally. Well done.");
  c.live.counting(true); c.live.playing(true);
  await c.quiet(1200); await c.speak(1000, 0.1); await c.quiet(900);
  assert.deepEqual(c.log, ["volume:0.4, count:1", "volume:0, count:1", "volume:1"]);
  assert.deepEqual([c.live.state().counting, c.live.state().playing], [true, true]);
});

await test("“stop” is done at once, also by somebody who counts along out loud and never pauses", async () => {
  // Their counts come every second: a pause is never long enough to end what they are saying.
  const late = [];
  const c = talk([]);
  c.live.counting(true);
  const answers = ["Two.", "Two, three.", "Four, stop."];
  c.host.transcribe = (_clip, _rate, soon) => new Promise((ok) => { if (!soon) late.push(() => ok(answers.shift())); });
  for (let i = 0; i < 3; i++) {
    await c.speak(320); await c.quiet(400); await c.speak(280);   // the answer comes while the next count is being said
    late.shift()?.(); await c.quiet(0); await c.speak(40); await c.quiet(400);
    late.splice(0).forEach((f) => f());
    await c.quiet(40);
  }
  assert.ok(c.log.some((l) => /stop/.test(l)) && !c.live.state().counting, `${c.log}`);
  assert.ok(!c.log.some((l) => l.startsWith("send")), `${c.log}`);
});

/** A count is on, and every answer of the transcriber comes when the test says so: `asked` holds [a guess?, how long its clip is, answer]. */
function counted(said) {
  const c = talk([], said), asked = [];
  c.host.transcribe = (clip, _rate, soon) => new Promise((ok, no) => asked.push([!!soon, Math.round(clip.length / RATE * 1000), async (t) => { if (t instanceof Error) no(t); else ok(t); await c.quiet(0); await null; await null; }]));
  c.live.counting(true);
  return Object.assign(c, { asked, stopped: () => !c.live.state().counting });
}

await test("“stop” over the count is asked about while it is said, and the first answer ends the count, not the slowest", async () => {
  const c = counted();
  await c.quiet(1000); await c.speak(480); await c.quiet(80);
  assert.deepEqual(c.asked.map(([soon]) => soon), [true, true, true], "in the middle of it twice, and as it ends");
  await c.quiet(240);
  assert.deepEqual(c.asked.map(([soon]) => soon), [true, true, true, false], "and as ever at its pause");
  await c.asked[1][2]("Stop.");
  assert.deepEqual([c.stopped(), c.log], [true, ["counted:Stop."]], "one of the four has come back");
  // The others say the same, later: nobody is told anything twice, and it is no message.
  for (const i of [0, 2, 3]) await c.asked[i][2]("Stop.");
  await c.quiet(1500);
  assert.ok(!c.log.some((l) => /send|say/.test(l)), `${c.log}`);
  assert.equal(c.live.state().hearing, false);
});

await test("an answer that comes at once still waits for the end of the word", async () => {
  const c = counted();
  await c.quiet(1000); await c.speak(320); await c.asked[0][2]("Stop");
  await c.speak(160); await c.quiet(120);
  assert.equal(c.stopped(), false, "they may go on");
  await c.quiet(40);
  assert.equal(c.stopped(), true);
});

await test("“stop saying hold” and “stop. What time is it?”: its first word alone is not all of it", async () => {
  const c = counted();
  await c.quiet(1000); await c.speak(300); await c.speak(300); await c.asked[0][2]("Stop."); await c.speak(300); await c.quiet(200);
  await c.asked[1][2]("Stop s-");
  for (const a of c.asked.slice(2)) await a[2]("Stop saying hold?");
  await c.quiet(200); await c.asked.at(-1)[2]("Stop saying hold?"); await c.quiet(1000);
  assert.deepEqual([c.stopped(), c.log.at(-1)], [false, "send:Stop saying hold?"], `${c.log}`);
  const d = counted();
  await d.quiet(1000); await d.speak(480); await d.quiet(160); await d.asked[0][2]("Stop.");
  assert.equal(d.stopped(), true);
  await d.speak(800); await d.quiet(320); await d.asked.at(-1)[2]("Stop. What time is it?"); await d.quiet(1000);
  assert.equal(d.log.at(-1), "send:Stop. What time is it?");
  // One short word more: “stop saying”, “stop, no”. A voice begins again, after a gap or after the “p” alone. The answers about
  // “stop” come late, as they do.
  for (const [first, between, more] of [[400, ["quiet", 80], 280], [400, ["quiet", 120], 160], [280, ["quiet", 80], 240], [480, ["quiet", 160], 320], [400, ["quiet", 40], 200], [280, ["breath", 80], 200], [240, ["breath", 40], 160]]) {
    const e = counted();
    await e.quiet(1000); await e.speak(first); await e[between[0]](between[1]);
    const early = e.asked.length;
    await e.speak(more); await e.quiet(200);
    assert.ok(early >= 1, `${early}`);
    for (const a of e.asked.slice(0, early)) await a[2]("Stop.");
    assert.equal(e.stopped(), false, `${first} ms, ${between}, ${more} ms more: ${e.log}`);
    await e.quiet(120); await e.asked.at(-1)[2]("Stop saying?"); await e.quiet(1000);
    assert.deepEqual([e.stopped(), e.log.at(-1)], [false, "send:Stop saying?"], `${e.log}`);
  }
});

await test("a “stop” as it is said: air, a gap, its one vowel, a gap, its “p”, and a breath out after it. Whichever answer comes first counts", async () => {
  const say = async (c) => { await c.quiet(1000); await c.breath(160); await c.quiet(40); await c.speak(200); await c.quiet(80); await c.breath(80); };
  const n = await (async () => { const c = counted(); await say(c); await c.quiet(160); return c.asked.length; })();
  assert.ok(n >= 3, `${n}`);
  for (let i = 0; i < n; i++) {
    const c = counted();
    await say(c); await c.quiet(160); await c.asked[i][2]("Stop.");
    assert.equal(c.stopped(), true, `answer ${i} of ${n}: ${c.log}`);
  }
  const c = counted();
  await say(c); await c.quiet(80); await c.breath(200); await c.quiet(160); await c.asked[1][2]("Stop.");
  assert.equal(c.stopped(), true, `a breath out after it: ${c.log}`);
});

await test("a clipped or whispered “stop” is a word too: a rush, a gap, and a sound four times as loud", async () => {
  const c = counted();
  await c.quiet(1000); await c.breath(160, 0.08); await c.quiet(40); await c.breath(160, 0.3); await c.quiet(80);
  assert.ok(c.asked.filter(([soon]) => soon).length >= 2, `${c.asked.length}`);
  await c.quiet(80); await c.asked[0][2]("Stop.");
  assert.equal(c.stopped(), false, "no voice in it: it may be a sharp breath, and one answer is not enough");
  await c.asked[1][2]("Stop.");
  assert.equal(c.stopped(), true, "two are");
});

await test("“okay… stop”: an answer about both words counts, also when “okay” has been dealt with meanwhile", async () => {
  const c = counted();
  await c.quiet(1000); await c.speak(400); await c.quiet(360);
  const okay = c.asked.findIndex(([soon]) => !soon);
  assert.ok(okay >= 0, "the pause after “okay” is long enough to ask");
  await c.speak(300);
  const both = c.asked.length - 1;
  assert.ok(both > okay && c.asked[both][0], "“stop” is asked about while it is said, as the second word");
  await c.asked[okay][2]("Okay."); await c.speak(120); await c.quiet(160);
  assert.equal(c.stopped(), false);
  await c.asked[both][2]("Okay, stop.");
  assert.equal(c.stopped(), true, `${c.log}`);
  // What is left after “okay” is too short to be asked for at its pause and is let go. The guess still counts.
  const d = counted();
  await d.quiet(1000); await d.speak(400); await d.quiet(360); await d.speak(160);
  await d.asked.find(([soon]) => !soon)[2]("Okay."); await d.quiet(400);
  assert.equal(d.live.state().hearing, false, "let go");
  await d.asked.at(-1)[2]("Okay, stop.");
  assert.equal(d.stopped(), true, `${d.log}`);
  // “Wait… stop”: “wait” is known, and still waiting for its end, when “stop” comes.
  const e = counted();
  await e.quiet(1000); await e.speak(400); await e.quiet(320);
  await e.asked.find(([soon]) => !soon)[2]("Wait,"); await e.speak(360); await e.quiet(80);
  await e.asked.at(-1)[2]("Wait, stop."); await e.quiet(80);
  assert.equal(e.stopped(), true, `${e.log}`);
});

await test("a guess about the last count, or about another conversation, does nothing to this one", async () => {
  for (const change of [(c) => { c.live.counting(false); c.live.counting(true); }, (c) => c.live.reset()]) {
    const c = counted();
    await c.quiet(1000); await c.speak(480); await c.quiet(200);
    change(c);
    for (const a of c.asked.filter(([soon]) => soon)) await a[2]("Stop.");
    assert.deepEqual([c.stopped(), c.log], [false, []]);
  }
  // What the whole of it says goes before a guess at its half.
  const c = counted();
  await c.quiet(1000); await c.speak(480); await c.quiet(320);
  await c.asked.at(-1)[2]("Start again?"); await c.asked[0][2]("Stop.");
  assert.equal(c.stopped(), false);
});

await test("the whole of a “stop” that has been done already comes back late, or not at all: no message, and nobody is asked to say it again", async () => {
  for (const answer of ["Stop.", "Okay, stop.", "", new Error("offline")]) {
    const c = counted();
    // (The page's own rule: what comes more than four seconds after the count has stopped is a message.)
    const until = c.host.counted; let quiet = 0;
    c.host.counted = (text, early) => (c.stopped() && quiet > 4000 ? "ask" : until(text, early));
    await c.quiet(1000); await c.speak(480); await c.quiet(320);
    await c.asked[0][2]("Stop.");
    assert.equal(c.stopped(), true);
    await c.quiet(quiet = 6000); await c.asked.at(-1)[2](answer); await c.quiet(2000);
    assert.ok(!c.log.some((l) => /^(?:send|say)/.test(l)), `${answer}: ${c.log}`);
    assert.equal(c.live.state().hearing, false);
  }
  // Said on in the same breath, it is a message as ever.
  const d = counted();
  await d.quiet(1000); await d.speak(480); await d.quiet(200); await d.asked[0][2]("Stop."); await d.speak(900); await d.quiet(320);
  await d.asked.at(-1)[2]("Stop. What time is it?"); await d.quiet(1000);
  assert.deepEqual([d.stopped(), d.log.at(-1)], [true, "send:Stop. What time is it?"]);
  // Nobody heard what came after it: then they are asked.
  const e = counted();
  await e.quiet(1000); await e.speak(480); await e.quiet(200); await e.asked[0][2]("Stop."); await e.speak(900); await e.quiet(320);
  await e.asked.at(-1)[2](new Error("offline"));
  assert.deepEqual([e.stopped(), e.log.at(-1)], [true, "say:I didn't catch that. Say it again?"]);
});

await test("a guess is believed for “stop” and for nothing else", async () => {
  for (const t of ["Start.", "Slower.", "Wait.", "Two.", "I'm dizzy.", "Don't stop.", "Stopwatch.", "The bus stop.", "When does it stop?", "", new Error("offline")]) {
    const c = counted();
    await c.quiet(1000); await c.speak(480); await c.quiet(80);
    for (const a of c.asked.splice(0)) await a[2](t);
    await c.quiet(160);
    assert.deepEqual([c.stopped(), c.log], [false, []], String(t));
  }
  for (const t of ["Okay, stop.", "Stop it!", "please stop", "No, stop. Stop.", "Now stop, please."]) {
    const c = counted();
    await c.quiet(1000); await c.speak(700); await c.quiet(80); await c.asked.at(-1)[2](t); await c.quiet(80);
    assert.equal(c.stopped(), true, t);
  }
});

await test("a slow answer: a second after the word, with no “stop” back, the whole clip is asked for once more, and its “stop” ends the count", async () => {
  const c = counted();
  await c.quiet(1000); await c.speak(480); await c.quiet(80);
  assert.deepEqual(c.asked.map(([soon]) => soon), [true, true, true], "in the middle of it twice, and as it ends");
  await c.quiet(220);   // quiet 300: the pause asks for the whole clip, as ever
  assert.deepEqual(c.asked.map(([soon]) => soon), [true, true, true, false]);
  await c.quiet(700);   // quiet 1000: a second after the word ended, and nothing has come back
  assert.equal(c.asked.length, 5, "one extra transcription, of the whole clip");
  const tail = c.asked[4];
  assert.equal(tail[0], false, "not another guess");
  assert.ok(tail[1] >= c.asked[3][1], "at least the pause's clip, the silence and all");
  await tail[2]("Stop.");
  assert.equal(c.stopped(), true, "the extra ask ends the count; nobody waits for the slow guesses");
  // The others say the same, later: nobody is told anything twice, and it is no message.
  for (const i of [0, 1, 2, 3]) await c.asked[i][2]("Stop.");
  assert.deepEqual([c.stopped(), c.log], [true, ["counted:Stop."]], "the late answers change nothing");
  await c.quiet(1500);
  assert.equal(c.asked.length, 5, "and nothing more is asked for");
});

await test("a misheard guess: “Ciao.” is no stop, a later “stop” still counts, and with every answer a mishear the one extra comes and its “stop” ends the count", async () => {
  const c = counted();
  await c.quiet(1000); await c.speak(480); await c.quiet(80);
  await c.asked[0][2]("Ciao.");
  await c.asked[1][2]("Stop.");
  assert.equal(c.stopped(), false, "the word still waits for its end");
  await c.quiet(120);
  assert.equal(c.stopped(), true, "the later “stop” counts, whatever came before it");
  await c.asked[2][2]("Ciao.");
  assert.deepEqual([c.stopped(), c.log], [true, ["counted:Stop."]], "and a mishear after the stop changes nothing");
  // And when every answer is a mishear: the extra ask comes about a second after the word, and its "stop" ends the count.
  const d = counted();
  await d.quiet(1000); await d.speak(480); await d.quiet(80);
  for (const a of d.asked.slice(0, 3)) await a[2]("Ciao.");
  await d.quiet(920);   // quiet 1000: the pause asked at 300, the extra at 1000
  assert.deepEqual(d.asked.map(([soon]) => soon), [true, true, true, false, false], "the pause's ask and the one extra");
  await d.asked[4][2]("Stop.");
  assert.equal(d.stopped(), true, `${d.log}`);
  await d.asked[3][2]("Stop.");
  assert.deepEqual([d.stopped(), d.log], [true, ["counted:Stop."]], "the late pause ask changes nothing");
});

await test("the extra ask is at most one per utterance, and none over a reply, for a breath or once the guesses are spent: the caps stand", async () => {
  const c = counted();
  await c.quiet(1000); await c.speak(480); await c.quiet(1000);
  assert.deepEqual(c.asked.map(([soon]) => soon), [true, true, true, false, false], "three guesses, the pause's ask, and the one extra");
  await c.quiet(5000);
  assert.equal(c.asked.length, 5, "and nothing more, however long the silence lasts");
  await c.asked[4][2]("Ciao.");
  // A second word in the same breath gets its guesses as ever, but no second extra.
  const before = c.asked.length;
  await c.speak(240); await c.quiet(1100);
  assert.equal(c.asked.length, before + 3, "the second word is guessed and asked for as ever, with no second extra");
  // Not when the guesses are spent, either.
  const g = counted();
  for (let i = 0; i < 2; i++) { await g.speak(400); await g.quiet(200); }
  await g.speak(400); await g.quiet(1100);
  assert.equal(g.asked.filter(([soon]) => !soon).length, 1, "the pause's ask as ever, and no extra once the guesses are spent");
  // Over a reply being said, no extra either: the clip may be its own words.
  const f = counted();
  f.live.playing(true);
  await f.quiet(1000); await f.speak(480); await f.quiet(1100);
  assert.deepEqual(f.asked.map(([soon]) => soon), [false], "the pause's ask as ever, and nothing over the reply");
  // A breath gets no extra: it is not a word.
  const e = counted();
  await e.quiet(1000); await e.breath(1200); await e.quiet(1100);
  assert.equal(e.asked.length, 0, "a breath is not asked about, early or late");
});

await test("guesses cost next to nothing: none for a breath, for counting along, over a reply or without a count, and never too many", async () => {
  const c = talk(Array(200).fill("Two."), "in two three four hold two three four");
  await c.quiet(1000); await c.speak(500); await c.quiet(1000);
  assert.equal(c.guesses.length, 0, "nothing is counted");
  c.live.busy(false); c.live.counting(true);
  await c.quiet(1000); await c.breath(3000); await c.quiet(600);
  assert.equal(c.guesses.length, 0, "a breath");
  for (let i = 0; i < 10; i++) { c.own(true); await c.speak(400); await c.quiet(100); c.own(false); await c.quiet(500); }
  assert.ok(c.guesses.length <= 3, `counting along: ${c.guesses.length}`);
  const d = talk(["you can say stop."], "It goes on, and you can say stop. I am here.");
  d.live.counting(true); d.live.playing(true);
  await d.quiet(1200); await d.speak(480, 0.1); await d.quiet(900);
  assert.equal(d.guesses.length, 0, "a reply is being said");
  const e = talk(Array(400).fill("Is that my phone?"));
  e.live.counting(true);
  for (let i = 0; i < 200; i++) { await e.quiet(400); await e.speak(500); await e.quiet(700); e.live.busy(false); }
  assert.ok(e.guesses.length > 100 && e.guesses.length <= Live.T.spare, `people talking in the room: ${e.guesses.length}`);
  assert.ok(e.guesses.every((ms) => ms < 2500), "short clips");
});

await test("“slower, and how many rounds is that?”: slower is done once, when they have finished", async () => {
  const c = talk(["Slower, and how many rounds?", "Slower, and how many rounds have we done?"]);
  c.live.counting(true);
  await c.quiet(1000); await c.speak(900); await c.quiet(480); await c.speak(500); await c.quiet(1000);
  assert.deepEqual(c.log.filter((l) => !/volume/.test(l)), ["counted:Slower, and how many rounds?", "counted:Slower, and how many rounds have we done?", "at the end:Slower, and how many rounds have we done?", "send:Slower, and how many rounds have we done?"]);
});

await test("“wait” stops the count when nothing more is said, not when it only begins a question", async () => {
  const c = talk(["Wait,", "Wait, what's the time?"]);
  c.live.counting(true);
  await c.quiet(1000); await c.speak(400); await c.quiet(400); await c.speak(900); await c.quiet(1000);
  assert.equal(c.live.state().counting, true, `${c.log}`);
  assert.equal(c.log.at(-1), "send:Wait, what's the time?");
  const d = talk(["Hold on."]);
  d.live.counting(true);
  await d.quiet(1000); await d.speak(500); await d.quiet(480);
  assert.equal(d.live.state().counting, true, "not yet: they may go on");
  await d.quiet(480);
  assert.deepEqual([d.live.state().counting, d.log.some((l) => l.startsWith("send"))], [false, false]);
});

await test("“okay, stop. Please stop.”: the second half is not a message", async () => {
  const c = talk(["Okay, stop.", ""]);
  c.live.counting(true);
  c.host.counted = (text) => { if (/stop/i.test(text)) { if (c.live.state().counting) c.live.counting(false); return ""; } return "ask"; };
  await c.quiet(1000); await c.speak(500); await c.quiet(500);
  assert.equal(c.live.state().counting, false);
  c.host.transcribe = () => Promise.resolve("Please stop.");
  await c.speak(500); await c.quiet(1200);
  assert.ok(!c.log.some((l) => l.startsWith("send")), `${c.log}`);
  c.host.transcribe = () => Promise.resolve("What's the time?");
  await c.speak(600); await c.quiet(1200);
  assert.equal(c.log.at(-1), "send:What's the time?");
});

await test("“okay, stop”, a breath, “please stop”: said in one go, the rest is no message either", async () => {
  // The first answer arrives while they are still talking: the count ends then, and what is left is only the second half.
  const c = talk([]), answers = ["Okay, stop.", "Please stop."], late = [];
  c.live.counting(true);
  c.host.counted = (text) => { if (!/stop/i.test(text)) return "ask"; if (c.live.state().counting) c.live.counting(false); return ""; };
  c.host.transcribe = (_clip, _rate, soon) => new Promise((ok) => { if (!soon) late.push(() => ok(answers.shift() ?? "")); });
  await c.quiet(1000); await c.speak(500); await c.quiet(340); await c.speak(200);
  late.shift()(); await c.speak(300);
  assert.equal(c.live.state().counting, false);
  await c.quiet(340); late.splice(0).forEach((f) => f()); await c.quiet(1500); late.splice(0).forEach((f) => f()); await c.quiet(500);
  assert.ok(!c.log.some((l) => l.startsWith("send")), `${c.log}`);
});

await test("somebody counting along doesn't turn it down; the late crumbs of an echo never add up", async () => {
  const c = talk(Array(30).fill("two, three"), "in two three four hold two three four out two three four");
  c.live.counting(true);
  for (let i = 0; i < 6; i++) { await c.quiet(700); await c.speak(600); await c.quiet(700); }
  assert.ok(!c.log.some((l) => /volume/.test(l)), `${c.log}`);
  // A whole phrase in one breath: once at most, until it knows what they are doing.
  for (let i = 0; i < 4; i++) { await c.quiet(700); await c.speak(1500); await c.quiet(900); }
  assert.ok(c.log.filter((l) => l === "volume:1, count:0.5").length <= 1, `${c.log}`);
  // The room gives each count back 60 ms longer than the page expects, and the transcriber takes its time.
  const d = talk([]);
  d.live.counting(true);
  d.host.transcribe = () => new Promise(() => {});
  for (let i = 0; i < 12; i++) { d.own(true); await d.speak(400, 0.1); d.own(false); await d.speak(80, 0.1); await d.quiet(520); }
  assert.deepEqual(d.log, []);
});

await test("a reply over the count that talks about stopping, given back by the room, stops nothing", async () => {
  const c = talk(["you can say stop."], "It goes on for as long as you like, and you can say stop. I am here.");
  c.live.counting(true); c.live.playing(true);
  await c.quiet(1200); await c.speak(700, 0.1); await c.quiet(900);
  assert.equal(c.live.state().counting, true, `${c.log}`);
  assert.ok(!c.log.some((l) => /cut|send|counted/.test(l)), `${c.log}`);
});

await test("words made out of breath are not believed, unless they stop the count", async () => {
  const c = talk(["Thanks for watching?", "Stop."]);
  c.live.counting(true);
  await c.quiet(1000); await c.breath(600); await c.quiet(900);
  assert.deepEqual(c.log, ["counted:Thanks for watching?"], "no turn");
  await c.quiet(1000); await c.breath(400); await c.quiet(900);
  assert.deepEqual([c.log.at(-1), c.live.state().counting], ["counted:Stop.", false], "a whispered stop");
});

await test("a lost connection doesn't end a count, and five minutes without a word don't either", async () => {
  const c = talk([new Error("offline"), new Error("offline"), new Error("offline"), new Error("offline")]);
  c.live.counting(true);
  for (let i = 0; i < 4; i++) { await c.breath(300); await c.quiet(1200); }
  assert.deepEqual([c.log, c.clips.length], [[], 4], "a short puff is asked about, since stop can be whispered; nobody is told it failed");
  await c.quiet(320000);
  assert.equal(c.live.state().on, true);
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
