// node --test scripts/test-desktop-library-keyboard.mjs
// Run the local Library renderer; never load a user profile or contact a server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const html = read("public/buzzy/index.html");
const route = read("src/lib/buzzy/pages.nitro.ts");

function library() {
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
      this.folders = [...markup.matchAll(/<(\w+)[^>]*data-folder='([^']*)'[^>]*>/g)].map(([tag, , encoded]) => {
        const id = encoded.replaceAll("&#39;", "'").replaceAll("&amp;", "&");
        return { ...el(id), tag, getAttribute: (key) => key === "data-folder" ? id : null };
      });
    },
    querySelectorAll(selector) { return selector === ".docfolder[data-folder]" ? this.folders : []; },
  };
  // Run the real /buzzy/library scripts with isolated in-memory data and no account menu.
  const source = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
  const location = { pathname: "/buzzy/library", search: "" };
  runInNewContext(source, {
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
  return { app, docs };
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
