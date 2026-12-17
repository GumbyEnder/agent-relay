import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const talk = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const board = readFileSync(new URL("../public/buzzy/whiteboard.js", import.meta.url), "utf8");
const book = (status = "running", boardRev = 2) => ({ id: "vb_bookxyz", sessionId: "a", status, boardRev });
const flush = async () => { await new Promise((done) => setImmediate(done)); };

function talkFixture(statuses) {
  const timers = [], requests = [], pulls = [];
  const context = createContext({
    AbortSignal, chatState: { sessionId: "a" },
    bzBoard: () => ({ current: () => ({ syncVideoBook: async (session, info, first) => {
      pulls.push([session, info.boardRev, first]);
      return { current: true, seen: true };
    } }) }),
    fetch: async (path) => {
      requests.push(path);
      const status = statuses.shift();
      return { ok: true, json: async () => ({ book: book(status) }) };
    },
    setTimeout: (poll, ms) => timers.push([poll, ms]),
  });
  const start = talk.indexOf("    var talkBookWatches =");
  const end = talk.indexOf("    function bzSpeechHeard()", start);
  assert.ok(start >= 0 && end > start, "Talk must watch its reply without waiting for a player card");
  runInContext(talk.slice(start, end), context);
  return { context, timers, requests, pulls };
}
test("Talk starts once per book, pulls at 3.5 and 30 seconds, and stops at terminal", async () => {
  const { context, timers, requests, pulls } = talkFixture(["running", "held", "done"]);
  context.watchTalkVideoBook(book(), "a");
  context.watchTalkVideoBook(book(), "a");
  await flush();
  assert.deepEqual(requests, ["/api/buzzy/video-books/vb_bookxyz"]);
  assert.equal(timers[0][1], 3500);
  timers.shift()[0](); await flush();
  assert.equal(timers[0][1], 30000);
  timers.shift()[0](); await flush();
  assert.equal(timers.length, 0);
  assert.deepEqual(pulls, [["a", 2, true], ["a", 2, false], ["a", 2, false]]);
});
test("Moving to another session stops the old Talk watch", async () => {
  const { context, timers, requests } = talkFixture(["running"]);
  context.watchTalkVideoBook(book(), "a"); await flush();
  context.chatState.sessionId = "other";
  timers.shift()[0](); await flush();
  assert.equal(requests.length, 1);
  assert.equal(timers.length, 0);
});
test("The open board pulls only newer matching revisions and frames only untouched first appearances", async () => {
  let pulls = 0;
  const view = [], cards = new Map();
  const context = createContext({
    gone: false, eng: { id: "a" }, state: { sync: { rev: 1 } }, pointerBusy: false, editor: null,
    vbTouchedAt: Date.now() - 20000, steeredAt: 0, frame: (plan) => view.push([...plan]),
    canvas: { getBoundingClientRect: () => ({ width: 900 }) },
    pull: async () => { pulls++; context.state.sync.rev = 2; },
    cardById: (id) => cards.get(id),
  });
  const start = board.indexOf("    async function syncVideoBook(");
  const end = board.indexOf("    function vbFollow()", start);
  assert.ok(start >= 0 && end > start, "the whiteboard has a revision-aware entry point");
  runInContext(board.slice(start, end), context);
  assert.equal(await context.syncVideoBook("other", book(), true), null);
  assert.equal((await context.syncVideoBook("a", book(), true)).seen, false);
  assert.equal(pulls, 1);
  for (const key of ["play", "pillars", "scene-1"]) cards.set("vb" + "vb_bookxyz".replace(/[^A-Za-z0-9]/g, "").slice(-8) + "-" + key, key);
  context.vbTouchedAt = Date.now();
  assert.equal((await context.syncVideoBook("a", book(), true)).seen, true);
  assert.equal(view.length, 0);
  context.vbTouchedAt = Date.now() - 10000;
  await context.syncVideoBook("a", book(), false);
  assert.equal(view.length, 0);
  await context.syncVideoBook("a", book(), true);
  assert.deepEqual(view, [["play", "pillars", "scene-1"]]);
  assert.equal(pulls, 1);
});
