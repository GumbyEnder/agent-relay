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
  const downloads = [];
  const urls = new Map();
  const document = {
    createElement: tag => new Element(tag), getElementById: id => ids[id], querySelectorAll: () => [],
  };
  class Element {
    constructor(tag, id) { Object.assign(this, { tag, id, attrs: {}, events: {}, children: [], text: "" }); }
    setAttribute(name, value) { this.attrs[name] = value; }
    getAttribute(name) { return this.attrs[name]; }
    addEventListener(name, cb) { this.events[name] = cb; }
    fire(name, event = { isTrusted: true }) { this.events[name](event); }
    focus() { document.activeElement = this; }
    get isConnected() { return ids.historyPreview.children.includes(this); }
    click() {
      assert.equal(this.tag, "a");
      assert.ok(urls.has(this.href));
      downloads.push({ name: this.download, blob: urls.get(this.href) });
    }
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
    window: { location: { hostname }, beezilla }, document, fetch, AbortController, clearTimeout,
    Blob, URL: {
      createObjectURL(blob) { const url = "blob:fixture-" + downloads.length; urls.set(url, blob); return url; },
      revokeObjectURL(url) { urls.delete(url); },
    },
    setTimeout: (fn, ms) => ms === 1000 ? setImmediate(fn) : setTimeout(fn, ms),
    MutationObserver: class { constructor(cb) { this.cb = cb; } observe(target) { assert.equal(target, ids.list); repaint = this.cb; } },
  };
  runInNewContext(editor, context);
  runInNewContext(viewer, context);
  await settle();
  ids.title.value = "Unsaved draft";
  return {
    ...ids, document, requests, downloads, urls, repaint, trigger: () => ids.list.children[1],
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

const modern = () => ({
  ok: true, revision: 2, spec: {
    schema: "beezilla/orchestration", schemaVersion: 1, name: "Résumé", entry: "n_start",
    description: "Private description", params: [{ name: "secret-param" }], meta: { owner: "secret-owner" },
    nodes: [
      { id: "n_start", name: "Begin", type: "start" },
      { id: "n_agent", name: "Edit", type: "agent", config: { prompt: "secret-prompt", needsApproval: true } },
      { id: "n_gate", name: "Review", type: "approval", config: { approver: "secret-approver" } },
      { id: "n_end", name: "Done", type: "end", notes: "secret-notes" },
    ],
    edges: [
      { id: "e1", from: { node: "n_start", port: "out" }, to: { node: "n_agent", port: "in" } },
      { id: "e2", from: { node: "n_agent", port: "out" }, to: { node: "n_gate", port: "in" }, condition: "secret-expression" },
      { id: "e3", from: { node: "n_gate", port: "approved" }, to: { node: "n_end", port: "in" } },
      { id: "e4", from: { node: "n_gate", port: "rejected" }, to: { node: "n_agent", port: "in" } },
    ],
  },
});

async function openVersion(f, snapshot) {
  f.trigger().fire("click");
  f.requests.at(-1).respond(versions);
  await settle();
  f.choose(snapshot.revision);
  f.requests.at(-1).respond(snapshot);
  await settle();
}

test("read v1 routes as plain text and download only the visible outline on request", async () => {
  const f = await fixture();
  const snapshot = modern();
  const before = JSON.stringify(snapshot);
  await openVersion(f, snapshot);
  assert.equal(f.historyPreview.hidden, false);
  assert.match(f.historyPreview.textContent, /Starts at: Begin/);
  assert.match(f.historyPreview.textContent, /Edit \(agent, approval flag set\)/);
  assert.match(f.historyPreview.textContent, /Review to Done \(if approved\)/);
  assert.match(f.historyPreview.textContent, /Review to Edit \(if rejected\)/);
  assert.doesNotMatch(f.historyPreview.textContent, /secret-|undefined/);
  assert.equal(f.downloads.length, 0);
  const button = f.historyPreview.children.find(x => x.tag === "button");
  assert.equal(button.type, "button");
  assert.equal(button.getAttribute("aria-describedby"), "outlineHelp");
  assert.match(button.textContent, /Download text outline/);
  button.fire("click", { isTrusted: false });
  assert.equal(f.downloads.length, 0);
  button.fire("click");
  await settle();
  assert.equal(f.downloads.length, 1);
  assert.equal(f.downloads[0].name, "workflow-version-2.txt");
  assert.match(f.downloads[0].blob.type, /^text\/plain/);
  const file = await f.downloads[0].blob.text();
  assert.match(file, /Version 2: Résumé/);
  assert.match(file, /Edit to Review \(conditional\)/);
  assert.match(file, /Review to Done \(if approved\)/);
  assert.doesNotMatch(file, /Private description|secret-|n_agent|n_gate|undefined/);
  assert.equal(f.urls.size, 0);
  assert.equal(JSON.stringify(snapshot), before);
  assert.equal(f.title.value, "Unsaved draft");
  assert.deepEqual(f.requests.map(r => r.options.method), ["GET", "GET"]);
});

test("legacy gates and duplicate names remain distinct; stale buttons cannot export a switched draft", async () => {
  const f = await fixture();
  const snapshot = detail(1, "../draft\nOne");
  snapshot.spec.nodes[1].title = "Write";
  await openVersion(f, snapshot);
  const button = f.historyPreview.children.find(x => x.tag === "button");
  button.fire("click");
  assert.equal(f.downloads[0].name, "workflow-version-1.txt");
  const file = await f.downloads[0].blob.text();
  assert.match(file, /Version 1: \.\.\/draft One\n/);
  assert.match(file, /Write \(step 1\) to Write \(step 2\) \(gate\)/);
  assert.doesNotMatch(file, /private|literal/);
  f.choose(2);
  button.fire("click");
  f.requests.at(-1).respond(modern());
  await settle();
  button.fire("click");
  f.workflowHistory.close();
  button.fire("click");
  assert.equal(f.downloads.length, 1);
  assert.equal(f.urls.size, 0);
});

test("unsupported and broken snapshots show a reason, never a partial outline or download", async () => {
  const f = await fixture();
  for (const [snapshot, breakSpec, reason] of [
    [detail(1), s => s.edges[0].to = "absent", /missing step/],
    [detail(1), s => s.nodes[0].key = "y", /duplicated/],
    [detail(1), s => s.nodes[0].kind = "tool", /unsupported/],
    [detail(1), s => s.schemaVersion = 5, /format is not supported/],
    [modern(), s => s.schemaVersion = 2, /format is not supported/],
    [modern(), s => s.entry = "absent", /starting step/],
    [modern(), s => s.nodes.push(s.nodes[0]), /duplicated/],
    [modern(), s => s.edges.push(s.edges[0]), /duplicated/],
    [modern(), s => s.edges[2].from.port = "out", /unsupported route/],
    [modern(), s => s.edges[0].to.port = "back", /unsupported route/],
  ]) {
    breakSpec(snapshot.spec);
    await openVersion(f, snapshot);
    assert.match(f.historyStatus.textContent, reason);
    assert.equal(f.historyPreview.hidden, true);
    assert.equal(f.historyPreview.children.length, 0);
    f.workflowHistory.close();
    assert.equal(f.title.value, "Unsaved draft");
  }
  assert.equal(f.downloads.length, 0);
});

test("size limits never truncate or offer an oversized text download", async () => {
  const f = await fixture();
  const large = detail(1);
  large.spec.nodes[0].title = "葉".repeat(160);
  large.spec.nodes[1].title = "星".repeat(160);
  large.spec.edges = Array(2000).fill(large.spec.edges[0]);
  await openVersion(f, large);
  assert.equal(f.historyPreview.hidden, false);
  f.historyPreview.children.find(x => x.tag === "button").fire("click");
  assert.match(f.historyStatus.textContent, /over 1 MB/);
  assert.equal(f.downloads.length, 0);
  assert.equal(f.urls.size, 0);
  f.workflowHistory.close();
  for (const [change, reason] of [
    [s => s.title = "x".repeat(161), /too long/],
    [s => s.nodes = Array(201).fill(s.nodes[0]), /200 steps/],
    [s => s.edges = Array(2001).fill(s.edges[0]), /2,000 connections/],
  ]) {
    const snapshot = detail(1);
    change(snapshot.spec);
    await openVersion(f, snapshot);
    assert.equal(f.historyPreview.hidden, true);
    assert.match(f.historyStatus.textContent, reason);
    f.workflowHistory.close();
  }
});
