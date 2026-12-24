/* eslint-disable @typescript-eslint/no-this-alias -- a stand-in for the DOM: a node keeps itself for the getters of the objects it hands out */
/**
 * The getting-started page itself (public/buzzy/getting-started.js), run on a small stand-in for the
 * browser's document: that every step draws, that talking presses the same buttons as a finger, that Open
 * always asks first, that nobody is held, and that text from a server is never treated as markup.
 * How it looks is scripts/probe-getting-started.mjs, in a real browser.
 *
 * Run: node scripts/test-sweep-getting-started-page.mjs
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../public/buzzy/getting-started.js", import.meta.url), "utf8");
const keys = readFileSync(new URL("../public/buzzy/key-check.js", import.meta.url), "utf8");   // the page brings it along
let failed = 0;
const check = (name, ok, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

// ── the stand-in ─────────────────────────────────────────────────────────
class Node_ {
  constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.nodeType = tag === "#text" ? 3 : 1; this.doc = doc; this.childNodes = []; this.attrs = {}; this.on = {}; this.parentNode = null; this.value = ""; this.style = {}; this.text = ""; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get className() { return this.attrs.class ?? ""; }
  set className(v) { this.attrs.class = v; }
  get classList() { const n = this; return { add: (...c) => { n.className = [...new Set([...n.className.split(" ").filter(Boolean), ...c])].join(" "); }, contains: (c) => n.className.split(" ").includes(c) }; }
  get hidden() { return "hidden" in this.attrs; }
  set hidden(v) { if (v) this.attrs.hidden = ""; else delete this.attrs.hidden; }
  get textContent() { return this.nodeType === 3 ? this.text : this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v) { this.childNodes = []; if (v) this.appendChild(this.doc.createTextNode(v)); }
  set innerHTML(v) { this.doc.markup.push(v); this.childNodes = []; const tag = /^<(\w+)/.exec(v)[1]; this.appendChild(new Node_(tag, this.doc)); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.doc.body; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "value") this.value = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  hasAttribute(k) { return k in this.attrs; }
  appendChild(n) { n.remove(); n.parentNode = this; this.childNodes.push(n); if (this.tagName === "SELECT" && !this.value) this.value = n.attrs.value; return n; }
  removeChild(n) { this.childNodes = this.childNodes.filter((c) => c !== n); n.parentNode = null; return n; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  addEventListener(t, f) { (this.on[t] ??= []).push(f); }
  fire(type, more = {}) { const e = { type, target: this, preventDefault() { e.defaultPrevented = true; }, ...more }; for (let n = this; n; n = n.parentNode) for (const f of n.on[type] ?? []) f.call(n, e); return e; }
  click() { if (this.attrs.href) this.doc.went.push(this.attrs.href); this.fire("click"); if (this.attrs.type === "submit") { let f = this; while (f && f.tagName !== "FORM") f = f.parentNode; f?.fire("submit"); } }
  focus() { this.doc.activeElement = this; }
  scrollIntoView() {}
  get all() { return this.children.flatMap((c) => [c, ...c.all]); }
  querySelectorAll(sel) { return this.all.filter((n) => sel.split(",").some((s) => n.matches(s.trim(), this))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  matches(sel) {
    const parts = sel.replace(/\s*>\s*/g, " >").split(/\s+/);
    const one = (n, p) => [...p.replace(/^>/, "").matchAll(/^[a-z][\w]*|\.[\w-]+|#[\w-]+|\[[^\]]+\]|:nth-child\(\d+\)/g)].every(([m]) => {
      if (m[0] === ".") return n.className.split(" ").includes(m.slice(1));
      if (m[0] === "#") return n.attrs.id === m.slice(1);
      if (m[0] === "[") { const [, k, v] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(m); return k in n.attrs && (v === undefined || n.attrs[k] === v); }
      if (m[0] === ":") return n.parentNode.children.indexOf(n) + 1 === Number(/\d+/.exec(m)[0]);
      return n.tagName === m.toUpperCase();
    });
    const up = (n, i) => {
      if (!n || !one(n, parts[i])) return false;
      if (i === 0) return true;
      if (parts[i][0] === ">") return up(n.parentNode, i - 1);
      for (let p = n.parentNode; p; p = p.parentNode) if (up(p, i - 1)) return true;
      return false;
    };
    return up(this, parts.length - 1);
  }
}

const STEPS = [["welcome", "Welcome"], ["privacy", "Privacy"], ["control", "You decide"], ["ai", "Your AI"], ["mode", "Mode"], ["share", "AI use"], ["hive", "The Hive"]];
const SHARES = [0, 3, 7, 10, 15, 20].map((share) => ({ share, name: "Name " + share, says: "Says " + share, ...(share ? {} : { warning: "Warned at 0" }) }));

