// A stand-in for every model a video book calls, for scripts/test-video-book.ts and
// scripts/probe-video-book.mjs. No key, no network, no cost.
//
// It speaks the same wire formats as the real providers BeeZilla uses (OpenAI-style
// /v1/chat/completions on BZ_CHAT_BASE_URL, and the managed music gateway's POST /music):
//   - a chat call answers by which BeeZilla prompt asked: the quick sizing, the plan, a scene's
//     beats, a note folded in, research notes, "book or clip?", or a plain Talk reply (echoed);
//   - a picture call (modalities: image) answers a PNG with a lighter "face" box at a known place
//     (x 0.66, y 0.32), so the camera's focus can be checked, and logs how many reference pictures
//     came with it and the shape asked for;
//   - a picture look (BeeZilla's eyes) answers with the face box as JSON after the answer mark;
//   - a voice call (modalities: audio, stream) streams 24 kHz PCM16 of a soft tone, about 0.4 s a
//     word, and the words back as the transcript;
//   - POST /music answers a WAV of a soft chord, and logs whether it was asked to be instrumental.
// Every call is appended to STANDIN_LOG (JSON lines) so the tests can check what was asked.
//
// usage: node scripts/standin-video-book-provider.mjs [--port 8250]
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { PNG } from "pngjs";

const arg = (flag, env, fallback) => {
  const i = process.argv.indexOf(flag);
  if (i > 0 && process.argv[i + 1]) return process.argv[i + 1];
  return process.env[env] || fallback;
};
const PORT = Number(arg("--port", "STANDIN_PORT", 8250));
const LOG = arg("--log", "STANDIN_LOG", "");
const DELAY = Number(arg("--delay", "STANDIN_DELAY_MS", 0));
const LARGE_PICTURE_PROBE = arg("--large-picture-probe", "STANDIN_LARGE_PICTURE_PROBE", "0") === "1";
// These are synthetic failure modes for the worker tests; the normal stand-in is unchanged.
const VOICE_EXTRA = arg("--voice-extra", "STANDIN_VOICE_EXTRA", "off");
let extraOnceCalls = 0;
function extraVoiceWords(requested) {
  const once = VOICE_EXTRA === "once" || (VOICE_EXTRA === "fixture" && requested === "A voice verification once fixture.");
  const always = VOICE_EXTRA === "always" || (VOICE_EXTRA === "fixture" && requested === "A voice verification always fixture.");
  return always || (once && extraOnceCalls++ === 0);
}
const W = LARGE_PICTURE_PROBE ? 2752 : 960, H = LARGE_PICTURE_PROBE ? 1536 : 540;

function note(entry) {
  if (!LOG) return;
  try { appendFileSync(LOG, JSON.stringify({ at: Date.now(), ...entry }) + "\n"); } catch { /* best effort */ }
}

const textOf = (m) => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((p) => (typeof p === "string" ? p : p?.text || "")).join(" ") : "");
const imagesIn = (m) => (Array.isArray(m?.content) ? m.content.filter((p) => p && p.type === "image_url").length : 0);

const seenOnce = new Set();
/** True the first time a name is asked for. */
function firstTime(name) { if (seenOnce.has(name)) return false; seenOnce.add(name); return true; }

