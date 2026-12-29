// node --test scripts/test-desktop-library-csv.mjs
// No Electron, credentials or real files. Use the Library's real shelf renderer
// and synthetic listed assets, response streams and keyboard focus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = path => readFileSync(new URL("../public/buzzy/" + path, import.meta.url), "utf8");
const html = read("index.html");
const viewer = read("library-csv.js");
const tick = () => new Promise(resolve => setImmediate(resolve));
const name = "report.CSV";
const fixture = '\uFEFF\r\nName,,Comment\r\n"Kent, A",3,"He said ""hi""\r\nagain"\r\nQ4,=2+2,<b>plain text</b>\r\nLast,';
const asset = (text = fixture, extra = {}) => ({id:42, filename:name, bytes:Buffer.byteLength(text), ...extra});
function all(node, tag) {
  return (node.tag === tag ? [node] : []).concat(node.children.flatMap(c => all(c,tag)));
}

async function library({
  items = [asset()], body = () => new Response(fixture),
  hostname = "127.0.0.1", desktop = true, pathname = "/buzzy/library",
} = {}) {
  const document = { createElement: element };
  function element(tag) {
    const events = {};
    return {
      tag, style:{}, children: [],
      get isConnected() { return this === app || !!this.parent?.isConnected; },
      append(...els) { for (const el of els) { el.parent = this; this.children.push(el); } },
      appendChild(child) { this.append(child); },
      contains(child) { return child === this || this.children.some(c => c.contains(child)); },
      remove() { this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; },
      replaceWith(next) {
        next.parent = this.parent;
        this.parent.children[this.parent.children.indexOf(this)] = next;
        this.parent = null;
      },
      setAttribute(key,value) { this[key] = value; },
      getAttribute(key) { return this[key]; },
      addEventListener(event, handler) { events[event] = handler; },
      click() { return events.click(); },
      showModal() { this.open = true; },
      close() { this.open = false; events.close(); },
      focus() { document.activeElement = this; },
      set innerHTML(markup) {
        this.children = [];
        this.markup = markup;
        for (const [,href] of markup.matchAll(/<a class='docfolder'[^>]* href='([^']+)'/g)) {
          const a = element("a");
          a.href = href;
          this.append(a);
        }
      },
      querySelector: () => null,
      querySelectorAll(selector) { return selector === "a.docfolder" ? all(this,"a") : []; },
    };
  }
  const app = element("main");
  const calls = [];
  const fetch = async (url, opts) => {
    calls.push({url,opts});
    if (url === "/api/buzzy/assets") return {ok:true,json:async () => ({items})};
    return body(url,opts);
  };
  const context = {
    window:{location:{hostname,pathname},beezilla: desktop ? {} : null},
    document, fetch, TextDecoder, AbortController,
  };
  if (html.includes('src="/buzzy/library-csv.js"')) runInNewContext(viewer,context);
  const snippet = (start, end) => html.slice(html.indexOf(start), html.indexOf(end,html.indexOf(start)));
  runInNewContext(snippet("function escHtml(s)", "function goDocs()") +
    snippet("function renderServerFiles(app)", "function goPick()"), context);
  context.renderServerFiles(app);
  await tick();
  return {
    app, calls, document, buttons:all(app,"button"),
    status:() => all(app,"p")[0]?.textContent,
  };
}

test("Library shows preview only next to eligible existing local links; no automatic file read", async () => {
  const items = [
    asset(), asset("x",{id:"5",filename:"image.jpg"}), asset("x",{id:"6",filename:"workbook.xlsx"}),
    asset("x",{id:7,url:"https://example.invalid/data.csv"}), asset("x",{id:"42/other"}),
  ];
  const ui = await library({items});
  assert.equal(all(ui.app,"a").length, items.length);
  assert.equal(ui.buttons.length,1);
  assert.equal(ui.buttons[0].type,"button");
  assert.equal(ui.buttons[0]["aria-label"],"Preview CSV: report.CSV");
  assert.deepEqual(ui.calls.map(c => c.url), ["/api/buzzy/assets"]);
  for (const opts of [{desktop:false},{hostname:"beezilla.net"},{pathname:"/buzzy/talk"}]) {
    assert.equal((await library(opts)).buttons.length,0);
  }
});

