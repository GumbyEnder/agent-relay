/* eslint-disable @typescript-eslint/no-this-alias -- a stand-in for the DOM: a node keeps itself for the getters of the objects it hands out */
// The Hive page (public/buzzy/hive.{html,css,js}) without a browser. Two parts:
//   1. The honeycomb's sums: no two cells over each other, what belongs together touching, nothing outside
//      its box at any width, and every line of words narrower than the hexagon is at that height.
//   2. The page's own script on a small stand-in for a page, against the made-up Hive of
//      scripts/probe-hive-page.mjs: every state, every button, every error.
// What it can't see is how the page looks: that is scripts/probe-hive-page.mjs, in a real browser.
//
// usage: node scripts/test-sweep-hive-page.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { answer, world, WORLDS } from "./probe-hive-page.mjs";

const read = (p) => readFileSync(new URL("../public/buzzy/" + p, import.meta.url), "utf8");
const [HTML, CSS, JS] = ["hive.html", "hive.css", "hive.js"].map(read);
let passed = 0, failed = 0;
const ok = (yes, what, more = "") => { if (yes) { passed += 1; console.log("ok   " + what); } else { failed += 1; console.log("FAIL " + what + (more === "" ? "" : "\n     " + (typeof more === "string" ? more : JSON.stringify(more)))); } };