let pictureCount = 0;
function picture(seed) {
  const png = new PNG({ width: W, height: H });
  let noise = seed | 0;
  const hue = (seed * 47) % 360;
  const [r, g, b] = hsl(hue, 0.35, 0.32);
  const fx = Math.round(W * 0.66), fy = Math.round(H * 0.32), fw = Math.round(W * 0.12), fh = Math.round(H * 0.2);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inFace = Math.abs(x - fx) < fw / 2 && Math.abs(y - fy) < fh / 2;
      const shade = 0.75 + 0.25 * (x / W);
      png.data[i] = inFace ? 235 : Math.round(r * shade);
      png.data[i + 1] = inFace ? 205 : Math.round(g * shade);
      png.data[i + 2] = inFace ? 180 : Math.round(b * shade);
      if (LARGE_PICTURE_PROBE && !inFace) {
        noise ^= noise << 13; noise ^= noise >>> 17; noise ^= noise << 5;
        png.data[i] = noise & 255; png.data[i + 1] = (noise >>> 8) & 255; png.data[i + 2] = (noise >>> 16) & 255;
      }
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png).toString("base64");
}
function hsl(h, s, l) {
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

function tone(seconds, rate = 24000, freq = 196) {
  const n = Math.max(1, Math.round(seconds * rate));
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / 1200, (n - i) / 1200);
    const v = Math.sin((2 * Math.PI * freq * i) / rate) * 0.18 * env + Math.sin((2 * Math.PI * freq * 1.5 * i) / rate) * 0.06 * env;
    buf.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return buf;
}
function wav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// ── What BeeZilla's prompts get back ──────────────────────────────────────────
const QUICK = {
  title: "The Vision by the River",
  minutes: 2,
  characters: 1,
  objects: 1,
  audience: "adults who love the Bible",
  look: "realistic cinematic photographs",
  wants: null,
  text: "",
  rules: ["God is never shown with a face or a human body."],
  questions: [
    { ask: "Who is it for?", guess: "adults who love the Bible", options: ["Adults", "Children", "Everyone"] },
    { ask: "How long should it be?", guess: "about 2 minutes", options: ["2 minutes", "5 minutes", "10 minutes"] },
    { ask: "Realistic or illustrated?", guess: "realistic", options: ["Realistic", "Illustrated"] },
  ],
};
const PLAN = {
  brief: { title: "The Vision by the River", subtitle: "A video book", audience: "adults who love the Bible", purpose: "to feel the awe of the vision", minutes: 2, language: "English", source: { kind: "original", name: "" } },
  pillars: { brand: "deep blue and gold", palette: ["deep blue", "gold", "amber"], look: "realistic cinematic photographs, natural light", feel: "reverent, awe-struck", emotion: "wonder, fear, hope", writing: "spoken to one person, plain words", music: "lyre, harp, frame drum, low strings", era: "Babylon, about 593 BC, by the river Kebar", rules: ["God is never shown with a face or a human body."] },
  cast: [
    { id: "ezekiel", name: "Ezekiel", kind: "person", look: "a priest of about 30, olive skin, dark beard, cream linen robe with a blue border", head: "deep-set brown eyes, short dark beard, a plain cloth head wrap", speaks: true, gender: "male", age: "about 30", direction: "quiet, awed, slow" },
    { id: "the-wheels", name: "The wheels", kind: "object", look: "a wheel crossing a wheel at right angles, rims full of eyes, gleaming like beryl", head: "", speaks: false, gender: "any", age: "" },
  ],
  scenes: [
    { title: "By the river", summary: "Ezekiel sits with the exiles by the river Kebar when the sky opens.", emotion: "stillness, longing", cast: ["ezekiel"] },
    { title: "The wheels", summary: "He sees the wheels full of eyes beside the living creatures.", emotion: "awe, fear", cast: ["ezekiel", "the-wheels"] },
  ],
  questions: [{ ask: "Who is it for?", why: "I'm going with: adults", options: ["Adults", "Children"] }],
  research: ["Babylonian exile clothing 6th century BC"],
};
// Two people in one scene, for the rules about faces: the planner stays on Dora, then on empty places.
const KITE_PLAN = {
  brief: { title: "The Kite on the Hill", subtitle: "", audience: "everyone", purpose: "", minutes: 1, language: "English", source: { kind: "original", name: "" } },
  pillars: { brand: "", palette: ["red", "green"], look: "realistic cinematic photographs", feel: "warm", emotion: "joy", writing: "plain words", music: "acoustic guitar", era: "today, a green hill", rules: [] },
  cast: [
    { id: "dora", name: "Dora", kind: "person", look: "a girl of about 12, red coat, brown braid", head: "freckles, brown eyes", speaks: false, gender: "female", age: "12" },
    { id: "milo", name: "Milo", kind: "person", look: "a boy of about 10, green jacket, short black hair", head: "round face", speaks: false, gender: "male", age: "10" },
  ],
  scenes: [{ title: "The kite", summary: "Dora and Milo fly a kite.", emotion: "joy", cast: ["dora", "milo"] }],
  questions: [], research: [],
};
const KITE_BEATS = [
  { say: "On the green hill above the town, Dora holds the string and Milo holds the big red kite.", who: "narrator", picture: "The hill above the town, the two children small on it.", cast: ["dora", "milo"], shot: "wide", focus: "the hill", move: "pull" },
  { say: "The wind comes up the slope and combs the grass flat all the way to the old stone wall.", who: "narrator", picture: "Wind in the grass by the wall.", cast: [], shot: "wide", focus: "the grass", move: "pan" },
  { say: "Dora watches the clouds and counts under her breath, waiting for the one good moment to run.", who: "narrator", picture: "Dora looks up at the clouds.", cast: ["dora"], shot: "face", focus: "Dora", move: "push" },
  { say: "Dora feels the string go tight in her hand, and she laughs out loud before she can stop.", who: "narrator", picture: "Dora laughs as the string goes tight.", cast: ["dora"], shot: "face", focus: "Dora's face", move: "push" },
  { say: "The string hums, thin as a hair, and somewhere far up the kite pulls like a living thing.", who: "narrator", picture: "The string against the sky.", cast: [], shot: "detail", focus: "the string", move: "pan" },
  { say: "Far below, the town is all roofs and chimneys, and nobody there has looked up yet today.", who: "narrator", picture: "The roofs of the town.", cast: [], shot: "wide", focus: "the roofs", move: "pan" },
];
const romanScenes = [
  ["Rome Divided", "Debt and inequality set the Roman Republic against itself."],
  ["The Gracchi", "Land reform breaks a political taboo."],
  ["Marius and Sulla", "Generals bring rival armies into politics."],
  ["Sulla Marches on Rome", "A Roman army enters its own city."],
  ["The First Triumvirate", "Caesar, Pompey and Crassus make a private alliance."],
  ["Caesar in Gaul", "Conquest gives Caesar money, troops and fame."],
  ["Crassus Falls", "The alliance fractures after the disaster at Carrhae."],
  ["A Senate Ultimatum", "The Senate demands Caesar give up his command."],
  ["The Rubicon", "Caesar brings his legion across into Italy."],
  ["Pompey's Flight", "Pompey gives up Rome and regroups in Greece."],
  ["Pharsalus", "Caesar defeats Pompey and wins the civil war."],
  ["Pardons and Power", "Caesar pardons old rivals while building personal power."],
  ["Dictator for Life", "A perpetual dictatorship alarms senators including Brutus."],
  ["The Ides of March", "The conspirators assassinate Caesar; senators fail to restore the Republic."],
];
const romanPlan = {
  ...PLAN,
  brief: { ...PLAN.brief, title: "The End of the Roman Republic", minutes: 14 },
  cast: [{ ...PLAN.cast[0], id: "caesar", name: "Caesar" }],
  scenes: romanScenes.map(([title, summary]) => ({ title, summary, cast: ["caesar"], emotion: "tense" })),
};
function romanBeats(user) {
  const end = /"The Ides of March"/.test(user);
  const saw = /present speaking cast IDs only: caesar/.test(user);
  const quote = /"The Rubicon"/.test(user);
  if (!saw || !/1–3 short spoken lines/.test(user)) throw Error("missing bounded cast dialogue instruction");
  return [
    { say: end ? "On the Ides of March, the senators stabbed Caesar and failed to restore the Republic." : "Civil strife forced the people of Rome to ask who held the real power.", who: "narrator", picture: "A public Roman building", cast: [] },
    { say: quote ? "The die is cast." : "Rome is still ours to govern.", who: quote && !/Rewrite:/.test(user) ? "not-in-this-scene" : "caesar", picture: "Caesar on a Roman road", cast: ["caesar"] },
  ];
}
function beats(n) {
  const a = [
    { say: "In the thirtieth year, by the river Kebar, the heavens opened and I saw visions of God.", who: "ezekiel", picture: "Ezekiel sitting by a wide river at dawn, looking up as the sky opens", cast: ["ezekiel"], focus: "Ezekiel's face", move: "pull" },
    { say: "A stormy wind came out of the north, a great cloud, with flashing fire all around it.", who: "narrator", picture: "A great storm cloud with fire rolling over the plain toward the river", cast: [], focus: "the fire in the cloud", move: "push" },
    { say: "And he could not look away, though his heart shook within him.", who: "narrator", picture: "Close on Ezekiel, eyes wide, the glow of fire on his face", cast: ["ezekiel"], focus: "Ezekiel's eyes", move: "push" },
  ];
  const b = [
    { say: "Beside each living creature stood a wheel on the earth, a wheel within a wheel.", who: "narrator", picture: "A great wheel within a wheel standing on the earth beside the river", cast: ["the-wheels"], focus: "the wheel's rim", move: "pull" },
    { say: "Their rims were high and dreadful, and full of eyes all around.", who: "ezekiel", picture: "The rims of the wheels covered in eyes, Ezekiel small in the foreground", cast: ["the-wheels", "ezekiel"], focus: "the eyes on the rim", move: "push" },
  ];
  return n === 1 ? a : b;
}

