// node --test scripts/test-desktop-library-filter.mjs
// Exercise the desktop Library and CSV script together with synthetic cards only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const read = path => readFileSync(new URL("../public/buzzy/" + path, import.meta.url), "utf8");
const html = read("index.html");
const source = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join("\n");
const tick = () => new Promise(resolve => setImmediate(resolve));
const ok = data => ({ ok: true, json: async () => data });
const csv = "Name,Total\nA,8";
const items = [
  { id: 7, filename: "May.csv", bytes: Buffer.byteLength(csv) },
  { id: 8, filename: "June.pdf", job_title: "Not a filename", bytes: 5 },
];

function library() {
  const jobs = [
    { id: "a1", title: "May schedule", companyId: "a" },
    { id: "a2", title: "Travel", companyId: "a" },
    { id: "b1", title: "Other workspace", companyId: "b" },
  ];
  const docs = Object.fromEntries(jobs.map(j => [j.id, [{ name: "private.md", md: "Body only", createdAt: 1 }]]));
  const companies = {
    ready: () => true, list: () => [{ id: "a" }, { id: "b" }],
    activeId: () => "a", active: () => ({ name: companies.activeId() }), onChange(fn) { this.refresh = fn; },
  };
  const ids = new Map();
  const document = { createElement: node, getElementById: id => id === "app" ? app : ids.get(id),
    querySelector: () => null, querySelectorAll: () => [] };
  function node(tag) {
    return {
      tag, style: {}, children: [], value: "", hidden: false, textContent: "",
      get isConnected() { return this === app || !!this.parent?.isConnected; },
      contains(n) { return this === n || this.children.some(child => child.contains(n)); },
      append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } },
      appendChild(n) { this.append(n); if (n.id) ids.set(n.id, n); },
      remove() { this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; },
      replaceWith(n) { n.parent = this.parent; n.parent.children[n.parent.children.indexOf(this)] = n; this.parent = null; },
      getAttribute(k) { return this[k]; }, setAttribute(k,v) { this[k] = v; },
      addEventListener(k, handler) { this["on" + k] = handler; },
      showModal() { this.open = true; }, close() { this.open = false; this.onclose(); },
      focus() { if (!this.hidden) document.activeElement = this; },
      setSelectionRange(a,b) { this.selectionStart = a; this.selectionEnd = b; },
      set innerHTML(markup) {
        for (const child of this.children) child.parent = null;
        this.children = [];
        this.markup = markup;
        if (this === app) {
          ids.clear();
          document.activeElement = null;
          for (const [, tag, id] of markup.matchAll(/<(\w+)[^>]*\bid='([^']+)'/g))
            this.appendChild(Object.assign(node(tag), { id }));
          for (const [, id] of markup.matchAll(/data-folder='([^']+)'/g))
            this.append(Object.assign(node("button"), { "data-folder": id }));
        } else {
          for (const [, href] of markup.matchAll(/<a class='docfolder'[^>]* href='([^']+)'/g))
            this.append(Object.assign(node("a"), { href }));
        }
      },
      querySelector: () => null,
      querySelectorAll(selector) {
        if (selector === ".docfolder[data-folder]") return this.children.filter(n => n["data-folder"]);
        if (selector === "a.docfolder") return this.children.filter(n => n.tag === "a");
        return [];
      },
    };
  }
  const app = node("main"), calls = [], requests = [], writes = [];
  const location = { hostname: "127.0.0.1", pathname: "/buzzy/library", search: "" };
  const context = {
    document, window: { location, BZCompanies: companies, beezilla: {} }, location, BZCompanies: companies,
    URLSearchParams, AbortController, TextDecoder,
    localStorage: {
      getItem: key => JSON.stringify({ "beezilla-jobs-v1": { jobs }, bz_docs_v1: docs }[key]),
      setItem(...args) { writes.push(args); },
    },
    async fetch(url, options) {
      calls.push({ url, options });
      if (url === "/api/buzzy/assets") return new Promise((resolve, reject) => requests.push({ resolve, reject }));
      if (url === "/api/buzzy/assets/7") return new Response(csv);
      return { ok: false };
    },
  };
  runInNewContext(read("library-csv.js"), context);
  runInNewContext(source, context);
  const input = () => ids.get("docsSearch");
  assert.ok(input(), "Library has a search input");
  const type = value => { const el = input(); el.value = value; el.oninput(); };
  return {
    app, companies, document, input, type, calls, requests, writes, location, get: id => ids.get(id),
    folders: () => app.querySelectorAll(".docfolder[data-folder]"),
    shelf: () => ids.get("serverFiles").children, status: () => app.children.find(n => n.tag === "output" && !n.id).textContent,
    result: () => ids.get("docsSearchResult").textContent,
  };
}

