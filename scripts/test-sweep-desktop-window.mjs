/**
 * The app's window: when Settings opens by itself, what may load in the window that holds the keys,
 * and what its log keeps of what a person wrote (desktop/window-rules.mjs, desktop/logger.mjs).
 * The same in a real Electron window: test-desktop-firstrun.mjs.
 *
 * Run: node scripts/test-sweep-desktop-window.mjs   (run by run-sweep-tests.mjs)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withoutTheirWords } from "../desktop/logger.mjs";
import { whereLinkOpens } from "../desktop/links.mjs";
import { runInNewContext } from "node:vm";
import { mayUseBridge, offersSettings, spellingAllowed, withLaunchToken } from "../desktop/window-rules.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
let pass = 0, fail = 0;
const ok = (name, fn) => {
  try { fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
};
const okLater = async (name, fn) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
};
const BASE = "http://127.0.0.1:7331";
const TALK = `${BASE}/buzzy/talk`, SETUP = `${BASE}/buzzy/getting-started`;
const PASS = { provider: "beezilla", expired: false }, OWN = { provider: "byok", expired: false };

console.log("\nOne thing at a time\n");
ok("someone new is in getting started: Settings stays shut, whatever step they are on", () => {
  for (const url of [SETUP, SETUP + "#ai", BASE + "/buzzy/getting-started.html"]) assert.equal(offersSettings({ url, inference: null, offered: false }), false, url);
});
ok("past it with nothing to answer with, it opens, once", () => {
  assert.equal(offersSettings({ url: TALK, inference: null, offered: false }), true);
  assert.equal(offersSettings({ url: TALK, inference: null, offered: true }), false);
  assert.equal(offersSettings({ url: TALK, inference: { provider: "beezilla", expired: true }, offered: false }), true, "a run-out sign-in answers nothing");
});
ok("with an AI connected it never does", () => {
  for (const inference of [PASS, OWN]) assert.equal(offersSettings({ url: TALK, inference, offered: false }), false);
});
ok("getting started's button and the shell agree on the way in, and that opening counts as offered", () => {
  assert.match(read("desktop/preload.cjs"), /openSettings: \(\) => call\("app:openSettings"\)/);
  assert.match(read("desktop/main.mjs"), /"beezilla:app:openSettings", wrap\(async \(\) => \{\s*settingsOffered = true;\s*await openSettings\(\);/);
  assert.match(read("public/buzzy/getting-started.js"), /window\.beezilla\.app\.openSettings\(\)/);
});
ok("the launcher sends a first visit to getting started and rations nothing; the Linux server keeps its own first steps", () => {
  const launcher = read("scripts/beezilla-local.mjs");
  assert.match(launcher, /BZ_SETUP_FIRST_VISIT: \(process\.env\.BZ_SETUP_FIRST_VISIT \?\? ""\)\.trim\(\) \|\| "1"/);
  assert.match(launcher, /BZ_DEFAULT_PLAN: \(process\.env\.BZ_DEFAULT_PLAN \?\? ""\)\.trim\(\) \|\| "pro"/);
  assert.match(read("linux/gateway.mjs"), /BZ_SETUP_FIRST_VISIT: process\.env\.BZ_SETUP_FIRST_VISIT \|\| "0"/);
});

ok("the spelling dictionary is fetched only once a mode other than Lockdown counts", () => {
  const at = (url, privacy) => spellingAllowed({ url, privacy });
  assert.equal(at(TALK, { mode: "lockdown", saved: true }), false);
  assert.equal(at(TALK, null), false, "a mode that can't be read counts as Lockdown");
  assert.equal(at(SETUP, { mode: "advocate", saved: false }), false, "nothing is chosen yet");
  assert.equal(at(SETUP, { mode: "advocate", saved: true }), true);
  assert.equal(at(TALK, { mode: "advocate", saved: false }), true);
});

console.log("\nThe window that holds the keys\n");
ok("only the app's own pages load in it", () => {
  for (const url of [TALK, SETUP + "?a=1#mode"]) assert.equal(whereLinkOpens(url, BASE), "app", url);
  for (const url of ["https://example.com/", "http://127.0.0.1:9999/buzzy/talk", "http://127.0.0.1:7331.example.com/", "file:///etc/passwd", "nonsense"]) assert.notEqual(whereLinkOpens(url, BASE), "app", url);
  assert.notEqual(whereLinkOpens(TALK, null), "app");
});
ok("web pages and mail go to the browser; nothing else is handed to the computer", () => {
  for (const url of ["https://example.com/", "http://example.com/", "mailto:a@example.com"]) assert.equal(whereLinkOpens(url, BASE), "browser", url);
  for (const url of ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ms-settings:privacy", "smb://host/x", "", "nonsense"]) assert.equal(whereLinkOpens(url, BASE), "nowhere", url);
});
ok("a page from outside gets neither the bridge nor the launch token", () => {
  for (const url of [TALK, `${BASE}/buzzy/settings.html`]) assert.ok(mayUseBridge({ url, base: BASE }), url);
  for (const url of ["https://beezilla.net/buzzy/login", "http://127.0.0.1:9999/", "http://127.0.0.1:7331@example.com/", "data:text/html,x", "about:blank", "file:///x/test-settings.html", ""]) assert.ok(!mayUseBridge({ url, base: BASE }), url);
  assert.ok(mayUseBridge({ url: "file:///x/test-settings.html", base: BASE, probe: true }));
  const sent = (from, token = "t") => withLaunchToken({ headers: { a: "1" }, from, base: BASE, token }).Authorization;
  assert.equal(sent(TALK), "Bearer t");
  assert.equal(sent(""), "Bearer t", "the first page of a new window");
  assert.equal(sent("https://beezilla.net/buzzy/login"), undefined, "the sign-in window");
  assert.equal(sent(TALK, null), undefined, "no runtime: nothing to carry, and no error either");
});
const lift = (name) => read("desktop/main.mjs").match(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^\\}`, "m"))?.[0] ?? assert.fail(`${name} is not in main.mjs`);
await okLater("a request made while BeeZilla restarts waits for the new token", async () => {
  let ask, up;
  const supervisor = { runtime: null, starting: new Promise((r) => { up = r; }), get token() { throw new Error("runtime not started"); } };
  const session = { defaultSession: { webRequest: { onBeforeSendHeaders: (_f, fn) => { ask = fn; } } } };
  runInNewContext(lift("carryLaunchToken") + "\ncarryLaunchToken(base);", { supervisor, session, withLaunchToken, base: BASE });
  const got = [];
  ask({ requestHeaders: {}, webContents: { isDestroyed: () => false, getURL: () => TALK } }, (r) => got.push(r.requestHeaders.Authorization));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(got, []);
  supervisor.runtime = { token: "new" }; supervisor.starting = null; up();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(got, ["Bearer new"]);
});
await okLater("opened again with its main window shut, BeeZilla makes a new one, once", async () => {
  let made = 0;
  const world = { mainWindow: null, opening: true, console, dialog: {}, createWindow: async () => { made++; await new Promise((r) => setTimeout(r, 20)); } };
  runInNewContext(lift("showMainWindow"), world);
  await world.showMainWindow();
  assert.equal(made, 0, "it is still starting: that makes one itself");
  world.opening = false;
  await Promise.all([world.showMainWindow(), world.showMainWindow()]);
  assert.equal(made, 1);
  assert.match(read("desktop/main.mjs"), /whenReady\(\)\.then\(async \(\) => \{\s*if \(!onlyInstance\) return;/, "a second program must not start an engine on the same database");
});
ok("everything main.mjs loads beside itself is in the installer", () => {
  const files = JSON.parse(read("desktop/package.json")).build.files;
  for (const m of read("desktop/main.mjs").matchAll(/(?:from|import\()\s*"\.\/([\w.-]+)"/g)) assert.ok(files.includes(m[1]), m[1]);
});

console.log("\nThe log\n");
ok("a line that quotes a reply keeps its tag and loses the words, also on the lines after it", () => {
  const out = withoutTheirWords([
    "[buzzy/calc] pinned $4,200 for the divorce lawyer to the calculator's 4300",
    "[buzzy/complaint] removed the invented current-date line(s): Dear Dr. Okafor,",
    "my diagnosis is private",
    "[buzzy/filenames] corrected a narrated save name \"love-letter.pdf\"",
    "[buzzy/folder] could not write chats/My divorce.md EACCES",
    "[beezilla] local runtime ready",
  ].join("\n"));
  assert.doesNotMatch(out, /divorce|Okafor|diagnosis|love-letter|4,200/);
  for (const tag of ["[buzzy/calc]", "[buzzy/complaint]", "[buzzy/filenames]", "[buzzy/folder]"]) assert.ok(out.includes(tag + " "), tag);
  assert.match(out, /\[beezilla\] local runtime ready$/);
});
ok("everything else is kept as it is: an error's whole trace too", () => {
  const trace = "[buzzy/chat] model call failed: 502\nError: x\n    at y (z.mjs:1:2)\n[cloud-sync] round failed: offline";
  assert.equal(withoutTheirWords(trace), trace);
  assert.equal(withoutTheirWords(""), "");
});
ok("every engine line goes through it, and every tag that prints a reply's words is on the list", () => {
  assert.match(read("desktop/main.mjs"), /onLog: \(line\) => console\.log\(withoutTheirWords\(line\)\)/);
  // The corrections that print what they changed: replyGuards.ts, and server.ts's "stripped" lists.
  const printed = [...read("src/lib/buzzy/replyGuards.ts").matchAll(/console\.\w+\(\s*[`"]\[(buzzy\/[\w-]+)\]/g), ...read("src/lib/buzzy/server.ts").matchAll(/console\.\w+\("\[(buzzy\/[\w-]+)\][^\n]*(?:stripped|settled)\.?\w*\.join/g)].map((m) => m[1]);
  assert.ok(new Set(printed).size >= 8, [...new Set(printed)].join());
  for (const tag of printed) assert.doesNotMatch(withoutTheirWords(`[${tag}] secret words`), /secret words/, tag);
});

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
