// node scripts/test-sweep-delete-conversation-ui.mjs
// Deleting a conversation in History (public/buzzy/browse.js), without a browser: the page's own code
// between its two headings runs against stand-ins for the list, the server and this browser's storage.
// How it looks, the keyboard and the phone sizes are probe-delete-conversation.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../public/buzzy/browse.js", import.meta.url), "utf8");
const from = src.indexOf("  // ── Deleting a conversation ──"), to = src.indexOf("  function paintHistList(h, note) {");
assert.ok(from > 0 && to > from, "browse.js has the part about deleting a conversation, before the list");

const SAYS = { ok: true, title: "Trip", goes: ["The conversation and its 2 messages"], stays: ["1 file made or added in it, in your Library"] };
const settle = () => new Promise((r) => setTimeout(r, 0));

function page({ answers, open = null, stored = {} }) {
  const calls = [], painted = [], focused = [], timers = [], docKeys = [];
  let tab = open, fresh = 0;
  const pane = { contains: (n) => n === "in the pane" };
  const store = new Map(Object.entries(stored));
  const ctx = {
    hist: null, current: "history", pane, console,
    esc: (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    paintHistCats() {},
    paintHistList(h, note) { painted.push({ asking: h.asking && { ...h.asking }, ids: h.sessions.map((s) => s.id), note }); },
    fetch(url, init = {}) {
      calls.push({ url, method: init.method || "GET", body: init.body && JSON.parse(init.body) });
      const a = answers.shift();
      return a instanceof Error ? Promise.reject(a) : Promise.resolve({ status: a.status, ok: a.status < 300, json: async () => a.body });
    },
    localStorage: { get length() { return store.size; }, key: (i) => [...store.keys()][i] ?? null, getItem: (k) => store.get(k) ?? null, removeItem: (k) => store.delete(k) },
    setTimeout: (fn, ms) => { timers.push([ms, fn]); },
    document: {
      body: "the page", activeElement: "in the pane",
      addEventListener: (type, fn) => docKeys.push(fn),
      getElementById: () => ({ click() { fresh++; tab = null; } }),
    },
    window: { scrollY: 40, scrollTo() {}, bzTabSession: () => tab },
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(from, to), ctx);
  const h = ctx.hist = {
    loaded: true, asking: null, sessions: [{ id: "sess_one111", title: "Trip" }, { id: "sess_two222", title: "Other" }],
    listEl: { querySelector: (sel) => ({ focus: () => focused.push(sel) }) },
  };
  return { ctx, h, calls, painted, focused, timers, store, fresh: () => fresh, key: (key) => { const e = { key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }; docKeys.forEach((f) => f(e)); return e; } };
}

let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log("  ok   " + name); };