function chatAnswer(body) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  const sys = msgs.filter((m) => m.role === "system").map(textOf).join("\n");
  const user = msgs.filter((m) => m.role === "user").map(textOf).join("\n");
  if (/You size up a request for a video book/.test(sys) && /audiobook of Ruth chapter 1/i.test(user)) {
    return { kind: "quick", text: JSON.stringify({ ...QUICK, wants: "movie", questions: [
      { ask: "Narrator only or separate voices for each speaking character?", guess: "narrator only", options: ["Narrator only", "Different voices"] },
      { ask: "Do you prefer audiobook or video?", guess: "video", options: ["Audiobook", "Video"] },
      { ask: "How long should it be?", guess: "six minutes", options: ["Six minutes"] },
      { ask: "What music should accompany it?", guess: "quiet acoustic harp", options: ["Quiet acoustic harp", "Gentle flute"] },
    ] }) };
  }
  if (/You size up a request for a video book/.test(sys)) return { kind: "quick", text: JSON.stringify(QUICK) };
  if (/You plan a video book for BeeZilla/.test(sys)) return { kind: "plan", text: JSON.stringify(/Dora and her kite/i.test(user) ? KITE_PLAN : /Roman Republic/i.test(user) ? romanPlan : PLAN) };
  if (/You write one scene of a video book/.test(sys)) {
    const n = /Scene (\d+) of/.exec(user);
    return { kind: "scene", text: JSON.stringify({ beats: /The Kite on the Hill/i.test(user) ? KITE_BEATS : /End of the Roman Republic/i.test(user) ? romanBeats(user) : beats(n ? Number(n[1]) : 1) }) };
  }
  if (/You apply a person's note to their video book/.test(sys)) {
    if (/(?:Make the narrator a woman[’']s voice|would rather hear a female narrator)/i.test(user)) return { kind: "fold", text: JSON.stringify({
      cast: [{ id: "narrator-voice", voice: "female", gender: "female", redo: true }],
      say: "Changed the narrator to a female voice."
    }) };
    if (/FAILFOLD/.test(user)) return { kind: "fold", text: "I could not work that out, sorry." };
    const older = /older/i.test(user);
    return { kind: "fold", text: JSON.stringify(older
      ? { cast: [{ id: "ezekiel", look: "a priest of about 60, grey beard, cream linen robe with a blue border", redo: true }], say: "Ezekiel is older now; his pictures are being remade." }
      : { answers: [{ q: "q1", answer: "children" }], brief: { audience: "children" }, say: "It's for children now." }) };
  }
  if (/plan web research for a video book/.test(sys)) return { kind: "research-plan", text: JSON.stringify({ queries: Array.from({ length: 60 }, (_, i) => "Synthetic location and clothing detail " + i) }) };
  if (/turn search results into notes|keep BeeZilla's notes/.test(sys)) return { kind: "notes", text: JSON.stringify({ notes: ["Exiles wore wool tunics and cloaks.", "The river Kebar was a canal near Nippur."] }) };
  if (/Do their words ask for a NEW one to be made now\?/.test(sys)) return { kind: "classify", text: /now make the audiobook|turn this into an audiobook|make me another audiobook/i.test(user) ? "yes" : "no" };
  if (/Someone asked for a video\. Is it a short clip/.test(sys)) return { kind: "classify", text: /squirrel|dog|cat|running|jumping/i.test(user) ? "clip" : "book" };
  if (/You are BeeZilla's eyes/.test(user + sys)) {
    const q = user + sys, say = (o) => ({ kind: "look", text: `A picture.\nANSWER TO THE QUESTION: ${JSON.stringify(o)}` });
    // Dora's first sheet comes back as a drawing, and the first close picture of Milo has a third arm:
    // each is made once more and is fine then.
    const sheet = /Check this reference sheet of (.+?) for a film/.exec(q)?.[1];
    if (sheet) return say(sheet === "Dora" && firstTime("sheet Dora") ? { kind: "drawing", head: true, faults: [] } : { kind: "photo", head: true, faults: [] });
    if (/Check this picture for a film/.test(q)) {
      const of = /box around (.+?)\}/.exec(q)?.[1] ?? "", names = [...q.matchAll(/(?:in it: |; )([A-Z][\w' ]+?) \(/g)].map((m) => m[1]);
      const who = names.find((n) => of.includes(n)) ?? names[0] ?? "someone";
      const box = { x: 0.66, y: 0.32, w: 0.12, h: 0.2 };
      return say({ faces: [{ who, ...box }], main: box, kind: "photo", faults: of === "Milo's face" && firstTime("shot Milo") ? ["a third arm on Milo"] : ["none"] });
    }
    return { kind: "look", text: 'A picture of a person by a river.\nANSWER TO THE QUESTION: {"x": 0.66, "y": 0.32, "w": 0.12, "h": 0.2}' };
  }
  const ask = msgs.filter((m) => m.role === "user").map(textOf).pop() || "";
  return { kind: "reply", text: `Stand-in reply: ${ask.slice(0, 200)}` };
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

let clipCount = 0;
let refusals = 0;   // POST /refuse-pictures {"n": 3}: the next pictures are turned away with 402
let unusable = { after: 0, n: 0 };   // POST /unusable-pictures {"after": 1, "n": 2}: then two scene pictures come back as words, no picture
const clipAsked = new Map();
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", async () => {
    if (DELAY) await new Promise((r) => setTimeout(r, DELAY));
    const url = req.url || "";
    if (req.method === "GET" && /\/models$/.test(url)) return sendJson(res, 200, { data: [{ id: "stand-in" }] });
    // The browser check (probe-video-book.mjs) confirms it is talking to this stand-in, at its delay.
    if (req.method === "GET" && /\/probe-config$/.test(url)) return sendJson(res, 200, { videoBookStandin: true, delayMs: DELAY });
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
    if (req.method === "POST" && /\/refuse-pictures$/.test(url)) { refusals = Number(body.n) || 0; return sendJson(res, 200, { ok: true }); }
    if (req.method === "POST" && /\/unusable-pictures$/.test(url)) { unusable = { after: Number(body.after) || 0, n: Number(body.n) || 0 }; return sendJson(res, 200, { ok: true }); }
    if (refusals > 0 && req.method === "POST" && Array.isArray(body.modalities) && body.modalities.includes("image")) { refusals--; note({ kind: "refused-image" }); return sendJson(res, 402, { error: { message: "no credit" } }); }
    // The maker of real video (clip.ts, the openrouter shape): a job, ready when it is asked about a second time.
    const clip = /\/videos(?:\/([\w-]+)(\/content)?)?$/.exec(url);
    if (clip && req.method === "POST") {
      if (/FAILCLIP/.test(body.prompt || "")) { note({ kind: "clip", refused: true }); return sendJson(res, 403, { error: { message: "not this one" } }); }
      const id = "job-" + (++clipCount);
      clipAsked.set(id, 0);
      note({ kind: "clip", id, seconds: body.duration, aspect: body.aspect_ratio, audio: body.generate_audio, firstFrame: (body.frame_images || []).length === 1 && /^data:image\//.test(body.frame_images[0].image_url.url), prompt: String(body.prompt || "").slice(0, 700) });
      return sendJson(res, 200, { id, status: "pending" });
    }
    if (clip && clip[2]) { res.writeHead(200, { "content-type": "video/mp4" }); return res.end(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42"), Buffer.alloc(3000, clip[1].length), Buffer.from(clip[1])])); }
    if (clip && clip[1]) { const seen = (clipAsked.get(clip[1]) ?? 0) + 1; clipAsked.set(clip[1], seen); return sendJson(res, 200, seen > 1 ? { id: clip[1], status: "completed" } : { id: clip[1], status: "in_progress" }); }
    if (req.method === "POST" && /\/music$/.test(url)) {
      const seconds = Math.max(3, Math.min(30, Number(body.seconds) || 10));
      note({ kind: "music", instrumental: body.instrumental === true, seconds: Number(body.seconds) || 0, prompt: String(body.prompt || "").slice(0, 200) });
      const out = wav(tone(seconds, 24000, 130.8));
      res.writeHead(200, { "content-type": "audio/wav", "content-length": out.length });
      return res.end(out);
    }
    if (req.method === "POST" && /\/chat\/completions$/.test(url)) {
      const modalities = Array.isArray(body.modalities) ? body.modalities : [];
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      if (modalities.includes("image")) {
        pictureCount++;
        const refs = msgs.reduce((t, m) => t + imagesIn(m), 0);
        const prompt = msgs.map(textOf).join(" ");
        const sheetFor = (/^(?:Character|Reference) sheet for ([^,.\n]+)/.exec(prompt.trim()) || [])[1] || "";
        note({ kind: "image", n: pictureCount, refs, imageConfig: body.image_config || null, sheet: Boolean(sheetFor), sheetFor, scene: (/Scene: ([^.\n]+)/.exec(prompt) || [])[1] || "", prompt: prompt.slice(0, 300) });
        if (!sheetFor && unusable.n > 0 && unusable.after-- <= 0) { unusable.n--; return sendJson(res, 200, { choices: [{ message: { role: "assistant", content: "I can't draw that." }, finish_reason: "stop" }] }); }
        const imageNumber = pictureCount;
        if (LARGE_PICTURE_PROBE) await new Promise(resolve => setTimeout(resolve, 20_000));
        return sendJson(res, 200, { choices: [{ message: { role: "assistant", content: "",
          images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${picture(imageNumber)}` } }],
          ...(LARGE_PICTURE_PROBE ? { reasoning_details: [{ type: "reasoning.summary", summary: "Synthetic image sizing trace" }] } : {}),
        }, finish_reason: "stop" }] });
      }
      if (modalities.includes("audio")) {
        const requested = textOf(msgs.filter((m) => m.role === "assistant").pop() || {});
        const extraWords = extraVoiceWords(requested);
        // As the live voice does: a few words that end in a comma are the start of a sentence, and it goes on.
        const goesOn = /^\S+(?:\s+\S+){0,3},$/.test(requested.trim());
        const spoken = extraWords ? requested + " These are extra words." : goesOn ? requested + " do not urge me to leave you." : requested;
        const system = textOf(msgs.find((m) => m.role === "system") || {});
        note({ kind: "audio", voice: body.audio?.voice || "", words: spoken.split(/\s+/).filter(Boolean).length, direction: (/Performance: ([^.]*)/.exec(system) || [])[1] || "", ...(VOICE_EXTRA !== "off" ? { extraWords } : {}) });
        const pcm = tone(Math.max(0.8, spoken.split(/\s+/).filter(Boolean).length * 0.4), 24000, body.audio?.voice === "marin" ? 275 : 196);
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        const step = 9600;
        for (let i = 0; i < pcm.length; i += step) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { audio: { data: pcm.subarray(i, i + step).toString("base64") } } }] })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { audio: { transcript: spoken } }, finish_reason: "stop" }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        return res.end();
      }
      const a = chatAnswer(body);
      note({ kind: "chat", answered: a.kind });
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: a.text } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
        res.write("data: [DONE]\n\n");
        return res.end();
      }
      return sendJson(res, 200, { id: "standin", model: body.model || "stand-in", choices: [{ index: 0, message: { role: "assistant", content: a.text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } });
    }
    sendJson(res, 404, { error: "not here" });
  });
});
server.listen(PORT, "127.0.0.1", () => console.log(`standin-video-book-provider on http://127.0.0.1:${PORT}`));
