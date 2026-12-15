// Local Talk search. No Electron, saved accounts, model provider, or real SQL required.
// node --test scripts/test-desktop-work-search.mjs
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const html = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
function between(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return html.slice(a, b);
}
const code = [
  between("function esc(s)", "var paperLoad"),
  between("var rwSearchQuery =", "function showRecentWork()"),
  between("async function sendChatMessage()", "function checkAuthAndEnableInput()"),
].join("\n");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const hit = { id: "doc_42", title: 'Terms <preview>', currentVersion: 3, snippet: "<img src=x>" };

function setup(respond) {
  const calls = [], voice = { sending: false }, chatInput = { value: "" };
  const el = () => ({
    style: {}, listeners: {}, children: [],
    append(...nodes) { this.children.push(...nodes); },
    addEventListener(k, fn) { this.listeners[k] = fn; },
    setAttribute(k, v) { this[k] = v; },
    showModal() { this.open = true; },
    close() { this.listeners.close(); },
    remove() { this.open = false; },
    focus() { this.focused = true; },
  });
  const box = {
    set innerHTML(markup) {
      this.markup = markup;
      this.input = el();
      this.status = el();
      this.rows = [];
      this.results = { querySelectorAll: () => this.rows };
      Object.defineProperty(this.results, "innerHTML", { set: (s) => {
        this.resultHtml = s;
        this.rows = Array.from(s.matchAll(/data-idx="(\d+)"/g), ([, idx]) => {
          const row = el();
          row.getAttribute = () => idx;
          row.click = () => row.listeners.click();
          return row;
        });
      } });
    },
    querySelector(key) { return ({ "#rwSearch": this.input, "#rwSearchStatus": this.status, "#rwSearchResults": this.results })[key]; },
    appendChild(d) { this.dialog = d; },
  };
  const ctx = {
    window: { beezilla: {}, location: { hostname: "127.0.0.1" } },
    document: { body: box, createElement: el, getElementById: (id) => id === "recentBelow" ? box : chatInput },
    fetch: async (url, options) => {
      calls.push([url, options]);
      return respond(url);
    },
    setAvatarState() {}, paintVoice() {}, rearmListening() {}, voice,
    openSession(s) { box.opened = s.id; },
  };
  vm.runInNewContext(code, ctx);
  const send = async text => { chatInput.value = text; await ctx.sendChatMessage(); await tick(); };
  return { ctx, calls, box, voice, send };
}
const ok = data => ({ status: 200, ok: true, json: async () => data });

test("explicit desktop query returns an account's document-only result without entering chat or sharing a file", async () => {
  const body = "<script>not markup</script>";
  const { calls, box, send } = setup(url => url.startsWith("/api/buzzy/search")
    ? ok({ ok: true, documents: [hit] })
    : ok({ document: { id: "doc_42", version: 3, content: body } }));
  await send('Search my work for "Q3 & rent"');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "/api/buzzy/search?q=Q3%20%26%20rent");
  assert.match(box.status.textContent, /^1 result /);
  assert.match(box.markup, /role="status"/);
  assert.ok(box.input.focused);
  assert.match(box.resultHtml, /Terms &lt;preview&gt;/);
  assert.doesNotMatch(box.resultHtml, /<img/);
  box.rows[0].listeners.keydown({key: "Enter", preventDefault() {}});
  await tick();
  assert.equal(calls[1][0], "/api/buzzy/documents/doc_42?version=3");
  for (const [, opt] of calls) {
    assert.equal(opt.credentials, "same-origin");
    assert.equal(opt.mode, "same-origin");
    assert.equal(opt.redirect, "error");
    assert.equal(opt.method ?? "GET", "GET");
  }
  assert.equal(box.dialog.children[2].textContent, body);
  box.dialog.children[0].listeners.click();
  assert.equal(box.dialog.open, false);
});

test("unrelated requests and non-local pages stay on their normal path; a local search rearms voice", async () => {
  const { ctx, send, voice, calls } = setup(() => ok({ok:true}));
  for (const text of ["Search the web for trains", "Send my work to Alex", "Write a report", "Find my competitor online"]) {
    assert.equal(ctx.localWorkQuery(text), null);
  }
  voice.sending = true;
  await send("please look through our past work for trains");
  assert.equal(calls.length, 1);
  assert.equal(voice.sending, false);
  ctx.window.location.hostname = "beezilla.net";
  assert.equal(ctx.localWorkQuery("search my work for trains"), null);
});

test("limits stay local; the server must authorize the exact selected version", async () => {
  const { send, calls, box } = setup(url => url.includes("/search?")
    ? ok({ok:true, documents:[hit]})
    : ok({document:{id:"doc_42",version:4,content:"other version"}}));
  await send("search my work for x");
  await send("search my work for " + "a".repeat(121));
  assert.equal(calls.length, 0);
  await send("search my work for terms");
  box.rows[0].click();
  await tick();
  assert.doesNotMatch(box.dialog.children[2].textContent, /other version/);
  assert.match(box.dialog.children[2].textContent, /no longer available/);
});

test("late responses do not replace a newer query; jobs and chats remain reachable", async () => {
  let finish;
  const { ctx, box, send } = setup(url => url.endsWith("old") ? new Promise(r => { finish=r; })
    : ok({ok:true, jobs:[{id:"job_5", companyName:"constructor"}], sessions:[{id:"chat_1"}]}));
  await send("search my work for old");
  await send("search my work for new");
  finish(ok({ok:true,documents:[hit]}));
  await tick();
  assert.match(box.status.textContent, /2 results for "new"/);
  box.rows[1].click();
  assert.equal(box.opened,"chat_1");
  box.rows[0].click();
  assert.equal(ctx.window.location.href, "/buzzy/talk?job=job_5");
});

