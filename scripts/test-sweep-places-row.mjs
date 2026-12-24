// The row of places is one row (public/buzzy/places.js), without a browser: a small stand-in for the
// page, with made-up widths, runs the real script.
//
// Decided 2026-12-23: the row had become too full, so what there is no room for is in a menu at its end.
//
// Held here: the tabs, then Hive, then More; what doesn't fit goes under More from the right and comes
// back; the page you are on is always named in the row; every place is in the row or under More, never
// in both and never lost; the menu closes on a choice, its X and Esc, and on nothing else.
//
// usage: node scripts/test-sweep-places-row.mjs     (the real screen: scripts/probe-board-share.mjs)
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let failed = 0;
const check = (name, ok, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.log("FAIL " + name + (more ? " — " + more : "")); }
};

// ── a page just big enough ──
let rowWidth = 1318;
const PAD = () => (rowWidth < 700 ? 50 : 0);
const GAP = () => (rowWidth < 700 ? 14 : 36);
const walk = (n, out = []) => { for (const c of n.children) { out.push(c); walk(c, out); } return out; };
function matches(n, sel) {
  return sel.split(",").some((s) => {
    s = s.trim();
    const m = /^([a-z]*)((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/i.exec(s);
    if (!m) throw new Error("selector " + s);
    if (m[1] && n.tagName !== m[1].toUpperCase()) return false;
    if (m[2] && !m[2].slice(1).split(".").every((c) => n.classList.contains(c))) return false;
    return [...m[3].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, k, v]) => k in n.attrs && (v === undefined || n.attrs[k] === v));
  });
}
function el(tag, text = "", attrs = {}) {
  const n = {
    tagName: tag.toUpperCase(), children: [], parentNode: null, attrs: { ...attrs }, own: text, on: {}, hidden: false, tabIndex: -1, style: {}, cls: new Set((attrs.class || "").split(" ").filter(Boolean)),
    get className() { return [...n.cls].join(" "); }, set className(v) { n.cls = new Set(v.split(" ").filter(Boolean)); },
    classList: { contains: (c) => n.cls.has(c), toggle: (c, on) => { if (on) n.cls.add(c); else n.cls.delete(c); } },
    get textContent() { return n.own + n.children.map((c) => c.textContent).join(""); }, set textContent(v) { n.children = []; n.own = String(v); },
    set innerHTML(_v) { /* the arrow */ },
    get firstChild() { return n.children[0] || null; }, get lastElementChild() { return n.children[n.children.length - 1] || null; },
    get isConnected() { return true; }, get offsetWidth() { return 320; }, get offsetHeight() { return 300; },
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = n; n.children.push(c); return c; },
    removeChild(c) { n.children = n.children.filter((x) => x !== c); c.parentNode = null; return c; },
    setAttribute(k, v) { n.attrs[k] = String(v); }, removeAttribute(k) { delete n.attrs[k]; }, getAttribute: (k) => n.attrs[k] ?? null,
    addEventListener(t, f) { (n.on[t] ||= []).push(f); }, click() { (n.on.click || []).forEach((f) => f({})); },
    contains: (o) => o === n || walk(n).includes(o),
    querySelectorAll: (s) => walk(n).filter((x) => matches(x, s)), querySelector: (s) => n.querySelectorAll(s)[0] ?? null,
    focus() { document.activeElement = n; }, getClientRects: () => [1],
    getBoundingClientRect() {
      if (n === row) return { left: 0, right: rowWidth, bottom: 400, top: 356 };
      let x = 0;
      for (const c of [...tabs.children, ...nav.children]) {
        if (c.hidden) continue;
        const letters = c.textContent.length * ("data-tight" in row.attrs ? 7 : 8);
        const w = (c === row.more && c.children[0].style.maxWidth ? Math.min(letters, parseFloat(c.children[0].style.maxWidth)) : letters) + (c === row.more ? 24 : 0);
        if (n.parentNode === c && c === row.more) return { left: x, right: x + w - 24, width: w - 24, bottom: 400, top: 356 };
        if (c === n) return { left: x, right: x + w, bottom: 400, top: 356 };
        x += w + GAP();
      }
      return { left: 0, right: 0, bottom: 0, top: 0 };
    },
  };
  return n;
}
const document = { activeElement: null, listeners: [], createElement: (t) => el(t), getElementById: () => row, body: null,
  addEventListener: (t, f) => document.listeners.push([t, f]), removeEventListener: (t, f) => { document.listeners = document.listeners.filter((l) => l[1] !== f); } };
document.body = el("body");

// The places as talk.html ships them, read from it: the test can't drift from the page.
const talk = read("public/buzzy/talk.html");
const row = el("div");
const tabs = row.appendChild(el("div", "", { class: "bz-tabs" }));
const nav = row.appendChild(el("nav", "", { class: "bz-places" }));
for (const m of talk.matchAll(/data-tab="([a-z]+)"[^>]*>([^<]+)</g)) tabs.appendChild(el("button", m[2], { "data-tab": m[1] }));
for (const m of talk.matchAll(/<a href="([^"]+)" data-place="([a-z]+)">([^<]+)</g)) nav.appendChild(el("a", m[3], { href: m[1], "data-place": m[2] }));
const everything = [...tabs.children, ...nav.children].map((n) => n.textContent);
const chosen = [];
for (const t of tabs.children) t.addEventListener("click", () => chosen.push(t.attrs["data-tab"]));

