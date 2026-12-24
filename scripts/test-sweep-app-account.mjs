// node scripts/test-sweep-app-account.mjs
// The account inside the BeeZilla app. It has one owner, always signed in, so "Log out" and "Sign
// in" are about the BeeZilla account the app is connected to, through its bridge (desktop/preload.cjs,
// linux/gateway/bridge.js), never the website's session. Runs the page's own code against a small
// page; the whole pages in a real browser are scripts/probe-app-pages.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url), "utf8");
const nav = read("nav.js"), talk = read("talk.html");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** One function of the page, by name, with whatever it reaches for. */
function lift(source, name, world) {
  const at = source.search(new RegExp(`^ {4}(?:async )?function ${name}\\(`, "m"));
  assert.ok(at > 0, name);
  const code = source.slice(at, source.indexOf("\n    }\n", at) + 6);
  return vm.runInNewContext(code + "\n" + name, world);
}

// ── nav.js, booted on a page of nothing ──
function boot(bridge, user) {
  const calls = [];
  class El extends EventTarget {
    kids = []; attrs = {}; style = {}; className = ""; own = ""; hidden = false; named = new Map();
    classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    set textContent(v) { this.own = v; } get textContent() { return this.own; }
    set innerHTML(v) { this.html = v; this.kids = []; } get innerHTML() { return this.html || ""; }
    setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k] ?? null; } removeAttribute(k) { delete this.attrs[k]; }
    appendChild(c) { this.kids.push(c); if (c.id) ids.set(c.id, c); return c; }
    insertBefore(c) { return this.appendChild(c); } remove() {} contains(n) { return n === this || this.kids.some((k) => k.contains(n)); }
    closest() { return null; } querySelectorAll() { return []; } focus() {}
    querySelector(sel) {
      if (sel === ".account-menu") return this.kids.find((k) => /account-menu/.test(k.className)) ?? null;
      if (!this.named.has(sel)) this.named.set(sel, new El());
      return this.named.get(sel);
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    click() { this.dispatchEvent(new Event("click", { cancelable: true })); }
  }
  const ids = new Map([["bzChrome", new El()], ["bzNav", new El()]]);
  const document = Object.assign(new EventTarget(), {
    readyState: "loading", body: new El(), head: new El(), documentElement: new El(), activeElement: null,
    createElement: () => new El(), getElementById: (id) => ids.get(id) ?? null, querySelector: () => null, querySelectorAll: () => [],
  });
  const store = new Map([["bz_identity", JSON.stringify(user)]]);
  const location = { pathname: "/buzzy/talk", href: "/buzzy/talk" };
  const window = Object.assign(new EventTarget(), {
    BeeZillaShell: {}, innerHeight: 800, innerWidth: 1200, location, alert: (m) => calls.push("alert " + m),
    getComputedStyle: () => ({ bottom: "78px" }), matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
  });
  if (bridge) window.beezilla = bridge(calls);
  const world = {
    window, document, location, setInterval() {}, setTimeout, clearTimeout, console, localStorage: window.localStorage,
    fetch: async (url, o) => {
      calls.push((o?.method || "GET") + " " + url);
      return { ok: true, status: 200, json: async () => (url === "/api/auth/get-session" ? { user } : {}) };
    },
  };
  vm.runInNewContext(nav, world);
  return { window, document, ids, calls, location, El };
}
const bridge = (over = {}) => (calls) => ({
  account: {
    signin: async () => { calls.push("signin"); return over.signin ?? { ok: true, data: { ok: true } }; },
    signout: async () => { calls.push("signout"); return over.signout ?? { ok: true, data: { ok: true } }; },
    refresh: async () => ({ ok: false }),
  },
  ...over.more,
});
const places = (page) => Array.from(page.window.BeeZillaChrome.links, (l) => l.id);
async function gear(page) {
  page.document.dispatchEvent(new Event("DOMContentLoaded"));
  page.ids.get("bzGear").click();
  await settle();
  const panel = page.ids.get("bzSettings");
  return { panel, button: panel.querySelector('[data-bzs="signout"]') };
}

