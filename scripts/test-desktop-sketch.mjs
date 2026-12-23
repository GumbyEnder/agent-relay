// node --test scripts/test-desktop-sketch.mjs
// Run the inline script served at /buzzy/sketch?job=fixture. No account or live requests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/sketch.html", import.meta.url), "utf8");
const pages = readFileSync(new URL("../src/lib/buzzy/pages.nitro.ts", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const settle = () => new Promise(resolve => setImmediate(resolve));

async function openBoard({ images = [], job = "fixture", readBoard } = {}) {
  const events = () => ({
    listeners: {},
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); },
    fire(type, event = {}) { for (const h of this.listeners[type]) h(event); },
  });
  const ids = Object.fromEntries([...html.matchAll(/<(\w+)\b[^>]*\bid="([\w-]+)"/g)].map(([, tag, id]) => [
    id, { ...events(), tagName: tag.toUpperCase(), style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) },
  ]));
  const line = { ...events(), getAttribute: () => "line", classList: { toggle() {} } };
  ids.board.setPointerCapture = () => {};
  const document = {
    ...events(), getElementById: id => ids[id], querySelectorAll: s => s === "[data-tool]" ? [line] : [],
    createElement: () => ({ ...events(), style: {}, setAttribute() {}, appendChild(child) { this.lastChild = child; } }),
  };
  ids.layers.appendChild = child => { ids.layers.lastChild = child; };
  const window = events();
  let strokes = 0;
  ids.board.getContext = () => ({
    clearRect() { strokes = 0; }, stroke() { strokes++; },
    setTransform() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {},
  });
  const mark = { id: "road", tool: "line", x1: 10, x2: 100, y1: 20, y2: 20 };
  const reads = [], saves = [], timers = new Map();
  runInNewContext(script, {
    window, document, URLSearchParams, location: { search: "?job=" + encodeURIComponent(job) },
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    async fetch(path, options) {
      if (options.method === "POST") {
        return new Promise((resolve, reject) => saves.push({
          path, options, body: JSON.parse(options.body), reject,
          respond: (data = { ok: true, saved: true }, ok = true) => resolve({ ok, json: async () => data }),
        }));
      }
      reads.push(path);
      assert.equal(options.method || "GET", "GET");
      if (readBoard && path.startsWith("/api/buzzy/art?")) return readBoard();
      return { ok: true, json: () => path.startsWith("/api/buzzy/projects/") ? { project: { title: "Map" } }
        : { board: { strokes: [mark], images }, images: [{ url: "/fixture/1" }] } };
    },
  });
  await settle();
  assert.deepEqual(reads, ["/api/buzzy/projects/" + encodeURIComponent(job), "/api/buzzy/art?job=" + encodeURIComponent(job)]);
  assert.equal(ids.pTitle.textContent, "Map");
  if (!readBoard) {
    assert.equal(strokes, 1);
    ids.board.fire("pointerdown", { clientX: 50, clientY: 20 });
    assert.equal(strokes, 2, "line plus selection highlight");
  }
  return {
    ids, timers, saves, window, document, line, strokes: () => strokes,
    save() { ids.save.fire("click"); },
    flag() { return ids.savedFlag.textContent; },
    tick(delay) {
      for (const [fn, ms] of [...timers]) {
        if (ms === delay) { timers.delete(fn); fn(); }
      }
    },
    key(target, key, modifiers = {}) {
      let canceled = false;
      window.fire("keydown", { target, key, ...modifiers, preventDefault() { canceled = true; } });
      return canceled;
    },
  };
}

const reply = data => ({ ok: true, json: async () => data });
function drawLine(f) {
  f.line.fire("click");
  f.ids.board.fire("pointerdown", { clientX: 5, clientY: 6 });
  f.ids.board.fire("pointermove", { clientX: 90, clientY: 70 });
  f.ids.board.fire("pointerup");
}
function tryBeforeReady(f) {
  f.window.fire("pagehide");
  assert.equal(f.saves.length, 0, "pagehide must not replace a project with an uninitialized board");
  f.document.hidden = true;
  f.document.fire("visibilitychange");
  f.save();
  drawLine(f);
  f.tick(1200);
  assert.equal(f.saves.length, 0);
  assert.equal(f.strokes(), 0);
  assert.equal(f.ids.save.disabled, true);
  assert.equal(f.ids.create.disabled, true);
}

