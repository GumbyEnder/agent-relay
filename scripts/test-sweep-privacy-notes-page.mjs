// Privacy notes on the page (public/buzzy/privacy-notes.js), against a small made-up page: no browser,
// no package, no server. What it can't see (sizes, colours, whether anything is covered) is checked in a
// real browser by scripts/probe-privacy-notes.mjs.
//
// Run: node scripts/test-sweep-privacy-notes-page.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let failed = 0;
const check = (name, ok, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const later = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// ── a page, as small as it can be ────────────────────────────────────────
class Node {
  constructor(tag) {
    Object.assign(this, { tagName: tag, children: [], parentNode: null, attrs: {}, style: {}, heard: {}, words: "", hidden: false, offsetWidth: 0, offsetHeight: 0, offsetTop: 0, clientWidth: 0 });
    this.classList = { add: () => {}, remove: () => {} };
  }
  get className() { return this.attrs.class || ""; }
  set className(v) { this.attrs.class = v; }
  get href() { return this.attrs.href; }
  set href(v) { this.attrs.href = v; }
  get nextSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] || null; }
  get firstChild() { return this.children[0] || null; }
  get textContent() { return this.words + this.children.map((c) => c.textContent).join(" "); }
  set textContent(v) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this.words = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; } }
  insertBefore(n, ref) { n.remove(); const i = ref ? this.children.indexOf(ref) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, n); n.parentNode = this; return n; }
  appendChild(n) { return this.insertBefore(n, null); }
  addEventListener(k, f) { (this.heard[k] ||= []).push(f); }
  fire(k, e = {}) { const ev = { target: this, stopped: false, stopPropagation() { this.stopped = true; }, ...e }; (this.heard[k] || []).forEach((f) => f(ev)); return ev; }
  focus() {}
  closest() { return null; }
  has(cls) { return this.className.split(" ").includes(cls); }
  all(cls) { return this.children.flatMap((c) => [...(c.has(cls) ? [c] : []), ...c.all(cls)]); }
  querySelectorAll(sel) { return this.all(sel.replace(/^\./, "")); }
  one(cls) { return this.all(cls)[0]; }
}

let served = [];
let asked = [];
let answers = true;
const windowHeard = {};
const window = {
  addEventListener: (k, f) => { (windowHeard[k] ||= new Set()).add(f); },
  removeEventListener: (k, f) => { windowHeard[k]?.delete(f); },
};
vm.runInNewContext(read("public/buzzy/privacy-notes.js"), {
  window, setTimeout, clearTimeout, console,
  document: { createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t) },
  fetch: async (url, o = {}) => {
    asked.push({ method: o.method || "GET", url, body: o.body });
    if (!answers) throw new TypeError("offline");
    return { ok: true, json: async () => ({ ok: true, notes: JSON.parse(JSON.stringify(served)) }) };
  },
}, { filename: "privacy-notes.js" });
const api = window.BeeZillaPrivacyNotes;

const GOOGLE = { id: "ai:generativelanguage.googleapis.com", title: "You plugged in Google", body: "As we read its terms…", fix: "Turn on billing.\nMore.", at: "2026-12-24T08:00:00.000Z", more: { label: "Read Google's terms", href: "https://ai.google.dev/gemini-api/terms" } };
const OPEN = { id: "open", title: "You're in Open", body: "Everyone…", fix: "Choose Advocate.", at: "2026-12-24T08:00:01.000Z" };

/** A board with a Chat card at 100,40, 360 by 480. */
function board(wide = 1300) {
  const world = new Node("div"), canvas = new Node("div"), node = new Node("div");
  canvas.clientWidth = wide;
  Object.assign(node, { offsetWidth: 360, offsetHeight: 480 });
  const bar = new Node("div"), body = new Node("div");
  node.appendChild(bar); node.appendChild(body);
  const wires = new Node("svg");
  wires.setAttribute("class", "wb-links");
  world.appendChild(wires);
  world.appendChild(node);
  const b = { world, canvas, node, bar, body, card: { id: "chat", x: 100, y: 40 }, spots: [], pans: [], busy: false };
  const view = { x: 60, y: 0, z: 1 };
  b.notes = api.mount({
    id: "s_1", world, canvas, view, phone: () => wide < 760,
    room: () => ({ x: 80, y: 16, w: wide - 100, h: 700 }),
    spot: (x, y, w, h) => { b.spots.push({ x, y, w, h }); return { x, y: y + (b.lower || 0) }; },
    chat: () => ({ card: b.card, node }), busy: () => b.busy, pan: (dx) => { b.pans.push(dx); view.x += dx; b.notes.place(); },
  });
  return b;
}
const stackOf = (b) => b.world.one("bz-pn-stack");
const titles = (b) => stackOf(b).all("bz-pn-title").map((n) => n.words);