/** Open the page on a made-up account. `heard` is what …/say answers. */
async function open({ status = 200, step = "welcome", first = false, here = "website", ai = { ready: true, own: false, ends: null }, saved = false, mode = "advocate", openAvailable = true, heard = {}, over = {}, page = true, ears = false, streams = {} } = {}) {
  const doc = { markup: [], went: [], activeElement: null };
  doc.body = new Node_("body", doc);
  doc.createElement = (t) => new Node_(t, doc);
  doc.createTextNode = (t) => { const n = new Node_("#text", doc); n.text = String(t); return n; };
  doc.getElementById = (id) => doc.body.all.find((n) => n.attrs.id === id) ?? null;
  const root = new Node_(page ? "main" : "div", doc);
  if (page) root.setAttribute("id", "bzStart");
  doc.body.appendChild(root);
  const calls = [];
  const listeners = {};
  const answers = {
    "GET /api/buzzy/getting-started": () => status === 200 ? { ok: true, step, done: false, first, here, ai, steps: STEPS.map(([id, name]) => ({ id, name, asks: [{ q: `About ${name}?`, a: `<b>Answer</b> for ${name}.` }, { q: "And?", a: "That." }] })) } : { ok: false, error: "Sign in required" },
    "GET /api/buzzy/privacy": () => ({ ok: true, mode, saved, openAvailable, confirm: "Everyone will see your boards." }),
    "PUT /api/buzzy/privacy": (b) => (b.mode === "open" && b.confirm !== true ? [409, { ok: false, code: "confirm_needed", error: "Yes first." }] : { ok: true, mode: b.mode }),
    "GET /api/buzzy/advocate": () => ({ ok: true, share: 0, chosen: false, choices: SHARES, pillars: [{ id: "efficiency", name: "Efficiency", says: "Better." }] }),
    "PUT /api/buzzy/advocate": (b) => ({ ok: true, share: b.share, chosen: true, choices: SHARES, pillars: [] }),
    "PUT /api/buzzy/getting-started": (b) => ({ ok: true, honey: b.done ? { given: 100, balance: 100 } : undefined }),
    "GET /api/buzzy/ai-key": () => ({ ok: true, key: { saved: false }, providers: [{ id: "openrouter", label: "OpenRouter" }] }),
    "PUT /api/buzzy/ai-key": () => ({ ok: true, key: { saved: true, hint: "wxyz" }, works: true, noteWaits: true }),
    "POST /api/buzzy/getting-started/say": (b) => heard[b.words] ?? { ok: true, choice: null, says: "", answer: null },
    "POST /api/buzzy/sessions": () => [201, { session: { id: "sess_1" } }],
    "POST /api/buzzy/chat": () => ({ reply: "**Bees** are good." }),
    ...over,
  };
  const window = { addEventListener: (t, f) => (listeners[t] ??= []).push(f), removeEventListener: (t, f) => { listeners[t] = (listeners[t] ?? []).filter((x) => x !== f); }, dispatchEvent: (e) => { calls.push(["event", e.type, e.detail]); }, scrollTo() {} };
  const box = { window, document: doc, navigator: { language: "en" }, localStorage: { setItem: (k, v) => calls.push(["kept", k, v]) }, CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o.detail; } }, Intl, Promise, console,
    fetch: async (path, o) => {
      const body = o.body ? JSON.parse(o.body) : undefined;
      calls.push([o.method, path, body]);
      if (streams[path] && !(path === "/api/buzzy/chat" && !body.voice)) {
        const parts = [streams[path].slice(0, 30), streams[path].slice(30)].map((t) => new TextEncoder().encode(t));
        return { ok: true, status: 200, headers: { get: () => "text/event-stream" }, body: { getReader: () => ({ read: async () => (parts.length ? { done: false, value: parts.shift() } : { done: true }) }) } };
      }
      const a = answers[`${o.method} ${path}`]?.(body);
      const [st, j] = Array.isArray(a) ? a : [a ? (a.ok === false ? 401 : 200) : 500, a ?? {}];
      return { ok: st < 400, status: st, headers: { get: () => "application/json" }, json: async () => j };
    } };
  Object.assign(box, { atob, TextDecoder, AbortController });
  window.AbortController = AbortController;
  // Ears and a voice: the browser's listening, and its player.
  const ear = { on: false, rec: null }, played = [];
  if (ears) {
    window.SpeechRecognition = class { start() { ear.on = true; ear.rec = this; } stop() { ear.on = false; this.onend(); } };
    window.AudioContext = class {
      currentTime = 0; state = "running"; destination = {};
      createBuffer(_n, length, rate) { const data = new Float32Array(length); return { rate, data, duration: length / rate, getChannelData: () => data }; }
      createBufferSource() { return { connect() {}, start() { played.push({ data: [...this.buffer.data], rate: this.buffer.rate, end: () => this.onended?.(), stopped: false }); this.mine = played.at(-1); }, stop() { this.mine.stopped = true; } }; }
    };
  }
  vm.runInNewContext(keys, box);
  vm.runInNewContext(src, box);
  await tick();
  const q = (s) => root.querySelector(s);
  const press = async (s) => { const n = typeof s === "string" ? q(s) : s; if (!n) throw new Error("nothing to press: " + s); n.click(); await tick(); };
  return {
    root, doc, calls, window, listeners, q, press,
    title: () => q(".gs-title")?.textContent, go: () => q(".gs-go")?.textContent,
    say: async (w) => { q(".gs-field input").value = w; q(".gs-box").fire("submit"); await tick(20); },
    heard: ear, played,
    hears: async (w) => { ear.rec.onresult({ results: [[{ transcript: w }]] }); ear.on = false; ear.rec.onend(); await tick(40); },
    log: () => root.querySelectorAll(".gs-line").map((n) => n.textContent),
    sent: (m, p) => calls.filter((c) => c[0] === m && c[1] === p).map((c) => c[2]),
    button: (words) => root.querySelectorAll("button").find((b) => b.textContent.includes(words)),
  };
}
const START = "/api/buzzy/getting-started", MODE = "/api/buzzy/privacy", SHARE = "/api/buzzy/advocate";

