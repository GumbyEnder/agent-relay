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
const nav = read("public/buzzy/nav.js");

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
check(/label: "Open",/.test(js), 'Open\'s label is "Open"');
check(!/Open to the world/.test(js), 'privacy.js no longer says "Open to the world"');
check(/var fallback = "advocate"/.test(js), "the page's default is Advocate");

// Each radio carries its sentence as a hover tooltip and as its accessible name.
check(/r\.title = MODES\[rm\]\.desc/.test(js), "each radio's title is its mode's sentence");
check(/setAttribute\("aria-label", MODES\[rm\]\.label \+ ": " \+ MODES\[rm\]\.desc\)/.test(js), 'each radio\'s aria-label is "<Mode>: <sentence>"');

// The confirm panel exists, starts hidden, and `confirm: true` is sent from the Yes path only.
for (const id of ["privacyConfirm", "privacyConfirmText", "privacyYes", "privacyNo"]) check(talk.includes(`id="${id}"`), `talk.html has #${id}`);
check(/class="pp-confirm hidden" id="privacyConfirm"/.test(talk), "the confirm panel starts hidden");
const yeses = js.match(/choose\("open"/g) || [];
check(yeses.length === 1, `privacy.js chooses Open for the account in exactly one place (found ${yeses.length})`);
const yesFn = after(js, "function yes() {") ?? "";
const yesBody = yesFn.slice(0, yesFn.indexOf("function notNow"));
check(yesBody.includes('api.choose("open", true)'), "that one place is the Yes handler");
check(/yesBtn\.addEventListener\("click", yes\)/.test(js), "the Yes button runs yes()");
check((js.match(/addEventListener\("[^"]+", yes\)/g) || []).length === 1 && !/[^n] yes\(\)/.test(js), "nothing else runs yes()");
check(/noBtn\.addEventListener\("click", notNow\)/.test(js), "Not now runs notNow()");
const setFn = after(js, "function set(mode) {") ?? "";
check(/if \(mode === "open"\) \{ showConfirm\(\); return; \}/.test(setFn.slice(0, 520)), "choosing Open shows the confirm panel instead of switching");

// What privacy.js will do with it: Open needs the yes, `confirm` leaves only with one, and the page
// says Open only once the account does.
const chooseApi = after(js, "choose: function (mode, yes) {") ?? "";
check(/if \(mode === "open" && yes !== true\) \{\s*return Promise\.resolve\(\{ ok: false, status: 409, confirmNeeded: true/.test(chooseApi.slice(0, 400)), "without a yes, Open is refused before anything is sent");
const confirms = (js.match(/[{,] confirm: (?!j\b|confirmSaid)/g) || []).length;
check(confirms === 1 && /save\(yes === true \? \{ mode: mode, confirm: yes \} : \{ mode: mode \}\)/.test(chooseApi), `"confirm" is sent from one place, only with a yes (found ${confirms})`);
check(/if \(res\.ok\) \{[^}]*owe\(false\);[^}]*apply\(mode\); \}/.test(chooseApi), "Open is applied only after the server says yes, and an unsaved Lockdown is not owed any more");
const pickFn = after(js, "function pick(mode) {") ?? "";
check(/if \(!MODES\[mode\] \|\| mode === "open"\) return/.test(pickFn.slice(0, 120)), "pick() never takes Open");
check(/was === "open"\) \{ owe\(false\); apply\("open"\); res\.stillOpen = true; \}/.test(pickFn), "leaving Open that did not save shows Open again");
check(/your boards are still shared\. Please try again\./.test(js) && /Saved in this browser only/.test(js), "and the pop-up says so, or that it is saved in this browser only");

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
// stand-ins for the pop-up, the network and the clock.
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const NOT_SAVED = /this browser only so far/;
// `who` is the account signed in; like the server, it refuses a Lockdown sent for somebody else's.
async function page({ store = {}, answers, account = "advocate", who = "u_ann", saved = true }) {
  const el = (attrs = {}) => {
    const heard = {}, classes = new Set(["hidden"]);
    return {
      attrs, textContent: "", innerHTML: "", hidden: false, tabIndex: 0, title: "", querySelector: () => null, querySelectorAll: () => [], focus() {},
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
      getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = String(v); },
      addEventListener: (type, fn) => { heard[type] = fn; }, click: () => heard.click(),
    };
  };
  const radios = ["lockdown", "advocate", "open"].map((m) => el({ "data-mode": m }));
  const ids = { privacyBtn: el(), privacyPop: el(), privacyDesc: el(), privacyConfirm: el() }, heard = {}, said = [];
  ids.privacyPop.querySelectorAll = () => radios;
  ids.privacyPop.querySelector = (s) => (/aria-checked/.test(s) ? radios.find((x) => x.attrs["aria-checked"] === "true") : null);
  const timers = [], sent = [], landed = [], now = { who };
  const window = {
    addEventListener: (type, fn) => { (heard[type] ||= []).push(fn); }, dispatchEvent: (e) => { said.push(e.type); (heard[e.type] || []).forEach((fn) => fn(e)); return true; },
  };
  const box = createContext({
    window, Event: class { constructor(type) { this.type = type; } }, CustomEvent: class { constructor(type, o = {}) { this.type = type; this.detail = o.detail; } },
    document: { getElementById: (id) => ids[id] ?? null, addEventListener() {}, visibilityState: "visible" },
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); },
    fetch: async (_url, init) => {
      const put = init.method === "PUT" ? JSON.parse(init.body) : null, mode = put?.mode ?? null;
      sent.push(mode ?? "GET");
      const status = answers(mode, sent.length);
      if (!status) throw new Error("offline");
      if (put?.owner && put.owner !== now.who) return { ok: false, status: 403, json: async () => ({ ok: false, code: "other_account", error: "Somebody else is signed in now." }) };
      if (put && status === 200) landed.push([now.who, mode]);
      return { ok: status === 200, status, json: async () => ({ ok: true, saved, mode: account, ...(now.who ? { owner: now.who } : {}) }) };
    },
  });
  runInContext(js, box);
  runInContext(js, box); // Talk's own tag, and nav.js's: one of them draws, once
  await tick();
  return {
    store, sent, landed, now, timers, said, says: () => ids.privacyDesc.textContent, window,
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

{
  // Open was on, and Lockdown did not reach the account: the boards are still shared, so nothing claims Lockdown.
  const p = await page({ account: "open", answers: (mode) => (mode ? 0 : 200) });
  await p.pick("lockdown");
  await p.later();
  check(p.store["bz.privacy"] === "open" && !p.store["bz.privacy.owed"] && /your boards are still shared/.test(p.says()) && p.sent.join() === "GET,lockdown", `a Lockdown that could not end Open is not claimed, nor tried behind their back (${p.sent})`);
}
{
  // Said when it starts and when it ends, not at every try: a screen reader hears it once.
  const p = await page({ answers: (mode, n) => (mode && n < 5 ? 0 : 200) });
  await p.pick("lockdown");
  for (let i = 0; i < 4; i++) await p.later();
  check(p.said.filter((t) => t === "bz:mode-unsaved").length === 2 && p.says() === locked, `the unsaved Lockdown is announced once and taken back once (${p.said})`);
}

// A shared computer: the browser's memory belongs to the account it was made on. What nav.js forgets
// at a sign-out is run here from its own source.
const signOut = after(nav, "function signOut(e) {") ?? "";
const forget = after(signOut.slice(0, signOut.indexOf('window.location.href')), "writeIdentityCache(null);") ?? "";
const signedOut = (store) => runInContext(forget, createContext({ window: { localStorage: { getItem: (k) => store[k] ?? null, removeItem: (k) => { delete store[k]; } } } }));
const down = (mode) => (mode ? 0 : 200);
{
  // Ann's Lockdown never reached Ann's account; Bo is next on this browser, new to BeeZilla or not.
  for (const [saved, account] of [[false, "advocate"], [true, "advocate"], [true, "open"]]) {
    const ann = await page({ answers: down });
    await ann.pick("lockdown"); await ann.later();
    signedOut(ann.store);
    const bo = await page({ store: ann.store, who: "u_bo", saved, account, answers: () => 200 });
    await bo.later();
    check(bo.landed.length === 0 && bo.sent.join() === "GET", `the next person's account gets nothing of it (${saved}, ${account}: ${bo.sent})`);
    check(!NOT_SAVED.test(bo.says()) && !bo.says().includes(locked), `and their page doesn't say Lockdown (${bo.says().slice(0, 60)})`);
    signedOut(bo.store);
    const again = await page({ store: bo.store, answers: () => 200 });
    await again.later();
    check(JSON.stringify(again.landed) === '[["u_ann","lockdown"]]' && again.says() === locked, `Ann comes back and it is saved for Ann (${JSON.stringify(again.landed)})`);
  }
}
{
  // The same without a sign-out: the session ran out, or Bo signed in on another tab while Ann's page still tries.
  const ann = await page({ answers: down });
  await ann.pick("lockdown");
  const bo = await page({ store: { ...ann.store }, who: "u_bo", saved: false, answers: () => 200 });
  await bo.later();
  check(bo.landed.length === 0, "no sign-out: still nothing for the next person");
  let up = false;
  const tab = await page({ answers: (mode) => (mode && !up ? 0 : 200) });
  await tab.pick("lockdown");
  up = true; tab.now.who = "u_bo";
  await tab.later(); await tab.later();
  check(tab.landed.length === 0 && tab.timers.length === 0 && tab.store["bz.privacy.owed"] === "u_ann", `a page left open doesn't save it for whoever is signed in now, and stops trying (${JSON.stringify(tab.landed)})`);
}
{
  // The mode itself, saved and all, is the last person's as well: a new account doesn't start in it.
  const ann = await page({ account: "lockdown", answers: () => 200 });
  signedOut(ann.store);
  const bo = await page({ store: ann.store, who: "u_bo", saved: false, answers: () => 200 });
  check(bo.landed.length === 0 && !bo.says().includes(locked), `a new account doesn't get the last person's saved Lockdown (${bo.sent})`);
  // Chosen when nobody was signed in, it is carried up once, as ever.
  const nobody = await page({ store: ann.store, who: "", answers: () => 401 });
  await nobody.pick("lockdown");
  const cy = await page({ store: nobody.store, who: "u_cy", saved: false, answers: () => 200 });
  await cy.later();
  check(JSON.stringify(cy.landed) === '[["u_cy","lockdown"]]', `chosen before signing in, it goes with whoever signs in (${JSON.stringify(cy.landed)})`);
}
{
  // The page never learned whose it was: this browser still tries, and a sign-out forgets it.
  const ann = await page({ who: "", answers: () => 0 });
  await ann.pick("lockdown");
  const same = await page({ store: { ...ann.store }, answers: () => 200 });
  await same.later();
  check(JSON.stringify(same.landed) === '[["u_ann","lockdown"]]', "account not known: the next page still saves it");
  signedOut(ann.store);
  const bo = await page({ store: ann.store, who: "u_bo", saved: false, answers: () => 200 });
  await bo.later();
  check(bo.landed.length === 0 && !bo.says().includes(locked), `account not known: signing out forgets it (${bo.sent})`);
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
