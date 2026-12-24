// node scripts/test-sweep-lockdown-outside-media.mjs
// In Lockdown the Idea Board and Code Monkey load nothing by themselves from another website
// (public/buzzy/outside-media.js): a card says whose picture it is and that Lockdown is on, and its
// address stays saved. Until the account has answered which mode it is in, nothing loads either.
//
// The real files on a small stand-in for a page (no browser): the whole board is mounted, and the page
// notes every address an <img>, <video> or <audio> is given. Then the source is read, so that a new
// place that loads media by itself has to go through the helper, or be explained here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const read = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url), "utf8");
const HERE = "https://beezilla.test";
const OUT = "https://pics.example.com/cat.png";
let ran = 0;
const ok = (name, fn) => { fn(); ran++; console.log("  ok   " + name); };

// ── A stand-in for a page ───────────────────────────────────────────────────
/** The topmost node above this one, itself included. */
const topOf = (node) => (node.parentNode ? topOf(node.parentNode) : node);

function page({ mode = "advocate", sure = true } = {}) {
  const asked = [], timers = [], heard = {}, disk = new Map();
  const MEDIA = new Set(["img", "video", "audio", "iframe", "source"]);
  class Node {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase(); this.childNodes = []; this.parentNode = null; this.attrs = {}; this.on = {};
      this.text = ""; this.style = new Proxy({ setProperty() {}, removeProperty() {} }, { get: (t, k) => t[k] ?? "", set: (t, k, v) => { t[k] = v; return true; } });
      this.hidden = false; this.value = ""; this.offsetWidth = 220; this.offsetHeight = 140; this.scrollHeight = 0; this.clientWidth = 1200; this.clientHeight = 700;
      this.paused = true; this.naturalWidth = 100; this.naturalHeight = 100;
      const set = () => new Set(this.className.split(/\s+/).filter(Boolean)), put = (s) => { this.className = [...s].join(" "); };
      this.classList = {
        contains: (c) => set().has(c), add: (...c) => { const s = set(); c.forEach((x) => s.add(x)); put(s); },
        remove: (...c) => { const s = set(); c.forEach((x) => s.delete(x)); put(s); },
        toggle: (c, on) => { const s = set(); if (on ?? !s.has(c)) s.add(c); else s.delete(c); put(s); return s.has(c); },
      };
    }
    get className() { return this.attrs.class || ""; } set className(v) { this.attrs.class = String(v); }
    get id() { return this.attrs.id || ""; } set id(v) { this.attrs.id = String(v); }
    get title() { return this.attrs.title || ""; } set title(v) { this.attrs.title = String(v); }
    get src() { return this.attrs.src || ""; } set src(v) { this.setAttribute("src", v); }
    get children() { return this.childNodes; } get firstChild() { return this.childNodes[0] || null; } get lastChild() { return this.childNodes.at(-1) || null; }
    get nextSibling() { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) + 1] || null : null; }
    get parentElement() { return this.parentNode; }
    get isConnected() { return topOf(this) === doc.documentElement; }
    get textContent() { return this.text + this.childNodes.map((c) => c.textContent).join(""); }
    set textContent(v) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; this.text = String(v); }
    set innerHTML(v) { this.textContent = ""; if (v) parse(String(v), this); } get innerHTML() { return ""; }
    setAttribute(k, v) { this.attrs[k] = String(v); if ((k === "src" || k === "poster" || k === "srcset") && MEDIA.has(this.tagName.toLowerCase()) && v) asked.push(String(v)); }
    getAttribute(k) { return this.attrs[k] ?? null; } hasAttribute(k) { return k in this.attrs; } removeAttribute(k) { delete this.attrs[k]; }
    appendChild(n) { n.remove(); n.parentNode = this; this.childNodes.push(n); return n; }
    insertBefore(n, ref) { n.remove(); n.parentNode = this; const i = ref ? this.childNodes.indexOf(ref) : -1; this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, n); return n; }
    replaceChild(n, old) { this.insertBefore(n, old); old.remove(); return old; }
    removeChild(n) { n.remove(); return n; }
    remove() { const p = this.parentNode; if (p) p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; }
    contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
    all() { return this.childNodes.flatMap((c) => [c, ...c.all()]); }
    matches(sel) {
      return sel.split(",").some((one) => {
        const last = one.trim().split(/\s+/).at(-1).replace(/:not\([^)]*\)/g, "");
        const tag = /^[a-z][\w-]*/i.exec(last)?.[0];
        return (!tag || tag.toUpperCase() === this.tagName) && [...last.matchAll(/\.([\w-]+)/g)].every((m) => this.classList.contains(m[1])) &&
          [...last.matchAll(/\[([\w-]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g)].every((m) => (m[2] === undefined ? this.hasAttribute(m[1]) : this.getAttribute(m[1]) === m[2])) &&
          [...last.matchAll(/#([\w-]+)/g)].every((m) => this.id === m[1]);
      });
    }
    querySelectorAll(sel) { return this.all().filter((n) => n.matches(sel)); } querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { return this.matches(sel) ? this : this.parentNode?.closest?.(sel) ?? null; }
    addEventListener(t, fn) { (this.on[t] ||= []).push(fn); } removeEventListener() {}
    dispatchEvent(e) { for (const fn of this.on[e.type] || []) fn(e); return true; }
    click() { this.dispatchEvent({ type: "click", target: this, stopPropagation() {}, preventDefault() {} }); }
    focus() {} blur() {} scrollIntoView() {} setPointerCapture() {} pause() { this.stopped = true; } load() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 1200, bottom: 700, width: 1200, height: 700, x: 0, y: 0 }; }
    getContext() { return new Proxy({}, { get: () => () => ({ data: [] }) }); }
    getTotalLength() { return 1; } getPointAtLength() { return { x: 0, y: 0 }; } getBBox() { return { x: 0, y: 0, width: 1, height: 1 }; }
  }
  // Enough of an HTML reader for Code Monkey's markup.
  function parse(html, into) {
    const plain = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    let at = into;
    for (const m of html.matchAll(/<\/([\w-]+)>|<([\w-]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
      if (m[1]) { at = at.parentNode; continue; }
      if (m[5]) { const t = new Node("#text"); t.text = plain(m[5]); at.appendChild(t); continue; }
      const n = new Node(m[2]);
      for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) n.setAttribute(a[1], plain(a[2] ?? ""));
      at.appendChild(n);
      if (!m[4] && !/^(img|br|input|hr)$/.test(m[2])) at = n;
    }
  }
  const doc = new Node("#document");
  doc.documentElement = new Node("html"); doc.head = new Node("head"); doc.body = new Node("body");
  doc.documentElement.appendChild(doc.head); doc.documentElement.appendChild(doc.body); doc.activeElement = doc.body; doc.hidden = false;
  doc.createElement = (t) => new Node(t); doc.createElementNS = (_ns, t) => new Node(t); doc.createTextNode = (s) => { const n = new Node("#text"); n.text = s; return n; };
  doc.getElementById = (id) => doc.documentElement.all().find((n) => n.id === id) || null; doc.querySelector = (s) => doc.documentElement.querySelector(s); doc.querySelectorAll = (s) => doc.documentElement.querySelectorAll(s);
  const win = { BeeZillaWave: { player: (url) => { asked.push(url); return new Node("div"); }, placeholder: () => new Node("div") }, innerWidth: 1200, innerHeight: 700, devicePixelRatio: 1 };
  const answer = { mode, sure };
  win.bzPrivacy = () => answer.mode; win.bzPrivacySure = () => answer.sure;
  win.addEventListener = (t, fn) => { (heard[t] ||= []).push(fn); }; win.removeEventListener = () => {};
  win.dispatchEvent = (e) => { for (const fn of heard[e.type] || []) fn(e); return true; };
  win.matchMedia = () => ({ matches: false, addEventListener() {} }); win.getComputedStyle = () => ({ position: "static", getPropertyValue: () => "" }); win.document = doc;
  class Obs { observe() {} disconnect() {} unobserve() {} }
  const store = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, String(v)), removeItem: (k) => disk.delete(k), key: (i) => [...disk.keys()][i] ?? null, get length() { return disk.size; } };
  const replies = {};
  const ctx = createContext({
    window: win, document: doc, console, URL, JSON, Math, Date, Promise, Uint8Array, AbortSignal, navigator: { platform: "Linux", userAgent: "x", onLine: true }, localStorage: store, sessionStorage: store,
    location: { origin: HERE, href: HERE + "/buzzy/talk", hash: "", pathname: "/buzzy/talk", search: "" }, setTimeout: (fn, ms) => timers.push({ fn, ms }), clearTimeout: (n) => { if (timers[n - 1]) timers[n - 1].fn = () => {}; },
    setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {}, MutationObserver: Obs, ResizeObserver: Obs, IntersectionObserver: Obs, getComputedStyle: win.getComputedStyle, matchMedia: win.matchMedia,
    CustomEvent: class { constructor(type, o) { this.type = type; Object.assign(this, o); } }, Event: class { constructor(type) { this.type = type; } }, Image: function () { return new Node("img"); }, CSS: { escape: (s) => s }, innerWidth: 1200, innerHeight: 700,
    fetch: async (url, init) => ({ ok: true, status: 200, json: async () => (replies[url] ? replies[url](init) : {}) }),
  });
  win.setTimeout = ctx.setTimeout; win.localStorage = store;
  const run = (name) => runInContext(read(name), ctx, { filename: name });
  return {
    win, doc, ctx, run, disk, asked, replies, Node,
    /** What was asked of another website since the last look. */
    left() { return asked.splice(0).filter((u) => !u.startsWith("/") && !/^(data|blob):/.test(u) && !u.startsWith(HERE)); },
    set(m, s = true) { answer.mode = m; answer.sure = s; win.dispatchEvent({ type: "bz:privacy" }); },
    /** The account answers and nothing changes, so there is no event: the helper's own look finds it. */
    answered(m) { answer.mode = m; answer.sure = true; for (const t of timers.splice(0).filter((x) => x.ms === 1000)) t.fn(); },
  };
}