// ── beside the Chat card ─────────────────────────────────────────────────
served = [];
const a = board();
await later(10);
check("it asks once when the board opens, for this conversation", asked.length === 1 && asked[0].url === "/api/buzzy/privacy-notes?session=s_1", JSON.stringify(asked));
check("nothing to say: nothing on the board", stackOf(a).children.length === 0 && stackOf(a).hidden === true);
served = [GOOGLE];
api.refresh();
await later(30);
check("the reply comes first: not asked in the same moment", asked.length === 1);
await later(650);
check("after a reply it asks again, and the note is there", asked.filter((q) => q.method === "GET").length === 2 && titles(a).join() === GOOGLE.title);
const line = a.world.one("bz-pn-line");
check("to the left of the Chat card, with one line to it", a.spots.at(-1).x === 100 - 64 - 280 && a.world.all("bz-pn-line").length === 1 && line.getAttribute("d").startsWith("M100,"), line?.getAttribute("d"));
await later(10);
const shown = asked.filter((q) => /\/shown$/.test(q.url));
check("the server is told once that it was on the screen", shown.length === 1 && shown[0].method === "POST" && decodeURIComponent(shown[0].url) === `/api/buzzy/privacy-notes/${GOOGLE.id}/shown` && JSON.parse(shown[0].body).session === "s_1", JSON.stringify(shown));
check("over the board's own lines and under its cards", a.world.children.map((n) => n.className).join().replace("wb-links bz-pn-lines", "red") === "wb-links,red,bz-pn-stack,", a.world.children.map((n) => n.className).join());
check("brought into sight once", a.pans.length === 1 && a.pans[0] > 0, JSON.stringify(a.pans));
a.card.x = 400; a.lower = 200;
a.notes.place();
check("it never reaches lower than the Chat card, so its last button is in sight with it", stackOf(a).style.maxHeight === "436px");
check("it goes where the Chat card goes, and steps aside for what is there", stackOf(a).style.left === "56px" && stackOf(a).style.top === "284px" && a.world.one("bz-pn-line").getAttribute("d").startsWith("M400,") && a.pans.length === 1, JSON.stringify(stackOf(a).style));
const reach = { x1: 400, y1: 40, x2: 760, y2: 520 };
a.notes.reach(reach);
check("Fit everything counts it in", reach.x1 === 56);

const how = stackOf(a).one("bz-pn-how"), fix = stackOf(a).one("bz-pn-fix");
check("how to make it private is folded, and opens in place", fix.hidden === true && how.getAttribute("aria-expanded") === "false" && (how.fire("click"), fix.hidden === false && how.getAttribute("aria-expanded") === "true"));
const link = stackOf(a).one("bz-pn-more");
check("the terms open in their own tab", link.href === GOOGLE.more.href && link.target === "_blank" && /noopener/.test(link.rel));
const scroller = stackOf(a).one("bz-pn-text");
check("only its words scroll: the two buttons stay under them", scroller.all("bz-pn-body").length === 1 && scroller.all("bz-pn-fix").length === 1 && !scroller.all("bz-pn-how").length && !scroller.all("bz-pn-ok").length);
scroller.scrollHeight = 300; scroller.clientHeight = 200;
check("the wheel scrolls the words, and zooms the board when there is nothing to scroll", scroller.fire("wheel", {}).stopped && !scroller.fire("wheel", { ctrlKey: true }).stopped && ((scroller.scrollHeight = 200), !scroller.fire("wheel", {}).stopped));
const press = stackOf(a).fire("pointerdown", { button: 0 });
check("a press on it is not a press on the board", press.stopped && ["Delete", "Backspace", " ", "Enter"].every((k) => stackOf(a).fire("keydown", { key: k }).stopped));

served = [GOOGLE, OPEN];
a.notes.refresh();
await later(10);
check("two: one under the other, a line each, and the open one stays open", titles(a).length === 2 && a.world.all("bz-pn-line").length === 2 && stackOf(a).one("bz-pn-fix").hidden === false);
// The mode changes: what can't be true any more goes at once.
[...windowHeard["bz:privacy"]].forEach((f) => f({ detail: { mode: "advocate" } }));
check("Open's note goes the moment the mode does", titles(a).join() === GOOGLE.title);
const before = asked.length;
served = [GOOGLE];
await later(1300);
check("and it asks again once that is saved", asked.length === before + 1);
stackOf(a).one("bz-pn-ok").fire("click");
const gone = asked.at(-1);
check("Got it: gone at once, line and all, and the server is told", titles(a).length === 0 && a.world.all("bz-pn-line").length === 0 && gone.method === "POST" && decodeURIComponent(gone.url) === `/api/buzzy/privacy-notes/${GOOGLE.id}/gone` && JSON.parse(gone.body).session === "s_1", JSON.stringify(gone));
a.notes.refresh();
await later(10);
check("an answer that was already on its way doesn't bring it back", titles(a).length === 0);
const quiet = asked.length;
await later(1500);
check("it never asks on a clock", asked.length === quiet);
answers = false;
a.notes.refresh();
await later(10);
check("no connection: nothing is said and nothing breaks", titles(a).length === 0);
answers = true;
a.notes.destroy();
check("gone with the board", !a.world.one("bz-pn-stack") && !a.world.one("bz-pn-lines") && windowHeard["bz:privacy"].size === 0);
const after = asked.length;
api.refresh();
await later(650);
check("and nothing asks any more", asked.length === after);

