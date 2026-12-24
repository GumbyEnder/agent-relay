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
let failed = 0;
const check = (name, ok, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

// ── the stand-in ─────────────────────────────────────────────────────────
class Node_ {
  constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.nodeType = tag === "#text" ? 3 : 1; this.doc = doc; this.childNodes = []; this.attrs = {}; this.on = {}; this.parentNode = null; this.value = ""; this.text = ""; }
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
async function open({ status = 200, step = "welcome", first = false, here = "website", ai = { ready: true, own: false, ends: null }, saved = false, mode = "advocate", openAvailable = true, heard = {}, over = {}, page = true } = {}) {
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
    "PUT /api/buzzy/ai-key": () => ({ ok: true, key: { saved: true, hint: "wxyz" }, works: true, note: { title: "A note", body: "That company may keep what you write." } }),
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
      const a = answers[`${o.method} ${path}`]?.(body);
      const [st, j] = Array.isArray(a) ? a : [a ? (a.ok === false ? 401 : 200) : 500, a ?? {}];
      return { ok: st < 400, status: st, json: async () => j };
    } };
  vm.runInNewContext(src, box);
  await tick();
  const q = (s) => root.querySelector(s);
  const press = async (s) => { const n = typeof s === "string" ? q(s) : s; if (!n) throw new Error("nothing to press: " + s); n.click(); await tick(); };
  return {
    root, doc, calls, window, listeners, q, press,
    title: () => q(".gs-title")?.textContent, go: () => q(".gs-go")?.textContent,
    say: async (w) => { q(".gs-field input").value = w; q(".gs-box").fire("submit"); await tick(20); },
    log: () => root.querySelectorAll(".gs-line").map((n) => n.textContent),
    sent: (m, p) => calls.filter((c) => c[0] === m && c[1] === p).map((c) => c[2]),
    button: (words) => root.querySelectorAll("button").find((b) => b.textContent.includes(words)),
  };
}
const START = "/api/buzzy/getting-started", MODE = "/api/buzzy/privacy", SHARE = "/api/buzzy/advocate";