// ── The helper ──────────────────────────────────────────────────────────────
ok("this site's own always loads; another website only once the account says it is not in Lockdown", () => {
  const own = ["/api/buzzy/assets/12", HERE + "/api/buzzy/assets/12", "data:image/png;base64,AA", "blob:" + HERE + "/1", "assets/x.png"];
  const others = [OUT, "http://pics.example.com/a.png", "//pics.example.com/a.png", "/\\pics.example.com/a.png", "/\t/pics.example.com/a.png", " https://pics.example.com/a", "https://beezilla.test.example.com/a", "http://beezilla.test/a", "https://user@evil.example/x"];
  for (const [mode, sure, may] of [["lockdown", true, false], ["lockdown", false, false], ["advocate", false, false], ["open", false, false], ["advocate", true, true], ["open", true, true]]) {
    const p = page({ mode, sure }); p.run("outside-media.js");
    const M = p.win.BeeZillaMedia;
    for (const u of own) assert.equal(M.mayLoad(u), true, u);
    for (const u of others) assert.equal(M.mayLoad(u), may, `${mode} ${sure} ${u}`);
  }
  const p = page(); delete p.win.bzPrivacy; delete p.win.bzPrivacySure; p.run("outside-media.js");
  assert.equal(p.win.BeeZillaMedia.mayLoad(OUT), false, "a page that does not know the mode loads nothing from outside");
});
ok("the words name the website, and say Lockdown only when it is on", () => {
  const p = page({ mode: "lockdown" }); p.run("outside-media.js");
  const held = p.win.BeeZillaMedia.held(OUT);
  assert.match(held.textContent, /^pics\.example\.com/);
  assert.match(held.textContent, /Lockdown is on, so this picture isn't loaded from pics\.example\.com/);
  const small = p.win.BeeZillaMedia.held(OUT, "picture", true);
  assert.equal(small.textContent, "pics.example.com");
  assert.match(small.getAttribute("aria-label"), /Lockdown is on/);
  const q = page({ sure: false }); q.run("outside-media.js");
  assert.doesNotMatch(q.win.BeeZillaMedia.held(OUT).textContent, /Lockdown/);
});

// ── The whole board ─────────────────────────────────────────────────────────
const cards = () => [
  { id: "pic", kind: "image", title: "A cat", url: OUT, x: 0, y: 0 },
  { id: "dropped", kind: "link", title: "", url: "https://drop.example.org/a.png", x: 0, y: 300 },
  { id: "own", kind: "image", title: "Mine", url: "/api/buzzy/assets/12", x: 300, y: 0 },
  { id: "model", kind: "model", title: "m.glb", url: "/api/buzzy/assets/13", thumb: "https://thumb.example.net/t.png", x: 600, y: 0 },
  { id: "song", kind: "track", title: "song.mp3", url: "https://music.example.com/s.mp3", x: 0, y: 600 },
  { id: "film", kind: "video", title: "film.mp4", url: "https://film.example.com/f.mp4", x: 300, y: 600 },
  { id: "take", kind: "video", maker: true, state: "failed", title: "Video", thumb: "https://film.example.com/before.mp4", x: 600, y: 600 },
  { id: "ask", kind: "ask", title: "Chat", chat: JSON.stringify({ s: "", m: [{ q: "q", a: "a", f: [{ u: "https://chat.example.com/p.png", t: "p", k: "image" }] }] }), x: 900, y: 0 },
  { id: "frames", kind: "frames", title: "Animation", frames: JSON.stringify({ f: [{ id: "f1", u: "https://frame.example.com/1.png" }, { id: "f2", u: "/api/buzzy/assets/14" }] }), x: 900, y: 600 },
];
const SITES = ["pics.example.com", "drop.example.org", "thumb.example.net", "music.example.com", "film.example.com", "chat.example.com", "frame.example.com"];
const siteOf = (u) => new URL(u, HERE).hostname;
function board(answer) {
  const p = page(answer);
  p.run("outside-media.js"); p.run("whiteboard.js");
  const host = new p.Node("div"); p.doc.body.appendChild(host);
  const key = "bz.board.outside";
  p.disk.set(key, JSON.stringify({ v: 1, cards: cards(), links: [], view: { x: 0, y: 0, z: 1 }, viewSet: true, sync: { rev: 1, dirty: false } }));
  p.api = p.win.BeeZillaWhiteboard.mount(host, { boardId: "outside" });
  p.host = host; p.saved = () => JSON.parse(p.disk.get(key)).cards;
  p.held = () => host.querySelectorAll(".bz-held").map((n) => n.querySelector("b").textContent).sort();
  assert.ok(host.querySelectorAll(".wb-card").length >= cards().length, "every card is on the board");
  return p;
}
const ALL = [...SITES, "film.example.com"].sort();
ok("in Lockdown the board asks no other website for anything, and each card says whose it is", () => {
  const p = board({ mode: "lockdown" });
  assert.deepEqual(p.left(), []);
  assert.deepEqual(p.held(), ALL);
  assert.ok(p.host.querySelectorAll("img").some((n) => n.src === "/api/buzzy/assets/12"), "their own picture shows");
  assert.ok(p.host.querySelectorAll("img").some((n) => n.src === "/api/buzzy/assets/14"), "and their own frame");
  assert.equal(p.host.querySelectorAll(".wb-grabframe").length, 0, "no frame can be grabbed from a video that isn't there");
});
ok("outside Lockdown they load as before", () => {
  const p = board({ mode: "advocate" });
  assert.deepEqual([...new Set(p.left().map(siteOf))].sort(), [...SITES].sort());
  assert.deepEqual(p.held(), []);
});
ok("until the account has answered nothing loads; then it does, with no event to say so", () => {
  const p = board({ mode: "advocate", sure: false });
  assert.deepEqual(p.left(), []);
  assert.deepEqual(p.held(), ALL);
  assert.ok(!p.host.querySelectorAll(".bz-held").some((n) => /Lockdown/.test(n.textContent)), "and it doesn't claim Lockdown");
  p.answered("advocate");
  assert.deepEqual([...new Set(p.left().map(siteOf))].sort(), [...SITES].sort());
  assert.deepEqual(p.held(), []);
  const q = board({ mode: "advocate", sure: false });
  q.answered("lockdown");
  assert.deepEqual(q.left(), []);
  assert.ok(q.host.querySelectorAll(".bz-held").some((n) => /Lockdown is on/.test(n.textContent)));
});
ok("Lockdown switched on while the board is open takes them away and stops what plays; off shows them again; the addresses are untouched", () => {
  const p = board({ mode: "open" });
  p.left();
  const film = p.host.querySelectorAll("video").find((v) => v.src.includes("film.example.com/f.mp4"));
  p.set("lockdown");
  assert.deepEqual(p.left(), []);
  assert.deepEqual(p.held(), ALL);
  assert.ok(film.stopped && !film.src, "a video that was playing stops and lets go of its address");
  assert.equal(p.host.querySelectorAll("img, video, audio").filter((n) => n.src && siteOf(n.src) !== "beezilla.test").length, 0);
  // What the board holds and keeps is the same as before, address for address.
  const kept = () => { for (const c of cards()) { const s = p.saved().find((x) => x.id === c.id); for (const k of ["url", "thumb"]) assert.equal(s[k] || "", c[k] || "", `${c.id}.${k}`); assert.equal(/chat\.example/.test(s.chat || ""), c.id === "ask"); } };
  kept();
  p.set("advocate");
  assert.deepEqual(p.held(), []);
  assert.deepEqual([...new Set(p.left().map(siteOf))].sort(), [...SITES].sort());
  p.api.destroy();                       // folded away: the board writes what it holds
  kept();
  p.set("lockdown");                     // and a board that is gone does nothing more
  assert.deepEqual(p.left(), []);
});
ok("the share preview's small pictures keep to it too, also when the mode changes while it is open", () => {
  const p = board({ mode: "lockdown" });
  const sell = p.host.querySelector(".wb-sellpanel");
  assert.ok(sell, "the share panel is there");
  p.host.querySelector(".wb-sell-btn").click();
  sell.querySelector(".wb-sell-opt").click();
  assert.ok(sell.querySelectorAll(".wb-sell-strip").length, "it asks whether to show what was made");
  assert.deepEqual(p.left(), []);
  assert.ok(sell.querySelectorAll(".bz-held-s").length >= 2);
  p.set("advocate");
  assert.ok(sell.querySelectorAll("img").some((n) => n.src === OUT) && !sell.querySelectorAll(".bz-held").length);
  p.set("lockdown");
  assert.ok(sell.querySelectorAll(".bz-held-s").length >= 2 && !sell.querySelectorAll("img").some((n) => n.src === OUT));
});
ok("a page without the helper loads only this site's own", () => {
  const p = page({ mode: "advocate" }); p.run("whiteboard.js");
  const host = new p.Node("div"); p.doc.body.appendChild(host);
  p.disk.set("bz.board.outside", JSON.stringify({ v: 1, cards: cards(), links: [], view: { x: 0, y: 0, z: 1 }, sync: { rev: 1, dirty: false } }));
  p.win.BeeZillaWhiteboard.mount(host, { boardId: "outside" });
  assert.deepEqual(p.left(), []);
  assert.ok(host.querySelectorAll("img").some((n) => n.src === "/api/buzzy/assets/12"));
});

// ── Code Monkey's proof ─────────────────────────────────────────────────────
const tick = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
async function workshop(answer, withHelper = true) {
  const p = page(answer);
  if (withHelper) p.run("outside-media.js");
  p.replies["/api/buzzy/code"] = () => ({ project: { jobId: "j1", card: { making: "A site" }, slices: [{ id: "s", title: "Step", state: "done", door: "", proof: { summary: "done", links: [OUT, "https://ci.example.com/run/1"] } }] } });
  p.run("code-monkey.js");
  p.win.BeeZillaCodeMonkey.open("j1");
  await tick();
  p.shot = p.doc.querySelector(".bzcm-shot");
  assert.ok(p.shot, "the step's screenshot has its place");
  return p;
}
{
  const p = await workshop({ mode: "lockdown" });
  ok("in Lockdown a proof screenshot is not loaded, says so, and is still a link", () => {
    assert.deepEqual(p.left(), []);
    assert.match(p.shot.textContent, /Lockdown is on, so this picture isn't loaded from pics\.example\.com/);
    assert.equal(p.shot.parentNode.getAttribute("href"), OUT);
  });
  ok("it follows the mode while the workshop is open", () => {
    p.set("open");
    assert.deepEqual(p.left(), [OUT]);
    assert.equal(p.shot.querySelector("img").alt, "Screenshot from the work");
    p.set("lockdown");
    assert.deepEqual(p.left(), []);
    assert.equal(p.shot.querySelectorAll("img").length, 0);
  });
  const q = await workshop({ mode: "advocate", sure: false });
  const r = await workshop({ mode: "advocate" }, false);
  ok("before the account answers, or without the helper, nothing loads", () => {
    assert.deepEqual(q.left(), []);
    q.answered("advocate");
    assert.deepEqual(q.left(), [OUT]);
    assert.deepEqual(r.left(), []);
    assert.equal(r.shot.textContent, "pics.example.com/cat.png");
  });
}

// ── The source: every place that loads media by itself ──────────────────────
ok("everything on the board and its viewers that loads media by itself goes through the helper", () => {
  // Each line that is allowed, and why. Anything else is a new way out.
  const FINE = {
    "whiteboard.js": [
      /n\.src = u; return true;/,                                       // the stand-in when the helper is missing: own addresses only
      /reject\(new Error\("load"\)\); img\.src = "";/,                  // gives a picture up
      /!MEDIA\.mayLoad\(c\.url\)\) waveBox/, /else if \(c\.url && c\.state !== "running" && window\.BeeZillaWave\) waveBox/, // asked on the line before it
    ],
    "code-monkey.js": [],
    "board-trace.js": [],
    "board-nodes.js": [/au\.src = f\.url;/, /img\.src = "data:image\/jpeg;base64," \+ b64;/],   // a Library file, checked below; bytes in hand
    "open-boards.js": [/^\s*(?:img|au|v)\.src = u;$/, /^\s*v\.src = video \+ "#t=0\.1";$/],   // BeeZilla's own addresses only, checked below
  };
  const LOADS = /\.(?:src|srcset|poster)\s*=(?!=)|setAttribute\(\s*["'](?:src|srcset|poster)["']|<(?:img|video|audio|iframe|source|embed|object)\b[^>]*(?:src|data)=|BeeZillaWave\.(?:player|peaks)\(|new Audio\(|[bB]ackground(?:Image)?\s*=\s*["'`]url|url\(["']?\s*["'`]\s*\+/;
  for (const [name, fine] of Object.entries(FINE)) {
    const seen = new Set();
    read(name).split("\n").forEach((line, i) => {
      if (/^\s*(?:\/\/|\*)/.test(line) || !LOADS.test(line)) return;
      const why = fine.findIndex((r) => r.test(line));
      assert.ok(why >= 0, `${name}:${i + 1} loads media without outside-media.js: ${line.trim().slice(0, 160)}`);
      seen.add(why);
    });
    fine.forEach((r, i) => assert.ok(seen.has(i) || /mayLoad/.test(r.source), `${name}: ${r} is no longer there; take it off this list`));
  }
  assert.match(read("board-nodes.js"), /if \(!\/\^\\\/api\\\/buzzy\\\/assets\\\/\\d\+\$\/\.test\(String\(f\.url \|\| ""\)\)\) return;/);
  // One rule for every address there, and each of the three places asks it first.
  const boards = read("open-boards.js"), SHARED = /var SHARED_FILE = \/(.+)\/;/.exec(boards);
  assert.equal(boards.split("SHARED_FILE =").length, 2);
  const own = new RegExp(SHARED[1]);
  assert.ok(own.test("/api/buzzy/open-boards/oh_1/file/2"));
  for (const u of [OUT, "//pics.example.com/a.png", "/api/buzzy/open-boards/../../x", "/api/buzzy/open-boards/\\pics.example.com", HERE + "/api/buzzy/open-boards/1", "/api/buzzy/open-boards/1\n//x"]) assert.ok(!own.test(u), u);
  assert.match(boards, /if \(!SHARED_FILE\.test\(u\)\) return null;/);
  // A board's face also shows my own copy's files: by their number in the Library, and nothing else.
  const mine = new RegExp(/var OWN_FILE = \/(.+)\/;/.exec(boards)[1]);
  assert.ok(mine.test("/api/buzzy/assets/12"));
  for (const u of [OUT, "//pics.example.com/a.png", "/api/buzzy/assets/../../x", "/api/buzzy/assets/1/x", HERE + "/api/buzzy/assets/1", "/api/buzzy/assets/1\n//x"]) assert.ok(!mine.test(u), u);
  assert.match(boards, /function ours\(u\) \{ return SHARED_FILE\.test\(u\) \|\| OWN_FILE\.test\(u\); \}/);
  assert.match(boards, /if \(ours\(picture\)\) \{ parts\.picture\([^}]*return; \}\s*if \(!ours\(video\)\) \{ words\(\); return; \}[\s\S]{0,400}?v\.src = video \+ "#t=0\.1";/);
  assert.match(boards, /if \(b\.song && SHARED_FILE\.test\(str\(b\.song\.url\)\)\) parts\.song\(/);
});
ok("the helper is on Talk before the board, and goes with Code Monkey to every page", () => {
  const talk = read("talk.html"), at = (n) => talk.indexOf(`<script src="/buzzy/${n}"></script>`);
  assert.ok(at("privacy.js") > 0 && at("outside-media.js") > at("privacy.js") && at("whiteboard.js") > at("outside-media.js"));
  assert.match(read("nav.js"), /\["\/buzzy\/outside-media\.js", "\/buzzy\/code-monkey\.js"\]/);
});
ok("what stands in its place keeps to the screen rules: straight corners, and any name wraps", () => {
  const css = read("whiteboard.css"), rule = /\.bz-held \{([^}]*)\}/.exec(css)[1];
  assert.match(rule, /overflow-wrap: anywhere/); assert.match(rule, /min-width: 0/);
  assert.doesNotMatch([...css.matchAll(/\.bz-held[^{]*\{[^}]*\}/g)].join(""), /border-radius/);
});

console.log(`\nPASS media from other websites and Lockdown (${ran} checks)`);