// ── from the first step to the last, with a finger ───────────────────────
{
  const p = await open({ first: true });
  check("it opens on the first step, with seven connected arrows", p.title() === "BeeZilla is an agent that works for you." && !/always on/.test(p.root.textContent) && p.q(".gs-steps.bz-chain").children.length === 7);
  check("somebody new is written down at once, so they are never sent here again", JSON.stringify(p.sent("PUT", START)) === '[{"step":"welcome"}]');
  check("the arrows say where you are", p.q('[aria-current="step"]').getAttribute("aria-label") === "Step 1 of 7: Welcome");
  await p.press(".gs-go");
  check("Next goes on, and the title takes the focus", /as if someone wanted to harm you/.test(p.title()) && /is meant to stay out of/.test(p.root.textContent) && /can miss some/.test(p.root.textContent) && p.doc.activeElement === p.q(".gs-title"));
  await p.press(".gs-go");
  const control = p.root.textContent;
  check("it says that the choice is theirs, and makes no promise to warn", control.includes("It won’t stop you, because the choice is always yours.") && !/will (?:tell|warn)|wherever legally/i.test(control) && /not a guarantee/.test(control));
  await p.press(".gs-go");
  check("the AI step can be passed at once on the website", p.title().includes("Which AI") && p.root.textContent.includes("already works here. You can skip this step.") && p.go() === "Next");
  await p.press(".gs-go");
  check("the mode has to be chosen: the big button says so, and nothing is ticked", p.go() === "Pick one" && p.q(".gs-go").classList.contains("is-skip") && !p.q('[aria-pressed="true"]'));
  check("Lockdown, Advocate, Open, with Advocate in the middle and recommended", p.root.querySelectorAll(".gs-modes button").map((b) => b.getAttribute("data-mode")).join() === "lockdown,advocate,open" && p.q('[data-mode="advocate"]').textContent.includes("Recommended"));
  await p.press(".gs-go");
  check("going on without one says what is missing, and stays", /How private/.test(p.title()) && /Pick one of these first/.test(p.q(".gs-bad").textContent) && p.sent("PUT", MODE).length === 0);
  await p.press(p.root.querySelectorAll(".gs-steps button")[6]);
  check("so do the arrows across the top", /How private/.test(p.title()) && p.sent("PUT", START).every((b) => b.step !== "hive"));
  await p.press('[data-mode="advocate"]');
  check("and once one is picked the reminder is gone", !p.q(".gs-bad"));
  check("choosing the one it already was still counts as choosing", p.sent("PUT", MODE)[0].mode === "advocate" && p.go() === "Next" && p.q('[data-mode="advocate"]').getAttribute("aria-pressed") === "true");
  check("Talk's privacy button hears of it", p.calls.some((c) => c[0] === "event" && c[1] === "bz:privacy" && c[2].mode === "advocate"));
  await p.press(".gs-go");
  check("the six shares, none of them recommended", p.root.querySelectorAll(".gs-shares button").map((b) => b.textContent).join() === "0%,3%,7%,10%,15%,20%" && !/recommend/i.test(p.q(".gs-step").textContent) && p.go() === "Leave it at 0");
  check("it says that above 0 it reads their work, and what 0 comes to, before anything is pressed", /Above 0, it reads your recent work with the AI that answers you/.test(p.root.textContent) && /only|in the moment/.test(p.q(".gs-means").textContent) && /nothing for you between conversations/.test(p.q(".gs-means").textContent));
  await p.press(p.button("0%"));
  check("0 brings its warning", p.sent("PUT", SHARE)[0].share === 0 && p.q(".gs-warning").textContent === "Warned at 0" && p.go() === "Next");
  await p.press(p.button("10%"));
  check("another number says what it means, without a warning", p.q(".gs-means").textContent.includes("Name 10") && !p.q(".gs-warning"));
  await p.press(".gs-go");
  check("the Hive in one picture: numbers, no names", p.title() === "Where BeeZillas help each other." && p.root.querySelectorAll(".gs-cell").length === 9 && p.go() === "Done");
  await p.press(".gs-go");
  check("done: what they chose, and only the Honey Drops that were given", p.sent("PUT", START).at(-1).done === true && p.root.textContent.includes("100 Honey Drops to start with") && p.q("a.gs-go").getAttribute("href") === "/buzzy/talk");
}
{
  const p = await open({ step: "hive", saved: true, over: { ["PUT " + START]: () => ({ ok: true, honey: { given: 0, balance: 40 } }) } });
  await p.press(".gs-go");
  check("the second time no gift is mentioned", p.title() === "You’re ready." && !/Honey Drops/.test(p.root.textContent));
}
{
  const plain = await open({ step: "hive", saved: true });
  check("Honey Drops are named only where the server says they are on", !/for Honey Drops/.test(plain.root.textContent));
  const on = await open({ step: "hive", saved: true, over: { "GET /api/buzzy/getting-started": () => ({ ok: true, step: "hive", done: false, first: false, here: "website", honeyOn: true, ai: { ready: true, own: false, ends: null }, steps: STEPS.map(([id, name]) => ({ id, name, asks: [] })) }) } });
  check("the Hive's step says what is given for something", /or for Honey Drops\./.test(on.root.textContent));
  const off = await open({ step: "hive", saved: true, over: { "GET /api/buzzy/getting-started": () => ({ ok: true, step: "hive", done: false, first: false, here: "website", honeyOn: false, ai: { ready: true, own: false, ends: null }, steps: STEPS.map(([id, name]) => ({ id, name, asks: [] })) }) } });
  check("switched off, it names no Honey Drops, in words or in the picture", /for free or for something back\./.test(off.root.textContent) && !/honey/i.test(off.root.textContent.replace(/honeycomb/gi, "")) && !/honey between/.test(off.q(".gs-comb").getAttribute("aria-label")) && off.root.querySelectorAll(".gs-cell").length === 9, off.root.textContent);
}
{
  const p = await open({ step: "share", saved: true });
  check("it goes on where they stopped", p.title().includes("How much AI use") && p.sent("PUT", START).length === 0);
  await p.press(".gs-go");
  check("skipping a choice chooses nothing", p.title().includes("help each other") && p.sent("PUT", SHARE).length === 0);
  await p.press(p.button("Skip for now"));
  check("and the whole thing can be left at any step", p.doc.went.at(-1) === "/buzzy/talk");
}

