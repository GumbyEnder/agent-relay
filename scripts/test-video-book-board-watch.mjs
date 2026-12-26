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

test("a terminal Talk watch waits for a board that has not mounted yet", async () => {
  const { context, timers, requests, pulls } = talkFixture(["done", "done"]);
  const boardNow = context.bzBoard;
  context.bzBoard = () => null;
  context.watchTalkVideoBook(book(), "a");
  await flush();
  assert.equal(timers.length, 1, "no terminal exit before the open board can receive the finished revision");
  assert.equal(timers[0][1], 3500);
  context.bzBoard = boardNow;
  timers.shift()[0](); await flush();
  assert.equal(requests.length, 2);
  assert.deepEqual(pulls, [["a", 2, true]]);
  assert.equal(timers.length, 0);
});

function playerFixture({ busy = false, rev = 1 } = {}) {
  const timers = new Map(), cards = [], nodes = {}, refreshes = [];
  let nextTimer = 0, pulled = 0;
  function element(tag, cls, text = "") {
    const children = [];
    const node = { tag, cls, text, children, style: {}, attrs: {},
      appendChild(child) { children.push(child); },
      addEventListener() {}, setAttribute(k, v) { this.attrs[k] = v; },
      querySelector(sel) { return children.find(c => "." + c.cls === sel); } };
    Object.defineProperty(node, "textContent", { get() { return this.text; }, set(v) { this.text = v; children.length = 0; } });
    return node;
  }
  const doneBook = { ...book("done", 2), format: "audiobook", scenesDone: 1, line: "Finished: 1 min" };
  const context = createContext({
    gone: false, state: { cards, sync: { rev } }, nodes, selected: {}, pointerBusy: busy, editor: null,
    eng: { id: "a" }, kindOf: c => c.kind, cardById: id => cards.find(c => c.id === id),
    clamp: (n, lo, hi) => Math.max(lo, Math.min(hi, n)), el: element, icon: name => element("i", name),
    paintTint() {}, vbFollow() {},
    setTimeout(fn, ms) { timers.set(++nextTimer, [fn, ms]); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    request: async () => ({ status: 200, json: { book: doneBook } }),
    pull: async () => { pulled++; context.state.sync.rev = 2; },
    window: { BeeZillaVideoBook: {
      mount: () => ({ refresh(t) { refreshes.push(t); }, destroy() {} }),
      load: async () => ({ complete: true })
    } }
  });
  const start = board.indexOf("    var vbPlayers =");
  const end = board.indexOf("    // New storyboard cards from the server:", start);
  assert.ok(start >= 0 && end > start);
  runInContext(board.slice(start, end), context);
  const openCard = () => {
    const c = { id: "vbbookxyz-play", kind: "videobook", book: doneBook.id, title: "A story — listen", body: "Making it" };
    cards.push(c); const n = nodes[c.id] = element("div", "card"); context.fillVideoBook(n, c); return n;
  };
  function fire() { const [id, [fn]] = timers.entries().next().value; timers.delete(id); fn(); }
  const textOf = n => [n.text, ...n.children.map(textOf)].join(" ");
  return { context, timers, openCard, fire, refreshes, textOf, pulled: () => pulled };
}

test("a player card arriving after an empty-board watch wakes itself and shows finished audio", async () => {
  const f = playerFixture();
  f.context.vbWatch();
  assert.equal(f.timers.size, 0);
  const n = f.openCard();
  assert.equal(f.timers.size, 1, "a new card restarts the previously empty watch");
  f.fire(); await flush();
  assert.match(f.textOf(n), /Audiobook/);
  assert.match(f.textOf(n), /Finished/);
  assert.match(f.textOf(n), /Listen/);
  assert.doesNotMatch(f.textOf(n), /Making it|Open the player/);
  assert.equal(f.pulled(), 1);
  assert.equal(f.refreshes.length, 1);
  assert.equal(f.refreshes[0].complete, true);
  assert.equal(f.timers.size, 1, "one timer only");
});

test("the finished board revision deferred during editing retries promptly after the editor releases", async () => {
  const f = playerFixture({ busy: true });
  f.openCard();
  // Call through the ordinary timer when present; the old mount never creates it.
  if (f.timers.size) f.fire(); else f.context.vbWatch();
  await flush();
  assert.equal(f.pulled(), 0);
  assert.equal([...f.timers.values()][0][1], 3500, "do not wait thirty seconds with a final revision still missing");
  f.context.pointerBusy = false;
  f.fire(); await flush();
  assert.equal(f.pulled(), 1);
  assert.equal(f.context.state.sync.rev, 2);
  assert.equal(f.timers.size, 1);
});

test("the Book maker's completed sizing text replaces its running text, without changing other skills", () => {
  const context = createContext({});
  const start = board.indexOf("  function endFields(");
  const end = board.indexOf("  // A turn that finished", start);
  runInContext(board.slice(start, end), context);
  const c = { body: "Sizing your book", user: false };
  const step = { kind: "skill", id: "skill:video-book", state: "done", detail: "Audiobook, about 5 minutes" };
  assert.equal(context.endFields(c, step).body, step.detail);
  assert.equal(context.endFields({ ...c, user: true }, step).body, undefined);
  assert.equal(context.endFields(c, { ...step, id: "skill:other" }).body, undefined);
  const live = board.split("\n").find(l => l.includes("!madeVideo && (step.state ==="));
  assert.ok(live);
  const liveResult = createContext({ c: { ...c }, step, madeVideo: false, fid: step.id });
  runInContext(live, liveResult);
  assert.equal(liveResult.c.body, step.detail);
});

test("Talk uses Listen for an audiobook and Watch for a video book", () => {
  const start = talk.indexOf("        if (m.videoBook && m.videoBook.id)");
  const end = talk.indexOf("        if (m.timings)", start);
  assert.ok(start >= 0 && end > start);
  for (const [format, verb, wrong] of [["audiobook", "Listen to", "Watch"], ["videobook", "Watch", "Listen to"]]) {
    const ctx = createContext({ bubble: "", m: { videoBook: { id: "vb_bookxyz", format, title: "A story" } } });
    runInContext(talk.slice(start, end), ctx);
    assert.ok(ctx.bubble.includes(verb));
    assert.ok(!ctx.bubble.includes(wrong));
  }
});

test("the book page's own links are lined up with its content", () => {
  const html = readFileSync(new URL("../public/buzzy/video-book.html", import.meta.url), "utf8");
  const header = html.match(/<header>([^]*?)<\/header>/)?.[1] || "";
  assert.match(header, /<nav aria-label="Video book places">[^]*?href="\/buzzy\/talk"[^]*?href="\/buzzy\/library"[^]*?href="\/buzzy\/video-book"/);
  assert.match(html, /\.bz-toolbar nav\s*\{[^}]*max-width:\s*1280px/);
  assert.match(html, /var kindLabel = b\.format === "audiobook" \? "Audiobook" : "Video book";/);
});

test("a long stage is saved before maker work, without writing any other book fields", async () => {
  const source = readFileSync(new URL("../src/lib/buzzy/videoBookJob.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function beginBookStage("), end = source.indexOf("\nfunction log(", start);
  assert.ok(start >= 0 && end > start, "missing stage-only progress save");
  const js = source.slice(start, end).replace("sql: Sql, row: BookRow, stage: string): Promise<void>", "sql, row, stage)");
  const context = createContext({});
  runInContext(js, context);
  const calls = [], sql = async (strings, ...values) => calls.push({ query: strings.join("?"), values });
  const row = { id: "vb_bookxyz", stage: "plan", status: "running", budget_cents: 300, data: { inbox: [] } };
  await context.beginBookStage(sql, row, "scene:1:voices");
  assert.equal(row.stage, "scene:1:voices");
  assert.equal(row.budget_cents, 300);
  assert.deepEqual(row.data, { inbox: [] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].query.trim(), "UPDATE buzzy_video_books SET stage = ? WHERE id = ? AND status = 'running'");
  assert.deepEqual(calls[0].values, ["scene:1:voices", "vb_bookxyz"]);
  await context.beginBookStage(sql, row, "scene:1:voices");
  assert.equal(calls.length, 1, "no duplicate database write for each audio beat");
  assert.match(source, /await beginBookStage\(sql, row, "plan"\);\s*await planBook\(/);
  assert.match(source, /await beginBookStage\(sql, row, `scene:\$\{sc\.n\}:script`\);\s*await writeScene\(/);
  assert.match(source, /await beginBookStage\(sql, row, `scene:\$\{sc\.n\}:voices`\);/);
  assert.match(source, /if \(d\.brief\.format === "audiobook"\) \{ sc\.state = "pictured"; return false; \}\s*await beginBookStage\(sql, row, `scene:\$\{sc\.n\}:pictures`\);/);
  assert.match(source, /await beginBookStage\(sql, row, `scene:\$\{sc\.n\}:music`\);/);
});

test("the Talk book card metadata carries the actual format on starting and following turns", () => {
  const source = readFileSync(new URL("../src/lib/buzzy/videoBookTurn.ts", import.meta.url), "utf8");
  assert.match(source, /videoBook\?: \{[^}]*format: BookFormat[^}]*\}/);
  assert.match(source, /videoBook: \{ id: started\.id,[^}]*format: started\.format/);
  assert.match(source, /videoBook: \{ id: row\.id,[^}]*format: row\.data\.brief\.format/);
});

test("the shared player uses Listen for audio while keeping Play for actual video", () => {
  const source = readFileSync(new URL("../public/buzzy/videobook.js", import.meta.url), "utf8");
  assert.match(source, /var playButton = button\(audioOnly \? "Listen" : "Play"\)/);
  assert.match(source, /function setAudioOnly\(on\) \{/);
  assert.match(source, /playButton\.textContent = playing \? "Pause" : audioOnly \? "Listen" : "Play"/);
  assert.match(board, /BeeZillaVideoBook\.mount\(box, \{ id: book, compact: true, audioOnly: audioOnly \}\)/);
  const html = readFileSync(new URL("../public/buzzy/video-book.html", import.meta.url), "utf8");
  assert.match(html, /BeeZillaVideoBook\.mount\(\$\("player"\), \{ timeline: t, compact: false, audioOnly: j\.book\.format === "audiobook" \}\)/);
});

// Owner, 26 December 2026: "libary only has audio". The page that is open makes the film and puts it in the Library.
test("The board makes a finished book's film once, also in a tab that isn't in front", async () => {
  const timers = [], kept = [], said = [];
  let film = null;
  const player = { load: async (url) => ({ url }), keep: async (b) => { kept.push(b.id); return "kept"; } };
  const context = createContext({
    gone: false, vbTimer: 0, vbWatching: false, vbAgain: false, pointerBusy: false, editor: null, eng: {}, state: { sync: { rev: 9 } }, nodes: {},
    document: { hidden: true }, window: { BeeZillaVideoBook: player },
    vbPlayers: { card: { book: "vb_bookxyz" } }, vbCards: () => [{ id: "card", book: "vb_bookxyz" }], cardById: () => ({ id: "card", book: "vb_bookxyz" }),
    request: async () => ({ status: 200, json: { book: { ...book("done", 9), format: "videobook", film } } }),
    vbStatusText: () => "", fillVideoBook: () => {}, vbFollow: () => {}, pull: async () => {}, say: (words) => said.push(words),
    setTimeout: (poll, ms) => { timers.push([poll, ms]); return 1; }, clearTimeout: () => {},
  });
  const start = board.indexOf("    function vbWatch() {"), end = board.indexOf("    // New storyboard cards from the server", start);
  assert.ok(start >= 0 && end > start);
  runInContext(board.slice(start, end), context);
  context.vbWatch(); await flush(); await flush();
  assert.deepEqual(kept, ["vb_bookxyz"]);
  assert.match(said.join(), /finished video is in your Library/);
  timers.pop()[0](); await flush(); await flush();
  assert.equal(kept.length, 1, "asked again, it isn't made twice");
  film = { version: "v1-a-1" };
  context.vbPlayers = { card: { book: "vb_bookxyz" } };
  context.vbWatch(); await flush(); await flush();
  assert.equal(kept.length, 1, "a film that is there isn't made again on the next visit");
});
test("The Library makes the films of books that finished while no page was open", async () => {
  const library = readFileSync(new URL("../public/buzzy/library.html", import.meta.url), "utf8");
  const kept = [], scripts = [];
  let reloads = 0;
  const books = [["a", "running", null], ["b", "done", null], ["c", "done", { version: "x" }], ["d", "done", null], ["e", "done", null], ["f", "done", null]].map(([id, status, film]) => ({ id, status, film }));
  const context = createContext({
    fetch: async () => ({ ok: true, json: async () => ({ books }) }),
    document: { createElement: () => ({}), head: { appendChild: (s) => { scripts.push(s.src); setImmediate(s.onload); } } },
    BeeZillaVideoBook: { load: async (url) => url, keep: async (b) => { kept.push(b.id); return b.id === "d" ? "" : "kept"; } },
    loadFinishedWork: () => { reloads++; },
  });
  const start = library.indexOf("    let fwFilmsTried = false;"), end = library.indexOf("    // \"Keep working on it\": the conversation", start);
  assert.ok(start >= 0 && end > start);
  runInContext(library.slice(start, end), context);
  await context.fwMakeFilms(null);
  await context.fwMakeFilms(null);
  assert.deepEqual(kept, ["b", "d", "e"]);
  assert.equal(reloads, 2, "the list is read again for each film that was put there");
  assert.deepEqual(scripts, ["/buzzy/videobook-motion.js", "/buzzy/videobook.js"]);
});