test("labelled filter, Escape and Clear stay local and restore all visible folder cards", () => {
  const f = library(), input = f.input(), clear = f.get("docsSearchClear");
  assert.match(f.app.markup, /<label for='docsSearch'>[^<]+<\/label>/);
  assert.match(f.app.markup, /<input id='docsSearch' type='search' autocomplete='off'/);
  assert.match(f.app.markup, /<output id='docsSearchResult' aria-live='polite' aria-atomic='true'/);
  assert.match(html, /\.docs-folders > \[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
  const counts = [f.calls.length, f.writes.length];
  assert.equal(clear.hidden, true);
  input.focus();
  f.type("  MAY  ");
  assert.deepEqual(f.folders().map(n => n.hidden), [false,true]);
  assert.equal(f.input(), input);
  assert.equal(clear.hidden, false);
  for (const term of ["Other workspace", "private.md", "Body only", "<b>unique-term</b>"]) {
    f.type(term);
    assert.match(f.result(), /No matches in loaded names/);
    assert.ok(f.folders().every(n => n.hidden));
    assert.doesNotMatch(f.app.markup + f.result(), /unique-term/);
  }
  let prevented = 0;
  const event = { key: "Escape", preventDefault() { prevented++; } };
  input.onkeydown({ ...event, isComposing: true });
  assert.notEqual(input.value, "");
  input.onkeydown(event);
  assert.equal(prevented, 1);
  assert.equal(input.value, "");
  assert.equal(f.result(), "");
  assert.ok(f.folders().every(n => !n.hidden));
  f.type("travel"); clear.focus(); clear.onclick();
  assert.equal(f.document.activeElement, input);
  assert.equal(clear.hidden, true);
  assert.equal(input.value, "");
  assert.deepEqual([f.calls.length, f.writes.length], counts);
  assert.equal(f.location.search, "");
});

test("pending and partial session data uses the latest query, not metadata or another page", async () => {
  const f = library(), input = f.input();
  input.focus();
  f.type("May"); f.type("jUne");
  assert.match(f.status(), /Looking for files/);
  f.requests[0].resolve(ok({ items, files: 253 }));
  await tick();
  assert.match(f.status(), /Loaded 2 of 253 files/);
  assert.equal(f.input(), input);
  assert.equal(f.document.activeElement, input);
  assert.deepEqual(f.shelf().map(n => n.hidden), [true,false]);
  assert.match(f.result(), /1 match/);
  f.type("Not a filename");
  assert.match(f.result(), /No matches/);
  assert.ok(f.shelf().every(n => n.hidden));
  f.type("May");
  assert.match(f.result(), /2 matches/);
  assert.equal(f.requests.length, 1);
  assert.equal(f.calls.filter(c => c.url.startsWith("/api/buzzy/assets")).length, 1);
});

test("sign-in, offline and empty session states are independent of the filter", async () => {
  for (const [reply, expected] of [[{ ok: false, status: 401 }, /Sign in/], [null, /could not be loaded/], [ok({ items: [] }), /No files/]]) {
    const f = library();
    f.type("missing");
    if (reply) f.requests[0].resolve(reply); else f.requests[0].reject(Error("private"));
    await tick();
    assert.match(f.result(), /No matches/);
    assert.match(f.status(), expected);
    f.type("Travel");
    assert.match(f.result(), /1 match/);
    assert.match(f.status(), expected);
    assert.equal(f.requests.length, 1);
  }
});

test("a refreshed grid restores the caret and ignores a detached reply; a workspace switch clears the text", async () => {
  const f = library();
  f.input().focus(); f.type("May"); f.input().setSelectionRange(1,2);
  f.companies.refresh();
  assert.equal(f.input().value, "May");
  assert.equal(f.document.activeElement, f.input());
  assert.deepEqual([f.input().selectionStart, f.input().selectionEnd], [1,2]);
  f.requests[1].resolve(ok({ items: [items[1]] }));
  await tick();
  f.requests[0].resolve(ok({ items }));
  await tick();
  assert.equal(f.shelf().length, 1);
  assert.ok(f.shelf()[0].hidden);
  assert.match(f.result(), /1 match/);
  assert.match(f.status(), /1 file listed/);
  f.companies.activeId = () => "b";
  f.companies.refresh();
  assert.equal(f.input().value, "");
  assert.deepEqual(f.folders().map(n => n["data-folder"]), ["b1"]);
});

test("Back retains the query, filtered grid and focus on the matching folder", () => {
  const f = library();
  f.type("travel");
  f.folders()[1].onclick();
  assert.equal(f.document.activeElement.id, "docsFolderTitle");
  f.get("docsBackFolders").onclick();
  assert.equal(f.input().value, "travel");
  assert.deepEqual(f.folders().map(n => n.hidden), [true,false]);
  assert.equal(f.document.activeElement, f.folders()[1]);
});

test("filter toggles the entire CSV card; no detached Preview button, modal replacement or extra read", async () => {
  const f = library();
  f.requests[0].resolve(ok({ items }));
  await tick();
  const card = f.shelf()[0], opener = card.children[1];
  assert.equal(card.className, "csv-card");
  f.type("pdf");
  assert.equal(card.hidden, true);
  f.type("csv");
  assert.equal(card.hidden, false);
  assert.equal(f.shelf()[0].children[1], opener);
  await opener.onclick();
  const modal = f.shelf().find(n => n.tag === "dialog");
  const table = modal.children.at(-1).children[0];
  assert.equal(table.tag, "table");
  f.type("May");
  assert.equal(modal.open, true);
  assert.equal(modal.isConnected, true);
  assert.equal(modal.children.at(-1).children[0], table);
  assert.equal(f.document.activeElement, modal.children[0]);
  modal.close();
  assert.equal(f.document.activeElement, opener);
  assert.deepEqual(f.calls.filter(c => c.url.startsWith("/api/buzzy/assets")).map(c => c.url),
    ["/api/buzzy/assets", "/api/buzzy/assets/7"]);
});