{
  // Whoever stopped further on without a mode comes back to it; an arrow leads there too.
  const back = await open({ step: "share" });
  check("nothing after the mode opens before one is picked", back.title().includes("How private") && back.sent("PUT", MODE).length === 0);
  const early = await open({ step: "welcome" });
  await early.press(early.root.querySelectorAll(".gs-steps button")[5]);
  check("an arrow past it stops at it", early.title().includes("How private") && JSON.stringify(early.sent("PUT", START)) === '[{"step":"mode"}]');
  await early.press(early.button("Skip for now"));
  check("and the page can still be left for later, with nothing chosen", early.doc.went.at(-1) === "/buzzy/talk" && early.sent("PUT", MODE).length === 0);
  const off = await open({ step: "mode", over: { ["PUT " + MODE]: () => [500, { ok: false }] } });
  await off.press('[data-mode="lockdown"]');
  check("a mode that can't be saved is not shown as chosen", !off.q('.gs-modes [aria-pressed="true"]') && off.log().length === 1);
  await off.press(".gs-go");
  check("and nobody is held for it", off.title().includes("How much AI use"));
  const blind = await open({ step: "mode", over: { ["GET " + MODE]: () => [500, { ok: false }] } });
  check("a mode the page doesn't know isn't named", blind.go() === "Skip this");
  await blind.press(".gs-go");
  check("nor saved", blind.sent("PUT", MODE).length === 0 && blind.title().includes("How much AI use"));
}
{
  const skip = { ok: true, choice: { do: "go", pick: "skip" }, says: "", asks: "Which one?" };
  const p = await open({ step: "mode", heard: { skip } });
  await p.say("skip");
  check("“skip” is no way past the mode: it asks which one", p.title().includes("How private") && p.log().at(-1) === "Which one?");
  const set = await open({ step: "mode", saved: true, mode: "lockdown", heard: { skip } });
  await set.say("skip");
  check("but it goes on for somebody who chose already", set.log().length === 0 && set.sent("PUT", MODE).length === 0 && set.title().includes("How much AI use"));
}
{
  const web = await open({ step: "mode", saved: true, mode: "lockdown" });
  check("Lockdown says who hears them and where their work stays, on the website", /speech AI/.test(web.q(".gs-note").textContent) && /still kept in your BeeZilla account/.test(web.q(".gs-note").textContent));
  const own = await open({ step: "mode", saved: true, mode: "lockdown", here: "computer", ai: { ready: true, own: true, ends: null } });
  check("and on a computer with a key of their own", /that company too when BeeZilla can use it for voice/.test(own.q(".gs-note").textContent) && /Nothing you make here goes up/.test(own.q(".gs-note").textContent));
  // The browser's own listening sends the sound to the browser's maker.
  for (const [name, more] of [["in Lockdown", { saved: true, mode: "lockdown" }], ["with the mode unknown", { over: { ["GET " + MODE]: () => [500, { ok: false }] } }]]) {
    const q = await open({ step: "mode", ears: true, ...more });
    await q.press(".gs-mic");
    check(`${name} the browser's own listening is never used`, !q.heard.on && q.heard.rec === null);
  }
}