await ok("the bin asks first, in the server's words, and Delete is not there before them", async () => {
  const p = page({ answers: [{ status: 200, body: SAYS }] });
  p.ctx.askDelete(p.h, "sess_one111");
  const before = p.ctx.delQuestion(p.h.asking, "Trip");
  assert.ok(!before.includes("data-del-yes") && before.includes("data-del-keep"), before);
  await settle();
  const after = p.ctx.delQuestion(p.h.asking, "Trip <b>");
  assert.ok(after.includes("data-del-yes") && after.includes("The conversation and its 2 messages") && after.includes("1 file made or added in it"), after);
  assert.ok(after.includes("Trip &lt;b&gt;") && !after.includes("<b>"), "a title is only ever text");
  assert.deepEqual(p.calls, [{ url: "/api/buzzy/conversations/sess_one111/deleting", method: "GET", body: undefined }]);
  assert.deepEqual(p.focused, ["[data-del-keep]", "[data-del-keep]"], "Enter pressed twice keeps it");
});
await ok("Esc and Keep put the row back with the focus on its bin, and send nothing", async () => {
  const p = page({ answers: [{ status: 200, body: SAYS }] });
  p.ctx.askDelete(p.h, "sess_one111");
  await settle();
  p.ctx.document.activeElement = "a window on top";
  assert.equal(p.key("Escape").defaultPrevented, false, "a window on top answers its own Esc");
  assert.ok(p.h.asking);
  p.ctx.document.activeElement = "in the pane";
  assert.equal(p.key("Escape").defaultPrevented, true);
  assert.equal(p.h.asking, null);
  assert.equal(p.focused.at(-1), '[data-del="sess_one111"]');
  assert.equal(p.calls.length, 1);
  assert.equal(p.h.sessions.length, 2);
});
await ok("Delete sends the yes once; the row and this browser's copies of that conversation go", async () => {
  const p = page({
    answers: [{ status: 200, body: SAYS }, { status: 200, body: { ok: true } }], open: "sess_two222",
    stored: { "bz.board.sess_one111": "1", "bz.board.sess_one111~left": "1", "bz.board.sess_one111~ab12": "1", "bz.board.identity.sess_one111": "1",
      "bz.board.sess_one1112": "other", "bz.board.sess_two222": "other", "bz.board.talk": "other", bz_session_id: "sess_two222" },
  });
  p.ctx.askDelete(p.h, "sess_one111");
  p.ctx.deleteAsked(p.h);
  assert.equal(p.calls.length, 1, "nothing is sent before the words are there");
  await settle();
  p.ctx.deleteAsked(p.h);
  p.ctx.deleteAsked(p.h);
  p.key("Escape");
  await settle();
  assert.deepEqual(p.calls.slice(1), [{ url: "/api/buzzy/conversations/sess_one111", method: "DELETE", body: { confirm: true } }]);
  assert.deepEqual(p.h.sessions.map((s) => s.id), ["sess_two222"]);
  assert.equal(p.painted.at(-1).note, "Deleted: Trip");
  assert.deepEqual([...p.store.keys()].sort(), ["bz.board.sess_one1112", "bz.board.sess_two222", "bz.board.talk", "bz_session_id"]);
  assert.equal(p.fresh(), 0, "the conversation on screen is another one: it stays");
});
await ok("the conversation on screen: a new one starts, and a board written down late goes too", async () => {
  const p = page({ answers: [{ status: 200, body: SAYS }, { status: 200, body: { ok: true } }], open: "sess_one111", stored: { bz_session_id: "sess_one111" } });
  p.ctx.askDelete(p.h, "sess_one111");
  await settle();
  p.ctx.deleteAsked(p.h);
  await settle();
  assert.equal(p.fresh(), 1);
  assert.equal(p.store.has("bz_session_id"), false);
  p.store.set("bz.board.sess_one111", "the board, put away");
  assert.ok(p.timers.length >= 1);
  p.timers.forEach(([, fn]) => fn());
  assert.equal(p.store.has("bz.board.sess_one111"), false);
});
await ok("gone already (another tab): the row leaves, with the same words as a pin", async () => {
  for (const answers of [[{ status: 404, body: {} }], [{ status: 200, body: SAYS }, { status: 404, body: {} }]]) {
    const p = page({ answers });
    p.ctx.askDelete(p.h, "sess_one111");
    await settle();
    p.ctx.deleteAsked(p.h);
    await settle();
    assert.deepEqual([p.h.sessions.length, p.painted.at(-1).note], [1, "That conversation is no longer there."]);
  }
});
await ok("a failure keeps the row and the question, says so, and can be tried again", async () => {
  const p = page({ answers: [new Error("offline"), { status: 200, body: SAYS }, { status: 500, body: {} }, { status: 401, body: {} }] });
  p.ctx.askDelete(p.h, "sess_one111");
  await settle();
  assert.match(p.ctx.delQuestion(p.h.asking, "Trip"), /role="alert">Could not check[^]*data-del-again/);
  p.ctx.askDelete(p.h, "sess_one111");
  await settle();
  p.ctx.deleteAsked(p.h);
  await settle();
  assert.match(p.ctx.delQuestion(p.h.asking, "Trip"), /role="alert">That didn&#39;t work|role="alert">That didn't work/);
  assert.ok(p.ctx.delQuestion(p.h.asking, "Trip").includes('data-del-yes="1">Delete<'));
  p.ctx.deleteAsked(p.h);
  await settle();
  assert.match(p.h.asking.error, /signed out/);
  assert.equal(p.h.sessions.length, 2);
});
console.log(`delete a conversation, the page: ${pass} passed`);
