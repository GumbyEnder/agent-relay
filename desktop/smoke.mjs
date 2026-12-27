#!/usr/bin/env node
/**
 * Packaged-app smoke test.
 *
 * Every desktop release so far was verified by hand, and two release-blocking
 * defects shipped anyway: 0.2.0 could not launch (an in-asar import resolved to a
 * path that only exists on the build machine), and every build up to 0.2.11 failed
 * its readiness probe whenever loopback name resolution was unavailable.
 *
 * This starts the runtime **from the packaged tree** — the same bytes the window
 * loads — and asserts the three things a person would notice first:
 *
 *   1. the runtime answers /api/agent/health with 200
 *   2. /buzzy/talk renders (it contains #chatInput)
 *   3. /buzzy/capabilities answers with a JSON tool list
 *
 * Exit codes: 0 pass, 1 failure (with the reason), 2 could not even start.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CANDIDATES = [
  process.argv[2],
  join(ROOT, "dist-desktop/win-unpacked/resources/app"),
  join(ROOT, "dist-desktop/linux-unpacked/resources/app"),
  join(ROOT, "dist-desktop/mac/BeeZilla.app/Contents/Resources/app"),
  // dist.mjs stages to desktop/stage/app (STAGE = join(DESKTOP, "stage")), not
  // <repo>/stage/app — the old candidate here could never resolve.
  join(ROOT, "desktop", "stage", "app"),
].filter(Boolean);

const APP = CANDIDATES.find((p) => existsSync(join(p, ".output/server/index.mjs")));
if (!APP) {
  console.error(`smoke: no packaged runtime found. Looked in:\n  ${CANDIDATES.join("\n  ")}`);
  process.exit(2);
}

const PORT = Number(process.env.SMOKE_PORT || 7599);
const TOKEN = process.env.SMOKE_TOKEN || "smoke-token";

// Server output buffer, declared up here so fail() can dump its tail — a bare
// "FAIL /api/agent/health -> 500" with no server output cost a full debug
// cycle once (the 500 came from an orphaned day-old server on the port, not
// from the build under test).
let output = "";

const reachable = (port, host = "127.0.0.1") =>
  new Promise((done) => {
    const sock = connect(port, host);
    const finish = (ok) => { try { sock.destroy(); } catch { /* closed */ } done(ok); };
    sock.setTimeout(800);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });

const fail = (msg) => {
  console.error(`FAIL  ${msg}`);
  console.error(`smoke: app dir ${APP}`);
  const tail = output.trim().split("\n").slice(-20).join("\n");
  if (tail) console.error(`--- server output (tail) ---\n${tail}`);
  // Kill the runtime before exiting. The old fail() called process.exit(1)
  // and left the server child running — orphaned on the runner, still holding
  // SMOKE_PORT, so the next check (or the next job on the same machine) hit
  // EADDRINUSE and the failure this probe was meant to surface was the first
  // thing lost. SIGKILL, not SIGTERM: the data dir is scratch, there is
  // nothing to flush, and the point is that it is definitely dead.
  try { child.kill("SIGKILL"); } catch { /* never spawned / already gone */ }
  process.exit(1);
};

// Refuse to probe a stranger: if the port is already served, the child below
// cannot bind, and every probe would answer from whatever stale server holds
// the port. That is not hypothetical — an orphaned day-old dev server on 7599
// once answered a packaged-smoke run with a 500 from a tree that was not the
// build under test. Fail loudly instead of testing the wrong server.
if (await reachable(PORT)) {
  console.error(`FAIL  port ${PORT} is already in use — refusing to probe a stranger's server`);
  console.error(`smoke: app dir ${APP}`);
  process.exit(1);
}

