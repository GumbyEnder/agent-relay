// Guard: the privacy pop-up says what the server says, and Open always asks first.
// Owner, 2026-11-28: the tooltips are "BZilla looks for opportunities...", Lockdown "goes the
// extra mile", Open "shared with everyone so they can build on your work and send you back
// positive changes". Plain node, no dependencies; reads the sources as text.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(root, p), "utf8");
const js = read("public/buzzy/privacy.js");
const ts = read("src/lib/buzzy/openBoards.ts");
const talk = read("public/buzzy/talk.html");
const pilot = read("public/buzzy/pilot.js");

let failures = 0;
const check = (ok, what) => {
  if (!ok) {
    failures++;
    console.error("FAIL:", what);
  }
};

// Join the run of string literals (a + b + c) that starts right here, as written in the source.
function literal(src) {
  const parts = [];
  const re = /\s*(?:\+\s*)?("(?:[^"\\]|\\.)*")/y;
  let m;
  while ((m = re.exec(src))) parts.push(JSON.parse(m[1]));
  return parts.join("");
}
function after(text, marker) {
  const i = text.indexOf(marker);
  return i < 0 ? null : text.slice(i + marker.length);
}

const words = after(ts, "export const MODE_WORDS");
check(words !== null, "openBoards.ts exports MODE_WORDS");
for (const mode of ["advocate", "lockdown", "open"]) {
  const server = literal(after(words ?? "", `${mode}:`) ?? "");
  const page = literal(after(after(js, `${mode}: {`) ?? "", "desc:") ?? "");
  check(server.length > 20, `MODE_WORDS.${mode} was read (${server.length} chars)`);
  check(page === server, `privacy.js ${mode} desc equals MODE_WORDS.${mode}\n  page:   ${page}\n  server: ${server}`);
  check(new RegExp(`role="radio" data-mode="${mode}"`).test(talk), `talk.html has the ${mode} radio`);
}
check(/long: "Open",/.test(js), 'Open\'s long label is "Open"');
check(!/Open to the world/.test(js), 'privacy.js no longer says "Open to the world"');
check(/var fallback = "advocate"/.test(js), "the page's default is Advocate");

// Each radio carries its sentence as a hover tooltip and as its accessible name.
check(/r\.title = MODES\[rm\]\.desc/.test(js), "each radio's title is its mode's sentence");
check(/setAttribute\("aria-label", MODES\[rm\]\.label \+ ": " \+ MODES\[rm\]\.desc\)/.test(js), 'each radio\'s aria-label is "<Mode>: <sentence>"');

// The confirm panel exists, starts hidden, and `confirm: true` is sent from the Yes path only.
for (const id of ["privacyConfirm", "privacyConfirmText", "privacyYes", "privacyNo"]) check(talk.includes(`id="${id}"`), `talk.html has #${id}`);
check(/class="pp-confirm hidden" id="privacyConfirm"/.test(talk), "the confirm panel starts hidden");
const sends = js.match(/confirm: true/g) || [];
check(sends.length === 1, `privacy.js sends "confirm: true" in exactly one place (found ${sends.length})`);
const yesFn = after(js, "function yes() {") ?? "";
const yesBody = yesFn.slice(0, yesFn.indexOf("function notNow"));
check(yesBody.includes("confirm: true"), "that one place is the Yes handler");
check(/yesBtn\.addEventListener\("click", yes\)/.test(js), "the Yes button runs yes()");
check(!/noBtn\.addEventListener\("click", yes\)/.test(js), "Not now never runs yes()");
const setFn = after(js, "function set(mode) {") ?? "";
check(/if \(mode === "open"\) \{ showConfirm\(\); return; \}/.test(setFn.slice(0, 400)), "choosing Open shows the confirm panel instead of switching");
check(/res\.ok\) \{\s*hideConfirm\(\);\s*owe\(false\);\s*apply\("open"\)/.test(yesBody), "Open is applied only after the server says yes");

// Lockdown's sentence says what still goes out, and not only what is off.
const locked = literal(after(words ?? "", "lockdown:") ?? "");
for (const [part, what] of [
  ["no web lookups, and no music, picture or 3D makers", "what is off"],
  ["nothing goes to the Hive", "the Hive"],
  ["the app sends none of your work up to your cloud account", "the push from the app"],
  ["your messages still reach the AI provider that answers you", "the AI that answers"],
  ["any voice goes through BeeZilla's speech AI", "speech"],
  ["with your own AI key, yours, or it is off", "speech with an own key"],
  ["On the website, your work is already in your cloud account", "the website"],
]) check(locked.includes(part), `Lockdown's sentence names ${what}`);
check(locked.length <= 440, `Lockdown's sentence still fits the pop-up on a phone (${locked.length} characters)`);

