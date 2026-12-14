// node --test scripts/test-desktop-graph-history-ui.mjs
// Exercise the actual editor bootstrap and viewer with a synthetic DOM and GET responses.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/graph.html", import.meta.url), "utf8");
const viewer = readFileSync(new URL("../public/buzzy/graph-history.js", import.meta.url), "utf8");
const editor = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(m => m[1].includes("function loadList()"))[1];
const settle = () => new Promise(resolve => setImmediate(resolve));
const versions = { ok: true, revisions: [2, 1].map(revision => ({ revision, created_at: "2026-12-14T12:00:00Z" })) };
const detail = (revision, title = "Old draft") => ({
  ok: true, revision, spec: {
    title, description: "<em>literal</em>",
    nodes: [{ key: "x", kind: "agent", title: "Write", config: { prompt: "private" } }, { key: "y", kind: "gate" }],
    edges: [{ from: "x", to: "y", kind: "gate" }],
  },
});

async function fixture(hostname = "127.0.0.1", beezilla = {}) {
  let repaint;
  const requests = [];
  const document = {
    createElement: tag => new Element(tag), getElementById: id => ids[id], querySelectorAll: () => [],
  };
  class Element {
    constructor(tag, id) { Object.assign(this, { tag, id, attrs: {}, events: {}, children: [], text: "" }); }
    setAttribute(name, value) { this.attrs[name] = value; }
    getAttribute(name) { return this.attrs[name]; }
    addEventListener(name, cb) { this.events[name] = cb; }
    fire(name) { this.events[name](); }
    focus() { document.activeElement = this; }
    append(...els) { this.children.push(...els); }
    replaceChildren(...els) { this.children = els; }
    set textContent(s) { this.text = s; this.children = []; }
    get textContent() { return this.text + this.children.map(c => c.textContent).join(" "); }
    showModal() { this.open = true; }
    close() { this.open = false; this.fire("close"); }
    insertAdjacentHTML() {} // The editor boots with an empty canvas.
    set innerHTML(markup) {
      if (this.id === "edges") return;
      assert.equal(this.id, "list", "Only the existing editor can use innerHTML");
      this.children = [...markup.matchAll(/class="gl" data-g="([^"]+)">([^<]*)<br>/g)].map(([, id, title]) => {
        const link = new Element("a");
        link.firstChild = { textContent: title };
        link.setAttribute("data-g", id);
        link.after = button => this.children.splice(this.children.indexOf(link) + 1, 0, button);
        return link;
      });
      if (repaint) queueMicrotask(repaint);
    }
    querySelectorAll(s) { return [".gl", "a.gl[data-g]"].includes(s) ? this.children.filter(c => c.tag === "a") : []; }
    querySelector(s) { return this.children.find(c => '[data-history-for="' + c.attrs["data-history-for"] + '"]' === s); }
  }
  const ids = Object.fromEntries([...html.matchAll(/<(\w+)[^>]*\bid="([\w-]+)"[^>]*>/g)]
    .map(([tag, type, id]) => [id, Object.assign(new Element(type, id), { hidden: tag.includes(" hidden") })]));
  const fetch = (path, options) => {
    if (path === "/api/buzzy/assets?limit=1") return Promise.resolve({ status: 200 });
    if (path === "/api/buzzy/graphs?limit=20") return Promise.resolve({ json: () => ({
      ok: true, graphs: [{ id: "graph_A", title: "Build", version: 2, nodes: 2 }, { id: "graph_B", title: "Edit", version: 1, nodes: 1 }],
    }) });
    return new Promise((resolve, reject) => requests.push({ path, options, reject,
      respond: (body, status = 200) => resolve({ ok: status === 200, status, json: () => body }),
    }));
  };
  const context = {
    window: { location: { hostname }, beezilla }, document, fetch, AbortController, setTimeout, clearTimeout,
    MutationObserver: class { constructor(cb) { this.cb = cb; } observe(target) { assert.equal(target, ids.list); repaint = this.cb; } },
  };
  runInNewContext(editor, context);
  runInNewContext(viewer, context);
  await settle();
  ids.title.value = "Unsaved draft";
  return {
    ...ids, document, requests, repaint, trigger: () => ids.list.children[1],
    choose(n) { ids.historySelect.value = String(n); ids.historySelect.fire("change"); },
  };
}

