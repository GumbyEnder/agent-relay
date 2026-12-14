// node --test scripts/test-desktop-library-keyboard.mjs
// Run the local Library renderer; never load a user profile or contact a server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const html = read("public/buzzy/index.html");
const route = read("src/lib/buzzy/pages.nitro.ts");

function library(navigator = {}) {
  const jobs = [
    { id: "first", title: "First", companyId: "a" },
    { id: "other", title: "Elsewhere", companyId: "b" },
    { id: "Sam's & Co", title: "Notes & plans", companyId: "a" },
  ];
  const docs = Object.fromEntries(jobs.map(({ id }) => [id, [{ name: "notes.md", md: "ok", createdAt: 1 }]]));
  const companies = { ready: () => true, list: () => ["a", "b"], active: () => ({ name: "A" }), activeId: () => "a", onChange() {} };
  const el = (id) => ({ id, focus() { app.focused = this; } });
  const app = {
    appendChild() {},
    set innerHTML(markup) {
      this.markup = markup;
      this.focused = null;
      this.ids = new Map([...markup.matchAll(/\bid='([^']+)'/g)].map(([, id]) => [id, el(id)]));
      const actions = (attr) => [...markup.matchAll(new RegExp(attr + "='([^']*)'", "g"))].map(([, name]) => ({
        ...el(name), getAttribute: (key) => key === attr ? name : null,
      }));
      this.open = actions("data-open");
      this.names = actions("data-doc");
      this.folders = [...markup.matchAll(/<(\w+)[^>]*data-folder='([^']*)'[^>]*>/g)].map(([tag, , encoded]) => {
        const id = encoded.replaceAll("&#39;", "'").replaceAll("&amp;", "&");
        return { ...el(id), tag, getAttribute: (key) => key === "data-folder" ? id : null };
      });
    },
    querySelectorAll(selector) {
      if (selector === ".docfolder[data-folder]") return this.folders;
      if (selector === "[data-open]") return this.open;
      if (selector === ".di-name") return this.names;
      return [];
    },
  };
  // Run the real /buzzy/library scripts with isolated in-memory data and no account menu.
  const source = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
  const location = { pathname: "/buzzy/library", search: "" };
  runInNewContext(source, {
    navigator, setTimeout() {},
    document: {
      getElementById: (id) => id === "app" ? app : app.ids?.get(id),
      querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}),
    },
    localStorage: {
      getItem: (key) => JSON.stringify({ "beezilla-jobs-v1": { jobs }, bz_docs_v1: docs }[key]),
      setItem() {},
    },
    fetch: async () => ({ ok: false }), // Offline: no network, no server files.
    location, URLSearchParams, window: { location, BZCompanies: companies }, BZCompanies: companies,
  });
  return { app, docs, companies };
}