test("no results, expired session and inaccessible documents are distinct", async () => {
  const { ctx, box, send } = setup(url => url.endsWith("signedout") ? {status:401,ok:false}
    : url.endsWith("nothing") ? ok({ok:true}) : url.includes("/search?") ? ok({ok:true,documents:[hit]}) : {status:404,ok:false});
  await send("search my work for nothing");
  assert.match(box.status.textContent, /No work matches/);
  await send("search my work for lease");
  box.rows[0].click();
  await tick();
  assert.match(box.dialog.children[2].textContent, /no longer available/);
  await send("search my work for signedout");
  assert.equal(ctx.window.location.href, "/buzzy/landing");
});

test("desktop Open uses one exact Library title, not a body or partial hit, and checks the current version", async () => {
  const match = { id: "doc_lease", title: "Lease & rent", currentVersion: 4 };
  const { calls, box, voice, send } = setup(url => url.includes("/search?")
    ? ok({ok:true, documents:[{...hit, snippet:"Lease & rent"}, match, {...hit, title:"Old lease & rent"}]})
    : ok({document:{id:match.id, title:match.title, version:4, current_version:4, content:"<button>plain text</button>"}}));
  voice.sending = true;
  await send("Please open my document titled “lease & rent”.");
  assert.deepEqual(calls.map(([url]) => url), [
    "/api/buzzy/search?type=documents&q=lease%20%26%20rent",
    "/api/buzzy/documents/doc_lease?version=4",
  ]);
  for (const [, options] of calls) {
    assert.equal(options.method ?? "GET", "GET");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
  }
  assert.equal(box.dialog["aria-label"], "Lease & rent · Version 4");
  assert.equal(box.dialog.children[2].textContent, "<button>plain text</button>");
  assert.equal(voice.sending, false);
});

test("desktop Open by ID distinguishes a current version from an explicitly older version", async () => {
  const { calls, box, send } = setup(url => ok({document:{
    id:"doc_example", title:"Estimate", version:url.endsWith("=2") ? 2 : 5,
    current_version:5, content:url.endsWith("=2") ? "older" : "current"
  }}));
  await send("open doc_example");
  assert.equal(box.dialog.children[2].textContent, "current");
  box.dialog.close();
  await send("read document doc_example version 2");
  assert.equal(box.dialog.children[2].textContent, "older");
  assert.deepEqual(calls.map(([url]) => url), [
    "/api/buzzy/documents/doc_example",
    "/api/buzzy/documents/doc_example?version=2",
  ]);
  box.dialog.close();
  await send("read doc_example version 99");
  assert.match(box.dialog.children[2].textContent, /no longer available/);
});

test("duplicate, capped, partial or missing matches never fetch a document", async () => {
  const row = {...hit, title:"Quote"};
  for (const documents of [[row, {...row, id:"doc_43"}], [row, ...Array(24).fill(hit)], [{...hit,title:"Quote book"}], []]) {
    const { calls, box, send } = setup(() => ok({ok:true, documents}));
    await send("show me the document called Quote");
    assert.equal(calls.length, 1);
    assert.match(box.dialog.children[2].textContent, /Search my work/);
  }
});

test("the owner and the exact title, ID and version must still match when a search resolves", async () => {
  const row = {...hit, title:"Quote"};
  const doc = { id:hit.id, title:row.title, version:3, current_version:3, content:"private body" };
  for (const response of [
    {ok:false,status:401}, {ok:false,status:404},
    ok({document:{...doc, title:"Renamed"}}), ok({document:{...doc, id:"doc_43"}}),
    ok({document:{...doc, version:2}}), ok({document:{...doc, current_version:4}})
  ]) {
    const {box, calls, send} = setup(url => url.includes("/search?") ? ok({ok:true, documents:[row]}) : response);
    await send('open document "Quote"');
    assert.equal(calls.length, 2);
    assert.match(box.dialog.children[2].textContent, /Sign in|no longer available/);
  }
});

test("closing during lookup cancels the follow-up read; malformed IDs and short titles stay local", async () => {
  let finish;
  const {box, calls, send} = setup(() => new Promise(r => { finish = r; }));
  await send('open document "Quote"');
  box.dialog.close();
  finish(ok({ok:true, documents:[{...hit, title:"Quote"}]}));
  await tick();
  assert.equal(calls.length, 1);
  for (const text of ["open doc_42?format=csv", "open doc_42/pack", "open doc_42 version 0", 'open document "x"']) {
    await send(text);
    assert.equal(calls.length, 1);
    assert.match(box.dialog.children[2].textContent, /no readable version|Use a title/);
    box.dialog.close();
  }
});

test("ordinary chat, navigation and non-desktop pages do not activate document reads", () => {
  const {ctx, calls} = setup(() => { throw new Error("unexpected read"); });
  for (const text of ["Open the Library", "Open settings", "Write a document", "read this: letter", "Share doc_42", "open doc_42 and send it"]) {
    assert.equal(ctx.localDocumentRequest(text), null);
  }
  ctx.window.location.hostname = "beezilla.net";
  assert.equal(ctx.localDocumentRequest("open doc_42"), null);
  ctx.window.location.hostname = "localhost";
  delete ctx.window.beezilla;
  assert.equal(ctx.localDocumentRequest('open document "Quote"'), null);
  assert.deepEqual(calls, []);
});