test("native labelled dialog and preview, desktop bridge and loopback both required", async () => {
  assert.match(html, /<script src="\/buzzy\/graph-history.js"><\/script>/);
  assert.match(html, /<dialog id="workflowHistory" aria-labelledby="historyTitle" aria-describedby="historyHelp"/);
  assert.match(html, /<label for="historySelect">Saved version<\/label>/);
  assert.match(html, /id="historyStatus" role="status" aria-live="polite"/);
  assert.match(html, /id="historyPreview"[^>]*tabindex="0" hidden/);
  for (const f of [await fixture("example.org"), await fixture("localhost", null)]) {
    assert.equal(f.list.children.length, 2);
    assert.equal(f.requests.length, 0);
  }
});

test("history opens on demand, lists then reads only the selected snapshot, never changes draft", async () => {
  const f = await fixture();
  f.repaint();
  assert.equal(f.list.children.length, 4);
  assert.equal(f.requests.length, 0);
  assert.equal(f.trigger().getAttribute("aria-label"), "Saved versions for Build");
  assert.equal(f.trigger().getAttribute("aria-haspopup"), "dialog");
  f.trigger().fire("click");
  assert.equal(f.document.activeElement, f.historyClose);
  assert.equal(f.workflowHistory.open, true);
  f.requests[0].respond(versions);
  await settle();
  assert.equal(f.historyChoices.hidden, false);
  assert.deepEqual(f.historySelect.children.map(o => o.value), ["", "2", "1"]);
  assert.equal(f.requests.length, 1);
  f.choose(1);
  f.requests[1].respond(detail(1, "<b>Old</b>"));
  await settle();
  assert.equal(f.historyPreview.hidden, false);
  assert.match(f.historyPreview.textContent, /<b>Old<\/b>.*<em>literal<\/em>.*Write to y \(gate\)/);
  assert.doesNotMatch(f.historyPreview.textContent, /private/);
  assert.deepEqual(f.requests.map(r => r.path), ["/api/buzzy/graphs/graph_A/revisions", "/api/buzzy/graphs/graph_A/revisions/1"]);
  for (const { options } of f.requests) {
    assert.equal(options.method, "GET");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
  }
  f.historyClose.fire("click");
  assert.equal(f.document.activeElement, f.trigger());
  assert.equal(f.historySelect.children.length, 0);
  assert.equal(f.historyPreview.textContent, "");
  assert.equal(f.title.value, "Unsaved draft");
});

test("empty, signed out, offline, invalid and unavailable results leave no stale data", async () => {
  const f = await fixture();
  for (const [body, code, message] of [
    [{ ok: true, revisions: [] }, 200, /No saved versions/], [null, 401, /Sign in/],
    [null, 0, /reopen/], [{ ok: true, revisions: [{ revision: -1 }] }, 200, /reopen/],
  ]) {
    f.trigger().fire("click");
    if (code) f.requests.at(-1).respond(body, code);
    else f.requests.at(-1).reject(new Error("offline"));
    await settle();
    assert.match(f.historyStatus.textContent, message);
    assert.equal(f.historyChoices.hidden, true);
    f.workflowHistory.close();
  }
  f.trigger().fire("click");
  f.requests.at(-1).respond(versions);
  await settle();
  for (const [n, response, code] of [[2, detail(1), 200], [1, null, 404]]) {
    f.choose(n);
    f.requests.at(-1).respond(response, code);
    await settle();
    assert.match(f.historyStatus.textContent, /unavailable/);
    assert.equal(f.historyPreview.hidden, true);
  }
  f.workflowHistory.close();
});

test("late responses after switching or closing cannot replace a preview; refocus a repainted link", async () => {
  const f = await fixture();
  f.trigger().fire("click");
  f.requests[0].respond(versions);
  await settle();
  f.choose(1);
  f.choose(2);
  assert.ok(f.requests[1].options.signal.aborted);
  f.requests[2].respond(detail(2, "Latest"));
  await settle();
  f.requests[1].respond(detail(1));
  await settle();
  assert.match(f.historyPreview.textContent, /Latest/);
  f.choose(1);
  f.list.innerHTML = '<a class="gl" data-g="graph_A">Renamed<br></a><a class="gl" data-g="../bad">Ignore<br></a>';
  await settle();
  assert.equal(f.list.children.length, 3);
  f.workflowHistory.close(); // same close event as native Escape
  assert.equal(f.document.activeElement, f.trigger());
  assert.ok(f.requests[3].options.signal.aborted);
  f.trigger().fire("click");
  f.requests[3].respond(detail(1));
  f.requests[4].respond({ ok: true, revisions: [] });
  await settle();
  assert.equal(f.historyPreview.hidden, true);
  assert.equal(f.historyPreview.textContent, "");
  f.list.innerHTML = "";
  f.workflowHistory.close();
  assert.equal(f.document.activeElement, f.new);
});