// ── who speaks is spoken to ──────────────────────────────────────────────
{
  const b64 = Buffer.from(new Int16Array([0, 16384, -32768, 32767]).buffer).toString("base64");
  const frames = (...list) => list.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
  const READ = START + "/read", CHAT = "/api/buzzy/chat";
  const spoken = (more = {}) => open({ step: "mode", saved: true, ears: true, heard: { "put me on advocate": { ok: true, choice: { do: "mode", pick: "advocate" }, says: "Advocate it is." } },
    streams: { [READ]: frames(["audio", { b64, format: "pcm16" }], ["done", { ok: true }]), [CHAT]: frames(["text", { t: "**Bees** " }], ["text", { t: "are good" }], ["audio", { b64, format: "pcm16" }], ["done", { reply: "Bees are good." }]) }, ...more });
  const p = await spoken();
  const mic = () => p.q(".gs-mic").textContent + " " + p.q(".gs-mic").getAttribute("aria-pressed");
  await p.press(".gs-mic");
  check("Speak listens, and becomes Stop", mic() === "Stop true" && p.heard.on);
  await p.hears("put me on advocate");
  check("said out loud, the answer is read out as well as written", p.log().at(-1) === "Advocate it is." && JSON.stringify(p.sent("POST", READ)) === '[{"step":"mode","words":"put me on advocate"}]' && p.played.length === 1);
  check("the sound is what was sent", p.played[0].data.join() === "0,0.5,-1,0.999969482421875" && p.played[0].rate === 24000, p.played[0].data.join());
  check("while it talks the button is Stop", mic() === "Stop true" && /Press Stop/.test(p.q(".gs-hint").textContent));
  await p.press(".gs-mic");
  check("one press and it is quiet; it doesn't listen by that press", p.played[0].stopped && mic() === "Speak false" && !p.heard.on && p.q(".gs-hint").textContent === "");
  await p.press(".gs-mic"); await p.hears("what is a bee");
  const turn = p.sent("POST", CHAT)[0];
  check("any other question is a spoken turn, like in Talk", turn.voice === true && turn.gettingStarted === "mode" && p.log().at(-1) === "Bees are good." && p.played.length === 2);
  p.played[1].end(); await tick();
  check("when it is done talking the button is Speak again", mic() === "Speak false");
  await p.press(".gs-mic"); await p.hears("what is a bee");
  await p.press(".gs-go");
  check("going on stops it", p.played[2].stopped);
  const typed = await spoken();
  await typed.press(".gs-mic"); await typed.hears("put me on advocate"); typed.played[0].end();
  await typed.say("put me on advocate"); await typed.say("what is a bee");
  check("who types reads: no sound, even after having spoken", typed.sent("POST", READ).length === 1 && typed.played.length === 1 && !typed.sent("POST", CHAT)[0].voice);
  const mute = await spoken({ streams: {}, over: { ["POST " + READ]: () => [503, { ok: false, error: "No voice." }], ["POST " + CHAT]: () => [200, { reply: "Hi." }] } });
  await mute.press(".gs-mic"); await mute.hears("put me on advocate");
  check("with no voice here the words are there, and nothing is said about it", mute.log().join() === "put me on advocate,Advocate it is." && mute.q(".gs-mic").textContent === "Speak");
}

