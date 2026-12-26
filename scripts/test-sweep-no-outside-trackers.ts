// npx tsx scripts/test-sweep-no-outside-trackers.ts
// Who gets the page-view tag (pageAnalytics.ts), how an open page stops counting when Lockdown is
// switched on, that no BeeZilla page loads anything of its own from another host, and that the
// disclosure says so. The served pages themselves: test-sweep-page-analytics-http.ts and
// probe-soft-nav.mjs.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { analyticsWanted, askAnalytics, carriesSession } from "../src/lib/buzzy/pageAnalytics";
import { TELEMETRY_DISCLOSURE } from "../src/lib/buzzy/telemetry";

const ROOT = join(import.meta.dirname, "..");
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8");
const pagesSrc = read("src", "lib", "buzzy", "pages.nitro.ts");

// ── the decision ─────────────────────────────────────────────────────────────
test("the decision: never in the app, as before when signed out, never in or near Lockdown", () => {
  const site = { local: false, hasSession: true, user: "u", lockdown: false };
  assert.equal(analyticsWanted({ ...site, hasSession: false, user: null, lockdown: null }), true, "signed out");
  assert.equal(analyticsWanted(site), true, "signed in, Advocate or Open");
  assert.equal(analyticsWanted({ ...site, lockdown: true }), false, "Lockdown");
  assert.equal(analyticsWanted({ ...site, lockdown: null }), false, "signed in, mode not known");
  assert.equal(analyticsWanted({ ...site, user: null, lockdown: null }), false, "a session nobody could confirm");
  for (const hasSession of [true, false]) for (const user of ["u", null]) for (const lockdown of [true, false, null]) {
    assert.equal(analyticsWanted({ local: true, hasSession, user, lockdown }), false, "the app on a computer");
  }
});

test("the questions: only asked when the answer can matter, and a failure means no", async () => {
  const asked: string[] = [];
  const who = (user: string | null, lockdown: boolean) => ({
    userId: async () => { asked.push("user"); return user; },
    inLockdown: async (id: string) => { asked.push("mode " + id); return lockdown; },
  });
  const cookie = "theme=dark; agent-relay.session_token=abc.def";
  const run = async (local: boolean, c: string | undefined, w: ReturnType<typeof who>) => {
    asked.length = 0;
    return [await askAnalytics({ local, cookie: c }, w), asked.join(", ")];
  };
  assert.deepEqual(await run(true, cookie, who("u", false)), [false, ""], "the app asks nothing");
  assert.deepEqual(await run(false, undefined, who("u", true)), [true, ""], "signed out asks nothing");
  assert.deepEqual(await run(false, "theme=dark", who("u", true)), [true, ""], "another cookie is not a session");
  assert.deepEqual(await run(false, cookie, who("u", false)), [true, "user, mode u"]);
  assert.deepEqual(await run(false, cookie, who("u", true)), [false, "user, mode u"]);
  assert.deepEqual(await run(false, cookie, who(null, false)), [false, "user"], "no account behind the session");
  const down = async () => { throw new Error("down"); };
  assert.equal(await askAnalytics({ local: false, cookie }, { userId: down, inLockdown: down }), false);
  assert.equal(await askAnalytics({ local: false, cookie }, { userId: async () => "u", inLockdown: down }), false);
});

test("the session cookie is recognised by the name sign-in gives it", () => {
  const name = /SESSION_TOKEN_COOKIE = "([^"]+)"/.exec(read("src", "lib", "auth", "server.ts"))?.[1];
  assert.ok(name, "auth/server.ts still names its session cookie");
  assert.equal(carriesSession(`${name}=abc`), true);
  assert.equal(carriesSession(`a=1; ${name}=abc`), true);
  assert.equal(carriesSession(`a=1;__Secure-${name}=abc`), true);
  for (const none of [undefined, "", "a=1", `${name}=`, `a=${name}`, "agent-relay.session_data=x"]) {
    assert.equal(carriesSession(none), false, String(none));
  }
});

