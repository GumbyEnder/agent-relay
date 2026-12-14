// node --test scripts/test-desktop-library-file-status.mjs
// Real Library list rendering with deferred, synthetic responses only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/index.html", import.meta.url), "utf8");
const section = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
const code = section("function escHtml(s)", "function goDocs()") +
  section("function renderServerFiles(app)", "function goPick()");
const tick = () => new Promise(resolve => setImmediate(resolve));
const file = { id: 8, filename: "fixture.csv", bytes: 10 };
const ok = data => ({ ok: true, json: async () => data });

function setup() {
  const focus = {}, nodes = [], calls = [], previews = [];
  const app = {
    appendChild(el) { nodes.push(el); el.isConnected = true; },
    querySelector() { return app.empty; },
  };
  const document = {
    activeElement: focus,
    createElement(tag) {
      return { tag, style: {}, textContent: "", innerHTML: "", focus() { document.activeElement = this; } };
    },
  };
  const context = {
    document, window: { BZLibraryCsv(holder, items) { previews.push({ holder, items }); } },
    fetch(url, opts) {
      return new Promise((resolve, reject) => calls.push({ url, opts, resolve, reject }));
    },
  };
  runInNewContext(code, context);
  function render() {
    for (const el of nodes.splice(0)) el.isConnected = false;
    app.empty = { textContent: "No documents yet.", remove() { app.empty = null; } };
    context.renderServerFiles(app);
    const holder = nodes.find(el => el.id === "serverFiles");
    const status = nodes.find(el => el.tag === "output");
    return { holder, status, request: calls.at(-1), message: () => status?.textContent || holder.innerHTML };
  }
  return { render, app, calls, previews, document, focus };
}

test("loading, empty and limited lists use one polite status without moving focus", async () => {
  for (const [data, expected] of [
    [{ items: [], files: 0 }, /No files from your sessions/],
    [{ items: [file], files: 1 }, /1 file listed/],
    [{ items: [file], files: 203 }, /Showing 1 of 203 files/],
  ]) {
    const f = setup(), view = f.render();
    assert.equal(view.status?.ariaLive, "polite");
    assert.equal(view.status.ariaAtomic, "true");
    assert.match(view.message(), /Looking for files/);
    view.request.resolve(ok(data));
    await tick();
    assert.match(view.message(), expected);
    assert.equal(f.document.activeElement, f.focus);
    assert.equal(f.calls.length, 1);
    assert.equal(view.request.url, "/api/buzzy/assets");
    assert.equal(view.request.opts.credentials, "same-origin");
    assert.equal(view.request.opts.method ?? "GET", "GET");
    assert.equal(f.previews.length, data.items.length);
    if (data.items.length) assert.match(view.holder.innerHTML, /fixture\.csv/);
  }
});

test("a signed-out session is distinct from an empty list, without echoing response data", async () => {
  const f = setup(), view = f.render();
  view.request.resolve({ ok: false, status: 401, json: () => { throw new Error("private"); } });
  await tick();
  assert.match(view.message(), /Sign in/);
  assert.doesNotMatch(view.message(), /private|No files/);
  assert.ok(f.app.empty);
});

test("offline, HTTP and malformed replies never claim there are no files", async () => {
  for (const response of [null, { ok: false, status: 500 }, { ok: true, json: async () => { throw Error("private"); } },
    ok({ items: {} }), ok({ ok: false, items: [] }), ok({ items: [], files: 4 })]) {
    const f = setup(), view = f.render();
    if (!response) view.request.reject(Error("private")); else view.request.resolve(response);
    await tick();
    assert.match(view.message(), /could not be loaded.*Reload/i);
    assert.doesNotMatch(view.message(), /private|No files/);
    assert.equal(f.previews.length, 0);
    assert.equal(f.document.activeElement, f.focus);
    assert.ok(f.app.empty);
  }
});

test("a stale session-files reply cannot remove the new view's empty state or bind previews", async () => {
  const f = setup(), old = f.render(), current = f.render();
  current.request.resolve(ok({ items: [] }));
  await tick();
  const message = current.message(), empty = f.app.empty;
  old.request.resolve(ok({ items: [file] }));
  await tick();
  assert.equal(f.app.empty, empty);
  assert.equal(current.message(), message);
  assert.equal(f.previews.length, 0);
  assert.doesNotMatch(current.holder.innerHTML, /fixture/);
});