// ── Open always asks ─────────────────────────────────────────────────────
{
  const p = await open({ step: "mode", heard: { "put me on open": { ok: true, choice: { do: "mode", pick: "open" }, says: "Open asks you something first." } } });
  await p.say("put me on open");
  check("said out loud, Open only opens its question", p.q(".gs-ask").textContent.includes("Everyone will see your boards.") && p.sent("PUT", MODE).length === 0 && p.log().at(-1) === "Open asks you something first.");
  p.listeners.keydown[0]({ key: "Escape", defaultPrevented: false, preventDefault() {} }); await tick();
  check("Esc is Not now", !p.q(".gs-ask") && p.sent("PUT", MODE).length === 0);
  await p.press('[data-mode="open"]');
  await p.press(".gs-yes");
  check("only its Yes shares", JSON.stringify(p.sent("PUT", MODE)) === '[{"mode":"open","confirm":true}]' && p.q('[data-mode="open"]').getAttribute("aria-pressed") === "true");
}
{
  const p = await open({ step: "mode", here: "computer", openAvailable: false, ai: { ready: false, own: false } });
  check("on a computer Open isn't there", p.root.querySelectorAll(".gs-modes button").length === 2);
  await p.say("do you like bees");
  check("with no AI connected it says so, and asks no model", /no AI is connected/.test(p.log().at(-1)) && !p.sent("POST", "/api/buzzy/chat").length);
}

// ── talking instead of pressing ──────────────────────────────────────────
{
  const p = await open({ step: "mode", heard: {
    okay: { ok: true, choice: { do: "go", pick: "next", soft: true }, says: "", asks: "Which one: this or that?" },
    "put me on lockdown and go on": { ok: true, choice: { do: "mode", pick: "lockdown" }, says: "Lockdown it is.", then: "next" },
    five: { ok: true, choice: null, says: "Nearest to 5 are 3 and 7." },
    ten: { ok: true, choice: { do: "share", pick: 10 }, says: "10% it is." },
  } });
  await p.say("okay");
  check("“okay” is no choice: it asks which one", p.title().includes("How private") && /Which one/.test(p.log().at(-1)));
  await p.say("put me on lockdown and go on");
  check("“put me on lockdown and go on” does both", p.sent("PUT", MODE)[0].mode === "lockdown" && p.title().includes("How much AI use") && p.log().at(-1) === "Lockdown it is.");
  check("in Lockdown the next step says what that means here", /You’re on Lockdown/.test(p.q(".gs-note").textContent));
  await p.say("five");
  check("a number that isn't there changes nothing", p.sent("PUT", SHARE).length === 0 && /3 and 7/.test(p.log().at(-1)));
  await p.say("ten");
  check("“ten” presses 10", p.sent("PUT", SHARE)[0].share === 10 && p.button("10%").getAttribute("aria-pressed") === "true");
  await p.say("what is a bee");
  const turn = p.sent("POST", "/api/buzzy/chat")[0];
  check("any other question goes to BeeZilla, in a conversation of its own", turn.gettingStarted === "share" && turn.sessionId === "sess_1" && turn.privacy === "lockdown" && p.log().at(-1) === "Bees are good.");
  await p.say("and another");
  check("one conversation, not one a question", p.sent("POST", "/api/buzzy/sessions").length === 1);
}
{
  const p = await open({ step: "privacy" });
  await p.press(".gs-qs button");
  check("a ready question needs no AI, and its answer is text, never markup", p.log().at(-1) === "<b>Answer</b> for Privacy." && !p.sent("POST", START + "/say").length && p.doc.markup.every((m) => m.startsWith("<svg ")));
}

