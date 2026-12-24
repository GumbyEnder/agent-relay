// npx tsx scripts/test-sweep-app-pages.ts
// The website's pages inside the BeeZilla app: the real page handler with BZ_RUNTIME=local, and the
// app's rule for where a pressed link opens (desktop/links.mjs, run through desktop/main.mjs's own
// function with stand-in windows). What a person sees in the page: scripts/probe-app-pages.mjs.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { H3 } from "h3";

const dir = mkdtempSync(join(tmpdir(), "bz-app-pages-"));
Object.assign(process.env, { BZ_RUNTIME: "local", BZ_DATA_DIR: dir, BZ_LOCAL_TOKEN: "launch-token" });
const { default: pages } = await import("../src/lib/buzzy/pages.nitro");
const { getSessionUserFromHeaders } = await import("../src/lib/auth/verify.server");
const app = new H3();
app.all("/**", pages);
const HOST = "127.0.0.1:7400";
const get = (path: string, headers: Record<string, string> = {}) =>
  app.fetch(new Request(`http://${HOST}${path}`, { headers: { host: HOST, ...headers } }));
const inWindow = { authorization: "Bearer launch-token" };

// ── the app: one owner, no sign-in pages, no installer ──
assert.ok(await getSessionUserFromHeaders(new Headers({ host: HOST, ...inWindow })), "the window's token is the owner");
for (const [path, to] of [
  ["/buzzy/landing", "/buzzy/talk"],
  ["/buzzy/login", "/buzzy/talk"],
  ["/buzzy/login?next=%2Fbuzzy%2Fgetting-started", "/buzzy/getting-started"],
  ["/buzzy/login?next=https%3A%2F%2Fexample.com", "/buzzy/talk"],
  ["/buzzy/login?step=password", "/buzzy/talk"],
]) {
  const res = await get(path, inWindow);
  assert.deepEqual([res.status, res.headers.get("location"), res.headers.get("cache-control")], [302, to, "no-store"], path);
}
for (const path of ["/buzzy/landing", "/buzzy/login"]) {
  const body = await (await get(path)).text();
  assert.match(body, /couldn\u2019t open your work here/, `${path} without the token says where BeeZilla opens`);
  assert.doesNotMatch(body, /<form|<input|password/i, `${path}: no sign-in form that could never work`);
}
for (const path of ["/buzzy/talk", "/buzzy/library", "/buzzy/cloud", "/buzzy/options", "/buzzy/planner"]) {
  const res = await get(path, inWindow);
  const body = await res.text();
  assert.equal(res.status, 200, path);
  assert.doesNotMatch(body, /<a href="\/buzzy\/download"/, `${path}: the installer isn't offered inside the app`);
  assert.match(body, /data-nav="planner"/, `${path}: the rest of the row is there`);
}
console.log("\u2713 app: sign-in pages lead back to Talk, and the installer is not in its rows");

// ── the website: as before ──
process.env.BZ_RUNTIME = "";
const landing = await get("/buzzy/landing");
assert.equal(landing.status, 200);
assert.doesNotMatch(await landing.text(), /couldn\u2019t open your work here/, "the website keeps its welcome page");
const talk = await (await get("/buzzy/talk")).text();
assert.match(talk, /<a href="\/buzzy\/download" data-nav="download">Download<\/a>/);
assert.match(talk, /<a href="\/buzzy\/download" data-place="download">Download<\/a>/);
console.log("\u2713 website: welcome page and Download as before");