test("a pending read blocks blank saves; once restored, the next edit keeps existing marks and images", async () => {
  let finish;
  const f = await openBoard({ readBoard: () => new Promise(resolve => { finish = resolve; }) });
  tryBeforeReady(f);
  assert.match(f.flag(), /Loading/);
  f.document.hidden = false;
  const stroke = { id: "road", tool: "line", x1: 10, x2: 100, y1: 20, y2: 20 };
  const image = { x: 5, y: 7, w: 120, h: 80, url: "/fixture/1" };
  finish(reply({ ok: true, board: { version: 1, strokes: [stroke], images: [image] }, images: [] }));
  await settle();
  assert.equal(f.saves.length, 0, "no delayed blank request");
  assert.equal(f.strokes(), 1);
  assert.equal(f.ids.save.disabled, false);
  assert.equal(f.ids.create.disabled, false);
  assert.equal(f.flag(), "");
  drawLine(f);
  f.tick(1200);
  assert.equal(f.saves.length, 1);
  const { board } = f.saves[0].body;
  assert.equal(board.strokes.length, 2);
  assert.deepEqual(board.strokes[0], stroke);
  assert.equal(board.strokes[1].x2, 90);
  assert.deepEqual(board.images, [image]);
  f.saves[0].respond();
  await settle();
  assert.equal(f.flag(), "Saved to project");
});

test("failed or unrecognized reads stay protected even if writes would work again", async () => {
  for (const readBoard of [
    () => { throw Error("private details"); },
    () => ({ ok: false, status: 500, json: async () => ({ board: null }) }),
    () => ({ ok: true, json: async () => { throw Error("invalid JSON"); } }),
    () => reply(null), () => reply({ ok: false, board: null }), () => reply({ ok: true }),
    () => reply({ ok: true, board: {} }), () => reply({ board: { strokes: {}, images: [] } }),
  ]) {
    const f = await openBoard({ readBoard });
    tryBeforeReady(f);
    assert.match(f.flag(), /could not load.*reopen/i);
    assert.doesNotMatch(f.flag(), /saved|private details|invalid JSON/i);
  }
});

test("a failed project cannot overwrite a separate, successfully opened empty project", async () => {
  const old = await openBoard({ job: "previous", readBoard: () => reply({ ok: false }) });
  const next = await openBoard({ job: "new project", readBoard: () => reply({ ok: true, board: null, images: [] }) });
  drawLine(next);
  old.window.fire("pagehide");
  next.window.fire("pagehide");
  assert.equal(old.saves.length, 0);
  assert.equal(next.saves.length, 1);
  assert.equal(next.saves[0].body.jobId, "new project");
  assert.equal(next.saves[0].body.board.strokes.length, 1);
  next.saves[0].respond();
  await settle();
  assert.equal(next.flag(), "Saved to project");
});

for (const id of ["prompt", "regionPrompt"]) {
  test(id + ": text editing leaves the selected mark and undo history alone", async () => {
    const f = await openBoard();
    for (const [key, modifiers] of [
      ["Backspace"], ["Delete"], ["z", { ctrlKey: true }], ["z", { metaKey: true }],
      ["z", { shiftKey: true, metaKey: true }], ["y", { ctrlKey: true }],
    ]) {
      const canceled = f.key(f.ids[id], key, modifiers);
      assert.equal(f.strokes(), 2, key + " must not delete the selected line");
      assert.equal(canceled, false, key + " belongs to the field");
      assert.equal(f.timers.size, 0, "no board autosave scheduled");
    }
  });
}

test("other form fields, composition and handled events do not trigger board shortcuts", async () => {
  const f = await openBoard();
  for (const target of [{ tagName: "TEXTAREA" }, { tagName: "SELECT" }, { isContentEditable: true }]) {
    assert.equal(f.key(target, "Delete"), false);
  }
  assert.equal(f.key(f.ids.board, "Backspace", { isComposing: true }), false);
  assert.equal(f.key(f.ids.board, "Delete", { defaultPrevented: true }), false);
  assert.equal(f.strokes(), 2);
});