// Lockdown that did not reach the account says so and keeps trying: privacy.js itself, run with
// stand-ins for the page, the network and the clock.
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const NOT_SAVED = /this browser only so far/;
async function page({ store = {}, answers }) {
  const el = (attrs = {}) => {
    const heard = {}, classes = new Set(["hidden"]);
    return {
      attrs, textContent: "", innerHTML: "", querySelector: () => null, querySelectorAll: () => [], focus() {},
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
      getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; },
      addEventListener: (type, fn) => { heard[type] = fn; }, click: () => heard.click(),
    };
  };
  const radios = ["advocate", "lockdown", "open"].map((m) => el({ "data-mode": m }));
  const ids = { privacyBtn: el(), privacyPop: el(), privacyDesc: el() };
  ids.privacyPop.querySelectorAll = () => radios;
  const timers = [], sent = [];
  runInContext(js, createContext({
    window: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {},
    document: { getElementById: (id) => ids[id] ?? null, addEventListener() {} },
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); },
    fetch: async (_url, init) => {
      const mode = init.method === "PUT" ? JSON.parse(init.body).mode : null;
      sent.push(mode ?? "GET");
      const status = answers(mode, sent.length);
      if (!status) throw new Error("offline");
      return { ok: status === 200, status, json: async () => ({ ok: true, saved: true, mode: "advocate" }) };
    },
  }));
  await tick();
  return {
    store, sent, timers, says: () => ids.privacyDesc.textContent,
    pick: async (m) => { radios.find((r) => r.attrs["data-mode"] === m).click(); await tick(); },
    later: async () => { for (const t of timers.splice(0)) t.fn(); await tick(); },
  };
}
{
  let up = false;
  const p = await page({ answers: (mode) => (mode && !up ? 0 : 200) });
  await p.pick("lockdown");
  check(NOT_SAVED.test(p.says()) && p.says().includes(locked), `unsaved Lockdown says it is on in this browser only so far (${p.says().slice(0, 90)})`);
  await p.later();
  check(p.sent.filter((s) => s === "lockdown").length === 2 && NOT_SAVED.test(p.says()), "it is tried again, and still says so while it fails");
  up = true;
  await p.later();
  check(p.says() === locked && p.timers.length === 0, "once the account has it, the plain sentence is back and the trying ends");
  const next = await page({ store: p.store, answers: () => 200 });
  check(next.store["bz.privacy"] === "advocate" && next.sent.join() === "GET", "after that the account decides again");
}
{
  const p = await page({ answers: (mode) => (mode ? 0 : 200) });
  await p.pick("lockdown");
  const left = { ...p.store };
  const q = await page({ store: p.store, answers: () => 200 });
  await q.later();
  check(q.store["bz.privacy"] === "lockdown" && q.sent.join() === "GET,lockdown", `the next page keeps an unsaved Lockdown and saves it (${q.sent})`);
  const r = await page({ store: left, answers: (mode) => (mode ? 503 : 200) });
  await r.later();
  await r.pick("advocate");
  await r.later();
  check(r.sent.filter((s) => s === "lockdown").length === 1 && r.store["bz.privacy"] === "advocate", `another choice ends the trying (${r.sent})`);
}
{
  // The retry was on its way when they chose Advocate, and landed after it.
  let p = null, during = null;
  p = await page({ answers: (mode, n) => { if (mode === "lockdown" && n === 3) { during?.(); return 200; } return mode === "lockdown" ? 0 : 200; } });
  await p.pick("lockdown");
  during = () => { p.store["bz.privacy"] = "advocate"; };
  await p.later();
  check(p.sent.at(-1) === "advocate", `a late Lockdown does not stand against a newer choice (${p.sent})`);
}

// The pilot leaves the question on screen after choosing Open.
const pv = after(pilot, 'case "privacy":') ?? "";
const pvBody = pv.slice(0, pv.indexOf('case "history"'));
check(/v !== "open"/.test(pvBody) && /#privacyClose/.test(pvBody), 'pilot.js closes the pop-up after every mode except "open"');
check(!/\{ sel: "#privacyClose"[^}]*\},\s*\]/.test(pvBody), "pilot.js has no unconditional final Close click");

if (failures) {
  console.error(`privacy words: ${failures} check(s) failed`);
  process.exit(1);
}
console.log("privacy words: all checks passed");