// ── where a link opens ──
// @ts-expect-error -- plain .mjs of the desktop app, no types
const { whereLinkOpens } = await import("../desktop/links.mjs");
const base = "http://127.0.0.1:7400";
for (const [url, want] of [
  [base + "/buzzy/video-book?id=7", "app"],
  [base + "/api/buzzy/assets/12", "app"],
  [base + "/buzzy/getting-started", "app"],
  [base + "/buzzy/settings.html", "settings"],
  ["https://beezilla.net/buzzy/cloud?code=ABCD", "browser"],
  ["http://example.com/", "browser"],
  ["mailto:someone@example.com", "browser"],
  ["http://127.0.0.1:9999/", "browser"],
  ["http://127.0.0.1.example.com:7400/", "browser"],
  ["file:///C:/Windows/System32/calc.exe", "nowhere"],
  ["javascript:alert(1)", "nowhere"],
  ["ms-settings:privacy", "nowhere"],
  ["about:blank", "nowhere"],
  ["not a link", "nowhere"],
]) assert.equal(whereLinkOpens(url, base), want, url);
assert.equal(whereLinkOpens(base + "/buzzy/talk", null), "browser", "before the engine is up nothing is the app's own");

const main = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
const source = main.match(/^function openLinksWhereTheyBelong\(win\) \{[\s\S]*?^\}/m);
assert.ok(source, "main.mjs has the one place that decides about links");
assert.match(main, /openLinksWhereTheyBelong\(mainWindow\)/);
assert.match(readFileSync(new URL("../desktop/package.json", import.meta.url), "utf8"), /"links\.mjs"/, "links.mjs is packed into the app");
const opened: string[] = [];
let settings = 0;
const attach = vm.runInNewContext(`${source[0]}; openLinksWhereTheyBelong`, {
  whereLinkOpens, runtimeBase: base, console,
  shell: { openExternal: async (url: string) => { opened.push(url); } },
  openSettings: async () => { settings++; },
}) as (win: unknown) => void;
class Win {
  closed = false; url = "";
  webContents = Object.assign(new EventEmitter(), {
    decide: null as null | ((d: { url: string }) => { action: string }),
    setWindowOpenHandler(fn: (d: { url: string }) => { action: string }) { this.decide = fn; },
    session: new EventEmitter(),
    getURL: () => this.url,
  });
  isDestroyed() { return this.closed; }
  close() { this.closed = true; }
}
const win = new Win();
attach(win);
const press = (w: Win, url: string) => w.webContents.decide!({ url }).action;
const go = (w: Win, url: string) => {
  let stopped = false;
  w.webContents.emit("will-navigate", { preventDefault() { stopped = true; } }, url);
  return stopped;
};
assert.equal(press(win, base + "/buzzy/video-book?id=7"), "allow", "BeeZilla's own page opens in the app");
assert.deepEqual([press(win, "https://example.com/a"), opened.splice(0)], ["deny", ["https://example.com/a"]]);
assert.deepEqual([press(win, base + "/buzzy/settings.html"), settings], ["deny", 1], "Settings is the app's own window");
assert.deepEqual([press(win, "file:///etc/passwd"), opened.splice(0)], ["deny", []]);
assert.equal(go(win, base + "/buzzy/library"), false, "moving around inside BeeZilla is left alone");
assert.deepEqual([go(win, "https://example.com/b"), opened.splice(0)], [true, ["https://example.com/b"]], "a plain link to the web doesn't replace BeeZilla");
assert.deepEqual([go(win, "file:///etc/passwd"), opened.splice(0)], [true, []]);
const child = new Win();
win.webContents.emit("did-create-window", child);
assert.deepEqual([press(child, "https://example.com/c"), opened.splice(0)], ["deny", ["https://example.com/c"]], "the same in a window opened from a page");
const item = new EventEmitter();
child.webContents.session.emit("will-download", {}, item, child.webContents);
assert.equal(child.closed, false, "the window stays while its file is being saved");
item.emit("done");
assert.equal(child.closed, true, "and the empty window goes after");
const shown = new Win();
win.webContents.emit("did-create-window", shown);
shown.url = base + "/buzzy/video-book?id=7";
const second = new EventEmitter();
shown.webContents.session.emit("will-download", {}, second, shown.webContents);
second.emit("done");
assert.equal(shown.closed, false, "a window showing a page stays when something is downloaded from it");
console.log("\u2713 links: own pages in the app, Settings in its window, the web in the browser, nothing else anywhere");

rmSync(dir, { recursive: true, force: true });
process.exit(0);