served = [GOOGLE, OPEN];
const small = board();
small.node.offsetHeight = 360;
await later(10);
check("no room for two beside a low Chat card: one, and only that one counts as said", titles(small).join() === GOOGLE.title && small.world.all("bz-pn-line").length === 1 && asked.filter((q) => /open\/shown$/.test(q.url)).length === 1, JSON.stringify(titles(small)));
stackOf(small).one("bz-pn-ok").fire("click");
await later(10);
check("the second comes after the first one's Got it", titles(small).join() === OPEN.title && asked.filter((q) => /open\/shown$/.test(q.url)).length === 2, JSON.stringify(asked.slice(-3)));
small.notes.destroy();
served = [GOOGLE];

const busy = board();
busy.busy = true;
await later(10);
check("the board is never moved under the person's hand", busy.pans.length === 0 && titles(busy).length === 1);
busy.notes.destroy();

// ── a phone ──────────────────────────────────────────────────────────────
const p = board(390);
await later(10);
const strip = p.node.one("bz-pn-strip"), bar = p.node.one("bz-pn-bar"), panel = p.node.one("bz-pn-panel");
check("a phone: one line at the top of the Chat card, closed", p.node.children[1] === strip && p.node.children[2] === p.body && bar.textContent.includes("Privacy note: You plugged in Google") && panel.hidden === true && titles(p).length === 0);
bar.fire("click");
check("it opens", panel.hidden === false && bar.getAttribute("aria-expanded") === "true" && !!panel.one("bz-pn-ok"));
p.node.textContent = "";   // the board draws the Chat card again
p.node.appendChild(p.bar); p.node.appendChild(p.body);
p.notes.place();
check("it is there again after the card was drawn again, still open", p.node.one("bz-pn-strip") && p.node.one("bz-pn-panel").hidden === false);
p.node.one("bz-pn-ok").fire("click");
check("Got it takes the line away", !p.node.one("bz-pn-strip"));
p.notes.destroy();

// ── its place in the other files ─────────────────────────────────────────
const wb = read("public/buzzy/whiteboard.js"), stage = read("public/buzzy/voice-stage.js"), talk = read("public/buzzy/talk.html"), own = read("public/buzzy/privacy-notes.js"), css = read("public/buzzy/privacy-notes.css");
check("the board mounts it, moves it with its lines and lets it go", /BeeZillaPrivacyNotes\.mount\(/.test(wb) && /if \(privacyNotes\) privacyNotes\.place\(\)/.test(wb) && /privacyNotes\.destroy\(\)/.test(wb));
check("it is never one of the board's cards", !/state\.cards|addCard|localStorage/.test(own) && !/state/.test(wb.slice(wb.indexOf("BeeZillaPrivacyNotes.mount("), wb.indexOf("}) : null;", wb.indexOf("BeeZillaPrivacyNotes.mount(")))));
check("a reply asks for it", /__bzTurnDone = function \(data\) \{\s+running = \{\};\s+if \(window\.BeeZillaPrivacyNotes\) window\.BeeZillaPrivacyNotes\.refresh\(\)/.test(stage) );
check("the key window only says that the note will be there", /j\.noteWaits \? " Once you've talked with it, a note about this company's terms waits beside your board\."/.test(stage) && !/PrivacyNotes\.under|under:/.test(stage + own));
check("Talk loads it before the board", talk.indexOf("/buzzy/privacy-notes.js") > 0 && talk.indexOf("/buzzy/privacy-notes.js") < talk.indexOf('src="/buzzy/whiteboard.js"') && talk.includes("/buzzy/privacy-notes.css"));
check("no clock in it", !/setInterval/.test(own));
check("the line is the board's red, the card is not", /\.bz-pn-line \{[^}]*var\(--ob-red\)/.test(css) && !/--ob-red|e07a7a/.test(css.slice(css.indexOf(".bz-pn {"), css.indexOf(".bz-pn-stack"))));
check("the width is the same in both files", /var WIDE = 280;/.test(own) && /\.bz-pn-stack \{[^}]*width: 280px/.test(css));

console.log(failed ? `\n${failed} failed` : "\nprivacy notes on the page: all of it holds");
process.exit(failed ? 1 : 0);