let resized;
const pageEvents = {};
const window = { innerWidth: 1366, innerHeight: 900, addEventListener: (t, f) => { (pageEvents[t] ||= []).push(f); }, removeEventListener() {}, ResizeObserver: class { constructor(f) { resized = f; } observe() {} } };
vm.runInNewContext(read("public/buzzy/places.js"), { window, document, ResizeObserver: window.ResizeObserver, requestAnimationFrame: (f) => f(), getComputedStyle: () => ({ paddingRight: PAD() + "px" }), Array, Math, parseFloat });
const more = nav.querySelector(".bz-places-more");
row.more = more;
const at = (w) => { rowWidth = w; window.innerWidth = w + 32; resized(); };
const seen = () => [...tabs.children, ...nav.children].filter((n) => !n.hidden).map((n) => n.textContent);
const light = (id) => { for (const n of [...tabs.children, ...nav.children]) if (n !== more) n.classList.toggle("on", (n.attrs["data-tab"] || n.attrs["data-place"]) === id); resized(); };
const menu = () => document.body.querySelector(".bz-more-menu-own");
const items = () => menu().querySelector(".bz-more-list").children;
const key = (k) => document.listeners.slice().forEach(([t, f]) => t === "keydown" && f({ key: k, preventDefault() {}, stopPropagation() {} }));

at(1318);
// Since 24 December 2026 Recipes is under More ("Where recipes is now, there should be the more button"); Hive is in
// the row once the Hive is.
const HIVE = everything.includes("Hive"), H = HIVE ? ["Hive"] : [];
check("a wide screen: the tabs to Experts, then Hive, then More where Recipes was", seen().join() === ["Inspiration", "History", "Scheduled", "Library", "Memory", "Experts", ...H, "More"].join(), seen().join());
const last = () => { const r = more.getBoundingClientRect(); return r.right <= rowWidth - PAD(); };
for (const w of [328, 358, 398, 700, 992, 1318]) {
  at(w);
  const vis = seen();
  check(`${w}px: one line, nothing past the edge`, last(), vis.join());
  check(`${w}px: Inspiration first, Hive and More last, Recipes under More`, vis[0] === "Inspiration" && vis.slice(-H.length - 1).join() === [...H, "More"].join() && !vis.includes("Recipes"), vis.join());
  more.click();
  const under = items().map((n) => n.textContent);
  check(`${w}px: every place is in the row or under More, once`, [...vis.slice(0, -1), ...under].sort().join() === [...everything].sort().join(), [...vis, "|", ...under].join());
  key("Escape");
}
at(328);
const small = seen().length;
at(1318);
check("they come back when there is room", seen().length > small);

// A 320px phone, with the agents' strip and the gear's column taken off.
at(250);
check("250px: smaller words before a place goes", (!HIVE || "data-tight" in row.attrs) && seen().join() === ["Inspiration", ...H, "More"].join() && last(), seen().join());
at(220);
check("220px: then Hive goes, and Inspiration stays", seen().join() === "Inspiration,More" && last(), seen().join());
if (HIVE) { light("hive"); check("on the Hive page, Hive stays", seen().join() === "Hive,More" && last(), seen().join()); }
light("capabilities");
at(170);
check("a name longer than the row is cut, never past the edge", seen().join() === "What BeeZilla can do" && last() && /^What BeeZilla can do, you are here/.test(more.attrs["aria-label"]), seen().join());
light("inspiration");
at(1318);
check("with room again nothing is small or cut", !("data-tight" in row.attrs) && !more.children[0].style.maxWidth);

at(358);
light("recipes");
check("on a page under More, the button carries its name and is lit", more.textContent === "Recipes" && more.classList.contains("on") && /you are here/.test(more.attrs["aria-label"]) && last(), seen().join());
light("capabilities");
check("also the longest name, still one line", more.textContent === "What BeeZilla can do" && last(), seen().join());
light("inspiration");
check("on a tab in sight, More is More again", more.textContent === "More" && !more.classList.contains("on"));

more.click();
check("it opens on the first choice", more.attrs["aria-expanded"] === "true" && document.activeElement === items()[0]);
key("ArrowDown");
check("the arrows move", document.activeElement === items()[1]);
check("no press on the page around it is listened to", !document.listeners.some(([t]) => t !== "keydown") && !Object.keys(pageEvents).some((t) => /click|pointer|mouse/.test(t)));
key("Escape");
check("Esc closes it and goes back to the button", !menu() && document.activeElement === more && more.attrs["aria-expanded"] === "false" && !document.listeners.length);
more.click();
menu().querySelector(".bz-more-x").click();
check("its X closes it", !menu());
more.click();
items().find((n) => n.textContent === "Recipes").click();
check("a tab chosen there opens as if pressed in the row, and the menu closes", chosen.join() === "recipes" && !menu(), chosen.join());
more.click();
const sketch = items().find((n) => n.textContent === "Sketch");
check("a page there is a real link", sketch.tagName === "A" && sketch.href === "/buzzy/sketch");
pageEvents["bz:page"].forEach((f) => f());
check("arriving on a page closes it", !menu());

// nav.js builds its links again after More: More goes back to the end.
nav.children = [more, ...nav.children.filter((n) => n !== more)];
resized();
check("More stays last when the links are built again", nav.lastElementChild === more);

const css = read("public/buzzy/places.css");
check("one line in the styles too", /\.bz-tabrow, \.bz-tabrow \.bz-tabs, \.bz-tabrow \.bz-places \{ flex-wrap: nowrap; \}/.test(css));
check("Talk loads both", talk.includes("/buzzy/places.css") && talk.indexOf("/buzzy/places.js") > talk.indexOf("/buzzy/browse.js"));

console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