test("pages.nitro.ts asks before it adds the tag, and does not wait long", () => {
  assert.ok(/if \(!containsDeviceCode && !page\.includes\("openpanel\.dev\/op1\.js"\) && \(await wantsAnalytics\(event\)\)\) \{/.test(pagesSrc), "the tag is added only after asking");
  const ms = Number(/ANALYTICS_CHECK_MS = (\d+)/.exec(pagesSrc)?.[1]);
  assert.ok(ms > 0 && ms <= 300, `waits at most 300 ms, got ${ms}`);
});

// ── a page that is already open ──────────────────────────────────────────────
test("an open page stops counting the moment Lockdown is on, and starts again after", () => {
  const line = pagesSrc.split("\n").find((l) => l.includes("window.op('init'")) ?? "";
  const js = line.slice(line.indexOf("try{")).trim().replace(/`,$/, "").replace(/\$\{[^}]+\}/g, "test-client");
  let options: { clientId?: string; trackScreenViews?: boolean; filter?: () => unknown } = {};
  let mode: string | null = null;
  let storageWorks = true;
  const localStorage = { getItem: (k: string) => {
    if (!storageWorks) throw new Error("storage is off");
    return k === "bz.privacy" ? mode : null;
  } };
  vm.runInNewContext(js, { window: { op: (_: string, o: typeof options) => { options = o; } }, localStorage, console });
  assert.equal(options.clientId, "test-client");
  assert.equal(options.trackScreenViews, true);
  assert.equal(typeof options.filter, "function", "init carries a filter");
  // OpenPanel drops an event when the filter answers false.
  assert.notEqual(options.filter!(), false, "nothing chosen in this browser");
  mode = "lockdown";
  assert.equal(options.filter!(), false, "Lockdown");
  for (mode of ["advocate", "open"]) assert.notEqual(options.filter!(), false, mode);
  storageWorks = false;
  assert.notEqual(options.filter!(), false, "a browser without storage counts as before");
  assert.match(read("public", "buzzy", "privacy.js"), /KEY = "bz\.privacy"/, "the key the privacy control writes");
});

// ── what the pages load by themselves ────────────────────────────────────────
const OUT = String.raw`(?:https?:)?//[\w.-]+\.\w+`;
/** Every way a file here can make the browser fetch from a fixed address on another host. Links (<a href>) are not loads. */
const LOADS: [string, RegExp][] = [
  ["tag", new RegExp(String.raw`<(?:script|img|iframe|video|audio|source|track|embed|input|image)\b[^>]*?\s(?:src|srcset|poster|href)\s*=\s*\\?["']?\s*${OUT}`, "gi")],
  ["<link>", new RegExp(String.raw`<link\b[^>]*?\shref\s*=\s*\\?["']?\s*${OUT}`, "gi")],
  ["<object>", new RegExp(String.raw`<object\b[^>]*?\sdata\s*=\s*\\?["']?\s*${OUT}`, "gi")],
  ["css", new RegExp(String.raw`(?:url\(\s*|@import\s+)["']?\s*${OUT}`, "gi")],
  ["script", new RegExp(String.raw`(?:\.(?:src|srcset|poster)\s*=|\b(?:fetch|import|importScripts|sendBeacon|EventSource|WebSocket|Worker|SharedWorker|Audio)\s*\(|\b(?:import|export)\b[^;'"\x60]{0,400}\bfrom|\bimport|setAttribute\(\s*["'](?:src|srcset|poster)["']\s*,)\s*["'\x60]\s*(?:wss?:|https?:)?//[\w.-]+\.\w+`, "g")],
];
const loadsIn = (text: string) => LOADS.flatMap(([how, re]) => [...text.matchAll(re)].map((m) => `${how}: ${m[0].slice(0, 120)}`));

test("the scan itself sees every kind of load, and leaves links alone", () => {
  for (const load of [
    '<script defer src="https://cdn.example.com/a.js">', "<img alt='' src='//cdn.example.com/a.png'>", "'<img src=\"https://x.example.com/a.png\">'",
    '<link rel="preconnect" href="https://fonts.example.com" />', "@import 'https://fonts.example.com/css';", "background:url(//x.example.com/a.png)",
    'img.src = "https://x.example.com/a.png"', 'fetch("https://x.example.com/v1")', 'import x from "https://x.example.com/m.js"',
    'import("https://x.example.com/m.js")', 'new WebSocket("wss://x.example.com")', 'navigator.sendBeacon("https://x.example.com")',
  ]) assert.equal(loadsIn(load).length > 0, true, load);
  for (const fine of [
    '<a href="https://github.com/x/y">', '<script src="/buzzy/nav.js" defer>', '<link rel="icon" href="/brand/a.png" />', "url(/buzzy/a.png)",
    'img.src = "/buzzy/a.png"', 'xmlns="http://www.w3.org/2000/svg"', 'el.placeholder = "https://api.example.com/v1"', "// see https://example.com/a",
  ]) assert.deepEqual(loadsIn(fine), [], fine);
});

test("no BeeZilla page, script or style loads anything from another host", () => {
  const files = readdirSync(join(ROOT, "public", "buzzy"), { recursive: true, encoding: "utf8" }).filter((f) => /\.(html|css|m?js|svg)$/.test(f));
  assert.ok(files.length > 60, `looked at ${files.length} files`);
  const found = files.flatMap((f) => loadsIn(read("public", "buzzy", f)).map((l) => `${f} ${l}`));
  assert.deepEqual(found, []);
});

test("the server adds one outside script, the page-view tag, and nothing else", () => {
  const found = loadsIn(pagesSrc);
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /openpanel\.dev/);
});

// ── what we say about it ─────────────────────────────────────────────────────
test("the disclosure names the outside service and when it is off", () => {
  const said = Object.values(TELEMETRY_DISCLOSURE).join(" ");
  assert.doesNotMatch(said, /no third-party analytics/i);
  assert.match(said, /OpenPanel/);
  assert.match(said, /Lockdown/);
  assert.match(said, /no advertising trackers/i);
});
