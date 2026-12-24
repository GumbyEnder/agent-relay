// The mode chosen in one place shows in the others that were already open (public/buzzy/privacy.js):
// another tab of this browser hears it at once, another device when somebody comes back to it, and
// neither undoes a choice made there meanwhile. Plain node: the real file on two small stand-in pages.
//   usage: node scripts/test-sweep-mode-follows.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../public/buzzy/privacy.js", import.meta.url), "utf8");
const settle = () => new Promise((r) => setTimeout(r, 5));
let passed = 0;
const ok = (cond, name, detail) => { assert.ok(cond, name + (detail === undefined ? "" : " " + JSON.stringify(detail))); passed++; };

const account = (mode) => ({ mode, down: false, puts: 0, gets: 0, hold: null });
/** One browser: its storage, and its tabs, which hear each other's writes but never their own. */
function browser(who) {
  const kept = new Map(), tabs = [];
  const open = () => {
    const on = {}, heard = [], doc = { visibilityState: "visible", getElementById: () => null };
    const window = { addEventListener: (t, f) => (on[t] ||= []).push(f), dispatchEvent: (e) => { if (e.type === "bz:privacy") heard.push(e.detail.mode); (on[e.type] || []).forEach((f) => f(e)); } };
    const tab = { window, heard, mode: () => window.bzPrivacy(), fire: (t, e = {}) => (on[t] || []).forEach((f) => f({ type: t, ...e })),
      comesBack: () => { doc.visibilityState = "hidden"; tab.fire("visibilitychange"); doc.visibilityState = "visible"; tab.fire("visibilitychange"); } };
    const write = (key, v) => { const was = kept.get(key) ?? null; if (v === was) return; if (v === null) kept.delete(key); else kept.set(key, v); tabs.forEach((t) => t !== tab && t.fire("storage", { key, newValue: v, oldValue: was })); };
    let now = 1e6;
    tab.later = (ms) => { now += ms; };
    const ctx = vm.createContext({
      window, document: doc, console, JSON, Promise, Date: class extends Date { static now() { return now; } },
      localStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => write(k, String(v)), removeItem: (k) => write(k, null) },
      CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o && o.detail; } },
      setTimeout: () => 0,
      fetch: async (_url, init) => {
        const put = init.method === "PUT";
        if (put) who.puts++; else who.gets++;
        if (put && who.hold) await who.hold;
        if (who.down) return { ok: false, status: 500, json: async () => ({}) };
        if (put) who.mode = JSON.parse(init.body).mode;
        const says = who.mode;
        if (!put && who.slow) await who.slow; // what it says was true when it was asked
        const body = { ok: true, mode: says, saved: true, sharing: says === "open", owner: "a" };
        return { ok: true, status: 200, json: async () => body };
      },
    });
    vm.runInContext(source, ctx, { filename: "privacy.js" });
    tabs.push(tab);
    return tab;
  };
  return { open };
}

{
  const who = account("advocate"), here = browser(who), one = here.open(), two = here.open();
  await settle();
  two.heard.length = 0;
  await one.window.BeeZillaMode.pick("lockdown");
  await settle();
  ok(two.heard.join() === "lockdown", "a tab that was open hears Lockdown at once, and once", two.heard);
  ok(who.puts === 1, "and sends nothing itself", who.puts);
  await one.window.BeeZillaMode.pick("advocate");
  await settle();
  ok(two.heard.join() === "lockdown,advocate", "and the way back", two.heard);
}
{
  const who = account("advocate"), here = browser(who).open(), there = browser(who).open();
  await settle();
  await here.window.BeeZillaMode.pick("lockdown");
  await settle();
  ok(there.mode() === "advocate", "another device doesn't know yet", there.mode());
  there.later(60000);
  there.comesBack();
  await settle();
  ok(there.mode() === "lockdown" && there.heard.at(-1) === "lockdown", "somebody comes back to it: it says Lockdown", there.mode());

  // A choice made here while the account is being asked stands.
  let go; who.hold = new Promise((r) => { go = r; });
  there.later(60000);
  there.comesBack();
  const picked = there.window.BeeZillaMode.pick("advocate");
  await settle();
  ok(there.mode() === "advocate", "a late answer doesn't undo the choice made here", there.mode());
  go(); who.hold = null;
  await picked;
  await settle();
  ok(there.mode() === "advocate" && who.mode === "advocate", "which then reaches the account", who.mode);

  // Asked while a Lockdown chosen here is still on its way: the account's old answer comes in last.
  let save, answer; who.hold = new Promise((r) => { save = r; }); who.slow = new Promise((r) => { answer = r; });
  const locking = there.window.BeeZillaMode.pick("lockdown");
  there.later(60000);
  there.comesBack();
  await settle();
  save(); who.hold = null;
  await locking;
  answer(); who.slow = null;
  await settle();
  ok(there.mode() === "lockdown" && who.mode === "lockdown", "an old answer that comes in after the Lockdown was saved doesn't undo it", there.mode());
  await there.window.BeeZillaMode.pick("advocate");

  // A Lockdown the account doesn't have yet is never undone by the account's older answer.
  who.down = true;
  await there.window.BeeZillaMode.pick("lockdown");
  who.down = false;
  there.later(60000);
  there.comesBack();
  await settle();
  ok(there.mode() === "lockdown", "a Lockdown still on its way to the account stays on here", there.mode());

  who.mode = "lockdown";
  here.later(60000);
  who.down = true;
  here.comesBack();
  await settle();
  ok(here.mode() === "lockdown", "no answer changes nothing", here.mode());
  who.down = false;
  const asked = who.gets;
  here.later(60000);
  here.comesBack(); here.comesBack(); here.comesBack();
  await settle();
  ok(who.gets === asked + 1, "coming back three times in a moment asks once", who.gets - asked);
}
console.log(`mode follows: ${passed} checks passed`);