test("board shortcuts still delete, undo and redo with readable feedback", async () => {
  const f = await openBoard();
  assert.equal(f.key(f.ids.board, "Delete"), true);
  assert.equal(f.strokes(), 0);
  assert.match(f.ids.status.textContent, /Deleted the selected mark/);
  assert.equal(f.key(f.ids.board, "z", { metaKey: true }), true);
  assert.equal(f.strokes(), 1);
  assert.match(f.ids.status.textContent, /Undid/);
  assert.equal(f.key(f.ids.board, "y", { ctrlKey: true }), true);
  assert.equal(f.strokes(), 0);
  assert.match(f.ids.status.textContent, /Redid/);
});

test("Sketch is routed, both prompts keep names while typing, and status is announced", () => {
  assert.match(pages, /const PAGES = new Set\(\[[^\]]*"sketch"/);
  for (const field of ["prompt", "regionPrompt"]) {
    assert.match(html, new RegExp('<input id="' + field + '"[^>]+aria-label="[^"]+"'));
  }
  assert.match(html, /id="status" role="status" aria-live="polite" aria-atomic="true"/);
});

test("Save waits for both HTTP success and a positive acknowledgment; footer stays independent", async () => {
  const f = await openBoard();
  f.save();
  assert.notEqual(f.ids.status.textContent, "Board saved.");
  assert.equal(f.flag(), "Saving board…");
  assert.equal(f.saves.length, 1);
  const req = f.saves[0];
  assert.equal(req.path, "/api/buzzy/art");
  assert.equal(req.options.credentials, "same-origin");
  assert.equal(req.options.keepalive, true);
  assert.equal(req.body.action, "save");
  assert.equal(req.body.jobId, "fixture");
  assert.equal(req.body.board.strokes[0].id, "road");
  f.ids.status.textContent = "Another action";
  req.respond();
  await settle();
  assert.equal(f.flag(), "Saved to project");
  assert.equal(f.ids.status.textContent, "Another action");
  assert.match(html, /id="savedFlag" role="status" aria-live="polite" aria-atomic="true"/);
  f.tick(2500);
  assert.equal(f.flag(), "");
});

test("rejection, failed or absent acknowledgment and network errors do not promise retries", async () => {
  for (const fail of [
    req => req.respond({ ok: true, saved: true }, false),
    req => req.respond({ ok: false, saved: true }),
    req => req.respond({ ok: true, saved: false }),
    req => req.respond(null),
    req => req.reject(new Error("offline")),
  ]) {
    const f = await openBoard();
    f.save();
    f.saves[0].respond();
    await settle();
    f.save();
    fail(f.saves[1]);
    await settle();
    f.tick(2500); // A stale success timer cannot erase a later failure.
    assert.equal(f.flag(), "Not saved. Choose Save to try again.");
    assert.equal(f.timers.size, 0);
    assert.equal(f.saves.length, 2);
    f.save();
    f.saves[2].respond();
    await settle();
    assert.equal(f.flag(), "Saved to project");
  }
});

test("edits in flight invalidate a stale reply; original autosave delay is preserved", async () => {
  const f = await openBoard();
  f.save();
  f.key(f.ids.board, "Delete");
  f.saves[0].respond();
  await settle();
  assert.equal(f.flag(), "Unsaved changes");
  assert.equal(f.saves.length, 1);
  f.tick(1200);
  assert.equal(f.saves.length, 2);
  assert.equal(f.saves[1].body.board.strokes.length, 0);
  f.saves[1].respond();
  await settle();
  assert.equal(f.flag(), "Saved to project");
  f.key(f.ids.board, "z", { ctrlKey: true });
  assert.equal(f.flag(), "Unsaved changes");
  assert.equal(f.timers.size, 0, "undo must not introduce a new autosave policy");
  f.save();
  f.key(f.ids.board, "y", { ctrlKey: true });
  f.saves[2].respond();
  await settle();
  assert.equal(f.flag(), "Unsaved changes");
});

test("repeated Save clicks coalesce; only the last queued result can confirm the board", async () => {
  const f = await openBoard();
  f.save();
  f.key(f.ids.board, "Delete");
  f.save();
  f.save();
  assert.equal(f.saves.length, 1);
  f.saves[0].respond();
  await settle();
  assert.equal(f.flag(), "Saving board…");
  assert.equal(f.saves.length, 2);
  assert.equal(f.saves[1].body.board.strokes.length, 0);
  f.saves[1].reject(new Error("offline"));
  await settle();
  assert.match(f.flag(), /^Not saved/);
  assert.equal(f.saves.length, 2);
  assert.equal(f.timers.size, 0);
});

test("moving an image while saving cannot mark the new position as saved", async () => {
  const f = await openBoard({ images: [{ id: "img", x: 10, y: 10, w: 80, h: 80, url: "/fixture/1" }] });
  f.save();
  f.ids.layers.lastChild.fire("pointerdown", { stopPropagation() {}, clientX: 0, clientY: 0 });
  f.window.fire("pointermove", { clientX: 25, clientY: 0 });
  f.window.fire("pointerup");
  f.saves[0].respond();
  await settle();
  assert.equal(f.flag(), "Unsaved changes");
  assert.equal(f.saves.length, 1);
  assert.equal(f.timers.size, 0);
  f.save();
  assert.equal(f.saves[1].body.board.images[0].x, 35);
  f.saves[1].respond();
  await settle();
  assert.equal(f.flag(), "Saved to project");
});

test("autosave during a long stroke cannot confirm the stroke that was not in its request", async () => {
  const f = await openBoard();
  f.line.fire("click");
  f.ids.board.fire("pointerdown", { clientX: 50, clientY: 40 });
  f.ids.board.fire("pointermove", { clientX: 150, clientY: 40 });
  f.tick(1200);
  assert.equal(f.saves[0].body.board.strokes.length, 1);
  f.saves[0].respond();
  await settle();
  assert.equal(f.flag(), "Unsaved changes");
  f.ids.board.fire("pointerup");
  assert.equal(f.flag(), "Unsaved changes");
  assert.equal(f.saves.length, 1);
  f.save();
  assert.equal(f.saves[1].body.board.strokes.length, 2);
  f.saves[1].respond();
  await settle();
  assert.equal(f.flag(), "Saved to project");
});

for (const ids of ["missing", "duplicate"]) {
  test(`reopened images with ${ids} IDs move and resize independently without changing the saved format`, async () => {
    const first = { x: 5, y: 20, w: 40, h: 40, url: "/fixture/1" };
    const second = { x: 210, y: 140, w: 110, h: 50, url: "/fixture/1" };
    const images = [first, second].map(im => ids === "duplicate" ? { ...im, id: "same" } : { ...im });
    const f = await openBoard({ images });
    function dragLast(resize, dx, dy) {
      const layer = f.ids.layers.lastChild;
      layer.fire("pointerdown", { stopPropagation() {}, target: resize ? layer.lastChild : layer, clientX: 0, clientY: 0 });
      f.window.fire("pointermove", { clientX: dx, clientY: dy });
      f.window.fire("pointerup");
    }
    dragLast(false, 35, 10);
    dragLast(true, 20, 15);
    f.save();
    const { board } = f.saves[0].body;
    assert.equal(board.version, 1);
    assert.deepEqual(board.images, [first, { ...second, x: 245, y: 150, w: 130, h: 65 }]);
    assert.equal(board.strokes[0].id, "road");
    f.saves[0].respond();
    await settle();
  });
}

test("hiding an unchanged reopened board never writes a stale snapshot", async () => {
  const f = await openBoard();
  f.document.hidden = true;
  f.document.fire("visibilitychange");
  f.window.fire("pagehide");
  assert.equal(f.saves.length, 0, "an unchanged board cannot overwrite another window's newer save");
  assert.equal(f.flag(), "");
});

test("hiding saves a local edit, but repeated hides do not write the same version again", async () => {
  const f = await openBoard();
  drawLine(f);
  f.document.hidden = true;
  f.document.fire("visibilitychange");
  f.window.fire("pagehide");
  assert.equal(f.saves.length, 1);
  assert.equal(f.saves[0].body.board.strokes.length, 2);
  f.saves[0].respond();
  await settle();
  f.tick(1200);
  f.window.fire("pagehide");
  assert.equal(f.saves.length, 1);
  assert.equal(f.flag(), "Saved to project");
});

test("failed background save stays dirty and retries on the next hide", async () => {
  const f = await openBoard();
  drawLine(f);
  f.window.fire("pagehide");
  assert.equal(f.saves.length, 1);
  f.saves[0].reject(new Error("synthetic write failure"));
  await settle();
  assert.match(f.flag(), /Not saved/);
  f.window.fire("pagehide");
  assert.equal(f.saves.length, 2);
  f.saves[1].respond();
  await settle();
  f.window.fire("pagehide");
  assert.equal(f.saves.length, 2);
});