test("the desktop Library route identifies itself and exposes native keyboard controls", () => {
  assert.match(route, /name === "library" \? "index"/);
  const { app } = library();
  assert.equal(app.folders.length, 2);
  for (const card of app.folders) {
    assert.match(card.tag, /^<button type='button'/);
    assert.doesNotMatch(card.tag, /\b(?:tabindex|disabled|hidden)\b/);
  }
  assert.doesNotMatch(app.markup, /Elsewhere/);
  assert.match(html, /<title>BeeZilla — Library<\/title>/);
  assert.match(html, /\.docfolder:focus-visible[^{]*\{[^}]*outline:/);
});

test("activation opens the chosen folder and Back restores focus by ID, not position", () => {
  const { app, docs } = library();
  app.folders[1].onclick();
  assert.match(app.markup, /<h1[^>]*tabindex='-1'[^>]*>Notes &amp; plans<\/h1>/);
  assert.equal(app.focused?.id, "docsFolderTitle");
  delete docs.first;
  app.ids.get("docsBackFolders").onclick();
  assert.equal(app.focused?.id, "Sam's & Co");
  assert.equal(app.focused, app.folders[0]);
});

test("a folder that disappeared while open does not strand focus", () => {
  const { app, docs } = library();
  app.folders[0].onclick();
  delete docs.first;
  app.ids.get("docsBackFolders").onclick();
  assert.equal(app.focused?.id, "docsBackJobs");
});

function versions(navigator) {
  const { app, docs } = library(navigator);
  docs.first = [
    { name: "notes-v10.md", md: "Newer draft", createdAt: 2 },
    { name: "notes-v1.md", md: "Original draft", createdAt: 1 },
  ];
  app.folders[0].onclick();
  return { app, docs };
}

test("opening an older version focuses its heading and Back finds that version after a reorder", () => {
  const { app, docs } = versions();
  app.open[1].focus();
  app.open[1].onclick();
  assert.match(app.markup, /Original draft/);
  assert.equal(app.focused?.id, "docsDocumentTitle");
  assert.match(app.markup, /<h1[^>]*tabindex='-1'[^>]*>notes-v1\.md<\/h1>/);
  docs.first.reverse();
  app.ids.get("docsBackList").onclick();
  assert.equal(app.focused, app.open[0]);
  assert.equal(app.focused.id, "notes-v1.md");
});

test("the filename shortcut shares the focus path; a removed version returns to the folder heading", () => {
  const { app, docs } = versions();
  app.names[0].onclick();
  assert.match(app.markup, /Newer draft/);
  assert.equal(app.focused?.id, "docsDocumentTitle");
  docs.first.shift();
  app.ids.get("docsBackList").onclick();
  assert.equal(app.focused?.id, "docsFolderTitle");
});

test("if the selected document vanished before opening, focus stays in the folder", () => {
  const { app, docs } = versions();
  docs.first.pop();
  app.open[1].onclick();
  assert.equal(app.focused?.id, "docsFolderTitle");
  assert.doesNotMatch(app.markup, /Original draft/);
});

test("Back never restores focus to a previous company's document after a scope change", () => {
  const { app, companies } = library();
  app.folders[0].onclick();
  app.open[0].onclick();
  companies.activeId = () => "b";
  app.ids.get("docsBackList").onclick();
  assert.deepEqual(app.folders.map((folder) => folder.id), ["other"]);
  assert.equal(app.focused?.id, "docsBackJobs");
});

function copyView(clipboard) {
  const { app } = versions({ clipboard });
  app.open[1].onclick();
  const button = app.ids.get("docCopy");
  button.focus();
  return {
    app, button, press: () => button.onclick({ target: button }),
    status: () => app.ids.get("docCopyStatus")?.textContent || "",
  };
}

test("Copy text waits for a confirmed write and announces the result without moving focus", async () => {
  const writes = [];
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const view = copyView({ writeText(text) { writes.push(text); return pending; } });
  const operation = view.press();
  assert.equal(view.status(), "Copying…");
  assert.match(view.app.markup, /<output id='docCopyStatus' aria-live='polite' aria-atomic='true'>/);
  assert.equal(view.button.ariaDisabled, "true");
  view.press();
  assert.deepEqual(writes, ["Original draft"]);
  assert.equal(view.app.focused, view.button);
  finish();
  await operation;
  assert.equal(view.status(), "Text copied.");
  assert.equal(view.button.ariaDisabled, "false");
  assert.equal(view.app.focused, view.button);
});

test("missing clipboard and synchronous denial never claim success or expose error text", async () => {
  for (const clipboard of [undefined, {}, { writeText() { throw Error("private error"); } }]) {
    const view = copyView(clipboard);
    await view.press();
    assert.match(view.status(), /Could not copy.*Download \.md/);
    assert.doesNotMatch(view.status(), /private error|Original draft|copied/i);
    assert.equal(view.button.ariaDisabled, "false");
    assert.equal(view.app.focused, view.button);
  }
});

test("a rejected clipboard write leaves Copy text ready for a successful retry", async () => {
  let attempts = 0;
  const view = copyView({ async writeText() { if (++attempts === 1) throw Error("private error"); } });
  await view.press();
  assert.match(view.status(), /Could not copy/);
  assert.doesNotMatch(view.status(), /private error/);
  await view.press();
  assert.equal(attempts, 2);
  assert.equal(view.status(), "Text copied.");
});

test("a late clipboard response cannot change the next document or steal its focus", async () => {
  let finish;
  const view = copyView({ writeText: () => new Promise(resolve => { finish = resolve; }) });
  const operation = view.press();
  view.app.ids.get("docsBackList").onclick();
  view.app.open[0].onclick();
  assert.match(view.app.markup, /Newer draft/);
  finish();
  await operation;
  assert.equal(view.app.focused, view.app.ids.get("docsDocumentTitle"));
  assert.equal(view.status(), "");
});
