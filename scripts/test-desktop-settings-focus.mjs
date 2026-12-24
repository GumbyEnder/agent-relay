// node --test scripts/test-desktop-settings-focus.mjs
// Boot the real shared navigation against a synthetic Talk page. No account or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const nav = readFileSync(new URL("../public/buzzy/nav.js", import.meta.url), "utf8");
const pages = readFileSync(new URL("../src/lib/buzzy/pages.nitro.ts", import.meta.url), "utf8");

function openSettings() {
  const document = new EventTarget();
  const ids = new Map();
  class Element extends EventTarget {
    children = new Set();
    selectors = new Map();
    attributes = {};
    classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    style = {};
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    appendChild(child) { this.children.add(child); if (child.id) ids.set(child.id, child); }
    insertBefore(child) { this.appendChild(child); } // where it stands among the others is not looked at here
    contains(node) { return node === this || [...this.children].some(c => c.contains(node)); }
    closest() { return null; }
    querySelectorAll() { return []; }
    querySelector(name) {
      if (!this.selectors.has(name)) {
        const child = new Element();
        this.appendChild(child);
        this.selectors.set(name, child);
      }
      return this.selectors.get(name);
    }
    focus() { document.activeElement = this; }
    click() { this.dispatchEvent(new Event("click")); }
  }
  Object.assign(document, {
    readyState: "loading", body: new Element(), head: new Element(), documentElement: new Element(),
    createElement: () => new Element(), getElementById: id => ids.get(id), querySelector: () => null,
  });
  // The shared header survives a page switch. Boot still mounts the Settings gear.
  for (const id of ["bzChrome", "bzNav", "chatInput"]) ids.set(id, new Element());
  const window = Object.assign(new EventTarget(), {
    BeeZillaShell: {}, innerHeight: 800, getComputedStyle: () => ({ bottom: "78px" }), matchMedia: () => ({ matches: false, addEventListener() {} }),
  });
  const requests = [];
  runInNewContext(nav, {
    window, document, location: { pathname: "/buzzy/talk" }, setInterval() {}, clearTimeout,
    fetch: async url => { requests.push(url); return { status: 401 }; },
  });
  document.dispatchEvent(new Event("DOMContentLoaded"));
  const gear = ids.get("bzGear"), panel = ids.get("bzSettings");
  gear.click();
  const close = panel.querySelector(".bzs-close");
  assert.equal(panel.hidden, false);
  assert.equal(gear.attributes["aria-expanded"], "true");
  assert.equal(document.activeElement, close);
  assert.deepEqual(requests, ["/api/auth/get-session"]);
  return {
    document, gear, panel, close, field: ids.get("chatInput"),
    escape(consumed = false) {
      const e = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
      if (consumed) e.preventDefault();
      document.dispatchEvent(e);
      return e.defaultPrevented;
    },
  };
}

test("Escape closes Settings without stealing keyboard focus from Talk", () => {
  assert.match(pages, /<script src="\/buzzy\/nav.js" defer>/);
  const f = openSettings();
  f.field.focus(); // Tab navigation does not trigger a click outside the dock.
  f.escape();
  assert.equal(f.panel.hidden, true);
  assert.equal(f.gear.attributes["aria-expanded"], "false");
  assert.ok(f.document.activeElement === f.field, "the Talk field should retain focus");
  assert.equal(f.escape(), false, "closed Settings must not claim Escape");
});

test("an Escape already handled by another control leaves Settings alone", () => {
  const f = openSettings();
  f.field.focus();
  f.escape(true);
  assert.equal(f.panel.hidden, false);
  assert.ok(f.document.activeElement === f.field);
  f.close.click();
  assert.ok(f.document.activeElement === f.gear);
});

test("Escape from the dock or from the body closes the panel and restores the gear", () => {
  for (const fromBody of [false, true]) {
    const f = openSettings();
    if (fromBody) f.document.body.focus();
    assert.equal(f.escape(), true);
    assert.equal(f.panel.hidden, true);
    assert.ok(f.document.activeElement === f.gear);
  }
});