test("the selected ID, not its filename, is fetched; modal has plain cells, headers, keyboard scrolling and focus return", async () => {
  const ui = await library({items:[asset("x",{id:18}),asset()]});
  const opener = ui.buttons[1];
  await opener.click();
  assert.equal(ui.calls.length,2);
  const {url,opts} = ui.calls[1];
  assert.equal(url,"/api/buzzy/assets/42");
  assert.equal(opts.method ?? "GET","GET");
  assert.equal(opts.mode,"same-origin");
  assert.equal(opts.credentials,"same-origin");
  assert.equal(opts.redirect,"error");
  assert.equal(opts.cache,"no-store");
  const dialog = all(ui.app,"dialog")[0];
  const close = all(dialog,"button")[0];
  assert.equal(ui.document.activeElement,close);
  const table = all(dialog,"table")[0];
  assert.equal(table.parent.tabIndex,0);
  assert.equal(table.parent.role,"region");
  const headers = all(table,"th");
  assert.ok(headers.every(h => h.scope === "col"));
  assert.deepEqual(headers.map(n=>n.textContent),["Name","col_2","Comment"]);
  assert.deepEqual(all(table,"td").map(n=>n.textContent), [
    "Kent, A","3",'He said "hi"\nagain',"Q4","=2+2","<b>plain text</b>","Last","","",
  ]);
  assert.match(ui.status(),/Rows shown: 3\. Columns: 3\./);
  close.click();
  assert.equal(ui.document.activeElement,opener);
  assert.equal(all(ui.app,"dialog").length,0);
});

test("named errors for missing files, expired sessions and stale replies never display returned data", async () => {
  for (const [code,pattern] of [[401,/Sign in/],[404,/no longer available/],[500,/could not be read/],[200,/changed/]]) {
    const ui = await library({body:()=>new Response("private error text",{status:code})});
    await ui.buttons[0].click();
    assert.match(ui.status(),pattern);
    assert.doesNotMatch(ui.status(),/private error/);
    assert.equal(all(ui.app,"table").length,0);
  }
});

test("a file over 2 MiB is never requested, and an unexpected body length is rejected", async () => {
  const ui = await library({items:[asset("",{bytes:2097153})]});
  await ui.buttons[0].click();
  assert.equal(ui.calls.length,1);
  assert.match(ui.status(),/2 MiB/);
  const changed = await library({items:[asset("x")]});
  await changed.buttons[0].click();
  assert.match(changed.status(),/changed/);
  assert.equal(all(changed.app,"table").length,0);
});

test("row, column and cell limits are named; exactly 200 rows are not mislabeled", async () => {
  for (const count of [200,201]) {
    const text = Array(65).fill("Col").join(",") + "\n" + ("a".repeat(501) + ",b\n").repeat(count);
    const ui = await library({items:[asset(text)],body:()=>new Response(text)});
    await ui.buttons[0].click();
    assert.equal(all(ui.app,"th").length,64);
    const cells = all(ui.app,"td");
    assert.equal(cells.length,64*200);
    assert.equal(cells[0].textContent,"a".repeat(500)+"…");
    assert.match(ui.status(),/Extra columns omitted.*Long cells shortened/);
    assert.equal(ui.status().includes("More rows omitted"), count > 200);
  }
});

test("bad quotes, blank files and invalid UTF-8 fail without a misleading partial table", async () => {
  for (const [text,pattern] of [['Head\n"unfinished',/malformed/], ["\r\n,,\n",/no non-empty/],
    [new Uint8Array([0xff,0xff]),/UTF-8/],["\u0000hello",/text CSV/]]) {
    const ui = await library({items:[asset(text)],body:()=>new Response(text)});
    await ui.buttons[0].click();
    assert.match(ui.status(),pattern);
    assert.equal(all(ui.app,"table").length,0);
  }
});

test("closing during a read cancels it; detached buttons cannot initiate later reads", async () => {
  let finish;
  const ui = await library({body:()=>new Promise(r=>{finish=r;})});
  const opener = ui.buttons[0];
  const pending = opener.click();
  all(ui.app,"dialog")[0].close();
  assert.ok(ui.calls[1].opts.signal.aborted);
  finish(new Response(fixture));
  await pending;
  assert.equal(all(ui.app,"table").length,0);
  opener.remove();
  await opener.click();
  assert.equal(ui.calls.length,2);
});