const child = spawn(process.execPath, [".output/server/index.mjs"], {
  cwd: APP,
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: "127.0.0.1",
    NODE_ENV: "production",
    BZ_RUNTIME: "local",
    BZ_RUNTIME_TOKEN: TOKEN,
    BZ_DATA_DIR: join(APP, ".smoke-data"),
    BZ_LOCAL_OWNER_NAME: "Smoke Test",
    BZ_LOCAL_OWNER_EMAIL: "smoke@example.invalid",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

child.stdout.on("data", (b) => { output += String(b); });
child.stderr.on("data", (b) => { output += String(b); });

// Stop the server and exit. SIGTERM, wait briefly for the exit, SIGKILL if the
// child ignores it, then exit — the old version armed an unref'd SIGKILL timer
// and called process.exit() immediately, so the timer never ran and a child
// that ignored SIGTERM was orphaned exactly like the fail() path used to be.
const stop = async (code) => {
  if (child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((done) => child.once("exit", done));
    try { child.kill("SIGTERM"); } catch { /* already gone */ }
    await Promise.race([gone, new Promise((r) => setTimeout(r, 1500))]);
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL"); } catch { /* gone */ }
      await Promise.race([gone, new Promise((r) => setTimeout(r, 1000))]);
    }
  }
  process.exit(code);
};

// 60 s: the first boot also runs every migration.
const deadline = Date.now() + 60_000;
let up = false;
while (Date.now() < deadline) {
  if (child.exitCode !== null) {
    console.error(output.slice(-2000));
    fail(`the runtime exited with code ${child.exitCode} before answering — this is the 0.2.0 defect`);
  }
  if (await reachable(PORT)) { up = true; break; }
  await new Promise((r) => setTimeout(r, 500));
}
if (!up) {
  console.error(output.slice(-2000));
  fail(`the runtime never listened on 127.0.0.1:${PORT} within 60 s`);
}

const get = async (path) => {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, body: await res.text() };
};

// node:http, not fetch: fetch follows redirects and hides the 301 + Location
// header, so the .html -> clean-route hop is asserted without following it.
const rawGet = (path) =>
  new Promise((res0, rej) => {
    const req = httpRequest(
      { host: "127.0.0.1", port: PORT, path, method: "GET", headers: { Authorization: `Bearer ${TOKEN}` } },
      (res) => { res.resume(); res0({ status: res.statusCode ?? 0, location: res.headers.location ?? "" }); },
    );
    req.on("error", rej);
    req.setTimeout(20_000, () => req.destroy(new Error("rawGet timeout")));
    req.end();
  });

