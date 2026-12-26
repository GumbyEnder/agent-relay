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
test("The Library shows every finished book as one video, and makes the film of the short ones", async () => {
  const library = readFileSync(new URL("../public/buzzy/library.html", import.meta.url), "utf8");
  const kept = [], scripts = [];
  let reloads = 0;
  const books = [["a", "running", null, 40], ["long", "done", null, 754], ["b", "done", null, 48], ["c", "done", { assetId: 7 }, 40], ["d", "done", null, 40], ["e", "done", null, 40], ["f", "done", null, 40], ["g", "done", null, 40], ["h", "done", null, 40], ["gone", "done", { assetId: 99 }, 40], ["heard", "done", null, 600]]
    .map(([id, status, film, madeSeconds]) => ({ id, title: id, status, film, madeSeconds, oldFilms: id === "c" ? [6] : [], format: id === "heard" ? "audiobook" : "videobook", cover: id === "heard" ? null : "/api/buzzy/assets/5", updatedAt: "2026-12-26T10:00:00Z" }));
  const context = createContext({
    document: { createElement: () => ({}), getElementById: () => null, head: { appendChild: (s) => { scripts.push(s.src); setImmediate(s.onload); } } },
    BeeZillaVideoBook: {
      load: async (url) => { if (/\/f\//.test(url)) throw new Error("can't be read"); return url; },
      keep: async (b) => { kept.push(b.id); return b.id === "b" ? "" : b.id === "e" ? "failed" : "kept"; },
    },
    loadFinishedWork: () => { reloads++; }, docsFocusJob: null, escAttr: String, escHtml: String, bzIco: () => "",
  });
  const cut = (from, to) => { const start = library.indexOf(from), end = library.indexOf(to, start); assert.ok(start >= 0 && end > start, from); return library.slice(start, end); };
  runInContext(cut("    const FW_TYPES = [", "    // The chip row lives") .replace(/^\s*try \{ fwType.*$/m, "") + cut("    const FW_LABEL = {", "    // companyJobs: null shows everything") +
    cut("    function fwBuild(", "    function renderFinished(") + cut("    let fwFilmsTried = false;", "    // \"Keep working on it\": the conversation") + "\n    globalThis.fw = { fwBuild, fwTypeCounts, fwCard, fwMakeFilms };", context);
  const items = context.fw.fwBuild({ items: [{ id: 6, filename: "c old.mp4", content_type: "video/mp4", created_at: "2026-12-25T09:00:00Z" }, { id: 7, filename: "c.mp4", content_type: "video/mp4", created_at: "2026-12-26T09:00:00Z" }] }, null, null, null, { books });
  assert.deepEqual([...items.map((i) => i.title)], ["long", "b", "c", "d", "e", "f", "g", "h", "gone", "heard"], "finished books only, one card each: the files of a book, the older ones too, are not cards of their own");
  assert.deepEqual({ ...context.fw.fwTypeCounts(items) }, { videos: 9, sound: 1 });
  const withFile = context.fw.fwCard(items.find((i) => i.title === "c")), without = context.fw.fwCard(items.find((i) => i.title === "gone"));
  assert.match(withFile, /<video [^>]*src="\/api\/buzzy\/assets\/7#t=0\.1".*>Watch<\/a>.*href="\/api\/buzzy\/assets\/7" download="c\.mp4">Download</s);
  assert.ok(!/<video|Download/.test(without) && /<img /.test(without), "a book whose file was taken away still plays in its player");
  assert.match(context.fw.fwCard(items.find((i) => i.title === "long")), /Video · 12:34.*href="\/buzzy\/video-book\?id=long">Watch<\/a>/s);
  assert.match(context.fw.fwCard(items.find((i) => i.title === "heard")), /Audiobook · 10:00.*>Listen<\/a>/s);
  await context.fw.fwMakeFilms(null, books);
  await context.fw.fwMakeFilms(null, books);
  assert.deepEqual(kept, ["b", "d", "e", "g"], "three real tries on a visit: one too long, one left alone and one that can't be read take nobody's place");
  assert.equal(reloads, 2, "the list is read again for each film that was put there");
  assert.deepEqual(scripts, ["/buzzy/videobook-motion.js", "/buzzy/videobook.js"]);
});
test("A film is put in the Library once: one at a time, never twice for two tabs, never with a picture missing", async () => {
  const source = readFileSync(new URL("../public/buzzy/videobook.js", import.meta.url), "utf8");
  const start = source.indexOf("  var LIBRARY_BYTES = "), end = source.indexOf("  // A header takes plain letters only.");
  assert.ok(start >= 0 && end > start);
  const server = {}, uploads = [], store = {};
  let busy = 0, most = 0, clock = 1e12, gone = false, result = () => ({ blob: { size: 20e6 } });
  const context = createContext({
    window: {}, navigator: {}, JSON, Promise, Math, Number, String, encodeURIComponent, Date: { now: () => clock },
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    duration: (t) => t.duration, filename: (t) => t.title, encodeName: (name) => name,
    exportAudio: async () => ({ blob: { size: 1e6 }, type: "audio/mp4" }),
    exportMp4: async (t, options) => { most = Math.max(most, ++busy); await flush(); busy--; return result(options); },
    fetch: async (url, init = {}) => {
      const id = decodeURIComponent(String(url).split("/").pop());
      if (url === "/api/buzzy/assets") { uploads.push(init.headers["x-bz-path"]); return { ok: true, json: async () => ({ id: uploads.length }) }; }
      if (init.method === "POST") { server[id] = JSON.parse(init.body).version; return { ok: true, json: async () => ({}) }; }
      return { ok: true, json: async () => ({ book: { status: gone ? "running" : "done", film: server[id] ? { version: server[id] } : null } }) };
    },
  });
  const at = source.indexOf("  function bitrateFor("), rateOf = source.slice(at, source.indexOf("\n  }\n", at) + 5);
  runInContext("const clamp = (n, a, b) => Math.max(a, Math.min(b, n));\n" + rateOf + source.slice(start, end) + "\n  globalThis.keep = keep; globalThis.keeps = keeps; globalThis.bitrateFor = bitrateFor;", context);
  const film = (title, seconds = 48) => ({ title, complete: true, duration: seconds, shots: [title], voice: [], music: [] });
  const done = (id) => ({ id, status: "done", format: "videobook", film: null });
  assert.deepEqual(await Promise.all([context.keep(done("one"), film("One")), context.keep(done("two"), film("Two"))]), ["kept", "kept"]);
  assert.equal(most, 1, "one film at a time");
  assert.equal(await context.keep(done("one"), film("One")), "there", "a tab with an old list looks again first");
  assert.equal(await context.keep(done("long"), film("Long", 600)), "");
  assert.equal(await context.keep({ ...done("half"), status: "held" }, film("Half")), "");
  let tries = 0;
  result = (options) => { tries++; if (options.whole) throw new Error("a picture is missing"); };
  assert.equal(await context.keep(done("gap"), film("Gap")), "failed", "a film with a picture missing is not kept");
  assert.equal(await context.keep(done("gap"), film("Gap")), "");
  assert.equal(tries, 1, "…and isn't tried again on every visit");
  clock += 7 * 3600e3;
  result = () => ({ blob: { size: 20e6 } });
  assert.equal(await context.keep(done("gap"), film("Gap")), "kept", "…but it is, some hours later");
  tries = 0;
  result = (options) => { tries++; return { blob: { size: options.maxBytes * 1.3 } }; };
  assert.equal(await context.keep(done("big"), film("Big")), "kept", "too big at first: made again a little smaller");
  assert.equal(tries, 2);
  result = () => { tries++; return { blob: { size: 90e6 } }; };
  assert.equal(await context.keep(done("huge"), film("Huge")), "failed");
  const before = tries;
  assert.equal(await context.keep(done("huge"), film("Huge")), "", "one that doesn't fit isn't made again on every visit");
  assert.equal(tries, before);
  result = () => { gone = true; return { blob: { size: 20e6 } }; };
  const sofar = uploads.length;
  assert.equal(await context.keep(done("changed"), film("Changed")), "", "a book that was changed meanwhile gets no old film");
  assert.equal(uploads.length, sofar);
  const rate = (seconds, room) => context.bitrateFor({ duration: seconds }, room);
  assert.ok(rate(48, 24 * 1024 * 1024) > 3e6 && rate(178, 24 * 1024 * 1024 * 0.7) < rate(178, 24 * 1024 * 1024), "near three minutes the second try is really smaller");
  assert.deepEqual(uploads, ["Finished books/One.mp4", "Finished books/Two.mp4", "Finished books/Gap.mp4", "Finished books/Big.mp4"]);
});
