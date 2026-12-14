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
    document: { createElement: el, getElementById: (id) => id === "recentBelow" ? box : chatInput },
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