let ok = 0;
try {
  const health = await get("/api/agent/health");
  if (health.status !== 200) fail(`/api/agent/health -> ${health.status}`);
  console.log(`PASS  health 200`);
  ok++;

  const talk = await get("/buzzy/talk");
  if (talk.status !== 200) fail(`/buzzy/talk -> ${talk.status}`);
  if (!talk.body.includes('id="chatInput"')) fail("/buzzy/talk rendered without #chatInput");
  console.log(`PASS  /buzzy/talk ${talk.body.length} B, composer present`);
  ok++;

  const caps = await get("/api/buzzy/capabilities");
  if (caps.status !== 200) fail(`/api/buzzy/capabilities -> ${caps.status}`);
  const parsed = JSON.parse(caps.body);
  if (!Array.isArray(parsed.tools) || parsed.tools.length === 0) fail("capabilities returned no tools");
  console.log(`PASS  /api/buzzy/capabilities: ${parsed.tools.length} tools, ${parsed.capabilities.length} capabilities`);
  ok++;

  const lib = await get("/buzzy/library");
  if (lib.status !== 200) fail(`/buzzy/library -> ${lib.status}`);
  console.log(`PASS  /buzzy/library 200`);
  ok++;

  // CR-8: the desktop's chrome must be the website's chrome, not a lookalike. The row
  // is written once in src/lib/buzzy/pages.nitro.ts (NAV_ROW) and substituted into
  // every page, so a single assertion on the served markup catches the drift that
  // mattered: a different order (Capabilities before Sketch), different words
  // ("Capabilities", "Honey Drops"), Library opening a new tab, and a literal
  // "Sign in" for a signed-in reader.
  const NAV_ORDER = [
    ["talk", "Talk"],
    ["library", "Library"],
    ["memory", "Memory"],
    ["experts", "Experts"],
    ["recipes", "Recipes"],
    ["sketch", "Sketch"],
    ["studio", "Music studio"],
    ["capabilities", "What BeeZilla can do"],
    ["download", "Download"],
    ["wallet", "Honey"],
    ["publish", "Publish"],
  ];
  const row = talk.body.slice(talk.body.indexOf('<nav id="bzNav"'));
  const rowEnd = row.indexOf("</nav>");
  const served = row.slice(0, rowEnd === -1 ? row.length : rowEnd);
  const found = [...served.matchAll(/<a href="([^"]+)" data-nav="([^"]+)">([^<]*)<\/a>/g)].map(
    (m) => [m[2], m[3]],
  );
  if (found.length !== NAV_ORDER.length) {
    fail(`#bzNav carries ${found.length} links, expected ${NAV_ORDER.length}: ${JSON.stringify(found)}`);
  }
  NAV_ORDER.forEach(([id, label], i) => {
    if (found[i][0] !== id || found[i][1] !== label) {
      fail(`#bzNav slot ${i + 1} is ${JSON.stringify(found[i])}, expected ${JSON.stringify([id, label])}`);
    }
  });
  if (/data-nav="library"[^>]*target=/.test(served)) fail('Library still opens a new tab');
  if (!talk.body.includes('src="/buzzy/nav.js"')) fail("/buzzy/talk never loads nav.js");
  if (!talk.body.includes('href="/buzzy/nav.css"')) fail("/buzzy/talk never loads nav.css");
  console.log(`PASS  #bzNav ${found.length} links in web order, nav.js + nav.css linked`);
  ok++;

  // CR-8: every link the row names must answer 200 on this line. The row is shared
  // with the website, so a 404 here is the desktop having inherited a word it cannot
  // keep — /buzzy/studio and /buzzy/download were exactly that until this increment.
  for (const [id] of NAV_ORDER) {
    const href = served.match(new RegExp(`<a href="([^"]+)" data-nav="${id}"`))?.[1];
    if (!href) fail(`#bzNav has no anchor for ${id}`);
    const page = await get(href);
    if (page.status !== 200) fail(`#bzNav link ${id} → ${href} answered ${page.status}`);
    if (!page.body.includes('id="bzNav"')) fail(`${href} rendered without the nav`);
  }
  console.log(`PASS  every #bzNav link answers 200 and carries the nav`);
  ok++;

  // CR-8 review fix (main parity, #943): the .html -> clean-route 301 must
  // carry the query string across the hop. talk.html?job=abc must land on
  // /buzzy/talk?job=abc, or a deep link into a job silently loses the job.
  const hopQ = await rawGet("/buzzy/talk.html?job=abc");
  if (hopQ.status !== 301) fail(`/buzzy/talk.html?job=abc -> ${hopQ.status}, expected 301`);
  if (hopQ.location !== "/buzzy/talk?job=abc") {
    fail(`redirect Location for talk.html?job=abc is ${hopQ.location || "(none)"}, expected /buzzy/talk?job=abc`);
  }
  const hopBare = await rawGet("/buzzy/talk.html");
  if (hopBare.status !== 301 || hopBare.location !== "/buzzy/talk") {
    fail(`/buzzy/talk.html -> ${hopBare.status} ${hopBare.location || "(none)"}, expected 301 /buzzy/talk`);
  }
  console.log(`PASS  talk.html?job=abc -> 301 /buzzy/talk?job=abc (query carried; bare hop clean)`);
  ok++;
} catch (err) {
  fail(`threw: ${err?.message ?? err}`);
}

console.log(`\nsmoke: ${ok}/7 checks passed against ${APP}`);
await stop(0);