// ── a key of their own ───────────────────────────────────────────────────
{
  const p = await open({ step: "ai" });
  await p.press(p.button("My own AI account"));
  check("their own AI opens three fields in the step itself", !!p.q(".gs-key select") && p.root.querySelectorAll(".gs-key input").length === 3);
  p.q('.gs-key input[name="apiKey"]').value = " sk-something ";
  await p.press('.gs-key button[type="submit"]');
  const put = p.sent("PUT", "/api/buzzy/ai-key")[0];
  check("the key is tried and saved, and only one line says that a note about its company will be on the board", put.apiKey === "sk-something" && put.test === true && /^Saved, and it works\. Once you’ve talked with BeeZilla, a note about this company’s terms waits beside your board\.$/.test(p.q(".gs-note").textContent) && p.root.textContent.includes("key ending wxyz"));
}

// ── signed out, and the download page ────────────────────────────────────
{
  const p = await open({ status: 401 });
  check("signed out: the three pages that need no account, and no box to talk in", p.q(".gs-steps").children.length === 3 && !p.q(".gs-talk"));
  await p.press(".gs-go"); await p.press(".gs-go");
  check("then a way to sign in, that comes back here", p.go() === "Sign in to go on" && p.sent("PUT", START).length === 0);
  await p.press(".gs-go");
  check("and the way back is kept", p.doc.went.at(-1) === "/buzzy/login?next=%2Fbuzzy%2Fgetting-started");
}
{
  const p = await open({ page: false });
  let closed = 0;
  check("on another page the script only lends its three pages, and asks the server nothing", typeof p.window.bzPhilosophy === "function" && p.calls.length === 0 && p.root.children.length === 0);
  p.window.bzPhilosophy(p.root, () => { closed += 1; });
  check("they stand under that page's own title", p.root.querySelectorAll("h2").length === 1 && p.q(".gs-steps").children.length === 4);
  await p.press(".gs-go"); await p.press(".gs-go"); await p.press(".gs-go");
  check("the fourth is about the modes, to read and not to set, and the end", p.go() === "Done" && p.root.querySelectorAll(".gs-read li").map((n) => n.getAttribute("data-mode")).join() === "lockdown,advocate,open" && !p.q(".gs-modes") && p.calls.length === 0);
  await p.press(".gs-go");
  check("Done closes them", closed === 1);
}
{
  const p = await open();
  p.root.remove();
  p.listeners["bz:page"][0]();
  check("left behind, it listens to nothing any more", p.listeners["bz:page"].length === 0 && p.listeners.keydown.length === 0);
}

// ── the connected ">" buttons ────────────────────────────────────────────
{
  const file = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
  const css = file("public/buzzy/shapes.css");
  check("one class draws them: a row that starts with a point outward, then an indent as deep as the point before it",
    /\.bz-chain > :first-child \{ clip-path: polygon\(var\(--bz-tip\) 0, calc\(100% - var\(--bz-tip\)\) 0, 100% 50%, calc\(100% - var\(--bz-tip\)\) 100%, var\(--bz-tip\) 100%, 0 50%\) !important; \}/.test(css) &&
    /0 100%, var\(--bz-tip\) 50%\) !important;/.test(css) && /:where\(\.bz-chain\) \{ --bz-chain-tip/.test(css));
  // The focus ring: every corner stays inside the part, and each slanted line keeps `pad` from its edge.
  const points = vm.runInNewContext(`(${/function chainPoints\([\s\S]*?\n {2}\}/.exec(file("public/buzzy/shapes.js"))[0]})`);
  const w = 120, h = 48, tip = 14, pad = 3, ring = points(w, h, tip, pad, false), first = points(w, h, tip, pad, true);
  const away = ([x, y], [ax, ay], [bx, by]) => Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / Math.hypot(bx - ax, by - ay);
  check("and the keyboard's ring follows the shape", ring.length === 6 && first.length === 6 &&
    Math.abs(away(first[0], [tip, 0], [0, h / 2]) - pad) < 0.01 && Math.abs(away(first[5], [tip, 0], [0, h / 2]) - pad) < 0.01 && first[5][0] > 0 &&
    Math.abs(away(ring[1], [w - tip, 0], [w, h / 2]) - pad) < 0.01 && Math.abs(away(ring[2], [w - tip, 0], [w, h / 2]) - pad) < 0.01 &&
    Math.abs(away(ring[0], [0, 0], [tip, h / 2]) - pad) < 0.01 && Math.abs(away(ring[5], [0, 0], [tip, h / 2]) - pad) < 0.01, JSON.stringify(ring));
  const sw = /<div class="pp-slider bz-chain bz-chain-even"[\s\S]*?<\/div>/.exec(file("public/buzzy/talk.html"))?.[0] ?? "";
  check("Talk's mode switch is one of them, Advocate in the middle", [...sw.matchAll(/data-mode="(\w+)"/g)].map((m) => m[1]).join() === "lockdown,advocate,open");
  check("the rule stands in the design document, with what the shape means", /bz-chain/.test(file("docs/BEEZILLA-SCREEN-RULES.md")) && /show that they are connected/.test(file("docs/BEEZILLA-SCREEN-RULES.md")));
}