{
  const page = boot(bridge(), { name: "Owner", email: "owner@beezilla.local" });
  assert.ok(!places(page).includes("download"), "the installer isn't a place inside the app");
  assert.ok(places(page).includes("planner"));
  const { panel, button } = await gear(page);
  assert.match(panel.innerHTML, /href="\/buzzy\/settings\.html" target="_blank"/, "the gear leads to the app's own Settings");
  assert.equal(button.textContent, "Connect account");
  assert.equal(panel.querySelector(".bzs-email").textContent, "Not connected to a BeeZilla account", "a made-up address is never shown as theirs");
  button.click();
  await settle();
  assert.ok(page.calls.includes("signin"));
  assert.ok(!page.calls.some((c) => c.includes("sign-out")) && !page.calls.includes("signout"));
}
{
  const page = boot(bridge(), { name: "Bee", email: "bee@example.com" });
  const { button } = await gear(page);
  assert.equal(button.textContent, "Log out");
  button.click();
  await settle();
  assert.ok(page.calls.includes("signout"), "logging out lets go of the connected account");
  assert.ok(!page.calls.some((c) => c.includes("sign-out")), "the website's sign-out has nothing to end here");
  assert.equal(page.location.href, "/buzzy/");
}
{
  const page = boot(bridge({ signout: { ok: false, error: "no" } }), { name: "Bee", email: "bee@example.com" });
  const { button } = await gear(page);
  button.click();
  await settle();
  assert.ok(page.calls.some((c) => c.startsWith("alert Could not log out")));
  assert.equal(page.location.href, "/buzzy/talk", "a failed log out leaves them where they are");
}
{
  const page = boot(null, { name: "Bee", email: "bee@example.com" });
  assert.ok(places(page).includes("download"), "the website keeps Download");
  const { panel, button } = await gear(page);
  assert.doesNotMatch(panel.innerHTML, /settings\.html/, "the website has no app settings");
  assert.equal(button.textContent, "Log out");
  button.click();
  await settle();
  assert.ok(page.calls.includes("POST /api/auth/sign-out"));
}
console.log("✓ the gear: connect, log out and App settings in the app; the website as before");

// ── Talk: the sign-in the app's AI runs on ──
{
  const renew = (app) => lift(talk, "renewAppSignIn", { window: { beezilla: app } })();
  const answer = (d) => async () => ({ ok: true, data: d });
  const never = async () => { throw new Error("not asked for"); };
  assert.equal(await renew(undefined), false);
  assert.equal(await renew({ account: { refresh: answer({ ok: true }), signin: never } }), true, "renewed without a word");
  assert.equal(await renew({ account: { refresh: answer({ ok: false, needsSignIn: true }), signin: answer({ ok: true }) } }), true);
  assert.equal(await renew({ account: { refresh: answer({ ok: false, needsSignIn: true }), signin: answer({ ok: false, cancelled: true }) } }), false);
  let asked = false;
  assert.equal(await renew({ account: { refresh: answer({ ok: false, unreachable: true }), signin: async () => { asked = true; } } }), false);
  assert.equal(asked, false, "a network that is down opens no sign-in window");
  assert.equal(await renew({ server: true, account: { refresh: answer({ ok: false, needsSignIn: true }), signin: never } }), false, "no tab opens by itself on your own server");
  assert.equal(await renew({ account: { refresh: never } }), false);
}
assert.match(talk, /data\.code === "managed_expired" && window\.beezilla[\s\S]{0,120}await renewAppSignIn\(\)[\s\S]{0,60}data = await sendTurn\(\)/);

// ── Talk: the app's window has a recogniser with no service behind it ──
{
  const has = (beezilla) => lift(talk, "srBuiltIn", { window: { beezilla, webkitSpeechRecognition() {} } })();
  assert.deepEqual([has(undefined), has({}), has({ server: true })], [true, false, true]);
  const level = (beezilla) => vm.runInNewContext(talk.match(/var REC_SPEECH_RMS = (.*);/)[1], { window: { beezilla } });
  assert.deepEqual([level(undefined), level({})], [0.02, 0.008]);
}
console.log("✓ Talk in the app: renews its sign-in once, and records instead of the browser's recogniser");
