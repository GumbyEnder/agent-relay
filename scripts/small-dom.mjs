/* eslint-disable @typescript-eslint/no-this-alias -- a stand-in for the DOM: a node keeps itself for the getters of the objects it hands out */
/**
 * A page small enough to read: just the parts of the DOM that BeeZilla's own scripts use, and a clock a test
 * can turn. It draws nothing, so it can't say how something looks (that is what the probe-*.mjs browser
 * checks are for); it says what a script does when a person presses, types or waits, in milliseconds and
 * without a browser. Used by test-sweep-ask-bar.mjs and test-sweep-privacy-page.mjs.
 *
 *   const w = smallPage(html, { fetch, url });  w.run(source);  await w.pass(90_000);  w.press(node);
 */
import vm from "node:vm";

const VOID = new Set(["img", "input", "br", "hr", "link", "meta", "source", "path"]);
const unescape = (s) => s.replace(/&(amp|lt|gt|quot|times|nbsp);/g, (_, n) => ({ amp: "&", lt: "<", gt: ">", quot: '"', times: "×", nbsp: " " })[n]);

class Listeners {
  #all = [];
  addEventListener(type, run, opts) {
    const capture = opts === true || !!opts?.capture;
    if (!this.#all.some((l) => l.type === type && l.run === run && l.capture === capture)) this.#all.push({ type, run, capture, once: !!opts?.once });
  }
  removeEventListener(type, run, opts) {
    const capture = opts === true || !!opts?.capture;
    this.#all = this.#all.filter((l) => !(l.type === type && l.run === run && l.capture === capture));
  }
  hear(e, capture) {
    for (const l of [...this.#all]) {
      if (l.type !== e.type || (capture !== null && l.capture !== capture)) continue;
      if (l.once) this.removeEventListener(l.type, l.run, l.capture);
      e.currentTarget = this;
      l.run.call(this, e);
    }
  }
}
class Ev {
  constructor(type, o = {}) { Object.assign(this, { button: 0, bubbles: true }, o); this.type = type; this.defaultPrevented = false; this.stopped = false; }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
}
class CustomEv extends Ev { constructor(type, o = {}) { super(type, o); this.detail = o.detail ?? null; this.bubbles = !!o.bubbles; } }

class Text { constructor(t) { this.data = t; this.parentNode = null; } get textContent() { return this.data; } }

/** One compound of a selector ("a.btn[href]:not(.x)") against one element. */
function fits(n, part) {
  let rest = part;
  while (rest) {
    let m;
    if ((m = /^:not\(([^)]*)\)/.exec(rest))) { if (fits(n, m[1])) return false; }
    else if ((m = /^#([\w-]+)/.exec(rest))) { if (n.id !== m[1]) return false; }
    else if ((m = /^\.([\w-]+)/.exec(rest))) { if (!n.classList.contains(m[1])) return false; }
    else if ((m = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) { if (!n.hasAttribute(m[1]) || (m[2] !== undefined && n.getAttribute(m[1]) !== m[2])) return false; }
    else if ((m = /^:hover/.exec(rest))) { return !!n.hovered; }
    else if ((m = /^(\*|[\w-]+)/.exec(rest))) { if (m[1] !== "*" && n.tagName !== m[1].toUpperCase()) return false; }
    else throw new Error("small-dom doesn't know the selector " + part);
    rest = rest.slice(m[0].length);
  }
  return true;
}
function matches(n, selector) {
  return selector.split(/,(?![^(]*\))/).some((one) => {
    const parts = one.trim().split(/\s+/);
    if (!fits(n, parts.at(-1))) return false;
    let up = n.parentNode;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      if (parts[i] === ">") { i -= 1; if (!(up?.classList && fits(up, parts[i]))) return false; up = up.parentNode; continue; }
      while (up?.classList && !fits(up, parts[i])) up = up.parentNode;
      if (!up?.classList) return false;
      up = up.parentNode;
    }
    return true;
  });
}

class Element extends Listeners {
  constructor(tag, doc) {
    super();
    Object.assign(this, { tagName: tag.toUpperCase(), doc, childNodes: [], parentNode: null, attrs: new Map(), hovered: false, onfinish: null });
    const vars = {};
    this.style = { setProperty: (k, v) => { vars[k] = v; }, removeProperty: (k) => { delete vars[k]; }, getPropertyValue: (k) => vars[k] ?? "" };
    const el = this;
    const names = () => (el.attrs.get("class") ?? "").split(/\s+/).filter(Boolean);
    const put = (list) => el.attrs.set("class", list.join(" "));
    this.classList = {
      contains: (c) => names().includes(c), add: (...c) => put([...new Set([...names(), ...c])]), remove: (...c) => put(names().filter((x) => !c.includes(x))),
      toggle(c, on = !names().includes(c)) { if (on) this.add(c); else this.remove(c); return on; },
    };
  }
  get id() { return this.attrs.get("id") ?? ""; } set id(v) { this.attrs.set("id", String(v)); }
  get className() { return this.attrs.get("class") ?? ""; } set className(v) { this.attrs.set("class", v); }
  get hidden() { return this.attrs.has("hidden"); } set hidden(v) { this.toggleAttribute("hidden", !!v); }
  get disabled() { return this.attrs.has("disabled"); } set disabled(v) { this.toggleAttribute("disabled", !!v); }
  get tabIndex() { return this.attrs.has("tabindex") ? Number(this.attrs.get("tabindex")) : 0; } set tabIndex(v) { this.attrs.set("tabindex", String(v)); }
  get type() { return this.attrs.get("type") ?? (this.tagName === "BUTTON" ? "submit" : this.tagName === "INPUT" ? "text" : this.tagName === "TEXTAREA" ? "textarea" : ""); } set type(v) { this.attrs.set("type", v); }
  get value() { return this.val ?? this.attrs.get("value") ?? ""; } set value(v) { this.val = String(v); }
  get href() { return this.attrs.get("href") ?? ""; } set href(v) { this.attrs.set("href", v); }
  get src() { return this.attrs.get("src") ?? ""; } set src(v) { this.attrs.set("src", v); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  toggleAttribute(k, on = !this.attrs.has(k)) { if (on) this.attrs.set(k, ""); else this.attrs.delete(k); }
  get children() { return this.childNodes.filter((n) => n instanceof Element); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  #beside(by) { const all = this.parentNode?.children ?? []; return all[all.indexOf(this) + by] ?? null; }
  get nextElementSibling() { return this.#beside(1); }
  get previousElementSibling() { return this.#beside(-1); }
  get isConnected() { for (let n = this; n; n = n.parentNode) if (n === this.doc.documentElement) return true; return false; }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(t) { for (const n of [...this.childNodes]) this.removeChild(n); if (String(t)) this.appendChild(new Text(String(t))); }
  set innerHTML(html) { this.textContent = ""; parse(html, this, this.doc); }
  appendChild(n) { return this.insertBefore(n, null); }
  insertBefore(n, before) {
    if (n.parentNode) n.parentNode.childNodes = n.parentNode.childNodes.filter((x) => x !== n);
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, n);
    n.parentNode = this;
    return n;
  }
  removeChild(n) {
    // As in a browser: what had the keyboard and leaves the page gives it back to the page.
    if (n instanceof Element && n.contains(this.doc.activeElement)) this.doc.activeElement = this.doc.body;
    this.childNodes = this.childNodes.filter((x) => x !== n);
    n.parentNode = null;
    return n;
  }
  remove() { this.parentNode?.removeChild(this); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  matches(s) { return matches(this, s); }
  closest(s) { for (let n = this; n?.classList; n = n.parentNode) if (matches(n, s)) return n; return null; }
  querySelectorAll(s) { const out = []; (function walk(n) { for (const c of n.children) { if (matches(c, s)) out.push(c); walk(c); } })(this); return out; }
  querySelector(s) { return this.querySelectorAll(s)[0] ?? null; }
  /** Shown: in the document, and nothing around it hidden. Good enough for "is there a box open". */
  getClientRects() { for (let n = this; n?.classList; n = n.parentNode) if (n.hidden || n.classList.contains("hidden")) return []; return this.isConnected ? [{}] : []; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 50, width: 100, height: this.getClientRects().length ? 50 : 0 }; }
  get offsetHeight() { return this.getBoundingClientRect().height; }
  scrollIntoView() { this.doc.scrolledTo = this; }
  focus() {
    if (this.disabled || !this.getClientRects().length || this.doc.activeElement === this) return;
    const from = this.doc.activeElement;
    this.doc.activeElement = this;
    this.dispatchEvent(new Ev("focusin", { relatedTarget: from === this.doc.body ? null : from }));
  }
  blur() { this.doc.activeElement = this.doc.body; }
  dispatchEvent(e) {
    e.target = this;
    const up = [];
    for (let n = this; n; n = n.parentNode) up.push(n);
    up.push(this.doc, this.doc.window);
    for (const n of [...up].reverse()) { if (e.stopped) return !e.defaultPrevented; n.hear?.(e, true); }
    for (const n of e.bubbles ? up : [this]) { if (e.stopped) break; n.hear?.(e, false); }
    return !e.defaultPrevented;
  }
}

function parse(html, into, doc) {
  let at = into;
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[\w:-]+(?:\s*=\s*"[^"]*")?)*)\s*(\/?)>|([^<]+)/gi;
  const bare = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  for (const m of bare.matchAll(re)) {
    if (m[1]) { for (let n = at; n && n !== into; n = n.parentNode) if (n.tagName === m[1].toUpperCase()) { at = n.parentNode; break; } }
    else if (m[2]) {
      const el = new Element(m[2], doc);
      for (const a of m[3].matchAll(/([\w:-]+)(?:\s*=\s*"([^"]*)")?/g)) el.attrs.set(a[1], unescape(a[2] ?? ""));
      at.appendChild(el);
      if (!m[4] && !VOID.has(m[2].toLowerCase())) at = el;
    } else if (m[5]?.trim()) at.appendChild(new Text(unescape(m[5]).replace(/\s+/g, " ")));
  }
}

/** `html` is what is in <body>. `fetch(path, options)` gives { status, body }. */
export function smallPage(html, { fetch, url = "https://bz.test/buzzy/library", now = Date.UTC(2026, 11, 24, 9) } = {}) {
  const doc = new Listeners();
  const win = new Listeners();
  doc.window = win;
  doc.documentElement = new Element("html", doc);
  doc.head = doc.documentElement.appendChild(new Element("head", doc));
  doc.body = doc.documentElement.appendChild(new Element("body", doc));
  Object.assign(doc, {
    activeElement: doc.body, hidden: false,
    createElement: (t) => new Element(t, doc), createTextNode: (t) => new Text(t),
    querySelector: (s) => doc.documentElement.querySelector(s), querySelectorAll: (s) => doc.documentElement.querySelectorAll(s),
    getElementById: (id) => doc.documentElement.querySelector("#" + id),
  });
  parse(html, doc.body, doc);

  // The clock: nothing happens by itself, pass(ms) lets time go by.
  let clock = now, ids = 0;
  let waiting = [];
  const settle = async () => { for (let i = 0; i < 40; i += 1) await null; await new Promise((r) => setImmediate(r)); };
  const pass = async (ms) => {
    const until = clock + ms;
    await settle();
    for (;;) {
      const next = waiting.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      waiting = waiting.filter((t) => t !== next);
      clock = Math.max(clock, next.at);
      next.run();
      await settle();
    }
    clock = until;
  };
  class Clock extends Date { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } }
  const kept = new Map();
  const at = new URL(url);
  const calls = [];
  Object.assign(win, {
    window: win, document: doc, location: at, scrollY: 0, console, URLSearchParams, encodeURIComponent, Date: Clock, Element,
    scrollTo: (_x, y) => { win.scrollY = y; }, matchMedia: () => ({ matches: false }), getComputedStyle: () => ({ visibility: "visible" }),
    history: { state: null, replaceState: (_s, _t, to) => { at.href = new URL(to, at).href; } }, navigator: {},
    setTimeout: (run, ms = 0) => { waiting.push({ id: ++ids, at: clock + ms, run }); return ids; },
    clearTimeout: (id) => { waiting = waiting.filter((t) => t.id !== id); },
    localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) },
    CustomEvent: CustomEv, Event: Ev,
    Option: function (text, value) { const o = new Element("option", doc); o.textContent = text; o.setAttribute("value", value); return o; },
    dispatchEvent: (e) => { e.target = win; win.hear(e, null); return true; },
    fetch: async (path, o = {}) => {
      const call = { method: o.method ?? "GET", path, body: o.body ? JSON.parse(o.body) : null };
      calls.push(call);
      const r = await fetch(call);
      return { ok: r.status < 400, status: r.status, json: async () => structuredClone(r.body) };
    },
  });
  // Called as window.addEventListener in the page, "this" is the page's own global, not this object.
  for (const m of ["addEventListener", "removeEventListener", "hear"]) win[m] = win[m].bind(win);
  vm.createContext(win);
  const key = (name, node = doc.activeElement) => node.dispatchEvent(new Ev("keydown", { key: name }));
  return {
    win, doc, calls, pass,
    run: (source, filename) => vm.runInContext(source, win, { filename }),
    $: (s) => doc.querySelector(s), $$: (s) => doc.querySelectorAll(s),
    key,
    /** A real press: the pointer goes down and up, the keyboard goes there, then the click. */
    press(node) {
      if (!node) throw new Error("nothing to press");
      node.dispatchEvent(new Ev("pointerdown"));
      if (/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(node.tagName)) node.focus();
      node.dispatchEvent(new Ev("pointerup"));
      if (node.disabled) return false;
      const e = new Ev("click");
      node.dispatchEvent(e);
      if (!e.defaultPrevented && node.tagName === "BUTTON" && node.type === "submit") node.closest("form")?.dispatchEvent(new Ev("submit"));
      return e.defaultPrevented;
    },
    set(node, value) { node.focus(); node.value = value; node.dispatchEvent(new Ev("input")); node.dispatchEvent(new Ev("change")); },
  };
}

let failed = 0;
export function check(what, ok, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : "\n     " + (typeof detail === "string" ? detail : JSON.stringify(detail))}`);
}
export function finish() {
  console.log(failed ? `\n${failed} failed` : "\nall ok");
  process.exit(failed ? 1 : 0);
}