// ── 1. The honeycomb ─────────────────────────────────────────────────────────────────────────────
{
  const from = JS.indexOf("  var SMALL = "), to = JS.indexOf("  var TALK_WORDS");
  const sums = vm.runInNewContext(JS.slice(from, to) + "; ({ honeycomb, emptyCells, SMALL, HALF_H, TOUCH, WALL })");
  // How far apart two hexagons are, worked out from their corners and not with the page's own formula.
  const corners = (c) => Array.from({ length: 6 }, (_, i) => { const a = Math.PI / 6 + i * Math.PI / 3, r = c.w / Math.sqrt(3); return [c.x + r * Math.cos(a), c.y + r * Math.sin(a)]; });
  const gap = (a, b) => {
    let best = -Infinity;
    for (let i = 0; i < 6; i += 1) {
      const n = [Math.cos(i * Math.PI / 3), Math.sin(i * Math.PI / 3)], on = (p) => p[0] * n[0] + p[1] * n[1];
      best = Math.max(best, Math.min(...corners(b).map(on)) - Math.max(...corners(a).map(on)));
    }
    return best;
  };
  // The room at 1366, 1024 and everything down to where the column takes over (@container 660px).
  const rooms = [1240, 1254, 1100, 976, 915, 860, 800, 740, 700, 661];
  const mixes = [[0], [1], [2], [3], [4], [5], [2, 1, 0, 1], [5, 5, 5], [5, 4, 3, 2, 1, 0], [0, 0, 0, 0, 0, 0, 0], [3, 0, 5, 1, 2, 2, 0, 4, 1, 0, 5, 3]];
  let over = 0, apartToo = 0, out = 0, far = 0, slow = 0, tallest = 0;
  for (const room of rooms) for (const mix of mixes) {
    const A = Math.max(264, Math.min(304, room / 4.12)), wide = room / A, t0 = process.cpuUsage(), plan = sums.honeycomb(mix, wide);
    slow = Math.max(slow, Math.round(process.cpuUsage(t0).user / 1000));      // its own work, not how busy the machine is
    if (plan.clusters.length !== mix.length || plan.clusters.some((c, i) => !c || c.length !== mix[i] + 1)) { out += 1; continue; }
    const all = plan.clusters.flatMap((cells, k) => cells.map((c, j) => ({ ...c, k, j })));
    for (const c of all) {
      const p = corners(c);
      if (Math.min(...p.map((q) => q[0])) < -0.002 || Math.max(...p.map((q) => q[0])) > wide + 0.002 || Math.min(...p.map((q) => q[1])) < -0.002 || Math.max(...p.map((q) => q[1])) > plan.tall + 0.002) out += 1;
    }
    all.forEach((a, i) => all.slice(i + 1).forEach((b) => {
      const px = gap(a, b) * A;
      if (px < -0.5) over += 1;
      if (a.k === b.k && a.j === 0 && px > 6) far += 1;               // a talk touches what it is about
      if (a.k !== b.k && px < sums.WALL * A - 1) apartToo += 1;        // what doesn't belong together keeps a wall
    }));
    if (mix.length > 5) tallest = Math.max(tallest, plan.tall * A);
  }
  ok(over === 0, "no cell lies over another, at ten widths and eleven mixes of needs and talks", over);
  ok(out === 0, "every cell is inside its box, whole, at every width", out);
  ok(far === 0, "a talk touches the need or have it is about", far);
  ok(apartToo === 0, "two that don't belong together keep a wall between them", apartToo);
  ok(slow < 250, `packing is quick enough to do while a window is dragged (${slow} ms at worst)`);
  const one = sums.honeycomb([2, 1, 0, 1], 4.12), d = sums.emptyCells(one.taken, 4.12, one.tall);
  const empties = [...d.matchAll(/M(-?[\d.]+) (-?[\d.]+)l/g)].map((m) => ({ x: +m[1], y: +m[2] + 0.24 * sums.HALF_H, w: 0.24 }));
  ok(empties.length > 20 && empties.every((e) => one.taken.every((c) => gap(e, c) > 0)), "the empty cells behind it are never under a full one", empties.length);

  // Words. Inter's own widths, in hundredths of the font's size, from space to ~.
  const BOLD = [24, 34, 55, 65, 65, 102, 67, 34, 38, 38, 56, 68, 33, 47, 33, 39, 67, 43, 63, 65, 68, 64, 65, 58, 65, 65, 33, 34, 68, 68, 68, 56, 102, 75, 66, 74, 72, 61, 59, 75, 75, 28, 58, 72, 57, 93, 76, 77, 65, 78, 66, 65, 67, 73, 75, 104, 74, 73, 66, 38, 39, 38, 49, 48, 37, 58, 63, 59, 63, 60, 40, 63, 62, 27, 27, 58, 27, 91, 62, 61, 63, 63, 41, 56, 37, 62, 60, 85, 58, 60, 57, 47, 37, 47, 68];
  const PLAIN = [27, 30, 49, 64, 65, 99, 65, 31, 37, 37, 52, 67, 30, 46, 30, 37, 65, 42, 62, 63, 66, 62, 63, 57, 63, 63, 30, 32, 67, 67, 67, 53, 98, 71, 66, 73, 72, 60, 59, 75, 74, 27, 58, 69, 57, 91, 76, 77, 64, 77, 65, 65, 65, 74, 71, 100, 70, 70, 64, 37, 37, 37, 48, 46, 34, 57, 62, 58, 62, 59, 38, 62, 60, 25, 25, 56, 25, 89, 60, 60, 62, 62, 39, 54, 34, 60, 57, 83, 56, 58, 56, 44, 35, 44, 67];
  const wideOf = (s, px, table = BOLD) => [...s].reduce((n, c) => n + (table[c.charCodeAt(0) - 32] ?? 60), 0) * px / 100;
  const wrap = (s, px, room, table) => {
    const lines = [""];
    for (const word of s.split(/\s+/)) {
      const next = lines.at(-1) ? lines.at(-1) + " " + word : word;
      if (wideOf(next, px, table) <= room) { lines[lines.length - 1] = next; continue; }
      if (lines.at(-1)) lines.push("");
      for (const c of word) { if (wideOf(lines.at(-1) + c, px, table) > room) lines.push(""); lines[lines.length - 1] += c; }
    }
    return lines;
  };
  // The sizes come from the stylesheet, so a change there is checked here.
  const wideCss = CSS.slice(0, CSS.indexOf("/* ── Little room"));
  const num = (sel, prop) => { const m = new RegExp("(?:^|\\n)" + sel.replace(/[.[\]"=]/g, "\\$&") + " \\{[^}]*?[ ;]" + prop + ": ([^;}]+)").exec(wideCss); if (!m) throw new Error("no " + prop + " in " + sel); return m[1].trim(); };
  const px = (v) => (/rem$/.test(v) ? parseFloat(v) * 16 : parseFloat(v));
  const pads = (sel) => { const p = num(sel, "padding").split(" ").map(px); return { t: p[0], x: p[1], b: p[2] ?? p[0] }; };
  /** Lines from the top down, and what each needs; answers the lines the hexagon would cut. */
  const cut = (w, pad, edge, rows) => {
    const h = w * 1.1547, tall = rows.reduce((n, r) => n + r.gap + r.h, 0);
    let y = pad.t + (h - pad.t - pad.b - tall) / 2;
    const bad = [];
    if (y < edge) bad.push("too tall by " + (edge - y).toFixed(0));
    for (const r of rows) {
      y += r.gap;
      // The letters themselves: a line's box has some air above and below them.
      const air = r.h * 0.12;
      for (const at of [y + air, y + r.h - air]) {
        const room = Math.min(1, Math.min(at, h - at) / (h / 4)) * w - 2 * edge;
        if (r.w > room) bad.push(`"${r.what}" needs ${r.w.toFixed(0)} and has ${room.toFixed(0)}`);
      }
      y += r.h;
    }
    return bad;
  };
  const kindPx = px(num(".hv-goal-kind", "font-size")), kindH = kindPx * num(".hv-goal-kind", "line-height"), statePx = px(num(".hv-state", "font-size")), stateH = statePx * num(".hv-state", "line-height");
  const state = (words, chip) => ({ what: words, w: 18 + 7 + wideOf(words, statePx) + (chip ? 20 : 0), h: Math.max(18, stateH) + (chip ? 6 : 0) });
  const titles = ["Make infographics that explain themselves", "A logo from one sentence", "Read long contracts faster", "3D", "Product photos without a studio, with a phone and a window",
    "A very long name for something that somebody needs, just as long as the Hive lets a title be, ok", "WWWWWWWW MMMMMMMM WWWWWWWW MMMMMMMM WWWWWWWW MMMMMMMM", "Supercalifragilisticexpialidocious_and_one_word_without_a_space"];
  const bad = [];
  let whole = 0;
  for (let A = 264; A <= 304; A += 4) {
    const pad = pads(".hv-goal"), lineH = +num(".hv-goal-name", "line-height");
    for (const t of titles) for (const s of [["Waiting for you", true], ["Talking to 12 others", false], ["Looking around", false]]) {
      const long = t.length > 66 ? 2 : t.length > 34 ? 1 : 0, size = px(num(long ? `.hv-goal-name[data-long="${long}"]` : ".hv-goal-name", "font-size")), most = long === 2 ? 6 : 5;
      const lines = wrap(t, size, A - 2 * pad.x);
      if (lines.length <= most) whole += 1; else if (!/^WW|^Super/.test(t)) bad.push(`A ${A}: "${t}" takes ${lines.length} lines`);
      const c = cut(A, pad, 5, [{ gap: 0, what: "You need", w: wideOf("You need", kindPx), h: kindH }, ...lines.slice(0, most).map((l, i) => ({ gap: i ? 0 : 4, what: l, w: wideOf(l, size), h: size * lineH })), { gap: px(num(".hv-state", "margin-top")), ...state(...s) }]);
      bad.push(...c.map((x) => `A ${A}: ${x}`));
    }
  }
  ok(!bad.length && whole > 100, "a need's or have's words fit their cell, line by line, from 264 to 304 px", [...new Set(bad)].slice(0, 6));
  const bad2 = [];
  for (let A = 264; A <= 304; A += 4) {
    const w = A * sums.SMALL, pad = pads(".hv-cell"), whoPx = px(num(".hv-talk-who", "font-size")), lastPx = px(num(".hv-talk-last", "font-size")), lastH = lastPx * num(".hv-talk-last", "line-height"), face = px(num(".hv-two", "--s"));
    for (const last of ["“Twelve Honey Drops and it's yours. Three worked examples come with it.”", "You: Yes", "“WWWWWW MMMMMM WWWWWWWWW MMMMMMMMMMM WWWWWW MMMMMMMM”"]) for (const s of [["Waiting for you", true], ["Talking", false], ["Agreed", false]]) {
      const lines = wrap(last, lastPx, w - 2 * pad.x, PLAIN).slice(0, 3);
      bad2.push(...cut(w, pad, 3, [{ gap: 0, what: "faces", w: face * 2 + 6, h: face }, { gap: px(num(".hv-talk-who", "margin-top")), what: "962-4892", w: wideOf("962-4892", whoPx), h: whoPx * num(".hv-talk-who", "line-height") },
        ...lines.map((l) => ({ gap: 0, what: l, w: wideOf(l, lastPx, PLAIN), h: lastH })), { gap: px(num(".hv-talk .hv-state", "margin-top")), ...state(...s) }]).map((x) => `A ${A}: ${x}`));
    }
  }
  ok(!bad2.length, "a talk's words fit their cell the same way", [...new Set(bad2)].slice(0, 6));
  // On a phone the cells are as wide as the page: only the longest word and the state have to fit.
  const f = parseFloat(/--f: (\d+)px/.exec(CSS)[1]);
  for (const vw of [360, 390, 430]) {
    const room = vw - 32 - 36, words = titles.slice(0, 6).flatMap((t) => t.split(" "));
    ok(room >= 25 + 20 + wideOf("Talking to 12 others", statePx) && words.every((w) => wideOf(w, 20.8) <= room) && f === 20, `at ${vw} wide the column holds its words (${room} px a line)`);
  }
  const small = [...CSS.matchAll(/font(?:-size)?:[^;}]*?([\d.]+)(px|rem)/g)].map((m) => [m[0], m[2] === "rem" ? m[1] * 16 : +m[1]]).filter(([, n]) => n < 16);
  ok(small.length === 1 && /800 15px/.test(small[0][0]), "nothing to read is under 16 px (the risk's number stands in a mark, with its word beside it)", small);
  ok(!/border-radius/.test(CSS) && !/clip-path:[^;]*!important/.test(CSS), "corners and button shapes are left to shapes.css");
}

// ── 2. A small stand-in for a page ───────────────────────────────────────────────────────────────
const VOID = new Set(["meta", "link", "img", "path", "br", "input"]);
class Style { constructor() { this.p = {}; } setProperty(k, v) { this.p[k] = String(v); } getPropertyValue(k) { return this.p[k] ?? ""; } removeProperty(k) { delete this.p[k]; } }
class Text { constructor(t) { this.data = t; this.nodeType = 3; this.parentNode = null; } get textContent() { return this.data; } set textContent(v) { this.data = String(v); } get nextSibling() { return after(this); } remove() { this.parentNode?.removeChild(this); } }
const after = (n) => { const k = n.parentNode?.childNodes; return k ? k[k.indexOf(n) + 1] ?? null : null; };
const parseSel = (sel) => sel.split(",").map((s) => s.trim().split(/\s+(?![^[]*\])/).map((one) => {
  const o = { tag: "", id: "", cls: [], attr: [], not: [] };
  one.replace(/:not\(\.([\w-]+)\)/g, (_, c) => { o.not.push(c); return ""; }).replace(/\[([\w-]+)(?:="([^"]*)")?\]|#([\w-]+)|\.([\w-]+)|^([a-z0-9]+)/gi, (_, a, v, id, c, tag) => { if (a) o.attr.push([a, v]); else if (id) o.id = id; else if (c) o.cls.push(c); else if (tag) o.tag = tag; });
  return o;
}));
class El {
  constructor(doc, tag) { Object.assign(this, { ownerDocument: doc, localName: tag, nodeType: 1, childNodes: [], parentNode: null, attrs: {}, on: {}, style: new Style(), scrollTop: 0, disabled: false, offsetHeight: 100, scrolled: 0 }); this.value = ""; }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get nextSibling() { return after(this); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument.top; }
  get offsetParent() { let n = this; while (n) { if (n.hidden) return null; n = n.parentNode; } return this.isConnected ? this.ownerDocument.body : null; }
  get clientWidth() { return this.offsetParent ? this.ownerDocument.room : 0; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; if (v !== "") this.appendChild(new Text(String(v))); }
  set innerHTML(v) { this.textContent = ""; parse(this.ownerDocument, v, this); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  appendChild(n) { return this.insertBefore(n, null); }
  insertBefore(n, ref) { n.parentNode?.removeChild(n); const at = ref ? this.childNodes.indexOf(ref) : this.childNodes.length; if (at < 0) throw new Error("insertBefore: not a child"); this.childNodes.splice(at, 0, n); n.parentNode = this; return n; }
  removeChild(n) { const at = this.childNodes.indexOf(n); if (at < 0) throw new Error("removeChild: not a child"); this.childNodes.splice(at, 1); n.parentNode = null; const a = this.ownerDocument.activeElement; if (a && (a === n || n.contains?.(a))) this.ownerDocument.activeElement = this.ownerDocument.body; return n; }
  remove() { this.parentNode?.removeChild(this); }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  matchesOne(o) { return (!o.tag || o.tag === this.localName) && (!o.id || o.id === this.id) && o.cls.every((c) => this.classList.contains(c)) && o.not.every((c) => !this.classList.contains(c)) && o.attr.every(([k, v]) => { const has = k === "tabindex" && this.tabIndex !== undefined ? String(this.tabIndex) : k === "href" && this.href ? this.href : this.attrs[k]; return has !== undefined && (v === undefined || has === v); }); }
  matches(sel) { if (sel === ":hover") return false; return parseSel(sel).some((chain) => { let n = this; if (!n.matchesOne(chain.at(-1))) return false; for (let i = chain.length - 2; i >= 0; i -= 1) { n = n.parentNode; while (n && !n.matchesOne?.(chain[i])) n = n.parentNode; if (!n) return false; } return true; }); }
  closest(sel) { for (let n = this; n; n = n.parentNode) if (n.matches?.(sel)) return n; return null; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  querySelectorAll(sel) { return [...this.walk()].filter((n) => n.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  removeEventListener(t, f) { this.on[t] = (this.on[t] || []).filter((x) => x !== f); }
  fire(type, more = {}) { const e = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...more }; for (let n = this; n && !e.stopped; n = n.parentNode) for (const f of n.on?.[type] || []) f(e); if (!e.stopped) for (const f of this.ownerDocument.on[type] || []) f(e); return e; }
  click() { if (!this.disabled) { const e = this.fire("click"); if (this.type === "submit" && !e.defaultPrevented) this.closest("form")?.fire("submit"); } }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() { this.scrolled += 1; }
  get scrollHeight() { return 500; } get clientHeight() { return 100; } get offsetWidth() { return 100; }
  get classList() { const n = this, all = () => (n.className || "").split(/\s+/).filter(Boolean); return { contains: (c) => all().includes(c), add: (...c) => { n.className = [...new Set([...all(), ...c])].join(" "); }, remove: (...c) => { n.className = all().filter((x) => !c.includes(x)).join(" "); }, toggle: (c, on = !all().includes(c)) => { n.classList[on ? "add" : "remove"](c); return on; } }; }
}
for (const [prop, attr] of [["id", "id"], ["className", "class"]]) Object.defineProperty(El.prototype, prop, { get() { return this.attrs[attr] ?? ""; }, set(v) { this.attrs[attr] = String(v); } });
Object.defineProperty(El.prototype, "hidden", { get() { return "hidden" in this.attrs; }, set(v) { if (v) this.attrs.hidden = ""; else delete this.attrs.hidden; } });
function parse(doc, html, into) {
  let at = into;
  for (const m of html.replace(/<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<script[\s\S]*?<\/script>/gi, "").matchAll(/<(\/?)([a-zA-Z0-9]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    if (m[5] !== undefined) { if (m[5].trim()) at.appendChild(new Text(m[5])); continue; }
    if (m[1]) { at = at.parentNode; continue; }
    const n = at.appendChild(new El(doc, m[2]));
    for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) n.attrs[a[1]] = a[2] ?? "";
    if (!m[4] && !VOID.has(m[2].toLowerCase())) at = n;
  }
}
const live = [];
async function page(kind, { room = 1240, change } = {}) {
  const doc = { on: {}, hidden: false, room, createElement: (t) => new El(doc, t), createElementNS: (_, t) => new El(doc, t), createTextNode: (t) => new Text(String(t)), addEventListener: El.prototype.addEventListener, removeEventListener: El.prototype.removeEventListener };
  doc.top = new El(doc, "#document");
  parse(doc, HTML, doc.top);
  doc.body = doc.top.querySelector("body");
  doc.activeElement = doc.body;
  doc.getElementById = (id) => doc.top.querySelector("#" + id);
  const p = { doc, now: { world: world(kind) }, timers: new Map(), errors: [], win: { on: {}, addEventListener: El.prototype.addEventListener, removeEventListener: El.prototype.removeEventListener, matchMedia: () => ({ matches: false }), AbortController } };
  change?.(p.now.world);
  let id = 0;
  const fetch = async (url, o) => {
    const u = new URL(url, "http://hive.test");
    if (p.dead) throw new TypeError("Failed to fetch");
    const out = await answer(p.now.world, o.method, u.pathname, u.searchParams, o.body ? JSON.parse(o.body) : {}), status = typeof out.status === "number" && out.body ? out.status : 200;
    const body = structuredClone(status === 200 && !out.body ? out : out.body);
    return { ok: status < 400, status, json: async () => body };
  };
  p.nav = {};
  const ctx = { document: doc, window: p.win, navigator: p.nav, fetch, AbortController, console, Date, Promise, Object, Array, JSON, Math, setTimeout: (f, ms) => { p.timers.set(++id, { f, ms }); return id; }, clearTimeout: (n) => p.timers.delete(n) };
  p.root = doc.getElementById("hive");
  p.$ = (sel) => p.root.querySelector(sel);
  p.all = (sel) => p.root.querySelectorAll(sel);
  p.text = (sel) => p.$(sel)?.textContent ?? "";
  p.settle = async () => { for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r)); };
  p.button = (words, inside = p.root) => inside.querySelectorAll(".btn").filter((b) => b.textContent.trim().startsWith(words) && b.offsetParent)[0];
  p.press = async (words, inside) => { const b = typeof words === "string" ? p.button(words, inside) : words; if (!b) throw new Error(`no button "${words}" in ${kind}`); b.click(); await p.settle(); return b; };
  p.key = async (key, more) => { const e = doc.activeElement.fire("keydown", { key, ...more }); await p.settle(); return e; };
  p.tick = async (ms) => { const t = [...p.timers].find(([, x]) => x.ms === ms); if (!t) throw new Error("no timer of " + ms); p.timers.delete(t[0]); t[1].f(); await p.settle(); };
  p.shown = (sel) => !!p.$(sel)?.offsetParent;
  p.asked = (method, path) => p.now.world.log.filter((l) => l.method === method && l.path === "/api/buzzy/" + path);
  vm.runInNewContext(JS, ctx, { filename: "hive.js" });
  await p.settle();
  live.push(p);
  return p;
}
process.on("unhandledRejection", (e) => { failed += 1; console.log("FAIL something threw in the page:", e); });

// Every state: what it says, and the one button that fits.
const SAYS = {
  busy: ["Your BeeZilla is talking to 3 others.", "2 questions wait for your yes.", "Look now", "#hvAsks #hvComb #hvActs #hvAround #hvSkills #hvLately"],
  asks_nothing: ["Your BeeZilla is talking to 3 others.", "Nothing needs you right now.", "Look now", "#hvComb #hvActs #hvAround #hvSkills #hvLately"],
  quiet: ["Your BeeZilla is looking around for you.", "Nothing needs you right now.", "Look now", "#hvComb #hvActs"],
  empty: ["Nothing is going on yet.", "Tell it what takes you too long", "Look now", "#hvActs #hvAround #hvLately"],
  zero: ["Your BeeZilla is talking to 1 other.", "Nothing needs you right now.", "Let it look by itself", "#hvComb #hvActs"],
  not_chosen: ["Your BeeZilla isn't on the Hive yet.", "One choice first", "Choose how much", "#hvActs #hvAround"],
  lockdown: ["The Hive is off in Lockdown.", "Nothing of yours goes there", "Change the mode", "#hvComb"],
  paused: ["Your BeeZilla is paused.", "It does nothing by itself", "Start again", "#hvComb #hvActs"],
  unreachable: ["The Hive can't be reached right now.", "BeeZilla tries again by itself.", "Try again now", "#hvComb #hvActs"],
  resting: ["Your BeeZilla is talking to 3 others.", "It's resting", "", "#hvComb #hvActs"],
  many: ["Your BeeZilla is talking to 9 others.", "5 questions wait for your yes.", "Look now", "#hvAsks #hvComb"],
  down: ["This page can't reach BeeZilla right now.", "It tries again by itself.", "Try again now", ""],
  signed_out: ["Sign in to see your BeeZilla on the Hive.", "", "Sign in", ""],
  not_built: ["This page can't reach BeeZilla right now.", "", "Try again now", ""],
};
const SECTIONS = ["#hvAsks", "#hvComb", "#hvActs", "#hvAround", "#hvSkills", "#hvLately"];
ok(WORLDS.every((w) => SAYS[w]), "every made-up state is looked at here", WORLDS.filter((w) => !SAYS[w]));
for (const [kind, [says, more, act, sections]] of Object.entries(SAYS)) {
  const p = await page(kind), fix = p.all("#hvFix .btn"), want = sections.split(" ").filter(Boolean), nothing = ["down", "signed_out", "not_built"].includes(kind);
  const text = p.root.textContent;
  ok(p.text("#hvSays") === says && p.text("#hvMore").includes(more) && fix.length === (act ? 1 : 0) && (fix[0]?.textContent ?? "") === act && want.every(p.shown) && (!nothing || !SECTIONS.some(p.shown)),
    `${kind}: says it in one sentence, with ${act ? "the one button that fits" : "no button that does nothing"}`, { says: p.text("#hvSays"), more: p.text("#hvMore"), fix: fix.map((b) => b.textContent), shown: SECTIONS.filter(p.shown) });
  if (/undefined|null|NaN|\[object|0 of 0/.test(text)) ok(false, `${kind}: no loose ends in the words`, /.{40}(undefined|null|NaN|\[object|0 of 0).{40}/.exec(text)?.[0]);
}

{ // the honeycomb on the page
  const p = await page("busy"), cells = p.all(".hv-cell");
  ok(cells.length === 8 && cells.every((c) => c.style.p["--x"] !== undefined && c.attrs.role === "button" && c.tabIndex === 0 && c.attrs["aria-label"]), "every cell has a place, a name and is reached with the keyboard", cells.length);
  ok(p.all(".hv-cluster")[1].textContent.includes("114-2290") && p.$(".hv-cell.is-you .hv-state").textContent === "Waiting for you" && p.all(".hv-goal").map((g) => g.querySelector(".hv-goal-kind").textContent).join() === "You need,You need,You have,You need" && cells[0].textContent.startsWith("You needRead long contracts faster"), "what waits for the person comes first, and the words say need or have", p.all(".hv-goal").map((g) => g.textContent));
  ok(!cells.some((c) => c.classList.contains("is-new") || c.classList.contains("is-moved")), "nothing moves when the page opens");
  const kept = p.$('[data-talk="t_free"]');
  p.now.world.talks.push({ ...p.now.world.talks[1], id: "t_new", withNumber: "700-1000", state: "talking" });
  p.now.world.talks[1] = { ...p.now.world.talks[1], turns: 4, last: { from: "them", say: "Up to twelve rows." } };
  await p.tick(20000);
  ok(p.$('[data-talk="t_new"]').classList.contains("is-new") && kept.classList.contains("is-moved") && p.$('[data-talk="t_free"]') === kept && p.$('[data-talk="t_new"]').style.p["--x"] !== undefined && p.all(".is-new, .is-moved").length === 2, "after twenty seconds only what really happened moves, and the cells stay the same ones");
  const swap = p.now.world.talks.find((t) => t.id === "t_new");
  p.now.world.talks = p.now.world.talks.filter((t) => t !== swap).concat({ ...swap, id: "t_other" });
  await p.tick(20000);
  ok(p.$('[data-talk="t_other"]').style.p["--x"] !== undefined, "a talk that takes another's place gets a place too");
  const many = await page("many");
  ok(many.all('[data-goal="g_long"]').length === 2 && many.text(".hv-more") === "+3more talks" && many.button("Show 4 more that are done") && many.button("Show 2 more questions"), "too much at once is folded away: five talks round a cell, one finished, three questions", many.text(".hv-more"));
  await many.press("Show 4 more that are done");
  ok(many.text("#hvComb").includes("Something finished, number 4"), "and one press shows the rest");
}

{ // the questions
  const p = await page("busy"), card = (id) => p.$(`#hvAskList [data-ask="${id}"]`);
  ok(card("a_pay").textContent.includes("What others will see") && card("a_pay").textContent.includes("Yes, twelve Honey Drops is fine. Please put it in.") && card("a_pay").textContent.includes("12 Honey Drops") && card("a_pay").querySelector(".hv-risk").attrs["aria-label"] === "Risk 5 of 10, some risk: your Honey Drops go to a stranger, for something you haven't tried yet", "a question shows the exact words, the price and the risk as a number and a word");
  ok(card("a_pay").querySelector(".hv-risk").title === "1 means nobody could learn anything about you from it, and 10 means it is private.", "what the number means is the server's own sentence", card("a_pay").querySelector(".hv-risk").title);
  ok(p.button("Always yes to this kind", card("a_pay")) && !p.button("Just this once", card("a_pay")) && p.button("Just this once", card("a_contract")) && !p.button("Always yes", card("a_contract")), "the small third button is the one that fits the risk");
  ok(card("a_contract").textContent.includes("Yes also covers the next ones like this. You can change that in Privacy and approvals.") && !card("a_pay").textContent.includes("also covers"), "a Yes that settles the next ones too says so beside the button, and only then");
  ok(card("a_pay").textContent.includes("The risk: your Honey Drops go to a stranger") && card("a_pay").textContent.split("You have 352.").length === 2 && card("a_pay").textContent.includes("own credits, not money"), "what the risk is, what Honey Drops are and what they have, each once", card("a_pay").textContent);
  const method = "## Steps\n" + Array.from({ length: 40 }, (_, i) => `${i + 1}. Do this one thing with care.`).join("\n");
  const long = await page("busy", { change: (w) => { w.asks = [{ ...w.asks[0], leaves: [{ label: "What someone gets", text: method }] }]; } }), leafText = () => long.$("#hvAskList .hv-leaf p").textContent, shown = method.replace("## ", "");
  ok(leafText().endsWith("care.") && leafText().length < 500 && shown.startsWith(leafText()) && long.$("#hvAskList .hv-leaf p b").textContent === "Steps", "a long method shows its first lines, whole, with its heading in bold and no signs before it", leafText());
  await long.press("Read all of it", long.$("#hvAskList .hv-leaf"));
  ok(leafText() === shown, "and all of it on one press");
  await p.press("Yes, ask", card("a_contract"));
  ok(p.asked("POST", "approvals/a_contract")[0].body.answer === "yes" && card("a_contract").textContent.includes("It's on the Hive now.") && card("a_contract").textContent.includes("won't ask about this kind again") && !p.button("Yes", card("a_contract")), "Yes shows what came of it, in place", card("a_contract").textContent);
  p.now.world.broken.approvals = true;
  await p.press("No thanks", card("a_pay"));
  ok(card("a_pay").textContent.includes("Something went wrong here") && !p.button("Yes, pay 12").disabled, "an answer that didn't get through says so, and the buttons work again");
  p.now.world.broken = {};
  await p.press("No thanks", card("a_pay"));
  ok(card("a_pay").textContent.includes("You said no") && p.text("#hvMore") !== "2 questions wait for your yes.", "No is as easy as yes");
  const q = await page("busy", { change: (w) => { w.broken.approvals = true; } });
  ok(q.text("#hvMore").includes("Your questions couldn't be loaded") && !q.shown("#hvAsks") && q.shown("#hvComb"), "when only the questions can't be read, the rest still stands");
  const personal = await page("busy", { change: (w) => { w.asks = [{ ...w.asks[0], category: "personal", leaves: [], honey: 0, risk: 10 }]; } });
  ok(!personal.button("Always yes") && personal.text("#hvAskList").includes("Nothing of yours leaves."), "something private can never be Always yes");
}

{ // a talk
  const p = await page("busy"), cell = p.$('[data-talk="t_pay"]');
  cell.focus();
  await p.key("Enter");
  const box = p.$(".hv-box"), lines = box.querySelectorAll(".hv-line");
  ok(box.attrs.role === "dialog" && box.attrs["data-bz-resize"] === "all" && lines.length === 6 && lines[0].classList.contains("is-me") && lines[1].classList.contains("is-them") && box.textContent.includes("962-4892") && box.textContent.includes("114-2290"), "a press opens the whole talk, both sides with their number");
  ok(box.querySelectorAll(".hv-offer").length === 2 && box.textContent.includes("Their offerYou get “Infographics in four passes” for 12 Honey Drops.") && box.textContent.includes("Each time, both sides get a new number."), "an offer stands in a box of its own, in plain words");
  p.$(".hv-back").click();
  ok(!!p.$(".hv-box"), "a press beside it leaves it open");
  p.now.world.messages.t_pay = { ...p.now.world.messages.t_pay, messages: [...p.now.world.messages.t_pay.messages, { seq: 7, from: "hive", kind: "note", say: "A note from the Hive." }] };
  p.now.world.talks[0] = { ...p.now.world.talks[0], turns: 7 };
  await p.tick(20000);
  ok(p.$(".hv-box") === box && box.querySelectorAll(".hv-line")[0] === lines[0] && box.textContent.includes("A note from the Hive."), "what is said while it is open appears in it");
  await p.press("Go to the question");
  ok(!p.$(".hv-box") && p.$("#hvAsks").scrolled === 1, "it leads to the question it waits for");
  cell.focus(); await p.key(" "); await p.key("Escape");
  ok(!p.$(".hv-box") && p.doc.activeElement === cell, "Esc closes it, and the keyboard is back where it was");
  cell.click(); await p.settle(); p.$(".hv-x").click();
  ok(!p.$(".hv-box"), "so does its X");
  p.now.world.talks = [];
  p.$('[data-talk="t_free"]').click(); await p.settle();
  ok(p.text(".hv-box").includes("This talk isn't here any more."), "a talk that is gone says so");
  p.$(".hv-x").click();
  p.dead = true; p.$('[data-talk="t_free"]').click(); await p.settle();
  ok(p.text(".hv-box").includes("The talk couldn't be loaded.") || p.text(".hv-box").includes("couldn't be reached"), "one that can't be loaded offers to try again", p.text(".hv-box"));
  p.dead = false;
  const swap = await page("busy"); swap.$('[data-talk="t_logo"]').click(); await swap.settle();
  ok(swap.text(".hv-came").includes("Waiting for the other side") && swap.text(".hv-note").includes("Your side is in."), "what came of it stands at the end, the Hive's own notes small between");
}

{ // a need or have, and stopping it
  const p = await page("busy");
  p.$('[data-goal="g_info"]').click(); await p.settle();
  const box = p.$(".hv-box");
  ok(box.textContent.includes("What others see") && box.textContent.includes("It may offer up to 30 Honey Drops.") && box.querySelectorAll(".hv-talk-row").length === 2, "a need opens with what others see, why, the price and its talks", box.textContent);
  await p.press("Stop this", box);
  ok(!p.asked("POST", "hive/goals/g_info/stop").length && p.doc.activeElement.textContent === "Keep going", "Stop asks first");
  await p.press("Keep going", box); await p.press("Stop this", box); await p.press("Stop it", box);
  ok(p.asked("POST", "hive/goals/g_info/stop").length === 1 && !p.$(".hv-box") && p.text("#hvMore").startsWith("Stopped:"), "and only the second press stops it");
  const lost = await page("busy", { change: (w) => { w.goals = w.goals.filter((g) => g.id !== "g_info"); } });
  lost.$('[data-goal="g_info"]').click(); await lost.settle();
  ok(lost.$(".hv-box") && !lost.button("Stop this"), "a talk whose need is gone still shows, with nothing to stop");
}

{ // asking for something
  const p = await page("empty"), words = p.$("#hvWords-need"), form = words.closest("form");
  await p.press("Find it");
  ok(form.textContent.includes("Say what you'd like a better way for.") && !p.asked("POST", "hive/goals").length, "nothing is sent for an empty box");
  words.value = "keep typing";
  await p.tick(60000);
  ok(p.$("#hvWords-need") === words && words.value === "keep typing", "the page looks again while someone types, and leaves the words alone");
  words.value = "Make a price list from my notes";
  await p.press("Find it");
  ok(p.asked("POST", "hive/goals")[0].body.side === "need" && form.textContent.includes("I'm on it. On the Hive I'm asking, without your name") && words.value === "" && p.all(".hv-goal").length === 1, "a need goes up at once and stands in the honeycomb");
  p.$("#hvWords-have").value = "Logos from one sentence";
  await p.press("Offer it");
  const have = p.$("#hvWords-have").closest("form");
  ok(have.querySelectorAll(".hv-ask").length === 1 && !p.shown("#hvAskList .hv-ask") && have.textContent.includes("What others will see"), "something to offer is shown word for word right there, and asked once");
  await p.press("Yes, offer it", have);
  ok(have.textContent.includes("You said yes"), "and answered right there");
  p.$("#hvWords-have").value = "Another thing I do well";
  await p.press("Offer it");
  p.$("#hvWords-have").value = "And a third";
  await p.press("Offer it");
  ok(have.querySelectorAll(".hv-ask").length === 1 && p.all("#hvAskList .hv-ask").length === 1, "a question left unanswered there goes up to the others", [have.textContent, p.text("#hvAskList"), p.now.world.asks.map((a) => a.id)]);
  p.dead = true; words.value = "Something else"; await p.press("Find it");
  ok(form.textContent.includes("couldn't be reached") && words.value === "Something else" && !p.button("Find it").disabled, "when it can't be sent it says so and keeps the words");
}

{ // looking around
  const p = await page("busy");
  ok(!p.asked("GET", "hive/around").length && p.text(".hv-counts") === "389 things on offer, 214 things wanted", "looking around asks for nothing until it is opened");
  await p.press("Look around the Hive");
  const cards = p.all(".hv-card");
  ok(cards.length === 4 && cards[0].textContent.includes("12 Honey Drops") && cards[0].textContent.includes("9 of 11 said it worked, 1 gave it back.") && cards[3].textContent.includes("1 person took it.") && cards[1].textContent.includes("Swap for: Something for logos"), "a card says what it costs and how it went for others", cards.map((c) => c.textContent));
  await p.press("Show more", p.$(".hv-tail"));
  ok(p.all(".hv-card").length === 5 && !p.button("Show more", p.$(".hv-tail")) && p.all(".hv-card")[4].textContent.includes("This one is yours.") && !p.button("Ask about", p.all(".hv-card")[4]), "more on one press, and your own card can't be asked about");
  await p.press("Pictures", p.$(".hv-chips"));
  ok(p.all(".hv-card").length === 1 && p.asked("GET", "hive/around").at(-1).query === "side=have&topic=pictures", "a topic narrows it");
  p.$(".hv-find input").value = "zebra"; await p.press("Search");
  ok(p.text(".hv-tail").includes("Nothing fits that right now."), "a search that finds nothing says what to do");
  p.$(".hv-find input").value = ""; await p.press("Search"); await p.press("Everything", p.$(".hv-chips"));
  await p.press("Ask about this one");
  ok(p.asked("POST", "hive/cards/hc_a1/ask").length === 1 && p.all(".hv-card")[0].textContent.includes("I'm on it. I wrote to them.") && !!p.$('[data-talk="t_card_hc_a1"]'), "asking about one starts a talk, and the card says so");
  await p.press("What people need");
  ok(p.all(".hv-card").length === 2 && p.text(".hv-card").includes("Pays up to 25 Honey Drops") && !p.button("Ask about"), "needs show what they would pay");
  await p.press("I can help with this");
  ok(p.doc.activeElement.id === "hvWords-have" && p.doc.activeElement.value === "" && p.doc.activeElement.placeholder.includes("price list"), "helping leads to the box for it; the stranger's words are never put in the person's mouth");
  p.now.world.broken.hive = true;
  await p.press("What people have");
  ok(!!p.button("Try again", p.$(".hv-tail")), "when the Hive doesn't answer there is a way to try again");
  p.now.world.broken = {}; await p.press("Try again", p.$(".hv-tail"));
  ok(p.all(".hv-card").length === 4, "and it works");
}

{ // skills, and what it did
  const p = await page("busy");
  ok(p.all(".hv-skill").length === 3 && p.text(".hv-skill").includes("From the Hive, used 4 times.") && p.text("#hvSkillList").includes("Yours, used 14 times, earned 36 Honey Drops."), "each skill says where it came from", p.text(".hv-skill"));
  await p.press("On", p.$(".hv-skill"));
  ok(p.asked("PUT", "skills/s_voice")[0].body.active === false && p.$(".hv-skill .hv-onoff").textContent === "Off" && p.$(".hv-skill").classList.contains("is-off"), "one press turns it off");
  {
    // A finished piece is read, not switched: BeeZilla never works by it, so "Off" beside it said something that isn't so.
    const w = await page("busy", { change: (x) => { x.skills = [{ ...x.skills[0], id: "s_piece", title: "Spring newsletter", kind: "work", active: false, body: "Hello friends,\nour open day is on 14 March." }, ...x.skills]; } });
    const piece = w.$(".hv-skill"), press = piece.querySelector(".hv-onoff");
    ok(press.textContent === "Read it" && !piece.classList.contains("is-off") && press.attrs["aria-pressed"] === undefined, "a finished piece has Read it in place of On and Off", press.textContent);
    await w.press("Read it", piece);
    ok(/our open day is on 14 March/.test(w.text(".hv-box")) && w.asked("PUT", "skills/s_piece").length === 0, "and opens", w.text(".hv-box"));
    ok(!!w.button("Copy it", w.$(".hv-box")) && !!w.button("Remove it", w.$(".hv-box")), "its words can be copied, because it was got to be used", w.text(".hv-box-foot"));
    w.root.remove();
    // A drawing is shown as one, in an img, where nothing in it can run, and goes to a file.
    const d = await page("busy", { change: (x) => { x.skills = [{ ...x.skills[0], id: "s_draw", title: "A boat: drawn, flat", kind: "work", active: false, body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Boat</title><path d="M1 1h8"/></svg>' }]; } });
    await d.press("Read it", d.$(".hv-skill"));
    const img = d.$(".hv-read").querySelector("img"), save = d.$(".hv-box-foot").querySelector("a");
    ok(img && img.src.startsWith("data:image/svg+xml") && img.alt === "A boat: drawn, flat" && !/<svg|<path/.test(d.text(".hv-box")), "a drawing is shown as a picture and not as its code", d.text(".hv-box"));
    ok(save && save.textContent === "Save it" && save.attrs.download === "A boat drawn flat.svg", "and can be saved under its name", save && save.attrs.download);
    d.root.remove();
    // A model often leaves out the line that says it is a drawing: the page showed its code, and "Save it" gave a file that didn't open.
    const e = await page("busy", { change: (x) => { x.skills = [{ ...x.skills[0], id: "s_bare", title: "A loaf", kind: "work", active: false, body: '<svg viewBox="0 0 10 10"><path d="M1 1h8"/></svg>' }]; } });
    await e.press("Read it", e.$(".hv-skill"));
    const bare = e.$(".hv-read").querySelector("img"), file = e.$(".hv-box-foot").querySelector("a");
    ok(bare && [bare.src, file.href].every((u) => decodeURIComponent(u).includes('<svg xmlns="http://www.w3.org/2000/svg" viewBox=')), "a drawing without the line that says it is one gets it, on the page and in the file", bare && bare.src);
    e.root.remove();
    // A table is read, and copied, as a table: "| Rye | **4.50** |" went into her price list like that.
    const t = await page("busy", { change: (x) => { x.skills = [{ ...x.skills[0], id: "s_table", title: "Prices for the stall", kind: "work", active: false, body: "# Prices for the stall\n\n| Bread | Price |\n|-|-|\n| Rye | **4.50** |\n| Spelt | 5.20 |\n\nWrite the prices **large**, 3 * 4 cm.\n- one <b>sign</b>\n- two" }]; } });
    const copied = [];
    t.nav.clipboard = { writeText: async (w) => { copied.push(w); } };
    await t.press("Read it", t.$(".hv-skill"));
    ok(t.$(".hv-read").querySelectorAll("tr").length === 3 && t.$(".hv-read").querySelectorAll("th").length === 2 && t.$(".hv-read").querySelector("strong").textContent === "4.50" && !/[|]|\*\*|---/.test(t.text(".hv-read")), "a table is shown as one", t.text(".hv-read"));
    ok(t.text(".hv-read").includes("3 * 4 cm.") && t.text(".hv-read").includes("<b>sign</b>") && !t.$(".hv-read b"), "a star that is no mark stays, and nothing in it becomes part of the page");
    await t.press("Copy it", t.$(".hv-box"));
    ok(copied[0] === "Prices for the stall\n\nBread\tPrice\nRye\t4.50\nSpelt\t5.20\n\nWrite the prices large, 3 * 4 cm.\n\n• one <b>sign</b>\n• two", "and copied without bars and stars, a tab between the cells", copied);
    t.root.remove();
  }
  {
    // "Read it" in BeeZilla's answer, pressed on the Hive page itself.
    const h = await page("busy", { change: (x) => { x.skills = [{ ...x.skills[0], id: "s_piece", title: "Spring newsletter", kind: "work", active: false, body: "Hello friends." }]; } });
    h.win.location = { pathname: "/buzzy/hive", hash: "#skill-s_piece" };
    for (const f of h.win.on.hashchange ?? []) f({ type: "hashchange" });
    await h.settle();
    ok(/Hello friends/.test(h.text(".hv-box")), "a link to a piece opens it on this very page too", h.text(".hv-box"));
    h.root.remove();
  }
  p.now.world.broken.skills = true; await p.press("Off", p.$(".hv-skill"));
  ok(p.$(".hv-skill .hv-onoff").textContent === "Off" && p.$(".hv-skill .hv-msg").textContent.length > 0, "a switch that didn't take stays as it was and says why");
  p.now.world.broken = {};
  p.all(".hv-skill-open")[2].click(); await p.settle();
  ok(p.text(".hv-box").includes("It has links in it.") && p.text(".hv-read").includes("https://example.com/quotes") && !p.$(".hv-read a") && !p.text(".hv-read").includes("#"), "a skill opens to read, its cautions first; a link in it stays words");
  await p.press("Remove this skill"); await p.press("Keep it");
  ok(!p.asked("DELETE", "skills/s_quote").length, "Remove asks first");
  await p.press("Remove this skill"); await p.press("Remove it");
  ok(p.asked("DELETE", "skills/s_quote").length === 1 && p.all(".hv-skill").length === 2 && !p.$(".hv-box"), "and then it is gone");
  ok(p.all("#hvDid li").length === 4 && p.text("#hvDid").includes("4 minutes ago") && p.text("#hvShare").includes("BeeZilla may spend 7% of your AI use (Significant). 18 of about 120 small AI calls used this month."), "what it did lately, and its share", p.text("#hvShare"));
  await p.press("Show more", p.$("#hvLately"));
  ok(p.all("#hvDid li").length === 5, "with the rest one press away");
  const bad = await page("busy", { change: (w) => { w.broken.skills = true; } });
  ok(bad.text("#hvSkills").includes("Your skills couldn't be loaded.") , "skills that can't be loaded say so");
  bad.now.world.broken = {}; await bad.press("Try again", bad.$("#hvSkills"));
  ok(bad.all(".hv-skill").length === 3 && !bad.$("#hvSkills .hv-trouble"), "and come back", bad.text("#hvSkills"));
}

{ // the buttons at the top, the wallet, the rhythm, leaving
  const p = await page("paused");
  await p.press("Start again");
  ok(p.asked("PUT", "advocate")[0].body.paused === false && p.text("#hvSays") === "Your BeeZilla is talking to 3 others.", "Start again starts it again");
  ok(p.text("#hvHoney") === "352 Honey Drops" && p.$("#hvHoney").attrs.href === "/buzzy/wallet" && /12 of them are still on the way to your wallet\./.test(p.$("#hvHoney").title), "all of their Honey Drops stand at the top right, with what is still on its way", p.text("#hvHoney") + " | " + p.$("#hvHoney").title);
  await p.press("Look now");
  ok(p.asked("POST", "advocate/now").length === 1 && p.text("#hvMore") === "BeeZilla is having a look.", "Look now says what happens");
  const none = await page("not_chosen", { change: (w) => { w.wallet = w.held = 0; } });
  ok(none.$("#hvHoney").hidden, "and isn't there for someone who has no Honey Drops yet");
  ok(p.$("#hvHoneyOff").hidden, "nothing says that they are switched off when they aren't");
  const OFF = "Honey Drops are switched off on the Hive for now. Everything there is free or a swap.";
  const off = await page("empty", { change: (w) => { w.honeyOff = OFF; w.held = 0; } });
  ok(off.$("#hvHoney").hidden && !off.$("#hvHoneyOff").hidden && off.text("#hvHoneyOff") === OFF, "switched off: no wallet, and one plain sentence", off.text("#hvHoneyOff"));
  const back = await page("empty", { change: (w) => { w.honeyOff = OFF; w.held = 12; } });
  ok(back.$("#hvHoney").hidden && back.text("#hvHoneyOff") === OFF + " 12 Honey Drops of yours are still on the way to your wallet.", "and what is still coming home", back.text("#hvHoneyOff"));
  const calm = await page("empty");
  ok([...calm.timers.values()].some((t) => t.ms === 60000) && [...p.timers.values()].some((t) => t.ms === 20000), "it looks again every 20 seconds while something goes on, every 60 otherwise");
  const n = p.asked("GET", "hive").length;
  p.doc.hidden = true; await p.tick(20000);
  ok(p.asked("GET", "hive").length === n, "and not at all while nobody looks");
  p.root.remove();
  p.doc.hidden = false;
  for (const f of [...(p.doc.on.visibilitychange || [])]) f({});
  await p.settle();
  ok(p.asked("GET", "hive").length === n && !(p.doc.on.visibilitychange || []).length && !(p.doc.on.keydown || []).length && !(p.win.on["bz:privacy"] || []).length, "when the page is left it stops, and takes its listeners along");
  const down = await page("down"); down.now.world = world("busy"); await down.press("Try again now");
  ok(down.text("#hvSays") === "Your BeeZilla is talking to 3 others.", "Try again now brings the page back");
  const drop = await page("busy"); drop.dead = true; await drop.tick(20000);
  ok(drop.text("#hvSays").startsWith("This page can't reach") && drop.shown("#hvComb") && drop.shown("#hvActs"), "a hiccup keeps what was there");
  drop.dead = false; await drop.tick(20000);
  ok(drop.text("#hvSays") === "Your BeeZilla is talking to 3 others.", "and it is over by itself");
}

{ // strangers' words
  const evil = '<img src=x onerror=alert(1)><b>hi</b>';
  const p = await page("busy", { change: (w) => { w.talks[1].last.say = evil; w.messages.t_free = { ...w.messages.t_free, messages: [{ seq: 1, from: "them", kind: "say", say: evil }] }; w.asks[0].riskWord = evil; w.asks[0].id = 'x"><script>'; w.around = [{ ...w.around[0], title: evil }]; } });
  p.$('[data-talk="t_free"]').click(); await p.settle(); await p.press("Look around the Hive");
  ok(p.text(".hv-bubble").includes(evil) && p.all("img").every((i) => !i.attrs.onerror) && !p.all("b").some((b) => b.textContent === "hi"), "words from a stranger stay words");
  const things = [".hv-cell", ".hv-ask", ".hv-line", ".hv-card", ".hv-skill", "#hvDid li"].filter((s) => !p.all(s).length || !p.all(s).every((n) => n.classList.contains("hv-more") || (n.draggable && JSON.parse(n.attrs["data-bz-card"]).title)));
  ok(!things.length, "every thing on the page can be dragged to the Idea Board", things);
}
ok(live.every((p) => p.errors.length === 0), "nothing threw");
console.log(failed ? `\n${failed} failed, ${passed} passed` : `\nhive page: ${passed} checks passed`);
process.exit(failed ? 1 : 0);