// ── from the first step to the last, with a finger ───────────────────────
{
  const p = await open({ first: true });
  check("it opens on the first step, with seven connected arrows", p.title() === "BeeZilla is always on, and works on your behalf." && p.q(".gs-steps.bz-chain").children.length === 7);
  check("somebody new is written down at once, so they are never sent here again", JSON.stringify(p.sent("PUT", START)) === '[{"step":"welcome"}]');
  check("the arrows say where you are", p.q('[aria-current="step"]').getAttribute("aria-label") === "Step 1 of 7: Welcome");
  await p.press(".gs-go");
  check("Next goes on, and the title takes the focus", /protects you/.test(p.title()) && p.doc.activeElement === p.q(".gs-title"));
  await p.press(".gs-go");
  const control = p.root.textContent;
  check("the owner's sentence, and no promise to warn", control.includes("It won’t stop you, because the choice is always yours.") && !/will (?:tell|warn)/i.test(control));
  await p.press(".gs-go");
  check("the AI step can be passed at once on the website", p.title().includes("Which AI") && p.root.textContent.includes("already works here. You can skip this step.") && p.go() === "Next");
  await p.press(".gs-go");
  check("the mode has to be chosen: the big button only offers to skip", p.go() === "Skip this" && p.q(".gs-go").classList.contains("is-skip") && !p.q('[aria-pressed="true"]'));
  check("Lockdown, Advocate, Open, with Advocate in the middle and recommended", p.root.querySelectorAll(".gs-modes button").map((b) => b.getAttribute("data-mode")).join() === "lockdown,advocate,open" && p.q('[data-mode="advocate"]').textContent.includes("Recommended"));
  await p.press('[data-mode="advocate"]');
  check("choosing the one it already was still counts as choosing", p.sent("PUT", MODE)[0].mode === "advocate" && p.go() === "Next" && p.q('[data-mode="advocate"]').getAttribute("aria-pressed") === "true");
  check("Talk's privacy button hears of it", p.calls.some((c) => c[0] === "event" && c[1] === "bz:privacy" && c[2].mode === "advocate"));
  await p.press(".gs-go");
  check("the six shares, none of them recommended", p.root.querySelectorAll(".gs-shares button").map((b) => b.textContent).join() === "0%,3%,7%,10%,15%,20%" && !/recommend/i.test(p.q(".gs-step").textContent) && p.go() === "Skip this");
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
  const p = await open({ step: "hive", over: { ["PUT " + START]: () => ({ ok: true, honey: { given: 0, balance: 40 } }) } });
  await p.press(".gs-go");
  check("the second time no gift is mentioned", p.title() === "You’re ready." && !/Honey Drops/.test(p.root.textContent));
}
{
  const p = await open({ step: "share" });
  check("it goes on where they stopped", p.title().includes("How much AI use") && p.sent("PUT", START).length === 0);
  await p.press(".gs-go");
  check("skipping a choice chooses nothing", p.title().includes("help each other") && p.sent("PUT", SHARE).length === 0);
  await p.press(p.button("Skip for now"));
  check("and the whole thing can be left at any step", p.doc.went.at(-1) === "/buzzy/talk");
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
    okay: { ok: true, choice: { do: "go", pick: "next", soft: true }, says: "" },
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
  check("the key is tried and saved, and what that company does with your words is said", put.apiKey === "sk-something" && put.test === true && /Saved, and it works\. That company may keep/.test(p.q(".gs-note").textContent) && p.root.textContent.includes("key ending wxyz"));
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
  check("they stand under that page's own title", p.root.querySelectorAll("h2").length === 1 && p.q(".gs-steps").children.length === 3);
  await p.press(".gs-go"); await p.press(".gs-go");
  check("the third one is the end", p.go() === "Done");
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
  check("one class draws them: a flat start, then an indent as deep as the point before it",
    /\.bz-chain > :first-child \{ clip-path: polygon\(0 0, calc\(100% - var\(--bz-tip\)\) 0, 100% 50%, calc\(100% - var\(--bz-tip\)\) 100%, 0 100%\) !important; \}/.test(css) &&
    /0 100%, var\(--bz-tip\) 50%\) !important;/.test(css) && /:where\(\.bz-chain\) \{ --bz-chain-tip/.test(css));
  // The focus ring: every corner stays inside the part, and each slanted line keeps `pad` from its edge.
  const points = vm.runInNewContext(`(${/function chainPoints\([\s\S]*?\n {2}\}/.exec(file("public/buzzy/shapes.js"))[0]})`);
  const w = 120, h = 48, tip = 14, pad = 3, ring = points(w, h, tip, pad, false);
  const away = ([x, y], [ax, ay], [bx, by]) => Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / Math.hypot(bx - ax, by - ay);
  check("and the keyboard's ring follows the shape", ring.length === 6 && points(w, h, tip, pad, true).length === 5 &&
    Math.abs(away(ring[1], [w - tip, 0], [w, h / 2]) - pad) < 0.01 && Math.abs(away(ring[2], [w - tip, 0], [w, h / 2]) - pad) < 0.01 &&
    Math.abs(away(ring[0], [0, 0], [tip, h / 2]) - pad) < 0.01 && Math.abs(away(ring[5], [0, 0], [tip, h / 2]) - pad) < 0.01, JSON.stringify(ring));
  const sw = /<div class="pp-slider bz-chain bz-chain-even"[\s\S]*?<\/div>/.exec(file("public/buzzy/talk.html"))?.[0] ?? "";
  check("Talk's mode switch is one of them, Advocate in the middle", [...sw.matchAll(/data-mode="(\w+)"/g)].map((m) => m[1]).join() === "lockdown,advocate,open");
  check("the rule stands in the design document, in the owner's words", /bz-chain/.test(file("docs/BEEZILLA-SCREEN-RULES.md")) && /That indicates connection/.test(file("docs/BEEZILLA-SCREEN-RULES.md")));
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

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