// ── the way in (login.html) ──────────────────────────────────────────────
{
  const login = readFileSync(new URL("../public/buzzy/login.html", import.meta.url), "utf8");
  const part = /function safeNext\(next\)[\s\S]*?function destination\(\)[\s\S]*?function enter\(\) \{[\s\S]*?\n {6}\}/.exec(login)?.[0];
  const enter = async (query, answer) => {
    const went = [], asked = [];
    const window = { location: { origin: "http://x", replace: (u) => went.push(u) } };
    vm.runInNewContext(`${part}\nenter(); enter();`, { window, URL, params: new URLSearchParams(query), setTimeout: (f) => setTimeout(f, 60), api: (m, path) => { asked.push(path); return answer(); } });
    await new Promise((r) => setTimeout(r, 90));
    return { went: went.join(), asked: asked.length };
  };
  const yes = async () => ({ ok: true, data: { first: true } });
  const is = (r, went, asked) => r.went === went && r.asked === asked;
  check("signing in: somebody new goes to getting started, once", !!part && is(await enter("", yes), "/buzzy/getting-started", 1));
  check("anybody else goes to Talk", is(await enter("", async () => ({ ok: true, data: { first: false } })), "/buzzy/talk", 1));
  check("a page they were on their way to comes first, and nothing is asked", is(await enter("next=/buzzy/join?invite=a", yes), "/buzzy/join?invite=a", 0));
  check("no answer, or none in time, is Talk", is(await enter("", () => Promise.reject(new Error("offline"))), "/buzzy/talk", 1) && is(await enter("", () => new Promise(() => {})), "/buzzy/talk", 1));
}

// ── a key in the box to talk in ──────────────────────────────────────────
{
  const KEY = "sk-or-v1-" + "a1B2c3D4".repeat(6), SAY = START + "/say", CHAT = "/api/buzzy/chat";
  const p = await open({ step: "ai", ears: true });
  await p.say("my key is " + KEY);
  check("a key typed there isn't sent: the words stay and the page asks", !p.sent("POST", SAY).length && !p.sent("POST", CHAT).length && p.q(".gs-field input").value.includes(KEY) && !p.q(".gs-held").hidden && /wasn't sent/.test(p.q(".gs-held").textContent) && !p.log().length);
  await p.press(p.button("Send anyway"));
  check("Send anyway sends those words", p.sent("POST", SAY).length === 1 && p.sent("POST", SAY)[0].words.includes(KEY) && p.q(".gs-field input").value === "" && p.q(".gs-held").hidden);
  await p.press(".gs-mic"); await p.hears("my key is " + KEY);
  check("one said out loud isn't sent and isn't shown", p.sent("POST", SAY).length === 1 && p.log().filter((l) => l.includes(KEY)).length === 1 && /sounded like a key/.test(p.q(".gs-hint").textContent), p.q(".gs-hint").textContent);
  check("the page brings the check along, before itself", /key-check\.js"[\s\S]*getting-started\.js"/.test(readFileSync(new URL("../public/buzzy/getting-started.html", import.meta.url), "utf8")));
}

// On a phone the helpers' thin strip lay over the Back button: it isn't there while getting started is on, and nor is the
// room kept for it. agents.css keeps that room and loads later, so this rule has to be the stronger one.
{
  const file = (f) => readFileSync(new URL("../public/buzzy/" + f, import.meta.url), "utf8");
  const nav = file("nav.js"), room = /"html((?:\.bz-on-getting-started)+)\{padding-left:0!important/.exec(nav)?.[1] ?? "";
  const strongest = Math.max(...[...file("agents.css").matchAll(/(?:^|[\s}])html((?:\.[\w-]+)+)\s*\{[^}]*padding-left:[^;}]*!important/g)].map((m) => m[1].split(".").length - 1));
  check("no helpers' strip on it, on a phone either", /html\.bz-on-getting-started :is\([^)]*#bzAgents,#bzAgentsTab,/.test(nav));
  check("and no room kept for one", strongest > 0 && room.split(".").length - 1 > strongest, `${room.split(".").length - 1} against ${strongest}`);
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
